// ══════════════════════════════════════════════════════════════
// رواتب فرعًا فرعًا — منطق نقي (Module K)
// مرآة PayrollBranchKeys + ValidateBranchSelectionAsync +
// GetBranchProgressAsync في ويب 301b3e9:
//  - مفتاح الفرع رقم الفرع، وصفر = مجموعة «بدون فرع» الصريحة.
//  - اختيار الفرع إلزامي قبل الحساب/الحفظ؛ لا «كل الفروع».
//  - لقطة BranchID على الكشف وكل راتب وقت المعالجة؛ الصفوف
//    القديمة غير المختومة (NULL) تُعرض بفرع الموظف الحالي.
//  - الصافي = الأساسي + مكافآت داخل الراتب − (غياب + تأخير +
//    أقساط سلف + جزاءات). لا بدلات ولا إضافي ولا ضريبة/تأمينات.
// ══════════════════════════════════════════════════════════════

const NO_BRANCH = 0;
const NO_BRANCH_NAME = 'بدون فرع';

function round2(n) {
  return Math.round((Number(n || 0) + Number.EPSILON) * 100) / 100;
}

// تحليل مفتاح فرع وارد: غائب/فارغ = null (لم يُختر)، وصفر صالح
// («بدون فرع»)، والسالب/غير الرقمي = NaN حتى يرفضه المستدعي.
function parseBranchKey(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) return NaN;
  return n;
}

function branchName(branchKey, branchesById = {}) {
  if (branchKey === NO_BRANCH) return NO_BRANCH_NAME;
  return branchesById[branchKey] || `فرع ${branchKey}`;
}

// مفتاح عرض صف راتب: اللقطة أولًا، ثم فرع الموظف الحالي للقديم
// غير المختوم، ثم «بدون فرع».
function effectiveBranchKey(payrollBranchId, employeeBranchId) {
  if (payrollBranchId !== null && payrollBranchId !== undefined) {
    return Number(payrollBranchId);
  }
  if (employeeBranchId !== null && employeeBranchId !== undefined) {
    return Number(employeeBranchId);
  }
  return NO_BRANCH;
}

// صافي الراتب بمعادلة الويب الوحيدة.
function computeNet({ basic = 0, bonusInPayroll = 0, absence = 0, late = 0, loan = 0, penalty = 0 } = {}) {
  const totalDeductions = round2(
    Number(absence || 0) + Number(late || 0) + Number(loan || 0) + Number(penalty || 0),
  );
  return {
    gross: round2(Number(basic || 0) + Number(bonusInPayroll || 0)),
    totalDeductions,
    net: round2(Number(basic || 0) + Number(bonusInPayroll || 0) - totalDeductions),
  };
}

// خصما الغياب والتأخير كما في CalculateOneAsync: سعر اليوم =
// الأساسي ÷ أيام العمل، وسعر الدقيقة على يوم ثابت ٨ ساعات،
// ولا فترة سماح للتأخير في المحرك.
function absenceLateDeductions({ basic = 0, workDays = 0, presentDays = 0, lateMinutes = 0 } = {}) {
  const dayRate = workDays > 0 ? Number(basic || 0) / workDays : 0;
  const minuteRate = workDays > 0 ? Number(basic || 0) / workDays / 8 / 60 : 0;
  const absenceDays = Math.max(0, workDays - presentDays);
  return {
    absenceDays,
    absenceDeduction: round2(dayRate * absenceDays),
    lateDeduction: round2(minuteRate * Number(lateMinutes || 0)),
  };
}

// تحقق اختيار الفرع: كل مختار ينتمي فعلًا لفرع الكشف وإلا رُفض
// الحفظ كله (ValidateBranchSelectionAsync). employeesById:
// Map/object من EmployeeID إلى BranchID الحالي (null = بدون فرع).
function validateBranchSelection(selectedIds, employeesById, branchKey, branchesById = {}) {
  if (branchKey === null || branchKey === undefined || Number.isNaN(branchKey)) {
    return 'اختر الفرع أولًا قبل معالجة المرتبات.';
  }
  const lookup = (id) => (employeesById instanceof Map
    ? employeesById.get(id)
    : employeesById?.[id]);
  const outside = (selectedIds || []).filter((id) => {
    const current = lookup(id);
    if (current === undefined) return true;
    return effectiveBranchKey(null, current) !== branchKey;
  }).length;
  return outside === 0
    ? null
    : `يوجد ${outside} موظف لا ينتمي لفرع «${branchName(branchKey, branchesById)}» — أعد الحساب بعد اختيار الفرع الصحيح.`;
}

// لوحة تقدم الشهر: صف لكل فرع نشط + «بدون فرع» أخيرًا، بعدّادات
// الحالة والصافي وآخر كشف (GetBranchProgressAsync).
function buildBranchProgress({ branches = [], activeEmployeeBranchIds = [], payrollRows = [] } = {}) {
  const result = branches.map((b) => ({
    BranchID: Number(b.BranchID ?? b.BranchId),
    BranchName: b.BranchNameAr || b.BranchName || branchName(Number(b.BranchID ?? b.BranchId)),
    ActiveEmployees: 0,
    CalculatedCount: 0,
    PendingCount: 0,
    ApprovedCount: 0,
    PaidCount: 0,
    TotalNet: 0,
    LatestRunID: null,
  }));
  result.push({
    BranchID: NO_BRANCH,
    BranchName: NO_BRANCH_NAME,
    ActiveEmployees: 0,
    CalculatedCount: 0,
    PendingCount: 0,
    ApprovedCount: 0,
    PaidCount: 0,
    TotalNet: 0,
    LatestRunID: null,
  });
  const byKey = new Map(result.map((r) => [r.BranchID, r]));
  for (const branchId of activeEmployeeBranchIds) {
    const row = byKey.get(effectiveBranchKey(null, branchId));
    if (row) row.ActiveEmployees++;
  }
  for (const p of payrollRows) {
    const key = effectiveBranchKey(p.BranchID ?? p.BranchId, p.EmployeeBranchID ?? p.EmployeeBranchId);
    const row = byKey.get(key);
    if (!row) continue;
    row.CalculatedCount++;
    if (p.PaymentStatus === 'قيد المراجعة') row.PendingCount++;
    else if (p.PaymentStatus === 'معتمد') row.ApprovedCount++;
    else if (p.PaymentStatus === 'مدفوع') row.PaidCount++;
    row.TotalNet = round2(row.TotalNet + Number(p.NetSalary ?? p.BasicSalary ?? 0));
    const runId = p.PayrollRunID ?? p.PayrollRunId;
    if (runId != null && (row.LatestRunID == null || Number(runId) > row.LatestRunID)) {
      row.LatestRunID = Number(runId);
    }
  }
  return result;
}

module.exports = {
  NO_BRANCH,
  NO_BRANCH_NAME,
  round2,
  parseBranchKey,
  branchName,
  effectiveBranchKey,
  computeNet,
  absenceLateDeductions,
  validateBranchSelection,
  buildBranchProgress,
};
