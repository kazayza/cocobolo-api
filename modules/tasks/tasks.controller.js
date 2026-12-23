const zlib = require('zlib');
const tasksQueries = require('./tasks.queries');
const policy = require('../../shared/authorization.policy');
const crmScope = require('../../shared/crm-scope');
const { successResponse, errorResponse, notFoundResponse } = require('../../shared/response.helper');

// CRM-03 + CRM-11(ب) لمهام CRM (غير التكليفات العامة المحروسة أصلًا):
// المكلَّف الفعّال من الجلسة لغير مديري رؤية الكل — معامل assignedTo /
// opportunityEmployeeId من العميل لا يوسّع النتائج؛ والقطع الزمني على
// القائمة الرئيسية كما في TaskService.GetTasksAsync (CreatedAt).
function effectiveAssignedTo(req, clientValue) {
  return crmScope.resolveEmployeeScope(req.auth, policy.crm.tasks.canViewAll, clientValue);
}

function taskVisible(req, task) {
  return crmScope.isRecordVisible(req.auth, policy.crm.tasks.canViewAll, task, {
    dateValue: task?.CreatedAt,
    employeeValue: task?.AssignedTo,
  });
}

async function loadVisibleCrmTask(req, res, id) {
  const task = await tasksQueries.getTaskById(id);
  if (!task) {
    notFoundResponse(res, 'المهمة غير موجودة');
    return null;
  }
  if (String(task.TaskScope || '').toLowerCase() === 'general') return task;
  if (!taskVisible(req, task)) {
    notFoundResponse(res, 'المهمة غير موجودة');
    return null;
  }
  return task;
}

// ═══════════════════════════════════════════════════════════
// الهوية (مرحلة 1 — الحزمة C): الفاعل هو مستخدم التوكن دائمًا (req.auth).
// لا يُقرأ اسم المستخدم/الدور/المنشئ من query أو الترويسات أو الجسم إطلاقًا —
// كانت تلك ثغرة انتحال (عالٍ-16): أي مرسِل يعلن نفسه أي موظف.
// مصدر الإسناد يُحسم خادميًا من الدور كما في بلازور
// (TaskService.ResolveGeneralTaskAssignmentSource).
// ═══════════════════════════════════════════════════════════
function resolveGeneralTaskAssignmentSource(auth) {
  if (policy.roles.generalManager(auth)) return 'GeneralManager';
  if (policy.roles.accountManager(auth)) return 'AccountManager';
  if (policy.roles.admin(auth)) return 'Admin';
  return 'GeneralTask';
}

const SQL_INT_MAX = 2147483647;

function parseTaskId(value) {
  const raw = String(value ?? '').trim();
  if (!/^\d+$/.test(raw)) return null;

  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id <= 0 || id > SQL_INT_MAX) return null;
  return id;
}

function invalidTaskIdResponse(res) {
  return errorResponse(res, 'معرّف المهمة غير صالح', 400);
}

// جلب كل المهام
async function getAll(req, res) {
  try {
    //const { assignedTo, status, priority, startDate, endDate } = req.query;
    const { assignedTo, status, priority, startDate, endDate, opportunityEmployeeId, completedLimit } = req.query;
    const viewAll = policy.crm.tasks.canViewAll(req.auth);
    const cap = Math.min(1000, Math.max(0, parseInt(completedLimit, 10) || 0));
    const tasks = await tasksQueries.getAllTasks({
      assignedTo: effectiveAssignedTo(req, assignedTo),
      status, priority, startDate, endDate,
      // فلتر صاحب الفرصة معامل نطاق من العميل — لمديري رؤية الكل فقط.
      opportunityEmployeeId: viewAll ? opportunityEmployeeId : undefined,
      accessFrom: crmScope.getCrmAccessFrom(req.auth),
      completedLimit: cap || undefined,
    });
    if (tasks.completedTotal != null) {
      res.set('X-Completed-Total', String(tasks.completedTotal));
    }
    // قائمة المهام أكبر رد في التطبيق؛ ضغطها يختصر زمن الشبكة كثيرًا.
    // Dart http يفك gzip تلقائيًا عند إعلان Accept-Encoding.
    const body = JSON.stringify(tasks);
    if (body.length > 32768 && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
      const gz = await new Promise((resolve, reject) =>
        zlib.gzip(body, (err, buf) => (err ? reject(err) : resolve(buf))));
      res.set({ 'Content-Type': 'application/json; charset=utf-8',
        'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' });
      return res.send(gz);
    }
    return res.json(tasks);
  } catch (err) {
    console.error('خطأ في جلب المهام:', err);
    return errorResponse(res, 'فشل تحميل المهام', 500, err.message);
  }
}

// جلب مهام اليوم
async function getToday(req, res) {
  try {
    const { assignedTo } = req.query;
    const tasks = await tasksQueries.getTodayTasks(effectiveAssignedTo(req, assignedTo));
    return res.json(tasks);
  } catch (err) {
    console.error('خطأ في جلب مهام اليوم:', err);
    return errorResponse(res, 'فشل تحميل المهام', 500, err.message);
  }
}

// جلب المهام المتأخرة
async function getOverdue(req, res) {
  try {
    const { assignedTo } = req.query;
    const tasks = await tasksQueries.getOverdueTasks(effectiveAssignedTo(req, assignedTo));
    return res.json(tasks);
  } catch (err) {
    console.error('خطأ في جلب المهام المتأخرة:', err);
    return errorResponse(res, 'فشل تحميل المهام', 500, err.message);
  }
}

// ملخص المهام
async function getSummary(req, res) {
  try {
    const { assignedTo } = req.query;
    const summary = await tasksQueries.getTasksSummary(effectiveAssignedTo(req, assignedTo));
    return res.json(summary);
  } catch (err) {
    console.error('خطأ في جلب الملخص:', err);
    return errorResponse(res, 'فشل تحميل الملخص', 500, err.message);
  }
}

// جلب مهمة بالـ ID
async function getById(req, res) {
  try {
    const id = parseTaskId(req.params.id);
    if (id === null) return invalidTaskIdResponse(res);

    const task = await loadVisibleCrmTask(req, res, id);
    if (!task) return;

    return res.json(task);
  } catch (err) {
    console.error('خطأ في جلب المهمة:', err);
    return errorResponse(res, 'فشل تحميل المهمة', 500, err.message);
  }
}

// إنشاء مهمة
async function create(req, res) {
  try {
    const { dueDate } = req.body;

    // المكلَّف الفعّال: لغير مدير رؤية-الكل هو موظف الجلسة نفسه — إنشاء
    // مهمة باسم موظف آخر من الجسم لا يُقبل (النطاق من الجلسة فقط).
    const assignedTo = effectiveAssignedTo(req, req.body.assignedTo) || req.body.assignedTo;

    if (!assignedTo || !dueDate) {
      return errorResponse(res, 'الموظف المسؤول وتاريخ الاستحقاق مطلوبين', 400);
    }

    // المنشئ هو مستخدم التوكن — أي createdBy في الجسم يُتجاهل.
    const taskId = await tasksQueries.createTask({ ...req.body, assignedTo, createdBy: req.auth.username });

    return res.json({
      success: true,
      taskId: taskId,
      message: 'تم إنشاء المهمة بنجاح'
    });
  } catch (err) {
    console.error('خطأ في إنشاء المهمة:', err);
    return errorResponse(
      res,
      err.statusCode ? err.message : 'فشل إنشاء المهمة',
      err.statusCode || 500,
      err.code || err.message,
    );
  }
}

// تعديل مهمة
// فرعان: التكليفات العامة تمرّ عبر التعديل المحروس المطابق لبلازور
// (UpdateGeneralTaskAsync: منشئ/مدير، وصف إلزامي، لا تاريخ ماضٍ، إعادة
// إسناد تُصفّر الاستلام وتُشعر الطرفين)؛ ومهام CRM غير العامة تبقى على
// المسار العام القائم دون أي تغيير.
async function update(req, res) {
  try {
    const id = parseTaskId(req.params.id);
    if (id === null) return invalidTaskIdResponse(res);

    const existing = await tasksQueries.getTaskById(id);
    if (existing && String(existing.TaskScope || '').toLowerCase() === 'general') {
      const result = await tasksQueries.updateGeneralTask(id, req.body || {}, req.auth);
      return res.json({
        success: true,
        message: result?.message || 'تم تحديث التكليف وإشعار المكلَّف.'
      });
    }

    // مهمة CRM: بوابة الوحدة + النطاق الذاتي على السجل نفسه.
    if (!policy.crm.tasks.canMutate(req.auth)) {
      return errorResponse(res, 'غير مصرح لك بهذا الإجراء', 403);
    }
    if (existing && !taskVisible(req, existing)) {
      return notFoundResponse(res, 'المهمة غير موجودة');
    }
    const body = { ...req.body };
    if (!policy.crm.tasks.canViewAll(req.auth)) {
      body.assignedTo = existing?.AssignedTo ?? body.assignedTo;
    }
    await tasksQueries.updateTask(id, body);

    return res.json({
      success: true,
      message: 'تم تعديل المهمة بنجاح'
    });
  } catch (err) {
    console.error('خطأ في تعديل المهمة:', err);
    return errorResponse(
      res,
      err.statusCode ? err.message : 'فشل تعديل المهمة',
      err.statusCode || 500,
      err.code || err.message,
    );
  }
}

// تحديث حالة المهمة
async function updateStatus(req, res) {
  try {
    const id = parseTaskId(req.params.id);
    if (id === null) return invalidTaskIdResponse(res);

    const { status, completionNotes } = req.body;

    if (!status) {
      return errorResponse(res, 'الحالة مطلوبة', 400);
    }

    const existing = await loadVisibleCrmTask(req, res, id);
    if (!existing) return;

    // المُتمّ هو مستخدم التوكن — أي completedBy في الجسم يُتجاهل.
    await tasksQueries.updateTaskStatus(id, status, req.auth.username, completionNotes);

    return res.json({
      success: true,
      message: 'تم تحديث حالة المهمة بنجاح'
    });
  } catch (err) {
    console.error('خطأ في تحديث الحالة:', err);
    return errorResponse(res, 'فشل تحديث الحالة', 500, err.message);
  }
}

// حذف مهمة
async function remove(req, res) {
  try {
    const id = parseTaskId(req.params.id);
    if (id === null) return invalidTaskIdResponse(res);

    const existing = await loadVisibleCrmTask(req, res, id);
    if (!existing) return;

    await tasksQueries.deleteTask(id);

    return res.json({
      success: true,
      message: 'تم حذف المهمة بنجاح'
    });
  } catch (err) {
    console.error('خطأ في حذف المهمة:', err);
    return errorResponse(res, 'فشل حذف المهمة', 500, err.message);
  }
}

// ═══════════════════════════════════════════════════════════
// التكليفات العامة - مطابقة بلازور GeneralTasks
// ═══════════════════════════════════════════════════════════

async function getGeneral(req, res) {
  try {
    // الهوية من التوكن فقط؛ نطاق القراءة (مدير يرى الكل / غيره يرى ما يخصه)
    // يُطبق داخل الاستعلام كما في بلازور GetGeneralTasksAsync.
    const tasks = await tasksQueries.getGeneralTasks(req.auth);
    return res.json(tasks);
  } catch (err) {
    console.error('getGeneral:', err);
    return errorResponse(res, 'فشل تحميل التكليفات العامة', 500, err.message);
  }
}

async function createGeneral(req, res) {
  try {
    const { assignedTo, taskDescription, dueDate } = req.body;
    if (!assignedTo || !taskDescription || !dueDate) {
      return errorResponse(res, 'الموظف ووصف المهمة وتاريخ التنفيذ مطلوبين', 400);
    }
    // حارس الإنشاء — بلازور AddGeneralEmployeeTaskAsync: الأدوار الثلاثة
    // أو Claim الإنشاء (GeneralTaskPermissions.CanCreate)؛ قبله كان الإنشاء
    // متاحًا لأي جلسة وبهوية معلنة من العميل.
    if (!policy.generalTasks.canCreate(req.auth)) {
      return errorResponse(res, 'ليست لديك صلاحية إنشاء مهام عامة للموظفين.', 403);
    }
    const taskId = await tasksQueries.createGeneralTask({
      assignedTo: req.body.assignedTo,
      taskTypeId: req.body.taskTypeId,
      taskDescription: req.body.taskDescription,
      dueDate: req.body.dueDate,
      dueTime: req.body.dueTime,
      priority: req.body.priority,
      reminderMinutes: req.body.reminderMinutes,
      // ربط اختياري بمستند — العنوان يُحسم خادميًا داخل الاستعلام.
      linkedEntityType: req.body.linkedEntityType,
      linkedEntityId: req.body.linkedEntityId,
      // مصدر الإسناد يُحسم من دور المنشئ خادميًا — لا من الجسم.
      assignmentSource: resolveGeneralTaskAssignmentSource(req.auth),
    }, req.auth);
    return res.json({ success: true, taskId, message: 'تم إرسال التكليف بنجاح' });
  } catch (err) {
    console.error('createGeneral:', err);
    return errorResponse(
      res,
      err.statusCode ? err.message : 'فشل إنشاء التكليف العام',
      err.statusCode || 500,
      err.code || err.message,
    );
  }
}

async function startTask(req, res) {
  try {
    const id = parseTaskId(req.params.id);
    if (id === null) return invalidTaskIdResponse(res);

    // الفاعل هو مستخدم التوكن؛ فحوص الحالة والملكية والملاحظة تتم داخل
    // الاستعلام بنفس ترتيب بلازور StartAsync (الحالة قبل الملاحظة).
    const result = await tasksQueries.startGeneralTask(id, req.body?.notes, req.auth);
    return res.json({ success: true, message: result?.message || 'تم بدء التنفيذ' });
  } catch (err) {
    console.error('startTask:', err);
    return errorResponse(
      res,
      err.statusCode ? err.message : 'فشل بدء التنفيذ',
      err.statusCode || 500,
      err.code || err.message,
    );
  }
}

async function completeTask(req, res) {
  try {
    const id = parseTaskId(req.params.id);
    if (id === null) return invalidTaskIdResponse(res);

    // الفاعل هو مستخدم التوكن؛ فحوص الملاحظة والحالة والملكية داخل
    // الاستعلام بنفس ترتيب بلازور CompleteAsync (الملاحظة قبل الحالة).
    const result = await tasksQueries.completeGeneralTask(id, req.body?.notes, req.auth);
    return res.json({ success: true, message: result?.message || 'تم إتمام التنفيذ' });
  } catch (err) {
    console.error('completeTask:', err);
    return errorResponse(
      res,
      err.statusCode ? err.message : 'فشل إتمام التنفيذ',
      err.statusCode || 500,
      err.code || err.message,
    );
  }
}

// ═══════════════════════════════════════════════════════════
// منصة التكليفات: استلام / إرجاع / إلغاء / نقاش / إشاراتي
// الهوية من التوكن فقط في كل مسار؛ الحرّاس داخل الاستعلامات
// بترتيب بلازور الحرفي.
// ═══════════════════════════════════════════════════════════

function platformError(res, err, fallback) {
  console.error('tasks platform:', err);
  return errorResponse(
    res,
    err.statusCode ? err.message : fallback,
    err.statusCode || 500,
    err.code || err.message,
  );
}

async function acknowledgeTask(req, res) {
  try {
    const id = parseTaskId(req.params.id);
    if (id === null) return invalidTaskIdResponse(res);
    const result = await tasksQueries.acknowledgeGeneralTask(id, req.auth);
    return res.json({ success: true, message: result?.message || 'تم تأكيد الاستلام' });
  } catch (err) {
    return platformError(res, err, 'فشل تأكيد الاستلام');
  }
}

async function returnTask(req, res) {
  try {
    const id = parseTaskId(req.params.id);
    if (id === null) return invalidTaskIdResponse(res);
    const result = await tasksQueries.returnGeneralTask(id, req.body?.reason, req.auth);
    return res.json({ success: true, message: result?.message || 'تم إرجاع التكليف' });
  } catch (err) {
    return platformError(res, err, 'فشل إرجاع التكليف');
  }
}

async function cancelTask(req, res) {
  try {
    const id = parseTaskId(req.params.id);
    if (id === null) return invalidTaskIdResponse(res);
    const result = await tasksQueries.cancelGeneralTask(id, req.body?.reason, req.auth);
    return res.json({ success: true, message: result?.message || 'تم إلغاء التكليف' });
  } catch (err) {
    return platformError(res, err, 'فشل إلغاء التكليف');
  }
}

async function getComments(req, res) {
  try {
    const id = parseTaskId(req.params.id);
    if (id === null) return invalidTaskIdResponse(res);
    const comments = await tasksQueries.getTaskComments(id, req.auth);
    return res.json(comments);
  } catch (err) {
    return platformError(res, err, 'فشل تحميل النقاش');
  }
}

async function addComment(req, res) {
  try {
    const id = parseTaskId(req.params.id);
    if (id === null) return invalidTaskIdResponse(res);
    const result = await tasksQueries.addTaskComment(id, req.body || {}, req.auth);
    return res.json({ success: true, commentId: result.commentId, message: result.message });
  } catch (err) {
    return platformError(res, err, 'فشل إضافة التعليق');
  }
}

// «إشاراتي» — تكليفات عامة ذُكر فيها موظف التوكن، الأحدث ذكرًا أولًا
async function getMyMentions(req, res) {
  try {
    const tasks = await tasksQueries.getMyMentions(req.auth);
    return res.json(tasks);
  } catch (err) {
    console.error('getMyMentions:', err);
    return errorResponse(res, 'فشل تحميل الإشارات', 500, err.message);
  }
}

// عدّاد إشاراتي (@) لشريط «مهامي» في الرئيسية — الهوية من التوكن فقط
async function getMyMentionsCount(req, res) {
  try {
    const count = await tasksQueries.getMyMentionsCount(req.auth);
    return res.json({ success: true, data: { count } });
  } catch (err) {
    console.error('خطأ في جلب عدد الإشارات:', err);
    return errorResponse(res, 'فشل تحميل عدد الإشارات', 500, err.message);
  }
}

// تصدير الدوال
module.exports = {
  getAll,
  getToday,
  getOverdue,
  getSummary,
  getMyMentionsCount,
  getById,
  create,
  update,
  updateStatus,
  remove,
  getGeneral,
  createGeneral,
  startTask,
  completeTask,
  acknowledgeTask,
  returnTask,
  cancelTask,
  getComments,
  addComment,
  getMyMentions,
};