// اختبارات QTN-01 — الرد العام على العرض عبر الـ API:
// مرآة مسار بلازور العام (Program.cs:772-830): الرد لعرض «Sent» فقط،
// واسم المستجيب من سجل العميل المرتبط بالعرض لا من جسم الطلب،
// وسبب الرفض يمر مع تغيير الحالة في عملية واحدة.
// التشغيل: node --test modules/quotations/quotations-public-respond.test.js

const { test } = require('node:test');
const assert = require('node:assert/strict');

const DB = {
  quote: null,
  statusCall: null,
};

function resetDB() {
  DB.quote = null;
  DB.statusCall = null;
}

// ── وحدات وهمية في ذاكرة التحميل قبل تحميل المتحكم ──────────────
function stub(modulePath, exports) {
  const resolved = require.resolve(modulePath);
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
}

stub('../../core/database', {
  sql: { NVarChar: () => ({}), Int: () => ({}) },
  connectDB: async () => { throw new Error('لا قاعدة في هذا الاختبار'); },
});
stub('./quotations.queries', {
  getPublicQuotation: async () => (DB.quote ? { ...DB.quote } : null),
  changeQuotationStatus: async (id, status, actor, options) => {
    DB.statusCall = { id, status, actor, options };
    return { oldStatus: DB.quote.Status, newStatus: status, unchanged: false };
  },
  getQuotationById: async () => null,
});
stub('../notifications/notifications.queries', {
  createNotification: async () => {},
  createNotificationSmart: async () => {},
});

const controller = require('./quotations.controller');

function fakeRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}

function sentQuote(overrides = {}) {
  return {
    QuotationID: 10,
    Status: 'Sent',
    InvoiceID: null,
    ValidUntil: null,
    PartyName: 'شركة النور',
    ...overrides,
  };
}

async function respond(body, quote) {
  resetDB();
  DB.quote = quote;
  const res = fakeRes();
  await controller.publicRespond({ params: { id: '10' }, body }, res);
  return res;
}

test('QTN-01: رد على عرض Draft يُرفض — الرد لحالة Sent فقط', async () => {
  const res = await respond({ response: 'Accepted' }, sentQuote({ Status: 'Draft' }));
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.success, false);
  assert.equal(res.body.message, 'هذا العرض غير متاح للرد حالياً.');
  assert.equal(DB.statusCall, null);
});

test('QTN-01: رد على عرض Expired يُرفض بنفس قاعدة Sent فقط', async () => {
  const res = await respond({ response: 'Rejected', reason: 'x' }, sentQuote({ Status: 'Expired' }));
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.message, 'هذا العرض غير متاح للرد حالياً.');
  assert.equal(DB.statusCall, null);
});

test('QTN-01: اسم المستجيب من سجل العميل لا من جسم الطلب', async () => {
  const res = await respond(
    { response: 'Accepted', customerName: 'اسم مزيف من الطلب' },
    sentQuote(),
  );
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.success, true);
  assert.equal(DB.statusCall.actor, 'شركة النور (Public Link)');
  assert.equal(DB.statusCall.status, 'Accepted');
});

test('QTN-01: الرفض يمرّر السبب مع تغيير الحالة ذرّيًا (استدعاء واحد)', async () => {
  const res = await respond(
    { response: 'Rejected', reason: '  السعر مرتفع  ' },
    sentQuote(),
  );
  assert.equal(res.statusCode, 200);
  assert.equal(DB.statusCall.status, 'Rejected');
  assert.equal(DB.statusCall.options.isPublic, true);
  assert.equal(DB.statusCall.options.reason, 'السعر مرتفع');
});

test('QTN-01: رد مكرر على مقبول/مرفوض يُرفض برسالة بلازور', async () => {
  const accepted = await respond({ response: 'Accepted' }, sentQuote({ Status: 'Accepted' }));
  assert.equal(accepted.statusCode, 400);
  assert.equal(accepted.body.message, 'تم تسجيل ردك مسبقاً (موافقة)');

  const rejected = await respond({ response: 'Rejected' }, sentQuote({ Status: 'Rejected' }));
  assert.equal(rejected.statusCode, 400);
  assert.equal(rejected.body.message, 'تم تسجيل ردك مسبقاً (رفض)');
});

test('QTN-01: عرض محوّل لفاتورة يُرفض، ورد غير صالح يُرفض، وغياب الرد يُرفض', async () => {
  const converted = await respond({ response: 'Accepted' }, sentQuote({ InvoiceID: 9 }));
  assert.equal(converted.statusCode, 400);
  assert.equal(converted.body.message, 'هذا العرض تم تحويله لفاتورة بالفعل');

  const invalid = await respond({ response: 'Maybe' }, sentQuote());
  assert.equal(invalid.statusCode, 400);
  assert.equal(invalid.body.message, 'الرد يجب أن يكون Accepted أو Rejected');

  const missing = await respond({}, sentQuote());
  assert.equal(missing.statusCode, 400);
  assert.equal(missing.body.message, 'الرد مطلوب');
});

test('QTN-01: عرض Sent منتهي الصلاحية يُرفض', async () => {
  const past = new Date(Date.now() - 24 * 3600 * 1000);
  const res = await respond({ response: 'Accepted' }, sentQuote({ ValidUntil: past }));
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.message, 'انتهت صلاحية هذا العرض.');
  assert.equal(DB.statusCall, null);
});

test('QTN-01: صيغ التوافق القديمة (status / accepted) تعمل واسم المستجيب من العميل دائمًا', async () => {
  const byStatus = await respond({ status: 'Accepted', customerName: 'مزيف' }, sentQuote());
  assert.equal(byStatus.statusCode, 200);
  assert.equal(DB.statusCall.actor, 'شركة النور (Public Link)');

  const byAccepted = await respond({ accepted: false, reason: 'لا يناسبني' }, sentQuote());
  assert.equal(byAccepted.statusCode, 200);
  assert.equal(DB.statusCall.status, 'Rejected');
  assert.equal(DB.statusCall.options.reason, 'لا يناسبني');
});
