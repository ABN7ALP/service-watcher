// ملف: luckyGiftEngine.poolRace.test.js
// 🛡️ بند مطلوب صريحاً: "إرسالات متزامنة لا تُستنزِف صندوق الفئة أبداً تحت الصفر" — صندوق فئة
// واحد مشترك بين عدة مستخدمين يرسلون بالتوازي حقاً خطر سباق كلاسيكي (قراءة balance، ثم خصمه)؛
// الإصلاح الحقيقي هنا (نفس نمط frameController.race.test.js المرجعي بهذا المشروع): تضارب كتابة
// حقيقي بين معاملتين تلمسان نفس وثيقة الصندوق يُسقِط إحداهما فتُعاد (session.withTransaction)
// بقراءة طرية لرصيد الصندوق — لا الاعتماد على شرط $gte وحده بمعزل عن ضمان التزامن الحقيقي.
//
// جدول احتمالات حتمي هنا عمداً (مضاعف 0 باحتمال ppm=0 + مضاعف 1 باحتمال ppm=1,000,000 كامل)
// يعزل سلوك التزامن عن عشوائية القرعة نفسها (المختبَرة بالفعل بـprovablyFair.test.js) — أي roll
// بأي قيمة يقع بالكامل بالشريحة الثانية فالنتيجة ×1 دوماً بصرف النظر عن provably-fair الحقيقي
const { AsyncLocalStorage } = require('async_hooks');
const mongoose = require('mongoose');
const LuckyGiftPool = require('../../models/LuckyGiftPool');
const LuckySeed = require('../../models/LuckySeed');
const { drawAndReserveWin } = require('../luckyGiftEngine');

const DETERMINISTIC_ODDS_TABLE = { version: 1, odds: [{ multiplier: 0, ppm: 0 }, { multiplier: 1, ppm: 1_000_000 }] };

function chainable(value) {
    const p = Promise.resolve(value);
    p.session = () => p;
    return p;
}

const txContext = new AsyncLocalStorage();
function makeDb() {
    return { pool: { tier: 'medium', poolBalance: 0 }, seeds: new Map(), _locks: new Map() };
}
function recordUndo(ctx, apply) { if (ctx) ctx.undo.push(apply); }
function acquireLock(db, docId, ctx) {
    if (!ctx) return;
    const holder = db._locks.get(docId);
    if (holder && holder !== ctx) throw Object.assign(new Error('Write conflict'), { code: 112 });
    if (!holder) { db._locks.set(docId, ctx); ctx.locks.push(docId); }
}

function wireMocks(db) {
    jest.spyOn(LuckyGiftPool, 'getOrCreate').mockImplementation(() => chainable({ ...db.pool }));
    jest.spyOn(LuckyGiftPool, 'findOneAndUpdate').mockImplementation((filter, update) => {
        const ctx = txContext.getStore();
        acquireLock(db, 'pool', ctx);
        if (db.pool.poolBalance < filter.poolBalance.$gte) return chainable(null);
        const before = { ...db.pool };
        recordUndo(ctx, () => { db.pool = before; });
        db.pool = { ...db.pool, poolBalance: db.pool.poolBalance + update.$inc.poolBalance };
        return chainable({ ...db.pool });
    });

    // ✅ provably-fair حقيقي بعدّ nonce لكل مستخدم مستقل — لا يؤثر على النتيجة هنا (جدول حتمي)
    // لكن يُثبِت أن consumeNonce نفسه ذرّي تحت نفس آلية التضارب/إعادة المحاولة
    jest.spyOn(LuckySeed, 'consumeNonce').mockImplementation((userId) => {
        const key = String(userId);
        const row = db.seeds.get(key) || { nonce: 0 };
        const ctx = txContext.getStore();
        recordUndo(ctx, () => db.seeds.set(key, row));
        db.seeds.set(key, { nonce: row.nonce + 1 });
        return chainable({ serverSeed: 'seed', serverSeedHash: 'hash', clientSeed: 'client', nonce: row.nonce });
    });

    jest.spyOn(mongoose, 'startSession').mockImplementation(async () => ({
        withTransaction: async (fn) => {
            for (let attempt = 0; attempt < 50; attempt++) {
                const ctx = { undo: [], locks: [] };
                try {
                    const result = await txContext.run(ctx, fn);
                    ctx.locks.forEach((docId) => db._locks.delete(docId));
                    return result;
                } catch (error) {
                    ctx.undo.slice().reverse().forEach((undo) => undo());
                    ctx.locks.forEach((docId) => db._locks.delete(docId));
                    if (error.code === 112) continue;
                    throw error;
                }
            }
            throw new Error('too many retries');
        },
        endSession: async () => {}
    }));
}

describe('drawAndReserveWin — صندوق مشترك بين إرسالات متزامنة من مستخدمين مختلفين', () => {
    afterEach(() => jest.restoreAllMocks());

    test('10 طلبات متزامنة، الصندوق يكفي 3 أرباح بالضبط فقط: المجموع المدفوع = رصيد الصندوق تماماً، لا يصبح سالباً', async () => {
        const db = makeDb();
        db.pool.poolBalance = 30; // ✅ يكفي 3 أرباح (ربح واحد = 10 كوينز) بالضبط، لا رابعاً
        wireMocks(db);

        // ✅ جدول حتمي = ربح مضمون 100٪ بكل سحبة — لا تخفيض بعد اليوم (راجع رأس الملف)، فالسحبات
        // الزائدة عن طاقة الصندوق تُرفَض صراحة (LUCKY_POOL_RACE) بدل أن تُصفَّر بصمت. هذا هو
        // الضمان الذي يحمي صندوقاً مشتركاً تحت تزامن حقيقي الآن أن ensureReserveForBatch (طبقة
        // أعلى، مختبَرة بـluckyReserve.test.js) يمنع الوصول لهذه الحالة أصلاً بفحص مسبق قبل الخصم
        const calls = Array.from({ length: 10 }, (_, i) => (async () => {
            const realSession = await mongoose.startSession();
            try {
                let result;
                await realSession.withTransaction(async () => {
                    result = await drawAndReserveWin({
                        tier: 'medium', oddsTable: DETERMINISTIC_ODDS_TABLE, price: 10, userId: `u${i}`, session: {}
                    });
                });
                return result;
            } finally {
                await realSession.endSession();
            }
        })());

        const settled = await Promise.allSettled(calls);
        const fulfilled = settled.filter(s => s.status === 'fulfilled').map(s => s.value);
        const rejected = settled.filter(s => s.status === 'rejected');
        const totalPaid = fulfilled.reduce((sum, r) => sum + r.winAmount, 0);

        expect(totalPaid).toBe(30); // ✅ الصندوق بأكمله استُهلِك، لا أكثر ولا أقل
        expect(fulfilled).toHaveLength(3); // ✅ 3 أرباح فقط بالضبط تُلتزَم، ليس 10
        expect(fulfilled.every(r => r.multiplier === 1 && r.winAmount === 10)).toBe(true);
        expect(rejected).toHaveLength(7); // ✅ البقية تُرفَض صراحة، لا تُخصَم بصفر ربح بصمت
        expect(rejected.every(r => r.reason.code === 'LUCKY_POOL_RACE')).toBe(true);
        expect(db.pool.poolBalance).toBe(0); // ✅ لم يصبح سالباً أبداً
    });
});
