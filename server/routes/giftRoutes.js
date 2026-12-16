const express = require('express');
const giftController = require('../controllers/giftController');
const customGiftController = require('../controllers/customGiftController');
const luckyGiftController = require('../controllers/luckyGiftController');
const luckySeedController = require('../controllers/luckySeedController');
const authMiddleware = require('../middleware/authMiddleware');
const { customGiftUpload } = require('../utils/cloudinary');
const { financialLimiter } = require('../middleware/globalMiddleware');
const provablyFair = require('../utils/provablyFair');

const router = express.Router();

router.use(authMiddleware);

// 🛡️ مراجعة PR #193 (بند 1 + مراجعة بند D)، مُحدَّثة لـfeat/lucky-integrity-jackpot: مسار
// اختباري بحت لإجبار نتيجة سحب هدية الحظ بلقطات الشاشة — لا يُضاف للتوجيه إطلاقاً إلا إن كان
// NODE_ENV==='test'. بعد provably-fair، السحب نفسه = roll ppm (0..999,999) لا مضاعف مباشر —
// الجدول الحقيقي المعروض بشيت القواعد لم يتغيّر إطلاقاً، فقط ناتج الهضم العشوائي لهذه السحبة.
// حتى ضمن NODE_ENV==='test'، يُرفَض أي طلب لا يحمل رمز الحارس الصحيح برأس x-test-harness-token
if (process.env.NODE_ENV === 'test') {
    const harnessToken = process.env.TEST_HARNESS_TOKEN || require('crypto').randomBytes(32).toString('hex');
    router.post('/lucky/__force-draw-for-tests', (req, res) => {
        if (req.get('x-test-harness-token') !== harnessToken) {
            return res.status(404).end();
        }
        provablyFair.__setForcedRollForTests(req.body.roll ?? null);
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
// ✅ fix/gift-send-batching: financialLimiter (12/10 دقائق) كان يحظر أي ضغط مستمر طبيعي —
// المسار الآن محمي بسلّة الرموز المشتركة لكل مسارات الهدايا (راجع isGiftSendRateLimited
// داخل sendLuckyGift نفسها، نفس سلّة gift:combo تماماً)
router.post('/lucky/send', luckyGiftController.sendLuckyGift);

// 🛡️ feat/lucky-integrity-jackpot (بند A5): provably-fair من جهة المستخدم — راجع luckySeedController
router.get('/lucky/seed', luckySeedController.getSeedStatus);
router.put('/lucky/seed/client', luckySeedController.updateClientSeed);
router.post('/lucky/seed/rotate', luckySeedController.rotateSeed);
router.get('/lucky/my-draws', luckySeedController.getMyDraws);
router.get('/lucky/verify/:logId', luckySeedController.verifyDraw);
router.put('/lucky/spend-limit', luckySeedController.updateDailySpendLimit);

module.exports = router;
