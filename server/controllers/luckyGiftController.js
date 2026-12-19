// ملف: luckyGiftController.js
// ✅ feat/lucky-gifts: مسار إرسال "الهدية المحظوظة" — مسار مالي مستقل تماماً عن giftController
// العادي (لا GiftLog عادي، لا تأثير على معارك PK/دعم الغرفة/نادي المعجبين بهذه المرحلة — راجع
// وصف نطاق PR). كل خصم/ربح/حصة يمر عبر walletService.post ضمن معاملة Mongo واحدة فقط.
const mongoose = require('mongoose');
const Gift = require('../models/Gift');
const User = require('../models/User');
const VoiceRoom = require('../models/VoiceRoom');
const linkageService = require('../utils/linkageService');
// ✅ fix/gift-send-batching: منطق الوحدة الواحدة (خصم+سحبة+حصص) استُخرج لـluckyGiftUnit.js،
// يُشاركه الآن هذا المسار الفردي ومسار الدفعة الجديد gift:combo (راجع تعليقها الكامل هناك)
const { applyLuckyUnit, computeAge } = require('../utils/luckyGiftUnit');
const { isGiftSendRateLimited } = require('../utils/giftRateLimiter');
const { getActiveTable } = require('../utils/luckyOddsSeed');
const { ensureReserveForUnit } = require('../utils/luckyReserve');
const { enforceDailySpendLimit } = require('../utils/luckySpendLimit');

const LUCKY_TIERS = ['normal', 'medium', 'premium'];

// ✅ قواعد/نسب الفئة — نُعلِن الاحتمالات علناً قريباً من نقطة الشراء (طلب غوغل)، بلا أي تسريب
// لحالة الصندوق الداخلية (balance) أو السقف المُستهلَك فعلياً لأي مستخدم
exports.getLuckyGiftRules = async (req, res) => {
    try {
        const { tier } = req.params;
        if (!LUCKY_TIERS.includes(tier)) {
            return res.status(400).json({ status: 'fail', message: 'فئة غير صالحة' });
        }
        const oddsTable = await getActiveTable(tier, 'base');
        if (!oddsTable) return res.status(404).json({ status: 'fail', message: 'فئة غير مُعدَّة' });

        res.status(200).json({
            status: 'success',
            data: {
                tier,
                version: oddsTable.version,
                odds: oddsTable.odds,
                rtp: oddsTable.rtpPpm / 1_000_000,
                hostPct: oddsTable.hostPct
            }
        });
    } catch (error) {
        console.error('[LUCKY GIFT] getLuckyGiftRules error:', error);
        res.status(500).json({ status: 'fail', message: 'حدث خطأ في الخادم' });
    }
};

exports.sendLuckyGift = async (req, res) => {
    try {
        const senderId = req.user.id;
        const { receiverId, giftId, roomId } = req.body;
        // ✅ v2 (ضغطة واحدة بكمية Q = سحبة واحدة، لا Q سحبة مستقلة): نفس حد الواجهة الأقصى
        // لشرائح الكمية (×999 — راجع gift-qty-segment بـapp.js)
        const qty = Math.max(1, Math.min(parseInt(req.body.quantity) || 1, 999));

        // ✅ fix/gift-send-batching: نفس السلّة المشتركة لكل مسارات إرسال الهدايا (راجع
        // giftRateLimiter.js) بدل financialLimiter الصارم جداً (12/10 دقائق) الذي كان يحظر أي
        // ضغط مستمر طبيعي على هدايا الحظ — المسار الموصى به الآن للضغط السريع هو gift:combo
        // (دفعات مُجمَّعة)، وهذا المسار الفردي يبقى محمياً بنفس السلّة لمن يناديه مباشرة
        if (isGiftSendRateLimited(senderId)) {
            return res.status(429).json({ status: 'fail', message: 'أنت ترسل الهدايا بسرعة كبيرة جداً، انتظر لحظة' });
        }

        if (!receiverId || !giftId) {
            return res.status(400).json({ status: 'fail', message: 'بيانات الإرسال غير مكتملة' });
        }
        if (senderId === receiverId) {
            return res.status(400).json({ status: 'fail', message: 'لا يمكنك إرسال هدية لنفسك' });
        }

        const [sender, receiver, gift] = await Promise.all([
            User.findById(senderId).select('username profileImage socketId birthDate blockedUsers luckyGiftDailyLimit'),
            User.findById(receiverId).select('username profileImage socketId blockedUsers isBot'),
            Gift.findById(giftId)
        ]);

        if (!sender) return res.status(401).json({ status: 'fail', message: 'يرجى تسجيل الدخول من جديد' });
        if (!receiver) return res.status(404).json({ status: 'fail', message: 'المستخدم غير موجود' });
        if (receiver.isBot) return res.status(403).json({ status: 'fail', message: 'لا يمكنك إرسال هدية لهذا الحساب' });
        if (!gift || !gift.isActive || !gift.lucky || !gift.lucky.tier) {
            return res.status(404).json({ status: 'fail', message: 'الهدية غير متوفرة حالياً' });
        }

        // 🛡️ هدايا الحظ تخضع لحد عمري بصرف النظر عن صغر المبلغ — بند صريح بالمواصفة: 18+ فقط
        const senderAge = computeAge(sender.birthDate);
        if (senderAge === null || senderAge < 18) {
            return res.status(403).json({ status: 'fail', message: 'هدايا الحظ متاحة لمن أتم 18 عاماً فقط' });
        }

        const senderBlocked = (sender.blockedUsers || []).map(id => id.toString());
        const receiverBlocked = (receiver.blockedUsers || []).map(id => id.toString());
        if (senderBlocked.includes(receiverId) || receiverBlocked.includes(senderId)) {
            return res.status(403).json({ status: 'fail', message: 'لا يمكنك إرسال هدية لهذا المستخدم' });
        }

        const tier = gift.lucky.tier;
        const oddsTable = await getActiveTable(tier, 'base');
        if (!oddsTable) return res.status(500).json({ status: 'fail', message: 'إعدادات فئة الحظ غير متاحة' });

        const unitPrice = gift.discountedPrice || gift.price;
        const price = unitPrice * qty; // ✅ v2: السعر الكلي لهذي السحبة الواحدة (المُراهَن + المُدفوع فعلاً)
        const cleanRoomId = (roomId && mongoose.Types.ObjectId.isValid(roomId)) ? roomId : null;
        // ✅ "حصة الغرفة/الوكالة" = مالك الغرفة (VoiceRoom.host) عندما يختلف عن طرفي الهدية —
        // لا مفهوم "وكالة" مالي مستقل بهذا المشروع حالياً (راجع وصف النطاق بالـPR)
        const room = cleanRoomId ? await VoiceRoom.findById(cleanRoomId).select('host') : null;
        const roomOwnerId = (room && room.host && room.host.toString() !== receiverId && room.host.toString() !== senderId)
            ? room.host.toString() : null;

        const linked = await linkageService.areLinked(senderId, receiverId);

        const session = await mongoose.startSession();
        let drawResult;
        try {
            await session.withTransaction(async () => {
                await ensureReserveForUnit({ tier, price, oddsTable, session });
                await enforceDailySpendLimit({ userId: senderId, dailyLimit: sender.luckyGiftDailyLimit, batchCost: price, session });
                drawResult = await applyLuckyUnit({
                    senderId, receiverId, roomOwnerId, tier, oddsTable, price, qty, linked, session, gift, roomId: cleanRoomId
                });
            });
        } catch (txError) {
            if (txError.code === 'INSUFFICIENT_FUNDS') {
                return res.status(400).json({ status: 'fail', message: `رصيد الكوينز غير كافٍ (تحتاج ${price} كوينز)` });
            }
            if (txError.code === 'RESERVE_TOO_LOW' || txError.code === 'LUCKY_TIER_PAUSED' || txError.code === 'DAILY_SPEND_LIMIT') {
                return res.status(400).json({ status: 'fail', message: txError.message });
            }
            throw txError;
        } finally {
            await session.endSession();
        }

        const freshSender = await User.findById(senderId).select('coins balance');
        const io = req.app.get('socketio');
        if (sender.socketId && io) {
            io.to(sender.socketId).emit('balanceUpdate', { newBalance: freshSender.balance, newCoins: freshSender.coins });
        }

        const resultPayload = {
            giftId: gift._id, giftName: gift.name, tier,
            senderId, senderUsername: sender.username,
            receiverId, receiverUsername: receiver.username,
            multiplier: drawResult.paidMultiplier, winAmount: drawResult.winAmount, qty,
            downgraded: drawResult.paidMultiplier !== drawResult.drawnMultiplier,
            roomId: cleanRoomId
        };

        // ✅ البث للغرفة/عالمياً فقط من ×10 فصاعداً (نفس تدرّج المؤثرات بالمواصفة) — ×0-×5 يبقى
        // أثرها على شاشة المرسل وحده (مُرجَعة فعلاً بـresultPayload أعلاه، لا حاجة لبث إضافي)
        if (io && drawResult.paidMultiplier >= 10) {
            if (cleanRoomId) io.to(`room-chat-${cleanRoomId}`).emit('luckyGift:roomResult', resultPayload);
            if (drawResult.paidMultiplier >= 500) io.emit('luckyGift:jackpot', resultPayload);
        }

        res.status(200).json({ status: 'success', data: resultPayload });
    } catch (error) {
        console.error('[LUCKY GIFT] sendLuckyGift error:', error);
        res.status(500).json({ status: 'fail', message: 'حدث خطأ في الخادم' });
    }
};
