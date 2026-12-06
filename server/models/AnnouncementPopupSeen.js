// ملف: server/models/AnnouncementPopupSeen.js
// ✅ feat/announcement-popups: حالة "شوهدت" لكل (مستخدم، نافذة) — تُخزَّن بالخادم (لا
// localStorage، بعكس تذكير الدخول اليومي الذي يحتاج "إعادة لاحقة" بسيطة فقط) لأن التكرار هنا
// (once_per_user/once_per_day) يجب أن يصمد عبر الأجهزة/الجلسات. سطر واحد فريد لكل زوج —
// upsert ذرّي عند أول عرض فعلي (راجع markPopupSeen بـannouncementPopupController.js)
const mongoose = require('mongoose');

const announcementPopupSeenSchema = new mongoose.Schema({
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    popup: { type: mongoose.Schema.Types.ObjectId, ref: 'AnnouncementPopup', required: true },
    lastSeenAt: { type: Date, required: true },
    seenCount: { type: Number, default: 1 }
}, { timestamps: true });

announcementPopupSeenSchema.index({ user: 1, popup: 1 }, { unique: true });

module.exports = mongoose.model('AnnouncementPopupSeen', announcementPopupSeenSchema);
