const express = require('express');
const router = express.Router();
const settingsController = require('./settings.controller');
const { authenticate, requirePolicy } = require('../../core/auth.middleware');
const { settings: settingsPolicy, misc } = require('../../shared/authorization.policy');

// ===================================
// ⚙️ Settings Routes
// Phase 0: كانت الوحدة مفتوحة بالكامل — الآن جلسة + سياسات (التعديل للأدمن فقط).
// ===================================

router.use(authenticate);

const canView = requirePolicy(settingsPolicy.canView, 'غير مصرح لك بعرض الإعدادات');
const canManage = requirePolicy(settingsPolicy.canManage, 'غير مصرح لك بتعديل الإعدادات');
// بيانات الشركة — بوابة CompanyInfoPage في بلازور
// (frm_CompanyInfo) مع بقاء بوابة الأدوار القائمة حتى لا
// ينكسر أي مستهلك حالي.
const canViewCompany = requirePolicy(
  (a) => settingsPolicy.canView(a) || misc.canViewCompanyInfo(a),
  'غير مصرح لك بعرض بيانات الشركة',
);
const canEditCompany = requirePolicy(
  (a) => settingsPolicy.canManage(a) || misc.canEditCompanyInfo(a),
  'غير مصرح لك بتعديل بيانات الشركة',
);

// جلب بيانات الشركة
// GET /api/settings/company
router.get('/company', canViewCompany, settingsController.getCompanyInfo);

// تحديث بيانات الشركة
// PUT /api/settings/company
router.put('/company', canEditCompany, settingsController.updateCompanyInfo);

// جلب الإصدار الحالي
// GET /api/settings/version
router.get('/version', canView, settingsController.getVersion);

// تحديث الإصدار
// PUT /api/settings/version
router.put('/version', canManage, settingsController.updateVersion);

// تصدير الراوتر
module.exports = router;
