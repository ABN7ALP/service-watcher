// ملف: adminController.luckyOddsVersion.test.js
// 🛡️ feat/lucky-integrity-jackpot (بند A2+A3): updateLuckyGiftTiers الجديدة تنشئ نسخة
// LuckyOddsVersion (لا تُعدِّل حقلاً بالمكان)، ترفض نفس حالات luckyOddsValidation، وresumeLuckyGiftTier
// يُعيد فتح فئة أوقفها الاحتياطي تلقائياً
const LuckyOddsVersion = require('../../models/LuckyOddsVersion');
const LuckyGiftPool = require('../../models/LuckyGiftPool');
const Gift = require('../../models/Gift');
const AdminLog = require('../../models/AdminLog');
const adminController = require('../adminController');

function mockRes() {
    return { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
}
function mockReq(overrides) {
    return { admin: { _id: 'admin1' }, params: {}, body: {}, query: {}, ip: '127.0.0.1', ...overrides };
}

const VALID_ODDS = [
    { multiplier: 0, ppm: 581_220 }, { multiplier: 1, ppm: 250_000 }, { multiplier: 2, ppm: 120_000 },
    { multiplier: 5, ppm: 45_000 }, { multiplier: 10, ppm: 3_200 }, { multiplier: 50, ppm: 500 }, { multiplier: 100, ppm: 80 }
];

describe('updateLuckyGiftTiers — نسخة جديدة غير قابلة للتعديل', () => {
    afterEach(() => jest.restoreAllMocks());

    test('جدول صالح + سبب: يُنشئ نسخة جديدة (v1) ويسجّل AdminLog', async () => {
        jest.spyOn(LuckyOddsVersion, 'findOne').mockReturnValue({ sort: () => Promise.resolve(null) });
        jest.spyOn(LuckyOddsVersion, 'updateMany').mockResolvedValue({});
        const createSpy = jest.spyOn(LuckyOddsVersion, 'create').mockImplementation(async (doc) => ({ ...doc, _id: 'v1' }));
        const logSpy = jest.spyOn(AdminLog, 'logAction').mockResolvedValue({});

        const req = mockReq({ body: { tier: 'normal', odds: VALID_ODDS, hostPct: 0.10, roomPct: 0.02, poolPct: 0.80, reason: 'تعديل اختباري' } });
        const res = mockRes();
        await adminController.updateLuckyGiftTiers(req, res);

        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
        expect(createSpy).toHaveBeenCalled();
        expect(createSpy.mock.calls[0][0]).toMatchObject({ tier: 'normal', version: 1, reason: 'تعديل اختباري' });
        expect(logSpy).toHaveBeenCalledWith(expect.objectContaining({ action: 'create_lucky_odds_version' }));
    });

    test('بلا سبب: يُرفَض 400 ولا يُنشئ أي نسخة', async () => {
        const createSpy = jest.spyOn(LuckyOddsVersion, 'create');
        const req = mockReq({ body: { tier: 'normal', odds: VALID_ODDS, hostPct: 0.10, roomPct: 0.02, poolPct: 0.80, reason: '' } });
        const res = mockRes();
        await adminController.updateLuckyGiftTiers(req, res);

        expect(res.status).toHaveBeenCalledWith(400);
        expect(createSpy).not.toHaveBeenCalled();
    });

    test('مجموع ppm ≠ 1,000,000: يُرفَض 400', async () => {
        const req = mockReq({ body: { tier: 'normal', odds: [{ multiplier: 0, ppm: 500_000 }], hostPct: 0.10, roomPct: 0.02, poolPct: 0.80, reason: 'سبب' } });
        const res = mockRes();
        await adminController.updateLuckyGiftTiers(req, res);
        expect(res.status).toHaveBeenCalledWith(400);
    });

    test('فئة غير صالحة: يُرفَض 400', async () => {
        const req = mockReq({ body: { tier: 'invalid', odds: VALID_ODDS, hostPct: 0.10, roomPct: 0.02, poolPct: 0.80, reason: 'سبب' } });
        const res = mockRes();
        await adminController.updateLuckyGiftTiers(req, res);
        expect(res.status).toHaveBeenCalledWith(400);
    });
});

// أعلى مضاعف بـVALID_ODDS أعلاه هو ×100 — الحد الأدنى الآمن لكل هدية = سعرها × 100 (راجع ensureReserveForUnit)
function mockCheapestGiftPrice(price) {
    const chain = { sort: () => chain, select: () => chain, session: () => chain, lean: () => Promise.resolve(price == null ? null : { price }) };
    return jest.spyOn(Gift, 'findOne').mockReturnValue(chain);
}

describe('resumeLuckyGiftTier', () => {
    afterEach(() => jest.restoreAllMocks());

    test('الاحتياطي فوق الحد الأدنى: يُعيد paused إلى false ويسجّل AdminLog', async () => {
        jest.spyOn(LuckyGiftPool, 'getOrCreate').mockResolvedValue({ tier: 'normal', paused: true, poolBalance: 1_000_000 });
        jest.spyOn(LuckyOddsVersion, 'getActive').mockResolvedValue({ version: 1, odds: VALID_ODDS });
        mockCheapestGiftPrice(1); // الحد الأدنى = 1×100 = 100 ≤ 1,000,000
        const updateSpy = jest.spyOn(LuckyGiftPool, 'findOneAndUpdate').mockResolvedValue({ tier: 'normal', paused: false });
        const logSpy = jest.spyOn(AdminLog, 'logAction').mockResolvedValue({});

        const req = mockReq({ params: { tier: 'normal' } });
        const res = mockRes();
        await adminController.resumeLuckyGiftTier(req, res);

        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
        expect(updateSpy).toHaveBeenCalledWith({ tier: 'normal' }, expect.objectContaining({ $set: { paused: false, pausedReason: '', pausedAt: null } }), expect.anything());
        expect(logSpy).toHaveBeenCalledWith(expect.objectContaining({ action: 'lucky_tier_resume' }));
    });

    // 🛡️ PR #200 review (بند 2): استئناف فئة لا يغطيها الصندوق بعد يُعيد إيقافها فوراً عند أول
    // وحدة — يُرفَض الاستئناف نفسه بدل ذلك، مع إظهار المبلغ الناقص بالضبط
    test('الاحتياطي ما زال دون الحد الأدنى: يُرفَض 400 ولا يُستأنَف، ويُظهر المبلغ الناقص', async () => {
        jest.spyOn(LuckyGiftPool, 'getOrCreate').mockResolvedValue({ tier: 'medium', paused: true, poolBalance: 50_000 });
        jest.spyOn(LuckyOddsVersion, 'getActive').mockResolvedValue({ version: 1, odds: VALID_ODDS });
        mockCheapestGiftPrice(1_000); // الحد الأدنى = 1,000×100 = 100,000 > 50,000
        const updateSpy = jest.spyOn(LuckyGiftPool, 'findOneAndUpdate');
        const logSpy = jest.spyOn(AdminLog, 'logAction').mockResolvedValue({});

        const req = mockReq({ params: { tier: 'medium' } });
        const res = mockRes();
        await adminController.resumeLuckyGiftTier(req, res);

        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
            success: false, code: 'RESERVE_TOO_LOW', minSafeReserve: 100_000, poolBalance: 50_000, missing: 50_000
        }));
        expect(updateSpy).not.toHaveBeenCalled();
        expect(logSpy).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'lucky_tier_resume' }));
    });
});
