const notificationsQueries = require('../notifications/notifications.queries');
const attendanceQueries = require('./attendance.queries');
const biometricQueries = require('./biometric.queries');
const { buildXlsx } = require('../../shared/hr-excel');
const { attendance: attendancePolicy } = require('../../shared/authorization.policy');
const { successResponse, errorResponse } = require('../../shared/response.helper');
const geolib = require('geolib');

// ✅ دالة التحقق من الموقع (متعدد الفروع)
async function isLocationValid(userLat, userLng) {
  if (!userLat || !userLng) return null;

  // 1. جلب الفروع من الداتابيز
  const locations = await attendanceQueries.getActiveLocations();
  
  if (!locations || locations.length === 0) {
    // لو مفيش فروع مسجلة، نرفض العملية للأمان
    return null;
  }

  // 2. التحقق من كل فرع
  for (const loc of locations) {
    const distance = geolib.getDistance(
      { latitude: parseFloat(userLat), longitude: parseFloat(userLng) },
      { latitude: loc.Latitude, longitude: loc.Longitude }
    );

    // لو المسافة أقل من أو تساوي المسموح (أو 100 متر افتراضي)
    if (distance <= (loc.AllowedRadius || 100)) {
      return loc; // ✅ نرجع الفرع اللي هو فيه
    }
  }

  return null; // ❌ بعيد عن كل الفروع
}
// ✅ دالة مساعدة لإرسال الإشعار للمديرين
async function notifyManagers(title, message, relatedId) {
  try {
    // ✅ ابعت الـ roles واحد واحد
    const roles = ['Admin', 'SalesManager', 'AccountManager'];
    
    for (const role of roles) {
      await notificationsQueries.createNotificationSmart({
        title,
        message,
        createdBy: 'System',
        formName: 'frm_Attendance',
        relatedId
      }, role); // ✅ هنا بنبعت string
    }
    
  } catch (err) {
    console.error('Failed to notify managers:', err);
  }
}
// الحصول على توقيت مصر
function getEgyptTime() {
  // إنشاء تاريخ بتوقيت السيرفر
  const date = new Date();
  
  // تحويله لتوقيت مصر (UTC+2)
  // ملاحظة: لو التوقيت الصيفي شغال يبقى +3
  // الأفضل نستخدم toLocaleString
  
  const egyptTime = new Date(date.toLocaleString("en-US", { timeZone: "Africa/Cairo" }));
  return egyptTime;
}

// ══════════════════════════════════════════════════════════════
// الهوية والدور من التوكن فقط (req.auth) — البند 11: لا يُقبل أي
// userId/role من الجسم أو الاستعلام لتحديد هوية الفاعل أو المستهدف.
// المستهدف الذاتي دائمًا؛ والاطلاع على غير الذات للمديرين فقط:
// Admin/SalesManager/AccountManager/Account/HrManager.
// ══════════════════════════════════════════════════════════════
function normRole(value) {
  return String(value || '').toLowerCase().replace(/[\s_-]+/g, '');
}

// رسائل عربية واضحة فقط: خطأ مقصود بحالة معلومة يظهر كما هو،
// وأي خطأ آخر يظهر برسالة عامة بلا تفاصيل تقنية.
function sendError(res, genericMessage, err) {
  if (err && err.statusCode) return errorResponse(res, err.message, err.statusCode);
  console.error(genericMessage, err);
  return errorResponse(res, genericMessage, 500);
}

const ATTENDANCE_MANAGER_ROLES = ['admin', 'salesmanager', 'accountmanager', 'account', 'hrmanager'];
function isAttendanceManager(auth) {
  return ATTENDANCE_MANAGER_ROLES.includes(normRole(auth?.role));
}

// يرجع معرّف المستخدم المستهدف أو null عند محاولة غير مدير استهداف غيره
function resolveTargetUserId(req, requestedRaw) {
  const selfId = req.auth.userId;
  const requested = requestedRaw != null && requestedRaw !== ''
    ? parseInt(requestedRaw, 10)
    : null;
  if (!requested || Number.isNaN(requested) || requested === selfId) return selfId;
  return isAttendanceManager(req.auth) ? requested : null;
}

// مديرو الإعفاءات — مرآة IsExemptionManagerRole
// (AttendanceService.cs:2414): Admin/GeneralManager/AccountManager/HrManager
const EXEMPTION_MANAGER_ROLES = ['admin', 'generalmanager', 'accountmanager', 'hrmanager'];
function isExemptionManager(auth) {
  return EXEMPTION_MANAGER_ROLES.includes(normRole(auth?.role));
}
function hasExemptionClaim(auth, action) {
  return auth?.claims instanceof Set && auth.claims.has(`frmDailyExemptions:${action}`);
}
// نطاق العرض الكامل: أدوار الإدارة أو مطالبة العرض — نفس بوابة الواجهة.
function canViewAllExemptions(auth) {
  return isExemptionManager(auth) || hasExemptionClaim(auth, 'View');
}
// الإضافة لموظف آخر: أدمن/مدير حسابات/مدير موارد أو مطالبة الإضافة
// (المدير العام ليس فيها؛ طلبه لنفسه قيد الاعتماد كالموظف).
function canAddExemptionForOthers(auth) {
  return ['admin', 'accountmanager', 'hrmanager'].includes(normRole(auth?.role))
    || hasExemptionClaim(auth, 'Add');
}
// الاعتماد/الرفض: أدوار الإدارة أو مطالبة التعديل — نفس بوابة الواجهة.
function canApproveExemptions(auth) {
  return isExemptionManager(auth) || hasExemptionClaim(auth, 'Edit');
}
const EXEMPTION_TYPES = ['إذن', 'مأمورية', 'مهمة رسمية', 'انصراف مبكر'];
// وقت الطلب بالساعات «من/إلى»: لا عمود مخصص في DailyExemptions،
// ولا سكريبت إضافي على أحمد — يُحفظ بصيغة واضحة في أول Notes
// (تظهر في الويب كنص مفهوم) وتُقرأ هنا فترجع FromTime/ToTime
// منفصلة وNotes نظيفة للفرونت. المدة تُحسب خادميًا من النطاق.
const EXEMPTION_TIME_MARKER = /\[وقت الطلب: من (\d{2}:\d{2}) إلى (\d{2}:\d{2})\]\s*/;
function parseExemptionTimeRange(body, isFullDay) {
  if (isFullDay) return { ok: true, fromTime: null, toTime: null, hours: null };
  const fromTime = String(body.fromTime || '').trim();
  const toTime = String(body.toTime || '').trim();
  if (!fromTime && !toTime) {
    // توافق مع عميل قديم يرسل عدد الساعات فقط.
    return { ok: Number(body.hours) > 0, fromTime: null, toTime: null, hours: Number(body.hours) || null, legacy: true };
  }
  const valid = /^\d{2}:\d{2}$/;
  if (!valid.test(fromTime) || !valid.test(toTime)) {
    return { ok: false, message: 'اختر ساعة البداية وساعة النهاية للطلب بالساعات.' };
  }
  const toMinutes = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const minutes = toMinutes(toTime) - toMinutes(fromTime);
  if (minutes < 30 || minutes > 12 * 60) {
    return { ok: false, message: 'ساعة النهاية يجب أن تكون بعد ساعة البداية، والمدة بين نصف ساعة و12 ساعة.' };
  }
  return { ok: true, fromTime, toTime, hours: Math.round((minutes / 60) * 100) / 100 };
}
function stripExemptionTimeMarker(notes) {
  return String(notes || '').replace(EXEMPTION_TIME_MARKER, '').trim();
}
function composeExemptionNotes(range, notes) {
  const clean = stripExemptionTimeMarker(notes);
  if (!range.fromTime || !range.toTime) return clean || null;
  const marker = `[وقت الطلب: من ${range.fromTime} إلى ${range.toTime}]`;
  return clean ? `${marker} ${clean}` : marker;
}
function exemptionTimeFields(row) {
  const match = String(row.Notes || '').match(EXEMPTION_TIME_MARKER);
  return {
    FromTime: match ? match[1] : null,
    ToTime: match ? match[2] : null,
    Notes: stripExemptionTimeMarker(row.Notes) || null,
  };
}


// تسجيل الحضور — الهوية من التوكن فقط؛ userId الجسم يُتجاهل
async function checkIn(req, res) {
  try {
    const userId = req.auth.userId;
    const { latitude, longitude } = req.body;

    // 1. التحقق من الموقع
     const validLocation = await isLocationValid(latitude, longitude);
    
    if (!validLocation) {
      return errorResponse(res, 'أنت خارج نطاق فروع الشركة المصرح بها.', 403);
    }

    // 2. هوية الموظف كاملة: معرفه وكود جهازه وفرعه
    const employee = await attendanceQueries.getEmployeeIdentityByUserId(userId);
    if (!employee || !employee.BioEmployeeID) {
      return errorResponse(res, 'لم يتم ربط الموظف برقم بصمة', 400);
    }

    // 3. التحقق من تسجيل سابق لهذا الموظف نفسه
    const today = await attendanceQueries.getTodayAttendance(employee);
    if (today) {
      return errorResponse(res, 'تم تسجيل الحضور مسبقاً لهذا اليوم', 400);
    }

    // 4. تجهيز التوقيت (مصر)
    const now = getEgyptTime();
    
    // استخراج التاريخ: YYYY-MM-DD
    const dateStr = now.toISOString().split('T')[0];
    
    // استخراج الوقت: HH:MM:SS
    // toTimeString() بيرجع "HH:MM:SS GMT+0200..." هناخد أول جزء بس
    const timeStr = now.toTimeString().split(' ')[0];

    // 5. التسجيل مرتبطًا بالموظف وفرعه وكود جهازه
    await attendanceQueries.logBiometric(employee, dateStr, timeStr, req.auth.username);
    await attendanceQueries.checkIn(employee, dateStr, timeStr);

        // ✅ 1. هات اسم الموظف
    const employeeName = await attendanceQueries.getEmployeeNameByUserId(userId);
    
    // ✅ 2. جهز وقت مقروء (مثلاً 09:30 AM)
    const timeFormatted = now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
    
    // ✅ 3. ابعت الإشعار
    //await notifyManagers(
     // 'تسجيل حضور',
      //`قام الموظف ${employeeName} بتسجيل الحضور الساعة ${timeFormatted}`,
      //userId
    //);

    return res.json({ success: true, message: 'تم تسجيل الحضور بنجاح ✅' });

  } catch (err) {
    return sendError(res, 'فشل تسجيل الحضور', err);
  }
}

// تسجيل الانصراف — الهوية من التوكن فقط
async function checkOut(req, res) {
  try {
    const userId = req.auth.userId;
    const { latitude, longitude } = req.body;

    // 1. التحقق من الموقع
     const validLocation = await isLocationValid(latitude, longitude);
    
    if (!validLocation) {
      return errorResponse(res, 'أنت خارج نطاق فروع الشركة المصرح بها.', 403);
    }

    // 2. هوية الموظف كاملة
    const employee = await attendanceQueries.getEmployeeIdentityByUserId(userId);
    if (!employee || !employee.BioEmployeeID) {
      return errorResponse(res, 'لم يتم ربط الموظف برقم بصمة', 400);
    }

    // 3. التحقق من تسجيل حضور هذا الموظف نفسه
    const today = await attendanceQueries.getTodayAttendance(employee);

    if (!today) {
      return errorResponse(res, 'يجب تسجيل الحضور أولاً', 400);
    }

    if (today.TimeOut) {
      return errorResponse(res, 'تم تسجيل الانصراف مسبقاً', 400);
    }

    // 4. تجهيز التوقيت (مصر)
    const now = getEgyptTime();
    const dateStr = now.toISOString().split('T')[0];
    const timeStr = now.toTimeString().split(' ')[0];

    // 5. التسجيل مرتبطًا بالموظف وفرعه وكود جهازه
    await attendanceQueries.logBiometric(employee, dateStr, timeStr, req.auth.username);
    await attendanceQueries.checkOut(today.AttendanceID, timeStr, employee.EmployeeID);

        // ✅ نفس الخطوات بس العنوان والرسالة مختلفين
    const employeeName = await attendanceQueries.getEmployeeNameByUserId(userId);
    const timeFormatted = now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });

    //await notifyManagers(
      //'تسجيل انصراف',
      //`قام الموظف ${employeeName} بتسجيل الانصراف الساعة ${timeFormatted}`,
      //userId
    //);

    return res.json({ success: true, message: 'تم تسجيل الانصراف بنجاح 👋' });

  } catch (err) {
    return sendError(res, 'فشل تسجيل الانصراف', err);
  }
}

// حالة اليوم — المستهدف عبر resolveTargetUserId (الذات أو مدير)
async function getStatus(req, res) {
  try {
    const targetUserId = resolveTargetUserId(req, req.params.userId);
    if (targetUserId == null) {
      return errorResponse(res, 'غير مصرح لك بعرض حضور مستخدم آخر', 403);
    }
    const employee = await attendanceQueries.getEmployeeIdentityByUserId(targetUserId);
    if (!employee || !employee.BioEmployeeID) {
      return res.json({ status: 'not_linked' });
    }
    const today = await attendanceQueries.getTodayAttendance(employee);
    
    if (!today) {
      return res.json({ status: 'not_checked_in' });
    } else if (today.TimeOut) {
      return res.json({ 
        status: 'checked_out', 
        in: today.TimeIn, 
        out: today.TimeOut 
      });
    } else {
      return res.json({ 
        status: 'checked_in', 
        in: today.TimeIn 
      });
    }

  } catch (err) {
    return errorResponse(res, 'فشل جلب الحالة', 500);
  }
}

// --- الدوال القديمة (للتقارير) — بوابة مديرين: بيانات كل الموظفين ---

function requireAttendanceManager(req, res) {
  if (isAttendanceManager(req.auth)) return true;
  errorResponse(res, 'غير مصرح لك بعرض تقارير الحضور العامة', 403);
  return false;
}

async function getByEmployee(req, res) {
  try {
    if (!requireAttendanceManager(req, res)) return;
    const { biometricCode } = req.params;
    const { startDate, endDate } = req.query;
    const attendance = await attendanceQueries.getAttendanceByEmployee(
      biometricCode, startDate, endDate,
      { employeeId: req.query.employeeId || null, branchId: req.query.branchId || null },
    );
    return res.json(attendance);
  } catch (err) {
    return sendError(res, 'فشل تحميل الحضور', err);
  }
}

async function getByDate(req, res) {
  try {
    if (!requireAttendanceManager(req, res)) return;
    const { date } = req.query;
    const attendance = await attendanceQueries.getAttendanceByDate(date);
    return res.json(attendance);
  } catch (err) {
    return sendError(res, 'فشل تحميل الحضور', err);
  }
}

async function getMonthlySummary(req, res) {
  try {
    if (!requireAttendanceManager(req, res)) return;
    const { year, month } = req.query;
    const summary = await attendanceQueries.getMonthlyAttendanceSummary(year, month);
    return res.json(summary);
  } catch (err) {
    return sendError(res, 'فشل تحميل الملخص', err);
  }
}

async function getBiometricLogs(req, res) {
  try {
    if (!requireAttendanceManager(req, res)) return;
    const { biometricCode } = req.params;
    const { date } = req.query;
    const logs = await attendanceQueries.getBiometricLogs(biometricCode, date, {
      employeeId: req.query.employeeId || null, branchId: req.query.branchId || null,
    });
    return res.json(logs);
  } catch (err) {
    return sendError(res, 'فشل تحميل البصمات', err);
  }
}

async function getExemptions(req, res) {
  try {
    const { biometricCode } = req.params;
    const { startDate, endDate } = req.query;
    // غير المدير يرى طلباته هو بمعرفه، لا بكود قد يشاركه فيه موظف
    // آخر في فرع آخر.
    if (!canViewAllExemptions(req.auth)) {
      const own = await attendanceQueries.getOwnEmployeeForUser(req.auth.userId);
      if (!own || !own.BioEmployeeID) {
        return errorResponse(res, 'غير مصرح لك بعرض طلبات موظف آخر', 403);
      }
      const exemptions = await attendanceQueries.getDailyExemptions(
        own.BioEmployeeID, startDate, endDate, { employeeId: own.EmployeeID },
      );
      return res.json(exemptions);
    }
    const exemptions = await attendanceQueries.getDailyExemptions(
      biometricCode, startDate, endDate,
      { employeeId: req.query.employeeId || null, branchId: req.query.branchId || null },
    );
    return res.json(exemptions);
  } catch (err) {
    return sendError(res, 'فشل تحميل الطلبات', err);
  }
}

// إشعارات الاستثناءات — مرآة Notify* في AttendanceService: الإنشاء
// (معلقًا أو معتمدًا مباشرة) يُخطر مديري الاستثناءات بأدوار بلازور
// الأربعة، والقرار يُخطر منشئ الاستثناء باسمه. فشل الإشعار لا يُفشل
// العملية أبدًا (نفس قاعدة الجزاءات).
async function notifyExemptionManagers(req, { title, message, exemptionId }) {
  try {
    const usernames = await attendanceQueries.getExemptionManagerUsernames();
    for (const username of [...new Set(usernames)]) {
      try {
        await notificationsQueries.createNotification({
          title,
          message,
          recipientUser: username,
          relatedTable: 'DailyExemptions',
          relatedId: exemptionId,
          formName: 'frmDailyExemptions',
          createdBy: req.auth.username,
        });
      } catch (err) {
        console.error('exemption notify (manager):', err.message);
      }
    }
  } catch (err) {
    console.error('exemption notify (managers):', err.message);
  }
}

async function notifyExemptionDecision(req, { exemption, employeeName, approved, reason }) {
  try {
    if (!exemption?.CreatedBy) return;
    const dateText = exemptionDateText(exemption.ExemptionDate);
    const title = approved ? 'تم اعتماد الطلب' : 'تم رفض الطلب';
    const message = approved
      ? `تم اعتماد طلب ${exemption.ReasonCode} للموظف ${employeeName} بتاريخ ${dateText} بواسطة ${req.auth.username}.`
      : `تم رفض طلب ${exemption.ReasonCode} للموظف ${employeeName} بتاريخ ${dateText} بواسطة ${req.auth.username}.${reason ? ` سبب الرفض: ${reason}` : ''}`;
    await notificationsQueries.createNotification({
      title,
      message,
      recipientUser: exemption.CreatedBy,
      relatedTable: 'DailyExemptions',
      relatedId: exemption.ExemptionID,
      formName: 'frmDailyExemptions',
      createdBy: req.auth.username,
    });
  } catch (err) {
    console.error('exemption notify (decision):', err.message);
  }
}

// تنسيق تاريخ بلازور في رسائل الإشعارات: yyyy/MM/dd
function exemptionDateText(value) {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return String(value || '');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}/${mm}/${dd}`;
}

// إنشاء إعفاء — مرآة CreateExemptionAsync:2081: لا يُوثق بـ approvedBy
// من الجسم إطلاقًا (كان اعتمادًا ذاتيًا باسم المنشئ). مدير الإعفاءات
// يُعتمد فورًا مع الانعكاس على الحضور، وغيره يبقى Pending بلا معتمِد.
// المستهدف: المدير يرسل employeeId فيُحلّ كود البصمة من الموظف نفسه
// (كما في بلازور) أو bioEmployeeId صراحة؛ وغير المدير يُفرض عليه
// موظفه المرتبط بجلسته ويُتجاهل أي استهداف في الجسم (مرحلة صفر).
// تحققات بلازور: لا تكرار في اليوم نفسه (غير المرفوض)، لا استثناء في
// يوم راحة أسبوعية، والساعات إلزامية للاستثناء الجزئي.
async function createExemption(req, res) {
  try {
    const body = req.body || {};
    if (!body.exemptionDate || !body.reasonCode) {
      return errorResponse(res, 'بيانات الطلب غير مكتملة', 400);
    }
    if (!EXEMPTION_TYPES.includes(String(body.reasonCode).trim())) {
      return errorResponse(res, 'نوع الطلب يجب أن يكون: إذن، مأمورية، مهمة رسمية، أو انصراف مبكر.', 400);
    }
    const manager = canAddExemptionForOthers(req.auth);

    let employee = null;
    if (!manager) {
      employee = await attendanceQueries.getOwnEmployeeForUser(req.auth.userId);
      if (!employee || !employee.BioEmployeeID) {
        return errorResponse(res, 'لم يتم ربط الموظف برقم بصمة', 400);
      }
    } else if (body.employeeId) {
      employee = await attendanceQueries.getEmployeeForExemption(Number(body.employeeId));
      if (!employee) {
        return errorResponse(res, 'الموظف غير موجود.', 400);
      }
      if (!employee.BioEmployeeID) {
        return errorResponse(res, 'الموظف ليس لديه كود بصمة.', 400);
      }
    } else if (body.bioEmployeeId) {
      employee = await attendanceQueries.getEmployeeByBioCode(
        Number(body.bioEmployeeId), body.branchId ?? body.BranchID ?? null,
      );
      if (!employee) {
        return errorResponse(res, 'الموظف غير موجود.', 400);
      }
    } else {
      return errorResponse(res, 'اختر الموظف أولًا.', 400);
    }

    const bioEmployeeId = employee.BioEmployeeID;
    const employeeId = employee.EmployeeID;

    const selfHourly = !manager && ['إذن', 'انصراف مبكر'].includes(String(body.reasonCode).trim());
    const isFullDay = selfHourly ? false : body.isFullDay !== false;
    const timeRange = parseExemptionTimeRange(body, isFullDay);
    if (!timeRange.ok) {
      return errorResponse(res, timeRange.message || 'يرجى اختيار الساعات من وإلى للطلب بالساعات.', 400);
    }

    const duplicate = await attendanceQueries.findDuplicateExemption(
      bioEmployeeId, body.exemptionDate, null, employeeId,
    );
    if (duplicate) {
      return errorResponse(res, 'يوجد طلب مسجل بالفعل لهذا الموظف في هذا اليوم.', 400);
    }

    const shift = await attendanceQueries.getCurrentShiftOffDays(employeeId, body.exemptionDate);
    if (shift) {
      const dayOfWeek = new Date(body.exemptionDate).getDay();
      const offDays = [shift.OffDay1, shift.OffDay2].filter((d) => d != null).map(Number);
      if (offDays.includes(dayOfWeek)) {
        return errorResponse(res, 'هذا اليوم هو راحة أسبوعية للموظف - لا حاجة لطلب.', 400);
      }
    }

    const status = manager ? 'Approved' : 'Pending';
    const { exemptionId, exemption } = await attendanceQueries.createExemption({
      bioEmployeeId,
      employeeId,
      exemptionDate: body.exemptionDate,
      reasonCode: body.reasonCode,
      description: body.description || null,
      isFullDay,
      hours: timeRange.hours,
      isDeducted: manager ? body.isDeducted : undefined,
      notes: composeExemptionNotes(timeRange, manager ? body.notes : null),
      createdBy: req.auth.username,
      status,
      approvedBy: manager ? req.auth.username : null,
    });
    if (status === 'Approved') {
      await attendanceQueries.applyExemptionAttendance(exemption);
    }

    const dateText = exemptionDateText(body.exemptionDate);
    if (status === 'Pending') {
      await notifyExemptionManagers(req, {
        title: 'طلب جديد في الأذونات والإجازات',
        message: `تم تسجيل طلب ${body.reasonCode} جديد للموظف ${employee.FullName} بتاريخ ${dateText} وهو الآن قيد الاعتماد.`,
        exemptionId,
      });
    } else {
      await notifyExemptionManagers(req, {
        title: 'تم اعتماد الطلب',
        message: `تم تسجيل واعتماد طلب ${body.reasonCode} للموظف ${employee.FullName} بتاريخ ${dateText} بواسطة ${req.auth.username}.`,
        exemptionId,
      });
    }

    return res.json({
      success: true,
      exemptionId,
      status,
      message: status === 'Approved'
        ? 'تم تسجيل الطلب واعتماده بنجاح.'
        : 'تم تسجيل الطلب وهو قيد الاعتماد من المدير.',
    });
  } catch (err) {
    return sendError(res, 'فشل إضافة الطلب', err);
  }
}

// تعديل طلب قائم — نفس حقول وبوابات الإنشاء: الموظف يعدّل طلبه هو
// وهو قيد الاعتماد فقط (إذن/انصراف مبكر بالساعات حتمًا، بلا خصم أو
// ملاحظات من عنده)، وصاحب بوابة الإضافة لغيره أو الاعتماد/التعديل
// يعدّل ضمن نطاقه. الحالة والمعتمِد لا يتغيران بالتعديل؛ المعتمد
// يُعاد انعكاسه على الحضور، والمرفوض لا يُعدَّل (يُنشأ طلب جديد).
async function updateExemption(req, res) {
  try {
    const body = req.body || {};
    if (!body.exemptionDate || !body.reasonCode) {
      return errorResponse(res, 'بيانات الطلب غير مكتملة', 400);
    }
    if (!EXEMPTION_TYPES.includes(String(body.reasonCode).trim())) {
      return errorResponse(res, 'نوع الطلب يجب أن يكون: إذن، مأمورية، مهمة رسمية، أو انصراف مبكر.', 400);
    }
    const id = parseInt(req.params.id, 10);
    const existing = await attendanceQueries.getExemptionById(id);
    if (!existing) return errorResponse(res, 'الطلب غير موجود.', 404);
    const status = attendanceQueries.inferExemptionStatus(existing);
    if (status === 'Rejected') {
      return errorResponse(res, 'لا يمكن تعديل طلب مرفوض. أنشئ طلبًا جديدًا.', 400);
    }

    const canAddForOthers = canAddExemptionForOthers(req.auth);
    const canApprove = canApproveExemptions(req.auth);
    const ownEmployee = await attendanceQueries.getOwnEmployeeForUser(req.auth.userId);
    let isOwn = !!ownEmployee && existing.EmployeeID != null
      && Number(existing.EmployeeID) === Number(ownEmployee.EmployeeID);
    if (!isOwn && ownEmployee && existing.EmployeeID == null) {
      // طلب قديم بلا معرف: لصاحبه فقط إن كان كوده وحيدًا في كل الفروع
      try {
        const owner = await attendanceQueries.getEmployeeByBioCode(existing.BioEmployeeID);
        isOwn = !!owner && Number(owner.EmployeeID) === Number(ownEmployee.EmployeeID);
      } catch (_) { isOwn = false; }
    }
    const managerEdit = canAddForOthers || canApprove;
    if (!managerEdit && !(isOwn && status === 'Pending')) {
      return errorResponse(res, 'ليس لديك صلاحية تعديل هذا الطلب.', 403);
    }

    // المستهدف: صاحب بوابة الإضافة لغيره وحده يغيّر الموظف؛ غيره
    // يبقى موظف الطلب القائم كما هو.
    let employee = null;
    if (canAddForOthers && body.employeeId
      && Number(body.employeeId) !== Number(existing.EmployeeID)) {
      employee = await attendanceQueries.getEmployeeForExemption(Number(body.employeeId));
      if (!employee) return errorResponse(res, 'الموظف غير موجود.', 400);
      if (!employee.BioEmployeeID) {
        return errorResponse(res, 'الموظف ليس لديه كود بصمة.', 400);
      }
    } else if (existing.EmployeeID) {
      employee = await attendanceQueries.getEmployeeForExemption(existing.EmployeeID);
    }
    const bioEmployeeId = employee?.BioEmployeeID || existing.BioEmployeeID;
    const employeeId = employee?.EmployeeID || existing.EmployeeID;

    const selfHourly = !managerEdit
      && ['إذن', 'انصراف مبكر'].includes(String(body.reasonCode).trim());
    const isFullDay = selfHourly ? false : body.isFullDay !== false;
    const timeRange = parseExemptionTimeRange(body, isFullDay);
    if (!timeRange.ok) {
      return errorResponse(res, timeRange.message || 'يرجى اختيار الساعات من وإلى للطلب بالساعات.', 400);
    }

    const duplicate = await attendanceQueries.findDuplicateExemption(
      bioEmployeeId, body.exemptionDate, id, employeeId,
    );
    if (duplicate) {
      return errorResponse(res, 'يوجد طلب مسجل بالفعل لهذا الموظف في هذا اليوم.', 400);
    }

    const shift = employeeId
      ? await attendanceQueries.getCurrentShiftOffDays(employeeId, body.exemptionDate)
      : null;
    if (shift) {
      const dayOfWeek = new Date(body.exemptionDate).getDay();
      const offDays = [shift.OffDay1, shift.OffDay2].filter((d) => d != null).map(Number);
      if (offDays.includes(dayOfWeek)) {
        return errorResponse(res, 'هذا اليوم هو راحة أسبوعية للموظف - لا حاجة لطلب.', 400);
      }
    }

    const updated = await attendanceQueries.updateExemption(id, {
      bioEmployeeId,
      employeeId,
      exemptionDate: body.exemptionDate,
      reasonCode: body.reasonCode,
      description: body.description || null,
      isFullDay,
      hours: timeRange.hours,
      // الخصم والملاحظات لبوابة الإدارة فقط؛ تعديل الموظف لطلبه
      // يُبقي قيمتيهما القائمتين كما هما، ووقت من/إلى يتجدد وحده.
      isDeducted: managerEdit ? body.isDeducted : existing.IsDeducted,
      notes: composeExemptionNotes(
        timeRange, managerEdit ? body.notes : existing.Notes),
    });

    if (status === 'Approved') {
      const moved = Number(existing.EmployeeID || 0) !== Number(employeeId || 0)
        || Number(existing.BioEmployeeID) !== Number(bioEmployeeId)
        || String(existing.ExemptionDate).slice(0, 10)
          !== String(body.exemptionDate).slice(0, 10);
      if (moved) {
        await attendanceQueries.deleteLinkedExemptionAttendance(existing);
      }
      await attendanceQueries.applyExemptionAttendance(updated);
    }

    if (!managerEdit && status === 'Pending') {
      await notifyExemptionManagers(req, {
        title: 'تم تعديل طلب في الأذونات والإجازات',
        message: `عدّل الموظف ${ownEmployee?.FullName || req.auth.username} طلب ${body.reasonCode} بتاريخ ${exemptionDateText(body.exemptionDate)} وهو الآن قيد الاعتماد.`,
        exemptionId: id,
      });
    }

    return res.json({
      success: true,
      exemptionId: id,
      status,
      message: 'تم حفظ تعديلات الطلب بنجاح.',
    });
  } catch (err) {
    return sendError(res, 'فشل تعديل الطلب', err);
  }
}

// اعتماد إعفاء — مرآة ApproveExemptionAsync:2175 مع حراس الحالة النهائية
async function approveExemption(req, res) {
  try {
    if (!canApproveExemptions(req.auth)) {
      return errorResponse(res, 'ليس لديك صلاحية اعتماد الطلبات.', 403);
    }
    const id = parseInt(req.params.id, 10);
    const exemption = await attendanceQueries.getExemptionById(id);
    if (!exemption) return errorResponse(res, 'الطلب غير موجود.', 404);
    const status = attendanceQueries.inferExemptionStatus(exemption);
    if (status === 'Approved') return errorResponse(res, 'الطلب معتمد بالفعل.', 400);
    if (status === 'Rejected') return errorResponse(res, 'لا يمكن اعتماد طلب مرفوض.', 400);

    await attendanceQueries.setExemptionDecision(id, {
      status: 'Approved',
      approvedBy: req.auth.username,
    });
    await attendanceQueries.applyExemptionAttendance(exemption);
    let employee = null;
    try {
      employee = exemption.EmployeeID
        ? await attendanceQueries.getEmployeeForExemption(exemption.EmployeeID)
        : await attendanceQueries.getEmployeeByBioCode(exemption.BioEmployeeID);
    } catch (_) { employee = null; }
    await notifyExemptionDecision(req, {
      exemption,
      employeeName: employee?.FullName || 'موظف',
      approved: true,
    });
    return res.json({ success: true, message: 'تم اعتماد الطلب بنجاح.' });
  } catch (err) {
    return sendError(res, 'فشل اعتماد الطلب', err);
  }
}

// رفض إعفاء — مرآة RejectExemptionAsync:2215؛ سبب الرفض يُلحق بالملاحظات
async function rejectExemption(req, res) {
  try {
    if (!canApproveExemptions(req.auth)) {
      return errorResponse(res, 'ليس لديك صلاحية رفض الطلبات.', 403);
    }
    const id = parseInt(req.params.id, 10);
    const exemption = await attendanceQueries.getExemptionById(id);
    if (!exemption) return errorResponse(res, 'الطلب غير موجود.', 404);
    const status = attendanceQueries.inferExemptionStatus(exemption);
    if (status === 'Rejected') return errorResponse(res, 'الطلب مرفوض بالفعل.', 400);
    if (status === 'Approved') return errorResponse(res, 'لا يمكن رفض طلب معتمد. احذفه بدلاً من ذلك.', 400);

    const reason = (req.body && (req.body.reason || req.body.notes)) || null;
    await attendanceQueries.setExemptionDecision(id, {
      status: 'Rejected',
      approvedBy: req.auth.username,
      rejectionReason: reason ? String(reason).trim() : null,
    });
    let employee = null;
    try {
      employee = exemption.EmployeeID
        ? await attendanceQueries.getEmployeeForExemption(exemption.EmployeeID)
        : await attendanceQueries.getEmployeeByBioCode(exemption.BioEmployeeID);
    } catch (_) { employee = null; }
    await notifyExemptionDecision(req, {
      exemption,
      employeeName: employee?.FullName || 'موظف',
      approved: false,
      reason: reason ? String(reason).trim() : null,
    });
    return res.json({ success: true, message: 'تم رفض الطلب.' });
  } catch (err) {
    return sendError(res, 'فشل رفض الطلب', err);
  }
}

async function getCalendar(req, res) {
  try {
    if (!requireAttendanceManager(req, res)) return;
    const { year, month } = req.query;
    const calendar = await attendanceQueries.getCalendar(year, month);
    return res.json(calendar);
  } catch (err) {
    return sendError(res, 'فشل تحميل التقويم', err);
  }
}

// جلب كل الاستثناءات — مع حالة مستنتجة للصفوف القديمة (InferStatus)
// مرحلة صفر (أمن): القائمة الكاملة لمديري الإعفاءات فقط؛ غيرهم
// تُقيد تلقائيًا بسجلاتهم هم (كانت مفتوحة لأي جلسة بلا قيد).
async function getExemptionsList(req, res) {
  try {
    const filters = {
      date: req.query.date,
      dateFrom: req.query.dateFrom,
      dateTo: req.query.dateTo,
      employeeName: req.query.employeeName,
      status: ['Pending', 'Approved', 'Rejected'].includes(req.query.status)
        ? req.query.status
        : null,
      reasonCode: req.query.reasonCode || null,
      isDeducted: req.query.isDeducted === 'true'
        ? true
        : req.query.isDeducted === 'false'
          ? false
          : null,
      employeeId: req.query.employeeId ? Number(req.query.employeeId) : null,
    };
    // قائمة واحدة بنطاق صلاحية: غير صاحب العرض الكامل طلباته فقط،
    // وصاحب النطاق يضيّقها لطلباته هو بـ scope=mine (فرض خادمي).
    if (!canViewAllExemptions(req.auth) || req.query.scope === 'mine') {
      const own = await attendanceQueries.getOwnEmployeeForUser(req.auth.userId);
      if (!own) return errorResponse(res, 'لا توجد صلاحية لعرض الأذونات والإجازات.', 403);
      filters.employeeId = own.EmployeeID;
      delete filters.employeeName;
    }
    const data = await attendanceQueries.getAllExemptions(filters);
    return res.json(data.map((row) => ({
      ...row,
      ...exemptionTimeFields(row),
      Status: attendanceQueries.inferExemptionStatus(row),
    })));
  } catch (err) {
    return errorResponse(res, 'فشل تحميل الطلبات', 500);
  }
}

// ══════════════════════════════════════════════════════════════
// الحضور اليدوي للمعفيين من البصمة (البند 38)
// بوابة الكتابة المختارة (موثقة — أشد من صفحة بلازور غير المحروسة):
// Admin/HrManager/AccountManager/Account.
// ══════════════════════════════════════════════════════════════
const MANUAL_ATTENDANCE_WRITE_ROLES = ['admin', 'hrmanager', 'accountmanager', 'account'];
function canWriteManualAttendance(auth) {
  return MANUAL_ATTENDANCE_WRITE_ROLES.includes(normRole(auth?.role));
}

async function getManualAttendance(req, res) {
  try {
    const month = req.query.month;
    if (!month || !/^\d{4}-\d{2}$/.test(String(month))) {
      return errorResponse(res, 'الشهر مطلوب بصيغة YYYY-MM', 400);
    }
    const data = await attendanceQueries.getManualAttendance(String(month));
    return res.json({ success: true, data });
  } catch (err) {
    return sendError(res, 'فشل تحميل الحضور اليدوي', err);
  }
}

async function saveManualAttendance(req, res) {
  try {
    if (!canWriteManualAttendance(req.auth)) {
      return errorResponse(res, 'غير مصرح لك بحفظ الحضور اليدوي', 403);
    }
    const body = req.body || {};
    const employeeId = body.employeeId ?? body.EmployeeID;
    const attendanceMonth = body.attendanceMonth ?? body.AttendanceMonth;
    if (!employeeId || !attendanceMonth || !/^\d{4}-\d{2}$/.test(String(attendanceMonth))) {
      return errorResponse(res, 'بيانات الحضور اليدوي غير مكتملة', 400);
    }
    await attendanceQueries.saveManualAttendance({
      employeeId: parseInt(employeeId, 10),
      attendanceMonth: String(attendanceMonth),
      presentDays: body.presentDays ?? body.PresentDays ?? 0,
      absenceDays: body.absenceDays ?? body.AbsenceDays ?? 0,
      lateMinutes: body.lateMinutes ?? body.LateMinutes ?? 0,
      notes: body.notes ?? body.Notes ?? null,
    }, req.auth.username);
    return res.json({ success: true, message: 'تم حفظ بيانات الحضور' });
  } catch (err) {
    return sendError(res, 'فشل حفظ الحضور اليدوي', err);
  }
}

// حذف استثناء — مدير إعفاءات فقط (كان مفتوحًا لأي جلسة)
// حذف استثناء — بوابة صفحة بلازور الحرفية (ExemptionsPage):
// Admin أو HrManager (بصيغتيه) أو حامل frmDailyExemptions:Delete.
// (المدير العام ومدير الحسابات يعتمدان ويرفضان لكنهما لا يحذفان في
// بلازور.) الحذف يزيل سجل الحضور المرتبط بالاستثناء المعتمد — مرآة
// DeleteExemptionAsync داخل الاستعلام.
async function removeExemption(req, res) {
  try {
    const role = normRole(req.auth?.role);
    const canDelete = role === 'admin'
      || role === 'hrmanager'
      || (req.auth?.claims instanceof Set && req.auth.claims.has('frmDailyExemptions:Delete'));
    if (!canDelete) {
      return errorResponse(res, 'ليس لديك صلاحية حذف الطلبات.', 403);
    }
    const id = parseInt(req.params.id, 10);
    const exemption = await attendanceQueries.getExemptionById(id);
    if (!exemption) return errorResponse(res, 'الطلب غير موجود.', 404);
    await attendanceQueries.deleteExemption(id, exemption);
    return res.json({ success: true, message: 'تم الحذف بنجاح' });
  } catch (err) {
    return errorResponse(res, 'فشل الحذف', 500);
  }
}

// ✅ إحصائيات الموظف — المستهدف من التوكن عبر resolveTargetUserId
async function getStatistics(req, res) {
  try {
    const targetUserId = resolveTargetUserId(req, req.params.userId);
    if (targetUserId == null) {
      return errorResponse(res, 'غير مصرح لك بعرض إحصائيات مستخدم آخر', 403);
    }
    const stats = await attendanceQueries.getEmployeeStatistics(targetUserId);
    return res.json(stats);
  } catch (err) {
    console.error('Stats Error:', err);
    return errorResponse(res, 'فشل جلب الإحصائيات', 500);
  }
}

// ✅ تقرير الحضور — الدور والهوية من التوكن فقط؛ أي role/userId في
// الاستعلام يُتجاهل. غير المدير يُفرض عليه كود بصمته هو مهما طلب.
async function getReport(req, res) {
  try {
    const { startDate, endDate, employeeName } = req.query;
    const isManager = isAttendanceManager(req.auth);

    let filters = { startDate, endDate };

    if (isManager) {
      // مدير: بحث اختياري باسم موظف، أو استهداف مستخدم محدد — بديلان
      // لا يُجمعان: التطبيق يرسل userId دائمًا (هوية العارض نفسه في
      // شاشة سجل الحضور)، فجمع الشرطين بـ AND في الاستعلام كان يقيّد
      // بحث الاسم بكود بصمة العارض ويُرجع صفر صفوف عند بحث المدير
      // عن أي موظف آخر. البحث بالاسم إذن مقدَّم على الاستهداف.
      if (employeeName) {
        filters.employeeName = employeeName;
      } else if (req.query.userId) {
        const targetUserId = resolveTargetUserId(req, req.query.userId);
        if (targetUserId == null) {
          return errorResponse(res, 'غير مصرح لك بعرض تقرير مستخدم آخر', 403);
        }
        const target = await attendanceQueries.getEmployeeIdentityByUserId(targetUserId);
        if (!target) return res.json([]);
        filters.employeeId = target.EmployeeID;
      }
    } else {
      // موظف عادي: بياناته هو بمعرفه إجباريًا من التوكن
      const own = await attendanceQueries.getEmployeeIdentityByUserId(req.auth.userId);
      if (!own) return res.json([]);
      filters.employeeId = own.EmployeeID;
    }

    const data = await attendanceQueries.getAdvancedReport(filters);

    return res.json(data);

  } catch (err) {
    console.error('Report Error:', err);
    return errorResponse(res, 'فشل جلب التقرير', 500);
  }
}

// ══════════════════════════════════════════════════════════════
// سجلات البصمة الخام + الحضور اليدوي اليومي
// ══════════════════════════════════════════════════════════════
async function getRawLogs(req, res) {
  try {
    if (!attendancePolicy.canViewRawLogs(req.auth)) {
      return errorResponse(res, 'غير مصرح لك بعرض سجلات البصمة', 403);
    }
    let pageNumber = parseInt(req.query.pageNumber, 10);
    if (!Number.isFinite(pageNumber) || pageNumber < 1) pageNumber = 1;
    let pageSize = parseInt(req.query.pageSize, 10);
    if (!Number.isFinite(pageSize)) pageSize = 50;
    pageSize = Math.min(Math.max(pageSize, 1), 100);
    const biometricCodeRaw = req.query.biometricCode != null && req.query.biometricCode !== ''
      ? parseInt(req.query.biometricCode, 10) : null;
    const { items, totalCount } = await attendanceQueries.getRawBiometricLogs({
      dateFrom: req.query.dateFrom || null,
      dateTo: req.query.dateTo || null,
      searchText: req.query.searchText || req.query.search || null,
      biometricCode: Number.isFinite(biometricCodeRaw) ? biometricCodeRaw : null,
      branchId: req.query.branchId || null,
      employeeId: req.query.employeeId || null,
      pageNumber,
      pageSize,
    });
    const todayCount = await attendanceQueries.countTodayRawLogs();
    const employeeCount = new Set(items.map((i) => (
      i.EmployeeID != null ? `e${i.EmployeeID}` : `b${i.BranchID ?? ''}|${i.BiometricCode}`
    ))).size;
    const totalPages = totalCount > 0 ? Math.ceil(totalCount / pageSize) : 0;
    return res.json({
      success: true,
      data: { items, totalCount, pageNumber, pageSize, totalPages, todayCount, employeeCount },
    });
  } catch (err) {
    return sendError(res, 'فشل تحميل سجلات البصمة', err);
  }
}

function requireManualWrite(req, res) {
  if (attendancePolicy.canManualWrite(req.auth)) return true;
  errorResponse(res, 'غير مصرح لك بكتابة الحضور اليدوي', 403);
  return false;
}

async function getManualRecord(req, res) {
  try {
    if (!requireManualWrite(req, res)) return;
    const employeeId = parseInt(req.query.employeeId, 10);
    const date = req.query.date || req.query.logDate;
    if (!employeeId || !date || !/^\d{4}-\d{2}-\d{2}$/.test(String(date))) {
      return errorResponse(res, 'معرف الموظف والتاريخ مطلوبان', 400);
    }
    const employee = await attendanceQueries.getManualEmployeeById(employeeId);
    if (!employee) return errorResponse(res, 'الموظف غير موجود.', 404);
    const { record, shift } = await attendanceQueries.getManualRecord(employeeId, String(date));
    return res.json({
      success: true,
      data: {
        employee: {
          EmployeeID: employee.EmployeeID,
          FullName: employee.FullName,
          Department: employee.Department,
          BiometricCode: employee.BioEmployeeID != null ? employee.BioEmployeeID : null,
          BranchID: employee.BranchID ?? null,
        },
        record: record || null,
        shift: {
          StartTime: shift?.StartTime || '08:00',
          EndTime: shift?.EndTime || '17:00',
        },
      },
    });
  } catch (err) {
    return sendError(res, 'فشل تحميل سجل الحضور اليدوي', err);
  }
}

async function getManualDay(req, res) {
  try {
    if (!requireManualWrite(req, res)) return;
    const date = req.query.date || req.query.logDate;
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(String(date))) {
      return errorResponse(res, 'التاريخ مطلوب بصيغة yyyy-MM-dd', 400);
    }
    const data = await attendanceQueries.getManualDayRecords(String(date));
    return res.json({ success: true, data });
  } catch (err) {
    return sendError(res, 'فشل تحميل حضور اليوم', err);
  }
}

async function createManualDaily(req, res) {
  try {
    if (!requireManualWrite(req, res)) return;
    const body = req.body || {};
    const employeeIdRaw = body.employeeId ?? body.EmployeeID;
    const biometricCodeRaw = body.biometricCode ?? body.BiometricCode;
    const logDate = body.logDate ?? body.LogDate ?? body.date;
    const editReason = body.editReason ?? body.EditReason;
    if (!logDate || !/^\d{4}-\d{2}-\d{2}$/.test(String(logDate))) {
      return errorResponse(res, 'تاريخ الحضور مطلوب بصيغة yyyy-MM-dd', 400);
    }
    if (!editReason || !String(editReason).trim()) {
      return errorResponse(res, 'سبب الإدخال أو التعديل مطلوب', 400);
    }
    let employeeId = null;
    let biometricCode = null;
    if (employeeIdRaw != null && employeeIdRaw !== '') {
      const employee = await attendanceQueries.getManualEmployeeById(parseInt(employeeIdRaw, 10));
      if (!employee) return errorResponse(res, 'الموظف غير موجود.', 404);
      if (employee.BioEmployeeID == null) {
        return errorResponse(res, 'الموظف لا يملك كود بصمة، استخدم الحضور اليدوي الشهري للمعفيين', 400);
      }
      employeeId = employee.EmployeeID;
      biometricCode = employee.BioEmployeeID;
    } else {
      biometricCode = parseInt(biometricCodeRaw, 10);
      if (!biometricCode || biometricCode <= 0) {
        return errorResponse(res, 'كود البصمة مطلوب.', 400);
      }
    }
    const result = await attendanceQueries.upsertManualAttendance({
      employeeId,
      biometricCode,
      branchId: body.branchId ?? body.BranchID ?? null,
      logDate: String(logDate),
      timeIn: body.timeIn ?? body.TimeIn ?? null,
      timeOut: body.timeOut ?? body.TimeOut ?? null,
      status: body.status ?? body.Status ?? null,
      editReason: String(editReason).trim(),
      attendanceId: body.attendanceId ?? body.AttendanceID ?? null,
    }, req.auth.username);
    return res.json({
      success: true,
      message: result.isNew ? 'تم إنشاء سجل الحضور اليدوي بنجاح.' : 'تم تحديث سجل الحضور اليدوي بنجاح.',
      data: { attendanceId: result.attendanceId, record: result.record },
    });
  } catch (err) {
    return sendError(res, 'فشل حفظ الحضور اليدوي', err);
  }
}

async function updateManualDaily(req, res) {
  try {
    if (!requireManualWrite(req, res)) return;
    const body = req.body || {};
    const editReason = body.editReason ?? body.EditReason;
    if (!editReason || !String(editReason).trim()) {
      return errorResponse(res, 'سبب الإدخال أو التعديل مطلوب', 400);
    }
    const id = parseInt(req.params.id, 10);
    const record = await attendanceQueries.updateManualAttendance(id, {
      timeIn: body.timeIn ?? body.TimeIn ?? null,
      timeOut: body.timeOut ?? body.TimeOut ?? null,
      status: body.status ?? body.Status ?? null,
      editReason: String(editReason).trim(),
    }, req.auth.username);
    return res.json({
      success: true,
      message: 'تم تعديل سجل الحضور بنجاح.',
      data: { attendanceId: id, record },
    });
  } catch (err) {
    return sendError(res, 'فشل تعديل سجل الحضور', err);
  }
}

async function deleteManualDaily(req, res) {
  try {
    if (!requireManualWrite(req, res)) return;
    const id = parseInt(req.params.id, 10);
    await attendanceQueries.deleteManualAttendance(id, req.auth.username);
    return res.json({ success: true, message: 'تم حذف سجل الحضور بنجاح.' });
  } catch (err) {
    return sendError(res, 'فشل حذف سجل الحضور', err);
  }
}

// ══════════════════════════════════════════════════════════════
// Module K — معالجة البصمة والتقرير الشهري و«حضوري/إعفاءاتي»
// بوابات المسارات في attendance.routes.js؛ الهوية من التوكن.
// ══════════════════════════════════════════════════════════════

function validMonthParam(month) {
  return typeof month === 'string' && /^\d{4}-\d{2}$/.test(month);
}

function boolParam(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  return value === true || value === 'true' || value === '1' || value === 1;
}

// استيراد ملف بصمة — POST /api/attendance/biometric/import
// multipart: file + branchId (فرع الجهاز) + specificBiometricCode?
// أو specificEmployeeId? + processAfterImport + generateDailyCoverage
// (افتراضا الويب: معالجة نعم، تغطية لا). بلا فرع لا يُربط إلا كود
// وحيد في كل الفروع، والمكرر يبقى غير مرتبط لمراجعته.
async function importBiometric(req, res) {
  try {
    if (!req.file) return errorResponse(res, 'اختر ملف البصمة أولًا', 400);
    const specific = req.body?.specificBiometricCode
      ? parseInt(req.body.specificBiometricCode, 10) : null;
    const branchRaw = req.body?.branchId ?? req.body?.BranchID;
    const branchId = branchRaw != null && branchRaw !== ''
      ? parseInt(branchRaw, 10) : null;
    const specificEmployeeRaw = req.body?.specificEmployeeId ?? req.body?.employeeId;
    const specificEmployeeId = specificEmployeeRaw != null && specificEmployeeRaw !== ''
      ? parseInt(specificEmployeeRaw, 10) : null;
    const result = await biometricQueries.importBiometricFile({
      buffer: req.file.buffer,
      fileName: req.file.originalname,
      branchId: Number.isInteger(branchId) && branchId > 0 ? branchId : null,
      specificEmployeeId: Number.isInteger(specificEmployeeId) && specificEmployeeId > 0
        ? specificEmployeeId : null,
      specificBiometricCode: Number.isInteger(specific) && specific > 0 ? specific : null,
      processAfterImport: boolParam(req.body?.processAfterImport, true),
      generateDailyCoverage: boolParam(req.body?.generateDailyCoverage, false),
      username: req.auth.username,
    });
    return res.json({
      success: true,
      message: result.importedCount > 0
        ? `تم استيراد ${result.importedCount} سجل بصمة بنجاح`
        : 'لم يتم استيراد سجلات جديدة',
      data: result,
    });
  } catch (err) {
    return sendError(res, 'فشل استيراد ملف البصمة', err);
  }
}

// قالب الاستيراد — GET /api/attendance/biometric/template
async function biometricTemplate(req, res) {
  const today = biometricQueries.todayCairo().replace(/-/g, '/');
  const buffer = buildXlsx([
    ['BiometricCode', 'LogDate', 'LogTime'],
    [101, today, '08:55:00'],
    [101, today, '17:04:00'],
  ], { sheetName: 'BiometricImport' });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="biometric_import_template.xlsx"');
  return res.send(buffer);
}

// معاينة معالجة — POST /api/attendance/biometric/preview {from,to,employeeId?}
async function previewBiometricProcess(req, res) {
  try {
    const { from, to, employeeId } = req.body || {};
    const preview = await biometricQueries.previewProcess({
      from, to,
      employeeId: employeeId ? parseInt(employeeId, 10) : null,
    });
    return res.json({ success: preview.ok, message: preview.message, data: preview });
  } catch (err) {
    return sendError(res, 'فشل معاينة المعالجة', err);
  }
}

// تشغيل معالجة فترة — POST /api/attendance/biometric/process
// {from,to,employeeId?,includeManual?,payrollConfirmed?}
async function processBiometric(req, res) {
  try {
    const { from, to, employeeId } = req.body || {};
    const result = await biometricQueries.processRange({
      from, to,
      employeeId: employeeId ? parseInt(employeeId, 10) : null,
      includeManual: boolParam(req.body?.includeManual, false),
      payrollConfirmed: boolParam(req.body?.payrollConfirmed, false),
      username: req.auth.username,
    });
    return res.json({ success: result.success, message: result.message, data: result });
  } catch (err) {
    return sendError(res, 'فشلت معالجة البصمة', err);
  }
}

// التقرير الشهري للحضور — GET /api/attendance/monthly-report
// ?month=YYYY-MM&department=&branchId=
async function getMonthlyReport(req, res) {
  try {
    const month = req.query.month || biometricQueries.todayCairo().slice(0, 7);
    if (!validMonthParam(month)) return errorResponse(res, 'الشهر مطلوب بصيغة YYYY-MM', 400);
    const report = await biometricQueries.getMonthlyAttendanceReport({
      month,
      department: req.query.department || null,
      branchId: req.query.branchId,
    });
    return res.json({ success: true, data: report });
  } catch (err) {
    return sendError(res, 'فشل تحميل تقرير الحضور الشهري', err);
  }
}

// تصدير التقرير الشهري Excel — أعمدة ExportReportToExcelAsync
async function exportMonthlyReport(req, res) {
  try {
    const month = req.query.month || biometricQueries.todayCairo().slice(0, 7);
    if (!validMonthParam(month)) return errorResponse(res, 'الشهر مطلوب بصيغة YYYY-MM', 400);
    const report = await biometricQueries.getMonthlyAttendanceReport({
      month,
      department: req.query.department || null,
      branchId: req.query.branchId,
    });
    const headers = ['م', 'الموظف', 'القسم', 'أيام العمل', 'حضور', 'غياب', 'تأخير', 'خروج مبكر', 'الساعات', 'نسبة الحضور', 'دقائق التأخير', 'الجزاءات'];
    const body = report.rows.map((r, i) => [
      i + 1, r.EmployeeName, r.Department || '', r.WorkingDays, r.PresentDays,
      r.AbsentDays, r.LateDays, r.EarlyLeaveDays, r.TotalHours,
      `${r.AttendancePercentage}%`, r.TotalLateMinutes, r.TotalPenaltyHours,
    ]);
    const totalRow = new Array(headers.length).fill('');
    totalRow[0] = 'الإجمالي';
    totalRow[4] = report.totals.presentDays;
    totalRow[5] = report.totals.absentDays;
    totalRow[10] = report.totals.lateMinutes;
    const buffer = buildXlsx([headers, ...body, totalRow], {
      sheetName: 'تقرير الحضور',
      title: `تقرير الحضور والانصراف من ${report.from.replace(/-/g, '/')} إلى ${report.to.replace(/-/g, '/')}`,
    });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="attendance-${month}.xlsx"`);
    return res.send(buffer);
  } catch (err) {
    return sendError(res, 'فشل تصدير تقرير الحضور', err);
  }
}

async function resolveOwnEmployeeId(req) {
  if (Number(req.auth?.employeeId) > 0) return Number(req.auth.employeeId);
  const own = await attendanceQueries.getOwnEmployeeForUser(req.auth.userId);
  return own?.EmployeeID || null;
}

// «حضوري» — GET /api/attendance/my?month=YYYY-MM (الذات فقط)
async function getMyAttendance(req, res) {
  try {
    const employeeId = await resolveOwnEmployeeId(req);
    if (!employeeId) return errorResponse(res, 'لا يوجد موظف مرتبط بحسابك.', 404);
    const month = req.query.month || biometricQueries.todayCairo().slice(0, 7);
    if (!validMonthParam(month)) return errorResponse(res, 'الشهر مطلوب بصيغة YYYY-MM', 400);
    const data = await biometricQueries.getMyAttendance(employeeId, month);
    return res.json({ success: true, data });
  } catch (err) {
    return sendError(res, 'فشل تحميل حضوري', err);
  }
}

// «إعفاءاتي» — GET /api/attendance/my-exemptions?status=
async function getMyExemptions(req, res) {
  try {
    const employeeId = await resolveOwnEmployeeId(req);
    if (!employeeId) return errorResponse(res, 'لا يوجد موظف مرتبط بحسابك.', 404);
    const data = await biometricQueries.getMyExemptions(employeeId, {
      status: req.query.status || null,
    });
    return res.json({ success: true, data });
  } catch (err) {
    return sendError(res, 'فشل تحميل طلباتي', err);
  }
}

module.exports = {
  checkIn,
  checkOut,
  getStatus,
  getByEmployee,
  getByDate,
  getMonthlySummary,
  getBiometricLogs,
  getExemptions,
  createExemption,
  updateExemption,
  approveExemption,
  rejectExemption,
  getCalendar,
  getExemptionsList,
  removeExemption,
  getStatistics,
  getReport,
  getManualAttendance,
  saveManualAttendance,
  getRawLogs,
  getManualRecord,
  getManualDay,
  createManualDaily,
  updateManualDaily,
  deleteManualDaily,
  importBiometric,
  biometricTemplate,
  previewBiometricProcess,
  processBiometric,
  getMonthlyReport,
  exportMonthlyReport,
  getMyAttendance,
  getMyExemptions
};