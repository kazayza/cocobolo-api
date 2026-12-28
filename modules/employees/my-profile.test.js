// اختبارات ملف الموظف الشخصي — بلا قاعدة بيانات.
// التشغيل: node --test modules/employees/my-profile.test.js
process.env.AUTH_JWT_SECRET = 'x'.repeat(40);

const { test } = require('node:test');
const assert = require('node:assert/strict');

// تعطيل قاعدة البيانات قبل تحميل الوحدة
const dbPath = require.resolve('../../core/database');
require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  exports: {
    sql: {},
    connectDB: async () => { throw new Error('قاعدة البيانات معطلة في الاختبارات'); },
  },
};

const { _test } = require('./my-profile');

test('الرقم القومي مقنّع دائمًا ولا يخرج كاملًا', () => {
  const full = '29001011234567';
  const masked = _test.maskNationalId(full);
  assert.equal(masked, '2*********4567');
  assert.equal(masked.length, full.length);
  assert.ok(!masked.includes(full.slice(1, 10)));
  assert.equal(_test.maskNationalId(null), null);
  assert.equal(_test.maskNationalId(''), null);
  assert.equal(_test.maskNationalId('123'), '***');
  assert.equal(_test.maskNationalId('12345'), '*****');
  assert.equal(_test.maskNationalId('123456'), '1*3456');
});

test('معرف موظف آخر في الطلب يُرفض، وغيابه أو مساواته للذات يمر', () => {
  assert.equal(_test.requestedOtherEmployeeId({ query: {} }, 7), false);
  assert.equal(_test.requestedOtherEmployeeId({ query: { employeeId: '7' } }, 7), false);
  assert.equal(_test.requestedOtherEmployeeId({ query: { employeeId: '8' } }, 7), true);
  assert.equal(_test.requestedOtherEmployeeId({ query: { employeeId: 'abc' } }, 7), true);
  assert.equal(_test.requestedOtherEmployeeId({ query: {}, body: { employeeId: 9 } }, 7), true);
  assert.equal(_test.requestedOtherEmployeeId({}, 7), false);
});

test('الرواتب الظاهرة معتمدة/مدفوعة فقط، لا مسودات ولا قيد مراجعة', () => {
  const rows = [
    { PayrollID: 1, PaymentStatus: 'معتمد' },
    { PayrollID: 2, PaymentStatus: 'مدفوع' },
    { PayrollID: 3, PaymentStatus: 'قيد المراجعة' },
    { PayrollID: 4, PaymentStatus: 'غير مدفوع' },
    { PayrollID: 5, PaymentStatus: 'مرفوض' },
    { PayrollID: 6, PaymentStatus: 'ملغي' },
    { PayrollID: 7, PaymentStatus: null },
  ];
  assert.deepEqual(
    _test.filterVisibleSalaries(rows).map((r) => r.PayrollID),
    [1, 2],
  );
  assert.equal(_test.isVisibleSalaryStatus(' معتمد '), true);
  assert.equal(_test.isVisibleSalaryStatus('Approved'), false);
});

test('حالة طلب الأذونات القديم بلا حالة تُستنتج من المعتمِد', () => {
  assert.equal(_test.inferRequestStatus({ Status: 'Pending' }), 'Pending');
  assert.equal(_test.inferRequestStatus({ Status: null, ApprovedBy: 'مدير' }), 'Approved');
  assert.equal(_test.inferRequestStatus({ Status: null, ApprovedBy: null }), 'Pending');
  assert.equal(_test.inferRequestStatus({ Status: 'Rejected', ApprovedBy: 'مدير' }), 'Rejected');
});
