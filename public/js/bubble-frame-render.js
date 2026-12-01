// ✅ feat/bubble-frames + fix/shop-bubble-frame-preview: دالة واحدة تطبّق إطار صورة
// (border-image 9-slice) + زخرفة زاوية فوق أي عنصر — مشتركة بكل سياق يُعرض فيه
// CosmeticItem.frame/ornament فعلياً: دردشة الغرفة والدردشة العامة (app.js)، متجر الفقاعات
// بالملف الشخصي/الإعدادات (app.js أيضاً — نفس الدالة بالضبط، لا نسخة ثانية)، قائمة الفقاعات
// بلوحة التحكم ومعاينتها الحيّة (admin.js/bubble-frame-preview.js). ملف خارجي مستقل (لا
// مضمَّن داخل أي من الثلاثة) كي تصل كل الصفحات الثلاث لنسخة واحدة فعلياً بدل تكرار نفس
// المنطق. أنماط العنصر الزخرفي كلها inline هنا عمداً (لا تعتمد على .room-chat-bubble-ornament
// بـinput.css) — لوحة التحكم لا تُحمِّل dist/style.css إطلاقاً، فتبقى الدالة صالحة بأي صفحة
function applyBubbleFrameStyle(el, cfg) {
    const f = cfg && cfg.frame;
    if (!f || !f.url) return;
    el.style.position = 'relative';
    el.style.background = 'transparent';
    el.style.borderStyle = 'solid';
    el.style.borderWidth = '0';
    el.style.borderImageSource = `url(${f.url})`;
    const s = f.slice || {};
    const sTop = s.top ?? 50, sRight = s.right ?? 50, sBottom = s.bottom ?? 50, sLeft = s.left ?? 50;
    el.style.borderImageSlice = `${sTop} ${sRight} ${sBottom} ${sLeft} fill`;
    // ✅ feat/chat-bubble-layout: بروز صورة الإطار خارج الصندوق (قرون/أجنحة/توهّج يتجاوز حافة
    // الفقاعة عمداً) — border-image-outset وحده لا يُغيّر مساحة التخطيط الفعلية (طلاء بصري فقط
    // كـbox-shadow)، فهامش مساوٍ بكل جهة هنا إلزامي كي يحجز نفس المساحة فعلياً ولا تتداخل
    // الزخرفة البارزة مع العنصر المجاور (رسالة أخرى، سطر الاسم فوقها) بصرياً
    const fo = f.outset;
    if (fo) {
        const oTop = fo.top ?? 0, oRight = fo.right ?? 0, oBottom = fo.bottom ?? 0, oLeft = fo.left ?? 0;
        el.style.borderImageOutset = `${oTop}px ${oRight}px ${oBottom}px ${oLeft}px`;
        el.style.margin = `${oTop}px ${oRight}px ${oBottom}px ${oLeft}px`;
    } else {
        el.style.borderImageOutset = '0';
    }
    el.style.borderImageRepeat = 'stretch';
    el.style.boxSizing = 'border-box';
    // ✅ feat/bubble-frames-v2: scale (حاضر = رقم فعلي، لا null) هو مفتاح التبديل الوحيد —
    // مقاس حدّ مستقل لكل جهة (شريحتها × scale، px حقيقية لا نسبة borderWidth موحَّدة واحدة)
    // + حشو مستقل لكل جهة + حدّ أدنى للعرض، يدعم تصاميم إطارات غير متماثلة (تنين/قطة/جليد).
    // غياب scale التام (فقاعات ما قبل v2) يبقيها على مسارها الأصلى الموحَّد بلا أي تغيير
    if (f.scale !== undefined && f.scale !== null) {
        const bw = (v) => `${(v * f.scale).toFixed(2)}px`;
        el.style.borderImageWidth = `${bw(sTop)} ${bw(sRight)} ${bw(sBottom)} ${bw(sLeft)}`;
        const p = f.pad || {};
        el.style.padding = `${p.top ?? 0}px ${p.right ?? 0}px ${p.bottom ?? 0}px ${p.left ?? 0}px`;
        el.style.minWidth = f.minWidth ? `${f.minWidth}px` : '';
    } else {
        el.style.borderImageWidth = `${f.borderWidth ?? 18}px`;
        el.style.padding = `${f.padY ?? 9}px ${f.padX ?? 16}px`;
    }
    if (f.textColor) el.style.color = f.textColor;
    if (cfg.reserveTop) el.style.marginTop = `${cfg.reserveTop}px`;

    const o = cfg.ornament;
    if (o && o.url) {
        const img = document.createElement('img');
        img.className = 'room-chat-bubble-ornament';
        img.src = o.url;
        img.alt = '';
        img.setAttribute('aria-hidden', 'true');
        img.loading = 'lazy';
        img.decoding = 'async';
        img.style.position = 'absolute';
        img.style.pointerEvents = 'none';
        img.style.objectFit = 'contain';
        img.style.width = `${o.width ?? 38}px`;
        img.style.height = `${o.height ?? 26}px`;
        img.style.top = '0px';
        if (o.anchor === 'top-end') img.style.insetInlineEnd = '0px';
        else img.style.insetInlineStart = '0px';
        img.style.transform = `translate(${o.offsetX ?? 0}px, ${o.offsetY ?? 0}px)`;
        el.appendChild(img);
    }
}

// ✅ feat/chat-bubble-layout: شارة مستوى المرسل المشتركة — "Lv7" لا رقماً مجرَّداً (بند 2
// بالمواصفات)، نفس الدالة لدردشة الغرفة والعامة معاً بدل نسختين مكرَّرتين كانتا شبه متطابقتين
function chatLevelBadgeHTML(level) {
    const lvl = Number(level) || 1;
    return `<span class="room-chat-msg-lvb ${lvl >= 20 ? 'hi' : ''}">Lv${lvl}</span>`;
}

// ✅ نفس نمط login.js — يتيح اختبار chatLevelBadgeHTML مباشرة بـJest (Node) بلا أي أثر
// بالمتصفح (module غير معرَّفة هناك إطلاقاً، فهذا الشرط لا يُنفَّذ قط خارج Node)
if (typeof module !== 'undefined' && module.exports) {
    module.exports = { chatLevelBadgeHTML };
}
