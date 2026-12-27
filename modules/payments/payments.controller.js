const q = require('./payments.queries');
const transactionsQueries = require('../transactions/transactions.queries');
const notificationsQueries = require('../notifications/notifications.queries');
const policies = require('../../shared/authorization.policy');
const { errorResponse, notFoundResponse } = require('../../shared/response.helper');

const DENIED = 'غير مصرح لك بتنفيذ هذا الإجراء على المدفوعات.';

function sendError(res, err, fallback) {
  const status = err.statusCode || 500;
  return errorResponse(res, status === 500 ? fallback : err.message, status);
}

function isPurchaseOf(invoice) {
  return q.isPurchaseType(invoice.TransactionType);
}

// فاتورة محمية (بيع أنشأها AccountManager) خارج نطاق هذا المستخدم؟
async function isProtectedFrom(auth, invoice) {
  if (!invoice || invoice.TransactionType !== 'Sale') return false;
  if (policies.invoices.canSeeProtectedAccountManagerInvoices(auth)) return false;
  return transactionsQueries.isAccountManagerCreator(invoice.CreatedBy);
}

// GET /api/payments — قائمة بيع/شراء (بوابة العرض في المسارات)
async function list(req, res) {
  try {
    // تبويب الشراء بعد دخول القائمة: Admin وAccountManager وAccount فقط
    if (req.query.type === 'Purchase'
      && !policies.payments.canViewPurchaseTab(req.auth)) {
      return errorResponse(res, DENIED, 403);
    }
    const data = await q.getPayments(req.query, req.auth);
    return res.json({
      success: true,
      data: { ...data, capabilities: policies.payments.capabilities(req.auth) },
    });
  } catch (err) {
    console.error('payments.list:', err);
    return sendError(res, err, 'فشل تحميل المدفوعات');
  }
}

// GET /api/payments/stats — بنفس نطاق القائمة حرفيًا
async function stats(req, res) {
  try {
    if (req.query.type === 'Purchase'
      && !policies.payments.canViewPurchaseTab(req.auth)) {
      return errorResponse(res, DENIED, 403);
    }
    const data = await q.getStats(req.query, req.auth);
    return res.json({ success: true, data });
  } catch (err) {
    console.error('payments.stats:', err);
    return sendError(res, err, 'فشل تحميل إحصائيات المدفوعات');
  }
}

// GET /api/payments/cashboxes?type=Sale|Purchase — منتقي ضيق
async function cashboxes(req, res) {
  try {
    const isPurchase = req.query.type === 'Purchase';
    if (!policies.payments.canPickCashbox(req.auth, isPurchase)) {
      return errorResponse(res, DENIED, 403);
    }
    const data = await q.getCashboxPicker();
    return res.json({ success: true, data });
  } catch (err) {
    console.error('payments.cashboxes:', err);
    return sendError(res, err, 'فشل تحميل الخزائن');
  }
}

// GET /api/payments/invoices?type=&search= — بحث نموذج الإضافة
async function invoices(req, res) {
  try {
    const isPurchase = req.query.type === 'Purchase';
    if (!policies.payments.canCreate(req.auth, isPurchase)) {
      return errorResponse(res, DENIED, 403);
    }
    const data = await q.searchInvoicesForPayment(req.query, req.auth);
    return res.json({ success: true, data });
  } catch (err) {
    console.error('payments.invoices:', err);
    return sendError(res, err, 'فشل بحث الفواتير');
  }
}

// POST /api/payments — إنشاء من شاشة المدفوعات ببوابة payments.canCreate
// بحسب نوع الفاتورة؛ ومن تفاصيل فاتورة بيع يُضاف صاحب
// frm_SalesInvoiveNew:Edit (نفس الإجراء، بوابة اتحادية خادميًا).
async function create(req, res) {
  try {
    const transactionId = parseInt(req.body?.transactionId, 10);
    if (!transactionId) return errorResponse(res, 'يرجى اختيار الفاتورة.', 400);
    const invoice = await q.getTransactionType(transactionId);
    if (!invoice) return notFoundResponse(res, 'الفاتورة غير موجودة.');
    const isPurchase = isPurchaseOf(invoice);
    // نوع الدفعة يطابق نوع الفاتورة إن أرسلته الواجهة
    if (req.body?.type && (req.body.type === 'Purchase') !== isPurchase) {
      return errorResponse(res, 'نوع الدفعة لا يطابق نوع الفاتورة المختارة.', 400);
    }
    const allowed = policies.payments.canCreate(req.auth, isPurchase)
      || (!isPurchase && policies.invoices.canAddPayment(req.auth, false));
    if (!allowed) return errorResponse(res, DENIED, 403);
    if (await isProtectedFrom(req.auth, invoice)) {
      return errorResponse(res, DENIED, 403);
    }
    if (req.body?.paymentDate) {
      const when = new Date(req.body.paymentDate);
      if (Number.isNaN(when.getTime())) {
        return errorResponse(res, 'تاريخ الدفعة غير صالح.', 400);
      }
      if (when.getTime() > Date.now() + 60000) {
        return errorResponse(res, 'تاريخ ووقت الدفعة لا يتجاوزان اليوم.', 400);
      }
    }
    const result = await transactionsQueries.addPayment({
      transactionId,
      amount: req.body.amount,
      cashBoxId: req.body.cashBoxId,
      paymentMethod: req.body.paymentMethod,
      paymentDate: req.body.paymentDate,
      notes: req.body.notes,
      createdBy: req.auth.username,
    });
    return res.status(201).json({
      success: true,
      paymentId: result.paymentId,
      message: 'تم تسجيل الدفعة بنجاح.',
      data: result,
    });
  } catch (err) {
    console.error('payments.create:', err);
    return sendError(res, err, 'فشل تسجيل الدفعة');
  }
}

// DELETE /api/payments/:id — السبب إلزامي خادميًا، وإشعار الأدمن به
async function remove(req, res) {
  try {
    const id = parseInt(req.params.id, 10);
    if (!id) return errorResponse(res, 'معرّف دفعة غير صالح', 400);
    const reason = String(req.body?.reason || '').trim();
    if (!reason) return errorResponse(res, 'سبب إلغاء الدفعة مطلوب', 400);
    const linked = await q.getPaymentInvoiceType(id);
    if (!linked) return notFoundResponse(res, 'الدفعة غير موجودة.');
    if (await isProtectedFrom(req.auth, linked)) {
      return errorResponse(res, DENIED, 403);
    }
    const result = await q.cancelPayment(id, reason, req.auth.username);
    try {
      await notificationsQueries.createNotificationSmart({
        title: 'إشعار مدفوعات',
        message: `تم إلغاء دفعة بقيمة ${result.amount} ج من فاتورة `
          + `${result.referenceNumber || ''} بواسطة ${req.auth.username} — السبب: ${reason}`,
        createdBy: req.auth.username,
        formName: 'sales/invoices',
        relatedTable: 'Transactions',
        relatedId: result.transactionId,
      }, 'Admin');
    } catch (err) {
      console.error('payments.cancel notify:', err.message);
    }
    return res.json({ success: true, message: 'تم إلغاء الدفعة وردت قيمتها للخزينة.', data: result });
  } catch (err) {
    console.error('payments.remove:', err);
    return sendError(res, err, 'فشل إلغاء الدفعة');
  }
}

// PUT /api/payments/:id — البوابة payments.canEdit بنوع فاتورة الدفعة.
async function update(req, res) {
  try {
    const id = parseInt(req.params.id, 10);
    if (!id) return errorResponse(res, 'معرّف دفعة غير صالح', 400);
    const linked = await q.getPaymentInvoiceType(id);
    if (!linked) return notFoundResponse(res, 'الدفعة غير موجودة.');
    if (!policies.payments.canEdit(req.auth, q.isPurchaseType(linked.TransactionType))) {
      return errorResponse(res, DENIED, 403);
    }
    if (await isProtectedFrom(req.auth, linked)) {
      return errorResponse(res, DENIED, 403);
    }
    const result = await q.updatePayment(id, req.body || {}, req.auth.username);
    return res.json({ success: true, message: 'تم تعديل الدفعة بنجاح.', data: result });
  } catch (err) {
    console.error('payments.update:', err);
    return sendError(res, err, 'فشل تعديل الدفعة');
  }
}

// GET /api/payments/:id/receipt — بوابة العرض، أو منشئ الدفعة نفسه
// حتى يرى سند دفعته بعد الحفظ من تفاصيل الفاتورة بلا صلاحية عرض
async function receipt(req, res) {
  try {
    const id = parseInt(req.params.id, 10);
    if (!id) return errorResponse(res, 'معرّف دفعة غير صالح', 400);
    const data = await q.getReceipt(id);
    if (!data) return notFoundResponse(res, 'الدفعة غير موجودة.');
    const payment = data.Payment;
    const isCreator = payment.CreatedBy
      && payment.CreatedBy === req.auth.username;
    const isPurchase = q.isPurchaseType(payment.TransactionType);
    const canSee = isCreator
      || (policies.payments.canView(req.auth)
        && (!isPurchase || policies.payments.canViewPurchaseTab(req.auth)));
    if (!canSee) {
      return errorResponse(res, DENIED, 403);
    }
    if (await isProtectedFrom(req.auth, {
      TransactionType: payment.TransactionType,
      CreatedBy: payment.InvoiceCreatedBy,
    })) {
      return errorResponse(res, DENIED, 403);
    }
    return res.json({ success: true, data });
  } catch (err) {
    console.error('payments.receipt:', err);
    return sendError(res, err, 'فشل تحميل سند الدفعة');
  }
}

// GET /api/payments/analysis/:transactionId?amount=&excludePaymentId=
// بوابته عرض أو إضافة أو تعديل بحسب نوع الفاتورة (نموذج الإضافة
// يعمل بلا صلاحية عرض القائمة)
async function analysis(req, res) {
  try {
    const id = parseInt(req.params.transactionId, 10);
    if (!id) return errorResponse(res, 'معرّف فاتورة غير صالح', 400);
    const invoice = await q.getTransactionType(id);
    if (!invoice) return notFoundResponse(res, 'الفاتورة غير موجودة.');
    const isPurchase = isPurchaseOf(invoice);
    const allowed = (policies.payments.canView(req.auth)
        && (!isPurchase || policies.payments.canViewPurchaseTab(req.auth)))
      || policies.payments.canCreate(req.auth, isPurchase)
      || policies.payments.canEdit(req.auth, isPurchase)
      || (!isPurchase && policies.invoices.canAddPayment(req.auth, false));
    if (!allowed) return errorResponse(res, DENIED, 403);
    if (await isProtectedFrom(req.auth, invoice)) {
      return errorResponse(res, DENIED, 403);
    }
    const data = await q.getAnalysis(id, req.query.amount, {
      excludePaymentId: req.query.excludePaymentId,
    });
    if (!data) return notFoundResponse(res, 'الفاتورة غير موجودة.');
    let duplicate = null;
    if (req.query.amount && Number(req.query.amount) > 0) {
      duplicate = await q.findSameDayDuplicate(
        id, req.query.amount, req.query.date, req.query.excludePaymentId,
      );
    }
    return res.json({ success: true, data: { ...data, DuplicateSameDay: duplicate } });
  } catch (err) {
    console.error('payments.analysis:', err);
    return sendError(res, err, 'فشل تحليل الدفعة');
  }
}

// GET /api/payments/due?type= — تحصيلات مستحقة (بوابة العرض في المسارات)
async function due(req, res) {
  try {
    if (req.query.type === 'Purchase'
      && !policies.payments.canViewPurchaseTab(req.auth)) {
      return errorResponse(res, DENIED, 403);
    }
    const data = await q.getDueCollections(req.query, req.auth);
    return res.json({ success: true, data });
  } catch (err) {
    console.error('payments.due:', err);
    return sendError(res, err, 'فشل تحميل التحصيلات المستحقة');
  }
}

// GET /api/payments/promises?type=&status= — وعود الدفع (بوابة العرض)
async function promises(req, res) {
  try {
    if (req.query.type === 'Purchase'
      && !policies.payments.canViewPurchaseTab(req.auth)) {
      return errorResponse(res, DENIED, 403);
    }
    const data = await q.getPromises(req.query, req.auth);
    return res.json({ success: true, data });
  } catch (err) {
    console.error('payments.promises:', err);
    return sendError(res, err, 'فشل تحميل وعود الدفع');
  }
}

// POST /api/payments/promises — بوابة إضافة دفعة بحسب نوع الفاتورة
async function createPromise(req, res) {
  try {
    const transactionId = parseInt(req.body?.transactionId, 10);
    if (!transactionId) return errorResponse(res, 'يرجى اختيار الفاتورة.', 400);
    const invoice = await q.getTransactionType(transactionId);
    if (!invoice) return notFoundResponse(res, 'الفاتورة غير موجودة.');
    if (!policies.payments.canCreate(req.auth, isPurchaseOf(invoice))) {
      return errorResponse(res, DENIED, 403);
    }
    if (await isProtectedFrom(req.auth, invoice)) {
      return errorResponse(res, DENIED, 403);
    }
    const result = await q.createPromise(req.body || {}, req.auth.username);
    return res.status(201).json({
      success: true, message: 'تم تسجيل وعد الدفع.', data: result,
    });
  } catch (err) {
    console.error('payments.createPromise:', err);
    return sendError(res, err, 'فشل تسجيل وعد الدفع');
  }
}

// PUT /api/payments/promises/:id — تعديل/تنفيذ/إلغاء ببوابة تعديل الدفعة
async function updatePromise(req, res) {
  try {
    const id = parseInt(req.params.id, 10);
    if (!id) return errorResponse(res, 'معرّف وعد غير صالح', 400);
    const linked = await q.getPromiseInvoiceType(id);
    if (!linked) return notFoundResponse(res, 'الوعد غير موجود.');
    if (!policies.payments.canEdit(req.auth, q.isPurchaseType(linked.TransactionType))) {
      return errorResponse(res, DENIED, 403);
    }
    if (await isProtectedFrom(req.auth, linked)) {
      return errorResponse(res, DENIED, 403);
    }
    const result = await q.updatePromise(id, req.body || {}, req.auth.username);
    return res.json({ success: true, message: 'تم تحديث وعد الدفع.', data: result });
  } catch (err) {
    console.error('payments.updatePromise:', err);
    return sendError(res, err, 'فشل تحديث وعد الدفع');
  }
}

// GET /api/payments/party-statement?partyId=&type= — كشف حساب طرف
async function partyStatement(req, res) {
  try {
    if (req.query.type === 'Purchase'
      && !policies.payments.canViewPurchaseTab(req.auth)) {
      return errorResponse(res, DENIED, 403);
    }
    const data = await q.getPartyStatement(req.query, req.auth);
    return res.json({ success: true, data });
  } catch (err) {
    console.error('payments.partyStatement:', err);
    return sendError(res, err, 'فشل تحميل كشف حساب الطرف');
  }
}


module.exports = {
  list, stats, cashboxes, invoices, create, remove, update, receipt, analysis,
  due, promises, createPromise, updatePromise, partyStatement,
};
