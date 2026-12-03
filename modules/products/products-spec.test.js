// اختبارات متغيرات المواصفات (Spec) — مرآة SpecService و
// SpecVariableRules في بلازور:
// ١) قواعد «لا يوجد» والمتغير الكتالوجي والمقاسات الأساسية الخمسة
// ٢) أسماء الناقص ورسالة بلازور الحرفية + حارس الاكتمال
// ٣) تطبيع الإجابات (قصّ/إلغاء OptionId عند «لا يوجد»)
// ٤) ضد قاعدة وهمية عاملة: تشكيل الأسئلة القياسية بخياراتها
//    واقتراحاتها، وحفظ/قراءة الإجابات بأنواعها الثلاثة مع خطوة
//    إزالة بلازور، وصور المتغيرات ذهابًا وإيابًا
// التشغيل: node --test modules/products/products-spec.test.js

const { test } = require('node:test');
const assert = require('node:assert/strict');

const spec = require('./spec-variables');
const { products: productPolicy } = require('../../shared/authorization.policy');

// ═══════════════ ١) القواعد النقية ═══════════════

test('«لا يوجد»: تُقبل بمسافات أو دونها ولا تُقبل قيمة أخرى', () => {
  assert.equal(spec.isNone('لا يوجد'), true);
  assert.equal(spec.isNone('لايوجد'), true);
  assert.equal(spec.isNone('  لا  يوجد '), true);
  assert.equal(spec.isNone('زان'), false);
  assert.equal(spec.isNone(''), false);
  assert.equal(spec.isNone(null), false);
  assert.equal(spec.isNone(undefined), false);
});

const Q = {
  color: { questionId: 1, questionNameAr: 'اللون', dataType: 'Text', listId: 10, listCode: 'COLOR', listNameAr: 'ألوان' },
  wood: { questionId: 2, questionNameAr: 'نوع الخشب', dataType: 'Choice', listId: 11, listCode: 'WOOD', listNameAr: 'أنواع الخشب' },
  bedSize: { questionId: 3, questionNameAr: 'تسمية المقاس', dataType: 'Choice', listId: 12, listCode: 'BEDSIZE', listNameAr: 'تسمية المقاس' },
  length: { questionId: 4, questionNameAr: 'الطول', dataType: 'Number', listId: null, unitName: 'سم' },
  thickness: { questionId: 5, questionNameAr: 'السمك', dataType: 'Number', listId: null, unitName: 'سم' },
  sizeNamed: { questionId: 6, questionNameAr: 'المقاس', dataType: 'Text', listId: 13, listCode: 'SIZE', listNameAr: 'مقاسات' },
  plainText: { questionId: 7, questionNameAr: 'ملحوظة', dataType: 'Text', listId: null },
};

test('المتغير الكتالوجي: قوائم النص/الاختيار فقط — لا مقاس ولا رقم ولا نص حر', () => {
  assert.equal(spec.isCatalogVariable(Q.color), true);
  assert.equal(spec.isCatalogVariable(Q.wood), true);
  assert.equal(spec.isCatalogVariable(Q.bedSize), false); // BEDSIZE مستثنى
  assert.equal(spec.isCatalogVariable(Q.sizeNamed), false); // اسم مقاس مستثنى
  assert.equal(spec.isCatalogVariable(Q.length), false); // رقم
  assert.equal(spec.isCatalogVariable(Q.plainText), false); // بلا قائمة
});

test('المقاسات الأساسية: الخمسة فقط وبنوع رقم', () => {
  for (const name of ['الطول', 'العرض', 'الارتفاع', 'العمق', 'القطر']) {
    assert.equal(
      spec.isBasicDimension({ questionNameAr: name, dataType: 'Number' }),
      true,
      name
    );
  }
  assert.equal(spec.isBasicDimension(Q.thickness), false);
  assert.equal(spec.isBasicDimension(Q.color), false);
  assert.equal(spec.isBasicDimension({ questionNameAr: 'الطول', dataType: 'Text' }), false);
});

test('التجميع كما في SpecFieldsEditor.GroupOf', () => {
  assert.equal(spec.groupOf({ questionNameAr: 'طول داخلي', dataType: 'Number' }), 'المقاس الداخلي');
  assert.equal(spec.groupOf({ questionNameAr: 'عرض خارجي', dataType: 'Number' }), 'المقاس الخارجي');
  assert.equal(spec.groupOf(Q.thickness), 'مقاسات إضافية');
  assert.equal(spec.groupOf(Q.length), 'المقاس الأساسي');
  assert.equal(spec.groupOf(Q.wood), 'الاختيارات');
});

// ═══════════════ ٢) النقص والرسالة والحارس ═══════════════

test('الناقص: الكتالوجي فقط، و«لا يوجد» إجابة كاملة', () => {
  const questions = [Q.color, Q.wood, Q.bedSize, Q.length];
  const answers = {
    1: { questionId: 1, textValue: 'لا يوجد' },
    4: { questionId: 4, numberValue: 200 },
  };
  assert.deepEqual(spec.missingNames(questions, answers), ['نوع الخشب']);
  assert.deepEqual(
    spec.missingNames(questions, {
      1: { questionId: 1, textValue: 'أبيض' },
      2: { questionId: 2, textValue: 'زان' },
    }),
    []
  );
  // إجابة برقم فقط لا تُكمل متغيرًا كتالوجيًا (النص هو الحامل في بلازور)
  assert.deepEqual(
    spec.missingNames(questions, { 1: { questionId: 1, numberValue: 5 } }),
    ['اللون', 'نوع الخشب']
  );
});

test('رسالة بلازور الحرفية بموضوع وبدونه', () => {
  assert.equal(
    spec.missingMessage('القطعة سرير', ['اللون', 'نوع الخشب']),
    'القطعة سرير. نسيت إضافة متغير من المتغيرات: اللون، نوع الخشب'
  );
  assert.equal(
    spec.missingMessage('', ['اللون']),
    'نسيت إضافة متغير من المتغيرات: اللون'
  );
  assert.equal(
    spec.missingMessage('متغيرات البديل', ['القماش']),
    'متغيرات البديل. نسيت إضافة متغير من المتغيرات: القماش'
  );
});

test('حارس الاكتمال: يرفض النقص ويقبل الاكتمال و«لا يوجد»', () => {
  const questions = [Q.color, Q.wood];
  const full = [
    { questionId: 1, textValue: 'لا يوجد' },
    { questionId: 2, textValue: 'زان', optionId: 21 },
  ];
  assert.equal(spec.completenessError(questions, full, 'القطعة سرير'), null);
  assert.equal(
    spec.completenessError(questions, [full[0]], 'القطعة سرير'),
    'القطعة سرير. نسيت إضافة متغير من المتغيرات: نوع الخشب'
  );
  assert.equal(spec.completenessError([], [], 'القطعة سرير'), null);
});

// ═══════════════ ٣) التطبيع والمالك ═══════════════

test('تطبيع الإجابة: قصّ النص و«لا يوجد» تلغي الاختيار', () => {
  assert.deepEqual(
    spec.normalizeAnswer({ questionId: 2, optionId: 21, textValue: '  زان ' }),
    { questionId: 2, optionId: 21, numberValue: null, textValue: 'زان' }
  );
  assert.deepEqual(
    spec.normalizeAnswer({ questionId: 1, optionId: 9, textValue: 'لا يوجد' }),
    { questionId: 1, optionId: null, numberValue: null, textValue: 'لا يوجد' }
  );
  assert.deepEqual(
    spec.normalizeAnswer({ questionId: 4, numberValue: '200.5' }),
    { questionId: 4, optionId: null, numberValue: 200.5, textValue: null }
  );
  assert.equal(
    spec.normalizeAnswer({ questionId: 1, textValue: '   ' }).textValue,
    null
  );
  assert.equal(spec.normalizeAnswer({ questionId: 0 }), null);
  assert.equal(spec.normalizeAnswer(null), null);
  assert.equal(spec.answerHasValue({ optionId: null, numberValue: null, textValue: null }), false);
  assert.equal(spec.answerHasValue({ optionId: null, numberValue: 0, textValue: null }), true);
});

test('نوع المالك: القيم الثلاث فقط', () => {
  assert.equal(spec.sanitizeOwnerType('Component'), 'Component');
  assert.equal(spec.sanitizeOwnerType('alternative'), 'Alternative');
  assert.equal(spec.sanitizeOwnerType('Product'), 'Product');
  assert.equal(spec.sanitizeOwnerType('Order'), null);
  assert.equal(spec.sanitizeOwnerType(''), null);
});

test('سياسة حفظ المواصفات: اتحاد تعديل المنتج وإدارة البدائل', () => {
  const as = (role, claims = []) => ({ userId: 1, username: 't', role, claims });
  assert.equal(productPolicy.canEditSpecVariables(as('Admin')), true);
  assert.equal(productPolicy.canEditSpecVariables(as('factory')), true);
  assert.equal(productPolicy.canEditSpecVariables(as('Account')), true);
  assert.equal(productPolicy.canEditSpecVariables(as('Sales')), false);
  assert.equal(productPolicy.canEditSpecVariables(as('SalesManager')), false);
});

// ═══════════════ ٤) قاعدة وهمية عاملة ═══════════════

function makeType(name) {
  const fn = (...args) => ({ __type: name, args });
  fn.MAX = 'MAX';
  return fn;
}

const DB = { questions: [], options: [], answers: [], components: [], alternatives: [], images: [] };

function resetDB() {
  DB.questions = [
    { QuestionId: 1, ProductGroupId: 0, QuestionNameAr: 'اللون', DataType: 'Text', ListId: 10, UnitName: null, IsRequired: false, SortOrder: 1, ListNameAr: 'ألوان', ListCode: 'COLOR' },
    { QuestionId: 2, ProductGroupId: 0, QuestionNameAr: 'نوع الخشب', DataType: 'Choice', ListId: 11, UnitName: null, IsRequired: false, SortOrder: 2, ListNameAr: 'أنواع الخشب', ListCode: 'WOOD' },
    { QuestionId: 3, ProductGroupId: 0, QuestionNameAr: 'تسمية المقاس', DataType: 'Choice', ListId: 12, UnitName: null, IsRequired: false, SortOrder: 7, ListNameAr: 'تسمية المقاس', ListCode: 'BEDSIZE' },
    { QuestionId: 4, ProductGroupId: 0, QuestionNameAr: 'الطول', DataType: 'Number', ListId: null, UnitName: 'سم', IsRequired: false, SortOrder: 10, ListNameAr: null, ListCode: null },
  ];
  DB.options = [
    { OptionId: 21, ListId: 11, OptionNameAr: 'زان', IsActive: true },
    { OptionId: 22, ListId: 11, OptionNameAr: 'موسكي', IsActive: true },
    { OptionId: 23, ListId: 11, OptionNameAr: 'قديم', IsActive: false },
    { OptionId: 31, ListId: 12, OptionNameAr: 'مفرد', IsActive: true },
    { OptionId: 32, ListId: 12, OptionNameAr: 'مزدوج', IsActive: true },
  ];
  DB.answers = [
    { OwnerType: 'Component', OwnerId: 501, QuestionId: 1, OptionId: null, NumberValue: null, TextValue: 'أبيض لؤلؤي' },
    { OwnerType: 'Component', OwnerId: 501, QuestionId: 2, OptionId: null, NumberValue: null, TextValue: 'لا يوجد' },
    { OwnerType: 'Product', OwnerId: 9, QuestionId: 1, OptionId: null, NumberValue: null, TextValue: 'أبيض لؤلؤي' },
  ];
  DB.components = [
    { ComponentID: 501, ComponentName: 'سرير', ProductID: 42, ComponentKind: 'Piece', LinkedProductId: null },
    { ComponentID: 502, ComponentName: 'دولاب جاهز', ProductID: 42, ComponentKind: 'Product', LinkedProductId: 9 },
  ];
  DB.alternatives = [{ AlternativeID: 77, ProductID: 42 }];
  DB.images = [];
}

function dispatch(text, params) {
  const sqlText = String(text).replace(/\s+/g, ' ');
  if (sqlText.includes("OBJECT_ID('dbo.SpecQuestions')")) {
    return { recordset: [{ QId: 1, AId: 2, LId: 3, OId: 4 }] };
  }
  if (sqlText.includes("OBJECT_ID('dbo.SpecVariableImages')")) {
    return { recordset: [{ ImgId: 9 }] };
  }
  if (sqlText.includes("OBJECT_ID('dbo.ProductFactoryAlternatives')")) {
    return { recordset: [{ AltId: 5, ImgId: 6 }] };
  }
  if (sqlText.includes("COL_LENGTH('dbo.ProductComponents', 'ComponentKind')")) {
    return { recordset: [{ KindLen: 20, LinkLen: 4, NoteLen: 1000 }] };
  }
  if (sqlText.includes('FROM SpecQuestions q')) {
    return { recordset: DB.questions.map((r) => ({ ...r })) };
  }
  if (sqlText.includes('FROM SpecOptions')) {
    return { recordset: DB.options.filter((o) => o.IsActive).map((r) => ({ ...r })) };
  }
  if (sqlText.includes('SELECT DISTINCT QuestionId, TextValue FROM SpecAnswers')) {
    const seen = new Set();
    const rows = [];
    for (const a of DB.answers) {
      if (a.TextValue == null || a.TextValue === '') continue;
      const key = `${a.QuestionId}|${a.TextValue}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({ QuestionId: a.QuestionId, TextValue: a.TextValue });
    }
    return { recordset: rows };
  }
  if (sqlText.includes('SELECT QuestionId, OptionId, NumberValue, TextValue FROM SpecAnswers')) {
    return {
      recordset: DB.answers
        .filter((a) => a.OwnerType === params.ownerType && a.OwnerId === params.ownerId)
        .map((r) => ({ ...r })),
    };
  }
  if (sqlText.includes('UPDATE SpecAnswers SET')) {
    const existing = DB.answers.find(
      (a) => a.OwnerType === params.ownerType && a.OwnerId === params.ownerId && a.QuestionId === params.questionId
    );
    if (existing) {
      existing.OptionId = params.optionId ?? null;
      existing.NumberValue = params.numberValue ?? null;
      existing.TextValue = params.textValue ?? null;
    } else {
      DB.answers.push({
        OwnerType: params.ownerType,
        OwnerId: params.ownerId,
        QuestionId: params.questionId,
        OptionId: params.optionId ?? null,
        NumberValue: params.numberValue ?? null,
        TextValue: params.textValue ?? null,
      });
    }
    return { recordset: [], rowsAffected: [1] };
  }
  if (sqlText.includes('DELETE FROM SpecAnswers')) {
    const inList = sqlText.match(/QuestionId IN \(([\d,]+)\)/);
    const ids = inList ? inList[1].split(',').map(Number) : [];
    DB.answers = DB.answers.filter(
      (a) => !(a.OwnerType === params.ownerType && a.OwnerId === params.ownerId && ids.includes(a.QuestionId))
    );
    return { recordset: [], rowsAffected: [1] };
  }
  if (sqlText.includes('FROM ProductComponents WHERE ComponentID')) {
    const row = DB.components.find((c) => c.ComponentID === params.componentId);
    return { recordset: row ? [{ ...row }] : [] };
  }
  if (sqlText.includes('FROM ProductFactoryAlternatives WHERE AlternativeID')) {
    const row = DB.alternatives.find((a) => a.AlternativeID === params.alternativeId);
    return { recordset: row ? [{ ...row }] : [] };
  }
  if (sqlText.includes('INSERT INTO SpecVariableImages')) {
    const imageId = DB.images.length + 100;
    DB.images.push({
      ImageId: imageId,
      OwnerType: params.ownerType,
      OwnerId: params.ownerId,
      QuestionId: params.questionId,
      ImagePath: params.imagePath,
    });
    return { recordset: [{ ImageId: imageId }] };
  }
  if (sqlText.includes('DELETE FROM SpecVariableImages')) {
    const before = DB.images.length;
    DB.images = DB.images.filter(
      (i) => !(i.ImageId === params.imageId && i.OwnerType === params.ownerType && i.OwnerId === params.ownerId)
    );
    return { recordset: [], rowsAffected: [before - DB.images.length] };
  }
  if (sqlText.includes('SELECT ImageId, QuestionId, ImagePath FROM SpecVariableImages')) {
    return {
      recordset: DB.images
        .filter((i) => i.OwnerType === params.ownerType && i.OwnerId === params.ownerId)
        .map((r) => ({ ...r })),
    };
  }
  throw new Error(`استعلام غير متوقع في الاختبارات: ${sqlText.slice(0, 120)}`);
}

class FakeRequest {
  constructor() {
    this.params = {};
  }
  input(name, type, value) {
    this.params[name] = value !== undefined ? value : type;
    return this;
  }
  async query(text) {
    return dispatch(text, this.params);
  }
}

const fakePool = { request: () => new FakeRequest() };
const fakeSql = {
  Int: makeType('Int'),
  BigInt: makeType('BigInt'),
  NVarChar: makeType('NVarChar'),
  VarChar: makeType('VarChar'),
  Decimal: makeType('Decimal'),
  Float: makeType('Float'),
  Bit: makeType('Bit'),
  DateTime: makeType('DateTime'),
  MAX: 'MAX',
};

const dbPath = require.resolve('../../core/database');
require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  exports: { sql: fakeSql, connectDB: async () => fakePool },
};

const queries = require('./products.queries');

test('الأسئلة القياسية: خيارات نشطة فقط واقتراحات مدمجة بلا «لا يوجد»', async () => {
  resetDB();
  const questions = await queries.getStandardSpecQuestions();
  assert.equal(questions.length, 4);
  const wood = questions.find((q) => q.questionId === 2);
  assert.deepEqual(wood.options.map((o) => o.optionNameAr), ['زان', 'موسكي']);
  assert.equal(wood.listCode, 'WOOD');
  const color = questions.find((q) => q.questionId === 1);
  // اقتراح من إجابة سابقة، وبلا تكرار وبلا «لا يوجد»
  assert.ok(color.suggestions.includes('أبيض لؤلؤي'));
  assert.ok(!color.suggestions.includes('لا يوجد'));
  assert.equal(color.suggestions.filter((s) => s === 'أبيض لؤلؤي').length, 1);
  const length = questions.find((q) => q.questionId === 4);
  assert.equal(length.unitName, 'سم');
  assert.deepEqual(length.options, []);
});

test('حفظ وقراءة الإجابات بأنواعها الثلاثة + خطوة إزالة بلازور', async () => {
  resetDB();
  // إجابة خيار (OptionId + نص) ورقم على المكون 502
  await queries.saveSpecAnswers('Component', 502, [
    { questionId: 2, optionId: 21, numberValue: null, textValue: 'زان' },
    { questionId: 4, optionId: null, numberValue: 190, textValue: null },
  ]);
  let answers = await queries.getSpecAnswers('Component', 502);
  assert.equal(answers.length, 2);
  assert.equal(answers.find((a) => a.questionId === 2).optionId, 21);
  assert.equal(answers.find((a) => a.questionId === 4).numberValue, 190);

  // حفظ جديد بلا سؤال الخشب: صفّه يُحذف (خطوة إزالة بلازور)، والرقم يبقى
  await queries.saveSpecAnswers('Component', 502, [
    { questionId: 1, optionId: null, numberValue: null, textValue: 'لا يوجد' },
  ]);
  answers = await queries.getSpecAnswers('Component', 502);
  assert.equal(answers.find((a) => a.questionId === 2), undefined);
  assert.equal(answers.find((a) => a.questionId === 1).textValue, 'لا يوجد');
  // سؤال الرقم ليس سؤال قائمة — إجابته لا تمسّها خطوة الإزالة
  assert.equal(answers.find((a) => a.questionId === 4).numberValue, 190);
});

test('تحديث إجابة قائمة يبدّل قيمتها دون تكرار الصف', async () => {
  resetDB();
  await queries.saveSpecAnswers('Component', 501, [
    { questionId: 1, optionId: null, numberValue: null, textValue: 'أخضر' },
    { questionId: 2, optionId: 22, numberValue: null, textValue: 'موسكي' },
  ]);
  const answers = await queries.getSpecAnswers('Component', 501);
  assert.equal(answers.filter((a) => a.questionId === 1).length, 1);
  assert.equal(answers.find((a) => a.questionId === 1).textValue, 'أخضر');
});

test('معلومات المالكين: مكون بأنواعه وبديل موجود وغائب', async () => {
  resetDB();
  const piece = await queries.getSpecComponentOwnerInfo(501);
  assert.equal(piece.componentKind, 'Piece');
  assert.equal(piece.componentName, 'سرير');
  const linked = await queries.getSpecComponentOwnerInfo(502);
  assert.equal(linked.componentKind, 'Product');
  assert.equal(await queries.getSpecComponentOwnerInfo(999), null);
  assert.equal((await queries.getSpecAlternativeOwnerInfo(77)).found, true);
  assert.equal((await queries.getSpecAlternativeOwnerInfo(78)).found, false);
});

test('صور المتغيرات: إضافة وقراءة وحذف مقيد بالمالك', async () => {
  resetDB();
  const added = await queries.addSpecVariableImage('Component', 501, 2, 'uploads/variable-images/a.jpg');
  assert.equal(added.supported, true);
  await queries.addSpecVariableImage('Component', 501, 2, 'uploads/variable-images/b.jpg');
  await queries.addSpecVariableImage('Alternative', 77, 2, 'uploads/variable-images/c.jpg');
  let images = await queries.getSpecVariableImages('Component', 501);
  assert.equal(images.length, 2);
  assert.equal(images[0].questionId, 2);
  // حذف بمالك خاطئ لا يمسّ الصورة
  const wrong = await queries.deleteSpecVariableImage('Alternative', 77, added.imageId);
  assert.equal(wrong.removed, false);
  const right = await queries.deleteSpecVariableImage('Component', 501, added.imageId);
  assert.equal(right.removed, true);
  images = await queries.getSpecVariableImages('Component', 501);
  assert.equal(images.length, 1);
});
