const { sql, connectDB } = require('../../core/database');
const { normSql, likePattern } = require('../../shared/arabic-search');
const { relinkBranchCode } = require('../attendance/biometric-identity');

// ربط كود بصمة بموظف: الهوية هي الفرع + الكود، فيلزم فرع معلوم،
// ولا يجوز أن يحمل موظفان في الفرع نفسه الكود نفسه. التكرار في
// فرع آخر مسموح ولا يخلط البصمات.
async function assertBiometricLink(pool, { employeeId = null, bioEmployeeId, branchId }) {
  if (bioEmployeeId == null || bioEmployeeId === '') return;
  if (branchId == null || branchId === '') {
    const err = new Error('اختر فرع الموظف أولًا لربط كود البصمة به.');
    err.statusCode = 400;
    throw err;
  }
  const dupRes = await pool.request()
    .input('bioEmployeeId', sql.Int, Number(bioEmployeeId))
    .input('branchId', sql.Int, Number(branchId))
    .input('employeeId', sql.Int, employeeId ? Number(employeeId) : null)
    .query(`
      SELECT TOP 1 EmployeeID, FullName FROM Employees
      WHERE BioEmployeeID = @bioEmployeeId AND BranchID = @branchId
        AND (@employeeId IS NULL OR EmployeeID <> @employeeId)
    `);
  if (dupRes.recordset.length > 0) {
    const err = new Error('كود البصمة مستخدم لموظف آخر في الفرع نفسه.');
    err.statusCode = 409;
    throw err;
  }
}

// بعد الربط: البصمات غير المرتبطة في الفرع نفسه تلتحق بصاحبها إن
// صار الكود وحيدًا فيه. فشلها لا يُسقط حفظ الموظف نفسه.
async function relinkAfterSave(pool, bioEmployeeId, branchId) {
  if (!bioEmployeeId || !branchId) return;
  try {
    await relinkBranchCode(pool, branchId, bioEmployeeId);
  } catch (err) {
    console.error('biometric relink after employee save:', err.message);
  }
}

// جلب كل الموظفين (مع البحث والفلترة)
// المدير المباشر (DirectManagerID — عمود جديد بملف penalties-schema.sql)
// يظهر كـ directManagerId/directManagerName عبر انضمام ذاتي على Employees.
async function getAllEmployees(filters = {}) {
  const pool = await connectDB();
  const request = pool.request();

  let query = `
    SELECT
      e.EmployeeID, e.FullName, e.JobTitle, e.Department, e.NationalID,
      e.Gender, e.BirthDate, e.qualification, e.Address, e.MobilePhone,
      e.MobilePhone2, e.EmailAddress, e.HireDate, e.EndDate,
      e.BioEmployeeID, e.BranchID, e.IsPermanentlyExempt, e.CurrentSalaryBase, e.Status, e.Notes,
      e.CreatedBy, e.CreatedAt,
      e.DirectManagerID AS directManagerId, m.FullName AS directManagerName
    FROM Employees e
    LEFT JOIN Employees m ON m.EmployeeID = e.DirectManagerID
    WHERE 1=1
  `;

  // الفلترة
  if (filters.status) {
    request.input('status', sql.NVarChar(20), filters.status);
    query += ` AND e.Status = @status`;
  }

  if (filters.department) {
    request.input('department', sql.NVarChar(100), filters.department);
    query += ` AND e.Department = @department`;
  }

  if (filters.search) {
    request.input('search', sql.NVarChar(100), likePattern(filters.search));
    query += ` AND (${normSql('e.FullName')} LIKE @search OR ${normSql('e.MobilePhone')} LIKE @search OR ${normSql('e.NationalID')} LIKE @search)`;
  }

  query += ` ORDER BY e.FullName`;

  const result = await request.query(query);
  return result.recordset;
}

// جلب الموظفين النشطين فقط
async function getActiveEmployees() {
  const pool = await connectDB();
  const result = await pool.request()
    .query(`
      SELECT EmployeeID, FullName, JobTitle, Department, MobilePhone, BioEmployeeID, BranchID
      FROM Employees 
      WHERE Status = N'نشط'
      ORDER BY FullName
    `);
  return result.recordset;
}

// جلب موظف بالـ ID — مع اسم المدير المباشر (انضمام ذاتي) وحقل
// directManagerId باسم واجهة ثابت إلى جوار DirectManagerID الفيزيائي.
async function getEmployeeById(id) {
  const pool = await connectDB();
  const result = await pool.request()
    .input('id', sql.Int, id)
    .query(`
      SELECT e.*, m.FullName AS directManagerName
      FROM Employees e
      LEFT JOIN Employees m ON m.EmployeeID = e.DirectManagerID
      WHERE e.EmployeeID = @id
    `);
  const row = result.recordset[0] || null;
  if (row) row.directManagerId = row.DirectManagerID ?? null;
  return row;
}

// جلب قوائم الأقسام والوظائف والفروع (Dropdowns)
async function getEmployeeLookups() {
  const pool = await connectDB();

  const departments = await pool.request().query(`
    SELECT DISTINCT Department FROM Employees WHERE Department IS NOT NULL AND Department != ''
  `);

  const jobTitles = await pool.request().query(`
    SELECT DISTINCT JobTitle FROM Employees WHERE JobTitle IS NOT NULL AND JobTitle != ''
  `);

  const branches = await pool.request().query(`
    SELECT BranchID, BranchNameAr FROM Branches WHERE IsActive = 1 ORDER BY BranchNameAr
  `);

  return {
    departments: departments.recordset.map(r => r.Department),
    jobTitles: jobTitles.recordset.map(r => r.JobTitle),
    branches: branches.recordset.map(r => ({ id: r.BranchID, name: r.BranchNameAr }))
  };
}

// إضافة موظف جديد
// إضافة موظف جديد
async function createEmployee(data) {
  const pool = await connectDB();
  await assertBiometricLink(pool, {
    bioEmployeeId: data.bioEmployeeId, branchId: data.branchId,
  });
  const result = await pool.request()
    .input('fullName', sql.NVarChar(150), data.fullName)
    .input('jobTitle', sql.NVarChar(100), data.jobTitle || null)
    .input('department', sql.NVarChar(100), data.department || null)
    .input('nationalId', sql.NVarChar(14), data.nationalId)
    .input('gender', sql.NVarChar(5), data.gender || null)
    .input('birthDate', sql.DateTime, data.birthDate || null)
    .input('qualification', sql.NVarChar(100), data.qualification || null)
    .input('address', sql.NVarChar(150), data.address || null)
    .input('mobilePhone', sql.NVarChar(20), data.mobilePhone || null)
    .input('mobilePhone2', sql.NVarChar(20), data.mobilePhone2 || null)
    .input('emailAddress', sql.NVarChar(50), data.emailAddress || null)
    .input('hireDate', sql.DateTime, data.hireDate || null)
    .input('endDate', sql.DateTime, data.endDate || null) // ✅
    .input('bioEmployeeId', sql.Int, data.bioEmployeeId || null) // ✅
    .input('isPermanentlyExempt', sql.Bit, data.isPermanentlyExempt ? 1 : 0) // ✅
    .input('currentSalaryBase', sql.Decimal(18, 2), data.currentSalaryBase || 0)
    .input('status', sql.NVarChar(20), data.status || 'نشط')
    .input('notes', sql.NVarChar(150), data.notes || null)
    .input('createdBy', sql.NVarChar(50), data.createdBy)
    // مرحلة صفر الموارد: الفرع وسنة المؤهل كانا يُسقطان تمامًا —
    // موظف بلا فرع يختفي من كل استعلامات القمرة والتقارير المقيدة بالفرع.
    .input('branchId', sql.Int, data.branchId || null)
    .input('yearQualification', sql.NVarChar(4), data.yearQualification || null)
    // المدير المباشر: اختياري، والمتحكم تحقق من وجوده عند حضوره
    .input('directManagerId', sql.Int, data.directManagerId || null)
    .query(`
      INSERT INTO Employees (
        FullName, JobTitle, Department, NationalID, Gender,
        BirthDate, qualification, Address, MobilePhone, MobilePhone2,
        EmailAddress, HireDate, EndDate, BioEmployeeID, IsPermanentlyExempt,
        CurrentSalaryBase, Status, Notes, CreatedBy, CreatedAt,
        BranchID, yearqualification, DirectManagerID
      )
      OUTPUT INSERTED.EmployeeID
      VALUES (
        @fullName, @jobTitle, @department, @nationalId, @gender,
        @birthDate, @qualification, @address, @mobilePhone, @mobilePhone2,
        @emailAddress, @hireDate, @endDate, @bioEmployeeId, @isPermanentlyExempt,
        @currentSalaryBase, @status, @notes, @createdBy, GETDATE(),
        @branchId, @yearQualification, @directManagerId
      )
    `);
  const employeeId = result.recordset[0].EmployeeID;
  await relinkAfterSave(pool, data.bioEmployeeId, data.branchId);
  return employeeId;
}

// تعديل موظف — داخل معاملة واحدة مع سجل تاريخ المرتب عند تغيّره
// (مرآة بلازور: تغيير المرتب بلا صف SalaryHistory كان يفقد أثر التدقيق؛
// المتحكم يفرض وجود السبب قبل النداء).
async function updateEmployee(id, data, salaryChange = null) {
  const pool = await connectDB();
  // الفرع وسنة المؤهل يُكتبان فقط إذا أُرسلا في الحمولة — غيابهما
  // يعني «اترك القائم» لا «صفّره» (نماذج قديمة لا ترسلهما بعد).
  const branchSet = data.branchId !== undefined ? ', BranchID = @branchId' : '';
  const yearSet = data.yearQualification !== undefined ? ', yearqualification = @yearQualification' : '';
  // المدير المباشر بنفس قاعدة الحضور: غياب المفتاح = اترك القائم،
  // وحضوره بقيمة فارغة = مسح صريح للمدير.
  const managerSet = data.directManagerId !== undefined ? ', DirectManagerID = @directManagerId' : '';
  // الفرع الفعلي بعد الحفظ: المرسل إن حضر، وإلا القائم
  let effectiveBranchId = data.branchId;
  if (data.branchId === undefined) {
    const currentRes = await pool.request()
      .input('id', sql.Int, id)
      .query(`SELECT BranchID FROM Employees WHERE EmployeeID = @id`);
    effectiveBranchId = currentRes.recordset[0]?.BranchID ?? null;
  }
  await assertBiometricLink(pool, {
    employeeId: id, bioEmployeeId: data.bioEmployeeId, branchId: effectiveBranchId,
  });
  const tx = new sql.Transaction(pool);
  await tx.begin();
  try {
    await new sql.Request(tx)
      .input('id', sql.Int, id)
      .input('fullName', sql.NVarChar(150), data.fullName)
      .input('jobTitle', sql.NVarChar(100), data.jobTitle || null)
      .input('department', sql.NVarChar(100), data.department || null)
      .input('nationalId', sql.NVarChar(14), data.nationalId)
      .input('gender', sql.NVarChar(5), data.gender || null)
      .input('birthDate', sql.DateTime, data.birthDate || null)
      .input('qualification', sql.NVarChar(100), data.qualification || null)
      .input('address', sql.NVarChar(150), data.address || null)
      .input('mobilePhone', sql.NVarChar(20), data.mobilePhone || null)
      .input('mobilePhone2', sql.NVarChar(20), data.mobilePhone2 || null)
      .input('emailAddress', sql.NVarChar(50), data.emailAddress || null)
      .input('hireDate', sql.DateTime, data.hireDate || null)
      .input('endDate', sql.DateTime, data.endDate || null)
      .input('bioEmployeeId', sql.Int, data.bioEmployeeId || null)
      .input('isPermanentlyExempt', sql.Bit, data.isPermanentlyExempt ? 1 : 0)
      .input('currentSalaryBase', sql.Decimal(18, 2), data.currentSalaryBase || 0)
      .input('status', sql.NVarChar(20), data.status || 'نشط')
      .input('notes', sql.NVarChar(150), data.notes || null)
      .input('branchId', sql.Int, data.branchId || null)
      .input('yearQualification', sql.NVarChar(4), data.yearQualification || null)
      .input('directManagerId', sql.Int, data.directManagerId || null)
      .query(`
        UPDATE Employees SET
          FullName = @fullName, JobTitle = @jobTitle, Department = @department,
          NationalID = @nationalId, Gender = @gender, BirthDate = @birthDate,
          qualification = @qualification, Address = @address,
          MobilePhone = @mobilePhone, MobilePhone2 = @mobilePhone2,
          EmailAddress = @emailAddress, HireDate = @hireDate, EndDate = @endDate,
          BioEmployeeID = @bioEmployeeId, IsPermanentlyExempt = @isPermanentlyExempt,
          CurrentSalaryBase = @currentSalaryBase, Status = @status, Notes = @notes
          ${branchSet} ${yearSet} ${managerSet}
        WHERE EmployeeID = @id
      `);

    if (salaryChange) {
      await new sql.Request(tx)
        .input('employeeId', sql.Int, id)
        .input('oldSalary', sql.Decimal(18, 2), salaryChange.oldSalary)
        .input('newSalary', sql.Decimal(18, 2), salaryChange.newSalary)
        .input('reason', sql.NVarChar(255), salaryChange.reason)
        .input('changedBy', sql.NVarChar(50), salaryChange.changedBy)
        .query(`
          INSERT INTO SalaryHistory (EmployeeID, OldSalary, NewSalary, ChangeDate, Reason, CreatedBy, CreatedAt)
          VALUES (@employeeId, @oldSalary, @newSalary, CAST(GETDATE() AS DATE), @reason, @changedBy, GETDATE())
        `);
    }

    await tx.commit();
  } catch (err) {
    await tx.rollback();
    throw err;
  }
  await relinkAfterSave(pool, data.bioEmployeeId, effectiveBranchId);
  return true;
}

// تغيير حالة الموظف
async function updateEmployeeStatus(id, status) {
  const pool = await connectDB();
  await pool.request()
    .input('id', sql.Int, id)
    .input('status', sql.NVarChar(20), status)
    .query('UPDATE Employees SET Status = @status WHERE EmployeeID = @id');
  return true;
}

// جلب سجل الرواتب للموظف
async function getSalaryHistory(employeeId) {
  const pool = await connectDB();
  const result = await pool.request()
    .input('employeeId', sql.Int, employeeId)
    .query(`
      SELECT * FROM SalaryHistory 
      WHERE EmployeeID = @employeeId 
      ORDER BY ChangeDate DESC
    `);
  return result.recordset;
}

// تصدير الدوال
module.exports = {
  getAllEmployees,
  getActiveEmployees,
  getEmployeeById,
  getEmployeeLookups,
  createEmployee,
  updateEmployee,
  updateEmployeeStatus,
  getSalaryHistory
};