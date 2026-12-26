// ════════════════════════════════════════════════════════════════════
//  Module J — استعلامات تقارير CRM والتقويم وملف العميل وسجل
//  التواصلات. نفس جداول/فيوهات بلازور على أساس الويب 301b3e9:
//  vw_SalesOpportunities وvw_CustomerInteractions وvw_CRM_Tasks
//  وLeadsCRM وCustomerInteractions وContactStatus وCRM_Tasks.
//  أسماء الأعمدة الفيزيائية كما في EF (حساسية حالة الأحرف):
//  OpportunityID وPartyID وEmployeeID وStageID وSourceID وStatusID
//  وLeadId وLeadInteractionId وEmployeeId (في LeadInteractions)،
//  بينما عمود الليد في CRM_Tasks هو LeadID (حالة أحرف مختلفة).
//  TaskScope قيمه: Opportunity/Lead/General/Recovery فقط.
//  كل القيم مُعامَلة — لا دمج نصي لمدخلات العميل أبدًا.
// ════════════════════════════════════════════════════════════════════

const { sql, connectDB } = require('../../core/database');
const logic = require('./crm-reports.logic');

const OPP_COLUMNS = `
  OpportunityID AS opportunityId,
  PartyID AS partyId,
  ClientName AS clientName,
  Phone1 AS phone,
  EmployeeID AS employeeId,
  EmployeeName AS employeeName,
  SourceID AS sourceId,
  COALESCE(SourceNameAr, SourceName) AS sourceName,
  AdTypeID AS adTypeId,
  StageID AS stageId,
  StageName AS stageNameEn,
  COALESCE(StageNameAr, StageName) AS stageName,
  StageColor AS stageColor,
  StageOrder AS stageOrder,
  StatusID AS statusId,
  COALESCE(StatusNameAr, StatusName) AS statusName,
  CategoryID AS categoryId,
  COALESCE(CategoryNameAr, CategoryName) AS categoryName,
  InterestedProduct AS interestedProduct,
  ISNULL(ExpectedValue, 0) AS expectedValue,
  Location AS location,
  FirstContactDate AS firstContactDate,
  NextFollowUpDate AS nextFollowUpDate,
  LastContactDate AS lastContactDate,
  LostReasonID AS lostReasonId,
  COALESCE(LostReasonNameAr, LostReasonName) AS lostReasonName,
  Notes AS notes,
  Guidance AS guidance,
  QuotationID AS quotationId,
  TransactionID AS transactionId,
  IsActive AS isActive,
  CreatedBy AS createdBy,
  CreatedAt AS createdAt,
  ISNULL(DaysSinceFirstContact, 0) AS daysSinceFirstContact
`;

// صفوف فرص فترة بإنشاء الفرصة (CreatedAt) كما في صفحات التقارير.
// activeOnly يختلف بصفحة الويب: أسباب الخسارة والنشاط اليومي بلا
// تصفية IsActive، وباقي تقارير الفرص بها.
async function opportunityRows({ from, to, employeeId, activeOnly = true }) {
  const pool = await connectDB();
  const request = pool.request();
  let where = 'WHERE 1 = 1';
  if (activeOnly) where += ' AND IsActive = 1';
  if (from) {
    request.input('from', sql.Date, from);
    where += ' AND CreatedAt >= @from';
  }
  if (to) {
    request.input('to', sql.Date, to);
    where += ' AND CreatedAt < DATEADD(DAY, 1, @to)';
  }
  if (employeeId) {
    request.input('employeeId', sql.Int, employeeId);
    where += ' AND EmployeeID = @employeeId';
  }
  const result = await request.query(
    `SELECT ${OPP_COLUMNS} FROM vw_SalesOpportunities ${where}`,
  );
  return result.recordset;
}

// فرص مفتوحة لحظية (متأخرات/ركود): نشطة وليست فوزًا ولا خسارة.
async function openOpportunityRows({ employeeId }) {
  const pool = await connectDB();
  const request = pool.request();
  let where = 'WHERE IsActive = 1 AND StageID NOT IN (3, 4, 5)';
  if (employeeId) {
    request.input('employeeId', sql.Int, employeeId);
    where += ' AND EmployeeID = @employeeId';
  }
  const result = await request.query(
    `SELECT ${OPP_COLUMNS} FROM vw_SalesOpportunities ${where}`,
  );
  return result.recordset;
}

// قائمة موظفي فلتر التقارير: موظفو الفرص أنفسهم كما في الويب.
async function reportEmployees() {
  const pool = await connectDB();
  const result = await pool.request().query(`
    SELECT DISTINCT EmployeeID AS id, EmployeeName AS name
    FROM vw_SalesOpportunities
    WHERE EmployeeID IS NOT NULL AND EmployeeName IS NOT NULL
    ORDER BY EmployeeName
  `);
  return result.recordset;
}

// أداء الموظفين: فرص الفترة + عدد تفاعلات كل فرصة داخل الفترة.
async function employeePerformanceRows({ from, to }) {
  const rows = await opportunityRows({ from, to, activeOnly: true });
  if (!rows.length) return rows;
  const pool = await connectDB();
  const request = pool.request();
  let where = 'WHERE 1 = 1';
  if (from) {
    request.input('from', sql.Date, from);
    where += ' AND InteractionDate >= @from';
  }
  if (to) {
    request.input('to', sql.Date, to);
    where += ' AND InteractionDate < DATEADD(DAY, 1, @to)';
  }
  const result = await request.query(`
    SELECT OpportunityID AS opportunityId, COUNT(*) AS interactionCount
    FROM CustomerInteractions ${where}
    GROUP BY OpportunityID
  `);
  const counts = new Map(result.recordset.map((r) => [r.opportunityId, r.interactionCount]));
  return rows.map((r) => ({ ...r, interactionCount: counts.get(r.opportunityId) || 0 }));
}

// طرق التواصل: أحداث التفاعل في الفترة مرتبطة بفرصتها وطريقتها
// (StatusID ← ContactStatus) كما في صفحة الويب؛ التفاعل بلا فرصة
// موجودة في الفيو يُستبعد كما هناك.
async function contactMethodEvents({ from, to }) {
  const pool = await connectDB();
  const request = pool.request();
  let where = 'WHERE 1 = 1';
  if (from) {
    request.input('from', sql.Date, from);
    where += ' AND i.InteractionDate >= @from';
  }
  if (to) {
    request.input('to', sql.Date, to);
    where += ' AND i.InteractionDate < DATEADD(DAY, 1, @to)';
  }
  const result = await request.query(`
    SELECT
      i.OpportunityID AS opportunityId,
      i.StatusID AS methodId,
      COALESCE(cs.StatusNameAr, cs.StatusName, N'غير محدد') AS methodName,
      i.InteractionDate AS interactionDate,
      o.ClientName AS clientName,
      o.EmployeeName AS employeeName,
      o.StageID AS stageId,
      COALESCE(o.StageNameAr, o.StageName) AS stageName,
      o.StageColor AS stageColor,
      ISNULL(o.ExpectedValue, 0) AS expectedValue,
      o.CreatedAt AS createdAt
    FROM CustomerInteractions i
    INNER JOIN vw_SalesOpportunities o ON o.OpportunityID = i.OpportunityID
    LEFT JOIN ContactStatus cs ON cs.StatusID = i.StatusID
    ${where}
  `);
  return result.recordset;
}

// تحويل الليدات: ليدات الفترة + فرصتها المحولة وعرضها وفاتورتها
// البيعية بأعلام القمع نفسها في صفحة الويب.
async function leadConversionRows({ from, to }) {
  const pool = await connectDB();
  const request = pool.request();
  let where = 'WHERE 1 = 1';
  if (from) {
    request.input('from', sql.Date, from);
    where += ' AND l.CreatedAt >= @from';
  }
  if (to) {
    request.input('to', sql.Date, to);
    where += ' AND l.CreatedAt < DATEADD(DAY, 1, @to)';
  }
  const result = await request.query(`
    SELECT
      l.LeadId AS leadId,
      l.FullName AS leadName,
      l.CreatedAt AS createdAt,
      l.LeadStatus AS leadStatus,
      l.RejectedReason AS rejectedReason,
      l.ConvertedOpportunityId AS convertedOpportunityId,
      o.OpportunityID AS opportunityId,
      o.ClientName AS clientName,
      o.StageID AS stageId,
      COALESCE(o.StageNameAr, o.StageName) AS stageName,
      o.StageColor AS stageColor,
      ISNULL(o.ExpectedValue, 0) AS expectedValue,
      COALESCE(o.LostReasonNameAr, o.LostReasonName) AS lostReasonName,
      q.QuotationID AS quotationId,
      q.ReferenceNumber AS quotationReference,
      q.Status AS quotationStatus,
      ISNULL(q.GrandTotal, q.TotalAmount) AS quotationValue,
      t.TransactionID AS transactionId,
      t.ReferenceNumber AS invoiceReference,
      t.InvoiceStatus AS invoiceStatus,
      t.GrandTotal AS invoiceValue
    FROM LeadsCRM l
    LEFT JOIN vw_SalesOpportunities o
      ON o.OpportunityID = l.ConvertedOpportunityId
    LEFT JOIN Quotations q ON q.QuotationID = o.QuotationID
    LEFT JOIN Transactions t
      ON t.TransactionID = o.TransactionID AND t.TransactionType = 'Sale'
    ${where}
  `);
  return result.recordset.map((r) => {
    const isConverted = r.convertedOpportunityId != null;
    const isQuoted = r.quotationId != null;
    const isInvoiced = r.transactionId != null;
    const isWon = r.opportunityId != null && (logic.isWon(r.stageId) || isInvoiced);
    const isLost = r.opportunityId != null && logic.isLost(r.stageId);
    return {
      ...r,
      isConverted,
      isQuoted,
      isInvoiced,
      isRejectedAfterQuote: isQuoted
        && String(r.quotationStatus || '').toLowerCase() === 'rejected',
      isWon,
      isLost,
      isOpen: r.opportunityId != null && !isWon && !isLost,
      expectedValue: r.expectedValue || 0,
      quotationValue: r.quotationValue || 0,
      invoiceValue: r.invoiceValue || 0,
    };
  });
}

// لقطة النشاط/اللوحة: فرص منشأة + تفاعلات + مهام مكتملة مستحقة
// (+ ليدات للوحة) في الفترة، بنطاق موظف اختياري كما في الويب:
// التفاعلات والليدات المحولة تُصفّى بفرص الموظف، والمهام بمسندها.
async function activitySnapshot({ from, to, employeeId, withLeads = false, activeOnly }) {
  const pool = await connectDB();
  const opportunities = await opportunityRows({ from, to, employeeId, activeOnly });

  const intRequest = pool.request()
    .input('from', sql.Date, from)
    .input('to', sql.Date, to);
  let intWhere = `WHERE i.InteractionDate >= @from
    AND i.InteractionDate < DATEADD(DAY, 1, @to)`;
  if (employeeId) {
    intRequest.input('employeeId', sql.Int, employeeId);
    intWhere += ` AND i.OpportunityID IN (
      SELECT OpportunityID FROM vw_SalesOpportunities WHERE EmployeeID = @employeeId)`;
  }
  const interactions = (await intRequest.query(`
    SELECT
      i.InteractionID AS interactionId,
      i.OpportunityID AS opportunityId,
      i.InteractionDate AS interactionDate,
      o.ClientName AS clientName,
      o.EmployeeName AS employeeName,
      o.StageID AS stageId,
      ISNULL(o.ExpectedValue, 0) AS expectedValue
    FROM CustomerInteractions i
    LEFT JOIN vw_SalesOpportunities o ON o.OpportunityID = i.OpportunityID
    ${intWhere}
  `)).recordset;

  const taskRequest = pool.request()
    .input('from', sql.Date, from)
    .input('to', sql.Date, to);
  let taskWhere = `WHERE DueDate >= @from AND DueDate < DATEADD(DAY, 1, @to)
    AND Status = N'مكتملة'`;
  if (employeeId) {
    taskRequest.input('employeeId', sql.Int, employeeId);
    taskWhere += ' AND AssignedTo = @employeeId';
  }
  const tasks = (await taskRequest.query(`
    SELECT TaskID AS taskId, DueDate AS dueDate, AssignedTo AS assignedTo
    FROM CRM_Tasks ${taskWhere}
  `)).recordset;

  let leads = [];
  if (withLeads) {
    const leadRequest = pool.request()
      .input('from', sql.Date, from)
      .input('to', sql.Date, to);
    let leadWhere = `WHERE CreatedAt >= @from AND CreatedAt < DATEADD(DAY, 1, @to)`;
    if (employeeId) {
      leadRequest.input('employeeId', sql.Int, employeeId);
      leadWhere += ` AND ConvertedOpportunityId IN (
        SELECT OpportunityID FROM vw_SalesOpportunities WHERE EmployeeID = @employeeId)`;
    }
    leads = (await leadRequest.query(`
      SELECT LeadId AS leadId, CreatedAt AS createdAt,
        ConvertedOpportunityId AS convertedOpportunityId
      FROM LeadsCRM ${leadWhere}
    `)).recordset;
  }

  return { opportunities, interactions, tasks, leads };
}

// ─── التقويم: مصادر TaskService.GetTasksAsync الثلاثة ───
// 1) مهام الفرص من vw_CRM_Tasks مستبعدًا نطاقي General/Lead.
// 2) متابعات الليدز من LeadInteractions غير المكتملة وغير المحولة
//    ولا المرفوضة.
// 3) مهام ليدز CRM بنطاق TaskScope=Lead مرتبطة بليد موجود.
// النطاق الزمني للقطع CrmAccessFrom على CreatedAt كما في الخدمة.
async function calendarEvents({ monthStart, monthEnd, employeeId, accessFrom }) {
  const pool = await connectDB();
  const request = pool.request()
    .input('from', sql.Date, monthStart)
    .input('to', sql.Date, monthEnd);
  const empClause = (column) => (employeeId ? ` AND ${column} = @employeeId` : '');
  const accessClause = (column) => (accessFrom ? ` AND ${column} >= @accessFrom` : '');
  if (employeeId) request.input('employeeId', sql.Int, employeeId);
  if (accessFrom) request.input('accessFrom', sql.Date, accessFrom);

  const result = await request.query(`
    SELECT * FROM (
      SELECT
        t.TaskID AS taskId,
        CAST(0 AS BIT) AS isLeadTask,
        t.OpportunityID AS opportunityId,
        NULL AS leadId,
        t.PartyID AS partyId,
        t.ClientName AS clientName,
        t.Phone AS phone,
        t.TaskDescription AS taskDescription,
        t.DueDate AS date,
        t.DueTime AS time,
        t.Priority AS priority,
        t.Status AS status,
        t.AssignedTo AS assignedTo,
        t.AssignedToName AS assignedToName,
        m.TaskScope AS taskScope
      FROM vw_CRM_Tasks t
      LEFT JOIN CRM_Tasks m ON m.TaskID = t.TaskID
      WHERE (m.TaskID IS NULL OR (m.TaskScope <> 'General' AND m.TaskScope <> 'Lead'))
        ${accessClause('t.CreatedAt')}
        ${empClause('t.AssignedTo')}

      UNION ALL

      SELECT
        i.LeadInteractionId + 1000000 AS taskId,
        CAST(1 AS BIT) AS isLeadTask,
        NULL AS opportunityId,
        i.LeadId AS leadId,
        NULL AS partyId,
        l.FullName AS clientName,
        l.Phone AS phone,
        N'متابعة Lead: ' + ISNULL(i.Summary, N'تواصل مستحق') AS taskDescription,
        i.NextFollowUpDate AS date,
        NULL AS time,
        'Normal' AS priority,
        'Pending' AS status,
        ISNULL(l.AssignedEmployeeId, i.EmployeeId) AS assignedTo,
        COALESCE(ae.FullName, ie.FullName, N'غير محدد') AS assignedToName,
        NULL AS taskScope
      FROM LeadInteractions i
      INNER JOIN LeadsCRM l ON l.LeadId = i.LeadId
      LEFT JOIN Employees ae ON ae.EmployeeID = l.AssignedEmployeeId
      LEFT JOIN Employees ie ON ie.EmployeeID = i.EmployeeId
      WHERE i.NextFollowUpDate IS NOT NULL
        AND ISNULL(i.IsCompleted, 0) = 0
        AND ISNULL(l.IsConverted, 0) = 0
        AND l.LeadStatus <> N'محول' AND l.LeadStatus <> N'مرفوض'
        ${accessClause('i.CreatedAt')}
        ${employeeId ? ' AND (l.AssignedEmployeeId = @employeeId OR i.EmployeeId = @employeeId)' : ''}

      UNION ALL

      SELECT
        t.TaskID AS taskId,
        CAST(1 AS BIT) AS isLeadTask,
        NULL AS opportunityId,
        t.LeadID AS leadId,
        NULL AS partyId,
        l.FullName AS clientName,
        l.Phone AS phone,
        t.TaskDescription AS taskDescription,
        t.DueDate AS date,
        t.DueTime AS time,
        t.Priority AS priority,
        t.Status AS status,
        t.AssignedTo AS assignedTo,
        e.FullName AS assignedToName,
        t.TaskScope AS taskScope
      FROM CRM_Tasks t
      INNER JOIN LeadsCRM l ON l.LeadId = t.LeadID
      LEFT JOIN Employees e ON e.EmployeeID = t.AssignedTo
      WHERE t.IsActive = 1 AND t.LeadID IS NOT NULL AND t.TaskScope = 'Lead'
        ${accessClause('t.CreatedAt')}
        ${empClause('t.AssignedTo')}
    ) events
    WHERE CAST(date AS DATE) >= @from AND CAST(date AS DATE) <= @to
    ORDER BY date, time, taskId
  `);
  return result.recordset.map((r) => ({
    ...r,
    isLeadTask: r.isLeadTask === true || r.isLeadTask === 1,
    title: r.isLeadTask ? 'متابعة عميل محتمل' : 'متابعة عميل',
    subtitle: r.isLeadTask
      ? (r.clientName || '—')
      : `${r.clientName || '—'} - ${r.taskDescription || ''}`,
    eventType: r.isLeadTask ? 'LeadTask' : 'Task',
    referenceId: r.isLeadTask ? r.leadId : r.opportunityId,
  }));
}

async function activeEmployees() {
  const pool = await connectDB();
  const result = await pool.request().query(`
    SELECT EmployeeID AS id, FullName AS name
    FROM Employees
    WHERE Status = N'نشط'
    ORDER BY FullName
  `);
  return result.recordset;
}

// ─── سجل التواصلات العام (InteractionService.BuildFilteredQuery) ───
// نطاق B2B: exclude = إخفاء شركات B2B، all = شركات B2B فقط،
// own = فرص المختص وشركات B2B بتفاعلاته، none = بلا تصفية (مدراء
// B2B). القطع الزمني على InteractionDate كما في الخدمة.
function interactionWhere(filters, request) {
  const clauses = [];
  if (filters.accessFrom) {
    request.input('accessFrom', sql.Date, filters.accessFrom);
    clauses.push('i.InteractionDate >= @accessFrom');
  }
  if (filters.b2bScope === 'exclude') {
    clauses.push(`NOT EXISTS (SELECT 1 FROM Parties p
      WHERE p.PartyID = i.PartyID AND ISNULL(p.IsB2B, 0) = 1)`);
  } else if (filters.b2bScope === 'all') {
    clauses.push(`EXISTS (SELECT 1 FROM Parties p
      WHERE p.PartyID = i.PartyID AND ISNULL(p.IsB2B, 0) = 1)`);
  } else if (filters.b2bScope === 'own') {
    if (!filters.ownEmployeeId) {
      clauses.push('1 = 0');
    } else {
      request.input('ownEmployeeId', sql.Int, filters.ownEmployeeId);
      clauses.push(`(i.OpportunityID IN (
          SELECT o.OpportunityID FROM SalesOpportunities o
          INNER JOIN Parties p ON p.PartyID = o.PartyID AND ISNULL(p.IsB2B, 0) = 1
          WHERE o.EmployeeID = @ownEmployeeId)
        OR (EXISTS (SELECT 1 FROM Parties p
          WHERE p.PartyID = i.PartyID AND ISNULL(p.IsB2B, 0) = 1)
          AND i.EmployeeID = @ownEmployeeId))`);
    }
  }
  const eq = (column, value, type = sql.Int, name) => {
    if (value == null) return;
    request.input(name, type, value);
    clauses.push(`${column} = @${name}`);
  };
  eq('i.OpportunityID', filters.opportunityId, sql.Int, 'opportunityId');
  eq('i.EmployeeID', filters.employeeId, sql.Int, 'employeeId');
  eq('i.SourceID', filters.sourceId, sql.Int, 'sourceId');
  eq('i.AdTypeID', filters.adTypeId, sql.Int, 'adTypeId');
  eq('i.StatusID', filters.statusId, sql.Int, 'statusId');
  eq('i.StageBeforeID', filters.stageBeforeId, sql.Int, 'stageBeforeId');
  eq('i.StageAfterID', filters.stageAfterId, sql.Int, 'stageAfterId');
  eq('i.PartyID', filters.partyId, sql.Int, 'partyId');
  if (filters.stageChangesOnly) {
    clauses.push('i.StageBeforeID IS NOT NULL AND i.StageAfterID IS NOT NULL AND i.StageBeforeID <> i.StageAfterID');
  }
  if (filters.noFollowUpOnly) clauses.push('i.NextFollowUpDate IS NULL');
  if (filters.futureOnly) clauses.push('i.InteractionDate > GETDATE()');
  if (filters.dateFrom) {
    request.input('dateFrom', sql.Date, filters.dateFrom);
    clauses.push('i.InteractionDate >= @dateFrom');
  }
  if (filters.dateTo) {
    request.input('dateTo', sql.Date, filters.dateTo);
    clauses.push('i.InteractionDate < DATEADD(DAY, 1, @dateTo)');
  }
  if (filters.search) {
    // بحث موحّد الحروف العربية كما في بلازور: نطابق على صورة
    // موحدة من الاسم والملخص والملاحظات، والهاتف بالأرقام فقط.
    const term = logic.normalizeArabic(filters.search);
    request.input('search', sql.NVarChar(200), `%${term}%`);
    const unified = (column) => `REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(
      ISNULL(${column}, N''), N'أ', N'ا'), N'إ', N'ا'), N'آ', N'ا'),
      N'ة', N'ه'), N'ى', N'ي'), N'ئ', N'ي')`;
    clauses.push(`(${unified('i.ClientName')} LIKE @search
      OR ${unified('i.Summary')} LIKE @search
      OR ${unified('i.Notes')} LIKE @search)`);
    const digits = logic.phoneDigits(filters.search);
    if (digits) {
      request.input('phoneSearch', sql.NVarChar(50), `%${digits}%`);
      clauses.push(`(REPLACE(REPLACE(REPLACE(ISNULL(i.Phone, ''), ' ', ''), '-', ''), '+', '') LIKE @phoneSearch
        OR REPLACE(REPLACE(REPLACE(ISNULL(i.AllPhones, ''), ' ', ''), '-', ''), '+', '') LIKE @phoneSearch
        OR ${unified('i.ClientName')} LIKE @search
        OR ${unified('i.Summary')} LIKE @search
        OR ${unified('i.Notes')} LIKE @search)`);
      // الشرط النصي السابق مكرر داخل OR — نحذفه ونبقي المدمج
      clauses.splice(clauses.length - 2, 1);
    }
  }
  return clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
}

const INTERACTION_COLUMNS = `
  i.InteractionID AS interactionId,
  i.OpportunityID AS opportunityId,
  i.PartyID AS partyId,
  i.ClientName AS clientName,
  i.Phone AS phone,
  i.AllPhones AS allPhones,
  i.EmployeeID AS employeeId,
  i.EmployeeName AS employeeName,
  i.SourceID AS sourceId,
  i.SourceName AS sourceName,
  i.SourceIcon AS sourceIcon,
  i.StatusID AS statusId,
  i.StatusName AS statusName,
  i.StatusNameAr AS statusNameAr,
  i.InteractionDate AS interactionDate,
  i.InteractionTime AS interactionTime,
  i.Summary AS summary,
  i.StageBeforeID AS stageBeforeId,
  i.StageBeforeName AS stageBeforeName,
  i.StageBeforeNameAr AS stageBeforeNameAr,
  i.StageBeforeColor AS stageBeforeColor,
  i.StageAfterID AS stageAfterId,
  i.StageAfterName AS stageAfterName,
  i.StageAfterNameAr AS stageAfterNameAr,
  i.StageAfterColor AS stageAfterColor,
  i.AdTypeID AS adTypeId,
  i.AdTypeName AS adTypeName,
  i.AdTypeNameAr AS adTypeNameAr,
  i.NextFollowUpDate AS nextFollowUpDate,
  i.Notes AS notes,
  i.CreatedBy AS createdBy,
  i.CreatedAt AS createdAt
`;

async function interactionLog(filters) {
  const pool = await connectDB();
  const page = Math.max(1, filters.page || 1);
  const pageSize = Math.min(100, Math.max(1, filters.pageSize || 25));

  const countRequest = pool.request();
  const countWhere = interactionWhere(filters, countRequest);
  const stats = (await countRequest.query(`
    SELECT
      COUNT(*) AS totalInteractions,
      SUM(CASE WHEN i.InteractionDate >= CAST(GETDATE() AS DATE)
        AND i.InteractionDate < DATEADD(DAY, 1, CAST(GETDATE() AS DATE))
        THEN 1 ELSE 0 END) AS todayCount,
      SUM(CASE WHEN i.InteractionDate >= DATEADD(DAY, -7, CAST(GETDATE() AS DATE))
        AND i.InteractionDate < DATEADD(DAY, 1, CAST(GETDATE() AS DATE))
        THEN 1 ELSE 0 END) AS weekCount,
      SUM(CASE WHEN i.StageBeforeID IS NOT NULL AND i.StageAfterID IS NOT NULL
        AND i.StageBeforeID <> i.StageAfterID THEN 1 ELSE 0 END) AS stageChanges,
      SUM(CASE WHEN i.NextFollowUpDate IS NULL THEN 1 ELSE 0 END) AS noFollowUp,
      COUNT(DISTINCT i.PartyID) AS uniqueClients,
      SUM(CASE WHEN i.InteractionDate > GETDATE() THEN 1 ELSE 0 END) AS futureCount
    FROM vw_CustomerInteractions i ${countWhere}
  `)).recordset[0];

  const listRequest = pool.request()
    .input('offset', sql.Int, (page - 1) * pageSize)
    .input('pageSize', sql.Int, pageSize);
  const listWhere = interactionWhere(filters, listRequest);
  // التواصلات المستقبلية في آخر الترتيب موسومة كما في الويب.
  const items = (await listRequest.query(`
    SELECT ${INTERACTION_COLUMNS},
      CASE WHEN i.InteractionDate > GETDATE() THEN 1 ELSE 0 END AS isFuture
    FROM vw_CustomerInteractions i ${listWhere}
    ORDER BY CASE WHEN i.InteractionDate > GETDATE() THEN 1 ELSE 0 END,
      i.InteractionDate DESC, i.InteractionID DESC
    OFFSET @offset ROWS FETCH NEXT @pageSize ROWS ONLY
  `)).recordset;

  return {
    items: items.map((r) => ({ ...r, isFuture: r.isFuture === 1 })),
    totalCount: stats.totalInteractions || 0,
    page,
    pageSize,
    stats: {
      totalInteractions: stats.totalInteractions || 0,
      todayCount: stats.todayCount || 0,
      weekCount: stats.weekCount || 0,
      stageChanges: stats.stageChanges || 0,
      noFollowUp: stats.noFollowUp || 0,
      uniqueClients: stats.uniqueClients || 0,
      futureCount: stats.futureCount || 0,
    },
  };
}

// قوائم فلاتر سجل التواصلات: مصادر وحالات ومراحل وموظفون نشطون.
async function interactionFilterOptions() {
  const pool = await connectDB();
  const [sources, statuses, stages, employees, adTypes] = await Promise.all([
    pool.request().query(`
      SELECT SourceID AS id, COALESCE(SourceNameAr, SourceName) AS name
      FROM ContactSources WHERE ISNULL(IsActive, 1) = 1 ORDER BY name`),
    pool.request().query(`
      SELECT StatusID AS id, COALESCE(StatusNameAr, StatusName) AS name
      FROM ContactStatus WHERE ISNULL(IsActive, 1) = 1 ORDER BY name`),
    pool.request().query(`
      SELECT StageID AS id, COALESCE(StageNameAr, StageName) AS name,
        StageColor AS color
      FROM SalesStages WHERE ISNULL(IsActive, 1) = 1 ORDER BY StageOrder, StageID`),
    activeEmployees(),
    pool.request().query(`
      SELECT AdTypeID AS id, COALESCE(AdTypeNameAr, AdTypeName) AS name
      FROM AdTypes WHERE ISNULL(IsActive, 1) = 1 ORDER BY name`),
  ]);
  return {
    sources: sources.recordset,
    statuses: statuses.recordset,
    stages: stages.recordset,
    employees,
    adTypes: adTypes.recordset,
  };
}

// ─── ملف العميل الموحد ───
async function searchCustomers({ query, includeB2b }) {
  const pool = await connectDB();
  const request = pool.request();
  const term = logic.normalizeArabic(query);
  request.input('search', sql.NVarChar(200), `%${term}%`);
  const unified = `REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(
    ISNULL(PartyName, N''), N'أ', N'ا'), N'إ', N'ا'), N'آ', N'ا'),
    N'ة', N'ه'), N'ى', N'ي'), N'ئ', N'ي')`;
  let where = `WHERE PartyName IS NOT NULL AND ${unified} LIKE @search`;
  const digits = logic.phoneDigits(query);
  if (digits) {
    request.input('phoneSearch', sql.NVarChar(50), `%${digits}%`);
    where = `WHERE PartyName IS NOT NULL AND (${unified} LIKE @search
      OR REPLACE(REPLACE(REPLACE(ISNULL(Phone, ''), ' ', ''), '-', ''), '+', '') LIKE @phoneSearch)`;
  }
  if (!includeB2b) where += ' AND ISNULL(IsB2B, 0) = 0';
  const result = await request.query(`
    SELECT TOP 30 PartyID AS partyId, PartyName AS partyName, Phone AS phone,
      City AS city, CustomerStage AS customerStage, ISNULL(IsB2B, 0) AS isB2b
    FROM Parties ${where}
    ORDER BY PartyName
  `);
  return result.recordset.map((r) => ({ ...r, isB2b: r.isB2b === 1 || r.isB2b === true }));
}

async function partyById(partyId) {
  const pool = await connectDB();
  const result = await pool.request()
    .input('partyId', sql.Int, partyId)
    .query(`
      SELECT PartyID AS partyId, PartyName AS partyName, Phone AS phone,
        Email AS email, City AS city, CustomerStage AS customerStage,
        ISNULL(IsB2B, 0) AS isB2b
      FROM Parties WHERE PartyID = @partyId
    `);
  const row = result.recordset[0];
  return row ? { ...row, isB2b: row.isB2b === 1 || row.isB2b === true } : null;
}

async function partyHasOwnOpportunity(partyId, employeeId) {
  const pool = await connectDB();
  const result = await pool.request()
    .input('partyId', sql.Int, partyId)
    .input('employeeId', sql.Int, employeeId)
    .query(`
      SELECT COUNT(*) AS c FROM SalesOpportunities
      WHERE PartyID = @partyId AND EmployeeID = @employeeId AND IsActive = 1
    `);
  return (result.recordset[0]?.c || 0) > 0;
}

async function clientFileSections(partyId, { accessFrom, canViewInvoices, canViewQuotations, canViewComplaints, canViewCost }) {
  const pool = await connectDB();
  const access = (column) => (accessFrom ? ` AND ${column} >= @accessFrom` : '');
  const bind = (request) => {
    request.input('partyId', sql.Int, partyId);
    if (accessFrom) request.input('accessFrom', sql.Date, accessFrom);
    return request;
  };

  const opportunities = (await bind(pool.request()).query(`
    SELECT ${OPP_COLUMNS} FROM vw_SalesOpportunities
    WHERE PartyID = @partyId AND IsActive = 1 ${access('CreatedAt')}
    ORDER BY CreatedAt DESC
  `)).recordset.map((r) => ({ ...r, stageNameAr: r.stageName }));

  const interactions = (await bind(pool.request()).query(`
    SELECT ${INTERACTION_COLUMNS} FROM vw_CustomerInteractions i
    WHERE i.PartyID = @partyId ${access('i.CreatedAt')}
    ORDER BY i.InteractionDate DESC
  `)).recordset;

  const tasks = (await bind(pool.request()).query(`
    SELECT
      t.TaskID AS taskId, t.OpportunityID AS opportunityId,
      t.PartyID AS partyId, t.ClientName AS clientName, t.Phone AS phone,
      t.AssignedTo AS assignedTo, t.AssignedToName AS assignedToName,
      t.TaskTypeID AS taskTypeId,
      COALESCE(t.TaskTypeNameAr, t.TaskTypeName) AS taskTypeName,
      t.TaskDescription AS taskDescription, t.DueDate AS dueDate,
      t.Priority AS priority, t.Status AS status,
      t.CompletedDate AS completedDate, t.CompletedBy AS completedBy,
      t.CompletionNotes AS completionNotes, t.IsActive AS isActive,
      t.CreatedBy AS createdBy, t.CreatedAt AS createdAt
    FROM vw_CRM_Tasks t
    WHERE t.PartyID = @partyId AND t.IsActive = 1 ${access('t.CreatedAt')}
    ORDER BY t.DueDate DESC
  `)).recordset;

  let invoices = null;
  if (canViewInvoices) {
    invoices = (await pool.request()
      .input('partyId', sql.Int, partyId)
      .query(`
        SELECT TransactionID AS transactionId,
          ReferenceNumber AS referenceNumber,
          TransactionDate AS transactionDate,
          GrandTotal AS grandTotal, PaidAmount AS paidAmount,
          InvoiceStatus AS invoiceStatus
        FROM Transactions
        WHERE PartyID = @partyId AND TransactionType = 'Sale'
        ORDER BY TransactionDate DESC
      `)).recordset;
  }

  let quotations = null;
  if (canViewQuotations) {
    quotations = (await pool.request()
      .input('partyId', sql.Int, partyId)
      .query(`
        SELECT q.QuotationID AS quotationId,
          q.ReferenceNumber AS referenceNumber,
          q.QuotationDate AS quotationDate, q.ValidUntil AS validUntil,
          q.Status AS status, q.TotalAmount AS totalAmount,
          q.GrandTotal AS grandTotal,
          d.ProductID AS productId, pr.ProductName AS productName,
          d.Quantity AS quantity, d.UnitPrice AS unitPrice,
          d.TotalAmount AS lineTotal
          ${canViewCost ? ', pr.PurchasePrice AS purchasePrice' : ''}
        FROM Quotations q
        LEFT JOIN QuotationDetails d ON d.QuotationID = q.QuotationID
        LEFT JOIN Products pr ON pr.ProductID = d.ProductID
        WHERE q.PartyID = @partyId
        ORDER BY q.QuotationDate DESC, d.QuotationDetailID
      `)).recordset;
    // تجميع بنود كل عرض؛ التكلفة والربح لأصحاب التكلفة فقط
    // (Admin/AccountManager/Accountant/Factory) — لا تُرسل لغيرهم
    // أصلًا، تشديدًا على قاعدة التكلفة المقررة.
    const grouped = new Map();
    for (const row of quotations) {
      if (!grouped.has(row.quotationId)) {
        grouped.set(row.quotationId, {
          quotationId: row.quotationId,
          referenceNumber: row.referenceNumber,
          quotationDate: row.quotationDate,
          validUntil: row.validUntil,
          status: row.status,
          totalAmount: row.totalAmount,
          grandTotal: row.grandTotal,
          lines: [],
        });
      }
      if (row.productId != null) {
        const line = {
          productId: row.productId,
          productName: row.productName,
          quantity: row.quantity,
          unitPrice: row.unitPrice,
          lineTotal: row.lineTotal,
        };
        if (canViewCost) {
          line.purchasePrice = row.purchasePrice;
          line.profit = row.purchasePrice != null
            ? Math.round(((row.unitPrice || 0) - row.purchasePrice) * (row.quantity || 0) * 100) / 100
            : null;
        }
        grouped.get(row.quotationId).lines.push(line);
      }
    }
    quotations = [...grouped.values()].map((q) => {
      if (!canViewCost) return q;
      const profit = q.lines.reduce((acc, l) => acc + (l.profit || 0), 0);
      const total = q.grandTotal ?? q.totalAmount ?? 0;
      return {
        ...q,
        profit: Math.round(profit * 100) / 100,
        profitPercent: total > 0 ? Math.round((profit / total) * 10000) / 100 : 0,
      };
    });
  }

  let complaints = null;
  if (canViewComplaints) {
    complaints = (await pool.request()
      .input('partyId', sql.Int, partyId)
      .query(`
        SELECT TOP 100
          c.ComplaintID AS complaintId, c.Subject AS subject,
          c.Details AS details, c.Priority AS priority, c.Status AS status,
          ct.TypeNameAr AS complaintType, c.ComplaintDate AS complaintDate,
          c.SolvedDate AS solvedDate, e.FullName AS employeeName,
          c.CreatedAt AS createdAt
        FROM Complaints c
        LEFT JOIN ComplaintTypes ct ON ct.TypeID = c.TypeID
        LEFT JOIN Employees e ON e.EmployeeID = c.AssignedTo
        WHERE c.PartyID = @partyId AND ISNULL(c.IsActive, 1) = 1
        ORDER BY c.CreatedAt DESC
      `)).recordset;
  }

  return { opportunities, interactions, tasks, invoices, quotations, complaints };
}

module.exports = {
  opportunityRows,
  openOpportunityRows,
  reportEmployees,
  employeePerformanceRows,
  contactMethodEvents,
  leadConversionRows,
  activitySnapshot,
  calendarEvents,
  activeEmployees,
  interactionLog,
  interactionFilterOptions,
  searchCustomers,
  partyById,
  partyHasOwnOpportunity,
  clientFileSections,
};
