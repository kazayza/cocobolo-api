const queries = require('./b2b-admin.queries');
const notifications = require('../notifications/notifications.queries');
const { successResponse, errorResponse } = require('../../shared/response.helper');

function handle(res, err, fallback) {
  console.error('b2b-admin:', err);
  return errorResponse(res, err.statusCode ? err.message : fallback, err.statusCode || 500, err.message);
}

async function getDashboard(req, res) {
  try {
    return successResponse(res, await queries.getDashboard());
  } catch (err) { return handle(res, err, 'فشل تحميل لوحة B2B'); }
}

async function getRequests(req, res) {
  try {
    const rows = await queries.getRequests({
      partyId: Number(req.query.partyId) || null,
      status: req.query.status || null,
      responsibleEmployeeId: Number(req.query.responsibleEmployeeId) || null,
      search: req.query.search || null,
    });
    return successResponse(res, rows);
  } catch (err) { return handle(res, err, 'فشل تحميل طلبات B2B'); }
}

async function getRequest(req, res) {
  try {
    const row = await queries.getRequestById(Number(req.params.id));
    if (!row) return errorResponse(res, 'الطلب غير موجود', 404);
    return successResponse(res, row);
  } catch (err) { return handle(res, err, 'فشل تحميل الطلب'); }
}

async function createRequest(req, res) {
  try {
    const result = await queries.createInternalRequest(req.body || {}, req.auth.username);
    // إشعار الإدارة كما في NotifyNewRequestAsync ببلازور (FormName نفسه
    // حتى يوجّهه التطبيق لشاشة طلبات B2B).
    try {
      await notifications.createNotificationSmart({
        title: `طلب B2B جديد — ${queries.REQUEST_TYPE_TEXT[req.body.requestType] || req.body.requestType}`,
        message: `تم إنشاء طلب B2B نيابة عن العميل بواسطة ${req.auth.username}.`,
        createdBy: req.auth.username,
        formName: 'admin/b2b/requests',
        relatedTable: 'B2BRequests',
        relatedId: result.id,
      }, 'Admin');
    } catch (notifyErr) {
      console.error('b2b-admin notify:', notifyErr.message);
    }
    return successResponse(res, result, result.message, 201);
  } catch (err) { return handle(res, err, 'فشل إنشاء الطلب'); }
}

async function updateStatus(req, res) {
  try {
    const result = await queries.updateRequestStatus(
      Number(req.params.id), req.body || {}, req.auth.username,
    );
    return successResponse(res, result, result.message);
  } catch (err) { return handle(res, err, 'فشل تحديث حالة الطلب'); }
}

async function getPortalUsers(req, res) {
  try {
    return successResponse(res, await queries.getPortalUsers());
  } catch (err) { return handle(res, err, 'فشل تحميل مستخدمي البوابة'); }
}

async function savePortalUser(req, res) {
  try {
    const result = await queries.savePortalUser(req.body || {}, req.auth.username);
    return successResponse(res, result, result.message, req.body.portalUserId ? 200 : 201);
  } catch (err) { return handle(res, err, 'فشل حفظ الحساب'); }
}

async function setPortalUserActive(req, res) {
  try {
    const result = await queries.setPortalUserActive(
      Number(req.params.id), req.body?.isActive === true,
    );
    return successResponse(res, result, result.message);
  } catch (err) { return handle(res, err, 'فشل تحديث حالة الحساب'); }
}

async function lookups(req, res) {
  try {
    const [parties, employees, products] = await Promise.all([
      queries.searchParties(req.query.search || ''),
      queries.getEmployees(),
      queries.searchProducts(req.query.productSearch || ''),
    ]);
    const portalUsers = Number(req.query.partyId)
      ? await queries.getPortalUsersByParty(Number(req.query.partyId))
      : [];
    return successResponse(res, { parties, employees, products, portalUsers });
  } catch (err) { return handle(res, err, 'فشل تحميل القوائم'); }
}

module.exports = {
  getDashboard,
  getRequests,
  getRequest,
  createRequest,
  updateStatus,
  getPortalUsers,
  savePortalUser,
  setPortalUserActive,
  lookups,
};
