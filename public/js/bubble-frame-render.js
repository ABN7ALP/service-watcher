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
    el.style.borderImageSlice = `${s.top ?? 50} ${s.right ?? 50} ${s.bottom ?? 50} ${s.left ?? 50} fill`;
    el.style.borderImageWidth = `${f.borderWidth ?? 18}px`;
    el.style.borderImageOutset = '0';
    el.style.borderImageRepeat = 'stretch';
    el.style.padding = `${f.padY ?? 9}px ${f.padX ?? 16}px`;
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
