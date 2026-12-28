// Module H — اختبارات منطق أوامر الصيانة النقي (بلا قاعدة بيانات):
// البوابات مرآة DeliveryPermissions.cs في بلازور 301b3e9،
// والموعد +7/تذكير −2/تصعيد، وحجب المبالغ، واختيارات المراحل،
// وإجراءات مرحلة الصيانة واعتماداتها.
// التشغيل: node --test modules/maintenance/maintenance.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const logic = require('./maintenance.logic');

const auth = (role, claims = [], userId = 1) => ({
  role, claims: new Set(claims), username: 'u', userId,
});
const { perms } = logic;

test('العرض: أدوار بلازور + صلاحية العرض فقط، ولا عرض للمصنع أو المحاسب بلا صلاحية', () => {
  for (const role of ['Admin', 'AccountManager', 'ProductionManager',
    'FactoryManager', 'DeliveryOfficer', 'HrManager', 'Sales']) {
    assert.equal(perms.canView(auth(role)), true, role);
  }
  assert.equal(perms.canView(auth('User', ['frmDeliveryMaintenance:View'])), true);
  for (const role of ['factory', 'Account', 'GeneralManager', 'ProductionOfficer', 'User']) {
    assert.equal(perms.canView(auth(role)), false, role);
  }
});

test('صلاحية العرض وحدها لا تنشئ ولا تنقل ولا تحسم', () => {
  const viewer = auth('User', ['frmDeliveryMaintenance:View']);
  assert.equal(perms.canCreateOrder(viewer), false);
  assert.equal(perms.canTransition(viewer), false);
  assert.equal(perms.canSetBearer(viewer), false);
  assert.equal(perms.canQuote(viewer), false);
  assert.equal(perms.canDecidePenalty(viewer), false);
  assert.equal(perms.canCreatePlan(viewer), false);
  const editor = auth('User', ['frmDeliveryMaintenance:Edit']);
  assert.equal(perms.canCreateOrder(editor), true);
  assert.equal(perms.canTransition(editor), true);
});

test('الإنشاء من شكوى/بحث عميل: أدوار بلازور، وبحث العميل حرفان على الأقل', () => {
  for (const role of ['Admin', 'AccountManager', 'ProductionManager',
    'FactoryManager', 'DeliveryOfficer', 'Sales']) {
    assert.equal(perms.canCreateOrder(auth(role)), true, role);
  }
  for (const role of ['HrManager', 'Account', 'factory', 'GeneralManager']) {
    assert.equal(perms.canCreateOrder(auth(role)), false, role);
  }
  assert.equal(logic.clientSearchTerm('أ'), null);
  assert.equal(logic.clientSearchTerm(' أحمد '), 'أحمد');
});

test('الموعد: الفارغ إنشاء + 7 أيام، والمختار كما هو؛ تذكير −2 وتصعيد بعد التجاوز', () => {
  const today = new Date('2026-12-22T10:00:00Z');
  assert.equal(logic.resolveDueDate(null, today), '2026-12-29');
  assert.equal(logic.resolveDueDate('2027-01-05', today), '2027-01-05');
  assert.deepEqual(
    logic.dueState('2026-12-24', 'Pending', today), { kind: 'dueSoon', days: 2 });
  assert.deepEqual(
    logic.dueState('2026-12-21', 'InProgress', today), { kind: 'overdue', days: 1 });
  assert.equal(logic.dueState('2026-12-21', 'Redelivered', today), null);
  assert.deepEqual(
    logic.dueState('2026-12-29', 'Pending', today), { kind: 'scheduled', days: 7 });
});

test('التكلفة الداخلية محجوبة عن المبيعات والتسليمات والموارد؛ ومبالغ العميل عن طاقم التوريد', () => {
  for (const role of ['Admin', 'AccountManager', 'ProductionManager', 'FactoryManager']) {
    assert.equal(perms.canSeeRepairCost(auth(role)), true, role);
    assert.equal(perms.canEditCost(auth(role)), true, role);
  }
  for (const role of ['Sales', 'DeliveryOfficer', 'HrManager', 'Account', 'factory']) {
    assert.equal(perms.canSeeRepairCost(auth(role)), false, role);
  }
  assert.equal(perms.canSeeSalesAmounts(auth('Sales')), true);
  assert.equal(perms.canSeeSalesAmounts(auth('Account')), true);
  assert.equal(perms.canSeeSalesAmounts(auth('ProductionManager')), false);
  assert.equal(perms.canSeeSalesAmounts(auth('FactoryManager')), false);
  assert.equal(perms.canSeeSalesAmounts(auth('Admin')), true);

  const row = {
    repairCost: 100, repairCostNotes: 'x', costLines: [{ amount: 100 }],
    costLinesTotal: 100, quoteAmount: 500,
    maintenanceInvoiceRemaining: 200, chargeAmount: 50,
    chargeStatus: 'Pending', chargeStatusName: 'معلّق',
  };
  const sales = logic.maskOrder(auth('Sales'), row);
  assert.equal(sales.repairCost, null);
  assert.deepEqual(sales.costLines, []);
  assert.equal(sales.quoteAmount, 500);
  const production = logic.maskOrder(auth('ProductionManager'), row);
  assert.equal(production.repairCost, 100);
  assert.equal(production.quoteAmount, null);
  assert.equal(production.maintenanceInvoiceRemaining, null);
});

test('عرض السعر للحسابات، وتسجيل قرار العميل للمبيعات والحسابات، ولا عرض شرطًا للإغلاق', () => {
  for (const role of ['Admin', 'AccountManager', 'Account']) {
    assert.equal(perms.canQuote(auth(role)), true, role);
  }
  for (const role of ['Sales', 'ProductionManager', 'FactoryManager']) {
    assert.equal(perms.canQuote(auth(role)), false, role);
  }
  assert.equal(perms.canRecordQuoteDecision(auth('Sales')), true);
  // أمر على العميل بلا عرض سعر: الإغلاق متاح بعد الجاهزية
  const actions = logic.orderActions(auth('ProductionManager'), {
    status: 'ReadyForRedelivery', source: 'Direct', costBearer: 'Client',
    quoteStatus: null, maintenanceInvoiceId: null,
  });
  assert.equal(actions.canCloseOrder, true);
  assert.equal(actions.canQuote, false); // مدير الإنتاج لا يعرض سعرًا
});

test('جزاء الشركة: الحسم لمدير الموارد أو مدير الإنتاج أو المدير، وشهره من يوم 25 للتالي', () => {
  for (const role of ['Admin', 'HrManager', 'ProductionManager']) {
    assert.equal(perms.canDecidePenalty(auth(role)), true, role);
  }
  for (const role of ['AccountManager', 'FactoryManager', 'Sales']) {
    assert.equal(perms.canDecidePenalty(auth(role)), false, role);
  }
  assert.equal(logic.penaltyTargetMonth(new Date(2026, 11, 24)), '2026-12');
  assert.equal(logic.penaltyTargetMonth(new Date(2026, 11, 25)), '2027-01');
});

test('أعلام إجراءات الأمر بحسب الحالة والمتحمّل والخطة', () => {
  const pending = {
    status: 'Pending', source: 'Complaint', costBearer: null,
    quoteStatus: null, maintenanceInvoiceId: null, penaltyId: null,
    penaltyDecision: null, linkedInvoicePaidInFull: false,
  };
  const pm = logic.orderActions(auth('ProductionManager'), pending);
  assert.equal(pm.canStart, true);
  assert.equal(pm.canReady, true);
  assert.equal(pm.canSetBearer, true);
  assert.equal(pm.canCreatePlan, true);
  assert.equal(pm.canCloseOrder, false);
  const withPlan = logic.orderActions(auth('ProductionManager'), pending, { planId: 9 });
  assert.equal(withPlan.canCreatePlan, false);
  assert.equal(withPlan.canViewPlan, true);

  const companyReady = {
    ...pending, status: 'ReadyForRedelivery', costBearer: 'Company',
  };
  assert.equal(
    logic.orderActions(auth('HrManager'), companyReady).canDecidePenalty, true);
  assert.equal(
    logic.orderActions(auth('FactoryManager'), companyReady).canCloseOrder, true);

  const terminal = { ...pending, status: 'Redelivered', costBearer: 'Client' };
  const closed = logic.orderActions(auth('Admin'), terminal);
  assert.equal(closed.canStart, false);
  assert.equal(closed.canSetBearer, false);
  assert.equal(closed.canCancel, false);
});

test('العدّادات: في الحلقة وجزاء معلّق وعرض معلّق وجاهز ومتعذّر ومتأخر', () => {
  const rows = [
    { status: 'Pending', quantity: 1, costBearer: 'Company', penaltyDecision: null, dueDate: '2020-01-01' },
    { status: 'InProgress', quantity: 2, costBearer: 'Client', quoteStatus: 'PendingApproval' },
    { status: 'ReadyForRedelivery', quantity: 1, costBearer: 'Client', quoteStatus: 'Approved' },
    { status: 'Unrepairable', quantity: 1 },
    { status: 'Redelivered', quantity: 1, costBearer: 'Company', penaltyDecision: null },
  ];
  const c = logic.counters(rows);
  assert.equal(c.inLoop, 4);
  assert.equal(c.inLoopQty, 5);
  assert.equal(c.ready, 1);
  assert.equal(c.blocked, 1);
  assert.equal(c.pendingPenalty, 1);
  assert.equal(c.pendingQuote, 1);
  assert.equal(c.overdue, 1);
});

test('اختيارات خطة المراحل: اللازمة فقط من العشر، مسؤول وجودة مختلفان، والترتيب ملزم', () => {
  const ok = logic.validateStageSelections([
    { stageName: 'دهان', selected: true, workerUserId: 2, qualityUserId: 3, plannedStart: '2026-12-19', plannedEnd: '2026-12-24' },
    { stageName: 'نجارة', selected: true, workerUserId: 2, qualityUserId: 3, plannedStart: '2026-12-15', plannedEnd: '2026-12-17' },
    { stageName: 'قشرة', selected: false },
  ]);
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.chosen.map((s) => s.stageName), ['نجارة', 'دهان']);
  assert.deepEqual(ok.chosen.map((s) => s.sortOrder), [1, 5]);

  assert.equal(logic.validateStageSelections([]).ok, false);
  assert.equal(logic.validateStageSelections([
    { stageName: 'مرحلة مخترعة', workerUserId: 1, qualityUserId: 2 },
  ]).ok, false);
  assert.equal(logic.validateStageSelections([
    { stageName: 'نجارة', workerUserId: 1, qualityUserId: 1 },
  ]).ok, false);
  assert.equal(logic.validateStageSelections([
    { stageName: 'نجارة', qualityUserId: 2 },
  ]).ok, false);
  // بداية قبل انتهاء السابقة المختارة مرفوضة، واليوم نفسه مرفوض
  const overlap = logic.validateStageSelections([
    { stageName: 'نجارة', workerUserId: 1, qualityUserId: 2, plannedStart: '2026-12-15', plannedEnd: '2026-12-17' },
    { stageName: 'دهان', workerUserId: 1, qualityUserId: 2, plannedStart: '2026-12-17', plannedEnd: '2026-12-20' },
  ]);
  assert.equal(overlap.ok, false);
});

test('مرحلة الصيانة: مسؤولها يبدأ وينهي مرحلته، ولا بدء قبل انتهاء السابقة', () => {
  const stages = [
    { stageId: 1, sortOrder: 1, status: 'Started', workerUserId: 7, qualityUserId: 8, qualityStatus: 'Pending' },
    { stageId: 2, sortOrder: 5, status: 'Pending', workerUserId: 7, qualityUserId: 8, qualityStatus: 'Pending' },
  ];
  const worker = auth('factory', [], 7);
  assert.equal(logic.stageActions(worker, stages[0], stages).canFinish, true);
  assert.equal(logic.stageActions(worker, stages[1], stages).canStart, false);
  assert.equal(logic.stageActions(worker, stages[1], stages).previousOpen, true);
  const other = auth('factory', [], 99);
  assert.equal(logic.stageActions(other, stages[0], stages).canFinish, false);
  const manager = auth('ProductionManager', [], 99);
  assert.equal(logic.stageActions(manager, stages[0], stages).canFinish, true);
  const doneStages = stages.map((s) => ({ ...s, status: s.stageId === 1 ? 'Done' : s.status }));
  assert.equal(logic.stageActions(worker, doneStages[1], doneStages).canStart, true);
});

test('اعتمادات مرحلة الصيانة الثلاثة: الجودة للمعيّن وبديله، والمديران أو الأدمن', () => {
  const stage = {
    status: 'Done', qualityStatus: 'Pending', workerUserId: 7,
    qualityUserId: 8, productionApprovedAt: null, factoryApprovedAt: null,
  };
  assert.equal(logic.stageApprovalDecision(auth('factory', [], 8), stage, 'quality').ok, true);
  assert.equal(logic.stageApprovalDecision(auth('ProductionOfficer', [], 9), stage, 'quality').ok, true);
  assert.equal(logic.stageApprovalDecision(auth('FactoryManager', [], 9), stage, 'quality').ok, true);
  assert.equal(logic.stageApprovalDecision(auth('Admin', [], 9), stage, 'quality').ok, false);
  assert.equal(logic.stageApprovalDecision(auth('ProductionManager'), stage, 'production').ok, true);
  assert.equal(logic.stageApprovalDecision(auth('Admin'), stage, 'production').ok, true);
  assert.equal(logic.stageApprovalDecision(auth('FactoryManager'), stage, 'production').ok, false);
  assert.equal(logic.stageApprovalDecision(auth('FactoryManager'), stage, 'factory').ok, true);
  assert.equal(logic.stageApprovalDecision(auth('Admin'), stage, 'factory').ok, true);
  assert.equal(logic.stageApprovalDecision(auth('Admin'), { ...stage, status: 'Started' }, 'factory').ok, false);
  assert.equal(logic.stageApprovalDecision(auth('Admin'), stage, 'execution').ok, false);
});

test('خطة الصيانة: إنشاؤها للإنتاج والمصنع ومسؤول الإنتاج والمدير', () => {
  for (const role of ['Admin', 'ProductionManager', 'FactoryManager', 'ProductionOfficer']) {
    assert.equal(perms.canCreatePlan(auth(role)), true, role);
  }
  for (const role of ['Sales', 'HrManager', 'factory', 'AccountManager']) {
    assert.equal(perms.canCreatePlan(auth(role)), false, role);
  }
  assert.equal(perms.canViewPlan(auth('factory')), true);
  assert.equal(perms.canViewPlan(auth('Sales')), true);
  assert.equal(perms.canViewPlan(auth('Account')), false);
});

test('إشعارات الإنشاء: الحسابات والمصنع بجهة التكلفة، والإنتاج وHrOperation بالجزاء، باسم العميل', () => {
  const groups = logic.creationNotifications({
    maintenanceId: 42, clientName: 'أحمد العميل', transactionId: 7,
    transactionRef: 'INV-7', dueDate: '2027-01-05',
    costBearer: null, responsibleEmployeeName: null, penaltyAmount: null,
  });
  assert.deepEqual(groups[0].roles, ['AccountManager', 'FactoryManager']);
  assert.match(groups[0].message, /أحمد العميل/);
  assert.match(groups[0].message, /جهة تحمّل التكلفة: لم تُحدد بعد/);
  assert.deepEqual(groups[1].roles, ['ProductionManager', 'HrOperation']);
  assert.match(groups[1].message, /أحمد العميل/);
  assert.match(groups[1].message, /لا جزاء متسبب مسجل حتى الآن/);
  assert.deepEqual(groups[2].roles, ['DeliveryOfficer']);

  const decided = logic.creationNotifications({
    maintenanceId: 43, clientName: 'سارة', transactionId: 8,
    transactionRef: 'INV-8', dueDate: '2027-01-06',
    costBearer: 'Company', responsibleEmployeeName: 'محمود المتسبب',
    penaltyAmount: 1500,
  }, { fromComplaint: true });
  assert.equal(decided[0].title, 'أمر صيانة جديد من شكوى');
  assert.match(decided[0].message, /جهة تحمّل التكلفة: على الشركة/);
  assert.match(decided[1].message, /جزاء المتسبب محمود المتسبب: 1,500\.00 ج\.م/);
});

test('إشعارا تحديد جهة التكلفة وحسم الجزاء لصاحبيهما باسم العميل', () => {
  const bearer = logic.bearerNotification({
    maintenanceId: 42, clientName: 'أحمد العميل', transactionId: 7,
    transactionRef: 'INV-7', costBearer: 'Client',
  });
  assert.deepEqual(bearer.roles, ['AccountManager', 'FactoryManager']);
  assert.match(bearer.message, /أحمد العميل/);
  assert.match(bearer.message, /جهة تحمّل التكلفة على العميل/);

  const penalty = logic.penaltyNotification({
    maintenanceId: 42, clientName: 'أحمد العميل', transactionId: 7,
    transactionRef: 'INV-7', amount: 750,
    responsibleEmployeeName: 'محمود المتسبب',
  });
  assert.deepEqual(penalty.roles,
    ['HrManager', 'ProductionManager', 'HrOperation']);
  assert.match(penalty.message, /أحمد العميل/);
  assert.match(penalty.message, /جزاء المتسبب محمود المتسبب: 750\.00 ج\.م/);
});

test('HrOperation يعرض الصيانة فقط ليفتح إشعاره: لا إنشاء ولا انتقال ولا مبالغ', () => {
  const hr = auth('HrOperation');
  assert.equal(perms.canView(hr), true);
  assert.equal(perms.canCreateOrder(hr), false);
  assert.equal(perms.canTransition(hr), false);
  assert.equal(perms.canSetBearer(hr), false);
  assert.equal(perms.canDecidePenalty(hr), false);
  assert.equal(perms.canSeeRepairCost(hr), false);
  assert.equal(perms.canSeeSalesAmounts(hr), false);
  const actions = logic.orderActions(hr, {
    status: 'Pending', source: 'Direct', costBearer: 'Company',
    quoteStatus: null, maintenanceInvoiceId: null, penaltyId: null,
    penaltyDecision: null,
  });
  assert.equal(Object.values(actions).some(Boolean), false);
});
