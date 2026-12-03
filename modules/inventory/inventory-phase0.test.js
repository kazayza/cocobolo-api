// اختبارات مُحاكاة (stubbed) لبندي المرحلة ٠ في المخزون — بلا قاعدة حية.
// INV-06: الإدخال اليدوي «In» فقط بأسباب القائمة المغلقة وختم التسمية
//   (بلازور StockService.AddStockEntryAsync:198,229-257 + StockEntry.razor:112-117).
// INV-09: استبعاد منتجات العملاء (Products.Customer IS NOT NULL) من المستويات
//   والقيمة (بلازور StockService:140 وGetStockValueAsync:859).
// المُحاكي يطبّق شرط الاستبعاد فقط إن ورد حرفيًا في نص الاستعلام،
// حتى يفشل الاختبار فعليًا عند غياب الشرط من SQL.
// التشغيل: node --test modules/inventory/inventory-phase0.test.js

const { test } = require('node:test');
const assert = require('node:assert/strict');

const state = { store: null };
let nextTxId;

function resetStore() {
  nextTxId = 9000;
  state.store = {
    warehouses: [
      { WarehouseID: 1, WarehouseName: 'المخزن الرئيسي', Location: null, IsActive: 1, Notes: null, BranchID: 10 },
      { WarehouseID: 2, WarehouseName: 'مخزن معطّل', Location: null, IsActive: 0, Notes: null, BranchID: 10 },
    ],
    branches: [
      { BranchID: 10, BranchNameAr: 'الفرع الرئيسي', BranchNameEn: 'Main' },
    ],
    products: [
      {
        ProductID: 100, ProductName: 'كرسي سفرة', ProductDescription: 'خشب زان', Customer: null,
        PurchasePrice: 500, PurchasePriceCClass: null, PurchasePriceElite: null,
        SuggestedSalePrice: 800, SuggestedSalePriceCClass: null, SuggestedSalePriceElite: null,
      },
      {
        ProductID: 200, ProductName: 'طاولة عميل مخصصة', ProductDescription: '', Customer: 55,
        PurchasePrice: 900, PurchasePriceCClass: null, PurchasePriceElite: null,
        SuggestedSalePrice: 1500, SuggestedSalePriceCClass: null, SuggestedSalePriceElite: null,
      },
    ],
    stockLevels: [
      { StockLevelID: 1, ProductID: 100, WarehouseID: 1, Quantity: 5, LastUpdatedAt: null },
      { StockLevelID: 2, ProductID: 200, WarehouseID: 1, Quantity: 7, LastUpdatedAt: null },
    ],
    stockTransactions: [],
  };
}
resetStore();

const productById = (id) => state.store.products.find((p) => p.ProductID === Number(id));
const levelQty = (productId, warehouseId) => {
  const l = state.store.stockLevels.find((x) => x.ProductID === productId && x.WarehouseID === warehouseId);
  return l ? l.Quantity : 0;
};

function executeQuery(rawText, p) {
  const text = rawText.replace(/\s+/g, ' ');
  const s = state.store;

  // مخزن بالمعرف (فحص النشاط في الإدخال اليدوي)
  if (text.includes('FROM Warehouses WHERE WarehouseID = @warehouseId')) {
    const w = s.warehouses.find((x) => x.WarehouseID === Number(p.warehouseId));
    return { recordset: w ? [w] : [] };
  }
  // منتج بالمعرف (فحص منتج العميل)
  if (text.includes('SELECT ProductID, Customer FROM Products WHERE ProductID = @productId')) {
    const pr = productById(p.productId);
    return { recordset: pr ? [{ ProductID: pr.ProductID, Customer: pr.Customer }] : [] };
  }
  // إدراج حركة مخزون
  if (text.includes('INSERT INTO StockTransactions')) {
    const row = {
      TransactionID: nextTxId++,
      ProductID: p.productId, WarehouseID: p.warehouseId,
      TransactionType: p.transactionType, Quantity: p.quantity,
      ReferenceID: p.referenceId, ReferenceType: p.referenceType,
      UnitPrice: p.unitPrice, TotalAmount: p.totalAmount,
      Notes: p.notes, CreatedBy: p.createdBy,
    };
    s.stockTransactions.push(row);
    return { recordset: [{ TransactionID: row.TransactionID }] };
  }
  // رفع/إنشاء مستوى مخزون (مسار الإدخال اليدوي)
  if (text.includes('IF EXISTS (SELECT 1 FROM StockLevels')) {
    const existing = s.stockLevels.find((x) => x.ProductID === Number(p.productId) && x.WarehouseID === Number(p.warehouseId));
    if (existing) existing.Quantity += p.quantity;
    else s.stockLevels.push({ StockLevelID: 99, ProductID: Number(p.productId), WarehouseID: Number(p.warehouseId), Quantity: p.quantity, LastUpdatedAt: null });
    return { recordset: [] };
  }
  // قائمة المخازن مع مجاميع المستويات — الاستبعاد يُطبَّق فقط إن ورد شرطه في SQL
  if (text.includes('FROM Warehouses w') && text.includes('ProductsCount')) {
    const excludeCustomers = text.includes('p.Customer IS NOT NULL');
    const rows = s.warehouses.map((w) => {
      const levels = s.stockLevels.filter((l) => l.WarehouseID === w.WarehouseID
        && (!excludeCustomers || productById(l.ProductID).Customer == null));
      return {
        ...w, BranchId: w.BranchID, BranchNameAr: 'الفرع الرئيسي', BranchName: 'Main',
        ProductsCount: levels.filter((l) => l.Quantity !== 0).length,
        TotalQuantity: levels.reduce((sum, l) => sum + l.Quantity, 0),
      };
    });
    return { recordset: rows };
  }
  // مستويات المخزون — الاستبعاد يُطبَّق فقط إن ورد «p.Customer IS NULL» في SQL
  if (text.includes('FROM StockLevels sl') && text.includes('sl.StockLevelID')) {
    const excludeCustomers = text.includes('p.Customer IS NULL');
    let rows = s.stockLevels.map((l) => {
      const pr = productById(l.ProductID);
      const w = s.warehouses.find((x) => x.WarehouseID === l.WarehouseID);
      return {
        StockLevelID: l.StockLevelID, ProductID: l.ProductID, WarehouseID: l.WarehouseID,
        Quantity: l.Quantity, LastUpdatedAt: l.LastUpdatedAt,
        ProductName: pr.ProductName, ProductDescription: pr.ProductDescription,
        WarehouseName: w.WarehouseName, BranchId: w.BranchID,
        BranchNameAr: 'الفرع الرئيسي', BranchName: 'Main',
      };
    });
    if (excludeCustomers) rows = rows.filter((r) => productById(r.ProductID).Customer == null);
    if (p.warehouseId) rows = rows.filter((r) => r.WarehouseID === Number(p.warehouseId));
    if (p.branchId) rows = rows.filter((r) => r.BranchId === Number(p.branchId));
    return { recordset: rows };
  }
  // قيمة المخزون — صفوف خام؛ الاستبعاد يُطبَّق فقط إن ورد شرطه في SQL
  if (text.includes('FROM StockLevels sl') && text.includes('SuggestedSalePriceElite')) {
    const excludeCustomers = text.includes('p.Customer IS NULL');
    let rows = s.stockLevels
      .filter((l) => l.Quantity > 0)
      .map((l) => {
        const pr = productById(l.ProductID);
        const w = s.warehouses.find((x) => x.WarehouseID === l.WarehouseID);
        return {
          ProductId: l.ProductID, ProductName: pr.ProductName,
          WarehouseId: l.WarehouseID, WarehouseName: w.WarehouseName,
          BranchId: w.BranchID, BranchNameAr: 'الفرع الرئيسي',
          Quantity: l.Quantity,
          PurchasePrice: pr.PurchasePrice, PurchasePriceCClass: pr.PurchasePriceCClass, PurchasePriceElite: pr.PurchasePriceElite,
          SuggestedSalePrice: pr.SuggestedSalePrice, SuggestedSalePriceCClass: pr.SuggestedSalePriceCClass, SuggestedSalePriceElite: pr.SuggestedSalePriceElite,
          _warehouseActive: w.IsActive,
        };
      })
      .filter((r) => r._warehouseActive === 1);
    if (excludeCustomers) rows = rows.filter((r) => productById(r.ProductId).Customer == null);
    if (p.branchId) rows = rows.filter((r) => r.BranchId === Number(p.branchId));
    if (p.warehouseId) rows = rows.filter((r) => r.WarehouseId === Number(p.warehouseId));
    return { recordset: rows };
  }
  throw new Error(`unstubbed query: ${text.slice(0, 160)}`);
}

class FakeRequest {
  constructor() { this.params = {}; }
  input(name, _type, value) { this.params[name] = value; return this; }
  async query(text) { return executeQuery(text, this.params); }
}
class FakeTransaction {
  constructor(_pool) { this.snapshot = null; }
  request() { return new FakeRequest(); }
  async begin() { this.snapshot = structuredClone(state.store); }
  async commit() { this.snapshot = null; }
  async rollback() { if (this.snapshot) state.store = this.snapshot; this.snapshot = null; }
}
const fakePool = { request: () => new FakeRequest() };
function NVarCharFn() { return 'NVarChar'; }
NVarCharFn.MAX = -1;
const fakeSql = {
  Int: 'Int', NVarChar: NVarCharFn, Decimal: () => 'Decimal', Date: 'Date',
  DateTime: 'DateTime', DateTime2: 'DateTime2', Bit: 'Bit', MAX: -1,
  Transaction: FakeTransaction, Request: FakeRequest,
};
const fakeDb = { sql: fakeSql, connectDB: async () => fakePool, getPool: () => fakePool };

const dbPath = require.resolve('../../core/database');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: fakeDb };

const q = require('./inventory.queries');

// ── INV-06: الإخراج اليدوي مرفوض ويُوجَّه للتحويل ─────────────────────
test('INV-06: manual Out is rejected and directed to warehouse transfer, with no writes', async () => {
  resetStore();
  await assert.rejects(
    q.createStockTransaction({
      productId: 100, warehouseId: 1, branchId: 10,
      transactionType: 'Out', quantity: 2,
      referenceType: 'Adjustment', createdBy: 'admin',
    }),
    (err) => err.statusCode === 400 && /التحويل المخزني/.test(err.message),
  );
  assert.equal(state.store.stockTransactions.length, 0);
  assert.equal(levelQty(100, 1), 5);
});

// ── INV-06: سبب خارج القائمة المغلقة مرفوض ───────────────────────────
test('INV-06: In with a reason outside the closed list is rejected, with no writes', async () => {
  resetStore();
  await assert.rejects(
    q.createStockTransaction({
      productId: 100, warehouseId: 1, branchId: 10,
      transactionType: 'In', quantity: 2,
      referenceType: 'SaleInvoice', createdBy: 'admin',
    }),
    (err) => err.statusCode === 400 && /سبب الحركة/.test(err.message),
  );
  await assert.rejects(
    q.createStockTransaction({
      productId: 100, warehouseId: 1, branchId: 10,
      transactionType: 'In', quantity: 2, createdBy: 'admin',
    }),
    (err) => err.statusCode === 400 && /سبب الحركة/.test(err.message),
  );
  assert.equal(state.store.stockTransactions.length, 0);
  assert.equal(levelQty(100, 1), 5);
});

// ── INV-06: سبب داخل القائمة يُختم بتسميته على الملاحظات ─────────────
test('INV-06: In with a listed reason stamps the reason label on notes (label | notes)', async () => {
  resetStore();
  const id = await q.createStockTransaction({
    productId: 100, warehouseId: 1, branchId: 10,
    transactionType: 'In', quantity: 4, unitPrice: 500,
    referenceType: 'FactoryReceive', notes: 'دفعة أولى', createdBy: 'admin',
  });
  assert.ok(id > 0);
  const tx = state.store.stockTransactions[0];
  assert.equal(tx.TransactionType, 'In');
  assert.equal(tx.ReferenceType, 'FactoryReceive');
  assert.equal(tx.Notes, 'استلام من المصنع | دفعة أولى');
  assert.equal(tx.TotalAmount, 2000);
  assert.equal(levelQty(100, 1), 9);
});

test('INV-06: In with a listed reason and no notes stamps the label alone', async () => {
  resetStore();
  await q.createStockTransaction({
    productId: 100, warehouseId: 1, branchId: 10,
    transactionType: 'In', quantity: 1,
    referenceType: 'OpeningBalance', createdBy: 'admin',
  });
  assert.equal(state.store.stockTransactions[0].Notes, 'رصيد افتتاحي');
  assert.equal(state.store.stockTransactions[0].ReferenceType, 'OpeningBalance');
});

// ── INV-06: منتج العميل مرفوض في الإدخال اليدوي كما في بلازور ────────
test('INV-06: customer product is rejected from manual entry', async () => {
  resetStore();
  await assert.rejects(
    q.createStockTransaction({
      productId: 200, warehouseId: 1, branchId: 10,
      transactionType: 'In', quantity: 1,
      referenceType: 'OpeningBalance', createdBy: 'admin',
    }),
    (err) => err.statusCode === 400 && /منتجات العملاء/.test(err.message),
  );
  assert.equal(state.store.stockTransactions.length, 0);
});

// ── INV-09: منتج العميل لا يظهر في المستويات ─────────────────────────
test('INV-09: customer product does not appear in stock levels', async () => {
  resetStore();
  const levels = await q.getStockLevels();
  assert.deepEqual(levels.map((l) => l.ProductID), [100]);
});

// ── INV-09: منتج العميل لا يدخل قيمة المخزون ولا ملخصها ─────────────
test('INV-09: customer product is excluded from stock value and its summary', async () => {
  resetStore();
  const { rows, summary } = await q.getStockValue({});
  assert.deepEqual(rows.map((r) => r.ProductId), [100]);
  assert.equal(summary.TotalProducts, 1);
  assert.equal(summary.TotalQuantity, 5);
  assert.equal(summary.TotalCostValue, 5 * 500);
  assert.equal(summary.TotalSaleValue, 5 * 800);
});

// ── INV-09: مجاميع المخازن (عدد/كمية) تستبعد منتجات العملاء ──────────
test('INV-09: warehouse level aggregates exclude customer products', async () => {
  resetStore();
  const warehouses = await q.getAllWarehouses();
  const main = warehouses.find((w) => w.WarehouseID === 1);
  assert.equal(main.ProductsCount, 1);
  assert.equal(main.TotalQuantity, 5);
});
