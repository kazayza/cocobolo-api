const express = require('express');
const router = express.Router();
const commissionsController = require('./commissions.controller');
const { authenticate, requirePolicy } = require('../../core/auth.middleware');
const { commissions: commissionsPolicy } = require('../../shared/authorization.policy');
// Phase 0: deny-by-default — كل مسارات الوحدة تتطلب جلسة صالحة.
router.use(authenticate);

// بوابة صلاحيات الخادم (مرآة نمط expenses/parties): العرض
// frm_Commissions:View، الإضافة :Add، الاعتماد :Edit، الحذف :Delete،
// وAdmin بديلًا. بلازور لا يعرّف مطالبة اعتماد مستقلة للعمولات.
const canView = requirePolicy(commissionsPolicy.canView, 'غير مصرح لك بعرض العمولات');
const canAdd = requirePolicy(commissionsPolicy.canAdd, 'غير مصرح لك بإضافة عمولة');
const canEdit = requirePolicy(commissionsPolicy.canEdit, 'غير مصرح لك باعتماد العمولات');
const canDelete = requirePolicy(commissionsPolicy.canDelete, 'غير مصرح لك بحذف عمولة');

// ===================================
// 💎 Commissions Routes
// ===================================

// ملخص العمولات الشهري
// GET /api/commissions/summary/monthly?year=2025&month=1
router.get('/summary/monthly', canView, commissionsController.getMonthlySummary);

// ملخص عمولات موظف
// GET /api/commissions/summary/employee/:employeeId?year=2025
router.get('/summary/employee/:employeeId', canView, commissionsController.getEmployeeSummary);

// جلب كل العمولات
// GET /api/commissions?employeeId=xxx&year=xxx&month=xxx
router.get('/', canView, commissionsController.getAll);

// إضافة عمولة
// POST /api/commissions
router.post('/', canAdd, commissionsController.create);

// اعتماد كل عمولات شهر
// PUT /api/commissions/approve/monthly
router.put('/approve/monthly', canEdit, commissionsController.approveMonthly);

// اعتماد عمولة واحدة
// PUT /api/commissions/:id/approve
router.put('/:id/approve', canEdit, commissionsController.approve);

// حذف عمولة
// DELETE /api/commissions/:id
router.delete('/:id', canDelete, commissionsController.remove);

// تصدير الراوتر
module.exports = router;