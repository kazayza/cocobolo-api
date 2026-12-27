const transactionsQueries = require('./transactions.queries');
const fullEditQueries = require('./invoice-full-edit.queries');
const invoicePolicy = require('../../shared/authorization.policy').invoices;
const deliveryDates = require('../../shared/delivery-dates');
const { successResponse, errorResponse, notFoundResponse } = require('../../shared/response.helper');

function sendOperationResult(res, result) {
  if (!result?.ok) {
    return errorResponse(res, result?.message || 'فشل تنفيذ الطلب', result?.status || 400);
  }
  return res.status(result.status || 200).json({
    success: true,
    message: result.message || 'تم التنفيذ بنجاح',
    data: result.data ?? null,
  });
}

// جلب كل الفواتير
// رسائل عربية عامة فقط: أخطاء التحقق ذات statusCode تحمل رسالتها
// العربية، وأي خطأ آخر (قاعدة بيانات/استثناء) لا يصل العميل خامًا.
function sendSafeError(res, err, fallback) {
  const status = err?.statusCode || 500;
  const message = status !== 500 && err?.message ? err.message : fallback;
  return errorResponse(res, message, status);
}

async function getAll(req, res) {
  try {
    const {
      type, startDate, endDate, partyId,
      search, status, hasRemaining, overdue, page, limit,
      dateFrom, dateTo, // أسماء بديلة (الشاشة بتبعت دي)
    } = req.query;

    // توحيد الأسماء: لو جات dateFrom/dateTo نستخدمهم
    const effStart = startDate || dateFrom;
    const effEnd = endDate || dateTo;

    const invoiceType = type || 'Sale';
    const canView = invoiceType === 'Purchase'
      ? invoicePolicy.canViewPurchases(req.auth)
      : invoicePolicy.canViewSales(req.auth);
    if (!canView) return errorResponse(res, 'ليس لديك صلاحية عرض هذه الفواتير', 403);

    const security = {
      excludeProtectedAccountManagerSales:
        !invoicePolicy.canSeeProtectedAccountManagerInvoices(req.auth),
      includeProfit: invoiceType === 'Sale' && invoicePolicy.canViewProfit(req.auth),
    };

    const remainingFilter = hasRemaining === 'true' || hasRemaining === true
      ? true
      : hasRemaining === 'false' || hasRemaining === false
        ? false
        : null;

    const transactions = await transactionsQueries.getAllTransactions({
      type: invoiceType, startDate: effStart, endDate: effEnd, partyId,
      search, status, hasRemaining: remainingFilter, overdue,
      page: parseInt(page, 10) || 1,
      limit: parseInt(limit, 10) || 20,
      ...security,
    });

    // تاريخ الاستحقاق المتفق عليه لفواتير البيع يُعرض مخفيًا لغير
    // المستثنين (قاعدة بلازور) — عرض فقط ولا يُكتب في القاعدة أبدًا.
    // أسطح نموذج التعديل (getById/full) ليست هنا عمدًا: محرروها يرون
    // الحقيقي، وإخفاؤها سيُحفظ مخفيًا عند الحفظ ويفسد البيانات.
    for (const row of transactions) {
      if (row.TransactionType === 'Sale') deliveryDates.maskRowDueDate(row, req.auth);
    }

    const stats = await transactionsQueries.getInvoicesStats({
      type: invoiceType, startDate: effStart, endDate: effEnd,
      search, status, hasRemaining: remainingFilter, overdue,
      ...security,
    });

    return res.json({
      data: transactions,
      stats,
      page: parseInt(page, 10) || 1,
      limit: parseInt(limit, 10) || 20,
    });
  } catch (err) {
    console.error('خطأ في جلب الفواتير:', err);
    return sendSafeError(res, err, 'فشل تحميل الفواتير');
  }
}

// جلب فاتورة بالـ ID
async function getById(req, res) {
  try {
    const { id } = req.params;
    const model = await fullEditQueries.getEditModel(parseInt(id, 10), req.auth);
    if (!model.ok) return sendOperationResult(res, model);
    const payments = await transactionsQueries.getPayments(id);
    return res.json({
      ...model.data.header,
      details: model.data.details,
      charges: model.data.charges,
      payments,
      mirror: model.data.mirror,
      profit: model.data.profit,
      capabilities: model.data.capabilities,
    });
  } catch (err) {
    console.error('خطأ في جلب الفاتورة:', err);
    return sendSafeError(res, err, 'فشل تحميل الفاتورة');
  }
}

// ملخص الفواتير
async function getSummary(req, res) {
  try {
    const type = req.query.type || 'Sale';
    const canView = type === 'Purchase'
      ? invoicePolicy.canViewPurchases(req.auth)
      : invoicePolicy.canViewSales(req.auth);
    if (!canView) return errorResponse(res, 'ليس لديك صلاحية عرض الملخص', 403);
    const stats = await transactionsQueries.getInvoicesStats({
      type,
      excludeProtectedAccountManagerSales:
        !invoicePolicy.canSeeProtectedAccountManagerInvoices(req.auth),
    });
    const summary = {
      totalCount: stats.TotalCount,
      totalAmount: stats.TotalSales,
      totalPaid: stats.TotalPaid,
      totalRemaining: stats.TotalRemaining,
    };
    return res.json(summary);
  } catch (err) {
    console.error('خطأ في جلب الملخص:', err);
    return sendSafeError(res, err, 'فشل تحميل الملخص');
  }
}

// إنشاء فاتورة
async function create(req, res) {
  try {
    const { partyId, transactionType, warehouseId } = req.body;

    if (!transactionType || !warehouseId || (transactionType !== 'Purchase' && !partyId)) {
      return errorResponse(res, 'البيانات غير مكتملة: العميل ونوع الفاتورة والمخزن مطلوبة.', 400);
    }
    const canCreate = transactionType === 'Purchase'
      ? invoicePolicy.canCreatePurchase(req.auth)
      : invoicePolicy.canCreateSales(req.auth);
    if (!canCreate) return errorResponse(res, 'ليس لديك صلاحية إنشاء هذه الفاتورة', 403);

    const created = await transactionsQueries.createTransaction({
      ...req.body,
      createdBy: req.auth.username,
    });

    return res.json({
      success: true,
      transactionId: created.transactionId,
      mirrorTransactionId: created.mirrorTransactionId ?? null,
      referenceNumber: created.referenceNumber ?? null,
      grandTotal: created.grandTotal ?? null,
      paidAmount: created.paidAmount ?? null,
      remainingAmount: created.remainingAmount ?? null,
      invoiceStatus: created.invoiceStatus ?? null,
      message: 'تم إنشاء الفاتورة بنجاح'
    });
  } catch (err) {
    console.error('خطأ في إنشاء الفاتورة:', err);
    return sendSafeError(res, err, 'فشل إنشاء الفاتورة');
  }
}

// إلغاء فاتورة (مطابق لبلازور CancelInvoiceAsync)
// POST /api/transactions/:id/cancel — Body: { reason? }
async function cancel(req, res) {
  try {
    const id = parseInt(req.params.id, 10);
    if (!id) return errorResponse(res, 'معرّف فاتورة غير صالح', 400);

    const result = await transactionsQueries.cancelTransaction(
      id,
      (req.body && req.body.reason) || '',
      req.auth.username,
    );
    return successResponse(res, null, result.message);
  } catch (err) {
    console.error('❌ cancel:', err.message);
    return sendSafeError(res, err, 'فشل إلغاء الفاتورة');
  }
}

// إضافة دفعة
async function addPayment(req, res) {
  try {
    const { id } = req.params;
    const { amount, createdBy } = req.body;

    if (!amount || amount <= 0) {
      return errorResponse(res, 'المبلغ مطلوب ويجب أن يكون أكبر من صفر', 400);
    }

    const result = await transactionsQueries.addPayment({
      transactionId: id,
      amount: req.body.amount,
      cashBoxId: req.body.cashBoxId,
      paymentMethod: req.body.paymentMethod,
      paymentDate: req.body.paymentDate,
      notes: req.body.notes,
      createdBy: req.auth.username,
    });

    return res.json({
      success: true,
      paymentId: result.paymentId,
      paidAmount: result.paidAmount,
      remainingAmount: result.remainingAmount,
      invoiceStatus: result.invoiceStatus,
      message: 'تم إضافة الدفعة بنجاح'
    });
  } catch (err) {
    console.error('خطأ في إضافة الدفعة:', err);
    return sendSafeError(res, err, 'فشل إضافة الدفعة');
  }
}

// جلب مدفوعات فاتورة
async function getPayments(req, res) {
  try {
    const { id } = req.params;
    const access = await fullEditQueries.getEditModel(parseInt(id, 10), req.auth);
    if (!access.ok) return sendOperationResult(res, access);
    const payments = await transactionsQueries.getPayments(id);
    return res.json(payments);
  } catch (err) {
    console.error('خطأ في جلب المدفوعات:', err);
    return sendSafeError(res, err, 'فشل تحميل المدفوعات');
  }
}

// ═══════════════════════════════════════════════════════════
// 🧾 نظام طلبات تعديل الفواتير
// ═══════════════════════════════════════════════════════════

// طلب تعديل فاتورة
// POST /api/transactions/:id/request-edit
// Body: { requestedBy, reason }
async function requestEdit(req, res) {
  try {
    const id = parseInt(req.params.id, 10);
    if (!id) return errorResponse(res, 'معرّف فاتورة غير صالح', 400);

    const { reason } = req.body || {};
    if (!String(reason || '').trim()) return errorResponse(res, 'سبب التعديل مطلوب', 400);

    await transactionsQueries.requestEdit(id, req.auth.username, reason, req.auth);
    return successResponse(res, null, 'تم إرسال طلب التعديل بنجاح');
  } catch (err) {
    console.error('❌ requestEdit:', err.message);
    return sendSafeError(res, err, 'فشل إرسال طلب التعديل');
  }
}

// قائمة طلبات التعديل المعلقة
// GET /api/transactions/edit-requests
async function getPendingEditRequests(req, res) {
  try {
    const requests = await transactionsQueries.getPendingEditRequests();
    return successResponse(res, requests, 'تم جلب الطلبات بنجاح');
  } catch (err) {
    console.error('❌ getPendingEditRequests:', err.message);
    return sendSafeError(res, err, 'فشل جلب الطلبات');
  }
}

// موافقة على طلب تعديل
// POST /api/transactions/:id/approve-edit
// Body: { approvedBy }
async function approveEdit(req, res) {
  try {
    const id = parseInt(req.params.id, 10);
    if (!id) return errorResponse(res, 'معرّف فاتورة غير صالح', 400);

    await transactionsQueries.approveEditRequest(
      id,
      req.auth.username,
      req.body?.notes || req.body?.reviewNotes || null,
    );
    return successResponse(res, null, 'تمت الموافقة على طلب التعديل');
  } catch (err) {
    console.error('❌ approveEdit:', err.message);
    return sendSafeError(res, err, 'فشل الموافقة');
  }
}

// رفض طلب تعديل
// POST /api/transactions/:id/reject-edit
// Body: { rejectedBy, reason }
async function rejectEdit(req, res) {
  try {
    const id = parseInt(req.params.id, 10);
    if (!id) return errorResponse(res, 'معرّف فاتورة غير صالح', 400);

    const { reason } = req.body || {};
    await transactionsQueries.rejectEditRequest(id, req.auth.username, reason);
    return successResponse(res, null, 'تم رفض طلب التعديل');
  } catch (err) {
    console.error('❌ rejectEdit:', err.message);
    return sendSafeError(res, err, 'فشل الرفض');
  }
}

// تطبيق التعديل الفعلي (تاريخ تسليم + خصم)
// PUT /api/transactions/:id/apply-edit
// Body: { dueDate?, discountPercentage?, discountAmount?, editedBy }
async function applyEdit(req, res) {
  try {
    const id = parseInt(req.params.id, 10);
    if (!id) return errorResponse(res, 'معرّف فاتورة غير صالح', 400);

    const { dueDate, discountPercentage, discountAmount, discountEntryMode } = req.body || {};
    const reason = req.body?.reason || req.body?.fullEditReason || req.body?.changeReason;
    if (!String(reason || '').trim()) return errorResponse(res, 'سبب التعديل إلزامي.', 400);

    const result = await transactionsQueries.applyInvoiceEdit({
      transactionId: id,
      dueDate,
      discountPercentage,
      discountAmount,
      discountEntryMode,
      reason,
      editedBy: req.auth.username,
    });
    return successResponse(res, result, 'تم تطبيق التعديل بنجاح');
  } catch (err) {
    console.error('❌ applyEdit:', err.message);
    return sendSafeError(res, err, 'فشل تطبيق التعديل');
  }
}

// تعديل مبلغ صنف + تسجيل PriceHistory
// PUT /api/transactions/:id/details/:detailId/price
// Body: { newUnitPrice, editedBy, changeReason }
async function updateDetailPrice(req, res) {
  try {
    const transactionId = parseInt(req.params.id, 10);
    const detailId = parseInt(req.params.detailId, 10);
    if (!transactionId || !detailId) {
      return errorResponse(res, 'معرّفات غير صالحة', 400);
    }

    const { newUnitPrice, changeReason } = req.body || {};
    if (newUnitPrice === undefined || newUnitPrice === null) {
      return errorResponse(res, 'السعر الجديد مطلوب', 400);
    }

    const result = await transactionsQueries.updateDetailPrice(
      transactionId, detailId, newUnitPrice,
      req.auth.username, changeReason,
    );

    if (!result.success) return errorResponse(res, result.message, result.status || 400);
    return successResponse(res, {
      grandTotal: result.grandTotal,
      remainingAmount: result.remainingAmount,
      invoiceStatus: result.invoiceStatus,
    }, 'تم تعديل سعر الصنف وتسجيله في سجل التسعير');
  } catch (err) {
    console.error('❌ updateDetailPrice:', err.message);
    return sendSafeError(res, err, 'فشل تعديل السعر');
  }
}

// تصدير بيانات الفاتورة كاملة (للـ PDF)
// GET /api/transactions/:id/full
async function getFullInvoice(req, res) {
  try {
    const id = parseInt(req.params.id, 10);
    if (!id) return errorResponse(res, 'معرّف فاتورة غير صالح', 400);

    const editModel = await fullEditQueries.getEditModel(id, req.auth);
    if (!editModel.ok) return sendOperationResult(res, editModel);

    const payments = await transactionsQueries.getPayments(id);
    const data = {
      header: editModel.data.header,
      details: editModel.data.details,
      charges: editModel.data.charges,
      payments,
      mirror: editModel.data.mirror,
      profit: editModel.data.profit,
      capabilities: editModel.data.capabilities,
    };
    return successResponse(res, data, 'تم جلب بيانات الفاتورة');
  } catch (err) {
    console.error('❌ getFullInvoice:', err.message);
    return sendSafeError(res, err, 'فشل جلب بيانات الفاتورة');
  }
}

// تحديث فاتورة (مطابق بلازور UpdateInvoiceAsync) - يحدث الملاحظات والتسليم والدفع والخصم مع إعادة حساب الإجماليات
// PUT /api/transactions/:id
async function update(req, res) {
  try {
    const id = parseInt(req.params.id, 10);
    if (!id) return errorResponse(res, 'معرّف فاتورة غير صالح', 400);

    const result = await transactionsQueries.updateTransaction(id, {
      ...req.body,
      editedBy: req.auth.username,
    });
    if (!result.success) return errorResponse(res, result.message, result.status || 400);
    return successResponse(res, null, 'تم حفظ التعديل المحدود بنجاح');
  } catch (err) {
    console.error('❌ update:', err.message);
    return sendSafeError(res, err, 'فشل تحديث الفاتورة');
  }
}

// ═══════════════════════════════════════════════════════════
// التعديل الكامل + السجل + الاسترجاع (Blazor 913cc57)
// ═══════════════════════════════════════════════════════════
async function getEditModel(req, res) {
  try {
    const result = await fullEditQueries.getEditModel(parseInt(req.params.id, 10), req.auth);
    return sendOperationResult(res, result);
  } catch (err) {
    console.error('getEditModel:', err);
    return sendSafeError(res, err, 'فشل تحميل نموذج تعديل الفاتورة');
  }
}

async function fullEdit(req, res) {
  try {
    const result = await fullEditQueries.fullEditInvoice(
      parseInt(req.params.id, 10),
      req.body || {},
      req.auth,
    );
    return sendOperationResult(res, result);
  } catch (err) {
    console.error('fullEdit invoice:', err);
    return sendSafeError(res, err, 'فشل حفظ التعديل الكامل');
  }
}

async function getEditHistory(req, res) {
  try {
    const result = await fullEditQueries.getEditHistory(
      parseInt(req.params.id, 10),
      req.auth,
    );
    return sendOperationResult(res, result);
  } catch (err) {
    console.error('getEditHistory:', err);
    return sendSafeError(res, err, 'فشل تحميل سجل التعديلات');
  }
}

async function restoreSnapshot(req, res) {
  try {
    const result = await fullEditQueries.restoreSnapshot(
      parseInt(req.params.id, 10),
      req.params.auditId,
      req.body?.reason,
      req.auth,
    );
    return sendOperationResult(res, result);
  } catch (err) {
    console.error('restoreSnapshot:', err);
    return sendSafeError(res, err, 'فشل استرجاع نسخة الفاتورة');
  }
}

async function syncMirror(req, res) {
  try {
    const result = await fullEditQueries.syncMirrorWithSale(
      parseInt(req.params.mirrorId, 10),
      req.auth,
    );
    return sendOperationResult(res, result);
  } catch (err) {
    console.error('syncMirror:', err);
    return sendSafeError(res, err, 'فشل مزامنة فاتورة الشراء المرآة');
  }
}

// ═══════════════════════════════════════════════════════════
// نموذج الفاتورة: رقم مقترح + مخازن + منتجات
// ═══════════════════════════════════════════════════════════
async function getNextNumber(req, res) {
  try {
    const type = req.query.type === 'Purchase' ? 'Purchase' : 'Sale';
    const canCreate = type === 'Purchase'
      ? invoicePolicy.canCreatePurchase(req.auth)
      : invoicePolicy.canCreateSales(req.auth);
    if (!canCreate && !invoicePolicy.canFullEdit(req.auth)) {
      return errorResponse(res, 'ليس لديك صلاحية إنشاء هذه الفاتورة', 403);
    }
    const data = await transactionsQueries.getNextInvoiceNumber(type);
    return successResponse(res, data, 'تم جلب رقم الفاتورة المقترح');
  } catch (err) {
    console.error('getNextNumber:', err);
    return sendSafeError(res, err, 'فشل جلب رقم الفاتورة المقترح');
  }
}

async function getFormWarehouses(req, res) {
  try {
    const warehouses = await transactionsQueries.getFormWarehouses(req.auth.username);
    return res.json(warehouses);
  } catch (err) {
    console.error('getFormWarehouses:', err);
    return sendSafeError(res, err, 'فشل تحميل المخازن');
  }
}

async function getFormProducts(req, res) {
  try {
    const canUse = invoicePolicy.canCreateSales(req.auth)
      || invoicePolicy.canFullEdit(req.auth)
      || invoicePolicy.canViewSales(req.auth)
      || invoicePolicy.canCreatePurchase(req.auth);
    if (!canUse) return errorResponse(res, 'ليس لديك صلاحية عرض منتجات الفاتورة', 403);
    const products = await transactionsQueries.getFormProducts({
      partyId: req.query.partyId || req.query.customerId || null,
      warehouseId: req.query.warehouseId || null,
      search: req.query.search || req.query.q || '',
      source: req.query.source || 'all',
      limit: req.query.limit || 50,
    });
    return res.json(products);
  } catch (err) {
    console.error('getFormProducts:', err);
    return sendSafeError(res, err, 'فشل تحميل منتجات الفاتورة');
  }
}

// تصدير الدوال
module.exports = {
  getAll,
  getById,
  getSummary,
  create,
  update,
  addPayment,
  cancel,
  getPayments,
  requestEdit,
  getPendingEditRequests,
  approveEdit,
  rejectEdit,
  applyEdit,
  updateDetailPrice,
  getFullInvoice,
  getEditModel,
  fullEdit,
  getEditHistory,
  restoreSnapshot,
  syncMirror,
  getNextNumber,
  getFormWarehouses,
  getFormProducts,
};