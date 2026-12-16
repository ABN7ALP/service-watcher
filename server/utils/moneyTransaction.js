// ملف: moneyTransaction.js
// 🛡️ هوت فيكس إنتاج (PR #200 review — بند 0): الإنتاج أظهر NoSuchTransaction (كود 251،
// errorLabels:['TransientTransactionError']) يصل فعلياً لمعالج gift:combo رغم استخدام
// session.withTransaction() — الذي يُفترَض أن يُعيد المحاولة داخلياً عند أي خطأ عابر. بدل
// الاعتماد على إعادة المحاولة الضمنية (صندوق أسود بلا رؤية لعدد المحاولات/التوقيت)، هذا الملف
// يُنفِّذ إعادة محاولة صريحة: حد أقصى للمحاولات + مهلة زمنية إجمالية، مع سطر سجلّ واحد لكل
// محاولة فاشلة (بلا أي URI أو بيانات شخصية — معرّف المستخدم فقط). أي خطأ غير عابر (قاعدة
// عمل، تحقّق، إلخ) يُرمى فوراً بلا أي إعادة محاولة.
const mongoose = require('mongoose');

// 🛡️ fix/lucky-txn-batching: رُصِد فعلياً تحت اختبار تزامن (5 مستخدمين على نفس صندوق جوائز
// الفئة الواحد) أن إعادة المحاولة تعمل فعلاً (hasErrorLabel يكتشف TransientTransactionError
// بنجاح) لكن MAX_ATTEMPTS=6 غير كافٍ إطلاقاً لتضارب 5 جهات على مستند واحد مشترك — فتُستنفَد
// المحاولات (يُرمى الخطأ للعميل) رغم تبقّي مهلة زمنية إجمالية كبيرة (MAX_TOTAL_MS الحوكم
// الفعلي الوحيد عملياً). رُفِع الحد الأقصى، وأُضيف jitter عشوائي لكل تأخير كي لا تتصادم
// المحاولات المُعاد جدولتها لنفس المجموعة من الجهات على نفس التوقيت بالضبط في كل دورة
const MAX_ATTEMPTS = 30;
const MAX_TOTAL_MS = 20000; // هامش أمان فوق أسوأ حالة رُصِدت فعلياً (~14.5s تحت كمون اصطناعي قاسٍ جداً) ودون حد Atlas (60s) بكثير
const RETRY_BACKOFF_MS = [20, 50, 100, 200, 400, 800];

function backoffWithJitter(attempt) {
    const base = RETRY_BACKOFF_MS[Math.min(attempt - 1, RETRY_BACKOFF_MS.length - 1)];
    return Math.round(base * (0.5 + Math.random()));
}

function isTransientTxnError(err) {
    if (err && err.retryable === true) return true; // ✅ fix/lucky-txn-batching: إشارة إعادة محاولة صريحة يدوية (راجع أدناه)
    if (err && typeof err.hasErrorLabel === 'function' && err.hasErrorLabel('TransientTransactionError')) return true;
    // 🛡️ fix/lucky-txn-batching: hasErrorLabel() لا يكتشفها أحياناً رغم وجودها فعلياً بـ
    // errorLabels (رُصِد تحت تضارب كتابة حقيقي 5 مستخدمين متزامنين — راجع تقرير القياس)؛
    // errorLabels نفسها مصدر الحقيقة الذي يعتمده hasErrorLabel داخلياً، ففحصها مباشرة أضمن
    return !!(err && Array.isArray(err.errorLabels) && err.errorLabels.includes('TransientTransactionError'));
}

/**
 * ينفّذ fn(session) ضمن معاملة Mongo حقيقية (startTransaction/commitTransaction/abortTransaction
 * يدوياً، لا withTransaction) — يُعيد المحاولة فقط عند خطأ عابر مُصنَّف صراحة
 * TransientTransactionError، حتى MAX_ATTEMPTS أو MAX_TOTAL_MS أيهما أسبق. logContext بيانات
 * تشخيصية غير حساسة فقط (batchId, userId كمعرّف فقط, units).
 *
 * 🛡️ fix/lucky-txn-batching: fn قد يرمي خطأً بعلامة `{ retryable: true }` صراحة (مثلاً تضارب
 * كتابة على صندوق الجوائز اكتُشف بتحديث شرطي $gte عاد بلا مطابقة — ليس TransientTransactionError
 * بمعيار السائق نفسه، لكنه يستحق نفس إعادة المحاولة بجلسة جديدة وبيانات طازجة).
 *
 * logContext.timings (اختياري): كائن تملأه fn أثناء التنفيذ (قراءة/سحوبات/كل كتابة) — يُسجَّل
 * كاملاً بسطر [MONEY TXN] واحد عند الالتزام الناجح فقط لو DEBUG_LUCKY_TXN=true (لا ضجيج إنتاج
 * افتراضياً؛ يُفعَّل فقط لقياس الأداء — راجع scripts/measure-lucky-txn-timing.js)
 */
async function runMoneyTransaction(fn, logContext = {}) {
    const startedAt = Date.now();
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        if (attempt > 1 && Date.now() - startedAt > MAX_TOTAL_MS) break;
        const session = await mongoose.startSession();
        const attemptStartedAt = Date.now();
        let committed = false;
        try {
            session.startTransaction();
            const result = await fn(session);
            await session.commitTransaction();
            committed = true;
            if (process.env.DEBUG_LUCKY_TXN === 'true') {
                console.error('[MONEY TXN] التزمت', JSON.stringify({
                    ...logContext, attempt, committed: true,
                    txnMs: Date.now() - attemptStartedAt, totalMs: Date.now() - startedAt
                }));
            }
            return result;
        } catch (err) {
            lastError = err;
            const transient = isTransientTxnError(err);
            // ✅ يُسجَّل هنا فقط الخطأ العابر (الاشتباه الحقيقي بالإنتاج) — خطأ عمل عادي
            // (رصيد غير كافٍ، مفتاح دفعة مكرر، إلخ) يُرمى مباشرة بلا ضجيج سجلّ؛ معالج
            // gift:combo بـsocketService.js يُسجِّله هو بصيغته الخاصة عند الحاجة فقط
            if (transient) {
                console.error('[MONEY TXN] فشلت محاولة عابرة', JSON.stringify({
                    ...logContext, attempt, maxAttempts: MAX_ATTEMPTS,
                    code: err && err.code, codeName: err && err.codeName,
                    retryable: err && err.retryable === true,
                    txnMs: Date.now() - attemptStartedAt, totalMs: Date.now() - startedAt,
                    message: err && err.message
                }));
            }
            if (!transient) throw err;
            if (attempt < MAX_ATTEMPTS) {
                await new Promise((r) => setTimeout(r, backoffWithJitter(attempt)));
            }
        } finally {
            if (!committed) { try { await session.abortTransaction(); } catch (_) { /* قد تكون أُجهضت فعلاً من الخادم */ } }
            await session.endSession();
        }
    }
    throw lastError || new Error('فشلت المعاملة المالية دون سبب معروف');
}

module.exports = { runMoneyTransaction };
