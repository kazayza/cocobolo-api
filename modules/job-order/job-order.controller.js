// ============================================================
// Module C — متحكم مراجعة الجوب أوردر وورقته وأمر التنفيذ
// والعينة الواحدة. مرآة بلازور عند 301b3e9. البوابات على
// الخادم دائمًا، ولا أسعار ولا تكاليف في أي رد، ولا مبالغ في
// الإشعارات. فشل الإشعار لا يُفشل العملية أبدًا.
// ============================================================

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const policy = require('../../shared/authorization.policy');
const deliveryDates = require('../../shared/delivery-dates');
const logic = require('./job-order.logic');
const gallery = require('./job-order.gallery');
const q = require('./job-order.queries');
const { createNotification } = require('../notifications/notifications.queries');
const penalties = require('../employee-penalties/employee-penalties.queries');

const { sql } = q;

function fail(res, status, message) {
  return res.status(status).json({ success: false, message });
}
function ok(res, message, data = {}) {
  return res.json({ success: true, message, ...data });
}

// رسالة الخطأ المعروضة للمستخدم (بند بيومى 6): لا اسم سكربت
// أو جدول أو رسالة قاعدة بيانات خام أبدًا. الرسائل المقصودة
// للمستخدم تحمل statusCode صريحًا (رسائل «غير مفعّل بعد»
// العامة من الاستعلامات)، وما عداها يرجع برسالة عامة.
function publicMessage(err, fallback) {
  if (err && err.statusCode && err.message) return err.message;
  return fallback;
}
function actorName(auth) {
  return String(auth?.username || '').trim() || 'System';
}
function intParam(value) {
  const n = Number.parseInt(value, 10);
  return Number.isInteger(n) && n > 0 ? n : null;
}

// اليوم بتوقيت القاهرة (نطاق عمل الشركة) كتاريخ فقط UTC.
function cairoToday() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date());
  const get = (type) => Number(parts.find((p) => p.type === type)?.value);
  return new Date(Date.UTC(get('year'), get('month') - 1, get('day')));
}

function shownDate(auth, date, transactionDate) {
  if (!date) return null;
  const shown = deliveryDates.displayDate(
    date, transactionDate, deliveryDates.canSeeRealDate(auth));
  return logic.isoDate(shown);
}

async function sendNotices(notices, actor) {
  for (const notice of notices || []) {
    const recipients = [...new Map((notice.recipients || [])
      .filter((name) => String(name || '').trim())
      .map((name) => [String(name).toLowerCase(), name])).values()];
    for (const recipientUser of recipients) {
      if (String(recipientUser).toLowerCase() === String(actor).toLowerCase()) continue;
      try {
        await createNotification({
          title: notice.title,
          message: notice.message,
          recipientUser,
          relatedTable: notice.relatedTable || null,
          relatedId: notice.relatedId ?? null,
          formName: notice.formName || null,
          createdBy: actor,
        });
      } catch (_) { /* الإشعار لا يُفشل العملية */ }
    }
  }
}

// بوابة العرض مع فحص مقعد المهندس الصفي عند الحاجة.
async function canViewExecution(auth, pool) {
  if (policy.jobOrder.canViewExecution(auth)) return true;
  return q.isEngineerAccount(pool, auth);
}
async function canViewReview(auth, pool) {
  if (policy.jobOrder.canViewReview(auth)) return true;
  return q.isEngineerAccount(pool, auth);
}

// أسماء مبيعات محمية: منشئو مدير الحسابات لا يظهر اسمهم لغير
// أصحاب الرؤية (SalesLabelsAsync: «غير ظاهر»).
async function protectedCreators(pool, auth) {
  if (policy.invoices.canSeeProtectedAccountManagerInvoices(auth)) return new Set();
  const names = await q.roleUsernamesAll(pool, 'AccountManager');
  return new Set(names.map((n) => n.toLowerCase()));
}

// ─── قائمة أوامر التنفيذ ─────────────────────────────────────
async function listExecutionOrders(req, res) {
  try {
    const auth = req.auth;
    const pool = await q.connectDB();
    if (!(await canViewExecution(auth, pool))) {
      return fail(res, 403, 'أوامر التنفيذ لأصحاب صلاحيتها وطاقم المصنع والإنتاج والمهندسين فقط.');
    }
    const canApprove = policy.jobOrder.canApproveExecution(auth);
    const partyId = intParam(req.query.partyId);
    const slice = ['all', 'running', 'partial', 'done', 'waiting']
      .includes(req.query.slice) ? req.query.slice : 'all';
    const search = String(req.query.search || '').trim().toLowerCase();

    let onlyIds = null;
    if (!canApprove) {
      const visible = new Set();
      if (await q.tableReady(pool, 'ExecutionOrders')) {
        const orders = await pool.request().query(
          'SELECT DISTINCT TransactionId AS id FROM ExecutionOrders');
        for (const row of orders.recordset) visible.add(Number(row.id));
      }
      const delivered = await pool.request().query(`
        SELECT TransactionID AS id FROM Transactions
        WHERE TransactionType = 'Sale'
          AND (InvoiceStatus IS NULL OR InvoiceStatus <> 'Cancelled')
          AND IsDelivered = 1`);
      for (const row of delivered.recordset) visible.add(Number(row.id));
      if (await q.tableReady(pool, 'InvoiceDeliveries')) {
        const events = await pool.request().query(`
          SELECT DISTINCT ev.TransactionId AS id
          FROM InvoiceDeliveries ev
          INNER JOIN Transactions t ON t.TransactionID = ev.TransactionId
          WHERE ISNULL(ev.IsVoided, 0) = 0 AND t.TransactionType = 'Sale'
            AND (t.InvoiceStatus IS NULL OR t.InvoiceStatus <> 'Cancelled')`);
        for (const row of events.recordset) visible.add(Number(row.id));
      }
      onlyIds = [...visible];
      if (onlyIds.length === 0) {
        return ok(res, '', {
          rows: [], counts: { all: 0, running: 0, partial: 0, done: 0, waiting: 0 },
          permissions: { canApprove },
        });
      }
    }

    const heads = [];
    const readHeads = async (chunk) => {
      const request = pool.request();
      let where = `t.TransactionType = 'Sale'
        AND (t.InvoiceStatus IS NULL OR t.InvoiceStatus <> 'Cancelled')`;
      if (partyId) {
        request.input('partyId', sql.Int, partyId);
        where += ' AND t.PartyID = @partyId';
      }
      if (chunk) where += ` AND t.TransactionID IN (${q.inParams(request, 'h', chunk)})`;
      const result = await request.query(`
        SELECT t.TransactionID AS invoiceId, t.ReferenceNumber AS referenceNumber,
               t.TransactionDate AS transactionDate, t.DueDate AS dueDate,
               t.PartyID AS partyId, t.CreatedBy AS createdBy, t.EmpId AS empId,
               p.PartyName AS partyName, p.Phone AS partyPhone
        FROM Transactions t
        INNER JOIN Parties p ON p.PartyID = t.PartyID
        WHERE ${where}
        ORDER BY t.TransactionDate DESC, t.TransactionID DESC`);
      heads.push(...result.recordset);
    };
    if (onlyIds == null) await readHeads(null);
    else {
      for (let i = 0; i < onlyIds.length; i += 500) {
        await readHeads(onlyIds.slice(i, i + 500));
      }
      heads.sort((a, b) => new Date(b.transactionDate) - new Date(a.transactionDate));
    }

    const ids = heads.map((h) => Number(h.invoiceId));
    const ordersByInvoice = new Map();
    const countsByInvoice = new Map();
    if (ids.length > 0 && (await q.tableReady(pool, 'ExecutionOrders'))) {
      for (let i = 0; i < ids.length; i += 500) {
        const request = pool.request();
        const list = q.inParams(request, 'o', ids.slice(i, i + 500));
        const result = await request.query(`
          SELECT ExecutionOrderId AS executionOrderId,
                 TransactionId AS invoiceId, Status AS status,
                 CreatedAt AS createdAt, DueDate AS dueDate
          FROM ExecutionOrders WHERE TransactionId IN (${list})
          ORDER BY ExecutionOrderId DESC`);
        for (const row of result.recordset) {
          const key = Number(row.invoiceId);
          if (!ordersByInvoice.has(key)) ordersByInvoice.set(key, row);
        }
      }
    }
    if (ids.length > 0) {
      for (let i = 0; i < ids.length; i += 500) {
        const request = pool.request();
        const list = q.inParams(request, 'c', ids.slice(i, i + 500));
        const result = await request.query(`
          SELECT TransactionID AS invoiceId, COUNT(*) AS itemCount
          FROM TransactionDetails WHERE TransactionID IN (${list})
          GROUP BY TransactionID`);
        for (const row of result.recordset) {
          countsByInvoice.set(Number(row.invoiceId), Number(row.itemCount));
        }
      }
    }
    const marks = await q.deliveryMarks(pool, ids);
    const hidden = await protectedCreators(pool, auth);
    const peopleCache = new Map();
    const peopleOf = async (head) => {
      const key = `${head.partyId}|${head.createdBy || ''}|${head.empId ?? ''}`;
      if (!peopleCache.has(key)) {
        peopleCache.set(key, await q.peopleNames(
          pool, head.partyId, head.createdBy, head.empId));
      }
      return peopleCache.get(key);
    };

    const todayMs = logic.dateOnlyMs(cairoToday());
    const rows = [];
    for (const head of heads) {
      const invoiceId = Number(head.invoiceId);
      const order = ordersByInvoice.get(invoiceId) || null;
      const mark = marks.get(invoiceId) || null;
      const finished = mark?.finished === true;
      const partial = Boolean(mark?.started) && !finished;
      const people = await peopleOf(head);
      const salesName = head.createdBy
        && hidden.has(String(head.createdBy).toLowerCase())
        ? 'غير ظاهر' : people.salesName;
      const deliveryShown = shownDate(auth, head.dueDate, head.transactionDate);
      const row = {
        invoiceId,
        partyId: head.partyId,
        partyName: head.partyName,
        partyPhone: head.partyPhone || null,
        invoiceNumber: String(head.referenceNumber || '').trim() || String(invoiceId),
        itemCount: countsByInvoice.get(invoiceId) || 0,
        designName: people.designName,
        executionName: people.executionName,
        salesName,
        invoiceDate: logic.isoDate(head.transactionDate),
        deliveryDate: deliveryShown,
        approved: Boolean(order),
        executionOrderId: order?.executionOrderId ?? null,
        orderStatus: order?.status ?? null,
        approvedAt: order ? logic.isoDate(order.createdAt) : null,
        orderDueDate: order ? shownDate(auth, order.dueDate, head.transactionDate) : null,
        finished,
        partial,
        finishedOn: finished ? mark.finishedOn : null,
        stateText: logic.rowStateText({ finished, partial, approved: Boolean(order) }),
        late: !finished && deliveryShown != null
          && logic.dateOnlyMs(deliveryShown) < todayMs,
      };
      rows.push(row);
    }
    const visibleRows = canApprove ? rows
      : rows.filter((r) => r.approved || r.finished || r.partial);
    const counts = {
      all: visibleRows.length,
      running: visibleRows.filter((r) => logic.inSlice(r, 'running')).length,
      partial: visibleRows.filter((r) => logic.inSlice(r, 'partial')).length,
      done: visibleRows.filter((r) => logic.inSlice(r, 'done')).length,
      waiting: visibleRows.filter((r) => logic.inSlice(r, 'waiting')).length,
    };
    const filtered = visibleRows.filter((row) => {
      if (!logic.inSlice(row, slice)) return false;
      if (!search) return true;
      const haystack = [row.invoiceNumber, row.partyName, row.partyPhone,
        row.designName, row.executionName, row.salesName]
        .filter(Boolean).join(' ').toLowerCase();
      return haystack.includes(search);
    });
    return ok(res, '', { rows: filtered, counts, permissions: { canApprove } });
  } catch (err) {
    return fail(res, err.statusCode || 500, publicMessage(err, 'تعذر تحميل أوامر التنفيذ.'));
  }
}

// ─── العينة الموحدة (لقطة الأمر + دفعة القشرة والدهان) ──────
async function sampleView(pool, auth, orderId) {
  const snapshot = await q.sampleSnapshot(pool, orderId);
  const batch = await q.sampleBatch(pool, orderId);
  const isResponsible = auth?.employeeId != null
    && snapshot.responsibleEmployeeId != null
    && Number(auth.employeeId) === Number(snapshot.responsibleEmployeeId);
  const canDeliver = snapshot.required && !snapshot.deliveredAt
    && (isResponsible || policy.jobOrder.canDeliverSampleByRole(auth));
  const canPlan = policy.jobOrder.canPlanSample(auth);
  return {
    ready: snapshot.ready,
    required: snapshot.required,
    stateText: logic.sampleStateText(snapshot),
    note: snapshot.note,
    imagePath: snapshot.imagePath,
    dueAt: snapshot.dueAt,
    deliveredAt: snapshot.deliveredAt,
    responsibleEmployeeId: snapshot.responsibleEmployeeId,
    responsibleName: snapshot.responsibleName,
    batch: batch ? {
      ...batch,
      statusText: logic.sampleBatchStatusText(batch, cairoToday()),
      expired: logic.sampleBatchExpired(batch, cairoToday()),
      locked: logic.sampleBatchLocked(batch),
    } : null,
    batchStatusText: logic.sampleBatchStatusText(batch, cairoToday()),
    permissions: {
      canDeliver,
      canSend: canPlan && !logic.sampleBatchLocked(batch),
      canDecide: canPlan && batch?.status === 'Pending',
      canRelease: canPlan && logic.sampleBatchExpired(batch, cairoToday()),
    },
  };
}

// اعتماد العميل لهذه الفاتورة: أمر تنفيذ موجود (معتمد أو بانتظار
// إعادة اعتماد بعد طلب تعديل) أو موافقة عميل مسجلة في جولة
// المراجعة الحالية. طلب تعديل العميل يفتح جولة جديدة فيزول القفل.
async function clientApprovedOfInvoice(pool, invoice) {
  if (await q.executionOrderOfInvoice(pool, invoice.invoiceId)) return true;
  if (!(await reviewTablesReady(pool))) return false;
  const result = await pool.request()
    .input('partyId', sql.Int, invoice.partyId)
    .input('invoiceId', sql.Int, invoice.invoiceId)
    .input('kind', sql.NVarChar(30), logic.KIND.ClientApproved)
    .query(`SELECT TOP 1 r.ReviewId AS reviewId
            FROM dbo.JobOrderReviews r
            INNER JOIN dbo.JobOrderReviewStates st
              ON st.PartyId = r.PartyId
             AND st.TransactionId = r.TransactionId
             AND st.RoundNo = r.RoundNo
            WHERE r.PartyId = @partyId AND r.TransactionId = @invoiceId
              AND r.Kind = @kind`);
  return result.recordset.length > 0;
}

// سجل تعيين/تغيير مهندس التنفيذ من Audit_Log الموجود (نفس جدول
// سجل اعتماد أمر التنفيذ)، الأحدث أولًا.
async function executionAssignHistory(pool, partyId) {
  if (!(await q.tableReady(pool, 'Audit_Log'))) return [];
  const result = await pool.request()
    .input('partyKey', sql.NVarChar(200), String(partyId))
    .query(`SELECT TOP 10 AuditID AS auditId, ActionType AS actionType,
                   OldData AS oldData, NewData AS newData,
                   ActionDate AS actionDate, LoginName AS loginName
            FROM Audit_Log
            WHERE TableName = N'JobOrderEngineers'
              AND PrimaryKeyValue = @partyKey
              AND ActionType IN (N'ExecutionEngineerAssigned',
                                 N'ExecutionEngineerChanged')
            ORDER BY ActionDate DESC, AuditID DESC`);
  const parse = (value) => {
    try { return value ? JSON.parse(value) : {}; } catch (_) { return {}; }
  };
  return result.recordset.map((row) => {
    const oldData = parse(row.oldData);
    const newData = parse(row.newData);
    return {
      auditId: row.auditId,
      isChange: row.actionType === 'ExecutionEngineerChanged',
      oldName: oldData.ExecutionName || null,
      newName: newData.ExecutionName || null,
      reason: newData.Reason || null,
      invoiceId: newData.InvoiceId ?? null,
      invoiceNumber: newData.InvoiceNumber || null,
      partyName: newData.PartyName || null,
      clientApproved: newData.ClientApproved === true,
      assignedBy: row.loginName || null,
      assignedAt: logic.isoDateTime(row.actionDate),
    };
  });
}

// ─── تفاصيل أمر تنفيذ فاتورة ─────────────────────────────────
async function getExecutionOrder(req, res) {
  try {
    const auth = req.auth;
    const invoiceId = intParam(req.params.invoiceId);
    if (!invoiceId) return fail(res, 400, 'اختر الفاتورة أولًا.');
    const pool = await q.connectDB();
    if (!(await canViewExecution(auth, pool))) {
      return fail(res, 403, 'أمر التنفيذ لأصحاب صلاحيته وطاقم المصنع والإنتاج والمهندسين فقط.');
    }
    const invoice = await q.getInvoice(pool, invoiceId);
    if (!invoice) return fail(res, 404, 'الفاتورة غير موجودة.');
    const order = await q.executionOrderOfInvoice(pool, invoiceId);
    const marks = await q.deliveryMarks(pool, [invoiceId]);
    const mark = marks.get(invoiceId) || null;
    const finished = mark?.finished === true;
    const partial = Boolean(mark?.started) && !finished;
    const changePending = order?.status === 'ChangeRequested';
    const people = await q.peopleNames(pool, invoice.partyId, invoice.createdBy, invoice.empId);
    const hidden = await protectedCreators(pool, auth);
    const salesName = invoice.createdBy
      && hidden.has(String(invoice.createdBy).toLowerCase())
      ? 'غير ظاهر' : people.salesName;
    const details = await q.invoiceDetails(pool, invoiceId);
    const delivered = await q.deliveredQtyByDetail(pool, invoiceId);
    const frozenLines = order ? await q.executionLines(pool, order.executionOrderId) : [];
    const hero = await q.heroImages(pool, details.map((d) => d.productId));
    // معرض الصور: 3D المعتمدة لكل منتج وعدّ الناقص الثابت،
    // وصورة الكتالوج (hero) اقتراح فقط حتى اعتماد المهندس.
    const approvedThreeD = await q.approvedThreeD(pool, [invoiceId]);
    const gallerySummary = await gallerySummaryOfInvoice(
      pool, invoiceId, details);
    const longestPeriod = details.reduce((max, d) => Math.max(
      max, Number(d.alternativePeriod ?? d.productPeriod) || 0), 0);
    const canApprove = policy.jobOrder.canApproveExecution(auth);
    const isDesignSeat = auth?.employeeId != null
      && people.seats.designEmployeeId != null
      && Number(auth.employeeId) === Number(people.seats.designEmployeeId);
    const sample = order
      ? await sampleView(pool, auth, order.executionOrderId)
      : null;
    const lines = details.map((detail, index) => {
      const frozen = frozenLines[index] || null;
      const doneQty = delivered ? Number(delivered[detail.detailId] || 0) : 0;
      const lineFinished = doneQty + logic.QTY_EPSILON >= Number(detail.quantity);
      const effective = deliveryDates.effectiveLineDate(
        detail.deliveryDate, detail.deliveryDateIsCustom, invoice.dueDate);
      return {
        detailId: detail.detailId,
        productId: detail.productId,
        productName: frozen?.productName || detail.productName,
        alternativeId: frozen?.alternativeId ?? detail.alternativeId ?? null,
        alternativeName: frozen?.alternativeName || detail.alternativeName || null,
        quantity: Number(detail.quantity),
        periodDays: frozen?.periodDays ?? (detail.alternativePeriod ?? detail.productPeriod ?? null),
        specSnapshot: frozen?.specSnapshot || null,
        componentSnapshot: frozen?.componentSnapshot || null,
        heroImageId: hero.get(Number(detail.productId)) ?? null,
        approvedThreeD: approvedThreeD.get(
          `${invoiceId}:${Number(detail.productId)}`) || null,
        deliveryDate: shownDate(auth, effective, invoice.transactionDate),
        deliveryDateIsCustom: Boolean(detail.deliveryDateIsCustom),
        frozenText: lineFinished ? 'مثبتة بالتسليم'
          : order ? 'مثبتة عند الاعتماد' : null,
      };
    });
    const clientApproved = await clientApprovedOfInvoice(pool, invoice);
    const canAssignExecution = logic.canAssignExecution({
      auth, seats: people.seats, clientApproved,
    });
    let engineerOptions = [];
    if (canAssignExecution) {
      engineerOptions = await executionEngineerOptions(pool);
    }
    const assignHistory = await executionAssignHistory(pool, invoice.partyId);
    return ok(res, '', {
      invoice: {
        invoiceId,
        partyId: invoice.partyId,
        partyName: invoice.partyName,
        partyPhone: invoice.partyPhone || null,
        invoiceNumber: String(invoice.referenceNumber || '').trim() || String(invoiceId),
        invoiceDate: logic.isoDate(invoice.transactionDate),
        deliveryDate: shownDate(auth, invoice.dueDate, invoice.transactionDate),
        itemCount: details.length,
        longestPeriod,
      },
      people: {
        designName: people.designName,
        executionName: people.executionName,
        salesName,
        designEmployeeId: people.seats.designEmployeeId,
        executionEmployeeId: people.seats.executionEmployeeId,
      },
      order: order ? {
        executionOrderId: order.executionOrderId,
        status: order.status,
        createdBy: order.createdBy,
        createdAt: logic.isoDateTime(order.createdAt),
        periodDays: order.periodDays,
        dueDate: shownDate(auth, order.dueDate, invoice.transactionDate),
        changeNote: order.changeNote || null,
        changeRequestedBy: order.changeRequestedBy || null,
        changeRequestedAt: logic.isoDateTime(order.changeRequestedAt),
      } : null,
      stateText: logic.orderStateText({
        finished, hasOrder: Boolean(order), changePending,
      }),
      finished,
      partial,
      finishedOn: finished ? mark.finishedOn : null,
      changePending,
      sample,
      gallerySummary: {
        missingCount: gallerySummary.missingCount,
        requiredCount: gallerySummary.requiredCount,
        complete: gallerySummary.missingCount === 0,
        missingText: gallery.missingDescription(gallerySummary),
      },
      lines,
      engineerOptions,
      clientApproved,
      executionAssignHistory: assignHistory,
      permissions: {
        canApprove: canApprove && !finished && (!order || changePending),
        canRequestChange: policy.roles.admin(auth) && Boolean(order)
          && !finished && !changePending,
        canAssignExecution,
        assignExecutionIsChange: people.seats.executionEmployeeId != null,
        assignExecutionNote: isDesignSeat && clientApproved
          && people.seats.executionEmployeeId != null && !canAssignExecution
          ? 'بعد اعتماد العميل، تغيير مهندس التنفيذ لمدير المصنع أو الأدمن فقط.'
          : null,
        isDesignSeat,
        canOpenInvoice: !policy.roles.factory(auth)
          && !policy.roles.factoryManager(auth)
          && !policy.roles.productionManager(auth)
          && !policy.roles.productionOfficer(auth)
          && (policy.roles.admin(auth)
            || policy.hasClaim(auth, 'frm_PartiesInvoices:View')),
      },
    });
  } catch (err) {
    return fail(res, err.statusCode || 500, publicMessage(err, 'تعذر تحميل أمر التنفيذ.'));
  }
}

async function executionEngineerOptions(pool) {
  const result = await pool.request().query(`
    SELECT u.employeeID AS employeeId, u.Role AS role, e.FullName AS name
    FROM Users u
    INNER JOIN Employees e ON e.EmployeeID = u.employeeID
    WHERE (u.IsActive IS NULL OR u.IsActive = 1)
      AND u.employeeID IS NOT NULL AND u.Role IS NOT NULL`);
  const seen = new Map();
  for (const row of result.recordset) {
    if (String(row.role).replace(/\s+/g, '').toLowerCase() !== 'executionengineer') continue;
    if (!seen.has(Number(row.employeeId))) {
      seen.set(Number(row.employeeId), { employeeId: row.employeeId, name: row.name || '' });
    }
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name, 'ar'));
}

// تعيين/تغيير مهندس التنفيذ (بند بيومى 2): الفرض في الخادم —
// الأدمن ومدير المصنع دائمًا؛ وقبل اعتماد العميل مهندس التصميم
// المسند ومهندس التنفيذ الحالي (تحويل)؛ وبعده التغيير للأدمن
// ومدير المصنع فقط مع بقاء التعيين الأول لمهندس التصميم المسند
// إن لم يوجد مهندس تنفيذ. سبب إلزامي، وسجل في Audit_Log داخل نفس
// المعاملة، وإشعارات باسم العميل. المقعد لكل عميل (PartyId)
// كما هو موجود، لا لكل فاتورة.
async function employeeName(pool, employeeId) {
  if (employeeId == null) return null;
  const result = await pool.request()
    .input('employeeId', sql.Int, employeeId)
    .query('SELECT FullName FROM Employees WHERE EmployeeID = @employeeId');
  return result.recordset[0]?.FullName || null;
}

async function validateExecutionTarget(pool, seats, employeeId) {
  const holder = await pool.request()
    .input('employeeId', sql.Int, employeeId)
    .query(`SELECT TOP 1 Role FROM Users
            WHERE employeeID = @employeeId AND (IsActive IS NULL OR IsActive = 1)`);
  const role = holder.recordset[0]?.Role;
  if (!role || String(role).replace(/\s+/g, '').toLowerCase() !== 'executionengineer') {
    return {
      ok: false, status: 400,
      message: 'المهندس المختار ليس له دور مهندس التنفيذ أو غير مربوط بموظف.',
    };
  }
  if (seats.designEmployeeId != null
    && Number(seats.designEmployeeId) === Number(employeeId)) {
    return {
      ok: false, status: 400,
      message: 'مهندس التصميم ومهندس التنفيذ لا يكونان نفس الشخص.',
    };
  }
  return { ok: true };
}

async function assignExecutionSeat(pool, {
  invoice, employeeId, reason, auth, clientApproved,
}) {
  const partyId = invoice.partyId;
  const actor = actorName(auth);
  if (!(await q.tableReady(pool, 'JobOrderEngineers'))) {
    return { ok: false, status: 409, message: 'تعيين مهندسي الجوب أوردر غير مفعّل بعد. تواصل مع الإدارة لتفعيله.' };
  }
  const seats = await q.engineerSeats(pool, partyId);
  const verdict = logic.assignExecutionVerdict({
    auth, seats, clientApproved, employeeId, reason,
  });
  if (!verdict.ok) return verdict;
  const target = await validateExecutionTarget(pool, seats, employeeId);
  if (!target.ok) return target;

  const invoiceNumber = String(invoice.referenceNumber || '').trim()
    || `#${invoice.invoiceId}`;
  const oldEmployeeId = seats.executionEmployeeId ?? null;
  const [oldName, newName] = await Promise.all([
    employeeName(pool, oldEmployeeId),
    employeeName(pool, employeeId),
  ]);

  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  try {
    await transaction.request()
      .input('partyId', sql.Int, partyId)
      .query(`IF NOT EXISTS (SELECT 1 FROM dbo.JobOrderEngineers WHERE PartyId = @partyId)
                INSERT INTO dbo.JobOrderEngineers (PartyId) VALUES (@partyId)`);
    const updated = await transaction.request()
      .input('partyId', sql.Int, partyId)
      .input('employeeId', sql.Int, employeeId)
      .input('oldId', sql.Int, oldEmployeeId)
      .input('by', sql.NVarChar(100), actor)
      .query(`UPDATE dbo.JobOrderEngineers
              SET ExecutionEmployeeId = @employeeId,
                  ExecutionAssignedAt = GETDATE(), ExecutionAssignedBy = @by
              WHERE PartyId = @partyId
                AND ((@oldId IS NULL AND ExecutionEmployeeId IS NULL)
                     OR ExecutionEmployeeId = @oldId)`);
    if (updated.rowsAffected[0] !== 1) {
      await transaction.rollback();
      return {
        ok: false, status: 409,
        message: 'تغيّر مهندس التنفيذ أثناء الحفظ. حدّث الشاشة وحاول مرة أخرى.',
      };
    }
    await transaction.request()
      .input('partyKey', sql.NVarChar(200), String(partyId))
      .input('action', sql.NVarChar(100), verdict.isChange
        ? 'ExecutionEngineerChanged' : 'ExecutionEngineerAssigned')
      .input('oldData', sql.NVarChar(sql.MAX), JSON.stringify({
        ExecutionEmployeeId: oldEmployeeId,
        ExecutionName: oldName,
      }))
      .input('newData', sql.NVarChar(sql.MAX), JSON.stringify({
        ExecutionEmployeeId: Number(employeeId),
        ExecutionName: newName,
        Reason: verdict.reason,
        InvoiceId: invoice.invoiceId,
        InvoiceNumber: invoiceNumber,
        PartyName: invoice.partyName,
        ClientApproved: Boolean(clientApproved),
      }))
      .input('actor', sql.NVarChar(100), actor)
      .query(`INSERT INTO [dbo].[Audit_Log]
                (TableName, ActionType, PrimaryKeyValue, OldData, NewData,
                 ActionDate, LoginName, AppName, AccessUserName)
              VALUES (N'JobOrderEngineers', @action, @partyKey,
                      @oldData, @newData, GETDATE(), @actor,
                      N'COCOBOLO Flutter', @actor)`);
    await transaction.commit();
  } catch (err) {
    try { await transaction.rollback(); } catch (_) { /* تجاهل */ }
    throw err;
  }

  const [newUser, oldUser, designUser, factoryManagers, admins] = await Promise.all([
    q.usernameForEmployee(pool, employeeId),
    q.usernameForEmployee(pool, oldEmployeeId),
    q.usernameForEmployee(pool, seats.designEmployeeId),
    q.roleUsernamesAll(pool, 'FactoryManager'),
    q.roleUsernamesAll(pool, 'Admin'),
  ]);
  await sendNotices(logic.executionAssignNotice({
    partyId,
    invoiceId: invoice.invoiceId,
    partyName: invoice.partyName,
    invoiceNumber,
    oldName,
    newName: newName || 'مهندس التنفيذ',
    reason: verdict.reason,
    isChange: verdict.isChange,
    recipients: [newUser, oldUser, designUser, ...factoryManagers, ...admins]
      .filter(Boolean),
  }), actor);

  return {
    ok: true,
    isChange: verdict.isChange,
    message: verdict.isChange
      ? `تم تغيير مهندس التنفيذ للعميل ${invoice.partyName}.`
      : `تم تعيين مهندس التنفيذ للعميل ${invoice.partyName}.`,
  };
}

async function assignExecution(req, res) {
  try {
    const auth = req.auth;
    const invoiceId = intParam(req.params.invoiceId);
    const employeeId = intParam(req.body?.employeeId);
    if (!invoiceId) return fail(res, 400, 'اختر الفاتورة أولًا.');
    const pool = await q.connectDB();
    const invoice = await q.getInvoice(pool, invoiceId);
    if (!invoice) return fail(res, 404, 'الفاتورة غير موجودة.');
    const clientApproved = await clientApprovedOfInvoice(pool, invoice);
    const result = await assignExecutionSeat(pool, {
      invoice,
      employeeId,
      reason: req.body?.reason,
      auth,
      clientApproved,
    });
    if (!result.ok) return fail(res, result.status, result.message);
    return ok(res, result.message, { isChange: result.isChange });
  } catch (err) {
    return fail(res, err.statusCode || 500, publicMessage(err, 'تعذر تعيين مهندس التنفيذ.'));
  }
}

// حفظ صورة مرفوعة تحت uploads كما في بلازور، وإرجاع مسارها.
function saveUpload(folderParts, kind, file) {
  const ext = logic.imageExtension(file.originalname);
  const folder = path.join(process.cwd(), 'uploads', ...folderParts.map(String));
  fs.mkdirSync(folder, { recursive: true });
  const stored = `${kind ? `${kind}-` : ''}${crypto.randomUUID().replace(/-/g, '')}${ext}`;
  fs.writeFileSync(path.join(folder, stored), file.buffer);
  return `/uploads/${folderParts.join('/')}/${stored}`;
}

function validateUpload(file, label) {
  const error = logic.sampleFileError(file, label);
  if (error) return error;
  if (!logic.contentMatchesType(file.buffer, logic.imageExtension(file.originalname))) {
    return `${label} تكون JPG أو PNG أو WEBP.`;
  }
  return null;
}

// ─── اعتماد أمر التنفيذ / إعادة الاعتماد ────────────────────
async function approveExecution(req, res) {
  try {
    const auth = req.auth;
    const invoiceId = intParam(req.params.invoiceId);
    if (!invoiceId) return fail(res, 400, 'اختر الفاتورة أولًا.');
    if (!policy.jobOrder.canApproveExecution(auth)) {
      return fail(res, 403, 'اعتماد أمر التنفيذ للمبيعات بمستوياتها أو الأدمن.');
    }
    const pool = await q.connectDB();
    const invoice = await q.getInvoice(pool, invoiceId);
    if (!invoice) return fail(res, 404, 'الفاتورة غير موجودة.');
    const existing = await q.executionOrderOfInvoice(pool, invoiceId);
    const changePending = existing?.status === 'ChangeRequested';
    if (existing && !changePending) {
      return fail(res, 409, 'أمر التنفيذ معتمد أصلًا. إعادة الاعتماد بعد طلب تعديل الأدمن فقط.');
    }
    const marks = await q.deliveryMarks(pool, [invoiceId]);
    if (marks.get(invoiceId)?.finished) {
      return fail(res, 409, 'الفاتورة تم تسليمها. أمر التنفيذ منتهٍ ولا يُعتمد من جديد.');
    }
    const details = await q.invoiceDetails(pool, invoiceId);
    if (details.length === 0) {
      return fail(res, 400, 'لا يمكن الاعتماد. الفاتورة لا تحتوي على منتجات.');
    }
    const seats = await q.engineerSeats(pool, invoice.partyId);
    const isDesignSeat = auth?.employeeId != null
      && seats.designEmployeeId != null
      && Number(auth.employeeId) === Number(seats.designEmployeeId);
    const selectedExec = intParam(req.body?.executionEmployeeId);
    if (isDesignSeat && seats.executionEmployeeId == null && !selectedExec) {
      return fail(res, 400, 'اختر مهندس التنفيذ. الإسناد إلزامي مع اعتمادك.');
    }
    // الاعتماد نفسه بعد اعتماد العميل: تعيين أول ممكن لمهندس
    // التصميم المسند أو مدير المصنع أو الأدمن، والتغيير لمدير
    // المصنع أو الأدمن فقط، وبسبب إلزامي — ويُتحقق قبل الاعتماد حتى لا
    // يُعتمد الأمر ثم يفشل التعيين.
    const execChange = selectedExec != null
      && Number(selectedExec) !== Number(seats.executionEmployeeId);
    if (execChange) {
      const verdict = logic.assignExecutionVerdict({
        auth,
        seats,
        clientApproved: true,
        employeeId: selectedExec,
        reason: req.body?.executionAssignReason,
      });
      if (!verdict.ok) return fail(res, verdict.status, verdict.message);
      const target = await validateExecutionTarget(pool, seats, selectedExec);
      if (!target.ok) return fail(res, target.status, target.message);
    }

    // تجميد العينة عند الاعتماد الأول (PrepareChoiceAsync).
    const sampleRequired = !changePending
      && (req.body?.sampleRequired === true
        || req.body?.sampleRequired === 'true'
        || req.body?.sampleRequired === '1');
    let freeze = null;
    if (!changePending) {
      if (!sampleRequired) {
        freeze = { required: false, note: null, imagePath: null, responsibleEmployeeId: null };
      } else {
        const note = String(req.body?.sampleNote || '').trim();
        if (!note) return fail(res, 400, 'اكتب وصف العينة المطلوبة.');
        const file = req.file || null;
        const fileError = validateUpload(file, 'صورة العينة');
        if (fileError) return fail(res, 400, fileError);
        if (!(await q.columnReady(pool, 'ExecutionOrders', 'SampleImagePath'))) {
          return fail(res, 409, 'صورة العينة غير مفعّلة بعد. تواصل مع الإدارة لتفعيلها.');
        }
        const responsible = seats.executionEmployeeId ?? selectedExec;
        if (!responsible) {
          return fail(res, 400, 'العينة مطلوبة. عيّن مهندس التنفيذ قبل اعتماد أمر التنفيذ.');
        }
        let imagePath;
        try {
          imagePath = saveUpload(['execution-samples', invoiceId], '', file);
        } catch (_) {
          return fail(res, 500, 'تعذر حفظ صورة العينة.');
        }
        freeze = {
          required: true,
          note: note.slice(0, 500),
          imagePath,
          responsibleEmployeeId: responsible,
        };
      }
    }

    const questions = await q.standardQuestions(pool);
    const components = await q.componentsOfProducts(
      pool, details.map((d) => d.productId));
    const componentsByProduct = new Map();
    for (const component of components) {
      const key = Number(component.productId);
      const list = componentsByProduct.get(key) || [];
      list.push(component);
      componentsByProduct.set(key, list);
    }
    const productAnswers = await q.specAnswers(
      pool, 'Product', details.map((d) => d.productId));
    const alternativeAnswers = await q.specAnswers(
      pool, 'Alternative', details.map((d) => d.alternativeId));
    const lines = details.map((detail) => {
      const ownerAnswers = detail.alternativeId
        ? alternativeAnswers.get(Number(detail.alternativeId))
        : productAnswers.get(Number(detail.productId));
      const parts = componentsByProduct.get(Number(detail.productId)) || [];
      return {
        productId: detail.productId,
        productName: detail.productName || `منتج ${detail.productId}`,
        alternativeId: detail.alternativeId ?? null,
        alternativeName: detail.alternativeName || null,
        quantity: Number(detail.quantity),
        periodDays: detail.alternativePeriod ?? detail.productPeriod ?? null,
        specSnapshot: logic.specSnapshotText(questions, ownerAnswers || []),
        componentSnapshot: parts.length === 0 ? null
          : parts.map((p) => `${p.componentName} × ${logic.formatQty(p.quantity)}`).join('، '),
      };
    });
    const approvalDate = cairoToday();
    const { days, due } = logic.approvalDueDate(approvalDate, lines);
    const delivered = await q.deliveredQtyByDetail(pool, invoiceId);
    const shift = logic.shiftCustomBatches({
      details, deliveredByDetail: delivered, oldDue: invoice.dueDate, newDue: due,
    });
    const actor = actorName(auth);
    const changeRequester = existing?.changeRequestedBy || null;

    const transaction = new sql.Transaction(pool);
    await transaction.begin();
    let orderId = existing?.executionOrderId ?? null;
    try {
      if (changePending) {
        await transaction.request()
          .input('orderId', sql.Int, orderId)
          .query('DELETE FROM ExecutionOrderLines WHERE ExecutionOrderId = @orderId');
        await transaction.request()
          .input('orderId', sql.Int, orderId)
          .input('days', sql.Int, days)
          .input('due', sql.Date, due)
          .query(`UPDATE ExecutionOrders
                  SET Status = 'Approved', PeriodDays = @days, DueDate = @due,
                      ChangeNote = NULL, ChangeRequestedBy = NULL,
                      ChangeRequestedAt = NULL
                  WHERE ExecutionOrderId = @orderId`);
      } else {
        const inserted = await transaction.request()
          .input('invoiceId', sql.Int, invoiceId)
          .input('actor', sql.NVarChar(100), actor)
          .input('days', sql.Int, days)
          .input('due', sql.Date, due)
          .query(`INSERT INTO ExecutionOrders
                    (TransactionId, Status, CreatedBy, CreatedAt, PeriodDays, DueDate)
                  OUTPUT INSERTED.ExecutionOrderId AS orderId
                  VALUES (@invoiceId, 'Approved', @actor, GETDATE(), @days, @due)`);
        orderId = inserted.recordset[0].orderId;
      }
      for (const line of lines) {
        await transaction.request()
          .input('orderId', sql.Int, orderId)
          .input('productId', sql.Int, line.productId)
          .input('productName', sql.NVarChar(300), line.productName)
          .input('alternativeId', sql.Int, line.alternativeId)
          .input('alternativeName', sql.NVarChar(300), line.alternativeName)
          .input('quantity', sql.Decimal(18, 3), line.quantity)
          .input('periodDays', sql.Int, line.periodDays)
          .input('specSnapshot', sql.NVarChar(sql.MAX), line.specSnapshot)
          .input('componentSnapshot', sql.NVarChar(sql.MAX), line.componentSnapshot)
          .query(`INSERT INTO ExecutionOrderLines
                    (ExecutionOrderId, ProductID, ProductName, AlternativeId,
                     AlternativeName, Quantity, PeriodDays, SpecSnapshot,
                     ComponentSnapshot)
                  VALUES (@orderId, @productId, @productName, @alternativeId,
                          @alternativeName, @quantity, @periodDays,
                          @specSnapshot, @componentSnapshot)`);
      }
      for (const item of shift.shifts) {
        await transaction.request()
          .input('detailId', sql.Int, item.detailId)
          .input('after', sql.Date, new Date(`${item.after}T00:00:00Z`))
          .query(`UPDATE TransactionDetails SET DeliveryDate = @after
                  WHERE DetailID = @detailId`);
      }
      await transaction.request()
        .input('invoiceId', sql.Int, invoiceId)
        .input('due', sql.Date, due)
        .input('actor', sql.NVarChar(100), actor)
        .query(`UPDATE Transactions
                SET DueDate = @due, EditBy = @actor, EditAt = GETDATE()
                WHERE TransactionID = @invoiceId`);
      if (freeze && (await q.columnReady(pool, 'ExecutionOrders', 'SampleRequired'))) {
        const hasImage = await q.columnReady(pool, 'ExecutionOrders', 'SampleImagePath');
        await transaction.request()
          .input('orderId', sql.Int, orderId)
          .input('required', sql.Bit, freeze.required)
          .input('note', sql.NVarChar(500), freeze.note)
          .input('responsible', sql.Int, freeze.responsibleEmployeeId)
          .input('image', sql.NVarChar(500), freeze.imagePath)
          .query(`UPDATE ExecutionOrders
                  SET SampleRequired = @required, SampleNote = @note,
                      SampleDueAt = CASE WHEN @required = 1
                        THEN DATEADD(DAY, ${logic.SAMPLE_DUE_DAYS}, GETDATE())
                        ELSE NULL END,
                      SampleResponsibleEmployeeId = @responsible
                      ${hasImage ? ', SampleImagePath = @image' : ''}
                  WHERE ExecutionOrderId = @orderId`);
      }
      await transaction.request()
        .input('invoiceId', sql.Int, invoiceId)
        .input('actor', sql.NVarChar(100), actor)
        .input('oldData', sql.NVarChar(sql.MAX), JSON.stringify({
          DueDate: logic.isoDate(invoice.dueDate), Reason: 'قبل اعتماد أمر التنفيذ',
        }))
        .input('newData', sql.NVarChar(sql.MAX), JSON.stringify({
          DueDate: logic.isoDate(due),
          Reason: `اعتماد أمر التنفيذ. تاريخ الاعتماد زائد ${days} يوم.`,
          Lines: shift.shifts,
        }))
        .query(`INSERT INTO [dbo].[Audit_Log]
                  (TableName, ActionType, PrimaryKeyValue, OldData, NewData,
                   ActionDate, LoginName, AppName, AccessUserName)
                VALUES (N'Transactions', N'ExecutionApprovalDate',
                        CAST(@invoiceId AS NVARCHAR(200)), @oldData, @newData,
                        GETDATE(), @actor, N'COCOBOLO Flutter', @actor)`);
      await transaction.commit();
    } catch (err) {
      try { await transaction.rollback(); } catch (_) { /* تجاهل */ }
      return fail(res, 500,
        'تعذر حفظ الاعتماد. تواصل مع الإدارة ثم أعد المحاولة.');
    }

    const invoiceNumber = String(invoice.referenceNumber || '').trim()
      || `#${invoiceId}`;
    const sampleNow = changePending
      ? (await q.sampleSnapshot(pool, orderId)).required : sampleRequired;
    const [factoryManagers, productionManagers, execution, invite] = await Promise.all([
      q.roleUsernamesAll(pool, 'FactoryManager'),
      q.roleUsernamesAll(pool, 'ProductionManager'),
      q.executionRecipients(pool, invoice.partyId),
      q.executionInviteRecipients(pool, invoice.partyId),
    ]);
    await sendNotices(logic.approvedNotices({
      partyId: invoice.partyId,
      invoiceId,
      executionOrderId: orderId,
      partyName: invoice.partyName,
      invoiceNumber,
      dueDateText: logic.slashDate(due),
      sampleRequired: sampleNow,
      managerRecipients: [...factoryManagers, ...productionManagers],
      executionRecipients: execution,
      inviteRecipients: invite,
    }), actor);

    let assignWarning = null;
    if (execChange) {
      const assign = await assignExecutionSeat(pool, {
        invoice,
        employeeId: selectedExec,
        reason: req.body?.executionAssignReason,
        auth,
        clientApproved: true,
      });
      if (!assign.ok) assignWarning = assign.message;
    } else if (!selectedExec && seats.executionEmployeeId == null) {
      const designHolder = seats.designEmployeeId != null
        ? await q.usernameForEmployee(pool, seats.designEmployeeId) : null;
      if (designHolder) {
        await sendNotices([{
          title: 'إسناد مهندس التنفيذ',
          message: `${invoiceNumber}: اعتُمد أمر التنفيذ للعميل ${invoice.partyName} ولم يُسنَّد مهندس تنفيذ بعد. عيّن مهندس التنفيذ من صفحة أمر التنفيذ.`,
          formName: `sales/invoices/${invoiceId}/execution`,
          relatedTable: 'Transactions',
          relatedId: invoiceId,
          recipients: [designHolder],
        }], actor);
      }
    }
    if (changePending && changeRequester) {
      await sendNotices([{
        title: 'إعادة اعتماد أمر التنفيذ',
        message: `تمت معالجة طلب التعديل وإعادة اعتماد أمر التنفيذ للعميل ${invoice.partyName} (فاتورة ${invoiceNumber}). تاريخ التسليم ${logic.slashDate(due)}.`,
        formName: `sales/invoices/${invoiceId}/execution`,
        relatedTable: 'Transactions',
        relatedId: invoiceId,
        recipients: [changeRequester],
      }], actor);
    }
    const message = changePending
      ? `تمت معالجة طلب التعديل وإعادة الاعتماد. تاريخ التسليم ${logic.slashDate(due)} على الأمر والفاتورة.${shift.note}`
      : `تم الاعتماد. تاريخ التسليم ${logic.slashDate(due)} على الأمر والفاتورة.${shift.note}`;
    return ok(res, assignWarning ? `${message} ${assignWarning}` : message, {
      executionOrderId: orderId,
      dueDate: logic.isoDate(due),
      periodDays: days,
    });
  } catch (err) {
    return fail(res, err.statusCode || 500, publicMessage(err, 'تعذر اعتماد أمر التنفيذ.'));
  }
}

// طلب تعديل الأدمن على أمر معتمد.
async function requestChange(req, res) {
  try {
    const auth = req.auth;
    const invoiceId = intParam(req.params.invoiceId);
    if (!invoiceId) return fail(res, 400, 'اختر الفاتورة أولًا.');
    if (!policy.roles.admin(auth)) {
      return fail(res, 403, 'طلب تعديل أمر التنفيذ للأدمن فقط.');
    }
    const note = String(req.body?.note || '').trim();
    if (!note) return fail(res, 400, 'اكتب سبب طلب التعديل.');
    const pool = await q.connectDB();
    const invoice = await q.getInvoice(pool, invoiceId);
    if (!invoice) return fail(res, 404, 'الفاتورة غير موجودة.');
    const order = await q.executionOrderOfInvoice(pool, invoiceId);
    if (!order) return fail(res, 409, 'لا يوجد أمر تنفيذ معتمد لطلب تعديله.');
    if (order.status === 'ChangeRequested') {
      return fail(res, 409, 'طلب التعديل مسجل أصلًا وينتظر إعادة الاعتماد.');
    }
    const marks = await q.deliveryMarks(pool, [invoiceId]);
    if (marks.get(invoiceId)?.finished) {
      return fail(res, 409, 'الفاتورة تم تسليمها. لا يجوز طلب تعديل أمر التنفيذ.');
    }
    await pool.request()
      .input('orderId', sql.Int, order.executionOrderId)
      .input('note', sql.NVarChar(1000), note.slice(0, 1000))
      .input('actor', sql.NVarChar(100), actorName(auth))
      .query(`UPDATE ExecutionOrders
              SET Status = 'ChangeRequested', ChangeNote = @note,
                  ChangeRequestedBy = @actor, ChangeRequestedAt = GETDATE()
              WHERE ExecutionOrderId = @orderId AND Status <> 'ChangeRequested'`);
    return ok(res, 'سُجّل طلب التعديل. عدّل الفاتورة والمواصفات ثم أعد الاعتماد.', {});
  } catch (err) {
    return fail(res, err.statusCode || 500, publicMessage(err, 'تعذر تسجيل طلب التعديل.'));
  }
}

// ─── مراجعة الجوب أوردر لكل فاتورة ───────────────────────────
async function reviewTablesReady(pool) {
  return (await q.tableReady(pool, 'JobOrderReviewStates'))
    && (await q.tableReady(pool, 'JobOrderReviews'))
    && (await q.columnReady(pool, 'JobOrderReviewStates', 'TransactionId'))
    && (await q.columnReady(pool, 'JobOrderReviews', 'TransactionId'));
}

// EnsureStateAsync: تبنّي آمن للصفوف القديمة عند فاتورة واحدة.
async function ensureReviewState(pool, partyId, invoiceId) {
  const scoped = await pool.request()
    .input('partyId', sql.Int, partyId)
    .input('invoiceId', sql.Int, invoiceId)
    .query(`SELECT CASE WHEN EXISTS (
              SELECT 1 FROM dbo.JobOrderReviewStates
              WHERE PartyId = @partyId AND TransactionId = @invoiceId)
            THEN 1 ELSE 0 END AS ok`);
  if (scoped.recordset[0]?.ok === 1) return true;
  const legacy = await pool.request()
    .input('partyId', sql.Int, partyId)
    .query(`SELECT CASE WHEN EXISTS (
              SELECT 1 FROM dbo.JobOrderReviewStates
              WHERE PartyId = @partyId AND TransactionId IS NULL)
            THEN 1 ELSE 0 END AS ok`);
  if (legacy.recordset[0]?.ok === 1) {
    const count = await pool.request()
      .input('partyId', sql.Int, partyId)
      .query(`SELECT COUNT(*) AS n FROM Transactions t
              WHERE t.PartyID = @partyId AND t.TransactionType = 'Sale'
                AND (t.InvoiceStatus IS NULL OR t.InvoiceStatus <> 'Cancelled')
                AND EXISTS (SELECT 1 FROM TransactionDetails d
                            WHERE d.TransactionID = t.TransactionID)`);
    if (Number(count.recordset[0]?.n) === 1) {
      await pool.request()
        .input('partyId', sql.Int, partyId)
        .input('invoiceId', sql.Int, invoiceId)
        .query(`UPDATE dbo.JobOrderReviewStates SET TransactionId = @invoiceId
                WHERE PartyId = @partyId AND TransactionId IS NULL`);
      await pool.request()
        .input('partyId', sql.Int, partyId)
        .input('invoiceId', sql.Int, invoiceId)
        .query(`UPDATE dbo.JobOrderReviews SET TransactionId = @invoiceId
                WHERE PartyId = @partyId AND TransactionId IS NULL`);
      return true;
    }
  }
  try {
    await pool.request()
      .input('partyId', sql.Int, partyId)
      .input('invoiceId', sql.Int, invoiceId)
      .query(`IF NOT EXISTS (
                SELECT 1 FROM dbo.JobOrderReviewStates
                WHERE PartyId = @partyId AND TransactionId = @invoiceId)
                INSERT INTO dbo.JobOrderReviewStates (PartyId, TransactionId)
                VALUES (@partyId, @invoiceId)`);
    return true;
  } catch (err) {
    if (err.number === 2601 || err.number === 2627) {
      const now = await pool.request()
        .input('partyId', sql.Int, partyId)
        .input('invoiceId', sql.Int, invoiceId)
        .query(`SELECT CASE WHEN EXISTS (
                  SELECT 1 FROM dbo.JobOrderReviewStates
                  WHERE PartyId = @partyId AND TransactionId = @invoiceId)
                THEN 1 ELSE 0 END AS ok`);
      return now.recordset[0]?.ok === 1;
    }
    throw err;
  }
}

async function readReviewState(pool, partyId, invoiceId) {
  const result = await pool.request()
    .input('partyId', sql.Int, partyId)
    .input('invoiceId', sql.Int, invoiceId)
    .query(`SELECT RoundNo, Phase, FactoryCloseKind, ProductionCloseKind,
                   FollowUpSentAt
            FROM dbo.JobOrderReviewStates
            WHERE PartyId = @partyId AND TransactionId = @invoiceId`);
  const row = result.recordset[0];
  if (!row) {
    return {
      roundNo: 1, phase: logic.PHASE.Reviewing,
      factoryCloseKind: null, productionCloseKind: null, followUpSentAt: null,
    };
  }
  return {
    roundNo: row.RoundNo,
    phase: row.Phase,
    factoryCloseKind: row.FactoryCloseKind || null,
    productionCloseKind: row.ProductionCloseKind || null,
    followUpSentAt: row.FollowUpSentAt || null,
  };
}

async function readReviewEntries(pool, partyId, invoiceId) {
  const result = await pool.request()
    .input('partyId', sql.Int, partyId)
    .input('invoiceId', sql.Int, invoiceId)
    .query(`SELECT TOP 20 ReviewId, RoundNo, Kind, Body, TargetSeat,
                   AffectsCost, CreatedBy, CreatedAt
            FROM dbo.JobOrderReviews
            WHERE PartyId = @partyId AND TransactionId = @invoiceId
            ORDER BY ReviewId DESC`);
  return result.recordset.reverse().map((row) => ({
    reviewId: row.ReviewId,
    roundNo: row.RoundNo,
    kind: row.Kind,
    kindText: logic.kindText(row.Kind, row.TargetSeat),
    body: row.Body,
    targetSeat: row.TargetSeat || null,
    affectsCost: row.AffectsCost === true || row.AffectsCost === 1,
    createdBy: row.CreatedBy,
    createdAt: logic.isoDateTime(row.CreatedAt),
  }));
}

// ApprovedOrderAtAsync: الاعتماد = التسليم − المدة، وإلا الإنشاء.
async function approvedOrderAt(pool, invoiceId) {
  if (!(await q.tableReady(pool, 'ExecutionOrders'))) return null;
  const result = await pool.request()
    .input('invoiceId', sql.Int, invoiceId)
    .query(`SELECT TOP 1 CreatedAt, DueDate, PeriodDays
            FROM ExecutionOrders
            WHERE TransactionId = @invoiceId AND Status = 'Approved'
            ORDER BY CreatedAt DESC`);
  const row = result.recordset[0];
  if (!row) return null;
  if (Number(row.PeriodDays) > 0 && row.DueDate) {
    return new Date(logic.dateOnlyMs(row.DueDate)
      - Number(row.PeriodDays) * 86400000);
  }
  return row.CreatedAt ? new Date(row.CreatedAt) : null;
}

async function partyInvoices(pool, partyId) {
  const result = await pool.request()
    .input('partyId', sql.Int, partyId)
    .query(`SELECT t.TransactionID AS invoiceId,
                   t.ReferenceNumber AS referenceNumber,
                   t.TransactionDate AS transactionDate,
                   (SELECT COUNT(*) FROM TransactionDetails d
                    WHERE d.TransactionID = t.TransactionID) AS itemCount
            FROM Transactions t
            WHERE t.PartyID = @partyId AND t.TransactionType = 'Sale'
              AND (t.InvoiceStatus IS NULL OR t.InvoiceStatus <> 'Cancelled')
            ORDER BY t.TransactionDate DESC, t.TransactionID DESC`);
  return result.recordset.map((row) => ({
    invoiceId: row.invoiceId,
    invoiceNumber: String(row.referenceNumber || '').trim() || String(row.invoiceId),
    invoiceDate: logic.isoDate(row.transactionDate),
    itemCount: Number(row.itemCount),
  }));
}

async function getReview(req, res) {
  try {
    const auth = req.auth;
    const invoiceId = intParam(req.params.invoiceId);
    if (!invoiceId) return fail(res, 400, 'اختر فاتورة المراجعة أولًا.');
    const pool = await q.connectDB();
    if (!(await canViewReview(auth, pool))) {
      return fail(res, 403, 'مراجعة الجوب أوردر لأصحاب صلاحيتها وطاقم المصنع والإنتاج والمهندسين فقط.');
    }
    const invoice = await q.getInvoice(pool, invoiceId);
    if (!invoice) return fail(res, 404, 'الفاتورة غير موجودة.');
    const people = await q.peopleNames(
      pool, invoice.partyId, invoice.createdBy, invoice.empId);
    const details = await q.invoiceDetails(pool, invoiceId);
    const hero = await q.heroImages(pool, details.map((d) => d.productId));
    const base = {
      invoice: {
        invoiceId,
        partyId: invoice.partyId,
        partyName: invoice.partyName,
        invoiceNumber: String(invoice.referenceNumber || '').trim()
          || String(invoiceId),
        invoiceDate: logic.isoDate(invoice.transactionDate),
      },
      invoices: await partyInvoices(pool, invoice.partyId),
      people: {
        designName: people.designName,
        executionName: people.executionName,
        salesName: people.salesName,
      },
      products: details.map((d) => ({
        detailId: d.detailId,
        productId: d.productId,
        productName: d.productName,
        alternativeName: d.alternativeName || null,
        quantity: Number(d.quantity),
        heroImageId: hero.get(Number(d.productId)) ?? null,
      })),
      // حركات الصور لتبويب «السجل» في مركز المراجعة (بند 6):
      // من مصدر المعرض الحالي نفسه كما تُسجَّل فعلًا (رفع/
      // اعتماد/حذف/استبدال/لا ينطبق/إعفاء وإلغاء الحالة)،
      // آخر 50 حركة. لا توحيد مع مصدر الويب قبل مخططه (بند 5).
      // فشل قراءة السجل لا يُسقط المراجعة نفسها.
      photoMovements: await q.galleryMovements(pool, invoiceId)
        .catch(() => []),
      photoMovementsLimit: 50,
    };
    if (!(await reviewTablesReady(pool))) {
      return ok(res, '', {
        ...base, ready: false,
        message: 'مراجعة الجوب أوردر غير مفعّلة بعد. تواصل مع الإدارة لتفعيلها.',
      });
    }
    if (!(await ensureReviewState(pool, invoice.partyId, invoiceId))) {
      return ok(res, '', {
        ...base, ready: false,
        message: 'مراجعة كل فاتورة على حدة غير مفعّلة بعد. تواصل مع الإدارة لتفعيلها.',
      });
    }
    const state = await readReviewState(pool, invoice.partyId, invoiceId);
    const entries = await readReviewEntries(pool, invoice.partyId, invoiceId);
    const approvedOrder = await approvedOrderAt(pool, invoiceId);
    const closed = logic.reviewClosed({
      approvedOrder: Boolean(approvedOrder), entries, roundNo: state.roundNo,
    });
    const approvedAt = closed
      ? (approvedOrder || (() => {
        const entry = [...entries].reverse().find(
          (e) => e.roundNo === state.roundNo
            && e.kind === logic.KIND.ClientApproved);
        return entry ? new Date(entry.createdAt) : null;
      })())
      : null;
    const actor = logic.reviewActor(auth, people.seats);
    const gallerySummary = await gallerySummaryOfInvoice(
      pool, invoiceId, details);
    const responsibility = logic.reviewResponsibility({
      actor, state, closed, people,
    });
    const roundEntries = entries.filter(
      (e) => Number(e.roundNo) === Number(state.roundNo));
    return ok(res, '', {
      ...base,
      ready: true,
      phase: state.phase,
      phaseText: logic.phaseText(state.phase, closed),
      roundNo: state.roundNo,
      factoryCloseKind: state.factoryCloseKind,
      factoryCloseText: logic.closeText(state.factoryCloseKind),
      productionCloseKind: state.productionCloseKind,
      productionCloseText: logic.closeText(state.productionCloseKind),
      closed,
      approvedAt: approvedAt ? logic.isoDate(approvedAt) : null,
      entries,
      entriesLimit: 20,
      roundEntries,
      lastEntry: entries.length ? entries[entries.length - 1] : null,
      yourTurn: responsibility.yourTurn,
      requiredNow: responsibility.requiredNow,
      responsible: responsibility.responsible,
      gallerySummary: {
        missingCount: gallerySummary.missingCount,
        requiredCount: gallerySummary.requiredCount,
        readyCount: gallerySummary.requiredCount
          - gallerySummary.missingCount,
        complete: gallerySummary.missingCount === 0,
        missingText: gallery.missingDescription(gallerySummary),
      },
      actions: logic.reviewActions(actor, state, closed),
    });
  } catch (err) {
    return fail(res, err.statusCode || 500, publicMessage(err, 'تعذر تحميل المراجعة.'));
  }
}

async function addReviewEntry(req, res) {
  try {
    const auth = req.auth;
    const invoiceId = intParam(req.params.invoiceId);
    if (!invoiceId) return fail(res, 400, 'اختر فاتورة المراجعة أولًا.');
    const pool = await q.connectDB();
    if (!(await canViewReview(auth, pool))) {
      return fail(res, 403, 'مراجعة الجوب أوردر لأصحاب صلاحيتها وطاقم المصنع والإنتاج والمهندسين فقط.');
    }
    const invoice = await q.getInvoice(pool, invoiceId);
    if (!invoice) return fail(res, 404, 'الفاتورة غير موجودة.');
    if (!(await reviewTablesReady(pool))) {
      return fail(res, 409, 'مراجعة الجوب أوردر غير مفعّلة بعد. تواصل مع الإدارة لتفعيلها.');
    }
    if (!(await ensureReviewState(pool, invoice.partyId, invoiceId))) {
      return fail(res, 409, 'مراجعة كل فاتورة على حدة غير مفعّلة بعد. تواصل مع الإدارة لتفعيلها.');
    }
    const partyId = invoice.partyId;
    const invoiceNumber = String(invoice.referenceNumber || '').trim()
      || `#${invoiceId}`;
    const state = await readReviewState(pool, partyId, invoiceId);
    const seats = await q.engineerSeats(pool, partyId);
    const actor = logic.reviewActor(auth, seats);
    const by = actorName(auth);
    const existingEntries = await readReviewEntries(pool, partyId, invoiceId);
    const closed = logic.reviewClosed({
      approvedOrder: Boolean(await approvedOrderAt(pool, invoiceId)),
      entries: existingEntries, roundNo: state.roundNo,
    });
    const kind = String(req.body?.kind || '');
    const target = req.body?.target ? String(req.body.target) : null;
    const seat = req.body?.seat ? String(req.body.seat) : null;
    const affectsCost = req.body?.affectsCost === true;
    const verdict = logic.validateReviewEntry({
      kind, body: req.body?.body, target, seat, actor, state, closed,
    });
    if (!verdict.ok) return fail(res, verdict.status, verdict.message);
    const text = verdict.text;
    if (kind === logic.KIND.Finish) {
      const details = await q.invoiceDetails(pool, invoiceId);
      const summary = await gallerySummaryOfInvoice(pool, invoiceId, details);
      if (summary.missingCount > 0) {
        return fail(res, 409,
          'إنهاء المراجعة بعد اكتمال الصور المطلوبة. الناقص: '
          + `${gallery.missingDescription(summary) || summary.missingCount}.`);
      }
    }

    await pool.request()
      .input('partyId', sql.Int, partyId)
      .input('invoiceId', sql.Int, invoiceId)
      .input('roundNo', sql.Int, state.roundNo)
      .input('kind', sql.NVarChar(30), kind)
      .input('body', sql.NVarChar(1000), text)
      .input('target', sql.NVarChar(20), target)
      .input('affectsCost', sql.Bit, kind === logic.KIND.Change && affectsCost)
      .input('by', sql.NVarChar(100), by)
      .query(`INSERT INTO dbo.JobOrderReviews
                (PartyId, TransactionId, RoundNo, Kind, Body, TargetSeat,
                 AffectsCost, CreatedBy)
              VALUES (@partyId, @invoiceId, @roundNo, @kind, @body, @target,
                      @affectsCost, @by)`);

    if (kind === logic.KIND.Finish) {
      await pool.request()
        .input('partyId', sql.Int, partyId)
        .input('invoiceId', sql.Int, invoiceId)
        .query(`UPDATE dbo.JobOrderReviewStates
                SET Phase = 'WaitingManagers', ExecutionFinishedAt = GETDATE()
                WHERE PartyId = @partyId AND TransactionId = @invoiceId
                  AND Phase = 'Reviewing'`);
      const [factoryManagers, productionManagers] = await Promise.all([
        q.roleUsernamesAll(pool, 'FactoryManager'),
        q.roleUsernamesAll(pool, 'ProductionManager'),
      ]);
      await sendNotices(logic.notifyManagers({
        partyId, invoiceId, partyName: invoice.partyName, invoiceNumber,
        recipients: [...factoryManagers, ...productionManagers],
      }), by);
      return ok(res, 'انتهت المراجعة. وصل الإشعار لمدير المصنع ومدير الإنتاج.', {});
    }

    if (kind === logic.KIND.Inquiry) {
      const recipients = target === logic.TARGET.Design
        ? await q.designRecipients(pool, partyId)
        : await q.salesRecipients(pool, partyId);
      await sendNotices(logic.notifyInquiry({
        partyId, invoiceId, partyName: invoice.partyName, invoiceNumber,
        text, recipients,
      }), by);
      return ok(res, 'تم إرسال الاستفسار.', {});
    }

    if (kind === logic.KIND.Preliminary || kind === logic.KIND.Change) {
      const column = seat === logic.SEAT.Factory
        ? 'FactoryCloseKind' : 'ProductionCloseKind';
      await pool.request()
        .input('partyId', sql.Int, partyId)
        .input('invoiceId', sql.Int, invoiceId)
        .input('kind', sql.NVarChar(30), kind)
        .query(`UPDATE dbo.JobOrderReviewStates SET ${column} = @kind
                WHERE PartyId = @partyId AND TransactionId = @invoiceId
                  AND Phase = 'WaitingManagers' AND ${column} IS NULL`);
      const sent = await trySendFollowUp(pool, invoice, invoiceNumber, by);
      return ok(res, sent
        ? 'أُغلق الدور، ووصل الإشعار لمتابعة العميل.'
        : 'أُغلق الدور. الإشعار ينتظر إغلاق المدير الآخر.', {});
    }

    if (kind === logic.KIND.ClientApproved) {
      const recipients = await q.concernedRecipients(pool, partyId);
      await sendNotices(logic.clientApprovedNotice({
        partyId, invoiceId, partyName: invoice.partyName, recipients,
      }), by);
      return ok(res, 'سُجّلت موافقة العميل. المراجعة معتمدة ومنتهية.', {});
    }

    if (kind === logic.KIND.ClientChange) {
      await pool.request()
        .input('partyId', sql.Int, partyId)
        .input('invoiceId', sql.Int, invoiceId)
        .query(`UPDATE dbo.JobOrderReviewStates
                SET RoundNo = RoundNo + 1, Phase = 'Reviewing',
                    ExecutionFinishedAt = NULL, FactoryCloseKind = NULL,
                    ProductionCloseKind = NULL, FollowUpSentAt = NULL
                WHERE PartyId = @partyId AND TransactionId = @invoiceId
                  AND Phase = 'FollowUp'`);
      const recipients = await q.concernedRecipients(pool, partyId);
      await sendNotices(logic.clientChangeNotice({
        partyId, invoiceId, partyName: invoice.partyName, text, recipients,
      }), by);
      return ok(res, 'سُجّل طلب تعديل العميل. عادت المراجعة لمهندس التنفيذ بجولة جديدة.', {});
    }

    return ok(res, 'تم التسجيل.', {});
  } catch (err) {
    return fail(res, err.statusCode || 500, publicMessage(err, 'تعذر تسجيل المراجعة.'));
  }
}

// TrySendFollowUpAsync: طلب التعديل يغلب، ومرة واحدة بالحارس.
async function trySendFollowUp(pool, invoice, invoiceNumber, actor) {
  const partyId = invoice.partyId;
  const invoiceId = invoice.invoiceId;
  const state = await readReviewState(pool, partyId, invoiceId);
  if (state.phase !== logic.PHASE.WaitingManagers
    || !state.factoryCloseKind || !state.productionCloseKind
    || state.followUpSentAt) return false;
  const entries = await readReviewEntries(pool, partyId, invoiceId);
  const roundChanges = entries.filter(
    (e) => e.roundNo === state.roundNo && e.kind === logic.KIND.Change);
  const marked = await pool.request()
    .input('partyId', sql.Int, partyId)
    .input('invoiceId', sql.Int, invoiceId)
    .query(`UPDATE dbo.JobOrderReviewStates
            SET Phase = 'FollowUp', FollowUpSentAt = GETDATE()
            WHERE PartyId = @partyId AND TransactionId = @invoiceId
              AND FollowUpSentAt IS NULL
              AND FactoryCloseKind IS NOT NULL
              AND ProductionCloseKind IS NOT NULL`);
  if (marked.rowsAffected[0] !== 1) return false;
  const recipients = await q.followUpRecipients(pool, partyId);
  await sendNotices([logic.followUpNotice({
    partyId, invoiceId, partyName: invoice.partyName, invoiceNumber,
    changeBodies: roundChanges.map((e) => e.body), recipients,
  })], actor);
  if (roundChanges.some((e) => e.affectsCost)) {
    const [factoryRole, factoryManagers, execution] = await Promise.all([
      q.roleUsernamesAll(pool, 'factory'),
      q.roleUsernamesAll(pool, 'FactoryManager'),
      q.executionRecipients(pool, partyId),
    ]);
    await sendNotices(logic.costReviewNotices({
      partyId,
      partyName: invoice.partyName,
      reason: logic.COST_CHANGE_REASON,
      factoryRecipients: [...factoryRole, ...factoryManagers],
      executionRecipients: execution,
    }), actor);
  }
  return true;
}

async function reopenReview(req, res) {
  try {
    const auth = req.auth;
    const invoiceId = intParam(req.params.invoiceId);
    if (!invoiceId) return fail(res, 400, 'اختر فاتورة المراجعة أولًا.');
    const pool = await q.connectDB();
    const invoice = await q.getInvoice(pool, invoiceId);
    if (!invoice) return fail(res, 404, 'الفاتورة غير موجودة.');
    if (!(await reviewTablesReady(pool))) {
      return fail(res, 409, 'مراجعة الجوب أوردر غير مفعّلة بعد. تواصل مع الإدارة لتفعيلها.');
    }
    const seats = await q.engineerSeats(pool, invoice.partyId);
    const actor = logic.reviewActor(auth, seats);
    const state = await readReviewState(pool, invoice.partyId, invoiceId);
    const entries = await readReviewEntries(pool, invoice.partyId, invoiceId);
    const closed = logic.reviewClosed({
      approvedOrder: Boolean(await approvedOrderAt(pool, invoiceId)),
      entries, roundNo: state.roundNo,
    });
    const reason = String(req.body?.reason || '').trim().slice(0, 1000);
    if (closed) {
      // بعد الإغلاق: مديرا المصنع والإنتاج والأدمن فقط،
      // وتُسجّل حركة Reopen في الجولة الجديدة.
      if (!actor.canReopenClosed) {
        return fail(res, 403,
          'إعادة المراجعة بعد الإغلاق لمدير المصنع أو مدير الإنتاج أو الأدمن فقط.');
      }
    } else if (!actor.canFinish) {
      return fail(res, 403, 'إعادة الفتح لمهندس التنفيذ.');
    }
    const updated = await pool.request()
      .input('partyId', sql.Int, invoice.partyId)
      .input('invoiceId', sql.Int, invoiceId)
      .query(`UPDATE dbo.JobOrderReviewStates
              SET RoundNo = RoundNo + 1, Phase = 'Reviewing',
                  ExecutionFinishedAt = NULL, FactoryCloseKind = NULL,
                  ProductionCloseKind = NULL, FollowUpSentAt = NULL
              WHERE PartyId = @partyId AND TransactionId = @invoiceId
                ${closed ? '' : "AND Phase = 'FollowUp'"}`);
    if (updated.rowsAffected[0] !== 1) {
      return fail(res, 409, 'لا توجد متابعة مغلقة لإعادة فتحها.');
    }
    const newState = await readReviewState(pool, invoice.partyId, invoiceId);
    await pool.request()
      .input('partyId', sql.Int, invoice.partyId)
      .input('invoiceId', sql.Int, invoiceId)
      .input('roundNo', sql.Int, newState.roundNo)
      .input('body', sql.NVarChar(1000),
        reason || 'أُعيدت المراجعة لمهندس التنفيذ.')
      .input('by', sql.NVarChar(100), actorName(auth))
      .query(`INSERT INTO dbo.JobOrderReviews
                (PartyId, TransactionId, RoundNo, Kind, Body, TargetSeat,
                 AffectsCost, CreatedBy)
              VALUES (@partyId, @invoiceId, @roundNo, N'Reopen', @body,
                      NULL, 0, @by)`);
    const recipients = await q.concernedRecipients(pool, invoice.partyId);
    await sendNotices(logic.concernedNotice({
      partyId: invoice.partyId, invoiceId,
      title: 'إعادة المراجعة لمهندس التنفيذ',
      message: `جوب أوردر العميل ${invoice.partyName}: أُعيدت المراجعة `
        + `لمهندس التنفيذ بجولة جديدة.${reason ? ` السبب: ${reason}` : ''}`,
      recipients,
    }), actorName(auth));
    return ok(res, 'عادت المراجعة إلى مهندس التنفيذ.', {});
  } catch (err) {
    return fail(res, err.statusCode || 500, publicMessage(err, 'تعذر إعادة فتح المراجعة.'));
  }
}

// ─── ملف الجوب أوردر للعميل: المقاعد وطلب رأي وتحويل التصميم ──
async function opinionRecipients(pool) {
  const result = await pool.request().query(`
    SELECT u.Username AS username, u.Role AS role,
           u.employeeID AS employeeId, e.FullName AS name
    FROM Users u
    LEFT JOIN Employees e ON e.EmployeeID = u.employeeID
    WHERE (u.IsActive IS NULL OR u.IsActive = 1)
      AND u.Username IS NOT NULL AND u.Role IS NOT NULL`);
  const labels = {
    executionengineer: 'مهندس تنفيذ',
    factorymanager: 'مدير مصنع',
    productionmanager: 'مدير إنتاج',
  };
  const seen = new Map();
  for (const row of result.recordset) {
    const role = String(row.role).replace(/\s+/g, '').toLowerCase();
    if (!labels[role]) continue;
    const key = String(row.username).toLowerCase();
    if (seen.has(key)) continue;
    seen.set(key, {
      username: row.username,
      name: row.name || row.username,
      role,
      roleLabel: labels[role],
      employeeId: row.employeeId ?? null,
    });
  }
  return [...seen.values()]
    .sort((a, b) => a.name.localeCompare(b.name, 'ar'));
}

async function designEngineerOptions(pool) {
  const result = await pool.request().query(`
    SELECT u.employeeID AS employeeId, u.Role AS role, e.FullName AS name
    FROM Users u
    INNER JOIN Employees e ON e.EmployeeID = u.employeeID
    WHERE (u.IsActive IS NULL OR u.IsActive = 1)
      AND u.employeeID IS NOT NULL AND u.Role IS NOT NULL`);
  const seen = new Map();
  for (const row of result.recordset) {
    if (String(row.role).replace(/\s+/g, '').toLowerCase()
      !== 'designengineer') continue;
    if (!seen.has(Number(row.employeeId))) {
      seen.set(Number(row.employeeId),
        { employeeId: row.employeeId, name: row.name || '' });
    }
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name, 'ar'));
}

async function partyRow(pool, partyId) {
  const result = await pool.request()
    .input('partyId', sql.Int, partyId)
    .query(`SELECT PartyID AS partyId, PartyName AS partyName,
                   Phone AS phone
            FROM Parties WHERE PartyID = @partyId`);
  return result.recordset[0] || null;
}

// سياق ملف العميل داخل شاشة الجوب أوردر: مقاعد المهندسين
// وموظف المبيعات وفواتير العميل بأمر تنفيذها وعينتها وأعلام
// الشريط العلوي والمقاعد من الخادم. بلا أسعار ولا تكاليف.
async function getFileContext(req, res) {
  try {
    const auth = req.auth;
    const partyId = intParam(req.params.partyId);
    if (!partyId) return fail(res, 400, 'اختر العميل أولًا.');
    const pool = await q.connectDB();
    if (!(await canViewReview(auth, pool))) {
      return fail(res, 403, 'ملف الجوب أوردر لأصحاب صلاحيته وطاقم المصنع والإنتاج والمهندسين فقط.');
    }
    const party = await partyRow(pool, partyId);
    if (!party) return fail(res, 404, 'العميل غير موجود.');
    const invoices = await partyInvoices(pool, partyId);
    const invoiceRows = [];
    for (const inv of invoices) {
      const invoice = await q.getInvoice(pool, inv.invoiceId);
      const order = invoice
        ? await q.executionOrderOfInvoice(pool, inv.invoiceId) : null;
      const sample = order
        ? await sampleView(pool, auth, order.executionOrderId) : null;
      const clientApproved = invoice
        ? await clientApprovedOfInvoice(pool, invoice) : false;
      invoiceRows.push({
        ...inv,
        hasExecutionOrder: Boolean(order),
        executionOrderId: order?.executionOrderId ?? null,
        orderStatus: order?.status || null,
        clientApproved,
        sample: sample ? {
          required: sample.required,
          stateText: sample.stateText,
          note: sample.note,
          imagePath: sample.imagePath,
          responsibleName: sample.responsibleName,
        } : null,
      });
    }
    const latest = invoices.length
      ? await q.getInvoice(pool, invoices[0].invoiceId) : null;
    const people = await q.peopleNames(
      pool, partyId, latest?.createdBy, latest?.empId);
    const seats = people.seats;
    const canRequestOpinion = policy.jobOrder.canRequestOpinion(auth);
    const canTransferDesign = policy.roles.admin(auth)
      || logic.isDesignSeat(auth, seats)
      || (seats.designEmployeeId == null
        && policy.roles.designEngineer(auth));
    const assignByInvoice = {};
    for (const inv of invoiceRows) {
      assignByInvoice[inv.invoiceId] = logic.canAssignExecution({
        auth, seats, clientApproved: inv.clientApproved,
      });
    }
    const canAssignAny = Object.values(assignByInvoice).some(Boolean);
    return ok(res, '', {
      party: {
        partyId: party.partyId,
        partyName: party.partyName,
        phone: party.phone || null,
      },
      people: {
        designName: people.designName,
        executionName: people.executionName,
        salesName: people.salesName,
        designEmployeeId: seats.designEmployeeId,
        executionEmployeeId: seats.executionEmployeeId,
      },
      invoices: invoiceRows,
      executionAssignHistory: await executionAssignHistory(pool, partyId),
      executionEngineerOptions: canAssignAny
        ? await executionEngineerOptions(pool) : [],
      designEngineerOptions: canTransferDesign
        ? await designEngineerOptions(pool) : [],
      opinionRecipients: canRequestOpinion
        ? await opinionRecipients(pool) : [],
      permissions: {
        canRequestOpinion,
        canTransferDesign,
        canAssignExecutionByInvoice: assignByInvoice,
        canAddImages: gallery.canAddGallery({
          isAdmin: policy.roles.admin(auth),
          isFactoryManager: policy.roles.factoryManager(auth),
          isProductionManager: policy.roles.productionManager(auth),
          employeeId: auth?.employeeId,
          seats,
          isDesignRole: policy.roles.designEngineer(auth),
          isExecutionRole: policy.roles.executionEngineer(auth),
        }),
        canSelectSheetProducts:
          policy.jobOrder.canSelectSheetProducts(auth),
        canViewSheet: policy.jobOrder.canViewSheetByRole(auth),
      },
    });
  } catch (err) {
    return fail(res, err.statusCode || 500,
      publicMessage(err, 'تعذر تحميل سياق ملف الجوب أوردر.'));
  }
}

// «طلب رأي»: إشعار فقط للمختارين من مهندسي التنفيذ ومديري
// المصنع والإنتاج. لا يقفل المراجعة ولا يغيّر التكلفة ولا
// يصل للمبيعات — الفرض هنا قبل أي إرسال.
async function requestOpinion(req, res) {
  try {
    const auth = req.auth;
    const partyId = intParam(req.params.partyId);
    if (!partyId) return fail(res, 400, 'اختر العميل أولًا.');
    if (!policy.jobOrder.canRequestOpinion(auth)) {
      return fail(res, 403,
        'طلب الرأي للأدمن والمصنع ومدير المصنع ومدير الإنتاج فقط.');
    }
    const pool = await q.connectDB();
    const party = await partyRow(pool, partyId);
    if (!party) return fail(res, 404, 'العميل غير موجود.');
    const invoiceId = req.body?.invoiceId
      ? intParam(req.body.invoiceId) : null;
    let invoiceNumber = null;
    if (invoiceId) {
      const invoice = await q.getInvoice(pool, invoiceId);
      if (!invoice || Number(invoice.partyId) !== partyId) {
        return fail(res, 400, 'الفاتورة ليست لهذا العميل.');
      }
      invoiceNumber = String(invoice.referenceNumber || '').trim()
        || String(invoiceId);
    }
    const eligible = (await opinionRecipients(pool)).map((r) => r.username);
    const verdict = logic.opinionVerdict({
      text: req.body?.text,
      usernames: req.body?.usernames,
      eligible,
    });
    if (!verdict.ok) return fail(res, verdict.status, verdict.message);
    await sendNotices(logic.opinionNotice({
      partyId, invoiceId, partyName: party.partyName,
      invoiceNumber, text: verdict.text,
      recipients: verdict.recipients,
    }), actorName(auth));
    return ok(res,
      `أُرسل طلب الرأي إلى ${verdict.recipients.length} من مهندسي `
      + 'التنفيذ ومديري المصنع والإنتاج.', {
        recipients: verdict.recipients,
      });
  } catch (err) {
    return fail(res, err.statusCode || 500,
      publicMessage(err, 'تعذر إرسال طلب الرأي.'));
  }
}

// «تحويل» مهندس التصميم: مقعد لكل عميل كما هو، سبب إلزامي،
// سجل في Audit_Log وإشعارات باسم العميل.
async function transferDesign(req, res) {
  try {
    const auth = req.auth;
    const partyId = intParam(req.params.partyId);
    const employeeId = intParam(req.body?.employeeId);
    if (!partyId) return fail(res, 400, 'اختر العميل أولًا.');
    const pool = await q.connectDB();
    const party = await partyRow(pool, partyId);
    if (!party) return fail(res, 404, 'العميل غير موجود.');
    if (!(await q.tableReady(pool, 'JobOrderEngineers'))) {
      return fail(res, 409, 'تعيين مهندسي الجوب أوردر غير مفعّل بعد. تواصل مع الإدارة لتفعيله.');
    }
    const seats = await q.engineerSeats(pool, partyId);
    const verdict = logic.transferDesignVerdict({
      auth, seats, employeeId, reason: req.body?.reason,
    });
    if (!verdict.ok) return fail(res, verdict.status, verdict.message);
    const holder = await pool.request()
      .input('employeeId', sql.Int, employeeId)
      .query(`SELECT TOP 1 Role FROM Users
              WHERE employeeID = @employeeId
                AND (IsActive IS NULL OR IsActive = 1)`);
    const role = holder.recordset[0]?.Role;
    if (!role
      || String(role).replace(/\s+/g, '').toLowerCase() !== 'designengineer') {
      return fail(res, 400,
        'المهندس المختار ليس له دور DesignEngineer أو غير مربوط بموظف.');
    }
    if (seats.executionEmployeeId != null
      && Number(seats.executionEmployeeId) === Number(employeeId)) {
      return fail(res, 400,
        'مهندس التصميم ومهندس التنفيذ لا يكونان نفس الشخص.');
    }
    const oldEmployeeId = seats.designEmployeeId ?? null;
    const [oldName, newName] = await Promise.all([
      employeeName(pool, oldEmployeeId),
      employeeName(pool, employeeId),
    ]);
    const actor = actorName(auth);
    const transaction = new sql.Transaction(pool);
    await transaction.begin();
    try {
      await transaction.request()
        .input('partyId', sql.Int, partyId)
        .query(`IF NOT EXISTS (SELECT 1 FROM dbo.JobOrderEngineers WHERE PartyId = @partyId)
                  INSERT INTO dbo.JobOrderEngineers (PartyId) VALUES (@partyId)`);
      const updated = await transaction.request()
        .input('partyId', sql.Int, partyId)
        .input('employeeId', sql.Int, employeeId)
        .input('oldId', sql.Int, oldEmployeeId)
        .query(`UPDATE dbo.JobOrderEngineers
                SET DesignEmployeeId = @employeeId
                WHERE PartyId = @partyId
                  AND ((@oldId IS NULL AND DesignEmployeeId IS NULL)
                       OR DesignEmployeeId = @oldId)`);
      if (updated.rowsAffected[0] !== 1) {
        await transaction.rollback();
        return fail(res, 409,
          'تغيّر مهندس التصميم أثناء الحفظ. حدّث الشاشة وحاول مرة أخرى.');
      }
      if (await q.tableReady(pool, 'Audit_Log')) {
        await transaction.request()
          .input('partyKey', sql.NVarChar(200), String(partyId))
          .input('oldData', sql.NVarChar(sql.MAX), JSON.stringify({
            DesignEmployeeId: oldEmployeeId, DesignName: oldName,
          }))
          .input('newData', sql.NVarChar(sql.MAX), JSON.stringify({
            DesignEmployeeId: Number(employeeId), DesignName: newName,
            Reason: verdict.reason, PartyName: party.partyName,
          }))
          .input('actor', sql.NVarChar(100), actor)
          .query(`INSERT INTO [dbo].[Audit_Log]
                    (TableName, ActionType, PrimaryKeyValue, OldData,
                     NewData, ActionDate, LoginName, AppName,
                     AccessUserName)
                  VALUES (N'JobOrderEngineers',
                          N'DesignEngineerTransferred', @partyKey,
                          @oldData, @newData, GETDATE(), @actor,
                          N'COCOBOLO Flutter', @actor)`);
      }
      await transaction.commit();
    } catch (err) {
      try { await transaction.rollback(); } catch (_) { /* ignore */ }
      throw err;
    }
    const [newUser, oldUser, executionUser, factoryManagers, admins] =
      await Promise.all([
        q.usernameForEmployee(pool, employeeId),
        q.usernameForEmployee(pool, oldEmployeeId),
        q.usernameForEmployee(pool, seats.executionEmployeeId),
        q.roleUsernamesAll(pool, 'FactoryManager'),
        q.roleUsernamesAll(pool, 'Admin'),
      ]);
    await sendNotices(logic.transferDesignNotice({
      partyId, partyName: party.partyName, oldName,
      newName: newName || 'مهندس التصميم', reason: verdict.reason,
      recipients: [newUser, oldUser, executionUser,
        ...factoryManagers, ...admins].filter(Boolean),
    }), actor);
    return ok(res,
      `تم تحويل مهندس التصميم للعميل ${party.partyName} إلى ${newName}.`,
      { isChange: verdict.isChange });
  } catch (err) {
    return fail(res, err.statusCode || 500,
      publicMessage(err, 'تعذر تحويل مهندس التصميم.'));
  }
}

// ─── مركز مراجعة أوامر التشغيل (بند بيومى 6) ─────────────────
// تجميع واحد لشاشة أصلية بأربع تبويبات هي مراحل المراجعة
// الحقيقية وإغلاقها (logic.REVIEW_TABS): كل أمر تشغيل دخل
// سير المراجعة (حالة مراجعة مسجلة لفاتورته) أو له أمر تنفيذ،
// بمرحلته وجولته وإغلاقي المديرين ومقعدي المهندسين وأفعال
// المستخدم الحالي عليه (نفس reviewActor/reviewActions)،
// ومنتجاته بمكوناتها وعدّ صورها الناقصة من نموذج معرض بند 5
// الثابت لكل منتج ومكوّن. الإجراءات نفسها تبقى على مسارات
// المراجعة الحالية ببواباتها الخادمية؛ هذا التجميع للعرض فقط.
// لا أسعار ولا تكاليف، وتاريخ التسليم بقناعه الحالي.
async function getReviewCenter(req, res) {
  try {
    const auth = req.auth;
    const pool = await q.connectDB();
    if (!(await canViewReview(auth, pool))) {
      return fail(res, 403, 'مراجعة الجوب أوردر لأصحاب صلاحيتها وطاقم المصنع والإنتاج والمهندسين فقط.');
    }
    const reviewReady = await reviewTablesReady(pool);
    const hasOrders = await q.tableReady(pool, 'ExecutionOrders');
    const hasSeats = await q.tableReady(pool, 'JobOrderEngineers');
    const hasGallery = await q.tableReady(pool, 'JobOrderGalleryImages');
    const emptyTabs = logic.REVIEW_TABS.map((tab) => ({
      key: tab.key, label: tab.label, count: 0, missingCount: 0,
    }));
    if (!reviewReady && !hasOrders) {
      return ok(res, '', {
        ready: false,
        message: 'مركز مراجعة أوامر التشغيل غير مفعّل بعد. تواصل مع الإدارة لتفعيله.',
        tabs: emptyTabs,
        totals: { orders: 0, missingCount: 0, requiredCount: 0, actionCount: 0 },
        rows: [],
        capped: false,
      });
    }

    // كون المركز: فواتير لها حالة مراجعة أو أمر تنفيذ، بيع
    // غير ملغى فقط كما في بقية الوحدة.
    const universe = [];
    if (reviewReady) {
      universe.push(`SELECT TransactionId AS invoiceId
                     FROM dbo.JobOrderReviewStates
                     WHERE TransactionId IS NOT NULL`);
    }
    if (hasOrders) {
      universe.push(`SELECT TransactionId AS invoiceId
                     FROM ExecutionOrders`);
    }
    const headsResult = await pool.request().query(`
      SELECT TOP 1000 t.TransactionID AS invoiceId,
             t.ReferenceNumber AS referenceNumber,
             t.TransactionDate AS transactionDate,
             t.DueDate AS dueDate, t.PartyID AS partyId,
             t.CreatedBy AS createdBy, t.EmpId AS empId,
             p.PartyName AS partyName, p.Phone AS partyPhone,
             db.BranchNameAr AS branchName
      FROM Transactions t
      INNER JOIN Parties p ON p.PartyID = t.PartyID
      LEFT JOIN Branches db ON db.BranchID = t.BranchID
      WHERE t.TransactionType = 'Sale'
        AND (t.InvoiceStatus IS NULL OR t.InvoiceStatus <> 'Cancelled')
        AND t.TransactionID IN (${universe.join(' UNION ')})
      ORDER BY t.TransactionDate DESC, t.TransactionID DESC`);
    const heads = headsResult.recordset;
    const invoiceIds = heads.map((h) => Number(h.invoiceId));
    const partyIds = [...new Set(heads.map((h) => Number(h.partyId)))];

    const chunked = async (ids, run) => {
      const out = [];
      for (let i = 0; i < ids.length; i += 500) {
        out.push(...await run(ids.slice(i, i + 500)));
      }
      return out;
    };
    const queryIn = async (ids, prefix, text) => chunked(ids, async (chunk) => {
      const request = pool.request();
      const list = q.inParams(request, prefix, chunk);
      const result = await request.query(text(list));
      return result.recordset;
    });

    const states = reviewReady ? await queryIn(invoiceIds, 's', (list) => `
      SELECT PartyId AS partyId, TransactionId AS invoiceId,
             RoundNo AS roundNo, Phase AS phase,
             FactoryCloseKind AS factoryCloseKind,
             ProductionCloseKind AS productionCloseKind
      FROM dbo.JobOrderReviewStates
      WHERE TransactionId IN (${list})`) : [];
    const stateByInvoice = new Map(
      states.map((row) => [Number(row.invoiceId), row]));

    const orders = hasOrders ? await queryIn(invoiceIds, 'o', (list) => `
      SELECT ExecutionOrderId AS executionOrderId,
             TransactionId AS invoiceId, Status AS status,
             CreatedAt AS createdAt, DueDate AS dueDate,
             PeriodDays AS periodDays
      FROM ExecutionOrders
      WHERE TransactionId IN (${list})
      ORDER BY ExecutionOrderId DESC`) : [];
    const orderByInvoice = new Map();
    const approvedByInvoice = new Map();
    for (const order of orders) {
      const key = Number(order.invoiceId);
      if (!orderByInvoice.has(key)) orderByInvoice.set(key, order);
      if (order.status === 'Approved' && !approvedByInvoice.has(key)) {
        approvedByInvoice.set(key, order);
      }
    }

    const seatRows = hasSeats ? await queryIn(partyIds, 'j', (list) => `
      SELECT PartyId AS partyId,
             DesignEmployeeId AS designEmployeeId,
             ExecutionEmployeeId AS executionEmployeeId
      FROM dbo.JobOrderEngineers
      WHERE PartyId IN (${list})`) : [];
    const seatsByParty = new Map(seatRows.map((row) => [Number(row.partyId), {
      designEmployeeId: row.designEmployeeId ?? null,
      executionEmployeeId: row.executionEmployeeId ?? null,
    }]));

    const employeeIds = [...new Set([
      ...seatRows.flatMap((row) => [row.designEmployeeId, row.executionEmployeeId]),
      ...heads.map((h) => h.empId),
    ].filter((id) => id != null).map(Number))];
    const employeeRows = await queryIn(employeeIds, 'e', (list) => `
      SELECT EmployeeID AS employeeId, FullName AS name
      FROM Employees WHERE EmployeeID IN (${list})`);
    const employeeName = new Map(
      employeeRows.map((row) => [Number(row.employeeId), row.name]));

    const detailRows = await queryIn(invoiceIds, 'd', (list) => `
      SELECT d.TransactionID AS invoiceId, d.DetailID AS detailId,
             d.ProductID AS productId, d.Quantity AS quantity,
             pr.ProductName AS productName,
             a.AlternativeName AS alternativeName
      FROM TransactionDetails d
      INNER JOIN Products pr ON pr.ProductID = d.ProductID
      LEFT JOIN ProductFactoryAlternatives a
        ON a.AlternativeID = d.SelectedAlternativeID
      WHERE d.TransactionID IN (${list})
      ORDER BY d.DetailID`);
    const productIds = [...new Set(detailRows.map((d) => Number(d.productId)))];
    const components = [];
    for (let i = 0; i < productIds.length; i += 500) {
      components.push(...await q.componentsOfProducts(
        pool, productIds.slice(i, i + 500)));
    }

    const galleryRows = hasGallery
      ? await queryIn(invoiceIds, 'g', (list) => `
        SELECT GalleryImageId AS galleryImageId,
               TransactionId AS invoiceId, ProductId AS productId,
               ComponentId AS componentId, ImageKind AS kind,
               CatalogImageId AS catalogImageId, ApprovedBy AS approvedBy,
               CASE WHEN ImageContent IS NOT NULL THEN 1 ELSE 0 END
                 AS hasContent
        FROM dbo.JobOrderGalleryImages
        WHERE TransactionId IN (${list})`) : [];
    const slotStateRows = await q.gallerySlotStates(pool, invoiceIds);

    const lastEntries = reviewReady
      ? await queryIn(invoiceIds, 'l', (list) => `
        SELECT t.TransactionID AS invoiceId, e.ReviewId AS reviewId,
               e.RoundNo AS roundNo, e.Kind AS kind, e.Body AS body,
               e.TargetSeat AS targetSeat,
               e.AffectsCost AS affectsCost,
               e.CreatedBy AS createdBy, e.CreatedAt AS createdAt
        FROM Transactions t
        OUTER APPLY (
          SELECT TOP 1 ReviewId, RoundNo, Kind, Body, TargetSeat,
                 AffectsCost, CreatedBy, CreatedAt
          FROM dbo.JobOrderReviews r
          WHERE r.TransactionId = t.TransactionID
          ORDER BY r.ReviewId DESC
        ) e
        WHERE t.TransactionID IN (${list})`) : [];
    const lastEntryByInvoice = new Map();
    for (const entry of lastEntries) {
      if (entry.reviewId != null) {
        lastEntryByInvoice.set(Number(entry.invoiceId), entry);
      }
    }

    const clientApprovals = reviewReady
      ? await queryIn(invoiceIds, 'a', (list) => `
        SELECT TransactionId AS invoiceId, RoundNo AS roundNo,
               CreatedAt AS createdAt
        FROM dbo.JobOrderReviews
        WHERE TransactionId IN (${list}) AND Kind = N'ClientApproved'
        ORDER BY ReviewId DESC`) : [];
    const clientApprovedByInvoice = new Map();
    for (const entry of clientApprovals) {
      const key = Number(entry.invoiceId);
      if (!clientApprovedByInvoice.has(key)) {
        clientApprovedByInvoice.set(key, entry);
      }
    }
    const reopenEntries = reviewReady
      ? await queryIn(invoiceIds, 'r', (list) => `
        SELECT TransactionId AS invoiceId, RoundNo AS roundNo,
               ReviewId AS reviewId
        FROM dbo.JobOrderReviews
        WHERE TransactionId IN (${list}) AND Kind = N'Reopen'
        ORDER BY ReviewId DESC`) : [];
    const reopenByInvoice = new Map();
    for (const entry of reopenEntries) {
      const key = Number(entry.invoiceId);
      if (!reopenByInvoice.has(key)) reopenByInvoice.set(key, entry);
    }

    const hidden = await protectedCreators(pool, auth);
    const rows = heads.map((head) => {
      const invoiceId = Number(head.invoiceId);
      const partyId = Number(head.partyId);
      const stateRow = stateByInvoice.get(invoiceId) || null;
      const state = {
        roundNo: stateRow?.roundNo ?? 1,
        phase: stateRow?.phase || logic.PHASE.Reviewing,
        factoryCloseKind: stateRow?.factoryCloseKind || null,
        productionCloseKind: stateRow?.productionCloseKind || null,
      };
      const order = orderByInvoice.get(invoiceId) || null;
      const approvedOrder = approvedByInvoice.get(invoiceId) || null;
      let approvedAt = null;
      if (approvedOrder) {
        approvedAt = Number(approvedOrder.periodDays) > 0
          && approvedOrder.dueDate
          ? new Date(logic.dateOnlyMs(approvedOrder.dueDate)
            - Number(approvedOrder.periodDays) * 86400000)
          : approvedOrder.createdAt
            ? new Date(approvedOrder.createdAt) : null;
      } else {
        const entry = clientApprovedByInvoice.get(invoiceId);
        if (entry && Number(entry.roundNo) === Number(state.roundNo)) {
          approvedAt = entry.createdAt ? new Date(entry.createdAt) : null;
        }
      }
      const reopen = reopenByInvoice.get(invoiceId);
      const reopenedThisRound = reopen
        && Number(reopen.roundNo) === Number(state.roundNo);
      const closed = reopenedThisRound
        ? Boolean(clientApprovedByInvoice.get(invoiceId)
          && Number(clientApprovedByInvoice.get(invoiceId).roundNo)
            === Number(state.roundNo))
        : Boolean(approvedAt);
      const seats = seatsByParty.get(partyId)
        || { designEmployeeId: null, executionEmployeeId: null };
      const actor = logic.reviewActor(auth, seats);
      const actions = reviewReady
        ? logic.reviewActions(actor, state, closed)
        : Object.fromEntries(Object.keys(
          logic.reviewActions(actor, state, closed)).map((k) => [k, false]));

      // منتجات الأمر مدمجة التكرار كما في المعرض، وعدّ الناقص
      // من النموذج الثابت: 3D معتمدة للمنتج و2D وتصميم تصنيع
      // معتمدان لكل مكوّن؛ اقتراح الكتالوج لا يُحتسب اكتمالًا.
      const productLines = [];
      const seenProducts = new Set();
      for (const detail of detailRows
        .filter((d) => Number(d.invoiceId) === invoiceId)) {
        const productId = Number(detail.productId);
        if (seenProducts.has(productId)) {
          const existing = productLines
            .find((d) => Number(d.productId) === productId);
          existing.quantity = Number(existing.quantity)
            + Number(detail.quantity);
          continue;
        }
        seenProducts.add(productId);
        productLines.push({ ...detail });
      }
      const invoiceGallery = galleryRows
        .filter((row) => Number(row.invoiceId) === invoiceId);
      const invoiceSlots = slotStateRows
        .filter((row) => Number(row.invoiceId) === invoiceId);
      const slotExempt = (productId, componentId, kind) => invoiceSlots.some(
        (row) => Number(row.productId) === Number(productId)
          && (componentId == null
            ? row.componentId == null
            : Number(row.componentId) === Number(componentId))
          && row.kind === kind);
      const summary = gallery.missingSummary(productLines.map((detail) => {
        const productId = Number(detail.productId);
        return {
          productId,
          productName: detail.productName,
          hasThreeD: invoiceGallery.some((row) =>
            Number(row.productId) === productId
            && row.componentId == null
            && row.kind === gallery.KIND.ThreeD && row.approvedBy),
          threeDExempt: slotExempt(productId, null, gallery.KIND.ThreeD),
          components: components
            .filter((c) => Number(c.productId) === productId)
            .map((component) => ({
              componentId: component.componentId,
              componentName: component.componentName,
              hasDrawing: invoiceGallery.some((row) =>
                Number(row.componentId) === Number(component.componentId)
                && row.kind === gallery.KIND.Drawing && row.approvedBy),
              drawingExempt: slotExempt(
                productId, component.componentId, gallery.KIND.Drawing),
              hasManufacturing: invoiceGallery.some((row) =>
                Number(row.componentId) === Number(component.componentId)
                && row.kind === gallery.KIND.Manufacturing && row.approvedBy),
              manufacturingExempt: slotExempt(
                productId, component.componentId,
                gallery.KIND.Manufacturing),
            })),
        };
      }));
      const summaryByProduct = new Map(
        summary.products.map((p) => [Number(p.productId), p]));
      const products = productLines.map((detail) => {
        const productId = Number(detail.productId);
        const productSummary = summaryByProduct.get(productId);
        const componentSummaryById = new Map(
          (productSummary?.components || [])
            .map((c) => [Number(c.componentId), c]));
        const threeD = invoiceGallery.find((row) =>
          Number(row.productId) === productId
          && row.componentId == null
          && row.kind === gallery.KIND.ThreeD && row.approvedBy) || null;
        return {
          productId,
          name: detail.productName,
          quantity: Number(detail.quantity),
          quantityText: logic.formatQty(detail.quantity),
          alternativeName: detail.alternativeName || null,
          approvedThreeD: threeD ? {
            galleryImageId: threeD.galleryImageId,
            catalogImageId: threeD.catalogImageId ?? null,
            hasContent: threeD.hasContent === 1 || threeD.hasContent === true,
          } : null,
          missing: productSummary?.missing || [],
          missingLabels: productSummary?.missingLabels || [],
          missingCount: productSummary?.missingCount ?? 0,
          requiredCount: productSummary?.requiredCount ?? 0,
          components: components
            .filter((c) => Number(c.productId) === productId)
            .map((component) => {
              const componentSummary = componentSummaryById
                .get(Number(component.componentId));
              return {
                componentId: component.componentId,
                name: component.componentName,
                quantity: Number(component.quantity),
                quantityText: logic.formatQty(component.quantity),
                missing: componentSummary?.missing || [],
                missingLabels: componentSummary?.missingLabels || [],
                missingCount: componentSummary?.missingCount ?? 0,
                requiredCount: componentSummary?.requiredCount ?? 0,
              };
            }),
        };
      });

      const lastEntry = lastEntryByInvoice.get(invoiceId) || null;
      const salesName = head.createdBy
        && hidden.has(String(head.createdBy).toLowerCase())
        ? 'غير ظاهر'
        : (head.empId != null
          ? employeeName.get(Number(head.empId)) || null : null)
          || head.createdBy || null;
      return {
        invoiceId,
        partyId,
        partyName: head.partyName,
        partyPhone: head.partyPhone || null,
        invoiceNumber: String(head.referenceNumber || '').trim()
          || String(invoiceId),
        invoiceDate: logic.isoDate(head.transactionDate),
        deliveryDate: shownDate(auth, head.dueDate, head.transactionDate),
        branchName: head.branchName || null,
        tab: logic.reviewTabOf(state.phase, closed),
        phase: state.phase,
        phaseText: logic.phaseText(state.phase, closed),
        roundNo: state.roundNo,
        factoryCloseKind: state.factoryCloseKind,
        factoryCloseText: logic.closeText(state.factoryCloseKind),
        productionCloseKind: state.productionCloseKind,
        productionCloseText: logic.closeText(state.productionCloseKind),
        closed,
        approvedAt: approvedAt ? logic.isoDate(approvedAt) : null,
        executionOrderId: order?.executionOrderId ?? null,
        orderStatus: order?.status ?? null,
        orderDueDate: order
          ? shownDate(auth, order.dueDate, head.transactionDate) : null,
        people: {
          designName: seats.designEmployeeId != null
            ? employeeName.get(Number(seats.designEmployeeId)) || null : null,
          executionName: seats.executionEmployeeId != null
            ? employeeName.get(Number(seats.executionEmployeeId)) || null
            : null,
          salesName,
          designEmployeeId: seats.designEmployeeId,
          executionEmployeeId: seats.executionEmployeeId,
        },
        actions,
        hasAction: Object.values(actions).some(Boolean),
        lastEntry: lastEntry ? {
          reviewId: lastEntry.reviewId,
          roundNo: lastEntry.roundNo,
          kind: lastEntry.kind,
          kindText: logic.kindText(lastEntry.kind, lastEntry.targetSeat),
          body: lastEntry.body,
          affectsCost: lastEntry.affectsCost === true
            || lastEntry.affectsCost === 1,
          createdBy: lastEntry.createdBy,
          createdAt: logic.isoDateTime(lastEntry.createdAt),
        } : null,
        products,
        productCount: products.length,
        componentCount: products
          .reduce((sum, p) => sum + p.components.length, 0),
        missingCount: summary.missingCount,
        requiredCount: summary.requiredCount,
        missingText: gallery.missingDescription(summary),
      };
    });

    const tabs = logic.REVIEW_TABS.map((tab) => {
      const tabRows = rows.filter((row) => row.tab === tab.key);
      return {
        key: tab.key,
        label: tab.label,
        count: tabRows.length,
        missingCount: tabRows
          .reduce((sum, row) => sum + row.missingCount, 0),
      };
    });
    return ok(res, '', {
      ready: reviewReady,
      message: reviewReady ? null
        : 'مركز مراجعة أوامر التشغيل غير مفعّل بعد. تواصل مع الإدارة لتفعيله.',
      tabs,
      totals: {
        orders: rows.length,
        missingCount: rows.reduce((sum, row) => sum + row.missingCount, 0),
        requiredCount: rows.reduce((sum, row) => sum + row.requiredCount, 0),
        actionCount: rows.filter((row) => row.hasAction).length,
      },
      rows,
      capped: heads.length >= 1000,
    });
  } catch (err) {
    return fail(res, err.statusCode || 500, publicMessage(err, 'تعذر تحميل مركز مراجعة أوامر التشغيل.'));
  }
}

// بناء منتجات الورقة من بنودها (فاتورة أو اختيار حر): نفس
// المواصفات والمكونات والبدائل والاستفسارات والصور في الحالتين،
// وكود المنتج هو رقم المنتج نفسه. سياق العميل والفاتورة على
// كل منتج إن وُجد، وفارغ صريح لمنتج الكتالوج بلا فاتورة.
async function buildSheetProducts(pool, productLines) {
  const productIds = productLines.map((d) => d.productId);
  const questions = await q.standardQuestions(pool);
  const components = await q.componentsOfProducts(pool, productIds);
  const componentIds = components.map((c) => c.componentId);
  const [productAnswers, componentAnswers, productVarImages,
    componentVarImages, compImages, componentCatalog, hero,
    approvedThreeD] = await Promise.all([
    q.specAnswers(pool, 'Product', productIds),
    q.specAnswers(pool, 'Component', componentIds),
    q.specVariableImages(pool, 'Product', productIds),
    q.specVariableImages(pool, 'Component', componentIds),
    q.componentImages(pool, componentIds),
    q.componentCatalogImages(pool, componentIds),
    q.heroImages(pool, productIds),
    // 3D المعتمدة على فاتورة كل منتج إن وُجدت؛ بلا فاتورة
    // تبقى صورة الكتالوج اقتراحًا معنونًا في الورقة.
    q.approvedThreeD(pool, productLines.map((d) => d.invoiceId)),
  ]);
  // صور مكونات المعرض المعتمدة على فاتورة كل منتج تظهر في
  // الورقة مع صور الكتالوج، مدموجة بلا تكرار لمسار واحد.
  const componentCatalogById = new Map();
  for (const images of componentCatalog.values()) {
    for (const image of images) {
      componentCatalogById.set(Number(image.componentImageId), image);
    }
  }
  const galleryComponentImages = new Map();
  const sheetInvoiceIds = [...new Set(productLines
    .map((d) => d.invoiceId).filter((id) => id != null).map(Number))];
  for (const sheetInvoiceId of sheetInvoiceIds) {
    const rows = await q.galleryRows(pool, sheetInvoiceId);
    for (const row of rows) {
      if (row.componentId == null) continue;
      const url = row.hasContent
        ? `/api/job-order/gallery/images/${row.galleryImageId}/content`
        : componentCatalogById.get(Number(row.componentImageId))?.path;
      if (!url) continue;
      const key = `${sheetInvoiceId}:${Number(row.componentId)}:`
        + String(row.kind || '').toLowerCase();
      const list = galleryComponentImages.get(key) || [];
      if (!list.includes(url)) list.push(url);
      galleryComponentImages.set(key, list);
    }
  }
  const linkedIds = [...new Set(components
    .map((c) => c.linkedProductId).filter((id) => id != null).map(Number))];
  const linkedNames = new Map();
  if (linkedIds.length > 0) {
    const request = pool.request();
    const list = q.inParams(request, 'lp', linkedIds);
    const result = await request.query(
      `SELECT ProductID AS productId, ProductName AS productName
       FROM Products WHERE ProductID IN (${list})`);
    for (const row of result.recordset) {
      linkedNames.set(Number(row.productId), row.productName);
    }
  }
  // بدائل المصنع غير المرفوضة وصورها وإجاباتها.
  const alternativesByProduct = new Map();
  if (productIds.length > 0
    && (await q.tableReady(pool, 'ProductFactoryAlternatives'))) {
    const hasPrimary = await q.columnReady(
      pool, 'ProductFactoryAlternatives', 'IsPrimary');
    const request = pool.request();
    const list = q.inParams(request, 'ap', productIds.map(Number));
    const result = await request.query(`
      SELECT AlternativeID AS alternativeId, ProductID AS productId,
             AlternativeName AS name, SpecificationSummary AS summary,
             ManufacturingDescription AS manufacturing,
             Period AS periodDays, Status AS status
             ${hasPrimary ? ', IsPrimary AS isPrimary' : ''}
      FROM ProductFactoryAlternatives
      WHERE ProductID IN (${list})
        AND (Status IS NULL OR Status <> 'Rejected')
      ORDER BY ${hasPrimary ? 'IsPrimary DESC, ' : ''}AlternativeID`);
    for (const row of result.recordset) {
      const key = Number(row.productId);
      const listForProduct = alternativesByProduct.get(key) || [];
      listForProduct.push(row);
      alternativesByProduct.set(key, listForProduct);
    }
  }
  const alternativeIds = [...alternativesByProduct.values()]
    .flat().map((a) => a.alternativeId);
  const alternativeAnswers = await q.specAnswers(
    pool, 'Alternative', alternativeIds);
  const alternativeImages = new Map();
  if (alternativeIds.length > 0
    && (await q.tableReady(pool, 'ProductFactoryAlternativeImages'))) {
    const hasPrimary = await q.columnReady(
      pool, 'ProductFactoryAlternativeImages', 'IsPrimary');
    const request = pool.request();
    const list = q.inParams(request, 'ai', alternativeIds.map(Number));
    const result = await request.query(`
      SELECT AlternativeID AS alternativeId, ImagePath AS path,
             Caption AS caption
      FROM ProductFactoryAlternativeImages
      WHERE AlternativeID IN (${list}) AND ImagePath <> ''
      ORDER BY ${hasPrimary ? 'IsPrimary DESC, ' : ''}AlternativeImageID`);
    for (const row of result.recordset) {
      const key = Number(row.alternativeId);
      const images = alternativeImages.get(key) || [];
      images.push({ path: row.path, caption: row.caption || null });
      alternativeImages.set(key, images);
    }
  }
  // استفسارات المصنع (PriceHistories بنوع FactoryInquiry) بلا مبالغ.
  const inquiriesByProduct = new Map();
  if (productIds.length > 0 && (await q.tableReady(pool, 'PriceHistories'))) {
    const request = pool.request();
    const list = q.inParams(request, 'iq', productIds.map(Number));
    const result = await request.query(`
      SELECT ProductID AS productId, ChangeReason AS reason,
             ChangedBy AS changedBy, ChangedAt AS changedAt
      FROM PriceHistories
      WHERE ProductID IN (${list}) AND PriceType = 'FactoryInquiry'
      ORDER BY ChangedAt`);
    const usernames = [...new Set(result.recordset
      .map((r) => r.changedBy).filter(Boolean))];
    const fullNames = new Map();
    if (usernames.length > 0) {
      const users = await pool.request().query(
        `SELECT Username, FullName FROM Users WHERE Username IS NOT NULL`);
      for (const user of users.recordset) {
        fullNames.set(String(user.Username).toLowerCase(), user.FullName);
      }
    }
    for (const row of result.recordset) {
      const parsed = logic.parseInquiry(row.reason);
      const key = Number(row.productId);
      const listForProduct = inquiriesByProduct.get(key) || [];
      listForProduct.push({
        target: parsed.target,
        side: parsed.side,
        text: parsed.text,
        by: fullNames.get(String(row.changedBy || '').toLowerCase())
          || row.changedBy || '',
        at: logic.isoDateTime(row.changedAt),
      });
      inquiriesByProduct.set(key, listForProduct);
    }
  }

  const variableRows = (answers, images) => logic.specItems(questions, answers || [])
    .filter((item) => !logic.isSizeLabel(item.label)
      && !logic.isNoneValue(item.value) && !logic.isExclusion(item.value))
    .map((item) => ({
      label: item.label,
      value: item.value,
      imagePath: (images || []).find(
        (img) => Number(img.questionId) === Number(item.questionId))?.path || null,
    }));

  const products = productLines.map((detail, index) => {
    const productId = Number(detail.productId);
    const pieces = components
      .filter((c) => Number(c.productId) === productId)
      .map((component) => {
        const answers = componentAnswers.get(Number(component.componentId)) || [];
        const facts = logic.pieceFacts(questions, answers);
        const images = compImages.get(Number(component.componentId)) || [];
        const byKind = (kind) => {
          const paths = images
            .filter((img) => String(img.kind || '').toLowerCase() === kind)
            .map((img) => img.path);
          const approved = detail.invoiceId
            ? galleryComponentImages.get(
              `${Number(detail.invoiceId)}:${Number(component.componentId)}:${kind}`,
            ) || []
            : [];
          return [...new Set([...approved, ...paths])];
        };
        return {
          componentId: component.componentId,
          name: component.componentName,
          quantity: Number(component.quantity),
          quantityText: logic.formatQty(component.quantity),
          linkedProductName: component.linkedProductId != null
            ? (linkedNames.get(Number(component.linkedProductId)) || null) : null,
          specNote: component.specNote || null,
          size: facts.size,
          variables: facts.variables,
          exclusions: facts.exclusions,
          variableRows: variableRows(
            answers, componentVarImages.get(Number(component.componentId))),
          finalImages: byKind('final'),
          drawingImages: byKind('drawing'),
          manufacturingImages: byKind('manufacturing'),
        };
      });
    const productFacts = logic.pieceFacts(
      questions, productAnswers.get(productId) || []);
    return {
      index: index + 1,
      productId,
      code: String(productId),
        detailId: detail.detailId ?? null,
        customerName: detail.partyName || null,
        customerPhone: detail.partyPhone || null,
        invoiceId: detail.invoiceId ?? null,
        invoiceNumber: detail.invoiceNumber || null,
      name: detail.productName,
      description: detail.productDescription || null,
      manufacturingDescription: detail.manufacturingDescription || null,
      quantity: Number(detail.quantity),
      quantityText: logic.formatQty(detail.quantity),
      periodDays: detail.productPeriod ?? null,
      heroImageId: hero.get(productId) ?? null,
      approvedThreeD: detail.invoiceId
        ? approvedThreeD.get(`${Number(detail.invoiceId)}:${productId}`) || null
        : null,
      size: productFacts.size,
      variables: productFacts.variables,
      exclusions: productFacts.exclusions,
      variableRows: variableRows(
        productAnswers.get(productId), productVarImages.get(productId)),
      componentsText: logic.componentsText(pieces.length),
      pieces,
      alternatives: (alternativesByProduct.get(productId) || []).map((alt) => ({
        alternativeId: alt.alternativeId,
        name: alt.name,
        summary: alt.summary || null,
        manufacturing: alt.manufacturing || null,
        periodDays: alt.periodDays ?? null,
        status: alt.status || null,
        statusText: logic.alternativeStatusText(alt.status),
        variables: logic.pieceFacts(
          questions, alternativeAnswers.get(Number(alt.alternativeId)) || []).variables,
        images: alternativeImages.get(Number(alt.alternativeId)) || [],
      })),
      inquiries: inquiriesByProduct.get(productId) || [],
      missingSize: pieces.some((piece) => !piece.size),
    };
  });
  return products;
}

// بيانات الورقة الإضافية: المطلوب الآن والمسؤول من مراجعة
// الفاتورة، وعدد الصور الجاهزة من نموذج المعرض الثابت،
// وروابط الجوب أوردر وخطة الإنتاج عند وجودها. بلا أسعار.
async function sheetExtras(pool, auth, invoiceId, partyId) {
  let review = null;
  if (invoiceId && partyId && (await reviewTablesReady(pool))) {
    const invoice = await q.getInvoice(pool, invoiceId);
    if (invoice) {
      const state = await readReviewState(pool, partyId, invoiceId);
      const entries = await readReviewEntries(pool, partyId, invoiceId);
      const closed = logic.reviewClosed({
        approvedOrder: Boolean(await approvedOrderAt(pool, invoiceId)),
        entries, roundNo: state.roundNo,
      });
      const people = await q.peopleNames(
        pool, partyId, invoice.createdBy, invoice.empId);
      const actor = logic.reviewActor(auth, people.seats);
      const responsibility = logic.reviewResponsibility({
        actor, state, closed, people,
      });
      review = {
        phase: state.phase,
        phaseText: logic.phaseText(state.phase, closed),
        roundNo: state.roundNo,
        closed,
        requiredNow: responsibility.requiredNow,
        responsible: responsibility.responsible,
        yourTurn: responsibility.yourTurn,
      };
    }
  }
  let gallerySummary = null;
  if (invoiceId) {
    const details = await q.invoiceDetails(pool, invoiceId);
    const summary = await gallerySummaryOfInvoice(pool, invoiceId, details);
    gallerySummary = {
      missingCount: summary.missingCount,
      requiredCount: summary.requiredCount,
      readyCount: summary.requiredCount - summary.missingCount,
      complete: summary.missingCount === 0,
      missingText: gallery.missingDescription(summary),
    };
  }
  let hasProductionPlan = false;
  if (invoiceId && (await q.tableReady(pool, 'ProductionPlans'))
    && (await q.tableReady(pool, 'ExecutionOrders'))) {
    const result = await pool.request()
      .input('invoiceId', sql.Int, invoiceId)
      .query(`SELECT TOP 1 p.PlanId AS planId
              FROM ProductionPlans p
              INNER JOIN ExecutionOrders o
                ON o.ExecutionOrderId = p.ExecutionOrderId
              WHERE o.TransactionId = @invoiceId`);
    hasProductionPlan = result.recordset.length > 0;
  }
  return {
    review,
    gallerySummary,
    links: {
      partyId: partyId ?? null,
      invoiceId: invoiceId ?? null,
      hasProductionPlan,
    },
    permissions: {
      canSelectSheetProducts: policy.jobOrder.canSelectSheetProducts(auth),
      canViewSheet: policy.jobOrder.canViewSheetByRole(auth),
    },
    partyInvoices: partyId ? await partyInvoices(pool, partyId) : [],
  };
}

// ─── ورقة أمر التشغيل ────────────────────────────────────────
async function getSheet(req, res) {
  try {
    const auth = req.auth;
    const invoiceId = intParam(req.params.invoiceId);
    if (!invoiceId) return fail(res, 400, 'اختر الفاتورة أولًا.');
    const pool = await q.connectDB();
    const invoice = await q.getInvoice(pool, invoiceId);
    if (!invoice) return fail(res, 404, 'الفاتورة غير موجودة.');
    const ownSales = logic.isOwnSalesInvoice(auth, invoice);
    if (!policy.jobOrder.canViewSheetByRole(auth)
      && !(policy.roles.sales(auth) && ownSales)) {
      return fail(res, 403, 'ورقة الجوب أوردر لمدير الحسابات والأدمن وأصحاب صلاحيتها وطاقم الإنتاج والمصنع ومهندسي التصميم والتنفيذ وموظف مبيعات العميل فقط.');
    }
    const details = await q.invoiceDetails(pool, invoiceId);
    const seen = new Set();
    const productLines = [];
    for (const detail of details) {
      const key = Number(detail.productId);
      if (seen.has(key)) continue;
      seen.add(key);
      productLines.push({
        ...detail,
        partyName: invoice.partyName,
        partyPhone: invoice.partyPhone,
        invoiceId,
        invoiceNumber: String(invoice.referenceNumber || '').trim()
          || String(invoiceId),
      });
    }
    const products = await buildSheetProducts(pool, productLines);
    const people = await q.peopleNames(
      pool, invoice.partyId, invoice.createdBy, invoice.empId);
    const customFirst = [...details].sort((a, b) => {
      const aCustom = a.deliveryDateIsCustom && a.deliveryDate ? 0 : 1;
      const bCustom = b.deliveryDateIsCustom && b.deliveryDate ? 0 : 1;
      return aCustom - bCustom;
    });
    const deliveryRaw = customFirst.find(
      (d) => d.deliveryDateIsCustom && d.deliveryDate)?.deliveryDate
      || invoice.dueDate;
    const address = logic.composeAddress(invoice.address, invoice.area, invoice.city);
    const receiveAddress = [invoice.city, invoice.area]
      .map((v) => String(v || '').trim()).filter(Boolean).join(' - ')
      || address;
    return ok(res, '', {
      isSelection: false,
      invoice: {
        invoiceId,
        partyId: invoice.partyId,
        invoiceNumber: String(invoice.referenceNumber || '').trim()
          || String(invoiceId),
        approvalDate: logic.isoDate(invoice.transactionDate),
        deliveryDate: logic.isoDate(deliveryRaw),
        manufacturingDays: products.reduce(
          (max, p) => Math.max(max, Number(p.periodDays) || 0), 0),
      },
      customer: {
        name: invoice.partyName,
        phone: invoice.partyPhone || null,
        address,
        receiveAddress,
      },
      people: {
        designName: people.designName,
        executionName: people.executionName,
        salesName: people.salesName,
      },
      products,
      approvalTexts: [logic.APPROVAL_TEXT_1, logic.APPROVAL_TEXT_2],
      ...(await sheetExtras(pool, auth, invoiceId, invoice.partyId)),
    });
  } catch (err) {
    return fail(res, err.statusCode || 500, publicMessage(err, 'تعذر تحميل ورقة الجوب أوردر.'));
  }
}


// بحث منتجات الورقة ببوابة الورقة نفسها (بند بيومى 3): أصحاب
// صلاحيتها وطاقم الإنتاج والمصنع ومهندسا التصميم والتنفيذ
// ومدير الحسابات والأدمن بلا حصر، وموظف المبيعات محصورًا في
// عملائه فقط داخل الاستعلام نفسه. بالعميل أو الهاتف أو اسم
// المنتج أو كوده (رقمه نفسه) أو رقم الفاتورة، والفلترة خادميًا
// قبل حد النتائج. كل نتيجة بكودها وعميلها وهاتفها وفاتورتها
// إن وُجدت، وبلا أسعار ولا تكاليف.
const SHEET_SELECTION_DENIED = 'اختيار منتجات ورقة الجوب أوردر وطباعتها لأصحاب صلاحية الورقة وطاقم الإنتاج والمصنع ومهندسي التصميم والتنفيذ ومدير الحسابات والأدمن، ولموظف المبيعات لعملائه فقط.';

async function searchSheetProducts(req, res) {
  try {
    const scope = logic.sheetSelectionScope(req.auth);
    if (!scope) {
      return fail(res, 403, SHEET_SELECTION_DENIED);
    }
    const limitRaw = Number.parseInt(req.query.limit, 10);
    const limit = Number.isInteger(limitRaw)
      ? Math.min(100, Math.max(1, limitRaw)) : 50;
    const pool = await q.connectDB();
    const rows = await q.searchSheetProducts(
      pool, String(req.query.search || ''), limit, {
        ownSalesOnly: scope === 'ownSales',
        employeeId: req.auth?.employeeId ?? null,
        username: req.auth?.username || '',
      });
    return ok(res, '', {
      limit,
      rows: rows.map((row) => ({
        productId: Number(row.productId),
        code: String(row.productId),
        productName: row.productName,
        periodDays: row.productPeriod ?? null,
        detailId: row.detailId != null ? Number(row.detailId) : null,
        quantity: row.quantity != null ? Number(row.quantity) : null,
        quantityText: logic.formatQty(row.quantity),
        invoiceId: row.invoiceId != null ? Number(row.invoiceId) : null,
        invoiceNumber: row.invoiceId != null
          ? (String(row.referenceNumber || '').trim()
            || String(row.invoiceId)) : null,
        invoiceDate: logic.isoDate(row.invoiceDate),
        dueDate: logic.isoDate(row.dueDate),
        partyId: row.partyId != null ? Number(row.partyId) : null,
        partyName: row.partyName || null,
        partyPhone: row.partyPhone || null,
      })),
    });
  } catch (err) {
    return fail(res, err.statusCode || 500, publicMessage(err, 'تعذر بحث منتجات ورقة الجوب أوردر.'));
  }
}

// ورقة منتجات مختارة بلا ربط إلزامي بفاتورة: البنود من فواتير
// بسياقها، ومنتج الكتالوج بكمية 1. نفس شكل ورقة الفاتورة
// (isSelection=true) حتى تعرضها الشاشة وتطبعها كما هي، مع
// سياق العميل والهاتف والفاتورة على كل منتج.
async function getSheetSelection(req, res) {
  try {
    if (!logic.sheetSelectionScope(req.auth)) {
      return fail(res, 403, SHEET_SELECTION_DENIED);
    }
    const parsed = logic.parseSheetSelections(req.body?.selections);
    if (parsed.error) return fail(res, 400, parsed.error);
    const pool = await q.connectDB();
    const lines = await q.sheetSelectionLines(pool, parsed.selections);
    if (lines.some((line) => !line)) {
      return fail(res, 404, 'أحد المنتجات المختارة لم يعد موجودًا أو تغيّرت فاتورته. حدّث البحث واختر من جديد.');
    }
    // فرض النطاق على الاختيار نفسه لا البحث فقط: موظف المبيعات
    // لا يبني ورقة بمنتج عميل غيره ولا بمنتج كتالوج بلا عميل،
    // ولو أرسل الاختيار مباشرة دون المرور بالبحث.
    if (lines.some((line) => !logic.canSelectSheetLine(req.auth, line))) {
      return fail(res, 403, 'موظف المبيعات يختار منتجات عملائه فقط لورقة الجوب أوردر.');
    }
    const productLines = lines.map((line) => ({
      ...line,
      invoiceNumber: line.invoiceId != null
        ? (String(line.referenceNumber || '').trim()
          || String(line.invoiceId)) : null,
    }));
    const products = await buildSheetProducts(pool, productLines);
    const header = logic.sheetSelectionHeader(productLines);
    const party = header.singleParty;
    const invoiceLine = header.singleInvoice;
    const people = party
      ? await q.peopleNames(
        pool, party.partyId, invoiceLine?.createdBy, invoiceLine?.empId)
      : { designName: null, executionName: null, salesName: null };
    const address = party
      ? logic.composeAddress(party.address, party.area, party.city) : '';
    const receiveAddress = party
      ? ([party.city, party.area].map((v) => String(v || '').trim())
        .filter(Boolean).join(' - ') || address) : '';
    const deliveryRaw = invoiceLine
      ? (productLines.find(
        (d) => d.deliveryDateIsCustom && d.deliveryDate)?.deliveryDate
        || invoiceLine.dueDate) : null;
    return ok(res, '', {
      isSelection: true,
      invoice: {
        invoiceId: invoiceLine ? Number(invoiceLine.invoiceId) : null,
        partyId: party ? Number(party.partyId) : null,
        invoiceNumber: invoiceLine
          ? (String(invoiceLine.referenceNumber || '').trim()
            || String(invoiceLine.invoiceId)) : null,
        approvalDate: invoiceLine
          ? logic.isoDate(invoiceLine.invoiceDate) : null,
        deliveryDate: logic.isoDate(deliveryRaw),
        manufacturingDays: products.reduce(
          (max, prod) => Math.max(max, Number(prod.periodDays) || 0), 0),
      },
      customer: {
        name: party ? party.partyName
          : (header.multipleParties ? 'عملاء متعددون' : null),
        phone: party ? (party.partyPhone || null) : null,
        address: address || null,
        receiveAddress: receiveAddress || null,
      },
      people: {
        designName: people.designName,
        executionName: people.executionName,
        salesName: people.salesName,
      },
      products,
      approvalTexts: [logic.APPROVAL_TEXT_1, logic.APPROVAL_TEXT_2],
      ...(await sheetExtras(
        pool, req.auth,
        invoiceLine ? Number(invoiceLine.invoiceId) : null,
        party ? party.partyId : null)),
    });
  } catch (err) {
    return fail(res, err.statusCode || 500, publicMessage(err, 'تعذر تحميل ورقة المنتجات المختارة.'));
  }
}

// ─── العينة الواحدة: قراءة وتسليم وإرسال وقرار ───────────────
async function loadSampleOrder(req, res) {
  const orderId = intParam(req.params.orderId);
  if (!orderId) {
    fail(res, 400, 'اختر أمر التنفيذ أولًا.');
    return null;
  }
  const pool = await q.connectDB();
  const order = await q.executionOrderById(pool, orderId);
  if (!order) {
    fail(res, 404, 'أمر التنفيذ غير موجود.');
    return null;
  }
  return { pool, order, orderId };
}

async function getSample(req, res) {
  try {
    const loaded = await loadSampleOrder(req, res);
    if (!loaded) return undefined;
    const { pool, order, orderId } = loaded;
    if (!(await canViewExecution(req.auth, pool))
      && !policy.jobOrder.canPlanSample(req.auth)) {
      return fail(res, 403, 'العينة لأصحاب صلاحية أمر التنفيذ وخطة الإنتاج فقط.');
    }
    return ok(res, '', {
      order: {
        executionOrderId: orderId,
        invoiceId: order.invoiceId,
        partyId: order.partyId,
        partyName: order.partyName,
        invoiceNumber: String(order.referenceNumber || '').trim()
          || String(order.invoiceId),
      },
      sample: await sampleView(pool, req.auth, orderId),
    });
  } catch (err) {
    return fail(res, err.statusCode || 500, publicMessage(err, 'تعذر تحميل العينة.'));
  }
}

async function deliverSample(req, res) {
  try {
    const loaded = await loadSampleOrder(req, res);
    if (!loaded) return undefined;
    const { pool, orderId } = loaded;
    const snapshot = await q.sampleSnapshot(pool, orderId);
    const isResponsible = req.auth?.employeeId != null
      && snapshot.responsibleEmployeeId != null
      && Number(req.auth.employeeId) === Number(snapshot.responsibleEmployeeId);
    if (!isResponsible && !policy.jobOrder.canDeliverSampleByRole(req.auth)) {
      return fail(res, 403, 'تسليم العينة لمسئولها أو لمدير الإنتاج أو مدير المصنع أو الأدمن.');
    }
    if (!(await q.columnReady(pool, 'ExecutionOrders', 'SampleDeliveredAt'))) {
      return fail(res, 409, 'تسجيل تسليم العينة غير مفعّل بعد. تواصل مع الإدارة لتفعيله.');
    }
    const updated = await pool.request()
      .input('orderId', sql.Int, orderId)
      .query(`UPDATE ExecutionOrders SET SampleDeliveredAt = GETDATE()
              WHERE ExecutionOrderId = @orderId
                AND SampleRequired = 1 AND SampleDeliveredAt IS NULL`);
    if (updated.rowsAffected[0] !== 1) {
      return fail(res, 409, 'العينة غير مطلوبة، أو سُجّل تسليمها من قبل.');
    }
    return ok(res, 'تم تسجيل تسليم العينة.', {
      sample: await sampleView(pool, req.auth, orderId),
    });
  } catch (err) {
    return fail(res, err.statusCode || 500, publicMessage(err, 'تعذر تسجيل تسليم العينة.'));
  }
}

async function sendSample(req, res) {
  try {
    const loaded = await loadSampleOrder(req, res);
    if (!loaded) return undefined;
    const { pool, orderId } = loaded;
    if (!policy.jobOrder.canPlanSample(req.auth)) {
      return fail(res, 403, 'إرسال عينتي القشرة والدهان لمدير الإنتاج أو الأدمن.');
    }
    const batch = await q.sampleBatch(pool, orderId);
    if (logic.sampleBatchLocked(batch)) {
      return fail(res, 409, 'العينتان مرسلتان أصلًا وينتظران قرار العميل، أو اعتُمدتا.');
    }
    const veneer = req.files?.veneer?.[0] || null;
    const paint = req.files?.paint?.[0] || null;
    const veneerError = validateUpload(veneer, 'صورة القشرة');
    if (veneerError) return fail(res, 400, veneerError);
    const paintError = validateUpload(paint, 'صورة الدهان');
    if (paintError) return fail(res, 400, paintError);
    if (!(await q.tableReady(pool, 'ProductionPlanSampleBatches'))) {
      return fail(res, 409, 'تعذر إرسال العينة.');
    }
    if (!(await q.columnReady(pool, 'ProductionPlanSampleBatches', 'VeneerImagePath'))) {
      return fail(res, 409, 'صور عينتي القشرة والدهان غير مفعّلة بعد. تواصل مع الإدارة لتفعيلها.');
    }
    let veneerPath;
    let paintPath;
    try {
      veneerPath = saveUpload(['plan-samples', orderId], 'veneer', veneer);
      paintPath = saveUpload(['plan-samples', orderId], 'paint', paint);
    } catch (_) {
      return fail(res, 500, 'تعذر حفظ صور العينتين.');
    }
    const inserted = await pool.request()
      .input('orderId', sql.Int, orderId)
      .input('actor', sql.NVarChar(100), actorName(req.auth))
      .input('veneerPath', sql.NVarChar(500), veneerPath)
      .input('paintPath', sql.NVarChar(500), paintPath)
      .query(`INSERT INTO ProductionPlanSampleBatches
                (ExecutionOrderId, SentAt, DueAt, Status, SentBy, Note,
                 VeneerImagePath, PaintImagePath)
              OUTPUT INSERTED.BatchId AS batchId
              VALUES (@orderId, GETDATE(),
                      DATEADD(DAY, ${logic.SAMPLE_REPLY_DAYS},
                              CAST(GETDATE() AS DATE)),
                      'Pending', @actor, N'قشرة ودهان',
                      @veneerPath, @paintPath)`);
    return ok(res, 'أُرسلت عينتا القشرة والدهان معًا. مهلة الرد 5 أيام.', {
      batchId: inserted.recordset[0].batchId,
      sample: await sampleView(pool, req.auth, orderId),
    });
  } catch (err) {
    return fail(res, err.statusCode || 500, publicMessage(err, 'تعذر إرسال العينتين.'));
  }
}

async function decideSample(req, res) {
  try {
    const loaded = await loadSampleOrder(req, res);
    if (!loaded) return undefined;
    const { pool, orderId } = loaded;
    if (!policy.jobOrder.canPlanSample(req.auth)) {
      return fail(res, 403, 'قرار عينتي القشرة والدهان لمدير الإنتاج أو الأدمن.');
    }
    const status = String(req.body?.status || '');
    if (!['Approved', 'Rejected', 'Released'].includes(status)) {
      return fail(res, 400, 'اختر قرار العميل.');
    }
    const batch = await q.sampleBatch(pool, orderId);
    if (!batch || batch.status !== 'Pending') {
      return fail(res, 409, 'لا توجد عينتان بانتظار قرار العميل.');
    }
    if (status === 'Released'
      && !logic.sampleBatchExpired(batch, cairoToday())) {
      return fail(res, 409, 'مهلة رد العميل لم تنتهِ بعد.');
    }
    const updated = await pool.request()
      .input('batchId', sql.Int, batch.batchId)
      .input('status', sql.NVarChar(20), status)
      .input('actor', sql.NVarChar(100), actorName(req.auth))
      .query(`UPDATE ProductionPlanSampleBatches
              SET Status = @status, DecidedAt = GETDATE(), DecidedBy = @actor
              WHERE BatchId = @batchId AND Status = 'Pending'`);
    if (updated.rowsAffected[0] !== 1) {
      return fail(res, 409, 'سُجّل قرار العينتين أصلًا.');
    }
    const message = status === 'Approved' ? 'تم تسجيل اعتماد العميل.'
      : status === 'Rejected' ? 'تم تسجيل رفض العميل.'
        : 'تمت المتابعة بعد انتهاء المهلة.';
    return ok(res, message, {
      sample: await sampleView(pool, req.auth, orderId),
    });
  } catch (err) {
    return fail(res, err.statusCode || 500, publicMessage(err, 'تعذر تسجيل قرار العينتين.'));
  }
}

// ─── ساعة العينة (RunDueAsync) ───────────────────────────────
async function createSystemDayPenalty(pool, employeeId, reason) {
  const employee = await penalties.getTargetEmployee(employeeId);
  if (!employee) return false;
  const requestedMonth = penalties.currentMonth();
  const { month } = await penalties.rollOverTargetMonth(employeeId, requestedMonth);
  const { computedAmount } = await penalties.computePenaltyAmount(
    employee, { type: 'Days', daysCount: 1 }, month);
  const adminResult = await pool.request().query(`
    SELECT TOP 1 UserID FROM Users
    WHERE REPLACE(ISNULL(Role, ''), ' ', '') = 'Admin'
      AND (IsActive IS NULL OR IsActive = 1)
    ORDER BY UserID`);
  let createdBy = adminResult.recordset[0]?.UserID;
  if (!createdBy) {
    const anyResult = await pool.request().query(
      'SELECT TOP 1 UserID FROM Users ORDER BY UserID');
    createdBy = anyResult.recordset[0]?.UserID;
  }
  if (!createdBy) return false;
  await penalties.insertPenalty({
    employeeId,
    type: 'Days',
    daysCount: 1,
    computedAmount,
    targetMonth: month,
    reason: String(reason).slice(0, 500),
    status: 'Approved',
    createdBy,
    approvedBy: createdBy,
    approvedAt: new Date(),
  });
  return true;
}

async function markSampleClock(pool, orderId, column) {
  const updated = await pool.request()
    .input('orderId', sql.Int, orderId)
    .query(`UPDATE ExecutionOrders SET ${column} = GETDATE()
            WHERE ExecutionOrderId = @orderId
              AND ${column} IS NULL AND SampleDeliveredAt IS NULL`);
  return updated.rowsAffected[0] === 1;
}

async function runSampleClock(now = new Date()) {
  const pool = await q.connectDB();
  const rows = await q.sampleDueRows(pool);
  let acted = 0;
  for (const row of rows) {
    const actions = logic.sampleClockActions(row, now);
    for (const action of actions) {
      try {
        if (action === 'remind') {
          if (!(await markSampleClock(pool, row.orderId, 'SampleReminderAt'))) continue;
          const user = await q.usernameForEmployee(pool, row.responsibleEmployeeId);
          if (user) {
            await sendNotices([{
              ...logic.sampleReminderNotice(row), recipients: [user],
            }], 'system');
          }
          acted += 1;
        } else if (action === 'penalizeOwner') {
          if (!(await markSampleClock(pool, row.orderId, 'SampleOwnerPenaltyAt'))) continue;
          if (row.responsibleEmployeeId != null) {
            const penalty = logic.sampleOwnerPenalty(row);
            await createSystemDayPenalty(pool, row.responsibleEmployeeId, penalty.reason);
            const user = await q.usernameForEmployee(pool, row.responsibleEmployeeId);
            if (user) {
              await sendNotices([{
                ...penalty.notice, recipients: [user],
              }], 'system');
            }
          }
          acted += 1;
        } else if (action === 'penalizeManagers') {
          if (!(await markSampleClock(pool, row.orderId, 'SampleManagerPenaltyAt'))) continue;
          const managers = await pool.request().query(`
            SELECT Username, employeeID, Role FROM Users
            WHERE (IsActive IS NULL OR IsActive = 1)
              AND Username IS NOT NULL AND employeeID IS NOT NULL
              AND Role IS NOT NULL`);
          for (const manager of managers.recordset) {
            const role = String(manager.Role).replace(/\s+/g, '').toLowerCase();
            if (role !== 'productionmanager' && role !== 'factorymanager') continue;
            const seat = role === 'productionmanager' ? 'مدير الإنتاج' : 'مدير المصنع';
            const penalty = logic.sampleManagerPenalty(row, seat);
            await createSystemDayPenalty(pool, manager.employeeID, penalty.reason);
            await sendNotices([{
              ...penalty.notice, recipients: [manager.Username],
            }], 'system');
          }
          acted += 1;
        }
      } catch (err) {
        console.error('sample clock row failed:', row.orderId, err.message);
      }
    }
  }
  return acted;
}

// ─── معرض صور Job Order (بند بيومى 5) ────────────────────────
// صور معنونة (عينة/رسم 2D/صورة 3D/تصميم تصنيع/صورة نهائية)
// بمقاساتها وملاحظاتها لكل منتج ومكوّن في أمر التشغيل.
// النموذج الثابت في job-order.gallery: 3D واحدة مطلوبة لكل
// منتج والمعرض الإضافي اختياري، و2D وتصميم تصنيع مطلوبان
// لكل مكوّن والنهائية اختيارية، بلا خانة مرجع إضافي ولا
// صورة رئيسية مطلوبة منفصلة. صور الكتالوج اقتراحات فقط حتى
// يعتمدها المهندس على هذا الـ Job Order؛ الاعتماد والإضافة
// والحذف للمهندسين (مقعدا التصميم والتنفيذ أو الدور عند فراغ
// المقعد، والأدمن) ويُفرض على الخادم قبل أي كتابة. العرض
// ببوابة أمر التنفيذ نفسها. لا أسعار ولا تكاليف.
async function galleryPermissions(pool, auth, invoice) {
  const people = await q.peopleNames(
    pool, invoice.partyId, invoice.createdBy, invoice.empId);
  const canView = policy.jobOrder.canViewGallery(auth)
    || await q.isEngineerAccount(pool, auth);
  const seatArgs = {
    isAdmin: policy.roles.admin(auth),
    employeeId: auth?.employeeId,
    seats: people.seats,
    isDesignRole: policy.roles.designEngineer(auth),
    isExecutionRole: policy.roles.executionEngineer(auth),
  };
  const canEdit = gallery.canEditGallery(seatArgs);
  const canAdd = gallery.canAddGallery({
    ...seatArgs,
    isFactoryManager: policy.roles.factoryManager(auth),
    isProductionManager: policy.roles.productionManager(auth),
  });
  const canExempt = policy.jobOrder.canExemptGallerySlot(auth);
  return { people, canView, canEdit, canAdd, canExempt };
}

function galleryImageShape(row, componentCatalogById) {
  const componentImage = row.componentImageId != null
    ? componentCatalogById.get(Number(row.componentImageId)) : null;
  return {
    galleryImageId: row.galleryImageId,
    productId: row.productId,
    componentId: row.componentId ?? null,
    kind: row.kind,
    kindLabel: gallery.kindLabel(row.kind),
    required: gallery.isRequiredKind(row),
    source: row.hasContent ? 'upload'
      : row.catalogImageId != null ? 'catalog' : 'componentCatalog',
    url: row.hasContent
      ? `/api/job-order/gallery/images/${row.galleryImageId}/content`
      : row.catalogImageId != null
        ? `/api/product-image-by-id/${row.catalogImageId}`
        : componentImage?.path || null,
    catalogImageId: row.catalogImageId ?? null,
    componentImageId: row.componentImageId ?? null,
    note: row.note || null,
    dimensions: row.dimensions || null,
    createdBy: row.createdBy || null,
    createdAt: logic.isoDateTime(row.createdAt),
    approvedBy: row.approvedBy || null,
    approvedAt: logic.isoDateTime(row.approvedAt),
    approved: Boolean(row.approvedBy),
  };
}

async function buildGallery(pool, auth, invoice) {
  const { people, canView, canEdit, canAdd, canExempt } =
    await galleryPermissions(pool, auth, invoice);
  const details = await q.invoiceDetails(pool, invoice.invoiceId);
  const productLines = [];
  const seen = new Set();
  for (const detail of details) {
    const key = Number(detail.productId);
    if (seen.has(key)) {
      const existing = productLines.find((d) => Number(d.productId) === key);
      existing.quantity = Number(existing.quantity) + Number(detail.quantity);
      continue;
    }
    seen.add(key);
    productLines.push({ ...detail });
  }
  const productIds = productLines.map((d) => d.productId);
  const components = await q.componentsOfProducts(pool, productIds);
  const componentIds = components.map((c) => c.componentId);
  const [questions, productAnswers, componentAnswers, catalog,
    componentCatalog, rows, order, slotStates, movements] = await Promise.all([
    q.standardQuestions(pool),
    q.specAnswers(pool, 'Product', productIds),
    q.specAnswers(pool, 'Component', componentIds),
    q.catalogImages(pool, productIds),
    q.componentCatalogImages(pool, componentIds),
    q.galleryRows(pool, invoice.invoiceId),
    q.executionOrderOfInvoice(pool, invoice.invoiceId),
    q.gallerySlotStates(pool, [invoice.invoiceId]),
    q.galleryMovements(pool, invoice.invoiceId),
  ]);
  const linkedIds = [...new Set(components
    .map((c) => c.linkedProductId).filter((id) => id != null).map(Number))];
  const linkedNames = new Map();
  if (linkedIds.length > 0) {
    const request = pool.request();
    const list = q.inParams(request, 'gl', linkedIds);
    const result = await request.query(
      `SELECT ProductID AS productId, ProductName AS productName
       FROM Products WHERE ProductID IN (${list})`);
    for (const row of result.recordset) {
      linkedNames.set(Number(row.productId), row.productName);
    }
  }
  const componentCatalogById = new Map();
  for (const images of componentCatalog.values()) {
    for (const image of images) {
      componentCatalogById.set(Number(image.componentImageId), image);
    }
  }
  const shaped = rows.map((row) => galleryImageShape(row, componentCatalogById));
  const slotOf = (productId, componentId, kind) => slotStates.find(
    (s) => Number(s.productId) === Number(productId)
      && (componentId == null
        ? s.componentId == null
        : Number(s.componentId) === Number(componentId))
      && s.kind === kind) || null;
  const slotShape = (slot) => (slot ? {
    slotStateId: slot.slotStateId,
    state: slot.state,
    stateLabel: gallery.slotStateLabel(slot.state),
    reason: slot.reason,
    createdBy: slot.createdBy || null,
    createdAt: logic.isoDateTime(slot.createdAt),
  } : null);
  const approvedImg = (img) => Boolean(img.approvedBy);
  const summaryInput = productLines.map((detail) => {
    const productId = Number(detail.productId);
    const productComponents = components
      .filter((c) => Number(c.productId) === productId);
    return {
      productId,
      productName: detail.productName,
      hasThreeD: shaped.some((img) => Number(img.productId) === productId
        && img.componentId == null && img.kind === gallery.KIND.ThreeD
        && approvedImg(img)),
      threeDExempt: Boolean(slotOf(productId, null, gallery.KIND.ThreeD)),
      components: productComponents.map((component) => ({
        componentId: component.componentId,
        componentName: component.componentName,
        hasDrawing: shaped.some(
          (img) => Number(img.componentId) === Number(component.componentId)
            && img.kind === gallery.KIND.Drawing && approvedImg(img)),
        drawingExempt: Boolean(slotOf(
          productId, component.componentId, gallery.KIND.Drawing)),
        hasManufacturing: shaped.some(
          (img) => Number(img.componentId) === Number(component.componentId)
            && img.kind === gallery.KIND.Manufacturing && approvedImg(img)),
        manufacturingExempt: Boolean(slotOf(
          productId, component.componentId, gallery.KIND.Manufacturing)),
      })),
    };
  });
  const summary = gallery.missingSummary(summaryInput);
  const summaryByProduct = new Map(
    summary.products.map((p) => [Number(p.productId), p]));
  const products = productLines.map((detail) => {
    const productId = Number(detail.productId);
    const facts = logic.pieceFacts(
      questions, productAnswers.get(productId) || []);
    const productImages = shaped.filter(
      (img) => Number(img.productId) === productId && img.componentId == null);
    const threeD = productImages.find(
      (img) => img.kind === gallery.KIND.ThreeD) || null;
    const productSummary = summaryByProduct.get(productId);
    const componentSummaryById = new Map(
      (productSummary?.components || [])
        .map((c) => [Number(c.componentId), c]));
    return {
      productId,
      code: String(productId),
      name: detail.productName,
      quantity: Number(detail.quantity),
      quantityText: logic.formatQty(detail.quantity),
      description: detail.productDescription || null,
      manufacturingDescription: detail.manufacturingDescription || null,
      size: facts.size,
      variables: facts.variables,
      exclusions: facts.exclusions,
      threeD,
      threeDSlot: slotShape(slotOf(productId, null, gallery.KIND.ThreeD)),
      images: productImages,
      // اقتراحات الكتالوج: لا تُحتسب 3D مكتملة إلا باعتمادها.
      suggestions: (catalog.get(productId) || []).map((image) => ({
        catalogImageId: image.catalogImageId,
        url: `/api/product-image-by-id/${image.catalogImageId}`,
        note: image.note,
        isPrimary: image.isPrimary,
        approved: threeD?.catalogImageId != null
          && Number(threeD.catalogImageId) === Number(image.catalogImageId),
      })),
      missing: productSummary?.missing || [],
      missingLabels: productSummary?.missingLabels || [],
      missingCount: productSummary?.missingCount ?? 0,
      requiredCount: productSummary?.requiredCount ?? 0,
      components: components
        .filter((c) => Number(c.productId) === productId)
        .map((component) => {
          const componentId = Number(component.componentId);
          const componentFacts = logic.pieceFacts(
            questions, componentAnswers.get(componentId) || []);
          const componentImages = shaped.filter(
            (img) => Number(img.componentId) === componentId);
          const componentSummary = componentSummaryById.get(componentId);
          return {
            componentId,
            name: component.componentName,
            quantity: Number(component.quantity),
            quantityText: logic.formatQty(component.quantity),
            linkedProductName: component.linkedProductId != null
              ? (linkedNames.get(Number(component.linkedProductId)) || null)
              : null,
            specNote: component.specNote || null,
            size: componentFacts.size,
            variables: componentFacts.variables,
            exclusions: componentFacts.exclusions,
            images: componentImages,
            suggestions: (componentCatalog.get(componentId) || [])
              .map((image) => ({
                componentImageId: image.componentImageId,
                kind: gallery.normalizeKind(image.kind) || gallery.KIND.Final,
                kindLabel: gallery.kindLabel(
                  gallery.normalizeKind(image.kind) || gallery.KIND.Final),
                url: image.path,
                approved: componentImages.some(
                  (img) => img.componentImageId != null
                    && Number(img.componentImageId)
                      === Number(image.componentImageId)),
              })),
            missing: componentSummary?.missing || [],
            missingLabels: componentSummary?.missingLabels || [],
            missingCount: componentSummary?.missingCount ?? 0,
            requiredCount: componentSummary?.requiredCount ?? 0,
            drawingSlot: slotShape(slotOf(
              productId, componentId, gallery.KIND.Drawing)),
            manufacturingSlot: slotShape(slotOf(
              productId, componentId, gallery.KIND.Manufacturing)),
          };
        }),
    };
  });
  const sample = order
    ? await sampleView(pool, auth, order.executionOrderId) : null;
  return {
    invoice: {
      invoiceId: invoice.invoiceId,
      partyId: invoice.partyId,
      partyName: invoice.partyName,
      partyPhone: invoice.partyPhone || null,
      invoiceNumber: String(invoice.referenceNumber || '').trim()
        || String(invoice.invoiceId),
    },
    people: {
      designName: people.designName,
      executionName: people.executionName,
      designEmployeeId: people.seats.designEmployeeId,
      executionEmployeeId: people.seats.executionEmployeeId,
    },
    sample: sample ? {
      required: sample.required,
      stateText: sample.stateText,
      note: sample.note,
      imagePath: sample.imagePath,
      dueAt: sample.dueAt,
      deliveredAt: sample.deliveredAt,
      responsibleName: sample.responsibleName,
    } : null,
    products,
    summary: {
      missingCount: summary.missingCount,
      requiredCount: summary.requiredCount,
      complete: summary.missingCount === 0,
      missingText: gallery.missingDescription(summary),
    },
    permissions: { canView, canEdit, canAdd, canExempt },
    movements,
    help: [
      'لكل منتج صورة 3D واحدة مطلوبة ومعتمدة، وأي صور إضافية معنونة (عينة أو صورة نهائية) اختيارية.',
      'لكل مكوّن رسم 2D وتصميم تصنيع مطلوبان، والصورة النهائية اختيارية.',
      'صور الكتالوج اقتراحات فقط ولا تُحتسب مكتملة حتى يعتمدها المهندس على هذا الـ Job Order.',
      'زر «إضافة صور» يرفع صورة جديدة بنوعها ومقاساتها وملاحظاتها، واعتماد اقتراح الكتالوج من زر «اعتماد» على الصورة المقترحة.',
      'لا توجد خانة مرجع إضافي ولا صورة رئيسية مطلوبة منفصلة؛ كل صورة بعنوان نوعها.',
    ],
  };
}

// هدف الصورة داخل فاتورة هذا الـ Job Order حصرًا: منتج من
// بنودها، ومكوّن من مكونات ذلك المنتج إن ذُكر.
async function galleryTarget(pool, invoiceId, productId, componentId) {
  const details = await q.invoiceDetails(pool, invoiceId);
  const detail = details.find(
    (d) => Number(d.productId) === Number(productId));
  if (!detail) return { error: 'المنتج ليس من منتجات هذا الـ Job Order.' };
  if (componentId) {
    const components = await q.componentsOfProducts(pool, [productId]);
    const component = components.find(
      (c) => Number(c.componentId) === Number(componentId));
    if (!component) return { error: 'المكوّن ليس من مكونات هذا المنتج.' };
    return { detail, component };
  }
  return { detail, component: null };
}

async function loadGalleryInvoice(req, res, { edit = false, add = false, exempt = false } = {}) {
  const invoiceId = intParam(req.params.invoiceId);
  if (!invoiceId) {
    fail(res, 400, 'اختر الفاتورة أولًا.');
    return null;
  }
  const pool = await q.connectDB();
  const invoice = await q.getInvoice(pool, invoiceId);
  if (!invoice) {
    fail(res, 404, 'الفاتورة غير موجودة.');
    return null;
  }
  const { canView, canEdit, canAdd, canExempt } =
    await galleryPermissions(pool, req.auth, invoice);
  if (!canView) {
    fail(res, 403, 'معرض صور الجوب أوردر لأصحاب صلاحية أمر التنفيذ وطاقم المصنع والإنتاج والمهندسين فقط.');
    return null;
  }
  if (edit && !canEdit) {
    fail(res, 403, 'اعتماد صور المعرض واقتراحات الكتالوج لمهندس التصميم أو التنفيذ المسند أو بالدور عند فراغ المقعد، أو الأدمن فقط.');
    return null;
  }
  if (add && !canAdd) {
    fail(res, 403, 'إضافة صور المنتج للمهندسين المسندين ومديري المصنع والإنتاج والأدمن فقط.');
    return null;
  }
  if (exempt && !canExempt) {
    fail(res, 403, 'إعفاء المدير لمدير المصنع أو مدير الإنتاج أو الأدمن فقط.');
    return null;
  }
  return { pool, invoice, canView, canEdit, canAdd, canExempt };
}

async function getGallery(req, res) {
  try {
    const loaded = await loadGalleryInvoice(req, res);
    if (!loaded) return undefined;
    const data = await buildGallery(loaded.pool, req.auth, loaded.invoice);
    return ok(res, '', { gallery: data });
  } catch (err) {
    return fail(res, err.statusCode || 500, publicMessage(err, 'تعذر تحميل معرض صور الجوب أوردر.'));
  }
}

function galleryNoteFields(body) {
  const note = String(body?.note || '').trim().slice(0, 1000) || null;
  const dimensions = String(body?.dimensions || '').trim().slice(0, 200) || null;
  return { note, dimensions };
}

async function addGalleryImage(req, res) {
  try {
    const loaded = await loadGalleryInvoice(req, res, { add: true });
    if (!loaded) return undefined;
    const productId = intParam(req.body?.productId);
    const componentId = req.body?.componentId
      ? intParam(req.body.componentId) : null;
    if (!productId || (req.body?.componentId && !componentId)) {
      return fail(res, 400, 'اختر المنتج أو المكوّن أولًا.');
    }
    const kindCheck = gallery.validateGalleryKind({
      kind: req.body?.kind, componentId,
    });
    if (kindCheck.error) return fail(res, 400, kindCheck.error);
    const target = await galleryTarget(
      loaded.pool, loaded.invoice.invoiceId, productId, componentId);
    if (target.error) return fail(res, 400, target.error);
    const fileError = validateUpload(
      req.file, gallery.kindLabel(kindCheck.kind));
    if (fileError) return fail(res, 400, fileError);
    const { note, dimensions } = galleryNoteFields(req.body);
    const replace = req.body?.replace === 'true' || req.body?.replace === true;
    // صورة المهندس/الأدمن معتمدة فورًا، وصورة مدير المصنع أو
    // الإنتاج تنتظر «اعتماد الصورة» من المهندس.
    const approved = loaded.canEdit;
    const galleryImageId = await q.insertGalleryImage(loaded.pool, {
      invoiceId: loaded.invoice.invoiceId,
      productId,
      componentId,
      kind: kindCheck.kind,
      content: req.file.buffer,
      contentType: logic.IMAGE_TYPES[logic.imageExtension(req.file.originalname)],
      note,
      dimensions,
      actor: actorName(req.auth),
      approved,
      replace,
    });
    await q.galleryMovement(loaded.pool, {
      invoiceId: loaded.invoice.invoiceId,
      action: replace ? 'GalleryImageReplaced' : 'GalleryImageAdded',
      actor: actorName(req.auth),
      data: {
        text: `${replace ? 'استُبدلت' : 'أُضيفت'} ${gallery.kindLabel(kindCheck.kind)}`
          + ` لمنتج ${target.detail.productName}`
          + `${target.component ? ` — ${target.component.componentName}` : ''}`
          + `${approved ? ' معتمدة' : ' بانتظار اعتماد المهندس'}.`,
        productId, componentId, kind: kindCheck.kind, galleryImageId,
      },
    });
    const data = await buildGallery(loaded.pool, req.auth, loaded.invoice);
    return ok(res, approved
      ? `تمت إضافة ${gallery.kindLabel(kindCheck.kind)} معتمدة إلى معرض الجوب أوردر.`
      : `أُضيفت ${gallery.kindLabel(kindCheck.kind)} وتنتظر اعتماد المهندس.`, {
      galleryImageId, gallery: data,
    });
  } catch (err) {
    if (err.number === 2601 || err.number === 2627) {
      return fail(res, 409, 'تغيّرت صورة 3D المعتمدة للتو. حدّث المعرض وحاول مرة أخرى.');
    }
    return fail(res, err.statusCode || 500, publicMessage(err, 'تعذر إضافة صورة المعرض.'));
  }
}

// اعتماد اقتراح كتالوج: صورة منتج تصبح 3D المعتمدة، وصورة
// مكوّن تصبح نوعها المسجل في الكتالوج (2D/تصنيع/نهائية).
// النوع يُشتق خادميًا من صورة الكتالوج نفسها لا من العميل.
async function approveCatalogImage(req, res) {
  try {
    const loaded = await loadGalleryInvoice(req, res, { edit: true });
    if (!loaded) return undefined;
    const productId = intParam(req.body?.productId);
    const componentId = req.body?.componentId
      ? intParam(req.body.componentId) : null;
    const catalogImageId = req.body?.catalogImageId
      ? intParam(req.body.catalogImageId) : null;
    const componentImageId = req.body?.componentImageId
      ? intParam(req.body.componentImageId) : null;
    if (!productId || (req.body?.componentId && !componentId)
      || Boolean(catalogImageId) === Boolean(componentImageId)) {
      return fail(res, 400, 'اختر صورة كتالوج مقترحة واحدة لاعتمادها.');
    }
    if (componentId && !componentImageId) {
      return fail(res, 400, 'اقتراح المكوّن يُعتمد من صور كتالوج المكوّن نفسه.');
    }
    if (!componentId && !catalogImageId) {
      return fail(res, 400, 'اقتراح المنتج يُعتمد من صور كتالوج المنتج نفسه.');
    }
    const target = await galleryTarget(
      loaded.pool, loaded.invoice.invoiceId, productId, componentId);
    if (target.error) return fail(res, 400, target.error);
    let kind;
    const wantedKind = req.body?.kind
      ? gallery.normalizeKind(req.body.kind) : null;
    if (catalogImageId) {
      const catalog = await q.catalogImages(loaded.pool, [productId]);
      const image = (catalog.get(Number(productId)) || [])
        .find((img) => Number(img.catalogImageId) === Number(catalogImageId));
      if (!image) return fail(res, 404, 'صورة الكتالوج المقترحة ليست لهذا المنتج.');
      // استخدام المقترح كـ3D أو إضافته للمعرض تحديدًا
      // (عينة/نهائية) باختيار المهندس.
      kind = wantedKind || gallery.KIND.ThreeD;
      const kindCheck = gallery.validateGalleryKind({ kind, componentId });
      if (kindCheck.error) return fail(res, 400, kindCheck.error);
      kind = kindCheck.kind;
    } else {
      const componentCatalog = await q.componentCatalogImages(
        loaded.pool, [componentId]);
      const image = (componentCatalog.get(Number(componentId)) || [])
        .find((img) => Number(img.componentImageId) === Number(componentImageId));
      if (!image) return fail(res, 404, 'صورة الكتالوج المقترحة ليست لهذا المكوّن.');
      kind = wantedKind || gallery.normalizeKind(image.kind)
        || gallery.KIND.Final;
      const kindCheck = gallery.validateGalleryKind({ kind, componentId });
      if (kindCheck.error) return fail(res, 400, kindCheck.error);
      kind = kindCheck.kind;
    }
    const { note, dimensions } = galleryNoteFields(req.body);
    const galleryImageId = await q.insertGalleryImage(loaded.pool, {
      invoiceId: loaded.invoice.invoiceId,
      productId,
      componentId,
      kind,
      catalogImageId,
      componentImageId,
      note,
      dimensions,
      actor: actorName(req.auth),
      replace: req.body?.replace === true,
    });
    await q.galleryMovement(loaded.pool, {
      invoiceId: loaded.invoice.invoiceId,
      action: 'GalleryCatalogApproved',
      actor: actorName(req.auth),
      data: {
        text: `اعتمد المهندس اقتراح كتالوج ${gallery.kindLabel(kind)}`
          + ` لمنتج ${target.detail.productName}`
          + `${target.component ? ` — ${target.component.componentName}` : ''}.`,
        productId, componentId, kind, galleryImageId,
      },
    });
    const data = await buildGallery(loaded.pool, req.auth, loaded.invoice);
    return ok(res, `اعتمد المهندس اقتراح الكتالوج ${gallery.kindLabel(kind)} على هذا الجوب أوردر.`, {
      galleryImageId, gallery: data,
    });
  } catch (err) {
    if (err.number === 2601 || err.number === 2627) {
      return fail(res, 409, 'تغيّرت صورة 3D المعتمدة للتو. حدّث المعرض وحاول مرة أخرى.');
    }
    return fail(res, err.statusCode || 500, publicMessage(err, 'تعذر اعتماد اقتراح الكتالوج.'));
  }
}

async function deleteGalleryImage(req, res) {
  try {
    const loaded = await loadGalleryInvoice(req, res, { edit: true });
    if (!loaded) return undefined;
    const galleryImageId = intParam(req.params.galleryImageId);
    if (!galleryImageId) return fail(res, 400, 'اختر صورة المعرض أولًا.');
    const before = (await q.galleryRows(loaded.pool, loaded.invoice.invoiceId))
      .find((row) => Number(row.galleryImageId) === galleryImageId);
    const removed = await q.deleteGalleryImage(
      loaded.pool, loaded.invoice.invoiceId, galleryImageId);
    if (!removed) return fail(res, 404, 'صورة المعرض غير موجودة على هذا الجوب أوردر.');
    await q.galleryMovement(loaded.pool, {
      invoiceId: loaded.invoice.invoiceId,
      action: 'GalleryImageDeleted',
      actor: actorName(req.auth),
      data: {
        text: `حُذفت ${gallery.kindLabel(before?.kind)} من معرض الجوب أوردر.`,
        productId: before?.productId ?? null,
        componentId: before?.componentId ?? null,
        kind: before?.kind ?? null, galleryImageId,
      },
    });
    const data = await buildGallery(loaded.pool, req.auth, loaded.invoice);
    return ok(res, 'حُذفت صورة المعرض، وصور الكتالوج الأصلية كما هي.', {
      gallery: data,
    });
  } catch (err) {
    return fail(res, err.statusCode || 500, publicMessage(err, 'تعذر حذف صورة المعرض.'));
  }
}

// اعتماد كل مقترحات الكتالوج للأمر كله أو لمنتج واحد:
// 3D المنتج من أول اقتراح (الرئيسية أولًا) إن لم توجد معتمدة،
// و2D/تصنيع كل مكوّن من اقتراحات نوعه إن لم يوجد معتمد،
// والنهائية المقترحة تُضاف للمعرض. الموجود المعتمد لا يُستبدل.
async function approveAllCatalog(req, res) {
  try {
    const loaded = await loadGalleryInvoice(req, res, { edit: true });
    if (!loaded) return undefined;
    const onlyProductId = req.body?.productId
      ? intParam(req.body.productId) : null;
    if (req.body?.productId && !onlyProductId) {
      return fail(res, 400, 'اختر المنتج أولًا.');
    }
    const invoiceId = loaded.invoice.invoiceId;
    const details = await q.invoiceDetails(loaded.pool, invoiceId);
    const productIds = [...new Set(details.map((d) => Number(d.productId)))]
      .filter((id) => !onlyProductId || id === onlyProductId);
    if (onlyProductId && productIds.length === 0) {
      return fail(res, 404, 'المنتج ليس من منتجات هذا الـ Job Order.');
    }
    const components = await q.componentsOfProducts(loaded.pool, productIds);
    const [catalog, componentCatalog, rows] = await Promise.all([
      q.catalogImages(loaded.pool, productIds),
      q.componentCatalogImages(
        loaded.pool, components.map((c) => c.componentId)),
      q.galleryRows(loaded.pool, invoiceId),
    ]);
    const hasApproved = (productId, componentId, kind) => rows.some(
      (row) => Number(row.productId) === Number(productId)
        && (componentId == null
          ? row.componentId == null
          : Number(row.componentId) === Number(componentId))
        && row.kind === kind && row.approvedBy);
    const alreadyCatalog = (catalogImageId, componentImageId) => rows.some(
      (row) => (catalogImageId != null
        && Number(row.catalogImageId) === Number(catalogImageId))
        || (componentImageId != null
          && Number(row.componentImageId) === Number(componentImageId)));
    let approvedCount = 0;
    for (const productId of productIds) {
      const suggestions = catalog.get(productId) || [];
      if (suggestions.length > 0
        && !hasApproved(productId, null, gallery.KIND.ThreeD)) {
        await q.insertGalleryImage(loaded.pool, {
          invoiceId, productId, componentId: null,
          kind: gallery.KIND.ThreeD,
          catalogImageId: suggestions[0].catalogImageId,
          actor: actorName(req.auth),
        });
        approvedCount += 1;
      }
      for (const component of components
        .filter((c) => Number(c.productId) === productId)) {
        const compSuggestions = componentCatalog
          .get(Number(component.componentId)) || [];
        for (const kind of [gallery.KIND.Drawing,
          gallery.KIND.Manufacturing, gallery.KIND.Final]) {
          if (kind !== gallery.KIND.Final
            && hasApproved(productId, component.componentId, kind)) continue;
          const suggestion = compSuggestions.find(
            (img) => (gallery.normalizeKind(img.kind)
              || gallery.KIND.Final) === kind
              && !alreadyCatalog(null, img.componentImageId));
          if (!suggestion) continue;
          await q.insertGalleryImage(loaded.pool, {
            invoiceId, productId,
            componentId: component.componentId,
            kind,
            componentImageId: suggestion.componentImageId,
            actor: actorName(req.auth),
          });
          approvedCount += 1;
          if (kind === gallery.KIND.Final) break;
        }
      }
    }
    await q.galleryMovement(loaded.pool, {
      invoiceId,
      action: 'GalleryCatalogApproveAll',
      actor: actorName(req.auth),
      data: {
        text: onlyProductId
          ? `اعتمد المهندس كل مقترحات كتالوج منتج (${approvedCount} صورة).`
          : `اعتمد المهندس كل مقترحات كتالوج الأمر (${approvedCount} صورة).`,
        productId: onlyProductId, approvedCount,
      },
    });
    const data = await buildGallery(loaded.pool, req.auth, loaded.invoice);
    return ok(res, approvedCount > 0
      ? `اعتُمدت ${approvedCount} من مقترحات الكتالوج.`
      : 'لا مقترحات كتالوج جديدة لاعتمادها؛ المعتمد موجود أصلًا.', {
      approvedCount, gallery: data,
    });
  } catch (err) {
    return fail(res, err.statusCode || 500,
      publicMessage(err, 'تعذر اعتماد مقترحات الكتالوج.'));
  }
}

// «اعتماد الصورة» المرفوعة المنتظرة — للمهندسين والأدمن.
async function approveGalleryImage(req, res) {
  try {
    const loaded = await loadGalleryInvoice(req, res, { edit: true });
    if (!loaded) return undefined;
    const galleryImageId = intParam(req.params.galleryImageId);
    if (!galleryImageId) return fail(res, 400, 'اختر الصورة أولًا.');
    const row = (await q.galleryRows(loaded.pool, loaded.invoice.invoiceId))
      .find((r) => Number(r.galleryImageId) === galleryImageId);
    if (!row) return fail(res, 404, 'صورة المعرض غير موجودة على هذا الجوب أوردر.');
    if (row.approvedBy) return fail(res, 409, 'الصورة معتمدة أصلًا.');
    const done = await q.approveGalleryImage(
      loaded.pool, loaded.invoice.invoiceId, galleryImageId,
      actorName(req.auth));
    if (!done) return fail(res, 409, 'تغيّرت الصورة للتو. حدّث المعرض.');
    await q.galleryMovement(loaded.pool, {
      invoiceId: loaded.invoice.invoiceId,
      action: 'GalleryImageApproved',
      actor: actorName(req.auth),
      data: {
        text: `اعتُمدت ${gallery.kindLabel(row.kind)} في معرض الجوب أوردر.`,
        productId: row.productId, componentId: row.componentId,
        kind: row.kind, galleryImageId,
      },
    });
    const data = await buildGallery(loaded.pool, req.auth, loaded.invoice);
    return ok(res, `اعتُمدت ${gallery.kindLabel(row.kind)}.`, { gallery: data });
  } catch (err) {
    return fail(res, err.statusCode || 500, publicMessage(err, 'تعذر اعتماد الصورة.'));
  }
}

// «لا ينطبق»/«إعفاء المدير» لخانة مطلوبة بسبب إلزامي.
async function setGallerySlotState(req, res) {
  try {
    const state = String(req.body?.state || '');
    const loaded = await loadGalleryInvoice(req, res, {
      add: state !== gallery.SLOT_STATE.ManagerExempt,
      exempt: state === gallery.SLOT_STATE.ManagerExempt,
    });
    if (!loaded) return undefined;
    const productId = intParam(req.body?.productId);
    const componentId = req.body?.componentId
      ? intParam(req.body.componentId) : null;
    if (!productId || (req.body?.componentId && !componentId)) {
      return fail(res, 400, 'اختر المنتج أو المكوّن أولًا.');
    }
    const kindCheck = gallery.validateGalleryKind({
      kind: req.body?.kind, componentId,
    });
    if (kindCheck.error) return fail(res, 400, kindCheck.error);
    if (!gallery.isRequiredKind({ kind: kindCheck.kind, componentId })) {
      return fail(res, 400, '«لا ينطبق» و«إعفاء المدير» للخانات المطلوبة فقط.');
    }
    const verdict = gallery.validateSlotState({
      state, reason: req.body?.reason, canExempt: loaded.canExempt,
    });
    if (verdict.error) return fail(res, verdict.status || 400, verdict.error);
    const target = await galleryTarget(
      loaded.pool, loaded.invoice.invoiceId, productId, componentId);
    if (target.error) return fail(res, 400, target.error);
    const slotStateId = await q.upsertGallerySlotState(loaded.pool, {
      invoiceId: loaded.invoice.invoiceId,
      productId, componentId, kind: kindCheck.kind,
      state: verdict.state, reason: verdict.reason,
      actor: actorName(req.auth),
    });
    await q.galleryMovement(loaded.pool, {
      invoiceId: loaded.invoice.invoiceId,
      action: verdict.state === gallery.SLOT_STATE.ManagerExempt
        ? 'GallerySlotManagerExempt' : 'GallerySlotNotApplicable',
      actor: actorName(req.auth),
      data: {
        text: `${gallery.slotStateLabel(verdict.state)}: `
          + `${gallery.kindLabel(kindCheck.kind)} لمنتج `
          + `${target.detail.productName}`
          + `${target.component ? ` — ${target.component.componentName}` : ''}. `
          + `السبب: ${verdict.reason}`,
        productId, componentId, kind: kindCheck.kind, slotStateId,
      },
    });
    const data = await buildGallery(loaded.pool, req.auth, loaded.invoice);
    return ok(res,
      `سُجّل «${gallery.slotStateLabel(verdict.state)}» لخانة `
      + `${gallery.kindLabel(kindCheck.kind)} ولن تُحتسب ناقصة.`,
      { slotStateId, gallery: data });
  } catch (err) {
    return fail(res, err.statusCode || 500,
      publicMessage(err, 'تعذر تسجيل حالة خانة الصورة.'));
  }
}

async function clearGallerySlotState(req, res) {
  try {
    const loaded = await loadGalleryInvoice(req, res, { add: true });
    if (!loaded) return undefined;
    const slotStateId = intParam(req.params.slotStateId);
    if (!slotStateId) return fail(res, 400, 'اختر حالة الخانة أولًا.');
    const removed = await q.deleteGallerySlotState(
      loaded.pool, loaded.invoice.invoiceId, slotStateId);
    if (!removed) return fail(res, 404, 'حالة الخانة غير موجودة.');
    await q.galleryMovement(loaded.pool, {
      invoiceId: loaded.invoice.invoiceId,
      action: 'GallerySlotStateCleared',
      actor: actorName(req.auth),
      data: { text: 'أُلغيت حالة خانة صورة وعادت مطلوبة.', slotStateId },
    });
    const data = await buildGallery(loaded.pool, req.auth, loaded.invoice);
    return ok(res, 'أُلغيت حالة الخانة وعادت مطلوبة.', { gallery: data });
  } catch (err) {
    return fail(res, err.statusCode || 500,
      publicMessage(err, 'تعذر إلغاء حالة خانة الصورة.'));
  }
}

// محتوى صورة مرفوعة: ببوابة عرض المعرض على فاتورتها نفسها.
async function galleryImageContent(req, res) {
  try {
    const galleryImageId = intParam(req.params.galleryImageId);
    if (!galleryImageId) return fail(res, 400, 'اختر صورة المعرض أولًا.');
    const pool = await q.connectDB();
    const row = await q.galleryImageContent(pool, galleryImageId);
    if (!row || !row.content) return fail(res, 404, 'صورة المعرض غير موجودة.');
    const invoice = await q.getInvoice(pool, row.invoiceId);
    if (!invoice) return fail(res, 404, 'الفاتورة غير موجودة.');
    const { canView } = await galleryPermissions(pool, req.auth, invoice);
    if (!canView) {
      return fail(res, 403, 'معرض صور الجوب أوردر لأصحاب صلاحية أمر التنفيذ وطاقم المصنع والإنتاج والمهندسين فقط.');
    }
    res.set('Content-Type', row.contentType || 'image/jpeg');
    res.set('Cache-Control', 'private, max-age=86400');
    return res.send(Buffer.from(row.content));
  } catch (err) {
    return fail(res, err.statusCode || 500, publicMessage(err, 'تعذر تحميل صورة المعرض.'));
  }
}

// عدّ ناقص المعرض لفاتورة بلا بناء العرض الكامل (تفاصيل أمر
// التنفيذ): منتجات مميزة ومكوناتها وصفوف المعرض المعتمدة.
async function gallerySummaryOfInvoice(pool, invoiceId, details) {
  const productIds = [...new Set(details.map((d) => Number(d.productId)))];
  const components = await q.componentsOfProducts(pool, productIds);
  const rows = await q.galleryRows(pool, invoiceId);
  const slotStates = await q.gallerySlotStates(pool, [invoiceId]);
  const exempt = (productId, componentId, kind) => slotStates.some(
    (s) => Number(s.productId) === Number(productId)
      && (componentId == null
        ? s.componentId == null
        : Number(s.componentId) === Number(componentId))
      && s.kind === kind);
  const byProduct = new Map();
  for (const detail of details) {
    if (!byProduct.has(Number(detail.productId))) {
      byProduct.set(Number(detail.productId), detail);
    }
  }
  return gallery.missingSummary([...byProduct.values()].map((detail) => ({
    productId: detail.productId,
    productName: detail.productName,
    hasThreeD: rows.some((row) => Number(row.productId) === Number(detail.productId)
      && row.componentId == null && row.kind === gallery.KIND.ThreeD
      && row.approvedBy),
    threeDExempt: exempt(detail.productId, null, gallery.KIND.ThreeD),
    components: components
      .filter((c) => Number(c.productId) === Number(detail.productId))
      .map((component) => ({
        componentId: component.componentId,
        componentName: component.componentName,
        hasDrawing: rows.some(
          (row) => Number(row.componentId) === Number(component.componentId)
            && row.kind === gallery.KIND.Drawing && row.approvedBy),
        drawingExempt: exempt(
          detail.productId, component.componentId, gallery.KIND.Drawing),
        hasManufacturing: rows.some(
          (row) => Number(row.componentId) === Number(component.componentId)
            && row.kind === gallery.KIND.Manufacturing && row.approvedBy),
        manufacturingExempt: exempt(
          detail.productId, component.componentId,
          gallery.KIND.Manufacturing),
      })),
  })));
}

module.exports = {
  listExecutionOrders,
  getExecutionOrder,
  approveExecution,
  requestChange,
  assignExecution,
  getReview,
  addReviewEntry,
  reopenReview,
  getFileContext,
  requestOpinion,
  transferDesign,
  getReviewCenter,
  getSheet,
  searchSheetProducts,
  getSheetSelection,
  getSample,
  deliverSample,
  sendSample,
  decideSample,
  runSampleClock,
  getGallery,
  addGalleryImage,
  approveCatalogImage,
  approveAllCatalog,
  approveGalleryImage,
  setGallerySlotState,
  clearGallerySlotState,
  deleteGalleryImage,
  galleryImageContent,
  // للاختبارات النقية
  cairoToday,
  sampleView,
};
