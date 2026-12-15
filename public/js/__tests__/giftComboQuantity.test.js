// ملف: giftComboQuantity.test.js
// 🐛 اختبار ارتداد (regression) للعطل المالي: اختيار ×66 بهدية عادية داخل غرفة كان يصل السيرفر
// بـquantity=1 فعلياً (لا 66) — السبب: comboQuantityOverride كانت تُستبدَل بـ1 بنفس الدورة
// المتزامنة مباشرة بعد أول tap()، قبل أن يصل الفلاش الفعلي (مؤجَّل 250ms) أصلاً، فيحمل حتى أول
// طلب شبكي quantity=1 لا الكمية المختارة. يستخرج هذا الاختبار createComboSender() الحقيقية من
// app.js وينفّذها بمحاكاة socket + مؤقّتات وهمية (jest fake timers) ليثبت رقمياً أن الدفعة
// الفعلية المُرسَلة تحمل quantity صحيحة ثابتة طوال الجلسة (لا 1 أبداً لكمية مختارة أكبر)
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

// ✅ لا ضرر من استخراج الدوال/الثوابت الحقيقية حرفياً من app.js وتنفيذها بمحاكاة — نفس منطق
// comboSender المستخدَم فعلياً بكل مسارات إرسال الهدايا (الغرفة، الدردشة الخاصة، هدايا الحظ)
const retryConstSrc = lines.find(l => l.includes('const GFX_COMBO_RETRY_DELAYS_MS'));
const failCodesSrc = extract('const GFX_COMBO_DEFINITIVE_FAIL_CODES', /^\]\);$/);
const flushIntervalSrc = lines.find(l => l.includes('const GFX_COMBO_FLUSH_INTERVAL_MS'));
const maxBatchSrc = lines.find(l => l.includes('const GFX_COMBO_MAX_TAPS_PER_BATCH'));
const comboSenderSrc = extract('function createComboSender(', /^}$/);

function loadCreateComboSender(socket) {
    // eslint-disable-next-line no-new-func
    const factory = new Function('socket', `
        ${retryConstSrc}
        ${failCodesSrc}
        ${flushIntervalSrc}
        ${maxBatchSrc}
        ${comboSenderSrc}
        return createComboSender;
    `);
    return factory(socket);
}

describe('createComboSender — الكمية المُرسَلة للسيرفر لا تُستبدَل أبداً بصمت', () => {
    test('ضغطة بكمية ×66 ثابتة طوال الجلسة (محاكاة startGiftComboSession: fireTap(initialUnits) لكل ضغطة) ترسل quantity=66 دوماً، لا 1', () => {
        jest.useFakeTimers();
        const sentPayloads = [];
        const socket = {
            timeout() {
                return {
                    emit(event, payload, ack) {
                        sentPayloads.push(payload);
                        // ✅ نجاح فوري محاكى — يكفي لإثبات محتوى الحمولة المُرسَلة فعلياً
                        ack(null, { ok: true, balanceAfter: 0 });
                    }
                };
            }
        };
        const createComboSender = loadCreateComboSender(socket);

        const qty = 66; // ✅ الكمية المختارة بالشيت — ثابتة طوال الجلسة بعد الإصلاح
        const comboSender = createComboSender({
            buildPayload: () => ({ giftId: 'gift1', quantity: qty, recipientIds: ['r1'] }),
            onBalance: () => {},
            onFail: () => {}
        });

        // ✅ محاكاة الضغطة الأولى (fireTap(initialUnits) الحقيقية — راجع startGiftComboSession)
        comboSender.tap(1000);
        jest.advanceTimersByTime(300); // أكبر من فاصل التجميع 250ms — يضمن انطلاق الفلاش الفعلي

        expect(sentPayloads.length).toBeGreaterThan(0);
        for (const payload of sentPayloads) {
            // 🐛 العطل القديم: هذا كان يصل 1 دوماً حتى لو qty المختارة 66
            expect(payload.quantity).toBe(66);
        }
        jest.useRealTimers();
    });

    test('ضغطتان متتاليتان (الأولى + تثبيت مطوّل) بنفس qty تتجمّعان بنفس quantity وtaps=2 — effectiveQty = quantity×taps صحيح', () => {
        jest.useFakeTimers();
        const sentPayloads = [];
        const socket = {
            timeout() {
                return {
                    emit(event, payload, ack) {
                        sentPayloads.push(payload);
                        ack(null, { ok: true, balanceAfter: 0 });
                    }
                };
            }
        };
        const createComboSender = loadCreateComboSender(socket);
        const qty = 10;
        const comboSender = createComboSender({
            buildPayload: () => ({ giftId: 'gift1', quantity: qty, recipientIds: ['r1'] }),
            onBalance: () => {},
            onFail: () => {}
        });

        comboSender.tap(500); // الضغطة الأولى — fireTap(initialUnits)
        comboSender.tap(500); // ضغطة تثبيت مطوّل لاحقة — fireTap(initialUnits) أيضاً بعد الإصلاح (لا fireTap(1))
        jest.advanceTimersByTime(300);

        expect(sentPayloads.length).toBe(1);
        expect(sentPayloads[0].quantity).toBe(10);
        expect(sentPayloads[0].taps).toBe(2);
        // effectiveQty الحقيقي بالسيرفر = quantity × taps (راجع prepareGiftComboSend)
        expect(sentPayloads[0].quantity * sentPayloads[0].taps).toBe(20);
        jest.useRealTimers();
    });
});

describe('آثار الإصلاح الثابتة بالمصدر — لا عودة لآلية الاستبدال الصامت', () => {
    test('لا وجود لـcomboQuantityOverride/setQuantityOverride بعد الآن بـapp.js', () => {
        expect(APP_JS_SRC.includes('comboQuantityOverride')).toBe(false);
        expect(APP_JS_SRC.includes('setQuantityOverride')).toBe(false);
    });

    test('startGiftComboSession: fireTap(initialUnits) بكل من الضغطة الأولى والتثبيت المطوّل والضغطة اليدوية — لا fireTap(1) متبقية', () => {
        const sessionSrc = extract('function startGiftComboSession(', /^}$/);
        expect((sessionSrc.match(/fireTap\(initialUnits\)/g) || []).length).toBeGreaterThanOrEqual(3);
        expect(sessionSrc.includes('fireTap(1)')).toBe(false);
    });
});
