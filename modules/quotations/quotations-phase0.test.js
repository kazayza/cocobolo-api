// اختبارات المرحلة ٠ — عنقود العروض (QTN-02 / QTN-03 / QTN-11):
// ١) حذف عرض بحالة Sent/Accepted/Converted يُرفض برسالة بلازور،
//    وحذف Draft/Rejected/Expired يمر.
// ٢) مغادرة Accepted/Rejected عبر changeQuotationStatus تُصفّر بيانات
//    القبول/الرفض، والدخول إليهما يملؤها (سبب الرفض ذرّيًا في نفس التحديث).
// ٣) تحديث العرض يتجاهل status من جسم الطلب (تبقى الحالة المخزّنة)،
//    وإبطال القبول المالي ما زال يفرض Draft.
// مرجع بلازور: Services/QuotationService.cs — DeleteQuotationAsync
// (:1478)، ChangeStatusAsync (:1345، التصفير :1411-1418)،
// AllowedTransitions (:38-46)، UpdateQuotationAsync إبطال القبول (:1113-1183).
// التشغيل: node --test modules/quotations/quotations-phase0.test.js

const { test } = require('node:test');
const assert = require('node:assert/strict');

// ── قاعدة بيانات وهمية عاملة قبل تحميل الاستعلامات ──────────────
function makeType(name) {
  const fn = (...args) => ({ __type: name, args });
  fn.MAX = 'MAX';
  return fn;
}

const DB = {
  quotation: null,
  details: [],
  products: [],
  deleted: false,
  lastSaveUpdate: null,
  lastStatusUpdate: null,
};

function resetDB() {
  DB.quotation = null;
  DB.details = [];
  DB.products = [];
  DB.deleted = false;
  DB.lastSaveUpdate = null;
  DB.lastStatusUpdate = null;
}

function baseQuotation(overrides = {}) {
  return {
    QuotationID: 10,
    ReferenceNumber: 'QT-2026-00010',
    QuotationDate: new Date('2026-01-01'),
    ValidUntil: null,
    PartyID: 3,
    WarehouseID: null,
    OpportunityID: null,
    EmpId: 5,
    TotalAmount: 1000,
    DiscountAmount: 0,
    GrandTotal: 1000,
    Notes: null,
    Status: 'Draft',
    InvoiceID: null,
    CreatedBy: 'seller',
    AcceptedAt: null,
    AcceptedBy: null,
    RejectedAt: null,
    RejectedBy: null,
    RejectionReason: null,
    ...overrides,
  };
}

function baseProduct() {
  return {
    ProductID: 1,
    ProductName: 'طاولة',
    ProductDescription: '',
    Customer: null,
    SuggestedSalePriceCClass: 900,
    SuggestedSalePrice: 1000,
    SuggestedSalePriceElite: 1100,
    PurchasePriceCClass: 500,
    PurchasePrice: 600,
    PurchasePriceElite: 700,
    Period: 10,
  };
}

function dispatch(text, params) {
  const sqlText = String(text).replace(/\s+/g, ' ');
  if (sqlText.includes('SELECT * FROM Quotations WITH (UPDLOCK, HOLDLOCK)')) {
    return { recordset: DB.quotation ? [{ ...DB.quotation }] : [] };
  }
  if (sqlText.includes('FROM Products WITH (UPDLOCK)')) {
    return { recordset: DB.products.map((p) => ({ ...p })) };
  }
  if (sqlText.includes('SELECT ProductID, Quantity, UnitPrice, SelectedAlternativeID, PricingTier FROM QuotationDetails')) {
    return { recordset: DB.details.map((d) => ({ ...d })) };
  }
  if (sqlText.includes('SELECT QuotationDetailID FROM QuotationDetails')) {
    return { recordset: DB.details.map((d) => ({ QuotationDetailID: d.QuotationDetailID })) };
  }
  if (sqlText.includes('UPDATE Quotations SET') && sqlText.includes('QuotationDate = @date')) {
    DB.lastSaveUpdate = { text: sqlText, params: { ...params } };
    if (DB.quotation) {
      DB.quotation.Status = params.status;
      if (sqlText.includes('AcceptedAt = NULL')) {
        DB.quotation.AcceptedAt = null;
        DB.quotation.AcceptedBy = null;
        DB.quotation.RejectedAt = null;
        DB.quotation.RejectedBy = null;
        DB.quotation.RejectionReason = null;
      }
    }
    return { recordset: [], rowsAffected: [1] };
  }
  if (sqlText.includes('UPDATE Quotations SET') && sqlText.includes('AcceptedAt = CASE')) {
    DB.lastStatusUpdate = { text: sqlText, params: { ...params } };
    const q = DB.quotation;
    if (q) {
      q.Status = params.status;
      if (params.status === 'Accepted') {
        q.AcceptedAt = new Date();
        q.AcceptedBy = params.actor;
      } else if (params.clearAccepted === 1) {
        q.AcceptedAt = null;
        q.AcceptedBy = null;
      }
      if (params.status === 'Rejected') {
        q.RejectedAt = new Date();
        q.RejectedBy = params.actor;
        q.RejectionReason = params.reason;
      } else if (params.clearRejected === 1) {
        q.RejectedAt = null;
        q.RejectedBy = null;
        q.RejectionReason = null;
      }
    }
    return { recordset: [], rowsAffected: [1] };
  }
  if (sqlText.includes('UPDATE Quotations SET ReferenceNumber')) return { recordset: [] };
  if (sqlText.includes('INSERT INTO Quotations')) return { recordset: [{ QuotationID: 77 }] };
  if (sqlText.includes('INSERT INTO QuotationDetails')) return { recordset: [{ QuotationDetailID: 500 }] };
  if (sqlText.includes('UPDATE QuotationDetails SET')) return { recordset: [] };
  if (sqlText.includes('DELETE FROM QuotationDetails')) return { recordset: [] };
  if (sqlText.includes('UPDATE SalesOpportunities')) return { recordset: [] };
  if (sqlText.includes('DELETE FROM AdditionalCharges')) return { recordset: [] };
  if (sqlText.includes('DELETE FROM Quotations WHERE')) {
    DB.deleted = true;
    DB.quotation = null;
    return { recordset: [] };
  }
  if (sqlText.includes('INSERT INTO [dbo].[Audit_Log]')) return { recordset: [] };
  throw new Error(`استعلام غير متوقع في الاختبارات: ${sqlText.slice(0, 140)}`);
}

class FakeRequest {
  constructor() {
    this.params = {};
  }
  input(name, type, value) {
    this.params[name] = value !== undefined ? value : type;
    return this;
  }
  async query(text) {
    return dispatch(text, this.params);
  }
}

class FakeTransaction {
  async begin() {}
  async commit() {}
  async rollback() {}
  request() {
    return new FakeRequest();
  }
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

const ADMIN = { username: 'admin', role: 'Admin', employeeId: 1, claims: new Set() };

// ═══════════════ QTN-02: بوابة حالة الحذف ═══════════════

test('QTN-02: حذف عرض Sent يُرفض برسالة بلازور', async () => {
  resetDB();
  DB.quotation = baseQuotation({ Status: 'Sent' });
  await assert.rejects(
    () => queries.deleteQuotation(10, 'admin'),
    (err) => {
      assert.equal(err.statusCode, 400);
      assert.equal(err.message, 'لا يمكن حذف عرض سعر بحالة «تم الإرسال». الحذف متاح فقط للمسودات والمرفوضة والمنتهية.');
      return true;
    },
  );
  assert.equal(DB.deleted, false);
});

test('QTN-02: حذف عرض Accepted يُرفض، والمحوّل لفاتورة يُرفض برسالة التحويل', async () => {
  resetDB();
  DB.quotation = baseQuotation({ Status: 'Accepted' });
  await assert.rejects(() => queries.deleteQuotation(10, 'admin'), /بحالة «مقبول»/);

  resetDB();
  DB.quotation = baseQuotation({ Status: 'Converted' });
  await assert.rejects(() => queries.deleteQuotation(10, 'admin'), /بحالة «تحوّل لفاتورة»/);

  resetDB();
  DB.quotation = baseQuotation({ Status: 'Draft', InvoiceID: 55 });
  await assert.rejects(
    () => queries.deleteQuotation(10, 'admin'),
    (err) => err.message === 'لا يمكن حذف عرض سعر تم تحويله لفاتورة.',
  );
  assert.equal(DB.deleted, false);
});

test('QTN-02: حذف Draft وRejected وExpired يمر', async () => {
  for (const status of ['Draft', 'Rejected', 'Expired']) {
    resetDB();
    DB.quotation = baseQuotation({ Status: status });
    const ok = await queries.deleteQuotation(10, 'admin');
    assert.equal(ok, true);
    assert.equal(DB.deleted, true, `الحالة ${status} يجب أن تُحذف`);
  }
});

// ═══════════════ QTN-03: تصفير بيانات القبول/الرفض ═══════════════

test('QTN-03: مغادرة Accepted إلى Expired تُصفّر AcceptedAt/AcceptedBy', async () => {
  resetDB();
  DB.quotation = baseQuotation({
    Status: 'Accepted',
    AcceptedAt: new Date('2026-01-02'),
    AcceptedBy: 'أحمد العميل (Public Link)',
  });
  const result = await queries.changeQuotationStatus(10, 'Expired', 'admin', {});
  assert.equal(result.newStatus, 'Expired');
  assert.equal(DB.lastStatusUpdate.params.clearAccepted, 1);
  assert.equal(DB.quotation.AcceptedAt, null);
  assert.equal(DB.quotation.AcceptedBy, null);
});

test('QTN-03: مغادرة Rejected إلى Draft تُصفّر بيانات الرفض وسببه', async () => {
  resetDB();
  DB.quotation = baseQuotation({
    Status: 'Rejected',
    RejectedAt: new Date('2026-01-02'),
    RejectedBy: 'أحمد العميل (Public Link)',
    RejectionReason: 'السعر مرتفع',
  });
  await queries.changeQuotationStatus(10, 'Draft', 'admin', {});
  assert.equal(DB.lastStatusUpdate.params.clearRejected, 1);
  assert.equal(DB.quotation.RejectedAt, null);
  assert.equal(DB.quotation.RejectedBy, null);
  assert.equal(DB.quotation.RejectionReason, null);
});

test('QTN-03: الدخول إلى Rejected يحفظ السبب ذرّيًا في نفس التحديث، والدخول إلى Accepted يملأ بياناته', async () => {
  resetDB();
  DB.quotation = baseQuotation({ Status: 'Sent' });
  await queries.changeQuotationStatus(10, 'Rejected', 'العميل (Public Link)', { isPublic: true, reason: 'السعر مرتفع' });
  assert.equal(DB.lastStatusUpdate.params.clearAccepted, 0);
  assert.equal(DB.lastStatusUpdate.params.clearRejected, 0);
  assert.equal(DB.quotation.RejectedBy, 'العميل (Public Link)');
  assert.equal(DB.quotation.RejectionReason, 'السعر مرتفع');

  resetDB();
  DB.quotation = baseQuotation({ Status: 'Sent' });
  await queries.changeQuotationStatus(10, 'Accepted', 'العميل (Public Link)', { isPublic: true });
  assert.equal(DB.quotation.AcceptedBy, 'العميل (Public Link)');
  assert.ok(DB.quotation.AcceptedAt instanceof Date);
});

test('QTN-03: انتقال خارج المصفوفة يُرفض (Accepted إلى Sent)', async () => {
  resetDB();
  DB.quotation = baseQuotation({ Status: 'Accepted', AcceptedAt: new Date(), AcceptedBy: 'x' });
  await assert.rejects(() => queries.changeQuotationStatus(10, 'Sent', 'admin', {}), /لا يمكن تغيير الحالة/);
  assert.equal(DB.quotation.Status, 'Accepted');
});

// ═══════════════ QTN-11: تجاهل status في جسم التحديث ═══════════════

function savePayload(overrides = {}) {
  return {
    partyId: 3,
    quotationDate: '2026-01-01',
    validUntil: null,
    discountAmount: 0,
    items: [{ productId: 1, quantity: 1, unitPrice: 1000, pricingTier: 'Premium', quotationDetailId: 1 }],
    ...overrides,
  };
}

test('QTN-11: تحديث عرض Sent بجسم يحمل status=Accepted يبقي الحالة Sent', async () => {
  resetDB();
  DB.quotation = baseQuotation({ Status: 'Sent' });
  DB.details = [{ QuotationDetailID: 1, ProductID: 1, Quantity: 1, UnitPrice: 1000, SelectedAlternativeID: null, PricingTier: 'Premium' }];
  DB.products = [baseProduct()];
  await queries.saveQuotation(10, savePayload({ status: 'Accepted' }), ADMIN);
  assert.equal(DB.lastSaveUpdate.params.status, 'Sent');
  assert.equal(DB.quotation.Status, 'Sent');
});

test('QTN-11: تحديث مسودة بجسم يحمل status=Sent يبقي الحالة Draft', async () => {
  resetDB();
  DB.quotation = baseQuotation({ Status: 'Draft' });
  DB.details = [{ QuotationDetailID: 1, ProductID: 1, Quantity: 1, UnitPrice: 1000, SelectedAlternativeID: null, PricingTier: 'Premium' }];
  DB.products = [baseProduct()];
  await queries.saveQuotation(10, savePayload({ status: 'Sent' }), ADMIN);
  assert.equal(DB.lastSaveUpdate.params.status, 'Draft');
  assert.equal(DB.quotation.Status, 'Draft');
});

test('QTN-11/QTN-03: تعديل مالي على عرض مقبول ما زال يُبطل القبول ويعيده Draft ببيانات مصفّرة', async () => {
  resetDB();
  DB.quotation = baseQuotation({
    Status: 'Accepted',
    AcceptedAt: new Date('2026-01-02'),
    AcceptedBy: 'العميل (Public Link)',
  });
  DB.details = [{ QuotationDetailID: 1, ProductID: 1, Quantity: 1, UnitPrice: 1000, SelectedAlternativeID: null, PricingTier: 'Premium' }];
  DB.products = [baseProduct()];
  const result = await queries.saveQuotation(10, savePayload({ status: 'Accepted', items: [{ productId: 1, quantity: 1, unitPrice: 1200, pricingTier: 'Premium', quotationDetailId: 1 }] }), ADMIN);
  assert.equal(result.acceptanceVoided, true);
  assert.equal(DB.lastSaveUpdate.params.status, 'Draft');
  assert.equal(DB.quotation.AcceptedAt, null);
  assert.equal(DB.quotation.AcceptedBy, null);
});
