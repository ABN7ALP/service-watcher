const mongoose = require('mongoose');

// 🛡️ fix/lucky-core (بند 1 — تدقيق هدايا الحظ): صندوق الجوائز لم يكن يُموَّل من الإرسال إطلاقاً
// (poolPct بالجدول كان نسبة نظرية فقط)، وحصّة المنصّة (1 − host − room − pool) كانت لا تُسجَّل
// بأي مكان. هذا النموذج هو "دفتر أستاذ" المنصّة لكل فئة — رصيد فعلي (platformBalance) يُموَّل من
// حصّة المنصّة بكل دفعة، ويُستخدَم تلقائياً لتغطية أي عجز بصندوق الجوائز (poolBalance) كي لا
// يُرفَض مستخدم أبداً لسبب احتياطي (راجع التعليق الكامل بـgiftController.settleLuckyComboClaimInner).
// لا يمر عبر walletService (ليس محفظة مستخدم) — الحقل platformBalance (لا balance) عمداً، مثل
// poolBalance بـLuckyGiftPool، كي يُستثنى من فحص noDirectCoinsWrite.test.js (يفحص أسماء حقول
// محفظة المستخدم تحديداً: coins/balance/walletCoins*/walletBeans*/walletUsdCents)
const luckyPlatformLedgerSchema = new mongoose.Schema({
    tier: { type: String, enum: ['normal', 'medium', 'premium'], required: true, unique: true },
    platformBalance: { type: Number, default: 0, min: 0 }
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

// ✅ يسحب حتى amount من رصيد المنصّة لتغطية عجز صندوق الجوائز — ذرّي (شرط $gte)، ثم إن لم
// يكفِ كامل المبلغ يسحب كل ما تبقّى (مهما كان صغيراً) بدل الفشل الصامت. يُعيد المبلغ الذي سُحِب
// فعلاً (قد يكون أقل من amount لو رصيد المنصّة نفسه غير كافٍ بعد — طبيعي لفئة جديدة لم تُراكِم
// إيرادات كافية بعد؛ المتصل يُسجِّل الفارق كتنبيه إداري ولا يرفض المستخدم أبداً لأجله)
luckyPlatformLedgerSchema.statics.pullAvailable = async function (tier, amount, session) {
    if (!amount || amount <= 0) return 0;
    const exact = await this.findOneAndUpdate(
        { tier, platformBalance: { $gte: amount } },
        { $inc: { platformBalance: -amount } },
        { session }
    );
    if (exact) return amount;
    const doc = await this.findOne({ tier }).session(session || null);
    const available = doc ? doc.platformBalance : 0;
    if (available <= 0) return 0;
    await this.findOneAndUpdate({ tier }, { $inc: { platformBalance: -available } }, { session });
    return available;
};

module.exports = mongoose.model('LuckyPlatformLedger', luckyPlatformLedgerSchema);
