const express = require('express');
const router = express.Router();
const controller = require('./b2b-admin.controller');
const { authenticate, requirePolicy } = require('../../core/auth.middleware');
const { misc } = require('../../shared/authorization.policy');

// إدارة B2B فقط (طلبات + مستخدمو بوابة) — بوابة العميل خارج النطاق.
// البوابة كلها B2BPermissions.CanManage في بلازور.
router.use(authenticate);
router.use(requirePolicy(
  misc.canManageB2b,
  'إدارة B2B متاحة للإدارة أو مدير الحسابات أو حامل صلاحية B2B',
));

router.get('/dashboard', controller.getDashboard);
router.get('/lookups', controller.lookups);
router.get('/requests', controller.getRequests);
router.post('/requests', controller.createRequest);
router.get('/requests/:id', controller.getRequest);
router.put('/requests/:id/status', controller.updateStatus);
router.get('/portal-users', controller.getPortalUsers);
router.post('/portal-users', controller.savePortalUser);
router.put('/portal-users/:id/active', controller.setPortalUserActive);

module.exports = router;
