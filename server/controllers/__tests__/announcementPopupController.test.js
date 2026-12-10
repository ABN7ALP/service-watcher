// ملف: announcementPopupController.test.js
// 🛡️ feat/announcement-popups: نفس نمط dailyCheckinController.test.js — jest.spyOn() على
// static methods حقيقية لموديلات Mongoose (لا mongodb-memory-server). منطق الأهلية الخالص
// (announcementPopupEligibility.js) يُختبَر مباشرة بلا أي محاكاة قاعدة بيانات؛ الكونترولر
// (getEligiblePopup/validateActionTarget) يُختبَر بمحاكاة الاستعلامات؛ "أدمن فقط" عبر HTTP حقيقي
// مع routes/admin.js الحقيقي (نفس توكن غير-أدمن يُرفَض بـadminAuth قبل الوصول للكونترولر)
const express = require('express');
const http = require('http');
const jwt = require('jsonwebtoken');

const AnnouncementPopup = require('../../models/AnnouncementPopup');
const AnnouncementPopupSeen = require('../../models/AnnouncementPopupSeen');
const User = require('../../models/User');
const VoiceRoom = require('../../models/VoiceRoom');
const announcementPopupController = require('../announcementPopupController');
const cloudinaryUtils = require('../../utils/cloudinary');
const {
    isAudienceEligible, isDateEligible, isFrequencyEligible, pickEligiblePopup
} = require('../../utils/announcementPopupEligibility');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-announcement-popups';

function makePopup(overrides = {}) {
    return {
        _id: 'p1', enabled: true, audience: 'all', frequency: 'once_per_day', priority: 0,
        from: new Date('2026-01-01'), to: new Date('2026-12-31'), createdAt: new Date('2026-01-01'),
        buttonLabel: 'اذهب',
        ...overrides
    };
}

function makeRes() {
    const res = {};
    res.status = jest.fn().mockReturnValue(res);
    res.json = jest.fn().mockReturnValue(res);
    return res;
}

// =====================================================
// ✅ منطق الأهلية الخالص — جمهور/تاريخ/تكرار
// =====================================================
describe('isAudienceEligible', () => {
    const now = new Date('2026-06-15T00:00:00Z');
    test('all: يطابق أي مستخدم', () => {
        expect(isAudienceEligible(makePopup({ audience: 'all' }), { gender: 'male' }, now)).toBe(true);
        expect(isAudienceEligible(makePopup({ audience: 'all' }), { gender: 'female' }, now)).toBe(true);
    });
    test('female/male: يطابق الجنس حرفياً فقط', () => {
        expect(isAudienceEligible(makePopup({ audience: 'female' }), { gender: 'female' }, now)).toBe(true);
        expect(isAudienceEligible(makePopup({ audience: 'female' }), { gender: 'male' }, now)).toBe(false);
        expect(isAudienceEligible(makePopup({ audience: 'male' }), { gender: 'male' }, now)).toBe(true);
        expect(isAudienceEligible(makePopup({ audience: 'male' }), { gender: 'female' }, now)).toBe(false);
    });
    test('new_accounts: مؤهَّل فقط لحساب أُنشئ قبل أقل من 7 أيام فعلية من الآن', () => {
        const sixDaysAgo = new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000);
        const eightDaysAgo = new Date(now.getTime() - 8 * 24 * 60 * 60 * 1000);
        expect(isAudienceEligible(makePopup({ audience: 'new_accounts' }), { createdAt: sixDaysAgo }, now)).toBe(true);
        expect(isAudienceEligible(makePopup({ audience: 'new_accounts' }), { createdAt: eightDaysAgo }, now)).toBe(false);
    });
    test('new_accounts: حساب عمره بالضبط 7 أيام (الحد) غير مؤهَّل (< 7 أيام حرفياً، لا ≤)', () => {
        const exactlySevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
        expect(isAudienceEligible(makePopup({ audience: 'new_accounts' }), { createdAt: exactlySevenDaysAgo }, now)).toBe(false);
    });
});

describe('isDateEligible', () => {
    test('ضمن المدى (from <= now <= to) شامل للطرفين', () => {
        const popup = makePopup({ from: new Date('2026-01-01'), to: new Date('2026-01-31T23:59:59Z') });
        expect(isDateEligible(popup, new Date('2026-01-01T00:00:00Z'))).toBe(true);
        expect(isDateEligible(popup, new Date('2026-01-31T23:59:59Z'))).toBe(true);
        expect(isDateEligible(popup, new Date('2026-02-01'))).toBe(false);
        expect(isDateEligible(popup, new Date('2025-12-31'))).toBe(false);
    });
});

describe('isFrequencyEligible', () => {
    const now = new Date('2026-06-15T12:00:00Z');
    test('لم تُشاهَد إطلاقاً من قبل: مؤهَّلة دوماً بصرف النظر عن نوع التكرار', () => {
        expect(isFrequencyEligible(makePopup({ frequency: 'once_per_user' }), null, now)).toBe(true);
        expect(isFrequencyEligible(makePopup({ frequency: 'once_per_day' }), null, now)).toBe(true);
    });
    test('once_per_user: أي مشاهدة سابقة (أياً كان تاريخها) تُسقِط الأهلية للأبد', () => {
        const longAgo = new Date('2020-01-01');
        expect(isFrequencyEligible(makePopup({ frequency: 'once_per_user' }), { lastSeenAt: longAgo }, now)).toBe(false);
    });
    test('once_per_day: مشاهدة بنفس يوم دمشق التقويمي الحالي تُسقِط الأهلية', () => {
        const seenEarlierToday = new Date('2026-06-15T05:00:00Z'); // نفس يوم دمشق (UTC+3) لـnow أعلاه
        expect(isFrequencyEligible(makePopup({ frequency: 'once_per_day' }), { lastSeenAt: seenEarlierToday }, now)).toBe(false);
    });
    test('once_per_day: مشاهدة بيوم دمشق سابق تُعيد الأهلية من جديد', () => {
        const seenYesterday = new Date('2026-06-14T05:00:00Z');
        expect(isFrequencyEligible(makePopup({ frequency: 'once_per_day' }), { lastSeenAt: seenYesterday }, now)).toBe(true);
    });
});

describe('pickEligiblePopup — الأولوية الأعلى تفوز، فالأحدث إنشاءً عند التعادل', () => {
    const now = new Date('2026-06-15T12:00:00Z');
    const user = { gender: 'male', createdAt: new Date('2020-01-01') };

    test('تختار الأولوية الأعلى من بين عدة مؤهَّلات', () => {
        const low = makePopup({ _id: 'low', priority: 1 });
        const high = makePopup({ _id: 'high', priority: 9 });
        expect(pickEligiblePopup([low, high], {}, user, now)._id).toBe('high');
    });

    test('عند تعادل الأولوية: الأحدث إنشاءً (createdAt) يفوز', () => {
        const older = makePopup({ _id: 'older', priority: 5, createdAt: new Date('2026-01-01') });
        const newer = makePopup({ _id: 'newer', priority: 5, createdAt: new Date('2026-05-01') });
        expect(pickEligiblePopup([older, newer], {}, user, now)._id).toBe('newer');
    });

    test('تستبعد غير المؤهَّلة (جمهور/تاريخ/تكرار) حتى لو أولويتها أعلى', () => {
        const ineligibleHighPriority = makePopup({ _id: 'bad', priority: 100, audience: 'female' });
        const eligibleLowPriority = makePopup({ _id: 'good', priority: 1, audience: 'all' });
        expect(pickEligiblePopup([ineligibleHighPriority, eligibleLowPriority], {}, user, now)._id).toBe('good');
    });

    test('لا مؤهَّلة إطلاقاً: null', () => {
        const bad = makePopup({ _id: 'bad', audience: 'female' });
        expect(pickEligiblePopup([bad], {}, { gender: 'male' }, now)).toBeNull();
    });

    test('تتجاهل مُعطَّلة (enabled:false) حتى لو بقية الشروط مستوفاة', () => {
        const disabled = makePopup({ _id: 'disabled', enabled: false });
        expect(pickEligiblePopup([disabled], {}, user, now)).toBeNull();
    });
});

// =====================================================
// ✅ getEligiblePopup — الكونترولر (محاكاة الاستعلامات)
// =====================================================
describe('getEligiblePopup', () => {
    afterEach(() => jest.restoreAllMocks());

    test('يختار الأعلى أولوية من المرشَّحين، ويُسجِّل "شوهدت" فوراً لها عبر upsert ذرّي', async () => {
        jest.spyOn(User, 'findById').mockReturnValue({ select: () => Promise.resolve({ _id: 'u1', gender: 'male', createdAt: new Date('2020-01-01') }) });
        const popups = [makePopup({ _id: 'p1', priority: 1 }), makePopup({ _id: 'p2', priority: 5 })];
        jest.spyOn(AnnouncementPopup, 'find').mockReturnValue({ lean: () => Promise.resolve(popups) });
        jest.spyOn(AnnouncementPopupSeen, 'find').mockReturnValue({ select: () => ({ lean: () => Promise.resolve([]) }) });
        const upsertSpy = jest.spyOn(AnnouncementPopupSeen, 'findOneAndUpdate').mockResolvedValue({});

        const req = { user: { id: 'u1' } };
        const res = makeRes();
        await announcementPopupController.getEligiblePopup(req, res);

        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true, popup: expect.objectContaining({ _id: 'p2', buttonLabel: 'اذهب' }) }));
        expect(upsertSpy).toHaveBeenCalledWith(
            expect.objectContaining({ user: 'u1', popup: 'p2' }),
            expect.objectContaining({ $set: expect.objectContaining({ lastSeenAt: expect.any(Date) }) }),
            expect.objectContaining({ upsert: true })
        );
    });

    test('لا مرشَّحين إطلاقاً (enabled/from/to استبعدتهم جميعاً بالاستعلام): popup:null بلا أي كتابة', async () => {
        jest.spyOn(User, 'findById').mockReturnValue({ select: () => Promise.resolve({ _id: 'u1', gender: 'male' }) });
        jest.spyOn(AnnouncementPopup, 'find').mockReturnValue({ lean: () => Promise.resolve([]) });
        const upsertSpy = jest.spyOn(AnnouncementPopupSeen, 'findOneAndUpdate').mockResolvedValue({});

        const req = { user: { id: 'u1' } };
        const res = makeRes();
        await announcementPopupController.getEligiblePopup(req, res);

        expect(res.json).toHaveBeenCalledWith({ success: true, popup: null });
        expect(upsertSpy).not.toHaveBeenCalled();
    });

    // ✅ feat/popup-transparent-media: حقول الشكل/الوسائط الجديدة يجب أن تصل للعميل (العارض
    // المشترك announcementPopupRender.js يقرأها مباشرة من استجابة هذا المسار)
    test('الاستجابة تضمِّن shape/videoUrl/videoPosterUrl/imageIsOpaque', async () => {
        jest.spyOn(User, 'findById').mockReturnValue({ select: () => Promise.resolve({ _id: 'u1', gender: 'male', createdAt: new Date('2020-01-01') }) });
        const popups = [makePopup({ _id: 'p1', priority: 1, shape: 'transparent', videoUrl: 'v.mp4', videoPosterUrl: 'v.jpg', imageIsOpaque: true })];
        jest.spyOn(AnnouncementPopup, 'find').mockReturnValue({ lean: () => Promise.resolve(popups) });
        jest.spyOn(AnnouncementPopupSeen, 'find').mockReturnValue({ select: () => ({ lean: () => Promise.resolve([]) }) });
        jest.spyOn(AnnouncementPopupSeen, 'findOneAndUpdate').mockResolvedValue({});

        const req = { user: { id: 'u1' } };
        const res = makeRes();
        await announcementPopupController.getEligiblePopup(req, res);

        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
            success: true,
            popup: expect.objectContaining({ shape: 'transparent', videoUrl: 'v.mp4', videoPosterUrl: 'v.jpg', imageIsOpaque: true })
        }));
    });

    test('مرشَّحون موجودون لكن كلهم غير مؤهَّلين فعلياً (تكرار/جمهور): popup:null بلا كتابة', async () => {
        jest.spyOn(User, 'findById').mockReturnValue({ select: () => Promise.resolve({ _id: 'u1', gender: 'female' }) });
        jest.spyOn(AnnouncementPopup, 'find').mockReturnValue({ lean: () => Promise.resolve([makePopup({ _id: 'p1', audience: 'male' })]) });
        jest.spyOn(AnnouncementPopupSeen, 'find').mockReturnValue({ select: () => ({ lean: () => Promise.resolve([]) }) });
        const upsertSpy = jest.spyOn(AnnouncementPopupSeen, 'findOneAndUpdate').mockResolvedValue({});

        const req = { user: { id: 'u1' } };
        const res = makeRes();
        await announcementPopupController.getEligiblePopup(req, res);

        expect(res.json).toHaveBeenCalledWith({ success: true, popup: null });
        expect(upsertSpy).not.toHaveBeenCalled();
    });
});

// =====================================================
// ✅ validateActionTarget — التحقّق من صحة الإجراء (room/profile يحتاجان هدفاً موجوداً فعلياً)
// =====================================================
describe('validateActionTarget', () => {
    afterEach(() => jest.restoreAllMocks());

    test('none: مقبول بلا targetId', async () => {
        expect(await announcementPopupController.validateActionTarget({ type: 'none' })).toBeNull();
    });

    test('shop/recharge/fanclub: مقبولة بلا targetId', async () => {
        expect(await announcementPopupController.validateActionTarget({ type: 'shop' })).toBeNull();
        expect(await announcementPopupController.validateActionTarget({ type: 'recharge' })).toBeNull();
        expect(await announcementPopupController.validateActionTarget({ type: 'fanclub' })).toBeNull();
    });

    test('shop/recharge/fanclub: مرفوضة لو أُرسل معها targetId (لا معنى له)', async () => {
        expect(await announcementPopupController.validateActionTarget({ type: 'shop', targetId: 'abc' })).toMatch(/لا يقبل معرّف هدف/);
    });

    test('room: مرفوض بلا targetId', async () => {
        expect(await announcementPopupController.validateActionTarget({ type: 'room', targetId: '' })).toMatch(/معرّف الغرفة مطلوب/);
    });

    test('room: مرفوض بصيغة معرّف غير صالحة', async () => {
        expect(await announcementPopupController.validateActionTarget({ type: 'room', targetId: 'not-a-valid-id' })).toMatch(/معرّف الغرفة غير صالح/);
    });

    test('room: مرفوض لو الغرفة غير موجودة فعلياً (معرّف Mongo)', async () => {
        jest.spyOn(VoiceRoom, 'findById').mockReturnValue({ select: () => Promise.resolve(null) });
        const err = await announcementPopupController.validateActionTarget({ type: 'room', targetId: '507f1f77bcf86cd799439011' });
        expect(err).toMatch(/الغرفة المحدَّدة غير موجودة/);
    });

    test('room: مقبول لو الغرفة موجودة فعلياً بمعرّف Mongo — targetId يبقى كما هو', async () => {
        jest.spyOn(VoiceRoom, 'findById').mockReturnValue({ select: () => Promise.resolve({ _id: '507f1f77bcf86cd799439011' }) });
        const action = { type: 'room', targetId: '507f1f77bcf86cd799439011' };
        expect(await announcementPopupController.validateActionTarget(action)).toBeNull();
        expect(action.targetId).toBe('507f1f77bcf86cd799439011');
    });

    // 🛡️ fix/popup-admin-room-dates: الأدمن غالباً ينسخ رقم الغرفة العام القصير (roomCode) الذي
    // يراه فعلياً بالتطبيق، لا معرّف Mongo الخام — يجب قبوله وحسمه لنفس الغرفة بالخادم
    test('room: مقبول برقم الغرفة العام (roomCode) — ويُطبَّع targetId إلى معرّف Mongo الحقيقي', async () => {
        jest.spyOn(VoiceRoom, 'findOne').mockReturnValue({ select: () => Promise.resolve({ _id: '507f1f77bcf86cd799439099' }) });
        const action = { type: 'room', targetId: '263216' };
        expect(await announcementPopupController.validateActionTarget(action)).toBeNull();
        expect(action.targetId).toBe('507f1f77bcf86cd799439099');
    });

    test('room: مرفوض لو roomCode غير موجود فعلياً', async () => {
        jest.spyOn(VoiceRoom, 'findOne').mockReturnValue({ select: () => Promise.resolve(null) });
        const err = await announcementPopupController.validateActionTarget({ type: 'room', targetId: '999999' });
        expect(err).toMatch(/الغرفة المحدَّدة غير موجودة/);
    });

    test('profile: مقبول بمعرّف Mongo حقيقي موجود', async () => {
        jest.spyOn(User, 'exists').mockResolvedValue({ _id: '507f1f77bcf86cd799439011' });
        const err = await announcementPopupController.validateActionTarget({ type: 'profile', targetId: '507f1f77bcf86cd799439011' });
        expect(err).toBeNull();
    });

    test('profile: مقبول بـcustomId (9 أرقام) موجود', async () => {
        jest.spyOn(User, 'exists').mockResolvedValue({ _id: 'x' });
        const err = await announcementPopupController.validateActionTarget({ type: 'profile', targetId: '123456789' });
        expect(err).toBeNull();
    });

    test('profile: مرفوض لو المستخدم غير موجود', async () => {
        jest.spyOn(User, 'exists').mockResolvedValue(null);
        const err = await announcementPopupController.validateActionTarget({ type: 'profile', targetId: '123456789' });
        expect(err).toMatch(/المستخدم المحدَّد غير موجود/);
    });

    test('profile: مرفوض بصيغة غير صالحة (لا 24-hex ولا 9 أرقام)', async () => {
        const err = await announcementPopupController.validateActionTarget({ type: 'profile', targetId: 'abc' });
        expect(err).toMatch(/المستخدم المحدَّد غير موجود/);
    });

    test('نوع إجراء غير معروف: مرفوض', async () => {
        const err = await announcementPopupController.validateActionTarget({ type: 'external_url' });
        expect(err).toMatch(/نوع الإجراء غير صالح/);
    });
});

// =====================================================
// ✅ adminCreatePopup — الصورة اختيارية الآن (مراجعة PR #175 — بند 1)؛ لا نداء Cloudinary
// إطلاقاً بلا ملف، فلا حاجة لمحاكاة رفع الصور هنا
// =====================================================
describe('adminCreatePopup — نافذة نصية بلا صورة', () => {
    afterEach(() => jest.restoreAllMocks());

    function makeReqRes(body) {
        const req = { file: null, body, admin: { _id: 'admin1' }, ip: '127.0.0.1' };
        const res = makeRes();
        return { req, res };
    }

    test('بلا req.file: تُنشَأ النافذة بنجاح بـimageUrl فارغ، لا رسالة خطأ "يرجى اختيار صورة"', async () => {
        const AdminLog = require('../../models/AdminLog');
        jest.spyOn(AdminLog, 'logAction').mockResolvedValue({});
        const createSpy = jest.spyOn(AnnouncementPopup, 'create').mockResolvedValue({ _id: 'p1', title: 'عرض خاص', audience: 'all' });

        const { req, res } = makeReqRes({
            title: 'عرض خاص', text: 'نص فقط بلا صورة', action: { type: 'none' },
            from: '2026-01-01', to: '2026-12-31'
        });
        await announcementPopupController.adminCreatePopup(req, res);

        expect(res.status).not.toHaveBeenCalledWith(400);
        expect(createSpy).toHaveBeenCalledWith(expect.objectContaining({ imageUrl: '', buttonLabel: 'اذهب' }));
        expect(res.status).toHaveBeenCalledWith(201);
    });

    test('buttonLabel مخصَّص من الأدمن يُحفَظ كما هو', async () => {
        const AdminLog = require('../../models/AdminLog');
        jest.spyOn(AdminLog, 'logAction').mockResolvedValue({});
        const createSpy = jest.spyOn(AnnouncementPopup, 'create').mockResolvedValue({ _id: 'p1', title: '', audience: 'all' });

        const { req, res } = makeReqRes({
            action: { type: 'shop' }, buttonLabel: 'تسوّق الآن',
            from: '2026-01-01', to: '2026-12-31'
        });
        await announcementPopupController.adminCreatePopup(req, res);

        expect(createSpy).toHaveBeenCalledWith(expect.objectContaining({ buttonLabel: 'تسوّق الآن' }));
    });

    test('buttonLabel فارغ: يُستبدَل بالقيمة الافتراضية "اذهب"', async () => {
        const AdminLog = require('../../models/AdminLog');
        jest.spyOn(AdminLog, 'logAction').mockResolvedValue({});
        const createSpy = jest.spyOn(AnnouncementPopup, 'create').mockResolvedValue({ _id: 'p1', title: '', audience: 'all' });

        const { req, res } = makeReqRes({
            action: { type: 'none' }, buttonLabel: '   ',
            from: '2026-01-01', to: '2026-12-31'
        });
        await announcementPopupController.adminCreatePopup(req, res);

        expect(createSpy).toHaveBeenCalledWith(expect.objectContaining({ buttonLabel: 'اذهب' }));
    });

    // 🛡️ fix/popup-admin-room-dates: input[type=datetime-local] الخام ("2026-12-06T15:00"، بلا
    // Z) يجب أن يُفسَّر بتوقيت دمشق صراحة (UTC+3) — لا بتوقيت عملية Node المحلية. "15:00" دمشق
    // = "12:00" UTC حقيقية
    test('from/to بصيغة datetime-local خام تُفسَّر بتوقيت دمشق (UTC+3)، لا توقيت الخادم المحلي', async () => {
        const AdminLog = require('../../models/AdminLog');
        jest.spyOn(AdminLog, 'logAction').mockResolvedValue({});
        const createSpy = jest.spyOn(AnnouncementPopup, 'create').mockResolvedValue({ _id: 'p1', title: '', audience: 'all' });

        const { req, res } = makeReqRes({
            action: { type: 'none' }, from: '2026-12-06T15:00', to: '2026-12-07T15:00'
        });
        await announcementPopupController.adminCreatePopup(req, res);

        const savedArgs = createSpy.mock.calls[0][0];
        expect(savedArgs.from.toISOString()).toBe('2026-12-06T12:00:00.000Z');
        expect(savedArgs.to.toISOString()).toBe('2026-12-07T12:00:00.000Z');
    });

    // ✅ صيغة تاريخ فقط (بلا وقت) أو ISO صريح المنطقة (Z) تستمر تُفسَّر كالسابق — لا تغيير بالسلوك
    // القديم لمن يرسل تاريخاً كاملاً بدقّة (الاختبارات الأخرى بهذا الملف تعتمد عليه)
    test('from/to بصيغة تاريخ فقط (بلا وقت) يبقى يُفسَّر كـ new Date() العادي', async () => {
        const AdminLog = require('../../models/AdminLog');
        jest.spyOn(AdminLog, 'logAction').mockResolvedValue({});
        const createSpy = jest.spyOn(AnnouncementPopup, 'create').mockResolvedValue({ _id: 'p1', title: '', audience: 'all' });

        const { req, res } = makeReqRes({ action: { type: 'none' }, from: '2026-01-01', to: '2026-12-31' });
        await announcementPopupController.adminCreatePopup(req, res);

        const savedArgs = createSpy.mock.calls[0][0];
        expect(savedArgs.from.toISOString()).toBe(new Date('2026-01-01').toISOString());
        expect(savedArgs.to.toISOString()).toBe(new Date('2026-12-31').toISOString());
    });
});

// =====================================================
// ✅ feat/popup-transparent-media: مخطط شكل/وسائط النافذة — القيم الافتراضية + enum الشكل
// (بلا أي اتصال قاعدة بيانات — validateSync فقط)
// =====================================================
describe('AnnouncementPopup — حقول الشكل/الوسائط الجديدة', () => {
    function baseDoc(overrides = {}) {
        return new AnnouncementPopup({ from: new Date('2026-01-01'), to: new Date('2026-12-31'), ...overrides });
    }

    test('القيم الافتراضية: shape=card، imageIsOpaque=false، videoUrl/videoPosterUrl فارغان', () => {
        const doc = baseDoc();
        expect(doc.shape).toBe('card');
        expect(doc.imageIsOpaque).toBe(false);
        expect(doc.videoUrl).toBe('');
        expect(doc.videoPosterUrl).toBe('');
    });

    test('shape=transparent مقبول، مع videoUrl/videoPosterUrl', () => {
        const doc = baseDoc({ shape: 'transparent', videoUrl: 'https://res.cloudinary.com/x/video/upload/v1/y.mp4', videoPosterUrl: 'https://res.cloudinary.com/x/video/upload/v1/y.jpg' });
        expect(doc.validateSync()).toBeUndefined();
        expect(doc.shape).toBe('transparent');
    });

    test('شكل غير معروف بالمخطط نفسه يُرفَض (قيمة خام تتجاوز التحقّق بالكونترولر)', () => {
        const doc = baseDoc({ shape: 'floating_banner' });
        const err = doc.validateSync();
        expect(err).toBeDefined();
        expect(err.errors.shape).toBeDefined();
    });
});

// =====================================================
// ✅ feat/popup-transparent-media: رفع/تحقّق وسائط الإنشاء — الشكل، سقف الصورة الأدق (1.5MB)
// أمام سقف multer العام الأعلى (3MB)، نوع الفيديو (mp4 فقط)، واستخراج poster من eager
// =====================================================
describe('adminCreatePopup — شكل بلا خلفية + وسائط (صورة/فيديو)', () => {
    afterEach(() => jest.restoreAllMocks());

    function makeReqRes(body, files) {
        const req = { files: files || {}, body, admin: { _id: 'admin1' }, ip: '127.0.0.1' };
        const res = makeRes();
        return { req, res };
    }

    test('shape غير صالح: 400 بلا أي محاولة رفع', async () => {
        const createSpy = jest.spyOn(AnnouncementPopup, 'create');
        const { req, res } = makeReqRes({ shape: 'floating_banner', action: { type: 'none' }, from: '2026-01-01', to: '2026-12-31' });
        await announcementPopupController.adminCreatePopup(req, res);
        expect(res.status).toHaveBeenCalledWith(400);
        expect(createSpy).not.toHaveBeenCalled();
    });

    // 🛡️ "How I tried to break this" — abuse/DoS: سقف multer العام (3MB) يسمح بصورة 2MB تمر
    // منه بلا مشكلة، لكن المواصفة تطلب 1.5MB للصور تحديداً؛ هذا يتحقّق أن الحد الأدق مُطبَّق
    // صريحاً بالكونترولر لا الاعتماد على سقف multer العام الأعلى وحده
    test('صورة أكبر من 1.5MB (لكن أصغر من سقف multer 3MB العام): 400 صريح، لا رفع لـCloudinary', async () => {
        const uploadSpy = jest.spyOn(cloudinaryUtils, 'uploadAnnouncementPopupImage');
        const oversized = { buffer: Buffer.alloc(2 * 1024 * 1024), size: 2 * 1024 * 1024 };
        const { req, res } = makeReqRes(
            { shape: 'transparent', action: { type: 'none' }, from: '2026-01-01', to: '2026-12-31' },
            { image: [oversized] }
        );
        await announcementPopupController.adminCreatePopup(req, res);
        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('1.5') }));
        expect(uploadSpy).not.toHaveBeenCalled();
    });

    test('محتوى ملف الصورة لا يطابق توقيع بايتات صورة حقيقي (امتداد مزوَّر): 400، لا رفع', async () => {
        const uploadSpy = jest.spyOn(cloudinaryUtils, 'uploadAnnouncementPopupImage');
        const fakeImage = { buffer: Buffer.from('not a real image'), size: 20 };
        const { req, res } = makeReqRes(
            { shape: 'card', action: { type: 'none' }, from: '2026-01-01', to: '2026-12-31' },
            { image: [fakeImage] }
        );
        await announcementPopupController.adminCreatePopup(req, res);
        expect(res.status).toHaveBeenCalledWith(400);
        expect(uploadSpy).not.toHaveBeenCalled();
    });

    test('فيديو mp4 صالح: يُرفَع، imageIsOpaque لا يتأثر، videoUrl/videoPosterUrl من posterUrl', async () => {
        const AdminLog = require('../../models/AdminLog');
        jest.spyOn(AdminLog, 'logAction').mockResolvedValue({});
        const createSpy = jest.spyOn(AnnouncementPopup, 'create').mockResolvedValue({ _id: 'p1', title: '', audience: 'all' });
        jest.spyOn(cloudinaryUtils, 'uploadAnnouncementPopupVideo').mockResolvedValue({
            secure_url: 'https://res.cloudinary.com/x/video/upload/v1/clip.mp4',
            posterUrl: 'https://res.cloudinary.com/x/image/upload/v1/clip-poster.png'
        });
        // توقيع mp4 حقيقي (ftyp عند الإزاحة 4) — نفس detectRealFileType بـcloudinary.js
        const mp4Buffer = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftyp'), Buffer.alloc(16)]);
        const { req, res } = makeReqRes(
            { shape: 'transparent', action: { type: 'none' }, from: '2026-01-01', to: '2026-12-31' },
            { video: [{ buffer: mp4Buffer, size: mp4Buffer.length }] }
        );
        await announcementPopupController.adminCreatePopup(req, res);

        expect(res.status).not.toHaveBeenCalledWith(400);
        expect(createSpy).toHaveBeenCalledWith(expect.objectContaining({
            shape: 'transparent',
            videoUrl: 'https://res.cloudinary.com/x/video/upload/v1/clip.mp4',
            videoPosterUrl: 'https://res.cloudinary.com/x/image/upload/v1/clip-poster.png',
            imageIsOpaque: false
        }));
    });

    // 🛡️ العمود الفقري للإصلاح: فشل توليد poster شفاف (ffmpeg/sharp) لا يجب أبداً أن يُفشِل رفع
    // الفيديو نفسه — videoPosterUrl يُترَك فارغاً فقط، والعميل يتراجع للبطاقة النصية (لا صندوق أسود)
    test('فشل توليد poster (posterUrl فارغ من uploadAnnouncementPopupVideo): الفيديو يُرفَع بنجاح، videoPosterUrl فارغ', async () => {
        const AdminLog = require('../../models/AdminLog');
        jest.spyOn(AdminLog, 'logAction').mockResolvedValue({});
        const createSpy = jest.spyOn(AnnouncementPopup, 'create').mockResolvedValue({ _id: 'p2', title: '', audience: 'all' });
        jest.spyOn(cloudinaryUtils, 'uploadAnnouncementPopupVideo').mockResolvedValue({
            secure_url: 'https://res.cloudinary.com/x/video/upload/v1/clip2.mp4',
            posterUrl: ''
        });
        const mp4Buffer = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftyp'), Buffer.alloc(16)]);
        const { req, res } = makeReqRes(
            { shape: 'transparent', action: { type: 'none' }, from: '2026-01-01', to: '2026-12-31' },
            { video: [{ buffer: mp4Buffer, size: mp4Buffer.length }] }
        );
        await announcementPopupController.adminCreatePopup(req, res);

        expect(res.status).not.toHaveBeenCalledWith(400);
        expect(createSpy).toHaveBeenCalledWith(expect.objectContaining({
            videoUrl: 'https://res.cloudinary.com/x/video/upload/v1/clip2.mp4',
            videoPosterUrl: ''
        }));
    });

    test('فيديو بامتداد mp4 لكن محتوى غير mp4 حقيقي: 400، لا رفع لـCloudinary', async () => {
        const uploadSpy = jest.spyOn(cloudinaryUtils, 'uploadAnnouncementPopupVideo');
        const notMp4 = { buffer: Buffer.from('definitely not a video file'), size: 28 };
        const { req, res } = makeReqRes(
            { shape: 'transparent', action: { type: 'none' }, from: '2026-01-01', to: '2026-12-31' },
            { video: [notMp4] }
        );
        await announcementPopupController.adminCreatePopup(req, res);
        expect(res.status).toHaveBeenCalledWith(400);
        expect(uploadSpy).not.toHaveBeenCalled();
    });

    test('صورة JPG حقيقية: imageIsOpaque=true يُحفَظ (لعرضها بزوايا دائرية بشكل بلا خلفية)', async () => {
        const AdminLog = require('../../models/AdminLog');
        jest.spyOn(AdminLog, 'logAction').mockResolvedValue({});
        const createSpy = jest.spyOn(AnnouncementPopup, 'create').mockResolvedValue({ _id: 'p1', title: '', audience: 'all' });
        jest.spyOn(cloudinaryUtils, 'uploadAnnouncementPopupImage').mockResolvedValue({ secure_url: 'https://res.cloudinary.com/x/image/upload/v1/pic.jpg' });
        // توقيع JPEG حقيقي (FF D8 FF)
        const jpegBuffer = Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF]), Buffer.alloc(16)]);
        const { req, res } = makeReqRes(
            { shape: 'transparent', action: { type: 'none' }, from: '2026-01-01', to: '2026-12-31' },
            { image: [{ buffer: jpegBuffer, size: jpegBuffer.length }] }
        );
        await announcementPopupController.adminCreatePopup(req, res);

        expect(res.status).not.toHaveBeenCalledWith(400);
        expect(createSpy).toHaveBeenCalledWith(expect.objectContaining({ imageIsOpaque: true }));
    });
});

// =====================================================
// ✅ أدمن فقط — توكن غير أدمن يُرفَض بـadminAuth قبل الوصول للكونترولر (نفس نمط
// dailyCheckinController.test.js بالضبط)
// =====================================================
describe('GET/POST/PUT/DELETE /api/admin/announcement-popups — توكن غير أدمن يُرفَض', () => {
    let server, baseUrl;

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

    function nonAdminToken() {
        jest.spyOn(User, 'findOne').mockReturnValue({ select: () => Promise.resolve(null) });
        return jwt.sign({ id: 'u1' }, process.env.JWT_SECRET);
    }

    test('403 على GET /announcement-popups', async () => {
        const token = nonAdminToken();
        const res = await fetch(`${baseUrl}/api/admin/announcement-popups`, { headers: { Authorization: `Bearer ${token}` } });
        expect(res.status).toBe(403);
    });

    test('403 على POST /announcement-popups', async () => {
        const token = nonAdminToken();
        const res = await fetch(`${baseUrl}/api/admin/announcement-popups`, {
            method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({})
        });
        expect(res.status).toBe(403);
    });

    test('403 على PUT /announcement-popups/:id', async () => {
        const token = nonAdminToken();
        const res = await fetch(`${baseUrl}/api/admin/announcement-popups/507f1f77bcf86cd799439011`, {
            method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({})
        });
        expect(res.status).toBe(403);
    });

    test('403 على DELETE /announcement-popups/:id', async () => {
        const token = nonAdminToken();
        const res = await fetch(`${baseUrl}/api/admin/announcement-popups/507f1f77bcf86cd799439011`, {
            method: 'DELETE', headers: { Authorization: `Bearer ${token}` }
        });
        expect(res.status).toBe(403);
    });
});
