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
  const pngBuffer = Buffer.alloc(33);
  pngBuffer.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  pngBuffer.writeUInt32BE(13, 8); pngBuffer.write('IHDR', 12, 'ascii');
  pngBuffer.writeUInt32BE(100, 16); pngBuffer.writeUInt32BE(100, 20);
  const png = { originalname: 'a.png', buffer: pngBuffer };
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

test('مصدر صور الويب: الأنواع الخمسة، Main/Reference قراءة فقط ولا عينة', () => {
  assert.equal(gallery.validateGalleryKind({ kind: 'Model3D' }).kind, 'Model3D');
  assert.equal(gallery.validateGalleryKind({ kind: 'Gallery' }).kind, 'Gallery');
  // توافق الفرونت القديم: ThreeD تُكتب Model3D وFinal المنتج Gallery
  assert.equal(gallery.validateGalleryKind({ kind: 'ThreeD' }).kind, 'Model3D');
  assert.equal(gallery.validateGalleryKind({ kind: 'Final' }).kind, 'Gallery');
  assert.ok(gallery.validateGalleryKind({ kind: 'Sample' }).error);
  assert.ok(gallery.validateGalleryKind({ kind: 'Main' }).error);
  assert.ok(gallery.validateGalleryKind({ kind: 'Reference' }).error);
  assert.equal(gallery.normalizeKind('Main', { read: true }), 'Model3D');
  assert.equal(gallery.normalizeKind('Reference', { read: true }), 'Gallery');
  assert.ok(gallery.validateGalleryKind({ kind: 'Drawing' }).error);
  assert.equal(gallery.validateGalleryKind({
    kind: 'Drawing', hasComponents: false,
  }).kind, 'Drawing');
  assert.equal(gallery.validateGalleryKind({
    kind: 'Final', hasComponents: false,
  }).kind, 'Final');
  assert.equal(gallery.validateGalleryKind({
    kind: 'Drawing', componentId: 9,
  }).kind, 'Drawing');
  assert.equal(gallery.validateGalleryKind({
    kind: 'Final', componentId: 9,
  }).kind, 'Final');
  assert.ok(gallery.validateGalleryKind({
    kind: 'Model3D', componentId: 9,
  }).error);
  assert.ok(gallery.validateGalleryKind({
    kind: 'Gallery', componentId: 9,
  }).error);
});

test('مصدر صور الويب: Ready تكفي والناقص غياب أو حالة غير مكتملة', () => {
  const summary = gallery.missingSummary([
    {
      detailId: 101, productId: 1, productName: 'كنبة',
      slots: [{ kind: 'Main', status: 'Ready' }],
      components: [
        {
          componentId: 11, componentName: 'ذراع',
          slots: [
            { kind: 'Drawing', status: 'Approved' },
            { kind: 'Manufacturing', status: 'Superseded' },
          ],
        },
        {
          componentId: 12, componentName: 'قاعدة',
          slots: [{ kind: 'Drawing', status: 'NotApplicable' }],
        },
      ],
    },
    {
      detailId: 102, productId: 2, productName: 'كرسي',
      slots: [{ kind: 'Model3D', status: 'ExceptionApproved' }],
      components: [{
        componentId: 21, componentName: 'ظهر',
        slots: [
          { kind: 'Drawing', status: 'Ready' },
          { kind: 'Manufacturing', status: 'Ready' },
        ],
      }],
    },
    {
      detailId: 103, productId: 3, productName: 'طاولة',
      slots: [{ kind: 'Model3D', status: 'Ready' }],
      components: [],
    },
  ]);
  // كنبة 1+4 وكرسي 1+2 وطاولة بلا مكونات 3 مطلوبة على المنتج
  assert.equal(summary.requiredCount, 5 + 3 + 3);
  assert.equal(summary.missingCount, 1 + 1 + 2);
  assert.deepEqual(summary.products[0].missing, []);
  assert.deepEqual(
    summary.products[0].components[0].missingLabels, ['تصميم تصنيع']);
  assert.deepEqual(
    summary.products[0].components[1].missingLabels, ['تصميم تصنيع']);
  assert.deepEqual(summary.products[2].missingLabels,
    ['رسم 2D', 'تصميم تصنيع']);
  assert.equal(
    gallery.missingDescription(summary),
    'كنبة — ذراع: تصميم تصنيع؛ كنبة — قاعدة: تصميم تصنيع؛ '
    + 'طاولة: رسم 2D، تصميم تصنيع');
  assert.equal(gallery.isRequiredKind({ kind: 'Model3D' }), true);
  assert.equal(gallery.isRequiredKind({ kind: 'Gallery' }), false);
  assert.equal(gallery.isRequiredKind({
    kind: 'Drawing', hasComponents: false,
  }), true);
  assert.equal(gallery.isRequiredKind({
    kind: 'Final', componentId: 11,
  }), false);
  for (const status of ['Ready', 'Approved', 'NotApplicable',
    'ExceptionApproved']) {
    assert.equal(gallery.isCompleteStatus(status), true, status);
  }
  assert.equal(gallery.isCompleteStatus('Superseded'), false);
  assert.equal(gallery.isCompleteStatus(null), false);
});

test('مصدر صور الويب: المقاسات أول سطر في Note وتُقرأ منفصلة', () => {
  const composed = gallery.composeNote({
    dimensions: '120×80', note: 'قماش كتان',
  });
  assert.equal(composed, 'المقاسات: 120×80\nقماش كتان');
  assert.deepEqual(gallery.parseNote(composed),
    { dimensions: '120×80', note: 'قماش كتان' });
  assert.deepEqual(gallery.parseNote('ملاحظة فقط'),
    { dimensions: null, note: 'ملاحظة فقط' });
  assert.deepEqual(
    gallery.parseNote('المقاسات: 10\n[mobile-gallery:5:detail:9]'),
    { dimensions: '10', note: null });
});

test('مصدر صور الويب: بوابات العرض والتعديل بحسب الخانة والإسناد', () => {
  const seats = { designEmployeeId: 10, executionEmployeeId: 20 };
  // العرض: مديران/أدمن/صلاحية مهام المهندسين/المسند فقط
  assert.equal(gallery.canViewGallery({ isFactoryManager: true, seats }), true);
  assert.equal(gallery.canViewGallery({ isProductionManager: true, seats }), true);
  assert.equal(gallery.canViewGallery({ isAdmin: true, seats }), true);
  assert.equal(gallery.canViewGallery({
    hasEngineerTasksView: true, employeeId: 30, seats,
  }), true);
  assert.equal(gallery.canViewGallery({ employeeId: 10, seats }), true);
  assert.equal(gallery.canViewGallery({ employeeId: 20, seats }), true);
  assert.equal(gallery.canViewGallery({ employeeId: 30, seats }), false);
  assert.equal(gallery.canViewGallery({ employeeId: 30, seats: {} }), false);
  // Model3D على مهندس التصميم المسند وحده، وGallery على أي
  // من المسندين، والمديران/الأدمن فوقهما
  assert.equal(gallery.canEditSlot({ kind: 'Model3D', employeeId: 10, seats }), true);
  assert.equal(gallery.canEditSlot({ kind: 'Model3D', employeeId: 20, seats }), false);
  for (const kind of ['Gallery']) {
    assert.equal(gallery.canEditSlot({ kind, employeeId: 10, seats }), true);
    assert.equal(gallery.canEditSlot({ kind, employeeId: 20, seats }), true);
    assert.equal(gallery.canEditSlot({ kind, isFactoryManager: true, seats }), true);
    assert.equal(gallery.canEditSlot({ kind, employeeId: 30, seats }), false);
  }
  // صور المكوّن: مهندس التنفيذ المسند فقط مع المديرين/الأدمن
  for (const kind of ['Drawing', 'Manufacturing', 'Final']) {
    assert.equal(gallery.canEditSlot({ kind, employeeId: 20, seats }), true);
    assert.equal(gallery.canEditSlot({ kind, employeeId: 10, seats }), false);
    assert.equal(gallery.canEditSlot({ kind, isProductionManager: true, seats }), true);
    assert.equal(gallery.canEditSlot({ kind, employeeId: 30, seats: {} }), false);
  }
  // الاعتماد والإعفاء للمديرين/الأدمن لا المهندس
  assert.equal(gallery.canApproveGallery({ employeeId: 20, seats }), false);
  assert.equal(gallery.canApproveGallery({ isFactoryManager: true }), true);
  assert.equal(gallery.canExceptionGallery({ isAdmin: true }), true);
  assert.equal(gallery.canExceptionGallery({ employeeId: 10, seats }), false);
});

test('مصدر صور الويب: أعلام الخانة والتجميد يقفل كل كتابة', () => {
  const seats = { designEmployeeId: 10, executionEmployeeId: 20 };
  const ready = gallery.slotFlags({
    kind: 'Drawing', componentId: 11, status: 'Ready',
    isFactoryManager: true, seats,
  });
  assert.deepEqual(ready, {
    canEdit: true, canApprove: true,
    canNotApplicable: true, canException: true,
  });
  const engineer = gallery.slotFlags({
    kind: 'Drawing', componentId: 11, status: 'Ready',
    employeeId: 20, seats,
  });
  assert.equal(engineer.canEdit, true);
  assert.equal(engineer.canApprove, false);
  assert.equal(engineer.canNotApplicable, true);
  assert.equal(engineer.canException, false);
  const frozen = gallery.slotFlags({
    kind: 'Model3D', status: 'Ready', frozen: true,
    isAdmin: true, seats,
  });
  assert.deepEqual(frozen, {
    canEdit: false, canApprove: false,
    canNotApplicable: false, canException: false,
  });
  // Gallery الاختيارية لا «لا ينطبق» ولا إعفاء
  const optional = gallery.slotFlags({
    kind: 'Gallery', status: null, employeeId: 10, seats,
  });
  assert.equal(optional.canEdit, true);
  assert.equal(optional.canNotApplicable, false);
  assert.equal(optional.canException, false);
});

test('مصدر صور الويب: بوابات السياسة بالأدوار والصلاحية', () => {
  assert.equal(policy.jobOrder.canViewGallery(auth('FactoryManager')), true);
  assert.equal(policy.jobOrder.canViewGallery(auth('ProductionManager')), true);
  assert.equal(policy.jobOrder.canViewGallery(auth('Admin')), true);
  assert.equal(policy.jobOrder.canViewGallery(
    auth('Sales', 1, ['frm_EngineerTasks:View'])), true);
  for (const role of ['Sales', 'DesignEngineer', 'ExecutionEngineer',
    'factory', 'AccountManager']) {
    assert.equal(policy.jobOrder.canViewGallery(auth(role)), false, role);
  }
  assert.equal(policy.jobOrder.canApproveGallery(auth('FactoryManager')), true);
  assert.equal(policy.jobOrder.canApproveGallery(auth('DesignEngineer')), false);
  assert.equal(policy.jobOrder.canExemptGallerySlot(auth('ProductionManager')), true);
  assert.equal(policy.jobOrder.canExemptGallerySlot(auth('ExecutionEngineer')), false);
});

test('ترحيل الموبايل: تحويل الأنواع والعينة مستبعدة والتعارض Superseded', () => {
  const details = [
    { invoiceId: 1, detailId: 101, productId: 7, partyId: 3 },
    { invoiceId: 1, detailId: 102, productId: 7, partyId: 3 },
  ];
  const plan = gallery.planMigration({
    details,
    webRows: [{
      invoiceId: 1, detailId: 101, componentId: null,
      kind: 'Model3D', status: 'Ready', versionNo: 2,
      note: null, sourcePath: null,
    }],
    legacyImages: [
      {
        legacyId: 1, invoiceId: 1, productId: 7, componentId: null,
        kind: 'ThreeD', hasContent: true, contentType: 'image/jpeg',
        note: 'ملاحظة', dimensions: '10×20',
        createdBy: 'eng', createdAt: '2026-12-20T10:00:00Z',
        approvedBy: 'eng', approvedAt: '2026-12-20T11:00:00Z',
      },
      {
        legacyId: 2, invoiceId: 1, productId: 7, componentId: null,
        kind: 'Sample', hasContent: true,
        createdBy: 'eng', createdAt: '2026-12-20T10:00:00Z',
      },
      {
        legacyId: 3, invoiceId: 1, productId: 7, componentId: null,
        kind: 'Final', catalogImageId: 55,
        catalogPath: '/uploads/cat.jpg',
        createdBy: 'eng', createdAt: '2026-12-21T10:00:00Z',
      },
      {
        legacyId: 4, invoiceId: 1, productId: 99, componentId: null,
        kind: 'ThreeD', hasContent: true,
        createdBy: 'eng', createdAt: '2026-12-21T10:00:00Z',
      },
    ],
    legacySlotStates: [{
      legacyId: 8, invoiceId: 1, productId: 7, componentId: 11,
      kind: 'Drawing', state: 'ManagerExempt', reason: 'بلا رسم',
      createdBy: 'mgr', createdAt: '2026-12-22T10:00:00Z',
    }],
  });
  assert.deepEqual(plan.skippedSample, [2]);
  assert.deepEqual(plan.orphaned,
    [{ legacyId: 4, reason: 'no-detail' }]);
  // ThreeD تُنسخ لبندين: بند 101 تعارض مع ويب حي فـ Superseded،
  // وبند 102 حية Approved؛ Final المنتج Gallery حية للبندين؛
  // وإعفاء Drawing للبندين ExceptionApproved.
  const byMarker = new Map(plan.inserts.map((row) => [row.marker, row]));
  assert.equal(byMarker.get('[mobile-gallery:1:detail:101]').status,
    'Superseded');
  assert.equal(byMarker.get('[mobile-gallery:1:detail:101]').versionNo, 3);
  assert.equal(byMarker.get('[mobile-gallery:1:detail:102]').status,
    'Approved');
  assert.equal(byMarker.get('[mobile-gallery:1:detail:102]').kind,
    'Model3D');
  assert.equal(byMarker.get('[mobile-gallery:1:detail:102]').note,
    'المقاسات: 10×20\nملاحظة');
  assert.equal(byMarker.get('[mobile-gallery:3:detail:101]').kind,
    'Gallery');
  assert.equal(byMarker.get('[mobile-gallery:3:detail:101]').source,
    'CatalogProduct');
  assert.equal(byMarker.get('[mobile-gallery:3:detail:101]').sourceRefId,
    55);
  assert.equal(byMarker.get('[mobile-gallery:3:detail:101]').eventAction,
    'Adopt');
  assert.equal(byMarker.get('[mobile-slot:8:detail:101]').status,
    'ExceptionApproved');
  assert.equal(byMarker.get('[mobile-slot:8:detail:101]').source,
    'Exception');
  assert.equal(byMarker.get('[mobile-slot:8:detail:101]').eventAction,
    'Exception');
  // إعادة التشغيل بعلامات الترحيل موجودة: لا إدراج مكرر
  const again = gallery.planMigration({
    details,
    webRows: plan.inserts.map((row) => ({
      invoiceId: row.invoiceId, detailId: row.detailId,
      componentId: row.componentId, kind: row.kind,
      status: row.status, versionNo: row.versionNo,
      note: row.sourcePath ? row.note : null,
      sourcePath: row.sourcePath || row.marker,
    })),
    legacyImages: [{
      legacyId: 1, invoiceId: 1, productId: 7, componentId: null,
      kind: 'ThreeD', hasContent: true,
      createdBy: 'eng', createdAt: '2026-12-20T10:00:00Z',
    }],
    legacySlotStates: [{
      legacyId: 8, invoiceId: 1, productId: 7, componentId: 11,
      kind: 'Drawing', state: 'ManagerExempt', reason: 'بلا رسم',
      createdBy: 'mgr', createdAt: '2026-12-22T10:00:00Z',
    }],
  });
  assert.equal(again.inserts.length, 0);
});

test('ترحيل الموبايل: الأحدث حي بين صفوف الخانة وGallery متعددة', () => {
  const plan = gallery.planMigration({
    details: [{ invoiceId: 2, detailId: 201, productId: 7, partyId: 3 }],
    webRows: [],
    legacyImages: [
      {
        legacyId: 1, invoiceId: 2, productId: 7, componentId: 11,
        kind: 'Drawing', hasContent: true, createdBy: 'a',
        createdAt: '2026-12-20T10:00:00Z',
      },
      {
        legacyId: 2, invoiceId: 2, productId: 7, componentId: 11,
        kind: 'Drawing', hasContent: true, createdBy: 'b',
        createdAt: '2026-12-21T10:00:00Z',
      },
      {
        legacyId: 3, invoiceId: 2, productId: 7, componentId: null,
        kind: 'Final', hasContent: true, createdBy: 'a',
        createdAt: '2026-12-20T10:00:00Z',
      },
      {
        legacyId: 4, invoiceId: 2, productId: 7, componentId: null,
        kind: 'Final', hasContent: true, createdBy: 'a',
        createdAt: '2026-12-21T10:00:00Z',
      },
    ],
    legacySlotStates: [],
  });
  const drawing = plan.inserts.filter((row) => row.kind === 'Drawing');
  assert.deepEqual(drawing.map((row) => [row.legacyId, row.status,
    row.versionNo]), [[1, 'Superseded', 1], [2, 'Ready', 2]]);
  const galleryRows = plan.inserts.filter((row) => row.kind === 'Gallery');
  assert.deepEqual(galleryRows.map((row) => row.status),
    ['Ready', 'Ready']);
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
    state: 'ExceptionApproved', reason: 'x', canExempt: false,
  }).status, 403);
  assert.equal(gallery.validateSlotState({
    state: 'ExceptionApproved', reason: 'x', canExempt: true,
  }).state, 'ExceptionApproved');
  // اسم الموبايل القديم مدخل فقط ويُكتب ExceptionApproved
  assert.equal(gallery.validateSlotState({
    state: 'ManagerExempt', reason: 'x', canExempt: true,
  }).state, 'ExceptionApproved');
  const summary = gallery.missingSummary([{
    detailId: 1, productId: 1, productName: 'كنبة',
    slots: [{ kind: 'Model3D', status: 'NotApplicable' }],
    components: [{
      componentId: 2, componentName: 'ذراع',
      slots: [{ kind: 'Drawing', status: 'ExceptionApproved' }],
    }],
  }]);
  assert.equal(summary.missingCount, 1);
});

test('بند 5: مصدر الويب الواحد، لا إنشاء جداول وقت الطلب ورسائل عامة', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const queries = fs.readFileSync(
    path.join(__dirname, 'job-order.queries.js'), 'utf8');
  const controller = fs.readFileSync(
    path.join(__dirname, 'job-order.controller.js'), 'utf8');
  // لا إنشاء أي جدول وقت الطلب، وجدولا الموبايل لا يُحذفان
  assert.doesNotMatch(queries, /CREATE TABLE/);
  assert.doesNotMatch(queries, /DROP TABLE/);
  assert.doesNotMatch(queries,
    /DELETE FROM dbo\.JobOrderGallery(Images|SlotStates)/);
  // القراءة والكتابة على جدولي الويب، والقدامى للترحيل فقط
  assert.match(queries, /FROM dbo\.JobOrderImages/);
  assert.match(queries, /INSERT INTO dbo\.JobOrderImages/);
  assert.match(queries, /INSERT INTO dbo\.JobOrderImageEvents/);
  assert.match(queries, /ensureGalleryMigrated/);
  assert.match(queries, /planMigration/);
  assert.match(queries, /معرض صور الجوب أوردر غير مفعّل بعد/);
  for (const line of queries.split('\n')) {
    if (line.includes('غير مفعّل') && !line.trim().startsWith('//')) {
      assert.doesNotMatch(line, /JobOrderImages|\.sql|سكربت/);
    }
  }
  // المتحكم لا يقرأ جدولي الموبايل ولا يكتب Main/Reference
  assert.doesNotMatch(controller, /JobOrderGalleryImages/);
  assert.doesNotMatch(controller, /JobOrderGallerySlotStates/);
  assert.doesNotMatch(controller, /gallerySlotStates/);
  assert.match(controller, /galleryFrozen/);
  assert.match(controller, /canApproveGallery/);
  const reviewCenter = controller.slice(
    controller.indexOf('async function getReviewCenter'),
    controller.indexOf('async function getSheet'));
  assert.doesNotMatch(reviewCenter, /\.sql|سكربت/);
  assert.match(reviewCenter, /galleryRowsForInvoices/);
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

test('بند 6: حركات الصور في رد المراجعة من أحداث مصدر الويب', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const controller = fs.readFileSync(
    path.join(__dirname, 'job-order.controller.js'), 'utf8');
  const getReview = controller.slice(
    controller.indexOf('async function getReview(req, res)'),
    controller.indexOf('async function addReviewEntry'));
  // قارئ حركات أحداث الويب وحدّه المعلن كما هو
  assert.match(getReview, /q\.galleryMovements\(pool, invoiceId\)/);
  assert.match(getReview, /photoMovementsLimit: 50/);
  assert.match(getReview, /entriesLimit: 20/);
  // بوابة دخول المراجعة كما هي قبل أي بيانات
  assert.match(getReview, /canViewReview\(auth, pool\)/);
});


test('قص قيم المعرض لأطوال أعمدة الويب الحرفية قبل الحفظ', () => {
  const long = 'x'.repeat(2000);
  const row = gallery.clipImageRow({
    kind: long, status: long, source: long, sourcePath: long,
    fileName: long, mimeType: long, note: long,
    actor: long, uploadedBy: long, approvedBy: long,
  });
  assert.equal(row.kind.length, 20);
  assert.equal(row.status.length, 20);
  assert.equal(row.source.length, 30);
  assert.equal(row.sourcePath.length, 500);
  assert.equal(row.fileName.length, 260);
  assert.equal(row.mimeType.length, 100);
  assert.equal(row.note.length, 1000);
  assert.equal(row.actor.length, 100);
  assert.equal(row.uploadedBy.length, 100);
  assert.equal(row.approvedBy.length, 100);
  const event = gallery.clipImageEvent({
    kind: long, action: long, fromStatus: long, toStatus: long,
    note: long, actor: long,
  });
  assert.equal(event.kind.length, 20);
  assert.equal(event.action.length, 30);
  assert.equal(event.fromStatus.length, 20);
  assert.equal(event.toStatus.length, 20);
  assert.equal(event.note.length, 1000);
  assert.equal(event.actor.length, 100);
  assert.equal(gallery.clip(null, 20), null);
  assert.equal(gallery.clip('قصير', 20), 'قصير');
});

test('صور الجوب أوردر: WholeKinds وتبنّي صورة كاملة النوع', () => {
  assert.deepEqual(gallery.WHOLE_KINDS, ['Model3D', 'Gallery']);
  assert.equal(gallery.isWholeKind('Model3D'), true);
  assert.equal(gallery.isWholeKind('Main'), true);
  assert.equal(gallery.isWholeKind('Drawing'), false);
  // Whole للمنتج خانته Model3D، وللمكوّن صورته النهائية،
  // ولا تُكتب باسمها أبدًا في JobOrderImages.
  assert.equal(gallery.validateGalleryKind({ kind: 'Whole' }).kind,
    'Model3D');
  assert.equal(gallery.validateGalleryKind({
    kind: 'Whole', componentId: 9,
  }).kind, 'Final');
  assert.equal(gallery.normalizeKind('Whole', { read: true }), 'Model3D');
  assert.equal(gallery.catalogComponentKind('Whole'), 'Final');
  assert.equal(gallery.catalogComponentKind('Model3D'), 'Final');
  assert.equal(gallery.catalogComponentKind('Drawing'), 'Drawing');
  assert.equal(gallery.catalogComponentKind('مجهول'), 'Final');
});

test('صور الجوب أوردر: ترحيل لا يكسر اقتران النوع ولا يوقف الكل', () => {
  const plan = gallery.planMigration({
    details: [{ invoiceId: 1, detailId: 101, productId: 7, partyId: 3 }],
    webRows: [],
    legacyImages: [
      {
        // Model3D قديمة بمكوّن مرافق: تُرحَّل لخانة المنتج
        legacyId: 1, invoiceId: 1, productId: 7, componentId: 11,
        kind: 'ThreeD', hasContent: true,
        createdBy: 'eng', createdAt: '2026-12-20T10:00:00Z',
      },
      {
        // بلا محتوى وبلا مسار: تبقى موثقة ولا تمنع غيرها
        legacyId: 2, invoiceId: 1, productId: 7, componentId: null,
        kind: 'Gallery', hasContent: false,
        createdBy: 'eng', createdAt: '2026-12-20T10:00:00Z',
      },
      {
        legacyId: 3, invoiceId: 1, productId: 7, componentId: 11,
        kind: 'Drawing', catalogImageId: null,
        componentImageId: 44, componentPath: '/uploads/d.jpg',
        createdBy: 'eng', createdAt: '2026-12-20T10:00:00Z',
      },
    ],
    legacySlotStates: [{
      legacyId: 9, invoiceId: 1, productId: 7, componentId: 11,
      kind: 'Model3D', state: 'NotApplicable', reason: 'بلا 3D',
      createdBy: 'eng', createdAt: '2026-12-20T10:00:00Z',
    }],
  });
  const model = plan.inserts.find((row) => row.legacyId === 1);
  assert.equal(model.kind, 'Model3D');
  assert.equal(model.componentId, null);
  assert.deepEqual(plan.orphaned,
    [{ legacyId: 2, reason: 'no-image-data' }]);
  const drawing = plan.inserts.find((row) => row.legacyId === 3);
  assert.equal(drawing.componentId, 11);
  const slot = plan.inserts.find((row) => row.legacyId === 9);
  assert.equal(slot.componentId, null);
});

test('صور الجوب أوردر: قصّ لأطوال أعمدة الويب ورسائل عربية بلا خام', () => {
  const long = 'x'.repeat(2000);
  const row = gallery.clipImageRow({
    kind: 'Model3D', status: 'Ready', source: 'CatalogProduct',
    sourcePath: long, fileName: long, mimeType: long, note: long,
    actor: long, uploadedBy: long, approvedBy: long,
  });
  assert.equal(row.sourcePath.length, 500);
  assert.equal(row.fileName.length, 260);
  assert.equal(row.mimeType.length, 100);
  assert.equal(row.note.length, 1000);
  assert.equal(row.actor.length, 100);
  const event = gallery.clipImageEvent({
    kind: 'Model3D', action: 'Adopt', fromStatus: null,
    toStatus: 'Ready', note: long, actor: long,
  });
  assert.equal(event.note.length, 1000);
  assert.equal(event.actor.length, 100);
  // تعارض خانة/قيد/قصّ: عربي واضح بلا اسم جدول أو قيد أو SQL
  for (const number of [2601, 2627, 547, 8152, 2628, 1205, 208]) {
    const mapped = gallery.arabicDbError({
      number,
      message: 'Violation of UNIQUE KEY constraint JobOrderImages',
    });
    assert.ok(mapped, String(number));
    assert.doesNotMatch(mapped.message,
      /JobOrderImages|constraint|UNIQUE|SQL/i);
    assert.match(mapped.message, /[\u0600-\u06FF]/);
  }
  assert.equal(gallery.arabicDbError(new Error('boom')), null);
  assert.equal(gallery.arabicDbError({ number: 99999 }), null);
});

test('الصور الناقصة: Model3D على التصميم وDrawing وManufacturing على التنفيذ', () => {
  const summary = gallery.missingSummary([{
    detailId: 1, productId: 1, productName: 'منتج', slots: [],
    components: [{ componentId: 9, componentName: 'مكون', slots: [] }],
  }]);
  const r = gallery.missingResponsibility(summary);
  assert.equal(r.designMissingCount, 1);
  assert.equal(r.executionMissingCount, 2);
  assert.deepEqual(r.designKinds, ['Model3D']);
  assert.deepEqual(r.executionKinds.sort(), ['Drawing', 'Manufacturing']);
  const seats = { designEmployeeId: 10, executionEmployeeId: 20 };
  assert.equal(gallery.canEditSlot({ employeeId: 10, seats, kind: 'Model3D' }), true);
  assert.equal(gallery.canEditSlot({ employeeId: 10, seats, kind: 'Drawing' }), false);
  assert.equal(gallery.canEditSlot({ employeeId: 20, seats, kind: 'Manufacturing' }), true);
  assert.equal(gallery.canEditSlot({ employeeId: 20, seats, kind: 'Model3D' }), false);
  assert.equal(gallery.canEditSlot({ employeeId: 30, seats, kind: 'Drawing' }), false);
});
