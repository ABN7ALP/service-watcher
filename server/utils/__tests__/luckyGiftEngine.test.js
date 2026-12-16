// ملف: luckyGiftEngine.test.js
// 🛡️ feat/lucky-integrity-jackpot (مبدأ المالك الصريح): "ربح مسحوب لا يُصفَّر ولا يُخفَّض أبداً
// بعد السحب — نفس الجدول للجميع دوماً". يختبر هذا الملف: (1) "المُنفِق الثقيل" (heavy spender)
// يحصل على كامل ربحه المسحوب دوماً طالما الصندوق يغطيه (لا perWinCap يُخفِّضه بعد اليوم)، (2)
// الربح = price × multiplier بالضبط، لا أي قيمة مُقرَّبة/مُخفَّضة، (3) حجز الصندوق الذرّي يرفض
// (لا يُخفِّض) حين لا يكفي الصندوق — المستدعي (luckyReserve.ensureReserveForBatch) هو من يضمن
// عدم الوصول لهذه الحالة أصلاً؛ هذا الاختبار يُثبِت أن الكود هنا نفسه لا "يُصلِح" الأمر بتخفيض
const { drawAndReserveWin } = require('../luckyGiftEngine');
const LuckyGiftPool = require('../../models/LuckyGiftPool');
const LuckySeed = require('../../models/LuckySeed');
const provablyFair = require('../provablyFair');

function chainable(value) {
    const p = Promise.resolve(value);
    p.session = () => p;
    return p;
}

const HIGH_ROLLER_TABLE = {
    version: 7,
    odds: [{ multiplier: 0, ppm: 500_000 }, { multiplier: 1000, ppm: 500_000 }] // نصف السحبات ×1000 — فئة اختبار متطرّفة عمداً
};

describe('drawAndReserveWin — المُنفِق الثقيل يحصل على كامل ربحه المسحوب دوماً (لا perWinCap بعد اليوم)', () => {
    afterEach(() => jest.restoreAllMocks());

    test('ربح ضخم (price × ×1000) يُدفَع بالكامل حين يكفيه الصندوق — لا تخفيض لأي قيمة أقل', async () => {
        const price = 50_000; // مستخدم "ثقيل" يرسل هدية غالية
        jest.spyOn(LuckyGiftPool, 'findOneAndUpdate').mockImplementation((filter, update) =>
            chainable({ tier: 'premium', poolBalance: (price * 1000 + 1) + update.$inc.poolBalance })
        );
        jest.spyOn(LuckySeed, 'consumeNonce').mockResolvedValue({ serverSeed: 's', serverSeedHash: 'h', clientSeed: 'c', nonce: 0 });
        jest.spyOn(provablyFair, 'rollPpm').mockReturnValue(999_999); // ✅ يقع بالشريحة الثانية (×1000) حتماً

        const result = await drawAndReserveWin({ tier: 'premium', oddsTable: HIGH_ROLLER_TABLE, price, userId: 'heavy-spender', session: {} });

        expect(result.multiplier).toBe(1000);
        expect(result.winAmount).toBe(price * 1000); // ✅ القيمة الكاملة بالضبط، لا أقل
    });

    test('الصندوق لا يكفي الربح المسحوب بالضبط: يُرفَض (LUCKY_POOL_RACE) ولا يُخفَّض لقيمة جزئية', async () => {
        const price = 10;
        jest.spyOn(LuckyGiftPool, 'findOneAndUpdate').mockResolvedValue(null); // شرط $gte بالقاعدة الحقيقية يرفض الآن (الصندوق 5 فقط، أقل من الربح 10×1000)
        jest.spyOn(LuckySeed, 'consumeNonce').mockResolvedValue({ serverSeed: 's', serverSeedHash: 'h', clientSeed: 'c', nonce: 0 });
        jest.spyOn(provablyFair, 'rollPpm').mockReturnValue(999_999);

        await expect(
            drawAndReserveWin({ tier: 'premium', oddsTable: HIGH_ROLLER_TABLE, price, userId: 'u1', session: {} })
        ).rejects.toMatchObject({ code: 'LUCKY_POOL_RACE' });
    });

    test('لا ربح (×0): لا مساس بالصندوق إطلاقاً', async () => {
        const updateSpy = jest.spyOn(LuckyGiftPool, 'findOneAndUpdate').mockResolvedValue(null);
        jest.spyOn(LuckySeed, 'consumeNonce').mockResolvedValue({ serverSeed: 's', serverSeedHash: 'h', clientSeed: 'c', nonce: 0 });
        jest.spyOn(provablyFair, 'rollPpm').mockReturnValue(0); // ✅ يقع بالشريحة الأولى (×0)

        const result = await drawAndReserveWin({ tier: 'premium', oddsTable: HIGH_ROLLER_TABLE, price: 10, userId: 'u1', session: {} });

        expect(result.multiplier).toBe(0);
        expect(result.winAmount).toBe(0);
        expect(updateSpy).not.toHaveBeenCalled(); // ✅ لا كتابة على الصندوق إطلاقاً لربح صفر
    });
});
