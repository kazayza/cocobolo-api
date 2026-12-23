// اختبارات Module K — أوقات الشيفت الحرة واستيراد Excel
// node --test modules/employee-shifts/shifts-hr.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');

const { buildXlsx } = require('../../shared/hr-excel');
const {
  normalizeShiftType, validateShiftTimes, parseShiftImportRows,
  parseShiftImportFile, shiftTemplateRows, durationDisplay,
} = require('./shifts-hr');

test('شيفت يبدأ ظهرًا 12:00 يدخل بأوقات حرة', () => {
  const result = validateShiftTimes('12:00', '20:00');
  assert.equal(result.ok, true);
  assert.equal(result.startTime, '12:00');
  assert.equal(result.endTime, '20:00');
  assert.equal(result.isOvernight, false);
  assert.equal(result.warning, null);
});

test('وقت غير صالح أو بداية تساوي النهاية مرفوض', () => {
  assert.equal(validateShiftTimes('25:00', '20:00').ok, false);
  assert.equal(validateShiftTimes('10:00', '10:00').ok, false);
  assert.equal(validateShiftTimes('', '18:00').ok, false);
});

test('الليلي يُقبل بتحذير صريح كحد الويب لا منع مخترع', () => {
  const result = validateShiftTimes('22:00', '06:00');
  assert.equal(result.ok, true);
  assert.equal(result.isOvernight, true);
  assert.match(result.warning, /غير آمن/);
  assert.equal(durationDisplay('22:00', '06:00'), '8 ساعة');
});

test('نوع الشيفت يوحّد لإملاء الويب المخزن', () => {
  assert.equal(normalizeShiftType('صباحي'), 'صباحى');
  assert.equal(normalizeShiftType('مسائي'), 'مسائى');
  assert.equal(normalizeShiftType('صباحى'), 'صباحى');
  assert.equal(normalizeShiftType('ليلي'), null);
});

test('استيراد قالب الويب: افتراضي النوع عند غياب الوقت', () => {
  const { rows, errors, totalRows } = parseShiftImportRows([
    ['كود البصمة *', 'نوع الشيفت *', 'وقت البدء', 'وقت الانتهاء', 'تاريخ البدء *', 'تاريخ الانتهاء'],
    ['101', 'صباحى', '', '', '2026/12/01', ''],
    ['102', 'مسائى', '12:00', '20:00', '2026/12/01', '2027/03/01'],
  ]);
  assert.equal(totalRows, 2);
  assert.deepEqual(errors, []);
  assert.equal(rows[0].startTime, '10:00');
  assert.equal(rows[0].endTime, '18:00');
  assert.equal(rows[0].effectiveTo, null);
  assert.equal(rows[1].startTime, '12:00'); // ظهرًا من الاستيراد أيضًا
  assert.equal(rows[1].effectiveTo, '2027-03-01');
});

test('استيراد: أخطاء الصفوف برسائل الويب ولا تسقط الصفوف الصالحة', () => {
  const { rows, errors } = parseShiftImportRows([
    ['كود البصمة *', 'نوع الشيفت *', 'وقت البدء', 'وقت الانتهاء', 'تاريخ البدء *', 'تاريخ الانتهاء'],
    ['', 'صباحى', '10:00', '18:00', '2026/12/01', ''],
    ['abc', 'صباحى', '10:00', '18:00', '2026/12/01', ''],
    ['103', 'عمل يومى', '09:00', '17:00', '2026/12/01', ''],
    ['104', 'مسائى', '14:00', '22:00', 'غير صحيح', ''],
    ['105', 'صباحى', '10:00', '18:00', '2026/12/01', ''],
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].biometricCode, 105);
  assert.match(errors[0], /كود البصمة مطلوب/);
  assert.match(errors[1], /يجب أن يكون رقماً/);
  assert.match(errors[2], /\(صباحي\) أو \(مسائي\)/);
  assert.match(errors[3], /تاريخ البدء غير صحيح/);
});

test('قالب الاستيراد يُكتب xlsx ويُقرأ راجعًا بصفوفه', () => {
  const buffer = buildXlsx(shiftTemplateRows('2026/12/22'), { sheetName: 'قالب الاستيراد' });
  const { rows, errors } = parseShiftImportFile(buffer, 'template.xlsx');
  assert.deepEqual(errors, []);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].shiftType, 'صباحى');
  assert.equal(rows[1].shiftType, 'مسائى');
});
