// ============================================================
// خامات المصنع — منطق نقي مرآة بلازور (301b3e9):
// Services/MaterialService.cs (MaterialGates) +
// MaterialPurchaseService.cs + MaterialPurchaseRequestService.cs
// قاعدة الرؤية الصلبة: فواتير شراء الخامات وأسعارها وبنودها
// للأدمن ومدير الحسابات والمحاسب وصلاحية المصنع فقط، على كل
// سطح (قائمة/بحث/إجماليات/تقارير) — المعرض والمبيعات لا شيء.
// مخازن الخامات على فرع المصنع فقط، والمورّد 11 (المصنع نفسه)
// خارج مورّدي الخامات، ومورّدو الخامات المميّزون مخفيون عمّن
// لا يرى فواتير الشراء. لا أسعار في أي نموذج طلب شراء أو استلام.
// ============================================================

function norm(value) {
  return String(value || '').toLowerCase().replace(/[\s_-]+/g, '');
}

function isRole(auth, ...roles) {
  if (!auth || !auth.userId) return false;
  const current = norm(auth.role);
  return roles.some((role) => current === norm(role));
}

const R = {
  admin: 'Admin',
  accountManager: 'AccountManager',
  account: 'Account',
  factory: 'factory',
  storekeeper: 'MaterialStorekeeper',
  productionManager: 'ProductionManager',
  factoryManager: 'FactoryManager',
  productionOfficer: 'ProductionOfficer',
};

// بوابات MaterialGates حرفيًا. المحاسب دوره «Account» في بلازور؛
// «Accountant» صيغة مقبولة في سياسات الـAPI القائمة فتبقى مقبولة هنا.
const gates = {
  isAdmin: (a) => isRole(a, R.admin),
  canViewCatalog: (a) => isRole(a, R.admin, R.accountManager, R.account, 'Accountant', R.factory, R.storekeeper),
  canManageCatalog: (a) => isRole(a, R.admin, R.factory, R.storekeeper),
  canViewDesignation: (a) => isRole(a, R.admin, R.accountManager),
  canViewPurchaseInvoices: (a) => isRole(a, R.admin, R.accountManager, R.account, 'Accountant', R.factory),
  canWritePurchaseInvoices: (a) => isRole(a, R.admin, R.factory),
  canReceive: (a) => isRole(a, R.storekeeper, R.factory, R.admin),
  canViewStock: (a) => isRole(a, R.admin, R.accountManager, R.account, 'Accountant', R.factory, R.storekeeper),
  // أسعار الحركات وقيمة المخزون: الأدمن ومدير الحسابات والمحاسب فقط —
  // صلاحية المصنع ترى الكميات ولا ترى هذه الأسعار (بلازور حرفيًا).
  canSeeMovementPrices: (a) => isRole(a, R.admin, R.accountManager, R.account, 'Accountant'),
  canSeeStockValue: (a) => isRole(a, R.admin, R.accountManager, R.account, 'Accountant'),
  canCreatePurchaseRequest: (a) => isRole(
    a, R.admin, R.factory, R.storekeeper,
    R.productionManager, R.factoryManager, R.productionOfficer,
  ),
  canReviewPurchaseRequest: (a) => isRole(a, R.factory, R.admin),
  canApprovePurchaseRequest: (a) => isRole(a, R.accountManager, R.admin),
  canViewAllPurchaseRequests: (a) => isRole(a, R.factory, R.accountManager, R.admin),
  canSeeMaterialsSuppliers: (a) => gates.canViewPurchaseInvoices(a),
  // لوحة خامات المصنع في قائمة بلازور: جمهور الكتالوج نفسه.
  canViewDashboard: (a) => gates.canViewCatalog(a),
};

const DENIED = 'غير مصرح لك بتنفيذ هذا الإجراء على الخامات.';

function permissionsOf(auth) {
  return {
    canViewCatalog: gates.canViewCatalog(auth),
    canManageCatalog: gates.canManageCatalog(auth),
    canViewDesignation: gates.canViewDesignation(auth),
    isAdmin: gates.isAdmin(auth),
    canViewPurchaseInvoices: gates.canViewPurchaseInvoices(auth),
    canWritePurchaseInvoices: gates.canWritePurchaseInvoices(auth),
    canReceive: gates.canReceive(auth),
    canViewStock: gates.canViewStock(auth),
    canSeeMovementPrices: gates.canSeeMovementPrices(auth),
    canSeeStockValue: gates.canSeeStockValue(auth),
    canCreatePurchaseRequest: gates.canCreatePurchaseRequest(auth),
    canReviewPurchaseRequest: gates.canReviewPurchaseRequest(auth),
    canApprovePurchaseRequest: gates.canApprovePurchaseRequest(auth),
    canViewAllPurchaseRequests: gates.canViewAllPurchaseRequests(auth),
  };
}

// ─── أرقام وكميات ────────────────────────────────────────────

function num(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : NaN;
}

function round2(value) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function fmtQty(value) {
  return Number(value || 0).toLocaleString('en-US', {
    minimumFractionDigits: 3,
    maximumFractionDigits: 3,
  });
}

function cleanText(value, max) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  return max ? text.slice(0, max) : text;
}

// ─── الكتالوج ────────────────────────────────────────────────

// مرآة MaterialService.SaveMaterialAsync (الكود يُولّد خادميًا عند الإنشاء).
function validateMaterial(body, { isNew }) {
  const name = cleanText(body?.name, 200);
  const unit = cleanText(body?.unit, 50);
  if (!name) return { error: 'اسم الخامة مطلوب.' };
  if (!unit) return { error: 'وحدة الخامة مطلوبة.' };
  let minLevel = null;
  if (body?.minLevel !== null && body?.minLevel !== undefined && body?.minLevel !== '') {
    minLevel = num(body.minLevel);
    if (!Number.isFinite(minLevel)) return { error: 'الحد الأدنى غير صحيح.' };
    if (minLevel < 0) return { error: 'الحد الأدنى لا يمكن أن يكون سالبًا.' };
  }
  const code = cleanText(body?.code, 50);
  if (!isNew && !code) return { error: 'كود الخامة مطلوب.' };
  return {
    value: {
      code,
      name,
      unit,
      minLevel,
      isActive: body?.isActive !== false && body?.isActive !== 0,
      notes: cleanText(body?.notes, 500),
    },
  };
}

// كود الخامة التالي M-0001… = أكبر لاحقة رقمية قائمة + 1.
function nextMaterialCode(codes) {
  let max = 0;
  for (const code of codes || []) {
    const text = String(code || '');
    if (text.startsWith('M-')) {
      const suffix = Number.parseInt(text.slice(2), 10);
      if (Number.isInteger(suffix) && suffix > max) max = suffix;
    }
  }
  return `M-${String(max + 1).padStart(4, '0')}`;
}

// فرع المصنع كما في بلازور: كود الفرع «3» ثم الرقم 3 ثم اسم يحمل «مصنع».
function factoryBranchId(branches) {
  const active = (branches || []).filter((b) => b.isActive !== false && b.isActive !== 0);
  const byCode = active.find((b) => String(b.branchCode ?? '').trim() === '3');
  if (byCode) return byCode.branchId;
  const byId = active.find((b) => Number(b.branchId) === 3);
  if (byId) return byId.branchId;
  const byName = active.find((b) => String(b.branchNameAr || '').includes('مصنع'));
  return byName ? byName.branchId : null;
}

// ─── المورّدون ───────────────────────────────────────────────

// مرآة CreateQuickSupplierAsync: الاسم مطلوب، الرصيد الافتتاحي
// لا يكون سالبًا، ونوعه D/C كما في نموذج الأطراف.
function validateQuickSupplier(body) {
  const partyName = cleanText(body?.partyName, 200);
  if (!partyName) return { error: 'اكتب اسم المورّد أولًا.' };
  let openingBalance = null;
  if (body?.openingBalance !== null && body?.openingBalance !== undefined && body?.openingBalance !== '') {
    openingBalance = num(body.openingBalance);
    if (!Number.isFinite(openingBalance)) return { error: 'الرصيد الافتتاحي غير صحيح.' };
    if (openingBalance < 0) {
      return { error: 'الرصيد الافتتاحي لا يكون سالبًا — حدّد نوعه مدينًا أو دائنًا.' };
    }
  }
  return {
    value: {
      partyName,
      phone: cleanText(body?.phone, 50),
      address: cleanText(body?.address, 500),
      taxNumber: cleanText(body?.taxNumber, 100),
      openingBalance,
      balanceType: openingBalance && openingBalance !== 0
        ? (body?.balanceType === 'D' ? 'D' : 'C')
        : null,
    },
  };
}

// ─── فاتورة شراء الخامات ─────────────────────────────────────

// تحقق البنود والإجماليات خادميًا كما في SaveInvoiceAsync:
// الكمية > 0، السعر ≥ 0، الإجمالي = مجموع البنود، الخصم بين
// صفر والإجمالي. materialsById: Map materialId → {name, unit, isActive}
function validateInvoiceLines(lines, materialsById, discountAmount) {
  if (!Array.isArray(lines) || lines.length === 0) {
    return { error: 'لا يمكن حفظ فاتورة دون بند واحد على الأقل.' };
  }
  const shaped = [];
  for (const raw of lines) {
    const materialId = Number(raw?.materialId);
    const material = materialsById.get(materialId);
    if (!material) return { error: 'إحدى الخامات في البنود غير موجودة.' };
    if (!material.isActive) return { error: `الخامة «${material.name}» موقوفة ولا تُشترى.` };
    const quantity = num(raw?.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0) {
      return { error: `كمية الخامة «${material.name}» يجب أن تكون أكبر من صفر.` };
    }
    const unitPrice = num(raw?.unitPrice);
    if (!Number.isFinite(unitPrice) || unitPrice < 0) {
      return { error: `سعر الخامة «${material.name}» لا يمكن أن يكون سالبًا.` };
    }
    shaped.push({
      materialId,
      quantity,
      unit: cleanText(raw?.unit, 50) || material.unit,
      unitPrice,
      lineTotal: round2(quantity * unitPrice),
      notes: cleanText(raw?.notes, 500),
      purchaseRequestAllocationId: Number(raw?.purchaseRequestAllocationId) > 0
        ? Number(raw.purchaseRequestAllocationId)
        : null,
    });
  }
  const totalAmount = round2(shaped.reduce((sum, line) => sum + line.lineTotal, 0));
  const discount = discountAmount === null || discountAmount === undefined || discountAmount === ''
    ? 0
    : num(discountAmount);
  if (!Number.isFinite(discount) || discount < 0 || discount > totalAmount) {
    return { error: 'قيمة الخصم غير صحيحة.' };
  }
  return {
    value: {
      lines: shaped,
      totalAmount,
      discountAmount: round2(discount),
      grandTotal: round2(totalAmount - discount),
    },
  };
}

// سقف طلب الشراء المعتمد كما في بلازور: كل بند جديد مرتبط
// بتوزيع معتمد، ولا يتجاوز مجموع التوزيع متبقيه، ولا مجموع
// الخامة متبقي معتمدها، مع فواتير الطلب الأخرى غير الملغاة.
// request: {requestNumber, status, warehouseId}
// requestLines: [{requestLineId, materialId, approvedQuantity}]
// allocations: [{allocationId, requestLineId, approvedQuantity}]
// priorLines: بنود فواتير أخرى غير ملغاة للطلب نفسه
// materialsById: Map materialId → {name}
function checkApprovedCap({
  request, invoiceId, warehouseId, warehouseName, lines,
  requestLines, allocations, priorLines, materialsById,
}) {
  if (request.status !== 'Approved' && request.status !== 'PartiallyApproved') {
    return `طلب الشراء ${request.requestNumber} غير معتمد الكميات بعد، فلا تُنشأ منه فاتورة.`;
  }
  if (request.warehouseId && Number(warehouseId) !== Number(request.warehouseId)) {
    return `مخزن الفاتورة يجب أن يكون مخزن طلب الشراء ${request.requestNumber} نفسه («${warehouseName || ''}»).`;
  }
  const lineById = new Map(requestLines.map((l) => [Number(l.requestLineId), l]));
  const allocById = new Map(allocations.map((a) => [Number(a.allocationId), a]));
  const approvedByMaterial = new Map();
  for (const line of requestLines) {
    const key = Number(line.materialId);
    approvedByMaterial.set(key, (approvedByMaterial.get(key) || 0) + Number(line.approvedQuantity || 0));
  }
  const alreadyByMaterial = new Map();
  const alreadyByAllocation = new Map();
  for (const prior of priorLines || []) {
    const materialKey = Number(prior.materialId);
    alreadyByMaterial.set(materialKey, (alreadyByMaterial.get(materialKey) || 0) + Number(prior.quantity || 0));
    if (prior.purchaseRequestAllocationId) {
      const allocKey = Number(prior.purchaseRequestAllocationId);
      alreadyByAllocation.set(allocKey, (alreadyByAllocation.get(allocKey) || 0) + Number(prior.quantity || 0));
    }
  }

  for (const line of lines) {
    const name = materialsById.get(line.materialId)?.name || '';
    if (line.purchaseRequestAllocationId) {
      const alloc = allocById.get(line.purchaseRequestAllocationId);
      if (!alloc || Number(lineById.get(Number(alloc.requestLineId))?.materialId) !== line.materialId) {
        return `توزيع الخامة «${name}» لا يخص طلب الشراء ${request.requestNumber}.`;
      }
    } else if (!invoiceId) {
      return `بند «${name}» في فاتورة مرتبطة بطلب ${request.requestNumber} يجب أن يرتبط بتوزيع معتمد (جوب أوردر أو مخزون عام) — اختره من «اختيار من طلب شراء معتمد».`;
    }
  }

  const byAllocation = new Map();
  for (const line of lines) {
    if (!line.purchaseRequestAllocationId) continue;
    byAllocation.set(
      line.purchaseRequestAllocationId,
      (byAllocation.get(line.purchaseRequestAllocationId) || 0) + line.quantity,
    );
  }
  for (const [allocationId, requested] of byAllocation) {
    const alloc = allocById.get(allocationId);
    const materialId = Number(lineById.get(Number(alloc.requestLineId)).materialId);
    const name = materialsById.get(materialId)?.name || '';
    const remaining = Number(alloc.approvedQuantity || 0) - (alreadyByAllocation.get(allocationId) || 0);
    if (requested > remaining + 1e-9) {
      return `كمية «${name}» لهذا التوزيع (${fmtQty(requested)}) تتجاوز المتبقي المعتمد له من طلب ${request.requestNumber} (${fmtQty(Math.max(0, remaining))}).`;
    }
  }

  const byMaterial = new Map();
  for (const line of lines) {
    byMaterial.set(line.materialId, (byMaterial.get(line.materialId) || 0) + line.quantity);
  }
  for (const [materialId, requested] of byMaterial) {
    const name = materialsById.get(materialId)?.name || '';
    const approved = approvedByMaterial.get(materialId);
    if (!approved || approved <= 0) {
      return `الخامة «${name}» غير معتمدة في طلب الشراء ${request.requestNumber} فلا تدخل فاتورته.`;
    }
    const remaining = approved - (alreadyByMaterial.get(materialId) || 0);
    if (requested > remaining + 1e-9) {
      return `كمية «${name}» (${fmtQty(requested)}) تتجاوز المتبقي المعتمد من طلب ${request.requestNumber} (${fmtQty(Math.max(0, remaining))}).`;
    }
  }
  return null;
}

function nextInvoiceNumber(lastNumber, year) {
  const prefix = `MAT-${year}-`;
  let next = 1;
  if (lastNumber && String(lastNumber).startsWith(prefix)) {
    const parsed = Number.parseInt(String(lastNumber).split('-')[2], 10);
    if (Number.isInteger(parsed)) next = parsed + 1;
  }
  return `${prefix}${String(next).padStart(5, '0')}`;
}

// ─── طلب شراء الخامات ────────────────────────────────────────

const REQUEST_STATUSES = [
  'Draft', 'PendingFactoryReview', 'PendingApproval',
  'Approved', 'PartiallyApproved', 'Rejected', 'Cancelled',
];

// تحقق بنود الطلب وتوزيعها كما في ValidateLinesAsync:
// التوزيع مجموعه = المطلوب تمامًا، وبلا توزيع = مخزون عام كامل.
// materialsById: Map materialId → {name, unit, isActive}
// jobOrderIds: Set لأوامر التنفيذ الموجودة
function validateRequestLines(body, materialsById, jobOrderIds) {
  const requestingDepartment = cleanText(body?.requestingDepartment, 150);
  if (!requestingDepartment) return { error: 'اكتب الجهة الطالبة.' };
  if (!Array.isArray(body?.lines) || body.lines.length === 0) {
    return { error: 'لا يمكن حفظ طلب دون بند واحد على الأقل.' };
  }
  const lines = [];
  for (const raw of body.lines) {
    const materialId = Number(raw?.materialId);
    const material = materialsById.get(materialId);
    if (!material) return { error: 'إحدى الخامات في البنود غير موجودة.' };
    if (!material.isActive) return { error: `الخامة «${material.name}» موقوفة ولا تُطلب.` };
    const requestedQuantity = num(raw?.requestedQuantity);
    if (!Number.isFinite(requestedQuantity) || requestedQuantity <= 0) {
      return { error: `كمية الخامة «${material.name}» يجب أن تكون أكبر من صفر.` };
    }
    let allocations = Array.isArray(raw?.allocations) ? raw.allocations : [];
    if (allocations.length === 0) allocations = [{ requestedQuantity }];
    const shapedAllocations = [];
    for (const rawAlloc of allocations) {
      const allocQty = num(rawAlloc?.requestedQuantity);
      if (!Number.isFinite(allocQty) || allocQty <= 0) {
        return { error: `كمية توزيع الخامة «${material.name}» يجب أن تكون أكبر من صفر.` };
      }
      const executionOrderId = Number(rawAlloc?.executionOrderId) > 0
        ? Number(rawAlloc.executionOrderId)
        : null;
      if (executionOrderId && !jobOrderIds.has(executionOrderId)) {
        return { error: 'أحد الجوب أوردرات الموزع عليها غير موجود.' };
      }
      shapedAllocations.push({ executionOrderId, requestedQuantity: allocQty });
    }
    const allocated = shapedAllocations.reduce((sum, a) => sum + a.requestedQuantity, 0);
    if (Math.abs(allocated - requestedQuantity) > 1e-9) {
      return {
        error: `توزيع الخامة «${material.name}» (${fmtQty(allocated)}) لا يساوي الكمية المطلوبة (${fmtQty(requestedQuantity)}).`,
      };
    }
    lines.push({
      materialId,
      requestedQuantity,
      unit: cleanText(raw?.unit, 50) || material.unit,
      notes: cleanText(raw?.notes, 500),
      allocations: shapedAllocations,
    });
  }
  return {
    value: {
      requestingDepartment,
      reason: cleanText(body?.reason, 1000),
      warehouseId: Number(body?.warehouseId) > 0 ? Number(body.warehouseId) : null,
      lines,
    },
  };
}

function nextRequestNumber(lastNumber, year) {
  const prefix = `PR-${year}-`;
  let next = 1;
  if (lastNumber && String(lastNumber).startsWith(prefix)) {
    const parsed = Number.parseInt(String(lastNumber).split('-')[2], 10);
    if (Number.isInteger(parsed)) next = parsed + 1;
  }
  return `${prefix}${String(next).padStart(4, '0')}`;
}

// اعتماد الكميات تفصيليًا كما في ApproveAsync: لكل توزيع
// 0 ≤ معتمد ≤ مطلوب (غياب القيمة = المطلوب كاملًا)، وسبب مكتوب
// للبند الذي معتمده صفر. يرجع الحالة النهائية للطلب.
// lines: [{requestLineId, materialId, requestedQuantity}]
// allocations: [{allocationId, requestLineId, requestedQuantity}]
// approval: بنود جسم الطلب [{requestLineId, rejectionReason, allocations:[{allocationId, approvedQuantity}]}]
function planApproval({ lines, allocations, approval, materialNames }) {
  const approvalLines = Array.isArray(approval) ? approval : [];
  const lineResults = [];
  const allocationResults = [];
  for (const line of lines) {
    const dtoLine = approvalLines.find(
      (l) => Number(l?.requestLineId) === Number(line.requestLineId),
    );
    if (!dtoLine) return { error: 'بيانات الاعتماد ناقصة — حدّث الصفحة وحاول مجددًا.' };
    const name = materialNames.get(Number(line.materialId)) || 'الخامة';
    let approvedTotal = 0;
    for (const alloc of allocations.filter(
      (a) => Number(a.requestLineId) === Number(line.requestLineId),
    )) {
      const dtoAlloc = (Array.isArray(dtoLine.allocations) ? dtoLine.allocations : [])
        .find((a) => Number(a?.allocationId) === Number(alloc.allocationId));
      if (!dtoAlloc) return { error: 'بيانات الاعتماد ناقصة — حدّث الصفحة وحاول مجددًا.' };
      const approved = dtoAlloc.approvedQuantity === null
        || dtoAlloc.approvedQuantity === undefined
        || dtoAlloc.approvedQuantity === ''
        ? Number(alloc.requestedQuantity)
        : num(dtoAlloc.approvedQuantity);
      if (!Number.isFinite(approved) || approved < 0 || approved > Number(alloc.requestedQuantity) + 1e-9) {
        return {
          error: `المعتمد من «${name}» يجب أن يكون بين صفر والمطلوب (${fmtQty(alloc.requestedQuantity)}).`,
        };
      }
      allocationResults.push({ allocationId: Number(alloc.allocationId), approvedQuantity: approved });
      approvedTotal += approved;
    }
    const rejectionReason = cleanText(dtoLine.rejectionReason, 500);
    if (approvedTotal === 0 && !rejectionReason) {
      return { error: `اكتب سبب رفض بند «${name}» لأن معتمده صفر.` };
    }
    lineResults.push({
      requestLineId: Number(line.requestLineId),
      approvedQuantity: approvedTotal,
      rejectionReason: approvedTotal === 0 ? rejectionReason : null,
    });
  }
  const anyApproved = lineResults.some((l) => l.approvedQuantity > 0);
  const fullyApproved = lines.every((line) => {
    const result = lineResults.find((l) => l.requestLineId === Number(line.requestLineId));
    return Math.abs(result.approvedQuantity - Number(line.requestedQuantity)) <= 1e-9;
  });
  const status = !anyApproved ? 'Rejected' : fullyApproved ? 'Approved' : 'PartiallyApproved';
  return {
    value: {
      status,
      lines: lineResults,
      allocations: allocationResults,
      rejectionReason: anyApproved
        ? null
        : lineResults.map((l) => l.rejectionReason).filter(Boolean).join('؛ '),
    },
  };
}

// رؤية طلب بعينه: أصحاب رؤية الكل، أو الطالب نفسه إن كان ممن يطلب.
function canSeeRequest(auth, request) {
  if (gates.canViewAllPurchaseRequests(auth)) return true;
  return gates.canCreatePurchaseRequest(auth)
    && String(request?.requestedBy || '').toLowerCase()
      === String(auth?.username || '').toLowerCase();
}

// ─── الإشعارات: نصوص بلازور حرفيًا، بلا أي سعر أو إجمالي ────
// كل مواصفة: {title, message, formName, relatedTable, relatedId, targets}
// والأهداف أدوار أو اسم مستخدم الطالب، تُرسل بـ createNotificationSmart.

function invoiceCreatedNotice({ invoiceId, invoiceNumber, warehouseName, actor }) {
  return {
    title: 'فاتورة شراء خامات بانتظار الاستلام',
    message: `صدرت فاتورة شراء خامات ${invoiceNumber} إلى مخزن «${warehouseName || ''}» بواسطة ${actor}. الفاتورة بانتظار الاستلام من شاشة استلام شراء الخامات.`,
    formName: 'factory/material-receipts',
    relatedTable: 'MaterialPurchaseInvoices',
    relatedId: invoiceId,
    targets: [R.factory, R.storekeeper],
  };
}

function invoiceReceivedNotice({ invoiceId, invoiceNumber, actor }) {
  return {
    title: 'تم استلام فاتورة شراء خامات',
    message: `تم استلام فاتورة شراء الخامات ${invoiceNumber} وإدخال بنودها إلى المخزن بواسطة ${actor}.`,
    formName: 'factory/material-purchases',
    relatedTable: 'MaterialPurchaseInvoices',
    relatedId: invoiceId,
    targets: [R.admin, R.accountManager],
  };
}

function requestNotice({ title, message, requestId, targets }) {
  return {
    title,
    message,
    formName: `factory/material-purchase-requests/${requestId}`,
    relatedTable: 'MaterialPurchaseRequests',
    relatedId: requestId,
    targets,
  };
}

function requestSubmittedNotices(request, actor) {
  return [requestNotice({
    title: 'طلب شراء خامات بانتظار مراجعة المصنع',
    message: `أرسلت «${request.requestingDepartment}» طلب شراء خامات ${request.requestNumber} لمراجعة صلاحية المصنع.`,
    requestId: request.requestId,
    targets: [R.factory],
  })];
}

function requestFactoryReviewNotices(request, { pass, actor }) {
  if (pass) {
    return [
      requestNotice({
        title: 'طلب شراء خامات بانتظار اعتماد الكميات',
        message: `راجع المصنع طلب شراء الخامات ${request.requestNumber} ومرّره لاعتماد الكميات تفصيليًا.`,
        requestId: request.requestId,
        targets: [R.accountManager, R.admin],
      }),
      requestNotice({
        title: 'راجع المصنع طلب شراء الخامات',
        message: `راجع المصنع طلبك ${request.requestNumber} ومرّره لاعتماد مدير الحسابات.`,
        requestId: request.requestId,
        targets: [request.requestedBy],
      }),
    ];
  }
  return [requestNotice({
    title: 'رفض المصنع طلب شراء الخامات',
    message: `رفض المصنع طلبك ${request.requestNumber}: ${request.rejectionReason}`,
    requestId: request.requestId,
    targets: [request.requestedBy],
  })];
}

function requestApprovedNotices(request, { status, actor }) {
  const title = status === 'Rejected'
    ? 'رُفضت كميات طلب شراء الخامات'
    : 'اعتُمدت كميات طلب شراء الخامات';
  return [
    requestNotice({
      title,
      message: `حسم ${actor} اعتماد كميات طلبك ${request.requestNumber}. راجع المعتمد تفصيليًا في الطلب.`,
      requestId: request.requestId,
      targets: [request.requestedBy],
    }),
    requestNotice({
      title,
      message: `حُسم اعتماد كميات طلب شراء الخامات ${request.requestNumber} — يمكن إنشاء فاتورة الشراء بسقف المعتمد.`,
      requestId: request.requestId,
      targets: [R.factory],
    }),
  ];
}

function requestRejectedNotices(request) {
  return [requestNotice({
    title: 'رُفض طلب شراء الخامات',
    message: `رُفض طلبك ${request.requestNumber}: ${request.rejectionReason}`,
    requestId: request.requestId,
    targets: [request.requestedBy],
  })];
}

// إشعار الطالب لا يذهب لفاعل الإجراء نفسه (بلازور NotifyRequesterAsync).
function dropSelfNotices(notices, actor) {
  return (notices || []).filter(
    (notice) => !(notice.targets.length === 1
      && String(notice.targets[0]).toLowerCase() === String(actor || '').toLowerCase()
      && ![R.factory, R.admin, R.accountManager, R.storekeeper].includes(notice.targets[0])),
  );
}

module.exports = {
  gates,
  DENIED,
  permissionsOf,
  num,
  round2,
  cleanText,
  validateMaterial,
  nextMaterialCode,
  factoryBranchId,
  validateQuickSupplier,
  validateInvoiceLines,
  checkApprovedCap,
  nextInvoiceNumber,
  REQUEST_STATUSES,
  validateRequestLines,
  nextRequestNumber,
  planApproval,
  canSeeRequest,
  invoiceCreatedNotice,
  invoiceReceivedNotice,
  requestSubmittedNotices,
  requestFactoryReviewNotices,
  requestApprovedNotices,
  requestRejectedNotices,
  dropSelfNotices,
};
