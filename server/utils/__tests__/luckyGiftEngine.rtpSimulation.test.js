// 🛡️ بند مطلوب صراحة بالمهمة: 10 ملايين سحبة محاكاة لكل فئة، RTP الفعلي يجب أن يقع ضمن 3 أخطاء
// معيارية (SE) من RTP النظري المُعلَن بالجدول — إثبات أن rollPpm/pickMultiplier غير منحازين
// فعلياً على نطاق واسع، لا فقط بعيّنة صغيرة (راجع provablyFair.test.js للتوزيع التفصيلي الأصغر)
const { rollPpm, pickMultiplier } = require('../provablyFair');
const { LEGACY_DEFAULTS, percentOddsToPpm } = require('../luckyOddsSeed');

const DRAWS_PER_TIER = 10_000_000;

describe('luckyGiftEngine RTP simulation (10M draws/tier)', () => {
    jest.setTimeout(180000);

    test.each(Object.keys(LEGACY_DEFAULTS))('tier %s: actual RTP within 3 SE of expected', (tier) => {
        const odds = percentOddsToPpm(LEGACY_DEFAULTS[tier].odds);
        const expectedRtp = odds.reduce((s, r) => s + (r.ppm / 1_000_000) * r.multiplier, 0);
        const variance = odds.reduce((s, r) => s + (r.ppm / 1_000_000) * r.multiplier * r.multiplier, 0) - expectedRtp * expectedRtp;

        const serverSeed = `rtp-sim-seed-${tier}`;
        const clientSeed = `rtp-sim-client-${tier}`;
        let sumMultiplier = 0;
        for (let nonce = 0; nonce < DRAWS_PER_TIER; nonce++) {
            const roll = rollPpm(serverSeed, clientSeed, nonce, 'lucky');
            sumMultiplier += pickMultiplier(odds, roll);
        }
        const actualRtp = sumMultiplier / DRAWS_PER_TIER;
        const standardError = Math.sqrt(variance / DRAWS_PER_TIER);

        expect(Math.abs(actualRtp - expectedRtp)).toBeLessThan(3 * standardError);
    });
});
