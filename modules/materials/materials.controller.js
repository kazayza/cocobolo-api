// ============================================================
// خامات المصنع — متحكم مرآة بلازور (301b3e9).
// كل بوابة تُفحص قبل أي استعلام: من لا يحق له يرجع 403 بلا
// أي بيانات، فالمعرض والمبيعات لا يريان فاتورة ولا سعرًا ولا
// بندًا ولا إجماليًا على أي سطح هنا. الإشعارات عبر
// createNotificationSmart بنصوص بلازور حرفيًا وبلا أسعار.
// ============================================================

const { connectDB } = require('../../core/database');
const notifications = require('../notifications/notifications.queries');
const logic = require('./materials.logic');
const queries = require('./materials.queries');

const { gates } = logic;

function fail(res, status, message) {
  return res.status(status).json({ success: false, message });
}

function ok(res, data, message = 'تمت العملية بنجاح', status = 200) {
  return res.status(status).json({ success: true, message, ...data });
}

function positiveInt(value) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function actor(req) {
  return req.auth?.username || 'System';
}

// فشل إشعار لا يُسقط الإجراء نفسه أبدًا (كما في بلازور).
async function sendNotices(notices, createdBy) {
  for (const notice of logic.dropSelfNotices(notices, createdBy)) {
    for (const target of notice.targets || []) {
      try {
        await notifications.createNotificationSmart({
          title: notice.title,
          message: notice.message,
          createdBy,
          formName: notice.formName,
          relatedTable: notice.relatedTable,
          relatedId: notice.relatedId,
        }, target);
      } catch (err) {
        console.error('materials notification:', err.message);
      }
    }
  }
}

function guard(res, allowed) {
  if (allowed) return true;
  fail(res, 403, logic.DENIED);
  return false;
}

// ─── لوحة خامات المصنع ───────────────────────────────────────

async function summary(req, res) {
  try {
    if (!guard(res, gates.canViewDashboard(req.auth))) return undefined;
    const pool = await connectDB();
    const counts = await queries.dashboardCounts(pool);
    const canSeeInvoices = gates.canViewPurchaseInvoices(req.auth);
    return ok(res, {
      summary: {
        activeMaterials: counts.activeMaterials,
        designatedWarehouses: counts.designatedWarehouses,
        lowStockCount: counts.lowStockCount,
        pendingReceipts: counts.pendingReceipts,
        pendingFactoryReview: counts.pendingFactoryReview,
        pendingApproval: counts.pendingApproval,
        approvedWithRemaining: counts.approvedWithRemaining,
        // مال المشتريات لمن يرى الفواتير فقط، وقيمة المخزون
        // للأدمن ومدير الحسابات والمحاسب فقط — لغيرهم null فلا تُرسم.
        monthPurchasesTotal: canSeeInvoices ? Number(counts.monthPurchasesTotal) : null,
        monthPurchasesCount: canSeeInvoices ? counts.monthPurchasesCount : null,
        stockValue: gates.canSeeStockValue(req.auth)
          ? await queries.totalStockValue(pool)
          : null,
      },
      permissions: logic.permissionsOf(req.auth),
    });
  } catch (err) {
    console.error('materials summary:', err.message);
    return fail(res, 500, 'تعذر تحميل لوحة خامات المصنع.');
  }
}

// ─── الكتالوج ────────────────────────────────────────────────

async function listCatalog(req, res) {
  try {
    if (!guard(res, gates.canViewCatalog(req.auth))) return undefined;
    const pool = await connectDB();
    const materials = await queries.listMaterials(pool, {
      search: req.query.search || null,
      activeOnly: req.query.activeOnly === '1' || req.query.activeOnly === 'true',
    });
    return ok(res, { materials, permissions: logic.permissionsOf(req.auth) });
  } catch (err) {
    console.error('materials catalog:', err.message);
    return fail(res, 500, 'تعذر تحميل كتالوج الخامات.');
  }
}

async function createMaterial(req, res) {
  try {
    if (!guard(res, gates.canManageCatalog(req.auth))) return undefined;
    const { error, value } = logic.validateMaterial(req.body, { isNew: true });
    if (error) return fail(res, 400, error);
    const pool = await connectDB();
    const code = logic.nextMaterialCode(await queries.materialCodes(pool));
    const materialId = await queries.insertMaterial(pool, {
      ...value, code, createdBy: actor(req),
    });
    return ok(res, { materialId, code }, 'تمت إضافة الخامة بنجاح.', 201);
  } catch (err) {
    console.error('materials create:', err.message);
    return fail(res, 500, 'تعذر إضافة الخامة.');
  }
}

async function updateMaterial(req, res) {
  try {
    if (!guard(res, gates.canManageCatalog(req.auth))) return undefined;
    const materialId = positiveInt(req.params.materialId);
    if (!materialId) return fail(res, 400, 'معرف الخامة غير صحيح.');
    const { error, value } = logic.validateMaterial(req.body, { isNew: false });
    if (error) return fail(res, 400, error);
    const pool = await connectDB();
    const duplicate = await queries.materialByCode(pool, value.code, materialId);
    if (duplicate) return fail(res, 400, 'كود الخامة مستخدم من قبل. اختر كودًا آخر.');
    const updated = await queries.updateMaterial(pool, materialId, value);
    if (!updated) return fail(res, 404, 'الخامة غير موجودة.');
    return ok(res, { materialId }, 'تم حفظ تعديلات الخامة بنجاح.');
  } catch (err) {
    console.error('materials update:', err.message);
    return fail(res, 500, 'تعذر حفظ تعديلات الخامة.');
  }
}

// ─── مخازن الخامات ───────────────────────────────────────────

async function listWarehouses(req, res) {
  try {
    const allowed = gates.canViewCatalog(req.auth)
      || gates.canReceive(req.auth)
      || gates.canWritePurchaseInvoices(req.auth)
      || gates.canCreatePurchaseRequest(req.auth);
    if (!guard(res, allowed)) return undefined;
    const pool = await connectDB();
    const warehouses = await queries.designatedWarehouses(pool);
    return ok(res, { warehouses });
  } catch (err) {
    console.error('materials warehouses:', err.message);
    return fail(res, 500, 'تعذر تحميل مخازن الخامات.');
  }
}

async function listFactoryWarehouses(req, res) {
  try {
    if (!guard(res, gates.canViewDesignation(req.auth))) return undefined;
    const pool = await connectDB();
    const branchId = logic.factoryBranchId(await queries.branches(pool));
    const warehouses = branchId ? await queries.factoryWarehouses(pool, branchId) : [];
    return ok(res, { warehouses, permissions: logic.permissionsOf(req.auth) });
  } catch (err) {
    console.error('materials factory warehouses:', err.message);
    return fail(res, 500, 'تعذر تحميل مخازن فرع المصنع.');
  }
}

async function designateWarehouse(req, res) {
  try {
    if (!guard(res, gates.isAdmin(req.auth))) return undefined;
    const warehouseId = positiveInt(req.params.warehouseId);
    if (!warehouseId) return fail(res, 400, 'معرف المخزن غير صحيح.');
    const pool = await connectDB();
    const warehouse = await queries.warehouseById(pool, warehouseId);
    if (!warehouse) return fail(res, 404, 'المخزن غير موجود.');
    const branchId = logic.factoryBranchId(await queries.branches(pool));
    if (!branchId || Number(warehouse.branchId) !== Number(branchId)) {
      return fail(res, 400, 'لا يجوز تعيين إلا مخزنًا على فرع المصنع.');
    }
    if (await queries.isDesignatedWarehouse(pool, warehouseId)) {
      return fail(res, 400, 'هذا المخزن معيّن مخزن خامات من قبل.');
    }
    await queries.designateWarehouse(pool, warehouseId, actor(req));
    return ok(res, { warehouseId }, 'تم تعيين المخزن مخزن خامات بنجاح.');
  } catch (err) {
    console.error('materials designate:', err.message);
    return fail(res, 500, 'تعذر تعيين المخزن.');
  }
}

async function undesignateWarehouse(req, res) {
  try {
    if (!guard(res, gates.isAdmin(req.auth))) return undefined;
    const warehouseId = positiveInt(req.params.warehouseId);
    if (!warehouseId) return fail(res, 400, 'معرف المخزن غير صحيح.');
    const pool = await connectDB();
    if (!(await queries.isDesignatedWarehouse(pool, warehouseId))) {
      return fail(res, 400, 'هذا المخزن غير معيّن مخزن خامات.');
    }
    const blocked = await queries.undesignateWarehouse(pool, warehouseId);
    if (blocked === 'balance') {
      return fail(res, 400, 'لا يجوز إلغاء تعيين مخزن له رصيد خامات غير صفري.');
    }
    if (blocked === 'movements') {
      return fail(res, 400, 'لا يجوز إلغاء تعيين مخزن له حركات خامات.');
    }
    return ok(res, { warehouseId }, 'تم إلغاء تعيين المخزن بنجاح.');
  } catch (err) {
    console.error('materials undesignate:', err.message);
    return fail(res, 500, 'تعذر إلغاء تعيين المخزن.');
  }
}

// ─── الأرصدة والحركات ────────────────────────────────────────

async function stock(req, res) {
  try {
    if (!guard(res, gates.canViewStock(req.auth))) return undefined;
    const warehouseId = positiveInt(req.params.warehouseId);
    if (!warehouseId) return fail(res, 400, 'معرف المخزن غير صحيح.');
    const pool = await connectDB();
    if (!(await queries.isDesignatedWarehouse(pool, warehouseId))) {
      return fail(res, 404, 'المخزن ليس مخزن خامات معيّنًا.');
    }
    const [levels, movements] = await Promise.all([
      queries.stockLevels(pool, warehouseId),
      queries.stockMovements(pool, warehouseId, {
        includePrices: gates.canSeeMovementPrices(req.auth),
      }),
    ]);
    return ok(res, {
      levels,
      movements,
      stockValue: gates.canSeeStockValue(req.auth)
        ? await queries.totalStockValue(pool)
        : null,
      permissions: logic.permissionsOf(req.auth),
    });
  } catch (err) {
    console.error('materials stock:', err.message);
    return fail(res, 500, 'تعذر تحميل أرصدة الخامات وحركاتها.');
  }
}

// ─── المورّدون ───────────────────────────────────────────────

async function searchSuppliers(req, res) {
  try {
    // منتقي فاتورة الشراء: بوابة كتابة الفاتورة نفسها كما في بلازور.
    if (!guard(res, gates.canWritePurchaseInvoices(req.auth))) return undefined;
    const pool = await connectDB();
    const suppliers = await queries.searchSuppliers(pool, {
      search: req.query.search || null,
    });
    return ok(res, { suppliers });
  } catch (err) {
    console.error('materials suppliers:', err.message);
    return fail(res, 500, 'تعذر البحث عن المورّدين.');
  }
}

async function createQuickSupplier(req, res) {
  try {
    if (!guard(res, gates.canWritePurchaseInvoices(req.auth))) return undefined;
    const { error, value } = logic.validateQuickSupplier(req.body);
    if (error) return fail(res, 400, error);
    const pool = await connectDB();
    if (value.phone) {
      const duplicate = await queries.partyByPhone(pool, value.phone);
      if (duplicate) {
        return fail(
          res, 400,
          `رقم الهاتف مسجل أصلًا باسم «${duplicate.partyName}» — اختره من البحث بدل إنشاء مورد مكرر.`,
        );
      }
    }
    const typeIds = await queries.supplierTypeIds(pool);
    if (!typeIds.length) {
      return fail(res, 400, 'لا يوجد نوع طرف «مورد» معرف في النظام — عرّفه أولًا من البيانات الأساسية.');
    }
    const partyId = await queries.insertQuickSupplier(pool, value, typeIds[0], actor(req));
    return ok(res, {
      supplier: { partyId, partyName: value.partyName, phone: value.phone },
    }, `أُضيف المورّد «${value.partyName}» واختير في الفاتورة.`, 201);
  } catch (err) {
    console.error('materials quick supplier:', err.message);
    return fail(res, 500, 'تعذر إضافة المورّد.');
  }
}

async function lastPrice(req, res) {
  try {
    if (!guard(res, gates.canViewPurchaseInvoices(req.auth))) return undefined;
    const materialId = positiveInt(req.params.materialId);
    if (!materialId) return fail(res, 400, 'معرف الخامة غير صحيح.');
    const pool = await connectDB();
    const prices = await queries.lastPurchasePrices(pool, [materialId]);
    return ok(res, {
      materialId,
      lastPurchasePrice: prices.has(materialId) ? prices.get(materialId) : null,
    });
  } catch (err) {
    console.error('materials last price:', err.message);
    return fail(res, 500, 'تعذر جلب آخر سعر شراء.');
  }
}

// ─── فواتير شراء الخامات ─────────────────────────────────────

async function listInvoices(req, res) {
  try {
    if (!guard(res, gates.canViewPurchaseInvoices(req.auth))) return undefined;
    const pool = await connectDB();
    const invoices = await queries.listInvoices(pool, {
      from: req.query.from || null,
      to: req.query.to || null,
      partyId: positiveInt(req.query.partyId),
      isReceived: req.query.received === undefined
        ? null
        : (req.query.received === '1' || req.query.received === 'true'),
      search: req.query.search || null,
    });
    return ok(res, { invoices, permissions: logic.permissionsOf(req.auth) });
  } catch (err) {
    console.error('materials invoices:', err.message);
    return fail(res, 500, 'تعذر تحميل فواتير شراء الخامات.');
  }
}

async function getInvoice(req, res) {
  try {
    if (!guard(res, gates.canViewPurchaseInvoices(req.auth))) return undefined;
    const invoiceId = positiveInt(req.params.invoiceId);
    if (!invoiceId) return fail(res, 400, 'معرف الفاتورة غير صحيح.');
    const pool = await connectDB();
    const invoice = await queries.invoiceById(pool, invoiceId);
    if (!invoice) return fail(res, 404, 'الفاتورة غير موجودة.');
    return ok(res, { invoice, permissions: logic.permissionsOf(req.auth) });
  } catch (err) {
    console.error('materials invoice:', err.message);
    return fail(res, 500, 'تعذر تحميل فاتورة شراء الخامات.');
  }
}

async function nextInvoiceNumber(req, res) {
  try {
    if (!guard(res, gates.canWritePurchaseInvoices(req.auth))) return undefined;
    const pool = await connectDB();
    const year = new Date().getFullYear();
    const invoiceNumber = logic.nextInvoiceNumber(
      await queries.lastInvoiceNumber(pool, year), year,
    );
    return ok(res, { invoiceNumber });
  } catch (err) {
    console.error('materials next number:', err.message);
    return fail(res, 500, 'تعذر توليد رقم الفاتورة.');
  }
}

// حفظ فاتورة (إنشاء أو تعديل) بفحوص بلازور كلها خادميًا.
async function saveInvoice(req, res, invoiceId) {
  if (!guard(res, gates.canWritePurchaseInvoices(req.auth))) return undefined;
  const body = req.body || {};
  const partyId = positiveInt(body.partyId);
  if (!partyId) return fail(res, 400, 'اختر المورّد أولًا.');
  const warehouseId = positiveInt(body.warehouseId);
  if (!warehouseId) return fail(res, 400, 'اختر مخزن الخامات الوجهة أولًا.');

  const pool = await connectDB();
  if (!(await queries.isActiveSupplier(pool, partyId))) {
    return fail(res, 400, 'المورّد غير موجود أو غير نشط أو ليس من نوع مورد.');
  }
  if (!(await queries.isDesignatedWarehouse(pool, warehouseId))) {
    return fail(res, 400, 'مخزن الوجهة ليس مخزن خامات معيّنًا.');
  }

  const rawLines = Array.isArray(body.lines) ? body.lines : [];
  const materialIds = [...new Set(rawLines.map((line) => Number(line?.materialId)).filter(Boolean))];
  const materialsById = await queries.materialsByIds(pool, materialIds);
  const { error, value } = logic.validateInvoiceLines(
    rawLines, materialsById, body.discountAmount,
  );
  if (error) return fail(res, 400, error);

  const purchaseRequestId = positiveInt(body.purchaseRequestId);
  if (purchaseRequestId) {
    const request = await queries.requestHeader(pool, purchaseRequestId);
    if (!request) return fail(res, 400, 'طلب شراء الخامات المرتبط غير موجود.');
    const { lines: requestLines, allocations } = await queries
      .requestLinesAndAllocations(pool, purchaseRequestId);
    const priorLines = await queries.priorInvoiceLines(pool, purchaseRequestId, invoiceId);
    const warehouse = request.warehouseId
      ? await queries.warehouseById(pool, request.warehouseId)
      : null;
    const capError = logic.checkApprovedCap({
      request,
      invoiceId,
      warehouseId,
      warehouseName: warehouse?.warehouseName,
      lines: value.lines,
      requestLines,
      allocations,
      priorLines,
      materialsById,
    });
    if (capError) return fail(res, 400, capError);
  } else {
    // شراء مباشر دون طلب: مسموح، لكن بلا ربط توزيع يتيم.
    for (const line of value.lines) line.purchaseRequestAllocationId = null;
  }

  const header = {
    partyId,
    warehouseId,
    invoiceDate: body.invoiceDate ? new Date(body.invoiceDate) : new Date(),
    supplierInvoiceNumber: logic.cleanText(body.supplierInvoiceNumber, 100),
    dueDate: body.dueDate ? new Date(body.dueDate) : null,
    totalAmount: value.totalAmount,
    discountAmount: value.discountAmount,
    grandTotal: value.grandTotal,
    notes: logic.cleanText(body.notes, 500),
    purchaseRequestId,
  };
  if (Number.isNaN(header.invoiceDate.getTime())) {
    return fail(res, 400, 'تاريخ الفاتورة غير صحيح.');
  }
  if (header.dueDate && Number.isNaN(header.dueDate.getTime())) {
    return fail(res, 400, 'تاريخ الاستحقاق غير صحيح.');
  }

  if (!invoiceId) {
    const year = new Date().getFullYear();
    header.invoiceNumber = logic.nextInvoiceNumber(
      await queries.lastInvoiceNumber(pool, year), year,
    );
    const createdId = await queries.createInvoice(pool, header, value.lines, actor(req));
    const warehouse = await queries.warehouseById(pool, warehouseId);
    await sendNotices([logic.invoiceCreatedNotice({
      invoiceId: createdId,
      invoiceNumber: header.invoiceNumber,
      warehouseName: warehouse?.warehouseName,
      actor: actor(req),
    })], actor(req));
    return ok(res, {
      invoiceId: createdId, invoiceNumber: header.invoiceNumber,
    }, `تم إنشاء فاتورة شراء الخامات ${header.invoiceNumber} بنجاح.`, 201);
  }

  const existing = await queries.invoiceById(pool, invoiceId);
  if (!existing) return fail(res, 404, 'الفاتورة غير موجودة.');
  if (existing.isReceived) return fail(res, 400, 'لا يمكن تعديل فاتورة مستلَمة.');
  if (existing.status === 'Cancelled') return fail(res, 400, 'لا يمكن تعديل فاتورة ملغاة.');
  const updated = await queries.updateInvoice(
    pool, invoiceId, header, value.lines, actor(req),
  );
  if (!updated) return fail(res, 400, 'حُسمت هذه الفاتورة من قبل ولا تُعدَّل الآن.');
  return ok(res, {
    invoiceId, invoiceNumber: existing.invoiceNumber,
  }, `تم حفظ تعديلات الفاتورة ${existing.invoiceNumber} بنجاح.`);
}

async function createInvoice(req, res) {
  try {
    return await saveInvoice(req, res, null);
  } catch (err) {
    console.error('materials create invoice:', err.message);
    return fail(res, 500, 'تعذر إنشاء فاتورة شراء الخامات.');
  }
}

async function updateInvoice(req, res) {
  try {
    const invoiceId = positiveInt(req.params.invoiceId);
    if (!invoiceId) return fail(res, 400, 'معرف الفاتورة غير صحيح.');
    return await saveInvoice(req, res, invoiceId);
  } catch (err) {
    console.error('materials update invoice:', err.message);
    return fail(res, 500, 'تعذر حفظ تعديلات الفاتورة.');
  }
}

async function cancelInvoice(req, res) {
  try {
    if (!guard(res, gates.canWritePurchaseInvoices(req.auth))) return undefined;
    const invoiceId = positiveInt(req.params.invoiceId);
    if (!invoiceId) return fail(res, 400, 'معرف الفاتورة غير صحيح.');
    const pool = await connectDB();
    const invoice = await queries.invoiceById(pool, invoiceId);
    if (!invoice) return fail(res, 404, 'الفاتورة غير موجودة.');
    if (invoice.isReceived) return fail(res, 400, 'لا يمكن إلغاء فاتورة مستلَمة.');
    if (invoice.status === 'Cancelled') return fail(res, 400, 'هذه الفاتورة ملغاة من قبل.');
    const cancelled = await queries.cancelInvoice(pool, invoiceId, actor(req));
    if (!cancelled) return fail(res, 400, 'حُسمت هذه الفاتورة من قبل ولا تُلغى الآن.');
    return ok(res, { invoiceId }, `تم إلغاء الفاتورة ${invoice.invoiceNumber}.`);
  } catch (err) {
    console.error('materials cancel invoice:', err.message);
    return fail(res, 500, 'تعذر إلغاء الفاتورة.');
  }
}

// ─── الاستلام (كميات فقط) ────────────────────────────────────

async function listReceipts(req, res) {
  try {
    if (!guard(res, gates.canReceive(req.auth))) return undefined;
    const pool = await connectDB();
    const receipts = await queries.pendingReceipts(pool);
    return ok(res, { receipts, permissions: logic.permissionsOf(req.auth) });
  } catch (err) {
    console.error('materials receipts:', err.message);
    return fail(res, 500, 'تعذر تحميل فواتير بانتظار الاستلام.');
  }
}

async function getReceipt(req, res) {
  try {
    if (!guard(res, gates.canReceive(req.auth))) return undefined;
    const invoiceId = positiveInt(req.params.invoiceId);
    if (!invoiceId) return fail(res, 400, 'معرف الفاتورة غير صحيح.');
    const pool = await connectDB();
    const receipt = await queries.receiptById(pool, invoiceId);
    if (!receipt) return fail(res, 404, 'فاتورة شراء الخامات غير موجودة أو حُسمت.');
    return ok(res, { receipt });
  } catch (err) {
    console.error('materials receipt:', err.message);
    return fail(res, 500, 'تعذر تحميل فاتورة الاستلام.');
  }
}

async function receiveInvoice(req, res) {
  try {
    if (!guard(res, gates.canReceive(req.auth))) return undefined;
    const invoiceId = positiveInt(req.params.invoiceId);
    if (!invoiceId) return fail(res, 400, 'معرف الفاتورة غير صحيح.');
    const pool = await connectDB();
    const invoice = await queries.invoiceById(pool, invoiceId);
    if (!invoice) return fail(res, 404, 'فاتورة شراء الخامات غير موجودة.');
    if (invoice.status === 'Cancelled') return fail(res, 400, 'لا يمكن استلام فاتورة ملغاة.');
    if (invoice.isReceived) return fail(res, 400, 'تم استلام هذه الفاتورة بالفعل.');
    if (!invoice.lines.length) {
      return fail(res, 400, 'هذه الفاتورة بلا بنود ولا يمكن استلامها.');
    }
    const warehouse = await queries.warehouseById(pool, invoice.warehouseId);
    const notes = logic.cleanText(req.body?.notes, 500);
    const received = await queries.receiveInvoice(pool, {
      invoiceId,
      warehouseId: invoice.warehouseId,
      accountingBranchId: invoice.accountingBranchId ?? warehouse?.branchId ?? null,
    }, invoice.lines, actor(req), notes);
    if (!received) return fail(res, 400, 'تم استلام هذه الفاتورة بالفعل أو أُلغيت.');
    await sendNotices([logic.invoiceReceivedNotice({
      invoiceId, invoiceNumber: invoice.invoiceNumber, actor: actor(req),
    })], actor(req));
    return ok(res, { invoiceId },
      `تم استلام الفاتورة ${invoice.invoiceNumber} وإدخال الخامات إلى المخزن بنجاح.`);
  } catch (err) {
    console.error('materials receive:', err.message);
    return fail(res, 500, 'تعذر إتمام الاستلام.');
  }
}

// ─── طلبات شراء الخامات ──────────────────────────────────────

async function listRequests(req, res) {
  try {
    const allowed = gates.canCreatePurchaseRequest(req.auth)
      || gates.canViewAllPurchaseRequests(req.auth);
    if (!guard(res, allowed)) return undefined;
    const status = logic.REQUEST_STATUSES.includes(req.query.status)
      ? req.query.status
      : null;
    const pool = await connectDB();
    const requests = await queries.listRequests(pool, {
      status,
      // الطالب يرى طلبه فقط — مسؤول الإنتاج وغيره على حد سواء.
      requestedBy: gates.canViewAllPurchaseRequests(req.auth) ? null : actor(req),
    });
    return ok(res, { requests, permissions: logic.permissionsOf(req.auth) });
  } catch (err) {
    console.error('materials requests:', err.message);
    return fail(res, 500, 'تعذر تحميل طلبات شراء الخامات.');
  }
}

async function getRequest(req, res) {
  try {
    const requestId = positiveInt(req.params.requestId);
    if (!requestId) return fail(res, 400, 'معرف الطلب غير صحيح.');
    const pool = await connectDB();
    const request = await queries.requestDetail(pool, requestId);
    if (!request || !logic.canSeeRequest(req.auth, request)) {
      return fail(res, 404, 'طلب الشراء غير موجود.');
    }
    return ok(res, { request, permissions: logic.permissionsOf(req.auth) });
  } catch (err) {
    console.error('materials request:', err.message);
    return fail(res, 500, 'تعذر تحميل طلب شراء الخامات.');
  }
}

async function requestOptions(req, res) {
  try {
    const allowed = gates.canCreatePurchaseRequest(req.auth)
      || gates.canViewAllPurchaseRequests(req.auth);
    if (!guard(res, allowed)) return undefined;
    const pool = await connectDB();
    const options = await queries.requestOptions(pool);
    return ok(res, { ...options, permissions: logic.permissionsOf(req.auth) });
  } catch (err) {
    console.error('materials request options:', err.message);
    return fail(res, 500, 'تعذر تحميل خيارات طلب الشراء.');
  }
}

async function saveRequest(req, res, requestId) {
  const pool = await connectDB();
  let existing = null;
  if (requestId) {
    existing = await queries.requestHeader(pool, requestId);
    if (!existing) return fail(res, 404, 'طلب الشراء غير موجود.');
    const ownerDraft = existing.status === 'Draft'
      && String(existing.requestedBy).toLowerCase() === actor(req).toLowerCase()
      && gates.canCreatePurchaseRequest(req.auth);
    const factoryReview = existing.status === 'PendingFactoryReview'
      && gates.canReviewPurchaseRequest(req.auth);
    if (!ownerDraft && !factoryReview) {
      return fail(res, 403, 'لا يمكن تعديل الطلب في حالته الحالية أو بصلاحيتك.');
    }
  } else if (!guard(res, gates.canCreatePurchaseRequest(req.auth))) {
    return undefined;
  }

  const body = req.body || {};
  const rawLines = Array.isArray(body.lines) ? body.lines : [];
  const materialIds = [...new Set(rawLines.map((line) => Number(line?.materialId)).filter(Boolean))];
  const materialsById = await queries.materialsByIds(pool, materialIds);
  const jobOrderIds = [...new Set(rawLines
    .flatMap((line) => (Array.isArray(line?.allocations) ? line.allocations : []))
    .map((alloc) => Number(alloc?.executionOrderId))
    .filter(Boolean))];
  const existingJobs = await queries.existingJobOrderIds(pool, jobOrderIds);
  const { error, value } = logic.validateRequestLines(body, materialsById, existingJobs);
  if (error) return fail(res, 400, error);
  if (value.warehouseId
    && !(await queries.isDesignatedWarehouse(pool, value.warehouseId))) {
    return fail(res, 400, 'مخزن الوجهة ليس مخزن خامات معيّنًا.');
  }

  const year = new Date().getFullYear();
  const requestNumber = existing
    ? existing.requestNumber
    : logic.nextRequestNumber(await queries.lastRequestNumber(pool, year), year);
  const savedId = await queries.saveRequest(pool, {
    requestId,
    requestNumber,
    header: value,
    lines: value.lines,
    actor: actor(req),
  });
  return ok(res, { requestId: savedId, requestNumber },
    `تم حفظ طلب شراء الخامات ${requestNumber}.`, requestId ? 200 : 201);
}

async function createRequest(req, res) {
  try {
    return await saveRequest(req, res, null);
  } catch (err) {
    console.error('materials create request:', err.message);
    return fail(res, 500, 'تعذر حفظ الطلب.');
  }
}

async function updateRequest(req, res) {
  try {
    const requestId = positiveInt(req.params.requestId);
    if (!requestId) return fail(res, 400, 'معرف الطلب غير صحيح.');
    return await saveRequest(req, res, requestId);
  } catch (err) {
    console.error('materials update request:', err.message);
    return fail(res, 500, 'تعذر حفظ الطلب.');
  }
}

async function submitRequest(req, res) {
  try {
    const requestId = positiveInt(req.params.requestId);
    if (!requestId) return fail(res, 400, 'معرف الطلب غير صحيح.');
    const pool = await connectDB();
    const request = await queries.requestHeader(pool, requestId);
    if (!request) return fail(res, 404, 'طلب الشراء غير موجود.');
    if (!gates.canCreatePurchaseRequest(req.auth)
      || String(request.requestedBy).toLowerCase() !== actor(req).toLowerCase()) {
      return fail(res, 403, logic.DENIED);
    }
    if (request.status !== 'Draft') return fail(res, 400, 'الطلب مرسل من قبل أو ليس مسودة.');
    const { lines } = await queries.requestLinesAndAllocations(pool, requestId);
    if (!lines.length) return fail(res, 400, 'لا يمكن إرسال طلب دون بنود.');
    await queries.updateRequestStatus(pool, requestId, {
      status: 'PendingFactoryReview', submittedAtNow: true,
    });
    await sendNotices(logic.requestSubmittedNotices(request, actor(req)), actor(req));
    return ok(res, { requestId },
      `أُرسل الطلب ${request.requestNumber} إلى صلاحية المصنع للمراجعة.`);
  } catch (err) {
    console.error('materials submit request:', err.message);
    return fail(res, 500, 'تعذر إرسال الطلب.');
  }
}

async function factoryReviewRequest(req, res) {
  try {
    if (!guard(res, gates.canReviewPurchaseRequest(req.auth))) return undefined;
    const requestId = positiveInt(req.params.requestId);
    if (!requestId) return fail(res, 400, 'معرف الطلب غير صحيح.');
    const pass = req.body?.pass === true;
    const note = logic.cleanText(req.body?.note, 1000);
    const pool = await connectDB();
    const request = await queries.requestHeader(pool, requestId);
    if (!request) return fail(res, 404, 'طلب الشراء غير موجود.');
    if (request.status !== 'PendingFactoryReview') {
      return fail(res, 400, 'الطلب ليس بانتظار مراجعة المصنع.');
    }
    if (!pass && !note) return fail(res, 400, 'اكتب سبب رفض المصنع للطلب.');
    await queries.updateRequestStatus(pool, requestId, {
      status: pass ? 'PendingApproval' : 'Rejected',
      factoryReviewedBy: actor(req),
      factoryReviewedAtNow: true,
      factoryReviewNote: note,
      ...(pass ? {} : { rejectionReason: note }),
    });
    await sendNotices(logic.requestFactoryReviewNotices(
      { ...request, rejectionReason: note }, { pass, actor: actor(req) },
    ), actor(req));
    return ok(res, { requestId }, pass
      ? `مُرّر الطلب ${request.requestNumber} لاعتماد مدير الحسابات.`
      : `رُفض الطلب ${request.requestNumber} بسبب مكتوب.`);
  } catch (err) {
    console.error('materials factory review:', err.message);
    return fail(res, 500, 'تعذر مراجعة الطلب.');
  }
}

async function approveRequest(req, res) {
  try {
    if (!guard(res, gates.canApprovePurchaseRequest(req.auth))) return undefined;
    const requestId = positiveInt(req.params.requestId);
    if (!requestId) return fail(res, 400, 'معرف الطلب غير صحيح.');
    const pool = await connectDB();
    const request = await queries.requestHeader(pool, requestId);
    if (!request) return fail(res, 404, 'طلب الشراء غير موجود.');
    if (request.status !== 'PendingApproval') {
      return fail(res, 400, 'الطلب ليس بانتظار اعتماد الكميات.');
    }
    const { lines, allocations } = await queries
      .requestLinesAndAllocations(pool, requestId);
    const materialNames = new Map(lines.map(
      (line) => [Number(line.materialId), line.materialName],
    ));
    const { error, value: plan } = logic.planApproval({
      lines, allocations, approval: req.body?.lines, materialNames,
    });
    if (error) return fail(res, 400, error);
    await queries.applyApproval(pool, requestId, plan, actor(req));
    await sendNotices(logic.requestApprovedNotices(request, {
      status: plan.status, actor: actor(req),
    }), actor(req));
    return ok(res, { requestId, status: plan.status }, plan.status === 'Rejected'
      ? `رُفضت كل بنود الطلب ${request.requestNumber} بأسباب مكتوبة.`
      : `اعتُمدت كميات الطلب ${request.requestNumber} تفصيليًا.`);
  } catch (err) {
    console.error('materials approve request:', err.message);
    return fail(res, 500, 'تعذر اعتماد كميات الطلب.');
  }
}

async function rejectRequest(req, res) {
  try {
    if (!guard(res, gates.canApprovePurchaseRequest(req.auth))) return undefined;
    const requestId = positiveInt(req.params.requestId);
    if (!requestId) return fail(res, 400, 'معرف الطلب غير صحيح.');
    const reason = logic.cleanText(req.body?.reason, 1000);
    if (!reason) return fail(res, 400, 'اكتب سبب رفض الطلب.');
    const pool = await connectDB();
    const request = await queries.requestHeader(pool, requestId);
    if (!request) return fail(res, 404, 'طلب الشراء غير موجود.');
    if (request.status !== 'PendingApproval') {
      return fail(res, 400, 'الطلب ليس بانتظار اعتماد الكميات.');
    }
    await queries.rejectRequestWhole(pool, requestId, reason, actor(req));
    await sendNotices(logic.requestRejectedNotices(
      { ...request, rejectionReason: reason },
    ), actor(req));
    return ok(res, { requestId }, `رُفض الطلب ${request.requestNumber} بسبب مكتوب.`);
  } catch (err) {
    console.error('materials reject request:', err.message);
    return fail(res, 500, 'تعذر رفض الطلب.');
  }
}

async function cancelRequest(req, res) {
  try {
    const requestId = positiveInt(req.params.requestId);
    if (!requestId) return fail(res, 400, 'معرف الطلب غير صحيح.');
    const pool = await connectDB();
    const request = await queries.requestHeader(pool, requestId);
    if (!request) return fail(res, 404, 'طلب الشراء غير موجود.');
    const owner = String(request.requestedBy).toLowerCase() === actor(req).toLowerCase();
    if (!owner && !gates.isAdmin(req.auth)) return fail(res, 403, logic.DENIED);
    if (['Approved', 'PartiallyApproved', 'Rejected', 'Cancelled'].includes(request.status)) {
      return fail(res, 400, 'لا يمكن إلغاء الطلب في حالته الحالية.');
    }
    await queries.updateRequestStatus(pool, requestId, { status: 'Cancelled' });
    return ok(res, { requestId }, `أُلغي الطلب ${request.requestNumber}.`);
  } catch (err) {
    console.error('materials cancel request:', err.message);
    return fail(res, 500, 'تعذر إلغاء الطلب.');
  }
}

module.exports = {
  summary,
  listCatalog,
  createMaterial,
  updateMaterial,
  listWarehouses,
  listFactoryWarehouses,
  designateWarehouse,
  undesignateWarehouse,
  stock,
  searchSuppliers,
  createQuickSupplier,
  lastPrice,
  listInvoices,
  getInvoice,
  nextInvoiceNumber,
  createInvoice,
  updateInvoice,
  cancelInvoice,
  listReceipts,
  getReceipt,
  receiveInvoice,
  listRequests,
  getRequest,
  requestOptions,
  createRequest,
  updateRequest,
  submitRequest,
  factoryReviewRequest,
  approveRequest,
  rejectRequest,
  cancelRequest,
};
