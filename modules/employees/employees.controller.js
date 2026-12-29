const employeesQueries = require('./employees.queries');
const { employees: employeesPolicy } = require('../../shared/authorization.policy');
const { successResponse, errorResponse, notFoundResponse } = require('../../shared/response.helper');

// ═══ بوابة الراتب الأساسي (قرار المالك 2026-12-20) ═══
// Admin أو frm_EmployeeBasicSalary:View فقط. غيرهم: الراتب يُفرَّغ
// خادميًا في كل استجابة (قائمة/تفاصيل) وسجلّ التغييرات يرجع فارغًا،
// والحفظ لا يمسّ القيمة القائمة مهما أرسل الجسم (مرآة بلازور
// EmployeeService: تفريغ عند القراءة وحفظ بلا صلاحية يُبقي القديم).
function scopeEmployee(employee, auth) {
  if (!employee || employeesPolicy.canViewBasicSalary(auth)) return employee;
  return { ...employee, CurrentSalaryBase: null };
}

// تجهيز كتابة موظف: بلا صلاحية الراتب يُستبدل المرسل بالقائم
// (تعديل) أو يُحذف (إنشاء فيُكتب صفرًا كما في بلازور)، ولا يُولَّد
// سجل تغيير ولا يُطلب سبب. وغياب الحقل أصلًا يعني «اترك القائم»
// لا «صفّره» — صريح الصفر وحده تغيير.
function prepareSalaryWrite(body, existing, auth) {
  const prepared = { ...(body || {}) };
  if (!employeesPolicy.canViewBasicSalary(auth)) {
    if (existing) prepared.currentSalaryBase = existing.CurrentSalaryBase ?? null;
    else delete prepared.currentSalaryBase;
    delete prepared.salaryChangeReason;
    return { body: prepared, salaryChange: null };
  }
  if (!existing) return { body: prepared, salaryChange: null };
  const hasSalary = 'currentSalaryBase' in prepared
    && prepared.currentSalaryBase != null
    && prepared.currentSalaryBase !== '';
  if (!hasSalary) {
    prepared.currentSalaryBase = existing.CurrentSalaryBase ?? null;
    return { body: prepared, salaryChange: null };
  }
  const oldSalary = Number(existing.CurrentSalaryBase ?? 0);
  const newSalary = Number(prepared.currentSalaryBase ?? 0);
  if (newSalary === oldSalary) return { body: prepared, salaryChange: null };
  const reason = String(prepared.salaryChangeReason || '').trim();
  if (!reason) {
    return { error: 'سبب تغيير المرتب مطلوب عند تعديل المرتب الأساسي.' };
  }
  return {
    body: prepared,
    salaryChange: { oldSalary, newSalary, reason, changedBy: auth.username },
  };
}

// جلب كل الموظفين (مع فلترة)
async function getAll(req, res) {
  try {
    const filters = {
      search: req.query.search,
      status: req.query.status,
      department: req.query.department
    };
    
    const employees = await employeesQueries.getAllEmployees(filters);
    return res.json(employees.map((e) => scopeEmployee(e, req.auth)));
  } catch (err) {
    console.error('خطأ في جلب الموظفين:', err);
    return errorResponse(res, 'فشل تحميل الموظفين', 500, err.message);
  }
}

// جلب الموظفين النشطين
async function getActive(req, res) {
  try {
    const employees = await employeesQueries.getActiveEmployees();
    return res.json(employees);
  } catch (err) {
    console.error('خطأ في جلب الموظفين:', err);
    return errorResponse(res, 'فشل تحميل الموظفين', 500, err.message);
  }
}

// جلب القوائم (الأقسام والوظائف)
async function getLookups(req, res) {
  try {
    const lookups = await employeesQueries.getEmployeeLookups();
    return res.json(lookups);
  } catch (err) {
    console.error('خطأ في جلب القوائم:', err);
    return errorResponse(res, 'فشل تحميل القوائم', 500, err.message);
  }
}

// جلب موظف بالـ ID
async function getById(req, res) {
  try {
    const { id } = req.params;
    const employee = await employeesQueries.getEmployeeById(id);

    if (!employee) {
      return notFoundResponse(res, 'الموظف غير موجود');
    }

    return res.json(scopeEmployee(employee, req.auth));
  } catch (err) {
    console.error('خطأ في جلب الموظف:', err);
    return errorResponse(res, 'فشل تحميل الموظف', 500, err.message);
  }
}

// إضافة موظف جديد
async function create(req, res) {
  try {
    const { fullName, nationalId } = req.body;

    if (!fullName) {
      return errorResponse(res, 'اسم الموظف مطلوب', 400);
    }

    if (!nationalId) {
      return errorResponse(res, 'الرقم القومي مطلوب', 400);
    }

    // المدير المباشر (اختياري): عند حضوره يجب أن يكون موظفًا قائمًا
    let directManagerId = null;
    if (req.body.directManagerId != null) {
      directManagerId = Number(req.body.directManagerId);
      if (!Number.isInteger(directManagerId) || directManagerId <= 0) {
        return errorResponse(res, 'معرف المدير المباشر غير صالح.', 400);
      }
      const manager = await employeesQueries.getEmployeeById(directManagerId);
      if (!manager) {
        return errorResponse(res, 'المدير المباشر المحدد غير موجود.', 400);
      }
    }

    // المنشئ من التوكن فقط؛ createdBy الجسم يُتجاهل (كان قابلًا للانتحال)
    const { body: writeBody } = prepareSalaryWrite(req.body, null, req.auth);
    const employeeId = await employeesQueries.createEmployee({ ...writeBody, directManagerId, createdBy: req.auth.username });

    return res.json({
      success: true,
      employeeId: employeeId,
      message: 'تم إضافة الموظف بنجاح'
    });
  } catch (err) {
    console.error('خطأ في إضافة الموظف:', err);
    if (err.statusCode) return errorResponse(res, err.message, err.statusCode);
    console.error('employees.create:', err);
    return errorResponse(res, 'فشل إضافة الموظف', 500);
  }
}

// تعديل موظف — تغيير المرتب الأساسي يتطلب سببًا ويُسجَّل في
// SalaryHistory داخل نفس المعاملة (مرآة قاعدة بلازور)
async function update(req, res) {
  try {
    const { id } = req.params;
    const { fullName } = req.body;

    if (!fullName) {
      return errorResponse(res, 'اسم الموظف مطلوب', 400);
    }

    const existing = await employeesQueries.getEmployeeById(id);
    if (!existing) {
      return notFoundResponse(res, 'الموظف غير موجود');
    }

    // المدير المباشر يُكتب فقط عند حضور مفتاحه في الجسم (حضوره فارغًا
    // يمسحه)؛ وعند حضوره بقيمة يجب أن يكون موظفًا قائمًا غير الموظف نفسه
    if ('directManagerId' in req.body && req.body.directManagerId != null) {
      const managerId = Number(req.body.directManagerId);
      if (!Number.isInteger(managerId) || managerId <= 0) {
        return errorResponse(res, 'معرف المدير المباشر غير صالح.', 400);
      }
      if (managerId === Number(id)) {
        return errorResponse(res, 'لا يجوز أن يكون الموظف مديرًا مباشرًا لنفسه.', 400);
      }
      const manager = await employeesQueries.getEmployeeById(managerId);
      if (!manager) {
        return errorResponse(res, 'المدير المباشر المحدد غير موجود.', 400);
      }
    }

    const prepared = prepareSalaryWrite(req.body, existing, req.auth);
    if (prepared.error) {
      return errorResponse(res, prepared.error, 400);
    }

    await employeesQueries.updateEmployee(id, prepared.body, prepared.salaryChange);

    return res.json({
      success: true,
      message: 'تم تعديل الموظف بنجاح'
    });
  } catch (err) {
    console.error('خطأ في تعديل الموظف:', err);
    if (err.statusCode) return errorResponse(res, err.message, err.statusCode);
    console.error('employees.update:', err);
    return errorResponse(res, 'فشل تعديل الموظف', 500);
  }
}

// تغيير حالة الموظف
async function updateStatus(req, res) {
  try {
    const { id } = req.params;
    const { status } = req.body;

    if (!status) {
      return errorResponse(res, 'الحالة مطلوبة', 400);
    }

    await employeesQueries.updateEmployeeStatus(id, status);

    return res.json({
      success: true,
      message: 'تم تغيير حالة الموظف بنجاح'
    });
  } catch (err) {
    console.error('خطأ في تغيير الحالة:', err);
    return errorResponse(res, 'فشل تغيير الحالة', 500, err.message);
  }
}

// جلب سجل الرواتب
async function getSalaryHistory(req, res) {
  try {
    const { id } = req.params;
    // بلا صلاحية الراتب الأساسي: سجل فارغ (مرآة تفاصيل بلازور) —
    // لا قيم قديمة/جديدة ولا أسباب تصل أصلًا.
    if (!employeesPolicy.canViewBasicSalary(req.auth)) {
      return res.json([]);
    }
    const history = await employeesQueries.getSalaryHistory(id);
    return res.json(history);
  } catch (err) {
    console.error('خطأ في جلب سجل الرواتب:', err);
    return errorResponse(res, 'فشل تحميل السجل', 500, err.message);
  }
}

// تصدير الدوال
module.exports = {
  getAll,
  getActive,
  getLookups,
  getById,
  create,
  update,
  updateStatus,
  getSalaryHistory,
  // دوال نقية تُصدَّر للاختبارات فقط
  _test: { scopeEmployee, prepareSalaryWrite }
};