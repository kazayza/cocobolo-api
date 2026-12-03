// اختبارات سير التسعير — بلا قاعدة بيانات حية:
// ١) نصوص الحالات الثماني وتلميحاتها (بلازور GetStatusText/ActionHint)
// ٢) تسميات أنواع الأسعار في سجل التغييرات (FormatPriceType + أنواع
//    الـ API واعتماد البدائل) والأنواع المخفية من السجل
// ٣) ملخص التدقيق السريع (GetAuditSummary) ونص الإجراء
// التشغيل: node --test modules/products/products-workflow.test.js

const { test } = require('node:test');
const assert = require('node:assert/strict');

const wf = require('./pricing-workflow');

// ═══════════════ ١) الحالات ═══════════════

test('نصوص الحالات الثماني كما في بلازور حرفيًا', () => {
  assert.equal(wf.statusLabel(1), 'مسودة');
  assert.equal(wf.statusLabel(2), 'بانتظار التسعير');
  assert.equal(wf.statusLabel(3), 'تم التسعير');
  assert.equal(wf.statusLabel(4), 'طلب تعديل السعر');
  assert.equal(wf.statusLabel(5), 'السعر معتمد');
  assert.equal(wf.statusLabel(6), 'لا يمكن التسعير');
  assert.equal(wf.statusLabel(7), 'طلب تعديل سعر البيع');
  assert.equal(wf.statusLabel(8), 'طلب تعديل التكلفة');
  assert.equal(wf.statusName(7), 'SalePriceChangeRequested');
  assert.match(wf.statusHint(6), /المصنع امتنع/);
});

// ═══════════════ ٢) سجل تغييرات التسعير ═══════════════

test('الأنواع المخفية من السجل هي أوراق التكلفة وبنودها فقط', () => {
  assert.deepEqual(wf.HIDDEN_HISTORY_TYPES, ['CostSheet', 'CostPart']);
});

test('تسميات أنواع الأسعار: بلازور والـ API والبدائل', () => {
  assert.equal(wf.priceTypeLabel('CClass_Cost'), 'تكلفة ستاندرد');
  assert.equal(wf.priceTypeLabel('Premium_Sale'), 'بيع بريميوم');
  assert.equal(wf.priceTypeLabel('Elite_Cost'), 'تكلفة إيليت');
  assert.equal(wf.priceTypeLabel('RequestChange'), 'طلب تعديل');
  assert.equal(wf.priceTypeLabel('Alt_Premium_Sale'), 'بيع بديل بريميوم');
  assert.equal(wf.priceTypeLabel('Alternative_Premium_Cost'), 'تكلفة بديل بريميوم');
  assert.equal(wf.priceTypeLabel('Alternative_Manufacturing_Period'), 'مدة تصنيع بديل');
  assert.equal(wf.priceTypeLabel('PurchasePrice'), 'تكلفة بريميوم');
  assert.equal(wf.priceTypeLabel('SalePriceElite'), 'بيع إيليت');
  assert.equal(wf.priceTypeLabel('Status: مسودة -> تم التسعير'), 'تغيير حالة التسعير');
  assert.equal(wf.priceTypeLabel('SomethingElse'), 'SomethingElse');
  assert.equal(wf.priceTypeLabel(null), 'غير محدد');
});

// ═══════════════ ٣) تصنيف الانتقالات ═══════════════

test('تصنيف الانتقالات يطابق مسارات ChangeStatus الخاصة', () => {
  assert.equal(wf.classifyTransition(3, 7), 'requestSalePriceChange');
  assert.equal(wf.classifyTransition(1, 7), 'requestSalePriceChange');
  assert.equal(wf.classifyTransition(3, 8), 'requestCostChange');
  assert.equal(wf.classifyTransition(7, 3), 'salePriceDecision');
  assert.equal(wf.classifyTransition(8, 3), 'approveCostChange');
  assert.equal(wf.classifyTransition(1, 2), 'directStatusChange');
  assert.equal(wf.classifyTransition(2, 6), 'directStatusChange');
  assert.equal(wf.classifyTransition(4, 5), 'directStatusChange');
});

test('أسماء إجراءات التدقيق للانتقالات بنصوص بلازور', () => {
  assert.equal(wf.auditActionForTransition('requestSalePriceChange'), 'طلب تعديل سعر البيع');
  assert.equal(wf.auditActionForTransition('requestCostChange'), 'طلب تعديل التكلفة');
  assert.equal(wf.auditActionForTransition('salePriceDecision', { approved: true }), 'موافقة على تعديل سعر البيع');
  assert.equal(wf.auditActionForTransition('salePriceDecision', { approved: false }), 'رفض تعديل سعر البيع');
  assert.equal(wf.auditActionForTransition('approveCostChange', { isFirstCostEntry: true }), 'إدخال سعر التكلفة لأول مرة');
  assert.equal(wf.auditActionForTransition('approveCostChange', { isFirstCostEntry: false }), 'تعديل سعر التكلفة');
  assert.equal(wf.auditActionForTransition('directStatusChange'), 'UPDATE');
});

// ═══════════════ ٤) التدقيق ═══════════════

test('نص إجراء التدقيق: الإنجليزي يُترجم والعربي يمر كما هو', () => {
  assert.equal(wf.auditActionLabel('INSERT'), 'إنشاء المنتج');
  assert.equal(wf.auditActionLabel('update'), 'تعديل المنتج');
  assert.equal(wf.auditActionLabel('DELETE'), 'حذف المنتج');
  assert.equal(wf.auditActionLabel('طلب تعديل سعر البيع'), 'طلب تعديل سعر البيع');
  assert.equal(wf.auditActionLabel(null), 'إجراء');
});

test('ملخص التدقيق: الحقول المتغيرة بأسمائها العربية وأول ٣ فقط', () => {
  const oldData = JSON.stringify({ ProductName: 'أ', PurchasePrice: 100, Period: 10, SuggestedSalePrice: 200 });
  const newData = JSON.stringify({ ProductName: 'ب', PurchasePrice: 150, Period: 10, SuggestedSalePrice: 260 });
  const summary = wf.auditSummary(oldData, newData);
  assert.match(summary, /^تغيير في: /);
  assert.match(summary, /اسم المنتج/);
  assert.match(summary, /تكلفة بريميوم/);
  assert.match(summary, /بيع بريميوم/);
});

test('ملخص التدقيق: أكثر من ٣ تغييرات تُختصر بعدّاد', () => {
  const oldData = JSON.stringify({ ProductName: 'أ', PurchasePrice: 1, PurchasePriceElite: 1, SuggestedSalePrice: 1, Period: 1 });
  const newData = JSON.stringify({ ProductName: 'ب', PurchasePrice: 2, PurchasePriceElite: 2, SuggestedSalePrice: 2, Period: 2 });
  assert.match(wf.auditSummary(oldData, newData), /\+2 أخرى/);
});

test('ملخص التدقيق: إنشاء بلا قديم، وبيانات فاسدة تعني فراغًا', () => {
  assert.match(wf.auditSummary(null, JSON.stringify({ ProductName: 'ب' })), /^إدخال: اسم المنتج/);
  assert.equal(wf.auditSummary('not json', 'also not'), '');
  assert.equal(wf.auditSummary(null, null), '');
  assert.equal(
    wf.auditSummary(JSON.stringify({ ProductName: 'أ' }), JSON.stringify({ ProductName: 'أ' })),
    ''
  );
});
