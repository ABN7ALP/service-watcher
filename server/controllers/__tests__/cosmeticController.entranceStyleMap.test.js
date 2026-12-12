// ملف: cosmeticController.entranceStyleMap.test.js
// 🛡️ feat/entrance-styles: getEntranceStyleMap تحلّ User.activeEntranceCosmeticClass (سلسلة
// فقط) إلى {style,frame,ornament} حقيقية تقود المُصيِّر المشترك + applyBubbleFrameStyle بالعميل —
// نفس أسلوب جلسة الاختبار المتَّبع بهذا المشروع (jest.spyOn على ثوابت Mongoose الحقيقية، لا
// mongodb-memory-server). كاش الذاكرة (دقيقة) يُختبَر هنا مباشرة: استعلام واحد فقط لعدة نداءات
// متتالية، وإبطال فوري عبر invalidateEntranceStyleCache
const CosmeticItem = require('../../models/CosmeticItem');
const cosmeticController = require('../cosmeticController');

function chainable(value) {
    const p = Promise.resolve(value);
    p.select = () => p;
    return p;
}

describe('getEntranceStyleMap — خريطة cssClass→style بالذاكرة', () => {
    afterEach(() => {
        jest.restoreAllMocks();
        cosmeticController.invalidateEntranceStyleCache();
    });

    test('يبني الخريطة من كل عناصر إعلان الدخول — style/frame/ornament معاً، null لِما لم يُحدَّد', async () => {
        const findSpy = jest.spyOn(CosmeticItem, 'find').mockReturnValue(chainable([
            { cssClass: 'cosmetic-entrance-welcome', style: 'bronze', frame: null, ornament: null },
            { cssClass: 'shop-silver', style: 'silver', frame: { url: 'https://res.cloudinary.com/x/image/upload/f.png' }, ornament: null }
        ]));
        const map = await cosmeticController.getEntranceStyleMap();
        expect(map).toEqual({
            'cosmetic-entrance-welcome': { style: 'bronze', frame: null, ornament: null },
            'shop-silver': { style: 'silver', frame: { url: 'https://res.cloudinary.com/x/image/upload/f.png' }, ornament: null }
        });
        expect(findSpy).toHaveBeenCalledWith({ type: 'entrance' });
    });

    test('نداءات متتالية ضمن نافذة الكاش (دقيقة) تستخدم استعلاماً واحداً فقط', async () => {
        const findSpy = jest.spyOn(CosmeticItem, 'find').mockReturnValue(chainable([]));
        await cosmeticController.getEntranceStyleMap();
        await cosmeticController.getEntranceStyleMap();
        await cosmeticController.getEntranceStyleMap();
        expect(findSpy).toHaveBeenCalledTimes(1);
    });

    test('invalidateEntranceStyleCache يفرض استعلاماً جديداً فوراً (تعديل أدمن لحظي)', async () => {
        const findSpy = jest.spyOn(CosmeticItem, 'find').mockReturnValue(chainable([]));
        await cosmeticController.getEntranceStyleMap();
        cosmeticController.invalidateEntranceStyleCache();
        await cosmeticController.getEntranceStyleMap();
        expect(findSpy).toHaveBeenCalledTimes(2);
    });
});
