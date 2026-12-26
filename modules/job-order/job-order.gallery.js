// ============================================================
// معرض صور Job Order (بند بيومى 5) — منطق نقي بلا قاعدة بيانات.
//
// النموذج الثابت:
//   - لكل منتج في أمر التشغيل صورة 3D واحدة مطلوبة ومعتمدة،
//     والمعرض الإضافي (عينة/صورة نهائية إضافية) اختياري.
//   - لكل مكوّن رسم 2D وتصميم تصنيع مطلوبان، والصورة النهائية
//     اختيارية.
//   - لا خانة «مرجع إضافي» ولا خانة صورة رئيسية مطلوبة منفصلة:
//     الأنواع المعنونة فقط هي العينة و2D و3D وتصميم التصنيع
//     والصورة النهائية.
//   - صور الكتالوج (ProductImages للمنتج وComponentImages
//     للمكوّن) اقتراحات فقط؛ لا تُحتسب مطلوبةً مكتملة إلا بعد
//     اعتماد المهندس لها على هذا الـ Job Order بعينه، فيُسجَّل
//     الاعتماد صفًا في جدول المعرض القائم يشير لصورة الكتالوج.
//     الصورة المرفوعة من المعرض تُحفظ محتواها في الصف نفسه
//     (كما صور المراحل في ProductionStageImages.ImageContent).
//     تنبيه بند 5: لا جدول/خانة ويب لخانات الجوب أوردر واعتمادها
//     وحالات إعفائها ظاهرة في كود الباك إند الحالي، فالتوحيد على
//     مصدر الويب متوقف على أسمائه الدقيقة من بيومى؛ الكود لا
//     ينشئ جداول وقت الطلب ولا يخترع مصدرًا بديلًا.
// ============================================================

const KIND = {
  Sample: 'Sample',
  ThreeD: 'ThreeD',
  Drawing: 'Drawing',
  Manufacturing: 'Manufacturing',
  Final: 'Final',
};

const KIND_LABELS = {
  Sample: 'عينة',
  ThreeD: 'صورة 3D',
  Drawing: 'رسم 2D',
  Manufacturing: 'تصميم تصنيع',
  Final: 'صورة نهائية',
};

// الأنواع المسموحة على مستوى المنتج وعلى مستوى المكوّن. أي نوع
// آخر (مرجع إضافي/رئيسية/معرض عام) مرفوض خادميًا.
const PRODUCT_KINDS = [KIND.ThreeD, KIND.Sample, KIND.Final];
const COMPONENT_KINDS = [KIND.Drawing, KIND.Manufacturing, KIND.Final];

// المطلوب الثابت: 3D للمنتج، و2D + تصميم تصنيع للمكوّن.
const PRODUCT_REQUIRED = [KIND.ThreeD];
const COMPONENT_REQUIRED = [KIND.Drawing, KIND.Manufacturing];

function kindLabel(kind) {
  return KIND_LABELS[kind] || String(kind || '');
}

function normalizeKind(value) {
  const raw = String(value || '').trim();
  const found = Object.values(KIND)
    .find((k) => k.toLowerCase() === raw.toLowerCase());
  return found || null;
}

// تحقق نوع الصورة لهدفها: منتج بلا مكوّن، أو مكوّن بعينه.
function validateGalleryKind({ kind, componentId } = {}) {
  const normalized = normalizeKind(kind);
  if (!normalized) {
    return { error: 'اختر نوع الصورة: عينة أو رسم 2D أو صورة 3D أو تصميم تصنيع أو صورة نهائية.' };
  }
  const allowed = componentId ? COMPONENT_KINDS : PRODUCT_KINDS;
  if (!allowed.includes(normalized)) {
    return {
      error: componentId
        ? 'صور المكوّن هي رسم 2D أو تصميم تصنيع أو صورة نهائية فقط.'
        : 'صور المنتج هي صورة 3D أو عينة أو صورة نهائية فقط، ورسم 2D وتصميم التصنيع على المكوّنات.',
    };
  }
  return { kind: normalized };
}

function isRequiredKind({ kind, componentId } = {}) {
  const required = componentId ? COMPONENT_REQUIRED : PRODUCT_REQUIRED;
  return required.includes(normalizeKind(kind));
}

// صلاحية إضافة/اعتماد/حذف صور المعرض: الأدمن، أو صاحب مقعد
// التصميم أو التنفيذ لهذا العميل، أو مهندس بالدور حين مقعده
// فارغ (نفس قاعدة «مهامي» لبند مراجعة الجوب أوردر). مقعد
// مسند لغيره لا يفتح التحرير لمهندس آخر بالدور وحده.
// حالات خانة مطلوبة بلا صورة: «لا ينطبق» بسبب من المهندس أو
// المدير، و«إعفاء المدير» بسبب من مديري المصنع والإنتاج
// والأدمن. الخانة المعفاة/غير المنطبقة لا تُحتسب ناقصة.
const SLOT_STATE = {
  NotApplicable: 'NotApplicable',
  ManagerExempt: 'ManagerExempt',
};
const SLOT_STATE_LABELS = {
  NotApplicable: 'لا ينطبق',
  ManagerExempt: 'إعفاء المدير',
};

function slotStateLabel(state) {
  return SLOT_STATE_LABELS[state] || '';
}

function validateSlotState({ state, reason, canExempt } = {}) {
  const text = String(reason ?? '').trim();
  if (state !== SLOT_STATE.NotApplicable
    && state !== SLOT_STATE.ManagerExempt) {
    return { error: 'اختر «لا ينطبق» أو «إعفاء المدير».' };
  }
  if (!text) {
    return {
      error: state === SLOT_STATE.ManagerExempt
        ? 'اكتب سبب إعفاء المدير.'
        : 'اكتب سبب «لا ينطبق».',
    };
  }
  if (state === SLOT_STATE.ManagerExempt && !canExempt) {
    return {
      error: 'إعفاء المدير لمدير المصنع أو مدير الإنتاج أو الأدمن فقط.',
      status: 403,
    };
  }
  return { state, reason: text.slice(0, 1000) };
}

// إضافة الصور: المهندسون المسندون (أو بالدور عند فراغ المقعد)
// ومديرا المصنع والإنتاج والأدمن. اعتماد الصورة المرفوعة
// للمهندسين والأدمن (canEditGallery)، فصورة المدير تنتظر اعتمادًا.
function canAddGallery({
  isAdmin = false,
  isFactoryManager = false,
  isProductionManager = false,
  employeeId = null,
  seats = {},
  isDesignRole = false,
  isExecutionRole = false,
} = {}) {
  if (isFactoryManager || isProductionManager) return true;
  return canEditGallery({
    isAdmin, employeeId, seats, isDesignRole, isExecutionRole,
  });
}

function canEditGallery({
  isAdmin = false,
  employeeId = null,
  seats = {},
  isDesignRole = false,
  isExecutionRole = false,
} = {}) {
  if (isAdmin) return true;
  const me = Number(employeeId) > 0 ? Number(employeeId) : null;
  const designSeat = Number(seats.designEmployeeId) > 0
    ? Number(seats.designEmployeeId) : null;
  const executionSeat = Number(seats.executionEmployeeId) > 0
    ? Number(seats.executionEmployeeId) : null;
  if (me && (me === designSeat || me === executionSeat)) return true;
  if (!designSeat && isDesignRole) return true;
  if (!executionSeat && isExecutionRole) return true;
  return false;
}

// عدّ الناقص من النموذج الثابت. المدخل منتجات أمر التشغيل
// بمكوناتها وأعلام اكتمال المطلوب المعتمد فقط (اقتراحات
// الكتالوج غير المعتمدة لا تصل هنا كاكتمال):
//   [{ productId, productName, hasThreeD,
//      components: [{ componentId, componentName,
//                     hasDrawing, hasManufacturing }] }]
// يرجع لكل منتج ولكل مكوّن قائمة الناقص بعناوينها، والمجموع.
function missingSummary(products) {
  const rows = (products || []).map((product) => {
    const productMissing = product.hasThreeD || product.threeDExempt
      ? [] : [KIND.ThreeD];
    const components = (product.components || []).map((component) => {
      const missing = [];
      if (!component.hasDrawing && !component.drawingExempt) {
        missing.push(KIND.Drawing);
      }
      if (!component.hasManufacturing && !component.manufacturingExempt) {
        missing.push(KIND.Manufacturing);
      }
      return {
        componentId: component.componentId,
        componentName: component.componentName || '',
        missing,
        missingLabels: missing.map(kindLabel),
        missingCount: missing.length,
        requiredCount: COMPONENT_REQUIRED.length,
      };
    });
    const componentMissingCount = components
      .reduce((sum, c) => sum + c.missingCount, 0);
    return {
      productId: product.productId,
      productName: product.productName || '',
      missing: productMissing,
      missingLabels: productMissing.map(kindLabel),
      missingCount: productMissing.length + componentMissingCount,
      requiredCount: PRODUCT_REQUIRED.length
        + components.length * COMPONENT_REQUIRED.length,
      components,
    };
  });
  return {
    products: rows,
    missingCount: rows.reduce((sum, p) => sum + p.missingCount, 0),
    requiredCount: rows.reduce((sum, p) => sum + p.requiredCount, 0),
  };
}

// وصف عربي مضغوط للناقص لكل منتج ومكوّن (لبند «مهامي»):
// «كنبة: صورة 3D؛ ذراع: رسم 2D، تصميم تصنيع».
function missingDescription(summary) {
  const parts = [];
  for (const product of summary?.products || []) {
    if (product.missingLabels.length) {
      parts.push(`${product.productName || 'منتج'}: ${product.missingLabels.join('، ')}`);
    }
    for (const component of product.components) {
      if (component.missingLabels.length) {
        parts.push(
          `${product.productName || 'منتج'} — ${component.componentName || 'مكوّن'}: `
          + component.missingLabels.join('، '),
        );
      }
    }
  }
  return parts.join('؛ ');
}

module.exports = {
  KIND,
  KIND_LABELS,
  PRODUCT_KINDS,
  COMPONENT_KINDS,
  PRODUCT_REQUIRED,
  COMPONENT_REQUIRED,
  kindLabel,
  normalizeKind,
  validateGalleryKind,
  isRequiredKind,
  canEditGallery,
  canAddGallery,
  SLOT_STATE,
  SLOT_STATE_LABELS,
  slotStateLabel,
  validateSlotState,
  missingSummary,
  missingDescription,
};
