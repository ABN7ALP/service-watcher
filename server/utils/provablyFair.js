// ملف: provablyFair.js
// 🛡️ feat/lucky-integrity-jackpot (بند A5): كل سحبة حظ تُحدَّد بصيغة provably-fair قياسية
// (نفس أسلوب Stake/منصّات القمار المرخَّصة): roll = HMAC-SHA256(serverSeed, `${clientSeed}:${nonce}:${cursor}`)
// → نأخذ كل 4 بايت من الهضم كـuint32، ونرفض (rejection sampling) أي قيمة تقع فوق أكبر مضاعف
// صحيح لـ1,000,000 كي لا يميل التوزيع نحو القيم الصغيرة (انحياز modulo) — نفس المبدأ المعياري
// لتحويل مدى عشوائي كبير لمدى [0, PPM_SCALE) متساوي الاحتمال بالضبط. serverSeed لا يُكشَف إلا
// بعد تدويره (rotateSeed بـluckySeedService.js) حتى لا يستطيع المستخدم توقّع سحباته القادمة
const crypto = require('crypto');

const PPM_SCALE = 1_000_000;
// ✅ أكبر مضاعف لـ2^32 لا يتجاوز PPM_SCALE — أي uint32 قيمته ≥ هذا الحد يُرفَض ويُعاد السحب
// (بزيادة cursor) بدل استخدام modulo مباشرة الذي كان سيُحابي القيم الصغيرة بفارق تقريب بسيط
const REJECTION_LIMIT = Math.floor(0x100000000 / PPM_SCALE) * PPM_SCALE;

function generateServerSeed() {
    return crypto.randomBytes(32).toString('hex');
}

function hashServerSeed(serverSeed) {
    return crypto.createHash('sha256').update(serverSeed).digest('hex');
}

// 🛡️ مراجعة PR #193 (بند 1) المنقولة هنا: سحب محدَّد مسبقاً لأغراض الاختبار/لقطات الشاشة فقط —
// لا يُغيَّر الجدول نفسه إطلاقاً، فقط ناتج الهضم المحسوب فعلياً (fallback محدود الوصول عبر رمز
// حارس لمسار /lucky/__force-draw-for-tests — راجع giftRoutes.js)، مقفول خلف NODE_ENV==='test'
let __forcedRoll = null;
function __setForcedRollForTests(roll) {
    if (process.env.NODE_ENV !== 'test') throw new Error('__setForcedRollForTests: للاختبارات فقط');
    __forcedRoll = (roll === null || roll === undefined) ? null : Number(roll);
}

// domain: فضاء nonce منفصل لكل غرض سحب (مثلاً 'lucky' مقابل 'jackpot') كي لا تتشارك سحوبتان
// مختلفتان تماماً نفس تيار الأرقام رغم استخدام نفس serverSeed/clientSeed/nonce للمستخدم
function rollPpm(serverSeed, clientSeed, nonce, domain = 'lucky') {
    if (process.env.NODE_ENV === 'test' && __forcedRoll !== null) return __forcedRoll;
    for (let cursor = 0; cursor < 64; cursor++) {
        const hmac = crypto.createHmac('sha256', serverSeed)
            .update(`${domain}:${clientSeed}:${nonce}:${cursor}`)
            .digest();
        for (let offset = 0; offset + 4 <= hmac.length; offset += 4) {
            const value = hmac.readUInt32BE(offset);
            if (value < REJECTION_LIMIT) return value % PPM_SCALE;
        }
    }
    // 🛡️ شبكة أمان نظرية بحتة: احتمال الوصول لهذا السطر أقرب للصفر من أن يُحسَب (64 محاولة ×
    // 8 أجزاء 32-بت كل محاولة، كل جزء رافض باحتمال <0.03%) — لا يُفشِل السحبة، فقط يعيد استخدام
    // آخر قيمة بدل رمي خطأ يُعطِّل تجربة المستخدم
    const fallback = crypto.createHmac('sha256', serverSeed).update(`${domain}:${clientSeed}:${nonce}:fallback`).digest();
    return fallback.readUInt32BE(0) % PPM_SCALE;
}

// odds: [{multiplier, ppm}] مُرتَّبة بأي ترتيب، مجموع ppm = 1,000,000 بالضبط (مُتحقَّق منه عند
// الحفظ — راجع validateLuckyOddsTable). حدود تراكمية صحيحة بالكامل (لا كسور عشرية) فلا خطأ تقريب
function pickMultiplier(odds, roll) {
    let cumulative = 0;
    for (const row of odds) {
        cumulative += row.ppm;
        if (roll < cumulative) return row.multiplier;
    }
    return odds[odds.length - 1].multiplier;
}

module.exports = { PPM_SCALE, generateServerSeed, hashServerSeed, rollPpm, pickMultiplier, __setForcedRollForTests };
