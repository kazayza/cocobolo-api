// ===================================
// ورقة تكلفة المصنع — مرآة حرفية لمنطق بلازور:
//   Services/FactoryCostSheet.cs (FactoryCostMath + FactoryCostSheetStore)
//   Services/FactoryCostCatalog.cs (أسماء البنود الافتراضية)
// التخزين: صفوف PriceHistory بـ PriceType = 'CostSheet' (ورقة المنتج)
// و'CostPart' (أوراق المكونات) كما في بلازور. مسار ورقة المنتج القديم
// (ProductForm) يستبدل CostSheet وحدها ولا يمسّ CostPart، أما تسعير
// الجوب أوردر (JobSpec) فيحرّر النوعين معًا ويعيد كتابتهما بدفعة واحدة
// كما يفعل بلازور. الورقة المدمجة «المنتج بالكامل» قراءة فقط: تُقرأ
// أوراق المكونات وتُدمج مع ورقة المنتج (ProductForm.MergedSheet).
// رقم الدفعة (Batch) يُحسب فوق النوعين معًا.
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
// [tier, kind, sort, name, statement, notes, quantity]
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
        quantity: nonNegative(parts[6]),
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

  function add(tier, kind, sort, name, statement, notes, amount, quantity = 0) {
    // مرآة Add في بلازور: الكمية تُكتب نصًا إن كانت موجبة وإلا فراغًا
    const qty = nonNegative(quantity);
    const qtyText = qty <= 0 ? '' : String(Math.round(qty * 10000) / 10000);
    let reason = [
      tier,
      kind,
      String(sort),
      clip(name, 40),
      clip(statement, 50),
      clip(notes, 50),
      qtyText,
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
      const quantity = nonNegative(line?.quantity);
      if (
        name.trim() === '' &&
        statement.trim() === '' &&
        notes.trim() === '' &&
        amount === 0 &&
        quantity === 0
      ) {
        continue;
      }
      add(tier, 'item', sort++, name, statement, notes, amount, quantity);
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
    quantity: nonNegative(line?.quantity),
    amount: nonNegative(line?.amount),
  }));
  sheet.touched = raw.touched === true;
  sheet.loadedWithData = raw.loadedWithData === true;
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
      quantity: nonNegative(line.quantity),
      amount: round2(nonNegative(line.amount)),
    })),
    loadedWithData: sheet.loadedWithData === true,
    totals: computeTotals(sheet),
  };
}

// مرآة FactoryCostSheetStore.StatementError: البيان إجباري لأي بند
// له مبلغ أو كمية أو ملحوظة.
function statementError(sheets) {
  for (const sheet of sheets || []) {
    for (const line of sheet?.lines || []) {
      const filled =
        nonNegative(line.amount) !== 0 ||
        nonNegative(line.quantity) !== 0 ||
        String(line.notes ?? '').trim() !== '';
      if (filled && String(line.statement ?? '').trim() === '') {
        const name = String(line.name ?? '').trim();
        const label = name === '' ? 'بند بلا اسم' : `البند «${name}»`;
        return `البيان إجباري: ${label} له مبلغ أو كمية أو ملحوظة وبيان فارغ.`;
      }
    }
  }
  return null;
}

// مرآة FactoryCostSheetStore.ReadParts: أحدث دفعة CostPart فقط،
// والتفكيك [componentId, tier, kind, sort, name, statement, notes, quantity]
function parsePartSheets(rows) {
  const parts = {};
  const list = (rows || []).filter((row) => row && row.PriceType === PART_PRICE_TYPE);
  if (list.length === 0) return { parts, batch: 0 };
  const batch = Math.max(...list.map((row) => Number(row.OldPrice) || 0));
  for (const row of list) {
    if ((Number(row.OldPrice) || 0) !== batch) continue;
    const fields = String(row.ChangeReason || '').split(SEP);
    if (fields.length < 3) continue;
    const componentId = parseInt(fields[0], 10);
    const tier = fields[1];
    const kind = fields[2];
    if (!Number.isInteger(componentId) || componentId <= 0) continue;
    if (!TIERS.includes(tier)) continue;
    if (!parts[componentId]) parts[componentId] = emptySheets();
    const sheet = parts[componentId][tier];
    const amount = nonNegative(row.NewPrice);
    if (kind === 'pack') sheet.packaging = amount;
    else if (kind === 'internal') sheet.internalTransport = amount;
    else if (kind === 'deliver') sheet.delivery = amount;
    else if (kind === 'item') {
      sheet.lines.push({
        name: fields[4] || '',
        statement: fields[5] || '',
        notes: fields[6] || '',
        amount,
        quantity: nonNegative(fields[7]),
      });
    } else {
      continue;
    }
    sheet.loadedWithData = true;
  }
  return { parts, batch };
}

// مرآة FactoryCostSheetStore.BuildPartRows (قصّ 40 للبيان والملاحظات)
function buildPartRows(productId, user, customerId, parts, batch, now = new Date()) {
  const rows = [];
  const changedBy = String(user || '').trim() ? String(user) : 'System';
  function add(componentId, tier, kind, sort, name, statement, notes, amount, quantity = 0) {
    const qty = nonNegative(quantity);
    let reason = [
      String(componentId),
      tier,
      kind,
      String(sort),
      clip(name, 40),
      clip(statement, 40),
      clip(notes, 40),
      qty > 0 ? String(qty) : '',
    ].join(SEP);
    if (reason.length > 255) reason = reason.slice(0, 255);
    rows.push({
      productId,
      priceType: PART_PRICE_TYPE,
      oldPrice: batch,
      newPrice: round2(nonNegative(amount)),
      changedBy,
      changedAt: now,
      changeReason: reason,
      customerId: customerId ?? null,
    });
  }
  for (const [componentIdKey, sheets] of Object.entries(parts || {})) {
    const componentId = parseInt(componentIdKey, 10);
    if (!Number.isInteger(componentId) || componentId <= 0) continue;
    for (const tier of TIERS) {
      const sheet = sheets?.[tier];
      if (!sheet) continue;
      add(componentId, tier, 'pack', 0, '', '', '', sheet.packaging);
      add(componentId, tier, 'internal', 0, '', '', '', sheet.internalTransport);
      add(componentId, tier, 'deliver', 0, '', '', '', sheet.delivery);
      let sort = 1;
      for (const line of sheet.lines || []) {
        const name = String(line?.name ?? '');
        const statement = String(line?.statement ?? '');
        const notes = String(line?.notes ?? '');
        const amount = Number(line?.amount) || 0;
        const quantity = nonNegative(line?.quantity);
        if (
          name.trim() === '' &&
          statement.trim() === '' &&
          notes.trim() === '' &&
          amount === 0 &&
          quantity === 0
        ) {
          continue;
        }
        add(componentId, tier, 'item', sort++, name, statement, notes, amount, quantity);
      }
    }
  }
  return rows;
}

function sanitizePartSheets(raw) {
  const parts = {};
  if (!raw || typeof raw !== 'object') return parts;
  for (const [key, sheets] of Object.entries(raw)) {
    const componentId = parseInt(key, 10);
    if (!Number.isInteger(componentId) || componentId <= 0) continue;
    parts[componentId] = sanitizeSheets(sheets);
  }
  return parts;
}

// «المنتج بالكامل» المدمج للقراءة فقط (JobSpec.JobMergedSheet):
// شيت المنتج + شيتات مكوناته × كمية كل مكوّن، والنسب مرة واحدة
// على المدمج. البنود تُجمع بترتيب ظهورها (اسم+بيان+ملاحظات).
function mergedSheet(ownSheet, components, parts, tier) {
  const merged = emptySheet(tier);
  merged.packaging = nonNegative(ownSheet?.packaging);
  merged.internalTransport = nonNegative(ownSheet?.internalTransport);
  merged.delivery = nonNegative(ownSheet?.delivery);
  merged.loadedWithData = ownSheet?.loadedWithData === true;
  // بلازور يجمع بنود المكونات على بند بنفس الاسم (قصّ + بلا حساسية
  // لحالة الأحرف) وكمية البند لا تُضرب في كمية المكوّن.
  function addLines(sheet, qty, scaleQuantity) {
    for (const line of sheet?.lines || []) {
      if (scaleQuantity) {
        merged.lines.push({
          name: String(line.name ?? ''),
          statement: String(line.statement ?? ''),
          notes: String(line.notes ?? ''),
          amount: nonNegative(line.amount),
          quantity: nonNegative(line.quantity),
        });
        continue;
      }
      const key = String(line.name ?? '').trim().toLowerCase();
      const existing = merged.lines.find(
        (x) => String(x.name ?? '').trim().toLowerCase() === key
      );
      if (existing) {
        existing.amount = round2(existing.amount + nonNegative(line.amount) * qty);
        existing.quantity = round2(existing.quantity + nonNegative(line.quantity));
      } else {
        merged.lines.push({
          name: String(line.name ?? ''),
          statement: String(line.statement ?? ''),
          notes: String(line.notes ?? ''),
          amount: round2(nonNegative(line.amount) * qty),
          quantity: nonNegative(line.quantity),
        });
      }
    }
  }
  addLines(ownSheet, 1, true);
  for (const component of components || []) {
    const componentId = component.componentId ?? component.ComponentID;
    const partSheet = parts?.[componentId]?.[tier];
    if (!partSheet) continue;
    const qty = Number(component.quantity ?? component.Quantity) > 0
      ? Number(component.quantity ?? component.Quantity)
      : 1;
    merged.packaging = round2(merged.packaging + nonNegative(partSheet.packaging) * qty);
    merged.internalTransport = round2(
      merged.internalTransport + nonNegative(partSheet.internalTransport) * qty
    );
    merged.delivery = round2(merged.delivery + nonNegative(partSheet.delivery) * qty);
    if (partSheet.loadedWithData) merged.loadedWithData = true;
    addLines(partSheet, qty, false);
  }
  return merged;
}

// إجمالي باقة الجوب أوردر (JobSpec.JobTierTotal): null إن لم تُلمس
// الباقة ولم تحمل مبالغ ولم تُحمَّل ببيانات — فتبقى تكلفتها كما هي.
function jobTierTotal(ownSheets, components, parts, tier) {
  const own = ownSheets?.[tier];
  const anyPart = Object.values(parts || {}).some((sheets) => {
    const sheet = sheets?.[tier];
    return sheet && (sheetHasAmounts(sheet) || sheet.loadedWithData || sheet.touched);
  });
  const any = own && (own.touched || sheetHasAmounts(own) || own.loadedWithData);
  if (!any && !anyPart) return null;
  return round2(computeTotals(mergedSheet(own, components, parts, tier)).total);
}


// ═══════════════════════════════════════════════════════════════
// الورقة المدمجة «المنتج بالكامل» — قراءة فقط
// مرآة ProductForm.MergedSheet + FactoryCostSheetStore.ReadParts في
// بلازور (301b3e9): ورقة المنتج + أوراق مكوناته مضروبة في كمية كل
// مكوّن، في ورقة واحدة تُحسب نسبها (15% / 5% / 2%) مرة واحدة على
// المجموع المدمج — لا ورقة «المنتج نفسه» منفصلة ولا نسب لكل مكوّن.
// ═══════════════════════════════════════════════════════════════

const TIER_LABELS = {
  CClass: 'ستاندرد',
  Premium: 'بريميوم',
  Elite: 'إيليت',
};

// كمية المكوّن كما في بلازور (PartQty): الموجبة كما هي وإلا 1
function componentQuantity(component) {
  const qty = parseInt(component?.quantity ?? component?.Quantity, 10);
  return Number.isInteger(qty) && qty > 0 ? qty : 1;
}

function componentIdOf(component) {
  const id = parseInt(
    component?.componentId ?? component?.ComponentID ?? component?.ComponentId,
    10
  );
  return Number.isInteger(id) && id > 0 ? id : 0;
}

// دمج باقة واحدة: بنود المنتج أولًا بترتيبها، ثم بنود كل مكوّن
// مضروبة في كميته؛ البند الذي يطابق اسمًا قائمًا (بعد التقليم ودون
// حساسية لحالة الحروف — OrdinalIgnoreCase في بلازور) يُجمع عليه
// ويبقى بيانه وملاحظاته من أول ظهور. التغليف والنقل الداخلي ونقل
// التسليم تُجمع بنفس الضرب. كمية البند تُجمع دون ضرب كما في
// JobSpec.JobMergedSheet (نموذج المنتج في بلازور يُسقطها أصلًا من
// العرض المدمج؛ المبالغ متطابقة في الموضعين).
function mergeTierSheet(tier, ownSheet, components, partSheets) {
  const own = ownSheet || emptySheet(tier);
  const merged = emptySheet(tier);
  merged.packaging = nonNegative(own.packaging);
  merged.internalTransport = nonNegative(own.internalTransport);
  merged.delivery = nonNegative(own.delivery);
  merged.loadedWithData = Boolean(own.loadedWithData);
  for (const line of own.lines || []) {
    merged.lines.push({
      name: String(line.name ?? ''),
      statement: String(line.statement ?? ''),
      notes: String(line.notes ?? ''),
      quantity: nonNegative(line.quantity),
      amount: round2(nonNegative(line.amount)),
    });
  }

  for (const component of components || []) {
    const componentId = componentIdOf(component);
    if (componentId <= 0) continue;
    const part = partSheets?.[componentId]?.[tier];
    if (!part) continue;
    const qty = componentQuantity(component);
    merged.packaging = round2(
      merged.packaging + nonNegative(part.packaging) * qty
    );
    merged.internalTransport = round2(
      merged.internalTransport + nonNegative(part.internalTransport) * qty
    );
    merged.delivery = round2(
      merged.delivery + nonNegative(part.delivery) * qty
    );
    if (part.loadedWithData) merged.loadedWithData = true;
    for (const line of part.lines || []) {
      const key = String(line.name ?? '').trim().toLowerCase();
      const existing = merged.lines.find(
        (x) => String(x.name ?? '').trim().toLowerCase() === key
      );
      if (existing) {
        existing.amount = round2(
          existing.amount + nonNegative(line.amount) * qty
        );
        existing.quantity = nonNegative(
          existing.quantity + nonNegative(line.quantity)
        );
      } else {
        merged.lines.push({
          name: String(line.name ?? ''),
          statement: String(line.statement ?? ''),
          notes: String(line.notes ?? ''),
          quantity: nonNegative(line.quantity),
          amount: round2(nonNegative(line.amount) * qty),
        });
      }
    }
  }
  return merged;
}

// الورقة المدمجة للباقات الثلاث
function mergeSheets(ownSheets, components, partSheets) {
  const merged = {};
  for (const tier of TIERS) {
    merged[tier] = mergeTierSheet(
      tier,
      ownSheets?.[tier],
      components,
      partSheets
    );
  }
  return merged;
}

// جسم استجابة «المنتج بالكامل» بقائمة حقول مغلقة: لا سعر بيع ولا
// هامش ولا سعر شراء خام يخرج من هنا لأي دور — المصنع لا يرى البيع
// أبدًا، والشاشة شاشة تكلفة فقط كما في درج بلازور. أي حقل إضافي في
// صف المنتج الوارد يُسقط لأنه لا يُنسخ أصلًا.
function mergedCostToResponse({ product, components, ownSheets, partSheets }) {
  const merged = mergeSheets(ownSheets, components, partSheets);
  const tiers = {};
  let hasData = false;
  for (const tier of TIERS) {
    const sheet = merged[tier];
    const tierHasData = sheet.loadedWithData || sheetHasAmounts(sheet);
    if (tierHasData) hasData = true;
    tiers[tier] = {
      label: TIER_LABELS[tier],
      hasData: tierHasData,
      ...sheetToResponse(sheet),
    };
  }
  return {
    productId: parseInt(product?.ProductID ?? product?.productId, 10) || 0,
    productName: String(product?.ProductName ?? product?.productName ?? ''),
    readOnly: true,
    hasData,
    // المكونات الداخلة في الدمج بالاسم والكمية فقط — الورقة واحدة
    // مدمجة، فلا إجماليات منفصلة لكل مكوّن تُعرض بجانبها
    components: (components || [])
      .filter((component) => componentIdOf(component) > 0)
      .map((component) => ({
        componentId: componentIdOf(component),
        name: String(
          component.componentName ?? component.ComponentName ?? ''
        ),
        quantity: componentQuantity(component),
      })),
    tiers,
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
  parsePartSheets,
  componentQuantity,
  mergeSheets,
  mergedCostToResponse,
  TIER_LABELS,
  buildRows,
  sanitizeSheets,
  sheetToResponse,
  statementError,
  buildPartRows,
  sanitizePartSheets,
  mergedSheet,
  jobTierTotal,
};
