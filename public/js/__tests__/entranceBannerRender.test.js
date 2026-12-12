// ملف: entranceBannerRender.test.js
// 🛡️ feat/entrance-styles: مُصيِّر إعلان الدخول المشترك (الغرفة الحقيقية + معاينة الأدمن معاً،
// راجع entrance-banner-render.js) — نفس أسلوب chatLevelBadge.test.js المجاور بالضبط

const {
    ENTRANCE_STYLES,
    entranceTierClass,
    renderEntranceBannerInnerHTML,
    entranceParticlesLayerHTML,
    entranceRoyalEffectHTML
} = require('../entrance-banner-render.js');

describe('entranceTierClass — صنف الحاوية الخارجية', () => {
    test('نمط غير معروف/مفقود يسقط لـstyle-basic', () => {
        expect(entranceTierClass('not-a-style')).toBe('style-basic');
        expect(entranceTierClass(undefined)).toBe('style-basic');
    });

    test('كل الأنماط السبعة المعتمَدة تُعيد صنفها الخاص', () => {
        ENTRANCE_STYLES.forEach((s) => {
            if (s === 'club') return;
            expect(entranceTierClass(s)).toBe(`style-${s}`);
        });
    });

    test('club بلا clubTier يبقى style-club وحدها', () => {
        expect(entranceTierClass('club')).toBe('style-club');
        expect(entranceTierClass('club', 'not-a-tier')).toBe('style-club');
    });

    test('club بمستوى صالح يضيف صنف club-tier-* — اللون يتبع مستوى النادي', () => {
        expect(entranceTierClass('club', 'gold')).toBe('style-club club-tier-gold');
        expect(entranceTierClass('club', 'platinum')).toBe('style-club club-tier-platinum');
        expect(entranceTierClass('club', 'legend')).toBe('style-club club-tier-legend');
    });
});

describe('renderEntranceBannerInnerHTML — بنية الشريط الداخلية', () => {
    test('الاسم معزول بـ<bdi> وشارة المستوى LTR منفصلة عنه', () => {
        const html = renderEntranceBannerInnerHTML({ style: 'gold', usernameSafe: 'نجمة_الليل', levelLabel: 'Lv24' });
        expect(html).toContain('<bdi>نجمة_الليل</bdi>');
        expect(html).toContain('class="entrance-banner-lv" dir="ltr"');
        // ✅ شارة المستوى بعد إغلاق bdi — لا تداخل بين الاتجاهين (طلب صريح: "LTR-isolated, no overlap")
        expect(html.indexOf('</bdi>')).toBeLessThan(html.indexOf('entrance-banner-lv'));
    });

    test('nameOverrideHtml (الكابل) يستبدل سطر الاسم بالكامل — لا bdi/شارة مستوى مزدوجة', () => {
        const html = renderEntranceBannerInnerHTML({
            style: 'cp',
            nameOverrideHtml: '<bdi>أ</bdi> و <bdi>ب</bdi>',
            levelLabel: 'Lv5', // ✅ يُتجاهَل تماماً حين يحضر nameOverrideHtml — لا شارة مستوى لاسمين معاً
            subtitleHtml: 'دخلا الغرفة'
        });
        expect(html).toContain('<span class="entrance-banner-name"><bdi>أ</bdi> و <bdi>ب</bdi></span>');
        expect(html).not.toContain('entrance-banner-lv');
        expect(html).toContain('دخلا الغرفة');
    });

    test('بلا levelLabel لا تظهر شارة المستوى إطلاقاً', () => {
        const html = renderEntranceBannerInnerHTML({ style: 'basic', usernameSafe: 'فلان' });
        expect(html).not.toContain('entrance-banner-lv');
    });

    test('ملكي فقط يحمل الجناح والتاج — بقية الأنماط لا', () => {
        const royal = renderEntranceBannerInnerHTML({ style: 'royal', usernameSafe: 'فلان' });
        expect(royal).toContain('entrance-wing');
        expect(royal).toContain('entrance-crown');
        const gold = renderEntranceBannerInnerHTML({ style: 'gold', usernameSafe: 'فلان' });
        expect(gold).not.toContain('entrance-wing');
        expect(gold).not.toContain('entrance-crown');
    });
});

describe('entranceParticlesLayerHTML — جزيئات كل فئة', () => {
    test('فضي/ذهبي/نادي/ملكي تُنتج شرراً، الكابل قلوباً، العادي/البرونزي بلا جزيئات', () => {
        expect(entranceParticlesLayerHTML('silver')).toContain('spark-silver');
        expect(entranceParticlesLayerHTML('gold')).toContain('spark-gold');
        expect(entranceParticlesLayerHTML('royal')).toContain('spark-gold');
        expect(entranceParticlesLayerHTML('club')).toContain('spark-club');
        expect(entranceParticlesLayerHTML('cp')).toContain('💗');
        expect(entranceParticlesLayerHTML('basic')).toBe('');
        expect(entranceParticlesLayerHTML('bronze')).toBe('');
    });
});

describe('entranceRoyalEffectHTML — هالة+أشعة فوق المقاعد', () => {
    test('تُعيد عنصري الهالة والأشعة معاً', () => {
        const html = entranceRoyalEffectHTML();
        expect(html).toContain('entrance-royal-halo');
        expect(html).toContain('entrance-royal-rays');
    });
});
