// اختبارات Module J — منطق نقي بلا قاعدة بيانات حية:
// تعريفات المراحل، حسابات التقارير الاثني عشر، الفترة السابقة،
// عدّادات التقويم، إحصاءات ملف العميل وخطه الزمني، وبوابات
// الصلاحيات مرآة CrmSecurity في بلازور (301b3e9).
// التشغيل: node --test modules/crm-reports/crm-reports.test.js

const { test } = require('node:test');
const assert = require('node:assert/strict');

const logic = require('./crm-reports.logic');
const policy = require('../../shared/authorization.policy');

const auth = (role, claims = []) => ({
  userId: 5, username: 'tester', role, employeeId: 9,
  claims: new Set(claims), permissions: {},
});

const opp = (overrides = {}) => ({
  opportunityId: 1,
  clientName: 'عميل',
  employeeId: 9,
  employeeName: 'موظف',
  stageId: 1,
  stageName: 'جديدة',
  stageColor: '#111',
  stageOrder: 1,
  sourceName: 'فيسبوك',
  expectedValue: 1000,
  createdAt: '2026-12-10T10:00:00',
  lastContactDate: '2026-12-20T10:00:00',
  nextFollowUpDate: null,
  daysSinceFirstContact: 10,
  ...overrides,
});

const kpiValue = (result, label) => result.kpis.find((k) => k.label === label)?.value;

test('اثنا عشر تقريرًا بمفاتيح فهرس الويب', () => {
  assert.equal(logic.REPORTS.length, 12);
  assert.deepEqual(logic.REPORTS.map((r) => r.key), [
    'dashboard', 'pipeline', 'revenue', 'win-rate', 'employee-performance',
    'overdue-followups', 'contact-methods', 'lost-reasons', 'source-roi',
    'lead-conversion', 'daily-activity', 'stale-deals',
  ]);
  for (const report of logic.REPORTS) {
    assert.equal(typeof logic.builders[report.key], 'function', report.key);
  }
});

test('تعريفات المراحل: فوز 3 وخسارة 4/5 ومفتوحة غيرها', () => {
  assert.equal(logic.isWon(3), true);
  assert.equal(logic.isLost(4), true);
  assert.equal(logic.isLost(5), true);
  assert.equal(logic.isOpen(1), true);
  assert.equal(logic.isOpen(3), false);
  assert.equal(logic.isOpen(5), false);
});

test('الفترة السابقة مساوية في الطول وتنتهي قبل البداية بيوم', () => {
  const prev = logic.previousRange(new Date(2026, 11, 1), new Date(2026, 11, 31));
  assert.equal(prev.to.getDate(), 30);
  assert.equal(prev.to.getMonth(), 10);
  assert.equal(prev.from.getMonth(), 9);
  assert.equal(prev.from.getDate(), 31);
});

test('الافتراضيات: 12 شهرًا للتقارير و6 للوحة و7 أيام للنشاط', () => {
  const today = new Date(2026, 11, 22);
  const pipeline = logic.defaultRange(logic.reportByKey('pipeline'), today);
  assert.equal(pipeline.from.getFullYear(), 2026);
  assert.equal(pipeline.from.getMonth(), 0);
  assert.equal(pipeline.from.getDate(), 1);
  const dashboard = logic.defaultRange(logic.reportByKey('dashboard'), today);
  assert.equal(dashboard.from.getMonth(), 6);
  const daily = logic.defaultRange(logic.reportByKey('daily-activity'), today);
  assert.equal(daily.from.getDate(), 15);
  assert.equal(logic.defaultRange(logic.reportByKey('stale-deals'), today).from, null);
});

test('خط الأنابيب: عدّادات وقيم ومعدل إغلاق وفترة سابقة', () => {
  const rows = [
    opp({ opportunityId: 1, stageId: 3, expectedValue: 5000 }),
    opp({ opportunityId: 2, stageId: 1, expectedValue: 2000 }),
    opp({ opportunityId: 3, stageId: 4, expectedValue: 1000 }),
    opp({ opportunityId: 4, stageId: 2, expectedValue: 3000 }),
  ];
  const result = logic.builders.pipeline(rows, [opp({ stageId: 3, expectedValue: 1000 })]);
  assert.equal(kpiValue(result, 'إجمالي الفرص'), 4);
  assert.equal(kpiValue(result, 'فرص مفتوحة'), 2);
  assert.equal(kpiValue(result, 'قيمة خط الأنابيب المفتوح'), 5000);
  assert.equal(kpiValue(result, 'معدل الإغلاق'), 25);
  const total = result.kpis.find((k) => k.label === 'إجمالي الفرص');
  assert.equal(total.previous, 1);
});

test('الإيرادات: الفعلية قيمة الفوز فقط ونسبة التحقيق', () => {
  const rows = [
    opp({ stageId: 3, expectedValue: 4000 }),
    opp({ stageId: 1, expectedValue: 6000 }),
  ];
  const result = logic.builders.revenue(rows, null);
  assert.equal(kpiValue(result, 'الإيرادات المتوقعة'), 10000);
  assert.equal(kpiValue(result, 'الإيرادات الفعلية'), 4000);
  assert.equal(kpiValue(result, 'الفجوة'), -6000);
  assert.equal(kpiValue(result, 'نسبة التحقيق'), 40);
});

test('معدل الإغلاق وأسباب الخسارة والمصادر', () => {
  const rows = [
    opp({ opportunityId: 1, stageId: 3, sourceName: 'فيسبوك', expectedValue: 9000 }),
    opp({ opportunityId: 2, stageId: 4, sourceName: 'فيسبوك', lostReasonName: 'السعر', expectedValue: 3000 }),
    opp({ opportunityId: 3, stageId: 5, sourceName: 'معرض', lostReasonName: 'السعر', expectedValue: 1000 }),
    opp({ opportunityId: 4, stageId: 1, sourceName: 'معرض', expectedValue: 2000 }),
  ];
  const win = logic.builders['win-rate'](rows, null);
  assert.equal(kpiValue(win, 'معدل الإغلاق'), 25);
  assert.equal(kpiValue(win, 'مفتوحة'), 1);

  const lost = logic.builders['lost-reasons'](rows, null);
  assert.equal(kpiValue(lost, 'فرص خاسرة'), 2);
  assert.equal(kpiValue(lost, 'معدل الخسارة'), 50);
  assert.equal(lost.sections[0].rows[0].label, 'السعر');
  assert.equal(lost.sections[0].rows[0].count, 2);

  const source = logic.builders['source-roi'](rows, null);
  assert.equal(kpiValue(source, 'مصادر نشطة'), 2);
  assert.equal(source.sections[0].rows[0].label, 'فيسبوك');
  assert.equal(source.sections[0].rows[0].revenueShare, 100);
});

test('أداء الموظفين: تفاعلات وإيرادات ودورة بيع', () => {
  const rows = [
    opp({ opportunityId: 1, stageId: 3, expectedValue: 8000, interactionCount: 5, daysSinceFirstContact: 20 }),
    opp({ opportunityId: 2, stageId: 1, expectedValue: 2000, interactionCount: 3 }),
    opp({ opportunityId: 3, employeeId: 10, employeeName: 'آخر', stageId: 3, expectedValue: 2000, interactionCount: 2, daysSinceFirstContact: 10 }),
  ];
  const result = logic.builders['employee-performance'](rows, null);
  assert.equal(kpiValue(result, 'موظفون نشطون'), 2);
  assert.equal(kpiValue(result, 'إجمالي التفاعلات'), 10);
  assert.equal(kpiValue(result, 'إيرادات الفريق'), 10000);
  assert.equal(kpiValue(result, 'متوسط دورة البيع (يوم)'), 15);
});

test('طرق التواصل: فرص فريدة لا أحداث مكررة', () => {
  const events = [
    { opportunityId: 1, methodId: 1, methodName: 'مكالمة', stageId: 3, expectedValue: 5000, interactionDate: '2026-12-01' },
    { opportunityId: 1, methodId: 1, methodName: 'مكالمة', stageId: 3, expectedValue: 5000, interactionDate: '2026-12-02' },
    { opportunityId: 2, methodId: 2, methodName: 'واتساب', stageId: 1, expectedValue: 3000, interactionDate: '2026-12-03' },
  ];
  const result = logic.builders['contact-methods'](events, null);
  assert.equal(kpiValue(result, 'إجمالي التفاعلات'), 3);
  assert.equal(kpiValue(result, 'فرص تم التواصل معها'), 2);
  assert.equal(kpiValue(result, 'إيراداتها'), 5000);
  assert.equal(kpiValue(result, 'متوسط التفاعلات لكل فرصة'), 1.5);
});

test('تحويل الليدات: أعلام القمع ونسبه', () => {
  const rows = [
    { leadId: 1, createdAt: '2026-12-01', isConverted: true, isQuoted: true, isInvoiced: true, isWon: true, isOpen: false, isLost: false, expectedValue: 5000, quotationValue: 5000, invoiceValue: 5000 },
    { leadId: 2, createdAt: '2026-12-02', isConverted: true, isQuoted: true, isRejectedAfterQuote: true, isWon: false, isOpen: true, isLost: false, expectedValue: 3000, quotationValue: 3000, invoiceValue: 0 },
    { leadId: 3, createdAt: '2026-12-03', isConverted: false, isQuoted: false, isInvoiced: false, isWon: false, isOpen: false, isLost: false, expectedValue: 0, quotationValue: 0, invoiceValue: 0 },
    { leadId: 4, createdAt: '2026-12-04', isConverted: true, isQuoted: false, isInvoiced: false, isWon: false, isOpen: false, isLost: true, expectedValue: 1000, quotationValue: 0, invoiceValue: 0 },
  ];
  const result = logic.builders['lead-conversion'](rows, null);
  assert.equal(kpiValue(result, 'إجمالي العملاء المحتملين'), 4);
  assert.equal(kpiValue(result, 'نسبة التحويل'), 75);
  assert.equal(kpiValue(result, 'نسبة البيع'), 25);
  assert.equal(result.sections[0].rows[1].count, 3);
});

test('النشاط اليومي: أيام فارغة محسوبة وأسبوع يبدأ السبت', () => {
  const snapshot = {
    opportunities: [opp({ stageId: 3, createdAt: '2026-12-21T09:00:00' })],
    interactions: [
      { opportunityId: 1, interactionDate: '2026-12-21T10:00:00', clientName: 'عميل' },
      { opportunityId: 1, interactionDate: '2026-12-21T11:00:00', clientName: 'عميل' },
    ],
    tasks: [{ dueDate: '2026-12-22T09:00:00' }],
    leads: [],
  };
  const result = logic.builders['daily-activity'](snapshot, null, {
    from: new Date(2026, 11, 20), to: new Date(2026, 11, 22),
  });
  assert.equal(kpiValue(result, 'تفاعلات الفترة'), 2);
  assert.equal(result.sections[0].rows.length, 3);
  assert.equal(result.sections[0].rows[0].count, 0);
  assert.equal(result.busiestDay.interactions, 2);
});

test('لوحة CRM: متأخرات وركود 14 يومًا', () => {
  const today = new Date(2026, 11, 22);
  const snapshot = {
    opportunities: [
      opp({ opportunityId: 1, stageId: 3, expectedValue: 7000 }),
      opp({ opportunityId: 2, stageId: 1, nextFollowUpDate: '2026-12-20', lastContactDate: '2026-12-01' }),
      opp({ opportunityId: 3, stageId: 1, lastContactDate: null }),
    ],
    interactions: [{ opportunityId: 1 }],
    tasks: [],
    leads: [{ convertedOpportunityId: 1 }, { convertedOpportunityId: null }],
  };
  const result = logic.builders.dashboard(snapshot, null, today);
  assert.equal(kpiValue(result, 'إيرادات الفترة'), 7000);
  assert.equal(kpiValue(result, 'متابعات متأخرة'), 1);
  assert.equal(kpiValue(result, 'فرص راكدة (14 يومًا)'), 2);
  assert.equal(kpiValue(result, 'تم تحويلهم إلى فرص'), 1);
});

test('المتأخرات والركود: حدود وحرجة وبلا موعد/تواصل', () => {
  const asOf = new Date(2026, 11, 22);
  const rows = [
    opp({ opportunityId: 1, nextFollowUpDate: '2026-12-10', lastContactDate: '2026-11-01', expectedValue: 4000 }),
    opp({ opportunityId: 2, nextFollowUpDate: '2026-12-21', lastContactDate: '2026-12-20', expectedValue: 1000 }),
    opp({ opportunityId: 3, nextFollowUpDate: null, lastContactDate: null, expectedValue: 2000 }),
    opp({ opportunityId: 4, nextFollowUpDate: '2026-12-25', lastContactDate: '2026-12-21', expectedValue: 500 }),
  ];
  const overdue = logic.builders['overdue-followups'](rows, { asOf, minDays: 1 });
  assert.equal(kpiValue(overdue, 'متابعات متأخرة'), 2);
  assert.equal(kpiValue(overdue, 'حرجة (أكثر من 7 أيام)'), 1);
  assert.equal(kpiValue(overdue, 'بلا موعد متابعة قادم'), 1);
  assert.equal(overdue.details[0].daysOverdue, 12);

  const stale = logic.builders['stale-deals'](rows, { asOf, minDays: 7 });
  assert.equal(kpiValue(stale, 'فرص راكدة'), 1);
  assert.equal(kpiValue(stale, 'حرجة (أكثر من 30 يومًا)'), 1);
  assert.equal(kpiValue(stale, 'بلا أي تواصل مسجل'), 1);
});

test('التقويم: عدّادات الشهر والتقدم وتجميع الأيام', () => {
  const events = [
    { taskId: 1, isLeadTask: false, date: '2026-12-22', status: 'Pending' },
    { taskId: 2, isLeadTask: true, date: '2026-12-22', status: 'Pending' },
    { taskId: 3, isLeadTask: false, date: '2026-12-10', status: 'Completed' },
    { taskId: 4, isLeadTask: false, date: '2026-12-11', status: 'Cancelled' },
    { taskId: 5, isLeadTask: false, date: '2027-01-05', status: 'Pending' },
  ];
  const result = logic.buildCalendar(events, {
    monthStart: new Date(2026, 11, 1),
    today: new Date(2026, 11, 22),
  });
  assert.equal(result.counters.clientTasks, 1);
  assert.equal(result.counters.leadTasks, 1);
  assert.equal(result.counters.todayTasks, 2);
  assert.equal(result.counters.completedMonthTasks, 1);
  assert.equal(result.counters.totalMonthTasks, 3);
  assert.equal(result.counters.progressPercent, 33);
  assert.equal(result.days.length, 1);
  assert.equal(result.days[0].events.length, 2);
});

test('ملف العميل: إحصاءات وخط زمني مرتب تنازليًا', () => {
  const sections = {
    opportunities: [
      { opportunityId: 1, stageName: 'Won', stageNameAr: 'تم البيع', expectedValue: 9000, createdAt: '2026-12-01', interestedProduct: 'غرفة نوم' },
      { opportunityId: 2, stageName: 'New', stageNameAr: 'جديدة', expectedValue: 4000, createdAt: '2026-12-05' },
    ],
    interactions: [
      { opportunityId: 2, interactionDate: '2026-12-20', employeeName: 'موظف', summary: 'اتصال', nextFollowUpDate: '2099-01-01' },
    ],
    tasks: [
      { opportunityId: 2, dueDate: '2026-12-25', status: 'Pending', taskDescription: 'متابعة', assignedToName: 'موظف' },
    ],
    invoices: [
      { transactionId: 7, transactionDate: '2026-12-10', grandTotal: 9000, paidAmount: 4000, invoiceStatus: 'PartiallyPaid' },
    ],
    quotations: [],
  };
  const stats = logic.buildClientFileStats(sections);
  assert.equal(stats.wonCount, 1);
  assert.equal(stats.winRate, 50);
  assert.equal(stats.pipelineValue, 4000);
  assert.equal(stats.totalRemaining, 5000);
  const timeline = logic.buildClientTimeline(sections);
  assert.equal(timeline[0].type, 'Task');
  assert.equal(timeline.length, 5);
});

test('توحيد البحث العربي والهاتف', () => {
  assert.equal(logic.normalizeArabic('أحمد'), 'احمد');
  assert.equal(logic.normalizeArabic('فاطمة'), 'فاطمه');
  assert.equal(logic.phoneDigits('٠١٠٠-123'), '0100123');
});

test('بوابات التقارير: مدراء الليدز وصلاحية اللوحة فقط', () => {
  assert.equal(policy.crm.reports.canView(auth('Admin')), true);
  assert.equal(policy.crm.reports.canView(auth('SalesManager')), true);
  assert.equal(policy.crm.reports.canView(auth('SocialManager')), true);
  assert.equal(policy.crm.reports.canView(auth('AccountManager')), true);
  assert.equal(policy.crm.reports.canView(auth('Sales', ['frmCRM_Dashboard:View'])), true);
  assert.equal(policy.crm.reports.canView(auth('Sales', ['frmCrmDashboard:View'])), true);
  assert.equal(policy.crm.reports.canView(auth('Sales')), false);
  assert.equal(policy.crm.reports.canView(auth('factory')), false);
});

test('بوابات سجل التواصلات وملف العميل والتقويم والتكلفة', () => {
  assert.equal(policy.crm.interactions.canViewLog(auth('SalesManager')), true);
  assert.equal(policy.crm.interactions.canViewLog(auth('Sales', ['frmInteractionsLog:View'])), true);
  assert.equal(policy.crm.interactions.canViewLog(auth('B2B')), true);
  assert.equal(policy.crm.interactions.canViewLog(auth('Sales')), false);
  assert.equal(policy.crm.interactions.canExportLog(auth('Sales', ['frmInteractions:Export'])), true);
  assert.equal(policy.crm.interactions.canExportLog(auth('SalesManager')), false);

  assert.equal(policy.crm.clientFile.canView(auth('Sales', ['frmClientCard:View'])), true);
  assert.equal(policy.crm.clientFile.canView(auth('Sales', ['frm_PartiesList:View'])), true);
  assert.equal(policy.crm.clientFile.canView(auth('Sales')), false);
  assert.equal(policy.crm.clientFile.canViewInvoices(auth('Sales', ['frm_PartiesInvoices:View'])), true);
  assert.equal(policy.crm.clientFile.canViewCost(auth('factory')), true);
  assert.equal(policy.crm.clientFile.canViewCost(auth('Accountant')), true);
  assert.equal(policy.crm.clientFile.canViewCost(auth('Sales')), false);

  assert.equal(policy.crm.calendar.canPickEmployee(auth('SalesManager')), true);
  assert.equal(policy.crm.calendar.canPickEmployee(auth('GeneralManager')), false);
  assert.equal(policy.crm.b2b.canViewAll(auth('AccountManager')), true);
  assert.equal(policy.crm.b2b.isSpecialist(auth('B2B')), true);
});
