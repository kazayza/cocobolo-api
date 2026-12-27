const { sql, connectDB } = require('../../core/database');
const { normSql, likePattern } = require('../../shared/arabic-search');
const policies = require('../../shared/authorization.policy');

// ═══════════════════════════════════════════════════════════════════
// وحدة المدفوعات — مرآة Services/PaymentService.cs في بلازور:
// القائمة (GetPaymentsAsync:60)، الإحصائيات (GetStatsAsync:355)،
// التحليل (GetPaymentAnalysisAsync:419)، الإنشاء (CreatePaymentAsync:663
// عبر نواة transactions.addPayment نفسها)، الإلغاء (CancelPaymentAsync:
// 796)، التعديل (UpdatePaymentAsync:906)، السند (GetPaymentForReceipt-
// Async:310 + GenerateReceiptNumber)، والتفقيط (ConvertNumberToArabic-
// Words:1042). البوابات في shared/authorization.policy.js (payments).
// ═══════════════════════════════════════════════════════════════════

// طرق الدفع القابلة للاختيار يدويًا — PaymentMethods.Selectable
// (DTOS/InvoiceDto.cs:440): Advance نظامية فقط ولا تُختار أبدًا.
const SELECTABLE_METHODS = ['Cash', 'Bank', 'Visa', 'InstaPay', 'Credit', 'Other'];
const METHOD_AR = {
  Cash: 'نقدى', Bank: 'تحويل بنكى', Visa: 'فيزا',
  InstaPay: 'InstaPay', Credit: 'آجل', Advance: 'دفعة مقدمة', Other: 'أخرى',
};

const num = (value, fallback = 0) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};
const money = (value) => Math.round((num(value) + Number.EPSILON) * 100) / 100;
const round1 = (value) => Math.round((num(value) + Number.EPSILON) * 10) / 10;

function badRequest(message) {
  return Object.assign(new Error(message), { statusCode: 400 });
}
function notFoundError(message) {
  return Object.assign(new Error(message), { statusCode: 404 });
}
function formatN2(value) {
  return num(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function computeInvoiceStatus(grandTotal, paidAmount) {
  if (grandTotal > 0 && paidAmount >= grandTotal) return 'Paid';
  if (paidAmount > 0) return 'PartiallyPaid';
  return 'Open';
}

// GenerateReceiptNumber (PaymentService.cs:1035): RCV للبيع وPMT لغيره،
// السنة من تاريخ الدفعة، والمعرّف بخمس خانات.
function generateReceiptNumber(paymentId, transactionType, date) {
  const prefix = transactionType === 'Sale' ? 'RCV' : 'PMT';
  const year = (date ? new Date(date) : new Date()).getFullYear();
  return `${prefix}-${year}-${String(paymentId).padStart(5, '0')}`;
}

// ── التفقيط — نقل حرفي لخوارزمية PaymentService.cs:1042-1153 ──────
function convertIntegerToWords(n) {
  let number = Math.trunc(num(n));
  if (number === 0) return 'صفر';
  if (number < 0) return `ناقص ${convertIntegerToWords(-number)}`;
  if (number >= 1000000000) {
    const billions = Math.floor(number / 1000000000);
    const rem = number % 1000000000;
    const word = billions === 1 ? 'مليار'
      : billions === 2 ? 'ملياران' : `${convertIntegerToWords(billions)} مليار`;
    return rem === 0 ? word : `${word} و ${convertIntegerToWords(rem)}`;
  }
  if (number >= 1000000) {
    const millions = Math.floor(number / 1000000);
    const rem = number % 1000000;
    const word = millions === 1 ? 'مليون'
      : millions === 2 ? 'مليونان' : `${convertIntegerToWords(millions)} مليون`;
    return rem === 0 ? word : `${word} و ${convertIntegerToWords(rem)}`;
  }
  if (number >= 1000) {
    const thousands = Math.floor(number / 1000);
    const rem = number % 1000;
    let word;
    if (thousands === 1) word = 'ألف';
    else if (thousands === 2) word = 'ألفان';
    else if (thousands >= 3 && thousands <= 10) word = `${convertIntegerToWords(thousands)} آلاف`;
    else word = `${convertIntegerToWords(thousands)} ألف`;
    return rem === 0 ? word : `${word} و ${convertIntegerToWords(rem)}`;
  }
  if (number >= 100) {
    const hundreds = Math.floor(number / 100);
    const rem = number % 100;
    const hundredsWord = {
      1: 'مائة', 2: 'مائتان', 3: 'ثلاثمائة', 4: 'أربعمائة', 5: 'خمسمائة',
      6: 'ستمائة', 7: 'سبعمائة', 8: 'ثمانمائة', 9: 'تسعمائة',
    }[hundreds] || '';
    return rem === 0 ? hundredsWord : `${hundredsWord} و ${convertIntegerToWords(rem)}`;
  }
  if (number >= 20) {
    const tens = Math.floor(number / 10);
    const ones = number % 10;
    const tensWord = {
      2: 'عشرون', 3: 'ثلاثون', 4: 'أربعون', 5: 'خمسون',
      6: 'ستون', 7: 'سبعون', 8: 'ثمانون', 9: 'تسعون',
    }[tens] || '';
    return ones === 0 ? tensWord : `${convertIntegerToWords(ones)} و ${tensWord}`;
  }
  return {
    1: 'واحد', 2: 'اثنان', 3: 'ثلاثة', 4: 'أربعة', 5: 'خمسة',
    6: 'ستة', 7: 'سبعة', 8: 'ثمانية', 9: 'تسعة', 10: 'عشرة',
    11: 'أحد عشر', 12: 'اثنا عشر', 13: 'ثلاثة عشر', 14: 'أربعة عشر',
    15: 'خمسة عشر', 16: 'ستة عشر', 17: 'سبعة عشر', 18: 'ثمانية عشر',
    19: 'تسعة عشر',
  }[number] || String(number);
}

function convertNumberToArabicWords(value) {
  const number = num(value);
  if (number === 0) return 'صفر جنيه فقط لا غير';
  const integerPart = Math.floor(number);
  const decimalPart = Math.round((number - integerPart) * 100);
  let result = `${convertIntegerToWords(integerPart)} جنيه`;
  if (decimalPart > 0) result += ` و ${convertIntegerToWords(decimalPart)} قرشاً`;
  result += ' فقط لا غير';
  return result;
}

// سجل تدقيق داخل معاملة — نمط Audit_Log نفسه في transactions.queries.
async function auditTx(transaction, { tableName, actionType, primaryKey, oldData, newData, username }) {
  await transaction.request()
    .input('tableName', sql.NVarChar(100), tableName)
    .input('actionType', sql.NVarChar(50), actionType)
    .input('primaryKey', sql.NVarChar(100), String(primaryKey))
    .input('oldData', sql.NVarChar(sql.MAX), oldData == null ? null : JSON.stringify(oldData))
    .input('newData', sql.NVarChar(sql.MAX), newData == null ? null : JSON.stringify(newData))
    .input('username', sql.NVarChar(100), username)
    .query(`
      INSERT INTO [dbo].[Audit_Log]
        (TableName, ActionType, PrimaryKeyValue, OldData, NewData,
         ActionDate, LoginName, AppName, AccessUserName)
      VALUES (@tableName, @actionType, @primaryKey, @oldData, @newData,
              GETDATE(), @username, N'COCOBOLO Flutter', @username)
    `);
}

// نوع فاتورة واحدة — لبوابات الإنشاء/التعديل المعتمدة على بيع/شراء.
async function getTransactionType(transactionId) {
  const pool = await connectDB();
  const result = await pool.request()
    .input('id', sql.Int, transactionId)
    .query(`SELECT TransactionID, TransactionType, InvoiceStatus, CreatedBy FROM Transactions WHERE TransactionID = @id`);
  return result.recordset[0] || null;
}

// نوع الفاتورة المرتبطة بدفعة — لبوابة التعديل.
async function getPaymentInvoiceType(paymentId) {
  const pool = await connectDB();
  const result = await pool.request()
    .input('id', sql.Int, paymentId)
    .query(`
      SELECT t.TransactionType, t.InvoiceStatus, t.CreatedBy
      FROM Payments p
      INNER JOIN Transactions t ON p.TransactionID = t.TransactionID
      WHERE p.PaymentID = @id
    `);
  return result.recordset[0] || null;
}

function isPurchaseType(type) {
  return type === 'Purchase' || type === 'PurchaseReturn';
}


// ── نطاق موحّد للقائمة والإحصاءات وملخص الطرف ─────────────────────
// نفس الفلاتر حرفيًا في الثلاثة: النوع والبحث والتاريخ والطريقة
// والخزينة والطرف والفاتورة، مع حماية فواتير بيع AccountManager.
// القائمة العامة والإحصاءات تستبعد Advance؛ سجل فاتورة مفلتر
// بـtransactionId يشملها مميزة حتى يفسر مجموع الدفعات المدفوع.
function buildScope(filter = {}, auth = null) {
  const transactionType = filter.type === 'Purchase' ? 'Purchase' : 'Sale';
  const transactionId = parseInt(filter.transactionId, 10) || null;
  const includeAdvance = Boolean(transactionId);
  const inputs = [['type', sql.VarChar(20), transactionType]];
  const clauses = [`t.TransactionType = @type`];
  if (!includeAdvance) clauses.push(`p.PaymentMethod <> 'Advance'`);
  if (transactionId) {
    inputs.push(['transactionId', sql.Int, transactionId]);
    clauses.push('p.TransactionID = @transactionId');
  }
  if (filter.search && String(filter.search).trim()) {
    inputs.push(['search', sql.NVarChar(200), likePattern(String(filter.search).trim())]);
    clauses.push(`(
      ${normSql('t.ReferenceNumber')} LIKE @search
      OR LOWER((CASE WHEN t.TransactionType = 'Sale' THEN 'RCV-' ELSE 'PMT-' END)
        + CAST(YEAR(p.PaymentDate) AS NVARCHAR(4)) + '-'
        + RIGHT('00000' + CAST(p.PaymentID AS NVARCHAR(20)), 5)) LIKE @search
      OR CAST(p.PaymentID AS NVARCHAR(20)) LIKE @search
      OR ${normSql('party.PartyName')} LIKE @search OR ${normSql('party.Phone')} LIKE @search OR ${normSql('party.Phone2')} LIKE @search
      OR (t.TransactionType = 'Purchase' AND ${normSql('empParty.PartyName')} LIKE @search)
    )`);
  }
  let fromDate = null;
  let toDate = null;
  if (filter.from) {
    fromDate = new Date(filter.from);
    if (Number.isNaN(fromDate.getTime())) throw badRequest('تاريخ البداية غير صالح.');
    inputs.push(['from', sql.DateTime, fromDate]);
    clauses.push('p.PaymentDate >= @from');
  }
  if (filter.to) {
    toDate = new Date(filter.to);
    if (Number.isNaN(toDate.getTime())) throw badRequest('تاريخ النهاية غير صالح.');
    const to = new Date(toDate);
    to.setDate(to.getDate() + 1);
    inputs.push(['to', sql.DateTime, to]);
    clauses.push('p.PaymentDate < @to');
  }
  if (fromDate && toDate && fromDate > toDate) {
    throw badRequest('تاريخ البداية بعد تاريخ النهاية.');
  }
  if (filter.method) {
    if (!SELECTABLE_METHODS.includes(String(filter.method))
      && !(includeAdvance && String(filter.method) === 'Advance')) {
      throw badRequest('طريقة الدفع غير صالحة.');
    }
    inputs.push(['method', sql.NVarChar(50), String(filter.method)]);
    clauses.push('p.PaymentMethod = @method');
  }
  for (const [key, param, clause] of [
    ['cashBoxId', 'cashBoxId', 'EXISTS (SELECT 1 FROM CashboxTransactions ct WHERE ct.PaymentID = p.PaymentID AND ct.CashBoxID = @cashBoxId)'],
    ['partyId', 'partyId', 't.PartyID = @partyId'],
    ['empId', 'empId', 't.EmpId = @empId'],
  ]) {
    if (filter[key] && (key !== 'empId' || transactionType === 'Purchase')) {
      const value = parseInt(filter[key], 10);
      if (!value || value < 0) throw badRequest('قيمة فلتر غير صالحة.');
      inputs.push([param, sql.Int, value]);
      clauses.push(clause);
    }
  }
  // حماية فواتير البيع التي أنشأها AccountManager عن غير
  // Admin وAccountManager وAccount — نفس نطاق عرض الفاتورة
  if (!policies.invoices.canSeeProtectedAccountManagerInvoices(auth)) {
    clauses.push(`NOT (t.TransactionType = 'Sale' AND t.CreatedBy IN
      (SELECT Username FROM Users WHERE Role = N'AccountManager'))`);
  }
  return { transactionType, transactionId, includeAdvance, inputs, where: clauses.join(' AND ') };
}

function applyInputs(request, inputs) {
  for (const [name, type, value] of inputs) request.input(name, type, value);
  return request;
}

const SCOPE_JOINS = `
    FROM Payments p
    INNER JOIN Transactions t ON p.TransactionID = t.TransactionID
    LEFT JOIN Parties party ON t.PartyID = party.PartyID
    LEFT JOIN Parties empParty ON t.EmpId = empParty.PartyID
    LEFT JOIN Employees emp ON t.EmpId = emp.EmployeeID`;

// ملخص الطرف عند البحث — الإجماليات من كل النتائج بتجميع SQL،
// وقائمة الفواتير المعروضة بسقف 50 حتى لا تبطئ الشاشة في بحث واسع
const PARTY_SUMMARY_LIMIT = 50;
async function getPartySummary(pool, scope) {
  const agg = await applyInputs(pool.request(), scope.inputs).query(`
    SELECT COUNT(*) AS InvoiceCount,
      ISNULL(SUM(GrandTotal), 0) AS GrandTotal,
      ISNULL(SUM(PaidAmount), 0) AS PaidAmount
    FROM (
      SELECT DISTINCT t.TransactionID, t.GrandTotal, t.PaidAmount
      ${SCOPE_JOINS}
      WHERE ${scope.where}
    ) inv
  `);
  const totals = agg.recordset[0] || {};
  const request = applyInputs(pool.request(), scope.inputs);
  const result = await request.query(`
    SELECT DISTINCT TOP ${PARTY_SUMMARY_LIMIT}
      t.TransactionID, t.ReferenceNumber, t.GrandTotal,
      t.PaidAmount, t.InvoiceStatus, t.PartyID, party.PartyName, party.Phone AS PartyPhone
    ${SCOPE_JOINS}
    WHERE ${scope.where}
    ORDER BY t.TransactionID DESC
  `);
  const invoices = result.recordset.map((r) => ({
    TransactionID: r.TransactionID,
    ReferenceNumber: r.ReferenceNumber,
    PartyID: r.PartyID,
    PartyName: r.PartyName,
    PartyPhone: r.PartyPhone,
    GrandTotal: money(r.GrandTotal),
    PaidAmount: money(r.PaidAmount),
    Remaining: money(num(r.GrandTotal) - num(r.PaidAmount)),
    InvoiceStatus: r.InvoiceStatus,
  }));
  const invoiceCount = Number(totals.InvoiceCount || 0);
  return {
    invoiceCount,
    grandTotal: money(totals.GrandTotal),
    paidAmount: money(totals.PaidAmount),
    remaining: money(num(totals.GrandTotal) - num(totals.PaidAmount)),
    invoices,
    invoicesTruncated: invoiceCount > invoices.length,
  };
}

// ── قائمة المدفوعات — GetPaymentsAsync:60 ──────────────────────────
// تبويب بيع/شراء بنوع المعاملة، بحث (اسم الطرف/هاتفه/المرجع، وللشراء
// اسم الطرف المرتبط بالموظف)، فلاتر التاريخ والطريقة والخزينة والطرف،
// استبعاد Advance، وترقيم صفحات. النسبة تراكمية داخل فاتورة الدفعة:
// بلازور يجمعها على شريحة الصفحة؛ هنا تُحسب على كامل دفعات الفاتورة
// (نفس النتيجة متى وقعت دفعات الفاتورة في صفحة واحدة).
async function getPayments(filter = {}, auth = null) {
  const scope = buildScope(filter, auth);
  const page = Math.max(parseInt(filter.page, 10) || 1, 1);
  const pageSize = Math.min(Math.max(parseInt(filter.pageSize || filter.limit, 10) || 25, 1), 100);
  const offset = (page - 1) * pageSize;
  const pool = await connectDB();
  const request = applyInputs(pool.request(), scope.inputs);
  const result = await request.query(`
    SELECT
      p.PaymentID, p.PaymentDate, p.Amount, p.PaymentMethod, p.Notes,
      p.CreatedBy, p.CreatedAt,
      t.TransactionID, t.ReferenceNumber AS InvoiceReferenceNumber,
      t.TransactionType, t.GrandTotal AS InvoiceGrandTotal,
      t.PaidAmount AS InvoicePaidAmount, t.InvoiceStatus, t.PartyID, t.EmpId,
      party.PartyName, party.Phone AS PartyPhone,
      CASE WHEN t.TransactionType = 'Purchase' THEN empParty.PartyName ELSE emp.FullName END AS EmpName,
      cash.CashBoxID, cash.CashBoxName,
      COUNT(*) OVER() AS TotalRows
    ${SCOPE_JOINS}
    OUTER APPLY (
      SELECT TOP 1 ct.CashBoxID, cb.CashBoxName
      FROM CashboxTransactions ct
      LEFT JOIN CashBoxes cb ON ct.CashBoxID = cb.CashBoxID
      WHERE ct.PaymentID = p.PaymentID
      ORDER BY ct.CashboxTransactionID
    ) cash
    WHERE ${scope.where}
    ORDER BY p.PaymentDate DESC, p.PaymentID DESC
    OFFSET ${offset} ROWS FETCH NEXT ${pageSize} ROWS ONLY
  `);
  const rows = result.recordset;
  const totalCount = rows.length ? Number(rows[0].TotalRows || 0) : 0;

  // النسبة التراكمية من كل دفعات الفاتورة شاملة السلفة، بترتيب
  // التاريخ/المعرّف — لا من الصفحة الحالية
  const txIds = [...new Set(rows.map((r) => Number(r.TransactionID)).filter((x) => x > 0))];
  const cumulative = new Map();
  if (txIds.length) {
    const hist = await pool.request().query(`
      SELECT PaymentID, TransactionID, Amount FROM Payments
      WHERE TransactionID IN (${txIds.join(',')})
      ORDER BY PaymentDate ASC, PaymentID ASC
    `);
    const running = new Map();
    for (const h of hist.recordset) {
      const key = Number(h.TransactionID);
      const next = money(num(running.get(key)) + num(h.Amount));
      running.set(key, next);
      cumulative.set(Number(h.PaymentID), next);
    }
  }

  const items = rows.map((r) => {
    const { TotalRows, ...row } = r;
    const cumPaid = cumulative.get(Number(r.PaymentID)) ?? num(r.Amount);
    const isAdvance = r.PaymentMethod === 'Advance';
    return {
      ...row,
      ReceiptNumber: generateReceiptNumber(r.PaymentID, r.TransactionType, r.PaymentDate),
      Percentage: num(r.InvoiceGrandTotal) === 0 ? 0 : round1(cumPaid / num(r.InvoiceGrandTotal) * 100),
      CumulativePaid: cumPaid,
      InvoiceRemaining: money(num(r.InvoiceGrandTotal) - num(r.InvoicePaidAmount)),
      PaymentMethodAr: isAdvance ? 'سلفة مطبقة على الفاتورة' : (METHOD_AR[r.PaymentMethod] || r.PaymentMethod || ''),
      IsAdvance: isAdvance,
      IsCancelled: false,
    };
  });
  const partySummary = filter.search && String(filter.search).trim()
    ? await getPartySummary(pool, scope)
    : null;
  return { items, totalCount, page, pageSize, partySummary };
}

// ── الإحصائيات — GetStatsAsync:355 ─────────────────────────────────
// تجميع SQL بنفس نطاق القائمة، بلا تحميل كل الصفوف في الذاكرة
async function getStats(filter = {}, auth = null) {
  const scope = buildScope(filter, auth);
  const pool = await connectDB();
  const totals = await applyInputs(pool.request(), scope.inputs).query(`
    SELECT COUNT(*) AS TotalCount,
      ISNULL(SUM(p.Amount), 0) AS TotalAmount,
      ISNULL(SUM(CASE WHEN CAST(p.PaymentDate AS DATE) = CAST(GETDATE() AS DATE)
        THEN 1 ELSE 0 END), 0) AS TodayCount,
      ISNULL(SUM(CASE WHEN CAST(p.PaymentDate AS DATE) = CAST(GETDATE() AS DATE)
        THEN p.Amount ELSE 0 END), 0) AS TodayAmount,
      ISNULL(SUM(CASE WHEN p.PaymentDate >= DATEFROMPARTS(YEAR(GETDATE()), MONTH(GETDATE()), 1)
        THEN 1 ELSE 0 END), 0) AS MonthCount,
      ISNULL(SUM(CASE WHEN p.PaymentDate >= DATEFROMPARTS(YEAR(GETDATE()), MONTH(GETDATE()), 1)
        THEN p.Amount ELSE 0 END), 0) AS MonthAmount
    ${SCOPE_JOINS}
    WHERE ${scope.where}
  `);
  const byMethod = await applyInputs(pool.request(), scope.inputs).query(`
    SELECT p.PaymentMethod, COUNT(*) AS Count, ISNULL(SUM(p.Amount), 0) AS Total
    ${SCOPE_JOINS}
    WHERE ${scope.where}
    GROUP BY p.PaymentMethod
  `);
  const byBox = await applyInputs(pool.request(), scope.inputs).query(`
    SELECT cash.CashBoxID, cash.CashBoxName,
      COUNT(*) AS Count, ISNULL(SUM(p.Amount), 0) AS Total
    ${SCOPE_JOINS}
    OUTER APPLY (
      SELECT TOP 1 ct.CashBoxID, cb.CashBoxName
      FROM CashboxTransactions ct
      LEFT JOIN CashBoxes cb ON ct.CashBoxID = cb.CashBoxID
      WHERE ct.PaymentID = p.PaymentID
      ORDER BY ct.CashboxTransactionID
    ) cash
    WHERE ${scope.where} AND cash.CashBoxID IS NOT NULL
    GROUP BY cash.CashBoxID, cash.CashBoxName
  `);
  const t = totals.recordset[0] || {};
  return {
    TotalCount: Number(t.TotalCount || 0),
    TotalAmount: money(t.TotalAmount),
    TodayCount: Number(t.TodayCount || 0),
    TodayAmount: money(t.TodayAmount),
    MonthCount: Number(t.MonthCount || 0),
    MonthAmount: money(t.MonthAmount),
    CashBoxesCount: byBox.recordset.length,
    CashBoxBreakdown: byBox.recordset.map((r) => ({
      CashBoxId: r.CashBoxID, CashBoxName: r.CashBoxName,
      Count: Number(r.Count), Total: money(r.Total),
    })),
    MethodBreakdown: byMethod.recordset.map((r) => {
      const key = r.PaymentMethod || 'Other';
      return {
        PaymentMethod: key,
        PaymentMethodAr: METHOD_AR[key] || key,
        Count: Number(r.Count), Total: money(r.Total),
      };
    }),
  };
}

// ── دفعة واحدة + بيانات السند — GetPaymentByIdAsync:253 ────────────
async function getPaymentById(paymentId) {
  const pool = await connectDB();
  const result = await pool.request()
    .input('id', sql.Int, paymentId)
    .query(`
      SELECT
        p.PaymentID, p.PaymentDate, p.Amount, p.PaymentMethod, p.Notes,
        p.CreatedBy, p.CreatedAt,
        t.TransactionID, t.ReferenceNumber AS InvoiceReferenceNumber,
        t.TransactionType, t.GrandTotal AS InvoiceGrandTotal,
        t.PaidAmount AS InvoicePaidAmount, t.PartyID, t.EmpId,
        party.PartyName, party.Phone AS PartyPhone,
        party.Address AS CustomerAddress, party.City AS CustomerCity,
        party.Email AS CustomerEmail,
        CASE WHEN t.TransactionType = 'Purchase' THEN empParty.PartyName ELSE emp.FullName END AS EmpName,
        cash.CashBoxID, cash.CashBoxName
      FROM Payments p
      INNER JOIN Transactions t ON p.TransactionID = t.TransactionID
      LEFT JOIN Parties party ON t.PartyID = party.PartyID
      LEFT JOIN Parties empParty ON t.EmpId = empParty.PartyID
      LEFT JOIN Employees emp ON t.EmpId = emp.EmployeeID
      OUTER APPLY (
        SELECT TOP 1 ct.CashBoxID, cb.CashBoxName
        FROM CashboxTransactions ct
        LEFT JOIN CashBoxes cb ON ct.CashBoxID = cb.CashBoxID
        WHERE ct.PaymentID = p.PaymentID
        ORDER BY ct.CashboxTransactionID
      ) cash
      WHERE p.PaymentID = @id
    `);
  const row = result.recordset[0];
  if (!row) return null;
  return {
    ...row,
    ReceiptNumber: generateReceiptNumber(row.PaymentID, row.TransactionType, row.PaymentDate),
    Percentage: num(row.InvoiceGrandTotal) === 0 ? 0
      : round1(num(row.Amount) / num(row.InvoiceGrandTotal) * 100),
    InvoiceRemaining: money(num(row.InvoiceGrandTotal) - num(row.InvoicePaidAmount)),
    PaymentMethodAr: METHOD_AR[row.PaymentMethod] || row.PaymentMethod || '',
  };
}

// ── سند الدفعة — GetPaymentForReceiptAsync:310 ─────────────────────
async function getReceipt(paymentId) {
  const payment = await getPaymentById(paymentId);
  if (!payment) return null;
  const pool = await connectDB();
  let company = {};
  try {
    const companyResult = await pool.request().query(`
      SELECT TOP 1 CompanyName, Phone1, Phone2, Address, TaxNumber
      FROM CompanyInfo ORDER BY CompanyID
    `);
    company = companyResult.recordset[0] || {};
  } catch (_) { company = {}; }
  const isSale = payment.TransactionType === 'Sale';
  return {
    Payment: payment,
    ReceiptNumber: payment.ReceiptNumber,
    ReceiptType: isSale ? 'Receive' : 'Pay',
    ReceiptTypeAr: isSale ? 'سند قبض' : 'سند صرف',
    CompanyName: company.CompanyName || 'COCOBOLO',
    CompanyPhone: [company.Phone1, company.Phone2].filter(Boolean).join(' - ') || null,
    CompanyAddress: company.Address || null,
    CompanyTaxNumber: company.TaxNumber || null,
    CustomerAddress: payment.CustomerAddress || null,
    CustomerCity: payment.CustomerCity || null,
    CustomerEmail: payment.CustomerEmail || null,
    AmountInWords: convertNumberToArabicWords(payment.Amount),
  };
}

// ── تحليل الشرائح — GetPaymentAnalysisAsync:419 + PaymentTiers ────
const TIER_PERCENTAGES = [70, 20, 10];
const TIER_NAMES = { 1: 'الدفعة الأولى (70%)', 2: 'الدفعة الثانية (20%)', 3: 'الدفعة الثالثة (10%)' };

async function getAnalysis(transactionId, proposedAmount, options = {}) {
  const pool = await connectDB();
  const result = await pool.request()
    .input('id', sql.Int, transactionId)
    .query(`SELECT t.TransactionID, t.ReferenceNumber, t.TransactionType, t.GrandTotal,
              t.PaidAmount, t.InvoiceStatus, t.PartyID, t.EmpId, t.CreatedBy,
              party.PartyName, party.Phone AS PartyPhone,
              CASE WHEN t.TransactionType = 'Purchase' THEN empParty.PartyName ELSE emp.FullName END AS EmpName
            FROM Transactions t
            LEFT JOIN Parties party ON t.PartyID = party.PartyID
            LEFT JOIN Parties empParty ON t.EmpId = empParty.PartyID
            LEFT JOIN Employees emp ON t.EmpId = emp.EmployeeID
            WHERE t.TransactionID = @id`);
  const t = result.recordset[0];
  if (!t) return null;
  const grand = money(t.GrandTotal);
  // في التعديل يُستبعد مبلغ الدفعة المعدَّلة من المدفوع السابق
  let excludedAmount = 0;
  if (options.excludePaymentId) {
    const ex = await pool.request()
      .input('pid', sql.Int, parseInt(options.excludePaymentId, 10))
      .input('tid', sql.Int, transactionId)
      .query(`SELECT Amount FROM Payments WHERE PaymentID = @pid AND TransactionID = @tid`);
    excludedAmount = money(ex.recordset[0]?.Amount || 0);
  }
  const paidBefore = Math.max(0, money(t.PaidAmount - excludedAmount));
  const remaining = Math.max(0, money(grand - paidBefore));

  const tiers = [];
  let cumulativePaid = 0;
  for (let i = 0; i < TIER_PERCENTAGES.length; i++) {
    const pct = TIER_PERCENTAGES[i];
    // مجموع الشرائح يساوي الإجمالي بلا فرق قروش: الأخيرة هي الباقي
    const tierAmount = i === TIER_PERCENTAGES.length - 1
      ? money(grand - tiers.reduce((sum, tier) => sum + tier.Amount, 0))
      : money(grand * (pct / 100));
    const tierPaid = Math.max(0, Math.min(tierAmount, money(paidBefore - cumulativePaid)));
    cumulativePaid = money(cumulativePaid + tierPaid);
    tiers.push({
      TierNumber: i + 1,
      TierName: TIER_NAMES[i + 1],
      Percentage: pct,
      Amount: tierAmount,
      AmountPaid: money(tierPaid),
      AmountRemaining: Math.max(0, money(tierAmount - tierPaid)),
      CompletionPercentage: tierAmount === 0 ? 100 : round1(tierPaid / tierAmount * 100),
      Status: tierPaid >= tierAmount ? 'Paid' : tierPaid > 0 ? 'Partial' : 'Pending',
    });
  }

  const dto = {
    TransactionId: t.TransactionID,
    ReferenceNumber: t.ReferenceNumber,
    GrandTotal: grand,
    PaidBefore: paidBefore,
    Remaining: remaining,
    PaidPercentage: grand === 0 ? 0 : round1(paidBefore / grand * 100),
    Tiers: tiers,
    CurrentPaymentAnalysis: null,
  };

  const amount = proposedAmount == null || proposedAmount === '' ? null : money(proposedAmount);
  if (amount != null && amount > 0) {
    const analysis = {
      EnteredAmount: amount,
      PercentageOfInvoice: grand === 0 ? 0 : round1(amount / grand * 100),
      Description: '',
      Allocations: [],
    };
    let remainingToAllocate = amount;
    for (const tier of tiers) {
      if (remainingToAllocate <= 0) break;
      const tierRemaining = tier.AmountRemaining;
      if (tierRemaining <= 0) continue;
      const allocated = Math.min(tierRemaining, remainingToAllocate);
      const newRemaining = money(tierRemaining - allocated);
      analysis.Allocations.push({
        TierNumber: tier.TierNumber,
        TierName: tier.TierName,
        AmountAllocated: money(allocated),
        RemainingInTier: newRemaining,
        Note: newRemaining === 0
          ? 'ستكتمل هذه الشريحة'
          : `سيتبقى ${formatN2(newRemaining)} ج من هذه الشريحة`,
      });
      remainingToAllocate = money(remainingToAllocate - allocated);
    }
    if (amount > remaining) {
      analysis.Description = `المبلغ (${formatN2(amount)}) أكبر من المتبقي (${formatN2(remaining)})`;
    } else if (amount === remaining) {
      analysis.Description = ' ستسدد الفاتورة بالكامل بهذه الدفعة';
    } else {
      const newPaid = money(paidBefore + amount);
      const newRemain = money(grand - newPaid);
      const newPct = grand === 0 ? 0 : round1(newPaid / grand * 100);
      analysis.Description = `بعد الدفعة: المسدد ${formatN2(newPaid)} ج (${newPct}%) | المتبقي ${formatN2(newRemain)} ج`;
    }
    dto.CurrentPaymentAnalysis = analysis;
  }
  // سياق نموذج الإضافة/التعديل: ملخص الفاتورة والطرف ورصيده
  // وسجل الدفعات السابقة مستبعدًا Advance كما في الويب
  dto.TransactionType = t.TransactionType;
  dto.InvoiceStatus = t.InvoiceStatus;
  dto.PartyID = t.PartyID;
  dto.PartyName = t.PartyName;
  dto.PartyPhone = t.PartyPhone;
  dto.EmpName = t.EmpName;
  dto.CreatedBy = t.CreatedBy;
  const balanceRes = await pool.request()
    .input('partyId', sql.Int, t.PartyID)
    .input('type', sql.VarChar(20), t.TransactionType)
    .query(`SELECT ISNULL(SUM(GrandTotal - PaidAmount), 0) AS Balance
            FROM Transactions
            WHERE PartyID = @partyId AND TransactionType = @type
              AND InvoiceStatus <> 'Cancelled' AND GrandTotal > PaidAmount`);
  dto.PartyBalance = money(balanceRes.recordset[0]?.Balance || 0);
  const prevRes = await pool.request()
    .input('id', sql.Int, transactionId)
    .query(`SELECT p.PaymentID, p.PaymentDate, p.Amount, p.PaymentMethod,
              p.Notes, p.CreatedBy, cash.CashBoxName
            FROM Payments p
            OUTER APPLY (
              SELECT TOP 1 cb.CashBoxName FROM CashboxTransactions ct
              LEFT JOIN CashBoxes cb ON ct.CashBoxID = cb.CashBoxID
              WHERE ct.PaymentID = p.PaymentID ORDER BY ct.CashboxTransactionID
            ) cash
            WHERE p.TransactionID = @id AND p.PaymentMethod <> 'Advance'
            ORDER BY p.PaymentDate DESC, p.PaymentID DESC`);
  dto.PreviousPayments = prevRes.recordset.map((r) => ({
    ...r,
    ReceiptNumber: generateReceiptNumber(r.PaymentID, t.TransactionType, r.PaymentDate),
    PaymentMethodAr: METHOD_AR[r.PaymentMethod] || r.PaymentMethod || '',
  }));
  return dto;
}


// ── منتقي خزينة المدفوعات الضيق ────────────────────────────────────
// نشطة فقط: المعرف والاسم والفرع وعلامة الافتراضية — بلا أرصدة
// أو إجماليات قبض وصرف. البوابة في المسارات.
async function getCashboxPicker() {
  const pool = await connectDB();
  const result = await pool.request().query(`
    SELECT c.CashBoxID, c.CashBoxName, c.BranchID,
      b.BranchNameAr AS BranchName, c.IsDefault
    FROM CashBoxes c
    LEFT JOIN Branches b ON b.BranchID = c.BranchID
    WHERE ISNULL(c.IsActive, 1) = 1
    ORDER BY ISNULL(c.IsDefault, 0) DESC, ISNULL(b.BranchNameAr, ''), c.CashBoxName
  `);
  return result.recordset.map((r) => ({
    CashBoxID: r.CashBoxID,
    CashBoxName: r.CashBoxName,
    BranchID: r.BranchID,
    BranchName: r.BranchName,
    IsDefault: r.IsDefault === true || r.IsDefault === 1,
  }));
}

// ── بحث فواتير نموذج الإضافة ───────────────────────────────────────
// نوع التبويب فقط، غير ملغاة وبها متبقٍ، بحث برقم الفاتورة أو
// الطرف أو هاتفه أو العميل المرتبط في الشراء، 20 نتيجة كحد أقصى،
// وبنطاق حماية فواتير AccountManager نفسه.
async function searchInvoicesForPayment(filter = {}, auth = null) {
  const transactionType = filter.type === 'Purchase' ? 'Purchase' : 'Sale';
  const pool = await connectDB();
  const request = pool.request();
  request.input('type', sql.VarChar(20), transactionType);
  const clauses = [
    `t.TransactionType = @type`,
    `t.InvoiceStatus <> 'Cancelled'`,
    `t.GrandTotal > t.PaidAmount`,
  ];
  if (filter.search && String(filter.search).trim()) {
    request.input('search', sql.NVarChar(200), likePattern(String(filter.search).trim()));
    clauses.push(`(
      ${normSql('t.ReferenceNumber')} LIKE @search
      OR ${normSql('party.PartyName')} LIKE @search OR ${normSql('party.Phone')} LIKE @search OR ${normSql('party.Phone2')} LIKE @search
      OR (t.TransactionType = 'Purchase' AND ${normSql('empParty.PartyName')} LIKE @search)
    )`);
  }
  if (!policies.invoices.canSeeProtectedAccountManagerInvoices(auth)) {
    clauses.push(`NOT (t.TransactionType = 'Sale' AND t.CreatedBy IN
      (SELECT Username FROM Users WHERE Role = N'AccountManager'))`);
  }
  const result = await request.query(`
    SELECT TOP 20
      t.TransactionID, t.ReferenceNumber, t.TransactionType,
      t.GrandTotal, t.PaidAmount, t.InvoiceStatus, t.PartyID, t.EmpId,
      party.PartyName, party.Phone AS PartyPhone,
      CASE WHEN t.TransactionType = 'Purchase' THEN empParty.PartyName ELSE emp.FullName END AS EmpName
    FROM Transactions t
    LEFT JOIN Parties party ON t.PartyID = party.PartyID
    LEFT JOIN Parties empParty ON t.EmpId = empParty.PartyID
    LEFT JOIN Employees emp ON t.EmpId = emp.EmployeeID
    WHERE ${clauses.join(' AND ')}
    ORDER BY t.TransactionID DESC
  `);
  return result.recordset.map((r) => ({
    ...r,
    Remaining: money(num(r.GrandTotal) - num(r.PaidAmount)),
  }));
}

// تحذير غير مانع: دفعة بنفس المبلغ للفاتورة في اليوم نفسه
async function findSameDayDuplicate(transactionId, amount, date, excludePaymentId) {
  const pool = await connectDB();
  const request = pool.request()
    .input('tid', sql.Int, transactionId)
    .input('amount', sql.Decimal(18, 2), money(amount))
    .input('day', sql.Date, date ? new Date(date) : new Date());
  let exclude = '';
  if (excludePaymentId) {
    request.input('excludeId', sql.Int, parseInt(excludePaymentId, 10));
    exclude = 'AND PaymentID <> @excludeId';
  }
  const result = await request.query(`
    SELECT TOP 1 PaymentID, PaymentDate, Amount, PaymentMethod, CreatedBy
    FROM Payments
    WHERE TransactionID = @tid AND Amount = @amount
      AND CAST(PaymentDate AS DATE) = @day
      AND PaymentMethod <> 'Advance' ${exclude}
    ORDER BY PaymentID DESC
  `);
  return result.recordset[0] || null;
}

// ── إلغاء دفعة — CancelPaymentAsync:796 ────────────────────────────
// حذف فعلي للدفعة وحركات خزينتها + إعادة حساب PaidAmount/الحالة،
// في معاملة واحدة، مع سجل تدقيق يحمل السبب (Audit_Log).
async function cancelPayment(paymentId, reason, username) {
  const pool = await connectDB();
  const transaction = new sql.Transaction(pool);
  try {
    await transaction.begin();
    const payRes = await transaction.request()
      .input('id', sql.Int, paymentId)
      .query(`SELECT PaymentID, TransactionID, Amount, PaymentMethod, PaymentDate, Notes, CreatedBy
              FROM Payments WITH (UPDLOCK, HOLDLOCK) WHERE PaymentID = @id`);
    const payment = payRes.recordset[0];
    if (!payment) throw notFoundError('الدفعة غير موجودة.');
    // دفعة السلفة لا تُلغى من مسار الدفعات — فكّها يكون بإلغاء
    // الفاتورة أو من إدارة سلف العميل قبل تطبيقها
    if (payment.PaymentMethod === 'Advance') {
      throw badRequest('لا يمكن إلغاء دفعة سلفة مطبقة على فاتورة من مسار الدفعات.');
    }

    const invRes = await transaction.request()
      .input('id', sql.Int, payment.TransactionID)
      .query(`SELECT TransactionID, ReferenceNumber, GrandTotal, PaidAmount, InvoiceStatus
              FROM Transactions WITH (UPDLOCK, HOLDLOCK) WHERE TransactionID = @id`);
    const invoice = invRes.recordset[0];
    if (!invoice) throw notFoundError('الفاتورة المرتبطة غير موجودة.');
    if (invoice.InvoiceStatus === 'Cancelled') {
      throw badRequest('لا يمكن إلغاء دفعة لفاتورة ملغية.');
    }

    const newPaid = Math.max(0, money(num(invoice.PaidAmount) - num(payment.Amount)));
    await transaction.request()
      .input('paymentId', sql.Int, paymentId)
      .query(`DELETE FROM CashboxTransactions WHERE PaymentID = @paymentId`);
    await transaction.request()
      .input('paymentId', sql.Int, paymentId)
      .query(`DELETE FROM Payments WHERE PaymentID = @paymentId`);
    await transaction.request()
      .input('id', sql.Int, invoice.TransactionID)
      .input('paidAmount', sql.Decimal(18, 2), newPaid)
      .input('status', sql.NVarChar(20), computeInvoiceStatus(num(invoice.GrandTotal), newPaid))
      .query(`UPDATE Transactions SET PaidAmount = @paidAmount, InvoiceStatus = @status WHERE TransactionID = @id`);

    await auditTx(transaction, {
      tableName: 'Payments',
      actionType: 'Cancel',
      primaryKey: paymentId,
      oldData: payment,
      newData: { Reason: reason },
      username,
    });
    await transaction.commit();
    return {
      paymentId, newPaidAmount: newPaid,
      transactionId: invoice.TransactionID,
      referenceNumber: invoice.ReferenceNumber,
      amount: money(payment.Amount),
    };
  } catch (err) {
    try { await transaction.rollback(); } catch (_) { /* تجاهل */ }
    throw err;
  }
}

// ── تعديل دفعة — UpdatePaymentAsync:906 ────────────────────────────
// الحد = المتبقي الحالي + مبلغ الدفعة القديمة؛ حركة الخزينة القائمة
// تُحدَّث في مكانها (مبلغ/خزينة/ملاحظة) ولا تُستبدل؛ رفض على الملغاة.
async function updatePayment(paymentId, data, username) {
  const amount = money(data.amount);
  if (!(amount > 0)) throw badRequest('المبلغ يجب أن يكون أكبر من صفر.');
  if (!data.cashBoxId) throw badRequest('يرجى اختيار الخزينة.');
  const method = data.paymentMethod == null || data.paymentMethod === ''
    ? null : String(data.paymentMethod);
  let paymentDate = null;
  if (data.paymentDate) {
    paymentDate = new Date(data.paymentDate);
    if (Number.isNaN(paymentDate.getTime())) throw badRequest('تاريخ الدفعة غير صالح.');
    if (paymentDate.getTime() > Date.now() + 60000) {
      throw badRequest('تاريخ ووقت الدفعة لا يتجاوزان اليوم.');
    }
  }
  if (method != null && !SELECTABLE_METHODS.includes(method)) {
    throw badRequest('طريقة الدفع غير صالحة.');
  }

  const pool = await connectDB();
  const transaction = new sql.Transaction(pool);
  try {
    await transaction.begin();
    const payRes = await transaction.request()
      .input('id', sql.Int, paymentId)
      .query(`SELECT PaymentID, TransactionID, Amount, PaymentMethod, PaymentDate, Notes
              FROM Payments WITH (UPDLOCK, HOLDLOCK) WHERE PaymentID = @id`);
    const payment = payRes.recordset[0];
    if (!payment) throw notFoundError('الدفعة غير موجودة.');
    if (payment.PaymentMethod === 'Advance') {
      throw badRequest('لا يمكن تعديل دفعة سلفة مطبقة على فاتورة من مسار الدفعات.');
    }

    const invRes = await transaction.request()
      .input('id', sql.Int, payment.TransactionID)
      .query(`SELECT TransactionID, ReferenceNumber, TransactionType, GrandTotal, PaidAmount, InvoiceStatus
              FROM Transactions WITH (UPDLOCK, HOLDLOCK) WHERE TransactionID = @id`);
    const invoice = invRes.recordset[0];
    if (!invoice) throw notFoundError('الفاتورة المرتبطة غير موجودة.');
    if (invoice.InvoiceStatus === 'Cancelled') {
      throw badRequest('لا يمكن تعديل دفعة لفاتورة ملغية.');
    }

    const maxAmount = money(num(invoice.GrandTotal) - num(invoice.PaidAmount) + num(payment.Amount));
    if (amount > maxAmount) {
      throw badRequest(`المبلغ (${formatN2(amount)}) أكبر من المسموح (${formatN2(maxAmount)}).`);
    }

    // الخزينة نشطة وداخل النطاق — تحقق خادمي عند الحفظ
    const boxRes = await transaction.request()
      .input('cashBoxId', sql.Int, data.cashBoxId)
      .query(`SELECT CashBoxID, IsActive FROM CashBoxes WHERE CashBoxID = @cashBoxId`);
    const box = boxRes.recordset[0];
    if (!box) throw badRequest('الخزينة المختارة غير موجودة.');
    if (box.IsActive === false || box.IsActive === 0) {
      throw badRequest('الخزينة المختارة غير نشطة. اختر خزينة نشطة.');
    }
    // حركة الخزينة المرتبطة بالدفعة نفسها يجب أن توجد — لا تعديل صامت
    const moveRes = await transaction.request()
      .input('paymentId', sql.Int, paymentId)
      .query(`SELECT CashboxTransactionID, CashBoxID FROM CashboxTransactions
              WHERE PaymentID = @paymentId ORDER BY CashboxTransactionID`);
    if (!moveRes.recordset.length) {
      throw badRequest('لا توجد حركة خزينة مرتبطة بهذه الدفعة، فلا يمكن تعديلها. راجع مدير النظام.');
    }
    if (moveRes.recordset.length > 1) {
      throw badRequest('لهذه الدفعة أكثر من حركة خزينة مرتبطة، فلا يمكن تعديلها تلقائيًا. راجع مدير النظام.');
    }
    const finalMethod = method != null ? method : (payment.PaymentMethod || 'Cash');
    const finalDate = paymentDate || payment.PaymentDate;
    const finalNotes = data.notes !== undefined ? (data.notes || null) : payment.Notes;

    await transaction.request()
      .input('paymentId', sql.Int, paymentId)
      .input('amount', sql.Decimal(18, 2), amount)
      .input('paymentMethod', sql.NVarChar(50), finalMethod)
      .input('notes', sql.NVarChar(sql.MAX), finalNotes)
      .input('paymentDate', sql.DateTime, finalDate)
      .input('username', sql.NVarChar(50), username)
      .query(`
        UPDATE Payments
        SET Amount = @amount, PaymentMethod = @paymentMethod, Notes = @notes,
            PaymentDate = @paymentDate,
            LastModifiedBy = @username, LastModifiedAt = GETDATE()
        WHERE PaymentID = @paymentId
      `);

    // حركة الخزينة القائمة في مكانها — بلا حذف ولا إنشاء (بلازور: انعدامها
    // لا يُنشئ بديلًا).
    await transaction.request()
      .input('paymentId', sql.Int, paymentId)
      .input('cashBoxId', sql.Int, data.cashBoxId)
      .input('amount', sql.Decimal(18, 2), amount)
      .input('notes', sql.NVarChar(500), finalNotes)
      .input('paymentDate', sql.DateTime, finalDate)
      .input('username', sql.NVarChar(50), username)
      .query(`
        UPDATE CashboxTransactions
        SET CashBoxID = @cashBoxId, Amount = @amount, Notes = @notes,
            TransactionDate = @paymentDate
        WHERE PaymentID = @paymentId
      `);

    const newPaid = money(num(invoice.PaidAmount) - num(payment.Amount) + amount);
    await transaction.request()
      .input('id', sql.Int, invoice.TransactionID)
      .input('paidAmount', sql.Decimal(18, 2), newPaid)
      .input('status', sql.NVarChar(20), computeInvoiceStatus(num(invoice.GrandTotal), newPaid))
      .query(`UPDATE Transactions SET PaidAmount = @paidAmount, InvoiceStatus = @status WHERE TransactionID = @id`);

    await auditTx(transaction, {
      tableName: 'Payments',
      actionType: 'Update',
      primaryKey: paymentId,
      oldData: { Amount: payment.Amount, PaymentMethod: payment.PaymentMethod, PaymentDate: payment.PaymentDate, Notes: payment.Notes },
      newData: { Amount: amount, PaymentMethod: finalMethod, PaymentDate: finalDate, CashBoxID: data.cashBoxId, Notes: finalNotes },
      username,
    });
    await transaction.commit();
    return { paymentId, newPaidAmount: newPaid };
  } catch (err) {
    try { await transaction.rollback(); } catch (_) { /* تجاهل */ }
    throw err;
  }
}

// ── تحصيلات مستحقة — فواتير عليها متبقٍ مرتبة بالأقرب استحقاقًا ──
async function getDueCollections(filter = {}, auth = null) {
  const type = filter.type === 'Purchase' ? 'Purchase' : 'Sale';
  const pool = await connectDB();
  const request = pool.request();
  request.input('type', sql.VarChar(20), type);
  const clauses = [
    `t.TransactionType = @type`,
    `t.InvoiceStatus <> 'Cancelled'`,
    `t.GrandTotal > t.PaidAmount`,
  ];
  if (filter.search && String(filter.search).trim()) {
    request.input('search', sql.NVarChar(200), likePattern(String(filter.search).trim()));
    clauses.push(`(${normSql('t.ReferenceNumber')} LIKE @search
      OR ${normSql('party.PartyName')} LIKE @search
      OR ${normSql('party.Phone')} LIKE @search)`);
  }
  if (!policies.invoices.canSeeProtectedAccountManagerInvoices(auth)) {
    clauses.push(`NOT (t.TransactionType = 'Sale' AND t.CreatedBy IN
      (SELECT Username FROM Users WHERE Role = N'AccountManager'))`);
  }
  const result = await request.query(`
    SELECT TOP 100
      t.TransactionID, t.ReferenceNumber, t.TransactionType,
      t.TransactionDate, t.DueDate, t.GrandTotal, t.PaidAmount,
      t.InvoiceStatus, t.PartyID,
      party.PartyName, party.Phone AS PartyPhone, party.Phone2 AS PartyPhone2,
      DATEDIFF(DAY, CAST(GETDATE() AS DATE), CAST(t.DueDate AS DATE)) AS DaysToDue
    FROM Transactions t
    LEFT JOIN Parties party ON t.PartyID = party.PartyID
    WHERE ${clauses.join(' AND ')}
    ORDER BY CASE WHEN t.DueDate IS NULL THEN 1 ELSE 0 END,
      t.DueDate ASC, t.TransactionDate ASC, t.TransactionID ASC
  `);
  const items = result.recordset.map((r) => ({
    ...r,
    GrandTotal: money(r.GrandTotal),
    PaidAmount: money(r.PaidAmount),
    Remaining: money(num(r.GrandTotal) - num(r.PaidAmount)),
    IsOverdue: r.DaysToDue != null && Number(r.DaysToDue) < 0,
  }));
  return {
    items,
    totalRemaining: money(items.reduce((a, i) => a + i.Remaining, 0)),
    overdueCount: items.filter((i) => i.IsOverdue).length,
  };
}

// ── وعود الدفع — جدول جديد بسكريبت scripts/payment-promises.sql ──
// لا إنشاء وقت التشغيل (قاعدة بيومى): غياب الجدول رد عام بلا اسم جدول.
const PROMISE_STATUSES = ['Pending', 'Fulfilled', 'Cancelled'];
async function promisesTableExists(pool) {
  const r = await pool.request().query(
    `SELECT CASE WHEN OBJECT_ID(N'dbo.PaymentPromises', N'U') IS NULL THEN 0 ELSE 1 END AS ok`,
  );
  return Number(r.recordset[0]?.ok || 0) === 1;
}
function promiseNotEnabled() {
  return Object.assign(new Error('وعود الدفع غير مفعّلة بعد.'), { statusCode: 503 });
}
function mapPromise(r) {
  const due = r.PromiseDate ? new Date(r.PromiseDate) : null;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const dueDay = due ? new Date(due) : null;
  if (dueDay) dueDay.setHours(0, 0, 0, 0);
  const days = dueDay ? Math.round((dueDay - today) / 86400000) : null;
  return {
    ...r,
    Amount: money(r.Amount),
    Remaining: money(num(r.GrandTotal) - num(r.PaidAmount)),
    DaysToPromise: days,
    IsOverdue: r.Status === 'Pending' && days != null && days < 0,
    IsDueToday: r.Status === 'Pending' && days === 0,
  };
}
async function getPromises(filter = {}, auth = null) {
  const pool = await connectDB();
  if (!(await promisesTableExists(pool))) throw promiseNotEnabled();
  const type = filter.type === 'Purchase' ? 'Purchase' : 'Sale';
  const request = pool.request();
  request.input('type', sql.VarChar(20), type);
  const clauses = [`t.TransactionType = @type`];
  if (filter.status && PROMISE_STATUSES.includes(String(filter.status))) {
    request.input('status', sql.VarChar(20), String(filter.status));
    clauses.push('pp.Status = @status');
  } else if (filter.status) {
    throw badRequest('حالة الوعد غير صالحة.');
  }
  if (filter.transactionId) {
    const tid = parseInt(filter.transactionId, 10);
    if (!tid) throw badRequest('قيمة فلتر غير صالحة.');
    request.input('transactionId', sql.Int, tid);
    clauses.push('pp.TransactionID = @transactionId');
  }
  if (!policies.invoices.canSeeProtectedAccountManagerInvoices(auth)) {
    clauses.push(`NOT (t.TransactionType = 'Sale' AND t.CreatedBy IN
      (SELECT Username FROM Users WHERE Role = N'AccountManager'))`);
  }
  const result = await request.query(`
    SELECT TOP 200
      pp.PromiseID, pp.TransactionID, pp.PromiseDate, pp.Amount,
      pp.Status, pp.Notes, pp.CreatedBy, pp.CreatedAt,
      pp.UpdatedBy, pp.UpdatedAt,
      t.ReferenceNumber, t.TransactionType, t.GrandTotal, t.PaidAmount,
      t.PartyID, party.PartyName, party.Phone AS PartyPhone
    FROM dbo.PaymentPromises pp
    INNER JOIN Transactions t ON pp.TransactionID = t.TransactionID
    LEFT JOIN Parties party ON t.PartyID = party.PartyID
    WHERE ${clauses.join(' AND ')}
    ORDER BY CASE WHEN pp.Status = 'Pending' THEN 0 ELSE 1 END,
      pp.PromiseDate ASC, pp.PromiseID DESC
  `);
  const items = result.recordset.map(mapPromise);
  return {
    items,
    overdueCount: items.filter((i) => i.IsOverdue).length,
    dueTodayCount: items.filter((i) => i.IsDueToday).length,
  };
}
async function createPromise(body = {}, username) {
  const pool = await connectDB();
  if (!(await promisesTableExists(pool))) throw promiseNotEnabled();
  const transactionId = parseInt(body.transactionId, 10);
  const amount = money(body.amount);
  const when = body.promiseDate ? new Date(body.promiseDate) : null;
  if (!transactionId) throw badRequest('يرجى اختيار الفاتورة.');
  if (!(amount > 0)) throw badRequest('مبلغ الوعد يجب أن يكون أكبر من صفر.');
  if (!when || Number.isNaN(when.getTime())) throw badRequest('تاريخ الوعد غير صالح.');
  const inv = await pool.request().input('id', sql.Int, transactionId).query(
    `SELECT TransactionType, InvoiceStatus, GrandTotal, PaidAmount, CreatedBy
     FROM Transactions WHERE TransactionID = @id`,
  );
  const invoice = inv.recordset[0];
  if (!invoice) throw notFoundError('الفاتورة غير موجودة.');
  if (invoice.InvoiceStatus === 'Cancelled') throw badRequest('لا وعد دفع على فاتورة ملغاة.');
  const remaining = money(num(invoice.GrandTotal) - num(invoice.PaidAmount));
  if (remaining <= 0) throw badRequest('الفاتورة مسددة بالكامل.');
  if (amount > remaining) throw badRequest('مبلغ الوعد أكبر من المتبقي على الفاتورة.');
  const result = await pool.request()
    .input('transactionId', sql.Int, transactionId)
    .input('promiseDate', sql.Date, when)
    .input('amount', sql.Decimal(18, 2), amount)
    .input('notes', sql.NVarChar(500), body.notes ? String(body.notes).slice(0, 500) : null)
    .input('createdBy', sql.NVarChar(100), username || null)
    .query(`
      INSERT INTO dbo.PaymentPromises
        (TransactionID, PromiseDate, Amount, Status, Notes, CreatedBy)
      OUTPUT INSERTED.PromiseID
      VALUES (@transactionId, @promiseDate, @amount, 'Pending', @notes, @createdBy)
    `);
  return { promiseId: result.recordset[0].PromiseID, invoice };
}
async function getPromiseInvoiceType(promiseId) {
  const pool = await connectDB();
  if (!(await promisesTableExists(pool))) throw promiseNotEnabled();
  const result = await pool.request().input('id', sql.Int, promiseId).query(`
    SELECT t.TransactionType, t.CreatedBy
    FROM dbo.PaymentPromises pp
    INNER JOIN Transactions t ON pp.TransactionID = t.TransactionID
    WHERE pp.PromiseID = @id
  `);
  return result.recordset[0] || null;
}
async function updatePromise(promiseId, body = {}, username) {
  const pool = await connectDB();
  if (!(await promisesTableExists(pool))) throw promiseNotEnabled();
  const sets = ['UpdatedBy = @updatedBy', 'UpdatedAt = GETDATE()'];
  const request = pool.request()
    .input('id', sql.Int, promiseId)
    .input('updatedBy', sql.NVarChar(100), username || null);
  if (body.status != null) {
    if (!PROMISE_STATUSES.includes(String(body.status))) throw badRequest('حالة الوعد غير صالحة.');
    request.input('status', sql.VarChar(20), String(body.status));
    sets.push('Status = @status');
  }
  if (body.promiseDate != null) {
    const when = new Date(body.promiseDate);
    if (Number.isNaN(when.getTime())) throw badRequest('تاريخ الوعد غير صالح.');
    request.input('promiseDate', sql.Date, when);
    sets.push('PromiseDate = @promiseDate');
  }
  if (body.amount != null) {
    const amount = money(body.amount);
    if (!(amount > 0)) throw badRequest('مبلغ الوعد يجب أن يكون أكبر من صفر.');
    request.input('amount', sql.Decimal(18, 2), amount);
    sets.push('Amount = @amount');
  }
  if (body.notes !== undefined) {
    request.input('notes', sql.NVarChar(500), body.notes ? String(body.notes).slice(0, 500) : null);
    sets.push('Notes = @notes');
  }
  const result = await request.query(
    `UPDATE dbo.PaymentPromises SET ${sets.join(', ')} WHERE PromiseID = @id`,
  );
  if (!result.rowsAffected[0]) throw notFoundError('الوعد غير موجود.');
  return { promiseId };
}

// ── كشف حساب طرف — فواتيره ودفعاته ومتبقيه لنوع واحد ─────────────
async function getPartyStatement(filter = {}, auth = null) {
  const partyId = parseInt(filter.partyId, 10);
  if (!partyId) throw badRequest('يرجى اختيار الطرف.');
  const type = filter.type === 'Purchase' ? 'Purchase' : 'Sale';
  const pool = await connectDB();
  const partyRes = await pool.request().input('partyId', sql.Int, partyId).query(
    `SELECT PartyID, PartyName, Phone, Phone2, City, Email
     FROM Parties WHERE PartyID = @partyId`,
  );
  const party = partyRes.recordset[0];
  if (!party) throw notFoundError('الطرف غير موجود.');
  const protectedClause = policies.invoices.canSeeProtectedAccountManagerInvoices(auth)
    ? ''
    : `AND NOT (t.TransactionType = 'Sale' AND t.CreatedBy IN
        (SELECT Username FROM Users WHERE Role = N'AccountManager'))`;
  const invRes = await pool.request()
    .input('partyId', sql.Int, partyId)
    .input('type', sql.VarChar(20), type)
    .query(`
      SELECT t.TransactionID, t.ReferenceNumber, t.TransactionDate, t.DueDate,
        t.GrandTotal, t.PaidAmount, t.InvoiceStatus
      FROM Transactions t
      WHERE t.PartyID = @partyId AND t.TransactionType = @type
        AND t.InvoiceStatus <> 'Cancelled' ${protectedClause}
      ORDER BY t.TransactionDate ASC, t.TransactionID ASC
    `);
  const payRes = await pool.request()
    .input('partyId', sql.Int, partyId)
    .input('type', sql.VarChar(20), type)
    .query(`
      SELECT p.PaymentID, p.PaymentDate, p.Amount, p.PaymentMethod,
        p.CreatedBy, t.TransactionID, t.ReferenceNumber, t.TransactionType
      FROM Payments p
      INNER JOIN Transactions t ON p.TransactionID = t.TransactionID
      WHERE t.PartyID = @partyId AND t.TransactionType = @type
        AND t.InvoiceStatus <> 'Cancelled' ${protectedClause}
      ORDER BY p.PaymentDate ASC, p.PaymentID ASC
    `);
  const invoices = invRes.recordset.map((r) => ({
    ...r,
    GrandTotal: money(r.GrandTotal),
    PaidAmount: money(r.PaidAmount),
    Remaining: money(num(r.GrandTotal) - num(r.PaidAmount)),
  }));
  const payments = payRes.recordset.map((r) => ({
    ...r,
    Amount: money(r.Amount),
    ReceiptNumber: generateReceiptNumber(r.PaymentID, r.TransactionType, r.PaymentDate),
    PaymentMethodAr: r.PaymentMethod === 'Advance'
      ? 'سلفة مطبقة على الفاتورة' : (METHOD_AR[r.PaymentMethod] || r.PaymentMethod || ''),
  }));
  const grandTotal = money(invoices.reduce((a, i) => a + i.GrandTotal, 0));
  const paidAmount = money(invoices.reduce((a, i) => a + i.PaidAmount, 0));
  return {
    party,
    type,
    invoices,
    payments,
    totals: {
      invoiceCount: invoices.length,
      paymentCount: payments.length,
      grandTotal,
      paidAmount,
      remaining: money(grandTotal - paidAmount),
    },
  };
}


module.exports = {
  SELECTABLE_METHODS,
  METHOD_AR,
  generateReceiptNumber,
  convertNumberToArabicWords,
  convertIntegerToWords,
  getTransactionType,
  getPaymentInvoiceType,
  isPurchaseType,
  getPayments,
  getStats,
  getPaymentById,
  getReceipt,
  getAnalysis,
  getCashboxPicker,
  searchInvoicesForPayment,
  findSameDayDuplicate,
  cancelPayment,
  updatePayment,
  getDueCollections,
  getPromises,
  createPromise,
  getPromiseInvoiceType,
  updatePromise,
  getPartyStatement,
  // للاختبارات النقية
  buildScope,
  money,
};
