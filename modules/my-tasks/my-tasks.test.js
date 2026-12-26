// اختبارات منطق النطاق النقي فقط (بلا قاعدة بيانات):
//   node --test modules/my-tasks/my-tasks.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseTab,
  resolveBranchScope,
  isOpenStatus,
  refForTask,
} = require('./my-tasks.scope');

test('parseTab: الافتراضي all والقيم الغريبة مرفوضة', () => {
  assert.equal(parseTab(undefined), 'all');
  assert.equal(parseTab(' Branch '), 'branch');
  assert.equal(parseTab('everything'), null);
});

test('أدمن/مدير عام: كل الفروع، وbranchId فلتر اختياري', () => {
  assert.deepEqual(
    resolveBranchScope({ canSeeAllBranches: true, ownBranchId: 2 }),
    {
      allowedBranchIds: null,
      filterBranchId: null,
      scopeBranchId: null,
      isBranchManager: false,
    },
  );
  const filtered = resolveBranchScope({
    canSeeAllBranches: true, requestedBranchId: 7,
  });
  assert.equal(filtered.filterBranchId, 7);
  assert.equal(filtered.scopeBranchId, 7);
});

test('مدير الفرع: branchId غريب لا يوسّع نطاقه أبدًا', () => {
  const scope = resolveBranchScope({
    canSeeAllBranches: false,
    managedBranchIds: [3],
    ownBranchId: 9,
    requestedBranchId: 9,
  });
  assert.deepEqual(scope.allowedBranchIds, [3]);
  assert.equal(scope.filterBranchId, null);
  assert.equal(scope.scopeBranchId, 3);
  assert.equal(scope.isBranchManager, true);
});

test('مدير عدة فروع: الفلتر داخل فروعه فقط', () => {
  const inside = resolveBranchScope({
    managedBranchIds: [3, 4], requestedBranchId: 4,
  });
  assert.deepEqual(inside.allowedBranchIds, [3, 4]);
  assert.equal(inside.filterBranchId, 4);
  const outside = resolveBranchScope({
    managedBranchIds: [3, 4], requestedBranchId: 8,
  });
  assert.deepEqual(outside.allowedBranchIds, [3, 4]);
  assert.equal(outside.filterBranchId, null);
  assert.equal(outside.scopeBranchId, null);
});

test('موظف عادي: فرعه فقط وbranchId يُتجاهل', () => {
  const scope = resolveBranchScope({
    ownBranchId: 5, requestedBranchId: 6,
  });
  assert.deepEqual(scope.allowedBranchIds, [5]);
  assert.equal(scope.filterBranchId, null);
  assert.equal(scope.scopeBranchId, 5);
});

test('بلا فرع ولا إدارة: نطاق فرع فارغ لا كل الفروع', () => {
  const scope = resolveBranchScope({ requestedBranchId: 1 });
  assert.deepEqual(scope.allowedBranchIds, []);
  assert.equal(scope.scopeBranchId, null);
});

test('isOpenStatus: المكتملة والملغية فقط مغلقتان', () => {
  assert.equal(isOpenStatus('Pending'), true);
  assert.equal(isOpenStatus('In Progress'), true);
  assert.equal(isOpenStatus('Completed'), false);
  assert.equal(isOpenStatus('cancelled'), false);
  assert.equal(isOpenStatus(null), true);
});

test('refForTask: العام لتفاصيله والنظام لمستنده', () => {
  assert.deepEqual(
    refForTask({ source: 'general', id: 10, opportunityId: 3 }),
    { refType: 'generalTask', refId: 10, route: 'general-task-details' },
  );
  assert.deepEqual(
    refForTask({ source: 'system', id: 11, opportunityId: 3, leadId: 4 }),
    { refType: 'opportunity', refId: 3, route: 'opportunity-details' },
  );
  assert.deepEqual(
    refForTask({ source: 'system', id: 12 }),
    { refType: 'task', refId: 12, route: 'task-details' },
  );
});
