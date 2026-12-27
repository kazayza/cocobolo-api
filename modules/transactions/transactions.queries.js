const { sql, connectDB } = require('../../core/database');
const { normSql, likePattern } = require('../../shared/arabic-search');
const notificationsQueries = require('../notifications/notifications.queries');
const invoiceNotifications = require('./invoice-notifications');
const invoicePolicy = require('../../shared/authorization.policy').invoices;
const { normalizeLineDate } = require('../../shared/delivery-dates');


async function getInvoiceCostMap(pool, transactionIds) {
  const ids = [...new Set(transactionIds.map(Number).filter((id) => id > 0))];
  if (!ids.length) return new Map();
  const request = pool.request();
  const params = ids.map((id, index) => {
    request.input(`costId${index}`, sql.Int, id);
    return `@costId${index}`;
  });
  const result = await request.query(`
    SELECT td.TransactionID,
      SUM(td.Quantity * CASE
        WHEN td.SelectedAlternativeID IS NOT NULL AND ISNULL(td.PricingTier, 'Premium') = 'CClass'
          THEN ISNULL(a.PurchasePriceCClass, 0)
        WHEN td.SelectedAlternativeID IS NOT NULL AND ISNULL(td.PricingTier, 'Premium') = 'Elite'
          THEN COALESCE(a.PurchasePriceElite, a.PurchasePricePremium, 0)
        WHEN td.SelectedAlternativeID IS NOT NULL
          THEN ISNULL(a.PurchasePricePremium, 0)
        WHEN ISNULL(td.PricingTier, 'Premium') = 'CClass'
          THEN ISNULL(p.PurchasePriceCClass, 0)
        WHEN ISNULL(td.PricingTier, 'Premium') = 'Elite'
          THEN COALESCE(p.PurchasePriceElite, p.PurchasePrice, 0)
        ELSE ISNULL(p.PurchasePrice, 0)
      END) AS TotalCost
    FROM TransactionDetails td
    INNER JOIN Products p ON td.ProductID = p.ProductID
    LEFT JOIN ProductFactoryAlternatives a ON td.SelectedAlternativeID = a.AlternativeID
    WHERE td.TransactionID IN (${params.join(',')})
    GROUP BY td.TransactionID
  `);
  return new Map(result.recordset.map((row) => [Number(row.TransactionID), Number(row.TotalCost || 0)]));
}

// جلب كل الفواتير
async function getAllTransactions({
  type = null,
  startDate = null,
  endDate = null,
  partyId = null,
  search = null,
  status = null,
  hasRemaining = null,
  overdue = false,
  page = 1,
  limit = 20,
  excludeProtectedAccountManagerSales = false,
  includeProfit = false,
}) {
  const pool = await connectDB();
  const request = pool.request();

  // ── بناء الفلاتر ─────────────────────────────────────
  let where = ' WHERE 1=1';

  if (type) {
    where += ` AND t.TransactionType = @type`;
    request.input('type', sql.VarChar(20), type);
  }
  if (excludeProtectedAccountManagerSales) {
    where += ` AND NOT (
      t.TransactionType = 'Sale' AND EXISTS (
        SELECT 1 FROM Users protectedCreator
        WHERE protectedCreator.Username = t.CreatedBy
          AND protectedCreator.Role = N'AccountManager'
      )
    )`;
  }
  if (startDate) {
    where += ` AND CAST(t.TransactionDate AS DATE) >= @startDate`;
    request.input('startDate', sql.Date, startDate);
  }
  if (endDate) {
    where += ` AND CAST(t.TransactionDate AS DATE) <= @endDate`;
    request.input('endDate', sql.Date, endDate);
  }
  if (partyId) {
    where += ` AND t.PartyID = @partyId`;
    request.input('partyId', sql.Int, partyId);
  }
  if (search && search.trim()) {
    where += ` AND (${normSql('p.PartyName')} LIKE @search OR CAST(t.TransactionID AS VARCHAR) LIKE @search OR ${normSql('t.ReferenceNumber')} LIKE @search)`;
    request.input('search', sql.NVarChar(200), likePattern(search.trim()));
  }
  if (status) {
    where += ` AND t.InvoiceStatus = @status`;
    request.input('status', sql.NVarChar(30), status);
  }
  if (hasRemaining === true) {
    where += ` AND t.GrandTotal > t.PaidAmount`;
  } else if (hasRemaining === false) {
    where += ` AND t.GrandTotal <= t.PaidAmount`;
  }
  if (overdue === true || overdue === 'true') {
    where += ` AND t.DueDate IS NOT NULL AND t.DueDate < GETDATE() AND (t.InvoiceStatus != 'Paid' OR t.InvoiceStatus IS NULL) AND (t.InvoiceStatus != 'Cancelled' OR t.InvoiceStatus IS NULL)`;
  }

  // ── القائمة مع Pagination ────────────────────────────
  const offset = ((page || 1) - 1) * (limit || 20);

  const query = `
    SELECT
      t.TransactionID, t.TransactionDate, t.TransactionType,
      t.TotalAmount, t.DiscountPercentage, t.DiscountAmount,
      t.NetTotalAmount, t.PaidAmount, t.TotalChargesAmount,
      t.GrandTotal, t.PaymentMethod, t.Notes,
      t.CreatedBy, t.CreatedAt,
      t.InvoiceStatus, t.EditStatus, t.EditBy, t.EditRequestDate, t.EditReason, t.EditDone,
      t.DueDate, t.IsDelivered, t.ReferenceNumber,
      p.PartyID, p.PartyName, p.Phone,
      w.WarehouseID, w.WarehouseName,
      e.FullName AS EmployeeName,
      supplier.PartyName AS SupplierName,
      (t.GrandTotal - t.PaidAmount) AS RemainingAmount
    FROM Transactions t
    INNER JOIN Parties p ON t.PartyID = p.PartyID
    INNER JOIN Warehouses w ON t.WarehouseID = w.WarehouseID
    LEFT JOIN Employees e ON t.EmpId = e.EmployeeID
    LEFT JOIN Parties supplier ON t.EmpId = supplier.PartyID
    ${where}
    ORDER BY t.TransactionDate DESC, t.TransactionID DESC
    OFFSET ${offset} ROWS FETCH NEXT ${limit} ROWS ONLY
  `;

  const result = await request.query(query);
  if (includeProfit && result.recordset.length) {
    const costMap = await getInvoiceCostMap(pool, result.recordset.map((row) => row.TransactionID));
    for (const row of result.recordset) {
      const totalCost = Number(costMap.get(Number(row.TransactionID)) || 0);
      const net = Number(row.NetTotalAmount ?? row.TotalAmount ?? 0);
      const grossProfit = Math.round((net - totalCost) * 100) / 100;
      row.TotalCost = totalCost;
      row.GrossProfit = grossProfit;
      row.ProfitMarginPercentage = totalCost > 0
        ? Math.round((grossProfit / totalCost * 100) * 100) / 100
        : null;
    }
  }
  return result.recordset;
}

// ═══════════════════════════════════════════════════════════
// إحصائيات الفواتير (مطابقة لبلازور)
// ═══════════════════════════════════════════════════════════
async function getInvoicesStats({
  type = null,
  startDate = null,
  endDate = null,
  search = null,
  status = null,
  hasRemaining = null,
  overdue = false,
  excludeProtectedAccountManagerSales = false,
}) {
  const pool = await connectDB();
  const request = pool.request();

  let where = ' WHERE 1=1';
  if (type) {
    where += ` AND t.TransactionType = @type`;
    request.input('type', sql.VarChar(20), type);
  }
  if (excludeProtectedAccountManagerSales) {
    where += ` AND NOT (
      t.TransactionType = 'Sale' AND EXISTS (
        SELECT 1 FROM Users protectedCreator
        WHERE protectedCreator.Username = t.CreatedBy
          AND protectedCreator.Role = N'AccountManager'
      )
    )`;
  }
  if (startDate) {
    where += ` AND CAST(t.TransactionDate AS DATE) >= @startDate`;
    request.input('startDate', sql.Date, startDate);
  }
  if (endDate) {
    where += ` AND CAST(t.TransactionDate AS DATE) <= @endDate`;
    request.input('endDate', sql.Date, endDate);
  }
  if (search && search.trim()) {
    where += ` AND (${normSql('p.PartyName')} LIKE @search OR CAST(t.TransactionID AS VARCHAR) LIKE @search)`;
    request.input('search', sql.NVarChar(200), likePattern(search.trim()));
  }
  if (status) {
    where += ` AND t.InvoiceStatus = @status`;
    request.input('status', sql.NVarChar(30), status);
  }
  if (hasRemaining === true) {
    where += ` AND t.GrandTotal > t.PaidAmount`;
  } else if (hasRemaining === false) {
    where += ` AND t.GrandTotal <= t.PaidAmount`;
  }
  if (overdue === true || overdue === 'true') {
    where += ` AND t.DueDate IS NOT NULL AND t.DueDate < GETDATE() AND (t.InvoiceStatus != 'Paid' OR t.InvoiceStatus IS NULL) AND (t.InvoiceStatus != 'Cancelled' OR t.InvoiceStatus IS NULL)`;
  }

  const query = `
    SELECT
      COUNT(*) AS TotalCount,
      ISNULL(SUM(CASE WHEN CAST(t.TransactionDate AS DATE) = CAST(GETDATE() AS DATE) THEN 1 ELSE 0 END), 0) AS TodayCount,
      ISNULL(SUM(CASE WHEN t.InvoiceStatus = 'Open' OR t.InvoiceStatus IS NULL THEN 1 ELSE 0 END), 0) AS OpenCount,
      ISNULL(SUM(CASE WHEN t.InvoiceStatus = 'Paid' THEN 1 ELSE 0 END), 0) AS PaidCount,
      ISNULL(SUM(CASE WHEN t.DueDate IS NOT NULL AND t.DueDate < GETDATE() AND (t.InvoiceStatus != 'Paid' OR t.InvoiceStatus IS NULL) AND (t.InvoiceStatus != 'Cancelled' OR t.InvoiceStatus IS NULL) THEN 1 ELSE 0 END), 0) AS OverdueCount,
      ISNULL(SUM(t.GrandTotal), 0) AS TotalSales,
      ISNULL(SUM(t.PaidAmount), 0) AS TotalPaid,
      ISNULL(SUM(t.GrandTotal - t.PaidAmount), 0) AS TotalRemaining
    FROM Transactions t
    INNER JOIN Parties p ON t.PartyID = p.PartyID
    ${where}
  `;

  const result = await request.query(query);
  return result.recordset[0];
}

// جلب فاتورة بالـ ID
async function getTransactionById(id) {
  const pool = await connectDB();
  const result = await pool.request()
    .input('id', sql.Int, id)
    .query(`
      SELECT
        t.*,
        p.PartyName, p.Phone, p.Address, p.TaxNumber,
        w.WarehouseName,
        e.FullName AS EmployeeName,
        supplier.PartyName AS SupplierName
      FROM Transactions t
      INNER JOIN Parties p ON t.PartyID = p.PartyID
      INNER JOIN Warehouses w ON t.WarehouseID = w.WarehouseID
      LEFT JOIN Employees e ON t.EmpId = e.EmployeeID
    LEFT JOIN Parties supplier ON t.EmpId = supplier.PartyID
      WHERE t.TransactionID = @id
    `);
  return result.recordset[0] || null;
}

// جلب تفاصيل الفاتورة
async function getTransactionDetails(transactionId) {
  const pool = await connectDB();
  const result = await pool.request()
    .input('transactionId', sql.Int, transactionId)
    .query(`
      SELECT
        td.DetailID, td.ProductID, td.Quantity,
        td.UnitPrice, td.TotalAmount, td.Notes,
        td.PricingTier, td.SelectedAlternativeID,
        td.DeliveryDate, td.DeliveryDateIsCustom,
        p.ProductName, p.ProductDescription, p.Customer, p.Period
      FROM TransactionDetails td
      INNER JOIN Products p ON td.ProductID = p.ProductID
      WHERE td.TransactionID = @transactionId
      ORDER BY td.DetailID
    `);
  return result.recordset.map((row) => ({ ...row, ItemNotes: stripTierNote(row.Notes) }));
}

// جلب الرسوم الإضافية
async function getAdditionalCharges(transactionId) {
  const pool = await connectDB();
  const result = await pool.request()
    .input('transactionId', sql.Int, transactionId)
    .query(`
      SELECT ChargeID, ChargeDescription, ChargeAmount
      FROM AdditionalCharges
      WHERE TransactionID = @transactionId
    `);
  return result.recordset;
}

// جلب مدفوعات فاتورة واحدة لقائمة التفاصيل: تشمل دفعات السلف
// (Advance) مميزة بعلم IsAdvance واسم عربي، مع اسم الخزينة ونسبة
// الدفعة من الإجمالي. قائمة المدفوعات العامة (وحدة payments)
// تستبعد Advance كما في الويب — هذا المسار خاص بفاتورة واحدة.
async function getPayments(transactionId) {
  const pool = await connectDB();
  const result = await pool.request()
    .input('transactionId', sql.Int, transactionId)
    .query(`
      SELECT
        p.PaymentID, p.PaymentDate, p.Amount,
        p.PaymentMethod, p.Notes, p.CreatedBy, p.CreatedAt,
        t.GrandTotal,
        cash.CashBoxID, cash.CashBoxName
      FROM Payments p
      INNER JOIN Transactions t ON p.TransactionID = t.TransactionID
      OUTER APPLY (
        SELECT TOP 1 ct.CashBoxID, cb.CashBoxName
        FROM CashboxTransactions ct
        LEFT JOIN CashBoxes cb ON ct.CashBoxID = cb.CashBoxID
        WHERE ct.PaymentID = p.PaymentID
        ORDER BY ct.CashboxTransactionID
      ) cash
      WHERE p.TransactionID = @transactionId
      ORDER BY p.PaymentDate DESC
    `);
  return result.recordset.map((row) => {
    const { GrandTotal, ...rest } = row;
    return {
      ...rest,
      IsAdvance: row.PaymentMethod === 'Advance',
      PaymentMethodAr: row.PaymentMethod === 'Advance' ? 'دفعة مقدمة (سلفة)' : row.PaymentMethod,
      Percentage: num(GrandTotal) === 0 ? 0
        : Math.round((num(row.Amount) / num(GrandTotal)) * 1000) / 10,
    };
  });
}

// ═══════════════════════════════════════════════════════════════════
// 🧮 قواعد مالية مطابقة لبلازور (مرحلة 1 — الحزمة A)
// - مجموع السطر: Round(Quantity × UnitPrice, 2) — DTOS/InvoiceDto.cs:128
// - الإجماليات: InvoiceService.CalculateTotals — Services/InvoiceService.cs:3245
// - الخصم بلا أي تقريب لأقرب 100 في الفواتير (SAL-02): التقريب سلوك
//   العروض فقط (QuotationService) ولا يمسّ مسارات الفواتير.
// - الحالة: InvoiceService.ComputeStatus — Services/InvoiceService.cs:3281
// ═══════════════════════════════════════════════════════════════════
const num = (value, fallback = 0) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};
const money = (value) => Math.round((num(value) + Number.EPSILON) * 100) / 100;
const VALID_TIERS = new Set(['CClass', 'Premium', 'Elite']);

function badRequest(message) {
  return Object.assign(new Error(message), { statusCode: 400 });
}
function notFoundError(message) {
  return Object.assign(new Error(message), { statusCode: 404 });
}

function computeInvoiceStatus(grandTotal, paidAmount) {
  if (grandTotal > 0 && paidAmount >= grandTotal) return 'Paid';
  if (paidAmount > 0) return 'PartiallyPaid';
  return 'Open';
}

// طرق الدفع في نموذج إنشاء الفاتورة (نقدي/تحويل/فيزا كما في الويب)؛
// الدفعات اللاحقة أوسع (SELECTABLE_PAYMENT_METHODS أدناه).
const FORM_PAYMENT_METHODS = new Set(['Cash', 'Bank', 'Visa']);
// أنواع الرسوم الجديدة المسموحة في نموذج الفاتورة.
const VALID_CHARGE_TYPES = new Set(['Shipping', 'Installation', 'Other']);

function isFullyPaid(grandTotal, paidAmount) {
  return num(grandTotal) > 0 && num(paidAmount) >= num(grandTotal);
}

// تحقق صريح من الخصم كما أُدخل (قبل أي حصر/اشتقاق): النسبة 0..100،
// والقيمة 0..إجمالي الأصناف، ولا خصم على الرسوم ولا تقريب لأقرب 100.
// calculateInvoiceDiscount تحصر بصمت لأغراض إعادة الحساب الداخلية؛
// الإدخال الخارجي يمر هنا أولًا فيُرفض التجاوز برسالة عربية واضحة.
function validateDiscountInput({ totalAmount, discountAmount, discountPercentage, discountEntryMode }) {
  const entryMode = String(discountEntryMode || '').toLowerCase();
  const amountIn = (discountAmount == null || discountAmount === '') ? null : Number(discountAmount);
  const pctIn = (discountPercentage == null || discountPercentage === '') ? null : Number(discountPercentage);
  if (amountIn != null && !Number.isFinite(amountIn)) throw badRequest('قيمة الخصم غير صالحة.');
  if (pctIn != null && !Number.isFinite(pctIn)) throw badRequest('نسبة الخصم غير صالحة.');
  const amountEntered = entryMode === 'amount'
    || (!entryMode && amountIn != null && amountIn > 0 && !(pctIn != null && pctIn > 0));
  if (amountEntered) {
    if (amountIn != null && amountIn < 0) throw badRequest('قيمة الخصم لا يمكن أن تكون سالبة.');
    if (amountIn != null && money(amountIn) > money(totalAmount)) {
      throw badRequest('قيمة الخصم لا يمكن أن تتجاوز إجمالي الأصناف.');
    }
  } else if (pctIn != null && pctIn !== 0) {
    if (pctIn < 0 || pctIn > 100) throw badRequest('نسبة الخصم يجب أن تكون بين صفر و100%.');
  }
  if (entryMode && entryMode !== 'amount' && entryMode !== 'percent') {
    throw badRequest('صيغة إدخال الخصم غير صالحة.');
  }
}

// رسوم جديدة من النموذج: وصف إلزامي ومبلغ أكبر من صفر ونوع من
// شحن/تركيب/أخرى فقط (إن أُرسل). الرسوم القائمة قراءة فقط ولا تمر هنا.
function validateNewCharges(chargesIn) {
  const charges = Array.isArray(chargesIn) ? chargesIn : [];
  for (const charge of charges) {
    const description = String(
      charge.description != null ? charge.description : (charge.chargeDescription || ''),
    ).trim();
    const amount = Number(charge.amount != null ? charge.amount : charge.chargeAmount);
    const type = charge.chargeType != null ? charge.chargeType : charge.ChargeType;
    if (!description) throw badRequest('وصف الرسم الإضافي إلزامي.');
    if (!Number.isFinite(amount) || amount <= 0) throw badRequest('مبلغ الرسم الإضافي يجب أن يكون أكبر من صفر.');
    if (type != null && type !== '' && !VALID_CHARGE_TYPES.has(String(type))) {
      throw badRequest('نوع الرسم الإضافي يجب أن يكون شحنًا أو تركيبًا أو أخرى.');
    }
  }
  return charges;
}

// ملاحظة البند تُحفظ مسبوقة بفئته [Tier] كما في الويب؛ عند القراءة
// للعرض تُنزع البادئة حتى لا تتكرر عند إعادة الحفظ.
function stripTierNote(notes) {
  return String(notes || '').replace(/^\[(CClass|Premium|Elite)\]\s*-?\s*/, '').trim();
}

function formatN2(value) {
  return num(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// اسم الطرف لرسائل إشعارات الفاتورة (SAL-03) — يُقرأ بعد التثبيت،
// وفشله لا يمنع الإشعار (يظهر «غير محدد» كما في بلازور).
async function fetchPartyName(pool, partyId) {
  try {
    const result = await pool.request()
      .input('partyId', sql.Int, partyId)
      .query(`SELECT PartyName FROM Parties WHERE PartyID = @partyId`);
    return result.recordset[0]?.PartyName || null;
  } catch (error) {
    console.error('invoice notification party lookup:', error.message);
    return null;
  }
}

// توليد رقم الفاتورة التالي — InvoiceService.GenerateNextInvoiceNumberAsync:731
async function generateNextInvoiceNumber(transaction, transactionType) {
  const prefix = transactionType === 'Purchase' ? 'PRC' : 'INV';
  const fullPrefix = `${prefix}-${new Date().getFullYear()}-`;
  const result = await transaction.request()
    .input('type', sql.VarChar(20), transactionType)
    .input('prefix', sql.VarChar(20), fullPrefix)
    .query(`
      SELECT TOP 1 ReferenceNumber FROM Transactions
      WHERE TransactionType = @type AND ReferenceNumber LIKE @prefix + '%'
      ORDER BY TransactionID DESC
    `);
  let next = 1;
  const last = result.recordset[0] && result.recordset[0].ReferenceNumber;
  if (last) {
    const parsed = parseInt(String(last).split('-')[2], 10);
    if (Number.isFinite(parsed)) next = parsed + 1;
  }
  return `${fullPrefix}${String(next).padStart(5, '0')}`;
}

// حركة مخزون داخل معاملة — InvoiceService.UpdateStockAsync:3288
async function adjustStockTx(transaction, { productId, warehouseId, quantityChange, referenceId, unitPrice, username, referenceType }) {
  if (!quantityChange) return;
  await transaction.request()
    .input('productId', sql.Int, productId)
    .input('warehouseId', sql.Int, warehouseId)
    .input('change', sql.Int, quantityChange)
    .input('username', sql.NVarChar(100), username)
    .query(`
      IF EXISTS (SELECT 1 FROM StockLevels WITH (UPDLOCK, HOLDLOCK)
                 WHERE ProductID = @productId AND WarehouseID = @warehouseId)
        UPDATE StockLevels SET Quantity = Quantity + @change, LastUpdatedAt = GETDATE()
        WHERE ProductID = @productId AND WarehouseID = @warehouseId;
      ELSE
        INSERT INTO StockLevels (ProductID, WarehouseID, Quantity, LastUpdatedAt, CreatedBy, CreatedAt)
        VALUES (@productId, @warehouseId, @change, GETDATE(), @username, GETDATE());
    `);
  await transaction.request()
    .input('productId', sql.Int, productId)
    .input('warehouseId', sql.Int, warehouseId)
    .input('type', sql.NVarChar(20), quantityChange < 0 ? 'Out' : 'In')
    .input('quantity', sql.Int, Math.abs(quantityChange))
    .input('referenceId', sql.Int, referenceId)
    .input('referenceType', sql.NVarChar(80), referenceType)
    .input('unitPrice', sql.Decimal(18, 2), money(unitPrice))
    .input('totalAmount', sql.Decimal(18, 2), money(Math.abs(quantityChange) * num(unitPrice)))
    .input('username', sql.NVarChar(100), username)
    .query(`
      INSERT INTO StockTransactions
        (ProductID, WarehouseID, TransactionType, Quantity, TransactionDate,
         ReferenceID, ReferenceType, UnitPrice, TotalAmount, CreatedBy, CreatedAt)
      VALUES (@productId, @warehouseId, @type, @quantity, GETDATE(),
              @referenceId, @referenceType, @unitPrice, @totalAmount, @username, GETDATE())
    `);
}

// سجل تدقيق داخل معاملة (نفس نمط سجل طلبات التعديل في هذا الملف)
async function auditTx(transaction, { actionType, primaryKey, oldData, newData, username }) {
  await transaction.request()
    .input('actionType', sql.NVarChar(50), actionType)
    .input('primaryKey', sql.NVarChar(100), String(primaryKey))
    .input('oldData', sql.NVarChar(sql.MAX), oldData == null ? null : JSON.stringify(oldData))
    .input('newData', sql.NVarChar(sql.MAX), newData == null ? null : JSON.stringify(newData))
    .input('username', sql.NVarChar(100), username)
    .query(`
      INSERT INTO [dbo].[Audit_Log]
        (TableName, ActionType, PrimaryKeyValue, OldData, NewData,
         ActionDate, LoginName, AppName, AccessUserName)
      VALUES ('Transactions', @actionType, @primaryKey, @oldData, @newData,
              GETDATE(), @username, N'COCOBOLO Flutter', @username)
    `);
}

// ═══════════════════════════════════════════════════════════════════
// SAL-01/SAL-02 — مرآة CreateInvoiceAsync في بلازور (InvoiceService.cs:768)
// البيع: فحص نقص منتجات المعرض، خصم مخزون كل البنود، فاتورة شراء مرآة
// لبنود منتجات العملاء (MirrorOf:{id}) بمخزون داخل، تعليم IsSelected،
// وحسم الفرع (WorkingBranch). الشراء: مسار CreateShowroomPurchaseInvoiceAsync
// (المورد الافتراضي 11، بلا مخزون عند الإنشاء، رفض منتجات العملاء).
// الخصم بقاعدة CalculateTotals (:3476) حرفيًا — بلا تقريب لأقرب 100.
// ═══════════════════════════════════════════════════════════════════
const DEFAULT_SUPPLIER_ID = 11; // SystemConstants.DefaultSupplierId (InvoiceDto.cs:522)

// CalculateTotals (InvoiceService.cs:3476-3510): الصيغة المُدخلة تثبت —
// خصم كقيمة يُحفظ قيمةً فقط (محصور 0..الإجمالي) ونسبته null، وخصم كنسبة
// تُحفظ النسبة وتُشتق منها القيمة. لا تقريب لأقرب 100 إطلاقًا هنا.
function calculateInvoiceDiscount({ totalAmount, discountAmount, discountPercentage, discountEntryMode }) {
  const entryMode = String(discountEntryMode || '').toLowerCase();
  const amountIn = (discountAmount == null || discountAmount === '') ? null : num(discountAmount, 0);
  const pctIn = (discountPercentage == null || discountPercentage === '') ? null : num(discountPercentage, 0);
  const amountEntered = entryMode === 'amount'
    || (!entryMode && amountIn != null && amountIn > 0 && !(pctIn != null && pctIn > 0));
  if (amountEntered && amountIn != null && amountIn > 0) {
    return { discountAmount: money(Math.min(Math.max(amountIn, 0), totalAmount)), discountPercentage: null };
  }
  if (pctIn != null && pctIn > 0) {
    const pct = Math.min(Math.max(pctIn, 0), 100);
    let amt = money(totalAmount * pct / 100);
    if (amt > totalAmount) amt = totalAmount;
    return { discountAmount: amt, discountPercentage: pct };
  }
  return { discountAmount: 0, discountPercentage: null };
}

// GetPurchasePriceByTier (InvoiceService.cs:3438): البديل المصنعي أولًا ثم
// المنتج؛ Premium للمنتج = PurchasePrice، وللبديل = PurchasePricePremium؛
// Elite للمنتج = PurchasePriceElite ?? PurchasePrice.
function purchasePriceByTier({ product, alternative, tier }) {
  if (alternative) {
    if (tier === 'CClass') return num(alternative.PurchasePriceCClass);
    if (tier === 'Elite') return num(alternative.PurchasePriceElite ?? alternative.PurchasePricePremium);
    return num(alternative.PurchasePricePremium);
  }
  if (!product) return 0;
  if (tier === 'CClass') return num(product.PurchasePriceCClass);
  if (tier === 'Elite') return num(product.PurchasePriceElite ?? product.PurchasePrice);
  return num(product.PurchasePrice);
}

// WorkingBranch.ResolveAsync (Services/WorkingBranch.cs): فرع موظف السجل،
// ثم الفرع الافتراضي للمستخدم، ثم فرع موظف المستخدم، ثم فرع المخزن.
async function resolveWorkingBranchTx(transaction, { employeeId, username, warehouseId }) {
  if (employeeId) {
    const r = await transaction.request()
      .input('employeeId', sql.Int, employeeId)
      .query(`SELECT BranchID AS BranchId FROM Employees WHERE EmployeeID = @employeeId`);
    const b = r.recordset[0] && r.recordset[0].BranchId;
    if (b > 0) return b;
  }
  if (username) {
    const r = await transaction.request()
      .input('username', sql.NVarChar(50), username)
      .query(`SELECT DefaultBranchID AS DefaultBranchId, employeeID AS EmployeeId FROM Users WHERE Username = @username`);
    const user = r.recordset[0];
    if (user) {
      if (user.DefaultBranchId > 0) return user.DefaultBranchId;
      if (user.EmployeeId > 0) {
        const r2 = await transaction.request()
          .input('employeeId', sql.Int, user.EmployeeId)
          .query(`SELECT BranchID AS BranchId FROM Employees WHERE EmployeeID = @employeeId`);
        const b = r2.recordset[0] && r2.recordset[0].BranchId;
        if (b > 0) return b;
      }
    }
  }
  if (warehouseId) {
    const r = await transaction.request()
      .input('warehouseId', sql.Int, warehouseId)
      .query(`SELECT BranchID AS BranchId FROM Warehouses WHERE WarehouseID = @warehouseId`);
    const b = r.recordset[0] && r.recordset[0].BranchId;
    if (b > 0) return b;
  }
  return null;
}

async function insertTransactionDetailTx(transaction, { transactionId, productId, quantity, unitPrice, totalAmount, pricingTier, selectedAlternativeId, notes, deliveryDate, deliveryDateIsCustom }) {
  await transaction.request()
    .input('transactionId', sql.Int, transactionId)
    .input('productId', sql.Int, productId)
    .input('quantity', sql.Decimal(18, 3), quantity)
    .input('unitPrice', sql.Decimal(18, 2), unitPrice)
    .input('totalAmount', sql.Decimal(18, 2), totalAmount)
    .input('pricingTier', sql.NVarChar(20), pricingTier)
    .input('selectedAlternativeId', sql.Int, selectedAlternativeId)
    .input('notes', sql.NVarChar(255), notes)
    .input('deliveryDate', sql.Date, deliveryDate)
    .input('deliveryDateIsCustom', sql.Bit, deliveryDateIsCustom ? 1 : 0)
    .query(`
      INSERT INTO TransactionDetails (TransactionID, ProductID, Quantity, UnitPrice, TotalAmount, PricingTier, SelectedAlternativeID, Notes, DeliveryDate, DeliveryDateIsCustom)
      VALUES (@transactionId, @productId, @quantity, @unitPrice, @totalAmount, @pricingTier, @selectedAlternativeId, @notes, @deliveryDate, @deliveryDateIsCustom)
    `);
}

// إنشاء فاتورة جديدة — مرآة CreateInvoiceAsync (InvoiceService.cs:768):
// الإجماليات تُحسب على الخادم (CalculateTotals) ولا تُعتمد أرقام العميل،
// وكل الآثار (مخزون/مرآة/تعليم/مدفوعات) ذرّية داخل معاملة واحدة.
async function createTransaction(data) {
  const detailsIn = Array.isArray(data.details) ? data.details : [];
  const isPurchase = data.transactionType === 'Purchase';
  if (!isPurchase && !data.partyId) throw badRequest('يرجى اختيار العميل.');
  if (!data.warehouseId) throw badRequest('يرجى اختيار المخزن.');
  if (!detailsIn.length) throw badRequest('يجب إضافة صنف واحد على الأقل.');
  if (detailsIn.some((d) => !Number(d.productId))) throw badRequest('هناك صنف بدون منتج محدد.');
  if (detailsIn.some((d) => num(d.quantity) <= 0)) throw badRequest('يجب أن تكون الكمية أكبر من صفر لكل صنف.');
  if (detailsIn.some((d) => num(d.unitPrice) < 0)) throw badRequest('السعر لا يمكن أن يكون سالباً.');
  // منع تكرار نفس المنتج في بنود الفاتورة (كما يمنعه نموذج الويب)
  const seenProducts = new Set();
  for (const d of detailsIn) {
    const pid = Number(d.productId);
    if (seenProducts.has(pid)) throw badRequest('لا يمكن تكرار نفس المنتج في بنود الفاتورة. عدّل كمية البند القائم بدل إضافته مرة أخرى.');
    seenProducts.add(pid);
  }
  // موعد التسليم العام: dueDate هو الاسم المعتمد، وتُقبل أسماء بديلة
  // من النموذج حتى لا يضيع الموعد إن أُرسل باسم آخر.
  const dueDateIn = data.dueDate ?? data.deliveryDate ?? data.expectedDeliveryDate ?? null;
  if (dueDateIn != null && dueDateIn !== '' && Number.isNaN(new Date(dueDateIn).getTime())) {
    throw badRequest('موعد التسليم غير صالح.');
  }
  if (data.paidAmount != null && num(data.paidAmount) < 0) {
    throw badRequest('المبلغ المدفوع لا يمكن أن يكون سالباً.');
  }

  const lines = detailsIn.map((d) => ({
    productId: Number(d.productId),
    quantity: num(d.quantity),
    unitPrice: num(d.unitPrice),
    totalAmount: money(num(d.quantity) * num(d.unitPrice)),
    pricingTier: VALID_TIERS.has(String(d.pricingTier || '')) ? String(d.pricingTier) : 'Premium',
    selectedAlternativeId: d.selectedAlternativeId == null || d.selectedAlternativeId === ''
      ? null : Number(d.selectedAlternativeId),
    notes: d.notes || null,
    // موعد تسليم البند: يُطبَّع بقاعدة بلازور (لا يُخزَّن تاريخ إلا مفصولًا)
    ...(() => {
      const normalized = normalizeLineDate(
        d.deliveryDate ?? d.DeliveryDate,
        d.deliveryDateIsCustom ?? d.DeliveryDateIsCustom,
      );
      return { deliveryDate: normalized.date, deliveryDateIsCustom: normalized.isCustom };
    })(),
  }));
  const totalAmount = money(lines.reduce((sum, l) => sum + l.totalAmount, 0));

  // تحقق صريح من صيغة الخصم كما أُدخلت قبل الحصر/الاشتقاق
  validateDiscountInput({
    totalAmount,
    discountAmount: data.discountAmount,
    discountPercentage: data.discountPercentage,
    discountEntryMode: data.discountEntryMode,
  });
  // الخصم بقاعدة CalculateTotals حرفيًا (SAL-02 — بلا تقريب)
  const { discountAmount, discountPercentage } = calculateInvoiceDiscount({
    totalAmount,
    discountAmount: data.discountAmount,
    discountPercentage: data.discountPercentage,
    discountEntryMode: data.discountEntryMode,
  });
  const netTotalAmount = money(totalAmount - discountAmount);

  const chargesIn = validateNewCharges(data.charges);
  const totalChargesAmount = money(chargesIn.reduce(
    (sum, c) => sum + num(c.amount != null ? c.amount : c.chargeAmount), 0));
  const grandTotal = money(netTotalAmount + totalChargesAmount);

  // الدفعة الفورية عند الإنشاء: مبلغ وطريقة (نقدي/تحويل/فيزا)
  // وخزينة إلزامية، ولا تتجاوز وحدها إجمالي الفاتورة. مجموعها مع
  // السلف المختارة يُفحص بعد قراءة مبالغ السلف داخل المعاملة.
  const instantPaidIn = money(data.paidAmount);
  if (instantPaidIn > 0) {
    if (!data.cashBoxId) throw badRequest('يرجى اختيار الخزينة عند تسجيل دفعة فورية.');
    const methodIn = data.paymentMethod == null || data.paymentMethod === ''
      ? 'Cash' : String(data.paymentMethod);
    if (!FORM_PAYMENT_METHODS.has(methodIn)) {
      throw badRequest('طريقة الدفع في نموذج الفاتورة يجب أن تكون نقديًا أو تحويلًا أو فيزا.');
    }
    if (instantPaidIn > grandTotal) {
      throw badRequest('المبلغ المدفوع أكبر من إجمالي الفاتورة.');
    }
  }
  const advanceIdsIn = [...new Set((Array.isArray(data.selectedAdvanceChargeIds)
    ? data.selectedAdvanceChargeIds : []).map((id) => Number(id)).filter((id) => id > 0))];
  if (isPurchase && advanceIdsIn.length) {
    throw badRequest('سلف العملاء تُطبق على فواتير البيع فقط.');
  }

  const pool = await connectDB();
  const transaction = new sql.Transaction(pool);

  try {
    await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);

    // المخزن إلزامي ونشط (لا جدول مخازن مسموحة للمستخدم في الكود
    // القائم؛ المسموح = النشط، واسم فرعه يظهر في قائمة النموذج)
    const warehouseRes = await transaction.request()
      .input('warehouseId', sql.Int, data.warehouseId)
      .query(`SELECT WarehouseID, IsActive, BranchID AS BranchId FROM Warehouses WHERE WarehouseID = @warehouseId`);
    const warehouseRow = warehouseRes.recordset[0];
    if (!warehouseRow) throw badRequest('المخزن المختار غير موجود.');
    if (warehouseRow.IsActive === false || warehouseRow.IsActive === 0) {
      throw badRequest('المخزن المختار غير نشط. اختر مخزنًا نشطًا.');
    }

    // بيانات المنتجات (بلازور :802): وجود كل صنف + تصنيفه (عميل/معرض)
    // وأسعار شرائه بفئاته وأسعار بدائله المختارة — مصدر المرآة وفحص النقص.
    const productIds = [...new Set(lines.map((l) => l.productId))];
    const prodRes = await transaction.request().query(`
      SELECT p.ProductID, p.ProductName, p.Customer,
             p.PurchasePrice, p.PurchasePriceCClass, p.PurchasePriceElite,
             a.AlternativeID,
             a.PurchasePriceCClass AS AltPurchasePriceCClass,
             a.PurchasePricePremium AS AltPurchasePricePremium,
             a.PurchasePriceElite AS AltPurchasePriceElite
      FROM Products p
      LEFT JOIN ProductFactoryAlternatives a
        ON a.ProductID = p.ProductID
      WHERE p.ProductID IN (${productIds.join(',')})
    `);
    const productMap = new Map();
    for (const row of prodRes.recordset) {
      if (!productMap.has(Number(row.ProductID))) {
        productMap.set(Number(row.ProductID), {
          ProductID: Number(row.ProductID),
          ProductName: row.ProductName,
          Customer: row.Customer,
          PurchasePrice: row.PurchasePrice,
          PurchasePriceCClass: row.PurchasePriceCClass,
          PurchasePriceElite: row.PurchasePriceElite,
          alternatives: new Map(),
        });
      }
      if (row.AlternativeID != null) {
        productMap.get(Number(row.ProductID)).alternatives.set(Number(row.AlternativeID), {
          PurchasePriceCClass: row.AltPurchasePriceCClass,
          PurchasePricePremium: row.AltPurchasePricePremium,
          PurchasePriceElite: row.AltPurchasePriceElite,
        });
      }
    }
    if (productMap.size !== productIds.length) {
      throw badRequest('يوجد صنف غير موجود أو تم حذفه من قاعدة البيانات.');
    }
    const productOf = (line) => productMap.get(line.productId);
    const alternativeOf = (line) => (line.selectedAlternativeId == null
      ? null : (productOf(line).alternatives.get(line.selectedAlternativeId) || null));
    // البديل المصنعي يجب أن يخص منتج البند نفسه، ومنتجات العميل
    // المخصصة لا تدخل فاتورة عميل آخر
    for (const line of lines) {
      if (line.selectedAlternativeId != null && !alternativeOf(line)) {
        throw badRequest(`البديل المصنعي المختار لا يخص المنتج «${productOf(line).ProductName || line.productId}».`);
      }
      if (!isPurchase && productOf(line).Customer != null
        && Number(productOf(line).Customer) !== Number(data.partyId)) {
        throw badRequest(`المنتج «${productOf(line).ProductName || line.productId}» مخصص لعميل آخر ولا يمكن إضافته لهذه الفاتورة.`);
      }
    }

    // رقم الفاتورة: يُولَّد عند غيابه ويُفحص تكراره عند إرساله (InvoiceService.cs:731)
    let referenceNumber = data.referenceNumber != null && String(data.referenceNumber).trim() !== ''
      ? String(data.referenceNumber).trim() : null;
    if (referenceNumber && referenceNumber.length > 50) {
      throw badRequest('رقم الفاتورة أطول من المسموح.');
    }
    if (referenceNumber) {
      const dup = await transaction.request()
        .input('ref', sql.NVarChar(50), referenceNumber)
        .input('type', sql.VarChar(20), data.transactionType)
        .query(`SELECT 1 AS X FROM Transactions WHERE ReferenceNumber = @ref AND TransactionType = @type`);
      if (dup.recordset.length) throw badRequest(`رقم الفاتورة '${referenceNumber}' مستخدم.`);
    } else {
      referenceNumber = await generateNextInvoiceNumber(transaction, data.transactionType);
    }

    if (isPurchase) {
      // ── CreateShowroomPurchaseInvoiceAsync (:1124): المورد الافتراضي،
      // رفض منتجات العملاء، بلا مخزون عند الإنشاء (يدخل عند الاستلام).
      const customerLinked = lines.filter((l) => productOf(l).Customer != null);
      if (customerLinked.length) {
        throw badRequest('هذه الشاشة مخصصة لشراء منتجات المعرض فقط، ولا تسمح بشراء منتجات مرتبطة بعميل.');
      }
      // الفرع يُحسم خادميًا ولا يُعتمد على قيمة مرسلة من النموذج
      const branchId = await resolveWorkingBranchTx(transaction, { employeeId: null, username: data.createdBy, warehouseId: data.warehouseId });

      const result = await transaction.request()
        .input('transactionDate', sql.DateTime, data.transactionDate || new Date())
        .input('partyId', sql.Int, DEFAULT_SUPPLIER_ID)
        .input('warehouseId', sql.Int, data.warehouseId)
        .input('branchId', sql.Int, branchId)
        .input('empId', sql.Int, data.empId || null)
        .input('referenceNumber', sql.NVarChar(50), referenceNumber)
        .input('totalAmount', sql.Decimal(18, 2), totalAmount)
        .input('discountPercentage', sql.Decimal(5, 2), discountPercentage)
        .input('discountAmount', sql.Decimal(18, 2), discountAmount)
        .input('netTotalAmount', sql.Decimal(18, 2), netTotalAmount)
        .input('totalChargesAmount', sql.Decimal(18, 2), totalChargesAmount)
        .input('grandTotal', sql.Decimal(18, 2), grandTotal)
        .input('paymentMethod', sql.NVarChar(20), data.paymentMethod || null)
        .input('dueDate', sql.DateTime, dueDateIn || null)
        .input('opportunityId', sql.Int, data.opportunityId || null)
        .input('notes', sql.NVarChar(255), data.notes || null)
        .input('createdBy', sql.NVarChar(50), data.createdBy)
        .query(`
          INSERT INTO Transactions (
            TransactionDate, PartyID, TransactionType, WarehouseID, BranchId, EmpId, ReferenceNumber, ReferenceType,
            TotalAmount, DiscountPercentage, DiscountAmount, NetTotalAmount,
            PaidAmount, TotalChargesAmount, GrandTotal, PaymentMethod, InvoiceStatus,
            DueDate, OpportunityID, Notes, IsDelivered, CreatedBy, CreatedAt
          )
          OUTPUT INSERTED.TransactionID
          VALUES (
            @transactionDate, @partyId, 'Purchase', @warehouseId, @branchId, @empId, @referenceNumber, 'PurchaseInvoice',
            @totalAmount, @discountPercentage, @discountAmount, @netTotalAmount,
            0, @totalChargesAmount, @grandTotal, @paymentMethod, 'Open',
            @dueDate, @opportunityId, @notes, 0, @createdBy, GETDATE()
          )
        `);
      const purchaseId = result.recordset[0].TransactionID;

      for (const line of lines) {
        await insertTransactionDetailTx(transaction, {
          transactionId: purchaseId,
          productId: line.productId,
          quantity: line.quantity,
          unitPrice: line.unitPrice,
          totalAmount: line.totalAmount,
          pricingTier: line.pricingTier,
          selectedAlternativeId: line.selectedAlternativeId,
          notes: line.notes,
          deliveryDate: null,
          deliveryDateIsCustom: false,
        });
      }
      for (const charge of chargesIn) {
        await insertAdditionalChargeTx(transaction, {
          transactionId: purchaseId, partyId: DEFAULT_SUPPLIER_ID, charge, createdBy: data.createdBy,
        });
      }
      const paidTotal = await applyInstantPaymentTx(transaction, {
        transactionId: purchaseId, referenceNumber, data, isSale: false,
      });
      if (paidTotal > 0) {
        await transaction.request()
          .input('transactionId', sql.Int, purchaseId)
          .input('paidAmount', sql.Decimal(18, 2), paidTotal)
          .input('status', sql.NVarChar(20), computeInvoiceStatus(grandTotal, paidTotal))
          .query(`UPDATE Transactions SET PaidAmount = @paidAmount, InvoiceStatus = @status WHERE TransactionID = @transactionId`);
      }
      await auditTx(transaction, {
        actionType: 'Insert', primaryKey: purchaseId, oldData: null,
        newData: { ReferenceNumber: referenceNumber, GrandTotal: grandTotal, TransactionType: 'Purchase' },
        username: data.createdBy,
      });
      await transaction.commit();

      // SAL-03: إشعارا إنشاء شراء المعرض بعد التثبيت (InvoiceService.cs:1294-1295)
      await invoiceNotifications.notifyInvoiceCreated({
        createNotificationSmart: notificationsQueries.createNotificationSmart,
        transactionType: 'Purchase',
        transactionId: purchaseId,
        referenceNumber,
        partyName: await fetchPartyName(pool, DEFAULT_SUPPLIER_ID),
        grandTotal,
        actor: data.createdBy,
        dueDate: dueDateIn || null,
        items: lines.map((line) => ({
          productName: productOf(line).ProductName,
          quantity: line.quantity,
        })),
      });
      return {
        transactionId: purchaseId, mirrorTransactionId: null,
        referenceNumber, grandTotal, paidAmount: paidTotal,
        remainingAmount: money(grandTotal - paidTotal),
        invoiceStatus: computeInvoiceStatus(grandTotal, paidTotal),
      };
    }

    // ── مسار البيع (CreateInvoiceAsync) ─────────────────────────────
    // فحص كفاية رصيد منتجات المعرض فقط (بلازور :822-862): تجميع بالمنتج،
    // والكمية المطلوبة = تقريب مجموع كميات البنود، ورسالة النقص بالأسماء.
    const showroomGroups = new Map();
    for (const line of lines) {
      if (productOf(line).Customer != null) continue;
      const g = showroomGroups.get(line.productId) || { productId: line.productId, productName: productOf(line).ProductName || `#${line.productId}`, required: 0 };
      g.required += line.quantity;
      showroomGroups.set(line.productId, g);
    }
    for (const g of showroomGroups.values()) g.required = Math.round(g.required);
    const showroomGroupsList = [...showroomGroups.values()].filter((g) => g.required > 0);
    if (showroomGroupsList.length) {
      const stockRes = await transaction.request()
        .input('warehouseId', sql.Int, data.warehouseId)
        .query(`SELECT ProductID, Quantity FROM StockLevels
                WHERE WarehouseID = @warehouseId AND ProductID IN (${showroomGroupsList.map((g) => g.productId).join(',')})`);
      const stockMap = new Map(stockRes.recordset.map((r) => [Number(r.ProductID), num(r.Quantity)]));
      const shortages = showroomGroupsList
        .map((g) => ({ ...g, available: stockMap.get(g.productId) || 0 }))
        .filter((g) => g.available < g.required);
      if (shortages.length) {
        throw badRequest(shortages.map((x) =>
          `رصيد المنتج '${x.productName}' في المخزن المختار غير كافٍ. المتاح ${x.available} والمطلوب ${x.required}.`).join(' | '));
      }
    }

    const customerLinkedItems = lines.filter((l) => productOf(l).Customer != null);

    // موظف البيع يُحسم خادميًا من مستخدم الجلسة دائمًا ولا يُعتمد
    // على empId مرسل من النموذج (قد يصل null أو قيمة غير صحيحة)
    let empId = null;
    if (data.createdBy) {
      const empRes = await transaction.request()
        .input('username', sql.NVarChar(50), data.createdBy)
        .query(`SELECT employeeID FROM Users WHERE Username = @username`);
      empId = (empRes.recordset[0] && empRes.recordset[0].employeeID) || null;
    }

    // حسم الفرع خادميًا (WorkingBranch) دون اعتماد قيمة النموذج
    const saleBranchId = await resolveWorkingBranchTx(transaction, { employeeId: empId, username: data.createdBy, warehouseId: data.warehouseId });

    const result = await transaction.request()
      .input('transactionDate', sql.DateTime, data.transactionDate || new Date())
      .input('partyId', sql.Int, data.partyId)
      .input('warehouseId', sql.Int, data.warehouseId)
      .input('branchId', sql.Int, saleBranchId)
      .input('empId', sql.Int, empId)
      .input('referenceNumber', sql.NVarChar(50), referenceNumber)
      .input('totalAmount', sql.Decimal(18, 2), totalAmount)
      .input('discountPercentage', sql.Decimal(5, 2), discountPercentage)
      .input('discountAmount', sql.Decimal(18, 2), discountAmount)
      .input('netTotalAmount', sql.Decimal(18, 2), netTotalAmount)
      .input('totalChargesAmount', sql.Decimal(18, 2), totalChargesAmount)
      .input('grandTotal', sql.Decimal(18, 2), grandTotal)
      .input('paymentMethod', sql.NVarChar(20), data.paymentMethod || null)
      .input('dueDate', sql.DateTime, dueDateIn || null)
      .input('opportunityId', sql.Int, data.opportunityId || null)
      .input('notes', sql.NVarChar(255), data.notes || null)
      .input('isDelivered', sql.Bit, data.isDelivered ? 1 : 0)
      .input('createdBy', sql.NVarChar(50), data.createdBy)
      .query(`
        INSERT INTO Transactions (
          TransactionDate, PartyID, TransactionType, WarehouseID, BranchId, EmpId, ReferenceNumber, ReferenceType,
          TotalAmount, DiscountPercentage, DiscountAmount, NetTotalAmount,
          PaidAmount, TotalChargesAmount, GrandTotal, PaymentMethod, InvoiceStatus,
          DueDate, OpportunityID, Notes, IsDelivered, CreatedBy, CreatedAt
        )
        OUTPUT INSERTED.TransactionID
        VALUES (
          @transactionDate, @partyId, 'Sale', @warehouseId, @branchId, @empId, @referenceNumber, 'Invoice',
          @totalAmount, @discountPercentage, @discountAmount, @netTotalAmount,
          0, @totalChargesAmount, @grandTotal, @paymentMethod, 'Open',
          @dueDate, @opportunityId, @notes, @isDelivered, @createdBy, GETDATE()
        )
      `);
    const transactionId = result.recordset[0].TransactionID;

    // فاتورة الشراء المرآة لبنود منتجات العملاء (بلازور :876-1000):
    // بنودها بأسعار الشراء حسب الفئة، ومخزونها داخل بنفس المعاملة.
    let mirrorTransactionId = null;
    if (customerLinkedItems.length) {
      const mirrorRefNumber = await generateNextInvoiceNumber(transaction, 'Purchase');
      const mirrorRes = await transaction.request()
        .input('transactionDate', sql.DateTime, data.transactionDate || new Date())
        .input('partyId', sql.Int, DEFAULT_SUPPLIER_ID)
        .input('warehouseId', sql.Int, data.warehouseId)
        .input('branchId', sql.Int, saleBranchId)
        .input('empId', sql.Int, data.partyId)
        .input('referenceNumber', sql.NVarChar(50), mirrorRefNumber)
        .input('referenceType', sql.NVarChar(80), `MirrorOf:${transactionId}`)
        .input('notes', sql.NVarChar(255), `فاتورة شراء تلقائية مقابل البيع رقم ${referenceNumber}`)
        .input('createdBy', sql.NVarChar(50), data.createdBy)
        .query(`
          INSERT INTO Transactions (
            TransactionDate, PartyID, TransactionType, WarehouseID, BranchId, EmpId, ReferenceNumber, ReferenceType,
            TotalAmount, DiscountPercentage, DiscountAmount, NetTotalAmount,
            PaidAmount, TotalChargesAmount, GrandTotal, PaymentMethod, InvoiceStatus,
            IsDelivered, Notes, CreatedBy, CreatedAt
          )
          OUTPUT INSERTED.TransactionID
          VALUES (
            @transactionDate, @partyId, 'Purchase', @warehouseId, @branchId, @empId, @referenceNumber, @referenceType,
            0, 0, 0, 0, 0, 0, 0, 'Credit', 'Open',
            1, @notes, @createdBy, GETDATE()
          )
        `);
      mirrorTransactionId = mirrorRes.recordset[0].TransactionID;

      let mirrorTotal = 0;
      for (const line of customerLinkedItems) {
        const purchasePrice = purchasePriceByTier({
          product: productOf(line), alternative: alternativeOf(line), tier: line.pricingTier,
        });
        const lineTotal = money(line.quantity * purchasePrice);
        mirrorTotal = money(mirrorTotal + lineTotal);
        await insertTransactionDetailTx(transaction, {
          transactionId: mirrorTransactionId,
          productId: line.productId,
          quantity: line.quantity,
          unitPrice: purchasePrice,
          totalAmount: lineTotal,
          pricingTier: line.pricingTier,
          selectedAlternativeId: line.selectedAlternativeId,
          notes: `[${line.pricingTier}] - مقابل بيع ${referenceNumber}`,
          deliveryDate: null,
          deliveryDateIsCustom: false,
        });
        await adjustStockTx(transaction, {
          productId: line.productId,
          warehouseId: data.warehouseId,
          quantityChange: Math.round(line.quantity),
          referenceId: mirrorTransactionId,
          unitPrice: purchasePrice,
          username: data.createdBy,
          referenceType: 'PurchaseInvoice',
        });
      }
      await transaction.request()
        .input('id', sql.Int, mirrorTransactionId)
        .input('total', sql.Decimal(18, 2), mirrorTotal)
        .query(`UPDATE Transactions SET TotalAmount = @total, NetTotalAmount = @total, GrandTotal = @total WHERE TransactionID = @id`);
    }

    // بنود فاتورة البيع + خصم مخزونها (بلازور :951-984): ملاحظات البند
    // تسبقها فئته [Tier]، والخصم بكمية مقربة لأقرب عدد صحيح كما في بلازور.
    for (const line of lines) {
      await insertTransactionDetailTx(transaction, {
        transactionId,
        productId: line.productId,
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        totalAmount: line.totalAmount,
        pricingTier: line.pricingTier,
        selectedAlternativeId: line.selectedAlternativeId,
        notes: line.notes ? `[${line.pricingTier}] ${line.notes}` : `[${line.pricingTier}]`,
        deliveryDate: line.deliveryDate,
        deliveryDateIsCustom: line.deliveryDateIsCustom,
      });
      await adjustStockTx(transaction, {
        productId: line.productId,
        warehouseId: data.warehouseId,
        quantityChange: -Math.round(line.quantity),
        referenceId: transactionId,
        unitPrice: line.unitPrice,
        username: data.createdBy,
        referenceType: 'SaleInvoice',
      });
    }

    // تعليم منتجات العملاء المباعة IsSelected (بلازور :986-999)
    if (customerLinkedItems.length) {
      const ids = [...new Set(customerLinkedItems.map((l) => l.productId))];
      await transaction.request().query(
        `UPDATE Products SET IsSelected = 1 WHERE ProductID IN (${ids.join(',')})`);
    }

    for (const charge of chargesIn) {
      await insertAdditionalChargeTx(transaction, {
        transactionId, partyId: data.partyId, charge, createdBy: data.createdBy,
      });
    }

    // تطبيق السلف غير المطبقة المختارة (InvoiceService.cs:1000):
    // كل سلفة مختارة يجب أن تكون قائمة وغير مطبقة ولنفس العميل —
    // لا تجاهل صامت — ومجموع السلف + الدفعة الفورية لا يتجاوز
    // إجمالي الفاتورة أبدًا (يُفحص قبل أي تطبيق).
    let paidTotal = 0;
    const advanceIds = advanceIdsIn;
    const advances = [];
    for (const chargeId of advanceIds) {
      const advRes = await transaction.request()
        .input('chargeId', sql.Int, chargeId)
        .input('partyId', sql.Int, data.partyId)
        .query(`SELECT ChargeID, ChargeDescription, ChargeAmount, ChargeType FROM AdditionalCharges WITH (UPDLOCK, HOLDLOCK)
                WHERE ChargeID = @chargeId AND PartyID = @partyId AND TransactionID IS NULL
                  AND (ChargeType IS NULL OR ChargeType IN ('Advance', 'Inspection'))`);
      const adv = advRes.recordset[0];
      if (!adv) {
        throw badRequest('إحدى السلف المختارة غير متاحة أو مطبقة على فاتورة أخرى. حدّث قائمة السلف ثم حاول مرة أخرى.');
      }
      if (!(num(adv.ChargeAmount) > 0)) throw badRequest('قيمة إحدى السلف المختارة غير صالحة.');
      advances.push(adv);
    }
    const advancesTotal = money(advances.reduce((sum, adv) => sum + num(adv.ChargeAmount), 0));
    if (money(advancesTotal + instantPaidIn) > grandTotal) {
      throw badRequest('مجموع السلف المختارة والدفعة الفورية أكبر من إجمالي الفاتورة. قلّل السلف أو الدفعة ثم حاول مرة أخرى.');
    }
    for (const adv of advances) {
      const chargeId = adv.ChargeID;
      await transaction.request()
        .input('chargeId', sql.Int, chargeId)
        .input('transactionId', sql.Int, transactionId)
        .query(`UPDATE AdditionalCharges SET TransactionID = @transactionId, Status = N'Applied', AppliedToTransactionId = @transactionId WHERE ChargeID = @chargeId`);
      await transaction.request()
        .input('transactionId', sql.Int, transactionId)
        .input('amount', sql.Decimal(18, 2), money(adv.ChargeAmount))
        .input('notes', sql.NVarChar(sql.MAX), `تطبيق دفعة مقدمة: ${adv.ChargeDescription || ''}`)
        .input('createdBy', sql.NVarChar(50), data.createdBy)
        .query(`
          INSERT INTO Payments (TransactionID, PaymentDate, Amount, PaymentMethod, Notes, CreatedBy, CreatedAt)
          VALUES (@transactionId, GETDATE(), @amount, 'Advance', @notes, @createdBy, GETDATE())
        `);
      paidTotal = money(paidTotal + num(adv.ChargeAmount));
    }

    // الدفعة الفورية عند الإنشاء (InvoiceService.cs:1046)
    const instantPaid = await applyInstantPaymentTx(transaction, {
      transactionId, referenceNumber, data, isSale: true,
    });
    if (instantPaid > 0) paidTotal = money(paidTotal + instantPaid);

    if (paidTotal > 0) {
      await transaction.request()
        .input('transactionId', sql.Int, transactionId)
        .input('paidAmount', sql.Decimal(18, 2), paidTotal)
        .input('status', sql.NVarChar(20), computeInvoiceStatus(grandTotal, paidTotal))
        .query(`UPDATE Transactions SET PaidAmount = @paidAmount, InvoiceStatus = @status WHERE TransactionID = @transactionId`);
    }

    await auditTx(transaction, {
      actionType: 'Insert', primaryKey: transactionId, oldData: null,
      newData: { ReferenceNumber: referenceNumber, GrandTotal: grandTotal, TransactionType: 'Sale' },
      username: data.createdBy,
    });
    if (mirrorTransactionId) {
      await auditTx(transaction, {
        actionType: 'Insert', primaryKey: mirrorTransactionId, oldData: null,
        newData: { ReferenceType: `MirrorOf:${transactionId}`, TransactionType: 'Purchase' },
        username: data.createdBy,
      });
    }

    await transaction.commit();

    // SAL-03: إشعار إنشاء البيع + بدء التصنيع عند بنود عملاء، بعد
    // التثبيت فقط (InvoiceService.cs:1129-1131)
    await invoiceNotifications.notifyInvoiceCreated({
      createNotificationSmart: notificationsQueries.createNotificationSmart,
      transactionType: 'Sale',
      transactionId,
      referenceNumber,
      partyName: await fetchPartyName(pool, data.partyId),
      grandTotal,
      actor: data.createdBy,
      dueDate: dueDateIn || null,
      hasCustomerItems: customerLinkedItems.length > 0,
    });
    return {
      transactionId, mirrorTransactionId, referenceNumber, grandTotal,
      paidAmount: paidTotal, remainingAmount: money(grandTotal - paidTotal),
      invoiceStatus: computeInvoiceStatus(grandTotal, paidTotal),
    };
  } catch (err) {
    try { await transaction.rollback(); } catch (_) { /* تجاهل */ }
    throw err;
  }
}

async function insertAdditionalChargeTx(transaction, { transactionId, partyId, charge, createdBy }) {
  const chargeType = charge.chargeType != null && charge.chargeType !== ''
    ? String(charge.chargeType) : 'Other';
  await transaction.request()
    .input('transactionId', sql.Int, transactionId)
    .input('partyId', sql.Int, partyId)
    .input('chargeType', sql.NVarChar(50), chargeType)
    .input('chargeDescription', sql.NVarChar(255),
      String(charge.description != null ? charge.description : (charge.chargeDescription || '')).trim())
    .input('chargeAmount', sql.Decimal(18, 2),
      money(charge.amount != null ? charge.amount : charge.chargeAmount))
    .input('notes', sql.NVarChar(sql.MAX), charge.notes || null)
    .input('createdBy', sql.NVarChar(50), createdBy)
    .query(`
      INSERT INTO AdditionalCharges (TransactionID, PartyID, ChargeType, ChargeDescription, ChargeAmount, Status, AppliedToTransactionId, Notes, CreatedBy, CreatedAt)
      VALUES (@transactionId, @partyId, @chargeType, @chargeDescription, @chargeAmount, N'Applied', @transactionId, @notes, @createdBy, GETDATE())
    `);
}

// الدفعة الفورية عند الإنشاء: مبلغ وطريقة نموذج (نقدي/تحويل/فيزا)
// وخزينة نشطة إلزامية، وتُسجَّل دفعة + حركة خزينة في نفس المعاملة
// باتجاه نوع الفاتورة. لا يزيد المدفوع أبدًا بلا صف دفعة وحركة خزينة.
async function applyInstantPaymentTx(transaction, { transactionId, referenceNumber, data, isSale }) {
  const paidIn = money(data.paidAmount);
  if (paidIn < 0) throw badRequest('المبلغ المدفوع لا يمكن أن يكون سالباً.');
  if (!(paidIn > 0)) return 0;
  if (!data.cashBoxId) throw badRequest('يرجى اختيار الخزينة عند تسجيل دفعة فورية.');
  const methodIn = data.paymentMethod == null || data.paymentMethod === ''
    ? 'Cash' : String(data.paymentMethod);
  if (!FORM_PAYMENT_METHODS.has(methodIn)) {
    throw badRequest('طريقة الدفع في نموذج الفاتورة يجب أن تكون نقديًا أو تحويلًا أو فيزا.');
  }
  const cashBoxRes = await transaction.request()
    .input('cashBoxId', sql.Int, data.cashBoxId)
    .query(`SELECT CashBoxID, IsActive FROM CashBoxes WHERE CashBoxID = @cashBoxId`);
  const cashBox = cashBoxRes.recordset[0];
  if (!cashBox) throw badRequest('الخزينة المختارة غير موجودة.');
  if (cashBox.IsActive === false || cashBox.IsActive === 0) {
    throw badRequest('الخزينة المختارة غير نشطة. اختر خزينة نشطة.');
  }
  if (data.cashBoxId) {
    // ملاحظة تحصيل/سداد تلقائية مع الشريحة والنسبة ثم ملاحظة المستخدم
    const grand = money(invoice.GrandTotal);
    const paidBefore = money(invoice.PaidAmount);
    const tierAmounts = [money(grand * 0.7), money(grand * 0.2)];
    tierAmounts.push(money(grand - tierAmounts[0] - tierAmounts[1]));
    let tierStart = 0;
    const tierParts = [];
    let toAllocate = amount;
    for (let i = 0; i < 3 && toAllocate > 0; i++) {
      const tierPaidBefore = Math.max(0, Math.min(tierAmounts[i], money(paidBefore - tierStart)));
      const tierRemaining = money(tierAmounts[i] - tierPaidBefore);
      if (tierRemaining > 0) {
        const allocated = Math.min(tierRemaining, toAllocate);
        tierParts.push(`الشريحة ${['الأولى 70%', 'الثانية 20%', 'الثالثة 10%'][i]}: ${formatN2(allocated)} ج`);
        toAllocate = money(toAllocate - allocated);
      }
      tierStart = money(tierStart + tierAmounts[i]);
    }
    const pct = grand === 0 ? 0 : Math.round((amount / grand) * 1000) / 10;
    const autoNote = `${invoice.TransactionType === 'Sale' ? 'تحصيل' : 'سداد'} `
      + `${formatN2(amount)} ج (${pct}% من إجمالي الفاتورة)`
      + (tierParts.length ? ` — ${tierParts.join('، ')}` : '');
    const finalNotes = data.notes && String(data.notes).trim()
      ? `${autoNote}\n${String(data.notes).trim()}`
      : autoNote;

    const payRes = await transaction.request()
      .input('transactionId', sql.Int, transactionId)
      .input('amount', sql.Decimal(18, 2), paidIn)
      .input('paymentMethod', sql.NVarChar(50), methodIn)
      .input('notes', sql.NVarChar(sql.MAX), isSale ? 'دفعة عند إنشاء الفاتورة' : 'دفعة عند إنشاء فاتورة الشراء')
      .input('createdBy', sql.NVarChar(50), data.createdBy)
      .query(`
        INSERT INTO Payments (TransactionID, PaymentDate, Amount, PaymentMethod, Notes, CreatedBy, CreatedAt)
        OUTPUT INSERTED.PaymentID
        VALUES (@transactionId, GETDATE(), @amount, @paymentMethod, @notes, @createdBy, GETDATE())
      `);
    const paymentId = payRes.recordset[0].PaymentID;
    await transaction.request()
      .input('cashBoxId', sql.Int, data.cashBoxId)
      .input('paymentId', sql.Int, paymentId)
      .input('referenceId', sql.Int, transactionId)
      .input('amount', sql.Decimal(18, 2), paidIn)
      .input('notes', sql.NVarChar(500), isSale ? `تحصيل فاتورة ${referenceNumber}` : `سداد فاتورة شراء ${referenceNumber}`)
      .input('createdBy', sql.NVarChar(50), data.createdBy)
      .query(`
        INSERT INTO CashboxTransactions
          (CashBoxID, PaymentID, ReferenceID, ReferenceType, TransactionType, Amount, TransactionDate, Notes, CreatedBy, CreatedAt)
        VALUES (@cashBoxId, @paymentId, @referenceId, '${isSale ? 'SaleInvoice' : 'PurchaseInvoice'}', N'${isSale ? 'قبض' : 'صرف'}', @amount, GETDATE(), @notes, @createdBy, GETDATE())
      `);
  }
  return paidIn;
}

// إضافة دفعة — AddPaymentAsync (InvoiceService.cs:2276) + اتجاه
// CreatePaymentAsync (PaymentService.cs:663): حد بالمتبقي، رفض على
// الملغاة، وحركة خزينة في نفس المعاملة. الخزينة إلزامية قبل أي كتابة،
// وطريقة الدفع من المجموعة القابلة للاختيار فقط (PaymentMethods.
// Selectable — Advance نظامية ولا تُقبل يدويًا). الاتجاه من نوع
// الفاتورة كما في بلازور: البيع «قبض»/SaleInvoice، وما عداه (شراء
// ومرتجعات) «صرف»/PurchaseInvoice.
const SELECTABLE_PAYMENT_METHODS = new Set(['Cash', 'Bank', 'Visa', 'InstaPay', 'Credit', 'Other']);

async function addPayment(data) {
  const amount = money(data.amount);
  if (!(amount > 0)) throw badRequest('المبلغ يجب أن يكون أكبر من صفر.');
  if (!data.cashBoxId) throw badRequest('يرجى اختيار الخزينة.');
  const paymentMethod = data.paymentMethod == null || data.paymentMethod === ''
    ? 'Cash' : String(data.paymentMethod);
  if (!SELECTABLE_PAYMENT_METHODS.has(paymentMethod)) {
    throw badRequest('طريقة الدفع غير صالحة.');
  }

  const pool = await connectDB();
  const transaction = new sql.Transaction(pool);

  try {
    await transaction.begin();

    const cur = await transaction.request()
      .input('id', sql.Int, data.transactionId)
      .query(`SELECT t.TransactionID, t.ReferenceNumber, t.TransactionType,
                     t.GrandTotal, t.PaidAmount, t.InvoiceStatus, party.PartyName
              FROM Transactions t WITH (UPDLOCK, HOLDLOCK)
              LEFT JOIN Parties party ON t.PartyID = party.PartyID
              WHERE t.TransactionID = @id`);
    const invoice = cur.recordset[0];
    if (!invoice) throw notFoundError('الفاتورة غير موجودة.');
    if (invoice.InvoiceStatus === 'Cancelled') throw badRequest('لا يمكن إضافة دفعة لفاتورة ملغية.');

    const remaining = money(num(invoice.GrandTotal) - num(invoice.PaidAmount));
    if (remaining <= 0) throw badRequest('الفاتورة مسددة بالكامل ولا يوجد مبلغ متبقٍ للدفع.');
    if (amount > remaining) throw badRequest(`المبلغ أكبر من المتبقي (${formatN2(remaining)}).`);

    const cashBoxRes = await transaction.request()
      .input('cashBoxId', sql.Int, data.cashBoxId)
      .query(`SELECT CashBoxID, IsActive FROM CashBoxes WHERE CashBoxID = @cashBoxId`);
    const cashBox = cashBoxRes.recordset[0];
    if (!cashBox) throw badRequest('الخزينة المختارة غير موجودة.');
    if (cashBox.IsActive === false || cashBox.IsActive === 0) {
      throw badRequest('الخزينة المختارة غير نشطة. اختر خزينة نشطة.');
    }

    // ملاحظة تحصيل/سداد تلقائية مع الشريحة والنسبة ثم ملاحظة المستخدم
    const grand = money(invoice.GrandTotal);
    const paidBefore = money(invoice.PaidAmount);
    const tierAmounts = [money(grand * 0.7), money(grand * 0.2)];
    tierAmounts.push(money(grand - tierAmounts[0] - tierAmounts[1]));
    let tierStart = 0;
    const tierParts = [];
    let toAllocate = amount;
    for (let i = 0; i < 3 && toAllocate > 0; i++) {
      const tierPaidBefore = Math.max(0, Math.min(tierAmounts[i], money(paidBefore - tierStart)));
      const tierRemaining = money(tierAmounts[i] - tierPaidBefore);
      if (tierRemaining > 0) {
        const allocated = Math.min(tierRemaining, toAllocate);
        tierParts.push(`الشريحة ${['الأولى 70%', 'الثانية 20%', 'الثالثة 10%'][i]}: ${formatN2(allocated)} ج`);
        toAllocate = money(toAllocate - allocated);
      }
      tierStart = money(tierStart + tierAmounts[i]);
    }
    const pct = grand === 0 ? 0 : Math.round((amount / grand) * 1000) / 10;
    const autoNote = `${invoice.TransactionType === 'Sale' ? 'تحصيل' : 'سداد'} `
      + `${formatN2(amount)} ج (${pct}% من إجمالي الفاتورة)`
      + (tierParts.length ? ` — ${tierParts.join('، ')}` : '');
    const finalNotes = data.notes && String(data.notes).trim()
      ? `${autoNote}\n${String(data.notes).trim()}`
      : autoNote;

    const payRes = await transaction.request()
      .input('transactionId', sql.Int, data.transactionId)
      .input('paymentDate', sql.DateTime, data.paymentDate || new Date())
      .input('amount', sql.Decimal(18, 2), amount)
      .input('paymentMethod', sql.NVarChar(50), paymentMethod)
      .input('notes', sql.NVarChar(sql.MAX), finalNotes)
      .input('createdBy', sql.NVarChar(50), data.createdBy)
      .query(`
        INSERT INTO Payments (TransactionID, PaymentDate, Amount, PaymentMethod, Notes, CreatedBy, CreatedAt)
        OUTPUT INSERTED.PaymentID
        VALUES (@transactionId, @paymentDate, @amount, @paymentMethod, @notes, @createdBy, GETDATE())
      `);
    const paymentId = payRes.recordset[0].PaymentID;

    const isSale = invoice.TransactionType === 'Sale';
    await transaction.request()
      .input('cashBoxId', sql.Int, data.cashBoxId)
      .input('paymentId', sql.Int, paymentId)
      .input('transactionId', sql.Int, data.transactionId)
      .input('amount', sql.Decimal(18, 2), amount)
      .input('notes', sql.NVarChar(500), `${isSale ? 'تحصيل' : 'سداد'} فاتورة ${invoice.ReferenceNumber || ''}`)
      .input('createdBy', sql.NVarChar(50), data.createdBy)
      .input('paymentDate', sql.DateTime, data.paymentDate || new Date())
      .query(`
        INSERT INTO CashboxTransactions
          (CashBoxID, PaymentID, ReferenceID, ReferenceType, TransactionType, Amount, TransactionDate, Notes, CreatedBy, CreatedAt)
        VALUES (@cashBoxId, @paymentId, @transactionId, '${isSale ? 'SaleInvoice' : 'PurchaseInvoice'}', N'${isSale ? 'قبض' : 'صرف'}', @amount, @paymentDate, @notes, @createdBy, GETDATE())
      `);

    const newPaid = money(num(invoice.PaidAmount) + amount);
    await transaction.request()
      .input('transactionId', sql.Int, data.transactionId)
      .input('paidAmount', sql.Decimal(18, 2), newPaid)
      .input('status', sql.NVarChar(20), computeInvoiceStatus(num(invoice.GrandTotal), newPaid))
      .query(`UPDATE Transactions SET PaidAmount = @paidAmount, InvoiceStatus = @status WHERE TransactionID = @transactionId`);

    await transaction.request()
      .input('primaryKey', sql.NVarChar(100), String(paymentId))
      .input('newData', sql.NVarChar(sql.MAX), JSON.stringify({
        TransactionID: invoice.TransactionID,
        ReferenceNumber: invoice.ReferenceNumber,
        Amount: amount, PaymentMethod: paymentMethod,
        CashBoxID: data.cashBoxId, Notes: finalNotes,
      }))
      .input('username', sql.NVarChar(100), data.createdBy)
      .query(`
        INSERT INTO [dbo].[Audit_Log]
          (TableName, ActionType, PrimaryKeyValue, OldData, NewData,
           ActionDate, LoginName, AppName, AccessUserName)
        VALUES ('Payments', 'Insert', @primaryKey, NULL, @newData,
                GETDATE(), @username, N'COCOBOLO Flutter', @username)
      `);

    await transaction.commit();

    // إشعار الأدمن وAccountManager — فشله لا يكسر الدفعة
    for (const role of ['Admin', 'AccountManager']) {
      try {
        await notificationsQueries.createNotificationSmart({
          title: 'إشعار مدفوعات',
          message: `تم تسجيل ${invoice.TransactionType === 'Sale' ? 'تحصيل' : 'سداد'} `
            + `بقيمة ${formatN2(amount)} ج لفاتورة ${invoice.ReferenceNumber || ''}`
            + `${invoice.PartyName ? ` — ${invoice.PartyName}` : ''} بواسطة ${data.createdBy}`,
          createdBy: data.createdBy,
          // إشعار دفعة: النموذج والجدول والرقم للدفعة نفسها حتى
          // يفتح ضغط الإشعار سندها لا الفاتورة
          formName: 'frm_Payments',
          relatedTable: 'Payments',
          relatedId: paymentId,
        }, role);
      } catch (err) {
        console.error('payment notify:', err.message);
      }
    }
    return {
      paymentId,
      paidAmount: newPaid,
      remainingAmount: money(num(invoice.GrandTotal) - newPaid),
      invoiceStatus: computeInvoiceStatus(num(invoice.GrandTotal), newPaid),
    };
  } catch (err) {
    try { await transaction.rollback(); } catch (_) { /* تجاهل */ }
    throw err;
  }
}

// إلغاء فاتورة — CancelInvoiceAsync (InvoiceService.cs:2024): ممنوع على المسددة
// بالكامل؛ إعادة مخزون البيع، إلغاء فاتورة الشراء المرآة، فكّ الدفعات المقدمة
// وعروض الأسعار — وسندات قبض الخزينة لا تُعكَس (كبلازور تمامًا).
async function cancelTransaction(transactionId, reason, username) {
  const pool = await connectDB();
  const transaction = new sql.Transaction(pool);
  const usernameVal = username || 'System';

  try {
    await transaction.begin();

    const headRes = await transaction.request()
      .input('id', sql.Int, transactionId)
      .query(`SELECT * FROM Transactions WITH (UPDLOCK, HOLDLOCK) WHERE TransactionID = @id`);
    const invoice = headRes.recordset[0];
    if (!invoice) throw notFoundError('الفاتورة غير موجودة.');
    if (invoice.InvoiceStatus === 'Cancelled') throw badRequest('الفاتورة ملغية بالفعل.');
    if (num(invoice.GrandTotal) > 0 && num(invoice.PaidAmount) >= num(invoice.GrandTotal)) {
      throw badRequest('لا يمكن إلغاء فاتورة مسددة بالكامل.');
    }

    const detailsRes = await transaction.request()
      .input('id', sql.Int, transactionId)
      .query(`SELECT ProductID, Quantity, UnitPrice FROM TransactionDetails WHERE TransactionID = @id`);
    const details = detailsRes.recordset;
    let mirrorCancelled = false;

    if (invoice.TransactionType === 'Sale') {
      for (const d of details) {
        await adjustStockTx(transaction, {
          productId: d.ProductID,
          warehouseId: invoice.WarehouseID,
          quantityChange: Math.round(num(d.Quantity)),
          referenceId: transactionId,
          unitPrice: d.UnitPrice,
          username: usernameVal,
          referenceType: 'SaleInvoiceCancel',
        });
      }
      const productIds = [...new Set(details.map((d) => Number(d.ProductID)).filter((x) => x > 0))];
      if (productIds.length) {
        await transaction.request().query(
          `UPDATE Products SET IsSelected = 0 WHERE ProductID IN (${productIds.join(',')}) AND Customer IS NOT NULL`);
      }

      const mirrorRes = await transaction.request()
        .input('refType', sql.NVarChar(80), `MirrorOf:${transactionId}`)
        .query(`SELECT TOP 1 * FROM Transactions WHERE ReferenceType = @refType`);
      const mirror = mirrorRes.recordset[0];
      if (mirror && mirror.InvoiceStatus !== 'Cancelled') {
        const mDetailsRes = await transaction.request()
          .input('id', sql.Int, mirror.TransactionID)
          .query(`SELECT ProductID, Quantity, UnitPrice FROM TransactionDetails WHERE TransactionID = @id`);
        for (const d of mDetailsRes.recordset) {
          await adjustStockTx(transaction, {
            productId: d.ProductID,
            warehouseId: mirror.WarehouseID,
            quantityChange: -Math.round(num(d.Quantity)),
            referenceId: mirror.TransactionID,
            unitPrice: d.UnitPrice,
            username: usernameVal,
            referenceType: 'PurchaseInvoiceCancel',
          });
        }
        await transaction.request()
          .input('id', sql.Int, mirror.TransactionID)
          .input('username', sql.NVarChar(50), usernameVal)
          .query(`UPDATE Transactions SET InvoiceStatus = 'Cancelled',
                    EditReason = N'إلغاء تلقائي مع فاتورة البيع', EditBy = @username, EditAt = GETDATE()
                  WHERE TransactionID = @id`);
        await auditTx(transaction, {
          actionType: 'Cancel',
          primaryKey: mirror.TransactionID,
          oldData: { InvoiceStatus: mirror.InvoiceStatus },
          newData: { InvoiceStatus: 'Cancelled', Reason: 'إلغاء تلقائي مع فاتورة البيع' },
          username: usernameVal,
        });
        mirrorCancelled = true;
      }
    }

    if (invoice.TransactionType === 'Purchase' && invoice.IsDelivered
      && (invoice.ReferenceType === 'PurchaseInvoice' || !invoice.ReferenceType)) {
      for (const d of details) {
        await adjustStockTx(transaction, {
          productId: d.ProductID,
          warehouseId: invoice.WarehouseID,
          quantityChange: -Math.round(num(d.Quantity)),
          referenceId: transactionId,
          unitPrice: d.UnitPrice,
          username: usernameVal,
          referenceType: 'PurchaseInvoiceCancel',
        });
      }
    }

    // فكّ الدفعات المقدمة: فكّ ربط الرسم وحذف صف الدفعة (InvoiceService.cs:2111)
    const advRes = await transaction.request()
      .input('id', sql.Int, transactionId)
      .query(`SELECT PaymentID, Amount FROM Payments WHERE TransactionID = @id AND PaymentMethod = 'Advance'`);
    for (const adv of advRes.recordset) {
      await transaction.request()
        .input('id', sql.Int, transactionId)
        .input('partyId', sql.Int, invoice.PartyID)
        .input('amount', sql.Decimal(18, 2), money(adv.Amount))
        .query(`UPDATE TOP (1) AdditionalCharges SET TransactionID = NULL, Status = N'Paid', AppliedToTransactionId = NULL
                WHERE TransactionID = @id AND PartyID = @partyId AND ChargeAmount = @amount
                  AND (ChargeType IS NULL OR ChargeType IN ('Advance', 'Inspection'))`);
      await transaction.request()
        .input('paymentId', sql.Int, adv.PaymentID)
        .query(`DELETE FROM Payments WHERE PaymentID = @paymentId`);
    }

    // فكّ عروض الأسعار المرتبطة وإعادتها «مقبول» (InvoiceService.cs:2131)
    let quotationNote = '';
    if (invoice.TransactionType === 'Sale') {
      const qRes = await transaction.request()
        .input('id', sql.Int, transactionId)
        .query(`SELECT QuotationID, ReferenceNumber FROM Quotations WHERE InvoiceID = @id`);
      for (const q of qRes.recordset) {
        quotationNote += `، وفُك ارتباط عرض السعر ${q.ReferenceNumber} وأُعيد لحالة «مقبول»`;
      }
      if (qRes.recordset.length) {
        await transaction.request()
          .input('id', sql.Int, transactionId)
          .query(`UPDATE Quotations SET InvoiceID = NULL, Status = 'Accepted' WHERE InvoiceID = @id`);
      }
    }

    await transaction.request()
      .input('id', sql.Int, transactionId)
      .input('reason', sql.NVarChar(500), reason || null)
      .input('username', sql.NVarChar(50), usernameVal)
      .query(`UPDATE Transactions SET InvoiceStatus = 'Cancelled', EditReason = @reason,
                EditBy = @username, EditAt = GETDATE() WHERE TransactionID = @id`);
    await auditTx(transaction, {
      actionType: 'Cancel',
      primaryKey: transactionId,
      oldData: { InvoiceStatus: invoice.InvoiceStatus },
      newData: { InvoiceStatus: 'Cancelled', Reason: reason || '' },
      username: usernameVal,
    });

    await transaction.commit();

    // SAL-03: إشعار إلغاء الفاتورة الرئيسة بعد التثبيت فقط
    // (InvoiceService.cs:2230-2231) — لا إشعار منفصل للمرآة.
    await invoiceNotifications.notifyInvoiceCancelled({
      createNotificationSmart: notificationsQueries.createNotificationSmart,
      transactionType: invoice.TransactionType,
      transactionId,
      referenceNumber: invoice.ReferenceNumber,
      partyName: await fetchPartyName(pool, invoice.PartyID),
      grandTotal: invoice.GrandTotal,
      actor: usernameVal,
      reason: reason || '',
    });

    let message;
    if (invoice.TransactionType === 'Sale') {
      message = mirrorCancelled
        ? 'تم إلغاء الفاتورة وفاتورة الشراء المرآة وإعادة المخزون.'
        : 'تم إلغاء الفاتورة وإعادة المخزون بدون وجود فاتورة شراء مرآة مرتبطة.';
      if (quotationNote) message += `${quotationNote}.`;
    } else {
      message = 'تم إلغاء فاتورة الشراء ومعالجة المخزون حسب حالة الاستلام.';
    }
    return { message };
  } catch (err) {
    try { await transaction.rollback(); } catch (_) { /* تجاهل */ }
    throw err;
  }
}

// ملخص الفواتير
async function getTransactionsSummary(type = null) {
  const pool = await connectDB();
  const request = pool.request();

  let whereClause = '';
  if (type) {
    whereClause = `WHERE TransactionType = @type`;
    request.input('type', sql.VarChar(20), type);
  }

  const result = await request.query(`
    SELECT
      COUNT(*) as totalCount,
      ISNULL(SUM(GrandTotal), 0) as totalAmount,
      ISNULL(SUM(PaidAmount), 0) as totalPaid,
      ISNULL(SUM(GrandTotal - PaidAmount), 0) as totalRemaining
    FROM Transactions
    ${whereClause}
  `);
  return result.recordset[0];
}

// ═══════════════════════════════════════════════════════════
// 🧾 نظام طلبات تعديل الفواتير (Edit Status)
// ═══════════════════════════════════════════════════════════

// طلب تعديل فاتورة بيع: حق عرض الفاتورة شرط، ولا طلب لملغاة أو
// مسددة بالكامل، ولا كتابة فوق طلب معلق (1) أو معتمد (2) قائم.
// الإشعار للمعتمدين (Admin + AccountManager) لا لمدير الإنتاج.
async function requestEdit(transactionId, requestedBy, reason, auth) {
  if (!String(reason || '').trim()) throw badRequest('سبب طلب التعديل مطلوب.');
  if (auth && !invoicePolicy.canRequestEdit(auth)) {
    throw Object.assign(new Error('ليس لديك صلاحية عرض هذه الفاتورة.'), { statusCode: 403 });
  }
  const pool = await connectDB();
  const current = await pool.request().input('id', sql.Int, transactionId).query(`
    SELECT t.TransactionID, t.TransactionType, t.InvoiceStatus, t.ReferenceNumber,
           t.PartyID, t.GrandTotal, t.PaidAmount, t.EditStatus, p.PartyName
    FROM Transactions t
    INNER JOIN Parties p ON t.PartyID = p.PartyID
    WHERE t.TransactionID = @id
  `);
  const invoice = current.recordset[0];
  if (!invoice) throw notFoundError('الفاتورة غير موجودة.');
  if (invoice.TransactionType !== 'Sale') throw badRequest('طلب التعديل متاح لفواتير البيع فقط.');
  if (invoice.InvoiceStatus === 'Cancelled') throw badRequest('لا يمكن طلب تعديل فاتورة ملغية.');
  if (invoice.InvoiceStatus === 'Paid' || isFullyPaid(invoice.GrandTotal, invoice.PaidAmount)) {
    throw badRequest('لا يمكن طلب تعديل فاتورة مسددة بالكامل.');
  }
  if (Number(invoice.EditStatus) === 1) throw badRequest('يوجد طلب تعديل معلق لهذه الفاتورة بالفعل.');
  if (Number(invoice.EditStatus) === 2) throw badRequest('يوجد طلب تعديل معتمد لهذه الفاتورة بالفعل. نفّذ التعديل الكامل بدل إنشاء طلب جديد.');

  const updated = await pool.request()
    .input('id', sql.Int, transactionId)
    .input('editBy', sql.NVarChar(100), requestedBy)
    .input('editReason', sql.NVarChar(500), String(reason).trim())
    .query(`
      UPDATE Transactions SET
        EditStatus = 1, EditBy = @editBy,
        EditRequestDate = GETDATE(), EditReason = @editReason,
        EditReviewedBy = NULL, EditReviewedAt = NULL,
        EditReviewNotes = NULL, EditDone = NULL
      WHERE TransactionID = @id AND ISNULL(EditStatus, 0) NOT IN (1, 2);

      INSERT INTO [dbo].[Audit_Log]
        (TableName, ActionType, PrimaryKeyValue, OldData, NewData,
         ActionDate, LoginName, AppName, AccessUserName)
      VALUES
        (N'Transactions', N'EditRequest', CONVERT(NVARCHAR(100), @id), NULL,
         (SELECT @editReason AS Reason, @editBy AS RequestedBy FOR JSON PATH, WITHOUT_ARRAY_WRAPPER),
         GETDATE(), @editBy, N'COCOBOLO Flutter', @editBy);
    `);
  if (!updated.rowsAffected || !updated.rowsAffected[0]) {
    throw badRequest('يوجد طلب تعديل قائم لهذه الفاتورة بالفعل.');
  }

  const message = `طلب تعديل الفاتورة ${invoice.ReferenceNumber || `#${transactionId}`} للعميل ${invoice.PartyName} بواسطة ${requestedBy}.\nالسبب: ${String(reason).trim()}`;
  for (const role of ['Admin', 'AccountManager']) {
    try {
      await notificationsQueries.createNotificationSmart({
        title: 'طلب تعديل فاتورة',
        message,
        createdBy: requestedBy,
        formName: 'sales/invoices',
        relatedTable: 'Transactions',
        relatedId: transactionId,
      }, role);
    } catch (e) { console.error('invoice edit request notify:', e.message); }
  }
  return true;
}

// قائمة طلبات التعديل المعلقة (بيع غير ملغي فقط)
async function getPendingEditRequests() {
  const pool = await connectDB();
  const result = await pool.request().query(`
    SELECT t.TransactionID, t.TransactionDate, t.GrandTotal, t.PaidAmount,
           t.ReferenceNumber, t.InvoiceStatus,
           t.EditBy, t.EditRequestDate, t.EditReason,
           p.PartyName AS ClientName
    FROM Transactions t
    INNER JOIN Parties p ON t.PartyID = p.PartyID
    WHERE t.EditStatus = 1 AND t.TransactionType = 'Sale'
      AND ISNULL(t.InvoiceStatus, '') <> 'Cancelled'
    ORDER BY t.EditRequestDate DESC
  `);
  return result.recordset;
}

async function processEditRequest(transactionId, approved, reviewer, notes) {
  const pool = await connectDB();
  const current = await pool.request().input('id', sql.Int, transactionId).query(`
    SELECT t.TransactionID, t.ReferenceNumber, t.EditBy, t.EditStatus,
           t.TransactionType, t.InvoiceStatus, t.GrandTotal, t.PaidAmount,
           p.PartyName
    FROM Transactions t
    INNER JOIN Parties p ON t.PartyID = p.PartyID
    WHERE t.TransactionID = @id
  `);
  const invoice = current.recordset[0];
  if (!invoice) throw notFoundError('الفاتورة غير موجودة.');
  if (Number(invoice.EditStatus) !== 1) throw badRequest('طلب التعديل ليس معلقاً.');
  if (invoice.InvoiceStatus === 'Cancelled') throw badRequest('لا يمكن مراجعة طلب تعديل فاتورة ملغية.');
  if (approved && (invoice.InvoiceStatus === 'Paid'
    || isFullyPaid(invoice.GrandTotal, invoice.PaidAmount))) {
    throw badRequest('لا يمكن الموافقة على تعديل فاتورة مسددة بالكامل.');
  }

  const status = approved ? 2 : 3;
  const action = approved ? 'EditApprove' : 'EditReject';
  const done = approved
    ? `تمت الموافقة بواسطة ${reviewer}`
    : `تم الرفض بواسطة ${reviewer}${notes ? ` - السبب: ${notes}` : ''}`;

  const updated = await pool.request()
    .input('id', sql.Int, transactionId)
    .input('status', sql.Int, status)
    .input('reviewer', sql.NVarChar(100), reviewer)
    .input('notes', sql.NVarChar(500), notes || null)
    .input('done', sql.NVarChar(500), done)
    .input('action', sql.NVarChar(50), action)
    .query(`
      UPDATE Transactions SET
        EditStatus = @status, EditReviewedBy = @reviewer,
        EditReviewedAt = GETDATE(), EditReviewNotes = @notes,
        EditDone = @done
      WHERE TransactionID = @id AND EditStatus = 1;

      INSERT INTO [dbo].[Audit_Log]
        (TableName, ActionType, PrimaryKeyValue, OldData, NewData,
         ActionDate, LoginName, AppName, AccessUserName)
      VALUES
        (N'Transactions', @action, CONVERT(NVARCHAR(100), @id), NULL,
         (SELECT @reviewer AS ReviewedBy, @notes AS Notes, @status AS Status FOR JSON PATH, WITHOUT_ARRAY_WRAPPER),
         GETDATE(), @reviewer, N'COCOBOLO Flutter', @reviewer);
    `);
  if (!updated.rowsAffected || !updated.rowsAffected[0]) {
    throw badRequest('طلب التعديل ليس معلقاً.');
  }

  if (invoice.EditBy && String(invoice.EditBy).toLowerCase() !== String(reviewer).toLowerCase()) {
    const title = approved
      ? 'تمت الموافقة على طلب تعديل الفاتورة'
      : 'تم رفض طلب تعديل الفاتورة';
    let message = approved
      ? `تمت الموافقة بواسطة ${reviewer} على طلب تعديل الفاتورة ${invoice.ReferenceNumber || transactionId} للعميل ${invoice.PartyName}.`
      : `تم رفض طلب تعديل الفاتورة ${invoice.ReferenceNumber || transactionId} للعميل ${invoice.PartyName} بواسطة ${reviewer}.`;
    if (notes) message += `\n${approved ? 'ملاحظات المراجعة' : 'سبب / ملاحظات الرفض'}: ${notes}`;
    try {
      await notificationsQueries.createNotification({
        title,
        message,
        recipientUser: invoice.EditBy,
        createdBy: reviewer,
        formName: 'sales/invoices',
        relatedTable: 'Transactions',
        relatedId: transactionId,
      });
    } catch (e) { console.error('invoice edit decision notify:', e.message); }
  }
  return true;
}

async function approveEditRequest(transactionId, approvedBy, notes = null) {
  return processEditRequest(transactionId, true, approvedBy, notes);
}

async function rejectEditRequest(transactionId, rejectedBy, reason) {
  return processEditRequest(transactionId, false, rejectedBy, reason);
}

// تطبيق تعديل سريع (موعد تسليم + خصم): الفرونت الحالي يستخدمه،
// فلا يُحذف، لكنه مغلق بقيود التعديل الكامل نفسها — بوابة
// Admin/AccountManager في المسار، سبب إلزامي، لا ملغاة ولا مسددة،
// خصم بصيغته كما أُدخل بلا تقريب، إجمالي جديد لا يقل عن المدفوع،
// إعادة حساب خادمية وحالة سداد وسجل تدقيق.
async function applyInvoiceEdit({
  transactionId,
  dueDate,
  discountPercentage,
  discountAmount,
  discountEntryMode,
  reason,
  editedBy,
}) {
  if (!String(reason || '').trim()) throw badRequest('سبب التعديل إلزامي.');
  const pool = await connectDB();
  const transaction = new sql.Transaction(pool);
  try {
    await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    const curRes = await transaction.request()
      .input('id', sql.Int, transactionId)
      .query(`SELECT TransactionID, TransactionType, InvoiceStatus, TotalAmount,
                     TotalChargesAmount, DiscountPercentage, DiscountAmount,
                     GrandTotal, PaidAmount, DueDate, EditStatus
              FROM Transactions WITH (UPDLOCK, HOLDLOCK) WHERE TransactionID = @id`);
    const cur = curRes.recordset[0];
    if (!cur) throw notFoundError('الفاتورة غير موجودة.');
    if (cur.InvoiceStatus === 'Cancelled') throw badRequest('لا يمكن تعديل فاتورة ملغية.');
    if (cur.InvoiceStatus === 'Paid' || isFullyPaid(cur.GrandTotal, cur.PaidAmount)) {
      throw badRequest('لا يمكن تعديل فاتورة مسددة بالكامل.');
    }

    const totalAmount = money(cur.TotalAmount);
    // الرسوم القائمة من جدولها لا من ترويسة قد تنحرف
    const chargesRes = await transaction.request()
      .input('id', sql.Int, transactionId)
      .query(`SELECT ISNULL(SUM(ChargeAmount), 0) AS Total FROM AdditionalCharges WHERE TransactionID = @id`);
    const totalCharges = money(chargesRes.recordset[0]?.Total ?? cur.TotalChargesAmount);

    let newDiscPct = cur.DiscountPercentage;
    let newDiscAmt = money(cur.DiscountAmount);
    const hasAmount = discountAmount !== undefined && discountAmount !== null && discountAmount !== '';
    const hasPct = discountPercentage !== undefined && discountPercentage !== null && discountPercentage !== '';
    if (hasAmount || hasPct) {
      validateDiscountInput({
        totalAmount,
        discountAmount: hasAmount ? discountAmount : null,
        discountPercentage: hasPct ? discountPercentage : null,
        discountEntryMode: discountEntryMode || (hasAmount && !hasPct ? 'amount' : 'percent'),
      });
      const calc = calculateInvoiceDiscount({
        totalAmount,
        discountAmount: hasAmount ? discountAmount : null,
        discountPercentage: hasPct ? discountPercentage : null,
        discountEntryMode: discountEntryMode || (hasAmount && !hasPct ? 'amount' : 'percent'),
      });
      newDiscAmt = calc.discountAmount;
      newDiscPct = calc.discountPercentage;
    }

    const netTotal = money(totalAmount - newDiscAmt);
    const grandTotal = money(netTotal + totalCharges);
    if (grandTotal < money(cur.PaidAmount)) {
      throw badRequest(`لا يمكن الحفظ: الإجمالي الجديد (${formatN2(grandTotal)} ج) أقل من المدفوع (${formatN2(cur.PaidAmount)} ج).`);
    }
    const invoiceStatus = computeInvoiceStatus(grandTotal, num(cur.PaidAmount));
    const editStatus = [1, 2].includes(Number(cur.EditStatus)) ? 4 : cur.EditStatus;

    const request = transaction.request()
      .input('id', sql.Int, transactionId)
      .input('editedBy', sql.NVarChar(100), editedBy || 'System')
      .input('reason', sql.NVarChar(500), String(reason).trim())
      .input('discPct', sql.Decimal(5, 2), newDiscPct)
      .input('discAmt', sql.Decimal(18, 2), newDiscAmt)
      .input('netTotal', sql.Decimal(18, 2), netTotal)
      .input('charges', sql.Decimal(18, 2), totalCharges)
      .input('grandTotal', sql.Decimal(18, 2), grandTotal)
      .input('invoiceStatus', sql.NVarChar(30), invoiceStatus)
      .input('editStatus', sql.Int, editStatus == null ? null : Number(editStatus));

    let setClause = `EditStatus = @editStatus,
      EditDone = CASE WHEN @editStatus = 4 THEN CONCAT(N'تم التعديل بواسطة ', @editedBy, N' بتاريخ ', FORMAT(GETDATE(), 'yyyy/MM/dd HH:mm')) ELSE EditDone END,
      EditBy = @editedBy, EditReason = @reason, EditAt = GETDATE(),
      DiscountPercentage = @discPct, DiscountAmount = @discAmt,
      NetTotalAmount = @netTotal, TotalChargesAmount = @charges,
      GrandTotal = @grandTotal, InvoiceStatus = @invoiceStatus`;

    if (dueDate !== undefined) {
      if (dueDate != null && dueDate !== '' && Number.isNaN(new Date(dueDate).getTime())) {
        throw badRequest('موعد التسليم غير صالح.');
      }
      request.input('dueDate', sql.DateTime, dueDate ? new Date(dueDate) : null);
      setClause += `, DueDate = @dueDate`;
    }

    await request.query(`UPDATE Transactions SET ${setClause} WHERE TransactionID = @id`);
    await auditTx(transaction, {
      actionType: 'ApplyEdit',
      primaryKey: transactionId,
      oldData: {
        DiscountPercentage: cur.DiscountPercentage, DiscountAmount: cur.DiscountAmount,
        GrandTotal: cur.GrandTotal, DueDate: cur.DueDate,
      },
      newData: {
        DiscountPercentage: newDiscPct, DiscountAmount: newDiscAmt,
        GrandTotal: grandTotal, DueDate: dueDate === undefined ? cur.DueDate : dueDate,
        Reason: String(reason).trim(),
      },
      username: editedBy || 'System',
    });
    await transaction.commit();
    return {
      grandTotal, discountAmount: newDiscAmt, discountPercentage: newDiscPct,
      remainingAmount: money(grandTotal - num(cur.PaidAmount)), invoiceStatus,
    };
  } catch (err) {
    try { await transaction.rollback(); } catch (_) { /* تجاهل */ }
    throw err;
  }
}

// التعديل المحدود فقط: ملاحظات / موعد استحقاق (تسليم) / حالة
// تسليم / طريقة دفع / فرصة مرتبطة. الخصم والأصناف والعميل ورقم
// الفاتورة والمخزن لا تتغير من هنا — محاولة تغيير الخصم تُرفض
// صراحة، وبقية الحقول المالية تُتجاهل. الملغاة لا تُعدَّل،
// والمسددة يجوز تعديلها المحدود (لا الكامل ولا الإلغاء).
async function updateTransaction(transactionId, data) {
  const pool = await connectDB();
  const curRes = await pool.request()
    .input('id', sql.Int, transactionId)
    .query(`SELECT TransactionID, TransactionType, DiscountPercentage, DiscountAmount, InvoiceStatus, EditStatus FROM Transactions WHERE TransactionID = @id`);
  const cur = curRes.recordset[0];
  if (!cur) return { success: false, status: 404, message: 'الفاتورة غير موجودة.' };
  if (cur.InvoiceStatus === 'Cancelled') return { success: false, status: 400, message: 'لا يمكن تعديل فاتورة ملغية.' };

  const hasAmount = data.discountAmount !== undefined && data.discountAmount !== null && data.discountAmount !== '';
  const hasPct = data.discountPercentage !== undefined && data.discountPercentage !== null && data.discountPercentage !== '';
  if ((hasAmount && money(data.discountAmount) !== money(cur.DiscountAmount))
    || (hasPct && num(data.discountPercentage) !== num(cur.DiscountPercentage))) {
    return {
      success: false, status: 400,
      message: 'الخصم لا يُعدَّل من التعديل المحدود. استخدم التعديل الكامل بصلاحية المدير أو مدير الحسابات.',
    };
  }

  const req = pool.request()
    .input('id', sql.Int, transactionId)
    .input('editedBy', sql.NVarChar(100), data.editedBy || data.createdBy || 'System');

  const sets = [
    'EditBy = @editedBy',
    'EditAt = GETDATE()',
    `EditDone = CONCAT(N'تم التعديل المحدود بواسطة ', @editedBy, N' بتاريخ ', FORMAT(GETDATE(), 'yyyy/MM/dd HH:mm'))`,
  ];

  if (data.notes !== undefined) {
    req.input('notes', sql.NVarChar(sql.MAX), data.notes || null);
    sets.push('Notes = @notes');
  }
  const dueIn = data.dueDate !== undefined ? data.dueDate
    : (data.deliveryDate !== undefined ? data.deliveryDate : undefined);
  if (dueIn !== undefined) {
    if (dueIn != null && dueIn !== '' && Number.isNaN(new Date(dueIn).getTime())) {
      return { success: false, status: 400, message: 'موعد التسليم غير صالح.' };
    }
    req.input('dueDate', sql.DateTime, dueIn ? new Date(dueIn) : null);
    sets.push('DueDate = @dueDate');
  }
  if (data.paymentMethod !== undefined) {
    const method = data.paymentMethod == null || data.paymentMethod === ''
      ? null : String(data.paymentMethod);
    if (method != null && !SELECTABLE_PAYMENT_METHODS.has(method)) {
      return { success: false, status: 400, message: 'طريقة الدفع غير صالحة.' };
    }
    req.input('payMethod', sql.NVarChar(50), method);
    sets.push('PaymentMethod = @payMethod');
  }
  if (data.isDelivered !== undefined) {
    req.input('isDelivered', sql.Bit, data.isDelivered ? 1 : 0);
    sets.push('IsDelivered = @isDelivered');
  }
  const opportunityIn = data.opportunityId !== undefined ? data.opportunityId
    : (data.OpportunityID !== undefined ? data.OpportunityID : undefined);
  if (opportunityIn !== undefined && cur.TransactionType === 'Sale') {
    // الاسم الفيزيائي للعمود OpportunityID كما في بقية الاستعلامات العاملة
    req.input('oppId', sql.Int, opportunityIn || null);
    sets.push('OpportunityID = @oppId');
  }

  await req.query(`UPDATE Transactions SET ${sets.join(', ')} WHERE TransactionID = @id`);
  return { success: true };
}

// تعديل سعر بند منفرد: الفرونت الحالي يستخدمه، فلا يُحذف، لكنه
// مغلق بقيود التعديل الكامل — بوابة Admin/AccountManager في
// المسار، سبب إلزامي، ملكية البند للفاتورة، سعر غير سالب، لا
// ملغاة ولا مسددة، إجمالي جديد لا يقل عن المدفوع، إعادة حساب
// بصيغة الخصم المخزنة وحالة سداد محدثة، كل ذلك ذرّيًا.
async function updateDetailPrice(transactionId, detailId, newUnitPrice, editedBy, changeReason) {
  if (!String(changeReason || '').trim()) {
    return { success: false, status: 400, message: 'سبب تعديل سعر البند إلزامي.' };
  }
  const price = Number(newUnitPrice);
  if (!Number.isFinite(price) || price < 0) {
    return { success: false, status: 400, message: 'السعر الجديد لا يمكن أن يكون سالباً.' };
  }
  const pool = await connectDB();
  const transaction = new sql.Transaction(pool);
  try {
    await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);

    const headRes = await transaction.request()
      .input('id', sql.Int, transactionId)
      .query(`SELECT TransactionID, InvoiceStatus, DiscountPercentage, DiscountAmount,
                     TotalChargesAmount, GrandTotal, PaidAmount, EditStatus
              FROM Transactions WITH (UPDLOCK, HOLDLOCK) WHERE TransactionID = @id`);
    const head = headRes.recordset[0];
    if (!head) {
      await transaction.rollback();
      return { success: false, status: 404, message: 'الفاتورة غير موجودة.' };
    }
    if (head.InvoiceStatus === 'Cancelled') {
      await transaction.rollback();
      return { success: false, status: 400, message: 'لا يمكن تعديل سعر بند في فاتورة ملغية.' };
    }
    if (head.InvoiceStatus === 'Paid' || isFullyPaid(head.GrandTotal, head.PaidAmount)) {
      await transaction.rollback();
      return { success: false, status: 400, message: 'لا يمكن تعديل سعر بند في فاتورة مسددة بالكامل.' };
    }

    const oldRes = await transaction.request()
      .input('detailId', sql.Int, detailId)
      .input('transactionId', sql.Int, transactionId)
      .query(`
        SELECT td.UnitPrice, td.ProductID, td.Quantity, td.TransactionID
        FROM TransactionDetails td WITH (UPDLOCK, HOLDLOCK)
        WHERE td.DetailID = @detailId AND td.TransactionID = @transactionId
      `);
    const old = oldRes.recordset[0];
    if (!old) {
      await transaction.rollback();
      return { success: false, status: 404, message: 'البند غير موجود في هذه الفاتورة.' };
    }

    // إعادة الحساب قبل الكتابة حتى لا يُحفظ سعر يجعل الإجمالي
    // أقل من المدفوع
    const sumReq = transaction.request()
      .input('id', sql.Int, transactionId)
      .input('detailId', sql.Int, detailId)
      .input('newPrice', sql.Decimal(18, 2), money(price));
    const sumResult = await sumReq.query(`
      SELECT ISNULL(SUM(CASE WHEN DetailID = @detailId THEN Quantity * @newPrice ELSE TotalAmount END), 0) AS SumTotal
      FROM TransactionDetails WHERE TransactionID = @id`);
    const sumTotal = money(sumResult.recordset[0].SumTotal);

    const chargesRes = await transaction.request()
      .input('id', sql.Int, transactionId)
      .query(`SELECT ISNULL(SUM(ChargeAmount), 0) AS Total FROM AdditionalCharges WHERE TransactionID = @id`);
    const charges = money(chargesRes.recordset[0]?.Total ?? head.TotalChargesAmount);

    let discPct = head.DiscountPercentage == null ? null : num(head.DiscountPercentage);
    let discAmt = money(head.DiscountAmount);
    if (discAmt > 0 && !(discPct > 0)) {
      if (discAmt > sumTotal) discAmt = sumTotal;
      discPct = null;
    } else if (discPct > 0) {
      discAmt = money(sumTotal * discPct / 100);
      if (discAmt > sumTotal) discAmt = sumTotal;
    } else {
      discAmt = 0;
      discPct = null;
    }
    const netTotal = money(sumTotal - discAmt);
    const grandTotal = money(netTotal + charges);
    if (grandTotal < money(head.PaidAmount)) {
      await transaction.rollback();
      return {
        success: false, status: 400,
        message: `لا يمكن الحفظ: الإجمالي الجديد (${formatN2(grandTotal)} ج) أقل من المدفوع (${formatN2(head.PaidAmount)} ج).`,
      };
    }
    const invoiceStatus = computeInvoiceStatus(grandTotal, num(head.PaidAmount));

    await transaction.request()
      .input('detailId', sql.Int, detailId)
      .input('transactionId', sql.Int, transactionId)
      .input('newPrice', sql.Decimal(18, 2), money(price))
      .query(`
        UPDATE TransactionDetails
        SET UnitPrice = @newPrice,
            TotalAmount = ROUND(Quantity * @newPrice, 2)
        WHERE DetailID = @detailId AND TransactionID = @transactionId
      `);

    try {
      await transaction.request()
        .input('productId', sql.Int, old.ProductID)
        .input('priceType', sql.NVarChar(20), 'Sale')
        .input('oldPrice', sql.Decimal(18, 2), old.UnitPrice)
        .input('newPrice', sql.Decimal(18, 2), money(price))
        .input('changedBy', sql.NVarChar(50), editedBy)
        .input('reason', sql.NVarChar(200), String(changeReason).trim().slice(0, 200))
        .query(`
          INSERT INTO PriceHistory (
            ProductID, PriceType, OldPrice, NewPrice,
            ChangedBy, ChangedAt, ChangeReason
          )
          VALUES (
            @productId, @priceType, @oldPrice, @newPrice,
            @changedBy, GETDATE(), @reason
          )
        `);
    } catch (e) {
      console.warn('PriceHistory insert failed (table may not exist):', e.message);
    }

    const editStatus = [1, 2].includes(Number(head.EditStatus)) ? 4 : head.EditStatus;
    await transaction.request()
      .input('id', sql.Int, transactionId)
      .input('totalAmt', sql.Decimal(18, 2), sumTotal)
      .input('discPct', sql.Decimal(5, 2), discPct)
      .input('discAmt', sql.Decimal(18, 2), discAmt)
      .input('netTotal', sql.Decimal(18, 2), netTotal)
      .input('charges', sql.Decimal(18, 2), charges)
      .input('grandTotal', sql.Decimal(18, 2), grandTotal)
      .input('invoiceStatus', sql.NVarChar(30), invoiceStatus)
      .input('editStatus', sql.Int, editStatus == null ? null : Number(editStatus))
      .input('editedBy', sql.NVarChar(100), editedBy || 'System')
      .input('reason', sql.NVarChar(500), String(changeReason).trim())
      .query(`
        UPDATE Transactions SET
          TotalAmount = @totalAmt,
          DiscountPercentage = @discPct,
          DiscountAmount = @discAmt,
          NetTotalAmount = @netTotal,
          TotalChargesAmount = @charges,
          GrandTotal = @grandTotal,
          InvoiceStatus = @invoiceStatus,
          EditStatus = @editStatus,
          EditBy = @editedBy,
          EditReason = @reason,
          EditAt = GETDATE()
        WHERE TransactionID = @id
      `);

    await auditTx(transaction, {
      actionType: 'DetailPriceEdit',
      primaryKey: transactionId,
      oldData: { DetailID: detailId, UnitPrice: old.UnitPrice, GrandTotal: head.GrandTotal },
      newData: {
        DetailID: detailId, UnitPrice: money(price), GrandTotal: grandTotal,
        Reason: String(changeReason).trim(),
      },
      username: editedBy || 'System',
    });

    await transaction.commit();
    return {
      success: true, grandTotal,
      remainingAmount: money(grandTotal - num(head.PaidAmount)), invoiceStatus,
    };
  } catch (err) {
    try { await transaction.rollback(); } catch (_) { /* تجاهل */ }
    throw err;
  }
}

// ═══════════════════════════════════════════════════════════
// 🖨️ تصدير الفاتورة PDF — جلب كل بياناتها
// ═══════════════════════════════════════════════════════════

async function getFullInvoiceData(transactionId) {
  const pool = await connectDB();

  // الهيدر
  const header = await getTransactionById(transactionId);

  // الأصناف
  const details = await getTransactionDetails(transactionId);

  // الرسوم
  const charges = await getAdditionalCharges(transactionId);

  // المدفوعات
  const payments = await getPayments(transactionId);

  return {
    header,
    details,
    charges,
    payments,
  };
}


// ═══════════════════════════════════════════════════════════════════
// SAL-10 — بوابة مسار صريحة لتفاصيل الفاتورة الكاملة (/:id/full):
// قواعد رؤية بلازور (InvoiceService.GetInvoiceForEditAsync:349 +
// SalesInvoiceAccess.cs): بوابة النوع (بيع/شراء) ثم حماية فواتير
// منشئي AccountManager عن غير Admin/AccountManager/Account.
// القرار دالة صافية (decideFullInvoiceAccess) تُفحص بالاختبارات،
// والبوابة في transactions.routes.js تستدعيها قبل أي قراءة تفاصيل.
// ═══════════════════════════════════════════════════════════════════
function decideFullInvoiceAccess(auth, header, creatorIsAccountManager) {
  if (!header) return { ok: false, status: 404, message: 'الفاتورة غير موجودة.' };
  if (header.TransactionType === 'Purchase') {
    if (!invoicePolicy.canViewPurchases(auth)) {
      return { ok: false, status: 403, message: 'ليس لديك صلاحية عرض فواتير الشراء.' };
    }
  } else if (!invoicePolicy.canViewSales(auth)) {
    return { ok: false, status: 403, message: 'ليس لديك صلاحية عرض فواتير المبيعات.' };
  }
  if (header.TransactionType === 'Sale' && creatorIsAccountManager
    && !invoicePolicy.canSeeProtectedAccountManagerInvoices(auth)) {
    return { ok: false, status: 403, message: 'هذه الفاتورة محمية حسب نطاق صلاحيات الحسابات.' };
  }
  return { ok: true };
}

async function getInvoiceAccessHeader(id) {
  const pool = await connectDB();
  const result = await pool.request()
    .input('id', sql.Int, id)
    .query(`SELECT TransactionID, TransactionType, CreatedBy FROM Transactions WHERE TransactionID = @id`);
  return result.recordset[0] || null;
}

// SalesInvoiceAccess.GetProtectedCreatorUsernamesAsync: المنشئ محمي إن
// كان دوره في Users هو AccountManager تحديدًا.
async function isAccountManagerCreator(username) {
  if (!username) return false;
  const pool = await connectDB();
  const result = await pool.request()
    .input('username', sql.NVarChar(100), username)
    .query(`SELECT TOP 1 1 AS IsProtected FROM Users WHERE Username = @username AND Role = N'AccountManager'`);
  return result.recordset.length > 0;
}

// ═══════════════════════════════════════════════════════════
// نموذج إنشاء/تعديل الفاتورة — قوائم خادمية
// ═══════════════════════════════════════════════════════════

// الرقم التالي المقترح قبل الحفظ (يمكن تغييره في النموذج؛
// الحفظ يفحص التكرار داخل نوع الفاتورة)
async function getNextInvoiceNumber(transactionType) {
  const type = transactionType === 'Purchase' ? 'Purchase' : 'Sale';
  const pool = await connectDB();
  const referenceNumber = await generateNextInvoiceNumber(pool, type);
  return { transactionType: type, referenceNumber };
}

// مخازن النموذج: النشطة فقط مع اسم الفرع، وعلم فرع المستخدم
// الحالي (DefaultBranchID ثم فرع موظفه) ليختاره النموذج افتراضيًا.
// لا جدول مخازن مسموحة لكل مستخدم في الكود القائم، فلا تُخترع
// قيود إضافية — الإلزام والنشاط يُفرضان عند الحفظ.
async function getFormWarehouses(username) {
  const pool = await connectDB();
  let userBranchId = null;
  if (username) {
    const userRes = await pool.request()
      .input('username', sql.NVarChar(50), username)
      .query(`SELECT DefaultBranchID AS DefaultBranchId, employeeID AS EmployeeId FROM Users WHERE Username = @username`);
    const user = userRes.recordset[0];
    if (user?.DefaultBranchId > 0) userBranchId = Number(user.DefaultBranchId);
    else if (user?.EmployeeId > 0) {
      const empRes = await pool.request()
        .input('employeeId', sql.Int, user.EmployeeId)
        .query(`SELECT BranchID AS BranchId FROM Employees WHERE EmployeeID = @employeeId`);
      const b = empRes.recordset[0]?.BranchId;
      if (b > 0) userBranchId = Number(b);
    }
  }
  const result = await pool.request()
    .input('userBranchId', sql.Int, userBranchId)
    .query(`
      SELECT w.WarehouseID, w.WarehouseName, w.Location,
             w.BranchID AS BranchId, b.BranchNameAr, b.BranchNameEn AS BranchName,
             CASE WHEN @userBranchId IS NOT NULL AND w.BranchID = @userBranchId
                  THEN CAST(1 AS bit) ELSE CAST(0 AS bit) END AS IsUserBranch
      FROM Warehouses w
      LEFT JOIN Branches b ON w.BranchID = b.BranchID
      WHERE ISNULL(w.IsActive, 1) = 1
      ORDER BY IsUserBranch DESC, b.BranchNameAr, w.WarehouseName
    `);
  return result.recordset;
}

// منتجات نموذج الفاتورة: منتجات العميل المخصصة (بلا شرط رصيد)
// + منتجات المعرض ذات رصيد في مخزن الفاتورة، بالصورة والوصف
// والمصدر والرصيد وأسعار الباقات ومدة التصنيع والبدائل وآخر سعر
// بيع فعلي. البحث بالاسم/الوصف/الكود (ProductID — لا عمود كود
// آخر في الكود القائم) وفلتر المصدر والمخزن كلها قبل حد النتائج.
async function getFormProducts({ partyId = null, warehouseId = null, search = '', source = 'all', limit = 50 } = {}) {
  const pool = await connectDB();
  const cappedLimit = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 100);
  const src = ['all', 'customer', 'showroom'].includes(String(source)) ? String(source) : 'all';
  const request = pool.request()
    .input('partyId', sql.Int, partyId ? Number(partyId) : null)
    .input('warehouseId', sql.Int, warehouseId ? Number(warehouseId) : null)
    .input('limit', sql.Int, cappedLimit);

  const stockExpr = `ISNULL((SELECT SUM(sl.Quantity) FROM StockLevels sl
    WHERE sl.ProductID = p.ProductID
      AND (@warehouseId IS NULL OR sl.WarehouseID = @warehouseId)), 0)`;
  let where = 'WHERE 1 = 1';
  if (src === 'customer') {
    where += ` AND @partyId IS NOT NULL AND p.Customer = @partyId`;
  } else if (src === 'showroom') {
    where += ` AND p.Customer IS NULL AND ${stockExpr} > 0`;
  } else {
    where += ` AND ((@partyId IS NOT NULL AND p.Customer = @partyId)
      OR (p.Customer IS NULL AND ${stockExpr} > 0))`;
  }
  if (search && String(search).trim()) {
    where += ` AND (${normSql('p.ProductName')} LIKE @search
      OR ${normSql('p.ProductDescription')} LIKE @search
      OR CAST(p.ProductID AS NVARCHAR(20)) LIKE @search)`;
    request.input('search', sql.NVarChar(200), likePattern(String(search).trim()));
  }

  const result = await request.query(`
    SELECT TOP (@limit)
      p.ProductID, p.ProductName, p.ProductDescription, p.Customer,
      pa.PartyName AS CustomerName,
      CASE WHEN p.Customer IS NULL THEN 'Showroom' ELSE 'Customer' END AS Source,
      p.Period,
      p.SuggestedSalePriceCClass, p.SuggestedSalePrice, p.SuggestedSalePriceElite,
      (SELECT TOP 1 ProductImagesID FROM ProductImages
       WHERE ProductID = p.ProductID
       ORDER BY IsPrimary DESC, CreatedAt DESC, ProductImagesID DESC) AS MainImageId,
      ${stockExpr} AS StockQuantity,
      @warehouseId AS WarehouseID,
      lastSale.UnitPrice AS LastActualUnitPrice,
      lastSale.Quantity AS LastActualQuantity,
      lastSale.PricingTier AS LastActualPricingTier,
      lastSale.SelectedAlternativeID AS LastActualAlternativeID,
      lastSale.TransactionDate AS LastActualDate
    FROM Products p
    LEFT JOIN Parties pa ON p.Customer = pa.PartyID
    OUTER APPLY (
      SELECT TOP 1 td.UnitPrice, td.Quantity, td.PricingTier,
             td.SelectedAlternativeID, t.TransactionDate
      FROM TransactionDetails td
      INNER JOIN Transactions t ON td.TransactionID = t.TransactionID
      WHERE td.ProductID = p.ProductID AND t.TransactionType = 'Sale'
        AND ISNULL(t.InvoiceStatus, '') <> 'Cancelled'
      ORDER BY t.TransactionDate DESC, td.DetailID DESC
    ) lastSale
    ${where}
    ORDER BY CASE WHEN p.Customer IS NULL THEN 1 ELSE 0 END, p.ProductName
  `);
  const products = result.recordset;
  if (!products.length) return products;

  const ids = products.map((row) => Number(row.ProductID));
  const altRes = await pool.request().query(`
    SELECT AlternativeID, ProductID, AlternativeName, SpecificationSummary, Period,
           SuggestedSalePriceCClass, SuggestedSalePricePremium, SuggestedSalePriceElite
    FROM ProductFactoryAlternatives
    WHERE ProductID IN (${ids.join(',')})
    ORDER BY AlternativeID
  `);
  const altByProduct = new Map();
  for (const alt of altRes.recordset) {
    const key = Number(alt.ProductID);
    if (!altByProduct.has(key)) altByProduct.set(key, []);
    altByProduct.get(key).push(alt);
  }
  for (const product of products) {
    product.Alternatives = altByProduct.get(Number(product.ProductID)) || [];
    product.ImageUrl = `/api/product-images/${product.ProductID}`;
  }
  return products;
}

// تصدير الدوال
module.exports = {
  getAllTransactions,
  getInvoicesStats,
  getTransactionById,
  getTransactionDetails,
  getAdditionalCharges,
  getPayments,
  createTransaction,
  addPayment,
  cancelTransaction,
  getTransactionsSummary,
  requestEdit,
  getPendingEditRequests,
  approveEditRequest,
  rejectEditRequest,
  applyInvoiceEdit,
  updateDetailPrice,
  updateTransaction,
  getFullInvoiceData,
  calculateInvoiceDiscount,
  purchasePriceByTier,
  decideFullInvoiceAccess,
  getInvoiceAccessHeader,
  isAccountManagerCreator,
  getNextInvoiceNumber,
  getFormWarehouses,
  getFormProducts,
  validateDiscountInput,
  validateNewCharges,
  stripTierNote,
  computeInvoiceStatus,
  isFullyPaid,
  FORM_PAYMENT_METHODS,
  SELECTABLE_PAYMENT_METHODS,
};
