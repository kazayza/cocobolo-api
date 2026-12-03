const interactionsQueries = require('./interactions.queries');
const policy = require('../../shared/authorization.policy');
const crmScope = require('../../shared/crm-scope');
const { successResponse, errorResponse } = require('../../shared/response.helper');

// تسجيل تواصل جديد - مع منع إغلاق مباشر لغير المصرح
async function create(req, res) {
  try {
    const { isNewClient, clientName, partyId, stageId } = req.body;
    // CRM-11(ب): الهوية والدور من الجلسة فقط — كان احتياط الجسم/الترويسة
    // يسمح بإعلان دور مدير لتجاوز اعتماد الإغلاق.
    const authenticatedUsername = req.auth?.username;
    const createdBy = authenticatedUsername || req.body.createdBy;
    const actorRole = req.auth?.role || '';

    if (isNewClient && !String(clientName || '').trim()) {
      return errorResponse(res, 'اسم العميل مطلوب', 400);
    }

    if (!isNewClient && !partyId) {
      return errorResponse(res, 'يجب اختيار عميل', 400);
    }

    if (!createdBy) {
      return errorResponse(res, 'اسم المستخدم مطلوب', 400);
    }

    // مرحلتا الخسارة/غير مهتم فقط تحتاجان موافقة لغير الإدارة.
    // Stage 3 (تم البيع) إغلاق مباشر لجميع المستخدمين المصرح لهم.
    const requiresClosureApproval = stageId == 4 || stageId == 5;
    if (requiresClosureApproval) {
      const roleNorm = String(actorRole || '')
        .toLowerCase()
        .replace(/[\s_-]+/g, '');
      const canDirect = ['admin', 'salesmanager', 'generalmanager', 'gm', 'general'].includes(roleNorm);
      if (!canDirect) {
        return res.json({
          success: false,
          requiresApproval: true,
          needsClosureRequest: true,
          message: 'تحويل الفرصة إلى خسارة أو غير مهتم يحتاج موافقة الإدارة.',
        });
      }
    }

    const body = { ...req.body, createdBy, actorRole };
    // موظف التواصل/الفرصة الجديدة: لغير مدير رؤية-الكل هو موظف الجلسة.
    if (!policy.crm.interactions.canViewAll(req.auth) && req.auth.employeeId) {
      body.employeeId = req.auth.employeeId;
      body.EmployeeId = req.auth.employeeId;
    }

    const result = await interactionsQueries.createInteraction(body);

    return res.json({
      success: true,
      data: result,
      message: 'تم تسجيل التواصل بنجاح'
    });
  } catch (err) {
    console.error('خطأ في تسجيل التواصل:', err);
    return errorResponse(res, 'فشل تسجيل التواصل', 500, err.message);
  }
}

// جلب سجل التفاعلات لفرصة
async function getByOpportunityId(req, res) {
  try {
    const { id } = req.params;
    // CRM-03 + CRM-11(ب): القطع على InteractionDate (InteractionService.cs:22-23)
    // والنطاق الذاتي عبر موظف الفرصة — كلاهما من الجلسة.
    const scope = {
      accessFrom: crmScope.getCrmAccessFrom(req.auth),
      employeeId: policy.crm.interactions.canViewAll(req.auth)
        ? null
        : (crmScope.toIntOrNull(req.auth.employeeId) || -1),
    };
    const interactions = await interactionsQueries.getInteractionsByOpportunityId(id, scope);
    return res.json(interactions);
  } catch (err) {
    console.error('خطأ في جلب سجل التفاعلات:', err);
    return errorResponse(res, 'فشل تحميل السجل', 500, err.message);
  }
}


// تصدير الدوال
module.exports = {
  create,
  getByOpportunityId // <--- ضيف دي
};