// اختبارات جولة إصلاح المنتجات — بلا قاعدة بيانات حية:
// ١) حساب ورقة تكلفة المصنع وترميزها (مرآة FactoryCostMath/Store في بلازور)
// ٢) نطاق رؤية الأسعار بالدور (scopeProductPricing) بعد إدخال المحاسب
// ٣) ترشيح حقول كتابة الأسعار بالدور (filterProductWriteByRole)
// ٤) سياسات ورقة التكلفة في authorization.policy
// التشغيل: node --test modules/products/products-pricing.test.js

const { test } = require('node:test');
const assert = require('node:assert/strict');

// ── تعطيل قاعدة البيانات وفايربيز قبل تحميل المتحكم ──────────────
const dbPath = require.resolve('../../core/database');
require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  exports: {
    sql: {},
    connectDB: async () => {
      throw new Error('قاعدة البيانات معطلة في الاختبارات');
    },
  },
};
const firebasePath = require.resolve('../../core/firebase');
require.cache[firebasePath] = {
  id: firebasePath,
  filename: firebasePath,
  loaded: true,
  exports: { sendPushNotification: async () => {}, isFirebaseReady: () => false },
};

const factoryCost = require('./factory-cost.sheet');
const { _test } = require('./products.controller');
const { products: productPolicy } = require('../../shared/authorization.policy');

// ═══════════════ ١) حساب الورقة ═══════════════

test('حساب الورقة: مثال محسوب يدويًا بمراحل بلازور الخمس', () => {
  const sheet = {
    tier: 'Premium',
    packaging: 10,
    internalTransport: 5,
    delivery: 20,
    lines: [
      { name: 'قماش', statement: '', notes: '', amount: 100 },
      { name: 'نجارة', statement: '', notes: '', amount: 50 },
    ],
  };
  const totals = factoryCost.computeTotals(sheet);
  assert.equal(totals.direct, 150); // 100 + 50
  assert.equal(totals.base, 165); // 150 + 10 + 5 (التوصيل خارج الأساس)
  assert.equal(totals.indirect, 24.75); // 165 × 15%
  assert.equal(totals.profit, 9.49); // (165 + 24.75) × 5% = 9.4875 → 9.49
  assert.equal(totals.deviation, 3.3); // 165 × 2%
  assert.equal(totals.total, 222.54); // 165 + 24.75 + 9.49 + 3.3 + 20
});

test('حساب الورقة: السالب يُصفّى والتقريب بعيدًا عن الصفر', () => {
  const sheet = {
    tier: 'CClass',
    packaging: -10,
    internalTransport: 0,
    delivery: -5,
    lines: [{ name: 'خشب', statement: '', notes: '', amount: 2.675 }],
  };
  const totals = factoryCost.computeTotals(sheet);
  assert.equal(totals.direct, 2.68); // 2.675 → 2.68 AwayFromZero
  assert.equal(totals.base, 2.68); // التغليف السالب صار صفرًا
  assert.equal(totals.total, factoryCost.round2(2.68 + 0.4 + 0.15 + 0.05));
});

test('الترميز: بناء الصفوف ثم قراءتها يعيد الورقة نفسها', () => {
  const sheets = factoryCost.emptySheets();
  sheets.CClass.lines = [
    { name: 'قماش', statement: 'قطن', notes: 'ملاحظة', amount: 300 },
    { name: 'دهان', statement: '', notes: '', amount: 120.5 },
  ];
  sheets.CClass.packaging = 25;
  sheets.Elite.delivery = 75;

  const rows = factoryCost.buildRows(42, 'tester', 7, sheets, 3);
  // كل صفوفنا من نوع ورقة المنتج وتحمل الدفعة نفسها والعميل نفسه
  assert.ok(rows.every((r) => r.priceType === 'CostSheet'));
  assert.ok(rows.every((r) => r.oldPrice === 3));
  assert.ok(rows.every((r) => r.customerId === 7));

  const parsed = factoryCost.parseSheets(
    rows.map((r) => ({
      PriceType: r.priceType,
      OldPrice: r.oldPrice,
      NewPrice: r.newPrice,
      ChangeReason: r.changeReason,
    }))
  );
  assert.equal(parsed.batch, 3);
  assert.equal(parsed.sheets.CClass.packaging, 25);
  assert.equal(parsed.sheets.CClass.lines.length, 2);
  assert.equal(parsed.sheets.CClass.lines[0].name, 'قماش');
  assert.equal(parsed.sheets.CClass.lines[0].statement, 'قطن');
  assert.equal(parsed.sheets.CClass.lines[1].amount, 120.5);
  assert.equal(parsed.sheets.Elite.delivery, 75);
  assert.equal(parsed.sheets.Premium.loadedWithData, true); // صفوف التغليف تُكتب دائمًا
});

test('الترميز: القراءة تأخذ أحدث دفعة فقط وتتجاهل الأقدم', () => {
  const mk = (batch, amount) => ({
    PriceType: 'CostSheet',
    OldPrice: batch,
    NewPrice: amount,
    ChangeReason: ['CClass', 'pack', '0', '', '', ''].join(factoryCost.SEP),
  });
  const { sheets, batch } = factoryCost.parseSheets([mk(1, 999), mk(2, 40)]);
  assert.equal(batch, 2);
  assert.equal(sheets.CClass.packaging, 40);
});

test('الترميز: الأسطر الفارغة تمامًا لا تُكتب، والفاصل داخل النص يُستبدل', () => {
  const sheets = factoryCost.emptySheets();
  sheets.Premium.lines = [
    { name: '', statement: '', notes: '', amount: 0 },
    { name: `بند${factoryCost.SEP}ملتصق`, statement: '', notes: '', amount: 10 },
    { name: 'اسم طويل '.repeat(10), statement: '', notes: '', amount: 0 },
  ];
  const rows = factoryCost.buildRows(1, 'u', null, sheets, 1);
  const itemRows = rows.filter((r) =>
    r.changeReason.split(factoryCost.SEP)[1] === 'item' &&
    r.changeReason.startsWith('Premium')
  );
  assert.equal(itemRows.length, 2); // الفارغ سقط
  const first = itemRows[0].changeReason.split(factoryCost.SEP);
  assert.equal(first[3], 'بند ملتصق'); // الفاصل صار مسافة
  const second = itemRows[1].changeReason.split(factoryCost.SEP);
  assert.equal(second[3].length, 40); // الاسم يُقصّ عند 40 حرفًا كبلازور
});

// ═══════════════ ٢) نطاق رؤية الأسعار ═══════════════

const fullProduct = {
  ProductID: 5,
  ProductName: 'كنبة',
  PurchasePrice: 100,
  PurchasePriceCClass: 90,
  PurchasePriceElite: 110,
  SuggestedSalePrice: 160,
  SuggestedSalePriceCClass: 140,
  SuggestedSalePriceElite: 180,
};

test('الرؤية: المحاسب يرى التكلفة والبيع كاملين — قاعدة بلازور حرفيًا', () => {
  for (const role of ['Account', 'Accountant', 'Admin', 'AccountManager']) {
    const scoped = _test.scopeProductPricing(fullProduct, { role });
    assert.equal(scoped.PurchasePrice, 100, role);
    assert.equal(scoped.PurchasePriceCClass, 90, role);
    assert.equal(scoped.SuggestedSalePrice, 160, role);
    assert.equal(scoped.SuggestedSalePriceElite, 180, role);
  }
});

test('الرؤية: المصنع يرى التكلفة فقط ولا يرى البيع أبدًا', () => {
  const scoped = _test.scopeProductPricing(fullProduct, { role: 'factory' });
  assert.equal(scoped.PurchasePrice, 100);
  assert.equal(scoped.SuggestedSalePrice, undefined);
  assert.equal(scoped.SuggestedSalePriceCClass, undefined);
  assert.equal(scoped.SuggestedSalePriceElite, undefined);
});

test('الرؤية: المبيعات ترى البيع فقط وتُحذف منها التكلفة', () => {
  for (const role of ['Sales', 'SalesManager']) {
    const scoped = _test.scopeProductPricing(fullProduct, { role });
    assert.equal(scoped.PurchasePrice, undefined, role);
    assert.equal(scoped.PurchasePriceElite, undefined, role);
    assert.equal(scoped.SuggestedSalePrice, 160, role);
  }
});

// ═══════════════ ٣) ترشيح حقول الكتابة ═══════════════

const writeBody = {
  productName: 'كنبة',
  purchasePrice: 100,
  purchasePriceCClass: 90,
  purchasePriceElite: 110,
  suggestedSalePrice: 160,
  suggestedSalePriceCClass: 140,
  suggestedSalePriceElite: 180,
};

test('الكتابة: المصنع لا يستطيع كتابة أسعار البيع وتُحذف من جسمه', () => {
  const filtered = _test.filterProductWriteByRole(writeBody, { role: 'factory' });
  assert.equal(filtered.purchasePrice, 100);
  assert.equal(filtered.suggestedSalePrice, undefined);
  assert.equal(filtered.suggestedSalePriceCClass, undefined);
  assert.equal(filtered.suggestedSalePriceElite, undefined);
  assert.equal(filtered.productName, 'كنبة');
});

test('الكتابة: المبيعات ترى البيع لكن لا تعدّله (طلب تعديل فقط) — تُحذف التكلفة والبيع معًا', () => {
  // بلازور: CanEditSale = CanPriceAndCost فقط؛ المبيعات خارج مجموعتي التحرير
  for (const role of ['Sales', 'SalesManager']) {
    const filtered = _test.filterProductWriteByRole(writeBody, { role });
    assert.equal(filtered.purchasePrice, undefined, role);
    assert.equal(filtered.purchasePriceCClass, undefined, role);
    assert.equal(filtered.purchasePriceElite, undefined, role);
    assert.equal(filtered.suggestedSalePrice, undefined, role);
    assert.equal(filtered.suggestedSalePriceCClass, undefined, role);
    assert.equal(filtered.suggestedSalePriceElite, undefined, role);
    assert.equal(filtered.productName, 'كنبة', role);
  }
});

test('الكتابة: المحاسب والمدير ومدير الحسابات يكتبون الكل', () => {
  for (const role of ['Account', 'Accountant', 'Admin', 'AccountManager']) {
    const filtered = _test.filterProductWriteByRole(writeBody, { role });
    assert.deepEqual(filtered, writeBody, role);
  }
});

// ═══════════════ ٤) سياسات ورقة التكلفة ═══════════════

test('السياسة: ورقة التكلفة رؤيةً وحفظًا لأدوار بلازور الأربعة فقط', () => {
  for (const role of ['Admin', 'AccountManager', 'Account', 'factory']) {
    assert.equal(productPolicy.canSeeCostSheet({ role }), true, role);
    assert.equal(productPolicy.canEditCostSheet({ role }), true, role);
  }
  for (const role of ['Sales', 'SalesManager', 'GeneralManager', 'User']) {
    assert.equal(productPolicy.canSeeCostSheet({ role }), false, role);
    assert.equal(productPolicy.canEditCostSheet({ role }), false, role);
  }
});

// ═══════════════ ٥) بوابة سعر البيع: قائمة السماح الستة ═══════════════
// قرار المالك 2026-12-20 (بلازور CanViewProductSalePrice): Admin
// وSales وSalesManager وGeneralManager وAccount/Accountant
// وAccountManager فقط — لا المصنع ولا أي دور آخر، ولا مطالبة تعوّض.

test('السياسة: سعر البيع للأدوار الستة حصرًا', () => {
  for (const role of ['Admin', 'Sales', 'SalesManager', 'GeneralManager', 'Account', 'Accountant', 'AccountManager']) {
    assert.equal(productPolicy.canViewSalePrice({ role }), true, role);
  }
  for (const role of ['factory', 'FactoryManager', 'ProductionManager', 'HrManager', 'Warehouse', 'CustomerService', 'User', 'B2B', undefined]) {
    assert.equal(productPolicy.canViewSalePrice({ role }), false, String(role));
  }
  assert.equal(productPolicy.canViewSalePrice(undefined), false);
  assert.equal(
    productPolicy.canViewSalePrice({ role: 'HrManager', claims: new Set(['frm_PriceList:View', 'frm_ProductList:View']) }),
    false,
  );
});

test('الرؤية: خارج الستة يُحذف البيع كله وتبقى التكلفة لأصحابها فقط', () => {
  for (const role of ['HrManager', 'Warehouse', 'CustomerService', 'ProductionManager']) {
    const scoped = _test.scopeProductPricing(fullProduct, { role });
    assert.equal(scoped.SuggestedSalePrice, undefined, role);
    assert.equal(scoped.SuggestedSalePriceCClass, undefined, role);
    assert.equal(scoped.SuggestedSalePriceElite, undefined, role);
    assert.equal(scoped.PurchasePrice, undefined, role);
  }
  // المدير العام يرى البيع بلا تكلفة
  const gm = _test.scopeProductPricing(fullProduct, { role: 'GeneralManager' });
  assert.equal(gm.SuggestedSalePrice, 160);
  assert.equal(gm.PurchasePrice, undefined);
});

test('البدائل: المصنع يرى تكلفة البديل ولا يرى بيعه المقترح', () => {
  const alt = {
    alternativeId: 1,
    purchasePricePremium: 100,
    suggestedSalePriceCClass: 140,
    suggestedSalePricePremium: 160,
    suggestedSalePriceElite: 180,
  };
  const forFactory = _test.scopeAlternativeSale(alt, { role: 'factory' });
  assert.equal(forFactory.purchasePricePremium, 100);
  assert.equal(forFactory.suggestedSalePricePremium, undefined);
  assert.equal(forFactory.suggestedSalePriceCClass, undefined);
  assert.equal(forFactory.suggestedSalePriceElite, undefined);
  assert.equal(_test.scopeAlternativeSale(alt, { role: 'AccountManager' }).suggestedSalePricePremium, 160);
});

test('سجل التسعير: صفوف البيع تُحذف لخارج الستة وتبقى التكلفة والحالة', () => {
  const entries = [
    { priceType: 'SalePrice', oldPrice: 1, newPrice: 2 },
    { priceType: 'SuggestedSalePriceElite', oldPrice: 1, newPrice: 2 },
    { priceType: 'Alt_Premium_Sale', oldPrice: 1, newPrice: 2 },
    { priceType: 'PurchasePrice', oldPrice: 1, newPrice: 2 },
    { priceType: 'Status: 1 -> 2', oldPrice: 0, newPrice: 0 },
  ];
  const forFactory = _test.scopePriceChangeLog(entries, { role: 'factory' });
  assert.deepEqual(forFactory.map((e) => e.priceType), ['PurchasePrice', 'Status: 1 -> 2']);
  assert.equal(_test.scopePriceChangeLog(entries, { role: 'Sales' }).length, 5);
});
