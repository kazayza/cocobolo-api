// كشف حساب العملاء والموردين — وحدات تحكم رفيعة فوق
// party-statement.queries (مرآة PartyStatementService في بلازور).
// البوابة في المسارات: reports.canViewPartyStatement
// (Admin + AccountManager + Account/Accountant فقط).
const queries = require('./party-statement.queries');
const { errorResponse } = require('../../shared/response.helper');

function parseKind(req, res) {
  const kind = queries.normalizeKind(req.query.kind || queries.CUSTOMER);
  if (!kind) {
    errorResponse(res, 'نوع الطرف غير صالح', 400);
    return null;
  }
  return kind;
}

function parseIntOrNull(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

function parseDateOrNull(value) {
  if (value == null || value === '') return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value))) return undefined;
  const d = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? undefined : String(value);
}

function ok(res, data) {
  return res.json({ success: true, data, timestamp: new Date().toISOString() });
}

async function getBranches(req, res) {
  try {
    const branches = await queries.withPool((pool) => queries.getBranches(pool));
    return ok(res, { branches });
  } catch (err) {
    console.error('❌ Party Statement Branches Error:', err);
    return errorResponse(res, 'فشل تحميل الفروع', 500, err.message);
  }
}

async function searchParties(req, res) {
  try {
    const kind = parseKind(req, res);
    if (!kind) return undefined;
    // بحث فقط: بلا نص بحث لا نتائج، كما في بلازور.
    const parties = await queries.withPool(
      (pool) => queries.searchParties(pool, kind, req.query.search || ''),
    );
    return ok(res, { kind, parties });
  } catch (err) {
    console.error('❌ Party Statement Search Error:', err);
    return errorResponse(res, 'فشل بحث الأطراف', 500, err.message);
  }
}

async function getStatement(req, res) {
  try {
    const kind = parseKind(req, res);
    if (!kind) return undefined;
    const partyId = parseIntOrNull(req.query.partyId);
    if (!partyId) return errorResponse(res, 'معرف الطرف غير صالح', 400);
    const from = parseDateOrNull(req.query.from);
    const to = parseDateOrNull(req.query.to);
    if (from === undefined || to === undefined) {
      return errorResponse(res, 'نطاق التاريخ غير صالح', 400);
    }
    const branchId = parseIntOrNull(req.query.branchId);
    if (branchId === undefined) return errorResponse(res, 'الفرع غير صالح', 400);
    // ترتيب العرض: chronological افتراضيًا أو grouped بالفاتورة.
    const viewMode = queries.normalizeViewMode(req.query.viewMode);
    if (!viewMode) return errorResponse(res, 'ترتيب العرض غير صالح', 400);
    const statement = await queries.withPool((pool) => queries.getStatement(pool, {
      kind, partyId, from, to, branchId, viewMode,
    }));
    if (!statement) return errorResponse(res, 'لم يُعثر على الطرف.', 404);
    return ok(res, { statement });
  } catch (err) {
    console.error('❌ Party Statement Error:', err);
    return errorResponse(res, 'فشل تحميل كشف الحساب', 500, err.message);
  }
}

async function getBalances(req, res) {
  try {
    const kind = parseKind(req, res);
    if (!kind) return undefined;
    const branchId = parseIntOrNull(req.query.branchId);
    if (branchId === undefined) return errorResponse(res, 'الفرع غير صالح', 400);
    const onlyWithBalance = ['1', 'true', 'yes']
      .includes(String(req.query.onlyWithBalance || '').toLowerCase());
    const balances = await queries.withPool((pool) => queries.getBalances(pool, {
      kind,
      search: req.query.search || '',
      branchId,
      onlyWithBalance,
    }));
    return ok(res, { kind, balances });
  } catch (err) {
    console.error('❌ Party Balances Error:', err);
    return errorResponse(res, 'فشل تحميل تقرير الأرصدة', 500, err.message);
  }
}

module.exports = { getBranches, searchParties, getStatement, getBalances };
