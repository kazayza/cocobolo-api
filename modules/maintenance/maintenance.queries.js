// ============================================================
// Module H — استعلامات أوامر الصيانة: نفس جداول بلازور بلا مخطط
// جديد (DeliveryMaintenanceItems + MaintenanceCostLines +
// ProductionPlans/ProductionStages بخطة صيانة). أسماء الأعمدة
// الفيزيائية كما هي في قاعدة حساسة لحالة الأحرف: TransactionID
// وPartyID وProductID وDetailID وEmployeeID وUserID وemployeeID
// وWarehouseID وBranchID وComplaintID، وأعمدة الصيانة بأسماء
// نموذجها (MaintenanceId...). كل كتابة ببوابتها داخل الدالة
// نفسها مرآةً لخدمة بلازور، وبمعاملة وتدقيق Audit_Log.
// ============================================================

const { sql, connectDB } = require('../../core/database');
const logic = require('./maintenance.logic');
const policy = require('../../shared/authorization.policy');
const seatsQ = require('../manufacturing/manufacturing.queries');

const { perms } = logic;
const SQL_INT_MAX = 2147483647;

function fail(message, statusCode = 400) {
  return Object.assign(new Error(message), { statusCode });
}
function assertId(value, label = 'المعرّف') {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0 || id > SQL_INT_MAX) {
    throw fail(`${label} غير صالح`);
  }
  return id;
}
function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}
function money(value) {
  return Math.round(num(value) * 100) / 100;
}
function isMissingStorageError(error) {
  return Boolean(error) && (error.number === 208 || error.number === 207
    || /Invalid object name|Invalid column name/i.test(String(error.message || '')));
}
const MISSING_MSG = 'تخزين نظام الصيانة غير مهيأ بعد — برجاء تشغيل سكربتات الصيانة في بلازور أولًا.';

async function insertAudit(requestFactory, { key, action, username, oldData = null, newData = null }) {
  await requestFactory()
    .input('tbl', sql.NVarChar(100), 'DeliveryMaintenanceItems')
    .input('key', sql.NVarChar(200), String(key))
    .input('action', sql.NVarChar(100), action)
    .input('username', sql.NVarChar(100), username)
    .input('oldData', sql.NVarChar(sql.MAX), oldData == null ? null : JSON.stringify(oldData))
    .input('newData', sql.NVarChar(sql.MAX), newData == null ? null : JSON.stringify(newData))
    .query(`
      INSERT INTO [dbo].[Audit_Log] (TableName, ActionType, PrimaryKeyValue, OldData, NewData, ActionDate, LoginName, AppName, AccessUserName)
      VALUES (@tbl, @action, @key, @oldData, @newData, GETDATE(), @username, N'COCOBOLO Flutter', @username)
    `);
}

// تطبيع عربي للبحث بالاسم كما في بلازور (NormalizedContains):
// الهمزات إلى ألف، والتاء المربوطة إلى هاء، والألف المقصورة إلى ياء.
function normalizeArabic(value) {
  return String(value || '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .trim();
}
function normalizedColumn(column) {
  return `REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(${column}, N'أ', N'ا'), N'إ', N'ا'), N'آ', N'ا'), N'ة', N'ه'), N'ى', N'ي')`;
}
function escapeLike(value) {
  return String(value).replace(/[\\%_[\]]/g, (c) => `\\${c}`);
}

function isEngineerRole(auth) {
  return policy.roles.designEngineer(auth)
    || policy.roles.executionEngineer(auth);
}

// نطاق مقعد المهندس في الصيانة: تصميم/تنفيذ المسند صراحة
// للعميل وحده؛ فارغ التنفيذ ينشئ مهمة إسناد للمدير ولا يفتح
// العمل لأصحاب الدور.
async function seatPartyIds(pool, auth, partyIds) {
  const ids = [...new Set((partyIds || []).filter((id) => id != null)
    .map(Number))];
  if (!ids.length) return new Set();
  const [exec, design] = await Promise.all([
    seatsQ.engineerSeatParties(pool, auth, ids, 'execution'),
    seatsQ.engineerSeatParties(pool, auth, ids, 'design'),
  ]);
  return new Set([...exec, ...design]);
}

// ─── قراءة الأوامر ───────────────────────────────────────────
const ORDER_SELECT = `
  SELECT TOP 1000
    m.MaintenanceId AS maintenanceId,
    m.DeliveryItemId AS deliveryItemId,
    m.DeliveryId AS deliveryId,
    m.TransactionId AS transactionId,
    m.TransactionDetailId AS transactionDetailId,
    m.Quantity AS quantity,
    m.ReasonClass AS reasonClass,
    m.IssueDescription AS issueDescription,
    m.Status AS status,
    m.Billable AS billable,
    m.AdditionalChargeId AS additionalChargeId,
    m.RepairCost AS repairCost,
    m.RepairCostNotes AS repairCostNotes,
    m.HandledByEmployeeId AS handledByEmployeeId,
    m.CreatedAt AS createdAt,
    m.StartedAt AS startedAt,
    m.ReadyAt AS readyAt,
    m.ClosedAt AS closedAt,
    m.StatusBy AS statusBy,
    m.ResolutionNotes AS resolutionNotes,
    m.IsVoided AS isVoided,
    m.Source AS source,
    m.ComplaintId AS complaintId,
    m.PartyId AS partyId,
    m.ProductId AS productId,
    m.CostBearer AS costBearer,
    m.QuoteAmount AS quoteAmount,
    m.QuoteStatus AS quoteStatus,
    m.QuoteDecidedAt AS quoteDecidedAt,
    m.QuoteDecidedBy AS quoteDecidedBy,
    m.MaintenanceInvoiceId AS maintenanceInvoiceId,
    m.ResponsibleEmployeeId AS responsibleEmployeeId,
    m.PenaltyId AS penaltyId,
    m.PenaltyDecision AS penaltyDecision,
    m.PenaltyDecidedBy AS penaltyDecidedBy,
    m.PenaltyDecidedAt AS penaltyDecidedAt,
    m.PenaltyWaiveReason AS penaltyWaiveReason,
    m.DueDate AS dueDate,
    m.ClientDeliveredAt AS clientDeliveredAt,
    m.DeliveryOverrideBy AS deliveryOverrideBy,
    m.CreatedBy AS createdBy,
    t.ReferenceNumber AS transactionRef,
    t.TransactionType AS transactionType,
    t.EmpId AS invoiceEmpId,
    CASE WHEN t.TransactionType = 'Sale'
          AND (t.InvoiceStatus IS NULL OR t.InvoiceStatus <> 'Cancelled')
          AND t.GrandTotal > 0 AND t.PaidAmount >= t.GrandTotal
         THEN 1 ELSE 0 END AS linkedInvoicePaidInFull,
    COALESCE(party.PartyName, txParty.PartyName) AS partyName,
    COALESCE(pr.ProductName, detailProduct.ProductName, '') AS productName,
    handled.FullName AS handledByEmployeeName,
    responsible.FullName AS responsibleEmployeeName,
    ac.Status AS chargeStatus,
    ac.ChargeAmount AS chargeAmount,
    mi.ReferenceNumber AS maintenanceInvoiceRef,
    CASE WHEN mi.TransactionID IS NULL THEN NULL
         ELSE mi.GrandTotal - mi.PaidAmount END AS maintenanceInvoiceRemaining,
    pp.PlanId AS planId
  FROM DeliveryMaintenanceItems m
  INNER JOIN Transactions t ON t.TransactionID = m.TransactionId
  LEFT JOIN Parties party ON party.PartyID = m.PartyId
  LEFT JOIN Parties txParty ON txParty.PartyID = t.PartyID
  LEFT JOIN TransactionDetails td ON td.DetailID = m.TransactionDetailId
  LEFT JOIN Products detailProduct ON detailProduct.ProductID = td.ProductID
  LEFT JOIN Products pr ON pr.ProductID = m.ProductId
  LEFT JOIN Employees handled ON handled.EmployeeID = m.HandledByEmployeeId
  LEFT JOIN Employees responsible ON responsible.EmployeeID = m.ResponsibleEmployeeId
  LEFT JOIN AdditionalCharges ac ON ac.ChargeID = m.AdditionalChargeId
  LEFT JOIN Transactions mi ON mi.TransactionID = m.MaintenanceInvoiceId
  LEFT JOIN ProductionPlans pp
    ON pp.PlanKind = 'Maintenance' AND pp.MaintenanceId = m.MaintenanceId`;

function decorateOrder(auth, row, costLines = [], seat = false) {
  const order = { ...row };
  order.billable = Boolean(order.billable);
  order.isVoided = Boolean(order.isVoided);
  order.linkedInvoicePaidInFull = Boolean(order.linkedInvoicePaidInFull);
  order.statusName = logic.STATUSES[order.status] || order.status;
  order.reasonClassName = logic.REASON_CLASSES[order.reasonClass] || order.reasonClass;
  order.sourceName = logic.SOURCES[order.source] || order.source;
  order.costBearerName = order.costBearer ? (logic.BEARERS[order.costBearer] || order.costBearer) : null;
  order.quoteStatusName = order.quoteStatus
    ? (logic.QUOTE_STATUSES[order.quoteStatus] || order.quoteStatus) : null;
  order.penaltyDecisionName = order.penaltyDecision
    ? (logic.PENALTY_DECISIONS[order.penaltyDecision] || order.penaltyDecision) : null;
  order.isInLoop = logic.IN_LOOP.includes(order.status);
  order.isTerminal = logic.TERMINAL.includes(order.status);
  order.ageDays = order.createdAt
    ? Math.max(0, Math.floor((logic.dateOnly(new Date()) - logic.dateOnly(order.createdAt)) / 86400000))
    : 0;
  order.dueState = logic.dueState(order.dueDate, order.status);
  order.costLines = costLines;
  order.costLinesTotal = costLines.reduce((sum, l) => sum + num(l.amount), 0);
  const plan = order.planId ? { planId: order.planId } : null;
  const masked = logic.maskOrder(auth, order);
  masked.actions = logic.orderActions(auth, masked, plan, seat);
  return masked;
}

async function loadCostLines(pool, maintenanceIds) {
  if (!maintenanceIds.length) return new Map();
  const request = pool.request();
  const placeholders = maintenanceIds.map((id, i) => {
    request.input(`cl${i}`, sql.Int, id);
    return `@cl${i}`;
  });
  const result = await request.query(`
    SELECT Id AS id, MaintenanceId AS maintenanceId, LineType AS lineType,
           Description AS description, Amount AS amount,
           CreatedBy AS createdBy, CreatedAt AS createdAt
    FROM MaintenanceCostLines
    WHERE MaintenanceId IN (${placeholders.join(', ')})
    ORDER BY Id
  `);
  const byId = new Map();
  for (const line of result.recordset) {
    line.lineTypeName = logic.COST_LINE_TYPES[line.lineType] || line.lineType;
    if (!byId.has(line.maintenanceId)) byId.set(line.maintenanceId, []);
    byId.get(line.maintenanceId).push(line);
  }
  return byId;
}

// طابور الصيانة: غير الملغاة، الجارية أولًا الأقدم فالأقدم ثم
// المنتهية بالأحدث إغلاقًا، بسقف 500 — كما في GetQueueAsync،
// مع مرشحي المصدر والمتحمّل اللذين تعرضهما شاشة بلازور.
async function listOrders(filters = {}, auth) {
  if (!perms.canView(auth) && !isEngineerRole(auth)) {
    throw fail('غير مصرح بعرض صيانة التسليمات.', 403);
  }
  const pool = await connectDB();
  try {
    const request = pool.request();
    const clauses = ['m.IsVoided = 0'];
    if (!filters.includeTerminal) {
      clauses.push(`m.Status IN (${logic.IN_LOOP.map((s) => `N'${s}'`).join(', ')})`);
    }
    if (filters.status) {
      request.input('fStatus', sql.NVarChar(30), String(filters.status));
      clauses.push('m.Status = @fStatus');
    }
    if (filters.reasonClass) {
      request.input('fReason', sql.NVarChar(30), String(filters.reasonClass));
      clauses.push('m.ReasonClass = @fReason');
    }
    if (filters.source) {
      request.input('fSource', sql.NVarChar(30), String(filters.source));
      clauses.push('m.Source = @fSource');
    }
    if (filters.costBearer) {
      request.input('fBearer', sql.NVarChar(30), String(filters.costBearer));
      clauses.push('m.CostBearer = @fBearer');
    }
    if (filters.search && String(filters.search).trim()) {
      const term = normalizeArabic(filters.search);
      request.input('fSearch', sql.NVarChar(200), `%${escapeLike(term)}%`);
      clauses.push(`(${normalizedColumn('t.ReferenceNumber')} LIKE @fSearch ESCAPE '\\'
        OR ${normalizedColumn('COALESCE(party.PartyName, txParty.PartyName)')} LIKE @fSearch ESCAPE '\\'
        OR ${normalizedColumn("COALESCE(pr.ProductName, detailProduct.ProductName, '')")} LIKE @fSearch ESCAPE '\\'
        OR CAST(m.MaintenanceId AS NVARCHAR(20)) = REPLACE(@fSearch, '%', ''))`);
    }
    const result = await request.query(`
      ${ORDER_SELECT}
      WHERE ${clauses.join(' AND ')}
      ORDER BY m.CreatedAt
    `);
    let rows = result.recordset;
    const seatOnly = !perms.canView(auth);
    let seatIds = new Set();
    if (seatOnly) {
      seatIds = await seatPartyIds(pool, auth, rows.map((r) => r.partyId));
      rows = rows.filter((r) => seatIds.has(Number(r.partyId)));
    } else {
      // مقعد تنفيذ فارغ على عمل صيانة قائم: مهمة إسناد للمدير.
      await seatsQ.engineerSeatParties(
        pool, auth, rows.map((r) => r.partyId), 'execution');
    }
    const linesById = perms.canSeeRepairCost(auth)
      ? await loadCostLines(pool, rows.map((r) => r.maintenanceId))
      : new Map();
    const orders = rows.map((r) => decorateOrder(
      auth, r, linesById.get(r.maintenanceId) || [], seatOnly));
    orders.sort((a, b) => {
      const ta = a.isTerminal ? 1 : 0;
      const tb = b.isTerminal ? 1 : 0;
      if (ta !== tb) return ta - tb;
      if (!a.isTerminal) return new Date(a.createdAt) - new Date(b.createdAt);
      return new Date(b.closedAt || 0) - new Date(a.closedAt || 0);
    });
    return { rows: orders.slice(0, 500), counters: logic.counters(orders) };
  } catch (error) {
    if (isMissingStorageError(error)) return { rows: [], counters: logic.counters([]) };
    throw error;
  }
}

async function getOrder(maintenanceId, auth) {
  if (!perms.canView(auth) && !isEngineerRole(auth)) {
    throw fail('غير مصرح بعرض صيانة التسليمات.', 403);
  }
  const id = assertId(maintenanceId, 'معرّف أمر الصيانة');
  const pool = await connectDB();
  try {
    const result = await pool.request()
      .input('mid', sql.Int, id)
      .query(`${ORDER_SELECT} WHERE m.MaintenanceId = @mid AND m.IsVoided = 0`);
    const row = result.recordset[0];
    if (!row) return null;
    const seatOnly = !perms.canView(auth);
    if (seatOnly) {
      const allowed = await seatPartyIds(pool, auth, [row.partyId]);
      if (!allowed.has(Number(row.partyId))) {
        throw fail('أمر الصيانة لمهندس التصميم أو التنفيذ المسند صراحة لهذا العميل فقط.', 403);
      }
    } else {
      await seatsQ.engineerSeatParties(
        pool, auth, [row.partyId], 'execution');
    }
    const linesById = perms.canSeeRepairCost(auth)
      ? await loadCostLines(pool, [id]) : new Map();
    return decorateOrder(auth, row, linesById.get(id) || [], seatOnly);
  } catch (error) {
    if (isMissingStorageError(error)) throw fail(MISSING_MSG);
    throw error;
  }
}

// ─── الإنشاء: من شكوى أو بحث عميل ثم اختيار فاتورة/منتج ───────
// لا مسار لرقم فاتورة مكتوب إطلاقًا (قرار المالك).
async function searchClients(term, auth) {
  if (!perms.canCreateOrder(auth)) throw fail('إنشاء أمر صيانة غير متاح لدورك.', 403);
  const t = logic.clientSearchTerm(term);
  if (!t) return [];
  const pool = await connectDB();
  const digits = t.replace(/\D/g, '');
  const result = await pool.request()
    .input('term', sql.NVarChar(200), `%${escapeLike(normalizeArabic(t))}%`)
    .input('digits', sql.NVarChar(50), digits ? `%${digits}%` : null)
    .query(`
      SELECT TOP 20 p.PartyID AS partyId, p.PartyName AS partyName,
             COALESCE(p.Phone, p.Phone2) AS phone,
             (SELECT COUNT(*) FROM Transactions t
               WHERE t.PartyID = p.PartyID AND t.TransactionType = 'Sale')
               AS saleInvoicesCount
      FROM Parties p
      WHERE EXISTS (SELECT 1 FROM Transactions t
                     WHERE t.PartyID = p.PartyID AND t.TransactionType = 'Sale')
        AND (${normalizedColumn('p.PartyName')} LIKE @term ESCAPE '\\'
             OR (@digits IS NOT NULL AND (p.Phone LIKE @digits OR p.Phone2 LIKE @digits)))
      ORDER BY p.PartyName
    `);
  return result.recordset;
}

async function clientInvoices(partyId, auth) {
  if (!perms.canCreateOrder(auth)) throw fail('إنشاء أمر صيانة غير متاح لدورك.', 403);
  const id = assertId(partyId, 'معرّف العميل');
  const pool = await connectDB();
  const invoices = await pool.request()
    .input('partyId', sql.Int, id)
    .query(`
      SELECT TOP 50 TransactionID AS transactionId,
             COALESCE(ReferenceNumber, '#' + CAST(TransactionID AS NVARCHAR(20))) AS referenceNumber,
             TransactionDate AS transactionDate
      FROM Transactions
      WHERE PartyID = @partyId AND TransactionType = 'Sale'
      ORDER BY TransactionDate DESC, TransactionID DESC
    `);
  const rows = invoices.recordset;
  if (!rows.length) return rows;
  const request = pool.request();
  const placeholders = rows.map((r, i) => {
    request.input(`inv${i}`, sql.Int, r.transactionId);
    return `@inv${i}`;
  });
  const details = await request.query(`
    SELECT td.TransactionID AS transactionId, td.DetailID AS detailId,
           td.ProductID AS productId, pr.ProductName AS productName,
           td.Quantity AS quantity
    FROM TransactionDetails td
    LEFT JOIN Products pr ON pr.ProductID = td.ProductID
    WHERE td.TransactionID IN (${placeholders.join(', ')})
    ORDER BY td.DetailID
  `);
  for (const inv of rows) {
    inv.products = details.recordset.filter((d) => d.transactionId === inv.transactionId);
  }
  return rows;
}

async function employeeOptions(auth) {
  if (!perms.canView(auth)) throw fail('غير مصرح بعرض صيانة التسليمات.', 403);
  const pool = await connectDB();
  const result = await pool.request().query(`
    SELECT TOP 1000 EmployeeID AS employeeId, FullName AS fullName
    FROM Employees ORDER BY FullName
  `);
  return result.recordset;
}

// اسم العميل والمتسبب لرسائل الإشعارات (بيومى: باسم العميل).
async function orderNames(factory, { partyId, responsibleEmployeeId } = {}) {
  const result = await factory()
    .input('partyId', sql.Int, partyId || null)
    .input('responsibleId', sql.Int, responsibleEmployeeId || null)
    .query(`
      SELECT (SELECT PartyName FROM Parties WHERE PartyID = @partyId) AS clientName,
             (SELECT FullName FROM Employees WHERE EmployeeID = @responsibleId)
               AS responsibleEmployeeName
    `);
  return result.recordset[0] || {};
}

async function insertOrder(factory, fields) {
  const result = await factory()
    .input('source', sql.NVarChar(30), fields.source)
    .input('complaintId', sql.Int, fields.complaintId || null)
    .input('partyId', sql.Int, fields.partyId || null)
    .input('productId', sql.Int, fields.productId || null)
    .input('transactionId', sql.Int, fields.transactionId)
    .input('detailId', sql.Int, fields.transactionDetailId || null)
    .input('issue', sql.NVarChar(500), fields.issue.slice(0, 500))
    .input('dueDate', sql.Date, fields.dueDate)
    .input('username', sql.NVarChar(100), fields.username)
    .query(`
      INSERT INTO DeliveryMaintenanceItems (
        Source, ComplaintId, PartyId, ProductId, TransactionId,
        TransactionDetailId, Quantity, ReasonClass, IssueDescription,
        Status, Billable, IsVoided, DueDate, CreatedBy, CreatedAt, StatusBy
      )
      OUTPUT INSERTED.MaintenanceId AS maintenanceId
      VALUES (
        @source, @complaintId, @partyId, @productId, @transactionId,
        @detailId, 1, 'ManufacturingDefect', @issue,
        'Pending', 0, 0, @dueDate, @username, GETDATE(), @username
      )
    `);
  return result.recordset[0].maintenanceId;
}

async function createFromComplaint(data = {}, auth) {
  if (!perms.canCreateOrder(auth)) throw fail('إنشاء أمر صيانة غير متاح لدورك.', 403);
  const complaintId = assertId(data.complaintId, 'معرّف الشكوى');
  const pool = await connectDB();
  const transaction = new sql.Transaction(pool);
  await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  const factory = () => transaction.request();
  try {
    const complaintResult = await factory()
      .input('cid', sql.Int, complaintId)
      .query(`
        SELECT ComplaintID, PartyID, ProductID, Subject, TransactionID
        FROM Complaints WITH (UPDLOCK, HOLDLOCK) WHERE ComplaintID = @cid
      `);
    const complaint = complaintResult.recordset[0];
    if (!complaint) throw fail('الشكوى غير موجودة.', 404);
    if (!complaint.TransactionID) {
      throw fail('الشكوى غير مرتبطة بفاتورة بيع — اربطها بفاتورة أولًا حتى يُحمَّل الأمر عليها.', 409);
    }
    const existing = await factory()
      .input('cid', sql.Int, complaintId)
      .query(`
        SELECT TOP 1 MaintenanceId FROM DeliveryMaintenanceItems
        WHERE ComplaintId = @cid AND IsVoided = 0 AND Status <> 'Cancelled'
      `);
    if (existing.recordset[0]) throw fail('يوجد أمر صيانة مفتوح لهذه الشكوى أصلًا.', 409);
    const invoiceResult = await factory()
      .input('tid', sql.Int, complaint.TransactionID)
      .query('SELECT TransactionID, PartyID, ReferenceNumber FROM Transactions WHERE TransactionID = @tid');
    const invoice = invoiceResult.recordset[0];
    if (!invoice) throw fail('فاتورة الشكوى غير موجودة.', 404);

    const issue = String(data.issue || '').trim() || complaint.Subject;
    const dueDate = logic.resolveDueDate(data.dueDate);
    const maintenanceId = await insertOrder(factory, {
      source: 'Complaint',
      complaintId,
      partyId: complaint.PartyID,
      productId: complaint.ProductID,
      transactionId: invoice.TransactionID,
      issue,
      dueDate,
      username: auth.username,
    });
    await insertAudit(factory, {
      key: maintenanceId, action: 'MaintenanceOrderCreated', username: auth.username,
      newData: { Source: 'Complaint', ComplaintId: complaintId, DueDate: dueDate },
    });
    const names = await orderNames(factory, {
      partyId: complaint.PartyID || invoice.PartyID,
    });
    await transaction.commit();
    return {
      maintenanceId, transactionId: invoice.TransactionID,
      transactionRef: invoice.ReferenceNumber, complaintId, dueDate,
      clientName: names.clientName || null,
      costBearer: null, responsibleEmployeeName: null, penaltyAmount: null,
      message: `أُنشئ أمر الصيانة #${maintenanceId} من الشكوى.`,
    };
  } catch (error) {
    try { await transaction.rollback(); } catch (_) { /* تجاهل */ }
    if (isMissingStorageError(error)) throw fail(MISSING_MSG);
    throw error;
  }
}

async function createBySelection(data = {}, auth) {
  if (!perms.canCreateOrder(auth)) throw fail('إنشاء أمر صيانة غير متاح لدورك.', 403);
  const issue = String(data.issue || '').trim();
  if (!issue) throw fail('اكتب وصف العيب.');
  const transactionId = assertId(data.transactionId, 'معرّف الفاتورة');
  const detailId = data.transactionDetailId
    ? assertId(data.transactionDetailId, 'معرّف المنتج') : null;
  const pool = await connectDB();
  const transaction = new sql.Transaction(pool);
  await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  const factory = () => transaction.request();
  try {
    const invoiceResult = await factory()
      .input('tid', sql.Int, transactionId)
      .query(`
        SELECT TransactionID, PartyID, TransactionType, ReferenceNumber
        FROM Transactions WITH (UPDLOCK, HOLDLOCK) WHERE TransactionID = @tid
      `);
    const invoice = invoiceResult.recordset[0];
    if (!invoice) throw fail('فاتورة البيع غير موجودة.', 404);
    if (invoice.TransactionType !== 'Sale') {
      throw fail('أمر الصيانة يُنشأ على فاتورة بيع فقط.', 409);
    }
    let productId = null;
    if (detailId) {
      const detailResult = await factory()
        .input('did', sql.Int, detailId)
        .input('tid', sql.Int, transactionId)
        .query(`
          SELECT DetailID, ProductID FROM TransactionDetails
          WHERE DetailID = @did AND TransactionID = @tid
        `);
      const detail = detailResult.recordset[0];
      if (!detail) throw fail('المنتج المختار لا ينتمي لهذه الفاتورة.', 409);
      productId = detail.ProductID;
    }
    const dueDate = logic.resolveDueDate(data.dueDate);
    const maintenanceId = await insertOrder(factory, {
      source: 'Direct',
      partyId: invoice.PartyID,
      productId,
      transactionId,
      transactionDetailId: detailId,
      issue,
      dueDate,
      username: auth.username,
    });
    await insertAudit(factory, {
      key: maintenanceId, action: 'MaintenanceOrderCreated', username: auth.username,
      newData: { Source: 'Direct', TransactionDetailId: detailId, DueDate: dueDate },
    });
    const names = await orderNames(factory, { partyId: invoice.PartyID });
    await transaction.commit();
    return {
      maintenanceId, transactionId,
      transactionRef: invoice.ReferenceNumber, dueDate,
      clientName: names.clientName || null,
      costBearer: null, responsibleEmployeeName: null, penaltyAmount: null,
      message: `أُنشئ أمر الصيانة #${maintenanceId} — موعد الحل ${logic.slashDate(dueDate)}.`,
    };
  } catch (error) {
    try { await transaction.rollback(); } catch (_) { /* تجاهل */ }
    if (isMissingStorageError(error)) throw fail(MISSING_MSG);
    throw error;
  }
}

// ─── تحميل أمر للانتقال + حارس خطة المراحل ────────────────────
async function loadForTransition(factory, maintenanceId) {
  const result = await factory()
    .input('mid', sql.Int, maintenanceId)
    .query(`
      SELECT MaintenanceId, DeliveryItemId, TransactionId, TransactionDetailId,
             Quantity, ReasonClass, IssueDescription, Status, Billable,
             Source, ComplaintId, PartyId, ProductId, CostBearer,
             QuoteAmount, QuoteStatus, MaintenanceInvoiceId,
             ResponsibleEmployeeId, PenaltyId, PenaltyDecision, DueDate,
             RepairCost, IsVoided
      FROM DeliveryMaintenanceItems WITH (UPDLOCK, HOLDLOCK)
      WHERE MaintenanceId = @mid
    `);
  const rec = result.recordset[0];
  if (!rec) throw fail('سجل الصيانة غير موجود.', 404);
  if (rec.IsVoided) throw fail('سجل الصيانة ملغي.', 409);
  if (logic.TERMINAL.includes(rec.Status)) {
    throw fail(`سجل الصيانة منتهٍ بحالة «${logic.STATUSES[rec.Status] || rec.Status}» — لا انتقالات بعدها.`, 409);
  }
  return rec;
}

// لا جاهزية ولا إغلاق قبل انتهاء مراحل خطة الصيانة إن وُجدت.
async function stagePlanBlock(factory, maintenanceId) {
  try {
    const result = await factory()
      .input('mid', sql.Int, maintenanceId)
      .query(`
        SELECT TOP 1 s.StageName AS stageName
        FROM ProductionPlans p
        INNER JOIN ProductionStages s ON s.PlanId = p.PlanId
        WHERE p.PlanKind = 'Maintenance' AND p.MaintenanceId = @mid
          AND s.Status <> 'Done'
        ORDER BY s.SortOrder
      `);
    const open = result.recordset[0];
    return open
      ? `مرحلة «${open.stageName}» في خطة الصيانة لم تنتهِ بعد — لا إغلاق قبل انتهاء المراحل والتسليم.`
      : null;
  } catch (error) {
    if (isMissingStorageError(error)) return null; // قبل سكربت الخطة لا حارس
    throw error;
  }
}

async function withOrderTransaction(work) {
  const pool = await connectDB();
  const transaction = new sql.Transaction(pool);
  await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  const factory = () => transaction.request();
  try {
    const result = await work(factory);
    await transaction.commit();
    return result;
  } catch (error) {
    try { await transaction.rollback(); } catch (_) { /* تجاهل */ }
    if (isMissingStorageError(error)) throw fail(MISSING_MSG);
    throw error;
  }
}

// انتقالات الطابور القديمة نفسها (بدء/جاهزية/تعذّر/استبدال/ردّ
// نهائي/إلغاء/إعادة تصنيف) ببواباتها وحواجزها الجديدة: متحمّل
// التكلفة قبل الجاهزية لأوامر النموذج الجديد، ومراحل الخطة قبل
// الجاهزية والإغلاق.
async function transitionOrder(maintenanceId, action, data = {}, auth) {
  const id = assertId(maintenanceId, 'معرّف سجل الصيانة');
  const username = auth.username;
  return withOrderTransaction(async (factory) => {
    const rec = await loadForTransition(factory, id);
    const oldStatus = rec.Status;
    const sets = ['StatusBy = @user'];
    const req = factory();
    req.input('mid', sql.Int, id).input('user', sql.NVarChar(100), username);
    let newStatus = oldStatus;
    let auditAction = 'MaintenanceStatusChanged';
    let message = 'تم تحديث سجل الصيانة.';

    const requireTransition = (msg) => {
      if (!perms.canTransition(auth)) throw fail(msg, 403);
    };
    const requirePlanDone = async () => {
      const block = await stagePlanBlock(factory, id);
      if (block) throw fail(block, 409);
    };
    const notes = (value) => {
      if (value && String(value).trim()) {
        req.input('resNotes', sql.NVarChar(500), String(value).trim().slice(0, 500));
        sets.push('ResolutionNotes = @resNotes');
      }
    };

    if (action === 'start') {
      requireTransition('بدء الصيانة متاح لمدير الإنتاج ومدير المصنع والمدير.');
      if (oldStatus !== 'Pending') throw fail('بدء الصيانة من حالة «بانتظار الصيانة» فقط.', 409);
      newStatus = 'InProgress';
      sets.push('Status = @newStatus', 'StartedAt = GETDATE()');
      if (data.handledByEmployeeId) {
        req.input('handledBy', sql.Int, assertId(data.handledByEmployeeId, 'معرّف العامل'));
        sets.push('HandledByEmployeeId = @handledBy');
      }
      message = 'بدأت صيانة البند.';
    } else if (action === 'ready') {
      requireTransition('تعليم الجاهزية متاح لمدير الإنتاج ومدير المصنع والمدير.');
      if (!['Pending', 'InProgress'].includes(oldStatus)) {
        throw fail('الجاهزية من «بانتظار الصيانة» أو «قيد الصيانة» فقط.', 409);
      }
      if (rec.Source !== 'DeliveryReturn' && !rec.CostBearer) {
        throw fail('حدّد متحمّل التكلفة أولًا: على الشركة أم على العميل.', 409);
      }
      await requirePlanDone();
      if (data.repairCost != null) {
        if (!perms.canSeeRepairCost(auth)) {
          throw fail('إدخال تكلفة الإصلاح متاح لأدوار الإدارة والحسابات والإنتاج والمصنع فقط.', 403);
        }
        if (num(data.repairCost) < 0) throw fail('تكلفة الإصلاح لا يمكن أن تكون سالبة.');
        req.input('repairCost', sql.Decimal(18, 2), money(data.repairCost));
        sets.push('RepairCost = @repairCost');
      }
      if (data.repairCostNotes && String(data.repairCostNotes).trim()) {
        req.input('repairNotes', sql.NVarChar(500), String(data.repairCostNotes).trim().slice(0, 500));
        sets.push('RepairCostNotes = @repairNotes');
      }
      if (data.handledByEmployeeId) {
        req.input('handledBy', sql.Int, assertId(data.handledByEmployeeId, 'معرّف العامل'));
        sets.push('HandledByEmployeeId = @handledBy');
      }
      newStatus = 'ReadyForRedelivery';
      sets.push('Status = @newStatus', 'ReadyAt = GETDATE()');
      message = 'البند جاهز لإعادة التسليم — أُشعر البائع ومسؤول التسليمات.';
    } else if (action === 'unrepairable') {
      requireTransition('تعليم التعذّر متاح لمدير الإنتاج ومدير المصنع والمدير.');
      newStatus = 'Unrepairable';
      sets.push('Status = @newStatus');
      notes(data.notes);
      message = 'عُلّم البند «تعذّر إصلاحه» — بانتظار قرار استبدال أو ردّ نهائي من الإدارة/الحسابات.';
    } else if (action === 'close-replacement') {
      if (!perms.canCloseByReplacement(auth)) {
        throw fail('الإغلاق باستبدال متاح للمصنع/الإنتاج/المدير ومدير الحسابات.', 403);
      }
      if (oldStatus !== 'Unrepairable') {
        throw fail('الإغلاق باستبدال يأتي بعد تعليم «تعذّر إصلاحه» (قرار لكل حالة — D11).', 409);
      }
      await requirePlanDone();
      newStatus = 'ClosedByReplacement';
      sets.push('Status = @newStatus', 'ClosedAt = GETDATE()');
      auditAction = 'MaintenanceClosed';
      notes(data.notes);
      message = 'أُغلق البند باستبدال — كميته عادت «بانتظار التسليم» وستخرج وحدة بديلة بحدث تسليم عادي.';
    } else if (action === 'close-credit') {
      if (!perms.canCloseByCredit(auth)) {
        throw fail('الإغلاق بردّ نهائي/رصيد متاح للمدير ومدير الحسابات فقط (قرار مالي الأثر).', 403);
      }
      if (oldStatus !== 'Unrepairable') {
        throw fail('الإغلاق بردّ نهائي يأتي بعد تعليم «تعذّر إصلاحه» (قرار لكل حالة — D11).', 409);
      }
      await requirePlanDone();
      newStatus = 'ClosedByCredit';
      sets.push('Status = @newStatus', 'ClosedAt = GETDATE()');
      auditAction = 'MaintenanceClosed';
      notes(data.notes);
      message = 'أُغلق البند بردّ نهائي — كميته سُوّيت ولن تُسلَّم، والتسوية المالية نفسها تتبع مسار المرتجعات القائم.';
    } else if (action === 'cancel') {
      if (!perms.canCloseByCredit(auth)) {
        throw fail('إلغاء طلب الصيانة متاح للمدير ومدير الحسابات.', 403);
      }
      const reason = String(data.reason || '').trim();
      if (!reason) throw fail('سبب الإلغاء إلزامي.');
      newStatus = 'Cancelled';
      sets.push('Status = @newStatus', 'ClosedAt = GETDATE()');
      req.input('resNotes', sql.NVarChar(500), reason.slice(0, 500));
      sets.push('ResolutionNotes = @resNotes');
      message = 'أُلغي طلب الصيانة — كمية البند عادت «بانتظار التسليم» كما هي.';
    } else if (action === 'reclassify') {
      if (!perms.canReclassify(auth)) {
        throw fail('إعادة تصنيف العيب متاحة للمدير ومدير الحسابات ومدير الإنتاج فقط (D12).', 403);
      }
      const reason = String(data.reason || '').trim();
      if (!reason) {
        throw fail('سبب إعادة التصنيف إلزامي — التصنيف يوزّع المسؤولية بين المصنع وعمالة التسليم.');
      }
      const newClass = String(data.newClass || data.reasonClass || '');
      if (!logic.REASON_CLASSES[newClass]) throw fail('تصنيف غير معروف.');
      if (rec.ReasonClass === newClass) throw fail('السجل مصنّف بهذا التصنيف أصلًا.', 409);
      req.input('newClass', sql.NVarChar(30), newClass);
      req.input('billable', sql.Bit, newClass === 'CustomerModification' ? 1 : 0);
      sets.push('ReasonClass = @newClass', 'Billable = @billable');
      await req.query(`UPDATE DeliveryMaintenanceItems SET ${sets.join(', ')} WHERE MaintenanceId = @mid`);
      await insertAudit(factory, {
        key: id, action: 'MaintenanceReclassified', username,
        oldData: { ReasonClass: rec.ReasonClass },
        newData: { ReasonClass: newClass, Reason: reason, TransactionId: rec.TransactionId, Quantity: rec.Quantity },
      });
      return {
        maintenanceId: id, transactionId: rec.TransactionId,
        status: oldStatus, reasonClass: newClass,
        message: `أُعيد تصنيف الرجوع من «${logic.REASON_CLASSES[rec.ReasonClass] || rec.ReasonClass}» إلى «${logic.REASON_CLASSES[newClass]}» ووثّق السبب في التدقيق.`,
      };
    } else {
      throw fail('إجراء صيانة غير معروف.');
    }

    req.input('newStatus', sql.NVarChar(30), newStatus);
    await req.query(`UPDATE DeliveryMaintenanceItems SET ${sets.join(', ')} WHERE MaintenanceId = @mid`);
    if (action === 'close-credit') {
      // التسوية قد تُكمل الفاتورة دون حدث جديد — إعادة بناء إسقاطها
      const delivery = require('../delivery/delivery.queries');
      await delivery.recomputeDeliveryProjection(factory, rec.TransactionId);
    }
    await insertAudit(factory, {
      key: id, action: auditAction, username,
      oldData: { Status: oldStatus },
      newData: {
        Status: newStatus, Quantity: rec.Quantity,
        ReasonClass: rec.ReasonClass, TransactionId: rec.TransactionId,
      },
    });
    return {
      maintenanceId: id, transactionId: rec.TransactionId,
      status: newStatus, previousStatus: oldStatus, message,
    };
  });
}

// ─── متحمّل التكلفة وبنودها ──────────────────────────────────
async function setBearer(maintenanceId, data = {}, auth) {
  if (!perms.canSetBearer(auth)) {
    throw fail('تحديد متحمّل التكلفة متاح للإدارة والحسابات والإنتاج والمصنع.', 403);
  }
  const bearer = String(data.bearer || '');
  if (!logic.BEARERS[bearer]) throw fail('متحمّل تكلفة غير معروف.');
  const id = assertId(maintenanceId, 'معرّف أمر الصيانة');
  const responsibleId = data.responsibleEmployeeId
    ? assertId(data.responsibleEmployeeId, 'معرّف المتسبب') : null;
  return withOrderTransaction(async (factory) => {
    const rec = await loadForTransition(factory, id);
    if (rec.MaintenanceInvoiceId || rec.PenaltyId || rec.QuoteStatus === 'Approved') {
      throw fail('لا يتغير متحمّل التكلفة بعد موافقة العميل أو إصدار فاتورة أو حسم جزاء.', 409);
    }
    await factory()
      .input('mid', sql.Int, id)
      .input('bearer', sql.NVarChar(30), bearer)
      .input('billable', sql.Bit, bearer === 'Client' ? 1 : 0)
      .input('responsibleId', sql.Int, responsibleId)
      .input('user', sql.NVarChar(100), auth.username)
      .query(`
        UPDATE DeliveryMaintenanceItems
        SET CostBearer = @bearer, Billable = @billable,
            ResponsibleEmployeeId = COALESCE(@responsibleId, ResponsibleEmployeeId),
            StatusBy = @user
        WHERE MaintenanceId = @mid
      `);
    await insertAudit(factory, {
      key: id, action: 'MaintenanceBearerSet', username: auth.username,
      oldData: { CostBearer: rec.CostBearer },
      newData: { Bearer: bearer, ResponsibleEmployeeId: responsibleId || rec.ResponsibleEmployeeId },
    });
    const names = await orderNames(factory, {
      partyId: rec.PartyId,
      responsibleEmployeeId: responsibleId || rec.ResponsibleEmployeeId,
    });
    const refResult = await factory()
      .input('tid', sql.Int, rec.TransactionId)
      .query('SELECT ReferenceNumber FROM Transactions WHERE TransactionID = @tid');
    return {
      maintenanceId: id, transactionId: rec.TransactionId, costBearer: bearer,
      transactionRef: refResult.recordset[0]?.ReferenceNumber || null,
      clientName: names.clientName || null,
      responsibleEmployeeName: names.responsibleEmployeeName || null,
      message: bearer === 'Company'
        ? 'التكلفة على الشركة — مستند داخلي يُحمَّل على فاتورة البيع في قائمة الدخل.'
        : 'التكلفة على العميل.',
    };
  });
}

async function recomputeRepairCost(factory, maintenanceId) {
  await factory()
    .input('mid', sql.Int, maintenanceId)
    .query(`
      UPDATE DeliveryMaintenanceItems
      SET RepairCost = NULLIF((SELECT SUM(Amount) FROM MaintenanceCostLines
                                WHERE MaintenanceId = @mid), 0)
      WHERE MaintenanceId = @mid
    `);
}

async function addCostLine(maintenanceId, data = {}, auth) {
  if (!perms.canEditCost(auth)) {
    throw fail('بنود التكلفة متاحة لأصحاب رؤية التكلفة الداخلية فقط.', 403);
  }
  const lineType = String(data.lineType || '');
  if (!logic.COST_LINE_TYPES[lineType]) throw fail('نوع بند تكلفة غير معروف.');
  const amount = money(data.amount);
  if (!(amount > 0)) throw fail('مبلغ بند التكلفة يجب أن يكون أكبر من صفر.');
  const id = assertId(maintenanceId, 'معرّف أمر الصيانة');
  return withOrderTransaction(async (factory) => {
    const rec = await loadForTransition(factory, id);
    const result = await factory()
      .input('mid', sql.Int, id)
      .input('lineType', sql.NVarChar(30), lineType)
      .input('description', sql.NVarChar(300),
        data.description && String(data.description).trim()
          ? String(data.description).trim().slice(0, 300) : null)
      .input('amount', sql.Decimal(18, 2), amount)
      .input('user', sql.NVarChar(100), auth.username)
      .query(`
        INSERT INTO MaintenanceCostLines (MaintenanceId, LineType, Description, Amount, CreatedBy, CreatedAt)
        OUTPUT INSERTED.Id AS id
        VALUES (@mid, @lineType, @description, @amount, @user, GETDATE())
      `);
    await recomputeRepairCost(factory, id);
    return {
      maintenanceId: id, transactionId: rec.TransactionId,
      costLineId: result.recordset[0].id, message: 'أُضيف بند التكلفة.',
    };
  });
}

async function deleteCostLine(costLineId, auth) {
  if (!perms.canEditCost(auth)) {
    throw fail('بنود التكلفة متاحة لأصحاب رؤية التكلفة الداخلية فقط.', 403);
  }
  const id = assertId(costLineId, 'معرّف بند التكلفة');
  return withOrderTransaction(async (factory) => {
    const lineResult = await factory()
      .input('lid', sql.Int, id)
      .query('SELECT Id, MaintenanceId FROM MaintenanceCostLines WITH (UPDLOCK, HOLDLOCK) WHERE Id = @lid');
    const line = lineResult.recordset[0];
    if (!line) throw fail('بند التكلفة غير موجود.', 404);
    const rec = await loadForTransition(factory, line.MaintenanceId);
    await factory().input('lid', sql.Int, id)
      .query('DELETE FROM MaintenanceCostLines WHERE Id = @lid');
    await recomputeRepairCost(factory, line.MaintenanceId);
    return {
      maintenanceId: line.MaintenanceId, transactionId: rec.TransactionId,
      message: 'حُذف بند التكلفة.',
    };
  });
}

// ─── عرض السعر وفاتورة الصيانة (على العميل) ──────────────────
// لا عرض سعر شرطًا لأي خطوة؛ هو مسار اختياري لإصدار الفاتورة.
async function setQuote(maintenanceId, data = {}, auth) {
  if (!perms.canQuote(auth)) throw fail('عرض سعر الصيانة من الحسابات.', 403);
  const amount = money(data.amount);
  if (!(amount > 0)) throw fail('مبلغ عرض السعر يجب أن يكون أكبر من صفر.');
  const id = assertId(maintenanceId, 'معرّف أمر الصيانة');
  return withOrderTransaction(async (factory) => {
    const rec = await loadForTransition(factory, id);
    if (rec.CostBearer !== 'Client') {
      throw fail('عرض السعر لأمر على العميل فقط — حدّد متحمّل التكلفة أولًا.', 409);
    }
    if (rec.QuoteStatus === 'Approved') {
      throw fail('العميل وافق على عرض السعر أصلًا — لا يتغير.', 409);
    }
    await factory()
      .input('mid', sql.Int, id)
      .input('amount', sql.Decimal(18, 2), amount)
      .input('user', sql.NVarChar(100), auth.username)
      .query(`
        UPDATE DeliveryMaintenanceItems
        SET QuoteAmount = @amount, QuoteStatus = 'PendingApproval',
            QuoteDecidedAt = NULL, QuoteDecidedBy = NULL, StatusBy = @user
        WHERE MaintenanceId = @mid
      `);
    await insertAudit(factory, {
      key: id, action: 'MaintenanceQuoteSet', username: auth.username,
      newData: { QuoteAmount: amount },
    });
    return {
      maintenanceId: id, transactionId: rec.TransactionId, quoteAmount: amount,
      message: 'سُجّل عرض السعر وبانتظار موافقة العميل.',
    };
  });
}

// فاتورة موجودة ومدفوعة بالكامل تُربط فاتورةَ صيانة بلا تكرار.
async function linkPaidInvoice(maintenanceId, auth) {
  if (!perms.canQuote(auth)) throw fail('ربط فاتورة موجودة من الحسابات.', 403);
  const id = assertId(maintenanceId, 'معرّف أمر الصيانة');
  return withOrderTransaction(async (factory) => {
    const rec = await loadForTransition(factory, id);
    if (rec.CostBearer !== 'Client') {
      throw fail('ربط فاتورة موجودة لأمر على العميل فقط — حدّد متحمّل التكلفة أولًا.', 409);
    }
    if (rec.QuoteStatus === 'Approved' && rec.MaintenanceInvoiceId) {
      return {
        maintenanceId: id, transactionId: rec.TransactionId,
        message: 'عرض السعر معتمد وفاتورة الصيانة مربوطة أصلًا — لا تكرار.',
      };
    }
    const invoiceResult = await factory()
      .input('tid', sql.Int, rec.TransactionId)
      .query(`
        SELECT TransactionID, PartyID, TransactionType, InvoiceStatus,
               ReferenceNumber, GrandTotal, PaidAmount
        FROM Transactions WITH (UPDLOCK, HOLDLOCK) WHERE TransactionID = @tid
      `);
    const invoice = invoiceResult.recordset[0];
    if (!invoice) throw fail('الفاتورة المرتبطة بالأمر غير موجودة.', 404);
    if (invoice.TransactionType !== 'Sale' || invoice.InvoiceStatus === 'Cancelled') {
      throw fail('الفاتورة المرتبطة ليست فاتورة بيع سارية.', 409);
    }
    if (rec.PartyId && invoice.PartyID !== rec.PartyId) {
      throw fail('الفاتورة المرتبطة لا تخص عميل أمر الصيانة.', 409);
    }
    if (!(num(invoice.GrandTotal) > 0) || num(invoice.PaidAmount) < num(invoice.GrandTotal)) {
      throw fail('الفاتورة المرتبطة ليست مدفوعة بالكامل — يلزم عرض سعر وموافقة العميل.', 409);
    }
    await factory()
      .input('mid', sql.Int, id)
      .input('invoiceId', sql.Int, invoice.TransactionID)
      .input('amount', sql.Decimal(18, 2), money(invoice.GrandTotal))
      .input('user', sql.NVarChar(100), auth.username)
      .query(`
        UPDATE DeliveryMaintenanceItems
        SET MaintenanceInvoiceId = @invoiceId, QuoteAmount = @amount,
            QuoteStatus = 'Approved', QuoteDecidedAt = GETDATE(),
            QuoteDecidedBy = @user, StatusBy = @user
        WHERE MaintenanceId = @mid
      `);
    await insertAudit(factory, {
      key: id, action: 'MaintenanceExistingPaidInvoiceLinked', username: auth.username,
      newData: {
        QuoteAmount: money(invoice.GrandTotal),
        MaintenanceInvoiceId: invoice.TransactionID,
        ReferenceNumber: invoice.ReferenceNumber,
      },
    });
    return {
      maintenanceId: id, transactionId: rec.TransactionId,
      maintenanceInvoiceId: invoice.TransactionID,
      message: `رُبطت الفاتورة الموجودة ${invoice.ReferenceNumber || `#${invoice.TransactionID}`} المدفوعة بالكامل — خطوة عرض السعر منتهية بلا فاتورة مكررة، ويمكن بدء الإصلاح وخطة المراحل.`,
    };
  });
}

async function decideQuote(maintenanceId, data = {}, auth) {
  if (!perms.canRecordQuoteDecision(auth)) {
    throw fail('تسجيل موافقة العميل متاح للمبيعات والحسابات والإدارة.', 403);
  }
  const approved = data.approved === true;
  const id = assertId(maintenanceId, 'معرّف أمر الصيانة');
  return withOrderTransaction(async (factory) => {
    const rec = await loadForTransition(factory, id);
    if (rec.CostBearer !== 'Client' || rec.QuoteStatus !== 'PendingApproval'
      || rec.QuoteAmount == null) {
      throw fail('لا عرض سعر معلّق لهذا الأمر.', 409);
    }
    if (!approved) {
      await factory()
        .input('mid', sql.Int, id)
        .input('user', sql.NVarChar(100), auth.username)
        .query(`
          UPDATE DeliveryMaintenanceItems
          SET QuoteStatus = 'Rejected', QuoteDecidedAt = GETDATE(),
              QuoteDecidedBy = @user, Status = 'Cancelled',
              ClosedAt = GETDATE(), StatusBy = @user,
              ResolutionNotes = N'رفض العميل عرض سعر الصيانة — أُغلق بلا إصلاح.'
          WHERE MaintenanceId = @mid
        `);
      await insertAudit(factory, {
        key: id, action: 'MaintenanceClosed', username: auth.username,
        oldData: { Status: rec.Status }, newData: { QuoteRejected: true },
      });
      return {
        maintenanceId: id, transactionId: rec.TransactionId, approved: false,
        message: 'رفض العميل عرض السعر — أُغلق الأمر بلا إصلاح.',
      };
    }

    let maintenanceInvoiceId = rec.MaintenanceInvoiceId;
    if (!maintenanceInvoiceId) {
      const originalResult = await factory()
        .input('tid', sql.Int, rec.TransactionId)
        .query(`
          SELECT TransactionID, PartyID, WarehouseID, BranchID, EmpId, ReferenceNumber
          FROM Transactions WITH (UPDLOCK, HOLDLOCK) WHERE TransactionID = @tid
        `);
      const original = originalResult.recordset[0];
      if (!original) throw fail('الفاتورة الأصلية غير موجودة.', 404);

      let productId = rec.ProductId;
      let tier = 'Premium';
      if (rec.TransactionDetailId) {
        const detailResult = await factory()
          .input('did', sql.Int, rec.TransactionDetailId)
          .query('SELECT ProductID, PricingTier FROM TransactionDetails WHERE DetailID = @did');
        const detail = detailResult.recordset[0];
        if (detail) {
          productId = productId || detail.ProductID;
          if (detail.PricingTier && String(detail.PricingTier).trim()) tier = detail.PricingTier;
        }
      }
      if (!productId) {
        const firstResult = await factory()
          .input('tid', sql.Int, original.TransactionID)
          .query(`
            SELECT TOP 1 ProductID FROM TransactionDetails
            WHERE TransactionID = @tid ORDER BY DetailID
          `);
        productId = firstResult.recordset[0]?.ProductID || null;
      }
      if (!productId) {
        throw fail('لا منتج مرتبط بالأمر أو الفاتورة لإصدار فاتورة الصيانة.', 409);
      }

      const year = new Date().getFullYear();
      const prefix = `INV-${year}-`;
      const lastResult = await factory()
        .input('prefix', sql.NVarChar(20), `${prefix}%`)
        .query(`
          SELECT TOP 1 ReferenceNumber FROM Transactions WITH (UPDLOCK, HOLDLOCK)
          WHERE TransactionType = 'Sale' AND ReferenceNumber LIKE @prefix
          ORDER BY TransactionID DESC
        `);
      let next = 1;
      const lastRef = lastResult.recordset[0]?.ReferenceNumber;
      if (lastRef) {
        const parts = String(lastRef).split('-');
        if (parts.length === 3 && Number.isInteger(Number(parts[2]))) next = Number(parts[2]) + 1;
      }
      const amount = money(rec.QuoteAmount);
      const invoiceResult = await factory()
        .input('partyId', sql.Int, rec.PartyId || original.PartyID)
        .input('warehouseId', sql.Int, original.WarehouseID)
        .input('branchId', sql.Int, original.BranchID)
        .input('reference', sql.NVarChar(50), `${prefix}${String(next).padStart(5, '0')}`)
        .input('referenceType', sql.NVarChar(100), `MaintenanceOf:${id}`)
        .input('empId', sql.Int, original.EmpId)
        .input('amount', sql.Decimal(18, 2), amount)
        .input('notes', sql.NVarChar(500),
          `فاتورة صيانة — أمر #${id} على الفاتورة ${original.ReferenceNumber || `#${original.TransactionID}`}`)
        .input('user', sql.NVarChar(100), auth.username)
        .query(`
          INSERT INTO Transactions (
            TransactionDate, PartyID, TransactionType, WarehouseID, BranchID,
            ReferenceNumber, ReferenceType, EmpId, DueDate, TotalAmount,
            NetTotalAmount, PaidAmount, TotalChargesAmount, GrandTotal,
            Notes, InvoiceStatus, IsDelivered, CreatedBy, CreatedAt
          )
          OUTPUT INSERTED.TransactionID AS transactionId
          VALUES (
            GETDATE(), @partyId, 'Sale', @warehouseId, @branchId,
            @reference, @referenceType, @empId, CAST(GETDATE() AS DATE), @amount,
            @amount, 0, 0, @amount,
            @notes, 'Open', 1, @user, GETDATE()
          )
        `);
      maintenanceInvoiceId = invoiceResult.recordset[0].transactionId;
      await factory()
        .input('tid', sql.Int, maintenanceInvoiceId)
        .input('productId', sql.Int, productId)
        .input('amount', sql.Decimal(18, 2), amount)
        .input('notes', sql.NVarChar(500), `صيانة: ${rec.IssueDescription}`.slice(0, 500))
        .input('tier', sql.NVarChar(50), tier)
        .query(`
          INSERT INTO TransactionDetails (
            TransactionID, ProductID, Quantity, UnitPrice, TotalAmount, Notes, PricingTier
          )
          VALUES (@tid, @productId, 1, @amount, @amount, @notes, @tier)
        `);
    }

    await factory()
      .input('mid', sql.Int, id)
      .input('invoiceId', sql.Int, maintenanceInvoiceId)
      .input('user', sql.NVarChar(100), auth.username)
      .query(`
        UPDATE DeliveryMaintenanceItems
        SET QuoteStatus = 'Approved', QuoteDecidedAt = GETDATE(),
            QuoteDecidedBy = @user, MaintenanceInvoiceId = @invoiceId,
            StatusBy = @user
        WHERE MaintenanceId = @mid
      `);
    await insertAudit(factory, {
      key: id, action: 'MaintenanceQuoteApproved', username: auth.username,
      newData: { QuoteAmount: money(rec.QuoteAmount), MaintenanceInvoiceId: maintenanceInvoiceId },
    });
    return {
      maintenanceId: id, transactionId: rec.TransactionId, approved: true,
      maintenanceInvoiceId,
      message: 'وافق العميل وصدرت فاتورة بيع الصيانة — يمكن بدء الإصلاح.',
    };
  });
}

// ─── جزاء المتسبب (على الشركة) وإغلاق الأمر ──────────────────
async function decidePenalty(maintenanceId, data = {}, auth) {
  if (!perms.canDecidePenalty(auth)) {
    throw fail('حسم جزاء الصيانة لمدير الموارد البشرية أو مدير الإنتاج.', 403);
  }
  const waive = data.waive === true;
  const reason = String(data.reason || '').trim();
  const id = assertId(maintenanceId, 'معرّف أمر الصيانة');
  return withOrderTransaction(async (factory) => {
    const rec = await loadForTransition(factory, id);
    if (rec.CostBearer !== 'Company') {
      throw fail('الجزاء لأمر صيانة على الشركة فقط.', 409);
    }
    if (rec.PenaltyDecision) throw fail('حُسم جزاء هذا الأمر أصلًا.', 409);

    if (waive) {
      if (!reason) throw fail('سبب الإعفاء إلزامي.');
      await factory()
        .input('mid', sql.Int, id)
        .input('reason', sql.NVarChar(500), reason.slice(0, 500))
        .input('user', sql.NVarChar(100), auth.username)
        .query(`
          UPDATE DeliveryMaintenanceItems
          SET PenaltyDecision = 'Waived', PenaltyWaiveReason = @reason,
              PenaltyDecidedBy = @user, PenaltyDecidedAt = GETDATE(),
              StatusBy = @user
          WHERE MaintenanceId = @mid
        `);
      await insertAudit(factory, {
        key: id, action: 'MaintenancePenaltyWaived', username: auth.username,
        newData: { Reason: reason },
      });
      return {
        maintenanceId: id, transactionId: rec.TransactionId, waived: true,
        message: 'سُجّل الإعفاء من الجزاء بسبب مكتوب.',
      };
    }

    if (!rec.ResponsibleEmployeeId) {
      throw fail('حدّد المتسبب أولًا قبل توقيع الجزاء.', 409);
    }
    const amount = money(data.amount);
    if (!(amount > 0)) throw fail('اكتب مبلغ الجزاء.');
    const actorResult = await factory()
      .input('username', sql.NVarChar(100), auth.username)
      .query('SELECT UserID FROM Users WHERE Username = @username');
    const actor = actorResult.recordset[0];
    if (!actor) throw fail('المستخدم الحالي غير معروف.', 404);

    const penaltyResult = await factory()
      .input('employeeId', sql.Int, rec.ResponsibleEmployeeId)
      .input('amount', sql.Decimal(18, 2), amount)
      .input('targetMonth', sql.NVarChar(7), logic.penaltyTargetMonth())
      .input('reason', sql.NVarChar(1000),
        `جزاء صيانة على الشركة — أمر #${id}: ${rec.IssueDescription}${reason ? ` — ${reason}` : ''}`.slice(0, 1000))
      .input('createdBy', sql.Int, actor.UserID)
      .query(`
        INSERT INTO EmployeePenalties (
          EmployeeID, PenaltyType, FixedAmount, ComputedAmount,
          TargetMonth, Reason, Status, CreatedBy, CreatedAt
        )
        OUTPUT INSERTED.Id AS id
        VALUES (
          @employeeId, 'Amount', @amount, @amount,
          @targetMonth, @reason, 'Pending', @createdBy, GETDATE()
        )
      `);
    const penaltyId = penaltyResult.recordset[0].id;
    await factory()
      .input('mid', sql.Int, id)
      .input('penaltyId', sql.Int, penaltyId)
      .input('user', sql.NVarChar(100), auth.username)
      .query(`
        UPDATE DeliveryMaintenanceItems
        SET PenaltyId = @penaltyId, PenaltyDecision = 'Penalty',
            PenaltyDecidedBy = @user, PenaltyDecidedAt = GETDATE(),
            StatusBy = @user
        WHERE MaintenanceId = @mid
      `);
    await insertAudit(factory, {
      key: id, action: 'MaintenancePenaltyDecided', username: auth.username,
      newData: { PenaltyId: penaltyId, Amount: amount, ResponsibleEmployeeId: rec.ResponsibleEmployeeId },
    });
    const names = await orderNames(factory, {
      partyId: rec.PartyId,
      responsibleEmployeeId: rec.ResponsibleEmployeeId,
    });
    const refResult = await factory()
      .input('tid', sql.Int, rec.TransactionId)
      .query('SELECT ReferenceNumber FROM Transactions WHERE TransactionID = @tid');
    return {
      maintenanceId: id, transactionId: rec.TransactionId, penaltyId, amount,
      penaltyAmount: amount,
      transactionRef: refResult.recordset[0]?.ReferenceNumber || null,
      clientName: names.clientName || null,
      responsibleEmployeeName: names.responsibleEmployeeName || null,
      message: 'سُجّل الجزاء مرتبطًا بأمر الصيانة وبانتظار اعتماد صاحب التوقيع في شاشة الجزاءات.',
    };
  });
}

async function closeOrder(maintenanceId, data = {}, auth) {
  if (!perms.canTransition(auth)) {
    throw fail('إغلاق أمر الصيانة متاح لمدير الإنتاج ومدير المصنع والمدير.', 403);
  }
  const id = assertId(maintenanceId, 'معرّف أمر الصيانة');
  return withOrderTransaction(async (factory) => {
    const rec = await loadForTransition(factory, id);
    if (rec.Source === 'DeliveryReturn') {
      throw fail('مرتجع التسليم يُغلق بإعادة التسليم من حدث تسليم، لا من هنا.', 409);
    }
    if (rec.Status !== 'ReadyForRedelivery') {
      throw fail('الإغلاق بعد «جاهز لإعادة التسليم» فقط.', 409);
    }
    if (!rec.CostBearer) throw fail('حدّد متحمّل التكلفة أولًا.', 409);
    const block = await stagePlanBlock(factory, id);
    if (block) throw fail(block, 409);
    if (rec.CostBearer === 'Company' && !rec.PenaltyDecision) {
      throw fail('الصيانة على الشركة لا تُغلق قبل حسم الجزاء أو الإعفاء من مدير الموارد البشرية أو مدير الإنتاج.', 409);
    }
    let overrideBy = null;
    if (rec.CostBearer === 'Client' && rec.MaintenanceInvoiceId) {
      // لا عرض سعر ولا فاتورة شرطًا للإغلاق؛ إن وُجدت فاتورة
      // يُفحص سدادها فقط، والتجاوز لمدير الحسابات أو المدير.
      const invoiceResult = await factory()
        .input('tid', sql.Int, rec.MaintenanceInvoiceId)
        .query('SELECT GrandTotal, PaidAmount FROM Transactions WHERE TransactionID = @tid');
      const invoice = invoiceResult.recordset[0];
      const remaining = invoice ? money(num(invoice.GrandTotal) - num(invoice.PaidAmount)) : 0;
      if (remaining > 0) {
        if (data.paymentOverride !== true) {
          throw fail(`فاتورة الصيانة عليها متبقٍّ ${remaining.toLocaleString('en-US', { minimumFractionDigits: 2 })} ج.م — التسليم بعد السداد أو بموافقة مدير الحسابات.`, 409);
        }
        if (!perms.canOverridePayment(auth)) {
          throw fail('تجاوز شرط السداد بموافقة مدير الحسابات أو المدير فقط.', 403);
        }
        overrideBy = auth.username;
      }
    }
    const notes = data.notes && String(data.notes).trim()
      ? String(data.notes).trim().slice(0, 500) : null;
    await factory()
      .input('mid', sql.Int, id)
      .input('notes', sql.NVarChar(500), notes)
      .input('overrideBy', sql.NVarChar(100), overrideBy)
      .input('user', sql.NVarChar(100), auth.username)
      .query(`
        UPDATE DeliveryMaintenanceItems
        SET Status = 'Redelivered', ClientDeliveredAt = GETDATE(),
            ClosedAt = GETDATE(), StatusBy = @user,
            ResolutionNotes = COALESCE(@notes, ResolutionNotes),
            DeliveryOverrideBy = COALESCE(@overrideBy, DeliveryOverrideBy)
        WHERE MaintenanceId = @mid
      `);
    await insertAudit(factory, {
      key: id, action: 'MaintenanceClosed', username: auth.username,
      oldData: { Status: rec.Status },
      newData: {
        CostBearer: rec.CostBearer, PenaltyDecision: rec.PenaltyDecision,
        MaintenanceInvoiceId: rec.MaintenanceInvoiceId, DeliveryOverrideBy: overrideBy,
      },
    });
    return {
      maintenanceId: id, transactionId: rec.TransactionId,
      status: 'Redelivered', message: 'سُلّمت الصيانة للعميل وأُغلق الأمر.',
    };
  });
}

// ─── خطة مراحل الصيانة ───────────────────────────────────────
const readyCache = new Map();
async function columnReady(pool, table, column) {
  const key = `${table}.${column}`;
  if (readyCache.get(key)) return true;
  const result = await pool.request()
    .input('table', sql.NVarChar(128), `dbo.${table}`)
    .input('column', sql.NVarChar(128), column)
    .query('SELECT CASE WHEN COL_LENGTH(@table, @column) IS NULL THEN 0 ELSE 1 END AS ok');
  const ok = result.recordset[0]?.ok === 1;
  if (ok) readyCache.set(key, true);
  return ok;
}

// العاملون القابلون للإسناد: حساب مربوط بموظف نشط/إجازة؛ فرع
// المصنع، ومديرو الإنتاج والمصنع ومسؤول الإنتاج من أي فرع.
async function staffOptions(pool) {
  const hasBranchCode = await columnReady(pool, 'Branches', 'BranchCode');
  const branches = await pool.request().query(`
    SELECT BranchID AS branchId, BranchNameAr AS branchName
           ${hasBranchCode ? ', BranchCode AS branchCode' : ''}
    FROM Branches WHERE IsActive = 1
  `);
  const factoryBranch = branches.recordset.find(
    (b) => String(b.branchCode || '').trim() === '3',
  ) || branches.recordset.find((b) => b.branchId === 3)
    || branches.recordset.find((b) => String(b.branchName || '').includes('مصنع'));
  const result = await pool.request().query(`
    SELECT u.UserID AS userId, u.Username AS username,
           u.employeeID AS employeeId, u.Role AS role,
           e.FullName AS fullName, e.Department AS department,
           e.BranchID AS branchId
    FROM Users u
    INNER JOIN Employees e ON e.EmployeeID = u.employeeID
    WHERE (u.IsActive IS NULL OR u.IsActive = 1)
      AND e.Status IN ('Active', 'OnLeave')
    ORDER BY e.FullName
  `);
  return result.recordset
    .filter((u) => !factoryBranch || u.branchId === factoryBranch.branchId
      || ['ProductionManager', 'FactoryManager', 'ProductionOfficer'].includes(u.role))
    .map((u) => ({
      userId: u.userId, employeeId: u.employeeId, username: u.username,
      fullName: u.fullName, department: u.department || '',
    }));
}

// اختيارات المراحل العشر بالافتراضيات من إدارة المراحل إن وُجدت.
async function planOptions(auth) {
  if (!perms.canCreatePlan(auth)) {
    throw fail('إنشاء خطة مراحل الصيانة لمدير الإنتاج ومسؤول الإنتاج ومدير المصنع والمدير.', 403);
  }
  const pool = await connectDB();
  const staff = await staffOptions(pool);
  const selections = logic.FIXED_STAGES.map((stageName, i) => ({
    stageName, sortOrder: i + 1, selected: false,
    workerUserId: null, qualityUserId: null,
    plannedStart: null, plannedEnd: null,
  }));
  try {
    if (await columnReady(pool, 'ProductionStageNames', 'DefaultResponsibleEmployeeId')) {
      const byEmployee = new Map();
      for (const s of staff) if (!byEmployee.has(s.employeeId)) byEmployee.set(s.employeeId, s);
      const defaults = await pool.request().query(`
        SELECT Name AS name,
               DefaultResponsibleEmployeeId AS workerEmployeeId,
               DefaultQualityEmployeeId AS qualityEmployeeId
        FROM ProductionStageNames
      `);
      for (const row of defaults.recordset) {
        const sel = selections.find((s) => s.stageName === row.name);
        if (!sel) continue;
        const worker = byEmployee.get(row.workerEmployeeId);
        const quality = byEmployee.get(row.qualityEmployeeId);
        if (worker) sel.workerUserId = worker.userId;
        if (quality) sel.qualityUserId = quality.userId;
      }
    }
  } catch (_) { /* الافتراضيات تحسين فقط */ }
  return { stages: logic.FIXED_STAGES, selections, staff };
}

const STAGE_SELECT = `
  SELECT s.StageId AS stageId, s.PlanId AS planId,
         s.StageName AS stageName, s.StageKind AS stageKind,
         s.SortOrder AS sortOrder, s.DurationDays AS durationDays,
         s.PlannedStart AS plannedStart, s.PlannedEnd AS plannedEnd,
         s.ActualStart AS actualStart, s.ActualEnd AS actualEnd,
         s.Status AS status, s.QualityStatus AS qualityStatus,
         s.QualityBy AS qualityBy, s.QualityAt AS qualityAt,
         s.WorkerUserId AS workerUserId, s.WorkerName AS workerName,
         s.QualityUserId AS qualityUserId, s.QualityUserName AS qualityUserName,
         s.Instructions AS instructions, s.Note AS note,
         s.ProductionApprovedBy AS productionApprovedBy,
         s.ProductionApprovedAt AS productionApprovedAt,
         s.FactoryApprovedBy AS factoryApprovedBy,
         s.FactoryApprovedAt AS factoryApprovedAt
  FROM ProductionStages s`;

function decorateStages(auth, stages) {
  return stages.map((stage) => ({
    ...stage,
    isMaintenance: true,
    actions: logic.stageActions(auth, stage, stages),
  }));
}

async function loadPlan(pool, planId, auth) {
  const planResult = await pool.request()
    .input('planId', sql.Int, planId)
    .query(`
      SELECT p.PlanId AS planId, p.PlanKind AS planKind,
             p.MaintenanceId AS maintenanceId, p.Status AS status,
             p.CreatedBy AS createdBy, p.CreatedAt AS createdAt,
             p.SavedBy AS savedBy, p.SavedAt AS savedAt,
             m.IssueDescription AS issue, m.CostBearer AS costBearer,
             m.DueDate AS dueDate, m.Status AS orderStatus,
             m.TransactionId AS transactionId,
             COALESCE(m.PartyId, t.PartyID) AS partyId,
             COALESCE(party.PartyName, txParty.PartyName) AS clientName
      FROM ProductionPlans p
      INNER JOIN DeliveryMaintenanceItems m ON m.MaintenanceId = p.MaintenanceId
      LEFT JOIN Parties party ON party.PartyID = m.PartyId
      LEFT JOIN Transactions t ON t.TransactionID = m.TransactionId
      LEFT JOIN Parties txParty ON txParty.PartyID = t.PartyID
      WHERE p.PlanId = @planId AND p.PlanKind = 'Maintenance'
    `);
  const plan = planResult.recordset[0];
  if (!plan) return null;
  const stagesResult = await pool.request()
    .input('planId', sql.Int, planId)
    .query(`${STAGE_SELECT} WHERE s.PlanId = @planId ORDER BY s.SortOrder`);
  plan.isMaintenance = true;
  plan.badge = 'صيانة';
  plan.costBearerName = plan.costBearer
    ? (logic.BEARERS[plan.costBearer] || plan.costBearer) : null;
  plan.stages = decorateStages(auth, stagesResult.recordset);
  return plan;
}

async function getPlanById(planId, auth) {
  const id = assertId(planId, 'معرّف الخطة');
  const pool = await connectDB();
  try {
    const plan = await loadPlan(pool, id, auth);
    if (!plan) return null;
    // مسؤول مرحلة أو جودتها يرى خطته ليعمل على مرحلته هو،
    // ولو لم يملك دورًا أو صلاحية عرض (لا مبالغ في الخطة).
    const assigned = plan.stages.some(
      (stage) => Number(stage.workerUserId) === Number(auth.userId)
        || Number(stage.qualityUserId) === Number(auth.userId),
    );
    const seat = isEngineerRole(auth)
      && (await seatPartyIds(pool, auth, [plan.partyId]))
        .has(Number(plan.partyId));
    if (!perms.canViewPlan(auth) && !assigned && !seat) {
      throw fail('غير مصرح بعرض خطة مراحل الصيانة.', 403);
    }
    return plan;
  } catch (error) {
    if (isMissingStorageError(error)) throw fail(MISSING_MSG);
    throw error;
  }
}

async function getPlanForOrder(maintenanceId, auth) {
  if (!perms.canViewPlan(auth) && !isEngineerRole(auth)) {
    throw fail('غير مصرح بعرض خطة مراحل الصيانة.', 403);
  }
  const id = assertId(maintenanceId, 'معرّف أمر الصيانة');
  const pool = await connectDB();
  try {
    const result = await pool.request()
      .input('mid', sql.Int, id)
      .query(`
        SELECT PlanId AS planId FROM ProductionPlans
        WHERE PlanKind = 'Maintenance' AND MaintenanceId = @mid
      `);
    const row = result.recordset[0];
    if (!row) return null;
    const plan = await loadPlan(pool, row.planId, auth);
    if (!perms.canViewPlan(auth)) {
      const assigned = plan.stages.some(
        (stage) => Number(stage.workerUserId) === Number(auth.userId)
          || Number(stage.qualityUserId) === Number(auth.userId));
      const seat = (await seatPartyIds(pool, auth, [plan.partyId]))
        .has(Number(plan.partyId));
      if (!assigned && !seat) {
        throw fail('غير مصرح بعرض خطة مراحل الصيانة.', 403);
      }
    }
    return plan;
  } catch (error) {
    if (isMissingStorageError(error)) return null;
    throw error;
  }
}

async function createPlan(maintenanceId, data = {}, auth) {
  if (!perms.canCreatePlan(auth)) {
    throw fail('إنشاء خطة مراحل الصيانة لمدير الإنتاج ومسؤول الإنتاج ومدير المصنع والمدير.', 403);
  }
  const validation = logic.validateStageSelections(data.selections);
  if (!validation.ok) throw fail(validation.message);
  const chosen = validation.chosen;
  const id = assertId(maintenanceId, 'معرّف أمر الصيانة');
  const pool = await connectDB();
  if (!(await columnReady(pool, 'ProductionPlans', 'MaintenanceId'))) {
    throw fail('شغّل سكربت maintenance-stage-plan-20261221.sql مرة واحدة أولًا.', 409);
  }
  const staff = await staffOptions(pool);
  const byUser = new Map(staff.map((s) => [s.userId, s]));
  for (const s of chosen) {
    if (!byUser.has(s.workerUserId) || !byUser.has(s.qualityUserId)) {
      throw fail(`مرحلة «${s.stageName}»: المسؤول أو مسؤول الجودة غير قابل للإسناد.`, 409);
    }
  }
  // لا عرض سعر شرطًا لدخول الصيانة مراحل الإنتاج (قرار المالك).
  const result = await withOrderTransaction(async (factory) => {
    const order = await loadForTransition(factory, id);
    const existing = await factory()
      .input('mid', sql.Int, id)
      .query(`
        SELECT PlanId AS planId FROM ProductionPlans WITH (UPDLOCK, HOLDLOCK)
        WHERE PlanKind = 'Maintenance' AND MaintenanceId = @mid
      `);
    if (existing.recordset[0]) {
      throw Object.assign(
        fail('لأمر الصيانة خطة مراحل موجودة بالفعل.', 409),
        { planId: existing.recordset[0].planId },
      );
    }
    const planResult = await factory()
      .input('mid', sql.Int, id)
      .input('user', sql.NVarChar(100), auth.username)
      .query(`
        INSERT INTO ProductionPlans (
          ExecutionOrderId, PlanKind, MaintenanceId, Status,
          CreatedBy, CreatedAt, SavedBy, SavedAt
        )
        OUTPUT INSERTED.PlanId AS planId
        VALUES (0, 'Maintenance', @mid, 'Saved', @user, GETDATE(), @user, GETDATE())
      `);
    const planId = planResult.recordset[0].planId;
    for (const s of chosen) {
      const duration = s.plannedStart
        ? Math.round((logic.dateOnly(s.plannedEnd) - logic.dateOnly(s.plannedStart)) / 86400000) + 1
        : 0;
      await factory()
        .input('planId', sql.Int, planId)
        .input('stageName', sql.NVarChar(100), s.stageName)
        .input('sortOrder', sql.Int, s.sortOrder)
        .input('duration', sql.Int, duration)
        .input('plannedStart', sql.Date, s.plannedStart)
        .input('plannedEnd', sql.Date, s.plannedEnd)
        .input('workerUserId', sql.Int, s.workerUserId)
        .input('workerName', sql.NVarChar(150), byUser.get(s.workerUserId).fullName)
        .input('qualityUserId', sql.Int, s.qualityUserId)
        .input('qualityName', sql.NVarChar(150), byUser.get(s.qualityUserId).fullName)
        .input('instructions', sql.NVarChar(1000),
          `صيانة #${id}: ${order.IssueDescription}`.slice(0, 1000))
        .input('user', sql.NVarChar(100), auth.username)
        .query(`
          INSERT INTO ProductionStages (
            PlanId, StageName, SortOrder, DurationDays, PlannedStart, PlannedEnd,
            Status, QualityStatus, WorkerUserId, WorkerName,
            QualityUserId, QualityUserName, Instructions, DatesSetBy, DatesSetAt
          )
          VALUES (
            @planId, @stageName, @sortOrder, @duration, @plannedStart, @plannedEnd,
            'Pending', 'Pending', @workerUserId, @workerName,
            @qualityUserId, @qualityName, @instructions, @user, GETDATE()
          )
        `);
    }
    await insertAudit(factory, {
      key: id, action: 'MaintenancePlanCreated', username: auth.username,
      newData: { PlanId: planId, Stages: chosen.map((s) => s.stageName) },
    });
    let clientName = 'عميل';
    if (order.PartyId) {
      const partyResult = await factory()
        .input('partyId', sql.Int, order.PartyId)
        .query('SELECT PartyName FROM Parties WHERE PartyID = @partyId');
      clientName = partyResult.recordset[0]?.PartyName || clientName;
    }
    return { planId, clientName, transactionId: order.TransactionId };
  });
  return {
    maintenanceId: id,
    planId: result.planId,
    transactionId: result.transactionId,
    clientName: result.clientName,
    workers: chosen.map((s) => ({
      username: byUser.get(s.workerUserId).username, stageName: s.stageName,
    })),
    message: 'أُنشئت خطة مراحل الصيانة ودخلت متابعة المراحل.',
  };
}

// ─── إجراءات مرحلة صيانة: مسؤولها يعمل على مرحلته هو ─────────
async function loadMaintenanceStage(factory, stageId) {
  const result = await factory()
    .input('stageId', sql.Int, stageId)
    .query(`
      SELECT s.StageId, s.PlanId, s.StageName, s.SortOrder, s.Status,
             s.QualityStatus, s.WorkerUserId, s.QualityUserId,
             s.PlannedStart, s.PlannedEnd,
             s.ProductionApprovedAt, s.FactoryApprovedAt,
             p.MaintenanceId
      FROM ProductionStages s WITH (UPDLOCK, HOLDLOCK)
      INNER JOIN ProductionPlans p ON p.PlanId = s.PlanId
      WHERE s.StageId = @stageId AND p.PlanKind = 'Maintenance'
    `);
  const stage = result.recordset[0];
  if (!stage) throw fail('ليست مرحلة صيانة.', 404);
  return {
    stageId: stage.StageId, planId: stage.PlanId, stageName: stage.StageName,
    sortOrder: stage.SortOrder, status: stage.Status,
    qualityStatus: stage.QualityStatus, workerUserId: stage.WorkerUserId,
    qualityUserId: stage.QualityUserId, plannedStart: stage.PlannedStart,
    plannedEnd: stage.PlannedEnd,
    productionApprovedAt: stage.ProductionApprovedAt,
    factoryApprovedAt: stage.FactoryApprovedAt,
    maintenanceId: stage.MaintenanceId,
  };
}

async function startStage(stageId, auth) {
  const id = assertId(stageId, 'معرّف المرحلة');
  return withOrderTransaction(async (factory) => {
    const stage = await loadMaintenanceStage(factory, id);
    if (stage.workerUserId !== auth.userId && !perms.isPlanManager(auth)) {
      throw fail('بدء المرحلة لمسؤولها أو مدير الإنتاج أو مدير المصنع.', 403);
    }
    if (stage.status !== 'Pending') throw fail('المرحلة ليست بانتظار البدء.', 409);
    if (!stage.plannedStart || !stage.plannedEnd) {
      throw fail('حدّد تاريخي بداية المرحلة ونهايتها قبل البدء.', 409);
    }
    if (!stage.qualityUserId) throw fail('حدّد مسؤول الجودة قبل البدء.', 409);
    const previous = await factory()
      .input('planId', sql.Int, stage.planId)
      .input('sortOrder', sql.Int, stage.sortOrder)
      .query(`
        SELECT TOP 1 StageName AS stageName FROM ProductionStages
        WHERE PlanId = @planId AND SortOrder < @sortOrder AND Status <> 'Done'
        ORDER BY SortOrder
      `);
    if (previous.recordset[0]) {
      throw fail(`لا تبدأ «${stage.stageName}» قبل انتهاء «${previous.recordset[0].stageName}».`, 409);
    }
    await factory().input('stageId', sql.Int, id).query(`
      UPDATE ProductionStages
      SET Status = 'Started', ActualStart = GETDATE()
      WHERE StageId = @stageId
    `);
    return {
      stageId: id, planId: stage.planId, maintenanceId: stage.maintenanceId,
      message: `بدأت مرحلة «${stage.stageName}».`,
    };
  });
}

async function finishStage(stageId, auth) {
  const id = assertId(stageId, 'معرّف المرحلة');
  return withOrderTransaction(async (factory) => {
    const stage = await loadMaintenanceStage(factory, id);
    if (stage.workerUserId !== auth.userId && !perms.isPlanManager(auth)) {
      throw fail('إنهاء المرحلة لمسؤولها أو مدير الإنتاج أو مدير المصنع.', 403);
    }
    if (stage.status !== 'Started') throw fail('المرحلة ليست جارية.', 409);
    if (!stage.qualityUserId) throw fail('لا إنهاء بلا مسؤول جودة.', 409);
    await factory().input('stageId', sql.Int, id).query(`
      UPDATE ProductionStages
      SET Status = 'Done', ActualEnd = GETDATE()
      WHERE StageId = @stageId
    `);
    return {
      stageId: id, planId: stage.planId, maintenanceId: stage.maintenanceId,
      stageName: stage.stageName,
      message: `انتهت مرحلة «${stage.stageName}» وبانتظار الاعتماد.`,
    };
  });
}

async function approveStage(stageId, data = {}, auth) {
  const id = assertId(stageId, 'معرّف المرحلة');
  const kind = String(data.kind || '');
  return withOrderTransaction(async (factory) => {
    const stage = await loadMaintenanceStage(factory, id);
    const decision = logic.stageApprovalDecision(auth, stage, kind);
    if (!decision.ok) throw fail(decision.message, decision.status);
    const sets = {
      quality: `QualityStatus = 'Approved', QualityBy = @user, QualityAt = GETDATE()`,
      production: 'ProductionApprovedBy = @user, ProductionApprovedAt = GETDATE()',
      factory: 'FactoryApprovedBy = @user, FactoryApprovedAt = GETDATE()',
    }[kind];
    await factory()
      .input('stageId', sql.Int, id)
      .input('user', sql.NVarChar(100), auth.username)
      .query(`UPDATE ProductionStages SET ${sets} WHERE StageId = @stageId`);
    return {
      stageId: id, planId: stage.planId, maintenanceId: stage.maintenanceId,
      kind, message: 'سُجّل الاعتماد.',
    };
  });
}

// أوامر مستحقة للتذكير/التصعيد (المجدول): غير المنتهية وموعدها
// خلال يومين أو متجاوز، بعلامة تدقيق واحدة لكل (أمر × موعد)
// بنفس مفاتيح بلازور حتى لا يتكرر الإشعار بين المضيفين.
async function dueOrders(todayIso) {
  const pool = await connectDB();
  const result = await pool.request()
    .input('today', sql.Date, todayIso)
    .query(`
      SELECT m.MaintenanceId AS maintenanceId, m.TransactionId AS transactionId,
             m.IssueDescription AS issueDescription, m.DueDate AS dueDate,
             t.ReferenceNumber AS transactionRef,
             COALESCE(party.PartyName, txParty.PartyName) AS clientName
      FROM DeliveryMaintenanceItems m
      INNER JOIN Transactions t ON t.TransactionID = m.TransactionId
      LEFT JOIN Parties party ON party.PartyID = m.PartyId
      LEFT JOIN Parties txParty ON txParty.PartyID = t.PartyID
      WHERE m.IsVoided = 0 AND m.DueDate IS NOT NULL
        AND m.DueDate <= DATEADD(day, 2, @today)
        AND m.Status NOT IN ('Redelivered', 'ClosedByReplacement', 'ClosedByCredit', 'Cancelled')
    `);
  return result.recordset;
}

async function claimDueMarker(action, marker, username, newData) {
  const pool = await connectDB();
  const existing = await pool.request()
    .input('action', sql.NVarChar(100), action)
    .input('marker', sql.NVarChar(200), marker)
    .query(`
      SELECT TOP 1 AuditID FROM [dbo].[Audit_Log]
      WHERE TableName = 'DeliveryMaintenanceItems'
        AND ActionType = @action AND PrimaryKeyValue = @marker
    `);
  if (existing.recordset[0]) return false;
  await insertAudit(() => pool.request(), {
    key: marker, action, username, newData,
  });
  return true;
}

module.exports = {
  normalizeArabic,
  listOrders,
  getOrder,
  searchClients,
  clientInvoices,
  employeeOptions,
  createFromComplaint,
  createBySelection,
  transitionOrder,
  setBearer,
  addCostLine,
  deleteCostLine,
  setQuote,
  linkPaidInvoice,
  decideQuote,
  decidePenalty,
  closeOrder,
  planOptions,
  getPlanById,
  getPlanForOrder,
  createPlan,
  startStage,
  finishStage,
  approveStage,
  dueOrders,
  claimDueMarker,
};
