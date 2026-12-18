// ملف: giftComboSingleTap.test.js
// 🐛 اختبار ارتداد (regression) للعطل المالي: نقرة واحدة (<260ms فعلياً) على زر إرسال الهدية
// كانت أحياناً تُرسِل هديتين — pointerup متأخّر (تجميد main thread على هاتف مثقل) يسمح لمؤقّت
// التسارع (startHold/scheduleHoldNext، عتبته 260ms) بإطلاق ضغطة تسارع زائفة قبل أن يصل
// stopHold الحقيقي أصلاً. راجع شرح الإصلاح الكامل بـstopHold/setupGiftComboSend بـapp.js:
// الآن upTs الحقيقي (e.timeStamp، لا ترتيب تنفيذ الموقّتات) يحدِّد هل الضغط الفعلي كان أقصر من
// العتبة، ويُلغي أي ضغطة تسارع زائفة ناتجة عن التأخّر قبل وصولها لأي دفعة شبكية فعلياً مُرسَلة.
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
const comboSendSrc = extract('function setupGiftComboSend(', /^}$/);

// ✅ نفس أسلوب giftComboQuantity.test.js: استخراج الدوال الحقيقية حرفياً من app.js وتنفيذها
// بمحاكاة (document/window بدائيان يخزّنان المستمعين فقط — لا حاجة لـjsdom هنا؛ setupGiftComboSend
// لا يلمس DOM فعلياً إلا عبر btn/document/window المُمرَّرة)
function loadFns(socket) {
    // eslint-disable-next-line no-new-func
    const factory = new Function('socket', `
        ${retryConstSrc}
        ${failCodesSrc}
        ${flushIntervalSrc}
        ${maxBatchSrc}
        ${comboSenderSrc}
        ${comboSendSrc}
        return { createComboSender, setupGiftComboSend };
    `);
    return factory(socket);
}

function makeBtnStub() {
    const listeners = {};
    return {
        _listeners: listeners,
        closest: () => null,
        querySelector: () => null,
        classList: { add() {}, remove() {}, contains: () => false },
        setPointerCapture() {},
        addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
        removeEventListener() {}
    };
}

function makeDocWindowStub() {
    const listeners = {};
    const stub = {
        hidden: false,
        addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
        removeEventListener(type, fn) {
            if (listeners[type]) listeners[type] = listeners[type].filter(f => f !== fn);
        },
        _dispatch(type, ev) { (listeners[type] || []).slice().forEach(fn => fn(ev)); }
    };
    return stub;
}

describe('setupGiftComboSend — لا خصم مزدوج لنقرة واحدة بسبب تأخّر pointerup (جهاز مثقل)', () => {
    let docStub, winStub, origDoc, origWin;
    beforeEach(() => {
        jest.useFakeTimers();
        docStub = makeDocWindowStub();
        winStub = makeDocWindowStub();
        origDoc = global.document; origWin = global.window;
        global.document = docStub;
        global.window = winStub;
    });
    afterEach(() => {
        global.document = origDoc; global.window = origWin;
        jest.useRealTimers();
    });

    function buildSession() {
        const sentPayloads = [];
        const pendingAcks = [];
        const socket = {
            timeout() {
                return {
                    emit(event, payload, ack) {
                        sentPayloads.push(payload);
                        pendingAcks.push(ack); // ✅ لا يُستدعى فوراً — يحاكي round-trip شبكي حقيقي لم يصل ردّه بعد
                    }
                };
            }
        };
        const { createComboSender, setupGiftComboSend } = loadFns(socket);
        const comboSender = createComboSender({
            buildPayload: () => ({ giftId: 'g1', quantity: 1, recipientIds: ['r1'] }),
            onBalance: () => {},
            onFail: () => {}
        });

        let coins = 100000;
        const UNIT_COST = 100;
        function fireOnce() {
            coins -= UNIT_COST;
            comboSender.tap(UNIT_COST);
            return Promise.resolve(UNIT_COST);
        }
        function undoFire(cost) {
            if (comboSender.untap(cost)) coins += cost;
        }

        const btn = makeBtnStub();
        const { forceEnd } = setupGiftComboSend(btn, fireOnce, () => {}, undoFire);
        return { btn, sentPayloads, pendingAcks, getCoins: () => coins, forceEnd };
    }

    test('ضغطة واحدة فعلية (<260ms حقيقياً) تحمل pointerup متأخّراً بسبب تجميد الـmain thread → دفعة واحدة فقط تصل الشبكة (لا خصم مزدوج)', async () => {
        const { btn, sentPayloads, getCoins } = buildSession();

        // ✅ pointerdown الحقيقي — طابع زمني حقيقي = 0
        btn._listeners.pointerdown[0]({ preventDefault() {}, pointerId: 1, timeStamp: 0 });

        // 🐛 السبب الجذري المحاكى هنا: main thread مثقل لمدة ≥260ms. أول فلاش (الضغطة الحقيقية
        // الوحيدة، taps=1) ينطلق فوراً عملياً ويبقى بلا ردّ (pipeline depth 1 — pendingAcks[0] لم
        // يُستدَع بعد). ثم يصل دور موقّت أول تسارع (280/260ms) فيُطلِق ضغطة تسارع زائفة واحدة محلياً
        // — لكنها تبقى بانتظار بالقائمة المحلية فقط (inFlight لا يزال صحيحاً)، لا تصل الشبكة إطلاقاً
        await jest.advanceTimersByTimeAsync(260);
        expect(sentPayloads.length).toBe(1); // الدفعة الأولى فقط — لا دفعة ثانية بعد (pipeline depth 1)

        // ✅ pointerup الحقيقي يصل أخيراً — طابعه الزمني الحقيقي (50ms) يثبت أن الضغط الفعلي كان
        // أقصر من عتبة أول تسارع (260ms) رغم وصول ضغطة تسارع واحدة فعلياً أعلاه
        docStub._dispatch('pointerup', { pointerId: 1, timeStamp: 50 });

        // ✅ أي مؤقّتات متبقية (موقّت أمان 3 ثوانٍ...) تُفرَّغ بأمان بلا أي دفعة إضافية أبداً
        await jest.advanceTimersByTimeAsync(5000);

        expect(sentPayloads.length).toBe(1); // 🐛 العطل القديم: كانت تصل دفعتان (×2 هدايا) هنا
        expect(sentPayloads[0].taps).toBe(1);
        expect(getCoins()).toBe(100000 - 100); // وحدة واحدة فقط خُصمت فعلياً، لا وحدتين
    });

    test('تثبيت مطوّل حقيقي (pointerup فعلياً بعد ≥260ms) يستمر بالتسارع كالمعتاد — لا تراجع خاطئ', async () => {
        const { btn, sentPayloads, getCoins } = buildSession();

        btn._listeners.pointerdown[0]({ preventDefault() {}, pointerId: 1, timeStamp: 0 });
        await jest.advanceTimersByTimeAsync(0);
        expect(sentPayloads.length).toBe(1);

        await jest.advanceTimersByTimeAsync(260); // ضغطة تسارع حقيقية أولى (تثبيت فعلي مستمر)

        // ✅ pointerup الحقيقي هنا متأخّر فعلاً (300ms ≥ عتبة 260ms) — تثبيت حقيقي، لا تأخّر جهاز
        docStub._dispatch('pointerup', { pointerId: 1, timeStamp: 300 });
        await jest.advanceTimersByTimeAsync(5000);

        // ✅ الضغطة الثانية (التسارع الحقيقي) تبقى — لا تراجع عنها، فقط تنتظر فك ارتباط الدفعة
        // الأولى (pipeline depth 1) ثم تُرسَل بدورها بلا أي إلغاء
        expect(getCoins()).toBe(100000 - 200);
    });
});
