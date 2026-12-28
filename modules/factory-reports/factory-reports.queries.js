// ============================================================
// MODULE I — استعلامات مركز تقارير المصنع ولوحة متابعة التصنيع
// وإدارة المراحل: نفس جداول بلازور بلا أي مخطط جديد، وبأسماء
// الأعمدة الفيزيائية حرفيًا (TransactionID/PartyID/ProductID/
// EmployeeID/BranchID/WarehouseID/DetailID وبقية أعمدة وحدات
// التصنيع والصيانة والخامات كما في نماذج بلازور).
// قاعدة الحجب في الاستعلام نفسه: بنود تكلفة الصيانة والجزاءات
// وأسعار الخامات وبيانات الربحية لا تُستعلم أصلًا إلا لأصحابها
// (مرآة FactoryReportsService)، فلا تصل الخادم لغيرهم.
// ============================================================

const { sql, connectDB } = require('../../core/database');
const logic = require('./factory-reports.logic');

const STAGE_COLUMNS = `
  s.StageId AS stageId,
  s.PlanId AS planId,
  s.StageName AS stageName,
  s.StageKind AS stageKind,
  s.SortOrder AS sortOrder,
  s.Status AS status,
  s.QualityStatus AS qualityStatus,
  s.DurationDays AS durationDays,
  s.PlannedStart AS plannedStart,
  s.PlannedEnd AS plannedEnd,
  s.ActualStart AS actualStart,
  s.ActualEnd AS actualEnd,
  s.WorkerUserId AS workerUserId,
  s.WorkerName AS workerName,
  s.QualityUserId AS qualityUserId,
  s.QualityUserName AS qualityUserName,
  s.Note AS note,
  s.ProductionApprovedAt AS productionApprovedAt,
  s.FactoryApprovedAt AS factoryApprovedAt,
  s.ExecutionApprovedAt AS executionApprovedAt`;

// فحوص وجود الجداول/الأعمدة الاختيارية (سكربتات بلازور
// الإضافية) تُخزَّن «موجود» فقط كما في خدمات بلازور.
const readyCache = new Map();

async function tableReady(pool, table) {
  const key = `t:${table}`;
  if (readyCache.get(key)) return true;
  const result = await pool.request()
    .input('name', sql.NVarChar(128), `dbo.${table}`)
    .query(`SELECT CASE WHEN OBJECT_ID(@name, N'U') IS NULL THEN 0 ELSE 1 END AS ok`);
  const ok = result.recordset[0]?.ok === 1;
  if (ok) readyCache.set(key, true);
  return ok;
}

async function columnReady(pool, table, column) {
  const key = `c:${table}.${column}`;
  if (readyCache.get(key)) return true;
  const result = await pool.request()
    .input('table', sql.NVarChar(128), `dbo.${table}`)
    .input('column', sql.NVarChar(128), column)
    .query(`SELECT CASE WHEN COL_LENGTH(@table, @column) IS NULL THEN 0 ELSE 1 END AS ok`);
  const ok = result.recordset[0]?.ok === 1;
  if (ok) readyCache.set(key, true);
  return ok;
}

async function rows(pool, query, inputs = {}) {
  const request = pool.request();
  for (const [name, [type, value]] of Object.entries(inputs)) {
    request.input(name, type, value);
  }
  const result = await request.query(query);
  return result.recordset;
}

// قائمة أعداد صحيحة آمنة داخل IN (...) — أرقام مُتحقق منها فقط.
function intList(ids) {
  const clean = [...new Set((ids || []).map(Number)
    .filter((n) => Number.isInteger(n) && n > 0))];
  return clean.length ? clean.join(',') : '0';
}

// ─── بيانات تشغيلية مشتركة (بلا مبالغ إطلاقًا) ───────────────
async function loadOperational(pool) {
  const [orders, plans, stages] = await Promise.all([
    rows(pool, `
      SELECT ExecutionOrderId AS executionOrderId,
             TransactionId AS transactionId,
             Status AS status, DueDate AS dueDate, CreatedAt AS createdAt
      FROM ExecutionOrders`),
    rows(pool, `
      SELECT PlanId AS planId, ExecutionOrderId AS executionOrderId,
             Status AS status, CreatedAt AS createdAt,
             PlanKind AS planKind, MaintenanceId AS maintenanceId
      FROM ProductionPlans`),
    rows(pool, `SELECT ${STAGE_COLUMNS} FROM ProductionStages s`),
  ]);

  const txIds = intList(orders.map((o) => o.transactionId));
  const invoices = await rows(pool, `
    SELECT TransactionID AS transactionId, PartyID AS partyId,
           ReferenceNumber AS referenceNumber,
           TransactionDate AS transactionDate, EmpId AS empId,
           InvoiceStatus AS invoiceStatus
    FROM Transactions WHERE TransactionID IN (${txIds})`);

  const partyIds = new Set(invoices.map((i) => i.partyId));
  // عملاء خطط الصيانة حتى لا تظهر مراحلها بلا عميل أو برقم وهمي
  const maintIds = plans
    .filter((p) => p.planKind === 'Maintenance' && p.maintenanceId != null)
    .map((p) => p.maintenanceId);
  let maintenanceOrders = {};
  if (maintIds.length) {
    const maintRows = await rows(pool, `
      SELECT MaintenanceId AS maintenanceId, PartyId AS partyId,
             DueDate AS dueDate
      FROM DeliveryMaintenanceItems
      WHERE MaintenanceId IN (${intList(maintIds)}) AND IsVoided = 0`);
    maintenanceOrders = Object.fromEntries(maintRows.map((m) => [
      m.maintenanceId, { partyId: m.partyId, dueDate: m.dueDate },
    ]));
    for (const m of maintRows) {
      if (m.partyId != null) partyIds.add(m.partyId);
    }
  }

  const [partyRows, employeeRows] = await Promise.all([
    rows(pool, `
      SELECT PartyID AS partyId, PartyName AS partyName
      FROM Parties WHERE PartyID IN (${intList([...partyIds])})`),
    rows(pool, `
      SELECT EmployeeID AS employeeId, FullName AS fullName FROM Employees`),
  ]);

  return {
    orders, plans, stages, invoices, maintenanceOrders,
    parties: Object.fromEntries(partyRows.map((p) => [p.partyId, p.partyName])),
    employees: Object.fromEntries(
      employeeRows.map((e) => [e.employeeId, e.fullName]),
    ),
  };
}

// عينات: دفعات خطة الإنتاج + لقطة عينة أمر التنفيذ (أعمدة خام
// محروسة كما في FactoryReportsService.LoadSamplesAsync).
async function loadSamples(pool, employees) {
  const samples = [];
  if (await tableReady(pool, 'ProductionPlanSampleBatches')) {
    const batches = await rows(pool, `
      SELECT ExecutionOrderId AS orderId, SentAt AS sentAt,
             DueAt AS dueAt, Status AS status, SentBy AS sentBy,
             DecidedAt AS decidedAt
      FROM ProductionPlanSampleBatches ORDER BY SentAt DESC`);
    for (const b of batches) {
      samples.push({
        orderId: b.orderId,
        status: {
          Pending: 'بانتظار قرار العميل',
          Approved: 'وافق العميل',
          Rejected: 'رفض العميل',
        }[b.status] || b.status,
        sentAt: b.sentAt, dueAt: b.dueAt, decidedAt: b.decidedAt,
        responsible: String(b.sentBy || '').trim() || '—',
        late: b.status === 'Pending'
          && logic.dateOnly(b.dueAt) < logic.dateOnly(new Date()),
        penalty: '—',
      });
    }
  }
  if (await columnReady(pool, 'ExecutionOrders', 'SampleDueAt')) {
    const snapshots = await rows(pool, `
      SELECT ExecutionOrderId AS orderId, SampleDueAt AS dueAt,
             SampleDeliveredAt AS deliveredAt,
             SampleResponsibleEmployeeId AS responsibleEmployeeId,
             SampleOwnerPenaltyAt AS ownerPenaltyAt,
             SampleManagerPenaltyAt AS managerPenaltyAt
      FROM ExecutionOrders WHERE SampleRequired = 1`);
    for (const s of snapshots) {
      if (samples.some((r) => r.orderId === s.orderId)) continue;
      samples.push({
        orderId: s.orderId,
        status: s.deliveredAt ? 'سُلّمت للعميل' : 'لم تُسلّم بعد',
        sentAt: null, dueAt: s.dueAt, decidedAt: s.deliveredAt,
        responsible: s.responsibleEmployeeId != null
          && employees[s.responsibleEmployeeId]
          ? employees[s.responsibleEmployeeId] : '—',
        late: !s.deliveredAt && s.dueAt
          && logic.dateOnly(s.dueAt) < logic.dateOnly(new Date()),
        penalty: s.managerPenaltyAt ? 'جزاء مسؤول + مديرين'
          : s.ownerPenaltyAt ? 'جزاء المسؤول' : '—',
      });
    }
  }
  return samples;
}

async function loadStageMaxDays(pool) {
  if (!(await columnReady(pool, 'ProductionStageNames', 'StandardDays'))) return {};
  const result = await rows(pool, `
    SELECT Name AS name, StandardDays AS standardDays
    FROM dbo.ProductionStageNames`);
  return Object.fromEntries(result.map((r) => [r.name, r.standardDays]));
}

async function loadDelayReasons(pool, stages) {
  const stageIds = intList(stages.map((s) => s.stageId));
  const [excuses, dateRequests] = await Promise.all([
    rows(pool, `
      SELECT StageId AS stageId, Note AS note
      FROM ProductionExcuses WHERE StageId IN (${stageIds})
      ORDER BY RequestedAt DESC`),
    rows(pool, `
      SELECT StageId AS stageId, Reason AS reason
      FROM ProductionStageDateRequests WHERE StageId IN (${stageIds})
      ORDER BY RequestedAt DESC`),
  ]);
  return { excuses, dateRequests };
}

// ─── تقرير الصيانة: التكلفة والجزاءات لأصحابها فقط ───────────
async function loadMaintenance(pool, filter, gates, parties) {
  const items = await rows(pool, `
    SELECT MaintenanceId AS maintenanceId,
           TransactionId AS transactionId, PartyId AS partyId,
           ProductId AS productId, ReasonClass AS reasonClass,
           Status AS status, Source AS source,
           CostBearer AS costBearer, DueDate AS dueDate,
           RepairCost AS repairCost,
           ResponsibleEmployeeId AS responsibleEmployeeId,
           PenaltyId AS penaltyId, PenaltyDecision AS penaltyDecision,
           CreatedAt AS createdAt
    FROM DeliveryMaintenanceItems
    WHERE IsVoided = 0
      AND CreatedAt >= @from AND CreatedAt < DATEADD(day, 1, @to)
    ORDER BY CreatedAt DESC`, {
    from: [sql.Date, filter.from],
    to: [sql.Date, filter.to],
  });
  const ids = items.map((m) => m.maintenanceId);

  // بنود التكلفة لا تُستعلم أصلًا إلا لأصحابها، وRepairCost
  // نفسه يُجرَّد من الصفوف لغيرهم قبل أي بناء.
  let costByItem = {};
  if (gates.maintenanceCost && ids.length
    && await tableReady(pool, 'MaintenanceCostLines')) {
    const costRows = await rows(pool, `
      SELECT MaintenanceId AS maintenanceId, SUM(Amount) AS total
      FROM MaintenanceCostLines
      WHERE MaintenanceId IN (${intList(ids)})
      GROUP BY MaintenanceId`);
    costByItem = Object.fromEntries(
      costRows.map((r) => [r.maintenanceId, r.total]),
    );
  }
  if (!gates.maintenanceCost) {
    for (const item of items) delete item.repairCost;
  }

  // الجزاءات والمتسبب لا يُستعلمان إلا لأصحاب تفاصيلهما
  let penalties = {};
  if (gates.penaltyDetail) {
    const penaltyIds = items.filter((m) => m.penaltyId != null)
      .map((m) => m.penaltyId);
    if (penaltyIds.length) {
      const penaltyRows = await rows(pool, `
        SELECT Id AS id, EmployeeID AS employeeId,
               PenaltyType AS penaltyType,
               DaysCount AS daysCount, FixedAmount AS fixedAmount,
               ComputedAmount AS computedAmount, Status AS status,
               TargetMonth AS targetMonth, Reason AS reason,
               CreatedAt AS createdAt, ApprovedAt AS approvedAt
        FROM EmployeePenalties WHERE Id IN (${intList(penaltyIds)})`);
      penalties = Object.fromEntries(penaltyRows.map((p) => [p.id, p]));
    }
  } else {
    for (const item of items) {
      delete item.responsibleEmployeeId;
      delete item.penaltyId;
      delete item.penaltyDecision;
    }
  }

  const txIds = intList(items.map((m) => m.transactionId));
  const txRows = await rows(pool, `
    SELECT TransactionID AS transactionId, PartyID AS partyId,
           ReferenceNumber AS referenceNumber
    FROM Transactions WHERE TransactionID IN (${txIds})`);
  const tx = Object.fromEntries(txRows.map((t) => [t.transactionId, t]));

  const missingPartyIds = [...new Set([
    ...txRows.map((t) => t.partyId),
    ...items.map((m) => m.partyId).filter((id) => id != null),
  ])].filter((id) => !parties[id]);
  if (missingPartyIds.length) {
    const extra = await rows(pool, `
      SELECT PartyID AS partyId, PartyName AS partyName
      FROM Parties WHERE PartyID IN (${intList(missingPartyIds)})`);
    for (const p of extra) parties[p.partyId] = p.partyName;
  }

  const productIds = items.map((m) => m.productId).filter((id) => id != null);
  const productRows = productIds.length ? await rows(pool, `
    SELECT ProductID AS productId, ProductName AS productName
    FROM Products WHERE ProductID IN (${intList(productIds)})`) : [];
  const products = Object.fromEntries(
    productRows.map((p) => [p.productId, p.productName]),
  );

  // تقدم مراحل خطة الصيانة (تشغيلي فقط، بلا تكلفة)
  const stageProgress = {};
  if (ids.length) {
    const maintPlans = await rows(pool, `
      SELECT PlanId AS planId, MaintenanceId AS maintenanceId
      FROM ProductionPlans
      WHERE PlanKind = 'Maintenance' AND MaintenanceId IS NOT NULL
        AND MaintenanceId IN (${intList(ids)})`);
    if (maintPlans.length) {
      const planStages = await rows(pool, `
        SELECT PlanId AS planId, Status AS status
        FROM ProductionStages
        WHERE PlanId IN (${intList(maintPlans.map((p) => p.planId))})`);
      for (const plan of maintPlans) {
        const ss = planStages.filter((s) => s.planId === plan.planId);
        stageProgress[plan.maintenanceId] =
          `${ss.filter((s) => s.status === 'Done').length} من ${ss.length} منتهية`;
      }
    }
  }

  return { items, costByItem, penalties, tx, products, stageProgress };
}

// ─── تقرير الخامات: الأسعار لأصحابها فقط ─────────────────────
async function loadMaterials(pool, filter, gates) {
  const [meetingRows, expected] = await Promise.all([
    rows(pool, `
      SELECT MeetingId AS meetingId, ExecutionOrderId AS executionOrderId
      FROM ProductionPlanMeetings`),
    rows(pool, `
      SELECT RequestId AS requestId, MeetingId AS meetingId,
             MaterialName AS materialName, Quantity AS quantity,
             Unit AS unit, OwnerName AS ownerName, StageId AS stageId,
             MaterialId AS materialId, CreatedAt AS createdAt
      FROM ProductionPlanMaterialRequests
      WHERE CreatedAt >= @from AND CreatedAt < DATEADD(day, 1, @to)`, {
      from: [sql.Date, filter.from],
      to: [sql.Date, filter.to],
    }),
  ]);
  const expectedIds = expected.map((r) => r.requestId);
  const issues = expectedIds.length ? await rows(pool, `
    SELECT IssueId AS issueId, ExpectedRequestId AS expectedRequestId,
           Quantity AS quantity
    FROM ProductionMaterialIssues
    WHERE ExpectedRequestId IS NOT NULL
      AND ExpectedRequestId IN (${intList(expectedIds)})`) : [];
  const issueIds = issues.map((i) => i.issueId);
  const returns = issueIds.length
    && await tableReady(pool, 'MaterialIssueReturns')
    ? await rows(pool, `
      SELECT IssueId AS issueId, Quantity AS quantity
      FROM MaterialIssueReturns WHERE IssueId IN (${intList(issueIds)})`)
    : [];

  const [materialRows, stockRows] = await Promise.all([
    rows(pool, `
      SELECT MaterialId AS materialId, Name AS name, Unit AS unit,
             MinLevel AS minLevel
      FROM Materials`),
    rows(pool, `
      SELECT MaterialId AS materialId, SUM(Quantity) AS quantity
      FROM MaterialStockLevels GROUP BY MaterialId`),
  ]);

  // الأسعار لا تُستعلم إلا لأصحابها
  let lastPrice = {};
  if (gates.materialPrices) {
    const movements = await rows(pool, `
      SELECT MaterialId AS materialId, UnitPrice AS unitPrice
      FROM MaterialStockMovements
      WHERE UnitPrice IS NOT NULL
      ORDER BY MovementDate DESC`);
    for (const mv of movements) {
      if (lastPrice[mv.materialId] == null) {
        lastPrice[mv.materialId] = mv.unitPrice;
      }
    }
  }

  return {
    expected, issues, returns, lastPrice,
    meetingOrder: Object.fromEntries(
      meetingRows.map((m) => [m.meetingId, m.executionOrderId]),
    ),
    materials: Object.fromEntries(materialRows.map((m) => [m.materialId, m])),
    stock: Object.fromEntries(stockRows.map((s) => [s.materialId, s.quantity])),
  };
}

// ─── الربحية: لا تُستعلم إلا للأدمن ومدير الحسابات ───────────
async function loadProfit(pool, filter, parties) {
  const orderRows = await rows(pool, `
    SELECT ExecutionOrderId AS executionOrderId,
           TransactionId AS transactionId
    FROM ExecutionOrders`);
  const orderByTx = {};
  for (const o of orderRows) {
    orderByTx[o.transactionId] = Math.max(
      orderByTx[o.transactionId] || 0, o.executionOrderId,
    );
  }

  let maintenanceCost = {};
  if (await tableReady(pool, 'MaintenanceCostLines')) {
    const costRows = await rows(pool, `
      SELECT m.TransactionId AS transactionId, SUM(l.Amount) AS total
      FROM MaintenanceCostLines l
      INNER JOIN DeliveryMaintenanceItems m
        ON m.MaintenanceId = l.MaintenanceId
      WHERE m.IsVoided = 0 AND m.Status <> 'Cancelled'
        AND m.CostBearer = 'Company'
      GROUP BY m.TransactionId`);
    maintenanceCost = Object.fromEntries(
      costRows.map((r) => [r.transactionId, r.total]),
    );
  }

  const relevantTx = intList([
    ...Object.keys(orderByTx).map(Number),
    ...Object.keys(maintenanceCost).map(Number),
  ]);
  const invoices = await rows(pool, `
    SELECT TransactionID AS transactionId, PartyID AS partyId,
           ReferenceNumber AS referenceNumber,
           TransactionDate AS transactionDate,
           NetTotalAmount AS netTotalAmount,
           TotalAmount AS totalAmount, EmpId AS empId,
           InvoiceStatus AS invoiceStatus
    FROM Transactions
    WHERE TransactionType = 'Sale'
      AND (InvoiceStatus IS NULL OR InvoiceStatus <> 'Cancelled')
      AND TransactionID IN (${relevantTx})
      AND TransactionDate >= @from
      AND TransactionDate < DATEADD(day, 1, @to)
      AND (ReferenceType IS NULL OR ReferenceType NOT LIKE 'MaintenanceOf:%')
    ORDER BY TransactionDate DESC`, {
    from: [sql.Date, filter.from],
    to: [sql.Date, filter.to],
  });

  const missingPartyIds = [...new Set(invoices.map((i) => i.partyId))]
    .filter((id) => !parties[id]);
  if (missingPartyIds.length) {
    const extra = await rows(pool, `
      SELECT PartyID AS partyId, PartyName AS partyName
      FROM Parties WHERE PartyID IN (${intList(missingPartyIds)})`);
    for (const p of extra) parties[p.partyId] = p.partyName;
  }

  const txIds = intList(invoices.map((i) => i.transactionId));
  const details = await rows(pool, `
    SELECT d.TransactionID AS transactionId, d.Quantity AS quantity,
           d.PricingTier AS pricingTier, d.Notes AS notes,
           d.SelectedAlternativeID AS selectedAlternativeId,
           p.ProductName AS productName,
           p.PurchasePrice AS purchasePrice,
           p.PurchasePriceCClass AS purchasePriceCClass,
           p.PurchasePriceElite AS purchasePriceElite,
           alt.PurchasePriceCClass AS altC,
           alt.PurchasePricePremium AS altP,
           alt.PurchasePriceElite AS altE
    FROM TransactionDetails d
    INNER JOIN Products p ON p.ProductID = d.ProductID
    LEFT JOIN ProductFactoryAlternatives alt
      ON alt.AlternativeID = d.SelectedAlternativeID
    WHERE d.TransactionID IN (${txIds})`);

  return { invoices, details, maintenanceCost, orderByTx };
}

// مركز التقارير كاملًا ببوابات المستخدم: ما لا يملكه لا يُستعلم.
async function loadCenter(auth, filter, gates) {
  const pool = await connectDB();
  const operational = await loadOperational(pool);
  const data = { ...operational };

  if (gates.operational) {
    data.samples = await loadSamples(pool, operational.employees);
    data.stageMaxDays = await loadStageMaxDays(pool);
    const reasons = await loadDelayReasons(pool, operational.stages);
    data.excuses = reasons.excuses;
    data.dateRequests = reasons.dateRequests;
  }
  if (gates.maintenance) {
    data.maintenance = await loadMaintenance(
      pool, filter, gates, operational.parties,
    );
  }
  if (gates.materials) {
    data.materials = await loadMaterials(pool, filter, gates);
  }
  if (gates.profitability) {
    data.profit = await loadProfit(pool, filter, operational.parties);
  }
  return logic.buildCenter(auth, data, filter);
}

// ─── لوحة متابعة التصنيع ─────────────────────────────────────
async function loadDashboard() {
  const pool = await connectDB();
  const orders = await rows(pool, `
    SELECT o.ExecutionOrderId AS executionOrderId,
           o.DueDate AS dueDate,
           t.ReferenceNumber AS invoiceNumber,
           party.PartyName AS customerName
    FROM ExecutionOrders o
    INNER JOIN Transactions t
      ON t.TransactionID = o.TransactionId
      AND t.TransactionType = 'Sale'
      AND (t.InvoiceStatus IS NULL OR t.InvoiceStatus <> 'Cancelled')
    INNER JOIN Parties party ON party.PartyID = t.PartyID
    WHERE o.Status = 'Approved'`);
  const orderIds = orders.map((o) => o.executionOrderId);
  const plans = orderIds.length ? await rows(pool, `
    SELECT PlanId AS planId, ExecutionOrderId AS executionOrderId,
           Status AS status, PlanKind AS planKind,
           MaintenanceId AS maintenanceId
    FROM ProductionPlans
    WHERE ExecutionOrderId IN (${intList(orderIds)})
       OR (PlanKind = 'Maintenance' AND Status = 'Saved'
           AND MaintenanceId IS NOT NULL)`) : await rows(pool, `
    SELECT PlanId AS planId, ExecutionOrderId AS executionOrderId,
           Status AS status, PlanKind AS planKind,
           MaintenanceId AS maintenanceId
    FROM ProductionPlans
    WHERE PlanKind = 'Maintenance' AND Status = 'Saved'
      AND MaintenanceId IS NOT NULL`);

  // خطط الصيانة بلا أمر تنفيذ — تُحمَّل وحدها بعلامة «صيانة»
  const maintenancePlans = plans.filter(
    (p) => p.planKind === 'Maintenance' && p.status === 'Saved'
      && p.maintenanceId != null,
  );
  const maintenanceInfo = {};
  if (maintenancePlans.length) {
    const maintRows = await rows(pool, `
      SELECT MaintenanceId AS maintenanceId, PartyId AS partyId,
             DueDate AS dueDate
      FROM DeliveryMaintenanceItems
      WHERE MaintenanceId IN (${intList(maintenancePlans.map((p) => p.maintenanceId))})
        AND IsVoided = 0`);
    const partyRows = await rows(pool, `
      SELECT PartyID AS partyId, PartyName AS partyName
      FROM Parties
      WHERE PartyID IN (${intList(maintRows.map((m) => m.partyId).filter((id) => id != null))})`);
    const partyNames = Object.fromEntries(
      partyRows.map((p) => [p.partyId, p.partyName]),
    );
    for (const plan of maintenancePlans) {
      const order = maintRows.find((m) => m.maintenanceId === plan.maintenanceId);
      if (!order) continue;
      const client = order.partyId != null
        && String(partyNames[order.partyId] || '').trim()
        ? partyNames[order.partyId] : 'عميل';
      maintenanceInfo[plan.planId] = {
        name: `صيانة — ${client}`,
        dueDate: order.dueDate
          || logic.isoDate(logic.addDays(new Date(), 365)),
      };
    }
  }

  const planIds = plans.map((p) => p.planId);
  const stages = planIds.length ? await rows(pool, `
    SELECT ${STAGE_COLUMNS} FROM ProductionStages s
    WHERE s.PlanId IN (${intList(planIds)})`) : [];
  const stageIds = stages.map((s) => s.stageId);
  const excuses = stageIds.length ? await rows(pool, `
    SELECT StageId AS stageId, Note AS note, RequestedBy AS requestedBy
    FROM ProductionExcuses
    WHERE StageId IN (${intList(stageIds)}) AND Status <> 'Closed'`) : [];

  return logic.buildDashboard({ orders, plans, stages, excuses, maintenanceInfo });
}

// ─── إدارة المراحل ───────────────────────────────────────────
async function loadStageCatalog() {
  const pool = await connectDB();
  if (!(await tableReady(pool, 'ProductionStageNames'))) {
    return { ready: false, stages: [], staff: [] };
  }
  const extended = await columnReady(pool, 'ProductionStageNames', 'StandardDays')
    && await columnReady(pool, 'ProductionStageNames', 'SortOrder');
  const responsibleReady = await columnReady(
    pool, 'ProductionStageNames', 'DefaultResponsibleEmployeeId',
  );
  const qualityReady = await columnReady(
    pool, 'ProductionStageNames', 'DefaultQualityEmployeeId',
  );
  const stages = await rows(pool, `
    SELECT Id AS id, Name AS name,
           ${extended ? 'StandardDays' : 'CAST(NULL AS INT)'} AS standardDays,
           ${extended ? 'SortOrder' : 'CAST(NULL AS INT)'} AS sortOrder,
           ${responsibleReady ? 'DefaultResponsibleEmployeeId' : 'CAST(NULL AS INT)'}
             AS defaultResponsibleEmployeeId,
           ${qualityReady ? 'DefaultQualityEmployeeId' : 'CAST(NULL AS INT)'}
             AS defaultQualityEmployeeId
    FROM dbo.ProductionStageNames
    ORDER BY ${extended
      ? 'CASE WHEN SortOrder IS NULL THEN 1 ELSE 0 END, SortOrder, Name'
      : 'Name'}`);

  // نفس قائمة إسناد الخطة: موظفو فرع المصنع (كود 3) بحسابات
  // نشطة، ومدير الإنتاج ومسؤول الإنتاج من أي فرع.
  const branches = await rows(pool, `
    SELECT BranchID AS branchId, BranchCode AS branchCode,
           BranchNameAr AS branchNameAr
    FROM Branches WHERE IsActive = 1`);
  const factoryBranch = branches.find(
    (b) => String(b.branchCode || '').trim() === '3',
  ) || branches.find((b) => String(b.branchNameAr || '').includes('مصنع'));
  const users = await rows(pool, `
    SELECT employeeID AS employeeId, Role AS role
    FROM Users
    WHERE (IsActive IS NULL OR IsActive = 1) AND employeeID IS NOT NULL`);
  const employeeIds = [...new Set(users.map((u) => u.employeeId))];
  const employees = employeeIds.length ? await rows(pool, `
    SELECT EmployeeID AS employeeId, FullName AS fullName,
           Department AS department, BranchID AS branchId
    FROM Employees
    WHERE EmployeeID IN (${intList(employeeIds)})
      AND Status IN (N'نشط', N'بالإجازة')`) : [];
  const byId = new Map(employees.map((e) => [e.employeeId, e]));
  const staffById = new Map();
  for (const user of users) {
    const employee = byId.get(user.employeeId);
    if (!employee) continue;
    const role = String(user.role || '').toLowerCase();
    const eligible = (factoryBranch
      && employee.branchId === factoryBranch.branchId)
      || role === 'productionmanager' || role === 'productionofficer';
    if (eligible) staffById.set(employee.employeeId, employee);
  }
  const staff = [...staffById.values()]
    .map((e) => ({
      employeeId: e.employeeId,
      label: e.fullName
        + (String(e.department || '').trim() ? ` — ${e.department}` : ''),
    }))
    .sort((a, b) => a.label.localeCompare(b.label, 'ar'));

  return { ready: true, stages, staff };
}

async function saveStageSetting(decision) {
  const pool = await connectDB();
  if (!(await tableReady(pool, 'ProductionStageNames'))) {
    return { ok: false, status: 409, message: 'شغّل سكربت ProductionStageNames.sql مرة واحدة.' };
  }
  if (!(await columnReady(pool, 'ProductionStageNames', decision.column))) {
    return { ok: false, status: 409, message: decision.missingColumnMessage };
  }
  const result = await pool.request()
    .input('value', sql.Int, decision.value)
    .input('id', sql.Int, decision.id)
    .query(`UPDATE dbo.ProductionStageNames
            SET ${decision.column} = @value WHERE Id = @id`);
  if (!result.rowsAffected[0]) {
    return { ok: false, status: 404, message: 'الاسم غير موجود في القائمة.' };
  }
  return { ok: true, message: decision.message };
}

module.exports = {
  tableReady,
  columnReady,
  loadCenter,
  loadDashboard,
  loadStageCatalog,
  saveStageSetting,
};
