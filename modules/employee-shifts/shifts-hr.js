// ══════════════════════════════════════════════════════════════
// الشيفتات — منطق نقي (Module K): أوقات حرة واستيراد Excel
// الويب اليوم: بطاقتا صباحى 10:00–18:00 ومسائى 14:00–22:00
// وحقلا الوقت للقراءة فقط، فشيفت يبدأ ظهرًا (12:00) لا يُدخل
// من الشاشة — عيب شاشة لا قاعدة عمل، والخدمة تقبل أي وقتين.
// هنا الأوقات حرة (الظهر يدخل)، والنوع يبقى بمفردات الويب
// (صباحى/مسائى/عمل يومى) وقيمه الافتراضية عند غياب الوقت.
// حد الويب نفسه محفوظ وموثق: الشيفت الليلي (نهاية قبل البداية)
// يُقبل تخزينًا كما في خدمة الويب واستيراده، لكنه غير آمن في
// الحضور/الرواتب لأن التجميع بيوم تقويمي — يُعلَّم بتحذير صريح
// ولا يُخترع منع لم يقرره المالك.
// ══════════════════════════════════════════════════════════════
const { parseXlsx, parseDelimited } = require('../../shared/hr-excel');
const { parseLogDate, parseLogTime } = require('../attendance/biometric-processing');

const SHIFT_TYPES = {
  Morning: 'صباحى',
  Evening: 'مسائى',
  DailyWork: 'عمل يومى',
};
const DEFAULT_START = { 'صباحى': '10:00', 'مسائى': '14:00', 'عمل يومى': '09:00' };
const DEFAULT_END = { 'صباحى': '18:00', 'مسائى': '22:00', 'عمل يومى': '17:00' };
const OVERNIGHT_WARNING = 'تنبيه: شيفت ليلي (النهاية قبل البداية) غير آمن في حساب الحضور والرواتب الحالي لأنه يجمع البصمات بيوم تقويمي، كما في الويب.';

// توحيد نوع وارد: صيغتا الياء والألف المقصورة مقبولتان في
// الإدخال، والمخزن دائمًا إملاء الويب (صباحى/مسائى).
function normalizeShiftType(value) {
  const text = String(value || '').trim();
  if (text === 'صباحى' || text === 'صباحي') return SHIFT_TYPES.Morning;
  if (text === 'مسائى' || text === 'مسائي') return SHIFT_TYPES.Evening;
  if (text === 'عمل يومى' || text === 'عمل يومي') return SHIFT_TYPES.DailyWork;
  return null;
}

// تحقق وقت حر: HH:mm صالحة (12:00 ظهرًا تدخل)، وبداية لا تساوي
// النهاية. يرجع {ok, startTime, endTime, isOvernight, warning}
// أو {ok:false, message}.
function validateShiftTimes(startTime, endTime) {
  const start = parseLogTime(startTime);
  const end = parseLogTime(endTime);
  if (!start || !end) {
    return { ok: false, message: 'وقتا بدء الشيفت وانتهائه مطلوبان بصيغة HH:mm صحيحة.' };
  }
  const startHHmm = start.slice(0, 5);
  const endHHmm = end.slice(0, 5);
  if (startHHmm === endHHmm) {
    return { ok: false, message: 'وقت انتهاء الشيفت لا يساوي وقت بدئه.' };
  }
  const isOvernight = endHHmm < startHHmm;
  return {
    ok: true,
    startTime: startHHmm,
    endTime: endHHmm,
    isOvernight,
    warning: isOvernight ? OVERNIGHT_WARNING : null,
  };
}

// صفوف استيراد الشيفتات بترتيب قالب الويب الحرفي:
// كود البصمة | نوع الشيفت | وقت البدء | وقت الانتهاء |
// تاريخ البدء | تاريخ الانتهاء (اختياري). الوقت الغائب يأخذ
// افتراضي النوع، والنوع صباحى/مسائى فقط كما في استيراد الويب.
function parseShiftImportRows(rows) {
  const clean = (rows || []).filter(
    (r) => Array.isArray(r) && r.some((c) => String(c ?? '').trim() !== ''),
  );
  const parsed = [];
  const errors = [];
  if (clean.length < 2) {
    return { rows: parsed, errors: ['الملف فارغ.'], totalRows: 0 };
  }
  clean.slice(1).forEach((cells, index) => {
    const rowNumber = index + 2;
    const [codeText, typeText, startText, endText, fromText, toText] =
      cells.map((c) => String(c ?? '').trim());
    if (!codeText) { errors.push(`صف ${rowNumber}: كود البصمة مطلوب.`); return; }
    const biometricCode = Number(codeText);
    if (!Number.isInteger(biometricCode) || biometricCode <= 0) {
      errors.push(`صف ${rowNumber}: كود البصمة يجب أن يكون رقماً.`);
      return;
    }
    const shiftType = normalizeShiftType(typeText);
    if (shiftType !== SHIFT_TYPES.Morning && shiftType !== SHIFT_TYPES.Evening) {
      errors.push(`صف ${rowNumber}: نوع الشيفت يجب أن يكون (صباحي) أو (مسائي).`);
      return;
    }
    const effectiveFrom = parseLogDate(fromText);
    if (!effectiveFrom) {
      errors.push(`صف ${rowNumber}: تاريخ البدء غير صحيح.`);
      return;
    }
    const effectiveTo = toText ? parseLogDate(toText) : null;
    if (toText && !effectiveTo) {
      errors.push(`صف ${rowNumber}: تاريخ الانتهاء غير صحيح.`);
      return;
    }
    const times = validateShiftTimes(
      startText || DEFAULT_START[shiftType],
      endText || DEFAULT_END[shiftType],
    );
    if (!times.ok) { errors.push(`صف ${rowNumber}: ${times.message}`); return; }
    parsed.push({
      rowNumber,
      biometricCode,
      shiftType,
      startTime: times.startTime,
      endTime: times.endTime,
      isOvernight: times.isOvernight,
      effectiveFrom,
      effectiveTo,
    });
  });
  return { rows: parsed, errors, totalRows: clean.length - 1 };
}

function parseShiftImportFile(buffer, fileName) {
  const ext = String(fileName || '').toLowerCase().split('.').pop();
  if (ext === 'xlsx') return parseShiftImportRows(parseXlsx(buffer));
  if (ext === 'csv' || ext === 'txt') {
    return parseShiftImportRows(parseDelimited(buffer.toString('utf8')));
  }
  if (ext === 'xls') {
    throw new Error('صيغة xls القديمة غير مدعومة؛ احفظ الملف بصيغة xlsx أو csv');
  }
  throw new Error('نوع الملف غير مدعوم. استخدم xlsx أو csv أو txt');
}

// قالب الاستيراد بصفوف الويب النموذجية نفسها
function shiftTemplateRows(today) {
  return [
    ['كود البصمة *', 'نوع الشيفت *', 'وقت البدء', 'وقت الانتهاء', 'تاريخ البدء *', 'تاريخ الانتهاء'],
    [101, SHIFT_TYPES.Morning, '10:00', '18:00', today, ''],
    [102, SHIFT_TYPES.Evening, '14:00', '22:00', today, ''],
  ];
}

const OFF_DAY_NAMES = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

function offDaysDisplay(offDay1, offDay2) {
  const days = [offDay1, offDay2].filter((d) => d != null)
    .map((d) => OFF_DAY_NAMES[Number(d)]).filter(Boolean);
  return days.length ? days.join('، ') : '—';
}

function durationDisplay(startTime, endTime) {
  const start = parseLogTime(startTime);
  const end = parseLogTime(endTime);
  if (!start || !end) return '—';
  let minutes = (Number(end.slice(0, 2)) * 60 + Number(end.slice(3, 5)))
    - (Number(start.slice(0, 2)) * 60 + Number(start.slice(3, 5)));
  if (minutes < 0) minutes += 24 * 60;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} ساعة و${rest} دقيقة` : `${hours} ساعة`;
}

module.exports = {
  SHIFT_TYPES,
  DEFAULT_START,
  DEFAULT_END,
  OVERNIGHT_WARNING,
  normalizeShiftType,
  validateShiftTimes,
  parseShiftImportRows,
  parseShiftImportFile,
  shiftTemplateRows,
  offDaysDisplay,
  durationDisplay,
};
