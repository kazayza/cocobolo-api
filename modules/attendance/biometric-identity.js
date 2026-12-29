// ══════════════════════════════════════════════════════════════
// هوية البصمة: الفرع + كود البصمة داخل الفرع.
// الكود نفسه قد يتكرر في فروع مختلفة، فلا يُستخدم وحده أبدًا
// لربط بصمة بموظف. الصف المرتبط يحمل EmployeeID وBranchID
// وDeviceBiometricCode (الكود كما في الجهاز/الملف)، ومفتاحه
// الداخلي BiometricCode = 10000000 + EmployeeID. الصف القديم
// بلا موظف وبلا فرع لا يُنسب إلا إذا كان كوده لموظف واحد فقط
// في كل الفروع؛ وما عدا ذلك يبقى غير مرتبط أو ملتبسًا بلا تخمين.
// ══════════════════════════════════════════════════════════════
const { sql } = require('../../core/database');

const INTERNAL_CODE_OFFSET = 10000000;

function internalCode(employeeId) {
  const id = Number(employeeId);
  return Number.isInteger(id) && id > 0 ? INTERNAL_CODE_OFFSET + id : null;
}

function isInternalCode(code) {
  return Number(code) > INTERNAL_CODE_OFFSET;
}

function employeeIdFromInternalCode(code) {
  return isInternalCode(code) ? Number(code) - INTERNAL_CODE_OFFSET : null;
}

// كود الجهاز من صف بصمة: العمود الصريح أولًا، ثم الكود العادي
// القديم (غير الداخلي). الصف الداخلي بلا كود جهاز لا يُخمَّن كوده.
function deviceCodeOf(row) {
  if (row?.DeviceBiometricCode != null) return Number(row.DeviceBiometricCode);
  const code = Number(row?.BiometricCode);
  return code > 0 && !isInternalCode(code) ? code : null;
}

function identityError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

// فهرس الموظفين أصحاب الأكواد: بالكود، وبالفرع+الكود.
function buildEmployeeCodeIndex(employees) {
  const byCode = new Map();
  const byBranchCode = new Map();
  const byId = new Map();
  for (const employee of employees || []) {
    byId.set(Number(employee.EmployeeID), employee);
    if (employee.BioEmployeeID == null) continue;
    const code = Number(employee.BioEmployeeID);
    if (!byCode.has(code)) byCode.set(code, []);
    byCode.get(code).push(employee);
    if (employee.BranchID != null) {
      const key = `${Number(employee.BranchID)}|${code}`;
      if (!byBranchCode.has(key)) byBranchCode.set(key, []);
      byBranchCode.get(key).push(employee);
    }
  }
  return { byCode, byBranchCode, byId };
}

function isCodeUniqueGlobally(index, code) {
  return (index.byCode.get(Number(code)) || []).length === 1;
}

// حسم كود جهاز: بفرع معلوم يُحسم داخل الفرع فقط، وبلا فرع لا
// يُحسم إلا إذا كان الكود لموظف واحد في كل الفروع.
function resolveDeviceCode(index, deviceCode, branchId = null) {
  const code = Number(deviceCode);
  if (branchId != null && branchId !== '') {
    const inBranch = index.byBranchCode.get(`${Number(branchId)}|${code}`) || [];
    if (inBranch.length === 1) {
      return { status: 'Linked', employee: inBranch[0], candidates: inBranch, importError: null };
    }
    if (inBranch.length > 1) {
      return {
        status: 'Ambiguous', employee: null, candidates: inBranch,
        importError: 'كود البصمة مكرر لموظفين في الفرع نفسه، فلم يتم ربط البصمة بموظف.',
      };
    }
    const elsewhere = index.byCode.get(code) || [];
    if (elsewhere.length > 0) {
      return {
        status: 'BranchMismatch', employee: null, candidates: elsewhere,
        importError: 'كود البصمة معروف في فرع آخر وليس في الفرع المختار، فلم يتم ربط البصمة بموظف.',
      };
    }
    return {
      status: 'Unlinked', employee: null, candidates: [],
      importError: 'كود البصمة غير معروف، فلم يتم ربط البصمة بموظف.',
    };
  }
  const all = index.byCode.get(code) || [];
  if (all.length === 1) {
    return { status: 'Linked', employee: all[0], candidates: all, importError: null };
  }
  if (all.length > 1) {
    return {
      status: 'Ambiguous', employee: null, candidates: all,
      importError: 'كود البصمة مكرر في أكثر من فرع ولم يُختر الفرع، فلم يتم ربط البصمة بموظف.',
    };
  }
  return {
    status: 'Unlinked', employee: null, candidates: [],
    importError: 'كود البصمة غير معروف، فلم يتم ربط البصمة بموظف.',
  };
}

// نسبة صف بصمة قائم إلى موظف، أو null عند الالتباس/عدم المعرفة.
function attributePunch(row, index) {
  if (row?.EmployeeID != null) {
    return index.byId.get(Number(row.EmployeeID)) || { EmployeeID: Number(row.EmployeeID) };
  }
  const fromInternal = employeeIdFromInternalCode(row?.BiometricCode);
  if (fromInternal) {
    return index.byId.get(fromInternal) || { EmployeeID: fromInternal };
  }
  const deviceCode = deviceCodeOf(row);
  if (!deviceCode) return null;
  const resolved = resolveDeviceCode(index, deviceCode, row?.BranchID ?? null);
  return resolved.employee;
}

// أكواد صفوف الحضور التي تخص موظفًا: المفتاح الداخلي دائمًا،
// والكود العادي القديم فقط إذا كان الكود لموظف واحد في كل الفروع.
function attendanceCodesForEmployee(employee, index) {
  const codes = [];
  const internal = internalCode(employee?.EmployeeID);
  if (internal) codes.push(internal);
  const device = employee?.BioEmployeeID != null ? Number(employee.BioEmployeeID) : null;
  if (device && index && isCodeUniqueGlobally(index, device)) codes.push(device);
  return codes;
}

// نسبة صف حضور (BiometricCode فقط) إلى موظف، أو null.
function attributeAttendanceRow(row, index) {
  const fromInternal = employeeIdFromInternalCode(row?.BiometricCode);
  if (fromInternal) return index.byId.get(fromInternal) || { EmployeeID: fromInternal };
  const code = Number(row?.BiometricCode);
  if (!code) return null;
  const candidates = index.byCode.get(code) || [];
  return candidates.length === 1 ? candidates[0] : null;
}

async function loadEmployeeCodeIndex(pool, codes = null) {
  const request = pool.request();
  let where = 'BioEmployeeID IS NOT NULL';
  if (codes && codes.length > 0) {
    const list = [...new Set(codes.map(Number).filter((c) => c > 0))];
    if (list.length === 0) return buildEmployeeCodeIndex([]);
    where += ` AND BioEmployeeID IN (${list.join(',')})`;
  }
  const result = await request.query(`
    SELECT EmployeeID, BioEmployeeID, FullName, Department, BranchID, Status
    FROM Employees
    WHERE ${where}
  `);
  return buildEmployeeCodeIndex(result.recordset);
}

async function loadAllEmployeesIndex(pool) {
  const result = await pool.request().query(`
    SELECT EmployeeID, BioEmployeeID, FullName, Department, BranchID, Status
    FROM Employees
  `);
  return buildEmployeeCodeIndex(result.recordset);
}

// ── تجهيز الأعمدة والتعبئة الآمنة ─────────────────────────────
// إضافة فقط، بلا حذف وبلا تغيير قائم، وبلا لمس الحضور أو الرواتب.
let readyPromise = null;

async function ensureBiometricColumns(pool) {
  await pool.request().query(`
    IF COL_LENGTH('dbo.BiometricLog', 'DeviceBiometricCode') IS NULL
      ALTER TABLE dbo.BiometricLog ADD DeviceBiometricCode INT NULL;
    IF COL_LENGTH('dbo.BiometricLog', 'EmployeeID') IS NULL
      ALTER TABLE dbo.BiometricLog ADD EmployeeID INT NULL;
    IF COL_LENGTH('dbo.BiometricLog', 'BranchID') IS NULL
      ALTER TABLE dbo.BiometricLog ADD BranchID INT NULL;
    IF COL_LENGTH('dbo.BiometricLog', 'SourceFile') IS NULL
      ALTER TABLE dbo.BiometricLog ADD SourceFile NVARCHAR(260) NULL;
    IF COL_LENGTH('dbo.BiometricLog', 'ImportedBy') IS NULL
      ALTER TABLE dbo.BiometricLog ADD ImportedBy NVARCHAR(100) NULL;
    IF COL_LENGTH('dbo.BiometricLog', 'ImportedAt') IS NULL
      ALTER TABLE dbo.BiometricLog ADD ImportedAt DATETIME2 NULL;
    IF COL_LENGTH('dbo.BiometricLog', 'ImportStatus') IS NULL
      ALTER TABLE dbo.BiometricLog ADD ImportStatus NVARCHAR(30) NULL;
    IF COL_LENGTH('dbo.BiometricLog', 'ImportError') IS NULL
      ALTER TABLE dbo.BiometricLog ADD ImportError NVARCHAR(500) NULL;
  `);
  // فهرس منع تكرار البصمة داخل الفرع: إن وُجدت صفوف مكررة قائمة
  // يفشل الإنشاء وحده ولا يوقف العمل؛ التعبئة تتخطى المتعارض.
  try {
    await pool.request().query(`
      IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE name = N'UX_BiometricLog_Branch_Code_DateTime'
          AND object_id = OBJECT_ID(N'dbo.BiometricLog')
      )
        CREATE UNIQUE INDEX UX_BiometricLog_Branch_Code_DateTime
          ON dbo.BiometricLog (BranchID, DeviceBiometricCode, LogDate, LogTime)
          WHERE BranchID IS NOT NULL AND DeviceBiometricCode IS NOT NULL;
    `);
  } catch (_) { /* صفوف مكررة قائمة: يبقى العمل بلا فهرس حتى تُراجع */ }
}

async function backfillBiometricIdentity(pool) {
  await ensureBiometricColumns(pool);

  // 1) صف مرتبط بموظف: املأ كود الجهاز والفرع الناقصين من الموظف،
  //    بلا كتابة فوق قائم، وتخطَّ ما يتعارض مع بصمة قائمة في الفرع.
  await pool.request().query(`
    UPDATE bl
    SET DeviceBiometricCode = COALESCE(bl.DeviceBiometricCode, e.BioEmployeeID),
        BranchID = COALESCE(bl.BranchID, e.BranchID),
        ImportStatus = COALESCE(bl.ImportStatus, N'Linked'),
        ImportError = CASE WHEN bl.ImportStatus IS NULL THEN NULL ELSE bl.ImportError END
    FROM dbo.BiometricLog bl
    JOIN Employees e ON e.EmployeeID = bl.EmployeeID
    WHERE bl.EmployeeID IS NOT NULL
      AND (bl.DeviceBiometricCode IS NULL OR bl.BranchID IS NULL OR bl.ImportStatus IS NULL)
      AND NOT EXISTS (
        SELECT 1 FROM dbo.BiometricLog other
        WHERE other.BiometricLogID <> bl.BiometricLogID
          AND other.BranchID = COALESCE(bl.BranchID, e.BranchID)
          AND other.DeviceBiometricCode = COALESCE(bl.DeviceBiometricCode, e.BioEmployeeID)
          AND CAST(other.LogDate AS DATE) = CAST(bl.LogDate AS DATE)
          AND CAST(other.LogTime AS TIME) = CAST(bl.LogTime AS TIME)
      )
  `);

  // 2) املأ كود الجهاز من الكود العادي القديم وحده (ليس تخمينًا).
  await pool.request().query(`
    UPDATE bl
    SET DeviceBiometricCode = bl.BiometricCode
    FROM dbo.BiometricLog bl
    WHERE bl.DeviceBiometricCode IS NULL
      AND bl.BiometricCode > 0 AND bl.BiometricCode <= ${INTERNAL_CODE_OFFSET}
      AND NOT EXISTS (
        SELECT 1 FROM dbo.BiometricLog other
        WHERE other.BiometricLogID <> bl.BiometricLogID
          AND bl.BranchID IS NOT NULL
          AND other.BranchID = bl.BranchID
          AND other.DeviceBiometricCode = bl.BiometricCode
          AND CAST(other.LogDate AS DATE) = CAST(bl.LogDate AS DATE)
          AND CAST(other.LogTime AS TIME) = CAST(bl.LogTime AS TIME)
      )
  `);

  // 3) فرع معلوم وكود معلوم وموظف واحد في الفرع: اربط به.
  await pool.request().query(`
    UPDATE bl
    SET EmployeeID = owner.EmployeeID,
        ImportStatus = N'Linked',
        ImportError = NULL
    FROM dbo.BiometricLog bl
    CROSS APPLY (
      SELECT MIN(e.EmployeeID) AS EmployeeID, COUNT(*) AS OwnerCount
      FROM Employees e
      WHERE e.BioEmployeeID = bl.DeviceBiometricCode
        AND e.BranchID = bl.BranchID
    ) owner
    WHERE bl.EmployeeID IS NULL
      AND bl.BranchID IS NOT NULL
      AND bl.DeviceBiometricCode IS NOT NULL
      AND owner.OwnerCount = 1
  `);

  // 4) فرع غير معلوم: لا ربط إلا إذا كان الكود لموظف واحد في
  //    كل الفروع، وعندها يُملأ الفرع من ذلك الموظف وحده.
  await pool.request().query(`
    UPDATE bl
    SET EmployeeID = owner.EmployeeID,
        BranchID = owner.BranchID,
        ImportStatus = N'Linked',
        ImportError = NULL
    FROM dbo.BiometricLog bl
    CROSS APPLY (
      SELECT MIN(e.EmployeeID) AS EmployeeID, MIN(e.BranchID) AS BranchID,
             COUNT(*) AS OwnerCount
      FROM Employees e
      WHERE e.BioEmployeeID = bl.DeviceBiometricCode
    ) owner
    WHERE bl.EmployeeID IS NULL
      AND bl.BranchID IS NULL
      AND bl.DeviceBiometricCode IS NOT NULL
      AND owner.OwnerCount = 1
      AND owner.BranchID IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM dbo.BiometricLog other
        WHERE other.BiometricLogID <> bl.BiometricLogID
          AND other.BranchID = owner.BranchID
          AND other.DeviceBiometricCode = bl.DeviceBiometricCode
          AND CAST(other.LogDate AS DATE) = CAST(bl.LogDate AS DATE)
          AND CAST(other.LogTime AS TIME) = CAST(bl.LogTime AS TIME)
      )
  `);

  // 5) ما بقي بلا موظف يُوسم بحالته الصريحة بلا ربط مخمَّن:
  //    مكرر داخل الفرع أو عبر الفروع = ملتبس، معروف في فرع آخر
  //    فقط = فرع مختلف، وغير معروف أصلًا = غير مرتبط.
  await pool.request().query(`
    UPDATE bl
    SET ImportStatus = CASE
          WHEN bl.BranchID IS NOT NULL AND inBranch.OwnerCount > 1 THEN N'Ambiguous'
          WHEN bl.BranchID IS NOT NULL AND inBranch.OwnerCount = 0 AND anywhere.OwnerCount > 0 THEN N'BranchMismatch'
          WHEN bl.BranchID IS NULL AND anywhere.OwnerCount > 1 THEN N'Ambiguous'
          ELSE N'Unlinked'
        END,
        ImportError = CASE
          WHEN bl.BranchID IS NOT NULL AND inBranch.OwnerCount > 1
            THEN N'كود البصمة مكرر لموظفين في الفرع نفسه، فلم يتم ربط البصمة بموظف.'
          WHEN bl.BranchID IS NOT NULL AND inBranch.OwnerCount = 0 AND anywhere.OwnerCount > 0
            THEN N'كود البصمة معروف في فرع آخر وليس في الفرع المختار، فلم يتم ربط البصمة بموظف.'
          WHEN bl.BranchID IS NULL AND anywhere.OwnerCount > 1
            THEN N'كود البصمة مكرر في أكثر من فرع ولم يُختر الفرع، فلم يتم ربط البصمة بموظف.'
          ELSE N'كود البصمة غير معروف، فلم يتم ربط البصمة بموظف.'
        END
    FROM dbo.BiometricLog bl
    CROSS APPLY (
      SELECT COUNT(*) AS OwnerCount FROM Employees e
      WHERE e.BioEmployeeID = bl.DeviceBiometricCode AND e.BranchID = bl.BranchID
    ) inBranch
    CROSS APPLY (
      SELECT COUNT(*) AS OwnerCount FROM Employees e
      WHERE e.BioEmployeeID = bl.DeviceBiometricCode
    ) anywhere
    WHERE bl.EmployeeID IS NULL
      AND bl.DeviceBiometricCode IS NOT NULL
      AND (bl.ImportStatus IS NULL OR bl.ImportStatus IN (N'Unlinked', N'Ambiguous', N'BranchMismatch'))
  `);
}

// مرة واحدة في عمر العملية، عند أول استخدام للبصمة أو عند بدء
// الخادم. الفشل لا يُخزَّن: المحاولة التالية تعيد المحاولة.
function ensureBiometricIdentityReady(pool) {
  if (!readyPromise) {
    readyPromise = backfillBiometricIdentity(pool).catch((err) => {
      readyPromise = null;
      throw err;
    });
  }
  return readyPromise;
}

// بعد ربط كود بموظف في فرع: اربط البصمات غير المرتبطة في الفرع
// نفسه إن صار الكود لموظف واحد فيه، والقديمة بلا فرع إن صار
// الكود لموظف واحد في كل الفروع. لا كتابة فوق هوية قائمة.
async function relinkBranchCode(pool, branchId, deviceCode) {
  if (!branchId || !deviceCode) return;
  await ensureBiometricIdentityReady(pool);
  await pool.request()
    .input('branchId', sql.Int, Number(branchId))
    .input('deviceCode', sql.Int, Number(deviceCode))
    .query(`
      UPDATE bl
      SET EmployeeID = owner.EmployeeID,
          ImportStatus = N'Linked',
          ImportError = NULL
      FROM dbo.BiometricLog bl
      CROSS APPLY (
        SELECT MIN(e.EmployeeID) AS EmployeeID, COUNT(*) AS OwnerCount
        FROM Employees e
        WHERE e.BioEmployeeID = @deviceCode AND e.BranchID = @branchId
      ) owner
      WHERE bl.EmployeeID IS NULL
        AND bl.BranchID = @branchId
        AND bl.DeviceBiometricCode = @deviceCode
        AND owner.OwnerCount = 1;

      UPDATE bl
      SET EmployeeID = owner.EmployeeID,
          BranchID = @branchId,
          ImportStatus = N'Linked',
          ImportError = NULL
      FROM dbo.BiometricLog bl
      CROSS APPLY (
        SELECT MIN(e.EmployeeID) AS EmployeeID, COUNT(*) AS OwnerCount
        FROM Employees e
        WHERE e.BioEmployeeID = @deviceCode
      ) owner
      WHERE bl.EmployeeID IS NULL
        AND bl.BranchID IS NULL
        AND bl.DeviceBiometricCode = @deviceCode
        AND owner.OwnerCount = 1
        AND NOT EXISTS (
          SELECT 1 FROM dbo.BiometricLog other
          WHERE other.BiometricLogID <> bl.BiometricLogID
            AND other.BranchID = @branchId
            AND other.DeviceBiometricCode = @deviceCode
            AND CAST(other.LogDate AS DATE) = CAST(bl.LogDate AS DATE)
            AND CAST(other.LogTime AS TIME) = CAST(bl.LogTime AS TIME)
        );
    `);
}

module.exports = {
  INTERNAL_CODE_OFFSET,
  internalCode,
  isInternalCode,
  employeeIdFromInternalCode,
  deviceCodeOf,
  identityError,
  buildEmployeeCodeIndex,
  isCodeUniqueGlobally,
  resolveDeviceCode,
  attributePunch,
  attendanceCodesForEmployee,
  attributeAttendanceRow,
  loadEmployeeCodeIndex,
  loadAllEmployeesIndex,
  ensureBiometricColumns,
  backfillBiometricIdentity,
  ensureBiometricIdentityReady,
  relinkBranchCode,
  // للاختبارات فقط: إعادة ضبط علم «مرة واحدة»
  _resetReadyForTests() { readyPromise = null; },
};
