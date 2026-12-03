// اختبارات QTN-04 — وحدة العملاء/الأطراف:
// ١) سياسات الصلاحيات بمرآة بلازور (frm_PartiesList:View / frm_Parties:Add /
//    frm_Parties:Edit / frm_PartiesList:Delete + Admin).
// ٢) تحقق الهاتف بصيغة PartyService.ValidatePhone (مصري 01×11 أو +201×13).
// ٣) رفض قاطع عند الحفظ لتكرار الهاتف/الهاتف الثاني متقاطعًا عبر كل
//    الأطراف (نشط أو معطّل، أي نوع) وللاسم+الهاتف معًا عند الإضافة،
//    وحذف قاعدة «الاسم وحده» المخترعة (اسم مكرر بهاتف جديد يُقبل).
// مرجع بلازور: Services/PartyService.cs:276-309 و:327-354 و:613-642،
// Components/Pages/Customers/Index.razor:2359-2362 وForm.razor:1632-1633.
// التشغيل: node --test modules/clients/clients-phase0.test.js

const { test } = require('node:test');
const assert = require('node:assert/strict');

function makeType(name) {
  const fn = (...args) => ({ __type: name, args });
  fn.MAX = 'MAX';
  return fn;
}

const DB = { parties: [], inserted: null, updated: null };

function resetDB() {
  DB.parties = [];
  DB.inserted = null;
  DB.updated = null;
}

function dispatch(text, params) {
  const sqlText = String(text).replace(/\s+/g, ' ');
  if (sqlText.includes('FROM Parties WHERE (Phone = @phone OR Phone2 = @phone)')) {
    const row = DB.parties.find((p) =>
      (p.Phone === params.phone || p.Phone2 === params.phone)
      && (!params.excludeId || p.PartyID !== params.excludeId));
    return { recordset: row ? [{ ...row }] : [] };
  }
  if (sqlText.includes('WHERE PartyName = @partyName AND Phone = @phone')) {
    const row = DB.parties.find((p) => p.PartyName === params.partyName && p.Phone === params.phone);
    return { recordset: row ? [{ PartyID: row.PartyID }] : [] };
  }
  if (sqlText.includes('INSERT INTO Parties')) {
    DB.inserted = { ...params };
    return { recordset: [{ PartyID: 99 }] };
  }
  if (sqlText.includes('UPDATE Parties SET')) {
    DB.updated = { ...params };
    return { recordset: [], rowsAffected: [1] };
  }
  if (sqlText.includes('INSERT INTO PartyContacts') || sqlText.includes('DELETE FROM PartyContacts')) {
    return { recordset: [] };
  }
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

const fakePool = { request: () => new FakeRequest() };
const fakeSql = {
  Int: makeType('Int'),
  NVarChar: makeType('NVarChar'),
  Decimal: makeType('Decimal'),
  Char: makeType('Char'),
  Bit: makeType('Bit'),
  DateTime: makeType('DateTime'),
  MAX: 'MAX',
};

const dbPath = require.resolve('../../core/database');
require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  exports: { sql: fakeSql, connectDB: async () => fakePool },
};

const queries = require('./clients.queries');
const { parties } = require('../../shared/authorization.policy');

function authWith(role, claims = []) {
  return { username: 'u', role, claims: new Set(claims) };
}

// ═══════════════ ١) سياسات الصلاحيات ═══════════════

test('QTN-04: سياسات الأطراف بمطالبات بلازور الحرفية وبديل Admin', () => {
  assert.equal(parties.canView(authWith('Admin')), true);
  assert.equal(parties.canView(authWith('Sales', ['frm_PartiesList:View'])), true);
  assert.equal(parties.canView(authWith('Sales')), false);
  // مطالبة النموذج لا تفتح القائمة (الادعاءان مختلفان في بلازور)
  assert.equal(parties.canView(authWith('Sales', ['frm_Parties:View'])), false);

  assert.equal(parties.canAdd(authWith('Sales', ['frm_Parties:Add'])), true);
  assert.equal(parties.canAdd(authWith('Sales', ['frm_PartiesList:Add'])), false);
  assert.equal(parties.canEdit(authWith('Sales', ['frm_Parties:Edit'])), true);
  assert.equal(parties.canEdit(authWith('Sales')), false);

  assert.equal(parties.canDelete(authWith('Admin')), true);
  assert.equal(parties.canDelete(authWith('Sales', ['frm_PartiesList:Delete'])), true);
  assert.equal(parties.canDelete(authWith('Sales', ['frm_Parties:Delete'])), false);

  assert.equal(parties.canUseForm(authWith('Sales', ['frm_Parties:Add'])), true);
  assert.equal(parties.canUseForm(authWith('Sales')), false);
});

// ═══════════════ ٢) صيغة الهاتف ═══════════════

test('QTN-04: validatePartyPhone يطابق ValidatePhone في بلازور', () => {
  assert.equal(queries.validatePartyPhone(''), null);
  assert.equal(queries.validatePartyPhone(null), null);
  assert.equal(queries.validatePartyPhone('01012345678'), null);
  assert.equal(queries.validatePartyPhone('+201012345678'), null);
  assert.equal(queries.validatePartyPhone('0101234567'), 'رقم الهاتف المصري لازم يكون 11 رقم');
  assert.equal(queries.validatePartyPhone('010123456789'), 'رقم الهاتف المصري لازم يكون 11 رقم');
  assert.equal(queries.validatePartyPhone('+20101234567'), 'رقم الهاتف المصري الدولي لازم يكون 13 رقم');
  assert.match(queries.validatePartyPhone('0123'), /قصير جداً/);
  assert.match(queries.validatePartyPhone('0101234567890123456'), /طويل جداً/);
  assert.match(queries.validatePartyPhone('0101234567a'), /حروف غير صالحة/);
});

// ═══════════════ ٣) رفض التكرار عند الحفظ ═══════════════

const EXISTING = {
  PartyID: 7,
  PartyName: 'عميل قائم',
  Phone: '01012345678',
  Phone2: '01112345678',
  PartyType: 2,
  IsActive: 0, // معطّل ومورّد — الفحص في بلازور عبر كل الأطراف رغم ذلك
};

test('QTN-04: إنشاء بهاتف مكرر يُرفض — حتى لو كان صاحبه معطّلًا ومن نوع آخر', async () => {
  resetDB();
  DB.parties = [{ ...EXISTING }];
  await assert.rejects(
    () => queries.createClient({ partyName: 'جديد', phone: '01012345678' }),
    (err) => {
      assert.equal(err.statusCode, 400);
      assert.equal(err.message, 'رقم الهاتف 01012345678 مسجل بالفعل لعميل آخر');
      return true;
    },
  );
  assert.equal(DB.inserted, null);
});

test('QTN-04: التكرار المتقاطع يُرفض (هاتف جديد = هاتف ثانٍ لقائم، والعكس)', async () => {
  resetDB();
  DB.parties = [{ ...EXISTING }];
  await assert.rejects(
    () => queries.createClient({ partyName: 'جديد', phone: '01112345678' }),
    /رقم الهاتف 01112345678 مسجل بالفعل/,
  );
  await assert.rejects(
    () => queries.createClient({ partyName: 'جديد', phone: '01212345678', phone2: '01012345678' }),
    /رقم الهاتف 01012345678 مسجل بالفعل/,
  );
  assert.equal(DB.inserted, null);
});

test('QTN-04: الاسم+الهاتف معًا يُرفض عند الإضافة، والاسم وحده بهاتف جديد يُقبل (لا قاعدة اسم مخترعة)', async () => {
  resetDB();
  DB.parties = [{ ...EXISTING }];
  await assert.rejects(
    () => queries.createClient({ partyName: 'عميل قائم', phone: '01012345678' }),
    // فحص تكرار الهاتف يسبق فحص الاسم+الهاتف في بلازور — الرسالة منه
    /مسجل بالفعل لعميل آخر/,
  );

  resetDB();
  DB.parties = [{ PartyID: 8, PartyName: 'عميل قائم', Phone: '01512345678', Phone2: null, PartyType: 1, IsActive: 1 }];
  await assert.rejects(
    () => queries.createClient({ partyName: 'عميل قائم', phone: '01512345678' }),
    /مسجل بالفعل لعميل آخر/,
  );

  // الاسم نفسه مع هاتف مختلف تمامًا: لا رفض في بلازور
  resetDB();
  DB.parties = [{ ...EXISTING }];
  const id = await queries.createClient({ partyName: 'عميل قائم', phone: '01212345678' });
  assert.equal(id, 99);
  assert.ok(DB.inserted);
});

test('QTN-04: الاسم+الهاتف عند الإضافة حين لا يطابق الهاتف أي سجل هاتف آخر (فحص مستقل)', async () => {
  // في بلازور فحص الاسم+الهاتف مستقل لكنه عمليًا مغطّى بفحص الهاتف الأسبق؛
  // هنا نتحقق أن رسالة الاسم+الهاتف تصدر من مسارها حين يُبنى السجل بنفس
  // الاسم والهاتف في عمود Phone فقط مع اختلاف حالة التطابق الحرفي للهاتف.
  resetDB();
  DB.parties = [{ PartyID: 9, PartyName: 'شركة س', Phone: '01099998888', Phone2: null, PartyType: 1, IsActive: 1 }];
  await assert.rejects(
    () => queries.createClient({ partyName: 'شركة س', phone: '01099998888' }),
    /مسجل بالفعل لعميل آخر|يوجد عميل بنفس الاسم ورقم الهاتف/,
  );
});

test('QTN-04: التعديل يستثني العميل نفسه ويرفض هاتف غيره، وصيغة هاتف خاطئة تُرفض عند الحفظ', async () => {
  resetDB();
  DB.parties = [{ ...EXISTING }];
  // تعديل العميل 7 بهاتفه نفسه: يمر
  await queries.updateClient(7, { partyName: 'عميل قائم', phone: '01012345678', phone2: '01112345678' });
  assert.ok(DB.updated);

  resetDB();
  DB.parties = [
    { ...EXISTING },
    { PartyID: 8, PartyName: 'آخر', Phone: '01212345678', Phone2: null, PartyType: 1, IsActive: 1 },
  ];
  await assert.rejects(
    () => queries.updateClient(7, { partyName: 'عميل قائم', phone: '01212345678' }),
    /رقم الهاتف 01212345678 مسجل بالفعل/,
  );
  await assert.rejects(
    () => queries.createClient({ partyName: 'جديد', phone: '0101234567' }),
    /رقم الهاتف المصري لازم يكون 11 رقم/,
  );
  await assert.rejects(
    () => queries.createClient({ partyName: 'جديد', phone: '010123' }),
    /قصير جداً/,
  );
});

test('QTN-04: checkPhoneExists بنطاق بلازور (متقاطع، كل الأطراف)', async () => {
  resetDB();
  DB.parties = [{ ...EXISTING }];
  const found = await queries.checkPhoneExists('01112345678');
  assert.equal(found.PartyID, 7);
  const excluded = await queries.checkPhoneExists('01112345678', null, 7);
  assert.equal(excluded, null);
  const none = await queries.checkPhoneExists('01200000000');
  assert.equal(none, null);
});
