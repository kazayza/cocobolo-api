// ═══════════════════════════════════════════════════════════
// إدارة متغيرات المنتج (قوائم المواصفات واختياراتها) — مرآة
// SpecService في بلازور وصفحة Admin/ProductVariables:
// قائمة BEDSIZE مخفية ومحمية، «لا يوجد» ليست اختيارًا،
// إعادة التسمية تحدّث إجابات المنتجات، والحذف يعطّل
// المستخدم بدل مسحه حتى لا تضيع القيم المحفوظة.
// ═══════════════════════════════════════════════════════════
const crypto = require('crypto');
const { sql, connectDB } = require('../../core/database');

function badRequest(message) {
  const err = new Error(message);
  err.statusCode = 400;
  return err;
}

function isNone(value) {
  if (!String(value || '').trim()) return false;
  return String(value).replace(/\s+/g, '').toLowerCase() === 'لايوجد';
}

function cleanName(nameAr, label) {
  const name = String(nameAr || '').trim();
  if (!name) throw badRequest(`${label} مطلوب.`);
  if (name.length > 100) throw badRequest(`${label} أطول من اللازم.`);
  return name;
}

async function getListsWithOptions() {
  const pool = await connectDB();
  const lists = await pool.request().query(`
    SELECT ListId, ListCode, ListNameAr, IsActive
    FROM SpecLists
    WHERE IsActive = 1 AND ListCode <> N'BEDSIZE'
    ORDER BY ListNameAr
  `);
  const options = await pool.request().query(`
    SELECT OptionId, ListId, OptionNameAr, SortOrder, IsActive
    FROM SpecOptions
    WHERE IsActive = 1
    ORDER BY SortOrder, OptionNameAr
  `);
  const byList = new Map();
  for (const option of options.recordset) {
    if (!byList.has(option.ListId)) byList.set(option.ListId, []);
    byList.get(option.ListId).push(option);
  }
  return lists.recordset.map((list) => ({
    ...list,
    Options: byList.get(list.ListId) || [],
    OptionsCount: (byList.get(list.ListId) || []).length,
  }));
}

async function addList(nameAr) {
  const name = cleanName(nameAr, 'اسم نوع المتغير');
  const pool = await connectDB();
  const exists = await pool.request()
    .input('name', sql.NVarChar(100), name)
    .query('SELECT COUNT(*) AS C FROM SpecLists WHERE ListNameAr = @name AND IsActive = 1');
  if (exists.recordset[0].C > 0) throw badRequest('النوع موجود بالفعل.');
  const code = `U${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const inserted = await pool.request()
    .input('code', sql.NVarChar(30), code)
    .input('name', sql.NVarChar(100), name)
    .query(`
      INSERT INTO SpecLists (ListCode, ListNameAr, IsActive)
      OUTPUT INSERTED.ListId
      VALUES (@code, @name, 1)
    `);
  const listId = inserted.recordset[0].ListId;
  // سؤال قياسي مرافق كما في AddListAsync ببلازور.
  await pool.request()
    .input('name', sql.NVarChar(100), name)
    .input('listId', sql.Int, listId)
    .query(`
      INSERT INTO SpecQuestions
        (ProductGroupId, QuestionNameAr, DataType, ListId, SortOrder, IsActive)
      VALUES (0, @name, N'Text', @listId, 60, 1)
    `);
  return { id: listId, message: 'تمت إضافة نوع المتغير.' };
}

async function renameList(listId, nameAr) {
  const name = cleanName(nameAr, 'اسم نوع المتغير');
  const pool = await connectDB();
  const found = await pool.request()
    .input('id', sql.Int, listId)
    .query('SELECT ListId, ListCode FROM SpecLists WHERE ListId = @id AND IsActive = 1');
  const list = found.recordset[0];
  if (!list) throw badRequest('نوع المتغير غير موجود.');
  if (list.ListCode === 'BEDSIZE') throw badRequest('تسمية المقاس ليست من المتغيرات الظاهرة.');
  const dup = await pool.request()
    .input('id', sql.Int, listId)
    .input('name', sql.NVarChar(100), name)
    .query(`SELECT COUNT(*) AS C FROM SpecLists
            WHERE ListId <> @id AND IsActive = 1 AND ListNameAr = @name`);
  if (dup.recordset[0].C > 0) throw badRequest('النوع موجود بالفعل.');
  await pool.request()
    .input('id', sql.Int, listId)
    .input('name', sql.NVarChar(100), name)
    .query('UPDATE SpecLists SET ListNameAr = @name WHERE ListId = @id');
  await pool.request()
    .input('id', sql.Int, listId)
    .input('name', sql.NVarChar(100), name)
    .query(`UPDATE SpecQuestions SET QuestionNameAr = @name
            WHERE ListId = @id AND ProductGroupId = 0`);
  return { message: 'تم تعديل اسم النوع.' };
}

async function removeList(listId) {
  const pool = await connectDB();
  const found = await pool.request()
    .input('id', sql.Int, listId)
    .query('SELECT ListId, ListCode FROM SpecLists WHERE ListId = @id AND IsActive = 1');
  const list = found.recordset[0];
  if (!list) throw badRequest('نوع المتغير غير موجود.');
  if (list.ListCode === 'BEDSIZE') throw badRequest('تسمية المقاس ليست من المتغيرات الظاهرة.');
  // إجابة حقيقية = رقم، أو نص غير «لا يوجد»، أو اختيار مرتبط.
  const used = await pool.request()
    .input('id', sql.Int, listId)
    .query(`
      SELECT COUNT(*) AS C
      FROM SpecAnswers a
      INNER JOIN SpecQuestions q ON q.QuestionId = a.QuestionId
      WHERE q.ListId = @id
        AND (a.NumberValue IS NOT NULL
          OR a.OptionId IS NOT NULL
          OR (NULLIF(LTRIM(RTRIM(ISNULL(a.TextValue, N''))), N'') IS NOT NULL
              AND REPLACE(a.TextValue, N' ', N'') <> N'لايوجد'))
    `);
  if (used.recordset[0].C > 0) {
    throw badRequest('النوع مستخدم في منتجات بقيمة حقيقية. عدّل القيمة أو اكتب لا يوجد قبل المسح.');
  }
  await pool.request()
    .input('id', sql.Int, listId)
    .query('UPDATE SpecLists SET IsActive = 0 WHERE ListId = @id');
  await pool.request()
    .input('id', sql.Int, listId)
    .query('UPDATE SpecQuestions SET IsActive = 0 WHERE ListId = @id');
  await pool.request()
    .input('id', sql.Int, listId)
    .query('UPDATE SpecOptions SET IsActive = 0 WHERE ListId = @id AND IsActive = 1');
  return { message: 'تم مسح النوع.' };
}

async function addOption(listId, nameAr) {
  const name = cleanName(nameAr, 'اسم الاختيار');
  if (isNone(name)) throw badRequest('لا يوجد إجابة على المنتج، وليست اختيارًا في القائمة.');
  const pool = await connectDB();
  const existing = await pool.request()
    .input('listId', sql.Int, listId)
    .input('name', sql.NVarChar(100), name)
    .query(`SELECT OptionId, IsActive FROM SpecOptions
            WHERE ListId = @listId AND OptionNameAr = @name`);
  const row = existing.recordset[0];
  if (row) {
    if (row.IsActive) throw badRequest('الاختيار موجود بالفعل.');
    await pool.request()
      .input('id', sql.Int, row.OptionId)
      .query('UPDATE SpecOptions SET IsActive = 1 WHERE OptionId = @id');
    return { id: row.OptionId, message: 'تمت إضافة الاختيار.' };
  }
  const inserted = await pool.request()
    .input('listId', sql.Int, listId)
    .input('name', sql.NVarChar(100), name)
    .query(`
      INSERT INTO SpecOptions (ListId, OptionNameAr, SortOrder, IsActive)
      OUTPUT INSERTED.OptionId
      VALUES (@listId, @name, 0, 1)
    `);
  return { id: inserted.recordset[0].OptionId, message: 'تمت إضافة الاختيار.' };
}

async function renameOption(optionId, nameAr) {
  const name = cleanName(nameAr, 'اسم الاختيار');
  if (isNone(name)) throw badRequest('لا يوجد إجابة على المنتج، وليست اختيارًا في القائمة.');
  const pool = await connectDB();
  const found = await pool.request()
    .input('id', sql.Int, optionId)
    .query('SELECT OptionId, ListId FROM SpecOptions WHERE OptionId = @id');
  const option = found.recordset[0];
  if (!option) throw badRequest('الاختيار غير موجود.');
  const dup = await pool.request()
    .input('listId', sql.Int, option.ListId)
    .input('id', sql.Int, optionId)
    .input('name', sql.NVarChar(100), name)
    .query(`SELECT COUNT(*) AS C FROM SpecOptions
            WHERE ListId = @listId AND OptionId <> @id
              AND OptionNameAr = @name AND IsActive = 1`);
  if (dup.recordset[0].C > 0) throw badRequest('الاختيار موجود بالفعل.');
  const answers = await pool.request()
    .input('id', sql.Int, optionId)
    .query('SELECT COUNT(*) AS C FROM SpecAnswers WHERE OptionId = @id');
  await pool.request()
    .input('id', sql.Int, optionId)
    .input('name', sql.NVarChar(100), name)
    .query('UPDATE SpecOptions SET OptionNameAr = @name WHERE OptionId = @id');
  await pool.request()
    .input('id', sql.Int, optionId)
    .input('name', sql.NVarChar(300), name)
    .query('UPDATE SpecAnswers SET TextValue = @name WHERE OptionId = @id');
  return {
    message: answers.recordset[0].C === 0
      ? 'تم تعديل الاختيار.'
      : 'تم تعديل الاختيار، والمنتجات المرتبطة اتحدثت.',
  };
}

async function removeOption(optionId) {
  const pool = await connectDB();
  const found = await pool.request()
    .input('id', sql.Int, optionId)
    .query('SELECT OptionId, ListId, OptionNameAr FROM SpecOptions WHERE OptionId = @id');
  const option = found.recordset[0];
  if (!option) throw badRequest('الاختيار غير موجود.');
  const used = await pool.request()
    .input('id', sql.Int, optionId)
    .input('listId', sql.Int, option.ListId)
    .input('name', sql.NVarChar(100), option.OptionNameAr)
    .query(`
      SELECT
        (SELECT COUNT(*) FROM SpecAnswers WHERE OptionId = @id) AS Linked,
        (SELECT COUNT(*) FROM SpecAnswers a
         INNER JOIN SpecQuestions q ON q.QuestionId = a.QuestionId
         WHERE q.ListId = @listId AND a.TextValue = @name) AS Named
    `);
  const { Linked, Named } = used.recordset[0];
  if (!Linked && !Named) {
    await pool.request()
      .input('id', sql.Int, optionId)
      .query('DELETE FROM SpecOptions WHERE OptionId = @id');
    return { message: 'تم مسح الاختيار.' };
  }
  await pool.request()
    .input('id', sql.Int, optionId)
    .query('UPDATE SpecOptions SET IsActive = 0 WHERE OptionId = @id');
  await pool.request()
    .input('id', sql.Int, optionId)
    .input('name', sql.NVarChar(300), option.OptionNameAr)
    .query(`
      UPDATE SpecAnswers
      SET TextValue = CASE
            WHEN NULLIF(LTRIM(RTRIM(ISNULL(TextValue, N''))), N'') IS NULL
            THEN @name ELSE TextValue END,
          OptionId = NULL
      WHERE OptionId = @id
    `);
  return { message: 'الاختيار مستخدم. اتشال من القائمة الجديدة، والنص المحفوظ على المنتجات فضل.' };
}

module.exports = {
  isNone,
  getListsWithOptions,
  addList,
  renameList,
  removeList,
  addOption,
  renameOption,
  removeOption,
};
