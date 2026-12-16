// ملف: luckySpendLimit.js
// 🛡️ feat/lucky-integrity-jackpot (بند A7): سقف إنفاق يومي اختياري (يضبطه المستخدم نفسه) —
// يحظر الشراء (الخصم) فقط قبل حدوثه، لا يُسقِط أي ربح مكسوب أبداً. يُستدعى قبل أي خصم فعلي،
// بنفس معاملة المستدعي، ويُحدِّث العدّاد ذرّياً فقط بعد التأكد أن الدفعة بأكملها ضمن السقف
const LuckyDailySpend = require('../models/LuckyDailySpend');

async function enforceDailySpendLimit({ userId, dailyLimit, batchCost, session }) {
    if (!dailyLimit || dailyLimit <= 0) return; // بلا سقف مضبوط

    const day = LuckyDailySpend.todayKey();
    const row = await LuckyDailySpend.getOrCreate(userId, day, session);
    if (row.spentCoins + batchCost > dailyLimit) {
        throw Object.assign(
            new Error(`تجاوزت سقف إنفاقك اليومي على هدايا الحظ (${dailyLimit.toLocaleString('en-US')} كوينز) — عدِّله من إعداداتك إن أردت`),
            { code: 'DAILY_SPEND_LIMIT' }
        );
    }
    await LuckyDailySpend.findOneAndUpdate({ user: userId, day }, { $inc: { spentCoins: batchCost } }, { session });
}

module.exports = { enforceDailySpendLimit };
