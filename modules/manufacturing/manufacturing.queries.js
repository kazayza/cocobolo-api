// ============================================================
// استعلامات التصنيع: نفس جداول بلازور بلا أي مخطط جديد.
// خطة الإنتاج لأمر تنفيذ معتمد على فاتورة بيع غير ملغاة، وخطة
// الصيانة (PlanKind = Maintenance) لأمر صيانة غير ملغي في جداول
// ProductionPlans وProductionStages وDeliveryMaintenanceItems —
// بلا فاتورة ولا أمر تنفيذ وهمي. لا أسعار ولا تكاليف في أي استعلام.
// ============================================================

const { sql, connectDB } = require('../../core/database');
const logic = require('./manufacturing.logic');

// أعمدة خطة موحدة للنوعين. قبل سكربت خطة الصيانة (غياب عمودي
// PlanKind/MaintenanceId) تبقى خطط الإنتاج وحدها كما كانت، وتُعرض
// حقول الصيانة فارغة — لا خطأ ولا صفوف مخترعة.
async function planSelect(pool) {
  const select = await planSelectInner(pool);
  return { ...select, from: `FROM ProductionPlans p ${select.joins}` };
}

async function planSelectInner(pool) {
  // لا يكفي وجود عمودي الخطة: الاستعلام يلمس أعمدة أمر الصيانة
  // كلها، وغياب أي منها (سكربت لم يُشغَّل بعد) كان يُسقط قائمة
  // خطط الإنتاج كلها بخطأ عمود بدل عرض خطط الإنتاج وحدها.
  const maintenanceColumns = [
    'MaintenanceId', 'PartyId', 'IssueDescription', 'CostBearer',
    'Status', 'DueDate', 'IsVoided',
  ];
  let maintenance = await columnReady(pool, 'ProductionPlans', 'PlanKind')
    && await columnReady(pool, 'ProductionPlans', 'MaintenanceId')
    && await tableReady(pool, 'DeliveryMaintenanceItems');
  if (maintenance) {
    for (const column of maintenanceColumns) {
      if (!await columnReady(pool, 'DeliveryMaintenanceItems', column)) {
        maintenance = false;
        break;
      }
    }
  }
  if (!maintenance) {
    return {
      maintenance: false,
      columns: `
        p.PlanId AS planId,
        'Production' AS planKind,
        CAST(NULL AS int) AS maintenanceId,
        p.ExecutionOrderId AS executionOrderId,
        p.Status AS status,
        p.CreatedBy AS createdBy,
        p.CreatedAt AS createdAt,
        p.SavedBy AS savedBy,
        p.SavedAt AS savedAt,
        o.DueDate AS deliveryDate,
        o.PeriodDays AS periodDays,
        o.PeerReviewStatus AS peerReviewStatus,
        o.PeerReviewBy AS peerReviewBy,
        t.TransactionID AS invoiceId,
        t.ReferenceNumber AS invoiceNumber,
        t.PartyID AS partyId,
        party.PartyName AS clientName,
        CAST(NULL AS nvarchar(1000)) AS issueDescription,
        CAST(NULL AS nvarchar(20)) AS costBearer,
        CAST(NULL AS nvarchar(50)) AS maintenanceStatus`,
      joins: `
        INNER JOIN ExecutionOrders o
          ON o.ExecutionOrderId = p.ExecutionOrderId AND o.Status = 'Approved'
        INNER JOIN Transactions t
          ON t.TransactionID = o.TransactionId
          AND t.TransactionType = 'Sale'
          AND (t.InvoiceStatus IS NULL OR t.InvoiceStatus <> 'Cancelled')
        INNER JOIN Parties party ON party.PartyID = t.PartyID`,
      valid: '1 = 1',
    };
  }
  const isMaint = "p.PlanKind = 'Maintenance'";
  return {
    maintenance: true,
    columns: `
      p.PlanId AS planId,
      p.PlanKind AS planKind,
      p.MaintenanceId AS maintenanceId,
      CASE WHEN ${isMaint} THEN NULL ELSE p.ExecutionOrderId END
        AS executionOrderId,
      p.Status AS status,
      p.CreatedBy AS createdBy,
      p.CreatedAt AS createdAt,
      p.SavedBy AS savedBy,
      p.SavedAt AS savedAt,
      CASE WHEN ${isMaint} THEN m.DueDate ELSE o.DueDate END AS deliveryDate,
      o.PeriodDays AS periodDays,
      o.PeerReviewStatus AS peerReviewStatus,
      o.PeerReviewBy AS peerReviewBy,
      CASE WHEN ${isMaint} THEN NULL ELSE t.TransactionID END AS invoiceId,
      CASE WHEN ${isMaint} THEN NULL ELSE t.ReferenceNumber END
        AS invoiceNumber,
      CASE WHEN ${isMaint} THEN m.PartyId ELSE t.PartyID END AS partyId,
      party.PartyName AS clientName,
      m.IssueDescription AS issueDescription,
      m.CostBearer AS costBearer,
      m.Status AS maintenanceStatus`,
    joins: `
      LEFT JOIN ExecutionOrders o
        ON o.ExecutionOrderId = p.ExecutionOrderId AND o.Status = 'Approved'
        AND NOT (${isMaint})
      LEFT JOIN Transactions t
        ON t.TransactionID = o.TransactionId
        AND t.TransactionType = 'Sale'
        AND (t.InvoiceStatus IS NULL OR t.InvoiceStatus <> 'Cancelled')
      LEFT JOIN DeliveryMaintenanceItems m
        ON ${isMaint} AND m.MaintenanceId = p.MaintenanceId
        AND m.IsVoided = 0
      LEFT JOIN Parties party
        ON party.PartyID = CASE WHEN ${isMaint} THEN m.PartyId ELSE t.PartyID END`,
    // خطة صيانة بأمر صيانة قائم، أو خطة إنتاج بأمر معتمد وفاتورة
    // بيع غير ملغاة — غير ذلك لا يظهر في أي سطح.
    valid: `((${isMaint}) AND m.MaintenanceId IS NOT NULL)
      OR (NOT (${isMaint}) AND o.ExecutionOrderId IS NOT NULL
        AND t.TransactionID IS NOT NULL)`,
  };
}

const STAGE_COLUMNS = `
  s.StageId AS stageId,
  s.PlanId AS planId,
  s.StageName AS stageName,
  s.StageKind AS stageKind,
  s.SortOrder AS sortOrder,
  s.Status AS status,
  s.QualityStatus AS qualityStatus,
  s.QualityBy AS qualityBy,
  s.QualityAt AS qualityAt,
  s.QualitySubstituteBy AS qualitySubstituteBy,
  s.QualitySubstituteAt AS qualitySubstituteAt,
  s.DurationDays AS durationDays,
  s.PlannedStart AS plannedStart,
  s.PlannedEnd AS plannedEnd,
  s.ActualStart AS actualStart,
  s.ActualEnd AS actualEnd,
  s.WorkerUserId AS workerUserId,
  s.WorkerName AS workerName,
  s.QualityUserId AS qualityUserId,
  s.QualityUserName AS qualityUserName,
  s.Instructions AS instructions,
  s.Note AS note,
  s.DatesSetBy AS datesSetBy,
  s.DatesSetAt AS datesSetAt,
  s.ProductionApprovedBy AS productionApprovedBy,
  s.ProductionApprovedAt AS productionApprovedAt,
  s.FactoryApprovedBy AS factoryApprovedBy,
  s.FactoryApprovedAt AS factoryApprovedAt,
  s.ExecutionApprovedBy AS executionApprovedBy,
  s.ExecutionApprovedAt AS executionApprovedAt`;

// فحوص وجود الجداول/الأعمدة الاختيارية (سكربتات بلازور الإضافية)
// تُخزَّن «موجود» فقط، كما في خدمات بلازور، حتى لا يعلق الغياب.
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

async function usernameOfUser(pool, userId) {
  if (!(Number(userId) > 0)) return null;
  const result = await pool.request()
    .input('userId', sql.Int, userId)
    .query(`SELECT Username FROM Users WHERE UserID = @userId`);
  return result.recordset[0]?.Username || null;
}


// أسماء مستخدمي مجموعة مسؤولي مراحل دفعة واحدة (لإشعارات
// المرحلة التالية وترحيل المواعيد بلا استعلام لكل مرحلة).
async function usernamesOfUsers(pool, userIds) {
  const ids = [...new Set((userIds || []).map(Number).filter((id) => id > 0))];
  const map = new Map();
  if (ids.length === 0) return map;
  const request = pool.request();
  const names = ids.map((id, i) => {
    request.input(`u${i}`, sql.Int, id);
    return `@u${i}`;
  });
  const result = await request.query(`
    SELECT UserID AS userId, Username AS username
    FROM Users WHERE UserID IN (${names.join(',')})`);
  for (const row of result.recordset) {
    if (row.username) map.set(Number(row.userId), row.username);
  }
  return map;
}

// ─── مقعدا مهندس التصميم/التنفيذ ───────────────────────────
// آخر تعديل بيومى: المقعد الصريح بمعرف الموظف في
// JobOrderEngineers هو الحاكم وحده في الخطط والمهام ومتابعة
// المراحل والمراجعة والاعتماد والصور والصيانة. لا دور ولا فرع
// ولا أول اسم مستخدم يعرض العمل لغير المسند. إن فرغ مقعد
// التنفيذ أُنشئت مهمة إسناد مفتوحة واحدة لكل مدير مسؤول
// (مدير المصنع، وإلا الأدمن) على CRM_Tasks القائمة، بلا جدول
// أو سكريبت جديد، ولا تتكرر ما دامت مفتوحة.
async function assignedEngineerEmployee(pool, partyId, column) {
  if (!(partyId > 0) || !(await tableReady(pool, 'JobOrderEngineers'))) return null;
  const result = await pool.request()
    .input('partyId', sql.Int, partyId)
    .query(`SELECT ${column} AS employeeId FROM dbo.JobOrderEngineers WHERE PartyId = @partyId`);
  const id = result.recordset[0]?.employeeId;
  return id == null ? null : Number(id);
}

async function engineerSeats(pool, partyId) {
  const seats = { designEmployeeId: null, executionEmployeeId: null };
  if (!(partyId > 0) || !(await tableReady(pool, 'JobOrderEngineers'))) return seats;
  const result = await pool.request()
    .input('partyId', sql.Int, partyId)
    .query(`SELECT DesignEmployeeId, ExecutionEmployeeId
            FROM dbo.JobOrderEngineers WHERE PartyId = @partyId`);
  const row = result.recordset[0];
  if (row) {
    seats.designEmployeeId = row.DesignEmployeeId ?? null;
    seats.executionEmployeeId = row.ExecutionEmployeeId ?? null;
  }
  return seats;
}

// معرف موظف جلسة المستخدم من قاعدة البيانات إن لم يحمله التوكن:
// المقعد يُحسم بمعرف الموظف، فغيابه من الجلسة لا يُخفي خطط المسند.
async function myEmployeeId(pool, auth) {
  const fromAuth = Number(auth?.employeeId) || null;
  if (fromAuth != null) return fromAuth;
  if (!(Number(auth?.userId) > 0)) return null;
  const result = await pool.request()
    .input('userId', sql.Int, auth.userId)
    .query(`SELECT employeeID FROM Users WHERE UserID = @userId`);
  const id = result.recordset[0]?.employeeID;
  return id == null ? null : Number(id);
}

function normalizedRole(value) {
  return String(value || '').replace(/[\s_-]+/g, '').toLowerCase();
}

async function assignmentManagers(pool) {
  const result = await pool.request().query(`
    SELECT u.Username, u.Role, u.employeeID AS employeeId
    FROM Users u
    INNER JOIN Employees e ON e.EmployeeID = u.employeeID
    WHERE (u.IsActive IS NULL OR u.IsActive = 1)
      AND u.Username IS NOT NULL AND u.employeeID IS NOT NULL
      AND (e.Status = N'نشط' OR e.Status = N'Active')`);
  const byRole = (role) => result.recordset
    .filter((u) => normalizedRole(u.Role) === role);
  const factory = byRole('factorymanager');
  const chosen = factory.length ? factory : byRole('admin');
  const seen = new Set();
  return chosen.filter((u) => {
    const id = Number(u.employeeId);
    if (!(id > 0) || seen.has(id)) return false;
    seen.add(id);
    return true;
  }).map((u) => ({
    employeeId: Number(u.employeeId), username: u.Username,
  }));
}

async function ensureExecutionSeatAssignmentTask(pool, {
  partyId, partyName = null, actor = 'System',
} = {}) {
  const id = Number(partyId) || null;
  if (!id) return [];
  try {
    const assigned = await assignedEngineerEmployee(
      pool, id, 'ExecutionEmployeeId',
    );
    if (assigned != null) return [];
    if (!(await tableReady(pool, 'CRM_Tasks'))) return [];
    let name = String(partyName || '').trim();
    if (!name) {
      const party = await pool.request()
        .input('partyId', sql.Int, id)
        .query(`SELECT PartyName FROM Parties WHERE PartyID = @partyId`);
      name = String(party.recordset[0]?.PartyName || '').trim() || 'العميل';
    }
    const managers = await assignmentManagers(pool);
    const created = [];
    const description = `إسناد مهندس تنفيذ للعميل ${name}: مقعد مهندس التنفيذ فارغ، عيّن مهندس التنفيذ المسؤول حتى تظهر له الخطط والمراحل والاعتماد والصور.`;
    for (const manager of managers) {
      const result = await pool.request()
        .input('partyId', sql.Int, id)
        .input('assignedTo', sql.Int, manager.employeeId)
        .input('description', sql.NVarChar(sql.MAX), description)
        .input('title', sql.NVarChar(250), `إسناد مهندس تنفيذ — ${name}`.slice(0, 250))
        .input('actor', sql.NVarChar(100), String(actor || 'System').slice(0, 100))
        .query(`
          DECLARE @InsertedTasks TABLE (TaskID int NOT NULL);
          INSERT INTO CRM_Tasks (
            PartyID, AssignedTo, TaskDescription, DueDate, Priority,
            Status, AssignmentSource, TaskScope, IsActive, CreatedBy,
            CreatedAt, ReminderEnabled, LinkedEntityType,
            LinkedEntityId, LinkedEntityTitle
          )
          OUTPUT INSERTED.TaskID INTO @InsertedTasks (TaskID)
          SELECT @partyId, @assignedTo, @description,
            CAST(GETDATE() AS date), N'High', N'Pending',
            N'ExecutionSeat', N'General', 1, @actor, GETDATE(), 1,
            N'Customer', @partyId, @title
          WHERE NOT EXISTS (
            SELECT 1 FROM CRM_Tasks
            WHERE PartyID = @partyId AND AssignedTo = @assignedTo
              AND AssignmentSource = N'ExecutionSeat'
              AND ISNULL(TaskScope, N'') = N'General'
              AND IsActive = 1
              AND Status NOT IN (N'Completed', N'Cancelled')
          );
          SELECT TaskID FROM @InsertedTasks;`);
      const taskId = result.recordset[0]?.TaskID;
      if (!taskId) continue;
      created.push(taskId);
      try {
        const notifications = require('../notifications/notifications.queries');
        await notifications.createNotification({
          title: 'إسناد مهندس تنفيذ',
          message: description,
          recipientUser: manager.username,
          relatedTable: 'CRM_Tasks',
          relatedId: taskId,
          formName: 'crm/general-tasks',
          createdBy: String(actor || 'System'),
        });
      } catch (err) {
        console.error('execution seat assignment notice:', err.message);
      }
    }
    return created;
  } catch (err) {
    // فشل مهمة الإسناد لا يوسّع النطاق ولا يُسقط القراءة الأصلية.
    console.error('execution seat assignment task:', err.message);
    return [];
  }
}

async function ensureExecutionSeatAssignmentTasks(pool, parties, actor) {
  const unique = new Map();
  for (const party of parties || []) {
    const partyId = Number(party?.partyId ?? party) || null;
    if (partyId && !unique.has(partyId)) {
      unique.set(partyId, party?.partyName || party?.clientName || null);
    }
  }
  const created = [];
  for (const [partyId, partyName] of unique) {
    created.push(...await ensureExecutionSeatAssignmentTask(pool, {
      partyId, partyName, actor,
    }));
  }
  return created;
}

// أسماء مستخدمي مقعد المهندس للإشعارات: كل حسابات الموظف
// المسند فقط. المقعد الفارغ لا يحوّل الإشعار لأصحاب الدور؛
// مهمة الإسناد للمدير هي المسار الوحيد.
async function engineerRecipients(pool, partyId, kind, actor = 'System') {
  if (!(partyId > 0)) return [];
  const column = kind === 'design' ? 'DesignEmployeeId' : 'ExecutionEmployeeId';
  const assigned = await assignedEngineerEmployee(pool, partyId, column);
  if (assigned == null) {
    if (kind === 'execution') {
      await ensureExecutionSeatAssignmentTask(pool, { partyId, actor });
    }
    return [];
  }
  const result = await pool.request()
    .input('employeeId', sql.Int, assigned)
    .query(`
      SELECT Username FROM Users
      WHERE employeeID = @employeeId
        AND (IsActive IS NULL OR IsActive = 1) AND Username IS NOT NULL`);
  return [...new Set(result.recordset.map((r) => r.Username).filter(Boolean))];
}

async function isEngineerSeat(pool, auth, partyId, kind) {
  if (!(partyId > 0)) return false;
  const column = kind === 'design' ? 'DesignEmployeeId' : 'ExecutionEmployeeId';
  const assigned = await assignedEngineerEmployee(pool, partyId, column);
  if (assigned == null && kind === 'execution') {
    await ensureExecutionSeatAssignmentTask(pool, {
      partyId, actor: auth?.username || 'System',
    });
  }
  const mine = await myEmployeeId(pool, auth);
  return logic.engineerSeatDecision({
    assignedEmployeeId: assigned, myEmployeeId: mine,
  });
}

// عملاء مقعد المهندس من قائمة، بالمقعد الصريح وحده. فراغ مقعد
// التنفيذ ينشئ مهمة الإسناد للمدير ولا يضيف العميل لأي صاحب دور.
async function engineerSeatParties(pool, auth, partyIds, kind) {
  const result = new Set();
  const ids = [...new Set((partyIds || []).map(Number).filter((id) => id > 0))];
  if (!ids.length) return result;
  const column = kind === 'design' ? 'DesignEmployeeId' : 'ExecutionEmployeeId';
  const assigned = new Map();
  if (await tableReady(pool, 'JobOrderEngineers')) {
    const request = pool.request();
    const names = ids.map((id, i) => {
      request.input(`p${i}`, sql.Int, id);
      return `@p${i}`;
    });
    const rows = await request.query(`
      SELECT PartyId, ${column} AS employeeId
      FROM dbo.JobOrderEngineers WHERE PartyId IN (${names.join(',')})`);
    for (const row of rows.recordset) {
      if (row.employeeId != null) {
        assigned.set(Number(row.PartyId), Number(row.employeeId));
      }
    }
  }
  const mine = await myEmployeeId(pool, auth);
  const empty = [];
  for (const partyId of ids) {
    const assignedId = assigned.get(partyId) ?? null;
    if (logic.engineerSeatDecision({
      assignedEmployeeId: assignedId, myEmployeeId: mine,
    })) result.add(partyId);
    if (assignedId == null && kind === 'execution') empty.push(partyId);
  }
  if (empty.length) {
    await ensureExecutionSeatAssignmentTasks(
      pool, empty, auth?.username || 'System',
    );
  }
  return result;
}

// ─── الخطط ───────────────────────────────────────────────────
async function listPlans(auth) {
  const pool = await connectDB();
  const select = await planSelect(pool);
  const result = await pool.request()
    .input('userId', sql.Int, auth.userId)
    .query(`
      SELECT ${select.columns},
        (SELECT TOP 1 a.Status FROM ProductionPlanMeetings mtg
          INNER JOIN ProductionPlanAttendees a ON a.MeetingId = mtg.MeetingId
          WHERE mtg.ExecutionOrderId = p.ExecutionOrderId AND a.UserId = @userId)
          AS invitationStatus,
        CASE WHEN EXISTS (
          SELECT 1 FROM ProductionStages st
          WHERE st.PlanId = p.PlanId
            AND (st.WorkerUserId = @userId OR st.QualityUserId = @userId)
        ) THEN 1 ELSE 0 END AS isStageAssigned
      ${select.from}
      WHERE ${select.valid}
        ${select.maintenance
          ? "AND (p.PlanKind <> 'Maintenance' OR p.Status = 'Saved')"
          : ''}
      ORDER BY ${select.maintenance
        ? "CASE WHEN p.PlanKind = 'Maintenance' THEN m.DueDate ELSE o.DueDate END"
        : 'o.DueDate'}, p.PlanId`);
  return result.recordset;
}

async function stagesOfPlans(pool, planIds) {
  if (planIds.length === 0) return [];
  const request = pool.request();
  const names = planIds.map((id, i) => {
    request.input(`id${i}`, sql.Int, id);
    return `@id${i}`;
  });
  const result = await request.query(`
    SELECT ${STAGE_COLUMNS}
    FROM ProductionStages s
    WHERE s.PlanId IN (${names.join(',')})
    ORDER BY s.PlanId, s.SortOrder, s.StageId`);
  return result.recordset;
}

async function getPlan(pool, planId) {
  const select = await planSelect(pool);
  const result = await pool.request()
    .input('planId', sql.Int, planId)
    .query(`
      SELECT ${select.columns} ${select.from}
      WHERE p.PlanId = @planId AND ${select.valid}`);
  return result.recordset[0] || null;
}

async function getMeeting(pool, executionOrderId) {
  const meetingResult = await pool.request()
    .input('orderId', sql.Int, executionOrderId)
    .query(`
      SELECT MeetingId AS meetingId, ExecutionOrderId AS executionOrderId,
             CreatedBy AS createdBy, CreatedAt AS createdAt, MeetingAt AS meetingAt
      FROM ProductionPlanMeetings
      WHERE ExecutionOrderId = @orderId`);
  const meeting = meetingResult.recordset[0];
  if (!meeting) return null;
  const attendeesResult = await pool.request()
    .input('meetingId', sql.Int, meeting.meetingId)
    .query(`
      SELECT AttendeeId AS attendeeId, UserId AS userId,
             EmployeeName AS employeeName, Department AS department,
             JobTitle AS jobTitle, Status AS status, Note AS note,
             DecidedAt AS decidedAt
      FROM ProductionPlanAttendees
      WHERE MeetingId = @meetingId
      ORDER BY AttendeeId`);
  return { ...meeting, attendees: attendeesResult.recordset };
}

// سياق مرحلة واحدة مع خطتها ونوعها وعميلها (لكل إجراءات المرحلة).
// خطة الصيانة بلا أمر تنفيذ ولا فاتورة: الحقول المقابلة فارغة.
async function getStageContext(pool, stageId) {
  const select = await planSelect(pool);
  const planFields = select.maintenance ? `
        p.Status AS planStatus,
        p.PlanKind AS planKind,
        p.MaintenanceId AS maintenanceId,
        CASE WHEN p.PlanKind = 'Maintenance' THEN NULL
             ELSE p.ExecutionOrderId END AS executionOrderId,
        CASE WHEN p.PlanKind = 'Maintenance' THEN m.DueDate
             ELSE o.DueDate END AS deliveryDate,
        o.CreatedAt AS orderCreatedAt,
        o.PeerReviewStatus AS peerReviewStatus,
        o.PeerReviewBy AS peerReviewBy,
        CASE WHEN p.PlanKind = 'Maintenance' THEN NULL
             ELSE t.TransactionID END AS invoiceId,
        CASE WHEN p.PlanKind = 'Maintenance' THEN NULL
             ELSE t.ReferenceNumber END AS invoiceNumber,
        CASE WHEN p.PlanKind = 'Maintenance' THEN m.PartyId
             ELSE t.PartyID END AS partyId,
        party.PartyName AS clientName,
        m.IssueDescription AS issueDescription,
        m.CostBearer AS costBearer` : `
        p.Status AS planStatus,
        'Production' AS planKind,
        CAST(NULL AS int) AS maintenanceId,
        p.ExecutionOrderId AS executionOrderId,
        o.DueDate AS deliveryDate,
        o.CreatedAt AS orderCreatedAt,
        o.PeerReviewStatus AS peerReviewStatus,
        o.PeerReviewBy AS peerReviewBy,
        t.TransactionID AS invoiceId,
        t.ReferenceNumber AS invoiceNumber,
        t.PartyID AS partyId,
        party.PartyName AS clientName,
        CAST(NULL AS nvarchar(1000)) AS issueDescription,
        CAST(NULL AS nvarchar(20)) AS costBearer`;
  const result = await pool.request()
    .input('stageId', sql.Int, stageId)
    .query(`
      SELECT ${STAGE_COLUMNS}, ${planFields}
      FROM ProductionStages s
      INNER JOIN ProductionPlans p ON p.PlanId = s.PlanId
      ${select.joins}
      WHERE s.StageId = @stageId AND ${select.valid}`);
  return result.recordset[0] || null;
}

// مشاركة المستخدم الشخصية في خطة (مدعو/مسؤول مرحلة أو جودة).
async function planInvolvement(pool, plan, userId) {
  const result = await pool.request()
    .input('planId', sql.Int, plan.planId)
    .input('orderId', sql.Int, plan.executionOrderId)
    .input('userId', sql.Int, userId)
    .query(`
      SELECT
        (SELECT TOP 1 a.Status FROM ProductionPlanMeetings m
          INNER JOIN ProductionPlanAttendees a ON a.MeetingId = m.MeetingId
          WHERE m.ExecutionOrderId = @orderId AND a.UserId = @userId)
          AS invitationStatus,
        CASE WHEN EXISTS (
          SELECT 1 FROM ProductionStages s
          WHERE s.PlanId = @planId
            AND (s.WorkerUserId = @userId OR s.QualityUserId = @userId)
        ) THEN 1 ELSE 0 END AS isStageAssigned`);
  const row = result.recordset[0] || {};
  return {
    invitationStatus: row.invitationStatus || null,
    isAttendee: Boolean(row.invitationStatus),
    isStageAssigned: row.isStageAssigned === 1,
  };
}

// ─── الفرعيتان والصور والخامات: عدّادات لكل مرحلة ────────────
async function subStagesOfStages(pool, stageIds) {
  if (stageIds.length === 0 || !(await tableReady(pool, 'ProductionCarpentrySubStages'))) {
    return [];
  }
  const request = pool.request();
  const names = stageIds.map((id, i) => {
    request.input(`id${i}`, sql.Int, id);
    return `@id${i}`;
  });
  const result = await request.query(`
    SELECT SubStageId AS subStageId, StageId AS stageId, TypeCode AS typeCode,
           PlannedStart AS plannedStart, PlannedEnd AS plannedEnd
    FROM ProductionCarpentrySubStages
    WHERE StageId IN (${names.join(',')})
    ORDER BY StageId, PlannedStart, SubStageId`);
  return result.recordset;
}

async function countsOfStages(pool, stageIds) {
  const counts = new Map(stageIds.map((id) => [Number(id), { images: 0, materials: 0 }]));
  if (stageIds.length === 0) return counts;
  const bind = (request) => stageIds.map((id, i) => {
    request.input(`id${i}`, sql.Int, id);
    return `@id${i}`;
  }).join(',');
  if (await tableReady(pool, 'ProductionStageImages')) {
    const request = pool.request();
    const result = await request.query(`
      SELECT StageId AS stageId, COUNT(*) AS c
      FROM ProductionStageImages
      WHERE StageId IN (${bind(request)})
      GROUP BY StageId`);
    for (const row of result.recordset) {
      const entry = counts.get(Number(row.stageId));
      if (entry) entry.images = Number(row.c) || 0;
    }
  }
  if (await columnReady(pool, 'ProductionPlanMaterialRequests', 'StageId')) {
    const request = pool.request();
    const result = await request.query(`
      SELECT StageId AS stageId, COUNT(*) AS c
      FROM ProductionPlanMaterialRequests
      WHERE StageId IN (${bind(request)})
      GROUP BY StageId`);
    for (const row of result.recordset) {
      const entry = counts.get(Number(row.stageId));
      if (entry) entry.materials = Number(row.c) || 0;
    }
  }
  return counts;
}

async function pendingDateRequestStageIds(pool, stageIds) {
  if (stageIds.length === 0) return new Set();
  const request = pool.request();
  const names = stageIds.map((id, i) => {
    request.input(`id${i}`, sql.Int, id);
    return `@id${i}`;
  });
  const result = await request.query(`
    SELECT DISTINCT StageId AS stageId
    FROM ProductionStageDateRequests
    WHERE Status = 'Pending' AND StageId IN (${names.join(',')})`);
  return new Set(result.recordset.map((r) => Number(r.stageId)));
}

// ─── متابعة المراحل وخطة القسم ───────────────────────────────
// مصدر LoadFollowAsync: مراحل الخطط المحفوظة — إنتاجًا وصيانة —
// في متابعة واحدة، والصيانة بعلامتها وبلا مبالغ.
async function followStages() {
  const pool = await connectDB();
  const select = await planSelect(pool);
  const planFields = select.maintenance ? `
      p.PlanKind AS planKind,
      p.MaintenanceId AS maintenanceId,
      CASE WHEN p.PlanKind = 'Maintenance' THEN NULL
           ELSE p.ExecutionOrderId END AS executionOrderId,
      p.Status AS planStatus,
      CASE WHEN p.PlanKind = 'Maintenance' THEN m.DueDate
           ELSE o.DueDate END AS deliveryDate,
      CASE WHEN p.PlanKind = 'Maintenance' THEN m.PartyId
           ELSE t.PartyID END AS partyId,
      party.PartyName AS clientName,
      m.IssueDescription AS issueDescription` : `
      'Production' AS planKind,
      CAST(NULL AS int) AS maintenanceId,
      p.ExecutionOrderId AS executionOrderId,
      p.Status AS planStatus,
      o.DueDate AS deliveryDate,
      t.PartyID AS partyId,
      party.PartyName AS clientName,
      CAST(NULL AS nvarchar(1000)) AS issueDescription`;
  const result = await pool.request().query(`
    SELECT ${STAGE_COLUMNS}, ${planFields}
    FROM ProductionStages s
    INNER JOIN ProductionPlans p ON p.PlanId = s.PlanId AND p.Status = 'Saved'
    ${select.joins}
    WHERE ${select.valid}
    ORDER BY CASE WHEN s.PlannedEnd IS NULL THEN 1 ELSE 0 END,
             s.PlannedEnd, p.PlanId, s.SortOrder, s.StageId`);
  return result.recordset;
}

// ─── العينة والتسليم ─────────────────────────────────────────
// لقطة العينة على أمر التنفيذ (ExecutionSampleService.GetByOrderAsync)
// خلف حارس الأعمدة، وآخر دفعة قشرة ودهان من خطة الإنتاج.
async function sampleState(pool, executionOrderId) {
  let snapshot = null;
  if (await columnReady(pool, 'ExecutionOrders', 'SampleRequired')) {
    const hasImage = await columnReady(pool, 'ExecutionOrders', 'SampleImagePath');
    const result = await pool.request()
      .input('orderId', sql.Int, executionOrderId)
      .query(`
        SELECT SampleRequired, SampleNote, SampleDueAt, SampleDeliveredAt,
               SampleResponsibleEmployeeId${hasImage ? ', SampleImagePath' : ''}
        FROM ExecutionOrders WHERE ExecutionOrderId = @orderId`);
    const row = result.recordset[0];
    if (row) {
      snapshot = {
        required: row.SampleRequired === true || row.SampleRequired === 1,
        note: row.SampleNote || null,
        imagePath: hasImage ? (row.SampleImagePath || null) : null,
        dueAt: logic.isoDateTime(row.SampleDueAt),
        deliveredAt: logic.isoDateTime(row.SampleDeliveredAt),
        responsibleEmployeeId: row.SampleResponsibleEmployeeId ?? null,
      };
    }
  }
  let batch = null;
  if (await tableReady(pool, 'ProductionPlanSampleBatches')) {
    const hasPaths = await columnReady(pool, 'ProductionPlanSampleBatches', 'VeneerImagePath');
    const result = await pool.request()
      .input('orderId', sql.Int, executionOrderId)
      .query(`
        SELECT TOP 1 BatchId AS batchId, SentAt AS sentAt, DueAt AS dueAt,
               Status AS status, SentBy AS sentBy, DecidedAt AS decidedAt,
               DecidedBy AS decidedBy, Note AS note
               ${hasPaths ? ', VeneerImagePath AS veneerImagePath, PaintImagePath AS paintImagePath' : ''}
        FROM ProductionPlanSampleBatches
        WHERE ExecutionOrderId = @orderId
        ORDER BY SentAt DESC, BatchId DESC`);
    const row = result.recordset[0];
    if (row) {
      batch = {
        batchId: row.batchId,
        sentAt: logic.isoDateTime(row.sentAt),
        dueAt: logic.isoDateTime(row.dueAt),
        status: row.status,
        sentBy: row.sentBy,
        decidedAt: logic.isoDateTime(row.decidedAt),
        decidedBy: row.decidedBy || null,
        note: row.note || null,
        veneerImagePath: row.veneerImagePath || null,
        paintImagePath: row.paintImagePath || null,
      };
    }
  }
  if (!snapshot && !batch) return null;
  return {
    required: snapshot ? snapshot.required : true,
    note: snapshot?.note || null,
    imagePath: snapshot?.imagePath || null,
    dueAt: snapshot?.dueAt || null,
    deliveredAt: snapshot?.deliveredAt || null,
    responsibleEmployeeId: snapshot?.responsibleEmployeeId ?? null,
    batch,
    statusText: logic.sampleStatusText(batch),
  };
}

// دفعات تسليم العميل على الفاتورة (InvoiceDeliveries غير الملغاة،
// وبنودها بالاسم والكمية فقط — بلا أسعار).
async function deliveryState(pool, invoiceId, deliveryDate) {
  const batches = [];
  if (await tableReady(pool, 'InvoiceDeliveries')) {
    const result = await pool.request()
      .input('invoiceId', sql.Int, invoiceId)
      .query(`
        SELECT DeliveryId AS deliveryId, DeliveryDate AS deliveryDate,
               DeliveryEmployeeName AS deliveryEmployeeName,
               Notes AS notes, RecordedBy AS recordedBy,
               RecordedAt AS recordedAt, CompletedInvoice AS completedInvoice
        FROM InvoiceDeliveries
        WHERE TransactionId = @invoiceId AND IsVoided = 0
        ORDER BY DeliveryDate, DeliveryId`);
    for (const row of result.recordset) {
      batches.push({
        deliveryId: row.deliveryId,
        deliveryDate: logic.isoDate(row.deliveryDate),
        deliveryEmployeeName: row.deliveryEmployeeName || null,
        notes: row.notes || null,
        recordedBy: row.recordedBy,
        recordedAt: logic.isoDateTime(row.recordedAt),
        completedInvoice: row.completedInvoice === true || row.completedInvoice === 1,
        items: [],
      });
    }
    if (batches.length > 0 && await tableReady(pool, 'InvoiceDeliveryItems')) {
      const request = pool.request();
      const names = batches.map((b, i) => {
        request.input(`d${i}`, sql.Int, b.deliveryId);
        return `@d${i}`;
      });
      const items = await request.query(`
        SELECT idi.DeliveryId AS deliveryId, pr.ProductName AS productName,
               idi.Quantity AS quantity, idi.AcceptedQty AS acceptedQuantity
        FROM InvoiceDeliveryItems idi
        INNER JOIN TransactionDetails td ON td.DetailID = idi.TransactionDetailId
        INNER JOIN Products pr ON pr.ProductID = td.ProductID
        WHERE idi.DeliveryId IN (${names.join(',')})
        ORDER BY idi.DeliveryId, idi.DeliveryItemId`);
      const byId = new Map(batches.map((b) => [Number(b.deliveryId), b]));
      for (const item of items.recordset) {
        byId.get(Number(item.deliveryId))?.items.push({
          productName: item.productName,
          quantity: Number(item.quantity),
          acceptedQuantity: Number(item.acceptedQuantity),
        });
      }
    }
  }
  return { deliveryDate: logic.isoDate(deliveryDate), batches };
}

// ─── صور المرحلة ─────────────────────────────────────────────
// قطع المنتج كما GetPiecesAsync: بنود أمر التنفيذ ومكوناتها
// (الخامات Material ليست قطعًا تُصوَّر).
async function stagePieces(pool, executionOrderId) {
  const linesResult = await pool.request()
    .input('orderId', sql.Int, executionOrderId)
    .query(`
      SELECT ProductId AS productId, ProductName AS productName
      FROM ExecutionOrderLines
      WHERE ExecutionOrderId = @orderId
      ORDER BY LineId`);
  const lines = linesResult.recordset;
  const productIds = [...new Set(lines.map((l) => Number(l.productId)))];
  let components = [];
  if (productIds.length > 0) {
    const request = pool.request();
    const names = productIds.map((id, i) => {
      request.input(`p${i}`, sql.Int, id);
      return `@p${i}`;
    });
    const hasKind = await columnReady(pool, 'ProductComponents', 'ComponentKind');
    const result = await request.query(`
      SELECT ComponentID AS componentId, ProductID AS productId,
             ComponentName AS componentName, Quantity AS quantity
             ${hasKind ? ', ComponentKind AS componentKind' : ''}
      FROM ProductComponents
      WHERE ProductID IN (${names.join(',')})
      ORDER BY ComponentID`);
    components = result.recordset.filter(
      (c) => String(c.componentKind || '').toLowerCase() !== 'material',
    );
  }
  const pieces = [];
  for (const line of lines) {
    const own = components.filter((c) => Number(c.productId) === Number(line.productId));
    if (own.length === 0) {
      pieces.push({
        productId: Number(line.productId),
        productName: line.productName,
        componentId: null,
        componentName: 'المنتج بالكامل',
        quantity: 1,
      });
    } else {
      for (const component of own) {
        pieces.push({
          productId: Number(line.productId),
          productName: line.productName,
          componentId: Number(component.componentId),
          componentName: component.componentName,
          quantity: Number(component.quantity),
        });
      }
    }
  }
  return pieces;
}

// خانة صورة مرحلة الصيانة: منتج أمر الصيانة نفسه إن سُجّل،
// «المنتج بالكامل» — بلا بنود أمر تنفيذ وهمية.
async function maintenancePiece(pool, maintenanceId) {
  if (!(Number(maintenanceId) > 0)) return [];
  const result = await pool.request()
    .input('maintenanceId', sql.Int, maintenanceId)
    .query(`
      SELECT m.ProductId AS productId, pr.ProductName AS productName
      FROM DeliveryMaintenanceItems m
      LEFT JOIN Products pr ON pr.ProductID = m.ProductId
      WHERE m.MaintenanceId = @maintenanceId AND m.IsVoided = 0`);
  const row = result.recordset[0];
  if (!row || !(Number(row.productId) > 0)) return [];
  return [{
    productId: Number(row.productId),
    productName: row.productName || 'منتج الصيانة',
    componentId: null,
    componentName: 'المنتج بالكامل',
    quantity: 1,
  }];
}

async function stageImages(pool, stageId, imageKind) {
  const hasContent = await columnReady(pool, 'ProductionStageImages', 'ImageContent');
  const result = await pool.request()
    .input('stageId', sql.Int, stageId)
    .input('kind', sql.NVarChar(20), imageKind)
    .query(`
      SELECT ImageId AS imageId, StageId AS stageId, ImageKind AS imageKind,
             ProductId AS productId, ProductName AS productName,
             ComponentId AS componentId, ComponentName AS componentName,
             FileName AS fileName, OriginalFileName AS originalFileName,
             FileSize AS fileSize, MimeType AS mimeType,
             UploadedBy AS uploadedBy, UploadedAt AS uploadedAt,
             ${hasContent ? 'CASE WHEN ImageContent IS NULL THEN 0 ELSE 1 END' : '0'} AS hasContent
      FROM ProductionStageImages
      WHERE StageId = @stageId AND ImageKind = @kind
      ORDER BY UploadedAt, ImageId`);
  return result.recordset;
}

async function getImage(pool, imageId) {
  const hasContent = await columnReady(pool, 'ProductionStageImages', 'ImageContent');
  const result = await pool.request()
    .input('imageId', sql.Int, imageId)
    .query(`
      SELECT ImageId AS imageId, StageId AS stageId, ImageKind AS imageKind,
             ProductId AS productId, ProductName AS productName,
             ComponentId AS componentId, ComponentName AS componentName,
             FileName AS fileName, OriginalFileName AS originalFileName,
             FileSize AS fileSize, MimeType AS mimeType,
             UploadedBy AS uploadedBy, UploadedAt AS uploadedAt,
             ${hasContent ? 'ImageContent' : 'CAST(NULL AS VARBINARY(MAX))'} AS imageContent
      FROM ProductionStageImages
      WHERE ImageId = @imageId`);
  return result.recordset[0] || null;
}

// ─── طلبات تغيير التاريخ ─────────────────────────────────────
async function listDateChangeRequests(status) {
  const pool = await connectDB();
  const request = pool.request();
  let where = '';
  if (status && status !== 'all') {
    request.input('status', sql.NVarChar(20), status);
    where = 'WHERE r.Status = @status';
  }
  const result = await request.query(`
    SELECT r.RequestId AS requestId, r.StageId AS stageId,
           s.StageName AS stageName, s.PlanId AS planId,
           p.ExecutionOrderId AS executionOrderId,
           party.PartyName AS clientName,
           r.OldStart AS oldStart, r.OldEnd AS oldEnd,
           r.NewStart AS newStart, r.NewEnd AS newEnd,
           r.Reason AS reason, r.RequestedBy AS requestedBy,
           r.RequestedAt AS requestedAt, r.Status AS status,
           r.DecidedBy AS decidedBy, r.DecidedAt AS decidedAt
    FROM ProductionStageDateRequests r
    INNER JOIN ProductionStages s ON s.StageId = r.StageId
    INNER JOIN ProductionPlans p ON p.PlanId = s.PlanId
    INNER JOIN ExecutionOrders o
      ON o.ExecutionOrderId = p.ExecutionOrderId AND o.Status = 'Approved'
    INNER JOIN Transactions t
      ON t.TransactionID = o.TransactionId
      AND t.TransactionType = 'Sale'
      AND (t.InvoiceStatus IS NULL OR t.InvoiceStatus <> 'Cancelled')
    INNER JOIN Parties party ON party.PartyID = t.PartyID
    ${where}
    ORDER BY r.RequestedAt DESC, r.RequestId DESC`);
  return result.recordset;
}

async function getDateChangeRequest(pool, requestId) {
  const result = await pool.request()
    .input('requestId', sql.Int, requestId)
    .query(`
      SELECT RequestId AS requestId, StageId AS stageId,
             OldStart AS oldStart, OldEnd AS oldEnd,
             NewStart AS newStart, NewEnd AS newEnd,
             Reason AS reason, RequestedBy AS requestedBy,
             RequestedAt AS requestedAt, Status AS status
      FROM ProductionStageDateRequests
      WHERE RequestId = @requestId`);
  return result.recordset[0] || null;
}

// الحد الأقصى القياسي للمرحلة من الكتالوج (إن وُجد).
async function standardDays(pool, stageName) {
  if (!(await tableReady(pool, 'ProductionStageNames'))
    || !(await columnReady(pool, 'ProductionStageNames', 'StandardDays'))) {
    return null;
  }
  const result = await pool.request()
    .input('name', sql.NVarChar(200), stageName)
    .query(`
      SELECT TOP 1 StandardDays AS standardDays
      FROM ProductionStageNames WHERE Name = @name`);
  const days = result.recordset[0]?.standardDays;
  return days == null ? null : Number(days);
}

// طرق بدء مراحل خطة (أعمدة اختيارية خلف حارسها).
async function startModes(pool, planId) {
  const modes = new Map();
  if (!(await columnReady(pool, 'ProductionStages', 'StartMode'))
    || !(await columnReady(pool, 'ProductionStages', 'StartRefStageId'))) {
    return modes;
  }
  const result = await pool.request()
    .input('planId', sql.Int, planId)
    .query(`
      SELECT StageId AS stageId, StartMode AS mode, StartRefStageId AS refStageId
      FROM ProductionStages
      WHERE PlanId = @planId AND StartMode IS NOT NULL`);
  for (const row of result.recordset) {
    modes.set(Number(row.stageId), {
      mode: row.mode || 'Manual',
      refStageId: row.refStageId == null ? null : Number(row.refStageId),
    });
  }
  return modes;
}

async function stageDependencies(pool, stageIds) {
  if (stageIds.length === 0) return [];
  const request = pool.request();
  const names = stageIds.map((id, i) => {
    request.input(`id${i}`, sql.Int, id);
    return `@id${i}`;
  });
  const result = await request.query(`
    SELECT StageId AS stageId, DependsOnStageId AS dependsOnStageId
    FROM ProductionStageDependencies
    WHERE StageId IN (${names.join(',')})
       OR DependsOnStageId IN (${names.join(',')})`);
  return result.recordset;
}

// اعتماديات مراحل خطة واحدة خريطةً لبوابة البدء (مرحلة ← سابقاتها).
async function dependenciesByStage(pool, stageIds) {
  const map = new Map();
  const rows = await stageDependencies(pool, stageIds);
  const wanted = new Set(stageIds.map(Number));
  for (const row of rows) {
    if (!wanted.has(Number(row.stageId))) continue;
    const list = map.get(Number(row.stageId)) || [];
    list.push(Number(row.dependsOnStageId));
    map.set(Number(row.stageId), list);
  }
  return map;
}

// تعذرات مفتوحة على مراحل (ProductionExcuses غير المغلقة) للعرض
// على بطاقة المرحلة كما في صفحة الخطة.
async function openExcusesOfStages(pool, stageIds) {
  const byStage = new Map();
  if (stageIds.length === 0 || !(await tableReady(pool, 'ProductionExcuses'))) {
    return byStage;
  }
  const request = pool.request();
  const names = stageIds.map((id, i) => {
    request.input(`id${i}`, sql.Int, id);
    return `@id${i}`;
  });
  const result = await request.query(`
    SELECT ExcuseId AS excuseId, StageId AS stageId, Note AS note,
           RequestedBy AS requestedBy, RequestedAt AS requestedAt,
           Status AS status
    FROM ProductionExcuses
    WHERE StageId IN (${names.join(',')}) AND Status <> 'Closed'
    ORDER BY RequestedAt DESC, ExcuseId DESC`);
  for (const row of result.recordset) {
    const list = byStage.get(Number(row.stageId)) || [];
    list.push(row);
    byStage.set(Number(row.stageId), list);
  }
  return byStage;
}

// ─── الخامات المتوقعة على مرحلة ──────────────────────────────
const MATERIAL_COLUMNS = `
  RequestId AS requestId, MeetingId AS meetingId,
  MaterialName AS materialName, Quantity AS quantity, Unit AS unit,
  OwnerUserId AS ownerUserId, OwnerName AS ownerName, Note AS note,
  StageId AS stageId, SourceKey AS sourceKey,
  CreatedBy AS createdBy, CreatedAt AS createdAt`;

async function stageMaterials(pool, stageId) {
  const result = await pool.request()
    .input('stageId', sql.Int, stageId)
    .query(`
      SELECT ${MATERIAL_COLUMNS}
      FROM ProductionPlanMaterialRequests
      WHERE StageId = @stageId
      ORDER BY RequestId`);
  return result.recordset;
}

async function getMaterial(pool, requestId) {
  const result = await pool.request()
    .input('requestId', sql.Int, requestId)
    .query(`
      SELECT ${MATERIAL_COLUMNS}
      FROM ProductionPlanMaterialRequests
      WHERE RequestId = @requestId`);
  return result.recordset[0] || null;
}


// مرشحو حلّ تحذير اعتماد مهندس التنفيذ القادم من الويب:
// الرقم المرتبط قد يكون مرحلة أو خطة أو أمر تنفيذ بحسب جدوله.
// خطط إنتاج محفوظة فقط، وبنفس صلاحية planSelect (أمر بيع معتمد
// وفاتورة بيع غير ملغاة). لا إنشاء إشعار هنا إطلاقًا.
async function executionWarningCandidates(pool, relatedTable, relatedId) {
  const table = String(relatedTable || '').trim().toLowerCase();
  const conditions = {
    productionstages: 's.StageId = @relatedId',
    productionplans: 'p.PlanId = @relatedId',
    executionorders: 'p.ExecutionOrderId = @relatedId',
  };
  const condition = conditions[table];
  if (!condition || !(Number(relatedId) > 0)) return [];
  const select = await planSelect(pool);
  const planFields = select.maintenance ? `
        p.Status AS planStatus,
        p.PlanKind AS planKind,
        p.MaintenanceId AS maintenanceId,
        p.ExecutionOrderId AS executionOrderId,
        o.DueDate AS deliveryDate,
        o.PeerReviewStatus AS peerReviewStatus,
        o.PeerReviewBy AS peerReviewBy,
        t.TransactionID AS invoiceId,
        t.ReferenceNumber AS invoiceNumber,
        t.PartyID AS partyId,
        party.PartyName AS clientName` : `
        p.Status AS planStatus,
        'Production' AS planKind,
        CAST(NULL AS int) AS maintenanceId,
        p.ExecutionOrderId AS executionOrderId,
        o.DueDate AS deliveryDate,
        o.PeerReviewStatus AS peerReviewStatus,
        o.PeerReviewBy AS peerReviewBy,
        t.TransactionID AS invoiceId,
        t.ReferenceNumber AS invoiceNumber,
        t.PartyID AS partyId,
        party.PartyName AS clientName`;
  const productionOnly = select.maintenance
    ? "AND (p.PlanKind IS NULL OR p.PlanKind <> 'Maintenance')"
    : '';
  const result = await pool.request()
    .input('relatedId', sql.Int, Number(relatedId))
    .query(`
      SELECT ${STAGE_COLUMNS}, ${planFields}
      FROM ProductionStages s
      INNER JOIN ProductionPlans p ON p.PlanId = s.PlanId
      ${select.joins}
      WHERE ${condition}
        AND p.Status = 'Saved'
        ${productionOnly}
        AND ${select.valid}
      ORDER BY CASE WHEN s.PlannedEnd IS NULL THEN 1 ELSE 0 END,
               s.PlannedEnd, s.SortOrder, s.StageId`);
  return result.recordset;
}

module.exports = {
  tableReady,
  columnReady,
  usernameOfUser,
  usernamesOfUsers,
  engineerSeats,
  myEmployeeId,
  ensureExecutionSeatAssignmentTask,
  ensureExecutionSeatAssignmentTasks,
  engineerRecipients,
  isEngineerSeat,
  engineerSeatParties,
  listPlans,
  stagesOfPlans,
  getPlan,
  getMeeting,
  getStageContext,
  executionWarningCandidates,
  planInvolvement,
  subStagesOfStages,
  countsOfStages,
  pendingDateRequestStageIds,
  followStages,
  sampleState,
  deliveryState,
  stagePieces,
  maintenancePiece,
  stageImages,
  getImage,
  listDateChangeRequests,
  getDateChangeRequest,
  standardDays,
  startModes,
  stageDependencies,
  dependenciesByStage,
  openExcusesOfStages,
  stageMaterials,
  getMaterial,
};
