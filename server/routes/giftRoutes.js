const express = require('express');
const giftController = require('../controllers/giftController');
const customGiftController = require('../controllers/customGiftController');
const luckyGiftController = require('../controllers/luckyGiftController');
const authMiddleware = require('../middleware/authMiddleware');
const { customGiftUpload } = require('../utils/cloudinary');
const { financialLimiter } = require('../middleware/globalMiddleware');
const luckyGiftEngine = require('../utils/luckyGiftEngine');

const router = express.Router();

router.use(authMiddleware);

// 🛡️ مراجعة PR #193 (بند 1): مسار اختباري بحت لإجبار نتيجة سحب هدية الحظ بلقطات الشاشة —
// لا يُضاف للتوجيه إطلاقاً إلا إن كان NODE_ENV==='test' (غير موجود كمسار بالإنتاج أبداً)، ولا
// يغيّر جدول الاحتمالات الحقيقي المعروض بشيت القواعد، فقط نتيجة drawMultiplier التالية
if (process.env.NODE_ENV === 'test') {
    router.post('/lucky/__force-draw-for-tests', (req, res) => {
        luckyGiftEngine.__setForcedMultiplierForTests(req.body.multiplier ?? null);
        res.json({ status: 'success' });
    });
}

router.get('/shop', giftController.getGiftShop);
router.post('/send', giftController.sendGift);
// ✅ هدايا v2 — المرحلة 4: "صمّم هديتك" — رسم مالي حقيقي (financialLimiter نفس حارس الشحن/السحب)
router.post('/custom', financialLimiter, customGiftUpload, customGiftController.createCustomGift);
router.get('/leaderboard/top-senders', giftController.getTopSendersThisMonth);
router.get('/leaderboard/top-receivers', giftController.getTopReceiversThisMonth);
router.get('/user/:userId/summary', giftController.getUserGiftsSummary);
router.get('/user/:userId/contributors', giftController.getUserContributors);
router.post('/send-public', giftController.sendPublicGift);
router.post('/send-batch', giftController.sendGiftBatch);
// ✅ feat/lucky-gifts: مسار الحظ مستقل عن /send العادي — راجع luckyGiftController
router.get('/lucky/rules/:tier', luckyGiftController.getLuckyGiftRules);
router.post('/lucky/send', financialLimiter, luckyGiftController.sendLuckyGift);

module.exports = router;
