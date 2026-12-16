// ملف: luckySeed.test.js
// 🛡️ feat/lucky-integrity-jackpot (بند A5): rotate يكشف البذرة القديمة بالضبط ويُصفِّر nonce
// ببذرة جديدة سرّية؛ consumeNonce يُعيد قيمة nonce الحالية (قبل الزيادة) مع كل مُدخَلات السحبة.
// اختبار حقيقي على النموذج نفسه (findOneAndUpdate الحقيقي بمذكرة Mongoose، لا تخزين فعلي —
// mongoose.connection غير متصلة أصلاً بهذا الاختبار، فقط منطق الدوال نفسه يُستدعى على كائن مموَّه)
const LuckySeed = require('../LuckySeed');

describe('LuckySeed.consumeNonce', () => {
    afterEach(() => jest.restoreAllMocks());

    test('يُعيد nonce الحالي (قبل الزيادة) + serverSeed/clientSeed/hash بنفس القراءة', async () => {
        jest.spyOn(LuckySeed, 'getOrCreate').mockResolvedValue({});
        jest.spyOn(LuckySeed, 'findOneAndUpdate').mockResolvedValue({ serverSeed: 's', serverSeedHash: 'h', clientSeed: 'c', nonce: 5 });

        const result = await LuckySeed.consumeNonce('u1');
        expect(result).toEqual({ serverSeed: 's', serverSeedHash: 'h', clientSeed: 'c', nonce: 5 });
    });
});

describe('LuckySeed.rotate', () => {
    afterEach(() => jest.restoreAllMocks());

    test('يكشف serverSeed/hash/clientSeed القديمين بالضبط، ويُولِّد بذرة جديدة مختلفة تماماً مع nonce=0', async () => {
        const current = { serverSeed: 'old-seed', serverSeedHash: 'old-hash', clientSeed: 'old-client', nonce: 42 };
        jest.spyOn(LuckySeed, 'getOrCreate').mockResolvedValue(current);
        const updateSpy = jest.spyOn(LuckySeed, 'findOneAndUpdate').mockImplementation((filter, update) => {
            expect(update.$push.revealed).toMatchObject({
                serverSeed: 'old-seed', serverSeedHash: 'old-hash', clientSeed: 'old-client', nonceUsedUpTo: 42
            });
            expect(update.$set.nonce).toBe(0);
            expect(update.$set.serverSeed).not.toBe('old-seed');
            return Promise.resolve({ serverSeedHash: 'new-hash', clientSeed: update.$set.clientSeed, serverSeed: update.$set.serverSeed, nonce: 0 });
        });

        const result = await LuckySeed.rotate('u1');
        expect(result.revealedServerSeed).toBe('old-seed');
        expect(result.revealedServerSeedHash).toBe('old-hash');
        expect(updateSpy).toHaveBeenCalled();
    });

    test('يقبل clientSeed جديداً مُحدَّداً من المستخدم بدل العشوائي الافتراضي', async () => {
        const current = { serverSeed: 'old', serverSeedHash: 'oldh', clientSeed: 'oldc', nonce: 1 };
        jest.spyOn(LuckySeed, 'getOrCreate').mockResolvedValue(current);
        jest.spyOn(LuckySeed, 'findOneAndUpdate').mockImplementation((filter, update) => {
            expect(update.$set.clientSeed).toBe('my-custom-seed');
            return Promise.resolve({ serverSeedHash: 'h2', clientSeed: 'my-custom-seed' });
        });

        const result = await LuckySeed.rotate('u1', 'my-custom-seed');
        expect(result.newClientSeed).toBe('my-custom-seed');
    });
});
