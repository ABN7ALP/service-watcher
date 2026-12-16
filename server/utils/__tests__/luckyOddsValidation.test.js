// ملف: luckyOddsValidation.test.js
// 🛡️ feat/lucky-integrity-jackpot (بند A2): يرفض الحفظ عند: مجموع ppm ≠ 1,000,000، RTP يتجاوز
// سقف الفئة، hostPct+RTP×0.70 > 0.80، host+room+RTP > 97٪ (هامش المنصة)، وبلا سبب — يستبدل
// systemSettings.luckyGiftValidation.test.js القديم (validateLuckyGiftTier، نسب مئوية عشرية)
const { validateOddsTable } = require('../luckyOddsValidation');

function baseTable(overrides = {}) {
    return {
        odds: [
            { multiplier: 0, ppm: 581_220 },
            { multiplier: 1, ppm: 250_000 },
            { multiplier: 2, ppm: 120_000 },
            { multiplier: 5, ppm: 45_000 },
            { multiplier: 10, ppm: 3_200 },
            { multiplier: 50, ppm: 500 },
            { multiplier: 100, ppm: 80 }
        ],
        hostPct: 0.10, roomPct: 0.02, poolPct: 0.80, reason: 'تعديل اختباري',
        ...overrides
    };
}

describe('validateOddsTable', () => {
    test('الجدول الافتراضي الحقيقي (normal) يُقبَل كما هو', () => {
        expect(() => validateOddsTable('normal', baseTable())).not.toThrow();
    });

    test('مجموع ppm ≠ 1,000,000 بالضبط: يُرفَض', () => {
        const table = baseTable({ odds: [{ multiplier: 0, ppm: 500_000 }, { multiplier: 1, ppm: 499_999 }] });
        expect(() => validateOddsTable('normal', table)).toThrow(/1,000,000/);
    });

    test('ppm أو multiplier غير صحيحين (كسور عشرية): يُرفَض', () => {
        const table = baseTable({ odds: [{ multiplier: 0, ppm: 500_000.5 }, { multiplier: 1, ppm: 499_999.5 }] });
        expect(() => validateOddsTable('normal', table)).toThrow();
    });

    test('RTP يتجاوز سقف الفئة الأساسي (80٪ لـnormal): يُرفَض', () => {
        const table = baseTable({ odds: [{ multiplier: 0, ppm: 100_000 }, { multiplier: 1, ppm: 900_000 }], poolPct: 0.95 });
        expect(() => validateOddsTable('normal', table)).toThrow(/الحد الأقصى/);
    });

    test('RTP ≥ poolPct: يُرفَض (الصندوق لا يغطي المدفوعات على المدى الطويل)', () => {
        // RTP=75٪ (دون سقف الفئة 80٪) لكن poolPct=70٪ أقل منها — مخالفة صريحة لقاعدة poolPct وحدها
        const table = baseTable({ odds: [{ multiplier: 0, ppm: 250_000 }, { multiplier: 1, ppm: 750_000 }], poolPct: 0.70 });
        expect(() => validateOddsTable('normal', table)).toThrow(/poolPct/);
    });

    test('hostPct + RTP×0.70 > 0.80: يُرفَض', () => {
        const table = baseTable({ hostPct: 0.40, poolPct: 0.95 });
        expect(() => validateOddsTable('normal', table)).toThrow(/80/);
    });

    test('host + room + RTP > 97٪ (هامش المنصة الأدنى 3٪): يُرفَض', () => {
        // RTP صغيرة (~2%) لكن hostPct/roomPct مرتفعان جداً هنا عمداً فيتجاوز المجموع 97٪
        const table = baseTable({
            odds: [{ multiplier: 0, ppm: 980_000 }, { multiplier: 1, ppm: 20_000 }],
            hostPct: 0.50, roomPct: 0.48, poolPct: 0.90
        });
        expect(() => validateOddsTable('normal', table)).toThrow(/97/);
    });

    test('بلا سبب: يُرفَض', () => {
        expect(() => validateOddsTable('normal', baseTable({ reason: '' }))).toThrow(/سبب/);
        expect(() => validateOddsTable('normal', baseTable({ reason: undefined }))).toThrow(/سبب/);
    });

    test('ساعة الحظ (kind=luckyHour): سقف صلب 85٪ بصرف النظر عن الفئة', () => {
        const at85 = baseTable({ odds: [{ multiplier: 0, ppm: 150_000 }, { multiplier: 1, ppm: 850_000 }], hostPct: 0.10, roomPct: 0.02, poolPct: 0.95 });
        expect(() => validateOddsTable('normal', at85, 'luckyHour')).not.toThrow();
        const over85 = baseTable({ odds: [{ multiplier: 0, ppm: 140_000 }, { multiplier: 1, ppm: 860_000 }], hostPct: 0.10, roomPct: 0.02, poolPct: 0.95 });
        expect(() => validateOddsTable('normal', over85, 'luckyHour')).toThrow(/الحد الأقصى/);
    });
});
