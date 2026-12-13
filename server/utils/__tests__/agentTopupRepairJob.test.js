// 🛡️ hotfix: تدقيق دفاعي لشحن الوكلاء — يتحقق أن dry يعدّ فقط بلا كتابة، apply يُضيف الائتمان
// الناقص فعلياً وذرّياً، وأن إعادة apply مرتين لا تُضاعف الائتمان أبداً (idempotent)
const mongoose = require('mongoose');
const AgentTransfer = require('../../models/AgentTransfer');
const LedgerEntry = require('../../models/LedgerEntry');
const User = require('../../models/User');
const walletService = require('../walletService');
const { runRepair, findMissingCredits } = require('../agentTopupRepairJob');

const T1 = { _id: 't1', toUser: 'u1', coins: 5000, createdAt: new Date() };
const T2 = { _id: 't2', toUser: 'u2', coins: 2000, createdAt: new Date() };

function setup() {
    const users = new Map([
        ['u1', { _id: 'u1', walletCoinsPaid: 0, walletCoinsBonus: 0, coins: 0, balance: 0 }],
        ['u2', { _id: 'u2', walletCoinsPaid: 2000, walletCoinsBonus: 0, coins: 2000, balance: 0 }]
    ]);
    const ledgerByKey = new Map();
    // ✅ t2 لها قيد ائتمان صحيح فعلاً (المسار الطبيعي) — t1 ناقصة الائتمان عمداً (محاكاة الخلل)
    ledgerByKey.set('t2:credit', { idempotencyKey: 't2:credit', refType: 'AgentTransfer', refId: 't2', wallet: 'coins_paid', delta: 2000 });

    jest.spyOn(AgentTransfer, 'find').mockReturnValue({ select: () => ({ lean: () => Promise.resolve([T1, T2]) }) });
    jest.spyOn(LedgerEntry, 'find').mockReturnValue({ select: () => ({ lean: () => Promise.resolve(Array.from(ledgerByKey.values())) }) });
    jest.spyOn(LedgerEntry, 'findOne').mockImplementation((filter) => ({ session: () => Promise.resolve(ledgerByKey.get(filter.idempotencyKey) || null) }));
    jest.spyOn(LedgerEntry, 'create').mockImplementation((docs) => {
        const created = docs.map(d => ({ ...d }));
        created.forEach(c => ledgerByKey.set(c.idempotencyKey, c));
        return Promise.resolve(created);
    });
    jest.spyOn(User, 'findOneAndUpdate').mockImplementation((filter, update) => {
        const row = users.get(String(filter._id));
        if (update.$inc) for (const k of Object.keys(update.$inc)) row[k] = (row[k] || 0) + update.$inc[k];
        return Promise.resolve({ ...row });
    });
    jest.spyOn(User, 'updateOne').mockImplementation((filter, update) => {
        const row = users.get(String(filter._id));
        if (update.$set) Object.assign(row, update.$set);
        return Promise.resolve({ matchedCount: 1 });
    });
    jest.spyOn(mongoose, 'startSession').mockResolvedValue({
        withTransaction: async (fn) => fn(),
        endSession: async () => {}
    });
    return { users, ledgerByKey };
}

describe('agentTopupRepairJob', () => {
    afterEach(() => jest.restoreAllMocks());

    test('findMissingCredits: يكتشف t1 فقط (t2 لديها قيد ائتمان صحيح)', async () => {
        setup();
        const missing = await findMissingCredits();
        expect(missing.map(t => t._id)).toEqual(['t1']);
    });

    test('dry: يعدّ فقط، لا يكتب شيئاً', async () => {
        const { users } = setup();
        const result = await runRepair({ apply: false });
        expect(result.affectedCount).toBe(1);
        expect(result.totalCoins).toBe(5000);
        expect(users.get('u1').walletCoinsPaid).toBe(0); // ✅ لم يتغيّر
    });

    test('apply: يضيف الائتمان الناقص فعلياً', async () => {
        const { users } = setup();
        const result = await runRepair({ apply: true });
        expect(result.affectedCount).toBe(1);
        expect(users.get('u1').walletCoinsPaid).toBe(5000);
        expect(users.get('u1').coins).toBe(5000);
    });

    test('apply مرتين: التشغيل الثاني لا يجد شيئاً ناقصاً (idempotent، لا ائتمان مضاعف)', async () => {
        const { users } = setup();
        await runRepair({ apply: true });
        expect(users.get('u1').walletCoinsPaid).toBe(5000);

        // ✅ إعادة التشغيل: findMissingCredits الآن يرى قيد t1 الذي أضافته apply الأولى فلا يُعيد شيئاً
        const second = await runRepair({ apply: true });
        expect(second.affectedCount).toBe(0);
        expect(users.get('u1').walletCoinsPaid).toBe(5000); // لا تضاعف
    });
});
