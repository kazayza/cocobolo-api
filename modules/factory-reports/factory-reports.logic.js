// ============================================================
// MODULE I — منطق مركز تقارير المصنع ولوحة متابعة التصنيع
// وإدارة المراحل النقي (بلا قاعدة بيانات): مرآة بلازور 301b3e9
// Services/FactoryReportsService.cs وProductionDashboard.razor
// وAdmin/StageManagement.razor وProductionStageStatusRules.cs.
// البوابات في shared/authorization.policy.js (factoryReports)،
// والحجب هنا في بناء الصفوف نفسها قبل أي رد أو تصدير: المبالغ
// والتكلفة والجزاءات وأسعار الخامات لأصحابها فقط، وخامات
// المصنع محجوبة عن المعرض والمبيعات بالكامل، ولا سعر بيع
// للمصنع ولا تكلفة للمبيعات في أي مخرج.
// ============================================================

const policy = require('../../shared/authorization.policy');

// ─── تواريخ وأرقام ───────────────────────────────────────────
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
  return iso ? iso.replace(/-/g, '/') : '—';
}

function addDays(value, days) {
  const d = dateOnly(value);
  return d ? new Date(d.getTime() + days * 86400000) : null;
}

function diffDays(later, earlier) {
  const a = dateOnly(later);
  const b = dateOnly(earlier);
  if (!a || !b) return 0;
  return Math.round((a.getTime() - b.getTime()) / 86400000);
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

// صيغ بلازور: M = #,##0 وQ = #,##0.###
function money(value) {
  if (value == null || value === '' || !Number.isFinite(Number(value))) return '—';
  return Math.round(Number(value)).toLocaleString('en-US');
}

function qty(value) {
  const n = num(value);
  const rounded = Math.round(n * 1000) / 1000;
  const [whole, frac] = String(Math.abs(rounded)).split('.');
  const grouped = Number(whole).toLocaleString('en-US');
  return `${rounded < 0 ? '-' : ''}${grouped}${frac ? `.${frac}` : ''}`;
}

function orderCode(executionOrderId) {
  return `EXE-${String(Number(executionOrderId) || 0).padStart(5, '0')}`;
}

// تطبيع بحث عربي — مرآة StringExtensions.NormalizeForSearch في
// بلازور: أ/إ/آ←ا، ة←ه، ى←ي، ئ/ؤ←ء، حذف التشكيل والتطويل،
// حروف صغيرة، والأرقام العربية كالإنجليزية.
function normalizeSearch(input) {
  return String(input ?? '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[ئؤ]/g, 'ء')
    .replace(/[ـً-ٰٟ]/g, '')
    .replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 0x06f0))
    .toLowerCase();
}

function searchMatch(search, ...values) {
  const term = String(search ?? '').trim();
  if (!term) return true;
  const needle = normalizeSearch(term);
  return values.some((v) => v != null && normalizeSearch(v).includes(needle));
}

function matchFilter(value, filter) {
  const f = String(filter ?? '').trim();
  if (!f) return true;
  return String(value ?? '').trim().toLowerCase() === f.toLowerCase();
}

function inPeriod(value, filter) {
  const d = dateOnly(value);
  return Boolean(d) && d >= dateOnly(filter.from) && d <= dateOnly(filter.to);
}

// مرشح الفترة كما في بلازور: الافتراضي أول الشهر حتى اليوم،
// وقيم غير صالحة تسقط للافتراضي، والمقلوب يُبدَّل.
function parseFilter(query = {}, today = new Date()) {
  const t = dateOnly(today);
  const fallbackFrom = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), 1));
  let from = dateOnly(query.from) || fallbackFrom;
  let to = dateOnly(query.to) || t;
  if (from > to) [from, to] = [to, from];
  const text = (v) => {
    const s = String(v ?? '').trim();
    return s === '' ? null : s;
  };
  return {
    from: isoDate(from),
    to: isoDate(to),
    dept: text(query.dept),
    responsible: text(query.responsible),
    status: text(query.status),
    search: text(query.search),
  };
}

// ─── قواعد حالة المرحلة (ProductionStageStatusRules) ─────────
function stageDone(stage) {
  return stage.status === 'Done' || stage.status === 'Approved'
    || Boolean(stage.actualEnd);
}

function startedRecorded(stage) {
  return stage.status === 'Started' || Boolean(stage.actualStart);
}

function stageRunning(stage, today = new Date()) {
  if (stageDone(stage)) return false;
  if (startedRecorded(stage)) return true;
  const start = dateOnly(stage.plannedStart);
  return Boolean(start) && start <= dateOnly(today);
}

function stageLate(stage, today = new Date()) {
  if (stageDone(stage)) return false;
  const end = dateOnly(stage.plannedEnd);
  return Boolean(end) && end < dateOnly(today);
}

// تأخير تقريري أوسع في FactoryReportsService.StageLate: المتأخرة
// الجارية، أو المنتهية بعد نهايتها المخطط.
function reportStageLate(stage, today = new Date()) {
  if (stageLate(stage, today)) return true;
  return Boolean(stage.actualEnd && stage.plannedEnd)
    && dateOnly(stage.actualEnd) > dateOnly(stage.plannedEnd);
}

function stageStatusName(stage, today = new Date()) {
  if (stageDone(stage)) {
    return stage.qualityStatus === 'Approved' ? 'منتهية معتمدة' : 'بانتظار الاعتماد';
  }
  if (stageRunning(stage, today) && !startedRecorded(stage)) return 'جارية حسب الخطة';
  if (stageRunning(stage, today)) return 'قيد التشغيل';
  return 'لم تبدأ';
}

function stageStatusText(stage, today = new Date()) {
  if (stageDone(stage)) {
    return stage.qualityStatus === 'Approved' ? 'انتهت' : 'انتهت — بانتظار الاعتماد';
  }
  if (startedRecorded(stage)) return 'بدأت';
  if (stageRunning(stage, today)) return 'جارية حسب الخطة — لم يُسجَّل بدؤها';
  return 'لم تبدأ';
}

function elapsedPercent(stage, today = new Date()) {
  if (stageDone(stage)) return 100;
  const start = dateOnly(stage.plannedStart);
  const end = dateOnly(stage.plannedEnd);
  if (!start || !end) return 0;
  const now = dateOnly(today);
  if (now < start) return 0;
  const total = Math.max(1, diffDays(end, start) + 1);
  const elapsed = Math.min(total, diffDays(now, start) + 1);
  return Math.round((elapsed * 100) / total);
}

function forecastOverrun(stages, due) {
  const d = dateOnly(due);
  return stages.some((s) => !stageDone(s) && s.plannedEnd
    && dateOnly(s.plannedEnd) > d);
}

// ─── مفردات بلازور ───────────────────────────────────────────
const REASON_CLASSES = {
  Accepted: 'مقبول',
  ManufacturingDefect: 'عيب تصنيع',
  HandlingDamage: 'تلف مناولة (عمالة التسليم)',
  CustomerModification: 'تعديل بطلب العميل',
};

const MAINTENANCE_STATUSES = {
  Pending: 'بانتظار الصيانة',
  InProgress: 'قيد الصيانة',
  ReadyForRedelivery: 'جاهز لإعادة التسليم',
  Redelivered: 'أعيد تسليمه',
  Unrepairable: 'تعذّر إصلاحه',
  ClosedByReplacement: 'أُغلق باستبدال',
  ClosedByCredit: 'أُغلق بردّ نهائي/رصيد',
  Cancelled: 'أُلغي الطلب',
};
const MAINTENANCE_IN_LOOP = ['Pending', 'InProgress', 'ReadyForRedelivery', 'Unrepairable'];

const MAINTENANCE_SOURCES = {
  DeliveryReturn: 'مرتجع تسليم',
  Complaint: 'شكوى',
  Direct: 'مباشر',
};

const COST_BEARERS = { Company: 'على الشركة', Client: 'على العميل' };

// مفردات الجزاء كما في وحدة جزاءات الموظفين: النوع أيام أو مبلغ،
// والحالة من دورة الاعتماد نفسها، والقرار من أمر الصيانة.
const PENALTY_TYPES = { Days: 'أيام', Amount: 'مبلغ' };
const PENALTY_STATUSES = {
  Pending: 'بانتظار الاعتماد',
  Approved: 'معتمد',
  Rejected: 'مرفوض',
  Cancelled: 'ملغي',
  Applied: 'مُطبَّق على الراتب',
};
const PENALTY_DECISIONS = { Penalty: 'جزاء على المتسبب', Waived: 'إعفاء' };

const INVOICE_STATUSES = {
  Open: 'مفتوحة',
  PartiallyPaid: 'مدفوعة جزئياً',
  Paid: 'مدفوعة بالكامل',
  Cancelled: 'ملغية',
};

const nameOf = (map, key) => (key != null && map[key] ? map[key] : (key ?? ''));

function distinctSorted(values) {
  return [...new Set(values.filter((v) => v != null && String(v).trim() !== '')
    .map((v) => String(v)))].sort((a, b) => a.localeCompare(b, 'ar'));
}

function groupBy(rows, keyOf) {
  const map = new Map();
  for (const row of rows) {
    const key = keyOf(row);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(row);
  }
  return map;
}

const WEEKDAYS_AR = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
function weekdayAr(value) {
  const d = dateOnly(value);
  return d ? WEEKDAYS_AR[d.getUTCDay()] : '';
}

// ─── روابط الصفوف: وجهة تطبيقية منظمة + رابط الويب نفسه ──────
const planLink = (executionOrderId, planId = null) => ({
  kind: 'plan', executionOrderId, planId, webLink: `/factory/production-plans/${executionOrderId}`,
});
const maintenancePlanLink = (planId, maintenanceId = null) => ({
  kind: 'maintenancePlan', planId, maintenanceId, webLink: `/factory/maintenance-plans/${planId}`,
});
const stageFollowLink = () => ({ kind: 'stageFollow', webLink: '/factory/stage-follow' });
const maintenanceLink = (maintenanceId) => ({
  kind: 'maintenance', maintenanceId, webLink: '/delivery-maintenance',
});
const materialStockLink = () => ({ kind: 'materialStock', webLink: '/factory/material-stock' });
const materialIssuesLink = () => ({ kind: 'materialIssues', webLink: '/factory/material-issues' });
const invoiceLink = (invoiceId) => ({
  kind: 'invoice', invoiceId, webLink: `/sales/invoices/${invoiceId}`,
});

// ─── مركز التقارير ───────────────────────────────────────────
function buildCenter(auth, data, filter, today = new Date()) {
  const gates = {
    operational: policy.factoryReports.canOperational(auth),
    maintenance: policy.factoryReports.canMaintenance(auth),
    maintenanceCost: policy.factoryReports.canMaintenanceCost(auth),
    penaltyDetail: policy.factoryReports.canPenaltyDetail(auth),
    materials: policy.factoryReports.canViewMaterials(auth),
    materialPrices: policy.factoryReports.canSeeMaterialPrices(auth),
    profitability: policy.factoryReports.canProfitability(auth),
  };
  const center = {
    canEnter: policy.factoryReports.canEnter(auth),
    gates,
    showDashboard: false,
    latePlans: 0,
    pendingApprovals: 0,
    deliveriesThisWeek: 0,
    lateSamples: 0,
    lateKpi: { chip: '', sub: '', spark: [] },
    pendingKpi: { chip: '', sub: '', spark: [] },
    deliveriesKpi: { chip: '', sub: '', spark: [] },
    samplesKpi: { chip: '', sub: '', spark: [] },
    pulse: [],
    heat: [],
    heatBusiest: '',
    gantt: [],
    weekDays: [],
    todayPct: 0,
    weekLabel: '',
    decisions: [],
    reports: [],
    filter,
  };
  if (!center.canEnter) return center;

  const t = dateOnly(today);
  const orders = data.orders || [];
  const plans = data.plans || [];
  const stages = data.stages || [];
  const invoices = data.invoices || [];
  const parties = data.parties || {};
  const samples = data.samples || [];

  const invoiceById = new Map(invoices.map((i) => [i.transactionId, i]));
  const orderById = new Map(orders.map((o) => [o.executionOrderId, o]));
  const planById = new Map(plans.map((p) => [p.planId, p]));
  const stagesByPlan = groupBy(
    [...stages].sort((a, b) => num(a.sortOrder) - num(b.sortOrder)),
    (s) => s.planId,
  );
  // أحدث خطة إنتاج لكل أمر تنفيذ (خطط الصيانة وحدها)
  const planByOrder = new Map();
  for (const plan of plans) {
    if (plan.planKind === 'Maintenance') continue;
    const current = planByOrder.get(plan.executionOrderId);
    if (!current || plan.planId > current.planId) {
      planByOrder.set(plan.executionOrderId, plan);
    }
  }
  const maintenanceOrders = data.maintenanceOrders || {};

  const clientOf = (orderId) => {
    const order = orderById.get(orderId);
    const invoice = order ? invoiceById.get(order.transactionId) : null;
    return invoice ? (parties[invoice.partyId] || '—') : '—';
  };
  const invoiceRefOf = (orderId) => {
    const order = orderById.get(orderId);
    const invoice = order ? invoiceById.get(order.transactionId) : null;
    if (!invoice) return '—';
    return String(invoice.referenceNumber || '').trim() || `#${invoice.transactionId}`;
  };
  const clientOfPlan = (planId) => {
    const plan = planById.get(planId);
    if (plan?.planKind === 'Maintenance' && plan.maintenanceId != null) {
      const mo = maintenanceOrders[plan.maintenanceId];
      const name = mo?.partyId != null ? parties[mo.partyId] : null;
      return `صيانة — ${String(name || '').trim() || 'عميل'}`;
    }
    return plan ? clientOf(plan.executionOrderId) : '—';
  };
  const codeOfPlan = (planId) => {
    const plan = planById.get(planId);
    if (plan?.planKind === 'Maintenance' && plan.maintenanceId != null) {
      return `صيانة #${plan.maintenanceId}`;
    }
    return plan ? orderCode(plan.executionOrderId) : '—';
  };
  const linkOfPlan = (planId) => {
    const plan = planById.get(planId);
    if (!plan) return stageFollowLink();
    return plan.planKind === 'Maintenance'
      ? maintenancePlanLink(plan.planId, plan.maintenanceId)
      : planLink(plan.executionOrderId, plan.planId);
  };
  const stagesOf = (orderId) => {
    const plan = planByOrder.get(orderId);
    return plan ? (stagesByPlan.get(plan.planId) || []) : [];
  };
  const orderComplete = (orderId) => {
    const ss = stagesOf(orderId);
    return ss.length > 0 && ss.every(stageDone);
  };

  const ctx = {
    today: t, filter, orders, plans, stages, samples, parties,
    employees: data.employees || {}, clientOf, invoiceRefOf,
    clientOfPlan, codeOfPlan, linkOfPlan, stagesOf, orderComplete,
    planByOrder, stagesByPlan, gates,
  };

  if (gates.operational) {
    center.showDashboard = true;
    center.latePlans = orders.filter((o) => !orderComplete(o.executionOrderId)
      && (dateOnly(o.dueDate) < t
        || stagesOf(o.executionOrderId).some((s) => reportStageLate(s, t) && !stageDone(s)))).length;
    center.pendingApprovals = stages.filter(
      (s) => s.status === 'Done' && s.qualityStatus !== 'Approved',
    ).length;
    center.deliveriesThisWeek = orders.filter((o) => !orderComplete(o.executionOrderId)
      && dateOnly(o.dueDate) >= t && dateOnly(o.dueDate) <= addDays(t, 7)).length;
    center.lateSamples = samples.filter((s) => s.late).length;
    buildPremium(center, ctx);
  }

  if (gates.operational) {
    center.reports.push(stageProductivityReport(ctx, data.stageMaxDays || {}));
    center.reports.push(clientDelaysReport(ctx, data.excuses || [], data.dateRequests || []));
    center.reports.push(departmentLoadReport(ctx));
  }
  if (gates.maintenance && data.maintenance) {
    center.reports.push(maintenanceReport(ctx, data.maintenance));
  }
  if (gates.materials && data.materials) {
    center.reports.push(materialsReport(ctx, data.materials));
  }
  if (gates.operational) {
    center.reports.push(samplesReport(ctx));
  }
  if (gates.profitability && data.profit) {
    center.reports.push(profitabilityReport(ctx, data.profit));
  }
  return center;
}

// ─── اللوحة التنفيذية: مؤشرات ونبض وعبء وخط أسبوع وقرارات ────
// بيانات تشغيلية فقط — تُبنى فقط لمن يجتاز canOperational.
function buildPremium(center, ctx) {
  const { today: t, orders, stages, samples, stagesOf, orderComplete, clientOf, planByOrder } = ctx;
  const days14 = Array.from({ length: 14 }, (_, i) => addDays(t, i - 13));
  const sameDay = (value, day) => {
    const d = dateOnly(value);
    return Boolean(d) && d.getTime() === day.getTime();
  };

  center.pulse = days14.map((d) => ({
    label: d.getTime() === t.getTime() ? 'اليوم' : weekdayAr(d),
    date: isoDate(d),
    started: stages.filter((s) => sameDay(s.actualStart, d)).length,
    completed: stages.filter((s) => sameDay(s.actualEnd, d)).length,
    isToday: d.getTime() === t.getTime(),
  }));

  const lateOrders = orders
    .filter((o) => !orderComplete(o.executionOrderId)
      && (dateOnly(o.dueDate) < t
        || stagesOf(o.executionOrderId).some((s) => reportStageLate(s, t) && !stageDone(s))))
    .sort((a, b) => dateOnly(a.dueDate) - dateOnly(b.dueDate));
  const oldestDelay = lateOrders.length
    ? Math.max(0, diffDays(t, lateOrders[0].dueDate)) : 0;
  center.lateKpi = {
    chip: lateOrders.length ? `أقدمها ${oldestDelay} يومًا` : 'لا تأخير',
    sub: lateOrders.length
      ? `أقدمها: ${clientOf(lateOrders[0].executionOrderId)} — موعد ${slashDate(lateOrders[0].dueDate)}`
      : 'كل الخطط في موعدها',
    spark: days14.map((d) => stages.filter((s) => sameDay(s.plannedEnd, d)
      && (!s.actualEnd || dateOnly(s.actualEnd) > d)).length),
  };

  const pending = stages.filter(
    (s) => s.status === 'Done' && s.qualityStatus !== 'Approved',
  );
  const oldestWait = pending.filter((s) => s.actualEnd)
    .reduce((max, s) => Math.max(max, diffDays(t, s.actualEnd)), 0);
  const pendingByStage = [...groupBy(pending, (s) => s.stageName).entries()]
    .sort((a, b) => b[1].length - a[1].length).slice(0, 2);
  center.pendingKpi = {
    chip: pending.length ? `أقدمها منذ ${oldestWait} يوم` : 'لا انتظار',
    sub: pending.length
      ? pendingByStage.map(([name, rows]) => `${name} (${rows.length})`).join('، ')
      : 'لا مراحل بانتظار الاعتماد',
    spark: days14.map((d) => stages.filter((s) => sameDay(s.actualEnd, d)
      && s.qualityStatus !== 'Approved').length),
  };

  const weekOrders = orders
    .filter((o) => !orderComplete(o.executionOrderId)
      && dateOnly(o.dueDate) >= t && dateOnly(o.dueDate) <= addDays(t, 7))
    .sort((a, b) => dateOnly(a.dueDate) - dateOnly(b.dueDate));
  const onTimeWeek = weekOrders.filter(
    (o) => !stagesOf(o.executionOrderId).some((s) => reportStageLate(s, t) && !stageDone(s)),
  ).length;
  center.deliveriesKpi = {
    chip: weekOrders.length ? `${onTimeWeek} على الموعد` : 'لا تسليمات',
    sub: weekOrders.length
      ? `أقرب تسليم: ${clientOf(weekOrders[0].executionOrderId)} — ${weekdayAr(weekOrders[0].dueDate)} ${slashDate(weekOrders[0].dueDate)}`
      : 'لا تسليمات هذا الأسبوع',
    spark: days14.map((d) => orders.filter((o) => sameDay(o.dueDate, d)).length),
  };

  const lateSamples = samples.filter((s) => s.late)
    .sort((a, b) => (dateOnly(a.dueAt) || t) - (dateOnly(b.dueAt) || t));
  center.samplesKpi = {
    chip: lateSamples.length ? 'جزاء يقترب' : 'في الموعد',
    sub: lateSamples.length
      ? `${clientOf(lateSamples[0].orderId)} — ${lateSamples[0].status}`
      : 'لا عينات متأخرة',
    spark: days14.map((d) => samples.filter((s) => sameDay(s.dueAt, d)
      && (s.late || (s.decidedAt && dateOnly(s.decidedAt) > d))).length),
  };

  // خريطة عبء الأقسام: أعلى تزامن يومي في كل أسبوع من أربعة
  const heatRaw = [];
  for (const [dept, rows] of groupBy(stages, (s) => s.stageName)) {
    const upcoming = rows.filter((s) => !stageDone(s) && s.plannedStart && s.plannedEnd
      && dateOnly(s.plannedEnd) >= t && dateOnly(s.plannedStart) <= addDays(t, 27));
    if (!upcoming.length) continue;
    const counts = [];
    for (let w = 0; w < 4; w += 1) {
      let max = 0;
      for (let i = 0; i < 7; i += 1) {
        const d = addDays(t, w * 7 + i);
        max = Math.max(max, upcoming.filter(
          (s) => dateOnly(s.plannedStart) <= d && dateOnly(s.plannedEnd) >= d,
        ).length);
      }
      counts.push(max);
    }
    heatRaw.push({ dept, counts });
  }
  const heatMax = heatRaw.flatMap((h) => h.counts).reduce((a, b) => Math.max(a, b), 0);
  center.heat = heatRaw
    .sort((a, b) => b.counts.reduce((x, y) => x + y, 0) - a.counts.reduce((x, y) => x + y, 0))
    .slice(0, 5)
    .map((h) => ({
      dept: h.dept,
      counts: h.counts,
      percents: h.counts.map((c) => (heatMax > 0 ? Math.floor((c * 100) / heatMax) : 0)),
    }));
  const busiestHeat = [...center.heat]
    .sort((a, b) => Math.max(...b.percents) - Math.max(...a.percents))[0];
  center.heatBusiest = busiestHeat && Math.max(...busiestHeat.percents) > 0
    ? `الأعلى: ${busiestHeat.dept}` : '';

  // خط الأسبوع (السبت إلى الجمعة)
  const weekStart = addDays(t, -(((t.getUTCDay() - 6) + 7) % 7));
  const weekEnd = addDays(weekStart, 6);
  center.weekDays = Array.from({ length: 7 }, (_, i) => weekdayAr(addDays(weekStart, i)));
  center.todayPct = ((diffDays(t, weekStart) + 0.5) * 100) / 7;
  center.weekLabel = `${slashDate(weekStart)} — ${slashDate(weekEnd)}`;
  const maintenancePlanIds = new Set(ctx.plans
    .filter((p) => p.planKind === 'Maintenance').map((p) => p.planId));
  let gantt = stages
    .filter((s) => !stageDone(s) && s.plannedStart && s.plannedEnd
      && dateOnly(s.plannedStart) <= weekEnd && dateOnly(s.plannedEnd) >= weekStart)
    .sort((a, b) => dateOnly(a.plannedEnd) - dateOnly(b.plannedEnd))
    .slice(0, 5)
    .map((s) => {
      const plan = ctx.plans.find((p) => p.planId === s.planId);
      const isMaint = maintenancePlanIds.has(s.planId);
      const orderId = plan && !isMaint ? plan.executionOrderId : 0;
      const start = Math.max(0, diffDays(s.plannedStart, weekStart));
      const end = Math.min(7, diffDays(s.plannedEnd, weekStart) + 1);
      const lateDays = dateOnly(s.plannedEnd) < t ? diffDays(t, s.plannedEnd) : 0;
      return {
        stage: s.stageName,
        client: ctx.clientOfPlan(s.planId),
        orderCode: ctx.codeOfPlan(s.planId),
        startPct: (start * 100) / 7,
        widthPct: Math.max(4, ((end - start) * 100) / 7),
        label: lateDays > 0
          ? `${s.stageName} — متأخر ${lateDays} يوم`
          : `${s.stageName} — تنتهي ${weekdayAr(s.plannedEnd)}`,
        tone: lateDays > 0 ? 'red' : (s.status === 'Started' ? 'teal' : 'gold'),
        link: ctx.linkOfPlan(s.planId),
        executionOrderId: orderId || null,
        planId: s.planId,
      };
    });
  const weekSample = samples
    .filter((sm) => !sm.decidedAt && sm.dueAt
      && (sm.late || (dateOnly(sm.dueAt) >= weekStart && dateOnly(sm.dueAt) <= weekEnd)))
    .sort((a, b) => dateOnly(a.dueAt) - dateOnly(b.dueAt))[0];
  if (weekSample) {
    const sStart = Math.max(0, diffDays(weekSample.sentAt || weekStart, weekStart));
    let sEnd = Math.min(7, diffDays(weekSample.dueAt, weekStart) + 1);
    if (sEnd <= sStart) sEnd = Math.min(7, sStart + 1);
    gantt.splice(Math.min(2, gantt.length), 0, {
      stage: 'عينة',
      client: clientOf(weekSample.orderId),
      orderCode: orderCode(weekSample.orderId),
      startPct: (sStart * 100) / 7,
      widthPct: Math.max(10, ((sEnd - sStart) * 100) / 7),
      label: `عينة — ${weekSample.status}`,
      tone: 'purple',
      link: planLink(weekSample.orderId, planByOrder.get(weekSample.orderId)?.planId ?? null),
      executionOrderId: weekSample.orderId,
      planId: null,
    });
    gantt = gantt.slice(0, 5);
  }
  center.gantt = gantt;

  // يحتاج قرارًا اليوم — أهم ثلاثة تنبيهات
  const decisions = [];
  if (lateOrders.length) {
    const o = lateOrders[0];
    const current = stagesOf(o.executionOrderId).find((s) => !stageDone(s));
    decisions.push({
      title: `خطة تجاوزت التسليم ${Math.max(0, diffDays(t, o.dueDate))} يومًا`,
      detail: `${clientOf(o.executionOrderId)} — ${current?.stageName || 'لا خطة بعد'}`
        + (current?.workerName ? `، المسؤول ${current.workerName}` : ''),
      chip: 'عاجل', tone: 'red', reportKey: 'delays', status: 'متأخر',
      link: planLink(o.executionOrderId, planByOrder.get(o.executionOrderId)?.planId ?? null),
    });
  }
  if (lateSamples.length) {
    const sm = lateSamples[0];
    const days = sm.dueAt ? diffDays(t, sm.dueAt) : 0;
    decisions.push({
      title: `عينة متأخرة ${days} يومًا — ${sm.status}`,
      detail: `${clientOf(sm.orderId)} — المسؤول ${sm.responsible}، والجزاء يقترب إن لم يُحسم`,
      chip: days >= 2 ? 'عاجل' : 'غدًا', tone: days >= 2 ? 'red' : 'warn',
      reportKey: 'samples', status: null, link: planLink(sm.orderId, planByOrder.get(sm.orderId)?.planId ?? null),
    });
  }
  if (pending.length) {
    const oldest = [...pending].sort(
      (a, b) => (dateOnly(a.actualEnd) || t) - (dateOnly(b.actualEnd) || t),
    )[0];
    decisions.push({
      title: `${pending.length} مرحلة بانتظار الاعتماد`,
      detail: `أقدمها ${oldest.stageName} منذ ${oldestWait} يوم — الاعتماد يفتح ما بعدها`,
      chip: 'اليوم', tone: 'warn', reportKey: 'stages', status: 'بانتظار الاعتماد',
      link: stageFollowLink(),
    });
  }
  if (busiestHeat && Math.max(...busiestHeat.percents) >= 70) {
    decisions.push({
      title: `${busiestHeat.dept} عند ${Math.max(...busiestHeat.percents)}% من أعلى عبء`,
      detail: 'أسابيع مزدحمة قادمة — راجع عبء الأقسام قبل قبول مواعيد جديدة',
      chip: 'أسبوعان', tone: 'teal', reportKey: 'load', status: null,
      link: stageFollowLink(),
    });
  }
  const forecast = orders
    .filter((o) => !orderComplete(o.executionOrderId)
      && forecastOverrun(stagesOf(o.executionOrderId), o.dueDate))
    .sort((a, b) => dateOnly(a.dueDate) - dateOnly(b.dueDate));
  if (forecast.length) {
    const o = forecast[0];
    const worst = stagesOf(o.executionOrderId)
      .filter((s) => !stageDone(s) && s.plannedEnd)
      .sort((a, b) => dateOnly(b.plannedEnd) - dateOnly(a.plannedEnd))[0];
    decisions.unshift({
      title: `تجاوز متوقع للتسليم: ${worst.stageName} تنتهي ${slashDate(worst.plannedEnd)} والتسليم ${slashDate(o.dueDate)}`,
      detail: `${clientOf(o.executionOrderId)} — ${forecast.length} خطة بمراحل تنتهي بعد تسليمها`,
      chip: 'عاجل', tone: 'red', reportKey: 'delays', status: 'متأخر',
      link: planLink(o.executionOrderId, planByOrder.get(o.executionOrderId)?.planId ?? null),
    });
  }
  const undated = stages.filter(
    (s) => !stageDone(s) && (!s.plannedStart || !s.plannedEnd),
  ).length;
  if (undated > 0) {
    decisions.push({
      title: `${undated} مرحلة بلا تواريخ`,
      detail: 'مراحل غير منتهية بلا بداية أو نهاية مخطط، فلا تظهر في العبء ولا التأخير',
      chip: 'اليوم', tone: 'warn', reportKey: 'stages', status: 'لم تبدأ',
      link: stageFollowLink(),
    });
  }
  const qualityMissing = stages.filter(
    (s) => !stageDone(s) && !String(s.qualityUserName || '').trim(),
  ).length;
  if (qualityMissing > 0) {
    decisions.push({
      title: `${qualityMissing} مرحلة بلا مسؤول جودة`,
      detail: 'لا اعتماد جودة ممكنًا لهذه المراحل حتى يُسند مسؤولها',
      chip: 'اليوم', tone: 'warn', reportKey: 'stages', status: 'لم تبدأ',
      link: stageFollowLink(),
    });
  }
  center.decisions = decisions.slice(0, 3);
}

// ─── 1) إنتاجية كل مرحلة ─────────────────────────────────────
function stageProductivityReport(ctx, stageMaxDays) {
  const { today: t, filter: f, stages } = ctx;
  const scoped = stages
    .filter((s) => inPeriod(s.actualEnd || s.plannedEnd, f)
      || (s.plannedStart && s.plannedEnd
        && dateOnly(s.plannedStart) <= dateOnly(f.to)
        && dateOnly(s.plannedEnd) >= dateOnly(f.from))
      || (f.status === 'بانتظار الاعتماد' && s.status === 'Done'
        && s.qualityStatus !== 'Approved'))
    .filter((s) => matchFilter(s.stageName, f.dept)
      && matchFilter(s.workerName, f.responsible))
    .filter((s) => !f.status
      || stageStatusName(s, t) === f.status
      || (f.status === 'متأخرة' && reportStageLate(s, t)))
    .filter((s) => searchMatch(f.search, s.stageName, s.workerName));

  const report = {
    key: 'stages', title: 'إنتاجية كل مرحلة', restricted: false,
    description: 'خطط منتهية ومتأخرة، ومتوسط أيام المرحلة مقابل حدها الأقصى.',
    indicator: '', columns: ['المرحلة', 'الكل', 'منتهية', 'متأخرة', 'قيد التشغيل',
      'متوسط الأيام الفعلي', 'متوسط المخطط', 'الحد الأقصى', 'الالتزام بالموعد'],
    rows: [],
    deptOptions: distinctSorted(stages.map((s) => s.stageName)),
    responsibleOptions: distinctSorted(stages.map((s) => s.workerName)),
    statusOptions: ['لم تبدأ', 'قيد التشغيل', 'بانتظار الاعتماد', 'منتهية معتمدة', 'متأخرة'],
    miniKind: 'bars', bars: [], segments: [], statLines: [], gaugePercent: null,
  };

  const groups = [...groupBy(scoped, (s) => s.stageName).entries()]
    .sort((a, b) => Math.min(...a[1].map((s) => num(s.sortOrder)))
      - Math.min(...b[1].map((s) => num(s.sortOrder))));
  for (const [name, rows] of groups) {
    const done = rows.filter(stageDone);
    const actualDays = done
      .map((s) => (s.actualStart && s.actualEnd
        ? diffDays(s.actualEnd, s.actualStart) + 1
        : num(s.durationDays)))
      .filter((d) => d > 0);
    const onTime = done.filter((s) => !s.plannedEnd || !s.actualEnd
      || dateOnly(s.actualEnd) <= dateOnly(s.plannedEnd)).length;
    const avg = (list) => list.reduce((a, b) => a + b, 0) / list.length;
    report.rows.push({
      link: stageFollowLink(),
      cells: [
        name, String(rows.length), String(done.length),
        String(rows.filter((s) => reportStageLate(s, t)).length),
        String(rows.filter((s) => s.status === 'Started').length),
        actualDays.length ? avg(actualDays).toFixed(1) : '—',
        avg(rows.map((s) => num(s.durationDays))).toFixed(1),
        stageMaxDays[name] != null ? String(stageMaxDays[name]) : '—',
        done.length ? `${Math.floor((onTime * 100) / done.length)}%` : '—',
      ],
    });
  }
  const worst = [...report.rows]
    .sort((a, b) => Number(b.cells[3]) - Number(a.cells[3]))[0];
  report.indicator = worst && Number(worst.cells[3]) > 0
    ? `الأكثر تأخيرًا: ${worst.cells[0]} (${worst.cells[3]})`
    : 'لا مراحل متأخرة في الفترة';
  report.bars = report.rows.slice(0, 7).map((r) => ({
    label: r.cells[0],
    value: Number.parseFloat(r.cells[5]) || 0,
    display: r.cells[5] === '—' ? r.cells[0] : `${r.cells[0]} ${r.cells[5]} يوم`,
    tone: Number(r.cells[3]) > 0 ? 'red' : 'teal',
  }));
  return report;
}

// ─── 2) تأخير العملاء ────────────────────────────────────────
function clientDelaysReport(ctx, excuses, dateRequests) {
  const { today: t, filter: f, orders, stagesOf, orderComplete, clientOf, invoiceRefOf, planByOrder } = ctx;
  const report = {
    key: 'delays', title: 'تأخير العملاء', restricted: false,
    description: 'خطط تجاوزت موعد التسليم بسبب كل تأخير ومسؤوله.',
    indicator: '', columns: ['العميل', 'أمر التنفيذ', 'الفاتورة', 'موعد التسليم',
      'أيام التأخير', 'المرحلة الحالية', 'المسؤول', 'سبب التأخير', 'الحالة'],
    rows: [], deptOptions: [], responsibleOptions: [],
    statusOptions: ['متأخر', 'يستحق خلال أسبوع', 'في الموعد'],
    miniKind: 'stats', bars: [], segments: [], statLines: [], gaugePercent: null,
  };
  const rows = [];
  for (const o of orders) {
    if (orderComplete(o.executionOrderId)) continue;
    const current = stagesOf(o.executionOrderId).find((s) => !stageDone(s));
    const delay = diffDays(t, o.dueDate);
    const status = delay > 0 ? 'متأخر'
      : dateOnly(o.dueDate) <= addDays(t, 7) ? 'يستحق خلال أسبوع' : 'في الموعد';
    if (!inPeriod(o.dueDate, f) && status !== 'متأخر'
      && !(status === 'يستحق خلال أسبوع' && f.status === 'يستحق خلال أسبوع')) continue;
    if (!matchFilter(current?.stageName, f.dept)
      || !matchFilter(current?.workerName, f.responsible)) continue;
    if (f.status && status !== f.status) continue;
    const client = clientOf(o.executionOrderId);
    if (!searchMatch(f.search, client, invoiceRefOf(o.executionOrderId),
      orderCode(o.executionOrderId))) continue;
    const reason = !current ? 'لا خطة بعد'
      : excuses.find((e) => e.stageId === current.stageId)?.note
        || dateRequests.find((r) => r.stageId === current.stageId)?.reason
        || current.note || '—';
    rows.push({
      delay,
      row: {
        link: planLink(o.executionOrderId, planByOrder.get(o.executionOrderId)?.planId ?? null),
        cells: [
          client, orderCode(o.executionOrderId), invoiceRefOf(o.executionOrderId),
          slashDate(o.dueDate), delay > 0 ? String(delay) : '0',
          current?.stageName || 'لا خطة بعد', current?.workerName || '—',
          reason, status,
        ],
      },
    });
    if (current?.stageName) report.deptOptions.push(current.stageName);
    if (current?.workerName) report.responsibleOptions.push(current.workerName);
  }
  report.rows = rows.sort((a, b) => b.delay - a.delay).map((r) => r.row);
  report.deptOptions = distinctSorted(report.deptOptions);
  report.responsibleOptions = distinctSorted(report.responsibleOptions);
  const lateRows = report.rows.filter((r) => r.cells[8] === 'متأخر');
  const oldest = report.rows.reduce(
    (max, r) => Math.max(max, Number(r.cells[4]) || 0), 0,
  );
  report.indicator = lateRows.length
    ? `${lateRows.length} خطط متأخرة — أقدمها ${oldest} يومًا`
    : 'لا تأخير عن التسليم';
  report.statLines = [
    {
      label: 'أقدم خطة متأخرة',
      value: lateRows.length ? `${oldest} يومًا` : '—',
      tone: lateRows.length ? 'red' : '',
    },
    {
      label: 'متوسط التأخير',
      value: lateRows.length
        ? `${Math.round(lateRows.reduce((a, r) => a + Number(r.cells[4]), 0) / lateRows.length)} أيام`
        : '—',
      tone: '',
    },
  ];
  return report;
}

// ─── 3) عبء الأقسام ──────────────────────────────────────────
function departmentLoadReport(ctx) {
  const { today: t, filter: f, stages, clientOfPlan } = ctx;
  const report = {
    key: 'load', title: 'عبء الأقسام', restricted: false,
    description: 'خطة كل قسم عبر العملاء، والازدحام القادم في الأسابيع التالية.',
    indicator: '', columns: ['القسم / المرحلة', 'جارية الآن', 'تبدأ خلال أسبوع',
      'تبدأ خلال 4 أسابيع', 'أعلى ازدحام يومي', 'عملاء', 'متأخرة', 'مسؤولون'],
    rows: [],
    deptOptions: distinctSorted(stages.map((s) => s.stageName)),
    responsibleOptions: distinctSorted(stages.map((s) => s.workerName)),
    statusOptions: ['مزدحم', 'متأخرة فيه مراحل', 'هادئ'],
    miniKind: 'stack', bars: [], segments: [], statLines: [], gaugePercent: null,
  };
  const groups = [...groupBy(stages, (s) => s.stageName).entries()]
    .sort((a, b) => Math.min(...a[1].map((s) => num(s.sortOrder)))
      - Math.min(...b[1].map((s) => num(s.sortOrder))));
  for (const [name, all] of groups) {
    if (!matchFilter(name, f.dept)) continue;
    if (!searchMatch(f.search, name)) continue;
    const scoped = all.filter((s) => matchFilter(s.workerName, f.responsible));
    if (!scoped.length) continue;
    const upcoming = scoped.filter((s) => !stageDone(s) && s.plannedStart && s.plannedEnd
      && dateOnly(s.plannedEnd) >= t && dateOnly(s.plannedStart) <= addDays(t, 28));
    let congestion = 0;
    for (let i = 0; i <= 28; i += 1) {
      const d = addDays(t, i);
      congestion = Math.max(congestion, upcoming.filter(
        (s) => dateOnly(s.plannedStart) <= d && dateOnly(s.plannedEnd) >= d,
      ).length);
    }
    const late = scoped.filter((s) => reportStageLate(s, t) && !stageDone(s)).length;
    const status = congestion >= 4 ? 'مزدحم' : late > 0 ? 'متأخرة فيه مراحل' : 'هادئ';
    if (f.status && status !== f.status) continue;
    const clients = new Set(upcoming.map((s) => clientOfPlan(s.planId))).size;
    report.rows.push({
      link: stageFollowLink(),
      cells: [
        name,
        String(scoped.filter((s) => s.status === 'Started').length),
        String(upcoming.filter((s) => dateOnly(s.plannedStart) <= addDays(t, 7)).length),
        String(upcoming.length), String(congestion), String(clients),
        String(late),
        String(new Set(scoped.map((s) => s.workerName).filter(Boolean)).size),
      ],
    });
  }
  const busiest = [...report.rows]
    .sort((a, b) => Number(b.cells[4]) - Number(a.cells[4]))[0];
  report.indicator = busiest && Number(busiest.cells[4]) > 0
    ? `${busiest.cells[0]} الأعلى عبئًا (${busiest.cells[4]} في يوم واحد)`
    : 'لا عبء قادم مرصود';
  const loadTotal = report.rows.reduce((a, r) => a + Number(r.cells[4]), 0);
  const tones = ['red', 'orange', 'gold', 'teal'];
  report.segments = [...report.rows]
    .sort((a, b) => Number(b.cells[4]) - Number(a.cells[4]))
    .slice(0, 4)
    .map((r, i) => ({
      label: r.cells[0], tone: tones[i],
      percent: loadTotal > 0 ? (Number(r.cells[4]) * 100) / loadTotal : 0,
    }))
    .filter((s) => s.percent > 0);
  return report;
}

// ─── 4) الصيانة والجزاءات (حجب خادمي كامل) ───────────────────
function maintenanceReport(ctx, data) {
  const { filter: f, parties, employees, gates } = ctx;
  const canCost = gates.maintenanceCost;
  const canPenalty = gates.penaltyDetail;
  const items = data.items || [];
  // التكلفة والجزاءات لا تُقرأ أصلًا إلا لأصحابها — حتى لو وصلت
  // البيانات خطأ، تُهمل هنا قبل بناء أي صف.
  const costByItem = canCost ? (data.costByItem || {}) : {};
  const penalties = canPenalty ? (data.penalties || {}) : {};
  const tx = data.tx || {};
  const products = data.products || {};
  const stageProgress = data.stageProgress || {};
  const nameOfEmployee = (id) => (id != null && employees[id] ? employees[id] : '—');

  const report = {
    key: 'maintenance', title: 'الصيانة والجزاءات', restricted: true,
    description: 'أوامر الصيانة بسبب الخطأ وموعدها، وتكلفة الشركة '
      + 'وأكثر المتسببين وتفاصيل الجزاء لأصحابها.',
    indicator: '', columns: ['أمر الصيانة', 'العميل', 'الفاتورة', 'المنتج',
      'سبب الخطأ', 'المصدر', 'متحمّل التكلفة', 'الحالة', 'مراحل الخطة',
      'تاريخ الإنشاء', 'الموعد', 'التكلفة', 'المتسبب', 'الجزاء', 'حالة الجزاء'],
    rows: [],
    deptOptions: distinctSorted(items.map((m) => nameOf(REASON_CLASSES, m.reasonClass))),
    responsibleOptions: canPenalty
      ? distinctSorted(items.map((m) => nameOfEmployee(m.responsibleEmployeeId))
        .filter((n) => n !== '—'))
      : [],
    statusOptions: Object.values(MAINTENANCE_STATUSES),
    miniKind: 'stats', bars: [], segments: [], statLines: [], gaugePercent: null,
  };

  for (const m of items) {
    const client = (m.partyId != null && parties[m.partyId])
      || (tx[m.transactionId] && parties[tx[m.transactionId].partyId]) || '—';
    const statusName = nameOf(MAINTENANCE_STATUSES, m.status);
    if (!matchFilter(nameOf(REASON_CLASSES, m.reasonClass), f.dept)) continue;
    if (canPenalty && !matchFilter(nameOfEmployee(m.responsibleEmployeeId), f.responsible)) continue;
    if (f.responsible && !canPenalty) continue;
    if (f.status && statusName !== f.status) continue;
    // البحث في الحقول التشغيلية الظاهرة للجميع فقط؛ المتسبب
    // وسبب الجزاء لا يدخلان البحث إلا لصاحب تفاصيل الجزاء،
    // فلا يتحول البحث إلى مسبار يكشف المحجوب، والتكلفة لا
    // تُبحث أصلًا.
    const penaltyForSearch = canPenalty && m.penaltyId != null
      ? penalties[m.penaltyId] : null;
    const invoiceForSearch = tx[m.transactionId];
    if (!searchMatch(
      f.search,
      client,
      String(m.maintenanceId),
      invoiceForSearch
        ? (String(invoiceForSearch.referenceNumber || '').trim()
          || `#${invoiceForSearch.transactionId}`)
        : null,
      m.productId != null ? products[m.productId] : null,
      nameOf(REASON_CLASSES, m.reasonClass),
      statusName,
      canPenalty ? nameOfEmployee(m.responsibleEmployeeId) : null,
      canPenalty ? penaltyForSearch?.reason : null,
    )) continue;

    const cost = costByItem[m.maintenanceId] != null
      ? costByItem[m.maintenanceId] : m.repairCost;
    const penalty = penaltyForSearch;
    const invoice = tx[m.transactionId];
    report.rows.push({
      link: maintenanceLink(m.maintenanceId),
      // تفاصيل الجزاء المنظمة لأصحابها فقط: لغيرهم null صراحة،
      // فلا تصل الشاشة ولا التصدير أي قيمة جزاء أصلًا.
      detail: canPenalty ? {
        maintenanceId: m.maintenanceId,
        reasonClass: nameOf(REASON_CLASSES, m.reasonClass) || '—',
        responsible: nameOfEmployee(m.responsibleEmployeeId),
        decision: m.penaltyDecision
          ? nameOf(PENALTY_DECISIONS, m.penaltyDecision)
          : 'لم يُحسم',
        type: penalty ? nameOf(PENALTY_TYPES, penalty.penaltyType) : '—',
        daysCount: penalty?.penaltyType === 'Days'
          ? qty(penalty.daysCount) : '—',
        fixedAmount: penalty?.fixedAmount != null
          ? money(penalty.fixedAmount) : '—',
        computedAmount: penalty?.computedAmount != null
          ? money(penalty.computedAmount) : '—',
        status: penalty
          ? nameOf(PENALTY_STATUSES, penalty.status)
          : (m.penaltyDecision === 'Waived' ? 'إعفاء' : 'لم يُحسم'),
        reason: String(penalty?.reason || '').trim() || '—',
        targetMonth: String(penalty?.targetMonth || '').trim() || '—',
        createdAt: penalty ? slashDate(penalty.createdAt) : '—',
        approvedAt: penalty ? slashDate(penalty.approvedAt) : '—',
      } : null,
      cells: [
        `#${m.maintenanceId}`, client,
        invoice
          ? (String(invoice.referenceNumber || '').trim() || `#${invoice.transactionId}`)
          : '—',
        m.productId != null && products[m.productId] ? products[m.productId] : '—',
        nameOf(REASON_CLASSES, m.reasonClass) || '—',
        nameOf(MAINTENANCE_SOURCES, m.source),
        String(m.costBearer || '').trim()
          ? nameOf(COST_BEARERS, m.costBearer) : 'لم يُحدد',
        statusName,
        stageProgress[m.maintenanceId] || 'لا خطة مراحل',
        slashDate(m.createdAt),
        slashDate(m.dueDate),
        canCost ? money(cost) : 'محجوبة',
        canPenalty ? nameOfEmployee(m.responsibleEmployeeId) : 'محجوب',
        canPenalty
          ? (m.penaltyDecision === 'Waived' ? 'إعفاء'
            : !penalty ? 'لم يُحسم'
              : penalty.penaltyType === 'Days'
                ? `${qty(penalty.daysCount)} يوم`
                : money(penalty.computedAmount ?? penalty.fixedAmount))
          : 'محجوب',
        canPenalty
          ? (penalty
            ? nameOf(PENALTY_STATUSES, penalty.status)
            : (m.penaltyDecision
              ? nameOf(PENALTY_DECISIONS, m.penaltyDecision) : '—'))
          : 'محجوبة',
      ],
    });
  }

  const company = items.filter((m) => m.costBearer === 'Company');
  if (canCost) {
    const total = company.reduce((a, m) => a
      + num(costByItem[m.maintenanceId] != null
        ? costByItem[m.maintenanceId] : (m.repairCost || 0)), 0);
    let topCauser = null;
    if (canPenalty) {
      const grouped = [...groupBy(
        company.filter((m) => m.responsibleEmployeeId != null),
        (m) => nameOfEmployee(m.responsibleEmployeeId),
      ).entries()].sort((a, b) => b[1].length - a[1].length);
      if (grouped.length) topCauser = grouped[0];
    }
    report.indicator = `على الشركة: ${company.length} أوامر بتكلفة ${money(total)} ج.م`
      + (topCauser ? ` — الأكثر تسببًا: ${topCauser[0]} (${topCauser[1].length})` : '');
  } else {
    const open = items.filter((m) => MAINTENANCE_IN_LOOP.includes(m.status)).length;
    report.indicator = `${items.length} أوامر في الفترة — ${open} مفتوحة (التكلفة محجوبة)`;
  }
  const awaitingPenalty = items.filter((m) => m.costBearer === 'Company'
    && !m.penaltyDecision && m.penaltyId == null).length;
  report.statLines = [
    { label: 'أوامر على الشركة هذا الشهر', value: String(company.length), tone: '' },
    canPenalty
      ? {
        label: 'بانتظار حسم جزاء', value: String(awaitingPenalty),
        tone: awaitingPenalty > 0 ? 'red' : '',
      }
      : {
        label: 'أوامر مفتوحة',
        value: String(items.filter((m) => MAINTENANCE_IN_LOOP.includes(m.status)).length),
        tone: '',
      },
  ];
  return report;
}

// ─── 5) خامات المصنع (محجوبة عن المعرض والمبيعات بالكامل) ────
function materialsReport(ctx, data) {
  const { filter: f, stages, clientOf, gates } = ctx;
  const canPrices = gates.materialPrices;
  const expected = data.expected || [];
  const issues = data.issues || [];
  const returns = data.returns || [];
  const materials = data.materials || {};
  const stock = data.stock || {};
  // الأسعار لا تُقرأ إلا لأصحابها — تُهمل هنا إن وصلت خطأ.
  const lastPrice = canPrices ? (data.lastPrice || {}) : {};
  const meetingOrder = data.meetingOrder || {};
  const stageById = new Map(stages.map((s) => [s.stageId, s]));
  const returnedByIssue = new Map();
  for (const r of returns) {
    returnedByIssue.set(r.issueId, (returnedByIssue.get(r.issueId) || 0) + num(r.quantity));
  }
  const issuedByExpected = new Map();
  for (const issue of issues) {
    if (issue.expectedRequestId == null) continue;
    const net = num(issue.quantity) - (returnedByIssue.get(issue.issueId) || 0);
    issuedByExpected.set(
      issue.expectedRequestId,
      (issuedByExpected.get(issue.expectedRequestId) || 0) + net,
    );
  }

  const report = {
    key: 'materials', title: 'خامات المصنع', restricted: true,
    description: 'متوقع مقابل مصروف مقابل متبقٍ لكل خطة وقسم، ومخزون الخامات.',
    indicator: '', columns: ['النوع', 'العميل / الخطة', 'القسم / المرحلة', 'الخامة',
      'متوقع', 'مصروف', 'متبقٍ', 'الوحدة', 'المخزون الحالي', 'آخر سعر',
      'قيمة المخزون', 'الحالة'],
    rows: [],
    deptOptions: distinctSorted(stages.map((s) => s.stageName)),
    responsibleOptions: distinctSorted(expected.map((r) => r.ownerName)),
    statusOptions: ['متبقٍ صرفه', 'اكتمل الصرف', 'مخزون منخفض'],
    miniKind: 'stack', bars: [], segments: [], statLines: [], gaugePercent: null,
  };

  let totalExpected = 0;
  let totalRemaining = 0;
  let totalIssued = 0;
  const sortedExpected = [...expected].sort(
    (a, b) => (dateOnly(b.createdAt) || 0) - (dateOnly(a.createdAt) || 0),
  );
  for (const r of sortedExpected) {
    const stageName = r.stageId != null && stageById.has(r.stageId)
      ? stageById.get(r.stageId).stageName : '—';
    const issued = issuedByExpected.get(r.requestId) || 0;
    const remaining = Math.max(0, num(r.quantity) - issued);
    const status = remaining > 0 ? 'متبقٍ صرفه' : 'اكتمل الصرف';
    if (!matchFilter(stageName, f.dept) || !matchFilter(r.ownerName, f.responsible)) continue;
    if (f.status && status !== f.status) continue;
    const orderId = meetingOrder[r.meetingId] || 0;
    const client = orderId > 0 ? clientOf(orderId) : '—';
    if (!searchMatch(f.search, client, r.materialName)) continue;
    totalExpected += num(r.quantity);
    totalRemaining += remaining;
    totalIssued += issued;
    const stockQty = r.materialId != null && stock[r.materialId] != null
      ? num(stock[r.materialId]) : null;
    const price = canPrices && r.materialId != null && lastPrice[r.materialId] != null
      ? num(lastPrice[r.materialId]) : null;
    report.rows.push({
      link: orderId > 0 ? planLink(orderId, ctx.planByOrder.get(orderId)?.planId ?? null) : materialIssuesLink(),
      cells: [
        'خطة', client, stageName, r.materialName,
        qty(r.quantity), qty(issued), qty(remaining), r.unit || '—',
        stockQty != null ? qty(stockQty) : '—',
        canPrices ? money(price) : 'محجوب',
        canPrices && price != null && stockQty != null
          ? money(price * stockQty) : 'محجوبة',
        status,
      ],
    });
  }

  const stockEntries = Object.entries(stock)
    .sort((a, b) => String(materials[a[0]]?.name || '')
      .localeCompare(String(materials[b[0]]?.name || ''), 'ar'));
  for (const [materialId, stockQtyRaw] of stockEntries) {
    const mat = materials[materialId];
    if (!mat) continue;
    const stockQty = num(stockQtyRaw);
    const low = mat.minLevel != null && stockQty < num(mat.minLevel);
    const status = low ? 'مخزون منخفض' : 'متوفر';
    if (f.status && status !== f.status) continue;
    if (f.dept || f.responsible) continue;
    if (!searchMatch(f.search, mat.name)) continue;
    const price = canPrices && lastPrice[materialId] != null
      ? num(lastPrice[materialId]) : null;
    report.rows.push({
      link: materialStockLink(),
      cells: [
        'مخزون', '—', '—', mat.name, '—', '—', '—', mat.unit,
        qty(stockQty), canPrices ? money(price) : 'محجوب',
        canPrices && price != null ? money(price * stockQty) : 'محجوبة',
        status,
      ],
    });
  }

  report.indicator = totalExpected > 0
    ? `المتبقي من المتوقع: ${Math.round((totalRemaining * 100) / totalExpected)}%`
    : 'لا خامات متوقعة في الفترة';
  const lowStock = Object.entries(stock).filter(([id, q]) => materials[id]
    && materials[id].minLevel != null && num(q) < num(materials[id].minLevel)).length;
  if (totalExpected > 0) {
    const factor = lowStock > 0 ? 0.88 : 1;
    report.segments = [
      {
        label: `مصروف ${Math.round((totalIssued * 100) / totalExpected)}%`,
        percent: ((totalIssued * 100) / totalExpected) * factor, tone: 'teal',
      },
      {
        label: 'متبقٍ',
        percent: ((totalRemaining * 100) / totalExpected) * factor, tone: 'gold',
      },
      { label: `منخفض ${lowStock}`, percent: lowStock > 0 ? 12 : 0, tone: 'orange' },
    ];
  }
  report.statLines = [{
    label: 'خامات دون الحد الأدنى', value: String(lowStock),
    tone: lowStock > 0 ? 'red' : '',
  }];
  return report;
}

// ─── 6) العينات ──────────────────────────────────────────────
function samplesReport(ctx) {
  const { today: t, filter: f, samples, clientOf, invoiceRefOf, gates } = ctx;
  const canPenalty = gates.penaltyDetail;
  const report = {
    key: 'samples', title: 'العينات', restricted: false,
    description: 'عينات متأخرة وجزاءاتها، ومتوسط زمن اعتماد العميل.',
    indicator: '', columns: ['العميل', 'أمر التنفيذ', 'الفاتورة', 'أُرسلت', 'الموعد',
      'قرار العميل / التسليم', 'أيام التأخير', 'المسؤول', 'الجزاء', 'الحالة'],
    rows: [],
    deptOptions: [],
    responsibleOptions: distinctSorted(
      samples.map((s) => s.responsible).filter((n) => n && n !== '—'),
    ),
    statusOptions: distinctSorted(samples.map((s) => s.status)),
    miniKind: 'gauge', bars: [], segments: [], statLines: [], gaugePercent: null,
  };
  const sorted = [...samples].sort((a, b) => Number(b.late) - Number(a.late)
    || (dateOnly(a.dueAt) || t) - (dateOnly(b.dueAt) || t));
  for (const s of sorted) {
    if (!inPeriod(s.sentAt || s.dueAt, f) && !s.late) continue;
    if (!matchFilter(s.responsible, f.responsible)) continue;
    if (f.status && s.status !== f.status) continue;
    const client = clientOf(s.orderId);
    if (!searchMatch(f.search, client, invoiceRefOf(s.orderId))) continue;
    const delay = s.late && s.dueAt ? diffDays(t, s.dueAt) : 0;
    report.rows.push({
      link: planLink(s.orderId, ctx.planByOrder.get(s.orderId)?.planId ?? null),
      cells: [
        client, orderCode(s.orderId), invoiceRefOf(s.orderId),
        slashDate(s.sentAt), slashDate(s.dueAt), slashDate(s.decidedAt),
        delay > 0 ? String(delay) : '0',
        s.responsible, canPenalty ? (s.penalty || '—') : 'محجوب',
        s.late ? 'متأخرة' : s.status,
      ],
    });
  }
  const decided = samples.filter((s) => s.sentAt && s.decidedAt);
  const avg = decided.length
    ? decided.reduce((a, s) => a + diffDays(s.decidedAt, s.sentAt), 0) / decided.length
    : null;
  const late = samples.filter((s) => s.late).length;
  report.indicator = late > 0
    ? `${late} عينات متأخرة الآن${avg != null ? ` — متوسط اعتماد العميل ${avg.toFixed(1)} يوم` : ''}`
    : avg != null ? `متوسط اعتماد العميل ${avg.toFixed(1)} يوم` : 'لا عينات متأخرة';
  const judged = samples.filter((s) => s.dueAt && (s.decidedAt || s.late));
  const inTime = judged.filter(
    (s) => s.decidedAt && dateOnly(s.decidedAt) <= dateOnly(s.dueAt),
  ).length;
  report.gaugePercent = judged.length
    ? Math.floor((inTime * 100) / judged.length) : null;
  report.statLines = [
    { label: 'في المهلة', value: String(inTime), tone: '' },
    { label: 'متأخرة الآن', value: String(late), tone: late > 0 ? 'red' : '' },
  ];
  return report;
}

// ─── 7) ربحية الفاتورة بعد الصيانة (أدمن/مدير حسابات فقط) ────
function tierOf(tier, notes) {
  if (String(tier || '').trim()) return tier;
  const n = String(notes || '');
  if (/^\[CClass\]/i.test(n)) return 'CClass';
  if (/^\[Elite\]/i.test(n)) return 'Elite';
  return 'Premium';
}

function profitabilityReport(ctx, data) {
  const { filter: f, parties, employees, stagesOf } = ctx;
  const invoices = data.invoices || [];
  const details = data.details || [];
  const maintenanceCost = data.maintenanceCost || {};
  const orderByTx = data.orderByTx || {};
  const report = {
    key: 'profit', title: 'ربحية الفاتورة بعد الصيانة', restricted: true,
    description: 'ربح كل فاتورة وعميل ومنتج بعد تحميل صيانة الشركة، بمنهجية ربح الفاتورة القائمة.',
    indicator: '', columns: ['العميل', 'الفاتورة', 'التاريخ', 'المنتجات', 'صافي البيع',
      'تكلفة البيع', 'الربح قبل الصيانة', 'صيانة على الشركة', 'الربح بعد الصيانة',
      'الهامش', 'الحالة'],
    rows: [], deptOptions: [], responsibleOptions: [],
    statusOptions: Object.values(INVOICE_STATUSES),
    miniKind: 'bars', bars: [], segments: [], statLines: [], gaugePercent: null,
  };
  let totalBefore = 0;
  let totalMaintenance = 0;
  for (const inv of invoices) {
    const client = parties[inv.partyId] || '—';
    const responsible = inv.empId != null && employees[inv.empId]
      ? employees[inv.empId] : '—';
    const orderId = orderByTx[inv.transactionId];
    const dept = orderId
      ? stagesOf(orderId).find((s) => !stageDone(s))?.stageName : null;
    const statusName = INVOICE_STATUSES[inv.invoiceStatus] || inv.invoiceStatus || '—';
    if (dept) report.deptOptions.push(dept);
    if (responsible !== '—') report.responsibleOptions.push(responsible);
    if (!matchFilter(dept, f.dept) || !matchFilter(responsible, f.responsible)) continue;
    if (f.status && statusName !== f.status) continue;
    if (!searchMatch(f.search, client, inv.referenceNumber)) continue;

    const lines = details.filter((d) => d.transactionId === inv.transactionId);
    const cost = lines.reduce((sum, d) => {
      const tier = tierOf(d.pricingTier, d.notes);
      let unit;
      if (d.selectedAlternativeId != null) {
        unit = tier === 'CClass' ? num(d.altC)
          : tier === 'Elite' ? num(d.altE ?? d.altP) : num(d.altP);
      } else {
        unit = tier === 'CClass' ? num(d.purchasePriceCClass)
          : tier === 'Elite' ? num(d.purchasePriceElite ?? d.purchasePrice)
            : num(d.purchasePrice);
      }
      return sum + Math.round(num(d.quantity) * unit * 100) / 100;
    }, 0);
    const net = num(inv.netTotalAmount ?? inv.totalAmount);
    const maint = num(maintenanceCost[inv.transactionId] || 0);
    const before = cost > 0 ? net - cost : null;
    const after = before != null ? before - maint : null;
    if (before != null) {
      totalBefore += before;
      totalMaintenance += maint;
    }
    const productNames = [...new Set(lines.map((l) => l.productName))];
    report.rows.push({
      link: orderId ? planLink(orderId, ctx.planByOrder.get(orderId)?.planId ?? null) : invoiceLink(inv.transactionId),
      cells: [
        client,
        String(inv.referenceNumber || '').trim() || `#${inv.transactionId}`,
        slashDate(inv.transactionDate),
        productNames.slice(0, 3).join('، ') + (productNames.length > 3 ? '…' : ''),
        money(net), cost > 0 ? money(cost) : 'غير معلومة',
        money(before), money(maint), money(after),
        after != null && net !== 0 ? `${((after * 100) / net).toFixed(1)}%` : '—',
        statusName,
      ],
    });
  }
  report.deptOptions = distinctSorted(report.deptOptions);
  report.responsibleOptions = distinctSorted(report.responsibleOptions);
  report.indicator = totalMaintenance > 0
    ? `ربح ${money(totalBefore)} − صيانة ${money(totalMaintenance)} = ${money(totalBefore - totalMaintenance)} ج.م`
    : 'لا صيانة على الشركة محمّلة في الفترة';
  report.bars = report.rows
    .map((r) => ({
      row: r,
      after: Number.parseFloat(String(r.cells[8]).replace(/,/g, '')),
    }))
    .filter((x) => Number.isFinite(x.after))
    .slice(0, 5)
    .map((x, i) => ({
      label: x.row.cells[1],
      value: Math.abs(x.after),
      display: `${x.row.cells[1]}: ${x.row.cells[8]}`,
      tone: x.after < 0 ? 'red' : i === 2 ? 'navy' : 'gold',
    }));
  return report;
}

// ─── لوحة متابعة التصنيع (ProductionDashboard.razor) ──────────
// كل أمر تنفيذ معتمد وصيانة محفوظة: مرحلته الحالية وما اكتمل
// وما تبقّى والتأخير، بأوضاع العرض الأربعة (بطاقات/تقويم/
// بورد/تايم لاين) تُشتق في التطبيق من الصفوف نفسها كما في
// بلازور. لا مبالغ في أي صف.
function fullyClosed(stage, maintenance = false) {
  return stage.status === 'Done'
    && stage.qualityStatus === 'Approved'
    && Boolean(stage.productionApprovedAt)
    && Boolean(stage.factoryApprovedAt)
    && (maintenance || Boolean(stage.executionApprovedAt));
}

function buildDashboard(data, today = new Date()) {
  const t = dateOnly(today);
  const orders = data.orders || [];
  const plans = data.plans || [];
  const stages = data.stages || [];
  const excuses = data.excuses || [];
  const maintenanceInfo = data.maintenanceInfo || {};
  const stagesByPlan = groupBy(stages, (s) => s.planId);
  const planByOrder = new Map();
  for (const plan of plans) {
    if (plan.planKind === 'Maintenance') continue;
    if (!planByOrder.has(plan.executionOrderId)) {
      planByOrder.set(plan.executionOrderId, plan);
    }
  }

  const buildRow = ({
    orderId, customerName, dueDate, plan, isMaintenance, number, invoiceNumber,
  }) => {
    const mine = plan
      ? [...(stagesByPlan.get(plan.planId) || [])]
        .sort((a, b) => num(a.sortOrder) - num(b.sortOrder)
          || (dateOnly(a.plannedStart) || new Date(8640000000000000))
            - (dateOnly(b.plannedStart) || new Date(8640000000000000)))
      : [];
    const running = mine.filter((s) => stageRunning(s, t));
    const waiting = mine.filter(
      (s) => s.status === 'Done' && s.qualityStatus !== 'Approved',
    );
    const closing = mine.filter((s) => s.status === 'Done'
      && s.qualityStatus === 'Approved' && !fullyClosed(s, isMaintenance));
    const passed = mine.filter((s) => fullyClosed(s, isMaintenance)).length;
    const complete = mine.length > 0 && passed === mine.length;
    const shown = running.length ? running
      : waiting.length ? waiting
        : closing.length ? closing
          : mine.filter((s) => s.status === 'Pending').slice(0, 1);
    const overdue = mine.filter((s) => stageLate(s, t));
    const state = running.length ? 'قيد التشغيل'
      : waiting.length ? 'بانتظار الجودة'
        : closing.length ? 'بانتظار الاعتماد'
          : complete ? 'مكتمل'
            : plan?.status === 'Saved' ? 'لم تبدأ' : 'بدون خطة';
    const current = shown.length
      ? shown.map((s) => s.stageName).join('، ') : 'لا توجد مرحلة';
    const due = dateOnly(dueDate);
    const dueLate = !complete && due && t > due ? diffDays(t, due) : 0;
    const stageLateDays = overdue.length
      ? Math.max(...overdue.map((s) => diffDays(t, s.plannedEnd))) : 0;
    const focus = [...overdue].sort(
      (a, b) => dateOnly(a.plannedEnd) - dateOnly(b.plannedEnd),
    )[0] || [...shown].sort(
      (a, b) => (dateOnly(a.plannedEnd) || new Date(8640000000000000))
        - (dateOnly(b.plannedEnd) || new Date(8640000000000000)),
    )[0];
    const stageLeft = !focus || focus.status !== 'Started' || !focus.plannedEnd
      || t > dateOnly(focus.plannedEnd)
      ? null : diffDays(focus.plannedEnd, t);
    const where = {
      'قيد التشغيل': `الآن في مرحلة ${current}`,
      'بانتظار الجودة': `بانتظار اعتماد جودة ${current}`,
      'بانتظار الاعتماد': `بانتظار اعتماد الإدارة ${current}`,
      'مكتمل': 'اكتملت كل مراحله',
      'لم تبدأ': 'خطته محفوظة ولم تبدأ مرحلة',
    }[state] || (mine.length === 0 ? 'بدون خطة إنتاج' : 'خطته لم تُحفظ');
    const time = complete ? 'والمراحل كلها معتمدة'
      : due && due.getTime() === t.getTime() ? 'والتنفيذ اليوم'
        : dueLate > 0 ? `متأخر ${dueLate} يوم عن التنفيذ`
          : `باقي ${due ? diffDays(due, t) : 0} يوم على التنفيذ`;
    const stageBit = stageLateDays > 0
      ? ` المرحلة متأخرة ${stageLateDays} يوم عن نهايتها.`
      : stageLeft != null ? ` باقي ${stageLeft} يوم في المرحلة الحالية.` : '';
    const remainText = dueLate > 0 ? `متأخر ${dueLate} يوم`
      : stageLateDays > 0 ? `المرحلة متأخرة ${stageLateDays} يوم`
        : due && due.getTime() === t.getTime() ? 'التنفيذ اليوم'
          : complete ? 'مكتمل'
            : `باقي ${due ? diffDays(due, t) : 0} يوم`;
    const alerts = [];
    if (stageLateDays > 0) alerts.push(`مرحلة قيد التشغيل تجاوزت نهايتها بـ ${stageLateDays} يوم`);
    if (dueLate > 0) alerts.push(`انقضى تاريخ التنفيذ منذ ${dueLate} يوم`);

    const bars = [];
    const dated = mine.filter((s) => s.plannedStart && s.plannedEnd);
    let axisStart = null;
    let axisEnd = null;
    if (dated.length) {
      axisStart = dated.reduce(
        (min, s) => (dateOnly(s.plannedStart) < min ? dateOnly(s.plannedStart) : min),
        dateOnly(dated[0].plannedStart),
      );
      axisEnd = [due, t, ...dated.map((s) => dateOnly(s.plannedEnd))]
        .filter(Boolean)
        .reduce((max, d) => (d > max ? d : max), axisStart);
      if (axisEnd < axisStart) axisEnd = axisStart;
      const span = Math.max(1, diffDays(axisEnd, axisStart) + 1);
      const laneEnds = [];
      dated.forEach((stage, index) => {
        let lane = laneEnds.findIndex((end) => dateOnly(stage.plannedStart) > end);
        if (lane < 0) {
          lane = laneEnds.length;
          laneEnds.push(dateOnly(stage.plannedEnd));
        } else {
          laneEnds[lane] = dateOnly(stage.plannedEnd);
        }
        let leftPct = Math.min(99, Math.max(
          0, (diffDays(stage.plannedStart, axisStart) * 100) / span,
        ));
        let widthPct = (Math.max(1, diffDays(stage.plannedEnd, stage.plannedStart) + 1)
          * 100) / span;
        if (leftPct + widthPct > 100) widthPct = 100 - leftPct;
        if (widthPct < 1.8) widthPct = 1.8;
        const late = stageLate(stage, t);
        const css = late ? 'late'
          : stageRunning(stage, t) ? 'live'
            : fullyClosed(stage, isMaintenance) ? 'done'
              : stage.status === 'Done' ? 'wait' : 'pending';
        bars.push({
          index: index + 1,
          stageId: stage.stageId,
          name: stage.stageName,
          css,
          lane,
          fill: elapsedPercent(stage, t),
          leftPct,
          widthPct,
          showLabel: widthPct >= 8,
          startText: slashDate(stage.plannedStart),
          endText: slashDate(stage.plannedEnd),
          plannedStart: isoDate(stage.plannedStart),
          plannedEnd: isoDate(stage.plannedEnd),
          days: Math.max(1, diffDays(stage.plannedEnd, stage.plannedStart) + 1),
          stateText: late ? 'متأخرة وما زالت قيد التشغيل'
            : fullyClosed(stage, isMaintenance) ? 'اكتملت واعتُمدت'
              : stage.status === 'Done' && stage.qualityStatus === 'Approved'
                ? 'بانتظار الاعتماد'
                : stage.status === 'Done' ? 'بانتظار الجودة'
                  : stageStatusText(stage, t),
          worker: String(stage.workerName || '').trim() || 'غير معيّن',
          quality: String(stage.qualityUserName || '').trim() || 'غير معيّن',
          lateText: late
            ? `متأخرة ${diffDays(t, stage.plannedEnd)} يوم عن نهايتها` : '',
        });
      });
      var spanDays = span;
      var laneCount = Math.max(1, laneEnds.length);
    }

    const mineIds = new Set(mine.map((s) => s.stageId));
    const openExcuses = excuses.filter((e) => mineIds.has(e.stageId));
    const name = String(customerName || '').trim() || 'عميل';
    return {
      orderId,
      executionOrderId: isMaintenance ? null : orderId,
      maintenanceId: isMaintenance ? Math.abs(orderId) : null,
      planId: plan?.planId ?? null,
      isMaintenance,
      link: isMaintenance
        ? maintenancePlanLink(plan.planId, Math.abs(orderId))
        : planLink(orderId, plan?.planId ?? null),
      number: number || orderCode(orderId),
      invoiceNumber: invoiceNumber || null,
      customerName: name,
      dueDate: isoDate(dueDate),
      currentStage: current,
      state,
      stageCount: mine.length,
      passed,
      ring: mine.length === 0 ? 0 : (passed * 100) / mine.length,
      parallel: running.length > 1,
      late: alerts.length > 0,
      remainText,
      alert: alerts.join(' · '),
      sentence: mine.length === 0
        ? `${isMaintenance ? name : `أمر ${name}`} بدون خطة. تاريخ التنفيذ ${slashDate(dueDate)}.`
        : `${isMaintenance ? name : `أمر ${name}`} ${where}، اكتمل ${passed} من ${mine.length} من المراحل، ${time}.${stageBit}`,
      ringTip: mine.length === 0
        ? 'لا توجد مراحل.' : `أُغلقت ${passed} من ${mine.length} مرحلة بالكامل.`,
      remainTip: dueLate > 0
        ? `انقضى تاريخ التنفيذ ${slashDate(dueDate)} منذ ${dueLate} يوم.`
        : stageLateDays > 0 ? 'مرحلة قيد التشغيل تجاوزت نهايتها.'
          : 'المتبقي حتى تاريخ التنفيذ، أو حتى نهاية المرحلة الحالية.',
      workerLine: focus
        ? `الموظف: ${String(focus.workerName || '').trim() || 'غير معيّن'} · الجودة: ${String(focus.qualityUserName || '').trim() || 'غير معيّن'}`
        : '',
      people: mine.map((s) => `${s.workerName || ''} ${s.qualityUserName || ''}`).join(' '),
      excuseCount: openExcuses.length,
      excuseText: openExcuses.map((e) => `${e.note} — ${e.requestedBy}`).join(' · '),
      runningWorkers: running.map((s) => s.workerName).filter(Boolean),
      lateStageNames: overdue.map((s) => s.stageName),
      qualityNames: distinctSorted(mine.map((s) => s.qualityUserName)),
      axisStart: axisStart ? isoDate(axisStart) : null,
      axisEnd: axisEnd ? isoDate(axisEnd) : null,
      spanDays: dated.length ? spanDays : 0,
      laneCount: dated.length ? laneCount : 0,
      showToday: Boolean(axisStart && axisEnd && t >= axisStart && t <= axisEnd),
      todayPct: axisStart && axisEnd
        ? Math.min(100, Math.max(0,
          (diffDays(t, axisStart) * 100)
            / Math.max(1, diffDays(axisEnd, axisStart) + 1)))
        : 0,
      duePct: axisStart && axisEnd && due
        ? Math.min(100, Math.max(0,
          (diffDays(due, axisStart) * 100)
            / Math.max(1, diffDays(axisEnd, axisStart) + 1)))
        : 0,
      ticks: axisStart && axisEnd
        ? Array.from({ length: 5 }, (_, step) => {
          const d = addDays(axisStart,
            Math.round(((diffDays(axisEnd, axisStart)) * step) / 4));
          return `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
        })
        : [],
      bars,
    };
  };

  const rows = orders.map((o) => buildRow({
    orderId: o.executionOrderId,
    customerName: o.customerName,
    dueDate: o.dueDate,
    plan: planByOrder.get(o.executionOrderId) || null,
    isMaintenance: false,
    invoiceNumber: o.invoiceNumber || null,
  }));
  for (const plan of plans) {
    if (plan.planKind !== 'Maintenance' || plan.status !== 'Saved'
      || plan.maintenanceId == null) continue;
    const info = maintenanceInfo[plan.planId];
    if (!info) continue;
    rows.push(buildRow({
      orderId: -plan.maintenanceId,
      customerName: info.name,
      dueDate: info.dueDate,
      plan,
      isMaintenance: true,
      number: `صيانة #${plan.maintenanceId}`,
    }));
  }

  const countState = (state) => rows.filter((r) => r.state === state).length;
  const loads = [...groupBy(
    rows.flatMap((r) => r.runningWorkers), (n) => n,
  ).entries()]
    .map(([name, list]) => ({ name, count: list.length }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);
  const bottleneckTop = [...groupBy(
    rows.flatMap((r) => r.lateStageNames), (n) => n,
  ).entries()].sort((a, b) => b[1].length - a[1].length)[0];

  return {
    today: isoDate(t),
    counts: {
      running: countState('قيد التشغيل'),
      quality: countState('بانتظار الجودة'),
      late: rows.filter((r) => r.late).length,
      all: rows.length,
    },
    bottleneck: bottleneckTop
      ? `${bottleneckTop[0]} متأخرة في ${bottleneckTop[1].length} أمر` : '',
    openExcuses: rows.reduce((a, r) => a + r.excuseCount, 0),
    loads,
    qualityOptions: distinctSorted(rows.flatMap((r) => r.qualityNames)),
    stageColumns: [...new Set(rows.flatMap((r) => r.bars.map((b) => b.name)))],
    rows,
  };
}

// ─── إدارة المراحل (Admin فقط) ───────────────────────────────
// المراحل عشر ثابتة لا تُضاف ولا تُحذف ولا تُعاد تسميتها من هذه
// الشاشة؛ تُعدَّل إعداداتها فقط: الحد الأقصى والترتيب والمسؤول
// الافتراضي ومسؤول الجودة الافتراضي، كلٌّ بحفظه المستقل كما في
// بلازور (SaveStageName*Async) وبنصوصه.
const STAGE_SETTING_FIELDS = {
  standardDays: {
    column: 'StandardDays',
    missingColumnMessage: 'شغّل سكربت ProductionStageNamesStandardDays.sql أولًا.',
    validate: (v) => (v != null && v < 0
      ? 'الحد الأقصى للمرحلة لا يكون سالبًا.' : null),
    success: (v) => (v != null && v > 0
      ? 'تم حفظ الحد الأقصى للمرحلة.'
      : 'أُزيل الحد الأقصى؛ لا تنبيه تجاوز لهذه المرحلة.'),
  },
  sortOrder: {
    column: 'SortOrder',
    missingColumnMessage: 'شغّل سكربت ProductionStageNamesStandardDays.sql أولًا.',
    validate: (v) => (v != null && v < 0
      ? 'ترتيب المرحلة لا يكون سالبًا.' : null),
    success: (v) => (v != null
      ? 'تم حفظ ترتيب المرحلة.'
      : 'أُزيل ترتيب المرحلة؛ تنزل بعد المراحل المرتبة.'),
  },
  defaultResponsibleEmployeeId: {
    column: 'DefaultResponsibleEmployeeId',
    missingColumnMessage: 'شغّل سكربت ProductionStageNamesDefaultResponsible.sql أولًا.',
    validate: () => null,
    success: (v) => (v != null
      ? 'تم حفظ المسؤول الافتراضي.'
      : 'أُزيل المسؤول الافتراضي؛ تُضاف المرحلة غير مسندة.'),
  },
  defaultQualityEmployeeId: {
    column: 'DefaultQualityEmployeeId',
    missingColumnMessage: 'شغّل سكربت ProductionStageImages.sql أولًا.',
    validate: () => null,
    success: (v) => (v != null
      ? 'تم حفظ مسؤول الجودة الافتراضي.'
      : 'أُزيل مسؤول الجودة الافتراضي؛ تُضاف المرحلة بلا مسؤول جودة.'),
  },
};

// قرار حفظ إعداد مرحلة واحد: { ok, field, column, value, message }
// أو { ok:false, status, message } بنصوص خدمة بلازور.
function stageSettingDecision(auth, id, field, rawValue) {
  if (!policy.factoryReports.canManageStages(auth)) {
    return { ok: false, status: 403, message: 'إدارة المراحل لصاحب النظام فقط.' };
  }
  const spec = STAGE_SETTING_FIELDS[field];
  if (!spec) {
    return { ok: false, status: 400, message: 'إعداد المرحلة غير معروف.' };
  }
  const stageId = Number(id);
  if (!Number.isInteger(stageId) || stageId <= 0) {
    return { ok: false, status: 400, message: 'الاسم غير موجود في القائمة.' };
  }
  let value = rawValue == null || rawValue === '' ? null : Number(rawValue);
  if (value != null && !Number.isInteger(value)) {
    return { ok: false, status: 400, message: 'القيمة يجب أن تكون رقمًا صحيحًا.' };
  }
  // بلازور: موظف غير موجب يعني إزالة الافتراضي
  if ((field === 'defaultResponsibleEmployeeId'
    || field === 'defaultQualityEmployeeId') && value != null && value <= 0) {
    value = null;
  }
  const invalid = spec.validate(value);
  if (invalid) return { ok: false, status: 400, message: invalid };
  return {
    ok: true, id: stageId, field, column: spec.column, value,
    missingColumnMessage: spec.missingColumnMessage,
    message: spec.success(value),
  };
}

module.exports = {
  dateOnly,
  isoDate,
  slashDate,
  addDays,
  diffDays,
  money,
  qty,
  orderCode,
  normalizeSearch,
  searchMatch,
  matchFilter,
  inPeriod,
  parseFilter,
  stageDone,
  startedRecorded,
  stageRunning,
  stageLate,
  reportStageLate,
  stageStatusName,
  stageStatusText,
  elapsedPercent,
  forecastOverrun,
  fullyClosed,
  buildCenter,
  buildDashboard,
  stageSettingDecision,
  STAGE_SETTING_FIELDS,
  REASON_CLASSES,
  MAINTENANCE_STATUSES,
  MAINTENANCE_SOURCES,
  COST_BEARERS,
  PENALTY_TYPES,
  PENALTY_STATUSES,
  PENALTY_DECISIONS,
  INVOICE_STATUSES,
};
