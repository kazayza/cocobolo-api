// جلب الصفوف الخام للوحة التسويق — نفس مصادر
// MarketingDashboardService.GetDashboardAsync في بلازور:
// اللييدز والفرص النشطة وفواتير البيع ومصروفات مجموعة
// «اعلانات» وفروعها، للفترة والسابقة لها بطولها نفسه.
const { sql, connectDB } = require('../../core/database');
const { computeDashboard } = require('./marketing.compute');

async function marketingGroupIds(pool) {
  const result = await pool.request().query(
    'SELECT ExpenseGroupID, ExpenseGroupName, ParentGroupID FROM ExpenseGroups',
  );
  const groups = result.recordset;
  const root = groups.find((g) => String(g.ExpenseGroupName || '').includes('اعلان'));
  if (!root) return [29];
  const ids = new Set();
  const collect = (id) => {
    if (ids.has(id)) return;
    ids.add(id);
    for (const g of groups) if (g.ParentGroupID === id) collect(g.ExpenseGroupID);
  };
  collect(root.ExpenseGroupID);
  return [...ids];
}

async function fetchWindow(pool, from, to, groupIds) {
  const bind = (request) => request
    .input('from', sql.Date, from)
    .input('to', sql.Date, to);
  const leads = await bind(pool.request()).query(`
    SELECT LeadId, LeadDate, LeadStatus, IsConverted, ConvertedPartyId,
      ConvertedOpportunityId, FormId, Platform, AdSetName, AdName,
      AssignedEmployeeId
    FROM LeadsCRM
    WHERE LeadDate >= @from AND LeadDate < DATEADD(DAY, 1, @to)
  `);
  const opps = await bind(pool.request()).query(`
    SELECT OpportunityID, PartyID, StageID, CreatedAt, TransactionID,
      SourceID, EmployeeID
    FROM SalesOpportunities
    WHERE CreatedAt >= @from AND CreatedAt < DATEADD(DAY, 1, @to) AND IsActive = 1
  `);
  const sales = await bind(pool.request()).query(`
    SELECT TransactionID, TransactionDate, ReferenceNumber,
      ISNULL(NetTotalAmount, 0) AS NetTotalAmount, PartyID
    FROM Transactions
    WHERE TransactionType = N'Sale'
      AND TransactionDate >= @from AND TransactionDate < DATEADD(DAY, 1, @to)
  `);
  const expenses = await bind(pool.request()).query(`
    SELECT ExpenseDate, Amount, Notes, ExpenseName
    FROM Expenses
    WHERE ExpenseDate >= @from AND ExpenseDate < DATEADD(DAY, 1, @to)
      AND ExpenseGroupID IN (${groupIds.map((id) => Number(id)).join(',')})
  `);
  return {
    leads: leads.recordset,
    opps: opps.recordset,
    sales: sales.recordset,
    expenses: expenses.recordset,
  };
}

async function getMarketingDashboard(dateFrom, dateTo, channel = 'all') {
  const pool = await connectDB();
  const from = new Date(dateFrom); from.setHours(0, 0, 0, 0);
  const to = new Date(dateTo); to.setHours(0, 0, 0, 0);
  const days = Math.round((to - from) / 86400000) + 1;
  const prevTo = new Date(from.getTime() - 86400000);
  const prevFrom = new Date(from.getTime() - days * 86400000);

  const groupIds = await marketingGroupIds(pool);
  const current = await fetchWindow(pool, from, to, groupIds);
  const previous = await fetchWindow(pool, prevFrom, prevTo, groupIds);

  const sources = await pool.request().query(`
    SELECT SourceID, SourceName, SourceNameAr
    FROM ContactSources WHERE IsActive = 1 ORDER BY SourceID
  `);
  const salesUsers = await pool.request().query(`
    SELECT UserID AS UserId, employeeID AS EmployeeId
    FROM Users WHERE IsActive = 1 AND Role = N'Sales'
  `);
  const employeeNames = new Map();
  const empIds = salesUsers.recordset.map((u) => u.EmployeeId).filter(Boolean);
  if (empIds.length) {
    const emps = await pool.request().query(`
      SELECT EmployeeID, FullName FROM Employees
      WHERE EmployeeID IN (${empIds.map((id) => Number(id)).join(',')})
    `);
    for (const e of emps.recordset) employeeNames.set(e.EmployeeID, e.FullName);
  }
  const partyNames = new Map();
  const partyIds = [...new Set(current.sales.map((s) => s.PartyID))];
  if (partyIds.length) {
    const parties = await pool.request().query(`
      SELECT PartyID, PartyName FROM Parties
      WHERE PartyID IN (${partyIds.map((id) => Number(id)).join(',')})
    `);
    for (const p of parties.recordset) partyNames.set(p.PartyID, p.PartyName);
  }

  return computeDashboard({
    leads: current.leads,
    prevLeads: previous.leads,
    opps: current.opps,
    prevOpps: previous.opps,
    sales: current.sales,
    prevSales: previous.sales,
    expenses: current.expenses,
    prevExpenses: previous.expenses,
    sources: sources.recordset,
    salesUsers: salesUsers.recordset,
    employeeNames,
    partyNames,
  }, from, to, channel);
}

module.exports = { getMarketingDashboard };
