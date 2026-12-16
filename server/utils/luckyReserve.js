// ملف: luckyReserve.js
// 🛡️ feat/lucky-integrity-jackpot (بند A4+A7) + PR #200 review (بند 1 — BLOCKER):
// الإصدار الأول كان يفحص "qty×price×أعلى مضاعف" لكامل الدفعة دفعة واحدة، فطلب كبير من مستخدم
// واحد (مثلاً 200×1000××1000) كان يرفض الدفعة كلها ويُوقف الفئة بالكامل لكل المستخدمين. الآن:
// الفحص لكل وحدة لحظة خصمها فعلياً (راجع الحلقة بـgiftController.settleLuckyComboClaimInner)
// — توقّف الحلقة قبل خصم الوحدة التي لا يغطيها الاحتياطي وتُعيد ما تم فعلاً، بلا رمي/إجهاض كامل
// المعاملة. الفئة لا تتوقف كلياً إلا لو الاحتياطي لا يغطي حتى أرخص هدية نشِطة بالفئة (يعني مشكلة
// حقيقية بالصندوق لا مجرد طلب كبير من مستخدم واحد)
const LuckyGiftPool = require('../models/LuckyGiftPool');
const AdminLog = require('../models/AdminLog');
const Gift = require('../models/Gift');

async function getCheapestActiveLuckyPrice(tier, session) {
    const cheapest = await Gift.findOne({ isActive: true, 'lucky.tier': tier })
        .sort({ price: 1 })
        .select('price')
        .session(session || null)
        .lean();
    return cheapest ? cheapest.price : null;
}

async function getMostExpensiveActiveLuckyPrice(tier, session) {
    const priciest = await Gift.findOne({ isActive: true, 'lucky.tier': tier })
        .sort({ price: -1 })
        .select('price')
        .session(session || null)
        .lean();
    return priciest ? priciest.price : null;
}

// ✅ الحد الأدنى للاحتياطي الذي يجب أن تحمله الفئة كي لا تتعرض للإيقاف التلقائي: أرخص هدية نشِطة
// بالفئة × أعلى مضاعف بجدولها. يُستخدم هنا لقرار الإيقاف، وبالإدارة لعرض تحذير "دون الحد الأدنى"
async function getTierMinSafeReserve({ tier, oddsTable, session }) {
    const maxMultiplier = Math.max(...oddsTable.odds.map(o => o.multiplier));
    const cheapestPrice = await getCheapestActiveLuckyPrice(tier, session);
    if (cheapestPrice == null) return { maxMultiplier, minSafeReserve: 0, cheapestPrice: null };
    return { maxMultiplier, minSafeReserve: cheapestPrice * maxMultiplier, cheapestPrice };
}

// ✅ "الاحتياطي الموصى به" لعرضه بالإدارة: أغلى هدية نشِطة بالفئة × أعلى مضاعف — أي احتياطي يغطي
// أي طلب مفرد مهما كانت الهدية المختارة، لا الحد الأدنى الذي يمنع الإيقاف فقط
async function getTierRecommendedReserve({ tier, oddsTable, session }) {
    const maxMultiplier = Math.max(...oddsTable.odds.map(o => o.multiplier));
    const priciestPrice = await getMostExpensiveActiveLuckyPrice(tier, session);
    if (priciestPrice == null) return { maxMultiplier, recommendedReserve: 0, priciestPrice: null };
    return { maxMultiplier, recommendedReserve: priciestPrice * maxMultiplier, priciestPrice };
}

// ✅ يُستدعى لكل وحدة على حدة داخل حلقة الدفعة، قبل خصمها مباشرة. يرمي RESERVE_TOO_LOW لو
// الاحتياطي لا يغطي هذه الوحدة بالذات (المستدعي يوقف الحلقة بـbreak، لا يُجهض المعاملة كلها).
// الإيقاف الكامل للفئة + تنبيه الإدارة الحرج يحدثان فقط لو حتى أرخص هدية بالفئة غير مغطاة.
async function ensureReserveForUnit({ tier, price, oddsTable, session }) {
    const pool = await LuckyGiftPool.getOrCreate(tier, session);
    if (pool.paused) {
        throw Object.assign(new Error(`هدايا الحظ لفئة "${tier}" متوقفة مؤقتاً لمراجعة إدارية — حاول لاحقاً`), { code: 'LUCKY_TIER_PAUSED' });
    }
    const maxMultiplier = Math.max(...oddsTable.odds.map(o => o.multiplier));
    const requiredReserve = price * maxMultiplier;
    if (pool.poolBalance >= requiredReserve) {
        return { maxMultiplier, requiredReserve, poolBalance: pool.poolBalance };
    }

    const { minSafeReserve, cheapestPrice } = await getTierMinSafeReserve({ tier, oddsTable, session });
    if (cheapestPrice != null && pool.poolBalance < minSafeReserve) {
        // ✅ أفضل مجهود: إيقاف الفئة + تنبيه سجلّ الإدارة لا يُفشلان رفض هذه الوحدة أبداً لو فشلا
        try {
            await LuckyGiftPool.findOneAndUpdate(
                { tier, paused: false },
                { $set: { paused: true, pausedAt: new Date(), pausedReason: `احتياطي غير كافٍ حتى لأرخص هدية بالفئة: مطلوب ${minSafeReserve}، المتاح ${pool.poolBalance}` } }
            );
            await AdminLog.logAction({ admin: null, action: 'lucky_tier_auto_paused', details: { tier, minSafeReserve, poolBalance: pool.poolBalance, cheapestPrice }, severity: 'critical' });
        } catch (alertError) {
            console.error('[LUCKY RESERVE] فشل إيقاف الفئة/تنبيه الإدارة:', alertError);
        }
        throw Object.assign(new Error('صندوق الجوائز لا يغطي هذه الفئة حالياً، حاول لاحقاً'), { code: 'RESERVE_TOO_LOW' });
    }

    // ✅ الفئة سليمة (تغطي أرخص هدية فيها)، لكن هذا الطلب تحديداً أكبر من الاحتياطي المتاح الآن —
    // لا إيقاف للفئة، فقط تحذير إداري غير حرج + رفض هذه الوحدة لإيقاف الحلقة عند هذه النقطة
    try {
        await AdminLog.logAction({ admin: null, action: 'lucky_reserve_warning', details: { tier, requiredReserve, poolBalance: pool.poolBalance, price }, severity: 'warning' });
    } catch (alertError) {
        console.error('[LUCKY RESERVE] فشل تسجيل تحذير الاحتياطي:', alertError);
    }
    throw Object.assign(new Error('صندوق الجوائز لا يغطي وحدات إضافية من هذه الدفعة الآن'), { code: 'RESERVE_TOO_LOW' });
}

module.exports = { ensureReserveForUnit, getTierMinSafeReserve, getTierRecommendedReserve };
