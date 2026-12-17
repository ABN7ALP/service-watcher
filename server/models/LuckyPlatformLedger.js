const mongoose = require('mongoose');

// 🛡️ fix/lucky-core (بند 1 — تدقيق هدايا الحظ): صندوق الجوائز لم يكن يُموَّل من الإرسال إطلاقاً
// (poolPct بالجدول كان نسبة نظرية فقط)، وحصّة المنصّة (1 − host − room − pool) كانت لا تُسجَّل
// بأي مكان. هذا النموذج هو "دفتر أستاذ" المنصّة لكل فئة — رصيد فعلي (platformBalance) يُموَّل من
// حصّة المنصّة بكل دفعة، ويُستخدَم تلقائياً لتغطية أي عجز بصندوق الجوائز (poolBalance) كي لا
// يُرفَض مستخدم أبداً لسبب احتياطي (راجع التعليق الكامل بـgiftController.settleLuckyComboClaimInner).
// لا يمر عبر walletService (ليس محفظة مستخدم) — الحقل platformBalance (لا balance) عمداً، مثل
// poolBalance بـLuckyGiftPool، كي يُستثنى من فحص noDirectCoinsWrite.test.js (يفحص أسماء حقول
// محفظة المستخدم تحديداً: coins/balance/walletCoins*/walletBeans*/walletUsdCents)
// 🛡️ مراجعة المالك على PR #203 (بند 2): لا حد أدنى 0 — عجز دفعة لا يغطيه الصندوق ولا هذا
// الدفتر معاً يُسجَّل هنا كرصيد سالب صريح (الفوز يُدفَع كاملاً دوماً رغم ذلك)، بدل إخفائه
// كـ"عجز متبقٍّ غير ممول" لا يظهر بأي حساب — هذا ما كان يكسر التسوية الحسابية سابقاً
// (راجع settleLuckyComboClaimInner: صندوق الجوائز لا يمكن أن يكون سالباً أبداً، لكن دفتر
// المنصّة هو سجلّ الدَّين الحقيقي ويجب أن يعكس العجز كاملاً)
const luckyPlatformLedgerSchema = new mongoose.Schema({
    tier: { type: String, enum: ['normal', 'medium', 'premium'], required: true, unique: true },
    platformBalance: { type: Number, default: 0 }
}, { timestamps: true });

luckyPlatformLedgerSchema.statics.getOrCreate = async function (tier, session) {
    return this.findOneAndUpdate(
        { tier },
        { $setOnInsert: { tier, platformBalance: 0 } },
        { upsert: true, new: true, setDefaultsOnInsert: true, session }
    );
};

// ✅ يُضيف حصّة المنصّة من دفعة إرسال واحدة — إضافة بحتة، بلا أي شرط (لا يمكن أن تفشل لنقص رصيد)
luckyPlatformLedgerSchema.statics.credit = async function (tier, amount, session) {
    if (!amount || amount <= 0) return;
    await this.findOneAndUpdate(
        { tier },
        { $inc: { platformBalance: amount }, $setOnInsert: { tier } },
        { upsert: true, setDefaultsOnInsert: true, session }
    );
};

// ✅ يسحب كامل amount من رصيد المنصّة لتغطية عجز صندوق الجوائز — دوماً المبلغ الكامل (لا سحب
// جزئي ولا فشل صامت)، حتى لو دفع الرصيد سالباً: هذا هو العجز الحقيقي غير المُغطّى، ويُسجَّل هنا
// بوضوح بدل أن "يختفي" من كل حساب (راجع تعليق الحقل أعلاه). يُعيد الرصيد بعد السحب كي يقرر
// المتصل هل يُطلِق تنبيه العجز الحرج (عندما يصبح الرصيد سالباً)
luckyPlatformLedgerSchema.statics.pull = async function (tier, amount, session) {
    if (!amount || amount <= 0) return { pulled: 0, resultingBalance: null };
    const doc = await this.findOneAndUpdate(
        { tier },
        { $inc: { platformBalance: -amount }, $setOnInsert: { tier } },
        { upsert: true, new: true, setDefaultsOnInsert: true, session }
    );
    return { pulled: amount, resultingBalance: doc.platformBalance };
};

module.exports = mongoose.model('LuckyPlatformLedger', luckyPlatformLedgerSchema);
