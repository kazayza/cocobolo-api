require('dotenv').config({ quiet: true });

// استيراد التطبيق
const app = require('./app');

// استيراد دالة الاتصال بقاعدة البيانات
const { connectDB } = require('./core/database');
const { startNotificationScheduler } = require('./modules/notifications/notification.scheduler');
const { startRecoveryScheduler } = require('./modules/recovery/recovery.scheduler');

// تحديد البورت
const PORT = process.env.PORT || 8080;

// دالة تشغيل السيرفر
async function startServer() {
  try {
    // الاتصال بقاعدة البيانات أولاً
    await connectDB();

    // تشغيل نظام الإشعارات المجدولة
    startNotificationScheduler();

    // صيانة الاسترداد التلقائية (CRM-12): توزيع + تذكير كل ١٥ دقيقة
    startRecoveryScheduler();

    // تشغيل السيرفر
    app.listen(PORT, '0.0.0.0', () => {
      console.log('🚀 ================================');
      console.log(`🚀 السيرفر شغال على البورت: ${PORT}`);
      console.log('🚀 ================================');
    });
  } catch (err) {
    console.error('❌ فشل تشغيل السيرفر:', err.message);
    process.exit(1);
  }
}

// تشغيل السيرفر
startServer();