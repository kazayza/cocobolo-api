// اختبارات نقية لوحدة Module C — بلا قاعدة بيانات ولا خادم.
const test = require('node:test');
const assert = require('node:assert/strict');
const logic = require('./job-order.logic');
const policy = require('../../shared/authorization.policy');

const auth = (role, employeeId = null, claims = []) => ({
  role, employeeId, username: 'user', claims: new Set(claims),
});
const state = (phase, extra = {}) => ({
  roundNo: 1, phase, factoryCloseKind: null, productionCloseKind: null, ...extra,
});

// ─── بوابات السياسة ──────────────────────────────────────────
test('اعتماد أمر التنفيذ للمبيعات بمستوياتها والأدمن فقط', () => {
  for (const role of ['Admin', 'Sales', 'SalesManager', 'AccountManager', 'GeneralManager']) {
    assert.equal(policy.jobOrder.canApproveExecution(auth(role)), true, role);
  }
  for (const role of ['FactoryManager', 'ProductionManager', 'factory',
    'DesignEngineer', 'ExecutionEngineer', 'Account', 'ProductionOfficer']) {
    assert.equal(policy.jobOrder.canApproveExecution(auth(role)), false, role);
  }
});

test('ورقة الجوب أوردر بالأدوار أو الادعاء، لا للمبيعات وحدها', () => {
  assert.equal(policy.jobOrder.canViewSheetByRole(auth('Sales')), false);
  assert.equal(policy.jobOrder.canViewSheetByRole(
    auth('Sales', 1, ['frm_JobOrderSheet:View'])), true);
  assert.equal(policy.jobOrder.canViewSheetByRole(auth('ProductionOfficer')), true);
  // طاقم المصنع ضمن بوابة الورقة (بند بيومى 3)
  assert.equal(policy.jobOrder.canViewSheetByRole(auth('factory')), true);
});

test('اختيار منتجات الورقة ببوابة الورقة نفسها مضافًا البائع المحصور', () => {
  for (const role of ['Admin', 'AccountManager', 'ProductionManager',
    'FactoryManager', 'factory', 'ProductionOfficer',
    'DesignEngineer', 'ExecutionEngineer', 'Sales']) {
    assert.equal(policy.jobOrder.canSelectSheetProducts(auth(role)), true, role);
  }
  assert.equal(policy.jobOrder.canSelectSheetProducts(
    auth('Account', 1, ['frm_JobOrderSheet:View'])), true);
  for (const role of ['SalesManager', 'Account', 'GeneralManager',
    'CustomerService', 'HrManager', 'B2B']) {
    assert.equal(policy.jobOrder.canSelectSheetProducts(auth(role)), false, role);
    assert.equal(logic.sheetSelectionScope(auth(role)), null, role);
  }
});

test('نطاق اختيار الورقة: الكل لأصحاب البوابة، والبائع لعملائه فقط', () => {
  for (const role of ['Admin', 'AccountManager', 'factory',
    'ProductionManager', 'DesignEngineer', 'ExecutionEngineer']) {
    assert.equal(logic.sheetSelectionScope(auth(role)), 'all', role);
  }
  assert.equal(logic.sheetSelectionScope(
    auth('Sales', 7, ['frm_JobOrderSheet:View'])), 'all');
  const sales = { ...auth('Sales', 7), username: 'ahmed.sales' };
  assert.equal(logic.sheetSelectionScope(sales), 'ownSales');
  // بند فاتورته بموظفها أو بمنشئها
  assert.equal(logic.canSelectSheetLine(sales,
    { invoiceId: 1, empId: 7, createdBy: 'other' }), true);
  assert.equal(logic.canSelectSheetLine(sales,
    { invoiceId: 1, empId: 9, createdBy: 'Ahmed.Sales' }), true);
  // منتج عميل غيره ومنتج الكتالوج بلا عميل ممنوعان
  assert.equal(logic.canSelectSheetLine(sales,
    { invoiceId: 2, empId: 9, createdBy: 'other' }), false);
  assert.equal(logic.canSelectSheetLine(sales,
    { invoiceId: null, empId: null, createdBy: null }), false);
  // صاحب البوابة يختار الكتالوج وبنود أي عميل
  assert.equal(logic.canSelectSheetLine(auth('factory'),
    { invoiceId: null }), true);
  assert.equal(logic.canSelectSheetLine(auth('AccountManager'),
    { invoiceId: 2, empId: 9, createdBy: 'other' }), true);
});

test('كود المنتج في بحث الورقة هو رقمه نفسه وتُقبل صيغة P- القديمة', () => {
  assert.equal(logic.sheetSearchCode('123'), 123);
  assert.equal(logic.sheetSearchCode('P-123'), 123);
  assert.equal(logic.sheetSearchCode('كنبة'), null);
  assert.equal(logic.sheetSearchCode('0100'), 100);
});

test('اختيارات ورقة المنتجات: كتالوج وبنود فواتير، والتكرار الحرفي يُدمج', () => {
  const parsed = logic.parseSheetSelections([
    { productId: 5 },
    { productId: 5 },
    { productId: 5, detailId: 9 },
    { productId: 5, detailId: 10 },
    { productId: '7', detailId: '11' },
  ]);
  assert.deepEqual(parsed.selections, [
    { productId: 5, detailId: null },
    { productId: 5, detailId: 9 },
    { productId: 5, detailId: 10 },
    { productId: 7, detailId: 11 },
  ]);
  assert.ok(logic.parseSheetSelections([]).error);
  assert.ok(logic.parseSheetSelections([{ productId: 0 }]).error);
  assert.ok(logic.parseSheetSelections(
    Array.from({ length: 51 }, (_, i) => ({ productId: i + 1 }))).error);
});

test('ترويسة ورقة الاختيار لا تنسب المنتجات لعميل واحد عند التعدد', () => {
  const single = logic.sheetSelectionHeader([
    { partyId: 1, invoiceId: 10 }, { partyId: 1, invoiceId: 10 },
    { partyId: null, invoiceId: null },
  ]);
  assert.equal(single.singleParty.partyId, 1);
  assert.equal(single.singleInvoice.invoiceId, 10);
  assert.equal(single.multipleParties, false);
  const multi = logic.sheetSelectionHeader([
    { partyId: 1, invoiceId: 10 }, { partyId: 2, invoiceId: 11 },
  ]);
  assert.equal(multi.singleParty, null);
  assert.equal(multi.multipleParties, true);
  assert.equal(multi.multipleInvoices, true);
});

test('إرسال العينتين وقرارهما لمدير الإنتاج والأدمن', () => {
  assert.equal(policy.jobOrder.canPlanSample(auth('ProductionManager')), true);
  assert.equal(policy.jobOrder.canPlanSample(auth('FactoryManager')), false);
  assert.equal(policy.jobOrder.canDeliverSampleByRole(auth('factory')), true);
});

// ─── ممثل المراجعة وأفعالها ──────────────────────────────────
test('مهندس التنفيذ المعيّن ينهي، وغيره لا عند وجود معيّن', () => {
  const seats = { designEmployeeId: 10, executionEmployeeId: 20 };
  assert.equal(logic.reviewActor(auth('ExecutionEngineer', 20), seats).canFinish, true);
  assert.equal(logic.reviewActor(auth('ExecutionEngineer', 21), seats).canFinish, false);
  const open = { designEmployeeId: null, executionEmployeeId: null };
  assert.equal(logic.reviewActor(auth('ExecutionEngineer', 21), open).canFinish, true);
});

test('المتابعة للمبيعات والتصميم، والإغلاق لكل مدير في مقعده', () => {
  const seats = { designEmployeeId: 10, executionEmployeeId: 20 };
  assert.equal(logic.reviewActor(auth('DesignEngineer', 10), seats).canFollowUp, true);
  assert.equal(logic.reviewActor(auth('DesignEngineer', 11), seats).canFollowUp, false);
  assert.equal(logic.reviewActor(auth('AccountManager'), seats).canFollowUp, true);
  const factory = logic.reviewActor(auth('FactoryManager'), seats);
  assert.equal(factory.canCloseFactory, true);
  assert.equal(factory.canCloseProduction, false);
  assert.equal(factory.canComment, true);
});

test('أفعال المراجعة مقيدة بالمرحلة والإغلاق', () => {
  const actor = logic.reviewActor(auth('Admin'), {});
  const reviewing = logic.reviewActions(actor, state('Reviewing'), false);
  assert.equal(reviewing.canFinish, true);
  assert.equal(reviewing.canCloseFactory, false);
  const waiting = logic.reviewActions(actor, state('WaitingManagers',
    { factoryCloseKind: 'Preliminary' }), false);
  assert.equal(waiting.canCloseFactory, false);
  assert.equal(waiting.canCloseProduction, true);
  const closed = logic.reviewActions(actor, state('FollowUp'), true);
  // بعد الإغلاق لا أفعال إلا إعادة المراجعة لمن يسمح الخادم
  // (الأدمن ومديرا المصنع والإنتاج).
  assert.equal(closed.canReopenClosed, true);
  assert.equal(Object.entries(closed)
    .filter(([k]) => k !== 'canReopenClosed')
    .every(([, v]) => v === false), true);
  assert.equal(logic.phaseText('FollowUp', true), 'معتمد ومنتهى');
});

test('تحقق الإدخال بنصوص بلازور وتطبيع النص', () => {
  const actor = logic.reviewActor(auth('Admin'), {});
  const empty = logic.validateReviewEntry({
    kind: 'Note', body: '  ', actor, state: state('Reviewing'), closed: false,
  });
  assert.equal(empty.ok, false);
  assert.equal(empty.message, 'اكتب النص.');
  const prelim = logic.validateReviewEntry({
    kind: 'Preliminary', body: '', seat: 'Factory', actor,
    state: state('WaitingManagers'), closed: false,
  });
  assert.equal(prelim.ok, true);
  assert.equal(prelim.text, 'اعتماد مبدئي.');
  const closedVerdict = logic.validateReviewEntry({
    kind: 'Note', body: 'ملاحظة', actor, state: state('Reviewing'), closed: true,
  });
  assert.equal(closedVerdict.message, 'أمر التنفيذ معتمد ومنتهى. المراجعة مغلقة.');
  const wrongSeat = logic.validateReviewEntry({
    kind: 'Change', body: 'عدّل', seat: 'Production',
    actor: logic.reviewActor(auth('FactoryManager'), {}),
    state: state('WaitingManagers'), closed: false,
  });
  assert.equal(wrongSeat.status, 403);
});

// ─── الإشعارات: طلب التعديل يغلب وبلا مبالغ ──────────────────
test('إشعار المتابعة يعرض طلب التعديل لا الاعتماد المبدئي', () => {
  const notice = logic.followUpNotice({
    partyId: 1, invoiceId: 2, partyName: 'عميل', invoiceNumber: 'INV-1',
    changeBodies: ['غيّر المقاس'], recipients: ['sales1'],
  });
  assert.match(notice.message, /طُلب تعديل/);
  assert.match(notice.message, /غيّر المقاس/);
  const clean = logic.followUpNotice({
    partyId: 1, invoiceId: 2, partyName: 'عميل', invoiceNumber: 'INV-1',
    changeBodies: [], recipients: ['sales1'],
  });
  assert.match(clean.message, /الاعتماد المبدئي اكتمل/);
});

test('لا مبالغ في أي إشعار', () => {
  const notices = [
    ...logic.notifyManagers({
      partyId: 1, invoiceId: 2, partyName: 'ع', invoiceNumber: 'INV-1', recipients: ['a'],
    }),
    ...logic.clientApprovedNotice({
      partyId: 1, invoiceId: 2, partyName: 'ع', recipients: ['a'],
    }),
    ...logic.approvedNotices({
      partyId: 1, invoiceId: 2, executionOrderId: 3, partyName: 'ع',
      invoiceNumber: 'INV-1', dueDateText: '2027/01/01', sampleRequired: true,
      managerRecipients: ['a'], executionRecipients: ['b'], inviteRecipients: ['c'],
    }),
    logic.sampleReminderNotice({
      label: 'INV-1', customer: 'ع', noteText: 'قشرة', invoiceId: 2, orderId: 3,
    }),
  ];
  for (const notice of notices) {
    assert.doesNotMatch(notice.message, /جنيه|EGP|سعر|تكلفة \d/);
  }
});

// ─── أمر التنفيذ: التسليم والدفعات والانتهاء ─────────────────
test('التسليم = الاعتماد + أطول مدة', () => {
  const { days, due } = logic.approvalDueDate(
    new Date(Date.UTC(2026, 11, 22)),
    [{ periodDays: 10 }, { periodDays: 30 }, { periodDays: null }]);
  assert.equal(days, 30);
  assert.equal(logic.isoDate(due), '2027-01-21');
});

test('الدفعة المسلّمة لا تتحرك وغيرها تُزاح بالفرق', () => {
  const shift = logic.shiftCustomBatches({
    details: [
      { detailId: 1, quantity: 2, deliveryDate: '2027-01-10', deliveryDateIsCustom: true },
      { detailId: 2, quantity: 1, deliveryDate: '2027-01-12', deliveryDateIsCustom: true },
      { detailId: 3, quantity: 1, deliveryDate: null, deliveryDateIsCustom: false },
    ],
    deliveredByDetail: { 1: 2, 2: 0 },
    oldDue: '2027-01-15',
    newDue: '2027-01-20',
  });
  assert.equal(shift.moved, 1);
  assert.equal(shift.kept, 1);
  assert.deepEqual(shift.shifts, [{ detailId: 2, before: '2027-01-12', after: '2027-01-17' }]);
  assert.match(shift.note, /بقيت 1 دفعة مسلّمة/);
});

test('سجل تسليم غير متاح: لا إزاحة مع تنبيه', () => {
  const shift = logic.shiftCustomBatches({
    details: [{ detailId: 1, quantity: 1, deliveryDate: '2027-01-10', deliveryDateIsCustom: true }],
    deliveredByDetail: null, oldDue: '2027-01-15', newDue: '2027-01-20',
  });
  assert.equal(shift.shifts.length, 0);
  assert.match(shift.note, /غير متاح/);
});

test('علامة التسليم: منتهٍ وجزئي', () => {
  const done = logic.deliveryMark({
    invoicedQty: 3, acceptedQty: 2, settledQty: 1,
    events: [{ deliveryDate: '2026-12-20', completedInvoice: false }],
  });
  assert.equal(done.finished, true);
  assert.equal(done.finishedOn, '2026-12-20');
  const partial = logic.deliveryMark({
    invoicedQty: 3, acceptedQty: 1, settledQty: 0,
    events: [{ deliveryDate: '2026-12-20', completedInvoice: false }],
  });
  assert.equal(partial.finished, false);
  assert.equal(partial.started, true);
  assert.equal(logic.inSlice({ approved: true, finished: false, partial: true }, 'partial'), true);
  assert.equal(logic.inSlice({ approved: false, finished: false, partial: false }, 'waiting'), true);
});

// ─── العينة الواحدة وساعتها ──────────────────────────────────
test('حالة العينة ودفعة القشرة والدهان', () => {
  assert.equal(logic.sampleStateText({ required: false }), 'غير مطلوبة');
  assert.equal(logic.sampleStateText({ required: true }), 'مطلوبة');
  assert.equal(logic.sampleStateText({ required: true, deliveredAt: 'x' }), 'تم التسليم');
  assert.equal(logic.sampleBatchStatusText(null), 'لم تُرسل العينات.');
  assert.equal(logic.sampleBatchLocked({ status: 'Pending' }), true);
  assert.equal(logic.sampleBatchLocked({ status: 'Rejected' }), false);
  const batch = { status: 'Pending', sentAt: '2026-12-01', dueAt: '2026-12-06' };
  assert.equal(logic.sampleBatchExpired(batch, new Date(Date.UTC(2026, 11, 6))), false);
  assert.equal(logic.sampleBatchExpired(batch, new Date(Date.UTC(2026, 11, 7))), true);
});

test('ساعة العينة: تذكير ٤٨ ساعة وجزاءان بحارسهما', () => {
  const due = new Date(Date.UTC(2026, 11, 27, 8));
  const row = { dueAt: due.toISOString(), deliveredAt: null };
  assert.deepEqual(
    logic.sampleClockActions(row, new Date(due.getTime() - 49 * 3600000)), []);
  assert.deepEqual(
    logic.sampleClockActions(row, new Date(due.getTime() - 47 * 3600000)), ['remind']);
  assert.deepEqual(
    logic.sampleClockActions(row, due), ['remind', 'penalizeOwner']);
  assert.deepEqual(
    logic.sampleClockActions(row, new Date(due.getTime() + 86400000)),
    ['remind', 'penalizeOwner', 'penalizeManagers']);
  assert.deepEqual(logic.sampleClockActions(
    { ...row, reminderAt: 'x', ownerPenaltyAt: 'x', managerPenaltyAt: 'x' },
    new Date(due.getTime() + 2 * 86400000)), []);
  assert.deepEqual(logic.sampleClockActions(
    { ...row, deliveredAt: 'x' }, new Date(due.getTime() + 2 * 86400000)), []);
});

// ─── الورقة: نص الاعتماد وحقائق القطعة ───────────────────────
test('نص الاعتماد حرفيًا من الويب', () => {
  assert.equal(logic.APPROVAL_TEXT_1,
    'تم الاطلاع و الموافقة علي امر التشغيل ورقيا او pdf و لا يحق للعميل اجراء أي تعديل بعد الموافق علي ال job order');
  assert.equal(logic.APPROVAL_TEXT_2,
    'ينطبق على job order  الشروط و الاحكام المرفقة في التعاقد');
});

test('حقائق القطعة: مقاس مرتب ومتغيرات واستبعادات', () => {
  const questions = [
    { questionId: 1, questionNameAr: 'العرض', dataType: 'Number', unitName: 'سم', options: [] },
    { questionId: 2, questionNameAr: 'الطول', dataType: 'Number', unitName: 'سم', options: [] },
    { questionId: 3, questionNameAr: 'القشرة', dataType: 'Text', options: [] },
    { questionId: 4, questionNameAr: 'المفصلات', dataType: 'Text', options: [] },
    { questionId: 5, questionNameAr: 'الدهان', dataType: 'Text', options: [] },
  ];
  const answers = [
    { questionId: 1, numberValue: 60 },
    { questionId: 2, numberValue: 120 },
    { questionId: 3, textValue: 'أرو' },
    { questionId: 4, textValue: 'بدون مفصلات' },
    { questionId: 5, textValue: 'لا يوجد' },
  ];
  const facts = logic.pieceFacts(questions, answers);
  assert.equal(facts.size, '120 × 60 سم');
  assert.equal(facts.variables, 'القشرة: أرو');
  assert.equal(facts.exclusions, 'بدون مفصلات');
  assert.equal(logic.componentsText(1), 'مكون واحد');
  assert.equal(logic.alternativeStatusText('Approved'), 'معتمد');
});

test('تحليل الاستفسار والعنوان', () => {
  const parsed = logic.parseInquiry('[على: الباب] [جهة: التصميم] ما المقاس؟');
  assert.equal(parsed.target, 'الباب');
  assert.equal(parsed.side, 'التصميم');
  assert.equal(parsed.text, 'ما المقاس؟');
  assert.equal(logic.composeAddress('شارع ٩', 'المعادي', 'القاهرة'),
    'شارع ٩ - المعادي - القاهرة');
});

test('صور العينة: نوع وحجم ومحتوى', () => {
  const png = {
    originalname: 'a.png',
    buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]),
  };
  assert.equal(logic.sampleFileError(png, 'صورة العينة'), null);
  assert.equal(logic.contentMatchesType(png.buffer, '.png'), true);
  assert.match(logic.sampleFileError(
    { originalname: 'a.gif', buffer: Buffer.alloc(10) }, 'صورة العينة'), /JPG/);
  assert.match(logic.sampleFileError(null, 'صورة القشرة'), /أرفق/);
});

// ─── تعيين/تغيير مهندس التنفيذ (بند بيومى 2) ─────────────────
test('قبل اعتماد العميل: التصميم المسند والتنفيذ الحالي والأدمن ومدير المصنع', () => {
  const seats = { designEmployeeId: 10, executionEmployeeId: 20 };
  const design = auth('DesignEngineer', 10);
  assert.equal(logic.canAssignExecution(
    { auth: design, seats, clientApproved: false }), true);
  assert.equal(logic.assignExecutionVerdict({
    auth: design, seats, clientApproved: false, employeeId: 21, reason: 'ضغط شغل',
  }).ok, true);
  // مهندس التنفيذ الحالي يحوّل لغيره قبل الاعتماد
  assert.equal(logic.assignExecutionVerdict({
    auth: auth('ExecutionEngineer', 20), seats, clientApproved: false,
    employeeId: 21, reason: 'تحويل لضغط شغل',
  }).ok, true);
  // مهندسا تصميم/تنفيذ آخران ليسا صاحبي المقعدين
  for (const actor of [auth('DesignEngineer', 11), auth('ExecutionEngineer', 21)]) {
    assert.equal(logic.assignExecutionVerdict({
      auth: actor, seats, clientApproved: false, employeeId: 22, reason: 'سبب',
    }).status, 403, actor.role);
  }
  // الأدمن ومدير المصنع يعيّنان ويغيّران دائمًا ولو قبل الاعتماد
  for (const role of ['FactoryManager', 'Admin']) {
    assert.equal(logic.canAssignExecution(
      { auth: auth(role), seats, clientApproved: false }), true, role);
    assert.equal(logic.assignExecutionVerdict({
      auth: auth(role), seats, clientApproved: false,
      employeeId: 21, reason: 'إعادة توزيع',
    }).ok, true, role);
    // والتعيين الأول قبل الاعتماد عند خلو المقعد أيضًا
    assert.equal(logic.canAssignExecution({
      auth: auth(role),
      seats: { designEmployeeId: 10, executionEmployeeId: null },
      clientApproved: false,
    }), true, role);
  }
  assert.equal(logic.canAssignExecution(
    { auth: auth('Sales'), seats, clientApproved: false }), false);
  assert.equal(logic.canAssignExecution(
    { auth: auth('ProductionManager'), seats, clientApproved: false }), false);
});

test('بعد اعتماد العميل مهندس التنفيذ الحالي لا يحوّل بنفسه', () => {
  const seats = { designEmployeeId: 10, executionEmployeeId: 20 };
  const verdict = logic.assignExecutionVerdict({
    auth: auth('ExecutionEngineer', 20), seats, clientApproved: true,
    employeeId: 21, reason: 'تحويل',
  });
  assert.equal(verdict.status, 403);
  assert.match(verdict.message, /مدير المصنع أو الأدمن/);
});

test('بعد اعتماد العميل التغيير لمدير المصنع أو الأدمن فقط', () => {
  const seats = { designEmployeeId: 10, executionEmployeeId: 20 };
  assert.equal(logic.assignExecutionVerdict({
    auth: auth('DesignEngineer', 10), seats, clientApproved: true,
    employeeId: 21, reason: 'سبب',
  }).status, 403);
  for (const role of ['FactoryManager', 'Admin']) {
    const verdict = logic.assignExecutionVerdict({
      auth: auth(role), seats, clientApproved: true,
      employeeId: 21, reason: 'إعادة توزيع',
    });
    assert.equal(verdict.ok, true, role);
    assert.equal(verdict.isChange, true, role);
  }
  assert.equal(policy.jobOrder.canChangeExecutionAfterClientApproval(
    auth('FactoryManager')), true);
  assert.equal(policy.jobOrder.canChangeExecutionAfterClientApproval(
    auth('ProductionManager')), false);
});

test('التعيين الأول بعد اعتماد العميل يبقى ممكنًا عند خلو المقعد', () => {
  const seats = { designEmployeeId: 10, executionEmployeeId: null };
  for (const actor of [auth('DesignEngineer', 10), auth('FactoryManager'), auth('Admin')]) {
    const verdict = logic.assignExecutionVerdict({
      auth: actor, seats, clientApproved: true, employeeId: 20, reason: 'تعيين أول',
    });
    assert.equal(verdict.ok, true, actor.role);
    assert.equal(verdict.isChange, false, actor.role);
  }
  assert.equal(logic.assignExecutionVerdict({
    auth: auth('Sales'), seats, clientApproved: true, employeeId: 20, reason: 'سبب',
  }).status, 403);
});

test('سبب التعيين إلزامي واختيار المعيّن نفسه ليس تغييرًا', () => {
  const seats = { designEmployeeId: 10, executionEmployeeId: 20 };
  const design = auth('DesignEngineer', 10);
  assert.equal(logic.assignExecutionVerdict({
    auth: design, seats, clientApproved: false, employeeId: 21, reason: '  ',
  }).ok, false);
  assert.equal(logic.assignExecutionVerdict({
    auth: design, seats, clientApproved: false, employeeId: 20, reason: 'سبب',
  }).ok, false);
  assert.equal(logic.assignExecutionVerdict({
    auth: design, seats: { designEmployeeId: 10, executionEmployeeId: null },
    clientApproved: false, employeeId: null, reason: 'سبب',
  }).ok, false);
});

test('إشعار التعيين باسم العميل والفاتورة والسبب وبلا مبلغ', () => {
  const [notice] = logic.executionAssignNotice({
    partyId: 1, invoiceId: 2, partyName: 'عميل الاختبار', invoiceNumber: 'INV-9',
    oldName: 'مهندس قديم', newName: 'مهندس جديد', reason: 'ضغط تسليمات',
    isChange: true, recipients: ['a'],
  });
  assert.match(notice.message, /عميل الاختبار/);
  assert.match(notice.message, /INV-9/);
  assert.match(notice.message, /مهندس قديم/);
  assert.match(notice.message, /مهندس جديد/);
  assert.match(notice.message, /ضغط تسليمات/);
  assert.doesNotMatch(notice.message, /جنيه|EGP/);
  assert.equal(notice.formName, 'sales/invoices/2/execution');
});

// ─── معرض صور Job Order (بند بيومى 5) ────────────────────────
const gallery = require('./job-order.gallery');

test('معرض الصور: الأنواع المعنونة فقط، بلا مرجع إضافي ولا رئيسية', () => {
  assert.equal(gallery.validateGalleryKind({ kind: 'ThreeD' }).kind, 'ThreeD');
  assert.equal(gallery.validateGalleryKind({ kind: 'sample' }).kind, 'Sample');
  assert.equal(gallery.validateGalleryKind({ kind: 'Final' }).kind, 'Final');
  assert.ok(gallery.validateGalleryKind({ kind: 'Drawing' }).error);
  assert.ok(gallery.validateGalleryKind({ kind: 'Manufacturing' }).error);
  assert.equal(
    gallery.validateGalleryKind({ kind: 'Drawing', componentId: 9 }).kind,
    'Drawing');
  assert.equal(
    gallery.validateGalleryKind({ kind: 'Manufacturing', componentId: 9 }).kind,
    'Manufacturing');
  assert.ok(gallery.validateGalleryKind({ kind: 'ThreeD', componentId: 9 }).error);
  assert.ok(gallery.validateGalleryKind({ kind: 'Sample', componentId: 9 }).error);
  for (const kind of ['Reference', 'Main', 'Gallery', 'Primary', '']) {
    assert.ok(gallery.validateGalleryKind({ kind }).error, kind);
    assert.ok(
      gallery.validateGalleryKind({ kind, componentId: 9 }).error, kind);
  }
});

test('معرض الصور: عدّ الناقص لكل منتج ومكوّن من النموذج الثابت', () => {
  const summary = gallery.missingSummary([
    {
      productId: 1, productName: 'كنبة', hasThreeD: false,
      components: [
        { componentId: 11, componentName: 'ذراع', hasDrawing: true, hasManufacturing: false },
        { componentId: 12, componentName: 'قاعدة', hasDrawing: false, hasManufacturing: false },
      ],
    },
    {
      productId: 2, productName: 'كرسي', hasThreeD: true,
      components: [
        { componentId: 21, componentName: 'ظهر', hasDrawing: true, hasManufacturing: true },
      ],
    },
    { productId: 3, productName: 'طاولة', hasThreeD: true, components: [] },
  ]);
  assert.equal(summary.requiredCount, 1 + 4 + 1 + 2 + 1);
  assert.equal(summary.missingCount, 1 + 1 + 2);
  assert.deepEqual(summary.products[0].missingLabels, ['صورة 3D']);
  assert.deepEqual(
    summary.products[0].components[0].missingLabels, ['تصميم تصنيع']);
  assert.deepEqual(
    summary.products[0].components[1].missingLabels,
    ['رسم 2D', 'تصميم تصنيع']);
  assert.equal(summary.products[0].missingCount, 4);
  assert.equal(summary.products[1].missingCount, 0);
  assert.equal(summary.products[2].missingCount, 0);
  assert.equal(
    gallery.missingDescription(summary),
    'كنبة: صورة 3D؛ كنبة — ذراع: تصميم تصنيع؛ '
    + 'كنبة — قاعدة: رسم 2D، تصميم تصنيع');
});

test('معرض الصور: مكتمل فقط باعتماد المطلوب، والاختياري لا ينقص', () => {
  const complete = gallery.missingSummary([{
    productId: 1, productName: 'كنبة', hasThreeD: true,
    components: [{
      componentId: 11, componentName: 'ذراع',
      hasDrawing: true, hasManufacturing: true,
    }],
  }]);
  assert.equal(complete.missingCount, 0);
  assert.equal(gallery.missingDescription(complete), '');
  assert.equal(gallery.isRequiredKind({ kind: 'ThreeD' }), true);
  assert.equal(gallery.isRequiredKind({ kind: 'Sample' }), false);
  assert.equal(gallery.isRequiredKind({ kind: 'Final' }), false);
  assert.equal(
    gallery.isRequiredKind({ kind: 'Drawing', componentId: 11 }), true);
  assert.equal(
    gallery.isRequiredKind({ kind: 'Final', componentId: 11 }), false);
});

test('معرض الصور: التحرير للمهندس صاحب المقعد أو بالدور عند فراغه', () => {
  const seats = { designEmployeeId: 10, executionEmployeeId: 20 };
  assert.equal(gallery.canEditGallery({ isAdmin: true, seats }), true);
  assert.equal(gallery.canEditGallery({ employeeId: 10, seats }), true);
  assert.equal(gallery.canEditGallery({ employeeId: 20, seats }), true);
  // مقعد مسند لغيره: الدور وحده لا يفتح التحرير.
  assert.equal(gallery.canEditGallery({
    employeeId: 30, seats, isDesignRole: true, isExecutionRole: true,
  }), false);
  assert.equal(gallery.canEditGallery({ employeeId: 30, seats }), false);
  // مقعد فارغ: مهندس بالدور يحرر، وغير المهندس لا.
  assert.equal(gallery.canEditGallery({
    employeeId: 30, seats: {}, isDesignRole: true,
  }), true);
  assert.equal(gallery.canEditGallery({
    employeeId: 30, seats: { designEmployeeId: 10 }, isExecutionRole: true,
  }), true);
  assert.equal(gallery.canEditGallery({ employeeId: 30, seats: {} }), false);
});

test('معرض الصور: بوابات السياسة عرضًا وتحريرًا بالأدوار', () => {
  assert.equal(policy.jobOrder.canViewGallery(auth('DesignEngineer')), true);
  assert.equal(policy.jobOrder.canViewGallery(auth('ExecutionEngineer')), true);
  assert.equal(policy.jobOrder.canViewGallery(auth('Sales')), true);
  assert.equal(policy.jobOrder.canEditGalleryByRole(auth('Admin')), true);
  assert.equal(
    policy.jobOrder.canEditGalleryByRole(auth('DesignEngineer')), true);
  assert.equal(
    policy.jobOrder.canEditGalleryByRole(auth('ExecutionEngineer')), true);
  for (const role of ['Sales', 'SalesManager', 'AccountManager', 'factory',
    'ProductionManager', 'FactoryManager', 'Account']) {
    assert.equal(policy.jobOrder.canEditGalleryByRole(auth(role)), false, role);
  }
});

test('مركز المراجعة: أربع تبويبات هي المراحل الحقيقية وإغلاقها', () => {
  assert.deepEqual(logic.REVIEW_TABS.map((tab) => tab.key),
    ['Reviewing', 'WaitingManagers', 'FollowUp', 'Closed']);
  assert.deepEqual(logic.REVIEW_TABS.map((tab) => tab.label), [
    'مراجعة مهندس التنفيذ', 'إغلاق المديرين',
    'متابعة العميل', 'معتمد ومنتهى',
  ]);
  assert.equal(logic.reviewTabOf('Reviewing', false), 'Reviewing');
  assert.equal(logic.reviewTabOf('WaitingManagers', false), 'WaitingManagers');
  assert.equal(logic.reviewTabOf('FollowUp', false), 'FollowUp');
  // الإغلاق يغلب المرحلة المخزنة، والمجهول يعود لمراجعة التنفيذ
  // كما في phaseText الحالية، بلا حالة مخترعة.
  assert.equal(logic.reviewTabOf('FollowUp', true), 'Closed');
  assert.equal(logic.reviewTabOf('Reviewing', true), 'Closed');
  assert.equal(logic.reviewTabOf(null, false), 'Reviewing');
  assert.equal(logic.reviewTabOf('SomethingElse', false), 'Reviewing');
});

test('طلب رأي: أدمن/مصنع/مديرا المصنع والإنتاج فقط، والمستقبلون مقيدون', () => {
  for (const role of ['Admin', 'factory', 'FactoryManager', 'ProductionManager']) {
    assert.equal(policy.jobOrder.canRequestOpinion(auth(role)), true, role);
  }
  for (const role of ['Sales', 'SalesManager', 'AccountManager', 'Account',
    'DesignEngineer', 'ExecutionEngineer', 'GeneralManager']) {
    assert.equal(policy.jobOrder.canRequestOpinion(auth(role)), false, role);
  }
  const eligible = ['exec1', 'fmgr', 'pmgr'];
  assert.equal(logic.opinionVerdict({
    text: 'رأيكم؟', usernames: ['exec1', 'pmgr'], eligible,
  }).ok, true);
  assert.equal(logic.opinionVerdict({
    text: 'رأيكم؟', usernames: ['sales1'], eligible,
  }).ok, false);
  assert.equal(logic.opinionVerdict({
    text: '', usernames: ['exec1'], eligible,
  }).ok, false);
  assert.equal(logic.opinionVerdict({
    text: 'رأيكم؟', usernames: [], eligible,
  }).ok, false);
  const notice = logic.opinionNotice({
    partyId: 7, invoiceId: 9, partyName: 'عميل', invoiceNumber: '100',
    text: 'رأيكم؟', recipients: ['exec1'],
  })[0];
  assert.match(notice.message, /عميل/);
  assert.deepEqual(notice.recipients, ['exec1']);
});

test('تحويل مهندس التصميم: صاحب المقعد أو الأدمن وبسبب إلزامي', () => {
  const seats = { designEmployeeId: 10, executionEmployeeId: 20 };
  assert.equal(logic.transferDesignVerdict({
    auth: auth('DesignEngineer', 10), seats, employeeId: 11, reason: 'إجازة',
  }).ok, true);
  assert.equal(logic.transferDesignVerdict({
    auth: auth('Admin', 1), seats, employeeId: 11, reason: 'إجازة',
  }).ok, true);
  assert.equal(logic.transferDesignVerdict({
    auth: auth('DesignEngineer', 11), seats, employeeId: 12, reason: 'x',
  }).ok, false);
  assert.equal(logic.transferDesignVerdict({
    auth: auth('Sales', 5), seats, employeeId: 11, reason: 'x',
  }).ok, false);
  assert.equal(logic.transferDesignVerdict({
    auth: auth('Admin', 1), seats, employeeId: 11, reason: '',
  }).ok, false);
  assert.equal(logic.transferDesignVerdict({
    auth: auth('DesignEngineer', 11), seats: {}, employeeId: 11, reason: 'x',
  }).ok, true);
});

test('إعادة المراجعة بعد الإغلاق تفتح جولة، وموافقة العميل بعدها تغلق', () => {
  assert.equal(logic.reviewClosed({
    approvedOrder: true, entries: [], roundNo: 1,
  }), true);
  assert.equal(logic.reviewClosed({
    approvedOrder: true,
    entries: [{ roundNo: 2, kind: 'Reopen', reviewId: 5 }],
    roundNo: 2,
  }), false);
  assert.equal(logic.reviewClosed({
    approvedOrder: true,
    entries: [
      { roundNo: 2, kind: 'Reopen', reviewId: 5 },
      { roundNo: 2, kind: 'ClientApproved', reviewId: 9 },
    ],
    roundNo: 2,
  }), true);
  for (const role of ['Admin', 'FactoryManager', 'ProductionManager']) {
    assert.equal(policy.jobOrder.canReopenClosedReview(auth(role)), true, role);
  }
  for (const role of ['Sales', 'factory', 'ExecutionEngineer']) {
    assert.equal(policy.jobOrder.canReopenClosedReview(auth(role)), false, role);
  }
  const actor = logic.reviewActor(auth('FactoryManager'), {});
  const actions = logic.reviewActions(actor, state('FollowUp'), true);
  assert.equal(actions.canReopenClosed, true);
  assert.equal(actions.canFinish, false);
});

test('دورك والمطلوب الآن والمسؤول بحسب المرحلة', () => {
  const exec = logic.reviewActor(
    auth('ExecutionEngineer', 20),
    { designEmployeeId: 10, executionEmployeeId: 20 });
  const r1 = logic.reviewResponsibility({
    actor: exec, state: state('Reviewing'), closed: false,
    people: { executionName: 'مهندس التنفيذ أ' },
  });
  assert.equal(r1.yourTurn, true);
  assert.match(r1.requiredNow, /اكتمال الصور المطلوبة/);
  assert.equal(r1.responsible, 'مهندس التنفيذ أ');
  const fmgr = logic.reviewActor(auth('FactoryManager'), {});
  const r2 = logic.reviewResponsibility({
    actor: fmgr,
    state: state('WaitingManagers', { productionCloseKind: 'Preliminary' }),
    closed: false, people: {},
  });
  assert.equal(r2.yourTurn, true);
  assert.equal(r2.responsible, 'مدير المصنع');
  const r3 = logic.reviewResponsibility({
    actor: fmgr, state: state('FollowUp'), closed: true, people: {},
  });
  assert.equal(r3.yourTurn, false);
});

test('خانة الصورة: لا ينطبق وإعفاء المدير بسبب، والإعفاء للمديرين', () => {
  assert.equal(gallery.validateSlotState({
    state: 'NotApplicable', reason: 'بلا مكوّن', canExempt: false,
  }).state, 'NotApplicable');
  assert.ok(gallery.validateSlotState({
    state: 'NotApplicable', reason: '', canExempt: true,
  }).error);
  assert.equal(gallery.validateSlotState({
    state: 'ManagerExempt', reason: 'x', canExempt: false,
  }).status, 403);
  assert.equal(gallery.validateSlotState({
    state: 'ManagerExempt', reason: 'x', canExempt: true,
  }).state, 'ManagerExempt');
  const summary = gallery.missingSummary([{
    productId: 1, productName: 'كنبة', hasThreeD: false, threeDExempt: true,
    components: [{
      componentId: 2, componentName: 'ذراع',
      hasDrawing: false, drawingExempt: true,
      hasManufacturing: false, manufacturingExempt: false,
    }],
  }]);
  assert.equal(summary.missingCount, 1);
  assert.equal(gallery.canAddGallery({ isFactoryManager: true, seats: {} }), true);
  assert.equal(gallery.canAddGallery({ isProductionManager: true, seats: {} }), true);
  assert.equal(gallery.canAddGallery({ seats: {} }), false);
});

test('بند 5: لا إنشاء جداول معرض وقت الطلب ورسائل عامة', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const queries = fs.readFileSync(
    path.join(__dirname, 'job-order.queries.js'), 'utf8');
  assert.doesNotMatch(queries, /CREATE TABLE dbo\.JobOrderGallery/);
  assert.doesNotMatch(queries, /CREATE UNIQUE INDEX UX_JobOrderGallery/);
  assert.doesNotMatch(queries, /ensureGallery(Table|SlotTable)/);
  assert.match(queries, /requireGalleryTable/);
  assert.match(queries, /requireGallerySlotTable/);
  assert.match(queries, /معرض صور الجوب أوردر غير مفعّل بعد/);
  assert.match(queries, /حالات خانات صور الجوب أوردر غير مفعّلة بعد/);
  // رسالة التفعيل للمستخدم بلا اسم جدول أو سكربت
  for (const line of queries.split('\n')) {
    if (line.includes('غير مفعّل') && !line.trim().startsWith('//')) {
      assert.doesNotMatch(line, /JobOrderGallery|\.sql|سكربت/);
    }
  }
  const controller = fs.readFileSync(
    path.join(__dirname, 'job-order.controller.js'), 'utf8');
  const reviewCenter = controller.slice(
    controller.indexOf('async function getReviewCenter'),
    controller.indexOf('async function getSheet'));
  assert.doesNotMatch(reviewCenter, /\.sql|سكربت/);
  assert.match(reviewCenter, /مركز مراجعة أوامر التشغيل غير مفعّل بعد/);
});

test('بند 6: لا رسالة سكربت/جدول للمستخدم في متحكم الجوب أوردر', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const controller = fs.readFileSync(
    path.join(__dirname, 'job-order.controller.js'), 'utf8');
  // لا أمر تشغيل سكربت ولا اسم ملف .sql في أي رسالة معروضة
  assert.doesNotMatch(controller, /شغّل سكربت/);
  assert.doesNotMatch(controller, /\.sql/);
  assert.doesNotMatch(controller, /Database\//);
  // الرسائل العامة البديلة موجودة لكل موضع قديم
  for (const message of [
    'تعيين مهندسي الجوب أوردر غير مفعّل بعد',
    'صورة العينة غير مفعّلة بعد',
    'مراجعة الجوب أوردر غير مفعّلة بعد',
    'مراجعة كل فاتورة على حدة غير مفعّلة بعد',
    'تسجيل تسليم العينة غير مفعّل بعد',
    'صور عينتي القشرة والدهان غير مفعّلة بعد',
    'تعذر حفظ الاعتماد. تواصل مع الإدارة ثم أعد المحاولة.',
  ]) {
    assert.ok(controller.includes(message), message);
  }
  // رسائل قاعدة البيانات الخام لا تصل للمستخدم: كل رد خطأ
  // يمر بـ publicMessage، والباقي الوحيد err.message في سجل
  // الخادم (console.error) وداخل المساعد نفسه.
  assert.match(controller, /function publicMessage\(err, fallback\)/);
  assert.doesNotMatch(controller, /fail\(res, err\.statusCode \|\| 500,\s*\n?\s*err\.message/);
  for (const line of controller.split('\n')) {
    if (line.includes('err.message')
      && !line.includes('console.error')
      && !line.includes('err.statusCode && err.message')
      && !line.includes('return err.message')) {
      assert.fail(`تسريب رسالة خام: ${line.trim()}`);
    }
  }
});

test('بند 6: حركات الصور في رد المراجعة من مصدر المعرض الحالي', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const controller = fs.readFileSync(
    path.join(__dirname, 'job-order.controller.js'), 'utf8');
  const getReview = controller.slice(
    controller.indexOf('async function getReview(req, res)'),
    controller.indexOf('async function addReviewEntry'));
  // نفس قارئ حركات المعرض القائم وحدّه المعلن، بلا مصدر جديد
  assert.match(getReview, /q\.galleryMovements\(pool, invoiceId\)/);
  assert.match(getReview, /photoMovementsLimit: 50/);
  assert.match(getReview, /entriesLimit: 20/);
  // بوابة دخول المراجعة كما هي قبل أي بيانات
  assert.match(getReview, /canViewReview\(auth, pool\)/);
});
