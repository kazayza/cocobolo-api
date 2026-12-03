// ===================================
// ورقة تكلفة المصنع — مرآة حرفية لمنطق بلازور:
//   Services/FactoryCostSheet.cs (FactoryCostMath + FactoryCostSheetStore)
//   Services/FactoryCostCatalog.cs (أسماء البنود الافتراضية)
// التخزين: صفوف PriceHistory بـ PriceType = 'CostSheet' فقط (ورقة المنتج).
// صفوف 'CostPart' (أوراق المكونات) ملك لبلازور وحده — لا تُقرأ هنا ولا تُمسّ
// عند الحفظ، لأن الموبايل لا يحرّر أوراق المكونات؛ بلازور يعيد كتابة النوعين
// معًا لأنه يحملهما معًا في الذاكرة، أما هنا فحذف CostPart سيُفقد بيانات
// لا يملك الموبايل نسختها. رقم الدفعة (Batch) يُحسب فوق النوعين معًا كما
// يفعل بلازور حتى لا تتصادم الدفعات بين الكاتبين.
// ===================================

const PRICE_TYPE = 'CostSheet';
const PART_PRICE_TYPE = 'CostPart';
const SEP = '¦'; // U+00A6 — نفس فاصل بلازور

const TIERS = ['CClass', 'Premium', 'Elite'];

// أعمدة سعر التكلفة في جدول Products لكل باقة (بلازور ProductForm:
// CClassCost→PurchasePriceCClass، PremiumCost→PurchasePrice،
// EliteCost→PurchasePriceElite)
const TIER_COST_COLUMN = {
  CClass: 'PurchasePriceCClass',
  Premium: 'PurchasePrice',
  Elite: 'PurchasePriceElite',
};

const INDIRECT_RATE = 0.15;
const PROFIT_RATE = 0.05;
const DEVIATION_RATE = 0.02;

const DEFAULT_ITEM_NAMES = ['قماش', 'دهان', 'نجارة', 'إسفنج', 'خشب', 'إكسسوار'];

// تقريب منزلتين بعيدًا عن الصفر — مرآة Math.Round(v, 2, AwayFromZero).
// الكسور هنا موجبة عمليًا (المبالغ تُصفّى من السالب قبل الحساب)، ودفعة
// الإبسيلون تعالج تمثيل الفاصلة العائمة (2.675*100 = 267.49999...).
function round2(value) {
  const n = Number(value) || 0;
  const r = Math.round(Math.abs(n) * 100 + 1e-9) / 100;
  return n < 0 ? -r : r;
}

// مرآة FactoryCostMath.NonNegative
function nonNegative(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return n < 0 ? 0 : n;
}

function emptySheet(tier) {
  return {
    tier,
    packaging: 0,
    internalTransport: 0,
    delivery: 0,
    lines: [],
    loadedWithData: false,
  };
}

function emptySheets() {
  return {
    CClass: emptySheet('CClass'),
    Premium: emptySheet('Premium'),
    Elite: emptySheet('Elite'),
  };
}

// مرآة FactoryCostTierSheet.HasAmounts
function sheetHasAmounts(sheet) {
  if (!sheet) return false;
  return (
    nonNegative(sheet.packaging) !== 0 ||
    nonNegative(sheet.internalTransport) !== 0 ||
    nonNegative(sheet.delivery) !== 0 ||
    (sheet.lines || []).some((line) => nonNegative(line.amount) !== 0)
  );
}

// مرآة FactoryCostMath: Direct/Base/Indirect/Profit/Deviation/Total
function computeTotals(sheet) {
  const lines = sheet?.lines || [];
  const direct = round2(
    lines.reduce((sum, line) => sum + nonNegative(line.amount), 0)
  );
  const base = round2(
    direct + nonNegative(sheet?.packaging) + nonNegative(sheet?.internalTransport)
  );
  const indirect = round2(base * INDIRECT_RATE);
  const profit = round2((base + indirect) * PROFIT_RATE);
  const deviation = round2(base * DEVIATION_RATE);
  const total = round2(
    base + indirect + profit + deviation + nonNegative(sheet?.delivery)
  );
  return { direct, base, indirect, profit, deviation, total };
}

// مرآة FactoryCostSheetStore.Read: أحدث دفعة فقط (أعلى OldPrice) من صفوف
// 'CostSheet'، وتفكيك ChangeReason بالفاصل ¦:
// [tier, kind, sort, name, statement, notes]
function parseSheets(rows) {
  const sheets = emptySheets();
  const list = (rows || []).filter((row) => row && row.PriceType === PRICE_TYPE);
  if (list.length === 0) return { sheets, batch: 0 };

  const batch = Math.max(...list.map((row) => Number(row.OldPrice) || 0));
  for (const row of list) {
    if ((Number(row.OldPrice) || 0) !== batch) continue;
    const parts = String(row.ChangeReason || '').split(SEP);
    if (parts.length < 2) continue;
    const tier = parts[0];
    const kind = parts[1];
    if (!TIERS.includes(tier)) continue;
    const sheet = sheets[tier];
    const amount = nonNegative(row.NewPrice);
    if (kind === 'pack') sheet.packaging = amount;
    else if (kind === 'internal') sheet.internalTransport = amount;
    else if (kind === 'deliver') sheet.delivery = amount;
    else if (kind === 'item') {
      sheet.lines.push({
        name: parts[3] || '',
        statement: parts[4] || '',
        notes: parts[5] || '',
        amount,
      });
    } else {
      continue;
    }
    sheet.loadedWithData = true;
  }
  return { sheets, batch };
}

// مرآة FactoryCostSheetStore.Clip: استبدال الفاصل بمسافة + قصّ + تقليم
function clip(value, max) {
  const text = String(value ?? '').replaceAll(SEP, ' ').trim();
  return text.length <= max ? text : text.slice(0, max);
}

// مرآة FactoryCostSheetStore.BuildRows (ورقة المنتج فقط — بلا أجزاء مكونات)
function buildRows(productId, user, customerId, sheets, batch, now = new Date()) {
  const rows = [];
  const changedBy = String(user || '').trim() ? String(user) : 'System';

  function add(tier, kind, sort, name, statement, notes, amount) {
    let reason = [
      tier,
      kind,
      String(sort),
      clip(name, 40),
      clip(statement, 50),
      clip(notes, 50),
    ].join(SEP);
    if (reason.length > 255) reason = reason.slice(0, 255);
    rows.push({
      productId,
      priceType: PRICE_TYPE,
      oldPrice: batch,
      newPrice: round2(nonNegative(amount)),
      changedBy,
      changedAt: now,
      changeReason: reason,
      customerId: customerId ?? null,
    });
  }

  for (const tier of TIERS) {
    const sheet = sheets?.[tier];
    if (!sheet) continue;
    add(tier, 'pack', 0, '', '', '', sheet.packaging);
    add(tier, 'internal', 0, '', '', '', sheet.internalTransport);
    add(tier, 'deliver', 0, '', '', '', sheet.delivery);
    let sort = 1;
    for (const line of sheet.lines || []) {
      const name = String(line?.name ?? '');
      const statement = String(line?.statement ?? '');
      const notes = String(line?.notes ?? '');
      const amount = Number(line?.amount) || 0;
      if (
        name.trim() === '' &&
        statement.trim() === '' &&
        notes.trim() === '' &&
        amount === 0
      ) {
        continue;
      }
      add(tier, 'item', sort++, name, statement, notes, amount);
    }
  }
  return rows;
}

// تطبيع ورقة واردة من العميل إلى الشكل الداخلي الآمن
function sanitizeSheet(raw, tier) {
  const sheet = emptySheet(tier);
  if (!raw || typeof raw !== 'object') return sheet;
  sheet.packaging = nonNegative(raw.packaging);
  sheet.internalTransport = nonNegative(raw.internalTransport);
  sheet.delivery = nonNegative(raw.delivery);
  const rawLines = Array.isArray(raw.lines) ? raw.lines.slice(0, 200) : [];
  sheet.lines = rawLines.map((line) => ({
    name: String(line?.name ?? ''),
    statement: String(line?.statement ?? ''),
    notes: String(line?.notes ?? ''),
    amount: nonNegative(line?.amount),
  }));
  return sheet;
}

function sanitizeSheets(raw) {
  const sheets = emptySheets();
  for (const tier of TIERS) {
    sheets[tier] = sanitizeSheet(raw?.[tier], tier);
  }
  return sheets;
}

// شكل الاستجابة للعميل: الورقة + إجمالياتها المحسوبة بنفس صيغة بلازور
function sheetToResponse(sheet) {
  return {
    packaging: nonNegative(sheet.packaging),
    internalTransport: nonNegative(sheet.internalTransport),
    delivery: nonNegative(sheet.delivery),
    lines: (sheet.lines || []).map((line) => ({
      name: String(line.name ?? ''),
      statement: String(line.statement ?? ''),
      notes: String(line.notes ?? ''),
      amount: nonNegative(line.amount),
    })),
    totals: computeTotals(sheet),
  };
}

module.exports = {
  PRICE_TYPE,
  PART_PRICE_TYPE,
  SEP,
  TIERS,
  TIER_COST_COLUMN,
  DEFAULT_ITEM_NAMES,
  round2,
  nonNegative,
  emptySheets,
  sheetHasAmounts,
  computeTotals,
  parseSheets,
  buildRows,
  sanitizeSheets,
  sheetToResponse,
};
