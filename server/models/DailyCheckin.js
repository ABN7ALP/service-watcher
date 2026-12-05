// ملف: server/models/DailyCheckin.js
// ✅ feat/daily-checkin: حالة دورة الدخول اليومي لكل مستخدم — مستند واحد لكل مستخدم (user فريد).
// day: اليوم التالي المستحق (1-7) — يُحدَّث بعد كل مطالبة ناجحة لليوم التالي، لا اليوم المُطالَب
// به (راجع dailyCheckinController.claim للمنطق الكامل). lastClaimDate/lastCoinClaimDate تُخزَّن
// كبداية يوم دمشق (راجع poolWeek.js) لا الوقت الفعلي للمطالبة — يبسّط كل مقارنات "نفس اليوم"
const mongoose = require('mongoose');

const dailyCheckinSchema = new mongoose.Schema({
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    day: { type: Number, min: 1, max: 7, default: 1 },
    lastClaimDate: { type: Date, default: null },
    // ✅ آخر يوم دمشق مُنِح فيه هذا المستخدم فعلياً مكافأة كوينز حقيقية من الدخول اليومي —
    // يُستخدَم حصراً لفحص "حساب واحد لكل ربط جهاز/محفظة" (راجع linkageService.areLinked
    // بـdailyCheckinController.claim)، منفصل عن lastClaimDate العام (قد يُطالِب بيوم XP/فقاعة
    // بلا أي صلة بهذا الحقل)
    lastCoinClaimDate: { type: Date, default: null }
}, { timestamps: true });

module.exports = mongoose.model('DailyCheckin', dailyCheckinSchema);
