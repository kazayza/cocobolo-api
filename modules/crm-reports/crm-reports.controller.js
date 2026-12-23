// ════════════════════════════════════════════════════════════════════
//  Module J — متحكم تقارير CRM الاثني عشر + التقويم + ملف العميل
//  الموحد + سجل التواصلات العام. بوابات بلازور (301b3e9) نفسها
//  عبر shared/authorization.policy، والقطع الزمني CrmAccessFrom من
//  الجلسة حيث يطبّقه الويب (التقويم وسجل التواصلات وملف العميل —
//  صفحات التقارير نفسها لا تقطع في الويب فلا نقطع هنا).
// ════════════════════════════════════════════════════════════════════

const policy = require('../../shared/authorization.policy');
const { getCrmAccessFrom } = require('../../shared/crm-scope');
const logic = require('./crm-reports.logic');
const queries = require('./crm-reports.queries');

function fail(res, status, message) {
  return res.status(status).json({ success: false, message });
}
function ok(res, data) {
  return res.json({ success: true, ...data });
}

const positiveInt = (value) => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
};

function parseDate(value) {
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value).trim());
  if (!match) return undefined; // صيغة غير صالحة
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isNaN(date.getTime()) ? undefined : date;
}

const isoDate = (date) => (date
  ? `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
  : null);

// نطاق B2B لسجل التواصلات — مرآة B2bViewScope في بلازور:
// مدراء B2B بلا تصفية، المختص شغله، حامل الصلاحية شركات B2B،
// ومن عداهم تُخفى عنه شركات B2B.
function b2bScope(auth) {
  if (policy.crm.b2b.canViewAll(auth)) return 'none';
  if (policy.crm.b2b.isSpecialist(auth)) return 'own';
  if (policy.crm.b2b.canView(auth)) return 'all';
  return 'exclude';
}

// ─── فهرس التقارير الاثني عشر + موظفو الفلتر ───
async function getReportsIndex(req, res) {
  try {
    const employees = await queries.reportEmployees();
    return ok(res, {
      reports: logic.REPORTS.map((r) => ({
        key: r.key,
        title: r.title,
        description: r.description,
        employeeFilter: r.employeeFilter,
        threshold: r.threshold || null,
        hasPeriod: r.months != null || r.days != null,
      })),
      employees,
    });
  } catch (err) {
    console.error('crm reports index:', err.message);
    return fail(res, 500, 'تعذر تحميل فهرس تقارير CRM');
  }
}

// ─── تقرير واحد ───
async function getReport(req, res) {
  try {
    const report = logic.reportByKey(req.params.key);
    if (!report) return fail(res, 404, 'التقرير غير موجود');

    const defaults = logic.defaultRange(report);
    let from = parseDate(req.query.from);
    let to = parseDate(req.query.to);
    if (from === undefined || to === undefined) {
      return fail(res, 400, 'صيغة التاريخ غير صحيحة');
    }
    if (defaults.from) {
      from = from || defaults.from;
      to = to || defaults.to;
      // تبديل تلقائي عند انقلاب النطاق كما في صفحات الويب
      if (from > to) [from, to] = [to, from];
    }
    const employeeId = report.employeeFilter ? positiveInt(req.query.employeeId) : null;
    const minDays = report.threshold
      ? Math.max(1, positiveInt(req.query.minDays) || report.threshold.default)
      : null;
    const asOf = parseDate(req.query.asOf) || new Date();
    const prev = defaults.from ? logic.previousRange(from, to) : null;
    const builder = logic.builders[report.key];

    let result;
    switch (report.key) {
      case 'pipeline':
      case 'revenue':
      case 'win-rate':
      case 'source-roi': {
        const rows = await queries.opportunityRows({ from, to, employeeId, activeOnly: true });
        const prevRows = prev
          ? await queries.opportunityRows({ from: prev.from, to: prev.to, employeeId, activeOnly: true })
          : null;
        result = builder(rows, prevRows);
        break;
      }
      case 'lost-reasons': {
        // صفحة الويب بلا تصفية IsActive وبلا فلتر موظف
        const rows = await queries.opportunityRows({ from, to, activeOnly: false });
        const prevRows = prev
          ? await queries.opportunityRows({ from: prev.from, to: prev.to, activeOnly: false })
          : null;
        result = builder(rows, prevRows);
        break;
      }
      case 'employee-performance': {
        const rows = await queries.employeePerformanceRows({ from, to });
        const prevRows = prev
          ? await queries.employeePerformanceRows({ from: prev.from, to: prev.to })
          : null;
        result = builder(rows, prevRows);
        break;
      }
      case 'contact-methods': {
        const events = await queries.contactMethodEvents({ from, to });
        const prevEvents = prev
          ? await queries.contactMethodEvents({ from: prev.from, to: prev.to })
          : null;
        result = builder(events, prevEvents);
        break;
      }
      case 'lead-conversion': {
        const rows = await queries.leadConversionRows({ from, to });
        const prevRows = prev
          ? await queries.leadConversionRows({ from: prev.from, to: prev.to })
          : null;
        result = builder(rows, prevRows);
        break;
      }
      case 'daily-activity': {
        const snapshot = await queries.activitySnapshot({
          from, to, employeeId, activeOnly: false,
        });
        const prevSnapshot = prev
          ? await queries.activitySnapshot({
            from: prev.from, to: prev.to, employeeId, activeOnly: false,
          })
          : null;
        result = builder(snapshot, prevSnapshot, { from, to });
        break;
      }
      case 'dashboard': {
        const snapshot = await queries.activitySnapshot({
          from, to, employeeId, withLeads: true, activeOnly: true,
        });
        const prevSnapshot = prev
          ? await queries.activitySnapshot({
            from: prev.from, to: prev.to, employeeId, withLeads: true, activeOnly: true,
          })
          : null;
        result = builder(snapshot, prevSnapshot);
        break;
      }
      case 'overdue-followups':
      case 'stale-deals': {
        const rows = await queries.openOpportunityRows({ employeeId });
        result = builder(rows, { asOf, minDays });
        break;
      }
      default:
        return fail(res, 404, 'التقرير غير موجود');
    }

    return ok(res, {
      report: {
        key: report.key,
        title: report.title,
        description: report.description,
        employeeFilter: report.employeeFilter,
        threshold: report.threshold || null,
      },
      period: defaults.from
        ? { from: isoDate(from), to: isoDate(to) }
        : { asOf: isoDate(asOf), minDays },
      previousPeriod: prev ? { from: isoDate(prev.from), to: isoDate(prev.to) } : null,
      employeeId,
      ...result,
    });
  } catch (err) {
    console.error('crm report:', err.message);
    return fail(res, 500, 'تعذر تحميل التقرير');
  }
}

// ─── تقويمي ───
async function getCalendar(req, res) {
  try {
    const auth = req.auth;
    const monthMatch = /^(\d{4})-(\d{2})$/.exec(String(req.query.month || '').trim());
    const now = new Date();
    const monthStart = monthMatch
      ? new Date(Number(monthMatch[1]), Number(monthMatch[2]) - 1, 1)
      : new Date(now.getFullYear(), now.getMonth(), 1);
    const monthEnd = new Date(monthStart.getFullYear(), monthStart.getMonth() + 1, 0);

    const canPick = policy.crm.calendar.canPickEmployee(auth);
    // غير المدير: جدوله هو حصرًا من جلسته، وأي معامل عميل يُتجاهل.
    // المدير: موظف محدد أو الكل (بلا معامل) كما في الويب.
    const employeeId = canPick
      ? positiveInt(req.query.employeeId)
      : positiveInt(auth?.employeeId);
    if (!canPick && !employeeId) {
      return ok(res, {
        month: isoDate(monthStart).slice(0, 7),
        canPickEmployee: false,
        employeeId: null,
        employees: [],
        counters: {
          clientTasks: 0, leadTasks: 0, todayTasks: 0,
          completedMonthTasks: 0, totalMonthTasks: 0, progressPercent: 0,
        },
        days: [],
      });
    }

    const events = await queries.calendarEvents({
      monthStart,
      monthEnd,
      employeeId,
      accessFrom: getCrmAccessFrom(auth),
    });
    const built = logic.buildCalendar(events, { monthStart });
    const employees = canPick ? await queries.activeEmployees() : [];
    return ok(res, {
      month: isoDate(monthStart).slice(0, 7),
      canPickEmployee: canPick,
      employeeId,
      employees,
      ...built,
    });
  } catch (err) {
    console.error('crm calendar:', err.message);
    return fail(res, 500, 'تعذر تحميل التقويم');
  }
}

// ─── سجل التواصلات العام ───
async function getInteractionLog(req, res) {
  try {
    const auth = req.auth;
    const dateFrom = parseDate(req.query.dateFrom);
    const dateTo = parseDate(req.query.dateTo);
    if (dateFrom === undefined || dateTo === undefined) {
      return fail(res, 400, 'صيغة التاريخ غير صحيحة');
    }
    const accessFrom = getCrmAccessFrom(auth);
    const result = await queries.interactionLog({
      accessFrom,
      b2bScope: b2bScope(auth),
      ownEmployeeId: positiveInt(auth?.employeeId),
      opportunityId: positiveInt(req.query.opportunityId),
      employeeId: positiveInt(req.query.employeeId),
      sourceId: positiveInt(req.query.sourceId),
      adTypeId: positiveInt(req.query.adTypeId),
      statusId: positiveInt(req.query.statusId),
      stageBeforeId: positiveInt(req.query.stageBeforeId),
      stageAfterId: positiveInt(req.query.stageAfterId),
      partyId: positiveInt(req.query.partyId),
      stageChangesOnly: req.query.stageChangesOnly === 'true',
      noFollowUpOnly: req.query.noFollowUpOnly === 'true',
      futureOnly: req.query.futureOnly === 'true',
      dateFrom: accessFrom && (!dateFrom || dateFrom < accessFrom) ? accessFrom : dateFrom,
      dateTo,
      search: String(req.query.search || '').trim() || null,
      page: positiveInt(req.query.page) || 1,
      pageSize: positiveInt(req.query.pageSize) || 25,
    });
    return ok(res, {
      ...result,
      canExport: policy.crm.interactions.canExportLog(auth),
    });
  } catch (err) {
    console.error('crm interaction log:', err.message);
    return fail(res, 500, 'تعذر تحميل سجل التواصلات');
  }
}

async function getInteractionFilterOptions(req, res) {
  try {
    const options = await queries.interactionFilterOptions();
    return ok(res, { options });
  } catch (err) {
    console.error('crm interaction options:', err.message);
    return fail(res, 500, 'تعذر تحميل قوائم الفلاتر');
  }
}

// ─── بحث العملاء لملف العميل الموحد ───
async function searchCustomers(req, res) {
  try {
    const query = String(req.query.q || '').trim();
    if (query.length < 2) return ok(res, { customers: [] });
    const customers = await queries.searchCustomers({
      query,
      includeB2b: policy.crm.b2b.canView(req.auth),
    });
    return ok(res, { customers });
  } catch (err) {
    console.error('crm customer search:', err.message);
    return fail(res, 500, 'تعذر البحث عن العملاء');
  }
}

// ─── ملف العميل الموحد ───
async function getClientFile(req, res) {
  try {
    const auth = req.auth;
    const partyId = positiveInt(req.params.partyId);
    if (!partyId) return fail(res, 400, 'معرف العميل غير صحيح');

    const party = await queries.partyById(partyId);
    if (!party) return fail(res, 404, 'العميل غير موجود');

    // حارس ملف شركة B2B كما في الويب: غير المصرح ممنوع، والمختص
    // لا يفتح ملف شركة ليست من شغله.
    if (party.isB2b) {
      if (!policy.crm.b2b.canView(auth)) {
        return fail(res, 403, 'لا يمكنك فتح ملف شركة B2B — تحتاج صلاحية B2B');
      }
      if (policy.crm.b2b.isSpecialist(auth)
        && !policy.crm.b2b.canViewAll(auth)) {
        const employeeId = positiveInt(auth?.employeeId);
        const mine = employeeId
          ? await queries.partyHasOwnOpportunity(partyId, employeeId)
          : false;
        if (!mine) return fail(res, 403, 'هذه الشركة ليست ضمن ملفاتك');
      }
    }

    const canViewInvoices = policy.crm.clientFile.canViewInvoices(auth);
    const canViewQuotations = policy.crm.clientFile.canViewQuotations(auth);
    const canViewComplaints = policy.crm.clientFile.canViewComplaints(auth);
    const canViewCost = policy.crm.clientFile.canViewCost(auth);
    const sections = await queries.clientFileSections(partyId, {
      accessFrom: getCrmAccessFrom(auth),
      canViewInvoices,
      canViewQuotations,
      canViewComplaints,
      canViewCost,
    });
    const stats = logic.buildClientFileStats(sections);
    const timeline = logic.buildClientTimeline(sections);

    return ok(res, {
      party,
      permissions: {
        canViewInvoices,
        canViewQuotations,
        canViewComplaints,
        canViewCost,
      },
      stats,
      opportunities: sections.opportunities,
      interactions: sections.interactions,
      tasks: sections.tasks,
      invoices: sections.invoices,
      quotations: sections.quotations,
      complaints: sections.complaints,
      timeline,
    });
  } catch (err) {
    console.error('crm client file:', err.message);
    return fail(res, 500, 'تعذر تحميل ملف العميل');
  }
}

module.exports = {
  getReportsIndex,
  getReport,
  getCalendar,
  getInteractionLog,
  getInteractionFilterOptions,
  searchCustomers,
  getClientFile,
};
