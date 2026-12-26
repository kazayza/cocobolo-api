// Module C — مسارات مراجعة الجوب أوردر وورقته وأمر التنفيذ
// والعينة الواحدة: كلها بجلسة صالحة، والبوابات الدقيقة داخل
// المتحكم مرآةً لبلازور.
const express = require('express');
const multer = require('multer');
const router = express.Router();
const controller = require('./job-order.controller');
const { authenticate } = require('../../core/auth.middleware');

router.use(authenticate);

// صورة عينة واحدة بحد بلازور (5 ميجابايت، JPG/PNG/WEBP).
const uploadSample = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 2 },
});

function uploadMiddleware(fields) {
  return (req, res, next) => {
    const handler = fields.length === 1
      ? uploadSample.single(fields[0].name)
      : uploadSample.fields(fields);
    handler(req, res, (err) => {
      if (err) {
        const message = err.code === 'LIMIT_FILE_SIZE'
          ? 'حجم الصورة يتجاوز 5MB.'
          : 'تعذر قراءة ملف الصورة.';
        return res.status(400).json({ success: false, message });
      }
      return next();
    });
  };
}

// أوامر التنفيذ
router.get('/execution-orders', controller.listExecutionOrders);
router.get('/execution-orders/invoice/:invoiceId', controller.getExecutionOrder);
router.post('/execution-orders/invoice/:invoiceId/approve',
  uploadMiddleware([{ name: 'sampleImage', maxCount: 1 }]),
  controller.approveExecution);
router.post('/execution-orders/invoice/:invoiceId/request-change',
  controller.requestChange);
router.post('/execution-orders/invoice/:invoiceId/assign-execution',
  controller.assignExecution);

// ملف الجوب أوردر للعميل: المقاعد والفواتير والأعلام، وطلب
// رأي، وتحويل مهندس التصميم — البوابات داخل المتحكم.
router.get('/file/:partyId/context', controller.getFileContext);
router.post('/file/:partyId/opinion', controller.requestOpinion);
router.post('/file/:partyId/transfer-design', controller.transferDesign);

// مركز مراجعة أوامر التشغيل (بند بيومى 6): تجميع التبويبات
// الأربع بمراحل المراجعة الحقيقية وعدّ الصور الناقصة، للعرض
// فقط؛ الإجراءات على مسارات المراجعة التالية ببواباتها.
router.get('/review-center', controller.getReviewCenter);

// مراجعة الجوب أوردر لكل فاتورة
router.get('/review/invoice/:invoiceId', controller.getReview);
router.post('/review/invoice/:invoiceId/entries', controller.addReviewEntry);
router.post('/review/invoice/:invoiceId/reopen', controller.reopenReview);

// ورقة أمر التشغيل — واختيار منتجاتها وطباعتها لمدير
// الحسابات والأدمن بلا ربط إلزامي بفاتورة (بند بيومى 3)،
// والبوابة داخل المتحكم قبل أي استعلام.
router.get('/sheet/invoice/:invoiceId', controller.getSheet);
router.get('/sheet/products/search', controller.searchSheetProducts);
router.post('/sheet/selection', controller.getSheetSelection);

// معرض صور الجوب أوردر (بند بيومى 5): عرض وإضافة صورة
// معنونة واعتماد اقتراح كتالوج وحذف ومحتوى صورة مرفوعة،
// والبوابات الدقيقة داخل المتحكم على الخادم.
router.get('/gallery/invoice/:invoiceId', controller.getGallery);
router.post('/gallery/invoice/:invoiceId/images',
  uploadMiddleware([{ name: 'image', maxCount: 1 }]),
  controller.addGalleryImage);
router.post('/gallery/invoice/:invoiceId/approve-catalog',
  controller.approveCatalogImage);
router.post('/gallery/invoice/:invoiceId/approve-all-catalog',
  controller.approveAllCatalog);
router.post('/gallery/invoice/:invoiceId/images/:galleryImageId/approve',
  controller.approveGalleryImage);
router.post('/gallery/invoice/:invoiceId/slot-state',
  controller.setGallerySlotState);
router.delete('/gallery/invoice/:invoiceId/slot-state/:slotStateId',
  controller.clearGallerySlotState);
router.delete('/gallery/invoice/:invoiceId/images/:galleryImageId',
  controller.deleteGalleryImage);
router.get('/gallery/images/:galleryImageId/content',
  controller.galleryImageContent);

// العينة الواحدة
router.get('/samples/order/:orderId', controller.getSample);
router.post('/samples/order/:orderId/deliver', controller.deliverSample);
router.post('/samples/order/:orderId/send',
  uploadMiddleware([
    { name: 'veneer', maxCount: 1 },
    { name: 'paint', maxCount: 1 },
  ]),
  controller.sendSample);
router.post('/samples/order/:orderId/decide', controller.decideSample);

module.exports = router;
