// Module H — متحكم أوامر الصيانة: بوابات دقيقة داخل الاستعلامات
// مرآةً لبلازور، والإشعارات بأدوارها في بلازور + HrOperation
// (متلقّي متابعة الصيانة: إنشاء/خطة/تعذّر/جزاء/تذكير/تصعيد).
const queries = require('./maintenance.queries');
const logic = require('./maintenance.logic');
const notifications = require('../notifications/notifications.queries');
const { errorResponse } = require('../../shared/response.helper');

const HR = logic.HR_OPERATION_ROLE;

async function notifyRoles(data, roles) {
  for (const role of [...new Set(roles)]) {
    try {
      await notifications.createNotificationSmart(data, role);
    } catch (error) {
      console.error(`maintenance notify ${role}:`, error.message);
    }
  }
}

function orderNotification(req, title, message, transactionId) {
  return {
    title,
    message,
    createdBy: req.auth.username,
    formName: logic.FORM,
    relatedTable: 'Transactions',
    relatedId: transactionId,
  };
}

function handle(res, error, fallback) {
  console.error('maintenance:', error);
  return errorResponse(res, error.message || fallback, error.statusCode || 500, error.code || error.message);
}

async function listOrders(req, res) {
  try {
    const data = await queries.listOrders({
      status: req.query.status,
      reasonClass: req.query.reasonClass,
      source: req.query.source,
      costBearer: req.query.costBearer,
      search: req.query.search,
      includeTerminal: req.query.includeTerminal === 'true' || req.query.includeTerminal === '1',
    }, req.auth);
    return res.json({
      success: true,
      data: { ...data, capabilities: logic.capabilities(req.auth) },
    });
  } catch (error) {
    return handle(res, error, 'فشل تحميل أوامر الصيانة');
  }
}

async function getOrder(req, res) {
  try {
    const order = await queries.getOrder(req.params.id, req.auth);
    if (!order) return errorResponse(res, 'أمر الصيانة غير موجود.', 404);
    return res.json({
      success: true,
      data: { order, capabilities: logic.capabilities(req.auth) },
    });
  } catch (error) {
    return handle(res, error, 'فشل تحميل أمر الصيانة');
  }
}

async function searchClients(req, res) {
  try {
    const rows = await queries.searchClients(req.query.q || req.query.search, req.auth);
    return res.json({ success: true, data: { rows } });
  } catch (error) {
    return handle(res, error, 'فشل بحث العملاء');
  }
}

async function clientInvoices(req, res) {
  try {
    const rows = await queries.clientInvoices(req.params.partyId, req.auth);
    return res.json({ success: true, data: { rows } });
  } catch (error) {
    return handle(res, error, 'فشل تحميل فواتير العميل');
  }
}

async function employeeOptions(req, res) {
  try {
    const rows = await queries.employeeOptions(req.auth);
    return res.json({ success: true, data: { rows } });
  } catch (error) {
    return handle(res, error, 'فشل تحميل الموظفين');
  }
}

async function createFromComplaint(req, res) {
  try {
    const row = await queries.createFromComplaint(req.body || {}, req.auth);
    await notifyRoles(
      orderNotification(
        req,
        'أمر صيانة جديد من شكوى',
        `أُنشئ أمر صيانة #${row.maintenanceId} من الشكوى #${row.complaintId} على الفاتورة ${row.transactionRef || `#${row.transactionId}`}.`,
        row.transactionId,
      ),
      ['ProductionManager', 'FactoryManager', 'DeliveryOfficer', HR],
    );
    return res.status(201).json({ success: true, message: row.message, data: row });
  } catch (error) {
    return handle(res, error, 'فشل إنشاء أمر الصيانة');
  }
}

async function createOrder(req, res) {
  try {
    const row = await queries.createBySelection(req.body || {}, req.auth);
    await notifyRoles(
      orderNotification(
        req,
        'أمر صيانة جديد',
        `أُنشئ أمر صيانة #${row.maintenanceId} على الفاتورة ${row.transactionRef || `#${row.transactionId}`} — موعد الحل ${logic.slashDate(row.dueDate)}.`,
        row.transactionId,
      ),
      ['ProductionManager', 'FactoryManager', 'DeliveryOfficer', HR],
    );
    return res.status(201).json({ success: true, message: row.message, data: row });
  } catch (error) {
    return handle(res, error, 'فشل إنشاء أمر الصيانة');
  }
}

function transition(action) {
  return async (req, res) => {
    try {
      const row = await queries.transitionOrder(
        req.params.id, action, req.body || {}, req.auth,
      );
      if (action === 'ready') {
        await notifyRoles(
          orderNotification(
            req,
            'بند جاهز لإعادة التسليم',
            `أمر الصيانة #${row.maintenanceId} أصبح جاهزًا لإعادة التسليم.`,
            row.transactionId,
          ),
          ['DeliveryOfficer', HR],
        );
      }
      if (action === 'unrepairable') {
        await notifyRoles(
          orderNotification(
            req,
            'تعذّر إصلاح بند صيانة',
            `أمر الصيانة #${row.maintenanceId}: تعذّر الإصلاح وبانتظار قرار استبدال أو ردّ نهائي.`,
            row.transactionId,
          ),
          ['ProductionManager', 'FactoryManager', HR],
        );
      }
      return res.json({ success: true, message: row.message, data: row });
    } catch (error) {
      return handle(res, error, 'فشل تحديث أمر الصيانة');
    }
  };
}

async function setBearer(req, res) {
  try {
    const row = await queries.setBearer(req.params.id, req.body || {}, req.auth);
    return res.json({ success: true, message: row.message, data: row });
  } catch (error) {
    return handle(res, error, 'فشل تحديد متحمّل التكلفة');
  }
}

async function addCostLine(req, res) {
  try {
    const row = await queries.addCostLine(req.params.id, req.body || {}, req.auth);
    return res.status(201).json({ success: true, message: row.message, data: row });
  } catch (error) {
    return handle(res, error, 'فشل إضافة بند التكلفة');
  }
}

async function deleteCostLine(req, res) {
  try {
    const row = await queries.deleteCostLine(req.params.costLineId, req.auth);
    return res.json({ success: true, message: row.message, data: row });
  } catch (error) {
    return handle(res, error, 'فشل حذف بند التكلفة');
  }
}

async function setQuote(req, res) {
  try {
    const row = await queries.setQuote(req.params.id, req.body || {}, req.auth);
    await notifyRoles(
      orderNotification(
        req,
        'عرض سعر صيانة بانتظار موافقة العميل',
        `أمر الصيانة #${row.maintenanceId}: عرض السعر ${row.quoteAmount.toLocaleString('en-US', { minimumFractionDigits: 2 })} ج.م بانتظار موافقة العميل.`,
        row.transactionId,
      ),
      ['SalesManager', 'Sales'],
    );
    return res.json({ success: true, message: row.message, data: row });
  } catch (error) {
    return handle(res, error, 'فشل تسجيل عرض السعر');
  }
}

async function decideQuote(req, res) {
  try {
    const row = await queries.decideQuote(req.params.id, req.body || {}, req.auth);
    if (row.approved) {
      await notifyRoles(
        orderNotification(
          req,
          'وافق العميل على عرض سعر الصيانة',
          `أمر الصيانة #${row.maintenanceId}: وافق العميل، وصدرت فاتورة الصيانة. يمكن بدء الإصلاح.`,
          row.transactionId,
        ),
        ['ProductionManager', 'FactoryManager', 'AccountManager'],
      );
    }
    return res.json({ success: true, message: row.message, data: row });
  } catch (error) {
    return handle(res, error, 'فشل تسجيل قرار العميل');
  }
}

async function linkPaidInvoice(req, res) {
  try {
    const row = await queries.linkPaidInvoice(req.params.id, req.auth);
    return res.json({ success: true, message: row.message, data: row });
  } catch (error) {
    return handle(res, error, 'فشل ربط الفاتورة المدفوعة');
  }
}

async function decidePenalty(req, res) {
  try {
    const row = await queries.decidePenalty(req.params.id, req.body || {}, req.auth);
    if (!row.waived) {
      await notifyRoles(
        orderNotification(
          req,
          'جزاء صيانة بانتظار الاعتماد',
          `أمر الصيانة #${row.maintenanceId}: سُجّل جزاء ${row.amount.toLocaleString('en-US', { minimumFractionDigits: 2 })} ج.م على المتسبب وبانتظار اعتماد صاحب التوقيع.`,
          row.transactionId,
        ),
        ['HrManager', 'ProductionManager', HR],
      );
    }
    return res.json({ success: true, message: row.message, data: row });
  } catch (error) {
    return handle(res, error, 'فشل حسم الجزاء');
  }
}

async function closeOrder(req, res) {
  try {
    const row = await queries.closeOrder(req.params.id, req.body || {}, req.auth);
    await notifyRoles(
      orderNotification(
        req,
        'سُلّمت الصيانة للعميل وأُغلق الأمر',
        `أمر الصيانة #${row.maintenanceId} سُلّم للعميل وأُغلق.`,
        row.transactionId,
      ),
      ['AccountManager', 'Sales', 'DeliveryOfficer'],
    );
    return res.json({ success: true, message: row.message, data: row });
  } catch (error) {
    return handle(res, error, 'فشل إغلاق أمر الصيانة');
  }
}

async function planOptions(req, res) {
  try {
    const data = await queries.planOptions(req.auth);
    return res.json({ success: true, data });
  } catch (error) {
    return handle(res, error, 'فشل تحميل اختيارات خطة المراحل');
  }
}

async function getOrderPlan(req, res) {
  try {
    const plan = await queries.getPlanForOrder(req.params.id, req.auth);
    return res.json({
      success: true,
      data: { plan, capabilities: logic.capabilities(req.auth) },
    });
  } catch (error) {
    return handle(res, error, 'فشل تحميل خطة مراحل الصيانة');
  }
}

async function createPlan(req, res) {
  try {
    const row = await queries.createPlan(req.params.id, req.body || {}, req.auth);
    for (const worker of row.workers) {
      try {
        await notifications.createNotification({
          title: 'خطة مراحل صيانة',
          message: `أُنشئت خطة صيانة للعميل ${row.clientName}، ومرحلة «${worker.stageName}» مسندة إليك.`,
          recipientUser: worker.username,
          createdBy: req.auth.username,
          formName: logic.FORM_PLAN,
          relatedTable: 'ProductionPlans',
          relatedId: row.planId,
        });
      } catch (error) {
        console.error('maintenance plan notify worker:', error.message);
      }
    }
    await notifyRoles(
      {
        title: 'خطة مراحل صيانة',
        message: `أُنشئت خطة مراحل صيانة للعميل ${row.clientName} (أمر #${row.maintenanceId}).`,
        createdBy: req.auth.username,
        formName: logic.FORM_PLAN,
        relatedTable: 'ProductionPlans',
        relatedId: row.planId,
      },
      [HR],
    );
    const { workers, ...data } = row;
    return res.status(201).json({ success: true, message: row.message, data });
  } catch (error) {
    if (error.planId) {
      return res.status(409).json({
        success: false, message: error.message, data: { planId: error.planId },
      });
    }
    return handle(res, error, 'فشل إنشاء خطة مراحل الصيانة');
  }
}

async function getPlan(req, res) {
  try {
    const plan = await queries.getPlanById(req.params.planId, req.auth);
    if (!plan) return errorResponse(res, 'خطة مراحل الصيانة غير موجودة.', 404);
    return res.json({
      success: true,
      data: { plan, capabilities: logic.capabilities(req.auth) },
    });
  } catch (error) {
    return handle(res, error, 'فشل تحميل خطة مراحل الصيانة');
  }
}

async function startStage(req, res) {
  try {
    const row = await queries.startStage(req.params.stageId, req.auth);
    return res.json({ success: true, message: row.message, data: row });
  } catch (error) {
    return handle(res, error, 'فشل بدء المرحلة');
  }
}

async function finishStage(req, res) {
  try {
    const row = await queries.finishStage(req.params.stageId, req.auth);
    await notifyRoles(
      {
        title: 'بانتظار الاعتماد',
        message: `مرحلة صيانة «${row.stageName}» انتهت وبانتظار اعتماد الجودة والمديرين.`,
        createdBy: req.auth.username,
        formName: logic.FORM_PLAN,
        relatedTable: 'ProductionStages',
        relatedId: row.stageId,
      },
      ['ProductionManager', 'FactoryManager'],
    );
    return res.json({ success: true, message: row.message, data: row });
  } catch (error) {
    return handle(res, error, 'فشل إنهاء المرحلة');
  }
}

async function approveStage(req, res) {
  try {
    const row = await queries.approveStage(req.params.stageId, req.body || {}, req.auth);
    return res.json({ success: true, message: row.message, data: row });
  } catch (error) {
    return handle(res, error, 'فشل اعتماد المرحلة');
  }
}

module.exports = {
  listOrders,
  getOrder,
  searchClients,
  clientInvoices,
  employeeOptions,
  createFromComplaint,
  createOrder,
  transition,
  setBearer,
  addCostLine,
  deleteCostLine,
  setQuote,
  decideQuote,
  linkPaidInvoice,
  decidePenalty,
  closeOrder,
  planOptions,
  getOrderPlan,
  createPlan,
  getPlan,
  startStage,
  finishStage,
  approveStage,
};
