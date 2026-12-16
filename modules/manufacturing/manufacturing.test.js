// اختبارات التصنيع (Phase C) — منطق نقي بلا قاعدة بيانات حية:
// بوابات الأدوار، سلسلة الاعتمادات الأربعة، إنهاء المرحلة، تغيير
// التاريخ وتسلسله، الخامات المتوقعة، مستقبلو الإشعارات ونصوصها،
// خانات الصور وبصماتها، وحالة العينة.
// التشغيل: node --test modules/manufacturing/manufacturing.test.js

const { test } = require('node:test');
const assert = require('node:assert/strict');

const logic = require('./manufacturing.logic');
const policy = require('../../shared/authorization.policy');

const auth = (role, userId = 5, username = 'tester') => ({
  userId,
  username,
  role,
  employeeId: null,
  claims: new Set(),
  permissions: {},
});

const stage = (overrides = {}) => ({
  stageId: 10,
  planId: 3,
  stageName: 'دهانات',
  stageKind: null,
  sortOrder: 4,
  status: 'Done',
  qualityStatus: 'Pending',
  qualityBy: null,
  qualityAt: null,
  durationDays: 5,
  plannedStart: '2026-12-01',
  plannedEnd: '2026-12-05',
  actualStart: '2026-12-01T09:00:00',
  actualEnd: '2026-12-05T15:00:00',
  workerUserId: 7,
  workerName: 'مسؤول المرحلة',
  qualityUserId: 8,
  qualityUserName: 'مسؤول الجودة',
  productionApprovedBy: null,
  productionApprovedAt: null,
  factoryApprovedBy: null,
  factoryApprovedAt: null,
  executionApprovedBy: null,
  executionApprovedAt: null,
  ...overrides,
});

// ═══════════════ بوابات الأدوار (مرآة بلازور) ═══════════════

test('رؤية كل الخطط: أدوار صفحة الخطة، والمحاسب ومسؤول التسليمات خارجها', () => {
  for (const role of [
    'Admin', 'factory', 'FactoryManager', 'ProductionManager',
    'ProductionOfficer', 'PlanningManager', 'Sales', 'SalesManager',
    'AccountManager', 'GeneralManager', 'HrManager',
  ]) {
    assert.equal(policy.manufacturing.canViewAllPlans(auth(role)), true, role);
  }
  for (const role of ['Account', 'Accountant', 'DeliveryOfficer', 'DesignEngineer', 'ExecutionEngineer', 'User']) {
    assert.equal(policy.manufacturing.canViewAllPlans(auth(role)), false, role);
  }
});

test('متابعة المراحل تضيف مهندسي التصميم والتنفيذ لرؤية الكل', () => {
  assert.equal(policy.manufacturing.canViewAllStages(auth('DesignEngineer')), true);
  assert.equal(policy.manufacturing.canViewAllStages(auth('ExecutionEngineer')), true);
  assert.equal(policy.manufacturing.canViewAllStages(auth('Account')), false);
});

test('اعتمادا المديرين لصاحب الدور وحده — الأدمن لا يعتمد بدلًا عنهما', () => {
  assert.equal(policy.manufacturing.canApproveFactory(auth('FactoryManager')), true);
  assert.equal(policy.manufacturing.canApproveFactory(auth('Admin')), false);
  assert.equal(policy.manufacturing.canApproveProduction(auth('ProductionManager')), true);
  assert.equal(policy.manufacturing.canApproveProduction(auth('Admin')), false);
  assert.equal(policy.manufacturing.canApproveProduction(auth('ProductionOfficer')), false);
});

test('بدل الجودة لمدير المصنع ومسؤول الإنتاج فقط، وقرار التاريخ لمدير الإنتاج والأدمن', () => {
  assert.equal(policy.manufacturing.canSubstituteQuality(auth('FactoryManager')), true);
  assert.equal(policy.manufacturing.canSubstituteQuality(auth('ProductionOfficer')), true);
  assert.equal(policy.manufacturing.canSubstituteQuality(auth('ProductionManager')), false);
  assert.equal(policy.manufacturing.canSubstituteQuality(auth('Admin')), false);
  assert.equal(policy.manufacturing.canApproveDate(auth('ProductionManager')), true);
  assert.equal(policy.manufacturing.canApproveDate(auth('Admin')), true);
  assert.equal(policy.manufacturing.canApproveDate(auth('FactoryManager')), false);
});

test('رؤية صور المرحلة بالأدوار تشمل المحاسب ومسؤول التسليمات', () => {
  assert.equal(policy.manufacturing.canViewStageImagesByRole(auth('Account')), true);
  assert.equal(policy.manufacturing.canViewStageImagesByRole(auth('DeliveryOfficer')), true);
  assert.equal(policy.manufacturing.canViewStageImagesByRole(auth('User')), false);
});

// ═══════════════ سلسلة الاعتمادات ═══════════════

test('الجودة للمعيّن وحده، ولا يجمع مسؤول المرحلة بين التنفيذ والجودة', () => {
  const s = stage();
  assert.deepEqual(
    logic.approvalDecision('quality', s, { auth: auth('User', 8) }),
    { ok: true, substitute: false },
  );
  assert.equal(
    logic.approvalDecision('quality', s, { auth: auth('User', 9) }).status, 403,
  );
  // مسؤول المرحلة نفسه ولو كان معيّنًا للجودة
  const both = stage({ qualityUserId: 7 });
  assert.equal(
    logic.approvalDecision('quality', both, { auth: auth('User', 7) }).status, 403,
  );
});

test('مسؤول الإنتاج يعتمد بدل الجودة فقط، لا اعتماد مدير الإنتاج', () => {
  const s = stage();
  assert.deepEqual(
    logic.approvalDecision('quality', s, { auth: auth('ProductionOfficer', 9) }),
    { ok: true, substitute: true },
  );
  assert.equal(
    logic.approvalDecision('production', s, { auth: auth('ProductionOfficer', 9) }).status,
    403,
  );
});

test('اعتماد التنفيذ لصاحب مقعد التنفيذ، والتكرار مرفوض، وغير المنتهية مرفوضة', () => {
  const s = stage();
  assert.equal(
    logic.approvalDecision('execution', s, { auth: auth('ExecutionEngineer', 9), isExecutionSeat: true }).ok,
    true,
  );
  assert.equal(
    logic.approvalDecision('execution', s, { auth: auth('ExecutionEngineer', 9), isExecutionSeat: false }).status,
    403,
  );
  const done = stage({ executionApprovedAt: '2026-12-06', factoryApprovedAt: '2026-12-06' });
  assert.equal(
    logic.approvalDecision('execution', done, { auth: auth('ExecutionEngineer', 9), isExecutionSeat: true }).status,
    409,
  );
  assert.equal(
    logic.approvalDecision('factory', done, { auth: auth('FactoryManager', 9) }).status,
    409,
  );
  assert.equal(
    logic.approvalDecision('factory', stage({ status: 'Started' }), { auth: auth('FactoryManager', 9) }).message,
    'المرحلة ليست منتهية.',
  );
});

test('إغلاق المرحلة الكامل يحتاج الإنهاء والاعتمادات الأربعة', () => {
  assert.equal(logic.fullyClosed(stage()), false);
  assert.equal(logic.awaitingApproval(stage()), true);
  const closed = stage({
    qualityStatus: 'Approved',
    productionApprovedAt: '2026-12-06',
    factoryApprovedAt: '2026-12-06',
    executionApprovedAt: '2026-12-06',
  });
  assert.equal(logic.fullyClosed(closed), true);
  assert.equal(logic.awaitingApproval(closed), false);
  const approvals = logic.approvalsOf(closed);
  assert.equal(approvals.worker.done, true);
  assert.equal(approvals.quality.done, true);
});

// ═══════════════ إنهاء المرحلة ═══════════════

test('الإنهاء لمسؤول المرحلة أو إدارة المصنع والإنتاج، على خطة محفوظة', () => {
  const started = stage({ status: 'Started', actualEnd: null });
  assert.equal(
    logic.completeDecision(started, { auth: auth('User', 7), planStatus: 'Saved' }).ok,
    true,
  );
  assert.equal(
    logic.completeDecision(started, { auth: auth('FactoryManager', 9), planStatus: 'Saved' }).ok,
    true,
  );
  assert.equal(
    logic.completeDecision(started, { auth: auth('Sales', 9), planStatus: 'Saved' }).status,
    403,
  );
  assert.equal(
    logic.completeDecision(started, { auth: auth('User', 7), planStatus: 'Draft' }).status,
    409,
  );
});

test('إنهاء مرحلة لم تبدأ يشترط مواعيدها ومسؤوليها، وبلا مسؤول جودة لا إنهاء', () => {
  const pending = stage({ status: 'Pending', actualStart: null, actualEnd: null });
  assert.equal(
    logic.completeDecision(pending, { auth: auth('User', 7), planStatus: 'Saved' }).ok,
    true,
  );
  assert.equal(
    logic.completeDecision(
      stage({ status: 'Pending', plannedStart: null, plannedEnd: null }),
      { auth: auth('User', 7), planStatus: 'Saved' },
    ).status,
    409,
  );
  assert.equal(
    logic.completeDecision(
      stage({ status: 'Started', qualityUserId: null }),
      { auth: auth('User', 7), planStatus: 'Saved' },
    ).message,
    'حدد مسؤول الجودة قبل إنهاء المرحلة.',
  );
});

// ═══════════════ إجراءات البطاقة ═══════════════

test('أزرار المرحلة تعكس البوابات وطلب التاريخ المعلّق', () => {
  const s = stage();
  const ctx = {
    planStatus: 'Saved',
    isExecutionSeat: false,
    canViewPlan: true,
    hasPendingDateRequest: false,
    canEditMaterialsStage: false,
  };
  const qualityActions = logic.stageActions(s, { ...ctx, auth: auth('User', 8) });
  assert.equal(qualityActions.canApproveQuality, true);
  assert.equal(qualityActions.canComplete, false);
  assert.equal(qualityActions.canRequestDateChange, true);
  const pendingActions = logic.stageActions(s, {
    ...ctx, auth: auth('User', 8), hasPendingDateRequest: true,
  });
  assert.equal(pendingActions.canRequestDateChange, false);
  const workerActions = logic.stageActions(
    stage({ status: 'Started' }), { ...ctx, auth: auth('User', 7) },
  );
  assert.equal(workerActions.canComplete, true);
  assert.equal(workerActions.canUploadImage, true);
  assert.equal(workerActions.canApproveQuality, false);
});

// ═══════════════ تغيير التاريخ وتسلسله ═══════════════

test('ملاءمة التواريخ: النهاية بعد البداية ولا تتجاوز التنفيذ إلا للنجارة', () => {
  assert.equal(logic.datesFit(stage(), '2026-12-02', '2026-12-01', '2026-12-20').ok, false);
  assert.equal(logic.datesFit(stage(), '2026-12-15', '2026-12-21', '2026-12-20').ok, false);
  assert.equal(
    logic.datesFit(stage({ stageName: 'نجارة' }), '2026-12-15', '2026-12-25', '2026-12-20').ok,
    true,
  );
  assert.equal(logic.inclusiveDays('2026-12-01', '2026-12-05'), 5);
});

test('تسلسل المراحل المرتبطة: «بعد» تتبع النهاية و«مع» تتوازى واليدوية ثابتة', () => {
  const stages = [
    stage({ stageId: 1, stageName: 'نجارة', plannedStart: '2026-12-01', plannedEnd: '2026-12-10', durationDays: 10 }),
    stage({ stageId: 2, stageName: 'دهانات', plannedStart: '2026-12-05', plannedEnd: '2026-12-09', durationDays: 5 }),
    stage({ stageId: 3, stageName: 'تنجيد', plannedStart: '2026-12-05', plannedEnd: '2026-12-07', durationDays: 3 }),
    stage({ stageId: 4, stageName: 'تغليف', plannedStart: '2026-12-11', plannedEnd: '2026-12-12', durationDays: 2 }),
    stage({ stageId: 5, stageName: 'جوده-بروفا', plannedStart: '2026-12-13', plannedEnd: '2026-12-13', durationDays: 1 }),
  ];
  const modes = new Map([
    [2, { mode: 'After', refStageId: 1 }],
    [3, { mode: 'With', refStageId: 2 }],
    [4, { mode: 'After', refStageId: 2 }],
  ]);
  const changed = logic.cascadeDependents(stages, modes);
  const byId = new Map(changed.map((s) => [s.stageId, s]));
  assert.equal(logic.isoDate(byId.get(2).plannedStart), '2026-12-11');
  assert.equal(logic.isoDate(byId.get(2).plannedEnd), '2026-12-15');
  assert.equal(logic.isoDate(byId.get(3).plannedStart), '2026-12-11');
  // «بعد الدهانات» تنتظر أطول المتوازيين معها (التنجيد ينتهي 13)
  assert.equal(logic.isoDate(byId.get(4).plannedStart), '2026-12-16');
  assert.equal(byId.has(5), false);
  assert.equal(byId.has(1), false);
});

test('انزياح تابعي النجارة عبر الاعتماديات دون من بدأ فعليًا', () => {
  const stages = [
    stage({ stageId: 1, stageName: 'نجارة' }),
    stage({ stageId: 2, status: 'Pending', actualStart: null, plannedStart: '2026-12-11', plannedEnd: '2026-12-15', durationDays: 5 }),
    stage({ stageId: 3, status: 'Started', plannedStart: '2026-12-11', plannedEnd: '2026-12-15', durationDays: 5 }),
  ];
  const deps = [
    { stageId: 2, dependsOnStageId: 1 },
    { stageId: 3, dependsOnStageId: 1 },
  ];
  const shifted = logic.shiftFollowers(stages, deps, 1, '2026-12-10', '2026-12-13');
  assert.equal(shifted.length, 1);
  assert.equal(logic.isoDate(shifted[0].plannedStart), '2026-12-14');
  assert.equal(logic.isoDate(shifted[0].plannedEnd), '2026-12-18');
});

// ═══════════════ الخامات المتوقعة ═══════════════

test('رؤية الخامات وتحريرها: مخطط أو مدعو مقبول أو مسؤول مرحلة، والتحرير لصاحبها ومسؤول مرحلتها', () => {
  const s = stage();
  assert.equal(logic.canSeeMaterials(auth('Sales', 9), {
    myInviteStatus: null, stageWorkerUserIds: [7],
  }), false);
  assert.equal(logic.canSeeMaterials(auth('Sales', 9), {
    myInviteStatus: 'Approved', stageWorkerUserIds: [7],
  }), true);
  assert.equal(logic.canSeeMaterials(auth('User', 7), {
    myInviteStatus: null, stageWorkerUserIds: [7],
  }), true);
  assert.equal(logic.canSeeMaterials(auth('ProductionOfficer', 9), {
    myInviteStatus: null, stageWorkerUserIds: [],
  }), true);
  assert.equal(logic.canEditStageMaterials(auth('User', 7), s), true);
  assert.equal(logic.canEditStageMaterials(auth('FactoryManager', 9), s), false);
  assert.equal(logic.canEditStageMaterials(auth('ProductionManager', 9), s), true);
  const material = { ownerUserId: 11 };
  assert.equal(logic.canEditMaterial(auth('User', 11), material, s), true);
  assert.equal(logic.canEditMaterial(auth('User', 12), material, s), false);
});

// ═══════════════ رؤية الخطة ═══════════════

test('رؤية الخطة: أدوار العرض أو المشاركة الشخصية وحدها', () => {
  const none = {
    isAttendee: false, isStageWorkerOrQuality: false,
    isExecutionSeat: false, isDesignSeat: false, isPeerReviewer: false,
  };
  assert.equal(logic.canViewPlan(auth('Sales', 9), none), true);
  assert.equal(logic.canViewPlan(auth('Account', 9), none), false);
  assert.equal(logic.canViewPlan(auth('Account', 9), { ...none, isAttendee: true }), true);
  assert.equal(logic.canViewPlan(auth('User', 9), { ...none, isStageWorkerOrQuality: true }), true);
  assert.equal(logic.isPersonallyInvolved({ ...none, isExecutionSeat: true }), true);
  assert.equal(logic.isPersonallyInvolved(none), false);
});

// ═══════════════ الإشعارات: مستقبلون ونصوص ═══════════════

test('إشعار إنهاء المرحلة: الجودة والمديران ومهندس التنفيذ بنص بلازور', () => {
  const notices = logic.notifyFinishStage({
    executionOrderId: 92,
    stageName: 'نجارة',
    qualityUsername: 'quality1',
    executionUsernames: ['exec1'],
  });
  assert.equal(notices.length, 3);
  assert.deepEqual(notices[0].targets, ['quality1']);
  assert.deepEqual(notices[1].targets, ['ProductionManager', 'FactoryManager']);
  assert.deepEqual(notices[2].targets, ['exec1']);
  assert.match(notices[0].message, /^EXE-00092: مرحلة نجارة انتهت وتنتظر الاعتمادات الأربعة/);
  assert.equal(notices[0].formName, 'factory/production-plans');
});

test('إشعارا الصور: تحصيل النجارة، وتحصيل وتسليم الجودة-البروفا، ولا إشعار لغيرهما', () => {
  const carpentry = logic.imageNotices({
    kind: 'Carpentry', clientName: 'عميل', invoiceNumber: 'INV-1', executionOrderId: 92,
  });
  assert.equal(carpentry.length, 1);
  assert.deepEqual(carpentry[0].targets, ['Sales', 'SalesManager', 'Account', 'AccountManager']);
  assert.equal(
    carpentry[0].message,
    'تم إرفاق صور مرحلة النجارة، برجاء متابعة العميل للتحصيل. العميل عميل · فاتورة INV-1 · أمر تنفيذ EXE-00092.',
  );
  const final = logic.imageNotices({
    kind: 'Final', clientName: 'عميل', invoiceNumber: null, executionOrderId: 92,
  });
  assert.equal(final.length, 2);
  assert.deepEqual(final[1].targets, ['DeliveryOfficer', 'ProductionManager', 'FactoryManager']);
  assert.equal(final[1].title, 'متابعة التسليم');
  assert.deepEqual(logic.imageNotices({
    kind: 'Stage', clientName: 'عميل', invoiceNumber: null, executionOrderId: 92,
  }), []);
});

test('نوع صورة المرحلة: نجارة وبروفا وباقي المراحل عام', () => {
  assert.equal(logic.imageKindForStage(stage({ stageName: 'نجارة' })), 'Carpentry');
  assert.equal(logic.imageKindForStage(stage({ stageKind: 'Carpentry', stageName: 'أخرى' })), 'Carpentry');
  assert.equal(logic.imageKindForStage(stage({ stageName: 'جوده-بروفا' })), 'Final');
  assert.equal(logic.imageKindForStage(stage({ stageName: 'تغليف' })), 'Stage');
});

test('إشعارا طلب تغيير التاريخ وقراره بمستقبلي بلازور', () => {
  const request = logic.notifyDateChangeRequest({
    executionOrderId: 92, stageName: 'دهانات',
    oldStart: '2026-12-01', oldEnd: '2026-12-05',
    newStart: '2026-12-03', newEnd: '2026-12-08', reason: 'تأخر الخامة',
  });
  assert.deepEqual(request[0].targets, ['ProductionManager', 'Admin', 'FactoryManager']);
  assert.match(request[0].message, /السبب: تأخر الخامة\. التاريخ الحالي ساري حتى الموافقة\.$/);
  const decision = logic.notifyDateChangeDecision({
    executionOrderId: 92, stageName: 'دهانات', approve: false, requestedBy: 'worker1',
  });
  assert.deepEqual(decision[0].targets, ['worker1', 'FactoryManager', 'ProductionManager', 'Admin']);
  assert.match(decision[0].message, /رُفض الطلب\. التاريخ القديم ما زال ساريًا\.$/);
});

test('إشعار رد الاجتماع لمنشئه، واكتمال الموافقة لمسؤولي المراحل', () => {
  const reply = logic.notifyMeetingDecision({
    employeeName: 'موظف', clientName: 'عميل', approve: true, creatorUsername: 'exec1',
  });
  assert.equal(reply[0].title, 'موافقة على الدعوة');
  assert.equal(reply[0].message, 'موظف وافق على دعوة اجتماع خطة عميل.');
  const workers = logic.notifyMeetingApprovedWorkers({
    executionOrderId: 92, dueDate: '2027-01-15',
    stages: [{ stageName: 'نجارة', workerUsername: 'w1' }, { stageName: 'دهانات', workerUsername: null }],
  });
  assert.equal(workers.length, 1);
  assert.match(workers[0].message, /السقف 2027\/01\/15\.$/);
});

test('إشعار الخامة لصاحبها وتجاوز الحد الأقصى للأدمن وحده', () => {
  const material = logic.notifyMaterialRegistered({
    executionOrderId: 92, materialName: 'خشب زان', clientName: 'عميل', ownerUsername: 'w1',
  });
  assert.equal(material[0].message, 'EXE-00092: سُجّلت خامة متوقعة «خشب زان» باسمك في خطة عميل.');
  assert.deepEqual(logic.notifyStandardOverrun({
    executionOrderId: 92, stageName: 'نجارة', enteredDays: 10, limitDays: 10, stageId: 1,
  }), []);
  const overrun = logic.notifyStandardOverrun({
    executionOrderId: 92, stageName: 'نجارة', enteredDays: 20, limitDays: 10, stageId: 1,
  });
  assert.deepEqual(overrun[0].targets, ['Admin']);
  assert.match(overrun[0].message, /مدتها المدخلة 20 يومًا وتتجاوز حدها الأقصى \(10 أيام\)\./);
});

// ═══════════════ الصور والعينة ومتفرقات ═══════════════

test('خانة الصورة ترمّز المنتج والمكوّن وتُقرأ راجعة', () => {
  assert.equal(logic.slotKeyOf(12, 34), '12:34');
  assert.equal(logic.slotKeyOf(12, null), '12:');
  assert.deepEqual(logic.parseSlotKey('12:34'), { productId: 12, componentId: 34 });
  assert.deepEqual(logic.parseSlotKey('12:'), { productId: 12, componentId: null });
  assert.equal(logic.parseSlotKey('abc'), null);
  assert.equal(logic.parseSlotKey('0:1'), null);
});

test('بصمة محتوى الصورة تطابق امتدادها', () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0]);
  const webp = Buffer.from('RIFFxxxxWEBP', 'ascii');
  assert.equal(logic.contentMatchesType(jpeg, '.jpg'), true);
  assert.equal(logic.contentMatchesType(png, '.jpg'), false);
  assert.equal(logic.contentMatchesType(png, '.png'), true);
  assert.equal(logic.contentMatchesType(webp, '.webp'), true);
  assert.equal(logic.contentMatchesType(Buffer.from('short'), '.png'), false);
});

test('حالة العينة بنص صفحة الخطة وفرعيتا النجارة بأسمائهما', () => {
  assert.equal(logic.sampleStatusText(null), 'لم تُرسل العينات.');
  assert.match(logic.sampleStatusText({
    status: 'Pending', sentAt: '2026-12-01', dueAt: '2026-12-06',
  }, new Date('2026-12-03')), /آخر موعد للرد 2026\/12\/06/);
  assert.match(logic.sampleStatusText({
    status: 'Pending', sentAt: '2026-12-01', dueAt: '2026-12-06',
  }, new Date('2026-12-09')), /انتهت مهلة الرد/);
  assert.equal(logic.subStageName('BedroomDining'), 'نوم وسفرة');
  assert.equal(logic.subStageName('Salon'), 'صالونات وأنتريهات');
});

test('المرحلة الجارية في القائمة وحالة القسم', () => {
  const stages = [
    stage({ stageId: 1, stageName: 'نجارة', sortOrder: 1, status: 'Done' }),
    stage({ stageId: 2, stageName: 'دهانات', sortOrder: 2, status: 'Started' }),
    stage({ stageId: 3, stageName: 'تغليف', sortOrder: 3, status: 'Pending' }),
  ];
  assert.equal(logic.currentStageName(stages), 'دهانات');
  assert.equal(logic.currentStageName([stage({ status: 'Done', qualityStatus: 'Approved', productionApprovedAt: 'x', factoryApprovedAt: 'x', executionApprovedAt: 'x' })]), null);
  assert.equal(logic.deptStateOf(stage({ status: 'Started', plannedEnd: '2026-12-01' }), new Date('2026-12-03')), 'late');
  assert.equal(logic.deptStateOf(stage(), new Date('2026-12-03')), 'waiting');
});
