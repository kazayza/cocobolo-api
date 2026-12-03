// اختبارات عنقود CRM الأمني (CRM-03 + CRM-11) — بلا قاعدة حية.
// تُستبدل core/database بذاكرة وهمية تنفّذ دلالات الشروط التي تضيفها
// طبقة النطاق (موظف/قطع زمني) على الجداول الأربعة، وتُستدعى المتحكمات
// مباشرة بجلسات req.auth مصنوعة — فتُفحص النتائج الفعلية لا نص SQL.
// التشغيل: node --test modules/crm-security/crm-security.test.js
process.env.AUTH_JWT_SECRET = ['crm','test','secret','0123456789','abcdefghij','klmnopqrst'].join('-');

const { test } = require('node:test');
const assert = require('node:assert/strict');

// ── البيانات الوهمية ─────────────────────────────────────────────
const CUTOFF = '2025-06-01';
const DB = {
  users: [
    { UserID: 5, Username: 'sales1', FullName: 'بائع', Email: null, employeeID: 7, Role: 'Sales', IsActive: 1, Password: null, HashedPassword: 'h', CrmAccessFromDate: new Date('2025-06-01') },
  ],
  perms: [
    { PermissionID: 1, PermissionName: 'Leads', FormName: 'frm_LeadsCRM', Category: 'CRM', CanView: 1, CanAdd: 1, CanEdit: 1, CanDelete: 0 },
  ],
  leads: [
    { LeadId: 1, FullName: 'أ', LeadStatus: 'جديد', AssignedEmployeeId: 7, CreatedAt: new Date('2025-07-01'), LeadDate: new Date('2025-07-01'), LastContactDate: null, IsConverted: 0 },
    { LeadId: 2, FullName: 'ب', LeadStatus: 'جديد', AssignedEmployeeId: 7, CreatedAt: new Date('2025-01-01'), LeadDate: new Date('2025-01-01'), LastContactDate: null, IsConverted: 0 },
    { LeadId: 3, FullName: 'ج', LeadStatus: 'جديد', AssignedEmployeeId: 8, CreatedAt: new Date('2025-07-01'), LeadDate: new Date('2025-07-01'), LastContactDate: null, IsConverted: 0 },
    { LeadId: 4, FullName: 'د', LeadStatus: 'جديد', AssignedEmployeeId: 8, CreatedAt: new Date('2025-01-01'), LeadDate: new Date('2025-01-01'), LastContactDate: null, IsConverted: 0 },
  ],
  opps: [
    { OpportunityID: 11, PartyID: 1, EmployeeID: 7, CreatedAt: new Date('2025-07-01'), IsActive: 1 },
    { OpportunityID: 12, PartyID: 2, EmployeeID: 7, CreatedAt: new Date('2025-01-01'), IsActive: 1 },
    { OpportunityID: 13, PartyID: 3, EmployeeID: 8, CreatedAt: new Date('2025-07-01'), IsActive: 1 },
  ],
  tasks: [
    { TaskID: 21, AssignedTo: 7, CreatedAt: new Date('2025-07-01'), IsActive: 1, Status: 'Pending', TaskScope: 'CRM' },
    { TaskID: 22, AssignedTo: 7, CreatedAt: new Date('2025-01-01'), IsActive: 1, Status: 'Pending', TaskScope: 'CRM' },
    { TaskID: 23, AssignedTo: 8, CreatedAt: new Date('2025-07-01'), IsActive: 1, Status: 'Pending', TaskScope: 'CRM' },
  ],
  interactions: [
    { InteractionID: 31, OpportunityID: 11, InteractionDate: new Date('2025-07-02'), CreatedAt: new Date('2025-07-02') },
    { InteractionID: 32, OpportunityID: 11, InteractionDate: new Date('2025-02-02'), CreatedAt: new Date('2025-02-02') },
    { InteractionID: 33, OpportunityID: 13, InteractionDate: new Date('2025-07-02'), CreatedAt: new Date('2025-07-02') },
  ],
};

const asDate = (v) => (v instanceof Date ? v : new Date(v));

function leadRows(text, p) {
  let rows = [...DB.leads];
  if (text.includes('@employeeId') && p.employeeId != null) rows = rows.filter((r) => r.AssignedEmployeeId === Number(p.employeeId));
  if (text.includes('@accessFrom') && p.accessFrom) rows = rows.filter((r) => r.CreatedAt >= asDate(p.accessFrom));
  if (text.includes('@dateFrom') && p.dateFrom) rows = rows.filter((r) => (r.LeadDate || r.CreatedAt) >= asDate(p.dateFrom));
  return rows;
}

function oppRows(text, p) {
  let rows = DB.opps.filter((r) => r.IsActive === 1);
  if (text.includes('@employeeId') && p.employeeId != null && p.employeeId !== 'null') rows = rows.filter((r) => r.EmployeeID === Number(p.employeeId));
  if (text.includes('@dateFrom') && p.dateFrom) {
    const from = asDate(p.dateFrom); from.setHours(0, 0, 0, 0);
    rows = rows.filter((r) => { const d = new Date(r.CreatedAt); d.setHours(0, 0, 0, 0); return d >= from; });
  }
  return rows;
}

function execute(rawText, p) {
  const text = rawText.replace(/\s+/g, ' ');

  if (text.includes('UserPermissions')) {
    return { recordset: DB.perms };
  }
  if (text.includes('FROM Users WHERE')) {
    const u = DB.users.find((x) => x.UserID === Number(p.userId));
    return { recordset: u ? [u] : [] };
  }

  // Leads
  if (text.includes('FROM LeadsCRM')) {
    if (text.includes('l.LeadId = @leadId')) {
      const row = DB.leads.find((r) => r.LeadId === Number(p.leadId));
      return { recordset: row ? [{ ...row }] : [] };
    }
    if (text.includes('COUNT(1) AS TotalLeads')) {
      const rows = leadRows(text, p);
      return { recordset: [{ TotalLeads: rows.length, NewLeads: 0, AssignedLeads: 0, ContactedLeads: 0, QualifiedLeads: 0, ConvertedLeads: 0, RejectedLeads: 0, LateFollowUps: 0 }] };
    }
    const rows = leadRows(text, p);
    if (text.includes('COUNT(1) AS total')) return { recordset: [{ total: rows.length }] };
    const offset = Number(p.offset || 0); const limit = Number(p.limit || 50);
    return { recordset: rows.slice(offset, offset + limit).map((r) => ({ ...r })) };
  }

  // Interactions
  if (text.includes('FROM CustomerInteractions i')) {
    let rows = DB.interactions.filter((r) => r.OpportunityID === Number(p.oppId));
    if (text.includes('@accessFrom') && p.accessFrom) rows = rows.filter((r) => r.InteractionDate >= asDate(p.accessFrom));
    if (text.includes('@scopeEmployeeId')) {
      const opp = DB.opps.find((r) => r.OpportunityID === Number(p.oppId));
      if (!opp || opp.EmployeeID !== Number(p.scopeEmployeeId)) rows = [];
    }
    return { recordset: rows.map((r) => ({ ...r })) };
  }

  // Opportunities
  if (text.includes('FROM SalesOpportunities')) {
    if (text.includes('o.OpportunityID = @id')) {
      const row = DB.opps.find((r) => r.OpportunityID === Number(p.id));
      return { recordset: row ? [{ ...row }] : [] };
    }
    const rows = oppRows(text, p);
    if (text.includes('SELECT COUNT(*) as total')) return { recordset: [{ total: rows.length }] };
    const offset = Number(p.offset || 0); const limit = Number(p.limit || 30);
    return { recordset: rows.slice(offset, offset + limit).map((r) => ({ ...r })) };
  }

  // Tasks
  if (text.includes('FROM CRM_Tasks')) {
    if (text.includes('t.TaskID = @id')) {
      const row = DB.tasks.find((r) => r.TaskID === Number(p.id));
      return { recordset: row ? [{ ...row }] : [] };
    }
    let rows = DB.tasks.filter((r) => r.IsActive === 1);
    if (text.includes('@assignedTo') && p.assignedTo != null) rows = rows.filter((r) => r.AssignedTo === Number(p.assignedTo));
    if (text.includes('@accessFrom') && p.accessFrom) rows = rows.filter((r) => r.CreatedAt >= asDate(p.accessFrom));
    return { recordset: rows.map((r) => ({ ...r })) };
  }

  return { recordset: [] };
}

function makeRequest() {
  const inputs = {};
  return {
    input(name, _type, value) { inputs[name] = value; return this; },
    async query(text) { return execute(text, inputs); },
  };
}

const fakeSql = {
  Int: 'Int', DateTime: 'DateTime', Date: 'Date', Bit: 'Bit', Time: 'Time', Float: 'Float', MAX: -1,
  NVarChar: () => 'NVarChar', VarChar: () => 'VarChar', NChar: () => 'NChar', Decimal: () => 'Decimal',
  Transaction: class { async begin() {} async commit() {} async rollback() {} },
  Request: class { input() { return this; } async query() { return { recordset: [] }; } },
};
const fakeDb = { sql: fakeSql, connectDB: async () => ({ request: makeRequest }) };

const dbPath = require.resolve('../../core/database');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: fakeDb };
const notifPath = require.resolve('../notifications/notifications.queries');
require.cache[notifPath] = {
  id: notifPath, filename: notifPath, loaded: true,
  exports: new Proxy({}, { get: () => async () => ({}) }),
};

const policy = require('../../shared/authorization.policy');
const crmScope = require('../../shared/crm-scope');
const { requirePolicy, loadAuthenticatedUser } = require('../../core/auth.middleware');
const leadsController = require('../leads/leads.controller');
const opportunitiesController = require('../opportunities/opportunities.controller');
const tasksController = require('../tasks/tasks.controller');
const interactionsController = require('../interactions/interactions.controller');

// ── جلسات مصنوعة ────────────────────────────────────────────────
const auth = (over = {}) => ({
  userId: 5, username: 'sales1', role: 'Sales', employeeId: 7,
  crmAccessFrom: new Date(CUTOFF),
  claims: new Set(['frm_LeadsCRM:View', 'frm_LeadsCRM:Add', 'frm_LeadsCRM:Edit', 'frmNewInteraction:View', 'frmNewInteraction:Add', 'frmNewInteraction:Edit', 'frmDailyTasks:View']),
  permissions: {},
  ...over,
});
const salesAuth = () => auth();
const adminAuth = () => auth({ role: 'Admin', employeeId: null, crmAccessFrom: new Date(CUTOFF) });
const managerAuth = () => auth({ role: 'SalesManager', employeeId: 99 });

function mockRes() {
  return {
    statusCode: 200, body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}
const mockReq = (a, over = {}) => ({ auth: a, query: {}, params: {}, body: {}, headers: {}, ...over });

// ════════════ ١) السياسات ════════════
test('CRM-11: بوابات الوحدات الأربع بلا مطالبة تُرفض، وبالمطالبة/الأدمن تمر', () => {
  const bare = auth({ claims: new Set() });
  assert.equal(policy.crm.leads.canView(bare), false);
  assert.equal(policy.crm.leads.canAdd(bare), false);
  assert.equal(policy.crm.leads.canEdit(bare), false);
  assert.equal(policy.crm.opportunities.canView(bare), false);
  assert.equal(policy.crm.opportunities.canAdd(bare), false);
  assert.equal(policy.crm.tasks.canView(bare), false);
  assert.equal(policy.crm.tasks.canMutate(bare), false);
  assert.equal(policy.crm.interactions.canView(bare), false);
  assert.equal(policy.crm.interactions.canCreate(bare), false);

  const withClaims = salesAuth();
  assert.equal(policy.crm.leads.canView(withClaims), true);
  assert.equal(policy.crm.leads.canConvert(withClaims), true); // التحويل = Edit في بلازور
  assert.equal(policy.crm.leads.canDelete(withClaims), false); // لا :Delete في الجلسة
  assert.equal(policy.crm.opportunities.canView(withClaims), true);
  assert.equal(policy.crm.tasks.canView(withClaims), true);
  assert.equal(policy.crm.interactions.canCreate(withClaims), true);

  const admin = adminAuth();
  for (const fn of [policy.crm.leads.canView, policy.crm.leads.canDelete, policy.crm.opportunities.canDelete, policy.crm.tasks.canMutate, policy.crm.interactions.canCreate]) {
    assert.equal(fn(admin), true);
  }
  // إدارة الإغلاق: مدير المبيعات/العام فقط + الأدمن
  assert.equal(policy.crm.opportunities.canManageClosure(managerAuth()), true);
  assert.equal(policy.crm.opportunities.canManageClosure(salesAuth()), false);
});

test('CRM-11: requirePolicy يرد 403 بلا مطالبة ويمرر حاملها', async () => {
  const gate = requirePolicy(policy.crm.leads.canView);
  const res1 = mockRes(); let next1 = false;
  gate(mockReq(auth({ claims: new Set() })), res1, () => { next1 = true; });
  assert.equal(next1, false);
  assert.equal(res1.statusCode, 403);

  const res2 = mockRes(); let next2 = false;
  gate(mockReq(salesAuth()), res2, () => { next2 = true; });
  assert.equal(next2, true);
});

// ════════════ ٢) القطع الزمني — آلية الجلسة ════════════
test('CRM-03: الجلسة تحمل CrmAccessFromDate من سجل المستخدم (loadAuthenticatedUser)', async () => {
  const a = await loadAuthenticatedUser(5);
  assert.ok(a, 'المستخدم يُحمَّل');
  assert.equal(new Date(a.crmAccessFrom).toISOString().slice(0, 10), CUTOFF);
  assert.ok(a.claims.has('frm_LeadsCRM:View'));
});

test('CRM-03: getCrmAccessFrom — الأدمن معفى، والفاسد/الغائب بلا قطع (CrmDataScoping)', () => {
  assert.equal(crmScope.getCrmAccessFrom(adminAuth()), null);
  assert.equal(crmScope.getCrmAccessFrom(auth({ crmAccessFrom: null })), null);
  assert.equal(crmScope.getCrmAccessFrom(auth({ crmAccessFrom: 'not-a-date' })), null);
  assert.equal(crmScope.getCrmAccessFrom(salesAuth()).toISOString().slice(0, 10), CUTOFF);
});

// ════════════ ٣) الليدات: قطع + نطاق جلسة ════════════
test('CRM-03/11: قائمة الليدات — غير الأدمن لا يرى أقدم من القطع ولا ليدات غيره، والأدمن يرى الكل', async () => {
  const resSales = mockRes();
  await leadsController.getAll(mockReq(salesAuth()), resSales);
  assert.deepEqual(resSales.body.items.map((x) => x.LeadId), [1]);

  const resAdmin = mockRes();
  await leadsController.getAll(mockReq(adminAuth()), resAdmin);
  assert.deepEqual(resAdmin.body.items.map((x) => x.LeadId), [1, 2, 3, 4]);
});

test('CRM-11(ب): معامل employeeId من العميل لا يوسّع نطاق البائع، والمدير يستخدمه فلترًا', async () => {
  const resSales = mockRes();
  await leadsController.getAll(mockReq(salesAuth(), { query: { employeeId: '8' } }), resSales);
  assert.deepEqual(resSales.body.items.map((x) => x.LeadId), [1]); // ما زال نطاقه الذاتي

  const resMgr = mockRes();
  await leadsController.getAll(mockReq(managerAuth(), { query: { employeeId: '8' } }), resMgr);
  // المدير بلا قطع (لا CrmAccessFrom في جلسته المصنوعة هنا إلا التاريخ نفسه) —
  // بموظف 8 والقطع 2025-06-01 يبقى الليد 3 فقط
  assert.deepEqual(resMgr.body.items.map((x) => x.LeadId), [3]);
});

test('CRM-03/11: تفاصيل الليد — سجل قديم أو لغيره = 404 للبائع، ويراه الأدمن', async () => {
  const r1 = mockRes();
  await leadsController.getById(mockReq(salesAuth(), { params: { id: '2' } }), r1);
  assert.equal(r1.statusCode, 404); // أقدم من القطع

  const r2 = mockRes();
  await leadsController.getById(mockReq(salesAuth(), { params: { id: '3' } }), r2);
  assert.equal(r2.statusCode, 404); // ليد موظف آخر

  const r3 = mockRes();
  await leadsController.getById(mockReq(salesAuth(), { params: { id: '1' } }), r3);
  assert.equal(r3.statusCode, 200);
  assert.equal(r3.body.LeadId, 1);

  const r4 = mockRes();
  await leadsController.getById(mockReq(adminAuth(), { params: { id: '2' } }), r4);
  assert.equal(r4.statusCode, 200); // الأدمن معفى من القطع
});

test('CRM-11(ب): حامل مطالبة بلا موظف مرتبط بالحساب لا يرى أي ليد (نطاق -1 لا «بلا فلتر»)', async () => {
  const res = mockRes();
  await leadsController.getAll(mockReq(auth({ employeeId: null })), res);
  assert.deepEqual(res.body.items, []);
  assert.equal(res.body.total, 0);
});

test('CRM-11(ب): البت في طلب رفض بدور معلن من الجسم يُرفض — الدور من الجلسة فقط', async () => {
  const res = mockRes();
  await leadsController.decideReject(
    mockReq(salesAuth(), { params: { requestId: '9' }, body: { actorRole: 'Admin', approve: true } }),
    res
  );
  assert.equal(res.statusCode, 403);
});

// ════════════ ٤) الفرص: تقييد التاريخ والنطاق ════════════
test('CRM-03/11: قائمة الفرص — القطع يُدمج في dateFrom والنطاق الذاتي يُفرض', async () => {
  const resSales = mockRes();
  await opportunitiesController.getAll(
    mockReq(salesAuth(), { query: { dateFrom: '2020-01-01', employeeId: '8' } }), resSales);
  assert.deepEqual(resSales.body.data.map((x) => x.OpportunityID), [11]);
  assert.equal(resSales.body.pagination.total, 1);

  const resAdmin = mockRes();
  await opportunitiesController.getAll(mockReq(adminAuth(), { query: {} }), resAdmin);
  assert.deepEqual(resAdmin.body.data.map((x) => x.OpportunityID), [11, 12, 13]);
});

test('CRM-03/11: تفاصيل الفرصة — القديمة/الأجنبية 404 للبائع و200 للأدمن', async () => {
  const r1 = mockRes();
  await opportunitiesController.getById(mockReq(salesAuth(), { params: { id: '12' } }), r1);
  assert.equal(r1.statusCode, 404);
  const r2 = mockRes();
  await opportunitiesController.getById(mockReq(adminAuth(), { params: { id: '12' } }), r2);
  assert.equal(r2.statusCode, 200);
});

// ════════════ ٥) المهام: نطاق + قطع ════════════
test('CRM-03/11: قائمة المهام — assignedTo من العميل لا يوسّع، والقطع يحذف القديم', async () => {
  const res = mockRes();
  await tasksController.getAll(mockReq(salesAuth(), { query: { assignedTo: '8' } }), res);
  assert.deepEqual(res.body.map((x) => x.TaskID), [21]);

  const resAdmin = mockRes();
  await tasksController.getAll(mockReq(adminAuth(), { query: {} }), resAdmin);
  assert.deepEqual(resAdmin.body.map((x) => x.TaskID), [21, 22, 23]);
});

// ════════════ ٦) التفاعلات: قطع InteractionDate + نطاق الفرصة ════════════
test('CRM-03/11: تفاعلات الفرصة — القديم محذوف بالقطع، وفرصة غيره فارغة', async () => {
  const res = mockRes();
  await interactionsController.getByOpportunityId(mockReq(salesAuth(), { params: { id: '11' } }), res);
  assert.deepEqual(res.body.map((x) => x.InteractionID), [31]);

  const resOther = mockRes();
  await interactionsController.getByOpportunityId(mockReq(salesAuth(), { params: { id: '13' } }), resOther);
  assert.deepEqual(resOther.body, []);

  const resAdmin = mockRes();
  await interactionsController.getByOpportunityId(mockReq(adminAuth(), { params: { id: '11' } }), resAdmin);
  assert.deepEqual(resAdmin.body.map((x) => x.InteractionID), [31, 32]);
});
