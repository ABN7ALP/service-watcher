// 🛡️ v2 (طلب صريح بالمهمة): نفس منهجية luckyGiftEngine.rtpSimulation.test.js لكن على الجداول
// الجديدة (v2 per-tap) المُولَّدة بـluckyOddsGenerate.js — يثبت أن التوليد (تحجيم + ضبط ×1 +
// الباقي لـ×0) لم يُفسد توزيع rollPpm/pickMultiplier الفعلي على نطاق واسع
const { rollPpm, pickMultiplier } = require('../provablyFair');
const { V2_BASE_TABLES } = require('../luckyOddsGenerate');

const DRAWS_PER_TIER = 10_000_000;

describe('lucky v2 odds tables RTP simulation (10M draws/tier)', () => {
    jest.setTimeout(240000);

    test.each(Object.keys(V2_BASE_TABLES))('tier %s: actual RTP within 3 SE of exact table RTP', (tier) => {
        const { odds, rtpPpm } = V2_BASE_TABLES[tier];
        const expectedRtp = rtpPpm / 1_000_000;
        const variance = odds.reduce((s, r) => s + (r.ppm / 1_000_000) * r.multiplier * r.multiplier, 0) - expectedRtp * expectedRtp;

        const serverSeed = `v2-rtp-sim-seed-${tier}`;
        const clientSeed = `v2-rtp-sim-client-${tier}`;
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
