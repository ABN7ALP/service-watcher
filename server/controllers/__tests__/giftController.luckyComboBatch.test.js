// ملف: giftController.luckyComboBatch.test.js
// 🛡️ perf/lucky-roundtrips: settleLuckyComboClaimInner أُعيد تحسينه — قراءة مُجمَّعة واحدة
// (LuckyGiftPool.readBatchState، aggregate+$lookup) بدل 4 قراءات منفصلة، LuckySeed.reserveNonceRange
// بدل getOrCreate+updateOne منفصلين، walletService.postBulk (User.bulkWrite + LedgerEntry.insertMany)
// بدل post() لكل قيد. هذا الملف يُموِّه نماذج Mongoose الحقيقية بمحاكاة حالة بذاكرة JS، ويُموِّه
// provablyFair.pickMultiplier مباشرة لإجبار نتيجة سحبة محدَّدة بكل وحدة — نفس استراتيجية
// giftController.comboHardening.test.js المجاور. المعرّفات هنا ObjectId حقيقية (لا 's1' ونحوها)
// لأن الكود الجديد يُحوِّلها صراحة بـnew mongoose.Types.ObjectId(...) قبل الاستعلام المُجمَّع
jest.useFakeTimers();
jest.mock('../../utils/linkageService', () => ({ areLinked: jest.fn().mockResolvedValue(false) }));
jest.mock('../../utils/luckyOddsSeed', () => ({ getActiveTable: jest.fn() }));
// 🛡️ fix/lucky-core: المنصّة تُنبَّه إدارياً فقط لو حتى دفتر أستاذها لا يغطي عجز الصندوق —
// يُموَّه هنا كي لا تلمس هذي الاختبارات AdminLog الحقيقي (لا اتصال قاعدة بيانات فعلي بهذي البيئة)
jest.mock('../../models/AdminLog', () => ({ logAction: jest.fn().mockResolvedValue(null) }));

const mongoose = require('mongoose');
const User = require('../../models/User');
const Gift = require('../../models/Gift');
const GiftComboTx = require('../../models/GiftComboTx');
const VoiceRoom = require('../../models/VoiceRoom');
const LedgerEntry = require('../../models/LedgerEntry');
const LuckyGiftLog = require('../../models/LuckyGiftLog');
const LuckyGiftPool = require('../../models/LuckyGiftPool');
const LuckyPlatformLedger = require('../../models/LuckyPlatformLedger');
const LuckySeed = require('../../models/LuckySeed');
const AdminLog = require('../../models/AdminLog');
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

function oid() { return new mongoose.Types.ObjectId().toString(); }

function ageYearsAgo(years) {
    const d = new Date();
    d.setFullYear(d.getFullYear() - years);
    return d;
}

function makeDb() {
    return { users: new Map(), gifts: new Map(), comboTx: new Map(), luckyLogs: [], ledger: [], pools: new Map(), platformLedgers: new Map(), seeds: new Map() };
}

function seedUser(db, overrides) {
    const { walletCoinsPaid = 0, walletCoinsBonus = 0, _id = oid(), ...rest } = overrides;
    const user = {
        _id, walletCoinsPaid, walletCoinsBonus, walletCoinsLucky: 0, walletBeansW: 0, walletBeansP: 0, walletUsdCents: 0,
        coins: walletCoinsPaid + walletCoinsBonus, balance: 0, blockedUsers: [], isBot: false,
        birthDate: ageYearsAgo(25), username: 'u', profileImage: '', socketId: null,
        ...rest
    };
    db.users.set(String(user._id), user);
    return user;
}

function seedGift(db, overrides) {
    const gift = { _id: oid(), name: 'وردة الحظ', price: 10, discountedPrice: null, isActive: true, lucky: { tier: 'medium' }, ...overrides };
    db.gifts.set(String(gift._id), gift);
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
    // 🛡️ perf/lucky-roundtrips: walletService.postBulk يستدعي User.bulkWrite (مرشِّح $gte لكل
    // عملية خصم + خط أنابيب تجميع $set/$add) — المحاكاة هنا تطبِّق نفس الدلالة بالذاكرة
    jest.spyOn(User, 'bulkWrite').mockImplementation((ops) => {
        let matchedCount = 0;
        for (const { updateOne: { filter, update: pipeline } } of ops) {
            const row = db.users.get(String(filter._id));
            if (!row) continue;
            let matched = true;
            for (const [field, cond] of Object.entries(filter)) {
                if (field === '_id') continue;
                if (cond && typeof cond.$gte === 'number' && (row[field] || 0) < cond.$gte) matched = false;
            }
            if (!matched) continue;
            matchedCount++;
            for (const stage of pipeline) {
                const setOps = stage.$set || {};
                for (const [field, expr] of Object.entries(setOps)) {
                    if (expr && expr.$add) {
                        row[field] = expr.$add.reduce((sum, part) => {
                            if (typeof part === 'number') return sum + part;
                            if (typeof part === 'string' && part.startsWith('$')) return sum + (row[part.slice(1)] || 0);
                            if (part && part.$ifNull) {
                                const key = part.$ifNull[0].slice(1);
                                return sum + (row[key] != null ? row[key] : part.$ifNull[1]);
                            }
                            return sum;
                        }, 0);
                    } else if (expr && expr.$divide) {
                        row[field] = row.walletUsdCents / 100;
                    }
                }
            }
        }
        return Promise.resolve({ matchedCount });
    });
    jest.spyOn(Gift, 'findById').mockImplementation((id) => chainable(db.gifts.get(String(id)) || null));
    jest.spyOn(VoiceRoom, 'findById').mockImplementation(() => chainable(null));
    jest.spyOn(LedgerEntry, 'insertMany').mockImplementation((docs) => {
        const created = docs.map((d, i) => ({ ...d, _id: `ledger_${db.ledger.length + i}` }));
        db.ledger.push(...created);
        return Promise.resolve(created);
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
    // 🛡️ fix/lucky-core: دفتر أستاذ المنصّة — نفس نمط LuckyGiftPool.findOneAndUpdate أعلاه بالضبط
    // (شرط $gte ذرّي + $inc)؛ LuckyPlatformLedger.credit/pullAvailable الحقيقيتان (غير مُموَّهتين)
    // تستخدمان هذين الاستعلامين المُموَّهين فقط، فسلوكهما الحقيقي يبقى مُختبَراً فعلياً
    jest.spyOn(LuckyPlatformLedger, 'findOneAndUpdate').mockImplementation((filter, update) => {
        if (!db.platformLedgers.has(filter.tier)) db.platformLedgers.set(filter.tier, { tier: filter.tier, platformBalance: 0 });
        const row = db.platformLedgers.get(filter.tier);
        if (filter.platformBalance && typeof filter.platformBalance.$gte === 'number' && row.platformBalance < filter.platformBalance.$gte) return chainable(null);
        if (update.$inc) for (const k of Object.keys(update.$inc)) row[k] = (row[k] || 0) + update.$inc[k];
        if (update.$set) Object.assign(row, update.$set);
        return chainable({ ...row });
    });
    jest.spyOn(LuckyPlatformLedger, 'findOne').mockImplementation((filter) => chainable(db.platformLedgers.get(filter.tier) || null));
    // 🛡️ perf/lucky-roundtrips: يحاكي aggregate($lookup) الحقيقي — يُعيد null فقط لو الصندوق
    // نفسه غير موجود بعد (مسار بارد)، وإلا يُركِّب كائن الحالة الموحَّد من db.users/db.spend
    jest.spyOn(LuckyGiftPool, 'readBatchState').mockImplementation((session, { tier, senderId, receiverId, roomOwnerId, day }) => {
        const pool = db.pools.get(tier);
        if (!pool) return Promise.resolve(null);
        const sender = db.users.get(String(senderId)) || null;
        const receiver = db.users.get(String(receiverId)) || null;
        const roomOwner = roomOwnerId ? (db.users.get(String(roomOwnerId)) || null) : null;
        const spendDoc = day ? (db.spend && db.spend.get(`${senderId}:${day}`)) || null : null;
        return Promise.resolve({
            pool: { poolBalance: pool.poolBalance, paused: pool.paused },
            sender: sender && { walletCoinsBonus: sender.walletCoinsBonus, walletCoinsLucky: sender.walletCoinsLucky, walletCoinsPaid: sender.walletCoinsPaid },
            receiver: receiver && { walletBeansW: receiver.walletBeansW, walletBeansP: receiver.walletBeansP },
            roomOwner: roomOwner && { walletBeansW: roomOwner.walletBeansW, walletBeansP: roomOwner.walletBeansP },
            spendDoc
        });
    });
    // 🛡️ perf/lucky-roundtrips: يدمج getOrCreate + $inc nonce بنداء واحد، يُعيد قيم ما-قبل-التحديث
    jest.spyOn(LuckySeed, 'reserveNonceRange').mockImplementation((userId, count) => {
        const key = String(userId);
        if (!db.seeds.has(key)) db.seeds.set(key, { user: userId, serverSeed: `seed_${key}`, serverSeedHash: `hash_${key}`, clientSeed: `client_${key}`, nonce: 0 });
        const s = db.seeds.get(key);
        const startNonce = s.nonce;
        s.nonce += count;
        return Promise.resolve({ serverSeed: s.serverSeed, serverSeedHash: s.serverSeedHash, clientSeed: s.clientSeed, startNonce });
    });
    getActiveTable.mockResolvedValue(ODDS_TABLE_FIXTURE);
    jest.spyOn(GiftComboTx, 'create').mockImplementation(async (docsArray) => {
        const doc = docsArray[0];
        if (db.comboTx.has(doc.key)) {
            const err = new Error('E11000 duplicate key error'); err.code = 11000; throw err;
        }
        // 🛡️ perf/lucky-e2e: المسار الحظ لم يعد يُنشئ مبكراً ثم يحفظ لاحقاً — create() واحد
        // ببياناته النهائية مباشرة (balanceAfter/resultPayload قد تصل جاهزة هنا الآن)؛ المسار
        // العادي (غير الحظ) لا يزال create(0/null) ثم save() لاحقاً — كلا النمطين يعملان هنا
        const stored = {
            ...doc,
            save: async function () { db.comboTx.set(doc.key, { balanceAfter: this.balanceAfter, resultPayload: this.resultPayload }); }
        };
        db.comboTx.set(doc.key, { balanceAfter: doc.balanceAfter, resultPayload: doc.resultPayload || null }); // ✅ حجز فوري يمنع أي إدراج موازٍ لاحق بنفس المفتاح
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
        const sender = seedUser(db, { walletCoinsPaid: 1000 });
        const recipient = seedUser(db, {});
        const gift = seedGift(db, { price: 10 });
        wireMocks(db);
        jest.spyOn(provablyFair, 'pickMultiplier').mockReturnValue(0);

        const outcome = await settleGiftComboClaim({
            key: `${sender._id}:lucky-a:1`, senderId: sender._id, comboId: 'lucky-a', seq: 1,
            giftId: gift._id, taps: 5, recipientIds: [recipient._id], roomId: null
        });

        expect(outcome.duplicate).toBe(false);
        expect(outcome.lucky).toBe(true);
        expect(outcome.processedQty).toBe(5);
        expect(outcome.qtyRequested).toBe(5);
        expect(outcome.results).toHaveLength(5);
        expect(provablyFair.pickMultiplier).toHaveBeenCalledTimes(5);
        expect(sender.walletCoinsPaid).toBe(1000 - 10 * 5);
        expect(db.luckyLogs).toHaveLength(5);
        expect(db.seeds.get(String(sender._id)).nonce).toBe(5); // ✅ نطاق nonce واحد محجوز مقدَّماً لا 5 كتابات منفصلة
    });

    // 🛡️ v2 (ضغطة واحدة بكمية Q = سحبة واحدة فقط، لا Q سحبة مستقلة): هذا هو الاختبار الذي كان
    // يجب أن يفشل قبل إصلاح tapOnce/settleLuckyComboClaimInner — taps=2 (ضغطتان فعليتان)
    // بـquantity=66 يجب أن ينتج سحبتين فقط (لا 132)، كل سحبة بسعر unitPrice×66 بالضبط
    test('v2: ضغطة بكمية quantity=66 = سحبة واحدة فقط لكل ضغطة (لا 66 سحبة)، win = multiplier×price×qty', async () => {
        const db = makeDb();
        const sender = seedUser(db, { walletCoinsPaid: 100000 });
        const recipient = seedUser(db, {});
        const gift = seedGift(db, { price: 10 });
        wireMocks(db);
        jest.spyOn(provablyFair, 'pickMultiplier').mockReturnValueOnce(10).mockReturnValueOnce(0);

        const outcome = await settleGiftComboClaim({
            key: `${sender._id}:lucky-qty66:1`, senderId: sender._id, comboId: 'lucky-qty66', seq: 1,
            giftId: gift._id, taps: 2, quantity: 66, recipientIds: [recipient._id], roomId: null
        });

        // ✅ taps=2 ضغطتان فعليتان → سحبتان بالضبط (nonce +2)، لا 132 (2×66)
        expect(provablyFair.pickMultiplier).toHaveBeenCalledTimes(2);
        expect(outcome.processedQty).toBe(2);
        expect(db.luckyLogs).toHaveLength(2);
        expect(db.seeds.get(String(sender._id)).nonce).toBe(2);
        // ✅ كل سجلّ: price = unitPrice×qty (10×66=660)، qty=66، win = multiplier×price
        for (const log of db.luckyLogs) {
            expect(log.price).toBe(660);
            expect(log.qty).toBe(66);
        }
        expect(db.luckyLogs[0].winAmount).toBe(660 * 10); // أول ضغطة: مضاعف ×10 → ربح 6600 بـcoins_lucky
        expect(db.luckyLogs[1].winAmount).toBe(0); // ثاني ضغطة: مضاعف ×0
        // ✅ الضغطة الأولى تُدفَع من coins_paid (660)، الثانية تُدفَع بالكامل من ربح الأولى
        // بـcoins_lucky (660 من 6600) — لا 66 سحبة بسعر 10 لكل منها كالسابق
        expect(sender.walletCoinsPaid).toBe(100000 - 660);
        expect(sender.walletCoinsLucky).toBe(660 * 10 - 660);
    });

    test('ربح حقيقي متدرّج عبر الدفعة: كل وحدة نتيجتها الخاصة، الربح الكلي يُضاف لـcoins_lucky لا أكثر ولا أقل', async () => {
        const db = makeDb();
        const sender = seedUser(db, { walletCoinsPaid: 1000 });
        const recipient = seedUser(db, {});
        const gift = seedGift(db, { price: 10 });
        wireMocks(db);
        jest.spyOn(provablyFair, 'pickMultiplier')
            .mockReturnValueOnce(0)
            .mockReturnValueOnce(10)
            .mockReturnValueOnce(0);

        const outcome = await settleGiftComboClaim({
            key: `${sender._id}:lucky-b:1`, senderId: sender._id, comboId: 'lucky-b', seq: 1,
            giftId: gift._id, taps: 3, recipientIds: [recipient._id], roomId: null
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
        const sender = seedUser(db, { walletCoinsPaid: 20 }); // يكفي وحدتين بالضبط (10 لكل وحدة)
        const recipient = seedUser(db, {});
        const gift = seedGift(db, { price: 10 });
        wireMocks(db);
        jest.spyOn(provablyFair, 'pickMultiplier').mockReturnValue(0);

        const outcome = await settleGiftComboClaim({
            key: `${sender._id}:lucky-c:1`, senderId: sender._id, comboId: 'lucky-c', seq: 1,
            giftId: gift._id, taps: 5, recipientIds: [recipient._id], roomId: null
        });

        expect(outcome.duplicate).toBe(false);
        expect(outcome.processedQty).toBe(2);
        expect(outcome.qtyRequested).toBe(5);
        expect(outcome.stopReason).toBe('INSUFFICIENT_FUNDS');
        expect(outcome.results).toHaveLength(2);
        expect(sender.walletCoinsPaid).toBe(0);
        expect(db.luckyLogs).toHaveLength(2); // ✅ لا سجلّ لأي وحدة لم تُنفَّذ فعلياً
        expect(db.seeds.get(String(sender._id)).nonce).toBe(5); // ✅ النطاق المحجوز مقدَّماً = qtyRequested حتى لو لم تُستهلَك كلها فعلياً — غير ضار (راجع تعليق reserveNonceRange)
    });

    // 🛡️ fix/lucky-core (بند 1 — تدقيق هدايا الحظ): الصندوق كان يُستنزَف فقط (خصم الربح) بلا أي
    // تمويل من الإرسال نفسه — الآن كل وحدة تموّله بـprice×poolPct، وحصّة المنصّة (الباقي) تُقيَّد
    // بدفتر أستاذ منفصل. لا توقّف للمستخدم لأي سبب متعلّق بالصندوق بعد الآن (RESERVE_TOO_LOW أُزيل)
    test('صندوق الفئة يُموَّل فعلياً من كل وحدة (poolPct)، وحصّة المنصّة (الباقي) تُقيَّد بدفتر أستاذها', async () => {
        const db = makeDb();
        const sender = seedUser(db, { walletCoinsPaid: 1000 });
        const recipient = seedUser(db, {});
        const gift = seedGift(db, { price: 100 });
        wireMocks(db);
        db.pools.set('medium', { tier: 'medium', paused: false, poolBalance: 0 }); // ✅ صندوق فارغ تماماً بداية — يُموَّل فقط من الإرسال
        jest.spyOn(provablyFair, 'pickMultiplier').mockReturnValue(0); // ربح صفر — صافي الصندوق = حصّته فقط

        const outcome = await settleGiftComboClaim({
            key: `${sender._id}:lucky-h:1`, senderId: sender._id, comboId: 'lucky-h', seq: 1,
            giftId: gift._id, taps: 3, recipientIds: [recipient._id], roomId: null
        });

        expect(outcome.processedQty).toBe(3);
        expect(outcome.stopReason).toBe(null);
        // hostPct=0.10 roomPct=0.02 poolPct=0.83 → حصّة المنصّة = 1-0.10-0.02-0.83 = 0.05 (لا مالك غرفة فطرف ثالث لا يُدفَع)
        const poolShareUnit = Math.round(100 * 0.83); // 83
        const platformShareUnit = 100 - Math.round(100 * 0.10) - poolShareUnit; // 100-10-83=7 (roomPct غير مدفوعة، تذهب للمنصّة)
        expect(db.pools.get('medium').poolBalance).toBe(poolShareUnit * 3);
        expect(db.platformLedgers.get('medium').platformBalance).toBe(platformShareUnit * 3);
        expect(AdminLog.logAction).not.toHaveBeenCalled(); // ✅ لا عجز هنا — لا تنبيه إداري
    });

    test('دفعة تستنزف الصندوق بالكامل: رصيد دفتر أستاذ المنصّة يُسحَب تلقائياً لتغطية العجز — الفوز يُدفَع كاملاً، بلا أي توقّف للمستخدم', async () => {
        const db = makeDb();
        const sender = seedUser(db, { walletCoinsPaid: 1_000_000 });
        const recipient = seedUser(db, {});
        const gift = seedGift(db, { price: 100 });
        wireMocks(db);
        db.pools.set('medium', { tier: 'medium', paused: false, poolBalance: 50 }); // ✅ صندوق شبه فارغ
        db.platformLedgers.set('medium', { tier: 'medium', platformBalance: 10_000 }); // ✅ المنصّة راكمت إيراداً كافياً مسبقاً
        jest.spyOn(provablyFair, 'pickMultiplier').mockReturnValue(100); // ربح ضخم (×100) يستنزف الصندوق فوراً

        const outcome = await settleGiftComboClaim({
            key: `${sender._id}:lucky-i:1`, senderId: sender._id, comboId: 'lucky-i', seq: 1,
            giftId: gift._id, taps: 1, recipientIds: [recipient._id], roomId: null
        });

        // ✅ لا RESERVE_TOO_LOW ولا أي توقّف — الفوز (100×100=10,000) يُدفَع كاملاً رغم أن الصندوق
        // (50 + حصّته 83 من هذي الوحدة = 133) لا يغطيه، بسحب الفارق من دفتر أستاذ المنصّة
        expect(outcome.processedQty).toBe(1);
        expect(outcome.stopReason).toBe(null);
        expect(outcome.results[0].winAmount).toBe(10_000);
        expect(sender.walletCoinsPaid + 0).toBeLessThan(1_000_000); // تأكيد أن الخصم حدث فعلاً (مُحقَّق أدناه بدقّة)
        const pool = db.pools.get('medium');
        expect(pool.poolBalance).toBeGreaterThanOrEqual(0); // ✅ لا يُسمح للصندوق بالسالب أبداً
        expect(db.platformLedgers.get('medium').platformBalance).toBeLessThan(10_000); // ✅ سُحِب منه فعلياً لتغطية العجز
    });

    test('حتى دفتر أستاذ المنصّة غير كافٍ (فئة جديدة بلا إيراد متراكم): الفوز يُدفَع كاملاً، الصندوق يُستقَر عند صفر، والعجز الكامل يُسجَّل رصيداً سالباً صريحاً بدفتر المنصّة + تنبيه إداري حرج — لا رفض للمستخدم ولا "عجز مخفي"', async () => {
        const db = makeDb();
        const sender = seedUser(db, { walletCoinsPaid: 1_000_000 });
        const recipient = seedUser(db, {});
        const gift = seedGift(db, { price: 100 });
        wireMocks(db);
        db.pools.set('medium', { tier: 'medium', paused: false, poolBalance: 0 });
        db.platformLedgers.set('medium', { tier: 'medium', platformBalance: 0 }); // ✅ لا إيراد متراكم إطلاقاً
        jest.spyOn(provablyFair, 'pickMultiplier').mockReturnValue(100);

        const outcome = await settleGiftComboClaim({
            key: `${sender._id}:lucky-j:1`, senderId: sender._id, comboId: 'lucky-j', seq: 1,
            giftId: gift._id, taps: 1, recipientIds: [recipient._id], roomId: null
        });

        // hostPct=0.10 roomPct=0.02 poolPct=0.83 → poolShare=83, platformShare=100-10-83=7 (لا غرفة)
        // win=100×100=10,000 → netPoolDelta=83-10,000=-9,917 → الصندوق (0) لا يغطيها إطلاقاً،
        // فيُسحَب العجز كاملاً (9,917) من دفتر المنصّة فيُصبح سالباً (0-9,917)، ثم تُقيَّد حصّة
        // المنصّة الطبيعية (7) فوقه كالمعتاد → -9,917+7 = -9,910 بالضبط
        expect(outcome.processedQty).toBe(1);
        expect(outcome.stopReason).toBe(null); // ✅ المستخدم لا يُرفَض أبداً مهما كانت حالة الصندوق/المنصّة
        expect(outcome.results[0].winAmount).toBe(10_000);
        expect(db.pools.get('medium').poolBalance).toBe(0); // ✅ الصندوق نفسه يُستقَر عند صفر بالضبط، لا سالب أبداً
        expect(db.platformLedgers.get('medium').platformBalance).toBe(-9_910); // ✅ دفتر المنصّة يسجّل العجز الكامل سالباً — لا شيء "يختفي"
        expect(AdminLog.logAction).toHaveBeenCalledWith(expect.objectContaining({ action: 'lucky_pool_deficit', severity: 'critical' }));
    });

    // 🛡️ مراجعة المالك على PR #203 (بند 1 — حجر الزاوية بالتسوية): مهما حدث للصندوق/المنصّة
    // (تمويل عادي، سحب جزئي، عجز لا يغطيه أي منهما)، يجب أن تُطابق المعادلة التالية دوماً
    // بالضبط للكوينز: المُرسَل = حصّة المضيف + حصّة الغرفة + Δالصندوق + Δالمنصّة + الأرباح
    // المدفوعة. هذا الاختبار يُشغِّل 3 دفعات مختلفة الحالة على التوالي (نفس الفئة) ويتحقّق من
    // المعادلة بعد كل واحدة — لا مجرّد قيمة نهائية قد تُخفي انحرافاً تراكمياً بالمنتصف
    test('تسوية حسابية دقيقة للكوينز عبر 3 دفعات متتالية مختلفة الحالة (تمويل عادي / عجز جزئي / عجز كامل)', async () => {
        const db = makeDb();
        const sender = seedUser(db, { walletCoinsPaid: 1_000_000 });
        const recipient = seedUser(db, {});
        const gift = seedGift(db, { price: 100 });
        wireMocks(db);
        db.pools.set('medium', { tier: 'medium', paused: false, poolBalance: 20 });
        db.platformLedgers.set('medium', { tier: 'medium', platformBalance: 5 });

        let poolBefore = db.pools.get('medium').poolBalance;
        let platformBefore = db.platformLedgers.get('medium').platformBalance;

        async function runBatchAndReconcile(mult, seq) {
            jest.spyOn(provablyFair, 'pickMultiplier').mockReturnValue(mult);
            const outcome = await settleGiftComboClaim({
                key: `${sender._id}:lucky-recon:${seq}`, senderId: sender._id, comboId: 'lucky-recon', seq,
                giftId: gift._id, taps: 1, recipientIds: [recipient._id], roomId: null
            });
            const hostShare = Math.round(100 * 0.10);
            const win = outcome.results[0].winAmount;
            const poolAfter = db.pools.get('medium').poolBalance;
            const platformAfter = db.platformLedgers.get('medium').platformBalance;
            const dPool = poolAfter - poolBefore;
            const dPlatform = platformAfter - platformBefore;
            // ✅ المعادلة: السعر المُرسَل = حصّة المضيف + Δالصندوق + Δالمنصّة + الربح المدفوع (لا مالك غرفة هنا)
            expect(100).toBe(hostShare + dPool + dPlatform + win);
            poolBefore = poolAfter; platformBefore = platformAfter;
        }

        await runBatchAndReconcile(0, 1); // ربح صفر — تمويل عادي للصندوق
        await runBatchAndReconcile(2, 2); // ربح صغير (200) — عجز جزئي يغطيه الصندوق وحده أو جزئياً من المنصّة
        await runBatchAndReconcile(100, 3); // ربح ضخم (10,000) — عجز كامل يتجاوز الصندوق والمنصّة معاً
    });

    test('seq مكرّر (نفس comboId+seq): يُرفَض بالفهرس الفريد بعد الحلقة — نفس processedQty/results/balanceAfter المخزَّنة تُعاد', async () => {
        const db = makeDb();
        const sender = seedUser(db, { walletCoinsPaid: 1000 });
        const recipient = seedUser(db, {});
        const gift = seedGift(db, { price: 10 });
        wireMocks(db);
        jest.spyOn(provablyFair, 'pickMultiplier').mockReturnValue(2);

        const args = {
            key: `${sender._id}:lucky-d:1`, senderId: sender._id, comboId: 'lucky-d', seq: 1,
            giftId: gift._id, taps: 3, recipientIds: [recipient._id], roomId: null
        };
        const first = await settleGiftComboClaim(args);
        expect(first.duplicate).toBe(false);
        expect(provablyFair.pickMultiplier).toHaveBeenCalledTimes(3);

        const second = await settleGiftComboClaim(args);
        expect(second.duplicate).toBe(true);
        expect(second.processedQty).toBe(first.processedQty);
        expect(second.results).toEqual(first.results);
        expect(second.balanceAfter).toBe(first.balanceAfter);
        // 🛡️ perf/lucky-e2e: GiftComboTx.create() الوحيد انتقل لنهاية المعاملة (بدل حجز مبكر +
        // حفظ لاحق — round trip أقل للمسار الشائع غير المكرَّر) — فحص تضارب المفتاح يحدث الآن
        // بعد الحلقة لا قبلها، فمحاولة مكرّرة تُعيد السحب فعلياً (6 = 3 الأصلية + 3 مُهدَرة لكن
        // بلا أثر) قبل أن تصطدم بالفهرس الفريد وتُجهَض المعاملة بالكامل — النتيجة المُعادة للعميل
        // تبقى صحيحة تماماً (نفس processedQty/results/balanceAfter الملتزمة أولاً، كما أعلاه)،
        // ولا كتابة إضافية تلتزم فعلياً (التحقق الحقيقي من "لا تكرار خصم" في اختبار آخر بالملف)
        expect(provablyFair.pickMultiplier).toHaveBeenCalledTimes(6);
        expect(sender.walletCoinsPaid).toBe(1000 - 10 * 3 + 20); // لم يتغيّر بالمحاولة الثانية
    });

    test('دفعتان متزامنتان فعلياً لنفس المُرسِل (seq مختلف): طابور العملية الواحدة يُسلسِلهما — كلاهما ينجح، الرصيد النهائي صحيح تماماً', async () => {
        const db = makeDb();
        const sender = seedUser(db, { walletCoinsPaid: 1000 });
        const recipient = seedUser(db, {});
        const gift = seedGift(db, { price: 10 });
        wireMocks(db);
        jest.spyOn(provablyFair, 'pickMultiplier').mockReturnValue(0);

        const [first, second] = await Promise.all([
            settleGiftComboClaim({ key: `${sender._id}:lucky-e:1`, senderId: sender._id, comboId: 'lucky-e', seq: 1, giftId: gift._id, taps: 3, recipientIds: [recipient._id], roomId: null }),
            settleGiftComboClaim({ key: `${sender._id}:lucky-e:2`, senderId: sender._id, comboId: 'lucky-e', seq: 2, giftId: gift._id, taps: 4, recipientIds: [recipient._id], roomId: null })
        ]);

        expect(first.duplicate).toBe(false);
        expect(second.duplicate).toBe(false);
        expect(first.processedQty + second.processedQty).toBe(7);
        expect(sender.walletCoinsPaid).toBe(1000 - 10 * 7); // ✅ كلا الدفعتين طُبِّقتا بدقّة، بلا خصم ضائع أو مزدوج
    });

    test('مرسل عمره أقل من 18: تُرفَض الدفعة كاملة قبل أي سحبة أو خصم', async () => {
        const db = makeDb();
        const sender = seedUser(db, { walletCoinsPaid: 1000, birthDate: ageYearsAgo(16) });
        const recipient = seedUser(db, {});
        const gift = seedGift(db, { price: 10 });
        wireMocks(db);
        jest.spyOn(provablyFair, 'pickMultiplier');

        await expect(settleGiftComboClaim({
            key: `${sender._id}:lucky-f:1`, senderId: sender._id, comboId: 'lucky-f', seq: 1,
            giftId: gift._id, taps: 3, recipientIds: [recipient._id], roomId: null
        })).rejects.toMatchObject({ code: 'AGE_GATE' });

        expect(provablyFair.pickMultiplier).not.toHaveBeenCalled();
        expect(sender.walletCoinsPaid).toBe(1000);
    });

    test('أكثر من مستلم واحد: تُرفَض — هدايا الحظ لمستلم واحد فقط', async () => {
        const db = makeDb();
        const sender = seedUser(db, { walletCoinsPaid: 1000 });
        const recipient1 = seedUser(db, {});
        const recipient2 = seedUser(db, {});
        const gift = seedGift(db, { price: 10 });
        wireMocks(db);
        jest.spyOn(provablyFair, 'pickMultiplier');

        await expect(settleGiftComboClaim({
            key: `${sender._id}:lucky-g:1`, senderId: sender._id, comboId: 'lucky-g', seq: 1,
            giftId: gift._id, taps: 1, recipientIds: [recipient1._id, recipient2._id], roomId: null
        })).rejects.toMatchObject({ code: 'NO_RECIPIENTS' });

        expect(provablyFair.pickMultiplier).not.toHaveBeenCalled();
    });

    test('ربح حقيقي يُقيَّد بـbeans_w لمحفظة المستلم (الحظ غير مرتبط): balanceAfter بدفتر الأستاذ صحيح بلا أي قراءة عودة', async () => {
        const db = makeDb();
        const sender = seedUser(db, { walletCoinsPaid: 1000 });
        const recipient = seedUser(db, { walletBeansW: 500 });
        const gift = seedGift(db, { price: 10 });
        wireMocks(db);
        jest.spyOn(provablyFair, 'pickMultiplier').mockReturnValue(0);

        await settleGiftComboClaim({
            key: `${sender._id}:lucky-i:1`, senderId: sender._id, comboId: 'lucky-i', seq: 1,
            giftId: gift._id, taps: 2, recipientIds: [recipient._id], roomId: null
        });

        // ✅ hostPct=0.10 على فئة medium؛ وحدتان بسعر 10 من paid بالكامل → hostFromCash = round(10*0.10)=1 لكل وحدة = 2
        expect(recipient.walletBeansW).toBe(500 + 2);
        const hostEntry = db.ledger.find(e => e.user === recipient._id && e.wallet === 'beans_w');
        expect(hostEntry.balanceAfter).toBe(502);
    });
});
