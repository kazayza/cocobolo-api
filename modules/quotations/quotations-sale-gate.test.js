// بوابة سعر بيع المنتج داخل العروض — بلا قاعدة بيانات.
// المقترح (SuggestedSalePrice*) لقائمة السماح الستة فقط ولو ظهر
// سعر العرض نفسه لدور المشاهد؛ إجمالي العرض بوابته القائمة.
// التشغيل: node --test modules/quotations/quotations-sale-gate.test.js
process.env.AUTH_JWT_SECRET = process.env.AUTH_JWT_SECRET || 'test-secret-at-least-32-characters-long';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const dbPath = require.resolve('../../core/database');
require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  exports: {
    sql: {},
    connectDB: async () => { throw new Error('قاعدة البيانات معطلة في الاختبارات'); },
  },
};
const firebasePath = require.resolve('../../core/firebase');
require.cache[firebasePath] = {
  id: firebasePath,
  filename: firebasePath,
  loaded: true,
  exports: { sendPushNotification: async () => {}, isFirebaseReady: () => false },
};

const { _test } = require('./quotations.controller');
const { priceList } = require('../../shared/authorization.policy');

const row = () => ({
  ProductID: 1,
  SuggestedSalePriceCClass: 140,
  SuggestedSalePrice: 160,
  SuggestedSalePricePremium: 160,
  SuggestedSalePriceElite: 180,
  AlternativeSalePricePremium: 155,
});

test('المقترح يُحذف لخارج الستة ويبقى لهم', () => {
  for (const role of ['factory', 'HrManager', 'CustomerService', 'ProductionManager']) {
    const stripped = _test.stripProductSalePrices(row(), { role });
    assert.equal(stripped.SuggestedSalePrice, undefined, role);
    assert.equal(stripped.SuggestedSalePriceCClass, undefined, role);
    assert.equal(stripped.AlternativeSalePricePremium, undefined, role);
    assert.equal(stripped.ProductID, 1, role);
  }
  for (const role of ['Admin', 'Sales', 'SalesManager', 'GeneralManager', 'Account', 'AccountManager']) {
    assert.equal(_test.stripProductSalePrices(row(), { role }).SuggestedSalePrice, 160, role);
  }
});

test('قائمة الأسعار: البيع للستة فقط وطلب التعديل لمن يراه بلا تكلفة', () => {
  const claim = new Set(['frm_PriceList:View']);
  assert.equal(priceList.canSeeSalePrices({ role: 'HrManager', claims: claim }), false);
  assert.equal(priceList.canSeeSalePrices({ role: 'factory', claims: claim }), false);
  assert.equal(priceList.canSeeSalePrices({ role: 'Sales', claims: claim }), true);
  assert.equal(priceList.canRequestPriceChange({ role: 'Sales', claims: claim }), true);
  assert.equal(priceList.canRequestPriceChange({ role: 'HrManager', claims: claim }), false);
  assert.equal(priceList.canRequestPriceChange({ role: 'AccountManager', claims: claim }), false);
});
