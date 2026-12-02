// اختبارات منطق لبيانات دفعات الإشعارات — بلا قاعدة بيانات ولا Firebase حي.
// الهدف: ضمان أن كل دفعة (ومنها تذكيرات التسليم من المجدول) تحمل
// notificationId دائمًا حتى يربط التطبيق الدفعة بصفّها ولا يعرض الحدث مرتين.
// التشغيل: node --test modules/notifications/notifications-push-data.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');

const { canonicalPushData } = require('./notifications.queries');

test('canonicalPushData: يحمل notificationId كنص مع routeVersion', () => {
  const data = canonicalPushData(
    { formName: 'frmInvoiceDeliveryStatus', relatedTable: 'Delivery', relatedId: null },
    123,
  );
  assert.equal(data.notificationId, '123');
  assert.equal(data.routeVersion, '2');
  assert.equal(data.formName, 'frmInvoiceDeliveryStatus');
  assert.equal(data.relatedTable, 'Delivery');
  assert.equal(data.relatedId, '');
  assert.equal(data.entityType, 'Delivery');
});

test('canonicalPushData: relatedId رقمي يتحول لنص', () => {
  const data = canonicalPushData(
    { formName: 'sales-delivery-status', relatedTable: 'Transactions', relatedId: 77 },
    555,
  );
  assert.equal(data.notificationId, '555');
  assert.equal(data.relatedId, '77');
});

test('canonicalPushData: بلا رقم إشعار يبقى الحقل موجودًا وفارغًا (لا يختفي)', () => {
  const data = canonicalPushData({ formName: 'broadcast' }, null);
  assert.ok('notificationId' in data);
  assert.equal(data.notificationId, '');
});
