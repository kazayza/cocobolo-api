// MODULE I — مسارات مركز تقارير المصنع ولوحة متابعة التصنيع
// وإدارة المراحل. كلها مصادق عليها، والبوابات داخل المتحكم.

const express = require('express');
const { authenticate } = require('../../core/auth.middleware');
const controller = require('./factory-reports.controller');

const router = express.Router();

router.use(authenticate);

router.get('/center', controller.getCenter);
router.get('/center/export', controller.exportReport);
router.get('/production-dashboard', controller.getProductionDashboard);
router.get('/stage-management', controller.getStageManagement);
router.put('/stage-management/:id', controller.putStageSetting);

module.exports = router;
