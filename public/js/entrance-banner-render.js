// ✅ خارج <script> مضمَّنة عمداً — CSP الحقيقية تمنع أي سكربت مضمَّن صراحة (راجع تعليق مماثل
// بـbubble-frame-preview.js)

// 🛡️ feat/entrance-styles: مُصيِّر إعلان الدخول المشترك — نفس نمط bubble-frame-render.js
// (applyBubbleFrameStyle/chatLevelBadgeHTML) بالضبط: دالة واحدة يستخدمها app.js (الغرفة الحقيقية،
// #gift-stage-join-slot) ولوحة التحكم (entrance-style-preview.html، معاينة حيّة بنفس الأصناف)
// معاً، لا نسخة ثانية مكرَّرة. avatarHtml/usernameSafe/subtitleHtml تصل مُفلترة (escapeHtml) من
// المستدعي — هذا الملف لا يُفلتر نصاً أبداً (ليس حد الثقة)، فقط يُركِّب البنية والأصناف
const ENTRANCE_STYLES = ['basic', 'bronze', 'silver', 'gold', 'club', 'cp', 'royal'];

// ✅ صنف الحاوية الخارجية (.room-entrance-toast) — نادي المعجبين فقط يحتاج طبقة ثانية
// (club-tier-gold/platinum/legend) فوق style-club كي يتبع لون الشريط مستوى النادي فعلياً
function entranceTierClass(style, clubTier) {
    const st = ENTRANCE_STYLES.includes(style) ? style : 'basic';
    if (st === 'club' && ['gold', 'platinum', 'legend'].includes(clubTier)) {
        return `style-club club-tier-${clubTier}`;
    }
    return `style-${st}`;
}

function entranceSparkHTML(count, sparkClass) {
    let html = '';
    for (let i = 0; i < count; i++) {
        const size = (3 + Math.random() * 4).toFixed(1);
        const right = Math.round(4 + Math.random() * 80);
        const delay = (0.3 + Math.random() * 1.6).toFixed(2);
        html += `<i class="entrance-spark ${sparkClass}" style="width:${size}px;height:${size}px;right:${right}%;animation-delay:${delay}s"></i>`;
    }
    return html;
}

function entranceHeartsHTML(count) {
    let html = '';
    for (let i = 0; i < count; i++) {
        const right = Math.round(4 + Math.random() * 80);
        const delay = (0.3 + i * 0.18).toFixed(2);
        html += `<span class="entrance-heart" style="right:${right}%;animation-delay:${delay}s">💗</span>`;
    }
    return html;
}

// ✅ أجنحة ملكية — نفس مسار SVG بالنموذج المعتمد (استوديو الدخوليات) بالضبط
const ENTRANCE_WING_SVG = '<svg class="entrance-wing-svg" viewBox="0 0 60 50" aria-hidden="true"><path d="M58 25C44 6 20 2 2 8c12 2 20 6 26 11C14 16 6 18 0 24c12-1 22 1 30 5-10 0-18 3-24 9 14-4 28-4 52-13z"/></svg>';

function entranceParticlesHTML(style) {
    if (style === 'silver') return entranceSparkHTML(10, 'spark-silver');
    if (style === 'gold' || style === 'royal') return entranceSparkHTML(14, 'spark-gold');
    if (style === 'club') return entranceSparkHTML(10, 'spark-club');
    if (style === 'cp') return entranceHeartsHTML(8);
    return '';
}

// ✅ محتوى .room-entrance-toast الداخلي فقط — الصنف الخارجي عبر entranceTierClass أعلاه، والإطار
// المصوَّر (إن وُجد) عبر applyBubbleFrameStyle المشتركة (bubble-frame-render.js) من المستدعي —
// هذا الملف لا يلمس border-image/padding إطلاقاً، فقط البنية النصية/الجزيئات.
// avatarHtml/usernameSafe/subtitleHtml/markHtml/nameOverrideHtml جميعها HTML جاهزة (مُفلترة
// مسبقاً من المستدعي). nameOverrideHtml يستبدل سطر <bdi>الاسم</bdi>+الشارة بالكامل — الكابل فقط
// (اسمان معزولان كل بـ<bdi> مستقلة، لا شارة مستوى) يستخدمه؛ غيابه يبقي السطر الافتراضي كما هو
function renderEntranceBannerInnerHTML({ style, avatarHtml, usernameSafe, levelLabel, nameOverrideHtml, subtitleHtml, markHtml }) {
    const st = ENTRANCE_STYLES.includes(style) ? style : 'basic';
    const wing = st === 'royal'
        ? `<span class="entrance-wing entrance-wing-start">${ENTRANCE_WING_SVG}</span><span class="entrance-crown" aria-hidden="true">👑</span>`
        : '';
    const nameRow = nameOverrideHtml || `<bdi>${usernameSafe || ''}</bdi>${levelLabel ? `<span class="entrance-banner-lv" dir="ltr">${levelLabel}</span>` : ''}`;
    return `
        ${wing}
        <span class="entrance-banner-av">${avatarHtml || ''}</span>
        <span class="entrance-banner-body">
            <span class="entrance-banner-name">${nameRow}</span>
            <small>${markHtml || ''}${subtitleHtml || ''}</small>
        </span>
    `;
}

// ✅ طبقة الجزيئات (شرر/قلوب) — عنصر شقيق لـ.room-entrance-toast نفسها لا طفل بداخلها (تماماً
// كـ.fx بالنموذج المعتمَد لا .bn) كي لا يقصّها overflow:hidden الخاص بشكل الحبّة المستديرة
function entranceParticlesLayerHTML(style) {
    const particles = entranceParticlesHTML(style);
    return particles ? `<span class="entrance-banner-particles" aria-hidden="true">${particles}</span>` : '';
}

// ✅ هالة ذهبية + أشعة دوّارة فوق المقاعد (3 ثوانٍ) — ملكي فقط، تُلحَق بـ#gift-stage-fly-layer
// (ضمن #gift-fx-ui الثابت pointer-events:none أصلاً — راجع getGiftStageOverlay بـapp.js)
function entranceRoyalEffectHTML() {
    return '<div class="entrance-royal-rays" aria-hidden="true"></div><div class="entrance-royal-halo" aria-hidden="true"></div>';
}

// 🛡️ feat/entrance-styles (مراجعة ثانية: "حقول الفقاعة وحدها لا تضع الصورة الرمزية داخل الحلقة"):
// مسار إطار مخصَّص لإعلان الدخول — بخلاف applyBubbleFrameStyle العام (تمدّد رأسي + أفقي معاً
// بشريحة 4 جهات)، هذا ارتفاع ثابت بلا تمدّد رأسي إطلاقاً (slice top/bottom=0 صراحة) + قصّ أفقي
// فقط من slice.right/left، والصورة الرمزية دائرة مطلقة الموضع داخل رسمة الحلقة (لا طفل flex
// عادي). يُستدعى فقط حين frame.heightPx وframe.avatar كلاهما حاضران معاً (مفتاح التبديل)؛ غيابهما
// يُبقي المستدعي على مساره العام (applyBubbleFrameStyle) أو الاحتياط اللوني (entranceTierClass)
// بلا أي تغيير. toastEl يجب أن يحوي avatarWrapEl (.entrance-banner-av) وbodyEl (.entrance-banner-body)
// كأبناء مباشرين فعلاً (نفس بنية renderEntranceBannerInnerHTML أعلاه بالضبط)
function applyEntranceFrameStyle(toastEl, avatarWrapEl, bodyEl, frame) {
    if (!frame || !frame.url || !frame.heightPx || !frame.avatar) return false;
    const scale = frame.scale || 1;
    const sliceRight = frame.slice?.right ?? 0;
    const sliceLeft = frame.slice?.left ?? 0;

    toastEl.style.position = 'relative';
    toastEl.style.height = `${frame.heightPx}px`;
    toastEl.style.background = 'transparent';
    toastEl.style.boxShadow = 'none';
    toastEl.style.borderStyle = 'solid';
    toastEl.style.borderWidth = '0';
    toastEl.style.borderImageSource = `url(${frame.url})`;
    toastEl.style.borderImageSlice = `0 ${sliceRight} 0 ${sliceLeft} fill`;
    toastEl.style.borderImageWidth = `0 ${(sliceRight * scale).toFixed(2)}px 0 ${(sliceLeft * scale).toFixed(2)}px`;
    toastEl.style.borderImageRepeat = 'stretch';
    toastEl.style.boxSizing = 'border-box';
    toastEl.style.minWidth = frame.minWidth ? `${frame.minWidth}px` : '';
    toastEl.style.padding = '0';
    if (frame.textColor) toastEl.style.color = frame.textColor;

    // ✅ مراجعة الأدمن ("طرف الحبّة يلاصق حافة الشاشة، الحلقة مقصوصة"): نفس حيلة outset+margin
    // بـapplyBubbleFrameStyle بالضبط — أي بروز لرسمة الإطار (كالحلقة/زخرفة تتجاوز صندوق التقطيع
    // عمداً) يُترجَم لهامش حقيقي يحجز مساحته فعلياً، فتبقى الحبّة الكاملة (بروزها مُضمَّناً) على
    // بُعد 8px من حافة الشاشة (.gift-stage-join-slot) بدل أن تُقَصّ عندها أو عند حدود الصندوق نفسه
    const fo = frame.outset;
    if (fo) {
        const oTop = fo.top ?? 0, oRight = fo.right ?? 0, oBottom = fo.bottom ?? 0, oLeft = fo.left ?? 0;
        toastEl.style.borderImageOutset = `${oTop}px ${oRight}px ${oBottom}px ${oLeft}px`;
        toastEl.style.margin = `${oTop}px ${oRight}px ${oBottom}px ${oLeft}px`;
        toastEl.style.overflow = 'visible';
    } else {
        toastEl.style.borderImageOutset = '0';
        toastEl.style.margin = '0';
        toastEl.style.overflow = '';
    }

    const av = frame.avatar;
    avatarWrapEl.style.position = 'absolute';
    avatarWrapEl.style.border = 'none';
    avatarWrapEl.style.width = `${av.sizePx}px`;
    avatarWrapEl.style.height = `${av.sizePx}px`;
    avatarWrapEl.style.right = `${(av.centerRightPx - av.sizePx / 2).toFixed(2)}px`;
    avatarWrapEl.style.top = `${(av.centerTopPx - av.sizePx / 2).toFixed(2)}px`;

    bodyEl.style.paddingRight = `${frame.textPadRight ?? 0}px`;
    bodyEl.style.paddingLeft = `${frame.textPadLeft ?? 0}px`;
    bodyEl.style.maxWidth = 'none';
    return true;
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        ENTRANCE_STYLES,
        entranceTierClass,
        renderEntranceBannerInnerHTML,
        entranceParticlesLayerHTML,
        entranceRoyalEffectHTML,
        applyEntranceFrameStyle
    };
}
