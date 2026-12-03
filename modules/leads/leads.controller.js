const leadsQueries = require('./leads.queries');
const policy = require('../../shared/authorization.policy');
const crmScope = require('../../shared/crm-scope');
const { successResponse, errorResponse } = require('../../shared/response.helper');

// CRM-11(ب): الهوية والنطاق من الجلسة الموثّقة فقط (req.auth) — كان اسم
// الفاعل يُقرأ من الجسم/الترويسات فيستطيع أي مرسِل إعلان نفسه أي موظف،
// وكان employeeId القادم من العميل يوسّع النتائج لأي موظف آخر.
function actorName(req) {
  return req.auth?.username || 'MobileUser';
}

// فلاتر القائمة/الإحصائيات بعد فرض نطاق الجلسة: القطع الزمني CRM-03 +
// موظف النطاق الفعّال (معامل العميل فلتر لمديري رؤية الكل فقط).
function scopedFilters(req) {
  const accessFrom = crmScope.getCrmAccessFrom(req.auth);
  const employeeId = crmScope.resolveEmployeeScope(
    req.auth,
    policy.crm.leads.canViewAll,
    req.query.employeeId ?? req.query.assignedEmployeeId
  );
  return {
    ...req.query,
    employeeId,
    assignedEmployeeId: employeeId,
    accessFrom,
  };
}

// حارس سجل مفرد: القطع الزمني + النطاق الذاتي (انظر shared/crm-scope).
function leadVisible(req, lead) {
  return crmScope.isRecordVisible(req.auth, policy.crm.leads.canViewAll, lead, {
    dateValue: lead?.CreatedAt,
    employeeValue: lead?.AssignedEmployeeId,
  });
}

async function loadVisibleLead(req, res) {
  const lead = await leadsQueries.getLeadById(req.params.id);
  if (!lead || !leadVisible(req, lead)) {
    errorResponse(res, 'العميل المحتمل غير موجود', 404);
    return null;
  }
  return lead;
}

// GET /api/leads
async function getAll(req, res) {
  try {
    const result = await leadsQueries.getLeads(scopedFilters(req));
    return res.json(result);
  } catch (err) {
    console.error('leads.getAll:', err);
    return errorResponse(res, 'فشل تحميل العملاء المحتملين', 500, err.message);
  }
}

// GET /api/leads/stats
async function getStats(req, res) {
  try {
    const stats = await leadsQueries.getStats(scopedFilters(req));
    return res.json(stats);
  } catch (err) {
    console.error('leads.getStats:', err);
    return errorResponse(res, 'فشل تحميل الإحصائيات', 500, err.message);
  }
}

// GET /api/leads/employees
async function getEmployees(req, res) {
  try {
    const employees = await leadsQueries.getAssignableEmployees();
    return res.json(employees);
  } catch (err) {
    console.error('leads.getEmployees:', err);
    return errorResponse(res, 'فشل تحميل الموظفين', 500, err.message);
  }
}

// GET /api/leads/meta (constants for mobile)
async function getMeta(req, res) {
  return res.json({
    statuses: [
      leadsQueries.STATUSES.NEW,
      leadsQueries.STATUSES.ASSIGNED,
      leadsQueries.STATUSES.CONTACTED,
      leadsQueries.STATUSES.CONVERTED,
      leadsQueries.STATUSES.REJECTED,
    ],
    interactionTypes: Object.values(leadsQueries.INTERACTION_TYPES),
  });
}

// GET /api/leads/filter-options  (cities + project types)
async function getFilterOptions(req, res) {
  try {
    const options = await leadsQueries.getFilterOptions();
    return res.json(options);
  } catch (err) {
    console.error('leads.getFilterOptions:', err);
    return errorResponse(res, 'فشل تحميل خيارات الفلتر', 500, err.message);
  }
}

// GET /api/leads/:id
async function getById(req, res) {
  try {
    const lead = await loadVisibleLead(req, res);
    if (!lead) return;
    return res.json(lead);
  } catch (err) {
    console.error('leads.getById:', err);
    return errorResponse(res, 'فشل جلب التفاصيل', 500, err.message);
  }
}

// POST /api/leads
async function create(req, res) {
  try {
    const body = { ...req.body };
    // غير مدير رؤية-الكل: أي إسناد في الجسم يُستبدل بموظف الجلسة (أو يُترك
    // بلا إسناد إن لم يكن للحساب موظف مرتبط) — لا إسناد باسم موظف آخر.
    if (!policy.crm.leads.canViewAll(req.auth)) {
      body.assignedEmployeeId = req.auth.employeeId || null;
      body.AssignedEmployeeId = body.assignedEmployeeId;
      body.employeeId = body.assignedEmployeeId;
    }
    const result = await leadsQueries.createLead(body, actorName(req));
    if (!result.success) return errorResponse(res, result.message, 400);
    return successResponse(res, result, result.message);
  } catch (err) {
    console.error('leads.create:', err);
    return errorResponse(res, 'فشل إنشاء الـ Lead', 500, err.message);
  }
}

// PUT /api/leads/:id - تم إلغاء طلب المدير من الليدز - رفض مباشر مسموح للجميع
async function update(req, res) {
  try {
    const existing = await loadVisibleLead(req, res);
    if (!existing) return;
    // غير مدير رؤية-الكل لا يعيد إسناد الليد لموظف آخر: الإسناد المطلوب
    // يُستبدل بموظف الجلسة (إسناد ذاتي) أو يبقى كما هو عند عدم إرساله.
    const reassignBlocked = !policy.crm.leads.canViewAll(req.auth);
    const body = {
      leadStatus: req.body.leadStatus ?? req.body.LeadStatus ?? req.body.status,
      assignedEmployeeId:
        req.body.assignedEmployeeId ?? req.body.AssignedEmployeeId ?? req.body.employeeId,
      notes: req.body.notes ?? req.body.Notes,
      feedback: req.body.feedback ?? req.body.Feedback,
      rejectedReason: req.body.rejectedReason ?? req.body.RejectedReason,
    };

    // Support explicit null unassign
    if (
      Object.prototype.hasOwnProperty.call(req.body, 'assignedEmployeeId') ||
      Object.prototype.hasOwnProperty.call(req.body, 'AssignedEmployeeId')
    ) {
      const raw = req.body.assignedEmployeeId ?? req.body.AssignedEmployeeId;
      body.assignedEmployeeId = raw === null || raw === '' ? null : raw;
    }
    if (reassignBlocked && body.assignedEmployeeId !== undefined && body.assignedEmployeeId !== null) {
      body.assignedEmployeeId = req.auth.employeeId || body.assignedEmployeeId;
    }

    const result = await leadsQueries.updateLead(req.params.id, body, actorName(req));
    if (!result.success) return errorResponse(res, result.message, 400);
    return successResponse(res, result, result.message);
  } catch (err) {
    console.error('leads.update:', err);
    return errorResponse(res, 'فشل تحديث البيانات', 500, err.message);
  }
}

// POST /api/leads/:id/convert
async function convertToClient(req, res) {
  try {
    const existing = await loadVisibleLead(req, res);
    if (!existing) return;
    const dto = {
      // موظف الفرصة الناتجة: لغير مدير رؤية-الكل هو موظف الجلسة/المُسند
      // الحالي — لا موظف يختاره العميل من الجسم.
      employeeId: policy.crm.leads.canViewAll(req.auth)
        ? (req.body.employeeId ?? req.body.EmployeeId)
        : (req.auth.employeeId || existing.AssignedEmployeeId || (req.body.employeeId ?? req.body.EmployeeId)),
      expectedValue: req.body.expectedValue ?? req.body.ExpectedValue,
      notes: req.body.notes ?? req.body.Notes,
      sourceId: req.body.sourceId ?? req.body.SourceId,
      adTypeId: req.body.adTypeId ?? req.body.AdTypeId,
      categoryId: req.body.categoryId ?? req.body.CategoryId,
      taskTypeId: req.body.taskTypeId ?? req.body.TaskTypeId,
    };

    const result = await leadsQueries.convertLeadToClient(
      req.params.id,
      dto,
      actorName(req)
    );

    if (!result.success) {
      return errorResponse(res, result.message, 400);
    }
    return successResponse(res, result, result.message);
  } catch (err) {
    console.error('leads.convert:', err);
    return errorResponse(res, 'فشل تحويل العميل المحتمل', 500, err.message);
  }
}

// GET /api/leads/:id/interactions
async function getInteractions(req, res) {
  try {
    const existing = await loadVisibleLead(req, res);
    if (!existing) return;
    const interactions = await leadsQueries.getLeadInteractions(req.params.id);
    return res.json(interactions);
  } catch (err) {
    console.error('leads.getInteractions:', err);
    // Fallback empty if table missing during rollout
    if (String(err.message || '').includes('Invalid object name')) {
      return res.json([]);
    }
    return errorResponse(res, 'فشل تحميل سجل التواصل', 500, err.message);
  }
}

// POST /api/leads/:id/interactions - تم إلغاء طلب المدير من الليدز - رفض مباشر مسموح
async function addInteraction(req, res) {
  try {
    const existing = await loadVisibleLead(req, res);
    if (!existing) return;
    const data = {
      interactionType: req.body.interactionType ?? req.body.InteractionType,
      summary: req.body.summary ?? req.body.Summary,
      notes: req.body.notes ?? req.body.Notes,
      newLeadStatus: req.body.newLeadStatus ?? req.body.NewLeadStatus,
      rejectedReason: req.body.rejectedReason ?? req.body.RejectedReason,
      nextFollowUpDate: req.body.nextFollowUpDate ?? req.body.NextFollowUpDate,
      // فاعل التواصل: موظف الجلسة لغير مدير رؤية-الكل (MyLeads.razor:735
      // يستخدم موظف المستخدم الحالي) — لا موظف من الجسم.
      employeeId: policy.crm.leads.canViewAll(req.auth)
        ? (req.body.employeeId ?? req.body.EmployeeId)
        : (req.auth.employeeId || existing.AssignedEmployeeId),
    };

    if (!data.notes && !data.summary && !data.interactionType) {
      return errorResponse(res, 'محتوى التواصل مطلوب', 400);
    }

    const result = await leadsQueries.addLeadInteraction(
      req.params.id,
      data,
      actorName(req)
    );

    if (!result.success) return errorResponse(res, result.message, 400);
    return successResponse(res, result, result.message);
  } catch (err) {
    console.error('leads.addInteraction:', err);
    return errorResponse(res, 'فشل تسجيل التواصل', 500, err.message);
  }
}

// POST /api/leads/:id/reject-request
async function requestReject(req, res) {
  try {
    const existing = await loadVisibleLead(req, res);
    if (!existing) return;
    const result = await leadsQueries.requestLeadReject(
      req.params.id,
      {
        reason: req.body.reason ?? req.body.rejectedReason ?? req.body.notes,
        employeeId: policy.crm.leads.canViewAll(req.auth)
          ? req.body.employeeId
          : (req.auth.employeeId || existing.AssignedEmployeeId),
      },
      actorName(req)
    );
    if (!result.success) return errorResponse(res, result.message, 400);
    return successResponse(res, result, result.message);
  } catch (err) {
    console.error('leads.requestReject:', err);
    return errorResponse(res, 'فشل إرسال طلب الرفض', 500, err.message);
  }
}

// GET /api/leads/reject-requests/pending
async function pendingRejectRequests(req, res) {
  try {
    const rows = await leadsQueries.getPendingRejectRequests();
    return res.json(rows);
  } catch (err) {
    console.error('leads.pendingRejectRequests:', err);
    return errorResponse(res, 'فشل تحميل طلبات الرفض', 500, err.message);
  }
}

// GET /api/leads/:id/reject-request
async function leadPendingReject(req, res) {
  try {
    const existing = await loadVisibleLead(req, res);
    if (!existing) return;
    const row = await leadsQueries.getLeadPendingReject(req.params.id);
    return res.json(row || null);
  } catch (err) {
    console.error('leads.leadPendingReject:', err);
    return errorResponse(res, 'فشل جلب طلب الرفض', 500, err.message);
  }
}

// POST /api/leads/reject-requests/:requestId/decide
async function decideReject(req, res) {
  try {
    // CRM-11(ب): الدور من الجلسة الموثّقة فقط — كان يُقرأ من الجسم/الترويسة
    // (actorRole / x-user-role) فيستطيع أي مرسِل إعلان نفسه مديرًا عامًا.
    const isGm = policy.roles.admin(req.auth) || policy.roles.generalManager(req.auth);

    // Strict gate: فقط GM/Admin يمكنه البت في طلبات الرفض
    if (!isGm) {
      return errorResponse(res, 'هذه العملية للمدير العام فقط', 403);
    }

    const result = await leadsQueries.decideLeadRejectRequest(
      req.params.requestId,
      {
        approve: req.body.approve,
        decisionNotes: req.body.decisionNotes ?? req.body.notes,
      },
      actorName(req)
    );
    if (!result.success) return errorResponse(res, result.message, 400);
    return successResponse(res, result, result.message);
  } catch (err) {
    console.error('leads.decideReject:', err);
    return errorResponse(res, 'فشل البت في طلب الرفض', 500, err.message);
  }
}

module.exports = {
  getAll,
  getStats,
  getEmployees,
  getMeta,
  getFilterOptions,
  getById,
  create,
  update,
  convertToClient,
  getInteractions,
  addInteraction,
  requestReject,
  pendingRejectRequests,
  leadPendingReject,
  decideReject,
};
