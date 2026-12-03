// اختبارات بدائل المصنع — بلا قاعدة بيانات حية:
// ١) حساب سعر البيع المقترح (مرآة CalculateSuggestedSale في بلازور)
// ٢) التحقق عند الحفظ (اسم/مدة/تكلفة/نسب)
// ٣) أدوار الإدارة والاعتماد والعرض (بلازور ProductForm + ProductService)
// ٤) قواعد الاعتماد الواحد: منع تعديل/حذف المعتمد، عودة المرفوض لمقترح
// ٥) صفوف تاريخ الاعتماد Alternative_* ووصف التصنيع المبني
// التشغيل: node --test modules/products/products-alternatives.test.js

const { test } = require('node:test');
const assert = require('node:assert/strict');

const alt = require('./factory-alternatives');
const { products: productPolicy } = require('../../shared/authorization.policy');

const MARGINS = { CClassMargin: 40, PremiumMargin: 50, EliteMargin: 60 };
const authAs = (role) => ({ userId: 1, username: 'tester', role, claims: [] });

// ═══════════════ ١) حساب البيع المقترح ═══════════════

test('البيع المقترح: تكلفة × (1 + النسبة) مقربًا لأعلى لأقرب 100', () => {
  assert.equal(alt.computeSuggestedSale(1000, 50), 1500);
  assert.equal(alt.computeSuggestedSale(1010, 50), 1600); // 1515 → 1600
  assert.equal(alt.computeSuggestedSale(999, 40), 1400); // 1398.6 → 1400
  assert.equal(alt.computeSuggestedSale(2000, 0), 2000);
});

test('البيع المقترح: بلا تكلفة موجبة لا يوجد بيع', () => {
  assert.equal(alt.computeSuggestedSale(0, 50), null);
  assert.equal(alt.computeSuggestedSale(null, 50), null);
  assert.equal(alt.computeSuggestedSale(-5, 50), null);
  assert.equal(alt.computeSuggestedSale(100, null), null);
});

test('أسعار البيع للباقات الثلاث من النسب الفعالة', () => {
  const sales = alt.buildSuggestedSales({ CClass: 1000, Premium: 2000, Elite: null }, MARGINS);
  assert.equal(sales.CClass, 1400);
  assert.equal(sales.Premium, 3000);
  assert.equal(sales.Elite, null);
});

// ═══════════════ ٢) التطبيع والتحقق ═══════════════

test('تطبيع البديل: قص النصوص وتصفير الأسعار غير الموجبة', () => {
  const data = alt.sanitizeAlternative({
    alternativeName: '  بديل خشب زان  ',
    period: '45',
    purchasePriceCClass: 0,
    purchasePricePremium: '3000',
    purchasePriceElite: -1,
  });
  assert.equal(data.alternativeName, 'بديل خشب زان');
  assert.equal(data.period, 45);
  assert.equal(data.costs.CClass, null);
  assert.equal(data.costs.Premium, 3000);
  assert.equal(data.costs.Elite, null);
});

test('التحقق: الاسم والمدة وتكلفة واحدة والنسب كلها مطلوبة', () => {
  const base = alt.sanitizeAlternative({ alternativeName: 'ب', period: 10, purchasePricePremium: 100 });
  assert.equal(alt.validateAlternative(base, MARGINS), null);
  assert.match(alt.validateAlternative({ ...base, alternativeName: '' }, MARGINS), /اسم البديل/);
  assert.match(alt.validateAlternative({ ...base, period: null }, MARGINS), /مدة التصنيع/);
  assert.match(
    alt.validateAlternative({ ...base, costs: { CClass: null, Premium: null, Elite: null } }, MARGINS),
    /تكلفة واحدة/
  );
  assert.match(alt.validateAlternative(base, null), /نسب ربح/);
});

// ═══════════════ ٣) الأدوار ═══════════════

test('أدوار الإدارة: المصنع والمحاسب والأدمن فقط', () => {
  assert.equal(alt.canManageByRole('factory'), true);
  assert.equal(alt.canManageByRole('Account'), true);
  assert.equal(alt.canManageByRole('Accountant'), true);
  assert.equal(alt.canManageByRole('Admin'), true);
  assert.equal(alt.canManageByRole('AccountManager'), false);
  assert.equal(alt.canManageByRole('SalesManager'), false);
  assert.equal(alt.canManageByRole('Sales'), false);
});

test('أدوار الاعتماد: مدير الحسابات ومدير المبيعات والأدمن فقط', () => {
  assert.equal(alt.canApproveByRole('AccountManager'), true);
  assert.equal(alt.canApproveByRole('SalesManager'), true);
  assert.equal(alt.canApproveByRole('Admin'), true);
  assert.equal(alt.canApproveByRole('factory'), false);
  assert.equal(alt.canApproveByRole('Account'), false);
});

test('سياسات المسارات تطابق دوال الأدوار النقية', () => {
  for (const role of ['Admin', 'AccountManager', 'Account', 'factory', 'SalesManager', 'Sales']) {
    assert.equal(productPolicy.canManageAlternatives(authAs(role)), alt.canManageByRole(role), role);
    assert.equal(productPolicy.canApproveAlternatives(authAs(role)), alt.canApproveByRole(role), role);
    assert.equal(productPolicy.canSeeAlternatives(authAs(role)), alt.canSeeByRole(role), role);
  }
});

// ═══════════════ ٤) قواعد الحالة ═══════════════

test('المعتمد لا يُعدَّل ولا يُحذف، والأساسي لا يُحذف', () => {
  assert.equal(alt.canModifyAlternative({ status: 'Approved', isPrimary: true }), false);
  assert.equal(alt.canModifyAlternative({ status: 'Proposed', isPrimary: false }), true);
  assert.equal(alt.canModifyAlternative({ Status: 'Rejected' }), true);
  assert.equal(alt.canDeleteAlternative({ status: 'Approved', isPrimary: true }), false);
  assert.equal(alt.canDeleteAlternative({ status: 'Proposed', isPrimary: true }), false);
  assert.equal(alt.canDeleteAlternative({ status: 'Proposed', isPrimary: false }), true);
  assert.equal(alt.canDeleteAlternative({ status: 'Rejected', isPrimary: false }), true);
});

test('تعديل المرفوض يعيده مقترحًا وغيره يبقى على حاله', () => {
  assert.equal(alt.statusAfterSave('Rejected'), 'Proposed');
  assert.equal(alt.statusAfterSave('Proposed'), 'Proposed');
});

// ═══════════════ ٥) آثار الاعتماد ═══════════════

test('صفوف تاريخ الاعتماد: المتغير فقط بأنواع Alternative_*', () => {
  const oldProduct = {
    PurchasePriceCClass: 100, PurchasePrice: 200, PurchasePriceElite: 300,
    SuggestedSalePriceCClass: 150, SuggestedSalePrice: 300, SuggestedSalePriceElite: 450,
    Period: 30,
  };
  const rows = alt.buildApprovalHistoryRows(oldProduct, {
    CClass: { cost: 100, sale: 150 },
    Premium: { cost: 250, sale: 400 },
    Elite: { cost: 300, sale: 450 },
    period: 45,
  }, 'بديل زان');
  const types = rows.map((r) => r.priceType).sort();
  assert.deepEqual(types, [
    'Alternative_Manufacturing_Period',
    'Alternative_Premium_Cost',
    'Alternative_Premium_Sale',
  ]);
  const periodRow = rows.find((r) => r.priceType === 'Alternative_Manufacturing_Period');
  assert.equal(periodRow.oldPrice, 30);
  assert.equal(periodRow.newPrice, 45);
  assert.match(periodRow.changeReason, /بديل زان/);
});

test('وصف تصنيع الاعتماد يُبنى من المواصفات والملاحظات', () => {
  assert.equal(
    alt.buildApprovedManufacturingNotes({ SpecificationSummary: 'خشب زان', ManufacturingDescription: 'دهان مطفي' }),
    'المواصفة المعتمدة: خشب زان\nملاحظات التصنيع: دهان مطفي'
  );
  assert.equal(alt.buildApprovedManufacturingNotes({ SpecificationSummary: '', ManufacturingDescription: '' }), null);
  assert.equal(
    alt.buildApprovedManufacturingNotes({ SpecificationSummary: 'زان', ManufacturingDescription: null }),
    'المواصفة المعتمدة: زان'
  );
});
