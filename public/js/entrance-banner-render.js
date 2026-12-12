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

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        ENTRANCE_STYLES,
        entranceTierClass,
        renderEntranceBannerInnerHTML,
        entranceParticlesLayerHTML,
        entranceRoyalEffectHTML
    };
}
