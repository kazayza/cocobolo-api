const { sql, connectDB } = require('../../core/database');
const { normSql, likePattern } = require('../../shared/arabic-search');
const {
  internalCode, employeeIdFromInternalCode, buildEmployeeCodeIndex,
  resolveDeviceCode, attendanceCodesForEmployee, loadEmployeeCodeIndex,
  ensureBiometricIdentityReady,
} = require('./biometric-identity');

// هوية الموظف الكاملة: المعرف + كود الجهاز + الفرع. الكود وحده
// لا يحدد موظفًا لأن الكود نفسه قد يتكرر في فروع مختلفة.
async function fetchEmployeeIdentity(pool, employeeId) {
  const result = await pool.request()
    .input('employeeId', sql.Int, Number(employeeId))
    .query(`
      SELECT EmployeeID, BioEmployeeID, FullName, Department, BranchID, Gender
      FROM Employees
      WHERE EmployeeID = @employeeId
    `);
  return result.recordset[0] || null;
}

// حسم موظف من معرفه، أو من كود جهازه داخل فرع معلوم، أو من كود
// لا يملكه إلا موظف واحد في كل الفروع. الالتباس خطأ صريح بلا تخمين.
async function resolveEmployeeIdentity(pool, { employeeId = null, biometricCode = null, branchId = null } = {}) {
  if (employeeId) {
    const employee = await fetchEmployeeIdentity(pool, employeeId);
    if (!employee) throw manualError('الموظف غير موجود.', 404);
    return employee;
  }
  const code = Number(biometricCode);
  if (!code || code <= 0) throw manualError('كود البصمة مطلوب.', 400);
  const index = await loadEmployeeCodeIndex(pool, [code]);
  const resolved = resolveDeviceCode(index, code, branchId);
  if (resolved.employee) return resolved.employee;
  if (resolved.status === 'Ambiguous') {
    throw manualError('كود البصمة مكرر في أكثر من فرع. اختر الموظف أو الفرع أولًا.', 400);
  }
  if (resolved.status === 'BranchMismatch') {
    throw manualError('كود البصمة معروف في فرع آخر وليس في الفرع المختار.', 400);
  }
  throw manualError('الموظف المرتبط بكود البصمة غير موجود.', 400);
}

// أكواد صفوف حضور موظف: الداخلي دائمًا، والقديم العادي فقط إن
// كان الكود لموظف واحد في كل الفروع.
async function attendanceCodes(pool, employee) {
  if (!employee?.BioEmployeeID) return attendanceCodesForEmployee(employee, null);
  const index = await loadEmployeeCodeIndex(pool, [employee.BioEmployeeID]);
  return attendanceCodesForEmployee(employee, index);
}

function inList(codes) {
  return codes.map(Number).filter((c) => c > 0).join(',');
}

// ربط صف حضور بموظفه في SQL: المفتاح الداخلي، أو الكود القديم
// العادي بشرط ألا يملكه موظف آخر في أي فرع.
const ATTENDANCE_EMPLOYEE_JOIN = `
  (a.BiometricCode = 10000000 + e.EmployeeID
   OR (a.BiometricCode = e.BioEmployeeID
       AND (SELECT COUNT(*) FROM Employees dup
            WHERE dup.BioEmployeeID = e.BioEmployeeID) = 1))`;

// تسجيل بصمة خام من التطبيق: هوية الموظف معلومة من جلسته،
// فتُسجل البصمة مرتبطة به وبفرعه وبكود جهازه، ومفتاحها الداخلي
// 10000000 + معرف الموظف. لا تسجيل بكود وحده أبدًا.
async function logBiometric(employee, dateStr, timeStr, username = null) {
  const pool = await connectDB();
  await ensureBiometricIdentityReady(pool);
  await pool.request()
    .input('internalCode', sql.Int, internalCode(employee.EmployeeID))
    .input('deviceCode', sql.Int, employee.BioEmployeeID ?? null)
    .input('employeeId', sql.Int, employee.EmployeeID)
    .input('branchId', sql.Int, employee.BranchID ?? null)
    .input('logDate', sql.VarChar(10), dateStr)
    .input('logTime', sql.VarChar(8), timeStr)
    .input('importedBy', sql.NVarChar(100), username)
    .query(`
      INSERT INTO BiometricLog
        (BiometricCode, LogDate, LogTime, DeviceBiometricCode,
         EmployeeID, BranchID, SourceFile, ImportedBy, ImportedAt,
         ImportStatus, ImportError)
      VALUES (@internalCode, CAST(@logDate AS DATE), CAST(@logTime AS TIME),
              @deviceCode, @employeeId, @branchId, NULL, @importedBy,
              GETDATE(), N'Linked', NULL)
    `);
}

// سجل حضور اليوم لموظف بعينه (المفتاح الداخلي، أو القديم إن كان
// كوده وحيدًا في كل الفروع) بتوقيت مصر.
async function getTodayAttendance(employee) {
  const pool = await connectDB();
  const codes = await attendanceCodes(pool, employee);
  if (codes.length === 0) return undefined;
  const result = await pool.request()
    .query(`
      SELECT TOP 1 * FROM Attendance
      WHERE BiometricCode IN (${inList(codes)})
      AND CAST(SWITCHOFFSET(SYSDATETIMEOFFSET(), '+02:00') AS DATE) = CAST(LogDate AS DATE)
      ORDER BY CASE WHEN BiometricCode = ${internalCode(employee.EmployeeID)} THEN 0 ELSE 1 END,
               AttendanceID DESC
    `);
  return result.recordset[0];
}

// تسجيل حضور: الوردية بمعرف الموظف، وصف الحضور بالمفتاح الداخلي.
async function checkIn(employee, dateStr, timeStr) {
  const pool = await connectDB();
  await pool.request()
    .input('employeeId', sql.Int, employee.EmployeeID)
    .input('internalCode', sql.Int, internalCode(employee.EmployeeID))
    .input('dateIn', sql.VarChar(10), dateStr)
    .input('timeIn', sql.VarChar(8), timeStr)
    .query(`
      DECLARE @ShiftStart TIME;
      DECLARE @LateMinutes INT = 0;

      SELECT TOP 1 @ShiftStart = s.StartTime
      FROM EmployeeShifts s
      WHERE s.EmployeeID = @employeeId
      AND CAST(@dateIn AS DATE) >= CAST(s.EffectiveFrom AS DATE)
      AND (s.EffectiveTo IS NULL OR CAST(@dateIn AS DATE) <= CAST(s.EffectiveTo AS DATE))
      ORDER BY s.EffectiveFrom DESC;

      IF @ShiftStart IS NOT NULL AND CAST(@timeIn AS TIME) > @ShiftStart
        SET @LateMinutes = DATEDIFF(MINUTE, @ShiftStart, CAST(@timeIn AS TIME));

      INSERT INTO Attendance (BiometricCode, LogDate, TimeIn, Status, LateMinutes)
      VALUES (@internalCode, CAST(@dateIn AS DATE), CAST(@timeIn AS TIME),
              N'حاضر', @LateMinutes);
    `);
}

// تسجيل انصراف على صف الحضور نفسه، والوردية بمعرف الموظف.
async function checkOut(attendanceId, timeStr, employeeId = null) {
  const pool = await connectDB();
  await pool.request()
    .input('id', sql.Int, attendanceId)
    .input('employeeId', sql.Int, employeeId)
    .input('timeOut', sql.VarChar(8), timeStr)
    .query(`
      DECLARE @ShiftEnd TIME;
      DECLARE @EarlyLeaveMinutes INT = 0;
      DECLARE @LogDate DATE;

      SELECT @LogDate = LogDate FROM Attendance WHERE AttendanceID = @id;

      SELECT TOP 1 @ShiftEnd = s.EndTime
      FROM EmployeeShifts s
      WHERE s.EmployeeID = @employeeId
      AND CAST(@LogDate AS DATE) >= CAST(s.EffectiveFrom AS DATE)
      AND (s.EffectiveTo IS NULL OR CAST(@LogDate AS DATE) <= CAST(s.EffectiveTo AS DATE))
      ORDER BY s.EffectiveFrom DESC;

      IF @ShiftEnd IS NOT NULL AND CAST(@timeOut AS TIME) < @ShiftEnd
        SET @EarlyLeaveMinutes = DATEDIFF(MINUTE, CAST(@timeOut AS TIME), @ShiftEnd);

      UPDATE Attendance
      SET TimeOut = CAST(@timeOut AS TIME),
          TotalHours = DATEDIFF(MINUTE, TimeIn, CAST(@timeOut AS TIME)) / 60.0,
          EarlyLeaveMinutes = @EarlyLeaveMinutes,
          Status = N'حاضر'
      WHERE AttendanceID = @id;
    `);
}

// جلب كود البصمة للموظف عن طريق UserID
async function getBioCodeByUserId(userId) {
  const pool = await connectDB();
  const result = await pool.request()
    .input('userId', sql.Int, userId)
    .query(`
      SELECT e.BioEmployeeID 
      FROM Employees e
      JOIN Users u ON e.EmployeeID = u.employeeID
      WHERE u.UserID = @userId
    `);
  return result.recordset[0]?.BioEmployeeID;
}

// هوية الموظف المرتبط بحساب المستخدم كاملة (معرف + كود + فرع)
async function getEmployeeIdentityByUserId(userId) {
  const pool = await connectDB();
  const result = await pool.request()
    .input('userId', sql.Int, userId)
    .query(`
      SELECT e.EmployeeID, e.BioEmployeeID, e.FullName, e.Department, e.BranchID
      FROM Employees e
      JOIN Users u ON e.EmployeeID = u.employeeID
      WHERE u.UserID = @userId
    `);
  return result.recordset[0] || null;
}

// --- الدوال القديمة (للتقارير) ---

// حضور موظف محدد: يُحسم الموظف أولًا (معرف، أو كود داخل فرع،
// أو كود وحيد في كل الفروع)، ثم تُقرأ صفوفه بمفتاحه الداخلي
// والقديم الوحيد فقط. كود مكرر بلا فرع خطأ صريح لا خلط.
async function getAttendanceByEmployee(biometricCode, startDate, endDate, { employeeId = null, branchId = null } = {}) {
  const pool = await connectDB();
  const employee = await resolveEmployeeIdentity(pool, { employeeId, biometricCode, branchId });
  const codes = await attendanceCodes(pool, employee);
  const result = await pool.request()
    .input('startDate', sql.Date, startDate)
    .input('endDate', sql.Date, endDate)
    .query(`
      SELECT
        a.AttendanceID, ${employee.BioEmployeeID ?? 'NULL'} AS BiometricCode, a.LogDate,
        a.TimeIn, a.TimeOut, a.Status, a.TotalHours,
        a.LateMinutes, a.EarlyLeaveMinutes, a.PenaltyHours,
        e.FullName AS EmployeeName, e.EmployeeID, e.BranchID
      FROM Attendance a
      JOIN Employees e ON e.EmployeeID = ${Number(employee.EmployeeID)}
      WHERE a.BiometricCode IN (${inList(codes)})
        AND CAST(a.LogDate AS DATE) >= @startDate
        AND CAST(a.LogDate AS DATE) <= @endDate
      ORDER BY a.LogDate DESC
    `);
  return result.recordset;
}

async function getAttendanceByDate(date) {
  const pool = await connectDB();
  const result = await pool.request()
    .input('date', sql.Date, date)
    .query(`
      SELECT
        a.AttendanceID,
        COALESCE(e.BioEmployeeID, a.BiometricCode) AS BiometricCode, a.LogDate,
        a.TimeIn, a.TimeOut, a.Status, a.TotalHours,
        a.LateMinutes, a.EarlyLeaveMinutes, a.PenaltyHours,
        e.FullName AS EmployeeName, e.Department, e.EmployeeID, e.BranchID
      FROM Attendance a
      LEFT JOIN Employees e ON ${ATTENDANCE_EMPLOYEE_JOIN}
      WHERE CAST(a.LogDate AS DATE) = @date
      ORDER BY e.FullName
    `);
  return result.recordset;
}

async function getMonthlyAttendanceSummary(year, month) {
  const pool = await connectDB();
  const result = await pool.request()
    .input('year', sql.Int, year)
    .input('month', sql.Int, month)
    .query(`
      SELECT
        e.EmployeeID, e.FullName, e.Department, e.BioEmployeeID, e.BranchID,
        COUNT(CASE WHEN a.Status = N'حاضر' THEN 1 END) as PresentDays,
        COUNT(CASE WHEN a.Status = N'غائب' THEN 1 END) as AbsentDays,
        COUNT(CASE WHEN a.Status = N'إجازة' THEN 1 END) as LeaveDays,
        SUM(ISNULL(a.LateMinutes, 0)) as TotalLateMinutes,
        SUM(ISNULL(a.TotalHours, 0)) as TotalWorkHours
      FROM Employees e
      LEFT JOIN Attendance a ON ${ATTENDANCE_EMPLOYEE_JOIN}
        AND YEAR(a.LogDate) = @year
        AND MONTH(a.LogDate) = @month
      WHERE e.Status = N'نشط'
      GROUP BY e.EmployeeID, e.FullName, e.Department, e.BioEmployeeID, e.BranchID
      ORDER BY e.FullName
    `);
  return result.recordset;
}

// بصمات موظف محدد في يوم: بنفس حسم الهوية، وتشمل المرتبطة به
// صراحة والقديمة المنسوبة بأمان (فرع+كود وحيد فيه، أو كود وحيد
// في كل الفروع بلا فرع).
async function getBiometricLogs(biometricCode, date, { employeeId = null, branchId = null } = {}) {
  const pool = await connectDB();
  await ensureBiometricIdentityReady(pool);
  const employee = await resolveEmployeeIdentity(pool, { employeeId, biometricCode, branchId });
  const result = await pool.request()
    .input('employeeId', sql.Int, employee.EmployeeID)
    .input('internalCode', sql.Int, internalCode(employee.EmployeeID))
    .input('deviceCode', sql.Int, employee.BioEmployeeID ?? null)
    .input('branchId', sql.Int, employee.BranchID ?? null)
    .input('date', sql.Date, date)
    .query(`
      SELECT BiometricLogID,
             COALESCE(DeviceBiometricCode, @deviceCode) AS BiometricCode,
             DeviceBiometricCode, EmployeeID, BranchID,
             ImportStatus, ImportError, LogDate, LogTime
      FROM BiometricLog
      WHERE CAST(LogDate AS DATE) = @date
        AND (
          EmployeeID = @employeeId
          OR (EmployeeID IS NULL AND BiometricCode = @internalCode)
          OR (EmployeeID IS NULL AND @deviceCode IS NOT NULL
              AND COALESCE(DeviceBiometricCode, BiometricCode) = @deviceCode
              AND (
                (BranchID = @branchId
                 AND (SELECT COUNT(*) FROM Employees dup
                      WHERE dup.BioEmployeeID = @deviceCode
                        AND dup.BranchID = @branchId) = 1)
                OR (BranchID IS NULL
                    AND (SELECT COUNT(*) FROM Employees dup
                         WHERE dup.BioEmployeeID = @deviceCode) = 1)
              ))
        )
      ORDER BY LogTime
    `);
  return result.recordset;
}

// طلبات موظف محدد: بمعرفه، والقديمة بلا معرف فقط إن كان كوده
// وحيدًا في كل الفروع.
async function getDailyExemptions(biometricCode, startDate, endDate, { employeeId = null, branchId = null } = {}) {
  const pool = await connectDB();
  const employee = await resolveEmployeeIdentity(pool, { employeeId, biometricCode, branchId });
  const result = await pool.request()
    .input('employeeId', sql.Int, employee.EmployeeID)
    .input('biometricCode', sql.Int, employee.BioEmployeeID ?? null)
    .input('startDate', sql.Date, startDate)
    .input('endDate', sql.Date, endDate)
    .query(`
      SELECT
        ExemptionID, BioEmployeeID, EmployeeID, ExemptionDate,
        ReasonCode, Description, ApprovedBy, CreatedDate
      FROM DailyExemptions
      WHERE (EmployeeID = @employeeId
             OR (EmployeeID IS NULL AND BioEmployeeID = @biometricCode
                 AND (SELECT COUNT(*) FROM Employees dup
                      WHERE dup.BioEmployeeID = @biometricCode) = 1))
        AND CAST(ExemptionDate AS DATE) >= @startDate
        AND CAST(ExemptionDate AS DATE) <= @endDate
      ORDER BY ExemptionDate DESC
    `);
  return result.recordset;
}

// تصنيف سبب الإعفاء بالكلمات المفتاحية — مرآة ExemptionReasonCodes
// (DTOS/AttendanceDtos.cs:51-104): مأمورية وانصراف مبكر بلا خصم افتراضيًا،
// وما عداهما (إذن) يُخصم افتراضيًا.
function classifyExemptionReason(reasonCode) {
  const text = String(reasonCode || '').trim();
  const isErrand = text.includes('مأمورية') || text.includes('مهمة رسمية')
    || text.includes('مهمة') || text.includes('عمل');
  const isEarlyLeave = text.includes('انصراف مبكر') || text.includes('خروج مبكر');
  const isPermission = text.includes('إذن') || text.includes('اذن');
  return { isErrand, isEarlyLeave, isPermission };
}

function defaultIsDeducted(reasonCode) {
  const { isErrand, isEarlyLeave } = classifyExemptionReason(reasonCode);
  if (isErrand) return false;
  if (isEarlyLeave) return false;
  return true;
}

// حالة الإعفاء مع التوافق للصفوف القديمة — مرآة
// ExemptionStatus.InferStatus (DTOS/AttendanceDtos.cs:179-185)
function inferExemptionStatus(row) {
  const status = row?.Status;
  if (status && String(status).trim() !== '' && status !== 'Approved') return status;
  return row?.ApprovedBy ? 'Approved' : 'Pending';
}

// إنشاء إعفاء — الحالة والمعتمِد يقررهما المتحكم من دور التوكن؛
// أي approvedBy وارد من العميل يُتجاهل تمامًا (كان اعتمادًا ذاتيًا).
async function createExemption(data) {
  const pool = await connectDB();
  const isDeducted = data.isDeducted != null ? data.isDeducted : defaultIsDeducted(data.reasonCode);
  const isFullDay = data.isFullDay !== false;
  const result = await pool.request()
    .input('bioEmployeeId', sql.Int, data.bioEmployeeId)
    .input('employeeId', sql.Int, data.employeeId || null)
    .input('exemptionDate', sql.DateTime, data.exemptionDate)
    .input('reasonCode', sql.NVarChar(100), data.reasonCode)
    .input('description', sql.NVarChar(sql.MAX), data.description || null)
    .input('isFullDay', sql.Bit, isFullDay)
    .input('hours', sql.Decimal(5, 2), isFullDay ? null : (data.hours || null))
    .input('isDeducted', sql.Bit, isDeducted)
    .input('notes', sql.NVarChar(500), data.notes || null)
    .input('createdBy', sql.NVarChar(100), data.createdBy || null)
    .input('status', sql.NVarChar(20), data.status)
    .input('approvedBy', sql.NVarChar(100), data.approvedBy || null)
    .query(`
      INSERT INTO DailyExemptions (
        BioEmployeeID, EmployeeID, ExemptionDate, ReasonCode,
        Description, IsFullDay, Hours, IsDeducted, Notes,
        CreatedBy, Status, ApprovedBy, CreatedDate
      )
      OUTPUT INSERTED.ExemptionID
      VALUES (
        @bioEmployeeId, @employeeId, @exemptionDate, @reasonCode,
        @description, @isFullDay, @hours, @isDeducted, @notes,
        @createdBy, @status, @approvedBy, GETDATE()
      )
    `);
  const exemptionId = result.recordset[0].ExemptionID;
  return {
    exemptionId,
    exemption: {
      ExemptionID: exemptionId,
      EmployeeID: data.employeeId || null,
      BioEmployeeID: data.bioEmployeeId,
      ExemptionDate: data.exemptionDate,
      ReasonCode: data.reasonCode,
      IsDeducted: isDeducted,
      Status: data.status,
    },
  };
}

// تعديل طلب قائم — نفس حقول الإنشاء؛ الحالة والمعتمِد والمنشئ
// لا يتغيرون هنا (القرار منفصل باعتماد/رفض كما في الإنشاء).
async function updateExemption(id, data) {
  const pool = await connectDB();
  const isDeducted = data.isDeducted != null ? data.isDeducted : defaultIsDeducted(data.reasonCode);
  const isFullDay = data.isFullDay !== false;
  await pool.request()
    .input('id', sql.Int, id)
    .input('bioEmployeeId', sql.Int, data.bioEmployeeId)
    .input('employeeId', sql.Int, data.employeeId || null)
    .input('exemptionDate', sql.DateTime, data.exemptionDate)
    .input('reasonCode', sql.NVarChar(100), data.reasonCode)
    .input('description', sql.NVarChar(sql.MAX), data.description || null)
    .input('isFullDay', sql.Bit, isFullDay)
    .input('hours', sql.Decimal(5, 2), isFullDay ? null : (data.hours || null))
    .input('isDeducted', sql.Bit, isDeducted)
    .input('notes', sql.NVarChar(500), data.notes || null)
    .query(`
      UPDATE DailyExemptions
      SET BioEmployeeID = @bioEmployeeId,
          EmployeeID = @employeeId,
          ExemptionDate = @exemptionDate,
          ReasonCode = @reasonCode,
          Description = @description,
          IsFullDay = @isFullDay,
          Hours = @hours,
          IsDeducted = @isDeducted,
          Notes = @notes
      WHERE ExemptionID = @id
    `);
  return {
    ExemptionID: id,
    BioEmployeeID: data.bioEmployeeId,
    EmployeeID: data.employeeId || null,
    ExemptionDate: data.exemptionDate,
    ReasonCode: data.reasonCode,
    IsDeducted: isDeducted,
  };
}

// موظف الطلب: بمعرفه، أو بكوده إن كان وحيدًا في كل الفروع.
// الملتبس يرجع null فلا يُمس صف حضور مخمَّن.
async function exemptionEmployee(pool, exemption) {
  try {
    return await resolveEmployeeIdentity(pool, {
      employeeId: exemption?.EmployeeID || null,
      biometricCode: exemption?.BioEmployeeID || null,
    });
  } catch (_) {
    return null;
  }
}

// حذف سجل الحضور المرتبط بطلب معتمد (نفس الموظف والتاريخ وحالة
// من حالات الطلب الثلاث) — يُستخدم عند حذف الطلب أو نقل تاريخه/موظفه.
async function deleteLinkedExemptionAttendance(exemption) {
  const pool = await connectDB();
  const employee = await exemptionEmployee(pool, exemption);
  if (!employee) return false;
  const codes = await attendanceCodes(pool, employee);
  if (codes.length === 0) return false;
  await pool.request()
    .input('exemptionDate', sql.Date, exemption.ExemptionDate)
    .query(`
      DELETE FROM Attendance
      WHERE AttendanceID = (
        SELECT TOP 1 AttendanceID FROM Attendance
        WHERE BiometricCode IN (${inList(codes)})
          AND CAST(LogDate AS DATE) = CAST(@exemptionDate AS DATE)
          AND Status IN (N'مأمورية', N'إذن', N'خروج مبكر')
        ORDER BY CASE WHEN BiometricCode = ${internalCode(employee.EmployeeID)} THEN 0 ELSE 1 END
      )
    `);
  return true;
}

async function getExemptionById(id) {
  const pool = await connectDB();
  const result = await pool.request()
    .input('id', sql.Int, id)
    .query(`
      SELECT ExemptionID, BioEmployeeID, EmployeeID, ExemptionDate, ReasonCode,
             Description, IsFullDay, Hours, IsDeducted, Notes, CreatedBy,
             Status, ApprovedBy, CreatedDate
      FROM DailyExemptions
      WHERE ExemptionID = @id
    `);
  return result.recordset[0] || null;
}

// قرار اعتماد/رفض — الرفض يلحق سببه بالملاحظات كما في
// RejectExemptionAsync:2215 (تُحفظ داخل Notes بصيغة [سبب الرفض: ...])
async function setExemptionDecision(id, { status, approvedBy, rejectionReason = null }) {
  const pool = await connectDB();
  await pool.request()
    .input('id', sql.Int, id)
    .input('status', sql.NVarChar(20), status)
    .input('approvedBy', sql.NVarChar(100), approvedBy)
    .input('rejectionReason', sql.NVarChar(500), rejectionReason || null)
    .query(`
      UPDATE DailyExemptions
      SET Status = @status,
          ApprovedBy = @approvedBy,
          Notes = CASE
            WHEN @rejectionReason IS NULL THEN Notes
            WHEN Notes IS NULL OR LTRIM(RTRIM(Notes)) = '' THEN N'[سبب الرفض: ' + @rejectionReason + N']'
            ELSE Notes + N' [سبب الرفض: ' + @rejectionReason + N']'
          END
      WHERE ExemptionID = @id
    `);
  return true;
}

// الانعكاس على الحضور — نسخة موثقة مبسطة من
// CreateOrUpdateExemptionAttendanceAsync (AttendanceService.cs:2295):
// التصنيف بالكلمات المفتاحية (مأمورية/إذن/انصراف مبكر)، وأوقات الوردية
// السارية أو الافتراضي 08:00–17:00. سجل بصمة قائم بوقت دخول يُعدَّل
// في حالته فقط؛ وما عداه يُبنى سجل الإعفاء كاملًا. الموظف يُحسم
// بمعرفه أو بكود وحيد؛ الملتبس لا يُكتب له حضور مخمَّن.
async function applyExemptionAttendance(exemption) {
  const pool = await connectDB();
  const employee = await exemptionEmployee(pool, exemption);
  if (!employee) return false;
  const date = exemption.ExemptionDate;
  const dateStr = String(date instanceof Date ? date.toISOString() : date).slice(0, 10);
  const { isErrand, isEarlyLeave, isPermission } = classifyExemptionReason(exemption.ReasonCode);
  const isDeducted = exemption.IsDeducted !== false && exemption.IsDeducted !== 0;
  const status = isErrand ? 'مأمورية' : isEarlyLeave ? 'خروج مبكر' : 'إذن';
  const withTimes = isErrand || isEarlyLeave || (isPermission && !isDeducted) || !isPermission;

  const shift = await fetchShiftWindow(() => pool.request(), employee.EmployeeID, dateStr);
  const shiftStart = shift.StartTime || '08:00';
  const shiftEnd = shift.EndTime || '17:00';
  const codes = await attendanceCodes(pool, employee);
  const existingRes = await pool.request()
    .input('logDate', sql.Date, date)
    .query(`
      SELECT AttendanceID, BiometricCode,
             CONVERT(VARCHAR(8), TimeIn, 108) AS TimeIn,
             CONVERT(VARCHAR(8), TimeOut, 108) AS TimeOut,
             Status, TotalHours, LateMinutes, EarlyLeaveMinutes, PenaltyHours
      FROM Attendance
      WHERE BiometricCode IN (${inList(codes)})
        AND CAST(LogDate AS DATE) = CAST(@logDate AS DATE)
      ORDER BY CASE WHEN BiometricCode = ${internalCode(employee.EmployeeID)} THEN 0 ELSE 1 END,
               AttendanceID DESC
    `);
  const existing = existingRes.recordset[0] || null;

  if (existing) {
    const hasTimeIn = existing.TimeIn != null;
    const finalStatus = hasTimeIn && status === 'إذن' && withTimes ? 'حاضر' : status;
    const timeIn = !hasTimeIn && withTimes ? `${shiftStart}:00` : existing.TimeIn;
    const timeOut = !hasTimeIn && withTimes ? `${shiftEnd}:00` : existing.TimeOut;
    const totalHours = !hasTimeIn && withTimes
      ? Math.round(((parseTimeMinutes(shiftEnd) - parseTimeMinutes(shiftStart)) / 60) * 100) / 100
      : existing.TotalHours;
    await pool.request()
      .input('id', sql.Int, existing.AttendanceID)
      .input('internalCode', sql.Int, internalCode(employee.EmployeeID))
      .input('status', sql.NVarChar(50), finalStatus)
      .input('timeIn', sql.VarChar(8), timeIn)
      .input('timeOut', sql.VarChar(8), timeOut)
      .input('totalHours', sql.Decimal(9, 2), totalHours)
      .input('lateMinutes', sql.Int, hasTimeIn ? existing.LateMinutes : 0)
      .input('earlyLeaveMinutes', sql.Int, status === 'خروج مبكر' ? 0 : existing.EarlyLeaveMinutes)
      .input('penaltyHours', sql.Decimal(9, 2), hasTimeIn ? existing.PenaltyHours : 0)
      .query(`
        UPDATE Attendance
        SET BiometricCode = @internalCode, Status = @status,
            TimeIn = CAST(@timeIn AS TIME), TimeOut = CAST(@timeOut AS TIME),
            TotalHours = @totalHours, LateMinutes = @lateMinutes,
            EarlyLeaveMinutes = @earlyLeaveMinutes, PenaltyHours = @penaltyHours
        WHERE AttendanceID = @id
      `);
  } else {
    const totalHours = withTimes
      ? Math.round(((parseTimeMinutes(shiftEnd) - parseTimeMinutes(shiftStart)) / 60) * 100) / 100
      : null;
    await pool.request()
      .input('internalCode', sql.Int, internalCode(employee.EmployeeID))
      .input('logDate', sql.Date, date)
      .input('timeIn', sql.VarChar(8), withTimes ? `${shiftStart}:00` : null)
      .input('timeOut', sql.VarChar(8), withTimes ? `${shiftEnd}:00` : null)
      .input('status', sql.NVarChar(50), status)
      .input('totalHours', sql.Decimal(9, 2), totalHours)
      .query(`
        INSERT INTO Attendance
          (BiometricCode, LogDate, TimeIn, TimeOut, Status,
           LateMinutes, EarlyLeaveMinutes, PenaltyHours, TotalHours)
        VALUES (@internalCode, CAST(@logDate AS DATE),
                CAST(@timeIn AS TIME), CAST(@timeOut AS TIME),
                @status, 0, 0, 0, @totalHours)
      `);
  }
  return true;
}

async function getCalendar(year, month) {
  const pool = await connectDB();
  const result = await pool.request()
    .input('year', sql.Int, year)
    .input('month', sql.Int, month)
    .query(`
      SELECT CalendarDate, DayOfWeek, DayName, IsWeekend, IsHoliday
      FROM Calendar
      WHERE YEAR(CalendarDate) = @year AND MONTH(CalendarDate) = @month
      ORDER BY CalendarDate
    `);
  return result.recordset;
}

// جلب اسم الموظف عن طريق UserID
async function getEmployeeNameByUserId(userId) {
  const pool = await connectDB();
  const result = await pool.request()
    .input('userId', sql.Int, userId)
    .query(`
      SELECT e.FullName 
      FROM Employees e
      JOIN Users u ON e.EmployeeID = u.employeeID
      WHERE u.UserID = @userId
    `);
  return result.recordset[0]?.FullName || 'موظف';
}

// جلب الاستثناءات (بفلاتر)
// Phase 0 (حرج-4): الفلاتر كانت تُدمج نصيًا في الاستعلام (حقن SQL) — الآن معاملات مربوطة.
async function getAllExemptions(filters = {}) {
  const pool = await connectDB();
  const request = pool.request();
  let query = `
    SELECT
      x.ExemptionID, x.BioEmployeeID, x.EmployeeID, x.ExemptionDate, x.ReasonCode, x.Description,
      x.Status, x.ApprovedBy, x.CreatedBy, x.CreatedDate, x.Notes, x.IsFullDay, x.Hours, x.IsDeducted,
      e.FullName as EmployeeName, e.Department, e.Gender
    FROM DailyExemptions x
    LEFT JOIN Employees e ON (
      x.EmployeeID = e.EmployeeID
      OR (x.EmployeeID IS NULL AND x.BioEmployeeID = e.BioEmployeeID
          AND (SELECT COUNT(*) FROM Employees dup
               WHERE dup.BioEmployeeID = x.BioEmployeeID) = 1)
    )
    WHERE 1=1
  `;

  if (filters.date) {
    request.input('exemptionDate', sql.Date, filters.date);
    query += ` AND CAST(x.ExemptionDate AS DATE) = @exemptionDate`;
  }

  // مدى تاريخي — مرآة ExemptionFilterDto (DateFrom/DateTo) في
  // BuildExemptionsQueryAsync؛ يُستخدم بدل اليوم الواحد عند حضوره.
  if (filters.dateFrom) {
    request.input('dateFrom', sql.Date, filters.dateFrom);
    query += ` AND CAST(x.ExemptionDate AS DATE) >= @dateFrom`;
  }
  if (filters.dateTo) {
    request.input('dateTo', sql.Date, filters.dateTo);
    query += ` AND CAST(x.ExemptionDate AS DATE) <= @dateTo`;
  }

  if (filters.employeeName) {
    request.input('employeeName', sql.NVarChar(200), likePattern(String(filters.employeeName).trim()));
    query += ` AND ${normSql('e.FullName')} LIKE @employeeName`;
  }

  if (filters.employeeId) {
    const scoped = await fetchEmployeeIdentity(pool, filters.employeeId);
    request.input('employeeId', sql.Int, filters.employeeId);
    request.input('scopedBioCode', sql.Int, scoped?.BioEmployeeID ?? null);
    query += ` AND (x.EmployeeID = @employeeId
      OR (x.EmployeeID IS NULL AND @scopedBioCode IS NOT NULL
          AND x.BioEmployeeID = @scopedBioCode
          AND (SELECT COUNT(*) FROM Employees dup
               WHERE dup.BioEmployeeID = @scopedBioCode) = 1))`;
  }

  if (filters.reasonCode) {
    request.input('reasonCode', sql.NVarChar(200), likePattern(String(filters.reasonCode).trim()));
    query += ` AND ${normSql('x.ReasonCode')} LIKE @reasonCode`;
  }

  if (filters.isDeducted != null) {
    request.input('isDeducted', sql.Bit, filters.isDeducted);
    query += ` AND x.IsDeducted = @isDeducted`;
  }

  // الحالة بدلالات بلازور الحرفية لبناء الاستعلام (BuildExemptionsQueryAsync):
  // «قيد الاعتماد» = Pending صريحة أو صف قديم بلا حالة وبلا معتمِد؛
  // «معتمد» = Approved صريحة أو صف قديم بلا حالة وله معتمِد؛
  // «مرفوض» = Rejected صريحة فقط.
  if (filters.status === 'Pending') {
    query += ` AND (x.Status = N'Pending' OR ((x.Status IS NULL OR x.Status = N'') AND (x.ApprovedBy IS NULL OR x.ApprovedBy = N'')))`;
  } else if (filters.status === 'Approved') {
    query += ` AND (x.Status = N'Approved' OR ((x.Status IS NULL OR x.Status = N'') AND (x.ApprovedBy IS NOT NULL AND x.ApprovedBy <> N'')))`;
  } else if (filters.status === 'Rejected') {
    query += ` AND x.Status = N'Rejected'`;
  }

  // قيد النفس لغير المديرين (مرحلة صفر): سجلات كود البصمة هذا فقط
  if (filters.bioEmployeeId && !filters.employeeId) {
    // نطاق بالكود وحده لا يصح إلا إن كان الكود وحيدًا في كل الفروع
    request.input('bioEmployeeId', sql.Int, filters.bioEmployeeId);
    query += ` AND x.BioEmployeeID = @bioEmployeeId
      AND (SELECT COUNT(*) FROM Employees dup
           WHERE dup.BioEmployeeID = @bioEmployeeId) = 1`;
  }

  query += ` ORDER BY x.ExemptionDate DESC`;

  const result = await request.query(query);
  return result.recordset;
}

// حذف استثناء — مرآة DeleteExemptionAsync (AttendanceService.cs:2260):
// لو الاستثناء معتمد (بالحالة المستنتجة) يُحذف أولًا سجل الحضور المرتبط
// (صف واحد: نفس كود البصمة والتاريخ وحالته من حالات الاستثناء الثلاث)،
// ثم يُحذف الاستثناء نفسه.
async function deleteExemption(id, exemption) {
  const pool = await connectDB();
  if (exemption && inferExemptionStatus(exemption) === 'Approved') {
    await deleteLinkedExemptionAttendance(exemption);
  }
  await pool.request()
    .input('id', sql.Int, id)
    .query('DELETE FROM DailyExemptions WHERE ExemptionID = @id');
  return true;
}

// موظف بمعرفه — لإنشاء الاستثناء بمعرف الموظف كما في بلازور
// (CreateExemptionAsync يجلب الموظف وكود بصمته من EmployeeId).
async function getEmployeeForExemption(employeeId) {
  const pool = await connectDB();
  const result = await pool.request()
    .input('employeeId', sql.Int, employeeId)
    .query(`
      SELECT EmployeeID, BioEmployeeID, FullName, Department, BranchID
      FROM Employees
      WHERE EmployeeID = @employeeId
    `);
  return result.recordset[0] || null;
}

// موظف بكود جهازه داخل فرع معلوم، أو بكود وحيد في كل الفروع.
// الملتبس خطأ صريح، وغير المعروف يرجع null.
async function getEmployeeByBioCode(bioCode, branchId = null) {
  const pool = await connectDB();
  const index = await loadEmployeeCodeIndex(pool, [bioCode]);
  const resolved = resolveDeviceCode(index, bioCode, branchId);
  if (resolved.employee) return resolved.employee;
  if (resolved.status === 'Ambiguous') {
    throw manualError('كود البصمة مكرر في أكثر من فرع. اختر الموظف أو الفرع أولًا.', 400);
  }
  if (resolved.status === 'BranchMismatch') {
    throw manualError('كود البصمة معروف في فرع آخر وليس في الفرع المختار.', 400);
  }
  return null;
}

// الموظف المرتبط بحساب المستخدم (Users.employeeID) — لإنشاء غير المدير
// لنفسه فقط (مرحلة صفر): الهوية من الجلسة لا من الجسم.
async function getOwnEmployeeForUser(userId) {
  const pool = await connectDB();
  const result = await pool.request()
    .input('userId', sql.Int, userId)
    .query(`
      SELECT e.EmployeeID, e.BioEmployeeID, e.FullName, e.Department, e.BranchID
      FROM Users u
      JOIN Employees e ON e.EmployeeID = u.employeeID
      WHERE u.UserID = @userId
    `);
  return result.recordset[0] || null;
}

// فحص التكرار — مرآة CreateExemptionAsync: طلب قائم لنفس الموظف
// واليوم بحالة غير «مرفوض». النطاق بمعرف الموظف، والقديم بلا
// معرف فقط إن كان كوده وحيدًا في كل الفروع.
async function findDuplicateExemption(bioCode, exemptionDate, excludeId = null, employeeId = null) {
  const pool = await connectDB();
  const result = await pool.request()
    .input('bioCode', sql.Int, bioCode ?? null)
    .input('employeeId', sql.Int, employeeId ?? null)
    .input('exemptionDate', sql.Date, exemptionDate)
    .input('excludeId', sql.Int, excludeId)
    .query(`
      SELECT TOP 1 ExemptionID
      FROM DailyExemptions
      WHERE (
              (@employeeId IS NOT NULL AND EmployeeID = @employeeId)
              OR (EmployeeID IS NULL AND BioEmployeeID = @bioCode
                  AND (SELECT COUNT(*) FROM Employees dup
                       WHERE dup.BioEmployeeID = @bioCode) = 1)
            )
        AND CAST(ExemptionDate AS DATE) = CAST(@exemptionDate AS DATE)
        AND (Status IS NULL OR Status <> N'Rejected')
        AND (@excludeId IS NULL OR ExemptionID <> @excludeId)
    `);
  return result.recordset[0] || null;
}

// أيام الراحة الأسبوعية من الوردية السارية في تاريخ الاستثناء — مرآة
// فحص CreateExemptionAsync (أحدث وردية بدأت، بنفس حسم وحدة الورديات:
// ORDER BY EffectiveFrom DESC). OffDay1/OffDay2 أعداد DayOfWeek بنظام
// .NET (0=الأحد..6=السبت) وهي مطابقة لترقيم JS Date.getDay().
async function getCurrentShiftOffDays(employeeId, exemptionDate) {
  const pool = await connectDB();
  const result = await pool.request()
    .input('employeeId', sql.Int, employeeId)
    .input('exemptionDate', sql.Date, exemptionDate)
    .query(`
      SELECT TOP 1 OffDay1, OffDay2
      FROM EmployeeShifts
      WHERE EmployeeID = @employeeId
        AND CAST(EffectiveFrom AS DATE) <= CAST(@exemptionDate AS DATE)
        AND (EffectiveTo IS NULL OR CAST(EffectiveTo AS DATE) >= CAST(@exemptionDate AS DATE))
      ORDER BY EffectiveFrom DESC
    `);
  return result.recordset[0] || null;
}

// أسماء مستخدمي أدوار إدارة الاستثناءات — مرآة NotifyExemptionManagersAsync
// (الأدوار الأربعة بصيغ بلازور الحرفية: Admin/GeneralManager/
// AccountManager/HrManager).
async function getExemptionManagerUsernames() {
  const pool = await connectDB();
  const result = await pool.request().query(`
    SELECT Username
    FROM Users
    WHERE Role IN (N'Admin', N'GeneralManager', N'AccountManager', N'HrManager')
  `);
  return result.recordset.map((r) => r.Username).filter(Boolean);
}

// جلب الفروع النشطة
async function getActiveLocations() {
  const pool = await connectDB();
  const result = await pool.request().query(`
    SELECT LocationID, LocationName, Latitude, Longitude, AllowedRadius 
    FROM CompanyLocations 
    WHERE IsActive = 1
  `);
  return result.recordset;
}

// إحصائيات موظف بعينه: هويته من حسابه، وصفوفه بمفتاحه الداخلي
// والقديم الوحيد فقط، فلا تختلط بموظف آخر له الكود نفسه في فرع آخر.
async function getEmployeeStatistics(userId) {
  const pool = await connectDB();
  const employee = await getEmployeeIdentityByUserId(userId);
  if (!employee || (!employee.BioEmployeeID && !employee.EmployeeID)) {
    return { daysThisMonth: 0, lateMinutes: 0, hoursToday: 0 };
  }
  const codes = await attendanceCodes(pool, employee);
  if (codes.length === 0) return { daysThisMonth: 0, lateMinutes: 0, hoursToday: 0 };
  const codeList = inList(codes);
  const statsResult = await pool.request().query(`
      SELECT
        (SELECT COUNT(DISTINCT CAST(LogDate AS DATE)) FROM Attendance
         WHERE BiometricCode IN (${codeList})
         AND MONTH(LogDate) = MONTH(GETDATE())
         AND YEAR(LogDate) = YEAR(GETDATE())
         AND Status = N'حاضر') as DaysThisMonth,
        (SELECT TOP 1 ISNULL(LateMinutes, 0)
         FROM Attendance
         WHERE BiometricCode IN (${codeList})
         AND CAST(LogDate AS DATE) = CAST(SWITCHOFFSET(SYSDATETIMEOFFSET(), '+02:00') AS DATE)
         ORDER BY CASE WHEN BiometricCode = ${internalCode(employee.EmployeeID)} THEN 0 ELSE 1 END
        ) as TodayLate,
        (SELECT TOP 1
            CASE
                WHEN TimeOut IS NOT NULL THEN TotalHours
                ELSE DATEDIFF(MINUTE, TimeIn, CAST(SWITCHOFFSET(SYSDATETIMEOFFSET(), '+02:00') AS TIME)) / 60.0
            END
         FROM Attendance
         WHERE BiometricCode IN (${codeList})
         AND CAST(LogDate AS DATE) = CAST(SWITCHOFFSET(SYSDATETIMEOFFSET(), '+02:00') AS DATE)
         ORDER BY CASE WHEN BiometricCode = ${internalCode(employee.EmployeeID)} THEN 0 ELSE 1 END
        ) as TodayHours
    `);
  const data = statsResult.recordset[0];
  return {
    daysThisMonth: data.DaysThisMonth || 0,
    lateMinutes: data.TodayLate || 0,
    hoursToday: data.TodayHours || 0.0,
  };
}

// ✅ دالة تقرير الحضور المتقدم (للمدير والموظف)
async function getAdvancedReport(filters) {
  const pool = await connectDB();
  const request = pool.request(); // بنعمل ريكويست فاضي عشان نضيف عليه المدخلات

  let query = `
    SELECT 
      a.AttendanceID,
      -- تنسيق التاريخ والوقت عشان يظهروا مظبوط في الموبايل
      FORMAT(a.LogDate, 'yyyy-MM-dd') as LogDate,
      FORMAT(CAST(a.TimeIn AS DATETIME), 'hh:mm tt') as TimeIn,
      FORMAT(CAST(a.TimeOut AS DATETIME), 'hh:mm tt') as TimeOut,
      
      a.Status,
      ISNULL(a.LateMinutes, 0) as LateMinutes,
      ISNULL(a.EarlyLeaveMinutes, 0) as EarlyLeaveMinutes,
      ISNULL(a.TotalHours, 0) as TotalHours,
      
      -- بيانات الموظف (عشان لو مدير بيعرض الكل)
      e.FullName,
      e.Department,
      e.JobTitle,
      e.EmployeeID,
      e.Gender,

      -- أوقات الشيفت الذي استُخدم في حساب التأخير/الانصراف المبكر لهذا
      -- الصف — نفس قاعدة الحسم المستخدمة عند التسجيل (checkIn/checkOut):
      -- الشيفت الساري في تاريخ الصف، والأحدث بـ EffectiveFrom؛ وبلا شيفت
      -- محسم ترجع القيمتان NULL.
      FORMAT(CAST(sh.StartTime AS DATETIME), 'hh:mm tt') as ShiftStart,
      FORMAT(CAST(sh.EndTime AS DATETIME), 'hh:mm tt') as ShiftEnd
    FROM Attendance a
    JOIN Employees e ON ${ATTENDANCE_EMPLOYEE_JOIN}
    OUTER APPLY (
      SELECT TOP 1 s.StartTime, s.EndTime
      FROM EmployeeShifts s
      WHERE s.EmployeeID = e.EmployeeID
        AND CAST(a.LogDate AS DATE) >= CAST(s.EffectiveFrom AS DATE)
        AND (s.EffectiveTo IS NULL OR CAST(a.LogDate AS DATE) <= CAST(s.EffectiveTo AS DATE))
      ORDER BY s.EffectiveFrom DESC
    ) sh
    WHERE 1=1
  `;

  // 1️⃣ فلتر التاريخ (من - إلى)
  if (filters.startDate && filters.endDate) {
    request.input('startDate', sql.Date, filters.startDate);
    request.input('endDate', sql.Date, filters.endDate);
    query += ` AND CAST(a.LogDate AS DATE) BETWEEN @startDate AND @endDate`;
  }

  // 2️⃣ فلتر البحث بالاسم (للمدير)
  if (filters.employeeName) {
    request.input('empName', sql.NVarChar(100), likePattern(filters.employeeName)); // % للبحث الجزئي
    query += ` AND ${normSql('e.FullName')} LIKE @empName`;
  }

  // فلتر موظف محدد بمعرفه؛ والكود القديم يُحسم لموظف واحد أولًا
  // (داخل فرع معلوم أو كود وحيد) وإلا خطأ صريح بلا خلط.
  if (filters.employeeId) {
    request.input('employeeId', sql.Int, filters.employeeId);
    query += ` AND e.EmployeeID = @employeeId`;
  } else if (filters.biometricCode) {
    const scoped = await resolveEmployeeIdentity(pool, {
      biometricCode: filters.biometricCode, branchId: filters.branchId || null,
    });
    request.input('employeeId', sql.Int, scoped.EmployeeID);
    query += ` AND e.EmployeeID = @employeeId`;
  }

  // الترتيب: الأحدث أولاً، ثم أبجدياً بالاسم
  query += ` ORDER BY a.LogDate DESC, e.FullName ASC`;

  const result = await request.query(query);
  return result.recordset;
}

// ══════════════════════════════════════════════════════════════
// الحضور اليدوي للمعفيين من البصمة — مرآة PayrollService:
// GetManualAttendanceAsync:1394 (المعفي الدائم يظهر دائمًا؛ وغياب
// السجل = 26 يوم حضور + ملاحظة «معفى من البصمة») و
// SaveManualAttendanceAsync:1457 (إدراج أو تحديث بمفتاح الموظف+الشهر).
// مفتاح الموظف في الاستجابة EmployeeID موحّدًا بين الخادم والتطبيق.
// ══════════════════════════════════════════════════════════════
async function getManualAttendance(month) {
  const pool = await connectDB();
  const employeesRes = await pool.request().query(`
    SELECT EmployeeID, FullName, Department
    FROM Employees
    WHERE (Status = N'نشط' OR Status = 'Active') AND IsPermanentlyExempt = 1
    ORDER BY Department, FullName
  `);
  const employees = employeesRes.recordset;
  if (employees.length === 0) return [];

  const existingRes = await pool.request()
    .input('month', sql.NVarChar(10), month)
    .query(`
      SELECT ManualID AS ManualId, EmployeeID AS EmployeeId, AttendanceMonth, PresentDays, AbsenceDays, LateMinutes, Notes
      FROM AttendanceManual
      WHERE AttendanceMonth = @month
    `);
  const existing = new Map(existingRes.recordset.map((r) => [r.EmployeeId, r]));

  return employees.map((emp) => {
    const rec = existing.get(emp.EmployeeID);
    if (rec) {
      return {
        ManualID: rec.ManualId,
        EmployeeID: emp.EmployeeID,
        EmployeeName: emp.FullName,
        Department: emp.Department,
        AttendanceMonth: month,
        PresentDays: rec.PresentDays,
        AbsenceDays: rec.AbsenceDays,
        LateMinutes: rec.LateMinutes,
        Notes: rec.Notes,
      };
    }
    return {
      ManualID: 0,
      EmployeeID: emp.EmployeeID,
      EmployeeName: emp.FullName,
      Department: emp.Department,
      AttendanceMonth: month,
      PresentDays: 26,
      AbsenceDays: 0,
      LateMinutes: 0,
      Notes: 'معفى من البصمة',
    };
  });
}

async function saveManualAttendance(dto, currentUserName) {
  const pool = await connectDB();
  // الحضور اليدوي للمعفيين فقط — غير المعفي يُرفض (مرآة قاعدة بلازور)
  const empRes = await pool.request()
    .input('employeeId', sql.Int, dto.employeeId)
    .query(`SELECT EmployeeID, IsPermanentlyExempt FROM Employees WHERE EmployeeID = @employeeId`);
  const employee = empRes.recordset[0];
  if (!employee) {
    const err = new Error('الموظف غير موجود.');
    err.statusCode = 400;
    throw err;
  }
  if (employee.IsPermanentlyExempt !== true && employee.IsPermanentlyExempt !== 1) {
    const err = new Error('الحضور اليدوي متاح للمعفيين من البصمة فقط.');
    err.statusCode = 400;
    throw err;
  }

  await pool.request()
    .input('employeeId', sql.Int, dto.employeeId)
    .input('month', sql.NVarChar(10), dto.attendanceMonth)
    .input('presentDays', sql.Int, dto.presentDays || 0)
    .input('absenceDays', sql.Int, dto.absenceDays || 0)
    .input('lateMinutes', sql.Int, dto.lateMinutes || 0)
    .input('notes', sql.NVarChar(500), dto.notes || null)
    .input('createdBy', sql.NVarChar(100), currentUserName)
    .query(`
      IF EXISTS (SELECT 1 FROM AttendanceManual WHERE EmployeeID = @employeeId AND AttendanceMonth = @month)
        UPDATE AttendanceManual
        SET PresentDays = @presentDays, AbsenceDays = @absenceDays,
            LateMinutes = @lateMinutes, Notes = @notes
        WHERE EmployeeID = @employeeId AND AttendanceMonth = @month
      ELSE
        INSERT INTO AttendanceManual (EmployeeID, AttendanceMonth, PresentDays, AbsenceDays, LateMinutes, Notes, CreatedBy, CreatedAt)
        VALUES (@employeeId, @month, @presentDays, @absenceDays, @lateMinutes, @notes, @createdBy, GETDATE())
    `);
  return true;
}

// ══════════════════════════════════════════════════════════════
// سجلات البصمة الخام + الحضور اليدوي اليومي — مرآة AttendanceService:
// GetBiometricLogsAsync:854 و UpsertAttendanceAsync:511 /
// UpdateAttendanceAsync:466 / DeleteAttendanceAsync:591 و
// ApplyAttendanceEditValues:1729 و GetExpectedShiftWindowAsync:1717.
// ══════════════════════════════════════════════════════════════
const ABSENT_STATUSES = ['غائب', 'إجازة', 'راحة', 'عطلة أسبوعية'];

function round2(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function parseTimeMinutes(value) {
  if (value == null || value === '') return null;
  const parts = String(value).trim().split(':');
  const h = Number(parts[0]);
  const m = Number(parts[1] || 0);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  return h * 60 + m;
}

function normalizeHHmm(value) {
  if (value == null || value === '') return null;
  const parts = String(value).trim().split(':');
  const h = Number(parts[0]);
  const m = Number(parts[1] || 0);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function toTimeParam(value) {
  const hhmm = normalizeHHmm(value);
  return hhmm ? `${hhmm}:00` : null;
}

function manualError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

// حساب قيم الحضور اليدوي — مرآة حرفية لـ ApplyAttendanceEditValues:1729
function computeManualValues({ timeIn = null, timeOut = null, status = null, shiftStart = null, shiftEnd = null } = {}) {
  let finalStatus = status == null || status === '' ? 'حاضر' : String(status);
  const shiftStartMin = parseTimeMinutes(shiftStart) != null ? parseTimeMinutes(shiftStart) : 8 * 60;
  const shiftEndMin = parseTimeMinutes(shiftEnd) != null ? parseTimeMinutes(shiftEnd) : 17 * 60;

  if (ABSENT_STATUSES.includes(finalStatus)) {
    return {
      timeIn: null, timeOut: null, status: finalStatus,
      totalHours: null, lateMinutes: 0, earlyLeaveMinutes: 0, penaltyHours: 0,
    };
  }

  const inHHmm = normalizeHHmm(timeIn);
  const outHHmm = normalizeHHmm(timeOut);
  const inMin = parseTimeMinutes(inHHmm);
  const outMin = parseTimeMinutes(outHHmm);

  let lateMinutes = 0;
  if (inMin != null && inMin > shiftStartMin) lateMinutes = inMin - shiftStartMin;

  let totalHours = null;
  if (inMin != null && outMin != null) {
    let duration = outMin - inMin;
    if (duration < 0) duration += 24 * 60;
    totalHours = round2(duration / 60);
  }

  let earlyLeaveMinutes = 0;
  if (outMin != null && outMin < shiftEndMin) earlyLeaveMinutes = shiftEndMin - outMin;

  if (finalStatus === 'حاضر' || finalStatus === 'متأخر') {
    finalStatus = lateMinutes > 0 ? 'متأخر' : 'حاضر';
  }

  return {
    timeIn: inHHmm, timeOut: outHHmm, status: finalStatus,
    totalHours, lateMinutes, earlyLeaveMinutes, penaltyHours: 0,
  };
}

// نافذة الوردية السارية — OUTER APPLY TOP 1 ORDER BY EffectiveFrom DESC
// فوق EmployeeID، تمامًا كما في getAdvancedReport أعلاه.
async function fetchShiftWindow(makeRequest, employeeId, dateStr) {
  const result = await makeRequest()
    .input('employeeId', sql.Int, employeeId)
    .input('date', sql.VarChar(10), String(dateStr).slice(0, 10))
    .query(`
      SELECT
        FORMAT(CAST(sh.StartTime AS DATETIME), 'HH:mm') AS StartTime,
        FORMAT(CAST(sh.EndTime AS DATETIME), 'HH:mm') AS EndTime
      FROM Employees e
      OUTER APPLY (
        SELECT TOP 1 s.StartTime, s.EndTime
        FROM EmployeeShifts s
        WHERE s.EmployeeID = e.EmployeeID
          AND CAST(@date AS DATE) >= CAST(s.EffectiveFrom AS DATE)
          AND (s.EffectiveTo IS NULL OR CAST(@date AS DATE) <= CAST(s.EffectiveTo AS DATE))
        ORDER BY s.EffectiveFrom DESC
      ) sh
      WHERE e.EmployeeID = @employeeId
    `);
  const row = result.recordset[0];
  if (!row) return { StartTime: null, EndTime: null };
  return { StartTime: row.StartTime || null, EndTime: row.EndTime || null };
}

async function insertManualAudit(makeRequest, action, id, username, oldData, newData) {
  await makeRequest()
    .input('table', sql.NVarChar(128), 'Attendance')
    .input('action', sql.NVarChar(100), action)
    .input('key', sql.NVarChar(200), String(id))
    .input('username', sql.NVarChar(100), username)
    .input('oldData', sql.NVarChar(sql.MAX), oldData == null ? null : JSON.stringify(oldData))
    .input('newData', sql.NVarChar(sql.MAX), newData == null ? null : JSON.stringify(newData))
    .query(`
      INSERT INTO [dbo].[Audit_Log]
        (TableName, ActionType, PrimaryKeyValue, OldData, NewData,
         ActionDate, LoginName, AppName, AccessUserName)
      VALUES
        (@table, @action, @key, @oldData, @newData,
         GETDATE(), @username, N'COCOBOLO Flutter', @username)
    `);
}

function oldDataOf(existing) {
  if (!existing) return null;
  return {
    TimeIn: existing.TimeIn || null,
    TimeOut: existing.TimeOut || null,
    Status: existing.Status,
    TotalHours: existing.TotalHours != null ? Number(existing.TotalHours) : null,
    LateMinutes: existing.LateMinutes != null ? Number(existing.LateMinutes) : null,
    EarlyLeaveMinutes: existing.EarlyLeaveMinutes != null ? Number(existing.EarlyLeaveMinutes) : null,
  };
}

// سجلات البصمة الخام: كل بصمة تُنسب لموظفها بمعرفه، أو بفرعها
// وكودها إن كان وحيدًا في الفرع، أو بكود وحيد في كل الفروع إن
// غاب الفرع. الملتبسة تظهر بلا اسم وبحالتها الصريحة، ولا تُنسب
// لموظف في فرع آخر له الكود نفسه. البحث بالاسم يقيّد بالموظفين
// أنفسهم لا بأكوادهم وحدها.
async function getRawBiometricLogs({
  dateFrom = null, dateTo = null, searchText = null, biometricCode = null,
  branchId = null, employeeId = null, pageNumber = 1, pageSize = 50,
} = {}) {
  const pool = await connectDB();
  await ensureBiometricIdentityReady(pool);
  const page = Math.max(parseInt(pageNumber, 10) || 1, 1);
  const size = Math.min(Math.max(parseInt(pageSize, 10) || 50, 1), 100);
  const offset = (page - 1) * size;

  let searchEmployeeIds = null;
  const text = searchText != null ? String(searchText).trim() : '';
  if (text) {
    const empResult = await pool.request()
      .input('search', sql.NVarChar(200), likePattern(text))
      .query(`
        SELECT EmployeeID, BioEmployeeID, BranchID
        FROM Employees
        WHERE BioEmployeeID IS NOT NULL
          AND (${normSql('FullName')} LIKE @search OR ${normSql('Department')} LIKE @search)
      `);
    searchEmployeeIds = empResult.recordset.map((r) => Number(r.EmployeeID));
    if (searchEmployeeIds.length === 0) return { items: [], totalCount: 0 };
  }
  if (employeeId) searchEmployeeIds = [Number(employeeId)];

  function addFilters(request) {
    const clauses = ['1=1'];
    if (dateFrom) {
      request.input('dateFrom', sql.Date, dateFrom);
      clauses.push('CAST(bl.LogDate AS DATE) >= @dateFrom');
    }
    if (dateTo) {
      request.input('dateTo', sql.Date, dateTo);
      clauses.push('CAST(bl.LogDate AS DATE) <= @dateTo');
    }
    if (biometricCode != null && biometricCode !== '') {
      request.input('biometricCode', sql.Int, Number(biometricCode));
      clauses.push(`COALESCE(bl.DeviceBiometricCode,
        CASE WHEN bl.BiometricCode <= 10000000 THEN bl.BiometricCode END) = @biometricCode`);
    }
    if (branchId != null && branchId !== '') {
      request.input('branchId', sql.Int, Number(branchId));
      clauses.push('bl.BranchID = @branchId');
    }
    if (searchEmployeeIds) {
      const placeholders = searchEmployeeIds.map((id, i) => {
        request.input(`empId${i}`, sql.Int, id);
        return `@empId${i}`;
      });
      clauses.push(`(
        bl.EmployeeID IN (${placeholders.join(', ')})
        OR (bl.EmployeeID IS NULL AND EXISTS (
          SELECT 1 FROM Employees se
          WHERE se.EmployeeID IN (${placeholders.join(', ')})
            AND se.BioEmployeeID = COALESCE(bl.DeviceBiometricCode,
                  CASE WHEN bl.BiometricCode <= 10000000 THEN bl.BiometricCode END)
            AND (
              (bl.BranchID = se.BranchID
               AND (SELECT COUNT(*) FROM Employees dup
                    WHERE dup.BioEmployeeID = se.BioEmployeeID
                      AND dup.BranchID = se.BranchID) = 1)
              OR (bl.BranchID IS NULL
                  AND (SELECT COUNT(*) FROM Employees dup
                       WHERE dup.BioEmployeeID = se.BioEmployeeID) = 1)
            )
        ))
        OR (bl.EmployeeID IS NULL
            AND bl.BiometricCode - 10000000 IN (${placeholders.join(', ')}))
      )`);
    }
    return clauses.join(' AND ');
  }

  const countRequest = pool.request();
  const countWhere = addFilters(countRequest);
  const countResult = await countRequest.query(`
    SELECT COUNT(*) AS TotalCount
    FROM BiometricLog bl
    WHERE ${countWhere}
  `);
  const totalCount = Number(countResult.recordset[0]?.TotalCount || 0);

  const dataRequest = pool.request();
  const dataWhere = addFilters(dataRequest);
  const dataResult = await dataRequest.query(`
    SELECT
      bl.BiometricLogID,
      COALESCE(bl.DeviceBiometricCode,
        CASE WHEN bl.BiometricCode <= 10000000 THEN bl.BiometricCode END,
        e.BioEmployeeID) AS BiometricCode,
      bl.DeviceBiometricCode, bl.EmployeeID AS PunchEmployeeID,
      bl.BranchID, bl.ImportStatus, bl.ImportError, bl.SourceFile,
      FORMAT(bl.LogDate, 'yyyy-MM-dd') AS LogDate,
      FORMAT(CAST(bl.LogTime AS DATETIME), 'HH:mm:ss') AS LogTime,
      e.EmployeeID, e.FullName AS EmployeeName, e.Department, e.Gender,
      b.BranchNameAr AS BranchName
    FROM BiometricLog bl
    LEFT JOIN Employees e ON (
      bl.EmployeeID = e.EmployeeID
      OR (bl.EmployeeID IS NULL AND bl.BiometricCode = 10000000 + e.EmployeeID)
      OR (bl.EmployeeID IS NULL
          AND e.BioEmployeeID = COALESCE(bl.DeviceBiometricCode,
                CASE WHEN bl.BiometricCode <= 10000000 THEN bl.BiometricCode END)
          AND (
            (bl.BranchID = e.BranchID
             AND (SELECT COUNT(*) FROM Employees dup
                  WHERE dup.BioEmployeeID = e.BioEmployeeID
                    AND dup.BranchID = e.BranchID) = 1)
            OR (bl.BranchID IS NULL
                AND (SELECT COUNT(*) FROM Employees dup
                     WHERE dup.BioEmployeeID = e.BioEmployeeID) = 1)
          ))
    )
    LEFT JOIN Branches b ON b.BranchID = COALESCE(bl.BranchID, e.BranchID)
    WHERE ${dataWhere}
    ORDER BY bl.LogDate DESC, bl.LogTime DESC, bl.BiometricLogID DESC
    OFFSET ${offset} ROWS FETCH NEXT ${size} ROWS ONLY
  `);
  return { items: dataResult.recordset, totalCount };
}

async function countTodayRawLogs() {
  const pool = await connectDB();
  await ensureBiometricIdentityReady(pool);
  const result = await pool.request().query(`
    SELECT COUNT(*) AS TodayCount
    FROM BiometricLog
    WHERE CAST(LogDate AS DATE) = CAST(SWITCHOFFSET(SYSDATETIMEOFFSET(), '+02:00') AS DATE)
  `);
  return Number(result.recordset[0]?.TodayCount || 0);
}

async function getManualEmployeeById(employeeId) {
  const pool = await connectDB();
  const result = await pool.request()
    .input('employeeId', sql.Int, employeeId)
    .query(`
      SELECT EmployeeID, FullName, Department, BioEmployeeID, BranchID
      FROM Employees
      WHERE EmployeeID = @employeeId
    `);
  return result.recordset[0] || null;
}

async function getManualRecord(employeeId, date) {
  const pool = await connectDB();
  const employee = await fetchEmployeeIdentity(pool, employeeId);
  const shift = await fetchShiftWindow(() => pool.request(), employeeId, date);
  if (!employee) return { record: null, shift };
  const codes = await attendanceCodes(pool, employee);
  if (codes.length === 0) return { record: null, shift };
  const result = await pool.request()
    .input('date', sql.VarChar(10), String(date).slice(0, 10))
    .query(`
      SELECT TOP 1
        a.AttendanceID, ${employee.BioEmployeeID ?? 'NULL'} AS BiometricCode,
        FORMAT(a.LogDate, 'yyyy-MM-dd') AS LogDate,
        CONVERT(VARCHAR(5), a.TimeIn, 108) AS TimeIn,
        CONVERT(VARCHAR(5), a.TimeOut, 108) AS TimeOut,
        a.Status, a.TotalHours, a.LateMinutes, a.EarlyLeaveMinutes, a.PenaltyHours
      FROM Attendance a
      WHERE a.BiometricCode IN (${inList(codes)})
        AND CAST(a.LogDate AS DATE) = CAST(@date AS DATE)
      ORDER BY CASE WHEN a.BiometricCode = ${internalCode(employee.EmployeeID)} THEN 0 ELSE 1 END,
               a.AttendanceID DESC
    `);
  return { record: result.recordset[0] || null, shift };
}

async function getManualDayRecords(date) {
  const pool = await connectDB();
  const result = await pool.request()
    .input('date', sql.VarChar(10), String(date).slice(0, 10))
    .query(`
      SELECT
        a.AttendanceID,
        COALESCE(e.BioEmployeeID, a.BiometricCode) AS BiometricCode,
        FORMAT(a.LogDate, 'yyyy-MM-dd') AS LogDate,
        CONVERT(VARCHAR(5), a.TimeIn, 108) AS TimeIn,
        CONVERT(VARCHAR(5), a.TimeOut, 108) AS TimeOut,
        a.Status, a.TotalHours, a.LateMinutes, a.EarlyLeaveMinutes, a.PenaltyHours,
        e.EmployeeID, e.FullName AS EmployeeName, e.Department, e.Gender, e.BranchID
      FROM Attendance a
      LEFT JOIN Employees e ON ${ATTENDANCE_EMPLOYEE_JOIN}
      WHERE CAST(a.LogDate AS DATE) = CAST(@date AS DATE)
      ORDER BY e.FullName
    `);
  return result.recordset;
}

async function fetchAttendanceById(makeRequest, id) {
  const result = await makeRequest()
    .input('id', sql.Int, id)
    .query(`
      SELECT
        AttendanceID, BiometricCode,
        FORMAT(LogDate, 'yyyy-MM-dd') AS LogDate,
        CONVERT(VARCHAR(8), TimeIn, 108) AS TimeIn,
        CONVERT(VARCHAR(8), TimeOut, 108) AS TimeOut,
        Status, TotalHours, LateMinutes, EarlyLeaveMinutes, PenaltyHours
      FROM Attendance
      WHERE AttendanceID = @id
    `);
  return result.recordset[0] || null;
}

async function upsertManualAttendance({
  employeeId = null, biometricCode = null, branchId = null, logDate,
  timeIn = null, timeOut = null, status = null, editReason = null,
  attendanceId = null,
} = {}, username) {
  const dateStr = String(logDate).slice(0, 10);

  const pool = await connectDB();
  const tx = new sql.Transaction(pool);
  await tx.begin();
  const mk = () => tx.request();
  try {
    // الموظف بمعرفه، أو بكوده داخل فرع، أو بكود وحيد في كل الفروع
    const employee = await resolveEmployeeIdentity(pool, { employeeId, biometricCode, branchId });
    const code = employee.BioEmployeeID;
    const codes = await attendanceCodes(pool, employee);

    const shift = await fetchShiftWindow(mk, employee.EmployeeID, dateStr);
    const computed = computeManualValues({
      timeIn, timeOut, status,
      shiftStart: shift.StartTime, shiftEnd: shift.EndTime,
    });

    let existing = null;
    if (attendanceId != null && Number(attendanceId) > 0) {
      existing = await fetchAttendanceById(mk, Number(attendanceId));
    } else {
      const existingResult = await mk()
        .input('logDate', sql.VarChar(10), dateStr)
        .query(`
          SELECT
            AttendanceID, BiometricCode,
            FORMAT(LogDate, 'yyyy-MM-dd') AS LogDate,
            CONVERT(VARCHAR(8), TimeIn, 108) AS TimeIn,
            CONVERT(VARCHAR(8), TimeOut, 108) AS TimeOut,
            Status, TotalHours, LateMinutes, EarlyLeaveMinutes, PenaltyHours
          FROM Attendance
          WHERE BiometricCode IN (${inList(codes)})
            AND CAST(LogDate AS DATE) = CAST(@logDate AS DATE)
          ORDER BY CASE WHEN BiometricCode = ${internalCode(employee.EmployeeID)} THEN 0 ELSE 1 END,
                   AttendanceID DESC
        `);
      existing = existingResult.recordset[0] || null;
    }

    const oldData = oldDataOf(existing);
    let attendanceIdOut;
    let isNew;

    if (existing) {
      attendanceIdOut = existing.AttendanceID;
      isNew = false;
      await mk()
        .input('id', sql.Int, attendanceIdOut)
        .input('internalCode', sql.Int, internalCode(employee.EmployeeID))
        .input('timeIn', sql.VarChar(8), toTimeParam(computed.timeIn))
        .input('timeOut', sql.VarChar(8), toTimeParam(computed.timeOut))
        .input('status', sql.NVarChar(30), computed.status)
        .input('totalHours', sql.Decimal(5, 2), computed.totalHours)
        .input('lateMinutes', sql.Int, computed.lateMinutes)
        .input('earlyLeaveMinutes', sql.Int, computed.earlyLeaveMinutes)
        .input('penaltyHours', sql.Decimal(5, 2), computed.penaltyHours)
        .query(`
          UPDATE Attendance
          SET BiometricCode = @internalCode,
              TimeIn = CAST(@timeIn AS TIME),
              TimeOut = CAST(@timeOut AS TIME),
              Status = @status,
              TotalHours = @totalHours,
              LateMinutes = @lateMinutes,
              EarlyLeaveMinutes = @earlyLeaveMinutes,
              PenaltyHours = @penaltyHours
          WHERE AttendanceID = @id
        `);
      await insertManualAudit(mk, 'Update', attendanceIdOut, username, oldData, {
        TimeIn: computed.timeIn, TimeOut: computed.timeOut, Status: computed.status,
        TotalHours: computed.totalHours, LateMinutes: computed.lateMinutes,
        EarlyLeaveMinutes: computed.earlyLeaveMinutes, PenaltyHours: computed.penaltyHours,
        EditReason: editReason, Source: 'ManualDailyEntry',
      });
    } else {
      const insertResult = await mk()
        .input('biometricCode', sql.Int, internalCode(employee.EmployeeID))
        .input('logDate', sql.VarChar(10), dateStr)
        .input('timeIn', sql.VarChar(8), toTimeParam(computed.timeIn))
        .input('timeOut', sql.VarChar(8), toTimeParam(computed.timeOut))
        .input('status', sql.NVarChar(30), computed.status)
        .input('totalHours', sql.Decimal(5, 2), computed.totalHours)
        .input('lateMinutes', sql.Int, computed.lateMinutes)
        .input('earlyLeaveMinutes', sql.Int, computed.earlyLeaveMinutes)
        .input('penaltyHours', sql.Decimal(5, 2), computed.penaltyHours)
        .query(`
          INSERT INTO Attendance (BiometricCode, LogDate, TimeIn, TimeOut, Status, TotalHours, LateMinutes, EarlyLeaveMinutes, PenaltyHours)
          OUTPUT INSERTED.AttendanceID
          VALUES (@biometricCode, CAST(@logDate AS DATE), CAST(@timeIn AS TIME), CAST(@timeOut AS TIME), @status, @totalHours, @lateMinutes, @earlyLeaveMinutes, @penaltyHours)
        `);
      attendanceIdOut = insertResult.recordset[0].AttendanceID;
      isNew = true;
      await insertManualAudit(mk, 'Insert', attendanceIdOut, username, null, {
        TimeIn: computed.timeIn, TimeOut: computed.timeOut, Status: computed.status,
        TotalHours: computed.totalHours, LateMinutes: computed.lateMinutes,
        EarlyLeaveMinutes: computed.earlyLeaveMinutes, PenaltyHours: computed.penaltyHours,
        EditReason: editReason, Source: 'ManualDailyEntry',
      });
    }

    await tx.commit();
    const record = {
      AttendanceID: attendanceIdOut,
      EmployeeID: employee.EmployeeID,
      BranchID: employee.BranchID ?? null,
      BiometricCode: code,
      LogDate: dateStr,
      TimeIn: computed.timeIn,
      TimeOut: computed.timeOut,
      Status: computed.status,
      TotalHours: computed.totalHours,
      LateMinutes: computed.lateMinutes,
      EarlyLeaveMinutes: computed.earlyLeaveMinutes,
      PenaltyHours: computed.penaltyHours,
    };
    return { attendanceId: attendanceIdOut, isNew, record };
  } catch (err) {
    try { await tx.rollback(); } catch (_) {}
    throw err;
  }
}

async function updateManualAttendance(id, { timeIn = null, timeOut = null, status = null, editReason = null } = {}, username) {
  const attendanceId = Number(id);
  const pool = await connectDB();
  const tx = new sql.Transaction(pool);
  await tx.begin();
  const mk = () => tx.request();
  try {
    const existing = await fetchAttendanceById(mk, attendanceId);
    if (!existing) throw manualError('سجل الحضور غير موجود.', 404);

    let shift = { StartTime: null, EndTime: null };
    // صاحب الصف: من مفتاحه الداخلي، أو من كوده القديم إن كان وحيدًا.
    // الملتبس يُعدَّل صفه نفسه بمعرفه دون نسبة لموظف مخمَّن.
    let employee = null;
    const ownerId = employeeIdFromInternalCode(existing.BiometricCode);
    try {
      employee = ownerId
        ? await fetchEmployeeIdentity(pool, ownerId)
        : await getEmployeeByBioCode(existing.BiometricCode);
    } catch (_) { employee = null; }
    if (employee) {
      shift = await fetchShiftWindow(mk, employee.EmployeeID, existing.LogDate);
    }
    const computed = computeManualValues({
      timeIn, timeOut, status,
      shiftStart: shift.StartTime, shiftEnd: shift.EndTime,
    });
    const oldData = oldDataOf(existing);

    await mk()
      .input('id', sql.Int, attendanceId)
      .input('internalCode', sql.Int,
        employee ? internalCode(employee.EmployeeID) : existing.BiometricCode)
      .input('timeIn', sql.VarChar(8), toTimeParam(computed.timeIn))
      .input('timeOut', sql.VarChar(8), toTimeParam(computed.timeOut))
      .input('status', sql.NVarChar(30), computed.status)
      .input('totalHours', sql.Decimal(5, 2), computed.totalHours)
      .input('lateMinutes', sql.Int, computed.lateMinutes)
      .input('earlyLeaveMinutes', sql.Int, computed.earlyLeaveMinutes)
      .input('penaltyHours', sql.Decimal(5, 2), computed.penaltyHours)
      .query(`
        UPDATE Attendance
        SET BiometricCode = @internalCode,
            TimeIn = CAST(@timeIn AS TIME),
            TimeOut = CAST(@timeOut AS TIME),
            Status = @status,
            TotalHours = @totalHours,
            LateMinutes = @lateMinutes,
            EarlyLeaveMinutes = @earlyLeaveMinutes,
            PenaltyHours = @penaltyHours
        WHERE AttendanceID = @id
      `);
    await insertManualAudit(mk, 'Update', attendanceId, username, oldData, {
      TimeIn: computed.timeIn, TimeOut: computed.timeOut, Status: computed.status,
      TotalHours: computed.totalHours, EditReason: editReason,
    });
    await tx.commit();
    return {
      AttendanceID: attendanceId,
      EmployeeID: employee?.EmployeeID ?? null,
      BranchID: employee?.BranchID ?? null,
      BiometricCode: employee?.BioEmployeeID ?? existing.BiometricCode,
      LogDate: existing.LogDate,
      TimeIn: computed.timeIn,
      TimeOut: computed.timeOut,
      Status: computed.status,
      TotalHours: computed.totalHours,
      LateMinutes: computed.lateMinutes,
      EarlyLeaveMinutes: computed.earlyLeaveMinutes,
      PenaltyHours: computed.penaltyHours,
    };
  } catch (err) {
    try { await tx.rollback(); } catch (_) {}
    throw err;
  }
}

async function deleteManualAttendance(id, username) {
  const attendanceId = Number(id);
  const pool = await connectDB();
  const tx = new sql.Transaction(pool);
  await tx.begin();
  const mk = () => tx.request();
  try {
    const existing = await fetchAttendanceById(mk, attendanceId);
    if (!existing) throw manualError('سجل الحضور غير موجود.', 404);
    const oldData = oldDataOf(existing);
    await mk()
      .input('id', sql.Int, attendanceId)
      .query(`DELETE FROM Attendance WHERE AttendanceID = @id`);
    await insertManualAudit(mk, 'Delete', attendanceId, username, oldData, null);
    await tx.commit();
    return { attendanceId };
  } catch (err) {
    try { await tx.rollback(); } catch (_) {}
    throw err;
  }
}

module.exports = {
  logBiometric,
  getTodayAttendance,
  checkIn,
  checkOut,
  getBioCodeByUserId,
  getEmployeeIdentityByUserId,
  resolveEmployeeIdentity,
  getAttendanceByEmployee,
  getAttendanceByDate,
  getMonthlyAttendanceSummary,
  getBiometricLogs,
  getDailyExemptions,
  createExemption,
  updateExemption,
  deleteLinkedExemptionAttendance,
  getExemptionById,
  setExemptionDecision,
  applyExemptionAttendance,
  inferExemptionStatus,
  classifyExemptionReason,
  getCalendar,
  getEmployeeNameByUserId,
  getAllExemptions,
  deleteExemption,
  getEmployeeForExemption,
  getEmployeeByBioCode,
  getOwnEmployeeForUser,
  findDuplicateExemption,
  getCurrentShiftOffDays,
  getExemptionManagerUsernames,
  getActiveLocations,
  getEmployeeStatistics,
  getAdvancedReport,
  getManualAttendance,
  saveManualAttendance,
  computeManualValues,
  getRawBiometricLogs,
  countTodayRawLogs,
  getManualEmployeeById,
  getManualRecord,
  getManualDayRecords,
  upsertManualAttendance,
  updateManualAttendance,
  deleteManualAttendance
};