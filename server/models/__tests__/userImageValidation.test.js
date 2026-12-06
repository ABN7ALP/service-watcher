// ملف: userImageValidation.test.js
// 🛡️ fix/user-image-safety: validateSync لا يحتاج اتصال Mongo فعلي (يفحص المستند بالذاكرة فقط)
// — يكفي لإثبات أن validator الحقل يرفض/يقبل كما هو متوقَّع، بلا حاجة لخادم/mock إضافي
const mongoose = require('mongoose');
const User = require('../User');

function makeUser(overrides = {}) {
    return new User({
        customId: '123456789',
        username: 'test_user_' + Math.random().toString(36).slice(2, 8),
        email: `test_${Math.random().toString(36).slice(2, 8)}@x.local`,
        password: 'TestPass123!',
        gender: 'male',
        birthDate: new Date('1990-01-01'),
        ...overrides
    });
}

describe('User.profileImage / coverImage — validation', () => {
    const OLD_ENV = process.env.CLOUDINARY_CLOUD_NAME;
    beforeAll(() => { process.env.CLOUDINARY_CLOUD_NAME = 'dntlt5xry'; });
    afterAll(() => { process.env.CLOUDINARY_CLOUD_NAME = OLD_ENV; });

    test('الافتراضي الآن null — لا رابط خارجي مُبيَّت', () => {
        const u = makeUser();
        expect(u.profileImage).toBeNull();
        expect(u.coverImage).toBeNull();
    });

    test('رابط Cloudinary حقيقي مقبول', () => {
        const u = makeUser({ profileImage: 'https://res.cloudinary.com/dntlt5xry/image/upload/v1/battle_platform_users/x.webp' });
        const err = u.validateSync();
        expect(err?.errors?.profileImage).toBeUndefined();
    });

    test('رابط خارجي (ibb.co) مرفوض', () => {
        const u = makeUser({ profileImage: 'https://i.ibb.co/601T5nRV/x.jpg' });
        const err = u.validateSync();
        expect(err?.errors?.profileImage).toBeDefined();
    });

    test('محاولة حقن سمة onerror مرفوضة', () => {
        const u = makeUser({ profileImage: 'x" onerror="alert(1)' });
        const err = u.validateSync();
        expect(err?.errors?.profileImage).toBeDefined();
    });

    test('javascript: مرفوض', () => {
        const u = makeUser({ profileImage: 'javascript:alert(document.cookie)' });
        const err = u.validateSync();
        expect(err?.errors?.profileImage).toBeDefined();
    });

    test('coverImage بنفس المنطق تماماً — رابط خارجي مرفوض', () => {
        const u = makeUser({ coverImage: 'https://evil.example.com/x.png' });
        const err = u.validateSync();
        expect(err?.errors?.coverImage).toBeDefined();
    });
});
