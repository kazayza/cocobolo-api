const express = require('express');
const router = express.Router();
const controller = require('./audit.controller');
const { authenticate, requirePolicy } = require('../../core/auth.middleware');
const { misc } = require('../../shared/authorization.policy');

// سجل التدقيق — AuditPermissions في بلازور (عرض/تصدير؛ لا تطهير).
router.use(authenticate);
const canView = requirePolicy(
  misc.canViewAudit,
  'سجل التدقيق متاح للإدارة أو مدير الحسابات أو حامل صلاحية عرضه',
);
router.get('/dashboard', canView, controller.getDashboard);
router.get('/lookups', canView, controller.getLookups);
router.get('/export', requirePolicy(
  misc.canExportAudit,
  'تصدير سجل التدقيق متاح للإدارة أو حامل صلاحية التصدير',
), controller.exportCsv);
router.get('/', canView, controller.getLogs);
router.get('/:id', canView, controller.getById);

module.exports = router;
