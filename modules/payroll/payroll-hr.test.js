// اختبارات Module K — رواتب فرعًا فرعًا وبوابات الاعتماد/الصرف
// ومثال محسوب كامل. التشغيل: node --test modules/payroll/payroll-hr.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  parseBranchKey, effectiveBranchKey, computeNet,
  absenceLateDeductions, validateBranchSelection, buildBranchProgress,
} = require('./payroll-branch');
const policies = require('../../shared/authorization.policy');

const auth = (role, claims = []) => ({
  userId: 5, username: 'tester', role, employeeId: null,
  claims: new Set(claims), permissions: {},
});

test('مفتاح الفرع: صفر «بدون فرع» صالح والغياب لم يُختر والسالب مرفوض', () => {
  assert.equal(parseBranchKey(0), 0);
  assert.equal(parseBranchKey('0'), 0);
  assert.equal(parseBranchKey(3), 3);
  assert.equal(parseBranchKey(undefined), null);
  assert.equal(parseBranchKey(''), null);
  assert.ok(Number.isNaN(parseBranchKey(-1)));
  assert.ok(Number.isNaN(parseBranchKey('x')));
});

test('لقطة الفرع تسبق فرع الموظف الحالي والقديم غير المختوم يتبع الحالي', () => {
  assert.equal(effectiveBranchKey(2, 5), 2); // انتقل بعد المعالجة
  assert.equal(effectiveBranchKey(0, 5), 0); // خُتم «بدون فرع»
  assert.equal(effectiveBranchKey(null, 5), 5); // قديم غير مختوم
  assert.equal(effectiveBranchKey(null, null), 0);
});

test('مثال رواتب محسوب: أساسي + مكافأة داخل الراتب − كل الخصومات', () => {
  // أساسي ١٢٠٠٠، أيام عمل ٢٤، حاضر ٢٢ (غياب يومين)، تأخير ٩٦ دقيقة
  const { absenceDays, absenceDeduction, lateDeduction } =
    absenceLateDeductions({ basic: 12000, workDays: 24, presentDays: 22, lateMinutes: 96 });
  assert.equal(absenceDays, 2);
  assert.equal(absenceDeduction, 1000); // 12000/24 × 2
  assert.equal(lateDeduction, 100); // 12000/24/8/60 × 96

  const { gross, totalDeductions, net } = computeNet({
    basic: 12000, bonusInPayroll: 500,
    absence: absenceDeduction, late: lateDeduction, loan: 750, penalty: 250,
  });
  assert.equal(gross, 12500);
  assert.equal(totalDeductions, 2100);
  assert.equal(net, 10400);
});

test('لا بدلات ولا إضافي ولا ضريبة في المعادلة: الصافي من مكوناته فقط', () => {
  const { net } = computeNet({ basic: 8000 });
  assert.equal(net, 8000);
  const negative = computeNet({ basic: 1000, absence: 1500 });
  assert.equal(negative.net, -500); // كالويب: لا أرضية صفرية مخترعة
});

test('اختيار الفرع إلزامي وكل مختار من فرع الكشف وإلا رُفض الكل', () => {
  const employees = { 1: 2, 2: null, 3: 2 };
  assert.match(validateBranchSelection([1], employees, null), /اختر الفرع أولًا/);
  assert.equal(validateBranchSelection([1, 3], employees, 2, { 2: 'زايد' }), null);
  assert.equal(validateBranchSelection([2], employees, 0), null); // بدون فرع
  assert.match(
    validateBranchSelection([1, 2], employees, 2, { 2: 'زايد' }),
    /لا ينتمي لفرع «زايد»/,
  );
  assert.match(validateBranchSelection([99], employees, 2), /لا ينتمي/);
});

test('لوحة تقدم الشهر: فرع لكل نشط + «بدون فرع» بعدّادات الحالة والصافي', () => {
  const board = buildBranchProgress({
    branches: [{ BranchID: 2, BranchNameAr: 'زايد' }],
    activeEmployeeBranchIds: [2, 2, null, 2],
    payrollRows: [
      { BranchID: 2, EmployeeBranchID: 9, PaymentStatus: 'قيد المراجعة', NetSalary: 1000, PayrollRunID: 7 },
      { BranchID: 2, EmployeeBranchID: 2, PaymentStatus: 'مدفوع', NetSalary: 2000, PayrollRunID: 8 },
      { BranchID: null, EmployeeBranchID: null, PaymentStatus: 'معتمد', NetSalary: 500, PayrollRunID: 9 },
    ],
  });
  assert.equal(board.length, 2);
  const zayed = board[0];
  assert.equal(zayed.ActiveEmployees, 3);
  assert.equal(zayed.CalculatedCount, 2);
  assert.equal(zayed.PendingCount, 1);
  assert.equal(zayed.PaidCount, 1);
  assert.equal(zayed.TotalNet, 3000);
  assert.equal(zayed.LatestRunID, 8);
  const noBranch = board[1];
  assert.equal(noBranch.BranchName, 'بدون فرع');
  assert.equal(noBranch.ActiveEmployees, 1);
  assert.equal(noBranch.ApprovedCount, 1);
  assert.equal(noBranch.TotalNet, 500);
});

test('الاعتماد Admin+AccountManager فقط والصرف يزيد المحاسب', () => {
  for (const role of ['Admin', 'AccountManager']) {
    assert.equal(policies.payroll.canApprove(auth(role)), true, role);
    assert.equal(policies.payroll.canPay(auth(role)), true, role);
  }
  for (const role of ['Account', 'Accountant']) {
    assert.equal(policies.payroll.canApprove(auth(role)), false, role);
    assert.equal(policies.payroll.canPay(auth(role)), true, role);
    assert.equal(policies.offPayroll.canApprove(auth(role)), false, role);
    assert.equal(policies.offPayroll.canPay(auth(role)), true, role);
  }
  for (const role of ['HrManager', 'AccountsManager', 'Sales', 'GeneralManager']) {
    assert.equal(policies.payroll.canApprove(auth(role)), false, role);
    assert.equal(policies.payroll.canPay(auth(role)), false, role);
  }
});

test('المعالجة لعائلة الويب أو frm_Payroll:Edit', () => {
  for (const role of ['Admin', 'HrManager', 'HRManager', 'AccountManager', 'AccountsManager']) {
    assert.equal(policies.payroll.canProcess(auth(role)), true, role);
  }
  assert.equal(policies.payroll.canProcess(auth('Sales', ['frm_Payroll:Edit'])), true);
  assert.equal(policies.payroll.canProcess(auth('Account')), false);
  assert.equal(policies.payroll.canProcess(auth('Sales', ['frm_Payroll:View'])), false);
});
