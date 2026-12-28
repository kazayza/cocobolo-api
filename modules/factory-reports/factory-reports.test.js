// ============================================================
// MODULE I — اختبارات مركز تقارير المصنع ولوحة متابعة التصنيع
// وإدارة المراحل: بوابات وحجب مبالغ وحسابات، بلا قاعدة بيانات
// وبلا تشغيل إنتاج.
// ============================================================

const test = require('node:test');
const assert = require('node:assert/strict');

const policy = require('../../shared/authorization.policy');
const logic = require('./factory-reports.logic');

const TODAY = new Date('2026-12-22T00:00:00Z');
const auth = (role, claims = []) => ({
  role, claims: new Set(claims),
});
const F = policy.factoryReports;

test('بوابة تشغيلية: صلاحية الشاشة وحدها تفتح التقارير التشغيلية فقط', () => {
  const user = auth('DesignEngineer', ['frm_FactoryReports:View']);
  assert.equal(F.canOperational(user), true);
  assert.equal(F.canEnter(user), true);
  assert.equal(F.canProfitability(user), false);
  assert.equal(F.canViewMaterials(user), false);
  assert.equal(F.canMaintenance(user), false);
  assert.equal(F.canViewProductionDashboard(user), false);
  assert.equal(F.canManageStages(user), false);
});

test('المبيعات: تشغيلي وصيانة بلا تكلفة ولا خامات ولا ربحية', () => {
  const sales = auth('Sales');
  assert.equal(F.canOperational(sales), true);
  assert.equal(F.canMaintenance(sales), true);
  assert.equal(F.canMaintenanceCost(sales), false);
  assert.equal(F.canPenaltyDetail(sales), false);
  assert.equal(F.canViewMaterials(sales), false);
  assert.equal(F.canSeeMaterialPrices(sales), false);
  assert.equal(F.canProfitability(sales), false);
});

test('المصنع: تشغيلي وخامات كميات فقط، لا أسعار ولا ربحية ولا صيانة', () => {
  const factory = auth('factory');
  assert.equal(F.canOperational(factory), true);
  assert.equal(F.canViewMaterials(factory), true);
  assert.equal(F.canSeeMaterialPrices(factory), false);
  assert.equal(F.canProfitability(factory), false);
  assert.equal(F.canMaintenance(factory), false);
  assert.equal(F.canViewProductionDashboard(factory), true);
});

test('أمين مخزن الخامات والمحاسب: خامات فقط، والأسعار للمحاسب', () => {
  const keeper = auth('MaterialStorekeeper');
  assert.equal(F.canEnter(keeper), true);
  assert.equal(F.canOperational(keeper), false);
  assert.equal(F.canViewMaterials(keeper), true);
  assert.equal(F.canSeeMaterialPrices(keeper), false);

  const accountant = auth('Account');
  assert.equal(F.canEnter(accountant), true);
  assert.equal(F.canOperational(accountant), false);
  assert.equal(F.canViewMaterials(accountant), true);
  assert.equal(F.canSeeMaterialPrices(accountant), true);
  assert.equal(F.canProfitability(accountant), false);
  assert.equal(F.canMaintenance(accountant), false);
});

test('مدير الموارد البشرية: صيانة وجزاءات بلا تكلفة ولا تشغيلي', () => {
  const hr = auth('HrManager');
  assert.equal(F.canEnter(hr), true);
  assert.equal(F.canMaintenance(hr), true);
  assert.equal(F.canPenaltyDetail(hr), true);
  assert.equal(F.canMaintenanceCost(hr), false);
  assert.equal(F.canOperational(hr), false);
  assert.equal(F.canProfitability(hr), false);
});

test('مديرا الإنتاج والمصنع: تكلفة صيانة، لكن تقرير الخامات ليس لهما', () => {
  for (const role of ['ProductionManager', 'FactoryManager']) {
    assert.equal(F.canMaintenanceCost(auth(role)), true, role);
    assert.equal(F.canViewMaterials(auth(role)), false, role);
    assert.equal(F.canProfitability(auth(role)), false, role);
    assert.equal(F.canViewProductionDashboard(auth(role)), true, role);
  }
});

test('الربحية للأدمن ومدير الحسابات فقط', () => {
  assert.equal(F.canProfitability(auth('Admin')), true);
  assert.equal(F.canProfitability(auth('AccountManager')), true);
  assert.equal(F.canProfitability(auth('GeneralManager')), false);
  assert.equal(F.canProfitability(auth('factory')), false);
});

test('لوحة التصنيع لطاقم المصنع أو صلاحية خطط الإنتاج، وإدارة المراحل للأدمن', () => {
  assert.equal(F.canViewProductionDashboard(auth('ProductionOfficer')), true);
  assert.equal(
    F.canViewProductionDashboard(auth('HrManager', ['frm_ProductionPlans:View'])),
    true,
  );
  assert.equal(F.canViewProductionDashboard(auth('Sales')), false);
  assert.equal(F.canManageStages(auth('Admin')), true);
  assert.equal(F.canManageStages(auth('ProductionManager')), false);
  assert.equal(F.canEnter(auth('DesignEngineer')), false);
});

// ─── بيانات نموذجية ──────────────────────────────────────────
function sampleData() {
  const stage = (over) => ({
    stageId: 1, planId: 10, stageName: 'نجارة', stageKind: null,
    sortOrder: 1, status: 'Started', qualityStatus: 'Pending',
    durationDays: 5, plannedStart: '2026-12-15', plannedEnd: '2026-12-19',
    actualStart: '2026-12-15', actualEnd: null,
    workerName: 'عامل النجارة', qualityUserName: 'مسؤول الجودة',
    note: null, productionApprovedAt: null, factoryApprovedAt: null,
    executionApprovedAt: null, ...over,
  });
  return {
    orders: [
      {
        executionOrderId: 7, transactionId: 100, status: 'Approved',
        dueDate: '2026-12-20', createdAt: '2026-12-01',
      },
      {
        executionOrderId: 8, transactionId: 101, status: 'Approved',
        dueDate: '2026-12-27', createdAt: '2026-12-10',
      },
    ],
    plans: [
      {
        planId: 10, executionOrderId: 7, status: 'Saved',
        createdAt: '2026-12-02', planKind: 'Production', maintenanceId: null,
      },
      {
        planId: 11, executionOrderId: 8, status: 'Saved',
        createdAt: '2026-12-11', planKind: 'Production', maintenanceId: null,
      },
      {
        planId: 19, executionOrderId: null, status: 'Saved',
        createdAt: '2026-12-15', planKind: 'Maintenance', maintenanceId: 2,
      },
    ],
    stages: [
      stage({}),
      stage({
        stageId: 2, stageName: 'دهانات', sortOrder: 2, status: 'Done',
        qualityStatus: 'Pending', plannedStart: '2026-12-20',
        plannedEnd: '2026-12-22', actualStart: '2026-12-20',
        actualEnd: '2026-12-21', workerName: 'عامل الدهانات',
      }),
      stage({
        stageId: 3, planId: 11, plannedStart: '2026-12-22',
        plannedEnd: '2026-12-26', actualStart: null, status: 'Pending',
      }),
      stage({
        stageId: 4, planId: 19, plannedStart: '2026-12-15',
        plannedEnd: '2026-12-17', actualStart: '2026-12-15',
        actualEnd: '2026-12-17', status: 'Done', qualityStatus: 'Approved',
        productionApprovedAt: '2026-12-17', factoryApprovedAt: '2026-12-17',
      }),
      stage({
        stageId: 5, planId: 19, stageName: 'دهانات', sortOrder: 2,
        plannedStart: '2026-12-19', plannedEnd: '2026-12-24',
        actualStart: '2026-12-19',
      }),
    ],
    invoices: [
      {
        transactionId: 100, partyId: 50, referenceNumber: 'INV-2026-00076',
        transactionDate: '2026-12-01', empId: 9, invoiceStatus: 'PartiallyPaid',
      },
      {
        transactionId: 101, partyId: 51, referenceNumber: 'INV-2026-00085',
        transactionDate: '2026-12-10', empId: 9, invoiceStatus: 'Open',
      },
    ],
    parties: { 50: 'عميل متأخر', 51: 'عميلة في الموعد', 52: 'عميل الصيانة' },
    employees: { 9: 'مندوب المبيعات', 12: 'المتسبب' },
    maintenanceOrders: { 2: { partyId: 52, dueDate: '2026-12-28' } },
    samples: [{
      orderId: 8, status: 'بانتظار قرار العميل', sentAt: '2026-12-18',
      dueAt: '2026-12-20', decidedAt: null, responsible: 'مهندس التنفيذ',
      late: true, penalty: 'جزاء المسؤول',
    }],
    excuses: [{ stageId: 1, note: 'نقص خشب', requestedAt: '2026-12-21' }],
    dateRequests: [{ stageId: 1, reason: 'سبب أقدم', requestedAt: '2026-12-20' }],
    stageMaxDays: { نجارة: 7, دهانات: null },
    maintenance: {
      items: [{
        maintenanceId: 2, transactionId: 100, partyId: 52, productId: 5,
        reasonClass: 'ManufacturingDefect', status: 'InProgress',
        source: 'Complaint', costBearer: 'Company', dueDate: '2026-12-28',
        repairCost: 4000, responsibleEmployeeId: 12, penaltyId: 3,
        penaltyDecision: 'Penalty', createdAt: '2026-12-15',
      }],
      costByItem: { 2: 4500 },
      penalties: {
        3: {
          employeeId: 12, penaltyType: 'Days', daysCount: 1,
          fixedAmount: null, computedAmount: 300, status: 'Pending',
          targetMonth: '2026-12', reason: 'عيب تصنيع في السرير',
          createdAt: '2026-12-16', approvedAt: null,
        },
      },
      tx: {
        100: {
          transactionId: 100, partyId: 50,
          referenceNumber: 'INV-2026-00076',
        },
      },
      products: { 5: 'سرير' },
      stageProgress: { 2: '1 من 2 منتهية' },
    },
    materials: {
      expected: [{
        requestId: 1, meetingId: 1, materialName: 'خشب زان', quantity: 10,
        unit: 'م³', ownerName: 'مسؤول النجارة', stageId: 1, materialId: 1,
        createdAt: '2026-12-03',
      }],
      issues: [{ issueId: 1, expectedRequestId: 1, quantity: 6 }],
      returns: [{ issueId: 1, quantity: 1 }],
      meetingOrder: { 1: 7 },
      materials: {
        1: { materialId: 1, name: 'خشب زان', unit: 'م³', minLevel: 2 },
      },
      stock: { 1: 1 },
      lastPrice: { 1: 9000 },
    },
    profit: {
      invoices: [{
        transactionId: 100, partyId: 50, referenceNumber: 'INV-2026-00076',
        transactionDate: '2026-12-01', netTotalAmount: 100000,
        totalAmount: 110000, empId: 9, invoiceStatus: 'PartiallyPaid',
      }],
      details: [{
        transactionId: 100, quantity: 2, pricingTier: 'Elite', notes: null,
        selectedAlternativeId: 4, productName: 'سرير',
        purchasePrice: 10000, purchasePriceCClass: 8000,
        purchasePriceElite: 12000, altC: 7000, altP: 9000, altE: null,
      }],
      maintenanceCost: { 100: 4500 },
      orderByTx: { 100: 7 },
    },
  };
}

const FILTER = {
  from: '2026-12-01', to: '2026-12-22', dept: null,
  responsible: null, status: null, search: null,
};
const report = (center, key) => center.reports.find((r) => r.key === key);

test('فلتر الفترة: افتراضي أول الشهر، والمقلوب يُبدَّل', () => {
  assert.deepEqual(logic.parseFilter({}, TODAY), {
    from: '2026-12-01', to: '2026-12-22', dept: null,
    responsible: null, status: null, search: null,
  });
  const swapped = logic.parseFilter({ from: '2026-12-20', to: '2026-12-10' }, TODAY);
  assert.equal(swapped.from, '2026-12-10');
  assert.equal(swapped.to, '2026-12-20');
});

test('بحث عربي مطبّع: همزات وتاء مربوطة وأرقام عربية', () => {
  assert.equal(logic.searchMatch('احمد', 'أحمد الشريف'), true);
  assert.equal(logic.searchMatch('عميله', 'عميلة'), true);
  assert.equal(logic.searchMatch('٠٠٧٦', 'INV-2026-00076'), true);
  assert.equal(logic.searchMatch('زبون', 'عميل'), false);
});

test('مركز الأدمن: سبعة تقارير ومؤشرات ولوحة كاملة', () => {
  const center = logic.buildCenter(auth('Admin'), sampleData(), FILTER, TODAY);
  assert.equal(center.showDashboard, true);
  assert.deepEqual(center.reports.map((r) => r.key), [
    'stages', 'delays', 'load', 'maintenance', 'materials', 'samples', 'profit',
  ]);
  assert.equal(center.latePlans, 1);
  assert.match(center.lateKpi.chip, /أقدمها 2/);
  assert.equal(center.pendingApprovals, 1);
  assert.equal(center.deliveriesThisWeek, 1);
  assert.equal(center.lateSamples, 1);
  assert.equal(center.pulse.length, 14);
  assert.ok(center.heat.length > 0);
  assert.ok(center.gantt.length > 0);
  assert.ok(center.decisions.length > 0 && center.decisions.length <= 3);
});

test('المبيعات في المركز: لا خامات ولا ربحية وتكلفة الصيانة محجوبة', () => {
  const center = logic.buildCenter(auth('Sales'), sampleData(), FILTER, TODAY);
  assert.deepEqual(center.reports.map((r) => r.key), [
    'stages', 'delays', 'load', 'maintenance', 'samples',
  ]);
  const maintenance = report(center, 'maintenance');
  assert.equal(maintenance.rows[0].cells[4], 'عيب تصنيع');
  assert.equal(maintenance.rows[0].cells[9], '2026/12/15');
  assert.equal(maintenance.rows[0].cells[11], 'محجوبة');
  assert.equal(maintenance.rows[0].cells[12], 'محجوب');
  assert.equal(maintenance.rows[0].cells[13], 'محجوب');
  assert.equal(maintenance.rows[0].cells[14], 'محجوبة');
  assert.equal(maintenance.rows[0].detail, null);
  assert.equal(JSON.stringify(maintenance).includes('عيب تصنيع في السرير'), false);
  assert.match(maintenance.indicator, /التكلفة محجوبة/);
  const samples = report(center, 'samples');
  assert.equal(samples.rows[0].cells[8], 'محجوب');
});

test('المصنع في المركز: خامات كميات بأسعار محجوبة ولا صيانة ولا ربحية', () => {
  const center = logic.buildCenter(auth('factory'), sampleData(), FILTER, TODAY);
  assert.deepEqual(center.reports.map((r) => r.key), [
    'stages', 'delays', 'load', 'materials', 'samples',
  ]);
  const materials = report(center, 'materials');
  const expectedRow = materials.rows.find((r) => r.cells[0] === 'خطة');
  assert.equal(expectedRow.cells[4], '10');
  assert.equal(expectedRow.cells[5], '5'); // 6 مصروف − 1 مرتجع
  assert.equal(expectedRow.cells[6], '5');
  assert.equal(expectedRow.cells[9], 'محجوب');
  assert.equal(expectedRow.cells[10], 'محجوبة');
  assert.equal(JSON.stringify(center).includes('9,000'), false);
});

test('المحاسب: خامات بأسعار فقط وبلا لوحة تشغيلية', () => {
  const center = logic.buildCenter(auth('Account'), sampleData(), FILTER, TODAY);
  assert.equal(center.showDashboard, false);
  assert.deepEqual(center.reports.map((r) => r.key), ['materials']);
  const stockRow = report(center, 'materials').rows
    .find((r) => r.cells[0] === 'مخزون');
  assert.equal(stockRow.cells[9], '9,000');
  assert.equal(stockRow.cells[10], '9,000');
  assert.equal(stockRow.cells[11], 'مخزون منخفض');
});

test('مدير الموارد: جزاء ومتسبب ظاهرين والتكلفة محجوبة', () => {
  const center = logic.buildCenter(auth('HrManager'), sampleData(), FILTER, TODAY);
  assert.equal(center.showDashboard, false);
  assert.deepEqual(center.reports.map((r) => r.key), ['maintenance']);
  const row = report(center, 'maintenance').rows[0];
  assert.equal(row.cells[11], 'محجوبة');
  assert.equal(row.cells[12], 'المتسبب');
  assert.equal(row.cells[13], '1 يوم');
  assert.equal(row.cells[14], 'بانتظار الاعتماد');
  assert.equal(row.detail.responsible, 'المتسبب');
  assert.equal(row.detail.decision, 'جزاء على المتسبب');
  assert.equal(row.detail.type, 'أيام');
  assert.equal(row.detail.daysCount, '1');
  assert.equal(row.detail.computedAmount, '300');
  assert.equal(row.detail.status, 'بانتظار الاعتماد');
  assert.equal(row.detail.reason, 'عيب تصنيع في السرير');
  assert.equal(row.detail.targetMonth, '2026-12');
  assert.equal(row.detail.createdAt, '2026/12/16');
});

test('مدير الإنتاج: تكلفة صيانة ظاهرة ولا تقرير خامات', () => {
  const center = logic.buildCenter(
    auth('ProductionManager'), sampleData(), FILTER, TODAY,
  );
  assert.equal(report(center, 'materials'), undefined);
  const maintenance = report(center, 'maintenance');
  assert.equal(maintenance.rows[0].cells[11], '4,500');
  assert.match(maintenance.indicator, /على الشركة: 1 أوامر بتكلفة 4,500/);
});

test('تأخير العملاء: سبب التعذر أولًا، واسم عميل الصيانة لا يظهر عميلًا', () => {
  const center = logic.buildCenter(auth('Admin'), sampleData(), FILTER, TODAY);
  const delays = report(center, 'delays');
  const late = delays.rows.find((r) => r.cells[0] === 'عميل متأخر');
  assert.equal(late.cells[1], 'EXE-00007');
  assert.equal(late.cells[4], '2');
  assert.equal(late.cells[7], 'نقص خشب');
  assert.equal(late.cells[8], 'متأخر');
  assert.equal(late.link.planId, 10);
  assert.equal(delays.rows.some((r) => r.cells[0].includes('صيانة')), false);
});

test('إنتاجية المراحل: متأخرة وحد أقصى ومتوسطات', () => {
  const center = logic.buildCenter(auth('Admin'), sampleData(), FILTER, TODAY);
  const stages = report(center, 'stages');
  const carpentry = stages.rows.find((r) => r.cells[0] === 'نجارة');
  assert.equal(carpentry.cells[7], '7');
  assert.ok(Number(carpentry.cells[3]) >= 1);
  assert.equal(carpentry.link.kind, 'stageFollow');
});

test('عبء الأقسام: ازدحام ومسؤولون وعملاء بصيانة موسومة', () => {
  const center = logic.buildCenter(auth('Admin'), sampleData(), FILTER, TODAY);
  const load = report(center, 'load');
  const paint = load.rows.find((r) => r.cells[0] === 'دهانات');
  assert.equal(paint.cells[5], '1'); // عميل واحد: خطة الصيانة
});

test('العينات: متأخرة ومقياس في المهلة وجزاء لأصحابه', () => {
  const center = logic.buildCenter(auth('Admin'), sampleData(), FILTER, TODAY);
  const samples = report(center, 'samples');
  assert.equal(samples.rows[0].cells[6], '2');
  assert.equal(samples.rows[0].cells[8], 'جزاء المسؤول');
  assert.equal(samples.gaugePercent, 0);
});

test('الربحية: بديل Elite يسقط Premium وصيانة الشركة تُحمَّل', () => {
  const center = logic.buildCenter(auth('Admin'), sampleData(), FILTER, TODAY);
  const profit = report(center, 'profit');
  const row = profit.rows[0];
  assert.equal(row.cells[4], '100,000'); // صافي البيع
  assert.equal(row.cells[5], '18,000'); // 2 × 9,000 بديل Premium
  assert.equal(row.cells[6], '82,000');
  assert.equal(row.cells[7], '4,500');
  assert.equal(row.cells[8], '77,500');
  assert.equal(row.cells[9], '77.5%');
  assert.equal(row.link.planId, 10);
});

test('فلتر حالة بانتظار الاعتماد يفتح مراحل الجودة المعلقة', () => {
  const center = logic.buildCenter(
    auth('Admin'), sampleData(), { ...FILTER, status: 'بانتظار الاعتماد' }, TODAY,
  );
  const stages = report(center, 'stages');
  assert.ok(stages.rows.length > 0);
  assert.ok(stages.rows.every((r) => r.cells[0] === 'دهانات'));
});

// ─── لوحة متابعة التصنيع ─────────────────────────────────────
test('لوحة التصنيع: حالات وصف صيانة وعدّادات بلا مبالغ', () => {
  const data = sampleData();
  const dashboard = logic.buildDashboard({
    orders: data.orders.map((o) => ({
      ...o,
      customerName: o.executionOrderId === 7 ? 'عميل متأخر' : 'عميلة في الموعد',
      invoiceNumber: o.executionOrderId === 7 ? 'INV-2026-00076' : 'INV-2026-00085',
    })),
    plans: data.plans,
    stages: data.stages,
    excuses: [{
      stageId: 1, note: 'نقص خشب', requestedBy: 'عامل النجارة',
    }],
    maintenanceInfo: {
      19: { name: 'صيانة — عميل الصيانة', dueDate: '2026-12-28' },
    },
  }, TODAY);
  assert.equal(dashboard.rows.length, 3);
  const late = dashboard.rows.find((r) => r.executionOrderId === 7);
  assert.equal(late.state, 'قيد التشغيل');
  assert.equal(late.late, true);
  assert.equal(late.excuseCount, 1);
  assert.match(late.sentence, /عميل متأخر/);
  const maintenance = dashboard.rows.find((r) => r.isMaintenance);
  assert.equal(maintenance.number, 'صيانة #2');
  assert.equal(maintenance.maintenanceId, 2);
  assert.equal(maintenance.link.kind, 'maintenancePlan');
  // مرحلة صيانة مكتملة بلا اعتماد تنفيذ تُحسب مغلقة
  assert.equal(maintenance.passed, 1);
  assert.equal(dashboard.counts.all, 3);
  assert.equal(dashboard.counts.late, 1);
  assert.equal(dashboard.openExcuses, 1);
  assert.ok(dashboard.stageColumns.includes('نجارة'));
  assert.equal(JSON.stringify(dashboard).includes('4,500'), false);
});

test('مرحلة منتهية بانتظار الجودة حالة مستقلة، وبلا خطة ظاهرة', () => {
  const dashboard = logic.buildDashboard({
    orders: [
      { executionOrderId: 20, customerName: 'عميل جودة', dueDate: '2026-12-30' },
      { executionOrderId: 21, customerName: 'عميل بلا خطة', dueDate: '2026-12-30' },
    ],
    plans: [{
      planId: 30, executionOrderId: 20, status: 'Saved',
      planKind: 'Production', maintenanceId: null,
    }],
    stages: [{
      stageId: 40, planId: 30, stageName: 'نجارة', sortOrder: 1,
      status: 'Done', qualityStatus: 'Pending', plannedStart: '2026-12-20',
      plannedEnd: '2026-12-21', actualStart: '2026-12-20',
      actualEnd: '2026-12-21', workerName: 'عامل',
      qualityUserName: 'جودة', productionApprovedAt: null,
      factoryApprovedAt: null, executionApprovedAt: null,
    }],
    excuses: [],
    maintenanceInfo: {},
  }, TODAY);
  assert.equal(dashboard.rows[0].state, 'بانتظار الجودة');
  assert.equal(dashboard.rows[1].state, 'بدون خطة');
  assert.match(dashboard.rows[1].sentence, /بدون خطة/);
  assert.equal(dashboard.counts.quality, 1);
});

// ─── إدارة المراحل ───────────────────────────────────────────
test('إدارة المراحل: حفظ كل إعداد بنص بلازور، وغير الأدمن مرفوض', () => {
  assert.deepEqual(
    logic.stageSettingDecision(auth('Admin'), 1, 'standardDays', 7).message,
    'تم حفظ الحد الأقصى للمرحلة.',
  );
  assert.equal(
    logic.stageSettingDecision(auth('Admin'), 1, 'standardDays', null).message,
    'أُزيل الحد الأقصى؛ لا تنبيه تجاوز لهذه المرحلة.',
  );
  assert.equal(
    logic.stageSettingDecision(auth('Admin'), 1, 'sortOrder', null).message,
    'أُزيل ترتيب المرحلة؛ تنزل بعد المراحل المرتبة.',
  );
  const cleared = logic.stageSettingDecision(
    auth('Admin'), 1, 'defaultResponsibleEmployeeId', 0,
  );
  assert.equal(cleared.value, null);
  assert.equal(cleared.message, 'أُزيل المسؤول الافتراضي؛ تُضاف المرحلة غير مسندة.');
  assert.equal(
    logic.stageSettingDecision(auth('Admin'), 1, 'defaultQualityEmployeeId', 59)
      .message,
    'تم حفظ مسؤول الجودة الافتراضي.',
  );
  assert.equal(
    logic.stageSettingDecision(auth('ProductionManager'), 1, 'sortOrder', 1)
      .status,
    403,
  );
});

test('إدارة المراحل: قيم سالبة أو كسرية أو حقل مجهول مرفوضة', () => {
  assert.equal(
    logic.stageSettingDecision(auth('Admin'), 1, 'standardDays', -1).message,
    'الحد الأقصى للمرحلة لا يكون سالبًا.',
  );
  assert.equal(
    logic.stageSettingDecision(auth('Admin'), 1, 'sortOrder', -2).message,
    'ترتيب المرحلة لا يكون سالبًا.',
  );
  assert.equal(
    logic.stageSettingDecision(auth('Admin'), 0, 'sortOrder', 1).message,
    'الاسم غير موجود في القائمة.',
  );
  assert.equal(
    logic.stageSettingDecision(auth('Admin'), 1, 'name', 'اسم جديد').ok,
    false,
  );
  assert.equal(
    logic.stageSettingDecision(auth('Admin'), 1, 'standardDays', 2.5).ok,
    false,
  );
});

test('بحث الصيانة: المتسبب وسبب الجزاء لا يُكشفان بالبحث لغير أصحابهما', () => {
  const byResponsible = { ...FILTER, search: 'المتسبب' };
  const sales = logic.buildCenter(auth('Sales'), sampleData(), byResponsible, TODAY);
  assert.equal(report(sales, 'maintenance').rows.length, 0);
  const hr = logic.buildCenter(auth('HrManager'), sampleData(), byResponsible, TODAY);
  assert.equal(report(hr, 'maintenance').rows.length, 1);
  const byReason = { ...FILTER, search: 'عيب تصنيع' };
  const salesByReason = logic.buildCenter(auth('Sales'), sampleData(), byReason, TODAY);
  assert.equal(report(salesByReason, 'maintenance').rows.length, 1);
});

test('بحث تشغيلي: إنتاجية المراحل وعبء الأقسام يفلتران بالبحث', () => {
  const center = logic.buildCenter(
    auth('Admin'), sampleData(), { ...FILTER, search: 'دهانات' }, TODAY,
  );
  assert.ok(report(center, 'stages').rows.every((r) => r.cells[0] === 'دهانات'));
  assert.ok(report(center, 'load').rows.every((r) => r.cells[0] === 'دهانات'));
});
