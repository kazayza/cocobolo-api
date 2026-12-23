// ═══════════════════════════════════════════════════════════
// سجل التدقيق — مرآة AuditService في بلازور (قائمة مرقّمة +
// تفاصيل + لوحة + قوائم + تصدير). التطهير (Purge) لا يُبنى
// في الموبايل: حذف جماعي مدمّر يبقى في الويب ببوابته.
// الجدول Audit_Log وعمود المعرّف AuditID (db24804Context).
// ═══════════════════════════════════════════════════════════
const { sql, connectDB } = require('../../core/database');
const { normSql, likePattern } = require('../../shared/arabic-search');

const LIST_SELECT = `
  SELECT AuditID AS AuditId, TableName, ActionType, PrimaryKeyValue,
    ActionDate, LoginName, AppName, HostName, AccessUserName,
    CASE WHEN OldData IS NULL THEN CAST(0 AS bit) ELSE CAST(1 AS bit) END AS HasOldData,
    CASE WHEN NewData IS NULL THEN CAST(0 AS bit) ELSE CAST(1 AS bit) END AS HasNewData
  FROM Audit_Log
`;

function buildWhere(request, filter) {
  const where = ['1 = 1'];
  if (filter.dateFrom) {
    request.input('dateFrom', sql.Date, filter.dateFrom);
    where.push('ActionDate >= @dateFrom');
  }
  if (filter.dateTo) {
    request.input('dateTo', sql.Date, filter.dateTo);
    where.push('ActionDate < DATEADD(DAY, 1, @dateTo)');
  }
  if (filter.tableName) {
    request.input('tableName', sql.NVarChar(128), filter.tableName);
    where.push('TableName = @tableName');
  }
  if (filter.actionType) {
    request.input('actionType', sql.NVarChar(100), filter.actionType);
    where.push('ActionType = @actionType');
  }
  if (filter.userName) {
    request.input('userName', sql.NVarChar(200), filter.userName);
    where.push('(LoginName = @userName OR AccessUserName = @userName)');
  }
  if (filter.searchText && String(filter.searchText).trim()) {
    request.input('search', sql.NVarChar(200), likePattern(filter.searchText));
    where.push(`(${normSql('PrimaryKeyValue')} LIKE @search OR ${normSql('OldData')} LIKE @search OR ${normSql('NewData')} LIKE @search OR ${normSql('LoginName')} LIKE @search)`);
  }
  return where.join(' AND ');
}

async function getLogs(filter) {
  const pool = await connectDB();
  const page = Math.max(1, Number(filter.page) || 1);
  const pageSize = Math.min(200, Math.max(1, Number(filter.pageSize) || 50));

  const countRequest = pool.request();
  const countWhere = buildWhere(countRequest, filter);
  const count = await countRequest.query(
    `SELECT COUNT(*) AS C FROM Audit_Log WHERE ${countWhere}`,
  );

  const request = pool.request();
  const where = buildWhere(request, filter);
  request.input('offset', sql.Int, (page - 1) * pageSize);
  request.input('pageSize', sql.Int, pageSize);
  const items = await request.query(`
    ${LIST_SELECT} WHERE ${where}
    ORDER BY ActionDate DESC, AuditID DESC
    OFFSET @offset ROWS FETCH NEXT @pageSize ROWS ONLY
  `);
  return {
    items: items.recordset,
    totalCount: count.recordset[0].C,
    page,
    pageSize,
  };
}

async function getById(id) {
  const pool = await connectDB();
  const result = await pool.request()
    .input('id', sql.BigInt, id)
    .query(`
      SELECT AuditID AS AuditId, TableName, ActionType, PrimaryKeyValue,
        OldData, NewData, ActionDate, LoginName, AppName, HostName,
        AccessUserName
      FROM Audit_Log WHERE AuditID = @id
    `);
  return result.recordset[0] || null;
}

async function getDashboard(days = 30) {
  const pool = await connectDB();
  const safeDays = Math.min(365, Math.max(1, Number(days) || 30));
  const totals = await pool.request()
    .input('days', sql.Int, safeDays)
    .query(`
      SELECT
        COUNT(*) AS TotalLogs,
        SUM(CASE WHEN ActionDate >= CAST(GETDATE() AS DATE) THEN 1 ELSE 0 END) AS TodayLogs,
        SUM(CASE WHEN ActionDate >= DATEADD(DAY, -7, CAST(GETDATE() AS DATE)) THEN 1 ELSE 0 END) AS Last7DaysLogs,
        SUM(CASE WHEN ActionDate >= DATEADD(DAY, -@days, CAST(GETDATE() AS DATE)) THEN 1 ELSE 0 END) AS Last30DaysLogs,
        SUM(CASE WHEN ActionType IN (N'INSERT', N'Insert') THEN 1 ELSE 0 END) AS InsertCount,
        SUM(CASE WHEN ActionType IN (N'UPDATE', N'Update') THEN 1 ELSE 0 END) AS UpdateCount,
        SUM(CASE WHEN ActionType IN (N'DELETE', N'Delete') THEN 1 ELSE 0 END) AS DeleteCount
      FROM Audit_Log
    `);
  const t = totals.recordset[0];
  const topUsers = await pool.request()
    .input('days', sql.Int, safeDays)
    .query(`
      SELECT TOP 7 LoginName AS UserName, COUNT(*) AS [Count],
        MAX(ActionDate) AS LastActionAt
      FROM Audit_Log
      WHERE ActionDate >= DATEADD(DAY, -@days, CAST(GETDATE() AS DATE))
        AND LoginName IS NOT NULL
      GROUP BY LoginName ORDER BY COUNT(*) DESC
    `);
  const topTables = await pool.request()
    .input('days', sql.Int, safeDays)
    .query(`
      SELECT TOP 8 TableName, COUNT(*) AS [Count]
      FROM Audit_Log
      WHERE ActionDate >= DATEADD(DAY, -@days, CAST(GETDATE() AS DATE))
      GROUP BY TableName ORDER BY COUNT(*) DESC
    `);
  const daily = await pool.request().query(`
    SELECT CAST(ActionDate AS DATE) AS [Date], COUNT(*) AS Total,
      SUM(CASE WHEN ActionType IN (N'INSERT', N'Insert') THEN 1 ELSE 0 END) AS [Insert],
      SUM(CASE WHEN ActionType IN (N'UPDATE', N'Update') THEN 1 ELSE 0 END) AS [Update],
      SUM(CASE WHEN ActionType IN (N'DELETE', N'Delete') THEN 1 ELSE 0 END) AS [Delete]
    FROM Audit_Log
    WHERE ActionDate >= DATEADD(DAY, -13, CAST(GETDATE() AS DATE))
    GROUP BY CAST(ActionDate AS DATE)
  `);
  const byDay = new Map(daily.recordset.map((r) => [
    new Date(r.Date).toISOString().slice(0, 10), r,
  ]));
  const dailyActivity = [];
  for (let i = 13; i >= 0; i -= 1) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const key = d.toISOString().slice(0, 10);
    const row = byDay.get(key);
    dailyActivity.push({
      Date: key,
      Label: `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`,
      Total: row?.Total || 0,
      Insert: row?.Insert || 0,
      Update: row?.Update || 0,
      Delete: row?.Delete || 0,
    });
  }
  const recent = await pool.request().query(`
    SELECT TOP 10 AuditID AS AuditId, TableName, ActionType,
      PrimaryKeyValue, ActionDate, LoginName,
      CASE WHEN OldData IS NULL THEN CAST(0 AS bit) ELSE CAST(1 AS bit) END AS HasOldData,
      CASE WHEN NewData IS NULL THEN CAST(0 AS bit) ELSE CAST(1 AS bit) END AS HasNewData
    FROM Audit_Log ORDER BY ActionDate DESC, AuditID DESC
  `);
  return {
    TotalLogs: t.TotalLogs || 0,
    TodayLogs: t.TodayLogs || 0,
    Last7DaysLogs: t.Last7DaysLogs || 0,
    Last30DaysLogs: t.Last30DaysLogs || 0,
    InsertCount: t.InsertCount || 0,
    UpdateCount: t.UpdateCount || 0,
    DeleteCount: t.DeleteCount || 0,
    OtherCount: (t.TotalLogs || 0)
      - ((t.InsertCount || 0) + (t.UpdateCount || 0) + (t.DeleteCount || 0)),
    TopUsers: topUsers.recordset,
    TopTables: topTables.recordset,
    DailyActivity: dailyActivity,
    RecentLogs: recent.recordset,
  };
}

async function getLookups() {
  const pool = await connectDB();
  const tables = await pool.request().query(`
    SELECT DISTINCT TOP 100 TableName FROM Audit_Log
    WHERE ActionDate >= DATEADD(DAY, -90, CAST(GETDATE() AS DATE))
    ORDER BY TableName
  `);
  const actions = await pool.request().query(`
    SELECT DISTINCT ActionType FROM Audit_Log
    WHERE ActionType IS NOT NULL ORDER BY ActionType
  `);
  const users = await pool.request().query(`
    SELECT DISTINCT TOP 100 LoginName FROM Audit_Log
    WHERE ActionDate >= DATEADD(DAY, -90, CAST(GETDATE() AS DATE))
      AND LoginName IS NOT NULL
    ORDER BY LoginName
  `);
  return {
    Tables: tables.recordset.map((r) => r.TableName),
    Actions: actions.recordset.map((r) => r.ActionType),
    UserNames: users.recordset.map((r) => r.LoginName),
  };
}

// تصدير CSV بـ BOM (لا مكتبة xlsx في الـ API) بأعمدة بلازور
// نفسها، بسقف 5000 صف حمايةً للذاكرة (بلازور بلا سقف).
const EXPORT_HEADERS = ['ID', 'التاريخ', 'المستخدم', 'الجدول', 'العملية', 'المعرّف', 'الجهاز'];

function csvCell(value) {
  return `"${String(value ?? '').replace(/"/g, '""')}"`;
}

function buildAuditCsv(rows) {
  const lines = [EXPORT_HEADERS.map(csvCell).join(',')];
  for (const r of rows) {
    const date = r.ActionDate
      ? new Date(r.ActionDate).toISOString().slice(0, 19).replace('T', ' ')
      : '';
    lines.push([
      r.AuditId, date, r.LoginName || '', r.TableName,
      r.ActionType || '', r.PrimaryKeyValue || '', r.HostName || '',
    ].map(csvCell).join(','));
  }
  return lines.join('\r\n');
}

async function exportRows(filter) {
  const pool = await connectDB();
  const request = pool.request();
  const where = buildWhere(request, filter);
  const result = await request.query(`
    SELECT TOP 5000 AuditID AS AuditId, ActionDate, LoginName,
      TableName, ActionType, PrimaryKeyValue, HostName
    FROM Audit_Log WHERE ${where}
    ORDER BY ActionDate DESC, AuditID DESC
  `);
  return result.recordset;
}

module.exports = {
  getLogs,
  getById,
  getDashboard,
  getLookups,
  exportRows,
  buildAuditCsv,
  EXPORT_HEADERS,
};
