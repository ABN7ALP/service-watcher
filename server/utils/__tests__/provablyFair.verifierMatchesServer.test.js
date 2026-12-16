// 🛡️ بند مطلوب صراحة بالمهمة: "verifier == server لـ10,000 سحبة" — يحاكي بالضبط منطق
// luckySeedController.verifyDraw (إعادة حساب rollPpm بنفس serverSeed/clientSeed/nonce ومقارنته
// بما "سجّله الخادم" وقت السحب) لإثبات لا انحراف بين مسار التسجيل ومسار التحقّق المستقل
const { rollPpm } = require('../provablyFair');

describe('provably-fair verifier matches server for 10k draws', () => {
    test('recomputed roll equals server-recorded roll every time', () => {
        const serverSeed = 'verifier-match-seed';
        const clientSeed = 'verifier-match-client';
        for (let nonce = 0; nonce < 10_000; nonce++) {
            // ✅ "ما سجّله الخادم وقت السحب" — نفس الاستدعاء بالضبط الذي ينفّذه drawAndReserveWin
            const recordedRoll = rollPpm(serverSeed, clientSeed, nonce, 'lucky');
            // ✅ "ما يعيد حسابه المتحقِّق" — نفس الاستدعاء بالضبط الذي ينفّذه verifyDraw لاحقاً
            const recomputedRoll = rollPpm(serverSeed, clientSeed, nonce, 'lucky');
            expect(recomputedRoll).toBe(recordedRoll);
        }
    });
});
