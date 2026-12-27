const express = require('express');
const router = express.Router();
const controller = require('./job-spec.controller');
const { authenticate, requirePolicy } = require('../../core/auth.middleware');
const { jobSpec } = require('../../shared/authorization.policy');

// الجوب أوردر (JobSpec) + تسعير المصنع ثلاثي الباقات — بوابات
// بلازور JobSpec.razor: العرض بأدواره أو frm_JobOrders:View،
// والتسعير Admin|AccountManager|factory، ورؤية التكلفة تضيف
// Account، واعتماد البديل/طلب التعديل للمبيعات.
router.use(authenticate);

const canView = requirePolicy(jobSpec.canView, 'ليس لديك صلاحية عرض الجوب أوردر.');
const canPrice = requirePolicy(jobSpec.canPrice, 'التسعير متاح للمدير ومدير الحسابات والمصنع فقط');
const canSeeCost = requirePolicy(jobSpec.canSeeCost, 'ورقة التكلفة غير متاحة لهذا المستخدم');
const canAnswer = requirePolicy(jobSpec.canAnswer, 'غير مصرح لك بهذا الإجراء');
const canProposeAlternative = requirePolicy(
  jobSpec.canProposeAlternative,
  'اقتراح البديل متاح للمصنع والأدمن والمحاسب ومدير الحسابات فقط');

// GET /api/job-spec/customers?search=
router.get('/customers', canView, controller.searchCustomers);
// GET /api/job-spec/customers/:partyId
router.get('/customers/:partyId', canView, controller.getPartyFile);
// GET /api/job-spec/products/:productId
router.get('/products/:productId', canView, controller.getProductFile);

// تسعير الثلاث باقات
router.get('/products/:productId/pricing', canSeeCost, controller.getPricing);
router.put('/products/:productId/pricing', canPrice, controller.savePricing);
router.post('/products/:productId/pricing/keep-cost', canPrice, controller.confirmCostUnchanged);
router.post('/products/:productId/pricing/no-price', canPrice, controller.saveNoPrice);

// الاستفسارات وطلب التعديل (الجهة تُحسم داخل المتحكم بالأدوار)
router.post('/products/:productId/inquiries', canView, controller.addInquiry);
router.post('/products/:productId/change-request', canAnswer, controller.requestChange);

// بدائل المصنع: اقتراح دائمًا للمصنع والأدمن والمحاسب ومدير
// الحسابات حتى بعد التسعير (المحاسب يحتاج عرض الجوب أوردر)،
// واعتماد بالمبيعات
router.post(
  '/products/:productId/alternatives',
  canView,
  canProposeAlternative,
  controller.uploadAlternativeImages,
  controller.proposeAlternative
);
router.post(
  '/products/:productId/alternatives/:alternativeId/approve',
  canAnswer,
  controller.approveAlternative
);

module.exports = router;
