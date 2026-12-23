const express = require('express');
const router = express.Router();
const productsController = require('./products.controller');
const { authenticate, requirePolicy } = require('../../core/auth.middleware');
const { products: productPolicy } = require('../../shared/authorization.policy');

// ===================================
// 📦 Products Routes
// Phase 0 (عالٍ-22): الكتابات كانت بلا مصادقة — الآن جلسة للكل وسياسات على الكتابة.
// ===================================

router.use(authenticate);

const canCreate = requirePolicy(productPolicy.canCreate, 'غير مصرح لك بإضافة منتج');
const canEdit = requirePolicy(productPolicy.canEdit, 'غير مصرح لك بتعديل المنتج');

// جلب مجموعات المنتجات
// GET /api/products/groups
router.get('/groups', productsController.getGroups);

// إحصائيات المنتجات
// GET /api/products/stats
router.get('/stats', productsController.getStats);

// حالات التسعير (للفلتر)
// GET /api/products/pricing-statuses
router.get('/pricing-statuses', productsController.getPricingStatuses);

// ═══════════════════════════════════════════════════════════════
// متغيرات المواصفات (Spec) — مرآة SpecService في بلازور.
// مسارات ثابتة الاسم قبل /:id حتى لا تُبتلع كمُعرّف منتج.
// القراءة بجلسة (بيانات نموذج)، والحفظ ببوابة تحرير المواصفات
// (تعديل المنتج أو إدارة البدائل — فئتا محرري النموذج في بلازور).
// ═══════════════════════════════════════════════════════════════
const canEditSpec = requirePolicy(
  productPolicy.canEditSpecVariables,
  'غير مصرح لك بحفظ متغيرات المواصفات'
);

// GET /api/products/spec-questions — الأسئلة القياسية بخياراتها واقتراحاتها
router.get('/spec-questions', productsController.getSpecQuestions);

// GET /api/products/spec-answers?ownerType=Component&ownerId=123
router.get('/spec-answers', productsController.getSpecAnswers);

// PUT /api/products/spec-answers  { ownerType, ownerId, answers }
// بحارس اكتمال بلازور للقطع والبدائل داخل المتحكم
router.put('/spec-answers', canEditSpec, productsController.saveSpecAnswers);

// GET /api/products/spec-variable-images?ownerType=Component&ownerId=123
router.get('/spec-variable-images', productsController.getSpecVariableImages);

// POST /api/products/spec-variable-images (multipart: image + ownerType/ownerId/questionId)
router.post(
  '/spec-variable-images',
  canEditSpec,
  productsController.uploadSpecVariableImage,
  productsController.addSpecVariableImage
);

// DELETE /api/products/spec-variable-images/:imageId?ownerType=Component&ownerId=123
router.delete(
  '/spec-variable-images/:imageId',
  canEditSpec,
  productsController.deleteSpecVariableImage
);

// جلب كل المنتجات
// GET /api/products?search=xxx&groupId=xxx&statusId=xxx&ownership=all|showroom|linked&priced=all|priced|unpriced
router.get('/', productsController.getAll);

// جلب منتج بالـ ID
// GET /api/products/:id
router.get('/:id', productsController.getById);

// ورقة تكلفة المصنع — قراءة لأدوار ShowCost وحفظ لأدوار CanEditCost
// (بلازور ProductForm: المجموعتان متطابقتان Admin|AccountManager|Account|factory)
// والحفظ يشترط أيضًا صلاحية تعديل المنتج العامة كمسار التعديل.
// GET /api/products/:id/cost-sheet
router.get(
  '/:id/cost-sheet',
  requirePolicy(productPolicy.canSeeCostSheet, 'ورقة التكلفة غير متاحة لهذا المستخدم'),
  productsController.getCostSheet
);

// الورقة المدمجة «المنتج بالكامل» — قراءة فقط، بنفس بوابة ShowCost؛
// لا مسار حفظ لها (التحرير من ورقة المنتج والمكونات كما في بلازور)
// GET /api/products/:id/cost-sheet/merged
router.get(
  '/:id/cost-sheet/merged',
  requirePolicy(productPolicy.canSeeCostSheet, 'ورقة التكلفة غير متاحة لهذا المستخدم'),
  productsController.getMergedCostSheet
);

// PUT /api/products/:id/cost-sheet
router.put(
  '/:id/cost-sheet',
  canEdit,
  requirePolicy(productPolicy.canEditCostSheet, 'حفظ ورقة التكلفة غير متاح لهذا المستخدم'),
  productsController.saveCostSheet
);

// إضافة منتج جديد
// POST /api/products
router.post('/', canCreate, productsController.create);

// تعديل منتج
// PUT /api/products/:id
router.put('/:id', canEdit, productsController.update);

// إضافة صورة للمنتج
// POST /api/products/:id/images  (multipart — زي بلازور)
router.post('/:id/images', canEdit, productsController.uploadProductImage, productsController.addImage);

// حذف صورة
// DELETE /api/products/images/:id
router.delete('/images/:id', canEdit, productsController.deleteImage);

// حفظ مكونات المنتج
// POST /api/products/:id/components
router.post('/:id/components', canEdit, productsController.saveComponents);

// صور المكونات بأنواع بلازور (رسم 2D / تصميم تصنيع / صورة نهائية)
// POST /api/products/:id/components/:componentId/images (multipart, kind)
router.post(
  '/:id/components/:componentId/images',
  canEdit,
  productsController.uploadComponentImage,
  productsController.addComponentImage
);

// DELETE /api/products/:id/components/:componentId/images/:imageId
router.delete(
  '/:id/components/:componentId/images/:imageId',
  canEdit,
  productsController.deleteComponentImage
);

// تعليم صورة المنتج «رئيسية» (بلازور: SetAsPrimary — واحدة فقط)
// PUT /api/products/:id/images/:imageId/primary
router.put('/:id/images/:imageId/primary', canEdit, productsController.setPrimaryImage);

// سجل تغييرات التسعير (حوار بلازور) + سجل أحداث المنتج (تبويب بلازور ٦)
// GET /api/products/:id/price-change-log · /api/products/:id/audit-log
router.get('/:id/price-change-log', productsController.getPriceChangeLog);
router.get('/:id/audit-log', productsController.getAuditLog);

// إجراءات عمل التسعير (تبويب بلازور ٥) — العرض مرشّح بالحالة والدور
// من بيانات ProductPricingTransitions نفسها، والتنفيذ يعيد التحقق
// داخل معاملة؛ بوابة مسارات الخدمة الخاصة (EnsureProductWorkflow)
// في سياسات المنتجات وتُفرض داخل التنفيذ لا على المسار، لأن
// الانتقالات المباشرة لا تمر بها في بلازور.
// GET /api/products/:id/pricing-transitions
router.get('/:id/pricing-transitions', productsController.getPricingTransitions);

// POST /api/products/:id/pricing-transitions  { transitionId }
router.post('/:id/pricing-transitions', productsController.executePricingTransition);

// ═══════════════════════════════════════════════════════════════
// بدائل المصنع — صلاحيات بلازور: عرض ShowCost، إدارة factory|Account
// (+ Admin)، اعتماد/رفض AccountManager|SalesManager (+ Admin)
// ═══════════════════════════════════════════════════════════════
const canSeeAlternatives = requirePolicy(productPolicy.canSeeAlternatives, 'بدائل المصنع غير متاحة لهذا المستخدم');
const canManageAlternatives = requirePolicy(productPolicy.canManageAlternatives, 'غير مصرح لك بإدارة بدائل المصنع');
const canApproveAlternatives = requirePolicy(productPolicy.canApproveAlternatives, 'غير مصرح لك باعتماد بدائل المصنع');

// GET /api/products/:id/alternatives
router.get('/:id/alternatives', canSeeAlternatives, productsController.getAlternatives);

// POST /api/products/:id/alternatives
router.post('/:id/alternatives', canManageAlternatives, productsController.createAlternative);

// PUT /api/products/:id/alternatives/:altId
router.put('/:id/alternatives/:altId', canManageAlternatives, productsController.updateAlternative);

// DELETE /api/products/:id/alternatives/:altId
router.delete('/:id/alternatives/:altId', canManageAlternatives, productsController.deleteAlternative);

// POST /api/products/:id/alternatives/:altId/approve
router.post('/:id/alternatives/:altId/approve', canApproveAlternatives, productsController.approveAlternative);

// POST /api/products/:id/alternatives/:altId/reject
router.post('/:id/alternatives/:altId/reject', canApproveAlternatives, productsController.rejectAlternative);

// POST /api/products/:id/alternatives/:altId/images (multipart)
router.post(
  '/:id/alternatives/:altId/images',
  canManageAlternatives,
  productsController.uploadAlternativeImage,
  productsController.addAlternativeImage
);

// DELETE /api/products/:id/alternatives/:altId/images/:imageId
router.delete('/:id/alternatives/:altId/images/:imageId', canManageAlternatives, productsController.deleteAlternativeImage);

// GET /api/products/:id/pdf
router.get('/:id/pdf', productsController.getProductPdf);

// رفع ملف PDF المنتج (JSON { pdfBase64 } أو multipart pdf) — بسياسة التعديل
// POST /api/products/:id/pdf
router.post('/:id/pdf', canEdit, productsController.uploadProductPdf, productsController.uploadPdf);

// حذف منتج - يتطلب جلسة وصلاحية حذف المنتجات
// DELETE /api/products/:id
router.delete(
  '/:id',
  authenticate,
  requirePolicy(productPolicy.canDelete, 'غير مصرح لك بحذف المنتجات'),
  productsController.remove
);

// تصدير الراوتر
module.exports = router;