// ===================================
// الجوب أوردر (JobSpec) — استعلامات مرآة بلازور JobSpec.razor
// (301b3e9): بحث العملاء، ملف العميل ببطاقات منتجاته (بلا أسعار
// إطلاقًا)، الفواتير المرتبطة وتسليمها، الاستفسارات وسجل
// التغيرات، شيت تسعير الثلاث باقات (المنتج بالكامل/بالمكونات)،
// «التكلفة كما هي»، «لا يمكن التسعير»، وبدائل المصنع واعتمادها.
// التخزين كله قائم: Products/ProductComponents/ProductImages/
// ProductFactoryAlternatives(+Images)/PriceHistory/SpecAnswers/
// PricingMargins — لا SQL جديدًا.
// ===================================

const { sql, connectDB } = require('../../core/database');
const logic = require('./job-spec.logic');
const factoryCost = require('../products/factory-cost.sheet');
const productsQueries = require('../products/products.queries');

function inList(ids) {
  const clean = [...new Set((ids || []).map((x) => parseInt(x, 10)).filter((x) => x > 0))];
  return clean.length ? clean.join(',') : '0';
}

async function tableExists(pool, name) {
  try {
    const result = await pool.request()
      .input('name', sql.NVarChar(128), `dbo.${name}`)
      .query('SELECT OBJECT_ID(@name) AS Id');
    return result.recordset[0]?.Id != null;
  } catch (_) {
    return false;
  }
}

async function columnExists(pool, table, column) {
  try {
    const result = await pool.request()
      .query(`SELECT COL_LENGTH('dbo.${table}', '${column}') AS Len`);
    return result.recordset[0]?.Len != null;
  } catch (_) {
    return false;
  }
}

// بحث العملاء (LoadCustomerChoicesAsync): عملاء لهم منتجات،
// مرتبون بالاسم، والمطابقة عربية والحد 30.
async function searchCustomers(search) {
  const pool = await connectDB();
  const result = await pool.request().query(`
    SELECT pa.PartyID AS partyId, pa.PartyName AS partyName, pa.Phone AS phone,
           COUNT(p.ProductID) AS productCount
    FROM Products p
    INNER JOIN Parties pa ON p.Customer = pa.PartyID
    WHERE p.Customer IS NOT NULL
    GROUP BY pa.PartyID, pa.PartyName, pa.Phone
    ORDER BY pa.PartyName
  `);
  const rows = result.recordset || [];
  const term = String(search ?? '').trim();
  const filtered = term
    ? rows.filter(
        (r) => logic.containsArabic(r.partyName, term) || logic.containsArabic(r.phone, term)
      )
    : rows;
  return { customers: filtered.slice(0, 30), total: filtered.length };
}

async function userDisplayNames(pool) {
  const result = await pool.request().query(`
    SELECT Username, FullName FROM Users WHERE Username IS NOT NULL
  `);
  const map = new Map();
  for (const row of result.recordset || []) {
    const key = String(row.Username).toLowerCase();
    if (!map.has(key)) map.set(key, row.FullName || row.Username);
  }
  return map;
}

function displayName(names, username) {
  if (!username) return '';
  return names.get(String(username).toLowerCase()) || username;
}

// إجابات مواصفات جماعية لمالكين من نوع واحد
async function specAnswersBulk(pool, ownerType, ownerIds) {
  const byOwner = new Map();
  const ids = [...new Set((ownerIds || []).filter((x) => x > 0))];
  if (ids.length === 0) return byOwner;
  if (!(await tableExists(pool, 'SpecAnswers'))) return byOwner;
  const result = await pool.request()
    .input('ownerType', sql.NVarChar(20), ownerType)
    .query(`
      SELECT OwnerId, QuestionId, OptionId, NumberValue, TextValue
      FROM SpecAnswers
      WHERE OwnerType = @ownerType AND OwnerId IN (${inList(ids)})
    `);
  for (const row of result.recordset || []) {
    const list = byOwner.get(row.OwnerId) || [];
    list.push({
      questionId: row.QuestionId,
      optionId: row.OptionId ?? null,
      numberValue: row.NumberValue == null ? null : Number(row.NumberValue),
      textValue: row.TextValue ?? null,
    });
    byOwner.set(row.OwnerId, list);
  }
  return byOwner;
}

// تسليم الفواتير (LoadInvoiceDeliveryAsync) — غياب الجداول يعني
// «حالة التسليم غير متاحة» كما في بلازور، لا خطأ.
async function invoiceDelivery(pool, invoiceIds) {
  const marks = new Map();
  if (!invoiceIds.length) return { known: true, marks };
  try {
    const invoiced = await pool.request().query(`
      SELECT TransactionID AS id, SUM(Quantity) AS qty
      FROM TransactionDetails
      WHERE TransactionID IN (${inList(invoiceIds)})
      GROUP BY TransactionID
    `);
    const accepted = await pool.request().query(`
      SELECT ev.TransactionID AS id, SUM(item.AcceptedQty) AS qty
      FROM InvoiceDeliveryItems item
      INNER JOIN InvoiceDeliveries ev ON item.DeliveryId = ev.DeliveryId
      WHERE ev.TransactionID IN (${inList(invoiceIds)}) AND ev.IsVoided = 0
      GROUP BY ev.TransactionID
    `);
    const settled = await pool.request().query(`
      SELECT TransactionID AS id, SUM(Quantity) AS qty
      FROM DeliveryMaintenanceItems
      WHERE TransactionID IN (${inList(invoiceIds)})
        AND IsVoided = 0 AND Status = 'ClosedByCredit'
      GROUP BY TransactionID
    `);
    const events = await pool.request().query(`
      SELECT TransactionID AS id, DeliveryDate, CompletedInvoice
      FROM InvoiceDeliveries
      WHERE TransactionID IN (${inList(invoiceIds)}) AND IsVoided = 0
    `);
    const acceptedMap = new Map((accepted.recordset || []).map((r) => [r.id, Number(r.qty) || 0]));
    const settledMap = new Map((settled.recordset || []).map((r) => [r.id, Number(r.qty) || 0]));
    const eventsById = new Map();
    for (const ev of events.recordset || []) {
      const list = eventsById.get(ev.id) || [];
      list.push(ev);
      eventsById.set(ev.id, list);
    }
    const invoicedMap = new Map((invoiced.recordset || []).map((r) => [r.id, Number(r.qty) || 0]));
    const ids = new Set([...invoicedMap.keys(), ...eventsById.keys()]);
    for (const id of ids) {
      const evs = eventsById.get(id) || [];
      const open = (invoicedMap.get(id) || 0) - (acceptedMap.get(id) || 0) - (settledMap.get(id) || 0);
      const finished = evs.length > 0 && (evs.some((e) => e.CompletedInvoice) || open <= 0.0005);
      let finishedOn = null;
      if (finished) {
        const completing = evs.filter((e) => e.CompletedInvoice).map((e) => e.DeliveryDate);
        const poolDates = completing.length ? completing : evs.map((e) => e.DeliveryDate);
        finishedOn = poolDates.sort((a, b) => new Date(b) - new Date(a))[0] || null;
      }
      marks.set(id, { started: evs.length > 0, finished, finishedOn });
    }
    return { known: true, marks };
  } catch (_) {
    return { known: false, marks };
  }
}

// بناء بطاقات منتجات (BuildCardsAsync + AttachInvoices/Notes/Changes)
// بلا أي حقل سعر أو تكلفة في الناتج.
async function buildCards(pool, products, auth) {
  if (!products.length) return [];
  const perms = logic.permissionsFor(auth);
  const productIds = products.map((p) => p.ProductID);
  const questions = await productsQueries.getStandardSpecQuestions();

  const hasPrimary = await columnExists(pool, 'ProductImages', 'IsPrimary');
  const imagesResult = await pool.request().query(`
    SELECT ProductImagesID, ProductID, ImagePath ${hasPrimary ? ', IsPrimary' : ''}
    FROM ProductImages
    WHERE ProductID IN (${inList(productIds)})
    ORDER BY ProductID ${hasPrimary ? ', IsPrimary DESC' : ''}, ProductImagesID
  `);
  const imagesByProduct = new Map();
  for (const img of imagesResult.recordset || []) {
    const list = imagesByProduct.get(img.ProductID) || [];
    list.push(img.ProductImagesID > 0 ? `/api/product-image-by-id/${img.ProductImagesID}` : img.ImagePath);
    imagesByProduct.set(img.ProductID, list.filter(Boolean));
  }

  const hasLink = await columnExists(pool, 'ProductComponents', 'LinkedProductId');
  const componentsResult = await pool.request().query(`
    SELECT ComponentID, ProductID, ComponentName, Quantity
           ${hasLink ? ', LinkedProductId' : ''}
    FROM ProductComponents
    WHERE ProductID IN (${inList(productIds)})
    ORDER BY ProductID, ComponentID
  `);
  const components = componentsResult.recordset || [];
  const componentsByProduct = new Map();
  for (const comp of components) {
    const list = componentsByProduct.get(comp.ProductID) || [];
    list.push(comp);
    componentsByProduct.set(comp.ProductID, list);
  }
  const linkedIds = [...new Set(components.map((c) => c.LinkedProductId).filter((x) => x > 0))];
  const linkedNames = new Map();
  if (linkedIds.length) {
    const linked = await pool.request().query(`
      SELECT ProductID, ProductName FROM Products WHERE ProductID IN (${inList(linkedIds)})
    `);
    for (const row of linked.recordset || []) linkedNames.set(row.ProductID, row.ProductName);
  }
  const componentImages = new Map();
  if (components.length && (await tableExists(pool, 'ComponentImages'))) {
    try {
      const imgs = await pool.request().query(`
        SELECT ComponentId, ImagePath FROM ComponentImages
        WHERE ComponentId IN (${inList(components.map((c) => c.ComponentID))})
      `);
      for (const img of imgs.recordset || []) {
        if (!img.ImagePath) continue;
        const list = componentImages.get(img.ComponentId) || [];
        list.push(img.ImagePath);
        componentImages.set(img.ComponentId, list);
      }
    } catch (_) { /* صور القطع اختيارية كما في بلازور */ }
  }

  // البدائل غير المرفوضة + صورها — بلا أسعار على البطاقة
  const alternativesByProduct = new Map();
  if (await tableExists(pool, 'ProductFactoryAlternatives')) {
    const alts = await pool.request().query(`
      SELECT AlternativeID, ProductID, AlternativeName, SpecificationSummary,
             ManufacturingDescription, Period, Status, IsPrimary
      FROM ProductFactoryAlternatives
      WHERE ProductID IN (${inList(productIds)}) AND Status <> 'Rejected'
      ORDER BY ProductID, AlternativeID
    `);
    const altRows = alts.recordset || [];
    const altImages = new Map();
    if (altRows.length && (await tableExists(pool, 'ProductFactoryAlternativeImages'))) {
      const imgs = await pool.request().query(`
        SELECT AlternativeID, ImagePath FROM ProductFactoryAlternativeImages
        WHERE AlternativeID IN (${inList(altRows.map((a) => a.AlternativeID))})
        ORDER BY AlternativeID, AlternativeImageID
      `);
      for (const img of imgs.recordset || []) {
        if (!img.ImagePath) continue;
        const list = altImages.get(img.AlternativeID) || [];
        list.push(img.ImagePath);
        altImages.set(img.AlternativeID, list);
      }
    }
    const altAnswers = await specAnswersBulk(pool, 'Alternative', altRows.map((a) => a.AlternativeID));
    for (const alt of altRows) {
      const specs = logic.specLines(questions, altAnswers.get(alt.AlternativeID) || []);
      const list = alternativesByProduct.get(alt.ProductID) || [];
      list.push({
        alternativeId: alt.AlternativeID,
        name: alt.AlternativeName,
        summary: alt.SpecificationSummary || '',
        manufacturing: alt.ManufacturingDescription || '',
        period: alt.Period ?? null,
        isApproved: alt.Status === 'Approved',
        isPrimary: Boolean(alt.IsPrimary),
        images: altImages.get(alt.AlternativeID) || [],
        specs,
        specText: logic.splitSpecLines(specs),
      });
      alternativesByProduct.set(alt.ProductID, list);
    }
  }

  const productAnswers = await specAnswersBulk(pool, 'Product', [...productIds, ...linkedIds]);
  const componentAnswers = await specAnswersBulk(pool, 'Component', components.map((c) => c.ComponentID));

  // الاستفسارات وسجل التغيرات والامتناع
  const names = await userDisplayNames(pool);
  const notesByProduct = new Map();
  const notesResult = await pool.request().query(`
    SELECT ProductID AS ProductId, ChangedBy, ChangedAt, ChangeReason
    FROM PriceHistory
    WHERE ProductID IN (${inList(productIds)}) AND PriceType = 'FactoryInquiry'
    ORDER BY ChangedAt
  `);
  for (const row of notesResult.recordset || []) {
    const parsed = logic.parseInquiry(row.ChangeReason);
    const list = notesByProduct.get(row.ProductId) || [];
    list.push({
      target: parsed.target,
      side: parsed.side,
      fromFactory: parsed.side !== 'المبيعات',
      text: parsed.text,
      by: displayName(names, row.ChangedBy),
      when: row.ChangedAt,
    });
    notesByProduct.set(row.ProductId, list);
  }

  const changesByProduct = new Map();
  const refusalByProduct = new Map();
  const changesResult = await pool.request().query(`
    SELECT ProductID AS ProductId, PriceType, ChangedBy, ChangedAt, ChangeReason
    FROM PriceHistory
    WHERE ProductID IN (${inList(productIds)})
      AND PriceType IN ('JSPiece', 'JSStruct', 'JSNoPrice')
    ORDER BY ChangedAt
  `);
  const changeRows = changesResult.recordset || [];
  for (const product of products) {
    const rows = changeRows.filter((r) => r.ProductId === product.ProductID);
    const latestAt = rows
      .filter((r) => r.PriceType !== 'JSNoPrice')
      .reduce((max, r) => Math.max(max, new Date(r.ChangedAt).getTime() || 0), 0);
    const lines = [];
    let refusal = null;
    for (const row of rows) {
      if (row.PriceType === 'JSNoPrice') {
        refusal = {
          reason: row.ChangeReason || '',
          by: displayName(names, row.ChangedBy),
          when: row.ChangedAt,
        };
        continue;
      }
      const parsed = logic.parseChangeLine(row.PriceType, row.ChangeReason);
      if (!parsed) continue;
      lines.push({
        ...parsed,
        when: row.ChangedAt,
        latest: (new Date(row.ChangedAt).getTime() || 0) === latestAt,
      });
    }
    const componentIds = new Set((componentsByProduct.get(product.ProductID) || []).map((c) => c.ComponentID));
    for (const line of lines) {
      if (line.componentId > 0 && !componentIds.has(line.componentId)) line.componentId = 0;
    }
    changesByProduct.set(product.ProductID, lines);
    if (refusal) refusalByProduct.set(product.ProductID, refusal);
  }

  // الفواتير المرتبطة — تظهر لمن يرى الفواتير أو يفتح أمر التنفيذ،
  // وفواتير مديري الحسابات محمية كما في بلازور.
  const invoicesByProduct = new Map();
  const showInvoices = perms.canSeeInvoices || perms.canOpenExecution;
  if (showInvoices) {
    const canProtected = ['admin', 'accountmanager', 'account', 'accountant'].includes(
      String(auth?.role || '').toLowerCase().replace(/[\s_-]+/g, '')
    );
    let protectedCreators = [];
    if (!canProtected) {
      const creators = await pool.request().query(`
        SELECT Username FROM Users WHERE Role = N'AccountManager'
      `);
      protectedCreators = (creators.recordset || []).map((r) => r.Username);
    }
    const rows = await pool.request().query(`
      SELECT detail.ProductID, inv.TransactionID, inv.ReferenceNumber,
             inv.CreatedBy, inv.TransactionDate, inv.DueDate
      FROM TransactionDetails detail
      INNER JOIN Transactions inv ON detail.TransactionID = inv.TransactionID
      WHERE detail.ProductID IN (${inList(productIds)})
        AND inv.TransactionType = 'Sale'
        AND (inv.InvoiceStatus IS NULL OR inv.InvoiceStatus <> 'Cancelled')
      ORDER BY inv.TransactionDate DESC
    `);
    const seen = new Set();
    const invoiceRows = [];
    for (const row of rows.recordset || []) {
      if (protectedCreators.includes(row.CreatedBy)) continue;
      const key = `${row.ProductID}:${row.TransactionID}`;
      if (seen.has(key)) continue;
      seen.add(key);
      invoiceRows.push(row);
    }
    const delivery = await invoiceDelivery(pool, [...new Set(invoiceRows.map((r) => r.TransactionID))]);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    for (const row of invoiceRows) {
      const mark = delivery.marks.get(row.TransactionID) || {};
      const delivered = delivery.known && Boolean(mark.finished);
      const partial = delivery.known && Boolean(mark.started) && !mark.finished;
      const due = row.DueDate ? new Date(row.DueDate) : null;
      const late = Boolean(due && !delivered && due < today);
      const list = invoicesByProduct.get(row.ProductID) || [];
      list.push({
        transactionId: row.TransactionID,
        number: row.ReferenceNumber || String(row.TransactionID),
        invoiceDate: row.TransactionDate,
        dueDate: row.DueDate,
        deliveryKnown: delivery.known,
        delivered,
        partial,
        deliveredOn: mark.finishedOn || null,
        late,
        deliveryText: !delivery.known
          ? 'حالة التسليم غير متاحة'
          : delivered
            ? 'تم التسليم'
            : partial
              ? 'تسليم جزئي'
              : 'لم يتم التسليم',
      });
      invoicesByProduct.set(row.ProductID, list);
    }
  }

  const statusNames = new Map();
  try {
    const statuses = await pool.request().query(`
      SELECT PricingStatusID, StatusName FROM ProductPricingStatus
    `);
    for (const row of statuses.recordset || []) statusNames.set(row.PricingStatusID, row.StatusName);
  } catch (_) { /* الاسم الاحتياطي من TranslateStatus */ }

  return products.map((product) => {
    const specs = logic.specLines(questions, productAnswers.get(product.ProductID) || []);
    const notes = notesByProduct.get(product.ProductID) || [];
    const refusal = refusalByProduct.get(product.ProductID) || null;
    const card = {
      productId: product.ProductID,
      name: product.ProductName,
      description: product.ProductDescription || '',
      manufacturing: product.ManufacturingDescription || '',
      customerId: product.Customer ?? null,
      period: product.Period ?? null,
      periodText: product.Period != null ? `${product.Period} يوم` : 'غير محددة',
      createdAt: product.CreatedAt || null,
      createdBy: product.CreatedBy || '',
      pricingStatusId: product.PricingStatusID,
      statusName: logic.statusName(product.PricingStatusID, statusNames.get(product.PricingStatusID)),
      isPriced: logic.isPriced(product.PricingStatusID),
      cannotPrice: logic.cannotPrice(product.PricingStatusID),
      needsReply: logic.needsReply(product.PricingStatusID),
      hasOpenChangeRequest: logic.hasOpenChangeRequest(notes),
      hadPreviousPrice: Boolean(product._hadPreviousPrice),
      refusalReason: logic.cannotPrice(product.PricingStatusID) ? refusal?.reason || '' : '',
      refusalBy: logic.cannotPrice(product.PricingStatusID) ? refusal?.by || '' : '',
      refusalWhen: logic.cannotPrice(product.PricingStatusID) ? refusal?.when || null : null,
      pastRefusal: !logic.cannotPrice(product.PricingStatusID) ? refusal?.reason || '' : '',
      images: imagesByProduct.get(product.ProductID) || [],
      specs,
      specText: logic.splitSpecLines(specs),
      components: (componentsByProduct.get(product.ProductID) || []).map((comp) => {
        const linkedId = comp.LinkedProductId || null;
        const compSpecs = logic.specLines(
          questions,
          linkedId
            ? productAnswers.get(linkedId) || []
            : componentAnswers.get(comp.ComponentID) || []
        );
        return {
          componentId: comp.ComponentID,
          name: comp.ComponentName || 'قطعة',
          quantity: comp.Quantity ?? 1,
          linkedProductId: linkedId,
          linkedName: linkedId ? linkedNames.get(linkedId) || '' : '',
          kindLabel: linkedId ? 'منتج مرتبط' : 'قطعة مخصصة',
          images: componentImages.get(comp.ComponentID) || [],
          specs: compSpecs,
          specText: logic.splitSpecLines(compSpecs),
        };
      }),
      alternatives: alternativesByProduct.get(product.ProductID) || [],
      invoices: invoicesByProduct.get(product.ProductID) || [],
      notes,
      changes: changesByProduct.get(product.ProductID) || [],
    };
    return logic.stripPrices(card);
  });
}

const PRODUCT_SELECT = `
  SELECT ProductID, ProductName, ProductDescription, ManufacturingDescription,
         Customer, Period, PricingStatusID, CreatedBy, CreatedAt,
         CASE WHEN ISNULL(PurchasePrice, 0) > 0 OR ISNULL(PurchasePriceCClass, 0) > 0
                OR ISNULL(PurchasePriceElite, 0) > 0 OR ISNULL(SuggestedSalePrice, 0) > 0
                OR ISNULL(SuggestedSalePriceCClass, 0) > 0 OR ISNULL(SuggestedSalePriceElite, 0) > 0
              THEN 1 ELSE 0 END AS _hadPreviousPrice
  FROM Products
`;

async function getPartyFile(partyId, auth) {
  const pool = await connectDB();
  const partyResult = await pool.request()
    .input('id', sql.Int, partyId)
    .query('SELECT PartyID, PartyName, Phone FROM Parties WHERE PartyID = @id');
  const party = partyResult.recordset[0];
  if (!party) return null;
  const productsResult = await pool.request()
    .input('id', sql.Int, partyId)
    .query(`${PRODUCT_SELECT} WHERE Customer = @id ORDER BY CreatedAt DESC, ProductID DESC`);
  const cards = await buildCards(pool, productsResult.recordset || [], auth);
  return {
    party: { partyId: party.PartyID, partyName: party.PartyName, phone: party.Phone || '' },
    cards,
    permissions: logic.permissionsFor(auth),
  };
}

async function getProductFile(productId, auth) {
  const pool = await connectDB();
  const result = await pool.request()
    .input('id', sql.Int, productId)
    .query(`${PRODUCT_SELECT} WHERE ProductID = @id`);
  const product = result.recordset[0];
  if (!product) return null;
  if (product.Customer) {
    const file = await getPartyFile(product.Customer, auth);
    if (file) return { ...file, focusProductId: productId };
  }
  const cards = await buildCards(pool, [product], auth);
  return {
    party: null,
    cards,
    focusProductId: productId,
    permissions: logic.permissionsFor(auth),
  };
}

async function factoryReplyState(productId) {
  const pool = await connectDB();
  const product = await productContext(productId);
  if (!product) return null;
  const last = await pool.request()
    .input('id', sql.Int, productId)
    .query(`
      SELECT TOP 1 ChangeReason FROM PriceHistory
      WHERE ProductID = @id AND PriceType = 'FactoryInquiry'
      ORDER BY ChangedAt DESC
    `);
  const parsed = last.recordset[0]
    ? logic.parseInquiry(last.recordset[0].ChangeReason) : null;
  return {
    pricingStatusId: product.PricingStatusID,
    hasOpenChangeRequest: Boolean(parsed
      && parsed.target === 'طلب تعديل' && parsed.side === 'المبيعات'),
  };
}

async function productContext(productId) {
  const pool = await connectDB();
  const result = await pool.request()
    .input('id', sql.Int, productId)
    .query(`
      SELECT ProductID, ProductName, Customer, CreatedBy, PricingStatusID, Period,
             ManufacturingDescription,
             PurchasePriceCClass, PurchasePrice, PurchasePriceElite,
             SuggestedSalePriceCClass, SuggestedSalePrice, SuggestedSalePriceElite
      FROM Products WHERE ProductID = @id
    `);
  return result.recordset[0] || null;
}

async function activeMargins(request) {
  const result = await request.query(`
    SELECT TOP 1 MarginID, CClassMargin, PremiumMargin, EliteMargin
    FROM PricingMargins WHERE IsActive = 1 ORDER BY MarginID DESC
  `);
  return result.recordset[0] || null;
}

// شاشة التسعير: الشيتات (منتج + مكونات) والمدمج والتكاليف
// المحفوظة — لرؤية التكلفة فقط، ولا سعر بيع في الرد أبدًا.
async function getPricing(productId) {
  const pool = await connectDB();
  const product = await productContext(productId);
  if (!product) return null;
  const rowsResult = await pool.request()
    .input('id', sql.Int, productId)
    .query(`
      SELECT PriceType, OldPrice, NewPrice, ChangeReason
      FROM PriceHistory
      WHERE ProductID = @id AND PriceType IN ('CostSheet', 'CostPart')
    `);
  const { sheets } = factoryCost.parseSheets(rowsResult.recordset);
  const { parts } = factoryCost.parsePartSheets(rowsResult.recordset);
  const hasLink = await columnExists(pool, 'ProductComponents', 'LinkedProductId');
  const componentsResult = await pool.request()
    .input('id', sql.Int, productId)
    .query(`
      SELECT ComponentID AS componentId, ComponentName AS name, Quantity AS quantity
      FROM ProductComponents WHERE ProductID = @id ORDER BY ComponentID
    `);
  const components = componentsResult.recordset || [];
  const itemNames = await productsQueries.getFactoryCostItemNames();
  const notesResult = await pool.request()
    .input('id', sql.Int, productId)
    .query(`
      SELECT ChangeReason FROM PriceHistory
      WHERE ProductID = @id AND PriceType = 'FactoryInquiry' ORDER BY ChangedAt
    `);
  const notes = (notesResult.recordset || []).map((r) => {
    const parsed = logic.parseInquiry(r.ChangeReason);
    return { target: parsed.target, fromFactory: parsed.side !== 'المبيعات' };
  });
  const costs = {
    CClass: product.PurchasePriceCClass == null ? null : Number(product.PurchasePriceCClass),
    Premium: product.PurchasePrice == null ? null : Number(product.PurchasePrice),
    Elite: product.PurchasePriceElite == null ? null : Number(product.PurchasePriceElite),
  };
  const merged = {};
  const tiers = {};
  for (const tier of logic.TIERS) {
    tiers[tier] = factoryCost.sheetToResponse(sheets[tier]);
    merged[tier] = factoryCost.sheetToResponse(
      factoryCost.mergedSheet(sheets[tier], components, parts, tier)
    );
  }
  const partsResponse = {};
  for (const [componentId, partSheets] of Object.entries(parts)) {
    partsResponse[componentId] = {};
    for (const tier of logic.TIERS) {
      partsResponse[componentId][tier] = factoryCost.sheetToResponse(partSheets[tier]);
    }
  }
  const cardLike = {
    costs,
    pricingStatusId: product.PricingStatusID,
    hasOpenChangeRequest: logic.hasOpenChangeRequest(notes),
  };
  return {
    productId,
    productName: product.ProductName,
    customerId: product.Customer ?? null,
    pricingStatusId: product.PricingStatusID,
    statusName: logic.statusName(product.PricingStatusID),
    period: product.Period ?? null,
    manufacturing: product.ManufacturingDescription || '',
    costs,
    canKeepCost: logic.canKeepCost(cardLike),
    hasOpenChangeRequest: cardLike.hasOpenChangeRequest,
    itemNames,
    components,
    sheets: tiers,
    parts: partsResponse,
    merged,
  };
}

async function insertHistory(request, row) {
  await request
    .input('productId', sql.Int, row.productId)
    .input('priceType', sql.NVarChar(50), row.priceType)
    .input('oldPrice', sql.Decimal(18, 2), row.oldPrice ?? 0)
    .input('newPrice', sql.Decimal(18, 2), row.newPrice ?? 0)
    .input('changedBy', sql.NVarChar(100), row.changedBy)
    .input('changedAt', sql.DateTime, row.changedAt || new Date())
    .input('changeReason', sql.NVarChar(255), row.changeReason ?? null)
    .input('customerId', sql.Int, row.customerId ?? null)
    .query(`
      INSERT INTO PriceHistory (
        ProductID, PriceType, OldPrice, NewPrice,
        ChangedBy, ChangedAt, ChangeReason, CustomerID
      ) VALUES (
        @productId, @priceType, @oldPrice, @newPrice,
        @changedBy, @changedAt, @changeReason, @customerId
      )
    `);
}

function trackRows(productId, username, customerId, tier, oldCost, newCost, oldSale, newSale, reason) {
  const rows = [];
  const prefix = logic.TIER_HISTORY_PREFIX[tier];
  if (Number(oldCost ?? 0) !== Number(newCost ?? 0)) {
    rows.push({
      productId, priceType: `${prefix}_Cost`,
      oldPrice: oldCost ?? 0, newPrice: newCost ?? 0,
      changedBy: username, customerId, changeReason: reason,
    });
  }
  if (Number(oldSale ?? 0) !== Number(newSale ?? 0)) {
    rows.push({
      productId, priceType: `${prefix}_Sale`,
      oldPrice: oldSale ?? 0, newPrice: newSale ?? 0,
      changedBy: username, customerId, changeReason: reason,
    });
  }
  return rows;
}

// حفظ التسعير (SaveJobPricing): الشيتات تُكتب بدفعة واحدة،
// والتكلفة من المدمج، والبيع من نسب الربح مقربًا لأعلى 100،
// والحالة «تم التسعير» (3). باقة بلا بيانات تبقى كما هي.
async function savePricing(productId, body, username) {
  const sheets = factoryCost.sanitizeSheets(body?.sheets);
  const parts = factoryCost.sanitizePartSheets(body?.parts);
  const period = parseInt(body?.period, 10);
  const note = String(body?.manufacturing ?? '').trim();

  const pool = await connectDB();
  const componentsResult = await pool.request()
    .input('id', sql.Int, productId)
    .query(`
      SELECT ComponentID AS componentId, Quantity AS quantity
      FROM ProductComponents WHERE ProductID = @id
    `);
  const components = componentsResult.recordset || [];
  const costs = {};
  for (const tier of logic.TIERS) {
    costs[tier] = factoryCost.jobTierTotal(sheets, components, parts, tier);
  }
  if (!logic.TIERS.some((tier) => (costs[tier] ?? 0) > 0) || !(period > 0)) {
    return { error: 'أدخل تكلفة واحدة على الأقل ومدة التصنيع.' };
  }
  const statementError =
    factoryCost.statementError(Object.values(sheets)) ||
    factoryCost.statementError(
      Object.values(parts).flatMap((partSheets) => Object.values(partSheets))
    );
  if (statementError) return { error: statementError };

  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  try {
    const margin = await activeMargins(transaction.request());
    if (!margin) {
      await transaction.rollback();
      return { error: 'لا توجد نسب ربح مفعلة، فلم يُحدّث سعر البيع.' };
    }
    const productResult = await transaction.request()
      .input('id', sql.Int, productId)
      .query(`
        SELECT ProductID, ProductName, Customer, PricingStatusID,
               PurchasePriceCClass, PurchasePrice, PurchasePriceElite,
               SuggestedSalePriceCClass, SuggestedSalePrice, SuggestedSalePriceElite
        FROM Products WITH (UPDLOCK, ROWLOCK) WHERE ProductID = @id
      `);
    const product = productResult.recordset[0];
    if (!product) {
      await transaction.rollback();
      return null;
    }
    const customerId = product.Customer ?? null;
    const skipped = logic.TIERS.filter(
      (tier) => costs[tier] == null && Number(product[logic.TIER_COST_FIELD[tier]] ?? 0) !== 0
    ).map((tier) => logic.TIER_LABELS[tier]);

    const batchResult = await transaction.request()
      .input('id', sql.Int, productId)
      .query(`
        SELECT ISNULL(MAX(OldPrice), 0) AS MaxBatch FROM PriceHistory
        WHERE ProductID = @id AND PriceType IN ('CostSheet', 'CostPart')
      `);
    const batch = (batchResult.recordset[0]?.MaxBatch || 0) + 1;
    await transaction.request()
      .input('id', sql.Int, productId)
      .query(`
        DELETE FROM PriceHistory
        WHERE ProductID = @id AND PriceType IN ('CostSheet', 'CostPart')
      `);
    const sheetRows = [
      ...factoryCost.buildRows(productId, username, customerId, sheets, batch),
      ...factoryCost.buildPartRows(productId, username, customerId, parts, batch),
    ];
    for (const row of sheetRows) await insertHistory(transaction.request(), row);

    const sales = {};
    for (const tier of logic.TIERS) {
      sales[tier] = costs[tier] == null
        ? product[logic.TIER_SALE_FIELD[tier]]
        : logic.saleFromMargin(costs[tier], margin[logic.TIER_MARGIN_FIELD[tier]]);
    }
    const sets = ['Period = @period', 'PricingStatusID = 3'];
    const update = transaction.request()
      .input('id', sql.Int, productId)
      .input('period', sql.Int, period);
    for (const tier of logic.TIERS) {
      if (costs[tier] == null) continue;
      sets.push(`${logic.TIER_COST_FIELD[tier]} = @cost${tier}`);
      sets.push(`${logic.TIER_SALE_FIELD[tier]} = @sale${tier}`);
      update.input(`cost${tier}`, sql.Decimal(18, 2), costs[tier]);
      update.input(`sale${tier}`, sql.Decimal(18, 2), sales[tier]);
    }
    if (note) {
      sets.push('ManufacturingDescription = @note');
      update.input('note', sql.NVarChar(sql.MAX), note);
    }
    await update.query(`UPDATE Products SET ${sets.join(', ')} WHERE ProductID = @id`);

    for (const tier of logic.TIERS) {
      if (costs[tier] == null) continue;
      const rows = trackRows(
        productId, username, customerId, tier,
        product[logic.TIER_COST_FIELD[tier]], costs[tier],
        product[logic.TIER_SALE_FIELD[tier]], sales[tier],
        'تسعير من الجوب أوردر'
      );
      for (const row of rows) await insertHistory(transaction.request(), row);
    }
    await transaction.commit();
    return { product, costs, skippedTiers: skipped };
  } catch (err) {
    try { await transaction.rollback(); } catch (_) { /* مغلقة */ }
    throw err;
  }
}

// إغلاق طلب التعديل المفتوح بعد رد المصنع (CloseChangeRequestAsync)
async function closeChangeRequest(productId, username, customerId) {
  const pool = await connectDB();
  const result = await pool.request()
    .input('id', sql.Int, productId)
    .query(`
      SELECT TOP 1 ChangeReason FROM PriceHistory
      WHERE ProductID = @id AND PriceType = 'FactoryInquiry'
      ORDER BY ChangedAt DESC
    `);
  const last = result.recordset[0];
  if (!last) return false;
  const parsed = logic.parseInquiry(last.ChangeReason);
  if (!(parsed.target === 'طلب تعديل' && parsed.side === 'المبيعات')) return false;
  await insertHistory(pool.request(), {
    productId,
    priceType: 'FactoryInquiry',
    changedBy: username,
    customerId,
    changeReason: logic.formatInquiry('طلب تعديل', 'المصنع', 'تم تحديث الرد بعد طلب التعديل.'),
  });
  return true;
}

// «التكلفة كما هي» (ConfirmCostUnchanged): بلا رقم محفوظ ممنوع.
async function confirmCostUnchanged(productId, username) {
  const pricing = await getPricing(productId);
  if (!pricing) return null;
  if (!pricing.canKeepCost) {
    return { error: 'لا يمكن تأكيد التكلفة من غير رقم محفوظ.' };
  }
  const pool = await connectDB();
  const note = `راجع ${username} طلب التعديل. التكلفة كما هي ولم تتغير. الحالة: تم التسعير.`;
  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  try {
    await transaction.request()
      .input('id', sql.Int, productId)
      .query('UPDATE Products SET PricingStatusID = 3 WHERE ProductID = @id');
    await insertHistory(transaction.request(), {
      productId,
      priceType: 'FactoryInquiry',
      changedBy: username,
      customerId: pricing.customerId,
      changeReason: logic.formatInquiry('طلب تعديل', 'المصنع', note),
    });
    await transaction.commit();
  } catch (err) {
    try { await transaction.rollback(); } catch (_) { /* مغلقة */ }
    throw err;
  }
  return { productName: pricing.productName, customerId: pricing.customerId, note };
}

// صاحب طلب التعديل/المنتج لاسمه مستخدم (FindChangeRequesterAsync
// + ResolveOwnerUsernameAsync)
async function resolveOwnerUsername(pool, createdBy) {
  const key = String(createdBy ?? '').trim();
  if (!key) return null;
  const result = await pool.request().query(`
    SELECT Username, FullName FROM Users
    WHERE (IsActive IS NULL OR IsActive = 1) AND Username IS NOT NULL
  `);
  const users = result.recordset || [];
  const byUser = users.find((u) => String(u.Username).toLowerCase() === key.toLowerCase());
  if (byUser) return byUser.Username;
  const byName = users.filter(
    (u) => String(u.FullName ?? '').toLowerCase() === key.toLowerCase()
  );
  return byName.length === 1 ? byName[0].Username : null;
}

async function findChangeRequester(productId, createdBy) {
  const pool = await connectDB();
  for (const where of [
    "PriceType = 'Spec_Cost_Review'",
    "PriceType = 'FactoryInquiry' AND ChangeReason LIKE N'%طلب تعديل%' AND ChangeReason LIKE N'%المبيعات%'",
  ]) {
    const result = await pool.request()
      .input('id', sql.Int, productId)
      .query(`
        SELECT TOP 1 ChangedBy FROM PriceHistory
        WHERE ProductID = @id AND ${where}
        ORDER BY ChangedAt DESC
      `);
    const by = result.recordset[0]?.ChangedBy;
    if (by && String(by).trim()) return resolveOwnerUsername(pool, by);
  }
  return resolveOwnerUsername(pool, createdBy);
}

// «لا يمكن التسعير» (SaveNoPrice): سبب إجباري، الحالة 6،
// وأسعار البيع تُصفَّر فالسعر السابق لا يسري.
async function saveNoPrice(productId, reasonRaw, username) {
  let reason = String(reasonRaw ?? '').trim();
  if (reason.length < 3) return { error: 'اكتب سبب الامتناع عن التسعير.' };
  if (reason.length > 255) reason = reason.slice(0, 255);
  const pool = await connectDB();
  const product = await productContext(productId);
  if (!product) return null;
  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  try {
    await transaction.request()
      .input('id', sql.Int, productId)
      .query(`
        UPDATE Products SET PricingStatusID = 6,
          SuggestedSalePrice = 0, SuggestedSalePriceCClass = 0,
          SuggestedSalePriceElite = 0
        WHERE ProductID = @id
      `);
    await insertHistory(transaction.request(), {
      productId,
      priceType: 'JSNoPrice',
      changedBy: username,
      customerId: product.Customer ?? null,
      changeReason: reason,
    });
    await transaction.commit();
  } catch (err) {
    try { await transaction.rollback(); } catch (_) { /* مغلقة */ }
    throw err;
  }
  return { product, reason };
}

// استفسار/طلب تعديل (SaveInquiryAsync)
async function addInquiry(productId, { target, side, text }, username, customerId) {
  const pool = await connectDB();
  await insertHistory(pool.request(), {
    productId,
    priceType: 'FactoryInquiry',
    changedBy: username,
    customerId,
    changeReason: logic.formatInquiry(target, side, text),
  });
}

// اقتراح بديل (SaveAlternative): الاسم والمدة وتكلفة واحدة على
// الأقل وبيان الشيت ومتغيرات البديل، والبيع من نسب الربح.
async function proposeAlternative(productId, body, username) {
  const name = String(body?.alternativeName ?? '').trim();
  const summary = String(body?.specificationSummary ?? '').trim();
  const manufacturing = String(body?.manufacturingDescription ?? '').trim();
  const period = parseInt(body?.period, 10);
  if (!name || !(period > 0)) {
    return { error: 'اسم البديل ومدة التصنيع مطلوبان.' };
  }
  const sheets = factoryCost.sanitizeSheets(body?.sheets);
  const costs = {};
  for (const tier of logic.TIERS) {
    const sheet = sheets[tier];
    const any = sheet.touched || factoryCost.sheetHasAmounts(sheet) || sheet.loadedWithData;
    const total = factoryCost.computeTotals(sheet).total;
    costs[tier] = any && total > 0 ? total : null;
  }
  if (!logic.TIERS.some((tier) => (costs[tier] ?? 0) > 0)) {
    return { error: 'أدخل تكلفة واحدة على الأقل للبديل.' };
  }
  const statementError = factoryCost.statementError(Object.values(sheets));
  if (statementError) return { error: statementError };

  const pool = await connectDB();
  if (!(await tableExists(pool, 'ProductFactoryAlternatives'))) {
    return { error: 'بدائل المصنع غير مهيأة في قاعدة البيانات بعد' };
  }
  const product = await productContext(productId);
  if (!product) return null;

  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  try {
    const margin = await activeMargins(transaction.request());
    if (!margin) {
      await transaction.rollback();
      return { error: 'لا توجد نسب ربح مفعلة، فلم يُسجّل سعر بيع البديل.' };
    }
    const sales = {};
    for (const tier of logic.TIERS) {
      sales[tier] = logic.saleFromMargin(costs[tier], margin[logic.TIER_MARGIN_FIELD[tier]]);
    }
    const insert = await transaction.request()
      .input('productId', sql.Int, productId)
      .input('name', sql.NVarChar(200), name.slice(0, 200))
      .input('summary', sql.NVarChar(sql.MAX), summary || null)
      .input('manufacturing', sql.NVarChar(sql.MAX), manufacturing || null)
      .input('period', sql.Int, period)
      .input('costC', sql.Decimal(18, 2), costs.CClass)
      .input('costP', sql.Decimal(18, 2), costs.Premium)
      .input('costE', sql.Decimal(18, 2), costs.Elite)
      .input('saleC', sql.Decimal(18, 2), sales.CClass)
      .input('saleP', sql.Decimal(18, 2), sales.Premium)
      .input('saleE', sql.Decimal(18, 2), sales.Elite)
      .input('createdBy', sql.NVarChar(100), username)
      .query(`
        INSERT INTO ProductFactoryAlternatives (
          ProductID, AlternativeName, SpecificationSummary,
          ManufacturingDescription, Period,
          PurchasePriceCClass, PurchasePricePremium, PurchasePriceElite,
          SuggestedSalePriceCClass, SuggestedSalePricePremium,
          SuggestedSalePriceElite, Status, IsPrimary, CreatedBy, CreatedAt
        )
        OUTPUT INSERTED.AlternativeID
        VALUES (
          @productId, @name, @summary, @manufacturing, @period,
          @costC, @costP, @costE, @saleC, @saleP, @saleE,
          'Proposed', 0, @createdBy, GETDATE()
        )
      `);
    const alternativeId = insert.recordset[0].AlternativeID;
    const reason = `بديل من الجوب أوردر: ${name}`;
    for (const tier of logic.TIERS) {
      const rows = trackRows(
        productId, username, product.Customer ?? null, tier,
        null, costs[tier], null, sales[tier], reason
      ).map((row) => ({
        ...row,
        priceType: row.priceType.replace(`${logic.TIER_HISTORY_PREFIX[tier]}_`, `Alt_${logic.TIER_HISTORY_PREFIX[tier]}_`),
      }));
      for (const row of rows) await insertHistory(transaction.request(), row);
    }
    await transaction.commit();
    return { alternativeId, productName: product.ProductName, customerId: product.Customer ?? null };
  } catch (err) {
    try { await transaction.rollback(); } catch (_) { /* مغلقة */ }
    throw err;
  }
}

// اعتماد البديل من المبيعات (ApproveAlternative في JobSpec):
// المعتمد وحده أساسي، والسابق يعود مقترحًا، ومدة المنتج
// وملاحظة تصنيعه من البديل.
async function approveAlternative(productId, alternativeId, username) {
  const pool = await connectDB();
  if (!(await tableExists(pool, 'ProductFactoryAlternatives'))) return null;
  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  try {
    const result = await transaction.request()
      .input('productId', sql.Int, productId)
      .query(`
        SELECT AlternativeID, AlternativeName, Status, Period,
               ManufacturingDescription
        FROM ProductFactoryAlternatives WITH (UPDLOCK, ROWLOCK)
        WHERE ProductID = @productId
      `);
    const alternatives = result.recordset || [];
    const chosen = alternatives.find((a) => a.AlternativeID === alternativeId);
    if (!chosen || chosen.Status === 'Rejected') {
      await transaction.rollback();
      return { error: 'البديل غير موجود.' };
    }
    for (const alt of alternatives) {
      const isChosen = alt.AlternativeID === alternativeId;
      if (isChosen) {
        await transaction.request()
          .input('id', sql.Int, alt.AlternativeID)
          .input('by', sql.NVarChar(100), username)
          .query(`
            UPDATE ProductFactoryAlternatives
            SET IsPrimary = 1, Status = 'Approved',
                ReviewedBy = @by, ReviewedAt = GETDATE()
            WHERE AlternativeID = @id
          `);
      } else if (alt.Status === 'Approved') {
        await transaction.request()
          .input('id', sql.Int, alt.AlternativeID)
          .query(`
            UPDATE ProductFactoryAlternatives
            SET IsPrimary = 0, Status = 'Proposed'
            WHERE AlternativeID = @id
          `);
      } else {
        await transaction.request()
          .input('id', sql.Int, alt.AlternativeID)
          .query('UPDATE ProductFactoryAlternatives SET IsPrimary = 0 WHERE AlternativeID = @id');
      }
    }
    const sets = [];
    const update = transaction.request().input('id', sql.Int, productId);
    if (chosen.Period > 0) {
      sets.push('Period = @period');
      update.input('period', sql.Int, chosen.Period);
    }
    if (chosen.ManufacturingDescription && String(chosen.ManufacturingDescription).trim()) {
      sets.push('ManufacturingDescription = @note');
      update.input('note', sql.NVarChar(sql.MAX), String(chosen.ManufacturingDescription).trim());
    }
    if (sets.length) {
      await update.query(`UPDATE Products SET ${sets.join(', ')} WHERE ProductID = @id`);
    }
    const product = await productContext(productId);
    await transaction.commit();
    return {
      alternativeName: chosen.AlternativeName,
      productName: product?.ProductName || 'المنتج',
      customerId: product?.Customer ?? null,
    };
  } catch (err) {
    try { await transaction.rollback(); } catch (_) { /* مغلقة */ }
    throw err;
  }
}

async function addAlternativeImage(alternativeId, imagePath, isPrimary) {
  const pool = await connectDB();
  const result = await pool.request()
    .input('alternativeId', sql.Int, alternativeId)
    .input('imagePath', sql.NVarChar(500), imagePath)
    .input('isPrimary', sql.Bit, isPrimary ? 1 : 0)
    .query(`
      INSERT INTO ProductFactoryAlternativeImages
        (AlternativeID, ImagePath, IsPrimary, CreatedAt)
      OUTPUT INSERTED.AlternativeImageID
      VALUES (@alternativeId, @imagePath, @isPrimary, GETDATE())
    `);
  return result.recordset[0].AlternativeImageID;
}

module.exports = {
  searchCustomers,
  getPartyFile,
  getProductFile,
  productContext,
  factoryReplyState,
  getPricing,
  savePricing,
  closeChangeRequest,
  confirmCostUnchanged,
  findChangeRequester,
  resolveOwnerUsername,
  saveNoPrice,
  addInquiry,
  proposeAlternative,
  approveAlternative,
  addAlternativeImage,
};
