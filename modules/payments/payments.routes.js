const express = require('express');
const router = express.Router();
const ctrl = require('./payments.controller');
const { authenticate, requirePolicy } = require('../../core/auth.middleware');
const { payments } = require('../../shared/authorization.policy');

// وحدة المدفوعات — بوابات الويب حرفيًا (قائمة بيومى 2026-12-27):
// القائمة والإحصاءات والسجل: frm_Payments:View أو Admin فقط؛
// الحذف: frm_Payments:Delete أو Admin حصرًا؛ الإنشاء/التعديل/
// السند/التحليل/منتقي الخزينة تُحسم داخل المتحكم بنوع الفاتورة.
const canView = requirePolicy(payments.canView, 'غير مصرح لك بعرض المدفوعات');
const canDelete = requirePolicy(payments.canDelete, 'غير مصرح لك بإلغاء المدفوعات');

router.use(authenticate);

router.get('/stats', canView, ctrl.stats);
router.get('/due', canView, ctrl.due);
router.get('/promises', canView, ctrl.promises);
router.post('/promises', ctrl.createPromise);
router.put('/promises/:id', ctrl.updatePromise);
router.get('/party-statement', canView, ctrl.partyStatement);
router.get('/cashboxes', ctrl.cashboxes);
router.get('/invoices', ctrl.invoices);
router.get('/analysis/:transactionId', ctrl.analysis);
router.get('/:id/receipt', ctrl.receipt);
router.get('/', canView, ctrl.list);
router.post('/', ctrl.create);
router.put('/:id', ctrl.update);
router.delete('/:id', canDelete, ctrl.remove);

module.exports = router;
