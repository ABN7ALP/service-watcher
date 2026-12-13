const crypto = require('crypto');
const LuckyGiftPool = require('../models/LuckyGiftPool');
const LuckyGiftDailyCap = require('../models/LuckyGiftDailyCap');

/**
 * قرعة آمنة (crypto، لا Math.random) على جدول احتمالات فئة واحدة. odds: [{multiplier, probability}]
 * بمجموع احتمالات 100 (مُتحقَّق منه مسبقاً عند حفظ الإعدادات — راجع SystemSettings.validateLuckyGiftTier).
 * يُحوّل كل احتمال إلى شريحة على خط 0..100 ويسحب نقطة عشوائية موزونة بالتساوي (32-bit uniform).
 */
// 🛡️ مراجعة PR #193 (بند 1): سحب محدَّد مسبقاً لأغراض الاختبار/لقطات الشاشة فقط — لا يُغيَّر
// جدول الاحتمالات الحقيقي إطلاقاً لإظهار نتيجة معيّنة، بل يُستبدَل السحب العشوائي نفسه، ومقفول
// تماماً خلف NODE_ENV==='test' (لا تأثير له ولا استدعاء ممكن له بالإنتاج بأي حال)
let __forcedMultiplier = null;
function __setForcedMultiplierForTests(multiplier) {
    if (process.env.NODE_ENV !== 'test') throw new Error('__setForcedMultiplierForTests: للاختبارات فقط');
    __forcedMultiplier = multiplier;
}

function drawMultiplier(odds) {
    if (process.env.NODE_ENV === 'test' && __forcedMultiplier !== null) {
        return odds.some(o => o.multiplier === __forcedMultiplier) ? __forcedMultiplier : odds[odds.length - 1].multiplier;
    }
    const r = (crypto.randomBytes(4).readUInt32BE(0) / 0x100000000) * 100;
    let cumulative = 0;
    for (const row of odds) {
        cumulative += row.probability;
        if (r < cumulative) return row.multiplier;
    }
    return odds[odds.length - 1].multiplier; // ✅ شبكة أمان لخطأ تقريب عائم نادر عند الحافة
}

/**
 * أكبر مضاعف بجدول الفئة لا يتجاوز drawnMultiplier وربحه (price×m) لا يتجاوز maxAffordable —
 * "تخفيض لأكبر مضاعف يحتمله الصندوق" بالضبط كما بالمواصفة، لا قصّاً حسابياً للقيمة النهائية.
 * المضاعف 0 متاح دوماً بأي جدول فئة فمخرج هذه الدالة مضمون الوجود (قد يكون 0/ربح 0)
 */
function downgradeToAffordable(odds, drawnMultiplier, price, maxAffordable) {
    const candidates = odds.map(o => o.multiplier).filter(m => m <= drawnMultiplier).sort((a, b) => b - a);
    for (const m of candidates) {
        const win = price * m;
        if (win <= maxAffordable) return { multiplier: m, win };
    }
    return { multiplier: 0, win: 0 };
}

/**
 * يقرأ صندوق الفئة + سقف المستخدم اليومي (فرشاً كاملاً داخل معاملة المستدعي)، يخفّض الربح
 * المسحوب لأكبر مضاعف يحتمله الثلاثي (perWinCap/السقف اليومي المتبقي/رصيد الصندوق)، ثم يحجز
 * الربح النهائي ذرّياً من الصندوق ومن السقف اليومي معاً. 🛡️ أمان التزامن: القراءة والكتابة هنا
 * بنفس معاملة Mongo الحقيقية للمستدعي — أي طلب آخر يلمس صندوق الفئة أو سقف هذا المستخدم/اليوم
 * بالتوازي يُسقِط إحدى المعاملتين بتضارب كتابة حقيقي (code 112)، فتُعاد كل الدالة المستدعية من
 * جديد تلقائياً (session.withTransaction) بقراءة طرية — لا اعتماد على شرط $gte وحده (نفس نمط
 * computeCoinSpendSplit/purchaseFrame بهذا المشروع)
 */
async function drawAndReserveWin({ tier, odds, price, perWinCap, dailyWinCap, userId, session }) {
    const drawnMultiplier = drawMultiplier(odds);

    const pool = await LuckyGiftPool.getOrCreate(tier, session);
    const date = LuckyGiftDailyCap.todayKey();
    const dailyCap = await LuckyGiftDailyCap.getOrCreate(userId, tier, date, session);

    const dailyRemaining = Math.max(0, dailyWinCap - dailyCap.totalWin);
    const maxAffordable = Math.min(perWinCap, dailyRemaining, pool.poolBalance);

    const { multiplier: paidMultiplier, win } = downgradeToAffordable(odds, drawnMultiplier, price, maxAffordable);

    if (win > 0) {
        const poolUpdate = await LuckyGiftPool.findOneAndUpdate(
            { tier, poolBalance: { $gte: win } },
            { $inc: { poolBalance: -win } },
            { session }
        );
        if (!poolUpdate) throw Object.assign(new Error('صندوق الجوائز غير كافٍ حالياً'), { code: 'LUCKY_POOL_RACE' });

        const capUpdate = await LuckyGiftDailyCap.findOneAndUpdate(
            { user: userId, tier, date, totalWin: { $lte: dailyWinCap - win } },
            { $inc: { totalWin: win } },
            { session }
        );
        if (!capUpdate) throw Object.assign(new Error('السقف اليومي للربح استُهلِك حالياً'), { code: 'LUCKY_CAP_RACE' });
    }

    return { drawnMultiplier, paidMultiplier, winAmount: win };
}

module.exports = { drawMultiplier, downgradeToAffordable, drawAndReserveWin, __setForcedMultiplierForTests };
