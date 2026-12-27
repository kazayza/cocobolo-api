// اختبارات نموذج إنشاء/تعديل الفاتورة (قائمة بيومى) — قواعد نقية
// وبوابات تُرفض قبل أي كتابة في قاعدة البيانات. قاعدة وهمية ترفض
// أي اتصال، فنجاح الرفض يثبت أن التحقق سابق للكتابة.
// التشغيل: node --test modules/transactions/invoice-form.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const typeFn = () => 'type';
const fakeSql = {
  Int: typeFn, Date: typeFn, DateTime: typeFn, Bit: typeFn,
  NVarChar: typeFn, VarChar: typeFn, Decimal: typeFn, BigInt: typeFn,
  MAX: 'MAX',
  ISOLATION_LEVEL: { SERIALIZABLE: 'SERIALIZABLE' },
  Transaction: class { async begin() {} async commit() {} async rollback() {} request() { throw new Error('no db in pure tests'); } },
};
const dbPath = require.resolve(path.join(__dirname, '../../core/database'));
require.cache[dbPath] = {
  id: dbPath, filename: dbPath, loaded: true,
  exports: {
    sql: fakeSql,
    connectDB: async () => { throw new Error('no db in pure tests'); },
  },
};
const notifPath = require.resolve(path.join(__dirname, '../notifications/notifications.queries'));
require.cache[notifPath] = {
  id: notifPath, filename: notifPath, loaded: true,
  exports: { createNotification: async () => {}, createNotificationSmart: async () => {} },
};

const queries = require('./transactions.queries');
const fullEdit = require('./invoice-full-edit.queries');
const policy = require('../../shared/authorization.policy');

const auth = (role, claims = []) => ({ role, claims: new Set(claims), userId: 1, username: 'tester' });

test('بوابة الدفعة اللاحقة: بيع frm_SalesInvoiveNew:Edit أو أدمن فقط', () => {
  assert.equal(policy.invoices.canAddPayment(auth('Sales', ['frm_SalesInvoiveNew:Edit']), false), true);
  assert.equal(policy.invoices.canAddPayment(auth('Admin'), false), true);
  assert.equal(policy.invoices.canAddPayment(auth('AccountManager'), false), false);
  assert.equal(policy.invoices.canAddPayment(auth('Sales'), false), false);
  assert.equal(policy.invoices.canAddPayment(auth('Account'), false), false);
  // شراء: بوابة المدفوعات القائمة
  assert.equal(policy.invoices.canAddPayment(auth('Account'), true), true);
  assert.equal(policy.invoices.canAddPayment(auth('Sales'), true), false);
});

test('إنشاء بيع بصلاحية Add فقط، والتعديل الكامل أدمن/مدير حسابات', () => {
  assert.equal(policy.invoices.canCreateSales(auth('Sales', ['frm_SalesInvoiveNew:Add'])), true);
  assert.equal(policy.invoices.canCreateSales(auth('Sales', ['frm_SalesInvoiveNew:Edit'])), false);
  assert.equal(policy.invoices.canFullEdit(auth('AccountManager')), true);
  assert.equal(policy.invoices.canFullEdit(auth('Sales', ['frm_SalesInvoiveNew:Edit'])), false);
  assert.equal(policy.invoices.canViewProfit(auth('Account')), false);
  assert.equal(policy.invoices.canViewHistory(auth('AccountManager')), true);
  assert.equal(policy.invoices.canRestore(auth('Sales')), false);
});

test('الخصم: نسبة 0..100 وقيمة لا تتجاوز الأصناف وبلا تقريب 100', () => {
  assert.throws(
    () => queries.validateDiscountInput({ totalAmount: 1000, discountPercentage: 101, discountEntryMode: 'percent' }),
    /بين صفر و100/,
  );
  assert.throws(
    () => queries.validateDiscountInput({ totalAmount: 1000, discountAmount: 1001, discountEntryMode: 'amount' }),
    /لا يمكن أن تتجاوز إجمالي الأصناف/,
  );
  assert.throws(
    () => queries.validateDiscountInput({ totalAmount: 1000, discountAmount: -5, discountEntryMode: 'amount' }),
    /سالبة/,
  );
  // 250 تبقى 250 لا 300
  const byAmount = queries.calculateInvoiceDiscount({
    totalAmount: 1000, discountAmount: 250, discountPercentage: null, discountEntryMode: 'amount',
  });
  assert.deepEqual(byAmount, { discountAmount: 250, discountPercentage: null });
  const byPercent = queries.calculateInvoiceDiscount({
    totalAmount: 1000, discountAmount: null, discountPercentage: 12.5, discountEntryMode: 'percent',
  });
  assert.deepEqual(byPercent, { discountAmount: 125, discountPercentage: 12.5 });
  // تعديل كامل: نفس التحقق
  assert.match(fullEdit.validateDiscountInput({ discountPercentage: 150, discountEntryMode: 'percent' }, 1000), /100/);
  assert.equal(fullEdit.validateDiscountInput({ discountAmount: 250, discountEntryMode: 'amount' }, 1000), null);
});

test('إجماليات التعديل الكامل: أصناف − خصم + رسوم (الخصم لا يمس الرسوم)', () => {
  const totals = fullEdit.calculateTotals(
    { discountAmount: 250, discountEntryMode: 'amount' },
    [{ quantity: 2, unitPrice: 500 }],
    100,
    [{ chargeAmount: 50 }],
  );
  assert.equal(totals.totalAmount, 1000);
  assert.equal(totals.discountAmount, 250);
  assert.equal(totals.discountPercentage, null);
  assert.equal(totals.netTotalAmount, 750);
  assert.equal(totals.totalChargesAmount, 150);
  assert.equal(totals.grandTotal, 900);
});

test('الرسوم الجديدة: وصف ومبلغ موجب ونوع شحن/تركيب/أخرى فقط', () => {
  assert.throws(() => queries.validateNewCharges([{ description: '', amount: 10 }]), /وصف الرسم/);
  assert.throws(() => queries.validateNewCharges([{ description: 'شحن', amount: 0 }]), /أكبر من صفر/);
  assert.throws(
    () => queries.validateNewCharges([{ description: 'x', amount: 10, chargeType: 'Tax' }]),
    /شحنًا أو تركيبًا أو أخرى/,
  );
  assert.equal(queries.validateNewCharges([
    { description: 'شحن', amount: 10, chargeType: 'Shipping' },
  ]).length, 1);
});

test('حالة السداد الخادمية وملاحظة البند بلا بادئة فئة', () => {
  assert.equal(queries.computeInvoiceStatus(1000, 0), 'Open');
  assert.equal(queries.computeInvoiceStatus(1000, 400), 'PartiallyPaid');
  assert.equal(queries.computeInvoiceStatus(1000, 1000), 'Paid');
  assert.equal(queries.isFullyPaid(1000, 1000), true);
  assert.equal(queries.isFullyPaid(0, 0), false);
  assert.equal(queries.stripTierNote('[Premium] ملاحظة البند'), 'ملاحظة البند');
  assert.equal(fullEdit.stripTierNote('[Elite] - ملاحظة'), 'ملاحظة');
});

const baseCreate = {
  partyId: 10, warehouseId: 1, transactionType: 'Sale', createdBy: 'seller',
  details: [{ productId: 1, quantity: 1, unitPrice: 1000 }],
};

test('إنشاء: تكرار المنتج يُرفض قبل الكتابة', async () => {
  await assert.rejects(
    queries.createTransaction({
      ...baseCreate,
      details: [
        { productId: 1, quantity: 1, unitPrice: 100 },
        { productId: 1, quantity: 2, unitPrice: 100 },
      ],
    }),
    /تكرار نفس المنتج/,
  );
});

test('إنشاء: خصم متجاوز ودفعة فورية بلا خزينة أو متجاوزة تُرفض قبل الكتابة', async () => {
  await assert.rejects(
    queries.createTransaction({ ...baseCreate, discountPercentage: 101, discountEntryMode: 'percent' }),
    /بين صفر و100/,
  );
  await assert.rejects(
    queries.createTransaction({ ...baseCreate, paidAmount: 100 }),
    /اختيار الخزينة/,
  );
  await assert.rejects(
    queries.createTransaction({ ...baseCreate, paidAmount: 100, cashBoxId: 1, paymentMethod: 'InstaPay' }),
    /نقديًا أو تحويلًا أو فيزا/,
  );
  await assert.rejects(
    queries.createTransaction({ ...baseCreate, paidAmount: 1001, cashBoxId: 1, paymentMethod: 'Cash' }),
    /أكبر من إجمالي الفاتورة/,
  );
  await assert.rejects(
    queries.createTransaction({ ...baseCreate, charges: [{ description: 'ضريبة', amount: 10, chargeType: 'Tax' }] }),
    /شحنًا أو تركيبًا أو أخرى/,
  );
});

test('دفعة لاحقة: مبلغ وخزينة وطريقة قابلة للاختيار (لا Advance يدويًا)', async () => {
  await assert.rejects(
    queries.addPayment({ transactionId: 1, amount: 0, cashBoxId: 1 }),
    /أكبر من صفر/,
  );
  await assert.rejects(
    queries.addPayment({ transactionId: 1, amount: 10 }),
    /اختيار الخزينة/,
  );
  await assert.rejects(
    queries.addPayment({ transactionId: 1, amount: 10, cashBoxId: 1, paymentMethod: 'Advance' }),
    /طريقة الدفع غير صالحة/,
  );
});

test('مسارات سريعة مغلقة: سبب إلزامي وسعر غير سالب قبل الكتابة', async () => {
  await assert.rejects(
    queries.applyInvoiceEdit({ transactionId: 1, discountAmount: 10, editedBy: 'admin' }),
    /سبب التعديل إلزامي/,
  );
  const negative = await queries.updateDetailPrice(1, 2, -5, 'admin', 'سبب');
  assert.equal(negative.success, false);
  assert.match(negative.message, /سالباً/);
  const noReason = await queries.updateDetailPrice(1, 2, 100, 'admin', '');
  assert.equal(noReason.success, false);
  assert.match(noReason.message, /إلزامي/);
});

test('طلب تعديل: سبب وحق عرض قبل الكتابة', async () => {
  await assert.rejects(
    queries.requestEdit(1, 'seller', '', auth('Sales', ['frm_PartiesInvoices:View'])),
    /سبب طلب التعديل مطلوب/,
  );
  await assert.rejects(
    queries.requestEdit(1, 'seller', 'سبب', auth('Sales')),
    /صلاحية عرض/,
  );
});
