// ملف: server/models/AnnouncementPopup.js
// ✅ feat/announcement-popups: نافذة إعلان منبثقة يُنشئها الأدمن — صورة (Cloudinary) + عنوان/نص
// اختياريان + إجراء نقر اختياري (مسار داخل التطبيق فقط، لا روابط خارجية إطلاقاً) + استهداف
// جمهور + مدى تاريخين + تكرار الظهور + أولوية. حالة "شوهدت" لكل مستخدم تُخزَّن بمستند منفصل
// (AnnouncementPopupSeen) لا هنا — راجع announcementPopupEligibility.js لمنطق الأهلية الفعلي
const mongoose = require('mongoose');

// ✅ أنواع الإجراء الوحيدة المسموحة — كلها مسارات داخل التطبيق فقط (لا external URL إطلاقاً،
// يمنع تماماً أي احتمال فتح رابط خبيث من نافذة إعلان بلوحة الإدارة — راجع validateActionTarget
// بـannouncementPopupController.js للتحقّق من وجود الهدف فعلياً وقت الحفظ)
const ACTION_TYPES = ['none', 'room', 'profile', 'shop', 'recharge', 'fanclub'];
// ✅ الأنواع التي تحتاج targetId فعلياً (معرّف غرفة/ملف شخصي حقيقي)؛ البقية (shop/recharge/
// fanclub/none) إجراء ثابت بلا أي معرّف — targetId يُرفَض لو أُرسل معها (راجع التحقّق بالكنترولر)
const ACTION_TYPES_REQUIRING_TARGET = ['room', 'profile'];

const actionSchema = new mongoose.Schema({
    type: { type: String, enum: ACTION_TYPES, default: 'none' },
    // ✅ نص خام — معرّف Mongo (غرفة) أو معرّف Mongo/customId (ملف شخصي)، يُتحقَّق من
    // الصيغة+الوجود الفعلي بالكنترولر وقت الحفظ فقط، لا هنا (المخطط لا يعرف نوع targetId سلفاً)
    targetId: { type: String, default: '' }
}, { _id: false });

const audienceEnum = ['all', 'new_accounts', 'female', 'male'];
const frequencyEnum = ['once_per_user', 'once_per_day'];
// ✅ feat/popup-transparent-media: "بطاقة" (الشكل الحالي) أو "بلا خلفية" (الوسائط تطفو فوق
// الشاشة المعتمة مباشرة بلا صندوق — راجع buildAnnouncementPopupTransparent بالعميل)
const shapeEnum = ['card', 'transparent'];

const announcementPopupSchema = new mongoose.Schema({
    // ✅ الصورة اختيارية — بلا صورة تُعرض بطاقة مدمجة بالعنوان/النص فقط (راجع showAnnouncementPopupModal)
    imageUrl: { type: String, default: '' },
    // ✅ JPG لا يملك قناة ألفا إطلاقاً (الصيغة نفسها) — يُحسَب وقت الرفع من توقيع البايتات
    // الحقيقي (detectRealFileType)، لا امتداد/mimetype مُرسَل من العميل؛ يُستخدَم بشكل='بلا خلفية'
    // فقط لعرض الصورة بزوايا دائرية بدل "تعويمها" (لا معنى لتعويم مستطيل معتم على المشهد)
    imageIsOpaque: { type: Boolean, default: false },
    shape: { type: String, enum: shapeEnum, default: 'card' },
    // ✅ فيديو شفاف قصير (نفس تنسيق الألفا المكدَّس وعارض WebGL المستخدَمين لفيديو الهدايا —
    // راجع stackedAlphaVideoRenderer.js)؛ بديل اختياري للصورة، لا يُستخدَم إلا بشكل='بلا خلفية'
    videoUrl: { type: String, default: '' },
    // ✅ إطار ثابت مُولَّد من Cloudinary وقت رفع الفيديو — يُعرَض بديلاً عن الفيديو تلقائياً حين
    // لا يدعم المتصفح WebGL أو بوضع الأجهزة الضعيفة/الخفيف (راجع "lite mode" بملاحظات المهمة)
    videoPosterUrl: { type: String, default: '' },
    title: { type: String, maxlength: 80, default: '' },
    text: { type: String, maxlength: 300, default: '' },
    // ✅ نص زر الإجراء — يُعرض فقط لو action.type !== 'none' (راجع العميل)؛ الأدمن يُخصِّصه، "اذهب" افتراضياً
    buttonLabel: { type: String, maxlength: 30, default: 'اذهب' },
    action: { type: actionSchema, default: () => ({ type: 'none', targetId: '' }) },
    audience: { type: String, enum: audienceEnum, default: 'all' },
    from: { type: Date, required: true },
    to: { type: Date, required: true },
    frequency: { type: String, enum: frequencyEnum, default: 'once_per_day' },
    priority: { type: Number, min: 0, max: 1000, default: 0 },
    enabled: { type: Boolean, default: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }
}, { timestamps: true });

// ✅ "to بعد from" — تحقّق مخطط عام (رسالة عربية)، يمنع حفظ مدى تاريخين مقلوب بصمت
announcementPopupSchema.pre('validate', function (next) {
    if (this.from && this.to && this.to <= this.from) {
        this.invalidate('to', 'تاريخ النهاية يجب أن يكون بعد تاريخ البداية');
    }
    next();
});

announcementPopupSchema.index({ enabled: 1, from: 1, to: 1 });
announcementPopupSchema.index({ priority: -1, createdAt: -1 });

const AnnouncementPopup = mongoose.model('AnnouncementPopup', announcementPopupSchema);
module.exports = AnnouncementPopup;
module.exports.ACTION_TYPES = ACTION_TYPES;
module.exports.ACTION_TYPES_REQUIRING_TARGET = ACTION_TYPES_REQUIRING_TARGET;
module.exports.AUDIENCE_TYPES = audienceEnum;
module.exports.FREQUENCY_TYPES = frequencyEnum;
module.exports.SHAPE_TYPES = shapeEnum;
