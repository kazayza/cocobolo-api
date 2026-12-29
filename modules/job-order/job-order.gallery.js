// ============================================================
// معرض صور Job Order (بند بيومى 5) — منطق نقي بلا قاعدة بيانات.
//
// مصدر الصور الواحد هو جداول الويب:
//   dbo.JobOrderImages + dbo.JobOrderImageEvents
// (الاستعلامات في job-order.queries؛ هنا الأنواع والحالات
// والبوابات وعدّ الناقص وخطة ترحيل جدولي الموبايل القدامى).
//
// الخانة = TransactionId + DetailId + ComponentId + ImageKind.
// نسخة حية واحدة لكل خانة عدا Gallery المتعددة؛ الاستبدال
// يجعل القديمة Superseded ويرفع VersionNo ويسجل حدثين.
// الأنواع: Model3D مطلوبة للمنتج (ComponentId=NULL)، وGallery
// اختيارية متعددة للمنتج، ولكل مكوّن Drawing وManufacturing
// مطلوبتان وFinal اختيارية. منتج بلا مكونات: Drawing و
// Manufacturing وFinal على المنتج نفسه (ComponentId=NULL).
// لا نوع عينة هنا. Main القديمة تُقرأ Model3D وReference
// تُقرأ Gallery ولا تُكتبان جديدًا أبدًا.
// الحالات: Ready وApproved وNotApplicable وExceptionApproved
// تكمل المطلوب (Ready تكفي، الاعتماد أعلى لا شرط)، و
// Superseded لا تكمل. الناقص غياب الصف أو حالة غير الأربع.
// لا عمود مقاسات: المقاسات أول سطر في Note بصيغة «المقاسات: …»
// وتُقرأ راجعًا حقل dimensions منفصلًا مع بقاء باقي الملاحظة.
// ============================================================

// أطوال أعمدة الويب الحرفية (بيومى): كل قيمة تُقصّ لطول
// عمودها قبل الحفظ حتى لا يرفض SQL Server الصف كله.
const COLUMN_LENGTHS = {
  imageKind: 20, status: 20, source: 30, sourcePath: 500,
  fileName: 260, mimeType: 100, note: 1000,
  uploadedBy: 100, approvedBy: 100,
  eventImageKind: 20, eventAction: 30,
  eventFromStatus: 20, eventToStatus: 20,
  eventNote: 1000, eventCreatedBy: 100,
};

function clip(value, max) {
  if (value == null) return null;
  const text = String(value);
  return text.length > max ? text.slice(0, max) : text;
}

function clipImageRow(row = {}) {
  return {
    ...row,
    kind: clip(row.kind, COLUMN_LENGTHS.imageKind),
    status: clip(row.status, COLUMN_LENGTHS.status),
    source: clip(row.source, COLUMN_LENGTHS.source),
    sourcePath: clip(row.sourcePath, COLUMN_LENGTHS.sourcePath),
    fileName: clip(row.fileName, COLUMN_LENGTHS.fileName),
    mimeType: clip(row.mimeType, COLUMN_LENGTHS.mimeType),
    note: clip(row.note, COLUMN_LENGTHS.note),
    actor: clip(row.actor, COLUMN_LENGTHS.uploadedBy),
    uploadedBy: clip(row.uploadedBy, COLUMN_LENGTHS.uploadedBy),
    approvedBy: clip(row.approvedBy, COLUMN_LENGTHS.approvedBy),
  };
}

function clipImageEvent(event = {}) {
  return {
    ...event,
    kind: clip(event.kind, COLUMN_LENGTHS.eventImageKind),
    action: clip(event.action, COLUMN_LENGTHS.eventAction),
    fromStatus: clip(event.fromStatus, COLUMN_LENGTHS.eventFromStatus),
    toStatus: clip(event.toStatus, COLUMN_LENGTHS.eventToStatus),
    note: clip(event.note, COLUMN_LENGTHS.eventNote),
    actor: clip(event.actor, COLUMN_LENGTHS.eventCreatedBy),
  };
}

const KIND = {
  Model3D: 'Model3D',
  Gallery: 'Gallery',
  Drawing: 'Drawing',
  Manufacturing: 'Manufacturing',
  Final: 'Final',
};

// أنواع المنتج الكامل (WholeKinds في الويب): خاناتها على
// المنتج نفسه دائمًا ComponentId=NULL، وأي مكوّن مرافق لها
// في طلب أو صف قديم يُتجاهل حتى لا يكسر قيد الاقتران في
// JobOrderImages. وأنواع المكوّن على مكوّنها، أو على المنتج
// نفسه إن لم تكن له مكونات.
const WHOLE_KINDS = [KIND.Model3D, KIND.Gallery];
const COMPONENT_KINDS = [
  KIND.Drawing, KIND.Manufacturing, KIND.Final,
];

function isWholeKind(kind) {
  return WHOLE_KINDS.includes(normalizeKind(kind, { read: true }));
}

const KIND_LABELS = {
  Model3D: 'صورة 3D',
  Gallery: 'معرض إضافي',
  Drawing: 'رسم 2D',
  Manufacturing: 'تصميم تصنيع',
  Final: 'صورة نهائية',
};

// أسماء قديمة تُقرأ فقط ولا تُكتب: Main=Model3D و
// Reference=Gallery من الويب، وThreeD من الموبايل.
const READ_KIND_ALIASES = {
  main: KIND.Model3D,
  reference: KIND.Gallery,
  threed: KIND.Model3D,
  // صورة المنتج الكاملة في كتالوج الويب (Whole) هي خانة
  // Model3D للمنتج، وتُقرأ كذلك ولا تُكتب باسمها أبدًا.
  whole: KIND.Model3D,
  wholeproduct: KIND.Model3D,
};

const STATUS = {
  Ready: 'Ready',
  Approved: 'Approved',
  NotApplicable: 'NotApplicable',
  ExceptionApproved: 'ExceptionApproved',
  Superseded: 'Superseded',
};

const STATUS_LABELS = {
  Ready: 'جاهزة',
  Approved: 'معتمدة',
  NotApplicable: 'لا ينطبق',
  ExceptionApproved: 'إعفاء المدير',
  Superseded: 'مستبدلة',
};

const COMPLETE_STATUSES = [
  STATUS.Ready, STATUS.Approved,
  STATUS.NotApplicable, STATUS.ExceptionApproved,
];

const SOURCE = {
  Upload: 'Upload',
  CatalogProduct: 'CatalogProduct',
  CatalogComponent: 'CatalogComponent',
  NotApplicable: 'NotApplicable',
  Exception: 'Exception',
};

const EVENT = {
  Upload: 'Upload',
  Adopt: 'Adopt',
  NotApplicable: 'NotApplicable',
  Exception: 'Exception',
  Approve: 'Approve',
  Supersede: 'Supersede',
  Freeze: 'Freeze',
  Unfreeze: 'Unfreeze',
};

const EVENT_LABELS = {
  Upload: 'رفع صورة',
  Adopt: 'تبنّي صورة كتالوج',
  NotApplicable: 'لا ينطبق',
  Exception: 'إعفاء المدير',
  Approve: 'اعتماد صورة',
  Supersede: 'استبدال/حذف صورة',
  Freeze: 'تجميد الصور',
  Unfreeze: 'فك تجميد الصور',
};

function kindLabel(kind) {
  return KIND_LABELS[normalizeKind(kind, { read: true })]
    || String(kind || '');
}

function statusLabel(status) {
  return STATUS_LABELS[status] || String(status || '');
}

function eventLabel(action) {
  return EVENT_LABELS[action] || String(action || '');
}

// تطبيع نوع للكتابة افتراضيًا: الأنواع الخمسة فقط، مع قبول
// ThreeD القديمة من الفرونت الحالي مرادفًا لـ Model3D.
// { read:true } يقبل أيضًا Main/Reference للقراءة والترحيل.
function normalizeKind(value, { read = false } = {}) {
  const raw = String(value || '').trim();
  const found = Object.values(KIND)
    .find((k) => k.toLowerCase() === raw.toLowerCase());
  if (found) return found;
  const alias = READ_KIND_ALIASES[raw.toLowerCase()];
  if (!alias) return null;
  if (read || raw.toLowerCase() === 'threed') return alias;
  return null;
}

function isCompleteStatus(status) {
  return COMPLETE_STATUSES.includes(status);
}

// نوع صورة كتالوج مكوّن كما هو مخزن في ComponentImages:
// Whole/Model3D/Gallery صورة كاملة للمكوّن فخانتها Final،
// والمجهول Final كما كان، حتى لا يُرفض تبنّي صورة كاملة
// النوع بخطأ اقتران نوع/مكوّن.
function catalogComponentKind(value) {
  const kind = normalizeKind(value, { read: true });
  return COMPONENT_KINDS.includes(kind) ? kind : KIND.Final;
}

// رسالة عربية واضحة لأي خطأ قاعدة بيانات في صور الجوب
// أوردر، بلا أي نص خام من SQL Server أو اسم جدول/قيد.
// null يعني: ليست رسالة معروفة فاستعمل رسالة العملية العامة.
function arabicDbError(err) {
  const number = Number(err?.number);
  if (!Number.isInteger(number)) return null;
  if (number === 2601 || number === 2627) {
    return {
      status: 409,
      message: 'تغيّرت صورة الخانة للتو. حدّث المعرض وحاول مرة أخرى.',
    };
  }
  if (number === 1205 || number === 1222) {
    return {
      status: 409,
      message: 'المعرض مشغول بتعديل آخر الآن. حاول مرة أخرى بعد لحظات.',
    };
  }
  if (number === 547) {
    return {
      status: 409,
      message: 'تعذر حفظ الصورة لأن بيانات الخانة تغيّرت أو لم تعد مطابقة للفاتورة. حدّث المعرض وحاول مرة أخرى.',
    };
  }
  if ([515, 245, 8114, 8152, 2628].includes(number)) {
    return {
      status: 400,
      message: 'بيانات الصورة غير مكتملة أو أطول من المسموح. راجع الصورة والملاحظة وحاول مرة أخرى.',
    };
  }
  if (number === 208) {
    return {
      status: 409,
      message: 'معرض صور الجوب أوردر غير مفعّل بعد. تواصل مع الإدارة لتفعيله.',
    };
  }
  return null;
}

// خانات هدف واحد: مكوّن، أو منتج بمكونات، أو منتج بلا مكونات.
function slotsFor({ componentId = null, hasComponents = true } = {}) {
  if (componentId) {
    return [
      { kind: KIND.Drawing, required: true },
      { kind: KIND.Manufacturing, required: true },
      { kind: KIND.Final, required: false },
    ];
  }
  if (hasComponents) {
    return [
      { kind: KIND.Model3D, required: true },
      { kind: KIND.Gallery, required: false },
    ];
  }
  return [
    { kind: KIND.Model3D, required: true },
    { kind: KIND.Drawing, required: true },
    { kind: KIND.Manufacturing, required: true },
    { kind: KIND.Gallery, required: false },
    { kind: KIND.Final, required: false },
  ];
}

function requiredKinds(target = {}) {
  return slotsFor(target).filter((s) => s.required).map((s) => s.kind);
}

function isRequiredKind({ kind, componentId = null, hasComponents = true } = {}) {
  return requiredKinds({ componentId, hasComponents })
    .includes(normalizeKind(kind));
}

// تحقق نوع صورة للكتابة على هدفها. Final على منتج بمكونات
// كانت «صورة إضافية» في الفرونت القديم فتُكتب Gallery؛
// وFinal على منتج بلا مكونات خانة نهائية حقيقية. Sample
// مرفوضة: لا عينة في معرض الجوب أوردر.
function validateGalleryKind({
  kind, componentId = null, hasComponents = true,
} = {}) {
  const raw = String(kind || '').trim();
  if (raw.toLowerCase() === 'sample') {
    return { error: 'لا توجد خانة عينة في معرض صور الجوب أوردر.' };
  }
  // Whole من كتالوج الويب: صورة كاملة للمنتج فخانتها
  // Model3D، وإن جاءت على مكوّن فهي صورته النهائية.
  let normalized = raw.toLowerCase() === 'whole'
    || raw.toLowerCase() === 'wholeproduct'
    ? (componentId ? KIND.Final : KIND.Model3D)
    : normalizeKind(raw);
  if (!componentId && hasComponents && normalized === KIND.Final) {
    normalized = KIND.Gallery;
  }
  const allowed = slotsFor({ componentId, hasComponents })
    .map((s) => s.kind);
  if (!normalized || !allowed.includes(normalized)) {
    return {
      error: componentId
        ? 'صور المكوّن هي رسم 2D أو تصميم تصنيع أو صورة نهائية فقط.'
        : hasComponents
          ? 'صور المنتج هي صورة 3D أو معرض إضافي فقط، ورسم 2D وتصميم التصنيع على المكونات.'
          : 'صور المنتج بلا مكونات هي صورة 3D أو رسم 2D أو تصميم تصنيع أو معرض إضافي أو صورة نهائية.',
    };
  }
  return { kind: normalized };
}

// ─── المقاسات في Note ────────────────────────────────────────
const DIMENSIONS_PREFIX = 'المقاسات:';
const MIGRATION_MARKER = /^\[mobile-(gallery|slot):\d+:detail:\d+\]$/;

function composeNote({ dimensions = null, note = null } = {}) {
  const dims = String(dimensions || '').trim().slice(0, 200);
  const text = String(note || '').trim().slice(0, 1000);
  const lines = [];
  if (dims) lines.push(`${DIMENSIONS_PREFIX} ${dims}`);
  if (text) lines.push(text);
  return lines.length ? lines.join('\n') : null;
}

// قراءة Note: أول سطر «المقاسات: …» يخرج dimensions، وباقي
// الأسطر ملاحظة، وعلامة ترحيل الموبايل الداخلية لا تظهر.
function parseNote(value) {
  const lines = String(value || '').split(/\r?\n/)
    .filter((line) => !MIGRATION_MARKER.test(line.trim()));
  let dimensions = null;
  if (lines.length && lines[0].trim().startsWith(DIMENSIONS_PREFIX)) {
    dimensions = lines[0].trim().slice(DIMENSIONS_PREFIX.length).trim()
      || null;
    lines.shift();
  }
  const note = lines.join('\n').trim() || null;
  return { dimensions, note };
}

// ─── البوابات ────────────────────────────────────────────────
// العرض: مدير المصنع أو مدير الإنتاج أو الأدمن، أو
// frm_EngineerTasks:View، أو مهندس التصميم/التنفيذ المسند
// لهذا العميل. مسؤولية الناقص والتعديل صريحة: Model3D على
// مهندس التصميم المسند، وDrawing/Manufacturing/Final على
// مهندس التنفيذ المسند، وGallery الإضافية لأيٍّ من المسندين،
// والمديرون/الأدمن كما هم. صلاحية تعديل وحدها لا تتجاوز
// الإسناد، والمبيعات لا تعدل. الاعتماد والإعفاء للمديرين فقط.
function seatFlags({ employeeId = null, seats = {} } = {}) {
  const me = Number(employeeId) > 0 ? Number(employeeId) : null;
  const design = Number(seats.designEmployeeId) > 0
    ? Number(seats.designEmployeeId) : null;
  const execution = Number(seats.executionEmployeeId) > 0
    ? Number(seats.executionEmployeeId) : null;
  return {
    isAssignedDesign: Boolean(me && design && me === design),
    isAssignedExecution: Boolean(me && execution && me === execution),
  };
}

function isManagerOrAdmin({
  isAdmin = false, isFactoryManager = false,
  isProductionManager = false,
} = {}) {
  return Boolean(isAdmin || isFactoryManager || isProductionManager);
}

function canViewGallery(args = {}) {
  if (isManagerOrAdmin(args) || args.hasEngineerTasksView) return true;
  const seats = seatFlags(args);
  return seats.isAssignedDesign || seats.isAssignedExecution;
}

function canEditSlot(args = {}) {
  if (isManagerOrAdmin(args)) return true;
  const kind = normalizeKind(args.kind);
  const seats = seatFlags(args);
  if (kind === KIND.Model3D) return seats.isAssignedDesign;
  if (kind === KIND.Gallery) {
    return seats.isAssignedDesign || seats.isAssignedExecution;
  }
  if (kind === KIND.Drawing || kind === KIND.Manufacturing
    || kind === KIND.Final) {
    return seats.isAssignedExecution;
  }
  return false;
}

function canApproveGallery(args = {}) {
  return isManagerOrAdmin(args);
}

function canExceptionGallery(args = {}) {
  return isManagerOrAdmin(args);
}

// أعلام خانة واحدة للفرونت. التجميد بعد موافقة العميل يقفل
// الرفع والتبني والحذف والاعتماد والإعفاء و«لا ينطبق» كلها.
function slotFlags(args = {}) {
  const {
    kind, componentId = null, hasComponents = true,
    status = null, frozen = false,
  } = args;
  const required = isRequiredKind({ kind, componentId, hasComponents });
  const edit = !frozen && canEditSlot(args);
  return {
    canEdit: edit,
    canApprove: !frozen && status === STATUS.Ready
      && canApproveGallery(args),
    canNotApplicable: required && edit,
    canException: required && !frozen && canExceptionGallery(args),
  };
}

// توافق خلفي: تحرير أي خانة مطلوبة بحسب مسؤوليتها الصريحة.
function canEditGallery(args = {}) {
  return [KIND.Model3D, KIND.Drawing]
    .some((kind) => canEditSlot({ ...args, kind }));
}
function canAddGallery(args = {}) {
  return canEditGallery(args);
}

// ─── «لا ينطبق» و«إعفاء المدير» ──────────────────────────────
// ManagerExempt اسم الموبايل القديم ويُقبل مدخلًا فقط؛
// الحالة المكتوبة دائمًا ExceptionApproved.
const SLOT_STATE = {
  NotApplicable: STATUS.NotApplicable,
  ExceptionApproved: STATUS.ExceptionApproved,
  ManagerExempt: STATUS.ExceptionApproved,
};

function slotStateLabel(state) {
  return statusLabel(
    state === 'ManagerExempt' ? STATUS.ExceptionApproved : state);
}

function validateSlotState({ state, reason, canExempt } = {}) {
  const normalized = state === 'ManagerExempt'
    ? STATUS.ExceptionApproved : state;
  const text = String(reason ?? '').trim();
  if (normalized !== STATUS.NotApplicable
    && normalized !== STATUS.ExceptionApproved) {
    return { error: 'اختر «لا ينطبق» أو «إعفاء المدير».' };
  }
  if (!text) {
    return {
      error: normalized === STATUS.ExceptionApproved
        ? 'اكتب سبب إعفاء المدير.'
        : 'اكتب سبب «لا ينطبق».',
    };
  }
  if (normalized === STATUS.ExceptionApproved && !canExempt) {
    return {
      error: 'إعفاء المدير لمدير المصنع أو مدير الإنتاج أو الأدمن فقط.',
      status: 403,
    };
  }
  return { state: normalized, reason: text.slice(0, 1000) };
}

// ─── عدّ الناقص ──────────────────────────────────────────────
// المدخل منتجات ببنودها وخاناتها الحية:
//   [{ detailId, productId, productName,
//      slots: [{ kind, status }],
//      components: [{ componentId, componentName,
//                     slots: [{ kind, status }] }] }]
// منتج بلا مكونات خاناته المطلوبة على المنتج نفسه. Ready
// تكفي؛ الغائب أو Superseded أو حالة مجهولة ناقص.
function missingOfSlots(slots, target) {
  const byKind = new Map();
  for (const slot of slots || []) {
    const kind = normalizeKind(slot.kind, { read: true });
    if (kind && !byKind.has(kind)) byKind.set(kind, slot.status || null);
  }
  return requiredKinds(target)
    .filter((kind) => !isCompleteStatus(byKind.get(kind)));
}

function missingSummary(products) {
  const rows = (products || []).map((product) => {
    const components = product.components || [];
    const hasComponents = components.length > 0;
    const productMissing = missingOfSlots(product.slots, {
      componentId: null, hasComponents,
    });
    const componentRows = components.map((component) => {
      const missing = missingOfSlots(component.slots, {
        componentId: component.componentId, hasComponents: true,
      });
      return {
        componentId: component.componentId,
        componentName: component.componentName || '',
        missing,
        missingLabels: missing.map(kindLabel),
        missingCount: missing.length,
        requiredCount: requiredKinds({
          componentId: component.componentId,
        }).length,
      };
    });
    const componentMissingCount = componentRows
      .reduce((sum, c) => sum + c.missingCount, 0);
    return {
      detailId: product.detailId ?? null,
      productId: product.productId,
      productName: product.productName || '',
      missing: productMissing,
      missingLabels: productMissing.map(kindLabel),
      missingCount: productMissing.length + componentMissingCount,
      requiredCount: requiredKinds({
        componentId: null, hasComponents,
      }).length + componentRows
        .reduce((sum, c) => sum + c.requiredCount, 0),
      components: componentRows,
    };
  });
  return {
    products: rows,
    missingCount: rows.reduce((sum, p) => sum + p.missingCount, 0),
    requiredCount: rows.reduce((sum, p) => sum + p.requiredCount, 0),
  };
}

// مسؤولية الصور الناقصة: Model3D تصميم، وDrawing و
// Manufacturing تنفيذ، بلا خلط بين المقعدين.
function missingResponsibility(summary) {
  const responsibility = {
    designMissingCount: 0,
    executionMissingCount: 0,
    designKinds: [],
    executionKinds: [],
  };
  const add = (kind) => {
    if (kind === KIND.Model3D) {
      responsibility.designMissingCount += 1;
      if (!responsibility.designKinds.includes(kind)) {
        responsibility.designKinds.push(kind);
      }
    } else if (kind === KIND.Drawing || kind === KIND.Manufacturing) {
      responsibility.executionMissingCount += 1;
      if (!responsibility.executionKinds.includes(kind)) {
        responsibility.executionKinds.push(kind);
      }
    }
  };
  for (const product of summary?.products || []) {
    for (const kind of product.missing || []) add(kind);
    for (const component of product.components || []) {
      for (const kind of component.missing || []) add(kind);
    }
  }
  return responsibility;
}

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

// ─── خطة ترحيل جدولي الموبايل ────────────────────────────────
// جدولا JobOrderGalleryImages/JobOrderGallerySlotStates لا
// يُحذفان؛ كل صف يُرحَّل لصف JobOrderImages بمطابقة الفاتورة
// والبند والمنتج والمكوّن والنوع، أو يبقى مكانه موثقًا:
//   - Sample: لا نوع عينة في الويب، تُستبعد من المعرض وتبقى
//     في جدولها القديم كما هي (لا حذف ولا فقد صامت).
//   - منتج لم يعد في بنود الفاتورة: يبقى مكانه (orphaned).
//   - تعارض خانة حية: صف الويب يبقى الحي وصف الموبايل
//     Superseded. بين صفوف الموبايل نفسها الأحدث حي والباقي
//     Superseded، وGallery متعددة كلها حية.
//   - منتج ببنود متعددة: الصف القديم كان على المنتج، فيُنسخ
//     لكل بند مطابق بعلامة ترحيل لكل بند.
// قابلية إعادة التشغيل: علامة [mobile-gallery:ID:detail:ID]
// أو [mobile-slot:ID:detail:ID] في Note أو SourcePath؛ وجودها
// في أي صف ويب (حي أو Superseded) يعني رُحّل فلا تكرار.
// حدث الترحيل من القائمة الحرفية: Upload/Adopt للصور و
// NotApplicable/Exception لحالات الخانات، بملاحظة توضح الترحيل.
function legacyKindOf(row) {
  const raw = String(row.kind || '').trim();
  if (raw.toLowerCase() === 'sample') return null;
  const kind = normalizeKind(raw, { read: true });
  if (!kind) return undefined;
  if (!row.componentId && kind === KIND.Final) return KIND.Gallery;
  return kind;
}

// مكوّن صف الترحيل بعد اقتران النوع: أنواع المنتج الكامل
// (Model3D/Gallery) على المنتج نفسه دائمًا، فمكوّن مرافق
// لها في صف قديم يُسقط ولا يكسر قيد JobOrderImages ولا
// يوقف الترحيل كله ومن ورائه كل رفع/تبنٍّ.
function legacyComponentId(row, kind) {
  if (WHOLE_KINDS.includes(kind)) return null;
  return row.componentId ?? null;
}

function planMigration({
  legacyImages = [], legacySlotStates = [],
  webRows = [], details = [],
} = {}) {
  const detailsByInvoiceProduct = new Map();
  for (const detail of details) {
    const key = `${Number(detail.invoiceId)}:${Number(detail.productId)}`;
    const list = detailsByInvoiceProduct.get(key) || [];
    list.push(detail);
    detailsByInvoiceProduct.set(key, list);
  }
  const migratedMarkers = new Set();
  const webLiveSlots = new Set();
  const webMaxVersion = new Map();
  const slotKey = (invoiceId, detailId, componentId, kind) => [
    Number(invoiceId), Number(detailId),
    componentId == null ? 'null' : Number(componentId), kind,
  ].join(':');
  for (const row of webRows) {
    const kind = normalizeKind(row.kind, { read: true }) || row.kind;
    const key = slotKey(row.invoiceId, row.detailId, row.componentId, kind);
    if (row.status && row.status !== STATUS.Superseded) {
      webLiveSlots.add(key);
    }
    webMaxVersion.set(key, Math.max(
      webMaxVersion.get(key) || 0, Number(row.versionNo) || 0));
    for (const text of [row.note, row.sourcePath]) {
      const found = String(text || '')
        .match(/\[mobile-(?:gallery|slot):\d+:detail:\d+\]/g) || [];
      for (const marker of found) migratedMarkers.add(marker);
      if (MIGRATION_MARKER.test(String(text || '').trim())) {
        migratedMarkers.add(String(text).trim());
      }
    }
  }

  const candidates = [];
  const skippedSample = [];
  const orphaned = [];
  const expand = (row, markerKind, build) => {
    const kind = legacyKindOf(row);
    if (kind === null) {
      skippedSample.push(row.legacyId);
      return;
    }
    if (kind === undefined) {
      orphaned.push({ legacyId: row.legacyId, reason: 'unknown-kind' });
      return;
    }
    const matched = detailsByInvoiceProduct.get(
      `${Number(row.invoiceId)}:${Number(row.productId)}`) || [];
    if (matched.length === 0) {
      orphaned.push({ legacyId: row.legacyId, reason: 'no-detail' });
      return;
    }
    for (const detail of matched) {
      const marker = `[mobile-${markerKind}:${row.legacyId}`
        + `:detail:${detail.detailId}]`;
      if (migratedMarkers.has(marker)) continue;
      candidates.push(build(row, detail, kind, marker));
    }
  };

  for (const row of legacyImages) {
    // صورة قديمة بلا محتوى وبلا مسار كتالوج: إدراجها صفًا
    // حيًا يكسر قيد الصورة ويوقف الترحيل كله، فتبقى في
    // جدولها القديم موثقة ولا تُفقد ولا تمنع غيرها.
    if (!row.hasContent && !row.catalogPath && !row.componentPath) {
      orphaned.push({ legacyId: row.legacyId, reason: 'no-image-data' });
      continue;
    }
    expand(row, 'gallery', (legacy, detail, kind, marker) => ({
      legacyId: legacy.legacyId,
      legacyKind: 'image',
      partyId: detail.partyId,
      invoiceId: Number(legacy.invoiceId),
      detailId: detail.detailId,
      productId: Number(legacy.productId),
      componentId: legacyComponentId(legacy, kind),
      kind,
      status: legacy.approvedBy ? STATUS.Approved : STATUS.Ready,
      source: legacy.catalogImageId != null
        ? SOURCE.CatalogProduct
        : legacy.componentImageId != null
          ? SOURCE.CatalogComponent : SOURCE.Upload,
      sourceRefId: legacy.catalogImageId ?? legacy.componentImageId ?? null,
      sourcePath: legacy.catalogPath || legacy.componentPath || null,
      fileName: legacy.fileName || null,
      mimeType: legacy.contentType || null,
      hasContent: Boolean(legacy.hasContent),
      note: composeNote({
        dimensions: legacy.dimensions, note: legacy.note,
      }),
      marker,
      uploadedBy: legacy.createdBy || 'System',
      uploadedAt: legacy.createdAt || null,
      approvedBy: legacy.approvedBy || null,
      approvedAt: legacy.approvedAt || null,
      eventAction: legacy.catalogImageId != null
        || legacy.componentImageId != null
        ? EVENT.Adopt : EVENT.Upload,
      sortAt: legacy.createdAt
        ? new Date(legacy.createdAt).getTime() : 0,
    }));
  }
  for (const row of legacySlotStates) {
    expand(row, 'slot', (legacy, detail, kind, marker) => {
      const status = legacy.state === 'ManagerExempt'
        ? STATUS.ExceptionApproved : STATUS.NotApplicable;
      return {
        legacyId: legacy.legacyId,
        legacyKind: 'slot',
        partyId: detail.partyId,
        invoiceId: Number(legacy.invoiceId),
        detailId: detail.detailId,
        productId: Number(legacy.productId),
        componentId: legacyComponentId(legacy, kind),
        kind,
        status,
        source: status === STATUS.ExceptionApproved
          ? SOURCE.Exception : SOURCE.NotApplicable,
        sourceRefId: null,
        sourcePath: null,
        fileName: null,
        mimeType: null,
        hasContent: false,
        note: legacy.reason || null,
        marker,
        uploadedBy: legacy.createdBy || 'System',
        uploadedAt: legacy.createdAt || null,
        approvedBy: status === STATUS.ExceptionApproved
          ? (legacy.createdBy || 'System') : null,
        approvedAt: status === STATUS.ExceptionApproved
          ? (legacy.createdAt || null) : null,
        eventAction: status === STATUS.ExceptionApproved
          ? EVENT.Exception : EVENT.NotApplicable,
        sortAt: legacy.createdAt
          ? new Date(legacy.createdAt).getTime() : 0,
      };
    });
  }

  const bySlot = new Map();
  for (const candidate of candidates) {
    const key = slotKey(candidate.invoiceId, candidate.detailId,
      candidate.componentId, candidate.kind);
    const list = bySlot.get(key) || [];
    list.push(candidate);
    bySlot.set(key, list);
  }
  const inserts = [];
  for (const [key, list] of bySlot) {
    const sorted = [...list].sort((a, b) => (a.sortAt - b.sortAt)
      || (Number(a.legacyId) - Number(b.legacyId)));
    const baseVersion = webMaxVersion.get(key) || 0;
    const webLive = webLiveSlots.has(key);
    sorted.forEach((candidate, index) => {
      const isGallery = candidate.kind === KIND.Gallery;
      const live = isGallery
        ? true
        : !webLive && index === sorted.length - 1;
      inserts.push({
        ...candidate,
        status: live ? candidate.status : STATUS.Superseded,
        versionNo: baseVersion + index + 1,
        superseded: !live,
        eventNote: 'ترحيل من معرض الموبايل إلى مصدر صور الويب.',
      });
    });
  }
  inserts.sort((a, b) => (a.invoiceId - b.invoiceId)
    || (a.detailId - b.detailId)
    || (Number(a.legacyId) - Number(b.legacyId)));
  return { inserts, skippedSample, orphaned };
}

module.exports = {
  WHOLE_KINDS,
  COMPONENT_KINDS,
  isWholeKind,
  catalogComponentKind,
  arabicDbError,
  COLUMN_LENGTHS,
  clip,
  clipImageRow,
  clipImageEvent,
  KIND,
  KIND_LABELS,
  STATUS,
  STATUS_LABELS,
  COMPLETE_STATUSES,
  SOURCE,
  EVENT,
  EVENT_LABELS,
  kindLabel,
  statusLabel,
  eventLabel,
  normalizeKind,
  isCompleteStatus,
  slotsFor,
  requiredKinds,
  isRequiredKind,
  validateGalleryKind,
  composeNote,
  parseNote,
  seatFlags,
  isManagerOrAdmin,
  canViewGallery,
  canEditSlot,
  canApproveGallery,
  canExceptionGallery,
  slotFlags,
  canEditGallery,
  canAddGallery,
  SLOT_STATE,
  slotStateLabel,
  validateSlotState,
  missingSummary,
  missingResponsibility,
  missingDescription,
  planMigration,
};
