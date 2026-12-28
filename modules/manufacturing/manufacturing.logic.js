// ============================================================
// Phase C — منطق التصنيع النقي (بلا قاعدة بيانات): مرآة قواعد بلازور
// ProductionPlanPage.razor وProductionStageScheduleService.cs
// وProductionStageImageService.cs. كل دالة هنا قابلة للاختبار وحدها،
// والاستعلامات/المتحكم يطبقانها على الصفوف الفعلية.
// لا أسعار ولا تكاليف في أي مخرج من هذه الوحدة إطلاقًا.
// ============================================================

const policy = require('../../shared/authorization.policy');

const FORM_PLANS = 'factory/production-plans';
const FORM_MAINTENANCE_PLANS = 'factory/maintenance-plans';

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

// ─── نوع الخطة: إنتاج أو صيانة ───────────────────────────────
// خطة الصيانة في جدول الخطط نفسه (PlanKind = Maintenance) مرتبطة
// بأمر صيانة، بلا أمر تنفيذ ولا فاتورة وهمية (ExecutionOrderId = 0
// في قاعدة البيانات، ويُعرض null في العقد حتى لا يُقرأ أمرًا حقيقيًا).
function isMaintenancePlan(row) {
  return String(row?.planKind || '').toLowerCase() === 'maintenance'
    || Number(row?.maintenanceId) > 0;
}

function maintenanceLabel(maintenanceId) {
  return Number(maintenanceId) > 0 ? `صيانة #${Number(maintenanceId)}` : 'صيانة';
}

// رقم الخطة كما في بلازور: EXE-00092 للإنتاج و«صيانة #2» للصيانة.
function planNumber(row) {
  return isMaintenancePlan(row)
    ? maintenanceLabel(row.maintenanceId)
    : orderCode(row?.executionOrderId);
}

// متحمّل تكلفة الصيانة باسمه فقط — لا مبالغ في هذه الوحدة إطلاقًا.
function costBearerName(costBearer) {
  if (costBearer === 'Company') return 'على الشركة';
  if (costBearer === 'Client') return 'على العميل';
  return null;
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

// «أُنجزت» مرحلة = انتهت واكتملت اعتماداتها كلها. الإنتاج أربعة
// (الجودة، مدير الإنتاج، مدير المصنع، مهندس التنفيذ)، والصيانة
// ثلاثة بلا مهندس تنفيذ (ProductionStageStatusRules.IsFullyApproved).
function fullyClosed(stage, isMaintenance = false) {
  return stage.status === 'Done'
    && stage.qualityStatus === 'Approved'
    && Boolean(stage.productionApprovedAt)
    && Boolean(stage.factoryApprovedAt)
    && (isMaintenance || Boolean(stage.executionApprovedAt));
}

function awaitingApproval(stage, isMaintenance = false) {
  return stage.status === 'Done' && !fullyClosed(stage, isMaintenance);
}

function awaitingQuality(stage) {
  return stage.status === 'Done' && stage.qualityStatus !== 'Approved';
}

function awaitingManagers(stage, isMaintenance = false) {
  return stage.status === 'Done'
    && (!stage.productionApprovedAt || !stage.factoryApprovedAt
      || (!isMaintenance && !stage.executionApprovedAt));
}

// تعريفات ProductionStageStatusRules الموحدة: الجارية بدأت رسميًا
// أو مرّ بدؤها المخطط ولم تنتهِ، والمتأخرة تجاوزت نهايتها المخطط
// ولم تنتهِ بدأت رسميًا أم لا.
function startedRecorded(stage) {
  return stage.status === 'Started' || Boolean(stage.actualStart);
}

function isRunning(stage, today = new Date()) {
  return stage.status !== 'Done'
    && (startedRecorded(stage)
      || (Boolean(stage.plannedStart)
        && dateOnly(stage.plannedStart) <= dateOnly(today)));
}

function runningUnrecorded(stage, today = new Date()) {
  return isRunning(stage, today) && !startedRecorded(stage);
}

function isLate(stage, today = new Date()) {
  return stage.status !== 'Done'
    && Boolean(stage.plannedEnd)
    && dateOnly(stage.plannedEnd) < dateOnly(today);
}

// StateOf في متابعة المراحل (خطة القسم).
function deptStateOf(stage, today = new Date(), isMaintenance = false) {
  if (isLate(stage, today)) return 'late';
  if (fullyClosed(stage, isMaintenance)) return 'done';
  if (stage.status === 'Done') return 'waiting';
  if (isRunning(stage, today)) return 'running';
  return 'upcoming';
}

// رقم المرحلة الأصلي في العشر الثابتة (الدهان 5 دائمًا ولو اختيرت
// مرحلتان فقط في خطة صيانة).
function stageNumber(stage, positionInPlan) {
  return Number(stage?.sortOrder) > 0 ? Number(stage.sortOrder) : positionInPlan;
}

function completedCount(stages, isMaintenance = false) {
  return (stages || []).filter((s) => fullyClosed(s, isMaintenance)).length;
}

// نسبة تقدّم الخطة الوحيدة في كل الشاشات: المنجز المعتمد ÷ الكل.
function progressPercent(completed, total) {
  return total <= 0 ? 0 : Math.round((completed * 100) / total);
}


// ─── بوابة بدء المرحلة (تسلسل السابقات) ─────────────────────
// مرآة ProductionStageStatusRules.StartBlockers: لا تبدأ مرحلة قبل
// انتهاء سابقاتها واكتمال اعتماداتها. السابقات بالاعتمادات الصريحة
// إن وُجدت، وإلا بطريقة البدء (After سابقتها، With متوازية معها
// فتنتظر سابقاتها هي)، وإلا بكل ما قبلها في الترتيب. الدهان
// والتنجيد متوازيان في الإنتاج فلا ينتظر أحدهما الآخر، وما بعدهما
// ينتظرهما معًا. الصيانة تسلسلية دائمًا بلا توازٍ.
function isPaintStage(stage) {
  return String(stage?.stageName || '').includes('دهان');
}

function isUpholsteryStage(stage) {
  return String(stage?.stageName || '').includes('تنجيد');
}

function startBlockers(stage, planStages, dependencies, startModes, isMaintenance = false) {
  const stages = planStages || [];
  const byId = new Map(stages.map((x) => [Number(x.stageId), x]));
  const ordered = [...stages].sort(
    (a, b) => (a.sortOrder - b.sortOrder) || (a.stageId - b.stageId),
  );
  const depsOf = (id) => {
    if (!dependencies) return null;
    const list = dependencies instanceof Map
      ? dependencies.get(Number(id))
      : dependencies[Number(id)];
    return Array.isArray(list) && list.length > 0 ? list : null;
  };
  const modeOf = (id) => {
    if (!startModes) return null;
    return startModes instanceof Map
      ? startModes.get(Number(id))
      : startModes[Number(id)];
  };

  function directPredecessors(current, seen = new Set()) {
    if (seen.has(Number(current.stageId))) return { ids: new Set(), explicit: false };
    seen.add(Number(current.stageId));
    const deps = depsOf(current.stageId);
    if (deps) {
      return {
        ids: new Set(deps.map(Number).filter(
          (id) => id !== Number(current.stageId) && byId.has(id),
        )),
        explicit: true,
      };
    }
    if (!isMaintenance) {
      const mode = modeOf(current.stageId);
      const refId = Number(mode?.refStageId) || 0;
      if (mode && refId > 0 && byId.has(refId)) {
        if (mode.mode === 'After') return { ids: new Set([refId]), explicit: false };
        if (mode.mode === 'With') {
          return { ids: directPredecessors(byId.get(refId), seen).ids, explicit: false };
        }
      }
    }
    const position = ordered.findIndex(
      (x) => Number(x.stageId) === Number(current.stageId),
    );
    return {
      ids: new Set(ordered.slice(0, Math.max(0, position)).map((x) => Number(x.stageId))),
      explicit: false,
    };
  }

  const direct = directPredecessors(stage);
  // توسعة متعدية: سابقة السابقة تمنع أيضًا.
  const predecessorIds = new Set();
  const stack = [...direct.ids];
  while (stack.length > 0) {
    const id = stack.pop();
    if (id === Number(stage.stageId) || predecessorIds.has(id)) continue;
    predecessorIds.add(id);
    for (const pred of directPredecessors(byId.get(id)).ids) stack.push(pred);
  }

  if (!isMaintenance && !direct.explicit) {
    if (isUpholsteryStage(stage)) {
      for (const id of [...predecessorIds]) {
        if (isPaintStage(byId.get(id))) predecessorIds.delete(id);
      }
    }
    if (!isPaintStage(stage) && !isUpholsteryStage(stage)) {
      for (const pair of ordered) {
        if ((isPaintStage(pair) || isUpholsteryStage(pair))
          && pair.sortOrder < stage.sortOrder) {
          predecessorIds.add(Number(pair.stageId));
        }
      }
    }
  }

  return ordered.filter(
    (x) => predecessorIds.has(Number(x.stageId))
      && !fullyClosed(x, isMaintenance),
  );
}

// سبب منع البدء بصياغة بلازور الواحدة، أو null إن كان البدء مسموحًا.
function startBlockReason(stage, planStages, dependencies, startModes, isMaintenance = false) {
  const blockers = startBlockers(
    stage, planStages, dependencies, startModes, isMaintenance,
  );
  if (blockers.length === 0) return null;
  const first = blockers[0];
  const detail = first.status !== 'Done' ? 'لم تنتهِ بعد'
    : awaitingQuality(first) ? 'انتهت وبانتظار اعتماد الجودة'
      : 'انتهت وبانتظار باقي الاعتمادات';
  const rest = blockers.length > 1
    ? ` وسابقات أخرى لم تُعتمد: ${blockers.slice(1).map((x) => x.stageName).join('، ')}.`
    : '';
  return `لا تبدأ «${stage.stageName}» قبل انتهاء واعتماد «${first.stageName}» (${detail}).${rest}`;
}

// حالة بوابة مرحلة واحدة للعرض: هل يجوز بدؤها الآن من جهة التسلسل،
// وسبب المنع إن وُجد. صلاحية الشخص نفسه في stageActions.
function gateState(stage, planStages, dependencies, startModes, isMaintenance = false) {
  if (stage.status !== 'Pending') {
    return { canStart: false, blockedReason: null, blockers: [] };
  }
  const blockers = startBlockers(
    stage, planStages, dependencies, startModes, isMaintenance,
  );
  return {
    canStart: blockers.length === 0,
    blockedReason: blockers.length === 0 ? null
      : startBlockReason(stage, planStages, dependencies, startModes, isMaintenance),
    blockers: blockers.map((x) => ({ stageId: x.stageId, stageName: x.stageName })),
  };
}

// ─── بوابات الإجراءات على مرحلة ──────────────────────────────
// ctx: { auth, planStatus, isExecutionSeat, hasPendingDateRequest,
//        canViewPlan, canEditMaterialsStage, isMaintenance, blockedReason }
// الأزرار في بطاقة المرحلة مرآةً لبلازور: «بدء» و«إنهاء» و«إبلاغ
// بتعذر» لمسؤول المرحلة نفسه أو الأدمن ومديري المصنع والإنتاج،
// والاعتمادات ببواباتها، وطلب تغيير التاريخ للإنتاج وحده (الصيانة
// بلا طلبات تاريخ في بلازور).
function stageActions(stage, ctx) {
  const { auth } = ctx;
  const me = Number(auth?.userId) || 0;
  const saved = ctx.planStatus === 'Saved';
  const done = stage.status === 'Done';
  const isMaintenance = Boolean(ctx.isMaintenance);
  const isWorker = me > 0 && Number(stage.workerUserId) === me;
  const isQuality = me > 0 && Number(stage.qualityUserId) === me;
  const canMove = isWorker || policy.manufacturing.canMove(auth);
  const blockedReason = ctx.blockedReason || null;
  return {
    // «بدء»: مسؤول المرحلة نفسه أو الأدمن ومديرا المصنع والإنتاج،
    // على خطة محفوظة ومرحلة بانتظار البدء وبوابة سابقات مفتوحة.
    canStart: saved && stage.status === 'Pending' && canMove && !blockedReason,
    blockedReason: stage.status === 'Pending' ? blockedReason : null,
    // «إنهاء»: الجارية فقط، وبنفس بوابة التحريك.
    canComplete: saved && stage.status === 'Started' && canMove,
    // «إبلاغ بتعذر»: بنفس بوابة التحريك على خطة محفوظة.
    canReportUnable: saved && canMove,
    // اعتمادا المديرين: في الإنتاج لصاحب الدور وحده، وفي الصيانة
    // لصاحب الدور أو الأدمن (MaintenanceStagePlanService).
    canApproveFactory: saved && done && !stage.factoryApprovedAt
      && (policy.manufacturing.canApproveFactory(auth)
        || (isMaintenance && policy.roles.admin(auth))),
    canApproveProduction: saved && done && !stage.productionApprovedAt
      && (policy.manufacturing.canApproveProduction(auth)
        || (isMaintenance && policy.roles.admin(auth))),
    // لا اعتماد مهندس تنفيذ على خطة الصيانة إطلاقًا.
    canApproveExecution: !isMaintenance && saved && done
      && !stage.executionApprovedAt && Boolean(ctx.isExecutionSeat),
    // الجودة للمعيّن وحده، أو بدلًا عنها لمدير المصنع/مسؤول الإنتاج؛
    // ولا يجمع مسؤول المرحلة بين التنفيذ والجودة.
    canApproveQuality: saved && done && stage.qualityStatus !== 'Approved'
      && !isWorker
      && (isQuality || policy.manufacturing.canSubstituteQuality(auth)),
    canUploadImage: policy.roles.admin(auth) || isWorker,
    canRequestDateChange: !isMaintenance && saved && Boolean(ctx.canViewPlan)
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
  const isMaintenance = Boolean(ctx.isMaintenance);
  if (isMaintenance && kind === 'execution') {
    return { ok: false, status: 403, message: 'لا اعتماد مهندس تنفيذ على خطة الصيانة.' };
  }
  switch (kind) {
    case 'factory':
      if (!policy.manufacturing.canApproveFactory(auth)
        && !(isMaintenance && policy.roles.admin(auth))) {
        return { ok: false, status: 403, message: 'اعتماد مدير المصنع لصاحب الدور فقط.' };
      }
      if (stage.factoryApprovedAt) {
        return { ok: false, status: 409, message: 'اعتماد مدير المصنع مسجّل.' };
      }
      return { ok: true };
    case 'production':
      if (!policy.manufacturing.canApproveProduction(auth)
        && !(isMaintenance && policy.roles.admin(auth))) {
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

// قرار بدء المرحلة (StartStage في صفحة الخطة وStartStageAsync في
// خدمة الصيانة): مسؤولها نفسه أو الأدمن ومديرا المصنع والإنتاج،
// بمواعيد ومسؤول جودة وبوابة سابقات مفتوحة يعيد الخادم فحصها.
function startDecision(stage, ctx) {
  const { auth } = ctx;
  const me = Number(auth?.userId) || 0;
  const isWorker = me > 0 && Number(stage.workerUserId) === me;
  const isMaintenance = Boolean(ctx.isMaintenance);
  if (ctx.planStatus !== 'Saved') {
    return { ok: false, status: 409, message: 'الخطة غير محفوظة بعد.' };
  }
  if (!isWorker && !policy.manufacturing.canMove(auth)) {
    return { ok: false, status: 403, message: 'بدء المرحلة لمسؤولها أو مدير الإنتاج أو مدير المصنع.' };
  }
  if (stage.status !== 'Pending') {
    return { ok: false, status: 409, message: 'المرحلة ليست بانتظار البدء.' };
  }
  if (!stage.plannedStart || !stage.plannedEnd) {
    return {
      ok: false,
      status: 409,
      message: isMaintenance
        ? 'حدّد تاريخي بداية المرحلة ونهايتها قبل البدء.'
        : 'المرحلة بلا مدد. مسئولها يكتب البداية والنهاية قبل البدء.',
    };
  }
  if (!(Number(stage.qualityUserId) > 0)
    || (!isMaintenance && !(Number(stage.workerUserId) > 0))) {
    return {
      ok: false,
      status: 409,
      message: isMaintenance
        ? 'حدّد مسؤول الجودة قبل البدء.'
        : 'حدد موظف المرحلة ومسؤول الجودة قبل البدء.',
    };
  }
  if (ctx.blockedReason) {
    return { ok: false, status: 409, message: ctx.blockedReason };
  }
  return { ok: true };
}

// قرار إنهاء المرحلة (FinishStage وFinishStageAsync): الجارية فقط،
// لمسؤولها نفسه أو الأدمن ومديري المصنع والإنتاج، وبلا مسؤول جودة
// لا إنهاء.
function completeDecision(stage, ctx) {
  const { auth } = ctx;
  const me = Number(auth?.userId) || 0;
  const isWorker = me > 0 && Number(stage.workerUserId) === me;
  const isMaintenance = Boolean(ctx.isMaintenance);
  if (ctx.planStatus !== 'Saved') {
    return { ok: false, status: 409, message: 'الخطة غير محفوظة بعد.' };
  }
  if (!isWorker && !policy.manufacturing.canMove(auth)) {
    return {
      ok: false,
      status: 403,
      message: isMaintenance
        ? 'إنهاء المرحلة لمسؤولها أو مدير الإنتاج أو مدير المصنع.'
        : 'إنهاء المرحلة لمسؤولها نفسه أو لإدارة المصنع والإنتاج.',
    };
  }
  if (stage.status === 'Done') {
    return { ok: false, status: 409, message: 'المرحلة منتهية بالفعل.' };
  }
  if (stage.status !== 'Started') {
    return { ok: false, status: 409, message: 'المرحلة ليست جارية.' };
  }
  if (!(Number(stage.qualityUserId) > 0)) {
    return {
      ok: false,
      status: 409,
      message: isMaintenance
        ? 'لا إنهاء بلا مسؤول جودة.'
        : 'حدد مسؤول الجودة قبل إنهاء المرحلة.',
    };
  }
  return { ok: true };
}

// قرار «إبلاغ بتعذر» (SendExcuse في صفحة الخطة): بنفس بوابة
// التحريك على خطة محفوظة، وبسبب مكتوب.
function unableDecision(stage, ctx) {
  const { auth } = ctx;
  const me = Number(auth?.userId) || 0;
  const isWorker = me > 0 && Number(stage.workerUserId) === me;
  if (ctx.planStatus !== 'Saved') {
    return { ok: false, status: 409, message: 'الخطة غير محفوظة بعد.' };
  }
  if (!isWorker && !policy.manufacturing.canMove(auth)) {
    return { ok: false, status: 403, message: 'إبلاغ التعذر لمسؤول المرحلة أو مدير الإنتاج أو مدير المصنع.' };
  }
  if (!String(ctx.note || '').trim()) {
    return { ok: false, status: 400, message: 'اكتب سبب التعذر.' };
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
      // غير البادئة فقط: الجارية والمنتهية ومن سُجّل بدؤها لا
      // تُحرَّك تواريخها قسرًا مهما تحركت مرجعيتها.
      if (stage.status !== 'Pending' || stage.actualStart) continue;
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


// فرق تغيير موعد مرحلة بالأيام: بفرق النهاية أساسًا (هو ما يحرّك
// ما بعدها)، فإن غابت نهاية قديمة أو جديدة فبفرق البداية.
function dateDeltaDays(oldStart, oldEnd, newStart, newEnd) {
  const pair = (a, b) => {
    const da = dateOnly(a);
    const db = dateOnly(b);
    return da && db ? Math.round((db.getTime() - da.getTime()) / 86400000) : null;
  };
  const byEnd = pair(oldEnd, newEnd);
  if (byEnd != null) return byEnd;
  return pair(oldStart, newStart) ?? 0;
}

// ترحيل المراحل اللاحقة غير البادئة بنفس فرق تغيير موعد مرحلة:
// اللاحقة بترتيب الخطة (SortOrder ثم StageId)، وغير البادئة =
// Pending بلا بدء فعلي مسجّل. من بلا مواعيد كاملة لا يُرحَّل (لا
// موعد يُزاح). تُرجع نسخًا بمواعيدها الجديدة والقديمة معًا للسجل
// والإشعار، والمدة ثابتة لأن الطرفين ينزاحان بالفرق نفسه.
function eligibleSubsequentStages(stages, changedStageId) {
  const ordered = [...(stages || [])].sort(
    (a, b) => (a.sortOrder - b.sortOrder) || (a.stageId - b.stageId),
  );
  const position = ordered.findIndex(
    (x) => Number(x.stageId) === Number(changedStageId),
  );
  if (position < 0) return [];
  return ordered.slice(position + 1).filter(
    (stage) => stage.status === 'Pending' && !stage.actualStart
      && stage.plannedStart && stage.plannedEnd,
  );
}

function shiftStagesByDelta(stages, deltaDays) {
  const delta = Number(deltaDays) || 0;
  if (delta === 0) return [];
  return (stages || []).map((stage) => {
    const plannedStart = addDays(stage.plannedStart, delta);
    const plannedEnd = addDays(stage.plannedEnd, delta);
    return {
      ...stage,
      oldPlannedStart: stage.plannedStart,
      oldPlannedEnd: stage.plannedEnd,
      plannedStart,
      plannedEnd,
      durationDays: inclusiveDays(plannedStart, plannedEnd),
      deltaDays: delta,
    };
  });
}

function shiftSubsequentStages(stages, changedStageId, deltaDays) {
  return shiftStagesByDelta(
    eligibleSubsequentStages(stages, changedStageId), deltaDays,
  );
}

// تصحيح بيومى: لا ترحيل صامتًا أبدًا. اعتماد تغيير موعد مرحلة
// يحتاج اختيارًا صريحًا واحدًا: كل اللاحقة غير البادئة، أو مراحل
// محددة يختارها المستخدم من اللاحقة غير البادئة نفسها، أو عدم
// ترحيل أي مرحلة لاحقة. غياب الاختيار أو اختيار مرحلة غير مؤهلة
// يُرفض خادميًا ولا يُفسَّر ترحيلًا ضمنيًا.
const SHIFT_MODES = ['all', 'selected', 'none'];

function parseShiftChoice(body) {
  const mode = String(body?.shiftMode || '').trim();
  if (!SHIFT_MODES.includes(mode)) {
    return {
      ok: false,
      message: 'اختر صراحة: ترحيل كل المراحل اللاحقة، أو مراحل محددة، أو عدم ترحيل أي مرحلة لاحقة.',
    };
  }
  const rawIds = body?.selectedStageIds;
  if (rawIds != null && !Array.isArray(rawIds)) {
    return { ok: false, message: 'المراحل المحددة للترحيل غير صحيحة.' };
  }
  const selectedStageIds = [...new Set(
    (rawIds || []).map(Number),
  )];
  if (selectedStageIds.some((id) => !Number.isInteger(id) || id <= 0)) {
    return { ok: false, message: 'المراحل المحددة للترحيل غير صحيحة.' };
  }
  if (mode === 'selected' && selectedStageIds.length === 0) {
    return { ok: false, message: 'حدد مرحلة لاحقة واحدة على الأقل للترحيل.' };
  }
  if (mode !== 'selected' && selectedStageIds.length > 0) {
    return {
      ok: false,
      message: 'تحديد مراحل بعينها يكون مع اختيار «مراحل محددة» فقط.',
    };
  }
  return { ok: true, mode, selectedStageIds };
}

function resolveShiftChoice(stages, changedStageId, deltaDays, choice) {
  const eligible = eligibleSubsequentStages(stages, changedStageId);
  if (choice.mode === 'none') return { ok: true, eligible, shifted: [] };
  if (choice.mode === 'all') {
    return {
      ok: true,
      eligible,
      shifted: shiftStagesByDelta(eligible, deltaDays),
    };
  }
  const eligibleById = new Map(
    eligible.map((stage) => [Number(stage.stageId), stage]),
  );
  const invalid = choice.selectedStageIds.filter(
    (id) => !eligibleById.has(Number(id)),
  );
  if (invalid.length > 0) {
    return {
      ok: false,
      eligible,
      shifted: [],
      message: 'المراحل المحددة يجب أن تكون لاحقة غير بادئة ولها مواعيد مخططة.',
    };
  }
  return {
    ok: true,
    eligible,
    shifted: shiftStagesByDelta(
      choice.selectedStageIds.map((id) => eligibleById.get(Number(id))),
      deltaDays,
    ),
  };
}

// المراحل «التالية» بعد انتهاء مرحلة: غير البادئة التي لا يمنع
// بدؤها إلا هذه المرحلة نفسها (انتهت وبانتظار الاعتمادات) —
// ببوابة السابقات نفسها، فتشمل المتوازيتين (الدهان والتنجيد بعد
// النجارة) ولا تُشعر مرحلة ما بعدهما قبل اكتمال كلتيهما، ولا
// تُشعر من بدأت أو من لا علاقة لها بالمنتهية.
function nextStagesAfter(completed, stages, dependencies, startModes, isMaintenance = false) {
  if (!completed) return [];
  const simulated = (stages || []).map((x) => (
    Number(x.stageId) === Number(completed.stageId)
      ? {
        ...x,
        status: 'Done',
        qualityStatus: 'Pending',
        productionApprovedAt: null,
        factoryApprovedAt: null,
        executionApprovedAt: null,
      }
      : x
  ));
  return simulated.filter((candidate) => {
    if (Number(candidate.stageId) === Number(completed.stageId)) return false;
    if (candidate.status !== 'Pending' || candidate.actualStart) return false;
    const blockers = startBlockers(
      candidate, simulated, dependencies, startModes, isMaintenance,
    );
    return blockers.length === 1
      && Number(blockers[0].stageId) === Number(completed.stageId);
  });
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

// ─── مقعد مهندس التنفيذ/التصميم ─────────────────────────────
// تصحيح بيومى: المقعد الصريح بمعرف الموظف هو الحاكم، لا الدور
// ولا أول اسم مستخدم يطابق الموظف. فالمسند يرى ويعتمد ولو اختلف
// اسم دوره، وغير المسند بنفس الدور لا يدخل على مقعد غيره.
// الاحتياطي الوحيد عند فراغ المقعد: صاحب الدور في فرع الصفقة.
function engineerSeatDecision({
  assignedEmployeeId, myEmployeeId, hasRole, myBranchId, dealBranchId,
} = {}) {
  const assigned = Number(assignedEmployeeId) || null;
  const mine = Number(myEmployeeId) || null;
  if (assigned != null) return mine != null && assigned === mine;
  return Boolean(hasRole)
    && myBranchId != null && dealBranchId != null
    && Number(myBranchId) === Number(dealBranchId);
}

// ─── رؤية الخطة ──────────────────────────────────────────────
// ctx: { isAttendee, isStageWorkerOrQuality, isExecutionSeat,
//        isDesignSeat, isPeerReviewer }
function canViewPlan(auth, ctx) {
  return policy.manufacturing.canViewAllPlans(auth)
    || (Boolean(ctx.isMaintenance)
      && policy.manufacturing.canViewMaintenancePlan(auth))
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
// رابط الإشعار يفتح الخطة مباشرة: للإنتاج رقم أمر التنفيذ على
// مسار خطط الإنتاج، وللصيانة رقم الخطة على مسار خطط الصيانة —
// لا رقم المرحلة في أيٍّ منهما.
function planLink({ isMaintenance, planId, executionOrderId }) {
  return isMaintenance
    ? { formName: FORM_MAINTENANCE_PLANS, relatedTable: 'ProductionPlans', relatedId: planId }
    : { formName: FORM_PLANS, relatedTable: 'ExecutionOrders', relatedId: executionOrderId };
}

function notifyFinishStage({
  executionOrderId, planId, isMaintenance, stageName,
  qualityUsername, executionUsernames,
}) {
  if (isMaintenance) {
    // نص خدمة الصيانة حرفيًا، لمديري الإنتاج والمصنع، وبانتظار
    // اعتماد الجودة والمديرين (ثلاثة اعتمادات بلا مهندس تنفيذ).
    return [{
      title: 'بانتظار الاعتماد',
      message: `مرحلة صيانة «${stageName}» انتهت وبانتظار اعتماد الجودة والمديرين.`,
      targets: ['ProductionManager', 'FactoryManager'],
      ...planLink({ isMaintenance, planId, executionOrderId }),
    }];
  }
  const number = orderCode(executionOrderId);
  const message = `${number}: مرحلة ${stageName} انتهت وتنتظر الاعتمادات الأربعة بأي ترتيب: الجودة، مدير الإنتاج، مدير المصنع، مهندس التنفيذ.`;
  const link = planLink({ isMaintenance, planId, executionOrderId });
  const list = [];
  if (qualityUsername) {
    list.push({
      title: 'اعتماد جودة', message, targets: [qualityUsername], ...link,
    });
  }
  list.push({
    title: 'اعتماد المديرين', message,
    targets: ['ProductionManager', 'FactoryManager'], ...link,
  });
  for (const username of executionUsernames || []) {
    list.push({
      title: 'اعتماد مهندس التنفيذ',
      message: `${number}: مرحلة ${stageName} انتهت وتنتظر اعتمادك ضمن الاعتمادات الأربعة.`,
      targets: [username], ...link,
    });
  }
  return list;
}

function notifyQualityApproved({
  executionOrderId, planId, isMaintenance, maintenanceId, stageName,
}) {
  const number = isMaintenance
    ? maintenanceLabel(maintenanceId)
    : orderCode(executionOrderId);
  return [{
    title: 'اعتماد المديرين',
    message: isMaintenance
      ? `${number}: مرحلة صيانة «${stageName}» اعتمدت جودتها. باقي اعتماد مدير الإنتاج ومدير المصنع.`
      : `${number}: جودة مرحلة ${stageName} اعتمدت. باقي اعتماد مدير الإنتاج ومدير المصنع.`,
    targets: ['ProductionManager', 'FactoryManager'],
    ...planLink({ isMaintenance, planId, executionOrderId }),
  }];
}

// «إبلاغ بتعذر»: لمدير الإنتاج وعمليات الموارد البشرية، بنص صفحة
// الخطة حرفيًا. لا يغيّر تاريخ التنفيذ.
function notifyUnable({ executionOrderId, planId, isMaintenance, maintenanceId, stageName, note }) {
  const number = isMaintenance
    ? maintenanceLabel(maintenanceId)
    : orderCode(executionOrderId);
  return [{
    title: 'طلب تعذر',
    message: `${number}: ${stageName} — ${note} لا يغيّر تاريخ التنفيذ.`,
    targets: ['ProductionManager', 'HrOperation'],
    ...planLink({ isMaintenance, planId, executionOrderId }),
  }];
}

// إشعارا الصور عند الاعتماد والإنهاء (ProductionStageImageService):
// التحصيل للمبيعات ومديرها والمحاسب ومدير الحسابات، والتسليم عند
// الجودة-البروفا لمسؤول التسليمات ومدير الإنتاج ومدير المصنع.
function imageNotices({
  kind, clientName, invoiceNumber, executionOrderId,
  planId, isMaintenance, maintenanceId,
}) {
  if (kind !== 'Carpentry' && kind !== 'Final') return [];
  const invoiceText = invoiceNumber ? ` · فاتورة ${invoiceNumber}` : '';
  const orderText = isMaintenance
    ? maintenanceLabel(maintenanceId)
    : orderCode(executionOrderId);
  const orderWord = isMaintenance ? 'أمر صيانة' : 'أمر تنفيذ';
  const link = planLink({ isMaintenance, planId, executionOrderId });
  const list = [{
    noticeKind: 'Collection',
    title: kind === 'Carpentry' ? 'صور مرحلة النجارة' : 'صور المنتج النهائي',
    message: kind === 'Carpentry'
      ? `تم إرفاق صور مرحلة النجارة، برجاء متابعة العميل للتحصيل. العميل ${clientName}${invoiceText} · ${orderWord} ${orderText}.`
      : `تم إرفاق صور المنتج النهائي، برجاء متابعة العميل للتحصيل. العميل ${clientName}${invoiceText} · ${orderWord} ${orderText}.`,
    targets: ['Sales', 'SalesManager', 'Account', 'AccountManager'],
    ...link,
  }];
  if (kind === 'Final') {
    list.push({
      noticeKind: 'Delivery',
      title: 'متابعة التسليم',
      message: `تم إرفاق صور المنتج النهائي واعتماد مرحلة الجودة-البروفا، برجاء متابعة التسليم. العميل ${clientName}${invoiceText} · ${orderWord} ${orderText}.`,
      targets: ['DeliveryOfficer', 'ProductionManager', 'FactoryManager'],
      ...link,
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


// إشعار مسؤول المرحلة التالية عند انتهاء سابقتها: تنبيه استعداد
// بمواعيد مرحلته، لا أمر بدء — البدء بعد اكتمال الاعتمادات
// وبوابة السابقات. وعند اكتمال الاعتمادات (ready) يصله أنها
// أصبحت قابلة للبدء. بلا مسؤول مُسند يصل مدير الإنتاج للتعيين.
function notifyNextStage({
  executionOrderId, planId, isMaintenance, maintenanceId,
  finishedStageName, nextStage, workerUsername, ready = false,
}) {
  if (!nextStage) return [];
  const number = isMaintenance
    ? maintenanceLabel(maintenanceId)
    : orderCode(executionOrderId);
  const window = nextStage.plannedStart && nextStage.plannedEnd
    ? ` مواعيدها ${slashDate(nextStage.plannedStart)}–${slashDate(nextStage.plannedEnd)}.`
    : ' مواعيدها غير محددة بعد.';
  const assigned = Boolean(workerUsername);
  const message = ready
    ? `${number}: اكتملت اعتمادات مرحلة ${finishedStageName}، ومرحلتك التالية ${nextStage.stageName} أصبحت قابلة للبدء من الخطة.${window}`
    : `${number}: انتهت مرحلة ${finishedStageName} وبانتظار الاعتمادات، ومرحلتك التالية ${nextStage.stageName} تستعد لبدئها بعد اكتمال الاعتمادات.${window}`;
  return [{
    title: ready ? 'مرحلتك جاهزة للبدء' : 'المرحلة التالية',
    message: assigned
      ? message
      : `${number}: انتهت مرحلة ${finishedStageName}، والمرحلة التالية ${nextStage.stageName} بلا مسؤول مُسند بعد.${window}`,
    targets: assigned ? [workerUsername] : ['ProductionManager'],
    ...planLink({ isMaintenance, planId, executionOrderId }),
  }];
}

// إشعار مسؤول مرحلة تغيّرت مواعيدها بموافقة تغيير تاريخ: بمواعيدها
// قبل وبعد وسبب الترحيل ومن غيّر، ويفتح الخطة مباشرة.
function notifyStageDatesChanged({
  executionOrderId, stageName, oldStart, oldEnd, newStart, newEnd,
  causeStageName, actorName, workerUsername, qualityUsername,
  reason, shiftMode, isMain = false,
}) {
  const targets = [...new Set(
    [workerUsername, qualityUsername].filter(Boolean),
  )];
  if (targets.length === 0) return [];
  const number = orderCode(executionOrderId);
  const cause = isMain
    ? 'بموافقة طلب تغيير تاريخها'
    : `ترحيلًا مختارًا صراحة (${shiftMode === 'all' ? 'كل المراحل اللاحقة' : 'مراحل محددة'}) مع تغيير موعد مرحلة ${causeStageName}`;
  const reasonText = String(reason || '').trim()
    ? ` سبب التغيير: ${String(reason).trim()}.`
    : '';
  return [{
    title: 'تغيّر موعد مرحلتك',
    message: `${number}: مواعيد مرحلة ${stageName} أصبحت ${slashDate(newStart)}–${slashDate(newEnd)} بدل ${slashDate(oldStart)}–${slashDate(oldEnd)}، ${cause} بواسطة ${actorName}.${reasonText}`,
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
    formName: FORM_PLANS, relatedTable: 'ExecutionOrders', relatedId: executionOrderId,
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
function currentStageName(stages, isMaintenance = false) {
  const ordered = [...stages].sort(
    (a, b) => (a.sortOrder - b.sortOrder) || (a.stageId - b.stageId),
  );
  const current = ordered.find((s) => s.status === 'Started')
    || ordered.find((s) => awaitingApproval(s, isMaintenance))
    || ordered.find((s) => s.status !== 'Done');
  return current ? current.stageName : null;
}

// ─── العدّادات الموحدة ───────────────────────────────────────
// عدّادات خطة واحدة بتعريفات بلازور الموحدة: المنجز منتهٍ معتمد
// بالكامل فقط، والنسبة منه، والجارية والمتأخرة بقواعد الحالة.
function planCounters(stages, isMaintenance = false, today = new Date()) {
  const list = stages || [];
  const completed = completedCount(list, isMaintenance);
  return {
    stagesTotal: list.length,
    stagesCompleted: completed,
    stagesAwaitingApproval: list.filter(
      (s) => awaitingApproval(s, isMaintenance),
    ).length,
    stagesAwaitingQuality: list.filter((s) => awaitingQuality(s)).length,
    stagesRunning: list.filter((s) => isRunning(s, today)).length,
    stagesLate: list.filter((s) => isLate(s, today)).length,
    progressPercent: progressPercent(completed, list.length),
    currentStageName: currentStageName(list, isMaintenance),
  };
}

// عدّادات قائمة الخطط (مؤشرات صفحة الخطط في بلازور): خطط جارية،
// متأخرة، تسليمات هذا الأسبوع، اعتمادات منتظرة — على الخطط
// المرئية للمستخدم نفسه قبل تصفية الحالة والبحث.
function plansCounters(plans, today = new Date()) {
  const list = plans || [];
  const todayOnly = dateOnly(today);
  const weekEnd = addDays(todayOnly, 7);
  return {
    total: list.length,
    maintenance: list.filter((p) => p.isMaintenance).length,
    running: list.filter((p) => p.counters.stagesRunning > 0).length,
    late: list.filter((p) => p.isLate).length,
    dueThisWeek: list.filter((p) => {
      const due = dateOnly(p.deliveryDate);
      return !p.isFinished && due && due >= todayOnly && due <= weekEnd;
    }).length,
    awaitingApproval: list.filter(
      (p) => p.counters.stagesAwaitingApproval > 0,
    ).length,
    finished: list.filter((p) => p.isFinished).length,
  };
}

// عدّادات متابعة المراحل (بلاطات صفحة المتابعة في بلازور): على
// صفوف «تحتاج متابعة أو جارية» — متأخرة، بانتظار الجودة، بانتظار
// المديرين، جارية الآن — و«كل المراحل» على الكل.
function followCounters(rows, today = new Date()) {
  const list = rows || [];
  const needs = (r) => isLate(r, today)
    || runningUnrecorded(r, today)
    || awaitingQuality(r)
    || awaitingManagers(r, Boolean(r.isMaintenance));
  const shown = list.filter((r) => needs(r) || isRunning(r, today));
  return {
    total: shown.length,
    everything: list.length,
    late: shown.filter((r) => isLate(r, today)).length,
    quality: shown.filter((r) => awaitingQuality(r)).length,
    managers: shown.filter(
      (r) => awaitingManagers(r, Boolean(r.isMaintenance)),
    ).length,
    running: shown.filter(
      (r) => isRunning(r, today) && !isLate(r, today),
    ).length,
    maintenance: list.filter((r) => r.isMaintenance).length,
  };
}


// أهلية تحذير تأخر اعتماد مهندس التنفيذ كما أنشأه الويب:
// مرحلة إنتاج منتهية على خطة محفوظة، اعتمدتها الجودة ومدير
// الإنتاج ومدير المصنع وبقي اعتماد مهندس التنفيذ المسند وحده،
// ومرّت نهايتها المخططة. الباك لا ينشئ التحذير ولا ساعة ثانية؛
// هذا فحص حلّ رابط الإشعار القادم من الويب فقط، بلا جزاء تلقائي.
function executionApprovalWarningState(stage, ctx = {}, now = new Date()) {
  const plannedEnd = dateOnly(stage?.plannedEnd);
  const eligible = !ctx.isMaintenance
    && ctx.planStatus === 'Saved'
    && stage?.status === 'Done'
    && stage?.qualityStatus === 'Approved'
    && Boolean(stage?.productionApprovedAt)
    && Boolean(stage?.factoryApprovedAt)
    && !stage?.executionApprovedAt
    && Boolean(ctx.isExecutionSeat)
    && Boolean(plannedEnd)
    && plannedEnd < dateOnly(now);
  return { eligible };
}

module.exports = {
  FORM_PLANS,
  FORM_MAINTENANCE_PLANS,
  isMaintenancePlan,
  maintenanceLabel,
  planNumber,
  costBearerName,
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
  awaitingQuality,
  awaitingManagers,
  startedRecorded,
  isRunning,
  runningUnrecorded,
  isLate,
  deptStateOf,
  stageNumber,
  completedCount,
  progressPercent,
  startBlockers,
  startBlockReason,
  gateState,
  stageActions,
  approvalDecision,
  startDecision,
  completeDecision,
  unableDecision,
  datesFit,
  cascadeDependents,
  shiftFollowers,
  dateDeltaDays,
  eligibleSubsequentStages,
  shiftSubsequentStages,
  parseShiftChoice,
  resolveShiftChoice,
  nextStagesAfter,
  canSeeMaterials,
  canEditStageMaterials,
  canEditMaterial,
  engineerSeatDecision,
  canViewPlan,
  isPersonallyInvolved,
  slotKeyOf,
  parseSlotKey,
  IMAGE_TYPES,
  contentMatchesType,
  planLink,
  notifyFinishStage,
  notifyQualityApproved,
  notifyUnable,
  imageNotices,
  notifyDateChangeRequest,
  notifyDateChangeDecision,
  notifyNextStage,
  executionApprovalWarningState,
  notifyStageDatesChanged,
  notifyMeetingDecision,
  notifyMeetingApprovedWorkers,
  notifyMaterialRegistered,
  notifyMaterialChanged,
  daysPhrase,
  notifyStandardOverrun,
  sampleStatusText,
  currentStageName,
  planCounters,
  plansCounters,
  followCounters,
};
