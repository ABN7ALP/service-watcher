const crypto = require('crypto');
const LuckyGiftPool = require('../models/LuckyGiftPool');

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
 * يقرأ صندوق الفئة (فرشاً كاملاً داخل معاملة المستدعي)، يخفّض الربح المسحوب لأكبر مضاعف
 * يحتمله الثنائي (perWinCap/رصيد الصندوق)، ثم يحجزه ذرّياً من الصندوق. 🛡️ أمان التزامن: القراءة
 * والكتابة هنا بنفس معاملة Mongo الحقيقية للمستدعي — أي طلب آخر يلمس صندوق الفئة بالتوازي
 * يُسقِط إحدى المعاملتين بتضارب كتابة حقيقي (code 112)، فتُعاد كل الدالة المستدعية من جديد
 * تلقائياً (session.withTransaction) بقراءة طرية — لا اعتماد على شرط $gte وحده (نفس نمط
 * computeCoinSpendSplit/purchaseFrame بهذا المشروع)
 *
 * 🛡️ مراجعة المالك (PR #199): لا سقف يومي (dailyWinCap) هنا بعد الآن — كان يُصفِّر كل ربح
 * فعلي مسحوب (drawnMultiplier>0) بصمت بمجرد استهلاك المستخدم لسقفه اليومي، بينما السحبات
 * تستمر تُخصَم بكامل سعرها — أي "ربح حقيقي يُصفَّر" دون علم المستخدم، بالضبط ما رفضه المالك
 * صراحة. perWinCap (أقصى ربح بالمرة الواحدة) ورصيد الصندوق (لا يمكن دفع أكثر مما فيه) يبقيان:
 * كلاهما يُطبَّقان على نفس السحبة التي يُحتسَب لها الربح، لا يُسقِطان ربح سحبة مختلفة تماماً
 * وصلت لاحقاً فقط لأن سحبات سابقة "استهلكت" حصّة يومية وهمية. نظام النزاهة الكامل (جداول ppm
 * صحيحة، فحص الاحتياطي قبل الخصم، provably fair) يأتي لاحقاً بـfeat/lucky-integrity منفصلة.
 */
async function drawAndReserveWin({ tier, odds, price, perWinCap, userId, session }) {
    const drawnMultiplier = drawMultiplier(odds);

    const pool = await LuckyGiftPool.getOrCreate(tier, session);
    const maxAffordable = Math.min(perWinCap, pool.poolBalance);

    const { multiplier: paidMultiplier, win } = downgradeToAffordable(odds, drawnMultiplier, price, maxAffordable);

    if (win > 0) {
        const poolUpdate = await LuckyGiftPool.findOneAndUpdate(
            { tier, poolBalance: { $gte: win } },
            { $inc: { poolBalance: -win } },
            { session }
        );
        if (!poolUpdate) throw Object.assign(new Error('صندوق الجوائز غير كافٍ حالياً'), { code: 'LUCKY_POOL_RACE' });
    }

    return { drawnMultiplier, paidMultiplier, winAmount: win };
}

module.exports = { drawMultiplier, downgradeToAffordable, drawAndReserveWin, __setForcedMultiplierForTests };
