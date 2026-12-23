// ============================================================
// MODULE I — متحكم مركز تقارير المصنع ولوحة متابعة التصنيع
// وإدارة المراحل: البوابات تُفحص هنا وفي الاستعلام والمنطق،
// فلا يصل رقم مقيد الصلاحية إلى التطبيق لغير صاحبه. تصدير
// CSV يعيد بناء المركز ببوابات المستخدم نفسه (كما يعيد بلازور
// بناءه لملف Excel)، فيرث الحجب حرفيًا.
// ============================================================

const policy = require('../../shared/authorization.policy');
const logic = require('./factory-reports.logic');
const queries = require('./factory-reports.queries');

function fail(res, status, message) {
  return res.status(status).json({ success: false, message });
}

function ok(res, data, message = 'تم', status = 200) {
  return res.status(status).json({ success: true, message, ...data });
}

function gatesFor(auth) {
  const f = policy.factoryReports;
  return {
    operational: f.canOperational(auth),
    maintenance: f.canMaintenance(auth),
    maintenanceCost: f.canMaintenanceCost(auth),
    penaltyDetail: f.canPenaltyDetail(auth),
    profitability: f.canProfitability(auth),
    materials: f.canViewMaterials(auth),
    materialPrices: f.canSeeMaterialPrices(auth),
  };
}

// GET /api/factory-reports/center?from=&to=&dept=&responsible=&status=&search=
async function getCenter(req, res) {
  if (!policy.factoryReports.canEnter(req.auth)) {
    return fail(res, 403, 'مركز تقارير المصنع غير متاح لصلاحيتك.');
  }
  try {
    const filter = logic.parseFilter(req.query);
    const center = await queries.loadCenter(req.auth, filter, gatesFor(req.auth));
    return ok(res, { center });
  } catch (err) {
    console.error('factoryReports.getCenter:', err);
    return fail(res, 500, 'تعذر تحميل مركز تقارير المصنع.');
  }
}

function csvCell(value) {
  let text = String(value ?? '');
  // منع تنفيذ الصيغ عند فتح الملف في Excel
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

// GET /api/factory-reports/center/export?key=stages&from=… (CSV)
async function exportReport(req, res) {
  if (!policy.factoryReports.canEnter(req.auth)) {
    return fail(res, 403, 'مركز تقارير المصنع غير متاح لصلاحيتك.');
  }
  try {
    const filter = logic.parseFilter(req.query);
    const center = await queries.loadCenter(req.auth, filter, gatesFor(req.auth));
    const report = center.reports.find((r) => r.key === req.query.key);
    if (!report) {
      return fail(res, 404, 'التقرير غير متاح لصلاحيتك.');
    }
    const lines = [
      csvCell(report.title),
      csvCell(
        `الفترة ${logic.slashDate(filter.from)} — ${logic.slashDate(filter.to)}`
        + ` · ${report.indicator}`,
      ),
      report.columns.map(csvCell).join(','),
      ...report.rows.map((r) => r.cells.map(csvCell).join(',')),
    ];
    const stamp = logic.isoDate(new Date()).replaceAll('-', '');
    const fileName = `تقرير-${report.title}-${stamp}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    );
    return res.send(`\uFEFF${lines.join('\r\n')}`);
  } catch (err) {
    console.error('factoryReports.exportReport:', err);
    return fail(res, 500, 'تعذر تصدير التقرير.');
  }
}

// GET /api/factory-reports/production-dashboard
async function getProductionDashboard(req, res) {
  if (!policy.factoryReports.canViewProductionDashboard(req.auth)) {
    return fail(res, 403, 'متابعة التصنيع لطاقم المصنع فقط.');
  }
  try {
    const dashboard = await queries.loadDashboard();
    return ok(res, { dashboard });
  } catch (err) {
    console.error('factoryReports.getProductionDashboard:', err);
    return fail(res, 500, 'تعذر تحميل متابعة التصنيع.');
  }
}

// GET /api/factory-reports/stage-management (Admin فقط)
async function getStageManagement(req, res) {
  if (!policy.factoryReports.canManageStages(req.auth)) {
    return fail(res, 403, 'إدارة المراحل لصاحب النظام فقط.');
  }
  try {
    const catalog = await queries.loadStageCatalog();
    return ok(res, { catalog });
  } catch (err) {
    console.error('factoryReports.getStageManagement:', err);
    return fail(res, 500, 'تعذر تحميل إدارة المراحل.');
  }
}

// PUT /api/factory-reports/stage-management/:id
// جسم من حقل واحد: standardDays | sortOrder |
// defaultResponsibleEmployeeId | defaultQualityEmployeeId
// (قيمة فارغة = إزالة)، كلٌّ بحفظه المستقل كما في بلازور.
async function putStageSetting(req, res) {
  const fields = Object.keys(logic.STAGE_SETTING_FIELDS)
    .filter((f) => Object.hasOwn(req.body || {}, f));
  if (fields.length !== 1) {
    return fail(res, 400, 'أرسل إعدادًا واحدًا للحفظ.');
  }
  const field = fields[0];
  const decision = logic.stageSettingDecision(
    req.auth, req.params.id, field, req.body[field],
  );
  if (!decision.ok) return fail(res, decision.status, decision.message);
  try {
    const saved = await queries.saveStageSetting(decision);
    if (!saved.ok) return fail(res, saved.status, saved.message);
    return ok(res, {
      stage: { id: decision.id, [field]: decision.value },
    }, saved.message);
  } catch (err) {
    console.error('factoryReports.putStageSetting:', err);
    return fail(res, 500, 'تعذر حفظ إعداد المرحلة.');
  }
}

module.exports = {
  getCenter,
  exportReport,
  getProductionDashboard,
  getStageManagement,
  putStageSetting,
};
