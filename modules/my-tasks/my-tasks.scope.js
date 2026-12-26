// ════════════════════════════════════════════════════════════════════
//  «مهامي» الموحدة — منطق النطاق النقي (بلا قاعدة بيانات) حتى يُختبر
//  وحده. العزل يُحسم هنا خادميًا من جلسة المستخدم وبياناته الحقيقية،
//  ولا يوسّعه أي باراميتر يرسله العميل:
//   - الأدمن والمدير العام فقط يرون كل الفروع في تبويب «فرعي»،
//     ويقدران على فلترة أي فرع بـ branchId أو الكل بلا فلتر.
//   - مدير الفرع (Branches.ManagerEmployeeID = موظف الجلسة) مقيد
//     بالفرع/الفروع التي يديرها؛ branchId غريب يُتجاهل ولا يوسّع.
//   - الموظف العادي لا تبويب فرع له أصلًا (canBranch=false) ولا يرى
//     مهام زملائه في فرعه في أي تبويب أو عدّاد؛ فرع موظفه لا يمنح
//     رؤية فرع. بلا إدارة فرع: نطاق فرع فارغ، لا الكل.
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
//  canBranch:        هل له تبويب «فرعي» أصلًا؟ (أدمن/مدير عام أو
//                    مدير فرع فعلي فقط)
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
      canBranch: true,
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
      canBranch: true,
    };
  }

  // ownBranchId لا يمنح رؤية فرع: الموظف العادي لا يرى مهام زملائه.
  void own;
  return {
    allowedBranchIds: [],
    filterBranchId: null,
    scopeBranchId: null,
    isBranchManager,
    canBranch: false,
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


// نوع مصدر واضح للفرونت يفتح به الشاشة الأصلية. مصدر النظام
// الحالي صف CRM_Tasks؛ نوعه الفرعي من ربطه المخزن كما هو،
// والتكليف العام نوعه generalTask ومسؤوله واحد دائمًا.
const LINKED_SOURCE_TYPES = {
  joborder: 'jobOrder',
  invoice: 'invoice',
  delivery: 'delivery',
  quotation: 'quotation',
  productionstage: 'productionStage',
  maintenance: 'maintenance',
  complaint: 'complaint',
  opportunity: 'opportunity',
  lead: 'lead',
  client: 'client',
};

function sourceTypeForTask(row) {
  if (row.source === 'general') return 'generalTask';
  const linked = String(row.linkedEntityType || '')
    .toLowerCase().replace(/[\s_-]+/g, '');
  if (LINKED_SOURCE_TYPES[linked]) return LINKED_SOURCE_TYPES[linked];
  if (row.opportunityId) return 'opportunity';
  if (row.leadId) return 'lead';
  if (row.partyId) return 'client';
  return 'crmTask';
}

// قاعدة الخامات (قرار بيومى): طلبات الشراء للمصنع ومدير الحسابات
// والأدمن والمحاسب فقط، والصرف يزيد عليه أمين المخزن. المعرض
// والمبيعات محجوبان حتى لو مدير فرع أو مدير مباشر — البوابة بالدور
// وحده وتُفرض خادميًا في الاستعلام والعدّاد معًا.
function materialVisibility({
  isAdmin, isAccountManager, isAccountant, isFactory, isStorekeeper,
} = {}) {
  const purchase = Boolean(
    isAdmin || isAccountManager || isAccountant || isFactory,
  );
  return { purchase, issue: purchase || Boolean(isStorekeeper) };
}

// ترشيح بنود المصادر الأصلية بنفس نطاق التبويبات: أنا (مسند أو
// مهمة دوري/اعتماد أدمن) في الكل/النظام، فريقي بمسؤولي الفريق،
// فرعي بفروع المسؤولين داخل النطاق والفلتر. البحث نصي بسيط.
function sourceTabMatch(item, tab, ctx) {
  const ids = item.assignees.map((a) => a.id).filter(Boolean);
  const mine = item.roleMine || ids.includes(ctx.employeeId);
  // بند لصاحبه فقط (طلب شراء خامات لغير أدوار الظهور): لا يظهر
  // في فريقي/فرعي لمدير مباشر أو مدير فرع من المبيعات/المعرض.
  if (item.mineOnly) return (tab === 'all' || tab === 'system') && mine;
  switch (tab) {
    case 'system': return mine;
    case 'general': return false;
    case 'team':
      return ctx.canTeam && ids.some((id) => ctx.teamIds.includes(id));
    case 'branch': {
      if (!ctx.branchScope.canBranch) return false;
      const branches = item.assigneeBranchIds;
      if (ctx.branchScope.filterBranchId) {
        return branches.includes(ctx.branchScope.filterBranchId);
      }
      if (ctx.branchScope.allowedBranchIds === null) return branches.length > 0;
      return branches.some((b) => ctx.branchScope.allowedBranchIds.includes(b));
    }
    case 'all':
    default: return mine;
  }
}

module.exports = {
  sourceTabMatch,
  TABS,
  parseTab,
  parsePositiveInt,
  resolveBranchScope,
  isOpenStatus,
  refForTask,
  sourceTypeForTask,
  materialVisibility,
};
