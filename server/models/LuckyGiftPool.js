const mongoose = require('mongoose');

// ✅ feat/lucky-gifts: صندوق جوائز واحد لكل فئة (normal/medium/premium) — ليس محفظة مستخدم،
// لا يمر عبر walletService (لذا الحقل poolBalance لا balance — يُستثنى صراحة من فحص
// noDirectCoinsWrite.test.js الذي يفحص حقول محفظة المستخدم فقط). لا يمكن أن يصبح سالباً أبداً
// (شرط $gte ذرّي بكل خصم عند الربح + الاعتماد على اكتشاف Mongo الحقيقي لتضارب الكتابة + إعادة
// محاولة withTransaction التلقائية عند قراءتين متزامنتين لنفس المستند — نفس نمط purchaseFrame،
// راجع luckyGiftEngine.js). seed يُضبَط من لوحة الإدارة فقط (لا قيمة ثابتة بالكود)
const luckyGiftPoolSchema = new mongoose.Schema({
    tier: { type: String, enum: ['normal', 'medium', 'premium'], required: true, unique: true },
    poolBalance: { type: Number, default: 0, min: 0 }
}, { timestamps: true });

luckyGiftPoolSchema.statics.getOrCreate = async function (tier, session) {
    return this.findOneAndUpdate(
        { tier },
        { $setOnInsert: { tier, poolBalance: 0 } },
        { upsert: true, new: true, setDefaultsOnInsert: true, session }
    );
};

module.exports = mongoose.model('LuckyGiftPool', luckyGiftPoolSchema);
