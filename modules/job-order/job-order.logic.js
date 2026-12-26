// ============================================================
// Module C — منطق نقي: مراجعة الجوب أوردر وورقته وأمر التنفيذ
// والعينة الواحدة. مرآة بلازور عند 301b3e9:
//  • Services/JobOrderReviewService.cs (المراجعة لكل فاتورة)
//  • Components/Pages/Sales/ExecutionOrderPage.razor (الاعتماد)
//  • Services/ExecutionSampleService.cs + صفحة الخطة (العينة)
//  • Services/JobOrderSheetBuilder.cs + Components/Sheet
// لا أسعار ولا تكاليف في أي مخرج هنا إطلاقًا، ولا مبالغ في
// الإشعارات. النصوص العربية من بلازور حرفيًا حيث وُجدت.
// ============================================================

const policy = require('../../shared/authorization.policy');

// ─── ثوابت المراجعة (JobOrderReviewService) ──────────────────
const PHASE = {
  Reviewing: 'Reviewing',
  WaitingManagers: 'WaitingManagers',
  FollowUp: 'FollowUp',
};
const KIND = {
  Inquiry: 'Inquiry',
  Note: 'Note',
  Comment: 'Comment',
  Finish: 'Finish',
  Preliminary: 'Preliminary',
  Change: 'Change',
  ClientApproved: 'ClientApproved',
  ClientChange: 'ClientChange',
  Reopen: 'Reopen',
};
const SEAT = { Factory: 'Factory', Production: 'Production' };
const TARGET = { Design: 'Design', Sales: 'Sales' };

function phaseText(phase, closed) {
  if (closed) return 'معتمد ومنتهى';
  if (phase === PHASE.WaitingManagers) return 'بانتظار مدير المصنع ومدير الإنتاج';
  if (phase === PHASE.FollowUp) return 'بانتظار متابعة المبيعات والتصميم مع العميل';
  return 'بانتظار مراجعة مهندس التنفيذ';
}

// تبويبات مركز مراجعة أوامر التشغيل (بند بيومى 6): هي مراحل
// المراجعة الحقيقية الثلاث كما في PHASE، ورابعها الإغلاق
// «معتمد ومنتهى» — نفس خطوات شاشة مراجعة الجوب أوردر الحالية
// حرفيًا، بلا مرحلة أو حالة مخترعة. المغلق يغلب المرحلة
// المخزنة (اعتماد فعلي أو موافقة عميل في الجولة الحالية).
const REVIEW_TABS = [
  { key: PHASE.Reviewing, label: 'مراجعة مهندس التنفيذ' },
  { key: PHASE.WaitingManagers, label: 'إغلاق المديرين' },
  { key: PHASE.FollowUp, label: 'متابعة العميل' },
  { key: 'Closed', label: 'معتمد ومنتهى' },
];

function reviewTabOf(phase, closed) {
  if (closed) return 'Closed';
  return REVIEW_TABS.some((tab) => tab.key === phase)
    ? phase : PHASE.Reviewing;
}

function closeText(kind) {
  if (kind === KIND.Change) return 'طلب تعديل';
  if (kind === KIND.Preliminary) return 'اعتماد مبدئي';
  return 'لم يُغلق';
}

function kindText(kind, targetSeat) {
  switch (kind) {
    case KIND.Inquiry:
      return targetSeat === TARGET.Design
        ? 'استفسار لمهندس التصميم' : 'استفسار لموظف المبيعات';
    case KIND.Note: return 'ملاحظة';
    case KIND.Comment: return 'تعليق';
    case KIND.Finish: return 'إنهاء المراجعة';
    case KIND.Preliminary: return 'اعتماد مبدئي';
    case KIND.Change: return 'طلب تعديل';
    case KIND.ClientApproved: return 'وافق العميل';
    case KIND.ClientChange: return 'طلب العميل تعديلًا';
    case KIND.Reopen: return 'إعادة المراجعة لمهندس التنفيذ';
    default: return kind || '';
  }
}

// ActorAsync: المقعد المعيّن، وإن خلا المقعد فأصحاب الدور كلهم.
// الاعتماد الفعلي للمبيعات بمستوياتها (Sales/SalesManager/
// AccountManager/GeneralManager) والأدمن، ومتابعة العميل تفتح
// أيضًا لمهندس التصميم صاحب المقعد (أو الدور عند خلوّه).
function reviewActor(auth, seats = {}) {
  const roles = policy.roles;
  const admin = roles.admin(auth);
  const executionRole = roles.executionEngineer(auth);
  const designRole = roles.designEngineer(auth);
  const sales = roles.sales(auth) || roles.salesManager(auth);
  const approvalSales = sales || roles.accountManager(auth)
    || roles.generalManager(auth);
  const factoryManager = roles.factoryManager(auth);
  const productionManager = roles.productionManager(auth);
  const employeeId = auth?.employeeId == null ? null : Number(auth.employeeId);
  const executionEmployee = seats.executionEmployeeId ?? null;
  const designEmployee = seats.designEmployeeId ?? null;
  const isAssignedExecution = employeeId != null
    && executionEmployee != null && employeeId === Number(executionEmployee);
  const executionOpen = executionEmployee == null && executionRole;
  const canFinish = admin || isAssignedExecution || executionOpen;
  const isAssignedDesign = employeeId != null
    && designEmployee != null && employeeId === Number(designEmployee);
  const designOpen = designEmployee == null && designRole;
  return {
    canFollowUp: admin || approvalSales || isAssignedDesign || designOpen,
    canFinish,
    canNote: admin || canFinish || sales || designRole
      || isAssignedDesign || factoryManager || productionManager,
    canComment: admin || factoryManager || productionManager,
    canCloseFactory: admin || factoryManager,
    canCloseProduction: admin || productionManager,
    canReopenClosed: policy.jobOrder.canReopenClosedReview(auth),
    isAssignedExecution,
    isAssignedDesign,
  };
}

// أعلام العرض في GetAsync حرفيًا.
function reviewActions(actor, state, closed) {
  const open = !closed;
  return {
    canFinish: open && actor.canFinish && state.phase === PHASE.Reviewing,
    canReopen: open && actor.canFinish && state.phase === PHASE.FollowUp,
    canReopenClosed: closed && actor.canReopenClosed === true,
    canMarkCost: open
      && ((actor.canCloseFactory && state.phase === PHASE.WaitingManagers
        && !state.factoryCloseKind)
        || (actor.canCloseProduction && state.phase === PHASE.WaitingManagers
          && !state.productionCloseKind)),
    canInquire: open && actor.canFinish,
    canNote: open && actor.canNote,
    canComment: open && actor.canComment,
    canCloseFactory: open && actor.canCloseFactory
      && state.phase === PHASE.WaitingManagers && !state.factoryCloseKind,
    canCloseProduction: open && actor.canCloseProduction
      && state.phase === PHASE.WaitingManagers && !state.productionCloseKind,
    canClientApprove: open && actor.canFollowUp && state.phase === PHASE.FollowUp,
    canClientChange: open && actor.canFollowUp && state.phase === PHASE.FollowUp,
  };
}

// تحقق AddAsync قبل الكتابة، بنصوص بلازور. يرجع { ok } أو
// { ok:false, status, message }، والنص المطبّع كما يُحفظ.
function validateReviewEntry({ kind, body, target, seat, actor, state, closed }) {
  const fail = (message, status = 400) => ({ ok: false, status, message });
  let text = String(body ?? '').trim();
  if (kind !== KIND.Preliminary && kind !== KIND.ClientApproved && !text) {
    return fail('اكتب النص.');
  }
  if (text.length > 1000) text = text.slice(0, 1000);
  if (kind === KIND.Preliminary && !text) text = 'اعتماد مبدئي.';
  if (kind === KIND.ClientApproved && !text) text = 'وافق العميل على أمر التشغيل.';
  if (closed) return fail('أمر التنفيذ معتمد ومنتهى. المراجعة مغلقة.', 409);

  switch (kind) {
    case KIND.Inquiry:
      if (!actor.canFinish) return fail('الاستفسار من مراجعة مهندس التنفيذ.', 403);
      if (target !== TARGET.Design && target !== TARGET.Sales) {
        return fail('اختر مهندس التصميم أو موظف المبيعات.');
      }
      break;
    case KIND.Note:
      if (!actor.canNote) return fail('ليس لديك صلاحية إضافة ملاحظة.', 403);
      break;
    case KIND.Comment:
      if (!actor.canComment) return fail('التعليق لمدير المصنع أو مدير الإنتاج.', 403);
      break;
    case KIND.Finish:
      if (!actor.canFinish) return fail('إنهاء المراجعة لمهندس التنفيذ.', 403);
      if (state.phase !== PHASE.Reviewing) {
        return fail('المراجعة ليست في دور مهندس التنفيذ.', 409);
      }
      break;
    case KIND.Preliminary:
    case KIND.Change:
      if (seat !== SEAT.Factory && seat !== SEAT.Production) {
        return fail('اختر دور المدير.');
      }
      if (seat === SEAT.Factory && !actor.canCloseFactory) {
        return fail('اعتماد مدير المصنع له أو للأدمن.', 403);
      }
      if (seat === SEAT.Production && !actor.canCloseProduction) {
        return fail('اعتماد مدير الإنتاج له أو للأدمن.', 403);
      }
      if (state.phase !== PHASE.WaitingManagers) {
        return fail('دور المديرين يبدأ بعد إنهاء مراجعة مهندس التنفيذ.', 409);
      }
      if (seat === SEAT.Factory && state.factoryCloseKind) {
        return fail('مدير المصنع أغلق دوره في هذه الجولة.', 409);
      }
      if (seat === SEAT.Production && state.productionCloseKind) {
        return fail('مدير الإنتاج أغلق دوره في هذه الجولة.', 409);
      }
      if (kind === KIND.Change && !String(body ?? '').trim()) {
        return fail('اكتب طلب التعديل.');
      }
      break;
    case KIND.ClientApproved:
    case KIND.ClientChange:
      if (!actor.canFollowUp) return fail('متابعة العميل للمبيعات ومهندس التصميم.', 403);
      if (state.phase !== PHASE.FollowUp) {
        return fail('متابعة العميل تبدأ بعد إغلاق مدير المصنع ومدير الإنتاج.', 409);
      }
      if (kind === KIND.ClientChange && !String(body ?? '').trim()) {
        return fail('اكتب تعديل العميل المطلوب.');
      }
      break;
    default:
      return fail('نوع المراجعة غير معروف.');
  }
  return { ok: true, text };
}

// الإغلاق: اعتماد فعلي أو موافقة عميل في الجولة الحالية،
// وإعادة المراجعة بعد الإغلاق (حركة Reopen في الجولة الحالية
// بلا موافقة عميل بعدها) تفتح جولة جديدة لمهندس التنفيذ.
function reviewClosed({ approvedOrder, entries = [], roundNo }) {
  const round = (entries || []).filter(
    (e) => Number(e.roundNo) === Number(roundNo));
  const lastReopen = [...round].reverse()
    .find((e) => e.kind === KIND.Reopen);
  const clientApproved = round.some((e) => e.kind === KIND.ClientApproved
    && (!lastReopen || Number(e.reviewId) > Number(lastReopen.reviewId)));
  if (clientApproved) return true;
  if (lastReopen) return false;
  return Boolean(approvedOrder);
}

// «دورك» والمطلوب الآن والمسؤول من المرحلة وأعلام الفاعل.
function reviewResponsibility({ actor, state, closed, people = {} }) {
  const name = (v, fallback) => String(v || '').trim() || fallback;
  if (closed) {
    return {
      yourTurn: false,
      requiredNow: 'المراجعة معتمدة ومنتهية. لا إجراء مطلوبًا.',
      responsible: '—',
    };
  }
  if (state.phase === PHASE.WaitingManagers) {
    const waiting = [];
    if (!state.factoryCloseKind) waiting.push('مدير المصنع');
    if (!state.productionCloseKind) waiting.push('مدير الإنتاج');
    return {
      yourTurn: Boolean(
        (actor.canCloseFactory && !state.factoryCloseKind)
        || (actor.canCloseProduction && !state.productionCloseKind)),
      requiredNow: 'اعتماد مبدئي أو طلب تعديل من كل مدير، وطلب التعديل يغلب.',
      responsible: waiting.join(' و') || 'مديرا المصنع والإنتاج',
    };
  }
  if (state.phase === PHASE.FollowUp) {
    return {
      yourTurn: Boolean(actor.canFollowUp),
      requiredNow: 'متابعة العميل: تسجيل موافقته أو طلب تعديله.',
      responsible: `${name(people.salesName, 'موظف المبيعات')} و`
        + `${name(people.designName, 'مهندس التصميم')}`,
    };
  }
  return {
    yourTurn: Boolean(actor.canFinish),
    requiredNow: 'مراجعة مهندس التنفيذ وإنهاؤها بعد اكتمال الصور المطلوبة.',
    responsible: name(people.executionName, 'مهندس التنفيذ'),
  };
}

// طلب رأي: المستقبلون المسموحون مهندسو التنفيذ ومديرا المصنع
// والإنتاج فقط؛ أي اسم خارج القائمة المؤهلة يُرفض خادميًا.
function opinionVerdict({ text, usernames, eligible }) {
  const body = String(text ?? '').trim();
  if (!body) return { ok: false, status: 400, message: 'اكتب نص طلب الرأي.' };
  const wanted = [...new Set((usernames || [])
    .map((u) => String(u || '').trim()).filter(Boolean))];
  if (wanted.length === 0) {
    return { ok: false, status: 400, message: 'اختر من يُرسل إليهم طلب الرأي.' };
  }
  const allowed = new Map((eligible || [])
    .map((u) => [String(u).toLowerCase(), u]));
  const recipients = [];
  for (const username of wanted) {
    const hit = allowed.get(username.toLowerCase());
    if (!hit) {
      return {
        ok: false, status: 403,
        message: 'طلب الرأي يُرسل لمهندسي التنفيذ ومديري المصنع والإنتاج فقط.',
      };
    }
    recipients.push(hit);
  }
  return { ok: true, text: body.slice(0, 1000), recipients };
}

function opinionNotice({ partyId, invoiceId, partyName, invoiceNumber, text, recipients }) {
  const preview = text.length > 300 ? `${text.slice(0, 300)}…` : text;
  const invoicePart = invoiceNumber ? `، فاتورة ${invoiceNumber}` : '';
  return [{
    title: 'طلب رأي — جوب أوردر',
    message: truncate900(
      `جوب أوردر العميل ${partyName}${invoicePart}: طلب رأي. ${preview}`),
    formName: invoiceId
      ? reviewForm(partyId, invoiceId)
      : `customers/${partyId}/job-spec`,
    relatedTable: 'Parties',
    relatedId: null,
    recipients,
  }];
}

// تحويل مهندس التصميم: للأدمن أو صاحب مقعد التصميم الحالي،
// وإن خلا المقعد فمهندس تصميم بالدور أو الأدمن. سبب إلزامي.
function transferDesignVerdict({ auth, seats = {}, employeeId, reason }) {
  const fail = (message, status = 400) => ({ ok: false, status, message });
  const text = String(reason ?? '').trim();
  const current = seats.designEmployeeId ?? null;
  if (!(Number(employeeId) > 0)) return fail('اختر مهندس التصميم.');
  if (!text) return fail('اكتب سبب تحويل مهندس التصميم.');
  if (current != null && Number(employeeId) === Number(current)) {
    return fail('مهندس التصميم المختار هو صاحب المقعد أصلًا.');
  }
  const allowed = policy.roles.admin(auth) || isDesignSeat(auth, seats)
    || (current == null && policy.roles.designEngineer(auth));
  if (!allowed) {
    return fail('تحويل مهندس التصميم لصاحب مقعد التصميم أو الأدمن فقط.', 403);
  }
  return { ok: true, isChange: current != null, reason: text.slice(0, 1000) };
}

function transferDesignNotice({
  partyId, partyName, oldName, newName, reason, recipients,
}) {
  const from = oldName ? ` من ${oldName}` : '';
  return [{
    title: 'تحويل مهندس التصميم',
    message: truncate900(
      `جوب أوردر العميل ${partyName}: تم تحويل مهندس التصميم${from} `
      + `إلى ${newName}. السبب: ${reason}`),
    formName: `customers/${partyId}/job-spec`,
    relatedTable: 'Parties',
    relatedId: null,
    recipients,
  }];
}

// ─── إشعارات المراجعة والاعتماد (نصوص بلازور حرفيًا) ────────
// كل إشعار: { title, message, formName, relatedTable, relatedId,
// recipients: [أسماء مستخدمين] } — بلا أي مبلغ أبدًا.
function reviewForm(partyId, invoiceId) {
  return `customers/${partyId}/job-spec?invoice=${invoiceId}`;
}

function truncate900(message) {
  return message.length > 900 ? message.slice(0, 900) : message;
}

function notifyManagers({ partyId, invoiceId, partyName, invoiceNumber, recipients }) {
  return [{
    title: 'مراجعة جوب أوردر',
    message: `جوب أوردر العميل ${partyName}، فاتورة ${invoiceNumber}: أنهى مهندس التنفيذ المراجعة. سجّل اعتمادًا مبدئيًا أو طلب تعديل. الاعتماد المبدئي لا يعتمد أمر التنفيذ.`,
    formName: reviewForm(partyId, invoiceId),
    relatedTable: 'Parties',
    relatedId: null,
    recipients,
  }];
}

function notifyInquiry({ partyId, invoiceId, partyName, invoiceNumber, text, recipients }) {
  const preview = text.length > 180 ? `${text.slice(0, 180)}…` : text;
  return [{
    title: 'استفسار جوب أوردر',
    message: `جوب أوردر العميل ${partyName}، فاتورة ${invoiceNumber}: استفسار من مهندس التنفيذ. ${preview}`,
    formName: reviewForm(partyId, invoiceId),
    relatedTable: 'Parties',
    relatedId: null,
    recipients,
  }];
}

// TrySendFollowUpAsync: طلب التعديل يغلب — إن وُجد في الجولة
// ظهر نصه، وإلا اكتمل الاعتماد المبدئي من المديرين.
function followUpNotice({ partyId, invoiceId, partyName, invoiceNumber, changeBodies, recipients }) {
  const changeLines = (changeBodies || []).filter((t) => String(t || '').trim()).slice(0, 4);
  const message = changeLines.length > 0
    ? `جوب أوردر العميل ${partyName}، فاتورة ${invoiceNumber}: طُلب تعديل قبل اعتماد أمر التنفيذ. ${changeLines.join(' ')}`
    : `جوب أوردر العميل ${partyName}، فاتورة ${invoiceNumber}: الاعتماد المبدئي اكتمل من مدير المصنع ومدير الإنتاج. تابع مع العميل اعتماد أمر التنفيذ.`;
  return {
    title: 'متابعة اعتماد أمر التنفيذ',
    message: truncate900(message),
    formName: reviewForm(partyId, invoiceId),
    relatedTable: 'Parties',
    relatedId: null,
    recipients,
  };
}

// NotifyCostReviewAsync: علم بلا مبلغ للمصنع ومديره، وتنبيه
// لمهندس التنفيذ أن التكلفة ليست من دوره.
function costReviewNotices({ partyId, partyName, reason, factoryRecipients, executionRecipients }) {
  const formName = partyId > 0 ? `customers/${partyId}/job-spec` : 'job-spec';
  return [
    {
      title: 'مراجعة تكلفة المواصفات',
      message: truncate900(`جوب أوردر العميل ${partyName}: ${reason}`),
      formName,
      relatedTable: 'Parties',
      relatedId: null,
      recipients: factoryRecipients,
    },
    {
      title: 'مراجعة مواصفات التنفيذ',
      message: `جوب أوردر العميل ${partyName}: تغيّرت مواصفة تمس التكلفة. راجع المواصفات. التكلفة ليست من دورك.`,
      formName,
      relatedTable: 'Parties',
      relatedId: null,
      recipients: executionRecipients,
    },
  ];
}

const COST_CHANGE_REASON = 'طلب تعديل المواصفات له أثر على التكلفة. راجعوا التكلفة والمدة. سعر البيع لا يُكتب من المصنع.';

function concernedNotice({ partyId, invoiceId, title, message, recipients }) {
  return [{
    title,
    message: truncate900(message),
    formName: reviewForm(partyId, invoiceId),
    relatedTable: 'Parties',
    relatedId: null,
    recipients,
  }];
}

function clientApprovedNotice({ partyId, invoiceId, partyName, recipients }) {
  return concernedNotice({
    partyId, invoiceId, recipients,
    title: 'وافق العميل على أمر التشغيل',
    message: `جوب أوردر العميل ${partyName}: وافق العميل على أمر التشغيل وسُجّل الاعتماد الفعلي. المراجعة منتهية.`,
  });
}

function clientChangeNotice({ partyId, invoiceId, partyName, text, recipients }) {
  const preview = text.length > 300 ? `${text.slice(0, 300)}…` : text;
  return concernedNotice({
    partyId, invoiceId, recipients,
    title: 'طلب العميل تعديلًا',
    message: `جوب أوردر العميل ${partyName}: طلب العميل تعديلًا وعادت المراجعة لمهندس التنفيذ بجولة جديدة. ${preview}`,
  });
}

// ─── تعيين/تغيير مهندس التنفيذ (بند بيومى 2) ─────────────────
// الأدمن ومدير المصنع يعيّنان ويغيّران دائمًا، قبل اعتماد
// العميل وبعده. قبل الاعتماد أيضًا: مهندس التصميم المسند
// يعيّن/يغيّر، ومهندس التنفيذ الحالي يحوّل لغيره. بعد الاعتماد:
// التغيير للأدمن ومدير المصنع فقط، ويبقى التعيين الأول ممكنًا
// لمهندس التصميم المسند إن لم يوجد مهندس تنفيذ أصلًا. السبب
// إلزامي في كل الحالات، والفرض هنا في الخادم لا بإخفاء زر.
function isDesignSeat(auth, seats = {}) {
  return auth?.employeeId != null
    && seats.designEmployeeId != null
    && Number(auth.employeeId) === Number(seats.designEmployeeId);
}

function isExecutionSeat(auth, seats = {}) {
  return auth?.employeeId != null
    && seats.executionEmployeeId != null
    && Number(auth.employeeId) === Number(seats.executionEmployeeId);
}

function canAssignExecution({ auth, seats = {}, clientApproved }) {
  const managerOrAdmin = policy.jobOrder.canAssignExecutionByRole(auth);
  if (managerOrAdmin) return true;
  const designSeat = isDesignSeat(auth, seats);
  const hasExecution = seats.executionEmployeeId != null;
  if (!clientApproved) return designSeat || isExecutionSeat(auth, seats);
  if (!hasExecution) return designSeat;
  return false;
}

function assignExecutionVerdict({
  auth, seats = {}, clientApproved, employeeId, reason,
}) {
  const fail = (message, status = 400) => ({ ok: false, status, message });
  const text = String(reason ?? '').trim();
  const current = seats.executionEmployeeId ?? null;
  const isChange = current != null;
  if (!(Number(employeeId) > 0)) return fail('اختر مهندس التنفيذ.');
  if (!text) return fail('اكتب سبب تعيين مهندس التنفيذ.');
  if (isChange && Number(employeeId) === Number(current)) {
    return fail('مهندس التنفيذ المختار هو المعيّن أصلًا. اختر مهندسًا آخر للتغيير.');
  }
  if (!canAssignExecution({ auth, seats, clientApproved })) {
    if (clientApproved && isChange) {
      return fail(
        'بعد اعتماد العميل، تغيير مهندس التنفيذ لمدير المصنع أو الأدمن فقط.', 403);
    }
    if (clientApproved) {
      return fail(
        'التعيين الأول لمهندس التنفيذ بعد اعتماد العميل للأدمن أو مدير المصنع أو مهندس التصميم المسند فقط.', 403);
    }
    return fail(
      'تعيين أو تغيير مهندس التنفيذ قبل اعتماد العميل للأدمن أو مدير المصنع أو مهندس التصميم المسند أو مهندس التنفيذ الحالي فقط.', 403);
  }
  return { ok: true, isChange, reason: text.slice(0, 1000) };
}

// إشعار التعيين/التغيير: باسم العميل ورقم الفاتورة ومن/إلى
// والسبب، بلا أي مبلغ.
function executionAssignNotice({
  partyId, invoiceId, partyName, invoiceNumber,
  oldName, newName, reason, isChange, recipients,
}) {
  const name = String(partyName || '').trim() || 'العميل';
  const number = String(invoiceNumber || '').trim() || `#${invoiceId}`;
  const from = isChange && oldName ? ` من ${oldName}` : '';
  const message = `جوب أوردر العميل ${name}، فاتورة ${number}: `
    + `${isChange ? 'تم تغيير' : 'تم تعيين'} مهندس التنفيذ${from} إلى ${newName}. `
    + `السبب: ${reason}`;
  return [{
    title: isChange ? 'تغيير مهندس التنفيذ' : 'تعيين مهندس التنفيذ',
    message: truncate900(message),
    formName: `sales/invoices/${invoiceId}/execution`,
    relatedTable: 'Transactions',
    relatedId: invoiceId,
    recipients,
  }];
}

// NotifyApprovedAsync: مديرا المصنع والإنتاج + مهندس التنفيذ،
// ودعوة اجتماع الخطة لمهندس التنفيذ (الدعوة منه أو من الأدمن).
function approvedNotices({
  partyId, invoiceId, executionOrderId, partyName, invoiceNumber,
  dueDateText, sampleRequired, managerRecipients, executionRecipients,
  inviteRecipients,
}) {
  const name = String(partyName || '').trim() || 'العميل';
  const number = String(invoiceNumber || '').trim() || `#${invoiceId}`;
  const dueText = dueDateText || 'غير محدد';
  const sampleLine = sampleRequired ? 'العينة: مطلوبة.' : 'العينة: غير مطلوبة.';
  const message = `${number}: تم اعتماد أمر التنفيذ للعميل ${name}. تاريخ التسليم ${dueText}. ${sampleLine} حضّروا اجتماع الخطة في أقرب وقت. الدعوة يرسلها مهندس التنفيذ أو الأدمن.`;
  const notices = [
    {
      title: 'اعتماد أمر التنفيذ',
      message,
      formName: `sales/invoices/${invoiceId}/execution`,
      relatedTable: 'Transactions',
      relatedId: invoiceId,
      recipients: managerRecipients,
    },
    {
      title: 'اعتماد أمر التنفيذ',
      message,
      formName: partyId > 0 ? `customers/${partyId}/job-spec` : 'job-spec',
      relatedTable: 'Parties',
      relatedId: null,
      recipients: executionRecipients,
    },
    {
      title: 'دعوة اجتماع الخطة',
      message: `${number}: تم اعتماد أمر التنفيذ للعميل ${name}. تاريخ التسليم ${dueText}. أرسل دعوة اجتماع الخطة.`,
      formName: 'factory/production-plans',
      relatedTable: 'ExecutionOrders',
      relatedId: executionOrderId,
      recipients: inviteRecipients,
    },
  ];
  return notices.filter((n) => (n.recipients || []).length > 0);
}

// ─── أمر التنفيذ: الحالة والشرائح والتسليم ──────────────────
const QTY_EPSILON = 0.0005;

// LoadDeliveryMarksAsync: منتهٍ إن وُجد حدث مكمّل للفاتورة أو
// لم يتبقَّ شيء (المفوتر − المقبول − المسوّى بالائتمان).
function deliveryMark({ invoicedQty = 0, acceptedQty = 0, settledQty = 0, events = [] }) {
  const open = Number(invoicedQty) - Number(acceptedQty) - Number(settledQty);
  const finished = events.length > 0
    && (events.some((e) => e.completedInvoice) || open <= QTY_EPSILON);
  let finishedOn = null;
  if (finished) {
    const completing = events.filter((e) => e.completedInvoice)
      .map((e) => e.deliveryDate).filter(Boolean).sort();
    const all = events.map((e) => e.deliveryDate).filter(Boolean).sort();
    finishedOn = completing.length > 0
      ? completing[completing.length - 1] : (all[all.length - 1] || null);
  }
  return { finished, started: events.length > 0, finishedOn, openQty: open };
}

// شرائح قائمة الأوامر (SliceCount / InSlice في بلازور).
function inSlice(row, slice) {
  switch (slice) {
    case 'running': return Boolean(row.approved) && !row.finished && !row.partial;
    case 'partial': return Boolean(row.partial);
    case 'done': return Boolean(row.finished);
    case 'waiting': return !row.approved && !row.finished && !row.partial;
    default: return true;
  }
}

function orderStateText({ finished, hasOrder, changePending }) {
  if (finished) return 'معتمد ومنتهى';
  if (!hasOrder) return 'بانتظار الاعتماد';
  if (changePending) return 'طلب تعديل';
  return 'أمر معتمد';
}

function rowStateText(row) {
  if (row.finished) return 'معتمد ومنتهى';
  if (row.partial) return 'تسليم جزئي';
  if (row.approved) return 'جارٍ';
  return 'بانتظار الاعتماد';
}

// الاعتماد: التسليم = تاريخ الاعتماد + أطول مدة تصنيع، ويُكتب
// على الأمر والفاتورة معًا. دفعات التاريخ الخاص تُزاح بالفرق
// نفسه، والدفعة المسلّمة كاملة لا تتحرك أبدًا.
function approvalDueDate(approvalDate, lines) {
  const days = (lines || []).reduce(
    (max, line) => Math.max(max, Number(line.periodDays) || 0), 0);
  const base = new Date(approvalDate);
  const due = new Date(Date.UTC(
    base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate() + Math.max(0, days),
  ));
  return { days, due };
}

function shiftCustomBatches({ details, deliveredByDetail, oldDue, newDue }) {
  const shifts = [];
  let moved = 0;
  let kept = 0;
  let note = '';
  const oldTime = oldDue ? dateOnlyMs(oldDue) : null;
  const newTime = dateOnlyMs(newDue);
  if (oldTime == null || oldTime === newTime) return { shifts, moved, kept, note };
  const deltaDays = Math.round((newTime - oldTime) / 86400000);
  const custom = (details || []).filter((d) => d.deliveryDateIsCustom && d.deliveryDate);
  if (custom.length > 0 && deltaDays !== 0) {
    if (deliveredByDetail == null) {
      note = ' دفعات التاريخ الخاص لم تُزَح لأن سجل التسليم غير متاح.';
    } else {
      for (const detail of custom) {
        const doneQty = Number(deliveredByDetail[detail.detailId] || 0);
        const done = doneQty + QTY_EPSILON >= Number(detail.quantity);
        if (done) {
          kept += 1;
          continue;
        }
        const before = isoDate(detail.deliveryDate);
        const after = isoDate(addDaysMs(dateOnlyMs(detail.deliveryDate), deltaDays));
        shifts.push({ detailId: detail.detailId, before, after });
        moved += 1;
      }
      if (moved > 0) note += ` زُحزحت ${moved} دفعة.`;
      if (kept > 0) note += ` بقيت ${kept} دفعة مسلّمة كما هي.`;
    }
  }
  return { shifts, moved, kept, note };
}

// ─── العينة الواحدة ──────────────────────────────────────────
// عينة العميل هي عينة أمر التنفيذ: لقطة على الأمر (مطلوبة؟
// وصف وصورة وموعد اعتماد+5 ومسؤول وتسليم) ودفعة القشرة
// والدهان على الخطة (إرسال واحد ومهلة رد 5 أيام وقرار العميل).
const SAMPLE_DUE_DAYS = 5;
const SAMPLE_REPLY_DAYS = 5;

function sampleStateText(snapshot) {
  if (!snapshot || !snapshot.required) return 'غير مطلوبة';
  if (snapshot.deliveredAt) return 'تم التسليم';
  return 'مطلوبة';
}

// SampleStatusText في صفحة الخطة حرفيًا.
function sampleBatchStatusText(batch, today = new Date()) {
  if (!batch) return 'لم تُرسل العينات.';
  const sent = isoDate(batch.sentAt);
  const due = isoDate(batch.dueAt);
  const decided = isoDate(batch.decidedAt);
  switch (batch.status) {
    case 'Approved': return `اعتمد العميل العينتين في ${decided}.`;
    case 'Rejected': return `رفض العميل العينتين في ${decided}. يلزم إرسال جديد للعينتين معًا.`;
    case 'Released': return `انتهت مهلة الرد، وتقررت المتابعة في ${decided}.`;
    default:
      return sampleBatchExpired(batch, today)
        ? `أُرسلت العينتان في ${sent}، وانتهت مهلة الرد في ${due}.`
        : `أُرسلت العينتان معًا في ${sent}. آخر موعد للرد ${due}.`;
  }
}

function sampleBatchExpired(batch, today = new Date()) {
  if (!batch || batch.status !== 'Pending' || !batch.dueAt) return false;
  return dateOnlyMs(today) > dateOnlyMs(batch.dueAt);
}

function sampleBatchLocked(batch) {
  return Boolean(batch) && (batch.status === 'Pending' || batch.status === 'Approved');
}

// ساعة العينة (ExecutionSampleService.RunDueAsync): تذكير قبل
// الموعد بـ48 ساعة، وجزاء يوم على المسؤول عند الموعد، وجزاء
// يوم على مدير الإنتاج ومدير المصنع عند الموعد+1. كل خطوة
// مرة واحدة بحارسها الزمني، ولا شيء بعد التسليم.
function sampleClockActions(row, now = new Date()) {
  const actions = [];
  if (!row || row.deliveredAt || !row.dueAt) return actions;
  const due = new Date(row.dueAt).getTime();
  const at = new Date(now).getTime();
  if (!row.reminderAt && at >= due - 48 * 3600000) actions.push('remind');
  if (!row.ownerPenaltyAt && at >= due) actions.push('penalizeOwner');
  if (!row.managerPenaltyAt && at >= due + 86400000) actions.push('penalizeManagers');
  return actions;
}

function sampleReminderNotice(row) {
  return {
    title: 'تسليم العينة خلال 48 ساعة',
    message: `${row.label}: بقي أقل من 48 ساعة على موعد تسليم العينة للعميل ${row.customer}. الوصف: ${row.noteText}`,
    formName: `sales/invoices/${row.invoiceId}/execution`,
    relatedTable: 'ExecutionOrders',
    relatedId: row.orderId,
  };
}

function sampleOwnerPenalty(row) {
  const reason = `عدم تسليم عينة أمر التنفيذ ${row.label} للعميل ${row.customer} خلال 5 أيام من الاعتماد. ${row.noteText}`;
  return {
    reason,
    notice: {
      title: 'جزاء عدم تسليم العينة',
      message: `${reason} طُبّق جزاء يوم خصم من الراتب.`,
      formName: `sales/invoices/${row.invoiceId}/execution`,
      relatedTable: 'ExecutionOrders',
      relatedId: row.orderId,
    },
  };
}

function sampleManagerPenalty(row, seat) {
  const reason = `اليوم السادس: عينة أمر التنفيذ ${row.label} للعميل ${row.customer} لم تُسلّم. ${row.noteText}`;
  return {
    reason: `${reason} الجزاء على ${seat}.`,
    notice: {
      title: 'جزاء تأخر العينة',
      message: `${reason} طُبّق جزاء يوم خصم من الراتب على ${seat}.`,
      formName: `sales/invoices/${row.invoiceId}/execution`,
      relatedTable: 'ExecutionOrders',
      relatedId: row.orderId,
    },
  };
}

// ─── ورقة أمر التشغيل ────────────────────────────────────────
// نص الاعتماد حرفيًا كما هو، لا يُصحَّح أبدًا (قرار المالك).
const APPROVAL_TEXT_1 = 'تم الاطلاع و الموافقة علي امر التشغيل ورقيا او pdf و لا يحق للعميل اجراء أي تعديل بعد الموافق علي ال job order';
const APPROVAL_TEXT_2 = 'ينطبق على job order  الشروط و الاحكام المرفقة في التعاقد';

const NONE_VALUES = ['بدون', 'لا يوجد', 'لايوجد', 'لاتوجد', 'لا توجد', '-', '—'];
const SIZE_LABELS = ['الطول', 'العرض', 'الارتفاع', 'العمق', 'القطر', 'طول', 'عرض', 'ارتفاع', 'عمق', 'قطر'];

function compactText(value) {
  return String(value ?? '').replace(/\s+/g, '');
}

function isNoneValue(value) {
  const compact = compactText(value);
  if (!compact) return true;
  return NONE_VALUES.some((n) => compactText(n).toLowerCase() === compact.toLowerCase());
}

function isSizeLabel(label) {
  const compact = compactText(label);
  if (!compact) return false;
  return SIZE_LABELS.includes(compact) || compact.includes('مقاس') || compact.includes('القياس');
}

function isExclusion(value) {
  const text = String(value ?? '').trim();
  return text.startsWith('بدون') && text.length > 4;
}

// AnswerText: الرقم بوحدته، وإلا النص، وإلا اسم الخيار.
function answerText(question, answer) {
  if (!answer) return null;
  if (question.dataType === 'Number') {
    if (answer.numberValue == null) return null;
    return `${formatNumber(answer.numberValue)} ${question.unitName || ''}`.trim();
  }
  if (String(answer.textValue || '').trim()) return String(answer.textValue).trim();
  const option = (question.options || []).find(
    (o) => Number(o.optionId) === Number(answer.optionId));
  return option ? option.optionNameAr : null;
}

function specItems(questions, answers) {
  const rows = [];
  if (!answers?.length || !questions?.length) return rows;
  for (const question of questions) {
    const answer = answers.find(
      (a) => Number(a.questionId) === Number(question.questionId));
    const value = answerText(question, answer);
    if (!String(value || '').trim()) continue;
    const label = String(question.questionNameAr || '').trim()
      || String(question.listNameAr || '').trim() || 'متغير';
    rows.push({ questionId: question.questionId, label, value });
  }
  return rows;
}

function stripUnit(value) {
  let text = String(value ?? '').trim();
  for (const unit of ['سم', 'cm', 'CM']) {
    if (text.toLowerCase().endsWith(unit.toLowerCase())) {
      text = text.slice(0, text.length - unit.length).trim();
    }
  }
  return text;
}

// Facts: المقاس الكلي (الأبعاد مرتبة) والمتغيرات والاستبعادات.
function pieceFacts(questions, answers) {
  const items = specItems(questions, answers);
  const sizeItems = items.filter((x) => isSizeLabel(x.label) && !isNoneValue(x.value));
  const order = ['الطول', 'العرض', 'الارتفاع', 'العمق', 'القطر'];
  const ordered = sizeItems
    .map((x, i) => ({ x, i, at: order.indexOf(x.label.trim()) }))
    .sort((a, b) => ((a.at < 0 ? 99 : a.at) - (b.at < 0 ? 99 : b.at)) || (a.i - b.i))
    .map(({ x }) => stripUnit(x.value))
    .filter((x) => x.length > 0);
  const variables = items
    .filter((x) => !isSizeLabel(x.label) && !isNoneValue(x.value) && !isExclusion(x.value))
    .map((x) => `${x.label}: ${x.value.trim()}`);
  const exclusions = [...new Set(
    items.filter((x) => isExclusion(x.value)).map((x) => x.value.trim()))];
  return {
    size: ordered.length === 0 ? '' : `${ordered.join(' × ')} سم`,
    variables: variables.join(' · '),
    exclusions: exclusions.join(' · '),
  };
}

function componentsText(count) {
  if (count === 0) return 'بدون مكونات';
  if (count === 1) return 'مكون واحد';
  if (count === 2) return 'مكونان';
  return `${count} مكونات`;
}

function alternativeStatusText(status) {
  if (status === 'Approved') return 'معتمد';
  if (status === 'Rejected') return 'مرفوض';
  return 'مقترح';
}

// ParseInquiry: [على: …] [جهة: …] في أول نص الاستفسار.
function parseInquiry(raw) {
  let text = String(raw ?? '').trim();
  let target = 'المنتج كله';
  let side = 'المصنع';
  const take = (prefix) => {
    if (!text.startsWith(prefix)) return null;
    const end = text.indexOf(']');
    if (end <= prefix.length) return null;
    const parsed = text.slice(prefix.length, end).trim();
    text = text.slice(end + 1).trim();
    return parsed || null;
  };
  target = take('[على: ') || target;
  side = take('[جهة: ') || side;
  return { target, side, text };
}

function composeAddress(address, area, city) {
  const parts = [];
  for (const part of [address, area, city]) {
    const text = String(part ?? '').trim();
    if (!text) continue;
    if (parts.some((p) => p.toLowerCase().includes(text.toLowerCase()))) continue;
    parts.push(text);
  }
  return parts.join(' - ');
}

// ─── صور الرفع ───────────────────────────────────────────────
const IMAGE_TYPES = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};
const MAX_SAMPLE_IMAGE_BYTES = 5 * 1024 * 1024;

function imageExtension(fileName) {
  const name = String(fileName || '');
  const dot = name.lastIndexOf('.');
  return dot < 0 ? '' : name.slice(dot).toLowerCase();
}

// SampleFileError / SampleChoiceError في بلازور حرفيًا.
function sampleFileError(file, label) {
  if (!file || !file.buffer || file.buffer.length === 0) return `أرفق ${label}.`;
  const ext = imageExtension(file.originalname);
  if (!IMAGE_TYPES[ext]) return `${label} تكون JPG أو PNG أو WEBP.`;
  if (file.buffer.length > MAX_SAMPLE_IMAGE_BYTES) return `${label} تتجاوز 5MB.`;
  return null;
}

function contentMatchesType(buffer, ext) {
  if (!buffer || buffer.length < 4) return false;
  if (ext === '.jpg' || ext === '.jpeg') return buffer[0] === 0xff && buffer[1] === 0xd8;
  if (ext === '.png') {
    return buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
  }
  if (ext === '.webp') {
    return buffer.toString('ascii', 0, 4) === 'RIFF'
      && buffer.toString('ascii', 8, 12) === 'WEBP';
  }
  return false;
}

// ─── تواريخ وأرقام ───────────────────────────────────────────
function dateOnlyMs(value) {
  if (value == null || value === '') return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

function addDaysMs(ms, days) {
  return ms + days * 86400000;
}

function isoDate(value) {
  const ms = typeof value === 'number' ? value : dateOnlyMs(value);
  if (ms == null) return null;
  return new Date(ms).toISOString().slice(0, 10);
}

function slashDate(value) {
  const iso = isoDate(value);
  return iso ? iso.replace(/-/g, '/') : '';
}

function isoDateTime(value) {
  if (value == null || value === '') return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

function formatNumber(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return String(value ?? '');
  return String(Math.round(n * 100) / 100);
}

function formatQty(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return '';
  return formatNumber(n);
}

// نص المواصفات المثبت عند الاعتماد (SpecTextAsync): «الاسم: القيمة | …»
function specSnapshotText(questions, answers) {
  const lines = specItems(questions, answers)
    .map((item) => `${item.label}: ${item.value}`);
  return lines.length === 0 ? null : lines.join(' | ');
}


// ─── اختيار منتجات الورقة بلا فاتورة (بند بيومى 3) ───────────
// كود المنتج هو رقم المنتج نفسه (ProductID)، لا عمود جديد؛
// ويُقبل في البحث بصيغة «P-123» القديمة أيضًا فيُجرَّد البادئ.
function sheetSearchCode(search) {
  const text = String(search || '').trim().replace(/^p-/i, '').trim();
  if (!/^\d+$/.test(text)) return null;
  const n = Number.parseInt(text, 10);
  return Number.isInteger(n) && n > 0 ? n : null;
}

const MAX_SHEET_SELECTIONS = 50;

// نطاق اختيار منتجات الورقة (بند بيومى 3): أصحاب بوابة الورقة
// (صلاحيتها وطاقم الإنتاج والمصنع والمهندسان ومدير الحسابات
// والأدمن) يبحثون ويختارون ويطبعون بلا حصر؛ وموظف المبيعات
// وحده — إن لم يكن من أصحاب البوابة — محصور في عملائه: بنود
// فواتيره هو فقط، فلا يرى منتجات عملاء غيره حتى بالبحث، ولا
// منتجات الكتالوج بلا عميل. «فاتورته» بنفس تعريف ورقة الفاتورة:
// EmpId هو موظفها أو CreatedBy هو اسم مستخدمه.
function sheetSelectionScope(auth) {
  if (policy.jobOrder.canViewSheetByRole(auth)) return 'all';
  if (policy.roles.sales(auth)) return 'ownSales';
  return null;
}

function isOwnSalesInvoice(auth, invoice = {}) {
  return (auth?.employeeId != null && invoice.empId != null
    && Number(auth.employeeId) === Number(invoice.empId))
    || (Boolean(invoice.createdBy) && Boolean(auth?.username)
      && String(invoice.createdBy).toLowerCase()
        === String(auth.username).toLowerCase());
}

function canSelectSheetLine(auth, line = {}) {
  const scope = sheetSelectionScope(auth);
  if (scope === 'all') return true;
  if (scope !== 'ownSales') return false;
  return line.invoiceId != null && isOwnSalesInvoice(auth, line);
}


// تحليل اختيارات الورقة من جسم الطلب: كل اختيار منتج، ومعه
// بند فاتورة اختياري (detailId) إن جاء من فاتورة؛ بلا بند يعني
// منتجًا من الكتالوج مباشرة. التكرار الحرفي يُدمج، ونفس
// المنتج من فواتير مختلفة يبقى اختيارات مستقلة بسياقها.
function parseSheetSelections(input) {
  if (!Array.isArray(input) || input.length === 0) {
    return { error: 'اختر منتجًا واحدًا على الأقل لورقة الجوب أوردر.' };
  }
  if (input.length > MAX_SHEET_SELECTIONS) {
    return { error: `الحد الأقصى ${MAX_SHEET_SELECTIONS} منتجًا في الورقة الواحدة.` };
  }
  const seen = new Set();
  const selections = [];
  for (const item of input) {
    const productId = Number.parseInt(item?.productId, 10);
    const rawDetail = item?.detailId;
    const detailId = rawDetail == null || rawDetail === ''
      ? null : Number.parseInt(rawDetail, 10);
    if (!Number.isInteger(productId) || productId <= 0
      || (detailId != null && (!Number.isInteger(detailId) || detailId <= 0))) {
      return { error: 'اختيار منتج غير صالح في طلب الورقة.' };
    }
    const key = detailId != null ? `d:${detailId}` : `p:${productId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    selections.push({ productId, detailId });
  }
  if (selections.length === 0) {
    return { error: 'اختر منتجًا واحدًا على الأقل لورقة الجوب أوردر.' };
  }
  return { selections };
}

// تجميع ترويسة ورقة المنتجات المختارة: عميل/فاتورة واحدون إن
// اتفقت كل البنود عليهم، وإلا ترويسة عامة وسياق كل منتج على
// بطاقته (لا يُنسب منتج لعميل غير عميله).
function sheetSelectionHeader(lines) {
  const partyIds = [...new Set(lines.map((l) => l.partyId)
    .filter((id) => id != null).map(Number))];
  const invoiceIds = [...new Set(lines.map((l) => l.invoiceId)
    .filter((id) => id != null).map(Number))];
  const first = lines.find((l) => l.partyId != null) || null;
  const firstInvoice = lines.find((l) => l.invoiceId != null) || null;
  return {
    singleParty: partyIds.length === 1 ? first : null,
    multipleParties: partyIds.length > 1,
    singleInvoice: invoiceIds.length === 1 ? firstInvoice : null,
    multipleInvoices: invoiceIds.length > 1,
  };
}

module.exports = {
  PHASE,
  KIND,
  SEAT,
  TARGET,
  phaseText,
  REVIEW_TABS,
  reviewTabOf,
  closeText,
  kindText,
  reviewActor,
  reviewActions,
  validateReviewEntry,
  reviewClosed,
  reviewResponsibility,
  opinionVerdict,
  opinionNotice,
  transferDesignVerdict,
  transferDesignNotice,
  reviewForm,
  notifyManagers,
  notifyInquiry,
  followUpNotice,
  costReviewNotices,
  COST_CHANGE_REASON,
  clientApprovedNotice,
  clientChangeNotice,
  concernedNotice,
  isDesignSeat,
  isExecutionSeat,
  canAssignExecution,
  assignExecutionVerdict,
  executionAssignNotice,
  approvedNotices,
  QTY_EPSILON,
  deliveryMark,
  inSlice,
  orderStateText,
  rowStateText,
  approvalDueDate,
  shiftCustomBatches,
  SAMPLE_DUE_DAYS,
  SAMPLE_REPLY_DAYS,
  sampleStateText,
  sampleBatchStatusText,
  sampleBatchExpired,
  sampleBatchLocked,
  sampleClockActions,
  sampleReminderNotice,
  sampleOwnerPenalty,
  sampleManagerPenalty,
  APPROVAL_TEXT_1,
  APPROVAL_TEXT_2,
  isNoneValue,
  isSizeLabel,
  isExclusion,
  answerText,
  specItems,
  pieceFacts,
  componentsText,
  alternativeStatusText,
  parseInquiry,
  composeAddress,
  sheetSearchCode,
  sheetSelectionScope,
  isOwnSalesInvoice,
  canSelectSheetLine,
  parseSheetSelections,
  sheetSelectionHeader,
  MAX_SHEET_SELECTIONS,
  IMAGE_TYPES,
  MAX_SAMPLE_IMAGE_BYTES,
  imageExtension,
  sampleFileError,
  contentMatchesType,
  dateOnlyMs,
  isoDate,
  slashDate,
  isoDateTime,
  formatQty,
  specSnapshotText,
};
