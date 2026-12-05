// ملف: server/routes/checkinRoutes.js
// ✅ feat/daily-checkin: نفس نمط cosmeticRoutes.js بالضبط
const express = require('express');
const controller = require('../controllers/dailyCheckinController');
const authMiddleware = require('../middleware/authMiddleware');
const { financialLimiter } = require('../middleware/globalMiddleware');
const router = express.Router();
router.use(authMiddleware);
router.get('/status', controller.getStatus);
router.post('/claim', financialLimiter, controller.claim);
module.exports = router;
