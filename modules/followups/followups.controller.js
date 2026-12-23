const zlib = require('zlib');
const followupsQueries = require('./followups.queries');
const policy = require('../../shared/authorization.policy');
const crmScope = require('../../shared/crm-scope');
const { successResponse, errorResponse } = require('../../shared/response.helper');

// هذه الوحدة مرآة دمج TaskService.GetTasksAsync (مهام + متابعات ليدات)
// فتشارك وحدة المهام آلية القطع/النطاق نفسها وبالقدر المشترك فقط
// (CRM-03/CRM-11): النطاق من الجلسة، والقطع على CreatedAt لمصادر الدمج.
function scopedFilters(req) {
  return {
    ...req.query,
    employeeId: crmScope.resolveEmployeeScope(
      req.auth, policy.crm.tasks.canViewAll, req.query.employeeId),
    accessFrom: crmScope.getCrmAccessFrom(req.auth),
  };
}

async function getAll(req, res) {
  try {
    const data = await followupsQueries.getFollowUps(scopedFilters(req));
    // قائمة المتابعات تصل إلى ٢٠٠ عنصر؛ ضغطها يختصر زمن الشبكة
    // كما في قائمة المهام. Dart http يفك gzip تلقائيًا.
    const body = JSON.stringify(data);
    if (body.length > 32768 && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
      const gz = await new Promise((resolve, reject) =>
        zlib.gzip(body, (err, buf) => (err ? reject(err) : resolve(buf))));
      res.set({ 'Content-Type': 'application/json; charset=utf-8',
        'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' });
      return res.send(gz);
    }
    return res.json(data);
  } catch (err) {
    console.error('followups.getAll:', err);
    return errorResponse(res, 'فشل تحميل المتابعات', 500, err.message);
  }
}

async function getSummary(req, res) {
  try {
    const summary = await followupsQueries.getFollowUpSummary(scopedFilters(req));
    return res.json(summary);
  } catch (err) {
    console.error('followups.getSummary:', err);
    return errorResponse(res, 'فشل تحميل ملخص المتابعات', 500, err.message);
  }
}

async function completeLead(req, res) {
  try {
    const id = parseInt(req.params.id, 10);
    // الفاعل من الجلسة فقط — كان يُقرأ من الجسم/الترويسة.
    const userName = req.auth?.username || 'System';
    const result = await followupsQueries.completeLeadFollowUp(id, userName);
    return successResponse(res, result, result.message);
  } catch (err) {
    console.error('followups.completeLead:', err);
    return errorResponse(res, 'فشل إنهاء المتابعة', 500, err.message);
  }
}

module.exports = {
  getAll,
  getSummary,
  completeLead,
};
