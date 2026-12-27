const express = require('express');
const router = express.Router();
const transactionsController = require('./transactions.controller');
const { authenticate, requirePolicy } = require('../../core/auth.middleware');
const { invoices: invoicePolicy } = require('../../shared/authorization.policy');
const paymentsQueries = require('../payments/payments.queries');
const transactionsQueries = require('./transactions.queries');
const { errorResponse } = require('../../shared/response.helper');

// بوابة إضافة دفعة لاحقة من التفاصيل: بيع بصلاحية
// frm_SalesInvoiveNew:Edit أو الأدمن، وشراء ببوابة المدفوعات
// القائمة — تُحسم بنوع الفاتورة المحمَّل قبل أي كتابة.
async function paymentsCreateGate(req, res, next) {
  try {
    const invoice = await paymentsQueries.getTransactionType(parseInt(req.params.id, 10));
    if (!invoice) return errorResponse(res, 'الفاتورة غير موجودة.', 404);
    if (!invoicePolicy.canAddPayment(req.auth, paymentsQueries.isPurchaseType(invoice.TransactionType))) {
      return errorResponse(res, 'غير مصرح لك بإضافة دفعة لهذه الفاتورة.', 403);
    }
    return next();
  } catch (err) {
    console.error('paymentsCreateGate:', err);
    return errorResponse(res, 'فشل التحقق من صلاحية الدفع', 500);
  }
}


// SAL-10 — بوابة مسار صريحة لتفاصيل الفاتورة الكاملة: تُحمَّل ترويسة
// الفاتورة (النوع + المنشئ) وتُطبَّق قواعد رؤية بلازور (بما فيها حماية
// فواتير منشئي AccountManager) قبل أن يقرأ الكنترولر أي تفاصيل —
// الحماية لم تعد معلّقة على طبقة الاستعلام وحدها.
async function fullInvoiceGate(req, res, next) {
  try {
    const id = parseInt(req.params.id, 10);
    const header = await transactionsQueries.getInvoiceAccessHeader(id);
    const creatorIsAccountManager = header && header.TransactionType === 'Sale'
      ? await transactionsQueries.isAccountManagerCreator(header.CreatedBy)
      : false;
    const decision = transactionsQueries.decideFullInvoiceAccess(req.auth, header, creatorIsAccountManager);
    if (!decision.ok) return errorResponse(res, decision.message, decision.status);
    return next();
  } catch (err) {
    console.error('fullInvoiceGate:', err);
    return errorResponse(res, 'فشل التحقق من صلاحية عرض الفاتورة', 500);
  }
}

// كل بيانات الفواتير مالية/مخزنية؛ لا يوجد Route مجهول هنا.
router.use(authenticate);

// ===================================
// 🧾 Transactions Routes - مرتبة صح لمنع تعارض المسارات
// ===================================

// ملخص الفواتير
router.get('/summary', transactionsController.getSummary);

// نموذج الإنشاء/التعديل: رقم مقترح ومخازن نشطة باسم الفرع
// ومنتجات عميل/معرض — قبل مسارات /:id حتى لا تُبتلع
router.get('/next-number', transactionsController.getNextNumber);
router.get('/form-warehouses', transactionsController.getFormWarehouses);
router.get('/form-products', transactionsController.getFormProducts);

// قائمة طلبات التعديل المعلقة (Admin/AccountManager)
router.get(
  '/edit-requests',
  requirePolicy(invoicePolicy.canApproveEdit),
  transactionsController.getPendingEditRequests,
);

// جلب كل الفواتير
router.get('/', transactionsController.getAll);

// نموذج التعديل الكامل + القدرات المحسوبة من صلاحيات السيرفر
router.get('/:id/edit-model', transactionsController.getEditModel);
router.put(
  '/:id/full-edit',
  requirePolicy(invoicePolicy.canFullEdit, 'التعديل الكامل متاح للمدير ومدير الحسابات فقط'),
  transactionsController.fullEdit,
);
router.get(
  '/:id/edit-history',
  requirePolicy(invoicePolicy.canViewHistory, 'سجل التعديلات متاح للمدير ومدير الحسابات فقط'),
  transactionsController.getEditHistory,
);
router.post(
  '/:id/restore/:auditId',
  requirePolicy(invoicePolicy.canRestore, 'الاسترجاع متاح للمدير ومدير الحسابات فقط'),
  transactionsController.restoreSnapshot,
);
router.post(
  '/mirror/:mirrorId/sync',
  requirePolicy(invoicePolicy.canFullEdit, 'مزامنة المرآة متاحة للمدير ومدير الحسابات فقط'),
  transactionsController.syncMirror,
);

// بيانات كاملة للتفاصيل والطباعة — خلف بوابة المسار الصريحة (SAL-10)
router.get('/:id/full', fullInvoiceGate, transactionsController.getFullInvoice);

// جلب مدفوعات فاتورة
router.get('/:id/payments', transactionsController.getPayments);

// جلب فاتورة بالـ ID (عام - بعد المسارات المحددة)
router.get('/:id', transactionsController.getById);

// إنشاء فاتورة جديدة
router.post('/', transactionsController.create);

// إضافة دفعة لفاتورة — تُحسم بنوع الفاتورة داخل paymentsCreateGate
// (بيع: frm_SalesInvoiveNew:Edit أو أدمن — شراء: بوابة المدفوعات)
router.post(
  '/:id/payments',
  paymentsCreateGate,
  transactionsController.addPayment,
);

// إلغاء فاتورة — صلاحية بلازور نفسها: frm_PartiesInvoices:Delete
router.post(
  '/:id/cancel',
  requirePolicy(invoicePolicy.canCancel, 'إلغاء الفواتير متاح لصاحب صلاحية حذف الفواتير أو المدير فقط'),
  transactionsController.cancel,
);

// طلب تعديل فاتورة
router.post('/:id/request-edit', transactionsController.requestEdit);

// موافقة / رفض طلب تعديل
router.post(
  '/:id/approve-edit',
  requirePolicy(invoicePolicy.canApproveEdit, 'مراجعة طلب تعديل الفاتورة متاحة للمدير ومدير الحسابات فقط'),
  transactionsController.approveEdit,
);
router.post(
  '/:id/reject-edit',
  requirePolicy(invoicePolicy.canApproveEdit, 'مراجعة طلب تعديل الفاتورة متاحة للمدير ومدير الحسابات فقط'),
  transactionsController.rejectEdit,
);

// تطبيق تعديل سريع (موعد تسليم + خصم) — مستخدم من الفرونت فلا
// يُحذف، ومغلق بقيود التعديل الكامل وسبب إلزامي
router.put(
  '/:id/apply-edit',
  requirePolicy(invoicePolicy.canFullEdit),
  transactionsController.applyEdit,
);

// تعديل سعر صنف منفرد يعتبر تعديلًا ماليًا كاملاً
router.put(
  '/:id/details/:detailId/price',
  requirePolicy(invoicePolicy.canFullEdit),
  transactionsController.updateDetailPrice,
);

// التعديل المحدود فقط: ملاحظات/موعد تسليم/حالة تسليم/طريقة
// دفع/فرصة مرتبطة — الخصم والأصناف من التعديل الكامل فقط
router.put(
  '/:id',
  requirePolicy(invoicePolicy.canLimitedEdit),
  transactionsController.update,
);

// تصدير الراوتر
module.exports = router;