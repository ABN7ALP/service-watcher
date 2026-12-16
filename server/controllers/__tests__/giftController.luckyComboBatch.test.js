// ملف: giftController.luckyComboBatch.test.js
// 🛡️ fix/gift-send-batching: يختبر مسار دفعة هدايا الحظ عبر gift:combo (settleGiftComboClaim
// يكتشف هدية lucky.tier تلقائياً ويحوّلها لـsettleLuckyComboClaimInner — راجع تعليق الاكتشاف
// المبكر بـgiftController.js). نفس استراتيجية giftController.comboHardening.test.js المجاور
// بالضبط: jest.spyOn على نماذج Mongoose الحقيقية بمحاكاة حالة بذاكرة JS، drawAndReserveWin
// نفسه مُموَّه بالكامل (مختبَر بمعزل بـutils/__tests__/luckyGiftEngine*.test.js) — هذا الملف
// يختبر فقط المنطق التجاري الجديد: دفعة qty وحدة مستقلة بنفس المعاملة، idempotency، دفع جزئي
// بقدر المستطاع عند نفاد الرصيد منتصف الدفعة.
jest.useFakeTimers();
jest.mock('../../utils/linkageService', () => ({ areLinked: jest.fn().mockResolvedValue(false) }));
jest.mock('../../utils/luckyGiftEngine', () => ({ drawAndReserveWin: jest.fn() }));
jest.mock('../../utils/luckyOddsSeed', () => ({ getActiveTable: jest.fn() }));
jest.mock('../../utils/luckyReserve', () => ({ ensureReserveForUnit: jest.fn().mockResolvedValue({}) }));
jest.mock('../../utils/luckySpendLimit', () => ({ enforceDailySpendLimit: jest.fn().mockResolvedValue(undefined) }));

const mongoose = require('mongoose');
const User = require('../../models/User');
const Gift = require('../../models/Gift');
const GiftComboTx = require('../../models/GiftComboTx');
const VoiceRoom = require('../../models/VoiceRoom');
const LedgerEntry = require('../../models/LedgerEntry');
const LuckyGiftLog = require('../../models/LuckyGiftLog');
const { drawAndReserveWin } = require('../../utils/luckyGiftEngine');
const { getActiveTable } = require('../../utils/luckyOddsSeed');
const { settleGiftComboClaim } = require('../giftController');

const ODDS_TABLE_FIXTURE = { version: 1, odds: [], hostPct: 0.10, roomPct: 0.02, poolPct: 0.83, rtpPpm: 500000 };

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
    return { users: new Map(), gifts: new Map(), comboTx: new Map(), luckyLogs: [] };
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
    jest.spyOn(LuckyGiftLog, 'create').mockImplementation((docs) => {
        const arr = Array.isArray(docs) ? docs : [docs];
        const created = arr.map((d, i) => ({ ...d, _id: `lucky_${db.luckyLogs.length + i}` }));
        db.luckyLogs.push(...created);
        return Promise.resolve(created);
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
    drawAndReserveWin.mockReset();
    getActiveTable.mockReset();
});

describe('settleGiftComboClaim — دفعة هدايا الحظ (lucky.tier)', () => {
    test('دفعة من 5 وحدات، رصيد يكفي الكل: 5 سحبات مستقلة، خصم 5×السعر بالضبط، 5 سجلّات LuckyGiftLog', async () => {
        const db = makeDb();
        const sender = seedUser(db, { _id: 's1', walletCoinsPaid: 1000 });
        seedUser(db, { _id: 'r1' });
        seedGift(db, { _id: 'g1', price: 10 });
        wireMocks(db);
        drawAndReserveWin.mockResolvedValue({ multiplier: 0, winAmount: 0, roll: 0, nonce: 0, tableVersion: 1, serverSeedHash: 'h', clientSeed: 'c' });

        const outcome = await settleGiftComboClaim({
            key: 's1:lucky-a:1', senderId: 's1', comboId: 'lucky-a', seq: 1,
            giftId: 'g1', taps: 5, recipientIds: ['r1'], roomId: null
        });

        expect(outcome.duplicate).toBe(false);
        expect(outcome.lucky).toBe(true);
        expect(outcome.processedQty).toBe(5);
        expect(outcome.qtyRequested).toBe(5);
        expect(outcome.results).toHaveLength(5);
        expect(drawAndReserveWin).toHaveBeenCalledTimes(5);
        expect(sender.walletCoinsPaid).toBe(1000 - 10 * 5);
        expect(db.luckyLogs).toHaveLength(5);
    });

    test('ربح حقيقي متدرّج عبر الدفعة: كل وحدة نتيجتها الخاصة، الربح الكلي يُضاف لـcoins_lucky لا أكثر ولا أقل', async () => {
        const db = makeDb();
        const sender = seedUser(db, { _id: 's1', walletCoinsPaid: 1000 });
        seedUser(db, { _id: 'r1' });
        seedGift(db, { _id: 'g1', price: 10 });
        wireMocks(db);
        drawAndReserveWin
            .mockResolvedValueOnce({ multiplier: 0, winAmount: 0, roll: 0, nonce: 0, tableVersion: 1, serverSeedHash: 'h', clientSeed: 'c' })
            .mockResolvedValueOnce({ multiplier: 10, winAmount: 100, roll: 0, nonce: 0, tableVersion: 1, serverSeedHash: 'h', clientSeed: 'c' })
            .mockResolvedValueOnce({ multiplier: 0, winAmount: 0, roll: 0, nonce: 0, tableVersion: 1, serverSeedHash: 'h', clientSeed: 'c' });

        const outcome = await settleGiftComboClaim({
            key: 's1:lucky-b:1', senderId: 's1', comboId: 'lucky-b', seq: 1,
            giftId: 'g1', taps: 3, recipientIds: ['r1'], roomId: null
        });

        expect(outcome.processedQty).toBe(3);
        expect(outcome.results.map(r => r.winAmount)).toEqual([0, 100, 0]);
        // ✅ computeCoinSpendSplit يقرأ الرصيد الحيّ بكل وحدة ضمن نفس المعاملة: الوحدة الثالثة
        // تُنفَق من ربح الوحدة الثانية (coins_lucky) أولاً قبل المدفوع — سلوك صحيح، لا تسرّب
        expect(sender.walletCoinsPaid).toBe(1000 - 10 - 10); // وحدتا 1 و2 فقط من المدفوع
        expect(sender.walletCoinsLucky).toBe(100 - 10); // ربح الوحدة 2، ناقص إنفاق الوحدة 3 منه
    });

    test('رصيد يكفي وحدتين فقط من 5 مطلوبة: دفع جزئي بقدر المستطاع — processedQty=2، بلا أي خطأ، رصيد نهائي صفر بالضبط', async () => {
        const db = makeDb();
        const sender = seedUser(db, { _id: 's1', walletCoinsPaid: 20 }); // يكفي وحدتين بالضبط (10 لكل وحدة)
        seedUser(db, { _id: 'r1' });
        seedGift(db, { _id: 'g1', price: 10 });
        wireMocks(db);
        drawAndReserveWin.mockResolvedValue({ multiplier: 0, winAmount: 0, roll: 0, nonce: 0, tableVersion: 1, serverSeedHash: 'h', clientSeed: 'c' });

        const outcome = await settleGiftComboClaim({
            key: 's1:lucky-c:1', senderId: 's1', comboId: 'lucky-c', seq: 1,
            giftId: 'g1', taps: 5, recipientIds: ['r1'], roomId: null
        });

        expect(outcome.duplicate).toBe(false);
        expect(outcome.processedQty).toBe(2);
        expect(outcome.qtyRequested).toBe(5);
        expect(outcome.results).toHaveLength(2);
        expect(sender.walletCoinsPaid).toBe(0);
        expect(db.luckyLogs).toHaveLength(2); // ✅ لا سجلّ لأي وحدة لم تُنفَّذ فعلياً
    });

    test('seq مكرّر (نفس comboId+seq): لا سحب ثانٍ — نفس processedQty/results/balanceAfter المخزَّنة تُعاد', async () => {
        const db = makeDb();
        const sender = seedUser(db, { _id: 's1', walletCoinsPaid: 1000 });
        seedUser(db, { _id: 'r1' });
        seedGift(db, { _id: 'g1', price: 10 });
        wireMocks(db);
        drawAndReserveWin.mockResolvedValue({ multiplier: 2, winAmount: 20, roll: 0, nonce: 0, tableVersion: 1, serverSeedHash: 'h', clientSeed: 'c' });

        const args = {
            key: 's1:lucky-d:1', senderId: 's1', comboId: 'lucky-d', seq: 1,
            giftId: 'g1', taps: 3, recipientIds: ['r1'], roomId: null
        };
        const first = await settleGiftComboClaim(args);
        expect(first.duplicate).toBe(false);
        expect(drawAndReserveWin).toHaveBeenCalledTimes(3);

        const second = await settleGiftComboClaim(args);
        expect(second.duplicate).toBe(true);
        expect(second.processedQty).toBe(first.processedQty);
        expect(second.results).toEqual(first.results);
        expect(second.balanceAfter).toBe(first.balanceAfter);
        expect(drawAndReserveWin).toHaveBeenCalledTimes(3); // ✅ لا سحبة إضافية بإعادة المحاولة
        expect(sender.walletCoinsPaid).toBe(1000 - 10 * 3 + 20); // لم يتغيّر بالمحاولة الثانية
    });

    test('دفعتان متزامنتان فعلياً لنفس المُرسِل (seq مختلف): طابور العملية الواحدة يُسلسِلهما — كلاهما ينجح، الرصيد النهائي صحيح تماماً', async () => {
        const db = makeDb();
        const sender = seedUser(db, { _id: 's1', walletCoinsPaid: 1000 });
        seedUser(db, { _id: 'r1' });
        seedGift(db, { _id: 'g1', price: 10 });
        wireMocks(db);
        drawAndReserveWin.mockResolvedValue({ multiplier: 0, winAmount: 0, roll: 0, nonce: 0, tableVersion: 1, serverSeedHash: 'h', clientSeed: 'c' });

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

        await expect(settleGiftComboClaim({
            key: 's1:lucky-f:1', senderId: 's1', comboId: 'lucky-f', seq: 1,
            giftId: 'g1', taps: 3, recipientIds: ['r1'], roomId: null
        })).rejects.toMatchObject({ code: 'AGE_GATE' });

        expect(drawAndReserveWin).not.toHaveBeenCalled();
        expect(sender.walletCoinsPaid).toBe(1000);
    });

    test('أكثر من مستلم واحد: تُرفَض — هدايا الحظ لمستلم واحد فقط', async () => {
        const db = makeDb();
        seedUser(db, { _id: 's1', walletCoinsPaid: 1000 });
        seedUser(db, { _id: 'r1' });
        seedUser(db, { _id: 'r2' });
        seedGift(db, { _id: 'g1', price: 10 });
        wireMocks(db);

        await expect(settleGiftComboClaim({
            key: 's1:lucky-g:1', senderId: 's1', comboId: 'lucky-g', seq: 1,
            giftId: 'g1', taps: 1, recipientIds: ['r1', 'r2'], roomId: null
        })).rejects.toMatchObject({ code: 'NO_RECIPIENTS' });

        expect(drawAndReserveWin).not.toHaveBeenCalled();
    });
});
