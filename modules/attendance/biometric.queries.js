// ══════════════════════════════════════════════════════════════
// معالجة البصمة والتقرير الشهري و«حضوري/إعفاءاتي» (Module K)
// مرآة AttendanceService في ويب 301b3e9: ImportBiometricLogsAsync
// وPreviewBiometricProcessAsync وProcessDayCoreAsync و
// GetAttendanceReportAsync وGetMyAttendanceAsync. المعفي نهائيًا
// من البصمة (IsPermanentlyExempt) خارج المعالجة من مصدرها.
// التعديل اليدوي لا يُدهس إلا بطلب صريح (includeManual)، وشهر
// له مسير رواتب يقف حتى تأكيد صريح (payrollConfirmed).
// ══════════════════════════════════════════════════════════════
const { sql, connectDB } = require('../../core/database');
const attendanceQueries = require('./attendance.queries');
const {
  parseBiometricFile, dedupeBiometricRows, normalizeProcessRange,
  eachDate, computePunchRecord, coverageStatus, parseLogDate,
} = require('./biometric-processing');
const {
  internalCode, deviceCodeOf, resolveDeviceCode, attributePunch,
  attributeAttendanceRow, loadEmployeeCodeIndex, loadAllEmployeesIndex,
  ensureBiometricIdentityReady,
} = require('./biometric-identity');

function hrError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function todayCairo() {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: process.env.APP_TIMEZONE || 'Africa/Cairo',
      year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(new Date()).map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
}

async function insertAudit(makeRequest, table, action, key, username, newData) {
  try {
    await makeRequest()
      .input('table', sql.NVarChar(128), table)
      .input('action', sql.NVarChar(100), action)
      .input('key', sql.NVarChar(200), String(key))
      .input('username', sql.NVarChar(100), username)
      .input('newData', sql.NVarChar(sql.MAX), JSON.stringify(newData))
      .query(`
        INSERT INTO [dbo].[Audit_Log]
          (TableName, ActionType, PrimaryKeyValue, OldData, NewData,
           ActionDate, LoginName, AppName, AccessUserName)
        VALUES (@table, @action, @key, NULL, @newData,
                GETDATE(), @username, N'COCOBOLO Flutter', @username)
      `);
  } catch (_) { /* التدقيق لا يُسقط العملية نفسها */ }
}

// الموظفون المتتبعون بالبصمة: نشط + كود بصمة + غير معفى نهائيًا
async function loadTrackedEmployees(pool, employeeId = null) {
  const request = pool.request();
  let where = `(Status = N'نشط' OR Status = 'Active')
    AND BioEmployeeID IS NOT NULL AND ISNULL(IsPermanentlyExempt, 0) <> 1`;
  if (employeeId) {
    request.input('employeeId', sql.Int, employeeId);
    where += ' AND EmployeeID = @employeeId';
  }
  const result = await request.query(`
    SELECT EmployeeID, BioEmployeeID, FullName, Department, BranchID
    FROM Employees WHERE ${where}
    ORDER BY FullName
  `);
  if (employeeId && result.recordset.length === 0) {
    const exempt = await pool.request()
      .input('employeeId', sql.Int, employeeId)
      .query(`SELECT EmployeeID FROM Employees
              WHERE EmployeeID = @employeeId AND IsPermanentlyExempt = 1`);
    if (exempt.recordset.length > 0) {
      throw hrError('الموظف معفى من البصمة نهائيًا — لا تتم معالجة حضور له من البصمة.');
    }
    throw hrError('الموظف غير موجود، أو غير نشط، أو غير مربوط بكود بصمة.', 404);
  }
  return result.recordset;
}

async function isPayrollMonthLocked(pool, month, employeeId = null) {
  const request = pool.request().input('month', sql.Char(7), month);
  let employeeWhere = '';
  if (employeeId) {
    request.input('employeeId', sql.Int, employeeId);
    employeeWhere = ' AND EmployeeID = @employeeId';
  }
  const payrolls = await request.query(`
    SELECT TOP 1 PayrollID FROM Payroll
    WHERE PayrollMonth = @month${employeeWhere}
      AND (PaymentStatus IS NULL OR PaymentStatus NOT IN (N'ملغي', N'مرفوض'))
  `);
  if (payrolls.recordset.length > 0) return true;
  if (employeeId) return false;
  const runs = await pool.request()
    .input('month', sql.Char(7), month)
    .query(`SELECT TOP 1 RunID FROM PayrollRuns
            WHERE PayrollMonth = @month AND Status NOT IN ('Cancelled', 'Rejected')`);
  return runs.recordset.length > 0;
}

async function lockedPayrollMonths(pool, from, to, employeeId = null) {
  const months = [...new Set(eachDate(from, to).map((d) => d.slice(0, 7)))];
  const locked = [];
  for (const month of months) {
    if (await isPayrollMonthLocked(pool, month, employeeId)) locked.push(month);
  }
  return locked;
}

// معاينة المعالجة قبل التشغيل — PreviewBiometricProcessAsync
async function previewProcess({ from, to, employeeId = null }) {
  const range = normalizeProcessRange(from, to, todayCairo());
  if (!range.ok) return { ok: false, message: range.message };
  const pool = await connectDB();
  await ensureBiometricIdentityReady(pool);
  const employees = await loadTrackedEmployees(pool, employeeId);
  const locked = await lockedPayrollMonths(pool, range.from, range.to, employeeId);
  return {
    ok: true,
    from: range.from,
    to: range.to,
    dayCount: range.dayCount,
    employeeCount: employees.length,
    employeeName: employees.length === 1 && employeeId ? employees[0].FullName : null,
    lockedPayrollMonths: locked,
    needsPayrollConfirmation: locked.length > 0,
    message: locked.length === 0
      ? `المعاينة: ${range.dayCount} يوم، ${employees.length} موظف.`
      : `فيه مسير رواتب في: ${locked.join('، ')}. جداول الرواتب لن تتغير، لكن لازم تأكيد قبل المعالجة.`,
  };
}

// معالجة يوم واحد — ProcessDayCoreAsync. onlyEmployeeIds لمعالجة
// جزئية بعد استيراد موظفين محددين بلا تغطية يومية لباقي الموظفين.
// البصمات تُنسب بمعرف الموظف، أو بفرعها وكودها إن كان وحيدًا في
// الفرع، أو بكود وحيد في كل الفروع إن غاب الفرع؛ الملتبسة لا
// تُعالج لموظف مخمَّن. صف الحضور يُكتب بالمفتاح الداخلي للموظف.
async function processDay({
  date, employeeId = null, includeManual = false, generateCoverage = true,
  payrollConfirmed = false, onlyEmployeeIds = null, onlyBioCodes = null, username,
}) {
  const day = parseLogDate(date);
  const result = {
    date: day, success: false, needsPayrollConfirmation: false,
    punchUpdated: 0, coverageCreated: 0, coverageUpdated: 0, manualSkipped: 0,
    message: '',
  };
  if (!day) { result.message = 'التاريخ غير صحيح.'; return result; }
  if (day > todayCairo()) { result.message = 'لا يمكن معالجة تاريخ في المستقبل.'; return result; }

  const pool = await connectDB();
  await ensureBiometricIdentityReady(pool);
  const month = day.slice(0, 7);
  if (!payrollConfirmed && await isPayrollMonthLocked(pool, month, employeeId)) {
    result.needsPayrollConfirmation = true;
    result.message = `شهر ${month} له مسير رواتب. المعالجة تقف لحد التأكيد، وجداول الرواتب لم تتغير.`;
    return result;
  }

  let employees = await loadTrackedEmployees(pool, employeeId);
  if (onlyEmployeeIds && onlyEmployeeIds.length > 0) {
    const set = new Set(onlyEmployeeIds.map(Number));
    employees = employees.filter((e) => set.has(Number(e.EmployeeID)));
  } else if (onlyBioCodes && onlyBioCodes.length > 0) {
    // توافق قديم: أصحاب الأكواد أنفسهم، وكلٌّ يُعالج ببصماته هو فقط
    const set = new Set(onlyBioCodes.map(Number));
    employees = employees.filter((e) => set.has(Number(e.BioEmployeeID)));
  }
  if (employees.length === 0) {
    result.success = true;
    result.message = 'لا يوجد موظفون مرتبطون بالبصمة في هذا النطاق.';
    return result;
  }
  const employeeIds = employees.map((e) => Number(e.EmployeeID));
  const trackedById = new Map(employees.map((e) => [Number(e.EmployeeID), e]));
  const deviceCodes = [...new Set(employees.map((e) => Number(e.BioEmployeeID)))];
  const internalCodes = employeeIds.map((id) => internalCode(id));
  const index = await loadAllEmployeesIndex(pool);

  const logsRes = await pool.request()
    .input('date', sql.Date, day)
    .query(`
      SELECT BiometricLogID, BiometricCode, DeviceBiometricCode,
             EmployeeID, BranchID,
             FORMAT(CAST(LogTime AS DATETIME), 'HH:mm:ss') AS LogTime
      FROM BiometricLog
      WHERE CAST(LogDate AS DATE) = @date
        AND (EmployeeID IN (${employeeIds.join(',')})
             OR BiometricCode IN (${[...internalCodes, ...deviceCodes].join(',')})
             OR DeviceBiometricCode IN (${deviceCodes.join(',')}))
      ORDER BY LogTime
    `);
  const logsByEmployee = new Map();
  for (const log of logsRes.recordset) {
    const owner = attributePunch(log, index);
    if (!owner || !trackedById.has(Number(owner.EmployeeID))) continue;
    const id = Number(owner.EmployeeID);
    if (!logsByEmployee.has(id)) logsByEmployee.set(id, []);
    logsByEmployee.get(id).push(log.LogTime);
  }

  const shiftsRes = await pool.request()
    .input('date', sql.Date, day)
    .query(`
      SELECT EmployeeID, BiometricCode,
             FORMAT(CAST(StartTime AS DATETIME), 'HH:mm:ss') AS StartTime,
             FORMAT(CAST(EndTime AS DATETIME), 'HH:mm:ss') AS EndTime,
             OffDay1, OffDay2, EffectiveFrom
      FROM EmployeeShifts
      WHERE (EmployeeID IN (${employeeIds.join(',')})
             OR (EmployeeID IS NULL AND BiometricCode IN (${deviceCodes.join(',')})))
        AND CAST(EffectiveFrom AS DATE) <= @date
        AND (EffectiveTo IS NULL OR CAST(EffectiveTo AS DATE) >= @date)
      ORDER BY EffectiveFrom DESC
    `);
  const shiftByEmployee = new Map();
  for (const shift of shiftsRes.recordset) {
    let ownerId = shift.EmployeeID != null ? Number(shift.EmployeeID) : null;
    if (!ownerId) {
      const candidates = index.byCode.get(Number(shift.BiometricCode)) || [];
      if (candidates.length === 1) ownerId = Number(candidates[0].EmployeeID);
    }
    if (ownerId && trackedById.has(ownerId) && !shiftByEmployee.has(ownerId)) {
      shiftByEmployee.set(ownerId, shift);
    }
  }

  const exemptionsRes = await pool.request()
    .input('date', sql.Date, day)
    .query(`
      SELECT ExemptionID, BioEmployeeID, EmployeeID, ExemptionDate, ReasonCode,
             Description, IsFullDay, Hours, IsDeducted, Notes, Status, ApprovedBy
      FROM DailyExemptions
      WHERE CAST(ExemptionDate AS DATE) = @date
        AND (EmployeeID IN (${employeeIds.join(',')})
             OR (EmployeeID IS NULL AND BioEmployeeID IN (${deviceCodes.join(',')})))
    `);
  const approvedExemptions = [];
  for (const exemption of exemptionsRes.recordset) {
    if (attendanceQueries.inferExemptionStatus(exemption) !== 'Approved') continue;
    let ownerId = exemption.EmployeeID != null ? Number(exemption.EmployeeID) : null;
    if (!ownerId) {
      const candidates = index.byCode.get(Number(exemption.BioEmployeeID)) || [];
      if (candidates.length === 1) ownerId = Number(candidates[0].EmployeeID);
    }
    if (ownerId && trackedById.has(ownerId)) {
      approvedExemptions.push({ ...exemption, EmployeeID: ownerId });
    }
  }
  const exemptionEmployeeIds = new Set(approvedExemptions.map((x) => Number(x.EmployeeID)));

  const existingRes = await pool.request()
    .input('date', sql.Date, day)
    .query(`
      SELECT AttendanceID, BiometricCode, Status FROM Attendance
      WHERE CAST(LogDate AS DATE) = @date
        AND BiometricCode IN (${[...internalCodes, ...deviceCodes].join(',')})
    `);
  const existingByEmployee = new Map();
  const sortedExisting = [...existingRes.recordset].sort((a, b) => {
    const ai = Number(a.BiometricCode) > 10000000 ? 0 : 1;
    const bi = Number(b.BiometricCode) > 10000000 ? 0 : 1;
    return ai - bi;
  });
  for (const row of sortedExisting) {
    const owner = attributeAttendanceRow(row, index);
    if (!owner || !trackedById.has(Number(owner.EmployeeID))) continue;
    const id = Number(owner.EmployeeID);
    if (!existingByEmployee.has(id)) existingByEmployee.set(id, row);
  }

  // سجلات عُدّلت يدويًا (تدقيق Attendance Insert/Update) لا تُدهس
  let manualIds = new Set();
  if (!includeManual && existingRes.recordset.length > 0) {
    const keys = existingRes.recordset.map((r) => `'${r.AttendanceID}'`).join(',');
    try {
      const auditRes = await pool.request().query(`
        SELECT PrimaryKeyValue FROM [dbo].[Audit_Log]
        WHERE TableName = 'Attendance' AND PrimaryKeyValue IN (${keys})
          AND ActionType IN ('Update', 'Insert')
      `);
      manualIds = new Set(auditRes.recordset.map((r) => Number(r.PrimaryKeyValue)));
    } catch (_) { manualIds = new Set(); }
  }
  const isManual = (id) => {
    const existing = existingByEmployee.get(Number(id));
    return existing && manualIds.has(Number(existing.AttendanceID));
  };

  async function writeAttendance(employee, values) {
    const existing = existingByEmployee.get(Number(employee.EmployeeID));
    if (existing) {
      await pool.request()
        .input('id', sql.Int, existing.AttendanceID)
        .input('code', sql.Int, internalCode(employee.EmployeeID))
        .input('timeIn', sql.VarChar(8), values.timeIn)
        .input('timeOut', sql.VarChar(8), values.timeOut)
        .input('totalHours', sql.Decimal(9, 2), values.totalHours)
        .input('late', sql.Int, values.lateMinutes)
        .input('early', sql.Int, values.earlyLeaveMinutes)
        .input('penalty', sql.Decimal(9, 2), values.penaltyHours)
        .input('status', sql.NVarChar(50), values.status)
        .query(`
          UPDATE Attendance
          SET BiometricCode = @code,
              TimeIn = CAST(@timeIn AS TIME), TimeOut = CAST(@timeOut AS TIME),
              TotalHours = @totalHours, LateMinutes = @late,
              EarlyLeaveMinutes = @early, PenaltyHours = @penalty,
              Status = @status
          WHERE AttendanceID = @id
        `);
    } else {
      await pool.request()
        .input('code', sql.Int, internalCode(employee.EmployeeID))
        .input('date', sql.Date, day)
        .input('timeIn', sql.VarChar(8), values.timeIn)
        .input('timeOut', sql.VarChar(8), values.timeOut)
        .input('totalHours', sql.Decimal(9, 2), values.totalHours)
        .input('late', sql.Int, values.lateMinutes)
        .input('early', sql.Int, values.earlyLeaveMinutes)
        .input('penalty', sql.Decimal(9, 2), values.penaltyHours)
        .input('status', sql.NVarChar(50), values.status)
        .query(`
          INSERT INTO Attendance
            (BiometricCode, LogDate, TimeIn, TimeOut, TotalHours,
             LateMinutes, EarlyLeaveMinutes, PenaltyHours, Status)
          VALUES (@code, @date, CAST(@timeIn AS TIME), CAST(@timeOut AS TIME),
                  @totalHours, @late, @early, @penalty, @status)
        `);
    }
  }

  const punched = new Set();
  for (const [id, times] of logsByEmployee) {
    if (isManual(id)) {
      result.manualSkipped++;
      punched.add(id);
      continue;
    }
    const employee = trackedById.get(id);
    const record = computePunchRecord(times, shiftByEmployee.get(id));
    if (!record) continue;
    await writeAttendance(employee, { ...record, penaltyHours: 0 });
    result.punchUpdated++;
    punched.add(id);
  }

  if (generateCoverage) {
    const holidayRes = await pool.request()
      .input('date', sql.Date, day)
      .query(`SELECT TOP 1 CalendarDate FROM Calendar
              WHERE CAST(CalendarDate AS DATE) = @date AND IsHoliday = 1`);
    const isHoliday = holidayRes.recordset.length > 0;

    for (const employee of employees) {
      const id = Number(employee.EmployeeID);
      if (punched.has(id)) continue;
      if (isManual(id)) { result.manualSkipped++; continue; }
      const existing = existingByEmployee.get(id);
      if (existing && exemptionEmployeeIds.has(id)
        && ['مأمورية', 'إذن', 'خروج مبكر'].includes(existing.Status)) {
        continue;
      }
      const shift = shiftByEmployee.get(id);
      const status = coverageStatus(day, {
        isHoliday, offDay1: shift?.OffDay1, offDay2: shift?.OffDay2,
      });
      await writeAttendance(employee, {
        timeIn: null, timeOut: null, totalHours: null,
        lateMinutes: 0, earlyLeaveMinutes: 0, penaltyHours: 0, status,
      });
      if (existing) result.coverageUpdated++;
      else result.coverageCreated++;
    }
  }

  for (const exemption of approvedExemptions) {
    if (isManual(Number(exemption.EmployeeID))) continue;
    await attendanceQueries.applyExemptionAttendance(exemption);
  }

  await insertAudit(() => pool.request(), 'Attendance', 'Process', day, username, {
    punchUpdated: result.punchUpdated,
    coverageCreated: result.coverageCreated,
    coverageUpdated: result.coverageUpdated,
    manualSkipped: result.manualSkipped,
    employeeId, date: day,
  });

  result.success = true;
  result.message = `تمت معالجة ${day.replace(/-/g, '/')}: ${result.punchUpdated} من البصمة، `
    + `${result.coverageCreated} سجل جديد، ${result.coverageUpdated} محدّث (غياب/راحة/إجازة)`
    + (result.manualSkipped > 0 ? `، وتخطي ${result.manualSkipped} تعديل يدوي` : '');
  return result;
}

// تشغيل فترة كاملة يومًا يومًا بعد معاينتها
async function processRange({
  from, to, employeeId = null, includeManual = false,
  payrollConfirmed = false, username,
}) {
  const range = normalizeProcessRange(from, to, todayCairo());
  if (!range.ok) throw hrError(range.message);
  const days = [];
  for (const date of eachDate(range.from, range.to)) {
    const day = await processDay({
      date, employeeId, includeManual, generateCoverage: true,
      payrollConfirmed, username,
    });
    days.push(day);
    if (day.needsPayrollConfirmation) break;
  }
  const totals = days.reduce((acc, d) => {
    acc.punchUpdated += d.punchUpdated;
    acc.coverageCreated += d.coverageCreated;
    acc.coverageUpdated += d.coverageUpdated;
    acc.manualSkipped += d.manualSkipped;
    return acc;
  }, { punchUpdated: 0, coverageCreated: 0, coverageUpdated: 0, manualSkipped: 0 });
  return {
    success: days.every((d) => d.success),
    needsPayrollConfirmation: days.some((d) => d.needsPayrollConfirmation),
    from: range.from, to: range.to, dayCount: range.dayCount,
    days, totals,
    message: days.find((d) => d.needsPayrollConfirmation)?.message
      || `تمت معالجة ${days.length} يوم: ${totals.punchUpdated} من البصمة، `
        + `${totals.coverageCreated} سجل جديد، ${totals.coverageUpdated} محدّث`,
  };
}

// استيراد ملف بصمة: الفرع جزء من هوية كل بصمة. بفرع مختار يُحسم
// الكود داخل الفرع فقط، وبلا فرع لا يُحسم إلا كود وحيد في كل
// الفروع. غير المحسومة تُحفظ غير مرتبطة بحالتها وسببها بالعربية
// لمراجعتها، ولا تُنسب لموظف مخمَّن. المرتبطة تحمل الموظف والفرع
// وكود الجهاز ومفتاحها الداخلي.
async function importBiometricFile({
  buffer, fileName, specificBiometricCode = null, branchId = null,
  specificEmployeeId = null,
  processAfterImport = true, generateDailyCoverage = false, username,
}) {
  const pool = await connectDB();
  await ensureBiometricIdentityReady(pool);

  let specificEmployee = null;
  if (specificEmployeeId) {
    const empRes = await pool.request()
      .input('employeeId', sql.Int, Number(specificEmployeeId))
      .query(`SELECT EmployeeID, BioEmployeeID, FullName, Department, BranchID
              FROM Employees WHERE EmployeeID = @employeeId`);
    specificEmployee = empRes.recordset[0] || null;
    if (!specificEmployee) throw hrError('الموظف المحدد غير موجود.', 404);
    if (!specificEmployee.BioEmployeeID) throw hrError('الموظف المحدد ليس لديه كود بصمة.', 400);
    specificBiometricCode = Number(specificEmployee.BioEmployeeID);
    branchId = specificEmployee.BranchID ?? branchId;
  }
  const chosenBranchId = branchId != null && branchId !== '' ? Number(branchId) : null;

  const rows = parseBiometricFile(buffer, fileName, { specificBiometricCode });
  const result = {
    totalRows: rows.length, importedCount: 0, linkedCount: 0,
    unlinkedCount: 0, ambiguousCount: 0, skippedCount: 0,
    errorCount: 0, importedDates: [], warnings: [], errors: [],
    branchId: chosenBranchId,
  };
  if (rows.length === 0) {
    result.warnings.push('لم يتم العثور على أي صفوف صالحة داخل الملف.');
    return result;
  }
  const { unique, duplicateCount } = dedupeBiometricRows(rows);
  result.skippedCount += duplicateCount;
  if (duplicateCount > 0) result.warnings.push('تم تجاهل بعض الصفوف المكررة داخل الملف نفسه.');

  const allCodes = [...new Set(unique.map((r) => r.biometricCode))];
  const index = await loadEmployeeCodeIndex(pool, allCodes);
  const prepared = unique.map((row) => {
    const resolved = specificEmployee
      ? { status: 'Linked', employee: specificEmployee, importError: null }
      : resolveDeviceCode(index, row.biometricCode, chosenBranchId);
    return {
      row,
      status: resolved.status,
      employee: resolved.employee || null,
      branchId: resolved.employee
        ? (resolved.employee.BranchID ?? chosenBranchId)
        : chosenBranchId,
      importError: resolved.importError || null,
    };
  });

  const dates = prepared.map((x) => x.row.logDate).sort();
  const linkedIds = [...new Set(prepared.filter((x) => x.employee)
    .map((x) => Number(x.employee.EmployeeID)))];
  const internalCodes = linkedIds.map((id) => internalCode(id));
  const existingRes = await pool.request()
    .input('minDate', sql.Date, dates[0])
    .input('maxDate', sql.Date, dates[dates.length - 1])
    .query(`
      SELECT BiometricCode, DeviceBiometricCode, EmployeeID, BranchID,
             FORMAT(LogDate, 'yyyy-MM-dd') AS LogDate,
             FORMAT(CAST(LogTime AS DATETIME), 'HH:mm:ss') AS LogTime
      FROM BiometricLog
      WHERE CAST(LogDate AS DATE) BETWEEN @minDate AND @maxDate
        AND (DeviceBiometricCode IN (${allCodes.join(',')})
             OR BiometricCode IN (${[...allCodes, ...internalCodes].join(',')})
             ${linkedIds.length ? `OR EmployeeID IN (${linkedIds.join(',')})` : ''})
    `);
  const existingRows = existingRes.recordset;
  const isSamePunch = (item, existing) => {
    if (existing.LogDate !== item.row.logDate || existing.LogTime !== item.row.logTime) return false;
    const existingDevice = deviceCodeOf(existing);
    if (item.employee) {
      if (Number(existing.EmployeeID) === Number(item.employee.EmployeeID)) return true;
      if (Number(existing.BiometricCode) === internalCode(item.employee.EmployeeID)) return true;
    }
    if (existingDevice !== item.row.biometricCode) return false;
    if (existing.BranchID != null && item.branchId != null) {
      return Number(existing.BranchID) === Number(item.branchId);
    }
    if (existing.BranchID == null && item.branchId == null && existing.EmployeeID == null) {
      return true;
    }
    // قديمة بلا فرع وكود وحيد في كل الفروع هي البصمة نفسها
    if (existing.BranchID == null && existing.EmployeeID == null) {
      return (index.byCode.get(item.row.biometricCode) || []).length === 1;
    }
    return false;
  };

  const inserted = [];
  for (const item of prepared) {
    if (existingRows.some((existing) => isSamePunch(item, existing))) {
      result.skippedCount++;
      continue;
    }
    try {
      await pool.request()
        .input('code', sql.Int, item.employee
          ? internalCode(item.employee.EmployeeID) : item.row.biometricCode)
        .input('date', sql.Date, item.row.logDate)
        .input('time', sql.VarChar(8), item.row.logTime)
        .input('deviceCode', sql.Int, item.row.biometricCode)
        .input('employeeId', sql.Int, item.employee?.EmployeeID ?? null)
        .input('branchId', sql.Int, item.branchId ?? null)
        .input('sourceFile', sql.NVarChar(260), fileName || null)
        .input('importedBy', sql.NVarChar(100), username || null)
        .input('importStatus', sql.NVarChar(30), item.status)
        .input('importError', sql.NVarChar(500), item.importError)
        .query(`
          INSERT INTO BiometricLog
            (BiometricCode, LogDate, LogTime, DeviceBiometricCode,
             EmployeeID, BranchID, SourceFile, ImportedBy, ImportedAt,
             ImportStatus, ImportError)
          VALUES (@code, @date, CAST(@time AS TIME), @deviceCode,
                  @employeeId, @branchId, @sourceFile, @importedBy,
                  GETDATE(), @importStatus, @importError)
        `);
    } catch (err) {
      // بصمة قائمة في الفرع نفسه بالتاريخ والوقت نفسيهما: تُتخطى
      if (err && (err.number === 2601 || err.number === 2627)) {
        result.skippedCount++;
        continue;
      }
      throw hrError('تعذر استيراد ملف البصمة. حاول مرة أخرى.', 500);
    }
    inserted.push(item);
    existingRows.push({
      BiometricCode: item.employee
        ? internalCode(item.employee.EmployeeID) : item.row.biometricCode,
      DeviceBiometricCode: item.row.biometricCode,
      EmployeeID: item.employee?.EmployeeID ?? null,
      BranchID: item.branchId ?? null,
      LogDate: item.row.logDate,
      LogTime: item.row.logTime,
    });
    if (item.status === 'Linked') result.linkedCount++;
    else if (item.status === 'Ambiguous') result.ambiguousCount++;
    else result.unlinkedCount++;
    if (item.status !== 'Linked' && result.errors.length < 20) {
      result.errors.push(
        `كود البصمة ${item.row.biometricCode} بتاريخ ${item.row.logDate.replace(/-/g, '/')} ${item.row.logTime}: ${item.importError}`,
      );
    }
  }
  result.importedCount = inserted.length;
  result.errorCount = result.unlinkedCount + result.ambiguousCount;
  result.importedDates = [...new Set(inserted.map((x) => x.row.logDate))].sort();
  if (result.ambiguousCount > 0) {
    result.warnings.push('بعض البصمات لم تُربط بموظف لأن كودها مكرر. اختر الفرع الصحيح أو اربط الكود بموظفه في فرعه ثم أعد الاستيراد.');
  }
  if (result.unlinkedCount > 0) {
    result.warnings.push('بعض البصمات لم تُربط بموظف لأن كودها غير معروف في الفرع المختار.');
  }

  if (processAfterImport && inserted.length > 0) {
    for (const date of result.importedDates) {
      const dayEmployeeIds = [...new Set(inserted
        .filter((x) => x.row.logDate === date && x.employee)
        .map((x) => Number(x.employee.EmployeeID)))];
      if (!generateDailyCoverage && dayEmployeeIds.length === 0) continue;
      const day = await processDay({
        date,
        includeManual: false,
        generateCoverage: generateDailyCoverage,
        payrollConfirmed: false,
        onlyEmployeeIds: generateDailyCoverage ? null : dayEmployeeIds,
        username,
      });
      if (!day.success) {
        result.warnings.push(generateDailyCoverage
          ? `تعذر معالجة تاريخ ${date.replace(/-/g, '/')}: ${day.message}`
          : day.message);
      }
    }
  }

  await insertAudit(() => pool.request(), 'BiometricLog', 'Import', fileName, username, {
    fileName, totalRows: result.totalRows, importedCount: result.importedCount,
    linkedCount: result.linkedCount, unlinkedCount: result.unlinkedCount,
    ambiguousCount: result.ambiguousCount,
    skippedCount: result.skippedCount, errorCount: result.errorCount,
    branchId: chosenBranchId,
    processAfterImport, generateDailyCoverage, specificBiometricCode,
  });
  return result;
}

// أيام عمل موظف في فترة: راحة الوردية السارية عند بدايتها أو
// الجمعة/السبت، منقوصًا منها عطلات Calendar (GetWorkingDaysAsync)
async function workingDaysFor(pool, employeeId, from, to, holidays) {
  const shiftRes = await pool.request()
    .input('employeeId', sql.Int, employeeId)
    .input('from', sql.Date, from)
    .query(`
      SELECT TOP 1 OffDay1, OffDay2 FROM EmployeeShifts
      WHERE EmployeeID = @employeeId
        AND CAST(EffectiveFrom AS DATE) <= @from
        AND (EffectiveTo IS NULL OR CAST(EffectiveTo AS DATE) >= @from)
      ORDER BY EffectiveFrom DESC
    `);
  const shift = shiftRes.recordset[0];
  let offDays = [shift?.OffDay1, shift?.OffDay2].filter((d) => d != null).map(Number);
  if (offDays.length === 0) offDays = [5, 6];
  return eachDate(from, to).filter((date) => {
    const day = new Date(`${date}T00:00:00Z`).getUTCDay();
    return !offDays.includes(day) && !holidays.has(date);
  }).length;
}

// التقرير الشهري للحضور — GetAttendanceReportAsync بفلاتر
// الشهر/القسم/الفرع كما في AttendanceMonthlyReport.
async function getMonthlyAttendanceReport({ month, department = null, branchId = null }) {
  const from = `${month}-01`;
  const [year, mon] = month.split('-').map(Number);
  const to = `${year}-${String(mon).padStart(2, '0')}-${String(new Date(Date.UTC(year, mon, 0)).getUTCDate()).padStart(2, '0')}`;
  const pool = await connectDB();

  const request = pool.request();
  let where = `Status = N'نشط' AND BioEmployeeID IS NOT NULL`;
  if (department) {
    request.input('department', sql.NVarChar(200), department);
    where += ' AND Department = @department';
  }
  if (branchId !== null && branchId !== undefined && branchId !== '') {
    request.input('branchId', sql.Int, Number(branchId));
    where += Number(branchId) === 0
      ? ' AND BranchID IS NULL' : ' AND BranchID = @branchId';
  }
  const employeesRes = await request.query(`
    SELECT EmployeeID, FullName, Department, BioEmployeeID, BranchID
    FROM Employees WHERE ${where} ORDER BY FullName
  `);
  const employees = employeesRes.recordset;
  if (employees.length === 0) return { month, from, to, rows: [], totals: emptyTotals() };

  const deviceCodes = [...new Set(employees.map((e) => Number(e.BioEmployeeID)))];
  const internalCodes = employees.map((e) => internalCode(e.EmployeeID));
  const index = await loadAllEmployeesIndex(pool);
  const attendanceRes = await pool.request()
    .input('from', sql.Date, from)
    .input('to', sql.Date, to)
    .query(`
      SELECT BiometricCode, FORMAT(LogDate, 'yyyy-MM-dd') AS LogDate,
             FORMAT(CAST(TimeIn AS DATETIME), 'HH:mm:ss') AS TimeIn,
             Status, TotalHours, LateMinutes, EarlyLeaveMinutes, PenaltyHours
      FROM Attendance
      WHERE CAST(LogDate AS DATE) BETWEEN @from AND @to
        AND BiometricCode IN (${[...internalCodes, ...deviceCodes].join(',')})
    `);
  const holidaysRes = await pool.request()
    .input('from', sql.Date, from)
    .input('to', sql.Date, to)
    .query(`SELECT FORMAT(CalendarDate, 'yyyy-MM-dd') AS CalendarDate
            FROM Calendar
            WHERE IsHoliday = 1 AND CAST(CalendarDate AS DATE) BETWEEN @from AND @to`);
  const holidays = new Set(holidaysRes.recordset.map((r) => r.CalendarDate));

  // كل صف لموظفه وحده، ويوم واحد لا يُحسب مرتين إن وُجد صف داخلي
  // وصف قديم للموظف نفسه في اليوم نفسه (الداخلي مقدَّم).
  const byEmployeeDay = new Map();
  const listedIds = new Set(employees.map((e) => Number(e.EmployeeID)));
  for (const row of attendanceRes.recordset) {
    const owner = attributeAttendanceRow(row, index);
    if (!owner || !listedIds.has(Number(owner.EmployeeID))) continue;
    const id = Number(owner.EmployeeID);
    if (!byEmployeeDay.has(id)) byEmployeeDay.set(id, new Map());
    const days = byEmployeeDay.get(id);
    const current = days.get(row.LogDate);
    if (!current || Number(row.BiometricCode) > 10000000) days.set(row.LogDate, row);
  }
  const byEmployee = new Map(
    [...byEmployeeDay.entries()].map(([id, days]) => [id, [...days.values()]]),
  );

  const presentStatuses = ['حاضر', 'متأخر', 'مأمورية', 'خروج مبكر'];
  const rows = [];
  for (const employee of employees) {
    const records = byEmployee.get(Number(employee.EmployeeID)) || [];
    const workingDays = await workingDaysFor(pool, employee.EmployeeID, from, to, holidays);
    const presentDays = records.filter(
      (r) => r.TimeIn || presentStatuses.includes(r.Status),
    ).length;
    const explicitAbsence = records.filter((r) => r.Status === 'غائب').length;
    const absentDays = Math.max(explicitAbsence, workingDays - presentDays);
    rows.push({
      EmployeeID: employee.EmployeeID,
      BiometricCode: employee.BioEmployeeID,
      EmployeeName: employee.FullName,
      Department: employee.Department,
      BranchID: employee.BranchID ?? 0,
      WorkingDays: workingDays,
      PresentDays: presentDays,
      AbsentDays: absentDays,
      LateDays: records.filter((r) => r.Status === 'متأخر' || Number(r.LateMinutes || 0) > 0).length,
      EarlyLeaveDays: records.filter(
        (r) => r.Status === 'خروج مبكر' || Number(r.EarlyLeaveMinutes || 0) > 0,
      ).length,
      TotalHours: Math.round(records.reduce((s, r) => s + Number(r.TotalHours || 0), 0) * 10) / 10,
      RequiredHours: workingDays * 8,
      TotalLateMinutes: records.reduce((s, r) => s + Number(r.LateMinutes || 0), 0),
      TotalEarlyLeaveMinutes: records.reduce((s, r) => s + Number(r.EarlyLeaveMinutes || 0), 0),
      TotalPenaltyHours: Math.round(records.reduce((s, r) => s + Number(r.PenaltyHours || 0), 0) * 100) / 100,
      AttendancePercentage: workingDays > 0
        ? Math.round((presentDays / workingDays) * 1000) / 10 : 0,
    });
  }
  const totals = {
    employeeCount: rows.length,
    presentDays: rows.reduce((s, r) => s + r.PresentDays, 0),
    absentDays: rows.reduce((s, r) => s + r.AbsentDays, 0),
    lateMinutes: rows.reduce((s, r) => s + r.TotalLateMinutes, 0),
    averageAttendancePercentage: rows.length
      ? Math.round((rows.reduce((s, r) => s + r.AttendancePercentage, 0) / rows.length) * 10) / 10
      : 0,
  };
  return { month, from, to, rows, totals };
}

function emptyTotals() {
  return {
    employeeCount: 0, presentDays: 0, absentDays: 0,
    lateMinutes: 0, averageAttendancePercentage: 0,
  };
}

// «حضوري» — سجلات الموظف المرتبط بالحساب لشهر، مع إحصاءاته
// (GetMyAttendanceAsync + GetMyStatisticsAsync). الهوية من
// التوكن عند المستدعي؛ لا يُقبل موظف من الاستعلام.
async function getMyAttendance(employeeId, month) {
  const pool = await connectDB();
  const empRes = await pool.request()
    .input('employeeId', sql.Int, employeeId)
    .query(`SELECT EmployeeID, FullName, Department, BioEmployeeID, BranchID
            FROM Employees WHERE EmployeeID = @employeeId`);
  const employee = empRes.recordset[0];
  if (!employee) throw hrError('لا يوجد موظف مرتبط بحسابك.', 404);
  if (!employee.BioEmployeeID) {
    return {
      employee: { EmployeeID: employee.EmployeeID, FullName: employee.FullName, Department: employee.Department },
      month, rows: [], statistics: emptyStatistics(),
      message: 'لا يوجد كود بصمة مرتبط بملفك.',
    };
  }
  const from = `${month}-01`;
  const [year, mon] = month.split('-').map(Number);
  const to = `${year}-${String(mon).padStart(2, '0')}-${String(new Date(Date.UTC(year, mon, 0)).getUTCDate()).padStart(2, '0')}`;
  const index = await loadEmployeeCodeIndex(pool, [employee.BioEmployeeID]);
  const codes = [internalCode(employee.EmployeeID)];
  if ((index.byCode.get(Number(employee.BioEmployeeID)) || []).length === 1) {
    codes.push(Number(employee.BioEmployeeID));
  }
  const result = await pool.request()
    .input('from', sql.Date, from)
    .input('to', sql.Date, to)
    .query(`
      SELECT AttendanceID, BiometricCode, FORMAT(LogDate, 'yyyy-MM-dd') AS LogDate,
             FORMAT(CAST(TimeIn AS DATETIME), 'HH:mm:ss') AS TimeIn,
             FORMAT(CAST(TimeOut AS DATETIME), 'HH:mm:ss') AS TimeOut,
             Status, TotalHours, LateMinutes, EarlyLeaveMinutes, PenaltyHours
      FROM Attendance
      WHERE BiometricCode IN (${codes.join(',')})
        AND CAST(LogDate AS DATE) BETWEEN @from AND @to
      ORDER BY LogDate DESC,
               CASE WHEN BiometricCode = ${internalCode(employee.EmployeeID)} THEN 0 ELSE 1 END
    `);
  const byDay = new Map();
  for (const row of result.recordset) {
    if (!byDay.has(row.LogDate)) {
      byDay.set(row.LogDate, { ...row, BiometricCode: employee.BioEmployeeID });
    }
  }
  const rows = [...byDay.values()];
  const working = rows.filter((r) => !['راحة', 'عطلة أسبوعية', 'إجازة'].includes(r.Status));
  const present = working.filter(
    (r) => r.TimeIn || ['حاضر', 'متأخر', 'مأمورية', 'خروج مبكر'].includes(r.Status),
  );
  const hoursRows = working.filter((r) => Number(r.TotalHours || 0) > 0);
  return {
    employee: {
      EmployeeID: employee.EmployeeID, FullName: employee.FullName,
      Department: employee.Department, BioEmployeeID: employee.BioEmployeeID,
    },
    month,
    rows,
    statistics: {
      totalRecords: rows.length,
      presentCount: present.length,
      absentCount: working.filter((r) => r.Status === 'غائب').length,
      lateCount: working.filter((r) => r.Status === 'متأخر' || Number(r.LateMinutes || 0) > 0).length,
      earlyLeaveCount: working.filter((r) => Number(r.EarlyLeaveMinutes || 0) > 0).length,
      totalHours: Math.round(working.reduce((s, r) => s + Number(r.TotalHours || 0), 0) * 10) / 10,
      averageHours: hoursRows.length
        ? Math.round((hoursRows.reduce((s, r) => s + Number(r.TotalHours), 0) / hoursRows.length) * 10) / 10
        : 0,
      totalLateMinutes: working.reduce((s, r) => s + Number(r.LateMinutes || 0), 0),
      totalPenaltyHours: Math.round(working.reduce((s, r) => s + Number(r.PenaltyHours || 0), 0) * 100) / 100,
    },
  };
}

function emptyStatistics() {
  return {
    totalRecords: 0, presentCount: 0, absentCount: 0, lateCount: 0,
    earlyLeaveCount: 0, totalHours: 0, averageHours: 0,
    totalLateMinutes: 0, totalPenaltyHours: 0,
  };
}

// «طلباتي» — طلبات الموظف المرتبط بالحساب فقط، بعدّادات الحالة
async function getMyExemptions(employeeId, { status = null } = {}) {
  const pool = await connectDB();
  const empRes = await pool.request()
    .input('employeeId', sql.Int, employeeId)
    .query(`SELECT EmployeeID, FullName, BioEmployeeID FROM Employees
            WHERE EmployeeID = @employeeId`);
  const employee = empRes.recordset[0];
  if (!employee) throw hrError('لا يوجد موظف مرتبط بحسابك.', 404);
  const allRows = await attendanceQueries.getAllExemptions({
    employeeId: employee.EmployeeID,
  });
  const allNormalized = allRows.map((r) => ({
    ...r, Status: attendanceQueries.inferExemptionStatus(r),
  }));
  const normalized = status
    ? allNormalized.filter((r) => r.Status === status)
    : allNormalized;
  return {
    employee: { EmployeeID: employee.EmployeeID, FullName: employee.FullName },
    rows: normalized,
    counts: {
      total: allNormalized.length,
      pending: allNormalized.filter((r) => r.Status === 'Pending').length,
      approved: allNormalized.filter((r) => r.Status === 'Approved').length,
      rejected: allNormalized.filter((r) => r.Status === 'Rejected').length,
    },
  };
}

module.exports = {
  todayCairo,
  previewProcess,
  processDay,
  processRange,
  importBiometricFile,
  getMonthlyAttendanceReport,
  getMyAttendance,
  getMyExemptions,
};
