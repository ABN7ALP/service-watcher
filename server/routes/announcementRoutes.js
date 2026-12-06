// ملف: server/routes/announcementRoutes.js
// ✅ feat/announcement-popups: نفس نمط checkinRoutes.js — نقطة وحيدة لجهة المستخدم (الحد العام
// limiter بـglobalMiddleware.js يُطبَّق على كل /api أصلاً، لا حاجة لمحدد إضافي هنا)
const express = require('express');
const controller = require('../controllers/announcementPopupController');
const authMiddleware = require('../middleware/authMiddleware');
const router = express.Router();
router.use(authMiddleware);
router.get('/eligible', controller.getEligiblePopup);
module.exports = router;
