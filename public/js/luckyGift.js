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

    // ✅ طلب صريح (المالك — بند 4): استُبدل البيب القديم (نغمات triangle متدرّجة) بصوت
    // "قعقعة كوينز معدنية" حقيقي — WebAudio بحت، لا ملف صوتي. كل "قعقعة" واحدة = 4 جزئيات sine
    // غير توافقية (نسبة 1 / 2.76 / 5.4 / 8.9 من تردد أساس عشوائي قليلاً لكل قعقعة — يمنع
    // رتابة تكرار نفس الصوت بالضبط) + نقرة ضوضاء بيضاء قصيرة مُمرَّرة بفلتر تمرير عالٍ (الطقّة
    // المعدنية الحادة لحظة الاصطدام) + fade أُسّي ~0.35 ثانية. ربح صغير = 4 قعقعات، ×10 فأعلى
    // = ~14 قعقعة متتالية (cascade بفاصل عشوائي بسيط بين كل قعقعة والتالية)
    let sharedAudioCtx = null;
    let noiseBufferCache = null;
    function getNoiseBuffer(ctx) {
        if (noiseBufferCache) return noiseBufferCache;
        const length = Math.ceil(ctx.sampleRate * 0.05); // 50ms يكفي لنقرة قصيرة
        const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
        const data = buffer.getChannelData(0);
        for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;
        noiseBufferCache = buffer;
        return buffer;
    }
    // قعقعة معدنية واحدة عند t0 — جزئيات sine غير توافقية + طقّة ضوضاء مُمرَّرة بفلتر تمرير عالٍ
    function playOneClink(ctx, t0, baseFreq) {
        const DECAY = 0.35;
        const PARTIAL_RATIOS = [1, 2.76, 5.4, 8.9];
        const masterGain = ctx.createGain();
        masterGain.gain.setValueAtTime(0.0001, t0);
        masterGain.gain.exponentialRampToValueAtTime(0.22, t0 + 0.006);
        masterGain.gain.exponentialRampToValueAtTime(0.0001, t0 + DECAY);
        masterGain.connect(ctx.destination);

        PARTIAL_RATIOS.forEach((ratio, i) => {
            const osc = ctx.createOscillator();
            const partialGain = ctx.createGain();
            osc.type = 'sine';
            osc.frequency.value = baseFreq * ratio;
            // ✅ الجزئيات الأعلى تخبو أسرع — نفس سلوك معدن حقيقي (طاقة عالية التردد تتبدد أسرع)
            partialGain.gain.value = 1 / (i + 1);
            osc.connect(partialGain).connect(masterGain);
            osc.start(t0);
            osc.stop(t0 + DECAY);
        });

        const noise = ctx.createBufferSource();
        noise.buffer = getNoiseBuffer(ctx);
        const highpass = ctx.createBiquadFilter();
        highpass.type = 'highpass';
        highpass.frequency.value = 4000;
        const noiseGain = ctx.createGain();
        noiseGain.gain.setValueAtTime(0.25, t0);
        noiseGain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.04);
        noise.connect(highpass).connect(noiseGain).connect(ctx.destination);
        noise.start(t0);
        noise.stop(t0 + 0.05);
    }
    function playCoinClinks(clinkCount) {
        if (isMuted()) return;
        try {
            const AudioCtx = window.AudioContext || window.webkitAudioContext;
            if (!AudioCtx) return;
            if (!sharedAudioCtx) sharedAudioCtx = new AudioCtx();
            const ctx = sharedAudioCtx;
            if (ctx.state === 'suspended') ctx.resume();
            const now = ctx.currentTime;
            for (let i = 0; i < clinkCount; i++) {
                // ✅ تواتر أساس عشوائي قليلاً + فاصل زمني متذبذب بسيط بين كل قعقعة والتالية —
                // كومة كوينز حقيقية تتساقط بلا إيقاع آلي رتيب
                const baseFreq = 1800 + Math.random() * 600;
                const t0 = now + i * (0.045 + Math.random() * 0.03);
                playOneClink(ctx, t0, baseFreq);
            }
        } catch (e) { /* أي فشل بالصوت لا يجب أن يُسقِط تجربة الإرسال إطلاقاً */ }
    }
    // ✅ غلاف يحافظ على نفس توقيع الاستدعاء القديم (paidMultiplier) بكل مواقع الاستخدام —
    // 4 قعقعات لربح صغير، ~14 متتالية لـ×10 فأعلى (طلب صريح بالحرف)
    function playLuckySound(paidMultiplier) {
        playCoinClinks(paidMultiplier >= 10 ? 14 : 4);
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
            const { odds, rtp, hostPct, version } = json.data;
            wrap.querySelector('.lucky-gift-rules-body').innerHTML = `
                <p>كل إرسال: ${Math.round(hostPct * 100)}٪ ألماس للمضيف دائماً، ولك فرصة ربح كوينز بالمضاعفات التالية (الجدول نفسه لكل المستخدمين دائماً، ما يُسحَب يُدفَع كاملاً بلا أي تخفيض لاحق).
                العائد النظري للمرسل (RTP): ${(rtp * 100).toFixed(2)}٪ — نسخة الجدول v${version}.
                الكوينز الرابحة تُصرف هدايا ولا تُسحب نقداً.</p>
                <table class="lucky-gift-rules-table"><thead><tr><th>المضاعف</th><th>الاحتمال</th></tr></thead><tbody>
                    ${odds.map(o => `<tr><td dir="ltr">×${o.multiplier}</td><td dir="ltr">${(o.ppm / 10000).toFixed(3)}٪</td></tr>`).join('')}
                </tbody></table>
                <button type="button" class="lucky-gift-rules-verify-btn" id="lucky-gift-open-verify">🔍 تحقّق من النتائج</button>
                <p class="lucky-gift-rules-note">للبالغين 18+ فقط.</p>
            `;
            wrap.querySelector('#lucky-gift-open-verify')?.addEventListener('click', () => openVerifySheet());
        } catch (e) {
            wrap.querySelector('.lucky-gift-rules-body').innerHTML = `<p class="lucky-gift-rules-error">تعذّر تحميل القواعد الآن</p>`;
        }
    }

    // 🛡️ بند A5 (إثبات العدالة): صفحة "تحقق من النتائج" — بذرة الخادم (هاش فقط قبل الدوران)،
    // بذرة العميل القابلة للتعديل، وزرّ تدوير يكشف البذرة القديمة كاملة للتحقق المحلي
    async function openVerifySheet() {
        const existing = document.getElementById('lucky-gift-verify-sheet');
        if (existing) existing.remove();
        const token = localStorage.getItem('token');
        const wrap = document.createElement('div');
        wrap.id = 'lucky-gift-verify-sheet';
        wrap.className = 'lucky-gift-rules-overlay';
        wrap.innerHTML = `
            <div class="lucky-gift-rules-card">
                <button type="button" class="lucky-gift-rules-close" aria-label="إغلاق">&times;</button>
                <h3>تحقّق من النتائج 🔍</h3>
                <div class="lucky-gift-verify-body"><div class="lucky-gift-rules-loading"><i class="fas fa-spinner fa-spin"></i></div></div>
            </div>
        `;
        document.body.appendChild(wrap);
        wrap.addEventListener('click', (e) => { if (e.target === wrap) wrap.remove(); });
        wrap.querySelector('.lucky-gift-rules-close').addEventListener('click', () => wrap.remove());
        const body = wrap.querySelector('.lucky-gift-verify-body');

        async function render() {
            body.innerHTML = '<div class="lucky-gift-rules-loading"><i class="fas fa-spinner fa-spin"></i></div>';
            try {
                const [seedRes, drawsRes] = await Promise.all([
                    fetch('/api/gifts/lucky/seed', { headers: { Authorization: `Bearer ${token}` } }).then(r => r.json()),
                    fetch('/api/gifts/lucky/my-draws?limit=20', { headers: { Authorization: `Bearer ${token}` } }).then(r => r.json())
                ]);
                const seed = seedRes.data || {};
                const draws = drawsRes.data || [];
                body.innerHTML = `
                    <div class="lucky-gift-verify-seed">
                        <p>هاش بذرة الخادم الحالية (قبل التدوير لا يمكن التحقق منها بعد):</p>
                        <code class="lucky-gift-verify-hash">${escapeHtml(seed.serverSeedHash || '')}</code>
                        <label>بذرة العميل (يمكنك تعديلها):</label>
                        <div style="display:flex;gap:6px;">
                            <input type="text" id="lucky-client-seed-input" class="lucky-gift-verify-input" value="${escapeHtml(seed.clientSeed || '')}" maxlength="64">
                            <button type="button" id="lucky-client-seed-save" class="lucky-gift-rules-verify-btn">حفظ</button>
                        </div>
                        <button type="button" id="lucky-seed-rotate-btn" class="lucky-gift-rules-verify-btn">🔄 تدوير البذرة (يكشف القديمة للتحقق)</button>
                        <div id="lucky-seed-rotate-result"></div>
                    </div>
                    <h4>آخر سحوباتك</h4>
                    ${!draws.length ? '<p class="lucky-gift-rules-note">لا توجد سحوبات بعد</p>' : `
                    <table class="lucky-gift-rules-table"><thead><tr><th>الكمية</th><th>المضاعف</th><th>الربح</th><th>الوقت</th><th></th></tr></thead><tbody>
                        ${draws.map(d => `
                            <tr>
                                <td dir="ltr">×${(d.qty || 1).toLocaleString('en-US')}</td>
                                <td dir="ltr">×${d.drawnMultiplier}</td>
                                <td>${(d.winAmount || 0).toLocaleString('en-US')}</td>
                                <td>${new Date(d.createdAt).toLocaleString('ar-SA')}</td>
                                <td><button type="button" class="lucky-gift-rules-verify-btn" data-verify-log="${d._id}">تحقّق</button></td>
                            </tr>
                            <tr class="lucky-gift-verify-result-row" data-verify-row-for="${d._id}" style="display:none;"><td colspan="5"></td></tr>
                        `).join('')}
                    </tbody></table>`}
                `;
                body.querySelector('#lucky-client-seed-save').addEventListener('click', async () => {
                    const val = body.querySelector('#lucky-client-seed-input').value.trim();
                    if (!val) return;
                    try {
                        const r = await fetch('/api/gifts/lucky/seed/client', { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ clientSeed: val }) });
                        const j = await r.json();
                        if (!r.ok || j.status !== 'success') throw new Error(j.message);
                        if (typeof showNotification === 'function') showNotification('تم حفظ بذرة العميل', 'success');
                    } catch (e) { if (typeof showNotification === 'function') showNotification(e.message || 'فشل الحفظ', 'error'); }
                });
                body.querySelector('#lucky-seed-rotate-btn').addEventListener('click', async () => {
                    try {
                        const r = await fetch('/api/gifts/lucky/seed/rotate', { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
                        const j = await r.json();
                        if (!r.ok || j.status !== 'success') throw new Error(j.message);
                        const revealed = j.data || {};
                        body.querySelector('#lucky-seed-rotate-result').innerHTML = `
                            <p class="lucky-gift-rules-note">البذرة القديمة المكشوفة الآن (للتحقق من سحوباتك السابقة):</p>
                            <code class="lucky-gift-verify-hash">serverSeed: ${escapeHtml(revealed.revealedServerSeed || '')}</code>
                            <code class="lucky-gift-verify-hash">serverSeedHash: ${escapeHtml(revealed.revealedServerSeedHash || '')}</code>
                        `;
                        render();
                    } catch (e) { if (typeof showNotification === 'function') showNotification(e.message || 'فشل التدوير', 'error'); }
                });
                body.querySelectorAll('[data-verify-log]').forEach(btn => {
                    btn.addEventListener('click', async () => {
                        const logId = btn.dataset.verifyLog;
                        const row = body.querySelector(`[data-verify-row-for="${logId}"]`);
                        row.style.display = '';
                        row.querySelector('td').innerHTML = '<i class="fas fa-spinner fa-spin"></i>';
                        try {
                            const r = await fetch(`/api/gifts/lucky/verify/${logId}`, { headers: { Authorization: `Bearer ${token}` } });
                            const j = await r.json();
                            if (!r.ok || j.status !== 'success') throw new Error(j.message);
                            const d = j.data;
                            row.querySelector('td').innerHTML = d.verifiable
                                ? `<span style="color:${d.matches ? '#22c55e' : '#ef4444'}">${d.matches ? '✓ مطابق' : '✗ غير مطابق'}</span> — roll محسوب: ${d.recomputedRoll} / مسجَّل: ${d.recordedRoll}`
                                : `<span class="lucky-gift-rules-note">${escapeHtml(d.reason || 'دوِّر بذرتك أولاً للتحقق من هذه السحبة')}</span>`;
                        } catch (e) { row.querySelector('td').textContent = e.message || 'فشل التحقق'; }
                    });
                });
            } catch (e) {
                body.innerHTML = `<p class="lucky-gift-rules-error">تعذّر تحميل بيانات التحقق الآن</p>`;
            }
        }
        render();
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
            // 🛡️ fix/gift-send-batching (طلب صريح): لا نص "حظ أوفر" عند ×0 بعد الآن — صمت بصري
            // تام (لا عنصر DOM، لا تأخير تنظيف) بدل مضايقة المستخدم بعدم ربح كل مرة لا يربح بها
            cleanup();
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

    // 🛡️ مراجعة PR #193 (الجولة السابعة — بند 1+2): طلب صريح للمالك — لا مزيد من ضبط bidi على
    // نص سطري واحد؛ الحل البنيوي الوحيد: صفّ flex (direction:rtl) تُبنى عناصره كبلاطات ذرّية
    // منفصلة تماماً (🍀 · bdi(الاسم) · "ربح" · [بلاطة ×N: direction:ltr خاصة بها] · "من" ·
    // bdi(اسم الهدية) · [بلاطة 🪙+المبلغ: direction:ltr خاصة بها]) — ترتيب عناصر flex بمحور
    // flex-direction+direction للحاوية وحدها (لا خوارزمية Unicode Bidi إطلاقاً)، فلا يملك
    // المتصفح أي فرصة لإعادة ترتيب شيء عبر حدود البلاطات. لا قوسين ولا كلمة "كوينز" بعد الآن —
    // هذا هو المُصيِّر الوحيد لكل من: البانر العلوي، السطر الذهبي بالدردشة، والشريط العابر —
    // مؤكَّد عبر grep أنه لا يوجد أي "طابور إشعار علوي" مستقل آخر يبني هذا النص بمكان غير هنا
    function buildLuckyResultRow({ senderUsername, multiplier, giftName, winAmount }, icon) {
        const name = String(senderUsername || '');
        const safeName = name.length > 16 ? name.slice(0, 16) + '…' : name;
        const row = document.createElement('span');
        row.className = 'lucky-result-row';
        const item = (tag, cls, ltr) => {
            const el = document.createElement(tag);
            if (cls) el.className = cls;
            if (ltr) el.dir = 'ltr';
            row.appendChild(el);
            return el;
        };
        item('span', 'lucky-result-icon').textContent = icon;
        item('bdi', 'lucky-result-name').textContent = safeName;
        item('span', 'lucky-result-plain').textContent = 'ربح';
        item('span', 'lucky-result-mult lucky-gift-mult', true).textContent = `×${multiplier}`;
        item('span', 'lucky-result-plain').textContent = 'من';
        item('bdi', 'lucky-result-gift').textContent = String(giftName || '');
        const amountItem = item('span', 'lucky-result-amount', true);
        const coinIcon = document.createElement('span');
        coinIcon.className = 'lucky-result-coin-icon';
        coinIcon.textContent = '🪙';
        amountItem.appendChild(coinIcon);
        amountItem.appendChild(document.createTextNode((winAmount || 0).toLocaleString('en-US')));
        return row;
    }

    // ✅ سطر ذهبي بدردشة الغرفة (×10 فصاعداً) — عنصر مستقل خفيف، لا يمر عبر appendRoomChatMessage
    // (تلك تتوقّع رسالة مستخدم حقيقية بمُرسِل كامل؛ هذا إشعار نظام لا مُرسِل له)
    function appendRoomChatLuckyLine(box, payload) {
        if (!box) return;
        const el = document.createElement('div');
        el.className = 'room-chat-message lucky-gift-chat-line';
        el.appendChild(buildLuckyResultRow(payload, '🍀'));
        box.appendChild(el);
        box.scrollTop = box.scrollHeight;
    }

    // ✅ بانر علوي داخل الغرفة الحالية فقط (×50/×100) — عائم بالأعلى، يختفي من تلقاء نفسه
    function showTopRoomBanner(payload) {
        const el = document.createElement('div');
        el.className = 'lucky-gift-top-room-banner';
        el.appendChild(buildLuckyResultRow(payload, '🍀'));
        document.body.appendChild(el);
        setTimeout(() => el.remove(), 4500);
    }

    // ✅ شريط يمر بكل الغرف/الشاشة (×500+) — عائم فوق كل شيء بصرف النظر عن الشاشة الحالية
    function showGlobalMarquee(payload) {
        const el = document.createElement('div');
        el.className = 'lucky-gift-global-marquee';
        el.appendChild(buildLuckyResultRow(payload, '📣'));
        document.body.appendChild(el);
        setTimeout(() => el.remove(), 6200);
    }

    // 🛡️ fix/gift-send-batching: نتائج دفعة gift:combo الواحدة (qty سحبة مستقلة قد تصل خلال
    // ack واحد عند تجميع عدة ضغطات) — كل وحدة ×10 فأكثر تأخذ مؤثرها المستقل بترتيب حدوثها
    // الحقيقي (نفس showResultEffect)، وكل الوحدات الصغيرة (<×10، شاملة ×0 الصامتة الآن) تُدمَج
    // بمؤثر واحد فقط: شرر عملات + "+N" إجمالي لمجموع ربحها معاً — لا عشرات المؤثرات المتراكبة
    // لضغطة واحدة سريعة. طلب صريح: لا نص "حظ أوفر" هنا أيضاً لو كان مجموع الربح صفراً
    function showBatchResultEffect(container, results) {
        if (!container || !Array.isArray(results) || results.length === 0) return;
        const big = results.filter(r => (r.multiplier ?? 0) >= 10);
        const small = results.filter(r => (r.multiplier ?? 0) < 10);
        big.forEach((r, i) => setTimeout(() => showResultEffect(container, r), i * 150));
        if (small.length === 0) return;
        setTimeout(() => showMergedSmallEffect(container, small), big.length * 150);
    }

    function showMergedSmallEffect(container, smallResults) {
        const totalWin = smallResults.reduce((sum, r) => sum + (r.winAmount || 0), 0);
        if (totalWin <= 0) return; // ✅ لا شيء مرئي لدفعة لم تربح شيئاً — بلا نص "حظ أوفر"
        playLuckySound(Math.max(...smallResults.map(r => r.multiplier || 0)));
        const fx = document.createElement('div');
        fx.className = 'lucky-fx-layer';
        container.appendChild(fx);
        const cleanup = () => fx.remove();
        const t = getFxFlyTarget();
        const el = document.createElement('div');
        el.className = 'lucky-fx-float';
        el.innerHTML = `<bdi dir="ltr">+${totalWin.toLocaleString('en-US')} 🪙</bdi>`;
        if (t) {
            el.style.left = t.startX + 'px';
            el.style.top = t.startY + 'px';
            el.style.setProperty('--dx', (t.targetX - t.startX) + 'px');
            el.style.setProperty('--dy', (t.targetY - t.startY) + 'px');
        } else {
            el.classList.add('lucky-fx-float-fallback');
        }
        fx.appendChild(el);
        flyCoinsToTarget(Math.min(5, Math.max(1, smallResults.length)));
        setTimeout(cleanup, 1300);
    }

    window.LuckyGiftUI = {
        bannerHTML, wireBannerControls, openRulesSheet, openVerifySheet, showResultEffect, showBatchResultEffect,
        appendRoomChatLuckyLine, showTopRoomBanner, showGlobalMarquee, playLuckySound, playCoinClinks, flyCoinsToTarget
    };
})();
