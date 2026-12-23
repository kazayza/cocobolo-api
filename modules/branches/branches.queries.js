// إدارة الفروع — مرآة BranchService في بلازور وصفحة
// Admin/Branches (Admin فقط): الكود فريد ويُحفظ كبيرًا،
// الاسم العربي فريد، لا حذف — تفعيل/تعطيل فقط.
const { sql, connectDB } = require('../../core/database');

function badRequest(message) {
  const err = new Error(message);
  err.statusCode = 400;
  return err;
}

async function getBranches() {
  const pool = await connectDB();
  const result = await pool.request().query(`
    SELECT b.BranchID AS BranchId, b.BranchCode, b.BranchNameAr,
      b.BranchNameEn, b.Address, b.Phone,
      b.ManagerEmployeeID AS ManagerEmployeeId,
      e.FullName AS ManagerEmployeeName,
      b.IsActive, b.CreatedAt, b.CreatedBy
    FROM Branches b
    LEFT JOIN Employees e ON e.EmployeeID = b.ManagerEmployeeID
    ORDER BY b.IsActive DESC, b.BranchNameAr
  `);
  return result.recordset;
}

async function getManagers() {
  const pool = await connectDB();
  const result = await pool.request().query(`
    SELECT EmployeeID AS EmployeeId, FullName, Department, JobTitle
    FROM Employees
    WHERE Status = N'نشط'
    ORDER BY FullName
  `);
  return result.recordset;
}

async function saveBranch(branchId, data, userName) {
  const code = String(data.branchCode || '').trim().toUpperCase();
  const nameAr = String(data.branchNameAr || '').trim();
  if (!code) throw badRequest('كود الفرع مطلوب.');
  if (!nameAr) throw badRequest('اسم الفرع بالعربي مطلوب.');
  if (code.length > 30) throw badRequest('كود الفرع أطول من اللازم.');
  if (nameAr.length > 150) throw badRequest('اسم الفرع أطول من اللازم.');

  const pool = await connectDB();
  const id = Number(branchId) || 0;
  const dupCode = await pool.request()
    .input('code', sql.NVarChar(30), code)
    .input('id', sql.Int, id)
    .query('SELECT COUNT(*) AS C FROM Branches WHERE BranchCode = @code AND BranchID <> @id');
  if (dupCode.recordset[0].C > 0) throw badRequest('كود الفرع مستخدم بالفعل.');
  const dupName = await pool.request()
    .input('name', sql.NVarChar(150), nameAr)
    .input('id', sql.Int, id)
    .query('SELECT COUNT(*) AS C FROM Branches WHERE BranchNameAr = @name AND BranchID <> @id');
  if (dupName.recordset[0].C > 0) throw badRequest('اسم الفرع بالعربي مستخدم بالفعل.');

  const clean = (v, max) => {
    const t = String(v || '').trim();
    return t ? t.slice(0, max) : null;
  };
  const request = pool.request()
    .input('code', sql.NVarChar(30), code)
    .input('nameAr', sql.NVarChar(150), nameAr)
    .input('nameEn', sql.NVarChar(150), clean(data.branchNameEn, 150))
    .input('address', sql.NVarChar(300), clean(data.address, 300))
    .input('phone', sql.NVarChar(50), clean(data.phone, 50))
    .input('managerId', sql.Int, data.managerEmployeeId ? Number(data.managerEmployeeId) : null)
    .input('isActive', sql.Bit, data.isActive === false ? 0 : 1);

  if (!id) {
    const inserted = await request
      .input('createdBy', sql.NVarChar(100), userName || 'System')
      .query(`
        INSERT INTO Branches
          (BranchCode, BranchNameAr, BranchNameEn, Address, Phone,
           ManagerEmployeeID, IsActive, CreatedAt, CreatedBy)
        OUTPUT INSERTED.BranchID AS BranchId
        VALUES (@code, @nameAr, @nameEn, @address, @phone,
                @managerId, @isActive, GETDATE(), @createdBy)
      `);
    return { id: inserted.recordset[0].BranchId, message: 'تم إضافة الفرع بنجاح.' };
  }

  const updated = await request
    .input('id', sql.Int, id)
    .query(`
      UPDATE Branches SET
        BranchCode = @code, BranchNameAr = @nameAr,
        BranchNameEn = @nameEn, Address = @address, Phone = @phone,
        ManagerEmployeeID = @managerId, IsActive = @isActive
      OUTPUT INSERTED.BranchID AS BranchId
      WHERE BranchID = @id
    `);
  if (!updated.recordset.length) throw badRequest('الفرع غير موجود.');
  return { id, message: 'تم تعديل الفرع بنجاح.' };
}

async function toggleBranch(branchId, isActive) {
  const pool = await connectDB();
  const updated = await pool.request()
    .input('id', sql.Int, Number(branchId))
    .input('isActive', sql.Bit, isActive ? 1 : 0)
    .query(`
      UPDATE Branches SET IsActive = @isActive
      OUTPUT INSERTED.BranchID AS BranchId
      WHERE BranchID = @id
    `);
  if (!updated.recordset.length) throw badRequest('الفرع غير موجود.');
  return { message: isActive ? 'تم تفعيل الفرع.' : 'تم تعطيل الفرع.' };
}

module.exports = { getBranches, getManagers, saveBranch, toggleBranch };
