// اختبارات المرحلة ٠ — عنقود المبيعات (SAL-01/SAL-02/SAL-10):
// قاعدة وهمية في الذاكرة تنفّذ دلالات استعلامات createTransaction/
// cancelTransaction فقط، بلقطة/استرجاع للمعاملات لفحص الذرّية.
// التشغيل: node --test modules/transactions/transactions-phase0.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const state = { store: null };
let nextTxId;
let nextDetailId;
let nextPaymentId;

function resetStore() {
  nextTxId = 100;
  nextDetailId = 500;
  nextPaymentId = 900;
  state.store = {
    products: [
      { ProductID: 1, ProductName: 'كرسي معرض', Customer: null, PurchasePrice: 400, PurchasePriceCClass: 300, PurchasePriceElite: 500, IsSelected: 0 },
      { ProductID: 2, ProductName: 'طاولة عميل', Customer: 10, PurchasePrice: 700, PurchasePriceCClass: 600, PurchasePriceElite: 800, IsSelected: 0 },
      { ProductID: 3, ProductName: 'كنبة معرض', Customer: null, PurchasePrice: 900, PurchasePriceCClass: 800, PurchasePriceElite: 1000, IsSelected: 0 },
    ],
    alternatives: [
      { AlternativeID: 50, ProductID: 2, PurchasePriceCClass: 550, PurchasePricePremium: 650, PurchasePriceElite: 750 },
    ],
    stock: [
      { ProductID: 1, WarehouseID: 1, Quantity: 10 },
      { ProductID: 2, WarehouseID: 1, Quantity: 1 },
      { ProductID: 3, WarehouseID: 1, Quantity: 2 },
    ],
    stockTx: [],
    transactions: [],
    details: [],
    payments: [],
    charges: [],
    cashTx: [],
    audit: [],
    users: [{ Username: 'seller', employeeID: 5, Role: 'Sales', DefaultBranchId: null, EmployeeId: 5 }],
    employees: [{ EmployeeID: 5, BranchId: 3 }],
    warehouses: [{ WarehouseID: 1, BranchId: 9 }],
  };
}
resetStore();

const stockOf = (pid) => (state.store.stock.find((s) => s.ProductID === pid) || {}).Quantity;
const txById = (id) => state.store.transactions.find((t) => t.TransactionID === id);

function executeQuery(rawText, p) {
  const text = rawText.replace(/\s+/g, ' ');
  const s = state.store;

  if (text.includes('INSERT INTO [dbo].[Audit_Log]')) {
    s.audit.push({ ActionType: p.actionType, PrimaryKey: p.primaryKey });
    return { recordset: [] };
  }
  if (text.includes('FROM Products p') && text.includes('ProductFactoryAlternatives')) {
    const ids = [...text.matchAll(/IN \((\d+(?:,\d+)*)\)/g)].map((m) => m[1].split(',').map(Number))[0] || [];
    const rows = [];
    for (const prod of s.products.filter((x) => ids.includes(x.ProductID))) {
      const alts = s.alternatives.filter((a) => a.ProductID === prod.ProductID);
      if (!alts.length) {
        rows.push({ ...prod, AlternativeID: null, AltPurchasePriceCClass: null, AltPurchasePricePremium: null, AltPurchasePriceElite: null });
      }
      for (const a of alts) {
        rows.push({
          ...prod, AlternativeID: a.AlternativeID,
          AltPurchasePriceCClass: a.PurchasePriceCClass,
          AltPurchasePricePremium: a.PurchasePricePremium,
          AltPurchasePriceElite: a.PurchasePriceElite,
        });
      }
    }
    return { recordset: rows };
  }
  if (text.includes('SELECT 1 AS X FROM Transactions')) {
    const found = s.transactions.some((t) => t.ReferenceNumber === p.ref && t.TransactionType === p.type);
    return { recordset: found ? [{ X: 1 }] : [] };
  }
  if (text.includes('SELECT TOP 1 ReferenceNumber FROM Transactions')) {
    const rows = s.transactions
      .filter((t) => t.TransactionType === p.type && String(t.ReferenceNumber || '').startsWith(String(p.prefix || '').replace(/%$/, '')))
      .sort((a, b) => b.TransactionID - a.TransactionID);
    return { recordset: rows.length ? [{ ReferenceNumber: rows[0].ReferenceNumber }] : [] };
  }
  if (text.includes('SELECT employeeID FROM Users')) {
    const u = s.users.find((x) => x.Username === p.username);
    return { recordset: u ? [{ employeeID: u.employeeID }] : [] };
  }
  if (text.includes('SELECT DefaultBranchID AS DefaultBranchId, employeeID AS EmployeeId FROM Users')) {
    const u = s.users.find((x) => x.Username === p.username);
    return { recordset: u ? [{ DefaultBranchId: u.DefaultBranchId, EmployeeId: u.EmployeeId }] : [] };
  }
  if (text.includes('SELECT BranchID AS BranchId FROM Employees')) {
    const e = s.employees.find((x) => x.EmployeeID === p.employeeId);
    return { recordset: e ? [{ BranchId: e.BranchId }] : [] };
  }
  if (text.includes('FROM Warehouses WHERE WarehouseID = @warehouseId')) {
    const w = s.warehouses.find((x) => x.WarehouseID === p.warehouseId);
    return { recordset: w ? [{ WarehouseID: w.WarehouseID, IsActive: 1, BranchId: w.BranchId }] : [] };
  }
  if (text.includes('SELECT BranchID AS BranchId FROM Warehouses')) {
    const w = s.warehouses.find((x) => x.WarehouseID === p.warehouseId);
    return { recordset: w ? [{ BranchId: w.BranchId }] : [] };
  }
  if (text.includes('SELECT ProductID, Quantity FROM StockLevels')) {
    const ids = [...text.matchAll(/IN \((\d+(?:,\d+)*)\)/g)].map((m) => m[1].split(',').map(Number))[0] || [];
    return {
      recordset: s.stock
        .filter((x) => x.WarehouseID === p.warehouseId && ids.includes(x.ProductID))
        .map((x) => ({ ProductID: x.ProductID, Quantity: x.Quantity })),
    };
  }
  if (text.includes('INSERT INTO Transactions')) {
    const isMirror = typeof p.referenceType === 'string' && p.referenceType.startsWith('MirrorOf:');
    const row = {
      TransactionID: nextTxId++,
      TransactionType: isMirror ? 'Purchase' : (text.includes("'Sale', @warehouseId") ? 'Sale' : 'Purchase'),
      ReferenceNumber: p.referenceNumber,
      ReferenceType: isMirror ? p.referenceType : (text.includes("'Sale', @warehouseId") ? 'Invoice' : 'PurchaseInvoice'),
      PartyID: p.partyId, WarehouseID: p.warehouseId, BranchId: p.branchId ?? null,
      EmpId: p.empId ?? null, TotalAmount: p.totalAmount ?? 0,
      DiscountPercentage: p.discountPercentage ?? null, DiscountAmount: p.discountAmount ?? 0,
      NetTotalAmount: p.netTotalAmount ?? 0, TotalChargesAmount: p.totalChargesAmount ?? 0,
      GrandTotal: p.grandTotal ?? 0, PaidAmount: 0, InvoiceStatus: 'Open',
      PaymentMethod: p.paymentMethod ?? null, IsDelivered: p.isDelivered ?? (isMirror ? 1 : 0),
      CreatedBy: p.createdBy,
    };
    if (isMirror) { row.TotalAmount = 0; row.NetTotalAmount = 0; row.GrandTotal = 0; row.PaymentMethod = 'Credit'; }
    s.transactions.push(row);
    return { recordset: [{ TransactionID: row.TransactionID }] };
  }
  if (text.includes('UPDATE Transactions SET TotalAmount = @total')) {
    const row = txById(p.id);
    if (row) { row.TotalAmount = p.total; row.NetTotalAmount = p.total; row.GrandTotal = p.total; }
    return { recordset: [] };
  }
  if (text.includes('INSERT INTO TransactionDetails')) {
    s.details.push({
      DetailID: nextDetailId++, TransactionID: p.transactionId, ProductID: p.productId,
      Quantity: p.quantity, UnitPrice: p.unitPrice, TotalAmount: p.totalAmount,
      PricingTier: p.pricingTier, SelectedAlternativeID: p.selectedAlternativeId, Notes: p.notes,
    });
    return { recordset: [] };
  }
  if (text.includes('FROM StockLevels WITH (UPDLOCK, HOLDLOCK)')) {
    // adjustStockTx: تحديث/إدراج مستوى المخزون
    const lvl = s.stock.find((x) => x.ProductID === p.productId && x.WarehouseID === p.warehouseId);
    if (lvl) lvl.Quantity += p.change;
    else s.stock.push({ ProductID: p.productId, WarehouseID: p.warehouseId, Quantity: p.change });
    return { recordset: [] };
  }
  if (text.includes('INSERT INTO StockTransactions')) {
    s.stockTx.push({
      ProductID: p.productId, WarehouseID: p.warehouseId, TransactionType: p.type,
      Quantity: p.quantity, ReferenceID: p.referenceId, ReferenceType: p.referenceType,
      UnitPrice: p.unitPrice, TotalAmount: p.totalAmount,
    });
    return { recordset: [] };
  }
  if (text.includes('UPDATE Products SET IsSelected = 1')) {
    const ids = [...text.matchAll(/IN \((\d+(?:,\d+)*)\)/g)].map((m) => m[1].split(',').map(Number))[0] || [];
    for (const prod of s.products.filter((x) => ids.includes(x.ProductID))) prod.IsSelected = 1;
    return { recordset: [] };
  }
  if (text.includes('UPDATE Products SET IsSelected = 0')) {
    const ids = [...text.matchAll(/IN \((\d+(?:,\d+)*)\)/g)].map((m) => m[1].split(',').map(Number))[0] || [];
    for (const prod of s.products.filter((x) => ids.includes(x.ProductID) && x.Customer != null)) prod.IsSelected = 0;
    return { recordset: [] };
  }
  if (text.includes('INSERT INTO AdditionalCharges')) {
    s.charges.push({
      ChargeID: 700 + s.charges.length, TransactionID: p.transactionId, PartyID: p.partyId,
      ChargeDescription: p.chargeDescription, ChargeAmount: p.chargeAmount,
    });
    return { recordset: [] };
  }
  if (text.includes('FROM AdditionalCharges') && text.includes('TransactionID IS NULL')) {
    const c = s.charges.find((x) => x.ChargeID === p.chargeId && x.PartyID === p.partyId && x.TransactionID == null);
    return { recordset: c ? [c] : [] };
  }
  if (text.includes('UPDATE AdditionalCharges SET TransactionID = @transactionId')) {
    const c = s.charges.find((x) => x.ChargeID === p.chargeId);
    if (c) c.TransactionID = p.transactionId;
    return { recordset: [] };
  }
  if (text.includes('UPDATE TOP (1) AdditionalCharges SET TransactionID = NULL')) {
    const c = s.charges.find((x) => x.TransactionID === p.id && x.PartyID === p.partyId && x.ChargeAmount === p.amount);
    if (c) c.TransactionID = null;
    return { recordset: [] };
  }
  if (text.includes('INSERT INTO Payments')) {
    const row = {
      PaymentID: nextPaymentId++, TransactionID: p.transactionId, Amount: p.amount,
      PaymentMethod: p.paymentMethod, Notes: p.notes, CreatedBy: p.createdBy,
    };
    s.payments.push(row);
    return { recordset: [{ PaymentID: row.PaymentID }] };
  }
  if (text.includes('INSERT INTO CashboxTransactions')) {
    s.cashTx.push({
      CashBoxID: p.cashBoxId, PaymentID: p.paymentId, ReferenceID: p.referenceId,
      ReferenceType: text.includes("'SaleInvoice'") ? 'SaleInvoice' : 'PurchaseInvoice',
      TransactionType: text.includes("N'قبض'") ? 'قبض' : 'صرف', Amount: p.amount, Notes: p.notes,
    });
    return { recordset: [] };
  }
  if (text.includes('UPDATE Transactions SET PaidAmount')) {
    const row = txById(p.transactionId);
    if (row) { row.PaidAmount = p.paidAmount; row.InvoiceStatus = p.status; }
    return { recordset: [] };
  }
  // ── cancelTransaction ──
  if (text.includes('SELECT * FROM Transactions WITH (UPDLOCK, HOLDLOCK)')) {
    const row = txById(p.id);
    return { recordset: row ? [{ ...row }] : [] };
  }
  if (text.includes('SELECT ProductID, Quantity, UnitPrice FROM TransactionDetails')) {
    return { recordset: s.details.filter((d) => d.TransactionID === p.id).map((d) => ({ ...d })) };
  }
  if (text.includes('SELECT TOP 1 * FROM Transactions WHERE ReferenceType = @refType')) {
    const row = s.transactions.find((t) => t.ReferenceType === p.refType);
    return { recordset: row ? [{ ...row }] : [] };
  }
  if (text.includes("UPDATE Transactions SET InvoiceStatus = 'Cancelled'") && text.includes('إلغاء تلقائي')) {
    const row = txById(p.id);
    if (row) { row.InvoiceStatus = 'Cancelled'; row.EditReason = 'إلغاء تلقائي مع فاتورة البيع'; }
    return { recordset: [] };
  }
  if (text.includes("UPDATE Transactions SET InvoiceStatus = 'Cancelled'")) {
    const row = txById(p.id);
    if (row) { row.InvoiceStatus = 'Cancelled'; row.EditReason = p.reason; }
    return { recordset: [] };
  }
  if (text.includes("FROM Payments WHERE TransactionID = @id AND PaymentMethod = 'Advance'")) {
    return { recordset: s.payments.filter((x) => x.TransactionID === p.id && x.PaymentMethod === 'Advance') };
  }
  if (text.includes('DELETE FROM Payments WHERE PaymentID')) {
    s.payments = s.payments.filter((x) => x.PaymentID !== p.paymentId);
    return { recordset: [] };
  }
  if (text.includes('FROM Quotations WHERE InvoiceID = @id')) {
    return { recordset: [] };
  }
  throw new Error(`استعلام غير مُحاكى في اختبار phase0-sales: ${text.slice(0, 140)}`);
}

class FakeRequest {
  constructor() { this.params = {}; }
  input(name, _type, value) { this.params[name] = value; return this; }
  async query(text) { return executeQuery(text, this.params); }
}

class FakeTransaction {
  constructor(pool) { this.pool = pool; this.snapshot = null; }
  async begin() { this.snapshot = JSON.stringify(state.store); }
  async commit() { this.snapshot = null; }
  async rollback() { if (this.snapshot) state.store = JSON.parse(this.snapshot); this.snapshot = null; }
  request() { return new FakeRequest(); }
}

const typeFn = () => 'type';
const fakeSql = {
  Int: typeFn, Date: typeFn, DateTime: typeFn, Bit: typeFn,
  NVarChar: typeFn, VarChar: typeFn, Decimal: typeFn, MAX: 'MAX',
  Transaction: FakeTransaction,
  ISOLATION_LEVEL: { SERIALIZABLE: 'SERIALIZABLE' },
};
const fakePool = { request: () => new FakeRequest() };
const fakeDb = { sql: fakeSql, connectDB: async () => fakePool };

const dbPath = require.resolve(path.join(__dirname, '../../core/database'));
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: fakeDb };
const notifPath = require.resolve(path.join(__dirname, '../notifications/notifications.queries'));
require.cache[notifPath] = {
  id: notifPath, filename: notifPath, loaded: true,
  exports: { createNotification: async () => {}, createNotificationSmart: async () => {} },
};

const queries = require('./transactions.queries');

const baseSale = {
  partyId: 10, warehouseId: 1, transactionType: 'Sale', createdBy: 'seller',
  details: [
    { productId: 1, quantity: 3, unitPrice: 1000, pricingTier: 'Premium' },
    { productId: 2, quantity: 2, unitPrice: 2000, pricingTier: 'Premium' },
  ],
};

test('SAL-01: إنشاء بيع يخصم مخزون المعرض وينشئ مرآة معلّمة بمخزون داخل ويحسم الفرع', async () => {
  resetStore();
  const { transactionId, mirrorTransactionId } = await queries.createTransaction({ ...baseSale });
  assert.ok(transactionId > 0);
  assert.ok(mirrorTransactionId > 0);

  const sale = txById(transactionId);
  assert.equal(sale.ReferenceType, 'Invoice');
  assert.equal(sale.BranchId, 3); // فرع الموظف يسبق فرع المخزن (WorkingBranch)
  assert.equal(sale.EmpId, 5);
  assert.equal(sale.GrandTotal, 7000);

  // خصم مخزون البيع لكل البنود
  assert.equal(stockOf(1), 7);
  // منتج العميل: مرآة +2 ثم بيع −2 فوق رصيد ابتدائي 1
  assert.equal(stockOf(2), 1);
  const outs = state.store.stockTx.filter((x) => x.ReferenceType === 'SaleInvoice');
  assert.deepEqual(outs.map((x) => [x.ProductID, x.Quantity]).sort(), [[1, 3], [2, 2]]);
  const ins = state.store.stockTx.filter((x) => x.ReferenceType === 'PurchaseInvoice');
  assert.deepEqual(ins.map((x) => [x.ProductID, x.Quantity, x.ReferenceID]), [[2, 2, mirrorTransactionId]]);

  // المرآة بمواصفات بلازور
  const mirror = txById(mirrorTransactionId);
  assert.equal(mirror.ReferenceType, `MirrorOf:${transactionId}`);
  assert.equal(mirror.PartyID, 11); // DefaultSupplierId
  assert.equal(mirror.EmpId, 10); // عميل فاتورة البيع
  assert.equal(mirror.PaymentMethod, 'Credit');
  assert.equal(mirror.IsDelivered, 1);
  assert.equal(mirror.GrandTotal, 1400); // 2 × سعر شراء Premium للمنتج (700)
  const mirrorDetails = state.store.details.filter((d) => d.TransactionID === mirrorTransactionId);
  assert.equal(mirrorDetails.length, 1);
  assert.equal(mirrorDetails[0].UnitPrice, 700);
  assert.match(mirrorDetails[0].Notes, /^\[Premium\] - مقابل بيع /);

  // تعليم منتج العميل
  assert.equal(state.store.products.find((x) => x.ProductID === 2).IsSelected, 1);
  // ملاحظات بنود البيع مسبوقة بالفئة
  const saleDetails = state.store.details.filter((d) => d.TransactionID === transactionId);
  assert.ok(saleDetails.every((d) => d.Notes === '[Premium]'));
});

test('SAL-01: سعر شراء المرآة من البديل المصنعي أولًا وبفئته', async () => {
  resetStore();
  const { mirrorTransactionId } = await queries.createTransaction({
    partyId: 10, warehouseId: 1, transactionType: 'Sale', createdBy: 'seller',
    details: [{ productId: 2, quantity: 1, unitPrice: 3000, pricingTier: 'Elite', selectedAlternativeId: 50 }],
  });
  const mirrorDetails = state.store.details.filter((d) => d.TransactionID === mirrorTransactionId);
  assert.equal(mirrorDetails[0].UnitPrice, 750); // Elite البديل
  assert.equal(txById(mirrorTransactionId).GrandTotal, 750);
});

test('SAL-01: نقص رصيد المعرض يرفض برسالة الأسماء ولا يكتب شيئًا (ذرّية)', async () => {
  resetStore();
  await assert.rejects(
    queries.createTransaction({
      partyId: 10, warehouseId: 1, transactionType: 'Sale', createdBy: 'seller',
      details: [{ productId: 3, quantity: 5, unitPrice: 1500 }],
    }),
    (err) => {
      assert.equal(err.statusCode, 400);
      assert.match(err.message, /كنبة معرض/);
      assert.match(err.message, /المتاح 2 والمطلوب 5/);
      return true;
    },
  );
  assert.equal(state.store.transactions.length, 0);
  assert.equal(state.store.details.length, 0);
  assert.equal(stockOf(3), 2);
});

test('SAL-01: الإلغاء يعكس بدقة مخزون البيع والمرآة والتعليم', async () => {
  resetStore();
  const { transactionId, mirrorTransactionId } = await queries.createTransaction({ ...baseSale });
  const result = await queries.cancelTransaction(transactionId, 'سبب اختبار', 'seller');
  assert.match(result.message, /فاتورة الشراء المرآة/);
  assert.equal(stockOf(1), 10);
  assert.equal(stockOf(2), 1);
  assert.equal(txById(transactionId).InvoiceStatus, 'Cancelled');
  assert.equal(txById(mirrorTransactionId).InvoiceStatus, 'Cancelled');
  assert.equal(state.store.products.find((x) => x.ProductID === 2).IsSelected, 0);
});

test('SAL-01: شراء المعرض — مورد افتراضي وبلا مخزون عند الإنشاء ورفض منتجات العملاء', async () => {
  resetStore();
  const { transactionId, mirrorTransactionId } = await queries.createTransaction({
    partyId: 999, warehouseId: 1, transactionType: 'Purchase', createdBy: 'seller',
    details: [{ productId: 1, quantity: 4, unitPrice: 350 }],
  });
  assert.equal(mirrorTransactionId, null);
  const purchase = txById(transactionId);
  assert.equal(purchase.PartyID, 11);
  assert.equal(purchase.ReferenceType, 'PurchaseInvoice');
  assert.equal(purchase.IsDelivered, 0);
  assert.equal(stockOf(1), 10); // لا إدخال مخزون إلا عند الاستلام الفعلي

  await assert.rejects(
    queries.createTransaction({
      partyId: 999, warehouseId: 1, transactionType: 'Purchase', createdBy: 'seller',
      details: [{ productId: 2, quantity: 1, unitPrice: 100 }],
    }),
    /مخصصة لشراء منتجات المعرض فقط/,
  );
});

test('SAL-02: CalculateTotals — قيمة الخصم تثبت بلا تقريب ولا نسبة مشتقة', () => {
  const byAmount = queries.calculateInvoiceDiscount({
    totalAmount: 1000, discountAmount: 250, discountPercentage: null, discountEntryMode: 'amount',
  });
  assert.deepEqual(byAmount, { discountAmount: 250, discountPercentage: null }); // لا تقريب لأقرب 100 (لا 300 ولا 200)

  const byPercent = queries.calculateInvoiceDiscount({
    totalAmount: 1000, discountAmount: null, discountPercentage: 12.5, discountEntryMode: 'percent',
  });
  assert.deepEqual(byPercent, { discountAmount: 125, discountPercentage: 12.5 });

  const clamped = queries.calculateInvoiceDiscount({
    totalAmount: 1000, discountAmount: 1400, discountPercentage: null, discountEntryMode: 'amount',
  });
  assert.equal(clamped.discountAmount, 1000);

  const none = queries.calculateInvoiceDiscount({
    totalAmount: 1000, discountAmount: null, discountPercentage: null, discountEntryMode: '',
  });
  assert.deepEqual(none, { discountAmount: 0, discountPercentage: null });
});

test('SAL-02: إنشاء فاتورة بخصم قيمة 250 يحفظ 250 ونسبة null', async () => {
  resetStore();
  const { transactionId } = await queries.createTransaction({
    partyId: 10, warehouseId: 1, transactionType: 'Sale', createdBy: 'seller',
    discountAmount: 250, discountEntryMode: 'amount',
    details: [{ productId: 1, quantity: 1, unitPrice: 1000 }],
  });
  const sale = txById(transactionId);
  assert.equal(sale.DiscountAmount, 250);
  assert.equal(sale.DiscountPercentage, null);
  assert.equal(sale.NetTotalAmount, 750);
  assert.equal(sale.GrandTotal, 750);
});

test('SAL-01: أسعار شراء الفئات — GetPurchasePriceByTier', () => {
  const product = { PurchasePrice: 700, PurchasePriceCClass: 600, PurchasePriceElite: 800 };
  const alternative = { PurchasePriceCClass: 550, PurchasePricePremium: 650, PurchasePriceElite: 750 };
  assert.equal(queries.purchasePriceByTier({ product, alternative: null, tier: 'Premium' }), 700);
  assert.equal(queries.purchasePriceByTier({ product, alternative: null, tier: 'CClass' }), 600);
  assert.equal(queries.purchasePriceByTier({ product, alternative: null, tier: 'Elite' }), 800);
  assert.equal(queries.purchasePriceByTier({ product, alternative, tier: 'Premium' }), 650);
  assert.equal(queries.purchasePriceByTier({ product, alternative, tier: 'Elite' }), 750);
  assert.equal(queries.purchasePriceByTier({ product: null, alternative: null, tier: 'Premium' }), 0);
});

test('SAL-10: بوابة التفاصيل الكاملة — حماية فواتير منشئي AccountManager', () => {
  const auth = (role, claims = []) => ({ role, claims: new Set(claims), username: 'u' });
  const saleHeader = { TransactionType: 'Sale', CreatedBy: 'accmgr' };
  const purchaseHeader = { TransactionType: 'Purchase', CreatedBy: 'accmgr' };

  // مشاهد بصلاحية عرض البيع لكنه ليس من الثلاثة المسموحين → محظور على المحمية
  const denied = queries.decideFullInvoiceAccess(auth('Sales', ['frm_PartiesInvoices:View']), saleHeader, true);
  assert.equal(denied.ok, false);
  assert.equal(denied.status, 403);
  // غير المحمية (منشئ ليس مدير حسابات) → مسموح
  assert.equal(queries.decideFullInvoiceAccess(auth('Sales', ['frm_PartiesInvoices:View']), saleHeader, false).ok, true);
  // الثلاثة المسموحون في SalesInvoiceAccess (Admin/AccountManager/Account) —
  // بعد اجتياز بوابة النوع نفسها (Admin بدوره، والباقون بمطالبة العرض كما
  // في بوابات الفواتير القائمة في الخادم)
  assert.equal(queries.decideFullInvoiceAccess(auth('Admin'), saleHeader, true).ok, true);
  for (const role of ['AccountManager', 'Account', 'Accountant']) {
    assert.equal(queries.decideFullInvoiceAccess(auth(role, ['frm_PartiesInvoices:View']), saleHeader, true).ok, true, role);
  }
  // بلا صلاحية عرض البيع أصلًا → محظور حتى على غير المحمية
  assert.equal(queries.decideFullInvoiceAccess(auth('Sales'), saleHeader, false).status, 403);
  // الشراء ببوابته الخاصة: المصنع يراه، والمبيعات بلا بوابة شراء لا تراه
  assert.equal(queries.decideFullInvoiceAccess(auth('factory'), purchaseHeader, true).ok, true);
  assert.equal(queries.decideFullInvoiceAccess(auth('Sales', ['frm_PartiesInvoices:View']), purchaseHeader, false).status, 403);
  // غير موجودة → 404
  assert.equal(queries.decideFullInvoiceAccess(auth('Admin'), null, false).status, 404);
});
