// ملف: cosmeticController.entranceStyleMap.test.js
// 🛡️ feat/entrance-styles: getEntranceStyleMap تحلّ User.activeEntranceCosmeticClass (سلسلة
// فقط) إلى style حقيقي يقود المُصيِّر المشترك بالعميل — نفس أسلوب جلسة الاختبار المتَّبع بهذا
// المشروع (jest.spyOn على ثوابت Mongoose الحقيقية، لا mongodb-memory-server). كاش الذاكرة (دقيقة)
// يُختبَر هنا مباشرة: استعلام واحد فقط لعدة نداءات متتالية، وإبطال فوري عبر invalidateEntranceStyleCache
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

    test('يبني الخريطة من عناصر إعلان الدخول التي لها style مُحدَّد فقط', async () => {
        const findSpy = jest.spyOn(CosmeticItem, 'find').mockReturnValue(chainable([
            { cssClass: 'cosmetic-entrance-welcome', style: 'bronze' },
            { cssClass: 'shop-silver', style: 'silver' }
        ]));
        const map = await cosmeticController.getEntranceStyleMap();
        expect(map).toEqual({ 'cosmetic-entrance-welcome': 'bronze', 'shop-silver': 'silver' });
        expect(findSpy).toHaveBeenCalledWith({ type: 'entrance', style: { $ne: null } });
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
