// اختبارات إجراءات عمل التسعير (انتقالات ProductPricingTransitions):
// ١) تصفية العرض بالحالة والدور + عنوان الإجراء (مرآة ProductForm)
// ٢) التحقق من التنفيذ: حالة خاطئة / دور غير مسموح / بوابة الخدمة /
//    شرط حالة الخدمة (نصوص ProductService في بلازور)
// ٣) بوابة EnsureProductWorkflow في سياسات المنتجات
// ٤) التنفيذ الفعلي ضد قاعدة وهمية عاملة: انتقال مباشر يغيّر الحالة
//    ويكتب التدقيق، طلب تعديل تكلفة، اعتماد تكلفة يعيد حساب البيع
//    بالنسب، واعتماد تعديل بيع يطبّق الطلبات المعلّقة
// التشغيل: node --test modules/products/products-transitions.test.js

const { test } = require('node:test');
const assert = require('node:assert/strict');

// ── قاعدة بيانات وهمية عاملة قبل تحميل الاستعلامات ──────────────
function makeType(name) {
  const fn = (...args) => ({ __type: name, args });
  fn.MAX = 'MAX';
  return fn;
}

const DB = {
  product: null,
  transitions: [],
  requests: [],
  margins: null,
  priceHistory: [],
  audit: [],
};

function resetDB() {
  DB.product = null;
  DB.transitions = [];
  DB.requests = [];
  DB.margins = null;
  DB.priceHistory = [];
  DB.audit = [];
}

function dispatch(text, params) {
  const sqlText = String(text).replace(/\s+/g, ' ');
  if (sqlText.includes("OBJECT_ID('dbo.ProductPricingTransitions')")) {
    return { recordset: [{ ObjId: 101 }] };
  }
  if (sqlText.includes("OBJECT_ID('dbo.Audit_Log')")) {
    return { recordset: [{ ObjId: 202 }] };
  }
  if (sqlText.includes('FROM ProductPricingTransitions WHERE TransitionID')) {
    const row = DB.transitions.find((t) => t.TransitionID === params.transitionId);
    return { recordset: row ? [{ ...row }] : [] };
  }
  if (sqlText.includes('FROM ProductPricingTransitions t')) {
    return { recordset: DB.transitions.map((t) => ({ ...t })) };
  }
  if (sqlText.includes('SELECT ProductID, PricingStatusID FROM Products')) {
    if (!DB.product) return { recordset: [] };
    return {
      recordset: [{ ProductID: DB.product.ProductID, PricingStatusID: DB.product.PricingStatusID }],
    };
  }
  if (sqlText.includes('FROM Products WITH (UPDLOCK, ROWLOCK)') || sqlText.includes('SELECT * FROM Products WHERE')) {
    return { recordset: DB.product ? [{ ...DB.product }] : [] };
  }
  if (sqlText.includes('FROM PriceChangeRequests WITH (UPDLOCK, ROWLOCK)')) {
    return {
      recordset: DB.requests
        .filter((r) => r.ProductID === params.productId && r.Status === 'Pending')
        .map((r) => ({ ...r })),
    };
  }
  if (sqlText.includes('FROM PricingMargins')) {
    return { recordset: DB.margins ? [{ ...DB.margins }] : [] };
  }
  if (sqlText.includes('UPDATE Products SET')) {
    if (!DB.product || DB.product.PricingStatusID !== params.fromStatus) {
      return { recordset: [], rowsAffected: [0] };
    }
    for (const [key, value] of Object.entries(params)) {
      if (key.startsWith('sale_')) DB.product[key.slice(5)] = value;
    }
    DB.product.PricingStatusID = params.toStatus;
    return { recordset: [], rowsAffected: [1] };
  }
  if (sqlText.includes('UPDATE PriceChangeRequests')) {
    const row = DB.requests.find((r) => r.RequestID === params.requestId);
    if (row) {
      row.Status = 'Approved';
      row.ReviewedBy = params.username;
      row.ReviewedAt = new Date();
    }
    return { recordset: [], rowsAffected: [row ? 1 : 0] };
  }
  if (sqlText.includes('INSERT INTO PriceHistory')) {
    DB.priceHistory.push({
      ProductID: params.productId,
      PriceType: params.priceType,
      OldPrice: params.oldPrice,
      NewPrice: params.newPrice,
      ChangedBy: params.changedBy,
      ChangeReason: params.reason,
    });
    return { recordset: [], rowsAffected: [1] };
  }
  if (sqlText.includes('INSERT INTO [dbo].[Audit_Log]')) {
    DB.audit.push({
      ActionType: params.action,
      PrimaryKeyValue: params.key,
      OldData: params.oldData,
      NewData: params.newData,
      AccessUserName: params.username,
    });
    return { recordset: [], rowsAffected: [1] };
  }
  throw new Error(`استعلام غير متوقع في الاختبارات: ${sqlText.slice(0, 120)}`);
}

class FakeRequest {
  constructor() {
    this.params = {};
  }
  input(name, type, value) {
    this.params[name] = value !== undefined ? value : type;
    return this;
  }
  async query(text) {
    return dispatch(text, this.params);
  }
}

class FakeTransaction {
  async begin() {}
  async commit() {}
  async rollback() {}
  request() {
    return new FakeRequest();
  }
}

const fakePool = { request: () => new FakeRequest() };
const fakeSql = {
  Int: makeType('Int'),
  BigInt: makeType('BigInt'),
  NVarChar: makeType('NVarChar'),
  VarChar: makeType('VarChar'),
  Decimal: makeType('Decimal'),
  Float: makeType('Float'),
  Bit: makeType('Bit'),
  DateTime: makeType('DateTime'),
  MAX: 'MAX',
  Transaction: FakeTransaction,
};

const dbPath = require.resolve('../../core/database');
require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  exports: { sql: fakeSql, connectDB: async () => fakePool },
};
const firebasePath = require.resolve('../../core/firebase');
require.cache[firebasePath] = {
  id: firebasePath,
  filename: firebasePath,
  loaded: true,
  exports: { sendPushNotification: async () => {}, isFirebaseReady: () => false },
};

const wf = require('./pricing-workflow');
const queries = require('./products.queries');
const { products: productPolicy } = require('../../shared/authorization.policy');

function baseProduct(overrides = {}) {
  return {
    ProductID: 42,
    ProductName: 'طاولة أندلس',
    PricingStatusID: 1,
    PurchasePriceCClass: null,
    PurchasePrice: null,
    PurchasePriceElite: null,
    SuggestedSalePriceCClass: null,
    SuggestedSalePrice: null,
    SuggestedSalePriceElite: null,
    CreatedBy: 'seller1',
    ...overrides,
  };
}

// ═══════════════ ١) تصفية العرض وعنوان الإجراء ═══════════════

const SAMPLE_ROWS = [
  { TransitionID: 1, FromStatusID: 1, ToStatusID: 2, AllowedRole: 'factory', RequiresApproval: false, ToStatusName: 'WaitingForPricing' },
  { TransitionID: 2, FromStatusID: 1, ToStatusID: 3, AllowedRole: 'Admin', RequiresApproval: false, ToStatusName: 'Priced' },
  { TransitionID: 3, FromStatusID: 3, ToStatusID: 7, AllowedRole: 'Sales', RequiresApproval: true, ToStatusName: 'SalePriceChangeRequested' },
];

test('تصفية العرض: من الحالة الحالية وللدور المطابق فقط (بلا حساسية لحالة الأحرف)', () => {
  const forFactory = wf.filterTransitionsForRole(SAMPLE_ROWS, 1, 'Factory');
  assert.equal(forFactory.length, 1);
  assert.equal(forFactory[0].transitionId, 1);
  assert.equal(forFactory[0].toStatusName, 'WaitingForPricing');
  assert.equal(forFactory[0].toStatusLabel, 'بانتظار التسعير');
  assert.equal(forFactory[0].actionLabel, 'بانتظار التسعير'); // اسم لاتيني → العربي
  assert.equal(forFactory[0].requiresApproval, false);

  const forSales = wf.filterTransitionsForRole(SAMPLE_ROWS, 3, 'sales');
  assert.equal(forSales.length, 1);
  assert.equal(forSales[0].transitionId, 3);
  assert.equal(forSales[0].requiresApproval, true);
  assert.equal(forSales[0].toStatusLabel, 'طلب تعديل سعر البيع');

  assert.deepEqual(wf.filterTransitionsForRole(SAMPLE_ROWS, 1, 'Sales'), []);
  assert.deepEqual(wf.filterTransitionsForRole(SAMPLE_ROWS, 5, 'Admin'), []);
});

test('عنوان الإجراء: لاتيني → عربي، وغير اللاتيني كما هو، والفارغ عربي', () => {
  assert.equal(wf.actionTitle(2, 'WaitingForPricing'), 'بانتظار التسعير');
  assert.equal(wf.actionTitle(2, 'اسم عربي مخصص'), 'اسم عربي مخصص');
  assert.equal(wf.actionTitle(2, null), 'بانتظار التسعير');
  assert.equal(wf.actionTitle(2, '  '), 'بانتظار التسعير');
});

// ═══════════════ ٢) التحقق من التنفيذ ═══════════════

test('التحقق: انتقال من حالة خاطئة يُرفض بحالة صريحة', () => {
  const result = wf.validateTransitionExecution({
    productStatusId: 3,
    transition: SAMPLE_ROWS[0], // من 1
    userRole: 'factory',
    canUseWorkflowServices: false,
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'TRANSITION_STATE');
});

test('التحقق: دور غير مسموح يُرفض', () => {
  const result = wf.validateTransitionExecution({
    productStatusId: 1,
    transition: SAMPLE_ROWS[0],
    userRole: 'Sales',
    canUseWorkflowServices: true,
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'ROLE');
});

test('التحقق: مسار خدمة بلا بوابة يُرفض، وبالبوابة يمر', () => {
  const transition = { TransitionID: 9, FromStatusID: 3, ToStatusID: 8, AllowedRole: 'AccountManager' };
  const blocked = wf.validateTransitionExecution({
    productStatusId: 3, transition, userRole: 'AccountManager', canUseWorkflowServices: false,
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'SERVICE_GATE');
  assert.equal(blocked.message, 'غير مصرح لك بتنفيذ هذا الإجراء على المنتجات.');

  const allowed = wf.validateTransitionExecution({
    productStatusId: 3, transition, userRole: 'accountmanager', canUseWorkflowServices: true,
  });
  assert.equal(allowed.ok, true);
  assert.equal(allowed.kind, 'requestCostChange');
});

test('التحقق: شرط حالة الخدمة بنص بلازور (طلب بيع من غير «تم التسعير»)', () => {
  const transition = { TransitionID: 10, FromStatusID: 5, ToStatusID: 7, AllowedRole: 'SalesManager' };
  const result = wf.validateTransitionExecution({
    productStatusId: 5, transition, userRole: 'SalesManager', canUseWorkflowServices: true,
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'SERVICE_STATE');
  assert.equal(result.message, 'لا يمكن طلب تعديل في هذه الحالة');
});

test('التحقق: الانتقال المباشر لا يحتاج بوابة الخدمة', () => {
  const result = wf.validateTransitionExecution({
    productStatusId: 1,
    transition: SAMPLE_ROWS[0],
    userRole: 'factory',
    canUseWorkflowServices: false,
  });
  assert.equal(result.ok, true);
  assert.equal(result.kind, 'directStatusChange');
});

// ═══════════════ ٣) بوابة السياسات ═══════════════

test('بوابة EnsureProductWorkflow: أدوار بلازور وClaim التحرير فقط', () => {
  const authAs = (role, claims = new Set()) => ({ userId: 1, username: 't', role, claims });
  assert.equal(productPolicy.canUsePricingWorkflow(authAs('Admin')), true);
  assert.equal(productPolicy.canUsePricingWorkflow(authAs('AccountManager')), true);
  assert.equal(productPolicy.canUsePricingWorkflow(authAs('SalesManager')), true);
  assert.equal(productPolicy.canUsePricingWorkflow(authAs('Sales', new Set(['frm_ProductList:Edit']))), true);
  assert.equal(productPolicy.canUsePricingWorkflow(authAs('Sales')), false);
  assert.equal(productPolicy.canUsePricingWorkflow(authAs('factory')), false);
  assert.equal(productPolicy.canUsePricingWorkflow(authAs('Account')), false);
});

// ═══════════════ ٤) التنفيذ ضد القاعدة الوهمية ═══════════════

test('تنفيذ مباشر: يغيّر الحالة ويكتب تدقيق UPDATE بلقطتين قبل/بعد', async () => {
  resetDB();
  DB.product = baseProduct();
  DB.transitions = SAMPLE_ROWS;
  const result = await queries.executeProductPricingTransition(42, 1, {
    username: 'factoryUser', userRole: 'factory', canUseWorkflowServices: false,
  });
  assert.equal(result.ok, true);
  assert.equal(result.kind, 'directStatusChange');
  assert.equal(result.newStatusId, 2);
  assert.equal(result.notification, null);
  assert.equal(DB.product.PricingStatusID, 2);
  assert.equal(DB.audit.length, 1);
  assert.equal(DB.audit[0].ActionType, 'UPDATE');
  assert.equal(DB.audit[0].PrimaryKeyValue, '42');
  assert.match(DB.audit[0].OldData, /"PricingStatusID":1/);
  assert.match(DB.audit[0].NewData, /"PricingStatusID":2/);
});

test('تنفيذ بدور غير مسموح: رفض صريح ولا تغيير ولا تدقيق', async () => {
  resetDB();
  DB.product = baseProduct();
  DB.transitions = SAMPLE_ROWS;
  const result = await queries.executeProductPricingTransition(42, 1, {
    username: 'salesUser', userRole: 'Sales', canUseWorkflowServices: true,
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'ROLE');
  assert.equal(DB.product.PricingStatusID, 1);
  assert.equal(DB.audit.length, 0);
});

test('تنفيذ من حالة خاطئة (سباق): رفض صريح ولا تغيير', async () => {
  resetDB();
  DB.product = baseProduct({ PricingStatusID: 3 });
  DB.transitions = SAMPLE_ROWS;
  const result = await queries.executeProductPricingTransition(42, 1, {
    username: 'factoryUser', userRole: 'factory', canUseWorkflowServices: false,
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'TRANSITION_STATE');
  assert.equal(DB.product.PricingStatusID, 3);
  assert.equal(DB.audit.length, 0);
});

test('تنفيذ: منتج غير موجود وانتقال غير موجود بأكواد صريحة', async () => {
  resetDB();
  DB.transitions = SAMPLE_ROWS;
  const noProduct = await queries.executeProductPricingTransition(42, 1, {
    username: 'x', userRole: 'factory', canUseWorkflowServices: false,
  });
  assert.equal(noProduct.code, 'NOT_FOUND');

  DB.product = baseProduct();
  const noTransition = await queries.executeProductPricingTransition(42, 999, {
    username: 'x', userRole: 'factory', canUseWorkflowServices: false,
  });
  assert.equal(noTransition.code, 'TRANSITION_NOT_FOUND');
});

test('طلب تعديل تكلفة: حالة 8 + تدقيق بلازور + إشعار المصنع، وبلا بوابة يُرفض', async () => {
  resetDB();
  DB.product = baseProduct({ PricingStatusID: 3 });
  DB.transitions = [
    { TransitionID: 20, FromStatusID: 3, ToStatusID: 8, AllowedRole: 'SalesManager', RequiresApproval: false },
  ];
  const blocked = await queries.executeProductPricingTransition(42, 20, {
    username: 'sm', userRole: 'SalesManager', canUseWorkflowServices: false,
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'SERVICE_GATE');
  assert.equal(DB.product.PricingStatusID, 3);

  const result = await queries.executeProductPricingTransition(42, 20, {
    username: 'sm', userRole: 'SalesManager', canUseWorkflowServices: true,
  });
  assert.equal(result.ok, true);
  assert.equal(DB.product.PricingStatusID, 8);
  assert.equal(DB.audit.length, 1);
  assert.equal(DB.audit[0].ActionType, 'طلب تعديل التكلفة');
  assert.equal(result.notification.target, 'factory');
  assert.equal(result.notification.title, 'طلب تعديل تكلفة');
});

test('طلب تعديل سعر بيع: حالة 7 وإشعار مدير المبيعات وبلا صفوف طلبات مُختلقة', async () => {
  resetDB();
  DB.product = baseProduct({ PricingStatusID: 3, SuggestedSalePrice: 1500 });
  DB.transitions = [
    { TransitionID: 21, FromStatusID: 3, ToStatusID: 7, AllowedRole: 'SalesManager', RequiresApproval: true },
  ];
  const result = await queries.executeProductPricingTransition(42, 21, {
    username: 'sm', userRole: 'SalesManager', canUseWorkflowServices: true,
  });
  assert.equal(result.ok, true);
  assert.equal(DB.product.PricingStatusID, 7);
  assert.equal(DB.requests.length, 0); // الطلبات تُنشأ من تدفق قائمة الأسعار
  assert.equal(DB.audit[0].ActionType, 'طلب تعديل سعر البيع');
  assert.equal(result.notification.target, 'SalesManager');
});

test('اعتماد تعديل التكلفة: إعادة حساب البيع بالنسب وصفوف تاريخ بسبب بلازور', async () => {
  resetDB();
  DB.product = baseProduct({
    PricingStatusID: 8,
    PurchasePrice: 1000, SuggestedSalePrice: 1400,
    PurchasePriceElite: 2000, SuggestedSalePriceElite: 3000,
  });
  DB.margins = { MarginID: 5, CClassMargin: 40, PremiumMargin: 50, EliteMargin: 25 };
  DB.transitions = [
    { TransitionID: 22, FromStatusID: 8, ToStatusID: 3, AllowedRole: 'factory', RequiresApproval: false },
  ];
  const result = await queries.executeProductPricingTransition(42, 22, {
    username: 'factoryUser', userRole: 'factory', canUseWorkflowServices: true,
  });
  assert.equal(result.ok, true);
  assert.equal(DB.product.PricingStatusID, 3);
  assert.equal(DB.product.SuggestedSalePrice, 1500); // 1000 + 50%
  assert.equal(DB.product.SuggestedSalePriceElite, 2500); // 2000 + 25%
  assert.equal(DB.priceHistory.length, 2);
  const premiumRow = DB.priceHistory.find((r) => r.PriceType === 'Premium');
  assert.equal(premiumRow.OldPrice, 1400);
  assert.equal(premiumRow.NewPrice, 1500);
  assert.equal(premiumRow.ChangeReason, 'تعديل تكلفة بواسطة المصنع');
  assert.equal(DB.audit[0].ActionType, 'تعديل سعر التكلفة');
  assert.equal(result.notification.target, 'seller1');
});

test('اعتماد تعديل تكلفة بلا نسب مفعّلة: رفض بنص بلازور', async () => {
  resetDB();
  DB.product = baseProduct({ PricingStatusID: 8, PurchasePrice: 1000 });
  DB.margins = null;
  DB.transitions = [
    { TransitionID: 22, FromStatusID: 8, ToStatusID: 3, AllowedRole: 'factory', RequiresApproval: false },
  ];
  const result = await queries.executeProductPricingTransition(42, 22, {
    username: 'factoryUser', userRole: 'factory', canUseWorkflowServices: true,
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'NO_MARGINS');
  assert.equal(result.message, 'لا توجد نسب ربح مفعلة');
  assert.equal(DB.product.PricingStatusID, 8);
});

test('اعتماد تعديل سعر البيع: تطبيق الطلبات المعلّقة واعتمادها وتاريخها', async () => {
  resetDB();
  DB.product = baseProduct({ PricingStatusID: 7, SuggestedSalePrice: 1000 });
  DB.requests = [
    { RequestID: 55, ProductID: 42, PriceType: 'Premium', CurrentPrice: 1000, RequestedPrice: 1200, Status: 'Pending', RequestedBy: 'seller1' },
    { RequestID: 56, ProductID: 42, PriceType: 'Manufacturing_Period', CurrentPrice: 10, RequestedPrice: 12, Status: 'Pending', RequestedBy: 'seller1' },
  ];
  DB.transitions = [
    { TransitionID: 23, FromStatusID: 7, ToStatusID: 3, AllowedRole: 'SalesManager', RequiresApproval: false },
  ];
  const result = await queries.executeProductPricingTransition(42, 23, {
    username: 'sm', userRole: 'SalesManager', canUseWorkflowServices: true,
  });
  assert.equal(result.ok, true);
  assert.equal(DB.product.PricingStatusID, 3);
  assert.equal(DB.product.SuggestedSalePrice, 1200);
  const approved = DB.requests.find((r) => r.RequestID === 55);
  assert.equal(approved.Status, 'Approved');
  assert.equal(approved.ReviewedBy, 'sm');
  // أنواع غير البيع لا يمسّها مسار بلازور — تبقى معلّقة كما هي
  assert.equal(DB.requests.find((r) => r.RequestID === 56).Status, 'Pending');
  assert.equal(DB.priceHistory.length, 1);
  assert.equal(DB.priceHistory[0].ChangeReason, 'موافقة مدير المبيعات على تعديل السعر');
  assert.equal(DB.audit[0].ActionType, 'موافقة على تعديل سعر البيع');
  assert.equal(result.notification.target, 'seller1');
});

test('جلب الانتقالات: حالة المنتج الحالية وصفوف الجدول، ومنتج غائب يُعلَم', async () => {
  resetDB();
  DB.product = baseProduct({ PricingStatusID: 3 });
  DB.transitions = SAMPLE_ROWS;
  const data = await queries.getProductPricingTransitions(42);
  assert.equal(data.productFound, true);
  assert.equal(data.pricingStatusId, 3);
  assert.equal(data.rows.length, 3);

  resetDB();
  const missing = await queries.getProductPricingTransitions(42);
  assert.equal(missing.productFound, false);
});
