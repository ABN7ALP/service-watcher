// ملف: server/models/DailyCheckinConfig.js
// ✅ feat/daily-checkin: إعدادات هدايا الدخول اليومي — مستند واحد فقط (singleton، لا حاجة
// لمعرّف ثابت، findOne بلا شرط يكفي ويُنشأ تلقائياً بأول قراءة لو غاب — راجع getOrCreate).
// جدول افتراضي يدور كل 7 أيام، فوقه حملات (رمضان مثلاً) بتاريخين ولون/هدايا خاصة، وأيام
// خاصة (العيد) تستبدل هدية ذلك اليوم فقط. الأولوية: يوم خاص ← حملة ← الجدول الافتراضي
// (راجع server/utils/dailyCheckinRewards.js لمنطق الحل الفعلي)
const mongoose = require('mongoose');

// 🛡️ نفس نمط isAllowedCosmeticAssetUrl بـCosmeticItem.js — يمنع حقن أي مسار/رابط غير موثوق
// بحقل اللون (hex سداسي فقط، يصل كـstyle مباشرة بالعميل — نفس سطح الحماية المطلوب لـtextColor هناك)
function isValidHexColor(v) {
    if (v === null || v === undefined || v === '') return true;
    return typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v);
}

// ✅ هدية واحدة — نوع واحد من ثلاثة فقط لكل هدية (لا دمج أنواع بنفس الصف، مطابقة المواصفة
// حرفياً: "Reward types: xp | coins | cosmetic"). الحقول غير ذات الصلة بالنوع المختار تبقى
// غائبة تماماً (لا قيم افتراضية مضلِّلة كـ0 لنوع لا يُستخدمها إطلاقاً)
const rewardSchema = new mongoose.Schema({
    type: { type: String, enum: ['xp', 'coins', 'cosmetic'], required: true },
    xpAmount: { type: Number, min: 0, max: 100000 },
    // ✅ "سقف لكل هدية" بالمواصفة — هذا الحقل هو ذلك السقف/المبلغ المحدَّد من الأدمن مباشرة
    coinsAmount: { type: Number, min: 0, max: 100000000 },
    cosmeticType: { type: String, enum: ['bubble', 'entrance', 'frame'] },
    // ✅ CosmeticItem لـbubble/entrance، ProfileFrame لـframe — refPath غير مستخدَم عمداً (لا
    // حاجة لـpopulate تلقائي هنا، dailyCheckinController يحسم النوع المطلوب بنفسه عبر cosmeticType)
    cosmeticItem: { type: mongoose.Schema.Types.ObjectId },
    cosmeticDays: { type: Number, min: 1, max: 365 },
    // ✅ تسمية اختيارية تظهر بالنافذة ("مضاعفة!"، "جائزة العيد الكبرى") — بديل عرض فقط، لا
    // تؤثر على منطق المنح إطلاقاً
    label: { type: String, maxlength: 60, default: '' }
}, { _id: false });

// ✅ 7 صفوف بالضبط (يوم1-يوم7) — تحقّق على مستوى المخطط الأب (cycleValidator) بدل سماح
// بمصفوفة بأي طول هنا، يمنع حالة "حملة بـ5 أيام فقط" الناقصة بصمت
const campaignSchema = new mongoose.Schema({
    name: { type: String, required: true, maxlength: 60 },
    from: { type: Date, required: true },
    to: { type: Date, required: true },
    title: { type: String, maxlength: 80, default: '' },
    themeColors: {
        primary: { type: String, validate: { validator: isValidHexColor, message: 'لون غير صالح (hex سداسي)' }, default: '#a855f7' },
        secondary: { type: String, validate: { validator: isValidHexColor, message: 'لون غير صالح (hex سداسي)' }, default: '#fbbf24' }
    },
    rewards: {
        type: [rewardSchema],
        validate: { validator: (arr) => arr.length === 7, message: 'يجب أن تحتوي الحملة على 7 هدايا بالضبط' }
    }
}, { _id: true, timestamps: false });

const specialDaySchema = new mongoose.Schema({
    // ✅ تاريخ التقويم فقط (لا وقت) — يُقارَن بمطابقة "نفس يوم دمشق التقويمي" بوقت المطالبة
    // (راجع isSameDamascusCalendarDay بـdailyCheckinRewards.js)، لا بمدى زمني كالحملة
    date: { type: Date, required: true },
    label: { type: String, maxlength: 60, default: '' },
    reward: { type: rewardSchema, required: true }
}, { _id: true, timestamps: false });

// 🛡️ مراجعة PR: الجدول الافتراضي المبدئي كان كوينز متصاعدة حتى 500 — يتجاوز سقف الأمان
// الجديد (200/مكافأة، 1000/دورة كاملة، راجع validateCheckinRewardCaps بـadminController.js)
// بمراحل. الافتراضي الآمن الآن: XP لأغلب الأيام، كوينز صغيرة (20-50) فقط باليومين 6-7 —
// لا عنصر تجميلي افتراضي هنا (لا معرّف CosmeticItem/ProfileFrame حقيقي معروف وقت البذر
// التلقائي؛ الأدمن يضيف مكافأة تجميلية بنفسه من الواجهة متى توفّر عنصر فعلي لربطه)
const DEFAULT_CYCLE_SEED = [
    { type: 'xp', xpAmount: 50 },
    { type: 'xp', xpAmount: 80 },
    { type: 'xp', xpAmount: 100 },
    { type: 'xp', xpAmount: 120 },
    { type: 'xp', xpAmount: 150 },
    { type: 'coins', coinsAmount: 20 },
    { type: 'coins', coinsAmount: 50, label: 'جائزة الأسبوع' }
];

const dailyCheckinConfigSchema = new mongoose.Schema({
    // 🛡️ fix/checkin-admin-simple: اكتُشف أثناء الاختبار الفعلي — findOneAndUpdate بـupsert:true
    // + runValidators:true يُحقِّق مخططات المستند حتى لو كان الحقل غائباً عن التحديث نفسه (يتحقّق
    // من احتمال الإدراج قبل معرفة إن كان تحديثاً فعلياً)؛ بلا default هنا كانت أي PUT جزئي لا
    // يلمس defaultCycle (مثلاً حفظ حملة/يوم خاص فقط) تفشل بخطأ "7 هدايا بالضبط" زائفاً دوماً —
    // default = نفس بذرة الإنشاء الأول يرضي هذا التحقّق الافتراضي ويطابق الدلالة الفعلية معاً
    defaultCycle: {
        type: [rewardSchema],
        default: () => DEFAULT_CYCLE_SEED,
        validate: { validator: (arr) => arr.length === 7, message: 'يجب أن يحتوي الجدول الافتراضي على 7 هدايا بالضبط' }
    },
    campaigns: { type: [campaignSchema], default: [] },
    specialDays: { type: [specialDaySchema], default: [] },
    // ✅ "المدة قابلة للتعديل من الأدمن" بالمواصفة — مدة الصمت بعد إغلاق النافذة بـ× قبل
    // إمكانية ظهورها من جديد بنفس الجلسة (فتح لاحق للتطبيق)
    popupReappearMinutes: { type: Number, min: 1, max: 1440, default: 60 }
}, { timestamps: true });

// ✅ منع أكثر من مستند واحد فعلياً — getOrCreate وحدها نقطة الدخول الآمنة (لا findOne/create
// مباشر من أي كود آخر)؛ فهرس فريد على حقل ثابت يضمن ذلك حتى عند سباق إنشاء نادر
dailyCheckinConfigSchema.index({ singleton: 1 }, { unique: true });
dailyCheckinConfigSchema.add({ singleton: { type: String, default: 'singleton' } });

// ✅ نقطة الدخول الوحيدة — تُنشئ المستند الوحيد بإعدادات افتراضية معقولة لو غاب تماماً (أول
// تشغيل)، وإلا تُعيد الموجود كما هو. upsert ذرّي (لا race حتى لو استدعتها طلبات متزامنة أول مرة)
dailyCheckinConfigSchema.statics.getOrCreateConfig = async function () {
    return this.findOneAndUpdate(
        { singleton: 'singleton' },
        { $setOnInsert: { singleton: 'singleton', defaultCycle: DEFAULT_CYCLE_SEED, campaigns: [], specialDays: [] } },
        { upsert: true, new: true, setDefaultsOnInsert: true }
    );
};

module.exports = mongoose.model('DailyCheckinConfig', dailyCheckinConfigSchema);
