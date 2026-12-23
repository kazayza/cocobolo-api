// ═══════════════════════════════════════════════════════════
// إدارة B2B (طلبات + مستخدمو بوابة) — مرآة B2BRequestService
// وB2BPortalUserService في بلازور. بوابة العميل نفسها خارج
// النطاق (قرار منتج مؤجل في ملف الفجوات).
// أسماء أعمدة جداول B2B بصيغة خصائص النموذج حرفيًا
// (PartyId/PortalUserId/RequestId) — لا HasColumnName لها في
// db24804Context.B2B.cs، بينما Parties/Employees بأعمدة
// PartyID/EmployeeID.
// ═══════════════════════════════════════════════════════════
const bcrypt = require('bcryptjs');
const { sql, connectDB } = require('../../core/database');
const { normSql, likePattern } = require('../../shared/arabic-search');

const REQUEST_TYPES = ['Quotation', 'Reorder', 'PaymentProof', 'Support'];
const REQUEST_STATUSES = ['New', 'UnderReview', 'Converted', 'Closed', 'Rejected'];
const REQUEST_TYPE_TEXT = {
  Quotation: 'طلب عرض سعر',
  Reorder: 'إعادة طلب',
  PaymentProof: 'إثبات دفع',
  Support: 'دعم / استفسار',
};

function badRequest(message) {
  const err = new Error(message);
  err.statusCode = 400;
  return err;
}

const REQUEST_SELECT = `
  SELECT r.RequestId, r.RequestType, r.Status, r.RequestSource,
    r.PartyId, p.PartyName, r.PortalUserId,
    ISNULL(pu.FullName, N'') AS PortalUserName,
    r.RequestedContactName, r.RequestedContactPhone,
    r.ResponsibleEmployeeId, e.FullName AS ResponsibleEmployeeName,
    r.RelatedQuotationId, r.RelatedInvoiceId,
    (SELECT COUNT(*) FROM B2BRequestItems i WHERE i.RequestId = r.RequestId) AS ItemsCount,
    r.Notes, r.InternalNotes, r.CustomerResponse,
    r.CreatedAt, r.CreatedBy, r.HandledAt, r.HandledBy
  FROM B2BRequests r
  INNER JOIN Parties p ON p.PartyID = r.PartyId
  LEFT JOIN B2BPortalUsers pu ON pu.PortalUserId = r.PortalUserId
  LEFT JOIN Employees e ON e.EmployeeID = r.ResponsibleEmployeeId
`;

async function getDashboard() {
  const pool = await connectDB();
  const result = await pool.request().query(`
    SELECT
      (SELECT COUNT(*) FROM B2BRequests) AS TotalRequests,
      (SELECT COUNT(*) FROM B2BRequests WHERE Status = N'New') AS NewRequests,
      (SELECT COUNT(*) FROM B2BRequests WHERE Status = N'UnderReview') AS UnderReviewRequests,
      (SELECT COUNT(*) FROM B2BRequests WHERE Status = N'Converted') AS ConvertedRequests,
      (SELECT COUNT(*) FROM B2BRequests WHERE Status = N'Closed') AS ClosedRequests,
      (SELECT COUNT(*) FROM B2BRequests WHERE Status = N'Rejected') AS RejectedRequests,
      (SELECT COUNT(*) FROM B2BPortalUsers) AS TotalPortalUsers,
      (SELECT COUNT(*) FROM B2BPortalUsers WHERE IsActive = 1) AS ActivePortalUsers
  `);
  return result.recordset[0];
}

async function getRequests({ partyId, status, responsibleEmployeeId, search } = {}) {
  const pool = await connectDB();
  const request = pool.request();
  const where = ['1 = 1'];
  if (partyId) {
    request.input('partyId', sql.Int, partyId);
    where.push('r.PartyId = @partyId');
  }
  if (status && REQUEST_STATUSES.includes(status)) {
    request.input('status', sql.NVarChar(50), status);
    where.push('r.Status = @status');
  }
  if (responsibleEmployeeId) {
    request.input('respId', sql.Int, responsibleEmployeeId);
    where.push('r.ResponsibleEmployeeId = @respId');
  }
  if (search && String(search).trim()) {
    request.input('search', sql.NVarChar(200), likePattern(search));
    where.push(`(${normSql('p.PartyName')} LIKE @search OR ${normSql('r.Notes')} LIKE @search OR ${normSql('r.RequestedContactName')} LIKE @search OR ${normSql('r.RequestedContactPhone')} LIKE @search)`);
  }
  const result = await request.query(
    `${REQUEST_SELECT} WHERE ${where.join(' AND ')} ORDER BY r.CreatedAt DESC`,
  );
  return result.recordset;
}

async function getRequestById(id) {
  const pool = await connectDB();
  const head = await pool.request()
    .input('id', sql.Int, id)
    .query(`${REQUEST_SELECT} WHERE r.RequestId = @id`);
  const request = head.recordset[0];
  if (!request) return null;
  const items = await pool.request()
    .input('id', sql.Int, id)
    .query(`
      SELECT i.RequestItemId, i.ProductId, pr.ProductName,
        CASE WHEN i.ProductId IS NOT NULL AND EXISTS (
          SELECT 1 FROM ProductImages pi WHERE pi.ProductID = i.ProductId
        ) THEN N'/api/product-images/' + CAST(i.ProductId AS NVARCHAR(20)) END AS ProductImageUrl,
        i.Quantity, i.Notes
      FROM B2BRequestItems i
      LEFT JOIN Products pr ON pr.ProductID = i.ProductId
      WHERE i.RequestId = @id
      ORDER BY i.RequestItemId
    `);
  const attachments = await pool.request()
    .input('id', sql.Int, id)
    .query(`
      SELECT AttachmentId, FileName, RelativePath, ContentType,
        FileSizeBytes, UploadedAt, UploadedBy
      FROM B2BRequestAttachments
      WHERE RequestId = @id
      ORDER BY AttachmentId
    `);
  return { ...request, Items: items.recordset, Attachments: attachments.recordset };
}

// إنشاء داخلي نيابة عن العميل — CreateInternalAsync في بلازور.
async function createInternalRequest(dto, currentUserName) {
  if (!dto.partyId) throw badRequest('اختر العميل أولاً');
  if (!REQUEST_TYPES.includes(dto.requestType)) throw badRequest('نوع الطلب غير صحيح');
  const pool = await connectDB();
  const inserted = await pool.request()
    .input('partyId', sql.Int, dto.partyId)
    .input('portalUserId', sql.Int, dto.portalUserId || null)
    .input('respId', sql.Int, dto.responsibleEmployeeId || null)
    .input('requestType', sql.NVarChar(50), dto.requestType)
    .input('requestSource', sql.NVarChar(50), (dto.requestSource || 'Internal').trim() || 'Internal')
    .input('contactName', sql.NVarChar(200), dto.requestedContactName?.trim() || null)
    .input('contactPhone', sql.NVarChar(50), dto.requestedContactPhone?.trim() || null)
    .input('notes', sql.NVarChar(2000), dto.notes?.trim() || null)
    .input('createdBy', sql.NVarChar(100), currentUserName)
    .query(`
      INSERT INTO B2BRequests
        (PartyId, PortalUserId, ResponsibleEmployeeId, RequestType, Status,
         RequestSource, RequestedContactName, RequestedContactPhone, Notes,
         CreatedAt, CreatedBy)
      OUTPUT INSERTED.RequestId
      VALUES (@partyId, @portalUserId, @respId, @requestType, N'New',
        @requestSource, @contactName, @contactPhone, @notes, GETDATE(), @createdBy)
    `);
  const requestId = inserted.recordset[0].RequestId;
  const items = (Array.isArray(dto.items) ? dto.items : [])
    .filter((x) => x.productId || (x.notes && String(x.notes).trim()));
  for (const item of items) {
    await pool.request()
      .input('requestId', sql.Int, requestId)
      .input('productId', sql.Int, item.productId || null)
      .input('quantity', sql.Decimal(18, 2), Number(item.quantity) > 0 ? Number(item.quantity) : 1)
      .input('notes', sql.NVarChar(1000), item.notes?.trim() || null)
      .query(`
        INSERT INTO B2BRequestItems (RequestId, ProductId, Quantity, Notes)
        VALUES (@requestId, @productId, @quantity, @notes)
      `);
  }
  return { id: requestId, message: 'تم إنشاء الطلب نيابة عن العميل' };
}

// تحديث الحالة — UpdateStatusAsync في بلازور بتحققاته كاملة:
// العرض/الفاتورة لنفس العميل، واتساق العرض مع فاتورته.
async function updateRequestStatus(id, dto, handledBy) {
  if (!REQUEST_STATUSES.includes(dto.status)) throw badRequest('الحالة غير صحيحة');
  const pool = await connectDB();
  const found = await pool.request()
    .input('id', sql.Int, id)
    .query('SELECT RequestId, PartyId FROM B2BRequests WHERE RequestId = @id');
  const request = found.recordset[0];
  if (!request) throw badRequest('الطلب غير موجود');

  let quotationId = dto.quotationId || null;
  let invoiceId = dto.invoiceId || null;
  let selectedQuotation = null;
  let selectedInvoice = null;

  if (quotationId) {
    const q = await pool.request()
      .input('qid', sql.Int, quotationId)
      .query('SELECT QuotationID, PartyID, InvoiceID FROM Quotations WHERE QuotationID = @qid');
    selectedQuotation = q.recordset[0] || null;
    if (!selectedQuotation) throw badRequest('عرض السعر المختار غير موجود');
    if (selectedQuotation.PartyID !== request.PartyId) {
      throw badRequest('عرض السعر المختار لا يخص نفس العميل المرتبط بالطلب');
    }
  }
  if (invoiceId) {
    const inv = await pool.request()
      .input('iid', sql.Int, invoiceId)
      .query(`SELECT TransactionID, PartyID FROM Transactions
              WHERE TransactionID = @iid AND TransactionType = N'Sale'`);
    selectedInvoice = inv.recordset[0] || null;
    if (!selectedInvoice) throw badRequest('الفاتورة المختارة غير موجودة');
    if (selectedInvoice.PartyID !== request.PartyId) {
      throw badRequest('الفاتورة المختارة لا تخص نفس العميل المرتبط بالطلب');
    }
  }
  if (selectedQuotation?.InvoiceID) {
    if (!invoiceId) {
      invoiceId = selectedQuotation.InvoiceID;
    } else if (invoiceId !== selectedQuotation.InvoiceID) {
      throw badRequest('الفاتورة المختارة لا تطابق الفاتورة المرتبطة بعرض السعر المحدد');
    }
  }
  if (selectedInvoice && !quotationId) {
    const q = await pool.request()
      .input('iid', sql.Int, selectedInvoice.TransactionID)
      .query('SELECT TOP 1 QuotationID FROM Quotations WHERE InvoiceID = @iid');
    if (q.recordset[0]) quotationId = q.recordset[0].QuotationID;
  }

  await pool.request()
    .input('id', sql.Int, id)
    .input('status', sql.NVarChar(50), dto.status)
    .input('handledBy', sql.NVarChar(100), handledBy || null)
    .input('internalNotes', sql.NVarChar(2000), dto.internalNotes?.trim() || null)
    .input('customerResponse', sql.NVarChar(2000), dto.customerResponse?.trim() || null)
    .input('quotationId', sql.Int, quotationId)
    .input('invoiceId', sql.Int, invoiceId)
    .query(`
      UPDATE B2BRequests SET
        Status = @status, HandledAt = GETDATE(), HandledBy = @handledBy,
        InternalNotes = @internalNotes, CustomerResponse = @customerResponse,
        RelatedQuotationId = @quotationId, RelatedInvoiceId = @invoiceId
      WHERE RequestId = @id
    `);
  return { message: 'تم تحديث حالة الطلب' };
}

async function getPortalUsers() {
  const pool = await connectDB();
  const result = await pool.request().query(`
    SELECT u.PortalUserId, u.PartyId, p.PartyName,
      u.ResponsibleEmployeeId, e.FullName AS ResponsibleEmployeeName,
      u.FullName, u.UserName, u.Email, u.Mobile, u.IsActive,
      u.CanViewPrices, u.CanViewFinancials, u.CanRequestQuotation,
      u.CanUploadPaymentProof, u.LastLogin, u.CreatedAt
    FROM B2BPortalUsers u
    INNER JOIN Parties p ON p.PartyID = u.PartyId
    LEFT JOIN Employees e ON e.EmployeeID = u.ResponsibleEmployeeId
    ORDER BY u.CreatedAt DESC
  `);
  return result.recordset;
}

// حفظ حساب بوابة — SaveAsync في بلازور؛ كلمة المرور bcrypt
// بمعامل 12 كما في PasswordHasher حتى تقبلها بوابة الويب.
async function savePortalUser(dto, currentUserName) {
  if (!dto.partyId) throw badRequest('اختر العميل أولاً');
  if (!String(dto.fullName || '').trim() || !String(dto.userName || '').trim()) {
    throw badRequest('الاسم واسم المستخدم مطلوبان');
  }
  const pool = await connectDB();
  const userName = String(dto.userName).trim();
  const id = Number(dto.portalUserId) || 0;
  const exists = await pool.request()
    .input('userName', sql.NVarChar(100), userName)
    .input('id', sql.Int, id)
    .query(`SELECT COUNT(*) AS C FROM B2BPortalUsers
            WHERE UserName = @userName AND PortalUserId <> @id`);
  if (exists.recordset[0].C > 0) throw badRequest('اسم المستخدم مستخدم بالفعل');

  const hashed = dto.password && String(dto.password).trim()
    ? await bcrypt.hash(String(dto.password).trim(), 12)
    : null;

  const bind = (request) => request
    .input('partyId', sql.Int, dto.partyId)
    .input('respId', sql.Int, dto.responsibleEmployeeId || null)
    .input('fullName', sql.NVarChar(200), String(dto.fullName).trim())
    .input('userName', sql.NVarChar(100), userName)
    .input('email', sql.NVarChar(200), dto.email?.trim() || null)
    .input('mobile', sql.NVarChar(50), dto.mobile?.trim() || null)
    .input('isActive', sql.Bit, dto.isActive === false ? 0 : 1)
    .input('canViewPrices', sql.Bit, dto.canViewPrices === false ? 0 : 1)
    .input('canViewFinancials', sql.Bit, dto.canViewFinancials === false ? 0 : 1)
    .input('canRequestQuotation', sql.Bit, dto.canRequestQuotation === false ? 0 : 1)
    .input('canUploadPaymentProof', sql.Bit, dto.canUploadPaymentProof === false ? 0 : 1);

  if (id > 0) {
    const request = bind(pool.request()).input('id', sql.Int, id);
    let query = `
      UPDATE B2BPortalUsers SET
        PartyId = @partyId, ResponsibleEmployeeId = @respId,
        FullName = @fullName, UserName = @userName, Email = @email,
        Mobile = @mobile, IsActive = @isActive,
        CanViewPrices = @canViewPrices, CanViewFinancials = @canViewFinancials,
        CanRequestQuotation = @canRequestQuotation,
        CanUploadPaymentProof = @canUploadPaymentProof`;
    if (hashed) {
      request.input('hashed', sql.NVarChar(500), hashed);
      query += ', HashedPassword = @hashed';
    }
    query += ' WHERE PortalUserId = @id';
    const result = await request.query(query);
    if (!result.rowsAffected[0]) throw badRequest('الحساب غير موجود');
    return { id, message: 'تم تحديث الحساب' };
  }

  if (!hashed) throw badRequest('كلمة المرور مطلوبة عند إنشاء الحساب');
  const request = bind(pool.request())
    .input('hashed', sql.NVarChar(500), hashed)
    .input('createdBy', sql.NVarChar(100), currentUserName);
  const inserted = await request.query(`
    INSERT INTO B2BPortalUsers
      (PartyId, ResponsibleEmployeeId, FullName, UserName, HashedPassword,
       Email, Mobile, IsActive, CanViewPrices, CanViewFinancials,
       CanRequestQuotation, CanUploadPaymentProof, CreatedAt, CreatedBy)
    OUTPUT INSERTED.PortalUserId
    VALUES (@partyId, @respId, @fullName, @userName, @hashed,
      @email, @mobile, @isActive, @canViewPrices, @canViewFinancials,
      @canRequestQuotation, @canUploadPaymentProof, GETDATE(), @createdBy)
  `);
  return { id: inserted.recordset[0].PortalUserId, message: 'تم إنشاء الحساب' };
}

async function setPortalUserActive(id, isActive) {
  const pool = await connectDB();
  const result = await pool.request()
    .input('id', sql.Int, id)
    .input('isActive', sql.Bit, isActive ? 1 : 0)
    .query('UPDATE B2BPortalUsers SET IsActive = @isActive WHERE PortalUserId = @id');
  if (!result.rowsAffected[0]) throw badRequest('الحساب غير موجود');
  return { message: isActive ? 'تم تفعيل الحساب' : 'تم إيقاف الحساب' };
}

async function searchParties(search, take = 20) {
  const pool = await connectDB();
  const request = pool.request().input('take', sql.Int, Math.min(Math.max(take, 1), 50));
  let where = '1 = 1';
  if (search && String(search).trim()) {
    request.input('search', sql.NVarChar(200), likePattern(search));
    where = `(${normSql('PartyName')} LIKE @search OR ${normSql('Phone')} LIKE @search OR ${normSql('Phone2')} LIKE @search)`;
  }
  const result = await request.query(`
    SELECT TOP (@take) PartyID AS Id, ISNULL(PartyName, N'عميل #' + CAST(PartyID AS NVARCHAR(20))) AS Name, Phone
    FROM Parties WHERE ${where} ORDER BY PartyName
  `);
  return result.recordset;
}

async function getEmployees() {
  const pool = await connectDB();
  const result = await pool.request().query(`
    SELECT EmployeeID AS Id, FullName AS Name
    FROM Employees WHERE Status = N'نشط' ORDER BY FullName
  `);
  return result.recordset;
}

async function getPortalUsersByParty(partyId) {
  const pool = await connectDB();
  const result = await pool.request()
    .input('partyId', sql.Int, partyId)
    .query(`
      SELECT PortalUserId AS Id, FullName + N' — ' + UserName AS Name
      FROM B2BPortalUsers
      WHERE PartyId = @partyId AND IsActive = 1
      ORDER BY FullName
    `);
  return result.recordset;
}

async function searchProducts(search, take = 50) {
  const pool = await connectDB();
  const request = pool.request().input('take', sql.Int, Math.min(Math.max(take, 1), 100));
  let where = '1 = 1';
  if (search && String(search).trim()) {
    request.input('search', sql.NVarChar(200), likePattern(search));
    where = `(${normSql('ProductName')} LIKE @search OR ${normSql('ProductDescription')} LIKE @search)`;
  }
  const result = await request.query(`
    SELECT TOP (@take) ProductID AS ProductId, ProductName, ProductDescription
    FROM Products WHERE ${where} ORDER BY ProductName
  `);
  return result.recordset;
}

module.exports = {
  REQUEST_TYPES,
  REQUEST_STATUSES,
  REQUEST_TYPE_TEXT,
  getDashboard,
  getRequests,
  getRequestById,
  createInternalRequest,
  updateRequestStatus,
  getPortalUsers,
  savePortalUser,
  setPortalUserActive,
  searchParties,
  getEmployees,
  getPortalUsersByParty,
  searchProducts,
};
