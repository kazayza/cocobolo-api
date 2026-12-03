// اختبارات المرحلة ٠ — SAL-08: بوابات بتّ طلبات المواعيد وصيانة
// التسليمات بمرآة DeliveryPermissions.cs في بلازور حرفيًا.
// التشغيل: node --test modules/delivery/delivery-phase0.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

// delivery.queries لا يُستدعى منه إلا maintPerms الصافية هنا؛ تُستبدل
// قاعدة البيانات بوهمية لا تُستخدم فعليًا في هذه الاختبارات.
const dbPath = require.resolve(path.join(__dirname, '../../core/database'));
require.cache[dbPath] = {
  id: dbPath, filename: dbPath, loaded: true,
  exports: {
    sql: { Int: () => 'Int', NVarChar: () => 'NVarChar', VarChar: () => 'VarChar', Decimal: () => 'Decimal', DateTime: () => 'DateTime', Date: () => 'Date', Bit: () => 'Bit', MAX: 'MAX', ISOLATION_LEVEL: { SERIALIZABLE: 4 } },
    connectDB: async () => { throw new Error('لا قاعدة بيانات في اختبارات البوابات'); },
  },
};

const { maintPerms } = require('./delivery.queries');

const auth = (role, claims = []) => ({ role, claims: new Set(claims), username: 'u' });

test('SAL-08أ: بتّ طلبات المواعيد — Admin/GeneralManager/AccountManager فقط', () => {
  for (const role of ['Admin', 'GeneralManager', 'AccountManager']) {
    assert.equal(maintPerms.canDecideSchedule(auth(role)), true, role);
  }
  for (const role of ['Sales', 'ProductionManager', 'DeliveryOfficer', 'FactoryManager', 'Account', 'SalesManager']) {
    assert.equal(maintPerms.canDecideSchedule(auth(role)), false, role);
  }
});

test('SAL-08ب: إغلاق الصيانة بردّ نهائي/رصيد — المدير ومدير الحسابات فقط (لا مدير عام)', () => {
  assert.equal(maintPerms.canCloseByCredit(auth('Admin')), true);
  assert.equal(maintPerms.canCloseByCredit(auth('AccountManager')), true);
  for (const role of ['GeneralManager', 'ProductionManager', 'FactoryManager', 'DeliveryOfficer']) {
    assert.equal(maintPerms.canCloseByCredit(auth(role)), false, role);
  }
  // ولا حتى بمطالبة تعديل الصيانة
  assert.equal(maintPerms.canCloseByCredit(auth('User', ['frmDeliveryMaintenance:Edit'])), false);
});

test('SAL-08ب: انتقالات الصيانة — مصنع/إنتاج/مدير أو مطالبة التعديل؛ مدير الحسابات خارجها', () => {
  for (const role of ['Admin', 'ProductionManager', 'FactoryManager']) {
    assert.equal(maintPerms.canTransition(auth(role)), true, role);
  }
  assert.equal(maintPerms.canTransition(auth('User', ['frmDeliveryMaintenance:Edit'])), true);
  for (const role of ['AccountManager', 'GeneralManager', 'DeliveryOfficer']) {
    assert.equal(maintPerms.canTransition(auth(role)), false, role);
  }
});

test('SAL-08ب: الإغلاق باستبدال — الانتقالات + مدير الحسابات؛ وإعادة التصنيف بلا مدير مصنع', () => {
  assert.equal(maintPerms.canCloseByReplacement(auth('AccountManager')), true);
  assert.equal(maintPerms.canCloseByReplacement(auth('FactoryManager')), true);
  assert.equal(maintPerms.canCloseByReplacement(auth('GeneralManager')), false);

  for (const role of ['Admin', 'AccountManager', 'ProductionManager']) {
    assert.equal(maintPerms.canReclassify(auth(role)), true, role);
  }
  assert.equal(maintPerms.canReclassify(auth('FactoryManager')), false);
  assert.equal(maintPerms.canReclassify(auth('User', ['frmDeliveryMaintenance:Edit'])), false);
});

test('SAL-08ب: تكلفة الإصلاح الداخلية محجوبة عن المناديب والمبيعات دائمًا', () => {
  for (const role of ['Admin', 'AccountManager', 'ProductionManager', 'FactoryManager']) {
    assert.equal(maintPerms.canSeeRepairCost(auth(role)), true, role);
  }
  for (const role of ['DeliveryOfficer', 'Sales', 'User', 'GeneralManager']) {
    assert.equal(maintPerms.canSeeRepairCost(auth(role)), false, role);
  }
});
