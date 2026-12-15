// ملف: luckyGiftEngine.test.js
// 🛡️ بند مطلوب صريحاً بمواصفة feat/lucky-gifts: اختبار توزيع القرعة (100 ألف سحبة) ضمن
// سماحية معقولة، + اختبار التخفيض لأكبر مضاعف يحتمله الصندوق/السقف، + حجز الربح الذرّي
// (صندوق الفئة + السقف اليومي) عبر mock خفيف على النماذج (لا قاعدة بيانات حقيقية)
const { drawMultiplier, downgradeToAffordable, drawAndReserveWin } = require('../luckyGiftEngine');
const LuckyGiftPool = require('../../models/LuckyGiftPool');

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

// 🛡️ مراجعة المالك (PR #199، بند 1 — BLOCKER): dailyWinCap أُزيل كلياً من مسار الدفع —
// كان يُصفِّر ربحاً حقيقياً مسحوباً بصمت بعد استهلاك سقف يومي وهمي بينما السحبات تستمر
// مدفوعة بالكامل (937,200 مُنفَق مقابل 20,000 فقط مكسوب عبر 9,372 سحبة فعلية). القيدان
// الباقيان الوحيدان على أي ربح مسحوب هما perWinCap (سقف المرة الواحدة) ورصيد الصندوق
// الفعلي — كلاهما يخصّ نفس السحبة التي يُقيَّمان عليها، لا سحبات مستقبلية غير متعلقة بها.
describe('drawAndReserveWin — حجز ذرّي من صندوق الفئة فقط (dailyWinCap أُزيل، راجع التعليق أعلاه)', () => {
    afterEach(() => jest.restoreAllMocks());

    function chainable(value) {
        const p = Promise.resolve(value);
        p.session = () => p;
        return p;
    }

    test('ربح يتجاوز رصيد الصندوق المتاح: يُخفَّض ليطابق الصندوق فقط، ويُخصَم الصندوق بمقدار الربح المدفوع فعلاً', async () => {
        jest.spyOn(LuckyGiftPool, 'getOrCreate').mockResolvedValue({ tier: 'medium', poolBalance: 15 });
        const poolUpdateSpy = jest.spyOn(LuckyGiftPool, 'findOneAndUpdate').mockImplementation((filter) => {
            expect(filter.poolBalance.$gte).toBeLessThanOrEqual(15);
            return chainable({ tier: 'medium', poolBalance: 15 - filter.poolBalance.$gte });
        });

        // ✅ نفرض مضاعفاً كبيراً عبر stub على drawMultiplier غير ممكن مباشرة (دالة داخلية) —
        // نُثبِت السلوك إحصائياً بدل ذلك: نكرر السحب حتى نحصل على مضاعف يحتاج أكثر من 15
        let result;
        for (let i = 0; i < 2000 && !result; i++) {
            const r = await drawAndReserveWin({ tier: 'medium', odds: MEDIUM_ODDS, price: 10, perWinCap: 100000, userId: 'u1', session: {} });
            if (r.drawnMultiplier * 10 > 15) result = r;
        }
        expect(result).toBeDefined();
        expect(result.winAmount).toBeLessThanOrEqual(15);
        expect(poolUpdateSpy).toHaveBeenCalled();
    });

    test('perWinCap أقل من المضاعف المسحوب والصندوق: الربح يُخفَّض ليطابق perWinCap فقط (الصندوق لا يتأثر بأكثر من ذلك)', async () => {
        jest.spyOn(LuckyGiftPool, 'getOrCreate').mockResolvedValue({ tier: 'medium', poolBalance: 100000 });
        const poolUpdateSpy = jest.spyOn(LuckyGiftPool, 'findOneAndUpdate').mockImplementation((filter) => {
            // perWinCap هو القيد الأضيق هنا (10)، فالخصم من الصندوق يجب ألا يتجاوزه أبداً
            expect(filter.poolBalance.$gte).toBeLessThanOrEqual(10);
            return chainable({ tier: 'medium', poolBalance: 100000 - filter.poolBalance.$gte });
        });

        let result;
        for (let i = 0; i < 2000 && !result; i++) {
            const r = await drawAndReserveWin({ tier: 'medium', odds: MEDIUM_ODDS, price: 10, perWinCap: 10, userId: 'u1', session: {} });
            if (r.drawnMultiplier * 10 > 10) result = r;
        }
        expect(result).toBeDefined();
        expect(result.winAmount).toBeLessThanOrEqual(10);
        expect(poolUpdateSpy).toHaveBeenCalled();
    });
});
