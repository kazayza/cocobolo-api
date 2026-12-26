const express = require('express');
const fs = require('fs');
const path = require('path');

// إنشاء التطبيق أولاً
const app = express();

// استيراد الـ Core
const { connectDB, sql } = require('./core/database');
const { initializeFirebase } = require('./core/firebase');
const { applyMiddleware } = require('./core/middleware');
const { authenticate, optionalAuthenticate } = require('./core/auth.middleware');

// استيراد الـ Error Handlers
const { globalErrorHandler, notFoundHandler } = require('./shared/error-handler');

// تطبيق الـ Middleware
applyMiddleware(app);
// يقرأ Bearer Token إن وجد بدون كسر المسارات القديمة؛ المسارات الحساسة تستخدم authenticate صراحةً.
app.use(optionalAuthenticate);

// تهيئة Firebase
initializeFirebase();
// ===================================
// 🔄 Backward Compatibility (المسارات القديمة)
// ===================================

const authController = require('./modules/auth/auth.controller');
const clientsController = require('./modules/clients/clients.controller');
const dashboardController = require('./modules/dashboard/dashboard.controller');

// Auth
app.post('/api/login', authController.login);
// Legacy URL محمي؛ التطبيق الجديد يستخدم /api/auth/save-token.
app.post('/api/users/save-token', authenticate, authController.saveFcmToken);
// Phase 0 (عالٍ-8): كل مسارات Legacy التالية كانت بلا مصادقة وتسبق الوحدات — الآن بجلسة.
app.get('/api/users/:userId/employee', authenticate, authController.getEmployeeByUserId);

// Dashboard
app.get('/api/dashboard', authenticate, dashboardController.getStats);
app.get('/api/activities/recent', authenticate, dashboardController.getRecentActivities);
app.get('/api/activities/debug', authenticate, dashboardController.getDebug);

// Clients
app.get('/api/clients/summary', authenticate, clientsController.getSummary);
app.get('/api/clients/search', authenticate, clientsController.search);
app.get('/api/clients/check-phone', authenticate, clientsController.checkPhone);
app.get('/api/clients/referral-sources', authenticate, clientsController.getReferralSources);
app.get('/api/clients/list', authenticate, clientsController.getList);
app.get('/api/clients', authenticate, clientsController.getAll);
app.get('/api/customers-list', authenticate, clientsController.getList);
app.get('/api/referral-sources', authenticate, clientsController.getReferralSources);
app.get('/api/clients/:id', authenticate, clientsController.getById);
app.post('/api/clients', authenticate, clientsController.create);
app.put('/api/clients/:id', authenticate, clientsController.update);
app.delete('/api/clients/:id', authenticate, clientsController.remove);

// Notifications are registered once through modules/notifications below.
// إزالة التسجيل المكرر مهمة حتى لا يتجاوز أي Route طبقة المصادقة.

// ===================================
// 🖼️ Product Images (for thumbnails)
//  - /api/product-images/:id       → بمعرف المنتج ProductID (نفس سلوك بلازور)
//  - /api/product-image-by-id/:id  → بمعرف صف الصورة ProductImagesID
// ===================================

// يخدم صورة من ملف محلي على السيرفر (رفع الموبايل → uploads/images)
function serveLocalImageFile(res, row) {
  if (!row.ImagePath) return false;
  const filePath = path.join(process.cwd(), String(row.ImagePath).replace(/^\/+/, ''));
  try {
    if (fs.existsSync(filePath)) {
      const buf = fs.readFileSync(filePath);
      res.set('Content-Type', getMimeFromExt(filePath));
      res.set('Cache-Control', 'public, max-age=86400');
      res.send(buf);
      return true;
    }
  } catch (err) {
    console.error('خطأ في قراءة ملف الصورة المحلي:', err.message);
  }
  return false;
}

function getMimeFromExt(filePath) {
  const ext = (filePath.split('.').pop() || '').toLowerCase();
  switch (ext) {
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'gif':
      return 'image/gif';
    case 'webp':
      return 'image/webp';
    case 'bmp':
      return 'image/bmp';
    case 'svg':
      return 'image/svg+xml';
    default:
      return 'image/png';
  }
}

// تجربة الصورة من بلازور (الصور المرفوعة من الويب — الملف عندهم)
async function proxyImageFromBlazor(res, pathSuffix) {
  try {
    const upstreamUrl = `https://cocobolo.runasp.net${pathSuffix}`;
    const upstreamRes = await fetch(upstreamUrl, {
      headers: { 'Accept': 'image/*' },
      signal: AbortSignal.timeout(10000),
    });
    if (upstreamRes.ok) {
      const buf = Buffer.from(await upstreamRes.arrayBuffer());
      res.set('Content-Type', upstreamRes.headers.get('content-type') || detectImageMime(buf));
      res.set('Cache-Control', 'public, max-age=86400');
      res.send(buf);
      return true;
    }
    console.warn(`صورة بلازور غير موجودة (${upstreamRes.status}): ${pathSuffix}`);
  } catch (proxyErr) {
    console.error(`proxy image ${pathSuffix}:`, proxyErr.message);
  }
  return false;
}

// ✅ صورة المنتج بمعرف المنتج (ProductID) — نفس ترتيب بلازور: الأساسية → الأحدث
//    ذكي: لو معرف المنتج ملاقاش، يجرب معرف صف الصورة (ProductImagesID)
//    عشان يشتغل مع أي نسخة من الموبايل (قديمة بتبعت رقم صف الصورة / جديدة بتبعت رقم المنتج)
app.get('/api/product-images/:id', async (req, res) => {
  try {
    const pool = await connectDB();
    const result = await pool.request()
      .input('id', sql.Int, req.params.id)
      .query(`
        SELECT TOP 1 ProductImagesID, ImageProduct, ImagePath
        FROM ProductImages
        WHERE ProductID = @id
        ORDER BY IsPrimary DESC, CreatedAt DESC, ProductImagesID DESC
      `);

    let row = result.recordset[0];

    // 1) لو الرقم ده ProductID ملاقاش → نجرب إنه ProductImagesID (رقم صف الصورة)
    if (!row) {
      const byImg = await pool.request()
        .input('id', sql.Int, req.params.id)
        .query(`
          SELECT TOP 1 ProductImagesID, ImageProduct, ImagePath
          FROM ProductImages
          WHERE ProductImagesID = @id
        `);
      row = byImg.recordset[0];
    }

    if (!row) {
      return res.status(404).send('Image not found');
    }

    // 1) لو فيه بايتات في الداتابيز → نخدمها مباشرة
    if (row.ImageProduct && row.ImageProduct.length > 0) {
      const imgBuffer = Buffer.from(row.ImageProduct);
      res.set('Content-Type', detectImageMime(imgBuffer));
      return res.send(imgBuffer);
    }

    // 2) لو الصورة ملف محلي على السيرفر (رفع من الموبايل)
    if (serveLocalImageFile(res, row)) return;

    // 3) لو الصورة مرفوعة من بلازور (الملف عندهم) → endpoint عام بدون auth
    if (await proxyImageFromBlazor(res, `/api/public/product-images/${req.params.id}`)) return;

    return res.status(404).send('Image not found');
  } catch (err) {
    console.error('خطأ في جلب صورة المنتج:', err);
    return res.status(500).send('Error fetching image');
  }
});

// ✅ صورة محددة بمعرف صف الصورة (ProductImagesID) — زي بلازور product-image-by-id
app.get('/api/product-image-by-id/:id', async (req, res) => {
  try {
    const pool = await connectDB();
    const result = await pool.request()
      .input('id', sql.Int, req.params.id)
      .query(`
        SELECT TOP 1 ProductImagesID, ImageProduct, ImagePath
        FROM ProductImages
        WHERE ProductImagesID = @id
      `);

    if (!result.recordset.length) {
      return res.status(404).send('Image not found');
    }

    const row = result.recordset[0];

    // 1) بايتات في الداتابيز → مباشرة
    if (row.ImageProduct && row.ImageProduct.length > 0) {
      const imgBuffer = Buffer.from(row.ImageProduct);
      res.set('Content-Type', detectImageMime(imgBuffer));
      return res.send(imgBuffer);
    }

    // 2) ملف محلي على السيرفر
    if (serveLocalImageFile(res, row)) return;

    // 3) من بلازور
    if (await proxyImageFromBlazor(res, `/api/product-image-by-id/${req.params.id}`)) return;

    return res.status(404).send('Image not found');
  } catch (err) {
    console.error('خطأ في جلب صورة المنتج:', err);
    return res.status(500).send('Error fetching image');
  }
});

// كشف نوع الصورة من أول بايتات (JPEG/PNG/GIF/WebP)
function detectImageMime(buf) {
  if (!buf || buf.length < 4) return 'image/jpeg';
  if (buf[0] === 0xFF && buf[1] === 0xD8) return 'image/jpeg';
  if (buf[0] === 0x89 && buf[1] === 0x50) return 'image/png';
  if (buf[0] === 0x47 && buf[1] === 0x49) return 'image/gif';
  if (buf[0] === 0x52 && buf[1] === 0x49) return 'image/webp'; // RIFF....WEBP
  return 'image/jpeg';
}

// ===================================
// 🏠 الصفحة الرئيسية واختبار الاتصال
// ===================================

// الصفحة الرئيسية
app.get('/', (req, res) => {
  res.json({
    success: true,
    message: 'COCOBOLO API شغال بنجاح! 🚀',
    version: '2.0.0',
    time: new Date().toISOString()
  });
});

// اختبار الاتصال بقاعدة البيانات
app.get('/api/test', async (req, res) => {
  try {
    const pool = await connectDB();
    const result = await pool.request().query('SELECT 1 as test');
    res.json({
      success: true,
      message: 'الاتصال بقاعدة البيانات ناجح',
      data: result.recordset
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      message: 'فشل الاتصال بقاعدة البيانات',
      error: err.message
    });
  }
});

// Health Check
app.get('/health', (req, res) => {
  res.status(200).json({
    success: true,
    status: 'OK',
    timestamp: new Date().toISOString()
  });
});

// ===================================
// 📦 تسجيل الـ Modules (هنضيفهم لاحقاً)
// ===================================

// TODO: هنا هنضيف الـ routes الخاصة بكل module

// ===================================
// 📦 تسجيل الـ Modules
// ===================================

// Auth Module
app.use('/api/auth', require('./modules/auth/auth.routes'));


// Clients Module
app.use('/api/clients', require('./modules/clients/clients.routes'));


// Products Module
app.use('/api/products', require('./modules/products/products.routes'));


// Expenses Module
app.use('/api/expenses', require('./modules/expenses/expenses.routes'));


// Opportunities Module
app.use('/api/opportunities', require('./modules/opportunities/opportunities.routes'));


// Notifications Module
app.use('/api/notifications', require('./modules/notifications/notifications.routes'));


// Dashboard Module
app.use('/api/dashboard', require('./modules/dashboard/dashboard.routes'));


// Interactions Module
app.use('/api/interactions', require('./modules/interactions/interactions.routes'));


// Employees Module
app.use('/api/employees', require('./modules/employees/employees.routes'));

// Attendance Module
app.use('/api/attendance', require('./modules/attendance/attendance.routes'));

// Payroll Module
app.use('/api/payroll', require('./modules/payroll/payroll.routes'));
app.use('/api/employee-penalties', require('./modules/employee-penalties/employee-penalties.routes'));
app.use('/api/loans', require('./modules/loans/loans.routes'));
app.use('/api/off-payroll', require('./modules/off-payroll/off-payroll.routes'));

// Inventory Module
app.use('/api/inventory', require('./modules/inventory/inventory.routes'));

// Transactions Module
app.use('/api/transactions', require('./modules/transactions/transactions.routes'));

// Quotations Module
app.use('/api/quotations', require('./modules/quotations/quotations.routes'));

// Production Job Orders Module
app.use('/api/job-orders', require('./modules/job-orders/job-orders.routes'));

// JobSpec + factory 3-tier pricing Module
app.use('/api/job-spec', require('./modules/job-spec/job-spec.routes'));

// Delivery, factory purchasing, purchase receipt, and customer advances/charges workflows
app.use('/api/factory-purchases', require('./modules/factory-purchases/factory-purchases.routes'));
app.use('/api/purchase-receipts', require('./modules/purchase-receipts/purchase-receipts.routes'));
app.use('/api/additional-charges', require('./modules/additional-charges/additional-charges.routes'));

// Payments Module (المقبوضات والمدفوعات المستقلة)
app.use('/api/payments', require('./modules/payments/payments.routes'));

// Customer Care feedback queues, callbacks, and history
app.use('/api/customer-care', require('./modules/customer-care/customer-care.routes'));

// Executive and financial reporting foundation
app.use('/api/executive-cockpit', require('./modules/executive-cockpit/executive-cockpit.routes'));

// Cashbox Module
app.use('/api/cashbox', require('./modules/cashbox/cashbox.routes'));

// Personal Accounts Module
app.use('/api/personal-accounts', require('./modules/personal-accounts/personal-accounts.routes'));

// Tasks Module
app.use('/api/tasks', require('./modules/tasks/tasks.routes'));

// «مهامي» الموحدة (نظام + تكليفات عامة + فريق + فرع) — قراءة مجمعة
// فوق CRM_Tasks القائم بعزل فرع/تسلسل إداري مفروض خادميًا.
app.use('/api/my-tasks', require('./modules/my-tasks/my-tasks.routes'));

// Commissions Module
app.use('/api/commissions', require('./modules/commissions/commissions.routes'));

// Manufacturing Module (Phase C: خطط الإنتاج والمراحل)
app.use('/api/manufacturing', require('./modules/manufacturing/manufacturing.routes'));
app.use('/api/job-order', require('./modules/job-order/job-order.routes'));

// Factory Materials Module (خامات المصنع: كتالوج وأرصدة وطلبات وفواتير شراء)
app.use('/api/materials', require('./modules/materials/materials.routes'));

// Maintenance Module (Module H: أوامر الصيانة وخطة مراحلها)
app.use('/api/maintenance', require('./modules/maintenance/maintenance.routes'));

// Factory Reports Module (MODULE I: تقارير المصنع ومتابعة التصنيع وإدارة المراحل)
app.use('/api/factory-reports', require('./modules/factory-reports/factory-reports.routes'));

// Settings Module
app.use('/api/settings', require('./modules/settings/settings.routes'));

// Pricing Module
app.use('/api/pricing', require('./modules/pricing/pricing.routes'));

// في app.js
app.use('/api/reports', require('./modules/reports/reports.routes'));

app.use('/api/lookups', require('./modules/lookups/lookups.routes'));

app.use('/api/shifts', require('./modules/employee-shifts/shifts.routes'));

app.use('/api/permissions', require('./modules/permissions/permissions.routes'));

app.use('/api/complaints', require('./modules/complaints/complaints.routes'));

app.use('/api/delivery', require('./modules/delivery/delivery.routes'));

app.use('/api/leads', require('./modules/leads/leads.routes'));

// Unified CRM + Leads follow-ups (mobile)
app.use('/api/followups', require('./modules/followups/followups.routes'));

// Lost Recovery (خدمة العملاء - استرداد الفرص الخاسرة) - مطابق بلازور RecoveryService
app.use('/api/recovery', require('./modules/recovery/recovery.routes'));

// CRM reports (12) + calendar + unified client file + interaction log (Module J)
app.use('/api/crm', require('./modules/crm-reports/crm-reports.routes'));

// Admin: Users & Permissions Management
app.use('/api/admin', require('./modules/admin-users/admin-users.routes'));

// Module L — إكمالات التطابق المتنوعة (2026-12-22):
// إدارة B2B (طلبات ومستخدمو بوابة، لا بوابة العميل)،
// سجل التدقيق، لوحة التسويق، متغيرات المنتج، الفروع.
app.use('/api/b2b-admin', require('./modules/b2b-admin/b2b-admin.routes'));
app.use('/api/audit', require('./modules/audit/audit.routes'));
app.use('/api/marketing', require('./modules/marketing/marketing.routes'));
app.use('/api/product-variables', require('./modules/product-variables/product-variables.routes'));
app.use('/api/branches', require('./modules/branches/branches.routes'));

// ===================================
// ⚠️ Error Handling
// ===================================

// التعامل مع الـ routes غير الموجودة
app.use(notFoundHandler);

// التعامل مع الأخطاء العامة
app.use(globalErrorHandler);

// تصدير التطبيق
module.exports = app;