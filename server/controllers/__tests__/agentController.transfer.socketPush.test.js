// 🐛 hotfix: المسار كان يبثّ 'coinsReceived' فقط (لا مستمع له بالعميل — راجع public/js/app.js)
// فلا يتحدّث رصيد المستلم بالهيدر لحظياً رغم اكتمال القيد بقاعدة البيانات. يختبر أن المسار
// يبثّ الآن 'coinsUpdated' أيضاً (نفس حدث تحديث الرصيد المعتمَد بكل مسار آخر) بقيمة coins
// الطازجة بعد اكتمال المعاملة.
const mongoose = require('mongoose');
const User = require('../../models/User');
const Agent = require('../../models/Agent');
const AgentTransfer = require('../../models/AgentTransfer');
const AgentDailyCounter = require('../../models/AgentDailyCounter');
const LedgerEntry = require('../../models/LedgerEntry');
const SystemSettings = require('../../models/SystemSettings');
const linkageService = require('../../utils/linkageService');
const agentController = require('../agentController');

jest.mock('../../utils/botMessenger', () => ({ sendBotMessage: jest.fn().mockResolvedValue(null) }));

function chainable(value) {
    const p = Promise.resolve(value);
    p.select = () => p;
    p.session = () => p;
    p.populate = () => p;
    p.lean = () => p;
    return p;
}

const AGENT_USER_ID = '507f191e810c19729de860ea';
const AGENT_DOC_ID = '507f191e810c19729de860eb';
const RECIPIENT_ID = '507f191e810c19729de860ec';

describe('agentController.transfer — بثّ تحديث الرصيد لحظياً للمستلم', () => {
    afterEach(() => jest.restoreAllMocks());

    test('ينبعث coinsUpdated بالرصيد الصحيح بعد اكتمال التحويل (لا coinsReceived وحده)', async () => {
        const users = new Map([
            [AGENT_USER_ID, { _id: AGENT_USER_ID, walletAgentInventory: 10000, coins: 0, balance: 0, socketId: null, username: 'agent1' }],
            [RECIPIENT_ID, { _id: RECIPIENT_ID, walletCoinsPaid: 0, walletCoinsBonus: 0, coins: 0, balance: 0, socketId: 'socket-r1', customId: 'R1', username: 'recipient1' }]
        ]);
        const agents = new Map([[AGENT_DOC_ID, { _id: AGENT_DOC_ID, user: AGENT_USER_ID, status: 'active', totalTransfers: 0, totalCoinsTransferred: 0 }]]);
        const dailyCounters = new Map();
        const ledgerByKey = new Map();

        jest.spyOn(SystemSettings, 'getSettings').mockResolvedValue({
            agentTransferMinCoins: 1000, agentTransferMaxCoins: 500000, agentDailyCapCoins: 2000000, agentTransferRequirePin: false
        });
        jest.spyOn(linkageService, 'areLinked').mockResolvedValue(false);
        jest.spyOn(Agent, 'findOne').mockImplementation((filter) => chainable(Array.from(agents.values()).find(a => String(a.user) === String(filter.user)) || null));
        jest.spyOn(Agent, 'updateOne').mockImplementation((filter, update) => {
            const row = agents.get(String(filter._id));
            if (update.$inc) for (const k of Object.keys(update.$inc)) row[k] = (row[k] || 0) + update.$inc[k];
            return Promise.resolve({ matchedCount: 1 });
        });
        jest.spyOn(AgentTransfer, 'findOne').mockResolvedValue(null);
        jest.spyOn(AgentTransfer, 'create').mockImplementation((docs) => Promise.resolve(docs.map(d => ({ ...d }))));
        jest.spyOn(AgentDailyCounter, 'updateOne').mockImplementation(() => chainable({ acknowledged: true }));
        jest.spyOn(AgentDailyCounter, 'findOneAndUpdate').mockImplementation((filter, update) => {
            const key = `${filter.agent}:${filter.day}`;
            const row = dailyCounters.get(key) || { totalCoins: 0 };
            row.totalCoins += update.$inc.totalCoins;
            dailyCounters.set(key, row);
            return chainable({ ...row });
        });
        jest.spyOn(User, 'findById').mockImplementation((id) => chainable(users.get(String(id)) || null));
        jest.spyOn(User, 'findOne').mockImplementation((filter) => chainable(Array.from(users.values()).find(u => u.customId === filter.customId) || null));
        jest.spyOn(User, 'findOneAndUpdate').mockImplementation((filter, update) => {
            const row = users.get(String(filter._id));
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
            const row = users.get(String(filter._id));
            if (update.$set) Object.assign(row, update.$set);
            return chainable({ matchedCount: 1 });
        });
        jest.spyOn(LedgerEntry, 'findOne').mockImplementation((filter) => chainable(ledgerByKey.get(filter.idempotencyKey) || null));
        jest.spyOn(LedgerEntry, 'create').mockImplementation((docs) => {
            const arr = Array.isArray(docs) ? docs : [docs];
            const created = arr.map((d, i) => ({ ...d, _id: `ledger_${ledgerByKey.size + i}` }));
            created.forEach(c => ledgerByKey.set(c.idempotencyKey, c));
            return Promise.resolve(created);
        });
        jest.spyOn(mongoose, 'startSession').mockResolvedValue({
            withTransaction: async (fn) => fn(),
            endSession: async () => {}
        });

        const emit = jest.fn();
        const req = {
            user: { id: AGENT_USER_ID },
            body: { toCustomId: 'R1', coins: 3000, clientRequestId: 'req-socket-1' },
            app: { get: () => ({ to: () => ({ emit }) }) }
        };
        const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };

        await agentController.transfer(req, res);

        expect(res.status).toHaveBeenCalledWith(201);
        expect(users.get(RECIPIENT_ID).walletCoinsPaid).toBe(3000);
        expect(users.get(RECIPIENT_ID).coins).toBe(3000);

        const emittedEvents = emit.mock.calls.map(c => c[0]);
        expect(emittedEvents).toContain('coinsUpdated');
        const coinsUpdatedCall = emit.mock.calls.find(c => c[0] === 'coinsUpdated');
        expect(coinsUpdatedCall[1]).toEqual({ newCoins: 3000 });
    });
});
