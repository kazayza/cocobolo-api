const express = require('express');
const router = express.Router();
const interactionsController = require('./interactions.controller');
const { authenticate, requirePolicy } = require('../../core/auth.middleware');
const policy = require('../../shared/authorization.policy');
// Phase 0: deny-by-default — كل مسارات الوحدة تتطلب جلسة صالحة.
router.use(authenticate);

// CRM-11(أ): العرض frmInteractionsLog:View أو frmNewInteraction:View،
// والإنشاء frmNewInteraction:Add (ZakiScreenMap.cs:62,69).
const canView = requirePolicy(policy.crm.interactions.canView);
const canCreate = requirePolicy(policy.crm.interactions.canCreate);

// ===================================
// 📞 Interactions Routes
// ===================================

// تسجيل تواصل جديد (الـ Flow الكامل)
// POST /api/interactions/create
router.post('/create', canCreate, interactionsController.create);

// جلب سجل تفاعلات فرصة معينة
// GET /api/interactions/opportunity/:id
router.get('/opportunity/:id', canView, interactionsController.getByOpportunityId);

// تصدير الراوتر
module.exports = router;