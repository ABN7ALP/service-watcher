// ملف: luckySpendLimit.test.js
// 🛡️ feat/lucky-integrity-jackpot (بند A7): يحظر الشراء فقط عند تجاوز السقف اليومي — لا علاقة
// له بأي ربح؛ بلا سقف مضبوط (null/0) لا يفعل شيئاً إطلاقاً
const LuckyDailySpend = require('../../models/LuckyDailySpend');
const { enforceDailySpendLimit } = require('../luckySpendLimit');

describe('enforceDailySpendLimit', () => {
    afterEach(() => jest.restoreAllMocks());

    test('بلا سقف مضبوط: يمر بلا أي قراءة/كتابة', async () => {
        const getOrCreateSpy = jest.spyOn(LuckyDailySpend, 'getOrCreate');
        await enforceDailySpendLimit({ userId: 'u1', dailyLimit: null, batchCost: 100000, session: {} });
        expect(getOrCreateSpy).not.toHaveBeenCalled();
    });

    test('الدفعة ضمن السقف المتبقي: تمر وتُحدِّث العدّاد', async () => {
        jest.spyOn(LuckyDailySpend, 'getOrCreate').mockResolvedValue({ spentCoins: 300 });
        const updateSpy = jest.spyOn(LuckyDailySpend, 'findOneAndUpdate').mockResolvedValue({});
        await enforceDailySpendLimit({ userId: 'u1', dailyLimit: 1000, batchCost: 500, session: {} });
        expect(updateSpy).toHaveBeenCalledWith(
            expect.objectContaining({ user: 'u1' }),
            { $inc: { spentCoins: 500 } },
            { session: {} }
        );
    });

    test('الدفعة تتجاوز السقف المتبقي: تُرفَض (DAILY_SPEND_LIMIT) قبل أي تحديث', async () => {
        jest.spyOn(LuckyDailySpend, 'getOrCreate').mockResolvedValue({ spentCoins: 900 });
        const updateSpy = jest.spyOn(LuckyDailySpend, 'findOneAndUpdate');
        await expect(enforceDailySpendLimit({ userId: 'u1', dailyLimit: 1000, batchCost: 200, session: {} }))
            .rejects.toMatchObject({ code: 'DAILY_SPEND_LIMIT' });
        expect(updateSpy).not.toHaveBeenCalled();
    });
});
