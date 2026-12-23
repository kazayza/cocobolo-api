// ساعة العينة (ExecutionSampleClockService في بلازور): فحص
// بعد ٤ دقائق من الإقلاع ثم كل ٢٠ دقيقة، وتشغيل فعلي مرة
// واحدة في اليوم بتوقيت القاهرة عند الثامنة صباحًا أو بعدها.
// كل خطوة محروسة بختمها الزمني فلا تتكرر، وقفل التطبيق يمنع
// ازدواج النسخ.
const cron = require('node-cron');
const { runSampleClock } = require('./job-order.controller');

const TZ = process.env.APP_TIMEZONE || 'Africa/Cairo';
const INITIAL_DELAY_MS = 4 * 60 * 1000;
const LOCK_RESOURCE = 'cocobolo-execution-sample-clock';

let started = false;
let running = false;
let lastRunDate = null;

function cairoNowParts() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date());
  const get = (type) => parts.find((p) => p.type === type)?.value;
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    hour: Number(get('hour')),
  };
}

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
        try { await transaction.commit(); } catch (_) { /* تجاهل */ }
      },
    };
  } catch (err) {
    try { await transaction.rollback(); } catch (_) { /* تجاهل */ }
    throw err;
  }
}

async function tick() {
  if (running) return;
  const { date, hour } = cairoNowParts();
  if (hour < 8 || lastRunDate === date) return;
  running = true;
  let lock = null;
  try {
    try {
      lock = await acquireDbLock();
      if (!lock.acquired) {
        lastRunDate = date;
        return;
      }
    } catch (err) {
      console.warn('sample clock lock failed, running with process guard:', err.message);
    }
    const acted = await runSampleClock(new Date());
    lastRunDate = date;
    if (acted > 0) console.log(`sample clock: ${acted} action(s) on ${date}`);
  } catch (err) {
    console.error('sample clock failed:', err.message);
  } finally {
    if (lock) await lock.release();
    running = false;
  }
}

function startJobOrderSampleScheduler() {
  if (started) return;
  started = true;
  setTimeout(() => { tick(); }, INITIAL_DELAY_MS);
  cron.schedule('*/20 * * * *', () => { tick(); }, { timezone: TZ });
}

module.exports = { startJobOrderSampleScheduler };
