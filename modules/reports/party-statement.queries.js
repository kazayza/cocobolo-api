// ════════════════════════════════════════════════════════════════
// كشف حساب العملاء والموردين — مرآة PartyStatementService.cs في
// بلازور (الشكل النهائي 2026-12-22: الأساس + إصلاحات المرآة +
// إعادة التسمية + فلاتر المدة والفاتورة + ترتيب العرض +
// الرسوم المحصلة).
// الصلاحية (Admin + AccountManager + Account/Accountant فقط)
// مفروضة في المسارات عبر reports.canViewPartyStatement قبل أي
// بيانات، كما في بلازور AppAuthorization.CanViewPartyStatement.
// قواعد محسومة لا تُفتح من جديد:
//  • الرصيد الافتتاحي يدخل من أول يوم بنوعه (D مدين / C دائن).
//  • فواتير المرآة داخلة في كشف الطرف 11 كمستحقات حقيقية،
//    ويظهر اسم العميل المرتبط ورقم فاتورته في حركة المرآة
//    ودفعتها («دفعة للمصنع») معًا.
//  • الدفعات المقدمة غير المطبقة فقط حركة دائنة في كشف العميل.
//  • الرسوم المطبقة على فاتورة والمحصلة بالخزنة (حركة Charge)
//    حركة دائنة ببيانها وشارتها «رسوم» — كرسوم التوصيل — وإلا
//    بقي مبلغها في رصيد العميل رغم سداد فاتورته.
//    قاعدة منع التكرار (الأقوى، تصحيح المالك 2026-12-22):
//    تُحذف حركة الرسوم الدائنة إن وُجدت دفعة واحدة تُمثلها،
//    وتُستهلك الدفعة مرة واحدة فقط، بأولوية: (1) دفعة مربوطة
//    بحركة خزنة الرسوم نفسها أو حركة الخزنة مربوطة بالدفعة،
//    (2) دفعة تطبيق مقدمة أو دفعة ببيان «رسوم» بنفس المبلغ
//    على الفاتورة نفسها، (3) أي دفعة يدوية بنفس المبلغ على
//    الفاتورة نفسها ولو غير مربوطة وبلا ملاحظات. عندها تظهر
//    الدفعة وحدها ولا تُحسب الرسوم مرتين.
//  • ترتيب العرض: الافتراضي «بترتيب التاريخ»، أو «تجميع
//    بالفاتورة» (الفاتورة ثم دفعاتها ورسومها) مع إعادة حساب
//    الرصيد الجاري على ترتيب العرض؛ الختامي واحد في الوضعين.
//  • «المتأخر» = المتبقي غير المسدد من فواتير فات تاريخ
//    استحقاقها (DueDate، وعند غيابه تاريخ الفاتورة).
//  • البحث فقط: لا اقتراحات عند فتح الشاشة أو تبديل التبويب.
// اتفاق الإشارة: الرصيد = مدين − دائن؛ الموجب «عليه»،
// والسالب «له»، والصفر «مسدد».
// أسماء الأعمدة فيزيائية كما في القاعدة حاسمة الحالة:
// PartyID / TransactionID / BranchID / ChargeID / PaymentID /
// CashboxTransactionID / ReferenceID / AppliedToTransactionId.
// ════════════════════════════════════════════════════════════════
const { sql, connectDB } = require('../../core/database');

const CUSTOMER = 'Customer';
const SUPPLIER = 'Supplier';

const AGE_LABELS = [
  'حالي',
  'من 1 إلى 30 يوم',
  'من 31 إلى 60 يوم',
  'من 61 إلى 90 يوم',
  'أكثر من 90 يوم',
];

// PaymentMethods.All في بلازور حرفيًا
const METHOD_LABELS = {
  Cash: 'نقدى',
  Bank: 'تحويل بنكى',
  Visa: 'فيزا',
  InstaPay: 'InstaPay',
  Credit: 'آجل',
  Advance: 'دفعة مقدمة',
  Other: 'أخرى',
};

// ChargeTypes.All في بلازور حرفيًا
const CHARGE_TYPE_LABELS = {
  Inspection: 'رسوم معاينة',
  Shipping: 'رسوم شحن',
  Installation: 'رسوم تركيب',
  Advance: 'دفعة مقدمة',
  Modification: 'رسوم تعديل',
  Other: 'رسوم أخرى',
};

// ترتيب العرض كما في بلازور حرفيًا
const VIEW_MODES = {
  chronological: 'العرض: بترتيب التاريخ',
  grouped: 'العرض: تجميع بالفاتورة',
};

function normalizeViewMode(value) {
  if (value == null || value === '' || value === 'chronological') {
    return 'chronological';
  }
  return value === 'grouped' ? 'grouped' : null;
}

function round2(v) {
  return Math.round((Number(v) || 0) * 100) / 100;
}

function normalizeKind(kind) {
  return kind === SUPPLIER ? SUPPLIER : kind === CUSTOMER ? CUSTOMER : null;
}

function txTypes(kind) {
  return kind === SUPPLIER
    ? ['Purchase', 'PurchaseReturn']
    : ['Sale', 'SaleReturn'];
}

function invoiceType(kind) {
  return kind === SUPPLIER ? 'Purchase' : 'Sale';
}

function signedOpening(openingBalance, balanceType) {
  const amount = Number(openingBalance) || 0;
  if (amount === 0) return 0;
  return balanceType === 'C' ? -Math.abs(amount) : Math.abs(amount);
}

function balanceLabel(balance) {
  return balance > 0 ? 'عليه' : balance < 0 ? 'له' : 'مسدد';
}

function money(v) {
  return (Number(v) || 0).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function methodLabel(method) {
  if (method == null || method === '') return null;
  return METHOD_LABELS[method] || String(method);
}

function mirrorSaleId(referenceType) {
  const ref = String(referenceType || '');
  if (!ref.startsWith('MirrorOf:')) return null;
  const id = Number(ref.slice('MirrorOf:'.length));
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function dayOf(value) {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

function isoDay(value) {
  const d = dayOf(value);
  return d ? d.toISOString().slice(0, 10) : null;
}

function ageLabelFor(ageDays, settled) {
  if (settled) return 'مسددة';
  if (ageDays <= 0) return AGE_LABELS[0];
  if (ageDays <= 30) return AGE_LABELS[1];
  if (ageDays <= 60) return AGE_LABELS[2];
  if (ageDays <= 90) return AGE_LABELS[3];
  return AGE_LABELS[4];
}

// ── بناء الحركات من الصفوف (نقي، قابل للاختبار) ───────────────
// transactions/payments/advances/appliedCharges/chargeCash
// صفوف بأسماء أعمدة القاعدة، وmirrorLinks خريطة
// saleId ← { clientName, reference }.
function buildMovements({
  kind, transactions = [], payments = [], advances = [],
  appliedCharges = [], chargeCash = [], mirrorLinks = new Map(),
}) {
  const linkOf = (referenceType) => {
    const saleId = mirrorSaleId(referenceType);
    if (saleId == null) return null;
    const link = mirrorLinks.get(saleId);
    return link ? { ...link, saleId } : null;
  };
  const referenceOf = (tx, mirror) => (mirror
    ? `${tx.ReferenceNumber} ← فاتورة العميل ${mirror.reference}`
    : tx.ReferenceNumber || null);

  const movements = [];
  const txById = new Map();
  for (const t of transactions) {
    txById.set(Number(t.TransactionID), t);
    const isMirror = mirrorSaleId(t.ReferenceType) != null;
    const mirror = linkOf(t.ReferenceType);
    const total = round2(t.GrandTotal);
    let label; let debit = 0; let credit = 0;
    switch (t.TransactionType) {
      case 'Sale': label = 'فاتورة مبيعات'; debit = total; break;
      case 'SaleReturn': label = 'مرتجع مبيعات'; credit = total; break;
      case 'Purchase':
        label = isMirror
          ? (mirror ? `فاتورة مرآة — العميل: ${mirror.clientName}` : 'فاتورة مرآة')
          : 'فاتورة شراء';
        credit = total;
        break;
      default: label = 'مرتجع شراء'; debit = total; break;
    }
    movements.push({
      partyId: Number(t.PartyID),
      date: isoDay(t.TransactionDate),
      kind: label,
      reference: referenceOf(t, mirror),
      debit,
      credit,
      runningBalance: 0,
      isInvoice: true,
      transactionId: Number(t.TransactionID),
      refId: Number(t.TransactionID),
      sortOrder: 1,
      notes: t.Notes || null,
      linkedClientName: mirror ? mirror.clientName : null,
      linkedInvoiceReference: mirror ? mirror.reference : null,
      linkedTransactionId: mirror ? mirror.saleId : null,
    });
  }

  for (const p of payments) {
    const tx = txById.get(Number(p.TransactionID));
    if (!tx) continue;
    const mirror = linkOf(tx.ReferenceType);
    const isSaleSide = tx.TransactionType === 'Sale' || tx.TransactionType === 'SaleReturn';
    const amount = round2(p.Amount);
    movements.push({
      partyId: Number(tx.PartyID),
      date: isoDay(p.PaymentDate),
      kind: isSaleSide
        ? 'دفعة من العميل'
        : (mirror ? `دفعة للمصنع — العميل: ${mirror.clientName}` : 'دفعة للمورد'),
      reference: referenceOf(tx, mirror),
      debit: isSaleSide ? 0 : amount,
      credit: isSaleSide ? amount : 0,
      runningBalance: 0,
      isInvoice: false,
      transactionId: Number(tx.TransactionID),
      refId: Number(p.PaymentID),
      sortOrder: 2,
      notes: [methodLabel(p.PaymentMethod), p.Notes]
        .filter((s) => s != null && String(s).trim() !== '')
        .join(' — ') || null,
      linkedClientName: mirror ? mirror.clientName : null,
      linkedInvoiceReference: mirror ? mirror.reference : null,
      linkedTransactionId: mirror ? mirror.saleId : null,
    });
  }

  if (kind === CUSTOMER && appliedCharges.length > 0) {
    // الرسوم المطبقة على فاتورة والمحصلة بالخزنة: قبضها مسجل
    // حركة Charge في الخزنة ولا سجل لها في المدفوعات، فبدونها
    // يبقى مبلغها في رصيد العميل رغم سداد فاتورته (م ساره:
    // رسوم توصيل 1,000 × 2). دليل التحصيل هو حركة الخزنة
    // نفسها؛ رسوم الفاتورة غير المحصلة منفصلة (بلا حركة
    // Charge) لا تُضاف، فدفعات الفاتورة تغطيها.
    const cashByCharge = new Map();
    const orderedCash = [...chargeCash].sort((a, b) => {
      const da = isoDay(a.TransactionDate) || '';
      const db = isoDay(b.TransactionDate) || '';
      if (da !== db) return da < db ? -1 : 1;
      return Number(a.CashboxTransactionID) - Number(b.CashboxTransactionID);
    });
    for (const cash of orderedCash) {
      const chargeId = Number(cash.ReferenceID);
      if (!cashByCharge.has(chargeId)) cashByCharge.set(chargeId, cash);
    }
    // دفعات قد تُمثل الرسوم نفسها — تُستهلك الواحدة مرة واحدة.
    // الأولوية: مربوطة بحركة الخزنة، ثم تطبيق مقدمة/بيان
    // «رسوم» بنفس المبلغ والفاتورة، ثم أي دفعة يدوية بنفس
    // المبلغ والفاتورة ولو غير مربوطة وبلا ملاحظات (الأقوى).
    const represented = [...payments];
    const orderedCharges = [...appliedCharges]
      .sort((a, b) => Number(a.ChargeID) - Number(b.ChargeID));
    for (const charge of orderedCharges) {
      const cash = cashByCharge.get(Number(charge.ChargeID));
      if (!cash) continue;
      const amount = round2(charge.ChargeAmount);
      if (amount <= 0) continue;
      const txId = charge.AppliedToTransactionId != null
        ? Number(charge.AppliedToTransactionId)
        : (charge.TransactionID != null ? Number(charge.TransactionID) : null);
      const tx = txId != null ? txById.get(txId) : null;
      if (!tx) continue;
      // بنفس المبلغ والفاتورة وغير مربوطة بحركة خزنة: المربوطة
      // بحركة أخرى دفعة حقيقية مستقلة لا تُمثل هذه الرسوم.
      const sameAmountInvoice = (pay) => Number(pay.TransactionID) === txId
        && round2(pay.Amount) === amount
        && pay.CashboxTransactionID == null;
      let duplicate = represented.find((pay) => (
        (pay.CashboxTransactionID != null
          && Number(pay.CashboxTransactionID) === Number(cash.CashboxTransactionID))
        || (cash.PaymentID != null
          && Number(pay.PaymentID) === Number(cash.PaymentID))
      ));
      if (!duplicate) {
        duplicate = represented.find((pay) => sameAmountInvoice(pay)
          && (pay.PaymentMethod === 'Advance'
            || String(pay.Notes || '').includes('رسوم')));
      }
      if (!duplicate) {
        duplicate = represented.find((pay) => sameAmountInvoice(pay));
      }
      if (duplicate) {
        represented.splice(represented.indexOf(duplicate), 1);
        continue;
      }
      const label = String(charge.ChargeDescription || '').trim()
        || CHARGE_TYPE_LABELS[charge.ChargeType] || 'رسوم';
      movements.push({
        partyId: Number(tx.PartyID),
        date: isoDay(cash.TransactionDate),
        kind: `${label} محصلة`,
        reference: tx.ReferenceNumber || null,
        debit: 0,
        credit: amount,
        runningBalance: 0,
        isInvoice: false,
        isCharge: true,
        transactionId: Number(tx.TransactionID),
        refId: Number(charge.ChargeID),
        sortOrder: 2,
        notes: ['محصلة بالخزنة', charge.Notes]
          .filter((n) => n != null && String(n).trim() !== '')
          .join(' — '),
        linkedClientName: null,
        linkedInvoiceReference: null,
        linkedTransactionId: null,
      });
    }
  }

  // الدفعات المقدمة غير المطبقة فقط (يفرضها الاستعلام)؛ المطبقة
  // تظهر أعلاه رسومًا محصلة أو دفعة تطبيق على فاتورتها.
  if (kind === CUSTOMER) {
    for (const a of advances) {
      movements.push({
        partyId: Number(a.PartyID),
        date: isoDay(a.CreatedAt) || isoDay(new Date()),
        kind: 'دفعة مقدمة',
        reference: a.ChargeDescription || null,
        debit: 0,
        credit: round2(a.ChargeAmount),
        runningBalance: 0,
        isInvoice: false,
        transactionId: null,
        refId: Number(a.ChargeID),
        sortOrder: 2,
        notes: a.Notes || null,
        linkedClientName: null,
        linkedInvoiceReference: null,
        linkedTransactionId: null,
      });
    }
  }
  return movements;
}

function sortMovements(movements) {
  return [...movements].sort((a, b) => {
    if (a.date !== b.date) return String(a.date) < String(b.date) ? -1 : 1;
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    return a.refId - b.refId;
  });
}

// تجميع الحركات بالفاتورة كما في بلازور: المجموعات بترتيب
// تاريخ الفاتورة، وداخل المجموعة الفاتورة أولًا ثم دفعاتها
// ورسومها بترتيب التاريخ. الحركة بلا فاتورة (دفعة مقدمة)
// مجموعة وحدها في موضعها بالتاريخ.
function groupMovementsByInvoice(movements) {
  const groups = new Map();
  movements.forEach((m, index) => {
    const key = m.transactionId != null
      ? `tx${m.transactionId}` : `ref${m.refId}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ m, index });
  });
  const groupDate = (items) => {
    const invoiceDates = items.filter((x) => x.m.isInvoice)
      .map((x) => x.m.date).sort();
    return invoiceDates.length
      ? invoiceDates[0]
      : items.map((x) => x.m.date).sort()[0];
  };
  const groupTx = (items) => Math.min(...items.map(
    (x) => (x.m.transactionId != null ? x.m.transactionId : Number.MAX_SAFE_INTEGER),
  ));
  return [...groups.values()]
    .sort((a, b) => {
      const da = groupDate(a); const db = groupDate(b);
      if (da !== db) return String(da) < String(db) ? -1 : 1;
      if (groupTx(a) !== groupTx(b)) return groupTx(a) - groupTx(b);
      return a[0].index - b[0].index;
    })
    .flatMap((items) => items
      .sort((a, b) => (a.m.sortOrder - b.m.sortOrder)
        || (String(a.m.date) < String(b.m.date) ? -1
          : String(a.m.date) > String(b.m.date) ? 1 : 0)
        || (a.m.refId - b.m.refId)
        || (a.index - b.index))
      .map((x) => x.m));
}

// ── ملخص الفواتير وأعمارها ────────────────────────────────────
function buildInvoices(rows = [], today = new Date()) {
  const todayDay = dayOf(today);
  return rows.map((t) => {
    const total = round2(t.GrandTotal);
    const paid = round2(t.PaidAmount);
    const remaining = round2(total - paid);
    const settled = remaining <= 0;
    const eff = dayOf(t.DueDate || t.TransactionDate);
    const ageDays = eff && todayDay
      ? Math.round((todayDay - eff) / 86400000)
      : 0;
    return {
      transactionId: Number(t.TransactionID),
      reference: t.ReferenceNumber || null,
      isMirror: mirrorSaleId(t.ReferenceType) != null,
      date: isoDay(t.TransactionDate),
      dueDate: t.DueDate ? isoDay(t.DueDate) : null,
      total,
      paid,
      remaining,
      isSettled: settled,
      ageDays,
      ageLabel: ageLabelFor(ageDays, settled),
    };
  });
}

function agingBuckets(invoices = []) {
  const buckets = AGE_LABELS.map((label) => ({
    label, amount: 0, count: 0, invoiceIds: [],
  }));
  for (const inv of invoices) {
    if (inv.isSettled) continue;
    const idx = AGE_LABELS.indexOf(inv.ageLabel);
    if (idx < 0) continue;
    buckets[idx].amount = round2(buckets[idx].amount + inv.remaining);
    buckets[idx].count += 1;
    buckets[idx].invoiceIds.push(inv.transactionId);
  }
  return buckets;
}

function overdueOf(invoices = []) {
  return round2(invoices
    .filter((i) => !i.isSettled && i.ageLabel !== AGE_LABELS[0])
    .reduce((sum, i) => sum + i.remaining, 0));
}

// ── كشف حساب واحد (نقي) ───────────────────────────────────────
function computeStatement({
  kind, party, movements = [], invoices = [],
  from = null, to = null, viewMode = 'chronological',
}) {
  const mode = normalizeViewMode(viewMode) || 'chronological';
  const fromDay = from ? isoDay(from) : null;
  const toDay = to ? isoDay(to) : null;
  const opening = round2(signedOpening(party.OpeningBalance, party.BalanceType)
    + movements
      .filter((m) => fromDay && m.date < fromDay)
      .reduce((sum, m) => sum + m.debit - m.credit, 0));
  const inPeriod = movements.filter((m) => (
    (!fromDay || m.date >= fromDay) && (!toDay || m.date <= toDay)
  ));
  // بترتيب التاريخ افتراضيًا، أو مجمعة بالفاتورة؛ الرصيد
  // الجاري يُعاد حسابه على ترتيب العرض من الرصيد الافتتاحي.
  const period = mode === 'grouped'
    ? groupMovementsByInvoice(inPeriod)
    : sortMovements(inPeriod);
  let running = opening;
  for (const m of period) {
    running = round2(running + m.debit - m.credit);
    m.runningBalance = running;
  }
  const aging = agingBuckets(invoices);
  const dto = {
    kind,
    partyId: Number(party.PartyID),
    partyName: party.PartyName,
    phone: party.Phone || party.Phone2 || null,
    from: fromDay,
    to: toDay,
    openingBalance: opening,
    totalDebit: round2(period.reduce((s, m) => s + m.debit, 0)),
    totalCredit: round2(period.reduce((s, m) => s + m.credit, 0)),
    closingBalance: running,
    closingLabel: balanceLabel(running),
    overdue: overdueOf(invoices),
    lastMovementDate: movements.length
      ? movements.map((m) => m.date).sort().at(-1)
      : null,
    movements: period,
    aging,
    invoices,
    filterLabel: null,
    viewMode: mode,
    // كما في بلازور: لا سطر عرض في الافتراضي بلا فلتر،
    // ويظهر «العرض: تجميع بالفاتورة» عند التجميع.
    viewModeLabel: mode === 'grouped' ? VIEW_MODES.grouped : null,
  };
  dto.periodLine = periodLine(dto);
  dto.countsLine = countsLine(dto);
  dto.whatsAppLink = whatsAppLink(dto);
  return dto;
}

function periodLine(s) {
  const fmt = (d) => (d ? d.replaceAll('-', '/') : null);
  const period = s.from || s.to
    ? `الفترة: ${fmt(s.from) || 'البداية'} إلى ${fmt(s.to) || 'اليوم'}`
    : 'كل الحركات من أول يوم';
  const line = s.filterLabel ? `${period} — ${s.filterLabel}` : period;
  return s.viewModeLabel ? `${line} — ${s.viewModeLabel}` : line;
}

function countsLine(s) {
  const open = s.invoices.filter((i) => !i.isSettled).length;
  const settled = s.invoices.filter((i) => i.isSettled).length;
  return `الفواتير: ${s.invoices.length} (مفتوحة ${open}، مسددة ${settled}) — الحركات المعروضة: ${s.movements.length}`;
}

// ── واتساب: ملخص نصي جاهز (حرفيًا كما في بلازور) ─────────────
function whatsAppLink(s) {
  let digits = String(s.phone || '').replace(/\D/g, '');
  if (digits.length < 10) return null;
  if (digits.startsWith('00')) digits = digits.slice(2);
  else if (digits.startsWith('0')) digits = `2${digits}`;
  const balanceText = s.closingBalance > 0
    ? `الرصيد المستحق عليكم: ${money(s.closingBalance)} جنيه`
    : s.closingBalance < 0
      ? `رصيدكم لدينا: ${money(-s.closingBalance)} جنيه`
      : 'لا يوجد رصيد مستحق';
  const open = s.invoices.filter((i) => !i.isSettled).length;
  const settled = s.invoices.filter((i) => i.isSettled).length;
  const lines = [`كشف حساب ${s.partyName}`, balanceText];
  if (s.filterLabel) lines.push(s.filterLabel);
  if (s.viewModeLabel) lines.push(s.viewModeLabel);
  lines.push(`عدد الفواتير: ${s.invoices.length} (مفتوحة ${open}، مسددة ${settled})`);
  if (s.overdue > 0) lines.push(`منه متأخر: ${money(s.overdue)} جنيه`);
  if (s.lastMovementDate) {
    lines.push(`آخر حركة: ${String(s.lastMovementDate).replaceAll('-', '/')}`);
  }
  lines.push('يسعدنا خدمتكم دائمًا.');
  return `https://wa.me/${digits}?text=${encodeURIComponent(lines.join('\n'))}`;
}

// ── تقرير الأرصدة المجمع (نقي) ────────────────────────────────
function balancesRows({ parties = [], movements = [], openInvoicesByParty = new Map(), search = '', onlyWithBalance = false }) {
  const term = String(search || '').trim();
  const byParty = new Map();
  for (const m of movements) {
    if (!byParty.has(m.partyId)) byParty.set(m.partyId, []);
    byParty.get(m.partyId).push(m);
  }
  const rows = [];
  for (const p of parties) {
    if (term
      && !String(p.PartyName || '').includes(term)
      && !String(p.Phone || '').includes(term)
      && !String(p.Phone2 || '').includes(term)) continue;
    const mine = byParty.get(Number(p.PartyID)) || [];
    const balance = round2(signedOpening(p.OpeningBalance, p.BalanceType)
      + mine.reduce((s, m) => s + m.debit - m.credit, 0));
    if (onlyWithBalance && balance === 0) continue;
    rows.push({
      partyId: Number(p.PartyID),
      name: p.PartyName,
      phone: p.Phone || p.Phone2 || null,
      balance,
      balanceLabel: balanceLabel(balance),
      overdue: round2(openInvoicesByParty.get(Number(p.PartyID)) || 0),
      lastMovementDate: mine.length ? mine.map((m) => m.date).sort().at(-1) : null,
    });
  }
  return rows.sort((a, b) => Math.abs(b.balance) - Math.abs(a.balance)
    || String(a.name).localeCompare(String(b.name), 'ar'));
}

// ═══ طبقة قاعدة البيانات ═══

function intList(ids) {
  return [...new Set((ids || []).map(Number)
    .filter((n) => Number.isSafeInteger(n) && n > 0))];
}

async function withPool(fn) {
  const pool = await connectDB();
  return fn(pool);
}

/// أطراف النوع: بنوع الطرف أو بوجود فواتير من نوعه
/// (الطرف 11 مورد بفواتير المرآة).
async function kindPartyIds(pool, kind) {
  const types = txTypes(kind);
  const byTx = await pool.request()
    .input('type1', sql.NVarChar(50), types[0])
    .input('type2', sql.NVarChar(50), types[1])
    .query(`SELECT DISTINCT PartyID FROM Transactions
            WHERE TransactionType IN (@type1, @type2)`);
  const word = kind === SUPPLIER ? 'مورد' : 'عميل';
  const wordEn = kind === SUPPLIER ? 'Supplier' : 'Customer';
  const typeRows = await pool.request()
    .input('word', sql.NVarChar(100), `%${word}%`)
    .input('wordEn', sql.NVarChar(100), `%${wordEn}%`)
    .query(`SELECT PartyTypeID FROM PartyTypes
            WHERE PartyTypeName LIKE @word
               OR LOWER(PartyTypeName) LIKE LOWER(@wordEn)`);
  const typeIds = intList((typeRows.recordset || []).map((r) => r.PartyTypeID));
  let byType = [];
  if (typeIds.length) {
    const res = await pool.request().query(
      `SELECT PartyID FROM Parties WHERE PartyType IN (${typeIds.join(',')})`,
    );
    byType = (res.recordset || []).map((r) => r.PartyID);
  }
  return intList([
    ...(byTx.recordset || []).map((r) => r.PartyID),
    ...byType,
  ]);
}

async function searchParties(pool, kind, search, take = 30) {
  const term = String(search || '').trim();
  // بحث فقط (قرار المالك 2026-12-22): لا اقتراحات عند فتح الشاشة.
  if (!term) return [];
  const ids = await kindPartyIds(pool, kind);
  if (!ids.length) return [];
  const like = `%${term.replace(/[%_[\]]/g, (c) => `[${c}]`)}%`;
  const res = await pool.request()
    .input('term', sql.NVarChar(200), like)
    .query(`SELECT TOP (${Number(take) || 30}) PartyID, PartyName, Phone, Phone2
            FROM Parties
            WHERE PartyID IN (${ids.join(',')})
              AND (PartyName LIKE @term OR Phone LIKE @term OR Phone2 LIKE @term)
            ORDER BY PartyName`);
  return (res.recordset || []).map((p) => ({
    partyId: Number(p.PartyID),
    name: p.PartyName,
    phone: p.Phone || p.Phone2 || null,
  }));
}

async function getBranches(pool) {
  const res = await pool.request().query(
    'SELECT BranchID, BranchNameAr FROM Branches ORDER BY BranchNameAr',
  );
  return (res.recordset || []).map((b) => ({
    branchId: Number(b.BranchID),
    name: b.BranchNameAr,
  }));
}

async function loadMovements(pool, kind, partyIds, branchId) {
  const ids = intList(partyIds);
  if (!ids.length) return [];
  const types = txTypes(kind);
  const req = pool.request()
    .input('type1', sql.NVarChar(50), types[0])
    .input('type2', sql.NVarChar(50), types[1]);
  let branchClause = '';
  if (branchId != null) {
    req.input('branchId', sql.Int, branchId);
    branchClause = ' AND BranchID = @branchId';
  }
  const txRes = await req.query(
    `SELECT TransactionID, PartyID, TransactionDate, TransactionType,
            ReferenceNumber, ReferenceType, GrandTotal, Notes
     FROM Transactions
     WHERE PartyID IN (${ids.join(',')})
       AND TransactionType IN (@type1, @type2)
       AND (InvoiceStatus IS NULL OR InvoiceStatus <> 'Cancelled')
       ${branchClause}`,
  );
  const transactions = txRes.recordset || [];

  // ربط المرآة بفاتورة العميل: الاسم ورقم الفاتورة في الحركة والدفعة.
  const saleIds = intList(transactions.map((t) => mirrorSaleId(t.ReferenceType)));
  const mirrorLinks = new Map();
  if (saleIds.length) {
    const salesRes = await pool.request().query(
      `SELECT TransactionID, ReferenceNumber, PartyID FROM Transactions
       WHERE TransactionID IN (${saleIds.join(',')})`,
    );
    const sales = salesRes.recordset || [];
    const clientIds = intList(sales.map((s) => s.PartyID));
    const names = new Map();
    if (clientIds.length) {
      const namesRes = await pool.request().query(
        `SELECT PartyID, PartyName FROM Parties
         WHERE PartyID IN (${clientIds.join(',')})`,
      );
      for (const n of namesRes.recordset || []) {
        names.set(Number(n.PartyID), n.PartyName);
      }
    }
    for (const sale of sales) {
      mirrorLinks.set(Number(sale.TransactionID), {
        clientName: names.get(Number(sale.PartyID)) || 'عميل',
        reference: sale.ReferenceNumber || null,
      });
    }
  }

  const txIds = intList(transactions.map((t) => t.TransactionID));
  let payments = [];
  if (txIds.length) {
    const payRes = await pool.request().query(
      `SELECT PaymentID, TransactionID, PaymentDate, Amount, PaymentMethod, Notes,
              CashboxTransactionID
       FROM Payments WHERE TransactionID IN (${txIds.join(',')})`,
    );
    payments = payRes.recordset || [];
  }

  let appliedCharges = [];
  let chargeCash = [];
  if (kind === CUSTOMER && txIds.length) {
    // الرسوم المطبقة على فواتير الطرف (أو المرتبطة بها) بحالة
    // مطبقة/مدفوعة، وحركات خزنتها Charge دليلًا على التحصيل.
    const chargeRes = await pool.request().query(
      `SELECT ChargeID, ChargeType, ChargeDescription, ChargeAmount,
              TransactionID, AppliedToTransactionId, CreatedAt, Notes
       FROM AdditionalCharges
       WHERE (AppliedToTransactionId IN (${txIds.join(',')})
              OR TransactionID IN (${txIds.join(',')}))
         AND (Status IS NULL OR Status IN ('Applied', 'Paid'))`,
    );
    appliedCharges = chargeRes.recordset || [];
    const chargeIds = intList(appliedCharges.map((c) => c.ChargeID));
    if (chargeIds.length) {
      const cashRes = await pool.request().query(
        `SELECT CashboxTransactionID, ReferenceID, TransactionDate, PaymentID
         FROM CashboxTransactions
         WHERE ReferenceType = 'Charge'
           AND ReferenceID IN (${chargeIds.join(',')})
         ORDER BY TransactionDate, CashboxTransactionID`,
      );
      chargeCash = cashRes.recordset || [];
    }
  }

  let advances = [];
  if (kind === CUSTOMER) {
    // غير المطبقة فقط؛ المطبقة تظهر رسومًا محصلة أو دفعة تطبيق.
    const advRes = await pool.request().query(
      `SELECT ChargeID, PartyID, ChargeAmount, ChargeDescription, CreatedAt, Notes
       FROM AdditionalCharges
       WHERE PartyID IN (${ids.join(',')})
         AND TransactionID IS NULL
         AND (ChargeType IN ('Advance', 'Other') OR ChargeType IS NULL)`,
    );
    advances = advRes.recordset || [];
  }

  return buildMovements({
    kind, transactions, payments, advances,
    appliedCharges, chargeCash, mirrorLinks,
  });
}

async function invoiceRows(pool, kind, partyIds, branchId, openOnly = false) {
  const ids = intList(partyIds);
  if (!ids.length) return [];
  const req = pool.request()
    .input('invoiceType', sql.NVarChar(50), invoiceType(kind));
  let extra = '';
  if (branchId != null) {
    req.input('branchId', sql.Int, branchId);
    extra += ' AND BranchID = @branchId';
  }
  if (openOnly) extra += ' AND GrandTotal > PaidAmount';
  const res = await req.query(
    `SELECT TransactionID, PartyID, ReferenceNumber, ReferenceType,
            TransactionDate, DueDate, GrandTotal, PaidAmount
     FROM Transactions
     WHERE PartyID IN (${ids.join(',')})
       AND TransactionType = @invoiceType
       AND (InvoiceStatus IS NULL OR InvoiceStatus <> 'Cancelled')
       ${extra}
     ORDER BY TransactionDate, TransactionID`,
  );
  return res.recordset || [];
}

async function getStatement(pool, {
  kind, partyId, from = null, to = null, branchId = null,
  viewMode = 'chronological', today = new Date(),
}) {
  const partyRes = await pool.request()
    .input('partyId', sql.Int, partyId)
    .query(`SELECT PartyID, PartyName, Phone, Phone2, OpeningBalance, BalanceType
            FROM Parties WHERE PartyID = @partyId`);
  const party = (partyRes.recordset || [])[0];
  if (!party) return null;
  const movements = await loadMovements(pool, kind, [partyId], branchId);
  const invoices = buildInvoices(
    await invoiceRows(pool, kind, [partyId], branchId), today,
  );
  return computeStatement({
    kind, party, movements, invoices, from, to, viewMode,
  });
}

async function getBalances(pool, { kind, search = '', branchId = null, onlyWithBalance = false, today = new Date() }) {
  const ids = await kindPartyIds(pool, kind);
  if (!ids.length) return [];
  const partiesRes = await pool.request().query(
    `SELECT PartyID, PartyName, Phone, Phone2, OpeningBalance, BalanceType
     FROM Parties WHERE PartyID IN (${ids.join(',')})`,
  );
  const movements = await loadMovements(pool, kind, ids, branchId);
  const openRows = await invoiceRows(pool, kind, ids, branchId, true);
  const todayDay = isoDay(today);
  const overdueByParty = new Map();
  for (const row of openRows) {
    const eff = isoDay(row.DueDate || row.TransactionDate);
    if (eff && todayDay && eff < todayDay) {
      const pid = Number(row.PartyID);
      overdueByParty.set(pid, round2((overdueByParty.get(pid) || 0)
        + round2(row.GrandTotal) - round2(row.PaidAmount)));
    }
  }
  return balancesRows({
    parties: partiesRes.recordset || [],
    movements,
    openInvoicesByParty: overdueByParty,
    search,
    onlyWithBalance,
  });
}

module.exports = {
  CUSTOMER,
  SUPPLIER,
  AGE_LABELS,
  CHARGE_TYPE_LABELS,
  VIEW_MODES,
  normalizeKind,
  normalizeViewMode,
  txTypes,
  signedOpening,
  balanceLabel,
  money,
  methodLabel,
  mirrorSaleId,
  buildMovements,
  sortMovements,
  groupMovementsByInvoice,
  buildInvoices,
  agingBuckets,
  overdueOf,
  computeStatement,
  periodLine,
  countsLine,
  whatsAppLink,
  balancesRows,
  withPool,
  kindPartyIds,
  searchParties,
  getBranches,
  loadMovements,
  getStatement,
  getBalances,
};
