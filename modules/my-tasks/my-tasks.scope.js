// ════════════════════════════════════════════════════════════════════
//  «مهامي» الموحدة — منطق النطاق النقي (بلا قاعدة بيانات) حتى يُختبر
//  وحده. العزل يُحسم هنا خادميًا من جلسة المستخدم وبياناته الحقيقية،
//  ولا يوسّعه أي باراميتر يرسله العميل:
//   - الأدمن والمدير العام فقط يرون كل الفروع في تبويب «فرعي»،
//     ويقدران على فلترة أي فرع بـ branchId أو الكل بلا فلتر.
//   - مدير الفرع (Branches.ManagerEmployeeID = موظف الجلسة) مقيد
//     بالفرع/الفروع التي يديرها؛ branchId غريب يُتجاهل ولا يوسّع.
//   - غيرهما مقيد بفرع موظفه (Employees.BranchID)؛ branchId يُتجاهل.
//   - بلا فرع ولا إدارة فرع: نطاق فرع فارغ (لا مهام فرع)، لا الكل.
// ════════════════════════════════════════════════════════════════════

const TABS = ['all', 'system', 'general', 'team', 'branch'];

function parseTab(value) {
  if (value === undefined || value === null || value === '') return 'all';
  const tab = String(value).trim().toLowerCase();
  return TABS.includes(tab) ? tab : null;
}

function parsePositiveInt(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function cleanIds(ids) {
  const out = [];
  for (const id of ids || []) {
    const n = parsePositiveInt(id);
    if (n && !out.includes(n)) out.push(n);
  }
  return out;
}

// يُرجع:
//  allowedBranchIds: null = كل الفروع (أدمن/مدير عام فقط)،
//                    [] = لا فرع مسموح، أو قائمة الفروع المسموحة.
//  filterBranchId:   فلتر فرع واحد داخل النطاق المسموح أو null.
//  scopeBranchId:    فرع النطاق الواحد إن وُجد (للعرض في scope).
//  isBranchManager:  هل يدير فرعًا واحدًا على الأقل؟
function resolveBranchScope({
  canSeeAllBranches,
  managedBranchIds,
  ownBranchId,
  requestedBranchId,
} = {}) {
  const managed = cleanIds(managedBranchIds);
  const own = parsePositiveInt(ownBranchId);
  const requested = parsePositiveInt(requestedBranchId);
  const isBranchManager = managed.length > 0;

  if (canSeeAllBranches) {
    return {
      allowedBranchIds: null,
      filterBranchId: requested,
      scopeBranchId: requested,
      isBranchManager,
    };
  }

  if (isBranchManager) {
    // فلتر داخل الفروع المدارة فقط؛ أي branchId آخر يُتجاهل فيبقى
    // النطاق فروع الإدارة نفسها ولا يتسع لفرع غريب.
    const filterBranchId = requested && managed.includes(requested)
      ? requested
      : null;
    return {
      allowedBranchIds: managed,
      filterBranchId,
      scopeBranchId: filterBranchId
        || (managed.length === 1 ? managed[0] : null),
      isBranchManager,
    };
  }

  if (own) {
    return {
      allowedBranchIds: [own],
      filterBranchId: null,
      scopeBranchId: own,
      isBranchManager,
    };
  }

  return {
    allowedBranchIds: [],
    filterBranchId: null,
    scopeBranchId: null,
    isBranchManager,
  };
}

// المفتوحة: ليست مكتملة ولا ملغية (حالات CRM_Tasks القائمة:
// Pending / In Progress / Completed / Cancelled).
function isOpenStatus(status) {
  const s = String(status || '').trim().toUpperCase();
  return s !== 'COMPLETED' && s !== 'CANCELLED';
}

// مرجع فتح الشاشة الأصلية من الفرونت. التكليف العام يُفتح بتفاصيله
// الحالية برقمه؛ مهمة النظام تُفتح من مستندها المرتبط إن وُجد
// (فرصة ثم ليد ثم عميل) وإلا من تفاصيل المهمة نفسها.
function refForTask(row) {
  const source = row.source === 'general' ? 'general' : 'system';
  if (source === 'general') {
    return { refType: 'generalTask', refId: row.id, route: 'general-task-details' };
  }
  if (row.opportunityId) {
    return { refType: 'opportunity', refId: row.opportunityId, route: 'opportunity-details' };
  }
  if (row.leadId) {
    return { refType: 'lead', refId: row.leadId, route: 'lead-details' };
  }
  if (row.partyId) {
    return { refType: 'client', refId: row.partyId, route: 'client-card' };
  }
  return { refType: 'task', refId: row.id, route: 'task-details' };
}

module.exports = {
  TABS,
  parseTab,
  parsePositiveInt,
  resolveBranchScope,
  isOpenStatus,
  refForTask,
};
