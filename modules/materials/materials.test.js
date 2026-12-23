// اختبارات خامات المصنع — منطق نقي وبوابات متحكم بقاعدة وهمية:
// قاعدة الرؤية الصلبة (المعرض والمبيعات لا فاتورة ولا سعر ولا
// إجمالي على أي سطح)، سقف المعتمد، اعتماد الكميات، التوزيع،
// نصوص الإشعارات حرفيًا بلا أسعار، وإخفاء مورّدي الخامات.
// التشغيل: node --test modules/materials/materials.test.js

const { test } = require('node:test');
const assert = require('node:assert/strict');

const logic = require('./materials.logic');
const { gates } = logic;

const auth = (role, username = 'tester') => ({
  userId: 5, username, role, claims: new Set(), permissions: {},
});

const SHOWROOM = ['Sales', 'SalesManager', 'GeneralManager', 'CustomerService', 'User', 'B2B', 'DesignEngineer', 'ExecutionEngineer', 'DeliveryOfficer', 'HrManager', 'ProductionManager', 'FactoryManager', 'ProductionOfficer', 'MaterialStorekeeper'];

// ═══════════════ بوابات الرؤية الصلبة ═══════════════

test('فواتير شراء الخامات: الأدمن ومدير الحسابات والمحاسب والمصنع فقط', () => {
  for (const role of ['Admin', 'AccountManager', 'Account', 'factory']) {
    assert.equal(gates.canViewPurchaseInvoices(auth(role)), true, role);
    assert.equal(gates.canSeeMaterialsSuppliers(auth(role)), true, role);
  }
  for (const role of SHOWROOM) {
    assert.equal(gates.canViewPurchaseInvoices(auth(role)), false, role);
    assert.equal(gates.canSeeMaterialsSuppliers(auth(role)), false, role);
  }
});

test('كتابة الفاتورة للأدمن والمصنع، والاستلام يضيف أمين المخزن بكميات فقط', () => {
  for (const role of ['Admin', 'factory']) {
    assert.equal(gates.canWritePurchaseInvoices(auth(role)), true, role);
  }
  for (const role of ['AccountManager', 'Account', 'MaterialStorekeeper', 'Sales']) {
    assert.equal(gates.canWritePurchaseInvoices(auth(role)), false, role);
  }
  for (const role of ['Admin', 'factory', 'MaterialStorekeeper']) {
    assert.equal(gates.canReceive(auth(role)), true, role);
  }
  for (const role of ['AccountManager', 'Account', 'Sales', 'ProductionOfficer']) {
    assert.equal(gates.canReceive(auth(role)), false, role);
  }
});

test('الكتالوج والأرصدة بلا مبيعات، وأسعار الحركات وقيمة المخزون بلا مصنع', () => {
  for (const role of ['Admin', 'AccountManager', 'Account', 'factory', 'MaterialStorekeeper']) {
    assert.equal(gates.canViewCatalog(auth(role)), true, role);
    assert.equal(gates.canViewStock(auth(role)), true, role);
  }
  for (const role of ['Sales', 'SalesManager', 'ProductionOfficer', 'FactoryManager']) {
    assert.equal(gates.canViewCatalog(auth(role)), false, role);
    assert.equal(gates.canViewStock(auth(role)), false, role);
  }
  for (const role of ['Admin', 'AccountManager', 'Account']) {
    assert.equal(gates.canSeeMovementPrices(auth(role)), true, role);
    assert.equal(gates.canSeeStockValue(auth(role)), true, role);
  }
  for (const role of ['factory', 'MaterialStorekeeper', 'Sales']) {
    assert.equal(gates.canSeeMovementPrices(auth(role)), false, role);
    assert.equal(gates.canSeeStockValue(auth(role)), false, role);
  }
});

test('إدارة الكتالوج والتعيين: الإدارة للمصنع وأمين المخزن، والتعيين للأدمن', () => {
  for (const role of ['Admin', 'factory', 'MaterialStorekeeper']) {
    assert.equal(gates.canManageCatalog(auth(role)), true, role);
  }
  assert.equal(gates.canManageCatalog(auth('AccountManager')), false);
  assert.equal(gates.canViewDesignation(auth('AccountManager')), true);
  assert.equal(gates.canViewDesignation(auth('factory')), false);
  assert.equal(gates.isAdmin(auth('Admin')), true);
  assert.equal(gates.isAdmin(auth('AccountManager')), false);
});

test('طلب الشراء: إنشاء تشغيلي، مراجعة مصنع فقط، اعتماد مدير حسابات/أدمن', () => {
  for (const role of ['Admin', 'factory', 'MaterialStorekeeper', 'ProductionManager', 'FactoryManager', 'ProductionOfficer']) {
    assert.equal(gates.canCreatePurchaseRequest(auth(role)), true, role);
  }
  for (const role of ['Sales', 'AccountManager', 'Account', 'SalesManager']) {
    assert.equal(gates.canCreatePurchaseRequest(auth(role)), false, role);
  }
  assert.equal(gates.canReviewPurchaseRequest(auth('factory')), true);
  assert.equal(gates.canReviewPurchaseRequest(auth('Admin')), true);
  assert.equal(gates.canReviewPurchaseRequest(auth('FactoryManager')), false);
  assert.equal(gates.canReviewPurchaseRequest(auth('AccountManager')), false);
  assert.equal(gates.canApprovePurchaseRequest(auth('AccountManager')), true);
  assert.equal(gates.canApprovePurchaseRequest(auth('Admin')), true);
  assert.equal(gates.canApprovePurchaseRequest(auth('factory')), false);
  assert.equal(gates.canApprovePurchaseRequest(auth('Account')), false);
  for (const role of ['factory', 'AccountManager', 'Admin']) {
    assert.equal(gates.canViewAllPurchaseRequests(auth(role)), true, role);
  }
  assert.equal(gates.canViewAllPurchaseRequests(auth('ProductionOfficer')), false);
});

test('رؤية الطلب: الكل لأصحابها، والطالب لطلبه فقط', () => {
  const request = { requestedBy: 'officer1' };
  assert.equal(logic.canSeeRequest(auth('ProductionOfficer', 'officer1'), request), true);
  assert.equal(logic.canSeeRequest(auth('ProductionOfficer', 'officer2'), request), false);
  assert.equal(logic.canSeeRequest(auth('factory', 'anyone'), request), true);
  assert.equal(logic.canSeeRequest(auth('Sales', 'officer1'), request), false);
});

// ═══════════════ الكتالوج والمخازن ═══════════════

test('كود الخامة التالي من أكبر لاحقة، وفرع المصنع بقاعدة بلازور', () => {
  assert.equal(logic.nextMaterialCode([]), 'M-0001');
  assert.equal(logic.nextMaterialCode(['M-0001', 'M-0012', 'X-99']), 'M-0013');
  assert.equal(logic.factoryBranchId([
    { branchId: 3, branchCode: '9', branchNameAr: 'المصنع', isActive: true },
    { branchId: 7, branchCode: '3', branchNameAr: 'فرع آخر', isActive: true },
  ]), 7);
  assert.equal(logic.factoryBranchId([
    { branchId: 3, branchCode: '9', branchNameAr: 'رئيسي', isActive: true },
  ]), 3);
  assert.equal(logic.factoryBranchId([
    { branchId: 8, branchCode: '9', branchNameAr: 'فرع المصنع', isActive: true },
  ]), 8);
  assert.equal(logic.factoryBranchId([]), null);
});

test('تحقق الخامة والمورّد السريع برسائل بلازور', () => {
  assert.equal(logic.validateMaterial({ unit: 'لوح' }, { isNew: true }).error, 'اسم الخامة مطلوب.');
  assert.equal(logic.validateMaterial({ name: 'زان' }, { isNew: true }).error, 'وحدة الخامة مطلوبة.');
  assert.equal(
    logic.validateMaterial({ name: 'زان', unit: 'لوح', minLevel: -1 }, { isNew: true }).error,
    'الحد الأدنى لا يمكن أن يكون سالبًا.',
  );
  assert.equal(
    logic.validateMaterial({ name: 'زان', unit: 'لوح' }, { isNew: false }).error,
    'كود الخامة مطلوب.',
  );
  assert.equal(logic.validateQuickSupplier({}).error, 'اكتب اسم المورّد أولًا.');
  assert.match(
    logic.validateQuickSupplier({ partyName: 'مورد', openingBalance: -5 }).error,
    /لا يكون سالبًا/,
  );
  const supplier = logic.validateQuickSupplier({
    partyName: 'مورد', openingBalance: 100, balanceType: 'X',
  }).value;
  assert.equal(supplier.balanceType, 'C');
});

// ═══════════════ فاتورة الشراء وسقف المعتمد ═══════════════

const materialsById = new Map([
  [1, { name: 'خشب زان', unit: 'لوح', isActive: true }],
  [2, { name: 'قشرة', unit: 'متر', isActive: true }],
  [3, { name: 'موقوفة', unit: 'قطعة', isActive: false }],
]);

test('بنود الفاتورة: إجماليات خادمية وخصم مضبوط وخامة موقوفة مرفوضة', () => {
  const okResult = logic.validateInvoiceLines([
    { materialId: 1, quantity: 2.5, unitPrice: 100 },
    { materialId: 2, quantity: 3, unitPrice: 33.333 },
  ], materialsById, 50);
  assert.equal(okResult.value.totalAmount, 350);
  assert.equal(okResult.value.grandTotal, 300);
  assert.equal(okResult.value.lines[0].unit, 'لوح');
  assert.match(
    logic.validateInvoiceLines([{ materialId: 3, quantity: 1, unitPrice: 1 }], materialsById, 0).error,
    /موقوفة ولا تُشترى/,
  );
  assert.match(
    logic.validateInvoiceLines([{ materialId: 1, quantity: 0, unitPrice: 1 }], materialsById, 0).error,
    /أكبر من صفر/,
  );
  assert.equal(
    logic.validateInvoiceLines([{ materialId: 1, quantity: 1, unitPrice: 10 }], materialsById, 11).error,
    'قيمة الخصم غير صحيحة.',
  );
  assert.equal(logic.nextInvoiceNumber('MAT-2026-00041', 2026), 'MAT-2026-00042');
  assert.equal(logic.nextInvoiceNumber(null, 2026), 'MAT-2026-00001');
});

function capFixture(overrides = {}) {
  return {
    request: {
      requestNumber: 'PR-2026-0001', status: 'PartiallyApproved', warehouseId: 9,
    },
    invoiceId: null,
    warehouseId: 9,
    warehouseName: 'مخزن خامات المصنع',
    lines: [{ materialId: 1, quantity: 4, purchaseRequestAllocationId: 11 }],
    requestLines: [{ requestLineId: 21, materialId: 1, approvedQuantity: 10 }],
    allocations: [
      { allocationId: 11, requestLineId: 21, approvedQuantity: 6 },
      { allocationId: 12, requestLineId: 21, approvedQuantity: 4 },
    ],
    priorLines: [{ materialId: 1, quantity: 2, purchaseRequestAllocationId: 11 }],
    materialsById,
    ...overrides,
  };
}

test('سقف المعتمد: التوزيع والخامة والمخزن وحالة الطلب', () => {
  assert.equal(logic.checkApprovedCap(capFixture()), null);
  assert.match(
    logic.checkApprovedCap(capFixture({
      lines: [{ materialId: 1, quantity: 5, purchaseRequestAllocationId: 11 }],
    })),
    /تتجاوز المتبقي المعتمد له/,
  );
  assert.match(
    logic.checkApprovedCap(capFixture({
      lines: [{ materialId: 2, quantity: 1, purchaseRequestAllocationId: 12 }],
    })),
    /لا يخص طلب الشراء/,
  );
  assert.match(
    logic.checkApprovedCap(capFixture({
      lines: [{ materialId: 1, quantity: 1, purchaseRequestAllocationId: null }],
    })),
    /يجب أن يرتبط بتوزيع معتمد/,
  );
  assert.match(
    logic.checkApprovedCap(capFixture({ warehouseId: 8 })),
    /مخزن الفاتورة يجب أن يكون مخزن طلب الشراء/,
  );
  assert.match(
    logic.checkApprovedCap(capFixture({
      request: { requestNumber: 'PR-2026-0001', status: 'PendingApproval', warehouseId: 9 },
    })),
    /غير معتمد الكميات بعد/,
  );
});

// ═══════════════ طلب الشراء واعتماده ═══════════════

test('بنود الطلب: التوزيع يساوي المطلوب، وبلا توزيع مخزون عام كامل', () => {
  const okResult = logic.validateRequestLines({
    requestingDepartment: 'قسم النجارة',
    warehouseId: 9,
    lines: [{
      materialId: 1,
      requestedQuantity: 10,
      allocations: [
        { executionOrderId: 92, requestedQuantity: 6 },
        { requestedQuantity: 4 },
      ],
    }, { materialId: 2, requestedQuantity: 3 }],
  }, materialsById, new Set([92]));
  assert.equal(okResult.error, undefined);
  assert.deepEqual(okResult.value.lines[1].allocations, [{ executionOrderId: null, requestedQuantity: 3 }]);
  assert.match(
    logic.validateRequestLines({
      requestingDepartment: 'قسم النجارة',
      lines: [{
        materialId: 1, requestedQuantity: 10,
        allocations: [{ requestedQuantity: 9 }],
      }],
    }, materialsById, new Set()).error,
    /لا يساوي الكمية المطلوبة/,
  );
  assert.match(
    logic.validateRequestLines({
      requestingDepartment: 'قسم النجارة',
      lines: [{
        materialId: 1, requestedQuantity: 10,
        allocations: [{ executionOrderId: 777, requestedQuantity: 10 }],
      }],
    }, materialsById, new Set()).error,
    /غير موجود/,
  );
  assert.equal(logic.nextRequestNumber('PR-2026-0009', 2026), 'PR-2026-0010');
});

test('اعتماد الكميات: جزئي وكامل ورفض كلي وسبب الصفر', () => {
  const lines = [
    { requestLineId: 21, materialId: 1, requestedQuantity: 10 },
    { requestLineId: 22, materialId: 2, requestedQuantity: 5 },
  ];
  const allocations = [
    { allocationId: 11, requestLineId: 21, requestedQuantity: 6 },
    { allocationId: 12, requestLineId: 21, requestedQuantity: 4 },
    { allocationId: 13, requestLineId: 22, requestedQuantity: 5 },
  ];
  const names = new Map([[1, 'خشب زان'], [2, 'قشرة']]);
  const partial = logic.planApproval({
    lines, allocations, materialNames: names,
    approval: [
      { requestLineId: 21, allocations: [{ allocationId: 11, approvedQuantity: 6 }, { allocationId: 12, approvedQuantity: 2 }] },
      { requestLineId: 22, rejectionReason: 'متوفرة بالمخزن', allocations: [{ allocationId: 13, approvedQuantity: 0 }] },
    ],
  });
  assert.equal(partial.value.status, 'PartiallyApproved');
  assert.equal(partial.value.lines[0].approvedQuantity, 8);
  const full = logic.planApproval({
    lines, allocations, materialNames: names,
    approval: [
      { requestLineId: 21, allocations: [{ allocationId: 11 }, { allocationId: 12 }] },
      { requestLineId: 22, allocations: [{ allocationId: 13 }] },
    ],
  });
  assert.equal(full.value.status, 'Approved');
  assert.match(
    logic.planApproval({
      lines, allocations, materialNames: names,
      approval: [
        { requestLineId: 21, allocations: [{ allocationId: 11, approvedQuantity: 7 }, { allocationId: 12, approvedQuantity: 0 }] },
        { requestLineId: 22, allocations: [{ allocationId: 13, approvedQuantity: 0 }] },
      ],
    }).error,
    /بين صفر والمطلوب/,
  );
  assert.match(
    logic.planApproval({
      lines, allocations, materialNames: names,
      approval: [
        { requestLineId: 21, allocations: [{ allocationId: 11, approvedQuantity: 0 }, { allocationId: 12, approvedQuantity: 0 }] },
        { requestLineId: 22, allocations: [{ allocationId: 13, approvedQuantity: 0 }] },
      ],
    }).error,
    /سبب رفض بند/,
  );
});

// ═══════════════ الإشعارات حرفيًا بلا أسعار ═══════════════

test('إشعارات الفاتورة والطلب بنصوص بلازور ومستقبليها، بلا أي مبلغ', () => {
  const created = logic.invoiceCreatedNotice({
    invoiceId: 4, invoiceNumber: 'MAT-2026-00004',
    warehouseName: 'مخزن خامات المصنع', actor: 'factory1',
  });
  assert.equal(created.title, 'فاتورة شراء خامات بانتظار الاستلام');
  assert.deepEqual(created.targets, ['factory', 'MaterialStorekeeper']);
  assert.equal(created.formName, 'factory/material-receipts');
  const received = logic.invoiceReceivedNotice({
    invoiceId: 4, invoiceNumber: 'MAT-2026-00004', actor: 'store1',
  });
  assert.deepEqual(received.targets, ['Admin', 'AccountManager']);
  const request = {
    requestId: 7, requestNumber: 'PR-2026-0007',
    requestingDepartment: 'قسم النجارة', requestedBy: 'officer1',
  };
  assert.deepEqual(logic.requestSubmittedNotices(request)[0].targets, ['factory']);
  const passed = logic.requestFactoryReviewNotices(request, { pass: true });
  assert.deepEqual(passed[0].targets, ['AccountManager', 'Admin']);
  assert.deepEqual(passed[1].targets, ['officer1']);
  const approved = logic.requestApprovedNotices(request, {
    status: 'PartiallyApproved', actor: 'accounts1',
  });
  assert.equal(approved[0].title, 'اعتُمدت كميات طلب شراء الخامات');
  assert.deepEqual(approved[1].targets, ['factory']);
  for (const notice of [created, received, ...passed, ...approved]) {
    assert.doesNotMatch(`${notice.title} ${notice.message}`, /جنيه|إجمالي|سعر|\d+\.\d{2}/);
  }
  // إشعار الطالب لا يعود لفاعله
  assert.equal(logic.dropSelfNotices(passed, 'officer1').length, 1);
});

// ═══════════════ المتحكم: عمى المعرض قبل أي استعلام ═══════════════

const DB = { queries: [] };
function makeType(name) {
  const fn = (...args) => ({ __type: name, args });
  fn.MAX = 'MAX';
  return fn;
}
class FakeRequest {
  constructor() { this.params = {}; }
  input(name, type, value) {
    this.params[name] = value !== undefined ? value : type;
    return this;
  }
  async query(text) {
    DB.queries.push(String(text));
    throw new Error('لا يجب الوصول لقاعدة البيانات في هذا الاختبار');
  }
}
const fakePool = { request: () => new FakeRequest() };
const fakeSql = {
  Int: makeType('Int'), NVarChar: makeType('NVarChar'),
  Decimal: makeType('Decimal'), Bit: makeType('Bit'),
  Date: makeType('Date'), DateTime: makeType('DateTime'), MAX: 'MAX',
  Transaction: class {},
};
const dbPath = require.resolve('../../core/database');
require.cache[dbPath] = {
  id: dbPath, filename: dbPath, loaded: true,
  exports: { sql: fakeSql, connectDB: async () => fakePool },
};
const notifPath = require.resolve('../notifications/notifications.queries');
require.cache[notifPath] = {
  id: notifPath, filename: notifPath, loaded: true,
  exports: { createNotificationSmart: async () => 0 },
};
const controller = require('./materials.controller');

function fakeRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

test('المعرض والمبيعات: 403 على كل سطح مال قبل أي استعلام', async () => {
  const surfaces = [
    ['summary', {}],
    ['listCatalog', {}],
    ['listInvoices', {}],
    ['getInvoice', { invoiceId: '1' }],
    ['nextInvoiceNumber', {}],
    ['searchSuppliers', {}],
    ['lastPrice', { materialId: '1' }],
    ['stock', { warehouseId: '1' }],
    ['listWarehouses', {}],
    ['listFactoryWarehouses', {}],
    ['listReceipts', {}],
    ['getReceipt', { invoiceId: '1' }],
    ['listRequests', {}],
    ['requestOptions', {}],
  ];
  for (const role of ['Sales', 'SalesManager']) {
    for (const [handler, params] of surfaces) {
      DB.queries = [];
      const res = fakeRes();
      await controller[handler](
        { auth: auth(role), params, query: {}, body: {} }, res,
      );
      assert.equal(res.statusCode, 403, `${role} ${handler}`);
      assert.equal(res.body.success, false);
      assert.equal(DB.queries.length, 0, `${role} ${handler} لمس القاعدة`);
      assert.doesNotMatch(JSON.stringify(res.body), /grandTotal|unitPrice|totalAmount/);
    }
  }
});

test('أمين المخزن لا يرى الفواتير، والمحاسب لا يكتبها ولا يعتمد طلبًا', async () => {
  const cases = [
    ['MaterialStorekeeper', 'listInvoices'],
    ['MaterialStorekeeper', 'getInvoice'],
    ['MaterialStorekeeper', 'searchSuppliers'],
    ['Account', 'createInvoice'],
    ['Account', 'approveRequest'],
    ['AccountManager', 'createInvoice'],
    ['factory', 'approveRequest'],
    ['ProductionOfficer', 'factoryReviewRequest'],
  ];
  for (const [role, handler] of cases) {
    DB.queries = [];
    const res = fakeRes();
    await controller[handler](
      { auth: auth(role), params: { invoiceId: '1', requestId: '1' }, query: {}, body: {} },
      res,
    );
    assert.equal(res.statusCode, 403, `${role} ${handler}`);
    assert.equal(DB.queries.length, 0, `${role} ${handler} لمس القاعدة`);
  }
});
