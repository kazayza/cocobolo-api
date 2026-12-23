// اختبارات الورقة المدمجة «المنتج بالكامل» — بلا قاعدة بيانات حية:
// ١) مثال محسوب يدويًا: ورقة المنتج + مكوّنان بكميتيهما، والنسب
//    (15% / 5% / 2%) مرة واحدة على المدمج لا لكل ورقة على حدة
// ٢) ترميز أوراق المكونات CostPart وقراءة أحدث دفعة فقط
// ٣) عمى الأدوار: السياسة للأدوار الأربعة فقط، ولا حقل سعر بيع في
//    جسم الاستجابة لأي دور (المصنع خصوصًا)، والمبيعات بلا تكلفة
// ٤) المسار قراءة فقط: GET merged موجود ولا PUT/POST له
// التشغيل: node --test modules/products/products-merged-cost.test.js

const { test } = require('node:test');
const assert = require('node:assert/strict');

process.env.AUTH_JWT_SECRET = process.env.AUTH_JWT_SECRET || 'test-secret-for-merged-cost-tests-0123456789';

// ── تعطيل قاعدة البيانات وفايربيز قبل تحميل المسارات ────────────
const dbPath = require.resolve('../../core/database');
require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  exports: {
    sql: {},
    connectDB: async () => {
      throw new Error('قاعدة البيانات معطلة في الاختبارات');
    },
  },
};
const firebasePath = require.resolve('../../core/firebase');
require.cache[firebasePath] = {
  id: firebasePath,
  filename: firebasePath,
  loaded: true,
  exports: { sendPushNotification: async () => {}, isFirebaseReady: () => false },
};

const factoryCost = require('./factory-cost.sheet');
const { products: productPolicy } = require('../../shared/authorization.policy');
const productsRouter = require('./products.routes');

// ═══════════════ ١) المثال المحسوب يدويًا ═══════════════
//
// باقة Premium:
//   ورقة المنتج: قماش 100 (كمية 2) + نجارة 50؛ تغليف 10، نقل داخلي
//     5، نقل وتسليم 20.
//   مكوّن (أ) ×3: قماش 10 + دهان 20؛ تغليف 2، نقل داخلي 1، تسليم 4.
//   مكوّن (ب) ×2: نجارة 5 + إسفنج 7.50؛ تغليف 0، نقل داخلي 0.50،
//     تسليم 0.
// المدمج: قماش 100+30=130، نجارة 50+10=60، دهان 60، إسفنج 15
//   مباشر 265، تغليف 10+6=16، نقل داخلي 5+3+1=9، الأساس 290
//   غير مباشرة 290×15% = 43.50
//   أرباح (290+43.50)×5% = 16.675 ← 16.68
//   انحراف 290×2% = 5.80، نقل وتسليم 20+12 = 32
//   الإجمالي 290+43.50+16.68+5.80+32 = 387.98
// لو حُسبت النسب لكل ورقة ثم جُمعت (المرفوض): منتج 222.54 +
//   (أ) 44.51×3=133.53 + (ب) 15.96×2=31.92 ← 387.99 ≠ المدمج.

function workedExample() {
  const ownSheets = factoryCost.emptySheets();
  ownSheets.Premium = {
    tier: 'Premium',
    packaging: 10,
    internalTransport: 5,
    delivery: 20,
    loadedWithData: true,
    lines: [
      { name: 'قماش', statement: 'قطن', notes: '', quantity: 2, amount: 100 },
      { name: 'نجارة', statement: '', notes: '', quantity: 0, amount: 50 },
    ],
  };
  ownSheets.CClass = {
    tier: 'CClass',
    packaging: 0,
    internalTransport: 0,
    delivery: 0,
    loadedWithData: true,
    lines: [
      { name: 'قماش', statement: '', notes: '', quantity: 0, amount: 40 },
    ],
  };

  const partSheets = {
    11: factoryCost.emptySheets(),
    12: factoryCost.emptySheets(),
  };
  partSheets[11].Premium = {
    tier: 'Premium',
    packaging: 2,
    internalTransport: 1,
    delivery: 4,
    loadedWithData: true,
    lines: [
      // الاسم بمسافات زائدة — يجب أن يندمج مع «قماش» المنتج
      { name: ' قماش ', statement: 'بيان المكوّن', notes: '', quantity: 1, amount: 10 },
      { name: 'دهان', statement: '', notes: '', quantity: 0, amount: 20 },
    ],
  };
  partSheets[12].Premium = {
    tier: 'Premium',
    packaging: 0,
    internalTransport: 0.5,
    delivery: 0,
    loadedWithData: true,
    lines: [
      { name: 'نجارة', statement: '', notes: '', quantity: 0, amount: 5 },
      { name: 'إسفنج', statement: '', notes: '', quantity: 0, amount: 7.5 },
    ],
  };

  const components = [
    { ComponentID: 11, ComponentName: 'هيكل', Quantity: 3 },
    { ComponentID: 12, ComponentName: 'وسائد', Quantity: 2 },
  ];
  return { ownSheets, partSheets, components };
}

test('الدمج: مثال محسوب يدويًا — المكونات بكمياتها والنسب مرة واحدة', () => {
  const { ownSheets, partSheets, components } = workedExample();
  const merged = factoryCost.mergeSheets(ownSheets, components, partSheets);
  const premium = merged.Premium;

  // البنود مدمجة بالاسم بترتيب أول ظهور، والمبالغ مضروبة في الكمية
  assert.deepEqual(
    premium.lines.map((l) => [l.name, l.amount]),
    [
      ['قماش', 130],
      ['نجارة', 60],
      ['دهان', 60],
      ['إسفنج', 15],
    ]
  );
  // بيان البند المدمج من أول ظهور (المنتج) لا من المكوّن
  assert.equal(premium.lines[0].statement, 'قطن');
  // كمية البند تُجمع دون ضرب في كمية المكوّن (JobSpec في بلازور)
  assert.equal(premium.lines[0].quantity, 3); // 2 + 1
  assert.equal(premium.packaging, 16);
  assert.equal(premium.internalTransport, 9);
  assert.equal(premium.delivery, 32);

  const totals = factoryCost.computeTotals(premium);
  assert.deepEqual(totals, {
    direct: 265,
    base: 290, // 265 + 16 + 9 (التسليم خارج الأساس)
    indirect: 43.5, // 290 × 15%
    profit: 16.68, // (290 + 43.50) × 5% = 16.675 ← 16.68
    deviation: 5.8, // 290 × 2%
    total: 387.98,
  });

  // النسب مرة واحدة: جمع إجماليات الأوراق منفصلة يعطي رقمًا آخر
  const separate = factoryCost.round2(
    factoryCost.computeTotals(ownSheets.Premium).total +
      factoryCost.computeTotals(partSheets[11].Premium).total * 3 +
      factoryCost.computeTotals(partSheets[12].Premium).total * 2
  );
  assert.equal(separate, 387.99);
  assert.notEqual(separate, totals.total);
});

test('الدمج: الباقات مستقلة، والفارغة بلا بيانات، وكمية صفر تعني واحدًا', () => {
  const { ownSheets, partSheets, components } = workedExample();
  const data = factoryCost.mergedCostToResponse({
    product: { ProductID: 5075, ProductName: 'كنبة' },
    components,
    ownSheets,
    partSheets,
  });
  // ستاندرد: ورقة المنتج وحدها (لا أوراق مكونات لها)
  assert.equal(data.tiers.CClass.totals.direct, 40);
  assert.equal(data.tiers.CClass.hasData, true);
  // إيليت: لا شيء محفوظ
  assert.equal(data.tiers.Elite.hasData, false);
  assert.equal(data.tiers.Elite.totals.total, 0);
  assert.equal(data.hasData, true);
  assert.equal(data.readOnly, true);
  assert.deepEqual(data.components, [
    { componentId: 11, name: 'هيكل', quantity: 3 },
    { componentId: 12, name: 'وسائد', quantity: 2 },
  ]);

  // كمية مكوّن صفر أو غائبة تُحسب واحدًا كما في بلازور (PartQty)
  assert.equal(factoryCost.componentQuantity({ Quantity: 0 }), 1);
  assert.equal(factoryCost.componentQuantity({}), 1);
  assert.equal(factoryCost.componentQuantity({ Quantity: 4 }), 4);
});

test('الدمج: منتج بلا مكونات — الورقة المدمجة هي ورقة المنتج نفسها', () => {
  const { ownSheets } = workedExample();
  const merged = factoryCost.mergeSheets(ownSheets, [], {});
  assert.equal(
    factoryCost.computeTotals(merged.Premium).total,
    factoryCost.computeTotals(ownSheets.Premium).total
  );
  assert.equal(merged.Premium.lines.length, 2);
});

// ═══════════════ ٢) ترميز أوراق المكونات ═══════════════

test('CostPart: القراءة تأخذ أحدث دفعة وتفكك المكوّن والكمية', () => {
  const sep = factoryCost.SEP;
  const row = (batch, reason, amount) => ({
    PriceType: 'CostPart',
    OldPrice: batch,
    NewPrice: amount,
    ChangeReason: reason,
  });
  const rows = [
    row(1, ['11', 'Premium', 'item', '1', 'قماش', '', '', '9'].join(sep), 999),
    row(2, ['11', 'Premium', 'pack', '0', '', '', '', ''].join(sep), 2),
    row(2, ['11', 'Premium', 'item', '1', 'قماش', 'قطن', 'ملحوظة', '1.5'].join(sep), 10),
    row(2, ['12', 'Elite', 'deliver', '0', '', '', '', ''].join(sep), 30),
    // صفوف تالفة تُتجاهل: مكوّن غير صالح وباقة مجهولة ونوع آخر
    row(2, ['0', 'Premium', 'item', '1', 'س', '', '', ''].join(sep), 5),
    row(2, ['11', 'Gold', 'item', '1', 'س', '', '', ''].join(sep), 5),
    {
      PriceType: 'CostSheet',
      OldPrice: 2,
      NewPrice: 7,
      ChangeReason: ['Premium', 'pack', '0', '', '', '', ''].join(sep),
    },
  ];
  const { parts, batch } = factoryCost.parsePartSheets(rows);
  assert.equal(batch, 2);
  assert.equal(parts[11].Premium.packaging, 2);
  assert.equal(parts[11].Premium.lines.length, 1);
  assert.equal(parts[11].Premium.lines[0].amount, 10); // لا 999 من الدفعة القديمة
  assert.equal(parts[11].Premium.lines[0].quantity, 1.5);
  assert.equal(parts[11].Premium.lines[0].statement, 'قطن');
  assert.equal(parts[12].Elite.delivery, 30);
  assert.equal(parts[0], undefined);
});

test('CostSheet: كمية البند تُقرأ وتُكتب كما في بلازور ولا تضيع عند الحفظ', () => {
  const sheets = factoryCost.emptySheets();
  sheets.Premium.lines = [
    { name: 'قماش', statement: '', notes: '', quantity: 2.5, amount: 100 },
  ];
  const rows = factoryCost.buildRows(42, 'tester', null, sheets, 4);
  const parsed = factoryCost.parseSheets(
    rows.map((r) => ({
      PriceType: r.priceType,
      OldPrice: r.oldPrice,
      NewPrice: r.newPrice,
      ChangeReason: r.changeReason,
    }))
  );
  assert.equal(parsed.sheets.Premium.lines[0].quantity, 2.5);
  assert.equal(parsed.sheets.Premium.lines[0].amount, 100);
});

// ═══════════════ ٣) عمى الأدوار ═══════════════

test('السياسة: الورقة المدمجة لأدوار التكلفة الأربعة فقط — المبيعات خارجها', () => {
  for (const role of ['Admin', 'AccountManager', 'Account', 'Accountant', 'factory']) {
    assert.equal(productPolicy.canSeeCostSheet({ role }), true, role);
  }
  for (const role of [
    'Sales',
    'SalesManager',
    'GeneralManager',
    'FactoryManager',
    'ProductionManager',
    'ProductionOfficer',
    'DesignEngineer',
    'ExecutionEngineer',
    'User',
    'B2B',
  ]) {
    assert.equal(productPolicy.canSeeCostSheet({ role }), false, role);
  }
  assert.equal(productPolicy.canSeeCostSheet({}), false);
  assert.equal(productPolicy.canSeeCostSheet(null), false);
});

function collectKeys(value, keys = []) {
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, keys);
  } else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      keys.push(key);
      collectKeys(item, keys);
    }
  }
  return keys;
}

test('الاستجابة: لا حقل سعر بيع أو هامش لأي دور — قائمة حقول مغلقة', () => {
  const { ownSheets, partSheets, components } = workedExample();
  // صف منتج كامل بأسعار البيع والتكلفة الخام — يجب ألا يتسرب منها شيء
  const data = factoryCost.mergedCostToResponse({
    product: {
      ProductID: 5075,
      ProductName: 'كنبة',
      PurchasePrice: 387.98,
      PurchasePriceCClass: 100,
      PurchasePriceElite: 500,
      SuggestedSalePrice: 700,
      SuggestedSalePriceCClass: 600,
      SuggestedSalePriceElite: 900,
      Customer: 33,
    },
    components,
    ownSheets,
    partSheets,
  });
  const keys = collectKeys(data);
  for (const key of keys) {
    assert.doesNotMatch(
      key,
      /sale|margin|purchase|suggested|customer/i,
      `حقل مسرّب: ${key}`
    );
  }
  assert.deepEqual(Object.keys(data).sort(), [
    'components',
    'hasData',
    'productId',
    'productName',
    'readOnly',
    'tiers',
  ]);
  // لا ورقة «المنتج نفسه» ولا إجماليات منفصلة للمكونات في الجسم
  assert.deepEqual(Object.keys(data.tiers).sort(), [
    'CClass',
    'Elite',
    'Premium',
  ]);
  for (const component of data.components) {
    assert.deepEqual(Object.keys(component).sort(), [
      'componentId',
      'name',
      'quantity',
    ]);
  }
});

// ═══════════════ ٤) المسار قراءة فقط ═══════════════

test('المسار: GET merged موجود ولا كتابة له', () => {
  const routes = [];
  for (const layer of productsRouter.stack || []) {
    if (!layer.route) continue;
    for (const method of Object.keys(layer.route.methods)) {
      routes.push(`${method.toUpperCase()} ${layer.route.path}`);
    }
  }
  assert.ok(routes.includes('GET /:id/cost-sheet/merged'), routes.join(', '));
  assert.ok(!routes.includes('PUT /:id/cost-sheet/merged'));
  assert.ok(!routes.includes('POST /:id/cost-sheet/merged'));
  assert.ok(!routes.includes('DELETE /:id/cost-sheet/merged'));
  // مسارا الورقة الأصلية باقيان كما هما
  assert.ok(routes.includes('GET /:id/cost-sheet'));
  assert.ok(routes.includes('PUT /:id/cost-sheet'));
});

test('بوابة المسار نفسها: المبيعات تُرفض 403 والمصنع يمر', () => {
  const layer = (productsRouter.stack || []).find(
    (l) => l.route && l.route.path === '/:id/cost-sheet/merged'
  );
  assert.ok(layer, 'مسار الورقة المدمجة غير موجود');
  // أول معالج في سلسلة المسار هو requirePolicy قبل المتحكم
  const gate = layer.route.stack[0].handle;

  function runGate(role) {
    const result = { status: null, body: null, nextCalled: false };
    const res = {
      status(code) {
        result.status = code;
        return this;
      },
      json(body) {
        result.body = body;
        return this;
      },
    };
    gate({ auth: { role } }, res, () => {
      result.nextCalled = true;
    });
    return result;
  }

  for (const role of ['Sales', 'SalesManager', 'GeneralManager']) {
    const denied = runGate(role);
    assert.equal(denied.nextCalled, false, role);
    assert.equal(denied.status, 403, role);
    assert.equal(denied.body.success, false, role);
  }
  for (const role of ['Admin', 'AccountManager', 'Account', 'factory']) {
    const allowed = runGate(role);
    assert.equal(allowed.nextCalled, true, role);
  }
});
