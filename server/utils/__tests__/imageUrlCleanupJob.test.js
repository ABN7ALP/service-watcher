// ملف: imageUrlCleanupJob.test.js
// 🛡️ راجع #181: IMAGE_URL_CLEANUP=off|dry|apply — off لا يفعل شيئاً، dry يعدّ فقط بلا كتابة،
// apply يُفرِّغ فعلياً فقط المستندات غير المسموح بها (ويترك مسار الصورة الافتراضية الثابت كما هو)
const User = require('../../models/User');
const { resolveStartup } = require('../imageUrlCleanupJob');

function oid(n) { return String(n).padStart(24, '0'); }

function wireUserFind(users) {
    jest.spyOn(User, 'find').mockImplementation(() => ({
        select: () => ({ lean: () => Promise.resolve(users) })
    }));
}

describe('imageUrlCleanupJob.resolveStartup', () => {
    const OLD_ENV = process.env.CLOUDINARY_CLOUD_NAME;
    beforeAll(() => { process.env.CLOUDINARY_CLOUD_NAME = 'dntlt5xry'; });
    afterAll(() => { process.env.CLOUDINARY_CLOUD_NAME = OLD_ENV; });
    afterEach(() => jest.restoreAllMocks());

    const users = [
        { _id: oid(1), profileImage: 'https://res.cloudinary.com/dntlt5xry/image/upload/v1/a.webp', coverImage: null },
        { _id: oid(2), profileImage: 'https://i.ibb.co/abc/x.jpg', coverImage: null },
        { _id: oid(3), profileImage: '/images/default-avatar.webp', coverImage: 'https://evil.example.com/x.png' }
    ];

    test('off (افتراضي) — لا استعلام ولا كتابة إطلاقاً', async () => {
        const findSpy = jest.spyOn(User, 'find');
        const result = await resolveStartup({ env: {} });
        expect(result.skipped).toBe(true);
        expect(findSpy).not.toHaveBeenCalled();
    });

    test('dry — يعدّ فقط (مستخدم 2 profileImage، مستخدم 3 coverImage) بلا أي كتابة', async () => {
        wireUserFind(users);
        const updateSpy = jest.spyOn(User, 'updateMany').mockResolvedValue({});
        const result = await resolveStartup({ env: { IMAGE_URL_CLEANUP: 'dry' } });
        expect(result.badProfileImageCount).toBe(1);
        expect(result.badCoverImageCount).toBe(1);
        expect(updateSpy).not.toHaveBeenCalled();
    });

    test('apply — يُفرِّغ فقط المستندين غير المسموحين، ويترك مسار الصورة الافتراضية كما هو', async () => {
        wireUserFind(users);
        const updateSpy = jest.spyOn(User, 'updateMany').mockResolvedValue({});
        const result = await resolveStartup({ env: { IMAGE_URL_CLEANUP: 'apply' } });
        expect(result.badProfileImageCount).toBe(1);
        expect(result.badCoverImageCount).toBe(1);
        expect(updateSpy).toHaveBeenCalledWith({ _id: { $in: [oid(2)] } }, { $set: { profileImage: null } });
        expect(updateSpy).toHaveBeenCalledWith({ _id: { $in: [oid(3)] } }, { $set: { coverImage: null } });
    });
});
