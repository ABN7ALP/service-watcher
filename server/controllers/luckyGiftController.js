// ملف: luckyGiftController.js
// ✅ feat/lucky-gifts: مسار إرسال "الهدية المحظوظة" — مسار مالي مستقل تماماً عن giftController
// العادي (لا GiftLog عادي، لا تأثير على معارك PK/دعم الغرفة/نادي المعجبين بهذه المرحلة — راجع
// وصف نطاق PR). كل خصم/ربح/حصة يمر عبر walletService.post ضمن معاملة Mongo واحدة فقط.
const mongoose = require('mongoose');
const Gift = require('../models/Gift');
const User = require('../models/User');
const VoiceRoom = require('../models/VoiceRoom');
const SystemSettings = require('../models/SystemSettings');
const LuckyGiftLog = require('../models/LuckyGiftLog');
const walletService = require('../utils/walletService');
const linkageService = require('../utils/linkageService');
const { drawAndReserveWin } = require('../utils/luckyGiftEngine');

const LUCKY_TIERS = ['normal', 'medium', 'premium'];

// ✅ حساب مباشر من birthDate بدل الاعتماد على virtual "age" بنموذج User — نفس حساب الـvirtual
// بالضبط، لكن يعمل على أي مستند (حقيقي أو مُختبَر) طالما يحمل birthDate
function computeAge(birthDate) {
    if (!birthDate) return null;
    const today = new Date();
    const b = new Date(birthDate);
    let age = today.getFullYear() - b.getFullYear();
    const m = today.getMonth() - b.getMonth();
    if (m < 0 || (m === 0 && today.getDate() < b.getDate())) age--;
    return age;
}

// ✅ قواعد/نسب الفئة — نُعلِن الاحتمالات علناً قريباً من نقطة الشراء (طلب غوغل)، بلا أي تسريب
// لحالة الصندوق الداخلية (balance) أو السقف المُستهلَك فعلياً لأي مستخدم
exports.getLuckyGiftRules = async (req, res) => {
    try {
        const { tier } = req.params;
        if (!LUCKY_TIERS.includes(tier)) {
            return res.status(400).json({ status: 'fail', message: 'فئة غير صالحة' });
        }
        const settings = await SystemSettings.getSettings();
        const cfg = settings.luckyGiftTiers && settings.luckyGiftTiers[tier];
        if (!cfg) return res.status(404).json({ status: 'fail', message: 'فئة غير مُعدَّة' });

        res.status(200).json({
            status: 'success',
            data: {
                tier,
                odds: cfg.odds,
                perWinCap: cfg.perWinCap,
                dailyWinCap: cfg.dailyWinCap,
                hostPct: cfg.hostPct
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

        if (!receiverId || !giftId) {
            return res.status(400).json({ status: 'fail', message: 'بيانات الإرسال غير مكتملة' });
        }
        if (senderId === receiverId) {
            return res.status(400).json({ status: 'fail', message: 'لا يمكنك إرسال هدية لنفسك' });
        }

        const [sender, receiver, gift] = await Promise.all([
            User.findById(senderId).select('username profileImage socketId birthDate blockedUsers'),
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
        const settings = await SystemSettings.getSettings();
        const cfg = settings.luckyGiftTiers && settings.luckyGiftTiers[tier];
        if (!cfg) return res.status(500).json({ status: 'fail', message: 'إعدادات فئة الحظ غير متاحة' });

        const price = gift.discountedPrice || gift.price;
        const cleanRoomId = (roomId && mongoose.Types.ObjectId.isValid(roomId)) ? roomId : null;
        // ✅ "حصة الغرفة/الوكالة" = مالك الغرفة (VoiceRoom.host) عندما يختلف عن طرفي الهدية —
        // لا مفهوم "وكالة" مالي مستقل بهذا المشروع حالياً (راجع وصف النطاق بالـPR)
        const room = cleanRoomId ? await VoiceRoom.findById(cleanRoomId).select('host') : null;
        const roomOwnerId = (room && room.host && room.host.toString() !== receiverId && room.host.toString() !== senderId)
            ? room.host.toString() : null;

        const linked = await linkageService.areLinked(senderId, receiverId);

        const session = await mongoose.startSession();
        let luckyLog, drawResult;
        try {
            await session.withTransaction(async () => {
                const { fromBonus, fromLucky, fromPaid } = await walletService.computeCoinSpendSplit(senderId, price, session);

                drawResult = await drawAndReserveWin({
                    tier, odds: cfg.odds, price, perWinCap: cfg.perWinCap, dailyWinCap: cfg.dailyWinCap,
                    userId: senderId, session
                });

                const created = await LuckyGiftLog.create([{
                    sender: senderId, receiver: receiverId, gift: gift._id, tier, price,
                    drawnMultiplier: drawResult.drawnMultiplier, paidMultiplier: drawResult.paidMultiplier,
                    winAmount: drawResult.winAmount, room: cleanRoomId
                }], { session });
                luckyLog = created[0];

                const entries = [];
                if (fromBonus > 0) entries.push({ user: senderId, wallet: 'coins_bonus', delta: -fromBonus, type: 'lucky_send', refType: 'LuckyGiftLog', refId: luckyLog._id, idempotencyKey: `${luckyLog._id}:send-bonus` });
                if (fromLucky > 0) entries.push({ user: senderId, wallet: 'coins_lucky', delta: -fromLucky, type: 'lucky_send', refType: 'LuckyGiftLog', refId: luckyLog._id, idempotencyKey: `${luckyLog._id}:send-lucky` });
                if (fromPaid > 0) entries.push({ user: senderId, wallet: 'coins_paid', delta: -fromPaid, type: 'lucky_send', refType: 'LuckyGiftLog', refId: luckyLog._id, idempotencyKey: `${luckyLog._id}:send-paid` });

                // ✅ حصة المضيف: ألماس قابل للسحب لو مصدره مدفوع أو ربح حظ سابق (يُعامَل كالمدفوع
                // عند إعادة إهدائه)، ترويجي لو مصدره بونص — وكلاهما ترويجي دوماً لحساب مرتبط
                // بالمرسل (نفس منطق buildGiftWalletEntries العادي)
                const hostFromBonus = Math.round(fromBonus * cfg.hostPct);
                const hostFromCash = Math.round((fromLucky + fromPaid) * cfg.hostPct);
                if (linked) {
                    const hostAmount = hostFromBonus + hostFromCash;
                    if (hostAmount > 0) entries.push({ user: receiverId, wallet: 'beans_p', delta: hostAmount, type: 'lucky_host_share', refType: 'LuckyGiftLog', refId: luckyLog._id, idempotencyKey: `${luckyLog._id}:host`, meta: { linked: true } });
                } else {
                    if (hostFromCash > 0) entries.push({ user: receiverId, wallet: 'beans_w', delta: hostFromCash, type: 'lucky_host_share', refType: 'LuckyGiftLog', refId: luckyLog._id, idempotencyKey: `${luckyLog._id}:host-w` });
                    if (hostFromBonus > 0) entries.push({ user: receiverId, wallet: 'beans_p', delta: hostFromBonus, type: 'lucky_host_share', refType: 'LuckyGiftLog', refId: luckyLog._id, idempotencyKey: `${luckyLog._id}:host-p` });
                }

                if (roomOwnerId) {
                    const roomFromBonus = Math.round(fromBonus * cfg.roomPct);
                    const roomFromCash = Math.round((fromLucky + fromPaid) * cfg.roomPct);
                    if (roomFromCash > 0) entries.push({ user: roomOwnerId, wallet: 'beans_w', delta: roomFromCash, type: 'lucky_room_share', refType: 'LuckyGiftLog', refId: luckyLog._id, idempotencyKey: `${luckyLog._id}:room-w` });
                    if (roomFromBonus > 0) entries.push({ user: roomOwnerId, wallet: 'beans_p', delta: roomFromBonus, type: 'lucky_room_share', refType: 'LuckyGiftLog', refId: luckyLog._id, idempotencyKey: `${luckyLog._id}:room-p` });
                }

                if (drawResult.winAmount > 0) {
                    // ✅ ربح الحظ coins_lucky دوماً (طلب صريح بمراجعة PR): قابل لإعادة الإهداء مثل
                    // المدفوع تماماً (المستلم يحصل beans_w)، لكن الفائز نفسه لا يملك أي مسار سحب مباشر لكوينزه
                    entries.push({ user: senderId, wallet: 'coins_lucky', delta: drawResult.winAmount, type: 'lucky_win', refType: 'LuckyGiftLog', refId: luckyLog._id, idempotencyKey: `${luckyLog._id}:win` });
                }

                if (entries.length > 0) await walletService.post(entries, session);
            });
        } catch (txError) {
            if (txError.code === 'INSUFFICIENT_FUNDS') {
                return res.status(400).json({ status: 'fail', message: `رصيد الكوينز غير كافٍ (تحتاج ${price} كوينز)` });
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
            multiplier: drawResult.paidMultiplier, winAmount: drawResult.winAmount,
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
