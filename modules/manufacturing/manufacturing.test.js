// اختبارات التصنيع — منطق نقي بلا قاعدة بيانات حية:
// بوابات الأدوار، سلسلة الاعتمادات، بدء المرحلة وبوابة سابقاتها
// وإنهاؤها وإبلاغ تعذرها، خطط الصيانة واعتماداتها الثلاثة،
// العدّادات الموحدة، تغيير التاريخ وتسلسله، الخامات المتوقعة،
// مستقبلو الإشعارات ونصوصها وروابطها، خانات الصور، وحالة العينة.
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

test('متابعة المراحل: المهندس بالمقعد الصريح وحده لا رؤية الكل بالدور', () => {
  assert.equal(policy.manufacturing.canViewAllStages(auth('DesignEngineer')), false);
  assert.equal(policy.manufacturing.canViewAllStages(auth('ExecutionEngineer')), false);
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

test('مقعد التنفيذ الصريح بمعرف الموظف حاكم: المسند يدخل ولو اختلف دوره، وغير المسند بنفس الدور لا يدخل', () => {
  // حساب مسند: المقعد له، فلا دور ولا اسم مستخدم يمنعانه.
  assert.equal(logic.engineerSeatDecision({
    assignedEmployeeId: 42, myEmployeeId: 42, hasRole: false,
    myBranchId: 1, dealBranchId: 2,
  }), true);
  // حساب آخر بنفس دور مهندس التنفيذ وغير مسند: لا يدخل مقعد غيره
  // ولو كان في فرع الصفقة نفسه.
  assert.equal(logic.engineerSeatDecision({
    assignedEmployeeId: 42, myEmployeeId: 43, hasRole: true,
    myBranchId: 2, dealBranchId: 2,
  }), false);
  // بلا معرف موظف لا مقعد صريح.
  assert.equal(logic.engineerSeatDecision({
    assignedEmployeeId: 42, myEmployeeId: null, hasRole: true,
    myBranchId: 2, dealBranchId: 2,
  }), false);
});

test('فراغ مقعد التنفيذ: لا أحد يدخل بالدور أو الفرع، ومهمة الإسناد للمدير هي المسار', () => {
  assert.equal(logic.engineerSeatDecision({
    assignedEmployeeId: null, myEmployeeId: 43, hasRole: true,
    myBranchId: 2, dealBranchId: 2,
  }), false);
  assert.equal(logic.engineerSeatDecision({
    assignedEmployeeId: null, myEmployeeId: 43, hasRole: true,
    myBranchId: 1, dealBranchId: 2,
  }), false);
  assert.equal(logic.engineerSeatDecision({
    assignedEmployeeId: null, myEmployeeId: 43, hasRole: false,
    myBranchId: 2, dealBranchId: 2,
  }), false);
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

test('لا إنهاء لمرحلة لم تبدأ، وبلا مسؤول جودة لا إنهاء', () => {
  const pending = stage({ status: 'Pending', actualStart: null, actualEnd: null });
  assert.deepEqual(
    logic.completeDecision(pending, { auth: auth('User', 7), planStatus: 'Saved' }),
    { ok: false, status: 409, message: 'المرحلة ليست جارية.' },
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
  const pending = { status: 'Pending', actualStart: null };
  const stages = [
    stage({ stageId: 1, stageName: 'نجارة', plannedStart: '2026-12-01', plannedEnd: '2026-12-10', durationDays: 10 }),
    stage({ ...pending, stageId: 2, stageName: 'دهانات', plannedStart: '2026-12-05', plannedEnd: '2026-12-09', durationDays: 5 }),
    stage({ ...pending, stageId: 3, stageName: 'تنجيد', plannedStart: '2026-12-05', plannedEnd: '2026-12-07', durationDays: 3 }),
    stage({ ...pending, stageId: 4, stageName: 'تغليف', plannedStart: '2026-12-11', plannedEnd: '2026-12-12', durationDays: 2 }),
    stage({ ...pending, stageId: 5, stageName: 'جوده-بروفا', plannedStart: '2026-12-13', plannedEnd: '2026-12-13', durationDays: 1 }),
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


// ═══════════════ بدء المرحلة وبوابة السابقات ═══════════════

const approvedStage = (overrides = {}) => stage({
  status: 'Done',
  qualityStatus: 'Approved',
  productionApprovedAt: '2026-12-06',
  factoryApprovedAt: '2026-12-06',
  executionApprovedAt: '2026-12-06',
  ...overrides,
});

test('البدء لمسؤول المرحلة أو المديرين، ودور المصنع العام وحده لا يحرّك مرحلة', () => {
  const pending = stage({ status: 'Pending', actualStart: null, actualEnd: null });
  const ctx = { planStatus: 'Saved', blockedReason: null };
  assert.equal(logic.startDecision(pending, { ...ctx, auth: auth('User', 7) }).ok, true);
  assert.equal(logic.startDecision(pending, { ...ctx, auth: auth('FactoryManager', 9) }).ok, true);
  assert.equal(logic.startDecision(pending, { ...ctx, auth: auth('Admin', 9) }).ok, true);
  assert.equal(logic.startDecision(pending, { ...ctx, auth: auth('factory', 9) }).status, 403);
  assert.equal(logic.startDecision(pending, { ...ctx, auth: auth('User', 9) }).status, 403);
  assert.equal(policy.manufacturing.canMove(auth('factory')), false);
  assert.equal(
    logic.startDecision(stage({ status: 'Started' }), { ...ctx, auth: auth('User', 7) }).message,
    'المرحلة ليست بانتظار البدء.',
  );
  assert.equal(
    logic.startDecision(
      stage({ status: 'Pending', plannedStart: null, plannedEnd: null }),
      { ...ctx, auth: auth('User', 7) },
    ).message,
    'المرحلة بلا مدد. مسئولها يكتب البداية والنهاية قبل البدء.',
  );
  assert.equal(
    logic.startDecision(pending, {
      ...ctx, auth: auth('User', 7), blockedReason: 'لا تبدأ «دهانات» قبل انتهاء واعتماد «نجارة» (لم تنتهِ بعد).',
    }).status,
    409,
  );
});

test('بوابة التسلسل: لا بدء قبل انتهاء السابقة واكتمال اعتماداتها الأربعة', () => {
  const carpentry = stage({
    stageId: 1, stageName: 'نجارة', sortOrder: 1, status: 'Started', actualEnd: null,
  });
  const veneer = stage({
    stageId: 2, stageName: 'قشرة', sortOrder: 2, status: 'Pending',
    actualStart: null, actualEnd: null,
  });
  const reason = logic.startBlockReason(veneer, [carpentry, veneer], null, null, false);
  assert.equal(reason, 'لا تبدأ «قشرة» قبل انتهاء واعتماد «نجارة» (لم تنتهِ بعد).');
  const doneNoQuality = { ...carpentry, status: 'Done', qualityStatus: 'Pending' };
  assert.match(
    logic.startBlockReason(veneer, [doneNoQuality, veneer], null, null, false),
    /انتهت وبانتظار اعتماد الجودة/,
  );
  const closed = approvedStage({ stageId: 1, stageName: 'نجارة', sortOrder: 1 });
  assert.equal(logic.startBlockReason(veneer, [closed, veneer], null, null, false), null);
  assert.deepEqual(
    logic.gateState(veneer, [closed, veneer], null, null, false),
    { canStart: true, blockedReason: null, blockers: [] },
  );
});

test('الدهان والتنجيد متوازيان في الإنتاج، وما بعدهما ينتظرهما معًا', () => {
  const paint = stage({
    stageId: 5, stageName: 'دهان', sortOrder: 5, status: 'Started', actualEnd: null,
  });
  const upholstery = stage({
    stageId: 6, stageName: 'تنجيد', sortOrder: 6, status: 'Pending',
    actualStart: null, actualEnd: null,
  });
  const finishing = stage({
    stageId: 7, stageName: 'تشطيب', sortOrder: 7, status: 'Pending',
    actualStart: null, actualEnd: null,
  });
  const before = [1, 2, 3, 4].map((n) => approvedStage({
    stageId: n, stageName: `مرحلة ${n}`, sortOrder: n,
  }));
  const plan = [...before, paint, upholstery, finishing];
  assert.equal(logic.startBlockReason(upholstery, plan, null, null, false), null);
  const blockers = logic.startBlockers(finishing, plan, null, null, false);
  assert.deepEqual(blockers.map((b) => b.stageName), ['دهان', 'تنجيد']);
});

test('الاعتمادات الصريحة وطريقة البدء تحددان السابقات، والصيانة تسلسلية دائمًا', () => {
  const a = stage({ stageId: 1, stageName: 'نجارة', sortOrder: 1, status: 'Started', actualEnd: null });
  const b = approvedStage({ stageId: 2, stageName: 'قشرة', sortOrder: 2 });
  const c = stage({
    stageId: 3, stageName: 'دهان', sortOrder: 5, status: 'Pending',
    actualStart: null, actualEnd: null,
  });
  // اعتماد صريح على القشرة: سابقاتها هي تمنع أيضًا بالتوسعة المتعدية
  assert.match(
    logic.startBlockReason(c, [a, b, c], new Map([[3, [2]]]), null, false),
    /لا تبدأ «دهان» قبل انتهاء واعتماد «نجارة»/,
  );
  // اعتماد صريح على مرحلة معتمدة وحدها يفتح البوابة
  const closedA = approvedStage({ stageId: 1, stageName: 'نجارة', sortOrder: 1 });
  const runningB = stage({
    stageId: 2, stageName: 'قشرة', sortOrder: 2, status: 'Started', actualEnd: null,
  });
  assert.equal(
    logic.startBlockReason(c, [closedA, runningB, c], new Map([[3, [1]]]), null, false),
    null,
  );
  // «مع» القشرة: ينتظر سابقاتها هي
  const modes = new Map([[3, { mode: 'With', refStageId: 2 }]]);
  assert.match(
    logic.startBlockReason(c, [a, b, c], null, modes, false),
    /لا تبدأ «دهان» قبل انتهاء واعتماد «نجارة»/,
  );
  // صيانة: ثلاث اعتمادات تكفي، والتسلسل بلا توازٍ دهان/تنجيد
  const maintPaint = stage({
    stageId: 5, stageName: 'دهان', sortOrder: 5, status: 'Done',
    qualityStatus: 'Approved',
    productionApprovedAt: '2026-12-20', factoryApprovedAt: '2026-12-20',
    executionApprovedAt: null,
  });
  const maintUpholstery = stage({
    stageId: 6, stageName: 'تنجيد', sortOrder: 6, status: 'Pending',
    actualStart: null, actualEnd: null,
  });
  assert.equal(logic.fullyClosed(maintPaint, true), true);
  assert.equal(logic.fullyClosed(maintPaint, false), false);
  assert.equal(
    logic.startBlockReason(maintUpholstery, [maintPaint, maintUpholstery], null, null, true),
    null,
  );
  const runningPaint = { ...maintPaint, status: 'Started', qualityStatus: 'Pending' };
  assert.match(
    logic.startBlockReason(maintUpholstery, [runningPaint, maintUpholstery], null, null, true),
    /لا تبدأ «تنجيد» قبل انتهاء واعتماد «دهان»/,
  );
});

test('إبلاغ التعذر بنفس بوابة التحريك وبسبب مكتوب', () => {
  const s = stage({ status: 'Started' });
  assert.equal(
    logic.unableDecision(s, { auth: auth('User', 7), planStatus: 'Saved', note: 'تأخر الخشب' }).ok,
    true,
  );
  assert.equal(
    logic.unableDecision(s, { auth: auth('User', 9), planStatus: 'Saved', note: 'x' }).status,
    403,
  );
  assert.equal(
    logic.unableDecision(s, { auth: auth('User', 7), planStatus: 'Saved', note: ' ' }).status,
    400,
  );
});

test('أزرار البدء والتعذر في البطاقة تعكس البوابة والصلاحية', () => {
  const pending = stage({ status: 'Pending', actualStart: null, actualEnd: null });
  const base = {
    planStatus: 'Saved', isExecutionSeat: false, canViewPlan: true,
    hasPendingDateRequest: false, canEditMaterialsStage: false,
    isMaintenance: false, blockedReason: null,
  };
  const worker = logic.stageActions(pending, { ...base, auth: auth('User', 7) });
  assert.equal(worker.canStart, true);
  assert.equal(worker.canReportUnable, true);
  assert.equal(worker.canComplete, false);
  const blocked = logic.stageActions(pending, {
    ...base, auth: auth('User', 7), blockedReason: 'لا تبدأ «دهانات» قبل انتهاء واعتماد «نجارة» (لم تنتهِ بعد).',
  });
  assert.equal(blocked.canStart, false);
  assert.match(blocked.blockedReason, /لا تبدأ/);
  const stranger = logic.stageActions(pending, { ...base, auth: auth('Sales', 9) });
  assert.equal(stranger.canStart, false);
  assert.equal(stranger.canReportUnable, false);
});

// ═══════════════ خطة الصيانة ═══════════════

test('تمييز خطة الصيانة ورقمها ومتحمّل تكلفتها بلا مبالغ', () => {
  assert.equal(logic.isMaintenancePlan({ planKind: 'Maintenance', maintenanceId: 2 }), true);
  assert.equal(logic.isMaintenancePlan({ planKind: 'Production', executionOrderId: 92 }), false);
  assert.equal(logic.planNumber({ planKind: 'Maintenance', maintenanceId: 2 }), 'صيانة #2');
  assert.equal(logic.planNumber({ executionOrderId: 92 }), 'EXE-00092');
  assert.equal(logic.costBearerName('Company'), 'على الشركة');
  assert.equal(logic.costBearerName('Client'), 'على العميل');
  assert.equal(logic.costBearerName(null), null);
});

test('اعتمادات الصيانة ثلاثة: لا تنفيذ، والأدمن يعتمد بدل المديرين', () => {
  const s = stage();
  const ctx = { isMaintenance: true, isExecutionSeat: true };
  assert.equal(
    logic.approvalDecision('execution', s, { ...ctx, auth: auth('ExecutionEngineer', 9) }).status,
    403,
  );
  assert.equal(logic.approvalDecision('factory', s, { ...ctx, auth: auth('Admin', 9) }).ok, true);
  assert.equal(logic.approvalDecision('production', s, { ...ctx, auth: auth('Admin', 9) }).ok, true);
  assert.equal(
    logic.approvalDecision('factory', s, { auth: auth('Admin', 9) }).status,
    403,
  );
  const actions = logic.stageActions(s, {
    auth: auth('Admin', 9), planStatus: 'Saved', isMaintenance: true,
    isExecutionSeat: true, canViewPlan: true,
    hasPendingDateRequest: false, canEditMaterialsStage: false,
  });
  assert.equal(actions.canApproveExecution, false);
  assert.equal(actions.canApproveFactory, true);
  assert.equal(actions.canRequestDateChange, false);
});

test('رؤية خطة الصيانة بأدوار المتابعة أو صلاحية العرض لشخص بعينه', () => {
  assert.equal(policy.manufacturing.canViewMaintenancePlan(auth('DeliveryOfficer')), true);
  assert.equal(policy.manufacturing.canViewMaintenancePlan(auth('Sales')), true);
  assert.equal(policy.manufacturing.canViewMaintenancePlan(auth('Account')), false);
  const granted = auth('HrOperation', 9);
  granted.claims = new Set(['frmDeliveryMaintenance:View']);
  assert.equal(policy.manufacturing.canViewMaintenancePlan(granted), true);
  const planGranted = auth('HrOperation', 9);
  planGranted.claims = new Set(['frm_ProductionPlans:View']);
  assert.equal(policy.manufacturing.canViewAllPlans(planGranted), true);
  assert.equal(policy.manufacturing.canViewAllPlans(auth('HrOperation', 9)), false);
});

// ═══════════════ العدّادات الموحدة ═══════════════

test('عدّادات الخطة: المنجز منتهٍ معتمد بالكامل فقط والنسبة منه', () => {
  const today = new Date('2026-12-22');
  const stages = [
    approvedStage({ stageId: 1, sortOrder: 1 }),
    stage({ stageId: 2, sortOrder: 2 }), // منتهية بانتظار الجودة
    stage({
      stageId: 3, sortOrder: 3, status: 'Started', actualEnd: null,
      plannedStart: '2026-12-20', plannedEnd: '2026-12-21',
    }), // جارية متأخرة
    stage({
      stageId: 4, sortOrder: 4, status: 'Pending',
      actualStart: null, actualEnd: null,
      plannedStart: '2026-12-25', plannedEnd: '2026-12-27',
    }),
  ];
  const counters = logic.planCounters(stages, false, today);
  assert.equal(counters.stagesTotal, 4);
  assert.equal(counters.stagesCompleted, 1);
  assert.equal(counters.stagesAwaitingApproval, 1);
  assert.equal(counters.stagesAwaitingQuality, 1);
  assert.equal(counters.stagesRunning, 1);
  assert.equal(counters.stagesLate, 1);
  assert.equal(counters.progressPercent, 25);
});

test('عدّادات قائمة الخطط ومتابعة المراحل بتعريفات بلازور', () => {
  const today = new Date('2026-12-22');
  const summaries = [
    {
      isMaintenance: false, isFinished: false, isLate: true,
      deliveryDate: '2026-12-25',
      counters: { stagesRunning: 1, stagesAwaitingApproval: 0 },
    },
    {
      isMaintenance: true, isFinished: false, isLate: false,
      deliveryDate: '2026-12-28',
      counters: { stagesRunning: 0, stagesAwaitingApproval: 2 },
    },
    {
      isMaintenance: false, isFinished: true, isLate: false,
      deliveryDate: '2026-12-23',
      counters: { stagesRunning: 0, stagesAwaitingApproval: 0 },
    },
  ];
  assert.deepEqual(logic.plansCounters(summaries, today), {
    total: 3, maintenance: 1, running: 1, late: 1,
    dueThisWeek: 2, awaitingApproval: 1, finished: 1,
  });
  const rows = [
    stage({
      stageId: 1, status: 'Started', actualEnd: null,
      plannedStart: '2026-12-20', plannedEnd: '2026-12-21',
    }),
    stage({ stageId: 2 }), // بانتظار الجودة والمديرين
    { ...approvedStage({ stageId: 3 }), isMaintenance: true },
    stage({
      stageId: 4, status: 'Pending', actualStart: null, actualEnd: null,
      plannedStart: '2027-01-05', plannedEnd: '2027-01-07',
    }),
  ];
  assert.deepEqual(logic.followCounters(rows, today), {
    total: 2, everything: 4, late: 1, quality: 1,
    managers: 1, running: 0, maintenance: 1,
  });
});

// ═══════════════ إشعارات الصيانة والتعذر وروابطها ═══════════════

test('إشعار إنهاء مرحلة الصيانة بنص الخدمة ورابط خطتها مباشرة', () => {
  const notices = logic.notifyFinishStage({
    isMaintenance: true, planId: 19, stageName: 'دهان',
    qualityUsername: 'quality1', executionUsernames: ['exec1'],
  });
  assert.equal(notices.length, 1);
  assert.equal(notices[0].title, 'بانتظار الاعتماد');
  assert.equal(
    notices[0].message,
    'مرحلة صيانة «دهان» انتهت وبانتظار اعتماد الجودة والمديرين.',
  );
  assert.deepEqual(notices[0].targets, ['ProductionManager', 'FactoryManager']);
  assert.equal(notices[0].formName, 'factory/maintenance-plans');
  assert.equal(notices[0].relatedTable, 'ProductionPlans');
  assert.equal(notices[0].relatedId, 19);
});

test('إشعارات الإنتاج تفتح الخطة برقم أمر التنفيذ لا رقم المرحلة', () => {
  const notices = logic.notifyFinishStage({
    executionOrderId: 92, planId: 7, stageName: 'نجارة',
    qualityUsername: 'quality1', executionUsernames: ['exec1'],
  });
  for (const notice of notices) {
    assert.equal(notice.formName, 'factory/production-plans');
    assert.equal(notice.relatedTable, 'ExecutionOrders');
    assert.equal(notice.relatedId, 92);
  }
  const quality = logic.notifyQualityApproved({
    executionOrderId: 92, planId: 7, stageName: 'نجارة',
  });
  assert.equal(quality[0].relatedId, 92);
});

test('إبلاغ التعذر لمدير الإنتاج وعمليات الموارد البشرية بنص بلازور', () => {
  const notices = logic.notifyUnable({
    executionOrderId: 92, planId: 7, stageName: 'نجارة', note: 'تأخر الخشب',
  });
  assert.equal(notices[0].title, 'طلب تعذر');
  assert.equal(
    notices[0].message,
    'EXE-00092: نجارة — تأخر الخشب لا يغيّر تاريخ التنفيذ.',
  );
  assert.deepEqual(notices[0].targets, ['ProductionManager', 'HrOperation']);
  assert.equal(notices[0].relatedId, 92);
  const maintenance = logic.notifyUnable({
    isMaintenance: true, maintenanceId: 2, planId: 19,
    stageName: 'دهان', note: 'نقص الدهان',
  });
  assert.match(maintenance[0].message, /^صيانة #2: دهان/);
  assert.equal(maintenance[0].formName, 'factory/maintenance-plans');
  assert.equal(maintenance[0].relatedId, 19);
});

// ═══════════════ بندا بيومى: التالية والترحيل ═══════════════

test('المرحلة التالية: المتوازيتان بعد النجارة معًا، وما بعدهما لا يُشعَر قبل اكتمالهما', () => {
  const approved = {
    qualityStatus: 'Approved',
    productionApprovedAt: '2026-12-01T10:00:00',
    factoryApprovedAt: '2026-12-01T11:00:00',
    executionApprovedAt: '2026-12-01T12:00:00',
  };
  const stages = [
    stage({ stageId: 1, stageName: 'نجارة', sortOrder: 1, status: 'Done', ...approved }),
    stage({ stageId: 2, stageName: 'دهانات', sortOrder: 2, status: 'Pending', actualStart: null }),
    stage({ stageId: 3, stageName: 'تنجيد', sortOrder: 3, status: 'Pending', actualStart: null }),
    stage({ stageId: 4, stageName: 'تغليف', sortOrder: 4, status: 'Pending', actualStart: null }),
  ];
  const afterCarpentry = logic.nextStagesAfter(stages[0], stages, null, null);
  assert.deepEqual(afterCarpentry.map((x) => x.stageId), [2, 3]);

  const paintDone = stages.map((x) => (x.stageId === 2
    ? { ...x, status: 'Done', actualStart: '2026-12-02T09:00:00' }
    : x));
  // التغليف ممنوع بالتنجيد أيضًا فلا إشعار له عند انتهاء الدهانات.
  assert.deepEqual(
    logic.nextStagesAfter(paintDone[1], paintDone, null, null), [],
  );

  const bothDone = paintDone.map((x) => (x.stageId === 3
    ? { ...x, status: 'Done', actualStart: '2026-12-02T09:00:00', ...approved }
    : x));
  assert.deepEqual(
    logic.nextStagesAfter(bothDone[1], bothDone, null, null)
      .map((x) => x.stageId),
    [4],
  );
});

test('المرحلة التالية: البدأت والمنتهية لا تُشعَر، والاعتماديات الصريحة تحكم', () => {
  const stages = [
    stage({ stageId: 1, stageName: 'نجارة', sortOrder: 1, status: 'Done' }),
    stage({ stageId: 2, stageName: 'دهانات', sortOrder: 2, status: 'Started' }),
    stage({ stageId: 3, stageName: 'تغليف', sortOrder: 3, status: 'Pending', actualStart: null }),
  ];
  const deps = new Map([[3, [1]]]);
  assert.deepEqual(
    logic.nextStagesAfter(stages[0], stages, deps, null).map((x) => x.stageId),
    [3],
  );
});

test('إشعار المرحلة التالية لمسؤولها بمواعيدها، وبلا مسؤول لمدير الإنتاج', () => {
  const nextStage = stage({
    stageId: 2, stageName: 'دهانات',
    plannedStart: '2026-12-11', plannedEnd: '2026-12-15',
  });
  const notice = logic.notifyNextStage({
    executionOrderId: 92, planId: 7, finishedStageName: 'نجارة',
    nextStage, workerUsername: 'paint1',
  });
  assert.deepEqual(notice[0].targets, ['paint1']);
  assert.equal(notice[0].title, 'المرحلة التالية');
  assert.match(notice[0].message, /انتهت مرحلة نجارة وبانتظار الاعتمادات، ومرحلتك التالية دهانات/);
  assert.match(notice[0].message, /2026\/12\/11–2026\/12\/15/);
  assert.equal(notice[0].relatedId, 92);

  const ready = logic.notifyNextStage({
    executionOrderId: 92, planId: 7, finishedStageName: 'نجارة',
    nextStage, workerUsername: 'paint1', ready: true,
  });
  assert.equal(ready[0].title, 'مرحلتك جاهزة للبدء');

  const unassigned = logic.notifyNextStage({
    executionOrderId: 92, planId: 7, finishedStageName: 'نجارة',
    nextStage, workerUsername: null,
  });
  assert.deepEqual(unassigned[0].targets, ['ProductionManager']);
  assert.match(unassigned[0].message, /بلا مسؤول مُسند/);
});

test('ترحيل اللاحقة غير البادئة بنفس الفرق: الجارية والمنتهية والسابقة وبلا مواعيد ثابتة', () => {
  const stages = [
    stage({ stageId: 1, stageName: 'نجارة', sortOrder: 1, status: 'Started', plannedStart: '2026-12-01', plannedEnd: '2026-12-10' }),
    stage({ stageId: 2, stageName: 'دهانات', sortOrder: 2, status: 'Pending', actualStart: null, plannedStart: '2026-12-11', plannedEnd: '2026-12-15', durationDays: 5 }),
    stage({ stageId: 3, stageName: 'تنجيد', sortOrder: 3, status: 'Started', plannedStart: '2026-12-11', plannedEnd: '2026-12-13' }),
    stage({ stageId: 4, stageName: 'تغليف', sortOrder: 4, status: 'Done', plannedStart: '2026-12-16', plannedEnd: '2026-12-17' }),
    stage({ stageId: 5, stageName: 'جوده-بروفا', sortOrder: 5, status: 'Pending', actualStart: null, plannedStart: null, plannedEnd: null }),
    stage({ stageId: 6, stageName: 'تسليم', sortOrder: 6, status: 'Pending', actualStart: null, plannedStart: '2026-12-18', plannedEnd: '2026-12-18', durationDays: 1 }),
  ];
  const shifted = logic.shiftSubsequentStages(stages, 1, 3);
  assert.deepEqual(shifted.map((x) => x.stageId), [2, 6]);
  assert.equal(logic.isoDate(shifted[0].plannedStart), '2026-12-14');
  assert.equal(logic.isoDate(shifted[0].plannedEnd), '2026-12-18');
  assert.equal(logic.isoDate(shifted[0].oldPlannedStart), '2026-12-11');
  assert.equal(shifted[0].durationDays, 5);
  // فرق سالب يقدّم المواعيد، وصفر لا يحرّك شيئًا.
  assert.equal(
    logic.isoDate(logic.shiftSubsequentStages(stages, 1, -2)[0].plannedStart),
    '2026-12-09',
  );
  assert.deepEqual(logic.shiftSubsequentStages(stages, 1, 0), []);
});

test('فرق التغيير بفرق النهاية، وتسلسل المرتبطة لا يمسّ من بدأت', () => {
  assert.equal(
    logic.dateDeltaDays('2026-12-01', '2026-12-10', '2026-12-01', '2026-12-13'),
    3,
  );
  assert.equal(
    logic.dateDeltaDays('2026-12-01', null, '2026-12-03', '2026-12-12'),
    2,
  );
  const stages = [
    stage({ stageId: 1, stageName: 'نجارة', plannedStart: '2026-12-01', plannedEnd: '2026-12-13', durationDays: 13 }),
    stage({ stageId: 2, stageName: 'دهانات', status: 'Started', plannedStart: '2026-12-11', plannedEnd: '2026-12-15', durationDays: 5 }),
    stage({ stageId: 3, stageName: 'تنجيد', status: 'Pending', actualStart: null, plannedStart: '2026-12-11', plannedEnd: '2026-12-13', durationDays: 3 }),
  ];
  const modes = new Map([
    [2, { mode: 'After', refStageId: 1 }],
    [3, { mode: 'After', refStageId: 1 }],
  ]);
  const changed = logic.cascadeDependents(stages, modes);
  assert.deepEqual(changed.map((x) => x.stageId), [3]);
  assert.equal(logic.isoDate(changed[0].plannedStart), '2026-12-14');
});

test('إشعار تغيّر مواعيد مرحلة لمسؤولها قبل وبعد وبمن غيّر', () => {
  const notice = logic.notifyStageDatesChanged({
    executionOrderId: 92, stageName: 'دهانات',
    oldStart: '2026-12-11', oldEnd: '2026-12-15',
    newStart: '2026-12-14', newEnd: '2026-12-18',
    causeStageName: 'نجارة', actorName: 'مدير الإنتاج',
    workerUsername: 'paint1',
  });
  assert.deepEqual(notice[0].targets, ['paint1']);
  assert.match(notice[0].message, /أصبحت 2026\/12\/14–2026\/12\/18 بدل 2026\/12\/11–2026\/12\/15/);
  assert.match(notice[0].message, /ترحيلًا مختارًا صراحة \(مراحل محددة\) مع تغيير موعد مرحلة نجارة بواسطة مدير الإنتاج/);
  assert.deepEqual(logic.notifyStageDatesChanged({
    executionOrderId: 92, stageName: 'دهانات', workerUsername: null,
  }), []);
});

test('تحذير اعتماد التنفيذ: بقاء اعتماد المسند وحده بعد النهاية المخططة', () => {
  const ready = stage({
    qualityStatus: 'Approved',
    productionApprovedAt: '2026-12-06',
    factoryApprovedAt: '2026-12-06',
    plannedEnd: '2026-12-05',
  });
  const ctx = {
    isMaintenance: false,
    planStatus: 'Saved',
    isExecutionSeat: true,
  };
  assert.equal(
    logic.executionApprovalWarningState(ready, ctx, '2026-12-06').eligible,
    true,
  );
  for (const [name, s, c, now] of [
    ['قبل مرور النهاية', ready, ctx, '2026-12-05'],
    ['غير المسند', ready, { ...ctx, isExecutionSeat: false }, '2026-12-06'],
    ['خطة غير محفوظة', ready, { ...ctx, planStatus: 'Draft' }, '2026-12-06'],
    ['صيانة', ready, { ...ctx, isMaintenance: true }, '2026-12-06'],
    ['جودة ناقصة', { ...ready, qualityStatus: 'Pending' }, ctx, '2026-12-06'],
    ['إنتاج ناقص', { ...ready, productionApprovedAt: null }, ctx, '2026-12-06'],
    ['مصنع ناقص', { ...ready, factoryApprovedAt: null }, ctx, '2026-12-06'],
    ['اعتمد التنفيذ', { ...ready, executionApprovedAt: '2026-12-06' }, ctx, '2026-12-06'],
    ['غير منتهية', { ...ready, status: 'Started' }, ctx, '2026-12-06'],
  ]) {
    assert.equal(
      logic.executionApprovalWarningState(s, c, now).eligible,
      false,
      name,
    );
  }
});


test('تصحيح بيومى: لا ترحيل صامتًا والاختيارات الثلاثة صريحة', () => {
  const stages = [
    stage({ stageId: 1, stageName: 'نجارة', sortOrder: 1, status: 'Started', plannedStart: '2026-12-01', plannedEnd: '2026-12-10' }),
    stage({ stageId: 2, stageName: 'دهانات', sortOrder: 2, status: 'Pending', actualStart: null, plannedStart: '2026-12-11', plannedEnd: '2026-12-15' }),
    stage({ stageId: 3, stageName: 'تنجيد', sortOrder: 3, status: 'Started', plannedStart: '2026-12-11', plannedEnd: '2026-12-13' }),
    stage({ stageId: 4, stageName: 'تغليف', sortOrder: 4, status: 'Pending', actualStart: null, plannedStart: '2026-12-16', plannedEnd: '2026-12-17' }),
  ];
  assert.equal(logic.parseShiftChoice({}).ok, false);
  assert.equal(logic.parseShiftChoice({ shiftMode: 'auto' }).ok, false);
  assert.equal(logic.parseShiftChoice({ shiftMode: 'selected' }).ok, false);
  assert.equal(logic.parseShiftChoice({ shiftMode: 'none', selectedStageIds: [2] }).ok, false);

  const none = logic.resolveShiftChoice(stages, 1, 3, logic.parseShiftChoice({ shiftMode: 'none' }));
  assert.deepEqual(none.shifted, []);
  assert.deepEqual(none.eligible.map((x) => x.stageId), [2, 4]);

  const all = logic.resolveShiftChoice(stages, 1, 3, logic.parseShiftChoice({ shiftMode: 'all' }));
  assert.deepEqual(all.shifted.map((x) => x.stageId), [2, 4]);

  const selected = logic.resolveShiftChoice(
    stages, 1, 3,
    logic.parseShiftChoice({ shiftMode: 'selected', selectedStageIds: [4] }),
  );
  assert.deepEqual(selected.shifted.map((x) => x.stageId), [4]);
  assert.equal(logic.isoDate(selected.shifted[0].plannedStart), '2026-12-19');

  const invalid = logic.resolveShiftChoice(
    stages, 1, 3,
    logic.parseShiftChoice({ shiftMode: 'selected', selectedStageIds: [3] }),
  );
  assert.equal(invalid.ok, false);
});

test('إشعار المرحلة المتأثرة لمسؤولها ومسؤول جودتها مع السبب', () => {
  const notice = logic.notifyStageDatesChanged({
    executionOrderId: 92, stageName: 'دهانات',
    oldStart: '2026-12-11', oldEnd: '2026-12-15',
    newStart: '2026-12-14', newEnd: '2026-12-18',
    causeStageName: 'نجارة', actorName: 'مدير الإنتاج',
    workerUsername: 'paint1', qualityUsername: 'quality1',
    reason: 'تأخر الخامة', shiftMode: 'selected',
  });
  assert.deepEqual(notice[0].targets, ['paint1', 'quality1']);
  assert.match(notice[0].message, /سبب التغيير: تأخر الخامة/);
});

// سياسة الصور: 5 ميغابايت بعد الضغط وأطول ضلع 2560.
test('الصورة: حد 5 ميغابايت بعد الضغط وأطول ضلع 2560 برسائل عربية', () => {
  const png = (w, h, extra = 0) => {
    const b = Buffer.alloc(33 + extra);
    b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    b.writeUInt32BE(13, 8); b.write('IHDR', 12, 'ascii');
    b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
    return b;
  };
  assert.equal(logic.imageFileError(
    { buffer: png(2560, 100), originalname: 'a.png', mimetype: 'image/png' },
    'الصورة'), null);
  assert.match(logic.imageFileError(
    { buffer: png(2561, 100), originalname: 'a.png', mimetype: 'image/png' },
    'الصورة'), /2560/);
  const over = png(100, 100, 5 * 1024 * 1024);
  assert.match(logic.imageFileError(
    { buffer: over, originalname: 'a.png', mimetype: 'image/png' },
    'الصورة'), /5 ميغابايت/);
  assert.match(logic.imageFileError(
    { buffer: Buffer.from('not an image'), originalname: 'a.gif', mimetype: 'image/gif' },
    'الصورة'), /JPG أو PNG أو WEBP/);
});
