// اختبارات التسعير التجاري (بند بيومى 4):
// ١) الحساب: سعر المنتج = تكلفة باقته/فئته + النسبة، تقريب لأقرب
//    100 للمنتج والإجمالي مع بيان فرق التقريب وثبات الخصم،
//    نسب جاهزة حتى 35% ويدوية حتى 999.99%.
// ٢) الصلاحية: الأدمن ومدير الحسابات فقط، والنسبة تُحذف من
//    الاستجابة لغيرهما (مبيعات وغيرها) ومن العرض العام.
// ٣) التطبيق: يكتب UnitPrice والإجماليات والنسبة على العرض نفسه،
//    يرفض المحوّل وفاقد التكلفة، ويُبطل قبول المقبول.
// التشغيل: node --test modules/quotations/quotations-commercial-pricing.test.js

const { test } = require('node:test');
const assert = require('node:assert/strict');

function makeType(name) {
  const fn = (...args) => ({ __type: name, args });
  fn.MAX = 'MAX';
  return fn;
}

const DB = {
  quotation: null,
  details: [],
  products: [],
  alternatives: [],
  columnExists: false,
  alterCount: 0,
  detailUpdates: [],
  headerUpdate: null,
  audits: [],
};

function resetDB() {
  DB.quotation = null;
  DB.details = [];
  DB.products = [];
  DB.alternatives = [];
  DB.columnExists = true;
  DB.alterCount = 0;
  DB.detailUpdates = [];
  DB.headerUpdate = null;
  DB.audits = [];
}

function dispatch(text, params) {
  const sqlText = String(text).replace(/\s+/g, ' ');
  if (sqlText.includes("COL_LENGTH('dbo.Quotations', 'CommercialPricingPercent')")
    && sqlText.includes('SELECT')) {
    return { recordset: [{ ColumnLength: DB.columnExists ? 5 : null }] };
  }
  if (sqlText.includes('ALTER TABLE dbo.Quotations')) {
    DB.alterCount += 1;
    DB.columnExists = true;
    return { recordset: [] };
  }
  if (sqlText.includes('SELECT * FROM Quotations WITH (UPDLOCK, HOLDLOCK)')) {
    return { recordset: DB.quotation ? [{ ...DB.quotation }] : [] };
  }
  if (sqlText.includes('SELECT QuotationDetailID, ProductID, Quantity, UnitPrice')) {
    return { recordset: DB.details.map((d) => ({ ...d })) };
  }
  if (sqlText.includes('FROM Products WITH (UPDLOCK)')) {
    return { recordset: DB.products.map((p) => ({ ...p })) };
  }
  if (sqlText.includes('FROM ProductFactoryAlternatives WITH (UPDLOCK)')) {
    return { recordset: DB.alternatives.map((a) => ({ ...a })) };
  }
  if (sqlText.includes('UPDATE QuotationDetails SET UnitPrice = @unitPrice')) {
    DB.detailUpdates.push({ ...params });
    const detail = DB.details.find((d) => d.QuotationDetailID === params.detailId);
    if (detail) detail.UnitPrice = params.unitPrice;
    return { recordset: [], rowsAffected: [1] };
  }
  if (sqlText.includes('UPDATE Quotations SET CommercialPricingPercent = @percent')) {
    DB.headerUpdate = { text: sqlText, params: { ...params } };
    Object.assign(DB.quotation, {
      CommercialPricingPercent: params.percent,
      TotalAmount: params.total,
      DiscountAmount: params.discount,
      GrandTotal: params.grand,
    });
    if (sqlText.includes("Status = 'Draft'")) {
      DB.quotation.Status = 'Draft';
      DB.quotation.AcceptedAt = null;
      DB.quotation.AcceptedBy = null;
    }
    return { recordset: [], rowsAffected: [1] };
  }
  if (sqlText.includes('INSERT INTO [dbo].[Audit_Log]')) {
    DB.audits.push({ ...params });
    return { recordset: [] };
  }
  throw new Error(`استعلام غير متوقع في الاختبارات: ${sqlText.slice(0, 160)}`);
}

class FakeRequest {
  constructor() { this.params = {}; }
  input(name, type, value) {
    this.params[name] = value !== undefined ? value : type;
    return this;
  }
  async query(text) { return dispatch(text, this.params); }
}
class FakeTransaction {
  async begin() {}
  async commit() {}
  async rollback() {}
  request() { return new FakeRequest(); }
}
const fakePool = { request: () => new FakeRequest() };
const fakeSql = {
  Int: makeType('Int'),
  NVarChar: makeType('NVarChar'),
  Decimal: makeType('Decimal'),
  DateTime: makeType('DateTime'),
  Date: makeType('Date'),
  Bit: makeType('Bit'),
  MAX: 'MAX',
  Transaction: FakeTransaction,
  ISOLATION_LEVEL: { SERIALIZABLE: 8 },
};
const dbPath = require.resolve('../../core/database');
require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  exports: { sql: fakeSql, connectDB: async () => fakePool },
};

const queries = require('./quotations.queries');
const controller = require('./quotations.controller');
const policy = require('../../shared/authorization.policy');
const { computeCommercialPricing, roundToNearest100 } = queries._test;

const ADMIN = { username: 'admin', role: 'Admin', employeeId: 1, claims: new Set() };
const ACCOUNT_MANAGER = { username: 'acctmgr', role: 'AccountManager', employeeId: 2, claims: new Set() };
const SALES = { username: 'seller', role: 'Sales', employeeId: 3, claims: new Set(['frmQuotationsList:View', 'frmQuotationsList:Edit']) };

function seed(overrides = {}) {
  resetDB();
  DB.quotation = {
    QuotationID: 10,
    ReferenceNumber: 'QT-2026-00010',
    PartyID: 3,
    WarehouseID: 1,
    TotalAmount: 5000,
    DiscountAmount: 0,
    GrandTotal: 5000,
    Status: 'Draft',
    InvoiceID: null,
    CreatedBy: 'seller',
    CommercialPricingPercent: null,
    ...overrides,
  };
  DB.details = [
    { QuotationDetailID: 1, ProductID: 1, Quantity: 2, UnitPrice: 2500, SelectedAlternativeID: null, PricingTier: 'Premium' },
    { QuotationDetailID: 2, ProductID: 2, Quantity: 1, UnitPrice: 900, SelectedAlternativeID: 7, PricingTier: 'Elite' },
  ];
  DB.products = [
    {
      ProductID: 1, ProductName: 'طاولة', Customer: null,
      SuggestedSalePriceCClass: 900, SuggestedSalePrice: 1000, SuggestedSalePriceElite: 1100,
      PurchasePriceCClass: 500, PurchasePrice: 1000, PurchasePriceElite: 1200, Period: 10,
    },
    {
      ProductID: 2, ProductName: 'كرسي', Customer: null,
      SuggestedSalePriceCClass: 700, SuggestedSalePrice: 800, SuggestedSalePriceElite: 900,
      PurchasePriceCClass: 300, PurchasePrice: 400, PurchasePriceElite: 450, Period: 5,
    },
  ];
  DB.alternatives = [{
    AlternativeID: 7, ProductID: 2, AlternativeName: 'بديل الكرسي',
    PurchasePriceCClass: 350, PurchasePricePremium: 500, PurchasePriceElite: 875,
    SuggestedSalePriceCClass: 750, SuggestedSalePricePremium: 900,
    SuggestedSalePriceElite: 1000, Status: 'Approved', IsPrimary: 0, Period: 5,
  }];
}

// ── الحساب والتقريب ──

test('تقريب لأقرب 100: النصف إلى أعلى', () => {
  assert.equal(roundToNearest100(1049), 1000);
  assert.equal(roundToNearest100(1050), 1100);
  assert.equal(roundToNearest100(1150), 1200);
  assert.equal(roundToNearest100(0), 0);
});

test('نسب جاهزة: 10/15/20/25/30/35 على تكلفة 1000', () => {
  const expected = { 10: 1100, 15: 1200, 20: 1200, 25: 1300, 30: 1300, 35: 1400 };
  for (const [percent, price] of Object.entries(expected)) {
    const result = computeCommercialPricing(
      [{ unitCost: 1000, quantity: 1 }], Number(percent), 0,
    );
    assert.equal(result.items[0].unitPrice, price, `نسبة ${percent}%`);
    assert.equal(result.grandTotal, price);
  }
});

test('نسبة يدوية عشرية وإجمالي مقرب مع خصم قائم', () => {
  const result = computeCommercialPricing(
    [{ unitCost: 1000, quantity: 3 }, { unitCost: 875, quantity: 1 }],
    12.5,
    200,
  );
  // 1000×1.125=1125→1100 ×3=3300 ؛ 875×1.125=984.375→1000
  assert.deepEqual(result.items.map((i) => i.unitPrice), [1100, 1000]);
  assert.equal(result.totalAmount, 4300);
  assert.equal(result.discountAmount, 200);
  assert.equal(result.grandTotal, 4100);
});

test('نسبة يدوية حتى 999.99%، وما فوقها أو صفر أو غير رقمية تُرفض', () => {
  const manual = computeCommercialPricing(
    [{ unitCost: 1000, quantity: 1 }], 250.5, 0);
  assert.equal(manual.percent, 250.5);
  assert.equal(manual.items[0].unitPrice, 3500);
  assert.equal(computeCommercialPricing(
    [{ unitCost: 100, quantity: 1 }], 999.99, 0).percent, 999.99);
  for (const bad of [0, -5, 1000, 999.999, 'x', null, undefined]) {
    assert.throws(
      () => computeCommercialPricing([{ unitCost: 1000, quantity: 1 }], bad, 0),
      /حتى 999.99%/,
      `قيمة ${bad}`,
    );
  }
});

test('فرق التقريب يُبيَّن صراحة والخصم المتفق عليه لا يتغير', () => {
  // إجمالي 10000 وخصم متفق عليه 30: النهائي 9970 يُقرَّب 10000،
  // والخصم يبقى 30 كما هو والفرق +30 معلن لا ممتص في الخصم.
  const up = computeCommercialPricing(
    [{ unitCost: 10000, quantity: 1 }], 0.01, 30);
  assert.equal(up.totalAmount, 10000);
  assert.equal(up.discountAmount, 30);
  assert.equal(up.grandTotal, 10000);
  assert.equal(up.roundingDifference, 30);
  // خصم 70: النهائي 9930 يُقرَّب 9900 والفرق -30 والخصم ثابت.
  const down = computeCommercialPricing(
    [{ unitCost: 10000, quantity: 1 }], 0.01, 70);
  assert.equal(down.discountAmount, 70);
  assert.equal(down.grandTotal, 9900);
  assert.equal(down.roundingDifference, -30);
  // تقريب إجمالي البنود نفسه معلن: 1.5 × 1100 = 1650 → 1700.
  const lines = computeCommercialPricing(
    [{ unitCost: 1000, quantity: 1.5 }], 10, 0);
  assert.equal(lines.linesTotalAmount, 1650);
  assert.equal(lines.totalAmount, 1700);
  assert.equal(lines.totalRoundingDifference, 50);
});

test('خصم أكبر من الإجمالي الجديد يُرفض صراحة', () => {
  assert.throws(
    () => computeCommercialPricing([{ unitCost: 1000, quantity: 1 }], 10, 2000),
    /الخصم الحالي أكبر/,
  );
});

// ── الصلاحية والحجب ──

test('الصلاحية للأدمن ومدير الحسابات فقط', () => {
  assert.equal(policy.quotations.canCommercialPricing(ADMIN), true);
  assert.equal(policy.quotations.canCommercialPricing(ACCOUNT_MANAGER), true);
  for (const role of ['Sales', 'SalesManager', 'Account', 'Accountant', 'GeneralManager', 'factory', 'ProductionManager']) {
    assert.equal(
      policy.quotations.canCommercialPricing({ username: 'x', role, claims: new Set() }),
      false,
      role,
    );
  }
});

test('النسبة تظهر للمخوّلين وتُحذف من الاستجابة للمبيعات', () => {
  const quotation = {
    QuotationID: 10, CommercialPricingPercent: 20,
    TotalAmount: 1000, DiscountAmount: 0, GrandTotal: 1000,
    details: [], charges: [],
  };
  const forAdmin = controller._test.scopeQuotation({ ...quotation }, ADMIN);
  assert.equal(forAdmin.CommercialPricingPercent, 20);
  assert.equal(forAdmin.capabilities.canCommercialPricing, true);
  const forManager = controller._test.scopeQuotation({ ...quotation }, ACCOUNT_MANAGER);
  assert.equal(forManager.CommercialPricingPercent, 20);
  const forSales = controller._test.scopeQuotation({ ...quotation }, SALES);
  assert.equal('CommercialPricingPercent' in forSales, false);
  assert.equal(forSales.capabilities.canCommercialPricing, false);
});

// ── التطبيق على عرض قائم ──

test('غياب تجهيز التسعير يوقفه برسالة عامة وبلا أي تعديل مخطط وقت الطلب', async () => {
  seed();
  DB.columnExists = false;
  await assert.rejects(
    () => queries.applyCommercialPricing(10, 20, ADMIN),
    (error) => {
      assert.equal(error.statusCode, 503);
      assert.match(error.message, /غير متاح حاليًا/);
      assert.doesNotMatch(error.message,
        /CommercialPricingPercent|Quotations|ALTER|سكربت|جدول|عمود/);
      return true;
    },
  );
  assert.equal(DB.alterCount, 0);
  assert.equal(DB.detailUpdates.length, 0);
});

test('تطبيق 20%: تكلفة فئة كل منتج وبديله، وكتابة الأسعار والنسبة والإجمالي', async () => {
  seed();
  const result = await queries.applyCommercialPricing(10, 20, ADMIN);
  // منتج 1 بريميوم تكلفة 1000 → 1200 ×2 ؛ بديل إيليت تكلفة 875 → 1050→1100
  assert.deepEqual(result.items.map((i) => i.unitPrice), [1200, 1100]);
  assert.equal(result.totalAmount, 3500);
  assert.equal(result.grandTotal, 3500);
  assert.equal(result.percent, 20);
  assert.deepEqual(DB.detailUpdates.map((u) => u.unitPrice), [1200, 1100]);
  assert.equal(DB.quotation.CommercialPricingPercent, 20);
  assert.equal(DB.quotation.GrandTotal, 3500);
  assert.equal(DB.alterCount, 0, 'لا تعديل مخطط وقت الطلب أبدًا');
  assert.ok(DB.audits.some((a) => a.actionType === 'CommPrice'));
});

test('تطبيق ثانٍ يستبدل النسبة من التكلفة لا من السعر وبلا تعديل مخطط', async () => {
  seed();
  await queries.applyCommercialPricing(10, 20, ADMIN);
  const altersBefore = DB.alterCount;
  const result = await queries.applyCommercialPricing(10, 10, ACCOUNT_MANAGER);
  assert.equal(DB.alterCount, altersBefore);
  assert.deepEqual(result.items.map((i) => i.unitPrice), [1100, 1000]);
  assert.equal(DB.quotation.CommercialPricingPercent, 10);
});

test('عرض مقبول يُعاد مسودة عند التسعير، والمحوّل يُرفض', async () => {
  seed({ Status: 'Accepted', AcceptedAt: new Date(), AcceptedBy: 'العميل' });
  const result = await queries.applyCommercialPricing(10, 15, ADMIN);
  assert.equal(result.acceptanceVoided, true);
  assert.equal(DB.quotation.Status, 'Draft');
  assert.equal(DB.quotation.AcceptedBy, null);

  seed({ Status: 'Converted', InvoiceID: 99 });
  await assert.rejects(
    () => queries.applyCommercialPricing(10, 15, ADMIN),
    /تم تحويله لفاتورة/,
  );
});

test('منتج بلا تكلفة للباقة المختارة يوقف التسعير كله باسمه', async () => {
  seed();
  DB.products[0].PurchasePrice = 0;
  await assert.rejects(
    () => queries.applyCommercialPricing(10, 20, ADMIN),
    /لا توجد تكلفة مسجلة.*طاولة/,
  );
  assert.equal(DB.detailUpdates.length, 0);
  assert.equal(DB.quotation.CommercialPricingPercent, null);
});
