// ═══════════════════════════════════════════════════════════
// تطبيع البحث العربي الموحّد — مرآة حرفية لـ
// Services/StringExtensions.cs في بلازور (NormalizeArabic +
// NormalizeForSearch + PhoneDigits + ContainsArabic):
// أ/إ/آ ← ا، ة ← ه، ى ← ي، ئ/ؤ ← ء، وحذف التشكيل
// (U+064B–U+065F وU+0670) والتطويل (U+0640)، والأرقام
// العربية (٠١٢ و۰۱۲) ← إنجليزية في صيغة البحث.
//
// الاستخدام في الاستعلامات: العمود يُطبَّع في SQL بـ normSql
// (سلسلة REPLACE مكافئة) ونص البحث يُطبَّع هنا بـ likePattern،
// فيلتقي الطرفان على الصيغة نفسها مهما اختلف الإملاء.
// ═══════════════════════════════════════════════════════════

function normalizeArabic(input) {
  if (input == null) return '';
  return String(input)
    .replace(/[ـً-ٰٟ]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[ئؤ]/g, 'ء');
}

function normalizeForSearch(input) {
  return normalizeArabic(input)
    .toLowerCase()
    .replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 0x06f0));
}

function phoneDigits(input) {
  if (input == null) return '';
  return String(input)
    .replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 0x06f0))
    .replace(/[^0-9]/g, '');
}

// ContainsArabic في بلازور: مطابقة مطبّعة، أو مطابقة أرقام
// الهاتف/الرقم القومي بأي صيغة حين لا حروف في نص البحث.
function containsArabic(source, searchTerm) {
  if (source == null || searchTerm == null) return false;
  const needle = normalizeForSearch(searchTerm).trim();
  if (!needle) return false;
  if (normalizeForSearch(source).includes(needle)) return true;
  const digits = phoneDigits(searchTerm);
  return digits.length >= 3
    && !/\p{L}/u.test(String(searchTerm))
    && phoneDigits(source).includes(digits);
}

function escapeLike(value) {
  return String(value).replace(/[\\%_[]/g, (c) => `\\${c}`);
}

// نمط LIKE جاهز للربط كمعامل: %نص مطبّع مهرب%
// (يُستخدم مع ESCAPE '\' في الشرط، أو بدونه فيبقى الهرب
// حرفيًا آمنًا ما لم يحتوِ النص % أو _ أصلًا).
function likePattern(search) {
  return `%${escapeLike(normalizeForSearch(String(search ?? '').trim()))}%`;
}

// سلسلة REPLACE في SQL مكافئة لـ normalizeArabic على عمود:
// نفس الاستبدالات ونفس حذف التشكيل والتطويل. العمود يُلفّ
// بـ ISNULL حتى لا يبتلع NULL الشرط كله في OR.
const SQL_REPLACEMENTS = [
  ['أ', 'ا'], ['إ', 'ا'], ['آ', 'ا'],
  ['ة', 'ه'], ['ى', 'ي'], ['ئ', 'ء'], ['ؤ', 'ء'],
  ['ـ', ''],
  ['ً', ''], ['ٌ', ''], ['ٍ', ''], ['َ', ''], ['ُ', ''],
  ['ِ', ''], ['ّ', ''], ['ْ', ''], ['ٰ', ''],
];

function normSql(columnExpr) {
  let expr = `ISNULL(${columnExpr}, N'')`;
  for (const [from, to] of SQL_REPLACEMENTS) {
    expr = `REPLACE(${expr}, N'${from}', N'${to}')`;
  }
  return expr;
}

// شرط بحث جاهز: (normSql(col1) LIKE @search ESCAPE '\' OR ...)
function searchClause(columns, param = 'search') {
  const parts = columns.map(
    (col) => `${normSql(col)} LIKE @${param} ESCAPE '\\'`,
  );
  return `(${parts.join(' OR ')})`;
}

module.exports = {
  normalizeArabic,
  normalizeForSearch,
  phoneDigits,
  containsArabic,
  escapeLike,
  likePattern,
  normSql,
  searchClause,
};
