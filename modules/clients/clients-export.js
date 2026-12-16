// ═══════════════════════════════════════════════════════════
// تصدير العملاء — مرآة زر «تصدير Excel» في بلازور
// (Components/Pages/Customers/Index.razor:2500-2533 ExportToExcel
//  + Services/PartyService.cs:579-601 GetAllForExportAsync).
//
// بلازور نفسه يُنتج CSV لا xlsx: ترويسة عربية + كل حقل بين
// علامتي تنصيص + BOM ‏(UTF8.GetPreamble) حتى يفتح Excel
// العربية سليمًا، واسم الملف Customers_yyyyMMdd_HHmmss.csv.
// لا مكتبة xlsx في تبعيات الـ API أصلًا، فالمرآة الحرفية هنا
// هي CSV بـ UTF-8 BOM — نفس أعمدة بلازور وترتيبها ونصوصها.
//
// انحرافان مقصودان وموثقان:
//  ١) علامة التنصيص داخل قيمة تُضاعَف ("") — بلازور لا يهربها
//     فينكسر الصف؛ التضاعيف هو CSV القياسي ولا يغير المحتوى.
//  ٢) فلتر المرحلة stageId يُحترم هنا — نسخ الفلتر في
//     GetAllForExportAsync يُسقط StageId سهوًا فتصدير بلازور
//     يتجاهل فلتر المرحلة الظاهر في الشاشة.
// إضافة فوق بلازور: createdFrom/createdTo (تاريخ إنشاء) لأن
// رقائق «اليوم/هذا الشهر» في شاشة التطبيق بلا مقابل في فلاتر
// بلازور، وبدونهما يصدّر التطبيق أوسع مما يراه المستخدم.
//
// بوابة الصلاحية: زر التصدير في بلازور بلا شرط خاص، لكن
// الصفحة نفسها تُغلق دون frm_PartiesList:View
// (Index.razor:2359-2364) — فالمسار هنا بسياسة parties.canView
// نفسها (Admin أو الادعاء) في clients.routes.js.
// ═══════════════════════════════════════════════════════════

const EXPORT_COLUMNS = [
  'الاسم', 'النوع', 'الهاتف', 'البريد', 'المدينة',
  'المرحلة', 'التقييم', 'الحالة', 'تاريخ الإنشاء',
];

// GetStageText في Index.razor:2552-2560 (ثوابت CustomerStages
// في DTOS/PartyDto.cs:131-147).
const STAGE_TEXT = {
  Lead: 'عميل محتمل',
  Prospect: 'تم التواصل',
  Qualified: 'مؤهل للشراء',
  Client: 'عميل فعلي',
  Lost: 'خسرناه',
};

function stageText(stage) {
  return STAGE_TEXT[stage] || 'غير محدد';
}

// تطبيع عربي حرفي من Services/StringExtensions.cs:8-35 —
// صفحة بلازور تطبّقه على نص البحث قبل تمريره للخدمة
// (Index.razor OnSearchInput)، فنطبّقه على إبرة البحث هنا.
function normalizeArabic(input) {
  if (input == null) return '';
  return String(input).replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي').replace(/[ئؤ]/g, 'ء');
}

// تاريخ الإنشاء بصيغة بلازور yyyy/MM/dd. قيم mssql تصل Date
// بتوقيت UTC لقيم datetime الساذجة، فالمكونات UTC تحفظ
// التاريخ المخزن كما هو بلا انزياح منطقة زمنية.
function formatCreatedAt(value) {
  if (value == null || value === '') return '';
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}/${m}/${day}`;
}

function csvField(value) {
  const text = value == null ? '' : String(value);
  return `"${text.replace(/"/g, '""')}"`;
}

// صف واحد بترتيب أعمدة بلازور الحرفي. الحالة: IsActive == true
// فقط «نشط» وما عداه (ومنها null) «غير نشط» كما في بلازور.
function exportRowValues(row) {
  return [
    row.PartyName ?? '',
    row.PartyTypeName ?? '',
    row.Phone ?? '',
    row.Email ?? '',
    row.City ?? '',
    stageText(row.CustomerStage),
    row.Rating ?? '',
    row.IsActive === true || row.IsActive === 1 ? 'نشط' : 'غير نشط',
    formatCreatedAt(row.CreatedAt),
  ];
}

// النص الكامل بلا BOM — الترويسة بلا تنصيص كما في بلازور،
// والصفوف مقتبسة، وفاصل الأسطر CRLF (AppendLine على ويندوز).
function buildClientsCsv(rows) {
  const lines = [EXPORT_COLUMNS.join(',')];
  for (const row of rows || []) {
    lines.push(exportRowValues(row).map(csvField).join(','));
  }
  return lines.join('\r\n') + '\r\n';
}

// Buffer جاهز للإرسال: BOM ثم UTF-8 — مرآة GetPreamble.
function buildClientsCsvBuffer(rows) {
  return Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]),
    Buffer.from(buildClientsCsv(rows), 'utf8'),
  ]);
}

// Customers_yyyyMMdd_HHmmss.csv بتوقيت القاهرة (خادم بلازور
// محلي التوقيت؛ Railway غالبًا UTC).
function exportFileName(now = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: process.env.APP_TIMEZONE || 'Africa/Cairo',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
      hour12: false,
    }).formatToParts(now).map((p) => [p.type, p.value]),
  );
  const hour = parts.hour === '24' ? '00' : parts.hour;
  return `Customers_${parts.year}${parts.month}${parts.day}_${hour}${parts.minute}${parts.second}.csv`;
}

// ── تحليل فلاتر الاستعلام بمرآة PartyFilterDto ─────────────
// الافتراضي كما تفتح صفحة بلازور: IsActive=true فقط
// (Index.razor:2327) وترتيب CreatedAt تنازليًا (DTO defaults).
const SORT_COLUMNS = {
  PartyName: 'p.PartyName',
  CustomerStage: 'p.CustomerStage',
  City: 'p.City',
  Rating: 'p.Rating',
  LastContactDate: 'p.LastContactDate',
  CreatedAt: 'p.CreatedAt',
};

function badRequest(message) {
  const err = new Error(message);
  err.statusCode = 400;
  return err;
}

function parseOptionalInt(query, name) {
  const raw = query[name];
  if (raw == null || raw === '') return null;
  const value = Number(raw);
  if (!Number.isInteger(value)) throw badRequest(`قيمة غير صالحة للمعامل ${name}`);
  return value;
}

function parseOptionalBool(query, name) {
  const raw = query[name];
  if (raw == null || raw === '') return null;
  if (raw === 'true' || raw === '1') return true;
  if (raw === 'false' || raw === '0') return false;
  throw badRequest(`قيمة غير صالحة للمعامل ${name}`);
}

function parseOptionalDate(query, name) {
  const raw = query[name];
  if (raw == null || raw === '') return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(raw))) {
    throw badRequest(`قيمة غير صالحة للمعامل ${name} — الصيغة yyyy-MM-dd`);
  }
  return String(raw);
}

function parseExportFilter(query = {}) {
  // isActive: غائب = نشط فقط (افتتاح صفحة بلازور)،
  // all = الكل، true/false صراحة.
  let isActive = true;
  if (query.isActive === 'all') isActive = null;
  else if (query.isActive != null && query.isActive !== '') {
    isActive = parseOptionalBool(query, 'isActive');
  }

  const sortBy = SORT_COLUMNS[query.sortBy] ? query.sortBy : 'CreatedAt';
  const sortDescending = query.sortDescending == null || query.sortDescending === ''
    ? true
    : parseOptionalBool(query, 'sortDescending');

  const searchRaw = query.search ?? query.q ?? query.searchText ?? '';
  const search = normalizeArabic(String(searchRaw).trim());

  return {
    search: search || null,
    partyType: parseOptionalInt(query, 'partyType'),
    customerStage: query.customerStage ? String(query.customerStage) : null,
    stageId: parseOptionalInt(query, 'stageId'),
    contactSourceId: parseOptionalInt(query, 'contactSourceId'),
    city: query.city ? String(query.city) : null,
    rating: parseOptionalInt(query, 'rating'),
    isActive,
    hasInvoices: parseOptionalBool(query, 'hasInvoices'),
    parentPartyId: parseOptionalInt(query, 'parentPartyId'),
    createdFrom: parseOptionalDate(query, 'createdFrom'),
    createdTo: parseOptionalDate(query, 'createdTo'),
    sortColumn: SORT_COLUMNS[sortBy],
    sortDescending,
  };
}

// هروب أحرف LIKE حتى لا تتحول % و_ في بحث المستخدم إلى أنماط.
function escapeLike(text) {
  return String(text).replace(/[\\%_[\]]/g, (c) => `\\${c}`);
}

module.exports = {
  EXPORT_COLUMNS,
  STAGE_TEXT,
  stageText,
  normalizeArabic,
  formatCreatedAt,
  buildClientsCsv,
  buildClientsCsvBuffer,
  exportFileName,
  parseExportFilter,
  escapeLike,
};
