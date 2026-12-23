const express = require('express');
const router = express.Router();
const controller = require('./materials.controller');
const { authenticate } = require('../../core/auth.middleware');

// خامات المصنع: كل المسارات بجلسة صالحة، والبوابات الدقيقة
// (أدوار بلازور) داخل المتحكم قبل أي استعلام.
router.use(authenticate);

// لوحة خامات المصنع
router.get('/summary', controller.summary);

// كتالوج الخامات
router.get('/catalog', controller.listCatalog);
router.post('/catalog', controller.createMaterial);
router.put('/catalog/:materialId', controller.updateMaterial);
router.get('/catalog/:materialId/last-price', controller.lastPrice);

// مخازن الخامات وتعيينها (فرع المصنع فقط)
router.get('/warehouses', controller.listWarehouses);
router.get('/warehouses/factory', controller.listFactoryWarehouses);
router.post('/warehouses/:warehouseId/designate', controller.designateWarehouse);
router.delete('/warehouses/:warehouseId/designate', controller.undesignateWarehouse);

// أرصدة الخامات وحركاتها
router.get('/stock/:warehouseId', controller.stock);

// مورّدو الخامات (بحث منتقي الفاتورة وإضافة سريعة)
router.get('/suppliers', controller.searchSuppliers);
router.post('/suppliers', controller.createQuickSupplier);

// فواتير شراء الخامات
router.get('/invoices', controller.listInvoices);
router.get('/invoices/next-number', controller.nextInvoiceNumber);
router.post('/invoices', controller.createInvoice);
router.get('/invoices/:invoiceId', controller.getInvoice);
router.put('/invoices/:invoiceId', controller.updateInvoice);
router.post('/invoices/:invoiceId/cancel', controller.cancelInvoice);

// استلام شراء الخامات (كميات فقط)
router.get('/receipts', controller.listReceipts);
router.get('/receipts/:invoiceId', controller.getReceipt);
router.post('/receipts/:invoiceId/receive', controller.receiveInvoice);

// طلبات شراء الخامات واعتمادها
router.get('/requests', controller.listRequests);
router.get('/requests/options', controller.requestOptions);
router.post('/requests', controller.createRequest);
router.get('/requests/:requestId', controller.getRequest);
router.put('/requests/:requestId', controller.updateRequest);
router.post('/requests/:requestId/submit', controller.submitRequest);
router.post('/requests/:requestId/factory-review', controller.factoryReviewRequest);
router.post('/requests/:requestId/approve', controller.approveRequest);
router.post('/requests/:requestId/reject', controller.rejectRequest);
router.post('/requests/:requestId/cancel', controller.cancelRequest);

module.exports = router;
