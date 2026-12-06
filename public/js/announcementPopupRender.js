// ملف: public/js/announcementPopupRender.js
// ✅ feat/announcement-popups — مراجعة PR #175 (جولة 3): دالة واحدة تبني بطاقة نافذة الإعلان
// كعناصر DOM حقيقية بأنماط inline كاملة — نفس نمط bubble-frame-render.js بالضبط. ملف خارجي
// مستقل (لا مضمَّن داخل app.js أو admin.js) كي تصل الصفحتان لنسخة واحدة فعلياً: التطبيق
// الرئيسي (app.js، يُحمِّل dist/style.css) ومعاينة لوحة التحكم الحيّة (admin.js، لا يُحمِّل
// dist/style.css إطلاقاً) — الاعتماد على أنماط inline وحدها يضمن تطابق المعاينة مع الحقيقة
// 100% بغضّ النظر عن أي CSS مبني محمَّل بالصفحة

// ✅ رابط Cloudinary حقيقي (يحوي /upload/) يُحوَّل بـf_auto,q_auto,w_720 — نفس نمط giftImg
// بـapp.js بالضبط. أي رابط آخر (blob: محلي من معاينة رفع ملف، أو غير Cloudinary) يُترَك كما هو
function announcementPopupImageUrl(url) {
    if (typeof url !== 'string' || !url) return url;
    const marker = '/upload/';
    const idx = url.indexOf(marker);
    if (idx === -1) return url;
    return url.slice(0, idx + marker.length) + 'f_auto,q_auto,w_720/' + url.slice(idx + marker.length);
}

// 🛡️ طلب صريح (مراجعة PR #175 — بند 1): فشل تحميل الصورة الفعلي (رابط Cloudinary ميت أو رفع
// فاشل) يجب ألا يُظهر صندوقاً فارغاً أو أيقونة صورة مكسورة إطلاقاً — يُزال عنصر الصورة بالكامل
// وتتراجع البطاقة لنفس تخطيط "بلا صورة" المدمج فوراً
function buildAnnouncementPopupCard(popup, opts) {
    opts = opts || {};
    const hasImage = !!popup.imageUrl;
    const hasAction = !!(popup.action && popup.action.type && popup.action.type !== 'none');

    const card = document.createElement('div');
    card.className = 'announcement-popup-card'
        + (hasImage ? '' : ' announcement-popup-card-compact')
        + (hasAction ? ' announcement-popup-clickable' : '');
    Object.assign(card.style, {
        position: 'relative', width: '100%', maxWidth: '320px', boxSizing: 'border-box',
        background: '#1c1233', border: '1px solid #3a2b5e', borderRadius: '18px',
        fontFamily: '"Tajawal", system-ui, "Segoe UI", Tahoma, sans-serif', color: '#f3edff',
        cursor: hasAction ? 'pointer' : 'default'
    });

    // 🛡️ زر الإغلاق — داخل البطاقة بالكامل (8px هامش، مربع لمس 32px، دائرة داكنة فوق أي صورة)،
    // لا يُقطَع أبداً مهما كان التخطيط (راجع مراجعة PR #175 — بند 2: كان خارج صندوق البطاقة
    // المقصوص بـoverflow:hidden سابقاً فيُقطَع نصفه)
    if (opts.closable !== false) {
        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'announcement-popup-close-btn';
        closeBtn.setAttribute('data-role', 'announcement-popup-close');
        closeBtn.textContent = '×';
        Object.assign(closeBtn.style, {
            position: 'absolute', top: '8px', insetInlineEnd: '8px', width: '32px', height: '32px',
            borderRadius: '50%', border: 'none', background: 'rgba(0,0,0,.65)', color: '#f3edff',
            fontSize: '18px', lineHeight: '1', cursor: 'pointer', zIndex: '2',
            display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '0'
        });
        card.appendChild(closeBtn);
    }

    let imageWrap = null;
    if (hasImage) {
        imageWrap = document.createElement('div');
        imageWrap.className = 'announcement-popup-image-wrap';
        Object.assign(imageWrap.style, { aspectRatio: '4 / 5', overflow: 'hidden', lineHeight: '0', borderRadius: '18px 18px 0 0' });
        const img = document.createElement('img');
        img.className = 'announcement-popup-image';
        img.src = announcementPopupImageUrl(popup.imageUrl);
        img.alt = '';
        img.loading = 'lazy';
        img.decoding = 'async';
        Object.assign(img.style, { width: '100%', height: '100%', display: 'block', objectFit: 'cover' });
        img.addEventListener('error', () => {
            imageWrap.remove();
            card.classList.add('announcement-popup-card-compact');
            body.style.paddingTop = '22px';
        }, { once: true });
        imageWrap.appendChild(img);
        card.appendChild(imageWrap);
    }

    const body = document.createElement('div');
    body.className = 'announcement-popup-body';
    Object.assign(body.style, { padding: hasImage ? '14px' : '22px 14px 14px' });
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
            borderRadius: '10px', font: '800 14px "Tajawal", inherit', color: '#2b1600',
            background: 'linear-gradient(#fbbf24, #f59e0b)', cursor: 'pointer'
        });
        body.appendChild(btn);
    }
    card.appendChild(body);
    return card;
}

if (typeof window !== 'undefined') {
    window.AnnouncementPopupRender = { imageUrl: announcementPopupImageUrl, buildCard: buildAnnouncementPopupCard };
}
