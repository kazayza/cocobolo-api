// ═══════════════════════════════════════════════════════════
// مجدول صيانة الاسترداد (CRM-12) — تشغيل تلقائي لصيانة طابور
// الاسترداد: توزيع الخسائر الجديدة + تذكير المتأخرين
// (recovery.queries.runQueueMaintenance).
//
// مرجع بلازور: لا مؤقّت خلفي للاسترداد أصلًا —
// RecoveryService.RunQueueMaintenanceAsync (Services/
// RecoveryService.cs:498-503) تُستدعى عند دخول صفحة
// LostRecovery أو زر تحديثها فقط (LostRecovery.razor:1066).
// فلا «موعد بلازور» حرفي يُنسخ؛ أقرب إيقاع خلفي قائم في
// بلازور هو خدماته الخلفية (DeliveryReminderService.cs:40,59
// وGeneralTaskReminderService.cs:47,68): انتظار ٣ دقائق بعد
// الإقلاع ثم فحص كل ١٥ دقيقة. هذا المجدول يتبع الإيقاع
// نفسه، والصيانة نفسها آمنة التكرار: التوزيع يستبعد من له
// مهمة مفتوحة (وفهرس فريد يصدّ السباق)، والتذكير يُغلق
// ReminderEnabled بعد إرساله فلا يتكرر لنفس الموعد.
//
// منع الازدواج:
//  ١) داخل العملية: علم running — تشغيل متداخل يُتخطى ويُسجَّل.
//  ٢) عبر النسخ/إعادة التشغيل: قفل تطبيق SQL Server
//     (sp_getapplock بمالك Transaction ومهلة صفر) يُمسك طوال
//     التشغيل؛ من لا يحصل عليه يتخطى ويُسجَّل. إن فشل القفل
//     نفسه (صلاحية/اتصال) يُسجَّل التحذير ويعمل التشغيل
//     بحارس العملية فقط — لا صمت ولا تعطيل كلي للصيانة.
// المسار اليدوي POST/GET /api/recovery/maintenance باقٍ كما
// هو بلا تغيير. كل تشغيل وفشل وتخطٍّ يُسجَّل — لا صمت أبدًا.
// ═══════════════════════════════════════════════════════════

const cron = require('node-cron');

const TZ = process.env.APP_TIMEZONE || 'Africa/Cairo';
const CRON_EXPR = '*/15 * * * *'; // كل ١٥ دقيقة — إيقاع خدمات بلازور الخلفية
const INITIAL_DELAY_MS = 3 * 60 * 1000; // ٣ دقائق بعد الإقلاع كما في بلازور
const LOCK_RESOURCE = 'cocobolo-recovery-maintenance';

let started = false;
let running = false;

// قفل عبر النسخ: معاملة مفتوحة تمسك applock حتى الإنهاء.
// يرجع { acquired, release } — acquired=false يعني نسخة أخرى
// تشغّل الصيانة الآن. أي خطأ في القفل نفسه يرمي للمستدعي.
async function acquireDbLock() {
  const { sql, connectDB } = require('../../core/database');
  const pool = await connectDB();
  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  try {
    const result = await new sql.Request(transaction)
      .input('resource', sql.NVarChar(255), LOCK_RESOURCE)
      .query(`
        DECLARE @rc int;
        EXEC @rc = sp_getapplock
          @Resource = @resource,
          @LockMode = 'Exclusive',
          @LockOwner = 'Transaction',
          @LockTimeout = 0;
        SELECT @rc AS rc;
      `);
    const rc = result.recordset[0]?.rc;
    if (rc == null || rc < 0) {
      await transaction.rollback();
      return { acquired: false, release: async () => {} };
    }
    return {
      acquired: true,
      release: async () => {
        try { await transaction.commit(); } catch (_) { /* القفل ينتهي بانتهاء المعاملة */ }
      },
    };
  } catch (err) {
    try { await transaction.rollback(); } catch (_) { /* تجاهل */ }
    throw err;
  }
}

function defaultRunMaintenance() {
  return require('./recovery.queries').runQueueMaintenance();
}

// تشغيل واحد محروس. deps قابلة للحقن للاختبارات:
// { runMaintenance, acquireLock, logger, now }
async function runRecoveryMaintenanceOnce(deps = {}) {
  const logger = deps.logger || console;
  const runMaintenance = deps.runMaintenance || defaultRunMaintenance;
  const acquireLock = deps.acquireLock || acquireDbLock;
  const now = deps.now || (() => new Date());

  if (running) {
    logger.warn('[recovery-scheduler] تخطي: تشغيل صيانة جارٍ بالفعل داخل هذه العملية');
    return { status: 'skipped-running' };
  }
  running = true;
  const startedAt = now();
  let lock = null;
  try {
    try {
      lock = await acquireLock();
    } catch (err) {
      logger.warn(`[recovery-scheduler] تعذّر قفل قاعدة البيانات (${err.message}) — التشغيل بحارس العملية فقط`);
      lock = null;
    }
    if (lock && !lock.acquired) {
      logger.warn('[recovery-scheduler] تخطي: نسخة أخرى تشغّل صيانة الاسترداد الآن');
      return { status: 'skipped-locked' };
    }

    const result = await runMaintenance();
    const ms = now() - startedAt;
    logger.log(
      `[recovery-scheduler] اكتملت صيانة الاسترداد في ${ms}ms — ` +
      `مهام جديدة: ${result?.sync?.created ?? '?'}، تذكيرات: ${result?.reminders?.sent ?? '?'}`,
    );
    return { status: 'ran', result };
  } catch (err) {
    logger.error('[recovery-scheduler] فشلت صيانة الاسترداد:', err);
    return { status: 'failed', error: err };
  } finally {
    if (lock && lock.acquired) {
      try { await lock.release(); } catch (err) {
        logger.warn(`[recovery-scheduler] تعذّر تحرير القفل: ${err.message}`);
      }
    }
    running = false;
  }
}

// deps إضافية للاختبارات: { cronImpl, setTimeoutImpl }
function startRecoveryScheduler(deps = {}) {
  if (started) return false;
  started = true;
  const logger = deps.logger || console;
  const cronImpl = deps.cronImpl || cron;
  const setTimeoutImpl = deps.setTimeoutImpl || setTimeout;

  const tick = () => { runRecoveryMaintenanceOnce(deps); };
  cronImpl.schedule(CRON_EXPR, tick, { timezone: TZ });
  // تشغيل أول بعد ٣ دقائق من الإقلاع (لا انتظار ربع ساعة كاملة
  // ولا ضغط على قاعدة البيانات لحظة بدء الخادم) — نمط بلازور.
  const timer = setTimeoutImpl(tick, INITIAL_DELAY_MS);
  if (timer && typeof timer.unref === 'function') timer.unref();

  logger.log(`⏰ Recovery maintenance scheduler مفعّل | timezone=${TZ} | أول تشغيل بعد ٣ دقائق ثم كل ١٥ دقيقة`);
  return true;
}

module.exports = {
  startRecoveryScheduler,
  runRecoveryMaintenanceOnce,
  CRON_EXPR,
  INITIAL_DELAY_MS,
  LOCK_RESOURCE,
  TZ,
  // للاختبارات فقط: إعادة ضبط أعلام العملية بين الحالات.
  _resetForTests() { started = false; running = false; },
};
