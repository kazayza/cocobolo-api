const express = require('express');
const router = express.Router();
const controller = require('./marketing.controller');
const { authenticate, requirePolicy } = require('../../core/auth.middleware');
const { misc } = require('../../shared/authorization.policy');

// لوحة التسويق المستقلة — بوابة MarketingDashboard.razor نفسها.
router.use(authenticate);
router.get('/', requirePolicy(
  misc.canViewMarketing,
  'لوحة التسويق متاحة للإدارة ومديري المبيعات والحسابات والتسويق',
), controller.getDashboard);

module.exports = router;
