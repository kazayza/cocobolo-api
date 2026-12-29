// ============================================================
// Module C — استعلامات مراجعة الجوب أوردر وورقته وأمر التنفيذ
// والعينة الواحدة: نفس جداول بلازور بلا أي مخطط جديد، وبأسماء
// الأعمدة الفيزيائية حرفيًا (القاعدة حساسة لحالة الأحرف).
// لا أسعار ولا تكاليف في أي استعلام هنا إطلاقًا.
// ============================================================

const { sql, connectDB } = require('../../core/database');
const logic = require('./job-order.logic');
const gallery = require('./job-order.gallery');
const imagePolicy = require('../../shared/image-policy');

const readyCache = new Map();

async function tableReady(pool, table) {
  const key = `t:${table}`;
  if (readyCache.get(key)) return true;
  const result = await pool.request()
    .input('name', sql.NVarChar(128), `dbo.${table}`)
    .query(`SELECT CASE WHEN OBJECT_ID(@name, N'U') IS NULL THEN 0 ELSE 1 END AS ok`);
  const ok = result.recordset[0]?.ok === 1;
  if (ok) readyCache.set(key, true);
  return ok;
}

async function columnReady(pool, table, column) {
  const key = `c:${table}.${column}`;
  if (readyCache.get(key)) return true;
  const result = await pool.request()
    .input('table', sql.NVarChar(128), `dbo.${table}`)
    .input('column', sql.NVarChar(128), column)
    .query(`SELECT CASE WHEN COL_LENGTH(@table, @column) IS NULL THEN 0 ELSE 1 END AS ok`);
  const ok = result.recordset[0]?.ok === 1;
  if (ok) readyCache.set(key, true);
  return ok;
}

function inParams(request, prefix, ids) {
  const names = ids.map((id, i) => {
    request.input(`${prefix}${i}`, sql.Int, id);
    return `@${prefix}${i}`;
  });
  return names.join(',');
}

function normRole(role) {
  return String(role || '').replace(/\s+/g, '').toLowerCase();
}

// ─── مقعدا المهندسين والمستقبلون (JobOrderReviewService) ─────
async function engineerSeats(pool, partyId) {
  const seats = { designEmployeeId: null, executionEmployeeId: null };
  if (!(partyId > 0) || !(await tableReady(pool, 'JobOrderEngineers'))) return seats;
  const result = await pool.request()
    .input('partyId', sql.Int, partyId)
    .query(`SELECT DesignEmployeeId, ExecutionEmployeeId
            FROM dbo.JobOrderEngineers WHERE PartyId = @partyId`);
  const row = result.recordset[0];
  if (row) {
    seats.designEmployeeId = row.DesignEmployeeId ?? null;
    seats.executionEmployeeId = row.ExecutionEmployeeId ?? null;
  }
  return seats;
}

async function usernameForEmployee(pool, employeeId) {
  if (employeeId == null) return null;
  const result = await pool.request()
    .input('employeeId', sql.Int, employeeId)
    .query(`SELECT TOP 1 Username FROM Users
            WHERE employeeID = @employeeId
              AND (IsActive IS NULL OR IsActive = 1) AND Username IS NOT NULL`);
  return result.recordset[0]?.Username || null;
}

async function usernamesForEmployee(pool, employeeId) {
  if (employeeId == null) return [];
  const result = await pool.request()
    .input('employeeId', sql.Int, employeeId)
    .query(`SELECT Username FROM Users
            WHERE employeeID = @employeeId
              AND (IsActive IS NULL OR IsActive = 1)
              AND Username IS NOT NULL`);
  return [...new Set(result.recordset.map((r) => r.Username).filter(Boolean))];
}

async function myEmployeeId(pool, auth) {
  const fromAuth = Number(auth?.employeeId) || null;
  if (fromAuth != null) return fromAuth;
  if (!(Number(auth?.userId) > 0)) return null;
  const result = await pool.request()
    .input('userId', sql.Int, auth.userId)
    .query(`SELECT employeeID FROM Users WHERE UserID = @userId`);
  const id = result.recordset[0]?.employeeID;
  return id == null ? null : Number(id);
}

async function ensureExecutionSeatTask(pool, partyId, actor = 'System') {
  const manufacturing = require('../manufacturing/manufacturing.queries');
  return manufacturing.ensureExecutionSeatAssignmentTask(pool, {
    partyId, actor,
  });
}

async function employeeBranch(pool, employeeId) {
  const result = await pool.request()
    .input('employeeId', sql.Int, employeeId)
    .query(`SELECT BranchID FROM Employees WHERE EmployeeID = @employeeId`);
  const branch = result.recordset[0]?.BranchID;
  return branch == null ? null : Number(branch);
}

// DealBranchAsync: فرع آخر عرض سعر مقبول للعميل.
async function dealBranch(pool, partyId) {
  const quoteResult = await pool.request()
    .input('partyId', sql.Int, partyId)
    .query(`SELECT TOP 1 EmpId, CreatedBy, WarehouseID FROM Quotations
            WHERE PartyID = @partyId AND Status = 'Accepted'
            ORDER BY QuotationID DESC`);
  const quote = quoteResult.recordset[0];
  if (!quote) return null;
  if (quote.EmpId != null) {
    const branch = await employeeBranch(pool, quote.EmpId);
    if (branch != null) return branch;
  }
  if (quote.CreatedBy) {
    const userResult = await pool.request()
      .input('username', sql.NVarChar(100), quote.CreatedBy)
      .query(`SELECT employeeID, DefaultBranchID FROM Users WHERE Username = @username`);
    const user = userResult.recordset[0];
    if (user?.employeeID != null) {
      const branch = await employeeBranch(pool, user.employeeID);
      if (branch != null) return branch;
    }
    if (user?.DefaultBranchID != null) return Number(user.DefaultBranchID);
  }
  if (quote.WarehouseID != null) {
    const whResult = await pool.request()
      .input('warehouseId', sql.Int, quote.WarehouseID)
      .query(`SELECT BranchID FROM Warehouses WHERE WarehouseID = @warehouseId`);
    const branch = whResult.recordset[0]?.BranchID;
    return branch ? Number(branch) : null;
  }
  return null;
}

// FactoryBranchIdAsync: كود الفرع «3» ثم الرقم 3 ثم اسم فيه «مصنع».
async function factoryBranch(pool) {
  const result = await pool.request().query(`
    SELECT BranchID, BranchCode, BranchNameAr FROM Branches WHERE IsActive = 1`);
  const branches = result.recordset;
  const byCode = branches.find(
    (b) => String(b.BranchCode || '').trim() === '3');
  if (byCode) return Number(byCode.BranchID);
  const byId = branches.find((b) => Number(b.BranchID) === 3);
  if (byId) return 3;
  const byName = branches.find(
    (b) => String(b.BranchNameAr || '').includes('مصنع'));
  return byName ? Number(byName.BranchID) : null;
}

// RoleUsernamesAsync: أصحاب الدور، مقيدين بفرع إن أُعطي
// (فرع الموظف يغلب فرع المستخدم الافتراضي).
async function roleUsernames(pool, role, branchId) {
  const result = await pool.request().query(`
    SELECT u.Username, u.Role, u.employeeID, u.DefaultBranchID,
           e.BranchID AS EmployeeBranchID
    FROM Users u
    LEFT JOIN Employees e ON e.EmployeeID = u.employeeID
    WHERE (u.IsActive IS NULL OR u.IsActive = 1)
      AND u.Username IS NOT NULL AND u.Role IS NOT NULL
      AND u.employeeID IS NOT NULL`);
  const wanted = normRole(role);
  const matched = result.recordset.filter((u) => normRole(u.Role) === wanted);
  const scoped = branchId == null ? matched : matched.filter((u) => {
    const branch = u.EmployeeBranchID != null ? u.EmployeeBranchID : u.DefaultBranchID;
    return branch != null && Number(branch) === Number(branchId);
  });
  return [...new Map(scoped.map((u) => [u.Username.toLowerCase(), u.Username])).values()];
}

// SendRoleAsync: كل أصحاب الدور النشطين بلا قيد فرع أو ربط بموظف.
async function roleUsernamesAll(pool, role) {
  const result = await pool.request().query(`
    SELECT Username, Role FROM Users
    WHERE (IsActive IS NULL OR IsActive = 1)
      AND Username IS NOT NULL AND Role IS NOT NULL`);
  const wanted = normRole(role);
  return result.recordset
    .filter((u) => normRole(u.Role) === wanted)
    .map((u) => u.Username);
}

// مستقبلو المقعد الصريح فقط: كل حسابات الموظف المسند، ولا
// احتياطي دور أو فرع عند فراغ المقعد. فراغ التنفيذ ينشئ مهمة
// إسناد للمدير المسؤول بدل إشعار كل أصحاب الدور.
async function designRecipients(pool, partyId) {
  const seats = await engineerSeats(pool, partyId);
  return seats.designEmployeeId == null
    ? [] : usernamesForEmployee(pool, seats.designEmployeeId);
}

async function executionRecipients(pool, partyId, actor = 'System') {
  if (!(partyId > 0)) return [];
  const seats = await engineerSeats(pool, partyId);
  if (seats.executionEmployeeId == null) {
    await ensureExecutionSeatTask(pool, partyId, actor);
    return [];
  }
  return usernamesForEmployee(pool, seats.executionEmployeeId);
}

async function executionInviteRecipients(pool, partyId, actor = 'System') {
  return executionRecipients(pool, partyId, actor);
}

async function salesRecipients(pool, partyId) {
  const result = await pool.request()
    .input('partyId', sql.Int, partyId)
    .query(`SELECT TOP 1 CreatedBy, EmpId FROM Quotations
            WHERE PartyID = @partyId AND Status = 'Accepted'
            ORDER BY QuotationID DESC`);
  const quote = result.recordset[0];
  if (quote?.CreatedBy) return [quote.CreatedBy];
  if (quote?.EmpId != null) {
    const username = await usernameForEmployee(pool, quote.EmpId);
    return username ? [username] : [];
  }
  return [];
}

async function followUpRecipients(pool, partyId) {
  const [design, sales] = await Promise.all([
    designRecipients(pool, partyId),
    salesRecipients(pool, partyId),
  ]);
  return [...new Map([...design, ...sales]
    .map((name) => [name.toLowerCase(), name])).values()];
}

async function concernedRecipients(pool, partyId) {
  const [admin, factory, production, execution, followUp] = await Promise.all([
    roleUsernamesAll(pool, 'Admin'),
    roleUsernamesAll(pool, 'FactoryManager'),
    roleUsernamesAll(pool, 'ProductionManager'),
    executionRecipients(pool, partyId),
    followUpRecipients(pool, partyId),
  ]);
  return [...new Map([...admin, ...factory, ...production, ...execution, ...followUp]
    .map((name) => [name.toLowerCase(), name])).values()];
}

// أسماء المقعدين وموظف المبيعات لعرضها (NamesForPartiesAsync
// وSalesLabelsAsync بلا إخفاء: الاسم أو «غير مربوط بموظف»).
async function peopleNames(pool, partyId, invoiceCreatedBy, invoiceEmpId) {
  const seats = await engineerSeats(pool, partyId);
  const employeeIds = [seats.designEmployeeId, seats.executionEmployeeId, invoiceEmpId]
    .filter((id) => id != null).map(Number);
  const names = new Map();
  if (employeeIds.length > 0) {
    const request = pool.request();
    const list = inParams(request, 'e', [...new Set(employeeIds)]);
    const result = await request.query(
      `SELECT EmployeeID, FullName FROM Employees WHERE EmployeeID IN (${list})`);
    for (const row of result.recordset) names.set(Number(row.EmployeeID), row.FullName);
  }
  let salesName = invoiceEmpId != null ? (names.get(Number(invoiceEmpId)) || null) : null;
  if (!salesName && invoiceCreatedBy) {
    const userResult = await pool.request()
      .input('username', sql.NVarChar(100), invoiceCreatedBy)
      .query(`SELECT employeeID FROM Users WHERE Username = @username`);
    const employeeId = userResult.recordset[0]?.employeeID;
    if (employeeId != null) {
      const nameResult = await pool.request()
        .input('employeeId', sql.Int, employeeId)
        .query(`SELECT FullName FROM Employees WHERE EmployeeID = @employeeId`);
      salesName = nameResult.recordset[0]?.FullName || 'غير مربوط بموظف';
    } else {
      salesName = 'غير مربوط بموظف';
    }
  }
  return {
    designName: seats.designEmployeeId != null
      ? (names.get(Number(seats.designEmployeeId)) || null) : null,
    executionName: seats.executionEmployeeId != null
      ? (names.get(Number(seats.executionEmployeeId)) || null) : null,
    salesName,
    seats,
  };
}


// أسماء الناس لقائمة كاملة دفعة واحدة (قائمة أوامر التنفيذ):
// نفس نتيجة peopleNames لكل صف، لكن بلا استعلام لكل عميل —
// الاستعلام المتسلسل لكل فاتورة كان يطيل القائمة حتى تسقط
// بمهلة الشاشة فتظهر خطأً وبلا بيانات.
async function peopleNamesBatch(pool, heads) {
  const result = new Map();
  const rows = heads || [];
  if (rows.length === 0) return result;
  const partyIds = [...new Set(rows.map((h) => Number(h.partyId)).filter((id) => id > 0))];
  const seatsByParty = new Map();
  if (partyIds.length > 0 && (await tableReady(pool, 'JobOrderEngineers'))) {
    for (let i = 0; i < partyIds.length; i += 500) {
      const request = pool.request();
      const list = inParams(request, 'p', partyIds.slice(i, i + 500));
      const seats = await request.query(
        `SELECT PartyId, DesignEmployeeId, ExecutionEmployeeId
         FROM dbo.JobOrderEngineers WHERE PartyId IN (${list})`);
      for (const row of seats.recordset) {
        seatsByParty.set(Number(row.PartyId), {
          designEmployeeId: row.DesignEmployeeId ?? null,
          executionEmployeeId: row.ExecutionEmployeeId ?? null,
        });
      }
    }
  }
  const employeeIds = new Set();
  for (const seats of seatsByParty.values()) {
    if (seats.designEmployeeId != null) employeeIds.add(Number(seats.designEmployeeId));
    if (seats.executionEmployeeId != null) employeeIds.add(Number(seats.executionEmployeeId));
  }
  for (const h of rows) if (h.empId != null) employeeIds.add(Number(h.empId));
  const usernames = [...new Set(rows.map((h) => h.createdBy).filter(Boolean))];
  const userEmployee = new Map();
  if (usernames.length > 0) {
    for (let i = 0; i < usernames.length; i += 200) {
      const request = pool.request();
      const names = usernames.slice(i, i + 200).map((name, j) => {
        request.input(`u${j}`, sql.NVarChar(100), name);
        return `@u${j}`;
      });
      const users = await request.query(
        `SELECT Username, employeeID FROM Users WHERE Username IN (${names.join(',')})`);
      for (const row of users.recordset) {
        userEmployee.set(String(row.Username).toLowerCase(), row.employeeID ?? null);
        if (row.employeeID != null) employeeIds.add(Number(row.employeeID));
      }
    }
  }
  const names = new Map();
  const ids = [...employeeIds].filter((id) => id > 0);
  for (let i = 0; i < ids.length; i += 500) {
    const request = pool.request();
    const list = inParams(request, 'e', ids.slice(i, i + 500));
    const employees = await request.query(
      `SELECT EmployeeID, FullName FROM Employees WHERE EmployeeID IN (${list})`);
    for (const row of employees.recordset) names.set(Number(row.EmployeeID), row.FullName);
  }
  for (const h of rows) {
    const seats = seatsByParty.get(Number(h.partyId))
      || { designEmployeeId: null, executionEmployeeId: null };
    let salesName = h.empId != null ? (names.get(Number(h.empId)) || null) : null;
    if (!salesName && h.createdBy) {
      const employeeId = userEmployee.get(String(h.createdBy).toLowerCase());
      salesName = employeeId != null
        ? (names.get(Number(employeeId)) || 'غير مربوط بموظف')
        : 'غير مربوط بموظف';
    }
    result.set(`${h.partyId}|${h.createdBy || ''}|${h.empId ?? ''}`, {
      designName: seats.designEmployeeId != null
        ? (names.get(Number(seats.designEmployeeId)) || null) : null,
      executionName: seats.executionEmployeeId != null
        ? (names.get(Number(seats.executionEmployeeId)) || null) : null,
      salesName,
      seats,
    });
  }
  return result;
}

// هل المستخدم صاحب مقعد مهندس على أي عميل؟ (UserCanOpenJobAsync)
async function isEngineerAccount(pool, auth) {
  const employeeId = await myEmployeeId(pool, auth);
  if (employeeId == null) return false;
  if (!(await tableReady(pool, 'JobOrderEngineers'))) return false;
  const result = await pool.request()
    .input('employeeId', sql.Int, employeeId)
    .query(`SELECT TOP 1 1 AS ok FROM dbo.JobOrderEngineers
            WHERE DesignEmployeeId = @employeeId
               OR ExecutionEmployeeId = @employeeId`);
  return result.recordset.length > 0;
}

// ─── الفاتورة وعلامات التسليم ────────────────────────────────
async function getInvoice(pool, invoiceId) {
  const result = await pool.request()
    .input('invoiceId', sql.Int, invoiceId)
    .query(`
      SELECT t.TransactionID AS invoiceId, t.PartyID AS partyId,
             t.ReferenceNumber AS referenceNumber,
             t.TransactionDate AS transactionDate, t.DueDate AS dueDate,
             t.EmpId AS empId, t.CreatedBy AS createdBy,
             p.PartyName AS partyName, p.Phone AS partyPhone,
             p.City AS city, p.Area AS area, p.Address AS address
      FROM Transactions t
      INNER JOIN Parties p ON p.PartyID = t.PartyID
      WHERE t.TransactionID = @invoiceId
        AND t.TransactionType = 'Sale'
        AND (t.InvoiceStatus IS NULL OR t.InvoiceStatus <> 'Cancelled')`);
  return result.recordset[0] || null;
}

// علامات التسليم لمجموعة فواتير (LoadDeliveryMarksAsync).
async function deliveryMarks(pool, invoiceIds) {
  const marks = new Map();
  const ids = [...new Set((invoiceIds || []).map(Number).filter((id) => id > 0))];
  if (ids.length === 0) return marks;
  const invoiced = new Map();
  const accepted = new Map();
  const settled = new Map();
  const events = new Map();
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    const req1 = pool.request();
    const list1 = inParams(req1, 'a', chunk);
    const invoicedResult = await req1.query(`
      SELECT TransactionID AS invoiceId, SUM(Quantity) AS qty
      FROM TransactionDetails WHERE TransactionID IN (${list1})
      GROUP BY TransactionID`);
    for (const row of invoicedResult.recordset) {
      invoiced.set(Number(row.invoiceId), Number(row.qty || 0));
    }
    if (await tableReady(pool, 'InvoiceDeliveries')) {
      const req2 = pool.request();
      const list2 = inParams(req2, 'b', chunk);
      const acceptedResult = await req2.query(`
        SELECT ev.TransactionId AS invoiceId, SUM(item.AcceptedQty) AS qty
        FROM InvoiceDeliveryItems item
        INNER JOIN InvoiceDeliveries ev ON ev.DeliveryId = item.DeliveryId
        WHERE ev.TransactionId IN (${list2}) AND ISNULL(ev.IsVoided, 0) = 0
        GROUP BY ev.TransactionId`);
      for (const row of acceptedResult.recordset) {
        accepted.set(Number(row.invoiceId), Number(row.qty || 0));
      }
      const req3 = pool.request();
      const list3 = inParams(req3, 'c', chunk);
      const eventsResult = await req3.query(`
        SELECT TransactionId AS invoiceId, DeliveryDate AS deliveryDate,
               CompletedInvoice AS completedInvoice
        FROM InvoiceDeliveries
        WHERE TransactionId IN (${list3}) AND ISNULL(IsVoided, 0) = 0`);
      for (const row of eventsResult.recordset) {
        const key = Number(row.invoiceId);
        const list = events.get(key) || [];
        list.push({
          deliveryDate: logic.isoDate(row.deliveryDate),
          completedInvoice: row.completedInvoice === true || row.completedInvoice === 1,
        });
        events.set(key, list);
      }
    }
    if (await tableReady(pool, 'DeliveryMaintenanceItems')) {
      const req4 = pool.request();
      const list4 = inParams(req4, 'd', chunk);
      const settledResult = await req4.query(`
        SELECT TransactionId AS invoiceId, SUM(Quantity) AS qty
        FROM DeliveryMaintenanceItems
        WHERE TransactionId IN (${list4})
          AND ISNULL(IsVoided, 0) = 0 AND Status = 'ClosedByCredit'
        GROUP BY TransactionId`);
      for (const row of settledResult.recordset) {
        settled.set(Number(row.invoiceId), Number(row.qty || 0));
      }
    }
  }
  const known = new Set([...invoiced.keys(), ...events.keys()]);
  for (const id of known) {
    const mark = logic.deliveryMark({
      invoicedQty: invoiced.get(id) || 0,
      acceptedQty: accepted.get(id) || 0,
      settledQty: settled.get(id) || 0,
      events: events.get(id) || [],
    });
    if (!mark.finished && !mark.started) continue;
    marks.set(id, mark);
  }
  return marks;
}

// كميات مسلّمة لكل بند (LoadDeliveredQtyAsync) — null عند تعذر
// قراءة السجل حتى لا تُزاح الدفعات بلا علم.
async function deliveredQtyByDetail(pool, invoiceId) {
  try {
    if (!(await tableReady(pool, 'InvoiceDeliveries'))) return null;
    const result = await pool.request()
      .input('invoiceId', sql.Int, invoiceId)
      .query(`
        SELECT item.TransactionDetailId AS detailId,
               SUM(item.AcceptedQty) AS qty
        FROM InvoiceDeliveryItems item
        INNER JOIN InvoiceDeliveries ev ON ev.DeliveryId = item.DeliveryId
        WHERE ev.TransactionId = @invoiceId AND ISNULL(ev.IsVoided, 0) = 0
        GROUP BY item.TransactionDetailId`);
    const map = {};
    for (const row of result.recordset) map[row.detailId] = Number(row.qty || 0);
    return map;
  } catch (_) {
    return null;
  }
}

// ─── بنود الفاتورة ومواصفاتها ────────────────────────────────
async function invoiceDetails(pool, invoiceId) {
  const result = await pool.request()
    .input('invoiceId', sql.Int, invoiceId)
    .query(`
      SELECT d.DetailID AS detailId, d.ProductID AS productId,
             d.Quantity AS quantity,
             d.SelectedAlternativeID AS alternativeId,
             d.DeliveryDate AS deliveryDate,
             d.DeliveryDateIsCustom AS deliveryDateIsCustom,
             pr.ProductName AS productName, pr.Period AS productPeriod,
             pr.ProductDescription AS productDescription,
             pr.ManufacturingDescription AS manufacturingDescription,
             pr.QTY AS productQty, pr.CreatedAt AS productCreatedAt,
             a.AlternativeName AS alternativeName, a.Period AS alternativePeriod
      FROM TransactionDetails d
      INNER JOIN Products pr ON pr.ProductID = d.ProductID
      LEFT JOIN ProductFactoryAlternatives a
        ON a.AlternativeID = d.SelectedAlternativeID
      WHERE d.TransactionID = @invoiceId
      ORDER BY d.DetailID`);
  return result.recordset;
}


// ─── بحث منتجات الورقة واختيارها (بند بيومى 3) ───────────────
// البحث بالعميل أو الهاتف أو اسم المنتج أو كوده (رقم المنتج
// نفسه) أو رقم الفاتورة، والفلترة كلها في WHERE قبل TOP حتى
// لا يبتلع حد النتائج مطابقات أقدم. كل صف منتج بسياقه: بند
// فاتورة بيع غير ملغاة بعميله وهاتفه ورقم فاتورته، أو منتج
// كتالوج لم يدخل فاتورة بيع بعد بسياق فارغ صريح. نطاق موظف
// المبيعات المحصور (ownSales) يُفرض هنا في WHERE نفسه: بنود
// فواتيره هو فقط (EmpId أو CreatedBy كما في ورقة الفاتورة)،
// وبلا منتجات كتالوج بلا عميل — فلا يرى منتجات عملاء غيره
// حتى بالبحث بالاسم أو الهاتف أو الكود أو رقم الفاتورة.
async function searchSheetProducts(pool, search, limit, scope = {}) {
  const q = String(search || '').trim().slice(0, 100);
  const escaped = q.replace(/[%_[]/g, (c) => `[${c}]`);
  const digits = q.replace(/\D/g, '');
  const codeId = logic.sheetSearchCode(q);
  const request = pool.request()
    .input('q', sql.NVarChar(100), q)
    .input('pattern', sql.NVarChar(104), `%${escaped}%`)
    .input('digits', sql.NVarChar(32), digits)
    .input('digitsPattern', sql.NVarChar(36), `%${digits}%`)
    .input('codeId', sql.Int, codeId)
    .input('limit', sql.Int, limit)
    .input('ownSalesOnly', sql.Bit, scope.ownSalesOnly ? 1 : 0)
    .input('scopeEmployeeId', sql.Int,
      scope.employeeId != null ? Number(scope.employeeId) : null)
    .input('scopeUsername', sql.NVarChar(200),
      String(scope.username || ''));
  const result = await request.query(`
    SELECT TOP (@limit) productId, productName, productPeriod,
           detailId, quantity, invoiceId, referenceNumber,
           invoiceDate, dueDate, partyId, partyName, partyPhone
    FROM (
      SELECT pr.ProductID AS productId, pr.ProductName AS productName,
             pr.Period AS productPeriod, d.DetailID AS detailId,
             d.Quantity AS quantity, t.TransactionID AS invoiceId,
             t.ReferenceNumber AS referenceNumber,
             t.TransactionDate AS invoiceDate, t.DueDate AS dueDate,
             p.PartyID AS partyId, p.PartyName AS partyName,
             p.Phone AS partyPhone,
             CASE WHEN @codeId IS NOT NULL AND pr.ProductID = @codeId THEN 0
                  WHEN @codeId IS NOT NULL AND t.TransactionID = @codeId THEN 1
                  ELSE 2 END AS rankNo,
             t.TransactionDate AS sortDate
      FROM TransactionDetails d
      INNER JOIN Products pr ON pr.ProductID = d.ProductID
      INNER JOIN Transactions t ON t.TransactionID = d.TransactionID
      INNER JOIN Parties p ON p.PartyID = t.PartyID
      WHERE t.TransactionType = 'Sale'
        AND (t.InvoiceStatus IS NULL OR t.InvoiceStatus <> 'Cancelled')
        AND (@ownSalesOnly = 0
          OR (@scopeEmployeeId IS NOT NULL AND t.EmpId = @scopeEmployeeId)
          OR (@scopeUsername <> ''
            AND LOWER(t.CreatedBy) = LOWER(@scopeUsername)))
        AND (@q = ''
          OR pr.ProductName LIKE @pattern
          OR p.PartyName LIKE @pattern
          OR p.Phone LIKE @pattern
          OR (@digits <> ''
            AND REPLACE(REPLACE(p.Phone, ' ', ''), '-', '') LIKE @digitsPattern)
          OR t.ReferenceNumber LIKE @pattern
          OR (@codeId IS NOT NULL
            AND (pr.ProductID = @codeId OR t.TransactionID = @codeId)))
      UNION ALL
      SELECT pr.ProductID, pr.ProductName, pr.Period, NULL, NULL,
             NULL, NULL, NULL, NULL, NULL, NULL, NULL,
             CASE WHEN @codeId IS NOT NULL AND pr.ProductID = @codeId
                  THEN 0 ELSE 2 END,
             NULL
      FROM Products pr
      WHERE @ownSalesOnly = 0
        AND NOT EXISTS (
              SELECT 1 FROM TransactionDetails d2
              INNER JOIN Transactions t2
                ON t2.TransactionID = d2.TransactionID
              WHERE d2.ProductID = pr.ProductID
                AND t2.TransactionType = 'Sale'
                AND (t2.InvoiceStatus IS NULL
                  OR t2.InvoiceStatus <> 'Cancelled'))
        AND (@q = ''
          OR pr.ProductName LIKE @pattern
          OR (@codeId IS NOT NULL AND pr.ProductID = @codeId))
    ) rows
    ORDER BY rankNo, sortDate DESC, detailId DESC, productId DESC`);
  return result.recordset;
}

// بنود ورقة المنتجات المختارة بترتيب الاختيار نفسه: بند
// الفاتورة بسياقه الكامل، ومنتج الكتالوج بكمية 1 وسياق فارغ.
// الاختيار غير الموجود (أو بند لا يطابق منتجه) يرجع null في
// مكانه ليرفضه المتحكم صراحة بدل إسقاطه بصمت.
async function sheetSelectionLines(pool, selections) {
  const byKey = new Map();
  const detailIds = selections.filter((s) => s.detailId != null)
    .map((s) => s.detailId);
  const catalogIds = selections.filter((s) => s.detailId == null)
    .map((s) => s.productId);
  if (detailIds.length > 0) {
    const request = pool.request();
    const list = inParams(request, 'sd', detailIds);
    const result = await request.query(`
      SELECT d.DetailID AS detailId, d.ProductID AS productId,
             d.Quantity AS quantity,
             d.SelectedAlternativeID AS alternativeId,
             d.DeliveryDate AS deliveryDate,
             d.DeliveryDateIsCustom AS deliveryDateIsCustom,
             pr.ProductName AS productName, pr.Period AS productPeriod,
             pr.ProductDescription AS productDescription,
             pr.ManufacturingDescription AS manufacturingDescription,
             t.TransactionID AS invoiceId, t.PartyID AS partyId,
             t.ReferenceNumber AS referenceNumber,
             t.TransactionDate AS invoiceDate, t.DueDate AS dueDate,
             t.EmpId AS empId, t.CreatedBy AS createdBy,
             p.PartyName AS partyName, p.Phone AS partyPhone,
             p.City AS city, p.Area AS area, p.Address AS address
      FROM TransactionDetails d
      INNER JOIN Products pr ON pr.ProductID = d.ProductID
      INNER JOIN Transactions t ON t.TransactionID = d.TransactionID
      INNER JOIN Parties p ON p.PartyID = t.PartyID
      WHERE d.DetailID IN (${list})
        AND t.TransactionType = 'Sale'
        AND (t.InvoiceStatus IS NULL OR t.InvoiceStatus <> 'Cancelled')`);
    for (const row of result.recordset) {
      byKey.set(`d:${Number(row.detailId)}`, row);
    }
  }
  if (catalogIds.length > 0) {
    const request = pool.request();
    const list = inParams(request, 'sp', catalogIds);
    const result = await request.query(`
      SELECT pr.ProductID AS productId, pr.ProductName AS productName,
             pr.Period AS productPeriod,
             pr.ProductDescription AS productDescription,
             pr.ManufacturingDescription AS manufacturingDescription
      FROM Products pr
      WHERE pr.ProductID IN (${list})`);
    for (const row of result.recordset) {
      byKey.set(`p:${Number(row.productId)}`, {
        ...row,
        detailId: null,
        quantity: 1,
        alternativeId: null,
        deliveryDate: null,
        deliveryDateIsCustom: null,
        invoiceId: null,
        partyId: null,
        referenceNumber: null,
        invoiceDate: null,
        dueDate: null,
        empId: null,
        createdBy: null,
        partyName: null,
        partyPhone: null,
        city: null,
        area: null,
        address: null,
      });
    }
  }
  return selections.map((selection) => {
    const key = selection.detailId != null
      ? `d:${selection.detailId}` : `p:${selection.productId}`;
    const line = byKey.get(key) || null;
    if (!line || Number(line.productId) !== selection.productId) return null;
    return line;
  });
}

async function componentsOfProducts(pool, productIds) {
  const ids = [...new Set((productIds || []).map(Number).filter((id) => id > 0))];
  if (ids.length === 0) return [];
  const hasLink = await columnReady(pool, 'ProductComponents', 'LinkedProductId');
  const hasNote = await columnReady(pool, 'ProductComponents', 'SpecNote');
  const request = pool.request();
  const list = inParams(request, 'p', ids);
  const result = await request.query(`
    SELECT ComponentID AS componentId, ProductID AS productId,
           ComponentName AS componentName, Quantity AS quantity
           ${hasLink ? ', LinkedProductId AS linkedProductId' : ''}
           ${hasNote ? ', SpecNote AS specNote' : ''}
    FROM ProductComponents
    WHERE ProductID IN (${list})
    ORDER BY ComponentID`);
  return result.recordset.map((row) => ({
    ...row,
    linkedProductId: row.linkedProductId ?? null,
    specNote: row.specNote ?? null,
  }));
}

async function standardQuestions(pool) {
  if (!(await tableReady(pool, 'SpecQuestions'))) return [];
  const result = await pool.request().query(`
    SELECT q.QuestionId AS questionId, q.QuestionNameAr AS questionNameAr,
           q.DataType AS dataType, q.ListId AS listId,
           q.UnitName AS unitName, l.ListNameAr AS listNameAr
    FROM SpecQuestions q
    LEFT JOIN SpecLists l ON l.ListId = q.ListId
    WHERE q.ProductGroupId = 0 AND q.IsActive = 1
    ORDER BY q.SortOrder, q.QuestionId`);
  const questions = result.recordset;
  const listIds = [...new Set(questions.map((q) => q.listId).filter((v) => v != null))];
  let options = [];
  if (listIds.length > 0 && (await tableReady(pool, 'SpecOptions'))) {
    const request = pool.request();
    const list = inParams(request, 'l', listIds.map(Number));
    const optionsResult = await request.query(`
      SELECT OptionId AS optionId, ListId AS listId,
             OptionNameAr AS optionNameAr
      FROM SpecOptions
      WHERE IsActive = 1 AND ListId IN (${list})
      ORDER BY SortOrder, OptionNameAr`);
    options = optionsResult.recordset;
  }
  return questions.map((q) => ({
    ...q,
    options: options.filter((o) => Number(o.listId) === Number(q.listId)),
  }));
}

// إجابات مجموعة مالكين من نوع واحد: Map<ownerId, answers[]>
async function specAnswers(pool, ownerType, ownerIds) {
  const map = new Map();
  const ids = [...new Set((ownerIds || []).map(Number).filter((id) => id > 0))];
  if (ids.length === 0 || !(await tableReady(pool, 'SpecAnswers'))) return map;
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    const request = pool.request();
    request.input('ownerType', sql.NVarChar(20), ownerType);
    const list = inParams(request, 'o', chunk);
    const result = await request.query(`
      SELECT OwnerId AS ownerId, QuestionId AS questionId,
             OptionId AS optionId, NumberValue AS numberValue,
             TextValue AS textValue
      FROM SpecAnswers
      WHERE OwnerType = @ownerType AND OwnerId IN (${list})`);
    for (const row of result.recordset) {
      const key = Number(row.ownerId);
      const answers = map.get(key) || [];
      answers.push({
        questionId: row.questionId,
        optionId: row.optionId ?? null,
        numberValue: row.numberValue == null ? null : Number(row.numberValue),
        textValue: row.textValue ?? null,
      });
      map.set(key, answers);
    }
  }
  return map;
}

async function specVariableImages(pool, ownerType, ownerIds) {
  const map = new Map();
  const ids = [...new Set((ownerIds || []).map(Number).filter((id) => id > 0))];
  if (ids.length === 0 || !(await tableReady(pool, 'SpecVariableImages'))) return map;
  const request = pool.request();
  request.input('ownerType', sql.NVarChar(20), ownerType);
  const list = inParams(request, 'v', ids);
  const result = await request.query(`
    SELECT OwnerId AS ownerId, QuestionId AS questionId, ImagePath AS path
    FROM SpecVariableImages
    WHERE OwnerType = @ownerType AND OwnerId IN (${list})
    ORDER BY ImageId`);
  for (const row of result.recordset) {
    const key = Number(row.ownerId);
    const images = map.get(key) || [];
    images.push({ questionId: row.questionId, path: row.path || '' });
    map.set(key, images);
  }
  return map;
}

async function componentImages(pool, componentIds) {
  const map = new Map();
  const ids = [...new Set((componentIds || []).map(Number).filter((id) => id > 0))];
  if (ids.length === 0 || !(await tableReady(pool, 'ComponentImages'))) return map;
  const request = pool.request();
  const list = inParams(request, 'i', ids);
  const result = await request.query(`
    SELECT ComponentId AS componentId, ImagePath AS path,
           ImageKind AS kind
    FROM ComponentImages
    WHERE ComponentId IN (${list})
    ORDER BY ComponentImageId`);
  for (const row of result.recordset) {
    if (!row.path) continue;
    const key = Number(row.componentId);
    const images = map.get(key) || [];
    images.push({ path: row.path, kind: row.kind || 'Final' });
    map.set(key, images);
  }
  return map;
}

// صورة المنتج الرئيسة (معرف صف الصورة) — كرابط الويب نفسه.
async function heroImages(pool, productIds) {
  const map = new Map();
  const ids = [...new Set((productIds || []).map(Number).filter((id) => id > 0))];
  if (ids.length === 0) return map;
  const hasPrimary = await columnReady(pool, 'ProductImages', 'IsPrimary');
  const request = pool.request();
  const list = inParams(request, 'h', ids);
  const result = await request.query(`
    SELECT ProductID AS productId, ProductImagesID AS imageId
           ${hasPrimary ? ', IsPrimary AS isPrimary' : ''}
    FROM ProductImages
    WHERE ProductID IN (${list})
    ORDER BY ${hasPrimary ? 'IsPrimary DESC, ' : ''}ProductImagesID`);
  for (const row of result.recordset) {
    const key = Number(row.productId);
    if (!map.has(key)) map.set(key, row.imageId);
  }
  return map;
}

async function alternativeImage(pool, alternativeId) {
  if (!(alternativeId > 0)) return null;
  const hasPrimary = await columnReady(pool, 'ProductFactoryAlternativeImages', 'IsPrimary');
  const result = await pool.request()
    .input('alternativeId', sql.Int, alternativeId)
    .query(`
      SELECT TOP 1 ImagePath AS path FROM ProductFactoryAlternativeImages
      WHERE AlternativeID = @alternativeId AND ImagePath <> ''
      ORDER BY ${hasPrimary ? 'IsPrimary DESC, ' : ''}AlternativeImageID`);
  return result.recordset[0]?.path || null;
}

// ─── أمر التنفيذ ─────────────────────────────────────────────
async function executionOrderOfInvoice(pool, invoiceId) {
  if (!(await tableReady(pool, 'ExecutionOrders'))) return null;
  const result = await pool.request()
    .input('invoiceId', sql.Int, invoiceId)
    .query(`
      SELECT ExecutionOrderId AS executionOrderId,
             TransactionId AS invoiceId, Status AS status,
             CreatedBy AS createdBy, CreatedAt AS createdAt,
             PeriodDays AS periodDays, DueDate AS dueDate,
             ChangeNote AS changeNote,
             ChangeRequestedBy AS changeRequestedBy,
             ChangeRequestedAt AS changeRequestedAt
      FROM ExecutionOrders
      WHERE TransactionId = @invoiceId
      ORDER BY ExecutionOrderId DESC`);
  return result.recordset[0] || null;
}

async function executionOrderById(pool, orderId) {
  if (!(await tableReady(pool, 'ExecutionOrders'))) return null;
  const result = await pool.request()
    .input('orderId', sql.Int, orderId)
    .query(`
      SELECT o.ExecutionOrderId AS executionOrderId,
             o.TransactionId AS invoiceId, o.Status AS status,
             o.CreatedBy AS createdBy, o.CreatedAt AS createdAt,
             o.PeriodDays AS periodDays, o.DueDate AS dueDate,
             t.PartyID AS partyId, t.ReferenceNumber AS referenceNumber,
             p.PartyName AS partyName
      FROM ExecutionOrders o
      INNER JOIN Transactions t ON t.TransactionID = o.TransactionId
      INNER JOIN Parties p ON p.PartyID = t.PartyID
      WHERE o.ExecutionOrderId = @orderId`);
  return result.recordset[0] || null;
}

async function executionLines(pool, orderId) {
  const result = await pool.request()
    .input('orderId', sql.Int, orderId)
    .query(`
      SELECT LineId AS lineId, ProductID AS productId,
             ProductName AS productName, AlternativeId AS alternativeId,
             AlternativeName AS alternativeName, Quantity AS quantity,
             PeriodDays AS periodDays, SpecSnapshot AS specSnapshot,
             ComponentSnapshot AS componentSnapshot
      FROM ExecutionOrderLines
      WHERE ExecutionOrderId = @orderId
      ORDER BY LineId`);
  return result.recordset;
}

// ─── العينة الواحدة ──────────────────────────────────────────
async function sampleSnapshot(pool, orderId) {
  const empty = {
    ready: false, found: false, required: false, note: null,
    imagePath: null, dueAt: null, deliveredAt: null,
    responsibleEmployeeId: null, responsibleName: null,
  };
  if (!(orderId > 0)) return empty;
  if (!(await columnReady(pool, 'ExecutionOrders', 'SampleRequired'))) return empty;
  const hasImage = await columnReady(pool, 'ExecutionOrders', 'SampleImagePath');
  const result = await pool.request()
    .input('orderId', sql.Int, orderId)
    .query(`
      SELECT SampleRequired, SampleNote, SampleDueAt, SampleDeliveredAt,
             SampleResponsibleEmployeeId
             ${hasImage ? ', SampleImagePath' : ''}
      FROM ExecutionOrders WHERE ExecutionOrderId = @orderId`);
  const row = result.recordset[0];
  if (!row) return { ...empty, ready: true };
  let responsibleName = null;
  if (row.SampleResponsibleEmployeeId != null) {
    const nameResult = await pool.request()
      .input('employeeId', sql.Int, row.SampleResponsibleEmployeeId)
      .query(`SELECT FullName FROM Employees WHERE EmployeeID = @employeeId`);
    responsibleName = nameResult.recordset[0]?.FullName || null;
  }
  return {
    ready: true,
    found: true,
    required: row.SampleRequired === true || row.SampleRequired === 1,
    note: row.SampleNote || null,
    imagePath: hasImage ? (row.SampleImagePath || null) : null,
    dueAt: logic.isoDateTime(row.SampleDueAt),
    deliveredAt: logic.isoDateTime(row.SampleDeliveredAt),
    responsibleEmployeeId: row.SampleResponsibleEmployeeId ?? null,
    responsibleName,
  };
}

async function sampleBatch(pool, orderId) {
  if (!(orderId > 0) || !(await tableReady(pool, 'ProductionPlanSampleBatches'))) {
    return null;
  }
  const hasPaths = await columnReady(pool, 'ProductionPlanSampleBatches', 'VeneerImagePath');
  const result = await pool.request()
    .input('orderId', sql.Int, orderId)
    .query(`
      SELECT TOP 1 BatchId AS batchId, SentAt AS sentAt, DueAt AS dueAt,
             Status AS status, SentBy AS sentBy, DecidedAt AS decidedAt,
             DecidedBy AS decidedBy, Note AS note
             ${hasPaths ? ', VeneerImagePath AS veneerImagePath, PaintImagePath AS paintImagePath' : ''}
      FROM ProductionPlanSampleBatches
      WHERE ExecutionOrderId = @orderId
      ORDER BY SentAt DESC, BatchId DESC`);
  const row = result.recordset[0];
  if (!row) return null;
  return {
    batchId: row.batchId,
    sentAt: logic.isoDateTime(row.sentAt),
    dueAt: logic.isoDateTime(row.dueAt),
    status: row.status,
    sentBy: row.sentBy,
    decidedAt: logic.isoDateTime(row.decidedAt),
    decidedBy: row.decidedBy || null,
    note: row.note || null,
    veneerImagePath: row.veneerImagePath || null,
    paintImagePath: row.paintImagePath || null,
  };
}

// صفوف ساعة العينة المستحقة (ReadDueAsync).
async function sampleDueRows(pool) {
  if (!(await columnReady(pool, 'ExecutionOrders', 'SampleDueAt'))) return [];
  const result = await pool.request().query(`
    SELECT o.ExecutionOrderId AS orderId, o.TransactionId AS invoiceId,
           o.SampleNote AS note, o.SampleDueAt AS dueAt,
           o.SampleDeliveredAt AS deliveredAt,
           o.SampleResponsibleEmployeeId AS responsibleEmployeeId,
           o.SampleReminderAt AS reminderAt,
           o.SampleOwnerPenaltyAt AS ownerPenaltyAt,
           o.SampleManagerPenaltyAt AS managerPenaltyAt,
           p.PartyName AS customer, t.ReferenceNumber AS referenceNumber
    FROM ExecutionOrders o
    INNER JOIN Transactions t ON t.TransactionID = o.TransactionId
    INNER JOIN Parties p ON p.PartyID = t.PartyID
    WHERE o.SampleRequired = 1 AND o.SampleDeliveredAt IS NULL
      AND o.SampleDueAt IS NOT NULL`);
  return result.recordset.map((row) => ({
    orderId: row.orderId,
    invoiceId: row.invoiceId,
    noteText: row.note || 'بدون وصف',
    dueAt: row.dueAt,
    deliveredAt: row.deliveredAt,
    responsibleEmployeeId: row.responsibleEmployeeId ?? null,
    reminderAt: row.reminderAt,
    ownerPenaltyAt: row.ownerPenaltyAt,
    managerPenaltyAt: row.managerPenaltyAt,
    customer: row.customer || 'العميل',
    label: row.referenceNumber || String(row.invoiceId),
  }));
}

// ─── معرض صور Job Order (بند بيومى 5) ────────────────────────
// مصدر الصور الواحد جداول الويب dbo.JobOrderImages و
// dbo.JobOrderImageEvents بمخطط بيومى الحرفي. الكود يقرأ
// ويكتب هذين الجدولين فقط؛ جدولا الموبايل القدامى
// (JobOrderGalleryImages/JobOrderGallerySlotStates) قراءة
// احتياطية للترحيل فقط، لا مصدر عرض أو عدّ، ولا يُحذفان.
// لا إنشاء جداول وقت الطلب أبدًا: غياب جدولي الويب يعني
// «غير مفعّل بعد» برسالة عامة بلا اسم جدول أو سكربت،
// والتفعيل قرار مخطط صريح خارج وقت الطلب. الترحيل آمن وقابل
// لإعادة التشغيل (خطة نقية في job-order.gallery) ويعمل مرة
// عند أول طلب معرض/عدّ بعد التحقق من وجود جدولي الويب، ثم
// يعاد فحصه كل خمس دقائق لالتقاط أي صف قديم كُتب أثناء
// النشر؛ قفل تطبيقي يمنع ترحيلين متزامنين.
function galleryUnavailableError() {
  const err = new Error(
    'معرض صور الجوب أوردر غير مفعّل بعد. تواصل مع الإدارة لتفعيله.');
  err.statusCode = 409;
  return err;
}

async function webGalleryReady(pool) {
  return (await tableReady(pool, 'JobOrderImages'))
    && (await tableReady(pool, 'JobOrderImageEvents'));
}

async function requireWebGallery(pool) {
  if (!(await webGalleryReady(pool))) throw galleryUnavailableError();
}

// شكل صف ويب واحد للمتحكم: النوع مطبّع للقراءة (Main تصبح
// Model3D وReference تصبح Gallery)، والمقاسات مفصولة من
// Note، ومعرفا الكتالوج مشتقان من Source/SourceRefId.
function webImageRow(row) {
  const parsed = gallery.parseNote(row.note);
  const sourcePath = row.sourcePath
    && !/^\[mobile-(gallery|slot):/.test(String(row.sourcePath).trim())
    ? row.sourcePath : null;
  return {
    jobOrderImageId: row.jobOrderImageId,
    galleryImageId: row.jobOrderImageId,
    partyId: row.partyId,
    invoiceId: row.invoiceId,
    detailId: row.detailId,
    productId: row.productId,
    componentId: row.componentId ?? null,
    kind: gallery.normalizeKind(row.kind, { read: true }) || row.kind,
    rawKind: row.kind,
    status: row.status,
    versionNo: row.versionNo,
    source: row.source,
    sourceRefId: row.sourceRefId ?? null,
    sourcePath,
    fileName: row.fileName || null,
    mimeType: row.mimeType || null,
    contentType: row.mimeType || null,
    hasContent: row.hasContent === 1 || row.hasContent === true,
    catalogImageId: row.source === gallery.SOURCE.CatalogProduct
      ? (row.sourceRefId ?? null) : null,
    componentImageId: row.source === gallery.SOURCE.CatalogComponent
      ? (row.sourceRefId ?? null) : null,
    note: parsed.note,
    dimensions: parsed.dimensions,
    createdBy: row.uploadedBy || null,
    createdAt: row.uploadedAt || null,
    approvedBy: row.approvedBy || null,
    approvedAt: row.approvedAt || null,
    supersededAt: row.supersededAt || null,
  };
}

const WEB_IMAGE_COLUMNS = `
  JobOrderImageId AS jobOrderImageId, PartyId AS partyId,
  TransactionId AS invoiceId, DetailId AS detailId,
  ProductId AS productId, ComponentId AS componentId,
  ImageKind AS kind, Status AS status, VersionNo AS versionNo,
  Source AS source, SourceRefId AS sourceRefId,
  SourcePath AS sourcePath, FileName AS fileName,
  MimeType AS mimeType,
  CASE WHEN ImageContent IS NOT NULL THEN 1 ELSE 0 END AS hasContent,
  Note AS note, UploadedBy AS uploadedBy, UploadedAt AS uploadedAt,
  ApprovedBy AS approvedBy, ApprovedAt AS approvedAt,
  SupersededAt AS supersededAt`;

// صفوف حية (غير Superseded) لفواتير، بلا محتوى الصورة.
async function galleryRowsForInvoices(pool, invoiceIds) {
  const ids = [...new Set((invoiceIds || []).map(Number)
    .filter((id) => id > 0))];
  if (ids.length === 0) return [];
  await ensureGalleryMigrated(pool);
  if (!(await webGalleryReady(pool))) return [];
  const rows = [];
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    const request = pool.request();
    const list = inParams(request, 'wi', chunk);
    const result = await request.query(`
      SELECT ${WEB_IMAGE_COLUMNS}
      FROM dbo.JobOrderImages
      WHERE TransactionId IN (${list})
        AND Status <> N'Superseded'
      ORDER BY JobOrderImageId`);
    rows.push(...result.recordset.map(webImageRow));
  }
  return rows;
}

async function galleryRows(pool, invoiceId) {
  return galleryRowsForInvoices(pool, [invoiceId]);
}

// صور كتالوج المنتجات كلها كاقتراحات تبنٍّ (لا الرئيسية
// فقط): معرف الصف ومساره وملحوظته وعلامة الرئيسية للعرض.
async function catalogImages(pool, productIds) {
  const map = new Map();
  const ids = [...new Set((productIds || []).map(Number).filter((id) => id > 0))];
  if (ids.length === 0) return map;
  const hasPrimary = await columnReady(pool, 'ProductImages', 'IsPrimary');
  const hasContent = await columnReady(pool, 'ProductImages', 'ImageProduct');
  const request = pool.request();
  const list = inParams(request, 'ci', ids);
  const result = await request.query(`
    SELECT ProductID AS productId, ProductImagesID AS catalogImageId,
           ImagePath AS path, ImageNote AS note
           ${hasPrimary ? ', IsPrimary AS isPrimary' : ''}
           ${hasContent ? `, CASE WHEN ImageProduct IS NOT NULL
             AND DATALENGTH(ImageProduct) > 0 THEN 1 ELSE 0 END
             AS hasContent` : ''}
    FROM ProductImages
    WHERE ProductID IN (${list})
    ORDER BY ${hasPrimary ? 'IsPrimary DESC, ' : ''}ProductImagesID`);
  for (const row of result.recordset) {
    const key = Number(row.productId);
    const images = map.get(key) || [];
    images.push({
      catalogImageId: row.catalogImageId,
      path: String(row.path || '').trim() || null,
      note: row.note || null,
      isPrimary: row.isPrimary === true || row.isPrimary === 1,
      // صورة كتالوج كاملة قد تعيش محتوىً في ImageProduct
      // بلا مسار؛ التبني ينسخ محتواها حتى تظهر ويب وموبايل.
      hasContent: row.hasContent === 1 || row.hasContent === true,
    });
    map.set(key, images);
  }
  return map;
}

// محتوى صورة كتالوج منتج بعينها لنسخه عند التبني إن لم
// يكن لها مسار، حتى لا يُحفظ صف بلا صورة ولا يكسر قيدًا.
async function catalogImageContent(pool, productId, catalogImageId) {
  if (!(await columnReady(pool, 'ProductImages', 'ImageProduct'))) {
    return null;
  }
  const result = await pool.request()
    .input('productId', sql.Int, productId)
    .input('catalogImageId', sql.Int, catalogImageId)
    .query(`
      SELECT CAST(ImageProduct AS VARBINARY(MAX)) AS content
      FROM ProductImages
      WHERE ProductID = @productId
        AND ProductImagesID = @catalogImageId`);
  const content = result.recordset[0]?.content;
  return content && content.length > 0 ? content : null;
}

// صور كتالوج المكونات بمعرفاتها وأنواعها ومساراتها كاقتراحات
// تبنٍّ، فوق ComponentImages القائمة.
async function componentCatalogImages(pool, componentIds) {
  const map = new Map();
  const ids = [...new Set((componentIds || []).map(Number).filter((id) => id > 0))];
  if (ids.length === 0 || !(await tableReady(pool, 'ComponentImages'))) return map;
  const request = pool.request();
  const list = inParams(request, 'cc', ids);
  const result = await request.query(`
    SELECT ComponentImageId AS componentImageId,
           ComponentId AS componentId, ImagePath AS path,
           ImageKind AS kind
    FROM ComponentImages
    WHERE ComponentId IN (${list}) AND ImagePath IS NOT NULL AND ImagePath <> ''
    ORDER BY ComponentImageId`);
  for (const row of result.recordset) {
    const key = Number(row.componentId);
    const images = map.get(key) || [];
    images.push({
      componentImageId: row.componentImageId,
      path: row.path,
      kind: row.kind || 'Final',
    });
    map.set(key, images);
  }
  return map;
}

// حدث صورة واحد داخل معاملة قائمة. Action من قائمة بيومى
// الحرفية فقط (يتحقق منها المستدعي بثوابت gallery.EVENT).
async function insertImageEvent(transaction, event) {
  const {
    jobOrderImageId = null, partyId, invoiceId, detailId,
    componentId = null, kind, action,
    fromStatus = null, toStatus = null, note = null, actor,
  } = gallery.clipImageEvent(event);
  await transaction.request()
    .input('jobOrderImageId', sql.Int, jobOrderImageId)
    .input('partyId', sql.Int, partyId)
    .input('invoiceId', sql.Int, invoiceId)
    .input('detailId', sql.Int, detailId)
    .input('componentId', sql.Int, componentId)
    .input('kind', sql.NVarChar(20), kind)
    .input('action', sql.NVarChar(30), action)
    .input('fromStatus', sql.NVarChar(20), fromStatus)
    .input('toStatus', sql.NVarChar(20), toStatus)
    .input('note', sql.NVarChar(1000), note)
    .input('actor', sql.NVarChar(100), actor || 'System')
    .query(`
      INSERT INTO dbo.JobOrderImageEvents
        (JobOrderImageId, PartyId, TransactionId, DetailId,
         ComponentId, ImageKind, Action, FromStatus, ToStatus,
         Note, CreatedBy, CreatedAt)
      VALUES (@jobOrderImageId, @partyId, @invoiceId, @detailId,
              @componentId, @kind, @action, @fromStatus, @toStatus,
              @note, @actor, GETDATE())`);
}

// قفل خانة واحدة داخل المعاملة حتى لا تتسابق كتابتان على
// نفس الخانة فينشأ صفان حيان.
async function lockSlot(transaction, row) {
  const resource = 'JobOrderImage:'
    + `${row.invoiceId}:${row.detailId}:`
    + `${row.componentId ?? 'null'}:${row.kind}`;
  const locked = await transaction.request()
    .input('resource', sql.NVarChar(255), resource)
    .query(`DECLARE @lockResult INT;
            EXEC @lockResult = sp_getapplock @Resource = @resource,
              @LockMode = 'Exclusive',
              @LockOwner = 'Transaction',
              @LockTimeout = 10000;
            SELECT @lockResult AS lockResult`);
  if (Number(locked.recordset[0]?.lockResult) < 0) {
    const err = new Error(
      'المعرض مشغول بتعديل آخر الآن. حاول مرة أخرى بعد لحظات.');
    err.statusCode = 409;
    throw err;
  }
}

// إدراج صف خانة جديد (رفع/تبنٍّ/لا ينطبق/إعفاء) في مصدر
// الويب: القديم الحي في الخانة يصبح Superseded بحدث
// Supersede، والجديد VersionNo أعلى بحدثه، في معاملة واحدة.
// Gallery متعددة: لا استبدال إلا لصف محدد replaceImageId.
// الحذف أيضًا هنا بمعناه: supersedeGalleryImage أدناه،
// لا حذف فيزيائي يكسر السجل.
async function insertGalleryImage(pool, row) {
  if (row.content) {
    const imageError = imagePolicy.imageContentError(row.content, {
      fileName: row.fileName || '',
      mimeType: row.mimeType || '',
      label: 'الصورة',
    });
    if (imageError) {
      const err = new Error(imageError);
      err.statusCode = 400;
      throw err;
    }
  }
  // تطبيع قبل أي كتابة حتى لا تصل قيمة تكسر قيود
  // JobOrderImages: نوع معروف بصيغته المكتوبة، وأنواع
  // المنتج الكامل (WholeKinds) بلا مكوّن، وحالة ومصدر
  // وحدث من قوائم الويب الحرفية، وكل نص مقصوص لطول عموده.
  const kind = gallery.normalizeKind(row.kind);
  if (!kind) {
    const err = new Error('نوع الصورة غير معروف.');
    err.statusCode = 400;
    throw err;
  }
  row = gallery.clipImageRow({
    ...row,
    kind,
    componentId: gallery.isWholeKind(kind)
      ? null : (row.componentId ?? null),
    status: Object.values(gallery.STATUS).includes(row.status)
      ? row.status : gallery.STATUS.Ready,
    source: Object.values(gallery.SOURCE).includes(row.source)
      ? row.source : gallery.SOURCE.Upload,
    eventAction: Object.values(gallery.EVENT).includes(row.eventAction)
      ? row.eventAction : gallery.EVENT.Upload,
    supersedeNote: gallery.clip(row.supersedeNote, 1000),
    eventNote: gallery.clip(row.eventNote, 1000),
  });
  await requireWebGallery(pool);
  await ensureGalleryMigrated(pool, { strict: true });
  // تعارض خانة من كاتب ويب متزامن أو deadlock: محاولة
  // ثانية واحدة تعيد استبدال الحي وحساب VersionNo بدل
  // إرجاع خطأ للمستخدم، وما بعدها رسالة عربية واضحة.
  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return await insertGalleryImageOnce(pool, row);
    } catch (err) {
      lastError = err;
      if (![2601, 2627, 1205].includes(Number(err.number))
        || attempt === 1) throw err;
    }
  }
  throw lastError;
}

async function insertGalleryImageOnce(pool, row) {
  // صفوف الويب القديمة Main/Reference هي نفس خانتي
  // Model3D/Gallery عند الاستبدال وحساب VersionNo.
  const kindAliases = {
    Model3D: [gallery.KIND.Model3D, 'Main', 'ThreeD'],
    Gallery: [gallery.KIND.Gallery, 'Reference'],
  }[row.kind] || [row.kind];
  const kindList = kindAliases.map((kind) => `N'${kind}'`).join(', ');
  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  try {
    await lockSlot(transaction, row);
    const liveResult = await transaction.request()
      .input('invoiceId', sql.Int, row.invoiceId)
      .input('detailId', sql.Int, row.detailId)
      .input('componentId', sql.Int, row.componentId ?? null)
      .input('kind', sql.NVarChar(30), row.kind)
      .query(`
        SELECT JobOrderImageId AS jobOrderImageId,
               Status AS status, VersionNo AS versionNo
        FROM dbo.JobOrderImages WITH (UPDLOCK, HOLDLOCK)
        WHERE TransactionId = @invoiceId AND DetailId = @detailId
          AND ((@componentId IS NULL AND ComponentId IS NULL)
               OR ComponentId = @componentId)
          AND ImageKind IN (${kindList})
          AND Status <> N'Superseded'`);
    const maxResult = await transaction.request()
      .input('invoiceId', sql.Int, row.invoiceId)
      .input('detailId', sql.Int, row.detailId)
      .input('componentId', sql.Int, row.componentId ?? null)
      .input('kind', sql.NVarChar(30), row.kind)
      .query(`
        SELECT ISNULL(MAX(VersionNo), 0) AS maxVersion
        FROM dbo.JobOrderImages
        WHERE TransactionId = @invoiceId AND DetailId = @detailId
          AND ((@componentId IS NULL AND ComponentId IS NULL)
               OR ComponentId = @componentId)
          AND ImageKind IN (${kindList})`);
    const supersededIds = [];
    for (const live of liveResult.recordset) {
      const replaceThis = row.kind !== gallery.KIND.Gallery
        || Number(row.replaceImageId) === Number(live.jobOrderImageId);
      if (!replaceThis) continue;
      await transaction.request()
        .input('jobOrderImageId', sql.Int, live.jobOrderImageId)
        .query(`
          UPDATE dbo.JobOrderImages
          SET Status = N'Superseded', SupersededAt = GETDATE()
          WHERE JobOrderImageId = @jobOrderImageId
            AND Status <> N'Superseded'`);
      await insertImageEvent(transaction, {
        jobOrderImageId: live.jobOrderImageId,
        partyId: row.partyId, invoiceId: row.invoiceId,
        detailId: row.detailId, componentId: row.componentId ?? null,
        kind: row.kind, action: gallery.EVENT.Supersede,
        fromStatus: live.status, toStatus: gallery.STATUS.Superseded,
        note: row.supersedeNote || null, actor: row.actor,
      });
      supersededIds.push(live.jobOrderImageId);
    }
    const versionNo = Number(maxResult.recordset[0]?.maxVersion || 0) + 1;
    const result = await transaction.request()
      .input('partyId', sql.Int, row.partyId)
      .input('invoiceId', sql.Int, row.invoiceId)
      .input('detailId', sql.Int, row.detailId)
      .input('productId', sql.Int, row.productId)
      .input('componentId', sql.Int, row.componentId ?? null)
      .input('kind', sql.NVarChar(20), row.kind)
      .input('status', sql.NVarChar(20), row.status || gallery.STATUS.Ready)
      .input('versionNo', sql.Int, versionNo)
      .input('source', sql.NVarChar(30), row.source || gallery.SOURCE.Upload)
      .input('sourceRefId', sql.Int, row.sourceRefId ?? null)
      .input('sourcePath', sql.NVarChar(500), row.sourcePath ?? null)
      .input('fileName', sql.NVarChar(260), row.fileName ?? null)
      .input('mimeType', sql.NVarChar(100), row.mimeType ?? null)
      .input('content', sql.VarBinary(sql.MAX), row.content ?? null)
      .input('note', sql.NVarChar(1000), row.note ?? null)
      .input('actor', sql.NVarChar(100), row.actor || 'System')
      .input('approvedBy', sql.NVarChar(100), row.approvedBy ?? null)
      .query(`
        INSERT INTO dbo.JobOrderImages
          (PartyId, TransactionId, DetailId, ProductId, ComponentId,
           ImageKind, Status, VersionNo, Source, SourceRefId,
           SourcePath, FileName, MimeType, ImageContent, Note,
           UploadedBy, UploadedAt, ApprovedBy, ApprovedAt,
           SupersededAt)
        OUTPUT INSERTED.JobOrderImageId AS jobOrderImageId
        VALUES (@partyId, @invoiceId, @detailId, @productId,
                @componentId, @kind, @status, @versionNo, @source,
                @sourceRefId, @sourcePath, @fileName, @mimeType,
                @content, @note, @actor, GETDATE(), @approvedBy,
                CASE WHEN @approvedBy IS NULL THEN NULL
                     ELSE GETDATE() END, NULL)`);
    const jobOrderImageId = result.recordset[0].jobOrderImageId;
    await insertImageEvent(transaction, {
      jobOrderImageId,
      partyId: row.partyId, invoiceId: row.invoiceId,
      detailId: row.detailId, componentId: row.componentId ?? null,
      kind: row.kind,
      action: row.eventAction || gallery.EVENT.Upload,
      fromStatus: null,
      toStatus: row.status || gallery.STATUS.Ready,
      note: row.eventNote || null, actor: row.actor,
    });
    await transaction.commit();
    return { jobOrderImageId, galleryImageId: jobOrderImageId,
      versionNo, supersededIds };
  } catch (err) {
    try { await transaction.rollback(); } catch (_) { /* ignore */ }
    throw err;
  }
}

// حذف/إلغاء حالة خانة: الصف الحي يصبح Superseded بحدث
// Supersede وملاحظة توضح الحذف أو الإلغاء، بلا حذف فيزيائي.
async function supersedeGalleryImage(pool, invoiceId, jobOrderImageId, {
  actor, note,
} = {}) {
  await requireWebGallery(pool);
  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  try {
    const found = await transaction.request()
      .input('invoiceId', sql.Int, invoiceId)
      .input('jobOrderImageId', sql.Int, jobOrderImageId)
      .query(`
        SELECT ${WEB_IMAGE_COLUMNS}
        FROM dbo.JobOrderImages WITH (UPDLOCK, HOLDLOCK)
        WHERE TransactionId = @invoiceId
          AND JobOrderImageId = @jobOrderImageId
          AND Status <> N'Superseded'`);
    const row = found.recordset[0];
    if (!row) {
      await transaction.rollback();
      return null;
    }
    await transaction.request()
      .input('jobOrderImageId', sql.Int, jobOrderImageId)
      .query(`
        UPDATE dbo.JobOrderImages
        SET Status = N'Superseded', SupersededAt = GETDATE()
        WHERE JobOrderImageId = @jobOrderImageId
          AND Status <> N'Superseded'`);
    const shaped = webImageRow(row);
    await insertImageEvent(transaction, {
      jobOrderImageId,
      partyId: shaped.partyId, invoiceId, detailId: shaped.detailId,
      componentId: shaped.componentId, kind: shaped.kind,
      action: gallery.EVENT.Supersede,
      fromStatus: shaped.status, toStatus: gallery.STATUS.Superseded,
      note: note || null, actor,
    });
    await transaction.commit();
    return shaped;
  } catch (err) {
    try { await transaction.rollback(); } catch (_) { /* ignore */ }
    throw err;
  }
}

// محتوى صورة حية مرفوعة بمعرفها مع سياق فاتورتها لفحص العرض.
async function galleryImageContent(pool, jobOrderImageId) {
  if (!(await webGalleryReady(pool))) return null;
  const result = await pool.request()
    .input('jobOrderImageId', sql.Int, jobOrderImageId)
    .query(`
      SELECT JobOrderImageId AS galleryImageId,
             TransactionId AS invoiceId, PartyId AS partyId,
             DetailId AS detailId, ImageKind AS kind,
             Status AS status, ImageContent AS content,
             MimeType AS contentType
      FROM dbo.JobOrderImages
      WHERE JobOrderImageId = @jobOrderImageId
        AND Status <> N'Superseded'`);
  return result.recordset[0] || null;
}

// صورة Model3D الحية المكتملة (Ready أو Approved) لكل بند،
// بمفتاح فاتورة:بند ومفتاح توافق فاتورة:منتج للورقة.
async function approvedThreeD(pool, invoiceIds) {
  const map = new Map();
  const rows = await galleryRowsForInvoices(pool, invoiceIds);
  for (const row of rows) {
    if (row.componentId != null || row.kind !== gallery.KIND.Model3D) {
      continue;
    }
    if (![gallery.STATUS.Ready, gallery.STATUS.Approved]
      .includes(row.status)) continue;
    const value = {
      galleryImageId: row.galleryImageId,
      jobOrderImageId: row.jobOrderImageId,
      detailId: row.detailId,
      productId: row.productId,
      kind: row.kind,
      status: row.status,
      catalogImageId: row.catalogImageId,
      hasContent: row.hasContent,
      sourcePath: row.sourcePath,
    };
    map.set(`${Number(row.invoiceId)}:${Number(row.detailId)}`, value);
    const productKey = `${Number(row.invoiceId)}:p${Number(row.productId)}`;
    if (!map.has(productKey)) map.set(productKey, value);
  }
  return map;
}

// اعتماد صورة Ready: Approved مع ApprovedBy/ApprovedAt وحدث
// Approve. البوابة (المديران/الأدمن فقط) في المتحكم.
async function approveGalleryImage(pool, invoiceId, jobOrderImageId, actor) {
  await requireWebGallery(pool);
  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  try {
    const found = await transaction.request()
      .input('invoiceId', sql.Int, invoiceId)
      .input('jobOrderImageId', sql.Int, jobOrderImageId)
      .query(`
        SELECT ${WEB_IMAGE_COLUMNS}
        FROM dbo.JobOrderImages WITH (UPDLOCK, HOLDLOCK)
        WHERE TransactionId = @invoiceId
          AND JobOrderImageId = @jobOrderImageId`);
    const row = found.recordset[0];
    if (!row || row.status !== gallery.STATUS.Ready) {
      await transaction.rollback();
      return null;
    }
    await transaction.request()
      .input('jobOrderImageId', sql.Int, jobOrderImageId)
      .input('actor', sql.NVarChar(100),
        gallery.clip(actor || 'System', gallery.COLUMN_LENGTHS.approvedBy))
      .query(`
        UPDATE dbo.JobOrderImages
        SET Status = N'Approved', ApprovedBy = @actor,
            ApprovedAt = GETDATE()
        WHERE JobOrderImageId = @jobOrderImageId
          AND Status = N'Ready'`);
    const shaped = webImageRow(row);
    await insertImageEvent(transaction, {
      jobOrderImageId,
      partyId: shaped.partyId, invoiceId, detailId: shaped.detailId,
      componentId: shaped.componentId, kind: shaped.kind,
      action: gallery.EVENT.Approve,
      fromStatus: gallery.STATUS.Ready,
      toStatus: gallery.STATUS.Approved, actor,
    });
    await transaction.commit();
    return shaped;
  } catch (err) {
    try { await transaction.rollback(); } catch (_) { /* ignore */ }
    throw err;
  }
}

// حركات الصور من JobOrderImageEvents نفسها، آخر 50 معلن كما
// هو في رد المراجعة. النص عربي من الحدث والنوع والملاحظة.
async function galleryMovements(pool, invoiceId) {
  if (!(await webGalleryReady(pool))) return [];
  await ensureGalleryMigrated(pool);
  const result = await pool.request()
    .input('invoiceId', sql.Int, invoiceId)
    .query(`
      SELECT TOP 50 EventId AS eventId,
             JobOrderImageId AS jobOrderImageId,
             DetailId AS detailId, ComponentId AS componentId,
             ImageKind AS kind, Action AS action,
             FromStatus AS fromStatus, ToStatus AS toStatus,
             Note AS note, CreatedBy AS createdBy,
             CreatedAt AS createdAt
      FROM dbo.JobOrderImageEvents
      WHERE TransactionId = @invoiceId
      ORDER BY EventId DESC`);
  return result.recordset.map((row) => {
    const kind = gallery.normalizeKind(row.kind, { read: true })
      || row.kind;
    const note = gallery.parseNote(row.note).note;
    return {
      eventId: row.eventId,
      auditId: row.eventId,
      jobOrderImageId: row.jobOrderImageId ?? null,
      detailId: row.detailId,
      componentId: row.componentId ?? null,
      kind,
      kindLabel: gallery.kindLabel(kind),
      action: row.action,
      actionLabel: gallery.eventLabel(row.action),
      fromStatus: row.fromStatus || null,
      toStatus: row.toStatus || null,
      note,
      text: `${gallery.eventLabel(row.action)}: `
        + `${gallery.kindLabel(kind)}`
        + `${note ? ` — ${note}` : ''}`,
      by: row.createdBy || null,
      at: logic.isoDateTime(row.createdAt),
    };
  });
}

// ─── ترحيل جدولي الموبايل إلى مصدر الويب ─────────────────────
let migrationPromise = null;
let migrationDoneAt = 0;
const MIGRATION_RECHECK_MS = 5 * 60 * 1000;

async function ensureGalleryMigrated(pool, { strict = false } = {}) {
  if (!(await webGalleryReady(pool))) return false;
  if (migrationPromise) {
    try {
      return await migrationPromise;
    } catch (err) {
      if (strict) throw err;
      return false;
    }
  }
  if (Date.now() - migrationDoneAt < MIGRATION_RECHECK_MS) return true;
  migrationPromise = migrateLegacyGallery(pool)
    .then((result) => {
      migrationDoneAt = Date.now();
      return result;
    })
    .finally(() => { migrationPromise = null; });
  try {
    return await migrationPromise;
  } catch (err) {
    console.error('gallery migration:', err.message);
    if (strict) {
      const generic = new Error(
        'تعذر تجهيز معرض صور الجوب أوردر. تواصل مع الإدارة.');
      generic.statusCode = 500;
      throw generic;
    }
    return false;
  }
}

async function migrateLegacyGallery(pool) {
  const hasLegacyImages = await tableReady(pool, 'JobOrderGalleryImages');
  const hasLegacySlots = await tableReady(
    pool, 'JobOrderGallerySlotStates');
  if (!hasLegacyImages && !hasLegacySlots) return true;
  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  try {
    const locked = await transaction.request().query(`
      DECLARE @lockResult INT;
      EXEC @lockResult = sp_getapplock
        @Resource = N'JobOrderImagesMigration',
        @LockMode = 'Exclusive', @LockOwner = 'Transaction',
        @LockTimeout = 30000;
      SELECT @lockResult AS lockResult`);
    if (Number(locked.recordset[0]?.lockResult) < 0) {
      const err = new Error(
        'تعذر تجهيز معرض صور الجوب أوردر. تواصل مع الإدارة.');
      err.statusCode = 409;
      throw err;
    }
    const legacyImages = hasLegacyImages
      ? (await transaction.request().query(`
          SELECT g.GalleryImageId AS legacyId,
                 g.TransactionId AS invoiceId,
                 g.ProductId AS productId,
                 g.ComponentId AS componentId,
                 g.ImageKind AS kind,
                 CASE WHEN g.ImageContent IS NOT NULL THEN 1 ELSE 0 END
                   AS hasContent,
                 g.ContentType AS contentType,
                 g.CatalogImageId AS catalogImageId,
                 g.ComponentImageId AS componentImageId,
                 pi.ImagePath AS catalogPath,
                 ci.ImagePath AS componentPath,
                 g.Note AS note, g.Dimensions AS dimensions,
                 g.CreatedBy AS createdBy, g.CreatedAt AS createdAt,
                 g.ApprovedBy AS approvedBy, g.ApprovedAt AS approvedAt
          FROM dbo.JobOrderGalleryImages g
          LEFT JOIN ProductImages pi
            ON pi.ProductImagesID = g.CatalogImageId
          LEFT JOIN ComponentImages ci
            ON ci.ComponentImageId = g.ComponentImageId
          ORDER BY g.GalleryImageId`)).recordset
      : [];
    const legacySlotStates = hasLegacySlots
      ? (await transaction.request().query(`
          SELECT SlotStateId AS legacyId,
                 TransactionId AS invoiceId, ProductId AS productId,
                 ComponentId AS componentId, ImageKind AS kind,
                 State AS state, Reason AS reason,
                 CreatedBy AS createdBy, CreatedAt AS createdAt
          FROM dbo.JobOrderGallerySlotStates
          ORDER BY SlotStateId`)).recordset
      : [];
    const invoiceIds = [...new Set([
      ...legacyImages.map((r) => Number(r.invoiceId)),
      ...legacySlotStates.map((r) => Number(r.invoiceId)),
    ].filter((id) => id > 0))];
    if (invoiceIds.length === 0) {
      await transaction.commit();
      return true;
    }
    const details = [];
    const webRows = [];
    for (let i = 0; i < invoiceIds.length; i += 500) {
      const chunk = invoiceIds.slice(i, i + 500);
      const detailRequest = transaction.request();
      const detailList = inParams(detailRequest, 'md', chunk);
      const detailResult = await detailRequest.query(`
        SELECT d.TransactionID AS invoiceId, d.DetailID AS detailId,
               d.ProductID AS productId, t.PartyID AS partyId
        FROM TransactionDetails d
        INNER JOIN Transactions t ON t.TransactionID = d.TransactionID
        WHERE d.TransactionID IN (${detailList})
        ORDER BY d.DetailID`);
      details.push(...detailResult.recordset);
      const webRequest = transaction.request();
      const webList = inParams(webRequest, 'mw', chunk);
      const webResult = await webRequest.query(`
        SELECT TransactionId AS invoiceId, DetailId AS detailId,
               ComponentId AS componentId, ImageKind AS kind,
               Status AS status, VersionNo AS versionNo,
               SourcePath AS sourcePath, Note AS note
        FROM dbo.JobOrderImages
        WHERE TransactionId IN (${webList})`);
      webRows.push(...webResult.recordset);
    }
    const plan = gallery.planMigration({
      legacyImages, legacySlotStates, webRows, details,
    });
    const contentCache = new Map();
    for (const insert of plan.inserts) {
      let content = null;
      if (insert.hasContent) {
        if (!contentCache.has(insert.legacyId)) {
          const found = await transaction.request()
            .input('legacyId', sql.Int, insert.legacyId)
            .query(`
              SELECT ImageContent AS content
              FROM dbo.JobOrderGalleryImages
              WHERE GalleryImageId = @legacyId`);
          contentCache.set(
            insert.legacyId, found.recordset[0]?.content ?? null);
        }
        content = contentCache.get(insert.legacyId);
      }
      // علامة الترحيل في Note إن وُجد مسار كتالوج يُنسخ،
      // وإلا في SourcePath الفارغ؛ لا تظهر للمستخدم.
      // قصّ لأطوال أعمدة الويب مع حفظ علامة الترحيل كاملة في
      // آخر Note حتى لا يتكرر الترحيل عند إعادة التشغيل.
      const clippedInsert = gallery.clipImageRow(insert);
      const markerSuffix = insert.sourcePath && insert.marker
        ? `\n${insert.marker}` : '';
      const noteWithMarker = markerSuffix
        ? `${gallery.clip(insert.note || '',
            gallery.COLUMN_LENGTHS.note - markerSuffix.length)}${markerSuffix}`
        : clippedInsert.note;
      const result = await transaction.request()
        .input('partyId', sql.Int, insert.partyId)
        .input('invoiceId', sql.Int, insert.invoiceId)
        .input('detailId', sql.Int, insert.detailId)
        .input('productId', sql.Int, insert.productId)
        .input('componentId', sql.Int, insert.componentId)
        .input('kind', sql.NVarChar(20), clippedInsert.kind)
        .input('status', sql.NVarChar(20), clippedInsert.status)
        .input('versionNo', sql.Int, insert.versionNo)
        .input('source', sql.NVarChar(30), clippedInsert.source)
        .input('sourceRefId', sql.Int, insert.sourceRefId)
        .input('sourcePath', sql.NVarChar(500),
          clippedInsert.sourcePath || insert.marker)
        .input('fileName', sql.NVarChar(260), clippedInsert.fileName)
        .input('mimeType', sql.NVarChar(100), clippedInsert.mimeType)
        .input('content', sql.VarBinary(sql.MAX), content)
        .input('note', sql.NVarChar(1000), noteWithMarker)
        .input('uploadedBy', sql.NVarChar(100), clippedInsert.uploadedBy)
        .input('uploadedAt', sql.DateTime2, insert.uploadedAt)
        .input('approvedBy', sql.NVarChar(100), clippedInsert.approvedBy)
        .input('approvedAt', sql.DateTime2, insert.approvedAt)
        .input('superseded', sql.Bit, insert.superseded ? 1 : 0)
        .query(`
          INSERT INTO dbo.JobOrderImages
            (PartyId, TransactionId, DetailId, ProductId, ComponentId,
             ImageKind, Status, VersionNo, Source, SourceRefId,
             SourcePath, FileName, MimeType, ImageContent, Note,
             UploadedBy, UploadedAt, ApprovedBy, ApprovedAt,
             SupersededAt)
          OUTPUT INSERTED.JobOrderImageId AS jobOrderImageId
          VALUES (@partyId, @invoiceId, @detailId, @productId,
                  @componentId, @kind, @status, @versionNo, @source,
                  @sourceRefId, @sourcePath, @fileName, @mimeType,
                  @content, @note, @uploadedBy,
                  ISNULL(@uploadedAt, GETDATE()), @approvedBy,
                  @approvedAt,
                  CASE WHEN @superseded = 1 THEN GETDATE()
                       ELSE NULL END)`);
      await insertImageEvent(transaction, {
        jobOrderImageId: result.recordset[0].jobOrderImageId,
        partyId: insert.partyId, invoiceId: insert.invoiceId,
        detailId: insert.detailId, componentId: insert.componentId,
        kind: insert.kind, action: insert.eventAction,
        fromStatus: null, toStatus: insert.status,
        note: insert.eventNote, actor: insert.uploadedBy,
      });
    }
    await transaction.commit();
    return true;
  } catch (err) {
    try { await transaction.rollback(); } catch (_) { /* ignore */ }
    throw err;
  }
}


module.exports = {
  connectDB,
  sql,
  tableReady,
  columnReady,
  inParams,
  engineerSeats,
  usernameForEmployee,
  usernamesForEmployee,
  myEmployeeId,
  ensureExecutionSeatTask,
  dealBranch,
  factoryBranch,
  roleUsernames,
  roleUsernamesAll,
  designRecipients,
  executionRecipients,
  executionInviteRecipients,
  salesRecipients,
  followUpRecipients,
  concernedRecipients,
  peopleNames,
  peopleNamesBatch,
  isEngineerAccount,
  getInvoice,
  deliveryMarks,
  deliveredQtyByDetail,
  invoiceDetails,
  searchSheetProducts,
  sheetSelectionLines,
  componentsOfProducts,
  standardQuestions,
  specAnswers,
  specVariableImages,
  componentImages,
  heroImages,
  alternativeImage,
  executionOrderOfInvoice,
  executionOrderById,
  executionLines,
  sampleSnapshot,
  sampleBatch,
  sampleDueRows,
  webGalleryReady,
  requireWebGallery,
  ensureGalleryMigrated,
  galleryRows,
  galleryRowsForInvoices,
  catalogImages,
  catalogImageContent,
  componentCatalogImages,
  insertGalleryImage,
  supersedeGalleryImage,
  galleryImageContent,
  approvedThreeD,
  approveGalleryImage,
  galleryMovements,
};
