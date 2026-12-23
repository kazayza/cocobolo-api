// اختبارات Module K — تحليل ملف البصمة ونطاق المعالجة ويومها
// وقارئ/كاتب Excel. node --test modules/attendance/biometric-hr.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');

const { buildXlsx, parseXlsx, parseDelimited } = require('../../shared/hr-excel');
const {
  parseBiometricRows, parseBiometricFile, dedupeBiometricRows,
  normalizeProcessRange, computePunchRecord, coverageStatus, isOffDay,
} = require('./biometric-processing');
const policies = require('../../shared/authorization.policy');

const auth = (role, claims = []) => ({
  role, claims: new Set(claims), permissions: {},
});

test('Excel: كتابة xlsx ثم قراءته تعيد الصفوف العربية والأرقام', () => {
  const buffer = buildXlsx([
    ['BiometricCode', 'LogDate', 'LogTime'],
    [101, '2026/12/01', '08:55:00'],
    [102, '2026/12/01', '17:04:00'],
  ], { sheetName: 'BiometricImport' });
  assert.equal(buffer.subarray(0, 2).toString(), 'PK');
  const rows = parseXlsx(buffer);
  assert.deepEqual(rows[0], ['BiometricCode', 'LogDate', 'LogTime']);
  assert.deepEqual(rows[1], ['101', '2026/12/01', '08:55:00']);
});

test('استيراد بصمة xlsx بقالب الويب', () => {
  const buffer = buildXlsx([
    ['BiometricCode', 'LogDate', 'LogTime'],
    [101, '2026/12/01', '08:55:00'],
    [101, '2026/12/01', '17:04:00'],
  ]);
  const rows = parseBiometricFile(buffer, 'punches.xlsx');
  assert.deepEqual(rows, [
    { biometricCode: 101, logDate: '2026-12-01', logTime: '08:55:00' },
    { biometricCode: 101, logDate: '2026-12-01', logTime: '17:04:00' },
  ]);
});

test('استيراد CSV بعمود DateTime واحد وفاصل منقوطة', () => {
  const rows = parseBiometricFile(
    Buffer.from('Code;DateTime\n7;2026-12-02 09:10:00\n7;2026-12-02 18:00:00'),
    'punches.csv',
  );
  assert.equal(rows.length, 2);
  assert.equal(rows[0].logTime, '09:10:00');
});

test('ملف موظف واحد بعمودي Date|Time وكود محدد يفلتر غيره', () => {
  const rows = parseBiometricRows(
    [['2026/12/01', '08:00'], ['2026/12/01', '17:00']],
    { specificBiometricCode: 55 },
  );
  assert.deepEqual(rows.map((r) => r.biometricCode), [55, 55]);
  const filtered = parseBiometricRows(
    [['BiometricCode', 'LogDate', 'LogTime'], ['55', '2026/12/01', '08:00'], ['56', '2026/12/01', '08:00']],
    { specificBiometricCode: 55 },
  );
  assert.equal(filtered.length, 1);
});

test('تكرار داخل الملف يُحذف ويُعدّ متخطى', () => {
  const { unique, duplicateCount } = dedupeBiometricRows([
    { biometricCode: 1, logDate: '2026-12-01', logTime: '08:00:00' },
    { biometricCode: 1, logDate: '2026-12-01', logTime: '08:00:00' },
    { biometricCode: 1, logDate: '2026-12-01', logTime: '17:00:00' },
  ]);
  assert.equal(unique.length, 2);
  assert.equal(duplicateCount, 1);
});

test('نطاق المعالجة: تبديل المعكوس وقص المستقبل وحد ٣١ يومًا', () => {
  const today = '2026-12-22';
  assert.deepEqual(
    normalizeProcessRange('2026-12-10', '2026-12-01', today),
    { ok: true, message: '', from: '2026-12-01', to: '2026-12-10', dayCount: 10 },
  );
  const clipped = normalizeProcessRange('2026-12-20', '2027-01-05', today);
  assert.equal(clipped.ok, true);
  assert.equal(clipped.to, today);
  assert.equal(normalizeProcessRange('2027-01-01', '2027-01-02', today).ok, false);
  assert.match(normalizeProcessRange('2026-11-01', '2026-12-22', today).message, /31 يوم/);
});

test('يوم بصمة: أول دخول وآخر خروج وتأخير بلا سماح من بداية الوردية', () => {
  const record = computePunchRecord(
    ['18:05:00', '10:25:00', '13:00:00'],
    { StartTime: '10:00:00', EndTime: '18:00:00' },
  );
  assert.equal(record.timeIn, '10:25:00');
  assert.equal(record.timeOut, '18:05:00');
  assert.equal(record.lateMinutes, 25);
  assert.equal(record.earlyLeaveMinutes, 0);
  assert.equal(record.status, 'متأخر');
  assert.equal(record.totalHours, 7.67);
});

test('بصمة واحدة دخول بلا خروج والافتراضي 08:00–17:00 بلا وردية', () => {
  const record = computePunchRecord(['07:55:00'], null);
  assert.equal(record.timeOut, null);
  assert.equal(record.lateMinutes, 0);
  assert.equal(record.status, 'حاضر');
});

test('شيفت ظهرًا: بداية 12:00 تحسب التأخير منها', () => {
  const record = computePunchRecord(
    ['12:10:00', '20:00:00'],
    { StartTime: '12:00:00', EndTime: '20:00:00' },
  );
  assert.equal(record.lateMinutes, 10);
  assert.equal(record.earlyLeaveMinutes, 0);
});

test('تغطية بلا بصمة: إجازة ثم راحة ثم غياب', () => {
  // 2026-12-04 جمعة
  assert.equal(isOffDay('2026-12-04', null, null), true);
  assert.equal(coverageStatus('2026-12-04', {}), 'راحة');
  assert.equal(coverageStatus('2026-12-04', { isHoliday: true }), 'إجازة');
  assert.equal(coverageStatus('2026-12-07', {}), 'غائب'); // اثنين
  assert.equal(coverageStatus('2026-12-07', { offDay1: 1 }), 'راحة');
});

test('بوابة استيراد البصمة كبوابة صفحة الويب حرفيًا', () => {
  for (const role of ['Admin', 'HrManager', 'HRManager', 'AccountManager', 'Account']) {
    assert.equal(policies.attendance.canImportBiometric(auth(role)), true, role);
  }
  assert.equal(
    policies.attendance.canImportBiometric(auth('Sales', ['frm_ImportBiometric:View'])),
    true,
  );
  assert.equal(policies.attendance.canImportBiometric(auth('SalesManager')), false);
  assert.equal(policies.attendance.canImportBiometric(auth('Accountant')), false);
});

test('CSV مقتبس بفواصل داخلية لا ينكسر', () => {
  const rows = parseDelimited('الاسم,ملاحظة\n"أحمد, محمد","قال ""تمام"""');
  assert.deepEqual(rows[1], ['أحمد, محمد', 'قال "تمام"']);
});
