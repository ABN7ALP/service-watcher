// ملف: luckyOddsValidation.js
// 🛡️ feat/lucky-integrity-jackpot (بند A2): قاعدة التحقق الوحيدة لأي جدول احتمالات (عادي أو
// ساعة حظ) قبل إنشاء نسخة جديدة (LuckyOddsVersion.createVersion) — يرمي رسالة عربية واضحة
// لأول قاعدة تُنتهَك. كل الحسابات بأعداد صحيحة (ppm) لتفادي أي خطأ تقريب عائم قد يُمرِّر
// جدولاً مجموعه 999,999 أو 1,000,001 خطأً
const PPM_SCALE = 1_000_000;

// ✅ سقف RTP الأساسي (غير ساعة الحظ) لكل فئة — نفس قيم poolPct الافتراضية القديمة، تبقى
// قابلة للتعديل هنا فقط إداريّاً بمراجعة كود، لا من لوحة الإدارة (سقف أمان، لا رقم تسويقي)
const BASE_TIER_RTP_MAX = { normal: 0.80, medium: 0.83, premium: 0.86 };
// ✅ بند C (ساعة الحظ): سقف صلب 85% بصرف النظر عن الفئة — host 10% + room 2% + platform floor 3%
const LUCKY_HOUR_RTP_MAX = 0.85;

function validateOddsTable(tierKey, cfg, kind = 'base') {
    if (!cfg || !Array.isArray(cfg.odds) || cfg.odds.length === 0) {
        throw new Error(`فئة "${tierKey}": جدول الاحتمالات (odds) مطلوب`);
    }
    let sumPpm = 0, rtpPpm = 0;
    for (const row of cfg.odds) {
        const m = Number(row.multiplier), ppm = Number(row.ppm);
        if (!Number.isInteger(m) || m < 0 || !Number.isInteger(ppm) || ppm < 0) {
            throw new Error(`فئة "${tierKey}": مضاعف/ppm يجب أن يكونا عددين صحيحين غير سالبين`);
        }
        sumPpm += ppm;
        rtpPpm += m * ppm;
    }
    if (sumPpm !== PPM_SCALE) {
        throw new Error(`فئة "${tierKey}": مجموع ppm يجب أن يساوي 1,000,000 بالضبط (الحالي: ${sumPpm})`);
    }
    const rtp = rtpPpm / PPM_SCALE;

    const hostPct = Number(cfg.hostPct), roomPct = Number(cfg.roomPct), poolPct = Number(cfg.poolPct);
    if (![hostPct, roomPct, poolPct].every(Number.isFinite) || hostPct < 0 || roomPct < 0 || poolPct <= 0) {
        throw new Error(`فئة "${tierKey}": hostPct/roomPct/poolPct يجب أن تكون أرقاماً صالحة`);
    }

    const rtpMax = kind === 'luckyHour' ? LUCKY_HOUR_RTP_MAX : (BASE_TIER_RTP_MAX[tierKey] ?? 0.80);
    if (rtp > rtpMax) {
        throw new Error(`فئة "${tierKey}": RTP (${(rtp * 100).toFixed(3)}٪) يتجاوز الحد الأقصى المسموح (${(rtpMax * 100).toFixed(1)}٪)`);
    }
    if (rtp >= poolPct) {
        throw new Error(`فئة "${tierKey}": RTP المحسوبة (${(rtp * 100).toFixed(3)}٪) يجب أن تكون أقل من poolPct (${(poolPct * 100).toFixed(1)}٪)`);
    }
    if (hostPct + rtp * 0.70 > 0.80) {
        throw new Error(`فئة "${tierKey}": hostPct + RTP×0.70 (${((hostPct + rtp * 0.70) * 100).toFixed(2)}٪) يجب ألا يتجاوز 80٪`);
    }
    // 🛡️ PR #200 review (بند 2): هامش المنصة الحقيقي = 100٪ - (host+room+pool)، لا
    // 100٪ - (host+room+RTP) — poolPct نفسه (لا RTP المحسوبة منه) هو الحصة الفعلية المحجوزة،
    // فيُحتسَب هامش المنصة الأدنى (3٪) من مجموع hostPct+roomPct+poolPct مباشرة (premium
    // الحالي 10+2+86=98٪ كان يمر بالخطأ لأن rtp<poolPct دوماً، فيجب أن يُرفَض الآن)
    if (hostPct + roomPct + poolPct > 0.97) {
        throw new Error(`فئة "${tierKey}": host+room+pool (${((hostPct + roomPct + poolPct) * 100).toFixed(2)}٪) يجب ألا يتجاوز 97٪ (هامش المنصة 3٪ على الأقل)`);
    }
    if (!cfg.reason || !String(cfg.reason).trim()) {
        throw new Error(`فئة "${tierKey}": سبب التعديل مطلوب`);
    }

    return { rtp, rtpPpm, sumPpm };
}

module.exports = { validateOddsTable, PPM_SCALE, BASE_TIER_RTP_MAX, LUCKY_HOUR_RTP_MAX };
