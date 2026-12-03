// ===================================
// بدائل المصنع — مرآة منطق بلازور:
//   Models/ProductFactoryAlternative.cs + ProductFactoryAlternativeImage.cs
//   DTOS/ProductFactoryAlternativeDtos.cs (الحالات الثلاث)
//   Services/ProductService.cs: GetFactoryAlternativesAsync (913),
//   SaveFactoryAlternativeAsync (956), ApproveFactoryAlternativeAsync
//   (1092), RejectFactoryAlternativeAsync (1190),
//   DeleteFactoryAlternativeAsync (1224), CalculateSuggestedSale (1247)
// التخزين: dbo.ProductFactoryAlternatives + dbo.ProductFactoryAlternativeImages
// (جدولان قائمان في قاعدة بلازور — لا SQL جديدًا هنا؛ عند غيابهما في بيئة
// ما تتصرف الاستعلامات بتدرج آمن كما تفعل شاشة بلازور مع سكربتاتها).
// ===================================

const STATUSES = {
  Proposed: 'Proposed',
  Approved: 'Approved',
  Rejected: 'Rejected',
};

const STATUS_VALUES = Object.values(STATUSES);

const TIERS = ['CClass', 'Premium', 'Elite'];

// أعمدة تكلفة/بيع البديل لكل باقة (Premium تُكتب عند الاعتماد في
// PurchasePrice/SuggestedSalePrice للمنتج كما في بلازور)
const TIER_COST_FIELD = {
  CClass: 'purchasePriceCClass',
  Premium: 'purchasePricePremium',
  Elite: 'purchasePriceElite',
};
const TIER_SALE_FIELD = {
  CClass: 'suggestedSalePriceCClass',
  Premium: 'suggestedSalePricePremium',
  Elite: 'suggestedSalePriceElite',
};
const TIER_MARGIN_FIELD = {
  CClass: 'CClassMargin',
  Premium: 'PremiumMargin',
  Elite: 'EliteMargin',
};

const MAX_IMAGES = 6; // بلازور: حتى 6 صور للبديل
const MAX_IMAGE_SIZE = 5 * 1024 * 1024; // بلازور: 5MB للصورة

function normalizeRole(value) {
  return String(value || '').toLowerCase().replace(/[\s_-]+/g, '');
}

// بلازور ProductForm.razor:3961-3974 + ProductService.cs:52-58:
// الإدارة (إضافة/تعديل/حذف): factory | Account (+ Admin دائمًا)
// الاعتماد/الرفض: AccountManager | SalesManager (+ Admin دائمًا)
function canManageByRole(role) {
  const r = normalizeRole(role);
  return r === 'admin' || r === 'account' || r === 'accountant' || r === 'factory';
}

function canApproveByRole(role) {
  const r = normalizeRole(role);
  return r === 'admin' || r === 'accountmanager' || r === 'salesmanager';
}

// عرض البدائل في هذه الجولة لأدوار ShowCost بتعريف بلازور
// (Admin | AccountManager | Account | factory) — نفس مجموعة ورقة التكلفة
function canSeeByRole(role) {
  const r = normalizeRole(role);
  return (
    r === 'admin' ||
    r === 'accountmanager' ||
    r === 'account' ||
    r === 'accountant' ||
    r === 'factory'
  );
}

// مرآة NormalizePrice في بلازور: القيمة الموجبة فقط تبقى، غيرها null
function normalizePrice(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return n > 0 ? n : null;
}

// مرآة CalculateSuggestedSale: البيع = التكلفة × (1 + النسبة/100)
// مقربًا لأعلى لأقرب 100؛ وبلا بيع إن لم توجد تكلفة موجبة
function computeSuggestedSale(cost, marginPercent) {
  const c = normalizePrice(cost);
  if (c === null) return null;
  if (marginPercent === null || marginPercent === undefined || marginPercent === '') return null;
  const margin = Number(marginPercent);
  if (!Number.isFinite(margin)) return null;
  const raw = c * (1 + margin / 100);
  return Math.ceil(raw / 100) * 100;
}

// أسعار البيع المقترحة للباقات الثلاث من التكاليف ونسب الربح الفعالة
function buildSuggestedSales(costs, margins) {
  const sales = {};
  for (const tier of TIERS) {
    sales[tier] = computeSuggestedSale(
      costs?.[tier],
      margins?.[TIER_MARGIN_FIELD[tier]]
    );
  }
  return sales;
}

function clipText(value, max) {
  const text = String(value ?? '').trim();
  return text.length <= max ? text : text.slice(0, max);
}

function toPositiveInt(value) {
  const n = parseInt(value, 10);
  return Number.isInteger(n) && n > 0 ? n : null;
}

// تطبيع جسم بديل وارد من العميل إلى الشكل الداخلي الآمن
function sanitizeAlternative(body) {
  const src = body && typeof body === 'object' ? body : {};
  return {
    alternativeName: clipText(src.alternativeName ?? src.AlternativeName, 150),
    specificationSummary: clipText(
      src.specificationSummary ?? src.SpecificationSummary,
      1000
    ),
    manufacturingDescription: clipText(
      src.manufacturingDescription ?? src.ManufacturingDescription,
      2000
    ),
    period: toPositiveInt(src.period ?? src.Period),
    costs: {
      CClass: normalizePrice(
        src.purchasePriceCClass ?? src.PurchasePriceCClass
      ),
      Premium: normalizePrice(
        src.purchasePricePremium ?? src.PurchasePricePremium ?? src.purchasePrice
      ),
      Elite: normalizePrice(src.purchasePriceElite ?? src.PurchasePriceElite),
    },
  };
}

// تحقق بلازور عند الحفظ (ProductService.cs:963-984): الاسم مطلوب،
// المدة أكبر من صفر، وتكلفة واحدة على الأقل، ونسب ربح مفعّلة موجودة.
// يرجع رسالة الخطأ أو null.
function validateAlternative(data, margins) {
  if (!data || !data.alternativeName) return 'اسم البديل مطلوب';
  if (!data.period || data.period <= 0) return 'مدة التصنيع مطلوبة وتزيد عن صفر';
  const hasCost = TIERS.some((tier) => normalizePrice(data.costs?.[tier]) !== null);
  if (!hasCost) return 'أدخل تكلفة واحدة على الأقل للبديل';
  if (!margins) return 'لا توجد نسب ربح مفعّلة — فعّل النسب أولًا قبل حفظ البدائل';
  return null;
}

// هل يمكن تعديل هذا البديل؟ بلازور يمنع تعديل المعتمد، ويعيد
// المرفوض عند تعديله إلى «مقترح» تلقائيًا.
function statusAfterSave(currentStatus) {
  return currentStatus === STATUSES.Rejected ? STATUSES.Proposed : currentStatus;
}

function altStatus(alt) {
  return alt?.Status ?? alt?.status ?? null;
}

function altIsPrimary(alt) {
  return Boolean(alt?.IsPrimary ?? alt?.isPrimary);
}

function canModifyAlternative(alt) {
  return Boolean(alt) && altStatus(alt) !== STATUSES.Approved;
}

// بلازور يمنع حذف المعتمد أو الأساسي: «قم برفضه أولًا أو اعتمد بديلًا آخر»
function canDeleteAlternative(alt) {
  return Boolean(alt) && altStatus(alt) !== STATUSES.Approved && !altIsPrimary(alt);
}

// بناء سجل تاريخ الاعتماد (TrackAlternativeApprovalHistory): صفوف
// PriceHistory بأنواع Alternative_* للقيم المتغيرة فقط + صف المدة.
const APPROVAL_HISTORY_TYPES = [
  ['CClass', 'cost', 'Alternative_CClass_Cost'],
  ['Premium', 'cost', 'Alternative_Premium_Cost'],
  ['Elite', 'cost', 'Alternative_Elite_Cost'],
  ['CClass', 'sale', 'Alternative_CClass_Sale'],
  ['Premium', 'sale', 'Alternative_Premium_Sale'],
  ['Elite', 'sale', 'Alternative_Elite_Sale'],
];

function buildApprovalHistoryRows(oldProduct, newValues, alternativeName) {
  const rows = [];
  const reason = `اعتماد بديل مصنع: ${alternativeName}`;
  const oldMap = {
    CClass: { cost: oldProduct?.PurchasePriceCClass, sale: oldProduct?.SuggestedSalePriceCClass },
    Premium: { cost: oldProduct?.PurchasePrice, sale: oldProduct?.SuggestedSalePrice },
    Elite: { cost: oldProduct?.PurchasePriceElite, sale: oldProduct?.SuggestedSalePriceElite },
  };
  for (const [tier, kind, priceType] of APPROVAL_HISTORY_TYPES) {
    const oldValue = oldMap[tier][kind] ?? 0;
    const newValue = newValues[tier][kind] ?? 0;
    if (Number(oldValue) !== Number(newValue)) {
      rows.push({
        priceType,
        oldPrice: Number(oldValue) || 0,
        newPrice: Number(newValue) || 0,
        changeReason: reason,
      });
    }
  }
  const oldPeriod = oldProduct?.Period ?? 0;
  const newPeriod = newValues.period ?? 0;
  if (Number(oldPeriod) !== Number(newPeriod)) {
    rows.push({
      priceType: 'Alternative_Manufacturing_Period',
      oldPrice: Number(oldPeriod) || 0,
      newPrice: Number(newPeriod) || 0,
      changeReason: reason,
    });
  }
  return rows;
}

// مرآة BuildApprovedManufacturingNotes: وصف تصنيع المنتج بعد الاعتماد
// يُبنى من مواصفات البديل ووصفه، أو null إن خلا الاثنان
function buildApprovedManufacturingNotes(alt) {
  const parts = [];
  const spec = String(alt?.SpecificationSummary ?? '').trim();
  const mfg = String(alt?.ManufacturingDescription ?? '').trim();
  if (spec) parts.push(`المواصفة المعتمدة: ${spec}`);
  if (mfg) parts.push(`ملاحظات التصنيع: ${mfg}`);
  return parts.length === 0 ? null : parts.join('\n');
}

module.exports = {
  STATUSES,
  STATUS_VALUES,
  TIERS,
  TIER_COST_FIELD,
  TIER_SALE_FIELD,
  TIER_MARGIN_FIELD,
  MAX_IMAGES,
  MAX_IMAGE_SIZE,
  normalizeRole,
  canManageByRole,
  canApproveByRole,
  canSeeByRole,
  normalizePrice,
  computeSuggestedSale,
  buildSuggestedSales,
  sanitizeAlternative,
  validateAlternative,
  statusAfterSave,
  altStatus,
  altIsPrimary,
  canModifyAlternative,
  canDeleteAlternative,
  buildApprovalHistoryRows,
  buildApprovedManufacturingNotes,
};
