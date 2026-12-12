const mongoose = require('mongoose');

// ✅ feat/lucky-gifts: إجمالي ربح مستخدم واحد من فئة هدية محظوظة واحدة خلال يوم تقويمي واحد
// (بتوقيت UTC) — يُستخدَم لفرض dailyWinCap لكل فئة. مفتاح فريد {user, tier, date} يمنع أي
// تكرار؛ totalWin يزداد ذرّياً فقط (راجع luckyGiftEngine.reserveWin)
const luckyGiftDailyCapSchema = new mongoose.Schema({
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    tier: { type: String, enum: ['normal', 'medium', 'premium'], required: true },
    date: { type: String, required: true }, // YYYY-MM-DD (UTC)
    totalWin: { type: Number, default: 0, min: 0 }
}, { timestamps: true });

luckyGiftDailyCapSchema.index({ user: 1, tier: 1, date: 1 }, { unique: true });

luckyGiftDailyCapSchema.statics.todayKey = function () {
    return new Date().toISOString().slice(0, 10);
};

luckyGiftDailyCapSchema.statics.getOrCreate = async function (userId, tier, date, session) {
    return this.findOneAndUpdate(
        { user: userId, tier, date },
        { $setOnInsert: { user: userId, tier, date, totalWin: 0 } },
        { upsert: true, new: true, setDefaultsOnInsert: true, session }
    );
};

module.exports = mongoose.model('LuckyGiftDailyCap', luckyGiftDailyCapSchema);
