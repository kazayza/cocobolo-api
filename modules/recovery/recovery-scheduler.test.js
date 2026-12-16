// اختبارات مجدول صيانة الاسترداد (CRM-12): الإيقاع (٣ دقائق
// ثم كل ١٥) بمرآة خدمات بلازور الخلفية، وحراس منع الازدواج
// داخل العملية وعبر النسخ، وتسجيل كل تشغيل/فشل/تخطٍّ.
// بلازور نفسه بلا مؤقّت استرداد — الصيانة عند دخول الصفحة
// (LostRecovery.razor:1066) — فهذه الاختبارات تثبّت الإيقاع
// البديل الموثق في recovery.scheduler.js.
// التشغيل: node --test modules/recovery/recovery-scheduler.test.js

const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const scheduler = require('./recovery.scheduler');
const {
  startRecoveryScheduler, runRecoveryMaintenanceOnce,
  CRON_EXPR, INITIAL_DELAY_MS,
} = scheduler;

function fakeLogger() {
  const lines = { log: [], warn: [], error: [] };
  return {
    lines,
    log: (...a) => lines.log.push(a.join(' ')),
    warn: (...a) => lines.warn.push(a.join(' ')),
    error: (...a) => lines.error.push(a.map(String).join(' ')),
  };
}

const okLock = (released) => async () => ({
  acquired: true,
  release: async () => { released.count += 1; },
});

beforeEach(() => scheduler._resetForTests());

test('الإيقاع: أول تشغيل بعد ٣ دقائق ثم كل ١٥ دقيقة بتوقيت القاهرة', () => {
  assert.equal(CRON_EXPR, '*/15 * * * *');
  assert.equal(INITIAL_DELAY_MS, 3 * 60 * 1000);

  const scheduled = [];
  const timers = [];
  const logger = fakeLogger();
  const started = startRecoveryScheduler({
    logger,
    cronImpl: { schedule: (expr, fn, opts) => scheduled.push({ expr, fn, opts }) },
    setTimeoutImpl: (fn, ms) => { timers.push({ fn, ms }); return { unref() {} }; },
    runMaintenance: async () => ({ sync: { created: 0 }, reminders: { sent: 0 } }),
    acquireLock: okLock({ count: 0 }),
  });
  assert.equal(started, true);
  assert.equal(scheduled.length, 1);
  assert.equal(scheduled[0].expr, '*/15 * * * *');
  assert.equal(scheduled[0].opts.timezone, 'Africa/Cairo');
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 3 * 60 * 1000);
  assert.match(logger.lines.log.join('\n'), /Recovery maintenance scheduler/);
});

test('بدء المجدول مرتين لا يضاعف الجدولة', () => {
  const deps = {
    logger: fakeLogger(),
    cronImpl: { schedule: () => { deps.count = (deps.count || 0) + 1; } },
    setTimeoutImpl: () => ({ unref() {} }),
  };
  assert.equal(startRecoveryScheduler(deps), true);
  assert.equal(startRecoveryScheduler(deps), false);
  assert.equal(deps.count, 1);
});

test('تشغيل ناجح: قفل يُمسك ويُحرَّر والنتيجة تُسجَّل', async () => {
  const logger = fakeLogger();
  const released = { count: 0 };
  const out = await runRecoveryMaintenanceOnce({
    logger,
    acquireLock: okLock(released),
    runMaintenance: async () => ({ sync: { created: 2 }, reminders: { sent: 3 } }),
  });
  assert.equal(out.status, 'ran');
  assert.equal(released.count, 1);
  assert.match(logger.lines.log.join('\n'), /مهام جديدة: 2، تذكيرات: 3/);
});

test('تشغيل متداخل داخل العملية يُتخطى ويُسجَّل ولا ينفذ الصيانة مرتين', async () => {
  const logger = fakeLogger();
  let releaseRun;
  let runs = 0;
  const deps = {
    logger,
    acquireLock: okLock({ count: 0 }),
    runMaintenance: () => {
      runs += 1;
      return new Promise((resolve) => { releaseRun = resolve; });
    },
  };
  const first = runRecoveryMaintenanceOnce(deps);
  // انتظر دخول التشغيل الأول فعليًا في الصيانة
  await new Promise((r) => setImmediate(r));
  const second = await runRecoveryMaintenanceOnce(deps);
  assert.equal(second.status, 'skipped-running');
  assert.equal(runs, 1);
  assert.match(logger.lines.warn.join('\n'), /تخطي/);
  releaseRun({ sync: { created: 0 }, reminders: { sent: 0 } });
  assert.equal((await first).status, 'ran');
  // بعد الانتهاء يعود الحارس مفتوحًا لتشغيل تالٍ
  const third = runRecoveryMaintenanceOnce({
    ...deps,
    runMaintenance: async () => ({ sync: { created: 0 }, reminders: { sent: 0 } }),
  });
  assert.equal((await third).status, 'ran');
});

test('قفل محجوز لنسخة أخرى: تخطٍّ مسجَّل بلا تنفيذ', async () => {
  const logger = fakeLogger();
  let runs = 0;
  const out = await runRecoveryMaintenanceOnce({
    logger,
    acquireLock: async () => ({ acquired: false, release: async () => {} }),
    runMaintenance: async () => { runs += 1; },
  });
  assert.equal(out.status, 'skipped-locked');
  assert.equal(runs, 0);
  assert.match(logger.lines.warn.join('\n'), /نسخة أخرى/);
});

test('فشل القفل نفسه: تحذير مسجَّل والتشغيل يكمل بحارس العملية', async () => {
  const logger = fakeLogger();
  const out = await runRecoveryMaintenanceOnce({
    logger,
    acquireLock: async () => { throw new Error('no permission'); },
    runMaintenance: async () => ({ sync: { created: 1 }, reminders: { sent: 0 } }),
  });
  assert.equal(out.status, 'ran');
  assert.match(logger.lines.warn.join('\n'), /تعذّر قفل قاعدة البيانات/);
});

test('فشل الصيانة: يُسجَّل خطأً، القفل يُحرَّر، والحارس لا يعلق', async () => {
  const logger = fakeLogger();
  const released = { count: 0 };
  const out = await runRecoveryMaintenanceOnce({
    logger,
    acquireLock: okLock(released),
    runMaintenance: async () => { throw new Error('db down'); },
  });
  assert.equal(out.status, 'failed');
  assert.equal(released.count, 1);
  assert.match(logger.lines.error.join('\n'), /فشلت صيانة الاسترداد/);

  const again = await runRecoveryMaintenanceOnce({
    logger,
    acquireLock: okLock(released),
    runMaintenance: async () => ({ sync: { created: 0 }, reminders: { sent: 0 } }),
  });
  assert.equal(again.status, 'ran');
});
