const express = require('express');
const router = express.Router();
const followupsController = require('./followups.controller');
const { authenticate, requirePolicy } = require('../../core/auth.middleware');
const policy = require('../../shared/authorization.policy');
// Phase 0: deny-by-default — كل مسارات الوحدة تتطلب جلسة صالحة.
router.use(authenticate);

// آلية مشتركة مع وحدة المهام (مرآة GetTasksAsync): بوابة frmDailyTasks.
const canView = requirePolicy(policy.crm.tasks.canView);
const canMutate = requirePolicy(policy.crm.tasks.canMutate);

// GET /api/followups?scope=today|overdue|upcoming|all&source=all|lead|opportunity|task&employeeId=&search=
router.get('/', canView, followupsController.getAll);
router.get('/summary', canView, followupsController.getSummary);

// POST /api/followups/leads/:id/complete  (LeadInteractionId)
router.post('/leads/:id/complete', canMutate, followupsController.completeLead);

module.exports = router;
