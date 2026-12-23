const express = require('express');
const router = express.Router();
const controller = require('./branches.controller');
const { authenticate, requirePolicy } = require('../../core/auth.middleware');
const { misc } = require('../../shared/authorization.policy');

// إدارة الفروع — Admin فقط كما في Admin/Branches ببلازور.
// قراءة الفروع النشطة للقوائم تبقى في inventory/branches.
router.use(authenticate);
router.use(requirePolicy(misc.canManageBranches, 'إدارة الفروع متاحة للإدارة فقط'));

router.get('/', controller.getBranches);
router.post('/', controller.createBranch);
router.put('/:id', controller.updateBranch);
router.put('/:id/active', controller.toggleBranch);

module.exports = router;
