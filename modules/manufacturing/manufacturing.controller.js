// ============================================================
// Phase C — متحكم التصنيع: خطط الإنتاج ومراحلها واجتماعها وخاماتها
// المتوقعة وصورها وطلبات تغيير تواريخها، ببوابات بلازور نفسها.
// الإشعارات عبر createNotificationSmart (صف + دفع) بنصوص بلازور.
// لا أسعار ولا تكاليف في أي رد.
// ============================================================

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { sql, connectDB } = require('../../core/database');
const policy = require('../../shared/authorization.policy');
const notifications = require('../notifications/notifications.queries');
const logic = require('./manufacturing.logic');
const queries = require('./manufacturing.queries');

const MAX_IMAGES_PER_STAGE = 100;

function fail(res, status, message) {
  return res.status(status).json({ success: false, message });
}

function ok(res, data, message = 'تمت العملية بنجاح', status = 200) {
  return res.status(status).json({ success: true, message, ...data });
}

function positiveInt(value) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function actorName(auth) {
  return auth?.fullName || auth?.username || 'System';
}

// إرسال إشعارات منطقية؛ فشل إشعار لا يُسقط الإجراء نفسه أبدًا.
async function sendNotices(notices, createdBy, stageId = null) {
  for (const notice of notices || []) {
    for (const target of notice.targets || []) {
      try {
        await notifications.createNotificationSmart({
          title: notice.title,
          message: notice.message,
          createdBy,
          formName: notice.formName,
          relatedTable: notice.relatedTable,
          relatedId: notice.relatedId ?? stageId,
        }, target);
      } catch (err) {
        console.error('manufacturing notification:', err.message);
      }
    }
  }
}

// إشعارا صور المرحلة عند الاعتماد والإنهاء والصور مرفقة، مرة واحدة
// لكل مرحلة ونوع (ProductionStageImageService.NotifyIfCompleteAsync).
async function notifyIfComplete(pool, stageId, createdBy) {
  try {
    if (!(await queries.tableReady(pool, 'ProductionStageImages'))
      || !(await queries.tableReady(pool, 'ProductionStageImageNotices'))) return;
    const stage = await queries.getStageContext(pool, stageId);
    if (!stage || !logic.fullyClosed(stage)) return;
    const kind = logic.imageKindForStage(stage);
    if (kind === 'Stage') return;
    const images = await queries.stageImages(pool, stageId, kind);
    if (images.length === 0) return;
    const notices = logic.imageNotices({
      kind,
      clientName: stage.clientName || 'العميل',
      invoiceNumber: stage.invoiceNumber,
      executionOrderId: stage.executionOrderId,
    });
    for (const notice of notices) {
      let claimed = false;
      try {
        const result = await pool.request()
          .input('stageId', sql.Int, stageId)
          .input('kind', sql.NVarChar(20), notice.noticeKind)
          .input('sentBy', sql.NVarChar(100), createdBy)
          .query(`
            INSERT INTO ProductionStageImageNotices (StageId, NoticeKind, SentAt, SentBy)
            SELECT @stageId, @kind, GETDATE(), @sentBy
            WHERE NOT EXISTS (
              SELECT 1 FROM ProductionStageImageNotices
              WHERE StageId = @stageId AND NoticeKind = @kind
            )`);
        claimed = (result.rowsAffected?.[0] || 0) > 0;
      } catch (err) {
        // قيد فريد (مرحلة + نوع): سبقنا غيرنا، فلا تكرار.
        if (err.number !== 2601 && err.number !== 2627) throw err;
      }
      if (claimed) await sendNotices([notice], createdBy, stageId);
    }
  } catch (err) {
    console.error('manufacturing image notices:', err.message);
  }
}

async function notifyOverrun(pool, auth, executionOrderId, stage) {
  try {
    const limit = await queries.standardDays(pool, stage.stageName);
    await sendNotices(logic.notifyStandardOverrun({
      executionOrderId,
      stageName: stage.stageName,
      enteredDays: Number(stage.durationDays) || 0,
      limitDays: limit,
      stageId: stage.stageId,
    }), auth.username, stage.stageId);
  } catch (err) {
    console.error('manufacturing overrun notice:', err.message);
  }
}

// ─── تشكيل الردود ────────────────────────────────────────────
function shapeSubStages(subStages) {
  return (subStages || []).map((sub) => ({
    subStageId: sub.subStageId,
    typeCode: sub.typeCode,
    typeName: logic.subStageName(sub.typeCode),
    plannedStart: logic.isoDate(sub.plannedStart),
    plannedEnd: logic.isoDate(sub.plannedEnd),
  }));
}

function shapeStage(stage, extras = {}) {
  return {
    stageId: stage.stageId,
    planId: stage.planId,
    stageName: stage.stageName,
    stageKind: stage.stageKind || null,
    sortOrder: stage.sortOrder,
    status: stage.status,
    qualityStatus: stage.qualityStatus,
    durationDays: stage.durationDays,
    plannedStart: logic.isoDate(stage.plannedStart),
    plannedEnd: logic.isoDate(stage.plannedEnd),
    actualStart: logic.isoDateTime(stage.actualStart),
    actualEnd: logic.isoDateTime(stage.actualEnd),
    workerUserId: stage.workerUserId ?? null,
    workerName: stage.workerName || null,
    qualityUserId: stage.qualityUserId ?? null,
    qualityUserName: stage.qualityUserName || null,
    instructions: stage.instructions || null,
    note: stage.note || null,
    datesSetBy: stage.datesSetBy || null,
    datesSetAt: logic.isoDateTime(stage.datesSetAt),
    approvals: logic.approvalsOf(stage),
    subStages: shapeSubStages(extras.subStages),
    imagesCount: extras.imagesCount ?? 0,
    materialsCount: extras.materialsCount ?? 0,
    actions: extras.actions,
  };
}

// إجراءات مراحل خطة واحدة دفعة واحدة (عدّادات وفرعيتان وطلبات معلّقة).
async function shapePlanStages(pool, auth, plan, stages, planCtx) {
  const stageIds = stages.map((s) => s.stageId);
  const [subStages, counts, pendingDates] = await Promise.all([
    queries.subStagesOfStages(pool, stageIds),
    queries.countsOfStages(pool, stageIds),
    queries.pendingDateRequestStageIds(pool, stageIds),
  ]);
  const subsByStage = new Map();
  for (const sub of subStages) {
    const list = subsByStage.get(Number(sub.stageId)) || [];
    list.push(sub);
    subsByStage.set(Number(sub.stageId), list);
  }
  return stages.map((stage) => shapeStage(stage, {
    subStages: subsByStage.get(Number(stage.stageId)) || [],
    imagesCount: counts.get(Number(stage.stageId))?.images ?? 0,
    materialsCount: counts.get(Number(stage.stageId))?.materials ?? 0,
    actions: logic.stageActions(stage, {
      auth,
      planStatus: plan.status,
      isExecutionSeat: planCtx.isExecutionSeat,
      canViewPlan: planCtx.canView,
      hasPendingDateRequest: pendingDates.has(Number(stage.stageId)),
      canEditMaterialsStage: logic.canEditStageMaterials(auth, stage),
    }),
  }));
}

// سياق رؤية خطة لمستخدم: مشاركة شخصية + مقعدا المهندسين + مراجع النظير.
async function planContext(pool, auth, plan) {
  const involvement = await queries.planInvolvement(pool, plan, auth.userId);
  const [isExecutionSeat, isDesignSeat] = await Promise.all([
    queries.isEngineerSeat(pool, auth, plan.partyId, 'execution'),
    queries.isEngineerSeat(pool, auth, plan.partyId, 'design'),
  ]);
  const isPeerReviewer = plan.peerReviewStatus === 'Pending'
    && Boolean(plan.peerReviewBy)
    && String(plan.peerReviewBy).toLowerCase() === String(auth.username || '').toLowerCase();
  const ctx = {
    ...involvement,
    isStageWorkerOrQuality: involvement.isStageAssigned,
    isExecutionSeat,
    isDesignSeat,
    isPeerReviewer,
  };
  ctx.canView = logic.canViewPlan(auth, ctx);
  ctx.isPersonallyInvolved = logic.isPersonallyInvolved(ctx);
  return ctx;
}

async function stageContext(pool, auth, stageId) {
  const stage = await queries.getStageContext(pool, stageId);
  if (!stage) return null;
  const plan = {
    planId: stage.planId,
    executionOrderId: stage.executionOrderId,
    status: stage.planStatus,
    partyId: stage.partyId,
    peerReviewStatus: stage.peerReviewStatus || null,
    peerReviewBy: stage.peerReviewBy || null,
  };
  const ctx = await planContext(pool, auth, plan);
  return { stage, plan, ctx };
}

async function shapeOneStage(pool, auth, stageId) {
  const found = await stageContext(pool, auth, stageId);
  if (!found) return null;
  const shaped = await shapePlanStages(
    pool, auth, found.plan, [found.stage], found.ctx,
  );
  return shaped[0];
}

function shapePlanSummary(plan, stages) {
  return {
    planId: plan.planId,
    executionOrderId: plan.executionOrderId,
    orderCode: logic.orderCode(plan.executionOrderId),
    clientName: plan.clientName || 'عميل',
    invoiceNumber: plan.invoiceNumber || null,
    status: plan.status,
    createdBy: plan.createdBy,
    savedBy: plan.savedBy || null,
    savedAt: logic.isoDateTime(plan.savedAt),
    deliveryDate: logic.isoDate(plan.deliveryDate),
    stagesTotal: stages.length,
    stagesCompleted: stages.filter((s) => s.status === 'Done').length,
    currentStageName: logic.currentStageName(stages),
    invitationStatus: plan.invitationStatus || null,
  };
}

// ─── GET /plans ──────────────────────────────────────────────
async function listPlans(req, res) {
  try {
    const pool = await connectDB();
    const auth = req.auth;
    const scope = req.query.scope === 'mine' ? 'mine' : 'all';
    const search = String(req.query.search || '').trim().toLowerCase();
    const status = String(req.query.status || '').trim();
    const plans = await queries.listPlans(auth);
    const partyIds = [...new Set(plans.map((p) => Number(p.partyId)))];
    const [executionParties, designParties] = await Promise.all([
      queries.engineerSeatParties(pool, auth, partyIds, 'execution'),
      queries.engineerSeatParties(pool, auth, partyIds, 'design'),
    ]);
    const canViewAll = policy.manufacturing.canViewAllPlans(auth);
    const visible = plans.filter((plan) => {
      const involved = Boolean(plan.invitationStatus)
        || plan.isStageAssigned === 1
        || executionParties.has(Number(plan.partyId))
        || designParties.has(Number(plan.partyId));
      if (scope === 'mine') return involved;
      return canViewAll || involved;
    });
    const stages = await queries.stagesOfPlans(pool, visible.map((p) => p.planId));
    const stagesByPlan = new Map();
    for (const stage of stages) {
      const list = stagesByPlan.get(Number(stage.planId)) || [];
      list.push(stage);
      stagesByPlan.set(Number(stage.planId), list);
    }
    let result = visible.map(
      (plan) => shapePlanSummary(plan, stagesByPlan.get(Number(plan.planId)) || []),
    );
    if (status) {
      result = result.filter((plan) => {
        if (status === 'Finished') {
          return plan.stagesTotal > 0 && plan.stagesCompleted === plan.stagesTotal;
        }
        if (status === 'Running') return Boolean(plan.currentStageName)
          && plan.stagesCompleted < plan.stagesTotal;
        return plan.status === status;
      });
    }
    if (search) {
      result = result.filter((plan) => [
        plan.clientName, plan.orderCode, plan.invoiceNumber || '',
        String(plan.planId), String(plan.executionOrderId),
      ].some((value) => String(value).toLowerCase().includes(search)));
    }
    return ok(res, { plans: result });
  } catch (err) {
    console.error('manufacturing listPlans:', err);
    return fail(res, 500, 'تعذر تحميل خطط الإنتاج.');
  }
}

// ─── GET /plans/:planId ──────────────────────────────────────
async function getPlan(req, res) {
  try {
    const planId = positiveInt(req.params.planId);
    if (!planId) return fail(res, 400, 'معرف الخطة غير صحيح.');
    const pool = await connectDB();
    const auth = req.auth;
    const plan = await queries.getPlan(pool, planId);
    if (!plan) return fail(res, 404, 'خطة الإنتاج غير موجودة.');
    const ctx = await planContext(pool, auth, plan);
    if (!ctx.canView) return fail(res, 403, 'غير مصرح لك بعرض خطة الإنتاج هذه.');

    const stages = await queries.stagesOfPlans(pool, [planId]);
    const [shapedStages, meeting, sample, delivery] = await Promise.all([
      shapePlanStages(pool, auth, plan, stages, ctx),
      queries.getMeeting(pool, plan.executionOrderId),
      queries.sampleState(pool, plan.executionOrderId),
      queries.deliveryState(pool, plan.invoiceId, plan.deliveryDate),
    ]);
    const myAttendee = meeting?.attendees.find(
      (a) => Number(a.userId) === Number(auth.userId),
    );
    const stageWorkerUserIds = stages
      .map((s) => Number(s.workerUserId))
      .filter((id) => id > 0);
    return ok(res, {
      plan: {
        planId: plan.planId,
        executionOrderId: plan.executionOrderId,
        orderCode: logic.orderCode(plan.executionOrderId),
        clientName: plan.clientName || 'عميل',
        invoiceNumber: plan.invoiceNumber || null,
        status: plan.status,
        createdBy: plan.createdBy,
        savedBy: plan.savedBy || null,
        savedAt: logic.isoDateTime(plan.savedAt),
        deliveryDate: logic.isoDate(plan.deliveryDate),
      },
      stages: shapedStages,
      meeting: meeting ? {
        meetingId: meeting.meetingId,
        meetingAt: logic.isoDateTime(meeting.meetingAt),
        createdBy: meeting.createdBy,
        attendees: meeting.attendees.map((a) => ({
          attendeeId: a.attendeeId,
          userId: a.userId,
          employeeName: a.employeeName,
          department: a.department || null,
          jobTitle: a.jobTitle || null,
          status: a.status,
          decidedAt: logic.isoDateTime(a.decidedAt),
        })),
        myStatus: myAttendee ? myAttendee.status : null,
      } : null,
      sample,
      delivery,
      permissions: {
        canRespondMeeting: Boolean(myAttendee) && myAttendee.status !== 'Approved',
        canViewMaterials: logic.canSeeMaterials(auth, {
          myInviteStatus: ctx.invitationStatus,
          stageWorkerUserIds,
        }),
        canAddMaterial: policy.manufacturing.canEditPlan(auth)
          || ctx.isAttendee
          || stageWorkerUserIds.includes(Number(auth.userId)),
        canDecideDateRequests: policy.manufacturing.canApproveDate(auth),
      },
    });
  } catch (err) {
    console.error('manufacturing getPlan:', err);
    return fail(res, 500, 'تعذر تحميل خطة الإنتاج.');
  }
}

// ─── GET /stage-follow و GET /department-plan ────────────────
async function myAttendeeOrderIds(pool, userId) {
  const result = await pool.request()
    .input('userId', sql.Int, userId)
    .query(`
      SELECT m.ExecutionOrderId AS executionOrderId
      FROM ProductionPlanMeetings m
      INNER JOIN ProductionPlanAttendees a ON a.MeetingId = m.MeetingId
      WHERE a.UserId = @userId`);
  return new Set(result.recordset.map((r) => Number(r.executionOrderId)));
}

// مراحل المتابعة بعد تصفية الرؤية: أدوار المتابعة ترى الكل، ومن
// عداهم مراحلهم المعيّن عليها فقط (ProductionStageFollowPage.ReloadAsync).
async function scopedFollowStages(req) {
  const pool = await connectDB();
  const auth = req.auth;
  const rows = await queries.followStages();
  const canViewAll = policy.manufacturing.canViewAllStages(auth);
  const scoped = canViewAll
    ? rows
    : rows.filter((row) => Number(row.workerUserId) === Number(auth.userId)
      || Number(row.qualityUserId) === Number(auth.userId));
  const partyIds = [...new Set(scoped.map((r) => Number(r.partyId)))];
  const [executionParties, attendeeOrders] = await Promise.all([
    queries.engineerSeatParties(pool, auth, partyIds, 'execution'),
    myAttendeeOrderIds(pool, auth.userId),
  ]);
  return { pool, auth, rows: scoped, executionParties, attendeeOrders, canViewAll };
}

async function shapeFollowRows(scoped, rows) {
  const { pool, auth, executionParties, attendeeOrders } = scoped;
  const stageIds = rows.map((r) => r.stageId);
  const [subStages, counts, pendingDates] = await Promise.all([
    queries.subStagesOfStages(pool, stageIds),
    queries.countsOfStages(pool, stageIds),
    queries.pendingDateRequestStageIds(pool, stageIds),
  ]);
  const subsByStage = new Map();
  for (const sub of subStages) {
    const list = subsByStage.get(Number(sub.stageId)) || [];
    list.push(sub);
    subsByStage.set(Number(sub.stageId), list);
  }
  return rows.map((row) => ({
    ...shapeStage(row, {
      subStages: subsByStage.get(Number(row.stageId)) || [],
      imagesCount: counts.get(Number(row.stageId))?.images ?? 0,
      materialsCount: counts.get(Number(row.stageId))?.materials ?? 0,
      actions: logic.stageActions(row, {
        auth,
        planStatus: row.planStatus,
        isExecutionSeat: executionParties.has(Number(row.partyId)),
        canViewPlan: policy.manufacturing.canViewAllPlans(auth)
          || Number(row.workerUserId) === Number(auth.userId)
          || Number(row.qualityUserId) === Number(auth.userId)
          || attendeeOrders.has(Number(row.executionOrderId))
          || executionParties.has(Number(row.partyId)),
        hasPendingDateRequest: pendingDates.has(Number(row.stageId)),
        canEditMaterialsStage: logic.canEditStageMaterials(auth, row),
      }),
    }),
    clientName: row.clientName || 'عميل',
    orderCode: logic.orderCode(row.executionOrderId),
    deliveryDate: logic.isoDate(row.deliveryDate),
  }));
}

function periodOverlap(row, from, to) {
  if (!from && !to) return true;
  if (!row.plannedStart || !row.plannedEnd) return true;
  const start = logic.dateOnly(row.plannedStart);
  const end = logic.dateOnly(row.plannedEnd);
  if (to && start > logic.dateOnly(to)) return false;
  if (from && end < logic.dateOnly(from)) return false;
  return true;
}

async function stageFollow(req, res) {
  try {
    const scoped = await scopedFollowStages(req);
    const { auth } = scoped;
    let rows = scoped.rows;
    const stageName = String(req.query.stageName || '').trim();
    const status = String(req.query.status || '').trim();
    const search = String(req.query.search || '').trim().toLowerCase();
    if (stageName) rows = rows.filter((r) => r.stageName === stageName);
    if (req.query.mine === '1' || req.query.mine === 'true') {
      rows = rows.filter((r) => Number(r.workerUserId) === Number(auth.userId)
        || Number(r.qualityUserId) === Number(auth.userId));
    }
    if (status && status !== 'all' && status !== 'everything') {
      rows = rows.filter((r) => {
        switch (status) {
          case 'late': return logic.isLate(r);
          case 'running': return r.status === 'Started' && !logic.isLate(r);
          case 'quality': return r.status === 'Done' && r.qualityStatus !== 'Approved';
          case 'managers': return r.status === 'Done'
            && (!r.productionApprovedAt || !r.factoryApprovedAt || !r.executionApprovedAt);
          case 'waiting': return logic.awaitingApproval(r);
          case 'needsFollow': return logic.isLate(r) || logic.awaitingApproval(r);
          default: return r.status === status;
        }
      });
    }
    rows = rows.filter((r) => periodOverlap(r, req.query.from, req.query.to));
    if (search) {
      rows = rows.filter((r) => [
        r.clientName || '', logic.orderCode(r.executionOrderId),
        String(r.executionOrderId), r.stageName, r.workerName || '',
      ].some((value) => String(value).toLowerCase().includes(search)));
    }
    return ok(res, { stages: await shapeFollowRows(scoped, rows) });
  } catch (err) {
    console.error('manufacturing stageFollow:', err);
    return fail(res, 500, 'تعذر تحميل متابعة المراحل.');
  }
}

async function departmentPlan(req, res) {
  try {
    const scoped = await scopedFollowStages(req);
    const stageName = String(req.query.stageName || '').trim();
    let rows = scoped.rows.filter(
      (r) => periodOverlap(r, req.query.from, req.query.to),
    );
    if (stageName) rows = rows.filter((r) => r.stageName === stageName);
    const subStages = await queries.subStagesOfStages(
      scoped.pool, rows.map((r) => r.stageId),
    );
    const subsByStage = new Map();
    for (const sub of subStages) {
      const list = subsByStage.get(Number(sub.stageId)) || [];
      list.push(sub);
      subsByStage.set(Number(sub.stageId), list);
    }
    const byDepartment = new Map();
    for (const row of rows) {
      const list = byDepartment.get(row.stageName) || [];
      list.push(row);
      byDepartment.set(row.stageName, list);
    }
    const departments = [...byDepartment.entries()]
      .sort((a, b) => Math.min(...a[1].map((r) => r.sortOrder))
        - Math.min(...b[1].map((r) => r.sortOrder)))
      .map(([name, deptRows]) => {
        const sorted = [...deptRows].sort((a, b) => {
          const aStart = a.plannedStart ? new Date(a.plannedStart).getTime() : Infinity;
          const bStart = b.plannedStart ? new Date(b.plannedStart).getTime() : Infinity;
          return (aStart - bStart) || (a.executionOrderId - b.executionOrderId);
        });
        const responsibles = [...new Set(
          sorted.map((r) => r.workerName).filter(Boolean),
        )];
        return {
          stageName: name,
          responsibleName: responsibles.length === 1 ? responsibles[0] : null,
          rows: sorted.map((row) => ({
            stageId: row.stageId,
            planId: row.planId,
            clientName: row.clientName || 'عميل',
            orderCode: logic.orderCode(row.executionOrderId),
            plannedStart: logic.isoDate(row.plannedStart),
            plannedEnd: logic.isoDate(row.plannedEnd),
            durationDays: row.durationDays,
            status: row.status,
            workerName: row.workerName || null,
            subStages: shapeSubStages(subsByStage.get(Number(row.stageId)) || []),
          })),
        };
      });
    return ok(res, { departments });
  } catch (err) {
    console.error('manufacturing departmentPlan:', err);
    return fail(res, 500, 'تعذر تحميل خطة القسم.');
  }
}

// ─── إنهاء مرحلة واعتمادها ───────────────────────────────────
async function completeStage(req, res) {
  try {
    const stageId = positiveInt(req.params.stageId);
    if (!stageId) return fail(res, 400, 'معرف المرحلة غير صحيح.');
    const pool = await connectDB();
    const auth = req.auth;
    const found = await stageContext(pool, auth, stageId);
    if (!found) return fail(res, 404, 'المرحلة غير موجودة.');
    const { stage, plan } = found;
    const decision = logic.completeDecision(stage, { auth, planStatus: plan.status });
    if (!decision.ok) return fail(res, decision.status, decision.message);

    const result = await pool.request()
      .input('stageId', sql.Int, stageId)
      .query(`
        UPDATE ProductionStages
        SET Status = 'Done',
            ActualStart = COALESCE(ActualStart, GETDATE()),
            ActualEnd = GETDATE()
        WHERE StageId = @stageId AND Status <> 'Done'`);
    if ((result.rowsAffected?.[0] || 0) === 0) {
      return fail(res, 409, 'المرحلة منتهية بالفعل.');
    }
    const [qualityUsername, executionUsernames] = await Promise.all([
      queries.usernameOfUser(pool, stage.qualityUserId),
      queries.engineerRecipients(pool, stage.partyId, 'execution'),
    ]);
    await sendNotices(logic.notifyFinishStage({
      executionOrderId: stage.executionOrderId,
      stageName: stage.stageName,
      qualityUsername,
      executionUsernames: executionUsernames.filter(
        (name) => name.toLowerCase() !== String(auth.username || '').toLowerCase(),
      ),
    }), auth.username, stageId);
    return ok(res, {
      stage: await shapeOneStage(pool, auth, stageId),
    }, `انتهت مرحلة ${stage.stageName}. بانتظار الاعتمادات الأربعة.`);
  } catch (err) {
    console.error('manufacturing completeStage:', err);
    return fail(res, 500, 'تعذر إنهاء المرحلة.');
  }
}

const APPROVE_COLUMNS = {
  factory: ['FactoryApprovedBy', 'FactoryApprovedAt'],
  production: ['ProductionApprovedBy', 'ProductionApprovedAt'],
  execution: ['ExecutionApprovedBy', 'ExecutionApprovedAt'],
};

async function approveStage(req, res) {
  try {
    const stageId = positiveInt(req.params.stageId);
    if (!stageId) return fail(res, 400, 'معرف المرحلة غير صحيح.');
    const kind = String(req.body?.kind || '').trim();
    if (!['factory', 'production', 'execution', 'quality'].includes(kind)) {
      return fail(res, 400, 'نوع الاعتماد غير معروف.');
    }
    const pool = await connectDB();
    const auth = req.auth;
    const found = await stageContext(pool, auth, stageId);
    if (!found) return fail(res, 404, 'المرحلة غير موجودة.');
    const { stage, ctx } = found;
    const decision = logic.approvalDecision(kind, stage, {
      auth,
      isExecutionSeat: ctx.isExecutionSeat,
    });
    if (!decision.ok) return fail(res, decision.status, decision.message);

    let result;
    if (kind === 'quality') {
      const request = pool.request()
        .input('stageId', sql.Int, stageId)
        .input('by', sql.NVarChar(100), auth.username);
      result = await request.query(decision.substitute ? `
        UPDATE ProductionStages
        SET QualityStatus = 'Approved', QualityBy = @by, QualityAt = GETDATE(),
            QualitySubstituteBy = @by, QualitySubstituteAt = GETDATE()
        WHERE StageId = @stageId AND Status = 'Done' AND QualityStatus <> 'Approved'`
        : `
        UPDATE ProductionStages
        SET QualityStatus = 'Approved', QualityBy = @by, QualityAt = GETDATE()
        WHERE StageId = @stageId AND Status = 'Done' AND QualityStatus <> 'Approved'`);
    } else {
      const [byColumn, atColumn] = APPROVE_COLUMNS[kind];
      result = await pool.request()
        .input('stageId', sql.Int, stageId)
        .input('by', sql.NVarChar(100), auth.username)
        .query(`
          UPDATE ProductionStages
          SET ${byColumn} = @by, ${atColumn} = GETDATE()
          WHERE StageId = @stageId AND Status = 'Done' AND ${atColumn} IS NULL`);
    }
    if ((result.rowsAffected?.[0] || 0) === 0) {
      return fail(res, 409, 'سُجّل هذا الاعتماد من قبل.');
    }

    await notifyIfComplete(pool, stageId, auth.username);
    if (kind === 'quality' && !decision.substitute) {
      await sendNotices(logic.notifyQualityApproved({
        executionOrderId: stage.executionOrderId,
        stageName: stage.stageName,
      }), auth.username, stageId);
    }
    const messages = {
      factory: 'تم اعتماد مدير المصنع.',
      production: 'تم اعتماد مدير الإنتاج.',
      execution: 'تم اعتماد مهندس التنفيذ.',
      quality: decision.substitute
        ? 'تم الاعتماد بدل الجودة. اعتماد مدير المصنع لسه ضغطة مستقلة.'
        : `تم اعتماد جودة ${stage.stageName}.`,
    };
    return ok(res, { stage: await shapeOneStage(pool, auth, stageId) }, messages[kind]);
  } catch (err) {
    console.error('manufacturing approveStage:', err);
    return fail(res, 500, 'تعذر تسجيل الاعتماد.');
  }
}

// ─── طلبات تغيير التاريخ ─────────────────────────────────────
async function requestDateChange(req, res) {
  try {
    const stageId = positiveInt(req.params.stageId);
    if (!stageId) return fail(res, 400, 'معرف المرحلة غير صحيح.');
    const newStart = logic.dateOnly(req.body?.newStart);
    const newEnd = logic.dateOnly(req.body?.newEnd);
    const reason = String(req.body?.reason || '').trim();
    if (!newStart || !newEnd || !reason) {
      return fail(res, 400, 'أدخل البداية الجديدة والنهاية الجديدة وسبب التغيير.');
    }
    const pool = await connectDB();
    const auth = req.auth;
    const found = await stageContext(pool, auth, stageId);
    if (!found) return fail(res, 404, 'المرحلة غير موجودة.');
    const { stage, plan, ctx } = found;
    if (!ctx.canView) return fail(res, 403, 'غير مصرح لك بطلب تغيير تاريخ هذه المرحلة.');
    if (plan.status !== 'Saved') {
      return fail(res, 409, 'الخطة غير محفوظة بعد. تغيير التاريخ بعد الحفظ يحتاج طلبًا وموافقة.');
    }
    const fit = logic.datesFit(stage, newStart, newEnd, stage.deliveryDate);
    if (!fit.ok) return fail(res, 400, fit.message);
    const pending = await queries.pendingDateRequestStageIds(pool, [stageId]);
    if (pending.has(stageId)) {
      return fail(res, 409, 'يوجد طلب تغيير معلّق على هذه المرحلة.');
    }
    const oldStart = stage.plannedStart || stage.orderCreatedAt || stage.deliveryDate;
    const oldEnd = stage.plannedEnd || stage.deliveryDate;
    const result = await pool.request()
      .input('stageId', sql.Int, stageId)
      .input('oldStart', sql.Date, logic.dateOnly(oldStart))
      .input('oldEnd', sql.Date, logic.dateOnly(oldEnd))
      .input('newStart', sql.Date, newStart)
      .input('newEnd', sql.Date, newEnd)
      .input('reason', sql.NVarChar(500), reason.slice(0, 500))
      .input('requestedBy', sql.NVarChar(100), auth.username)
      .query(`
        INSERT INTO ProductionStageDateRequests
          (StageId, OldStart, OldEnd, NewStart, NewEnd, Reason,
           RequestedBy, RequestedAt, Status)
        OUTPUT INSERTED.RequestId AS requestId
        VALUES (@stageId, @oldStart, @oldEnd, @newStart, @newEnd, @reason,
                @requestedBy, GETDATE(), 'Pending')`);
    const requestId = result.recordset[0]?.requestId;
    await notifyOverrun(pool, auth, stage.executionOrderId, {
      ...stage,
      durationDays: logic.inclusiveDays(newStart, newEnd),
    });
    await sendNotices(logic.notifyDateChangeRequest({
      executionOrderId: stage.executionOrderId,
      stageName: stage.stageName,
      oldStart: stage.plannedStart,
      oldEnd: stage.plannedEnd,
      newStart,
      newEnd,
      reason: reason.slice(0, 500),
    }), auth.username, stageId);
    return ok(res, { requestId }, 'أُرسل الطلب. التاريخ الحالي لم يتغير.', 201);
  } catch (err) {
    console.error('manufacturing requestDateChange:', err);
    return fail(res, 500, 'تعذر إرسال طلب تغيير التاريخ.');
  }
}

async function listDateChangeRequests(req, res) {
  try {
    if (!policy.manufacturing.canApproveDate(req.auth)) {
      return fail(res, 403, 'طلبات تغيير التاريخ لمدير الإنتاج أو الأدمن فقط.');
    }
    const status = req.query.status == null ? 'Pending' : String(req.query.status);
    const rows = await queries.listDateChangeRequests(status);
    return ok(res, {
      requests: rows.map((row) => ({
        requestId: row.requestId,
        stageId: row.stageId,
        stageName: row.stageName,
        clientName: row.clientName || 'عميل',
        orderCode: logic.orderCode(row.executionOrderId),
        oldStart: logic.isoDate(row.oldStart),
        oldEnd: logic.isoDate(row.oldEnd),
        newStart: logic.isoDate(row.newStart),
        newEnd: logic.isoDate(row.newEnd),
        reason: row.reason,
        requestedBy: row.requestedBy,
        requestedAt: logic.isoDateTime(row.requestedAt),
        status: row.status,
      })),
    });
  } catch (err) {
    console.error('manufacturing listDateChangeRequests:', err);
    return fail(res, 500, 'تعذر تحميل طلبات تغيير التاريخ.');
  }
}

async function decideDateChange(req, res) {
  try {
    const requestId = positiveInt(req.params.requestId);
    if (!requestId) return fail(res, 400, 'معرف الطلب غير صحيح.');
    if (typeof req.body?.approve !== 'boolean') {
      return fail(res, 400, 'حدد الموافقة أو الرفض.');
    }
    const approve = req.body.approve;
    const auth = req.auth;
    if (!policy.manufacturing.canApproveDate(auth)) {
      return fail(res, 403, 'قرار طلب تغيير التاريخ لمدير الإنتاج أو الأدمن فقط.');
    }
    const pool = await connectDB();
    const request = await queries.getDateChangeRequest(pool, requestId);
    if (!request) return fail(res, 404, 'طلب تغيير التاريخ غير موجود.');
    if (request.status !== 'Pending') {
      return fail(res, 409, 'بُتّ في طلب تغيير التاريخ من قبل.');
    }
    const stage = await queries.getStageContext(pool, request.stageId);
    if (!stage) return fail(res, 404, 'المرحلة غير موجودة.');
    if (approve) {
      const fit = logic.datesFit(stage, request.newStart, request.newEnd, stage.deliveryDate);
      if (!fit.ok) return fail(res, 400, fit.message);
    }

    const oldStart = stage.plannedStart;
    const oldEnd = stage.plannedEnd;
    const changedStages = [];
    const transaction = new sql.Transaction(pool);
    await transaction.begin();
    try {
      const decided = await transaction.request()
        .input('requestId', sql.Int, requestId)
        .input('status', sql.NVarChar(20), approve ? 'Approved' : 'Rejected')
        .input('by', sql.NVarChar(100), auth.username)
        .query(`
          UPDATE ProductionStageDateRequests
          SET Status = @status, DecidedBy = @by, DecidedAt = GETDATE()
          WHERE RequestId = @requestId AND Status = 'Pending'`);
      if ((decided.rowsAffected?.[0] || 0) === 0) {
        await transaction.rollback();
        return fail(res, 409, 'بُتّ في طلب تغيير التاريخ من قبل.');
      }
      if (approve) {
        const newStart = logic.dateOnly(request.newStart);
        const newEnd = logic.dateOnly(request.newEnd);
        const duration = logic.inclusiveDays(newStart, newEnd);
        await transaction.request()
          .input('stageId', sql.Int, stage.stageId)
          .input('start', sql.Date, newStart)
          .input('end', sql.Date, newEnd)
          .input('duration', sql.Int, duration)
          .query(`
            UPDATE ProductionStages
            SET PlannedStart = @start, PlannedEnd = @end, DurationDays = @duration
            WHERE StageId = @stageId`);
        changedStages.push({ ...stage, plannedStart: newStart, plannedEnd: newEnd, durationDays: duration });

        // المراحل المرتبطة بطريقة بدء تتحرك محترمة طريقتها.
        const planStages = await queries.stagesOfPlans(pool, [stage.planId]);
        const updatedStages = planStages.map((s) => (
          Number(s.stageId) === Number(stage.stageId)
            ? { ...s, plannedStart: newStart, plannedEnd: newEnd, durationDays: duration }
            : s
        ));
        const modes = await queries.startModes(pool, stage.planId);
        const cascaded = logic.cascadeDependents(updatedStages, modes)
          .filter((s) => Number(s.stageId) !== Number(stage.stageId));
        for (const moved of cascaded) {
          await transaction.request()
            .input('stageId', sql.Int, moved.stageId)
            .input('start', sql.Date, logic.dateOnly(moved.plannedStart))
            .input('end', sql.Date, logic.dateOnly(moved.plannedEnd))
            .input('duration', sql.Int, moved.durationDays)
            .input('by', sql.NVarChar(100), actorName(auth))
            .query(`
              UPDATE ProductionStages
              SET PlannedStart = @start, PlannedEnd = @end,
                  DurationDays = @duration, DatesSetBy = @by, DatesSetAt = GETDATE()
              WHERE StageId = @stageId`);
          changedStages.push(moved);
        }

        if (logic.isCarpentryStage(stage)) {
          // صفوف توزيع النجارة داخل نافذتها الجديدة، وتابعوها عبر
          // الاعتماديات ينزاحون بفرق النهاية (عدا من حرّكهم الربط).
          if (await queries.tableReady(pool, 'ProductionCarpentryLines')) {
            const lines = await transaction.request()
              .input('stageId', sql.Int, stage.stageId)
              .query(`
                SELECT LineId AS lineId, DurationDays AS durationDays
                FROM ProductionCarpentryLines WHERE StageId = @stageId`);
            for (const line of lines.recordset) {
              const lineDays = Math.min(
                Math.max(1, Number(line.durationDays) || 1), duration,
              );
              await transaction.request()
                .input('lineId', sql.Int, line.lineId)
                .input('start', sql.Date, newStart)
                .input('end', sql.Date, logic.addDays(newStart, lineDays - 1))
                .query(`
                  UPDATE ProductionCarpentryLines
                  SET PlannedStart = @start, PlannedEnd = @end
                  WHERE LineId = @lineId`);
            }
          }
          const dependencies = await queries.stageDependencies(
            pool, planStages.map((s) => s.stageId),
          );
          const cascadedIds = new Set(cascaded.map((s) => Number(s.stageId)));
          const shifted = logic.shiftFollowers(
            updatedStages, dependencies, stage.stageId, oldEnd, newEnd,
          ).filter((s) => !cascadedIds.has(Number(s.stageId)));
          for (const moved of shifted) {
            await transaction.request()
              .input('stageId', sql.Int, moved.stageId)
              .input('start', sql.Date, logic.dateOnly(moved.plannedStart))
              .input('end', sql.Date, logic.dateOnly(moved.plannedEnd))
              .input('duration', sql.Int, moved.durationDays)
              .query(`
                UPDATE ProductionStages
                SET PlannedStart = @start, PlannedEnd = @end, DurationDays = @duration
                WHERE StageId = @stageId`);
            changedStages.push(moved);
          }
        }
      }
      await transaction.commit();
    } catch (err) {
      try { await transaction.rollback(); } catch (_) { /* منتهية أصلًا */ }
      throw err;
    }

    if (approve) {
      for (const changed of changedStages) {
        await notifyOverrun(pool, auth, stage.executionOrderId, changed);
      }
    }
    await sendNotices(logic.notifyDateChangeDecision({
      executionOrderId: stage.executionOrderId,
      stageName: stage.stageName,
      approve,
      requestedBy: request.requestedBy,
    }), auth.username, stage.stageId);
    const decision = approve
      ? 'تمت الموافقة وتحدّث تاريخ المرحلة.'
      : 'رُفض الطلب. التاريخ القديم ما زال ساريًا.';
    return ok(res, { requestId, status: approve ? 'Approved' : 'Rejected' }, decision);
  } catch (err) {
    console.error('manufacturing decideDateChange:', err);
    return fail(res, 500, 'تعذر البت في طلب تغيير التاريخ.');
  }
}

// ─── اجتماع الخطة ────────────────────────────────────────────
async function respondMeeting(req, res) {
  try {
    const meetingId = positiveInt(req.params.meetingId);
    if (!meetingId) return fail(res, 400, 'معرف الاجتماع غير صحيح.');
    if (typeof req.body?.approve !== 'boolean') {
      return fail(res, 400, 'حدد الموافقة أو الرفض.');
    }
    const approve = req.body.approve;
    const note = req.body?.note == null ? null : String(req.body.note).trim().slice(0, 500);
    const pool = await connectDB();
    const auth = req.auth;
    const meetingResult = await pool.request()
      .input('meetingId', sql.Int, meetingId)
      .query(`
        SELECT m.MeetingId AS meetingId, m.ExecutionOrderId AS executionOrderId,
               m.CreatedBy AS createdBy, o.DueDate AS deliveryDate,
               party.PartyName AS clientName
        FROM ProductionPlanMeetings m
        INNER JOIN ExecutionOrders o
          ON o.ExecutionOrderId = m.ExecutionOrderId AND o.Status = 'Approved'
        INNER JOIN Transactions t
          ON t.TransactionID = o.TransactionId
          AND t.TransactionType = 'Sale'
          AND (t.InvoiceStatus IS NULL OR t.InvoiceStatus <> 'Cancelled')
        INNER JOIN Parties party ON party.PartyID = t.PartyID
        WHERE m.MeetingId = @meetingId`);
    const meeting = meetingResult.recordset[0];
    if (!meeting) return fail(res, 404, 'اجتماع الخطة غير موجود.');
    const attendeesResult = await pool.request()
      .input('meetingId', sql.Int, meetingId)
      .query(`
        SELECT AttendeeId AS attendeeId, UserId AS userId,
               EmployeeName AS employeeName, Status AS status
        FROM ProductionPlanAttendees WHERE MeetingId = @meetingId`);
    const attendees = attendeesResult.recordset;
    const mine = attendees.find((a) => Number(a.userId) === Number(auth.userId));
    if (!mine) return fail(res, 403, 'الرد على الدعوة للمدعو نفسه فقط.');
    if (mine.status === 'Approved') {
      return fail(res, 409, 'سجّلت موافقتك على الدعوة من قبل.');
    }
    if (!approve && mine.status === 'Rejected') {
      return fail(res, 409, 'سجّلت رفضك للدعوة من قبل.');
    }
    const wasApproved = attendees.length > 0
      && attendees.every((a) => a.status === 'Approved');
    await pool.request()
      .input('attendeeId', sql.Int, mine.attendeeId)
      .input('userId', sql.Int, auth.userId)
      .input('status', sql.NVarChar(20), approve ? 'Approved' : 'Rejected')
      .input('note', sql.NVarChar(500), note || null)
      .query(`
        UPDATE ProductionPlanAttendees
        SET Status = @status, DecidedAt = GETDATE(),
            Note = COALESCE(@note, Note)
        WHERE AttendeeId = @attendeeId AND UserId = @userId`);

    if (meeting.createdBy
      && meeting.createdBy.toLowerCase() !== String(auth.username || '').toLowerCase()) {
      await sendNotices(logic.notifyMeetingDecision({
        employeeName: mine.employeeName,
        clientName: meeting.clientName || 'عميل',
        approve,
        creatorUsername: meeting.createdBy,
      }), auth.username, meeting.executionOrderId);
    }
    const nowApproved = attendees.length > 0 && attendees.every(
      (a) => (Number(a.attendeeId) === Number(mine.attendeeId)
        ? approve
        : a.status === 'Approved'),
    );
    if (!wasApproved && nowApproved) {
      const stagesResult = await pool.request()
        .input('orderId', sql.Int, meeting.executionOrderId)
        .query(`
          SELECT s.StageName AS stageName, s.WorkerUserId AS workerUserId
          FROM ProductionStages s
          INNER JOIN ProductionPlans p ON p.PlanId = s.PlanId
          WHERE p.ExecutionOrderId = @orderId AND s.WorkerUserId IS NOT NULL`);
      const stages = [];
      for (const row of stagesResult.recordset) {
        stages.push({
          stageName: row.stageName,
          workerUsername: await queries.usernameOfUser(pool, row.workerUserId),
        });
      }
      await sendNotices(logic.notifyMeetingApprovedWorkers({
        executionOrderId: meeting.executionOrderId,
        dueDate: meeting.deliveryDate,
        stages,
      }), auth.username, meeting.executionOrderId);
    }
    return ok(res, { meetingId, status: approve ? 'Approved' : 'Rejected' },
      approve ? 'تم تسجيل موافقتك.' : 'تم تسجيل الرفض. المدد لن تُطلب قبل الموافقة.');
  } catch (err) {
    console.error('manufacturing respondMeeting:', err);
    return fail(res, 500, 'تعذر تسجيل الرد على الدعوة.');
  }
}

// ─── الخامات المتوقعة ────────────────────────────────────────
function shapeMaterial(row) {
  return {
    requestId: row.requestId,
    materialName: row.materialName,
    quantity: Number(row.quantity),
    unit: row.unit || null,
    ownerUserId: row.ownerUserId ?? null,
    ownerName: row.ownerName || null,
    note: row.note || null,
    sourceKey: row.sourceKey || null,
    createdBy: row.createdBy,
  };
}

function parseMaterialBody(body, existing = {}) {
  const materialName = body?.materialName == null
    ? existing.materialName
    : String(body.materialName).trim();
  const quantity = body?.quantity == null
    ? Number(existing.quantity)
    : Number(body.quantity);
  const unit = body?.unit == null
    ? (existing.unit || '')
    : String(body.unit).trim();
  const note = body?.note == null
    ? (existing.note || null)
    : (String(body.note).trim() || null);
  return { materialName, quantity, unit, note };
}

async function listMaterials(req, res) {
  try {
    const stageId = positiveInt(req.params.stageId);
    if (!stageId) return fail(res, 400, 'معرف المرحلة غير صحيح.');
    const pool = await connectDB();
    const auth = req.auth;
    const found = await stageContext(pool, auth, stageId);
    if (!found) return fail(res, 404, 'المرحلة غير موجودة.');
    const { stage, ctx } = found;
    const planStages = await queries.stagesOfPlans(pool, [stage.planId]);
    const canSee = logic.canSeeMaterials(auth, {
      myInviteStatus: ctx.invitationStatus,
      stageWorkerUserIds: planStages
        .map((s) => Number(s.workerUserId))
        .filter((id) => id > 0),
    });
    if (!canSee) return fail(res, 403, 'غير مصرح لك بعرض الخامات المتوقعة لهذه الخطة.');
    const materials = await queries.stageMaterials(pool, stageId);
    return ok(res, {
      canEdit: logic.canEditStageMaterials(auth, stage),
      materials: materials.map(shapeMaterial),
    });
  } catch (err) {
    console.error('manufacturing listMaterials:', err);
    return fail(res, 500, 'تعذر تحميل الخامات المتوقعة.');
  }
}

async function createMaterial(req, res) {
  try {
    const stageId = positiveInt(req.params.stageId);
    if (!stageId) return fail(res, 400, 'معرف المرحلة غير صحيح.');
    const { materialName, quantity, unit, note } = parseMaterialBody(req.body);
    if (!materialName || !(quantity > 0) || !unit) {
      return fail(res, 400, 'أدخل اسم الخامة وكمية أكبر من صفر والوحدة.');
    }
    const pool = await connectDB();
    const auth = req.auth;
    const found = await stageContext(pool, auth, stageId);
    if (!found) return fail(res, 404, 'المرحلة غير موجودة.');
    const { stage } = found;
    if (!logic.canEditStageMaterials(auth, stage)) {
      return fail(res, 403, 'إضافة الخامة المتوقعة لمسؤول المرحلة أو مخطط الخطة أو الأدمن فقط.');
    }
    const meeting = await queries.getMeeting(pool, stage.executionOrderId);
    if (!meeting) {
      return fail(res, 409, 'لا يوجد اجتماع خطة بعد. تُسجَّل الخامات المتوقعة بعد إرسال دعوة الاجتماع.');
    }
    const ownerUserId = Number(stage.workerUserId) > 0
      ? Number(stage.workerUserId)
      : auth.userId;
    const ownerName = Number(stage.workerUserId) > 0 && stage.workerName
      ? stage.workerName
      : actorName(auth);
    const result = await pool.request()
      .input('meetingId', sql.Int, meeting.meetingId)
      .input('materialName', sql.NVarChar(200), materialName.slice(0, 200))
      .input('quantity', sql.Decimal(18, 3), quantity)
      .input('unit', sql.NVarChar(50), unit.slice(0, 50))
      .input('ownerUserId', sql.Int, ownerUserId)
      .input('ownerName', sql.NVarChar(200), ownerName.slice(0, 200))
      .input('note', sql.NVarChar(500), note ? note.slice(0, 500) : null)
      .input('stageId', sql.Int, stageId)
      .input('createdBy', sql.NVarChar(100), auth.username)
      .query(`
        INSERT INTO ProductionPlanMaterialRequests
          (MeetingId, MaterialName, Quantity, Unit, OwnerUserId, OwnerName,
           Note, StageId, CreatedBy, CreatedAt)
        OUTPUT INSERTED.RequestId AS requestId
        VALUES (@meetingId, @materialName, @quantity, @unit, @ownerUserId,
                @ownerName, @note, @stageId, @createdBy, GETDATE())`);
    const requestId = result.recordset[0]?.requestId;
    if (ownerUserId !== Number(auth.userId)) {
      await sendNotices(logic.notifyMaterialRegistered({
        executionOrderId: stage.executionOrderId,
        materialName: materialName.slice(0, 200),
        clientName: stage.clientName || 'عميل',
        ownerUsername: await queries.usernameOfUser(pool, ownerUserId),
      }), auth.username, stage.executionOrderId);
    }
    const created = await queries.getMaterial(pool, requestId);
    return ok(res, { material: shapeMaterial(created) },
      'تم تسجيل طلب الخامة. لم يُخصم مخزون.', 201);
  } catch (err) {
    console.error('manufacturing createMaterial:', err);
    return fail(res, 500, 'تعذر تسجيل الخامة.');
  }
}

async function materialContext(pool, auth, requestId) {
  const material = await queries.getMaterial(pool, requestId);
  if (!material) return null;
  const stage = material.stageId
    ? await queries.getStageContext(pool, material.stageId)
    : null;
  return { material, stage };
}

async function updateMaterial(req, res) {
  try {
    const requestId = positiveInt(req.params.requestId);
    if (!requestId) return fail(res, 400, 'معرف الخامة غير صحيح.');
    const pool = await connectDB();
    const auth = req.auth;
    const found = await materialContext(pool, auth, requestId);
    if (!found) return fail(res, 404, 'طلب الخامة غير موجود.');
    const { material, stage } = found;
    if (!logic.canEditMaterial(auth, material, stage)) {
      return fail(res, 403, 'تعديل الخامة المتوقعة لصاحبها أو مسؤول مرحلتها أو مخطط الخطة أو الأدمن فقط.');
    }
    const { materialName, quantity, unit, note } = parseMaterialBody(req.body, material);
    if (!materialName) return fail(res, 400, 'أدخل اسم الخامة.');
    if (!(quantity >= 0)) return fail(res, 400, 'أدخل كمية صحيحة لا تقل عن صفر.');
    await pool.request()
      .input('requestId', sql.Int, requestId)
      .input('materialName', sql.NVarChar(200), materialName.slice(0, 200))
      .input('quantity', sql.Decimal(18, 3), quantity)
      .input('unit', sql.NVarChar(50), unit ? unit.slice(0, 50) : null)
      .input('note', sql.NVarChar(500), note ? note.slice(0, 500) : null)
      .query(`
        UPDATE ProductionPlanMaterialRequests
        SET MaterialName = @materialName, Quantity = @quantity,
            Unit = @unit, Note = @note
        WHERE RequestId = @requestId`);
    if (stage && Number(material.ownerUserId) > 0
      && Number(material.ownerUserId) !== Number(auth.userId)) {
      await sendNotices(logic.notifyMaterialChanged({
        executionOrderId: stage.executionOrderId,
        materialName: materialName.slice(0, 200),
        stageName: stage.stageName,
        clientName: stage.clientName || 'عميل',
        ownerUsername: await queries.usernameOfUser(pool, material.ownerUserId),
        actorName: actorName(auth),
        deleted: false,
      }), auth.username, stage.executionOrderId);
    }
    const updated = await queries.getMaterial(pool, requestId);
    return ok(res, { material: shapeMaterial(updated) }, 'تم تحديث الخامة المتوقعة.');
  } catch (err) {
    console.error('manufacturing updateMaterial:', err);
    return fail(res, 500, 'تعذر تحديث الخامة المتوقعة.');
  }
}

async function deleteMaterial(req, res) {
  try {
    const requestId = positiveInt(req.params.requestId);
    if (!requestId) return fail(res, 400, 'معرف الخامة غير صحيح.');
    const pool = await connectDB();
    const auth = req.auth;
    const found = await materialContext(pool, auth, requestId);
    if (!found) return fail(res, 404, 'طلب الخامة غير موجود.');
    const { material, stage } = found;
    if (!logic.canEditMaterial(auth, material, stage)) {
      return fail(res, 403, 'حذف الخامة المتوقعة لصاحبها أو مسؤول مرحلتها أو مخطط الخطة أو الأدمن فقط.');
    }
    await pool.request()
      .input('requestId', sql.Int, requestId)
      .query(`DELETE FROM ProductionPlanMaterialRequests WHERE RequestId = @requestId`);
    if (stage && Number(material.ownerUserId) > 0
      && Number(material.ownerUserId) !== Number(auth.userId)) {
      await sendNotices(logic.notifyMaterialChanged({
        executionOrderId: stage.executionOrderId,
        materialName: material.materialName,
        stageName: stage.stageName,
        clientName: stage.clientName || 'عميل',
        ownerUsername: await queries.usernameOfUser(pool, material.ownerUserId),
        actorName: actorName(auth),
        deleted: true,
      }), auth.username, stage.executionOrderId);
    }
    return ok(res, { requestId }, 'تم حذف الخامة المتوقعة.');
  } catch (err) {
    console.error('manufacturing deleteMaterial:', err);
    return fail(res, 500, 'تعذر حذف الخامة المتوقعة.');
  }
}

// ─── صور المرحلة ─────────────────────────────────────────────
// التخزين كبلازور: ملف خارج مجلد الويب + صف في ProductionStageImages،
// وبنفس التخطيط {stageId}/{guid.ext}. الجذر من STAGE_IMAGES_DIR
// (مجلد مشترك/مزامَن مع App_Data/stage-images في بلازور)، وافتراضيًا
// App_Data/stage-images تحت مجلد تشغيل الواجهة.
function stageImagesRoot() {
  return process.env.STAGE_IMAGES_DIR
    || path.join(process.cwd(), 'App_Data', 'stage-images');
}

function imageFilePath(stageId, fileName) {
  return path.join(
    stageImagesRoot(),
    String(Number(stageId)),
    path.basename(String(fileName || '')),
  );
}

function canViewImages(auth, stage) {
  return policy.manufacturing.canViewStageImagesByRole(auth)
    || Number(stage.workerUserId) === Number(auth.userId)
    || Number(stage.qualityUserId) === Number(auth.userId);
}

function canManageImages(auth, stage) {
  return policy.roles.admin(auth)
    || Number(stage.workerUserId) === Number(auth.userId);
}

function shapeImage(image) {
  return {
    imageId: image.imageId,
    fileName: image.originalFileName,
    contentType: image.mimeType,
    uploadedBy: image.uploadedBy,
    uploadedAt: logic.isoDateTime(image.uploadedAt),
    url: `/api/manufacturing/images/${image.imageId}/content`,
  };
}

async function listImages(req, res) {
  try {
    const stageId = positiveInt(req.params.stageId);
    if (!stageId) return fail(res, 400, 'معرف المرحلة غير صحيح.');
    const pool = await connectDB();
    const auth = req.auth;
    const stage = await queries.getStageContext(pool, stageId);
    if (!stage) return fail(res, 404, 'المرحلة غير موجودة.');
    if (!canViewImages(auth, stage)) {
      return fail(res, 403, 'غير مصرح لك بعرض صور هذه المرحلة.');
    }
    if (!(await queries.tableReady(pool, 'ProductionStageImages'))) {
      return ok(res, { canManage: canManageImages(auth, stage), slots: [] });
    }
    const kind = logic.imageKindForStage(stage);
    const [pieces, images] = await Promise.all([
      queries.stagePieces(pool, stage.executionOrderId),
      queries.stageImages(pool, stageId, kind),
    ]);
    const slots = pieces.map((piece) => ({
      slotKey: logic.slotKeyOf(piece.productId, piece.componentId),
      slotName: piece.componentId != null
        ? `${piece.productName} — ${piece.componentName}`
        : piece.productName,
      images: [],
    }));
    const slotByKey = new Map(slots.map((s) => [s.slotKey, s]));
    for (const image of images) {
      const key = logic.slotKeyOf(image.productId, image.componentId);
      let slot = slotByKey.get(key)
        || slots.find((s) => s.slotKey.startsWith(`${Number(image.productId)}:`));
      if (!slot) {
        // صورة لمنتج لم يعد في بنود الأمر: تبقى ظاهرة بخانتها المسجلة.
        slot = {
          slotKey: key,
          slotName: image.componentId != null
            ? `${image.productName} — ${image.componentName}`
            : image.productName,
          images: [],
        };
        slots.push(slot);
        slotByKey.set(key, slot);
      }
      slot.images.push(shapeImage(image));
    }
    return ok(res, { canManage: canManageImages(auth, stage), slots });
  } catch (err) {
    console.error('manufacturing listImages:', err);
    return fail(res, 500, 'تعذر تحميل صور المرحلة.');
  }
}

async function uploadImage(req, res) {
  try {
    const stageId = positiveInt(req.params.stageId);
    if (!stageId) return fail(res, 400, 'معرف المرحلة غير صحيح.');
    const file = req.file;
    if (!file || !file.buffer || file.buffer.length === 0) {
      return fail(res, 400, 'الملف فارغ.');
    }
    const slot = logic.parseSlotKey(req.body?.slotKey);
    if (!slot) return fail(res, 400, 'خانة الصورة غير صحيحة.');
    const originalName = path.basename(String(file.originalname || '')).trim();
    const ext = path.extname(originalName).toLowerCase();
    const mimeType = logic.IMAGE_TYPES[ext];
    if (!originalName || !mimeType) {
      return fail(res, 400, 'صورة المرحلة تكون JPG أو PNG أو WebP.');
    }
    if (!logic.contentMatchesType(file.buffer, ext)) {
      return fail(res, 400, 'محتوى الملف لا يطابق نوعه. أعد رفع صورة صحيحة.');
    }
    const pool = await connectDB();
    const auth = req.auth;
    if (!(await queries.tableReady(pool, 'ProductionStageImages'))) {
      return fail(res, 409, 'صور المرحلة غير مفعّلة بعد.');
    }
    const stage = await queries.getStageContext(pool, stageId);
    if (!stage) return fail(res, 404, 'المرحلة غير موجودة.');
    if (!canManageImages(auth, stage)) {
      return fail(res, 403, 'إرفاق صور المرحلة لمسؤول المرحلة نفسه فقط.');
    }
    const pieces = await queries.stagePieces(pool, stage.executionOrderId);
    const piece = pieces.find((p) => Number(p.productId) === slot.productId
      && (p.componentId ?? null) === slot.componentId);
    if (!piece) return fail(res, 400, 'خانة الصورة لا تخص منتجات أمر التنفيذ.');
    const kind = logic.imageKindForStage(stage);
    const existing = await queries.stageImages(pool, stageId, kind);
    if (existing.length >= MAX_IMAGES_PER_STAGE) {
      return fail(res, 409, `بلغت المرحلة الحد الأقصى للصور (${MAX_IMAGES_PER_STAGE}).`);
    }
    const storedName = `${crypto.randomUUID().replace(/-/g, '')}${ext}`;
    const folder = path.join(stageImagesRoot(), String(stageId));
    await fs.promises.mkdir(folder, { recursive: true });
    const fullPath = path.join(folder, storedName);
    await fs.promises.writeFile(fullPath, file.buffer);
    let imageId;
    try {
      const result = await pool.request()
        .input('stageId', sql.Int, stageId)
        .input('kind', sql.NVarChar(20), kind)
        .input('productId', sql.Int, piece.productId)
        .input('productName', sql.NVarChar(200), String(piece.productName).slice(0, 200))
        .input('componentId', sql.Int, piece.componentId)
        .input('componentName', sql.NVarChar(200), String(piece.componentName).slice(0, 200))
        .input('fileName', sql.NVarChar(200), storedName)
        .input('originalFileName', sql.NVarChar(300), originalName.slice(0, 300))
        .input('fileSize', sql.BigInt, file.buffer.length)
        .input('mimeType', sql.NVarChar(100), mimeType)
        .input('uploadedBy', sql.NVarChar(100), auth.username)
        .query(`
          INSERT INTO ProductionStageImages
            (StageId, ImageKind, ProductId, ProductName, ComponentId,
             ComponentName, FileName, OriginalFileName, FileSize, MimeType,
             UploadedBy, UploadedAt)
          OUTPUT INSERTED.ImageId AS imageId
          VALUES (@stageId, @kind, @productId, @productName, @componentId,
                  @componentName, @fileName, @originalFileName, @fileSize,
                  @mimeType, @uploadedBy, GETDATE())`);
      imageId = result.recordset[0]?.imageId;
    } catch (err) {
      try { await fs.promises.unlink(fullPath); } catch (_) { /* لا ملف */ }
      throw err;
    }
    await notifyIfComplete(pool, stageId, auth.username);
    const created = await queries.getImage(pool, imageId);
    return ok(res, { image: shapeImage(created) }, 'تم إرفاق صورة المرحلة.', 201);
  } catch (err) {
    console.error('manufacturing uploadImage:', err);
    return fail(res, 500, 'تعذر إرفاق الصورة.');
  }
}

async function deleteImage(req, res) {
  try {
    const stageId = positiveInt(req.params.stageId);
    const imageId = positiveInt(req.params.imageId);
    if (!stageId || !imageId) return fail(res, 400, 'معرف الصورة غير صحيح.');
    const pool = await connectDB();
    const auth = req.auth;
    const image = await queries.getImage(pool, imageId);
    if (!image || Number(image.stageId) !== stageId) {
      return fail(res, 404, 'الصورة غير موجودة.');
    }
    const stage = await queries.getStageContext(pool, stageId);
    if (!stage) return fail(res, 404, 'المرحلة غير موجودة.');
    if (!canManageImages(auth, stage)) {
      return fail(res, 403, 'حذف صورة المرحلة لمسؤول المرحلة أو الأدمن فقط.');
    }
    await pool.request()
      .input('imageId', sql.Int, imageId)
      .query(`DELETE FROM ProductionStageImages WHERE ImageId = @imageId`);
    try {
      await fs.promises.unlink(imageFilePath(stageId, image.fileName));
    } catch (_) { /* الملف قد يكون على خادم بلازور وحده */ }
    return ok(res, { imageId }, 'تم حذف الصورة.');
  } catch (err) {
    console.error('manufacturing deleteImage:', err);
    return fail(res, 500, 'تعذر حذف الصورة.');
  }
}

async function imageContent(req, res) {
  try {
    const imageId = positiveInt(req.params.imageId);
    if (!imageId) return fail(res, 400, 'معرف الصورة غير صحيح.');
    const pool = await connectDB();
    const image = await queries.getImage(pool, imageId);
    if (!image) return fail(res, 404, 'الصورة غير موجودة.');
    const stage = await queries.getStageContext(pool, image.stageId);
    if (!stage) return fail(res, 404, 'المرحلة غير موجودة.');
    if (!canViewImages(req.auth, stage)) {
      return fail(res, 403, 'غير مصرح لك بعرض صور هذه المرحلة.');
    }
    let content;
    try {
      content = await fs.promises.readFile(imageFilePath(image.stageId, image.fileName));
    } catch (_) {
      return fail(res, 404,
        'ملف الصورة غير موجود على خادم الواجهة. يلزم ضبط مجلد صور المراحل المشترك مع بلازور.');
    }
    res.set('Content-Type', image.mimeType || 'application/octet-stream');
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Cache-Control', 'private, no-store');
    res.set('Content-Disposition',
      `inline; filename*=UTF-8''${encodeURIComponent(image.originalFileName || 'image')}`);
    return res.send(content);
  } catch (err) {
    console.error('manufacturing imageContent:', err);
    return fail(res, 500, 'تعذر تحميل الصورة.');
  }
}

module.exports = {
  listPlans,
  getPlan,
  stageFollow,
  departmentPlan,
  completeStage,
  approveStage,
  requestDateChange,
  listDateChangeRequests,
  decideDateChange,
  respondMeeting,
  listMaterials,
  createMaterial,
  updateMaterial,
  deleteMaterial,
  listImages,
  uploadImage,
  deleteImage,
  imageContent,
};
