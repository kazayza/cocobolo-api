const express = require('express');
const router = express.Router();
const leadsController = require('./leads.controller');
const { authenticate, requirePolicy } = require('../../core/auth.middleware');
const policy = require('../../shared/authorization.policy');
// Phase 0: deny-by-default — كل مسارات الوحدة تتطلب جلسة صالحة.
router.use(authenticate);

// CRM-11(أ): سياسات بلازور على القراءة والكتابة (LeadsCrmPermissions.cs):
// العرض frm_LeadsCRM:View، الإضافة :Add، التعديل والتحويل :Edit،
// وقائمة طلبات الرفض لمديري رؤية الكل والبت فيها للـ Admin/المدير العام.
const canView = requirePolicy(policy.crm.leads.canView);
const canAdd = requirePolicy(policy.crm.leads.canAdd);
const canEdit = requirePolicy(policy.crm.leads.canEdit);
const canViewAll = requirePolicy(policy.crm.leads.canViewAll);
const canDecideReject = requirePolicy(
  (a) => policy.roles.admin(a) || policy.roles.generalManager(a)
);

// Static paths FIRST (before /:id)
router.get('/stats', canView, leadsController.getStats);
router.get('/employees', canView, leadsController.getEmployees);
router.get('/meta', canView, leadsController.getMeta);
router.get('/filter-options', canView, leadsController.getFilterOptions);
router.get('/reject-requests/pending', canViewAll, leadsController.pendingRejectRequests);
router.post('/reject-requests/:requestId/decide', canDecideReject, leadsController.decideReject);

router.get('/', canView, leadsController.getAll);
router.post('/', canAdd, leadsController.create);

router.get('/:id/interactions', canView, leadsController.getInteractions);
router.post('/:id/interactions', canEdit, leadsController.addInteraction);
router.post('/:id/convert', canEdit, leadsController.convertToClient);
router.post('/:id/reject-request', canEdit, leadsController.requestReject);
router.get('/:id/reject-request', canView, leadsController.leadPendingReject);

router.get('/:id', canView, leadsController.getById);
router.put('/:id', canEdit, leadsController.update);

module.exports = router;
