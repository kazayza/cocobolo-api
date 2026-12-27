// ===================================
// الجوب أوردر (JobSpec) + تسعير المصنع ثلاثي الباقات — متحكم
// مرآة بلازور JobSpec.razor (301b3e9). الإشعارات عبر
// createNotificationSmart بنصوص بلازور حرفيًا، ومسارها
// customers/{partyId}/job-spec?product={id} كما في بلازور.
// بطاقات المنتجات بلا أسعار لأي دور، وشاشة التسعير بلا سعر بيع.
// ===================================

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const logic = require('./job-spec.logic');
const queries = require('./job-spec.queries');
const notifications = require('../notifications/notifications.queries');
const productsQueries = require('../products/products.queries');
const specVars = require('../products/spec-variables');
const { errorResponse, notFoundResponse } = require('../../shared/response.helper');

function positiveInt(value) {
  const parsed = parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function usernameOf(req) {
  return req.auth?.username || 'System';
}

function formName(customerId, productId) {
  return customerId
    ? `customers/${customerId}/job-spec?product=${productId}`
    : `products/${productId}/job-spec`;
}

// إشعارات بلازور: أهداف (أدوار أو مستخدمون) عبر
// createNotificationSmart، وفشل إشعار لا يُسقط الإجراء.
async function notify(req, { title, message, customerId, productId, targets }) {
  const seen = new Set();
  for (const target of targets || []) {
    if (!target || seen.has(String(target).toLowerCase())) continue;
    seen.add(String(target).toLowerCase());
    try {
      await notifications.createNotificationSmart(
        {
          title,
          message,
          createdBy: usernameOf(req),
          formName: formName(customerId, productId),
          relatedTable: 'Parties',
          relatedId: customerId ?? null,
        },
        target
      );
    } catch (err) {
      console.error('job-spec notification:', err.message);
    }
  }
}

async function factoryReplyGate(res, productId) {
  const state = await queries.factoryReplyState(productId);
  if (!state) {
    notFoundResponse(res, 'المنتج غير موجود.');
    return false;
  }
  const error = logic.factoryReplyError(state);
  if (error) {
    errorResponse(res, error, 409);
    return false;
  }
  return true;
}

async function searchCustomers(req, res) {
  try {
    const data = await queries.searchCustomers(req.query?.search);
    return res.json({ success: true, ...data });
  } catch (err) {
    console.error('خطأ في بحث عملاء الجوب أوردر:', err);
    return errorResponse(res, 'فشل تحميل العملاء', 500, err.message);
  }
}

async function getPartyFile(req, res) {
  try {
    const partyId = positiveInt(req.params.partyId);
    if (!partyId) return errorResponse(res, 'رقم العميل غير صالح', 400);
    const file = await queries.getPartyFile(partyId, req.auth);
    if (!file) return notFoundResponse(res, 'العميل غير موجود.');
    return res.json({ success: true, ...file });
  } catch (err) {
    console.error('خطأ في تحميل ملف الجوب أوردر:', err);
    return errorResponse(res, 'تعذر تحميل ملف العميل. حدّث الصفحة وحاول مرة أخرى.', 500, err.message);
  }
}

async function getProductFile(req, res) {
  try {
    const productId = positiveInt(req.params.productId);
    if (!productId) return errorResponse(res, 'رقم المنتج غير صالح', 400);
    const file = await queries.getProductFile(productId, req.auth);
    if (!file) return notFoundResponse(res, 'المنتج غير موجود.');
    return res.json({ success: true, ...file });
  } catch (err) {
    console.error('خطأ في تحميل منتج الجوب أوردر:', err);
    return errorResponse(res, 'تعذر تحميل ملف العميل. حدّث الصفحة وحاول مرة أخرى.', 500, err.message);
  }
}

// شاشة التسعير — رؤية التكلفة فقط (Admin|AccountManager|Account|
// factory)؛ الحفظ لأدوار التسعير الثلاثة وحدها.
async function getPricing(req, res) {
  try {
    const productId = positiveInt(req.params.productId);
    if (!productId) return errorResponse(res, 'رقم المنتج غير صالح', 400);
    const pricing = await queries.getPricing(productId);
    if (!pricing) return notFoundResponse(res, 'المنتج غير موجود.');
    const perms = logic.permissionsFor(req.auth);
    return res.json({
      success: true,
      ...pricing,
      canPrice: perms.canPrice,
      canSeeCost: perms.canSeeCost,
    });
  } catch (err) {
    console.error('خطأ في تحميل تسعير الجوب أوردر:', err);
    return errorResponse(res, 'تعذر تحميل تفصيل التكلفة.', 500, err.message);
  }
}

async function savePricing(req, res) {
  try {
    const productId = positiveInt(req.params.productId);
    if (!productId) return errorResponse(res, 'رقم المنتج غير صالح', 400);
    if (!(await factoryReplyGate(res, productId))) return undefined;
    const result = await queries.savePricing(productId, req.body, usernameOf(req));
    if (!result) return notFoundResponse(res, 'المنتج غير موجود.');
    if (result.error) return errorResponse(res, result.error, 400);
    await queries.closeChangeRequest(productId, usernameOf(req), result.product.Customer ?? null);
    await notify(req, {
      title: 'تم تسعير منتج',
      message: `سعّر ${usernameOf(req)} المنتج ${result.product.ProductName}، وتحدّث سعر البيع.`,
      customerId: result.product.Customer ?? null,
      productId,
      targets: ['Sales', 'SalesManager', 'Admin', 'AccountManager'],
    });
    const skipped = result.skippedTiers || [];
    const warning = skipped.length
      ? `تنبيه: ${skipped.length === 1 ? 'باقة' : 'باقات'} ${skipped.join('، ')} بلا بيانات تكلفة — بقيت تكلفتها كما هي دون تغيير.`
      : null;
    return res.json({
      success: true,
      message: 'تم حفظ التسعير وتحديث سعر البيع.',
      ...(warning ? { warning } : {}),
    });
  } catch (err) {
    console.error('خطأ في حفظ تسعير الجوب أوردر:', err);
    return errorResponse(res, err.message || 'فشل حفظ التسعير', 500, err.message);
  }
}

async function confirmCostUnchanged(req, res) {
  try {
    const productId = positiveInt(req.params.productId);
    if (!productId) return errorResponse(res, 'رقم المنتج غير صالح', 400);
    const product = await queries.productContext(productId);
    if (!product) return notFoundResponse(res, 'المنتج غير موجود.');
    const requester = await queries.findChangeRequester(productId, product.CreatedBy);
    const result = await queries.confirmCostUnchanged(productId, usernameOf(req));
    if (!result) return notFoundResponse(res, 'المنتج غير موجود.');
    if (result.error) return errorResponse(res, result.error, 400);
    await notify(req, {
      title: 'تم اعتماد التكلفة كما هي',
      message: `${result.productName}: ${result.note}`,
      customerId: result.customerId,
      productId,
      targets: [requester, 'Sales', 'SalesManager', 'Admin', 'AccountManager'],
    });
    return res.json({
      success: true,
      message: 'تم اعتماد التكلفة كما هي، والحالة تم التسعير.',
    });
  } catch (err) {
    console.error('خطأ في اعتماد التكلفة كما هي:', err);
    return errorResponse(res, err.message || 'فشل اعتماد التكلفة', 500, err.message);
  }
}

async function saveNoPrice(req, res) {
  try {
    const productId = positiveInt(req.params.productId);
    if (!productId) return errorResponse(res, 'رقم المنتج غير صالح', 400);
    if (!(await factoryReplyGate(res, productId))) return undefined;
    const result = await queries.saveNoPrice(productId, req.body?.reason, usernameOf(req));
    if (!result) return notFoundResponse(res, 'المنتج غير موجود.');
    if (result.error) return errorResponse(res, result.error, 400);
    const { connectDB } = require('../../core/database');
    const pool = await connectDB();
    const owner = await queries.resolveOwnerUsername(pool, result.product.CreatedBy);
    const targets = [owner, 'SalesManager', 'GeneralManager', 'Admin'];
    if (!owner) targets.push('Sales');
    await notify(req, {
      title: 'لا يمكن التسعير',
      message: `${result.product.ProductName}: لا يمكن التسعير. السبب: ${result.reason}. السعر السابق لا يسري.`,
      customerId: result.product.Customer ?? null,
      productId,
      targets,
    });
    return res.json({ success: true, message: 'تم تسجيل الامتناع عن التسعير.' });
  } catch (err) {
    console.error('خطأ في تسجيل الامتناع عن التسعير:', err);
    return errorResponse(res, err.message || 'فشل تسجيل الامتناع', 500, err.message);
  }
}

// استفسار: جهة المصنع (_canAsk) أو المبيعات (_canAnswer)؛
// الأدمن في الجهتين فيُحسم بآخر ملحوظة كما في بلازور.
async function addInquiry(req, res) {
  try {
    const productId = positiveInt(req.params.productId);
    if (!productId) return errorResponse(res, 'رقم المنتج غير صالح', 400);
    const text = String(req.body?.text ?? '').trim();
    if (!text) return errorResponse(res, 'اكتب الاستفسار أولاً.', 400);
    const target = String(req.body?.target ?? '').trim() || 'المنتج كله';
    const product = await queries.productContext(productId);
    if (!product) return notFoundResponse(res, 'المنتج غير موجود.');
    const perms = logic.permissionsFor(req.auth);
    let fromFactory;
    if (perms.canAsk && !perms.canAnswer) fromFactory = true;
    else if (perms.canAnswer && !perms.canAsk) fromFactory = false;
    else fromFactory = req.body?.fromFactory !== false;
    if (fromFactory && !perms.canAsk) {
      return errorResponse(res, 'ليس لديك صلاحية إرسال الاستفسار.', 403);
    }
    if (!fromFactory && !perms.canAnswer) {
      return errorResponse(res, 'ليس لديك صلاحية إرسال الاستفسار.', 403);
    }
    const side = fromFactory ? 'المصنع' : 'المبيعات';
    await queries.addInquiry(
      productId,
      { target, side, text },
      usernameOf(req),
      product.Customer ?? null
    );
    const preview = text.length > 160 ? `${text.slice(0, 160)}…` : text;
    const message = `${product.ProductName} — ${target}: ${preview}`;
    if (fromFactory) {
      const { connectDB } = require('../../core/database');
      const pool = await connectDB();
      const owner = await queries.resolveOwnerUsername(pool, product.CreatedBy);
      const targets = [owner, 'SalesManager', 'GeneralManager'];
      if (!owner) targets.push('Sales');
      if (!product.Customer) targets.push('DesignEngineer');
      await notify(req, {
        title: 'استفسار من المصنع',
        message,
        customerId: product.Customer ?? null,
        productId,
        targets,
      });
    } else {
      await notify(req, {
        title: 'استفسار من المبيعات',
        message,
        customerId: product.Customer ?? null,
        productId,
        targets: ['factory', 'ProductionManager'],
      });
    }
    return res.json({ success: true, message: 'تم إرسال الاستفسار.' });
  } catch (err) {
    console.error('خطأ في إرسال الاستفسار:', err);
    return errorResponse(res, err.message || 'فشل إرسال الاستفسار', 500, err.message);
  }
}

// طلب تعديل من المبيعات — يصل للمصنع ومدير الإنتاج، بلا أسعار.
async function requestChange(req, res) {
  req.body = { ...(req.body || {}), target: 'طلب تعديل', fromFactory: false };
  return addInquiry(req, res);
}

const ALT_IMG_FOLDER = 'uploads/product-alternative-images';
const uploadAlternativeImages = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 6 },
  fileFilter: (req, file, cb) => {
    const allowed = ['.jpg', '.jpeg', '.png', '.gif', '.webp'];
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!allowed.includes(ext)) return cb(new Error('صيغة الصورة غير مدعومة'));
    return cb(null, true);
  },
}).array('images', 6);

function parseJsonField(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(String(value));
  } catch (_) {
    return null;
  }
}

async function proposeAlternative(req, res) {
  try {
    const productId = positiveInt(req.params.productId);
    if (!productId) return errorResponse(res, 'رقم المنتج غير صالح', 400);
    // اقتراح البديل متاح دائمًا لأدواره حتى بعد التسعير — لا بوابة
    // حالة تسعير هنا (قاعدة بيومى)؛ الفرض بالأدوار في المسار.
    const body = {
      alternativeName: req.body?.alternativeName,
      specificationSummary: req.body?.specificationSummary,
      manufacturingDescription: req.body?.manufacturingDescription,
      period: req.body?.period,
      sheets: parseJsonField(req.body?.sheets) || req.body?.sheets,
    };
    const answers = (parseJsonField(req.body?.specAnswers) || [])
      .map(specVars.normalizeAnswer)
      .filter(Boolean);
    const questions = await productsQueries.getStandardSpecQuestions();
    const completeness = specVars.completenessError(questions, answers, 'متغيرات البديل');
    if (completeness) return errorResponse(res, completeness, 400);

    const result = await queries.proposeAlternative(productId, body, usernameOf(req));
    if (!result) return notFoundResponse(res, 'المنتج غير موجود.');
    if (result.error) return errorResponse(res, result.error, 400);

    if (answers.length) {
      await productsQueries.saveSpecAnswers('Alternative', result.alternativeId, answers);
    }
    const files = (req.files || []).slice(0, 6);
    let primary = true;
    for (const file of files) {
      if (!file.buffer || file.buffer.length === 0) continue;
      const ext = path.extname(file.originalname || '').toLowerCase() || '.jpg';
      const folder = path.join(ALT_IMG_FOLDER, String(productId), String(result.alternativeId));
      fs.mkdirSync(folder, { recursive: true });
      const storedName = `${crypto.randomBytes(16).toString('hex')}${ext}`;
      fs.writeFileSync(path.join(folder, storedName), file.buffer);
      const imagePath = `/${folder.replace(/\\/g, '/')}/${storedName}`;
      await queries.addAlternativeImage(result.alternativeId, imagePath, primary);
      primary = false;
    }
    await queries.closeChangeRequest(productId, usernameOf(req), result.customerId);
    await notify(req, {
      title: 'بديل من المصنع',
      message: `اقترح ${usernameOf(req)} بديلًا للمنتج ${result.productName}، وتحدّث سعر بيعه.`,
      customerId: result.customerId,
      productId,
      targets: ['Sales', 'SalesManager', 'Admin', 'AccountManager'],
    });
    return res.json({
      success: true,
      message: 'تم حفظ البديل وتحديث سعر بيعه.',
      alternativeId: result.alternativeId,
    });
  } catch (err) {
    console.error('خطأ في اقتراح البديل:', err);
    return errorResponse(res, err.message || 'فشل حفظ البديل', 500, err.message);
  }
}

async function approveAlternative(req, res) {
  try {
    const productId = positiveInt(req.params.productId);
    const alternativeId = positiveInt(req.params.alternativeId);
    if (!productId || !alternativeId) {
      return errorResponse(res, 'معرّفات غير صالحة', 400);
    }
    const result = await queries.approveAlternative(productId, alternativeId, usernameOf(req));
    if (!result) return notFoundResponse(res, 'البديل غير موجود.');
    if (result.error) return errorResponse(res, result.error, 400);
    await notify(req, {
      title: 'تم اعتماد البديل',
      message: `${result.productName}: تم اعتماد البديل ${result.alternativeName}.`,
      customerId: result.customerId,
      productId,
      targets: ['factory', 'ProductionManager'],
    });
    return res.json({ success: true, message: 'تم اعتماد البديل.' });
  } catch (err) {
    console.error('خطأ في اعتماد البديل:', err);
    return errorResponse(res, err.message || 'فشل اعتماد البديل', 500, err.message);
  }
}

module.exports = {
  searchCustomers,
  getPartyFile,
  getProductFile,
  getPricing,
  savePricing,
  confirmCostUnchanged,
  saveNoPrice,
  addInquiry,
  requestChange,
  uploadAlternativeImages,
  proposeAlternative,
  approveAlternative,
  _test: { formName },
};
