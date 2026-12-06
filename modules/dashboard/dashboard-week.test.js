// اختبارات مُحاكاة (stubbed) لمفاتيح ملخص الداشبورد الجديدة:
// salesWeek (مصفوفة ٧ أيام) و salesPrevWeekTotal و pendingInvoices —
// بلا أي قاعدة بيانات حية. تُستبدل core/database بذاكرة وهمية تنفذ
// دلالات الاستعلامات (نوافذ الأيام ونطاق CreatedBy وتعريف المتبقي
// GrandTotal > PaidAmount كما في transactions.queries) على جدول
// Transactions وهمي بتواريخ نسبية لليوم.
// التشغيل: node --test modules/dashboard/dashboard-week.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');

// ── أدوات التاريخ (نفس صيغة بناء مفاتيح الأيام في كود الإنتاج) ──
function dayKey(offset) {
  const d = new Date();
  d.setDate(d.getDate() - offset);
  return d.toISOString().slice(0, 10);
}

// ── جدول Transactions الوهمي ─────────────────────────────────
// offset = عدد الأيام قبل اليوم. الحقول: النوع، الحالة، الإجمالي،
// المدفوع (PaidAmount عمود على الصف نفسه)، والمنشئ.
const TX = [
  { offset: 0,  type: 'Sale',     status: null,        grand: 1000, paid: 400,  by: 'seller1' },
  { offset: 0,  type: 'Sale',     status: null,        grand: 500,  paid: 500,  by: 'other' },
  { offset: 0,  type: 'Sale',     status: 'Cancelled', grand: 700,  paid: 0,    by: 'seller1' },
  { offset: 2,  type: 'Sale',     status: null,        grand: 300,  paid: 0,    by: 'seller1' },
  { offset: 3,  type: 'Purchase', status: null,        grand: 9999, paid: 0,    by: 'seller1' },
  { offset: 6,  type: 'Sale',     status: null,        grand: 200,  paid: 200,  by: 'other' },
  { offset: 7,  type: 'Sale',     status: null,        grand: 900,  paid: 100,  by: 'seller1' },
  { offset: 13, type: 'Sale',     status: null,        grand: 800,  paid: 0,    by: 'other' },
  { offset: 14, type: 'Sale',     status: null,        grand: 5000, paid: 0,    by: 'seller1' },
];

const isSaleOpen = (t) => t.type === 'Sale' && t.status !== 'Cancelled';
const inScope = (t, scoped, username) => !scoped || t.by === username;

// ── تنفيذ وهمي بدلالات SQL نفسها ─────────────────────────────
const issuedQueries = [];

function executeQuery(text, params) {
  issuedQueries.push(text);
  const scoped = text.includes('CreatedBy = @username');
  const username = params.username;

  // استعلام سلسلة الأسبوع: تجميع يومي لمبيعات آخر ٧ أيام
  if (text.includes('GROUP BY CAST(TransactionDate AS DATE)')) {
    const byDay = new Map();
    for (const t of TX) {
      if (!isSaleOpen(t) || t.offset > 6 || !inScope(t, scoped, username)) continue;
      const key = dayKey(t.offset);
      byDay.set(key, (byDay.get(key) || 0) + t.grand);
    }
    return {
      recordset: [...byDay.entries()].map(([key, total]) => ({
        d: new Date(`${key}T00:00:00.000Z`),
        total,
      })),
    };
  }

  // الاستعلام الرئيسي: صف واحد بالمفاتيح المحسوبة من الجدول الوهمي
  const sum = (pred) => TX.filter((t) => isSaleOpen(t) && inScope(t, scoped, username) && pred(t))
    .reduce((s, t) => s + t.grand, 0);
  const row = {
    salesToday: sum((t) => t.offset === 0),
    salesPrevWeekTotal: sum((t) => t.offset >= 7 && t.offset <= 13),
    pendingInvoices: TX.filter((t) => isSaleOpen(t) && inScope(t, scoped, username) && t.grand > t.paid).length,
    unreadCount: 0,
  };
  return { recordset: [row] };
}

class FakeRequest {
  constructor() { this.params = {}; }
  input(name, _type, value) { this.params[name] = value; return this; }
  async query(text) { return executeQuery(text, this.params); }
}
const fakePool = { request: () => new FakeRequest() };
const fakeSql = {
  Int: 'Int', BigInt: 'BigInt', Date: 'Date', DateTime: 'DateTime',
  NVarChar: () => 'NVarChar', Decimal: () => 'Decimal', MAX: -1,
};
const fakeDb = { sql: fakeSql, connectDB: async () => fakePool, getPool: () => fakePool };
const dbPath = require.resolve('../../core/database');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: fakeDb };

const q = require('./dashboard.queries');

function expectedWeek(totalsByOffset) {
  const out = [];
  for (let offset = 6; offset >= 0; offset--) {
    out.push({ Date: dayKey(offset), Total: totalsByOffset[offset] || 0 });
  }
  return out;
}

test('Admin: salesWeek سبعة أيام مهيكلة من الأقدم للأحدث مع ملء الأصفار', async () => {
  issuedQueries.length = 0;
  const stats = await q.getDashboardStats(1, 'admin', 'Admin', null);
  assert.deepEqual(stats.salesWeek, expectedWeek({ 0: 1500, 2: 300, 6: 200 }));
  assert.equal(stats.salesWeek.length, 7);
  assert.equal(stats.salesWeek[6].Date, dayKey(0)); // آخر عنصر هو اليوم
});

test('Admin: salesPrevWeekTotal نافذة [اليوم-13، اليوم-7] و pendingInvoices بتعريف المتبقي', async () => {
  const stats = await q.getDashboardStats(1, 'admin', 'Admin', null);
  assert.equal(stats.salesToday, 1500);
  assert.equal(stats.salesPrevWeekTotal, 1700); // 900 (اليوم-7) + 800 (اليوم-13)؛ اليوم-14 خارج النافذة
  assert.equal(stats.pendingInvoices, 5); // كل بيع مفتوح GrandTotal > PaidAmount بلا حد زمني
});

test('Admin: عقد SQL — نافذتا الأسبوع السابق وتعريف المتبقي GrandTotal > PaidAmount', async () => {
  issuedQueries.length = 0;
  await q.getDashboardStats(1, 'admin', 'Admin', null);
  const main = issuedQueries.find((t) => t.includes('as salesToday'));
  assert.ok(main.includes('as salesPrevWeekTotal'));
  assert.ok(main.includes('DATEADD(DAY,-13,CAST(GETDATE() AS DATE))'));
  assert.ok(main.includes('DATEADD(DAY,-7,CAST(GETDATE() AS DATE))'));
  assert.ok(main.includes('AND GrandTotal > PaidAmount) as pendingInvoices'));
});

test('Sales: نفس المفاتيح بنطاق CreatedBy = @username كما في salesToday', async () => {
  issuedQueries.length = 0;
  const stats = await q.getDashboardStats(2, 'seller1', 'Sales', 7);
  assert.deepEqual(stats.salesWeek, expectedWeek({ 0: 1000, 2: 300 }));
  assert.equal(stats.salesPrevWeekTotal, 900); // صفقة «other» في اليوم-13 خارج النطاق
  assert.equal(stats.pendingInvoices, 4); // صفوف seller1 فقط
  const main = issuedQueries.find((t) => t.includes('as salesToday'));
  assert.ok(main.includes('AND GrandTotal > PaidAmount AND CreatedBy = @username) as pendingInvoices'));
  const week = issuedQueries.find((t) => t.includes('GROUP BY CAST(TransactionDate AS DATE)'));
  assert.ok(week.includes('CreatedBy = @username'));
});

test('Account: لا salesWeek ولا استعلام أسبوع — الأدوار بلا salesToday كما هي', async () => {
  issuedQueries.length = 0;
  const stats = await q.getDashboardStats(3, 'acc', 'AccountManager', null);
  assert.equal('salesWeek' in stats, false);
  assert.equal(issuedQueries.some((t) => t.includes('GROUP BY CAST(TransactionDate AS DATE)')), false);
});
