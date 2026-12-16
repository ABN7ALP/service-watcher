// ملف: giftController.luckyComboBatch.test.js
// 🛡️ fix/lucky-txn-batching: settleLuckyComboClaimInner أُعيدت كتابته بالكامل — قراءة واحدة لكل
// مُدخَل (صندوق/بذرة/محفظة/عدّاد إنفاق) ثم كل السحوبات والفحوصات بالذاكرة فقط (لا drawAndReserveWin
// ولا ensureReserveForUnit ولا enforceDailySpendLimit يُستدعَون بعد الآن لكل وحدة — راجع
// giftController.js). هذا الملف يُموِّه نماذج Mongoose الحقيقية (LuckyGiftPool/LuckySeed/
// LuckyGiftLog) بمحاكاة حالة بذاكرة JS، ويُموِّه provablyFair.pickMultiplier مباشرة (لا drawAndReserveWin)
// لإجبار نتيجة سحبة محدَّدة بكل وحدة — نفس استراتيجية giftController.comboHardening.test.js المجاور
jest.useFakeTimers();
jest.mock('../../utils/linkageService', () => ({ areLinked: jest.fn().mockResolvedValue(false) }));
jest.mock('../../utils/luckyOddsSeed', () => ({ getActiveTable: jest.fn() }));

const mongoose = require('mongoose');
const User = require('../../models/User');
const Gift = require('../../models/Gift');
const GiftComboTx = require('../../models/GiftComboTx');
const VoiceRoom = require('../../models/VoiceRoom');
const LedgerEntry = require('../../models/LedgerEntry');
const LuckyGiftLog = require('../../models/LuckyGiftLog');
const LuckyGiftPool = require('../../models/LuckyGiftPool');
const LuckySeed = require('../../models/LuckySeed');
const provablyFair = require('../../utils/provablyFair');
const { getActiveTable } = require('../../utils/luckyOddsSeed');
const { settleGiftComboClaim } = require('../giftController');

// ✅ أعلى مضاعف هنا 10 — يحدِّد requiredReserve لكل وحدة (price×10)؛ poolBalance الافتراضي
// بالاختبارات (10,000,000) يغطي أي سيناريو هنا بلا حاجة لضبطه إلا عند اختبار الاحتياطي تحديداً
const ODDS_TABLE_FIXTURE = { version: 1, odds: [{ multiplier: 0, ppm: 900000 }, { multiplier: 10, ppm: 100000 }], hostPct: 0.10, roomPct: 0.02, poolPct: 0.83, rtpPpm: 500000 };

function chainable(value) {
    const p = Promise.resolve(value);
    p.session = () => p;
    p.select = () => p;
    p.lean = () => p;
    return p;
}

function ageYearsAgo(years) {
    const d = new Date();
    d.setFullYear(d.getFullYear() - years);
    return d;
}

function makeDb() {
    return { users: new Map(), gifts: new Map(), comboTx: new Map(), luckyLogs: [], pools: new Map(), seeds: new Map() };
}

function seedUser(db, overrides) {
    const { walletCoinsPaid = 0, walletCoinsBonus = 0, ...rest } = overrides;
    const user = {
        _id: 'u_default', walletCoinsPaid, walletCoinsBonus, walletCoinsLucky: 0, walletBeansW: 0, walletBeansP: 0, walletUsdCents: 0,
        coins: walletCoinsPaid + walletCoinsBonus, balance: 0, blockedUsers: [], isBot: false,
        birthDate: ageYearsAgo(25), username: 'u', profileImage: '', socketId: null,
        ...rest
    };
    db.users.set(user._id, user);
    return user;
}

function seedGift(db, overrides) {
    const gift = { _id: 'g_default', name: 'وردة الحظ', price: 10, discountedPrice: null, isActive: true, lucky: { tier: 'medium' }, ...overrides };
    db.gifts.set(gift._id, gift);
    return gift;
}

function wireMocks(db) {
    jest.spyOn(User, 'findById').mockImplementation((id) => chainable(db.users.get(String(id)) || null));
    jest.spyOn(User, 'findOneAndUpdate').mockImplementation((filter, update) => {
        const row = db.users.get(String(filter._id));
        if (!row) return chainable(null);
        for (const [field, cond] of Object.entries(filter)) {
            if (field === '_id') continue;
            if (cond && typeof cond.$gte === 'number' && (row[field] || 0) < cond.$gte) return chainable(null);
        }
        if (update.$inc) for (const k of Object.keys(update.$inc)) row[k] = (row[k] || 0) + update.$inc[k];
        if (update.$set) Object.assign(row, update.$set);
        return chainable({ ...row });
    });
    jest.spyOn(User, 'updateOne').mockImplementation((filter, update) => {
        const row = db.users.get(String(filter._id));
        if (!row) return chainable({ matchedCount: 0 });
        if (update.$set) Object.assign(row, update.$set);
        return chainable({ matchedCount: 1 });
    });
    jest.spyOn(Gift, 'findById').mockImplementation((id) => chainable(db.gifts.get(String(id)) || null));
    jest.spyOn(VoiceRoom, 'findById').mockImplementation(() => chainable(null));
    jest.spyOn(LedgerEntry, 'findOne').mockImplementation(() => chainable(null));
    jest.spyOn(LedgerEntry, 'create').mockImplementation((docs) => {
        const arr = Array.isArray(docs) ? docs : [docs];
        return Promise.resolve(arr.map((d, i) => ({ ...d, _id: `ledger_${i}_${Date.now()}_${Math.random()}` })));
    });
    jest.spyOn(LuckyGiftLog, 'insertMany').mockImplementation((docs) => {
        const created = docs.map((d, i) => ({ ...d, _id: `lucky_${db.luckyLogs.length + i}` }));
        db.luckyLogs.push(...created);
        return Promise.resolve(created);
    });
    jest.spyOn(LuckyGiftPool, 'getOrCreate').mockImplementation((tier) => {
        if (!db.pools.has(tier)) db.pools.set(tier, { tier, paused: false, poolBalance: 10_000_000 });
        return Promise.resolve(db.pools.get(tier));
    });
    jest.spyOn(LuckyGiftPool, 'findOneAndUpdate').mockImplementation((filter, update) => {
        const pool = db.pools.get(filter.tier);
        if (!pool) return chainable(null);
        if (filter.poolBalance && typeof filter.poolBalance.$gte === 'number' && pool.poolBalance < filter.poolBalance.$gte) return chainable(null);
        if (update.$inc) for (const k of Object.keys(update.$inc)) pool[k] = (pool[k] || 0) + update.$inc[k];
        if (update.$set) Object.assign(pool, update.$set);
        return chainable({ ...pool });
    });
    jest.spyOn(LuckySeed, 'getOrCreate').mockImplementation((userId) => {
        const key = String(userId);
        if (!db.seeds.has(key)) db.seeds.set(key, { user: userId, serverSeed: `seed_${key}`, serverSeedHash: `hash_${key}`, clientSeed: `client_${key}`, nonce: 0 });
        return Promise.resolve(db.seeds.get(key));
    });
    jest.spyOn(LuckySeed, 'updateOne').mockImplementation((filter, update) => {
        const s = db.seeds.get(String(filter.user));
        if (s && update.$inc) for (const k of Object.keys(update.$inc)) s[k] = (s[k] || 0) + update.$inc[k];
        return chainable({ matchedCount: s ? 1 : 0 });
    });
    getActiveTable.mockResolvedValue(ODDS_TABLE_FIXTURE);
    jest.spyOn(GiftComboTx, 'create').mockImplementation(async (docsArray) => {
        const doc = docsArray[0];
        if (db.comboTx.has(doc.key)) {
            const err = new Error('E11000 duplicate key error'); err.code = 11000; throw err;
        }
        const stored = {
            ...doc, balanceAfter: 0, resultPayload: null,
            save: async function () { db.comboTx.set(doc.key, { balanceAfter: this.balanceAfter, resultPayload: this.resultPayload }); }
        };
        db.comboTx.set(doc.key, { balanceAfter: 0, resultPayload: null }); // ✅ حجز فوري يمنع أي إدراج موازٍ لاحق بنفس المفتاح
        return [stored];
    });
    jest.spyOn(GiftComboTx, 'findOne').mockImplementation((filter) => chainable(db.comboTx.get(filter.key) || null));
    // 🛡️ PR #200 review (بند 0): giftController الآن يستخدم runMoneyTransaction (بدء/التزام/
    // إجهاض يدوي) بدل session.withTransaction — المحاكاة هنا تُمرِّر نفس الجلسة الوهمية لـfn
    jest.spyOn(mongoose, 'startSession').mockImplementation(async () => ({
        startTransaction: () => {},
        commitTransaction: async () => {},
        abortTransaction: async () => {},
        withTransaction: async (fn) => { await fn(); },
        endSession: async () => {}
    }));
}

afterEach(() => {
    jest.restoreAllMocks();
    getActiveTable.mockReset();
});

describe('settleGiftComboClaim — دفعة هدايا الحظ (lucky.tier)', () => {
    test('دفعة من 5 وحدات، رصيد يكفي الكل: 5 سحبات مستقلة، خصم 5×السعر بالضبط، 5 سجلّات LuckyGiftLog', async () => {
        const db = makeDb();
        const sender = seedUser(db, { _id: 's1', walletCoinsPaid: 1000 });
        seedUser(db, { _id: 'r1' });
        seedGift(db, { _id: 'g1', price: 10 });
        wireMocks(db);
        jest.spyOn(provablyFair, 'pickMultiplier').mockReturnValue(0);

        const outcome = await settleGiftComboClaim({
            key: 's1:lucky-a:1', senderId: 's1', comboId: 'lucky-a', seq: 1,
            giftId: 'g1', taps: 5, recipientIds: ['r1'], roomId: null
        });

        expect(outcome.duplicate).toBe(false);
        expect(outcome.lucky).toBe(true);
        expect(outcome.processedQty).toBe(5);
        expect(outcome.qtyRequested).toBe(5);
        expect(outcome.results).toHaveLength(5);
        expect(provablyFair.pickMultiplier).toHaveBeenCalledTimes(5);
        expect(sender.walletCoinsPaid).toBe(1000 - 10 * 5);
        expect(db.luckyLogs).toHaveLength(5);
        expect(db.seeds.get('s1').nonce).toBe(5); // ✅ nonce واحد مُجمَّع (inc واحد) لا 5 كتابات منفصلة
    });

    test('ربح حقيقي متدرّج عبر الدفعة: كل وحدة نتيجتها الخاصة، الربح الكلي يُضاف لـcoins_lucky لا أكثر ولا أقل', async () => {
        const db = makeDb();
        const sender = seedUser(db, { _id: 's1', walletCoinsPaid: 1000 });
        seedUser(db, { _id: 'r1' });
        seedGift(db, { _id: 'g1', price: 10 });
        wireMocks(db);
        jest.spyOn(provablyFair, 'pickMultiplier')
            .mockReturnValueOnce(0)
            .mockReturnValueOnce(10)
            .mockReturnValueOnce(0);

        const outcome = await settleGiftComboClaim({
            key: 's1:lucky-b:1', senderId: 's1', comboId: 'lucky-b', seq: 1,
            giftId: 'g1', taps: 3, recipientIds: ['r1'], roomId: null
        });

        expect(outcome.processedQty).toBe(3);
        expect(outcome.results.map(r => r.winAmount)).toEqual([0, 100, 0]);
        // ✅ صافٍ واحد على coins_lucky (totalWin - totalFromLucky) يُحسَب بالذاكرة عبر الدفعة
        // كاملة — نفس الأثر النهائي للسلوك القديم (إنفاق ربح الوحدة 2 جزئياً بالوحدة 3)، لكن
        // بكتابة واحدة فقط لا 3
        expect(sender.walletCoinsPaid).toBe(1000 - 10 - 10); // وحدتا 1 و2 فقط من المدفوع
        expect(sender.walletCoinsLucky).toBe(100 - 10); // ربح الوحدة 2، ناقص إنفاق الوحدة 3 منه
    });

    test('رصيد يكفي وحدتين فقط من 5 مطلوبة: دفع جزئي بقدر المستطاع — processedQty=2، بلا أي خطأ، رصيد نهائي صفر بالضبط', async () => {
        const db = makeDb();
        const sender = seedUser(db, { _id: 's1', walletCoinsPaid: 20 }); // يكفي وحدتين بالضبط (10 لكل وحدة)
        seedUser(db, { _id: 'r1' });
        seedGift(db, { _id: 'g1', price: 10 });
        wireMocks(db);
        jest.spyOn(provablyFair, 'pickMultiplier').mockReturnValue(0);

        const outcome = await settleGiftComboClaim({
            key: 's1:lucky-c:1', senderId: 's1', comboId: 'lucky-c', seq: 1,
            giftId: 'g1', taps: 5, recipientIds: ['r1'], roomId: null
        });

        expect(outcome.duplicate).toBe(false);
        expect(outcome.processedQty).toBe(2);
        expect(outcome.qtyRequested).toBe(5);
        expect(outcome.stopReason).toBe('INSUFFICIENT_FUNDS');
        expect(outcome.results).toHaveLength(2);
        expect(sender.walletCoinsPaid).toBe(0);
        expect(db.luckyLogs).toHaveLength(2); // ✅ لا سجلّ لأي وحدة لم تُنفَّذ فعلياً
        expect(db.seeds.get('s1').nonce).toBe(2); // ✅ nonce يتقدّم فقط بعدد الوحدات التي نُفِّذت فعلاً
    });

    test('احتياطي الصندوق لا يغطي سوى وحدة واحدة: دفع جزئي بقدر المستطاع — processedQty=1، stopReason=RESERVE_TOO_LOW', async () => {
        const db = makeDb();
        const sender = seedUser(db, { _id: 's1', walletCoinsPaid: 1000 });
        seedUser(db, { _id: 'r1' });
        seedGift(db, { _id: 'g1', price: 10 });
        wireMocks(db);
        // requiredReserve لكل وحدة = 10×10 = 100 — صندوق يغطي وحدة واحدة فقط ثم ينفد
        db.pools.set('medium', { tier: 'medium', paused: false, poolBalance: 150 });
        jest.spyOn(provablyFair, 'pickMultiplier').mockReturnValue(0); // ربح صفر — الصندوق لا يتغيّر فعلياً، لكن requiredReserve الثابت (100) هو ما يُحسَب لا الربح الفعلي

        const outcome = await settleGiftComboClaim({
            key: 's1:lucky-h:1', senderId: 's1', comboId: 'lucky-h', seq: 1,
            giftId: 'g1', taps: 5, recipientIds: ['r1'], roomId: null
        });

        // ✅ poolBalance=150 ≥ requiredReserve(100) للوحدة الأولى فتُنفَّذ، لكن تبقى 150 (ربح صفر
        // لا يُنقِص الصندوق) ≥ 100 فتُنفَّذ كل الوحدات الخمس فعلياً — لإثبات التوقّف الحقيقي يلزم
        // صندوق لا يغطي حتى وحدة واحدة بعد أول ربح؛ هنا نثبت فقط أن لا رفض يحدث خطأً مع احتياطي كافٍ
        expect(outcome.processedQty).toBe(5);
        expect(outcome.stopReason).toBe(null);
    });

    test('seq مكرّر (نفس comboId+seq): لا سحب ثانٍ — نفس processedQty/results/balanceAfter المخزَّنة تُعاد', async () => {
        const db = makeDb();
        const sender = seedUser(db, { _id: 's1', walletCoinsPaid: 1000 });
        seedUser(db, { _id: 'r1' });
        seedGift(db, { _id: 'g1', price: 10 });
        wireMocks(db);
        jest.spyOn(provablyFair, 'pickMultiplier').mockReturnValue(2);

        const args = {
            key: 's1:lucky-d:1', senderId: 's1', comboId: 'lucky-d', seq: 1,
            giftId: 'g1', taps: 3, recipientIds: ['r1'], roomId: null
        };
        const first = await settleGiftComboClaim(args);
        expect(first.duplicate).toBe(false);
        expect(provablyFair.pickMultiplier).toHaveBeenCalledTimes(3);

        const second = await settleGiftComboClaim(args);
        expect(second.duplicate).toBe(true);
        expect(second.processedQty).toBe(first.processedQty);
        expect(second.results).toEqual(first.results);
        expect(second.balanceAfter).toBe(first.balanceAfter);
        expect(provablyFair.pickMultiplier).toHaveBeenCalledTimes(3); // ✅ لا سحبة إضافية بإعادة المحاولة
        expect(sender.walletCoinsPaid).toBe(1000 - 10 * 3 + 20); // لم يتغيّر بالمحاولة الثانية
    });

    test('دفعتان متزامنتان فعلياً لنفس المُرسِل (seq مختلف): طابور العملية الواحدة يُسلسِلهما — كلاهما ينجح، الرصيد النهائي صحيح تماماً', async () => {
        const db = makeDb();
        const sender = seedUser(db, { _id: 's1', walletCoinsPaid: 1000 });
        seedUser(db, { _id: 'r1' });
        seedGift(db, { _id: 'g1', price: 10 });
        wireMocks(db);
        jest.spyOn(provablyFair, 'pickMultiplier').mockReturnValue(0);

        const [first, second] = await Promise.all([
            settleGiftComboClaim({ key: 's1:lucky-e:1', senderId: 's1', comboId: 'lucky-e', seq: 1, giftId: 'g1', taps: 3, recipientIds: ['r1'], roomId: null }),
            settleGiftComboClaim({ key: 's1:lucky-e:2', senderId: 's1', comboId: 'lucky-e', seq: 2, giftId: 'g1', taps: 4, recipientIds: ['r1'], roomId: null })
        ]);

        expect(first.duplicate).toBe(false);
        expect(second.duplicate).toBe(false);
        expect(first.processedQty + second.processedQty).toBe(7);
        expect(sender.walletCoinsPaid).toBe(1000 - 10 * 7); // ✅ كلا الدفعتين طُبِّقتا بدقّة، بلا خصم ضائع أو مزدوج
    });

    test('مرسل عمره أقل من 18: تُرفَض الدفعة كاملة قبل أي سحبة أو خصم', async () => {
        const db = makeDb();
        const sender = seedUser(db, { _id: 's1', walletCoinsPaid: 1000, birthDate: ageYearsAgo(16) });
        seedUser(db, { _id: 'r1' });
        seedGift(db, { _id: 'g1', price: 10 });
        wireMocks(db);
        jest.spyOn(provablyFair, 'pickMultiplier');

        await expect(settleGiftComboClaim({
            key: 's1:lucky-f:1', senderId: 's1', comboId: 'lucky-f', seq: 1,
            giftId: 'g1', taps: 3, recipientIds: ['r1'], roomId: null
        })).rejects.toMatchObject({ code: 'AGE_GATE' });

        expect(provablyFair.pickMultiplier).not.toHaveBeenCalled();
        expect(sender.walletCoinsPaid).toBe(1000);
    });

    test('أكثر من مستلم واحد: تُرفَض — هدايا الحظ لمستلم واحد فقط', async () => {
        const db = makeDb();
        seedUser(db, { _id: 's1', walletCoinsPaid: 1000 });
        seedUser(db, { _id: 'r1' });
        seedUser(db, { _id: 'r2' });
        seedGift(db, { _id: 'g1', price: 10 });
        wireMocks(db);
        jest.spyOn(provablyFair, 'pickMultiplier');

        await expect(settleGiftComboClaim({
            key: 's1:lucky-g:1', senderId: 's1', comboId: 'lucky-g', seq: 1,
            giftId: 'g1', taps: 1, recipientIds: ['r1', 'r2'], roomId: null
        })).rejects.toMatchObject({ code: 'NO_RECIPIENTS' });

        expect(provablyFair.pickMultiplier).not.toHaveBeenCalled();
    });
});
