const { sql, connectDB } = require('../../core/database');
const policy = require('../../shared/authorization.policy');
const crmScope = require('../../shared/crm-scope');
const { successResponse, errorResponse } = require('../../shared/response.helper');

// ══════════════════════════════════════════════════════════════
// ملفي — GET /api/employees/me/profile
// بيانات الموظف نفسه فقط: الهوية من جلسة التوكن حصرًا
// (req.auth.employeeId ← Users.employeeID بحرف e صغير، تُقرأ من
// قاعدة البيانات في كل طلب داخل core/auth.middleware). لا يُقبل
// معرف موظف من العميل؛ إرسال employeeId مختلف عن موظف الجلسة
// يُرفض 403 حتى لو كان الطالب أدمن — الشاشة شخصية لا إدارية.
// لا تعديل هنا إطلاقًا (قراءة فقط)، والرقم القومي لا يخرج إلا
// مقنّعًا، والرواتب المعتمدة/المدفوعة فقط (لا مسودات/قيد مراجعة).
//
// الجداول والأعمدة حرفيًا من الكود القائم (قاعدة حساسة لحالة
// الأحرف)، بلا أي جدول/عمود جديد وبلا سكريبت:
// - Employees: EmployeeID, BioEmployeeID, FullName, JobTitle,
//   Department, NationalID, MobilePhone, EmailAddress, HireDate,
//   Status, BranchID, DirectManagerID
// - Branches: BranchID, BranchNameAr
// - EmployeeShifts: EmployeeID, ShiftType, EffectiveFrom/To
// - Attendance: BiometricCode مفتاح داخلي (10000000 + EmployeeID)
//   للصفوف المرتبطة، والكود العادي القديم لا يُنسب إلا إن كان
//   كود الجهاز لموظف واحد في كل الفروع (الكود يتكرر بين الفروع)،
//   LogDate, TimeIn, TimeOut, Status, LateMinutes,
//   EarlyLeaveMinutes (لا عمود ملاحظات موثق → notes: null)
// - DailyExemptions (الأذونات والإجازات): ExemptionID,
//   BioEmployeeID, EmployeeID, ExemptionDate, ReasonCode,
//   Description, IsFullDay, Hours, Notes, Status, ApprovedBy,
//   CreatedDate — وساعات من/إلى داخل Notes بعلامة قائمة.
// - ShortPermissions (طلب إذن قصير): PermissionID, EmployeeID,
//   PermissionDate, PermissionType, DurationMinutes, Reason,
//   Status, ApprovedByUserID, CreatedAt
// - CRM_Tasks: TaskID, AssignedTo, TaskScope, TaskDescription,
//   Status, Priority, DueDate, IsActive, CreatedAt,
//   LinkedEntityTitle, TaskTypeID ← TaskTypes.TaskTypeNameAr
// - Payroll: PayrollID, EmployeeID, PayrollMonth (Char 7),
//   BasicSalary, Allowances, Deductions, NetSalary,
//   PaymentStatus, PaymentDate, Notes ([OFFPAYROLL] يُستبعد)
// - EmployeeLoans: LoanId, EmployeeId, LoanAmount,
//   MonthlyInstallment, RemainingAmount, Status, LoanDate, Notes
// - EmployeePenalties: Id, EmployeeID, PenaltyType,
//   ComputedAmount, TargetMonth, Reason, Status, CreatedAt
// لا عمود كود موظف ولا صورة موثق في Employees: employeeCode هو
// BioEmployeeID (كود البصمة الفعلي) وphotoUrl يرجع null.
// الحضور والملخص للشهر الحالي بتوقيت القاهرة (نفس نطاق
// GET /api/attendance/my القائم) ويُعلن في attendanceMonth.
// ══════════════════════════════════════════════════════════════

const APPROVED_SALARY_STATUSES = ['معتمد', 'مدفوع'];

// تقنيع الرقم القومي: أول رقم + نجوم + آخر أربعة، والكامل لا
// يخرج أبدًا. القصير/الفارغ لا يكشف شيئًا.
function maskNationalId(value) {
  const digits = String(value ?? '').replace(/\D/g, '');
  if (!digits) return null;
  if (digits.length <= 5) return '*'.repeat(digits.length);
  return digits[0] + '*'.repeat(digits.length - 5) + digits.slice(-4);
}

// رفض معرف الغير: غياب المعرف هو الأصل؛ حضوره بقيمة لا تساوي
// موظف الجلسة (أو غير رقمية) رفض صريح لا تجاهل صامت.
function requestedOtherEmployeeId(req, ownEmployeeId) {
  const raw = req?.query?.employeeId ?? req?.body?.employeeId;
  if (raw === undefined || raw === null || raw === '') return false;
  const parsed = Number(raw);
  return !Number.isInteger(parsed) || parsed !== Number(ownEmployeeId);
}

// فلتر الرواتب الظاهرة لصاحبها: معتمد/مدفوع فقط. يُفرض في SQL
// ويُعاد هنا حارسًا ثانيًا عند التحويل.
function isVisibleSalaryStatus(status) {
  return APPROVED_SALARY_STATUSES.includes(String(status ?? '').trim());
}
function filterVisibleSalaries(rows) {
  return (rows || []).filter((r) => isVisibleSalaryStatus(r.PaymentStatus ?? r.status));
}

// حالة طلب الأذونات والإجازات مع توافق الصفوف القديمة — نفس
// inferExemptionStatus في modules/attendance/attendance.queries.
function inferRequestStatus(row) {
  const status = row?.Status;
  if (status && String(status).trim() !== '' && status !== 'Approved') return status;
  return row?.ApprovedBy ? 'Approved' : 'Pending';
}

const EXEMPTION_TIME_MARKER = /\[وقت الطلب: من (\d{2}:\d{2}) إلى (\d{2}:\d{2})\]\s*/;
function cleanRequestNotes(notes) {
  const clean = String(notes || '').replace(EXEMPTION_TIME_MARKER, '').trim();
  return clean || null;
}

function currentMonthCairo() {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: process.env.APP_TIMEZONE || 'Africa/Cairo',
      year: 'numeric', month: '2-digit',
    }).formatToParts(new Date()).map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}`;
}

const num = (v) => (v === null || v === undefined ? null : Number(v));
const iso = (v) => {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? String(v) : d.toISOString();
};

async function loadProfile(auth) {
  const employeeId = Number(auth?.employeeId);
  const pool = await connectDB();

  const empRes = await pool.request()
    .input('employeeId', sql.Int, employeeId)
    .query(`
      SELECT e.EmployeeID, e.BioEmployeeID, e.FullName, e.JobTitle,
             e.Department, e.NationalID, e.MobilePhone, e.EmailAddress,
             e.HireDate, e.Status,
             b.BranchNameAr AS BranchName,
             m.FullName AS ManagerName,
             (SELECT TOP 1 s.ShiftType FROM EmployeeShifts s
              WHERE s.EmployeeID = e.EmployeeID
                AND CAST(GETDATE() AS DATE) >= CAST(s.EffectiveFrom AS DATE)
                AND (s.EffectiveTo IS NULL
                     OR CAST(GETDATE() AS DATE) <= CAST(s.EffectiveTo AS DATE))
              ORDER BY s.EffectiveFrom DESC) AS ShiftType
      FROM Employees e
      LEFT JOIN Branches b ON b.BranchID = e.BranchID
      LEFT JOIN Employees m ON m.EmployeeID = e.DirectManagerID
      WHERE e.EmployeeID = @employeeId
    `);
  const emp = empRes.recordset[0];
  if (!emp) return null;

  const month = currentMonthCairo();
  const [year, mon] = month.split('-').map(Number);
  const monthFrom = `${month}-01`;
  const monthTo = `${month}-${String(new Date(Date.UTC(year, mon, 0)).getUTCDate()).padStart(2, '0')}`;
  const bioCode = emp.BioEmployeeID ?? null;

  // مهام النظام خلف بوابة الويب نفسها (frmDailyTasks:View) مع قطع
  // CrmAccessFrom كما في «مهامي»؛ التكليفات العامة المسندة إليّ
  // ظاهرة لأي جلسة كما هي اليوم.
  const canSeeSystemTasks = policy.crm.tasks.canView(auth);
  const accessFrom = crmScope.getCrmAccessFrom(auth);

  const attendanceReq = pool.request()
    .input('employeeId', sql.Int, employeeId)
    .input('code', sql.Int, bioCode)
    .input('from', sql.Date, monthFrom)
    .input('to', sql.Date, monthTo)
    .query(`
      SELECT FORMAT(LogDate, 'yyyy-MM-dd') AS LogDate,
             FORMAT(CAST(TimeIn AS DATETIME), 'HH:mm:ss') AS TimeIn,
             FORMAT(CAST(TimeOut AS DATETIME), 'HH:mm:ss') AS TimeOut,
             Status, LateMinutes, EarlyLeaveMinutes
      FROM Attendance
      WHERE (BiometricCode = 10000000 + @employeeId
             OR (@code IS NOT NULL AND BiometricCode = @code
                 AND (SELECT COUNT(*) FROM Employees dup
                      WHERE dup.BioEmployeeID = @code) = 1))
        AND CAST(LogDate AS DATE) BETWEEN @from AND @to
      ORDER BY LogDate DESC,
               CASE WHEN BiometricCode = 10000000 + @employeeId THEN 0 ELSE 1 END
    `);

  const exemptionsReq = pool.request()
    .input('employeeId', sql.Int, employeeId)
    .input('code', sql.Int, bioCode)
    .query(`
      SELECT TOP 100 ExemptionID, ExemptionDate, ReasonCode, Description,
             IsFullDay, Hours, Notes, Status, ApprovedBy, CreatedDate
      FROM DailyExemptions
      WHERE EmployeeID = @employeeId
         OR (EmployeeID IS NULL AND @code IS NOT NULL AND BioEmployeeID = @code
             AND (SELECT COUNT(*) FROM Employees dup
                  WHERE dup.BioEmployeeID = @code) = 1)
      ORDER BY ExemptionDate DESC, ExemptionID DESC
    `);

  const shortPermsReq = pool.request()
    .input('employeeId', sql.Int, employeeId)
    .query(`
      SELECT TOP 100 p.PermissionID, p.PermissionDate, p.PermissionType,
             p.DurationMinutes, p.Reason, p.Status, p.CreatedAt,
             u.FullName AS ApproverName
      FROM ShortPermissions p
      LEFT JOIN Users u ON u.UserID = p.ApprovedByUserID
      WHERE p.EmployeeID = @employeeId
      ORDER BY p.PermissionDate DESC, p.PermissionID DESC
    `);

  const tasksReq = pool.request()
    .input('employeeId', sql.Int, employeeId)
    .input('canSeeSystem', sql.Bit, canSeeSystemTasks ? 1 : 0)
    .input('accessFrom', sql.DateTime, accessFrom)
    .query(`
      SELECT TOP 100 t.TaskID,
             CASE WHEN ISNULL(t.TaskScope, N'') = N'General'
                  THEN N'general' ELSE N'system' END AS Source,
             t.TaskDescription, t.Status, t.Priority, t.DueDate,
             t.LinkedEntityTitle, tt.TaskTypeNameAr, tt.TaskTypeName
      FROM CRM_Tasks t
      LEFT JOIN TaskTypes tt ON tt.TaskTypeID = t.TaskTypeID
      WHERE t.IsActive = 1 AND t.AssignedTo = @employeeId
        AND (ISNULL(t.TaskScope, N'') = N'General'
             OR (@canSeeSystem = 1
                 AND (@accessFrom IS NULL OR t.CreatedAt >= @accessFrom)))
      ORDER BY CASE WHEN UPPER(ISNULL(t.Status, N''))
                      IN (N'COMPLETED', N'CANCELLED') THEN 1 ELSE 0 END,
               t.DueDate ASC, t.TaskID DESC
    `);

  const salariesReq = pool.request()
    .input('employeeId', sql.Int, employeeId)
    .query(`
      SELECT TOP 24 PayrollID, PayrollMonth, BasicSalary, Allowances,
             Deductions, NetSalary, PaymentStatus, PaymentDate
      FROM Payroll
      WHERE EmployeeID = @employeeId
        AND PaymentStatus IN (N'معتمد', N'مدفوع')
        AND (Notes IS NULL OR CHARINDEX(N'[OFFPAYROLL]', Notes) = 0)
      ORDER BY PayrollMonth DESC, PayrollID DESC
    `);

  const advancesReq = pool.request()
    .input('employeeId', sql.Int, employeeId)
    .query(`
      SELECT TOP 50 LoanId, LoanAmount, MonthlyInstallment,
             RemainingAmount, Status, LoanDate, Notes
      FROM EmployeeLoans
      WHERE EmployeeId = @employeeId
      ORDER BY LoanDate DESC, LoanId DESC
    `);

  const penaltiesReq = pool.request()
    .input('employeeId', sql.Int, employeeId)
    .query(`
      SELECT TOP 50 Id, PenaltyType, ComputedAmount, TargetMonth,
             Reason, Status, CreatedAt
      FROM EmployeePenalties
      WHERE EmployeeID = @employeeId
      ORDER BY CreatedAt DESC, Id DESC
    `);

  const [attRes, exRes, spRes, taskRes, salRes, advRes, penRes] = await Promise.all([
    attendanceReq, exemptionsReq, shortPermsReq, tasksReq,
    salariesReq, advancesReq, penaltiesReq,
  ]);

  const attendanceByDate = new Map();
  for (const r of attRes.recordset) {
    if (!attendanceByDate.has(r.LogDate)) attendanceByDate.set(r.LogDate, r);
  }
  const attendance = [...attendanceByDate.values()].map((r) => ({
    date: r.LogDate ?? null,
    status: r.Status ?? null,
    checkIn: r.TimeIn ?? null,
    checkOut: r.TimeOut ?? null,
    lateMinutes: num(r.LateMinutes) ?? 0,
    earlyLeaveMinutes: num(r.EarlyLeaveMinutes) ?? 0,
    notes: null, // لا عمود ملاحظات موثق في Attendance
  }));
  // نفس تعريف «حضوري» القائم: أيام العمل تستبعد الراحة/العطلة/
  // الإجازة، والحاضر بوقت دخول أو حالة حضور/مأمورية/خروج مبكر.
  const working = attendance.filter(
    (r) => !['راحة', 'عطلة أسبوعية', 'إجازة'].includes(r.status),
  );
  const attendanceDays = working.filter(
    (r) => r.checkIn || ['حاضر', 'متأخر', 'مأمورية', 'خروج مبكر'].includes(r.status),
  ).length;
  const absentDays = working.filter((r) => r.status === 'غائب').length;
  const lateMinutes = working.reduce((s, r) => s + (r.lateMinutes || 0), 0);

  const requests = [
    ...exRes.recordset.map((r) => {
      const hours = r.IsFullDay ? null : num(r.Hours);
      return {
        id: r.ExemptionID,
        source: 'exemption',
        type: r.ReasonCode ?? null,
        date: iso(r.ExemptionDate)?.slice(0, 10) ?? null,
        status: inferRequestStatus(r),
        reason: r.Description || cleanRequestNotes(r.Notes),
        duration: r.IsFullDay ? 'يوم كامل' : (hours != null ? `${hours} ساعة` : null),
        hours,
        createdAt: iso(r.CreatedDate),
        approverName: r.ApprovedBy || null,
      };
    }),
    ...spRes.recordset.map((r) => {
      const minutes = num(r.DurationMinutes);
      const hours = minutes != null ? Math.round((minutes / 60) * 100) / 100 : null;
      return {
        id: r.PermissionID,
        source: 'shortPermission',
        type: r.PermissionType ?? null,
        date: iso(r.PermissionDate)?.slice(0, 10) ?? null,
        status: r.Status ?? null,
        reason: r.Reason ?? null,
        duration: minutes != null ? `${minutes} دقيقة` : null,
        hours,
        createdAt: iso(r.CreatedAt),
        approverName: r.ApproverName || null,
      };
    }),
  ].sort((a, b) => String(b.createdAt || b.date || '')
    .localeCompare(String(a.createdAt || a.date || '')));

  const tasks = taskRes.recordset.map((r) => ({
    id: r.TaskID,
    title: r.LinkedEntityTitle || r.TaskTypeNameAr || r.TaskTypeName
      || (r.Source === 'general' ? 'تكليف عام' : 'مهمة نظام'),
    status: r.Status ?? null,
    priority: r.Priority ?? null,
    dueDate: iso(r.DueDate),
    source: r.Source,
    description: r.TaskDescription ?? null,
  }));
  const openTasks = tasks.filter(
    (t) => !['COMPLETED', 'CANCELLED'].includes(String(t.status || '').toUpperCase()),
  ).length;

  const salaries = filterVisibleSalaries(salRes.recordset).map((r) => {
    const period = String(r.PayrollMonth || '').trim();
    const [y, m] = period.split('-').map(Number);
    return {
      id: r.PayrollID,
      month: Number.isInteger(m) ? m : null,
      year: Number.isInteger(y) ? y : null,
      periodLabel: period || null,
      status: r.PaymentStatus ?? null,
      basicSalary: num(r.BasicSalary),
      allowances: num(r.Allowances),
      deductions: num(r.Deductions),
      netSalary: num(r.NetSalary),
      paymentDate: iso(r.PaymentDate),
    };
  });

  const advances = advRes.recordset.map((r) => ({
    id: r.LoanId,
    amount: num(r.LoanAmount),
    remainingAmount: num(r.RemainingAmount),
    installmentAmount: num(r.MonthlyInstallment),
    status: r.Status ?? null,
    requestDate: iso(r.LoanDate),
    notes: r.Notes ?? null,
  }));

  const penalties = penRes.recordset.map((r) => ({
    id: r.Id,
    type: r.PenaltyType ?? null,
    amount: num(r.ComputedAmount),
    date: iso(r.CreatedAt),
    targetMonth: r.TargetMonth ?? null,
    status: r.Status ?? null,
    reason: r.Reason ?? null,
    createdAt: iso(r.CreatedAt),
  }));

  return {
    employee: {
      employeeId: emp.EmployeeID,
      employeeCode: emp.BioEmployeeID ?? null,
      fullName: emp.FullName ?? null,
      jobTitle: emp.JobTitle ?? null,
      department: emp.Department ?? null,
      branchName: emp.BranchName ?? null,
      managerName: emp.ManagerName ?? null,
      hireDate: iso(emp.HireDate),
      employmentStatus: emp.Status ?? null,
      phone: emp.MobilePhone ?? null,
      email: emp.EmailAddress ?? null,
      nationalIdMasked: maskNationalId(emp.NationalID),
      photoUrl: null, // لا عمود صورة موثق في Employees
      shiftName: emp.ShiftType ?? null,
    },
    summary: {
      attendanceDays,
      absentDays,
      lateMinutes,
      pendingRequests: requests.filter((r) => r.status === 'Pending').length,
      openTasks,
      latestNetSalary: salaries[0]?.netSalary ?? null,
      activeAdvancesTotal: advances
        .filter((a) => a.status === 'Active')
        .reduce((s, a) => s + (a.remainingAmount || 0), 0),
      penaltiesCount: penalties.length,
    },
    attendanceMonth: month,
    attendance,
    requests,
    tasks,
    salaries,
    advances,
    penalties,
  };
}

// GET /api/employees/me/profile — قراءة فقط، الذات فقط.
async function getMyProfile(req, res) {
  try {
    const ownEmployeeId = Number(req.auth?.employeeId);
    if (!Number.isInteger(ownEmployeeId) || ownEmployeeId <= 0) {
      return errorResponse(res, 'لا يوجد موظف مرتبط بحسابك.', 404);
    }
    if (requestedOtherEmployeeId(req, ownEmployeeId)) {
      return errorResponse(res, 'غير مصرح لك بعرض ملف موظف آخر.', 403);
    }
    const data = await loadProfile(req.auth);
    if (!data) return errorResponse(res, 'لا يوجد موظف مرتبط بحسابك.', 404);
    return successResponse(res, data, 'تم تحميل ملفك بنجاح');
  } catch (err) {
    console.error('employees.getMyProfile:', err);
    return errorResponse(res, 'فشل تحميل ملفك الشخصي', 500);
  }
}

module.exports = {
  getMyProfile,
  // دوال نقية تُصدَّر للاختبارات فقط
  _test: {
    maskNationalId,
    requestedOtherEmployeeId,
    isVisibleSalaryStatus,
    filterVisibleSalaries,
    inferRequestStatus,
  },
};
