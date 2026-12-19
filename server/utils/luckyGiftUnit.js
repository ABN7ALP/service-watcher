// ملف: luckyGiftUnit.js
// 🛡️ fix/gift-send-batching: منطق "وحدة إرسال هدية حظ واحدة" (خصم السعر + سحبة RNG + حصة
// المضيف/الوكالة + ربح الحظ) استُخرج هنا من luckyGiftController.sendLuckyGift الأصلية ليُشارَك
// حرفياً بين المسار الفردي (REST /lucky/send) ومسار الدفعة الجديد (gift:combo، qty وحدات مستقلة
// بنفس المعاملة — راجع settleLuckyComboClaimInner بـgiftController.js). لا تكرار لمنطق مالي
// حسّاس (حصص النسب المئوية) في مكانين قد ينحرفان عن بعضهما لاحقاً.
const walletService = require('./walletService');
const { drawAndReserveWin } = require('./luckyGiftEngine');

function computeAge(birthDate) {
    if (!birthDate) return null;
    const today = new Date();
    const b = new Date(birthDate);
    let age = today.getFullYear() - b.getFullYear();
    const m = today.getMonth() - b.getMonth();
    if (m < 0 || (m === 0 && today.getDate() < b.getDate())) age--;
    return age;
}

/**
 * ينفّذ وحدة إرسال هدية حظ واحدة كاملة: خصم ذرّي للسعر (يرمي INSUFFICIENT_FUNDS لو الرصيد لا
 * يكفي — المستدعي هو من يقرر وقف الحلقة عند هذا الخطأ لدعم "دفع جزئي بقدر المستطاع")، سحبة RNG،
 * سجلّ LuckyGiftLog، وحصص المضيف/الوكالة وربح الحظ. كل شيء عبر walletService.post ضمن
 * session المستدعي فقط — لا معاملة خاصة بها هنا.
 */
async function applyLuckyUnit({ senderId, receiverId, roomOwnerId, tier, oddsTable, price, qty, linked, session, gift, roomId, batchId }) {
    const LuckyGiftLog = require('../models/LuckyGiftLog');

    // ✅ v2 (ضغطة واحدة = سحبة واحدة): price هنا هو الكلي المُراهَن به فعلاً (سعر الوحدة × qty)
    // — المستدعي هو من يضرب السعر بـqty قبل الوصول هنا (راجع luckyGiftController.sendLuckyGift)
    const { fromBonus, fromLucky, fromPaid } = await walletService.computeCoinSpendSplit(senderId, price, session);
    const drawResult = await drawAndReserveWin({ tier, oddsTable, price, userId: senderId, session });

    const created = await LuckyGiftLog.create([{
        sender: senderId, receiver: receiverId, gift: gift._id, tier, price, qty: qty || 1,
        drawnMultiplier: drawResult.multiplier, paidMultiplier: drawResult.multiplier,
        winAmount: drawResult.winAmount, room: roomId || null,
        tableVersion: drawResult.tableVersion, serverSeedHash: drawResult.serverSeedHash,
        clientSeed: drawResult.clientSeed, nonce: drawResult.nonce, roll: drawResult.roll,
        batchId: batchId || null
    }], { session });
    const luckyLog = created[0];

    const entries = [];
    if (fromBonus > 0) entries.push({ user: senderId, wallet: 'coins_bonus', delta: -fromBonus, type: 'lucky_send', refType: 'LuckyGiftLog', refId: luckyLog._id, idempotencyKey: `${luckyLog._id}:send-bonus` });
    if (fromLucky > 0) entries.push({ user: senderId, wallet: 'coins_lucky', delta: -fromLucky, type: 'lucky_send', refType: 'LuckyGiftLog', refId: luckyLog._id, idempotencyKey: `${luckyLog._id}:send-lucky` });
    if (fromPaid > 0) entries.push({ user: senderId, wallet: 'coins_paid', delta: -fromPaid, type: 'lucky_send', refType: 'LuckyGiftLog', refId: luckyLog._id, idempotencyKey: `${luckyLog._id}:send-paid` });

    // ✅ حصة المضيف: ألماس قابل للسحب لو مصدره مدفوع أو ربح حظ سابق، ترويجي لو مصدره بونص —
    // وكلاهما ترويجي دوماً لحساب مرتبط بالمرسل (نفس منطق buildGiftWalletEntries العادي)
    const hostFromBonus = Math.round(fromBonus * oddsTable.hostPct);
    const hostFromCash = Math.round((fromLucky + fromPaid) * oddsTable.hostPct);
    if (linked) {
        const hostAmount = hostFromBonus + hostFromCash;
        if (hostAmount > 0) entries.push({ user: receiverId, wallet: 'beans_p', delta: hostAmount, type: 'lucky_host_share', refType: 'LuckyGiftLog', refId: luckyLog._id, idempotencyKey: `${luckyLog._id}:host`, meta: { linked: true } });
    } else {
        if (hostFromCash > 0) entries.push({ user: receiverId, wallet: 'beans_w', delta: hostFromCash, type: 'lucky_host_share', refType: 'LuckyGiftLog', refId: luckyLog._id, idempotencyKey: `${luckyLog._id}:host-w` });
        if (hostFromBonus > 0) entries.push({ user: receiverId, wallet: 'beans_p', delta: hostFromBonus, type: 'lucky_host_share', refType: 'LuckyGiftLog', refId: luckyLog._id, idempotencyKey: `${luckyLog._id}:host-p` });
    }

    if (roomOwnerId) {
        const roomFromBonus = Math.round(fromBonus * oddsTable.roomPct);
        const roomFromCash = Math.round((fromLucky + fromPaid) * oddsTable.roomPct);
        if (roomFromCash > 0) entries.push({ user: roomOwnerId, wallet: 'beans_w', delta: roomFromCash, type: 'lucky_room_share', refType: 'LuckyGiftLog', refId: luckyLog._id, idempotencyKey: `${luckyLog._id}:room-w` });
        if (roomFromBonus > 0) entries.push({ user: roomOwnerId, wallet: 'beans_p', delta: roomFromBonus, type: 'lucky_room_share', refType: 'LuckyGiftLog', refId: luckyLog._id, idempotencyKey: `${luckyLog._id}:room-p` });
    }

    if (drawResult.winAmount > 0) {
        // ✅ ربح الحظ coins_lucky دوماً: قابل لإعادة الإهداء مثل المدفوع تماماً، لكن الفائز نفسه لا يملك مسار سحب مباشر لكوينزه
        entries.push({ user: senderId, wallet: 'coins_lucky', delta: drawResult.winAmount, type: 'lucky_win', refType: 'LuckyGiftLog', refId: luckyLog._id, idempotencyKey: `${luckyLog._id}:win` });
    }

    if (entries.length > 0) await walletService.post(entries, session);

    return {
        drawnMultiplier: drawResult.multiplier,
        paidMultiplier: drawResult.multiplier,
        winAmount: drawResult.winAmount,
        luckyLogId: luckyLog._id
    };
}

module.exports = { applyLuckyUnit, computeAge };
