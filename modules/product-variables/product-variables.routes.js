const express = require('express');
const router = express.Router();
const controller = require('./product-variables.controller');
const { authenticate, requirePolicy } = require('../../core/auth.middleware');
const { misc } = require('../../shared/authorization.policy');

// إدارة متغيرات المنتج — Admin/ProductVariables في بلازور.
router.use(authenticate);
router.use(requirePolicy(
  misc.canManageProductVariables,
  'إدارة متغيرات المنتج متاحة للإدارة والمصنع أو حامل صلاحية تعديل المنتجات',
));

router.get('/lists', controller.getLists);
router.post('/lists', controller.addList);
router.put('/lists/:id', controller.renameList);
router.delete('/lists/:id', controller.removeList);
router.post('/lists/:listId/options', controller.addOption);
router.put('/options/:id', controller.renameOption);
router.delete('/options/:id', controller.removeOption);

module.exports = router;
