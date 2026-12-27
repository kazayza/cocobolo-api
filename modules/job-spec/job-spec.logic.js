// ===================================
// الجوب أوردر (JobSpec) + تسعير المصنع ثلاثي الباقات — منطق نقي
// مرآة Components/Pages/Sales/JobSpec.razor في بلازور (301b3e9):
//  - بطاقات المنتجات بلا أي أسعار لأي دور (لا تكلفة ولا بيع).
//  - التسعير Admin|AccountManager|factory فقط، والبيع يُحسب من
//    نسب الربح المفعّلة (PricingMargins) مقربًا لأعلى لأقرب 100.
//  - «التكلفة كما هي» صريحة ولا تُقبل بلا تكلفة محفوظة.
//  - المبيعات تعتمد البديل وتطلب التعديل؛ المصنع لا يرى سعر بيع،
//    والمبيعات لا ترى تكلفة (رؤية التكلفة Admin|AccountManager|
//    Account|factory في شاشة التسعير وحدها).
// ===================================

const { jobSpec: policy } = require('../../shared/authorization.policy');
const alternatives = require('../products/factory-alternatives');

const TIERS = ['CClass', 'Premium', 'Elite'];
const TIER_LABELS = { CClass: 'ستاندرد', Premium: 'بريميوم', Elite: 'إيليت' };
const TIER_COST_FIELD = {
  CClass: 'PurchasePriceCClass',
  Premium: 'PurchasePrice',
  Elite: 'PurchasePriceElite',
};
const TIER_SALE_FIELD = {
  CClass: 'SuggestedSalePriceCClass',
  Premium: 'SuggestedSalePrice',
  Elite: 'SuggestedSalePriceElite',
};
const TIER_MARGIN_FIELD = {
  CClass: 'CClassMargin',
  Premium: 'PremiumMargin',
  Elite: 'EliteMargin',
};
const TIER_HISTORY_PREFIX = {
  CClass: 'CClass',
  Premium: 'Premium',
  Elite: 'Elite',
};

// بيع الباقة من التكلفة ونسبة الربح — SaleFromMargin في بلازور:
// التكلفة × (1 + النسبة/100) مقربًا لأعلى لأقرب 100، وبلا بيع
// إن لم توجد تكلفة موجبة.
function saleFromMargin(cost, marginPercent) {
  return alternatives.computeSuggestedSale(cost, marginPercent);
}

function permissionsFor(auth) {
  return {
    canView: policy.canView(auth),
    canAsk: policy.canAsk(auth),
    canAnswer: policy.canAnswer(auth),
    canPrice: policy.canPrice(auth),
    canProposeAlternative: policy.canProposeAlternative(auth),
    canSeeCost: policy.canSeeCost(auth),
    canSeeInvoices: policy.canSeeInvoices(auth),
    canOpenExecution: policy.canOpenExecution(auth),
    // تكاليف الأوردر: أدمن/مدير حسابات/محاسب/مصنع فقط.
    canSeeOrderCosts: policy.canSeeCost(auth),
  };
}

// TranslateStatus في بلازور حرفيًا
function statusName(statusId, rawName) {
  const byId = {
    1: 'مسودة',
    2: 'انتظار التسعير',
    3: 'تم التسعير',
    4: 'طلب تعديل سعر',
    5: 'السعر معتمد',
    6: 'لا يمكن التسعير',
    7: 'طلب تعديل سعر البيع',
    8: 'طلب تعديل التكلفة',
  };
  if (byId[statusId]) return byId[statusId];
  const name = String(rawName ?? '').trim();
  if (!name) return 'غير محدد';
  const byName = {
    Priced: 'تم التسعير',
    Draft: 'مسودة',
    WaitingForPricing: 'انتظار التسعير',
    PriceApproved: 'السعر معتمد',
    PriceRejected: 'لا يمكن التسعير',
    PriceChangeRequested: 'طلب تعديل سعر',
    SalePriceChangeRequested: 'طلب تعديل سعر البيع',
    CostChangeRequested: 'طلب تعديل التكلفة',
  };
  return byName[name] || name;
}

function isPriced(statusId) {
  return statusId === 3 || statusId === 5;
}
function cannotPrice(statusId) {
  return statusId === 6;
}
function needsReply(statusId) {
  return [2, 4, 7, 8].includes(statusId);
}

// تطبيع بحث عربي (ContainsArabic في بلازور): توحيد الهمزات
// والتاء المربوطة والألف المقصورة والتشكيل قبل المطابقة.
function normalizeArabic(value) {
  return String(value ?? '')
    .replace(/[ً-ٰٟ]/g, '')
    .replace(/[إأآا]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function containsArabic(haystack, needle) {
  const term = normalizeArabic(needle);
  if (!term) return true;
  return normalizeArabic(haystack).includes(term);
}

// FormatInquiry/ParseInquiry في بلازور حرفيًا
function formatInquiry(target, side, text) {
  return `[على: ${target}][جهة: ${side}]\n${text}`;
}

function parseInquiry(raw) {
  let text = String(raw ?? '').trim();
  let target = 'المنتج كله';
  let side = 'المصنع';
  const targetPrefix = '[على: ';
  const sidePrefix = '[جهة: ';
  if (text.startsWith(targetPrefix)) {
    const end = text.indexOf(']');
    if (end > targetPrefix.length) {
      const parsed = text.slice(targetPrefix.length, end).trim();
      if (parsed) target = parsed;
      text = text.slice(end + 1).trim();
    }
  }
  if (text.startsWith(sidePrefix)) {
    const end = text.indexOf(']');
    if (end > sidePrefix.length) {
      const parsed = text.slice(sidePrefix.length, end).trim();
      if (parsed) side = parsed;
      text = text.slice(end + 1).trim();
    }
  }
  return { target, side, text };
}

// HasOpenChangeRequest: آخر ملحوظة طلب تعديل من المبيعات
function hasOpenChangeRequest(notes) {
  const last = (notes || [])[(notes || []).length - 1];
  return Boolean(last && last.target === 'طلب تعديل' && !last.fromFactory);
}

// CanKeepJobCost: تكلفة محفوظة + حالة طلب تعديل (4/8) أو طلب مفتوح
// رد المصنع (تسعير/بديل/لا يمكن التسعير) فقط عند انتظار رد
// المصنع أو طلب تعديل مفتوح، و«لا يمكن التسعير» تبقى عند
// الامتناع لإعادة التسعير — الفرض في الخادم.
function canFactoryReply({ pricingStatusId, hasOpenChangeRequest: open }) {
  return needsReply(pricingStatusId) || open === true
    || cannotPrice(pricingStatusId);
}

function factoryReplyError(state) {
  return canFactoryReply(state)
    ? null
    : 'التسعير ولا يمكن التسعير عند انتظار رد المصنع أو طلب تعديل مفتوح فقط.';
}

function canKeepCost(card) {
  const hasCost = TIERS.some((tier) => Number(card?.costs?.[tier]) > 0);
  return hasCost && ([4, 8].includes(card?.pricingStatusId) || card?.hasOpenChangeRequest === true);
}

// تجريد أي حقل سعر/تكلفة من بطاقة قبل إرسالها — البطاقات بلا
// أسعار لأي دور، حتى لو تسرب حقل من الاستعلام.
const PRICE_KEYS = [
  'PurchasePrice', 'PurchasePriceCClass', 'PurchasePriceElite',
  'PurchasePricePremium', 'SuggestedSalePrice', 'SuggestedSalePriceCClass',
  'SuggestedSalePriceElite', 'SuggestedSalePricePremium',
  'purchasePrice', 'purchasePriceCClass', 'purchasePriceElite',
  'purchasePricePremium', 'suggestedSalePrice', 'suggestedSalePriceCClass',
  'suggestedSalePriceElite', 'suggestedSalePricePremium',
  'costs', 'sales', 'costC', 'costP', 'costE', 'saleC', 'saleP', 'saleE',
];

function stripPrices(value) {
  if (Array.isArray(value)) return value.map(stripPrices);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [key, val] of Object.entries(value)) {
    if (PRICE_KEYS.includes(key)) continue;
    out[key] = stripPrices(val);
  }
  return out;
}

// سطور المواصفات كما يعرضها بلازور (SpecLines): «السؤال: القيمة»
function specLines(questions, answers) {
  const lines = [];
  if (!questions || questions.length === 0) return lines;
  for (const question of questions) {
    const answer = (answers || []).find((a) => a.questionId === question.questionId);
    if (!answer) continue;
    let value = null;
    if (question.dataType === 'Number') {
      if (answer.numberValue != null) {
        const num = Number(answer.numberValue);
        const text = Number.isInteger(num) ? String(num) : String(Math.round(num * 100) / 100);
        value = `${text} ${question.unitName || ''}`.trim();
      }
    } else if (answer.textValue && String(answer.textValue).trim() !== '') {
      value = String(answer.textValue).trim();
    } else {
      const option = (question.options || []).find((o) => o.optionId === answer.optionId);
      value = option?.optionNameAr || null;
    }
    if (value) lines.push(`${question.questionNameAr}: ${value}`);
  }
  return lines;
}

// RealText/NoneText/SizeText في بلازور حرفيًا
function splitSpec(line) {
  const idx = String(line).indexOf(':');
  if (idx < 0) return { label: String(line).trim(), value: '' };
  return {
    label: String(line).slice(0, idx).trim(),
    value: String(line).slice(idx + 1).trim(),
  };
}

function isMeasure(label) {
  const name = String(label).trim();
  return ['الطول', 'العرض', 'الارتفاع', 'العمق', 'القطر', 'السمك', 'ارتفاع الجلسة', 'ارتفاع الظهر'].includes(name)
    || name.includes('مقاس') || name.includes('داخلي') || name.includes('خارجي');
}

function isNoneValue(value) {
  return String(value ?? '').replace(/\s+/g, '') === 'لايوجد';
}

function splitSpecLines(lines) {
  const pairs = (lines || [])
    .map(splitSpec)
    .filter((x) => x.value !== '' && x.value !== '—');
  const real = pairs
    .filter((x) => !isMeasure(x.label) && !isNoneValue(x.value))
    .map((x) => `${x.label} ${x.value}`)
    .join('، ');
  const noneNames = pairs
    .filter((x) => !isMeasure(x.label) && isNoneValue(x.value))
    .map((x) => x.label);
  const none = noneNames.length === 0 ? '' : 'بدون ' + noneNames.join(' وبدون ');
  const measures = pairs.filter((x) => isMeasure(x.label));
  let size = '';
  if (measures.length > 0) {
    const basic = ['الطول', 'العرض', 'الارتفاع', 'العمق', 'القطر'];
    let ordered = basic
      .map((name) => measures.find((x) => x.label === name))
      .filter(Boolean);
    if (ordered.length === 0) ordered = measures;
    size = 'المقاس ' + ordered.map((x) => x.value).join(' × ');
  }
  return { real, none, size };
}

// سجل التغيرات (JobSpecChangeLog) — تفكيك JSPiece/JSStruct
const SEP = '¦';
function parseChangeLine(priceType, reason) {
  const parts = String(reason ?? '').split(SEP);
  if (priceType === 'JSPiece') {
    if (parts.length < 5) return null;
    const componentId = parseInt(parts[0], 10);
    if (!Number.isInteger(componentId) || componentId <= 0 || !parts[1].trim()) return null;
    return {
      componentId,
      text: `${parts[1]}: ${parts[2]} ← ${parts[3]}`,
      touchesCost: parts[4] === '1',
    };
  }
  if (priceType === 'JSStruct') {
    if (parts.length < 3 || !parts[1].trim()) return null;
    const kinds = {
      add: `أُضيفت قطعة: ${parts[1]}`,
      remove: `حُذفت قطعة: ${parts[1]}`,
      qty: `كمية ${parts[1]}`,
      name: `اسم قطعة: ${parts[1]}`,
      link: `ربط قطعة: ${parts[1]}`,
    };
    return {
      componentId: 0,
      text: kinds[parts[0]] || parts[1],
      touchesCost: parts[2] === '1',
    };
  }
  return null;
}

module.exports = {
  TIERS,
  TIER_LABELS,
  TIER_COST_FIELD,
  TIER_SALE_FIELD,
  TIER_MARGIN_FIELD,
  TIER_HISTORY_PREFIX,
  saleFromMargin,
  permissionsFor,
  statusName,
  isPriced,
  cannotPrice,
  needsReply,
  normalizeArabic,
  containsArabic,
  formatInquiry,
  parseInquiry,
  hasOpenChangeRequest,
  canKeepCost,
  canFactoryReply,
  factoryReplyError,
  stripPrices,
  specLines,
  splitSpecLines,
  parseChangeLine,
};
