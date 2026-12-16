// ملف: luckyReserve.js
// 🛡️ feat/lucky-integrity-jackpot (بند A4+A7): فحوصات "قبل الخصم" لدفعة هدية حظ كاملة (وحدة
// واحدة أو دفعة كومبو qty وحدة) — يجب أن تُستدعى قبل أي خصم سعر فعلي بنفس المعاملة. لا تغيير
// لأي رصيد هنا، قراءة+تحقق فقط (الكتابة الوحيدة هي إيقاف الفئة عند رفض الاحتياطي، best-effort
// خارج معاملة المستدعي عمداً كي لا يُسقِطها تضارب كتابة لو حدث بالتوازي)
const LuckyGiftPool = require('../models/LuckyGiftPool');
const AdminLog = require('../models/AdminLog');

// ✅ "الاحتياطي ≥ qty×price×أعلى مضاعف بالجدول" — الضمان الأقصى النظري لهذه الدفعة مهما كانت
// نتيجة كل سحبة فيها فعلياً؛ يرفض كامل الدفعة قبل أي خصم لو لم يتحقق، بدل خصم وحدات ثم اكتشاف
// لاحقاً أن الصندوق لا يكفي ربحاً مسحوباً فعلاً (ما يرفضه المالك صراحة: "لا خصم ثم تصفير")
async function ensureReserveForBatch({ tier, price, qty, oddsTable, session }) {
    const pool = await LuckyGiftPool.getOrCreate(tier, session);
    if (pool.paused) {
        throw Object.assign(new Error(`هدايا الحظ لفئة "${tier}" متوقفة مؤقتاً لمراجعة إدارية — حاول لاحقاً`), { code: 'LUCKY_TIER_PAUSED' });
    }
    const maxMultiplier = Math.max(...oddsTable.odds.map(o => o.multiplier));
    const requiredReserve = price * qty * maxMultiplier;
    if (pool.poolBalance < requiredReserve) {
        // ✅ أفضل مجهود: إيقاف الفئة + تنبيه سجلّ الإدارة لا يُفشلان رفض الطلب نفسه أبداً لو فشلا
        try {
            await LuckyGiftPool.findOneAndUpdate(
                { tier, paused: false },
                { $set: { paused: true, pausedAt: new Date(), pausedReason: `احتياطي غير كافٍ: مطلوب ${requiredReserve} لدفعة بسعر ${price}×${qty}، المتاح ${pool.poolBalance}` } }
            );
            await AdminLog.logAction({ admin: null, action: 'lucky_tier_auto_paused', details: { tier, requiredReserve, poolBalance: pool.poolBalance, price, qty }, severity: 'critical' });
        } catch (alertError) {
            console.error('[LUCKY RESERVE] فشل إيقاف الفئة/تنبيه الإدارة:', alertError);
        }
        throw Object.assign(new Error('صندوق الجوائز لا يغطي هذه الدفعة حالياً، جرّب كمية أصغر أو لاحقاً'), { code: 'RESERVE_TOO_LOW' });
    }
    return { maxMultiplier, requiredReserve, poolBalance: pool.poolBalance };
}

module.exports = { ensureReserveForBatch };
