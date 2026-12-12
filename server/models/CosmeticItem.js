// ملف: server/models/CosmeticItem.js
// ✅ feat/gift-fx-and-cosmetics-base: نموذج عام واحد لفقاعات الدردشة وإعلانات الدخول معاً —
// render الآن cssClass فقط (تصاميم CSS)، مع imageUrl/videoUrl اختياريين لاحقاً بلا أي تغيير
// بنيوي. source يحدد من أين يُمنح العنصر (شراء بالمتجر، هدية ترحيب تلقائية، نادي معجبين حسب
// المستوى، أو علاقة الثنائي مستقبلاً) — راجع server/utils/cosmeticResolver.js للأولوية بينها
const mongoose = require('mongoose');
const { isAllowedImageUrl } = require('../utils/mediaUrl');

// 🛡️ fix/user-image-safety: جوهر الفحص (Cloudinary سحابتنا أو فارغ) موحَّد الآن بـmediaUrl.js؛
// الإضافة الوحيدة هنا محليّة لأصول الإطار/الزخرفة فقط: مسار محلي ثابت (يبدأ بـ"/" وحيدة، بلا
// "..") يُخدَّم عبر express.static(public) — لا أصل خارجي آخر مشروع إطلاقاً لإطار/زخرفة فقاعة
function isAllowedCosmeticAssetUrl(url) {
    if (typeof url === 'string' && url.startsWith('/') && !url.startsWith('//') && !url.includes('..')) return true;
    return isAllowedImageUrl(url);
}

// 🛡️ feat/bubble-frames: textColor يصل كـstyle.color مباشرة بالعميل (app.js) — hex سداسي فقط
// (لا rgb()/اسم لون/أي شيء آخر قد يحمل محارف غريبة) يقفل أي سطح حقن محتمل عبر هذا الحقل
function isValidHexColor(v) {
    if (v === null || v === undefined || v === '') return true;
    return typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v);
}

// ✅ شريحتا الإطار (9-slice حدّي عبر border-image) والزخرفة الزاوية الواحدة — _id:false (لا
// حاجة لمعرّف مستقل لكل منهما، هما حقلان مضمَّنان بعنصر الفقاعة فقط). كلاهما اختياري بالكامل
// (default: undefined بأسفل بالمخطط الأب) — فقاعة بلا frame تستمر بمسارها الحالي (CSS فقط)
// بلا أي تغيير؛ العميل (app.js) يتحقق من url فعلياً قبل تطبيق أي نمط إطار
const frameSchema = new mongoose.Schema({
    url: {
        type: String,
        default: null,
        validate: { validator: isAllowedCosmeticAssetUrl, message: 'رابط صورة الإطار يجب أن يكون من Cloudinary الخاص بنا أو مساراً محلياً ثابتاً' }
    },
    slice: {
        top: { type: Number, min: 0, max: 200, default: 50 },
        right: { type: Number, min: 0, max: 200, default: 50 },
        bottom: { type: Number, min: 0, max: 200, default: 50 },
        left: { type: Number, min: 0, max: 200, default: 50 }
    },
    borderWidth: { type: Number, min: 0, max: 60, default: 18 },
    padY: { type: Number, min: 0, max: 40, default: 9 },
    padX: { type: Number, min: 0, max: 60, default: 16 },
    textColor: {
        type: String,
        default: null,
        validate: { validator: isValidHexColor, message: 'لون النص يجب أن يكون hex سداسي صالح (مثال: #fde68a)' }
    },
    // ✅ feat/bubble-frames-v2: مقاس لكل جهة مستقل (اختياري بالكامل — default:undefined يمنع
    // ظهوره لأي فقاعة لم تُحدِّده صراحة) لتصاميم إطارات غير متماثلة (تنين/قطة/جليد...) تحتاج
    // سماكة حدّ مختلفة لكل حافة بدل borderWidth الموحَّد الوحيد أعلاه. حضوره (رقم، لا null) هو
    // مفتاح التبديل الوحيد بالعميل (bubble-frame-render.js) بين المسارين — غيابه التام يبقي
    // أي فقاعة حالية (بلا scale) على مسارها الأصلي (borderWidth/padY/padX) بلا أي تغيير
    scale: { type: Number, min: 0.1, max: 2, default: undefined },
    // ✅ حشو مستقل لكل جهة (px) — يُستخدَم فقط حين يحضر scale أعلاه. سكيما فرعية صريحة (لا كائن
    // مضمَّن عادي) + default:undefined على المسار الأب نفسه — بلا هذا كان Mongoose يُنشئ كائن
    // pad:{} فارغاً تلقائياً لكل فقاعة حتى بلا scale إطلاقاً (كل جهة بمفردها default:undefined،
    // لكن الحاوية الأم نفسها لا تتبع نفس القاعدة بلا سكيما فرعية خاصة بها)
    pad: {
        type: new mongoose.Schema({
            top: { type: Number, min: 0, max: 120, default: undefined },
            right: { type: Number, min: 0, max: 120, default: undefined },
            bottom: { type: Number, min: 0, max: 120, default: undefined },
            left: { type: Number, min: 0, max: 120, default: undefined }
        }, { _id: false }),
        default: undefined
    },
    // ✅ أدنى عرض (px) — بعض تصاميم الإطارات (أطراف جانبية عريضة كالتنين) تحتاج حداً أدنى
    // لعرض الفقاعة كي لا تتشوّه الزخارف الجانبية مع نص قصير جداً
    minWidth: { type: Number, min: 0, max: 300, default: undefined },
    // ✅ feat/chat-bubble-layout: مدى بروز صورة الإطار خارج حدود الصندوق لكل جهة (px) —
    // border-image-outset الحقيقي، لتصاميم فيها زخارف (قرون/أجنحة/توهّج) تتجاوز حافة الفقاعة
    // عمداً. نفس نمط pad أعلاه بالضبط (سكيما فرعية صريحة + default:undefined على الأب) —
    // العميل (bubble-frame-render.js) يُطابق هامشاً مساوياً بكل جهة فور حضوره كي لا تتداخل
    // الزخرفة البارزة مع الفقاعة أو السطر الذي فوقها/تحتها بصرياً أبداً
    outset: {
        type: new mongoose.Schema({
            top: { type: Number, min: 0, max: 20, default: undefined },
            right: { type: Number, min: 0, max: 20, default: undefined },
            bottom: { type: Number, min: 0, max: 20, default: undefined },
            left: { type: Number, min: 0, max: 20, default: undefined }
        }, { _id: false }),
        default: undefined
    },
    // 🛡️ feat/entrance-styles (مراجعة ثانية: "حقول الفقاعة وحدها لا تضع الصورة الرمزية داخل
    // الحلقة"): ثلاثتها معاً هي مفتاح التبديل لمسار إعلان الدخول المخصَّص (applyEntranceFrameStyle
    // بـentrance-banner-render.js) بدل المسار العام (applyBubbleFrameStyle) — ارتفاع ثابت بلا
    // تمدّد رأسي (الحدّ العلوي/السفلي صفر بـborder-image-slice، القصّ الأفقي فقط من slice.right/
    // left أعلاه) + موضع دائرة الصورة الرمزية المطلق داخل رسمة الحلقة. غيابها التام يُبقي أي إطار
    // حالي (الجولة الأولى: فقاعات وإعلانات دخول بسيطة) على applyBubbleFrameStyle العام كما هو تماماً
    heightPx: { type: Number, min: 20, max: 160, default: undefined },
    avatar: {
        type: new mongoose.Schema({
            centerRightPx: { type: Number, min: -50, max: 400, default: undefined },
            centerTopPx: { type: Number, min: -50, max: 200, default: undefined },
            sizePx: { type: Number, min: 10, max: 120, default: undefined }
        }, { _id: false }),
        default: undefined
    },
    // ✅ حشو جانب النص (px) — يُبعِد سطري الاسم/"دخل الغرفة" عن أطراف رسمة الحلقة والصورة
    // الرمزية المطلقة؛ فيزيائي صراحة (يمين/يسار حقيقيان) لأن رسمة الإطار نفسها ثابتة الاتجاه
    // بصرف النظر عن لغة الاسم المعروض فوقها، تماماً كبقية حقول الإطار (slice/pad/outset أعلاه)
    textPadRight: { type: Number, min: 0, max: 300, default: undefined },
    textPadLeft: { type: Number, min: 0, max: 300, default: undefined }
}, { _id: false });

const ornamentSchema = new mongoose.Schema({
    url: {
        type: String,
        default: null,
        validate: { validator: isAllowedCosmeticAssetUrl, message: 'رابط صورة الزخرفة يجب أن يكون من Cloudinary الخاص بنا أو مساراً محلياً ثابتاً' }
    },
    anchor: { type: String, enum: ['top-start', 'top-end'], default: 'top-start' },
    width: { type: Number, min: 0, max: 200, default: 38 },
    height: { type: Number, min: 0, max: 200, default: 26 },
    offsetX: { type: Number, min: -100, max: 100, default: -2 },
    offsetY: { type: Number, min: -100, max: 100, default: -17 }
}, { _id: false });

const cosmeticItemSchema = new mongoose.Schema({
    type: { type: String, enum: ['bubble', 'entrance'], required: true },
    name: { type: String, required: true },
    // ✅ التصميم الفعلي الآن: صنف CSS جاهز بـinput.css (bb/entr بالنموذج الأولي). imageUrl/
    // videoUrl تبقى فارغة حالياً — محجوزة لتصاميم مستقبلية (رسوم متحركة/فيديو) بلا أي تغيير بالنموذج
    cssClass: { type: String, required: true },
    imageUrl: { type: String, default: null },
    videoUrl: { type: String, default: null },
    // ✅ feat/entrance-styles: دخولية إعلان الدخول فقط — يقود المُصيِّر المشترك (entrance-banner-
    // render.js) مباشرة بدل الاعتماد على cssClass كمفتاح تصميم حر؛ null لعنصر لم يُهيَّأ بعد
    // (يبقى على مساره القديم cssClass فقط بلا تأثير جديد). فقاعات (type:'bubble') لا تستخدمه إطلاقاً
    style: { type: String, enum: ['basic', 'bronze', 'silver', 'gold', 'club', 'cp', 'royal', null], default: null },
    // ✅ جاهزية فيديو مستقبلية فقط (لا استخدام فعلي بعد — راجع stackedAlphaVideoRenderer.js):
    // alpha-video حقيقي (قناة شفافية مدمجة بالفيديو) بخلاف videoUrl العادي أعلاه
    videoAlpha: { type: Boolean, default: false },
    source: { type: String, enum: ['shop', 'welcome', 'couple', 'fanclub'], required: true },
    // ✅ شراء المتجر فقط: مدد متعددة (7/30 يوماً مثلاً) بسعر مستقل لكل مدة — فارغة لأي مصدر آخر
    durations: [{
        days: { type: Number, required: true },
        price: { type: Number, required: true }
    }],
    // ✅ مصدر "نادي المعجبين" فقط: المستوى الأدنى لهذا التصميم بنادي المضيف (5/9/13/17 — نفس
    // عتبات fanClubLevels.js الحالية بالضبط). يُحسَب حياً من عضوية المستخدم، لا يُشترى ولا يُملَك
    fanClubTierLevel: { type: Number, default: null },
    isActive: { type: Boolean, default: true },
    sortOrder: { type: Number, default: 0 },
    // 🛡️ fix/bubble-frames-v2 (مراجعة): حذف ناعم — منفصل عمداً عن isActive (ذاك تبديل "تفعيل/
    // تعطيل" عادي يستمر الأدمن برؤيته بالقائمة لإعادة تفعيله لاحقاً؛ هذا "حُذف نهائياً" يختفي
    // من القائمة والمتجر فوراً). deleteCosmetic يضبطه بدل الحذف الحقيقي للمستند — لا يفقد
    // المالكون الحاليون فقاعتهم المُفعَّلة فوراً (raw frame.url/ornament تبقى موجودة، تستمر
    // بالرسم بالدردشة حتى انتهاء صلاحية ownedCosmetics الخاصة بهم — راجع getBubbleFrames)
    deletedAt: { type: Date, default: null },
    // ✅ feat/bubble-frames + feat/entrance-styles (مراجعة الأدمن: "الدخوليات صورة لا CSS مسطَّح"):
    // صورة إطار (border-image) + زخرفة زاوية اختياريتان — لكلا النوعين الآن (applyBubbleFrameStyle
    // المشتركة بـbubble-frame-render.js تُطبَّق على الفقاعة وعلى شريط الدخول معاً بالضبط). style
    // الخاص بالدخول يبقى سلوكاً فقط (جزيئات/هالة ملكي) عند وجود frame، واحتياطاً بصرياً (تدرّج
    // CSS) فقط حين لا توجد صورة إطار. default:undefined يمنع Mongoose من إنشاء كائن فرعي فارغ
    // تلقائياً لأي عنصر لم يُحدَّد له إطار إطلاقاً
    frame: { type: frameSchema, default: undefined },
    ornament: { type: ornamentSchema, default: undefined },
    reserveTop: { type: Number, min: 0, max: 60, default: 0 }
}, { timestamps: true });

module.exports = mongoose.model('CosmeticItem', cosmeticItemSchema);
module.exports.isAllowedCosmeticAssetUrl = isAllowedCosmeticAssetUrl;
module.exports.isValidHexColor = isValidHexColor;
