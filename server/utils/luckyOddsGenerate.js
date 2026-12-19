// ملف: luckyOddsGenerate.js
// ✅ v2 (طلب صريح — قاعدة التوليد لكل جدول مشتق: medium/premium/hot/welcome): يُحجِّم كل صفوف
// الجدول الأساسي غير الصفرية بنسبة target/الأساس، يقرِّبها، يضيف أي صفوف إضافية (×200/×500/...)،
// ثم يضبط صف ×1 وحده ليصل RTP الكلي للهدف بالضبط (±0 عملياً — لا ±0.01% تقريب متراكم)، وأخيراً
// صف ×0 = الباقي (1,000,000 - مجموع كل الصفوف الأخرى) — نفس فلسفة percentOddsToPpm بـluckyOddsSeed.js
const PPM_SCALE = 1_000_000;

const NORMAL_BASE_RTP_PCT = 78;
// ✅ الجدول الأساسي لفئة normal كما حُدِّد صراحة (v2 per-tap) — كل الجداول الأخرى تُشتَق منه
const NORMAL_V2_ROWS = [
    { multiplier: 0, ppm: 497960 }, { multiplier: 1, ppm: 350000 }, { multiplier: 2, ppm: 105000 },
    { multiplier: 3, ppm: 30000 }, { multiplier: 5, ppm: 12000 }, { multiplier: 10, ppm: 4000 },
    { multiplier: 20, ppm: 800 }, { multiplier: 50, ppm: 200 }, { multiplier: 100, ppm: 40 }
];

/**
 * يُولِّد جدولاً مشتقاً من normalRows عند RTP هدف مختلف (بالنسبة المئوية)، مع أي صفوف إضافية
 * (مثلاً ×200/×500/×1000 لـmedium/premium). baseRtpPct = RTP الجدول المصدر (78 لـnormal دوماً هنا).
 */
function generateDerivedTable(normalRows, targetRtpPct, extraRows = [], baseRtpPct = NORMAL_BASE_RTP_PCT) {
    const scale = targetRtpPct / baseRtpPct;
    const rows = normalRows
        .filter(r => r.multiplier !== 0)
        .map(r => ({ multiplier: r.multiplier, ppm: Math.round(r.ppm * scale) }));
    for (const extra of extraRows) rows.push({ multiplier: extra.multiplier, ppm: extra.ppm });

    const targetRtpPpm = Math.round(targetRtpPct / 100 * PPM_SCALE);
    const weightedSum = rows.reduce((s, r) => s + r.multiplier * r.ppm, 0);
    const diff = weightedSum - targetRtpPpm; // موجب = أعلى من الهدف، نُنقِص صف ×1 بمقداره
    const one = rows.find(r => r.multiplier === 1);
    if (!one) throw new Error('generateDerivedTable: لا يوجد صف ×1 لضبط RTP عليه');
    one.ppm -= diff;
    if (one.ppm < 0) throw new Error('generateDerivedTable: صف ×1 سالب بعد الضبط — راجع الصفوف الإضافية/الهدف');

    const nonZeroSum = rows.reduce((s, r) => s + r.ppm, 0);
    const zeroPpm = PPM_SCALE - nonZeroSum;
    if (zeroPpm < 0) throw new Error('generateDerivedTable: مجموع الصفوف غير الصفرية يتجاوز 1,000,000');

    const all = [{ multiplier: 0, ppm: zeroPpm }, ...rows].sort((a, b) => a.multiplier - b.multiplier);
    const sum = all.reduce((s, r) => s + r.ppm, 0);
    const rtpPpm = all.reduce((s, r) => s + r.multiplier * r.ppm, 0);
    if (sum !== PPM_SCALE) throw new Error(`generateDerivedTable: المجموع ${sum} ≠ 1,000,000`);
    return { odds: all, rtpPpm };
}

// ✅ الجداول الأساسية الثلاث (v2 per-tap) كما حُدِّدت صراحة — RTP بالضبط 78/81/84٪
const V2_BASE_TABLES = {
    normal: { odds: NORMAL_V2_ROWS, rtpPpm: NORMAL_V2_ROWS.reduce((s, r) => s + r.multiplier * r.ppm, 0) },
    medium: generateDerivedTable(NORMAL_V2_ROWS, 81, [{ multiplier: 200, ppm: 12 }, { multiplier: 500, ppm: 4 }]),
    premium: generateDerivedTable(NORMAL_V2_ROWS, 84, [{ multiplier: 200, ppm: 12 }, { multiplier: 500, ppm: 4 }, { multiplier: 1000, ppm: 2 }])
};

module.exports = { PPM_SCALE, NORMAL_V2_ROWS, generateDerivedTable, V2_BASE_TABLES };
