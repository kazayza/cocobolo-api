// اختبارات المرحلة ٠ — عنقود المالية (FIN-01 + FIN-02) بمحاكاة stub.
// القاعدة المرجعية: متن قائمة الدخل في بلازور FinancialReportsService.cs
// (CalculateOtherRevenueAsync:183-238 + CalculatePayrollAndLoansAsync:450-532
// + إدخال المجموعتين في CalculateExpensesAsync:643-668) — لا مساعد المقارنات.
// المحاكاة تطبّق فلاتر SQL وحدها (النطاق الزمني/الشهر/الحالات المعترف بها/الربط)
// أما قواعد الاحتساب نفسها فتُنفَّذ في كود الإنتاج وتُختبَر رقميًا هنا.
// التشغيل: node --test modules/reports/reports-fin-phase0.test.js
process.env.AUTH_JWT_SECRET = process.env.AUTH_JWT_SECRET || 'test-secret-for-fin-phase0-0123456789ab';

const { test } = require('node:test');
const assert = require('node:assert/strict');

// ── تجهيزات: رسوم أكتوبر (أعادها SQL لأنها داخل الفترة) ──
const CHARGES = [
  // رسم شحن مطبّق على فاتورة ومرتبط بها — المتن يحتسبه (FIN-01 الحاسم)
  { ChargeType: 'Shipping', Status: 'Applied', TransactionId: 55, AppliedToTransactionId: 55, Amount: 700 },
  // دفعة مقدمة مدفوعة — مستبعدة نهائيًا ولو غير مرتبطة
  { ChargeType: 'Advance', Status: 'Paid', TransactionId: null, AppliedToTransactionId: null, Amount: 5000 },
  // معاينة مرتبطة بفاتورة — لا تُحسب
  { ChargeType: 'Inspection', Status: 'Paid', TransactionId: 77, AppliedToTransactionId: null, Amount: 300 },
  // معاينة غير مرتبطة — تُحسب
  { ChargeType: 'Inspection', Status: 'Paid', TransactionId: null, AppliedToTransactionId: null, Amount: 250 },
  // شحن مدفوع مرتبط بفاتورة — أي رسم غير المعاينة يُحسب ولو ارتبط
  { ChargeType: 'Shipping', Status: 'Paid', TransactionId: 88, AppliedToTransactionId: null, Amount: 400 },
  // تعديل غير قابل للاسترداد — يُحسب
  { ChargeType: 'Modification', Status: 'NonRefundable', TransactionId: null, AppliedToTransactionId: null, Amount: 150 },
  // حالة غير محتسبة أصلًا
  { ChargeType: 'Other', Status: 'PendingApproval', TransactionId: null, AppliedToTransactionId: null, Amount: 999 },
];
// ── رواتب شهر 2026-10 ──
const PAYROLLS = [
  { PayrollID: 1, PayrollMonth: '2026-10', PaymentStatus: 'مدفوع', NetAmount: 6200 },
  { PayrollID: 2, PayrollMonth: '2026-10', PaymentStatus: 'غير مدفوع', NetAmount: 4000 },
  { PayrollID: 3, PayrollMonth: '2026-10', PaymentStatus: 'مدفوع', NetAmount: 1800 },
  { PayrollID: 4, PayrollMonth: '2026-09', PaymentStatus: 'مدفوع', NetAmount: 7777 }, // خارج نطاق الشهر
];
const OFF_DETAILS = [
  { PayrollID: 1, PaymentType: 'Separate', DetailType: 'BonusSeparate', Amount: 500 },
  { PayrollID: 1, PaymentType: 'Separate', DetailType: 'CommissionSeparate', Amount: 300 },
  { PayrollID: 2, PaymentType: 'Separate', DetailType: 'BonusSeparate', Amount: 900 }, // راتبها غير مدفوع
  { PayrollID: 1, PaymentType: 'InPayroll', DetailType: 'BonusSeparate', Amount: 700 }, // ليست Separate
];
const RECOGNIZED = ['قيد المراجعة', 'معتمد', 'غير مدفوع', 'مدفوع'];

function monthRange(text) {
  const m = /PayrollMonth >= '(\d{4}-\d{2})' AND p\.PayrollMonth <= '(\d{4}-\d{2})'/.exec(text)
    || /PayrollMonth >= '(\d{4}-\d{2})'/.exec(text);
  return m ? [m[1], m[2] || m[1]] : null;
}

function executeQuery(rawText) {
  const text = rawText.replace(/\s+/g, ' ');
  // قائمة الدخل: رسوم الفترة (الفلترة الاحتسابية في كود الإنتاج)
  if (text.includes('FROM AdditionalCharges c') && text.includes('c.AppliedToTransactionId')) {
    return { recordset: CHARGES.map((c) => ({ ...c })) };
  }
  // إيراد الفواتير: صفر
  if (text.includes('AS TotalRevenue')) return { recordset: [{ Cnt: 0, TotalRevenue: 0, NetRevenue: 0 }] };
  // تكلفة المبيعات: لا فواتير بيع
  if (text.includes('AS TransactionId FROM Transactions t')) return { recordset: [] };
  // الدفعات خارج الراتب: محاكاة ربط SQL (Separate + راتب مدفوع + نطاق الشهر)
  if (text.includes('FROM PayrollDetails d')) {
    const range = monthRange(text);
    const paidIds = new Set(PAYROLLS
      .filter((p) => p.PaymentStatus === 'مدفوع' && (!range || (p.PayrollMonth >= range[0] && p.PayrollMonth <= range[1])))
      .map((p) => p.PayrollID));
    return {
      recordset: OFF_DETAILS
        .filter((d) => d.PaymentType === 'Separate' && paidIds.has(d.PayrollID))
        .map((d) => ({ DetailType: d.DetailType, Amount: d.Amount })),
    };
  }
  // الرواتب: محاكاة فلتر SQL (نطاق الشهر + الحالات المعترف بها)
  if (text.includes('FROM Payroll p') && text.includes('AS NetAmount')) {
    const range = monthRange(text);
    return {
      recordset: PAYROLLS
        .filter((p) => RECOGNIZED.includes(p.PaymentStatus) && (!range || (p.PayrollMonth >= range[0] && p.PayrollMonth <= range[1])))
        .map((p) => ({ ...p })),
    };
  }
  if (text.includes('AS Disbursed')) return { recordset: [{}] };
  if (text.includes('FROM Expenses e LEFT JOIN')) return { recordset: [] };
  if (text.includes('SELECT TOP 10')) return { recordset: [] };
  if (text.includes('FROM Expenses')) return { recordset: [{ Total: 0 }] };
  return { recordset: [{}] };
}

class FakeRequest {
  constructor() { this.params = {}; }
  input(name, _type, value) { this.params[name] = value; return this; }
  async query(text) { return executeQuery(text); }
}
const fakePool = { request: () => new FakeRequest() };
const fakeSql = {
  Int: 'Int', BigInt: 'BigInt', Date: 'Date', DateTime: 'DateTime',
  NVarChar: () => 'NVarChar', Decimal: () => 'Decimal', MAX: -1,
};
const fakeDb = { sql: fakeSql, connectDB: async () => fakePool, getPool: () => fakePool };
const dbPath = require.resolve('../../core/database');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: fakeDb };

const fin = require('./financial-reports.queries');
const I = fin._internal;

// فترة جزئية عمدًا (15 يومًا من أكتوبر) لكشف أي تناسب زمني متبقٍّ
const RANGE = { from: new Date(Date.UTC(2026, 9, 1)), to: new Date(Date.UTC(2026, 9, 15)), branchId: null, cashBoxId: null };

// ── FIN-01: وحدة قاعدة الاحتساب ─────────────────────────────
test('FIN-01 predicate: Blazor income-statement body rule (:189-198)', () => {
  const c = (ChargeType, Status, TransactionId) => ({ ChargeType, Status, TransactionId, AppliedToTransactionId: null, Amount: 1 });
  assert.equal(I.isOtherRevenueCharge(c('Shipping', 'Applied', 55)), true); // مطبّق ومرتبط: يدخل
  assert.equal(I.isOtherRevenueCharge(c('Advance', 'Paid', null)), false); // مقدمة مدفوعة: لا تدخل أبدًا
  assert.equal(I.isOtherRevenueCharge(c('Advance', 'Applied', 9)), false); // مقدمة مطبّقة أيضًا لا تدخل
  assert.equal(I.isOtherRevenueCharge(c('Inspection', 'Paid', 77)), false); // معاينة مرتبطة: لا تدخل
  assert.equal(I.isOtherRevenueCharge(c('Inspection', 'Paid', null)), true); // معاينة غير مرتبطة: تدخل
  assert.equal(I.isOtherRevenueCharge(c('Shipping', 'Paid', 88)), true); // غير المعاينة يدخل ولو ارتبط
  assert.equal(I.isOtherRevenueCharge(c('Modification', 'NonRefundable', null)), true);
  assert.equal(I.isOtherRevenueCharge(c('Other', 'PendingApproval', null)), false); // حالة غير محتسبة
});

// ── FIN-02: وحدة مصروف الرواتب ──────────────────────────────
test('FIN-02 paidPayrollExpense: paid-only net, no gross, no prorate inputs', () => {
  const rows = [
    { PaymentStatus: 'مدفوع', NetAmount: 6200 },
    { PaymentStatus: 'غير مدفوع', NetAmount: 4000 },
    { PaymentStatus: 'مدفوع', NetAmount: 1800 },
    { PaymentStatus: 'معتمد', NetAmount: 2500 },
  ];
  assert.equal(I.paidPayrollExpense(rows), 8000); // 6200 + 1800 فقط
});

// ── قائمة الدخل كاملة بالأرقام الحاسمة ──────────────────────
test('FIN-01+02 income statement: decisive numbers over a 15-day partial period', async () => {
  const dto = await fin.getIncomeStatement(fakePool, RANGE, { includeComparison: false, includeMonthlyTrend: false });
  // FIN-01: 700 (شحن Applied مرتبط) + 250 (معاينة حرة) + 400 (شحن مرتبط) + 150 (تعديل) = 1500
  assert.equal(dto.OtherRevenue, 1500);
  assert.equal(dto.OtherRevenueCount, 4);
  assert.deepEqual(
    dto.OtherRevenueByType.map((r) => [r.ChargeType, r.Amount, r.Count]),
    [['Shipping', 1100, 2], ['Inspection', 250, 1], ['Modification', 150, 1]],
  );
  assert.equal(dto.NetRevenue, 1500); // لا إيراد فواتير في التجهيزة
  // FIN-02: راتب مدفوع صافٍ لشهر كامل رغم أن الفترة 15 يومًا (بلا تناسب: لا 3000)
  assert.equal(dto.PayrollExpense, 8000);
  assert.equal(dto.PayrollPaidAmount, 8000);
  assert.equal(dto.PayrollOutstandingAmount, 4000); // غير المدفوع يظهر مستحقًا فقط
  // الدفعات خارج الراتب المدفوعة: 500 + 300 = 800 (900 راتبها غير مدفوع، و700 ليست Separate)
  assert.equal(dto.OffPayrollPayments, 800);
  assert.deepEqual(
    dto.OffPayrollPaymentsByType.map((r) => [r.PaymentType, r.PaymentTypeAr, r.Amount, r.Count]),
    [['BonusSeparate', 'مكافأة منفصلة', 500, 1], ['CommissionSeparate', 'عمولة منفصلة', 300, 1]],
  );
  // المجموعتان مستقلتان داخل إجمالي المصروفات: 8000 + 800 = 8800
  const payrollGroup = dto.ExpensesByGroup.find((g) => g.GroupId === -1);
  const offGroup = dto.ExpensesByGroup.find((g) => g.GroupId === -2);
  assert.equal(payrollGroup.Amount, 8000);
  assert.equal(offGroup.Amount, 800);
  assert.equal(dto.TotalOperatingExpenses, 8800);
  assert.equal(dto.NetProfit, -7300); // 1500 − 0 تكلفة − 8800
});
