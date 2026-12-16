// اختبارات المرحلة ب — QTN-05 (انحرافات تحويل العرض الأربع):
// ١) تاريخ التسليم قابل للضبط وافتراضيه اليوم + أطول مدة تصنيع،
//    ولا يسبق تاريخ الفاتورة.
// ٢) تاريخ الفاتورة هو اليوم دائمًا — تاريخ آخر مرفوض صراحة.
// ٣) المخزن صريح من الطلب (موجود ومفعّل) أو من العرض — بلا اختيار
//    صامت لأول مخزن.
// ٤) مفتاح فتح المدفوعات: يفتح فقط مع متبقٍّ بعد الدفعات المقدمة،
//    والدفعات المتجاوزة لإجمالي العرض مرفوضة قبل أي تطبيق.
// مرجع بلازور (30301a7): QuotationForm.razor:1461-1535 و:4715-4800،
// QuotationsList.razor:515-585، QuotationService.cs:1614-1646.
// التشغيل: node --test modules/quotations/quotations-phaseB-convert.test.js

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
  warehouses: [],
  advances: [],
  saleInsert: null,
  appliedAdvances: [],
  committed: false,
};

function resetDB() {
  DB.quotation = {
    QuotationID: 10,
    ReferenceNumber: 'QT-2026-00010',
    PartyID: 3,
    WarehouseID: 2,
    OpportunityID: null,
    EmpId: 5,
    TotalAmount: 1000,
    DiscountAmount: 0,
    GrandTotal: 1000,
    Notes: null,
    Status: 'Accepted',
    InvoiceID: null,
  };
  DB.details = [{
    QuotationDetailID: 1,
    ProductID: 1,
    ProductName: 'طاولة',
    Customer: null,
    Quantity: 1,
    UnitPrice: 1000,
    PricingTier: 'Premium',
    SelectedAlternativeID: null,
    Notes: null,
    Period: 20,
    AlternativePeriod: null,
  }];
  DB.warehouses = [
    { WarehouseID: 1, IsActive: 1 },
    { WarehouseID: 2, IsActive: 1 },
    { WarehouseID: 3, IsActive: 0 },
  ];
  DB.advances = [];
  DB.saleInsert = null;
  DB.appliedAdvances = [];
  DB.committed = false;
}
resetDB();

function dispatch(text, params) {
  const sqlText = String(text).replace(/\s+/g, ' ');
  if (sqlText.includes('SELECT * FROM Quotations WITH (UPDLOCK, HOLDLOCK)')) {
    return { recordset: DB.quotation ? [{ ...DB.quotation }] : [] };
  }
  if (sqlText.includes('FROM QuotationDetails qd')) {
    return { recordset: DB.details.map((d) => ({ ...d })) };
  }
  if (sqlText.includes('SELECT WarehouseID, IsActive FROM Warehouses')) {
    const row = DB.warehouses.find((w) => w.WarehouseID === params.warehouseId);
    return { recordset: row ? [{ ...row }] : [] };
  }
  if (sqlText.includes('SELECT ISNULL(Quantity, 0) AS Quantity FROM StockLevels')) {
    return { recordset: [{ Quantity: 10 }] };
  }
  if (sqlText.includes('SELECT TOP 1 ReferenceNumber FROM Transactions')) {
    return { recordset: [] };
  }
  if (sqlText.includes('INSERT INTO Transactions')) {
    DB.saleInsert = { ...params };
    return { recordset: [{ TransactionID: 900 }] };
  }
  if (sqlText.includes('FROM AdditionalCharges WITH (UPDLOCK, HOLDLOCK)')) {
    return { recordset: DB.advances.map((a) => ({ ...a })) };
  }
  if (sqlText.includes('UPDATE AdditionalCharges SET')) {
    DB.appliedAdvances.push(params.chargeId);
    return { recordset: [] };
  }
  if (sqlText.includes('INSERT INTO Payments')) return { recordset: [] };
  if (sqlText.includes('INSERT INTO TransactionDetails')) return { recordset: [] };
  if (sqlText.includes('IF EXISTS (SELECT 1 FROM StockLevels')) return { recordset: [] };
  if (sqlText.includes('INSERT INTO StockTransactions')) return { recordset: [] };
  if (sqlText.includes('UPDATE Transactions SET PaidAmount')) return { recordset: [] };
  if (sqlText.includes("UPDATE Quotations SET InvoiceID")) return { recordset: [] };
  if (sqlText.includes('INSERT INTO [dbo].[Audit_Log]')) return { recordset: [] };
  throw new Error(`استعلام غير متوقع في الاختبارات: ${sqlText.slice(0, 140)}`);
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
  async commit() { DB.committed = true; }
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
const AUTH = { username: 'seller', role: 'Sales', employeeId: 5, claims: new Set() };
const NOW = new Date(2026, 11, 16, 13, 30); // 2026-12-16 محليًا

function ymd(date) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].join('-');
}

// ═══════════════ قواعد الحسم (وحدة) ═══════════════

test('QTN-05: الافتراضي — فاتورة اليوم وتسليم اليوم + أطول مدة (مدة البديل أولًا)', () => {
  const options = queries.resolveQuotationConvertOptions({}, { WarehouseID: 2 }, [
    { Period: 20, SelectedAlternativeID: null, AlternativePeriod: null },
    { Period: 5, SelectedAlternativeID: 7, AlternativePeriod: 35 },
    { Period: 40, SelectedAlternativeID: 8, AlternativePeriod: null },
  ], NOW);
  assert.equal(ymd(options.invoiceDate), '2026-12-16');
  assert.equal(options.maxProductionDays, 40);
  assert.equal(ymd(options.calculatedDueDate), '2027-1-25');
  assert.equal(ymd(options.deliveryDate), '2027-1-25');
  assert.equal(options.warehouseId, 2);
  assert.equal(options.warehouseSource, 'quotation');
  assert.equal(options.goToPayments, false);
});

test('QTN-05: تاريخ تسليم مُدخل يُحترم، وقبل الفاتورة يُرفض برسالة بلازور', () => {
  const options = queries.resolveQuotationConvertOptions(
    { deliveryDate: '2027-02-01', warehouseId: 1 }, { WarehouseID: 2 },
    [{ Period: 20 }], NOW,
  );
  assert.equal(ymd(options.deliveryDate), '2027-2-1');
  assert.equal(ymd(options.calculatedDueDate), '2027-1-5');
  assert.equal(options.warehouseId, 1);
  assert.equal(options.warehouseSource, 'request');

  assert.throws(
    () => queries.resolveQuotationConvertOptions(
      { deliveryDate: '2026-12-15' }, { WarehouseID: 2 }, [{ Period: 20 }], NOW),
    (err) => err.statusCode === 400
      && err.message === 'تاريخ التسليم لا يسبق تاريخ الفاتورة.',
  );
  assert.throws(
    () => queries.resolveQuotationConvertOptions(
      { deliveryDate: 'ليس تاريخًا' }, { WarehouseID: 2 }, [{ Period: 20 }], NOW),
    /تاريخ التسليم غير صالح/,
  );
});

test('QTN-05: تاريخ فاتورة غير اليوم مرفوض، واليوم نفسه أو الغياب مقبول', () => {
  assert.throws(
    () => queries.resolveQuotationConvertOptions(
      { invoiceDate: '2026-12-01' }, { WarehouseID: 2 }, [{ Period: 20 }], NOW),
    (err) => err.statusCode === 400
      && err.message === 'تاريخ الفاتورة هو تاريخ اليوم ولا يقبل التعديل عند التحويل.',
  );
  const sameDay = queries.resolveQuotationConvertOptions(
    { invoiceDate: '2026-12-16' }, { WarehouseID: 2 }, [{ Period: 20 }], NOW);
  assert.equal(ymd(sameDay.invoiceDate), '2026-12-16');
});

test('QTN-05: بلا مخزن صريح وبلا مخزن عرض يُرفض — لا اختيار صامت لأول مخزن', () => {
  assert.throws(
    () => queries.resolveQuotationConvertOptions({}, { WarehouseID: null }, [{ Period: 20 }], NOW),
    (err) => err.statusCode === 400
      && err.message === 'يرجى اختيار المخزن قبل التحويل.',
  );
  assert.throws(
    () => queries.resolveQuotationConvertOptions(
      { warehouseId: 0 }, { WarehouseID: 2 }, [{ Period: 20 }], NOW),
    /يرجى اختيار المخزن قبل التحويل/,
  );
});

test('QTN-05: مفتاح المدفوعات يُقرأ بصيغه ويُغلق افتراضيًا', () => {
  const base = [{ Period: 20 }];
  assert.equal(queries.resolveQuotationConvertOptions(
    { goToPayments: true }, { WarehouseID: 2 }, base, NOW).goToPayments, true);
  assert.equal(queries.resolveQuotationConvertOptions(
    { openPaymentsAfterConvert: 'true' }, { WarehouseID: 2 }, base, NOW).goToPayments, true);
  assert.equal(queries.resolveQuotationConvertOptions(
    { goToPayments: false }, { WarehouseID: 2 }, base, NOW).goToPayments, false);
  assert.equal(queries.resolveQuotationConvertOptions(
    {}, { WarehouseID: 2 }, base, NOW).goToPayments, false);
});

// ═══════════════ التحويل الكامل (محاكاة) ═══════════════

test('QTN-05: تحويل بمخزن صريح وتاريخ تسليم ومفتاح مدفوعات مع دفعة جزئية', async () => {
  resetDB();
  DB.advances = [{ ChargeID: 41, ChargeAmount: 400, ChargeDescription: 'دفعة مقدمة' }];
  const delivery = new Date();
  delivery.setDate(delivery.getDate() + 45);
  const result = await queries.convertQuotationToInvoice(10, {
    warehouseId: 1,
    deliveryDate: delivery.toISOString().slice(0, 10),
    goToPayments: true,
    selectedAdvanceChargeIds: [41],
  }, AUTH);

  assert.equal(DB.committed, true);
  assert.equal(DB.saleInsert.warehouseId, 1);
  assert.equal(ymd(DB.saleInsert.date), ymd(new Date())); // فاتورة اليوم
  assert.equal(result.warehouseId, 1);
  assert.equal(result.appliedAdvanceTotal, 400);
  assert.equal(result.remainingAfterAdvances, 600);
  assert.equal(result.goToPayments, true);
  assert.equal(result.openPayments, true); // مفتاح مفتوح + متبقٍّ
  assert.deepEqual(DB.appliedAdvances, [41]);
});

test('QTN-05: مفتاح المدفوعات لا يفتح عند تسديد كامل بالدفعات المقدمة', async () => {
  resetDB();
  DB.advances = [{ ChargeID: 41, ChargeAmount: 1000, ChargeDescription: 'دفعة مقدمة' }];
  const result = await queries.convertQuotationToInvoice(10, {
    goToPayments: true,
    selectedAdvanceChargeIds: [41],
  }, AUTH);
  assert.equal(result.remainingAfterAdvances, 0);
  assert.equal(result.openPayments, false);
  assert.equal(result.warehouseId, 2); // مخزن العرض — نسخة قديمة بلا حقول
});

test('QTN-05: دفعات مقدمة تتجاوز إجمالي العرض تُرفض قبل أي تطبيق', async () => {
  resetDB();
  DB.advances = [{ ChargeID: 41, ChargeAmount: 1200, ChargeDescription: 'دفعة مقدمة' }];
  await assert.rejects(
    () => queries.convertQuotationToInvoice(10, {
      selectedAdvanceChargeIds: [41],
    }, AUTH),
    (err) => err.statusCode === 400
      && err.message === 'إجمالي الدفعات المقدمة المختارة أكبر من إجمالي عرض السعر.',
  );
  assert.deepEqual(DB.appliedAdvances, []);
  assert.equal(DB.committed, false);
});

test('QTN-05: مخزن صريح غير مفعّل أو غير موجود يُرفض، وبلا أي مخزن يُرفض', async () => {
  resetDB();
  await assert.rejects(
    () => queries.convertQuotationToInvoice(10, { warehouseId: 3 }, AUTH),
    /المخزن المختار غير موجود أو غير مفعّل/,
  );
  resetDB();
  await assert.rejects(
    () => queries.convertQuotationToInvoice(10, { warehouseId: 99 }, AUTH),
    /المخزن المختار غير موجود أو غير مفعّل/,
  );
  resetDB();
  DB.quotation.WarehouseID = null;
  await assert.rejects(
    () => queries.convertQuotationToInvoice(10, {}, AUTH),
    (err) => err.message === 'يرجى اختيار المخزن قبل التحويل.',
  );
  assert.equal(DB.saleInsert, null);
});
