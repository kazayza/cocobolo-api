const express = require('express');
const router = express.Router();
const controller = require('./my-tasks.controller');
const { authenticate } = require('../../core/auth.middleware');

// «مهامي» الموحدة: جلسة صالحة شرط أساسي، وبوابة مصدر مهام النظام
// (frmDailyTasks:View) تُطبق داخل الاستعلام على صفوف النظام فقط
// حتى لا تُقفل التكليفات العامة عن أصحابها كما هي اليوم في
// /api/tasks/general. العزل (فرع/فريق) مفروض خادميًا بالكامل.
router.use(authenticate);

// GET /api/my-tasks?tab=all|system|general|team|branch&branchId=&search=
router.get('/', controller.getMyTasks);

module.exports = router;
