const { sql, connectDB } = require('../../core/database');

// ═══════════════════════════════════════════════════════════
// قائمة المستخدمين (مع عدّاد الصلاحيات المفعلة)
// ═══════════════════════════════════════════════════════════
async function getAllUsers() {
  const pool = await connectDB();
  const result = await pool.request().query(`
    SELECT
      u.UserID,
      u.Username,
      u.FullName,
      u.Email,
      u.Role,
      u.IsActive,
      u.CreatedBy,
      u.CreatedAt,
      u.LastLogin,
      u.employeeID,
      ISNULL(e.FullName, N'') AS EmployeeName,
      (SELECT COUNT(*) FROM UserPermissions up WHERE up.UserID = u.UserID) AS PermissionsCount
    FROM Users u
    LEFT JOIN Employees e ON u.employeeID = e.EmployeeID
    ORDER BY u.CreatedAt DESC
  `);
  return result.recordset;
}

// ═══════════════════════════════════════════════════════════
// مستخدم واحد (بدون كلمة المرور)
// ═══════════════════════════════════════════════════════════
async function getUserById(userId) {
  const pool = await connectDB();
  const result = await pool.request()
    .input('userId', sql.Int, userId)
    .query(`
      SELECT
        u.UserID, u.Username, u.FullName, u.Email, u.Role,
        u.IsActive, u.CreatedBy, u.CreatedAt, u.LastLogin, u.employeeID
      FROM Users u
      WHERE u.UserID = @userId
    `);
  return result.recordset[0] || null;
}

// ═══════════════════════════════════════════════════════════
// التحقق من وجود اسم مستخدم
// ═══════════════════════════════════════════════════════════
async function usernameExists(username, excludeUserId) {
  const pool = await connectDB();
  const request = pool.request()
    .input('username', sql.NVarChar, username);

  let query = 'SELECT COUNT(*) AS cnt FROM Users WHERE Username = @username';
  if (excludeUserId) {
    request.input('excludeId', sql.Int, excludeUserId);
    query += ' AND UserID != @excludeId';
  }

  const result = await request.query(query);
  return result.recordset[0].cnt > 0;
}

// ═══════════════════════════════════════════════════════════
// إضافة مستخدم جديد
// - HashedPassword: bcrypt hash فقط — وكلمة المرور النصية لا تُكتب أبدًا
//   (عالٍ-10): عمود Password يأخذ "***" كما في Blazor PasswordService،
//   فلا تعود كلمة مرور حية نصيًا إلى قاعدة الإنتاج من أي مسار إدارة.
// ═══════════════════════════════════════════════════════════
async function createUser({
  username, hashedPassword,
  fullName, email, role, isActive, employeeId, createdBy,
}) {
  const pool = await connectDB();
  const result = await pool.request()
    .input('username', sql.NVarChar(100), username)
    .input('hashedPassword', sql.NVarChar(255), hashedPassword)
    .input('fullName', sql.NVarChar(255), fullName)
    .input('email', sql.NVarChar(255), email || null)
    .input('role', sql.NVarChar(50), role || 'User')
    .input('isActive', sql.Bit, isActive ? 1 : 0)
    .input('employeeId', sql.Int, employeeId || null)
    .input('createdBy', sql.NVarChar(100), createdBy || 'System')
    .query(`
      INSERT INTO Users (
        Username, Password, HashedPassword, FullName, Email,
        Role, IsActive, CreatedBy, CreatedAt, employeeID
      )
      OUTPUT INSERTED.UserID
      VALUES (
        @username, '***', @hashedPassword, @fullName, @email,
        @role, @isActive, @createdBy, GETDATE(), @employeeId
      )
    `);
  return result.recordset[0]?.UserID || null;
}

// ═══════════════════════════════════════════════════════════
// تعديل مستخدم
// ═══════════════════════════════════════════════════════════
async function updateUser(userId, {
  fullName, email, role, isActive, employeeId,
  hashedPassword,
}) {
  const pool = await connectDB();
  const request = pool.request()
    .input('userId', sql.Int, userId)
    .input('fullName', sql.NVarChar(255), fullName)
    .input('email', sql.NVarChar(255), email || null)
    .input('role', sql.NVarChar(50), role || 'User')
    .input('isActive', sql.Bit, isActive ? 1 : 0)
    .input('employeeId', sql.Int, employeeId || null);

  let query = `
    UPDATE Users SET
      FullName = @fullName,
      Email = @email,
      Role = @role,
      IsActive = @isActive,
      employeeID = @employeeId
  `;

  if (hashedPassword) {
    // كلمة مرور جديدة من الإدارة = هاش فقط + مسح النص (عالٍ-10)
    request.input('hashedPassword', sql.NVarChar(255), hashedPassword);
    query += `, HashedPassword = @hashedPassword, Password = '***'`;
  }

  query += ' WHERE UserID = @userId';

  await request.query(query);
  return true;
}

// ═══════════════════════════════════════════════════════════
// حذف مستخدم + صلاحياته
// ═══════════════════════════════════════════════════════════
async function deleteUser(userId) {
  const pool = await connectDB();
  await pool.request()
    .input('userId', sql.Int, userId)
    .query('DELETE FROM UserPermissions WHERE UserID = @userId');
  await pool.request()
    .input('userId', sql.Int, userId)
    .query('DELETE FROM Users WHERE UserID = @userId');
  return true;
}

// ═══════════════════════════════════════════════════════════
// كل صلاحيات النظام (مجمعة بالفئات)
// ═══════════════════════════════════════════════════════════
async function getAllPermissions() {
  const pool = await connectDB();
  const result = await pool.request().query(`
    SELECT p.PermissionID, p.PermissionName, p.Description, p.Category,
      p.FormName, p.CreatedBy, p.CreatedAt,
      (SELECT COUNT(DISTINCT up.UserID) FROM UserPermissions up
       WHERE up.PermissionID = p.PermissionID) AS UsersCount
    FROM Permissions p
    ORDER BY p.Category, p.PermissionName
  `);
  return result.recordset;
}

// ═══════════════════════════════════════════════════════════
// صلاحيات مستخدم معين
// ═══════════════════════════════════════════════════════════
async function getUserPermissions(userId) {
  const pool = await connectDB();
  const result = await pool.request()
    .input('userId', sql.Int, userId)
    .query(`
      SELECT
        up.PermissionID,
        up.CanView, up.CanAdd, up.CanEdit, up.CanDelete,
        up.AssignedBy, up.AssignedDate
      FROM UserPermissions up
      WHERE up.UserID = @userId
    `);
  return result.recordset;
}

// ═══════════════════════════════════════════════════════════
// حفظ صلاحيات مستخدم (حذف الكل ثم إضافة المفعل فقط)
// ═══════════════════════════════════════════════════════════
async function replaceUserPermissions(userId, permissions, assignedBy) {
  const pool = await connectDB();

  // 1. حذف كل الصلاحيات الحالية
  await pool.request()
    .input('userId', sql.Int, userId)
    .query('DELETE FROM UserPermissions WHERE UserID = @userId');

  // 2. إضافة المفعل فقط
  for (const perm of permissions) {
    if (!perm.canView && !perm.canAdd && !perm.canEdit && !perm.canDelete) {
      continue; // مش مفعل → نتخطاه
    }
    await pool.request()
      .input('userId', sql.Int, userId)
      .input('permissionId', sql.Int, perm.permissionId)
      .input('canView', sql.Bit, perm.canView ? 1 : 0)
      .input('canAdd', sql.Bit, perm.canAdd ? 1 : 0)
      .input('canEdit', sql.Bit, perm.canEdit ? 1 : 0)
      .input('canDelete', sql.Bit, perm.canDelete ? 1 : 0)
      .input('assignedBy', sql.NVarChar(100), assignedBy || 'System')
      .query(`
        INSERT INTO UserPermissions (
          UserID, PermissionID, CanView, CanAdd, CanEdit, CanDelete,
          AssignedBy, AssignedDate
        )
        VALUES (
          @userId, @permissionId, @canView, @canAdd, @canEdit, @canDelete,
          @assignedBy, GETDATE()
        )
      `);
  }
  return true;
}

// ═══════════════════════════════════════════════════════════
// كتالوج الصلاحيات — مرآة Admin/Permissions في بلازور:
// الاسم والشاشة والفئة مطلوبة، الاسم فريد، والحذف ممنوع
// ما دامت مرتبطة بمستخدمين.
// ═══════════════════════════════════════════════════════════
function catalogError(message) {
  const err = new Error(message);
  err.statusCode = 400;
  return err;
}

async function savePermission(permissionId, data, createdBy) {
  const name = String(data.permissionName || '').trim();
  const form = String(data.formName || '').trim();
  const category = String(data.category || '').trim();
  const description = String(data.description || '').trim() || null;
  if (!name || !form || !category) {
    throw catalogError('اسم الصلاحية واسم الشاشة والفئة مطلوبة.');
  }
  const pool = await connectDB();
  const id = Number(permissionId) || 0;
  const dup = await pool.request()
    .input('name', sql.NVarChar(200), name)
    .input('id', sql.Int, id)
    .query(`SELECT COUNT(*) AS C FROM Permissions
            WHERE PermissionID <> @id AND LOWER(PermissionName) = LOWER(@name)`);
  if (dup.recordset[0].C > 0) throw catalogError('اسم الصلاحية موجود بالفعل.');

  const request = pool.request()
    .input('name', sql.NVarChar(200), name)
    .input('form', sql.NVarChar(200), form)
    .input('category', sql.NVarChar(100), category)
    .input('description', sql.NVarChar(sql.MAX), description);
  if (!id) {
    const inserted = await request
      .input('createdBy', sql.NVarChar(100), createdBy || 'system')
      .query(`
        INSERT INTO Permissions
          (PermissionName, Description, Category, FormName, CreatedBy, CreatedAt)
        OUTPUT INSERTED.PermissionID AS PermissionId
        VALUES (@name, @description, @category, @form, @createdBy, GETDATE())
      `);
    return { id: inserted.recordset[0].PermissionId, message: 'تم حفظ الصلاحية' };
  }
  const updated = await request
    .input('id', sql.Int, id)
    .query(`
      UPDATE Permissions SET
        PermissionName = @name, FormName = @form,
        Category = @category, Description = @description
      OUTPUT INSERTED.PermissionID AS PermissionId
      WHERE PermissionID = @id
    `);
  if (!updated.recordset.length) throw catalogError('الصلاحية غير موجودة.');
  return { id, message: 'تم حفظ الصلاحية' };
}

async function deletePermission(permissionId) {
  const pool = await connectDB();
  const id = Number(permissionId);
  const usage = await pool.request()
    .input('id', sql.Int, id)
    .query(`SELECT COUNT(DISTINCT UserID) AS C FROM UserPermissions
            WHERE PermissionID = @id`);
  const count = usage.recordset[0].C;
  if (count > 0) {
    throw catalogError(
      `لا يمكن حذف صلاحية مرتبطة بمستخدمين. مرتبطة بـ ${count} مستخدم. أزل الربط أولًا من شاشة ربط الصلاحيات.`,
    );
  }
  const deleted = await pool.request()
    .input('id', sql.Int, id)
    .query('DELETE FROM Permissions OUTPUT DELETED.PermissionID AS PermissionId WHERE PermissionID = @id');
  if (!deleted.recordset.length) throw catalogError('الصلاحية غير موجودة.');
  return { message: 'تم حذف الصلاحية' };
}

// نسخ صلاحيات مستخدم لآخر واستبدالها كاملة — مرآة
// «نسخ من مستخدم» ثم «نسخ واستبدال» في ManagePermissions.
async function copyUserPermissions(sourceUserId, targetUserId, assignedBy) {
  const source = await getUserPermissions(sourceUserId);
  await replaceUserPermissions(targetUserId, source.map((p) => ({
    permissionId: p.PermissionID,
    canView: p.CanView === 1 || p.CanView === true,
    canAdd: p.CanAdd === 1 || p.CanAdd === true,
    canEdit: p.CanEdit === 1 || p.CanEdit === true,
    canDelete: p.CanDelete === 1 || p.CanDelete === true,
  })), assignedBy);
  return { copied: source.length, message: 'تم نسخ الصلاحيات' };
}

module.exports = {
  getAllUsers,
  getUserById,
  usernameExists,
  createUser,
  updateUser,
  deleteUser,
  getAllPermissions,
  getUserPermissions,
  replaceUserPermissions,
  savePermission,
  deletePermission,
  copyUserPermissions,
};
