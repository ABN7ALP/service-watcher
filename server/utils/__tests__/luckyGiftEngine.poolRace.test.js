// ملف: luckyGiftEngine.poolRace.test.js
// 🛡️ بند مطلوب صريحاً: "إرسالات متزامنة لا تُستنزِف صندوق الفئة أبداً تحت الصفر" — صندوق فئة
// واحد مشترك بين عدة مستخدمين يرسلون بالتوازي حقاً خطر سباق كلاسيكي (قراءة balance، ثم خصمه)؛
// الإصلاح الحقيقي هنا (نفس نمط frameController.race.test.js المرجعي بهذا المشروع): تضارب كتابة
// حقيقي بين معاملتين تلمسان نفس وثيقة الصندوق يُسقِط إحداهما فتُعاد (session.withTransaction)
// بقراءة طرية لرصيد الصندوق — لا الاعتماد على شرط $gte وحده بمعزل عن ضمان التزامن الحقيقي.
//
// جدول احتمالات حتمي هنا عمداً (مضاعف واحد بنسبة 100٪ + مضاعف صفر كبديل تخفيض) لعزل سلوك
// التزامن عن عشوائية القرعة نفسها (المختبَرة بالفعل بـluckyGiftEngine.test.js)
const { AsyncLocalStorage } = require('async_hooks');
const mongoose = require('mongoose');
const LuckyGiftPool = require('../../models/LuckyGiftPool');
const LuckyGiftDailyCap = require('../../models/LuckyGiftDailyCap');
const { drawAndReserveWin } = require('../luckyGiftEngine');

const DETERMINISTIC_ODDS = [{ multiplier: 0, probability: 0 }, { multiplier: 1, probability: 100 }];

function chainable(value) {
    const p = Promise.resolve(value);
    p.session = () => p;
    return p;
}

const txContext = new AsyncLocalStorage();
function makeDb() {
    return { pool: { tier: 'medium', poolBalance: 0 }, caps: new Map(), _locks: new Map() };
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

    jest.spyOn(LuckyGiftDailyCap, 'todayKey').mockReturnValue('2026-01-01');
    jest.spyOn(LuckyGiftDailyCap, 'getOrCreate').mockImplementation((userId) => {
        const row = db.caps.get(String(userId)) || { user: userId, totalWin: 0 };
        return chainable({ ...row });
    });
    jest.spyOn(LuckyGiftDailyCap, 'findOneAndUpdate').mockImplementation((filter, update) => {
        const ctx = txContext.getStore();
        const key = String(filter.user);
        acquireLock(db, `cap:${key}`, ctx);
        const row = db.caps.get(key) || { user: filter.user, totalWin: 0 };
        if (row.totalWin > filter.totalWin.$lte) return chainable(null);
        const before = { ...row };
        recordUndo(ctx, () => { db.caps.set(key, before); });
        const updated = { ...row, totalWin: row.totalWin + update.$inc.totalWin };
        db.caps.set(key, updated);
        return chainable({ ...updated });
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

        const session = { withTransaction: async (fn) => fn() }; // كل استدعاء يفتح معاملته الحقيقية بالأسفل عبر mongoose.startSession المُموَّه
        const calls = Array.from({ length: 10 }, (_, i) => (async () => {
            const realSession = await mongoose.startSession();
            try {
                let result;
                await realSession.withTransaction(async () => {
                    result = await drawAndReserveWin({
                        tier: 'medium', odds: DETERMINISTIC_ODDS, price: 10,
                        perWinCap: 1000000, dailyWinCap: 1000000, userId: `u${i}`, session: {}
                    });
                });
                return result;
            } finally {
                await realSession.endSession();
            }
        })());

        const results = await Promise.all(calls);
        const winningCalls = results.filter(r => r.winAmount > 0);
        const totalPaid = results.reduce((sum, r) => sum + r.winAmount, 0);

        expect(totalPaid).toBe(30); // ✅ الصندوق بأكمله استُهلِك، لا أكثر ولا أقل
        expect(winningCalls).toHaveLength(3); // ✅ 3 أرباح فقط بالضبط، ليس 10
        expect(winningCalls.every(r => r.paidMultiplier === 1 && r.winAmount === 10)).toBe(true);
        expect(db.pool.poolBalance).toBe(0); // ✅ لم يصبح سالباً أبداً
    });
});
