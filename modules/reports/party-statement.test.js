// اختبارات كشف حساب العملاء والموردين — بلا قاعدة بيانات حية.
// تغطي: بوابة الصلاحية (Admin/AccountManager/Account/Accountant
// فقط)، مثالًا محسوبًا للرصيد الجاري مع الافتتاحي والدفعة
// المقدمة، فواتير المرآة ودفعتها «دفعة للمصنع» باسم العميل
// ورقم فاتورته، «المتأخر» وأعمار الفواتير، البحث فقط بلا
// اقتراحات، وتقرير الأرصدة المجمع وملخص الواتساب، وترتيب
// العرض (بترتيب التاريخ/تجميع بالفاتورة)، والرسوم المحصلة
// بالخزنة وقاعدة منع تكرارها الأقوى (مثال م ساره).
// التشغيل: node --test modules/reports/party-statement.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');

const q = require('./party-statement.queries');
const { reports } = require('../../shared/authorization.policy');

const auth = (role) => ({ role, claims: new Set() });

test('بوابة كشف الحساب: الأدمن ومدير الحسابات والمحاسب بصيغتيه فقط', () => {
  for (const role of ['Admin', 'AccountManager', 'Account', 'Accountant']) {
    assert.equal(reports.canViewPartyStatement(auth(role)), true, role);
  }
  for (const role of [
    'AccountsManager', 'GeneralManager', 'Sales', 'SalesManager',
    'factory', 'FactoryManager', 'ProductionManager', 'HrManager', '',
  ]) {
    assert.equal(reports.canViewPartyStatement(auth(role)), false, role || '(فارغ)');
  }
  // لا Claim يفتح البوابة — الأدوار وحدها كما في بلازور.
  assert.equal(reports.canViewPartyStatement({
    role: 'Sales',
    claims: new Set(['frm_PartiesInvoices:View', 'rpt_BalanseCustomer:View']),
  }), false);
  assert.equal(reports.canViewPartyStatement(null), false);
});

test('مثال محسوب: رصيد جارٍ من الافتتاحي عبر فاتورة ودفعة ودفعة مقدمة', () => {
  // عميل رصيده الافتتاحي 1,000 مدين (D):
  // فاتورة 10,000 ← 11,000 عليه؛ دفعة 4,000 ← 7,000 عليه؛
  // دفعة مقدمة غير مطبقة 500 دائنة ← 6,500 عليه.
  const movements = q.buildMovements({
    kind: 'Customer',
    transactions: [{
      TransactionID: 101, PartyID: 7, TransactionDate: '2026-12-01',
      TransactionType: 'Sale', ReferenceNumber: 'INV-2026-00101',
      ReferenceType: null, GrandTotal: 10000, Notes: null,
    }],
    payments: [{
      PaymentID: 55, TransactionID: 101, PaymentDate: '2026-12-05',
      Amount: 4000, PaymentMethod: 'Cash', Notes: null,
    }],
    advances: [{
      ChargeID: 9, PartyID: 7, ChargeAmount: 500,
      ChargeDescription: 'عربون', CreatedAt: '2026-12-06', Notes: null,
    }],
  });
  const dto = q.computeStatement({
    kind: 'Customer',
    party: {
      PartyID: 7, PartyName: 'عميل تجريبي', Phone: '01001234567',
      OpeningBalance: 1000, BalanceType: 'D',
    },
    movements,
    invoices: q.buildInvoices([{
      TransactionID: 101, ReferenceNumber: 'INV-2026-00101',
      ReferenceType: null, TransactionDate: '2026-12-01',
      DueDate: '2026-12-20', GrandTotal: 10000, PaidAmount: 4000,
    }], new Date('2026-12-22T00:00:00Z')),
  });
  assert.equal(dto.openingBalance, 1000);
  assert.deepEqual(dto.movements.map((m) => [m.kind, m.runningBalance]), [
    ['فاتورة مبيعات', 11000],
    ['دفعة من العميل', 7000],
    ['دفعة مقدمة', 6500],
  ]);
  assert.equal(dto.movements[1].notes, 'نقدى');
  assert.equal(dto.totalDebit, 10000);
  assert.equal(dto.totalCredit, 4500);
  assert.equal(dto.closingBalance, 6500);
  assert.equal(dto.closingLabel, 'عليه');
  // المتأخر: متبقي 6,000 فات استحقاقه قبل يومين.
  assert.equal(dto.overdue, 6000);
  assert.equal(dto.invoices[0].ageLabel, 'من 1 إلى 30 يوم');
  assert.equal(dto.aging[1].amount, 6000);
  assert.equal(dto.aging[1].count, 1);
  assert.deepEqual(dto.aging[1].invoiceIds, [101]);
  assert.equal(dto.lastMovementDate, '2026-12-06');
  assert.match(dto.whatsAppLink, /^https:\/\/wa\.me\/201001234567\?text=/);
  const text = decodeURIComponent(dto.whatsAppLink.split('text=')[1]);
  assert.match(text, /الرصيد المستحق عليكم: 6,500\.00 جنيه/);
  assert.match(text, /منه متأخر: 6,000\.00 جنيه/);
});

test('افتتاحي دائن وفترة محددة: ما قبل الفترة يدخل في الافتتاحي', () => {
  assert.equal(q.signedOpening(2000, 'C'), -2000);
  assert.equal(q.signedOpening(2000, 'D'), 2000);
  assert.equal(q.balanceLabel(-5), 'له');
  assert.equal(q.balanceLabel(0), 'مسدد');
  const movements = q.buildMovements({
    kind: 'Supplier',
    transactions: [
      {
        TransactionID: 201, PartyID: 11, TransactionDate: '2026-11-01',
        TransactionType: 'Purchase', ReferenceNumber: 'PUR-1',
        ReferenceType: null, GrandTotal: 3000, Notes: null,
      },
      {
        TransactionID: 202, PartyID: 11, TransactionDate: '2026-12-10',
        TransactionType: 'PurchaseReturn', ReferenceNumber: 'PRT-1',
        ReferenceType: null, GrandTotal: 1000, Notes: null,
      },
    ],
    payments: [],
  });
  const dto = q.computeStatement({
    kind: 'Supplier',
    party: {
      PartyID: 11, PartyName: 'المصنع', Phone: null,
      OpeningBalance: 0, BalanceType: null,
    },
    movements,
    invoices: [],
    from: '2026-12-01',
    to: '2026-12-31',
  });
  // شراء نوفمبر 3,000 دائن يسبق الفترة ← افتتاحي −3,000 (له)،
  // ومرتجع ديسمبر 1,000 مدين ← ختامي −2,000 له.
  assert.equal(dto.openingBalance, -3000);
  assert.equal(dto.movements.length, 1);
  assert.equal(dto.movements[0].kind, 'مرتجع شراء');
  assert.equal(dto.closingBalance, -2000);
  assert.equal(dto.closingLabel, 'له');
});

test('المرآة: حركة ودفعة «للمصنع» باسم العميل ورقم فاتورته', () => {
  const mirrorLinks = new Map([[900, {
    clientName: 'أحمد محمد الرفاعي', reference: 'INV-2026-00092',
  }]]);
  const movements = q.buildMovements({
    kind: 'Supplier',
    transactions: [{
      TransactionID: 901, PartyID: 11, TransactionDate: '2026-12-10',
      TransactionType: 'Purchase', ReferenceNumber: 'MIR-1',
      ReferenceType: 'MirrorOf:900', GrandTotal: 8000, Notes: null,
    }],
    payments: [{
      PaymentID: 77, TransactionID: 901, PaymentDate: '2026-12-12',
      Amount: 3000, PaymentMethod: 'Bank', Notes: null,
    }],
    mirrorLinks,
  });
  const [invoice, payment] = q.sortMovements(movements);
  assert.equal(invoice.kind, 'فاتورة مرآة — العميل: أحمد محمد الرفاعي');
  assert.equal(invoice.credit, 8000);
  assert.equal(invoice.reference, 'MIR-1 ← فاتورة العميل INV-2026-00092');
  assert.equal(invoice.linkedClientName, 'أحمد محمد الرفاعي');
  assert.equal(invoice.linkedInvoiceReference, 'INV-2026-00092');
  assert.equal(invoice.linkedTransactionId, 900);
  assert.equal(payment.kind, 'دفعة للمصنع — العميل: أحمد محمد الرفاعي');
  assert.equal(payment.debit, 3000);
  assert.equal(payment.reference, 'MIR-1 ← فاتورة العميل INV-2026-00092');
  assert.equal(payment.linkedTransactionId, 900);
  assert.equal(payment.notes, 'تحويل بنكى');
});

test('أعمار الفواتير: الحالي والمسددة لا يدخلان المتأخر، وغياب الاستحقاق يرجع لتاريخ الفاتورة', () => {
  const invoices = q.buildInvoices([
    { // مسددة قديمة — لا متأخر
      TransactionID: 1, ReferenceNumber: 'A', ReferenceType: null,
      TransactionDate: '2026-01-01', DueDate: '2026-01-10',
      GrandTotal: 1000, PaidAmount: 1000,
    },
    { // حالي: الاستحقاق غدًا
      TransactionID: 2, ReferenceNumber: 'B', ReferenceType: null,
      TransactionDate: '2026-12-01', DueDate: '2026-12-23',
      GrandTotal: 2000, PaidAmount: 0,
    },
    { // بلا DueDate: العمر من تاريخ الفاتورة (أكثر من 90)
      TransactionID: 3, ReferenceNumber: 'C', ReferenceType: null,
      TransactionDate: '2026-08-01', DueDate: null,
      GrandTotal: 3000, PaidAmount: 500,
    },
  ], new Date('2026-12-22T00:00:00Z'));
  assert.deepEqual(invoices.map((i) => i.ageLabel),
    ['مسددة', 'حالي', 'أكثر من 90 يوم']);
  assert.equal(q.overdueOf(invoices), 2500);
  const buckets = q.agingBuckets(invoices);
  assert.equal(buckets[0].amount, 2000);
  assert.equal(buckets[4].amount, 2500);
});

test('تقرير الأرصدة: ترتيب بالقيمة المطلقة وفلتر عليه رصيد فقط', () => {
  const rows = q.balancesRows({
    parties: [
      { PartyID: 1, PartyName: 'أ', Phone: '0100', OpeningBalance: 0, BalanceType: null },
      { PartyID: 2, PartyName: 'ب', Phone: null, OpeningBalance: 500, BalanceType: 'C' },
      { PartyID: 3, PartyName: 'ج', Phone: null, OpeningBalance: 0, BalanceType: null },
    ],
    movements: [
      { partyId: 1, date: '2026-12-01', debit: 9000, credit: 0 },
      { partyId: 3, date: '2026-12-02', debit: 100, credit: 100 },
    ],
    openInvoicesByParty: new Map([[1, 4000]]),
    onlyWithBalance: true,
  });
  assert.deepEqual(rows.map((r) => [r.partyId, r.balance, r.balanceLabel]), [
    [1, 9000, 'عليه'],
    [2, -500, 'له'],
  ]);
  assert.equal(rows[0].overdue, 4000);
  assert.equal(rows[0].lastMovementDate, '2026-12-01');
});

// ── طبقة القاعدة بمحاكاة: البحث فقط والدفعات غير المطبقة ─────
function stubPool(handler) {
  const recorded = [];
  return {
    recorded,
    request() {
      const params = {};
      return {
        input(name, _type, value) { params[name] = value; return this; },
        async query(text) {
          recorded.push({ text: text.replace(/\s+/g, ' '), params });
          return { recordset: handler(text.replace(/\s+/g, ' '), params) };
        },
      };
    },
  };
}

test('بحث الأطراف: بلا نص لا استعلام ولا اقتراحات', async () => {
  const pool = stubPool(() => { throw new Error('لا يجب الاستعلام'); });
  assert.deepEqual(await q.searchParties(pool, 'Customer', ''), []);
  assert.deepEqual(await q.searchParties(pool, 'Supplier', '   '), []);
  assert.equal(pool.recorded.length, 0);
});

test('حركات العميل: الدفعات المقدمة غير المطبقة فقط في الاستعلام', async () => {
  const pool = stubPool((text) => {
    if (text.includes('FROM Transactions') && text.includes('GrandTotal, Notes')) {
      return [{
        TransactionID: 101, PartyID: 7, TransactionDate: '2026-12-01',
        TransactionType: 'Sale', ReferenceNumber: 'INV-1',
        ReferenceType: null, GrandTotal: 1000, Notes: null,
      }];
    }
    if (text.includes('FROM Payments')) return [];
    if (text.includes('AppliedToTransactionId IN')) return [];
    if (text.includes('FROM AdditionalCharges')) {
      return [{
        ChargeID: 9, PartyID: 7, ChargeAmount: 250,
        ChargeDescription: 'عربون', CreatedAt: '2026-12-02', Notes: null,
      }];
    }
    return [];
  });
  const movements = await q.loadMovements(pool, 'Customer', [7], null);
  const advanceQuery = pool.recorded.find(
    (r) => r.text.includes('AdditionalCharges') && r.text.includes('TransactionID IS NULL'),
  );
  assert.match(advanceQuery.text, /TransactionID IS NULL/);
  // استعلام الرسوم المطبقة وحركات خزنتها Charge حاضر دائمًا للعميل.
  const chargeQuery = pool.recorded.find(
    (r) => r.text.includes('AppliedToTransactionId IN'),
  );
  assert.match(chargeQuery.text, /Status IN \('Applied', 'Paid'\)/);
  const payQuery = pool.recorded.find((r) => r.text.includes('FROM Payments'));
  assert.match(payQuery.text, /CashboxTransactionID/);
  assert.match(advanceQuery.text, /ChargeType IN \('Advance', 'Other'\) OR ChargeType IS NULL/);
  const txQuery = pool.recorded.find((r) => r.text.includes('GrandTotal, Notes'));
  assert.match(txQuery.text, /InvoiceStatus <> 'Cancelled'/);
  assert.deepEqual(movements.map((m) => [m.kind, m.credit]), [
    ['فاتورة مبيعات', 0],
    ['دفعة مقدمة', 250],
  ]);
});

test('واتساب: تطبيع الرقم المصري وغياب الهاتف', () => {
  const base = {
    partyName: 'عميل', closingBalance: 0, invoices: [],
    overdue: 0, lastMovementDate: null, filterLabel: null,
  };
  assert.match(q.whatsAppLink({ ...base, phone: '01001234567' }),
    /^https:\/\/wa\.me\/201001234567\?/);
  assert.match(q.whatsAppLink({ ...base, phone: '00201001234567' }),
    /^https:\/\/wa\.me\/201001234567\?/);
  assert.equal(q.whatsAppLink({ ...base, phone: '123' }), null);
  assert.equal(q.whatsAppLink({ ...base, phone: null }), null);
});


// ── الرسوم المحصلة بالخزنة وقاعدة منع التكرار الأقوى ──────────
const saraTx = [
  {
    TransactionID: 301, PartyID: 21, TransactionDate: '2026-10-01',
    TransactionType: 'Sale', ReferenceNumber: 'INV-S1',
    ReferenceType: null, GrandTotal: 40000, Notes: null,
  },
  {
    TransactionID: 302, PartyID: 21, TransactionDate: '2026-11-01',
    TransactionType: 'Sale', ReferenceNumber: 'INV-S2',
    ReferenceType: null, GrandTotal: 30000, Notes: null,
  },
];
const saraPayments = [
  {
    PaymentID: 401, TransactionID: 301, PaymentDate: '2026-10-05',
    Amount: 10000, PaymentMethod: 'Cash', Notes: null,
    CashboxTransactionID: null,
  },
  {
    PaymentID: 402, TransactionID: 302, PaymentDate: '2026-11-05',
    Amount: 3094, PaymentMethod: 'Bank', Notes: null,
    CashboxTransactionID: null,
  },
];
const saraCharges = [
  {
    ChargeID: 501, ChargeType: 'Other',
    ChargeDescription: 'رسوم توصيل', ChargeAmount: 1000,
    TransactionID: 301, AppliedToTransactionId: 301,
    CreatedAt: '2026-10-06', Notes: null,
  },
  {
    ChargeID: 502, ChargeType: 'Other',
    ChargeDescription: 'رسوم توصيل', ChargeAmount: 1000,
    TransactionID: 302, AppliedToTransactionId: 302,
    CreatedAt: '2026-11-06', Notes: null,
  },
];
const saraCash = [
  {
    CashboxTransactionID: 601, ReferenceID: 501,
    TransactionDate: '2026-10-06', PaymentID: null,
  },
  {
    CashboxTransactionID: 602, ReferenceID: 502,
    TransactionDate: '2026-11-06', PaymentID: null,
  },
];
const saraParty = {
  PartyID: 21, PartyName: 'م ساره', Phone: '01001234567',
  OpeningBalance: 0, BalanceType: null,
};

test('م ساره: رسوم توصيل 1,000 × 2 محصلة بالخزنة تنقص الختامي 56,906 إلى 54,906', () => {
  // بلا الرسوم: 70,000 مدين − 13,094 دائن = 56,906 عليه.
  const before = q.computeStatement({
    kind: 'Customer', party: saraParty, invoices: [],
    movements: q.buildMovements({
      kind: 'Customer', transactions: saraTx, payments: saraPayments,
    }),
  });
  assert.equal(before.closingBalance, 56906);
  // بالرسوم المحصلة: حركتان دائنتان 1,000 لكل منهما.
  const after = q.computeStatement({
    kind: 'Customer', party: saraParty, invoices: [],
    movements: q.buildMovements({
      kind: 'Customer', transactions: saraTx, payments: saraPayments,
      appliedCharges: saraCharges, chargeCash: saraCash,
    }),
  });
  const charges = after.movements.filter((m) => m.isCharge);
  assert.equal(charges.length, 2);
  assert.deepEqual(charges.map((m) => [m.kind, m.credit, m.reference]), [
    ['رسوم توصيل محصلة', 1000, 'INV-S1'],
    ['رسوم توصيل محصلة', 1000, 'INV-S2'],
  ]);
  assert.equal(charges[0].notes, 'محصلة بالخزنة');
  assert.equal(after.totalCredit, 15094);
  assert.equal(after.closingBalance, 54906);
});

test('منع التكرار الأقوى: دفعة يدوية بنفس المبلغ والفاتورة ولو غير مربوطة وبلا ملاحظات تحذف الرسوم', () => {
  const movements = q.buildMovements({
    kind: 'Customer',
    transactions: [{
      TransactionID: 301, PartyID: 21, TransactionDate: '2026-10-01',
      TransactionType: 'Sale', ReferenceNumber: 'INV-S1',
      ReferenceType: null, GrandTotal: 10000, Notes: null,
    }],
    payments: [{
      PaymentID: 401, TransactionID: 301, PaymentDate: '2026-10-05',
      Amount: 1000, PaymentMethod: 'Cash', Notes: null,
      CashboxTransactionID: null,
    }],
    appliedCharges: [saraCharges[0]],
    chargeCash: [saraCash[0]],
  });
  assert.equal(movements.filter((m) => m.isCharge).length, 0);
  const dto = q.computeStatement({
    kind: 'Customer', party: saraParty, invoices: [], movements,
  });
  // الدفعة وحدها دائنة: 10,000 − 1,000 = 9,000 لا 8,000.
  assert.equal(dto.closingBalance, 9000);
});

test('منع التكرار: الدفعة تُستهلك مرة واحدة — رسمان ودفعة واحدة يبقى رسم واحد دائنًا', () => {
  const second = { ...saraCharges[1], TransactionID: 301, AppliedToTransactionId: 301 };
  const movements = q.buildMovements({
    kind: 'Customer',
    transactions: [{
      TransactionID: 301, PartyID: 21, TransactionDate: '2026-10-01',
      TransactionType: 'Sale', ReferenceNumber: 'INV-S1',
      ReferenceType: null, GrandTotal: 10000, Notes: null,
    }],
    payments: [{
      PaymentID: 401, TransactionID: 301, PaymentDate: '2026-10-05',
      Amount: 1000, PaymentMethod: 'Cash', Notes: null,
      CashboxTransactionID: null,
    }],
    appliedCharges: [saraCharges[0], second],
    chargeCash: saraCash,
  });
  assert.equal(movements.filter((m) => m.isCharge).length, 1);
  const dto = q.computeStatement({
    kind: 'Customer', party: saraParty, invoices: [], movements,
  });
  assert.equal(dto.closingBalance, 8000);
});

test('منع التكرار: الربط بحركة الخزنة أو بدفعة تطبيق مقدمة أو بيان «رسوم» يحذف الرسوم', () => {
  const tx = [{
    TransactionID: 301, PartyID: 21, TransactionDate: '2026-10-01',
    TransactionType: 'Sale', ReferenceNumber: 'INV-S1',
    ReferenceType: null, GrandTotal: 10000, Notes: null,
  }];
  const base = {
    kind: 'Customer', transactions: tx,
    appliedCharges: [saraCharges[0]], chargeCash: [saraCash[0]],
  };
  // مربوطة بحركة خزنة الرسوم نفسها ولو اختلف المبلغ.
  let movements = q.buildMovements({
    ...base,
    payments: [{
      PaymentID: 401, TransactionID: 301, PaymentDate: '2026-10-05',
      Amount: 1500, PaymentMethod: 'Cash', Notes: null,
      CashboxTransactionID: 601,
    }],
  });
  assert.equal(movements.filter((m) => m.isCharge).length, 0);
  // حركة الخزنة مربوطة بالدفعة (PaymentID).
  movements = q.buildMovements({
    ...base,
    chargeCash: [{ ...saraCash[0], PaymentID: 401 }],
    payments: [{
      PaymentID: 401, TransactionID: 301, PaymentDate: '2026-10-05',
      Amount: 1500, PaymentMethod: 'Cash', Notes: null,
      CashboxTransactionID: null,
    }],
  });
  assert.equal(movements.filter((m) => m.isCharge).length, 0);
  // دفعة تطبيق مقدمة بنفس المبلغ.
  movements = q.buildMovements({
    ...base,
    payments: [{
      PaymentID: 401, TransactionID: 301, PaymentDate: '2026-10-05',
      Amount: 1000, PaymentMethod: 'Advance', Notes: null,
      CashboxTransactionID: null,
    }],
  });
  assert.equal(movements.filter((m) => m.isCharge).length, 0);
  // دفعة ببيان «رسوم» بنفس المبلغ.
  movements = q.buildMovements({
    ...base,
    payments: [{
      PaymentID: 401, TransactionID: 301, PaymentDate: '2026-10-05',
      Amount: 1000, PaymentMethod: 'Cash', Notes: 'رسوم توصيل',
      CashboxTransactionID: null,
    }],
  });
  assert.equal(movements.filter((m) => m.isCharge).length, 0);
});

test('الرسوم لا تُحذف بمبلغ مختلف أو فاتورة أخرى، ولا تُضاف بلا حركة خزنة أو للمورد', () => {
  const tx = [...saraTx];
  // دفعة 999 على الفاتورة نفسها ودفعة 1,000 على فاتورة أخرى:
  // لا واحدة تُمثل رسم الفاتورة الأولى.
  let movements = q.buildMovements({
    kind: 'Customer', transactions: tx,
    payments: [
      {
        PaymentID: 401, TransactionID: 301, PaymentDate: '2026-10-05',
        Amount: 999, PaymentMethod: 'Cash', Notes: null,
        CashboxTransactionID: null,
      },
      {
        PaymentID: 402, TransactionID: 302, PaymentDate: '2026-10-05',
        Amount: 1000, PaymentMethod: 'Cash', Notes: null,
        CashboxTransactionID: null,
      },
    ],
    appliedCharges: [saraCharges[0]], chargeCash: [saraCash[0]],
  });
  assert.equal(movements.filter((m) => m.isCharge).length, 1);
  // دفعة بنفس المبلغ والفاتورة لكن مربوطة بحركة خزنة أخرى:
  // دفعة مستقلة لا تحذف الرسوم.
  movements = q.buildMovements({
    kind: 'Customer', transactions: tx,
    payments: [{
      PaymentID: 403, TransactionID: 301, PaymentDate: '2026-10-05',
      Amount: 1000, PaymentMethod: 'Cash', Notes: null,
      CashboxTransactionID: 999,
    }],
    appliedCharges: [saraCharges[0]], chargeCash: [saraCash[0]],
  });
  assert.equal(movements.filter((m) => m.isCharge).length, 1);
  // بلا حركة Charge في الخزنة: لا دليل تحصيل فلا حركة دائنة.
  movements = q.buildMovements({
    kind: 'Customer', transactions: tx, payments: [],
    appliedCharges: saraCharges, chargeCash: [],
  });
  assert.equal(movements.filter((m) => m.isCharge).length, 0);
  // للمورد لا رسوم محصلة في الكشف كما في بلازور.
  movements = q.buildMovements({
    kind: 'Supplier', transactions: tx, payments: [],
    appliedCharges: saraCharges, chargeCash: saraCash,
  });
  assert.equal(movements.filter((m) => m.isCharge).length, 0);
  // بيان بديل من نوع الرسوم عند غياب الوصف.
  movements = q.buildMovements({
    kind: 'Customer', transactions: tx, payments: [],
    appliedCharges: [{ ...saraCharges[0], ChargeDescription: null, ChargeType: 'Shipping' }],
    chargeCash: [saraCash[0]],
  });
  assert.equal(movements.find((m) => m.isCharge).kind, 'رسوم شحن محصلة');
});

// ── ترتيب العرض: بترتيب التاريخ أو تجميع بالفاتورة ────────────
test('ترتيب العرض: الرصيد الجاري صحيح في الوضعين والختامي واحد', () => {
  assert.equal(q.normalizeViewMode(undefined), 'chronological');
  assert.equal(q.normalizeViewMode('grouped'), 'grouped');
  assert.equal(q.normalizeViewMode('bogus'), null);
  const movements = () => q.buildMovements({
    kind: 'Customer',
    transactions: [
      {
        TransactionID: 101, PartyID: 7, TransactionDate: '2026-12-01',
        TransactionType: 'Sale', ReferenceNumber: 'INV-1',
        ReferenceType: null, GrandTotal: 10000, Notes: null,
      },
      {
        TransactionID: 102, PartyID: 7, TransactionDate: '2026-12-03',
        TransactionType: 'Sale', ReferenceNumber: 'INV-2',
        ReferenceType: null, GrandTotal: 5000, Notes: null,
      },
    ],
    payments: [
      {
        PaymentID: 55, TransactionID: 101, PaymentDate: '2026-12-10',
        Amount: 4000, PaymentMethod: 'Cash', Notes: null,
        CashboxTransactionID: null,
      },
      {
        PaymentID: 56, TransactionID: 102, PaymentDate: '2026-12-04',
        Amount: 2000, PaymentMethod: 'Cash', Notes: null,
        CashboxTransactionID: null,
      },
    ],
    advances: [{
      ChargeID: 9, PartyID: 7, ChargeAmount: 500,
      ChargeDescription: 'عربون', CreatedAt: '2026-12-05', Notes: null,
    }],
    appliedCharges: [{
      ChargeID: 501, ChargeType: 'Other', ChargeDescription: 'رسوم توصيل',
      ChargeAmount: 1000, TransactionID: 101, AppliedToTransactionId: 101,
      CreatedAt: '2026-12-11', Notes: null,
    }],
    chargeCash: [{
      CashboxTransactionID: 601, ReferenceID: 501,
      TransactionDate: '2026-12-11', PaymentID: null,
    }],
  });
  const party = {
    PartyID: 7, PartyName: 'عميل تجريبي', Phone: '01001234567',
    OpeningBalance: 1000, BalanceType: 'D',
  };
  // الافتراضي بترتيب التاريخ من الافتتاحي 1,000.
  const chrono = q.computeStatement({
    kind: 'Customer', party, invoices: [], movements: movements(),
  });
  assert.equal(chrono.viewMode, 'chronological');
  assert.equal(chrono.viewModeLabel, null);
  assert.deepEqual(chrono.movements.map((m) => [m.kind, m.runningBalance]), [
    ['فاتورة مبيعات', 11000],
    ['فاتورة مبيعات', 16000],
    ['دفعة من العميل', 14000],
    ['دفعة مقدمة', 13500],
    ['دفعة من العميل', 9500],
    ['رسوم توصيل محصلة', 8500],
  ]);
  assert.equal(chrono.closingBalance, 8500);
  assert.doesNotMatch(chrono.periodLine, /العرض:/);
  // التجميع بالفاتورة: كل فاتورة ودفعاتها ورسومها تحتها،
  // والدفعة المقدمة وحدها في موضعها بالتاريخ، والرصيد الجاري
  // معاد حسابه على ترتيب العرض من الافتتاحي نفسه.
  const grouped = q.computeStatement({
    kind: 'Customer', party, invoices: [], movements: movements(),
    viewMode: 'grouped',
  });
  assert.equal(grouped.viewMode, 'grouped');
  assert.equal(grouped.viewModeLabel, 'العرض: تجميع بالفاتورة');
  assert.deepEqual(
    grouped.movements.map((m) => [m.reference, m.kind, m.runningBalance]),
    [
      ['INV-1', 'فاتورة مبيعات', 11000],
      ['INV-1', 'دفعة من العميل', 7000],
      ['INV-1', 'رسوم توصيل محصلة', 6000],
      ['INV-2', 'فاتورة مبيعات', 11000],
      ['INV-2', 'دفعة من العميل', 9000],
      ['عربون', 'دفعة مقدمة', 8500],
    ],
  );
  assert.equal(grouped.openingBalance, 1000);
  assert.equal(grouped.closingBalance, chrono.closingBalance);
  assert.match(grouped.periodLine, /العرض: تجميع بالفاتورة/);
  const text = decodeURIComponent(grouped.whatsAppLink.split('text=')[1]);
  assert.match(text, /العرض: تجميع بالفاتورة/);
  // التجميع مع فترة: ما قبل الفترة في الافتتاحي والجاري منه.
  const period = q.computeStatement({
    kind: 'Customer', party, invoices: [], movements: movements(),
    from: '2026-12-03', viewMode: 'grouped',
  });
  assert.equal(period.openingBalance, 11000);
  assert.deepEqual(period.movements.map((m) => m.runningBalance),
    [16000, 14000, 13500, 9500, 8500]);
  assert.equal(period.closingBalance, 8500);
});
