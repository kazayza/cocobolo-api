const queries = require('./marketing.queries');
const { successResponse, errorResponse } = require('../../shared/response.helper');

const CHANNELS = ['all', 'fb', 'ig', 'whatsapp', 'traffic', 'other'];

async function getDashboard(req, res) {
  try {
    const now = new Date();
    const dateFrom = req.query.dateFrom
      || new Date(now.getFullYear(), now.getMonth(), 1).toISOString().slice(0, 10);
    const dateTo = req.query.dateTo || now.toISOString().slice(0, 10);
    const channel = CHANNELS.includes(req.query.channel) ? req.query.channel : 'all';
    const data = await queries.getMarketingDashboard(dateFrom, dateTo, channel);
    return successResponse(res, data);
  } catch (err) {
    console.error('marketing dashboard:', err);
    return errorResponse(res, 'فشل تحميل لوحة التسويق', 500, err.message);
  }
}

module.exports = { getDashboard };
