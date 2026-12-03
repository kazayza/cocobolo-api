const express = require('express');
const router = express.Router();
const opportunitiesController = require('./opportunities.controller');
const { authenticate, requirePolicy } = require('../../core/auth.middleware');
const policy = require('../../shared/authorization.policy');
// Phase 0: deny-by-default — كل مسارات الوحدة تتطلب جلسة صالحة.
router.use(authenticate);

// CRM-11(أ): سياسات بلازور — العرض frmNewInteraction:View (أو
// frmSalesPipeline:View لشاشة المراحل)، الإضافة/التعديل/الحذف على
// frmNewInteraction، وإدارة طلبات الإغلاق لأدوار الإدارة الثلاثة
// (CrmOpportunities.razor:1147-1152).
const canView = requirePolicy(policy.crm.opportunities.canView);
const canAdd = requirePolicy(policy.crm.opportunities.canAdd);
const canEdit = requirePolicy(policy.crm.opportunities.canEdit);
const canDelete = requirePolicy(policy.crm.opportunities.canDelete);
const canManageClosure = requirePolicy(policy.crm.opportunities.canManageClosure);

// ===================================
// 📋 Lookups Routes
// ===================================

// جلب مراحل البيع
// GET /api/opportunities/stages
router.get('/stages', canView, opportunitiesController.getStages);

// جلب مصادر التواصل
// GET /api/opportunities/sources
router.get('/sources', canView, opportunitiesController.getSources);

// جلب حالات التواصل
// GET /api/opportunities/statuses
router.get('/statuses', canView, opportunitiesController.getStatuses);

// جلب أنواع الإعلانات
// GET /api/opportunities/ad-types
router.get('/ad-types', canView, opportunitiesController.getAdTypes);

// جلب فئات الاهتمام
// GET /api/opportunities/categories
router.get('/categories', canView, opportunitiesController.getCategories);

// جلب أسباب الخسارة
// GET /api/opportunities/lost-reasons
router.get('/lost-reasons', canView, opportunitiesController.getLostReasons);

// جلب أنواع المهام
// GET /api/opportunities/task-types
router.get('/task-types', canView, opportunitiesController.getTaskTypes);

// جلب الموظفين
// GET /api/opportunities/employees
router.get('/employees', canView, opportunitiesController.getEmployees);

// ===================================
// ➕ إنشاء فرصة مع عميل
// ===================================

// إنشاء فرصة مع عميل جديد أو موجود
// POST /api/opportunities/create-with-client
router.post('/create-with-client', canAdd, opportunitiesController.createWithClient);

// البحث عن عميل بالتليفون
// GET /api/opportunities/search-by-phone?phone=01xxxxxxxx
router.get('/search-by-phone', canView, opportunitiesController.searchByPhone);

// ===================================
// 📊 الإحصائيات
// ===================================

// ملخص الفرص
// GET /api/opportunities/summary
router.get('/summary', canView, opportunitiesController.getSummary);

// ✅ ملخص الـ Pipeline - لازم يكون قبل /:id
router.get('/pipeline-summary', canView, opportunitiesController.getPipelineSummary);

// KANBAN BOARD
// GET /api/opportunities/kanban?employeeId=&sourceId=&adTypeId=&dateFrom=&dateTo=&search=&stageId=&isOverdue=&hasFollowUp=
router.get('/kanban', canView, opportunitiesController.getKanban);

// ===================================
// 🛑 طلبات موافقة إغلاق الفرص - مطابقة بلازور
// ===================================
router.get('/closure-requests/pending', canManageClosure, opportunitiesController.getClosureRequests);
router.get('/closure-requests', canManageClosure, opportunitiesController.getClosureRequests);
router.get('/:id/closure-request', canView, opportunitiesController.getPendingClosureByOpp);
router.post('/:id/request-closure', canEdit, opportunitiesController.requestClosure);
router.post('/closure-requests/:requestId/approve', canManageClosure, opportunitiesController.approveClosure);
router.post('/closure-requests/:requestId/reject', canManageClosure, opportunitiesController.rejectClosure);
router.post('/:id/execute-closure', canEdit, opportunitiesController.executeClosure);

// ===================================
// 🎯 الفرص - CRUD
// ===================================

// التحقق من وجود فرصة مفتوحة للعميل
// GET /api/opportunities/check-open/:partyId
router.get('/check-open/:partyId', canView, opportunitiesController.checkOpenOpportunity);

// جلب كل الفرص
// GET /api/opportunities?search=xxx&stageId=xxx&sourceId=xxx&employeeId=xxx&followUpStatus=xxx
router.get('/', canView, opportunitiesController.getAll);

// بحث عن عملاء
//// GET /api/opportunities/search-clients?q=أحمد
router.get('/search-clients', canView, opportunitiesController.searchClients);

// جلب فرصة بالـ ID
// GET /api/opportunities/:id
router.get('/:id', canView, opportunitiesController.getById);

// إضافة فرصة جديدة
// POST /api/opportunities
router.post('/', canAdd, opportunitiesController.create);

// تعديل فرصة
// PUT /api/opportunities/:id
router.put('/:id', canEdit, opportunitiesController.update);

// تغيير مرحلة الفرصة
// PUT /api/opportunities/:id/stage
router.put('/:id/stage', canEdit, opportunitiesController.updateStage);

// حذف فرصة
// DELETE /api/opportunities/:id
router.delete('/:id', canDelete, opportunitiesController.remove);




// تصدير الراوتر
module.exports = router;