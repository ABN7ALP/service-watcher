// ملف: dailyCheckinController.test.js
// 🛡️ feat/daily-checkin: نفس نمط الاختبارات المعتمد بهذا المشروع — jest.spyOn() على static
// methods حقيقية لموديلات Mongoose مدعومة بمحاكاة بالذاكرة، لا mongodb-memory-server (يُعلَّق
// بهذي البيئة مع أي وحدة فيها setInterval حيّ). سباق المطالبة المزدوجة يُحاكي سيمانتيك المطابقة
// الشرطية الحقيقية لـMongo (findOneAndUpdate) — أول استدعاء يُطابِق فعلياً، أي استدعاء لاحق لا
// يجد تطابقاً فيُعيد null تماماً كما يحدث حقيقياً
const express = require('express');
const http = require('http');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');

const DailyCheckin = require('../../models/DailyCheckin');
const DailyCheckinConfig = require('../../models/DailyCheckinConfig');
const walletService = require('../../utils/walletService');
const linkageService = require('../../utils/linkageService');
const experienceManager = require('../../utils/experienceManager');
const dailyCheckinController = require('../dailyCheckinController');
const { resolveDailyCheckinReward, resolveFullCycle, validateCheckinRewardCaps } = require('../../utils/dailyCheckinRewards');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-daily-checkin';

function makeConfig(overrides = {}) {
    const defaultCycle = [
        { type: 'xp', xpAmount: 50 },
        { type: 'xp', xpAmount: 80 },
        { type: 'coins', coinsAmount: 100 },
        { type: 'xp', xpAmount: 120 },
        { type: 'coins', coinsAmount: 200 },
        { type: 'xp', xpAmount: 150 },
        { type: 'coins', coinsAmount: 500 }
    ];
    return { defaultCycle, campaigns: [], specialDays: [], popupReappearMinutes: 60, ...overrides };
}

function makeRes() {
    const res = {};
    res.status = jest.fn().mockReturnValue(res);
    res.json = jest.fn().mockReturnValue(res);
    return res;
}

function makeReq(userId) {
    return { user: { id: userId }, app: { get: () => null } };
}

describe('resolveDailyCheckinReward — الأولوية (يوم خاص ← حملة ← افتراضي)', () => {
    test('لا حملة ولا يوم خاص: يُعيد هدية الجدول الافتراضي لليوم المطلوب', () => {
        const config = makeConfig();
        const { reward, source } = resolveDailyCheckinReward(config, new Date('2026-06-01T10:00:00Z'), 3);
        expect(source).toBe('default');
        expect(reward).toEqual(config.defaultCycle[2]);
    });

    test('حملة نشطة الآن (بلا يوم خاص): تحل محل الجدول الافتراضي لنفس اليوم', () => {
        const campaignReward = { type: 'coins', coinsAmount: 999, label: 'رمضان' };
        const config = makeConfig({
            campaigns: [{
                name: 'رمضان', from: new Date('2026-01-01'), to: new Date('2026-12-31'),
                title: 'رمضان كريم', themeColors: { primary: '#000', secondary: '#111' },
                rewards: [campaignReward, campaignReward, campaignReward, campaignReward, campaignReward, campaignReward, campaignReward]
            }]
        });
        const { reward, source } = resolveDailyCheckinReward(config, new Date('2026-06-01T10:00:00Z'), 1);
        expect(source).toBe('campaign');
        expect(reward).toEqual(campaignReward);
    });

    test('يوم خاص يطابق تاريخ اليوم: يتفوّق حتى على حملة نشطة بنفس اللحظة', () => {
        const specialReward = { type: 'coins', coinsAmount: 5000, label: 'عيد' };
        const campaignReward = { type: 'coins', coinsAmount: 999 };
        const config = makeConfig({
            campaigns: [{
                name: 'رمضان', from: new Date('2026-01-01'), to: new Date('2026-12-31'),
                title: 'ت', themeColors: { primary: '#000', secondary: '#111' },
                rewards: Array(7).fill(campaignReward)
            }],
            specialDays: [{ date: new Date('2026-06-01T00:00:00Z'), label: 'العيد', reward: specialReward }]
        });
        const { reward, source } = resolveDailyCheckinReward(config, new Date('2026-06-01T14:00:00Z'), 1);
        expect(source).toBe('special');
        expect(reward).toEqual(specialReward);
    });
});

describe('resolveFullCycle — يوم خاص يُطبَّق فقط على خانة "اليوم" بالمعاينة، لا السبع خانات كلها', () => {
    // 🐛 مراجعة: يوم خاص مثبَّت بتاريخ تقويمي واحد فعلي — تطبيقه على كل خانات معاينة الدورة (1-7)
    // دفعة واحدة كان يجعلها تظهر جميعاً "خاص" بنفس الهدية، رغم أن الأيام الأخرى تمثّل تواريخ
    // مستقبلية مجهولة تماماً لا صلة لها بذاك التاريخ الواحد. الحملة (مدى تاريخين) تبقى صحيحة
    // على كل الخانات السبع كما هي (لا تغيير هناك)
    test('يوم خاص (اليوم) + حملة نشطة معاً: خانة اليوم فقط "خاص"، بقية الخانات تبقى بهدية الحملة', () => {
        const specialReward = { type: 'coins', coinsAmount: 5000, label: 'عيد' };
        const campaignReward = { type: 'coins', coinsAmount: 999 };
        const now = new Date('2026-06-01T14:00:00Z');
        const config = makeConfig({
            campaigns: [{
                name: 'رمضان', from: new Date('2026-01-01'), to: new Date('2026-12-31'),
                title: 'ت', themeColors: { primary: '#000', secondary: '#111' },
                rewards: Array(7).fill(campaignReward)
            }],
            specialDays: [{ date: now, label: 'العيد', reward: specialReward }]
        });
        // ✅ المستخدم "اليوم" حالياً باليوم 3 من دورته الشخصية (todayDayNumber=3) — خانة اليوم 3
        // وحدها يجب أن تصبح "خاص"، أيام 1/2/4-7 تبقى حملة (كما لو كانت ستُحسَب بتاريخ مستقبلي
        // مجهول فعلياً عند حلول دَورها الحقيقي)
        const days = resolveFullCycle(config, now, 3);
        expect(days.find((d) => d.day === 3).source).toBe('special');
        expect(days.find((d) => d.day === 3).reward).toEqual(specialReward);
        [1, 2, 4, 5, 6, 7].forEach((dayNum) => {
            expect(days.find((d) => d.day === dayNum).source).toBe('campaign');
        });
    });
});

describe('validateCheckinRewardCaps — سقف أمان الكوينز (مراجعة PR: مكافأة ≤200، خطة 7 أيام ≤1000)', () => {
    const xp = { type: 'xp', xpAmount: 50 };

    test('يرفض الجدول الافتراضي لو مكافأة واحدة > 200 كوينز', () => {
        const defaultCycle = [...Array(6).fill(xp), { type: 'coins', coinsAmount: 201 }];
        const err = validateCheckinRewardCaps({ defaultCycle });
        expect(err).toMatch(/الجدول الافتراضي/);
        expect(err).toMatch(/201/);
        expect(err).toMatch(/200/);
    });

    test('يقبل مكافأة كوينز = 200 بالضبط (الحد نفسه مسموح)', () => {
        const defaultCycle = [...Array(6).fill(xp), { type: 'coins', coinsAmount: 200 }];
        expect(validateCheckinRewardCaps({ defaultCycle })).toBeNull();
    });

    test('يرفض الجدول الافتراضي لو مجموع الكوينز بالخطة كلها > 1000 حتى لو كل مكافأة منفردة ≤ 200', () => {
        const defaultCycle = [
            { type: 'coins', coinsAmount: 150 }, { type: 'coins', coinsAmount: 150 },
            { type: 'coins', coinsAmount: 150 }, { type: 'coins', coinsAmount: 150 },
            { type: 'coins', coinsAmount: 150 }, { type: 'coins', coinsAmount: 150 },
            { type: 'coins', coinsAmount: 150 }
        ];
        const err = validateCheckinRewardCaps({ defaultCycle });
        expect(err).toMatch(/الجدول الافتراضي/);
        expect(err).toMatch(/1050/);
        expect(err).toMatch(/1000/);
    });

    test('يرفض حملة لو مكافأة واحدة بها > 200 كوينز، برسالة تذكر اسم الحملة', () => {
        const campaigns = [{
            name: 'رمضان', from: new Date('2026-01-01'), to: new Date('2026-01-31'),
            rewards: [...Array(6).fill(xp), { type: 'coins', coinsAmount: 500 }]
        }];
        const err = validateCheckinRewardCaps({ campaigns });
        expect(err).toMatch(/رمضان/);
        expect(err).toMatch(/500/);
    });

    test('يرفض حملة لو مجموع كوينز الخطة > 1000', () => {
        const campaigns = [{
            name: 'العيد', from: new Date('2026-01-01'), to: new Date('2026-01-31'),
            rewards: Array(7).fill({ type: 'coins', coinsAmount: 180 })
        }];
        const err = validateCheckinRewardCaps({ campaigns });
        expect(err).toMatch(/العيد/);
        expect(err).toMatch(/1260/);
    });

    test('يرفض يوم خاص لو مكافأته > 200 كوينز (سقف فردي فقط، لا سقف مجموع ليوم مفرد)', () => {
        const specialDays = [{ date: new Date('2026-03-20'), label: 'عيد الفطر', reward: { type: 'coins', coinsAmount: 5000 } }];
        const err = validateCheckinRewardCaps({ specialDays });
        expect(err).toMatch(/عيد الفطر/);
        expect(err).toMatch(/5000/);
    });

    test('يقبل جدول/حملة/يوم خاص كلهم ضمن الحدود معاً', () => {
        const defaultCycle = [...Array(5).fill(xp), { type: 'coins', coinsAmount: 20 }, { type: 'coins', coinsAmount: 50 }];
        const campaigns = [{ name: 'رمضان', from: new Date(), to: new Date(), rewards: [...Array(5).fill(xp), { type: 'coins', coinsAmount: 30 }, { type: 'coins', coinsAmount: 40 }] }];
        const specialDays = [{ date: new Date(), reward: { type: 'coins', coinsAmount: 150 } }];
        expect(validateCheckinRewardCaps({ defaultCycle, campaigns, specialDays })).toBeNull();
    });
});

describe('claim — سباق المطالبة المزدوجة (نفس اللحظة تقريباً)', () => {
    afterEach(() => jest.restoreAllMocks());

    test('استدعاءان متزامنان لنفس المستخدم: ينجح أحدهما فقط (مكافأة واحدة، لا بث مزدوج)', async () => {
        jest.spyOn(DailyCheckin, 'updateOne').mockResolvedValue({});
        jest.spyOn(DailyCheckinConfig, 'getOrCreateConfig').mockResolvedValue(makeConfig());
        const grantXpSpy = jest.spyOn(experienceManager, 'grantGiftXp').mockResolvedValue({ level: 1, experience: 50, requiredXp: 1500 });

        // ✅ محاكاة سيمانتيك findOneAndUpdate الشرطي الحقيقي: أول نداء "يطابق" (lastClaimDate
        // لا يزال قديماً)، أي نداء لاحق لنفس المستخدم بنفس اللحظة لا يجد تطابقاً (null) —
        // تماماً كما يحدث فعلياً بمستند Mongo واحد تحت تحديث شرطي متزامن
        let claimed = false;
        jest.spyOn(DailyCheckin, 'findOneAndUpdate').mockImplementation((filter) => {
            if (filter.$set && filter.$set.lastClaimDate !== undefined) {
                // هذا نداء "تحديث day" اللاحق (بعد البوابة) — لا علاقة له بالبوابة نفسها
            }
            if (claimed) return Promise.resolve(null);
            claimed = true;
            return Promise.resolve({ _id: 'checkin1', day: 1, lastClaimDate: null, lastCoinClaimDate: null });
        });
        jest.spyOn(DailyCheckin, 'findById').mockResolvedValue({ _id: 'checkin1', day: 2, lastClaimDate: new Date(), lastCoinClaimDate: null });

        const req1 = makeReq('u1'), res1 = makeRes();
        const req2 = makeReq('u1'), res2 = makeRes();
        await Promise.all([dailyCheckinController.claim(req1, res1), dailyCheckinController.claim(req2, res2)]);

        const statuses = [res1.status.mock.calls[0]?.[0], res2.status.mock.calls[0]?.[0]].sort();
        expect(statuses).toEqual([200, 400]);
        // ✅ العبرة الحقيقية: المكافأة (XP هنا) مُنِحت مرة واحدة بالضبط، لا مرتين
        expect(grantXpSpy).toHaveBeenCalledTimes(1);
    });
});

describe('claim — فواصل الدورة (استمرارية/تفويت يوم/دورة جديدة بعد اليوم 7)', () => {
    // 🛡️ راجع fix/flaky-checkin-tests: كانت هذي المجموعة تستخدم Date.now() الحقيقي ("أمس" =
    // الآن - 20 ساعة) بينما المنطق المختبَر (getCurrentDayStart) يقارن بحدود منتصف ليل دمشق،
    // لا بفاصل 24 ساعة متحرّك من لحظة التشغيل. لو وقت تشغيل الاختبار الفعلي كان قبل الساعة
    // 20:00 بتوقيت دمشق، "الآن - 20 ساعة" يسقط قبل بداية "أمس" (أي يُحسَب يومين كاملين فائتين
    // لا يوماً واحداً) فيفشل توقّع continuesStreak=true زائفاً — يعتمد على ساعة التشغيل، لا
    // على الكود. تجميد الوقت (jest fake timers) عند ظهر دمشق (هامش 12 ساعة كامل لكل الحدود
    // المستخدَمة أدناه: 20 ساعة/3 أيام) يجعل كل حالات هذي المجموعة محدَّدة النتيجة بصرف النظر
    // عن وقت التشغيل الفعلي
    const FROZEN_NOW_UTC = new Date('2026-06-15T09:00:00.000Z'); // = 2026-06-15 12:00 بتوقيت دمشق (UTC+3)

    beforeAll(() => { jest.useFakeTimers({ doNotFake: ['nextTick'] }).setSystemTime(FROZEN_NOW_UTC); });
    afterAll(() => { jest.useRealTimers(); });
    afterEach(() => jest.restoreAllMocks());

    async function runClaim({ prevDay, prevLastClaimDate }) {
        jest.spyOn(DailyCheckin, 'updateOne').mockResolvedValue({});
        // ✅ كل أيام الدورة هنا xp عمداً (لا coins) — هذي المجموعة تختبر فقط حساب الاستمرارية/
        // إعادة التعيين، لا منطق منح الكوينز (مُختبَر بمجموعة منفصلة أدناه بمحاكاة مخصَّصة له)
        jest.spyOn(DailyCheckinConfig, 'getOrCreateConfig').mockResolvedValue(makeConfig({
            defaultCycle: Array(7).fill({ type: 'xp', xpAmount: 50 })
        }));
        jest.spyOn(experienceManager, 'grantGiftXp').mockResolvedValue({ level: 1, experience: 0, requiredXp: 1500 });
        jest.spyOn(DailyCheckin, 'findOneAndUpdate').mockResolvedValue({ _id: 'checkin1', day: prevDay, lastClaimDate: prevLastClaimDate, lastCoinClaimDate: null });
        jest.spyOn(DailyCheckin, 'findById').mockResolvedValue({ _id: 'checkin1', day: prevDay, lastClaimDate: new Date(), lastCoinClaimDate: null });
        const req = makeReq('u1'), res = makeRes();
        await dailyCheckinController.claim(req, res);
        return res.json.mock.calls[0][0].data;
    }

    test('استمرارية حقيقية (مطالَب بالأمس): يتقدّم لليوم التالي كما هو', async () => {
        const yesterday = new Date(Date.now() - 20 * 60 * 60 * 1000); // ضمن نافذة "أمس" تقريباً (الفحص الحقيقي يقارن ببداية يوم دمشق فعلياً، هذا يكفي لإثبات مسار continuesStreak=true)
        const data = await runClaim({ prevDay: 3, prevLastClaimDate: yesterday });
        expect(data.dayClaimed).toBe(3);
        expect(data.nextDay).toBe(4);
    });

    test('تفويت يوم كامل (آخر مطالبة أقدم من أمس): يرجع لليوم 1 بصرف النظر عن day المخزَّن', async () => {
        const threeDaysAgo = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
        const data = await runClaim({ prevDay: 5, prevLastClaimDate: threeDaysAgo });
        expect(data.dayClaimed).toBe(1);
        expect(data.nextDay).toBe(2);
    });

    test('أول مطالبة إطلاقاً (lastClaimDate:null): يوم 1 دوماً', async () => {
        const data = await runClaim({ prevDay: 1, prevLastClaimDate: null });
        expect(data.dayClaimed).toBe(1);
        expect(data.nextDay).toBe(2);
    });

    test('إكمال اليوم 7 باستمرارية: دورة جديدة — nextDay يرجع لـ1', async () => {
        const yesterday = new Date(Date.now() - 20 * 60 * 60 * 1000);
        const data = await runClaim({ prevDay: 7, prevLastClaimDate: yesterday });
        expect(data.dayClaimed).toBe(7);
        expect(data.nextDay).toBe(1);
    });
});

describe('claim — منح الكوينز وحظر الحسابات المرتبطة', () => {
    afterEach(() => jest.restoreAllMocks());

    function mockGateForCoinsReward() {
        jest.spyOn(DailyCheckin, 'updateOne').mockResolvedValue({});
        jest.spyOn(DailyCheckinConfig, 'getOrCreateConfig').mockResolvedValue(makeConfig({
            defaultCycle: Array(7).fill({ type: 'coins', coinsAmount: 300 })
        }));
        jest.spyOn(DailyCheckin, 'findOneAndUpdate').mockResolvedValue({ _id: 'checkin1', day: 1, lastClaimDate: null, lastCoinClaimDate: null });
        jest.spyOn(DailyCheckin, 'findById').mockResolvedValue({ _id: 'checkin1', day: 2, lastClaimDate: new Date(), lastCoinClaimDate: null });
        // ✅ لا اتصال Mongo حقيقي بهذا الاختبار — محاكاة معاملة بسيطة (تنفيذ مباشر بلا إعادة
        // محاولة، كافية هنا لأننا لا نختبر تضارب كتابة حقيقياً، فقط أن walletService.post استُدعيت
        // ضمن session.withTransaction كما هو متوقَّع)، نفس أسلوب cosmeticController.race.test.js
        jest.spyOn(mongoose, 'startSession').mockResolvedValue({
            withTransaction: async (fn) => fn(),
            endSession: async () => {}
        });
    }

    test('لا حسابات مرتبطة اليوم بكوينز: الكوينز تُمنَح فعلياً عبر walletService.post', async () => {
        mockGateForCoinsReward();
        jest.spyOn(DailyCheckin, 'find').mockReturnValue({ select: () => ({ lean: () => Promise.resolve([]) }) });
        const postSpy = jest.spyOn(walletService, 'post').mockResolvedValue([{ _id: 'ledger1' }]);

        const req = makeReq('u1'), res = makeRes();
        await dailyCheckinController.claim(req, res);

        expect(postSpy).toHaveBeenCalledTimes(1);
        expect(postSpy.mock.calls[0][0][0]).toMatchObject({ user: 'u1', wallet: 'coins_bonus', delta: 300 });
        const data = res.json.mock.calls[0][0].data;
        expect(data.blocked).toBe(false);
    });

    test('حساب آخر مرتبط (نفس الجهاز/المحفظة) مُنِح كوينز اليوم فعلاً: الكوينز تُحظَر لهذا المستخدم', async () => {
        mockGateForCoinsReward();
        jest.spyOn(DailyCheckin, 'find').mockReturnValue({ select: () => ({ lean: () => Promise.resolve([{ user: 'u2' }]) }) });
        jest.spyOn(linkageService, 'areLinked').mockResolvedValue(true);
        const postSpy = jest.spyOn(walletService, 'post').mockResolvedValue([{ _id: 'ledger1' }]);

        const req = makeReq('u1'), res = makeRes();
        await dailyCheckinController.claim(req, res);

        expect(postSpy).not.toHaveBeenCalled();
        const data = res.json.mock.calls[0][0].data;
        expect(data.blocked).toBe(true);
        expect(data.blockedReason).toBe('linked_account');
    });

    test('حساب آخر مُنِح كوينز اليوم لكنه غير مرتبط إطلاقاً: الكوينز تُمنَح لهذا المستخدم بلا حظر', async () => {
        mockGateForCoinsReward();
        jest.spyOn(DailyCheckin, 'find').mockReturnValue({ select: () => ({ lean: () => Promise.resolve([{ user: 'u2' }]) }) });
        jest.spyOn(linkageService, 'areLinked').mockResolvedValue(false);
        const postSpy = jest.spyOn(walletService, 'post').mockResolvedValue([{ _id: 'ledger1' }]);

        const req = makeReq('u1'), res = makeRes();
        await dailyCheckinController.claim(req, res);

        expect(postSpy).toHaveBeenCalledTimes(1);
        const data = res.json.mock.calls[0][0].data;
        expect(data.blocked).toBe(false);
    });
});

describe('POST/GET /api/admin/checkin-config — توكن غير أدمن يُرفَض بـadminAuth قبل الكونترولر', () => {
    let server, baseUrl;
    const User = require('../../models/User');

    beforeAll(async () => {
        const app = express();
        app.use(express.json());
        app.use('/api/admin', require('../../routes/admin'));
        server = http.createServer(app);
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });
    afterAll(async () => { await new Promise((resolve) => server.close(resolve)); });
    afterEach(() => jest.restoreAllMocks());

    test('مستخدم عادي (isAdmin:false): 403 على GET /checkin-config قبل الوصول للكونترولر', async () => {
        jest.spyOn(User, 'findOne').mockReturnValue({ select: () => Promise.resolve(null) });
        const token = jwt.sign({ id: 'u1' }, process.env.JWT_SECRET);
        const res = await fetch(`${baseUrl}/api/admin/checkin-config`, { headers: { Authorization: `Bearer ${token}` } });
        expect(res.status).toBe(403);
    });

    test('مستخدم عادي (isAdmin:false): 403 على PUT /checkin-config قبل الوصول للكونترولر', async () => {
        jest.spyOn(User, 'findOne').mockReturnValue({ select: () => Promise.resolve(null) });
        const token = jwt.sign({ id: 'u1' }, process.env.JWT_SECRET);
        const res = await fetch(`${baseUrl}/api/admin/checkin-config`, {
            method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({})
        });
        expect(res.status).toBe(403);
    });
});
