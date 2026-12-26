const quotationsQueries = require('./quotations.queries');
const notificationsQueries = require('../notifications/notifications.queries');
const invoiceNotifications = require('../transactions/invoice-notifications');
const policy = require('../../shared/authorization.policy');
const { errorResponse, notFoundResponse } = require('../../shared/response.helper');
const { sql, connectDB } = require('../../core/database');
const { generateShareToken } = require('../../shared/share-token');

// رابط عام موقّع — مرآة Endpoints/QuotationEndpoints.cs:63 وQuotationForm.razor:
// {PUBLIC_WEB_BASE_URL}/q/{token} بتوكن ShareTokenService (لا رقم خام).
function buildPublicUrl(quotation) {
  const base = process.env.PUBLIC_WEB_BASE_URL;
  if (!base || !quotation) return null;
  const generated = generateShareToken('quotation', quotation.QuotationID, 30);
  if (!generated) return null;
  return `${String(base).replace(/\/$/, '')}/q/${generated.token}`;
}

function capabilities(auth) {
  return {
    canView: policy.quotations.canView(auth),
    canAdd: policy.quotations.canAdd(auth),
    canEdit: policy.quotations.canEdit(auth),
    canDelete: policy.quotations.canDelete(auth),
    canViewCost: policy.quotations.canViewCost(auth),
    canEditCost: policy.quotations.canEditCost(auth),
    canViewSalePrices: policy.quotations.canViewSalePrices(auth),
    canConvert: policy.quotations.canConvert(auth),
    canApproveDiscount: policy.quotations.canApproveDiscount(auth),
    canCommercialPricing: policy.quotations.canCommercialPricing(auth),
    canViewProfit: policy.quotations.canViewProfit(auth),
    canRequestDiscount: policy.quotations.canRequestDiscount(auth),
    discountAuthorityRole: policy.roles.admin(auth)
      || policy.roles.accountManager(auth)
      ? 'unlimited'
      : policy.roles.salesManager(auth) ? 'salesManager' : 'sales',
    canExport: policy.quotations.canExport(auth),
    isCostOnlyViewer: policy.quotations.isCostOnlyViewer(auth),
  };
}

async function isProtectedQuotation(quotation, auth) {
  if (!quotation || policy.quotations.canViewProtectedAccountManager(auth)) return false;
  const pool = await connectDB();
  const result = await pool.request()
    .input('username', sql.NVarChar(100), quotation.CreatedBy)
    .query(`SELECT TOP 1 1 AS Protected FROM Users WHERE Username = @username AND Role = N'AccountManager'`);
  return result.recordset.length > 0;
}

async function assertQuotationAccess(id, auth) {
  const quotation = await quotationsQueries.getQuotationById(id);
  if (!quotation) {
    const error = new Error('عرض السعر غير موجود');
    error.statusCode = 404;
    throw error;
  }
  if (await isProtectedQuotation(quotation, auth)) {
    const error = new Error('عرض السعر محمي حسب نطاق صلاحيات الحسابات');
    error.statusCode = 403;
    throw error;
  }
  return quotation;
}

function costForDetail(detail) {
  const tier = String(detail.PricingTier || 'Premium');
  if (detail.SelectedAlternativeID != null) {
    if (tier === 'CClass') return Number(detail.AlternativePurchasePriceCClass || 0);
    if (tier === 'Elite') return Number(detail.AlternativePurchasePriceElite ?? detail.AlternativePurchasePricePremium ?? 0);
    return Number(detail.AlternativePurchasePricePremium || 0);
  }
  if (tier === 'CClass') return Number(detail.PurchasePriceCClass || 0);
  if (tier === 'Elite') return Number(detail.PurchasePriceElite ?? detail.PurchasePrice ?? 0);
  return Number(detail.PurchasePrice || 0);
}

// سعر بيع المنتج المقترح داخل العرض/المنتقي: لقائمة السماح الستة
// فقط (قرار المالك 2026-12-20) ولو كان سعر العرض نفسه ظاهرًا
// لدوره — إجمالي العرض وسعر سطره بوابتهما القائمة لا تتغير.
const PRODUCT_SALE_FIELDS = [
  'SuggestedSalePriceCClass', 'SuggestedSalePrice', 'SuggestedSalePricePremium',
  'SuggestedSalePriceElite', 'AlternativeSalePriceCClass',
  'AlternativeSalePricePremium', 'AlternativeSalePriceElite',
];
function stripProductSalePrices(row, auth) {
  if (policy.products.canViewSalePrice(auth)) return row;
  for (const field of PRODUCT_SALE_FIELDS) delete row[field];
  return row;
}

function scopeQuotation(quotation, auth) {
  const scoped = { ...quotation };
  const canCost = policy.quotations.canViewCost(auth);
  const canSale = policy.quotations.canViewSalePrices(auth);
  scoped.PricesMasked = !canSale;
  // نسبة التسعير التجاري للأدمن ومدير الحسابات فقط — تُحذف من
  // الاستجابة نفسها لغيرهما (مبيعات وغيرها) لا تُخفى في الواجهة فقط.
  if (!policy.quotations.canCommercialPricing(auth)) {
    delete scoped.CommercialPricingPercent;
  }
  scoped.capabilities = capabilities(auth);
  scoped.publicUrl = buildPublicUrl(quotation);

  scoped.details = (quotation.details || []).map((raw) => {
    const detail = { ...raw };
    if (canCost) detail.UnitCost = costForDetail(detail);
    if (!canCost) {
      delete detail.PurchasePriceCClass;
      delete detail.PurchasePrice;
      delete detail.PurchasePriceElite;
      delete detail.AlternativePurchasePriceCClass;
      delete detail.AlternativePurchasePricePremium;
      delete detail.AlternativePurchasePriceElite;
      delete detail.UnitCost;
    }
    if (!canSale) {
      delete detail.UnitPrice;
      delete detail.TotalAmount;
      delete detail.SuggestedSalePriceCClass;
      delete detail.SuggestedSalePrice;
      delete detail.SuggestedSalePriceElite;
      delete detail.AlternativeSalePriceCClass;
      delete detail.AlternativeSalePricePremium;
      delete detail.AlternativeSalePriceElite;
    }
    stripProductSalePrices(detail, auth);
    return detail;
  });
  if (!canSale) {
    scoped.TotalAmount = 0;
    scoped.DiscountAmount = null;
    scoped.GrandTotal = 0;
    scoped.charges = [];
  }
  return scoped;
}

function scopeListRow(row, auth) {
  const scoped = { ...row };
  const canCost = policy.quotations.canViewCost(auth);
  const canSale = policy.quotations.canViewSalePrices(auth);
  scoped.PricesMasked = !canSale;
  delete scoped.CommercialPricingPercent;
  if (!canCost) delete scoped.TotalCost;
  if (!canSale) {
    scoped.TotalAmount = 0;
    scoped.DiscountAmount = null;
    scoped.GrandTotal = 0;
  }
  delete scoped.TotalRows;
  return scoped;
}

async function getAll(req, res) {
  try {
    const filters = {
      search: req.query.search,
      partyId: req.query.partyId,
      employeeId: req.query.employeeId,
      startDate: req.query.startDate,
      endDate: req.query.endDate,
      status: req.query.status,
      converted: req.query.converted,
      pendingOnly: req.query.pendingOnly,
      expired: req.query.expired,
      page: req.query.page,
      limit: req.query.limit,
      sortBy: req.query.sortBy,
      sortDirection: req.query.sortDirection,
    };
    const [list, stats] = await Promise.all([
      quotationsQueries.getQuotations(filters, req.auth),
      quotationsQueries.getQuotationStats(filters, req.auth),
    ]);
    const canSale = policy.quotations.canViewSalePrices(req.auth);
    const scopedStats = { ...stats };
    if (!canSale) {
      scopedStats.TotalValue = 0;
      scopedStats.ConvertedValue = 0;
      scopedStats.AvgConvertedCustomerValue = 0;
    }
    return res.json({
      success: true,
      data: {
        rows: list.rows.map((row) => scopeListRow(row, req.auth)),
        pagination: {
          page: list.page,
          limit: list.limit,
          total: list.total,
          totalPages: Math.max(Math.ceil(list.total / list.limit), 1),
          hasMore: list.page * list.limit < list.total,
        },
        stats: scopedStats,
        capabilities: capabilities(req.auth),
      },
    });
  } catch (error) {
    console.error('quotations.getAll:', error);
    return errorResponse(res, 'فشل تحميل عروض الأسعار', 500, error.message);
  }
}

async function getById(req, res) {
  try {
    const quotation = await quotationsQueries.getQuotationById(parseInt(req.params.id, 10));
    if (!quotation) return notFoundResponse(res, 'عرض السعر غير موجود');
    if (await isProtectedQuotation(quotation, req.auth)) {
      return errorResponse(res, 'عرض السعر محمي حسب نطاق صلاحيات الحسابات', 403);
    }
    return res.json({ success: true, data: scopeQuotation(quotation, req.auth) });
  } catch (error) {
    console.error('quotations.getById:', error);
    return errorResponse(res, 'فشل تحميل عرض السعر', 500, error.message);
  }
}

async function getLookups(req, res) {
  try {
    const data = await quotationsQueries.getQuotationLookups(
      req.query.partyId ? parseInt(req.query.partyId, 10) : null,
      req.query.search || '',
    );
    return res.json({
      success: true,
      data: { ...data, capabilities: capabilities(req.auth) },
    });
  } catch (error) {
    console.error('quotations.getLookups:', error);
    return errorResponse(res, 'فشل تحميل البيانات الأساسية', 500, error.message);
  }
}

async function getProducts(req, res) {
  try {
    const partyId = parseInt(req.query.partyId, 10);
    if (!partyId) return errorResponse(res, 'العميل مطلوب', 400);
    const rows = await quotationsQueries.getAvailableProducts(
      partyId,
      req.query.warehouseId ? parseInt(req.query.warehouseId, 10) : null,
      req.query.search || '',
      ['custom', 'stock', 'all'].includes(String(req.query.source || ''))
        ? String(req.query.source)
        : 'all',
    );
    const canSale = policy.quotations.canViewSalePrices(req.auth);
    const canCost = policy.quotations.canViewCost(req.auth);
    const scoped = rows.map((raw) => {
      const row = { ...raw };
      if (!canSale) {
        delete row.SuggestedSalePriceCClass;
        delete row.SuggestedSalePrice;
        delete row.SuggestedSalePriceElite;
      }
      if (!canCost) {
        delete row.PurchasePriceCClass;
        delete row.PurchasePrice;
        delete row.PurchasePriceElite;
      }
      return stripProductSalePrices(row, req.auth);
    });
    return res.json({ success: true, data: scoped });
  } catch (error) {
    console.error('quotations.getProducts:', error);
    return errorResponse(res, 'فشل تحميل المنتجات المتاحة', 500, error.message);
  }
}

async function getAlternatives(req, res) {
  try {
    const rows = await quotationsQueries.getProductAlternatives(parseInt(req.params.productId, 10));
    const canSale = policy.quotations.canViewSalePrices(req.auth);
    const canCost = policy.quotations.canViewCost(req.auth);
    const scoped = rows.map((raw) => {
      const row = { ...raw };
      if (!canSale) {
        delete row.SuggestedSalePriceCClass;
        delete row.SuggestedSalePricePremium;
        delete row.SuggestedSalePriceElite;
      }
      if (!canCost) {
        delete row.PurchasePriceCClass;
        delete row.PurchasePricePremium;
        delete row.PurchasePriceElite;
      }
      return stripProductSalePrices(row, req.auth);
    });
    return res.json({ success: true, data: scoped });
  } catch (error) {
    console.error('quotations.getAlternatives:', error);
    return errorResponse(res, 'فشل تحميل بدائل المنتج', 500, error.message);
  }
}

async function create(req, res) {
  try {
    const result = await quotationsQueries.saveQuotation(null, req.body || {}, req.auth);
    await notifyManagement(result.quotationId, req.auth.username, 'تم إنشاء عرض سعر جديد');
    return res.status(201).json({
      success: true,
      data: result,
      message: 'تم إنشاء عرض السعر بنجاح',
    });
  } catch (error) {
    console.error('quotations.create:', error);
    if (error.code) {
      return res.status(error.statusCode || 400).json({
        success: false,
        message: error.message,
        code: error.code,
        allowedDiscount: error.allowedDiscount ?? null,
        basePrice: error.basePrice ?? null,
      });
    }
    return errorResponse(res, error.message || 'فشل إنشاء عرض السعر', error.statusCode || 500, error.message);
  }
}

async function update(req, res) {
  try {
    const id = parseInt(req.params.id, 10);
    await assertQuotationAccess(id, req.auth);
    const result = await quotationsQueries.saveQuotation(id, req.body || {}, req.auth);
    let message = 'تم تحديث عرض السعر بنجاح';
    // ⭐ (دفعة 2 — 2-3) إبطال قبول بتعديل مالي: تنبيه المنشئ إن عدّل غيره
    // (QuotationService.cs UpdateQuotationAsync — نصوص بلازور حرفيًا)
    if (result.acceptanceVoided) {
      message = 'تم تحديث عرض السعر بنجاح. تنبيه: كان العرض «مقبولًا» والتعديل مالي، فأُعيد إلى «مسودة» وأُلغي قبول العميل السابق — أعد إرساله وانتظر قبولًا جديدًا قبل التحويل لفاتورة.';
      const creator = result.createdBy;
      if (creator && String(creator).toLowerCase() !== String(req.auth.username).toLowerCase()) {
        const year = result.quotationDate ? new Date(result.quotationDate).getFullYear() : new Date().getFullYear();
        const reference = result.referenceNumber || `QT-${year}-${String(id).padStart(5, '0')}`;
        try {
          await notificationsQueries.createNotification({
            title: '↩️ أُلغي قبول عرض سعر — تعديل مالي',
            message: `تم تعديل بنود/أسعار/خصم عرض السعر ${reference} وهو بحالة «مقبول» بواسطة ${req.auth.username}، فأُعيد تلقائيًا إلى «مسودة» وأُلغي قبول العميل السابق. يلزم إعادة الإرسال وقبول العميل من جديد قبل التحويل لفاتورة.`,
            recipientUser: creator,
            createdBy: req.auth.username,
            formName: 'quotations',
            relatedTable: 'Quotations',
            relatedId: id,
          });
        } catch (notifyError) {
          console.error('quotation void-accept notify:', notifyError.message);
        }
      }
    }
    return res.json({ success: true, data: result, message });
  } catch (error) {
    console.error('quotations.update:', error);
    if (error.code) {
      return res.status(error.statusCode || 400).json({
        success: false,
        message: error.message,
        code: error.code,
        allowedDiscount: error.allowedDiscount ?? null,
        basePrice: error.basePrice ?? null,
      });
    }
    return errorResponse(res, error.message || 'فشل تحديث عرض السعر', error.statusCode || 500, error.message);
  }
}

async function changeStatus(req, res) {
  try {
    const id = parseInt(req.params.id, 10);
    const quotation = await assertQuotationAccess(id, req.auth);
    const target = String(req.body.status || '');
    // ⭐ قاعدة تسجيل رد العميل — QuotationService.cs CanRecordCustomerResponse
    // (:1311): الانتقال إلى Accepted/Rejected لمنشئ العرض أو Admin أو مدير
    // الحسابات أو المدير العام فقط؛ بقية الانتقالات بصلاحية التعديل العامة،
    // ومشاهدو التكلفة المقيّدون لا يغيّرون الحالة أبدًا (ChangeStatusAsync).
    if (policy.quotations.isCostOnlyViewer(req.auth)) {
      return errorResponse(res, 'ليس لديك صلاحية تغيير حالة عرض السعر.', 403);
    }
    if (target === 'Accepted' || target === 'Rejected') {
      const isCreator = Boolean(quotation.CreatedBy)
        && String(quotation.CreatedBy).toLowerCase() === String(req.auth.username).toLowerCase();
      const allowed = isCreator
        || policy.roles.admin(req.auth)
        || policy.roles.accountManager(req.auth)
        || policy.roles.generalManager(req.auth);
      if (!allowed) {
        return errorResponse(res, 'تسجيل موافقة/رفض العميل من صلاحية منشئ العرض أو الأدمن أو مدير الحسابات أو المدير العام فقط.', 403);
      }
    } else if (!policy.quotations.canEdit(req.auth)) {
      return errorResponse(res, 'غير مصرح لك بتغيير حالة عرض السعر', 403);
    }
    const result = await quotationsQueries.changeQuotationStatus(
      id,
      String(req.body.status || ''),
      req.auth.username,
      { reason: req.body.reason || null },
    );
    return res.json({ success: true, data: result, message: 'تم تحديث حالة عرض السعر' });
  } catch (error) {
    console.error('quotations.changeStatus:', error);
    return errorResponse(res, error.message || 'فشل تغيير الحالة', error.statusCode || 500, error.message);
  }
}

async function remove(req, res) {
  try {
    const id = parseInt(req.params.id, 10);
    await assertQuotationAccess(id, req.auth);
    await quotationsQueries.deleteQuotation(id, req.auth.username);
    return res.json({ success: true, message: 'تم حذف عرض السعر بنجاح' });
  } catch (error) {
    console.error('quotations.remove:', error);
    return errorResponse(res, error.message || 'فشل حذف عرض السعر', error.statusCode || 500, error.message);
  }
}

async function saveCosts(req, res) {
  try {
    const id = parseInt(req.params.id, 10);
    await assertQuotationAccess(id, req.auth);
    const changed = await quotationsQueries.updateQuotationItemCosts(
      id,
      req.body.updates,
      req.auth.username,
    );
    return res.json({
      success: true,
      data: { changedProducts: changed },
      message: changed.length ? `تم تحديث تكلفة ${changed.length} صنف` : 'التكاليف مطابقة للحالية',
    });
  } catch (error) {
    console.error('quotations.saveCosts:', error);
    return errorResponse(res, error.message || 'فشل تحديث التكاليف', error.statusCode || 500, error.message);
  }
}

async function applyCommercialPricing(req, res) {
  try {
    const id = parseInt(req.params.id, 10);
    const quotation = await assertQuotationAccess(id, req.auth);
    const result = await quotationsQueries.applyCommercialPricing(
      id,
      req.body?.percent,
      req.auth,
    );
    let message = `تم تطبيق التسعير التجاري بنسبة ${result.percent}%`;
    // فرق تقريب الإجمالي لأقرب 100 يُبيَّن صراحة، والخصم
    // المتفق عليه ثابت لم يتغير (بند بيومى 4).
    const roundingNotes = [];
    if (result.totalRoundingDifference) {
      roundingNotes.push(
        `فرق تقريب إجمالي البنود ${result.totalRoundingDifference > 0 ? '+' : ''}${result.totalRoundingDifference} ج`);
    }
    if (result.roundingDifference) {
      roundingNotes.push(
        `فرق تقريب الإجمالي النهائي ${result.roundingDifference > 0 ? '+' : ''}${result.roundingDifference} ج`);
    }
    if (roundingNotes.length) {
      message += `. ${roundingNotes.join('، ')} — والخصم المتفق عليه ثابت ${result.discountAmount} ج لم يتغير.`;
    }
    if (result.acceptanceVoided) {
      message += '. تنبيه: كان العرض «مقبولًا» فأُعيد إلى «مسودة» وأُلغي قبول العميل السابق — أعد إرساله وانتظر قبولًا جديدًا قبل التحويل لفاتورة.';
      const creator = quotation.CreatedBy;
      if (creator && String(creator).toLowerCase() !== String(req.auth.username).toLowerCase()) {
        try {
          await notificationsQueries.createNotification({
            title: '↩️ أُلغي قبول عرض سعر — تسعير تجاري',
            message: `تم تطبيق تسعير تجاري على عرض السعر ${quotation.ReferenceNumber || `#${id}`} وهو بحالة «مقبول» بواسطة ${req.auth.username}، فأُعيد تلقائيًا إلى «مسودة» وأُلغي قبول العميل السابق. يلزم إعادة الإرسال وقبول العميل من جديد قبل التحويل لفاتورة.`,
            recipientUser: creator,
            createdBy: req.auth.username,
            formName: 'quotations',
            relatedTable: 'Quotations',
            relatedId: id,
          });
        } catch (notifyError) {
          console.error('commercial pricing void-accept notify:', notifyError.message);
        }
      }
    }
    return res.json({ success: true, data: result, message });
  } catch (error) {
    console.error('quotations.applyCommercialPricing:', error);
    return errorResponse(res, error.message || 'فشل تطبيق التسعير التجاري', error.statusCode || 500, error.message);
  }
}

async function requestPricing(req, res) {
  try {
    const quotation = await assertQuotationAccess(
      parseInt(req.params.id, 10),
      req.auth,
    );
    if (quotation.InvoiceID != null) return errorResponse(res, 'لا يمكن طلب تسعير لعرض تم تحويله', 400);
    const reference = quotation.ReferenceNumber || `#${quotation.QuotationID}`;
    const note = String(req.body.note || '').trim();
    const message = note
      ? `طلب تحديث تكاليف عرض السعر ${reference}: ${note}`
      : `طلب تحديث تكاليف عرض السعر ${reference}. برجاء فتح العرض وتحديث تكلفة الأصناف.`;
    for (const role of ['ProductionManager', 'factory']) {
      await notificationsQueries.createNotificationSmart({
        title: 'طلب تسعير عرض سعر',
        message,
        createdBy: req.auth.username,
        formName: 'quotations',
        relatedTable: 'Quotations',
        relatedId: quotation.QuotationID,
      }, role);
    }
    return res.json({ success: true, message: 'تم إرسال طلب التسعير للمصنع' });
  } catch (error) {
    console.error('quotations.requestPricing:', error);
    return errorResponse(res, 'فشل إرسال طلب التسعير', 500, error.message);
  }
}

// طلب خصم فوق صلاحية الطالب: نسبة أو قيمة + سبب إلزامي، يُرسل
// لمدير المبيعات ومدير الحسابات والأدمن. الأدمن ومدير الحسابات
// ومدير المبيعات لا يطلبون (بوابة المسار)، وداخل صلاحية الطالب
// لا يُرسل أصلًا — يطبقه بنفسه عند الحفظ.
function validateDiscountRequest(body, authority) {
  const reason = String(body?.reason || '').trim();
  if (!reason) {
    throw Object.assign(new Error('سبب طلب الخصم إلزامي'), { statusCode: 400 });
  }
  const totalAmount = Number(authority?.totalAmount || 0);
  const percent = body?.discountPercent != null && body.discountPercent !== ''
    ? Number(body.discountPercent)
    : null;
  let amount = body?.discountAmount != null && body.discountAmount !== ''
    ? Number(body.discountAmount)
    : null;
  if (percent != null) {
    if (!Number.isFinite(percent) || percent <= 0 || percent > 100) {
      throw Object.assign(new Error('نسبة الخصم المطلوبة يجب أن تكون أكبر من صفر وحتى ١٠٠٪'), { statusCode: 400 });
    }
    amount = Math.round(totalAmount * percent) / 100;
  }
  if (amount == null || !Number.isFinite(amount) || amount <= 0) {
    throw Object.assign(new Error('حدّد الخصم المطلوب نسبةً أو قيمةً أكبر من صفر'), { statusCode: 400 });
  }
  if (amount > totalAmount) {
    throw Object.assign(new Error('الخصم المطلوب أكبر من إجمالي العرض'), { statusCode: 400 });
  }
  const allowed = Number(authority?.allowedDiscount || 0);
  if (amount <= allowed + 0.001) {
    throw Object.assign(new Error(
      `الخصم المطلوب (${amount} ج) داخل حد صلاحيتك (${allowed} ج) — طبّقه مباشرة عند حفظ العرض دون طلب`,
    ), { statusCode: 400, code: 'DISCOUNT_WITHIN_AUTHORITY', allowedDiscount: allowed });
  }
  return {
    reason,
    percent,
    amount: Math.round(amount * 100) / 100,
    allowedDiscount: allowed,
  };
}

async function requestDiscount(req, res) {
  try {
    const id = parseInt(req.params.id, 10);
    const quotation = await assertQuotationAccess(id, req.auth);
    if (quotation.InvoiceID != null) {
      return errorResponse(res, 'لا يمكن طلب خصم لعرض تم تحويله لفاتورة', 400);
    }
    const authority = await quotationsQueries.getDiscountAuthorityForQuotation(id, req.auth);
    const validated = validateDiscountRequest(req.body || {}, authority);
    const requestedText = validated.percent != null
      ? `${validated.percent}% (${validated.amount} ج)`
      : `${validated.amount} ج`;
    const message = [
      `طلب خصم بواسطة ${req.auth.username}`,
      `عرض السعر: ${quotation.ReferenceNumber || `#${id}`}`,
      `العميل: ${quotation.PartyName || 'غير محدد'}`,
      `الإجمالي قبل الخصم: ${authority.totalAmount} ج`,
      `الخصم المطلوب: ${requestedText}`,
      `حد صلاحية الطالب: ${validated.allowedDiscount} ج`,
      `السبب: ${validated.reason}`,
    ].join('\n');
    for (const role of ['SalesManager', 'AccountManager', 'Admin']) {
      await notificationsQueries.createNotificationSmart({
        title: 'طلب خصم على عرض سعر',
        message,
        createdBy: req.auth.username,
        formName: 'quotations',
        relatedTable: 'Quotations',
        relatedId: id,
      }, role);
    }
    return res.json({
      success: true,
      data: validated,
      message: 'تم إرسال طلب الخصم لمدير المبيعات ومدير الحسابات والأدمن',
    });
  } catch (error) {
    console.error('quotations.requestDiscount:', error);
    if (error.code) {
      return res.status(error.statusCode || 400).json({
        success: false,
        message: error.message,
        code: error.code,
        allowedDiscount: error.allowedDiscount ?? null,
      });
    }
    return errorResponse(res, error.message || 'فشل إرسال طلب الخصم', error.statusCode || 500, error.message);
  }
}

async function convertToInvoice(req, res) {
  try {
    const id = parseInt(req.params.id, 10);
    const quotation = await assertQuotationAccess(id, req.auth);
    const result = await quotationsQueries.convertQuotationToInvoice(
      id,
      req.body || {},
      req.auth,
    );
    // SAL-03: التحويل في بلازور يمر بإنشاء فاتورة فتنطلق إشعارات
    // الإنشاء نفسها (InvoiceService.cs:1129-1131) — لا إشعار تحويل
    // منفصل. تُرسل بعد نجاح التحويل وتثبيته فقط.
    await invoiceNotifications.notifyInvoiceCreated({
      createNotificationSmart: notificationsQueries.createNotificationSmart,
      transactionType: 'Sale',
      transactionId: result.invoiceId,
      referenceNumber: result.invoiceReference,
      partyName: quotation.PartyName || null,
      grandTotal: result.grandTotal,
      actor: req.auth.username,
      dueDate: result.dueDate,
      hasCustomerItems: result.hasCustomerItems,
    });
    return res.json({
      success: true,
      data: result,
      message: `تم التحويل إلى الفاتورة ${result.invoiceReference} بنجاح`,
    });
  } catch (error) {
    console.error('quotations.convertToInvoice:', error);
    return errorResponse(res, error.message || 'فشل تحويل عرض السعر', error.statusCode || 500, error.message);
  }
}

async function getPublic(req, res) {
  try {
    const quotation = await quotationsQueries.getPublicQuotation(parseInt(req.params.id, 10));
    if (!quotation) return notFoundResponse(res, 'عرض السعر غير موجود');
    return res.json({ success: true, data: quotation });
  } catch (error) {
    console.error('quotations.getPublic:', error);
    return errorResponse(res, 'فشل تحميل عرض السعر', 500, error.message);
  }
}

async function publicRespond(req, res) {
  try {
    const quotationId = parseInt(req.params.id, 10);
    const quotation = await quotationsQueries.getPublicQuotation(quotationId);
    if (!quotation) return notFoundResponse(res, 'عرض السعر غير موجود');

    // ⭐ QTN-01 — مرآة مسار الرد العام في بلازور (Program.cs:772-830):
    // الرد «Accepted/Rejected» فقط، لعرض حالته «Sent» فقط، واسم المستجيب
    // من سجل العميل المرتبط بالعرض — لا يُقبل أي اسم من جسم الطلب.
    // صيغة بلازور للجسم هي { response, reason }؛ تُقبل أيضًا صيغتا
    // { status } و{ accepted } القديمتان من عملاء الـ API الحاليين.
    const body = req.body || {};
    const rawResponse = body.response ?? body.status
      ?? (body.accepted === true ? 'Accepted' : body.accepted === false ? 'Rejected' : null);
    if (rawResponse == null || rawResponse === '') {
      return errorResponse(res, 'الرد مطلوب', 400);
    }
    if (rawResponse !== 'Accepted' && rawResponse !== 'Rejected') {
      return errorResponse(res, 'الرد يجب أن يكون Accepted أو Rejected', 400);
    }
    if (quotation.InvoiceID != null) {
      return errorResponse(res, 'هذا العرض تم تحويله لفاتورة بالفعل', 400);
    }
    if (quotation.Status === 'Accepted' || quotation.Status === 'Rejected') {
      return errorResponse(res, `تم تسجيل ردك مسبقاً (${quotation.Status === 'Accepted' ? 'موافقة' : 'رفض'})`, 400);
    }
    if (quotation.Status !== 'Sent') {
      return errorResponse(res, 'هذا العرض غير متاح للرد حالياً.', 400);
    }
    if (quotation.ValidUntil && new Date(quotation.ValidUntil).getTime() < new Date().setHours(0, 0, 0, 0)) {
      return errorResponse(res, 'انتهت صلاحية هذا العرض.', 400);
    }
    const status = rawResponse;
    const actor = `${quotation.PartyName || 'العميل'} (Public Link)`;
    const reason = status === 'Rejected' && body.reason != null && String(body.reason).trim()
      ? String(body.reason).trim()
      : null;
    const result = await quotationsQueries.changeQuotationStatus(
      quotationId,
      status,
      actor,
      { isPublic: true, reason },
    );
    return res.json({
      success: true,
      data: result,
      message: status === 'Accepted' ? 'تم تسجيل الموافقة' : 'تم تسجيل الرد',
    });
  } catch (error) {
    console.error('quotations.publicRespond:', error);
    return errorResponse(res, error.message || 'فشل تسجيل الرد', error.statusCode || 500, error.message);
  }
}

async function notifyManagement(quotationId, actor, action) {
  try {
    const quotation = await quotationsQueries.getQuotationById(quotationId);
    if (!quotation) return;
    const message = `${action} - ${quotation.ReferenceNumber || `#${quotationId}`} للعميل ${quotation.PartyName || ''} بواسطة ${actor}`;
    for (const role of ['Admin', 'SalesManager', 'AccountManager']) {
      await notificationsQueries.createNotificationSmart({
        title: 'إشعار عرض سعر',
        message,
        createdBy: actor,
        formName: 'quotations',
        relatedTable: 'Quotations',
        relatedId: quotationId,
      }, role);
    }
  } catch (error) {
    console.error('quotation notification:', error.message);
  }
}

// توليد رابط مشاركة عام جديد — مرآة POST /api/quotations/{id}/share-link
// في بلازور (Endpoints/QuotationEndpoints.cs:56-84): صلاحية الأيام 1..90
// والافتراضي 30، والرابط {PUBLIC_WEB_BASE_URL}/q/{token}.
async function createShareLink(req, res) {
  try {
    const id = parseInt(req.params.id, 10);
    const quotation = await assertQuotationAccess(id, req.auth);
    if (quotation.InvoiceID != null) {
      return errorResponse(res, 'العرض تم تحويله لفاتورة — لا رابط مشاركة له', 400);
    }
    const daysRaw = req.body?.days ?? req.query.days;
    const generated = generateShareToken('quotation', quotation.QuotationID, daysRaw != null ? Number(daysRaw) : 30);
    if (!generated) {
      return errorResponse(res, 'روابط المشاركة غير مهيأة على الخادم', 500);
    }
    const base = process.env.PUBLIC_WEB_BASE_URL
      ? String(process.env.PUBLIC_WEB_BASE_URL).replace(/\/$/, '')
      : `${req.protocol}://${req.get('host')}`;
    return res.json({
      success: true,
      data: {
        token: generated.token,
        publicUrl: `${base}/q/${generated.token}`,
        expiresInDays: generated.expiresInDays,
        expiresAt: new Date(generated.expiresAt * 1000).toISOString(),
      },
      message: 'تم إنشاء رابط المشاركة',
    });
  } catch (error) {
    console.error('quotations.createShareLink:', error);
    return errorResponse(res, error.message || 'فشل إنشاء رابط المشاركة', error.statusCode || 500, error.message);
  }
}

module.exports = {
  createShareLink,
  getAll,
  getById,
  getLookups,
  getProducts,
  getAlternatives,
  create,
  update,
  changeStatus,
  remove,
  saveCosts,
  applyCommercialPricing,
  requestPricing,
  requestDiscount,
  convertToInvoice,
  getPublic,
  publicRespond,
  // دوال نقية تُصدَّر للاختبارات فقط
  _test: { stripProductSalePrices, scopeQuotation, validateDiscountRequest },
};;
