// اختبارات بوابة صلاحيات العمولات على الخادم — بلا أي قاعدة بيانات.
// السياسة في shared/authorization.policy.js (commissions) والبوابة
// requirePolicy في commissions.routes.js، بمرآة نمط expenses/parties:
// العرض frm_Commissions:View، الإضافة :Add، الاعتماد :Edit،
// الحذف :Delete، وAdmin بديلًا. بلازور لا يعرّف إلا :View
// (SidebarNav.razor:430) ولا مطالبة اعتماد مستقلة.
// التشغيل: node --test modules/commissions/commissions.test.js
process.env.AUTH_JWT_SECRET = 'test-secret-at-least-32-characters-long';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { commissions } = require('../../shared/authorization.policy');
const router = require('./commissions.routes');

const auth = (role, claims = []) => ({ username: 'u', role, claims: new Set(claims) });
const NONE = auth('Sales');
const VIEW = auth('Sales', ['frm_Commissions:View']);
const ADD = auth('Sales', ['frm_Commissions:Add']);
const EDIT = auth('Sales', ['frm_Commissions:Edit']);
const DELETE = auth('Sales', ['frm_Commissions:Delete']);
const ADMIN = auth('Admin');

// بوابة كل مسار كما سُجّلت فعليًا في الراوتر (أول معالج قبل المتحكم).
function gateFor(method, path) {
  const layer = router.stack.find((l) => l.route
    && l.route.path === path && l.route.methods[method]);
  assert.ok(layer, `route ${method} ${path} exists`);
  assert.equal(layer.route.stack.length, 2, `${method} ${path}: gate + controller`);
  return layer.route.stack[0].handle;
}

function runGate(gate, reqAuth) {
  let status = null; let body = null; let passed = false;
  const res = {
    status(code) { status = code; return this; },
    json(payload) { body = payload; return this; },
  };
  gate({ auth: reqAuth }, res, () => { passed = true; });
  return { passed, status, body };
}

const READS = [
  ['get', '/summary/monthly'],
  ['get', '/summary/employee/:employeeId'],
  ['get', '/'],
];
const MUTATIONS = [
  ['post', '/', ADD],
  ['put', '/approve/monthly', EDIT],
  ['put', '/:id/approve', EDIT],
  ['delete', '/:id', DELETE],
];

test('السياسة: Admin أو المطالبة نفسها فقط، ولا مطالبة تعوّض أخرى', () => {
  for (const [fn, holder] of [
    [commissions.canView, VIEW], [commissions.canAdd, ADD],
    [commissions.canEdit, EDIT], [commissions.canDelete, DELETE],
  ]) {
    assert.equal(fn(ADMIN), true);
    assert.equal(fn(holder), true);
    assert.equal(fn(NONE), false);
    assert.equal(fn(undefined), false);
  }
  assert.equal(commissions.canView(ADD), false);
  assert.equal(commissions.canAdd(VIEW), false);
  assert.equal(commissions.canEdit(VIEW), false);
  assert.equal(commissions.canEdit(DELETE), false);
  assert.equal(commissions.canDelete(EDIT), false);
});

test('بلا صلاحية: كل المسارات تُرفض 403 ولا تصل إلى المتحكم', () => {
  for (const [method, path] of [...READS, ...MUTATIONS.map(([m, p]) => [m, p])]) {
    const r = runGate(gateFor(method, path), NONE);
    assert.equal(r.passed, false, `${method} ${path}`);
    assert.equal(r.status, 403, `${method} ${path}`);
    assert.equal(r.body.success, false, `${method} ${path}`);
  }
});

test('View فقط: يقرأ الكل ولا يكتب شيئًا', () => {
  for (const [method, path] of READS) {
    assert.equal(runGate(gateFor(method, path), VIEW).passed, true, `${method} ${path}`);
  }
  for (const [method, path] of MUTATIONS) {
    const r = runGate(gateFor(method, path), VIEW);
    assert.equal(r.passed, false, `${method} ${path}`);
    assert.equal(r.status, 403, `${method} ${path}`);
  }
});

test('كل كتابة بمطالبتها: Add للإنشاء وEdit للاعتماد وDelete للحذف', () => {
  for (const [method, path, holder] of MUTATIONS) {
    assert.equal(runGate(gateFor(method, path), holder).passed, true, `${method} ${path}`);
  }
  // Edit لا ينشئ ولا يحذف، وAdd/Delete لا يعتمدان.
  assert.equal(runGate(gateFor('post', '/'), EDIT).status, 403);
  assert.equal(runGate(gateFor('delete', '/:id'), EDIT).status, 403);
  assert.equal(runGate(gateFor('put', '/:id/approve'), ADD).status, 403);
  assert.equal(runGate(gateFor('put', '/approve/monthly'), DELETE).status, 403);
});

test('Admin يمر من كل البوابات بلا مطالبات (اصطلاح ملف السياسات)', () => {
  for (const [method, path] of [...READS, ...MUTATIONS.map(([m, p]) => [m, p])]) {
    assert.equal(runGate(gateFor(method, path), ADMIN).passed, true, `${method} ${path}`);
  }
});
