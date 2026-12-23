const express = require('express');
const router = express.Router();
const controller = require('./crm-reports.controller');
const { authenticate, requirePolicy } = require('../../core/auth.middleware');
const policy = require('../../shared/authorization.policy');

// Module J — تكافؤ موبايل لما هو مبني في ويب CRM (301b3e9):
// التقارير الاثنا عشر وفهرسها، تقويمي، سجل التواصلات العام،
// وملف العميل الموحد. كل المسارات بجلسة وبوابة بلازور نفسها.
router.use(authenticate);

const canViewReports = requirePolicy(
  policy.crm.reports.canView,
  'تقارير CRM متاحة لمدراء المبيعات أو حامل صلاحية لوحة CRM',
);
const canViewLog = requirePolicy(
  policy.crm.interactions.canViewLog,
  'سجل التواصلات متاح لمدراء المبيعات أو حامل صلاحية السجل',
);
const canViewClientFile = requirePolicy(
  policy.crm.clientFile.canView,
  'ملف العميل متاح لحامل صلاحية بطاقة العميل أو قائمة العملاء',
);

// تقارير CRM الاثنا عشر
router.get('/reports', canViewReports, controller.getReportsIndex);
router.get('/reports/:key', canViewReports, controller.getReport);

// تقويمي (مهامي وجدولي اليومي) — أي مستخدم مسجل، والنطاق داخل
// المتحكم: غير Admin/SalesManager جدوله هو حصرًا.
router.get('/calendar', controller.getCalendar);

// سجل التواصلات العام
router.get('/interactions/log', canViewLog, controller.getInteractionLog);
router.get('/interactions/log/options', canViewLog, controller.getInteractionFilterOptions);

// ملف العميل الموحد
router.get('/customers/search', canViewClientFile, controller.searchCustomers);
router.get('/customers/:partyId', canViewClientFile, controller.getClientFile);

module.exports = router;
