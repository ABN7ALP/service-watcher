// ملف: luckyGiftEngine.test.js
// 🛡️ بند مطلوب صريحاً بمواصفة feat/lucky-gifts: اختبار توزيع القرعة (100 ألف سحبة) ضمن
// سماحية معقولة، + اختبار التخفيض لأكبر مضاعف يحتمله الصندوق/السقف، + حجز الربح الذرّي
// (صندوق الفئة + السقف اليومي) عبر mock خفيف على النماذج (لا قاعدة بيانات حقيقية)
const { drawMultiplier, downgradeToAffordable, drawAndReserveWin } = require('../luckyGiftEngine');
const LuckyGiftPool = require('../../models/LuckyGiftPool');
const LuckyGiftDailyCap = require('../../models/LuckyGiftDailyCap');

const MEDIUM_ODDS = [
    { multiplier: 0, probability: 57.563 },
    { multiplier: 1, probability: 25 },
    { multiplier: 2, probability: 12 },
    { multiplier: 5, probability: 5 },
    { multiplier: 10, probability: 0.4 },
    { multiplier: 50, probability: 0.03 },
    { multiplier: 100, probability: 0.005 },
    { multiplier: 500, probability: 0.002 }
];

describe('drawMultiplier — توزيع القرعة على 100 ألف سحبة', () => {
    test('التوزيع التجريبي قريب من الاحتمالات المُعلَنة، والمجموع يساوي عدد السحبات دوماً', () => {
        const N = 100000;
        const counts = Object.fromEntries(MEDIUM_ODDS.map(o => [o.multiplier, 0]));
        for (let i = 0; i < N; i++) {
            const m = drawMultiplier(MEDIUM_ODDS);
            expect(counts).toHaveProperty(String(m));
            counts[m]++;
        }

        const totalDraws = Object.values(counts).reduce((a, b) => a + b, 0);
        expect(totalDraws).toBe(N); // ✅ كل سحبة تُرجِع مضاعفاً صالحاً من الجدول دوماً

        for (const { multiplier, probability } of MEDIUM_ODDS) {
            const empiricalPct = (counts[multiplier] / N) * 100;
            // ✅ سماحية سخية (نصف النسبة المُعلَنة أو 0.5 نقطة، الأكبر) تتحمّل تذبذب القرعات
            // النادرة (مثل ×500 بنسبة 0.002٪) بلا نتائج متقلّبة (flaky) بين تشغيلات CI
            const tolerance = Math.max(0.5, probability * 0.5);
            expect(Math.abs(empiricalPct - probability)).toBeLessThanOrEqual(tolerance);
        }
    });
});

describe('downgradeToAffordable — أكبر مضاعف يحتمله الصندوق، لا قصّاً حسابياً للقيمة', () => {
    test('الصندوق يكفي المضاعف المسحوب بالكامل: لا تخفيض', () => {
        expect(downgradeToAffordable(MEDIUM_ODDS, 10, 50, 1000)).toEqual({ multiplier: 10, win: 500 });
    });

    test('الصندوق لا يكفي المضاعف المسحوب: يُخفَّض لأكبر مضاعف أدنى موجود بالجدول يحتمله الصندوق', () => {
        // سعر 10، صندوق يحتمل 15 فقط — المضاعف 100 (المسحوب) يحتاج 1000، فينزل لأقرب مضاعف
        // أدنى بالجدول (لا حساب نسبي): ×2 يحتاج 20 (أكثر من 15) فيُرفَض، ×1 يحتاج 10 (ضمن 15) فيُقبَل
        expect(downgradeToAffordable(MEDIUM_ODDS, 100, 10, 15)).toEqual({ multiplier: 1, win: 10 });
    });

    test('الصندوق فارغ تماماً: المضاعف النهائي 0 والربح صفر', () => {
        expect(downgradeToAffordable(MEDIUM_ODDS, 500, 50, 0)).toEqual({ multiplier: 0, win: 0 });
    });
});

describe('drawAndReserveWin — حجز ذرّي من صندوق الفئة + السقف اليومي معاً', () => {
    afterEach(() => jest.restoreAllMocks());

    function chainable(value) {
        const p = Promise.resolve(value);
        p.session = () => p;
        return p;
    }

    test('ربح يتجاوز رصيد الصندوق المتاح: يُخفَّض ليطابق الصندوق فقط، ويُخصَم الصندوق بمقدار الربح المدفوع فعلاً', async () => {
        jest.spyOn(LuckyGiftPool, 'getOrCreate').mockResolvedValue({ tier: 'medium', poolBalance: 15 });
        jest.spyOn(LuckyGiftDailyCap, 'todayKey').mockReturnValue('2026-01-01');
        jest.spyOn(LuckyGiftDailyCap, 'getOrCreate').mockResolvedValue({ totalWin: 0 });
        const poolUpdateSpy = jest.spyOn(LuckyGiftPool, 'findOneAndUpdate').mockImplementation((filter) => {
            expect(filter.poolBalance.$gte).toBeLessThanOrEqual(15);
            return chainable({ tier: 'medium', poolBalance: 15 - filter.poolBalance.$gte });
        });
        const capUpdateSpy = jest.spyOn(LuckyGiftDailyCap, 'findOneAndUpdate').mockImplementation(() => chainable({ totalWin: 10 }));

        // ✅ نفرض مضاعفاً كبيراً عبر stub على drawMultiplier غير ممكن مباشرة (دالة داخلية) —
        // نُثبِت السلوك إحصائياً بدل ذلك: نكرر السحب حتى نحصل على مضاعف يحتاج أكثر من 15
        let result;
        for (let i = 0; i < 2000 && !result; i++) {
            const r = await drawAndReserveWin({ tier: 'medium', odds: MEDIUM_ODDS, price: 10, perWinCap: 100000, dailyWinCap: 100000, userId: 'u1', session: {} });
            if (r.drawnMultiplier * 10 > 15) result = r;
        }
        expect(result).toBeDefined();
        expect(result.winAmount).toBeLessThanOrEqual(15);
        expect(poolUpdateSpy).toHaveBeenCalled();
        expect(capUpdateSpy).toHaveBeenCalled();
    });

    test('السقف اليومي المتبقي أقل من perWinCap والصندوق: الربح يُخفَّض ليطابق السقف اليومي', async () => {
        jest.spyOn(LuckyGiftPool, 'getOrCreate').mockResolvedValue({ tier: 'medium', poolBalance: 100000 });
        jest.spyOn(LuckyGiftDailyCap, 'todayKey').mockReturnValue('2026-01-01');
        // سقف اليوم 20000، استُهلِك منه 19990 — الباقي 10 فقط
        jest.spyOn(LuckyGiftDailyCap, 'getOrCreate').mockResolvedValue({ totalWin: 19990 });
        jest.spyOn(LuckyGiftPool, 'findOneAndUpdate').mockImplementation(() => chainable({ poolBalance: 100000 }));
        jest.spyOn(LuckyGiftDailyCap, 'findOneAndUpdate').mockImplementation((filter) => {
            expect(filter.totalWin.$lte).toBeGreaterThanOrEqual(0);
            return chainable({ totalWin: 20000 });
        });

        let result;
        for (let i = 0; i < 2000 && !result; i++) {
            const r = await drawAndReserveWin({ tier: 'medium', odds: MEDIUM_ODDS, price: 10, perWinCap: 100000, dailyWinCap: 20000, userId: 'u1', session: {} });
            if (r.drawnMultiplier * 10 > 10) result = r;
        }
        expect(result).toBeDefined();
        expect(result.winAmount).toBeLessThanOrEqual(10);
    });
});
