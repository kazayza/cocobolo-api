const { sql, connectDB } = require('../../core/database');
const { normSql, likePattern } = require('../../shared/arabic-search');
const factoryCost = require('./factory-cost.sheet');
const alternatives = require('./factory-alternatives');
const workflow = require('./pricing-workflow');
const specVars = require('./spec-variables');

// عمود IsWebsite أُضيف لقاعدة البيانات بسكربت مستقل (بلازور
// Database/Add_ProductWebsite.sql) وقد لا يكون موجودًا في كل البيئات —
// نتحقق مرة واحدة ونحتفظ بالنتيجة طوال عمر العملية (نفس حذر وحدة التسعير).
let _isWebsiteColumnPromise = null;
function hasIsWebsiteColumn(pool) {
  if (!_isWebsiteColumnPromise) {
    _isWebsiteColumnPromise = pool
      .request()
      .query(
        "SELECT COL_LENGTH('dbo.Products', 'IsWebsite') AS ColLen"
      )
      .then((result) => (result.recordset[0]?.ColLen ?? null) != null)
      .catch(() => false);
  }
  return _isWebsiteColumnPromise;
}

// أعمدة ربط المكونات (ComponentKind / LinkedProductId / SpecNote) أضيفت
// بسكربت ربط المكونات في بلازور وقد لا توجد في كل البيئات — دفاعي
let _componentLinkColumnsPromise = null;
function hasComponentLinkColumns(pool) {
  if (!_componentLinkColumnsPromise) {
    _componentLinkColumnsPromise = pool
      .request()
      .query(
        "SELECT COL_LENGTH('dbo.ProductComponents', 'ComponentKind') AS KindLen, COL_LENGTH('dbo.ProductComponents', 'LinkedProductId') AS LinkLen, COL_LENGTH('dbo.ProductComponents', 'SpecNote') AS NoteLen"
      )
      .then((result) => {
        const row = result.recordset[0] || {};
        return row.KindLen != null && row.LinkLen != null && row.NoteLen != null;
      })
      .catch(() => false);
  }
  return _componentLinkColumnsPromise;
}

// عمود IsPrimary في صور المنتج (شارة «الصورة الرئيسية») — دفاعي
let _imagePrimaryColumnPromise = null;
function hasImagePrimaryColumn(pool) {
  if (!_imagePrimaryColumnPromise) {
    _imagePrimaryColumnPromise = pool
      .request()
      .query("SELECT COL_LENGTH('dbo.ProductImages', 'IsPrimary') AS ColLen")
      .then((result) => (result.recordset[0]?.ColLen ?? null) != null)
      .catch(() => false);
  }
  return _imagePrimaryColumnPromise;
}

// جدولا بدائل المصنع (قائمان في قاعدة بلازور) — دفاعي عند غيابهما
let _alternativesTablesPromise = null;
function hasAlternativesTables(pool) {
  if (!_alternativesTablesPromise) {
    _alternativesTablesPromise = pool
      .request()
      .query(
        "SELECT OBJECT_ID('dbo.ProductFactoryAlternatives') AS AltId, OBJECT_ID('dbo.ProductFactoryAlternativeImages') AS ImgId"
      )
      .then((result) => {
        const row = result.recordset[0] || {};
        return row.AltId != null && row.ImgId != null;
      })
      .catch(() => false);
  }
  return _alternativesTablesPromise;
}

// جلب مجموعات المنتجات
async function getProductGroups() {
  const pool = await connectDB();
  const result = await pool.request()
    .query('SELECT ProductGroupID, GroupName FROM ProductGroups ORDER BY GroupName');
  return result.recordset;
}

// جلب كل المنتجات مع الفلترة (بحث + مجموعة + حالة + ملكية + مسعرة/غير مسعرة + فرع + مخزن + رصيد)
async function getAllProducts(search = '', groupId = null, statusId = null, ownership = 'all', priced = 'all', branchId = null, warehouseId = null) {
  const pool = await connectDB();

    let query = `
    SELECT 
      p.ProductID,
      p.ProductName,
      p.ProductDescription,
      p.PricingType,
      p.Customer,
      p.PricingStatusID,
      ps.StatusName AS PricingStatusName,
      p.SuggestedSalePrice,
      p.SuggestedSalePriceCClass,
      p.SuggestedSalePriceElite,
      p.PurchasePrice,
      p.PurchasePriceCClass,
      p.PurchasePriceElite,
      p.QTY,
      p.Period,
      p.PdfPath,
      CASE WHEN p.PdfPath IS NOT NULL AND p.PdfPath <> '' THEN 1 ELSE 0 END AS HasOldPdf,
      pg.ProductGroupID,
      pg.GroupName,
      pa.PartyName AS CustomerName,
      (
        SELECT TOP 1 ProductImagesID
        FROM ProductImages
        WHERE ProductID = p.ProductID
        ORDER BY ProductImagesID
      ) AS MainImageId,
      -- ✅ رصيد المخزون الإجمالي أو حسب الفرع/المخزن (مطابق بلازور ProductService.GetProductsAsync)
      ISNULL((
        SELECT SUM(sl.Quantity)
        FROM StockLevels sl
        INNER JOIN Warehouses w ON sl.WarehouseID = w.WarehouseID
        WHERE sl.ProductID = p.ProductID
          ${warehouseId ? `AND sl.WarehouseID = @warehouseId` : ''}
          ${!warehouseId && branchId ? `AND w.BranchID = @branchId` : ''}
      ), 0) AS StockQuantity,
      p.CreatedAt,
      -- ✅ تاريخ أول تسعير من المصنع
      (
        SELECT MIN(ph.ChangedAt)
        FROM PriceHistory ph
        WHERE ph.ProductID = p.ProductID
      ) AS FactoryPricedAt
    FROM Products p
    INNER JOIN ProductGroups pg ON p.ProductGroupID = pg.ProductGroupID
    LEFT JOIN Parties pa ON p.Customer = pa.PartyID
    LEFT JOIN ProductPricingStatus ps ON p.PricingStatusID = ps.PricingStatusID
    WHERE 1=1
  `;

  const request = pool.request();

  // فلتر البحث
  if (search && search.trim() !== '') {
    query += ` AND (${normSql('p.ProductName')} LIKE @search OR ${normSql('pa.PartyName')} LIKE @search OR CAST(p.ProductID AS NVARCHAR) LIKE @search)`;
    request.input('search', sql.NVarChar, likePattern(search));
  }

  // فلتر المجموعة
  if (groupId && groupId !== '' && groupId !== '0') {
    query += ` AND p.ProductGroupID = @groupId`;
    request.input('groupId', sql.Int, groupId);
  }

  // فلتر الحالة (PricingStatusID)
  if (statusId && statusId !== '' && statusId !== '0') {
    query += ` AND p.PricingStatusID = @statusId`;
    request.input('statusId', sql.Int, parseInt(statusId, 10));
  }

  // فلتر الملكية: showroom = من غير عميل / linked = مرتبطة بعميل
  if (ownership === 'showroom') {
    query += ` AND p.Customer IS NULL`;
  } else if (ownership === 'linked') {
    query += ` AND p.Customer IS NOT NULL`;
  }

  // فلتر المسعرة/غير المسعرة
  if (priced === 'priced') {
    query += ` AND (p.SuggestedSalePrice IS NOT NULL OR p.SuggestedSalePriceCClass IS NOT NULL OR p.SuggestedSalePriceElite IS NOT NULL)`;
  } else if (priced === 'unpriced') {
    query += ` AND p.SuggestedSalePrice IS NULL AND p.SuggestedSalePriceCClass IS NULL AND p.SuggestedSalePriceElite IS NULL`;
  }

  // ✅ فلتر الفرع والمخزن - مطابق بلازور
  if (warehouseId && warehouseId !== '' && warehouseId !== '0') {
    request.input('warehouseId', sql.Int, parseInt(warehouseId, 10));
  }
  if (branchId && branchId !== '' && branchId !== '0') {
    request.input('branchId', sql.Int, parseInt(branchId, 10));
  }

  query += ` ORDER BY p.ProductID DESC`;

  const result = await request.query(query);

  let recordset = result.recordset;

  // ✅ لو فيه فلتر فرع أو مخزن → اعرض فقط المنتجات اللي لها رصيد >0 (مطابق بلازور)
  if ((branchId && branchId !== '' && branchId !== '0') || (warehouseId && warehouseId !== '' && warehouseId !== '0')) {
    recordset = recordset.filter(p => (p.StockQuantity || 0) > 0);
  }

  // ✅ نرجّع الـ recordset زي ما هو، من غير ما نحول أي صور
  return recordset;
}

// جلب منتج بالـ ID
async function getProductById(id) {
  const pool = await connectDB();

  // اسم حالة التسعير + الرصيد الفعلي من المخزون (نفس تعريف قائمة
  // المنتجات) + IsWebsite عند غياب عموده من القاعدة
  const websiteSelect = (await hasIsWebsiteColumn(pool))
    ? ''
    : ', CAST(0 AS bit) AS IsWebsite';

  // جلب بيانات المنتج
  const productResult = await pool.request()
    .input('id', sql.Int, id)
    .query(`
      SELECT p.*, pg.GroupName, pa.PartyName AS CustomerName,
        ps.StatusName AS PricingStatusName,
        ISNULL((
          SELECT SUM(sl.Quantity)
          FROM StockLevels sl
          WHERE sl.ProductID = p.ProductID
        ), 0) AS StockQuantity
        ${websiteSelect}
      FROM Products p
      INNER JOIN ProductGroups pg ON p.ProductGroupID = pg.ProductGroupID
      LEFT JOIN Parties pa ON p.Customer = pa.PartyID
      LEFT JOIN ProductPricingStatus ps ON p.PricingStatusID = ps.PricingStatusID
      WHERE p.ProductID = @id
    `);

  if (productResult.recordset.length === 0) {
    return null;
  }

  // جلب صور المنتج — IsPrimary (شارة «الصورة الرئيسية» في بلازور) دفاعي:
  // إن وُجد العمود تُرتَّب الرئيسية أولًا وتُعلَّم، وإلا السلوك القديم
  const imagePrimary = await hasImagePrimaryColumn(pool);
  const imagesResult = await pool.request()
    .input('id', sql.Int, id)
    .query(`
      SELECT ProductImagesID, ImageNote, ImagePath, CAST(ImageProduct AS VARBINARY(MAX)) AS ImageProduct
      ${imagePrimary ? ', IsPrimary' : ''}
      FROM ProductImages WHERE ProductID = @id
      ${imagePrimary ? 'ORDER BY IsPrimary DESC, ProductImagesID' : 'ORDER BY ProductImagesID'}
    `);

  // جلب مكونات المنتج — أعمدة النوع والربط والملحوظة (ComponentKind /
  // LinkedProductId / SpecNote في نموذج بلازور) دفاعية كما في بلازور:
  // الشاشة تعمل بدونها لكن النوع لا يُحفَظ حتى تُنشأ الأعمدة
  const compLink = await hasComponentLinkColumns(pool);
  const componentsResult = await pool.request()
    .input('id', sql.Int, id)
    .query(compLink
      ? `SELECT c.ComponentID, c.ComponentName, c.Quantity,
                c.ComponentKind, c.LinkedProductId, c.SpecNote,
                lp.ProductName AS LinkedProductName
         FROM ProductComponents c
         LEFT JOIN Products lp ON lp.ProductID = c.LinkedProductId
         WHERE c.ProductID = @id
         ORDER BY c.ComponentID`
      : 'SELECT ComponentID, ComponentName, Quantity FROM ProductComponents WHERE ProductID = @id');

  // صور المكونات (رسم 2D / تصميم تصنيع / صورة نهائية) — جدول بلازور
  // الاختياري ComponentImages؛ غيابه يعني قوائم فارغة فقط
  const componentImages = await getComponentImagesByProduct(
    pool,
    componentsResult.recordset.map((c) => c.ComponentID)
  );

  return {
    ...productResult.recordset[0],
    images: imagesResult.recordset.map(img => ({
      id: img.ProductImagesID,
      note: img.ImageNote,
      imagePath: img.ImagePath || null,
      isPrimary: imagePrimary ? Boolean(img.IsPrimary) : false,
      image: img.ImageProduct ? Buffer.from(img.ImageProduct).toString('base64') : null
    })),
    components: componentsResult.recordset.map(comp => ({
      ...comp,
      ComponentKind: comp.ComponentKind ?? null,
      LinkedProductId: comp.LinkedProductId ?? null,
      LinkedProductName: comp.LinkedProductName ?? null,
      SpecNote: comp.SpecNote ?? null,
      images: componentImages.get(comp.ComponentID) || [],
    }))
  };
}

// إضافة منتج جديد
async function createProduct(productData) {
  const pool = await connectDB();
  const withWebsite = await hasIsWebsiteColumn(pool);
  const request = pool.request()
    .input('productName', sql.NVarChar(100), productData.productName)
    .input('productDescription', sql.NVarChar(150), productData.productDescription || '')
    .input('manufacturingDescription', sql.NVarChar(sql.MAX), productData.manufacturingDescription)
    .input('productGroupId', sql.Int, productData.productGroupId)
    .input('customerId', sql.Int, productData.customerId || null)
    .input('purchasePrice', sql.Decimal(18, 2), productData.purchasePrice || 0)
    .input('suggestedSalePrice', sql.Decimal(18, 2), productData.suggestedSalePrice || 0)
    .input('purchasePriceCClass', sql.Decimal(18, 2), productData.purchasePriceCClass || 0)
    .input('suggestedSalePriceCClass', sql.Decimal(18, 2), productData.suggestedSalePriceCClass || 0)
    .input('purchasePriceElite', sql.Decimal(18, 2), productData.purchasePriceElite || 0)          // ✅
    .input('suggestedSalePriceElite', sql.Decimal(18, 2), productData.suggestedSalePriceElite || 0)// ✅
    .input('pricingType', sql.NVarChar(50), productData.pricingType)
    .input('qty', sql.Int, productData.qty || 1)
    .input('period', sql.Int, productData.period || 0)
    .input('createdBy', sql.NVarChar(100), productData.createdBy);
  if (withWebsite) {
    request.input('isWebsite', sql.Bit, productData.isWebsite ? 1 : 0);
  }
  const result = await request
    .query(`
      INSERT INTO Products (
        ProductName, ProductDescription, ManufacturingDescription,
        ProductGroupID, Customer, PurchasePrice, SuggestedSalePrice,
        PurchasePriceCClass, SuggestedSalePriceCClass,
        PurchasePriceElite, SuggestedSalePriceElite,                -- ✅
        PricingType, QTY, Period, CreatedBy, CreatedAt
        ${withWebsite ? ', IsWebsite' : ''}
      )
      OUTPUT INSERTED.ProductID
      VALUES (
        @productName, @productDescription, @manufacturingDescription,
        @productGroupId, @customerId, @purchasePrice, @suggestedSalePrice,
        @purchasePriceCClass, @suggestedSalePriceCClass,
        @purchasePriceElite, @suggestedSalePriceElite,              -- ✅
        @pricingType, @qty, @period, @createdBy, GETDATE()
        ${withWebsite ? ', @isWebsite' : ''}
      )
    `);
  return result.recordset[0].ProductID;
}

// تعديل منتج
// أعمدة الأسعار الستة تُكتب فقط إذا وُجد مفتاحها في البيانات الواردة:
// المتحكم يحذف حقول الأسعار ممن لا يملك تحريرها بالدور (مرآة بلازور حيث
// الحقول المخفية لا تُكتب أصلًا)، فغياب المفتاح يعني «اترك القيمة كما هي»
// لا «صفّرها» — وهذا ما يحمي التكلفة من المسح عند تعديل مبيعات لاسم منتج.
const PRICE_FIELD_MAP = [
  ['purchasePrice', 'PurchasePrice'],
  ['suggestedSalePrice', 'SuggestedSalePrice'],
  ['purchasePriceCClass', 'PurchasePriceCClass'],
  ['suggestedSalePriceCClass', 'SuggestedSalePriceCClass'],
  ['purchasePriceElite', 'PurchasePriceElite'],
  ['suggestedSalePriceElite', 'SuggestedSalePriceElite'],
];

async function updateProduct(id, productData) {
  const pool = await connectDB();
  const withWebsite = await hasIsWebsiteColumn(pool);
  const request = pool.request()
    .input('id', sql.Int, id)
    .input('productName', sql.NVarChar(100), productData.productName)
    .input('productDescription', sql.NVarChar(150), productData.productDescription || '')
    .input('manufacturingDescription', sql.NVarChar(sql.MAX), productData.manufacturingDescription)
    .input('productGroupId', sql.Int, productData.productGroupId)
    .input('customerId', sql.Int, productData.customerId || null)
    .input('pricingType', sql.NVarChar(50), productData.pricingType)
    .input('qty', sql.Int, productData.qty || 1)
    .input('period', sql.Int, productData.period || 0);

  const setClauses = [
    'ProductName = @productName',
    'ProductDescription = @productDescription',
    'ManufacturingDescription = @manufacturingDescription',
    'ProductGroupID = @productGroupId',
    'Customer = @customerId',
    'PricingType = @pricingType',
    'QTY = @qty',
    'Period = @period',
  ];

  for (const [key, column] of PRICE_FIELD_MAP) {
    if (Object.prototype.hasOwnProperty.call(productData, key)) {
      request.input(key, sql.Decimal(18, 2), productData[key] || 0);
      setClauses.push(`${column} = @${key}`);
    }
  }

  if (withWebsite &&
      Object.prototype.hasOwnProperty.call(productData, 'isWebsite')) {
    request.input('isWebsite', sql.Bit, productData.isWebsite ? 1 : 0);
    setClauses.push('IsWebsite = @isWebsite');
  }

  await request.query(`
      UPDATE Products SET
        ${setClauses.join(',\n        ')}
      WHERE ProductID = @id
    `);
  return true;
}

// هل ستكون هذه أول صورة للمنتج؟ بلازور يجعل أول صورة رئيسية
// تلقائيًا (ProductForm.UploadImage: IsPrimary = isFirstImage)
async function isFirstProductImage(pool, productId) {
  const result = await pool.request()
    .input('productId', sql.Int, productId)
    .query('SELECT COUNT(*) AS Cnt FROM ProductImages WHERE ProductID = @productId');
  return (result.recordset[0]?.Cnt ?? 0) === 0;
}

// إضافة صورة للمنتج
async function addProductImage(productId, imageBase64, imageNote) {
  const pool = await connectDB();
  const imageBuffer = Buffer.from(imageBase64, 'base64');
  const primaryCol = await hasImagePrimaryColumn(pool);
  const request = pool.request()
    .input('productId', sql.Int, productId)
    .input('imageProduct', sql.VarBinary(sql.MAX), imageBuffer)
    .input('imageNote', sql.NVarChar(255), imageNote || '');
  if (primaryCol) {
    request.input('isPrimary', sql.Bit, (await isFirstProductImage(pool, productId)) ? 1 : 0);
    await request.query(`
      INSERT INTO ProductImages (ProductID, ImageProduct, ImagePath, ImageNote, CreatedAt, IsPrimary)
      VALUES (@productId, @imageProduct, '', @imageNote, GETDATE(), @isPrimary)
    `);
  } else {
    await request.query(`
      INSERT INTO ProductImages (ProductID, ImageProduct, ImagePath, ImageNote, CreatedAt)
      VALUES (@productId, @imageProduct, '', @imageNote, GETDATE())
    `);
  }
  return true;
}

// إضافة صورة بالمسار (زي بلازور — ملف على القرص + ImagePath)
async function addProductImageByPath(productId, imagePath, imageNote) {
  const pool = await connectDB();
  const primaryCol = await hasImagePrimaryColumn(pool);
  const request = pool.request()
    .input('productId', sql.Int, productId)
    .input('imagePath', sql.NVarChar(500), imagePath)
    .input('imageNote', sql.NVarChar(255), imageNote || '');
  if (primaryCol) {
    request.input('isPrimary', sql.Bit, (await isFirstProductImage(pool, productId)) ? 1 : 0);
    await request.query(`
      INSERT INTO ProductImages (ProductID, ImageProduct, ImagePath, ImageNote, CreatedAt, IsPrimary)
      VALUES (@productId, NULL, @imagePath, @imageNote, GETDATE(), @isPrimary)
    `);
  } else {
    await request.query(`
      INSERT INTO ProductImages (ProductID, ImageProduct, ImagePath, ImageNote, CreatedAt)
      VALUES (@productId, NULL, @imagePath, @imageNote, GETDATE())
    `);
  }
  return true;
}

// حذف صورة
async function deleteProductImage(imageId) {
  const pool = await connectDB();
  await pool.request()
    .input('id', sql.Int, imageId)
    .query('DELETE FROM ProductImages WHERE ProductImagesID = @id');
  return true;
}

// حفظ مكونات المنتج — بنوعي بلازور (قطعة تُسجَّل هنا / منتج موجود مرتبط)
// مع الملاحظة؛ أعمدة النوع والربط تُكتب فقط إن وُجدت (دفاعي).
// الحفظ يحافظ على معرّفات المكونات القائمة (تحديث في المكان كما تفعل
// كيانات بلازور المتعقبة) لأن صور المكونات ترتبط بالمعرّف — الحذف
// وإعادة الإدراج كانا سيقطعان روابط الصور عند كل حفظ.
// يرجع المكونات المحفوظة بمعرّفاتها النهائية.
async function saveProductComponents(productId, components, createdBy) {
  const pool = await connectDB();
  const compLink = await hasComponentLinkColumns(pool);

  const existingResult = await pool.request()
    .input('productId', sql.Int, productId)
    .query('SELECT ComponentID FROM ProductComponents WHERE ProductID = @productId');
  const existingIds = new Set(existingResult.recordset.map((r) => r.ComponentID));
  const keptIds = new Set();
  const saved = [];

  for (const comp of components) {
    const kind = compLink
      ? (comp.componentKind === 'Product' && comp.linkedProductId
          ? 'Product'
          : comp.componentKind === 'Material'
            ? 'Material'
            : 'Piece')
      : null;
    const existingId =
      comp.componentId && existingIds.has(comp.componentId) ? comp.componentId : null;

    if (existingId) {
      const request = pool.request()
        .input('componentId', sql.Int, existingId)
        .input('componentName', sql.NVarChar(100), comp.componentName)
        .input('quantity', sql.Int, comp.quantity);
      if (compLink) {
        request
          .input('componentKind', sql.NVarChar(20), kind)
          .input('linkedProductId', sql.Int, kind === 'Product' ? comp.linkedProductId : null)
          .input('specNote', sql.NVarChar(1000), comp.specNote || null);
        await request.query(`
          UPDATE ProductComponents SET ComponentName = @componentName, Quantity = @quantity,
            ComponentKind = @componentKind, LinkedProductId = @linkedProductId, SpecNote = @specNote
          WHERE ComponentID = @componentId
        `);
      } else {
        await request.query(`
          UPDATE ProductComponents SET ComponentName = @componentName, Quantity = @quantity
          WHERE ComponentID = @componentId
        `);
      }
      keptIds.add(existingId);
      saved.push({ ...comp, componentId: existingId, componentKind: kind });
    } else {
      const request = pool.request()
        .input('productId', sql.Int, productId)
        .input('componentName', sql.NVarChar(100), comp.componentName)
        .input('quantity', sql.Int, comp.quantity)
        .input('createdBy', sql.NVarChar(100), createdBy);
      let result;
      if (compLink) {
        request
          .input('componentKind', sql.NVarChar(20), kind)
          .input('linkedProductId', sql.Int, kind === 'Product' ? comp.linkedProductId : null)
          .input('specNote', sql.NVarChar(1000), comp.specNote || null);
        result = await request.query(`
          INSERT INTO ProductComponents (ProductID, ComponentName, Quantity, CreatedBy, CreatedAt, ComponentKind, LinkedProductId, SpecNote)
          OUTPUT INSERTED.ComponentID
          VALUES (@productId, @componentName, @quantity, @createdBy, GETDATE(), @componentKind, @linkedProductId, @specNote)
        `);
      } else {
        result = await request.query(`
          INSERT INTO ProductComponents (ProductID, ComponentName, Quantity, CreatedBy, CreatedAt)
          OUTPUT INSERTED.ComponentID
          VALUES (@productId, @componentName, @quantity, @createdBy, GETDATE())
        `);
      }
      const newId = result.recordset[0].ComponentID;
      keptIds.add(newId);
      saved.push({ ...comp, componentId: newId, componentKind: kind });
    }
  }

  // حذف ما لم يعد موجودًا في القائمة (وصوره تابعًا إن وُجد جدولها)
  const removedIds = [...existingIds].filter((id) => !keptIds.has(id));
  if (removedIds.length > 0) {
    if (await hasComponentImagesTable(pool)) {
      await pool.request().query(
        `DELETE FROM ComponentImages WHERE ComponentId IN (${removedIds.join(',')})`
      );
    }
    await pool.request().query(
      `DELETE FROM ProductComponents WHERE ComponentID IN (${removedIds.join(',')})`
    );
  }
  return saved;
}

// جدول صور المكونات (ComponentImages) — أنشأه سكربت بلازور الاختياري،
// وبلازور نفسه يتحقق من وجوده قبل أي قراءة/كتابة — دفاعي بالمثل
let _componentImagesTablePromise = null;
function hasComponentImagesTable(pool) {
  if (!_componentImagesTablePromise) {
    _componentImagesTablePromise = pool
      .request()
      .query("SELECT OBJECT_ID('dbo.ComponentImages') AS ObjId")
      .then((result) => (result.recordset[0]?.ObjId ?? null) != null)
      .catch(() => false);
  }
  return _componentImagesTablePromise;
}

// صور مكونات منتج مجمّعة برقم المكون
async function getComponentImagesByProduct(pool, componentIds) {
  const byComponent = new Map();
  if (componentIds.length === 0) return byComponent;
  if (!(await hasComponentImagesTable(pool))) return byComponent;
  const result = await pool.request().query(`
    SELECT ComponentImageId, ComponentId, ImagePath, ImageKind, CreatedAt
    FROM ComponentImages
    WHERE ComponentId IN (${componentIds.join(',')})
    ORDER BY ComponentImageId
  `);
  for (const row of result.recordset) {
    const list = byComponent.get(row.ComponentId) || [];
    list.push({
      imageId: row.ComponentImageId,
      imagePath: row.ImagePath,
      kind: row.ImageKind || 'Final',
      createdAt: row.CreatedAt ?? null,
    });
    byComponent.set(row.ComponentId, list);
  }
  return byComponent;
}

async function addComponentImage(componentId, imagePath, kind) {
  const pool = await connectDB();
  if (!(await hasComponentImagesTable(pool))) return { supported: false };
  const safeKind = ['Drawing', 'Manufacturing', 'Final'].includes(kind) ? kind : 'Final';
  const result = await pool.request()
    .input('componentId', sql.Int, componentId)
    .input('imagePath', sql.NVarChar(500), imagePath)
    .input('kind', sql.NVarChar(30), safeKind)
    .query(`
      INSERT INTO ComponentImages (ComponentId, ImagePath, ImageKind, CreatedAt)
      OUTPUT INSERTED.ComponentImageId
      VALUES (@componentId, @imagePath, @kind, GETDATE())
    `);
  return { supported: true, imageId: result.recordset[0].ComponentImageId };
}

async function deleteComponentImage(componentId, imageId) {
  const pool = await connectDB();
  if (!(await hasComponentImagesTable(pool))) return { supported: false };
  const result = await pool.request()
    .input('componentId', sql.Int, componentId)
    .input('imageId', sql.Int, imageId)
    .query('DELETE FROM ComponentImages WHERE ComponentId = @componentId AND ComponentImageId = @imageId');
  return { supported: true, removed: result.rowsAffected[0] > 0 };
}

// تعليم صورة المنتج «رئيسية» — مرآة SetAsPrimary في بلازور:
// واحدة فقط رئيسية، والباقي يُصفَّر داخل معاملة
async function setPrimaryProductImage(productId, imageId) {
  const pool = await connectDB();
  if (!(await hasImagePrimaryColumn(pool))) {
    return { supported: false };
  }
  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  try {
    const check = await transaction.request()
      .input('productId', sql.Int, productId)
      .input('imageId', sql.Int, imageId)
      .query('SELECT ProductImagesID FROM ProductImages WITH (UPDLOCK, ROWLOCK) WHERE ProductImagesID = @imageId AND ProductID = @productId');
    if (check.recordset.length === 0) {
      await transaction.rollback();
      return { supported: true, found: false };
    }
    await transaction.request()
      .input('productId', sql.Int, productId)
      .query('UPDATE ProductImages SET IsPrimary = 0 WHERE ProductID = @productId');
    await transaction.request()
      .input('imageId', sql.Int, imageId)
      .query('UPDATE ProductImages SET IsPrimary = 1 WHERE ProductImagesID = @imageId');
    await transaction.commit();
    return { supported: true, found: true };
  } catch (error) {
    try { await transaction.rollback(); } catch (_) { /* ignore */ }
    throw error;
  }
}

// حذف منتج ومرفقاته المباشرة داخل معاملة واحدة.
// إذا كان المنتج مستخدماً في فاتورة أو حركة مخزون، يمنع SQL الحذف وتُلغى المعاملة.
async function deleteProduct(productId) {
  const pool = await connectDB();
  const transaction = new sql.Transaction(pool);
  await transaction.begin();

  try {
    const existing = await transaction.request()
      .input('productId', sql.Int, productId)
      .query('SELECT ProductID FROM Products WITH (UPDLOCK, ROWLOCK) WHERE ProductID = @productId');

    if (existing.recordset.length === 0) {
      await transaction.rollback();
      return false;
    }

    await transaction.request()
      .input('productId', sql.Int, productId)
      .query('DELETE FROM ProductComponents WHERE ProductID = @productId');

    await transaction.request()
      .input('productId', sql.Int, productId)
      .query('DELETE FROM ProductImages WHERE ProductID = @productId');

    await transaction.request()
      .input('productId', sql.Int, productId)
      .query('DELETE FROM PriceHistory WHERE ProductID = @productId');

    await transaction.request()
      .input('productId', sql.Int, productId)
      .query('DELETE FROM Products WHERE ProductID = @productId');

    await transaction.commit();
    return true;
  } catch (error) {
    try {
      await transaction.rollback();
    } catch (_) {
      // The driver may have already closed the transaction.
    }
    throw error;
  }
}

// إحصائيات المنتجات (إجمالي + مسعرة + معرض + مرتبطة بعميل)
async function getProductStats() {
  const pool = await connectDB();
  const result = await pool.request().query(`
    SELECT
      COUNT(*) AS Total,
      SUM(CASE WHEN (SuggestedSalePrice IS NOT NULL
                  OR SuggestedSalePriceCClass IS NOT NULL
                  OR SuggestedSalePriceElite IS NOT NULL) THEN 1 ELSE 0 END) AS Priced,
      SUM(CASE WHEN Customer IS NULL THEN 1 ELSE 0 END) AS Showroom,
      SUM(CASE WHEN Customer IS NOT NULL THEN 1 ELSE 0 END) AS Linked
    FROM Products
  `);
  const s = result.recordset[0] || {};
  return {
    total: s.Total || 0,
    priced: s.Priced || 0,
    unpriced: (s.Total || 0) - (s.Priced || 0),
    showroom: s.Showroom || 0,
    linked: s.Linked || 0,
  };
}

// حالات التسعير (للفلتر)
async function getPricingStatuses() {
  const pool = await connectDB();
  const result = await pool.request()
    .query('SELECT PricingStatusID, StatusName FROM ProductPricingStatus ORDER BY PricingStatusID');
  return result.recordset;
}

// ===================================
// ورقة تكلفة المصنع (مرآة بلازور FactoryCostSheetStore + ProductForm)
// ===================================

// أسماء بنود التكلفة المشتركة — بلازور FactoryCostCatalog.ListAsync:
// من dbo.FactoryCostItems إن وُجد الجدول وفيه صفوف مفعّلة، وإلا الافتراضية
async function getFactoryCostItemNames() {
  try {
    const pool = await connectDB();
    const tableResult = await pool.request().query(
      "SELECT CASE WHEN OBJECT_ID('dbo.FactoryCostItems', 'U') IS NOT NULL THEN 1 ELSE 0 END AS HasTable"
    );
    if (tableResult.recordset[0]?.HasTable === 1) {
      const result = await pool.request().query(
        'SELECT ItemName FROM dbo.FactoryCostItems WHERE IsActive = 1 ORDER BY SortOrder, FactoryCostItemId'
      );
      const names = result.recordset
        .map((row) => String(row.ItemName || '').trim())
        .filter((name) => name.length > 0);
      if (names.length > 0) return names;
    }
  } catch (_) {
    // أي فشل في قراءة الكتالوج لا يكسر الورقة — نرجع للافتراضية كبلازور
  }
  return [...factoryCost.DEFAULT_ITEM_NAMES];
}

// قراءة ورقة المنتج الحالية (أحدث دفعة CostSheet) + أسماء البنود.
// يرجع null إذا لم يوجد المنتج.
async function getProductCostSheet(productId) {
  const pool = await connectDB();
  const productResult = await pool.request()
    .input('id', sql.Int, productId)
    .query('SELECT ProductID FROM Products WHERE ProductID = @id');
  if (productResult.recordset.length === 0) return null;

  const rowsResult = await pool.request()
    .input('id', sql.Int, productId)
    .query(`
      SELECT PriceType, OldPrice, NewPrice, ChangeReason
      FROM PriceHistory
      WHERE ProductID = @id AND PriceType = 'CostSheet'
    `);
  const { sheets } = factoryCost.parseSheets(rowsResult.recordset);
  const itemNames = await getFactoryCostItemNames();
  return { sheets, itemNames };
}

// قراءة الورقة المدمجة «المنتج بالكامل» للقراءة فقط: ورقة المنتج
// (CostSheet) + أوراق مكوناته (CostPart) + مكونات المنتج بكمياتها،
// وتُدمج في factory-cost.sheet كما في ProductForm.MergedSheet.
// لا يُختار أي عمود سعر بيع أو تكلفة خام من Products أصلًا — الاسم
// والرقم فقط — فلا يخرج سعر بيع للمصنع من هذا المسار بأي حال.
// يرجع null إذا لم يوجد المنتج.
async function getProductMergedCost(productId) {
  const pool = await connectDB();
  const productResult = await pool.request()
    .input('id', sql.Int, productId)
    .query('SELECT ProductID, ProductName FROM Products WHERE ProductID = @id');
  if (productResult.recordset.length === 0) return null;

  const componentsResult = await pool.request()
    .input('id', sql.Int, productId)
    .query(`
      SELECT ComponentID, ComponentName, Quantity
      FROM ProductComponents
      WHERE ProductID = @id
      ORDER BY ComponentID
    `);

  const rowsResult = await pool.request()
    .input('id', sql.Int, productId)
    .query(`
      SELECT PriceType, OldPrice, NewPrice, ChangeReason
      FROM PriceHistory
      WHERE ProductID = @id AND PriceType IN ('CostSheet', 'CostPart')
    `);
  const { sheets: ownSheets } = factoryCost.parseSheets(rowsResult.recordset);
  const { parts: partSheets } = factoryCost.parsePartSheets(rowsResult.recordset);

  return factoryCost.mergedCostToResponse({
    product: productResult.recordset[0],
    components: componentsResult.recordset,
    ownSheets,
    partSheets,
  });
}

// حفظ ورقة المنتج — مرآة ProductForm.WriteCostSheetsAsync في حدود ما
// يحرّره الموبايل: تُستبدل صفوف 'CostSheet' وحدها (صفوف 'CostPart'
// الخاصة بالمكونات لا تُمسّ)، ورقم الدفعة = أعلى OldPrice فوق النوعين + 1
// كما يحسبه بلازور. ثم تُكتب أسعار التكلفة الناتجة في Products بقاعدة
// ApplyCostSheetsToModel: تُحدَّث باقةٌ إذا كان فيها مبالغ الآن أو كانت
// محمّلة ببيانات من قبل (حتى ينعكس مسح الورقة على التكلفة بصفر).
async function saveProductCostSheet(productId, sheets, user) {
  const pool = await connectDB();
  const transaction = new sql.Transaction(pool);
  await transaction.begin();

  try {
    const productResult = await transaction.request()
      .input('id', sql.Int, productId)
      .query('SELECT Customer FROM Products WITH (UPDLOCK, ROWLOCK) WHERE ProductID = @id');
    if (productResult.recordset.length === 0) {
      await transaction.rollback();
      return null;
    }
    const customerId = productResult.recordset[0].Customer ?? null;

    // الحالة السابقة: أي الباقات كانت محمّلة ببيانات؟
    const previousResult = await transaction.request()
      .input('id', sql.Int, productId)
      .query(`
        SELECT PriceType, OldPrice, NewPrice, ChangeReason
        FROM PriceHistory
        WHERE ProductID = @id AND PriceType = 'CostSheet'
      `);
    const { sheets: previousSheets } = factoryCost.parseSheets(previousResult.recordset);

    // رقم الدفعة فوق النوعين معًا — نفس حساب بلازور
    const batchResult = await transaction.request()
      .input('id', sql.Int, productId)
      .query(`
        SELECT ISNULL(MAX(OldPrice), 0) AS MaxBatch
        FROM PriceHistory
        WHERE ProductID = @id AND PriceType IN ('CostSheet', 'CostPart')
      `);
    const batch = (batchResult.recordset[0]?.MaxBatch || 0) + 1;

    await transaction.request()
      .input('id', sql.Int, productId)
      .query("DELETE FROM PriceHistory WHERE ProductID = @id AND PriceType = 'CostSheet'");

    const rows = factoryCost.buildRows(productId, user, customerId, sheets, batch);
    for (const row of rows) {
      await transaction.request()
        .input('productId', sql.Int, row.productId)
        .input('priceType', sql.NVarChar(50), row.priceType)
        .input('oldPrice', sql.Decimal(18, 2), row.oldPrice)
        .input('newPrice', sql.Decimal(18, 2), row.newPrice)
        .input('changedBy', sql.NVarChar(100), row.changedBy)
        .input('changedAt', sql.DateTime, row.changedAt)
        .input('changeReason', sql.NVarChar(255), row.changeReason)
        .input('customerId', sql.Int, row.customerId)
        .query(`
          INSERT INTO PriceHistory (
            ProductId, PriceType, OldPrice, NewPrice,
            ChangedBy, ChangedAt, ChangeReason, CustomerId
          ) VALUES (
            @productId, @priceType, @oldPrice, @newPrice,
            @changedBy, @changedAt, @changeReason, @customerId
          )
        `);
    }

    // كتابة أسعار التكلفة الناتجة (ApplyCostSheetsToModel)
    const totals = {};
    for (const tier of factoryCost.TIERS) {
      const tierTotals = factoryCost.computeTotals(sheets[tier]);
      totals[tier] = tierTotals;
      if (factoryCost.sheetHasAmounts(sheets[tier]) || previousSheets[tier].loadedWithData) {
        const column = factoryCost.TIER_COST_COLUMN[tier];
        await transaction.request()
          .input('id', sql.Int, productId)
          .input('cost', sql.Decimal(18, 2), tierTotals.total)
          .query(`UPDATE Products SET ${column} = @cost WHERE ProductID = @id`);
      }
    }

    await transaction.commit();
    return { batch, totals };
  } catch (error) {
    try {
      await transaction.rollback();
    } catch (_) {
      // قد يكون المحرك أغلق المعاملة أصلًا
    }
    throw error;
  }
}

// ═══════════════════════════════════════════════════════════════
// بدائل المصنع — مرآة ProductService في بلازور (قراءة/حفظ/اعتماد/رفض/حذف)
// التخزين: ProductFactoryAlternatives + ProductFactoryAlternativeImages
// ═══════════════════════════════════════════════════════════════

function shapeAlternative(row, images) {
  return {
    alternativeId: row.AlternativeID,
    productId: row.ProductID,
    alternativeName: row.AlternativeName,
    specificationSummary: row.SpecificationSummary ?? null,
    manufacturingDescription: row.ManufacturingDescription ?? null,
    period: row.Period ?? null,
    purchasePriceCClass: row.PurchasePriceCClass ?? null,
    purchasePricePremium: row.PurchasePricePremium ?? null,
    purchasePriceElite: row.PurchasePriceElite ?? null,
    suggestedSalePriceCClass: row.SuggestedSalePriceCClass ?? null,
    suggestedSalePricePremium: row.SuggestedSalePricePremium ?? null,
    suggestedSalePriceElite: row.SuggestedSalePriceElite ?? null,
    status: row.Status,
    isPrimary: Boolean(row.IsPrimary),
    createdBy: row.CreatedBy ?? null,
    createdAt: row.CreatedAt ?? null,
    reviewedBy: row.ReviewedBy ?? null,
    reviewedAt: row.ReviewedAt ?? null,
    images: images || [],
  };
}

// قراءة بدائل منتج — ترتيب بلازور: الأساسي أولًا ثم الأحدث،
// وصور كل بديل: الرئيسية أولًا ثم الأقدم (ProductService.cs:913)
async function getProductAlternatives(productId) {
  const pool = await connectDB();
  if (!(await hasAlternativesTables(pool))) return { supported: false, items: [] };
  const altResult = await pool.request()
    .input('productId', sql.Int, productId)
    .query(`
      SELECT * FROM ProductFactoryAlternatives
      WHERE ProductID = @productId
      ORDER BY IsPrimary DESC, CreatedAt DESC
    `);
  if (altResult.recordset.length === 0) return { supported: true, items: [] };
  const imgResult = await pool.request()
    .input('productId', sql.Int, productId)
    .query(`
      SELECT i.AlternativeImageID, i.AlternativeID, i.ImagePath, i.Caption, i.IsPrimary, i.CreatedAt
      FROM ProductFactoryAlternativeImages i
      INNER JOIN ProductFactoryAlternatives a ON a.AlternativeID = i.AlternativeID
      WHERE a.ProductID = @productId
      ORDER BY i.IsPrimary DESC, i.AlternativeImageID
    `);
  const byAlt = new Map();
  for (const img of imgResult.recordset) {
    const list = byAlt.get(img.AlternativeID) || [];
    list.push({
      alternativeImageId: img.AlternativeImageID,
      imagePath: img.ImagePath,
      caption: img.Caption ?? null,
      isPrimary: Boolean(img.IsPrimary),
      createdAt: img.CreatedAt ?? null,
    });
    byAlt.set(img.AlternativeID, list);
  }
  return {
    supported: true,
    items: altResult.recordset.map((row) => shapeAlternative(row, byAlt.get(row.AlternativeID) || [])),
  };
}

async function getProductAlternative(productId, alternativeId) {
  const pool = await connectDB();
  if (!(await hasAlternativesTables(pool))) return null;
  const result = await pool.request()
    .input('productId', sql.Int, productId)
    .input('alternativeId', sql.Int, alternativeId)
    .query('SELECT * FROM ProductFactoryAlternatives WHERE ProductID = @productId AND AlternativeID = @alternativeId');
  if (result.recordset.length === 0) return null;
  const { items } = await getProductAlternatives(productId);
  return items.find((a) => a.alternativeId === alternativeId) || shapeAlternative(result.recordset[0], []);
}

// إنشاء بديل — الحالة دائمًا «مقترح»، وأسعار البيع تُحسب خادميًا من
// التكلفة ونسب الربح (بلازور لا يقبل بيعًا مُدخلًا للبديل)
async function createProductAlternative(productId, data, sales, username) {
  const pool = await connectDB();
  const result = await pool.request()
    .input('productId', sql.Int, productId)
    .input('name', sql.NVarChar(150), data.alternativeName)
    .input('spec', sql.NVarChar(1000), data.specificationSummary || null)
    .input('mfg', sql.NVarChar(2000), data.manufacturingDescription || null)
    .input('period', sql.Int, data.period)
    .input('costC', sql.Decimal(18, 2), data.costs.CClass)
    .input('costP', sql.Decimal(18, 2), data.costs.Premium)
    .input('costE', sql.Decimal(18, 2), data.costs.Elite)
    .input('saleC', sql.Decimal(18, 2), sales.CClass)
    .input('saleP', sql.Decimal(18, 2), sales.Premium)
    .input('saleE', sql.Decimal(18, 2), sales.Elite)
    .input('createdBy', sql.NVarChar(100), username)
    .query(`
      INSERT INTO ProductFactoryAlternatives
        (ProductID, AlternativeName, SpecificationSummary, ManufacturingDescription, Period,
         PurchasePriceCClass, PurchasePricePremium, PurchasePriceElite,
         SuggestedSalePriceCClass, SuggestedSalePricePremium, SuggestedSalePriceElite,
         Status, IsPrimary, CreatedBy, CreatedAt)
      OUTPUT INSERTED.AlternativeID
      VALUES (@productId, @name, @spec, @mfg, @period,
              @costC, @costP, @costE, @saleC, @saleP, @saleE,
              'Proposed', 0, @createdBy, GETDATE())
    `);
  return result.recordset[0].AlternativeID;
}

// تعديل بديل — المعتمد ممنوع (يتحقق المتحكم)، والمرفوض يعود «مقترحًا»
async function updateProductAlternative(productId, alternativeId, data, sales, currentStatus) {
  const pool = await connectDB();
  const nextStatus = alternatives.statusAfterSave(currentStatus);
  await pool.request()
    .input('productId', sql.Int, productId)
    .input('alternativeId', sql.Int, alternativeId)
    .input('name', sql.NVarChar(150), data.alternativeName)
    .input('spec', sql.NVarChar(1000), data.specificationSummary || null)
    .input('mfg', sql.NVarChar(2000), data.manufacturingDescription || null)
    .input('period', sql.Int, data.period)
    .input('costC', sql.Decimal(18, 2), data.costs.CClass)
    .input('costP', sql.Decimal(18, 2), data.costs.Premium)
    .input('costE', sql.Decimal(18, 2), data.costs.Elite)
    .input('saleC', sql.Decimal(18, 2), sales.CClass)
    .input('saleP', sql.Decimal(18, 2), sales.Premium)
    .input('saleE', sql.Decimal(18, 2), sales.Elite)
    .input('status', sql.NVarChar(30), nextStatus)
    .query(`
      UPDATE ProductFactoryAlternatives SET
        AlternativeName = @name, SpecificationSummary = @spec,
        ManufacturingDescription = @mfg, Period = @period,
        PurchasePriceCClass = @costC, PurchasePricePremium = @costP, PurchasePriceElite = @costE,
        SuggestedSalePriceCClass = @saleC, SuggestedSalePricePremium = @saleP, SuggestedSalePriceElite = @saleE,
        Status = @status
      WHERE ProductID = @productId AND AlternativeID = @alternativeId
    `);
  return nextStatus;
}

// حذف بديل — الصور أولًا ثم البديل (مرآة بلازور؛ ملفات القرص لا تُحذف)
async function deleteProductAlternative(productId, alternativeId) {
  const pool = await connectDB();
  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  try {
    await transaction.request()
      .input('alternativeId', sql.Int, alternativeId)
      .query('DELETE FROM ProductFactoryAlternativeImages WHERE AlternativeID = @alternativeId');
    await transaction.request()
      .input('productId', sql.Int, productId)
      .input('alternativeId', sql.Int, alternativeId)
      .query('DELETE FROM ProductFactoryAlternatives WHERE ProductID = @productId AND AlternativeID = @alternativeId');
    await transaction.commit();
    return true;
  } catch (error) {
    try { await transaction.rollback(); } catch (_) { /* ignore */ }
    throw error;
  }
}

// اعتماد بديل — معاملة واحدة بمرآة ApproveFactoryAlternativeAsync:
// اعتماد واحد فقط (يُلغى اعتماد غيره ويرجع «مقترحًا»)، نَسخ الأسعار
// والمدة ووصف التصنيع إلى المنتج، حالة التسعير = 3 (تم التسعير)،
// وسجل تاريخ بأنواع Alternative_* للقيم المتغيرة فقط
async function approveProductAlternative(productId, alternativeId, username) {
  const pool = await connectDB();
  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  try {
    const req = () => transaction.request();
    const productResult = await req()
      .input('productId', sql.Int, productId)
      .query('SELECT * FROM Products WITH (UPDLOCK, ROWLOCK) WHERE ProductID = @productId');
    if (productResult.recordset.length === 0) {
      await transaction.rollback();
      return { found: false };
    }
    const product = productResult.recordset[0];
    const altResult = await req()
      .input('productId', sql.Int, productId)
      .input('alternativeId', sql.Int, alternativeId)
      .query('SELECT * FROM ProductFactoryAlternatives WITH (UPDLOCK, ROWLOCK) WHERE ProductID = @productId AND AlternativeID = @alternativeId');
    if (altResult.recordset.length === 0) {
      await transaction.rollback();
      return { found: false };
    }
    const alt = altResult.recordset[0];

    // إلغاء أساسية الكل، وإرجاع أي معتمد آخر إلى «مقترح»
    await req()
      .input('productId', sql.Int, productId)
      .input('alternativeId', sql.Int, alternativeId)
      .query(`
        UPDATE ProductFactoryAlternatives
        SET IsPrimary = 0,
            Status = CASE WHEN Status = 'Approved' THEN 'Proposed' ELSE Status END
        WHERE ProductID = @productId AND AlternativeID <> @alternativeId
      `);
    await req()
      .input('alternativeId', sql.Int, alternativeId)
      .input('username', sql.NVarChar(100), username)
      .query(`
        UPDATE ProductFactoryAlternatives
        SET Status = 'Approved', IsPrimary = 1, ReviewedBy = @username, ReviewedAt = GETDATE()
        WHERE AlternativeID = @alternativeId
      `);

    const newValues = {
      CClass: { cost: alt.PurchasePriceCClass ?? null, sale: alt.SuggestedSalePriceCClass ?? null },
      Premium: { cost: alt.PurchasePricePremium ?? null, sale: alt.SuggestedSalePricePremium ?? null },
      Elite: { cost: alt.PurchasePriceElite ?? null, sale: alt.SuggestedSalePriceElite ?? null },
      period: alt.Period ?? null,
    };
    const historyRows = alternatives.buildApprovalHistoryRows(product, newValues, alt.AlternativeName);
    const mfgNotes = alternatives.buildApprovedManufacturingNotes({
      SpecificationSummary: alt.SpecificationSummary,
      ManufacturingDescription: alt.ManufacturingDescription,
    });

    await req()
      .input('productId', sql.Int, productId)
      .input('costC', sql.Decimal(18, 2), newValues.CClass.cost)
      .input('costP', sql.Decimal(18, 2), newValues.Premium.cost)
      .input('costE', sql.Decimal(18, 2), newValues.Elite.cost)
      .input('saleC', sql.Decimal(18, 2), newValues.CClass.sale)
      .input('saleP', sql.Decimal(18, 2), newValues.Premium.sale)
      .input('saleE', sql.Decimal(18, 2), newValues.Elite.sale)
      .input('period', sql.Int, newValues.period)
      .input('mfg', sql.NVarChar(sql.MAX), mfgNotes)
      .query(`
        UPDATE Products SET
          PurchasePriceCClass = @costC, PurchasePrice = @costP, PurchasePriceElite = @costE,
          SuggestedSalePriceCClass = @saleC, SuggestedSalePrice = @saleP, SuggestedSalePriceElite = @saleE,
          Period = @period, ManufacturingDescription = @mfg, PricingStatusID = 3
        WHERE ProductID = @productId
      `);

    for (const row of historyRows) {
      await req()
        .input('productId', sql.Int, productId)
        .input('priceType', sql.NVarChar(100), row.priceType)
        .input('oldPrice', sql.Decimal(18, 2), row.oldPrice)
        .input('newPrice', sql.Decimal(18, 2), row.newPrice)
        .input('changedBy', sql.NVarChar(100), username)
        .input('reason', sql.NVarChar(500), row.changeReason)
        .query(`
          INSERT INTO PriceHistory (ProductID, PriceType, OldPrice, NewPrice, ChangedBy, ChangedAt, ChangeReason)
          VALUES (@productId, @priceType, @oldPrice, @newPrice, @changedBy, GETDATE(), @reason)
        `);
    }

    await transaction.commit();
    return {
      found: true,
      productName: product.ProductName,
      productCreatedBy: product.CreatedBy ?? null,
      alternativeName: alt.AlternativeName,
    };
  } catch (error) {
    try { await transaction.rollback(); } catch (_) { /* ignore */ }
    throw error;
  }
}

// رفض بديل — الحالة «مرفوض» وتُسحب الأساسية ويُسجَّل المراجِع
async function rejectProductAlternative(productId, alternativeId, username) {
  const pool = await connectDB();
  const result = await pool.request()
    .input('productId', sql.Int, productId)
    .input('alternativeId', sql.Int, alternativeId)
    .input('username', sql.NVarChar(100), username)
    .query(`
      UPDATE a SET a.Status = 'Rejected', a.IsPrimary = 0,
             a.ReviewedBy = @username, a.ReviewedAt = GETDATE()
      OUTPUT INSERTED.AlternativeName
      FROM ProductFactoryAlternatives a
      WHERE a.ProductID = @productId AND a.AlternativeID = @alternativeId
    `);
  if (result.recordset.length === 0) return { found: false };
  const productResult = await pool.request()
    .input('productId', sql.Int, productId)
    .query('SELECT ProductName, CreatedBy FROM Products WHERE ProductID = @productId');
  return {
    found: true,
    alternativeName: result.recordset[0].AlternativeName,
    productName: productResult.recordset[0]?.ProductName ?? null,
    productCreatedBy: productResult.recordset[0]?.CreatedBy ?? null,
  };
}

// إضافة صورة بديل — حتى 6 صور، والأولى تصبح رئيسية إن لم توجد رئيسية
async function addAlternativeImage(alternativeId, imagePath, caption) {
  const pool = await connectDB();
  const countResult = await pool.request()
    .input('alternativeId', sql.Int, alternativeId)
    .query('SELECT COUNT(*) AS Cnt, SUM(CASE WHEN IsPrimary = 1 THEN 1 ELSE 0 END) AS PrimaryCnt FROM ProductFactoryAlternativeImages WHERE AlternativeID = @alternativeId');
  const { Cnt, PrimaryCnt } = countResult.recordset[0];
  if (Cnt >= alternatives.MAX_IMAGES) {
    return { added: false, reason: 'limit' };
  }
  const result = await pool.request()
    .input('alternativeId', sql.Int, alternativeId)
    .input('imagePath', sql.NVarChar(500), imagePath)
    .input('caption', sql.NVarChar(200), caption || null)
    .input('isPrimary', sql.Bit, Cnt === 0 || !PrimaryCnt ? 1 : 0)
    .query(`
      INSERT INTO ProductFactoryAlternativeImages (AlternativeID, ImagePath, Caption, IsPrimary, CreatedAt)
      OUTPUT INSERTED.AlternativeImageID
      VALUES (@alternativeId, @imagePath, @caption, @isPrimary, GETDATE())
    `);
  return { added: true, imageId: result.recordset[0].AlternativeImageID };
}

async function deleteAlternativeImage(alternativeId, imageId) {
  const pool = await connectDB();
  const result = await pool.request()
    .input('alternativeId', sql.Int, alternativeId)
    .input('imageId', sql.Int, imageId)
    .query('DELETE FROM ProductFactoryAlternativeImages WHERE AlternativeID = @alternativeId AND AlternativeImageID = @imageId');
  return result.rowsAffected[0] > 0;
}

// ═══════════════════════════════════════════════════════════════
// سجل تغييرات التسعير — مصدر حوار بلازور حرفيًا (VisiblePriceHistory):
// PriceHistory للمنتج عدا صفوف أوراق التكلفة وبنودها، الأحدث أولًا
// ═══════════════════════════════════════════════════════════════
async function getProductPriceChangeLog(productId) {
  const pool = await connectDB();
  const hidden = workflow.HIDDEN_HISTORY_TYPES;
  const result = await pool.request()
    .input('productId', sql.Int, productId)
    .input('hidden1', sql.NVarChar(50), hidden[0])
    .input('hidden2', sql.NVarChar(50), hidden[1])
    .query(`
      SELECT PriceType, OldPrice, NewPrice, ChangedBy, ChangedAt, ChangeReason
      FROM PriceHistory
      WHERE ProductID = @productId
        AND PriceType NOT IN (@hidden1, @hidden2)
      ORDER BY ChangedAt DESC
    `);
  return result.recordset.map((row) => ({
    priceType: row.PriceType,
    priceTypeLabel: workflow.priceTypeLabel(row.PriceType),
    oldPrice: row.OldPrice ?? 0,
    newPrice: row.NewPrice ?? 0,
    changedBy: row.ChangedBy ?? null,
    changedAt: row.ChangedAt ?? null,
    changeReason: row.ChangeReason ?? null,
  }));
}

// ═══════════════════════════════════════════════════════════════
// سجل أحداث المنتج — مصدر تبويب بلازور السادس حرفيًا: AuditLogs
// بشرط TableName = 'Products' وPrimaryKeyValue = رقم المنتج،
// الأحدث أولًا، مع ملخص التغيير السريع بنفس صيغة بلازور.
// البيانات الخام الكاملة (OldData/NewData) لا تخرج — بلازور نفسه
// يحصر «عرض التفاصيل» بالأدمن ومدير الحسابات.
// ═══════════════════════════════════════════════════════════════
async function getProductAuditLog(productId) {
  const pool = await connectDB();
  const tableCheck = await pool.request()
    .query("SELECT OBJECT_ID('dbo.Audit_Log') AS ObjId");
  if ((tableCheck.recordset[0]?.ObjId ?? null) == null) return [];
  const result = await pool.request()
    .input('key', sql.NVarChar(50), String(productId))
    .query(`
      SELECT TOP 200 AuditID AS AuditId, ActionType, AccessUserName, LoginName, ActionDate, OldData, NewData
      FROM [dbo].[Audit_Log]
      WHERE TableName = 'Products' AND PrimaryKeyValue = @key
      ORDER BY ActionDate DESC
    `);
  return result.recordset.map((row) => ({
    auditId: row.AuditId,
    action: workflow.auditActionLabel(row.ActionType),
    actionType: row.ActionType ?? null,
    user: row.AccessUserName ?? row.LoginName ?? 'النظام',
    date: row.ActionDate ?? null,
    details: workflow.auditSummary(row.OldData, row.NewData),
  }));
}

// ═══════════════════════════════════════════════════════════════
// إجراءات عمل التسعير — مرآة ProductForm.ChangeStatus وخدمات
// ProductService في بلازور (انظر pricing-workflow للتصنيف والنصوص).
// التخزين: dbo.ProductPricingTransitions (جدول بلازور القائم) —
// دفاعي عند غيابه كما في بقية وحدات المنتجات الاختيارية.
// ═══════════════════════════════════════════════════════════════
let _pricingTransitionsTablePromise = null;
function hasPricingTransitionsTable(pool) {
  if (!_pricingTransitionsTablePromise) {
    _pricingTransitionsTablePromise = pool
      .request()
      .query("SELECT OBJECT_ID('dbo.ProductPricingTransitions') AS ObjId")
      .then((result) => (result.recordset[0]?.ObjId ?? null) != null)
      .catch(() => false);
  }
  return _pricingTransitionsTablePromise;
}

// حالة المنتج الحالية + كل صفوف الانتقالات (الترشيح بالحالة والدور
// يحدث في pricing-workflow كما يرشّح نموذج بلازور في العرض)
async function getProductPricingTransitions(productId) {
  const pool = await connectDB();
  const productResult = await pool.request()
    .input('id', sql.Int, productId)
    .query('SELECT ProductID, PricingStatusID FROM Products WHERE ProductID = @id');
  if (productResult.recordset.length === 0) {
    return { productFound: false, pricingStatusId: null, rows: [] };
  }
  const pricingStatusId = productResult.recordset[0].PricingStatusID;
  if (!(await hasPricingTransitionsTable(pool))) {
    return { productFound: true, pricingStatusId, rows: [] };
  }
  const result = await pool.request().query(`
    SELECT t.TransitionID, t.FromStatusID, t.ToStatusID, t.AllowedRole,
           t.RequiresApproval, t.AutoNotify, s.StatusName AS ToStatusName
    FROM ProductPricingTransitions t
    LEFT JOIN ProductPricingStatus s ON s.PricingStatusID = t.ToStatusID
    ORDER BY t.TransitionID
  `);
  return { productFound: true, pricingStatusId, rows: result.recordset };
}

// كتابة تدقيق انتقال — بنفس أعمدة AuditService.LogAsync في بلازور
// وبنفس دلالتها: الفشل لا يُسقط الإجراء أبدًا. الجدول المقروء في
// تبويب تدقيق المنتج هنا هو AuditLogs (مصدر getProductAuditLog)،
// فالكتابة إليه بنفس الشكل؛ غيابه يعني تخطيًا صامتًا كالقارئ.
async function writeProductTransitionAudit(productId, actionType, username, oldData, newData) {
  try {
    const pool = await connectDB();
    const tableCheck = await pool.request()
      .query("SELECT OBJECT_ID('dbo.Audit_Log') AS ObjId");
    if ((tableCheck.recordset[0]?.ObjId ?? null) == null) return;
    await pool.request()
      .input('action', sql.NVarChar(100), actionType)
      .input('key', sql.NVarChar(200), String(productId))
      .input('username', sql.NVarChar(100), username)
      .input('oldData', sql.NVarChar(sql.MAX), oldData == null ? null : JSON.stringify(oldData))
      .input('newData', sql.NVarChar(sql.MAX), newData == null ? null : JSON.stringify(newData))
      .query(`
        INSERT INTO [dbo].[Audit_Log]
          (TableName, ActionType, PrimaryKeyValue, OldData, NewData,
           ActionDate, LoginName, AppName, AccessUserName)
        VALUES
          ('Products', @action, @key, @oldData, @newData,
           GETDATE(), @username, N'COCOBOLO Flutter', @username)
      `);
  } catch (_) { /* التدقيق لا يعطّل شغل المستخدم أبدًا — مرآة بلازور */ }
}

// تنفيذ انتقال حالة تسعير داخل معاملة واحدة بقفل صف المنتج:
//   إعادة التحقق من الحالة والدور والبوابة ضد الصف المقفل (سباق)،
//   ثم أثر المسار الخاص أو التعيين المباشر، ثم التدقيق بعد الالتزام.
// يرجع نتيجة منظمة يحوّلها المتحكم إلى ردود صريحة:
//   { ok: true, kind, newStatusId, notification }
//   { ok: false, code, message } — NOT_FOUND / TRANSITION_NOT_FOUND /
//   TRANSITION_STATE / ROLE / SERVICE_GATE / SERVICE_STATE / NO_MARGINS
async function executeProductPricingTransition(productId, transitionId, actor) {
  const { username, userRole, canUseWorkflowServices } = actor || {};
  const pool = await connectDB();
  if (!(await hasPricingTransitionsTable(pool))) {
    return { ok: false, code: 'TRANSITION_NOT_FOUND', message: 'إجراء العمل غير موجود' };
  }
  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  try {
    const req = () => transaction.request();
    const productResult = await req()
      .input('productId', sql.Int, productId)
      .query('SELECT * FROM Products WITH (UPDLOCK, ROWLOCK) WHERE ProductID = @productId');
    if (productResult.recordset.length === 0) {
      await transaction.rollback();
      return { ok: false, code: 'NOT_FOUND', message: 'المنتج غير موجود' };
    }
    const product = productResult.recordset[0];

    const transitionResult = await req()
      .input('transitionId', sql.Int, transitionId)
      .query('SELECT * FROM ProductPricingTransitions WHERE TransitionID = @transitionId');
    if (transitionResult.recordset.length === 0) {
      await transaction.rollback();
      return { ok: false, code: 'TRANSITION_NOT_FOUND', message: 'إجراء العمل غير موجود' };
    }
    const transition = transitionResult.recordset[0];

    const validation = workflow.validateTransitionExecution({
      productStatusId: product.PricingStatusID,
      transition,
      userRole,
      canUseWorkflowServices,
    });
    if (!validation.ok) {
      await transaction.rollback();
      return { ok: false, code: validation.code, message: validation.message };
    }
    const { kind, toStatusId } = validation;

    let auditAction = workflow.auditActionForTransition(kind);
    const priceHistoryRows = [];

    if (kind === 'requestSalePriceChange' || kind === 'requestCostChange') {
      // تغيير الحالة فقط هنا: صفوف PriceChangeRequests بأسعار مطلوبة
      // ينشئها في بلازور النموذج من حقول محرّرة، وعقد التطبيق لا
      // يحمل أسعارًا — تُنشأ الطلبات من تدفق قائمة الأسعار القائم.
      await req()
        .input('productId', sql.Int, productId)
        .input('fromStatus', sql.Int, product.PricingStatusID)
        .input('toStatus', sql.Int, toStatusId)
        .query(`
          UPDATE Products SET PricingStatusID = @toStatus
          WHERE ProductID = @productId AND PricingStatusID = @fromStatus
        `);
    } else if (kind === 'salePriceDecision') {
      // فرع الموافقة من حوار قرار بلازور (الرفض له مسارات مراجعة
      // الطلبات القائمة): تطبيق الطلبات المعلّقة إن وُجدت كما في
      // ApproveSalePriceChangeAsync، وإلا عودة للحالة «تم التسعير»
      // وحدها — طلبات الـ API تُنشأ من تدفق مستقل عن الحالة.
      const pendingResult = await req()
        .input('productId', sql.Int, productId)
        .query(`
          SELECT * FROM PriceChangeRequests WITH (UPDLOCK, ROWLOCK)
          WHERE ProductID = @productId AND Status = 'Pending'
          ORDER BY RequestID
        `);
      const plan = workflow.buildSaleApprovalPlan(product, pendingResult.recordset);
      for (const row of plan.historyRows) priceHistoryRows.push(row);
      const saleSets = Object.keys(plan.fieldUpdates)
        .map((field) => `${field} = @sale_${field}`)
        .join(', ');
      const updateReq = req()
        .input('productId', sql.Int, productId)
        .input('fromStatus', sql.Int, product.PricingStatusID)
        .input('toStatus', sql.Int, toStatusId);
      for (const [field, value] of Object.entries(plan.fieldUpdates)) {
        updateReq.input(`sale_${field}`, sql.Decimal(18, 2), value);
      }
      await updateReq.query(`
        UPDATE Products SET ${saleSets ? `${saleSets}, ` : ''}PricingStatusID = @toStatus
        WHERE ProductID = @productId AND PricingStatusID = @fromStatus
      `);
      for (const requestId of plan.approvedRequestIds) {
        await req()
          .input('requestId', sql.Int, requestId)
          .input('username', sql.NVarChar(100), username)
          .query(`
            UPDATE PriceChangeRequests
            SET Status = 'Approved', ReviewedBy = @username, ReviewedAt = GETDATE()
            WHERE RequestID = @requestId
          `);
      }
    } else if (kind === 'approveCostChange') {
      const marginsResult = await req().query(`
        SELECT TOP 1 MarginID, CClassMargin, PremiumMargin, EliteMargin
        FROM PricingMargins WHERE IsActive = 1 ORDER BY MarginID DESC
      `);
      const margins = marginsResult.recordset[0] || null;
      if (!margins) {
        await transaction.rollback();
        return { ok: false, code: 'NO_MARGINS', message: 'لا توجد نسب ربح مفعلة' };
      }
      const plan = workflow.buildCostApprovalPlan(product, margins);
      for (const row of plan.historyRows) priceHistoryRows.push(row);
      const saleSets = Object.keys(plan.fieldUpdates)
        .map((field) => `${field} = @sale_${field}`)
        .join(', ');
      const updateReq = req()
        .input('productId', sql.Int, productId)
        .input('fromStatus', sql.Int, product.PricingStatusID)
        .input('toStatus', sql.Int, toStatusId);
      for (const [field, value] of Object.entries(plan.fieldUpdates)) {
        updateReq.input(`sale_${field}`, sql.Decimal(18, 2), value);
      }
      await updateReq.query(`
        UPDATE Products SET ${saleSets ? `${saleSets}, ` : ''}PricingStatusID = @toStatus
        WHERE ProductID = @productId AND PricingStatusID = @fromStatus
      `);
      auditAction = workflow.auditActionForTransition(kind, {
        isFirstCostEntry: product.PurchasePrice == null || Number(product.PurchasePrice) === 0,
      });
    } else {
      // الانتقال المباشر — مرآة فرع النموذج الأخير: تعيين الحالة وحفظ
      await req()
        .input('productId', sql.Int, productId)
        .input('fromStatus', sql.Int, product.PricingStatusID)
        .input('toStatus', sql.Int, toStatusId)
        .query(`
          UPDATE Products SET PricingStatusID = @toStatus
          WHERE ProductID = @productId AND PricingStatusID = @fromStatus
        `);
    }

    for (const row of priceHistoryRows) {
      await req()
        .input('productId', sql.Int, productId)
        .input('priceType', sql.NVarChar(100), row.priceType)
        .input('oldPrice', sql.Decimal(18, 2), row.oldPrice)
        .input('newPrice', sql.Decimal(18, 2), row.newPrice)
        .input('changedBy', sql.NVarChar(100), username)
        .input('reason', sql.NVarChar(500), row.changeReason)
        .query(`
          INSERT INTO PriceHistory (ProductID, PriceType, OldPrice, NewPrice, ChangedBy, ChangedAt, ChangeReason)
          VALUES (@productId, @priceType, @oldPrice, @newPrice, @changedBy, GETDATE(), @reason)
        `);
    }

    const afterResult = await req()
      .input('productId', sql.Int, productId)
      .query('SELECT * FROM Products WHERE ProductID = @productId');
    const productAfter = afterResult.recordset[0] || product;

    await transaction.commit();

    // التدقيق بعد الالتزام وبأفضل جهد — مرآة ترتيب بلازور ودلالته
    await writeProductTransitionAudit(productId, auditAction, username, product, productAfter);

    return {
      ok: true,
      kind,
      newStatusId: toStatusId,
      notification: workflow.transitionNotification(kind, product),
    };
  } catch (error) {
    try { await transaction.rollback(); } catch (_) { /* ignore */ }
    throw error;
  }
}

// ═══════════════════════════════════════════════════════════════
// متغيرات المواصفات (Spec) — مرآة SpecService في بلازور:
// الأسئلة القياسية (ProductGroupId = 0) بخيارات قوائمها واقتراحات
// نصوصها، وإجابات أي مالك (Product/Alternative/Component) في
// SpecAnswers، وصور كل متغير في SpecVariableImages. بلازور نفسه
// يتحمل غياب الجداول بصمت — دفاعي بالمثل في كل دالة.
// ═══════════════════════════════════════════════════════════════

let _specTablesPromise = null;
function hasSpecTables(pool) {
  if (!_specTablesPromise) {
    _specTablesPromise = pool
      .request()
      .query(
        "SELECT OBJECT_ID('dbo.SpecQuestions') AS QId, OBJECT_ID('dbo.SpecAnswers') AS AId, OBJECT_ID('dbo.SpecLists') AS LId, OBJECT_ID('dbo.SpecOptions') AS OId"
      )
      .then((result) => {
        const row = result.recordset[0] || {};
        return row.QId != null && row.AId != null && row.LId != null && row.OId != null;
      })
      .catch(() => false);
  }
  return _specTablesPromise;
}

let _specImagesTablePromise = null;
function hasSpecVariableImagesTable(pool) {
  if (!_specImagesTablePromise) {
    _specImagesTablePromise = pool
      .request()
      .query("SELECT OBJECT_ID('dbo.SpecVariableImages') AS ImgId")
      .then((result) => (result.recordset[0]?.ImgId ?? null) != null)
      .catch(() => false);
  }
  return _specImagesTablePromise;
}

// الأسئلة القياسية كما يعرضها نموذج بلازور (GetStandardQuestionsAsync
// ← LoadQuestionsAsync): نشطة وبمجموعة 0، مرتبة، ولكل سؤال خيارات
// قائمته النشطة واقتراحات نصوصه (قيم سابقة + أسماء خيارات القائمة،
// دون «لا يوجد» — كما يرشّح SpecValueRows الاقتراحات)
async function getStandardSpecQuestions() {
  const pool = await connectDB();
  if (!(await hasSpecTables(pool))) return [];

  const questionsResult = await pool.request().query(`
    SELECT q.QuestionId, q.ProductGroupId, q.QuestionNameAr, q.DataType,
           q.ListId, q.UnitName, q.IsRequired, q.SortOrder,
           l.ListNameAr, l.ListCode
    FROM SpecQuestions q
    LEFT JOIN SpecLists l ON l.ListId = q.ListId
    WHERE q.ProductGroupId = 0 AND q.IsActive = 1
    ORDER BY q.SortOrder, q.QuestionId
  `);
  const rows = questionsResult.recordset || [];
  if (rows.length === 0) return [];

  const listIds = [...new Set(rows.map((r) => r.ListId).filter((v) => v != null))];
  let options = [];
  if (listIds.length > 0) {
    const optionsResult = await pool.request().query(`
      SELECT OptionId, ListId, OptionNameAr, IsActive FROM SpecOptions
      WHERE IsActive = 1 AND ListId IN (${listIds.join(',')})
      ORDER BY SortOrder, OptionNameAr
    `);
    options = optionsResult.recordset || [];
  }

  // اقتراحات النصوص (GetTextSuggestionsAsync): قيم الإجابات السابقة
  // المميزة لكل سؤال + أسماء خيارات قائمته
  const textsResult = await pool.request().query(`
    SELECT DISTINCT QuestionId, TextValue FROM SpecAnswers
    WHERE TextValue IS NOT NULL AND TextValue <> ''
  `);
  const textsByQuestion = new Map();
  for (const row of textsResult.recordset || []) {
    if (!textsByQuestion.has(row.QuestionId)) textsByQuestion.set(row.QuestionId, []);
    textsByQuestion.get(row.QuestionId).push(row.TextValue);
  }

  return rows.map((q) => {
    const ownOptions = options
      .filter((o) => o.ListId === q.ListId)
      .map((o) => ({
        optionId: o.OptionId,
        listId: o.ListId,
        optionNameAr: o.OptionNameAr,
        isActive: o.IsActive === true || o.IsActive === 1,
      }));
    const suggestionSet = new Map();
    for (const value of [
      ...(textsByQuestion.get(q.QuestionId) || []),
      ...ownOptions.map((o) => o.optionNameAr),
    ]) {
      const text = String(value ?? '').trim();
      if (text === '' || specVars.isNone(text)) continue;
      suggestionSet.set(text.toLowerCase(), text);
    }
    return {
      questionId: q.QuestionId,
      productGroupId: q.ProductGroupId,
      questionNameAr: q.QuestionNameAr,
      dataType: q.DataType,
      listId: q.ListId ?? null,
      listNameAr: q.ListNameAr ?? null,
      listCode: q.ListCode ?? null,
      unitName: q.UnitName ?? null,
      isRequired: q.IsRequired === true || q.IsRequired === 1,
      sortOrder: q.SortOrder,
      options: ownOptions,
      suggestions: [...suggestionSet.values()].sort((a, b) => a.localeCompare(b)),
    };
  });
}

// إجابات مالك (GetAnswersAsync)
async function getSpecAnswers(ownerType, ownerId) {
  const pool = await connectDB();
  if (!(await hasSpecTables(pool))) return [];
  const result = await pool
    .request()
    .input('ownerType', sql.NVarChar(20), ownerType)
    .input('ownerId', sql.Int, ownerId)
    .query(`
      SELECT QuestionId, OptionId, NumberValue, TextValue FROM SpecAnswers
      WHERE OwnerType = @ownerType AND OwnerId = @ownerId
    `);
  return (result.recordset || []).map((r) => ({
    questionId: r.QuestionId,
    optionId: r.OptionId ?? null,
    numberValue: r.NumberValue == null ? null : Number(r.NumberValue),
    textValue: r.TextValue ?? null,
  }));
}

// حفظ إجابات مالك (SaveAnswersAsync + خطوة إزالة بلازور في
// SaveSpecDraftsAsync): إدراج/تحديث كل إجابة مرسلة، ثم حذف إجابات
// أسئلة القوائم التي لم تعد مرسلة. غياب الجداول = نجاح صامت كما
// يفعل بلازور عند IsUnavailable.
async function saveSpecAnswers(ownerType, ownerId, answers) {
  const pool = await connectDB();
  if (!(await hasSpecTables(pool))) return { ok: true, message: '' };

  for (const answer of answers) {
    await pool
      .request()
      .input('ownerType', sql.NVarChar(20), ownerType)
      .input('ownerId', sql.Int, ownerId)
      .input('questionId', sql.Int, answer.questionId)
      .input('optionId', sql.Int, answer.optionId)
      .input('numberValue', sql.Decimal(18, 2), answer.numberValue)
      .input('textValue', sql.NVarChar(300), answer.textValue)
      .query(`
        UPDATE SpecAnswers SET OptionId = @optionId, NumberValue = @numberValue,
          TextValue = @textValue
        WHERE OwnerType = @ownerType AND OwnerId = @ownerId AND QuestionId = @questionId;
        IF @@ROWCOUNT = 0
          INSERT INTO SpecAnswers (OwnerType, OwnerId, QuestionId, OptionId, NumberValue, TextValue)
          VALUES (@ownerType, @ownerId, @questionId, @optionId, @numberValue, @textValue);
      `);
  }

  // أسئلة القوائم في المجموعة القياسية غير المرسلة تُحذف إجاباتها
  const questions = await getStandardSpecQuestions();
  const listQuestionIds = questions
    .filter((q) => q.listId != null && q.dataType !== specVars.DATA_TYPES.Number)
    .map((q) => q.questionId);
  const sentIds = new Set(answers.map((a) => a.questionId));
  const removedIds = listQuestionIds.filter((id) => !sentIds.has(id));
  if (removedIds.length > 0) {
    await pool
      .request()
      .input('ownerType', sql.NVarChar(20), ownerType)
      .input('ownerId', sql.Int, ownerId)
      .query(`
        DELETE FROM SpecAnswers
        WHERE OwnerType = @ownerType AND OwnerId = @ownerId
          AND QuestionId IN (${removedIds.join(',')})
      `);
  }
  return { ok: true, message: 'تم حفظ المتغيرات.' };
}

// بيانات مكون لغرض تحقق الاكتمال (نوعه واسمه واسم منتجه)
async function getSpecComponentOwnerInfo(componentId) {
  const pool = await connectDB();
  const compLink = await hasComponentLinkColumns(pool);
  const result = await pool
    .request()
    .input('componentId', sql.Int, componentId)
    .query(
      compLink
        ? 'SELECT ComponentID, ComponentName, ProductID, ComponentKind, LinkedProductId FROM ProductComponents WHERE ComponentID = @componentId'
        : 'SELECT ComponentID, ComponentName, ProductID FROM ProductComponents WHERE ComponentID = @componentId'
    );
  const row = result.recordset?.[0];
  if (!row) return null;
  return {
    componentId: row.ComponentID,
    componentName: row.ComponentName ?? '',
    productId: row.ProductID,
    // بلا أعمدة الربط لا نوع معروف — تُعامل القطعة كـ «قطعة في الغرفة»
    componentKind: compLink ? row.ComponentKind ?? 'Piece' : 'Piece',
    linkedProductId: compLink ? row.LinkedProductId ?? null : null,
  };
}

// وجود بديل لغرض تحقق الاكتمال: { found } أو null عند غياب الجداول
async function getSpecAlternativeOwnerInfo(alternativeId) {
  const pool = await connectDB();
  if (!(await hasAlternativesTables(pool))) return null;
  const result = await pool
    .request()
    .input('alternativeId', sql.Int, alternativeId)
    .query(
      'SELECT AlternativeID, ProductID FROM ProductFactoryAlternatives WHERE AlternativeID = @alternativeId'
    );
  const row = result.recordset?.[0];
  return row
    ? { found: true, alternativeId: row.AlternativeID, productId: row.ProductID }
    : { found: false };
}

// صور متغيرات مالك (GetVariableImagesAsync) — جدول SpecVariableImages
async function getSpecVariableImages(ownerType, ownerId) {
  const pool = await connectDB();
  if (!(await hasSpecVariableImagesTable(pool))) return [];
  const result = await pool
    .request()
    .input('ownerType', sql.NVarChar(20), ownerType)
    .input('ownerId', sql.Int, ownerId)
    .query(`
      SELECT ImageId, QuestionId, ImagePath FROM SpecVariableImages
      WHERE OwnerType = @ownerType AND OwnerId = @ownerId ORDER BY ImageId
    `);
  return (result.recordset || []).map((r) => ({
    imageId: r.ImageId,
    questionId: r.QuestionId,
    path: r.ImagePath ?? '',
  }));
}

async function addSpecVariableImage(ownerType, ownerId, questionId, imagePath) {
  const pool = await connectDB();
  if (!(await hasSpecVariableImagesTable(pool))) return { supported: false };
  const result = await pool
    .request()
    .input('ownerType', sql.NVarChar(20), ownerType)
    .input('ownerId', sql.Int, ownerId)
    .input('questionId', sql.Int, questionId)
    .input('imagePath', sql.NVarChar(500), imagePath)
    .query(`
      INSERT INTO SpecVariableImages (OwnerType, OwnerId, QuestionId, ImagePath)
      OUTPUT INSERTED.ImageId
      VALUES (@ownerType, @ownerId, @questionId, @imagePath)
    `);
  return { supported: true, imageId: result.recordset[0].ImageId };
}

async function deleteSpecVariableImage(ownerType, ownerId, imageId) {
  const pool = await connectDB();
  if (!(await hasSpecVariableImagesTable(pool))) return { supported: false, removed: false };
  const result = await pool
    .request()
    .input('ownerType', sql.NVarChar(20), ownerType)
    .input('ownerId', sql.Int, ownerId)
    .input('imageId', sql.Int, imageId)
    .query(`
      DELETE FROM SpecVariableImages
      WHERE ImageId = @imageId AND OwnerType = @ownerType AND OwnerId = @ownerId
    `);
  return { supported: true, removed: (result.rowsAffected?.[0] ?? 0) > 0 };
}

// تصدير الدوال
module.exports = {
  getProductPriceChangeLog,
  getProductAuditLog,
  getProductPricingTransitions,
  executeProductPricingTransition,
  getProductGroups,
  getAllProducts,
  getProductById,
  createProduct,
  updateProduct,
  addProductImage,
  addProductImageByPath,
  deleteProductImage,
  deleteProduct,
  saveProductComponents,
  addComponentImage,
  deleteComponentImage,
  setPrimaryProductImage,
  getProductStats,
  getPricingStatuses,
  getFactoryCostItemNames,
  getProductCostSheet,
  getProductMergedCost,
  saveProductCostSheet,
  hasAlternativesTables,
  getProductAlternatives,
  getProductAlternative,
  createProductAlternative,
  updateProductAlternative,
  deleteProductAlternative,
  approveProductAlternative,
  rejectProductAlternative,
  addAlternativeImage,
  deleteAlternativeImage,
  hasSpecTables,
  hasSpecVariableImagesTable,
  getStandardSpecQuestions,
  getSpecAnswers,
  saveSpecAnswers,
  getSpecComponentOwnerInfo,
  getSpecAlternativeOwnerInfo,
  getSpecVariableImages,
  addSpecVariableImage,
  deleteSpecVariableImage
};