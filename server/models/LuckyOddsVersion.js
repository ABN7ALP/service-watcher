const mongoose = require('mongoose');
const crypto = require('crypto');

// 🛡️ feat/lucky-integrity-jackpot (بند A2+A3): جدول احتمالات فئة هدية حظ واحد — ppm صحيح
// (أجزاء من مليون، لا نسب مئوية عشرية قابلة لخطأ تقريب)، نسخة غير قابلة للتعديل أبداً بعد
// إنشائها (لا مسار update على هذا النموذج إطلاقاً بكل الكود — فقط create، راجع
// adminController.updateLuckyGiftTiers). كل سحبة تُسجِّل tableVersion بالضبط (LuckyGiftLog)
// فيبقى بالإمكان التحقق لاحقاً من أن الجدول وقت السحبة طابق المعلَن بصفحة القواعد حرفياً
const oddsRowSchema = new mongoose.Schema({
    multiplier: { type: Number, required: true, min: 0 },
    ppm: { type: Number, required: true, min: 0 } // جزء من 1,000,000
}, { _id: false });

const luckyOddsVersionSchema = new mongoose.Schema({
    tier: { type: String, enum: ['normal', 'medium', 'premium'], required: true, index: true },
    version: { type: Number, required: true }, // تسلسلي لكل tier بدءاً من 1
    kind: { type: String, enum: ['base', 'luckyHour'], default: 'base', index: true }, // ✅ بند C: جدول منفصل لساعة الحظ
    odds: { type: [oddsRowSchema], required: true },
    hostPct: { type: Number, required: true },
    roomPct: { type: Number, required: true },
    poolPct: { type: Number, required: true },
    rtpPpm: { type: Number, required: true }, // RTP محسوبة = مجموع(multiplier×ppm)/1,000,000، بوحدة ppm نفسها
    reason: { type: String, required: true, trim: true, minlength: 1 },
    sha256: { type: String, required: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null }, // null = ترحيل تلقائي من القيم الافتراضية القديمة (لا إداري نفَّذه)
    active: { type: Boolean, default: true, index: true } // ✅ آخر نسخة active=true لكل (tier,kind) هي الحالية — لا تُعدَّل القيمة، فقط تُنشَأ نسخة جديدة وتُطفَأ السابقة ذرّياً
}, { timestamps: true });

luckyOddsVersionSchema.index({ tier: 1, kind: 1, version: -1 });

function computeSha256(payload) {
    return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

luckyOddsVersionSchema.statics.computeSha256 = computeSha256;

luckyOddsVersionSchema.statics.getActive = async function (tier, kind = 'base') {
    return this.findOne({ tier, kind, active: true }).sort({ version: -1 });
};

// ✅ ينشئ نسخة جديدة ويُطفئ كل نسخة سابقة لنفس (tier,kind) بنفس اللحظة — لا نافذة يرى فيها
// طلب متزامن نسختين active معاً (ليس مساراً مالياً عالي التزامن أصلاً: حفظ إداري نادر فقط)
luckyOddsVersionSchema.statics.createVersion = async function ({ tier, kind = 'base', odds, hostPct, roomPct, poolPct, rtpPpm, reason, createdBy }) {
    const last = await this.findOne({ tier, kind }).sort({ version: -1 });
    const version = last ? last.version + 1 : 1;
    const payload = { tier, kind, version, odds, hostPct, roomPct, poolPct, rtpPpm };
    const sha256 = computeSha256(payload);
    await this.updateMany({ tier, kind, active: true }, { $set: { active: false } });
    const created = await this.create({ tier, kind, version, odds, hostPct, roomPct, poolPct, rtpPpm, reason, sha256, createdBy, active: true });
    return created;
};

module.exports = mongoose.model('LuckyOddsVersion', luckyOddsVersionSchema);
