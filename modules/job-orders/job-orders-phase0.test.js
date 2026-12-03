// اختبارات مُحاكاة (stubbed) لبند INV-11 — بلا قاعدة حية.
// تعريف قائمة أوامر التشغيل مرآة JobOrders.razor:610-613 حرفيًا:
// فواتير بيع غير ملغاة + فواتير شراء غير ملغاة بشرط ألا تكون مرآة
// (ReferenceType لا يبدأ بـ "MirrorOf:") — بدل القصر القديم على
// ReferenceType = 'PurchaseInvoice'.
// المُحاكي يقيّم شرط الشراء من نص الاستعلام نفسه (مرآة أم قصر قديم)،
// حتى يفشل الاختبار فعليًا إن رجع التعريف الضيّق.
// التشغيل: node --test modules/job-orders/job-orders-phase0.test.js

const { test } = require('node:test');
const assert = require('node:assert/strict');

const state = { store: null };

function resetStore() {
  state.store = {
    transactions: [
      { TransactionID: 1, TransactionType: 'Sale', ReferenceType: 'SaleInvoice', InvoiceStatus: 'Active', IsDelivered: 0, PartyID: 11 },
      { TransactionID: 2, TransactionType: 'Purchase', ReferenceType: null, InvoiceStatus: 'Active', IsDelivered: 0, PartyID: 12 },
      { TransactionID: 3, TransactionType: 'Purchase', ReferenceType: 'PurchaseInvoice', InvoiceStatus: null, IsDelivered: 0, PartyID: 12 },
      { TransactionID: 4, TransactionType: 'Purchase', ReferenceType: 'MirrorOf:99', InvoiceStatus: 'Active', IsDelivered: 0, PartyID: 12 },
      { TransactionID: 5, TransactionType: 'Purchase', ReferenceType: 'SupplierBill', InvoiceStatus: 'Active', IsDelivered: 0, PartyID: 12 },
      { TransactionID: 6, TransactionType: 'Sale', ReferenceType: 'SaleInvoice', InvoiceStatus: 'Cancelled', IsDelivered: 0, PartyID: 11 },
      { TransactionID: 7, TransactionType: 'Purchase', ReferenceType: 'MirrorOf:100', InvoiceStatus: 'Active', IsDelivered: 0, PartyID: 12 },
    ],
  };
}
resetStore();

// تقييم تعريف بلازور/التعريف القديم من نص الاستعلام كما هو مكتوب في الخادم
function matchesDefinition(text, t) {
  if (!(t.InvoiceStatus == null || t.InvoiceStatus !== 'Cancelled')) return false;
  if (t.TransactionType === 'Sale') return true;
  if (t.TransactionType !== 'Purchase') return false;
  if (text.includes("NOT LIKE 'MirrorOf:%'")) {
    return t.ReferenceType == null || !String(t.ReferenceType).startsWith('MirrorOf:');
  }
  if (text.includes("ReferenceType = 'PurchaseInvoice'")) {
    return t.ReferenceType === 'PurchaseInvoice';
  }
  return false;
}

function executeQuery(rawText, p) {
  const text = rawText.replace(/\s+/g, ' ');
  const s = state.store;

  // قائمة الأوامر
  if (text.includes('FROM Transactions t') && text.includes('COUNT(*) OVER()')) {
    const rows = s.transactions
      .filter((t) => matchesDefinition(text, t))
      .map((t) => ({ ...t, PartyName: 'طرف', Phone: null, TotalRows: 0 }));
    for (const r of rows) r.TotalRows = rows.length;
    return { recordset: rows };
  }
  // إحصائيات الأوامر (نفس buildWhere)
  if (text.includes('FROM Transactions t') && text.includes('COUNT(*) AS TotalCount')) {
    const rows = s.transactions.filter((t) => matchesDefinition(text, t));
    return {
      recordset: [{
        TotalCount: rows.length,
        UndeliveredCount: rows.filter((t) => !t.IsDelivered).length,
        DeliveredCount: 0, OverdueCount: 0, WithAlternativesCount: 0,
      }],
    };
  }
  // ترويسة أمر بالمعرف
  if (text.includes('WHERE t.TransactionID = @id')) {
    const t = s.transactions.find((x) => x.TransactionID === Number(p.id));
    return { recordset: t && matchesDefinition(text, t) ? [{ ...t, PartyName: 'طرف', Phone: null }] : [] };
  }
  // بنود الأمر
  if (text.includes('FROM TransactionDetails d')) {
    return { recordset: [] };
  }
  throw new Error(`unstubbed query: ${text.slice(0, 160)}`);
}

class FakeRequest {
  constructor() { this.params = {}; }
  input(name, _type, value) { this.params[name] = value; return this; }
  async query(text) { return executeQuery(text, this.params); }
}
class FakeTransaction {
  constructor(_pool) { this.snapshot = null; }
  request() { return new FakeRequest(); }
  async begin() { this.snapshot = structuredClone(state.store); }
  async commit() { this.snapshot = null; }
  async rollback() { if (this.snapshot) state.store = this.snapshot; this.snapshot = null; }
}
const fakePool = { request: () => new FakeRequest() };
function NVarCharFn() { return 'NVarChar'; }
NVarCharFn.MAX = -1;
const fakeSql = {
  Int: 'Int', NVarChar: NVarCharFn, Decimal: () => 'Decimal', Date: 'Date',
  DateTime: 'DateTime', DateTime2: 'DateTime2', Bit: 'Bit', MAX: -1,
  ISOLATION_LEVEL: { SERIALIZABLE: 'SERIALIZABLE' },
  Transaction: FakeTransaction, Request: FakeRequest,
};
const fakeDb = { sql: fakeSql, connectDB: async () => fakePool, getPool: () => fakePool };

const dbPath = require.resolve('../../core/database');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: fakeDb };

const q = require('./job-orders.queries');

// ── INV-11: القائمة تشمل شراءً غير مرآة وتستبعد المرآة والملغاة ──────
test('INV-11: job-order list includes non-mirror purchases and excludes mirrors/cancelled', async () => {
  resetStore();
  const { rows, total } = await q.getJobOrders({ delivery: 'all' });
  const ids = rows.map((r) => r.TransactionID).sort((a, b) => a - b);
  // 1 بيع + 2 شراء بلا ReferenceType + 3 شراء PurchaseInvoice + 5 شراء SupplierBill
  assert.deepEqual(ids, [1, 2, 3, 5]);
  assert.equal(total, 4);
});

test('INV-11: job-order stats use the same widened definition', async () => {
  resetStore();
  const stats = await q.getJobOrderStats({ delivery: 'all' });
  assert.equal(stats.TotalCount, 4);
});

test('INV-11: a mirror purchase is not a job order by id; a plain purchase is', async () => {
  resetStore();
  assert.equal(await q.getJobOrderById(4), null);
  assert.equal(await q.getJobOrderById(7), null);
  const plain = await q.getJobOrderById(2);
  assert.ok(plain);
  assert.equal(plain.TransactionID, 2);
});
