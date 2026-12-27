// اختبارات المرحلة ب — SAL-03 (إشعارات إنشاء/إلغاء الفاتورة):
// المستلمون والصياغة حرفيًا من بلازور (30301a7) InvoiceService.cs:
// إنشاء بيع :1129-1131، شراء معرض :1294-1295، إلغاء :2230-2231،
// SendInvoiceNotificationsAsync :3052-3085،
// SendProductionStartNotificationAsync :3115-3162،
// SendPurchaseSupplyNotificationAsync :3164-3209.
// الإشعارات بعد تثبيت المعاملة فقط، وفشلها لا يكسر الفاتورة.
// التشغيل: node --test modules/transactions/transactions-phaseB-notifications.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const invoiceNotifications = require('./invoice-notifications');

// ── وحدة: البنّاؤون (أدوار وصياغة) ───────────────────────────────

test('SAL-03: إشعار فاتورة البيع — أربعة أدوار وصياغة بلازور بالمبلغ', () => {
  const spec = invoiceNotifications.buildInvoiceNotification({
    action: 'تم إنشاء فاتورة جديدة',
    transactionType: 'Sale',
    transactionId: 55,
    referenceNumber: 'INV-2026-00055',
    partyName: 'عميل الاختبار',
    grandTotal: 12345.5,
    actor: 'seller',
  });
  assert.equal(spec.title, '🧾 إشعار فاتورة');
  assert.equal(spec.message,
    'تم إنشاء فاتورة جديدة: INV-2026-00055 للعميل عميل الاختبار بقيمة 12,345.50 ج بواسطة seller');
  assert.deepEqual(spec.roles, ['Admin', 'AccountManager', 'SalesManager', 'GeneralManager']);
  assert.equal(spec.formName, 'sales/invoices');
  assert.equal(spec.relatedTable, 'Transactions');
  assert.equal(spec.relatedId, 55);
});

test('SAL-03: إشعار فاتورة الشراء — دوران فقط، وإلغاء البيع يحمل السبب', () => {
  const purchase = invoiceNotifications.buildInvoiceNotification({
    action: 'تم إنشاء فاتورة شراء للمعرض',
    transactionType: 'Purchase',
    transactionId: 56,
    referenceNumber: 'PRC-2026-00056',
    partyName: 'المصنع',
    grandTotal: 700,
    actor: 'buyer',
  });
  assert.deepEqual(purchase.roles, ['Admin', 'AccountManager']);
  assert.match(purchase.message, /^تم إنشاء فاتورة شراء للمعرض: PRC-2026-00056 للعميل المصنع بقيمة 700\.00 ج بواسطة buyer$/);

  const cancelled = invoiceNotifications.buildInvoiceNotification({
    action: 'تم إلغاء فاتورة - السبب: خطأ في الإدخال',
    transactionType: 'Sale',
    transactionId: 55,
    referenceNumber: 'INV-2026-00055',
    partyName: null,
    grandTotal: 1000,
    actor: 'seller',
  });
  assert.match(cancelled.message, /للعميل غير محدد بقيمة 1,000\.00 ج/);
  assert.deepEqual(cancelled.roles, ['Admin', 'AccountManager', 'SalesManager', 'GeneralManager']);
});

test('SAL-03: إشعار بدء التصنيع — أدوار الإنتاج وصياغة بلازور وتاريخ الاستحقاق', () => {
  const spec = invoiceNotifications.buildProductionStartNotification({
    transactionId: 55,
    referenceNumber: 'INV-2026-00055',
    partyName: 'عميل الاختبار',
    dueDate: '2027-01-25',
    actor: 'seller',
  });
  assert.equal(spec.title, '🏭 أمر تصنيع جديد');
  assert.equal(spec.message,
    'تم إنشاء فاتورة بيع INV-2026-00055 للعميل عميل الاختبار. برجاء بدء التصنيع أو تحديد تاريخ الاستلام.'
    + '\nتاريخ الاستحقاق/الاستلام المتوقع: 2027/01/25');
  assert.deepEqual(spec.roles, ['ProductionManager', 'factory', 'FactoryManager']);
  assert.equal(spec.formName, 'sales/invoices/55/job-order');
  assert.equal(spec.relatedId, null); // بلازور لا يمرر relatedId هنا

  const noDue = invoiceNotifications.buildProductionStartNotification({
    transactionId: 55, referenceNumber: 'INV-1', partyName: 'عميل', dueDate: null, actor: 'seller',
  });
  assert.doesNotMatch(noDue.message, /تاريخ الاستحقاق/);
});

test('SAL-03: إشعار أمر إنتاج الشراء — بنود حتى ثمانية و«وN أصناف أخرى»', () => {
  const items = Array.from({ length: 10 }, (_, i) => ({
    productName: `منتج ${i + 1}`,
    quantity: i === 0 ? 2.5 : 1,
  }));
  const spec = invoiceNotifications.buildPurchaseSupplyNotification({
    transactionId: 56,
    referenceNumber: 'PRC-2026-00056',
    actor: 'buyer',
    items,
    dueDate: new Date(2027, 0, 5),
  });
  assert.equal(spec.title, '🏭 أمر إنتاج جديد — ابدأ التصنيع');
  assert.match(spec.message, /^صدر أمر إنتاج PRC-2026-00056 من المورد \(المصنع\) بواسطة buyer\./);
  assert.match(spec.message, /🧾 المنتجات المطلوب إنتاجها:\n• منتج 1 — كمية 2\.5\n• منتج 2 — كمية 1/);
  assert.match(spec.message, /• … و2 أصناف أخرى \(التفاصيل في الفاتورة\)/);
  assert.match(spec.message, /📅 تاريخ الاستلام المتوقع: 2027\/01\/05/);
  assert.match(spec.message, /برجاء البدء في التصنيع فوراً — وعند التجهيز تتم المتابعة والاستلام من شاشة استلامات الشراء\.$/);
  assert.deepEqual(spec.roles, ['ProductionManager', 'factory', 'FactoryManager']);
  assert.equal(spec.relatedId, 56);
});

// ── تكامل بمحاكاة: الإرسال بعد النجاح وفشل الإشعار لا يكسر ──────

const state = { store: null, sent: [], failRoles: new Set() };
let nextTxId;

function resetStore() {
  nextTxId = 100;
  state.sent = [];
  state.failRoles = new Set();
  state.store = {
    products: [
      { ProductID: 1, ProductName: 'كرسي معرض', Customer: null, PurchasePrice: 400, PurchasePriceCClass: 300, PurchasePriceElite: 500, IsSelected: 0 },
      { ProductID: 2, ProductName: 'طاولة عميل', Customer: 10, PurchasePrice: 700, PurchasePriceCClass: 600, PurchasePriceElite: 800, IsSelected: 0 },
    ],
    transactions: [],
    details: [],
    parties: [
      { PartyID: 10, PartyName: 'عميل الاختبار' },
      { PartyID: 11, PartyName: 'المصنع' },
    ],
  };
}
resetStore();

const txById = (id) => state.store.transactions.find((t) => t.TransactionID === id);

function executeQuery(rawText, p) {
  const text = rawText.replace(/\s+/g, ' ');
  const s = state.store;
  if (text.includes('INSERT INTO [dbo].[Audit_Log]')) return { recordset: [] };
  if (text.includes('SELECT PartyName FROM Parties')) {
    const party = s.parties.find((x) => x.PartyID === p.partyId);
    return { recordset: party ? [{ PartyName: party.PartyName }] : [] };
  }
  if (text.includes('FROM Products p') && text.includes('ProductFactoryAlternatives')) {
    const ids = [...text.matchAll(/IN \((\d+(?:,\d+)*)\)/g)].map((m) => m[1].split(',').map(Number))[0] || [];
    return {
      recordset: s.products.filter((x) => ids.includes(x.ProductID)).map((prod) => ({
        ...prod, AlternativeID: null,
        AltPurchasePriceCClass: null, AltPurchasePricePremium: null, AltPurchasePriceElite: null,
      })),
    };
  }
  if (text.includes('FROM Warehouses WHERE WarehouseID = @warehouseId')) {
    return { recordset: [{ WarehouseID: p.warehouseId, IsActive: 1, BranchId: 3 }] };
  }
  if (text.includes('SELECT employeeID FROM Users')) {
    return { recordset: [{ employeeID: 5 }] };
  }
  if (text.includes('SELECT DefaultBranchID AS DefaultBranchId, employeeID AS EmployeeId FROM Users')) {
    return { recordset: [{ DefaultBranchId: 3, EmployeeId: 5 }] };
  }
  if (text.includes('SELECT BranchID AS BranchId FROM Employees')) {
    return { recordset: [{ BranchId: 3 }] };
  }
  if (text.includes('SELECT BranchID AS BranchId FROM Warehouses')) {
    return { recordset: [{ BranchId: 3 }] };
  }
  if (text.includes('INSERT INTO AdditionalCharges')) return { recordset: [] };
  if (text.includes('SELECT 1 AS X FROM Transactions')) return { recordset: [] };
  if (text.includes('SELECT TOP 1 ReferenceNumber FROM Transactions')) return { recordset: [] };
  if (text.includes('SELECT ProductID, Quantity FROM StockLevels')) {
    const ids = [...text.matchAll(/IN \((\d+(?:,\d+)*)\)/g)].map((m) => m[1].split(',').map(Number))[0] || [];
    return { recordset: ids.map((id) => ({ ProductID: id, Quantity: 10 })) };
  }
  if (text.includes('INSERT INTO Transactions')) {
    const isMirror = typeof p.referenceType === 'string' && p.referenceType.startsWith('MirrorOf:');
    const row = {
      TransactionID: nextTxId++,
      TransactionType: isMirror ? 'Purchase' : (text.includes("'Sale', @warehouseId") ? 'Sale' : 'Purchase'),
      ReferenceNumber: p.referenceNumber,
      ReferenceType: isMirror ? p.referenceType : (text.includes("'Sale', @warehouseId") ? 'Invoice' : 'PurchaseInvoice'),
      PartyID: p.partyId, WarehouseID: p.warehouseId,
      GrandTotal: isMirror ? 0 : (p.grandTotal ?? 0), PaidAmount: 0,
      InvoiceStatus: 'Open', IsDelivered: p.isDelivered ?? (isMirror ? 1 : 0),
      CreatedBy: p.createdBy,
    };
    s.transactions.push(row);
    return { recordset: [{ TransactionID: row.TransactionID }] };
  }
  if (text.includes('UPDATE Transactions SET TotalAmount = @total')) {
    const row = txById(p.id);
    if (row) row.GrandTotal = p.total;
    return { recordset: [] };
  }
  if (text.includes('INSERT INTO TransactionDetails')) {
    s.details.push({ TransactionID: p.transactionId, ProductID: p.productId, Quantity: p.quantity, UnitPrice: p.unitPrice });
    return { recordset: [] };
  }
  if (text.includes('FROM StockLevels WITH (UPDLOCK, HOLDLOCK)')) return { recordset: [] };
  if (text.includes('INSERT INTO StockTransactions')) return { recordset: [] };
  if (text.includes('UPDATE Products SET IsSelected')) return { recordset: [] };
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
  if (text.includes("UPDATE Transactions SET InvoiceStatus = 'Cancelled'")) {
    const row = txById(p.id);
    if (row) row.InvoiceStatus = 'Cancelled';
    return { recordset: [] };
  }
  if (text.includes("FROM Payments WHERE TransactionID = @id AND PaymentMethod = 'Advance'")) {
    return { recordset: [] };
  }
  if (text.includes('FROM Quotations WHERE InvoiceID = @id')) return { recordset: [] };
  throw new Error(`استعلام غير مُحاكى في اختبار phaseB-notifications: ${text.slice(0, 140)}`);
}

class FakeRequest {
  constructor() { this.params = {}; }
  input(name, _type, value) { this.params[name] = value; return this; }
  async query(text) { return executeQuery(text, this.params); }
}
class FakeTransaction {
  async begin() {}
  async commit() {}
  async rollback() {}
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

const dbPath = require.resolve(path.join(__dirname, '../../core/database'));
require.cache[dbPath] = {
  id: dbPath, filename: dbPath, loaded: true,
  exports: { sql: fakeSql, connectDB: async () => fakePool },
};
const notifPath = require.resolve(path.join(__dirname, '../notifications/notifications.queries'));
require.cache[notifPath] = {
  id: notifPath, filename: notifPath, loaded: true,
  exports: {
    createNotification: async () => {},
    createNotificationSmart: async (data, role) => {
      if (state.failRoles.has(role)) throw new Error(`فشل إرسال ${role}`);
      state.sent.push({ ...data, role });
    },
  },
};

const queries = require('./transactions.queries');
const rolesOf = (title) => state.sent.filter((n) => n.title === title).map((n) => n.role);

test('SAL-03: إنشاء بيع ببند عميل — إشعار فاتورة لأربعة أدوار وبدء تصنيع لثلاثة', async () => {
  resetStore();
  const { transactionId } = await queries.createTransaction({
    partyId: 10, warehouseId: 1, branchId: 3, empId: 5,
    transactionType: 'Sale', createdBy: 'seller', dueDate: '2027-01-25',
    details: [
      { productId: 1, quantity: 1, unitPrice: 1000 },
      { productId: 2, quantity: 1, unitPrice: 2000 },
    ],
  });
  assert.deepEqual(rolesOf('🧾 إشعار فاتورة'),
    ['Admin', 'AccountManager', 'SalesManager', 'GeneralManager']);
  assert.deepEqual(rolesOf('🏭 أمر تصنيع جديد'),
    ['ProductionManager', 'factory', 'FactoryManager']);
  const invoiceNote = state.sent.find((n) => n.title === '🧾 إشعار فاتورة');
  assert.match(invoiceNote.message,
    /^تم إنشاء فاتورة جديدة: INV-\d{4}-00001 للعميل عميل الاختبار بقيمة 3,000\.00 ج بواسطة seller$/);
  assert.equal(invoiceNote.relatedId, transactionId);
  const productionNote = state.sent.find((n) => n.title === '🏭 أمر تصنيع جديد');
  assert.match(productionNote.message, /تاريخ الاستحقاق\/الاستلام المتوقع: 2027\/01\/25/);
  assert.equal(productionNote.formName, `sales/invoices/${transactionId}/job-order`);
});

test('SAL-03: إنشاء بيع معرض فقط — لا إشعار تصنيع', async () => {
  resetStore();
  await queries.createTransaction({
    partyId: 10, warehouseId: 1, branchId: 3, empId: 5,
    transactionType: 'Sale', createdBy: 'seller',
    details: [{ productId: 1, quantity: 1, unitPrice: 1000 }],
  });
  assert.deepEqual(rolesOf('🧾 إشعار فاتورة'),
    ['Admin', 'AccountManager', 'SalesManager', 'GeneralManager']);
  assert.deepEqual(rolesOf('🏭 أمر تصنيع جديد'), []);
});

test('SAL-03: إنشاء شراء معرض — إشعار فاتورة لدورين وأمر إنتاج لثلاثة بالبنود', async () => {
  resetStore();
  await queries.createTransaction({
    partyId: 999, warehouseId: 1, branchId: 3, empId: 5,
    transactionType: 'Purchase', createdBy: 'buyer', dueDate: '2027-02-01',
    details: [{ productId: 1, quantity: 4, unitPrice: 350 }],
  });
  assert.deepEqual(rolesOf('🧾 إشعار فاتورة'), ['Admin', 'AccountManager']);
  assert.deepEqual(rolesOf('🏭 أمر إنتاج جديد — ابدأ التصنيع'),
    ['ProductionManager', 'factory', 'FactoryManager']);
  const supply = state.sent.find((n) => n.title === '🏭 أمر إنتاج جديد — ابدأ التصنيع');
  assert.match(supply.message, /• كرسي معرض — كمية 4/);
  assert.match(supply.message, /📅 تاريخ الاستلام المتوقع: 2027\/02\/01/);
});

test('SAL-03: إلغاء بيع — إشعار واحد بالسبب لأربعة أدوار، وفشل إشعار لا يكسر الإلغاء', async () => {
  resetStore();
  const { transactionId } = await queries.createTransaction({
    partyId: 10, warehouseId: 1, branchId: 3, empId: 5,
    transactionType: 'Sale', createdBy: 'seller',
    details: [{ productId: 2, quantity: 1, unitPrice: 2000 }],
  });
  state.sent = [];
  state.failRoles = new Set(['Admin']);
  const result = await queries.cancelTransaction(transactionId, 'خطأ في الإدخال', 'seller');
  assert.match(result.message, /تم إلغاء الفاتورة/);
  assert.equal(txById(transactionId).InvoiceStatus, 'Cancelled');
  // Admin فشل وحده وبقية الأدوار وصلها الإشعار
  assert.deepEqual(rolesOf('🧾 إشعار فاتورة'),
    ['AccountManager', 'SalesManager', 'GeneralManager']);
  assert.match(state.sent[0].message,
    /^تم إلغاء فاتورة - السبب: خطأ في الإدخال: INV-\d{4}-00001 للعميل عميل الاختبار بقيمة 2,000\.00 ج بواسطة seller$/);
});

test('SAL-03: فشل كل الإشعارات لا يكسر إنشاء الفاتورة', async () => {
  resetStore();
  state.failRoles = new Set(['Admin', 'AccountManager', 'SalesManager', 'GeneralManager',
    'ProductionManager', 'factory', 'FactoryManager']);
  const { transactionId } = await queries.createTransaction({
    partyId: 10, warehouseId: 1, branchId: 3, empId: 5,
    transactionType: 'Sale', createdBy: 'seller',
    details: [{ productId: 2, quantity: 1, unitPrice: 2000 }],
  });
  assert.ok(transactionId > 0);
  assert.equal(state.sent.length, 0);
});
