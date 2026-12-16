// ملف: luckySeedController.test.js
// 🛡️ feat/lucky-integrity-jackpot (بند A5): "تحقّق من النتائج" — سحبة ببذرة نشِطة (لم تُدوَّر
// بعد) غير قابلة للتحقّق بعد (serverSeed سرّي حتى يُكشَف)؛ سحبة ببذرة مكشوفة يُعاد حسابها
// بنفس صيغة HMAC ويُقارَن الناتج بالمُسجَّل فعلياً — أي اختلاف (سجلّ أو خوارزمية) يظهر هنا
const LuckySeed = require('../../models/LuckySeed');
const LuckyGiftLog = require('../../models/LuckyGiftLog');
const provablyFair = require('../../utils/provablyFair');
const luckySeedController = require('../luckySeedController');

function mockRes() {
    return { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
}
function mockReq(overrides) {
    return { user: { id: 'u1' }, params: {}, body: {}, query: {}, ...overrides };
}

describe('verifyDraw', () => {
    afterEach(() => jest.restoreAllMocks());

    test('البذرة لا تزال نشِطة (لم تُدوَّر بعد): verifiable=false بسبب واضح', async () => {
        jest.spyOn(LuckyGiftLog, 'findOne').mockResolvedValue({ serverSeedHash: 'active-hash', clientSeed: 'c', nonce: 1, roll: 123 });
        jest.spyOn(LuckySeed, 'getOrCreate').mockResolvedValue({ serverSeedHash: 'active-hash', revealed: [] });

        const req = mockReq({ params: { logId: 'log1' } });
        const res = mockRes();
        await luckySeedController.verifyDraw(req, res);

        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
            status: 'success', data: expect.objectContaining({ verifiable: false })
        }));
    });

    test('البذرة مكشوفة (دُوِّرت): يُعاد حساب roll بنفس serverSeed المكشوف ويُطابَق مع المُسجَّل', async () => {
        const realRoll = provablyFair.rollPpm('revealed-server-seed', 'client-x', 7, 'lucky');
        jest.spyOn(LuckyGiftLog, 'findOne').mockResolvedValue({
            serverSeedHash: 'revealed-hash', clientSeed: 'client-x', nonce: 7, roll: realRoll, tableVersion: 3
        });
        jest.spyOn(LuckySeed, 'getOrCreate').mockResolvedValue({
            serverSeedHash: 'current-active-hash',
            revealed: [{ serverSeed: 'revealed-server-seed', serverSeedHash: 'revealed-hash' }]
        });

        const req = mockReq({ params: { logId: 'log2' } });
        const res = mockRes();
        await luckySeedController.verifyDraw(req, res);

        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
            status: 'success', data: expect.objectContaining({ verifiable: true, matches: true, recordedRoll: realRoll, recomputedRoll: realRoll })
        }));
    });

    test('سجلّ مزوَّر/تالف (roll لا يطابق ناتج الصيغة الحقيقية): matches=false', async () => {
        jest.spyOn(LuckyGiftLog, 'findOne').mockResolvedValue({
            serverSeedHash: 'revealed-hash', clientSeed: 'client-x', nonce: 7, roll: 999999999 // قيمة مستحيلة/غير متطابقة
        });
        jest.spyOn(LuckySeed, 'getOrCreate').mockResolvedValue({
            serverSeedHash: 'current-active-hash',
            revealed: [{ serverSeed: 'revealed-server-seed', serverSeedHash: 'revealed-hash' }]
        });

        const req = mockReq({ params: { logId: 'log3' } });
        const res = mockRes();
        await luckySeedController.verifyDraw(req, res);

        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
            status: 'success', data: expect.objectContaining({ verifiable: true, matches: false })
        }));
    });

    test('سحبة لا تخص المستخدم الحالي: 404', async () => {
        jest.spyOn(LuckyGiftLog, 'findOne').mockResolvedValue(null);
        const req = mockReq({ params: { logId: 'not-mine' } });
        const res = mockRes();
        await luckySeedController.verifyDraw(req, res);
        expect(res.status).toHaveBeenCalledWith(404);
    });
});
