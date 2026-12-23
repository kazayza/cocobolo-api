// ══════════════════════════════════════════════════════════════
// معالجة البصمة — منطق نقي (Module K)
// مرآة AttendanceService في ويب 301b3e9:
//  - تحليل صفوف الاستيراد (ParseBiometricImportRowsAsync):
//    أعمدة BiometricCode/LogDate/LogTime أو DateTime واحد،
//    وملف موظف واحد بعمودي Date|Time مع كود محدد من الشاشة.
//  - نطاق المعالجة (NormalizeProcessRange): حتى ٣١ يومًا،
//    والمستقبل يُقصّ لليوم، والفترة كلها مستقبلًا مرفوضة.
//  - يوم المعالجة (ProcessDayCoreAsync): أول بصمة دخول وآخرها
//    خروج، تأخير من بداية الوردية (افتراضي 08:00–17:00)،
//    وتغطية غياب/راحة/إجازة لمن لا بصمة له.
// حدود الويب نفسها: التجميع بيوم تقويمي، فالشيفت الليلي غير
// آمن هنا كما في الويب (بصمة خروج الفجر تقع في يوم آخر).
// ══════════════════════════════════════════════════════════════
const { parseXlsx, parseDelimited, excelSerialToDate, isExcelSerialDate } = require('../../shared/hr-excel');

const STATUS = {
  Present: 'حاضر',
  Absent: 'غائب',
  Late: 'متأخر',
  Holiday: 'إجازة',
  OffDay: 'راحة',
};

function pad2(n) { return String(n).padStart(2, '0'); }

function dateKey(date) {
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

// تحليل تاريخ وارد بأشكال ملفات البصمة: yyyy-MM-dd / yyyy/MM/dd /
// dd/MM/yyyy / رقم Excel التسلسلي. يرجع 'yyyy-MM-dd' أو null.
function parseLogDate(value) {
  if (value == null) return null;
  const text = String(value).trim();
  if (!text) return null;
  if (isExcelSerialDate(text) && !/[-/:]/.test(text)) {
    const d = excelSerialToDate(text);
    return d ? dateKey(d) : null;
  }
  let m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(text);
  if (m) return `${m[1]}-${pad2(m[2])}-${pad2(m[3])}`;
  m = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/.exec(text);
  if (m) return `${m[3]}-${pad2(m[2])}-${pad2(m[1])}`;
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? null : dateKey(parsed);
}

// تحليل وقت وارد: HH:mm[:ss] بصيغة ٢٤ أو ١٢ (AM/PM) أو كسر
// يوم Excel (0.375 = 09:00). يرجع 'HH:mm:ss' أو null.
function parseLogTime(value) {
  if (value == null) return null;
  const text = String(value).trim();
  if (!text) return null;
  const numeric = Number(text);
  if (Number.isFinite(numeric) && numeric > 0 && numeric < 1 && !text.includes(':')) {
    const totalSeconds = Math.round(numeric * 86400) % 86400;
    const h = Math.floor(totalSeconds / 3600);
    const min = Math.floor((totalSeconds % 3600) / 60);
    const sec = totalSeconds % 60;
    return `${pad2(h)}:${pad2(min)}:${pad2(sec)}`;
  }
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM|ص|م)?$/i.exec(text);
  if (!m) {
    // تاريخ ووقت معًا في خلية واحدة
    const dt = new Date(text);
    if (!Number.isNaN(dt.getTime()) && /:/.test(text)) {
      return `${pad2(dt.getUTCHours())}:${pad2(dt.getUTCMinutes())}:${pad2(dt.getUTCSeconds())}`;
    }
    return null;
  }
  let hour = Number(m[1]);
  const minute = Number(m[2]);
  const second = Number(m[3] || 0);
  const meridiem = (m[4] || '').toUpperCase();
  if (meridiem === 'PM' || meridiem === 'م') { if (hour < 12) hour += 12; }
  if (meridiem === 'AM' || meridiem === 'ص') { if (hour === 12) hour = 0; }
  if (hour > 23 || minute > 59 || second > 59) return null;
  return `${pad2(hour)}:${pad2(minute)}:${pad2(second)}`;
}

function findColumn(headers, aliases) {
  for (let i = 0; i < headers.length; i++) {
    if (aliases.some((a) => String(headers[i] || '').trim().toLowerCase() === a.toLowerCase())) {
      return i;
    }
  }
  return -1;
}

// صفوف ملف الاستيراد → [{biometricCode, logDate, logTime}]
// بنفس قواعد الويب: كود محدد من الشاشة يفلتر الصفوف لصاحبه،
// وصف بلا كود صالح يُتخطى، وملف العمودين لموظف واحد Date|Time.
function parseBiometricRows(rows, { specificBiometricCode = null } = {}) {
  const clean = (rows || []).filter((r) => Array.isArray(r) && r.some((c) => String(c ?? '').trim() !== ''));
  if (clean.length === 0) return [];
  const headerCells = clean[0].map((c) => String(c ?? '').trim());
  const hasHeader = headerCells.some((c) => ['biometriccode', 'code', 'datetime', 'logdate']
    .includes(c.toLowerCase()));
  const codeIndex = hasHeader ? findColumn(headerCells, ['BiometricCode', 'Code', 'EmployeeCode', 'UserId']) : 0;
  const dateIndex = hasHeader ? findColumn(headerCells, ['LogDate', 'Date']) : 1;
  const timeIndex = hasHeader ? findColumn(headerCells, ['LogTime', 'Time']) : 2;
  const dateTimeIndex = hasHeader ? findColumn(headerCells, ['DateTime', 'Timestamp', 'LogDateTime']) : -1;

  const parsed = [];
  for (const cells of clean.slice(hasHeader ? 1 : 0)) {
    const row = parseBiometricRow(cells, {
      codeIndex, dateIndex, timeIndex, dateTimeIndex, specificBiometricCode,
    });
    if (row) parsed.push(row);
  }
  return parsed;
}

function parseBiometricRow(cells, { codeIndex, dateIndex, timeIndex, dateTimeIndex, specificBiometricCode }) {
  if (!cells || cells.length === 0) return null;
  let biometricCode = null;
  const rawCode = codeIndex >= 0 && codeIndex < cells.length
    ? Number(String(cells[codeIndex]).trim()) : NaN;
  if (Number.isInteger(rawCode) && rawCode > 0) biometricCode = rawCode;
  else if (specificBiometricCode) biometricCode = Number(specificBiometricCode);
  else return null;
  if (specificBiometricCode && biometricCode !== Number(specificBiometricCode)) return null;

  if (dateTimeIndex >= 0 && dateTimeIndex < cells.length) {
    const logDate = parseLogDate(cells[dateTimeIndex]);
    const logTime = parseLogTime(cells[dateTimeIndex])
      || (isExcelSerialDate(cells[dateTimeIndex])
        ? parseLogTime(String(Number(cells[dateTimeIndex]) % 1)) : null);
    if (!logDate || !logTime) return null;
    return { biometricCode, logDate, logTime };
  }

  let actualDateIndex = dateIndex;
  let actualTimeIndex = timeIndex;
  if (specificBiometricCode && cells.length === 2) {
    actualDateIndex = 0;
    actualTimeIndex = 1;
  }
  if (actualDateIndex < 0 || actualDateIndex >= cells.length) return null;
  if (actualTimeIndex < 0 || actualTimeIndex >= cells.length) return null;
  const logDate = parseLogDate(cells[actualDateIndex]);
  const logTime = parseLogTime(cells[actualTimeIndex]);
  if (!logDate || !logTime) return null;
  return { biometricCode, logDate, logTime };
}

// ملف وارد (xlsx/xls/csv/txt) → صفوف بصمة. xls القديم (BIFF)
// لا يقرأه الويب فعليًا إلا عبر ClosedXML الذي يرفضه أيضًا —
// رسالة صريحة بدل فشل غامض.
function parseBiometricFile(buffer, fileName, options = {}) {
  const ext = String(fileName || '').toLowerCase().split('.').pop();
  if (ext === 'xlsx') return parseBiometricRows(parseXlsx(buffer), options);
  if (ext === 'csv' || ext === 'txt') {
    return parseBiometricRows(parseDelimited(buffer.toString('utf8')), options);
  }
  if (ext === 'xls') {
    throw new Error('صيغة xls القديمة غير مدعومة؛ احفظ الملف بصيغة xlsx أو csv');
  }
  throw new Error('نوع الملف غير مدعوم. استخدم xlsx أو csv أو txt');
}

// إزالة تكرار داخل الملف نفسه (كود+تاريخ+وقت) كما في الويب.
function dedupeBiometricRows(rows) {
  const seen = new Set();
  const unique = [];
  for (const row of rows || []) {
    const key = `${row.biometricCode}|${row.logDate}|${row.logTime}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(row);
  }
  return { unique, duplicateCount: (rows || []).length - unique.length };
}

// نطاق معالجة: مرآة NormalizeProcessRange (تبديل المعكوس، قصّ
// المستقبل لليوم، حد ٣١ يومًا). today بصيغة yyyy-MM-dd.
function normalizeProcessRange(from, to, today) {
  let start = parseLogDate(from);
  let end = parseLogDate(to);
  if (!start || !end) return { ok: false, message: 'تاريخا الفترة مطلوبان بصيغة صحيحة.' };
  if (end < start) [start, end] = [end, start];
  if (start > today) return { ok: false, message: 'الفترة كلها في المستقبل.' };
  if (end > today) end = today;
  const dayCount = Math.round(
    (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000,
  ) + 1;
  if (dayCount > 31) {
    return { ok: false, message: 'الحد 31 يوم في المرة الواحدة. قسّم الفترة أو اختار شهر واحد.', from: start, to: end, dayCount };
  }
  return { ok: true, message: '', from: start, to: end, dayCount };
}

function eachDate(from, to) {
  const dates = [];
  const cursor = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  while (cursor <= end) {
    dates.push(dateKey(cursor));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return dates;
}

function timeToMinutes(time) {
  const parsed = parseLogTime(time);
  if (!parsed) return null;
  const [h, m] = parsed.split(':').map(Number);
  return h * 60 + m;
}

// يوم راحة الموظف: OffDay1/OffDay2 من الوردية، وغيابهما يعني
// الجمعة والسبت (IsEmployeeOffDay). الترقيم .NET = JS getDay.
function isOffDay(dateText, offDay1, offDay2) {
  const offDays = [];
  if (offDay1 != null) offDays.push(Number(offDay1));
  if (offDay2 != null) offDays.push(Number(offDay2));
  if (offDays.length === 0) offDays.push(5, 6);
  const day = new Date(`${dateText}T00:00:00Z`).getUTCDay();
  return offDays.includes(day);
}

// حساب سجل حضور من بصمات يوم واحد وورديته: أول بصمة دخول
// وآخرها خروج (بصمة واحدة = دخول بلا خروج)، تأخير بلا سماح،
// وخروج مبكر من نهاية الوردية. الافتراضي 08:00–17:00 بلا وردية.
function computePunchRecord(logTimes, shift = null) {
  const times = (logTimes || []).map(parseLogTime).filter(Boolean).sort();
  if (times.length === 0) return null;
  const timeIn = times[0];
  const timeOut = times.length > 1 ? times[times.length - 1] : null;
  const expectedIn = parseLogTime(shift?.StartTime ?? shift?.startTime) || '08:00:00';
  const expectedOut = parseLogTime(shift?.EndTime ?? shift?.endTime) || '17:00:00';
  const lateMinutes = Math.max(0, timeToMinutes(timeIn) - timeToMinutes(expectedIn));
  const earlyLeaveMinutes = timeOut
    ? Math.max(0, timeToMinutes(expectedOut) - timeToMinutes(timeOut)) : 0;
  let totalHours = null;
  if (timeOut) {
    let duration = timeToMinutes(timeOut) - timeToMinutes(timeIn);
    if (duration < 0) duration += 24 * 60;
    totalHours = Math.round((duration / 60) * 100) / 100;
  }
  return {
    timeIn,
    timeOut,
    totalHours,
    lateMinutes,
    earlyLeaveMinutes,
    status: lateMinutes > 0 ? STATUS.Late : STATUS.Present,
  };
}

// حالة تغطية من لا بصمة له: إجازة رسمية ثم راحة أسبوعية ثم غياب.
function coverageStatus(dateText, { isHoliday = false, offDay1 = null, offDay2 = null } = {}) {
  if (isHoliday) return STATUS.Holiday;
  if (isOffDay(dateText, offDay1, offDay2)) return STATUS.OffDay;
  return STATUS.Absent;
}

module.exports = {
  STATUS,
  parseLogDate,
  parseLogTime,
  parseBiometricRows,
  parseBiometricFile,
  dedupeBiometricRows,
  normalizeProcessRange,
  eachDate,
  isOffDay,
  computePunchRecord,
  coverageStatus,
};
