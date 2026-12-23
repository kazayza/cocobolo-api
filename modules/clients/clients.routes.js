const express = require('express');
const router = express.Router();
const clientsController = require('./clients.controller');
const { authenticate, requirePolicy } = require('../../core/auth.middleware');
const { parties: partiesPolicy, invoices: invoicesPolicy, misc } = require('../../shared/authorization.policy');
// Phase 0: deny-by-default — كل مسارات الوحدة تتطلب جلسة صالحة.
router.use(authenticate);

// ===================================
// 👥 Clients Routes
// ===================================
// ⭐ QTN-04: سياسات الأطراف بمرآة بلازور — Customers/Index.razor:2359-2362
// (عرض frm_PartiesList:View، حذف frm_PartiesList:Delete) و
// Customers/Form.razor:1632-1633 (إضافة frm_Parties:Add، تعديل frm_Parties:Edit).

// ✅ TEST - للتجربة
router.get('/test', (req, res) => {
  res.json({ message: 'Test route works!' });
});

// ✅ check-phone - قبل أي حاجة (سطح دعم لنموذج العميل)
router.get('/check-phone', requirePolicy(partiesPolicy.canUseForm, 'غير مصرح لك بفحص أرقام الهاتف'), (req, res) => {
  clientsController.checkPhone(req, res);
});

// الـ Routes الثابتة
router.get('/summary', requirePolicy(partiesPolicy.canView, 'غير مصرح لك بعرض العملاء'), clientsController.getSummary);
router.get('/search', requirePolicy(partiesPolicy.canView, 'غير مصرح لك بعرض العملاء'), clientsController.search);
router.get('/list', requirePolicy(partiesPolicy.canView, 'غير مصرح لك بعرض العملاء'), clientsController.getList);
// تصدير العملاء (QTN-08) — زر بلازور بلا شرط خاص لكن صفحته
// مغلقة دون frm_PartiesList:View، فالبوابة canView نفسها.
router.get('/export', requirePolicy(partiesPolicy.canView, 'غير مصرح لك بتصدير العملاء'), clientsController.exportClients);
router.get('/referral-sources', requirePolicy(partiesPolicy.canUseForm, 'غير مصرح لك بعرض بيانات نموذج العميل'), clientsController.getReferralSources);
router.get('/party-types', requirePolicy(partiesPolicy.canUseForm, 'غير مصرح لك بعرض بيانات نموذج العميل'), clientsController.getPartyTypes);
router.get('/sales-stages', requirePolicy(partiesPolicy.canUseForm, 'غير مصرح لك بعرض بيانات نموذج العميل'), clientsController.getSalesStages);
router.get('/contact-sources', requirePolicy(partiesPolicy.canUseForm, 'غير مصرح لك بعرض بيانات نموذج العميل'), clientsController.getContactSources);

// الـ Route الرئيسي
router.get('/', requirePolicy(partiesPolicy.canView, 'غير مصرح لك بعرض العملاء'), clientsController.getAll);
router.post('/', requirePolicy(partiesPolicy.canAdd, 'غير مصرح لك بإضافة عميل'), clientsController.create);

// دفعات العميل المقدمة (قبل /:id حتى لا يبتلعها) — تُقرأ من نموذج الفاتورة
// أيضًا، فتمر بعرض الأطراف أو عرض فواتير البيع (صلاحيات السلف في بلازور
// مستعارة من الفواتير — CustomerAdvances.razor:331-332).
router.get('/:id/advances',
  requirePolicy(
    (auth) => partiesPolicy.canView(auth) || invoicesPolicy.canViewSales(auth),
    'غير مصرح لك بعرض دفعات العميل المقدمة',
  ),
  clientsController.getAdvances);
router.post('/:id/advances',
  requirePolicy(misc.canAddAdvance, 'غير مصرح لك بتسجيل دفعات العملاء المقدمة'),
  clientsController.addAdvance);
router.delete('/:id/advances/:chargeId',
  requirePolicy(misc.canDeleteAdvance, 'غير مصرح لك بحذف دفعات العملاء المقدمة'),
  clientsController.deleteAdvance);

// الـ Routes اللي فيها :id
router.get('/:id', requirePolicy(partiesPolicy.canView, 'غير مصرح لك بعرض العميل'), (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) {
    return res.status(400).json({
      success: false,
      message: 'معرف العميل غير صالح',
      receivedId: req.params.id
    });
  }
  clientsController.getById(req, res);
});

router.put('/:id', requirePolicy(partiesPolicy.canEdit, 'غير مصرح لك بتعديل عميل'), clientsController.update);
router.delete('/:id', requirePolicy(partiesPolicy.canDelete, 'غير مصرح لك بحذف عميل'), clientsController.remove);

module.exports = router;
