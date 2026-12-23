// ═══════════════════════════════════════════════════════════
// لوحة التسويق — حساب نقي بمرآة MarketingDashboardService
// في بلازور (القمع والبطاقات والحملات والمصادر والمستهدف
// والتنبيهات والمؤشر والاتجاهات وتارجيت الموظفين).
// الصفوف الخام تأتي من marketing.queries؛ هنا لا قاعدة بيانات.
// ═══════════════════════════════════════════════════════════

const MONTHLY_TARGET = 3000000;
const DEFAULT_TARGETS = [
  ['لييدز', 500],
  ['تم التواصل', 300],
  ['عملاء مؤهلين', 150],
  ['صفقات مغلقة', 30],
  ['إيرادات', 3000000],
];

const num = (v) => Number(v) || 0;
const sum = (rows, fn) => rows.reduce((s, r) => s + num(fn(r)), 0);
const count = (rows, fn) => rows.reduce((s, r) => s + (fn(r) ? 1 : 0), 0);
const round1 = (v) => Math.round(v * 10) / 10;
const fmtInt = (v) => Math.round(num(v)).toLocaleString('en-US');
const fmt1 = (v) => num(v).toFixed(1);

function fmtMoney(v) {
  v = num(v);
  if (v >= 1000000) return `${(v / 1000000).toFixed(1)}M`;
  if (v >= 1000) return `${(v / 1000).toFixed(1)}K`;
  return fmtInt(v);
}

function deltaPct(cur, prev) {
  return prev !== 0 ? ((cur - prev) / prev) * 100 : null;
}

function leadSourceId(l) {
  const fid = parseInt(l.FormId, 10);
  if (Number.isInteger(fid) && String(fid) === String(l.FormId).trim()
    && fid >= 1 && fid <= 20) return fid;
  switch (String(l.Platform || '').trim().toLowerCase()) {
    case 'fb': case 'facebook': case 'فيسبوك': return 2;
    case 'ig': case 'instagram': case 'انستجرام': case 'انستا': return 5;
    case 'google': case 'جوجل': return 7;
    case 'tiktok': case 'تيك توك': return 8;
    default: return null;
  }
}

function sourceOfExpense(text) {
  const t = String(text || '').toLowerCase();
  if (t.includes('فيسبوك') || t.includes('فيس بوك') || t.includes('facebook') || t.includes('fb')) return 2;
  if (t.includes('انستجرام') || t.includes('انستا') || t.includes('instagram') || t.includes('ig')) return 5;
  if (t.includes('تيك توك') || t.includes('tiktok')) return 8;
  if (t.includes('جوجل') || t.includes('google')) return 7;
  if (t.includes('واتساب') || t.includes('whatsapp') || t.includes('wa')) return 1;
  return null;
}

function channelOfExpense(text) {
  const t = String(text || '').toLowerCase();
  if (t.includes('فيسبوك') || t.includes('فيس بوك') || t.includes('facebook') || t.includes('fb')) return 'fb';
  if (t.includes('انستجرام') || t.includes('انستا') || t.includes('instagram') || t.includes('ig')) return 'ig';
  if (t.includes('واتساب') || t.includes('whatsapp') || t.includes('wa')) return 'whatsapp';
  if (t.includes('ترافيك') || t.includes('traffic')) return 'traffic';
  return 'other';
}

function channelOfSource(sourceId) {
  switch (sourceId) {
    case 2: return 'fb';
    case 5: return 'ig';
    case 1: return 'whatsapp';
    case 4: return 'traffic';
    default: return 'other';
  }
}

function channelName(key) {
  return {
    fb: 'فيسبوك', ig: 'انستجرام', whatsapp: 'واتساب',
    traffic: 'Traffic', other: 'أخرى',
  }[key] || 'الكل';
}

function buildGaugeStyle(percent) {
  const normalized = Math.max(0, Math.min(100, num(percent)));
  const deg = normalized * 3.6;
  const color = normalized >= 100 ? '#15965e'
    : normalized >= 75 ? '#35a86d'
      : normalized >= 50 ? '#efa21b' : '#d93445';
  return `background:conic-gradient(${color} 0deg ${deg.toFixed(1)}deg, #e8edf3 ${deg.toFixed(1)}deg 360deg);`;
}

function buildKpis(m) {
  const cplThreshold = 1000;
  const custConv = m.leads > 0 ? (m.customers / m.leads) * 100 : 0;
  const prevCustConv = m.prevLeads > 0 ? (m.prevCustomers / m.prevLeads) * 100 : 0;
  return [
    { Key: 'leads', Label: 'إجمالي المحتملين', Value: fmtInt(m.leads), Delta: deltaPct(m.leads, m.prevLeads), Color: '#8b5cf6', Icon: 'person_search' },
    { Key: 'contacted', Label: 'تم التواصل', Value: fmtInt(m.contacted), Delta: deltaPct(m.contacted, m.prevContacted), Color: '#3b82f6', Icon: 'phone_in_talk' },
    { Key: 'qualified', Label: 'مؤهل', Value: fmtInt(m.qualified), Delta: deltaPct(m.qualified, m.prevQualified), Color: '#7447c6', Icon: 'verified' },
    { Key: 'conv', Label: 'تحويل ليد → فرصة', Value: `${fmt1(m.convRate)}%`, Delta: deltaPct(m.convRate, m.prevConvRate), Color: '#0ea5e9', Icon: 'conv' },
    { Key: 'custconv', Label: 'تحويل ليد → عميل', Value: `${fmt1(custConv)}%`, Delta: deltaPct(custConv, prevCustConv), Color: '#10b981', Icon: 'swap_horiz' },
    { Key: 'progress', Label: 'فرص البيع', Value: fmtInt(m.inProgress), Delta: deltaPct(m.inProgress, m.prevInProgress), Color: '#f59e0b', Icon: 'trending_up' },
    { Key: 'deals', Label: 'صفقات مغلقة', Value: fmtInt(m.deals), Delta: deltaPct(m.deals, m.prevDeals), Color: '#ef4444', Icon: 'handshake' },
    { Key: 'customers', Label: 'العملاء', Value: fmtInt(m.customers), Sub: 'مرتبطين بفرص تم بيع', Delta: deltaPct(m.customers, m.prevCustomers), Color: '#14b8a6', Icon: 'groups' },
    { Key: 'revenue', Label: 'الإيرادات', Value: fmtMoney(m.revenue), IsMoney: true, Delta: deltaPct(m.revenue, m.prevRevenue), Color: '#2563eb', Icon: 'savings' },
    { Key: 'spend', Label: 'الإنفاق الإعلاني', Value: fmtMoney(m.spendF), IsMoney: true, Delta: deltaPct(m.spendF, m.prevSpendF), Color: '#f472b6', Icon: 'campaign' },
    {
      Key: 'cpl', Label: 'تكلفة اللييد CPL', Value: fmtMoney(m.cpl), IsMoney: true,
      Delta: deltaPct(m.cpl, m.prevCpl), GoodWhenUp: false, Color: '#f59e0b', Icon: 'payments',
      Sub: m.cpl > cplThreshold ? 'مرتفعة 🔴' : 'منخفضة 🟢',
      SubClass: m.cpl > cplThreshold ? 'sub-bad' : 'sub-good',
    },
    { Key: 'cac', Label: 'تكلفة العميل CAC', Value: fmtMoney(m.cac), IsMoney: true, Delta: deltaPct(m.cac, m.prevCac), GoodWhenUp: false, Color: '#14b8a6', Icon: 'person_add' },
    { Key: 'roas', Label: 'العائد ROAS', Value: `${fmt1(m.roas)}x`, Delta: deltaPct(m.roas, m.prevRoas), Color: '#16a34a', Icon: 'trending_up' },
  ].map((k) => ({ Sub: '', SubClass: '', GoodWhenUp: true, IsMoney: false, TooltipRows: [], ...k }));
}

function buildFunnel(leads, rejected, qualified, inProgress, deals) {
  const stages = [
    ['إجمالي اللييدز', 'كل المحتملين', leads, false, '#1769d5', '#e8f1fd'],
    ['مرفوض', 'من جدول اللييدز', rejected, true, '#e11d48', '#ffe4e6'],
    ['محوّل لفرصة', 'ليدز محوّلة في الفترة', qualified, false, '#0e9488', '#e6fffa'],
    ['فرص بيع', 'عالي الاهتمام + معلق', inProgress, false, '#f59e0b', '#fef3c7'],
    ['تم البيع', 'المرحلة 3 + فاتورة', deals, false, '#7c3aed', '#f3e8ff'],
  ];
  return stages.map(([name, sub, cnt, isSide, color, soft], i) => {
    let drop = null;
    if (i === 0 || isSide) drop = null;
    else if (i === 2) drop = stages[0][2] > 0 ? round1(100 - (cnt / stages[0][2]) * 100) : null;
    else drop = stages[i - 1][2] > 0 ? round1(100 - (cnt / stages[i - 1][2]) * 100) : null;
    return {
      Step: i + 1, Name: name, Sub: sub, Count: cnt,
      PercentOfFirst: leads > 0 ? round1((cnt / leads) * 100) : 0,
      Retention: drop != null ? 100 - drop : null,
      DropOff: drop, IsSideStage: isSide, Color: color, ColorSoft: soft,
    };
  });
}

function campaignNameOf(l) {
  if (String(l.AdSetName || '').trim()) return l.AdSetName;
  if (String(l.AdName || '').trim()) return l.AdName;
  return 'غير محدد';
}

function buildCampaigns(leads) {
  const groups = new Map();
  for (const l of leads) {
    const name = campaignNameOf(l);
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(l);
  }
  return [...groups.entries()].map(([name, rows]) => {
    const qualified = count(rows, (l) => l.IsConverted);
    return {
      Name: name,
      Leads: rows.length,
      Contacted: count(rows, (l) => l.LeadStatus === 'تم التواصل'),
      Qualified: qualified,
      Deals: 0,
      Rate: rows.length > 0 ? round1((qualified / rows.length) * 100) : 0,
    };
  }).sort((a, b) => b.Leads - a.Leads);
}

function buildChannels(sources, leads, opps, expenses, channelFilter) {
  const colors = {
    1: '#25d366', 2: '#1877f2', 3: '#22c55e', 4: '#f97316',
    5: '#e4405f', 6: '#f59e0b', 7: '#4285f4', 8: '#010101',
  };
  const result = [];
  for (const src of sources) {
    if (channelFilter !== 'all' && channelOfSource(src.SourceID) !== channelFilter) continue;
    const srcLeads = leads.filter((l) => leadSourceId(l) === src.SourceID);
    const srcOpps = opps.filter((o) => o.SourceID === src.SourceID);
    const srcSpend = sum(
      expenses.filter((e) => sourceOfExpense(`${e.Notes || ''} ${e.ExpenseName || ''}`) === src.SourceID),
      (e) => e.Amount,
    );
    if (srcLeads.length === 0 && srcOpps.length === 0 && srcSpend === 0) continue;
    result.push({
      Key: String(src.SourceID),
      Name: String(src.SourceNameAr || '').trim() ? src.SourceNameAr : src.SourceName,
      Color: colors[src.SourceID] || '#94a3b8',
      Leads: srcLeads.length,
      Contacted: count(srcLeads, (l) => l.LeadStatus === 'تم التواصل'),
      Qualified: count(srcLeads, (l) => l.IsConverted),
      Customers: count(srcOpps, (o) => o.StageID === 3 && o.TransactionID != null),
      Spend: srcSpend,
      Cpl: srcLeads.length > 0 ? srcSpend / srcLeads.length : 0,
      Cac: 0,
      IsTotal: false,
    });
  }
  const totalSpend = sum(expenses, (e) => e.Amount);
  const totalCust = count(opps, (o) => o.StageID === 3 && o.TransactionID != null);
  result.push({
    Key: 'total', Name: 'الإجمالي', Color: '#0f172a',
    Leads: leads.length,
    Contacted: count(leads, (l) => l.LeadStatus === 'تم التواصل'),
    Qualified: count(leads, (l) => l.IsConverted),
    Customers: totalCust,
    Spend: totalSpend,
    Cpl: leads.length > 0 ? totalSpend / leads.length : 0,
    Cac: totalCust > 0 ? totalSpend / totalCust : 0,
    IsTotal: true,
  });
  return result;
}

function buildTargets(months, leads, contacted, qualified, deals, revenue) {
  const actuals = {
    'لييدز': leads, 'تم التواصل': contacted, 'عملاء مؤهلين': qualified,
    'صفقات مغلقة': deals, 'إيرادات': revenue,
  };
  return DEFAULT_TARGETS.map(([metric, target]) => {
    const actual = actuals[metric] || 0;
    let goal; let targetText;
    if (metric === 'عملاء مؤهلين') {
      goal = Math.round(leads * 0.60);
      targetText = `60% (${fmtInt(goal)})`;
    } else {
      const scaled = metric === 'إيرادات' ? MONTHLY_TARGET * months : target * months;
      goal = scaled;
      targetText = metric === 'إيرادات' ? fmtMoney(scaled) : fmtInt(scaled);
    }
    const percent = goal > 0 ? (actual / goal) * 100 : 0;
    return {
      Metric: metric, Target: targetText,
      Actual: metric === 'إيرادات' ? fmtMoney(actual) : fmtInt(actual),
      Percent: percent, Achieved: percent >= 100,
    };
  });
}

function buildAlerts(roas, custConvRate, contactRate, cac, leads, customers) {
  const alerts = [];
  if (roas > 0) {
    alerts.push(roas >= 4
      ? { Type: 'good', Text: 'العائد على الإنفاق ممتاز', Detail: `${fmt1(roas)}x — أعلى من المستهدف (4x)` }
      : { Type: 'bad', Text: 'العائد على الإنفاق منخفض', Detail: `${fmt1(roas)}x — أقل من المستهدف (4x)` });
  }
  if (leads > 0) {
    alerts.push(custConvRate >= 10
      ? { Type: 'good', Text: 'معدل التحويل للعميل ممتاز', Detail: `${fmt1(custConvRate)}% من اللييدز اتحولوا عملاء دفعوا (المستهدف 10%+)` }
      : { Type: 'warn', Text: 'معدل التحويل للعميل منخفض', Detail: `${fmt1(custConvRate)}% فقط اتحولوا عملاء (المستهدف 10%+)` });
    alerts.push(contactRate >= 50
      ? { Type: 'good', Text: 'نسبة التواصل ممتازة', Detail: `${fmt1(contactRate)}% من اللييدز تم التواصل معهم` }
      : { Type: 'warn', Text: 'نسبة التواصل منخفضة', Detail: `${fmt1(contactRate)}% (المستهدف 50%+)` });
  }
  if (customers > 0 && cac > 0) {
    alerts.push({
      Type: cac > 15000 ? 'bad' : 'info',
      Text: 'تكلفة اكتساب العميل CAC',
      Detail: `${fmtInt(cac)} ج لكل عميل جديد`,
    });
  }
  if (leads > 0 && customers === 0) {
    alerts.push({
      Type: 'bad', Text: 'لا يوجد عملاء في هذه الفترة!',
      Detail: `${leads} ليد بدون أي تحويل لعميل — راجع جودة الليدز والمبيعات`,
    });
  }
  return alerts.slice(0, 5);
}

function buildScore(roas, custConvRate, cac, contactRate, leadConvRate, leads, customers, revenue, periodTarget) {
  const components = [];
  const add = (label, earned, weight, detail) => components.push({
    Label: label, Earned: round1(earned), Weight: weight, Detail: detail,
    Points: Math.round((round1(earned) * weight / 10) * 100) / 100,
  });
  add('تحويل ليد → عميل', Math.min(10, (custConvRate / 6) * 10), 25,
    `${fmt1(custConvRate)}% من مستهدف 6%`);
  add('تكلفة العميل CAC',
    (customers === 0 || cac <= 0) ? 0 : Math.min(10, (15000 / cac) * 10), 15,
    customers > 0 ? `${fmtInt(cac)}ج — الكاملة عند ≤${fmtInt(15000)}ج` : 'لا يوجد عملاء');
  add('العائد ROAS', Math.min(10, (roas / 4) * 10), 20,
    `${fmt1(roas)}x من مستهدف 4.0x`);
  add('إنجاز تارجت الإيراد',
    periodTarget > 0 ? Math.min(10, (revenue / periodTarget) * 10) : 0, 20,
    `${fmtMoney(revenue)} من ${fmtMoney(periodTarget)} (${fmt1(periodTarget > 0 ? (revenue / periodTarget) * 100 : 0)}%)`);
  add('نسبة التواصل', Math.min(10, (contactRate / 50) * 10), 10,
    `${fmt1(contactRate)}% من مستهدف 50%`);
  add('نسبة التأهيل (ليد→فرصة)', Math.min(10, (leadConvRate / 25) * 10), 10,
    `${fmt1(leadConvRate)}% من مستهدف 25%`);

  let score = round1(sum(components, (c) => c.Points) / 10);
  const capped = customers === 0 || revenue === 0;
  if (capped) score = Math.min(score, 4.0);
  const [label, cls] = score >= 9 ? ['ممتاز', 'score-excellent']
    : score >= 8 ? ['جيد جداً', 'score-vgood']
      : score >= 7 ? ['جيد', 'score-good']
        : score >= 6 ? ['يحتاج تحسين', 'score-needs']
          : ['ضعيف', 'score-poor'];
  return { score, label, cls, capped, components };
}

const ARABIC_MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو',
  'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
const DAY = 86400000;
const ddmm = (d) => `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`;

function buildBuckets(from, to) {
  const days = Math.round((to - from) / DAY) + 1;
  const buckets = [];
  if (days <= 45) {
    for (let d = new Date(from); d <= to; d = new Date(d.getTime() + DAY)) {
      buckets.push([ddmm(d), new Date(d), new Date(d.getTime() + DAY)]);
    }
  } else if (days <= 200) {
    // بداية الأسبوع الاثنين كما في بلازور
    const offset = ((from.getDay() + 6) % 7);
    let start = new Date(from.getTime() - offset * DAY);
    while (start <= to) {
      const end = new Date(start.getTime() + 7 * DAY);
      if (end > from) {
        const s = start < from ? from : start;
        const e = end > new Date(to.getTime() + DAY) ? new Date(to.getTime() + DAY) : end;
        buckets.push([`أسبوع ${ddmm(s)}`, s, e]);
      }
      start = end;
    }
  } else {
    let m = new Date(from);
    while (m <= to) {
      const end = new Date(m.getFullYear(), m.getMonth() + 1, m.getDate());
      const s = m < from ? from : m;
      const e = end > new Date(to.getTime() + DAY) ? new Date(to.getTime() + DAY) : end;
      buckets.push([`${ARABIC_MONTHS[m.getMonth()]} ${String(m.getFullYear()).slice(2)}`, s, e]);
      m = end;
    }
  }
  return buckets;
}

function buildTrends(leads, expenses, sales, from, to) {
  const inBucket = (value, start, end) => {
    if (!value) return false;
    const d = new Date(value);
    return d >= start && d < end;
  };
  const leadsTrend = []; const convTrend = [];
  const cplTrend = []; const roasTrend = [];
  for (const [label, start, end] of buildBuckets(from, to)) {
    const bLeads = leads.filter((l) => inBucket(l.LeadDate, start, end));
    const bQualified = count(bLeads, (l) => l.IsConverted);
    const bExpense = sum(expenses.filter((e) => inBucket(e.ExpenseDate, start, end)), (e) => e.Amount);
    const bRevenue = sum(sales.filter((s) => inBucket(s.TransactionDate, start, end)), (s) => s.NetTotalAmount);
    leadsTrend.push({ Label: label, Value: bLeads.length });
    convTrend.push({ Label: label, Value: bLeads.length > 0 ? round1((bQualified / bLeads.length) * 100) : 0 });
    cplTrend.push({ Label: label, Value: bLeads.length > 0 ? Math.round(bExpense / bLeads.length) : 0 });
    roasTrend.push({ Label: label, Value: bExpense > 0 ? Math.round((bRevenue / bExpense) * 100) / 100 : 0 });
  }
  return { leadsTrend, convTrend, cplTrend, roasTrend };
}

// المدخل الرئيس: rows = { leads, prevLeads, opps, prevOpps, sales,
// prevSales, expenses, prevExpenses, sources, salesUsers,
// employeeNames: Map, partyNames: Map }
function computeDashboard(rows, dateFrom, dateTo, channel = 'all') {
  const from = new Date(dateFrom); from.setHours(0, 0, 0, 0);
  const to = new Date(dateTo); to.setHours(0, 0, 0, 0);
  let months = (to.getFullYear() - from.getFullYear()) * 12
    + (to.getMonth() - from.getMonth()) + 1;
  if (months < 1) months = 1;
  const periodTarget = MONTHLY_TARGET * months;

  const channelFilter = (sourceId) => channel === 'all' || channelOfSource(sourceId) === channel;
  const leadFilter = (l) => channel === 'all' || channelOfSource(leadSourceId(l)) === channel;
  const leads = rows.leads.filter(leadFilter);
  const prevLeads = rows.prevLeads.filter(leadFilter);
  const opps = rows.opps.filter((o) => channelFilter(o.SourceID));
  const prevOpps = rows.prevOpps.filter((o) => channelFilter(o.SourceID));

  const spend = sum(rows.expenses, (e) => e.Amount);
  const prevSpend = sum(rows.prevExpenses, (e) => e.Amount);
  const spendOf = (list) => (channel === 'all' ? sum(list, (e) => e.Amount)
    : sum(list.filter((e) => channelOfExpense(`${e.Notes || ''} ${e.ExpenseName || ''}`) === channel), (e) => e.Amount));
  const spendF = spendOf(rows.expenses);
  const prevSpendF = spendOf(rows.prevExpenses);

  const leadsCount = leads.length;
  const prevLeadsCount = prevLeads.length;
  const rejected = count(leads, (l) => l.LeadStatus === 'مرفوض');
  const contacted = count(leads, (l) => l.LeadStatus === 'تم التواصل');
  const prevContacted = count(prevLeads, (l) => l.LeadStatus === 'تم التواصل');

  const prevStage1Ids = new Set(prevOpps.filter((o) => o.StageID === 1).map((o) => o.OpportunityID));
  const qualified = count(leads, (l) => l.IsConverted && l.ConvertedOpportunityId != null);
  const prevQualified = count(prevLeads, (l) => l.IsConverted
    && l.ConvertedOpportunityId != null && prevStage1Ids.has(l.ConvertedOpportunityId));

  const inProgress = count(opps, (o) => o.StageID === 7 || o.StageID === 9);
  const prevInProgress = count(prevOpps, (o) => o.StageID === 2 || o.StageID === 7);
  const deals = count(opps, (o) => o.StageID === 3 && o.TransactionID != null);
  const prevDeals = count(prevOpps, (o) => o.StageID === 3 && o.TransactionID != null);

  const linkedIds = new Set(opps.filter((o) => o.StageID === 3 && o.TransactionID != null).map((o) => o.TransactionID));
  const prevLinkedIds = new Set(prevOpps.filter((o) => o.StageID === 3 && o.TransactionID != null).map((o) => o.TransactionID));
  const linkedSales = rows.sales.filter((s) => linkedIds.has(s.TransactionID));
  const prevLinkedSales = rows.prevSales.filter((s) => prevLinkedIds.has(s.TransactionID));
  const revenue = sum(linkedSales, (s) => s.NetTotalAmount);
  const prevRevenue = sum(prevLinkedSales, (s) => s.NetTotalAmount);
  const customers = new Set(linkedSales.map((s) => s.PartyID)).size;
  const prevCustomers = new Set(prevLinkedSales.map((s) => s.PartyID)).size;

  const cpl = leadsCount > 0 ? spendF / leadsCount : 0;
  const cac = customers > 0 ? spendF / customers : 0;
  const roas = spendF > 0 ? revenue / spendF : 0;
  const prevCpl = prevLeadsCount > 0 ? prevSpendF / prevLeadsCount : 0;
  const prevCac = prevCustomers > 0 ? prevSpendF / prevCustomers : 0;
  const prevRoas = prevSpendF > 0 ? prevRevenue / prevSpendF : 0;
  const convRate = leadsCount > 0 ? (qualified / leadsCount) * 100 : 0;
  const contactRate = leadsCount > 0 ? (contacted / leadsCount) * 100 : 0;
  const prevConvRate = prevLeadsCount > 0 ? (prevQualified / prevLeadsCount) * 100 : 0;

  // تارجيت الموظفين
  const salesUsers = rows.salesUsers || [];
  const salesEmployeeCount = Math.max(salesUsers.length, 1);
  const perEmployeeTarget = Math.max(1, Math.round((MONTHLY_TARGET / salesEmployeeCount) * months));
  const employeeTargets = salesUsers.map((su) => {
    const empId = su.EmployeeId || 0;
    const empName = empId !== 0 && rows.employeeNames.has(empId)
      ? rows.employeeNames.get(empId) : `موظف (${su.UserId})`;
    const empInvoiceIds = new Set(opps
      .filter((o) => o.StageID === 3 && o.TransactionID != null && o.EmployeeID === empId)
      .map((o) => o.TransactionID));
    const empRevenue = sum(rows.sales.filter((s) => empInvoiceIds.has(s.TransactionID)), (s) => s.NetTotalAmount);
    const percent = perEmployeeTarget > 0 ? (empRevenue / perEmployeeTarget) * 100 : 0;
    return {
      EmployeeId: empId !== 0 ? empId : su.UserId,
      EmployeeName: empName,
      TargetAmount: perEmployeeTarget,
      ActualAmount: empRevenue,
      Percent: round1(percent),
      GaugeStyle: buildGaugeStyle(percent),
      StatusClass: percent >= 100 ? 'good' : percent >= 50 ? 'warn' : 'bad',
      StatusText: percent >= 100 ? 'ممتاز' : percent >= 50 ? 'قريب من الهدف' : 'متأخر',
    };
  }).sort((a, b) => b.Percent - a.Percent);

  const dealTooltipRows = linkedSales
    .slice()
    .sort((a, b) => num(b.NetTotalAmount) - num(a.NetTotalAmount))
    .map((s) => ({
      Name: rows.partyNames.get(s.PartyID) || `عميل #${s.PartyID}`,
      Amount: num(s.NetTotalAmount),
      InvoiceReference: s.ReferenceNumber || null,
    }));

  const kpis = buildKpis({
    spendF, prevSpendF, leads: leadsCount, prevLeads: prevLeadsCount,
    cpl, prevCpl, contacted, prevContacted, qualified, prevQualified,
    inProgress, prevInProgress, deals, prevDeals, customers, prevCustomers,
    cac, prevCac, revenue, prevRevenue, roas, prevRoas, convRate, prevConvRate,
  });
  for (const k of kpis) if (k.Key === 'deals') k.TooltipRows = dealTooltipRows;
  const deltas = kpis.filter((k) => k.Delta != null).map((k) => k.Delta);
  const overallDelta = deltas.length ? sum(deltas, (d) => d) / deltas.length : 0;

  const campaigns = buildCampaigns(leads);
  const vsDrop = (a, b) => (a > 0 ? round1(100 - (b / a) * 100) : 0);
  const vsHealthy = qualified > 0 && customers > 0 && (customers / qualified) * 100 >= 10;
  const custConvRate = leadsCount > 0 ? (customers / leadsCount) * 100 : 0;
  const score = buildScore(roas, custConvRate, cac, contactRate, convRate,
    leadsCount, customers, revenue, periodTarget);
  const trends = buildTrends(rows.leads, rows.expenses, rows.sales, from, to);
  const companyPercent = periodTarget > 0 ? (revenue / periodTarget) * 100 : 0;

  return {
    DateFrom: from.toISOString(),
    DateTo: to.toISOString(),
    Channel: channel,
    ChannelName: channelName(channel),
    OverallDelta: overallDelta,
    Funnel: buildFunnel(leadsCount, rejected, qualified, inProgress, deals),
    Kpis: kpis,
    TopCampaigns: campaigns.slice()
      .sort((a, b) => (b.Qualified - a.Qualified) || (b.Leads - a.Leads)).slice(0, 5),
    WorstCampaigns: campaigns.filter((c) => c.Leads > 0)
      .sort((a, b) => (a.Qualified - b.Qualified) || (a.Leads - b.Leads)).slice(0, 5),
    Channels: buildChannels(rows.sources, leads, opps, rows.expenses, channel),
    Targets: buildTargets(months, leadsCount, contacted, qualified, deals, revenue),
    MonthlySalesTarget: periodTarget,
    SalesEmployeeCount: salesUsers.length,
    PerEmployeeMonthlyTarget: Math.max(1, Math.round(periodTarget / salesEmployeeCount)),
    CompanyActualRevenue: revenue,
    CompanyTargetPercent: companyPercent,
    CompanyGaugeStyle: buildGaugeStyle(companyPercent),
    EmployeeTargets: employeeTargets,
    VsSales: {
      Leads: leadsCount, Contacted: contacted, Qualified: qualified,
      Opportunities: opps.length, Customers: customers,
      SalesInvoices: linkedSales.length, SalesValue: revenue,
      ContactedRate: contactRate, QualifiedRate: convRate,
      ContactedDrop: vsDrop(leadsCount, contacted),
      QualifiedDrop: vsDrop(contacted, qualified),
      OpportunitiesDrop: vsDrop(qualified, opps.length),
      CustomersDrop: vsDrop(opps.length, customers),
      StatusText: vsHealthy
        ? 'التسويق والمبيعات يعملان بشكل جيد'
        : 'يوجد تسرب كبير بين التسويق والمبيعات',
      StatusClass: vsHealthy ? 'vs-good' : 'vs-warn',
    },
    Alerts: buildAlerts(roas, custConvRate, contactRate, cac, leadsCount, customers),
    PerformanceScore: score.score,
    ScoreLabel: score.label,
    ScoreClass: score.cls,
    ScoreCapped: score.capped,
    ScoreComponents: score.components,
    LeadsTrend: trends.leadsTrend,
    ConversionTrend: trends.convTrend,
    CplTrend: trends.cplTrend,
    RoasTrend: trends.roasTrend,
    RevenueIsOverall: channel !== 'all',
  };
}

module.exports = {
  computeDashboard,
  leadSourceId,
  sourceOfExpense,
  channelOfExpense,
  channelOfSource,
  channelName,
  fmtMoney,
  buildScore,
  buildFunnel,
  MONTHLY_TARGET,
};
