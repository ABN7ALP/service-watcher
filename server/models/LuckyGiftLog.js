const mongoose = require('mongoose');

// 🛡️ feat/lucky-integrity-jackpot: سجلّ كل سحبة حظ — يحمل الآن كل مُدخَلات provably-fair
// (tableVersion/serverSeedHash/clientSeed/nonce/roll) لازمة لاحقاً للتحقّق المستقل (راجع
// luckyVerifyController.verifyDraw)، لا فقط النتيجة. drawnMultiplier/paidMultiplier متساويان
// دوماً الآن (لا تخفيض بعد السحب بعد اليوم — راجع luckyGiftEngine.js)؛ أُبقي الحقلان معاً فقط
// لتوافق العميل القديم الذي يقرأ downgraded = paidMultiplier !== drawnMultiplier
const luckyGiftLogSchema = new mongoose.Schema({
    sender: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    receiver: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    gift: { type: mongoose.Schema.Types.ObjectId, ref: 'Gift', required: true },
    tier: { type: String, enum: ['normal', 'medium', 'premium'], required: true },
    price: { type: Number, required: true }, // ✅ v2: السعر الكلي المُراهَن به لهذي السحبة الواحدة (سعر الوحدة × qty)، لا سعر الوحدة وحده
    qty: { type: Number, required: true, default: 1, min: 1 }, // ✅ v2 (ضغطة واحدة = سحبة واحدة): qty للعرض فقط — price أعلاه يتضمّنها بالفعل
    drawnMultiplier: { type: Number, required: true },
    paidMultiplier: { type: Number, required: true },
    winAmount: { type: Number, required: true },
    // 🛡️ fix/lucky-core (بند 6 — لوحة إدارة مبسّطة): حصّة المضيف/المنصّة الفعليتان لهذي الوحدة
    // بالضبط (لا نسبة الجدول وحدها) — تتيح تجميع "اليوم: المُرسَل/المدفوع للاعبين/حصّة
    // المضيف/إيراد المنصّة/RTP الفعلي" بنفس أسلوب luckyMonitoring.computeWindowStats الحالي
    hostShare: { type: Number, default: 0 },
    platformShare: { type: Number, default: 0 },
    room: { type: mongoose.Schema.Types.ObjectId, ref: 'VoiceRoom', default: null },
    // ✅ provably-fair — راجع provablyFair.js/LuckySeed.js
    tableVersion: { type: Number, required: true },
    serverSeedHash: { type: String, required: true },
    clientSeed: { type: String, required: true },
    nonce: { type: Number, required: true },
    roll: { type: Number, required: true }, // [0, 1,000,000)
    batchId: { type: String, default: null, index: true } // ✅ comboId لربط وحدات نفس دفعة كومبو
}, { timestamps: true });

luckyGiftLogSchema.index({ sender: 1, createdAt: -1 });

module.exports = mongoose.model('LuckyGiftLog', luckyGiftLogSchema);
