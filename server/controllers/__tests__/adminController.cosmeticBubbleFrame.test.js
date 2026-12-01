// ملف: adminController.cosmeticBubbleFrame.test.js
// ✅ feat/bubble-frames: تحقّق حقلي CosmeticItem.frame/ornament (إطار border-image + زخرفة
// زاوية فوق فقاعة الدردشة) — (1) مستوى المخطط مباشرة (validateSync بلا اتصال قاعدة بيانات):
// غياب الإطار تماماً يبقى صالحاً (المسار الحالي CSS فقط بلا أي تغيير)، رفض أي رابط خارج أصل
// Cloudinary الخاص بنا/مسار محلي ثابت، رفض أي لون نص ليس hex سداسياً، رفض أي قيمة رقمية/enum
// خارج مداها؛ (2) saveCosmetic يمرّر frame/ornament فعلياً (موك على رفع Cloudinary + على
// CosmeticItem.findByIdAndUpdate، نفس أسلوب adminController.giftVideoScale.test.js المجاور)؛
// (3) getBubbleFrames (cosmeticController) يستبعد أي عنصر بلا frame.url فعلي — هذا هو ضمان
// "رجوع الفقاعة لمسارها الافتراضي عند غياب الإطار" من جهة الخادم (العميل لا يرى حتى شكل الحقل
// لصنف لم يُؤطَّر، فيستمر بمساره الحالي — راجع roomChatBubbleFrameConfigs.get بـapp.js)
process.env.CLOUDINARY_CLOUD_NAME = process.env.CLOUDINARY_CLOUD_NAME || 'dntlt5xry';

const CosmeticItem = require('../../models/CosmeticItem');
const AdminLog = require('../../models/AdminLog');
const adminController = require('../adminController');
const cosmeticController = require('../cosmeticController');

function mockRes() {
    return { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
}

const MIN_BUBBLE = { type: 'bubble', name: 'فقاعة', cssClass: 'bubble-test', source: 'shop' };
const CLOUD_URL = 'https://res.cloudinary.com/dntlt5xry/image/upload/v1/cosmetic_bubble_assets/x.png';

describe('CosmeticItem.frame/ornament — مخطط Mongoose مباشرة (بلا قاعدة بيانات)', () => {
    test('غياب frame/ornament تماماً يبقى صالحاً (المسار الحالي CSS فقط بلا أي تغيير)', () => {
        const it = new CosmeticItem(MIN_BUBBLE);
        expect(it.frame).toBeUndefined();
        expect(it.ornament).toBeUndefined();
        expect(it.reserveTop).toBe(0);
        expect(it.validateSync()).toBeUndefined();
    });

    test('frame.url من Cloudinary الخاص بسحابتنا يمر التحقّق بلا خطأ', () => {
        const it = new CosmeticItem({ ...MIN_BUBBLE, frame: { url: CLOUD_URL } });
        expect(it.validateSync()).toBeUndefined();
    });

    test('frame.url كمسار محلي ثابت (يبدأ بـ"/" وحيدة) يمر التحقّق بلا خطأ', () => {
        const it = new CosmeticItem({ ...MIN_BUBBLE, frame: { url: '/cosmetic-assets/test-frame.png' } });
        expect(it.validateSync()).toBeUndefined();
    });

    test('frame.url من أصل خارجي غير مسموح يُرفَض بخطأ تحقّق على frame.url تحديداً', () => {
        const it = new CosmeticItem({ ...MIN_BUBBLE, frame: { url: 'https://evil-cdn.example.com/x.png' } });
        const err = it.validateSync();
        expect(err).toBeDefined();
        expect(err.errors['frame.url']).toBeDefined();
    });

    test('frame.url بمسار يحاول الهروب من public (..) يُرفَض', () => {
        const it = new CosmeticItem({ ...MIN_BUBBLE, frame: { url: '/../server/.env' } });
        const err = it.validateSync();
        expect(err).toBeDefined();
        expect(err.errors['frame.url']).toBeDefined();
    });

    test('frame.textColor غير hex سداسي (اسم لون) يُرفَض بخطأ تحقّق', () => {
        const it = new CosmeticItem({ ...MIN_BUBBLE, frame: { url: CLOUD_URL, textColor: 'gold' } });
        const err = it.validateSync();
        expect(err).toBeDefined();
        expect(err.errors['frame.textColor']).toBeDefined();
    });

    test('frame.textColor hex سداسي صالح يمر التحقّق', () => {
        const it = new CosmeticItem({ ...MIN_BUBBLE, frame: { url: CLOUD_URL, textColor: '#fde68a' } });
        expect(it.validateSync()).toBeUndefined();
    });

    test('frame.borderWidth أكبر من 60 يُرفَض بخطأ تحقّق', () => {
        const it = new CosmeticItem({ ...MIN_BUBBLE, frame: { url: CLOUD_URL, borderWidth: 70 } });
        const err = it.validateSync();
        expect(err).toBeDefined();
        expect(err.errors['frame.borderWidth']).toBeDefined();
    });

    test('frame.slice.top أكبر من 200 يُرفَض بخطأ تحقّق', () => {
        const it = new CosmeticItem({ ...MIN_BUBBLE, frame: { url: CLOUD_URL, slice: { top: 250 } } });
        const err = it.validateSync();
        expect(err).toBeDefined();
        expect(err.errors['frame.slice.top']).toBeDefined();
    });

    test('ornament.anchor بقيمة خارج enum يُرفَض بخطأ تحقّق', () => {
        const it = new CosmeticItem({ ...MIN_BUBBLE, ornament: { url: CLOUD_URL, anchor: 'bottom-start' } });
        const err = it.validateSync();
        expect(err).toBeDefined();
        expect(err.errors['ornament.anchor']).toBeDefined();
    });

    test('ornament.offsetX أكبر من 100 يُرفَض بخطأ تحقّق', () => {
        const it = new CosmeticItem({ ...MIN_BUBBLE, ornament: { url: CLOUD_URL, offsetX: 150 } });
        const err = it.validateSync();
        expect(err).toBeDefined();
        expect(err.errors['ornament.offsetX']).toBeDefined();
    });

    test('reserveTop أكبر من 60 يُرفَض بخطأ تحقّق', () => {
        const it = new CosmeticItem({ ...MIN_BUBBLE, reserveTop: 100 });
        const err = it.validateSync();
        expect(err).toBeDefined();
        expect(err.errors.reserveTop).toBeDefined();
    });

    test('مجموعة قيم "أول أصل" المطلوبة صراحةً بالمواصفات تمر التحقّق كاملة بلا خطأ', () => {
        const it = new CosmeticItem({
            ...MIN_BUBBLE,
            frame: { url: CLOUD_URL, slice: { top: 50, right: 50, bottom: 50, left: 50 }, borderWidth: 18, padY: 9, padX: 16, textColor: '#fde68a' },
            ornament: { url: CLOUD_URL, anchor: 'top-start', width: 38, height: 26, offsetX: -2, offsetY: -17 },
            reserveTop: 12
        });
        expect(it.validateSync()).toBeUndefined();
    });

    // 🛡️ feat/bubble-frames-v2: scale/pad/minWidth — مقاس حدّ مستقل لكل جهة (تصاميم غير
    // متماثلة: تنين/قطة/جليد...). غيابها التام (فقاعات ما قبل v2) يجب أن يبقى صالحاً ولا يُغيِّر
    // شيئاً بالمخطط القديم؛ حضورها يخضع لنفس أسلوب التحقّق (min/max) كبقية حقول الإطار
    test('غياب scale/pad/minWidth تماماً يبقي frame صالحاً تماماً كالمسار القديم', () => {
        const it = new CosmeticItem({ ...MIN_BUBBLE, frame: { url: CLOUD_URL, borderWidth: 18 } });
        expect(it.frame.scale).toBeUndefined();
        expect(it.frame.pad).toBeUndefined();
        expect(it.frame.minWidth).toBeUndefined();
        expect(it.validateSync()).toBeUndefined();
    });

    test('frame.scale خارج المدى [0.1, 2] يُرفَض بخطأ تحقّق', () => {
        const tooSmall = new CosmeticItem({ ...MIN_BUBBLE, frame: { url: CLOUD_URL, scale: 0.05 } });
        expect(tooSmall.validateSync().errors['frame.scale']).toBeDefined();
        const tooBig = new CosmeticItem({ ...MIN_BUBBLE, frame: { url: CLOUD_URL, scale: 3 } });
        expect(tooBig.validateSync().errors['frame.scale']).toBeDefined();
    });

    test('frame.pad.* خارج المدى [0, 120] يُرفَض بخطأ تحقّق على الجهة المحدَّدة فقط', () => {
        const it = new CosmeticItem({ ...MIN_BUBBLE, frame: { url: CLOUD_URL, scale: 0.5, pad: { top: 15, right: 30, bottom: 12, left: 150 } } });
        const err = it.validateSync();
        expect(err.errors['frame.pad.left']).toBeDefined();
        expect(err.errors['frame.pad.top']).toBeUndefined();
    });

    test('frame.minWidth خارج المدى [0, 300] يُرفَض بخطأ تحقّق', () => {
        const it = new CosmeticItem({ ...MIN_BUBBLE, frame: { url: CLOUD_URL, scale: 0.5, minWidth: 500 } });
        expect(it.validateSync().errors['frame.minWidth']).toBeDefined();
    });

    // ✅ مثال التنين الحرفي من المواصفات (bubbles-batch2.json المتوقَّع من المالك):
    // slice 51/54/46/88 (T/R/B/L)، scale 0.5، pad 15/30/12/47، minWidth 75
    test('مثال التنين الحرفي من المواصفات (slice/scale/pad/minWidth معاً) يمر التحقّق كاملاً', () => {
        const it = new CosmeticItem({
            ...MIN_BUBBLE,
            frame: {
                url: CLOUD_URL,
                slice: { top: 51, right: 54, bottom: 46, left: 88 },
                scale: 0.5,
                pad: { top: 15, right: 30, bottom: 12, left: 47 },
                minWidth: 75
            }
        });
        expect(it.validateSync()).toBeUndefined();
        expect(it.frame.scale).toBe(0.5);
        expect(it.frame.pad.left).toBe(47);
        expect(it.frame.minWidth).toBe(75);
    });

    // 🛡️ feat/chat-bubble-layout (بند 3): outset{top,right,bottom,left} — نفس نمط pad بالضبط
    // (سكيما فرعية صريحة + default:undefined)، مدى مختلف فقط [0, 20]
    test('غياب outset تماماً يبقي frame صالحاً — لا يُغيِّر شيئاً بالفقاعات الحالية', () => {
        const it = new CosmeticItem({ ...MIN_BUBBLE, frame: { url: CLOUD_URL, scale: 0.5 } });
        expect(it.frame.outset).toBeUndefined();
        expect(it.validateSync()).toBeUndefined();
    });

    test('frame.outset.* خارج المدى [0, 20] يُرفَض بخطأ تحقّق على الجهة المحدَّدة فقط', () => {
        const it = new CosmeticItem({ ...MIN_BUBBLE, frame: { url: CLOUD_URL, scale: 0.5, outset: { top: 6.7, right: 3.5, bottom: 3.1, left: 25 } } });
        const err = it.validateSync();
        expect(err.errors['frame.outset.left']).toBeDefined();
        expect(err.errors['frame.outset.top']).toBeUndefined();
    });

    // ✅ مثال التنين v3 الحرفي من المواصفات (bubbles-v3.json المتوقَّع من المالك):
    // slice 51/53/45/87، scale 0.5 (دون تغيير)، pad 8/30/9/45، outset 6.7/3.5/3.1/5.5، minWidth 65
    test('مثال التنين v3 الحرفي (slice/scale/pad/outset/minWidth معاً) يمر التحقّق كاملاً', () => {
        const it = new CosmeticItem({
            ...MIN_BUBBLE,
            frame: {
                url: CLOUD_URL,
                slice: { top: 51, right: 53, bottom: 45, left: 87 },
                scale: 0.5,
                pad: { top: 8, right: 30, bottom: 9, left: 45 },
                outset: { top: 6.7, right: 3.5, bottom: 3.1, left: 5.5 },
                minWidth: 65
            }
        });
        expect(it.validateSync()).toBeUndefined();
        expect(it.frame.outset.top).toBe(6.7);
        expect(it.frame.outset.left).toBe(5.5);
    });
});

describe('saveCosmetic — يمرّر frame/ornament فعلياً لتحديث مستند الفقاعة الحقيقي', () => {
    afterEach(() => jest.restoreAllMocks());

    test('PUT بحقلي frame/ornament (JSON مُسلسَلين، بلا ملفات) يصل CosmeticItem.findByIdAndUpdate كما هو', async () => {
        const updateSpy = jest.spyOn(CosmeticItem, 'findByIdAndUpdate').mockResolvedValue({ _id: 'c1' });
        jest.spyOn(AdminLog, 'create').mockResolvedValue({});
        const req = {
            body: {
                name: 'فقاعة', cssClass: 'bubble-test', type: 'bubble', source: 'shop',
                frame: JSON.stringify({ url: CLOUD_URL, borderWidth: 18 }),
                ornament: JSON.stringify({ url: CLOUD_URL, anchor: 'top-start' })
            },
            params: { itemId: 'c1' },
            admin: { _id: 'admin1' },
            ip: '127.0.0.1',
            app: { get: () => null }
        };
        await adminController.saveCosmetic(req, mockRes());
        expect(updateSpy).toHaveBeenCalledWith('c1', expect.objectContaining({
            frame: expect.objectContaining({ url: CLOUD_URL, borderWidth: 18 }),
            ornament: expect.objectContaining({ url: CLOUD_URL, anchor: 'top-start' })
        }), expect.anything());
    });

    test('رفع frameFile فعلياً يستبدل frame.url بالرابط الناتج من Cloudinary، بعد assertRealType', async () => {
        const updateSpy = jest.spyOn(CosmeticItem, 'findByIdAndUpdate').mockResolvedValue({ _id: 'c1' });
        jest.spyOn(AdminLog, 'create').mockResolvedValue({});
        const cloudinaryUtils = require('../../utils/cloudinary');
        jest.spyOn(cloudinaryUtils, 'uploadCosmeticAsset').mockResolvedValue({ secure_url: CLOUD_URL });
        // توقيع PNG حقيقي (8 بايتات) كي يمر assertRealType الحقيقي بلا موك له
        const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
        const req = {
            body: { name: 'فقاعة', cssClass: 'bubble-test', type: 'bubble', source: 'shop', frame: JSON.stringify({ borderWidth: 18 }) },
            params: { itemId: 'c1' },
            admin: { _id: 'admin1' },
            ip: '127.0.0.1',
            app: { get: () => null },
            files: { frameFile: [{ buffer: pngSignature }] }
        };
        await adminController.saveCosmetic(req, mockRes());
        expect(updateSpy).toHaveBeenCalledWith('c1', expect.objectContaining({
            frame: expect.objectContaining({ url: CLOUD_URL, borderWidth: 18 })
        }), expect.anything());
    });

    test('frame بلا url فعلي (لا ملف، لا رابط قائم) يُحذَف من itemData قبل الحفظ — لا كائن إطار فارغ', async () => {
        const updateSpy = jest.spyOn(CosmeticItem, 'findByIdAndUpdate').mockResolvedValue({ _id: 'c1' });
        jest.spyOn(AdminLog, 'create').mockResolvedValue({});
        const req = {
            body: { name: 'فقاعة', cssClass: 'bubble-test', type: 'bubble', source: 'shop', frame: JSON.stringify({ borderWidth: 18 }) },
            params: { itemId: 'c1' },
            admin: { _id: 'admin1' },
            ip: '127.0.0.1',
            app: { get: () => null }
        };
        await adminController.saveCosmetic(req, mockRes());
        const calledWith = updateSpy.mock.calls[0][1];
        expect(calledWith.frame).toBeUndefined();
    });
});

// 🛡️ fix/bubble-frames-v2: مراجعة "الحذف لا يحذف فعلياً" — findByIdAndDelete السابقة كانت
// تمحو المستند بالكامل فوراً (مُتحقَّق فعلياً بإعادة إنتاج حقيقية: سيرفر+قاعدة بيانات حقيقيين،
// الحذف نجح فعلاً هناك)، لكنها تخالف "المالك يحتفظ بما اشتراه حتى الانتهاء" صراحة — تمحو
// frame.url/ownership resolution فوراً لأي مالك حالي. الحذف الناعم هنا (deletedAt+isActive:false)
// يُبقي بيانات الإطار حيّة لمن يملكها فعلاً (راجع getBubbleFrames أعلاه) بينما يُخفي العنصر عن
// القائمة/المتجر فوراً (راجع getCosmetics/getShop)
describe('deleteCosmetic — حذف ناعم (لا حقيقي) يُبقي بيانات المالكين الحاليين', () => {
    afterEach(() => jest.restoreAllMocks());

    test('يضبط deletedAt+isActive:false عبر findByIdAndUpdate — لا findByIdAndDelete إطلاقاً', async () => {
        const deleteSpy = jest.spyOn(CosmeticItem, 'findByIdAndDelete');
        const updateSpy = jest.spyOn(CosmeticItem, 'findByIdAndUpdate').mockResolvedValue({ _id: 'c1', name: 'فقاعة', type: 'bubble' });
        jest.spyOn(AdminLog, 'logAction').mockResolvedValue({});

        const req = { params: { itemId: 'c1' }, admin: { _id: 'admin1' }, ip: '127.0.0.1', app: { get: () => null } };
        await adminController.deleteCosmetic(req, mockRes());

        expect(deleteSpy).not.toHaveBeenCalled();
        expect(updateSpy).toHaveBeenCalledWith('c1', expect.objectContaining({ isActive: false }), expect.anything());
        expect(updateSpy.mock.calls[0][1].deletedAt).toBeInstanceOf(Date);
    });

    test('عنصر غير موجود (itemId خاطئ/محذوف مسبقاً) يُعيد 404، لا 200 زائفاً', async () => {
        jest.spyOn(CosmeticItem, 'findByIdAndUpdate').mockResolvedValue(null);
        const res = mockRes();
        await adminController.deleteCosmetic({ params: { itemId: 'ghost' }, admin: { _id: 'admin1' }, ip: '1', app: { get: () => null } }, res);
        expect(res.status).toHaveBeenCalledWith(404);
    });
});

describe('getCosmetics — عنصر محذوف ناعماً (deletedAt) يختفي من قائمة لوحة التحكم فوراً', () => {
    afterEach(() => jest.restoreAllMocks());

    test('الاستعلام يُفلتِر deletedAt:null صراحة', async () => {
        const findSpy = jest.spyOn(CosmeticItem, 'find').mockReturnValue({ sort: () => Promise.resolve([]) });
        await adminController.getCosmetics({}, mockRes());
        expect(findSpy).toHaveBeenCalledWith({ deletedAt: null });
    });
});

describe('getBubbleFrames — يستبعد أي عنصر بلا frame.url فعلي (ضمان الرجوع للمسار الافتراضي)', () => {
    afterEach(() => jest.restoreAllMocks());

    test('العناصر بلا frame.url لا تُطلَب حتى من القاعدة (الفلتر بالاستعلام نفسه)', async () => {
        const findSpy = jest.spyOn(CosmeticItem, 'find').mockReturnValue({
            select: jest.fn().mockResolvedValue([
                { cssClass: 'bubble-gold', frame: { url: CLOUD_URL, borderWidth: 18 }, ornament: null, reserveTop: 12 }
            ])
        });
        const res = mockRes();
        await cosmeticController.getBubbleFrames({}, res);
        expect(findSpy).toHaveBeenCalledWith(expect.objectContaining({
            type: 'bubble', 'frame.url': { $exists: true, $ne: null }
        }));
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
            status: 'success',
            data: { frames: { 'bubble-gold': { frame: { url: CLOUD_URL, borderWidth: 18 }, ornament: null, reserveTop: 12 } } }
        }));
    });

    // 🛡️ fix/bubble-frames-v2 (مراجعة): "المالك يحتفظ بفقاعته المؤطَّرة حتى الانتهاء" — الاستعلام
    // هنا لا يحمل isActive/deletedAt إطلاقاً (بخلاف getCosmetics/getShop)، فلا يُسقِط عمداً عنصراً
    // عُطِّل أو حُذِف ناعماً بينما مستخدم ما زال مُفعِّلاً لصنفه بالدردشة الفعلية
    test('عنصر مُعطَّل (isActive:false) أو محذوف ناعماً (deletedAt محدَّد) يبقى ضمن الخريطة — لا يُفلتَر هنا إطلاقاً', async () => {
        jest.spyOn(CosmeticItem, 'find').mockReturnValue({
            select: jest.fn().mockResolvedValue([
                { cssClass: 'bubble-deleted-but-owned', isActive: false, deletedAt: new Date(), frame: { url: CLOUD_URL, borderWidth: 18 }, ornament: null, reserveTop: 0 }
            ])
        });
        const res = mockRes();
        await cosmeticController.getBubbleFrames({}, res);
        const body = res.json.mock.calls[0][0];
        expect(body.data.frames['bubble-deleted-but-owned']).toBeDefined();
        expect(body.data.frames['bubble-deleted-but-owned'].frame.url).toBe(CLOUD_URL);
    });
});
