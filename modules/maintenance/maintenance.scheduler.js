// Module H — مواعيد أوامر الصيانة: تذكير قبل الموعد بيومين
// وتصعيد صباح التجاوز، مرآة MaintenanceDeadlineReminderService
// في بلازور بنفس علامات التدقيق (MaintRem/MaintEsc) حتى لا
// يتكرر الإشعار إن عمل المضيفان معًا؛ أول من يحجز العلامة
// يُشعر. HrOperation متلقٍّ إضافي في التذكير والتصعيد.
const cron = require('node-cron');
const queries = require('./maintenance.queries');
const logic = require('./maintenance.logic');
const notifications = require('../notifications/notifications.queries');

const TZ = process.env.APP_TIMEZONE || 'Africa/Cairo';
let lastDailyRunDate = null;

function cairoNow() {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', hour12: false,
  }).formatToParts(new Date());
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return {
    dateIso: `${map.year}-${map.month}-${map.day}`,
    hour: parseInt(map.hour === '24' ? '0' : map.hour, 10),
  };
}

async function runDaily(todayIso) {
  const orders = await queries.dueOrders(todayIso);
  const today = logic.dateOnly(todayIso);
  for (const order of orders) {
    const due = logic.dateOnly(order.dueDate);
    if (!due) continue;
    const overdue = due < today;
    const action = overdue ? 'MaintenanceDueEscalation' : 'MaintenanceDueReminder';
    const marker = `${overdue ? 'MaintEsc' : 'MaintRem'}:${order.maintenanceId}:${logic.isoDate(due).replace(/-/g, '')}`;
    const claimed = await queries.claimDueMarker(action, marker, 'system', {
      MaintenanceId: order.maintenanceId,
      DueDate: logic.isoDate(due),
      Overdue: overdue,
    });
    if (!claimed) continue;

    const invoiceRef = order.transactionRef || `#${order.transactionId}`;
    let title;
    let message;
    let roles;
    if (overdue) {
      const lateDays = Math.round((today - due) / 86400000);
      title = '🚨 تصعيد: أمر صيانة تجاوز موعد الحل';
      message = `أمر صيانة #${order.maintenanceId} للعميل ${order.clientName || 'عميل غير مسمى'} على الفاتورة ${invoiceRef} تجاوز موعد الحل ${logic.slashDate(due)} بمتأخر ${lateDays} يوم ولم يُغلق بعد.\nالعيب: ${order.issueDescription}`;
      roles = ['GeneralManager', 'AccountManager', 'ProductionManager',
        'FactoryManager', 'DeliveryOfficer', logic.HR_OPERATION_ROLE];
    } else {
      title = '⏰ تذكير: موعد حل صيانة يقترب';
      message = `أمر صيانة #${order.maintenanceId} للعميل ${order.clientName || 'عميل غير مسمى'} على الفاتورة ${invoiceRef} موعد حله ${logic.slashDate(due)}.\nالعيب: ${order.issueDescription}`;
      roles = ['ProductionManager', 'FactoryManager', 'DeliveryOfficer',
        logic.HR_OPERATION_ROLE];
    }
    for (const role of roles) {
      try {
        await notifications.createNotificationSmart({
          title,
          message,
          createdBy: 'system',
          formName: logic.FORM,
          relatedTable: 'DeliveryMaintenanceItems',
          relatedId: order.maintenanceId,
        }, role);
      } catch (error) {
        console.error(`maintenance deadline notify ${role}:`, error.message);
      }
    }
  }
}

function startMaintenanceScheduler() {
  // كل 15 دقيقة، والتنفيذ اليومي مرة واحدة بعد 08:00 القاهرة
  cron.schedule('*/15 * * * *', async () => {
    try {
      const now = cairoNow();
      if (now.hour >= 8 && lastDailyRunDate !== now.dateIso) {
        await runDaily(now.dateIso);
        lastDailyRunDate = now.dateIso;
      }
    } catch (error) {
      console.error('❌ خطأ في تذكيرات مواعيد الصيانة:', error.message);
    }
  }, { timezone: TZ });
  console.log('⏰ مجدول مواعيد الصيانة مفعّل (تذكير −2 يوم، تصعيد عند التجاوز)');
}

module.exports = { startMaintenanceScheduler, runDaily };
