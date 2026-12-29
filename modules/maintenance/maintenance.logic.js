// ============================================================
// Module H — أوامر الصيانة (النموذج الجديد): منطق نقي بلا قاعدة
// بيانات، مرآة بلازور 301b3e9 حرفيًا:
//  Services/DeliveryPermissions.cs (بوابات الصيانة)
//  Services/DeliveryMaintenanceService.cs (الأوامر والتكلفة
//    وعرض السعر والجزاء والإغلاق)
//  Services/MaintenanceStagePlanService.cs (خطة المراحل)
//  Services/MaintenanceDeadlineReminderService.cs (المواعيد)
//  DTOS/DeliveryOutcomesDto.cs (المفردات)
// قواعد المالك المستقرة: الأمر من شكوى أو بحث عميل ثم اختيار
// فاتورة/منتج — لا رقم فاتورة مكتوب أبدًا؛ التكلفة موجودة دائمًا
// على الشركة (مستند داخلي «أمر صيانة على الشركة»، لا فاتورة
// صفرية، وتُحمَّل على الفاتورة الأصلية) أو على العميل (فاتورة
// بيع صيانة مستقلة، ولا عرض سعر شرطًا لأي خطوة)؛ الموعد
// الإنشاء + 7 أيام، تذكير قبله بيومين، تصعيد عند التجاوز؛ خطة
// مراحل بالمراحل اللازمة فقط من العشر الثابتة موسومة «صيانة»
// بلا فاتورة أو أمر تنفيذ وهمي؛ صلاحية frmDeliveryMaintenance
// للعرض فقط بذاتها، ومسؤول المرحلة يعمل على مرحلته هو؛ دور
// HrOperation متلقٍّ للإشعارات (إنشاء/تذكير/تصعيد/خطة/تعذّر/جزاء).
// ============================================================

const policy = require('../../shared/authorization.policy');

const FORM = 'delivery-maintenance';
const FORM_PLAN = 'factory/maintenance-plans';
const HR_OPERATION_ROLE = 'HrOperation';

// ─── المفردات (DeliveryOutcomesDto.cs) ───────────────────────
const STATUSES = {
  Pending: 'بانتظار الصيانة',
  InProgress: 'قيد الصيانة',
  ReadyForRedelivery: 'جاهز لإعادة التسليم',
  Redelivered: 'أعيد تسليمه',
  Unrepairable: 'تعذّر إصلاحه',
  ClosedByReplacement: 'أُغلق باستبدال',
  ClosedByCredit: 'أُغلق بردّ نهائي/رصيد',
  Cancelled: 'أُلغي الطلب',
};
const IN_LOOP = ['Pending', 'InProgress', 'ReadyForRedelivery', 'Unrepairable'];
const TERMINAL = ['Redelivered', 'ClosedByReplacement', 'ClosedByCredit', 'Cancelled'];

const REASON_CLASSES = {
  ManufacturingDefect: 'عيب تصنيع',
  HandlingDamage: 'تلف مناولة (عمالة التسليم)',
  CustomerModification: 'تعديل بطلب العميل',
};

const SOURCES = {
  DeliveryReturn: 'مرتجع تسليم',
  Complaint: 'شكوى',
  Direct: 'مباشر',
};
const BEARERS = { Company: 'على الشركة', Client: 'على العميل' };
const QUOTE_STATUSES = {
  PendingApproval: 'بانتظار موافقة العميل',
  Approved: 'وافق العميل',
  Rejected: 'رفض العميل',
};
const PENALTY_DECISIONS = { Penalty: 'جزاء على المتسبب', Waived: 'إعفاء' };
const COST_LINE_TYPES = {
  Materials: 'خامات',
  Labor: 'مصنعية',
  Transport: 'نقل',
  Other: 'أخرى',
};

// المراحل العشر الثابتة بترتيبها (MaintenanceStagePlanService.FixedStages)
const FIXED_STAGES = [
  'نجارة', 'قشرة', 'معادن', 'زجاج ورخام', 'دهان',
  'تنجيد', 'تشطيب', 'جوده - بروفا', 'تغليف', 'تحميل',
];

// ─── البوابات (DeliveryPermissions.cs + MaintenanceStagePlanService) ──
// frmDeliveryMaintenance:View عرض فقط بذاتها: لا تنشئ ولا تنقل ولا
// تحسم؛ و:Edit هي مطالبة الانتقالات/الإنشاء كما في بلازور.
const perms = {
  // HrOperation متلقّي متابعة الصيانة: عرض فقط ليفتح الأمر من
  // إشعاره، بلا إنشاء/انتقال/حسم وبلا مبالغ (الحجب أدناه).
  canView: (a) => policy.roles.admin(a)
    || policy.roles.accountManager(a)
    || policy.roles.productionManager(a)
    || policy.roles.factoryManager(a)
    || policy.roles.deliveryOfficer(a)
    || policy.roles.hrManager(a)
    || policy.roles.hrOperation(a)
    || policy.roles.sales(a)
    || policy.hasClaim(a, 'frmDeliveryMaintenance:View'),
  canTransition: (a) => policy.roles.admin(a)
    || policy.roles.productionManager(a)
    || policy.roles.factoryManager(a)
    || policy.hasClaim(a, 'frmDeliveryMaintenance:Edit'),
  canCloseByReplacement: (a) => perms.canTransition(a) || policy.roles.accountManager(a),
  canCloseByCredit: (a) => policy.roles.admin(a) || policy.roles.accountManager(a),
  canReclassify: (a) => policy.roles.admin(a)
    || policy.roles.accountManager(a)
    || policy.roles.productionManager(a),
  // التكلفة الداخلية: إدارة/حسابات/إنتاج/مصنع — لا مبيعات أبدًا.
  canSeeRepairCost: (a) => policy.roles.admin(a)
    || policy.roles.accountManager(a)
    || policy.roles.productionManager(a)
    || policy.roles.factoryManager(a),
  canCreateOrder: (a) => policy.roles.admin(a)
    || policy.roles.accountManager(a)
    || policy.roles.productionManager(a)
    || policy.roles.factoryManager(a)
    || policy.roles.deliveryOfficer(a)
    || policy.roles.sales(a)
    || policy.hasClaim(a, 'frmDeliveryMaintenance:Edit'),
  canSetBearer: (a) => policy.roles.admin(a)
    || policy.roles.accountManager(a)
    || policy.roles.productionManager(a)
    || policy.roles.factoryManager(a),
  canEditCost: (a) => perms.canSeeRepairCost(a),
  // عرض سعر العميل وفاتورة الصيانة: الحسابات (Admin/AccountManager/Account).
  canQuote: (a) => policy.roles.admin(a)
    || policy.roles.accountManager(a)
    || policy.roles.account(a),
  canRecordQuoteDecision: (a) => perms.canQuote(a) || policy.roles.sales(a),
  canDecidePenalty: (a) => policy.roles.admin(a)
    || policy.roles.hrManager(a)
    || policy.roles.productionManager(a),
  canOverridePayment: (a) => policy.roles.admin(a) || policy.roles.accountManager(a),
  // مبالغ العميل (عرض السعر/متبقي فاتورة الصيانة/رسم التعديل):
  // CanSeeSalesAmounts — إدارة/حسابات/مبيعات، وطاقم التوريد
  // (factory/ProductionManager/FactoryManager) محجوب إلا الأدمن.
  canSeeSalesAmounts: (a) => (policy.roles.admin(a)
    || policy.roles.accountManager(a)
    || policy.roles.account(a)
    || policy.roles.sales(a))
    && (policy.roles.admin(a)
      || !(policy.roles.factory(a)
        || policy.roles.productionManager(a)
        || policy.roles.factoryManager(a))),
  // خطة مراحل الصيانة: إنشاؤها لمدير الإنتاج ومسؤول الإنتاج
  // ومدير المصنع والمدير؛ ورؤيتها لأصحاب المتابعة ومسؤولي مراحلها.
  canCreatePlan: (a) => policy.roles.admin(a)
    || policy.roles.productionManager(a)
    || policy.roles.factoryManager(a)
    || policy.roles.productionOfficer(a),
  canViewPlan: (a) => perms.canCreatePlan(a)
    || policy.roles.factory(a)
    || perms.canView(a),
  isPlanManager: (a) => policy.roles.admin(a)
    || policy.roles.productionManager(a)
    || policy.roles.factoryManager(a),
  // بوابات قديمة ما تزال في delivery.queries (طلبات المواعيد)
  canRequestSchedule: (a) => policy.roles.deliveryOfficer(a)
    || policy.roles.productionManager(a),
  canDecideSchedule: (a) => policy.roles.admin(a)
    || policy.roles.generalManager(a)
    || policy.roles.accountManager(a),
};

function capabilities(auth) {
  return {
    // المهندس يدخل بنطاق مقعده الصريح على العميل وحده
    // (تصفية صفية في الاستعلامات)، لا بكل أوامر الصيانة.
    canViewMaintenance: perms.canView(auth)
      || policy.roles.designEngineer(auth)
      || policy.roles.executionEngineer(auth),
    canCreateMaintenanceOrder: perms.canCreateOrder(auth),
    canTransitionMaintenance: perms.canTransition(auth),
    canCloseMaintenanceByReplacement: perms.canCloseByReplacement(auth),
    canCloseMaintenanceByCredit: perms.canCloseByCredit(auth),
    canReclassifyMaintenance: perms.canReclassify(auth),
    canSeeRepairCost: perms.canSeeRepairCost(auth),
    canSeeSalesAmounts: perms.canSeeSalesAmounts(auth),
    canSetMaintenanceBearer: perms.canSetBearer(auth),
    canEditMaintenanceCost: perms.canEditCost(auth),
    canQuoteMaintenance: perms.canQuote(auth),
    canRecordQuoteDecision: perms.canRecordQuoteDecision(auth),
    canDecideMaintenancePenalty: perms.canDecidePenalty(auth),
    canOverrideMaintenancePayment: perms.canOverridePayment(auth),
    canCreateMaintenancePlan: perms.canCreatePlan(auth),
    canViewMaintenancePlan: perms.canViewPlan(auth)
      || policy.roles.designEngineer(auth)
      || policy.roles.executionEngineer(auth),
  };
}

// أعلام إجراءات أمر بعينه — الخادم يقرر، والتطبيق يعرض فقط.
// order: صف مُطبَّع (camelCase)؛ plan: { planId, openStageName } أو null.
function orderActions(auth, order, plan = null, seat = false) {
  const terminal = TERMINAL.includes(order.status);
  const open = !terminal;
  const bearer = order.costBearer || null;
  return {
    canStart: open && perms.canTransition(auth) && order.status === 'Pending',
    canReady: open && perms.canTransition(auth)
      && ['Pending', 'InProgress'].includes(order.status),
    canUnrepairable: open && perms.canTransition(auth)
      && ['Pending', 'InProgress'].includes(order.status),
    canCloseByReplacement: open && perms.canCloseByReplacement(auth)
      && order.status === 'Unrepairable',
    canCloseByCredit: open && perms.canCloseByCredit(auth)
      && order.status === 'Unrepairable',
    canCancel: open && perms.canCloseByCredit(auth),
    canReclassify: open && perms.canReclassify(auth),
    canSetBearer: open && perms.canSetBearer(auth)
      && !order.maintenanceInvoiceId && !order.penaltyId
      && order.quoteStatus !== 'Approved',
    canEditCost: open && perms.canEditCost(auth),
    canQuote: open && perms.canQuote(auth) && bearer === 'Client'
      && order.quoteStatus !== 'Approved',
    canLinkPaidInvoice: open && perms.canQuote(auth) && bearer === 'Client'
      && order.quoteStatus !== 'Approved' && order.linkedInvoicePaidInFull === true,
    canRecordQuoteDecision: open && perms.canRecordQuoteDecision(auth)
      && bearer === 'Client' && order.quoteStatus === 'PendingApproval',
    canDecidePenalty: open && perms.canDecidePenalty(auth)
      && bearer === 'Company' && !order.penaltyDecision,
    // إغلاق أمر الشكوى/المباشر بعد الجاهزية؛ مرتجع التسليم يُغلق
    // بإعادة التسليم من حدث تسليم لا من هنا.
    canCloseOrder: open && perms.canTransition(auth)
      && order.source !== 'DeliveryReturn'
      && order.status === 'ReadyForRedelivery',
    canOverridePayment: perms.canOverridePayment(auth),
    canCreatePlan: open && perms.canCreatePlan(auth) && !plan,
    canViewPlan: Boolean(plan) && (perms.canViewPlan(auth) || seat),
  };
}

// ─── التواريخ والموعد ────────────────────────────────────────
function dateOnly(value) {
  if (value == null || value === '') return null;
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}
function isoDate(value) {
  const d = dateOnly(value);
  return d ? d.toISOString().slice(0, 10) : null;
}
function slashDate(value) {
  const iso = isoDate(value);
  return iso ? iso.replace(/-/g, '/') : '';
}
function addDays(value, days) {
  const d = dateOnly(value);
  return d ? new Date(d.getTime() + days * 86400000) : null;
}
// ResolveDueDate في بلازور: المختار كما هو، والفارغ اليوم + 7.
function resolveDueDate(dueDate, today = new Date()) {
  return isoDate(dueDate) || isoDate(addDays(today, 7));
}
// حالة الموعد: تذكير قبل الموعد بيومين، تصعيد بعد تجاوزه.
function dueState(dueDate, status, today = new Date()) {
  const due = dateOnly(dueDate);
  if (!due || TERMINAL.includes(status)) return null;
  const t = dateOnly(today);
  const diff = Math.round((due.getTime() - t.getTime()) / 86400000);
  if (diff < 0) return { kind: 'overdue', days: -diff };
  if (diff <= 2) return { kind: 'dueSoon', days: diff };
  return { kind: 'scheduled', days: diff };
}

// ─── العدّادات (بطاقات شاشة بلازور) ──────────────────────────
function counters(rows) {
  const inLoop = rows.filter((r) => IN_LOOP.includes(r.status));
  return {
    inLoop: inLoop.length,
    inLoopQty: inLoop.reduce((sum, r) => sum + (Number(r.quantity) || 0), 0),
    ready: rows.filter((r) => r.status === 'ReadyForRedelivery').length,
    blocked: rows.filter((r) => r.status === 'Unrepairable').length,
    pendingPenalty: inLoop.filter(
      (r) => r.costBearer === 'Company' && !r.penaltyDecision,
    ).length,
    pendingQuote: inLoop.filter(
      (r) => r.costBearer === 'Client' && r.quoteStatus === 'PendingApproval',
    ).length,
    overdue: rows.filter((r) => dueState(r.dueDate, r.status)?.kind === 'overdue').length,
  };
}

// ─── حجب المبالغ بحسب الدور (الخادم مصدر الحقيقة) ────────────
function maskOrder(auth, row) {
  const copy = { ...row };
  if (!perms.canSeeRepairCost(auth)) {
    copy.repairCost = null;
    copy.repairCostNotes = null;
    copy.costLines = [];
    copy.costLinesTotal = null;
  }
  if (!perms.canSeeSalesAmounts(auth)) {
    copy.quoteAmount = null;
    copy.maintenanceInvoiceRemaining = null;
    copy.chargeAmount = null;
    copy.chargeStatus = null;
    copy.chargeStatusName = null;
  }
  return copy;
}

// ─── تحقق اختيارات خطة المراحل (CreatePlanAsync) ─────────────
// selections: [{stageName, sortOrder, selected, workerUserId,
//   qualityUserId, plannedStart, plannedEnd}]
// يعيد { ok, message, chosen } — الترتيب ملزم في المواعيد أيضًا:
// بداية كل مرحلة بعد نهاية سابقتها المختارة.
function validateStageSelections(selections) {
  const chosen = (Array.isArray(selections) ? selections : [])
    .filter((s) => s && s.selected !== false)
    .map((s) => ({
      stageName: String(s.stageName || '').trim(),
      sortOrder: FIXED_STAGES.indexOf(String(s.stageName || '').trim()) + 1,
      workerUserId: Number(s.workerUserId) || null,
      qualityUserId: Number(s.qualityUserId) || null,
      plannedStart: isoDate(s.plannedStart),
      plannedEnd: isoDate(s.plannedEnd),
    }))
    .sort((a, b) => a.sortOrder - b.sortOrder);
  if (chosen.length === 0) {
    return { ok: false, message: 'اختر مرحلة واحدة على الأقل من المراحل العشر.' };
  }
  for (const s of chosen) {
    if (!FIXED_STAGES.includes(s.stageName)) {
      return { ok: false, message: `مرحلة غير معروفة: ${s.stageName}.` };
    }
    if (!s.workerUserId) {
      return { ok: false, message: `مرحلة «${s.stageName}»: حدّد مسؤول المرحلة.` };
    }
    if (!s.qualityUserId) {
      return { ok: false, message: `مرحلة «${s.stageName}»: حدّد مسؤول الجودة.` };
    }
    if (s.workerUserId === s.qualityUserId) {
      return { ok: false, message: `مرحلة «${s.stageName}»: مسؤول الجودة لا يكون مسؤول المرحلة نفسه.` };
    }
    if (Boolean(s.plannedStart) !== Boolean(s.plannedEnd)) {
      return { ok: false, message: `مرحلة «${s.stageName}»: حدّد تاريخي البدء والانتهاء معًا.` };
    }
    if (s.plannedStart && s.plannedEnd < s.plannedStart) {
      return { ok: false, message: `مرحلة «${s.stageName}»: تاريخ الانتهاء قبل تاريخ البدء.` };
    }
  }
  for (let i = 1; i < chosen.length; i += 1) {
    if (chosen[i].plannedStart && chosen[i - 1].plannedEnd
      && chosen[i].plannedStart <= chosen[i - 1].plannedEnd) {
      return {
        ok: false,
        message: `مرحلة «${chosen[i].stageName}» تبدأ قبل انتهاء «${chosen[i - 1].stageName}» — الترتيب ملزم، لا تبدأ مرحلة قبل انتهاء التي قبلها.`,
      };
    }
  }
  return { ok: true, chosen };
}

// ─── إجراءات مرحلة صيانة (MaintenancePlanPage + الخدمة) ──────
// stage: صف مُطبَّع؛ stages: كل مراحل الخطة مرتبة؛ auth الحالي.
// مسؤول المرحلة يعمل على مرحلته هو (بدء/إنهاء)، والجودة للمعيّن
// وبديله مسؤول الإنتاج أو مدير المصنع، واعتمادا المديرين
// لصاحبيهما أو الأدمن (خلاف خطة الإنتاج: الأدمن يعتمد هنا).
function stageActions(auth, stage, stages) {
  const me = Number(auth?.userId) || 0;
  const isWorker = me > 0 && Number(stage.workerUserId) === me;
  const isQuality = me > 0 && Number(stage.qualityUserId) === me;
  const manager = perms.isPlanManager(auth);
  const previousOpen = (stages || []).some(
    (s) => Number(s.sortOrder) < Number(stage.sortOrder) && s.status !== 'Done',
  );
  const done = stage.status === 'Done';
  return {
    isWorker,
    isQuality,
    previousOpen,
    canStart: stage.status === 'Pending' && (isWorker || manager) && !previousOpen,
    canFinish: stage.status === 'Started' && (isWorker || manager),
    canApproveQuality: done && stage.qualityStatus !== 'Approved'
      && (isQuality || policy.roles.productionOfficer(auth)
        || policy.roles.factoryManager(auth)),
    canApproveProduction: done && !stage.productionApprovedAt
      && (policy.roles.productionManager(auth) || policy.roles.admin(auth)),
    canApproveFactory: done && !stage.factoryApprovedAt
      && (policy.roles.factoryManager(auth) || policy.roles.admin(auth)),
    fullyApproved: done && stage.qualityStatus === 'Approved'
      && Boolean(stage.productionApprovedAt) && Boolean(stage.factoryApprovedAt),
  };
}

// قرار اعتماد مرحلة صيانة: { ok } أو { ok:false, status, message }
// بنصوص ApproveStageAsync في بلازور.
function stageApprovalDecision(auth, stage, kind) {
  const me = Number(auth?.userId) || 0;
  if (stage.status !== 'Done') {
    return { ok: false, status: 409, message: 'الاعتماد بعد إنهاء المرحلة.' };
  }
  switch (kind) {
    case 'quality':
      if (Number(stage.qualityUserId) !== me
        && !policy.roles.productionOfficer(auth)
        && !policy.roles.factoryManager(auth)) {
        return { ok: false, status: 403, message: 'اعتماد الجودة لمسؤول الجودة المعيّن، وبديله مسؤول الإنتاج أو مدير المصنع.' };
      }
      if (stage.qualityStatus === 'Approved') {
        return { ok: false, status: 409, message: 'الجودة معتمدة بالفعل.' };
      }
      return { ok: true };
    case 'production':
      if (!policy.roles.productionManager(auth) && !policy.roles.admin(auth)) {
        return { ok: false, status: 403, message: 'اعتماد مدير الإنتاج لمدير الإنتاج.' };
      }
      if (stage.productionApprovedAt) {
        return { ok: false, status: 409, message: 'اعتماد مدير الإنتاج مسجل بالفعل.' };
      }
      return { ok: true };
    case 'factory':
      if (!policy.roles.factoryManager(auth) && !policy.roles.admin(auth)) {
        return { ok: false, status: 403, message: 'اعتماد مدير المصنع لمدير المصنع.' };
      }
      if (stage.factoryApprovedAt) {
        return { ok: false, status: 409, message: 'اعتماد مدير المصنع مسجل بالفعل.' };
      }
      return { ok: true };
    default:
      return { ok: false, status: 400, message: 'اعتماد غير معروف.' };
  }
}

// شهر الجزاء المستهدف: من يوم 25 يذهب للشهر التالي (بلازور).
function penaltyTargetMonth(now = new Date()) {
  const d = new Date(now.getFullYear(), now.getMonth() + (now.getDate() >= 25 ? 1 : 0), 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

// ─── إشعارات إنشاء الصيانة (بيومى) ───────────────────────────
// عند الإنشاء: مدير الحسابات ومدير المصنع بجهة تحمّل التكلفة،
// ومدير الإنتاج وHrOperation بجزاء المتسبب إن وجد، وكلها باسم
// العميل. جهة التكلفة والجزاء يُحسمان بعد الإنشاء في هذا النظام،
// فتُذكر حالتهما وقت الإنشاء صراحة، ويصل إشعار ثانٍ لصاحبيهما
// عند تحديدهما (bearerNotification/penaltyNotification).
// مسؤول التسليمات متلقٍّ قائم من بلازور فيبقى برسالة عامة.
function moneyText(value) {
  return Number(value).toLocaleString('en-US', { minimumFractionDigits: 2 });
}
function clientLabel(row) {
  return String(row?.clientName || '').trim() || 'عميل غير مسمى';
}
function invoiceLabel(row) {
  return row?.transactionRef || `#${row?.transactionId}`;
}
function bearerText(row) {
  return row?.costBearer
    ? (BEARERS[row.costBearer] || row.costBearer)
    : 'لم تُحدد بعد';
}
function penaltyText(row) {
  const amount = Number(row?.penaltyAmount ?? row?.amount) || 0;
  const responsible = String(row?.responsibleEmployeeName || '').trim();
  if (amount > 0) {
    return `جزاء المتسبب${responsible ? ` ${responsible}` : ''}: ${moneyText(amount)} ج.م`;
  }
  if (responsible) return `المتسبب ${responsible}، ولم يُحسم جزاؤه بعد`;
  return 'لا جزاء متسبب مسجل حتى الآن';
}

function creationNotifications(row, { fromComplaint = false } = {}) {
  const title = fromComplaint ? 'أمر صيانة جديد من شكوى' : 'أمر صيانة جديد';
  const base = `أُنشئ أمر صيانة #${row.maintenanceId} للعميل ${clientLabel(row)}`
    + ` على الفاتورة ${invoiceLabel(row)}`
    + (fromComplaint && row.complaintId ? ` من الشكوى #${row.complaintId}` : '')
    + (row.dueDate ? ` — موعد الحل ${slashDate(row.dueDate)}` : '')
    + '.';
  return [
    {
      roles: ['AccountManager', 'FactoryManager'],
      title,
      message: `${base} جهة تحمّل التكلفة: ${bearerText(row)}.`,
    },
    {
      roles: ['ProductionManager', HR_OPERATION_ROLE],
      title,
      message: `${base} ${penaltyText(row)}.`,
    },
    {
      roles: ['DeliveryOfficer'],
      title,
      message: base,
    },
  ];
}

function bearerNotification(row) {
  return {
    roles: ['AccountManager', 'FactoryManager'],
    title: 'تحديد جهة تحمّل تكلفة الصيانة',
    message: `أمر صيانة #${row.maintenanceId} للعميل ${clientLabel(row)}`
      + ` على الفاتورة ${invoiceLabel(row)}: جهة تحمّل التكلفة ${bearerText(row)}.`,
  };
}

function penaltyNotification(row) {
  return {
    // مدير الموارد صاحب اعتماد الجزاء القائم، وبيومى أضاف
    // مدير الإنتاج وHrOperation بجزاء المتسبب.
    roles: ['HrManager', 'ProductionManager', HR_OPERATION_ROLE],
    title: 'جزاء صيانة بانتظار الاعتماد',
    message: `أمر صيانة #${row.maintenanceId} للعميل ${clientLabel(row)}`
      + ` على الفاتورة ${invoiceLabel(row)}: ${penaltyText(row)}`
      + ' وبانتظار اعتماد صاحب التوقيع.',
  };
}

// تطبيع بحث العميل: حرفان على الأقل كما في بلازور.
function clientSearchTerm(term) {
  const t = String(term || '').trim();
  return t.length >= 2 ? t : null;
}

module.exports = {
  FORM,
  FORM_PLAN,
  HR_OPERATION_ROLE,
  STATUSES,
  IN_LOOP,
  TERMINAL,
  REASON_CLASSES,
  SOURCES,
  BEARERS,
  QUOTE_STATUSES,
  PENALTY_DECISIONS,
  COST_LINE_TYPES,
  FIXED_STAGES,
  perms,
  capabilities,
  orderActions,
  dateOnly,
  isoDate,
  slashDate,
  addDays,
  resolveDueDate,
  dueState,
  counters,
  maskOrder,
  validateStageSelections,
  stageActions,
  stageApprovalDecision,
  penaltyTargetMonth,
  clientSearchTerm,
  creationNotifications,
  bearerNotification,
  penaltyNotification,
};
