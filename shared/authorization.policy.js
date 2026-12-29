function norm(value) {
  return String(value || '').toLowerCase().replace(/[\s_-]+/g, '');
}

function isRole(auth, ...roles) {
  const current = norm(auth?.role);
  return roles.some((role) => current === norm(role));
}

function hasClaim(auth, claim) {
  return auth?.claims instanceof Set && auth.claims.has(claim);
}

function hasAnyClaim(auth, ...claims) {
  return claims.some((claim) => hasClaim(auth, claim));
}

const roles = {
  admin: (a) => isRole(a, 'Admin'),
  generalManager: (a) => isRole(a, 'GeneralManager'),
  accountManager: (a) => isRole(a, 'AccountManager'),
  account: (a) => isRole(a, 'Account', 'Accountant'),
  // دور Account حرفيًا — بوابات المدفوعات في الويب لا تقبل Accountant
  accountExact: (a) => isRole(a, 'Account'),
  salesManager: (a) => isRole(a, 'SalesManager'),
  sales: (a) => isRole(a, 'Sales'),
  customerService: (a) => isRole(a, 'CustomerService'),
  factory: (a) => isRole(a, 'factory'),
  productionManager: (a) => isRole(a, 'ProductionManager'),
  factoryManager: (a) => isRole(a, 'FactoryManager'),
  hrManager: (a) => isRole(a, 'HrManager', 'HRManager'),
  // دور عمليات الموارد البشرية (المالك 2026-12-22): متابِع بالإشعارات،
  // ورؤيته للشاشات بصلاحيات عرض ممنوحة لشخصه لا بالدور وحده.
  hrOperation: (a) => isRole(a, 'HrOperation'),
  user: (a) => isRole(a, 'User'),
  deliveryOfficer: (a) => isRole(a, 'DeliveryOfficer'),
  productionOfficer: (a) => isRole(a, 'ProductionOfficer'),
  planningManager: (a) => isRole(a, 'PlanningManager'),
  materialStorekeeper: (a) => isRole(a, 'MaterialStorekeeper'),
  designEngineer: (a) => isRole(a, 'DesignEngineer'),
  executionEngineer: (a) => isRole(a, 'ExecutionEngineer'),
  b2b: (a) => isRole(a, 'B2B'),
};

const invoices = {
  canViewSales: (a) => roles.admin(a) || hasClaim(a, 'frm_PartiesInvoices:View'),
  canViewPurchases: (a) => roles.admin(a)
    || roles.accountManager(a)
    || roles.account(a)
    || roles.factory(a)
    || roles.productionManager(a)
    || roles.factoryManager(a)
    || hasClaim(a, 'frm_SupplierInvoices:View'),
  canCreateSales: (a) => roles.admin(a) || hasClaim(a, 'frm_SalesInvoiveNew:Add'),
  canCreatePurchase: (a) => roles.admin(a)
    || roles.factory(a)
    || hasClaim(a, 'frm_SupplierInvoices:View'),
  canLimitedEdit: (a) => roles.admin(a)
    || roles.factory(a)
    || hasClaim(a, 'frm_SalesInvoiveNew:Edit')
    || hasClaim(a, 'frm_SupplierInvoices:View'),
  // الإلغاء في بلازور الحالي على صلاحية مخصصة مستقلة عن الحذف:
  // frm_PartiesInvoices:Cancel أو Admin (InvoiceService.cs:2029 +
  // SalesList.razor:992). صف الكتالوج المخصص FormName='frm_PartiesInvoices:Cancel'
  // يُنتج في بانِيَي الادعاءات (بلازور Program.cs:430 والواجهة auth.middleware)
  // الادعاء ':Cancel:View' تحديدًا — فنقبل الصيغتين ونُسقط ':Delete' التي
  // لم تعد بلازور تحترمها للإلغاء.
  canCancel: (a) => roles.admin(a)
    || hasAnyClaim(a, 'frm_PartiesInvoices:Cancel', 'frm_PartiesInvoices:Cancel:View'),
  canFullEdit: (a) => roles.admin(a) || roles.accountManager(a),
  // إضافة دفعة لاحقة من تفاصيل فاتورة البيع (قائمة بيومى لشاشة
  // الفاتورة): frm_SalesInvoiveNew:Edit بهذا الإملاء أو الأدمن فقط —
  // لا بدائل أدوار (AccountManager/Sales بلا الادعاء لا يضيفان).
  // فاتورة الشراء تبقى على بوابة المدفوعات القائمة (payments.canCreate)
  // كما هي في الويب، وتُحسم هنا حتى لا يتجاوزها أي مسار بديل.
  canAddPayment: (a, isPurchase) => (isPurchase
    ? payments.canCreate(a, true)
    : roles.admin(a) || hasClaim(a, 'frm_SalesInvoiveNew:Edit')),
  // طلب تعديل بيع: حق عرض فواتير البيع شرط، والقيود الحالية
  // (غير ملغاة/غير مسددة/بلا طلب معلق أو معتمد) في الاستعلام.
  canRequestEdit: (a) => roles.admin(a) || hasClaim(a, 'frm_PartiesInvoices:View'),
  canApproveEdit: (a) => roles.admin(a) || roles.accountManager(a),
  canViewProfit: (a) => roles.admin(a) || roles.accountManager(a),
  canViewHistory: (a) => roles.admin(a) || roles.accountManager(a),
  canRestore: (a) => roles.admin(a) || roles.accountManager(a),
  canSeeProtectedAccountManagerInvoices: (a) => roles.admin(a) || roles.accountManager(a) || roles.account(a),
};

const payments = {
  // بوابات الويب حرفيًا (قائمة بيومى 2026-12-27): العرض/السجل/السند
  // frm_Payments:View أو Admin فقط — AccountManager وAccount وSales
  // لا يدخلون بالدور وحده. الإضافة والتعديل يقبلان AccountManager
  // بهذا الاسم الحرفي وحده (لا AccountsManager) وAccount حرفيًا،
  // وSales للبيع فقط. الحذف Admin أو frm_Payments:Delete حصرًا.
  canView: (a) => roles.admin(a) || hasClaim(a, 'frm_Payments:View'),
  canCreate: (a, isPurchase) => !roles.b2b(a) && (roles.admin(a)
    || hasClaim(a, 'frm_Payments:Add')
    || roles.accountManager(a)
    || roles.accountExact(a)
    || (!isPurchase && roles.sales(a))),
  canEdit: (a, isPurchase) => !roles.b2b(a) && (roles.admin(a)
    || hasClaim(a, 'frm_Payments:Edit')
    || roles.accountManager(a)
    || roles.accountExact(a)
    || (!isPurchase && roles.sales(a))),
  canDelete: (a) => roles.admin(a) || hasClaim(a, 'frm_Payments:Delete'),
  // تبويب صرف الشراء داخل القائمة: Admin وAccountManager وAccount فقط
  canViewPurchaseTab: (a) => roles.admin(a)
    || roles.accountManager(a) || roles.accountExact(a),
  // منتقي خزينة المدفوعات الضيق: عرض أو إضافة أو تعديل بحسب النوع
  canPickCashbox: (a, isPurchase) => payments.canView(a)
    || payments.canCreate(a, isPurchase)
    || payments.canEdit(a, isPurchase)
    || (!isPurchase && hasClaim(a, 'frm_SalesInvoiveNew:Edit')),
  // أعلام قدرة للواجهة — الفرض خادمي في كل مسار رغم ذلك
  capabilities: (a) => ({
    canView: payments.canView(a),
    canViewPurchaseTab: payments.canViewPurchaseTab(a),
    canCreateSale: payments.canCreate(a, false),
    canCreatePurchase: payments.canCreate(a, true),
    canEditSale: payments.canEdit(a, false),
    canEditPurchase: payments.canEdit(a, true),
    canDelete: payments.canDelete(a),
  }),
};

const recovery = {
  canView: (a) => roles.admin(a)
    || roles.generalManager(a)
    || roles.salesManager(a)
    || roles.customerService(a)
    || hasClaim(a, 'frm_LostRecovery:View'),
  // Blazor 913cc57 allows CustomerService by role for both actions.
  canRevive: (a) => roles.admin(a)
    || roles.generalManager(a)
    || roles.salesManager(a)
    || roles.customerService(a)
    || hasClaim(a, 'frm_LostRecovery:Revive'),
  canLogContact: (a) => roles.admin(a)
    || roles.generalManager(a)
    || roles.salesManager(a)
    || roles.customerService(a)
    || hasClaim(a, 'frm_LostRecovery:LogContact'),
};

const complaints = {
  canView: (a) => Boolean(a?.userId),
  canCreate: (a) => roles.admin(a)
    || roles.accountManager(a)
    || roles.salesManager(a)
    || roles.generalManager(a)
    || roles.sales(a)
    || hasClaim(a, 'frm_Complaints_Main:Add'),
  canEdit: (a) => roles.admin(a)
    || roles.accountManager(a)
    || roles.salesManager(a)
    || roles.generalManager(a)
    || hasClaim(a, 'frm_Complaints_Main:Edit'),
  canEscalate: (a) => roles.admin(a) || roles.accountManager(a) || roles.generalManager(a),
};

const notifications = {
  canBroadcast: (a) => roles.admin(a),
};

const products = {
  canView: (a) => Boolean(a?.userId)
    && (roles.admin(a) || hasClaim(a, 'frm_ProductList:View') || hasClaim(a, 'frm_Products:View')),
  canCreate: (a) => roles.admin(a) || hasClaim(a, 'frm_Products:Add'),
  canEdit: (a) => roles.admin(a) || roles.factory(a) || hasClaim(a, 'frm_Products:Edit'),
  canDelete: (a) => roles.admin(a) || hasClaim(a, 'frm_Products:Delete'),
  // سعر بيع المنتج — قائمة سماح صريحة (قرار المالك 2026-12-20،
  // بلازور AppAuthorization.CanViewProductSalePrice): Admin وSales
  // وSalesManager وGeneralManager والمحاسب (Account/Accountant)
  // وAccountManager فقط. لا أحد غيرهم — المصنع خصوصًا لا يراه أبدًا،
  // ولا مطالبة شاشة تعوّض الدور.
  canViewSalePrice: (a) => roles.admin(a)
    || roles.sales(a)
    || roles.salesManager(a)
    || roles.generalManager(a)
    || roles.account(a)
    || roles.accountManager(a),
  // ورقة تكلفة المصنع — بلازور ProductForm: ShowCost == CanEditCost ==
  // Admin | AccountManager | Account | factory (نفس المجموعة رؤيةً وتحريرًا)
  canSeeCostSheet: (a) => roles.admin(a) || roles.accountManager(a) || roles.account(a) || roles.factory(a),
  canEditCostSheet: (a) => roles.admin(a) || roles.accountManager(a) || roles.account(a) || roles.factory(a),
  // بدائل المصنع — بلازور ProductForm.razor:3961-3974 + ProductService.cs:52-58:
  // العرض هنا لأدوار ShowCost؛ الإدارة (إضافة/تعديل/حذف) factory | Account
  // (+ Admin)؛ الاعتماد/الرفض AccountManager | SalesManager (+ Admin)
  canSeeAlternatives: (a) => roles.admin(a) || roles.accountManager(a) || roles.account(a) || roles.factory(a),
  // قاعدة بيومى الجديدة: اقتراح/إضافة بديل دائمًا للمصنع والأدمن
  // والمحاسب ومدير الحسابات حتى بعد التسعير؛ مدير المصنع خارجها قصدًا.
  canManageAlternatives: (a) => roles.admin(a) || roles.accountManager(a)
    || roles.account(a) || roles.factory(a),
  canApproveAlternatives: (a) => roles.admin(a) || roles.accountManager(a) || roles.salesManager(a),
  // إجراءات عمل التسعير — بوابة ProductService.EnsureProductWorkflow
  // في بلازور لمسارات الخدمة الخاصة (طلب تعديل بيع/تكلفة واعتماداهما):
  // Admin أو AccountManager أو SalesManager أو Claim ‏frm_ProductList:Edit.
  // الانتقالات المباشرة لا تمر بها في بلازور (تُكتب من النموذج مباشرة)،
  // ومطابقة AllowedRole لكل انتقال تُفرض من بيانات الجدول نفسه.
  canUsePricingWorkflow: (a) => roles.admin(a) || roles.accountManager(a) || roles.salesManager(a)
    || hasClaim(a, 'frm_ProductList:Edit'),
  // متغيرات المواصفات (Spec): الحفظ جزء من تعديل المنتج (مكونات/منتج)
  // ومن إدارة البدائل (متغيرات البديل) — اتحاد البوابتين كما يفتح
  // بلازور النموذج نفسه للفئتين
  canEditSpecVariables: (a) => products.canEdit(a) || products.canManageAlternatives(a),
};

const priceList = {
  canView: (a) => roles.admin(a) || hasClaim(a, 'frm_PriceList:View'),
  // أسعار بيع قائمة الأسعار بنفس قائمة السماح الستة (كانت «غير
  // المصنع» أوسع من بلازور فتسرّب البيع لأي حامل مطالبة عرض).
  canSeeSalePrices: (a) => products.canViewSalePrice(a),
  canSeeCosts: (a) => roles.admin(a) || roles.accountManager(a) || roles.account(a),
  canEditSalePrice: (a) => roles.admin(a) || roles.accountManager(a),
  canEditCost: (a) => roles.admin(a) || roles.accountManager(a) || roles.account(a),
  canRequestPriceChange: (a) => priceList.canView(a)
    && priceList.canSeeSalePrices(a)
    && !priceList.canSeeCosts(a),
  canViewHistory: (a) => roles.admin(a) || roles.accountManager(a),
  canReviewRequests: (a) => roles.admin(a) || roles.accountManager(a) || roles.salesManager(a),
  canExport: (a) => roles.admin(a) || roles.accountManager(a),
};

const generalTasks = {
  // إنشاء التكليفات العامة — بلازور GeneralTaskPermissions.CanCreate
  // (Services/GeneralTaskPermissions.cs:24): الأدوار الثلاثة
  // (GeneralManager/AccountManager/Admin) أو حامل Claim الإنشاء.
  // ملحوظة: Claim بلازور الحرفي هو frm_GeneralTasks:Create، بينما مجموعة
  // Claims الـ API تُبنى من UserPermissions بصيغ View/Add/Edit/Delete —
  // فمنح نفس صف الصلاحية يظهر هنا frm_GeneralTasks:Add؛ تُقبل الصيغتان.
  canCreate: (a) => roles.admin(a) || roles.generalManager(a) || roles.accountManager(a)
    || hasAnyClaim(a, 'frm_GeneralTasks:Create', 'frm_GeneralTasks:Add'),
  // إدارة الكل (رؤية كل التكليفات) — GeneralTaskPermissions.CanManageAll
  // (Services/GeneralTaskPermissions.cs:28): الأدوار الثلاثة فقط.
  canManageAll: (a) => roles.admin(a) || roles.generalManager(a) || roles.accountManager(a),
};

const quotations = {
  isCostOnlyViewer: (a) => roles.productionManager(a) || roles.factory(a),
  canView: (a) => roles.admin(a)
    || quotations.isCostOnlyViewer(a)
    || hasClaim(a, 'frmQuotationsList:View'),
  canAdd: (a) => !quotations.isCostOnlyViewer(a)
    && (roles.admin(a) || hasClaim(a, 'frmQuotationsList:Add')),
  canEdit: (a) => !quotations.isCostOnlyViewer(a)
    && (roles.admin(a) || hasClaim(a, 'frmQuotationsList:Edit')),
  canDelete: (a) => !quotations.isCostOnlyViewer(a)
    && (roles.admin(a) || hasClaim(a, 'frmQuotationsList:Delete')),
  canViewCost: (a) => roles.admin(a)
    || roles.accountManager(a)
    || quotations.isCostOnlyViewer(a),
  canEditCost: (a) => roles.factory(a) && !roles.admin(a),
  canViewSalePrices: (a) => !quotations.isCostOnlyViewer(a),
  canConvert: (a) => quotations.canEdit(a),
  canViewProtectedAccountManager: (a) => roles.admin(a)
    || roles.accountManager(a)
    || roles.account(a),
  canApproveDiscount: (a) => roles.admin(a)
    || roles.accountManager(a)
    || roles.salesManager(a),
  // التسعير التجاري (بند بيومى 4): الأدمن ومدير الحسابات فقط — لا
  // مبيعات ولا مدير مبيعات ولا محاسب، ولا مطالبة شاشة تعوّض الدور.
  // النسبة نفسها لا تصل إلا لهذين الدورين (تُحذف من الاستجابة لغيرهما).
  canCommercialPricing: (a) => roles.admin(a) || roles.accountManager(a),
  // الربح (والتكلفة معه في ملخص التعديل) للأدمن ومدير الحسابات فقط.
  canViewProfit: (a) => roles.admin(a) || roles.accountManager(a),
  // طلب الخصم: من له إضافة/تعديل وليس من أصحاب اعتماد الخصم أنفسهم
  // (الأدمن ومدير الحسابات ومدير المبيعات لا يطلبون خصمًا).
  canRequestDiscount: (a) => !quotations.isCostOnlyViewer(a)
    && (quotations.canAdd(a) || quotations.canEdit(a))
    && !quotations.canApproveDiscount(a),
  canExport: (a) => quotations.canView(a) && !quotations.isCostOnlyViewer(a),
};

const parties = {
  // أسطح الأطراف/العملاء في بلازور — Customers/Index.razor:2359-2362
  // وCustomers/Form.razor:1632-1633: العرض frm_PartiesList:View،
  // الإضافة frm_Parties:Add، التعديل frm_Parties:Edit،
  // الحذف frm_PartiesList:Delete (Admin بديلًا كاصطلاح هذا الملف).
  canView: (a) => roles.admin(a) || hasClaim(a, 'frm_PartiesList:View'),
  canAdd: (a) => roles.admin(a) || hasClaim(a, 'frm_Parties:Add'),
  canEdit: (a) => roles.admin(a) || hasClaim(a, 'frm_Parties:Edit'),
  canDelete: (a) => roles.admin(a) || hasClaim(a, 'frm_PartiesList:Delete'),
  // أسطح دعم النموذج (قوائم مرجعية + فحص الهاتف): أيٌّ من صلاحيات
  // العرض/الإضافة/التعديل — فالنموذج في بلازور يُفتح بالإضافة أو التعديل
  // والقائمة بالعرض.
  canUseForm: (a) => parties.canView(a) || parties.canAdd(a) || parties.canEdit(a),
};

const commissions = {
  // العمولات: بلازور لا يعرّف إلا بوابة العرض frm_Commissions:View
  // (SidebarNav.razor:430، وصفحة /crm/commissions معلّقة) — لا توجد
  // مطالبة اعتماد مستقلة. الكتابات على أفعال النموذج الأربعة القياسية
  // كما في expenses/parties: الإضافة Add، والاعتماد (تعديل حالة)
  // Edit، والحذف Delete، وAdmin بديلًا كاصطلاح هذا الملف.
  canView: (a) => roles.admin(a) || hasClaim(a, 'frm_Commissions:View'),
  canAdd: (a) => roles.admin(a) || hasClaim(a, 'frm_Commissions:Add'),
  canEdit: (a) => roles.admin(a) || hasClaim(a, 'frm_Commissions:Edit'),
  canDelete: (a) => roles.admin(a) || hasClaim(a, 'frm_Commissions:Delete'),
};

const jobOrders = {
  canView: (a) => roles.admin(a)
    || roles.salesManager(a)
    || roles.sales(a)
    || roles.accountManager(a)
    || roles.hrManager(a)
    || roles.productionManager(a)
    || roles.factoryManager(a)
    || roles.factory(a)
    || hasClaim(a, 'frm_JobOrders:View'),
  canSeeAmounts: (a) => roles.admin(a) || roles.accountManager(a) || roles.account(a),
  // تعديل تاريخ التسليم/الاستلام — مدير الإنتاج أُزيل في بلازور بقرار المالك
  // (JobOrders.razor:534-536): مدير عام / مدير مصنع / Claim التعديل فقط.
  canEditDueDate: (a) => roles.admin(a)
    || roles.factoryManager(a)
    || hasClaim(a, 'frm_JobOrders:Edit'),
  canOpenInvoices: (a) => roles.admin(a)
    || roles.factory(a)
    || roles.productionManager(a)
    || roles.factoryManager(a)
    || hasClaim(a, 'frm_PartiesInvoices:View')
    || hasClaim(a, 'frm_SupplierInvoices:View'),
  canViewProtectedAccountManager: (a) => roles.admin(a)
    || roles.accountManager(a)
    || roles.account(a),
};


// Module C — مراجعة الجوب أوردر وورقته وأمر التنفيذ والعينة:
// مرآة بلازور عند 301b3e9 (ExecutionOrderPage بوابة العرض
// والاعتماد، JobOrderSheetAccess، JobOrderReviewService).
// المقعد المعيّن وموظف مبيعات العميل ومسؤول العينة فحوص صفية
// في المتحكم فوق هذه البوابات.
const jobOrder = {
  // الاعتماد الفعلي وأمر التنفيذ: المبيعات بمستوياتها والأدمن.
  canApproveExecution: (a) => roles.admin(a)
    || roles.sales(a)
    || roles.salesManager(a)
    || roles.accountManager(a)
    || roles.generalManager(a),
  // عرض صفحة أمر التنفيذ (ExecutionOrderPage.CanView).
  canViewExecution: (a) => jobOrder.canApproveExecution(a)
    || roles.factory(a)
    || roles.factoryManager(a)
    || roles.productionManager(a)
    || roles.productionOfficer(a)
    || hasClaim(a, 'frm_JobOrders:View'),
  // عرض مراجعة الجوب أوردر: المهندس بالمقعد الصريح على العميل
  // وحده (فحص صفي في المتحكم)، لا بالدور لكل العملاء.
  canViewReview: (a) => jobOrder.canApproveExecution(a)
    || roles.factory(a)
    || roles.factoryManager(a)
    || roles.productionManager(a)
    || roles.productionOfficer(a)
    || hasClaim(a, 'frm_JobOrders:View'),
  // ورقة الجوب أوردر بالأدوار (JobOrderSheetAccess) — وموظف
  // مبيعات العميل نفسه فحص صفي في المتحكم. مدير الحسابات أُضيف
  // بقرار المالك (بند بيومى 3): يعرض الورقة ويطبعها كالأدمن،
  // وطاقم المصنع (factory) ضمن طاقم المصنع والإنتاج.
  canViewSheetByRole: (a) => roles.admin(a)
    || roles.accountManager(a)
    || roles.productionManager(a)
    || roles.factoryManager(a)
    || roles.factory(a)
    || roles.productionOfficer(a)
    || hasClaim(a, 'frm_JobOrderSheet:View'),
  // اختيار منتجات لورقة الجوب أوردر بلا ربط إلزامي بفاتورة
  // وطباعتها (بند بيومى 3): نفس بوابة الورقة تمامًا — أصحاب
  // صلاحيتها وطاقم الإنتاج والمصنع ومهندسا التصميم والتنفيذ
  // ومدير الحسابات والأدمن — مضافًا إليها موظف المبيعات محصورًا
  // في عملائه فقط (النطاق الصفي في job-order.logic والاستعلام،
  // والفرض على الخادم قبل أي بحث أو بناء ورقة).
  // اختيار بلا فاتورة/عميل: لا مقعد يقيّده، فيبقى للمهندسين
  // بالدور؛ ورقة فاتورة بعينها بالمقعد الصريح على عميلها.
  canSelectSheetProducts: (a) => jobOrder.canViewSheetByRole(a)
    || roles.designEngineer(a)
    || roles.executionEngineer(a)
    || roles.sales(a),
  // تعيين/تغيير مهندس التنفيذ بالأدوار (بند بيومى 2): الأدمن
  // ومدير المصنع دائمًا، قبل اعتماد العميل وبعده. مهندس التصميم
  // المسند ومهندس التنفيذ الحالي فحصان صفيان بحالة الاعتماد في
  // job-order.logic/المتحكم.
  canAssignExecutionByRole: (a) => roles.admin(a)
    || roles.factoryManager(a),
  // الاسم القديم باقٍ مرادفًا حتى لا ينكسر أي مستدعٍ خارجي.
  canChangeExecutionAfterClientApproval: (a) => jobOrder.canAssignExecutionByRole(a),
  // إرسال دفعة القشرة والدهان وقرارها: _canPlan في صفحة الخطة.
  canPlanSample: (a) => roles.admin(a) || roles.productionManager(a),
  // تسليم العينة بالأدوار (صفحة الخطة) — والمسؤول فحص صفي.
  canDeliverSampleByRole: (a) => roles.admin(a)
    || roles.productionManager(a)
    || roles.factory(a)
    || roles.factoryManager(a),
  // معرض صور Job Order (بند بيومى 5، مصدر صور الويب):
  // العرض لمدير المصنع أو مدير الإنتاج أو الأدمن أو صاحب
  // frm_EngineerTasks:View، ومهندس التصميم/التنفيذ المسند
  // لهذا العميل فحص صفي في job-order.gallery والمتحكم.
  // التعديل بحسب الخانة والإسناد هناك؛ صلاحية تعديل وحدها
  // لا تتجاوز الإسناد والمبيعات لا تعدل. الاعتماد والإعفاء
  // لمديري المصنع والإنتاج والأدمن فقط.
  canViewGallery: (a) => roles.admin(a)
    || roles.factoryManager(a)
    || roles.productionManager(a)
    || hasClaim(a, 'frm_EngineerTasks:View'),
  canEditGalleryByRole: (a) => roles.admin(a)
    || roles.factoryManager(a)
    || roles.productionManager(a),
  canApproveGallery: (a) => roles.admin(a)
    || roles.factoryManager(a)
    || roles.productionManager(a),
  canAddGalleryByRole: (a) => roles.admin(a)
    || roles.factoryManager(a)
    || roles.productionManager(a),
  // إعفاء المدير عن خانة صورة مطلوبة: مديرا المصنع والإنتاج
  // والأدمن فقط، بسبب إلزامي.
  canExemptGallerySlot: (a) => roles.admin(a)
    || roles.factoryManager(a)
    || roles.productionManager(a),
  canExceptionGallerySlot: (a) => jobOrder.canExemptGallerySlot(a),
  // طلب رأي من ملف الجوب أوردر: الأدمن والمصنع ومدير المصنع
  // ومدير الإنتاج فقط، ويُرسل لمهندسي التنفيذ ومديري المصنع
  // والإنتاج المختارين وحدهم — لا يصل للمبيعات ولا يقفل
  // المراجعة ولا يغيّر التكلفة (إشعار فقط).
  canRequestOpinion: (a) => roles.admin(a)
    || roles.factory(a)
    || roles.factoryManager(a)
    || roles.productionManager(a),
  // إعادة المراجعة لمهندس التنفيذ بعد الإغلاق: مديرا المصنع
  // والإنتاج والأدمن فقط (الفرض في المتحكم).
  canReopenClosedReview: (a) => roles.admin(a)
    || roles.factoryManager(a)
    || roles.productionManager(a),
};

// DeliveryPermissions.cs is the source of truth for this matrix.
const delivery = {
  canView: (a) => roles.admin(a)
    || roles.accountManager(a)
    || roles.account(a)
    || roles.sales(a)
    || roles.user(a)
    || roles.deliveryOfficer(a)
    || hasClaim(a, 'frmInvoiceDeliveryStatus:View'),
  canSeeAmounts: (a) => roles.admin(a)
    || roles.accountManager(a)
    || roles.account(a)
    || roles.sales(a),
  canEditFull: (a) => roles.admin(a)
    || roles.accountManager(a)
    || roles.sales(a)
    || hasClaim(a, 'frmInvoiceDeliveryStatus:Edit'),
  canConfirm: (a) => roles.admin(a)
    || roles.sales(a)
    || roles.user(a)
    || roles.deliveryOfficer(a)
    || hasClaim(a, 'frmInvoiceDeliveryStatus:Deliver'),
  canOverrideRemaining: (a) => roles.admin(a) || roles.accountManager(a),
  canPrint: (a) => delivery.canView(a),
  // رؤية تاريخ الاستحقاق الحقيقي المتفق عليه (DeliveryPermissions.cs — CanSeeRealDeliveryDate):
  // من عداهم يرونه منقوصًا هامش الأيام عند العرض فقط (shared/delivery-dates.js).
  canSeeRealDate: (a) => roles.admin(a)
    || roles.accountManager(a)
    || roles.sales(a)
    || roles.generalManager(a)
    || roles.deliveryOfficer(a),
};

// PurchaseReceiptStatus.razor role/claim matrix.
const purchaseReceipts = {
  canView: (a) => roles.admin(a)
    || roles.generalManager(a)
    || roles.accountManager(a)
    || roles.sales(a)
    || roles.user(a)
    || roles.factory(a)
    || roles.productionManager(a)
    || roles.factoryManager(a)
    || hasClaim(a, 'frm_PurchaseReceiptStatus:View')
    || hasClaim(a, 'frm_SupplierInvoices:View'),
  canSeeAmounts: (a) => roles.admin(a)
    || roles.accountManager(a)
    || roles.factory(a)
    || roles.productionManager(a)
    || roles.factoryManager(a)
    || hasClaim(a, 'frm_SupplierInvoices:View'),
  canOpenInvoice: (a) => roles.admin(a)
    || roles.factory(a)
    || roles.productionManager(a)
    || roles.factoryManager(a)
    || hasClaim(a, 'frm_SupplierInvoices:View'),
  canConfirm: (a) => purchaseReceipts.canView(a)
    && (roles.admin(a)
      || roles.generalManager(a)
      || roles.factory(a)
      || roles.productionManager(a)
      || roles.factoryManager(a)
      || hasClaim(a, 'frm_PurchaseReceiptStatus:Edit')),
};

// FactoryPurchases.razor + InvoiceForm purchase-create policy.
const factoryPurchases = {
  canView: (a) => invoices.canViewPurchases(a),
  canCreate: (a) => roles.admin(a)
    || roles.factory(a)
    || hasClaim(a, 'frm_SupplierInvoices:View'),
  canSeeAmounts: (a) => roles.admin(a)
    || roles.accountManager(a)
    || roles.account(a)
    || roles.factory(a)
    || roles.productionManager(a)
    || roles.factoryManager(a)
    || hasClaim(a, 'frm_SupplierInvoices:View'),
  canReceive: (a) => roles.admin(a)
    || roles.generalManager(a)
    || roles.factory(a)
    || roles.productionManager(a)
    || roles.factoryManager(a)
    || hasClaim(a, 'frm_PurchaseReceiptStatus:Edit')
    || hasClaim(a, 'frm_SupplierInvoices:View'),
  canCancel: (a) => roles.admin(a) || roles.accountManager(a),
  canOpenInvoice: (a) => invoices.canViewPurchases(a),
  canOpenJobOrder: (a) => jobOrders.canView(a),
};

const additionalCharges = {
  canView: (a) => roles.admin(a)
    || roles.accountManager(a)
    || roles.account(a)
    || hasClaim(a, 'frmInspectionCharge:View'),
  canCreate: (a) => roles.admin(a)
    || roles.accountManager(a)
    || roles.account(a)
    || hasClaim(a, 'frmInspectionCharge:Add')
    || hasClaim(a, 'frmInvoices:Add'),
  canEdit: (a) => roles.admin(a)
    || roles.accountManager(a)
    || roles.account(a)
    || hasClaim(a, 'frmInspectionCharge:Edit'),
  canDelete: (a) => roles.admin(a)
    || roles.accountManager(a)
    || hasClaim(a, 'frmInspectionCharge:Delete')
    || hasClaim(a, 'frmInvoices:Delete'),
  canApply: (a) => additionalCharges.canEdit(a),
  canMarkNonRefundable: (a) => additionalCharges.canEdit(a),
  canSeeAmounts: (a) => additionalCharges.canView(a),
};

// CustomerCarePermissions.cs role/claim matrix.
const customerCare = {
  canView: (a) => roles.customerService(a)
    || roles.admin(a)
    || roles.accountManager(a)
    || roles.salesManager(a)
    || roles.generalManager(a)
    || roles.account(a)
    || hasClaim(a, 'frm_CustomerCare:View'),
  canLog: (a) => customerCare.canView(a),
  canViewAll: (a) => roles.admin(a)
    || roles.accountManager(a)
    || roles.salesManager(a)
    || roles.generalManager(a)
    || roles.account(a),
  canExport: (a) => roles.admin(a)
    || roles.accountManager(a)
    || roles.salesManager(a)
    || roles.generalManager(a)
    || hasClaim(a, 'frm_CustomerCare:Export'),
  canHide: (a) => customerCare.canViewAll(a),
};

// Shared reports policy foundation. Individual reports still use their exact
// Blazor form claim and never rely on Flutter visibility alone.
const reports = {
  canViewExecutiveCockpit: (a) => roles.admin(a)
    || hasClaim(a, 'frm_ExecutiveCockpit:View'),
  // بوابات القوائم المالية بحرفيات بلازور الحقيقية لكل قائمة على حدة
  // (IncomeStatement.razor:1118-1120 / CashFlowStatement.razor:901-903 /
  // BalanceSheet.razor:697-700) — الأسماء المخترعة السابقة
  // (frm_BalanceSheet/frm_IncomeStatement/frm_CashFlowStatement) لا توجد في
  // كتالوج بلازور ولا يمكن منحها أصلًا، فأُزيلت بوابتها الموحدة.
  canViewIncomeStatement: (a) => roles.admin(a)
    || hasAnyClaim(a, 'frmIncomeStatement:View', 'frmCashBoxDashboard:View'),
  canViewCashFlow: (a) => roles.admin(a)
    || hasAnyClaim(a, 'frm_CashFlowNew:View', 'frmCashBoxDashboard:View'),
  canViewBalanceSheet: (a) => roles.admin(a)
    || hasAnyClaim(a, 'frmIncomeStatement:View', 'rpt_IncomeStatement:View', 'frmCashBoxDashboard:View'),
  canViewSalesAnalytics: (a) => roles.admin(a)
    || roles.generalManager(a)
    || roles.accountManager(a)
    || roles.salesManager(a)
    || hasClaim(a, 'rpt_SalesAnalytics:View')
    || hasClaim(a, 'frm_SalesAnalytics:View'),
  canExportExecutiveCockpit: (a) => reports.canViewExecutiveCockpit(a),
  // كشف حساب العملاء والموردين (قرار المالك 2026-12-22،
  // AppAuthorization.CanViewPartyStatement حرفيًا): الأدمن ومدير
  // الحسابات والمحاسب بصيغتي دوره (Account/Accountant) فقط —
  // لا Claims ولا GeneralManager ولا AccountsManager.
  canViewPartyStatement: (a) => roles.admin(a)
    || roles.accountManager(a)
    || roles.account(a),
};

// ============================================================
// Phase 0 — بوابات الوحدات المالية/الإدارية التي كانت مفتوحة،
// بمرآة حرّاس بلازور F-09 (AppAuthorization.HasClaim: دور Admin أو الـ Claim نفسه).
// أسماء الـ Claims مطابقة حرفيًا لما في بلازور؛ القراءات واسعة كشاشات بلازور والكتابات مقيدة.
// ============================================================
const cashbox = {
  canView: (a) => roles.admin(a)
    || roles.accountManager(a)
    || roles.account(a)
    || hasAnyClaim(a, 'frmCashBox:View', 'frmCashBoxDashboard:View', 'frmCashBoxTransactions:View', 'frm_CashBoxTransaction:View', 'frm_TotalInOutNetCashBox:View', 'frmCashBoxSummary:View'),
  // إنشاء حركة خزينة أو تحويل بين الصناديق = عملية يدوية على الخزينة (CashBoxService F-09).
  canCreateTransaction: (a) => roles.admin(a) || hasClaim(a, 'frm_CashBoxManual:Add'),
  canAddBox: (a) => roles.admin(a) || hasClaim(a, 'frmCashBox:Add'),
  canEditBox: (a) => roles.admin(a) || hasClaim(a, 'frmCashBox:Edit'),
  canDeleteBox: (a) => roles.admin(a) || hasClaim(a, 'frmCashBox:Delete'),
};

const payroll = {
  // نفس مجموعة عرض PayrollList.razor في بلازور.
  canView: (a) => roles.admin(a)
    || roles.hrManager(a)
    || roles.accountManager(a)
    || roles.account(a)
    || isRole(a, 'AccountsManager')
    || hasAnyClaim(a, 'frmPayrollProcessor:View', 'frm_Payroll:View'),
  // استثناء الذات — قائمة مرتبات موظف (GET /employee/:employeeId):
  // المدير كما هو، وغير المدير لا يمر إلا إذا كان الموظف المطلوب هو
  // موظفه المرتبط بالتوكن (Users.employeeID) نفسه.
  canViewOrSelfEmployee: (a, req) => payroll.canView(a)
    || (Number(a?.employeeId) > 0
      && Number(req?.params?.employeeId) === Number(a.employeeId)),
  // استثناء الذات — قسيمة مفردة (GET /:id): البوابة تمرّر المدير أو أي
  // مستخدم مربوط بموظف، وفحص الملكية الفعلي (المرتب يخص موظف التوكن)
  // يتم داخل المتحكم بعد جلب المرتب — غير المربوط يبقى 403 هنا.
  canViewOrLinked: (a) => payroll.canView(a) || Number(a?.employeeId) > 0,
  // الاعتماد/الدفع في بلازور: Admin/AccountManager/AccountsManager — وأضيف HrManager كمشغّل للمرتبات.
  canMutate: (a) => roles.admin(a)
    || roles.hrManager(a)
    || roles.accountManager(a)
    || isRole(a, 'AccountsManager'),
  // Module K — مرآة AppAuthorization في ويب 301b3e9 حرفيًا:
  // المعالجة/الحفظ (CanProcessPayroll): Admin أو HrManager/HRManager
  // أو AccountManager/AccountsManager أو frm_Payroll:Edit.
  canProcess: (a) => roles.admin(a)
    || roles.hrManager(a)
    || roles.accountManager(a)
    || isRole(a, 'AccountsManager')
    || hasClaim(a, 'frm_Payroll:Edit'),
  // الاعتماد/الرفض (CanApprovePayroll): Admin وAccountManager فقط —
  // لا محاسب ولا مدير موارد ولا AccountsManager بصيغتها الأخرى.
  canApprove: (a) => roles.admin(a) || roles.accountManager(a),
  // الصرف (CanPayPayroll): الاعتماد نفسه مضافًا إليه المحاسب
  // بصيغتي دوره Account/Accountant («الصرف ايضا للمحاسب»).
  canPay: (a) => roles.admin(a)
    || roles.accountManager(a)
    || roles.account(a),
};

const offPayroll = {
  // دخول/إنشاء/إلغاء دفعة خارج الراتب في بلازور = CanEnterPayroll
  // (PayrollService.cs:69): أدوار عرض الرواتب أو أيٌّ من مطالبات عرض
  // الوحدة الثلاث المستخدمة عبر صفحاتها.
  canEnter: (a) => roles.admin(a)
    || roles.hrManager(a)
    || roles.accountManager(a)
    || roles.account(a)
    || isRole(a, 'AccountsManager')
    || hasAnyClaim(a, 'frm_Payroll:View', 'frmPayrollProcessor:View', 'frm_PayrollPayment:View'),
  // الاعتماد/الرفض/الصرف: بوابة عمليات الرواتب نفسها، ويبقى حارس
  // المراجع الأضيق (Admin/AccountManager) مطبقًا داخل المحرك.
  canReviewOrPay: (a) => payroll.canMutate(a),
  // Module K: فصل الاعتماد عن الصرف كما في الويب — الاعتماد
  // Admin/AccountManager فقط، والصرف يزيد عليه المحاسب.
  canApprove: (a) => payroll.canApprove(a),
  canPay: (a) => payroll.canPay(a),
};

const expenses = {
  // ExpenseService/ExpensesList في بلازور: العرض بـ frm_ExpensesList:View،
  // والنموذج frm_Expenses:Add/Edit، وحذف القائمة frm_ExpensesList:Delete.
  canView: (a) => roles.admin(a) || hasClaim(a, 'frm_ExpensesList:View'),
  canAdd: (a) => roles.admin(a) || hasClaim(a, 'frm_Expenses:Add'),
  canEdit: (a) => roles.admin(a) || hasClaim(a, 'frm_Expenses:Edit'),
  canDelete: (a) => roles.admin(a) || hasClaim(a, 'frm_ExpensesList:Delete'),
  // إنشاء مجموعة في خدمة بلازور مشروط بـ frm_ExpensesGroup:Add فقط
  // (ExpenseService.cs:970) — لا بديل frm_Expenses:Add.
  canAddGroup: (a) => roles.admin(a)
    || hasClaim(a, 'frm_ExpensesGroup:Add'),
};

const personalAccounts = {
  // PersonalAccountsList/PersonalAccountForm في بلازور (لاحظ: بلا شرطة سفلية بعد frm).
  canView: (a) => roles.admin(a) || hasClaim(a, 'frmPersonalAccounts:View'),
  canAdd: (a) => roles.admin(a) || hasClaim(a, 'frmPersonalAccounts:Add'),
  canEdit: (a) => roles.admin(a) || hasClaim(a, 'frmPersonalAccounts:Edit'),
  canDelete: (a) => roles.admin(a) || hasClaim(a, 'frmPersonalAccounts:Delete'),
};

const settings = {
  // لا يوجد Claim مطابق في بلازور لبيانات الشركة/الإصدار — البوابة بالأدوار، والتعديل للأدمن فقط.
  canView: (a) => roles.admin(a) || roles.accountManager(a) || roles.account(a),
  canManage: (a) => roles.admin(a),
};

// ============================================================
// مرحلة صفر الموارد البشرية — بوابات كتابات كانت مفتوحة لأي جلسة.
// أسماء الـ Claims مطابقة لبلازور: frm_Employees (نموذج الموظف)،
// frm_EmpolyeeShifts (بخطئها الإملائي كما في بلازور)، frmEmployeeLoans.
// القراءات تبقى لأي جلسة مصادَقة (شاشات أخرى تعتمد عليها كقوائم اختيار).
// ============================================================
const employees = {
  canCreate: (a) => roles.admin(a) || roles.hrManager(a) || hasClaim(a, 'frm_Employees:Add'),
  canEdit: (a) => roles.admin(a) || roles.hrManager(a) || hasClaim(a, 'frm_Employees:Edit'),
  // الراتب الأساسي (قرار المالك 2026-12-20، بلازور
  // AppAuthorization.CanViewEmployeeBasicSalary): الأدمن أو حامل
  // frm_EmployeeBasicSalary:View الممنوحة للشخص بعينه فقط — لا دور
  // آخر (HR/مدير حسابات/مدير عام) يعوّضها، ولا علاقة لها بالرواتب.
  canViewBasicSalary: (a) => roles.admin(a)
    || hasClaim(a, 'frm_EmployeeBasicSalary:View'),
};

const shifts = {
  canCreate: (a) => roles.admin(a) || roles.hrManager(a) || hasClaim(a, 'frm_EmpolyeeShifts:Add'),
  canEdit: (a) => roles.admin(a) || roles.hrManager(a) || hasClaim(a, 'frm_EmpolyeeShifts:Edit'),
  canDelete: (a) => roles.admin(a) || roles.hrManager(a) || hasClaim(a, 'frm_EmpolyeeShifts:Delete'),
  // عرض جدول ورديات مستخدم آخر: مديرو الحضور/الموارد فقط.
  canViewOthersSchedule: (a) => roles.admin(a)
    || roles.hrManager(a)
    || roles.accountManager(a)
    || roles.generalManager(a),
};

const employeePenalties = {
  // إنشاء الجزاءات بالأدوار الأربعة المعتمدة من المالك (قرارات التصميم):
  // Admin / GeneralManager / AccountManager / ProductionManager —
  // SalesManager خارج القائمة عمدًا. الإملاء الرسمي AccountManager فقط.
  canCreateByRole: (a) => roles.admin(a)
    || roles.generalManager(a)
    || roles.accountManager(a)
    || roles.productionManager(a),
  // رؤية الكل في القوائم: الأدوار الأربعة + مدير الموارد البشرية
  // + عمليات الموارد البشرية (بيومى): HrOperation يرى كل الجزاءات
  // عرضًا فقط — لا اعتماد ولا رفض ولا تعديل/إلغاء ولا إنشاء، ولو
  // حمل مطالبة توقيع مباشر أو كان مديرًا مباشرًا/منشئًا للصف.
  canViewAll: (a) => roles.admin(a)
    || roles.generalManager(a)
    || roles.accountManager(a)
    || roles.productionManager(a)
    || roles.hrManager(a)
    || roles.hrOperation(a),
  // مشاهد فقط بحكم الدور: يُفرض في متحكم الجزاءات على كل مسار
  // كتابة (إنشاء/اعتماد/رفض/إلغاء/محاكاة) قبل أي بوابة أخرى.
  isReadOnlyViewer: (a) => roles.hrOperation(a),
  // ── «التوقيع المباشر» (frm_EmployeePenalties:DirectSign) ──────────
  // حقيقة نظام المطالبات (موثقة في الدراسة §١.٣/§١.٤): المطالبات تُبنى
  // لكل طلب في core/auth.middleware.js من UserPermissions ⨝ Permissions
  // بأربعة أفعال ثابتة فقط (CanView/CanAdd/CanEdit/CanDelete) فتتولد
  // المطالبات بصيغة `${FormName}:View|Add|Edit|Delete` — لا يوجد عمود
  // ولا مسار يمكنه حمل لاحقة حرة مثل `:DirectSign`. أقرب آلية قائمة
  // بلا أي تغيير مخطط: صف Permissions مستقل يحمل الاسم في FormName
  // نفسه. لذلك يُقبل التوقيع المباشر بأي من الصور التالية:
  //   1) المطالبة الحرفية `frm_EmployeePenalties:DirectSign` إن وُجدت
  //      في مجموعة المطالبات (توافق مستقبلي/خارجي).
  //   2) مطالبة `frm_EmployeePenaltiesDirectSign:View` — وهي الصورة
  //      القابلة للتخزين فعليًا اليوم: ينشئ الأدمن صف صلاحية
  //      FormName='frm_EmployeePenaltiesDirectSign' ويمنح CanView=1
  //      لمن يشاء من شاشة الصلاحيات الحالية، فيبني auth.middleware
  //      المطالبة تلقائيًا.
  //   3) كائن الصلاحيات نفسه (auth.permissions) لنفس الصف بـ canView.
  DIRECT_SIGN_CLAIM: 'frm_EmployeePenalties:DirectSign',
  DIRECT_SIGN_FORM: 'frm_EmployeePenaltiesDirectSign',
  hasDirectSignClaim: (a) => hasClaim(a, 'frm_EmployeePenalties:DirectSign')
    || hasClaim(a, 'frm_EmployeePenaltiesDirectSign:View')
    || a?.permissions?.frm_EmployeePenaltiesDirectSign?.canView === true,
};

const attendance = {
  // سجلات البصمة الخام — عائلة مديري الحضور في الـ API (Admin/SalesManager/
  // AccountManager/Account/HrManager) ∪ Claim عرض بلازور frm_Attendance:View.
  canViewRawLogs: (a) => roles.admin(a)
    || roles.salesManager(a)
    || roles.accountManager(a)
    || roles.account(a)
    || roles.hrManager(a)
    || hasClaim(a, 'frm_Attendance:View'),
  // الكتابة اليدوية اليومية — مجموعة صفحة بلازور ManualDailyAttendancePage
  // حرفيًا: Admin ∨ HrManager ∨ HRManager ∨ AccountManager ∨ Account
  // ∨ claim frm_Attendance:Edit. SalesManager خارجها عمدًا كما في بلازور.
  canManualWrite: (a) => roles.admin(a)
    || roles.accountManager(a)
    || roles.account(a)
    || roles.hrManager(a)
    || hasClaim(a, 'frm_Attendance:Edit'),
  // Module K — استيراد/معالجة البصمة: بوابة BiometricImportPage
  // في الويب حرفيًا: Admin/HrManager/HRManager/AccountManager/
  // Account أو frm_ImportBiometric:View.
  canImportBiometric: (a) => roles.admin(a)
    || roles.hrManager(a)
    || roles.accountManager(a)
    || isRole(a, 'Account')
    || hasClaim(a, 'frm_ImportBiometric:View'),
  // التقرير الشهري للحضور وتصديره: عائلة مديري الحضور أو مطالبة
  // عرض الحضور/تقرير الرواتب (صفحة الويب Authorize فقط وخدمتها
  // بلا بوابة — إغلاق مقصود على نمط إصلاح تقرير الرواتب الشهري).
  canViewMonthlyReport: (a) => roles.admin(a)
    || roles.hrManager(a)
    || roles.accountManager(a)
    || roles.account(a)
    || roles.salesManager(a)
    || hasAnyClaim(a, 'frm_Attendance:View', 'frmPayrollReport:View'),
};

const loans = {
  // إنشاء السلفة في بلازور (LoansPage) بـ frmEmployeeLoans:Add، والإلغاء بـ :Delete.
  canCreate: (a) => roles.admin(a)
    || roles.hrManager(a)
    || roles.accountManager(a)
    || isRole(a, 'AccountsManager')
    || hasClaim(a, 'frmEmployeeLoans:Add'),
  // تعديل أقساط السلفة (تأجيل/تجزئة/تعديل قسط) بـ frmEmployeeLoans:Edit — نفس أدوار الإنشاء/الإلغاء.
  canEdit: (a) => roles.admin(a)
    || roles.hrManager(a)
    || roles.accountManager(a)
    || isRole(a, 'AccountsManager')
    || hasClaim(a, 'frmEmployeeLoans:Edit'),
  canCancel: (a) => roles.admin(a)
    || roles.hrManager(a)
    || roles.accountManager(a)
    || isRole(a, 'AccountsManager')
    || hasClaim(a, 'frmEmployeeLoans:Delete'),
};

// ============================================================
// Phase 0 — CRM (CRM-11): بوابات وحدات الليدات/الفرص/المهام/التفاعلات.
// مرآة بلازور حرفيًا:
//  - الليدات: LeadsCrmPermissions.cs:9-12 — View/Add/Edit/Delete على
//    frm_LeadsCRM، والتحويل = Edit (CanConvert)، ولوحة الليدات بأدوار
//    CanViewDashboard (Admin/SalesManager/SocialView/GeneralManager/
//    SocialManager).
//  - الفرص: شاشة CrmOpportunities.razor:1147-1150 — View/Add/Edit/Delete
//    على frmNewInteraction (والشاشة نفسها في خريطة الشاشات/القائمة
//    frmSalesPipeline:View — ZakiScreenMap.cs:61)، وإدارة طلبات الإغلاق
//    والغلق المباشر بأدوار Admin/SalesManager/GeneralManager
//    (CrmOpportunities.razor:1151-1152).
//  - المهام: شاشة مهام المتابعة frmDailyTasks:View (ZakiScreenMap.cs:63 +
//    SidebarNav) — لا توجد في بلازور مطالبات Add/Edit/Delete منفصلة
//    للمهام (صفحة CrmTasks بلا بوابات كتابة؛ الاستثناء الوحيد frmTasks:Export
//    للتصدير)، فالكتابة هنا على مطالبة الوحدة نفسها.
//  - التفاعلات: سجل التواصلات frmInteractionsLog:View (ZakiScreenMap.cs:69)
//    والتواصل الجديد frmNewInteraction:View/Add (ZakiScreenMap.cs:62).
//  - رؤية الكل (تجاوز النطاق الذاتي): مديرو CRM في بلازور — Admin/
//    GeneralManager/AccountManager (B2bCrmPermissions.CanViewAll) +
//    SalesManager (CanViewDashboard + إدارة الإغلاق). من عداهم — ولو حمل
//    مطالبة الوحدة — نطاقه ذاتي من جلسته (MyLeads.razor:513-521).
// ============================================================
const crmViewAll = (a) => roles.admin(a)
  || roles.generalManager(a)
  || roles.accountManager(a)
  || roles.salesManager(a);

// مدراء الليدز في بلازور (CrmSecurity.IsLeadManager) وجمهور B2B
// (B2bCrmPermissions.CanView) — لتقارير CRM وسجل التواصلات وملف
// العميل (Module J).
const crmLeadManagers = (a) => roles.admin(a)
  || roles.salesManager(a)
  || roles.generalManager(a)
  || isRole(a, 'SocialManager')
  || roles.accountManager(a);

const crmB2bCanView = (a) => roles.admin(a)
  || roles.accountManager(a)
  || roles.generalManager(a)
  || roles.b2b(a)
  || hasClaim(a, 'frm_B2BCrm:View');

const crm = {
  canViewAll: crmViewAll,
  leads: {
    canView: (a) => roles.admin(a) || hasClaim(a, 'frm_LeadsCRM:View'),
    canAdd: (a) => roles.admin(a) || hasClaim(a, 'frm_LeadsCRM:Add'),
    canEdit: (a) => roles.admin(a) || hasClaim(a, 'frm_LeadsCRM:Edit'),
    canConvert: (a) => roles.admin(a) || hasClaim(a, 'frm_LeadsCRM:Edit'),
    canDelete: (a) => roles.admin(a) || hasClaim(a, 'frm_LeadsCRM:Delete'),
    canViewDashboard: (a) => roles.admin(a)
      || roles.salesManager(a)
      || roles.generalManager(a)
      || isRole(a, 'SocialView')
      || isRole(a, 'SocialManager'),
    canViewAll: crmViewAll,
  },
  opportunities: {
    canView: (a) => roles.admin(a)
      || hasAnyClaim(a, 'frmNewInteraction:View', 'frmSalesPipeline:View'),
    canAdd: (a) => roles.admin(a) || hasClaim(a, 'frmNewInteraction:Add'),
    canEdit: (a) => roles.admin(a) || hasClaim(a, 'frmNewInteraction:Edit'),
    canDelete: (a) => roles.admin(a) || hasClaim(a, 'frmNewInteraction:Delete'),
    canManageClosure: (a) => roles.admin(a)
      || roles.salesManager(a)
      || roles.generalManager(a),
    canDirectClose: (a) => roles.admin(a)
      || roles.salesManager(a)
      || roles.generalManager(a),
    canViewAll: crmViewAll,
  },
  tasks: {
    canView: (a) => roles.admin(a) || hasClaim(a, 'frmDailyTasks:View'),
    canMutate: (a) => roles.admin(a) || hasClaim(a, 'frmDailyTasks:View'),
    canViewAll: crmViewAll,
  },
  interactions: {
    canView: (a) => roles.admin(a)
      || hasAnyClaim(a, 'frmInteractionsLog:View', 'frmNewInteraction:View'),
    canCreate: (a) => roles.admin(a) || hasClaim(a, 'frmNewInteraction:Add'),
    canViewAll: crmViewAll,
    // سجل التواصلات العام — مرآة CrmSecurity.CanViewInteractionsLog
    // في بلازور (301b3e9): مدراء الليدز أو صلاحية السجل أو الفرص
    // أو جمهور B2B (مدراؤه ومختصه وحامل frm_B2BCrm:View).
    canViewLog: (a) => crmLeadManagers(a)
      || hasAnyClaim(a, 'frmInteractionsLog:View', 'frmNewInteraction:View')
      || crmB2bCanView(a),
    canExportLog: (a) => roles.admin(a) || hasClaim(a, 'frmInteractions:Export'),
  },
  // تقارير CRM الاثنا عشر وفهرسها — مرآة CrmSecurity.CanViewCrmReports:
  // مدراء الليدز (Admin/SalesManager/GeneralManager/SocialManager/
  // AccountManager) أو صلاحية لوحة CRM القائمة بصيغتيها.
  reports: {
    canView: (a) => crmLeadManagers(a)
      || hasAnyClaim(a, 'frmCRM_Dashboard:View', 'frmCrmDashboard:View'),
  },
  // ملف العميل الموحد — مرآة CrmCustomerProfile: Admin أو
  // frmClientCard:View أو frm_PartiesList:View، وتبويباته بصلاحياتها.
  clientFile: {
    canView: (a) => roles.admin(a)
      || hasAnyClaim(a, 'frmClientCard:View', 'frm_PartiesList:View'),
    canViewInvoices: (a) => roles.admin(a) || hasClaim(a, 'frm_PartiesInvoices:View'),
    canViewQuotations: (a) => roles.admin(a) || hasClaim(a, 'frmQuotationsList:View'),
    canViewComplaints: (a) => roles.admin(a) || hasClaim(a, 'frm_Complaints_Main:View'),
    // التكلفة والربح داخل تبويب العروض لأصحاب التكلفة فقط
    // (Admin/AccountManager/Accountant/Factory) — لا تُرسل لغيرهم.
    canViewCost: (a) => roles.admin(a)
      || roles.accountManager(a)
      || roles.account(a)
      || roles.factory(a),
  },
  // تقويمي — مرآة MyCalendar: أي مستخدم مسجل يرى جدوله، واختيار
  // موظف آخر أو الكل لـ Admin/SalesManager فقط.
  calendar: {
    canPickEmployee: (a) => roles.admin(a) || roles.salesManager(a),
  },
  b2b: {
    canView: crmB2bCanView,
    canViewAll: (a) => roles.admin(a)
      || roles.accountManager(a)
      || roles.generalManager(a),
    isSpecialist: (a) => roles.b2b(a),
  },
};

// ============================================================
// Phase C — التصنيع (خطط الإنتاج والمراحل): مرآة بوابات بلازور
// ProductionPlanPage.razor:2317-2343 وProductionStageFollowPage.razor:620-631
// وProductionStageImageService.ViewRoles. التعيينات الشخصية (مسؤول مرحلة/
// جودة/مدعو/مقعد تنفيذ) تُفحص داخل الوحدة على الصف نفسه، لا هنا.
// ============================================================
const manufacturing = {
  // _canView في صفحة الخطة: يرى كل الخطط (المبيعات وHR للعرض فقط).
  canViewAllPlans: (a) => roles.admin(a)
    || roles.factory(a)
    || roles.factoryManager(a)
    || roles.productionManager(a)
    || roles.productionOfficer(a)
    || roles.planningManager(a)
    || roles.sales(a)
    || roles.salesManager(a)
    || roles.accountManager(a)
    || roles.generalManager(a)
    || roles.hrManager(a)
    // صلاحية عرض خطط الإنتاج لشخص بعينه (ScreenPermissions في بلازور)
    || hasClaim(a, 'frm_ProductionPlans:View'),
  // _canView في متابعة المراحل: نفس المجموعة + مهندسا التصميم والتنفيذ،
  // ومن عداهم يرى مراحله المعيّن عليها فقط (تُصفّى داخل الوحدة).
  // مهندسا التصميم والتنفيذ بالمقعد الصريح على العميل وحده،
  // لا رؤية كل المراحل بالدور.
  canViewAllStages: (a) => manufacturing.canViewAllPlans(a),
  // رؤية خطة الصيانة (MaintenanceStagePlanService.CanViewPlan +
  // DeliveryPermissions.CanViewMaintenance في بلازور): أصحاب المتابعة
  // أو صلاحية عرض الصيانة لشخص بعينه. مسؤول المرحلة/الجودة يراها
  // بمشاركته الشخصية داخل الوحدة ولو لم يكن من هذه الأدوار.
  canViewMaintenancePlan: (a) => roles.admin(a)
    || roles.productionManager(a)
    || roles.factoryManager(a)
    || roles.productionOfficer(a)
    || roles.factory(a)
    || roles.accountManager(a)
    || roles.deliveryOfficer(a)
    || roles.hrManager(a)
    || roles.sales(a)
    || hasClaim(a, 'frmDeliveryMaintenance:View'),
  // _canPlan / _canEditPlan / _canMove / _canApproveDate في صفحة الخطة.
  canPlan: (a) => roles.admin(a) || roles.productionManager(a),
  canEditPlan: (a) => manufacturing.canPlan(a) || roles.productionOfficer(a),
  // تحريك المرحلة (بدء/إنهاء/تعذر): مسؤولها نفسه أو الأدمن ومديرا
  // المصنع والإنتاج — دور factory العام وحده لا يحرّك أي مرحلة.
  canMove: (a) => roles.admin(a)
    || roles.factoryManager(a)
    || roles.productionManager(a),
  canApproveDate: (a) => roles.admin(a) || roles.productionManager(a),
  // اعتمادا المديرين: صاحب الدور وحده — الأدمن لا يعتمد بدلًا عنهما في بلازور.
  canApproveProduction: (a) => roles.productionManager(a),
  canApproveFactory: (a) => roles.factoryManager(a),
  // الاعتماد بدل الجودة: مدير المصنع أو مسؤول الإنتاج فقط.
  canSubstituteQuality: (a) => roles.factoryManager(a) || roles.productionOfficer(a),
  // رؤية صور المرحلة (ProductionStageImageService.ViewRoles) أو المعيّن عليها.
  canViewStageImagesByRole: (a) => roles.admin(a)
    || roles.factory(a)
    || roles.factoryManager(a)
    || roles.productionManager(a)
    || roles.productionOfficer(a)
    || roles.planningManager(a)
    || roles.designEngineer(a)
    || roles.executionEngineer(a)
    || roles.sales(a)
    || roles.salesManager(a)
    || roles.accountManager(a)
    || roles.account(a)
    || roles.deliveryOfficer(a)
    || roles.hrManager(a)
    || roles.generalManager(a),
};


// ============================================================
// الجوب أوردر (JobSpec) + تسعير المصنع ثلاثي الباقات — مرآة
// Components/Pages/Sales/JobSpec.razor (301b3e9):
//  _canView: Admin|SalesManager|Sales|AccountManager|
//    GeneralManager|ProductionManager|ProductionOfficer|
//    FactoryManager|factory|frm_JobOrders:View|مهندس تصميم/تنفيذ
//  _canAsk (استفسار المصنع): Admin|factory|FactoryManager|
//    ProductionManager
//  _canAnswer (المبيعات: اعتماد بديل/طلب تعديل/استفسار):
//    Admin|Sales|SalesManager|GeneralManager
//  _canPrice (تسعير/بديل/لا يمكن التسعير/التكلفة كما هي):
//    Admin|AccountManager|factory فقط
//  رؤية التكلفة: Admin|AccountManager|Account|factory —
//    المصنع لا يرى سعر بيع أبدًا، والمبيعات لا ترى تكلفة أبدًا،
//    وبطاقات الجوب أوردر بلا أي أسعار لأي دور.
// ============================================================
const jobSpec = {
  canView: (a) => roles.admin(a)
    || roles.salesManager(a)
    || roles.sales(a)
    || roles.accountManager(a)
    || roles.generalManager(a)
    || roles.productionManager(a)
    || roles.productionOfficer(a)
    || roles.factoryManager(a)
    || roles.factory(a)
    || roles.designEngineer(a)
    || roles.executionEngineer(a)
    || isRole(a, 'مهندس تصميم', 'مهندس تنفيذ', 'مهندس تنفيد')
    || hasClaim(a, 'frm_JobOrders:View'),
  canAsk: (a) => roles.admin(a)
    || roles.factory(a)
    || roles.factoryManager(a)
    || roles.productionManager(a),
  canAnswer: (a) => roles.admin(a)
    || roles.sales(a)
    || roles.salesManager(a)
    || roles.generalManager(a),
  canPrice: (a) => roles.admin(a)
    || roles.accountManager(a)
    || roles.factory(a),
  // اقتراح بديل في الجوب أوردر: المصنع والأدمن والمحاسب ومدير
  // الحسابات دائمًا حتى بعد التسعير؛ مدير المصنع خارجها قصدًا،
  // والمحاسب يحتاج canView لفتح الشاشة (يُفرض في المسار).
  canProposeAlternative: (a) => roles.admin(a)
    || roles.accountManager(a)
    || roles.account(a)
    || roles.factory(a),
  canSeeCost: (a) => roles.admin(a)
    || roles.accountManager(a)
    || roles.account(a)
    || roles.factory(a),
  canSeeInvoices: (a) => roles.admin(a)
    || hasClaim(a, 'frm_PartiesInvoices:View'),
  canOpenExecution: (a) => jobSpec.canView(a),
};

// ============================================================
// وحدة L — إكمالات التطابق المتنوعة (2026-12-22): بوابات
// بمرآة بلازور حرفيًا لكل سطح جديد.
// ============================================================
const misc = {
  // إدارة B2B — B2BPermissions.CanManage في بلازور:
  // Admin/GeneralManager/AccountManager أو Claim ‏B2B:View.
  canManageB2b: (a) => roles.admin(a)
    || roles.generalManager(a)
    || roles.accountManager(a)
    || hasClaim(a, 'B2B:View'),
  // سجل التدقيق — AuditPermissions في بلازور: العرض
  // Admin/AccountManager أو frm_AuditViewer:View، والتصدير
  // Admin أو frm_AuditViewer:Export (الحذف/التطهير لا يُبنى
  // في الموبايل — إجراء مدمّر يبقى في الويب).
  canViewAudit: (a) => roles.admin(a)
    || roles.accountManager(a)
    || hasClaim(a, 'frm_AuditViewer:View'),
  canExportAudit: (a) => roles.admin(a)
    || hasClaim(a, 'frm_AuditViewer:Export'),
  // لوحة التسويق — MarketingDashboard.razor: الأدوار الستة.
  canViewMarketing: (a) => roles.admin(a)
    || roles.generalManager(a)
    || roles.salesManager(a)
    || roles.accountManager(a)
    || isRole(a, 'SocialManager')
    || isRole(a, 'SocialView'),
  // متغيرات المنتج — صفحة Admin/ProductVariables في بلازور
  // بلا بوابة Claim ظاهرة؛ إدارة قوائم المواصفات عمل إداري
  // للمصنع والإدارة، فالبوابة Admin/factory أو Claim المنتجات.
  canManageProductVariables: (a) => roles.admin(a)
    || roles.factory(a)
    || hasClaim(a, 'frm_Products:Edit'),
  // الفروع — Admin/Branches في بلازور: Admin فقط عرضًا وإدارة.
  canManageBranches: (a) => roles.admin(a),
  // بيانات الشركة — CompanyInfoPage: frm_CompanyInfo:View/Add/Edit
  // (Admin بديلًا كاصطلاح هذا الملف).
  canViewCompanyInfo: (a) => roles.admin(a) || hasClaim(a, 'frm_CompanyInfo:View'),
  canEditCompanyInfo: (a) => roles.admin(a)
    || hasAnyClaim(a, 'frm_CompanyInfo:Edit', 'frm_CompanyInfo:Add'),
  // سلف العملاء — CustomerAdvances.razor: الإضافة
  // frmInvoices:Add والحذف frmInvoices:Delete أو Admin.
  canAddAdvance: (a) => roles.admin(a) || hasClaim(a, 'frmInvoices:Add'),
  canDeleteAdvance: (a) => roles.admin(a) || hasClaim(a, 'frmInvoices:Delete'),
  // أنواع الشكاوى والتصدير — ComplaintPermissions في بلازور:
  // إدارة الأنواع Admin/SalesManager/GeneralManager،
  // والتصدير يضيف AccountManager.
  canManageComplaintTypes: (a) => roles.admin(a)
    || roles.salesManager(a)
    || roles.generalManager(a),
  canExportComplaints: (a) => roles.admin(a)
    || roles.accountManager(a)
    || roles.salesManager(a)
    || roles.generalManager(a),
};

// ============================================================
// مركز تقارير المصنع + لوحة متابعة التصنيع + إدارة المراحل
// (MODULE I) — مرآة حرفية لبوابات بلازور 301b3e9:
// Services/FactoryReportsService.cs (CanOperational/CanMaintenance/
// CanMaintenanceCost/CanPenaltyDetail/CanProfitability/CanEnter)،
// وMaterialGates في Services/MaterialService.cs (CanViewStock/
// CanSeeMovementPrices)، وDeliveryPermissions.CanViewMaintenance/
// CanSeeRepairCost، وProductionDashboard.razor _canView،
// وAdmin/StageManagement.razor (الأدمن وحده).
// مطالبة frm_FactoryReports:View الشخصية تفتح التقارير التشغيلية
// فقط؛ لا تفتح ربحية ولا تكلفة ولا جزاءات ولا أسعار خامات.
// ============================================================
const factoryReports = {
  // تقارير تشغيلية: حالة ومواعيد وتأخير — بلا مبالغ إطلاقًا.
  canOperational: (a) => hasClaim(a, 'frm_FactoryReports:View')
    || roles.admin(a)
    || roles.generalManager(a)
    || roles.accountManager(a)
    || roles.productionManager(a)
    || roles.factoryManager(a)
    || roles.productionOfficer(a)
    || roles.factory(a)
    || roles.planningManager(a)
    || roles.sales(a)
    || roles.salesManager(a)
    || roles.deliveryOfficer(a),
  // الصيانة والجزاءات: من يرى الصيانة أصلًا (DeliveryPermissions.
  // CanViewMaintenance)؛ المبالغ تُحجب داخل التقرير لأصحابها.
  canMaintenance: (a) => roles.admin(a)
    || roles.accountManager(a)
    || roles.productionManager(a)
    || roles.factoryManager(a)
    || roles.deliveryOfficer(a)
    || roles.hrManager(a)
    || roles.sales(a)
    || hasClaim(a, 'frmDeliveryMaintenance:View'),
  // تكلفة الصيانة الداخلية: أصحابها القائمون فقط
  // (DeliveryPermissions.CanSeeRepairCost) — لا مبيعات ولا مناديب.
  canMaintenanceCost: (a) => roles.admin(a)
    || roles.accountManager(a)
    || roles.productionManager(a)
    || roles.factoryManager(a),
  // تفاصيل الجزاء والمتسبب: أصحاب التكلفة + مدير الموارد البشرية.
  canPenaltyDetail: (a) => factoryReports.canMaintenanceCost(a)
    || roles.hrManager(a),
  // ربحية الفاتورة بعد الصيانة: الأدمن ومدير الحسابات فقط.
  canProfitability: (a) => roles.admin(a) || roles.accountManager(a),
  // تقرير خامات المصنع (MaterialGates.CanViewStock): المعرض
  // والمبيعات محجوبان بالكامل، ومديرا الإنتاج والمصنع خارج هذا
  // التقرير ببوابة بلازور القائمة دون أي توسيع.
  canViewMaterials: (a) => roles.admin(a)
    || roles.accountManager(a)
    || roles.account(a)
    || roles.factory(a)
    || roles.materialStorekeeper(a),
  // أسعار الخامات وقيمة مخزونها: الأدمن ومدير الحسابات والمحاسب فقط
  // (MaterialGates.CanSeeMovementPrices/CanSeeStockValue) — المصنع
  // وأمين المخزن يريان الكميات بلا أسعار.
  canSeeMaterialPrices: (a) => roles.admin(a)
    || roles.accountManager(a)
    || roles.account(a),
  // دخول المركز: أي تقرير متاح (FactoryReportsService.CanEnter).
  canEnter: (a) => factoryReports.canOperational(a)
    || factoryReports.canMaintenance(a)
    || factoryReports.canViewMaterials(a)
    || factoryReports.canProfitability(a),
  // لوحة متابعة التصنيع (ProductionDashboard.razor _canView):
  // طاقم المصنع والإدارة، أو مطالبة عرض خطط الإنتاج الشخصية.
  canViewProductionDashboard: (a) => roles.admin(a)
    || roles.factory(a)
    || roles.factoryManager(a)
    || roles.productionManager(a)
    || roles.productionOfficer(a)
    || hasClaim(a, 'frm_ProductionPlans:View'),
  // إدارة المراحل (Admin/StageManagement.razor + بوابة الخدمة
  // ProductionStageScheduleService.IsAdmin): صاحب النظام وحده.
  canManageStages: (a) => roles.admin(a),
};

module.exports = {
  norm,
  isRole,
  hasClaim,
  hasAnyClaim,
  roles,
  crm,
  generalTasks,
  invoices,
  payments,
  recovery,
  complaints,
  notifications,
  products,
  priceList,
  quotations,
  parties,
  commissions,
  jobOrders,
  jobOrder,
  delivery,
  purchaseReceipts,
  factoryPurchases,
  additionalCharges,
  customerCare,
  reports,
  cashbox,
  payroll,
  offPayroll,
  expenses,
  personalAccounts,
  settings,
  employees,
  shifts,
  loans,
  employeePenalties,
  attendance,
  manufacturing,
  jobSpec,
  misc,
  factoryReports,
};
