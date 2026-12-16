// ملف: luckyReserve.test.js
// 🛡️ feat/lucky-integrity-jackpot (بند A4): "الضمان قبل الخصم" — يرفض الدفعة بأكملها (قبل أي
// خصم فعلي، المستدعي لم يلمس محفظة أحد بعد) حين لا يغطي الصندوق أسوأ احتمال نظري للدفعة، ويوقف
// الفئة تلقائياً + يُنشئ تنبيه إدارة. لا يُخفِّض الربح أبداً — يرفض الطلب بالكامل فقط
const LuckyGiftPool = require('../../models/LuckyGiftPool');
const AdminLog = require('../../models/AdminLog');
const { ensureReserveForBatch } = require('../luckyReserve');

const ODDS_TABLE = { version: 1, odds: [{ multiplier: 0, ppm: 999_000 }, { multiplier: 100, ppm: 1_000 }] };

describe('ensureReserveForBatch', () => {
    afterEach(() => jest.restoreAllMocks());

    test('الاحتياطي كافٍ (qty×price×أعلى مضاعف ≤ الصندوق): يمر بلا رفض', async () => {
        jest.spyOn(LuckyGiftPool, 'getOrCreate').mockResolvedValue({ tier: 'normal', paused: false, poolBalance: 100_000 });
        await expect(ensureReserveForBatch({ tier: 'normal', price: 10, qty: 5, oddsTable: ODDS_TABLE, session: {} }))
            .resolves.toMatchObject({ maxMultiplier: 100, requiredReserve: 5000 });
    });

    test('الاحتياطي غير كافٍ: يُرفَض (RESERVE_TOO_LOW) قبل أي خصم، ويوقف الفئة تلقائياً', async () => {
        jest.spyOn(LuckyGiftPool, 'getOrCreate').mockResolvedValue({ tier: 'normal', paused: false, poolBalance: 100 });
        const updateSpy = jest.spyOn(LuckyGiftPool, 'findOneAndUpdate').mockResolvedValue({ tier: 'normal', paused: true });
        jest.spyOn(AdminLog, 'logAction').mockResolvedValue({});

        await expect(ensureReserveForBatch({ tier: 'normal', price: 10, qty: 5, oddsTable: ODDS_TABLE, session: {} }))
            .rejects.toMatchObject({ code: 'RESERVE_TOO_LOW' });

        expect(updateSpy).toHaveBeenCalledWith(
            { tier: 'normal', paused: false },
            expect.objectContaining({ $set: expect.objectContaining({ paused: true }) })
        );
    });

    test('فئة مُوقَفة مسبقاً: تُرفَض فوراً (LUCKY_TIER_PAUSED) حتى لو الصندوق كافٍ الآن', async () => {
        jest.spyOn(LuckyGiftPool, 'getOrCreate').mockResolvedValue({ tier: 'normal', paused: true, poolBalance: 1_000_000 });
        await expect(ensureReserveForBatch({ tier: 'normal', price: 10, qty: 1, oddsTable: ODDS_TABLE, session: {} }))
            .rejects.toMatchObject({ code: 'LUCKY_TIER_PAUSED' });
    });

    test('فشل إيقاف الفئة/تنبيه الإدارة لا يُسقِط رفض الطلب نفسه (أفضل مجهود)', async () => {
        jest.spyOn(LuckyGiftPool, 'getOrCreate').mockResolvedValue({ tier: 'normal', paused: false, poolBalance: 0 });
        jest.spyOn(LuckyGiftPool, 'findOneAndUpdate').mockRejectedValue(new Error('db down'));
        jest.spyOn(AdminLog, 'logAction').mockRejectedValue(new Error('log down'));
        jest.spyOn(console, 'error').mockImplementation(() => {});

        await expect(ensureReserveForBatch({ tier: 'normal', price: 10, qty: 1, oddsTable: ODDS_TABLE, session: {} }))
            .rejects.toMatchObject({ code: 'RESERVE_TOO_LOW' });
    });
});
