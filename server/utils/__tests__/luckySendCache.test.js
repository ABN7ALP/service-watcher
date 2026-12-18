// ملف: luckySendCache.test.js
// 🛡️ invalidateLinked: "غير مرتبطين" يجب ألا يبقى مخبّأً بعد أن يصبح الحسابان مرتبطين فعلياً
// (جهاز/محفظة سحب مشتركة جديدة) — راجع linkageService.recordDeviceSession/withdrawalController

const { getCachedLinked, invalidateLinked } = require('../luckySendCache');

describe('luckySendCache.getCachedLinked/invalidateLinked', () => {
    test('إبطال زوج محدَّد يفرض إعادة التحميل لهذا الزوج فقط', async () => {
        const loader = jest.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
        expect(await getCachedLinked('u1', 'u2', loader)).toBe(false);
        expect(await getCachedLinked('u1', 'u2', loader)).toBe(false); // من الذاكرة المؤقتة
        expect(loader).toHaveBeenCalledTimes(1);

        invalidateLinked('u1', 'u2');
        expect(await getCachedLinked('u1', 'u2', loader)).toBe(true); // أُعيد التحميل بعد الإبطال
        expect(loader).toHaveBeenCalledTimes(2);
    });

    test('ترتيب المعرّفين لا يهم عند الإبطال', async () => {
        const loader = jest.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
        expect(await getCachedLinked('u3', 'u4', loader)).toBe(false);
        invalidateLinked('u4', 'u3');
        expect(await getCachedLinked('u3', 'u4', loader)).toBe(true);
        expect(loader).toHaveBeenCalledTimes(2);
    });

    test('إبطال بلا معرّفين يمسح كل الذاكرة المؤقتة', async () => {
        const loader = jest.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
        expect(await getCachedLinked('u5', 'u6', loader)).toBe(false);
        invalidateLinked();
        expect(await getCachedLinked('u5', 'u6', loader)).toBe(true);
        expect(loader).toHaveBeenCalledTimes(2);
    });
});
