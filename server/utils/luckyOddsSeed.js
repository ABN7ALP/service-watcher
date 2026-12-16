// ملف: luckyOddsSeed.js
// 🛡️ feat/lucky-integrity-jackpot: ترحيل تلقائي (مرة واحدة فعلياً، idempotent) لقيم SystemSettings
// .luckyGiftTiers القديمة (نسب مئوية عشرية) إلى أول نسخة ppm صحيحة بـLuckyOddsVersion، بلا أي
// تدخّل إداري يدوي مطلوب — تُستدعى كسقوط آمن من getActiveOddsTable عند عدم وجود نسخة بعد فقط
const LuckyOddsVersion = require('../models/LuckyOddsVersion');

const LEGACY_DEFAULTS = {
    normal: { odds: [[0, 58.122], [1, 25], [2, 12], [5, 4.5], [10, 0.32], [50, 0.05], [100, 0.008]], hostPct: 0.10, roomPct: 0.02, poolPct: 0.80 },
    medium: { odds: [[0, 57.563], [1, 25], [2, 12], [5, 5], [10, 0.4], [50, 0.03], [100, 0.005], [500, 0.002]], hostPct: 0.10, roomPct: 0.02, poolPct: 0.83 },
    // 🛡️ PR #200 review (بند 2): poolPct كان 86٪ — host(10)+room(2)+pool(86)=98٪ يتجاوز هامش
    // المنصة الأدنى (3٪، أي host+room+pool≤97٪) ويُرفَض الآن بـluckyOddsValidation — 85٪ تضبطه بالضبط
    premium: { odds: [[0, 57.50825], [1, 25], [2, 12], [5, 5], [10, 0.4], [50, 0.08], [100, 0.01], [500, 0.0015], [1000, 0.00025]], hostPct: 0.10, roomPct: 0.02, poolPct: 0.85 }
};

// ✅ يحوِّل نسب مئوية عشرية إلى ppm صحيح يجمع 1,000,000 بالضبط دوماً: كل الصفوف تُقرَّب عادياً،
// وأوّل صف (×0 دوماً هنا — الصف الأكثر احتمالاً وغير المؤثِّر على الاحتمالات النادرة) يمتصّ أي
// فارق تقريب متبقٍّ، بدل رمي خطأ لو كانت النسبة الأصلية (كـ57.50825٪) لا تقبل القسمة الصحيحة
function percentOddsToPpm(rows) {
    const converted = rows.map(([multiplier, probabilityPct]) => ({ multiplier, ppm: Math.round(probabilityPct * 10000) }));
    const sumRest = converted.slice(1).reduce((s, r) => s + r.ppm, 0);
    converted[0].ppm = 1_000_000 - sumRest;
    return converted;
}

async function ensureDefaultOddsVersion(tier, kind = 'base') {
    const existing = await LuckyOddsVersion.findOne({ tier, kind }).sort({ version: -1 });
    if (existing) return existing;
    const legacy = LEGACY_DEFAULTS[tier];
    const odds = percentOddsToPpm(legacy.odds);
    const rtpPpm = odds.reduce((s, r) => s + r.multiplier * r.ppm, 0);
    return LuckyOddsVersion.createVersion({
        tier, kind, odds, hostPct: legacy.hostPct, roomPct: legacy.roomPct, poolPct: legacy.poolPct, rtpPpm,
        reason: 'ترحيل تلقائي من القيم الافتراضية القديمة (feat/lucky-integrity-jackpot)', createdBy: null
    });
}

// ✅ نقطة القراءة الموحَّدة لأي جدول نشِط — تزرع الافتراضي تلقائياً فقط للجداول الأساسية
// (kind='base'): لا يوجد افتراضي لساعة الحظ، فيجب أن يُعدَّه إداري صراحة قبل أي جدولة
async function getActiveTable(tier, kind = 'base') {
    const active = await LuckyOddsVersion.getActive(tier, kind);
    if (active) return active;
    if (kind === 'base') return ensureDefaultOddsVersion(tier, kind);
    return null;
}

module.exports = { ensureDefaultOddsVersion, percentOddsToPpm, getActiveTable, LEGACY_DEFAULTS };
