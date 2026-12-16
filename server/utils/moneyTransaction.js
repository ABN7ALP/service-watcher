// ملف: moneyTransaction.js
// 🛡️ هوت فيكس إنتاج (PR #200 review — بند 0): الإنتاج أظهر NoSuchTransaction (كود 251،
// errorLabels:['TransientTransactionError']) يصل فعلياً لمعالج gift:combo رغم استخدام
// session.withTransaction() — الذي يُفترَض أن يُعيد المحاولة داخلياً عند أي خطأ عابر. بدل
// الاعتماد على إعادة المحاولة الضمنية (صندوق أسود بلا رؤية لعدد المحاولات/التوقيت)، هذا الملف
// يُنفِّذ إعادة محاولة صريحة: حد أقصى للمحاولات + مهلة زمنية إجمالية، مع سطر سجلّ واحد لكل
// محاولة فاشلة (بلا أي URI أو بيانات شخصية — معرّف المستخدم فقط). أي خطأ غير عابر (قاعدة
// عمل، تحقّق، إلخ) يُرمى فوراً بلا أي إعادة محاولة.
const mongoose = require('mongoose');

const MAX_ATTEMPTS = 6;
const MAX_TOTAL_MS = 15000;
const RETRY_BACKOFF_MS = [20, 50, 100, 200, 400, 800];

function isTransientTxnError(err) {
    return !!(err && typeof err.hasErrorLabel === 'function' && err.hasErrorLabel('TransientTransactionError'));
}

/**
 * ينفّذ fn(session) ضمن معاملة Mongo حقيقية (startTransaction/commitTransaction/abortTransaction
 * يدوياً، لا withTransaction) — يُعيد المحاولة فقط عند خطأ عابر مُصنَّف صراحة
 * TransientTransactionError، حتى MAX_ATTEMPTS أو MAX_TOTAL_MS أيهما أسبق. logContext بيانات
 * تشخيصية غير حساسة فقط (batchId, userId كمعرّف فقط, units).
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
                    txnMs: Date.now() - attemptStartedAt, totalMs: Date.now() - startedAt,
                    message: err && err.message
                }));
            }
            if (!transient) throw err;
            if (attempt < MAX_ATTEMPTS) {
                await new Promise((r) => setTimeout(r, RETRY_BACKOFF_MS[Math.min(attempt - 1, RETRY_BACKOFF_MS.length - 1)]));
            }
        } finally {
            if (!committed) { try { await session.abortTransaction(); } catch (_) { /* قد تكون أُجهضت فعلاً من الخادم */ } }
            await session.endSession();
        }
    }
    throw lastError || new Error('فشلت المعاملة المالية دون سبب معروف');
}

module.exports = { runMoneyTransaction };
