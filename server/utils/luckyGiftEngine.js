const LuckyGiftPool = require('../models/LuckyGiftPool');
const LuckySeed = require('../models/LuckySeed');
// ✅ require الوحدة كاملة لا destructuring — jest.spyOn(provablyFair, 'rollPpm') بالاختبارات
// يستبدل خاصية الوحدة نفسها وقت النداء، لا تُلتَقط دالة قديمة ثابتة وقت التحميل
const provablyFair = require('./provablyFair');

// 🛡️ feat/lucky-integrity-jackpot (مبدأ المالك الصريح): "ما تُظهره صفحة القواعد هو بالضبط ما
// يُدفَع — ربح مسحوب لا يُصفَّر ولا يُخفَّض أبداً بعد السحب". هذا الملف أُعيدت كتابته بالكامل:
// لا perWinCap ولا downgradeToAffordable (كانا يُخفِّضان الربح المسحوب فعلياً بصمت — بالضبط ما
// رُفض بـPR #199 للسقف اليومي، ويُرفض الآن جذرياً هنا أيضاً لكل تخفيض بعد السحب). الضمان الوحيد
// الآن هو "قبل الخصم": luckyReserve.ensureReserveForUnit يرفض الوحدة قبل خصمها لو لم يحتمل
// الصندوق أسوأ احتمال نظري لها — فلا يصل التنفيذ هنا أصلاً لو كان الاحتياطي غير كافٍ لهذي الوحدة
async function drawAndReserveWin({ tier, oddsTable, price, userId, session }) {
    const { serverSeed, serverSeedHash, clientSeed, nonce } = await LuckySeed.consumeNonce(userId, session);
    const roll = provablyFair.rollPpm(serverSeed, clientSeed, nonce, 'lucky');
    const multiplier = provablyFair.pickMultiplier(oddsTable.odds, roll);
    const win = price * multiplier;

    if (win > 0) {
        // 🛡️ أمان تزامن: شرط $gte ذرّي + تضارب كتابة حقيقي بمعاملة Mongo (نفس نمط purchaseFrame) —
        // هذا يجب ألا يُرفَض عملياً أبداً بفضل ensureReserveForUnit المسبق؛ لو رُفض فعلاً (تزامن
        // دفعتين كبيرتين معاً) تُسقَط المعاملة بأكملها (لا جزء منها يُلتزَم)، فلا "خصم ثم تصفير"
        const poolUpdate = await LuckyGiftPool.findOneAndUpdate(
            { tier, poolBalance: { $gte: win } },
            { $inc: { poolBalance: -win } },
            { session }
        );
        if (!poolUpdate) throw Object.assign(new Error('صندوق الجوائز غير كافٍ حالياً'), { code: 'LUCKY_POOL_RACE' });
    }

    return {
        multiplier, winAmount: win, roll, nonce,
        tableVersion: oddsTable.version, serverSeedHash,
        clientSeed
    };
}

module.exports = { drawAndReserveWin };
