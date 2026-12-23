// ════════════════════════════════════════════════════════════════════
//  Module J — تقارير CRM الاثنا عشر + التقويم + ملف العميل الموحد
//  + سجل التواصلات: منطق نقي بلا قاعدة بيانات.
//
//  مرآة صفحات بلازور Components/Pages/CRM/CRM_Reports/* على أساس
//  الويب 301b3e9: نفس تعريفات المراحل (فوز=3، خسارة=4/5، مفتوحة=
//  غيرها)، ونفس مصادر الصفوف (vw_SalesOpportunities غالبًا)، ونفس
//  الفلاتر الافتراضية، ومقارنة بالفترة السابقة المساوية في الطول
//  حيث يعرضها الويب. لا ميزة CRM جديدة خارج الويب.
// ════════════════════════════════════════════════════════════════════

const WON_STAGE_ID = 3;
const LOST_STAGE_IDS = [4, 5];

const isWon = (stageId) => Number(stageId) === WON_STAGE_ID;
const isLost = (stageId) => LOST_STAGE_IDS.includes(Number(stageId));
const isOpen = (stageId) => !isWon(stageId) && !isLost(stageId);

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const sum = (rows, fn) => rows.reduce((acc, r) => acc + num(fn(r)), 0);
const count = (rows, fn) => rows.reduce((acc, r) => acc + (fn(r) ? 1 : 0), 0);
const rate = (part, whole) => (whole > 0 ? (part / whole) * 100 : 0);
const avg = (rows, fn) => (rows.length ? sum(rows, fn) / rows.length : 0);
const round2 = (v) => Math.round(num(v) * 100) / 100;

function groupBy(rows, keyFn) {
  const map = new Map();
  for (const row of rows) {
    const key = keyFn(row);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(row);
  }
  return [...map.entries()].map(([key, items]) => ({ key, items }));
}

const monthKey = (d) => {
  const date = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(date.getTime())) return 'غير محدد';
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
};
const dayKey = (d) => {
  const date = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(date.getTime())) return 'غير محدد';
  return `${monthKey(date)}-${String(date.getDate()).padStart(2, '0')}`;
};
const dateOnly = (d) => {
  const date = d instanceof Date ? d : new Date(d);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
};
const daysBetween = (a, b) => Math.round((dateOnly(a) - dateOnly(b)) / 86400000);

// فترة سابقة مساوية في الطول تنتهي قبل بداية الفترة بيوم
// (TryGetPreviousRange في صفحات التقارير).
function previousRange(from, to) {
  if (!from || !to) return null;
  const days = daysBetween(to, from);
  const prevTo = new Date(dateOnly(from).getTime() - 86400000);
  const prevFrom = new Date(prevTo.getTime() - days * 86400000);
  return { from: prevFrom, to: prevTo };
}

// توحيد عربي للبحث الحر — مرآة StringExtensions في بلازور
// (أ/إ/آ/ٱ→ا، ة→ه، ى→ي، ئ→ي، أرقام عربية→لاتينية).
function normalizeArabic(value) {
  return String(value || '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/ئ/g, 'ي')
    .replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x660))
    .toLowerCase()
    .trim();
}
const phoneDigits = (value) => normalizeArabic(value).replace(/\D/g, '');

// ─── تعريف التقارير الاثني عشر (فهرس الويب CrmReportsIndex) ───
// months: الافتراضي في الصفحة (من أول الشهر قبل N شهرًا حتى اليوم)
// days: افتراضي بالأيام (النشاط اليومي: آخر 7 أيام)
// employeeFilter / threshold: فلاتر الصفحة نفسها.
const REPORTS = [
  { key: 'dashboard', title: 'لوحة تحكم CRM الشاملة', description: 'نظرة شاملة على كل المؤشرات — الإيرادات والأداء والمتابعات وأحدث المبيعات في مكان واحد', months: 5, employeeFilter: true },
  { key: 'pipeline', title: 'خط أنابيب المبيعات', description: 'عدد الفرص وقيمتها في كل مرحلة من مراحل البيع', months: 11, employeeFilter: true },
  { key: 'revenue', title: 'الإيرادات المتوقعة مقابل الفعلية', description: 'مقارنة الإيرادات المتوقعة بالمحققة شهريًا', months: 11, employeeFilter: true },
  { key: 'win-rate', title: 'معدل إغلاق الصفقات', description: 'نسبة تحويل الفرص إلى مبيعات فعلية وتحليل الأداء', months: 11, employeeFilter: true },
  { key: 'employee-performance', title: 'أداء فريق المبيعات', description: 'تفاصيل أداء كل موظف من التفاعلات والإيرادات المحققة', months: 11, employeeFilter: false },
  { key: 'overdue-followups', title: 'المتابعات المتأخرة', description: 'كل المتابعات التي فات موعدها وتحتاج إلى إجراء فوري', employeeFilter: true, threshold: { label: 'الحد الأدنى لأيام التأخير', default: 1 } },
  { key: 'contact-methods', title: 'طرق التواصل الأكثر فاعلية', description: 'أي طريقة تواصل تحقق أعلى نسبة تحويل إلى بيع فعلي', months: 11, employeeFilter: false },
  { key: 'lost-reasons', title: 'أسباب خسارة الصفقات', description: 'تحليل أشهر أسباب فقدان العملاء والفرص الضائعة', months: 11, employeeFilter: false },
  { key: 'source-roi', title: 'مصادر العملاء وعائدها', description: 'أي مصدر يجلب أكثر الفرص والصفقات الناجحة وعائد الاستثمار', months: 11, employeeFilter: false },
  { key: 'lead-conversion', title: 'تحويل العملاء المحتملين', description: 'من العملاء المحتملين إلى الفرص إلى الصفقات — قمع كامل', months: 11, employeeFilter: false },
  { key: 'daily-activity', title: 'النشاط اليومي والأسبوعي', description: 'ملخص التفاعلات والصفقات الجديدة يومًا بيوم وأسبوعًا بأسبوع', days: 7, employeeFilter: true },
  { key: 'stale-deals', title: 'الفرص الراكدة', description: 'الفرص المفتوحة بلا تواصل منذ مدة وتحتاج إلى متابعة', employeeFilter: true, threshold: { label: 'الحد الأدنى لأيام الركود', default: 7 } },
];
const reportByKey = (key) => REPORTS.find((r) => r.key === key) || null;

function defaultRange(report, today = new Date()) {
  const to = dateOnly(today);
  if (report.days) {
    return { from: new Date(to.getTime() - report.days * 86400000), to };
  }
  if (report.months != null) {
    const from = new Date(to.getFullYear(), to.getMonth() - report.months, 1);
    return { from, to };
  }
  return { from: null, to: null };
}

// ─── بنّاؤو المؤشرات: كل واحد يرجع {kpis, sections, details} ───
// kpi: {label, value, format: count|money|percent|days|decimal, previous}
// section row: {label, sublabel, count, value, percent, color}

const kpi = (label, value, format, previous) => ({
  label,
  value: round2(value),
  format,
  ...(previous !== undefined ? { previous: round2(previous) } : {}),
});

function stageSections(rows) {
  const total = rows.length;
  const stages = groupBy(rows, (r) => `${r.stageId}|${r.stageName || 'غير محدد'}`)
    .map(({ items }) => ({
      label: items[0].stageName || 'غير محدد',
      count: items.length,
      value: round2(sum(items, (r) => r.expectedValue)),
      percent: round2(rate(items.length, total)),
      avgValue: round2(avg(items, (r) => r.expectedValue)),
      color: items[0].stageColor || null,
      order: num(items[0].stageOrder),
      stageId: num(items[0].stageId),
    }))
    .sort((a, b) => a.order - b.order || a.stageId - b.stageId);
  return stages;
}

function employeeSections(rows, build) {
  return groupBy(rows, (r) => `${r.employeeId || 0}|${r.employeeName || 'غير محدد'}`)
    .map(({ items }) => build(items[0].employeeName || 'غير محدد', items))
    .sort((a, b) => num(b.value) - num(a.value) || num(b.count) - num(a.count));
}

function monthlySections(rows, build) {
  return groupBy(rows, (r) => monthKey(r.createdAt))
    .map(({ key, items }) => ({ label: key, ...build(items) }))
    .sort((a, b) => String(a.label).localeCompare(String(b.label)));
}

const oppDetail = (r, extra = {}) => ({
  opportunityId: r.opportunityId,
  clientName: r.clientName || '—',
  employeeName: r.employeeName || '—',
  stageName: r.stageName || '—',
  stageColor: r.stageColor || null,
  expectedValue: round2(r.expectedValue),
  createdAt: r.createdAt || null,
  ...extra,
});

// 1) خط الأنابيب
function buildPipeline(rows, prevRows) {
  const metrics = (list) => ({
    total: list.length,
    totalValue: sum(list, (r) => r.expectedValue),
    open: count(list, (r) => isOpen(r.stageId)),
    openValue: sum(list.filter((r) => isOpen(r.stageId)), (r) => r.expectedValue),
    won: count(list, (r) => isWon(r.stageId)),
    wonValue: sum(list.filter((r) => isWon(r.stageId)), (r) => r.expectedValue),
  });
  const cur = metrics(rows);
  const prev = prevRows ? metrics(prevRows) : null;
  return {
    kpis: [
      kpi('إجمالي الفرص', cur.total, 'count', prev?.total),
      kpi('القيمة المتوقعة الإجمالية', cur.totalValue, 'money', prev?.totalValue),
      kpi('فرص مفتوحة', cur.open, 'count', prev?.open),
      kpi('قيمة خط الأنابيب المفتوح', cur.openValue, 'money', prev?.openValue),
      kpi('صفقات ناجحة', cur.won, 'count', prev?.won),
      kpi('قيمة الصفقات الناجحة', cur.wonValue, 'money', prev?.wonValue),
      kpi('معدل الإغلاق', rate(cur.won, cur.total), 'percent',
        prev ? rate(prev.won, prev.total) : undefined),
    ],
    sections: [
      { title: 'الفرص حسب المرحلة', rows: stageSections(rows) },
      {
        title: 'خط الأنابيب المفتوح حسب الموظف',
        rows: employeeSections(rows.filter((r) => isOpen(r.stageId)), (name, items) => ({
          label: name,
          count: items.length,
          value: round2(sum(items, (r) => r.expectedValue)),
        })),
      },
    ],
    details: rows.slice(0, 100).map((r) => oppDetail(r)),
  };
}

// 2) الإيرادات المتوقعة مقابل الفعلية (الفعلية = قيمة فرص الفوز)
function buildRevenue(rows, prevRows) {
  const metrics = (list) => {
    const expected = sum(list, (r) => r.expectedValue);
    const actual = sum(list.filter((r) => isWon(r.stageId)), (r) => r.expectedValue);
    const won = count(list, (r) => isWon(r.stageId));
    return { expected, actual, won, achievement: rate(actual, expected) };
  };
  const cur = metrics(rows);
  const prev = prevRows ? metrics(prevRows) : null;
  return {
    kpis: [
      kpi('الإيرادات المتوقعة', cur.expected, 'money', prev?.expected),
      kpi('الإيرادات الفعلية', cur.actual, 'money', prev?.actual),
      kpi('الفجوة', cur.actual - cur.expected, 'money',
        prev ? prev.actual - prev.expected : undefined),
      kpi('نسبة التحقيق', cur.achievement, 'percent', prev?.achievement),
      kpi('صفقات ناجحة', cur.won, 'count', prev?.won),
      kpi('متوسط قيمة الصفقة الناجحة', cur.won ? cur.actual / cur.won : 0, 'money',
        prev && prev.won ? prev.actual / prev.won : undefined),
    ],
    sections: [
      {
        title: 'شهريًا',
        rows: monthlySections(rows, (items) => {
          const m = metrics(items);
          return {
            count: items.length,
            value: round2(m.actual),
            expected: round2(m.expected),
            percent: round2(m.achievement),
          };
        }),
      },
      {
        title: 'حسب الموظف',
        rows: employeeSections(rows, (name, items) => {
          const m = metrics(items);
          return {
            label: name,
            count: m.won,
            value: round2(m.actual),
            expected: round2(m.expected),
            percent: round2(m.achievement),
          };
        }),
      },
    ],
    details: rows.filter((r) => isWon(r.stageId)).slice(0, 100).map((r) => oppDetail(r)),
  };
}

// 3) معدل الإغلاق
function buildWinRate(rows, prevRows) {
  const metrics = (list) => {
    const won = count(list, (r) => isWon(r.stageId));
    const lost = count(list, (r) => isLost(r.stageId));
    return {
      total: list.length, won, lost,
      open: list.length - won - lost,
      winRate: rate(won, list.length),
    };
  };
  const cur = metrics(rows);
  const prev = prevRows ? metrics(prevRows) : null;
  return {
    kpis: [
      kpi('إجمالي الفرص', cur.total, 'count', prev?.total),
      kpi('ناجحة', cur.won, 'count', prev?.won),
      kpi('خاسرة', cur.lost, 'count', prev?.lost),
      kpi('مفتوحة', cur.open, 'count', prev?.open),
      kpi('معدل الإغلاق', cur.winRate, 'percent', prev?.winRate),
    ],
    sections: [
      {
        title: 'شهريًا',
        rows: monthlySections(rows, (items) => {
          const m = metrics(items);
          return { count: m.total, won: m.won, lost: m.lost, percent: round2(m.winRate) };
        }),
      },
      {
        title: 'حسب الموظف',
        rows: employeeSections(rows, (name, items) => {
          const m = metrics(items);
          return {
            label: name, count: m.total, won: m.won, lost: m.lost,
            value: round2(sum(items.filter((r) => isWon(r.stageId)), (r) => r.expectedValue)),
            percent: round2(m.winRate),
          };
        }).sort((a, b) => b.percent - a.percent),
      },
    ],
    details: rows.slice(0, 100).map((r) => oppDetail(r)),
  };
}

// 4) أداء الموظفين (صفوف الفرص مع عدد تفاعلات كل فرصة في الفترة)
function buildEmployeePerformance(rows, prevRows) {
  const metrics = (list) => {
    const wonRows = list.filter((r) => isWon(r.stageId));
    return {
      employees: new Set(list.map((r) => `${r.employeeId}|${r.employeeName}`)).size,
      interactions: sum(list, (r) => r.interactionCount),
      revenue: sum(wonRows, (r) => r.expectedValue),
      avgCycle: avg(wonRows, (r) => r.daysSinceFirstContact),
      winRate: rate(wonRows.length, list.length),
    };
  };
  const cur = metrics(rows);
  const prev = prevRows ? metrics(prevRows) : null;
  const employeeRows = employeeSections(rows, (name, items) => {
    const wonRows = items.filter((r) => isWon(r.stageId));
    return {
      label: name,
      count: items.length,
      won: wonRows.length,
      interactions: sum(items, (r) => r.interactionCount),
      value: round2(sum(wonRows, (r) => r.expectedValue)),
      percent: round2(rate(wonRows.length, items.length)),
      avgCycleDays: round2(avg(wonRows, (r) => r.daysSinceFirstContact)),
    };
  });
  return {
    kpis: [
      kpi('موظفون نشطون', cur.employees, 'count', prev?.employees),
      kpi('إجمالي التفاعلات', cur.interactions, 'count', prev?.interactions),
      kpi('إيرادات الفريق', cur.revenue, 'money', prev?.revenue),
      kpi('متوسط دورة البيع (يوم)', cur.avgCycle, 'days', prev?.avgCycle),
      kpi('معدل إغلاق الفريق', cur.winRate, 'percent', prev?.winRate),
    ],
    sections: [
      { title: 'أداء كل موظف', rows: employeeRows },
      {
        title: 'شهريًا',
        rows: monthlySections(rows, (items) => ({
          count: items.length,
          won: count(items, (r) => isWon(r.stageId)),
          value: round2(sum(items.filter((r) => isWon(r.stageId)), (r) => r.expectedValue)),
        })),
      },
    ],
    details: employeeRows.map((r) => ({
      clientName: r.label, employeeName: r.label,
      stageName: `${r.won} ناجحة من ${r.count}`,
      expectedValue: r.value,
    })),
  };
}

// 5) أسباب الخسارة (بلا تصفية IsActive في الويب)
function buildLostReasons(rows, prevRows) {
  const metrics = (list) => {
    const lost = list.filter((r) => isLost(r.stageId));
    const lostValue = sum(lost, (r) => r.expectedValue);
    return {
      total: list.length,
      lostCount: lost.length,
      lostValue,
      lossRate: rate(lost.length, list.length),
      avgLost: lost.length ? lostValue / lost.length : 0,
    };
  };
  const cur = metrics(rows);
  const prev = prevRows ? metrics(prevRows) : null;
  const lostRows = rows.filter((r) => isLost(r.stageId));
  const reasonRows = groupBy(lostRows, (r) => (r.lostReasonName || '').trim() || 'غير محدد')
    .map(({ key, items }) => ({
      label: key,
      count: items.length,
      value: round2(sum(items, (r) => r.expectedValue)),
      percent: round2(rate(items.length, lostRows.length)),
      avgValue: round2(avg(items, (r) => r.expectedValue)),
    }))
    .sort((a, b) => b.count - a.count);
  return {
    kpis: [
      kpi('إجمالي الفرص', cur.total, 'count', prev?.total),
      kpi('فرص خاسرة', cur.lostCount, 'count', prev?.lostCount),
      kpi('قيمة الخسارة', cur.lostValue, 'money', prev?.lostValue),
      kpi('معدل الخسارة', cur.lossRate, 'percent', prev?.lossRate),
      kpi('متوسط قيمة الفرصة الخاسرة', cur.avgLost, 'money', prev?.avgLost),
    ],
    sections: [
      { title: 'حسب سبب الخسارة', rows: reasonRows },
      {
        title: 'شهريًا',
        rows: monthlySections(lostRows, (items) => ({
          count: items.length,
          value: round2(sum(items, (r) => r.expectedValue)),
        })),
      },
      {
        title: 'حسب الموظف',
        rows: employeeSections(lostRows, (name, items) => ({
          label: name, count: items.length,
          value: round2(sum(items, (r) => r.expectedValue)),
        })),
      },
    ],
    details: lostRows.slice(0, 100).map((r) => oppDetail(r, {
      sublabel: (r.lostReasonName || '').trim() || 'غير محدد',
    })),
  };
}

// 6) مصادر العملاء
function buildSourceRoi(rows, prevRows) {
  const metrics = (list) => {
    const won = count(list, (r) => isWon(r.stageId));
    const revenue = sum(list.filter((r) => isWon(r.stageId)), (r) => r.expectedValue);
    return {
      sources: new Set(list.map((r) => r.sourceName || 'غير محدد')).size,
      total: list.length,
      won,
      revenue,
      openValue: sum(list.filter((r) => isOpen(r.stageId)), (r) => r.expectedValue),
      closeRate: rate(won, list.length),
      avgWon: won ? revenue / won : 0,
    };
  };
  const cur = metrics(rows);
  const prev = prevRows ? metrics(prevRows) : null;
  const sourceRows = groupBy(rows, (r) => (r.sourceName || '').trim() || 'غير محدد')
    .map(({ key, items }) => {
      const won = count(items, (r) => isWon(r.stageId));
      const revenue = sum(items.filter((r) => isWon(r.stageId)), (r) => r.expectedValue);
      return {
        label: key,
        count: items.length,
        won,
        lost: count(items, (r) => isLost(r.stageId)),
        value: round2(revenue),
        openValue: round2(sum(items.filter((r) => isOpen(r.stageId)), (r) => r.expectedValue)),
        percent: round2(rate(won, items.length)),
        revenueShare: round2(rate(revenue, cur.revenue)),
      };
    })
    .sort((a, b) => b.value - a.value);
  return {
    kpis: [
      kpi('مصادر نشطة', cur.sources, 'count', prev?.sources),
      kpi('إجمالي الفرص', cur.total, 'count', prev?.total),
      kpi('صفقات ناجحة', cur.won, 'count', prev?.won),
      kpi('إيرادات المصادر', cur.revenue, 'money', prev?.revenue),
      kpi('قيمة المفتوح', cur.openValue, 'money', prev?.openValue),
      kpi('معدل الإغلاق العام', cur.closeRate, 'percent', prev?.closeRate),
      kpi('متوسط الصفقة الناجحة', cur.avgWon, 'money', prev?.avgWon),
    ],
    sections: [
      { title: 'حسب المصدر', rows: sourceRows },
      {
        title: 'شهريًا',
        rows: monthlySections(rows, (items) => ({
          count: items.length,
          won: count(items, (r) => isWon(r.stageId)),
          value: round2(sum(items.filter((r) => isWon(r.stageId)), (r) => r.expectedValue)),
        })),
      },
    ],
    details: sourceRows.map((r) => ({
      clientName: r.label, employeeName: r.label,
      stageName: `${r.won} ناجحة من ${r.count}`,
      expectedValue: r.value,
    })),
  };
}

// 7) طرق التواصل (أحداث تفاعل مرتبطة بفرصتها)
function buildContactMethods(events, prevEvents) {
  const uniqueOpps = (list) => {
    const seen = new Map();
    for (const e of list) if (!seen.has(e.opportunityId)) seen.set(e.opportunityId, e);
    return [...seen.values()];
  };
  const metrics = (list) => {
    const opps = uniqueOpps(list);
    const won = count(opps, (r) => isWon(r.stageId));
    return {
      interactions: list.length,
      methods: new Set(list.map((r) => r.methodName)).size,
      touched: opps.length,
      won,
      revenue: sum(opps.filter((r) => isWon(r.stageId)), (r) => r.expectedValue),
      closeRate: rate(won, opps.length),
      perOpp: opps.length ? list.length / opps.length : 0,
    };
  };
  const cur = metrics(events);
  const prev = prevEvents ? metrics(prevEvents) : null;
  const methodRows = groupBy(events, (r) => `${r.methodId || 0}|${r.methodName || 'غير محدد'}`)
    .map(({ items }) => {
      const opps = uniqueOpps(items);
      const won = count(opps, (r) => isWon(r.stageId));
      return {
        label: items[0].methodName || 'غير محدد',
        count: items.length,
        opportunities: opps.length,
        won,
        lost: count(opps, (r) => isLost(r.stageId)),
        value: round2(sum(opps.filter((r) => isWon(r.stageId)), (r) => r.expectedValue)),
        percent: round2(rate(won, opps.length)),
      };
    })
    .sort((a, b) => b.count - a.count);
  return {
    kpis: [
      kpi('إجمالي التفاعلات', cur.interactions, 'count', prev?.interactions),
      kpi('طرق تواصل نشطة', cur.methods, 'count', prev?.methods),
      kpi('فرص تم التواصل معها', cur.touched, 'count', prev?.touched),
      kpi('فرص ناجحة', cur.won, 'count', prev?.won),
      kpi('إيراداتها', cur.revenue, 'money', prev?.revenue),
      kpi('معدل الإغلاق', cur.closeRate, 'percent', prev?.closeRate),
      kpi('متوسط التفاعلات لكل فرصة', cur.perOpp, 'decimal', prev?.perOpp),
    ],
    sections: [
      { title: 'حسب طريقة التواصل', rows: methodRows },
      {
        title: 'شهريًا',
        rows: groupBy(events, (r) => monthKey(r.interactionDate))
          .map(({ key, items }) => ({ label: key, count: items.length }))
          .sort((a, b) => String(a.label).localeCompare(String(b.label))),
      },
    ],
    details: methodRows.map((r) => ({
      clientName: r.label, employeeName: r.label,
      stageName: `${r.won} ناجحة من ${r.opportunities} فرصة`,
      expectedValue: r.value,
    })),
  };
}

// 8) تحويل العملاء المحتملين (صفوف ليدات بأعلام القمع)
function buildLeadConversion(rows, prevRows) {
  const metrics = (list) => ({
    total: list.length,
    converted: count(list, (r) => r.isConverted),
    quoted: count(list, (r) => r.isQuoted),
    invoiced: count(list, (r) => r.isInvoiced),
    rejectedQuoted: count(list, (r) => r.isRejectedAfterQuote),
    open: count(list, (r) => r.isOpen),
    won: count(list, (r) => r.isWon),
    lost: count(list, (r) => r.isLost),
    convertedValue: sum(list.filter((r) => r.isConverted), (r) => r.expectedValue),
    quotationValue: sum(list.filter((r) => r.isQuoted), (r) => r.quotationValue),
    invoiceValue: sum(list.filter((r) => r.isInvoiced), (r) => r.invoiceValue),
    openValue: sum(list.filter((r) => r.isOpen), (r) => r.expectedValue),
    wonValue: sum(list.filter((r) => r.isWon),
      (r) => (r.isInvoiced ? r.invoiceValue : r.expectedValue)),
    lostValue: sum(list.filter((r) => r.isLost), (r) => r.expectedValue),
  });
  const cur = metrics(rows);
  const prev = prevRows ? metrics(prevRows) : null;
  const funnel = [
    { label: 'عملاء محتملون', count: cur.total, percent: 100 },
    { label: 'تم تحويلهم إلى فرص', count: cur.converted, value: round2(cur.convertedValue), percent: round2(rate(cur.converted, cur.total)) },
    { label: 'وصلهم عرض سعر', count: cur.quoted, value: round2(cur.quotationValue), percent: round2(rate(cur.quoted, cur.total)) },
    { label: 'تم إصدار فاتورة لهم', count: cur.invoiced, value: round2(cur.invoiceValue), percent: round2(rate(cur.invoiced, cur.total)) },
    { label: 'رفضوا بعد العرض', count: cur.rejectedQuoted, percent: round2(rate(cur.rejectedQuoted, cur.total)) },
    { label: 'فرص مفتوحة', count: cur.open, value: round2(cur.openValue), percent: round2(rate(cur.open, cur.total)) },
    { label: 'ناجحة', count: cur.won, value: round2(cur.wonValue), percent: round2(rate(cur.won, cur.total)) },
    { label: 'خاسرة', count: cur.lost, value: round2(cur.lostValue), percent: round2(rate(cur.lost, cur.total)) },
  ];
  return {
    kpis: [
      kpi('إجمالي العملاء المحتملين', cur.total, 'count', prev?.total),
      kpi('تم تحويلهم', cur.converted, 'count', prev?.converted),
      kpi('نسبة التحويل', rate(cur.converted, cur.total), 'percent',
        prev ? rate(prev.converted, prev.total) : undefined),
      kpi('وصلهم عرض سعر', cur.quoted, 'count', prev?.quoted),
      kpi('نسبة العروض', rate(cur.quoted, cur.total), 'percent',
        prev ? rate(prev.quoted, prev.total) : undefined),
      kpi('تمت فوترتهم', cur.invoiced, 'count', prev?.invoiced),
      kpi('نسبة الفوترة', rate(cur.invoiced, cur.total), 'percent',
        prev ? rate(prev.invoiced, prev.total) : undefined),
      kpi('ناجحون', cur.won, 'count', prev?.won),
      kpi('نسبة البيع', rate(cur.won, cur.total), 'percent',
        prev ? rate(prev.won, prev.total) : undefined),
      kpi('قيمة الفواتير', cur.invoiceValue, 'money', prev?.invoiceValue),
    ],
    sections: [
      { title: 'قمع التحويل', rows: funnel },
      {
        title: 'شهريًا',
        rows: monthlySections(rows, (items) => {
          const m = metrics(items);
          return {
            count: m.total, converted: m.converted, won: m.won,
            value: round2(m.invoiceValue),
            percent: round2(rate(m.converted, m.total)),
          };
        }),
      },
    ],
    details: rows.filter((r) => r.isConverted).slice(0, 100).map((r) => ({
      opportunityId: r.opportunityId,
      clientName: r.clientName || '—',
      employeeName: r.leadStatus || '—',
      stageName: r.stageName || '—',
      stageColor: r.stageColor || null,
      expectedValue: round2(r.isInvoiced ? r.invoiceValue : r.expectedValue),
      createdAt: r.createdAt || null,
      sublabel: r.quotationReference
        ? `عرض ${r.quotationReference}`
        : (r.invoiceReference ? `فاتورة ${r.invoiceReference}` : null),
    })),
  };
}

// 9) النشاط اليومي والأسبوعي
function buildDailyActivity(snapshot, prevSnapshot, range) {
  const { opportunities, interactions, tasks } = snapshot;
  const won = count(opportunities, (r) => isWon(r.stageId));
  const prevWon = prevSnapshot
    ? count(prevSnapshot.opportunities, (r) => isWon(r.stageId)) : null;
  // كل أيام الفترة حتى الفارغة منها (BuildDailyRows في الويب)
  const dailyRows = [];
  if (range?.from && range?.to) {
    const byDay = (list, fn) => {
      const map = new Map();
      for (const item of list) {
        const key = dayKey(fn(item));
        map.set(key, (map.get(key) || 0) + 1);
      }
      return map;
    };
    const intByDay = byDay(interactions, (r) => r.interactionDate);
    const oppByDay = byDay(opportunities, (r) => r.createdAt);
    const wonByDay = byDay(opportunities.filter((r) => isWon(r.stageId)), (r) => r.createdAt);
    const taskByDay = byDay(tasks, (r) => r.dueDate);
    for (let d = dateOnly(range.from); d <= dateOnly(range.to); d = new Date(d.getTime() + 86400000)) {
      const key = dayKey(d);
      dailyRows.push({
        label: key,
        count: intByDay.get(key) || 0,
        newOpportunities: oppByDay.get(key) || 0,
        won: wonByDay.get(key) || 0,
        completedTasks: taskByDay.get(key) || 0,
      });
    }
  }
  const activeDays = count(dailyRows,
    (r) => r.count > 0 || r.newOpportunities > 0 || r.won > 0 || r.completedTasks > 0);
  const busiest = [...dailyRows].sort((a, b) => b.count - a.count)[0];
  // أسبوع يبدأ السبت كما في الويب (StartOfWeek Saturday)
  const weekStart = (d) => {
    const date = dateOnly(d);
    const offset = (date.getDay() + 1) % 7; // السبت=0
    return dayKey(new Date(date.getTime() - offset * 86400000));
  };
  const weeklyRows = groupBy(dailyRows, (r) => weekStart(r.label))
    .map(({ key, items }) => ({
      label: `أسبوع ${key}`,
      count: sum(items, (r) => r.count),
      newOpportunities: sum(items, (r) => r.newOpportunities),
      won: sum(items, (r) => r.won),
      completedTasks: sum(items, (r) => r.completedTasks),
    }))
    .sort((a, b) => String(a.label).localeCompare(String(b.label)));
  const weekdayNames = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
  const weekdayRows = groupBy(dailyRows, (r) => new Date(`${r.label}T00:00:00`).getDay())
    .map(({ key, items }) => ({
      label: weekdayNames[Number(key)],
      count: sum(items, (r) => r.count),
      newOpportunities: sum(items, (r) => r.newOpportunities),
      completedTasks: sum(items, (r) => r.completedTasks),
      order: Number(key),
    }))
    .sort((a, b) => a.order - b.order);
  return {
    kpis: [
      kpi('تفاعلات الفترة', interactions.length, 'count', prevSnapshot?.interactions.length),
      kpi('فرص جديدة', opportunities.length, 'count', prevSnapshot?.opportunities.length),
      kpi('فرص ناجحة', won, 'count', prevWon ?? undefined),
      kpi('مهام مكتملة', tasks.length, 'count', prevSnapshot?.tasks.length),
      kpi('معدل إغلاق الفترة', rate(won, opportunities.length), 'percent',
        prevSnapshot ? rate(prevWon, prevSnapshot.opportunities.length) : undefined),
      kpi('أيام نشطة', activeDays, 'count'),
      kpi('متوسط التفاعلات يوميًا',
        dailyRows.length ? interactions.length / dailyRows.length : 0, 'decimal'),
      kpi('متوسط الفرص الجديدة يوميًا',
        dailyRows.length ? opportunities.length / dailyRows.length : 0, 'decimal'),
      kpi('متوسط المهام المكتملة يوميًا',
        dailyRows.length ? tasks.length / dailyRows.length : 0, 'decimal'),
    ],
    sections: [
      { title: 'يومًا بيوم', rows: dailyRows },
      { title: 'أسبوعًا بأسبوع', rows: weeklyRows },
      { title: 'حسب يوم الأسبوع', rows: weekdayRows },
      {
        title: 'أكثر الفرص تواصلًا',
        rows: groupBy(interactions, (r) => r.opportunityId)
          .map(({ items }) => ({
            label: items[0].clientName || `فرصة ${items[0].opportunityId}`,
            sublabel: items[0].employeeName || null,
            count: items.length,
            value: round2(items[0].expectedValue),
          }))
          .sort((a, b) => b.count - a.count)
          .slice(0, 20),
      },
    ],
    details: opportunities.slice(0, 100).map((r) => oppDetail(r)),
    busiestDay: busiest && busiest.count > 0
      ? { date: busiest.label, interactions: busiest.count } : null,
  };
}

// 10) لوحة تحكم CRM الشاملة
function buildDashboard(snapshot, prevSnapshot, today = new Date()) {
  const opps = snapshot.opportunities;
  const prevOpps = prevSnapshot ? prevSnapshot.opportunities : null;
  const staleCutoff = new Date(dateOnly(today).getTime() - 14 * 86400000);
  const metrics = (list) => ({
    revenue: sum(list.filter((r) => isWon(r.stageId)), (r) => r.expectedValue),
    open: count(list, (r) => isOpen(r.stageId)),
    openValue: sum(list.filter((r) => isOpen(r.stageId)), (r) => r.expectedValue),
    closeRate: rate(count(list, (r) => isWon(r.stageId)), list.length),
  });
  const cur = metrics(opps);
  const prev = prevOpps ? metrics(prevOpps) : null;
  const overdue = count(opps, (r) => r.nextFollowUpDate
    && dateOnly(r.nextFollowUpDate) < dateOnly(today) && isOpen(r.stageId));
  const staleRows = opps.filter((r) => isOpen(r.stageId)
    && (!r.lastContactDate || new Date(r.lastContactDate) < staleCutoff));
  const leads = snapshot.leads || [];
  const convertedLeads = count(leads, (r) => r.convertedOpportunityId);
  const performers = employeeSections(opps, (name, items) => ({
    label: name,
    count: items.length,
    won: count(items, (r) => isWon(r.stageId)),
    value: round2(sum(items.filter((r) => isWon(r.stageId)), (r) => r.expectedValue)),
    percent: round2(rate(count(items, (r) => isWon(r.stageId)), items.length)),
  })).slice(0, 10);
  return {
    kpis: [
      kpi('إيرادات الفترة', cur.revenue, 'money', prev?.revenue),
      kpi('فرص مفتوحة', cur.open, 'count', prev?.open),
      kpi('قيمة خط الأنابيب المفتوح', cur.openValue, 'money', prev?.openValue),
      kpi('معدل الإغلاق', cur.closeRate, 'percent', prev?.closeRate),
      kpi('متابعات متأخرة', overdue, 'count'),
      kpi('تفاعلات الفترة', snapshot.interactions.length, 'count',
        prevSnapshot?.interactions.length),
      kpi('فرص راكدة (14 يومًا)', staleRows.length, 'count'),
      kpi('قيمة الفرص الراكدة', sum(staleRows, (r) => r.expectedValue), 'money'),
      kpi('عملاء محتملون', leads.length, 'count', prevSnapshot?.leads?.length),
      kpi('تم تحويلهم إلى فرص', convertedLeads, 'count'),
      kpi('مهام مكتملة', snapshot.tasks.length, 'count', prevSnapshot?.tasks.length),
    ],
    sections: [
      { title: 'خط الأنابيب حسب المرحلة', rows: stageSections(opps) },
      {
        title: 'الإيرادات شهريًا',
        rows: monthlySections(opps, (items) => ({
          count: items.length,
          won: count(items, (r) => isWon(r.stageId)),
          value: round2(sum(items.filter((r) => isWon(r.stageId)), (r) => r.expectedValue)),
        })),
      },
      {
        title: 'العملاء المحتملون شهريًا',
        rows: monthlySections(leads, (items) => ({
          count: items.length,
          converted: count(items, (r) => r.convertedOpportunityId),
        })),
      },
      {
        title: 'أسباب الخسارة',
        rows: groupBy(opps.filter((r) => isLost(r.stageId)),
          (r) => (r.lostReasonName || '').trim() || 'غير محدد')
          .map(({ key, items }) => ({
            label: key, count: items.length,
            value: round2(sum(items, (r) => r.expectedValue)),
          }))
          .sort((a, b) => b.count - a.count),
      },
      {
        title: 'المصادر',
        rows: groupBy(opps, (r) => (r.sourceName || '').trim() || 'غير محدد')
          .map(({ key, items }) => ({
            label: key, count: items.length,
            won: count(items, (r) => isWon(r.stageId)),
            value: round2(sum(items.filter((r) => isWon(r.stageId)), (r) => r.expectedValue)),
            percent: round2(rate(count(items, (r) => isWon(r.stageId)), items.length)),
          }))
          .sort((a, b) => b.value - a.value),
      },
      { title: 'أفضل المؤدين', rows: performers },
    ],
    details: opps.filter((r) => isWon(r.stageId)).slice(0, 100).map((r) => oppDetail(r)),
  };
}

// 11) المتابعات المتأخرة (حالة لحظية بلا فترة سابقة)
function buildOverdueFollowups(openRows, { asOf, minDays }) {
  const missing = count(openRows, (r) => !r.nextFollowUpDate);
  const overdue = openRows
    .filter((r) => r.nextFollowUpDate && dateOnly(r.nextFollowUpDate) < dateOnly(asOf))
    .map((r) => ({ ...r, daysOverdue: daysBetween(asOf, r.nextFollowUpDate) }))
    .filter((r) => r.daysOverdue >= minDays)
    .sort((a, b) => b.daysOverdue - a.daysOverdue);
  const threatened = sum(overdue, (r) => r.expectedValue);
  const critical = count(overdue, (r) => r.daysOverdue > 7);
  return {
    kpis: [
      kpi('متابعات متأخرة', overdue.length, 'count'),
      kpi('القيمة المهددة', threatened, 'money'),
      kpi('متوسط القيمة المهددة', overdue.length ? threatened / overdue.length : 0, 'money'),
      kpi('أقصى تأخير (يوم)', overdue.length ? Math.max(...overdue.map((r) => r.daysOverdue)) : 0, 'days'),
      kpi('متوسط التأخير (يوم)', avg(overdue, (r) => r.daysOverdue), 'days'),
      kpi('حرجة (أكثر من 7 أيام)', critical, 'count'),
      kpi('نسبة الحرجة', rate(critical, overdue.length), 'percent'),
      kpi('بلا موعد متابعة قادم', missing, 'count'),
    ],
    sections: [
      {
        title: 'حسب الموظف',
        rows: employeeSections(overdue, (name, items) => ({
          label: name, count: items.length,
          value: round2(sum(items, (r) => r.expectedValue)),
          maxDays: Math.max(...items.map((r) => r.daysOverdue)),
        })).sort((a, b) => b.count - a.count),
      },
      {
        title: 'حسب المرحلة',
        rows: groupBy(overdue, (r) => r.stageName || 'غير محدد')
          .map(({ key, items }) => ({
            label: key, count: items.length,
            value: round2(sum(items, (r) => r.expectedValue)),
            color: items[0].stageColor || null,
          }))
          .sort((a, b) => b.count - a.count),
      },
    ],
    details: overdue.slice(0, 100).map((r) => oppDetail(r, {
      sublabel: `متأخرة ${r.daysOverdue} يوم`,
      nextFollowUpDate: r.nextFollowUpDate,
      daysOverdue: r.daysOverdue,
    })),
  };
}

// 12) الفرص الراكدة
function buildStaleDeals(openRows, { asOf, minDays }) {
  const missing = count(openRows, (r) => !r.lastContactDate);
  const stale = openRows
    .map((r) => ({
      ...r,
      daysInactive: r.lastContactDate ? daysBetween(asOf, r.lastContactDate) : null,
    }))
    .filter((r) => r.daysInactive !== null && r.daysInactive >= minDays)
    .sort((a, b) => b.daysInactive - a.daysInactive);
  const threatened = sum(stale, (r) => r.expectedValue);
  const critical = count(stale, (r) => r.daysInactive > 30);
  return {
    kpis: [
      kpi('فرص راكدة', stale.length, 'count'),
      kpi('القيمة المهددة', threatened, 'money'),
      kpi('أقصى ركود (يوم)', stale.length ? Math.max(...stale.map((r) => r.daysInactive)) : 0, 'days'),
      kpi('متوسط الركود (يوم)', avg(stale, (r) => r.daysInactive), 'days'),
      kpi('حرجة (أكثر من 30 يومًا)', critical, 'count'),
      kpi('نسبة الحرجة', rate(critical, stale.length), 'percent'),
      kpi('متوسط القيمة المهددة', stale.length ? threatened / stale.length : 0, 'money'),
      kpi('بلا أي تواصل مسجل', missing, 'count'),
    ],
    sections: [
      {
        title: 'حسب الموظف',
        rows: employeeSections(stale, (name, items) => ({
          label: name, count: items.length,
          value: round2(sum(items, (r) => r.expectedValue)),
          maxDays: Math.max(...items.map((r) => r.daysInactive)),
        })).sort((a, b) => b.value - a.value),
      },
      {
        title: 'حسب المرحلة',
        rows: groupBy(stale, (r) => r.stageName || 'غير محدد')
          .map(({ key, items }) => ({
            label: key, count: items.length,
            value: round2(sum(items, (r) => r.expectedValue)),
            color: items[0].stageColor || null,
          }))
          .sort((a, b) => b.count - a.count),
      },
    ],
    details: stale.slice(0, 100).map((r) => oppDetail(r, {
      sublabel: `بلا تواصل منذ ${r.daysInactive} يوم`,
      lastContactDate: r.lastContactDate,
      daysInactive: r.daysInactive,
    })),
  };
}

// ─── التقويم: تجميع أحداث الشهر وعدّاداته (MyCalendar) ───
function buildCalendar(events, { monthStart, today = new Date() }) {
  const monthEnd = new Date(monthStart.getFullYear(), monthStart.getMonth() + 1, 0);
  const inMonth = events.filter((e) => {
    const d = dateOnly(e.date);
    return d >= dateOnly(monthStart) && d <= monthEnd;
  });
  const completed = count(inMonth, (e) => e.status === 'Completed');
  const active = inMonth.filter((e) => e.status !== 'Completed' && e.status !== 'Cancelled');
  const days = groupBy(active, (e) => dayKey(e.date))
    .map(({ key, items }) => ({
      date: key,
      events: [...items].sort((a, b) => String(a.time || '').localeCompare(String(b.time || ''))),
    }))
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));
  return {
    counters: {
      clientTasks: count(active, (e) => !e.isLeadTask),
      leadTasks: count(active, (e) => e.isLeadTask),
      todayTasks: count(active, (e) => dayKey(e.date) === dayKey(today)),
      completedMonthTasks: completed,
      totalMonthTasks: completed + active.length,
      progressPercent: completed + active.length > 0
        ? Math.round((completed / (completed + active.length)) * 100) : 0,
    },
    days,
  };
}

// ─── ملف العميل الموحد: إحصاءات وخط زمني (CrmCustomerProfile) ───
function buildClientFileStats({ opportunities, interactions, tasks, invoices }) {
  const won = count(opportunities, (o) => o.stageName === 'Won' || o.stageNameAr === 'تم البيع');
  const pipelineValue = sum(
    opportunities.filter((o) => !['Won', 'Lost'].includes(o.stageName)
      && !['تم البيع', 'خسارة'].includes(o.stageNameAr)),
    (o) => o.expectedValue,
  );
  const lastContact = interactions.length
    ? interactions.map((i) => new Date(i.interactionDate)).sort((a, b) => b - a)[0] : null;
  const today = dateOnly(new Date());
  const nextFollowUp = interactions
    .filter((i) => i.nextFollowUpDate && dateOnly(i.nextFollowUpDate) >= today)
    .map((i) => new Date(i.nextFollowUpDate))
    .sort((a, b) => a - b)[0] || null;
  const stageGroups = groupBy(opportunities,
    (o) => `${o.stageNameAr || o.stageName || 'أخرى'}|${o.stageColor || ''}`)
    .map(({ items }) => ({
      name: items[0].stageNameAr || items[0].stageName || 'أخرى',
      color: items[0].stageColor || null,
      count: items.length,
    }))
    .sort((a, b) => b.count - a.count);
  const stats = {
    opportunitiesCount: opportunities.length,
    wonCount: won,
    winRate: opportunities.length
      ? Math.round((won / opportunities.length) * 100) : 0,
    pipelineValue: round2(pipelineValue),
    activeTaskCount: count(tasks, (t) => t.status !== 'Completed' && t.status !== 'Cancelled'),
    interactionsCount: interactions.length,
    lastContactDate: lastContact,
    nextFollowUpDate: nextFollowUp,
    stageGroups,
  };
  if (invoices) {
    const totalSales = sum(invoices, (i) => i.grandTotal);
    const totalPaid = sum(invoices, (i) => i.paidAmount);
    stats.totalSales = round2(totalSales);
    stats.totalPaid = round2(totalPaid);
    stats.totalRemaining = round2(totalSales - totalPaid);
  }
  return stats;
}

function buildClientTimeline({ opportunities, interactions, tasks, invoices, quotations }) {
  const activities = [];
  for (const o of opportunities) {
    activities.push({
      date: o.createdAt, type: 'Opportunity', badge: 'فرصة بيعية',
      title: `فرصة بيعية جديدة: ${o.interestedProduct || 'غير محدد'}`,
      description: `القيمة المتوقعة: ${round2(o.expectedValue)} ج.م — المرحلة الحالية: ${o.stageNameAr || o.stageName || '—'}`,
      color: o.stageColor || null, opportunityId: o.opportunityId,
    });
  }
  for (const i of interactions) {
    activities.push({
      date: i.interactionDate, type: 'Interaction', badge: 'تواصل ومتابعة',
      title: `تسجيل تواصل بواسطة ${i.employeeName || i.createdBy || '—'}`,
      description: i.summary || 'لا يوجد ملخص مكالمة',
      opportunityId: i.opportunityId,
    });
  }
  for (const t of tasks) {
    activities.push({
      date: t.dueDate, type: 'Task', badge: 'مهمة عمل',
      title: `مهمة متابعة: ${t.taskDescription || '—'}`,
      description: `مخصصة إلى: ${t.assignedToName || '—'} — حالة المهمة: ${t.status === 'Completed' ? 'مكتملة' : 'نشطة معلقة'}`,
      opportunityId: t.opportunityId,
    });
  }
  for (const inv of invoices || []) {
    const statusText = String(inv.invoiceStatus || '').toLowerCase() === 'paid'
      ? 'مدفوعة بالكامل'
      : String(inv.invoiceStatus || '').toLowerCase() === 'partiallypaid'
        ? 'مدفوعة جزئيًا' : 'غير مدفوعة';
    activities.push({
      date: inv.transactionDate, type: 'Invoice', badge: 'فاتورة مالية',
      title: `إصدار فاتورة مبيعات رقم ${inv.transactionId}`,
      description: `القيمة الإجمالية: ${round2(inv.grandTotal)} ج.م — المسدد: ${round2(inv.paidAmount)} ج.م — حالة السداد: ${statusText}`,
      transactionId: inv.transactionId,
    });
  }
  const quotationStatusText = {
    Draft: 'مسودة تطلب مراجعة',
    Sent: 'تم الإرسال والانتظار للعميل',
    Accepted: 'مقبول من العميل',
    Rejected: 'مرفوض من العميل',
    Converted: 'تم التأكيد وتحويله لفاتورة مبيعات',
    Expired: 'انتهت صلاحية العرض',
  };
  for (const q of quotations || []) {
    activities.push({
      date: q.quotationDate, type: 'Quotation', badge: 'عرض سعر رسمي',
      title: `عرض سعر جديد ${q.referenceNumber || q.quotationId}`,
      description: `القيمة المعروضة: ${round2(q.grandTotal ?? q.totalAmount)} ج.م — حالة الطلب: ${quotationStatusText[q.status] || q.status || '—'}`,
      quotationId: q.quotationId,
    });
  }
  return activities.sort((a, b) => new Date(b.date) - new Date(a.date));
}

module.exports = {
  WON_STAGE_ID,
  LOST_STAGE_IDS,
  isWon,
  isLost,
  isOpen,
  previousRange,
  normalizeArabic,
  phoneDigits,
  REPORTS,
  reportByKey,
  defaultRange,
  builders: {
    pipeline: buildPipeline,
    revenue: buildRevenue,
    'win-rate': buildWinRate,
    'employee-performance': buildEmployeePerformance,
    'lost-reasons': buildLostReasons,
    'source-roi': buildSourceRoi,
    'contact-methods': buildContactMethods,
    'lead-conversion': buildLeadConversion,
    'daily-activity': buildDailyActivity,
    dashboard: buildDashboard,
    'overdue-followups': buildOverdueFollowups,
    'stale-deals': buildStaleDeals,
  },
  buildCalendar,
  buildClientFileStats,
  buildClientTimeline,
};
