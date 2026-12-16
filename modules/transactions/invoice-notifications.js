// إشعارات إنشاء/إلغاء الفاتورة — SAL-03 (المرحلة ب).
// مرجع بلازور (origin/main 30301a7) Services/InvoiceService.cs:
// - إنشاء بيع (:1129-1131): إشعار فاتورة «تم إنشاء فاتورة جديدة»
//   + إشعار بدء تصنيع عند وجود بنود منتجات عملاء فقط.
// - إنشاء شراء معرض (:1294-1295): إشعار فاتورة «تم إنشاء فاتورة شراء
//   للمعرض» + إشعار أمر إنتاج/توريد دائمًا.
// - إلغاء (:2230-2231): إشعار فاتورة «تم إلغاء فاتورة - السبب: …»
//   للفاتورة الرئيسة فقط (لا إشعار منفصل للمرآة).
// - المستلمون والصياغة: SendInvoiceNotificationsAsync (:3052-3085)
//   أدوار Admin وAccountManager دائمًا، وSalesManager وGeneralManager
//   للبيع فقط، والمبلغ داخل الرسالة كما في بلازور حرفيًا؛
//   SendProductionStartNotificationAsync (:3115-3162) و
//   SendPurchaseSupplyNotificationAsync (:3164-3209) لأدوار
//   ProductionManager وfactory وFactoryManager.
// الإرسال عبر createNotificationSmart القائمة (صف قاعدة + دفع FCM،
// وتتخطى المنشئ كما يفعل NotifyRoleAsync في بلازور). فشل أي إشعار
// يُسجَّل ولا يكسر معاملة الفاتورة ولا يمنع بقية المستلمين.

const INVOICE_ROLES_BASE = ['Admin', 'AccountManager'];
const INVOICE_ROLES_SALE_EXTRA = ['SalesManager', 'GeneralManager'];
const PRODUCTION_ROLES = ['ProductionManager', 'factory', 'FactoryManager'];

function formatN2(value) {
  const parsed = Number(value);
  return (Number.isFinite(parsed) ? parsed : 0)
    .toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// تنسيق yyyy/MM/dd كما في بلازور — يقبل Date أو نص تاريخ.
function formatDateYmd(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'string') {
    const match = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (match) return `${match[1]}/${match[2]}/${match[3]}`;
  }
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const pad = (part) => String(part).padStart(2, '0');
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())}`;
}

// تنسيق 0.## كما في بلازور (كمية بلا أصفار زائدة).
function formatQuantity(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return '0';
  return String(Math.round(parsed * 100) / 100);
}

function buildInvoiceNotification({
  action, transactionType, transactionId, referenceNumber, partyName, grandTotal, actor,
}) {
  return {
    title: '🧾 إشعار فاتورة',
    message: `${action}: ${referenceNumber} للعميل ${partyName || 'غير محدد'} `
      + `بقيمة ${formatN2(grandTotal)} ج بواسطة ${actor}`,
    roles: transactionType === 'Sale'
      ? [...INVOICE_ROLES_BASE, ...INVOICE_ROLES_SALE_EXTRA]
      : [...INVOICE_ROLES_BASE],
    createdBy: actor,
    formName: 'sales/invoices',
    relatedTable: 'Transactions',
    relatedId: transactionId,
  };
}

function buildProductionStartNotification({
  transactionId, referenceNumber, partyName, dueDate, actor,
}) {
  let message = `تم إنشاء فاتورة بيع ${referenceNumber} للعميل ${partyName || 'غير محدد'}. `
    + 'برجاء بدء التصنيع أو تحديد تاريخ الاستلام.';
  const dueText = formatDateYmd(dueDate);
  if (dueText) message += `\nتاريخ الاستحقاق/الاستلام المتوقع: ${dueText}`;
  return {
    title: '🏭 أمر تصنيع جديد',
    message,
    roles: [...PRODUCTION_ROLES],
    createdBy: actor,
    formName: `sales/invoices/${transactionId}/job-order`,
    relatedTable: 'Transactions',
    // بلازور لا يمرر relatedId في إشعار بدء التصنيع (:3133-3155)
    relatedId: null,
  };
}

function buildPurchaseSupplyNotification({
  transactionId, referenceNumber, actor, items = [], dueDate,
}) {
  const itemLines = items.slice(0, 8)
    .map((item) => `• ${item.productName} — كمية ${formatQuantity(item.quantity)}`);
  const moreCount = items.length - itemLines.length;
  const itemsBlock = items.length > 0
    ? `\n🧾 المنتجات المطلوب إنتاجها:\n${itemLines.join('\n')}`
      + (moreCount > 0 ? `\n• … و${moreCount} أصناف أخرى (التفاصيل في الفاتورة)` : '')
    : `\nعدد الأصناف: ${items.length}`;
  const dueText = formatDateYmd(dueDate);
  const message = `صدر أمر إنتاج ${referenceNumber} من المورد (المصنع) بواسطة ${actor}.`
    + itemsBlock
    + (dueText ? `\n📅 تاريخ الاستلام المتوقع: ${dueText}` : '')
    + '\nبرجاء البدء في التصنيع فوراً — وعند التجهيز تتم المتابعة والاستلام من شاشة استلامات الشراء.';
  return {
    title: '🏭 أمر إنتاج جديد — ابدأ التصنيع',
    message,
    roles: [...PRODUCTION_ROLES],
    createdBy: actor,
    formName: `sales/invoices/${transactionId}/job-order`,
    relatedTable: 'Transactions',
    relatedId: transactionId,
  };
}

async function sendNotificationSpecs(specs, createNotificationSmart) {
  for (const spec of specs) {
    for (const role of spec.roles) {
      try {
        await createNotificationSmart({
          title: spec.title,
          message: spec.message,
          createdBy: spec.createdBy,
          formName: spec.formName,
          relatedTable: spec.relatedTable,
          relatedId: spec.relatedId,
        }, role);
      } catch (error) {
        console.error('invoice notification:', error.message);
      }
    }
  }
}

async function notifyInvoiceCreated({
  createNotificationSmart, transactionType, transactionId, referenceNumber,
  partyName, grandTotal, actor, dueDate, hasCustomerItems = false, items = [],
}) {
  const specs = [buildInvoiceNotification({
    action: transactionType === 'Sale'
      ? 'تم إنشاء فاتورة جديدة'
      : 'تم إنشاء فاتورة شراء للمعرض',
    transactionType, transactionId, referenceNumber, partyName, grandTotal, actor,
  })];
  if (transactionType === 'Sale' && hasCustomerItems) {
    specs.push(buildProductionStartNotification({
      transactionId, referenceNumber, partyName, dueDate, actor,
    }));
  }
  if (transactionType === 'Purchase') {
    specs.push(buildPurchaseSupplyNotification({
      transactionId, referenceNumber, actor, items, dueDate,
    }));
  }
  await sendNotificationSpecs(specs, createNotificationSmart);
}

async function notifyInvoiceCancelled({
  createNotificationSmart, transactionType, transactionId, referenceNumber,
  partyName, grandTotal, actor, reason,
}) {
  await sendNotificationSpecs([buildInvoiceNotification({
    action: `تم إلغاء فاتورة - السبب: ${reason ?? ''}`,
    transactionType, transactionId, referenceNumber, partyName, grandTotal, actor,
  })], createNotificationSmart);
}

module.exports = {
  buildInvoiceNotification,
  buildProductionStartNotification,
  buildPurchaseSupplyNotification,
  notifyInvoiceCreated,
  notifyInvoiceCancelled,
};
