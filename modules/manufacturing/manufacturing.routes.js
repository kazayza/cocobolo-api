const express = require('express');
const multer = require('multer');
const router = express.Router();
const controller = require('./manufacturing.controller');
const { authenticate } = require('../../core/auth.middleware');

// Phase C — التصنيع: كل المسارات بجلسة صالحة، والبوابات الدقيقة
// (أدوار + تعيينات على الصف) داخل المتحكم مرآةً لبلازور.
router.use(authenticate);

// صورة مرحلة واحدة في الطلب، بحد بلازور نفسه (10 ميجابايت).
const uploadStageImage = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
});

function uploadImageMiddleware(req, res, next) {
  uploadStageImage.single('file')(req, res, (err) => {
    if (err) {
      const message = err.code === 'LIMIT_FILE_SIZE'
        ? 'حجم الصورة يتجاوز 10 ميجابايت.'
        : 'تعذر قراءة ملف الصورة.';
      return res.status(400).json({ success: false, message });
    }
    return next();
  });
}

// خطط الإنتاج
router.get('/plans', controller.listPlans);
router.get('/execution-approval-warning/resolve', controller.resolveExecutionApprovalWarning);
router.get('/plans/:planId', controller.getPlan);

// متابعة المراحل وخطة القسم
router.get('/stage-follow', controller.stageFollow);
router.get('/department-plan', controller.departmentPlan);

// صور المراحل
router.get('/stages/:stageId/images', controller.listImages);
router.post('/stages/:stageId/images', uploadImageMiddleware, controller.uploadImage);
router.delete('/stages/:stageId/images/:imageId', controller.deleteImage);
router.get('/images/:imageId/content', controller.imageContent);

// بدء مرحلة وإنهاؤها وإبلاغ تعذرها واعتمادها وطلب تغيير تاريخها
router.post('/stages/:stageId/start', controller.startStage);
router.post('/stages/:stageId/unable', controller.reportUnable);
router.post('/stages/:stageId/complete', controller.completeStage);
router.post('/stages/:stageId/approve', controller.approveStage);
router.post('/stages/:stageId/date-change', controller.requestDateChange);

// طلبات تغيير التاريخ (قرارها لمدير الإنتاج أو الأدمن)
router.get('/date-change-requests', controller.listDateChangeRequests);
router.post('/date-change-requests/:requestId/decide', controller.decideDateChange);

// اجتماع الخطة
router.post('/meetings/:meetingId/respond', controller.respondMeeting);

// الخامات المتوقعة على مرحلة
router.get('/stages/:stageId/materials', controller.listMaterials);
router.post('/stages/:stageId/materials', controller.createMaterial);
router.put('/materials/:requestId', controller.updateMaterial);
router.delete('/materials/:requestId', controller.deleteMaterial);

module.exports = router;
