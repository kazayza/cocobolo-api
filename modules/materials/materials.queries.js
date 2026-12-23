// ============================================================
// خامات المصنع — استعلامات مرآة خدمات بلازور (301b3e9).
// أسماء الأعمدة الفيزيائية كما هي: جداول الخامات بـ Id
// (MaterialId/WarehouseId/PartyId) وجداول النظام بـ ID
// (Warehouses.WarehouseID/BranchID وParties.PartyID).
// البوابات تُفحص في المتحكم قبل أي استعلام، وهنا تُفرض حدود
// البيانات نفسها (المورّد 11 خارجًا، المخازن المعيّنة فقط).
// ============================================================

const { sql } = require('../../core/database');

function req(pool) {
  return pool.request();
}

function normalizeArabic(text) {
  return String(text || '')
    .replace(/[ً-ٰٟ]/g, '')
    .replace(/[إأآا]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .toLowerCase()
    .trim();
}

function containsArabic(haystack, needle) {
  return normalizeArabic(haystack).includes(normalizeArabic(needle));
}

// ─── الكتالوج ────────────────────────────────────────────────

async function listMaterials(pool, { search = null, activeOnly = false } = {}) {
  const result = await req(pool).query(`
    SELECT MaterialId AS materialId, Code AS code, Name AS name, Unit AS unit,
           MinLevel AS minLevel, IsActive AS isActive, Notes AS notes,
           CreatedBy AS createdBy, CreatedAt AS createdAt
    FROM dbo.Materials
    ${activeOnly ? 'WHERE IsActive = 1' : ''}
    ORDER BY Code
  `);
  let rows = result.recordset;
  if (search && String(search).trim()) {
    const needle = String(search).trim();
    rows = rows.filter(
      (row) => containsArabic(row.code, needle) || containsArabic(row.name, needle),
    );
  }
  return rows;
}

async function materialCodes(pool) {
  const result = await req(pool).query(
    `SELECT Code AS code FROM dbo.Materials WHERE Code LIKE N'M-%'`,
  );
  return result.recordset.map((row) => row.code);
}

async function materialByCode(pool, code, excludeId = null) {
  const request = req(pool).input('code', sql.NVarChar(50), code);
  let query = 'SELECT MaterialId AS materialId FROM dbo.Materials WHERE Code = @code';
  if (excludeId) {
    request.input('excludeId', sql.Int, excludeId);
    query += ' AND MaterialId <> @excludeId';
  }
  const result = await request.query(query);
  return result.recordset[0] || null;
}

async function insertMaterial(pool, { code, name, unit, minLevel, isActive, notes, createdBy }) {
  const result = await req(pool)
    .input('code', sql.NVarChar(50), code)
    .input('name', sql.NVarChar(200), name)
    .input('unit', sql.NVarChar(50), unit)
    .input('minLevel', sql.Decimal(18, 3), minLevel)
    .input('isActive', sql.Bit, isActive ? 1 : 0)
    .input('notes', sql.NVarChar(500), notes)
    .input('createdBy', sql.NVarChar(100), createdBy)
    .query(`
      INSERT INTO dbo.Materials (Code, Name, Unit, MinLevel, IsActive, Notes, CreatedBy, CreatedAt)
      OUTPUT INSERTED.MaterialId AS materialId
      VALUES (@code, @name, @unit, @minLevel, @isActive, @notes, @createdBy, GETDATE())
    `);
  return result.recordset[0].materialId;
}

async function updateMaterial(pool, materialId, { code, name, unit, minLevel, isActive, notes }) {
  const result = await req(pool)
    .input('materialId', sql.Int, materialId)
    .input('code', sql.NVarChar(50), code)
    .input('name', sql.NVarChar(200), name)
    .input('unit', sql.NVarChar(50), unit)
    .input('minLevel', sql.Decimal(18, 3), minLevel)
    .input('isActive', sql.Bit, isActive ? 1 : 0)
    .input('notes', sql.NVarChar(500), notes)
    .query(`
      UPDATE dbo.Materials
      SET Code = @code, Name = @name, Unit = @unit, MinLevel = @minLevel,
          IsActive = @isActive, Notes = @notes
      WHERE MaterialId = @materialId
    `);
  return (result.rowsAffected?.[0] || 0) > 0;
}

async function materialsByIds(pool, ids) {
  if (!ids.length) return new Map();
  const request = req(pool);
  const placeholders = ids.map((id, index) => {
    request.input(`id${index}`, sql.Int, id);
    return `@id${index}`;
  });
  const result = await request.query(`
    SELECT MaterialId AS materialId, Code AS code, Name AS name, Unit AS unit,
           IsActive AS isActive
    FROM dbo.Materials WHERE MaterialId IN (${placeholders.join(', ')})
  `);
  return new Map(result.recordset.map((row) => [Number(row.materialId), {
    ...row,
    isActive: row.isActive === true || row.isActive === 1,
  }]));
}

// ─── مخازن الخامات ───────────────────────────────────────────

async function designatedWarehouses(pool) {
  const result = await req(pool).query(`
    SELECT w.WarehouseID AS warehouseId, w.WarehouseName AS warehouseName,
           w.Location AS location, w.IsActive AS isActive
    FROM dbo.MaterialWarehouses mw
    INNER JOIN dbo.Warehouses w ON w.WarehouseID = mw.WarehouseId
    ORDER BY w.WarehouseName
  `);
  return result.recordset.map((row) => ({
    ...row,
    isActive: row.isActive === true || row.isActive === 1,
    isDesignated: true,
  }));
}

async function isDesignatedWarehouse(pool, warehouseId) {
  const result = await req(pool)
    .input('warehouseId', sql.Int, warehouseId)
    .query('SELECT WarehouseId FROM dbo.MaterialWarehouses WHERE WarehouseId = @warehouseId');
  return result.recordset.length > 0;
}

async function branches(pool) {
  const result = await req(pool).query(`
    SELECT BranchID AS branchId, BranchCode AS branchCode,
           BranchNameAr AS branchNameAr, IsActive AS isActive
    FROM dbo.Branches
  `);
  return result.recordset;
}

async function factoryWarehouses(pool, factoryBranchId) {
  const result = await req(pool)
    .input('branchId', sql.Int, factoryBranchId)
    .query(`
      SELECT w.WarehouseID AS warehouseId, w.WarehouseName AS warehouseName,
             w.Location AS location, w.IsActive AS isActive,
             CASE WHEN mw.WarehouseId IS NULL THEN 0 ELSE 1 END AS isDesignated,
             mw.CreatedBy AS designatedBy, mw.CreatedAt AS designatedAt
      FROM dbo.Warehouses w
      LEFT JOIN dbo.MaterialWarehouses mw ON mw.WarehouseId = w.WarehouseID
      WHERE w.BranchID = @branchId
      ORDER BY w.WarehouseName
    `);
  return result.recordset.map((row) => ({
    ...row,
    isActive: row.isActive === true || row.isActive === 1,
    isDesignated: row.isDesignated === true || row.isDesignated === 1,
  }));
}

async function warehouseById(pool, warehouseId) {
  const result = await req(pool)
    .input('warehouseId', sql.Int, warehouseId)
    .query(`
      SELECT WarehouseID AS warehouseId, WarehouseName AS warehouseName,
             BranchID AS branchId
      FROM dbo.Warehouses WHERE WarehouseID = @warehouseId
    `);
  return result.recordset[0] || null;
}

async function designateWarehouse(pool, warehouseId, createdBy) {
  await req(pool)
    .input('warehouseId', sql.Int, warehouseId)
    .input('createdBy', sql.NVarChar(100), createdBy)
    .query(`
      INSERT INTO dbo.MaterialWarehouses (WarehouseId, CreatedBy, CreatedAt)
      VALUES (@warehouseId, @createdBy, GETDATE())
    `);
}

async function undesignateWarehouse(pool, warehouseId) {
  const balance = await req(pool)
    .input('warehouseId', sql.Int, warehouseId)
    .query(`
      SELECT COUNT(*) AS total FROM dbo.MaterialStockLevels
      WHERE WarehouseId = @warehouseId AND Quantity <> 0
    `);
  if (balance.recordset[0].total > 0) return 'balance';
  const movements = await req(pool)
    .input('warehouseId', sql.Int, warehouseId)
    .query(`
      SELECT COUNT(*) AS total FROM dbo.MaterialStockMovements
      WHERE WarehouseId = @warehouseId
    `);
  if (movements.recordset[0].total > 0) return 'movements';
  await req(pool)
    .input('warehouseId', sql.Int, warehouseId)
    .query('DELETE FROM dbo.MaterialWarehouses WHERE WarehouseId = @warehouseId');
  return null;
}

// ─── الأرصدة والحركات وقيمة المخزون ──────────────────────────

async function stockLevels(pool, warehouseId) {
  const result = await req(pool)
    .input('warehouseId', sql.Int, warehouseId)
    .query(`
      SELECT m.MaterialId AS materialId, m.Code AS materialCode,
             m.Name AS materialName, m.Unit AS unit,
             l.WarehouseId AS warehouseId, l.Quantity AS quantity,
             m.MinLevel AS minLevel, l.LastUpdatedAt AS lastUpdatedAt
      FROM dbo.MaterialStockLevels l
      INNER JOIN dbo.Materials m ON m.MaterialId = l.MaterialId
      WHERE l.WarehouseId = @warehouseId
      ORDER BY m.Code
    `);
  return result.recordset.map((row) => ({
    ...row,
    isLow: row.minLevel !== null && row.minLevel !== undefined
      && Number(row.quantity) < Number(row.minLevel),
  }));
}

async function stockMovements(pool, warehouseId, { includePrices }) {
  const result = await req(pool)
    .input('warehouseId', sql.Int, warehouseId)
    .query(`
      SELECT mv.MovementId AS movementId, m.MaterialId AS materialId,
             m.Code AS materialCode, m.Name AS materialName, m.Unit AS unit,
             mv.WarehouseId AS warehouseId, mv.TransactionType AS transactionType,
             mv.Quantity AS quantity, mv.MovementDate AS movementDate,
             mv.ReferenceId AS referenceId, mv.ReferenceType AS referenceType,
             ${includePrices ? 'mv.UnitPrice AS unitPrice, mv.TotalAmount AS totalAmount,' : ''}
             mv.Notes AS notes, mv.CreatedBy AS createdBy
      FROM dbo.MaterialStockMovements mv
      INNER JOIN dbo.Materials m ON m.MaterialId = mv.MaterialId
      WHERE mv.WarehouseId = @warehouseId
      ORDER BY mv.MovementDate DESC, mv.MovementId DESC
    `);
  // دفاع في العمق: الأسعار لا تُختار أصلًا لمن لا يحق له، وتُصفَّر هنا أيضًا.
  return result.recordset.map((row) => (includePrices
    ? row
    : { ...row, unitPrice: null, totalAmount: null }));
}

// آخر سعر شراء لكل خامة (MaterialPriceLookup في بلازور):
// أحدث بند فاتورة شراء غير ملغاة.
async function lastPurchasePrices(pool, materialIds) {
  if (!materialIds.length) return new Map();
  const request = req(pool);
  const placeholders = materialIds.map((id, index) => {
    request.input(`id${index}`, sql.Int, id);
    return `@id${index}`;
  });
  const result = await request.query(`
    SELECT l.MaterialId AS materialId, l.UnitPrice AS unitPrice
    FROM dbo.MaterialPurchaseInvoiceLines l
    INNER JOIN dbo.MaterialPurchaseInvoices i ON i.InvoiceId = l.InvoiceId
    WHERE i.Status <> N'Cancelled' AND l.MaterialId IN (${placeholders.join(', ')})
    ORDER BY i.InvoiceDate DESC, i.InvoiceId DESC, l.LineId DESC
  `);
  const prices = new Map();
  for (const row of result.recordset) {
    const key = Number(row.materialId);
    if (!prices.has(key)) prices.set(key, Number(row.unitPrice));
  }
  return prices;
}

async function totalStockValue(pool) {
  const balances = await req(pool).query(`
    SELECT l.MaterialId AS materialId, l.Quantity AS quantity
    FROM dbo.MaterialStockLevels l
    INNER JOIN dbo.MaterialWarehouses mw ON mw.WarehouseId = l.WarehouseId
  `);
  if (!balances.recordset.length) return 0;
  const ids = [...new Set(balances.recordset.map((row) => Number(row.materialId)))];
  const prices = await lastPurchasePrices(pool, ids);
  let total = 0;
  for (const row of balances.recordset) {
    const price = prices.get(Number(row.materialId));
    if (price !== undefined) total += Number(row.quantity) * price;
  }
  return Math.round(total * 100) / 100;
}

// ─── المورّدون ───────────────────────────────────────────────

async function supplierTypeIds(pool) {
  const result = await req(pool).query(
    'SELECT PartyTypeID AS partyTypeId, PartyTypeName AS partyTypeName FROM dbo.PartyTypes',
  );
  return result.recordset
    .filter((row) => String(row.partyTypeName || '').includes('مورد')
      || /supplier/i.test(String(row.partyTypeName || '')))
    .map((row) => Number(row.partyTypeId));
}

// بحث المورّدين فقط، والمورّد 11 خارج دائمًا (بلازور SearchSuppliersAsync).
async function searchSuppliers(pool, { search = null, max = 30 } = {}) {
  const typeIds = await supplierTypeIds(pool);
  if (!typeIds.length) return [];
  const request = req(pool);
  const placeholders = typeIds.map((id, index) => {
    request.input(`type${index}`, sql.Int, id);
    return `@type${index}`;
  });
  const result = await request.query(`
    SELECT PartyID AS partyId, PartyName AS partyName, Phone AS phone,
           Phone2 AS phone2, City AS city
    FROM dbo.Parties
    WHERE IsActive = 1 AND PartyID <> 11 AND PartyType IN (${placeholders.join(', ')})
    ORDER BY PartyName
  `);
  let rows = result.recordset;
  if (search && String(search).trim()) {
    const needle = String(search).trim();
    rows = rows.filter((row) => containsArabic(row.partyName, needle)
      || containsArabic(row.phone, needle)
      || containsArabic(row.phone2, needle));
  }
  return rows.slice(0, max);
}

async function partyByPhone(pool, phone) {
  const result = await req(pool)
    .input('phone', sql.NVarChar(50), phone)
    .query(`
      SELECT TOP 1 PartyName AS partyName FROM dbo.Parties
      WHERE Phone = @phone OR Phone2 = @phone
    `);
  return result.recordset[0] || null;
}

async function insertQuickSupplier(pool, supplier, partyTypeId, createdBy) {
  const result = await req(pool)
    .input('partyName', sql.NVarChar(200), supplier.partyName)
    .input('partyType', sql.Int, partyTypeId)
    .input('phone', sql.NVarChar(50), supplier.phone)
    .input('address', sql.NVarChar(500), supplier.address)
    .input('taxNumber', sql.NVarChar(100), supplier.taxNumber)
    .input('openingBalance', sql.Decimal(18, 2), supplier.openingBalance)
    .input('balanceType', sql.NVarChar(10), supplier.balanceType)
    .input('createdBy', sql.NVarChar(100), createdBy)
    .query(`
      INSERT INTO dbo.Parties
        (PartyName, PartyType, Phone, Address, TaxNumber, OpeningBalance,
         BalanceType, IsActive, IsMaterialsSupplier, CreatedBy, CreatedAt)
      OUTPUT INSERTED.PartyID AS partyId
      VALUES (@partyName, @partyType, @phone, @address, @taxNumber,
              @openingBalance, @balanceType, 1, 1, @createdBy, GETDATE())
    `);
  return result.recordset[0].partyId;
}

async function isActiveSupplier(pool, partyId) {
  if (Number(partyId) === 11) return false;
  const typeIds = await supplierTypeIds(pool);
  if (!typeIds.length) return false;
  const request = req(pool).input('partyId', sql.Int, partyId);
  const placeholders = typeIds.map((id, index) => {
    request.input(`type${index}`, sql.Int, id);
    return `@type${index}`;
  });
  const result = await request.query(`
    SELECT PartyID FROM dbo.Parties
    WHERE PartyID = @partyId AND IsActive = 1 AND PartyType IN (${placeholders.join(', ')})
  `);
  return result.recordset.length > 0;
}

// من اشترينا منه خامات يصير مورّد خامات مميّزًا فيختفي عن المعرض والمبيعات.
async function markMaterialsSupplier(executor, partyId) {
  if (Number(partyId) === 11) return;
  await executor.request()
    .input('partyId', sql.Int, partyId)
    .query(`
      UPDATE dbo.Parties SET IsMaterialsSupplier = 1
      WHERE PartyID = @partyId AND ISNULL(IsMaterialsSupplier, 0) = 0
    `);
}

// ─── فواتير شراء الخامات ─────────────────────────────────────

async function listInvoices(pool, { from = null, to = null, partyId = null, isReceived = null, search = null } = {}) {
  const request = req(pool);
  const where = ['1 = 1'];
  if (from) {
    request.input('from', sql.Date, from);
    where.push('CAST(i.InvoiceDate AS date) >= @from');
  }
  if (to) {
    request.input('to', sql.Date, to);
    where.push('CAST(i.InvoiceDate AS date) <= @to');
  }
  if (partyId) {
    request.input('partyId', sql.Int, partyId);
    where.push('i.PartyId = @partyId');
  }
  if (isReceived !== null && isReceived !== undefined) {
    request.input('isReceived', sql.Bit, isReceived ? 1 : 0);
    where.push('i.IsReceived = @isReceived');
  }
  const result = await request.query(`
    SELECT i.InvoiceId AS invoiceId, i.InvoiceNumber AS invoiceNumber,
           i.PartyId AS partyId, p.PartyName AS partyName,
           i.WarehouseId AS warehouseId, w.WarehouseName AS warehouseName,
           i.InvoiceDate AS invoiceDate, i.GrandTotal AS grandTotal,
           i.Status AS status, i.IsReceived AS isReceived,
           i.ReceivedAt AS receivedAt,
           r.RequestNumber AS purchaseRequestNumber,
           (SELECT COUNT(*) FROM dbo.MaterialPurchaseInvoiceLines l
             WHERE l.InvoiceId = i.InvoiceId) AS linesCount,
           (SELECT COUNT(*) FROM dbo.MaterialPurchaseInvoiceAttachments a
             WHERE a.InvoiceId = i.InvoiceId) AS attachmentsCount,
           CASE WHEN i.AccountingPostedAt IS NULL THEN 0 ELSE 1 END AS isAccountingPosted
    FROM dbo.MaterialPurchaseInvoices i
    INNER JOIN dbo.Parties p ON p.PartyID = i.PartyId
    INNER JOIN dbo.Warehouses w ON w.WarehouseID = i.WarehouseId
    LEFT JOIN dbo.MaterialPurchaseRequests r ON r.RequestId = i.PurchaseRequestId
    WHERE ${where.join(' AND ')}
    ORDER BY i.InvoiceDate DESC, i.InvoiceId DESC
  `);
  let rows = result.recordset.map((row) => ({
    ...row,
    isReceived: row.isReceived === true || row.isReceived === 1,
    isAccountingPosted: row.isAccountingPosted === true || row.isAccountingPosted === 1,
  }));
  if (search && String(search).trim()) {
    const needle = String(search).trim();
    rows = rows.filter((row) => containsArabic(row.invoiceNumber, needle)
      || containsArabic(row.partyName, needle)
      || containsArabic(row.purchaseRequestNumber, needle));
  }
  return rows;
}

async function invoiceById(pool, invoiceId) {
  const result = await req(pool)
    .input('invoiceId', sql.Int, invoiceId)
    .query(`
      SELECT i.InvoiceId AS invoiceId, i.InvoiceNumber AS invoiceNumber,
             i.PartyId AS partyId, p.PartyName AS partyName,
             i.WarehouseId AS warehouseId, w.WarehouseName AS warehouseName,
             i.InvoiceDate AS invoiceDate,
             i.SupplierInvoiceNumber AS supplierInvoiceNumber,
             i.DueDate AS dueDate, i.DiscountAmount AS discountAmount,
             i.TotalAmount AS totalAmount, i.GrandTotal AS grandTotal,
             i.Status AS status, i.IsReceived AS isReceived,
             i.ReceivedAt AS receivedAt, i.ReceivedBy AS receivedBy,
             i.ReceivedNotes AS receivedNotes, i.Notes AS notes,
             i.CreatedBy AS createdBy, i.CreatedAt AS createdAt,
             i.AccountingBranchId AS accountingBranchId,
             b.BranchNameAr AS accountingBranchName,
             i.AccountingPostedAt AS accountingPostedAt,
             i.AccountingPostedBy AS accountingPostedBy,
             i.PurchaseRequestId AS purchaseRequestId,
             r.RequestNumber AS purchaseRequestNumber,
             (SELECT COUNT(*) FROM dbo.MaterialPurchaseInvoiceAttachments a
               WHERE a.InvoiceId = i.InvoiceId) AS attachmentsCount
      FROM dbo.MaterialPurchaseInvoices i
      INNER JOIN dbo.Parties p ON p.PartyID = i.PartyId
      INNER JOIN dbo.Warehouses w ON w.WarehouseID = i.WarehouseId
      LEFT JOIN dbo.Branches b ON b.BranchID = i.AccountingBranchId
      LEFT JOIN dbo.MaterialPurchaseRequests r ON r.RequestId = i.PurchaseRequestId
      WHERE i.InvoiceId = @invoiceId
    `);
  const invoice = result.recordset[0] || null;
  if (!invoice) return null;
  invoice.isReceived = invoice.isReceived === true || invoice.isReceived === 1;

  const lines = await req(pool)
    .input('invoiceId', sql.Int, invoiceId)
    .query(`
      SELECT l.LineId AS lineId, l.MaterialId AS materialId,
             m.Code AS materialCode, m.Name AS materialName,
             l.Quantity AS quantity, l.Unit AS unit,
             l.UnitPrice AS unitPrice, l.LineTotal AS lineTotal,
             l.Notes AS notes,
             l.PurchaseRequestAllocationId AS purchaseRequestAllocationId
      FROM dbo.MaterialPurchaseInvoiceLines l
      INNER JOIN dbo.Materials m ON m.MaterialId = l.MaterialId
      WHERE l.InvoiceId = @invoiceId
      ORDER BY l.LineId
    `);
  invoice.lines = lines.recordset;

  // تسمية التوزيع وسقفه المتبقي قبل هذه الفاتورة (للعرض، والفرض عند الحفظ).
  const allocIds = [...new Set(invoice.lines
    .map((line) => line.purchaseRequestAllocationId)
    .filter(Boolean)
    .map(Number))];
  if (allocIds.length) {
    const request = req(pool).input('invoiceId', sql.Int, invoiceId);
    const placeholders = allocIds.map((id, index) => {
      request.input(`alloc${index}`, sql.Int, id);
      return `@alloc${index}`;
    });
    const allocs = await request.query(`
      SELECT a.AllocationId AS allocationId, a.ExecutionOrderId AS executionOrderId,
             a.ApprovedQuantity AS approvedQuantity,
             p.PartyName AS customerName,
             ISNULL((SELECT SUM(l2.Quantity)
                     FROM dbo.MaterialPurchaseInvoiceLines l2
                     INNER JOIN dbo.MaterialPurchaseInvoices i2 ON i2.InvoiceId = l2.InvoiceId
                     WHERE i2.Status <> N'Cancelled' AND i2.InvoiceId <> @invoiceId
                       AND l2.PurchaseRequestAllocationId = a.AllocationId), 0) AS invoicedElsewhere
      FROM dbo.MaterialPurchaseRequestAllocations a
      LEFT JOIN dbo.ExecutionOrders e ON e.ExecutionOrderId = a.ExecutionOrderId
      LEFT JOIN dbo.Transactions t ON t.TransactionID = e.TransactionId
      LEFT JOIN dbo.Parties p ON p.PartyID = t.PartyID
      WHERE a.AllocationId IN (${placeholders.join(', ')})
    `);
    const byId = new Map(allocs.recordset.map((row) => [Number(row.allocationId), row]));
    for (const line of invoice.lines) {
      if (!line.purchaseRequestAllocationId) continue;
      const alloc = byId.get(Number(line.purchaseRequestAllocationId));
      if (!alloc) continue;
      line.allocationLabel = alloc.executionOrderId
        ? `EXE-${String(alloc.executionOrderId).padStart(5, '0')} — ${alloc.customerName || ''}`
        : 'مخزون عام';
      line.allocationRemainingCap = Math.max(
        0,
        Number(alloc.approvedQuantity || 0) - Number(alloc.invoicedElsewhere || 0),
      );
    }
  }
  return invoice;
}

async function lastInvoiceNumber(pool, year) {
  const result = await req(pool)
    .input('prefix', sql.NVarChar(20), `MAT-${year}-%`)
    .query(`
      SELECT TOP 1 InvoiceNumber AS invoiceNumber
      FROM dbo.MaterialPurchaseInvoices
      WHERE InvoiceNumber LIKE @prefix
      ORDER BY InvoiceId DESC
    `);
  return result.recordset[0]?.invoiceNumber || null;
}

async function insertInvoiceLines(executor, invoiceId, lines) {
  for (const line of lines) {
    await executor.request()
      .input('invoiceId', sql.Int, invoiceId)
      .input('materialId', sql.Int, line.materialId)
      .input('quantity', sql.Decimal(18, 3), line.quantity)
      .input('unit', sql.NVarChar(50), line.unit)
      .input('unitPrice', sql.Decimal(18, 2), line.unitPrice)
      .input('lineTotal', sql.Decimal(18, 2), line.lineTotal)
      .input('notes', sql.NVarChar(500), line.notes)
      .input('allocationId', sql.Int, line.purchaseRequestAllocationId)
      .query(`
        INSERT INTO dbo.MaterialPurchaseInvoiceLines
          (InvoiceId, MaterialId, Quantity, Unit, UnitPrice, LineTotal, Notes,
           PurchaseRequestAllocationId)
        VALUES (@invoiceId, @materialId, @quantity, @unit, @unitPrice,
                @lineTotal, @notes, @allocationId)
      `);
  }
}

async function createInvoice(pool, header, lines, createdBy) {
  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  try {
    const result = await transaction.request()
      .input('invoiceNumber', sql.NVarChar(20), header.invoiceNumber)
      .input('partyId', sql.Int, header.partyId)
      .input('warehouseId', sql.Int, header.warehouseId)
      .input('invoiceDate', sql.DateTime, header.invoiceDate)
      .input('supplierInvoiceNumber', sql.NVarChar(100), header.supplierInvoiceNumber)
      .input('dueDate', sql.DateTime, header.dueDate)
      .input('totalAmount', sql.Decimal(18, 2), header.totalAmount)
      .input('discountAmount', sql.Decimal(18, 2), header.discountAmount)
      .input('grandTotal', sql.Decimal(18, 2), header.grandTotal)
      .input('notes', sql.NVarChar(500), header.notes)
      .input('purchaseRequestId', sql.Int, header.purchaseRequestId)
      .input('createdBy', sql.NVarChar(100), createdBy)
      .query(`
        INSERT INTO dbo.MaterialPurchaseInvoices
          (InvoiceNumber, PartyId, WarehouseId, InvoiceDate, SupplierInvoiceNumber,
           DueDate, TotalAmount, DiscountAmount, GrandTotal, PaidAmount, Status,
           IsReceived, Notes, PurchaseRequestId, CreatedBy, CreatedAt)
        OUTPUT INSERTED.InvoiceId AS invoiceId
        VALUES (@invoiceNumber, @partyId, @warehouseId, @invoiceDate,
                @supplierInvoiceNumber, @dueDate, @totalAmount, @discountAmount,
                @grandTotal, 0, N'Open', 0, @notes, @purchaseRequestId,
                @createdBy, GETDATE())
      `);
    const invoiceId = result.recordset[0].invoiceId;
    await insertInvoiceLines(transaction, invoiceId, lines);
    await markMaterialsSupplier(transaction, header.partyId);
    await transaction.commit();
    return invoiceId;
  } catch (err) {
    await transaction.rollback().catch(() => {});
    throw err;
  }
}

async function updateInvoice(pool, invoiceId, header, lines, editedBy) {
  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  try {
    const result = await transaction.request()
      .input('invoiceId', sql.Int, invoiceId)
      .input('partyId', sql.Int, header.partyId)
      .input('warehouseId', sql.Int, header.warehouseId)
      .input('invoiceDate', sql.DateTime, header.invoiceDate)
      .input('supplierInvoiceNumber', sql.NVarChar(100), header.supplierInvoiceNumber)
      .input('dueDate', sql.DateTime, header.dueDate)
      .input('totalAmount', sql.Decimal(18, 2), header.totalAmount)
      .input('discountAmount', sql.Decimal(18, 2), header.discountAmount)
      .input('grandTotal', sql.Decimal(18, 2), header.grandTotal)
      .input('notes', sql.NVarChar(500), header.notes)
      .input('purchaseRequestId', sql.Int, header.purchaseRequestId)
      .input('editedBy', sql.NVarChar(100), editedBy)
      .query(`
        UPDATE dbo.MaterialPurchaseInvoices
        SET PartyId = @partyId, WarehouseId = @warehouseId,
            InvoiceDate = @invoiceDate,
            SupplierInvoiceNumber = @supplierInvoiceNumber,
            DueDate = @dueDate, TotalAmount = @totalAmount,
            DiscountAmount = @discountAmount, GrandTotal = @grandTotal,
            Notes = @notes,
            PurchaseRequestId = ISNULL(@purchaseRequestId, PurchaseRequestId),
            EditBy = @editedBy, EditAt = GETDATE()
        WHERE InvoiceId = @invoiceId AND IsReceived = 0 AND Status <> N'Cancelled'
      `);
    if (!(result.rowsAffected?.[0] > 0)) {
      await transaction.rollback();
      return false;
    }
    await transaction.request()
      .input('invoiceId', sql.Int, invoiceId)
      .query('DELETE FROM dbo.MaterialPurchaseInvoiceLines WHERE InvoiceId = @invoiceId');
    await insertInvoiceLines(transaction, invoiceId, lines);
    await markMaterialsSupplier(transaction, header.partyId);
    await transaction.commit();
    return true;
  } catch (err) {
    await transaction.rollback().catch(() => {});
    throw err;
  }
}

// إلغاء شرطي ذرّي: لا إلغاء لفاتورة استُلمت في اللحظة نفسها.
async function cancelInvoice(pool, invoiceId, editedBy) {
  const result = await req(pool)
    .input('invoiceId', sql.Int, invoiceId)
    .input('editedBy', sql.NVarChar(100), editedBy)
    .query(`
      UPDATE dbo.MaterialPurchaseInvoices
      SET Status = N'Cancelled', EditBy = @editedBy, EditAt = GETDATE()
      WHERE InvoiceId = @invoiceId AND IsReceived = 0 AND Status <> N'Cancelled'
    `);
  return (result.rowsAffected?.[0] || 0) > 0;
}

// ─── الاستلام (كميات فقط — لا أسعار في أي نموذج هنا) ─────────

async function pendingReceipts(pool) {
  const result = await req(pool).query(`
    SELECT i.InvoiceId AS invoiceId, i.InvoiceNumber AS invoiceNumber,
           p.PartyName AS partyName, i.WarehouseId AS warehouseId,
           w.WarehouseName AS warehouseName, i.InvoiceDate AS invoiceDate,
           (SELECT COUNT(*) FROM dbo.MaterialPurchaseInvoiceLines l
             WHERE l.InvoiceId = i.InvoiceId) AS linesCount
    FROM dbo.MaterialPurchaseInvoices i
    INNER JOIN dbo.Parties p ON p.PartyID = i.PartyId
    INNER JOIN dbo.Warehouses w ON w.WarehouseID = i.WarehouseId
    WHERE i.IsReceived = 0 AND i.Status <> N'Cancelled'
    ORDER BY i.InvoiceDate, i.InvoiceId
  `);
  return result.recordset;
}

async function receiptById(pool, invoiceId) {
  const result = await req(pool)
    .input('invoiceId', sql.Int, invoiceId)
    .query(`
      SELECT i.InvoiceId AS invoiceId, i.InvoiceNumber AS invoiceNumber,
             p.PartyName AS partyName, i.WarehouseId AS warehouseId,
             w.WarehouseName AS warehouseName, i.InvoiceDate AS invoiceDate
      FROM dbo.MaterialPurchaseInvoices i
      INNER JOIN dbo.Parties p ON p.PartyID = i.PartyId
      INNER JOIN dbo.Warehouses w ON w.WarehouseID = i.WarehouseId
      WHERE i.InvoiceId = @invoiceId AND i.IsReceived = 0 AND i.Status <> N'Cancelled'
    `);
  const receipt = result.recordset[0] || null;
  if (!receipt) return null;
  const lines = await req(pool)
    .input('invoiceId', sql.Int, invoiceId)
    .query(`
      SELECT l.MaterialId AS materialId, m.Code AS materialCode,
             m.Name AS materialName, l.Quantity AS quantity, l.Unit AS unit
      FROM dbo.MaterialPurchaseInvoiceLines l
      INNER JOIN dbo.Materials m ON m.MaterialId = l.MaterialId
      WHERE l.InvoiceId = @invoiceId
      ORDER BY l.LineId
    `);
  receipt.lines = lines.recordset;
  receipt.linesCount = receipt.lines.length;
  return receipt;
}

// استلام ذرّي كما في بلازور: مطالبة واحدة، حركات دخول، رفع
// الرصيد بـ MERGE، وترحيل محاسبي مرة واحدة على فرع المخزن.
async function receiveInvoice(pool, invoice, lines, receivedBy, notes) {
  const receivedNotes = notes || 'تم الاستلام وإدخال الخامات إلى المخزن';
  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  try {
    const claimed = await transaction.request()
      .input('invoiceId', sql.Int, invoice.invoiceId)
      .input('receivedBy', sql.NVarChar(100), receivedBy)
      .input('receivedNotes', sql.NVarChar(500), receivedNotes)
      .input('branchId', sql.Int, invoice.accountingBranchId)
      .query(`
        UPDATE dbo.MaterialPurchaseInvoices
        SET IsReceived = 1, ReceivedAt = GETDATE(), ReceivedBy = @receivedBy,
            ReceivedNotes = @receivedNotes,
            AccountingBranchId = ISNULL(AccountingBranchId, @branchId),
            AccountingPostedAt = ISNULL(AccountingPostedAt, GETDATE()),
            AccountingPostedBy = ISNULL(AccountingPostedBy, @receivedBy)
        WHERE InvoiceId = @invoiceId AND IsReceived = 0 AND Status <> N'Cancelled'
      `);
    if (!(claimed.rowsAffected?.[0] > 0)) {
      await transaction.rollback();
      return false;
    }
    for (const line of lines) {
      await transaction.request()
        .input('materialId', sql.Int, line.materialId)
        .input('warehouseId', sql.Int, invoice.warehouseId)
        .input('quantity', sql.Decimal(18, 3), line.quantity)
        .input('referenceId', sql.Int, invoice.invoiceId)
        .input('unitPrice', sql.Decimal(18, 2), line.unitPrice)
        .input('totalAmount', sql.Decimal(18, 2), line.lineTotal)
        .input('notes', sql.NVarChar(500), notes)
        .input('createdBy', sql.NVarChar(100), receivedBy)
        .query(`
          INSERT INTO dbo.MaterialStockMovements
            (MaterialId, WarehouseId, TransactionType, Quantity, MovementDate,
             ReferenceId, ReferenceType, UnitPrice, TotalAmount, Notes,
             CreatedBy, CreatedAt)
          VALUES (@materialId, @warehouseId, N'In', @quantity, GETDATE(),
                  @referenceId, N'MaterialPurchaseReceipt', @unitPrice,
                  @totalAmount, @notes, @createdBy, GETDATE());

          MERGE dbo.MaterialStockLevels WITH (HOLDLOCK) AS target
          USING (SELECT @materialId AS MaterialId, @warehouseId AS WarehouseId) AS source
          ON target.MaterialId = source.MaterialId
             AND target.WarehouseId = source.WarehouseId
          WHEN MATCHED THEN
            UPDATE SET Quantity = target.Quantity + @quantity,
                       LastUpdatedAt = GETDATE()
          WHEN NOT MATCHED THEN
            INSERT (MaterialId, WarehouseId, Quantity, LastUpdatedAt, CreatedBy, CreatedAt)
            VALUES (@materialId, @warehouseId, @quantity, GETDATE(), @createdBy, GETDATE());
        `);
    }
    await transaction.commit();
    return true;
  } catch (err) {
    await transaction.rollback().catch(() => {});
    throw err;
  }
}

// ─── طلبات شراء الخامات ──────────────────────────────────────

async function listRequests(pool, { status = null, requestedBy = null } = {}) {
  const request = req(pool);
  const where = ['1 = 1'];
  if (status) {
    request.input('status', sql.NVarChar(30), status);
    where.push('r.Status = @status');
  }
  if (requestedBy) {
    request.input('requestedBy', sql.NVarChar(100), requestedBy);
    where.push('r.RequestedBy = @requestedBy');
  }
  const result = await request.query(`
    SELECT r.RequestId AS requestId, r.RequestNumber AS requestNumber,
           r.RequestingDepartment AS requestingDepartment, r.Status AS status,
           r.RequestedBy AS requestedBy, r.CreatedAt AS createdAt,
           r.WarehouseId AS warehouseId, w.WarehouseName AS warehouseName,
           (SELECT COUNT(*) FROM dbo.MaterialPurchaseRequestLines l
             WHERE l.RequestId = r.RequestId) AS linesCount,
           ISNULL((SELECT SUM(l.RequestedQuantity)
                   FROM dbo.MaterialPurchaseRequestLines l
                   WHERE l.RequestId = r.RequestId), 0) AS requestedTotal,
           ISNULL((SELECT SUM(ISNULL(l.ApprovedQuantity, 0))
                   FROM dbo.MaterialPurchaseRequestLines l
                   WHERE l.RequestId = r.RequestId), 0) AS approvedTotal,
           ISNULL((SELECT SUM(l2.Quantity)
                   FROM dbo.MaterialPurchaseInvoices i
                   INNER JOIN dbo.MaterialPurchaseInvoiceLines l2
                     ON l2.InvoiceId = i.InvoiceId
                   WHERE i.PurchaseRequestId = r.RequestId
                     AND i.Status <> N'Cancelled'), 0) AS invoicedTotal
    FROM dbo.MaterialPurchaseRequests r
    LEFT JOIN dbo.Warehouses w ON w.WarehouseID = r.WarehouseId
    WHERE ${where.join(' AND ')}
    ORDER BY r.RequestId DESC
  `);
  return result.recordset.map((row) => ({
    ...row,
    remainingApprovedTotal: Math.max(
      0,
      Number(row.approvedTotal || 0) - Number(row.invoicedTotal || 0),
    ),
  }));
}

async function requestHeader(pool, requestId) {
  const result = await req(pool)
    .input('requestId', sql.Int, requestId)
    .query(`
      SELECT r.RequestId AS requestId, r.RequestNumber AS requestNumber,
             r.RequestingDepartment AS requestingDepartment, r.Reason AS reason,
             r.WarehouseId AS warehouseId, w.WarehouseName AS warehouseName,
             r.Status AS status, r.RequestedBy AS requestedBy,
             r.CreatedAt AS createdAt, r.SubmittedAt AS submittedAt,
             r.FactoryReviewedBy AS factoryReviewedBy,
             r.FactoryReviewedAt AS factoryReviewedAt,
             r.FactoryReviewNote AS factoryReviewNote,
             r.ApprovedBy AS approvedBy, r.ApprovedAt AS approvedAt,
             r.RejectionReason AS rejectionReason
      FROM dbo.MaterialPurchaseRequests r
      LEFT JOIN dbo.Warehouses w ON w.WarehouseID = r.WarehouseId
      WHERE r.RequestId = @requestId
    `);
  return result.recordset[0] || null;
}

async function requestLinesAndAllocations(pool, requestId) {
  const lines = await req(pool)
    .input('requestId', sql.Int, requestId)
    .query(`
      SELECT l.RequestLineId AS requestLineId, l.MaterialId AS materialId,
             m.Code AS materialCode, m.Name AS materialName,
             l.RequestedQuantity AS requestedQuantity,
             l.ApprovedQuantity AS approvedQuantity, l.Unit AS unit,
             l.Notes AS notes, l.RejectionReason AS rejectionReason
      FROM dbo.MaterialPurchaseRequestLines l
      INNER JOIN dbo.Materials m ON m.MaterialId = l.MaterialId
      WHERE l.RequestId = @requestId
      ORDER BY l.RequestLineId
    `);
  const allocations = await req(pool)
    .input('requestId', sql.Int, requestId)
    .query(`
      SELECT a.AllocationId AS allocationId, a.RequestLineId AS requestLineId,
             a.ExecutionOrderId AS executionOrderId,
             a.RequestedQuantity AS requestedQuantity,
             a.ApprovedQuantity AS approvedQuantity,
             p.PartyName AS customerName, t.ReferenceNumber AS invoiceNumber
      FROM dbo.MaterialPurchaseRequestAllocations a
      INNER JOIN dbo.MaterialPurchaseRequestLines l
        ON l.RequestLineId = a.RequestLineId
      LEFT JOIN dbo.ExecutionOrders e ON e.ExecutionOrderId = a.ExecutionOrderId
      LEFT JOIN dbo.Transactions t ON t.TransactionID = e.TransactionId
      LEFT JOIN dbo.Parties p ON p.PartyID = t.PartyID
      WHERE l.RequestId = @requestId
      ORDER BY a.AllocationId
    `);
  const invoiced = await req(pool)
    .input('requestId', sql.Int, requestId)
    .query(`
      SELECT l.MaterialId AS materialId,
             l.PurchaseRequestAllocationId AS allocationId,
             SUM(l.Quantity) AS quantity
      FROM dbo.MaterialPurchaseInvoices i
      INNER JOIN dbo.MaterialPurchaseInvoiceLines l ON l.InvoiceId = i.InvoiceId
      WHERE i.PurchaseRequestId = @requestId AND i.Status <> N'Cancelled'
      GROUP BY l.MaterialId, l.PurchaseRequestAllocationId
    `);
  return {
    lines: lines.recordset,
    allocations: allocations.recordset,
    invoiced: invoiced.recordset,
  };
}

async function requestDetail(pool, requestId) {
  const header = await requestHeader(pool, requestId);
  if (!header) return null;
  const { lines, allocations, invoiced } = await requestLinesAndAllocations(pool, requestId);
  const invoicedByMaterial = new Map();
  const invoicedByAllocation = new Map();
  for (const row of invoiced) {
    const materialKey = Number(row.materialId);
    invoicedByMaterial.set(
      materialKey,
      (invoicedByMaterial.get(materialKey) || 0) + Number(row.quantity || 0),
    );
    if (row.allocationId) {
      invoicedByAllocation.set(Number(row.allocationId), Number(row.quantity || 0));
    }
  }
  header.lines = lines.map((line) => {
    const invoicedQuantity = invoicedByMaterial.get(Number(line.materialId)) || 0;
    return {
      ...line,
      invoicedQuantity,
      remainingApproved: Number(line.approvedQuantity || 0) - invoicedQuantity,
      allocations: allocations
        .filter((alloc) => Number(alloc.requestLineId) === Number(line.requestLineId))
        .map((alloc) => {
          const allocInvoiced = invoicedByAllocation.get(Number(alloc.allocationId)) || 0;
          return {
            ...alloc,
            invoicedQuantity: allocInvoiced,
            remainingApproved: Number(alloc.approvedQuantity || 0) - allocInvoiced,
            label: alloc.executionOrderId
              ? `جوب أوردر ${alloc.customerName || ''} (EXE-${String(alloc.executionOrderId).padStart(5, '0')})`
              : 'مخزون عام',
          };
        }),
    };
  });
  const linked = await req(pool)
    .input('requestId', sql.Int, requestId)
    .query(`
      SELECT InvoiceId AS invoiceId, InvoiceNumber AS invoiceNumber
      FROM dbo.MaterialPurchaseInvoices
      WHERE PurchaseRequestId = @requestId AND Status <> N'Cancelled'
      ORDER BY InvoiceId
    `);
  header.linkedInvoices = linked.recordset;
  header.linkedInvoiceIds = linked.recordset.map((row) => row.invoiceId);
  return header;
}

async function requestOptions(pool) {
  const [materials, warehouses, jobOrders] = await Promise.all([
    listMaterials(pool, { activeOnly: true }),
    designatedWarehouses(pool),
    req(pool).query(`
      SELECT TOP 300 e.ExecutionOrderId AS executionOrderId,
             p.PartyName AS customerName, t.ReferenceNumber AS invoiceNumber
      FROM dbo.ExecutionOrders e
      INNER JOIN dbo.Transactions t ON t.TransactionID = e.TransactionId
      INNER JOIN dbo.Parties p ON p.PartyID = t.PartyID
      ORDER BY e.ExecutionOrderId DESC
    `),
  ]);
  return {
    materials: materials.map((row) => ({
      materialId: row.materialId, code: row.code, name: row.name, unit: row.unit,
    })),
    warehouses,
    jobOrders: jobOrders.recordset.map((row) => ({
      ...row,
      label: `EXE-${String(row.executionOrderId).padStart(5, '0')} — ${row.customerName}`
        + (row.invoiceNumber ? ` (${row.invoiceNumber})` : ''),
    })),
  };
}

async function existingJobOrderIds(pool, ids) {
  if (!ids.length) return new Set();
  const request = req(pool);
  const placeholders = ids.map((id, index) => {
    request.input(`id${index}`, sql.Int, id);
    return `@id${index}`;
  });
  const result = await request.query(`
    SELECT ExecutionOrderId AS executionOrderId FROM dbo.ExecutionOrders
    WHERE ExecutionOrderId IN (${placeholders.join(', ')})
  `);
  return new Set(result.recordset.map((row) => Number(row.executionOrderId)));
}

async function lastRequestNumber(pool, year) {
  const result = await req(pool)
    .input('prefix', sql.NVarChar(20), `PR-${year}-%`)
    .query(`
      SELECT TOP 1 RequestNumber AS requestNumber
      FROM dbo.MaterialPurchaseRequests
      WHERE RequestNumber LIKE @prefix
      ORDER BY RequestId DESC
    `);
  return result.recordset[0]?.requestNumber || null;
}

// حفظ مسودة/تعديل مراجعة: استبدال البنود والتوزيعات في معاملة واحدة.
async function saveRequest(pool, { requestId, requestNumber, header, lines, actor }) {
  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  try {
    let id = requestId;
    if (!id) {
      const result = await transaction.request()
        .input('requestNumber', sql.NVarChar(20), requestNumber)
        .input('requestingDepartment', sql.NVarChar(150), header.requestingDepartment)
        .input('reason', sql.NVarChar(1000), header.reason)
        .input('warehouseId', sql.Int, header.warehouseId)
        .input('requestedBy', sql.NVarChar(100), actor)
        .query(`
          INSERT INTO dbo.MaterialPurchaseRequests
            (RequestNumber, RequestingDepartment, Reason, WarehouseId, Status,
             RequestedBy, CreatedAt, EditBy, EditAt)
          OUTPUT INSERTED.RequestId AS requestId
          VALUES (@requestNumber, @requestingDepartment, @reason, @warehouseId,
                  N'Draft', @requestedBy, GETDATE(), @requestedBy, GETDATE())
        `);
      id = result.recordset[0].requestId;
    } else {
      await transaction.request()
        .input('requestId', sql.Int, id)
        .input('requestingDepartment', sql.NVarChar(150), header.requestingDepartment)
        .input('reason', sql.NVarChar(1000), header.reason)
        .input('warehouseId', sql.Int, header.warehouseId)
        .input('editedBy', sql.NVarChar(100), actor)
        .query(`
          UPDATE dbo.MaterialPurchaseRequests
          SET RequestingDepartment = @requestingDepartment, Reason = @reason,
              WarehouseId = @warehouseId, EditBy = @editedBy, EditAt = GETDATE()
          WHERE RequestId = @requestId
        `);
      await transaction.request()
        .input('requestId', sql.Int, id)
        .query(`
          DELETE a FROM dbo.MaterialPurchaseRequestAllocations a
          INNER JOIN dbo.MaterialPurchaseRequestLines l
            ON l.RequestLineId = a.RequestLineId
          WHERE l.RequestId = @requestId;
          DELETE FROM dbo.MaterialPurchaseRequestLines WHERE RequestId = @requestId;
        `);
    }
    for (const line of lines) {
      const lineResult = await transaction.request()
        .input('requestId', sql.Int, id)
        .input('materialId', sql.Int, line.materialId)
        .input('requestedQuantity', sql.Decimal(18, 3), line.requestedQuantity)
        .input('unit', sql.NVarChar(50), line.unit)
        .input('notes', sql.NVarChar(500), line.notes)
        .query(`
          INSERT INTO dbo.MaterialPurchaseRequestLines
            (RequestId, MaterialId, RequestedQuantity, Unit, Notes)
          OUTPUT INSERTED.RequestLineId AS requestLineId
          VALUES (@requestId, @materialId, @requestedQuantity, @unit, @notes)
        `);
      const requestLineId = lineResult.recordset[0].requestLineId;
      for (const alloc of line.allocations) {
        await transaction.request()
          .input('requestLineId', sql.Int, requestLineId)
          .input('executionOrderId', sql.Int, alloc.executionOrderId)
          .input('requestedQuantity', sql.Decimal(18, 3), alloc.requestedQuantity)
          .query(`
            INSERT INTO dbo.MaterialPurchaseRequestAllocations
              (RequestLineId, ExecutionOrderId, RequestedQuantity)
            VALUES (@requestLineId, @executionOrderId, @requestedQuantity)
          `);
      }
    }
    await transaction.commit();
    return id;
  } catch (err) {
    await transaction.rollback().catch(() => {});
    throw err;
  }
}

async function updateRequestStatus(pool, requestId, fields) {
  const request = req(pool).input('requestId', sql.Int, requestId);
  const sets = [];
  const columns = {
    status: ['Status', sql.NVarChar(30)],
    submittedAtNow: null,
    factoryReviewedBy: ['FactoryReviewedBy', sql.NVarChar(100)],
    factoryReviewedAtNow: null,
    factoryReviewNote: ['FactoryReviewNote', sql.NVarChar(1000)],
    approvedBy: ['ApprovedBy', sql.NVarChar(100)],
    approvedAtNow: null,
    rejectionReason: ['RejectionReason', sql.NVarChar(1000)],
  };
  for (const [key, value] of Object.entries(fields)) {
    if (key === 'submittedAtNow') { sets.push('SubmittedAt = GETDATE()'); continue; }
    if (key === 'factoryReviewedAtNow') { sets.push('FactoryReviewedAt = GETDATE()'); continue; }
    if (key === 'approvedAtNow') { sets.push('ApprovedAt = GETDATE()'); continue; }
    const [column, type] = columns[key];
    request.input(key, type, value);
    sets.push(`${column} = @${key}`);
  }
  const result = await request.query(`
    UPDATE dbo.MaterialPurchaseRequests SET ${sets.join(', ')}
    WHERE RequestId = @requestId
  `);
  return (result.rowsAffected?.[0] || 0) > 0;
}

async function applyApproval(pool, requestId, plan, actor) {
  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  try {
    for (const alloc of plan.allocations) {
      await transaction.request()
        .input('allocationId', sql.Int, alloc.allocationId)
        .input('approvedQuantity', sql.Decimal(18, 3), alloc.approvedQuantity)
        .query(`
          UPDATE dbo.MaterialPurchaseRequestAllocations
          SET ApprovedQuantity = @approvedQuantity
          WHERE AllocationId = @allocationId
        `);
    }
    for (const line of plan.lines) {
      await transaction.request()
        .input('requestLineId', sql.Int, line.requestLineId)
        .input('approvedQuantity', sql.Decimal(18, 3), line.approvedQuantity)
        .input('rejectionReason', sql.NVarChar(500), line.rejectionReason)
        .query(`
          UPDATE dbo.MaterialPurchaseRequestLines
          SET ApprovedQuantity = @approvedQuantity,
              RejectionReason = @rejectionReason
          WHERE RequestLineId = @requestLineId
        `);
    }
    await transaction.request()
      .input('requestId', sql.Int, requestId)
      .input('status', sql.NVarChar(30), plan.status)
      .input('approvedBy', sql.NVarChar(100), actor)
      .input('rejectionReason', sql.NVarChar(1000), plan.rejectionReason)
      .query(`
        UPDATE dbo.MaterialPurchaseRequests
        SET Status = @status, ApprovedBy = @approvedBy, ApprovedAt = GETDATE(),
            RejectionReason = @rejectionReason
        WHERE RequestId = @requestId AND Status = N'PendingApproval'
      `);
    await transaction.commit();
  } catch (err) {
    await transaction.rollback().catch(() => {});
    throw err;
  }
}

async function rejectRequestWhole(pool, requestId, reason, actor) {
  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  try {
    await transaction.request()
      .input('requestId', sql.Int, requestId)
      .input('reason', sql.NVarChar(500), reason)
      .query(`
        UPDATE a SET a.ApprovedQuantity = 0
        FROM dbo.MaterialPurchaseRequestAllocations a
        INNER JOIN dbo.MaterialPurchaseRequestLines l
          ON l.RequestLineId = a.RequestLineId
        WHERE l.RequestId = @requestId;
        UPDATE dbo.MaterialPurchaseRequestLines
        SET ApprovedQuantity = 0, RejectionReason = @reason
        WHERE RequestId = @requestId;
      `);
    await transaction.request()
      .input('requestId', sql.Int, requestId)
      .input('reason', sql.NVarChar(1000), reason)
      .input('approvedBy', sql.NVarChar(100), actor)
      .query(`
        UPDATE dbo.MaterialPurchaseRequests
        SET Status = N'Rejected', RejectionReason = @reason,
            ApprovedBy = @approvedBy, ApprovedAt = GETDATE()
        WHERE RequestId = @requestId AND Status = N'PendingApproval'
      `);
    await transaction.commit();
  } catch (err) {
    await transaction.rollback().catch(() => {});
    throw err;
  }
}

// بنود فواتير الطلب الأخرى غير الملغاة (لسقف المعتمد).
async function priorInvoiceLines(pool, requestId, excludeInvoiceId = null) {
  const request = req(pool).input('requestId', sql.Int, requestId);
  let exclude = '';
  if (excludeInvoiceId) {
    request.input('excludeInvoiceId', sql.Int, excludeInvoiceId);
    exclude = 'AND i.InvoiceId <> @excludeInvoiceId';
  }
  const result = await request.query(`
    SELECT l.MaterialId AS materialId, l.Quantity AS quantity,
           l.PurchaseRequestAllocationId AS purchaseRequestAllocationId
    FROM dbo.MaterialPurchaseInvoices i
    INNER JOIN dbo.MaterialPurchaseInvoiceLines l ON l.InvoiceId = i.InvoiceId
    WHERE i.PurchaseRequestId = @requestId AND i.Status <> N'Cancelled' ${exclude}
  `);
  return result.recordset;
}

// ─── لوحة خامات المصنع: عدّادات حقيقية، والمال ببوابته ──────

async function dashboardCounts(pool) {
  const result = await req(pool).query(`
    SELECT
      (SELECT COUNT(*) FROM dbo.Materials WHERE IsActive = 1) AS activeMaterials,
      (SELECT COUNT(*) FROM dbo.MaterialWarehouses) AS designatedWarehouses,
      (SELECT COUNT(*) FROM dbo.MaterialStockLevels l
        INNER JOIN dbo.Materials m ON m.MaterialId = l.MaterialId
        INNER JOIN dbo.MaterialWarehouses mw ON mw.WarehouseId = l.WarehouseId
        WHERE m.MinLevel IS NOT NULL AND l.Quantity < m.MinLevel) AS lowStockCount,
      (SELECT COUNT(*) FROM dbo.MaterialPurchaseInvoices
        WHERE IsReceived = 0 AND Status <> N'Cancelled') AS pendingReceipts,
      (SELECT COUNT(*) FROM dbo.MaterialPurchaseRequests
        WHERE Status = N'PendingFactoryReview') AS pendingFactoryReview,
      (SELECT COUNT(*) FROM dbo.MaterialPurchaseRequests
        WHERE Status = N'PendingApproval') AS pendingApproval,
      (SELECT COUNT(*) FROM dbo.MaterialPurchaseRequests r
        WHERE r.Status IN (N'Approved', N'PartiallyApproved')
          AND ISNULL((SELECT SUM(ISNULL(l.ApprovedQuantity, 0))
                      FROM dbo.MaterialPurchaseRequestLines l
                      WHERE l.RequestId = r.RequestId), 0)
              > ISNULL((SELECT SUM(l2.Quantity)
                        FROM dbo.MaterialPurchaseInvoices i
                        INNER JOIN dbo.MaterialPurchaseInvoiceLines l2
                          ON l2.InvoiceId = i.InvoiceId
                        WHERE i.PurchaseRequestId = r.RequestId
                          AND i.Status <> N'Cancelled'), 0)) AS approvedWithRemaining,
      ISNULL((SELECT SUM(GrandTotal) FROM dbo.MaterialPurchaseInvoices
              WHERE Status <> N'Cancelled'
                AND YEAR(InvoiceDate) = YEAR(GETDATE())
                AND MONTH(InvoiceDate) = MONTH(GETDATE())), 0) AS monthPurchasesTotal,
      (SELECT COUNT(*) FROM dbo.MaterialPurchaseInvoices
        WHERE Status <> N'Cancelled'
          AND YEAR(InvoiceDate) = YEAR(GETDATE())
          AND MONTH(InvoiceDate) = MONTH(GETDATE())) AS monthPurchasesCount
  `);
  return result.recordset[0];
}

module.exports = {
  normalizeArabic,
  containsArabic,
  listMaterials,
  materialCodes,
  materialByCode,
  insertMaterial,
  updateMaterial,
  materialsByIds,
  designatedWarehouses,
  isDesignatedWarehouse,
  branches,
  factoryWarehouses,
  warehouseById,
  designateWarehouse,
  undesignateWarehouse,
  stockLevels,
  stockMovements,
  lastPurchasePrices,
  totalStockValue,
  supplierTypeIds,
  searchSuppliers,
  partyByPhone,
  insertQuickSupplier,
  isActiveSupplier,
  listInvoices,
  invoiceById,
  lastInvoiceNumber,
  createInvoice,
  updateInvoice,
  cancelInvoice,
  pendingReceipts,
  receiptById,
  receiveInvoice,
  listRequests,
  requestHeader,
  requestLinesAndAllocations,
  requestDetail,
  requestOptions,
  existingJobOrderIds,
  lastRequestNumber,
  saveRequest,
  updateRequestStatus,
  applyApproval,
  rejectRequestWhole,
  priorInvoiceLines,
  dashboardCounts,
};
