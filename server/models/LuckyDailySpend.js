const mongoose = require('mongoose');

// 🛡️ feat/lucky-integrity-jackpot (بند A7): عدّاد إنفاق هدايا الحظ اليومي لكل مستخدم — يوم
// تقويمي UTC (day: 'YYYY-MM-DD')، يُستهلَك ذرّياً بـ$inc ضمن معاملة المستدعي قبل أي خصم فعلي
// (راجع luckySpendLimit.js). يحظر الشراء فقط لو تجاوز سقف المستخدم — لا علاقة له بأي ربح
const luckyDailySpendSchema = new mongoose.Schema({
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    day: { type: String, required: true }, // 'YYYY-MM-DD' بتوقيت UTC
    spentCoins: { type: Number, default: 0, min: 0 }
}, { timestamps: true });

luckyDailySpendSchema.index({ user: 1, day: 1 }, { unique: true });

luckyDailySpendSchema.statics.todayKey = function () {
    return new Date().toISOString().slice(0, 10);
};

luckyDailySpendSchema.statics.getOrCreate = async function (userId, day, session) {
    return this.findOneAndUpdate(
        { user: userId, day },
        { $setOnInsert: { user: userId, day, spentCoins: 0 } },
        { upsert: true, new: true, setDefaultsOnInsert: true, session }
    );
};

module.exports = mongoose.model('LuckyDailySpend', luckyDailySpendSchema);
