// ملف: adminController.cosmeticMultipartHotfix.test.js
// ✅ hotfix/fix-cosmetic-admin-multipart: الخطأ الحقيقي بالإنتاج — "Cast to embedded failed
// for value... at path durations" — لم يكن قابلاً للرصد بموك CosmeticItem.findByIdAndUpdate
// البسيط (يتجاوز Mongoose الحقيقي تماماً، فلا يُطبَّق أي Cast/Validation فعلياً). هذا الملف
// يبني تطبيق Express صغيراً حقيقياً (نفس middleware الإنتاج: cosmeticAssetUpload الحقيقي +
// adminController.saveCosmetic الحقيقي) ويضربه بـsupertest عبر multipart/form-data فعلي —
// ملف webp حقيقي صغير (يمرّ assertRealType الحقيقي على بايتاته)، durations كسلسلة JSON
// (تماماً كما يُرسلها admin.js)، وأرقام هندية/فارسية ضمن الحقول. CosmeticItem.prototype.save/
// findByIdAndUpdate مُعتَرَضان فقط (لا قاعدة بيانات حقيقية — نفس قيد CLAUDE.md)، فيبقى مخطط
// Mongoose الحقيقي (validateSync الداخلي، التحقّق من الأصل/hex/المدى) يعمل فعلياً على القيم
// النهائية بعد خطوة التطبيع/التفكيك بالخادم
const express = require('express');
const request = require('supertest');
const CosmeticItem = require('../../models/CosmeticItem');
const AdminLog = require('../../models/AdminLog');
const adminController = require('../adminController');
const cloudinaryUtils = require('../../utils/cloudinary');

// ✅ توقيع WEBP حقيقي ("RIFF"....."WEBP") — يكفي assertRealType الحقيقي (فحص بايتات فقط، لا
// يحتاج صورة صالحة للعرض فعلياً)؛ الامتداد .webp بالاسم يكفي multer/superagent لتحديد mimetype
const MINIMAL_WEBP = Buffer.concat([
    Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEBP'), Buffer.from([0, 0, 0, 0])
]);
const CLOUD_URL = 'https://res.cloudinary.com/dntlt5xry/image/upload/v1/cosmetic_bubble_assets/x.png';

function buildApp() {
    const app = express();
    app.use((req, res, next) => { req.admin = { _id: 'admin1' }; next(); });
    app.post('/cosmetics', cloudinaryUtils.cosmeticAssetUpload, adminController.saveCosmetic);
    app.put('/cosmetics/:itemId', cloudinaryUtils.cosmeticAssetUpload, adminController.saveCosmetic);
    return app;
}

describe('POST/PUT /admin/cosmetics عبر multipart حقيقي (supertest) — hotfix', () => {
    let app;
    beforeEach(() => {
        app = buildApp();
        jest.spyOn(AdminLog, 'create').mockResolvedValue({});
        jest.spyOn(cloudinaryUtils, 'uploadCosmeticAsset').mockResolvedValue({ secure_url: CLOUD_URL });
    });
    afterEach(() => jest.restoreAllMocks());

    test('إنشاء فقاعة مؤطَّرة: durations كسلسلة JSON + أرقام هندية/فارسية ضمن frame + sortOrder هندي — كلها تُحفَظ كأرقام صحيحة', async () => {
        let savedDoc = null;
        jest.spyOn(CosmeticItem.prototype, 'save').mockImplementation(async function () { savedDoc = this; return this; });

        const res = await request(app)
            .post('/cosmetics')
            .field('type', 'bubble')
            .field('name', 'فقاعة')
            .field('cssClass', 'bubble-hotfix-1')
            .field('source', 'shop')
            .field('durations', JSON.stringify([{ days: 7, price: 300 }]))
            .field('sortOrder', '٥') // أرقام هندية-عربية
            .field('isActive', 'true')
            .field('frame', JSON.stringify({ borderWidth: '١٨', padY: '۹', padX: 16 })) // هندية + فارسية + ASCII معاً
            .attach('frameFile', MINIMAL_WEBP, 'frame.webp');

        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(savedDoc).not.toBeNull();
        expect(savedDoc.durations.length).toBe(1);
        expect(savedDoc.durations[0].days).toBe(7);
        expect(savedDoc.durations[0].price).toBe(300);
        expect(savedDoc.sortOrder).toBe(5);
        expect(savedDoc.frame.borderWidth).toBe(18);
        expect(savedDoc.frame.padY).toBe(9);
        expect(savedDoc.frame.padX).toBe(16);
        expect(savedDoc.frame.url).toBe(CLOUD_URL);
        // ✅ لا NaN أبداً مخزَّنة — لا بعد التطبيع، ولا تسرّبت من الحقول غير المُرسَلة
        expect(Number.isNaN(savedDoc.sortOrder)).toBe(false);
        expect(Number.isNaN(savedDoc.frame.borderWidth)).toBe(false);
    });

    test('تعديل فقاعة قائمة بنفس مسار multipart — durations كسلسلة JSON تمر بلا CastError (هذا بالضبط الخطأ المُصلَح)', async () => {
        let capturedUpdate = null;
        jest.spyOn(CosmeticItem, 'findByIdAndUpdate').mockImplementation(async (id, data) => { capturedUpdate = data; return { _id: id, ...data }; });

        const res = await request(app)
            .put('/cosmetics/c1')
            .field('type', 'bubble')
            .field('name', 'فقاعة معدَّلة')
            .field('cssClass', 'bubble-hotfix-2')
            .field('source', 'shop')
            .field('durations', JSON.stringify([{ days: 30, price: 1000 }]))
            .field('fanClubTierLevel', '')
            .attach('ornamentFile', MINIMAL_WEBP, 'ornament.webp');

        expect(res.status).toBe(200);
        expect(Array.isArray(capturedUpdate.durations)).toBe(true);
        expect(capturedUpdate.durations[0]).toEqual({ days: 30, price: 1000 });
        expect(capturedUpdate.fanClubTierLevel).toBeNull();
        expect(capturedUpdate.ornament.url).toBe(CLOUD_URL);
    });

    test('فقاعة CSS فقط (بلا frame/ornament/ملفات) تُحفَظ عبر نفس مسار multipart بلا أثر إطار فارغ', async () => {
        let savedDoc = null;
        jest.spyOn(CosmeticItem.prototype, 'save').mockImplementation(async function () { savedDoc = this; return this; });

        const res = await request(app)
            .post('/cosmetics')
            .field('type', 'bubble')
            .field('name', 'فقاعة CSS')
            .field('cssClass', 'bubble-css-only')
            .field('source', 'welcome')
            .field('durations', JSON.stringify([]))
            .field('isActive', 'true');

        expect(res.status).toBe(200);
        expect(savedDoc.frame).toBeUndefined();
        expect(savedDoc.ornament).toBeUndefined();
    });

    test('تعديل بلا رفع ملفات جديدة يحتفظ برابطَي frame/ornament القائمين كما هما', async () => {
        let capturedUpdate = null;
        jest.spyOn(CosmeticItem, 'findByIdAndUpdate').mockImplementation(async (id, data) => { capturedUpdate = data; return { _id: id, ...data }; });

        const res = await request(app)
            .put('/cosmetics/c2')
            .field('type', 'bubble')
            .field('name', 'فقاعة بإطار محفوظ')
            .field('cssClass', 'bubble-hotfix-3')
            .field('source', 'shop')
            .field('durations', JSON.stringify([]))
            .field('frame', JSON.stringify({ url: CLOUD_URL, borderWidth: 18 }))
            .field('ornament', JSON.stringify({ url: CLOUD_URL, anchor: 'top-start' }));
        // ✅ بلا .attach() إطلاقاً هنا — يحاكي "تعديل حقول أخرى فقط، بلا استبدال الصورة"

        expect(res.status).toBe(200);
        expect(capturedUpdate.frame.url).toBe(CLOUD_URL);
        expect(capturedUpdate.ornament.url).toBe(CLOUD_URL);
    });

    test('durations بصيغة JSON فاسدة تُرفَض بـ400 ورسالة عربية واضحة، لا 500 خام', async () => {
        const res = await request(app)
            .post('/cosmetics')
            .field('type', 'bubble')
            .field('name', 'فقاعة فاسدة')
            .field('cssClass', 'bubble-bad-json')
            .field('source', 'shop')
            .field('durations', '[{بيانات تالفة');

        expect(res.status).toBe(400);
        expect(res.body.success).toBe(false);
        expect(typeof res.body.message).toBe('string');
    });
});
