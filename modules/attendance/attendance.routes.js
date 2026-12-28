const express = require('express');
const router = express.Router();
const multer = require('multer');
const attendanceController = require('./attendance.controller');
const { authenticate, requirePolicy } = require('../../core/auth.middleware');
const { attendance: attendancePolicy } = require('../../shared/authorization.policy');

// رفع ملف بصمة: ذاكرة فقط، حد الويب نفسه 10MB
const uploadBiometric = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});
const canImportBiometric = requirePolicy(
  attendancePolicy.canImportBiometric, 'ليس لديك صلاحية استيراد ملفات البصمة',
);
const canViewMonthlyReport = requirePolicy(
  attendancePolicy.canViewMonthlyReport, 'غير مصرح لك بعرض تقرير الحضور الشهري',
);
// Phase 0: deny-by-default — كل مسارات الوحدة تتطلب جلسة صالحة.
router.use(authenticate);

// ===================================
// ⏰ Attendance Routes
// ===================================

// ✅ تسجيل الحضور والانصراف (جديد)
router.post('/check-in', attendanceController.checkIn);
router.post('/check-out', attendanceController.checkOut);
router.get('/status/:userId', attendanceController.getStatus);
router.get('/statistics/:userId', attendanceController.getStatistics); 
router.get('/report', attendanceController.getReport); 

// التقارير (قديم)
router.get('/summary', attendanceController.getMonthlySummary);
router.get('/calendar', attendanceController.getCalendar);
router.get('/by-date', attendanceController.getByDate);
// عرض الاستثناءات
// GET /api/attendance/exemptions-list
router.get('/exemptions-list', attendanceController.getExemptionsList);
router.get('/employee/:biometricCode', attendanceController.getByEmployee);
router.get('/biometric/:biometricCode', attendanceController.getBiometricLogs);
router.get('/exemptions/:biometricCode', attendanceController.getExemptions);

router.post('/exemptions', attendanceController.createExemption);
// تعديل طلب قائم — نفس بوابات الإنشاء داخل المتحكم
router.put('/exemptions/:id', attendanceController.updateExemption);
// اعتماد / رفض استثناء (مديرو الإعفاءات فقط — الحارس داخل المتحكم)
// POST /api/attendance/exemptions/:id/approve | /reject
router.post('/exemptions/:id/approve', attendanceController.approveExemption);
router.post('/exemptions/:id/reject', attendanceController.rejectExemption);
// حذف استثناء
// DELETE /api/attendance/exemptions/:id
router.delete('/exemptions/:id', attendanceController.removeExemption);

// الحضور اليدوي للمعفيين من البصمة
// GET /api/attendance/manual?month=YYYY-MM
router.get('/manual', attendanceController.getManualAttendance);
// POST /api/attendance/manual (بوابة كتابة داخل المتحكم)
router.post('/manual', attendanceController.saveManualAttendance);

// سجلات البصمة الخام
// GET /api/attendance/raw-logs
router.get('/raw-logs', attendanceController.getRawLogs);
// الحضور اليدوي اليومي
router.get('/manual-daily/record', attendanceController.getManualRecord);
router.get('/manual-daily/day', attendanceController.getManualDay);
router.post('/manual-daily', attendanceController.createManualDaily);
router.put('/manual-daily/:id', attendanceController.updateManualDaily);
router.delete('/manual-daily/:id', attendanceController.deleteManualDaily);

// Module K — معالجة البصمة (استيراد/قالب/معاينة/تشغيل) ببوابة
// BiometricImportPage في الويب، والتقرير الشهري وتصديره،
// وشاشتا الذات «حضوري» و«إعفاءاتي» (الهوية من التوكن فقط).
router.post('/biometric/import', canImportBiometric, uploadBiometric.single('file'), attendanceController.importBiometric);
router.get('/biometric/template', canImportBiometric, attendanceController.biometricTemplate);
router.post('/biometric/preview', canImportBiometric, attendanceController.previewBiometricProcess);
router.post('/biometric/process', canImportBiometric, attendanceController.processBiometric);
router.get('/monthly-report', canViewMonthlyReport, attendanceController.getMonthlyReport);
router.get('/monthly-report/export', canViewMonthlyReport, attendanceController.exportMonthlyReport);
router.get('/my', attendanceController.getMyAttendance);
router.get('/my-exemptions', attendanceController.getMyExemptions);

module.exports = router;