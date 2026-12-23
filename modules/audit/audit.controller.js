const queries = require('./audit.queries');
const { successResponse, errorResponse } = require('../../shared/response.helper');

function filterOf(req) {
  return {
    dateFrom: req.query.dateFrom || null,
    dateTo: req.query.dateTo || null,
    tableName: req.query.tableName || null,
    actionType: req.query.actionType || null,
    userName: req.query.userName || null,
    searchText: req.query.searchText || null,
    page: req.query.page,
    pageSize: req.query.pageSize,
  };
}

async function getLogs(req, res) {
  try {
    return successResponse(res, await queries.getLogs(filterOf(req)));
  } catch (err) {
    console.error('audit getLogs:', err);
    return errorResponse(res, 'فشل تحميل سجل التدقيق', 500, err.message);
  }
}

async function getById(req, res) {
  try {
    const row = await queries.getById(Number(req.params.id));
    if (!row) return errorResponse(res, 'السجل غير موجود', 404);
    return successResponse(res, row);
  } catch (err) {
    console.error('audit getById:', err);
    return errorResponse(res, 'فشل تحميل السجل', 500, err.message);
  }
}

async function getDashboard(req, res) {
  try {
    return successResponse(res, await queries.getDashboard(req.query.days));
  } catch (err) {
    console.error('audit dashboard:', err);
    return errorResponse(res, 'فشل تحميل لوحة التدقيق', 500, err.message);
  }
}

async function getLookups(req, res) {
  try {
    return successResponse(res, await queries.getLookups());
  } catch (err) {
    console.error('audit lookups:', err);
    return errorResponse(res, 'فشل تحميل القوائم', 500, err.message);
  }
}

async function exportCsv(req, res) {
  try {
    const rows = await queries.exportRows(filterOf(req));
    const csv = queries.buildAuditCsv(rows);
    const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '').replace(/(\d{8})(\d{6})/, '$1_$2');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="audit_${stamp}.csv"`);
    return res.send(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(csv, 'utf8')]));
  } catch (err) {
    console.error('audit export:', err);
    return errorResponse(res, 'فشل تصدير سجل التدقيق', 500, err.message);
  }
}

module.exports = { getLogs, getById, getDashboard, getLookups, exportCsv };
