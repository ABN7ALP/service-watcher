const mongoose = require('mongoose');

// ✅ feat/lucky-gifts: سجلّ كل إرسال هدية محظوظة (مستقل عن GiftLog العادي — يحمل حقول القرعة
// نفسها: المضاعف المسحوب فعلياً، والمضاعف بعد أي تخفيض اضطراري بسبب نفاد الصندوق/السقف اليومي)
const luckyGiftLogSchema = new mongoose.Schema({
    sender: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    receiver: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    gift: { type: mongoose.Schema.Types.ObjectId, ref: 'Gift', required: true },
    tier: { type: String, enum: ['normal', 'medium', 'premium'], required: true },
    price: { type: Number, required: true },
    drawnMultiplier: { type: Number, required: true },
    paidMultiplier: { type: Number, required: true }, // ✅ بعد التخفيض لأكبر مضاعف يحتمله الصندوق/السقف
    winAmount: { type: Number, required: true },
    room: { type: mongoose.Schema.Types.ObjectId, ref: 'VoiceRoom', default: null }
}, { timestamps: true });

luckyGiftLogSchema.index({ sender: 1, createdAt: -1 });

module.exports = mongoose.model('LuckyGiftLog', luckyGiftLogSchema);
