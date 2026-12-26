const queries = require('./my-tasks.queries');
const { parseTab, parsePositiveInt } = require('./my-tasks.scope');
const { successResponse, errorResponse } = require('../../shared/response.helper');

// GET /api/my-tasks?tab=all|system|general|team|branch
//                   &branchId=<اختياري، داخل النطاق المسموح فقط>
//                   &search=<اختياري>&limit=<اختياري، افتراضي 1000>
// الهوية والنطاق من جلسة التوكن فقط؛ لا باراميتر هوية من العميل.
async function getMyTasks(req, res) {
  try {
    const tab = parseTab(req.query.tab);
    if (!tab) {
      return errorResponse(
        res,
        'تبويب غير صالح. القيم المسموحة: all, system, general, team, branch',
        400,
      );
    }
    const branchId = parsePositiveInt(req.query.branchId);
    const search = String(req.query.search || '').trim().slice(0, 120) || null;
    const limit = Math.min(
      2000,
      Math.max(1, parsePositiveInt(req.query.limit) || 1000),
    );
    const data = await queries.getMyTasks(req.auth, {
      tab, branchId, search, limit,
    });
    return successResponse(res, data);
  } catch (err) {
    console.error('my-tasks.getMyTasks:', err);
    // لا err.message خام للعميل؛ التفاصيل في سجل الخادم أعلاه.
    return errorResponse(res, 'فشل تحميل مهامي', 500);
  }
}

module.exports = { getMyTasks };
