const { sql, connectDB } = require('../../core/database');
const productsQueries = require('./products.queries');
const factoryCost = require('./factory-cost.sheet');
const factoryAlternatives = require('./factory-alternatives');
const pricingWorkflow = require('./pricing-workflow');
const specVars = require('./spec-variables');
const { products: productsPolicy } = require('../../shared/authorization.policy');
const pricingQueries = require('../pricing/pricing.queries');
const notificationsQueries = require('../notifications/notifications.queries');
const { successResponse, errorResponse, notFoundResponse } = require('../../shared/response.helper');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

function normalizeRole(value) {
  return String(value || '').toLowerCase().replace(/[\s_-]+/g, '');
}

function scopeProductPricing(product, auth) {
  const scoped = { ...product };
  const role = normalizeRole(auth?.role);
  // بلازور ProductForm (CanPriceAndCost): Admin | AccountManager | Account
  // يرون التكلفة والبيع كاملين — المحاسب كان ساقطًا هنا خلافًا لبلازور
  // وخلافًا لسياسة قائمة الأسعار في الـ API نفسه.
  const canSeeFullPricing =
    role === 'admin' ||
    role === 'accountmanager' ||
    role === 'account' ||
    role === 'accountant';
  const isFactory = role === 'factory';

  if (!canSeeFullPricing && !isFactory) {
    delete scoped.PurchasePrice;
    delete scoped.PurchasePriceCClass;
    delete scoped.PurchasePriceElite;
  }

  // سعر البيع لقائمة السماح الستة فقط (قرار المالك 2026-12-20،
  // بلازور CanViewProductSalePrice) — كان يُحذف من المصنع وحده
  // فيصل لأي دور آخر (HR/مخزن/خدمة عملاء...). المصنع يرى التكلفة
  // ولا يرى البيع أبدًا، والمبيعات ومديرها والمدير العام يرون
  // البيع بلا تكلفة.
  if (!productsPolicy.canViewSalePrice(auth)) {
    delete scoped.SuggestedSalePrice;
    delete scoped.SuggestedSalePriceCClass;
    delete scoped.SuggestedSalePriceElite;
  }

  return scoped;
}

// بديل المصنع يحمل بيعًا مقترحًا مشتقًا من التكلفة والهامش —
// يُحذف ممن لا يرى سعر البيع (المصنع خصوصًا: يرى البدائل
// وتكلفتها ولا يرى بيعها)، ويبقى لأصحاب قائمة السماح الستة.
function scopeAlternativeSale(alternative, auth) {
  if (!alternative || productsPolicy.canViewSalePrice(auth)) return alternative;
  const scoped = { ...alternative };
  delete scoped.suggestedSalePriceCClass;
  delete scoped.suggestedSalePricePremium;
  delete scoped.suggestedSalePriceElite;
  return scoped;
}

// سجل تغييرات التسعير: صفوف البيع (بما فيها بيع البدائل) لا تصل
// إلا لقائمة السماح الستة؛ صفوف التكلفة والحالة تبقى كما هي.
function isSalePriceType(priceType) {
  const type = String(priceType || '');
  return type.includes('SalePrice') || type.endsWith('_Sale');
}

function scopePriceChangeLog(entries, auth) {
  if (productsPolicy.canViewSalePrice(auth)) return entries;
  return (entries || []).filter((e) => !isSalePriceType(e.priceType));
}

// ===================================
// ترشيح حقول كتابة الأسعار بالدور — بلازور ProductForm:
//   CanEditCost = Admin | AccountManager | Account | factory
//   CanEditSale = Admin | AccountManager | Account
// الحقول غير المسموحة تُحذف من الجسم قبل الكتابة، واستعلام التعديل
// يتجاهل الأعمدة غائبة المفتاح، فتبقى قيمها في القاعدة كما هي (في
// بلازور الحقول المعطّلة لا تُكتب أصلًا — والمصنع خصوصًا كان يستطيع
// نظريًا كتابة أسعار بيع عبر الـ API رغم تعطيلها في وجهه ببلازور).
// ===================================
const COST_WRITE_FIELDS = ['purchasePrice', 'purchasePriceCClass', 'purchasePriceElite'];
const SALE_WRITE_FIELDS = ['suggestedSalePrice', 'suggestedSalePriceCClass', 'suggestedSalePriceElite'];

function canEditCostPrices(auth) {
  const role = normalizeRole(auth?.role);
  return (
    role === 'admin' ||
    role === 'accountmanager' ||
    role === 'account' ||
    role === 'accountant' ||
    role === 'factory'
  );
}

function canEditSalePrices(auth) {
  const role = normalizeRole(auth?.role);
  return (
    role === 'admin' ||
    role === 'accountmanager' ||
    role === 'account' ||
    role === 'accountant'
  );
}

function filterProductWriteByRole(body, auth) {
  const filtered = { ...(body || {}) };
  if (!canEditCostPrices(auth)) {
    for (const field of COST_WRITE_FIELDS) delete filtered[field];
  }
  if (!canEditSalePrices(auth)) {
    for (const field of SALE_WRITE_FIELDS) delete filtered[field];
  }
  return filtered;
}

// ===================================
// رفع صور المنتجات (زي بلازور — ملف على القرص)
// ===================================
const PRODUCT_IMG_FOLDER = 'uploads/images';
const MAX_IMG_SIZE = 8 * 1024 * 1024; // 8 ميجا

const uploadProductImage = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMG_SIZE },
  fileFilter: (req, file, cb) => {
    const allowed = ['.jpg', '.jpeg', '.png', '.gif', '.webp'];
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!allowed.includes(ext)) {
      return cb(new Error('صيغة الصورة غير مدعومة'));
    }
    cb(null, true);
  }
}).single('image');


// جلب مجموعات المنتجات
async function getGroups(req, res) {
  try {
    const groups = await productsQueries.getProductGroups();
    return res.json(groups);
  } catch (err) {
    console.error('خطأ في جلب المجموعات:', err);
    return errorResponse(res, 'فشل تحميل المجموعات', 500, err.message);
  }
}

// جلب كل المنتجات (بحث + مجموعة + حالة + ملكية + مسعرة + فرع + مخزن)
async function getAll(req, res) {
  try {
    const { search, groupId, statusId, ownership, priced, branchId, warehouseId } = req.query;
    const products = await productsQueries.getAllProducts(
      search, groupId, statusId, ownership || 'all', priced || 'all', branchId || null, warehouseId || null
    );
    return res.json(products.map((product) => scopeProductPricing(product, req.auth)));
  } catch (err) {
    console.error('خطأ في جلب المنتجات:', err);
    return errorResponse(res, 'فشل تحميل المنتجات', 500, err.message);
  }
}

// إحصائيات المنتجات
async function getStats(req, res) {
  try {
    const stats = await productsQueries.getProductStats();
    return res.json(stats);
  } catch (err) {
    console.error('خطأ في جلب إحصائيات المنتجات:', err);
    return errorResponse(res, 'فشل تحميل الإحصائيات', 500, err.message);
  }
}

// حالات التسعير
async function getPricingStatuses(req, res) {
  try {
    const statuses = await productsQueries.getPricingStatuses();
    return res.json(statuses);
  } catch (err) {
    console.error('خطأ في جلب حالات التسعير:', err);
    return errorResponse(res, 'فشل تحميل الحالات', 500, err.message);
  }
}

// جلب منتج بالـ ID
async function getById(req, res) {
  try {
    const { id } = req.params;
    const product = await productsQueries.getProductById(id);

    if (!product) {
      return notFoundResponse(res, 'المنتج غير موجود');
    }

    return res.json(scopeProductPricing(product, req.auth));
  } catch (err) {
    console.error('خطأ في جلب المنتج:', err);
    return errorResponse(res, 'فشل تحميل المنتج', 500, err.message);
  }
}

// إضافة منتج جديد
async function create(req, res) {
  try {
    const { productName } = req.body;

    if (!productName) {
      return errorResponse(res, 'اسم المنتج مطلوب', 400);
    }

    const productId = await productsQueries.createProduct(
      filterProductWriteByRole(req.body, req.auth)
    );
    // 👇👇👇 كود الإشعار السحري 👇👇👇
    // إرسال إشعار للمصنع للتسعير
    try {
      await notificationsQueries.createNotificationSmart({
        title: 'منتج جديد للتسعير',
        message: `تم إضافة منتج جديد: ${productName}، يرجى التسعير.`,
        createdBy: req.body.createdBy || 'System', // اسم السيلز
        relatedId: productId,             // رقم المنتج
        formName: 'frm_Products'          // الشاشة اللي هتفتح
      }, 'factory'); // 👈 ابعت لليوزر "Factory"
    } catch (notifError) {
      console.error('فشل إرسال الإشعار:', notifError);
      // بنكمل عادي حتى لو الإشعار فشل، المهم المنتج اتضاف
    }

    return res.json({
      success: true,
      productId: productId,
      message: 'تم إضافة المنتج بنجاح'
    });
  } catch (err) {
    console.error('خطأ في إضافة المنتج:', err);
    return errorResponse(res, 'فشل إضافة المنتج', 500, err.message);
  }
}

// تعديل منتج
async function update(req, res) {
  try {
    const { id } = req.params;
    const { productName } = req.body;

    if (!productName) {
      return errorResponse(res, 'اسم المنتج مطلوب', 400);
    }

    await productsQueries.updateProduct(
      id,
      filterProductWriteByRole(req.body, req.auth)
    );

    return res.json({
      success: true,
      message: 'تم تعديل المنتج بنجاح'
    });
  } catch (err) {
    console.error('خطأ في تعديل المنتج:', err);
    return errorResponse(res, 'فشل تعديل المنتج', 500, err.message);
  }
}

// إضافة صورة للمنتج (multipart — زي بلازور)
// ✅ الصورة بتتحفظ على القرص + مسارها في الداتابيز
async function addImage(req, res) {
  try {
    const { id } = req.params;
    const imageNote = req.body.imageNote || '';

    // 1) الملف الجديد (multipart)
    if (req.file) {
      const ext = path.extname(req.file.originalname).toLowerCase();
      const safeName = `${crypto.randomBytes(16).toString('hex')}${ext}`;
      const filePath = `/${PRODUCT_IMG_FOLDER}/${safeName}`;

      // نحفظ الملف على القرص
      const localDir = path.join(process.cwd(), PRODUCT_IMG_FOLDER);
      fs.mkdirSync(localDir, { recursive: true });
      fs.writeFileSync(path.join(localDir, safeName), req.file.buffer);

      // نسجل المسار في الداتابيز
      await productsQueries.addProductImageByPath(id, filePath, imageNote);

      return res.json({
        success: true,
        message: 'تم إضافة الصورة بنجاح',
        imagePath: filePath
      });
    }

    // 2) التوافق القديم (base64) — للموبايل القديم
    const { imageBase64 } = req.body;
    if (imageBase64) {
      await productsQueries.addProductImage(id, imageBase64, imageNote);
      return res.json({
        success: true,
        message: 'تم إضافة الصورة بنجاح (base64)'
      });
    }

    return errorResponse(res, 'الصورة مطلوبة', 400);
  } catch (err) {
    console.error('خطأ في إضافة الصورة:', err);
    return errorResponse(res, 'فشل إضافة الصورة', 500, err.message);
  }
}

// حذف صورة
async function deleteImage(req, res) {
  try {
    const { id } = req.params;

    await productsQueries.deleteProductImage(id);

    return res.json({
      success: true,
      message: 'تم حذف الصورة'
    });
  } catch (err) {
    console.error('خطأ في حذف الصورة:', err);
    return errorResponse(res, 'فشل حذف الصورة', 500, err.message);
  }
}

// حفظ مكونات المنتج — بنوعي بلازور: قطعة تُسجَّل هنا بمتغيراتها،
// أو قطعة مسجلة كمنتج (LinkedProductId)، مع الكمية والملحوظة
async function saveComponents(req, res) {
  try {
    const { id } = req.params;
    const { components, createdBy } = req.body;

    if (!components || !Array.isArray(components)) {
      return errorResponse(res, 'المكونات مطلوبة', 400);
    }

    const normalized = components.map((comp) => ({
      componentId: comp.componentId ?? comp.ComponentId ?? null,
      componentName: comp.componentName ?? comp.ComponentName ?? '',
      quantity: parseInt(comp.quantity ?? comp.Quantity, 10) || 1,
      componentKind: comp.componentKind ?? comp.ComponentKind ?? null,
      linkedProductId: comp.linkedProductId ?? comp.LinkedProductId ?? null,
      specNote: comp.specNote ?? comp.SpecNote ?? null,
    })).filter((comp) => String(comp.componentName).trim() !== '' || comp.linkedProductId);

    const saved = await productsQueries.saveProductComponents(id, normalized, createdBy);

    return res.json({
      success: true,
      message: 'تم حفظ المكونات بنجاح',
      components: saved,
    });
  } catch (err) {
    console.error('خطأ في حفظ المكونات:', err);
    return errorResponse(res, 'فشل حفظ المكونات', 500, err.message);
  }
}

// ═══════════════════════════════════════════════════════════════
// صور المكونات — مرآة بلازور: ملف في uploads/component-images وصف في
// ComponentImages بنوع (Drawing/Manufacturing/Final)، حتى 5MB للصورة
// ═══════════════════════════════════════════════════════════════

const COMPONENT_IMG_FOLDER = 'uploads/component-images';
const uploadComponentImage = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const allowed = ['.jpg', '.jpeg', '.png', '.gif', '.webp'];
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!allowed.includes(ext)) {
      return cb(new Error('صيغة الصورة غير مدعومة'));
    }
    cb(null, true);
  }
}).single('image');

async function addComponentImage(req, res) {
  try {
    const productId = parseInt(req.params.id, 10);
    const componentId = parseInt(req.params.componentId, 10);
    if (!Number.isInteger(productId) || !Number.isInteger(componentId)) {
      return errorResponse(res, 'معرّفات غير صالحة', 400);
    }
    const product = await productsQueries.getProductById(productId);
    if (!product) return notFoundResponse(res, 'المنتج غير موجود');
    const owns = (product.components || []).some((c) => c.ComponentID === componentId);
    if (!owns) return notFoundResponse(res, 'المكون غير موجود في هذا المنتج');
    if (!req.file) return errorResponse(res, 'لم يتم إرسال صورة', 400);

    const dir = path.join(COMPONENT_IMG_FOLDER, String(componentId));
    fs.mkdirSync(dir, { recursive: true });
    const ext = path.extname(req.file.originalname || '').toLowerCase() || '.jpg';
    const fileName = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}${ext}`;
    const relativePath = path.posix.join(COMPONENT_IMG_FOLDER, String(componentId), fileName);
    fs.writeFileSync(path.join(dir, fileName), req.file.buffer);

    const result = await productsQueries.addComponentImage(
      componentId, relativePath, req.body?.kind || 'Final'
    );
    if (!result.supported) {
      try { fs.unlinkSync(path.join(dir, fileName)); } catch (_) { /* ignore */ }
      return errorResponse(res, 'صور المكونات غير مهيأة في قاعدة البيانات بعد (سكربت صور المكونات)', 400);
    }
    return res.json({ success: true, message: 'تمت إضافة صورة المكون', imageId: result.imageId, imagePath: relativePath });
  } catch (err) {
    console.error('خطأ في إضافة صورة المكون:', err);
    return errorResponse(res, 'فشل إضافة صورة المكون', 500, err.message);
  }
}

async function deleteComponentImage(req, res) {
  try {
    const componentId = parseInt(req.params.componentId, 10);
    const imageId = parseInt(req.params.imageId, 10);
    if (!Number.isInteger(componentId) || !Number.isInteger(imageId)) {
      return errorResponse(res, 'معرّفات غير صالحة', 400);
    }
    const result = await productsQueries.deleteComponentImage(componentId, imageId);
    if (!result.supported) {
      return errorResponse(res, 'صور المكونات غير مهيأة في قاعدة البيانات بعد', 400);
    }
    if (!result.removed) return notFoundResponse(res, 'الصورة غير موجودة');
    return res.json({ success: true, message: 'تم حذف صورة المكون' });
  } catch (err) {
    console.error('خطأ في حذف صورة المكون:', err);
    return errorResponse(res, 'فشل حذف صورة المكون', 500, err.message);
  }
}

// سجل تغييرات التسعير — محتوى حوار بلازور بالصلاحية نفسها (قارئ منتج)
async function getPriceChangeLog(req, res) {
  try {
    const productId = parseInt(req.params.id, 10);
    if (!Number.isInteger(productId) || productId <= 0) {
      return errorResponse(res, 'رقم المنتج غير صالح', 400);
    }
    const entries = await productsQueries.getProductPriceChangeLog(productId);
    return res.json({ success: true, entries: scopePriceChangeLog(entries, req.auth) });
  } catch (err) {
    console.error('خطأ في جلب سجل تغييرات التسعير:', err);
    return errorResponse(res, 'فشل تحميل سجل تغييرات التسعير', 500, err.message);
  }
}

// سجل أحداث المنتج (Audit) — مصدر تبويب بلازور السادس
async function getAuditLog(req, res) {
  try {
    const productId = parseInt(req.params.id, 10);
    if (!Number.isInteger(productId) || productId <= 0) {
      return errorResponse(res, 'رقم المنتج غير صالح', 400);
    }
    const entries = await productsQueries.getProductAuditLog(productId);
    return res.json({ success: true, entries });
  } catch (err) {
    console.error('خطأ في جلب سجل الأحداث:', err);
    return errorResponse(res, 'فشل تحميل سجل الأحداث', 500, err.message);
  }
}

// ═══════════════════════════════════════════════════════════════
// إجراءات عمل التسعير — مرآة تبويب «إجراءات العمل» في نموذج بلازور:
// العرض مرشّح بالحالة الحالية ودور المستخدم (AllowedRole)، والتنفيذ
// يعيد التحقق داخل معاملة بقفل الصف في الاستعلام.
// ═══════════════════════════════════════════════════════════════

async function getPricingTransitions(req, res) {
  try {
    const productId = parseInt(req.params.id, 10);
    if (!Number.isInteger(productId) || productId <= 0) {
      return errorResponse(res, 'رقم المنتج غير صالح', 400);
    }
    const data = await productsQueries.getProductPricingTransitions(productId);
    if (!data.productFound) return notFoundResponse(res, 'المنتج غير موجود');
    const transitions = pricingWorkflow.filterTransitionsForRole(
      data.rows,
      data.pricingStatusId,
      req.auth?.role
    );
    return res.json({ success: true, transitions });
  } catch (err) {
    console.error('خطأ في جلب إجراءات العمل:', err);
    return errorResponse(res, 'فشل تحميل إجراءات العمل', 500, err.message);
  }
}

async function executePricingTransition(req, res) {
  try {
    const productId = parseInt(req.params.id, 10);
    const transitionId = parseInt(req.body?.transitionId, 10);
    if (!Number.isInteger(productId) || productId <= 0) {
      return errorResponse(res, 'رقم المنتج غير صالح', 400);
    }
    if (!Number.isInteger(transitionId) || transitionId <= 0) {
      return errorResponse(res, 'رقم إجراء العمل غير صالح', 400);
    }
    const username = req.user?.username || req.auth?.username;
    const result = await productsQueries.executeProductPricingTransition(
      productId,
      transitionId,
      {
        username,
        userRole: req.auth?.role,
        canUseWorkflowServices: productsPolicy.canUsePricingWorkflow(req.auth),
      }
    );
    if (!result.ok) {
      if (result.code === 'NOT_FOUND' || result.code === 'TRANSITION_NOT_FOUND') {
        return notFoundResponse(res, result.message);
      }
      if (result.code === 'ROLE' || result.code === 'SERVICE_GATE') {
        return errorResponse(res, result.message, 403);
      }
      return errorResponse(res, result.message, 400);
    }
    // إشعار المسار الخاص بنصوص بلازور — أفضل جهد كما في البدائل:
    // فشل الإشعار لا يُفشل الإجراء المنفَّذ
    if (result.notification?.target) {
      try {
        await notificationsQueries.createNotificationSmart(
          {
            title: result.notification.title,
            message: result.notification.message,
            relatedTable: 'Products',
            relatedId: productId,
            formName: 'products/form',
            createdBy: username,
          },
          result.notification.target
        );
      } catch (_) { /* الإشعار أفضل جهد */ }
    }
    return res.json({
      success: true,
      message: 'تم تنفيذ الإجراء بنجاح',
      pricingStatusId: result.newStatusId,
      pricingStatusName: pricingWorkflow.statusName(result.newStatusId),
      pricingStatusLabel: pricingWorkflow.statusLabel(result.newStatusId),
    });
  } catch (err) {
    console.error('خطأ في تنفيذ إجراء العمل:', err);
    return errorResponse(res, 'فشل تنفيذ إجراء العمل', 500, err.message);
  }
}

// تعليم صورة المنتج «رئيسية» (مرآة SetAsPrimary في بلازور)
async function setPrimaryImage(req, res) {
  try {
    const productId = parseInt(req.params.id, 10);
    const imageId = parseInt(req.params.imageId, 10);
    if (!Number.isInteger(productId) || !Number.isInteger(imageId)) {
      return errorResponse(res, 'معرّفات غير صالحة', 400);
    }
    const result = await productsQueries.setPrimaryProductImage(productId, imageId);
    if (!result.supported) {
      return errorResponse(res, 'تعليم الصورة الرئيسية غير مهيأ في قاعدة البيانات بعد', 400);
    }
    if (!result.found) return notFoundResponse(res, 'الصورة غير موجودة');
    return res.json({ success: true, message: 'تم تعيين الصورة الرئيسية' });
  } catch (err) {
    console.error('خطأ في تعيين الصورة الرئيسية:', err);
    return errorResponse(res, 'فشل تعيين الصورة الرئيسية', 500, err.message);
  }
}

// ═══════════════════════════════════════════════════════════════
// بدائل المصنع — مرآة ProductService في بلازور
// الصلاحيات تُفرض في المسارات (authorization.policy.products)
// ═══════════════════════════════════════════════════════════════

const ALT_IMG_FOLDER = 'uploads/product-alternative-images';
const uploadAlternativeImage = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: factoryAlternatives.MAX_IMAGE_SIZE },
  fileFilter: (req, file, cb) => {
    const allowed = ['.jpg', '.jpeg', '.png', '.gif', '.webp'];
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!allowed.includes(ext)) {
      return cb(new Error('صيغة الصورة غير مدعومة'));
    }
    cb(null, true);
  }
}).single('image');

function parseAltIds(req) {
  const productId = parseInt(req.params.id, 10);
  const alternativeId = parseInt(req.params.altId, 10);
  return {
    productId: Number.isInteger(productId) && productId > 0 ? productId : null,
    alternativeId: Number.isInteger(alternativeId) && alternativeId > 0 ? alternativeId : null,
  };
}

// إشعار أدوار بلازور عند حفظ بديل (Admin/SalesManager/AccountManager/Sales)
// — أفضل جهد: فشل الإشعار لا يُفشل الحفظ
async function notifyAlternativeSaved(productId, productName, action, username) {
  const targets = ['Admin', 'SalesManager', 'AccountManager', 'Sales'];
  for (const target of targets) {
    try {
      await notificationsQueries.createNotificationSmart(
        {
          title: 'بدائل المصنع',
          message: `${action} بديل مصنع للمنتج ${productName}`,
          relatedTable: 'Products',
          relatedId: productId,
          formName: 'products/form',
          createdBy: username,
        },
        target
      );
    } catch (_) { /* الإشعار أفضل جهد */ }
  }
}

async function getAlternatives(req, res) {
  try {
    const productId = parseInt(req.params.id, 10);
    if (!Number.isInteger(productId) || productId <= 0) {
      return errorResponse(res, 'رقم المنتج غير صالح', 400);
    }
    const result = await productsQueries.getProductAlternatives(productId);
    return res.json({
      success: true,
      supported: result.supported,
      alternatives: result.items.map((a) => scopeAlternativeSale(a, req.auth)),
    });
  } catch (err) {
    console.error('خطأ في جلب بدائل المصنع:', err);
    return errorResponse(res, 'فشل تحميل بدائل المصنع', 500, err.message);
  }
}

async function createAlternative(req, res) {
  try {
    const productId = parseInt(req.params.id, 10);
    if (!Number.isInteger(productId) || productId <= 0) {
      return errorResponse(res, 'رقم المنتج غير صالح', 400);
    }
    const product = await productsQueries.getProductById(productId);
    if (!product) return notFoundResponse(res, 'المنتج غير موجود');

    const data = factoryAlternatives.sanitizeAlternative(req.body);
    const margins = await pricingQueries.getActiveMargins();
    const validationError = factoryAlternatives.validateAlternative(data, margins);
    if (validationError) return errorResponse(res, validationError, 400);
    const sales = factoryAlternatives.buildSuggestedSales(data.costs, margins);

    const alternativeId = await productsQueries.createProductAlternative(
      productId, data, sales, req.user.username
    );
    await notifyAlternativeSaved(productId, product.ProductName, 'تمت إضافة', req.user.username);
    const created = await productsQueries.getProductAlternative(productId, alternativeId);
    return res.json({ success: true, message: 'تمت إضافة البديل بنجاح', alternative: scopeAlternativeSale(created, req.auth) });
  } catch (err) {
    console.error('خطأ في إضافة بديل المصنع:', err);
    return errorResponse(res, 'فشل إضافة البديل', 500, err.message);
  }
}

async function updateAlternative(req, res) {
  try {
    const { productId, alternativeId } = parseAltIds(req);
    if (!productId || !alternativeId) return errorResponse(res, 'معرّفات غير صالحة', 400);
    const existing = await productsQueries.getProductAlternative(productId, alternativeId);
    if (!existing) return notFoundResponse(res, 'البديل غير موجود');
    if (!factoryAlternatives.canModifyAlternative(existing)) {
      return errorResponse(res, 'لا يمكن تعديل بديل معتمد', 400);
    }
    const data = factoryAlternatives.sanitizeAlternative(req.body);
    const margins = await pricingQueries.getActiveMargins();
    const validationError = factoryAlternatives.validateAlternative(data, margins);
    if (validationError) return errorResponse(res, validationError, 400);
    const sales = factoryAlternatives.buildSuggestedSales(data.costs, margins);
    await productsQueries.updateProductAlternative(productId, alternativeId, data, sales, existing.status);
    const updated = await productsQueries.getProductAlternative(productId, alternativeId);
    return res.json({ success: true, message: 'تم حفظ البديل بنجاح', alternative: scopeAlternativeSale(updated, req.auth) });
  } catch (err) {
    console.error('خطأ في تعديل بديل المصنع:', err);
    return errorResponse(res, 'فشل تعديل البديل', 500, err.message);
  }
}

async function deleteAlternative(req, res) {
  try {
    const { productId, alternativeId } = parseAltIds(req);
    if (!productId || !alternativeId) return errorResponse(res, 'معرّفات غير صالحة', 400);
    const existing = await productsQueries.getProductAlternative(productId, alternativeId);
    if (!existing) return notFoundResponse(res, 'البديل غير موجود');
    if (!factoryAlternatives.canDeleteAlternative(existing)) {
      return errorResponse(res, 'لا يمكن حذف بديل معتمد أو أساسي — قم برفضه أولًا أو اعتمد بديلًا آخر', 400);
    }
    await productsQueries.deleteProductAlternative(productId, alternativeId);
    return res.json({ success: true, message: 'تم حذف البديل' });
  } catch (err) {
    console.error('خطأ في حذف بديل المصنع:', err);
    return errorResponse(res, 'فشل حذف البديل', 500, err.message);
  }
}

async function approveAlternative(req, res) {
  try {
    const { productId, alternativeId } = parseAltIds(req);
    if (!productId || !alternativeId) return errorResponse(res, 'معرّفات غير صالحة', 400);
    const existing = await productsQueries.getProductAlternative(productId, alternativeId);
    if (!existing) return notFoundResponse(res, 'البديل غير موجود');
    const result = await productsQueries.approveProductAlternative(productId, alternativeId, req.user.username);
    if (!result.found) return notFoundResponse(res, 'البديل أو المنتج غير موجود');
    // إشعار منشئ المنتج كما في بلازور (أفضل جهد)
    if (result.productCreatedBy && result.productCreatedBy !== req.user.username) {
      try {
        await notificationsQueries.createNotificationSmart(
          {
            title: 'تم اعتماد بديل مصنع',
            message: `تم اعتماد البديل ${result.alternativeName} للمنتج ${result.productName}. وأصبح جاهزًا للاستخدام وأمر التشغيل الحالي سيعكس هذا الاعتماد.`,
            relatedTable: 'Products',
            relatedId: productId,
            formName: 'products/form',
            createdBy: req.user.username,
          },
          result.productCreatedBy
        );
      } catch (_) { /* الإشعار أفضل جهد */ }
    }
    return res.json({
      success: true,
      message: 'تم اعتماد البديل وأصبح المرجع الرسمي للمنتج',
      pricingStatusId: 3,
    });
  } catch (err) {
    console.error('خطأ في اعتماد بديل المصنع:', err);
    return errorResponse(res, 'فشل اعتماد البديل', 500, err.message);
  }
}

async function rejectAlternative(req, res) {
  try {
    const { productId, alternativeId } = parseAltIds(req);
    if (!productId || !alternativeId) return errorResponse(res, 'معرّفات غير صالحة', 400);
    const existing = await productsQueries.getProductAlternative(productId, alternativeId);
    if (!existing) return notFoundResponse(res, 'البديل غير موجود');
    if (existing.status === factoryAlternatives.STATUSES.Approved) {
      return errorResponse(res, 'لا يمكن رفض البديل المعتمد مباشرة — اعتمد بديلًا آخر أولًا', 400);
    }
    const result = await productsQueries.rejectProductAlternative(productId, alternativeId, req.user.username);
    if (!result.found) return notFoundResponse(res, 'البديل غير موجود');
    if (result.productCreatedBy && result.productCreatedBy !== req.user.username) {
      try {
        await notificationsQueries.createNotificationSmart(
          {
            title: 'تم رفض بديل مصنع',
            message: `تم رفض البديل ${result.alternativeName} للمنتج ${result.productName}.`,
            relatedTable: 'Products',
            relatedId: productId,
            formName: 'products/form',
            createdBy: req.user.username,
          },
          result.productCreatedBy
        );
      } catch (_) { /* الإشعار أفضل جهد */ }
    }
    return res.json({ success: true, message: 'تم رفض البديل' });
  } catch (err) {
    console.error('خطأ في رفض بديل المصنع:', err);
    return errorResponse(res, 'فشل رفض البديل', 500, err.message);
  }
}

async function addAlternativeImage(req, res) {
  try {
    const { productId, alternativeId } = parseAltIds(req);
    if (!productId || !alternativeId) return errorResponse(res, 'معرّفات غير صالحة', 400);
    const existing = await productsQueries.getProductAlternative(productId, alternativeId);
    if (!existing) return notFoundResponse(res, 'البديل غير موجود');
    if (!req.file) return errorResponse(res, 'لم يتم إرسال صورة', 400);

    const dir = path.join(ALT_IMG_FOLDER, String(productId), String(alternativeId));
    fs.mkdirSync(dir, { recursive: true });
    const ext = path.extname(req.file.originalname || '').toLowerCase() || '.jpg';
    const fileName = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}${ext}`;
    const relativePath = path.posix.join(ALT_IMG_FOLDER, String(productId), String(alternativeId), fileName);
    fs.writeFileSync(path.join(dir, fileName), req.file.buffer);

    const result = await productsQueries.addAlternativeImage(
      alternativeId, relativePath, req.body?.caption || null
    );
    if (!result.added) {
      try { fs.unlinkSync(path.join(dir, fileName)); } catch (_) { /* ignore */ }
      return errorResponse(res, `الحد الأقصى ${factoryAlternatives.MAX_IMAGES} صور للبديل`, 400);
    }
    return res.json({ success: true, message: 'تمت إضافة صورة البديل', imageId: result.imageId, imagePath: relativePath });
  } catch (err) {
    console.error('خطأ في إضافة صورة البديل:', err);
    return errorResponse(res, 'فشل إضافة صورة البديل', 500, err.message);
  }
}

async function deleteAlternativeImage(req, res) {
  try {
    const { productId, alternativeId } = parseAltIds(req);
    const imageId = parseInt(req.params.imageId, 10);
    if (!productId || !alternativeId || !Number.isInteger(imageId)) {
      return errorResponse(res, 'معرّفات غير صالحة', 400);
    }
    const removed = await productsQueries.deleteAlternativeImage(alternativeId, imageId);
    if (!removed) return notFoundResponse(res, 'الصورة غير موجودة');
    return res.json({ success: true, message: 'تم حذف صورة البديل' });
  } catch (err) {
    console.error('خطأ في حذف صورة البديل:', err);
    return errorResponse(res, 'فشل حذف صورة البديل', 500, err.message);
  }
}
// حذف منتج مع منع حذف المنتجات المستخدمة في مستندات أو حركات مخزون.
async function remove(req, res) {
  try {
    const productId = parseInt(req.params.id, 10);
    if (!Number.isInteger(productId) || productId <= 0) {
      return errorResponse(res, 'رقم المنتج غير صالح', 400);
    }

    const deleted = await productsQueries.deleteProduct(productId);
    if (!deleted) return notFoundResponse(res, 'المنتج غير موجود');

    return res.json({ success: true, message: 'تم حذف المنتج بنجاح' });
  } catch (err) {
    console.error('خطأ في حذف المنتج:', err);
    if (err.number === 547) {
      return errorResponse(
        res,
        'لا يمكن حذف المنتج لأنه مستخدم في فاتورة أو حركة مخزون أو مستند مرتبط.',
        409,
        err.message
      );
    }
    return errorResponse(res, 'فشل حذف المنتج', 500, err.message);
  }
}

// ===================================
// رفع ملف PDF المنتج — مرآة بلازور ProductForm.razor:4729 (UploadPdf)
// وحد الحجم 10MB في :3061 (MaxPdfSize). الشكل الذي يتوقعه التطبيق:
// JSON { pdfBase64 } أو multipart بحقل pdf. تخزين مزدوج كما قررت
// الجولة الأولى: ملف uploads/pdf/<hex>.pdf (+ PdfPath) وعمود PDFFile
// الذي تخدمه نقطة القراءة القائمة GET /:id/pdf.
// ===================================
const PRODUCT_PDF_FOLDER = 'uploads/pdf';
const MAX_PDF_SIZE = 10 * 1024 * 1024; // 10 ميجا — ProductForm.razor:3061

const uploadProductPdfFile = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_PDF_SIZE },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (ext !== '.pdf') {
      return cb(new Error('صيغة الملف غير مدعومة — PDF فقط'));
    }
    cb(null, true);
  }
}).single('pdf');

// يمرر multipart إلى multer ويترك JSON (pdfBase64) كما هو للمتحكم
function uploadProductPdf(req, res, next) {
  if (req.is('multipart/form-data')) {
    return uploadProductPdfFile(req, res, next);
  }
  return next();
}

async function uploadPdf(req, res) {
  try {
    const productId = parseInt(req.params.id, 10);
    if (!Number.isInteger(productId) || productId <= 0) {
      return errorResponse(res, 'رقم المنتج غير صالح', 400);
    }

    let buffer = null;
    if (req.file) {
      buffer = req.file.buffer;
    } else if (req.body && req.body.pdfBase64) {
      buffer = Buffer.from(String(req.body.pdfBase64), 'base64');
    }
    if (!buffer || buffer.length === 0) {
      return errorResponse(res, 'ملف PDF مطلوب', 400);
    }
    if (buffer.length > MAX_PDF_SIZE) {
      return errorResponse(res, 'حجم الملف يتجاوز 10 ميجا', 400);
    }
    // بصمة PDF السحرية %PDF-
    if (!(buffer[0] === 0x25 && buffer[1] === 0x50 && buffer[2] === 0x44 && buffer[3] === 0x46 && buffer[4] === 0x2D)) {
      return errorResponse(res, 'الملف ليس PDF صالحًا', 400);
    }

    const pool = await connectDB();
    const exists = await pool.request()
      .input('id', sql.Int, productId)
      .query('SELECT ProductID FROM Products WHERE ProductID = @id');
    if (exists.recordset.length === 0) {
      return notFoundResponse(res, 'المنتج غير موجود');
    }

    // 1) ملف على القرص تحت uploads/pdf باسم عشوائي آمن
    const safeName = `${crypto.randomBytes(16).toString('hex')}.pdf`;
    const pdfPath = `/${PRODUCT_PDF_FOLDER}/${safeName}`;
    const localDir = path.join(process.cwd(), PRODUCT_PDF_FOLDER);
    fs.mkdirSync(localDir, { recursive: true });
    fs.writeFileSync(path.join(localDir, safeName), buffer);

    // 2) عمود PDFFile (تخدمه نقطة القراءة) + PdfPath للمسار على القرص
    await pool.request()
      .input('id', sql.Int, productId)
      .input('pdfFile', sql.VarBinary(sql.MAX), buffer)
      .input('pdfPath', sql.NVarChar(500), pdfPath)
      .query('UPDATE Products SET PDFFile = @pdfFile, PdfPath = @pdfPath WHERE ProductID = @id');

    return res.json({
      success: true,
      message: 'تم رفع ملف PDF بنجاح',
      pdfPath,
    });
  } catch (err) {
    console.error('خطأ في رفع PDF المنتج:', err);
    return errorResponse(res, err.message || 'فشل رفع ملف PDF', err.statusCode || 500, err.message);
  }
}

// دالة لجلب ملف PDF المنتج
async function getProductPdf(req, res) {
  try {
    const { id } = req.params;
    
    const pool = await connectDB();
    const result = await pool.request()
      .input('id', sql.Int, id)
      .query('SELECT PDFFile FROM Products WHERE ProductID = @id');

    // 1. التأكد إن المنتج موجود
    if (!result.recordset || result.recordset.length === 0) {
      return res.status(404).send('المنتج غير موجود');
    }

    const fileData = result.recordset[0].PDFFile;

    // 2. التأكد إن فيه ملف فعلاً ومش NULL
    if (!fileData) {
      return res.status(404).send('لا يوجد ملف PDF لهذا المنتج');
    }

    // 3. إعداد الـ Headers
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Length', fileData.length); // مهم عشان التطبيق يعرف حجم الملف
    res.setHeader('Content-Disposition', `inline; filename="product_${id}.pdf"`);

    // 4. إرسال الملف (Buffer)
    res.write(fileData);
    res.end();

  } catch (err) {
    console.error('❌ خطأ في جلب PDF:', err);
    res.status(500).send('خطأ في السيرفر');
  }
}



// ===================================
// ورقة تكلفة المصنع — قراءة وحفظ (الأدوار من سياسات المسارات:
// ShowCost للقراءة وCanEditCost للحفظ، بتعريف بلازور)
// ===================================
async function getCostSheet(req, res) {
  try {
    const productId = parseInt(req.params.id, 10);
    if (!Number.isInteger(productId) || productId <= 0) {
      return errorResponse(res, 'رقم المنتج غير صالح', 400);
    }

    const data = await productsQueries.getProductCostSheet(productId);
    if (!data) return notFoundResponse(res, 'المنتج غير موجود');

    const tiers = {};
    for (const tier of factoryCost.TIERS) {
      tiers[tier] = factoryCost.sheetToResponse(data.sheets[tier]);
    }

    // الشكلان معًا: tiers في الجذر كما كان، وdata.sheets كما يقرأه
    // التطبيق الحالي في شاشة تعديل المنتج
    return res.json({
      success: true,
      tiers,
      itemNames: data.itemNames,
      data: { sheets: tiers, itemNames: data.itemNames },
    });
  } catch (err) {
    console.error('خطأ في جلب ورقة التكلفة:', err);
    return errorResponse(res, 'فشل تحميل ورقة التكلفة', 500, err.message);
  }
}

// الورقة المدمجة «المنتج بالكامل» — قراءة فقط لأدوار ShowCost
// (بوابة المسار)، وجسمها بقائمة حقول مغلقة في mergedCostToResponse:
// لا سعر بيع لأي دور، والمبيعات لا تصل هنا أصلًا.
async function getMergedCostSheet(req, res) {
  try {
    const productId = parseInt(req.params.id, 10);
    if (!Number.isInteger(productId) || productId <= 0) {
      return errorResponse(res, 'رقم المنتج غير صالح', 400);
    }

    const data = await productsQueries.getProductMergedCost(productId);
    if (!data) return notFoundResponse(res, 'المنتج غير موجود');

    return res.json({ success: true, data });
  } catch (err) {
    console.error('خطأ في جلب الورقة المدمجة:', err);
    return errorResponse(res, 'فشل تحميل الورقة المدمجة', 500, err.message);
  }
}

async function saveCostSheet(req, res) {
  try {
    const productId = parseInt(req.params.id, 10);
    if (!Number.isInteger(productId) || productId <= 0) {
      return errorResponse(res, 'رقم المنتج غير صالح', 400);
    }

    const rawSheets = req.body?.sheets ?? req.body;
    if (!rawSheets || typeof rawSheets !== 'object') {
      return errorResponse(res, 'بيانات الورقة مطلوبة', 400);
    }

    const sheets = factoryCost.sanitizeSheets(rawSheets);
    const user =
      req.auth?.username || req.body?.changedBy || 'System';
    const result = await productsQueries.saveProductCostSheet(
      productId,
      sheets,
      user
    );
    if (!result) return notFoundResponse(res, 'المنتج غير موجود');

    const totals = {};
    for (const tier of factoryCost.TIERS) {
      totals[tier] = result.totals[tier].total;
    }

    return res.json({
      success: true,
      message: 'تم حفظ ورقة التكلفة بنجاح',
      totals,
    });
  } catch (err) {
    console.error('خطأ في حفظ ورقة التكلفة:', err);
    return errorResponse(res, 'فشل حفظ ورقة التكلفة', 500, err.message);
  }
}

// ═══════════════════════════════════════════════════════════════
// متغيرات المواصفات (Spec) — مرآة SpecService في بلازور:
// أسئلة قياسية، وإجابات مالك (Product/Alternative/Component)،
// وصور لكل متغير في uploads/variable-images (حتى 5MB — حد بلازور).
// تحقق الاكتمال هنا هو حارس بلازور نفسه (ProductForm :6009 وقاعدة
// تبويب المكونات :915): كل متغير كتالوج على كل قطعة «في الغرفة»
// وعلى البديل قبل الحفظ، و«لا يوجد» إجابة مقبولة.
// ═══════════════════════════════════════════════════════════════

async function getSpecQuestions(req, res) {
  try {
    const questions = await productsQueries.getStandardSpecQuestions();
    return res.json({ success: true, questions });
  } catch (err) {
    console.error('خطأ في جلب أسئلة المواصفات:', err);
    return errorResponse(res, 'فشل تحميل أسئلة المواصفات', 500, err.message);
  }
}

function parseSpecOwner(req) {
  const ownerType = specVars.sanitizeOwnerType(
    req.query?.ownerType ?? req.body?.ownerType
  );
  const ownerId = parseInt(req.query?.ownerId ?? req.body?.ownerId, 10);
  return { ownerType, ownerId };
}

async function getSpecAnswers(req, res) {
  try {
    const { ownerType, ownerId } = parseSpecOwner(req);
    if (!ownerType) return errorResponse(res, 'نوع المالك غير صالح', 400);
    if (!Number.isInteger(ownerId) || ownerId <= 0) {
      return errorResponse(res, 'معرّف المالك غير صالح', 400);
    }
    const answers = await productsQueries.getSpecAnswers(ownerType, ownerId);
    return res.json({ success: true, answers });
  } catch (err) {
    console.error('خطأ في جلب إجابات المواصفات:', err);
    return errorResponse(res, 'فشل تحميل إجابات المواصفات', 500, err.message);
  }
}

async function saveSpecAnswers(req, res) {
  try {
    const { ownerType, ownerId } = parseSpecOwner(req);
    if (!ownerType) return errorResponse(res, 'نوع المالك غير صالح', 400);
    // نص بلازور الحرفي من SaveAnswersAsync
    if (!Number.isInteger(ownerId) || ownerId <= 0) {
      return errorResponse(res, 'احفظ السجل أولاً ثم سجّل المتغيرات.', 400);
    }
    const rawAnswers = Array.isArray(req.body?.answers) ? req.body.answers : [];
    const answers = rawAnswers.map(specVars.normalizeAnswer).filter(Boolean);

    // تحقق الاكتمال قبل أي كتابة — كما يتحقق نموذج بلازور قبل الحفظ
    if (ownerType === specVars.OWNERS.Component) {
      const info = await productsQueries.getSpecComponentOwnerInfo(ownerId);
      if (!info) return notFoundResponse(res, 'المكون غير موجود');
      if (info.componentKind === 'Piece') {
        const questions = await productsQueries.getStandardSpecQuestions();
        const name = String(info.componentName ?? '').trim() || 'بدون اسم';
        const error = specVars.completenessError(questions, answers, `القطعة ${name}`);
        if (error) return errorResponse(res, error, 400);
      }
    } else if (ownerType === specVars.OWNERS.Alternative) {
      const info = await productsQueries.getSpecAlternativeOwnerInfo(ownerId);
      if (info && !info.found) return notFoundResponse(res, 'البديل غير موجود');
      if (info && info.found) {
        const questions = await productsQueries.getStandardSpecQuestions();
        const error = specVars.completenessError(questions, answers, 'متغيرات البديل');
        if (error) return errorResponse(res, error, 400);
      }
    }

    const result = await productsQueries.saveSpecAnswers(ownerType, ownerId, answers);
    return res.json({
      success: true,
      message: result.message || 'تم حفظ المتغيرات.',
    });
  } catch (err) {
    console.error('خطأ في حفظ إجابات المواصفات:', err);
    return errorResponse(res, 'فشل حفظ المتغيرات', 500, err.message);
  }
}

async function getSpecVariableImages(req, res) {
  try {
    const { ownerType, ownerId } = parseSpecOwner(req);
    if (!ownerType) return errorResponse(res, 'نوع المالك غير صالح', 400);
    if (!Number.isInteger(ownerId) || ownerId <= 0) {
      return errorResponse(res, 'معرّف المالك غير صالح', 400);
    }
    const images = await productsQueries.getSpecVariableImages(ownerType, ownerId);
    return res.json({ success: true, images });
  } catch (err) {
    console.error('خطأ في جلب صور المتغيرات:', err);
    return errorResponse(res, 'فشل تحميل صور المتغيرات', 500, err.message);
  }
}

const SPEC_IMG_FOLDER = 'uploads/variable-images';
const uploadSpecVariableImage = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const allowed = ['.jpg', '.jpeg', '.png', '.gif', '.webp'];
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!allowed.includes(ext)) {
      return cb(new Error('صيغة الصورة غير مدعومة'));
    }
    cb(null, true);
  },
}).single('image');

async function addSpecVariableImage(req, res) {
  try {
    const ownerType = specVars.sanitizeOwnerType(req.body?.ownerType);
    const ownerId = parseInt(req.body?.ownerId, 10);
    const questionId = parseInt(req.body?.questionId, 10);
    if (!ownerType) return errorResponse(res, 'نوع المالك غير صالح', 400);
    if (!Number.isInteger(ownerId) || ownerId <= 0) {
      return errorResponse(res, 'احفظ السجل أولاً ثم سجّل المتغيرات.', 400);
    }
    if (!Number.isInteger(questionId) || questionId <= 0) {
      return errorResponse(res, 'السؤال غير صالح', 400);
    }
    if (!req.file) return errorResponse(res, 'لم يتم إرسال صورة', 400);

    fs.mkdirSync(SPEC_IMG_FOLDER, { recursive: true });
    const ext = path.extname(req.file.originalname || '').toLowerCase() || '.jpg';
    const fileName = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}${ext}`;
    const relativePath = path.posix.join(SPEC_IMG_FOLDER, fileName);
    fs.writeFileSync(path.join(SPEC_IMG_FOLDER, fileName), req.file.buffer);

    const result = await productsQueries.addSpecVariableImage(
      ownerType, ownerId, questionId, relativePath
    );
    if (!result.supported) {
      try { fs.unlinkSync(path.join(SPEC_IMG_FOLDER, fileName)); } catch (_) { /* ignore */ }
      return errorResponse(res, 'صور المتغيرات غير مهيأة في قاعدة البيانات بعد', 400);
    }
    return res.json({
      success: true,
      message: 'تمت إضافة صورة المتغير',
      imageId: result.imageId,
      imagePath: relativePath,
      questionId,
    });
  } catch (err) {
    console.error('خطأ في إضافة صورة متغير:', err);
    return errorResponse(res, 'فشل إضافة صورة المتغير', 500, err.message);
  }
}

async function deleteSpecVariableImage(req, res) {
  try {
    const imageId = parseInt(req.params.imageId, 10);
    const { ownerType, ownerId } = parseSpecOwner(req);
    if (!ownerType) return errorResponse(res, 'نوع المالك غير صالح', 400);
    if (!Number.isInteger(ownerId) || ownerId <= 0 || !Number.isInteger(imageId)) {
      return errorResponse(res, 'معرّفات غير صالحة', 400);
    }
    const result = await productsQueries.deleteSpecVariableImage(ownerType, ownerId, imageId);
    if (!result.supported) {
      return errorResponse(res, 'صور المتغيرات غير مهيأة في قاعدة البيانات بعد', 400);
    }
    if (!result.removed) return notFoundResponse(res, 'الصورة غير موجودة');
    return res.json({ success: true, message: 'تم حذف صورة المتغير' });
  } catch (err) {
    console.error('خطأ في حذف صورة متغير:', err);
    return errorResponse(res, 'فشل حذف صورة المتغير', 500, err.message);
  }
}

// تصدير الدوال
module.exports = {
  getGroups,
  getAll,
  getStats,
  getPricingStatuses,
  getById,
  create,
  update,
  getCostSheet,
  getMergedCostSheet,
  saveCostSheet,
  uploadProductImage,
  addImage,
  deleteImage,
  saveComponents,
  remove,
  getProductPdf,
  uploadProductPdf,
  uploadPdf,
  setPrimaryImage,
  getPriceChangeLog,
  getAuditLog,
  getPricingTransitions,
  executePricingTransition,
  uploadComponentImage,
  addComponentImage,
  deleteComponentImage,
  getAlternatives,
  createAlternative,
  updateAlternative,
  deleteAlternative,
  approveAlternative,
  rejectAlternative,
  uploadAlternativeImage,
  addAlternativeImage,
  deleteAlternativeImage,
  getSpecQuestions,
  getSpecAnswers,
  saveSpecAnswers,
  getSpecVariableImages,
  uploadSpecVariableImage,
  addSpecVariableImage,
  deleteSpecVariableImage,
  // دوال نقية تُصدَّر للاختبارات فقط
  _test: {
    scopeProductPricing,
    scopeAlternativeSale,
    scopePriceChangeLog,
    filterProductWriteByRole,
    canEditCostPrices,
    canEditSalePrices,
  },
};