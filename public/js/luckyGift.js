// ملف: luckyGift.js
// ✅ feat/lucky-gifts: طبقة عرض مستقلة (نفس نمط bubble-frame-render.js/entrance-banner-render.js
// المجاورين — دوال عرض خالصة على window، بلا أي اعتماد على socket/DOM غرفة محدَّدة وقت التحميل؛
// app.js يستدعيها ويربط socket.on بنفسه). مسؤوليتها: شيت إرسال هدية الحظ + شيت القواعد + تدرّج
// المؤثرات الأربعة بالمواصفة (×0 / ×1-5 / ×10 / ×50-100 / ×500+) + صوت WebAudio مُصنَّع (بلا أي
// ملف صوتي) يحترم الكتم وبادرة المستخدم (لا يُشغَّل إلا من داخل معالج click فعلي)
(function () {
    'use strict';

    const MUTE_KEY = 'luckyGiftSoundMuted';
    function isMuted() { return localStorage.getItem(MUTE_KEY) === '1'; }
    function setMuted(v) { localStorage.setItem(MUTE_KEY, v ? '1' : '0'); }

    // ✅ WebAudio بحت — لا ملف صوتي، يُصنَّع عند الطلب فقط من داخل بادرة مستخدم حقيقية (نقرة
    // زر الإرسال)، يحترم الكتم. نغمة تتدرّج حدّتها/مدّتها مع حجم الربح (المضاعف المدفوع فعلياً)
    let sharedAudioCtx = null;
    function playLuckySound(paidMultiplier) {
        if (isMuted()) return;
        try {
            const AudioCtx = window.AudioContext || window.webkitAudioContext;
            if (!AudioCtx) return;
            if (!sharedAudioCtx) sharedAudioCtx = new AudioCtx();
            const ctx = sharedAudioCtx;
            if (ctx.state === 'suspended') ctx.resume();
            const now = ctx.currentTime;
            const tiers = paidMultiplier >= 500 ? [660, 880, 1100, 1320]
                : paidMultiplier >= 50 ? [523, 659, 784]
                : paidMultiplier >= 10 ? [440, 554]
                : paidMultiplier >= 1 ? [392]
                : [220];
            tiers.forEach((freq, i) => {
                const osc = ctx.createOscillator();
                const gain = ctx.createGain();
                osc.type = 'triangle';
                osc.frequency.value = freq;
                const t0 = now + i * 0.09;
                gain.gain.setValueAtTime(0.0001, t0);
                gain.gain.exponentialRampToValueAtTime(0.18, t0 + 0.02);
                gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.35);
                osc.connect(gain).connect(ctx.destination);
                osc.start(t0);
                osc.stop(t0 + 0.4);
            });
        } catch (e) { /* أي فشل بالصوت لا يجب أن يُسقِط تجربة الإرسال إطلاقاً */ }
    }

    function escapeHtml(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }

    function bannerHTML(tier, maxMultiplier) {
        return `
            <div class="lucky-gift-banner" data-tier="${escapeHtml(tier)}">
                <span class="lucky-gift-banner-text">🍀 هدية حظ — اربح حتى <bdi dir="ltr">×${maxMultiplier}</bdi></span>
                <button type="button" class="lucky-gift-rules-link" data-lucky-rules="${escapeHtml(tier)}">القواعد</button>
                <button type="button" class="lucky-gift-mute-btn" data-lucky-mute title="كتم صوت المؤثرات">
                    <i class="fas fa-${isMuted() ? 'volume-mute' : 'volume-up'}"></i>
                </button>
            </div>
        `;
    }

    function wireBannerControls(root) {
        root.querySelectorAll('[data-lucky-rules]').forEach(btn => {
            btn.addEventListener('click', (e) => { e.stopPropagation(); openRulesSheet(btn.dataset.luckyRules); });
        });
        root.querySelectorAll('[data-lucky-mute]').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                setMuted(!isMuted());
                btn.innerHTML = `<i class="fas fa-${isMuted() ? 'volume-mute' : 'volume-up'}"></i>`;
            });
        });
    }

    // ✅ طلب Google: الاحتمالات معلَنة قريباً جداً من نقطة الشراء، بضغطة واحدة فقط بعد التحديد
    async function openRulesSheet(tier) {
        const existing = document.getElementById('lucky-gift-rules-sheet');
        if (existing) existing.remove();
        const wrap = document.createElement('div');
        wrap.id = 'lucky-gift-rules-sheet';
        wrap.className = 'lucky-gift-rules-overlay';
        wrap.innerHTML = `
            <div class="lucky-gift-rules-card">
                <button type="button" class="lucky-gift-rules-close" aria-label="إغلاق">&times;</button>
                <h3>نسب وردة الحظ 🍀</h3>
                <div class="lucky-gift-rules-body">
                    <div class="lucky-gift-rules-loading"><i class="fas fa-spinner fa-spin"></i></div>
                </div>
            </div>
        `;
        document.body.appendChild(wrap);
        wrap.addEventListener('click', (e) => { if (e.target === wrap) wrap.remove(); });
        wrap.querySelector('.lucky-gift-rules-close').addEventListener('click', () => wrap.remove());

        try {
            const token = localStorage.getItem('token');
            const res = await fetch(`/api/gifts/lucky/rules/${encodeURIComponent(tier)}`, { headers: { Authorization: `Bearer ${token}` } });
            const json = await res.json();
            if (!res.ok || json.status !== 'success') throw new Error(json.message || 'فشل التحميل');
            const { odds, perWinCap, dailyWinCap, hostPct } = json.data;
            wrap.querySelector('.lucky-gift-rules-body').innerHTML = `
                <p>كل إرسال: ${Math.round(hostPct * 100)}٪ ألماس للمضيف دائماً، ولك فرصة ربح كوينز بالمضاعفات التالية.
                أقصى ربح في المرة ${perWinCap.toLocaleString('en-US')}، وفي اليوم ${dailyWinCap.toLocaleString('en-US')}.
                الكوينز الرابحة تُصرف هدايا ولا تُسحب نقداً.</p>
                <table class="lucky-gift-rules-table"><tbody>
                    ${odds.map(o => `<tr><td dir="ltr">×${o.multiplier}</td><td>${o.probability}٪</td></tr>`).join('')}
                </tbody></table>
                <p class="lucky-gift-rules-note">للبالغين 18+ فقط.</p>
            `;
        } catch (e) {
            wrap.querySelector('.lucky-gift-rules-body').innerHTML = `<p class="lucky-gift-rules-error">تعذّر تحميل القواعد الآن</p>`;
        }
    }

    // ✅ ×1-×5: عملات تطير فعلياً نحو زر الهدايا (الهدف المفتوح إن وُجد، وإلا أيقونة الرصيد
    // بالهيدر — تعمل حتى لو كان الشيت مغلقاً تماماً كما طُلب بمراجعة PR). fixed على مستوى
    // المستند كله (لا داخل container المُقيَّد) كي تعبر فوق أي عنصر آخر بالصفحة بحرية
    function getFxFlyTarget() {
        // 🐛 إصلاح (مراجعة PR #193 — بند A): بعد إغلاق الشيت (بند A يُغلقه دوماً الآن قبل تشغيل
        // المؤثرات)، لا #gsheet-send ولا #coins (هيدر التطبيق الرئيسي، مخفي داخل الغرفة) مرئيان
        // إطلاقاً — زر هدايا الغرفة نفسه #room-gift-icon-btn هو الهدف المرئي الصحيح بالشريط
        // السفلي حينها؛ getBoundingClientRect يُرجع صفراً لأي عنصر مخفي فنتجاوزه تلقائياً بالترتيب
        const candidates = [
            document.getElementById('gsheet-send'),
            document.getElementById('room-gift-icon-btn'),
            document.getElementById('coins')
        ];
        const target = candidates.find(el => el && (el.getBoundingClientRect().width > 0 || el.getBoundingClientRect().height > 0));
        if (!target) return null;
        const r = target.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) return null;
        return {
            targetX: r.left + r.width / 2, targetY: r.top + r.height / 2,
            startX: window.innerWidth / 2, startY: window.innerHeight * 0.55
        };
    }

    function flyCoinsToTarget(count) {
        const t = getFxFlyTarget();
        if (!t) return;
        const { targetX, targetY, startX, startY } = t;
        for (let i = 0; i < count; i++) {
            const coin = document.createElement('span');
            coin.className = 'lucky-fx-coin';
            coin.textContent = '🪙';
            const jitterX = (Math.random() * 50 - 25), jitterY = (Math.random() * 30 - 15);
            coin.style.left = (startX + jitterX) + 'px';
            coin.style.top = (startY + jitterY) + 'px';
            coin.style.setProperty('--dx', (targetX - startX - jitterX) + 'px');
            coin.style.setProperty('--dy', (targetY - startY - jitterY) + 'px');
            coin.style.animationDelay = (i * 70) + 'ms';
            document.body.appendChild(coin);
            setTimeout(() => coin.remove(), 900 + i * 70);
        }
    }

    // ✅ تدرّج المؤثرات الأربعة بالمواصفة بالضبط — container ملء الشاشة فعلياً دوماً الآن
    // (#gift-fx-ui عبر getGiftStageOverlay بـapp.js، لا صندوق صغير مقيَّد — مراجعة PR #193 بند 2)
    function showResultEffect(container, result) {
        if (!container) return;
        const m = result.paidMultiplier ?? result.multiplier ?? 0;
        const win = result.winAmount || 0;
        playLuckySound(m);

        const fx = document.createElement('div');
        fx.className = 'lucky-fx-layer';
        container.appendChild(fx);
        const cleanup = () => fx.remove();

        if (m === 0) {
            fx.innerHTML = `<div class="lucky-fx-float lucky-fx-zero">حظ أوفر 🍀</div>`;
            setTimeout(cleanup, 1300);
            return;
        }
        if (m <= 5) {
            // 🛡️ مراجعة PR #193 (بند 3): النص العائم نفسه يطير نحو الهدف أيضاً (لا يبقى مركزياً فوق
            // مقعد المضيف) — نفس إحداثيات flyCoinsToTarget بالضبط كي يتحركا معاً بصرياً
            const t = getFxFlyTarget();
            const el = document.createElement('div');
            el.className = 'lucky-fx-float';
            el.innerHTML = `<bdi dir="ltr">+${win.toLocaleString('en-US')} 🪙</bdi>`;
            if (t) {
                el.style.left = t.startX + 'px';
                el.style.top = t.startY + 'px';
                el.style.setProperty('--dx', (t.targetX - t.startX) + 'px');
                el.style.setProperty('--dy', (t.targetY - t.startY) + 'px');
            } else {
                el.classList.add('lucky-fx-float-fallback');
            }
            fx.appendChild(el);
            flyCoinsToTarget(Math.min(5, Math.max(1, m)));
            setTimeout(cleanup, 1300);
            return;
        }
        if (m === 10) {
            fx.innerHTML = `<div class="lucky-fx-mid"><b dir="ltr">×10</b><span>ربحت <bdi dir="ltr">${win.toLocaleString('en-US')} 🪙</bdi></span></div>`;
            if (window.confetti) window.confetti({ particleCount: 40, spread: 55, origin: { y: 0.7 } });
            setTimeout(cleanup, 2200);
            return;
        }
        // ×50/×100/×500+: احتفال كامل — نفس التصميم، الفرق فقط بوجود شريط "كل الغرف" لـ×500+ (يُضاف من المستدعي عند jackpot)
        fx.innerHTML = `
            <div class="lucky-fx-jackpot">
                <div class="lucky-fx-jtxt">${m >= 500 ? 'الجائزة الكبرى!' : 'ربح كبير!'}</div>
                <b class="lucky-fx-jmult" dir="ltr">×${m}</b>
                <span class="lucky-fx-jwin"><bdi dir="ltr">+${win.toLocaleString('en-US')} 🪙</bdi></span>
            </div>
        `;
        if (window.confetti) {
            window.confetti({ particleCount: 140, spread: 90, origin: { y: 0.6 }, colors: ['#fcd34d', '#f59e0b', '#a855f7'] });
        }
        setTimeout(cleanup, 4200);
    }

    // 🛡️ مراجعة PR #193 (الجولة الأخيرة — بند 2): مُنشئ DOM واحد فقط (لا innerHTML/قوالب سلاسل
    // منفصلة) تشترك فيه الأسطر الثلاثة كلها — ترتيب العقد الحقيقي بالـDOM هو بالضبط: [أيقونة]
    // bdi(الاسم) " ربح " bdi(×المضاعف) " من " bdi(اسم الهدية) " " بدي(المبلغ بقوسيه كوحدة واحدة
    // معزولة). bdi+dir=ltr وحدها غير كافية بصرياً هنا (طلب صريح للمالك) — كل رقم/مضاعف لاتيني
    // يحمل .lucky-ltr-run (direction:ltr + unicode-bidi:isolate + display:inline-block صراحةً
    // بالـCSS، لا الاعتماد على سلوك bdi الضمني وحده) كي يُعامَله المتصفح كصندوق ذرّي مستقل عن
    // سياق RTL المحيط بصرياً لا منطقياً فقط. القوس المفتوح لا يسبقه أي فراغ قبل الرقم مباشرةً،
    // و"(" + الرقم + " كوينز)" كلها داخل عزل واحد (.lucky-paren-unit) كي لا يُعامَل القوس
    // كنطاق bidi منفصل عن محتواه فيظهر فراغ/انعكاس بصري زائف بينهما
    function buildLuckyResultLineFragment({ senderUsername, multiplier, giftName, winAmount }, icon) {
        const name = String(senderUsername || '');
        const safeName = name.length > 16 ? name.slice(0, 16) + '…' : name;
        const frag = document.createDocumentFragment();
        const text = (s) => frag.appendChild(document.createTextNode(s));
        const bdi = (s, ltr) => {
            const el = document.createElement('bdi');
            if (ltr) { el.dir = 'ltr'; el.classList.add('lucky-ltr-run'); }
            el.textContent = s;
            frag.appendChild(el);
            return el;
        };
        text(`${icon} `);
        bdi(safeName, false);
        text(' ربح ');
        bdi(`×${multiplier}`, true).classList.add('lucky-gift-mult');
        text(' من ');
        bdi(String(giftName || ''), false);
        text(' ');
        const parenUnit = document.createElement('bdi');
        parenUnit.className = 'lucky-paren-unit';
        parenUnit.appendChild(document.createTextNode('('));
        const amt = document.createElement('bdi');
        amt.dir = 'ltr';
        amt.className = 'lucky-ltr-run';
        amt.textContent = (winAmount || 0).toLocaleString('en-US');
        parenUnit.appendChild(amt);
        parenUnit.appendChild(document.createTextNode(' كوينز)'));
        frag.appendChild(parenUnit);
        return frag;
    }

    // ✅ سطر ذهبي بدردشة الغرفة (×10 فصاعداً) — عنصر مستقل خفيف، لا يمر عبر appendRoomChatMessage
    // (تلك تتوقّع رسالة مستخدم حقيقية بمُرسِل كامل؛ هذا إشعار نظام لا مُرسِل له)
    function appendRoomChatLuckyLine(box, payload) {
        if (!box) return;
        const el = document.createElement('div');
        el.className = 'room-chat-message lucky-gift-chat-line';
        el.appendChild(buildLuckyResultLineFragment(payload, '🍀'));
        box.appendChild(el);
        box.scrollTop = box.scrollHeight;
    }

    // ✅ بانر علوي داخل الغرفة الحالية فقط (×50/×100) — عائم بالأعلى، يختفي من تلقاء نفسه
    function showTopRoomBanner(payload) {
        const el = document.createElement('div');
        el.className = 'lucky-gift-top-room-banner';
        el.appendChild(buildLuckyResultLineFragment(payload, '🍀'));
        document.body.appendChild(el);
        setTimeout(() => el.remove(), 4500);
    }

    // ✅ شريط يمر بكل الغرف/الشاشة (×500+) — عائم فوق كل شيء بصرف النظر عن الشاشة الحالية
    function showGlobalMarquee(payload) {
        const el = document.createElement('div');
        el.className = 'lucky-gift-global-marquee';
        const span = document.createElement('span');
        span.appendChild(buildLuckyResultLineFragment(payload, '📣'));
        el.appendChild(span);
        document.body.appendChild(el);
        setTimeout(() => el.remove(), 6200);
    }

    window.LuckyGiftUI = {
        bannerHTML, wireBannerControls, openRulesSheet, showResultEffect,
        appendRoomChatLuckyLine, showTopRoomBanner, showGlobalMarquee, playLuckySound, flyCoinsToTarget
    };
})();
