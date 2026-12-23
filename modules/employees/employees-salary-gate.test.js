// اختبارات بوابة الراتب الأساسي — بلا قاعدة بيانات.
// قرار المالك 2026-12-20 (بلازور CanViewEmployeeBasicSalary):
// Admin أو frm_EmployeeBasicSalary:View فقط؛ غيرهم يُفرَّغ راتبه
// في الاستجابات، وسجل التغييرات فارغ، والحفظ يُبقي القائم.
// التشغيل: node --test modules/employees/employees-salary-gate.test.js
process.env.AUTH_JWT_SECRET = process.env.AUTH_JWT_SECRET || 'test-secret-at-least-32-characters-long';

const { test } = require('node:test');
const assert = require('node:assert/strict');

// تعطيل قاعدة البيانات قبل تحميل المتحكم
const dbPath = require.resolve('../../core/database');
require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  exports: {
    sql: {},
    connectDB: async () => { throw new Error('قاعدة البيانات معطلة في الاختبارات'); },
  },
};

const { employees: policy } = require('../../shared/authorization.policy');
const { _test } = require('./employees.controller');

const auth = (role, claims = []) => ({ username: 'u', role, claims: new Set(claims) });
const ADMIN = auth('Admin');
const HOLDER = auth('Sales', ['frm_EmployeeBasicSalary:View']);
const HR = auth('HrManager');
const AM = auth('AccountManager');
const GM = auth('GeneralManager');
const NONE = auth('Sales');

test('السياسة: Admin أو المطالبة نفسها فقط، ولا دور يعوّضها', () => {
  assert.equal(policy.canViewBasicSalary(ADMIN), true);
  assert.equal(policy.canViewBasicSalary(HOLDER), true);
  for (const a of [HR, AM, GM, NONE, undefined]) {
    assert.equal(policy.canViewBasicSalary(a), false);
  }
  // مطالبات مجاورة لا تفتح الراتب
  assert.equal(policy.canViewBasicSalary(auth('Sales', ['frm_Employees:View', 'frm_Payroll:View'])), false);
});

test('الاستجابة: الراتب يُفرَّغ لغير أصحاب البوابة ويبقى لهم', () => {
  const row = { EmployeeID: 1, FullName: 'س', CurrentSalaryBase: 9500 };
  assert.equal(_test.scopeEmployee(row, ADMIN).CurrentSalaryBase, 9500);
  assert.equal(_test.scopeEmployee(row, HOLDER).CurrentSalaryBase, 9500);
  for (const a of [HR, AM, GM, NONE]) {
    const scoped = _test.scopeEmployee(row, a);
    assert.equal(scoped.CurrentSalaryBase, null);
    assert.equal(scoped.FullName, 'س');
  }
  assert.equal(row.CurrentSalaryBase, 9500); // الأصل لا يُمسّ
});

test('الحفظ بلا صلاحية: القائم يبقى مهما أُرسل، بلا سجل ولا سبب', () => {
  const existing = { EmployeeID: 1, CurrentSalaryBase: 9500 };
  for (const a of [HR, NONE]) {
    const prepared = _test.prepareSalaryWrite(
      { fullName: 'س', currentSalaryBase: 1, salaryChangeReason: 'محاولة' },
      existing, a,
    );
    assert.equal(prepared.body.currentSalaryBase, 9500);
    assert.equal(prepared.salaryChange, null);
    assert.equal(prepared.body.salaryChangeReason, undefined);
    assert.equal(prepared.error, undefined);
  }
  // غياب الحقل أصلًا عند غير الصاحب: القائم يبقى أيضًا
  const absent = _test.prepareSalaryWrite({ fullName: 'س' }, existing, HR);
  assert.equal(absent.body.currentSalaryBase, 9500);
  assert.equal(absent.salaryChange, null);
});

test('الإنشاء بلا صلاحية: الراتب المرسل يُحذف فيُكتب صفرًا', () => {
  const prepared = _test.prepareSalaryWrite(
    { fullName: 'س', currentSalaryBase: 7000 }, null, HR,
  );
  assert.equal(prepared.body.currentSalaryBase, undefined);
  assert.equal(prepared.salaryChange, null);
  const byAdmin = _test.prepareSalaryWrite(
    { fullName: 'س', currentSalaryBase: 7000 }, null, ADMIN,
  );
  assert.equal(byAdmin.body.currentSalaryBase, 7000);
});

test('الحفظ بصاحب البوابة: التغيير بسبب وسجل، والغياب إبقاء، والصفر تغيير', () => {
  const existing = { EmployeeID: 1, CurrentSalaryBase: 9500 };
  const changed = _test.prepareSalaryWrite(
    { currentSalaryBase: 10000, salaryChangeReason: 'ترقية' }, existing, HOLDER,
  );
  assert.deepEqual(changed.salaryChange, {
    oldSalary: 9500, newSalary: 10000, reason: 'ترقية', changedBy: 'u',
  });
  const noReason = _test.prepareSalaryWrite(
    { currentSalaryBase: 10000 }, existing, ADMIN,
  );
  assert.ok(noReason.error);
  const same = _test.prepareSalaryWrite(
    { currentSalaryBase: 9500 }, existing, ADMIN,
  );
  assert.equal(same.salaryChange, null);
  const absent = _test.prepareSalaryWrite({ fullName: 'س' }, existing, ADMIN);
  assert.equal(absent.body.currentSalaryBase, 9500);
  assert.equal(absent.salaryChange, null);
  const zeroed = _test.prepareSalaryWrite(
    { currentSalaryBase: 0, salaryChangeReason: 'إيقاف' }, existing, ADMIN,
  );
  assert.equal(zeroed.salaryChange.newSalary, 0);
});
