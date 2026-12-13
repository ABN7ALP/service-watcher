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

// 🛡️ مراجعة PR: العملة المركزية CSS/SVG حقيقية (تدرّج + حافة + حلقة داخلية + بريق) لا صورة
// شبكة مسطّحة — ومعرّفات gradient/mask فريدة لكل نسخة (قد يظهر أكثر من عملة بنفس البطاقة:
// الشريط المُصغَّر + العرض الكبير معاً) تفادياً لتصادم id بتكرار العنصر بالصفحة
let dcpCoinUid = 0;
function dcpCoinIconEl(size) {
    const uid = `dcpCoin${dcpCoinUid++}`;
    const wrap = document.createElement('div');
    wrap.innerHTML = `<svg viewBox="0 0 64 64" width="${size}" height="${size}" style="display:block">
  <defs>
    <radialGradient id="${uid}g" cx="35%" cy="30%" r="75%">
      <stop offset="0%" stop-color="#fff7cc"/>
      <stop offset="45%" stop-color="#fde047"/>
      <stop offset="100%" stop-color="#b45309"/>
    </radialGradient>
  </defs>
  <circle cx="32" cy="32" r="29" fill="url(#${uid}g)" stroke="#78350f" stroke-width="3"/>
  <circle cx="32" cy="32" r="21" fill="none" stroke="#fef3c7" stroke-width="2" opacity=".75"/>
  <ellipse cx="23" cy="20" rx="9" ry="4.5" fill="#fffbea" opacity=".55" transform="rotate(-25 23 20)"/>
</svg>`;
    const svg = wrap.firstElementChild;
    // 🐛 مراجعة المالك: توهّج drop-shadow يبرز خارج صندوق الأيقونة الصغيرة (شريط الأيام/تيزر
    // اليوم 7) فيُقصّ بحدّة عند حافة أي حاوية overflow:hidden — يبقى فقط بالعرض الكبير بالواجهة
    if (size >= 40) svg.style.filter = 'drop-shadow(0 0 8px rgba(251,191,36,.6))';
    return svg;
}

// 🛡️ مراجعة PR: الهلال SVG واحد عبر <mask> داخلي (دائرة بيضاء ناقص دائرة سوداء) — لا تراكب
// قرصين معتمين فوق بعضهما (كان يُنتج حافة قرص ظاهرة متى اختلف لون الخلفية الفعلي باللحظة عن
// primary المسطّح المستخدَم بالقناع القديم)؛ القص يحدث داخل إحداثيات الـSVG نفسها فلا علاقة
// له بلون خلفية البطاقة إطلاقاً مهما كان لون الحملة
let dcpMoonUid = 0;
function dcpCrescentMoonEl(size) {
    const uid = `dcpMoon${dcpMoonUid++}`;
    const wrap = document.createElement('div');
    wrap.innerHTML = `<svg viewBox="0 0 48 48" width="${size}" height="${size}" style="display:block;overflow:visible">
  <defs>
    <linearGradient id="${uid}g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#fff7c2"/>
      <stop offset="100%" stop-color="#fde68a"/>
    </linearGradient>
    <mask id="${uid}m">
      <rect width="48" height="48" fill="black"/>
      <circle cx="24" cy="24" r="20" fill="white"/>
      <circle cx="32" cy="17" r="17" fill="black"/>
    </mask>
  </defs>
  <circle cx="24" cy="24" r="20" fill="url(#${uid}g)" mask="url(#${uid}m)"/>
</svg>`;
    const svg = wrap.firstElementChild;
    svg.style.filter = 'drop-shadow(0 0 10px #fde68a)';
    return svg;
}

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

// 🛡️ مراجعة PR: "+60"/"+150" كانت تُعرَض معكوسة "60+"/"150+" — الاتجاه المحيط بالبطاقة RTL
// وعلامة + محايدة الاتجاه (bidi) تنقلب مع رقم بجانبها عربياً؛ bdi dir=ltr يعزل الرقم+العلامة
// كوحدة اتجاه ثابتة بصرف النظر عن السياق المحيط
function dcpBdiNum(text, style) {
    const b = document.createElement('bdi');
    b.dir = 'ltr';
    b.textContent = text;
    if (style) Object.assign(b.style, style);
    return b;
}

// ✅ طلب صريح: أيقونة المكافأة حسب نوعها — XP رمز ⚡، الكوينز أيقونة الكوينز نفسها المستخدَمة
// بكل مكان آخر بالتطبيق (لا fontawesome عام)، التجميليات صورتها المصغَّرة الحقيقية (reward.
// cosmeticThumbUrl يُجهَّزه الخادم/معاينة الأدمن سلفاً) مع احتياط أيقونة هدية عامة لو فشل التحميل
// أو غابت الصورة أصلاً
function dcpBigRewardVisual(reward, big) {
    const wrap = document.createElement('div');
    Object.assign(wrap.style, { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: big ? '4px' : '1px', position: 'relative', zIndex: '1' });
    if (!reward) return wrap;

    // 🛡️ متابعة PR: `font:'900 Npx inherit'` شورت-هاند غير صالح فعلياً — يمزج قيَماً صريحة
    // (الوزن/الحجم) بالكلمة المحجوزة inherit كعائلة خط، فيُسقِط المتصفح الخاصية بالكامل بصمت
    // (fontWeight يبقى الوزن الافتراضي)؛ كان يمر دون أن يظهر متى كان العنصر <b> (عريض افتراضياً
    // بصرف النظر) — ظهر لأول مرة حين صار bdi (لا وزن افتراضي). خصائص صريحة منفصلة بدل الشورت-هاند
    const numStyle = { fontWeight: '900', fontSize: big ? '30px' : '12px', fontFamily: 'inherit', color: '#fde68a', textShadow: big ? '0 2px 0 #92400e, 0 0 16px rgba(251,191,36,.6)' : 'none', lineHeight: '1.1' };

    if (reward.type === 'xp') {
        const icon = document.createElement('span');
        icon.textContent = '⚡';
        Object.assign(icon.style, { fontSize: big ? '52px' : '18px', lineHeight: '1', filter: 'drop-shadow(0 0 10px rgba(251,191,36,.7))' });
        const num = dcpBdiNum(`+${(reward.xpAmount || 0).toLocaleString('en-US')}`, numStyle);
        wrap.append(icon, num);
    } else if (reward.type === 'coins') {
        const icon = dcpCoinIconEl(big ? 52 : 18);
        const num = dcpBdiNum(`+${(reward.coinsAmount || 0).toLocaleString('en-US')}`, numStyle);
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

// 🛡️ مراجعة PR: رمز الشريط/العلاقات المُصغَّر يعكس نوع مكافأة اليوم الحقيقي دوماً — لا رمز
// هدية 🎁 ثابت لليوم السابع (كان يناقض مكافأته الفعلية لو كانت كوينز)، ولا نجمة ★ غامضة
// للتجميليات؛ نفس أيقونة dcpBigRewardVisual بالضبط بحجم مصغَّر (⚡/عملة SVG/صورة التجميلي
// الحقيقية + احتياط هدية عامة عند الفشل)
function dcpRewardGlyphEl(reward, size) {
    const wrap = document.createElement('span');
    Object.assign(wrap.style, { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: `${size}px`, height: `${size}px` });
    if (!reward) return wrap;
    if (reward.type === 'xp') {
        wrap.textContent = '⚡';
        Object.assign(wrap.style, { fontSize: `${size}px`, lineHeight: '1' });
    } else if (reward.type === 'coins') {
        wrap.appendChild(dcpCoinIconEl(size));
    } else if (reward.type === 'cosmetic') {
        if (reward.cosmeticThumbUrl) {
            const img = document.createElement('img');
            img.src = reward.cosmeticThumbUrl;
            img.alt = '';
            img.loading = 'lazy';
            img.decoding = 'async';
            Object.assign(img.style, { width: '100%', height: '100%', objectFit: 'contain', borderRadius: '4px' });
            img.addEventListener('error', () => { img.replaceWith(dcpFallbackGiftIcon(false)); }, { once: true });
            wrap.appendChild(img);
        } else {
            wrap.appendChild(dcpFallbackGiftIcon(false));
        }
    }
    return wrap;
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

// ✅ feat/missing-admin-controls: "تيزر" يوم 7 — جائزته الحقيقية ظاهرة دوماً (حتى قبل الوصول
// إليه) بدل أن تبقى مجهولة خلف أيقونة الشريط المصغَّرة فقط؛ لا تيزر منفصل يوم أن يكون اليوم 7
// هو اليوم الحالي نفسه (الجائزة الكبيرة بالواجهة/القبّة تكفي، لا تكرار)
function dcpDay7TeaserEl(data) {
    const day7 = (data.cycle || []).find((d) => d.day === 7);
    if (!day7 || day7.isToday) return null;
    const wrap = document.createElement('div');
    Object.assign(wrap.style, {
        display: 'flex', alignItems: 'center', gap: '10px', margin: '8px 4px 4px',
        padding: '8px 10px', borderRadius: '14px', background: 'rgba(255,255,255,.07)',
        border: '1px dashed rgba(253,230,138,.55)', position: 'relative', zIndex: '1', overflow: 'hidden'
    });
    const glyph = dcpRewardGlyphEl(day7.reward, 34);
    Object.assign(glyph.style, { flexShrink: '0' });
    wrap.appendChild(glyph);
    const label = document.createElement('span');
    label.textContent = `اليوم 7: ${dcpRewardTextShort(day7.reward)}`;
    Object.assign(label.style, { fontSize: '12.5px', color: '#fde68a', fontWeight: '700' });
    wrap.appendChild(label);
    return wrap;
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
    bigVisual.setAttribute('data-role', 'dcp-today-visual');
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
        g.style.fontSize = '11px';
        if (d.claimed) { g.textContent = '✓'; g.style.color = '#34d399'; }
        else g.appendChild(dcpRewardGlyphEl(d.reward, 13));
        cell.append(n, g);
        strip.appendChild(cell);
    });
    card.appendChild(strip);

    const teaser = dcpDay7TeaserEl(data);
    if (teaser) card.appendChild(teaser);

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

    const moonWrap = document.createElement('div');
    Object.assign(moonWrap.style, { position: 'absolute', top: '16px', left: '50%', marginLeft: '-24px', width: '48px', height: '48px', zIndex: '0' });
    moonWrap.appendChild(dcpCrescentMoonEl(48));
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
    (data.cycle || []).forEach((d) => {
        const tag = document.createElement('div');
        Object.assign(tag.style, { position: 'relative', width: d.day === 7 ? '38px' : '32px', paddingTop: '22px', transformOrigin: '50% 0' });
        // 🛡️ مراجعة PR: بلا animation-delay متفاوت — كل العلاقات تتأرجح معاً بنفس الطور تماماً
        // فتبقى المسافات متساوية بصرياً بأي لحظة ثابتة (لقطة شاشة)؛ الدوران حول '50% 0' (أعلى
        // العنصر نفسه، حيث يلتصق الخيط) محض transform لا يغيّر تخطيط تدفّق flex إطلاقاً
        if (animOK) dcpAnimate(tag, 'dcpSway 3s ease-in-out infinite');

        const string = document.createElement('span');
        Object.assign(string.style, { position: 'absolute', top: '0', left: '50%', width: '1px', height: '22px', background: `${secondary}99` });
        tag.appendChild(string);

        const cardPill = document.createElement('div');
        if (d.isToday) cardPill.setAttribute('data-role', 'dcp-today-visual');
        const pillBase = { borderRadius: '8px 8px 14px 14px', padding: '5px 2px 6px', fontSize: '9px', color: '#e5e7eb', border: '1.5px solid rgba(255,255,255,.25)', background: 'rgba(255,255,255,.08)' };
        if (d.claimed) Object.assign(pillBase, { background: 'rgba(52,211,153,.22)', borderColor: '#34d399', color: '#a7f3d0' });
        else if (d.isToday) Object.assign(pillBase, { background: `linear-gradient(#fde68a, ${secondary})`, borderColor: '#fff7c2', color: '#3b1d00', boxShadow: `0 0 14px ${secondary}99` });
        Object.assign(cardPill.style, pillBase);
        const n = document.createElement('div');
        n.textContent = `يوم ${d.day}`;
        const g = document.createElement('b');
        Object.assign(g.style, { display: 'block', fontSize: '13px', marginTop: '2px', color: d.isToday ? '#3b1d00' : '#fff' });
        if (d.claimed) g.textContent = '✓';
        else g.appendChild(dcpRewardGlyphEl(d.reward, 14));
        cardPill.append(n, g);
        tag.appendChild(cardPill);
        row.appendChild(tag);
    });
    arch.appendChild(row);

    const teaser = dcpDay7TeaserEl(data);
    if (teaser) arch.appendChild(teaser);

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

// 🛡️ مراجعة PR: "لحظة نجاح" قصيرة (~600ms) بعد الاستلام الحقيقي — الجائزة تكبر وتطير للأعلى
// وتتلاشى، وزر الاستلام يتلاشى معها، قبل أن يُغلِق المستدعي (app.js) النافذة ويُظهر توست
// "حصلت على …"؛ لا تبقى البطاقة أبداً مفتوحة بزر "استلم الآن" معتماً كحالة استقرار نهائية.
// العنصر الهدف [data-role=dcp-today-visual] (الجائزة الكبيرة بتصميم الواجهة، أو بطاقة اليوم
// المعلّقة بتصميم القبّة) يُحدَّد وقت البناء؛ عند تعطيل الحركة (تفضيل تقليل الحركة/جهاز ضعيف)
// تُحسَم اللحظة فوراً تقريباً (بلا حركة) لكن بنفس تسلسل الإغلاق+التوست
function dcpPlayClaimSuccess(card) {
    return new Promise((resolve) => {
        const DURATION = 600;
        const animOK = dcpAnimOK();
        const target = card.querySelector('[data-role="dcp-today-visual"]');
        const btn = card.querySelector('.dcp-claim-btn');
        if (animOK && target) {
            target.style.transition = `transform ${DURATION}ms ease, opacity ${DURATION}ms ease`;
            target.style.transform = 'scale(1.3) translateY(-46px)';
            target.style.opacity = '0';
        }
        if (btn) {
            btn.disabled = true;
            btn.style.cursor = 'default';
            btn.style.transition = 'opacity .25s ease';
            btn.style.opacity = '0';
        }
        setTimeout(resolve, animOK && target ? DURATION : 120);
    });
}

if (typeof window !== 'undefined') {
    window.DailyCheckinPopupRender = {
        buildCard: buildDailyCheckinPopupCard,
        playClaimSuccess: dcpPlayClaimSuccess,
        rewardTextShort: dcpRewardTextShort
    };
}
