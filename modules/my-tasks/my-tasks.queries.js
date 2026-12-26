const { sql, connectDB } = require('../../core/database');
const policy = require('../../shared/authorization.policy');
const crmScope = require('../../shared/crm-scope');
const { normSql, likePattern } = require('../../shared/arabic-search');
const { resolveBranchScope, refForTask } = require('./my-tasks.scope');

// ════════════════════════════════════════════════════════════════════
//  «مهامي» الموحدة — تجميع قراءة فقط فوق الموجود فعلًا، بلا جداول
//  ولا أعمدة جديدة:
//   - مهام النظام والتكليفات العامة صفوف CRM_Tasks نفسها، والفاصل
//     القائم TaskScope = 'General' للتكليفات العامة وما عداه نظام.
//   - فرع المسؤول = Employees.BranchID لموظف AssignedTo، وهو عمود
//     العزل والفلتر في تبويب «فرعي». المهمة الحالية لها مسؤول واحد
//     (AssignedTo مفرد في المخطط القائم)؛ assignees مصفوفة حتى
//     يستوعب العقد تعددًا مستقبليًا، وتظهر المهمة تحت فرع مسؤولها.
//   - فرع المستند عمود منفصل يُشتق من المستند المرتبط حيث توجد
//     بيانات حقيقية: Transactions.BranchId للفاتورة/التسليمة/أمر
//     التشغيل، وفرع مخزن عرض السعر، وفرع معاملة أمر تنفيذ مرحلة
//     الإنتاج. لا فرع معروفًا للعميل/الفرصة/الليد/الصيانة في
//     المخطط الحالي فيعود null صراحة بدل اختراع قيمة.
//   - الفريق = التسلسل الإداري تحت الموظف عبر Employees.
//     DirectManagerID (مباشرون ومن تحتهم، بلا الموظف نفسه).
//   - مدير الفرع = Branches.ManagerEmployeeID؛ لا دور BranchManager
//     في الأدوار القائمة. كل الفروع للأدمن والمدير العام فقط.
//  صلاحيات المصدر بنمط المشروع القائم: مهام النظام خلف
//  frmDailyTasks:View مع قطع CrmAccessFrom على CreatedAt كما في
//  /api/tasks، والتكليفات العامة لأي جلسة كما في /api/tasks/general
//  (نطاق التبويب نفسه هو الحارس هنا). من لا يرى مهام النظام لا
//  تظهر له في أي تبويب ولا في أي عدّاد.
// ════════════════════════════════════════════════════════════════════

const SOURCE_EXPR = `CASE WHEN ISNULL(t.TaskScope, N'') = N'General'
  THEN N'general' ELSE N'system' END`;
const OPEN_EXPR = `CASE WHEN UPPER(ISNULL(t.Status, N''))
  IN (N'COMPLETED', N'CANCELLED') THEN 0 ELSE 1 END`;

// فرع المستند المرتبط (انظر الترويسة) — null حيث لا بيانات فرع.
const DOCUMENT_BRANCH_EXPR = `CASE
  WHEN t.LinkedEntityType IN (N'Invoice', N'Delivery', N'JobOrder')
    THEN (SELECT tr.BranchId FROM Transactions tr
          WHERE tr.TransactionID = t.LinkedEntityId)
  WHEN t.LinkedEntityType = N'Quotation'
    THEN (SELECT w.BranchID FROM Quotations q
          LEFT JOIN Warehouses w ON w.WarehouseID = q.WarehouseID
          WHERE q.QuotationID = t.LinkedEntityId)
  WHEN t.LinkedEntityType = N'ProductionStage'
    THEN (SELECT tr.BranchId FROM ProductionStages s
          JOIN ProductionPlans pp ON pp.PlanId = s.PlanId
          LEFT JOIN ExecutionOrders eo
            ON eo.ExecutionOrderId = pp.ExecutionOrderId
          LEFT JOIN Transactions tr
            ON tr.TransactionID = eo.TransactionId
          WHERE s.StageId = t.LinkedEntityId)
  ELSE NULL END`;

// التسلسل الإداري تحت موظف الجلسة، بحارس مسار ضد أي دورة بيانات
// في DirectManagerID حتى لا يدور الاستعلام بلا نهاية.
const TEAM_CTE = `
  WITH Team AS (
    SELECT EmployeeID,
      CAST(N',' + CAST(EmployeeID AS NVARCHAR(20)) + N',' AS NVARCHAR(MAX)) AS Path
    FROM Employees
    WHERE DirectManagerID = @empId AND EmployeeID <> @empId
    UNION ALL
    SELECT e.EmployeeID,
      CAST(tm.Path + CAST(e.EmployeeID AS NVARCHAR(20)) + N',' AS NVARCHAR(MAX))
    FROM Employees e
    INNER JOIN Team tm ON e.DirectManagerID = tm.EmployeeID
    WHERE e.EmployeeID <> @empId
      AND tm.Path NOT LIKE N'%,' + CAST(e.EmployeeID AS NVARCHAR(20)) + N',%'
  )`;

function baseFrom() {
  return `
    FROM CRM_Tasks t
    LEFT JOIN Employees e ON e.EmployeeID = t.AssignedTo
    LEFT JOIN Branches ab ON ab.BranchID = e.BranchID
    LEFT JOIN TaskTypes tt ON tt.TaskTypeID = t.TaskTypeID
    LEFT JOIN Parties p ON p.PartyID = t.PartyID
    LEFT JOIN LeadsCRM l ON l.LeadId = t.LeadID
    CROSS APPLY (SELECT ${DOCUMENT_BRANCH_EXPR} AS DocBranchId) doc
    LEFT JOIN Branches db ON db.BranchID = doc.DocBranchId`;
}

// شروط الرؤية المشتركة لكل التبويبات والعدّادات.
function visibilityWhere() {
  return `
    WHERE t.IsActive = 1
      AND (${SOURCE_EXPR} = N'general'
        OR (@canSeeSystem = 1
          AND (@accessFrom IS NULL OR t.CreatedAt >= @accessFrom)))`;
}

function bindVisibility(request, ctx) {
  return request
    .input('empId', sql.Int, ctx.employeeId)
    .input('canSeeSystem', sql.Bit, ctx.canSeeSystem ? 1 : 0)
    .input('accessFrom', sql.DateTime, ctx.accessFrom);
}

// شرط تبويب «فرعي» داخل النطاق المحسوم خادميًا. allowedBranchIds
// null تعني كل الفروع (أدمن/مدير عام)؛ [] تعني لا شيء إطلاقًا.
// المهمة بلا فرع مسؤول لا تنتمي لأي فرع فلا تظهر في هذا التبويب.
function branchCondition(request, branchScope, { withFilter }) {
  const { allowedBranchIds, filterBranchId } = branchScope;
  if (withFilter && filterBranchId) {
    request.input('filterBranchId', sql.Int, filterBranchId);
    return 'e.BranchID = @filterBranchId';
  }
  if (allowedBranchIds === null) return 'e.BranchID IS NOT NULL';
  if (!allowedBranchIds.length) return '1 = 0';
  const names = allowedBranchIds.map((id, i) => {
    request.input(`allowedBranch${i}`, sql.Int, id);
    return `@allowedBranch${i}`;
  });
  return `e.BranchID IN (${names.join(', ')})`;
}

function tabCondition(request, tab, branchScope) {
  switch (tab) {
    case 'system':
      return `t.AssignedTo = @empId AND ${SOURCE_EXPR} = N'system'`;
    case 'general':
      return `t.AssignedTo = @empId AND ${SOURCE_EXPR} = N'general'`;
    case 'team':
      return 't.AssignedTo IN (SELECT EmployeeID FROM Team)';
    case 'branch':
      return branchCondition(request, branchScope, { withFilter: true });
    case 'all':
    default:
      return 't.AssignedTo = @empId';
  }
}

async function loadScopeContext(pool, auth, requestedBranchId) {
  // بلا موظف مرتبط بالحساب لا مهام شخصية ولا فريق ولا فرع؛
  // -1 قيمة صادقة تُصفّي كل شيء بدل 0 التي تعني «بلا فلتر» تاريخيًا.
  const employeeId = Number(auth?.employeeId) > 0
    ? Number(auth.employeeId)
    : -1;
  const canSeeAllBranches = policy.roles.admin(auth)
    || policy.roles.generalManager(auth);

  let ownBranchId = null;
  let managedBranchIds = [];
  if (employeeId > 0) {
    const [own, managed] = await Promise.all([
      pool.request()
        .input('empId', sql.Int, employeeId)
        .query('SELECT BranchID FROM Employees WHERE EmployeeID = @empId'),
      pool.request()
        .input('empId', sql.Int, employeeId)
        .query(`SELECT BranchID FROM Branches
          WHERE ManagerEmployeeID = @empId AND IsActive = 1
          ORDER BY BranchNameAr`),
    ]);
    ownBranchId = own.recordset[0]?.BranchID ?? null;
    managedBranchIds = managed.recordset.map((r) => r.BranchID);
  }

  const branchScope = resolveBranchScope({
    canSeeAllBranches,
    managedBranchIds,
    ownBranchId,
    requestedBranchId,
  });

  return {
    employeeId,
    canSeeAllBranches,
    canSeeSystem: policy.crm.tasks.canView(auth),
    accessFrom: crmScope.getCrmAccessFrom(auth),
    branchScope,
  };
}

async function loadBranches(pool, ctx) {
  const { allowedBranchIds } = ctx.branchScope;
  if (allowedBranchIds === null) {
    const result = await pool.request().query(`
      SELECT BranchID AS id, BranchNameAr AS name
      FROM Branches WHERE IsActive = 1 ORDER BY BranchNameAr`);
    return result.recordset;
  }
  if (!allowedBranchIds.length) return [];
  const request = pool.request();
  const names = allowedBranchIds.map((id, i) => {
    request.input(`branch${i}`, sql.Int, id);
    return `@branch${i}`;
  });
  const result = await request.query(`
    SELECT BranchID AS id, BranchNameAr AS name
    FROM Branches WHERE BranchID IN (${names.join(', ')})
    ORDER BY BranchNameAr`);
  return result.recordset;
}

// عدّادات مفتوحة فقط، داخل نطاق عزل المستخدم، ولا تتأثر ببحث
// العميل ولا بفلتر branchId (هي شارات التبويبات لا نتيجة الفلتر).
async function loadCounts(pool, ctx) {
  const request = bindVisibility(pool.request(), ctx);
  const branch = branchCondition(request, ctx.branchScope, { withFilter: false });
  const result = await request.query(`
    ${TEAM_CTE}
    SELECT
      SUM(CASE WHEN t.AssignedTo = @empId THEN 1 ELSE 0 END) AS allCount,
      SUM(CASE WHEN t.AssignedTo = @empId
        AND ${SOURCE_EXPR} = N'system' THEN 1 ELSE 0 END) AS systemCount,
      SUM(CASE WHEN t.AssignedTo = @empId
        AND ${SOURCE_EXPR} = N'general' THEN 1 ELSE 0 END) AS generalCount,
      SUM(CASE WHEN t.AssignedTo IN (SELECT EmployeeID FROM Team)
        THEN 1 ELSE 0 END) AS teamCount,
      SUM(CASE WHEN ${branch} THEN 1 ELSE 0 END) AS branchCount
    ${baseFrom()}
    ${visibilityWhere()}
      AND ${OPEN_EXPR} = 1
    OPTION (MAXRECURSION 100)`);
  const row = result.recordset[0] || {};
  const num = (v) => Number(v) || 0;
  return {
    all: num(row.allCount),
    system: num(row.systemCount),
    general: num(row.generalCount),
    team: num(row.teamCount),
    branch: num(row.branchCount),
  };
}

function mapItem(row) {
  const source = row.Source;
  const assignees = row.AssignedTo
    ? [{
      id: row.AssignedTo,
      name: row.AssignedToName ?? null,
      branchId: row.AssigneeBranchId ?? null,
      branchName: row.AssigneeBranchName ?? null,
    }]
    : [];
  const ref = refForTask({
    source,
    id: row.TaskID,
    opportunityId: row.OpportunityID ?? null,
    leadId: row.LeadID ?? null,
    partyId: row.PartyID ?? null,
  });
  return {
    id: row.TaskID,
    source,
    title: row.LinkedEntityTitle
      || row.ClientName
      || row.LeadName
      || row.TaskTypeNameAr
      || row.TaskTypeName
      || (source === 'general' ? 'تكليف عام' : 'مهمة نظام'),
    description: row.TaskDescription ?? null,
    status: row.Status ?? null,
    priority: row.Priority ?? null,
    dueDate: row.DueDate ?? null,
    dueTime: row.DueTime ?? null,
    createdAt: row.CreatedAt ?? null,
    isOpen: row.IsOpen === true || row.IsOpen === 1,
    assignees,
    assigneeBranchNames: [...new Set(
      assignees.map((a) => a.branchName).filter(Boolean),
    )],
    documentBranchId: row.DocumentBranchId ?? null,
    documentBranchName: row.DocumentBranchName ?? null,
    refType: ref.refType,
    refId: ref.refId,
    route: ref.route,
    // إضافات موثقة فوق العقد: ربط المستند كما هو مخزن، واسم العميل.
    linkedEntityType: row.LinkedEntityType ?? null,
    linkedEntityId: row.LinkedEntityId ?? null,
    linkedEntityTitle: row.LinkedEntityTitle ?? null,
    clientName: row.ClientName ?? row.LeadName ?? null,
  };
}

async function loadItems(pool, ctx, { tab, search, limit }) {
  const request = bindVisibility(pool.request(), ctx)
    .input('limit', sql.Int, limit);
  let where = `${visibilityWhere()} AND (${tabCondition(request, tab, ctx.branchScope)})`;
  if (search) {
    request.input('search', sql.NVarChar(160), likePattern(search));
    const columns = [
      't.TaskDescription', 't.LinkedEntityTitle', 'p.PartyName',
      'l.FullName', 'e.FullName', 'tt.TaskTypeNameAr', 'tt.TaskTypeName',
    ];
    where += ` AND (${columns
      .map((c) => `${normSql(c)} LIKE @search ESCAPE '\\'`)
      .join(' OR ')})`;
  }
  const result = await request.query(`
    ${TEAM_CTE}
    SELECT TOP (@limit)
      t.TaskID, ${SOURCE_EXPR} AS Source,
      t.TaskDescription, t.Status, t.Priority,
      t.DueDate, t.DueTime, t.CreatedAt,
      ${OPEN_EXPR} AS IsOpen,
      t.AssignedTo, e.FullName AS AssignedToName,
      e.BranchID AS AssigneeBranchId, ab.BranchNameAr AS AssigneeBranchName,
      doc.DocBranchId AS DocumentBranchId,
      db.BranchNameAr AS DocumentBranchName,
      t.OpportunityID, t.PartyID, t.LeadID,
      t.LinkedEntityType, t.LinkedEntityId, t.LinkedEntityTitle,
      p.PartyName AS ClientName, l.FullName AS LeadName,
      tt.TaskTypeName, tt.TaskTypeNameAr
    ${baseFrom()}
    ${where}
    ORDER BY IsOpen DESC,
      CASE WHEN ${OPEN_EXPR} = 1 AND t.DueDate IS NULL THEN 1 ELSE 0 END,
      CASE WHEN ${OPEN_EXPR} = 1 THEN t.DueDate END ASC,
      CASE WHEN ${OPEN_EXPR} = 0 THEN t.DueDate END DESC,
      t.TaskID DESC
    OPTION (MAXRECURSION 100)`);
  return result.recordset.map(mapItem);
}

async function getMyTasks(auth, { tab, branchId, search, limit }) {
  const pool = await connectDB();
  const ctx = await loadScopeContext(pool, auth, branchId);
  const [items, counts, branches] = await Promise.all([
    loadItems(pool, ctx, { tab, search, limit }),
    loadCounts(pool, ctx),
    loadBranches(pool, ctx),
  ]);
  return {
    items,
    counts,
    branches,
    scope: {
      canSeeAllBranches: ctx.canSeeAllBranches,
      branchId: ctx.branchScope.scopeBranchId,
      role: auth?.role || '',
      // إضافات موثقة فوق العقد ليعرف الفرونت نطاقه بلا تخمين.
      branchIds: ctx.branchScope.allowedBranchIds,
      isBranchManager: ctx.branchScope.isBranchManager,
      employeeId: ctx.employeeId > 0 ? ctx.employeeId : null,
      canSeeSystemTasks: ctx.canSeeSystem,
    },
  };
}

module.exports = { getMyTasks };
