const queries = require('./branches.queries');
const { successResponse, errorResponse } = require('../../shared/response.helper');

function handle(res, err, fallback) {
  console.error('branches:', err);
  return errorResponse(res, err.statusCode ? err.message : fallback, err.statusCode || 500, err.message);
}

async function getBranches(req, res) {
  try {
    const [branches, managers] = await Promise.all([
      queries.getBranches(), queries.getManagers(),
    ]);
    return successResponse(res, { branches, managers });
  } catch (err) { return handle(res, err, 'فشل تحميل الفروع'); }
}

async function createBranch(req, res) {
  try {
    const result = await queries.saveBranch(0, req.body || {}, req.auth?.username);
    return successResponse(res, result, result.message, 201);
  } catch (err) { return handle(res, err, 'تعذر إضافة الفرع'); }
}

async function updateBranch(req, res) {
  try {
    const result = await queries.saveBranch(req.params.id, req.body || {}, req.auth?.username);
    return successResponse(res, result, result.message);
  } catch (err) { return handle(res, err, 'تعذر تعديل الفرع'); }
}

async function toggleBranch(req, res) {
  try {
    const result = await queries.toggleBranch(req.params.id, req.body?.isActive === true);
    return successResponse(res, result, result.message);
  } catch (err) { return handle(res, err, 'تعذر تغيير حالة الفرع'); }
}

module.exports = { getBranches, createBranch, updateBranch, toggleBranch };
