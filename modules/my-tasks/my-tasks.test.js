// اختبارات منطق النطاق النقي فقط (بلا قاعدة بيانات):
//   node --test modules/my-tasks/my-tasks.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseTab,
  resolveBranchScope,
  isOpenStatus,
  refForTask,
  sourceTypeForTask,
  materialVisibility,
  sourceTabMatch,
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
      canBranch: true,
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

test('موظف عادي: لا تبويب فرع ولا مهام زملاء وbranchId يُتجاهل', () => {
  const scope = resolveBranchScope({
    ownBranchId: 5, requestedBranchId: 6,
  });
  assert.deepEqual(scope.allowedBranchIds, []);
  assert.equal(scope.filterBranchId, null);
  assert.equal(scope.scopeBranchId, null);
  assert.equal(scope.canBranch, false);
});

test('مدير فرع فعلي وأدمن: canBranch فقط لهما', () => {
  assert.equal(
    resolveBranchScope({ managedBranchIds: [3] }).canBranch, true,
  );
  assert.equal(
    resolveBranchScope({ canSeeAllBranches: true }).canBranch, true,
  );
  assert.equal(resolveBranchScope({ ownBranchId: 3 }).canBranch, false);
});

test('بلا فرع ولا إدارة: نطاق فرع فارغ لا كل الفروع', () => {
  const scope = resolveBranchScope({ requestedBranchId: 1 });
  assert.deepEqual(scope.allowedBranchIds, []);
  assert.equal(scope.scopeBranchId, null);
  assert.equal(scope.canBranch, false);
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

test('sourceTypeForTask: نوع واضح لكل مصدر', () => {
  assert.equal(sourceTypeForTask({ source: 'general' }), 'generalTask');
  assert.equal(
    sourceTypeForTask({ source: 'system', linkedEntityType: 'JobOrder' }),
    'jobOrder',
  );
  assert.equal(
    sourceTypeForTask({ source: 'system', opportunityId: 3 }),
    'opportunity',
  );
  assert.equal(sourceTypeForTask({ source: 'system' }), 'crmTask');
});

test('materialVisibility: قاعدة الخامات بالدور وحده', () => {
  assert.deepEqual(materialVisibility({ isFactory: true }),
    { purchase: true, issue: true });
  assert.deepEqual(materialVisibility({ isStorekeeper: true }),
    { purchase: false, issue: true });
  assert.deepEqual(materialVisibility({ isAccountant: true }),
    { purchase: true, issue: true });
  // مبيعات/معرض: لا شيء، ولو مدير فرع أو مدير مباشر (لا مدخل لهما هنا).
  assert.deepEqual(materialVisibility({}),
    { purchase: false, issue: false });
});

test('sourceTabMatch: دوري لي، وفريقي وفرعي بالنطاق فقط', () => {
  const ctx = {
    employeeId: 1, canTeam: true, teamIds: [2],
    branchScope: { canBranch: true, filterBranchId: null, allowedBranchIds: [3] },
  };
  const role = { roleMine: true, assignees: [], assigneeBranchIds: [] };
  assert.equal(sourceTabMatch(role, 'all', ctx), true);
  assert.equal(sourceTabMatch(role, 'general', ctx), false);
  const team = { assignees: [{ id: 2 }], assigneeBranchIds: [9] };
  assert.equal(sourceTabMatch(team, 'team', ctx), true);
  assert.equal(sourceTabMatch(team, 'branch', ctx), false);
  const branch = { assignees: [{ id: 7 }], assigneeBranchIds: [3] };
  assert.equal(sourceTabMatch(branch, 'branch', ctx), true);
  assert.equal(sourceTabMatch(branch, 'all', ctx), false);
});

test('sourceTabMatch: mineOnly لصاحبه في الكل/النظام فقط لا فريق ولا فرع', () => {
  const ctx = {
    employeeId: 2, canTeam: true, teamIds: [2],
    branchScope: { canBranch: true, filterBranchId: null, allowedBranchIds: [3] },
  };
  const own = {
    mineOnly: true, roleMine: true,
    assignees: [{ id: 2 }], assigneeBranchIds: [3],
  };
  assert.equal(sourceTabMatch(own, 'all', ctx), true);
  assert.equal(sourceTabMatch(own, 'system', ctx), true);
  assert.equal(sourceTabMatch(own, 'team', ctx), false);
  assert.equal(sourceTabMatch(own, 'branch', ctx), false);
  const other = { ...own, roleMine: false, assignees: [{ id: 9 }] };
  assert.equal(sourceTabMatch(other, 'all', ctx), false);
});
