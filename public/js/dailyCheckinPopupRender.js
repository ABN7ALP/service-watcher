// ملف: public/js/dailyCheckinPopupRender.js
// ✅ feat/checkin-popup-design: دالة واحدة تبني بطاقة نافذة الدخول اليومي كعناصر DOM حقيقية
// بأنماط inline كاملة — نفس نمط announcementPopupRender.js/bubble-frame-render.js بالضبط.
// ملف خارجي مستقل (لا مضمَّن داخل app.js أو admin.js) كي تصل الصفحتان لنسخة واحدة فعلياً:
// التطبيق الرئيسي (app.js) ومعاينة لوحة التحكم الحيّة (admin.js، لا يُحمِّل dist/style.css
// إطلاقاً) — الاعتماد على أنماط inline وحدها (+ ورقة أنماط صغيرة ذاتية الحقن أدناه للحركات
// التي تتطلّب @keyframes حقيقية لا يمكن كتابتها كـstyle مباشر) يضمن تطابق المعاينة مع الحقيقة 100%
//
// تصميمان: لا حملة نشطة (theme=null) → تصميم "الجائزة في الواجهة" (بلا صندوق، الجائزة كبيرة
// وسط هالة ضوء)؛ حملة نشطة (رمضان/عيد/أي حملة أخرى) → تصميم "القبّة" (قوس بقمر ونجوم، الأيام
// بطاقات معلّقة بخيوط) بألوان الحملة (theme.themeColors) — فلا حاجة لحقل "نمط" إضافي بقاعدة
// البيانات: رمضان/عيد مجرد حملتين بألوانهما الخاصة تمران بنفس مسار "حملة نشطة" هذا

const DCP_COIN_ICON_URL = 'https://res.cloudinary.com/dntlt5xry/image/upload/v1791022522/black_coin_icon.png';

// ✅ يُحقَن مرة واحدة فقط بكل صفحة (app.js أو admin.js) — @keyframes الحقيقية وتأثير :active
// على الزر لا يمكن كتابتها كـstyle مباشر على العنصر، فهذي الورقة الصغيرة الوحيدة المطلوبة؛
// prefers-reduced-motion هنا شبكة أمان إضافية (الفحص الأساسي بـJS أدناه قبل حتى وضع أي
// animation على أي عنصر — راجع dcpAnimOK)
function dcpEnsureStyleTag() {
    if (document.getElementById('dcp-styles')) return;
    const style = document.createElement('style');
    style.id = 'dcp-styles';
    style.textContent = `
@keyframes dcpSpin{to{transform:rotate(360deg)}}
@keyframes dcpBob{0%,100%{transform:translateY(0)}50%{transform:translateY(-7px)}}
@keyframes dcpTwinkle{0%,100%{opacity:.25;transform:scale(.6)}50%{opacity:1;transform:scale(1.15)}}
@keyframes dcpSway{0%,100%{transform:rotate(-4deg)}50%{transform:rotate(4deg)}}
@keyframes dcpPulse{0%,100%{box-shadow:0 0 0 3px rgba(252,211,77,.25),0 0 10px rgba(252,211,77,.75)}50%{box-shadow:0 0 0 7px rgba(252,211,77,.1),0 0 20px rgba(252,211,77,.9)}}
.dcp-claim-btn:active{transform:translateY(3px) !important;box-shadow:0 2px 0 var(--dcp-btn-shadow,#92400e) !important}
@media (prefers-reduced-motion: reduce){.dcp-anim{animation:none !important}}
`;
    document.head.appendChild(style);
}

// 🛡️ طلب صريح: الحركات تتوقف على الأجهزة الضعيفة (deviceMemory<=2) وعند تفضيل تقليل الحركة —
// فحص واحد يُحسَب مرة فقط لكل استدعاء بناء (لا حاجة لتخزينه عبر الجلسة، البطاقة تُبنى من جديد
// بكل فتح/معاينة على أي حال)
function dcpAnimOK() {
    try {
        if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
        if (navigator.deviceMemory && navigator.deviceMemory <= 2) return false;
        return true;
    } catch (_) { return true; }
}

function dcpAnimate(el, animCss) {
    el.classList.add('dcp-anim');
    el.style.animation = animCss;
}

function dcpFallbackGiftIcon(big) {
    const i = document.createElement('i');
    i.className = 'fas fa-gift';
    Object.assign(i.style, { fontSize: big ? '38px' : '15px', color: '#f0abfc' });
    return i;
}

// ✅ طلب صريح: أيقونة المكافأة حسب نوعها — XP رمز ⚡، الكوينز أيقونة الكوينز نفسها المستخدَمة
// بكل مكان آخر بالتطبيق (لا fontawesome عام)، التجميليات صورتها المصغَّرة الحقيقية (reward.
// cosmeticThumbUrl يُجهَّزه الخادم/معاينة الأدمن سلفاً) مع احتياط أيقونة هدية عامة لو فشل التحميل
// أو غابت الصورة أصلاً
function dcpBigRewardVisual(reward, big) {
    const wrap = document.createElement('div');
    Object.assign(wrap.style, { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: big ? '4px' : '1px', position: 'relative', zIndex: '1' });
    if (!reward) return wrap;

    const numStyle = { font: `900 ${big ? '30px' : '12px'} inherit`, color: '#fde68a', textShadow: big ? '0 2px 0 #92400e, 0 0 16px rgba(251,191,36,.6)' : 'none', lineHeight: '1.1' };

    if (reward.type === 'xp') {
        const icon = document.createElement('span');
        icon.textContent = '⚡';
        Object.assign(icon.style, { fontSize: big ? '52px' : '18px', lineHeight: '1', filter: 'drop-shadow(0 0 10px rgba(251,191,36,.7))' });
        const num = document.createElement('b');
        num.textContent = `+${(reward.xpAmount || 0).toLocaleString('en-US')}`;
        Object.assign(num.style, numStyle);
        wrap.append(icon, num);
    } else if (reward.type === 'coins') {
        const icon = document.createElement('img');
        icon.src = DCP_COIN_ICON_URL;
        icon.alt = '';
        icon.loading = 'lazy';
        icon.decoding = 'async';
        Object.assign(icon.style, { width: big ? '52px' : '18px', height: big ? '52px' : '18px', filter: 'drop-shadow(0 0 8px rgba(251,191,36,.6))' });
        const num = document.createElement('b');
        num.textContent = `+${(reward.coinsAmount || 0).toLocaleString('en-US')}`;
        Object.assign(num.style, numStyle);
        wrap.append(icon, num);
    } else if (reward.type === 'cosmetic') {
        const typeLabel = reward.cosmeticType === 'frame' ? 'إطار' : (reward.cosmeticType === 'entrance' ? 'دخولية' : 'فقاعة');
        const iconWrap = document.createElement('div');
        const sz = big ? '62px' : '20px';
        Object.assign(iconWrap.style, { width: sz, height: sz, display: 'flex', alignItems: 'center', justifyContent: 'center' });
        if (reward.cosmeticThumbUrl) {
            const img = document.createElement('img');
            img.src = reward.cosmeticThumbUrl;
            img.alt = '';
            img.loading = 'lazy';
            img.decoding = 'async';
            Object.assign(img.style, { width: '100%', height: '100%', objectFit: 'contain' });
            img.addEventListener('error', () => { img.replaceWith(dcpFallbackGiftIcon(big)); }, { once: true });
            iconWrap.appendChild(img);
        } else {
            iconWrap.appendChild(dcpFallbackGiftIcon(big));
        }
        const lbl = document.createElement('span');
        lbl.textContent = `${typeLabel} ${reward.cosmeticDays || 1} يوم`;
        Object.assign(lbl.style, { fontSize: big ? '12px' : '8.5px', color: '#e9d5ff', lineHeight: '1.2' });
        wrap.append(iconWrap, lbl);
    }
    return wrap;
}

// ✅ شريط/علاقات الأيام المُصغَّر — رمز واحد فقط لكل خانة (لا نص كامل كالمعاينة الكبيرة)،
// اليوم السابع هدية 🎁 دوماً بصرف النظر عن نوع مكافأته الفعلية (طلب صريح)
function dcpCompactGlyph(d) {
    if (d.day === 7) return '🎁';
    const r = d.reward;
    if (!r) return '';
    if (r.type === 'xp') return '⚡';
    if (r.type === 'coins') return '🪙';
    return '★';
}

function dcpRewardTextShort(reward) {
    if (!reward) return '';
    if (reward.label) return reward.label;
    if (reward.type === 'xp') return `${(reward.xpAmount || 0).toLocaleString('en-US')} XP`;
    if (reward.type === 'coins') return `${(reward.coinsAmount || 0).toLocaleString('en-US')} كوينز`;
    if (reward.type === 'cosmetic') {
        const typeLabel = reward.cosmeticType === 'frame' ? 'إطار' : (reward.cosmeticType === 'entrance' ? 'دخولية' : 'فقاعة');
        return `${typeLabel} ${reward.cosmeticDays || 1} يوم`;
    }
    return '';
}

function dcpCloseButton() {
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'daily-checkin-close-btn';
    closeBtn.setAttribute('data-role', 'daily-checkin-close');
    closeBtn.textContent = '×';
    Object.assign(closeBtn.style, {
        position: 'absolute', top: '8px', insetInlineStart: '8px', width: '32px', height: '32px',
        borderRadius: '50%', border: '1.5px solid rgba(255,255,255,.4)', background: 'rgba(0,0,0,.45)', color: '#fff',
        fontSize: '18px', cursor: 'pointer', zIndex: '6', lineHeight: '1', display: 'flex', alignItems: 'center', justifyContent: 'center'
    });
    return closeBtn;
}

function dcpClaimButton(data, opts, colors) {
    const claimBtn = document.createElement('button');
    claimBtn.type = 'button';
    claimBtn.className = 'daily-checkin-claim-btn dcp-claim-btn';
    claimBtn.textContent = 'استلم الآن';
    if (opts.claimable !== false) claimBtn.setAttribute('data-role', 'daily-checkin-claim');
    const shadowColor = colors.btnShadow || '#92400e';
    Object.assign(claimBtn.style, {
        marginTop: '14px', width: '100%', border: '0', borderRadius: '999px', padding: '13px',
        font: '900 17px inherit', color: '#3b1d00',
        background: `linear-gradient(${colors.btnTop || '#fde68a'}, ${colors.btnBottom || '#f59e0b'})`,
        boxShadow: `0 6px 0 ${shadowColor}, 0 10px 22px rgba(245,158,11,.4)`,
        cursor: opts.claimable === false ? 'default' : 'pointer'
    });
    claimBtn.style.setProperty('--dcp-btn-shadow', shadowColor);
    if (data.alreadyClaimedToday || opts.claimable === false) {
        claimBtn.disabled = true;
        claimBtn.style.opacity = '.6';
        claimBtn.style.cursor = 'default';
        claimBtn.style.boxShadow = 'none';
    }
    return claimBtn;
}

// =====================================================
// ✅ تصميم "الجائزة في الواجهة" — لا حملة نشطة (الجدول الافتراضي). بلا صندوق/خلفية بطاقة؛
// الجائزة كبيرة وسط هالة ضوء + حلقة متقطّعة دوّارة + شرر لامع، والأيام شريط مُصغَّر تحتها
// =====================================================
const DCP_SPOTLIGHT_SPARK_POS = [[15, 23], [160, 30], [23, 144], [167, 152], [91, 6], [6, 84], [179, 91]];

function dcpBuildSpotlight(card, data, opts) {
    const animOK = dcpAnimOK();
    const todayDay = (data.cycle || []).find((d) => d.isToday);

    if (opts.closable !== false) card.appendChild(dcpCloseButton());

    const burst = document.createElement('div');
    Object.assign(burst.style, { position: 'relative', width: '190px', height: '190px', margin: '6px auto 2px' });

    const halo = document.createElement('div');
    Object.assign(halo.style, {
        position: 'absolute', inset: '0', borderRadius: '50%',
        background: 'radial-gradient(circle, rgba(253,224,113,.5), rgba(168,85,247,.22) 45%, transparent 70%)'
    });
    burst.appendChild(halo);

    const ring = document.createElement('div');
    Object.assign(ring.style, { position: 'absolute', inset: '26px', borderRadius: '50%', border: '2px dashed rgba(253,230,138,.6)' });
    if (animOK) dcpAnimate(ring, 'dcpSpin 16s linear infinite');
    burst.appendChild(ring);

    DCP_SPOTLIGHT_SPARK_POS.forEach(([x, y], i) => {
        const spark = document.createElement('span');
        Object.assign(spark.style, {
            position: 'absolute', left: `${x}px`, top: `${y}px`, width: '7px', height: '7px', background: '#fff',
            clipPath: 'polygon(50% 0,62% 38%,100% 50%,62% 62%,50% 100%,38% 62%,0 50%,38% 38%)'
        });
        if (animOK) {
            dcpAnimate(spark, 'dcpTwinkle 1.8s ease-in-out infinite');
            spark.style.animationDelay = `${-i * 0.3}s`;
        }
        burst.appendChild(spark);
    });

    const bigVisual = dcpBigRewardVisual(todayDay && todayDay.reward, true);
    Object.assign(bigVisual.style, { position: 'absolute', inset: '0', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center' });
    if (animOK) dcpAnimate(bigVisual, 'dcpBob 2.6s ease-in-out infinite');
    burst.appendChild(bigVisual);

    card.appendChild(burst);

    const title = document.createElement('h3');
    title.textContent = `هدية اليوم ${data.currentDay}`;
    Object.assign(title.style, {
        margin: '2px 0 2px', font: '900 21px inherit', textAlign: 'center',
        background: 'linear-gradient(#fff, #fde68a)', WebkitBackgroundClip: 'text', backgroundClip: 'text',
        color: 'transparent', WebkitTextFillColor: 'transparent'
    });
    card.appendChild(title);

    const subtitle = document.createElement('p');
    subtitle.textContent = dcpRewardTextShort(todayDay && todayDay.reward) || 'ارجع غداً لهدية أكبر';
    Object.assign(subtitle.style, { margin: '0 0 12px', fontSize: '12.5px', color: '#d8b4fe', textAlign: 'center' });
    card.appendChild(subtitle);

    const strip = document.createElement('div');
    Object.assign(strip.style, { display: 'flex', gap: '5px', justifyContent: 'center', margin: '0 0 4px', flexWrap: 'wrap' });
    (data.cycle || []).forEach((d) => {
        const cell = document.createElement('span');
        const base = { width: '33px', height: '38px', borderRadius: '9px', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', fontSize: '9px', color: '#c4b5fd', background: 'rgba(255,255,255,.06)', border: '1px solid rgba(196,181,253,.3)' };
        if (d.claimed) Object.assign(base, { background: 'rgba(52,211,153,.18)', borderColor: '#34d399', opacity: '.85' });
        else if (d.isToday) Object.assign(base, { background: 'rgba(251,191,36,.25)', borderColor: '#fbbf24', boxShadow: '0 0 10px rgba(251,191,36,.6)' });
        else Object.assign(base, { opacity: '.45' });
        Object.assign(cell.style, base);
        const n = document.createElement('b');
        n.textContent = String(d.day);
        n.style.fontSize = '11px';
        n.style.color = d.isToday ? '#fff' : 'inherit';
        const g = document.createElement('span');
        g.textContent = d.claimed ? '✓' : dcpCompactGlyph(d);
        g.style.fontSize = '11px';
        if (d.claimed) g.style.color = '#34d399';
        cell.append(n, g);
        strip.appendChild(cell);
    });
    card.appendChild(strip);

    card.appendChild(dcpClaimButton(data, opts, { btnTop: '#fde68a', btnBottom: '#f59e0b', btnShadow: '#92400e' }));
}

// =====================================================
// ✅ تصميم "القبّة" — حملة نشطة (رمضان/عيد/أي حملة أخرى)، بألوان الحملة نفسها (themeColors).
// قوس كقبّة بقمر ونجوم لامعة، والأيام بطاقات معلّقة بخيوط تتمايل برفق
// =====================================================
const DCP_DOME_STAR_POS = [
    [8, 10], [20, 25], [5, 40], [15, 55], [28, 68], [10, 80], [35, 15], [40, 50], [22, 90], [45, 30]
];

function dcpBuildDome(card, data, opts, theme) {
    const animOK = dcpAnimOK();
    const primary = (theme && theme.themeColors && theme.themeColors.primary) || '#0f3d2e';
    const secondary = (theme && theme.themeColors && theme.themeColors.secondary) || '#fbbf24';

    const arch = document.createElement('div');
    Object.assign(arch.style, {
        position: 'relative', padding: '72px 14px 16px', borderRadius: '140px 140px 20px 20px',
        background: `radial-gradient(90% 60% at 50% 0%, ${primary}, #0b0f14 72%)`,
        border: `2px solid ${secondary}55`, boxShadow: `0 0 0 5px ${secondary}1f, 0 0 40px ${secondary}4d`,
        overflow: 'hidden', textAlign: 'center'
    });

    if (opts.closable !== false) {
        // ✅ يُلحَق بالبطاقة لا بالقوس — القوس overflow:hidden بانحناء 140px يقصّ أي عنصر قرب
        // الزاوية العلوية، فتختفي × تماماً لو بقيت بداخله
        const closeBtn = dcpCloseButton();
        closeBtn.style.top = '10px';
        card.appendChild(closeBtn);
    }

    // قمر (قرص ذهبي + قناع بلون القبّة الداكن يقضم جزءاً منه فيُنتج هلالاً تقريبياً — بلا
    // أي عنصر زائف (::before/::after) كي تبقى الأنماط inline بالكامل)
    const moonWrap = document.createElement('div');
    Object.assign(moonWrap.style, { position: 'absolute', top: '16px', left: '50%', marginLeft: '-24px', width: '48px', height: '48px', zIndex: '0' });
    const moonBase = document.createElement('div');
    Object.assign(moonBase.style, {
        position: 'absolute', inset: '0', borderRadius: '50%', background: 'linear-gradient(#fff7c2,#fde68a)',
        filter: 'drop-shadow(0 0 10px #fde68a)'
    });
    const moonMask = document.createElement('div');
    Object.assign(moonMask.style, { position: 'absolute', top: '-5px', left: '-15px', width: '48px', height: '48px', borderRadius: '50%', background: primary });
    moonWrap.append(moonBase, moonMask);
    arch.appendChild(moonWrap);

    DCP_DOME_STAR_POS.forEach(([top, leftPct], i) => {
        const star = document.createElement('span');
        Object.assign(star.style, { position: 'absolute', top: `${top}px`, left: `${leftPct}%`, width: '3px', height: '3px', borderRadius: '50%', background: '#fff', zIndex: '0' });
        if (animOK) {
            dcpAnimate(star, 'dcpTwinkle 2.2s ease-in-out infinite');
            star.style.animationDelay = `${-i * 0.22}s`;
        }
        arch.appendChild(star);
    });

    const title = document.createElement('h3');
    title.textContent = (theme && (theme.title || theme.name)) || 'هدايا المناسبة';
    Object.assign(title.style, { margin: '0 0 4px', font: '900 20px inherit', color: '#fff', textShadow: `0 0 14px ${secondary}` , position: 'relative', zIndex: '1' });
    arch.appendChild(title);

    const subtitle = document.createElement('p');
    subtitle.textContent = `اليوم ${data.currentDay} من 7 — لا تكسر السلسلة`;
    Object.assign(subtitle.style, { margin: '0 0 12px', fontSize: '12px', color: '#e5e7eb', position: 'relative', zIndex: '1' });
    arch.appendChild(subtitle);

    const row = document.createElement('div');
    Object.assign(row.style, { display: 'flex', gap: '3px', justifyContent: 'center', flexWrap: 'nowrap', position: 'relative', zIndex: '1', marginBottom: '2px' });
    (data.cycle || []).forEach((d, i) => {
        const tag = document.createElement('div');
        Object.assign(tag.style, { position: 'relative', width: d.day === 7 ? '38px' : '32px', paddingTop: '22px', transformOrigin: '50% 0' });
        if (animOK) {
            dcpAnimate(tag, 'dcpSway 3s ease-in-out infinite');
            tag.style.animationDelay = `${-(i % 3) * 1}s`;
        }

        const string = document.createElement('span');
        Object.assign(string.style, { position: 'absolute', top: '0', left: '50%', width: '1px', height: '22px', background: `${secondary}99` });
        tag.appendChild(string);

        const cardPill = document.createElement('div');
        const pillBase = { borderRadius: '8px 8px 14px 14px', padding: '5px 2px 6px', fontSize: '9px', color: '#e5e7eb', border: '1.5px solid rgba(255,255,255,.25)', background: 'rgba(255,255,255,.08)' };
        if (d.claimed) Object.assign(pillBase, { background: 'rgba(52,211,153,.22)', borderColor: '#34d399', color: '#a7f3d0' });
        else if (d.isToday) Object.assign(pillBase, { background: `linear-gradient(#fde68a, ${secondary})`, borderColor: '#fff7c2', color: '#3b1d00', boxShadow: `0 0 14px ${secondary}99` });
        Object.assign(cardPill.style, pillBase);
        const n = document.createElement('div');
        n.textContent = `يوم ${d.day}`;
        const g = document.createElement('b');
        g.textContent = d.claimed ? '✓' : dcpCompactGlyph(d);
        Object.assign(g.style, { display: 'block', fontSize: '13px', marginTop: '2px', color: d.isToday ? '#3b1d00' : '#fff' });
        cardPill.append(n, g);
        tag.appendChild(cardPill);
        row.appendChild(tag);
    });
    arch.appendChild(row);

    arch.appendChild(dcpClaimButton(data, opts, { btnTop: '#fde68a', btnBottom: secondary, btnShadow: primary }));
    card.appendChild(arch);
}

// ✅ data: نفس شكل استجابة GET /api/checkin/status بالضبط
// {alreadyClaimedToday, currentDay, cycle:[{day,reward,source,claimed,isToday}], theme, popupReappearMinutes}
// opts.claimable=false (معاينة الأدمن) يعطّل زر الاستلام ويزيل data-role الأحداث الحقيقية
function buildDailyCheckinPopupCard(data, opts) {
    opts = opts || {};
    dcpEnsureStyleTag();
    const theme = data.theme;
    const card = document.createElement('div');
    card.className = 'daily-checkin-modal-card';
    Object.assign(card.style, {
        position: 'relative', width: '100%', maxWidth: '340px', boxSizing: 'border-box',
        background: 'none', border: '0', borderRadius: '22px', padding: '4px 2px 2px',
        fontFamily: '"Tajawal", system-ui, "Segoe UI", Tahoma, sans-serif', color: '#f3edff'
    });

    if (theme) dcpBuildDome(card, data, opts, theme);
    else dcpBuildSpotlight(card, data, opts);

    return card;
}

if (typeof window !== 'undefined') {
    window.DailyCheckinPopupRender = { buildCard: buildDailyCheckinPopupCard };
}
