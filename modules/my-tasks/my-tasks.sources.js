// مصادر مهام النظام الأصلية (مرآة ويب «مهامي»): كل مصدر من جداوله
// القائمة وبواباته الحالية، بلا جداول/أعمدة مخترعة. مصدر جدوله أو
// عموده الاختياري غائب يُتخطى ويُذكر في unavailable بدل إسقاط الشاشة.
// البنود مفتوحة فقط، وكل بند يحمل مسؤوليه (قد يتعددون من المصدر)
// وعلامة roleMine ضيقة كالويب: مهمة دور لحامل الدور حين تكون
// بانتظار دوره أو بلا مسؤول، واعتمادات الأدوار للأدمن فقط؛ الأدمن
// لا يرى كل بنود المصادر، بل المسند إليه ومهام دوره واعتماداته.
// الترشيح النهائي (أنا/فريقي/فرعي/بحث) في my-tasks.queries.js.
const policy = require('../../shared/authorization.policy');
const { materialVisibility } = require('./my-tasks.scope');
const gallery = require('../job-order/job-order.gallery');

const readyCache = new Map();
async function tableReady(pool, sql, table) {
  const key = `t:${table}`;
  if (readyCache.get(key)) return true;
  const r = await pool.request().input('n', sql.NVarChar(128), `dbo.${table}`)
    .query(`SELECT CASE WHEN OBJECT_ID(@n, N'U') IS NULL THEN 0 ELSE 1 END AS ok`);
  const ok = r.recordset[0]?.ok === 1;
  if (ok) readyCache.set(key, true);
  return ok;
}
async function columnReady(pool, sql, table, column) {
  const key = `c:${table}.${column}`;
  if (readyCache.get(key)) return true;
  const r = await pool.request()
    .input('t', sql.NVarChar(128), `dbo.${table}`)
    .input('c', sql.NVarChar(128), column)
    .query(`SELECT CASE WHEN COL_LENGTH(@t, @c) IS NULL THEN 0 ELSE 1 END AS ok`);
  const ok = r.recordset[0]?.ok === 1;
  if (ok) readyCache.set(key, true);
  return ok;
}

function assigneesOf(pairs) {
  const seen = new Set(); const out = [];
  for (const p of pairs || []) {
    const id = p && Number(p.id) > 0 ? Number(p.id) : null;
    const name = p && p.name ? String(p.name) : null;
    if (!id && !name) continue;
    const key = id || name;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ id, name, branchId: p.branchId ?? null, branchName: p.branchName ?? null });
  }
  return out;
}
function item(base) {
  const assignees = assigneesOf(base.assignees);
  return {
    id: base.id, itemKey: `${base.sourceType}:${base.id}`,
    source: 'system', sourceType: base.sourceType,
    title: base.title, description: base.description ?? null,
    status: base.status ?? null, priority: base.priority ?? null,
    dueDate: base.dueDate ?? null, dueTime: null,
    createdAt: base.createdAt ?? null, isOpen: true,
    assignees,
    assigneeBranchNames: [...new Set(assignees.map((a) => a.branchName).filter(Boolean))],
    assigneeBranchIds: [...new Set(assignees.map((a) => a.branchId).filter(Boolean))],
    documentBranchId: base.documentBranchId ?? null,
    documentBranchName: base.documentBranchName ?? null,
    refType: base.refType, refId: base.refId, route: base.route,
    linkedEntityType: base.linkedEntityType ?? null,
    linkedEntityId: base.linkedEntityId ?? null,
    linkedEntityTitle: base.linkedEntityTitle ?? null,
    clientName: base.clientName ?? null,
    roleMine: Boolean(base.roleMine),
    // بند لا يظهر إلا لصاحبه في الكل/النظام (طلب شراء خامات لغير
    // أدوار الظهور): لا فريق ولا فرع حتى لمدير فرع/مباشر.
    mineOnly: Boolean(base.mineOnly),
    relation: base.relation ?? null,
  };
}
const EMP = (alias, idExpr) => `
  LEFT JOIN Employees ${alias} ON ${alias}.EmployeeID = ${idExpr}
  LEFT JOIN Branches ${alias}b ON ${alias}b.BranchID = ${alias}.BranchID`;
const empCols = (alias, p) => `
  ${alias}.EmployeeID AS ${p}Id, ${alias}.FullName AS ${p}Name,
  ${alias}.BranchID AS ${p}BranchId, ${alias}b.BranchNameAr AS ${p}BranchName`;
const empPair = (r, p) => ({
  id: r[`${p}Id`], name: r[`${p}Name`],
  branchId: r[`${p}BranchId`], branchName: r[`${p}BranchName`],
});

async function loadSourceItems(pool, sql, auth, ctx) {
  const items = []; const unavailable = [];
  const me = ctx.employeeId;
  const R = policy.roles;
  const admin = R.admin(auth);
  const run = async (name, fn) => {
    try { items.push(...await fn()); }
    catch (e) { console.error(`my-tasks source ${name}:`, e.message); unavailable.push(name); }
  };
  const q = async (text, inputs = {}) => {
    const req = pool.request();
    for (const [k, v] of Object.entries(inputs)) req.input(k, sql.Int, v);
    return (await req.query(text)).recordset;
  };

  // 1) مراجعة Job Order + أمر التنفيذ غير المعتمد
  await run('jobOrder', async () => {
    if (!policy.jobOrder.canViewReview(auth) && !R.designEngineer(auth)
      && !R.executionEngineer(auth)) return [];
    if (!(await tableReady(pool, sql, 'ExecutionOrders'))) { unavailable.push('jobOrder'); return []; }
    const hasReview = await tableReady(pool, sql, 'JobOrderReviewStates');
    const hasEng = await tableReady(pool, sql, 'JobOrderEngineers');
    const rows = await q(`
      SELECT TOP 2000 o.ExecutionOrderId AS id, o.TransactionId AS invoiceId,
        o.Status AS status, o.DueDate AS dueDate, o.CreatedAt AS createdAt,
        t.PartyID AS partyId, t.ReferenceNumber AS refNo, t.BranchID AS docBranchId,
        db.BranchNameAr AS docBranchName, p.PartyName AS clientName
        ${hasReview ? `, rs.Phase AS phase, rs.FactoryCloseKind AS factoryClose,
          rs.ProductionCloseKind AS productionClose` : ''}
        ${hasEng ? `, ${empCols('de', 'design')}, ${empCols('ee', 'exec')}` : ''}
      FROM ExecutionOrders o
      INNER JOIN Transactions t ON t.TransactionID = o.TransactionId
        AND (t.InvoiceStatus IS NULL OR t.InvoiceStatus <> 'Cancelled')
      LEFT JOIN Parties p ON p.PartyID = t.PartyID
      LEFT JOIN Branches db ON db.BranchID = t.BranchID
      ${hasReview ? `LEFT JOIN dbo.JobOrderReviewStates rs
        ON rs.TransactionId = o.TransactionId` : ''}
      ${hasEng ? `LEFT JOIN dbo.JobOrderEngineers je ON je.PartyId = t.PartyID
        ${EMP('de', 'je.DesignEmployeeId')} ${EMP('ee', 'je.ExecutionEmployeeId')}` : ''}
      WHERE o.Status <> 'Approved'
      ORDER BY o.DueDate, o.ExecutionOrderId DESC`);
    return rows.map((r) => {
      const phase = r.phase || 'Reviewing';
      const designId = r.designId ?? null; const execId = r.execId ?? null;
      let roleMine = false;
      if (phase === 'WaitingManagers') {
        // اعتماد دور: المديران المعنيان، والأدمن لاعتمادات الأدوار.
        roleMine = admin || (R.factoryManager(auth) && !r.factoryClose)
          || (R.productionManager(auth) && !r.productionClose);
      } else if (phase === 'FollowUp') {
        roleMine = roleMine || R.sales(auth) || R.salesManager(auth)
          || R.accountManager(auth) || R.generalManager(auth)
          || (designId ? designId === me : R.designEngineer(auth));
      } else {
        roleMine = roleMine || (execId ? execId === me : R.executionEngineer(auth));
      }
      return item({
        id: r.id, sourceType: 'jobOrder',
        title: `مراجعة Job Order — ${r.clientName || r.refNo || r.invoiceId}`,
        description: phase === 'WaitingManagers'
          ? 'بانتظار مدير المصنع ومدير الإنتاج'
          : phase === 'FollowUp'
            ? 'بانتظار متابعة المبيعات والتصميم مع العميل'
            : 'بانتظار مراجعة مهندس التنفيذ',
        status: r.status, dueDate: r.dueDate, createdAt: r.createdAt,
        assignees: [empPair(r, 'design'), empPair(r, 'exec')],
        documentBranchId: r.docBranchId, documentBranchName: r.docBranchName,
        refType: 'jobOrder', refId: r.invoiceId,
        route: `sales/invoices/${r.invoiceId}/execution`,
        linkedEntityType: 'JobOrder', linkedEntityId: r.id,
        linkedEntityTitle: r.refNo, clientName: r.clientName, roleMine,
      });
    });
  });

  // 2) المراحل واعتماداتها (صور Job Order الناقصة بندها 2ب)
  await run('productionStage', async () => {
    if (!policy.manufacturing.canViewAllStages(auth)
      && !R.productionOfficer(auth)) {
      // مسؤول مرحلة بلا دور عرض: تُصفى لاحقًا بمسؤوليته، فلا بوابة هنا.
    }
    const hasEng = await tableReady(pool, sql, 'JobOrderEngineers');
    const rows = await q(`
      SELECT TOP 2000 s.StageId AS id, s.StageName AS stageName,
        s.StageKind AS stageKind, s.Status AS status,
        s.QualityStatus AS qualityStatus, s.PlannedEnd AS dueDate,
        s.WorkerUserId AS workerUserId, s.WorkerName AS workerName,
        s.QualityUserId AS qualityUserId, s.QualityUserName AS qualityName,
        s.ProductionApprovedAt AS prodAt, s.FactoryApprovedAt AS factAt,
        s.ExecutionApprovedAt AS execAt, p.PlanId AS planId,
        p.PlanKind AS planKind, t.PartyID AS partyId,
        t.BranchID AS docBranchId, db.BranchNameAr AS docBranchName,
        party.PartyName AS clientName,
        wu.employeeID AS workerEmpId, qu.employeeID AS qualityEmpId,
        ${empCols('we', 'worker')}, ${empCols('qe', 'quality')}
        ${hasEng ? `, je.ExecutionEmployeeId AS execEmpId,
          ${empCols('ee', 'exec')}` : ', NULL AS execEmpId'}
      FROM ProductionStages s
      INNER JOIN ProductionPlans p ON p.PlanId = s.PlanId AND p.Status = 'Saved'
      LEFT JOIN ExecutionOrders o ON o.ExecutionOrderId = p.ExecutionOrderId
      LEFT JOIN Transactions t ON t.TransactionID = o.TransactionId
      LEFT JOIN Parties party ON party.PartyID = t.PartyID
      LEFT JOIN Branches db ON db.BranchID = t.BranchID
      LEFT JOIN Users wu ON wu.UserID = s.WorkerUserId
      LEFT JOIN Users qu ON qu.UserID = s.QualityUserId
      ${EMP('we', 'wu.employeeID')} ${EMP('qe', 'qu.employeeID')}
      ${hasEng ? `LEFT JOIN dbo.JobOrderEngineers je ON je.PartyId = t.PartyID
        ${EMP('ee', 'je.ExecutionEmployeeId')}` : ''}
      WHERE s.Status <> 'Done'
         OR s.QualityStatus IS NULL OR s.QualityStatus <> 'Approved'
         OR s.ProductionApprovedAt IS NULL OR s.FactoryApprovedAt IS NULL
         OR (ISNULL(p.PlanKind, 'Production') <> 'Maintenance'
             AND s.ExecutionApprovedAt IS NULL)
      ORDER BY s.PlannedEnd, s.StageId DESC`);
    const out = [];
    for (const r of rows) {
      const done = r.status === 'Done';
      const maint = r.planKind === 'Maintenance';
      const approvals = [];
      if (done && r.qualityStatus !== 'Approved') approvals.push('جودة');
      if (done && !r.prodAt) approvals.push('مدير الإنتاج');
      if (done && !r.factAt) approvals.push('مدير المصنع');
      if (done && !maint && !r.execAt) approvals.push('مهندس التنفيذ');
      // اعتماد الجودة للمعيّن للجودة فقط، ومسؤول الإنتاج بديل
      // للجودة فقط عند غياب المعيّن؛ لا أي مسؤول إنتاج/مدير مصنع.
      const qualityPending = done && r.qualityStatus !== 'Approved';
      const execPending = done && !maint && !r.execAt;
      const roleMine = (admin && approvals.length > 0)
        || (qualityPending && (r.qualityEmpId
          ? r.qualityEmpId === me : R.productionOfficer(auth)))
        || (done && !r.prodAt && R.productionManager(auth))
        || (done && !r.factAt && R.factoryManager(auth))
        || (execPending && (r.execEmpId
          ? r.execEmpId === me : R.executionEngineer(auth)));
      out.push(item({
        id: r.id, sourceType: 'productionStage',
        title: `مرحلة ${r.stageName || ''} — ${r.clientName || r.planId}`,
        description: approvals.length
          ? `بانتظار اعتماد: ${approvals.join('، ')}` : r.stageKind,
        status: r.status, dueDate: r.dueDate,
        assignees: [
          { ...empPair(r, 'worker'), name: r.workerName || r.workerName },
          { ...empPair(r, 'quality'), name: r.qualityName || r.qualityName },
          // مهندس التنفيذ المسند مسؤول عن اعتماد التنفيذ بعد انتهاء
          // المرحلة، فيظهر في مسؤولي البند في هذه الحالة فقط.
          ...(execPending ? [empPair(r, 'exec')] : []),
        ],
        documentBranchId: r.docBranchId, documentBranchName: r.docBranchName,
        refType: 'productionStage', refId: r.id,
        route: 'factory/stage-follow',
        linkedEntityType: 'ProductionStage', linkedEntityId: r.id,
        linkedEntityTitle: r.stageName, clientName: r.clientName, roleMine,
      }));
    }
    return out;
  });

  // 2ب) صور Job Order الناقصة (بند بيومى 5) بدل بند
  // «مرحلة منتهية بلا أي صورة» السابق: عدّ الناقص من النموذج
  // الثابت لكل منتج ومكوّن في أوامر تشغيل قائمة غير مسلّمة —
  // صورة 3D معتمدة لكل منتج، ورسم 2D وتصميم تصنيع معتمدان
  // لكل مكوّن. اقتراحات الكتالوج غير المعتمدة لا تُحتسب
  // اكتمالًا، وغياب جدول المعرض يعني لا اعتماد مسجلًا بعد
  // فالناقص هو المطلوب كله. المسؤولان مقعدا التصميم والتنفيذ،
  // ودوري لي لصاحب المقعد أو مهندس بالدور عند فراغ مقعده.
  await run('jobOrderGallery', async () => {
    if (!(await tableReady(pool, sql, 'ExecutionOrders'))) {
      unavailable.push('jobOrderGallery'); return [];
    }
    const hasEng = await tableReady(pool, sql, 'JobOrderEngineers');
    const hasGallery = await tableReady(
      pool, sql, 'JobOrderGalleryImages');
    const orders = await q(`
      SELECT TOP 2000 o.ExecutionOrderId AS id,
        o.TransactionId AS invoiceId, o.Status AS status,
        o.DueDate AS dueDate, o.CreatedAt AS createdAt,
        t.PartyID AS partyId, t.ReferenceNumber AS refNo,
        t.BranchID AS docBranchId, db.BranchNameAr AS docBranchName,
        p.PartyName AS clientName
        ${hasEng ? `, je.DesignEmployeeId AS designEmpId,
          je.ExecutionEmployeeId AS execEmpId,
          ${empCols('de', 'design')}, ${empCols('ee', 'exec')}`
          : ', NULL AS designEmpId, NULL AS execEmpId'}
      FROM ExecutionOrders o
      INNER JOIN Transactions t ON t.TransactionID = o.TransactionId
        AND (t.InvoiceStatus IS NULL OR t.InvoiceStatus <> 'Cancelled')
        AND ISNULL(t.IsDelivered, 0) = 0
      LEFT JOIN Parties p ON p.PartyID = t.PartyID
      LEFT JOIN Branches db ON db.BranchID = t.BranchID
      ${hasEng ? `LEFT JOIN dbo.JobOrderEngineers je
        ON je.PartyId = t.PartyID
        ${EMP('de', 'je.DesignEmployeeId')}
        ${EMP('ee', 'je.ExecutionEmployeeId')}` : ''}
      ORDER BY o.DueDate, o.ExecutionOrderId DESC`);
    if (orders.length === 0) return [];
    const invoiceIds = [...new Set(orders.map((o) => Number(o.invoiceId)))];
    const inList = (ids) => ids.map((id) => Number(id)).join(',');
    const detailRows = [];
    for (let i = 0; i < invoiceIds.length; i += 500) {
      const chunk = invoiceIds.slice(i, i + 500);
      detailRows.push(...await q(`
        SELECT d.TransactionID AS invoiceId, d.ProductID AS productId,
          pr.ProductName AS productName
        FROM TransactionDetails d
        INNER JOIN Products pr ON pr.ProductID = d.ProductID
        WHERE d.TransactionID IN (${inList(chunk)})
        ORDER BY d.DetailID`));
    }
    const productIds = [...new Set(detailRows.map((d) => Number(d.productId)))];
    const componentRows = [];
    for (let i = 0; i < productIds.length; i += 500) {
      const chunk = productIds.slice(i, i + 500);
      if (chunk.length === 0) break;
      componentRows.push(...await q(`
        SELECT ComponentID AS componentId, ProductID AS productId,
          ComponentName AS componentName
        FROM ProductComponents
        WHERE ProductID IN (${inList(chunk)})
        ORDER BY ComponentID`));
    }
    const galleryRows = [];
    if (hasGallery) {
      for (let i = 0; i < invoiceIds.length; i += 500) {
        const chunk = invoiceIds.slice(i, i + 500);
        galleryRows.push(...await q(`
          SELECT TransactionId AS invoiceId, ProductId AS productId,
            ComponentId AS componentId, ImageKind AS kind,
            ApprovedBy AS approvedBy
          FROM dbo.JobOrderGalleryImages
          WHERE TransactionId IN (${inList(chunk)})`));
      }
    }
    const slotRows = [];
    if (await tableReady(pool, sql, 'JobOrderGallerySlotStates')) {
      for (let i = 0; i < invoiceIds.length; i += 500) {
        const chunk = invoiceIds.slice(i, i + 500);
        slotRows.push(...await q(`
          SELECT TransactionId AS invoiceId, ProductId AS productId,
            ComponentId AS componentId, ImageKind AS kind
          FROM dbo.JobOrderGallerySlotStates
          WHERE TransactionId IN (${inList(chunk)})`));
      }
    }
    const slotExempt = (invoiceId, productId, componentId, kind) =>
      slotRows.some((row) => Number(row.invoiceId) === invoiceId
        && Number(row.productId) === Number(productId)
        && (componentId == null
          ? row.componentId == null
          : Number(row.componentId) === Number(componentId))
        && row.kind === kind);
    const out = [];
    for (const order of orders) {
      const invoiceId = Number(order.invoiceId);
      const seen = new Set();
      const products = [];
      for (const detail of detailRows
        .filter((d) => Number(d.invoiceId) === invoiceId)) {
        const productId = Number(detail.productId);
        if (seen.has(productId)) continue;
        seen.add(productId);
        products.push({
          productId,
          productName: detail.productName,
          hasThreeD: galleryRows.some((row) => Number(row.invoiceId) === invoiceId
            && Number(row.productId) === productId
            && row.componentId == null && row.kind === gallery.KIND.ThreeD
            && row.approvedBy),
          threeDExempt: slotExempt(
            invoiceId, productId, null, gallery.KIND.ThreeD),
          components: componentRows
            .filter((c) => Number(c.productId) === productId)
            .map((component) => ({
              componentId: component.componentId,
              componentName: component.componentName,
              hasDrawing: galleryRows.some(
                (row) => Number(row.invoiceId) === invoiceId
                  && Number(row.componentId) === Number(component.componentId)
                  && row.kind === gallery.KIND.Drawing && row.approvedBy),
              drawingExempt: slotExempt(invoiceId, productId,
                component.componentId, gallery.KIND.Drawing),
              hasManufacturing: galleryRows.some(
                (row) => Number(row.invoiceId) === invoiceId
                  && Number(row.componentId) === Number(component.componentId)
                  && row.kind === gallery.KIND.Manufacturing && row.approvedBy),
              manufacturingExempt: slotExempt(invoiceId, productId,
                component.componentId, gallery.KIND.Manufacturing),
            })),
        });
      }
      const summary = gallery.missingSummary(products);
      if (summary.missingCount === 0) continue;
      const roleMine = gallery.canEditGallery({
        isAdmin: false,
        employeeId: me,
        seats: {
          designEmployeeId: order.designEmpId,
          executionEmployeeId: order.execEmpId,
        },
        isDesignRole: R.designEngineer(auth),
        isExecutionRole: R.executionEngineer(auth),
      });
      out.push(item({
        id: order.id, sourceType: 'jobOrderGallery',
        title: `صور ناقصة (${summary.missingCount} من ${summary.requiredCount})`
          + ` — Job Order ${order.clientName || order.refNo || invoiceId}`,
        description: gallery.missingDescription(summary),
        status: order.status, dueDate: order.dueDate,
        createdAt: order.createdAt,
        assignees: [empPair(order, 'design'), empPair(order, 'exec')],
        documentBranchId: order.docBranchId,
        documentBranchName: order.docBranchName,
        refType: 'jobOrder', refId: invoiceId,
        route: `sales/invoices/${invoiceId}/execution`,
        linkedEntityType: 'JobOrder', linkedEntityId: order.id,
        linkedEntityTitle: order.refNo, clientName: order.clientName,
        roleMine,
      }));
    }
    return out;
  });

  // 3) العينات
  await run('sample', async () => {
    if (!(await columnReady(pool, sql, 'ExecutionOrders', 'SampleRequired'))) {
      unavailable.push('sample'); return [];
    }
    const rows = await q(`
      SELECT TOP 2000 o.ExecutionOrderId AS id, o.TransactionId AS invoiceId,
        o.SampleNote AS note, o.SampleDueAt AS dueDate,
        o.SampleResponsibleEmployeeId AS respId, t.BranchID AS docBranchId,
        db.BranchNameAr AS docBranchName, p.PartyName AS clientName,
        ${empCols('re', 'resp')}
      FROM ExecutionOrders o
      INNER JOIN Transactions t ON t.TransactionID = o.TransactionId
      LEFT JOIN Parties p ON p.PartyID = t.PartyID
      LEFT JOIN Branches db ON db.BranchID = t.BranchID
      ${EMP('re', 'o.SampleResponsibleEmployeeId')}
      WHERE o.SampleRequired = 1 AND o.SampleDeliveredAt IS NULL
      ORDER BY o.SampleDueAt, o.ExecutionOrderId DESC`);
    return rows.map((r) => item({
      id: r.id, sourceType: 'sample',
      title: `عينة — ${r.clientName || r.invoiceId}`,
      description: r.note, status: 'Pending', dueDate: r.dueDate,
      assignees: [empPair(r, 'resp')],
      documentBranchId: r.docBranchId, documentBranchName: r.docBranchName,
      refType: 'jobOrder', refId: r.invoiceId,
      route: `sales/invoices/${r.invoiceId}/execution`,
      linkedEntityType: 'JobOrder', linkedEntityId: r.id,
      clientName: r.clientName,
      roleMine: !r.respId && policy.jobOrder.canDeliverSampleByRole(auth),
    }));
  });

  // 4) دعوات الخطة (اجتماعات بانتظار رد المدعو)
  await run('planInvitation', async () => {
    if (!(await tableReady(pool, sql, 'ProductionPlanAttendees'))) {
      unavailable.push('planInvitation'); return [];
    }
    const rows = await q(`
      SELECT TOP 2000 a.AttendeeId AS id, a.UserId AS userId,
        a.EmployeeName AS attendeeName, a.Status AS status,
        m.MeetingAt AS dueDate, m.ExecutionOrderId AS orderId,
        u.employeeID AS empId, t.PartyID AS partyId,
        t.BranchID AS docBranchId, db.BranchNameAr AS docBranchName,
        p.PartyName AS clientName, ${empCols('ae', 'att')}
      FROM ProductionPlanAttendees a
      INNER JOIN ProductionPlanMeetings m ON m.MeetingId = a.MeetingId
      LEFT JOIN Users u ON u.UserID = a.UserId
      LEFT JOIN ExecutionOrders o ON o.ExecutionOrderId = m.ExecutionOrderId
      LEFT JOIN Transactions t ON t.TransactionID = o.TransactionId
      LEFT JOIN Parties p ON p.PartyID = t.PartyID
      LEFT JOIN Branches db ON db.BranchID = t.BranchID
      ${EMP('ae', 'u.employeeID')}
      WHERE a.Status IS NULL OR a.Status IN ('Pending', 'Invited')
      ORDER BY m.MeetingAt, a.AttendeeId DESC`);
    return rows.map((r) => item({
      id: r.id, sourceType: 'planInvitation',
      title: `دعوة خطة إنتاج — ${r.clientName || r.orderId}`,
      description: 'بانتظار رد المدعو على دعوة الاجتماع',
      status: r.status || 'Pending', dueDate: r.dueDate,
      assignees: [{ ...empPair(r, 'att'), name: r.attendeeName || r.attName }],
      documentBranchId: r.docBranchId, documentBranchName: r.docBranchName,
      refType: 'jobOrder', refId: r.orderId,
      route: 'factory/production-plans',
      linkedEntityType: 'JobOrder', linkedEntityId: r.orderId,
      clientName: r.clientName, roleMine: false,
    }));
  });

  // 5) الشكاوى
  await run('complaint', async () => {
    const rows = await q(`
      SELECT TOP 2000 c.ComplaintID AS id, c.Subject AS title,
        c.Details AS description, c.Priority AS priority, c.Status AS status,
        c.ComplaintDate AS createdAt, c.AssignedTo AS assignedTo,
        p.PartyName AS clientName, t.BranchID AS docBranchId,
        db.BranchNameAr AS docBranchName, ${empCols('ce', 'assignee')}
      FROM Complaints c
      LEFT JOIN Parties p ON p.PartyID = c.PartyID
      LEFT JOIN Transactions t ON t.TransactionID = c.TransactionID
      LEFT JOIN Branches db ON db.BranchID = t.BranchID
      ${EMP('ce', 'c.AssignedTo')}
      WHERE ISNULL(c.IsActive, 1) = 1 AND c.Status NOT IN (4, 5)
      ORDER BY c.ComplaintDate DESC, c.ComplaintID DESC`);
    const statusAr = { 1: 'جديدة', 2: 'قيد المعالجة', 3: 'بانتظار العميل', 6: 'مصعّدة' };
    return rows.map((r) => item({
      id: r.id, sourceType: 'complaint',
      title: r.title || `شكوى — ${r.clientName || r.id}`,
      description: r.description, status: statusAr[r.status] || String(r.status),
      priority: r.priority != null ? String(r.priority) : null,
      createdAt: r.createdAt, assignees: [empPair(r, 'assignee')],
      documentBranchId: r.docBranchId, documentBranchName: r.docBranchName,
      refType: 'complaint', refId: r.id, route: 'frm_Complaints_Main',
      linkedEntityType: 'Complaint', linkedEntityId: r.id,
      linkedEntityTitle: r.title, clientName: r.clientName,
      roleMine: r.status === 6 && policy.complaints.canEscalate(auth),
    }));
  });

  // 6) الصيانة
  await run('maintenance', async () => {
    const rows = await q(`
      SELECT TOP 2000 m.MaintenanceId AS id, m.IssueDescription AS description,
        m.Status AS status, m.DueDate AS dueDate, m.CreatedAt AS createdAt,
        m.HandledByEmployeeId AS handledId, m.ResponsibleEmployeeId AS respId,
        t.BranchID AS docBranchId, db.BranchNameAr AS docBranchName,
        COALESCE(party.PartyName, txParty.PartyName) AS clientName,
        ${empCols('he', 'handled')}, ${empCols('re', 'resp')}
      FROM DeliveryMaintenanceItems m
      INNER JOIN Transactions t ON t.TransactionID = m.TransactionId
      LEFT JOIN Parties party ON party.PartyID = m.PartyId
      LEFT JOIN Parties txParty ON txParty.PartyID = t.PartyID
      LEFT JOIN Branches db ON db.BranchID = t.BranchID
      ${EMP('he', 'm.HandledByEmployeeId')} ${EMP('re', 'm.ResponsibleEmployeeId')}
      WHERE m.IsVoided = 0
        AND m.Status IN ('Pending', 'InProgress', 'ReadyForRedelivery', 'Unrepairable')
      ORDER BY m.DueDate, m.MaintenanceId DESC`);
    return rows.map((r) => item({
      id: r.id, sourceType: 'maintenance',
      title: `صيانة — ${r.clientName || r.id}`,
      description: r.description, status: r.status,
      dueDate: r.dueDate, createdAt: r.createdAt,
      assignees: [empPair(r, 'handled'), empPair(r, 'resp')],
      documentBranchId: r.docBranchId, documentBranchName: r.docBranchName,
      refType: 'maintenance', refId: r.id, route: 'delivery-maintenance',
      linkedEntityType: 'Maintenance', linkedEntityId: r.id,
      clientName: r.clientName,
      roleMine: !r.handledId && !r.respId
        && (R.productionManager(auth) || R.factoryManager(auth)),
    }));
  });

  // 7) التسليم
  await run('delivery', async () => {
    if (!policy.delivery.canView(auth)) return [];
    const rows = await q(`
      SELECT TOP 2000 t.TransactionID AS id, t.ReferenceNumber AS refNo,
        t.DueDate AS dueDate, t.TransactionDate AS createdAt,
        t.DeliveryEmployeeId AS deliveryEmpId, t.EmpId AS salesEmpId,
        t.BranchID AS docBranchId, db.BranchNameAr AS docBranchName,
        p.PartyName AS clientName,
        ${empCols('de', 'delivery')}, ${empCols('se', 'sales')}
      FROM Transactions t
      LEFT JOIN Parties p ON p.PartyID = t.PartyID
      LEFT JOIN Branches db ON db.BranchID = t.BranchID
      ${EMP('de', 't.DeliveryEmployeeId')} ${EMP('se', 't.EmpId')}
      WHERE t.TransactionType = 'Sale'
        AND (t.InvoiceStatus IS NULL OR t.InvoiceStatus <> 'Cancelled')
        AND ISNULL(t.IsDelivered, 0) = 0
      ORDER BY t.DueDate, t.TransactionID DESC`);
    return rows.map((r) => item({
      id: r.id, sourceType: 'delivery',
      title: `تسليم — ${r.clientName || r.refNo || r.id}`,
      description: r.refNo ? `فاتورة ${r.refNo}` : null,
      status: 'Pending', dueDate: r.dueDate, createdAt: r.createdAt,
      assignees: [empPair(r, 'delivery'), empPair(r, 'sales')],
      documentBranchId: r.docBranchId, documentBranchName: r.docBranchName,
      refType: 'delivery', refId: r.id, route: 'sales-delivery-status',
      linkedEntityType: 'Delivery', linkedEntityId: r.id,
      linkedEntityTitle: r.refNo, clientName: r.clientName,
      // لمسؤول التسليم المسند، ولمندوب التسليم عند غياب المسؤول فقط.
      roleMine: !r.deliveryEmpId && R.deliveryOfficer(auth),
    }));
  });

  // 8) طلبات شراء الخامات + صرف الخامات (قاعدة الظهور بالدور وحده)
  const mat = materialVisibility({
    isAdmin: admin, isAccountManager: R.accountManager(auth),
    isAccountant: R.account(auth), isFactory: R.factory(auth),
    isStorekeeper: R.materialStorekeeper(auth),
  });
  await run('materialPurchase', async () => {
    // لا بوابة خروج هنا: صاحب الطلب يرى طلباته حتى لو لم يكن من
    // أدوار الظهور (استثناء ضيق)، وغيرهم محجوبون أدناه وبـ mineOnly.
    if (!(await tableReady(pool, sql, 'MaterialPurchaseRequests'))) {
      unavailable.push('materialPurchase'); return [];
    }
    const rows = await q(`
      SELECT TOP 2000 r.RequestId AS id, r.RequestNumber AS refNo,
        r.Reason AS description, r.Status AS status, r.CreatedAt AS createdAt,
        r.RequestedBy AS requestedBy, w.BranchID AS docBranchId,
        db.BranchNameAr AS docBranchName, u.employeeID AS reqEmpId,
        ${empCols('qe', 'requester')}
      FROM dbo.MaterialPurchaseRequests r
      LEFT JOIN Warehouses w ON w.WarehouseID = r.WarehouseId
      LEFT JOIN Branches db ON db.BranchID = w.BranchID
      LEFT JOIN Users u ON u.Username = r.RequestedBy
      ${EMP('qe', 'u.employeeID')}
      WHERE r.Status IN ('PendingFactoryReview', 'PendingApproval',
        'Approved', 'PartiallyApproved')
      ORDER BY r.RequestId DESC`);
    const myName = String(ctx.username || '').trim().toLowerCase();
    return rows.filter((r) => mat.purchase
      || r.reqEmpId === me
      || (myName && String(r.requestedBy || '').trim().toLowerCase() === myName))
    .map((r) => item({
      id: r.id, sourceType: 'materialPurchase',
      title: `طلب شراء خامات ${r.refNo || r.id}`,
      description: r.description, status: r.status, createdAt: r.createdAt,
      assignees: [empPair(r, 'requester')],
      documentBranchId: r.docBranchId, documentBranchName: r.docBranchName,
      refType: 'materialPurchase', refId: r.id,
      route: `factory/material-purchase-requests/${r.id}`,
      linkedEntityType: 'MaterialPurchaseRequest', linkedEntityId: r.id,
      linkedEntityTitle: r.refNo,
      roleMine: r.reqEmpId === me
        || (myName && String(r.requestedBy || '').trim().toLowerCase() === myName)
        || (r.status === 'PendingFactoryReview' && R.factory(auth))
        || (r.status === 'PendingApproval'
          && (R.accountManager(auth) || admin)),
      mineOnly: !mat.purchase,
    }));
  });
  await run('materialIssue', async () => {
    if (!mat.issue) return [];
    if (!(await tableReady(pool, sql, 'ProductionPlanMaterialRequests'))) {
      unavailable.push('materialIssue'); return [];
    }
    const rows = await q(`
      SELECT TOP 2000 mr.RequestId AS id, mr.MaterialName AS materialName,
        mr.Quantity AS quantity, mr.Unit AS unit, mr.Note AS description,
        mr.CreatedAt AS createdAt, mr.StageId AS stageId,
        mr.OwnerUserId AS ownerUserId, mr.OwnerName AS ownerName,
        ou.employeeID AS ownerEmpId, ${empCols('oe', 'owner')}
      FROM ProductionPlanMaterialRequests mr
      LEFT JOIN Users ou ON ou.UserID = mr.OwnerUserId
      ${EMP('oe', 'ou.employeeID')}
      ORDER BY mr.RequestId DESC`);
    return rows.map((r) => item({
      id: r.id, sourceType: 'materialIssue',
      title: `صرف خامات — ${r.materialName || r.id}`,
      description: [r.quantity, r.unit, r.description].filter(Boolean).join(' '),
      status: 'Pending', createdAt: r.createdAt,
      assignees: [{ ...empPair(r, 'owner'), name: r.ownerName || r.ownerName }],
      refType: 'materialIssue', refId: r.id, route: 'factory/material-issues',
      linkedEntityType: 'ProductionStage', linkedEntityId: r.stageId,
      linkedEntityTitle: r.materialName,
      roleMine: R.materialStorekeeper(auth) || R.factory(auth),
    }));
  });

  // 9) تواصلات الليدز المفتوحة + الفرص واعتمادات إغلاقها
  await run('leadInteraction', async () => {
    if (!policy.crm.leads.canView(auth) && !policy.crm.tasks.canView(auth)) return [];
    const rows = await q(`
      SELECT TOP 2000 i.LeadInteractionId AS id, i.Summary AS title,
        i.Notes AS description, i.NextFollowUpDate AS dueDate,
        i.CreatedAt AS createdAt, l.LeadId AS leadId, l.FullName AS clientName,
        l.LeadStatus AS status, ${empCols('ie', 'actor')}, ${empCols('ae', 'assigned')}
      FROM LeadInteractions i
      INNER JOIN LeadsCRM l ON l.LeadId = i.LeadId
      ${EMP('ie', 'i.EmployeeId')} ${EMP('ae', 'l.AssignedEmployeeId')}
      WHERE i.NextFollowUpDate IS NOT NULL AND ISNULL(i.IsCompleted, 0) = 0
        AND ISNULL(l.IsConverted, 0) = 0
        AND ISNULL(l.LeadStatus, N'') NOT IN (N'محول', N'مرفوض')
      ORDER BY i.NextFollowUpDate, i.LeadInteractionId DESC`);
    return rows.map((r) => item({
      id: r.id, sourceType: 'leadInteraction',
      title: r.title || `متابعة عميل محتمل — ${r.clientName || r.leadId}`,
      description: r.description, status: r.status,
      dueDate: r.dueDate, createdAt: r.createdAt,
      assignees: [empPair(r, 'actor'), empPair(r, 'assigned')],
      refType: 'lead', refId: r.leadId, route: 'crm/leads',
      linkedEntityType: 'Lead', linkedEntityId: r.leadId,
      clientName: r.clientName, roleMine: false,
    }));
  });
  await run('opportunity', async () => {
    if (!policy.crm.opportunities.canView(auth)) return [];
    const rows = await q(`
      SELECT TOP 2000 o.OpportunityID AS id, o.NextFollowUpDate AS dueDate,
        o.CreatedAt AS createdAt, o.StageID AS stageId, o.PartyID AS partyId,
        p.PartyName AS clientName, ${empCols('oe', 'owner')},
        o.BranchID AS docBranchId, db.BranchNameAr AS docBranchName
      FROM SalesOpportunities o
      LEFT JOIN Parties p ON p.PartyID = o.PartyID
      LEFT JOIN Branches db ON db.BranchID = o.BranchID
      ${EMP('oe', 'o.EmployeeID')}
      WHERE o.IsActive = 1 AND o.NextFollowUpDate IS NOT NULL AND o.StageID NOT IN (3, 4, 5)
      ORDER BY o.NextFollowUpDate, o.OpportunityID DESC`);
    return rows.map((r) => item({
      id: r.id, sourceType: 'opportunity',
      title: `متابعة فرصة — ${r.clientName || r.id}`,
      status: 'Pending', dueDate: r.dueDate, createdAt: r.createdAt,
      assignees: [empPair(r, 'owner')],
      documentBranchId: r.docBranchId,
      documentBranchName: r.docBranchName ?? null,
      refType: 'opportunity', refId: r.id, route: 'crm/opportunities',
      linkedEntityType: 'Opportunity', linkedEntityId: r.id,
      clientName: r.clientName, roleMine: false,
    }));
  });
  await run('closureApproval', async () => {
    if (!(await tableReady(pool, sql, 'OpportunityClosureApprovalRequests'))) {
      unavailable.push('closureApproval'); return [];
    }
    const rows = await q(`
      SELECT TOP 2000 RequestID, OpportunityID, PartyID, Status,
        RequestedBy, RequestedAt, RequestReasonNotes
      FROM OpportunityClosureApprovalRequests
      WHERE Status = N'Pending'
      ORDER BY RequestedAt DESC, RequestID DESC`);
    const open = rows.filter((r) => {
      const s = String(r.Status || r.status || '').toLowerCase();
      return !['approved', 'rejected', 'cancelled', 'completed'].includes(s);
    });
    return open.map((r) => {
      const id = r.RequestID ?? r.RequestId ?? r.Id ?? r.id;
      const oppId = r.OpportunityID ?? r.OpportunityId ?? null;
      return item({
        id, sourceType: 'closureApproval',
        title: `اعتماد إغلاق فرصة ${oppId || id}`,
        status: r.Status || 'Pending',
        createdAt: r.CreatedAt || r.RequestedAt || null,
        assignees: [],
        refType: 'opportunity', refId: oppId,
        route: 'crm/opportunities/closure-requests',
        linkedEntityType: 'Opportunity', linkedEntityId: oppId,
        roleMine: admin || policy.crm.opportunities.canManageClosure(auth),
      });
    });
  });

  return { items, unavailable: [...new Set(unavailable)] };
}

module.exports = { loadSourceItems, tableReady, columnReady };
