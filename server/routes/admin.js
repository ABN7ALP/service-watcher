const withdrawalController = require('../controllers/withdrawalController');
const withdrawalPinController = require('../controllers/withdrawalPinController');
const customGiftController = require('../controllers/customGiftController');
const frameController = require('../controllers/frameController');
const express = require('express');
const rateLimit = require('express-rate-limit');
const router = express.Router();
const adminAuth = require('../middleware/adminAuth');
const adminController = require('../controllers/adminController');
const depositIntentController = require('../controllers/depositIntentController');
const agentController = require('../controllers/agentController');
const { frameAssetUpload, receiptUpload, giftVideoUpload, cosmeticAssetUpload, announcementPopupUpload } = require('../utils/cloudinary');
const announcementPopupController = require('../controllers/announcementPopupController');
const { financialLimiter } = require('../middleware/globalMiddleware');

// 🛡️ "فحص الآن" (صحة النظام): مفتاح ثابت وليس هوية الأدمن — الحد مرة كل 5 دقائق إجمالاً
// عبر كل الأدمنز معاً، لا لكل أدمن منفرد، لأن الفحص يشغّل npm outdated/audit (مُكلف نسبياً)
const systemHealthCheckLimiter = rateLimit({
    windowMs: 5 * 60 * 1000,
    max: 1,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: () => 'system-health-manual-check',
    message: { success: false, message: 'تم تنفيذ فحص مؤخراً. يرجى الانتظار قبل إعادة المحاولة.' }
});

// 🛡️ "فحص الآن" (صحة المحفظة): نفس منطق systemHealthCheckLimiter بالضبط — الفحص يمرّ على كل
// مستخدم بالقاعدة فيُكلِّف نسبياً، لا داعٍ لتشغيله بالتوازي من أكثر من مشرف بنفس اللحظة
const walletHealthCheckLimiter = rateLimit({
    windowMs: 5 * 60 * 1000,
    max: 1,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: () => 'wallet-health-manual-check',
    message: { success: false, message: 'تم تنفيذ فحص مؤخراً. يرجى الانتظار قبل إعادة المحاولة.' }
});

router.use(adminAuth);

router.get('/dashboard', adminController.getDashboardStats);

router.get('/users', adminController.getUsers);
router.get('/users/:userId', adminController.getUserDetails);
router.post('/users/:userId/ban', adminController.banUser);
router.post('/users/:userId/unban', adminController.unbanUser);
router.post('/users/:userId/set-agent', adminController.setAgentStatus);
router.post('/users/:userId/adjust-funds', adminController.adjustUserFunds);
// 🛡️ مراجعة ما قبل الدمج v2 (البند 2): مُحدَّد معدَّل مالي عادي (نفس financialLimiter
// بالمسارات المالية الأخرى) — يمنع قصف هذا المسار الحسّاس بسرعة من حساب أدمن مخترَق
router.post('/users/:userId/transfer-beans-to-withdrawable', financialLimiter, adminController.transferBeansToWithdrawable);

router.get('/deposits', adminController.getDeposits);
router.post('/deposits/:transactionId/approve', adminController.approveDeposit);
router.post('/deposits/:transactionId/reject', adminController.rejectTransaction);

// ✅ طلبات شحن الكوينزات عبر شام كاش (feat/wallet-recharge-v1) — يستبدل نظام CoinPurchase القديم
router.get('/deposit-intents', depositIntentController.adminListIntents);
router.post('/deposit-intents/:id/approve', depositIntentController.adminApproveIntent);
router.post('/deposit-intents/:id/reject', depositIntentController.adminRejectIntent);

router.get('/withdrawals', withdrawalController.getAllWithdrawals);
router.post('/withdrawals/:withdrawalId/review', withdrawalController.reviewWithdrawal);
// 🛡️ مراجعة الأمان v2 (البند 2) — لمستخدم بلا بريد مفعّل، لا يملك مسار "نسيت الرمز" الذاتي
router.post('/users/:userId/reset-withdrawal-pin', withdrawalPinController.adminResetPin);

router.get('/custom-gifts', customGiftController.adminListCustomGifts);
router.post('/custom-gifts/:id/review', customGiftController.adminReviewCustomGift);

// ✅ وكلاء الشحن المعتمدون (feat/agents-v1)
router.get('/agents', agentController.adminListAgents);
router.post('/agents', agentController.adminCreateAgent);
router.post('/agents/:agentId/status', agentController.adminSetAgentStatus);
router.post('/agents/:agentId/tier-override', agentController.adminSetTierOverride);
router.post('/agents/:agentId/topup', financialLimiter, agentController.adminTopupInventory);
router.get('/agents/:agentId/purchases', agentController.adminListPurchases);
router.get('/agents/:agentId/summary', agentController.adminGetAgentSummary);
router.get('/agent-transfers', agentController.adminListTransfers);
router.get('/agent-reports', agentController.adminListReports);
router.post('/agent-reports/:transferId/resolve', agentController.adminResolveReport);

router.get('/transactions', adminController.getAllTransactions);

router.get('/gifts', adminController.getGifts);
router.post('/gifts', giftVideoUpload, adminController.saveGift);
router.put('/gifts/:giftId', giftVideoUpload, adminController.saveGift);
router.delete('/gifts/:giftId', adminController.deleteGift);
router.get('/cosmetics', adminController.getCosmetics);
// ✅ feat/bubble-frames: cosmeticAssetUpload (multer) فقط على create/update — frameFile/
// ornamentFile اختياريان كلاهما؛ تبقى آمنة تماماً مع الحفظ النصي العادي (بلا ملفات) كما كان،
// نفس نمط giftVideoUpload أعلاه بالضبط (multer يتجاوز صامتاً حين لا يوجد multipart/form-data)
router.post('/cosmetics', cosmeticAssetUpload, adminController.saveCosmetic);
router.put('/cosmetics/:itemId', cosmeticAssetUpload, adminController.saveCosmetic);
router.delete('/cosmetics/:itemId', adminController.deleteCosmetic);
// ✅ feat/daily-checkin: إعدادات هدايا الدخول اليومي (مستند واحد — جدول افتراضي/حملات/أيام خاصة)
router.get('/checkin-config', adminController.getCheckinConfig);
router.put('/checkin-config', adminController.saveCheckinConfig);

// ✅ feat/announcement-popups: نوافذ الإعلانات المنبثقة — announcementPopupUpload (multer)
// فقط على create/update (صورة اختيارية بالتحديث، إجبارية بالإنشاء — يُتحقَّق بالكنترولر)
router.get('/announcement-popups', announcementPopupController.adminListPopups);
router.post('/announcement-popups', announcementPopupUpload, announcementPopupController.adminCreatePopup);
router.put('/announcement-popups/:popupId', announcementPopupUpload, announcementPopupController.adminUpdatePopup);
router.delete('/announcement-popups/:popupId', announcementPopupController.adminDeletePopup);

// ✅ استوديو الإطارات — frameAssetUpload (multer) فقط على create/update (الوحيدان اللذان قد
// يحملان ملفاً مرفوعاً)؛ delete حذف ناعم بلا ملف، list بلا ملف
router.get('/frames', frameController.adminListFrames);
router.post('/frames', frameAssetUpload, frameController.adminCreateFrame);
router.put('/frames/:frameId', frameAssetUpload, frameController.adminUpdateFrame);
router.delete('/frames/:frameId', frameController.adminDeleteFrame);

router.get('/reports', adminController.getReports);
router.post('/reports/:reportId/resolve', adminController.resolveReport);
router.get('/investigate/:userId', adminController.getUserInvestigation);
router.get('/support-tickets', adminController.getSupportTickets);
router.post('/support-tickets/:ticketId/resolve', adminController.resolveSupportTicket);

router.get('/music-tracks', adminController.getMusicTracks);
router.post('/music-tracks', adminController.saveMusicTrack);
router.delete('/music-tracks/:trackId', adminController.deleteMusicTrack);

router.get('/suggestions', adminController.getSuggestions);
router.post('/suggestions/:suggestionId/resolve', adminController.resolveSuggestion);

router.get('/logs', adminController.getLogs);
router.get('/client-errors', adminController.getClientErrors);
router.get('/client-compat', adminController.getClientCompatStats);
router.get('/system-health', adminController.getSystemHealth);
router.post('/system-health/check-now', systemHealthCheckLimiter, adminController.runSystemHealthCheckNow);
router.get('/wallet-health', adminController.getWalletHealth);
router.post('/wallet-health/check-now', walletHealthCheckLimiter, adminController.runWalletHealthCheckNow);

// ✅ feat/live-hours-host-center: جدول مراجعة بسيط لحالة مسبح المضيفين بالأسبوع الحالي
router.get('/host-pool-this-week', adminController.getHostPoolThisWeek);

router.get('/settings', adminController.getSystemSettings);
router.post('/settings', adminController.updateSystemSettings);
router.post('/settings/sham-cash-help-image/:slot', receiptUpload, adminController.uploadShamCashHelpImage);

// ✅ feat/lucky-gifts، مُوسَّعة بـfeat/lucky-integrity-jackpot (نسخ، سجلّ، استئناف فئة موقوفة)
router.get('/lucky-gift/overview', adminController.getLuckyGiftOverview);
router.post('/lucky-gift/tiers', adminController.updateLuckyGiftTiers);
router.get('/lucky-gift/odds-history', adminController.getLuckyOddsHistory);
router.post('/lucky-gift/pool/:tier/seed', adminController.seedLuckyGiftPool);
router.post('/lucky-gift/pool/:tier/resume', adminController.resumeLuckyGiftTier);

// ✅ عطل الكمية المالي ×66 — قائمة كمية محرّك الكومبو قابلة للتعديل من لوحة الإدارة
router.post('/gift/combo-quantities', adminController.updateComboQuantities);

module.exports = router;
