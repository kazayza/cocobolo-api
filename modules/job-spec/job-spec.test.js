// اختبارات الجوب أوردر وتسعير الثلاث باقات — منطق نقي بلا قاعدة:
// تقريب البيع لأعلى 100، عمى الأسعار على البطاقات، بوابات
// الأدوار (المصنع بلا بيع، المبيعات بلا تكلفة)، «التكلفة كما هي»،
// والمدمج «المنتج بالكامل» بمكوناته.
const test = require('node:test');
const assert = require('node:assert/strict');

const logic = require('./job-spec.logic');
const factoryCost = require('../products/factory-cost.sheet');
const { jobSpec } = require('../../shared/authorization.policy');

function auth(role, claims = []) {
  return { userId: 1, username: 'u', role, claims: new Set(claims) };
}

test('sale price rounds UP to nearest 100 from active margin', () => {
  assert.equal(logic.saleFromMargin(1000, 50), 1500);
  assert.equal(logic.saleFromMargin(1001, 50), 1600);
  assert.equal(logic.saleFromMargin(999, 0), 1000);
  assert.equal(logic.saleFromMargin(1000, 0), 1000);
  assert.equal(logic.saleFromMargin(12688.88, 40), 17800);
  assert.equal(logic.saleFromMargin(0, 50), null);
  assert.equal(logic.saleFromMargin(null, 50), null);
  assert.equal(logic.saleFromMargin(-5, 50), null);
});

test('pricing gate is Admin|AccountManager|factory only', () => {
  for (const role of ['Admin', 'AccountManager', 'factory']) {
    assert.equal(jobSpec.canPrice(auth(role)), true, role);
  }
  for (const role of ['Sales', 'SalesManager', 'GeneralManager', 'Account', 'Accountant', 'FactoryManager', 'ProductionManager']) {
    assert.equal(jobSpec.canPrice(auth(role)), false, role);
  }
});

test('cost visibility Admin|AccountManager|Accountant|Factory; sales never cost', () => {
  for (const role of ['Admin', 'AccountManager', 'Account', 'Accountant', 'factory']) {
    assert.equal(jobSpec.canSeeCost(auth(role)), true, role);
  }
  for (const role of ['Sales', 'SalesManager', 'GeneralManager', 'ProductionManager', 'DesignEngineer']) {
    assert.equal(jobSpec.canSeeCost(auth(role)), false, role);
  }
});

test('sales approves alternative and requests change; factory cannot', () => {
  for (const role of ['Admin', 'Sales', 'SalesManager', 'GeneralManager']) {
    assert.equal(jobSpec.canAnswer(auth(role)), true, role);
  }
  for (const role of ['factory', 'AccountManager', 'Account', 'ProductionManager']) {
    assert.equal(jobSpec.canAnswer(auth(role)), false, role);
  }
});

test('view gate mirrors JobSpec roles and frm_JobOrders:View claim', () => {
  for (const role of ['Admin', 'Sales', 'SalesManager', 'AccountManager', 'GeneralManager', 'ProductionManager', 'ProductionOfficer', 'FactoryManager', 'factory', 'DesignEngineer', 'ExecutionEngineer']) {
    assert.equal(jobSpec.canView(auth(role)), true, role);
  }
  assert.equal(jobSpec.canView(auth('Account')), false);
  assert.equal(jobSpec.canView(auth('User', ['frm_JobOrders:View'])), true);
  assert.equal(jobSpec.canView(auth('User')), false);
});

test('cards carry NO prices for any role (stripPrices is deep)', () => {
  const card = {
    productId: 1,
    name: 'دولاب',
    PurchasePrice: 100,
    SuggestedSalePrice: 200,
    costs: { Premium: 100 },
    alternatives: [
      { alternativeId: 2, name: 'بديل', purchasePricePremium: 90, suggestedSalePricePremium: 150 },
    ],
    components: [{ componentId: 3, name: 'ضلفة', saleC: 10 }],
  };
  const stripped = logic.stripPrices(card);
  const text = JSON.stringify(stripped);
  assert.equal(/PurchasePrice|SuggestedSalePrice|purchasePrice|suggestedSalePrice|costs|saleC/.test(text), false);
  assert.equal(stripped.alternatives[0].name, 'بديل');
  assert.equal(stripped.components[0].name, 'ضلفة');
});

test('status names and reply flags mirror Blazor', () => {
  assert.equal(logic.statusName(2), 'انتظار التسعير');
  assert.equal(logic.statusName(3), 'تم التسعير');
  assert.equal(logic.statusName(6), 'لا يمكن التسعير');
  assert.equal(logic.statusName(8), 'طلب تعديل التكلفة');
  assert.equal(logic.isPriced(5), true);
  assert.equal(logic.cannotPrice(6), true);
  assert.deepEqual([2, 4, 7, 8].map(logic.needsReply), [true, true, true, true]);
  assert.equal(logic.needsReply(3), false);
});

test('cost unchanged needs a saved cost and a change state', () => {
  const base = { costs: { CClass: 0, Premium: 5000, Elite: 0 } };
  assert.equal(logic.canKeepCost({ ...base, pricingStatusId: 4, hasOpenChangeRequest: false }), true);
  assert.equal(logic.canKeepCost({ ...base, pricingStatusId: 8, hasOpenChangeRequest: false }), true);
  assert.equal(logic.canKeepCost({ ...base, pricingStatusId: 3, hasOpenChangeRequest: true }), true);
  assert.equal(logic.canKeepCost({ ...base, pricingStatusId: 3, hasOpenChangeRequest: false }), false);
  assert.equal(
    logic.canKeepCost({ costs: { Premium: 0 }, pricingStatusId: 4, hasOpenChangeRequest: true }),
    false
  );
});

test('inquiry format/parse and open change request', () => {
  const raw = logic.formatInquiry('طلب تعديل', 'المبيعات', 'غيّر الخامة');
  assert.deepEqual(logic.parseInquiry(raw), {
    target: 'طلب تعديل',
    side: 'المبيعات',
    text: 'غيّر الخامة',
  });
  assert.equal(
    logic.hasOpenChangeRequest([{ target: 'طلب تعديل', fromFactory: false }]),
    true
  );
  assert.equal(
    logic.hasOpenChangeRequest([
      { target: 'طلب تعديل', fromFactory: false },
      { target: 'طلب تعديل', fromFactory: true },
    ]),
    false
  );
});

test('merged sheet: own + components x qty, percentages once', () => {
  const own = factoryCost.sanitizeSheets({
    Premium: {
      packaging: 100,
      internalTransport: 50,
      delivery: 200,
      lines: [{ name: 'خشب', statement: 'زان', amount: 1000, quantity: 2 }],
    },
  }).Premium;
  const parts = factoryCost.sanitizePartSheets({
    7: {
      Premium: {
        packaging: 10,
        internalTransport: 0,
        delivery: 0,
        lines: [
          { name: 'خشب', statement: 'كونتر', amount: 300, quantity: 1 },
          { name: 'دهان', statement: 'أبيض', amount: 100, quantity: 1 },
        ],
      },
    },
  });
  const merged = factoryCost.mergedSheet(own, [{ componentId: 7, quantity: 2 }], parts, 'Premium');
  // خشب: 1000 + 300x2 = 1600، دهان: 100x2 = 200
  assert.equal(merged.lines.find((l) => l.name === 'خشب').amount, 1600);
  assert.equal(merged.lines.find((l) => l.name === 'دهان').amount, 200);
  assert.equal(merged.packaging, 120);
  const totals = factoryCost.computeTotals(merged);
  // مباشرة 1800 + تغليف 120 + نقل داخلي 50 = أساس 1970
  assert.equal(totals.direct, 1800);
  assert.equal(totals.base, 1970);
  assert.equal(totals.indirect, 295.5);
  assert.equal(totals.profit, 113.28);
  assert.equal(totals.deviation, 39.4);
  assert.equal(totals.total, 2618.18);
});

test('job tier total is null for untouched tier, value when touched', () => {
  const sheets = factoryCost.sanitizeSheets({
    Premium: { lines: [{ name: 'خشب', statement: 'زان', amount: 1000 }] },
  });
  assert.equal(factoryCost.jobTierTotal(sheets, [], {}, 'CClass'), null);
  assert.ok(factoryCost.jobTierTotal(sheets, [], {}, 'Premium') > 1000);
});

test('cost part rows round-trip with quantity', () => {
  const parts = factoryCost.sanitizePartSheets({
    9: {
      Elite: {
        packaging: 5,
        lines: [{ name: 'قماش', statement: 'كتان', notes: 'أزرق', amount: 700, quantity: 3.5 }],
      },
    },
  });
  const rows = factoryCost.buildPartRows(1, 'factory', 2, parts, 4);
  const dbRows = rows.map((r) => ({
    PriceType: r.priceType, OldPrice: r.oldPrice,
    NewPrice: r.newPrice, ChangeReason: r.changeReason,
  }));
  const parsed = factoryCost.parsePartSheets(dbRows);
  assert.equal(parsed.batch, 4);
  assert.equal(parsed.parts[9].Elite.packaging, 5);
  assert.equal(parsed.parts[9].Elite.lines[0].amount, 700);
  assert.equal(parsed.parts[9].Elite.lines[0].quantity, 3.5);
  assert.equal(parsed.parts[9].Elite.lines[0].statement, 'كتان');
});

test('statement is mandatory for a filled line', () => {
  const sheets = factoryCost.sanitizeSheets({
    Premium: { lines: [{ name: 'خشب', statement: '', amount: 100 }] },
  });
  assert.match(factoryCost.statementError(Object.values(sheets)), /البيان إجباري/);
  const ok = factoryCost.sanitizeSheets({
    Premium: { lines: [{ name: 'خشب', statement: 'زان', amount: 100 }] },
  });
  assert.equal(factoryCost.statementError(Object.values(ok)), null);
});

test('arabic search normalization', () => {
  assert.equal(logic.containsArabic('أحمد الرفاعي', 'احمد'), true);
  assert.equal(logic.containsArabic('فاطمة الزهراء', 'فاطمه'), true);
  assert.equal(logic.containsArabic('01001234567', '0100'), true);
  assert.equal(logic.containsArabic('أحمد', 'محمود'), false);
});

test('رد المصنع فقط عند انتظار الرد أو طلب تعديل مفتوح أو الامتناع', () => {
  assert.equal(logic.canFactoryReply(
    { pricingStatusId: 2, hasOpenChangeRequest: false }), true);
  assert.equal(logic.canFactoryReply(
    { pricingStatusId: 4, hasOpenChangeRequest: false }), true);
  assert.equal(logic.canFactoryReply(
    { pricingStatusId: 3, hasOpenChangeRequest: true }), true);
  assert.equal(logic.canFactoryReply(
    { pricingStatusId: 6, hasOpenChangeRequest: false }), true);
  assert.equal(logic.canFactoryReply(
    { pricingStatusId: 3, hasOpenChangeRequest: false }), false);
  assert.equal(logic.canFactoryReply(
    { pricingStatusId: 5, hasOpenChangeRequest: false }), false);
  assert.ok(logic.factoryReplyError(
    { pricingStatusId: 3, hasOpenChangeRequest: false }));
  assert.equal(logic.factoryReplyError(
    { pricingStatusId: 6, hasOpenChangeRequest: false }), null);
});
