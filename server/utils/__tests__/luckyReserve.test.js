// ملف: luckyReserve.test.js
// 🛡️ PR #200 review (بند 1 — BLOCKER): الفحص الآن لكل وحدة بمفردها، لا لكامل الدفعة. دفعة كبيرة
// من مستخدم واحد تتوقف عند الوحدة التي لا يغطيها الاحتياطي فقط (بلا رمي يُسقِط كل الدفعة)، ولا
// تُوقِف الفئة كاملةً أبداً إلا لو حتى أرخص هدية نشِطة بالفئة غير مغطاة فعلياً
const LuckyGiftPool = require('../../models/LuckyGiftPool');
const AdminLog = require('../../models/AdminLog');
const Gift = require('../../models/Gift');
const { ensureReserveForUnit } = require('../luckyReserve');

const ODDS_TABLE = { version: 1, odds: [{ multiplier: 0, ppm: 999_000 }, { multiplier: 100, ppm: 1_000 }] };

function mockCheapestGiftPrice(price) {
    const chain = { sort: () => chain, select: () => chain, session: () => chain, lean: () => Promise.resolve(price == null ? null : { price }) };
    return jest.spyOn(Gift, 'findOne').mockReturnValue(chain);
}

describe('ensureReserveForUnit', () => {
    afterEach(() => jest.restoreAllMocks());

    test('الاحتياطي كافٍ لهذه الوحدة (price×أعلى مضاعف ≤ الصندوق): يمر بلا رفض، بلا استعلام عن أرخص هدية', async () => {
        jest.spyOn(LuckyGiftPool, 'getOrCreate').mockResolvedValue({ tier: 'normal', paused: false, poolBalance: 100_000 });
        const findOneSpy = jest.spyOn(Gift, 'findOne');
        await expect(ensureReserveForUnit({ tier: 'normal', price: 10, oddsTable: ODDS_TABLE, session: {} }))
            .resolves.toMatchObject({ maxMultiplier: 100, requiredReserve: 1000 });
        expect(findOneSpy).not.toHaveBeenCalled();
    });

    test('الاحتياطي غير كافٍ لهذه الوحدة لكن يغطي أرخص هدية بالفئة: يُرفَض بلا إيقاف الفئة', async () => {
        jest.spyOn(LuckyGiftPool, 'getOrCreate').mockResolvedValue({ tier: 'normal', paused: false, poolBalance: 5_000 });
        mockCheapestGiftPrice(1); // أرخص هدية بسعر 1 → الحد الأدنى الآمن = 1×100 = 100 ≤ 5000
        const updateSpy = jest.spyOn(LuckyGiftPool, 'findOneAndUpdate').mockResolvedValue({});
        const logSpy = jest.spyOn(AdminLog, 'logAction').mockResolvedValue({});

        await expect(ensureReserveForUnit({ tier: 'normal', price: 1000, oddsTable: ODDS_TABLE, session: {} }))
            .rejects.toMatchObject({ code: 'RESERVE_TOO_LOW' });

        expect(updateSpy).not.toHaveBeenCalled();
        expect(logSpy).toHaveBeenCalledWith(expect.objectContaining({ action: 'lucky_reserve_warning' }));
    });

    test('الاحتياطي لا يغطي حتى أرخص هدية بالفئة: يوقف الفئة تلقائياً + تنبيه حرج', async () => {
        jest.spyOn(LuckyGiftPool, 'getOrCreate').mockResolvedValue({ tier: 'normal', paused: false, poolBalance: 50 });
        mockCheapestGiftPrice(10); // الحد الأدنى الآمن = 10×100 = 1000 > 50
        const updateSpy = jest.spyOn(LuckyGiftPool, 'findOneAndUpdate').mockResolvedValue({ tier: 'normal', paused: true });
        const logSpy = jest.spyOn(AdminLog, 'logAction').mockResolvedValue({});

        await expect(ensureReserveForUnit({ tier: 'normal', price: 10, oddsTable: ODDS_TABLE, session: {} }))
            .rejects.toMatchObject({ code: 'RESERVE_TOO_LOW' });

        expect(updateSpy).toHaveBeenCalledWith(
            { tier: 'normal', paused: false },
            expect.objectContaining({ $set: expect.objectContaining({ paused: true }) })
        );
        expect(logSpy).toHaveBeenCalledWith(expect.objectContaining({ action: 'lucky_tier_auto_paused' }));
    });

    test('لا هدية نشِطة بالفئة إطلاقاً: يُعامَل كتحذير دفعة فقط (لا إيقاف فئة بلا معيار حقيقي)', async () => {
        jest.spyOn(LuckyGiftPool, 'getOrCreate').mockResolvedValue({ tier: 'normal', paused: false, poolBalance: 0 });
        mockCheapestGiftPrice(null);
        const updateSpy = jest.spyOn(LuckyGiftPool, 'findOneAndUpdate').mockResolvedValue({});
        jest.spyOn(AdminLog, 'logAction').mockResolvedValue({});

        await expect(ensureReserveForUnit({ tier: 'normal', price: 10, oddsTable: ODDS_TABLE, session: {} }))
            .rejects.toMatchObject({ code: 'RESERVE_TOO_LOW' });
        expect(updateSpy).not.toHaveBeenCalled();
    });

    test('فئة مُوقَفة مسبقاً: تُرفَض فوراً (LUCKY_TIER_PAUSED) حتى لو الصندوق كافٍ الآن', async () => {
        jest.spyOn(LuckyGiftPool, 'getOrCreate').mockResolvedValue({ tier: 'normal', paused: true, poolBalance: 1_000_000 });
        const findOneSpy = jest.spyOn(Gift, 'findOne');
        await expect(ensureReserveForUnit({ tier: 'normal', price: 10, oddsTable: ODDS_TABLE, session: {} }))
            .rejects.toMatchObject({ code: 'LUCKY_TIER_PAUSED' });
        expect(findOneSpy).not.toHaveBeenCalled();
    });

    test('فشل إيقاف الفئة/تنبيه الإدارة لا يُسقِط رفض الطلب نفسه (أفضل مجهود)', async () => {
        jest.spyOn(LuckyGiftPool, 'getOrCreate').mockResolvedValue({ tier: 'normal', paused: false, poolBalance: 0 });
        mockCheapestGiftPrice(10);
        jest.spyOn(LuckyGiftPool, 'findOneAndUpdate').mockRejectedValue(new Error('db down'));
        jest.spyOn(AdminLog, 'logAction').mockRejectedValue(new Error('log down'));
        jest.spyOn(console, 'error').mockImplementation(() => {});

        await expect(ensureReserveForUnit({ tier: 'normal', price: 10, oddsTable: ODDS_TABLE, session: {} }))
            .rejects.toMatchObject({ code: 'RESERVE_TOO_LOW' });
    });
});
