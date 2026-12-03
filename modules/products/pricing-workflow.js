// ===================================
// سير عمل التسعير — مرآة نصوص وتسميات بلازور في ProductForm.razor:
//   StatusIds (3716) · GetStatusText (4878) · ActionHint (4903)
//   FormatPriceType (4974) · GetAuditActionText (4993)
//   GetAuditSummary (5115) · VisiblePriceHistory (4371)
// ===================================

// حالات التسعير الثماني بأرقامها وأسمائها ونصوصها العربية
const STATUSES = {
  1: { name: 'Draft', label: 'مسودة' },
  2: { name: 'WaitingForPricing', label: 'بانتظار التسعير' },
  3: { name: 'Priced', label: 'تم التسعير' },
  4: { name: 'PriceChangeRequested', label: 'طلب تعديل السعر' },
  5: { name: 'PriceApproved', label: 'السعر معتمد' },
  6: { name: 'PriceRejected', label: 'لا يمكن التسعير' },
  7: { name: 'SalePriceChangeRequested', label: 'طلب تعديل سعر البيع' },
  8: { name: 'CostChangeRequested', label: 'طلب تعديل التكلفة' },
};

function statusLabel(statusId) {
  return STATUSES[statusId]?.label ?? 'غير محدد';
}

function statusName(statusId) {
  return STATUSES[statusId]?.name ?? null;
}

// تلميح الإجراء (ActionHint) — يظهر في حوار تأكيد الانتقال
const STATUS_HINTS = {
  1: 'المنتج ما زال مسودة ولم يُرسل للتسعير.',
  2: 'بانتظار تكلفة المصنع ومدته.',
  3: 'التسعير مكتمل ويمكن استخدام المنتج.',
  4: 'طُلب تعديل السعر قبل الاعتماد.',
  5: 'السعر معتمد.',
  6: 'المصنع امتنع عن التسعير. السبب على الجوب أوردر، والسعر السابق لا يسري.',
  7: 'طُلب تعديل سعر البيع بعد التسعير.',
  8: 'طُلب تعديل التكلفة.',
};

function statusHint(statusId) {
  return STATUS_HINTS[statusId] ?? '';
}

// أنواع PriceHistory المخفية من سجل تغييرات التسعير (أوراق التكلفة
// وبنود مكوناتها تُقرأ من وحدة الورقة لا من السجل)
const HIDDEN_HISTORY_TYPES = ['CostSheet', 'CostPart'];

// تسميات أنواع الأسعار — FormatPriceType في بلازور + الأنواع التي
// يكتبها الـ API نفسه (pricing._logPriceHistory) وأنواع اعتماد
// البدائل بصيغتيها (Alt_* في تسميات بلازور وAlternative_* في الكتابة)
const PRICE_TYPE_LABELS = {
  CClass_Cost: 'تكلفة ستاندرد',
  CClass_Sale: 'بيع ستاندرد',
  Premium_Cost: 'تكلفة بريميوم',
  Premium_Sale: 'بيع بريميوم',
  Elite_Cost: 'تكلفة إيليت',
  Elite_Sale: 'بيع إيليت',
  RequestChange: 'طلب تعديل',
  Alt_CClass_Cost: 'تكلفة بديل ستاندرد',
  Alt_CClass_Sale: 'بيع بديل ستاندرد',
  Alt_Premium_Cost: 'تكلفة بديل بريميوم',
  Alt_Premium_Sale: 'بيع بديل بريميوم',
  Alt_Elite_Cost: 'تكلفة بديل إيليت',
  Alt_Elite_Sale: 'بيع بديل إيليت',
  Alternative_CClass_Cost: 'تكلفة بديل ستاندرد',
  Alternative_CClass_Sale: 'بيع بديل ستاندرد',
  Alternative_Premium_Cost: 'تكلفة بديل بريميوم',
  Alternative_Premium_Sale: 'بيع بديل بريميوم',
  Alternative_Elite_Cost: 'تكلفة بديل إيليت',
  Alternative_Elite_Sale: 'بيع بديل إيليت',
  Alternative_Manufacturing_Period: 'مدة تصنيع بديل',
  PurchasePrice: 'تكلفة بريميوم',
  SalePrice: 'بيع بريميوم',
  PurchasePriceCClass: 'تكلفة ستاندرد',
  SalePriceCClass: 'بيع ستاندرد',
  SuggestedSalePriceCClass: 'بيع ستاندرد',
  PurchasePriceElite: 'تكلفة إيليت',
  SalePriceElite: 'بيع إيليت',
  SuggestedSalePriceElite: 'بيع إيليت',
  SuggestedSalePrice: 'بيع بريميوم',
  Manufacturing_Period: 'مدة التصنيع',
};

function priceTypeLabel(priceType) {
  if (!priceType) return 'غير محدد';
  if (PRICE_TYPE_LABELS[priceType]) return PRICE_TYPE_LABELS[priceType];
  // صفوف انتقالات الحالة يكتبها بلازور بصيغة "Status: من -> إلى"
  if (priceType.startsWith('Status:')) return 'تغيير حالة التسعير';
  return priceType;
}

// نص إجراء التدقيق — GetAuditActionText: الأنواع الإنجليزية تُترجم
// والإجراءات العربية المكتوبة من سير العمل تمر كما هي
function auditActionLabel(actionType) {
  if (!actionType) return 'إجراء';
  switch (String(actionType).toUpperCase()) {
    case 'INSERT':
      return 'إنشاء المنتج';
    case 'UPDATE':
      return 'تعديل المنتج';
    case 'DELETE':
      return 'حذف المنتج';
    default:
      return actionType;
  }
}

// تسميات حقول المنتج في ملخص التدقيق (TranslateField في بلازور)
const FIELD_LABELS = {
  ProductName: 'اسم المنتج',
  ProductDescription: 'الوصف',
  ManufacturingDescription: 'وصف التصنيع',
  ProductGroupId: 'المجموعة',
  ProductGroupID: 'المجموعة',
  Customer: 'العميل',
  PurchasePrice: 'تكلفة بريميوم',
  PurchasePriceCClass: 'تكلفة ستاندرد',
  PurchasePriceElite: 'تكلفة إيليت',
  SuggestedSalePrice: 'بيع بريميوم',
  SuggestedSalePriceCClass: 'بيع ستاندرد',
  SuggestedSalePriceElite: 'بيع إيليت',
  PricingStatusId: 'حالة التسعير',
  PricingStatusID: 'حالة التسعير',
  PricingType: 'نوع التسعير',
  Period: 'مدة التصنيع',
  QTY: 'الكمية',
  IsWebsite: 'التواجد الإلكتروني',
};

function parseAuditJson(text) {
  if (!text || text === 'null') return null;
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (_) {
    return null;
  }
}

function auditFieldLabel(key) {
  return FIELD_LABELS[key] ?? key;
}

// ملخص التغيير السريع — مرآة GetAuditSummary: «تغيير في: أول ٣ حقول
// +N أخرى» عند وجود قديم وجديد، و«إدخال: ...» عند الإنشاء فقط
function auditSummary(oldData, newData) {
  const oldObj = parseAuditJson(oldData);
  const newObj = parseAuditJson(newData);
  const skip = new Set(['ProductImages', 'ProductComponents', 'ProductFactoryAlternatives']);
  if (oldObj && newObj) {
    const keys = new Set([...Object.keys(oldObj), ...Object.keys(newObj)]);
    const changed = [...keys].filter(
      (key) =>
        !skip.has(key) &&
        JSON.stringify(oldObj[key] ?? null) !== JSON.stringify(newObj[key] ?? null)
    );
    if (changed.length === 0) return '';
    const top = changed.slice(0, 3).map(auditFieldLabel);
    const more = changed.length > 3 ? ` +${changed.length - 3} أخرى` : '';
    return `تغيير في: ${top.join('، ')}${more}`;
  }
  if (newObj) {
    const fields = Object.keys(newObj).filter((key) => !skip.has(key));
    if (fields.length === 0) return '';
    const top = fields.slice(0, 3).map(auditFieldLabel);
    const more = fields.length > 3 ? ` +${fields.length - 3} أخرى` : '';
    return `إدخال: ${top.join('، ')}${more}`;
  }
  return '';
}

// ═══════════════════════════════════════════════════════════════
// تصنيف تنفيذ الانتقال — مرآة ProductForm.ChangeStatus حرفيًا:
// الانتقال ليس قلبًا عامًا للحالة؛ له مسارات خاصة بحسب (من، إلى):
//  • إلى 7: طلب تعديل سعر البيع (RequestSalePriceChangeAsync)
//  • إلى 8: طلب تعديل التكلفة (RequestCostChangeAsync)
//  • من 7 إلى 3: قرار (موافقة/رفض + ملاحظات) لا تنفيذ مباشر
//  • من 8 إلى 3: اعتماد التكلفة بقيم النموذج (ApproveCostChangeAsync)
//  • غير ذلك: تعيين الحالة مباشرة ثم الحفظ
// ═══════════════════════════════════════════════════════════════
function classifyTransition(fromStatusId, toStatusId) {
  const from = parseInt(fromStatusId, 10);
  const to = parseInt(toStatusId, 10);
  if (to === 7) return 'requestSalePriceChange';
  if (to === 8) return 'requestCostChange';
  if (from === 7 && to === 3) return 'salePriceDecision';
  if (from === 8 && to === 3) return 'approveCostChange';
  return 'directStatusChange';
}

// اسم إجراء التدقيق لكل مسار — نصوص بلازور حرفيًا من ChangeStatus
// (الافتراضي في النموذج هو "UPDATE" كما في توقيع LogAsync).
function auditActionForTransition(kind, { approved = true, isFirstCostEntry = false } = {}) {
  switch (kind) {
    case 'requestSalePriceChange':
      return 'طلب تعديل سعر البيع';
    case 'requestCostChange':
      return 'طلب تعديل التكلفة';
    case 'salePriceDecision':
      return approved ? 'موافقة على تعديل سعر البيع' : 'رفض تعديل سعر البيع';
    case 'approveCostChange':
      return isFirstCostEntry ? 'إدخال سعر التكلفة لأول مرة' : 'تعديل سعر التكلفة';
    default:
      return 'UPDATE';
  }
}

// ═══════════════════════════════════════════════════════════════
// انتقالات إجراءات العمل — مرآة ProductForm.razor:
//   العرض (:1258): FromStatusId == الحالة الحالية وAllowedRole
//   يساوي دور المستخدم (OrdinalIgnoreCase)
//   ActionTitle (:4895): اسم لاتيني في القاعدة → النص العربي،
//   واسم غير لاتيني → كما هو، وفراغ → العربي
//   وبوابة ProductService.EnsureProductWorkflow للمسارات الخاصة
// ═══════════════════════════════════════════════════════════════

function normalizeWorkflowRole(value) {
  return String(value || '').toLowerCase().replace(/[\s_-]+/g, '');
}

// مطابقة دور الانتقال لدور المستخدم — بلازور يقارن بلا حساسية لحالة
// الأحرف؛ وتطبيع الـ API المعتاد يزيل الفراغات والشرطات أيضًا
function roleMatchesTransition(allowedRole, userRole) {
  if (!allowedRole || !userRole) return false;
  return normalizeWorkflowRole(allowedRole) === normalizeWorkflowRole(userRole);
}

function hasLatin(value) {
  return typeof value === 'string' && /[A-Za-z]/.test(value);
}

// عنوان زر الإجراء — مرآة ActionTitle في بلازور
function actionTitle(statusId, statusNameValue) {
  const arabic = statusLabel(statusId);
  if (hasLatin(statusNameValue)) return arabic;
  if (typeof statusNameValue === 'string' && statusNameValue.trim() !== '') {
    return statusNameValue;
  }
  return arabic;
}

// تشكيل صف انتقال خام من القاعدة إلى عقد التطبيق
// (ProductExtrasService.PricingTransition في app-rebuild)
function shapeTransition(row) {
  const toStatusId = row.ToStatusID ?? row.toStatusId;
  const toStatusName = row.ToStatusName ?? row.toStatusName ?? statusName(toStatusId);
  return {
    transitionId: row.TransitionID ?? row.transitionId,
    fromStatusId: row.FromStatusID ?? row.fromStatusId,
    toStatusId,
    toStatusName: toStatusName ?? null,
    toStatusLabel: statusLabel(toStatusId),
    actionLabel: actionTitle(toStatusId, toStatusName),
    requiresApproval: Boolean(row.RequiresApproval ?? row.requiresApproval),
  };
}

// الانتقالات المعروضة للمستخدم — مرآة ترشيح بلازور في النموذج:
// من الحالة الحالية فقط، وللدور المطابق فقط
function filterTransitionsForRole(rows, currentStatusId, userRole) {
  const current = parseInt(currentStatusId, 10);
  return (rows || [])
    .filter((row) => parseInt(row.FromStatusID ?? row.fromStatusId, 10) === current)
    .filter((row) => roleMatchesTransition(row.AllowedRole ?? row.allowedRole, userRole))
    .map(shapeTransition);
}

// الحالة التي تشترطها خدمة بلازور قبل كل مسار خاص (نصوص أخطائها
// حرفيًا من ProductService)؛ الانتقال المباشر بلا شرط إضافي
const SERVICE_STATE_GUARDS = {
  requestSalePriceChange: { expected: 3, message: 'لا يمكن طلب تعديل في هذه الحالة' },
  requestCostChange: { expected: 3, message: 'لا يمكن طلب تعديل تكلفة في هذه الحالة' },
  salePriceDecision: { expected: 7, message: 'لا يوجد طلب تعديل معلق' },
  approveCostChange: { expected: 8, message: 'لا يوجد طلب تعديل تكلفة' },
};

// التحقق من تنفيذ انتقال ضد لقطة المنتج والانتقال — يرجع
// { ok: true, kind } أو { ok: false, code, message }:
//   TRANSITION_STATE — الانتقال ليس من الحالة الحالية (أو تغيّرت)
//   ROLE — الدور غير مسموح له بهذا الانتقال
//   SERVICE_GATE — مسار خدمة بلا بوابة EnsureProductWorkflow
//   SERVICE_STATE — شرط حالة الخدمة في بلازور غير متحقق
function validateTransitionExecution({ productStatusId, transition, userRole, canUseWorkflowServices }) {
  const from = parseInt(transition?.FromStatusID ?? transition?.fromStatusId, 10);
  const to = parseInt(transition?.ToStatusID ?? transition?.toStatusId, 10);
  const current = parseInt(productStatusId, 10);
  if (!Number.isInteger(from) || !Number.isInteger(to) || from !== current) {
    return {
      ok: false,
      code: 'TRANSITION_STATE',
      message: `هذا الإجراء غير متاح من الحالة الحالية (${statusLabel(current)})`,
    };
  }
  if (!roleMatchesTransition(transition?.AllowedRole ?? transition?.allowedRole, userRole)) {
    return { ok: false, code: 'ROLE', message: 'هذا الإجراء غير متاح لدورك' };
  }
  const kind = classifyTransition(from, to);
  if (kind !== 'directStatusChange' && !canUseWorkflowServices) {
    return {
      ok: false,
      code: 'SERVICE_GATE',
      message: 'غير مصرح لك بتنفيذ هذا الإجراء على المنتجات.',
    };
  }
  const guard = SERVICE_STATE_GUARDS[kind];
  if (guard && current !== guard.expected) {
    return { ok: false, code: 'SERVICE_STATE', message: guard.message };
  }
  return { ok: true, kind, fromStatusId: from, toStatusId: to };
}

// حقول البيع لكل نوع طلب — مسار اعتماد تعديل سعر البيع في بلازور
// يطبق الأنواع الثلاثة فقط (CClass/Premium/Elite) ويتجاهل غيرها
const SALE_FIELD_BY_PRICE_TYPE = {
  CClass: 'SuggestedSalePriceCClass',
  Premium: 'SuggestedSalePrice',
  Elite: 'SuggestedSalePriceElite',
};

// بناء خطة اعتماد طلبات تعديل البيع المعلّقة: تحديثات الحقول وصفوف
// التاريخ (السبب بنص بلازور) وطلبات تُعتمد؛ الأنواع الأخرى تبقى معلّقة
function buildSaleApprovalPlan(product, pendingRequests) {
  const fieldUpdates = {};
  const historyRows = [];
  const approvedRequestIds = [];
  for (const request of pendingRequests || []) {
    const field = SALE_FIELD_BY_PRICE_TYPE[request.PriceType];
    if (!field) continue;
    historyRows.push({
      priceType: request.PriceType,
      oldPrice: product[field] ?? 0,
      newPrice: request.RequestedPrice ?? 0,
      changeReason: 'موافقة مدير المبيعات على تعديل السعر',
    });
    fieldUpdates[field] = request.RequestedPrice;
    approvedRequestIds.push(request.RequestID ?? request.RequestId);
  }
  return { fieldUpdates, historyRows, approvedRequestIds };
}

const COST_TIERS = [
  { priceType: 'CClass', costField: 'PurchasePriceCClass', saleField: 'SuggestedSalePriceCClass', marginField: 'CClassMargin' },
  { priceType: 'Premium', costField: 'PurchasePrice', saleField: 'SuggestedSalePrice', marginField: 'PremiumMargin' },
  { priceType: 'Elite', costField: 'PurchasePriceElite', saleField: 'SuggestedSalePriceElite', marginField: 'EliteMargin' },
];

// بناء خطة اعتماد تعديل التكلفة — مرآة ApproveCostChangeAsync:
// القيم المعتمدة هي تكاليف المنتج الحالية (في الموبايل تُحفظ قبل
// التنفيذ من شاشة التعديل/ورقة التكلفة — مقابل قيم نموذج بلازور)،
// والبيع الجديد = التكلفة + التكلفة × النسبة ÷ 100 بلا تقريب،
// وصف التاريخ يحمل سعر البيع القديم والجديد وسبب بلازور.
function buildCostApprovalPlan(product, margins) {
  const fieldUpdates = {};
  const historyRows = [];
  for (const tier of COST_TIERS) {
    const cost = product?.[tier.costField];
    if (cost === null || cost === undefined) continue;
    const margin = Number(margins?.[tier.marginField]);
    if (!Number.isFinite(margin)) continue;
    const newSale = Number(cost) + (Number(cost) * margin) / 100;
    fieldUpdates[tier.saleField] = newSale;
    historyRows.push({
      priceType: tier.priceType,
      oldPrice: product[tier.saleField] ?? 0,
      newPrice: newSale,
      changeReason: 'تعديل تكلفة بواسطة المصنع',
    });
  }
  return { fieldUpdates, historyRows };
}

// إشعار مسار الانتقال — نصوص ProductService حرفيًا؛ الانتقال
// المباشر في بلازور بلا إشعار (null)
function transitionNotification(kind, product) {
  switch (kind) {
    case 'requestSalePriceChange':
      return {
        target: 'SalesManager',
        title: 'طلب تعديل سعر',
        message: 'يوجد طلب تعديل سعر يحتاج موافقة.',
      };
    case 'requestCostChange':
      return {
        target: 'factory',
        title: 'طلب تعديل تكلفة',
        message: 'يوجد طلب لتعديل تكلفة المنتج.',
      };
    case 'salePriceDecision':
      return {
        target: product?.CreatedBy ?? null,
        title: 'تمت الموافقة على تعديل السعر',
        message: 'تم اعتماد السعر الجديد للمنتج.',
      };
    case 'approveCostChange':
      return {
        target: product?.CreatedBy ?? null,
        title: 'تم تحديث التكلفة',
        message: 'تم تعديل التكلفة وتحديث سعر البيع.',
      };
    default:
      return null;
  }
}

module.exports = {
  STATUSES,
  statusLabel,
  statusName,
  statusHint,
  HIDDEN_HISTORY_TYPES,
  PRICE_TYPE_LABELS,
  priceTypeLabel,
  auditActionLabel,
  FIELD_LABELS,
  auditFieldLabel,
  auditSummary,
  parseAuditJson,
  classifyTransition,
  auditActionForTransition,
  normalizeWorkflowRole,
  roleMatchesTransition,
  actionTitle,
  shapeTransition,
  filterTransitionsForRole,
  SERVICE_STATE_GUARDS,
  validateTransitionExecution,
  SALE_FIELD_BY_PRICE_TYPE,
  buildSaleApprovalPlan,
  COST_TIERS,
  buildCostApprovalPlan,
  transitionNotification,
};
