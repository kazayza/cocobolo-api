const express = require('express');
const router = express.Router();
const tasksController = require('./tasks.controller');
const { authenticate, requirePolicy } = require('../../core/auth.middleware');
const policy = require('../../shared/authorization.policy');
// Phase 0: deny-by-default — كل مسارات الوحدة تتطلب جلسة صالحة.
router.use(authenticate);

// CRM-11(أ): بوابة وحدة مهام المتابعة frmDailyTasks:View على مسارات مهام
// CRM (بلا مطالبات كتابة منفصلة في بلازور). التكليفات العامة وإشاراتي
// محروسة أصلًا بحرّاسها الخاصة من التوكن داخل المتحكم/الاستعلامات فلا
// تُقفل هنا حتى لا تُضيَّق عن بلازور.
const canViewTasks = requirePolicy(policy.crm.tasks.canView);
const canMutateTasks = requirePolicy(policy.crm.tasks.canMutate);

// ===================================
// Tasks Routes
// ===================================

// المسارات الثابتة يجب أن تسبق /:id حتى لا تُفسَّر كلمات مثل "general" كرقم مهمة.

// ملخص المهام
// GET /api/tasks/summary?assignedTo=xxx
router.get('/summary', canViewTasks, tasksController.getSummary);

// عدّاد إشاراتي (@) لشريط «مهامي» — الهوية من التوكن فقط
// GET /api/tasks/my-mentions-count
router.get('/my-mentions-count', tasksController.getMyMentionsCount);

// «إشاراتي» — تكليفات عامة ذُكر فيها موظف التوكن (الأحدث ذكرًا أولًا)
// GET /api/tasks/my-mentions
router.get('/my-mentions', tasksController.getMyMentions);

// مهام اليوم
// GET /api/tasks/today?assignedTo=xxx
router.get('/today', canViewTasks, tasksController.getToday);

// المهام المتأخرة
// GET /api/tasks/overdue?assignedTo=xxx
router.get('/overdue', canViewTasks, tasksController.getOverdue);

// التكليفات العامة - مطابقة بلازور GeneralTasks
router.get('/general', tasksController.getGeneral);
router.post('/general', tasksController.createGeneral);

// جلب كل المهام
// GET /api/tasks?assignedTo=xxx&status=xxx&priority=xxx&startDate=xxx&endDate=xxx
router.get('/', canViewTasks, tasksController.getAll);

// إنشاء مهمة جديدة
// POST /api/tasks
router.post('/', canMutateTasks, tasksController.create);

// جلب مهمة بالـ ID
// GET /api/tasks/:id
router.get('/:id', canViewTasks, tasksController.getById);

// تعديل مهمة
// PUT /api/tasks/:id
router.put('/:id', tasksController.update);

// تحديث حالة المهمة
// PUT /api/tasks/:id/status
router.put('/:id/status', canMutateTasks, tasksController.updateStatus);

// حذف مهمة
// DELETE /api/tasks/:id
router.delete('/:id', canMutateTasks, tasksController.remove);

router.post('/:id/start', tasksController.startTask);
router.post('/:id/complete', tasksController.completeTask);

// منصة التكليفات العامة — استلام/إرجاع/إلغاء موثّقة + خيط النقاش
router.post('/:id/acknowledge', tasksController.acknowledgeTask);
router.post('/:id/return', tasksController.returnTask);
router.post('/:id/cancel', tasksController.cancelTask);
router.get('/:id/comments', tasksController.getComments);
router.post('/:id/comments', tasksController.addComment);

// مجدول تذكيرات التكليفات العامة — يبدأ مع إقلاع الوحدة (مرآة
// GeneralTaskReminderService في بلازور)؛ فشله لا يُسقط الخادم أبدًا.
try {
  require('./task-reminder.scheduler').startTaskReminderScheduler();
} catch (e) {
  console.error('task reminder scheduler:', e.message);
}

module.exports = router;
