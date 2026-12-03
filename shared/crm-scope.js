// ════════════════════════════════════════════════════════════════════
//  CRM-03 + CRM-11(ب) — نطاق بيانات CRM من الجلسة الموثّقة فقط.
//  مرآة Services/CrmDataScoping.cs في بلازور (e7fe778):
//   - GetAccessFromDate (CrmDataScoping.cs:12-18): Admin → لا قطع؛
//     بلا Claim/قيمة → لا قطع؛ قيمة غير صالحة → لا قطع.
//   - مصدر القيمة في بلازور: Users.CrmAccessFromDate → Claim
//     «CrmAccessFrom» (Program.cs:424-425). في الـ API تُقرأ من سجل
//     المستخدم عند كل مصادقة (core/auth.middleware.loadAuthenticatedUser)
//     وتُتاح كـ auth.crmAccessFrom — فلا حاجة لادعاء JWT جديد.
//  النطاق الذاتي: MyLeads.razor:513-521 يضبط AssignedEmployeeId على
//  موظف المستخدم الحالي المستخرج من جلسته؛ هنا الموظف هو
//  auth.employeeId (Users.employeeID المرتبط بالحساب) حصرًا — أي معامل
//  نطاق يرسله العميل (employeeId/assignedTo ونحوهما) لا يوسّع النتائج
//  عن نطاق الجلسة لمن ليس من مديري «رؤية الكل» (crm.canViewAll).
// ════════════════════════════════════════════════════════════════════
const policy = require('./authorization.policy');

function toIntOrNull(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = parseInt(value, 10);
  return Number.isNaN(n) ? null : n;
}

// تاريخ بدء الاطّلاع الفعّال للجلسة (Date منتصف الليل) أو null = بلا قطع.
function getCrmAccessFrom(auth) {
  if (!auth) return null;
  if (policy.roles.admin(auth)) return null; // CrmDataScoping.cs:15 — Admin معفى
  const raw = auth.crmAccessFrom;
  if (raw === undefined || raw === null || raw === '') return null;
  const d = raw instanceof Date ? raw : new Date(raw);
  if (Number.isNaN(d.getTime())) return null; // TryParse فاشل → null كما في بلازور
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

// النطاق الفعّال لقوائم الوحدة:
//  - مدير رؤية-الكل: معامل العميل فلتر اختياري كما في قوائم بلازور العامة.
//  - غيره: يُتجاهل معامل العميل ويُفرض موظف الجلسة؛ بلا موظف مرتبط → -1
//    (قيمة صادقة في شروط الاستعلامات فتُصفّي كل شيء — لا صفوف؛ أما 0
//    فتقرؤها الاستعلامات القائمة «بلا فلتر» فتوسّع النتائج خطأً).
function resolveEmployeeScope(auth, canViewAllFn, clientEmployeeId) {
  if (canViewAllFn(auth)) return toIntOrNull(clientEmployeeId);
  const own = toIntOrNull(auth?.employeeId);
  return own && own > 0 ? own : -1;
}

// دمج تاريخ «من» الذي يرسله العميل مع القطع الزمني: الأكبر يحكم
// (بلازور يطبّق الشرطين معًا بـ AND — LeadsCrmService.cs:1046-1051 يرفع
// DateFrom إلى القطع، وOpportunityService يضيف شرط CreatedAt مستقلًا).
// تُرجع سلسلة YYYY-MM-DD أو null.
function clampDateFrom(clientDateFrom, accessFrom) {
  let result = null;
  if (clientDateFrom) {
    const d = new Date(clientDateFrom);
    if (!Number.isNaN(d.getTime())) result = d;
  }
  if (accessFrom && (!result || accessFrom > result)) result = accessFrom;
  if (!result) return null;
  const pad = (n) => String(n).padStart(2, '0');
  return `${result.getFullYear()}-${pad(result.getMonth() + 1)}-${pad(result.getDate())}`;
}

// هل سجل مفرد ظاهر لهذه الجلسة؟ (للمسارات التفصيلية والكتابة على سجل)
//  - القطع الزمني على حقل تاريخ السجل كما في موضعه ببلازور.
//  - النطاق الذاتي لغير مديري رؤية-الكل: السجل له أو غير مُسند بعد
//    (غير المُسند قابل للعمل عليه — إسناده يبدأ من التفاعل/التعديل كما
//    في MyLeads)، وسجل موظف آخر مخفي (404 عند المستدعي لا 403).
function isRecordVisible(auth, canViewAllFn, record, { dateValue, employeeValue } = {}) {
  if (!record) return false;
  const accessFrom = getCrmAccessFrom(auth);
  if (accessFrom && dateValue) {
    const d = dateValue instanceof Date ? dateValue : new Date(dateValue);
    if (!Number.isNaN(d.getTime()) && d < accessFrom) return false;
  }
  if (!canViewAllFn(auth)) {
    const owner = toIntOrNull(employeeValue);
    if (owner !== null && owner > 0) {
      const own = toIntOrNull(auth?.employeeId);
      if (!own || owner !== own) return false;
    }
  }
  return true;
}

module.exports = {
  getCrmAccessFrom,
  resolveEmployeeScope,
  clampDateFrom,
  isRecordVisible,
  toIntOrNull,
};
