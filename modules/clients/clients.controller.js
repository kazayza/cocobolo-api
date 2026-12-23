const clientsQueries = require('./clients.queries');
const {
  parseExportFilter, buildClientsCsvBuffer, exportFileName,
} = require('./clients-export');
const { successResponse, errorResponse, notFoundResponse } = require('../../shared/response.helper');
const { gates: materialsGates } = require('../materials/materials.logic');

// مورّدو الخامات المميّزون لا يظهرون إلا لمن يرى فواتير شراء
// الخامات (الأدمن ومدير الحسابات والمحاسب وصلاحية المصنع).
function hideMaterialsSuppliers(req) {
  return !materialsGates.canSeeMaterialsSuppliers(req.auth);
}

// جلب كل العملاء
async function getAll(req, res) {
  try {
    const clients = await clientsQueries.getAllClients(hideMaterialsSuppliers(req));
    return res.json(clients);
  } catch (err) {
    console.error('خطأ في جلب العملاء:', err);
    return errorResponse(res, 'فشل تحميل العملاء', 500, err.message);
  }
}

// جلب قائمة العملاء (مختصرة)
async function getList(req, res) {
  try {
    const clients = await clientsQueries.getClientsList(hideMaterialsSuppliers(req));
    return res.json(clients);
  } catch (err) {
    console.error('خطأ في جلب العملاء:', err);
    return errorResponse(res, 'فشل تحميل العملاء', 500, err.message);
  }
}

// البحث عن عميل — يدعم q و search و term (توافق مع كل نسخ الفلاتر والبلازور)
async function search(req, res) {
  try {
    const q = req.query.q || req.query.search || req.query.term || req.query.query || '';

    if (!q || String(q).trim() === '') {
      return res.json([]);
    }

    const clients = await clientsQueries.searchClients(String(q).trim(), hideMaterialsSuppliers(req));
    return res.json(clients);
  } catch (err) {
    console.error('خطأ في البحث عن العميل:', err);
    return errorResponse(res, 'فشل البحث', 500, err.message);
  }
}

// ملخص العملاء
async function getSummary(req, res) {
  try {
    const summary = await clientsQueries.getClientsSummary(hideMaterialsSuppliers(req));
    return res.json(summary);
  } catch (err) {
    console.error('خطأ في جلب ملخص العملاء:', err);
    return errorResponse(res, 'فشل تحميل الملخص', 500, err.message);
  }
}

// جلب عميل بالـ ID
// جلب عميل بالـ ID
async function getById(req, res) {
  try {
    const { id } = req.params;
    
    // ✅ التحقق من أن الـ id رقم صحيح
    const numericId = parseInt(id, 10);
    if (isNaN(numericId)) {
      return errorResponse(res, 'معرف العميل غير صالح', 400);
    }

    const client = await clientsQueries.getClientById(numericId, hideMaterialsSuppliers(req));

    if (!client) {
      return notFoundResponse(res, 'العميل غير موجود');
    }

    return res.json(client);
  } catch (err) {
    console.error('خطأ في جلب تفاصيل العميل:', err);
    return errorResponse(res, 'فشل تحميل بيانات العميل', 500, err.message);
  }
}

// إضافة عميل جديد
async function create(req, res) {
  try {
    const { partyName } = req.body;

    // التحقق من وجود الاسم
    if (!partyName) {
      return errorResponse(res, 'اسم العميل مطلوب', 400);
    }

    // تحققات بلازور (صيغة الهاتف + رفض التكرار المتقاطع + الاسم والهاتف)
    // تُفرض داخل طبقة الاستعلامات عند الحفظ نفسه (PartyService.SavePartyAsync)
    // فتصل رسائلها هنا وترجع برمزها — لا قاعدة «الاسم وحده» في بلازور.
    // إضافة العميل — المنشئ هو مستخدم التوكن (أي createdBy في الجسم يُتجاهل)
    const partyId = await clientsQueries.createClient({ ...req.body, createdBy: req.auth?.username || req.body.createdBy });

    return res.json({
      success: true,
      partyId: partyId,
      message: 'تم إضافة العميل بنجاح'
    });
  } catch (err) {
    console.error('خطأ في إضافة العميل:', err);
    if (err.statusCode) return errorResponse(res, err.message, err.statusCode);
    return errorResponse(res, 'فشل إضافة العميل', 500, err.message);
  }
}

// تعديل عميل
async function update(req, res) {
  try {
    const { id } = req.params;
    const { partyName } = req.body;

    // التحقق من وجود الاسم
    if (!partyName) {
      return errorResponse(res, 'اسم العميل مطلوب', 400);
    }

    // تحققات بلازور عند التعديل (صيغة الهاتف + رفض التكرار المتقاطع مع
    // استثناء العميل نفسه) تُفرض داخل طبقة الاستعلامات عند الحفظ.
    // تعديل العميل — آخر معدِّل هو مستخدم التوكن (LastUpdatedBy في بلازور)
    await clientsQueries.updateClient(id, { ...req.body, updatedBy: req.auth?.username || req.body.updatedBy });

    return res.json({
      success: true,
      message: 'تم تعديل العميل بنجاح'
    });
  } catch (err) {
    console.error('خطأ في تعديل العميل:', err);
    if (err.statusCode) return errorResponse(res, err.message, err.statusCode);
    return errorResponse(res, 'فشل تعديل العميل', 500, err.message);
  }
}

// حذف عميل
async function remove(req, res) {
  try {
    const { id } = req.params;

    // التحقق من وجود معاملات
    const hasTransactions = await clientsQueries.checkClientHasTransactions(id);
    if (hasTransactions) {
      return res.json({
        success: false,
        message: 'لا يمكن حذف العميل لوجود معاملات مرتبطة به'
      });
    }

    // حذف العميل
    await clientsQueries.deleteClient(id);

    return res.json({
      success: true,
      message: 'تم حذف العميل بنجاح'
    });
  } catch (err) {
    console.error('خطأ في حذف العميل:', err);
    return errorResponse(res, 'فشل حذف العميل', 500, err.message);
  }
}

// جلب مصادر الإحالة
async function getReferralSources(req, res) {
  try {
    const sources = await clientsQueries.getReferralSources();
    return res.json(sources);
  } catch (err) {
    console.error('خطأ في جلب مصادر الإحالة:', err);
    return errorResponse(res, 'فشل تحميل مصادر الإحالة', 500, err.message);
  }
}

// التحقق من تكرار رقم الهاتف
async function checkPhone(req, res) {
  try {
    const { phone, phone2, excludeId } = req.query;
    
    if (!phone && !phone2) {
      return res.json({ exists: false });
    }
    
    const existingClient = await clientsQueries.checkPhoneExists(
      phone || null,
      phone2 || null,
      excludeId || null
    );
    
    if (existingClient) {
      return res.json({
        exists: true,
        client: existingClient
      });
    }
    
    return res.json({ exists: false });
  } catch (err) {
    console.error('خطأ في التحقق من الهاتف:', err);
    return errorResponse(res, 'فشل التحقق من الهاتف', 500, err.message);
  }
}

// قوائم مرجعية لنموذج العميل (أنواع الطرف/مراحل المبيعات/مصادر التواصل)
async function getPartyTypes(req, res) {
  try {
    return res.json(await clientsQueries.getPartyTypes());
  } catch (err) {
    console.error('خطأ في جلب أنواع الطرف:', err);
    return errorResponse(res, 'فشل تحميل أنواع الطرف', 500, err.message);
  }
}

async function getSalesStages(req, res) {
  try {
    return res.json(await clientsQueries.getSalesStages());
  } catch (err) {
    console.error('خطأ في جلب مراحل المبيعات:', err);
    return errorResponse(res, 'فشل تحميل مراحل المبيعات', 500, err.message);
  }
}

async function getContactSources(req, res) {
  try {
    return res.json(await clientsQueries.getContactSources());
  } catch (err) {
    console.error('خطأ في جلب مصادر التواصل:', err);
    return errorResponse(res, 'فشل تحميل مصادر التواصل', 500, err.message);
  }
}

// دفعات العميل المقدمة — GET /api/clients/:id/advances?unappliedOnly=true
// الشكل: قائمة عارية في جذر الاستجابة كما يقرأها نموذج الفاتورة في
// التطبيق (decoded is List) بمفاتيح ChargeID/ChargeAmount/ChargeDescription.
async function getAdvances(req, res) {
  try {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) return errorResponse(res, 'معرف العميل غير صالح', 400);
    const unappliedOnly = req.query.unappliedOnly === 'true' || req.query.unappliedOnly === true;
    const advances = await clientsQueries.getClientAdvances(id, { unappliedOnly });
    return res.json(advances);
  } catch (err) {
    console.error('خطأ في جلب الدفعات المقدمة:', err);
    return errorResponse(res, 'فشل تحميل الدفعات المقدمة', 500, err.message);
  }
}

// تسجيل سلفة عميل — POST /api/clients/:id/advances
// البوابة في المسار: frmInvoices:Add أو Admin (CustomerAdvances).
async function addAdvance(req, res) {
  try {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) return errorResponse(res, 'معرف العميل غير صالح', 400);
    const result = await clientsQueries.addClientAdvance(
      id, req.body || {}, req.auth?.username,
    );
    return successResponse(res, result, result.message, 201);
  } catch (err) {
    console.error('خطأ في تسجيل الدفعة المقدمة:', err);
    return errorResponse(res, err.statusCode ? err.message : 'فشل تسجيل الدفعة المقدمة',
      err.statusCode || 500, err.message);
  }
}

// حذف سلفة عميل — DELETE /api/clients/:id/advances/:chargeId
async function deleteAdvance(req, res) {
  try {
    const id = parseInt(req.params.id, 10);
    const chargeId = parseInt(req.params.chargeId, 10);
    if (isNaN(id) || isNaN(chargeId)) {
      return errorResponse(res, 'معرف غير صالح', 400);
    }
    const result = await clientsQueries.deleteClientAdvance(
      id, chargeId, req.auth?.username,
    );
    return successResponse(res, result, result.message);
  } catch (err) {
    console.error('خطأ في حذف الدفعة المقدمة:', err);
    return errorResponse(res, err.statusCode ? err.message : 'فشل حذف الدفعة المقدمة',
      err.statusCode || 500, err.message);
  }
}

// تصدير العملاء CSV — مرآة ExportToExcel في بلازور (انظر
// clients-export.js). البوابة في المسار: parties.canView.
async function exportClients(req, res) {
  try {
    const filter = parseExportFilter(req.query);
    const rows = await clientsQueries.getClientsForExport(filter, hideMaterialsSuppliers(req));
    const buffer = buildClientsCsvBuffer(rows);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${exportFileName()}"`);
    res.setHeader('X-Export-Count', String(rows.length));
    return res.send(buffer);
  } catch (err) {
    console.error('خطأ في تصدير العملاء:', err);
    if (err.statusCode) return errorResponse(res, err.message, err.statusCode);
    return errorResponse(res, 'فشل تصدير العملاء', 500, err.message);
  }
}

// تصدير الدوال
module.exports = {
  exportClients,
  getAdvances,
  addAdvance,
  deleteAdvance,
  getAll,
  getList,
  search,
  getSummary,
  getById,
  create,
  update,
  remove,
  getReferralSources,
  getPartyTypes,
  getSalesStages,
  getContactSources,
  checkPhone
};