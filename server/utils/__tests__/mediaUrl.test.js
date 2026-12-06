// ملف: mediaUrl.test.js
// 🛡️ fix/user-image-safety: الحارس الموحَّد لكل رابط صورة مستخدم — Cloudinary سحابتنا فقط أو فارغ
const { isAllowedImageUrl, isAllowedUserImageUrl, DEFAULT_USER_AVATAR_PATH } = require('../mediaUrl');

describe('isAllowedImageUrl', () => {
    const OLD_ENV = process.env.CLOUDINARY_CLOUD_NAME;
    beforeAll(() => { process.env.CLOUDINARY_CLOUD_NAME = 'dntlt5xry'; });
    afterAll(() => { process.env.CLOUDINARY_CLOUD_NAME = OLD_ENV; });

    test('فارغ/null/undefined مسموح (يعني بلا صورة)', () => {
        expect(isAllowedImageUrl(null)).toBe(true);
        expect(isAllowedImageUrl(undefined)).toBe(true);
        expect(isAllowedImageUrl('')).toBe(true);
    });

    test('رابط Cloudinary حقيقي بسحابتنا مقبول', () => {
        expect(isAllowedImageUrl('https://res.cloudinary.com/dntlt5xry/image/upload/v1/battle_platform_users/abc.webp')).toBe(true);
    });

    test('رابط Cloudinary بسحابة أخرى مرفوض', () => {
        expect(isAllowedImageUrl('https://res.cloudinary.com/some-other-cloud/image/upload/v1/x.webp')).toBe(false);
    });

    test('رابط خارجي عادي مرفوض', () => {
        expect(isAllowedImageUrl('https://i.ibb.co/601T5nRV/x.jpg')).toBe(false);
        expect(isAllowedImageUrl('https://evil.example.com/x.png')).toBe(false);
    });

    test('javascript: مرفوض', () => {
        expect(isAllowedImageUrl('javascript:alert(1)')).toBe(false);
    });

    test('محاولة حقن سمة (onerror=...) مرفوضة — ليست حتى رابطاً صالحاً', () => {
        expect(isAllowedImageUrl('x" onerror="alert(1)')).toBe(false);
    });

    test('data: URI مرفوض', () => {
        expect(isAllowedImageUrl('data:image/png;base64,aaaa')).toBe(false);
    });

    test('protocol-relative (//) مرفوض — ليس https: صريحاً', () => {
        expect(isAllowedImageUrl('//res.cloudinary.com/dntlt5xry/image/upload/v1/x.webp')).toBe(false);
    });

    test('http (غير https) لنفس المضيف مرفوض', () => {
        expect(isAllowedImageUrl('http://res.cloudinary.com/dntlt5xry/image/upload/v1/x.webp')).toBe(false);
    });

    test('نوع غير نصي (مثلاً كائن) مرفوض', () => {
        expect(isAllowedImageUrl({ toString: () => 'https://res.cloudinary.com/dntlt5xry/x' })).toBe(false);
    });

    test('CLOUDINARY_CLOUD_NAME غير مضبوط بالبيئة ⇐ كل رابط غير فارغ مرفوض', () => {
        const saved = process.env.CLOUDINARY_CLOUD_NAME;
        delete process.env.CLOUDINARY_CLOUD_NAME;
        expect(isAllowedImageUrl('https://res.cloudinary.com/dntlt5xry/image/upload/v1/x.webp')).toBe(false);
        process.env.CLOUDINARY_CLOUD_NAME = saved;
    });
});

describe('isAllowedUserImageUrl', () => {
    const OLD_ENV = process.env.CLOUDINARY_CLOUD_NAME;
    beforeAll(() => { process.env.CLOUDINARY_CLOUD_NAME = 'dntlt5xry'; });
    afterAll(() => { process.env.CLOUDINARY_CLOUD_NAME = OLD_ENV; });

    test('مسار الصورة الافتراضية الثابت نفسه مسموح به', () => {
        expect(isAllowedUserImageUrl(DEFAULT_USER_AVATAR_PATH)).toBe(true);
    });

    test('مسار محلي آخر غير المسار الثابت مرفوض — لا فتح لأي مسار محلي عشوائي', () => {
        expect(isAllowedUserImageUrl('/images/other.png')).toBe(false);
        expect(isAllowedUserImageUrl('/images/default-avatar.png')).toBe(false);
    });

    test('يفوّض لـisAllowedImageUrl لباقي الحالات (Cloudinary سحابتنا مقبول، خارجي مرفوض)', () => {
        expect(isAllowedUserImageUrl('https://res.cloudinary.com/dntlt5xry/image/upload/v1/x.webp')).toBe(true);
        expect(isAllowedUserImageUrl('https://evil.example.com/x.png')).toBe(false);
    });
});
