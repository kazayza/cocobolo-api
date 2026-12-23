const queries = require('./product-variables.queries');
const { successResponse, errorResponse } = require('../../shared/response.helper');

function handle(res, err, fallback) {
  console.error('product-variables:', err);
  return errorResponse(res, err.statusCode ? err.message : fallback, err.statusCode || 500, err.message);
}

async function getLists(req, res) {
  try {
    return successResponse(res, await queries.getListsWithOptions());
  } catch (err) { return handle(res, err, 'فشل تحميل متغيرات المنتج'); }
}

async function addList(req, res) {
  try {
    const result = await queries.addList(req.body?.nameAr);
    return successResponse(res, result, result.message, 201);
  } catch (err) { return handle(res, err, 'تعذر إضافة النوع'); }
}

async function renameList(req, res) {
  try {
    const result = await queries.renameList(Number(req.params.id), req.body?.nameAr);
    return successResponse(res, result, result.message);
  } catch (err) { return handle(res, err, 'تعذر تعديل النوع'); }
}

async function removeList(req, res) {
  try {
    const result = await queries.removeList(Number(req.params.id));
    return successResponse(res, result, result.message);
  } catch (err) { return handle(res, err, 'تعذر مسح النوع'); }
}

async function addOption(req, res) {
  try {
    const result = await queries.addOption(Number(req.params.listId), req.body?.nameAr);
    return successResponse(res, result, result.message, 201);
  } catch (err) { return handle(res, err, 'تعذر إضافة الاختيار'); }
}

async function renameOption(req, res) {
  try {
    const result = await queries.renameOption(Number(req.params.id), req.body?.nameAr);
    return successResponse(res, result, result.message);
  } catch (err) { return handle(res, err, 'تعذر تعديل الاختيار'); }
}

async function removeOption(req, res) {
  try {
    const result = await queries.removeOption(Number(req.params.id));
    return successResponse(res, result, result.message);
  } catch (err) { return handle(res, err, 'تعذر مسح الاختيار'); }
}

module.exports = {
  getLists, addList, renameList, removeList,
  addOption, renameOption, removeOption,
};
