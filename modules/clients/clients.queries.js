const { sql, connectDB } = require('../../core/database');
const { normSql, likePattern } = require('../../shared/arabic-search');
const { escapeLike } = require('./clients-export');

// مورّدو خامات المصنع المميّزون مخفيون عمّن لا يرى فواتير شراء
// الخامات (المعرض والمبيعات) في القوائم والبحث والتصدير والتفاصيل
// — مرآة PartyService.HideMaterialsSuppliers في بلازور. الافتراضي
// الإخفاء، والمتحكم يمرر false لأصحاب الرؤية فقط.
const HIDE_MATERIALS_SUPPLIERS = 'ISNULL(IsMaterialsSupplier, 0) = 0';
const HIDE_MATERIALS_SUPPLIERS_P = 'ISNULL(p.IsMaterialsSupplier, 0) = 0';

// جلب كل العملاء
// جلب كل العملاء
async function getAllClients(hideMaterialsSuppliers = true) {
  const pool = await connectDB();
  const result = await pool.request()
    .query(`
      SELECT 
        PartyID, PartyName, Phone, Phone2, Email,
        Address, TaxNumber, OpeningBalance, BalanceType,
        ContactPerson, NationalID, FloorNumber, Notes,
        ReferralSourceID, ReferralSourceClient,
        CreatedBy, CreatedAt
      FROM Parties 
      WHERE PartyType = 1 AND IsActive = 1
        ${hideMaterialsSuppliers ? `AND ${HIDE_MATERIALS_SUPPLIERS}` : ''}
      ORDER BY CreatedAt DESC
    `);
  return result.recordset;
}

// جلب قائمة العملاء (مختصرة)
async function getClientsList(hideMaterialsSuppliers = true) {
  const pool = await connectDB();
  const result = await pool.request()
    .query(`
      SELECT PartyID, PartyName, Phone
      FROM Parties 
      WHERE PartyType = 1 AND IsActive = 1
        ${hideMaterialsSuppliers ? `AND ${HIDE_MATERIALS_SUPPLIERS}` : ''}
      ORDER BY PartyName
    `);
  return result.recordset;
}

// البحث عن عميل
async function searchClients(searchTerm, hideMaterialsSuppliers = true) {
  const pool = await connectDB();
  const result = await pool.request()
    .input('search', sql.NVarChar, likePattern(searchTerm))
    .query(`
      SELECT TOP 20 
        PartyID, PartyName, Phone, Phone2, Address
      FROM Parties 
      WHERE IsActive = 1 
        AND PartyType = 1
        ${hideMaterialsSuppliers ? `AND ${HIDE_MATERIALS_SUPPLIERS}` : ''}
        AND (${normSql('PartyName')} LIKE @search OR ${normSql('Phone')} LIKE @search OR ${normSql('Phone2')} LIKE @search)
      ORDER BY PartyName
    `);
  return result.recordset;
}

// ملخص العملاء
async function getClientsSummary(hideMaterialsSuppliers = true) {
  const pool = await connectDB();
  const result = await pool.request()
    .query(`
      SELECT 
        (SELECT COUNT(*) FROM Parties WHERE PartyType = 1 AND IsActive = 1
          ${hideMaterialsSuppliers ? `AND ${HIDE_MATERIALS_SUPPLIERS}` : ''}) as totalClients,
        (SELECT COUNT(*) FROM Parties WHERE PartyType = 1 AND IsActive = 1
          ${hideMaterialsSuppliers ? `AND ${HIDE_MATERIALS_SUPPLIERS}` : ''}
         AND CAST(CreatedAt AS DATE) = CAST(GETDATE() AS DATE)) as newToday,
        (SELECT COUNT(*) FROM Parties WHERE PartyType = 1 AND IsActive = 1
          ${hideMaterialsSuppliers ? `AND ${HIDE_MATERIALS_SUPPLIERS}` : ''}
         AND MONTH(CreatedAt) = MONTH(GETDATE()) AND YEAR(CreatedAt) = YEAR(GETDATE())) as newThisMonth
    `);
  return result.recordset[0];
}

// جلب عميل بالـ ID — المجموعة الكاملة من نموذج بلازور Party.cs
// (لا يوجد عمود Governorate: المحافظة هي City وتُعرض «المدينة» في
// بلازور، والمنطقة هي Area) + أسماء النوع/المرحلة/المصدر + جهات
// الاتصال كاملة من PartyContacts كما في PartyService.
async function getClientById(id, hideMaterialsSuppliers = true) {
  const pool = await connectDB();
  const result = await pool.request()
    .input('id', sql.Int, id)
    .query(`
      SELECT
        p.PartyID, p.PartyName, p.PartyType, p.ContactPerson,
        p.Phone, p.Phone2, p.Email, p.Address, p.TaxNumber,
        p.OpeningBalance, p.BalanceType, p.Notes, p.IsActive,
        p.NationalID, p.FloorNumber, p.CreatedBy, p.CreatedAt,
        p.ReferralSourceID, p.ReferralSourceClient,
        p.CustomerStage, p.StageID AS StageId, p.JobTitle, p.ParentPartyID AS ParentPartyId,
        p.City, p.Area, p.ContactSourceID AS ContactSourceId,
        p.LastContactDate, p.Rating, p.LastUpdatedBy, p.LastUpdatedAt,
        p.dataDone AS DataDone, p.IsB2B,
        rs.SourceName AS ReferralSourceName,
        pt.PartyTypeName AS PartyTypeName,
        ss.StageName AS StageName, ss.StageNameAr AS StageNameAr,
        cs.SourceName AS ContactSourceName, cs.SourceNameAr AS ContactSourceNameAr,
        parent.PartyName AS ParentPartyName
      FROM Parties p
      LEFT JOIN ReferralSources rs ON p.ReferralSourceID = rs.ReferralSourceID
      LEFT JOIN PartyTypes pt ON p.PartyType = pt.PartyTypeID
      LEFT JOIN SalesStages ss ON p.StageID = ss.StageID
      LEFT JOIN ContactSources cs ON p.ContactSourceID = cs.SourceID
      LEFT JOIN Parties parent ON p.ParentPartyID = parent.PartyID
      WHERE p.PartyID = @id
        ${hideMaterialsSuppliers ? `AND ${HIDE_MATERIALS_SUPPLIERS_P}` : ''}
    `);
  const client = result.recordset[0] || null;
  if (!client) return null;

  try {
    const contacts = await pool.request()
      .input('id', sql.Int, id)
      .query(`
        SELECT ContactID AS ContactId, PartyID AS PartyId, ContactName, JobTitle, Phone, Email,
               Notes, IsPrimary, IsActive, CreatedBy, CreatedAt
        FROM PartyContacts
        WHERE PartyID = @id
        ORDER BY IsPrimary DESC, ContactID ASC
      `);
    client.Contacts = contacts.recordset;
  } catch (_) {
    client.Contacts = [];
  }
  return client;
}

// ============================================================
// تحققات الحفظ — مرآة PartyService.SavePartyAsync في بلازور
// (Services/PartyService.cs:276-309 للإضافة و:327-354 للتعديل
// وValidatePhone في :613-642). لا قاعدة «الاسم وحده» في بلازور:
// الرفض لتكرار الهاتف/الهاتف الثاني متقاطعًا عبر كل الأطراف
// (بلا قيد نشاط أو نوع)، وللاسم+الهاتف معًا عند الإضافة فقط.
// ============================================================
function validatePartyPhone(phone) {
  if (phone == null || String(phone).trim() === '') return null;
  const original = String(phone);
  const cleaned = original.trim().replace(/ /g, '').replace(/-/g, '');
  if (cleaned.length < 10) return `رقم الهاتف ${original} قصير جداً (أقل من 10 أرقام)`;
  if (cleaned.length > 15) return `رقم الهاتف ${original} طويل جداً (أكثر من 15 رقم)`;
  const toCheck = cleaned.startsWith('+') ? cleaned.slice(1) : cleaned;
  if (!/^\d+$/.test(toCheck)) return `رقم الهاتف ${original} يحتوي على حروف غير صالحة`;
  if (cleaned.startsWith('01') && cleaned.length !== 11) return 'رقم الهاتف المصري لازم يكون 11 رقم';
  if (cleaned.startsWith('+201') && cleaned.length !== 13) return 'رقم الهاتف المصري الدولي لازم يكون 13 رقم';
  return null;
}

// بحث متقاطع: الرقم في Phone أو Phone2 لأي طرف (كل الأنواع، نشطًا أو لا).
async function findPartyByPhone(pool, phone, excludeId = null) {
  const request = pool.request()
    .input('phone', sql.NVarChar(50), phone);
  let query = `
    SELECT TOP 1 PartyID, PartyName, Phone, Phone2
    FROM Parties
    WHERE (Phone = @phone OR Phone2 = @phone)
  `;
  if (excludeId) {
    request.input('excludeId', sql.Int, excludeId);
    query += ' AND PartyID != @excludeId';
  }
  const result = await request.query(query);
  return result.recordset.length > 0 ? result.recordset[0] : null;
}

async function assertPartySaveAllowed(pool, clientData, excludeId, isNew) {
  const phone = clientData.phone != null ? String(clientData.phone) : '';
  const phone2 = clientData.phone2 != null ? String(clientData.phone2) : '';

  if (phone.trim() !== '') {
    const formatError = validatePartyPhone(phone);
    if (formatError) throw Object.assign(new Error(formatError), { statusCode: 400 });
    if (await findPartyByPhone(pool, phone, excludeId)) {
      throw Object.assign(new Error(`رقم الهاتف ${phone} مسجل بالفعل لعميل آخر`), { statusCode: 400 });
    }
  }

  if (phone2.trim() !== '') {
    if (await findPartyByPhone(pool, phone2, excludeId)) {
      throw Object.assign(new Error(`رقم الهاتف ${phone2} مسجل بالفعل لعميل آخر`), { statusCode: 400 });
    }
  }

  // الاسم+الهاتف معًا — عند الإضافة فقط كما في بلازور (نسخة التعديل بلا هذا الفحص).
  if (isNew) {
    const result = await pool.request()
      .input('partyName', sql.NVarChar(200), clientData.partyName)
      .input('phone', sql.NVarChar(50), clientData.phone || null)
      .query('SELECT TOP 1 PartyID FROM Parties WHERE PartyName = @partyName AND Phone = @phone');
    if (result.recordset.length > 0) {
      throw Object.assign(new Error('يوجد عميل بنفس الاسم ورقم الهاتف'), { statusCode: 400 });
    }
  }
}

// مزامنة جهات الاتصال — مرآة PartyService.SavePartyAsync:
// تحديث بالمعرّف، وحذف الغائب من القائمة المرسلة، وإدراج الجديد.
async function syncPartyContacts(pool, partyId, contacts, userName, isNew) {
  if (!Array.isArray(contacts)) return;
  const rows = contacts.filter((c) => c && String(c.contactName || c.ContactName || '').trim());
  if (!isNew) {
    const keepIds = rows
      .map((c) => Number(c.contactId ?? c.ContactId ?? 0))
      .filter((n) => Number.isInteger(n) && n > 0);
    const delReq = pool.request().input('partyId', sql.Int, partyId);
    let delQuery = `DELETE FROM PartyContacts WHERE PartyID = @partyId`;
    if (keepIds.length) {
      const placeholders = keepIds.map((n, i) => {
        delReq.input(`keep${i}`, sql.Int, n);
        return `@keep${i}`;
      }).join(',');
      delQuery += ` AND ContactID NOT IN (${placeholders})`;
    }
    await delReq.query(delQuery);
  }
  for (const c of rows) {
    const contactId = Number(c.contactId ?? c.ContactId ?? 0);
    const name = String(c.contactName || c.ContactName).trim();
    const jobTitle = c.jobTitle ?? c.JobTitle ?? null;
    const phone = c.phone ?? c.Phone ?? null;
    const email = c.email ?? c.Email ?? null;
    const notes = c.notes ?? c.Notes ?? null;
    const isPrimary = (c.isPrimary ?? c.IsPrimary) ? 1 : 0;
    const isActive = (c.isActive ?? c.IsActive) === false || (c.isActive ?? c.IsActive) === 0 ? 0 : 1;
    if (!isNew && Number.isInteger(contactId) && contactId > 0) {
      await pool.request()
        .input('contactId', sql.Int, contactId)
        .input('partyId', sql.Int, partyId)
        .input('name', sql.NVarChar(100), name)
        .input('jobTitle', sql.NVarChar(100), jobTitle)
        .input('phone', sql.NVarChar(50), phone)
        .input('email', sql.NVarChar(100), email)
        .input('notes', sql.NVarChar(255), notes)
        .input('isPrimary', sql.Bit, isPrimary)
        .input('isActive', sql.Bit, isActive)
        .query(`
          UPDATE PartyContacts SET
            ContactName = @name, JobTitle = @jobTitle, Phone = @phone,
            Email = @email, Notes = @notes, IsPrimary = @isPrimary, IsActive = @isActive
          WHERE ContactID = @contactId AND PartyID = @partyId
        `);
    } else {
      await pool.request()
        .input('partyId', sql.Int, partyId)
        .input('name', sql.NVarChar(100), name)
        .input('jobTitle', sql.NVarChar(100), jobTitle)
        .input('phone', sql.NVarChar(50), phone)
        .input('email', sql.NVarChar(100), email)
        .input('notes', sql.NVarChar(255), notes)
        .input('isPrimary', sql.Bit, isPrimary)
        .input('isActive', sql.Bit, isActive)
        .input('createdBy', sql.NVarChar(100), userName || null)
        .query(`
          INSERT INTO PartyContacts (PartyID, ContactName, JobTitle, Phone, Email, Notes, IsPrimary, IsActive, CreatedBy, CreatedAt)
          VALUES (@partyId, @name, @jobTitle, @phone, @email, @notes, @isPrimary, @isActive, @createdBy, GETDATE())
        `);
    }
  }
}

function bindPartyFields(request, clientData) {
  return request
    .input('partyName', sql.NVarChar(200), clientData.partyName)
    .input('partyType', sql.Int, Number(clientData.partyType) > 0 ? Number(clientData.partyType) : 1)
    .input('contactPerson', sql.NVarChar(100), clientData.contactPerson || null)
    .input('phone', sql.NVarChar(50), clientData.phone || null)
    .input('phone2', sql.NVarChar(50), clientData.phone2 || null)
    .input('email', sql.NVarChar(100), clientData.email || null)
    .input('address', sql.NVarChar(250), clientData.address || null)
    .input('taxNumber', sql.NVarChar(50), clientData.taxNumber || null)
    .input('openingBalance', sql.Decimal(18, 2), clientData.openingBalance || 0)
    .input('balanceType', sql.Char(1), clientData.balanceType === 'C' ? 'C' : 'D')
    .input('notes', sql.NVarChar(255), clientData.notes || null)
    .input('nationalId', sql.NVarChar(14), clientData.nationalId || null)
    .input('floorNumber', sql.NVarChar(50), clientData.floorNumber || null)
    .input('referralSourceId', sql.Int, clientData.referralSourceId || null)
    .input('referralSourceClient', sql.Int, clientData.referralSourceClient || null)
    .input('customerStage', sql.NVarChar(20), clientData.customerStage || null)
    .input('stageId', sql.Int, clientData.stageId || null)
    .input('jobTitle', sql.NVarChar(100), clientData.jobTitle || null)
    .input('parentPartyId', sql.Int, clientData.parentPartyId || null)
    .input('city', sql.NVarChar(100), clientData.city || null)
    .input('area', sql.NVarChar(100), clientData.area || null)
    .input('contactSourceId', sql.Int, clientData.contactSourceId || null);
}

// إضافة عميل جديد — الحقول الكاملة من Party.cs؛ مرحلة العميل
// الافتراضية عند الإنشاء 'Lead' كما في Blazor SavePartyAsync
// (CustomerStage = dto.CustomerStage ?? CustomerStages.Lead).
async function createClient(clientData) {
  const pool = await connectDB();
  await assertPartySaveAllowed(pool, clientData, null, true);
  const result = await bindPartyFields(pool.request(), clientData)
    .input('createdBy', sql.NVarChar(100), clientData.createdBy)
    .query(`
      INSERT INTO Parties (
        PartyName, PartyType, ContactPerson, Phone, Phone2, Email,
        Address, TaxNumber, OpeningBalance, BalanceType, Notes,
        NationalID, FloorNumber, ReferralSourceID, ReferralSourceClient,
        CustomerStage, StageID, JobTitle, ParentPartyID, City, Area, ContactSourceID,
        IsActive, CreatedBy, CreatedAt
      )
      OUTPUT INSERTED.PartyID
      VALUES (
        @partyName, @partyType, @contactPerson, @phone, @phone2, @email,
        @address, @taxNumber, @openingBalance, @balanceType, @notes,
        @nationalId, @floorNumber, @referralSourceId, @referralSourceClient,
        ISNULL(@customerStage, N'Lead'), @stageId, @jobTitle, @parentPartyId, @city, @area, @contactSourceId,
        1, @createdBy, GETDATE()
      )
    `);
  const partyId = result.recordset[0].PartyID;
  await syncPartyContacts(pool, partyId, clientData.contacts, clientData.createdBy, true);
  return partyId;
}

// تعديل عميل — الحقول الكاملة + LastUpdatedBy/At كما في بلازور.
async function updateClient(id, clientData) {
  const pool = await connectDB();
  await assertPartySaveAllowed(pool, clientData, Number(id) || null, false);
  await bindPartyFields(pool.request(), clientData)
    .input('id', sql.Int, id)
    .input('updatedBy', sql.NVarChar(100), clientData.updatedBy || clientData.createdBy || null)
    .query(`
      UPDATE Parties SET
        PartyName = @partyName, PartyType = @partyType, ContactPerson = @contactPerson,
        Phone = @phone, Phone2 = @phone2, Email = @email,
        Address = @address, TaxNumber = @taxNumber,
        OpeningBalance = @openingBalance, BalanceType = @balanceType,
        Notes = @notes, NationalID = @nationalId, FloorNumber = @floorNumber,
        ReferralSourceID = @referralSourceId, ReferralSourceClient = @referralSourceClient,
        CustomerStage = @customerStage, StageID = @stageId, JobTitle = @jobTitle,
        ParentPartyID = @parentPartyId, City = @city, Area = @area, ContactSourceID = @contactSourceId,
        LastUpdatedBy = @updatedBy, LastUpdatedAt = GETDATE()
      WHERE PartyID = @id
    `);
  await syncPartyContacts(pool, Number(id), clientData.contacts, clientData.updatedBy || clientData.createdBy, false);
  return true;
}

// قوائم مرجعية من جداول بلازور نفسها (شكل الجداول الأصلي — القوائم
// العامة في وحدات أخرى لها أشكال مختلفة فلا تصلح هنا).
async function getPartyTypes() {
  const pool = await connectDB();
  const result = await pool.request()
    .query(`SELECT PartyTypeID, PartyTypeName FROM PartyTypes ORDER BY PartyTypeID`);
  return result.recordset;
}

async function getSalesStages() {
  const pool = await connectDB();
  const result = await pool.request()
    .query(`
      SELECT StageID, StageName, StageNameAr, StageOrder, StageColor
      FROM SalesStages WHERE ISNULL(IsActive, 1) = 1 ORDER BY StageOrder, StageID
    `);
  return result.recordset;
}

async function getContactSources() {
  const pool = await connectDB();
  const result = await pool.request()
    .query(`
      SELECT SourceID, SourceName, SourceNameAr, SourceIcon, IsB2B
      FROM ContactSources WHERE ISNULL(IsActive, 1) = 1 ORDER BY SourceName
    `);
  return result.recordset;
}

// التحقق من وجود معاملات للعميل
async function checkClientHasTransactions(id) {
  const pool = await connectDB();
  const result = await pool.request()
    .input('id', sql.Int, id)
    .query('SELECT COUNT(*) as count FROM Transactions WHERE PartyID = @id');
  return result.recordset[0].count > 0;
}

// حذف عميل (Soft Delete)
async function deleteClient(id) {
  const pool = await connectDB();
  await pool.request()
    .input('id', sql.Int, id)
    .query('UPDATE Parties SET IsActive = 0 WHERE PartyID = @id');
  return true;
}

// جلب مصادر الإحالة
async function getReferralSources() {
  const pool = await connectDB();
  const result = await pool.request()
    .query('SELECT ReferralSourceID, SourceName FROM ReferralSources WHERE IsActive = 1 ORDER BY SourceName');
  return result.recordset;
}

// التحقق من وجود رقم الهاتف — نفس نطاق فحص التكرار عند الحفظ في بلازور:
// متقاطعًا (Phone/Phone2) عبر كل الأطراف بلا قيد نشاط أو نوع طرف.
async function checkPhoneExists(phone, phone2 = null, excludeId = null) {
  const pool = await connectDB();
  if (phone) {
    const found = await findPartyByPhone(pool, phone, excludeId);
    if (found) return found;
  }
  if (phone2) {
    const found = await findPartyByPhone(pool, phone2, excludeId);
    if (found) return found;
  }
  return null;
}

// دفعات العميل المقدمة — GetCustomerAdvancesAsync (InvoiceService.cs:
// 2685): كل رسوم العميل في AdditionalCharges، وعند unappliedOnly
// تُستبعد المرتبطة بفاتورة (TransactionID NOT NULL) — وهي بالضبط
// مجموعة الاختيار التي يقبلها مسار إنشاء الفاتورة عند التطبيق
// (transactions.createTransaction: PartyID + TransactionID IS NULL)،
// فيكون المتبقي لكل صف هو مبلغه الكامل.
async function getClientAdvances(partyId, { unappliedOnly = false } = {}) {
  const pool = await connectDB();
  const result = await pool.request()
    .input('partyId', sql.Int, partyId)
    .query(`
      SELECT
        c.ChargeID, c.ChargeID AS ChargeId, c.PartyID AS PartyId,
        c.ChargeType, c.ChargeDescription, c.ChargeAmount,
        c.ChargeAmount AS RemainingAmount,
        c.Notes, c.CreatedBy, c.CreatedAt,
        CASE WHEN c.TransactionID IS NULL THEN CAST(0 AS bit) ELSE CAST(1 AS bit) END AS IsApplied,
        c.TransactionID AS AppliedToTransactionId,
        linked.ReferenceNumber AS AppliedToReferenceNumber
      FROM AdditionalCharges c
      LEFT JOIN Transactions linked ON c.TransactionID = linked.TransactionID
      WHERE c.PartyID = @partyId
        ${unappliedOnly ? 'AND c.TransactionID IS NULL' : ''}
      ORDER BY c.CreatedAt DESC
    `);
  return result.recordset;
}

// ============================================================
// تصدير العملاء — كل المفلتر بلا ترقيم، مرآة
// PartyService.GetAllForExportAsync + فلاتر GetPartiesAsync
// (Services/PartyService.cs:30-200 و:579-601). الأعمدة
// المجلوبة هي ما يطبعه ExportToExcel فقط + اسم النوع.
// بحث بلازور فرعان (رقمي/بريد مقابل عربي)؛ هنا اتحاد حقول
// الفرعين في شرط واحد — أوسع قليلًا ولا يُسقط نتيجة بلازور.
// ============================================================
async function getClientsForExport(filter, hideMaterialsSuppliers = true) {
  const pool = await connectDB();
  const request = pool.request();
  const where = ['1 = 1'];
  if (hideMaterialsSuppliers) where.push(HIDE_MATERIALS_SUPPLIERS_P);

  if (filter.partyType != null) {
    request.input('partyType', sql.Int, filter.partyType);
    where.push('p.PartyType = @partyType');
  }
  if (filter.search) {
    request.input('search', sql.NVarChar, likePattern(filter.search));
    where.push(`(
      ${normSql('p.PartyName')} LIKE @search ESCAPE '\\'
      OR ${normSql('p.ContactPerson')} LIKE @search ESCAPE '\\'
      OR ${normSql('p.City')} LIKE @search ESCAPE '\\'
      OR ${normSql('p.JobTitle')} LIKE @search ESCAPE '\\'
      OR ${normSql('p.Phone')} LIKE @search ESCAPE '\\'
      OR ${normSql('p.Phone2')} LIKE @search ESCAPE '\\'
      OR ${normSql('p.Email')} LIKE @search ESCAPE '\\'
      OR ${normSql('p.NationalID')} LIKE @search ESCAPE '\\'
      OR ${normSql('p.TaxNumber')} LIKE @search ESCAPE '\\'
      OR EXISTS (
        SELECT 1 FROM PartyContacts c
        WHERE c.PartyID = p.PartyID AND c.IsActive = 1
          AND (${normSql('c.ContactName')} LIKE @search ESCAPE '\\'
            OR ${normSql('c.Phone')} LIKE @search ESCAPE '\\'
            OR ${normSql('c.Email')} LIKE @search ESCAPE '\\')
      )
    )`);
  }
  if (filter.customerStage) {
    request.input('customerStage', sql.NVarChar, filter.customerStage);
    where.push('p.CustomerStage = @customerStage');
  }
  if (filter.stageId != null) {
    request.input('stageId', sql.Int, filter.stageId);
    where.push('p.StageID = @stageId');
  }
  if (filter.contactSourceId != null) {
    request.input('contactSourceId', sql.Int, filter.contactSourceId);
    where.push('p.ContactSourceID = @contactSourceId');
  }
  if (filter.city) {
    request.input('city', sql.NVarChar, filter.city);
    where.push('p.City = @city');
  }
  if (filter.rating != null) {
    request.input('rating', sql.Int, filter.rating);
    where.push('p.Rating = @rating');
  }
  if (filter.isActive != null) {
    request.input('isActive', sql.Bit, filter.isActive);
    where.push('p.IsActive = @isActive');
  }
  if (filter.parentPartyId != null) {
    request.input('parentPartyId', sql.Int, filter.parentPartyId);
    where.push('p.ParentPartyID = @parentPartyId');
  }
  if (filter.hasInvoices != null) {
    where.push(filter.hasInvoices
      ? 'EXISTS (SELECT 1 FROM Transactions t WHERE t.PartyID = p.PartyID)'
      : 'NOT EXISTS (SELECT 1 FROM Transactions t WHERE t.PartyID = p.PartyID)');
  }
  // إضافة التطبيق (رقائق اليوم/الشهر) — ليست في فلاتر بلازور.
  if (filter.createdFrom) {
    request.input('createdFrom', sql.Date, filter.createdFrom);
    where.push('CAST(p.CreatedAt AS date) >= @createdFrom');
  }
  if (filter.createdTo) {
    request.input('createdTo', sql.Date, filter.createdTo);
    where.push('CAST(p.CreatedAt AS date) <= @createdTo');
  }

  const direction = filter.sortDescending ? 'DESC' : 'ASC';
  const result = await request.query(`
    SELECT
      p.PartyName, pt.PartyTypeName, p.Phone, p.Email, p.City,
      p.CustomerStage, p.Rating, p.IsActive, p.CreatedAt
    FROM Parties p
    LEFT JOIN PartyTypes pt ON p.PartyType = pt.PartyTypeID
    WHERE ${where.join(' AND ')}
    ORDER BY ${filter.sortColumn} ${direction}
  `);
  return result.recordset;
}

// ============================================================
// سلف العملاء — كتابة بمرآة InvoiceService.AddCustomerAdvanceAsync
// وDeleteCustomerAdvanceAsync في بلازور وصفحة CustomerAdvances:
// الوصف من «رسوم معاينة/عربون/دفعة مقدمة»، النوع Inspection
// لرسوم المعاينة وAdvance لغيرها، حالة Paid، وحركة قبض في
// الخزينة الافتراضية. الحذف يرفض المطبقة على فاتورة، ويحذف
// حركة الخزينة المرتبطة (انحراف مقصود عن بلازور الذي يتركها —
// مرآة حذف AdditionalCharges القائم في الـ API).
// ============================================================
const ADVANCE_DESCRIPTIONS = ['رسوم معاينة', 'عربون', 'دفعة مقدمة'];

function advanceError(message, statusCode = 400) {
  return Object.assign(new Error(message), { statusCode });
}

async function insertAdvanceAudit(transaction, action, chargeId, username, oldData, newData) {
  await transaction.request()
    .input('action', sql.NVarChar(100), action)
    .input('key', sql.NVarChar(200), String(chargeId))
    .input('username', sql.NVarChar(100), username)
    .input('oldData', sql.NVarChar(sql.MAX), oldData == null ? null : JSON.stringify(oldData))
    .input('newData', sql.NVarChar(sql.MAX), newData == null ? null : JSON.stringify(newData))
    .query(`
      INSERT INTO [dbo].[Audit_Log]
        (TableName, ActionType, PrimaryKeyValue, OldData, NewData,
         ActionDate, LoginName, AppName, AccessUserName)
      VALUES
        (N'AdditionalCharges', @action, @key, @oldData, @newData,
         GETDATE(), @username, N'COCOBOLO Flutter', @username)
    `);
}

async function addClientAdvance(partyId, { amount, description, notes } = {}, username) {
  const value = Number(amount);
  if (!Number.isFinite(value) || value <= 0) {
    throw advanceError('المبلغ يجب أن يكون أكبر من صفر.');
  }
  const desc = String(description || '').trim();
  if (!ADVANCE_DESCRIPTIONS.includes(desc)) {
    throw advanceError('وصف الدفعة يجب أن يكون: رسوم معاينة أو عربون أو دفعة مقدمة.');
  }
  const chargeType = desc === 'رسوم معاينة' ? 'Inspection' : 'Advance';
  const pool = await connectDB();
  const transaction = new sql.Transaction(pool);
  await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    const party = await transaction.request()
      .input('partyId', sql.Int, partyId)
      .query('SELECT PartyName FROM Parties WHERE PartyID = @partyId');
    if (!party.recordset[0]) throw advanceError('العميل غير موجود.');
    const partyName = party.recordset[0].PartyName;

    const inserted = await transaction.request()
      .input('partyId', sql.Int, partyId)
      .input('type', sql.NVarChar(50), chargeType)
      .input('description', sql.NVarChar(255), desc)
      .input('amount', sql.Decimal(18, 2), value)
      .input('notes', sql.NVarChar(255), String(notes || '').trim() || null)
      .input('username', sql.NVarChar(100), username || 'System')
      .query(`
        INSERT INTO AdditionalCharges
          (PartyID, TransactionID, ChargeType, ChargeDescription,
           ChargeAmount, Status, Notes, CreatedBy, CreatedAt)
        OUTPUT INSERTED.ChargeID
        VALUES
          (@partyId, NULL, @type, @description,
           @amount, N'Paid', @notes, @username, GETDATE())
      `);
    const chargeId = inserted.recordset[0].ChargeID;

    const cashBox = await transaction.request().query(`
      SELECT TOP 1 CashBoxID FROM CashBoxes
      WHERE ISNULL(IsActive, 1) = 1
      ORDER BY ISNULL(IsDefault, 0) DESC, CashBoxID
    `);
    const cashBoxId = cashBox.recordset[0]?.CashBoxID || 1;
    await transaction.request()
      .input('cashBoxId', sql.Int, cashBoxId)
      .input('chargeId', sql.Int, chargeId)
      .input('amount', sql.Decimal(18, 2), value)
      .input('notes', sql.NVarChar(500),
        `تحصيل ${value.toFixed(2)} ج - ${desc} - ${partyName}`)
      .input('username', sql.NVarChar(100), username || 'System')
      .query(`
        INSERT INTO CashboxTransactions
          (CashBoxID, ReferenceID, ReferenceType, TransactionType,
           Amount, TransactionDate, Notes, CreatedBy, CreatedAt)
        VALUES
          (@cashBoxId, @chargeId, N'Charge', N'قبض',
           @amount, GETDATE(), @notes, @username, GETDATE())
      `);
    await insertAdvanceAudit(transaction, 'Insert', chargeId, username || 'System', null, {
      PartyID: partyId, ChargeType: chargeType, ChargeDescription: desc,
      ChargeAmount: value, Status: 'Paid', CashBoxID: cashBoxId,
    });
    await transaction.commit();
    return { chargeId, message: 'تم تسجيل الدفعة المقدمة بنجاح.' };
  } catch (error) {
    try { await transaction.rollback(); } catch (_) {}
    throw error;
  }
}

async function deleteClientAdvance(partyId, chargeId, username) {
  const pool = await connectDB();
  const transaction = new sql.Transaction(pool);
  await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    const found = await transaction.request()
      .input('chargeId', sql.Int, chargeId)
      .input('partyId', sql.Int, partyId)
      .query(`SELECT * FROM AdditionalCharges WITH (UPDLOCK, HOLDLOCK)
              WHERE ChargeID = @chargeId AND PartyID = @partyId`);
    const charge = found.recordset[0];
    if (!charge) throw advanceError('الدفعة غير موجودة.', 404);
    if (charge.TransactionID != null) {
      throw advanceError('لا يمكن حذف دفعة تم تطبيقها على فاتورة.', 409);
    }
    await transaction.request()
      .input('chargeId', sql.Int, chargeId)
      .query(`
        DELETE FROM CashboxTransactions
        WHERE ReferenceID = @chargeId AND ReferenceType = N'Charge';
        DELETE FROM AdditionalCharges WHERE ChargeID = @chargeId;
      `);
    await insertAdvanceAudit(
      transaction, 'Delete', chargeId, username || 'System', charge, null,
    );
    await transaction.commit();
    return { chargeId, message: 'تم حذف الدفعة المقدمة.' };
  } catch (error) {
    try { await transaction.rollback(); } catch (_) {}
    throw error;
  }
}

// تصدير الدوال
module.exports = {
  getClientsForExport,
  getClientAdvances,
  addClientAdvance,
  deleteClientAdvance,
  ADVANCE_DESCRIPTIONS,
  getAllClients,
  getClientsList,
  searchClients,
  getClientsSummary,
  getClientById,
  validatePartyPhone,
  findPartyByPhone,
  checkPhoneExists,
  createClient,
  updateClient,
  checkClientHasTransactions,
  deleteClient,
  getReferralSources,
  getPartyTypes,
  getSalesStages,
  getContactSources
};