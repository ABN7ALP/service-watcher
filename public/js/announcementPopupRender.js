// ملف: public/js/announcementPopupRender.js
// ✅ feat/announcement-popups — مراجعة PR #175 (جولة 3): دالة واحدة تبني بطاقة نافذة الإعلان
// كعناصر DOM حقيقية بأنماط inline كاملة — نفس نمط bubble-frame-render.js بالضبط. ملف خارجي
// مستقل (لا مضمَّن داخل app.js أو admin.js) كي تصل الصفحتان لنسخة واحدة فعلياً: التطبيق
// الرئيسي (app.js، يُحمِّل dist/style.css) ومعاينة لوحة التحكم الحيّة (admin.js، لا يُحمِّل
// dist/style.css إطلاقاً) — الاعتماد على أنماط inline وحدها يضمن تطابق المعاينة مع الحقيقة
// 100% بغضّ النظر عن أي CSS مبني محمَّل بالصفحة
// ✅ feat/popup-transparent-media: شكل ثانٍ "بلا خلفية" (شكل=transparent) — الوسائط تطفو فوق
// الشاشة المعتمة مباشرة بلا صندوق بطاقة؛ يُستخدَم stackedAlphaVideoRenderer.js لفيديو شفاف
// قصير (يجب تحميله قبل هذا الملف — راجع تعليق وسم <script> بـindex.html/admin.html)

// ✅ رابط Cloudinary حقيقي (يحوي /upload/) يُحوَّل بـf_auto,q_auto,w_720 — نفس نمط giftImg
// بـapp.js بالضبط. أي رابط آخر (blob: محلي من معاينة رفع ملف، أو غير Cloudinary) يُترَك كما هو
function announcementPopupImageUrl(url) {
    if (typeof url !== 'string' || !url) return url;
    const marker = '/upload/';
    const idx = url.indexOf(marker);
    if (idx === -1) return url;
    return url.slice(0, idx + marker.length) + 'f_auto,q_auto,w_720/' + url.slice(idx + marker.length);
}

// 🛡️ زر الإغلاق — دائرة داكنة شبه شفافة ثابتة فوق أي محتوى/وسائط (صورة، فيديو، أو خلفية بطاقة)،
// تبقى مقروءة بصرف النظر عن اللون تحتها؛ مُستخرَجة كدالة مشتركة بين شكل البطاقة والشكل الشفاف
// (feat/popup-transparent-media) بدل نسخها بكليهما
function buildAnnouncementPopupCloseBtn() {
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'announcement-popup-close-btn';
    closeBtn.setAttribute('data-role', 'announcement-popup-close');
    closeBtn.textContent = '×';
    Object.assign(closeBtn.style, {
        position: 'absolute', top: '8px', insetInlineEnd: '8px', width: '32px', height: '32px',
        borderRadius: '50%', border: 'none', background: 'rgba(0,0,0,.65)', color: '#f3edff',
        fontSize: '18px', lineHeight: '1', cursor: 'pointer', zIndex: '3',
        display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '0'
    });
    return closeBtn;
}

// ✅ جسد البطاقة المدمج (بلا صورة) — عنوان/نص/زر فقط. دالة مشتركة بين: (أ) شكل البطاقة
// الافتراضي بلا صورة من الأساس، و(ب) سقوط الشكل الشفاف لهذا التخطيط نفسه حين تفشل الوسائط
// تماماً (راجع طلب صريح: "media fails to load → compact text card") — تُعيد تهيئة عنصر
// `card` الممرَّر بنفسه في مكانه (لا تستبدله بعنصر آخر) كي تبقى كل المستمعات المربوطة عليه
// بالمستدعي (app.js: نقر البطاقة/الإغلاق) صالحة بلا إعادة ربط
function fillAnnouncementPopupCompactCard(card, popup, opts) {
    opts = opts || {};
    const hasAction = !!(popup.action && popup.action.type && popup.action.type !== 'none');
    card.className = 'announcement-popup-card announcement-popup-card-compact' + (hasAction ? ' announcement-popup-clickable' : '');
    card.style.cssText = '';
    Object.assign(card.style, {
        position: 'relative', width: '100%', maxWidth: '320px', boxSizing: 'border-box',
        background: '#1c1233', border: '1px solid #3a2b5e', borderRadius: '18px',
        fontFamily: '"Tajawal", system-ui, "Segoe UI", Tahoma, sans-serif', color: '#f3edff',
        cursor: hasAction ? 'pointer' : 'default'
    });
    card.replaceChildren();
    if (opts.closable !== false) card.appendChild(buildAnnouncementPopupCloseBtn());

    const body = document.createElement('div');
    body.className = 'announcement-popup-body';
    body.style.padding = '22px 14px 14px';
    if (popup.title) {
        const title = document.createElement('p');
        title.className = 'announcement-popup-title';
        title.textContent = popup.title;
        Object.assign(title.style, { fontWeight: '800', fontSize: '15px', textAlign: 'center', margin: '0' });
        body.appendChild(title);
    }
    if (popup.text) {
        const text = document.createElement('p');
        text.className = 'announcement-popup-text';
        text.textContent = popup.text;
        Object.assign(text.style, { fontSize: '12.5px', color: '#c9bfe0', textAlign: 'center', margin: popup.title ? '4px 0 0' : '0' });
        body.appendChild(text);
    }
    if (hasAction) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'announcement-popup-cta-btn';
        btn.setAttribute('data-role', 'announcement-popup-cta');
        btn.textContent = popup.buttonLabel || 'اذهب';
        Object.assign(btn.style, {
            display: 'block', width: '100%', marginTop: '12px', padding: '10px 0', border: 'none',
            borderRadius: '10px', fontWeight: '800', fontSize: '14px', fontFamily: '"Tajawal", inherit', color: '#2b1600',
            background: 'linear-gradient(#fbbf24, #f59e0b)', cursor: 'pointer'
        });
        body.appendChild(btn);
    }
    card.appendChild(body);
}

// 🛡️ طلب صريح (مراجعة PR #175 — بند 1): فشل تحميل الصورة الفعلي (رابط Cloudinary ميت أو رفع
// فاشل) يجب ألا يُظهر صندوقاً فارغاً أو أيقونة صورة مكسورة إطلاقاً — يُزال عنصر الصورة بالكامل
// وتتراجع البطاقة لنفس تخطيط "بلا صورة" المدمج فوراً
function buildAnnouncementPopupCard(popup, opts) {
    opts = opts || {};
    // ✅ feat/popup-transparent-media: شكل "بلا خلفية" — تخطيط مختلف تماماً، راجع الدالة أدناه
    if (popup.shape === 'transparent') return buildAnnouncementPopupTransparent(popup, opts);

    const hasImage = !!popup.imageUrl;
    const hasAction = !!(popup.action && popup.action.type && popup.action.type !== 'none');

    const card = document.createElement('div');
    if (!hasImage) {
        fillAnnouncementPopupCompactCard(card, popup, opts);
        return card;
    }

    card.className = 'announcement-popup-card' + (hasAction ? ' announcement-popup-clickable' : '');
    Object.assign(card.style, {
        position: 'relative', width: '100%', maxWidth: '320px', boxSizing: 'border-box',
        background: '#1c1233', border: '1px solid #3a2b5e', borderRadius: '18px',
        fontFamily: '"Tajawal", system-ui, "Segoe UI", Tahoma, sans-serif', color: '#f3edff',
        cursor: hasAction ? 'pointer' : 'default'
    });

    // 🛡️ زر الإغلاق — داخل البطاقة بالكامل (8px هامش، مربع لمس 32px، دائرة داكنة فوق أي صورة)،
    // لا يُقطَع أبداً مهما كان التخطيط (راجع مراجعة PR #175 — بند 2: كان خارج صندوق البطاقة
    // المقصوص بـoverflow:hidden سابقاً فيُقطَع نصفه)
    if (opts.closable !== false) card.appendChild(buildAnnouncementPopupCloseBtn());

    const imageWrap = document.createElement('div');
    imageWrap.className = 'announcement-popup-image-wrap';
    Object.assign(imageWrap.style, { aspectRatio: '4 / 5', overflow: 'hidden', lineHeight: '0', borderRadius: '18px 18px 0 0' });
    const img = document.createElement('img');
    img.className = 'announcement-popup-image';
    img.src = announcementPopupImageUrl(popup.imageUrl);
    img.alt = '';
    img.loading = 'lazy';
    img.decoding = 'async';
    Object.assign(img.style, { width: '100%', height: '100%', display: 'block', objectFit: 'cover' });
    img.addEventListener('error', () => { fillAnnouncementPopupCompactCard(card, popup, opts); }, { once: true });
    imageWrap.appendChild(img);
    card.appendChild(imageWrap);

    const body = document.createElement('div');
    body.className = 'announcement-popup-body';
    Object.assign(body.style, { padding: '14px' });
    if (popup.title) {
        const title = document.createElement('p');
        title.className = 'announcement-popup-title';
        title.textContent = popup.title;
        Object.assign(title.style, { fontWeight: '800', fontSize: '15px', textAlign: 'center', margin: '0' });
        body.appendChild(title);
    }
    if (popup.text) {
        const text = document.createElement('p');
        text.className = 'announcement-popup-text';
        text.textContent = popup.text;
        Object.assign(text.style, { fontSize: '12.5px', color: '#c9bfe0', textAlign: 'center', margin: popup.title ? '4px 0 0' : '0' });
        body.appendChild(text);
    }
    if (hasAction) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'announcement-popup-cta-btn';
        btn.setAttribute('data-role', 'announcement-popup-cta');
        btn.textContent = popup.buttonLabel || 'اذهب';
        Object.assign(btn.style, {
            display: 'block', width: '100%', marginTop: '12px', padding: '10px 0', border: 'none',
            borderRadius: '10px', fontWeight: '800', fontSize: '14px', fontFamily: '"Tajawal", inherit', color: '#2b1600',
            background: 'linear-gradient(#fbbf24, #f59e0b)', cursor: 'pointer'
        });
        body.appendChild(btn);
    }
    card.appendChild(body);
    return card;
}

// =====================================================
// ✅ feat/popup-transparent-media: شكل "بلا خلفية"
// =====================================================

let apTransparentStyleInjected = false;
// ✅ نمط float وحيد مُحقَن مرة واحدة فقط (نفس نمط dcpEnsureStyleTag بـdailyCheckinPopupRender.js)
function apEnsureTransparentStyleTag() {
    if (apTransparentStyleInjected || typeof document === 'undefined') return;
    apTransparentStyleInjected = true;
    if (document.getElementById('announcement-popup-transparent-style')) return;
    const style = document.createElement('style');
    style.id = 'announcement-popup-transparent-style';
    style.textContent = '@keyframes apFloat{0%,100%{transform:translateY(0) rotate(-2deg)}50%{transform:translateY(-12px) rotate(2deg)}}';
    document.head.appendChild(style);
}

// 🛡️ "وضع خفيف" — نفس عتبات gfxIsLiteGiftMode المستخدَمة لفيديو الهدايا بـapp.js بالضبط
// (ذاكرة جهاز ≤2GB، أو toggle إعدادات "الأداء" العام body.lite-mode، أو توفير بيانات المتصفح)؛
// مُعاد تعريفها هنا محلياً لا باستدعاء دالة app.js مباشرة لأن admin.js لا يحمّل app.js إطلاقاً
function announcementPopupLiteMode() {
    try {
        if (document.body.classList.contains('lite-mode')) return true;
        if (navigator.deviceMemory && navigator.deviceMemory <= 2) return true;
        if (navigator.connection && navigator.connection.saveData) return true;
    } catch (_) { /* تجاهل أي متصفح لا يدعم هذي الـAPIs */ }
    return false;
}

function announcementPopupAnimOK() {
    try {
        if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
    } catch (_) { /* تجاهل */ }
    return !announcementPopupLiteMode();
}

function apPosterImageEl(url) {
    const img = document.createElement('img');
    img.alt = '';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.src = announcementPopupImageUrl(url);
    Object.assign(img.style, { width: '240px', maxWidth: '68vw', display: 'block', borderRadius: '14px' });
    return img;
}

// ✅ فيديو شفاف قصير — نفس تنسيق الألفا المكدَّس وعارض WebGL المستخدَمين لفيديو الهدايا (راجع
// stackedAlphaVideoRenderer.js، مستخرجة من app.js بلا تغيير بالمنطق). مكتوم دوماً، يتكرر، سقف
// 8 ثوانٍ، يتوقف حين تُخفى الصفحة/التبويب. لا WebGL أو "وضع خفيف" → صورة poster ثابتة بدلاً
// منه (صفر طلب فيديو)؛ فشل تشغيل الفيديو فعلياً (مثلاً رفض CORS لاحقاً) → نفس بديل poster
function buildPopupVideoMedia(popup) {
    const wrap = document.createElement('div');
    Object.assign(wrap.style, {
        position: 'relative', width: '240px', maxWidth: '68vw', lineHeight: '0',
        border: 'none', background: 'none', boxShadow: 'none', backdropFilter: 'none', overflow: 'visible'
    });

    const webglOK = !!(window.StackedAlphaVideoRenderer && window.StackedAlphaVideoRenderer.isSupported());
    if (!webglOK || announcementPopupLiteMode()) {
        if (popup.videoPosterUrl) wrap.appendChild(apPosterImageEl(popup.videoPosterUrl));
        // 🐛 مؤجَّل لدَفعة مجهرية (microtask): المستدعي يُركِّب مستمع 'ap-media-dead' على wrap
        // بعد نهاية هذا الاستدعاء مباشرة بنفس الدَفعة المتزامنة — إرسال الحدث فوراً هنا سيفوت قبل تركيب المستمع
        else queueMicrotask(() => wrap.dispatchEvent(new CustomEvent('ap-media-dead')));
        return { el: wrap, destroy: () => {} };
    }

    const canvas = document.createElement('canvas');
    Object.assign(canvas.style, { width: '100%', display: 'block' });
    wrap.appendChild(canvas);

    const video = document.createElement('video');
    video.muted = true;
    video.loop = true;
    video.playsInline = true;
    video.crossOrigin = 'anonymous';
    video.preload = 'auto';
    video.src = popup.videoUrl;

    let settled = false;
    let glRenderer = null;
    const onTimeUpdate = () => { if (video.currentTime >= 8) video.currentTime = 0; };
    const onVisibility = () => { if (document.hidden) video.pause(); else video.play().catch(() => {}); };
    const teardown = () => {
        video.removeEventListener('timeupdate', onTimeUpdate);
        document.removeEventListener('visibilitychange', onVisibility);
        glRenderer?.stop();
        try { video.pause(); } catch (_) {}
        video.removeAttribute('src');
        try { video.load(); } catch (_) {}
    };
    // 🛡️ طلب صريح: "media fails to load → compact text card" — تعذّر WebGL لفيديو مكدَّس تحديداً
    // يعني القناع الرمادي سيظهر مكشوفاً لو عُرض الفيديو الخام (لا بديل مقبول له هنا)؛ البديل
    // الوحيد صورة poster، وإن لم توجد يُعاد الأمر فارغاً للمستدعي ليسقط لبطاقة النص المدمجة
    const toStaticFallback = () => {
        if (settled) return;
        settled = true;
        teardown();
        wrap.replaceChildren();
        if (popup.videoPosterUrl) wrap.appendChild(apPosterImageEl(popup.videoPosterUrl));
        else wrap.dispatchEvent(new CustomEvent('ap-media-dead'));
    };
    video.addEventListener('timeupdate', onTimeUpdate);
    document.addEventListener('visibilitychange', onVisibility);
    video.addEventListener('error', toStaticFallback, { once: true });

    glRenderer = window.StackedAlphaVideoRenderer.createRenderer(video, canvas, toStaticFallback, 'stacked');
    if (!glRenderer) { toStaticFallback(); } else { video.play().catch(toStaticFallback); }

    return { el: wrap, destroy: () => { if (!settled) { settled = true; teardown(); } } };
}

// ✅ المدخل الرئيسي لشكل "بلا خلفية" — الوسائط تطفو فوق المشهد مباشرة بلا صندوق بطاقة، والعنوان/
// النص/الزر على المشهد المعتم نفسه (text-shadow للوضوح)؛ × بالزاوية ثابتة بصرف النظر عن الوسائط
function buildAnnouncementPopupTransparent(popup, opts) {
    opts = opts || {};
    apEnsureTransparentStyleTag();
    const hasAction = !!(popup.action && popup.action.type && popup.action.type !== 'none');
    const hasVideo = !!popup.videoUrl;
    const hasImage = !hasVideo && !!popup.imageUrl;

    const card = document.createElement('div');
    card.className = 'announcement-popup-transparent' + (hasAction ? ' announcement-popup-clickable' : '');
    Object.assign(card.style, {
        position: 'relative', width: '100%', maxWidth: '320px', boxSizing: 'border-box',
        display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
        textAlign: 'center', gap: '8px', fontFamily: '"Tajawal", system-ui, "Segoe UI", Tahoma, sans-serif',
        color: '#fff', cursor: hasAction ? 'pointer' : 'default',
        // 🛡️ طلب صريح: لا صندوق بطاقة إطلاقاً بهذا الشكل — تثبيت صريح يمنع ظهور أي حافة/ظل حتى
        // لو تسرّبت أنماط بطاقة عامة لاحقاً (راجع بلاغ إنتاج: مستطيل باهت حول الوسائط/العنوان/الزر)
        border: 'none', background: 'none', boxShadow: 'none', backdropFilter: 'none', overflow: 'visible'
    });

    if (opts.closable !== false) card.appendChild(buildAnnouncementPopupCloseBtn());

    let mediaDestroy = null;
    if (hasVideo) {
        const media = buildPopupVideoMedia(popup);
        mediaDestroy = media.destroy;
        media.el.addEventListener('ap-media-dead', () => { fillAnnouncementPopupCompactCard(card, popup, opts); });
        card.appendChild(media.el);
    } else if (hasImage) {
        if (popup.imageIsOpaque) {
            // 🛡️ طلب صريح: JPG معتم لا شفافية فيه إطلاقاً (الصيغة نفسها) — عرضه "عائماً" بلا
            // خلفية يُظهر مستطيلاً معتماً قبيحاً فوق المشهد؛ يُعرض بزوايا دائرية مُؤطَّرة بدل ذلك
            const box = document.createElement('div');
            Object.assign(box.style, {
                width: '240px', maxWidth: '68vw', aspectRatio: '4 / 5', borderRadius: '16px',
                overflow: 'hidden', lineHeight: '0', boxShadow: '0 10px 30px rgba(0,0,0,.45)'
            });
            const img = document.createElement('img');
            img.alt = ''; img.loading = 'lazy'; img.decoding = 'async';
            img.src = announcementPopupImageUrl(popup.imageUrl);
            Object.assign(img.style, { width: '100%', height: '100%', display: 'block', objectFit: 'cover' });
            img.addEventListener('error', () => { fillAnnouncementPopupCompactCard(card, popup, opts); }, { once: true });
            box.appendChild(img);
            card.appendChild(box);
        } else {
            const mediaWrap = document.createElement('div');
            Object.assign(mediaWrap.style, {
                position: 'relative',
                border: 'none', background: 'none', boxShadow: 'none', backdropFilter: 'none', overflow: 'visible'
            });
            const glow = document.createElement('div');
            Object.assign(glow.style, {
                position: 'absolute', inset: '-40px', zIndex: '-1', borderRadius: '50%',
                background: 'radial-gradient(circle, rgba(236,72,153,.45), transparent 65%)'
            });
            mediaWrap.appendChild(glow);
            const img = document.createElement('img');
            img.alt = ''; img.loading = 'lazy'; img.decoding = 'async';
            img.src = announcementPopupImageUrl(popup.imageUrl);
            Object.assign(img.style, {
                width: '220px', maxWidth: '64vw', display: 'block',
                filter: 'drop-shadow(0 18px 30px rgba(168,85,247,.55))'
            });
            if (announcementPopupAnimOK()) img.style.animation = 'apFloat 3s ease-in-out infinite';
            img.addEventListener('error', () => { fillAnnouncementPopupCompactCard(card, popup, opts); }, { once: true });
            mediaWrap.appendChild(img);
            card.appendChild(mediaWrap);
        }
    }

    if (popup.title) {
        const title = document.createElement('p');
        title.textContent = popup.title;
        Object.assign(title.style, {
            margin: '4px 0 0', fontWeight: '900', fontSize: '22px', fontFamily: 'inherit',
            color: '#fff', textShadow: '0 2px 12px rgba(0,0,0,.6)'
        });
        card.appendChild(title);
    }
    if (popup.text) {
        const text = document.createElement('p');
        text.textContent = popup.text;
        Object.assign(text.style, { margin: '0', fontSize: '13.5px', color: '#f3e8ff', textShadow: '0 1px 8px rgba(0,0,0,.7)' });
        card.appendChild(text);
    }
    if (hasAction) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.setAttribute('data-role', 'announcement-popup-cta');
        btn.textContent = popup.buttonLabel || 'اذهب';
        Object.assign(btn.style, {
            marginTop: '4px', border: 'none', borderRadius: '999px', padding: '12px 36px',
            fontWeight: '800', fontSize: '15px', color: '#fff', cursor: 'pointer',
            background: 'linear-gradient(90deg,#ec4899,#a855f7)', boxShadow: '0 8px 24px rgba(236,72,153,.5)'
        });
        card.appendChild(btn);
    }

    // ✅ يُستدعى من closeAnnouncementPopup قبل الإزالة من الـDOM — يوقف الفيديو/WebGL ويحرّر
    // GPU فوراً، لا انتظار garbage collection (راجع teardown بـbuildPopupVideoMedia)
    card._apDestroy = mediaDestroy;
    return card;
}

if (typeof window !== 'undefined') {
    window.AnnouncementPopupRender = { imageUrl: announcementPopupImageUrl, buildCard: buildAnnouncementPopupCard };
}
