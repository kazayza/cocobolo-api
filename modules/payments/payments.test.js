// اختبارات نقية لبوابات المدفوعات ونطاقها — بلا قاعدة بيانات
const assert = require('assert');
// تجنب اتصال قاعدة البيانات عند تحميل الاستعلامات
process.env.DB_SERVER = process.env.DB_SERVER || 'localhost';
const policies = require('../../shared/authorization.policy');

function auth(role, claims = []) {
  return { role, username: 'tester', claims: new Set(claims) };
}

// العرض: frm_Payments:View أو Admin فقط — لا دور وحده
assert.strictEqual(policies.payments.canView(auth('AccountManager')), false);
assert.strictEqual(policies.payments.canView(auth('Account')), false);
assert.strictEqual(policies.payments.canView(auth('Sales')), false);
assert.strictEqual(policies.payments.canView(auth('Admin')), true);
assert.strictEqual(policies.payments.canView(auth('User', ['frm_Payments:View'])), true);

// الإضافة بيع/شراء وبوابة AccountManager/Account الحرفية
assert.strictEqual(policies.payments.canCreate(auth('AccountManager'), false), true);
assert.strictEqual(policies.payments.canCreate(auth('AccountsManager'), false), false);
assert.strictEqual(policies.payments.canCreate(auth('Account'), true), true);
assert.strictEqual(policies.payments.canCreate(auth('Accountant'), true), false);
assert.strictEqual(policies.payments.canCreate(auth('Sales'), false), true);
assert.strictEqual(policies.payments.canCreate(auth('Sales'), true), false);
assert.strictEqual(policies.payments.canCreate(auth('User', ['frm_Payments:Add']), true), true);

// التعديل والحذف
assert.strictEqual(policies.payments.canEdit(auth('Sales'), false), true);
assert.strictEqual(policies.payments.canEdit(auth('Sales'), true), false);
assert.strictEqual(policies.payments.canDelete(auth('AccountManager')), false);
assert.strictEqual(policies.payments.canDelete(auth('User', ['frm_Payments:Delete'])), true);

// تبويب الشراء ومنتقي الخزينة
assert.strictEqual(policies.payments.canViewPurchaseTab(auth('AccountManager')), true);
assert.strictEqual(policies.payments.canViewPurchaseTab(auth('Sales')), false);
assert.strictEqual(policies.payments.canPickCashbox(auth('Sales'), false), true);
assert.strictEqual(policies.payments.canPickCashbox(auth('Sales'), true), false);
assert.strictEqual(
  policies.payments.canPickCashbox(auth('User', ['frm_SalesInvoiveNew:Edit']), false),
  true,
);
assert.strictEqual(policies.payments.canPickCashbox(auth('User'), false), false);

// النطاق الموحد: Advance خارج القائمة العامة وداخل سجل الفاتورة
const q = require('./payments.queries');
const general = q.buildScope({ type: 'Sale', search: 'أحمد' }, auth('Admin'));
assert.ok(general.where.includes("p.PaymentMethod <> 'Advance'"));
const record = q.buildScope({ type: 'Sale', transactionId: 42 }, auth('Admin'));
assert.ok(!record.where.includes("p.PaymentMethod <> 'Advance'"));
assert.ok(record.where.includes('p.TransactionID = @transactionId'));
// حماية فواتير AccountManager لغير المسموح
const guarded = q.buildScope({ type: 'Sale' }, auth('Sales'));
assert.ok(guarded.where.includes("Role = N'AccountManager'"));
const unguarded = q.buildScope({ type: 'Sale' }, auth('Account'));
assert.ok(!unguarded.where.includes("Role = N'AccountManager'"));

// شرائح 70/20/10 مجموعها الإجمالي بلا فرق قروش
for (const grand of [100, 999.99, 12345.67, 0.01]) {
  const first = q.money(grand * 0.7);
  const second = q.money(grand * 0.2);
  const third = q.money(grand - first - second);
  assert.strictEqual(q.money(first + second + third), q.money(grand));
}

// رقم السند والتفقيط
assert.strictEqual(q.generateReceiptNumber(7, 'Sale', '2026-01-02'), 'RCV-2026-00007');
assert.strictEqual(q.generateReceiptNumber(7, 'Purchase', '2026-01-02'), 'PMT-2026-00007');
assert.ok(q.convertNumberToArabicWords(1500).includes('فقط لا غير'));

// فلاتر غير صالحة تُرفض بـ400 لا خطأ خادم
for (const bad of [
  { from: 'not-a-date' },
  { to: '2026-99-99' },
  { from: '2026-12-10', to: '2026-12-01' },
  { method: 'Advance' },
  { method: 'Hacked' },
  { cashBoxId: 'abc' },
  { partyId: -3 },
]) {
  assert.throws(() => q.buildScope(bad, auth('Admin')), (e) => e.statusCode === 400);
}
// Advance مسموحة كفلتر داخل سجل فاتورة فقط
assert.ok(q.buildScope({ transactionId: 5, method: 'Advance' }, auth('Admin')));

// بحث رقم السند داخل نطاق القائمة
assert.ok(q.buildScope({ search: 'RCV-2026-00007' }, auth('Admin')).where.includes('RCV-'));
assert.ok(q.buildScope({ search: '00007' }, auth('Admin')).where.includes('PaymentID'));

console.log('payments tests passed');
