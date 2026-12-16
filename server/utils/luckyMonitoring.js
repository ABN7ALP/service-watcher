// ملف: luckyMonitoring.js
// 🛡️ feat/lucky-integrity-jackpot (بند A6): RTP الفعلي (المسحوب فعلاً) مقابل RTP المُعلَن بالجدول
// النشِط، لكل فئة، على نوافذ ساعة/يوم/أسبوع — مع z-score لتمييز انحراف إحصائي طبيعي (عيّنة صغيرة
// وعدد قليل من السحبات الكبيرة النادرة) عن خلل حقيقي (مثل جدول محفوظ خطأً أو RNG معطوب)
const LuckyGiftLog = require('../models/LuckyGiftLog');
const { getActiveTable } = require('./luckyOddsSeed');

const WINDOWS = { hour: 60 * 60 * 1000, day: 24 * 60 * 60 * 1000, week: 7 * 24 * 60 * 60 * 1000 };
// ✅ |z| > 3 = انحراف يستحق تنبيهاً فعلياً (≈ 0.3٪ احتمال وقوعه صدفة لو كان النظام سليماً تماماً)
const Z_SCORE_ALERT_THRESHOLD = 3;

async function computeWindowStats(tier, sinceMs) {
    const rows = await LuckyGiftLog.aggregate([
        { $match: { tier, createdAt: { $gte: new Date(Date.now() - sinceMs) } } },
        { $group: { _id: null, n: { $sum: 1 }, sumM: { $sum: '$paidMultiplier' }, sumM2: { $sum: { $multiply: ['$paidMultiplier', '$paidMultiplier'] } }, sumWin: { $sum: '$winAmount' }, sumPrice: { $sum: '$price' } } }
    ]);
    return rows[0] || { n: 0, sumM: 0, sumM2: 0, sumWin: 0, sumPrice: 0 };
}

async function getTierMonitoring(tier) {
    const activeTable = await getActiveTable(tier, 'base');
    const expectedRtp = activeTable ? activeTable.rtpPpm / 1_000_000 : null;
    // ✅ تباين المضاعف النظري من الجدول نفسه — أساس z-score (لا حاجة لمحاكاة، صيغة مباشرة)
    const variance = activeTable
        ? activeTable.odds.reduce((s, r) => s + (r.ppm / 1_000_000) * r.multiplier * r.multiplier, 0) - expectedRtp * expectedRtp
        : null;

    const result = { tier, expectedRtp, windows: {} };
    for (const [label, ms] of Object.entries(WINDOWS)) {
        const stats = await computeWindowStats(tier, ms);
        const actualRtp = stats.n > 0 ? stats.sumM / stats.n : null;
        let zScore = null;
        if (actualRtp !== null && variance !== null && stats.n > 1) {
            const stderr = Math.sqrt(variance / stats.n);
            zScore = stderr > 0 ? (actualRtp - expectedRtp) / stderr : 0;
        }
        result.windows[label] = {
            draws: stats.n, actualRtp, zScore,
            alert: zScore !== null && Math.abs(zScore) > Z_SCORE_ALERT_THRESHOLD,
            totalWin: stats.sumWin, totalWagered: stats.sumPrice
        };
    }
    return result;
}

module.exports = { getTierMonitoring, Z_SCORE_ALERT_THRESHOLD };
