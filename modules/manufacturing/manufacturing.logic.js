// ============================================================
// Phase C — منطق التصنيع النقي (بلا قاعدة بيانات): مرآة قواعد بلازور
// ProductionPlanPage.razor وProductionStageScheduleService.cs
// وProductionStageImageService.cs. كل دالة هنا قابلة للاختبار وحدها،
// والاستعلامات/المتحكم يطبقانها على الصفوف الفعلية.
// لا أسعار ولا تكاليف في أي مخرج من هذه الوحدة إطلاقًا.
// ============================================================

const policy = require('../../shared/authorization.policy');

const FORM_PLANS = 'factory/production-plans';

// ─── تواريخ ──────────────────────────────────────────────────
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

function isoDateTime(value) {
  if (value == null || value === '') return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

// صيغة بلازور في الإشعارات: yyyy/MM/dd
function slashDate(value) {
  const iso = isoDate(value);
  return iso ? iso.replace(/-/g, '/') : '';
}

function addDays(value, days) {
  const d = dateOnly(value);
  if (!d) return null;
  return new Date(d.getTime() + days * 86400000);
}

// InclusiveDays في بلازور: اليومان شاملان.
function inclusiveDays(start, end) {
  const s = dateOnly(start);
  const e = dateOnly(end);
  if (!s || !e) return 0;
  return Math.round((e.getTime() - s.getTime()) / 86400000) + 1;
}

function orderCode(executionOrderId) {
  return `EXE-${String(Number(executionOrderId) || 0).padStart(5, '0')}`;
}

// ─── أنواع المراحل والصور ────────────────────────────────────
// ProductionStageImageService.IsCarpentryStage / IsQualityProvaStage / KindForStage
function isCarpentryStage(stage) {
  return String(stage?.stageKind || '').toLowerCase() === 'carpentry'
    || String(stage?.stageName || '').trim() === 'نجارة';
}

function isQualityProvaStage(stage) {
  return String(stage?.stageName || '').includes('بروفا');
}

function imageKindForStage(stage) {
  if (isCarpentryStage(stage)) return 'Carpentry';
  if (isQualityProvaStage(stage)) return 'Final';
  return 'Stage';
}

const SUB_STAGE_NAMES = {
  BedroomDining: 'نوم وسفرة',
  Salon: 'صالونات وأنتريهات',
};

function subStageName(typeCode) {
  return SUB_STAGE_NAMES[typeCode] || typeCode;
}

// ─── حالة المرحلة والاعتمادات ────────────────────────────────
// FullyClosed / AwaitingApproval في صفحة الخطة: منتهية + الاعتمادات
// الأربعة (الجودة، مدير الإنتاج، مدير المصنع، مهندس التنفيذ) بأي ترتيب.
function approvalsOf(stage) {
  const part = (done, by, at) => ({ done: Boolean(done), by: by || null, at: isoDateTime(at) });
  return {
    worker: part(stage.status === 'Done', stage.workerName, stage.actualEnd),
    factory: part(stage.factoryApprovedAt, stage.factoryApprovedBy, stage.factoryApprovedAt),
    production: part(stage.productionApprovedAt, stage.productionApprovedBy, stage.productionApprovedAt),
    execution: part(stage.executionApprovedAt, stage.executionApprovedBy, stage.executionApprovedAt),
    quality: part(stage.qualityStatus === 'Approved', stage.qualityBy, stage.qualityAt),
  };
}

function fullyClosed(stage) {
  return stage.status === 'Done'
    && stage.qualityStatus === 'Approved'
    && Boolean(stage.productionApprovedAt)
    && Boolean(stage.factoryApprovedAt)
    && Boolean(stage.executionApprovedAt);
}

function awaitingApproval(stage) {
  return stage.status === 'Done' && !fullyClosed(stage);
}

function isLate(stage, today = new Date()) {
  return stage.status === 'Started'
    && Boolean(stage.plannedEnd)
    && dateOnly(stage.plannedEnd) < dateOnly(today);
}

// StateOf في متابعة المراحل (خطة القسم).
function deptStateOf(stage, today = new Date()) {
  if (isLate(stage, today)) return 'late';
  if (stage.status === 'Started') return 'running';
  if (fullyClosed(stage)) return 'done';
  if (stage.status === 'Done') return 'waiting';
  return 'upcoming';
}

// ─── بوابات الإجراءات على مرحلة ──────────────────────────────
// ctx: { auth, planStatus, isExecutionSeat, hasPendingDateRequest,
//        canViewPlan, canEditMaterialsStage }
// الأزرار في بطاقة المرحلة (ProductionPlanPage.razor:519-590) مرآةً،
// مع فرقين مقصودين للعقد: الإنهاء لمسؤول المرحلة نفسه أيضًا (لا يوجد
// مسار بدء في العقد)، وطلب تغيير التاريخ لكل من يرى الخطة المحفوظة.
function stageActions(stage, ctx) {
  const { auth } = ctx;
  const me = Number(auth?.userId) || 0;
  const saved = ctx.planStatus === 'Saved';
  const done = stage.status === 'Done';
  const isWorker = me > 0 && Number(stage.workerUserId) === me;
  const isQuality = me > 0 && Number(stage.qualityUserId) === me;
  return {
    canComplete: saved && !done
      && (isWorker || policy.manufacturing.canMove(auth)),
    canApproveFactory: saved && done && !stage.factoryApprovedAt
      && policy.manufacturing.canApproveFactory(auth),
    canApproveProduction: saved && done && !stage.productionApprovedAt
      && policy.manufacturing.canApproveProduction(auth),
    canApproveExecution: saved && done && !stage.executionApprovedAt
      && Boolean(ctx.isExecutionSeat),
    // الجودة للمعيّن وحده، أو بدلًا عنها لمدير المصنع/مسؤول الإنتاج؛
    // ولا يجمع مسؤول المرحلة بين التنفيذ والجودة.
    canApproveQuality: saved && done && stage.qualityStatus !== 'Approved'
      && !isWorker
      && (isQuality || policy.manufacturing.canSubstituteQuality(auth)),
    canUploadImage: policy.roles.admin(auth) || isWorker,
    canRequestDateChange: saved && Boolean(ctx.canViewPlan)
      && !ctx.hasPendingDateRequest,
    canEditMaterials: Boolean(ctx.canEditMaterialsStage),
  };
}

// قرار اعتماد واحد: { ok } أو { ok:false, status, message } بنصوص
// خدمة متابعة المراحل في بلازور (ProductionStageScheduleService).
function approvalDecision(kind, stage, ctx) {
  const { auth } = ctx;
  const me = Number(auth?.userId) || 0;
  const isWorker = me > 0 && Number(stage.workerUserId) === me;
  const isQuality = me > 0 && Number(stage.qualityUserId) === me;
  if (stage.status !== 'Done') {
    return { ok: false, status: 409, message: 'المرحلة ليست منتهية.' };
  }
  switch (kind) {
    case 'factory':
      if (!policy.manufacturing.canApproveFactory(auth)) {
        return { ok: false, status: 403, message: 'اعتماد مدير المصنع لصاحب الدور فقط.' };
      }
      if (stage.factoryApprovedAt) {
        return { ok: false, status: 409, message: 'اعتماد مدير المصنع مسجّل.' };
      }
      return { ok: true };
    case 'production':
      if (!policy.manufacturing.canApproveProduction(auth)) {
        return { ok: false, status: 403, message: 'اعتماد مدير الإنتاج لصاحب الدور فقط.' };
      }
      if (stage.productionApprovedAt) {
        return { ok: false, status: 409, message: 'اعتماد مدير الإنتاج مسجّل.' };
      }
      return { ok: true };
    case 'execution':
      if (!ctx.isExecutionSeat) {
        return { ok: false, status: 403, message: 'اعتماد مهندس التنفيذ لصاحب مقعد التنفيذ على هذا الأمر فقط.' };
      }
      if (stage.executionApprovedAt) {
        return { ok: false, status: 409, message: 'اعتماد مهندس التنفيذ مسجّل.' };
      }
      return { ok: true };
    case 'quality': {
      if (stage.qualityStatus === 'Approved') {
        return { ok: false, status: 409, message: 'الجودة معتمدة بالفعل.' };
      }
      if (isWorker) {
        return { ok: false, status: 403, message: 'لا يجمع مسؤول المرحلة بين التنفيذ واعتماد جودتها.' };
      }
      if (isQuality) return { ok: true, substitute: false };
      if (policy.manufacturing.canSubstituteQuality(auth)) {
        return { ok: true, substitute: true };
      }
      return { ok: false, status: 403, message: 'اعتماد الجودة لمسؤول الجودة المعيّن فقط.' };
    }
    default:
      return { ok: false, status: 400, message: 'نوع الاعتماد غير معروف.' };
  }
}

// قرار إنهاء المرحلة (FinishStage + StartStage في بلازور، وبوابة
// مسؤول المرحلة نفسه من العقد).
function completeDecision(stage, ctx) {
  const { auth } = ctx;
  const me = Number(auth?.userId) || 0;
  const isWorker = me > 0 && Number(stage.workerUserId) === me;
  if (ctx.planStatus !== 'Saved') {
    return { ok: false, status: 409, message: 'الخطة غير محفوظة بعد.' };
  }
  if (!isWorker && !policy.manufacturing.canMove(auth)) {
    return { ok: false, status: 403, message: 'إنهاء المرحلة لمسؤولها نفسه أو لإدارة المصنع والإنتاج.' };
  }
  if (stage.status === 'Done') {
    return { ok: false, status: 409, message: 'المرحلة منتهية بالفعل.' };
  }
  if (!(Number(stage.qualityUserId) > 0)) {
    return { ok: false, status: 409, message: 'حدد مسؤول الجودة قبل إنهاء المرحلة.' };
  }
  if (stage.status !== 'Started') {
    // لم تبدأ بعد: شروط البدء في بلازور قبل الإنهاء المباشر.
    if (!stage.plannedStart || !stage.plannedEnd) {
      return { ok: false, status: 409, message: 'المرحلة بلا مدد. مسئولها يكتب البداية والنهاية قبل البدء.' };
    }
    if (!(Number(stage.workerUserId) > 0)) {
      return { ok: false, status: 409, message: 'حدد موظف المرحلة ومسؤول الجودة قبل البدء.' };
    }
  }
  return { ok: true };
}

// ─── تواريخ المراحل ──────────────────────────────────────────
// DatesFit في صفحة الخطة: النهاية لا تسبق البداية، ولا تتجاوز تاريخ
// التنفيذ إلا للنجارة.
function datesFit(stage, start, end, dueDate) {
  const s = dateOnly(start);
  const e = dateOnly(end);
  if (!s || !e) return { ok: false, message: 'أدخل البداية الجديدة والنهاية الجديدة وسبب التغيير.' };
  if (e < s) return { ok: false, message: 'تاريخ النهاية لا يسبق تاريخ البداية.' };
  const due = dateOnly(dueDate);
  if (due && e > due && !isCarpentryStage(stage)) {
    return { ok: false, message: `تاريخ النهاية يتجاوز تاريخ التنفيذ ${slashDate(due)}.` };
  }
  return { ok: true };
}

// CascadeDependentsAsync: المراحل المرتبطة بطريقة بدء (بعد/مع مرحلة)
// تتحرك محترمة طريقتها، واليدوية لا تُحرَّك قسرًا. تُرجع المراحل
// المتغيرة بتواريخها الجديدة (نسخ، لا تعديل على المدخلات).
function cascadeDependents(stages, startModes) {
  const byId = new Map(stages.map((s) => [Number(s.stageId), { ...s }]));
  const changed = new Map();
  const modeOf = (id) => startModes.get(Number(id));
  for (let pass = 0; pass < stages.length; pass += 1) {
    let moved = false;
    for (const stage of byId.values()) {
      const mode = modeOf(stage.stageId);
      if (!mode || (mode.mode !== 'After' && mode.mode !== 'With')
        || !(Number(mode.refStageId) > 0)) continue;
      const reference = byId.get(Number(mode.refStageId));
      if (!reference) continue;
      let start = null;
      if (mode.mode === 'With') {
        start = dateOnly(reference.plannedStart);
      } else {
        const ends = [...byId.values()]
          .filter((x) => Number(x.stageId) === Number(reference.stageId)
            || (modeOf(x.stageId)?.mode === 'With'
              && Number(modeOf(x.stageId)?.refStageId) === Number(reference.stageId)))
          .map((x) => dateOnly(x.plannedEnd));
        start = ends.length > 0 && ends.every(Boolean)
          ? addDays(new Date(Math.max(...ends.map((d) => d.getTime()))), 1)
          : null;
      }
      if (!start) {
        if (stage.plannedStart || stage.plannedEnd) {
          stage.plannedStart = null;
          stage.plannedEnd = null;
          changed.set(Number(stage.stageId), stage);
          moved = true;
        }
        continue;
      }
      const days = Number(stage.durationDays) > 0
        ? Number(stage.durationDays)
        : inclusiveDays(stage.plannedStart, stage.plannedEnd);
      if (days <= 0) continue;
      const end = addDays(start, days - 1);
      if (isoDate(stage.plannedStart) === isoDate(start)
        && isoDate(stage.plannedEnd) === isoDate(end)) continue;
      stage.plannedStart = start;
      stage.plannedEnd = end;
      stage.durationDays = days;
      changed.set(Number(stage.stageId), stage);
      moved = true;
    }
    if (!moved) break;
  }
  return [...changed.values()];
}

// ShiftFollowersAsync: تابعو النجارة عبر الاعتماديات ينزاحون بفرق
// نهايتها، ما لم يبدأوا فعليًا.
function shiftFollowers(stages, dependencies, carpentryStageId, oldEnd, newEnd) {
  const oldD = dateOnly(oldEnd);
  const newD = dateOnly(newEnd);
  if (!oldD || !newD) return [];
  const delta = Math.round((newD.getTime() - oldD.getTime()) / 86400000);
  if (delta === 0) return [];
  const followers = new Set();
  const queue = [Number(carpentryStageId)];
  while (queue.length > 0) {
    const id = queue.shift();
    for (const dep of dependencies) {
      if (Number(dep.dependsOnStageId) === id && !followers.has(Number(dep.stageId))) {
        followers.add(Number(dep.stageId));
        queue.push(Number(dep.stageId));
      }
    }
  }
  const result = [];
  for (const stage of stages) {
    if (!followers.has(Number(stage.stageId))) continue;
    if (stage.actualStart || stage.status === 'Started' || stage.status === 'Done') continue;
    if (!stage.plannedStart || !stage.plannedEnd) continue;
    const plannedStart = addDays(stage.plannedStart, delta);
    const plannedEnd = addDays(stage.plannedEnd, delta);
    result.push({
      ...stage,
      plannedStart,
      plannedEnd,
      durationDays: inclusiveDays(plannedStart, plannedEnd),
    });
  }
  return result;
}

// ─── الخامات المتوقعة ────────────────────────────────────────
// CanSeeMaterials / CanEditMaterial في صفحة الخطة، وبوابة العقد
// للإضافة على مرحلة: مسؤول المرحلة أو مخطط الخطة أو الأدمن
// (canEditPlan يشمل الأدمن ومدير الإنتاج ومسؤول الإنتاج).
function canSeeMaterials(auth, ctx) {
  const me = Number(auth?.userId) || 0;
  return policy.manufacturing.canEditPlan(auth)
    || ctx.myInviteStatus === 'Approved'
    || (me > 0 && ctx.stageWorkerUserIds.includes(me));
}

function canEditStageMaterials(auth, stage) {
  const me = Number(auth?.userId) || 0;
  return policy.manufacturing.canEditPlan(auth)
    || (me > 0 && Number(stage?.workerUserId) === me);
}

function canEditMaterial(auth, material, stage) {
  const me = Number(auth?.userId) || 0;
  return policy.manufacturing.canEditPlan(auth)
    || (me > 0 && Number(material?.ownerUserId) === me)
    || (me > 0 && Number(stage?.workerUserId) === me);
}

// ─── رؤية الخطة ──────────────────────────────────────────────
// ctx: { isAttendee, isStageWorkerOrQuality, isExecutionSeat,
//        isDesignSeat, isPeerReviewer }
function canViewPlan(auth, ctx) {
  return policy.manufacturing.canViewAllPlans(auth)
    || Boolean(ctx.isAttendee)
    || Boolean(ctx.isStageWorkerOrQuality)
    || Boolean(ctx.isExecutionSeat)
    || Boolean(ctx.isDesignSeat)
    || Boolean(ctx.isPeerReviewer);
}

function isPersonallyInvolved(ctx) {
  return Boolean(ctx.isAttendee)
    || Boolean(ctx.isStageWorkerOrQuality)
    || Boolean(ctx.isExecutionSeat)
    || Boolean(ctx.isDesignSeat);
}

// ─── خانات الصور ─────────────────────────────────────────────
// خانة بلازور = منتج + مكوّن/قطعة؛ slotKey في العقد يرمّزها نصًا.
function slotKeyOf(productId, componentId) {
  return `${Number(productId)}:${componentId == null ? '' : Number(componentId)}`;
}

function parseSlotKey(slotKey) {
  const match = /^(\d+):(\d*)$/.exec(String(slotKey || '').trim());
  if (!match) return null;
  const productId = Number(match[1]);
  const componentId = match[2] === '' ? null : Number(match[2]);
  if (!(productId > 0) || (componentId != null && !(componentId > 0))) return null;
  return { productId, componentId };
}

const IMAGE_TYPES = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

// ContentMatchesType في خدمة الصور: البصمة تطابق الامتداد.
function contentMatchesType(buffer, ext) {
  if (!buffer || buffer.length < 12) return false;
  switch (String(ext || '').toLowerCase()) {
    case '.jpg':
    case '.jpeg':
      return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    case '.png':
      return buffer[0] === 0x89 && buffer[1] === 0x50
        && buffer[2] === 0x4e && buffer[3] === 0x47;
    case '.webp':
      return buffer[0] === 0x52 && buffer[1] === 0x49
        && buffer[2] === 0x46 && buffer[3] === 0x46
        && buffer[8] === 0x57 && buffer[9] === 0x45
        && buffer[10] === 0x42 && buffer[11] === 0x50;
    default:
      return false;
  }
}

// ─── إشعارات (نصوص بلازور حرفيًا) ────────────────────────────
// كل إشعار: { title, message, targets: [دور أو اسم مستخدم],
// formName, relatedTable, relatedId } ويُرسل بـ createNotificationSmart
// (صف + دفع، ويتخطى المنشئ نفسه كما في بلازور).
function notifyFinishStage({ executionOrderId, stageName, qualityUsername, executionUsernames }) {
  const number = orderCode(executionOrderId);
  const message = `${number}: مرحلة ${stageName} انتهت وتنتظر الاعتمادات الأربعة بأي ترتيب: الجودة، مدير الإنتاج، مدير المصنع، مهندس التنفيذ.`;
  const list = [];
  if (qualityUsername) {
    list.push({
      title: 'اعتماد جودة', message, targets: [qualityUsername],
      formName: FORM_PLANS, relatedTable: 'ExecutionOrders', relatedId: executionOrderId,
    });
  }
  list.push({
    title: 'اعتماد المديرين', message,
    targets: ['ProductionManager', 'FactoryManager'],
    formName: FORM_PLANS, relatedTable: 'ProductionStages', relatedId: null,
  });
  for (const username of executionUsernames || []) {
    list.push({
      title: 'اعتماد مهندس التنفيذ',
      message: `${number}: مرحلة ${stageName} انتهت وتنتظر اعتمادك ضمن الاعتمادات الأربعة.`,
      targets: [username],
      formName: FORM_PLANS, relatedTable: 'ProductionStages', relatedId: null,
    });
  }
  return list;
}

function notifyQualityApproved({ executionOrderId, stageName }) {
  const number = orderCode(executionOrderId);
  return [{
    title: 'اعتماد المديرين',
    message: `${number}: جودة مرحلة ${stageName} اعتمدت. باقي اعتماد مدير الإنتاج ومدير المصنع.`,
    targets: ['ProductionManager', 'FactoryManager'],
    formName: FORM_PLANS, relatedTable: 'ProductionStages', relatedId: null,
  }];
}

// إشعارا الصور عند الاعتماد والإنهاء (ProductionStageImageService):
// التحصيل للمبيعات ومديرها والمحاسب ومدير الحسابات، والتسليم عند
// الجودة-البروفا لمسؤول التسليمات ومدير الإنتاج ومدير المصنع.
function imageNotices({ kind, clientName, invoiceNumber, executionOrderId }) {
  if (kind !== 'Carpentry' && kind !== 'Final') return [];
  const invoiceText = invoiceNumber ? ` · فاتورة ${invoiceNumber}` : '';
  const orderText = orderCode(executionOrderId);
  const list = [{
    noticeKind: 'Collection',
    title: kind === 'Carpentry' ? 'صور مرحلة النجارة' : 'صور المنتج النهائي',
    message: kind === 'Carpentry'
      ? `تم إرفاق صور مرحلة النجارة، برجاء متابعة العميل للتحصيل. العميل ${clientName}${invoiceText} · أمر تنفيذ ${orderText}.`
      : `تم إرفاق صور المنتج النهائي، برجاء متابعة العميل للتحصيل. العميل ${clientName}${invoiceText} · أمر تنفيذ ${orderText}.`,
    targets: ['Sales', 'SalesManager', 'Account', 'AccountManager'],
    formName: FORM_PLANS, relatedTable: 'ProductionStages', relatedId: executionOrderId,
  }];
  if (kind === 'Final') {
    list.push({
      noticeKind: 'Delivery',
      title: 'متابعة التسليم',
      message: `تم إرفاق صور المنتج النهائي واعتماد مرحلة الجودة-البروفا، برجاء متابعة التسليم. العميل ${clientName}${invoiceText} · أمر تنفيذ ${orderText}.`,
      targets: ['DeliveryOfficer', 'ProductionManager', 'FactoryManager'],
      formName: FORM_PLANS, relatedTable: 'ProductionStages', relatedId: executionOrderId,
    });
  }
  return list;
}

function notifyDateChangeRequest({ executionOrderId, stageName, oldStart, oldEnd, newStart, newEnd, reason }) {
  const number = orderCode(executionOrderId);
  return [{
    title: 'طلب تغيير تاريخ',
    message: `${number}: طلب تغيير ${stageName} من ${slashDate(oldStart)}–${slashDate(oldEnd)} إلى ${slashDate(newStart)}–${slashDate(newEnd)}. السبب: ${reason}. التاريخ الحالي ساري حتى الموافقة.`,
    targets: ['ProductionManager', 'Admin', 'FactoryManager'],
    formName: FORM_PLANS, relatedTable: 'ExecutionOrders', relatedId: executionOrderId,
  }];
}

function notifyDateChangeDecision({ executionOrderId, stageName, approve, requestedBy }) {
  const number = orderCode(executionOrderId);
  const decision = approve
    ? 'تمت الموافقة وتحدّث تاريخ المرحلة.'
    : 'رُفض الطلب. التاريخ القديم ما زال ساريًا.';
  const targets = [];
  if (requestedBy) targets.push(requestedBy);
  targets.push('FactoryManager', 'ProductionManager', 'Admin');
  return [{
    title: 'تغيير تاريخ المرحلة',
    message: `${number}: ${stageName} — ${decision}`,
    targets,
    formName: FORM_PLANS, relatedTable: 'ExecutionOrders', relatedId: executionOrderId,
  }];
}

function notifyMeetingDecision({ employeeName, clientName, approve, creatorUsername }) {
  if (!creatorUsername) return [];
  return [{
    title: approve ? 'موافقة على الدعوة' : 'رفض الدعوة',
    message: approve
      ? `${employeeName} وافق على دعوة اجتماع خطة ${clientName}.`
      : `${employeeName} رفض دعوة اجتماع خطة ${clientName}.`,
    targets: [creatorUsername],
    formName: FORM_PLANS, relatedTable: 'ExecutionOrders', relatedId: null,
  }];
}

function notifyMeetingApprovedWorkers({ executionOrderId, dueDate, stages }) {
  const number = orderCode(executionOrderId);
  return (stages || [])
    .filter((s) => s.workerUsername)
    .map((s) => ({
      title: 'تحديد مدد المرحلة',
      message: `${number}: الاجتماع وافق. اكتب بداية ونهاية مرحلة ${s.stageName}. السقف ${slashDate(dueDate)}.`,
      targets: [s.workerUsername],
      formName: FORM_PLANS, relatedTable: 'ExecutionOrders', relatedId: executionOrderId,
    }));
}

function notifyMaterialRegistered({ executionOrderId, materialName, clientName, ownerUsername }) {
  if (!ownerUsername) return [];
  return [{
    title: 'خامة متوقعة',
    message: `${orderCode(executionOrderId)}: سُجّلت خامة متوقعة «${materialName}» باسمك في خطة ${clientName}.`,
    targets: [ownerUsername],
    formName: FORM_PLANS, relatedTable: 'ExecutionOrders', relatedId: executionOrderId,
  }];
}

// تعديل/حذف خامة بيد غير صاحبها: لا نص في بلازور (لا إشعار هناك)،
// فنص رسمي جديد بقرار العقد أن يُشعَر الصاحب.
function notifyMaterialChanged({ executionOrderId, materialName, stageName, clientName, ownerUsername, actorName, deleted }) {
  if (!ownerUsername) return [];
  const verb = deleted ? 'حذف' : 'عدّل';
  return [{
    title: 'خامة متوقعة',
    message: `${orderCode(executionOrderId)}: ${verb} ${actorName} الخامة المتوقعة «${materialName}» في مرحلة ${stageName} بخطة ${clientName}.`,
    targets: [ownerUsername],
    formName: FORM_PLANS, relatedTable: 'ExecutionOrders', relatedId: executionOrderId,
  }];
}

// DaysPhrase في بلازور: يوم واحد، يومان، 3-10 أيام، 11 فأكثر يومًا.
function daysPhrase(days) {
  if (days === 1) return 'يوم واحد';
  if (days === 2) return 'يومان';
  return `${days} ${days >= 3 && days <= 10 ? 'أيام' : 'يومًا'}`;
}

// تجاوز الحد الأقصى للمرحلة: تنبيه الأدمن وحده، ولا يمنع الحفظ.
function notifyStandardOverrun({ executionOrderId, stageName, enteredDays, limitDays, stageId }) {
  if (!(enteredDays > 0) || !(limitDays > 0) || enteredDays <= limitDays) return [];
  return [{
    title: 'تجاوز الحد الأقصى للمرحلة',
    message: `${orderCode(executionOrderId)}: مرحلة ${stageName} مدتها المدخلة ${daysPhrase(enteredDays)} وتتجاوز حدها الأقصى (${daysPhrase(limitDays)}).`,
    targets: ['Admin'],
    formName: FORM_PLANS, relatedTable: 'ProductionStages', relatedId: stageId,
  }];
}

// ─── العينة ──────────────────────────────────────────────────
// SampleStatusText في صفحة الخطة (آخر دفعة قشرة ودهان).
function sampleStatusText(batch, today = new Date()) {
  if (!batch) return 'لم تُرسل العينات.';
  const expired = batch.status === 'Pending'
    && dateOnly(today) > dateOnly(batch.dueAt);
  switch (batch.status) {
    case 'Approved':
      return `اعتمد العميل العينتين في ${slashDate(batch.decidedAt)}.`;
    case 'Rejected':
      return `رفض العميل العينتين في ${slashDate(batch.decidedAt)}. يلزم إرسال جديد للعينتين معًا.`;
    case 'Released':
      return `انتهت مهلة الرد، وتقررت المتابعة في ${slashDate(batch.decidedAt)}.`;
    default:
      return expired
        ? `أُرسلت العينتان في ${slashDate(batch.sentAt)}، وانتهت مهلة الرد في ${slashDate(batch.dueAt)}.`
        : `أُرسلت العينتان معًا في ${slashDate(batch.sentAt)}. آخر موعد للرد ${slashDate(batch.dueAt)}.`;
  }
}

// المرحلة الجارية في قائمة الخطط: جارية، ثم بانتظار الاعتماد،
// ثم أول قادمة — بترتيب المراحل.
function currentStageName(stages) {
  const ordered = [...stages].sort(
    (a, b) => (a.sortOrder - b.sortOrder) || (a.stageId - b.stageId),
  );
  const current = ordered.find((s) => s.status === 'Started')
    || ordered.find((s) => awaitingApproval(s))
    || ordered.find((s) => s.status !== 'Done');
  return current ? current.stageName : null;
}

module.exports = {
  FORM_PLANS,
  dateOnly,
  isoDate,
  isoDateTime,
  slashDate,
  addDays,
  inclusiveDays,
  orderCode,
  isCarpentryStage,
  isQualityProvaStage,
  imageKindForStage,
  subStageName,
  approvalsOf,
  fullyClosed,
  awaitingApproval,
  isLate,
  deptStateOf,
  stageActions,
  approvalDecision,
  completeDecision,
  datesFit,
  cascadeDependents,
  shiftFollowers,
  canSeeMaterials,
  canEditStageMaterials,
  canEditMaterial,
  canViewPlan,
  isPersonallyInvolved,
  slotKeyOf,
  parseSlotKey,
  IMAGE_TYPES,
  contentMatchesType,
  notifyFinishStage,
  notifyQualityApproved,
  imageNotices,
  notifyDateChangeRequest,
  notifyDateChangeDecision,
  notifyMeetingDecision,
  notifyMeetingApprovedWorkers,
  notifyMaterialRegistered,
  notifyMaterialChanged,
  daysPhrase,
  notifyStandardOverrun,
  sampleStatusText,
  currentStageName,
};
