// اختبارات شاشة تعديل عرض السعر (محاكاة نقية، لا قاعدة حية):
// حد السعر الأساسي، بديل بلا سعر بيع، حد صلاحية الخصم وطلب الخصم،
// وضع التسعير الصريح، وتقريب الخصم المكتوب مقابل الفعلي.
// التشغيل: node --test modules/quotations/quotations-edit-screen.test.js

const { test } = require('node:test');
const assert = require('node:assert/strict');

function makeType(name) {
  const fn = (...args) => ({ __type: name, args });
  fn.MAX = 'MAX';
  return fn;
}
const fakeSql = {
  Int: makeType('Int'),
  NVarChar: makeType('NVarChar'),
  Decimal: makeType('Decimal'),
  DateTime: makeType('DateTime'),
  Date: makeType('Date'),
  Bit: makeType('Bit'),
  MAX: 'MAX',
  Transaction: class {},
  ISOLATION_LEVEL: { SERIALIZABLE: 8 },
};
const dbPath = require.resolve('../../core/database');
require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  exports: { sql: fakeSql, connectDB: async () => ({ request: () => ({}) }) },
};

const queries = require('./quotations.queries');
const controller = require('./quotations.controller');
const policy = require('../../shared/authorization.policy');
const {
  roundDiscountToNearest100,
  discountAuthority,
  validateItemsPricing,
  resolvePricingType,
} = queries._test;
const { validateDiscountRequest } = controller._test;

const auth = (role, claims = []) => ({
  username: role.toLowerCase(),
  role,
  employeeId: 1,
  claims: new Set(claims),
});
const ADMIN = auth('Admin');
const ACCOUNT_MANAGER = auth('AccountManager');
const SALES_MANAGER = auth('SalesManager');
const SALES = auth('Sales', ['frmQuotationsList:Edit', 'frmQuotationsList:Add']);

const products = new Map([[1, {
  ProductID: 1,
  ProductName: 'طاولة',
  SuggestedSalePriceCClass: 900,
  SuggestedSalePrice: 1000,
  SuggestedSalePriceElite: 1100,
}]]);
const alternatives = new Map([[7, {
  AlternativeID: 7,
  ProductID: 1,
  AlternativeName: 'بديل الطاولة',
  SuggestedSalePriceCClass: 0,
  SuggestedSalePricePremium: 1200,
  SuggestedSalePriceElite: null,
}]]);
const item = (overrides = {}) => ({
  productId: 1,
  quantity: 2,
  unitPrice: 1000,
  pricingTier: 'Premium',
  selectedAlternativeId: null,
  ...overrides,
});

test('حد السعر الأساسي: البائع ومدير المبيعات لا ينزلان تحت الأساسي', () => {
  assert.throws(
    () => validateItemsPricing([item({ unitPrice: 999 })], products, alternatives, SALES),
    (error) => error.code === 'BASE_PRICE_FLOOR' && error.basePrice === 1000,
  );
  assert.throws(
    () => validateItemsPricing([item({ unitPrice: 900 })], products, alternatives, SALES_MANAGER),
    /حد السعر الأساسي/,
  );
  assert.equal(
    validateItemsPricing([item({ unitPrice: 1000 })], products, alternatives, SALES),
    2000,
  );
});

test('حد السعر الأساسي: الأدمن ومدير الحسابات يتجاوزانه', () => {
  assert.equal(
    validateItemsPricing([item({ unitPrice: 800 })], products, alternatives, ADMIN),
    2000,
  );
  assert.equal(
    validateItemsPricing([item({ unitPrice: 800 })], products, alternatives, ACCOUNT_MANAGER),
    2000,
  );
});

test('سطر قائم تحت الأساسي بسعره دون تخفيض لا يمنع حفظ البائع', () => {
  const existing = [{
    QuotationDetailID: 5, ProductID: 1, Quantity: 2, UnitPrice: 800,
    SelectedAlternativeID: null, PricingTier: 'Premium',
  }];
  // نفس السعر، ورفعه دون الأساسي، كلاهما يمر.
  for (const unitPrice of [800, 900]) {
    assert.equal(
      validateItemsPricing(
        [item({ quotationDetailId: 5, unitPrice })],
        products, alternatives, SALES, existing,
      ),
      2000,
      `سعر ${unitPrice}`,
    );
  }
  // تخفيضه أكثر وهو تحت الأساسي ممنوع.
  assert.throws(
    () => validateItemsPricing(
      [item({ quotationDetailId: 5, unitPrice: 799 })],
      products, alternatives, SALES, existing,
    ),
    (error) => error.code === 'BASE_PRICE_FLOOR',
  );
  // نفس السعر كسطر جديد (بلا معرّف قائم أو بمعرّف غريب) ممنوع.
  for (const quotationDetailId of [0, 99]) {
    assert.throws(
      () => validateItemsPricing(
        [item({ quotationDetailId, unitPrice: 800 })],
        products, alternatives, SALES, existing,
      ),
      (error) => error.code === 'BASE_PRICE_FLOOR',
      `معرّف ${quotationDetailId}`,
    );
  }
});

test('تخفيض قائم من فوق الأساسي إلى تحته ممنوع، وتغيير الباقة أو المنتج يلغي الإعفاء', () => {
  const aboveBase = [{
    QuotationDetailID: 5, ProductID: 1, Quantity: 2, UnitPrice: 1100,
    SelectedAlternativeID: null, PricingTier: 'Premium',
  }];
  assert.throws(
    () => validateItemsPricing(
      [item({ quotationDetailId: 5, unitPrice: 900 })],
      products, alternatives, SALES, aboveBase,
    ),
    (error) => error.code === 'BASE_PRICE_FLOOR',
  );
  const belowBase = [{
    QuotationDetailID: 5, ProductID: 1, Quantity: 2, UnitPrice: 800,
    SelectedAlternativeID: null, PricingTier: 'Premium',
  }];
  // تغيير الباقة على نفس السطر بسعره نفسه: أساسي إيليت 1100، بلا إعفاء.
  assert.throws(
    () => validateItemsPricing(
      [item({ quotationDetailId: 5, unitPrice: 800, pricingTier: 'Elite' })],
      products, alternatives, SALES, belowBase,
    ),
    (error) => error.code === 'BASE_PRICE_FLOOR' && error.basePrice === 1100,
  );
  // تغيير البديل على نفس السطر: أساسي البديل 1200، بلا إعفاء.
  assert.throws(
    () => validateItemsPricing(
      [item({ quotationDetailId: 5, unitPrice: 800, selectedAlternativeId: 7 })],
      products, alternatives, SALES, belowBase,
    ),
    (error) => error.code === 'BASE_PRICE_FLOOR' && error.basePrice === 1200,
  );
  // الأدمن ومدير الحسابات يتجاوزان في كل الحالات.
  assert.equal(
    validateItemsPricing(
      [item({ quotationDetailId: 5, unitPrice: 700 })],
      products, alternatives, ACCOUNT_MANAGER, belowBase,
    ),
    2000,
  );
});

test('بديل بلا سعر بيع لباقته يمنع الحفظ برسالة واضحة لا سعر صفر', () => {
  assert.throws(
    () => validateItemsPricing(
      [item({ pricingTier: 'CClass', selectedAlternativeId: 7, unitPrice: 0 })],
      products, alternatives, ADMIN,
    ),
    (error) => error.code === 'ALTERNATIVE_NO_SALE_PRICE'
      && /ليس له سعر بيع/.test(error.message),
  );
  // نفس البديل بباقة لها سعر يمر، وأساسيه سعر البديل لا المنتج.
  assert.equal(
    validateItemsPricing(
      [item({ selectedAlternativeId: 7, unitPrice: 1200 })],
      products, alternatives, SALES,
    ),
    2400,
  );
});

test('حد صلاحية الخصم: بائع من الزيادة، مدير مبيعات +١٠٪، إدارة بلا حد', () => {
  // إجمالي 12000 وأساسي 10000: الزيادة 2000.
  assert.equal(discountAuthority(12000, 10000, SALES).allowedDiscount, 2000);
  assert.equal(discountAuthority(12000, 10000, SALES_MANAGER).allowedDiscount, 3000);
  assert.equal(discountAuthority(12000, 10000, ADMIN).allowedDiscount, 12000);
  assert.equal(discountAuthority(12000, 10000, ACCOUNT_MANAGER).allowedDiscount, 12000);
  // بلا زيادة لا خصم للبائع.
  assert.equal(discountAuthority(10000, 10000, SALES).allowedDiscount, 0);
});

test('طلب الخصم: سبب إلزامي، نسبة أو قيمة، وداخل الصلاحية لا يُرسل', () => {
  const authority = { totalAmount: 12000, allowedDiscount: 2000 };
  assert.throws(
    () => validateDiscountRequest({ discountAmount: 3000 }, authority),
    /السبب.*إلزامي|سبب طلب الخصم إلزامي/,
  );
  assert.throws(
    () => validateDiscountRequest({ reason: 'عميل مهم' }, authority),
    /نسبةً أو قيمةً/,
  );
  assert.throws(
    () => validateDiscountRequest(
      { discountAmount: 1500, reason: 'عميل مهم' }, authority,
    ),
    (error) => error.code === 'DISCOUNT_WITHIN_AUTHORITY',
  );
  const byPercent = validateDiscountRequest(
    { discountPercent: 25, reason: 'عميل مهم' }, authority,
  );
  assert.equal(byPercent.amount, 3000);
  assert.equal(byPercent.percent, 25);
  const byAmount = validateDiscountRequest(
    { discountAmount: 2500, reason: 'عميل مهم' }, authority,
  );
  assert.equal(byAmount.amount, 2500);
  assert.equal(byAmount.percent, null);
});

test('طلب الخصم: الأدمن ومدير الحسابات ومدير المبيعات لا يطلبون', () => {
  assert.equal(policy.quotations.canRequestDiscount(ADMIN), false);
  assert.equal(policy.quotations.canRequestDiscount(ACCOUNT_MANAGER), false);
  assert.equal(policy.quotations.canRequestDiscount(
    auth('SalesManager', ['frmQuotationsList:Edit']),
  ), false);
  assert.equal(policy.quotations.canRequestDiscount(SALES), true);
  assert.equal(policy.quotations.canRequestDiscount(auth('factory')), false);
  assert.equal(policy.quotations.canViewProfit(ADMIN), true);
  assert.equal(policy.quotations.canViewProfit(ACCOUNT_MANAGER), true);
  assert.equal(policy.quotations.canViewProfit(SALES_MANAGER), false);
  assert.equal(policy.quotations.canViewProfit(SALES), false);
});

test('وضع التسعير: الصريح يُحترم والمختلط يبقى والمتعارض يُرفض', () => {
  const premium = [item(), item()];
  const mixed = [item(), item({ pricingTier: 'Elite' })];
  assert.equal(resolvePricingType(premium, 'Premium'), 'Premium');
  assert.equal(resolvePricingType(premium, 'Mixed'), 'Mixed');
  assert.equal(resolvePricingType(mixed, 'Mixed'), 'Mixed');
  assert.equal(resolvePricingType(mixed, null), 'Mixed');
  assert.equal(resolvePricingType(premium, null), 'Premium');
  assert.throws(
    () => resolvePricingType(mixed, 'Premium'),
    (error) => error.code === 'PRICING_TYPE_MISMATCH',
  );
});

test('الخصم المكتوب مقابل الفعلي: تقريب لأقرب 100 (نصف إلى زوجي)', () => {
  assert.equal(roundDiscountToNearest100(249), 200);
  assert.equal(roundDiscountToNearest100(250), 200);
  assert.equal(roundDiscountToNearest100(350), 400);
  assert.equal(roundDiscountToNearest100(0), 0);
});
