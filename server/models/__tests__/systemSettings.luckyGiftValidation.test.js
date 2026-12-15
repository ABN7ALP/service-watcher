// ملف: systemSettings.luckyGiftValidation.test.js
// 🛡️ بند مطلوب صريحاً: الحفظ يُرفَض عند مجموع احتمالات ≠ 100، أو RTP ≥ poolPct، أو
// hostPct + RTP×0.70 > 0.80 — راجع adminController.updateLuckyGiftTiers (يستدعي هذا التحقق
// قبل أي حفظ فعلي بقاعدة البيانات)
const { validateLuckyGiftTiers, validateLuckyGiftTier } = require('../SystemSettings');

function baseTier(overrides = {}) {
    return {
        odds: [
            { multiplier: 0, probability: 58.122 },
            { multiplier: 1, probability: 25 },
            { multiplier: 2, probability: 12 },
            { multiplier: 5, probability: 4.5 },
            { multiplier: 10, probability: 0.32 },
            { multiplier: 50, probability: 0.05 },
            { multiplier: 100, probability: 0.008 }
        ],
        hostPct: 0.10, roomPct: 0.02, poolPct: 0.80, perWinCap: 10000,
        ...overrides
    };
}

describe('validateLuckyGiftTier', () => {
    test('الافتراضيات الثلاثة (normal/medium/premium) الحقيقية المحفوظة بالنموذج تُقبَل كما هي', () => {
        const SystemSettings = require('../SystemSettings');
        // نبني وثيقة جديدة لنقرأ القيم الافتراضية الحيّة فعلياً (لا نسخة مكرَّرة هنا بالاختبار)
        const doc = new SystemSettings();
        expect(() => validateLuckyGiftTiers(doc.luckyGiftTiers)).not.toThrow();
    });

    test('مجموع الاحتمالات ≠ 100 بالضبط: يُرفَض', () => {
        const tier = baseTier({ odds: [{ multiplier: 0, probability: 50 }, { multiplier: 1, probability: 49 }] });
        expect(() => validateLuckyGiftTier('normal', tier)).toThrow(/100/);
    });

    test('RTP المحسوبة ≥ poolPct: يُرفَض (الصندوق لا يغطي المدفوعات على المدى الطويل)', () => {
        // odds تعطي RTP=90% تقريباً، poolPct=80% — مخالفة صريحة
        const tier = baseTier({
            odds: [{ multiplier: 0, probability: 10 }, { multiplier: 1, probability: 90 }],
            poolPct: 0.80
        });
        expect(() => validateLuckyGiftTier('normal', tier)).toThrow(/RTP/);
    });

    test('hostPct + RTP×0.70 > 0.80: يُرفَض (سقف إجمالي حصة المستخدمين)', () => {
        // RTP=78% (كالافتراضي) لكن hostPct مرتفع جداً هنا عمداً
        const tier = baseTier({ hostPct: 0.40, poolPct: 0.95 });
        expect(() => validateLuckyGiftTier('normal', tier)).toThrow(/80/);
    });

    test('فئة تحمل odds سالبة أو غير محدودة: تُرفَض قبل أي حساب', () => {
        const tier = baseTier({ odds: [{ multiplier: -1, probability: 100 }] });
        expect(() => validateLuckyGiftTier('normal', tier)).toThrow();
    });

    // 🛡️ مراجعة المالك (PR #199): dailyWinCap أُزيل كلياً من المسار المالي (كان يُصفِّر ربحاً
    // حقيقياً مسحوباً بصمت بعد استهلاك سقف يومي وهمي بينما السحبات تستمر مدفوعة بالكامل) —
    // perWinCap وحده يبقى، فلا قيمة منطقية "غير متوافقة" معه بعد الآن تستحق رفضاً خاصاً
    test('perWinCap غير موجب: يُرفَض', () => {
        const tier = baseTier({ perWinCap: 0 });
        expect(() => validateLuckyGiftTier('normal', tier)).toThrow(/perWinCap/);
    });

    test('فئة مفقودة كلياً من الثلاثي: تُرفَض', () => {
        expect(() => validateLuckyGiftTiers({ normal: baseTier(), medium: baseTier() })).toThrow(/premium/);
    });
});
