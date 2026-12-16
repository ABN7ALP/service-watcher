// ملف: luckyGiftController.test.js
// 🛡️ بنود مطلوبة صريحاً بمواصفة feat/lucky-gifts:
//  - إرسالات متزامنة لا تُستنزِف رصيد المرسل مرتين (نفس نمط giftController.restAtomicity.test.js
//    المرجعي: خصم ذرّي واحد عبر walletService، $gte بـUser.findOneAndUpdate يكفي هنا — لا تضارب
//    كتابة حقيقي مطلوب لأن الخصم عملية واحدة مباشرة، تماماً كمسار sendGift العادي).
//  - حسابان مرتبطان: حصة المضيف تذهب كلها beans_p ترويجي، لا beans_w قابلة للسحب.
//  - بوابة 18+: ترفض أي مرسل عمره أقل من 18 قبل أي لمسة محفظة.
// صندوق الفئة/السقف اليومي (luckyGiftEngine.drawAndReserveWin) مُموَّه هنا بالكامل — مختبَر
// فعلياً بمعزل بـutils/__tests__/luckyGiftEngine*.test.js (RNG + تخفيض + تضارب الصندوق)
jest.mock('../../utils/linkageService', () => ({ areLinked: jest.fn().mockResolvedValue(false) }));
jest.mock('../../utils/luckyGiftEngine', () => ({ drawAndReserveWin: jest.fn() }));
jest.mock('../../utils/luckyOddsSeed', () => ({ getActiveTable: jest.fn() }));
jest.mock('../../utils/luckyReserve', () => ({ ensureReserveForBatch: jest.fn().mockResolvedValue({}) }));
jest.mock('../../utils/luckySpendLimit', () => ({ enforceDailySpendLimit: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../../models/VoiceRoom', () => ({ findById: jest.fn(() => ({ select: () => Promise.resolve(null) })) }));

const mongoose = require('mongoose');
const User = require('../../models/User');
const Gift = require('../../models/Gift');
const LuckyGiftLog = require('../../models/LuckyGiftLog');
const LedgerEntry = require('../../models/LedgerEntry');
const linkageService = require('../../utils/linkageService');
const { drawAndReserveWin } = require('../../utils/luckyGiftEngine');
const { getActiveTable } = require('../../utils/luckyOddsSeed');
const luckyGiftController = require('../luckyGiftController');

const ODDS_TABLE_FIXTURE = { version: 1, odds: [], hostPct: 0.10, roomPct: 0.02, poolPct: 0.83, rtpPpm: 500000 };

function chainable(value) {
    const p = Promise.resolve(value);
    p.select = () => p;
    p.session = () => p;
    return p;
}

function ageYearsAgo(years) {
    const d = new Date();
    d.setFullYear(d.getFullYear() - years);
    return d;
}

function makeDb() {
    return { users: new Map(), gifts: new Map(), logs: [] };
}
function seedUser(db, overrides) {
    const { walletCoinsPaid = 0, walletCoinsBonus = 0, ...rest } = overrides;
    const user = {
        _id: 'u_default', walletCoinsPaid, walletCoinsBonus, walletBeansW: 0, walletBeansP: 0, walletUsdCents: 0,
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

// 🛡️ تتبّع تراجع لكل مستند عند لحظة تعديله فعلياً (لا لقطة شاملة للقاعدة عند بداية كل معاملة)
// — ضروري لأن اختبار التزامن أدناه يُشغِّل 5 معاملات حقيقية بالتزامن (Promise.all): لقطة شاملة
// في بداية كل معاملة تصبح "قديمة" إن التزمت معاملة أخرى بالمنتصف، فيُعيد تراجع معاملة فاشلة
// قيماً قديمة فوق التزام ناجح لمعاملة أخرى بالتزامن (نفس نمط adminController.moneyRaceAtomicity.test.js)
const { AsyncLocalStorage } = require('async_hooks');
const txContext = new AsyncLocalStorage();
function recordUndo(map, key, beforeValue) {
    const ctx = txContext.getStore();
    if (ctx) ctx.undo.push({ map, key, before: beforeValue });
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
        recordUndo(db.users, row._id, { ...row });
        if (update.$inc) for (const k of Object.keys(update.$inc)) row[k] = (row[k] || 0) + update.$inc[k];
        if (update.$set) Object.assign(row, update.$set);
        return chainable({ ...row });
    });
    jest.spyOn(User, 'updateOne').mockImplementation((filter, update) => {
        const row = db.users.get(String(filter._id));
        if (!row) return chainable({ matchedCount: 0 });
        recordUndo(db.users, row._id, { ...row });
        if (update.$set) Object.assign(row, update.$set);
        return chainable({ matchedCount: 1 });
    });
    jest.spyOn(Gift, 'findById').mockImplementation((id) => chainable(db.gifts.get(String(id)) || null));
    jest.spyOn(LedgerEntry, 'findOne').mockImplementation(() => chainable(null));
    jest.spyOn(LedgerEntry, 'create').mockImplementation((docs) => {
        const arr = Array.isArray(docs) ? docs : [docs];
        return Promise.resolve(arr.map((d, i) => ({ ...d, _id: `ledger_${i}_${Date.now()}_${Math.random()}` })));
    });
    jest.spyOn(LuckyGiftLog, 'create').mockImplementation((docs) => {
        const arr = Array.isArray(docs) ? docs : [docs];
        const created = arr.map((d, i) => ({ ...d, _id: `lucky_${db.logs.length + i}` }));
        db.logs.push(...created);
        return Promise.resolve(created);
    });
    getActiveTable.mockResolvedValue(ODDS_TABLE_FIXTURE);
    jest.spyOn(mongoose, 'startSession').mockImplementation(async () => ({
        withTransaction: async (fn) => {
            const ctx = { undo: [] };
            try {
                await txContext.run(ctx, fn);
            } catch (error) {
                for (let i = ctx.undo.length - 1; i >= 0; i--) {
                    const { map, key, before } = ctx.undo[i];
                    map.set(key, before);
                }
                throw error;
            }
        },
        endSession: async () => {}
    }));
}

function mockRes() {
    return { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
}
function makeFakeIo() { return { to: () => ({ emit: () => {} }), emit: () => {} }; }
function mockReq(overrides) {
    return { user: { id: 's1' }, body: {}, app: { get: () => makeFakeIo() }, ...overrides };
}

afterEach(() => {
    jest.restoreAllMocks();
    drawAndReserveWin.mockReset();
    getActiveTable.mockReset();
    linkageService.areLinked.mockReset().mockResolvedValue(false);
});

describe('sendLuckyGift — خصم المرسل ذرّي', () => {

    test('5 إرسالات متزامنة، رصيد يكفي إرساله واحدة بالضبط: واحدة فقط تنجح، لا خصم مزدوج', async () => {
        const db = makeDb();
        const sender = seedUser(db, { _id: 's1', walletCoinsPaid: 10 });
        seedUser(db, { _id: 'r1' });
        seedGift(db, { _id: 'g1', price: 10 });
        wireMocks(db);
        drawAndReserveWin.mockResolvedValue({ multiplier: 0, winAmount: 0, roll: 0, nonce: 0, tableVersion: 1, serverSeedHash: 'h', clientSeed: 'c' });

        const reqs = Array.from({ length: 5 }, () => mockReq({ body: { receiverId: 'r1', giftId: 'g1' } }));
        const reses = Array.from({ length: 5 }, () => mockRes());
        await Promise.all(reqs.map((req, i) => luckyGiftController.sendLuckyGift(req, reses[i])));

        const bodies = reses.map(r => r.json.mock.calls[0][0]);
        const successCount = bodies.filter(b => b.status === 'success').length;
        const failCount = bodies.filter(b => b.status === 'fail').length;
        expect(successCount).toBe(1);
        expect(failCount).toBe(4);
        expect(sender.walletCoinsPaid).toBe(0); // ✅ ليس سالباً، وليس مخصوماً 5 مرات
    });

    test('مسار سعيد فردي بلا تزامن: يخصم السعر ويُسجِّل LuckyGiftLog', async () => {
        const db = makeDb();
        const sender = seedUser(db, { _id: 's1', walletCoinsPaid: 100 });
        seedUser(db, { _id: 'r1' });
        seedGift(db, { _id: 'g1', price: 10 });
        wireMocks(db);
        drawAndReserveWin.mockResolvedValue({ multiplier: 2, winAmount: 20, roll: 0, nonce: 0, tableVersion: 1, serverSeedHash: 'h', clientSeed: 'c' });

        const req = mockReq({ body: { receiverId: 'r1', giftId: 'g1' } });
        const res = mockRes();
        await luckyGiftController.sendLuckyGift(req, res);

        expect(res.status).toHaveBeenCalledWith(200);
        // ✅ 100 - 10 (إرسال، من المدفوع) = 90، ثم 20 ربح يُضاف كـcoins_lucky لا coins_paid/bonus
        expect(sender.walletCoinsPaid).toBe(90);
        expect(sender.walletCoinsLucky).toBe(20);
        expect(db.logs).toHaveLength(1);
        expect(db.logs[0]).toMatchObject({ winAmount: 20, paidMultiplier: 2, drawnMultiplier: 2 });
    });

    test('هدية ليست "محظوظة" (lucky.tier غير مضبوط): تُرفَض 404 ولا تمر بمحرّك القرعة', async () => {
        const db = makeDb();
        seedUser(db, { _id: 's1', walletCoinsPaid: 100 });
        seedUser(db, { _id: 'r1' });
        seedGift(db, { _id: 'g1', price: 10, lucky: { tier: null } });
        wireMocks(db);

        const req = mockReq({ body: { receiverId: 'r1', giftId: 'g1' } });
        const res = mockRes();
        await luckyGiftController.sendLuckyGift(req, res);

        expect(res.status).toHaveBeenCalledWith(404);
        expect(drawAndReserveWin).not.toHaveBeenCalled();
    });
});

describe('sendLuckyGift — بوابة 18+', () => {
    afterEach(() => jest.restoreAllMocks());

    test('مرسل عمره أقل من 18 عاماً: يُرفَض 403 قبل أي خصم', async () => {
        const db = makeDb();
        const sender = seedUser(db, { _id: 's1', walletCoinsPaid: 100, birthDate: ageYearsAgo(16) });
        seedUser(db, { _id: 'r1' });
        seedGift(db, { _id: 'g1', price: 10 });
        wireMocks(db);

        const req = mockReq({ body: { receiverId: 'r1', giftId: 'g1' } });
        const res = mockRes();
        await luckyGiftController.sendLuckyGift(req, res);

        expect(res.status).toHaveBeenCalledWith(403);
        expect(sender.walletCoinsPaid).toBe(100);
        expect(drawAndReserveWin).not.toHaveBeenCalled();
    });

    test('مرسل عمره 18 تماماً (تجاوز العيد بيوم واحد): يُقبَل', async () => {
        const db = makeDb();
        const birth18 = ageYearsAgo(18);
        birth18.setDate(birth18.getDate() - 1);
        seedUser(db, { _id: 's1', walletCoinsPaid: 100, birthDate: birth18 });
        seedUser(db, { _id: 'r1' });
        seedGift(db, { _id: 'g1', price: 10 });
        wireMocks(db);
        drawAndReserveWin.mockResolvedValue({ multiplier: 0, winAmount: 0, roll: 0, nonce: 0, tableVersion: 1, serverSeedHash: 'h', clientSeed: 'c' });

        const req = mockReq({ body: { receiverId: 'r1', giftId: 'g1' } });
        const res = mockRes();
        await luckyGiftController.sendLuckyGift(req, res);

        expect(res.status).toHaveBeenCalledWith(200);
    });
});

describe('sendLuckyGift — حسابان مرتبطان: حصة المضيف ترويجية بالكامل', () => {
    afterEach(() => jest.restoreAllMocks());

    test('حسابان مرتبطان: حصة المضيف (10٪) تُضاف إلى beans_p فقط، لا beans_w إطلاقاً', async () => {
        const db = makeDb();
        seedUser(db, { _id: 's1', walletCoinsPaid: 100 });
        const receiver = seedUser(db, { _id: 'r1' });
        seedGift(db, { _id: 'g1', price: 10 });
        wireMocks(db);
        linkageService.areLinked.mockResolvedValueOnce(true);
        drawAndReserveWin.mockResolvedValue({ multiplier: 0, winAmount: 0, roll: 0, nonce: 0, tableVersion: 1, serverSeedHash: 'h', clientSeed: 'c' });

        const req = mockReq({ body: { receiverId: 'r1', giftId: 'g1' } });
        const res = mockRes();
        await luckyGiftController.sendLuckyGift(req, res);

        expect(res.status).toHaveBeenCalledWith(200);
        expect(receiver.walletBeansW).toBe(0);
        expect(receiver.walletBeansP).toBe(1); // 10 × 10٪ = 1
    });

    test('حسابان غير مرتبطان، إرسال بكوينز مدفوعة: حصة المضيف تذهب beans_w القابلة للسحب', async () => {
        const db = makeDb();
        seedUser(db, { _id: 's1', walletCoinsPaid: 100 });
        const receiver = seedUser(db, { _id: 'r1' });
        seedGift(db, { _id: 'g1', price: 10 });
        wireMocks(db);
        drawAndReserveWin.mockResolvedValue({ multiplier: 0, winAmount: 0, roll: 0, nonce: 0, tableVersion: 1, serverSeedHash: 'h', clientSeed: 'c' });

        const req = mockReq({ body: { receiverId: 'r1', giftId: 'g1' } });
        const res = mockRes();
        await luckyGiftController.sendLuckyGift(req, res);

        expect(res.status).toHaveBeenCalledWith(200);
        expect(receiver.walletBeansW).toBe(1);
        expect(receiver.walletBeansP).toBe(0);
    });
});
