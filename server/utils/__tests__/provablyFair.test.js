// ملف: provablyFair.test.js
// 🛡️ feat/lucky-integrity-jackpot (بند A5): يختبر اللبنات الخالصة لـprovably-fair — لا قاعدة
// بيانات هنا إطلاقاً (راجع luckyGiftEngine.test.js لربط هذا بصندوق الفئة الحقيقي)
const crypto = require('crypto');
const { generateServerSeed, hashServerSeed, rollPpm, pickMultiplier, PPM_SCALE, __setForcedRollForTests } = require('../provablyFair');

describe('hashServerSeed', () => {
    test('نفس serverSeed يُنتج نفس hash دوماً، وserverSeed مختلف يُنتج hash مختلفاً', () => {
        const seed = generateServerSeed();
        expect(hashServerSeed(seed)).toBe(hashServerSeed(seed));
        expect(hashServerSeed(seed)).not.toBe(hashServerSeed(generateServerSeed()));
        expect(hashServerSeed(seed)).toBe(crypto.createHash('sha256').update(seed).digest('hex'));
    });
});

describe('rollPpm — حتمي (نفس المُدخَلات = نفس roll دوماً)، ضمن [0, 1,000,000)', () => {
    test('التحقّق المستقل: نفس serverSeed/clientSeed/nonce يُعطي نفس roll تماماً — هذا هو أساس صفحة "تحقّق من النتائج"', () => {
        const serverSeed = generateServerSeed();
        for (let i = 0; i < 10_000; i++) {
            const roll1 = rollPpm(serverSeed, 'client-abc', i, 'lucky');
            const roll2 = rollPpm(serverSeed, 'client-abc', i, 'lucky');
            expect(roll1).toBe(roll2);
            expect(roll1).toBeGreaterThanOrEqual(0);
            expect(roll1).toBeLessThan(PPM_SCALE);
        }
    });

    test('serverSeed/clientSeed/nonce مختلفان ينتجان rolls مختلفة (لا تصادمات ظاهرة على عيّنة كبيرة)', () => {
        const serverSeed = generateServerSeed();
        const rolls = new Set();
        for (let i = 0; i < 5000; i++) rolls.add(rollPpm(serverSeed, 'c', i, 'lucky'));
        expect(rolls.size).toBeGreaterThan(4900); // ✅ تصادمات نادرة جداً متوقَّعة إحصائياً، لا نمط متكرر
    });

    test('domain مختلف (lucky مقابل jackpot) بنفس باقي المُدخَلات يُنتج تياراً مختلفاً تماماً', () => {
        const serverSeed = generateServerSeed();
        let differs = 0;
        for (let i = 0; i < 200; i++) {
            if (rollPpm(serverSeed, 'c', i, 'lucky') !== rollPpm(serverSeed, 'c', i, 'jackpot')) differs++;
        }
        expect(differs).toBeGreaterThan(190);
    });

    test('توزيع تقريبي منتظم على 200 ألف سحبة (لا انحياز modulo) — عشر شرائح متساوية، كل شريحة قريبة من 10٪', () => {
        const serverSeed = generateServerSeed();
        const buckets = new Array(10).fill(0);
        const N = 200_000;
        for (let i = 0; i < N; i++) {
            const roll = rollPpm(serverSeed, 'uniformity', i, 'lucky');
            buckets[Math.floor(roll / (PPM_SCALE / 10))]++;
        }
        for (const count of buckets) {
            const pct = (count / N) * 100;
            expect(Math.abs(pct - 10)).toBeLessThan(1); // ✅ سماحية سخية (±1 نقطة) تكفي لإثبات عدم الانحياز بلا نتائج متقلبة
        }
    });

    afterEach(() => __setForcedRollForTests(null));
    test('الإجبار الاختباري (NODE_ENV=test فقط) يُعطِّل الحساب الحقيقي مؤقتاً — يُستخدَم فقط بمسار /lucky/__force-draw-for-tests المحروس', () => {
        __setForcedRollForTests(42);
        expect(rollPpm(generateServerSeed(), 'c', 0, 'lucky')).toBe(42);
    });
});

describe('pickMultiplier — حدود تراكمية صحيحة بالكامل، لا خطأ تقريب', () => {
    const odds = [{ multiplier: 0, ppm: 580_000 }, { multiplier: 1, ppm: 300_000 }, { multiplier: 100, ppm: 120_000 }];

    test('كل حد شريحة يُعيد المضاعف الصحيح بالضبط (الحدود الدنيا/العليا)', () => {
        expect(pickMultiplier(odds, 0)).toBe(0);
        expect(pickMultiplier(odds, 579_999)).toBe(0);
        expect(pickMultiplier(odds, 580_000)).toBe(1);
        expect(pickMultiplier(odds, 879_999)).toBe(1);
        expect(pickMultiplier(odds, 880_000)).toBe(100);
        expect(pickMultiplier(odds, 999_999)).toBe(100);
    });
});
