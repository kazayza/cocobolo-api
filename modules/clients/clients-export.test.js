// اختبارات تصدير العملاء (QTN-08) — مرآة ExportToExcel في
// بلازور (Customers/Index.razor:2500-2533): أعمدة عربية
// بالترتيب نفسه، CSV بـ UTF-8 BOM، اسم Customers_*.csv،
// وبوابة frm_PartiesList:View (الصفحة مغلقة دونها:2359-2364).
// التشغيل: node --test modules/clients/clients-export.test.js

const { test } = require('node:test');
const assert = require('node:assert/strict');

// قاعدة وهمية تلتقط SQL والمعاملات — لا اتصال بقاعدة الإنتاج.
function makeType(name) {
  const fn = (...args) => ({ __type: name, args });
  fn.MAX = 'MAX';
  return fn;
}
const captured = { sqlText: null, params: null };
class FakeRequest {
  constructor() { this.params = {}; }
  input(name, type, value) {
    this.params[name] = value !== undefined ? value : type;
    return this;
  }
  async query(text) {
    captured.sqlText = String(text).replace(/\s+/g, ' ');
    captured.params = { ...this.params };
    return { recordset: [] };
  }
}
const dbPath = require.resolve('../../core/database');
require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  exports: {
    sql: {
      Int: makeType('Int'), NVarChar: makeType('NVarChar'),
      Bit: makeType('Bit'), Date: makeType('Date'), MAX: 'MAX',
    },
    connectDB: async () => ({ request: () => new FakeRequest() }),
  },
};

const {
  EXPORT_COLUMNS, stageText, buildClientsCsv, buildClientsCsvBuffer,
  exportFileName, parseExportFilter,
} = require('./clients-export');
const queries = require('./clients.queries');
const { parties } = require('../../shared/authorization.policy');

const ROW = {
  PartyName: 'أحمد "النور" محمد',
  PartyTypeName: 'عميل',
  Phone: '01012345678',
  Email: 'a@example.com',
  City: 'القاهرة',
  CustomerStage: 'Client',
  Rating: 5,
  IsActive: true,
  CreatedAt: new Date(Date.UTC(2026, 0, 5, 23, 30)),
};

test('الأعمدة بترويسة بلازور وترتيبها الحرفي', () => {
  assert.deepEqual(EXPORT_COLUMNS, [
    'الاسم', 'النوع', 'الهاتف', 'البريد', 'المدينة',
    'المرحلة', 'التقييم', 'الحالة', 'تاريخ الإنشاء',
  ]);
  const csv = buildClientsCsv([ROW]);
  const [header, line] = csv.split('\r\n');
  assert.equal(header, 'الاسم,النوع,الهاتف,البريد,المدينة,المرحلة,التقييم,الحالة,تاريخ الإنشاء');
  // كل حقل مقتبس، والتنصيص الداخلي مضاعف، والتاريخ yyyy/MM/dd
  assert.equal(
    line,
    '"أحمد ""النور"" محمد","عميل","01012345678","a@example.com","القاهرة","عميل فعلي","5","نشط","2026/01/05"',
  );
  assert.ok(csv.endsWith('\r\n'));
});

test('BOM في أول الملف حتى يفتح Excel العربية سليمًا', () => {
  const buf = buildClientsCsvBuffer([]);
  assert.deepEqual([...buf.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  // بلا صفوف: الترويسة فقط كما في بلازور
  assert.equal(buf.subarray(3).toString('utf8'), `${EXPORT_COLUMNS.join(',')}\r\n`);
});

test('نصوص المراحل والحالة والقيم الفارغة بمرآة بلازور', () => {
  assert.equal(stageText('Lead'), 'عميل محتمل');
  assert.equal(stageText('Prospect'), 'تم التواصل');
  assert.equal(stageText('Qualified'), 'مؤهل للشراء');
  assert.equal(stageText('Client'), 'عميل فعلي');
  assert.equal(stageText('Lost'), 'خسرناه');
  assert.equal(stageText(null), 'غير محدد');
  assert.equal(stageText('Whatever'), 'غير محدد');

  const csv = buildClientsCsv([{
    PartyName: 'x', PartyTypeName: null, Phone: null, Email: null,
    City: null, CustomerStage: null, Rating: null, IsActive: null,
    CreatedAt: null,
  }, { ...ROW, IsActive: 0 }, { ...ROW, IsActive: 1 }]);
  const lines = csv.split('\r\n');
  assert.equal(lines[1], '"x","","","","","غير محدد","","غير نشط",""');
  assert.match(lines[2], /"غير نشط"/);
  assert.match(lines[3], /"نشط"/);
});

test('اسم الملف Customers_yyyyMMdd_HHmmss.csv بتوقيت القاهرة', () => {
  // 2026-01-05T21:30Z = 23:30 في القاهرة (UTC+2 شتاءً)
  assert.equal(
    exportFileName(new Date('2026-01-05T21:30:45Z')),
    'Customers_20260105_233045.csv',
  );
});

test('الفلاتر الافتراضية كما تفتح صفحة بلازور: نشط فقط، الأحدث أولًا', () => {
  const f = parseExportFilter({});
  assert.equal(f.isActive, true);
  assert.equal(f.partyType, null);
  assert.equal(f.sortColumn, 'p.CreatedAt');
  assert.equal(f.sortDescending, true);

  assert.equal(parseExportFilter({ isActive: 'all' }).isActive, null);
  assert.equal(parseExportFilter({ isActive: 'false' }).isActive, false);
  // بحث مطبّع عربيًا كما تفعل صفحة بلازور قبل النداء
  assert.equal(parseExportFilter({ search: 'أحمد ة' }).search, 'احمد ه');
  // ترتيب غير معروف يرجع للافتراضي لا يُحقن في SQL
  assert.equal(parseExportFilter({ sortBy: 'x; DROP' }).sortColumn, 'p.CreatedAt');
  assert.equal(parseExportFilter({ sortBy: 'PartyName', sortDescending: 'false' }).sortColumn, 'p.PartyName');
});

test('قيم فلاتر غير صالحة تُرفض بـ 400 لا تُمرر للاستعلام', () => {
  for (const q of [
    { partyType: 'abc' }, { stageId: '1.5' }, { isActive: 'maybe' },
    { hasInvoices: 'yes' }, { createdFrom: '05/01/2026' },
  ]) {
    assert.throws(() => parseExportFilter(q), (e) => e.statusCode === 400);
  }
});

test('الاستعلام يبني فلاتر بلازور معمّلة بلا حقن، ويحترم stageId', async () => {
  const filter = parseExportFilter({
    search: '50%_x', partyType: '1', stageId: '3', customerStage: 'Lead',
    contactSourceId: '2', city: 'الجيزة', rating: '4', hasInvoices: 'true',
    parentPartyId: '9', createdFrom: '2026-01-01', createdTo: '2026-01-31',
    sortBy: 'PartyName', sortDescending: 'false',
  });
  await queries.getClientsForExport(filter);
  const s = captured.sqlText;
  assert.match(s, /FROM Parties p LEFT JOIN PartyTypes pt/);
  assert.match(s, /p\.PartyType = @partyType/);
  assert.match(s, /p\.StageID = @stageId/);
  assert.match(s, /p\.CustomerStage = @customerStage/);
  assert.match(s, /p\.ContactSourceID = @contactSourceId/);
  assert.match(s, /p\.City = @city/);
  assert.match(s, /p\.Rating = @rating/);
  assert.match(s, /p\.IsActive = @isActive/);
  assert.match(s, /p\.ParentPartyID = @parentPartyId/);
  assert.match(s, /EXISTS \(SELECT 1 FROM Transactions t WHERE t\.PartyID = p\.PartyID\)/);
  assert.match(s, /CAST\(p\.CreatedAt AS date\) >= @createdFrom/);
  assert.match(s, /CAST\(p\.CreatedAt AS date\) <= @createdTo/);
  assert.match(s, /ORDER BY p\.PartyName ASC/);
  // أحرف LIKE في بحث المستخدم مهروبة لا أنماط
  assert.equal(captured.params.search, '%50\\%\\_x%');
  assert.equal(captured.params.isActive, true);
  assert.equal(captured.params.partyType, 1);
});

test('بوابة التصدير هي canView: Admin أو frm_PartiesList:View فقط', () => {
  const auth = (role, claims = []) => ({ username: 'u', role, claims: new Set(claims) });
  assert.equal(parties.canView(auth('Admin')), true);
  assert.equal(parties.canView(auth('Sales', ['frm_PartiesList:View'])), true);
  assert.equal(parties.canView(auth('Sales')), false);
  assert.equal(parties.canView(auth('Sales', ['frm_Parties:Add'])), false);
});
