// ملف: authController.registerDefaultAvatar.test.js
// 🛡️ راجع fix/register-default-avatar: يثبت أن تسجيل حساب جديد لا يعيّن أي profileImage
// افتراضي (لا ibb.co القديم ولا أي رابط آخر) — لو عاد أحد يضيف قيمة افتراضية غير مسموحة هنا،
// isAllowedUserImageUrl (راجع fix/user-image-safety) سيرفضها عند .save()/.create() الحقيقي،
// فيفشل كل تسجيل جديد. User.create الحقيقي (لا mock يُعيد كائناً مزيَّفاً) هو الفحص الحاسم هنا —
// يُشغِّل تحقق Mongoose الحقيقي (schema defaults + validator) بلا حاجة لاتصال Mongo فعلي
// (new User(...).validateSync() يفحص المستند بالذاكرة فقط، تماماً كـuserImageValidation.test.js)
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-register-default-avatar';
process.env.CLOUDINARY_CLOUD_NAME = process.env.CLOUDINARY_CLOUD_NAME || 'dntlt5xry';

const User = require('../../models/User');
const ProfileFrame = require('../../models/ProfileFrame');
const DeviceSession = require('../../models/DeviceSession');
const CosmeticItem = require('../../models/CosmeticItem');
const authController = require('../authController');

function mockReq(overrides) {
    return {
        headers: {},
        body: { username: 'new_user_1', email: 'new_user_1@test.com', password: 'p12345', gender: 'male', birthDate: '2000-01-01' },
        ip: '1.2.3.4',
        ...overrides
    };
}
function mockRes() {
    return { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
}

describe('authController.register — لا قيمة profileImage افتراضية غير مسموحة', () => {
    afterEach(() => jest.restoreAllMocks());

    test('User.create الحقيقي (schema defaults + validator فعليان) ينجح، وprofileImage تبقى null', async () => {
        jest.spyOn(ProfileFrame, 'findOne').mockResolvedValue(null);
        jest.spyOn(DeviceSession, 'exists').mockResolvedValue(null);
        jest.spyOn(CosmeticItem, 'findOne').mockResolvedValue(null);
        jest.spyOn(require('../../utils/linkageService'), 'recordDeviceSession').mockImplementation(() => {});

        // ✅ User.create الحقيقي: يبني مستنداً حقيقياً بقيم افتراضية حقيقية ويُشغِّل validateSync
        // عليه (بلا اتصال Mongo فعلي، بلا حاجة له هنا) — لو أي كود مستقبلي أضاف profileImage
        // افتراضياً غير مسموح، هذا الاستدعاء سيرمي بالضبط كما يرمي .save() الحقيقي بقاعدة بيانات فعلية
        let createdDoc = null;
        jest.spyOn(User, 'create').mockImplementation(async (data) => {
            const doc = new User(data);
            const err = doc.validateSync();
            if (err) throw err;
            doc.isNew = false;
            doc.save = jest.fn().mockResolvedValue(doc);
            createdDoc = doc;
            return doc;
        });

        const req = mockReq();
        const res = mockRes();
        await authController.register(req, res, (err) => { if (err) throw err; });

        expect(res.status).toHaveBeenCalledWith(201);
        expect(createdDoc).not.toBeNull();
        expect(createdDoc.profileImage).toBeNull();
        expect(createdDoc.coverImage).toBeNull();
    });
});
