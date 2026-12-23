const express = require('express');
const router = express.Router();
const controller = require('./maintenance.controller');
const { authenticate } = require('../../core/auth.middleware');

// Module H — أوامر الصيانة: كل المسارات بجلسة صالحة، والبوابات
// الدقيقة (أدوار + مطالبات + تعيينات مرحلة) داخل الاستعلامات
// مرآةً لبلازور. صلاحية frmDeliveryMaintenance:View عرض فقط.
router.use(authenticate);

// القائمة والتفاصيل
router.get('/orders', controller.listOrders);
router.get('/orders/:id', controller.getOrder);

// الإنشاء: بحث عميل ثم فواتيره، أو من شكوى — لا رقم مكتوب
router.get('/clients/search', controller.searchClients);
router.get('/clients/:partyId/invoices', controller.clientInvoices);
router.get('/employees', controller.employeeOptions);
router.post('/orders/from-complaint', controller.createFromComplaint);
router.post('/orders', controller.createOrder);

// انتقالات الطابور
router.post('/orders/:id/start', controller.transition('start'));
router.post('/orders/:id/ready', controller.transition('ready'));
router.post('/orders/:id/unrepairable', controller.transition('unrepairable'));
router.post('/orders/:id/close-replacement', controller.transition('close-replacement'));
router.post('/orders/:id/close-credit', controller.transition('close-credit'));
router.post('/orders/:id/cancel', controller.transition('cancel'));
router.post('/orders/:id/reclassify', controller.transition('reclassify'));

// متحمّل التكلفة وبنودها
router.post('/orders/:id/bearer', controller.setBearer);
router.post('/orders/:id/cost-lines', controller.addCostLine);
router.delete('/cost-lines/:costLineId', controller.deleteCostLine);

// عرض السعر وفاتورة الصيانة والجزاء والإغلاق
router.post('/orders/:id/quote', controller.setQuote);
router.post('/orders/:id/quote/decide', controller.decideQuote);
router.post('/orders/:id/link-paid-invoice', controller.linkPaidInvoice);
router.post('/orders/:id/penalty/decide', controller.decidePenalty);
router.post('/orders/:id/close', controller.closeOrder);

// خطة المراحل ومراحلها
router.get('/plan-options', controller.planOptions);
router.get('/orders/:id/plan', controller.getOrderPlan);
router.post('/orders/:id/plan', controller.createPlan);
router.get('/plans/:planId', controller.getPlan);
router.post('/stages/:stageId/start', controller.startStage);
router.post('/stages/:stageId/finish', controller.finishStage);
router.post('/stages/:stageId/approve', controller.approveStage);

module.exports = router;
