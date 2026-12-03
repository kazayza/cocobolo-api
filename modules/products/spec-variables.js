// ═══════════════════════════════════════════════════════════════
// متغيرات المواصفات (Spec) — مرآة DTOs و SpecVariableRules في بلازور
// (DTOS/SpecDtos.cs + Services/SpecService.cs عند e7fe778):
// الأسئلة القياسية من SpecQuestions بمجموعة المنتج 0، والإجابات في
// SpecAnswers بمالك (Product | Alternative | Component)، وصور كل
// متغير في SpecVariableImages بمسار uploads/variable-images.
// «لا يوجد» إجابة مقبولة ومخزّنة كنص في TextValue بلا OptionId —
// تمامًا كما يكتبها SpecValueRows.WriteDraft في بلازور.
// ═══════════════════════════════════════════════════════════════

const DATA_TYPES = { Number: 'Number', Choice: 'Choice', Text: 'Text' };

const OWNERS = { Product: 'Product', Alternative: 'Alternative', Component: 'Component' };

const NONE_TEXT = 'لا يوجد';

// SpecVariableRules.IsNone: مقارنة بعد حذف كل المسافات من الطرفين
function compact(value) {
  return String(value ?? '').replace(/\s+/g, '');
}

function isNone(value) {
  if (value == null || String(value).trim() === '') return false;
  return compact(value).toLowerCase() === 'لايوجد';
}

// أسماء كتالوجات المقاسات — ليست متغيرات كتالوج (SpecVariableRules)
const SIZE_CATALOG_NAMES = ['مقاسات', 'المقاس', 'مقاس', 'تسميةالمقاس'];

function isSizeCatalogName(name) {
  if (!name || String(name).trim() === '') return false;
  return SIZE_CATALOG_NAMES.includes(compact(name));
}

// متغير كتالوج: له قائمة، وليس رقمًا، وليس كتالوج مقاس ولا تسمية مقاس —
// هذه وحدها التي يشترط بلازور إجابتها على كل قطعة/بديل قبل الحفظ
function isCatalogVariable(question) {
  return (
    question.listId != null &&
    question.dataType !== DATA_TYPES.Number &&
    String(question.listCode ?? '').toLowerCase() !== 'bedsize' &&
    !isSizeCatalogName(question.questionNameAr) &&
    !isSizeCatalogName(question.listNameAr)
  );
}

// المقاسات الأساسية الخمسة (SpecVariableRules.IsBasicDimension)
const BASIC_DIMENSION_NAMES = ['الطول', 'العرض', 'الارتفاع', 'العمق', 'القطر'];

function isBasicDimension(question) {
  const name = String(question.questionNameAr ?? '').trim();
  return question.dataType === DATA_TYPES.Number && BASIC_DIMENSION_NAMES.includes(name);
}

// تجميع SpecFieldsEditor.GroupOf — لتقسيم بقية الأسئلة في الواجهة
function groupOf(question) {
  const name = String(question.questionNameAr ?? '');
  if (name.includes('داخلي')) return 'المقاس الداخلي';
  if (name.includes('خارجي')) return 'المقاس الخارجي';
  if (
    question.dataType === DATA_TYPES.Number &&
    ['السمك', 'ارتفاع الجلسة', 'ارتفاع الظهر'].includes(name)
  ) {
    return 'مقاسات إضافية';
  }
  if (question.dataType === DATA_TYPES.Number) return 'المقاس الأساسي';
  return 'الاختيارات';
}

// اسم العرض لسؤال (SpecVariableRules.MissingNames)
function questionDisplayName(question) {
  const name = String(question.questionNameAr ?? '').trim();
  return name !== '' ? name : String(question.listNameAr ?? '').trim() || 'متغير';
}

// أسماء المتغيرات الكتالوجية الناقصة: بلا إجابة أو نصّها فارغ.
// «لا يوجد» نص غير فارغ — إجابة مقبولة كما في بلازور حرفيًا.
function missingNames(questions, answersByQuestionId) {
  const missing = [];
  for (const question of questions || []) {
    if (!isCatalogVariable(question)) continue;
    const answer = answersByQuestionId?.[question.questionId];
    if (!answer || answer.textValue == null || String(answer.textValue).trim() === '') {
      missing.push(questionDisplayName(question));
    }
  }
  return missing;
}

// SpecVariableRules.MissingMessage بنصه الحرفي
function missingMessage(subject, names) {
  const joined = (names || []).join('، ');
  const core = `نسيت إضافة متغير من المتغيرات: ${joined}`;
  return !subject || String(subject).trim() === '' ? core : `${subject}. ${core}`;
}

// تطبيع إجابة واردة (مرآة SpecService.SaveAnswersAsync + WriteDraft):
// قصّ النص، والفراغ = null، و«لا يوجد» تلغي الـ OptionId دائمًا
function normalizeAnswer(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const questionId = parseInt(raw.questionId ?? raw.QuestionId, 10);
  if (!Number.isInteger(questionId) || questionId <= 0) return null;
  let optionId = raw.optionId ?? raw.OptionId ?? null;
  optionId = optionId == null ? null : parseInt(optionId, 10);
  if (!Number.isInteger(optionId)) optionId = null;
  let numberValue = raw.numberValue ?? raw.NumberValue ?? null;
  numberValue = numberValue == null || numberValue === '' ? null : Number(numberValue);
  if (numberValue != null && !Number.isFinite(numberValue)) numberValue = null;
  let textValue = raw.textValue ?? raw.TextValue ?? null;
  textValue = textValue == null ? null : String(textValue).trim();
  if (textValue === '') textValue = null;
  if (isNone(textValue)) optionId = null;
  return { questionId, optionId, numberValue, textValue };
}

function answerHasValue(answer) {
  return (
    answer != null &&
    (answer.optionId != null ||
      answer.numberValue != null ||
      (answer.textValue != null && String(answer.textValue).trim() !== ''))
  );
}

// تحقق اكتمال مالك (قطعة/بديل) قبل الحفظ — مرآة تحقق ProductForm
// (:6009 للقطع و SaveAlternativeAsync للبدائل): يعيد رسالة بلازور
// الحرفية أو null عند الاكتمال/غياب متغيرات الكتالوج أصلًا
function completenessError(questions, answers, subject) {
  const byId = {};
  for (const answer of answers || []) {
    if (answer && answer.questionId) byId[answer.questionId] = answer;
  }
  const missing = missingNames(questions, byId);
  return missing.length > 0 ? missingMessage(subject, missing) : null;
}

// نوع مالك صالح — القيم الثلاث في SpecOwners بلا حساسية لحالة الأحرف
function sanitizeOwnerType(value) {
  const wanted = String(value ?? '').trim().toLowerCase();
  for (const owner of Object.values(OWNERS)) {
    if (owner.toLowerCase() === wanted) return owner;
  }
  return null;
}

module.exports = {
  DATA_TYPES,
  OWNERS,
  NONE_TEXT,
  compact,
  isNone,
  isSizeCatalogName,
  isCatalogVariable,
  isBasicDimension,
  groupOf,
  questionDisplayName,
  missingNames,
  missingMessage,
  normalizeAnswer,
  answerHasValue,
  completenessError,
  sanitizeOwnerType,
};
