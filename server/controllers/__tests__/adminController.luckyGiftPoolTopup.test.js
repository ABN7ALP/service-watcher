// ملف: adminController.luckyGiftPoolTopup.test.js
// 🛡️ feat/missing-admin-controls: "إضافة رصيد للصندوق" (seedLuckyGiftPool) هي كتابة مالية —
// يجب أن تكون ذرّية ومُثبَتة بسلوك تزامن حقيقي، نفس معيار adminController.moneyRaceAtomicity
// المجاور بالضبط. المسار يستخدم findOneAndUpdate بشرط $gte على poolBalance الحالي (لا
// قراءة-ثم-كتابة منفصلة) — هذا الاختبار يثبت أن خصمين متزامنين يتجاوز مجموعهما الرصيد لا
// يُسقِطان الصندوق تحت الصفر أبداً، وأن إضافتين متزامنتين (الحالة العادية بالواجهة) تُراكَمان
// بشكل صحيح معاً بلا فقد أي منهما

function chainable(value) {
    const p = Promise.resolve(value);
    p.session = () => p;
    return p;
}

const LuckyGiftPool = require('../../models/LuckyGiftPool');
const AdminLog = require('../../models/AdminLog');
const adminController = require('../adminController');

function makeDb(initialBalance) {
    return { pool: { tier: 'medium', poolBalance: initialBalance } };
}

// ✅ نفس أسلوب luckyGiftEngine.poolRace.test.js: محاكاة متزامنة لـfindOneAndUpdate تُطبِّق
// شرط $gte + $inc بشكل متزامن (synchronous) داخل نفس الاستدعاء — يُحاكي الضمان الذري الحقيقي
// لـMongo (أول طلب يصل ينفَّذ حتى نقطة التعليق الأولى قبل أن يبدأ الثاني فعلياً). عند فشل شرط
// $gte مع upsert:true وفهرس tier الفريد (unique)، Mongo الحقيقي يحاول إدراج مستند جديد فيصطدم
// بفهرس tier الفريد (E11000) — لا يعيد null بصمت؛ المحاكاة هنا تُطابق هذا السلوك الحقيقي بدقّة
// (راجع أيضاً عدم فحص adminController.seedLuckyGiftPool لـ`pool` الفارغة: الحماية الفعلية هنا
// فعلياً هي فهرس tier الفريد + upsert، لا شرط برمجي صريح على النتيجة)
function wireMocks(db) {
    jest.spyOn(LuckyGiftPool, 'findOneAndUpdate').mockImplementation((filter, update) => {
        if (filter.tier !== db.pool.tier) return chainable(null);
        if (db.pool.poolBalance < filter.poolBalance.$gte) {
            return Promise.reject(Object.assign(new Error('E11000 duplicate key error (tier)'), { code: 11000 }));
        }
        db.pool = { ...db.pool, poolBalance: db.pool.poolBalance + update.$inc.poolBalance };
        return chainable({ ...db.pool });
    });
    jest.spyOn(AdminLog, 'logAction').mockResolvedValue({});
}

function mockRes() {
    return { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
}
function mockReq(overrides) {
    return { admin: { _id: 'admin1' }, params: {}, body: {}, ip: '127.0.0.1', ...overrides };
}

describe('seedLuckyGiftPool — تعديل ذرّي لصندوق هدايا الحظ تحت تزامن حقيقي', () => {
    afterEach(() => jest.restoreAllMocks());

    test('خصمان متزامنان يتجاوز مجموعهما الرصيد الحالي: واحد فقط ينجح، الصندوق لا يصبح سالباً', async () => {
        const db = makeDb(1000);
        wireMocks(db);

        const req1 = mockReq({ params: { tier: 'medium' }, body: { amount: -700 } });
        const res1 = mockRes();
        const req2 = mockReq({ params: { tier: 'medium' }, body: { amount: -700 } });
        const res2 = mockRes();

        await Promise.all([
            adminController.seedLuckyGiftPool(req1, res1),
            adminController.seedLuckyGiftPool(req2, res2)
        ]);

        const bodies = [res1.json.mock.calls[0][0], res2.json.mock.calls[0][0]];
        const successCount = bodies.filter((b) => b.success === true).length;
        const failCount = bodies.filter((b) => b.success === false).length;
        expect(successCount).toBe(1);
        expect(failCount).toBe(1);
        expect(db.pool.poolBalance).toBe(300); // ✅ 1000 - 700 مرة واحدة فقط، ليس -400
        expect(db.pool.poolBalance).toBeGreaterThanOrEqual(0);
    });

    test('إضافتان متزامنتان (رصيد جديد للصندوق): كلتاهما تنجح والرصيد النهائي يجمعهما معاً بدقة', async () => {
        const db = makeDb(0);
        wireMocks(db);

        const req1 = mockReq({ params: { tier: 'medium' }, body: { amount: 5000 } });
        const res1 = mockRes();
        const req2 = mockReq({ params: { tier: 'medium' }, body: { amount: 3000 } });
        const res2 = mockRes();

        await Promise.all([
            adminController.seedLuckyGiftPool(req1, res1),
            adminController.seedLuckyGiftPool(req2, res2)
        ]);

        const bodies = [res1.json.mock.calls[0][0], res2.json.mock.calls[0][0]];
        expect(bodies.every((b) => b.success === true)).toBe(true);
        expect(db.pool.poolBalance).toBe(8000); // ✅ كلا الإضافتين محسوبتان، لا فقد لأي منهما
    });
});
