// ✅ خارج <script> مضمَّنة عمداً — CSP الحقيقية تمنع أي سكربت مضمَّن صراحة (راجع تعليق مماثل
// بـbubble-frame-preview.js)

// 🛡️ feat/entrance-styles: نفس بنية playNextRoomEntranceToast/gfxShowRoyalEntranceEffect
// بـapp.js بالضبط (نفس entranceTierClass/renderEntranceBannerInnerHTML/entranceParticlesLayerHTML/
// entranceRoyalEffectHTML المشتركة) — بيانات تجريبية ثابتة هنا بدل سوكيت حقيقي، كي يرى الأدمن
// بالضبط ما سيراه أي مستخدم فعلياً بالغرفة لنفس النمط المختار
(function () {
    document.getElementById('epSeats').innerHTML = Array(5).fill('<i class="ep-seat"></i>').join('');

    const DEMO_NAME = 'نجمة_الليل';
    const DEMO_PARTNER = 'أمير_القلب';
    function demoData(style) {
        if (style === 'cp') return { level: null, clubTier: null, nameOverride: `<bdi>${DEMO_NAME}</bdi> و <bdi>${DEMO_PARTNER}</bdi>`, subtitle: 'دخلا الغرفة', mark: null };
        if (style === 'club') return { level: null, clubTier: 'gold', nameOverride: null, subtitle: 'دخل الغرفة', mark: '✦' };
        return { level: style === 'royal' ? 40 : style === 'gold' ? 24 : style === 'silver' ? 15 : style === 'bronze' ? 8 : 3, clubTier: null, nameOverride: null, subtitle: 'دخل الغرفة', mark: null };
    }

    // ✅ مراجعة الأدمن ("الدخوليات صورة لا CSS مسطَّح"، ثم "الصورة الرمزية داخل الحلقة"): cfg.frame
    // (أُدخِلت بلوحة التحكم أو مُختارة بالملف) تُطبَّق بنفس applyEntranceFrameStyle/
    // applyBubbleFrameStyle المشتركتين — طابقاً تماماً لما سيراه المستخدم بالغرفة الحقيقية
    // (نفس الدالتين بالضبط، لا تقريب يدوي)
    window.epApplyLive = function (cfg) {
        const style = (cfg && cfg.style) || 'basic';
        const frame = cfg && cfg.frame;
        const ornament = cfg && cfg.ornament;
        const slot = document.getElementById('epSlot');
        const flyLayer = document.getElementById('epFlyLayer');
        slot.innerHTML = '';
        flyLayer.innerHTML = '';

        const d = demoData(style);
        const wrap = document.createElement('div');
        wrap.className = 'room-entrance-toast-wrap';
        wrap.innerHTML = `
            <div class="room-entrance-toast ${entranceTierClass(style, d.clubTier)}">
                ${renderEntranceBannerInnerHTML({
                    style,
                    avatarHtml: `<span class="avatar ava-init" style="--size:100%;--avi-bg:#7c3aed"><span class="avatar__initial">${DEMO_NAME[0]}</span></span>`,
                    usernameSafe: d.nameOverride ? '' : DEMO_NAME,
                    nameOverrideHtml: d.nameOverride,
                    levelLabel: d.level ? `Lv${d.level}` : (d.clubTier ? 'ذهبي' : ''),
                    subtitleHtml: d.subtitle,
                    markHtml: d.mark ? `<b class="room-entrance-toast-mark">${d.mark}</b> ` : ''
                })}
            </div>
            ${entranceParticlesLayerHTML(style)}
        `;
        if (frame && frame.url) {
            const toastEl = wrap.querySelector('.room-entrance-toast');
            const usedRing = applyEntranceFrameStyle(toastEl, wrap.querySelector('.entrance-banner-av'), wrap.querySelector('.entrance-banner-body'), frame);
            if (!usedRing) {
                applyBubbleFrameStyle(toastEl, { frame, ornament });
                toastEl.style.boxShadow = 'none';
            }
        }
        slot.appendChild(wrap);

        if (style === 'royal') {
            const seats = document.getElementById('epSeats');
            const rect = seats.getBoundingClientRect();
            const parentRect = flyLayer.getBoundingClientRect();
            const effectWrap = document.createElement('div');
            effectWrap.className = 'entrance-royal-effect-wrap';
            effectWrap.style.left = `${Math.round(rect.left - parentRect.left + rect.width / 2)}px`;
            effectWrap.style.top = `${Math.round(rect.top - parentRect.top + rect.height / 2)}px`;
            effectWrap.innerHTML = entranceRoyalEffectHTML();
            flyLayer.appendChild(effectWrap);
        }
    };

    window.epApplyLive({ style: 'gold' });
})();
