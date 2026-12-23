// اختبارات وحدة L — إكمالات التطابق المتنوعة (2026-12-22):
// تطبيع البحث العربي، بوابات misc، حساب لوحة التسويق،
// CSV التدقيق، تحققات B2B ومتغيرات المنتج وسلف العملاء.
// قاعدة وهمية تلتقط SQL — لا اتصال بقاعدة الإنتاج أبدًا.
// التشغيل: node --test shared/misc-parity.test.js

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

// ── قاعدة وهمية ─────────────────────────────────────────────
function makeType(name) {
  const fn = (...args) => ({ __type: name, args });
  fn.MAX = 'MAX';
  return fn;
}
const captured = { queries: [] };
let nextRecordsets = [];
class FakeRequest {
  constructor() { this.params = {}; }
  input(name, type, value) {
    this.params[name] = value !== undefined ? value : type;
    return this;
  }
  async query(text) {
    captured.queries.push({ text: String(text), params: { ...this.params } });
    const recordset = nextRecordsets.length ? nextRecordsets.shift() : [];
    return { recordset };
  }
}
class FakeTransaction {
  constructor(pool) { this.pool = pool; }
  async begin() {}
  async commit() {}
  async rollback() {}
  request() { return new FakeRequest(); }
}
const dbPath = require.resolve('../core/database');
require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  exports: {
    sql: {
      Int: makeType('Int'), NVarChar: makeType('NVarChar'),
      Bit: makeType('Bit'), Date: makeType('Date'),
      DateTime: makeType('DateTime'), Decimal: makeType('Decimal'),
      TinyInt: makeType('TinyInt'), VarBinary: makeType('VarBinary'),
      MAX: 'MAX',
      Transaction: FakeTransaction,
      ISOLATION_LEVEL: { SERIALIZABLE: 'SERIALIZABLE' },
    },
    connectDB: async () => ({ request: () => new FakeRequest() }),
  },
};

// bcryptjs قد لا تكون مثبتة في بيئة الاختبار — بديل خفيف.
const originalLoad = Module._load;
Module._load = function load(request, ...rest) {
  if (request === 'bcryptjs') {
    return { hash: async (value, rounds) => `hashed:${rounds}:${value}` };
  }
  return originalLoad.call(this, request, ...rest);
};

const {
  normalizeArabic, normalizeForSearch, containsArabic,
  likePattern, normSql,
} = require('./arabic-search');
const { misc } = require('./authorization.policy');
const { computeDashboard } = require('../modules/marketing/marketing.compute');
const audit = require('../modules/audit/audit.queries');
const b2b = require('../modules/b2b-admin/b2b-admin.queries');
const variables = require('../modules/product-variables/product-variables.queries');
const clients = require('../modules/clients/clients.queries');
const branches = require('../modules/branches/branches.queries');
const complaints = require('../modules/complaints/complaints.queries');
const adminUsers = require('../modules/admin-users/admin-users.queries');

function resetCapture(recordsets = []) {
  captured.queries = [];
  nextRecordsets = [...recordsets];
}

// ── تطبيع البحث العربي ──────────────────────────────────────
test('normalizeArabic يطابق StringExtensions في بلازور', () => {
  assert.equal(normalizeArabic('أَحْمَد'), 'احمد');
  assert.equal(normalizeArabic('إبراهيم'), 'ابراهيم');
  assert.equal(normalizeArabic('آمنة'), 'امنه');
  assert.equal(normalizeArabic('موسى'), 'موسي');
  assert.equal(normalizeArabic('سائل'), 'ساءل');
  assert.equal(normalizeArabic('مؤمن'), 'مءمن');
  assert.equal(normalizeArabic('محمـــد'), 'محمد');
});

test('normalizeForSearch يحوّل الأرقام العربية ويصغّر الحروف', () => {
  assert.equal(normalizeForSearch('أَحْمَد ةى ئؤ ٠١٢'), 'احمد هي ءء 012');
  assert.equal(normalizeForSearch('ABC ۴۵۶'), 'abc 456');
});

test('containsArabic يطابق الاسم والهاتف بالأرقام العربية', () => {
  assert.equal(containsArabic('أحمد محمد', 'احمد'), true);
  assert.equal(containsArabic('أحمد محمد', 'خالد'), false);
  assert.equal(containsArabic('01012345678', '٠١٠١٢٣'), true);
  assert.equal(containsArabic('أي نص', ''), false); // بلازور: بحث فارغ لا يطابق
});

test('likePattern يطبّع ويهرب أحرف LIKE', () => {
  assert.equal(likePattern('أحمد'), '%احمد%');
  assert.equal(likePattern('50%'), '%50\\%%');
  assert.match(normSql('p.PartyName'), /REPLACE/);
  assert.match(normSql('p.PartyName'), /ISNULL\(p\.PartyName/);
});

// ── بوابات misc ─────────────────────────────────────────────
const auth = (role, claims = []) => ({ role, claims: new Set(claims) });

test('بوابة B2B بمرآة B2BPermissions.CanManage', () => {
  assert.equal(misc.canManageB2b(auth('Admin')), true);
  assert.equal(misc.canManageB2b(auth('GeneralManager')), true);
  assert.equal(misc.canManageB2b(auth('AccountManager')), true);
  assert.equal(misc.canManageB2b(auth('Sales', ['B2B:View'])), true);
  assert.equal(misc.canManageB2b(auth('Sales')), false);
});

test('بوابتا التدقيق بمرآة AuditPermissions', () => {
  assert.equal(misc.canViewAudit(auth('AccountManager')), true);
  assert.equal(misc.canViewAudit(auth('Sales', ['frm_AuditViewer:View'])), true);
  assert.equal(misc.canViewAudit(auth('Sales')), false);
  assert.equal(misc.canExportAudit(auth('Admin')), true);
  assert.equal(misc.canExportAudit(auth('AccountManager')), false);
  assert.equal(misc.canExportAudit(auth('Sales', ['frm_AuditViewer:Export'])), true);
});

test('بوابة التسويق بالأدوار الستة في بلازور', () => {
  for (const role of ['Admin', 'GeneralManager', 'SalesManager',
    'AccountManager', 'SocialManager', 'SocialView']) {
    assert.equal(misc.canViewMarketing(auth(role)), true, role);
  }
  assert.equal(misc.canViewMarketing(auth('Sales')), false);
  assert.equal(misc.canViewMarketing(auth('factory')), false);
});

test('بوابات الفروع وبيانات الشركة والسلف وأنواع الشكاوى', () => {
  assert.equal(misc.canManageBranches(auth('Admin')), true);
  assert.equal(misc.canManageBranches(auth('GeneralManager')), false);
  assert.equal(misc.canViewCompanyInfo(auth('Sales', ['frm_CompanyInfo:View'])), true);
  assert.equal(misc.canEditCompanyInfo(auth('Sales', ['frm_CompanyInfo:Add'])), true);
  assert.equal(misc.canEditCompanyInfo(auth('Sales', ['frm_CompanyInfo:View'])), false);
  assert.equal(misc.canAddAdvance(auth('Sales', ['frmInvoices:Add'])), true);
  assert.equal(misc.canDeleteAdvance(auth('Sales', ['frmInvoices:Add'])), false);
  assert.equal(misc.canManageComplaintTypes(auth('SalesManager')), true);
  assert.equal(misc.canManageComplaintTypes(auth('AccountManager')), false);
  assert.equal(misc.canExportComplaints(auth('AccountManager')), true);
});

// ── لوحة التسويق ────────────────────────────────────────────
test('computeDashboard بمثال محسوب: ROAS والقمع والمستهدف', () => {
  const data = computeDashboard({
    leads: [{
      LeadDate: '2026-12-01', LeadStatus: 'تم التواصل',
      IsConverted: 1, ConvertedOpportunityId: 5, FormId: '2',
    }],
    prevLeads: [],
    opps: [{
      OpportunityID: 5, PartyID: 1, StageID: 3,
      TransactionID: 9, SourceID: 2, EmployeeID: 3,
    }],
    prevOpps: [],
    sales: [{
      TransactionID: 9, TransactionDate: '2026-12-02',
      NetTotalAmount: 100000, PartyID: 1,
    }],
    prevSales: [],
    expenses: [{
      ExpenseDate: '2026-12-01', Amount: 10000,
      Notes: 'فيسبوك', ExpenseName: 'اعلان',
    }],
    prevExpenses: [],
    sources: [{ SourceID: 2, SourceName: 'Facebook', SourceNameAr: 'فيسبوك' }],
    salesUsers: [{ UserId: 1, EmployeeId: 3 }],
    employeeNames: new Map([[3, 'أحمد']]),
    partyNames: new Map([[1, 'عميل']]),
  }, '2026-12-01', '2026-12-31', 'all');

  assert.deepEqual(data.Funnel.map((f) => f.Count), [1, 0, 1, 0, 1]);
  assert.equal(data.Kpis.find((k) => k.Key === 'roas').Value, '10.0x');
  assert.equal(data.MonthlySalesTarget, 3000000);
  assert.equal(data.EmployeeTargets[0].EmployeeName, 'أحمد');
  assert.equal(data.EmployeeTargets[0].ActualAmount, 100000);
  assert.ok(data.PerformanceScore > 0 && data.PerformanceScore <= 10);
});

// ── التدقيق ─────────────────────────────────────────────────
test('buildAuditCsv بأعمدة بلازور وتهريب الاقتباس', () => {
  const csv = audit.buildAuditCsv([{
    AuditId: 7, ActionDate: '2026-12-22T10:00:00',
    LoginName: 'admin', TableName: 'Parties', ActionType: 'Update',
    PrimaryKeyValue: '5', HostName: 'PC"1',
  }]);
  const lines = csv.split('\r\n');
  assert.match(lines[0], /"ID","التاريخ","المستخدم","الجدول"/);
  assert.match(lines[1], /"7","2026-12-22 10:00:00","admin","Parties"/);
  assert.match(lines[1], /"PC""1"/);
});

// ── B2B ─────────────────────────────────────────────────────
test('أنواع وحالات B2B كما في بلازور', () => {
  assert.deepEqual(b2b.REQUEST_TYPES,
    ['Quotation', 'Reorder', 'PaymentProof', 'Support']);
  assert.deepEqual(b2b.REQUEST_STATUSES,
    ['New', 'UnderReview', 'Converted', 'Closed', 'Rejected']);
  assert.equal(b2b.REQUEST_TYPE_TEXT.Quotation, 'طلب عرض سعر');
});

test('حفظ مستخدم بوابة بلا عميل أو اسم مستخدم يُرفض قبل القاعدة', async () => {
  resetCapture();
  await assert.rejects(
    () => b2b.savePortalUser({ fullName: 'أ', username: 'a' }, 'admin'),
    /العميل/,
  );
  await assert.rejects(
    () => b2b.savePortalUser({ partyId: 1, fullName: 'أ' }, 'admin'),
    /اسم المستخدم|المستخدم/,
  );
  assert.equal(captured.queries.length, 0);
});

// ── متغيرات المنتج ──────────────────────────────────────────
test('isNone تتعرف على «لا يوجد» بأي تباعد', () => {
  assert.equal(variables.isNone('لا يوجد'), true);
  assert.equal(variables.isNone('لايوجد'), true);
  assert.equal(variables.isNone('خشب'), false);
  assert.equal(variables.isNone(''), false);
});

test('إضافة اختيار «لا يوجد» تُرفض قبل القاعدة', async () => {
  resetCapture();
  await assert.rejects(() => variables.addOption(1, 'لا يوجد'), /ليست اختيارًا/);
  assert.equal(captured.queries.length, 0);
});

// ── سلف العملاء ─────────────────────────────────────────────
test('سلفة بمبلغ صفر أو وصف خارج القائمة تُرفض قبل القاعدة', async () => {
  resetCapture();
  await assert.rejects(
    () => clients.addClientAdvance(1, { amount: 0, description: 'عربون' }, 'admin'),
    /أكبر من صفر/,
  );
  await assert.rejects(
    () => clients.addClientAdvance(1, { amount: 100, description: 'هدية' }, 'admin'),
    /رسوم معاينة أو عربون أو دفعة مقدمة/,
  );
  assert.equal(captured.queries.length, 0);
  assert.deepEqual(clients.ADVANCE_DESCRIPTIONS,
    ['رسوم معاينة', 'عربون', 'دفعة مقدمة']);
});

// ── الفروع ──────────────────────────────────────────────────
test('فرع بلا كود أو اسم يُرفض قبل القاعدة', async () => {
  resetCapture();
  await assert.rejects(
    () => branches.saveBranch(0, { branchNameAr: 'البارون' }, 'admin'),
    /كود الفرع مطلوب/,
  );
  await assert.rejects(
    () => branches.saveBranch(0, { branchCode: 'BRN' }, 'admin'),
    /اسم الفرع بالعربي مطلوب/,
  );
  assert.equal(captured.queries.length, 0);
});

// ── أنواع الشكاوى ───────────────────────────────────────────
test('نوع شكوى بلا اسم يُرفض، وحذف المرتبط ممنوع', async () => {
  resetCapture();
  await assert.rejects(
    () => complaints.saveComplaintType(0, { typeName: '  ' }),
    /اسم النوع مطلوب/,
  );
  resetCapture([[{ C: 3 }]]);
  await assert.rejects(
    () => complaints.deleteComplaintType(9),
    /لا يمكن حذف نوع مرتبط بشكاوى/,
  );
});

// ── كتالوج الصلاحيات ────────────────────────────────────────
test('حفظ صلاحية ناقصة الحقول يُرفض قبل القاعدة', async () => {
  resetCapture();
  await assert.rejects(
    () => adminUsers.savePermission(0, { permissionName: 'س' }, 'admin'),
    /اسم الصلاحية واسم الشاشة والفئة مطلوبة/,
  );
  assert.equal(captured.queries.length, 0);
});

test('حذف صلاحية مرتبطة بمستخدمين ممنوع مع العدد', async () => {
  resetCapture([[{ C: 4 }]]);
  await assert.rejects(
    () => adminUsers.deletePermission(9),
    /مرتبطة بـ 4 مستخدم/,
  );
});
