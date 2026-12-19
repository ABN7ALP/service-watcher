// ملف: roomGiftComboSingleTap.test.js
// 🐛 اختبار ارتداد (نفس عطل giftComboSingleTap.test.js تماماً، لكن لزر الكومبو الرئيسي بالغرفة):
// نقرة واحدة فعلية (<280ms) على زر إرسال الهدية العائم بالغرفة (startGiftComboSession/fireTap)
// كانت أحياناً تُرسِل هديتين — pointerup متأخّر (تجميد main thread) يسمح لموقّت أول تسارع (280ms)
// بإطلاق ضغطة تسارع زائفة قبل وصول stopHold الحقيقي. يستخرج هذا الاختبار startGiftComboSession
// الحقيقية (و createComboSender الحقيقية) من app.js وينفّذهما بمحاكاة DOM/localStorage/مؤقّتات
// بدائية — لا jsdom، نفس أسلوب giftComboQuantity.test.js/giftComboSingleTap.test.js
const fs = require('fs');
const path = require('path');

const APP_JS_SRC = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
const lines = APP_JS_SRC.split('\n');

function extract(startMarker, endMarkerRegex) {
    const startIdx = lines.findIndex(l => l.includes(startMarker));
    if (startIdx === -1) throw new Error(`marker not found: ${startMarker}`);
    let endIdx = startIdx + 1;
    while (endIdx < lines.length && !endMarkerRegex.test(lines[endIdx])) endIdx++;
    return lines.slice(startIdx, endIdx + 1).join('\n');
}

const retryConstSrc = lines.find(l => l.includes('const GFX_COMBO_RETRY_DELAYS_MS'));
const failCodesSrc = extract('const GFX_COMBO_DEFINITIVE_FAIL_CODES', /^\]\);$/);
const flushIntervalSrc = lines.find(l => l.includes('const GFX_COMBO_FLUSH_INTERVAL_MS'));
const maxBatchSrc = lines.find(l => l.includes('const GFX_COMBO_MAX_TAPS_PER_BATCH'));
const comboSenderSrc = extract('function createComboSender(', /^}$/);
const sessionSrc = extract('function startGiftComboSession(ctx) {', /^}$/);

// ✅ startGiftComboSession يلمس عشرات أعلام الرسم/الحركة (كنفاس، نار/شرر، رسوم) غير ذات صلة
// بعطل الخصم المزدوج — كلها تُمرَّر كدوالّ-لا-شيء هنا (gfxPrefersReducedMotion=true يقطع معظم
// مسارات الرسم من جذورها)، فلا يبقى فعلياً سوى منطق fireTap/startHold/stopHold/undoLastFire
// الحقيقي قيد الاختبار، بلا أي استنساخ منطقي له قد ينحرف عن الكود الحقيقي
function loadFns(socket, globals) {
    Object.assign(global, globals);
    // eslint-disable-next-line no-new-func
    const factory = new Function('socket', `
        ${retryConstSrc}
        ${failCodesSrc}
        ${flushIntervalSrc}
        ${maxBatchSrc}
        ${comboSenderSrc}
        ${sessionSrc}
        return { createComboSender, startGiftComboSession };
    `);
    return factory(socket);
}

function makeGenericElement() {
    return {
        style: {},
        classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
        getBoundingClientRect: () => ({ width: 10, height: 10, left: 0, top: 0 }),
        setPointerCapture() {},
        addEventListener() {},
        removeEventListener() {},
        offsetWidth: 0
    };
}

function makeCanvasStub() {
    const ctx2d = {
        setTransform() {}, clearRect() {}, drawImage() {}, beginPath() {}, arc() {}, stroke() {}, fillRect() {},
        createRadialGradient: () => ({ addColorStop() {} })
    };
    return { width: 0, height: 0, getContext: () => ctx2d, style: {} };
}

function buildTestEnv() {
    const registry = {}; // selector → عنصر وهمي مُسجَّل مسبقاً (layer.querySelector يقرأ منها)
    const cbtn = { ...makeGenericElement(), _listeners: {} };
    cbtn.addEventListener = (type, fn) => { (cbtn._listeners[type] = cbtn._listeners[type] || []).push(fn); };
    registry['#gfx-canvas'] = makeCanvasStub();
    registry['#gfx-combo'] = makeGenericElement();
    registry['#gfx-cbtn'] = cbtn;
    registry['#gfx-cn'] = makeGenericElement();
    registry['#gfx-ring-fg'] = makeGenericElement();

    const docListeners = {};
    const documentStub = {
        body: { appendChild() {}, classList: { add() {}, remove() {} }, offsetWidth: 0 },
        documentElement: { getBoundingClientRect: () => ({ width: 360, height: 640 }) },
        createElement(tag) {
            if (tag === 'canvas') return makeCanvasStub();
            const listeners = {};
            return {
                ...makeGenericElement(),
                _listeners: listeners,
                set innerHTML(_v) {}, get innerHTML() { return ''; },
                appendChild() {},
                querySelector: (sel) => registry[sel] || null,
                addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); }
            };
        },
        querySelector: () => null,
        addEventListener(type, fn) { (docListeners[type] = docListeners[type] || []).push(fn); },
        removeEventListener(type, fn) { if (docListeners[type]) docListeners[type] = docListeners[type].filter(f => f !== fn); },
        _dispatch(type, ev) { (docListeners[type] || []).slice().forEach(fn => fn(ev)); }
    };

    let storedUser = { coins: 100000 };
    const localStorageStub = {
        getItem: (k) => (k === 'user' ? JSON.stringify(storedUser) : null),
        setItem: (k, v) => { if (k === 'user') storedUser = JSON.parse(v); }
    };

    class ResizeObserverStub { observe() {} disconnect() {} }

    const globals = {
        document: documentStub,
        window: {},
        localStorage: localStorageStub,
        performance: { now: () => Date.now() },
        requestAnimationFrame: () => 0, // ✅ حلقة الرسم لا تُستدعى أبداً — لا صلة بعطل الخصم المزدوج
        cancelAnimationFrame: () => {},
        ResizeObserver: ResizeObserverStub,
        activeGiftComboSession: null,
        gfxResetComboAggregate: () => {},
        gfxPrefersReducedMotion: () => true, // ✅ يقطع كل مسارات الرسم/الاهتزاز من جذورها
        giftEmojiOrImgHTML: () => '',
        wireGiftImgFallbacks: () => {},
        appendRoomGiftChatMessage: () => {},
        isWeakDevice: () => true,
        gfxSetChatLineQuantity: () => {},
        gfxBumpSideBanner: () => {},
        gfxFlyGateAcquire: () => true,
        gfxFlyGateRelease: () => {},
        GFX_MILES: [],
        gfxShowSideBanner: () => {},
        gfxHideSideBanner: () => {},
        gfxFlushComboAggregate: () => {},
        openGiftLowBalanceSheet: () => {},
        setHeaderCoinsSilent: () => {},
        showNotification: () => {}
    };

    return { documentStub, cbtn, getCoins: () => storedUser.coins, globals };
}

describe('startGiftComboSession (زر الكومبو العائم بالغرفة) — لا خصم مزدوج لنقرة واحدة بسبب تأخّر pointerup', () => {
    afterEach(() => { jest.useRealTimers(); });

    async function buildSession() {
        const { documentStub, cbtn, getCoins, globals } = buildTestEnv();

        const sentPayloads = [];
        const pendingAcks = [];
        const socket = {
            timeout() {
                return {
                    emit(event, payload, ack) {
                        sentPayloads.push(payload);
                        pendingAcks.push(ack); // ✅ بلا ردّ فوري — round-trip شبكي حقيقي محاكى، نفس اتفاقية الاختبار الآخر
                    }
                };
            }
        };
        const { createComboSender, startGiftComboSession } = loadFns(socket, globals);
        let comboFxDelegate = null;
        const comboSender = createComboSender({
            buildPayload: () => ({ giftId: 'g1', quantity: 1, recipientIds: ['r1'] }),
            onBalance: (balance, res, cost, taps) => comboFxDelegate?.onBalance(balance, res, cost, taps),
            onFail: (cost, code, message, taps, res) => comboFxDelegate?.onFail(cost, code, message, taps, res)
        });

        startGiftComboSession({
            comboSender,
            setFxDelegate: (delegate) => { comboFxDelegate = delegate; },
            gift: { name: 'g', icon: '🎁', imageUrl: '' },
            unitPrice: 100,
            initialUnits: 1,
            recipientUsers: [{ id: 'r1', username: 'u1' }],
            roomId: 'room1',
            rules: {}
        });

        // ✅ startGiftComboSession نفسها تُطلِق "ضغطة الإرسال الأولى" فوراً عند إنشاء الجلسة
        // (طلب المستخدم الذي فتح هذه الجلسة أصلاً من شيت الهدايا) — هذه الدفعة مستقلة تماماً
        // عن سباق الزر العائم (cbtn) قيد الاختبار هنا؛ تُصرَّف هنا بمفردها (flush منفصل) كي لا
        // تختلط حساباتها مع ضغطة/تسارع الزر العائم أدناه
        await jest.advanceTimersByTimeAsync(0);
        expect(sentPayloads.length).toBe(1);
        expect(getCoins()).toBe(100000 - 100);

        return { documentStub, cbtn, sentPayloads, pendingAcks, getCoins };
    }

    test('ضغطة واحدة فعلية على الزر العائم (<280ms حقيقياً) تحمل pointerup متأخّراً بسبب تجميد الـmain thread → لا خصم مزدوج', async () => {
        jest.useFakeTimers();
        const { documentStub, cbtn, sentPayloads, getCoins } = await buildSession();

        // ✅ pointerdown الحقيقي على الزر العائم (ضغطة فورية ثانية بالجلسة — لا تزال غير مُرسَلة
        // شبكياً بعد: الدفعة الأولى (أعلاه) لا يزال ردّها بانتظار — pipeline depth 1)
        cbtn._listeners.pointerdown[0]({ preventDefault() {}, pointerId: 1, timeStamp: 0 });

        // 🐛 السبب الجذري: main thread مثقل ≥280ms — موقّت أول تسارع يُطلِق ضغطة تسارع زائفة
        // محلياً (تبقى بانتظار بالقائمة المحلية فقط؛ pipeline depth 1 — لم يصل ردّ الدفعة الأولى بعد)
        await jest.advanceTimersByTimeAsync(280);
        expect(sentPayloads.length).toBe(1); // لا دفعة شبكية ثانية بعد — كل شيء لاحق لا يزال بالقائمة المحلية

        // ✅ pointerup الحقيقي يصل أخيراً — طابعه الزمني الحقيقي (50ms) يثبت أن الضغط الفعلي كان
        // أقصر من عتبة أول تسارع (280ms) رغم وصول ضغطة تسارع واحدة فعلياً أعلاه
        documentStub._dispatch('pointerup', { pointerId: 1, timeStamp: 50 });

        await jest.advanceTimersByTimeAsync(5000);

        // 🐛 العطل القديم: ضغطة التسارع الزائفة كانت تُرسَل فعلياً (3 ضغطات مخصومة لا 2) —
        // الإصلاح يُلغيها محلياً قبل وصولها لأي دفعة شبكية. يبقى فقط: ضغطة الجلسة الأولى +
        // الضغطة الفورية الحقيقية الوحيدة على الزر العائم
        expect(getCoins()).toBe(100000 - 200);
    });

    test('تثبيت مطوّل حقيقي على الزر العائم (pointerup فعلياً بعد ≥280ms) يستمر بالتسارع كالمعتاد — لا تراجع خاطئ', async () => {
        jest.useFakeTimers();
        const { documentStub, cbtn, getCoins } = await buildSession();

        cbtn._listeners.pointerdown[0]({ preventDefault() {}, pointerId: 1, timeStamp: 0 });
        await jest.advanceTimersByTimeAsync(280); // ضغطة تسارع حقيقية أولى (تثبيت فعلي مستمر)

        // ✅ pointerup الحقيقي هنا متأخّر فعلاً (300ms ≥ عتبة 280ms) — تثبيت حقيقي، لا تأخّر جهاز
        documentStub._dispatch('pointerup', { pointerId: 1, timeStamp: 300 });
        await jest.advanceTimersByTimeAsync(5000);

        // ✅ ضغطة الجلسة الأولى + الضغطة الفورية على الزر + ضغطة التسارع الحقيقية = 3 — لا تراجع
        // عن أي منها فالتثبيت كان حقيقياً فعلاً
        expect(getCoins()).toBe(100000 - 300);
    });
});
