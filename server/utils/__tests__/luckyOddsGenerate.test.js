const { V2_BASE_TABLES, generateDerivedTable, NORMAL_V2_ROWS } = require('../luckyOddsGenerate');

describe('luckyOddsGenerate', () => {
    test.each(['normal', 'medium', 'premium'])('%s table sums to exactly 1,000,000 ppm', (tier) => {
        const sum = V2_BASE_TABLES[tier].odds.reduce((s, r) => s + r.ppm, 0);
        expect(sum).toBe(1_000_000);
    });

    test('normal RTP is exactly 78%', () => {
        expect(V2_BASE_TABLES.normal.rtpPpm).toBe(780000);
    });

    test('medium RTP is exactly 81% (within generation rule rounding)', () => {
        expect(V2_BASE_TABLES.medium.rtpPpm).toBe(810000);
    });

    test('premium RTP is exactly 84% (within generation rule rounding)', () => {
        expect(V2_BASE_TABLES.premium.rtpPpm).toBe(840000);
    });

    test('medium/premium carry the extra jackpot rows at the specified seed ppm', () => {
        const medium = V2_BASE_TABLES.medium.odds;
        expect(medium.find(r => r.multiplier === 200).ppm).toBe(12);
        expect(medium.find(r => r.multiplier === 500).ppm).toBe(4);
        const premium = V2_BASE_TABLES.premium.odds;
        expect(premium.find(r => r.multiplier === 200).ppm).toBe(12);
        expect(premium.find(r => r.multiplier === 500).ppm).toBe(4);
        expect(premium.find(r => r.multiplier === 1000).ppm).toBe(2);
    });

    test('rejects a target RTP that would push ×1 ppm negative', () => {
        // ✅ صف إضافي ضخم المساهمة (×5000 بـppm=1000 يساوي 5,000,000 بالمساهمة الموزونة) عند
        // هدف RTP منخفض جداً (1٪) — لا طريقة لضبط ×1 وحده ليُعوِّض هذا الفارق بلا قيمة سالبة
        expect(() => generateDerivedTable(NORMAL_V2_ROWS, 1, [{ multiplier: 5000, ppm: 1000 }])).toThrow();
    });
});
