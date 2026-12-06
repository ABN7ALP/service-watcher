const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const { isAllowedUserImageUrl } = require('../utils/mediaUrl');

const generateCustomId = async () => {
    let isUnique = false;
    let customId;
    while (!isUnique) {
        customId = Math.floor(100000000 + Math.random() * 900000000).toString();
        const existingUser = await mongoose.models.User.findOne({ customId });
        if (!existingUser) isUnique = true;
    }
    return customId;
};

const userSchema = new mongoose.Schema({
    customId: { type: String, unique: true, required: true },
    gender: { type: String, enum: ['male', 'female'], required: true },
    birthDate: { type: Date, required: true },
    socialStatus: { type: String, enum: ['single', 'in_relationship', 'engaged', 'married', 'divorced', 'searching'], default: 'single' },
    educationStatus: { type: String, enum: ['studying', 'graduated', 'primary', 'high_school', 'university'], default: 'studying' },
    username: { type: String, required: true, unique: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    password: { type: String, required: true, minlength: 6, select: false },
    passwordChangedAt: { type: Date, select: false },
    // 🛡️ fix/user-image-safety: كان الافتراضي رابطاً خارجياً (ibb.co) — خارج نطاق Cloudinary
    // سحابتنا، وهو ما نرفضه الآن صراحةً (validate أدناه)؛ null الآن يعني ببساطة "لا صورة بعد"،
    // والعميل يعرض بديل الحرف الملوَّن (راجع avatarHTML بـapp.js) — نفس ما كانت الصورة الخارجية
    // تُستبدَل به بصرياً عملياً أصلاً لمن لم يُخصِّص صورته الحقيقية
    profileImage: { type: String, default: null, validate: { validator: isAllowedUserImageUrl, message: 'رابط صورة غير مسموح به' } },
    balance: { type: Number, default: 0 },
    coins: { type: Number, default: 0 },
    // ✅ دفتر الأستاذ (feat/wallet-ledger-v1): أرصدة مخزَّنة مؤقتاً (cache) يُحدِّثها walletService
    // فقط، ذرّياً، مع كل قيد. المرجع الموثوق هو LedgerEntry نفسه (راجع مهمة المطابقة الليلية)؛
    // هذي الحقول مجرد نسخة سريعة القراءة. coins/balance أعلاه تبقيان متزامنتين تلقائياً (coins =
    // walletCoinsPaid+walletCoinsBonus، balance = walletUsdCents/100) كي تستمر كل واجهة العرض
    // الحالية بالعمل بلا أي تعديل — لا واجهة محفظة جديدة بهذي المرحلة
    walletCoinsPaid: { type: Number, default: 0 },
    walletCoinsBonus: { type: Number, default: 0 },
    walletBeansW: { type: Number, default: 0 },
    walletBeansP: { type: Number, default: 0 },
    walletUsdCents: { type: Number, default: 0 },
    // ✅ feat/agents-v1: مخزون الوكيل المدفوع مسبقاً (coins) — محفظة دفتر أستاذ مستقلة تماماً
    // عن coins_paid/coins_bonus، لا تُفتَح إلا عبر AgentPurchase (شحن إداري) ولا تُنقَص إلا عبر
    // تحويل الوكيل لمستخدم (AgentTransfer) — راجع walletService.WALLET_TO_USER_FIELD
    walletAgentInventory: { type: Number, default: 0 },
    // ✅ علم استئناف تضخيم ×10 لكل مستخدم — يُضبَط بنفس معاملة قيود الافتتاح، يمنع إعادة فتح محفظة مُفتَّحة فعلاً
    walletRedenominatedV1: { type: Boolean, default: false },
    // ✅ شحن الكوينزات (feat/wallet-recharge-v1): مرساة عدّاد عرض "أول شحنة" — تُضبَط مرة واحدة
    // فقط عند أول GET لـ/api/wallet/summary (لا عند التسجيل)، ثم تبقى ثابتة. firstRechargeBonusConsumedAt
    // يُضبَط ذرّياً فقط عند الموافقة الفعلية على أول Intent يحمل بونص "أول شحنة" — لا عند الإنشاء
    walletFirstViewedAt: { type: Date, default: null },
    firstRechargeBonusConsumedAt: { type: Date, default: null },
    // 🛡️ مراجعة الأمان v2 (البند 2) — رمز السحب: select:false على الحقول الحساسة يمنع تسرّبها
    // بأي استجابة API لا تطلبها صريحاً (كمصادقة كلمة المرور). القفل الذري (withdrawalPinFailedAttempts
    // + withdrawalPinLockedUntil) يُحدَّث عبر findOneAndUpdate بـ$inc فقط — لا قراءة ثم حفظ لاحقاً،
    // تفادياً لعدّ خاطئ عند محاولات متزامنة (راجع withdrawalPinService.js)
    withdrawalPin: { type: String, select: false, default: null },
    withdrawalPinSetAt: { type: Date, default: null },
    withdrawalPinFailedAttempts: { type: Number, default: 0 },
    withdrawalPinLockedUntil: { type: Date, default: null },
    // 🛡️ مراجعة أمنية (تدقيق ما بعد الفتح): 3 أحداث قفل (30 دقيقة) خلال 24 ساعة ⇐ قفل نهائي لا
    // يرفعه الوقت أبداً — فقط adminResetPin الصريح. withdrawalPinLockoutHistory طوابع آخر 10
    // أحداث قفل فقط (raja withdrawalPinService.lockOutUser) — كافية لإثبات أي نافذة 24 ساعة
    withdrawalPinHardLocked: { type: Boolean, default: false },
    withdrawalPinLockoutHistory: [{ type: Date }],
    // بعد أي إعادة تعيين/تغيير فعلي للرمز، تُحظَر طلبات السحب لمدة withdrawalPinPostResetBlockHours
    withdrawalBlockedUntil: { type: Date, default: null },
    // المحفظة المحفوظة لصرف السحب (شام كاش) — تغييرها يتطلّب الرمز ويُبقي حظر 48 ساعة على السحب
    payoutShamCashWallet: { type: String, default: null },
    payoutWalletChangedAt: { type: Date, default: null },
    // لا يوجد تدفّق تفعيل بريد فعلي بعد — العلم هنا فقط يمنع مسار "نسيت الرمز" من افتراض تفعيل
    // غير موجود؛ القيمة false لكل الحسابات (قديمها وجديدها) حتى يُبنى تدفّق تفعيل حقيقي لاحقاً
    isEmailVerified: { type: Boolean, default: false },
    pinResetCodeHash: { type: String, select: false, default: null },
    pinResetCodeExpiresAt: { type: Date, default: null },
    pinResetAttempts: { type: Number, default: 0 },
    level: { type: Number, default: 1 },
    experience: { type: Number, default: 0 },
         isAdmin: { type: Boolean, default: false },
         // ✅ كل إطار مملوك له تاريخ شراء + تاريخ تفعيل (يبدأ العد فقط عند التفعيل) + تاريخ انتهاء
    ownedFrames: [{
        frame: { type: mongoose.Schema.Types.ObjectId, ref: 'ProfileFrame' },
        purchasedAt: { type: Date, default: Date.now },
        durationDays: { type: Number, required: true }, // مدة الصلاحية المشتراة (1/3/7)
        activatedAt: { type: Date, default: null }, // null = لم يُفعّل بعد، يبقى صالحاً للأبد بالمخزن
        expiresAt: { type: Date, default: null }, // يُحسب فقط عند التفعيل
        // ✅ "الصندوق" بمتجر الإطارات — يُضبط false عند كل شراء جديد (نقطة حمراء تنبيهية على
        // أيقونة الصندوق)، ويتحوّل true جماعياً لكل الإطارات المملوكة بمجرد فتح الصندوق مرة
        seenInBox: { type: Boolean, default: false },
        // ✅ طلب صريح: تجديد تلقائي عند انتهاء الصلاحية — يُفحص رصيد المستخدم لحظة الانتهاء
        // فقط (لا حجز/تجميد مسبق)؛ لو كافياً يُخصم وتُمدَّد الصلاحية بنفس المدة تلقائياً، وإلا
        // يُحذف الإطار كلياً من ownedFrames (لا يبقى "منتهياً" ظاهراً بالصندوق إلى الأبد)
        autoRenew: { type: Boolean, default: false }
    }],
    activeFrame: { type: mongoose.Schema.Types.ObjectId, ref: 'ProfileFrame', default: null },
    activeFrameClass: { type: String, default: null },
    activeFrameExpiresAt: { type: Date, default: null },
    hasReceivedWelcomeFrame: { type: Boolean, default: false }, // منع تكرار هدية الترحيب
    // ✅ شارة الأدمن الخاصة — تظهر تلقائياً لكل من isAdmin:true، بخيار إخفائها شخصياً (لا تُلزَم
    // بإظهارها). hasSeenAdminBadgeIntro يمنع تكرار احتفال "حصلت على الشارة" كل جلسة دخول
    adminBadgeVisible: { type: Boolean, default: true },
    hasSeenAdminBadgeIntro: { type: Boolean, default: false },
    // ✅ تخصيص نادي المعجبين — الاسم، ولون كل من شعار المجموعة وهديتها (5 ألوان مغلقة، تُطبَّق
    // بفلتر CSS على نفس صورتي الشعار/الوردة بلا أي صور مرفوعة من المستخدم). منفصل تماماً عن
    // نظام "مستوى المعجب" (server/utils/fanClubLevels.js) — شارة المستوى تعكس ولاء كل عضو على
    // حدة وتُحسب تلقائياً، بينما لون الشعار/الهدية هنا هوية بصرية عامة للنادي يختارها صاحبه
    fanClub: {
        name: { type: String, maxlength: 13, default: null }, // null = يُعرض "نادي {username}" افتراضياً
        emblemColorId: { type: String, enum: ['pink', 'yellow', 'purple', 'blue', 'orange'], default: 'pink' },
        giftColorId: { type: String, enum: ['pink', 'yellow', 'purple', 'blue', 'orange'], default: 'pink' },
        // 🛡️ fanclub-v2: عدّاد يُحدَّث فقط ضمن معاملة الانضمام/المغادرة (لا بكل طلب قراءة) — قد
        // ينحرف تقريبياً بمرور وقت طويل، يُصحَّحه ترحيل FANCLUB_V2_MIGRATION دورياً من البيانات
        // الحقيقية — راجع docs/specs/fanclub-v2.md. 🛡️ مراجعة #156: activeCount ليس عدّاداً مخزَّناً
        // هنا عمداً — "نشط" مفهوم زمني (آخر نقطة خلال 7 أيام) لا يصحّ كعدّاد يُلمَس فقط عند
        // الانضمام/المغادرة (لا يُنقَص حين يصمت أحدهم، ولا يُزاد حين يعود)؛ يُحسَب حياً دوماً من
        // FanClubMembership.lastPointAt (راجع fanClubController.js activeCutoff/computeFullLeaderboard)
        memberCount: { type: Number, default: 0, min: 0 }
    },
    // ✅ مهام "مستوى الدعم" اليومية (للسخاء/giving فقط — التلقي/receiving مبني على أفعال
    // آخرين، لا مهام قابلة للإنجاز منه). bonusXP يُضاف حرفياً فوق كوينز الهدايا الحقيقية عند
    // حساب مستوى الدعم (server/controllers/userController.js computeSupportLevels) — لا يُغيّر
    // رصيد المستخدم الفعلي (coins)، مجرد نقاط ولاء إضافية بنفس فلسفة نقاط نادي المعجبين تماماً
    supportMissions: {
        lastCheckInAt: { type: Date, default: null },
        lastChatBonusAt: { type: Date, default: null },
        bonusXP: { type: Number, default: 0 },
        streakCount: { type: Number, default: 0 } // ✅ تتابع أيام الحضور اليومي — يمنح "إطار المثابر" عند بلوغ 7
    },
    // ✅ حقول جديدة للوحة التحكم
    isBanned: { type: Boolean, default: false },
    banReason: { type: String, default: null },
    banExpires: { type: Date, default: null },
    // ✅ room-ux-v2: علم إخفاء منفصل عن الحظر — مستخدم فعّال وحسابه يعمل بشكل طبيعي، لكنه لا
    // يظهر إطلاقاً بقوائم عامة مُجمَّعة (المساهمون/الحاضرون بغرف الصوت وما شابه). افتراضي false
    // لكل الحسابات (لا تغيير بالسلوك الحالي) — جاهز ليُستخدم من أي أداة إدارة لاحقاً بلا حاجة
    // لتعديل مخطط قاعدة البيانات مجدداً
    isHidden: { type: Boolean, default: false },
    adminPermissions: [{ type: String }],
    // ✅ حقول نظام الوكلاء
    isAgent: { type: Boolean, default: false },
    agentWhatsapp: { type: String, default: null },
    isBot: { type: Boolean, default: false }, // ✅ حساب البوت الرسمي للمنصة
    isOnline: { type: Boolean, default: false },
    lastActive: { type: Date, default: Date.now },
    socketId: { type: String, default: null },
    status: { type: String, default: '🚀 جاهز للتحديات!', maxlength: 100 }, 
    // 🛡️ feat/gift-fx-and-cosmetics-base: ChatBubbleSkin القديم (ownedBubbleSkins/
    // activeBubbleSkinClass) حُذف نهائياً — راجع migrateDeleteAllChatBubbleSkins بـautoSeed.js.
    // النظام الجديد عام لفقاعات الدردشة وإعلانات الدخول معاً (CosmeticItem)، بتاريخ شراء/تفعيل/
    // انتهاء صلاحية لكل عنصر — نفس بنية ownedFrames أعلاه بالضبط لتوحيد النمط
    ownedCosmetics: [{
        item: { type: mongoose.Schema.Types.ObjectId, ref: 'CosmeticItem' },
        purchasedAt: { type: Date, default: Date.now },
        durationDays: { type: Number, required: true },
        activatedAt: { type: Date, default: Date.now }, // ✅ تُفعَّل فوراً عند الشراء (لا صندوق انتظار كالإطارات)
        expiresAt: { type: Date, required: true }
    }],
    activeBubbleCosmetic: { type: mongoose.Schema.Types.ObjectId, ref: 'CosmeticItem', default: null },
    activeBubbleCosmeticClass: { type: String, default: null },
    activeBubbleCosmeticExpiresAt: { type: Date, default: null },
    activeEntranceCosmetic: { type: mongoose.Schema.Types.ObjectId, ref: 'CosmeticItem', default: null },
    activeEntranceCosmeticClass: { type: String, default: null },
    activeEntranceCosmeticExpiresAt: { type: Date, default: null },
    hasReceivedWelcomeCosmetic: { type: Boolean, default: false }, // منع تكرار هدية الترحيب (الفقاعة)

    // =====================================================
    // ✅ حقول مركز الملف الشخصي (Profile Hub) — غلاف + بيانات إضافية قابلة للتعديل
    // =====================================================
    coverImage: { type: String, default: null, validate: { validator: isAllowedUserImageUrl, message: 'رابط صورة غير مسموح به' } }, // غلاف الملف الشخصي (منفصل عن الصورة الشخصية profileImage)
    // ✅ إخفاء/إظهار المعلومات الشخصية (الجنس/العمر/الحالة الاجتماعية/التعليمية/مسقط الرأس/
    // الموقع/روابط التواصل) أمام زوّار الملف الشخصي — صلاحية تُفتح فقط عند بلوغ مستوى 7
    // بالثروة، تُفحَص بالخادم بكل طلب تغيير (updatePersonalInfoVisibility)
    // لا بالعميل فقط. لا تخفي شيئاً عن صاحبها نفسه — فقط عن الآخرين (راجع getUserById)
    personalInfoVisible: { type: Boolean, default: true },
    // ✅ إخفاء/إظهار شارات "نجم نادي المعجبين الأسبوعي" عن زوّار الملف الشخصي — تحكّم واحد لكل
    // الشارات معاً (طلب صريح: إضافتها لقسم الشارات القابلة للتحكم)، يُفحَص بالخادم بـgetWeeklyWins
    fanClubBadgesVisible: { type: Boolean, default: true },
    hometown: { type: String, default: '', maxlength: 40, trim: true }, // ✅ مسقط الرأس — يحدّده المستخدم يدوياً
    location: { type: String, default: '', maxlength: 40, trim: true }, // ✅ الموقع الحالي — يُحدَّد تلقائياً (تخمين تقريبي من المنطقة الزمنية بالمتصفح، بلا أي طلب صلاحية GPS)
    socialLinks: {
        instagram: { type: String, default: '', maxlength: 60, trim: true },
        youtube: { type: String, default: '', maxlength: 60, trim: true },
        tiktok: { type: String, default: '', maxlength: 60, trim: true }
    },
    // ✅ إدخالات تعليم متعددة (زر "+") — اسم مؤسسة تعليمية + فترة نصية حرة (مثلاً "2018 - 2022")
    education: [{
        institution: { type: String, required: true, maxlength: 80, trim: true },
        period: { type: String, default: '', maxlength: 30, trim: true }
    }],
    job: {
        title: { type: String, default: '', maxlength: 50, trim: true },
        company: { type: String, default: '', maxlength: 50, trim: true },
        from: { type: String, default: '', maxlength: 20, trim: true },
        to: { type: String, default: '', maxlength: 20, trim: true }
    },
    // ✅ تحكّم المستخدم بإظهار/إخفاء خصائص معيّنة أمام زوّار ملفه الشخصي
    showVipBadge: { type: Boolean, default: true },
    showWallet: { type: Boolean, default: true },
    // 🛡️ feat/follow-v2: هذي المصفوفات (وfriends/friendRequestsSent/friendRequestsReceived
    // أدناه) أصبحت للقراءة فقط (قديمة) — المصدر الحقيقي الآن مجموعة Follow المنفصلة (راجع
    // models/Follow.js) + عدّادي followersCount/followingCount أدناه. لا كتابة جديدة على هذي
    // المصفوفات بعد الآن (نظام طلب الصداقة أُزيل كلياً من الواجهة — "صديق" أصبح مفهوماً مُشتقاً:
    // متابعة متبادلة). تبقى محفوظة فقط ليقرأها PR مستقبلي يحذفها بعد التأكد من اكتمال الترحيل.
    followers: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
    following: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
    // ✅ عدّادا المتابعين/المتابَعين الحقيقيان — يُحدَّثان ذرّياً مع كل متابعة/إلغاء (نفس معاملة
    // إنشاء/حذف مستند Follow، راجع followController.js) ومُعاد حسابهما بترحيل followMigration
    followersCount: { type: Number, default: 0, min: 0 },
    followingCount: { type: Number, default: 0, min: 0 },
    // 🛡️ مراجعة #147: كان محسوباً بـaggregate (self-join على Follow) بكل عرض ملف شخصي — مخزَّن
    // الآن ومُحدَّث ذرّياً بنفس معاملة follow/unfollow التي تُنشئ/تحذف الحافة المقابلة (يزداد لدى
    // الطرفين معاً فقط حين تكتمل/تنكسر متابعة متبادلة فعلياً)، ومُعاد حسابه بترحيل followMigration
    friendsCount: { type: Number, default: 0, min: 0 },
    // ✅ علم استئناف خاص بكل مستخدم لـfollowMigration.js (نفس فكرة walletRedenominatedV1) —
    // يُضبَط بعد نسخ مصفوفاته القديمة لمجموعة Follow، فاستئناف عملية تعطّلت بمنتصفها لا يُعالِج
    // نفس المستخدم مرتين
    followMigratedV1: { type: Boolean, default: false },

    // --- الحقول القديمة لنظام الصداقة (للقراءة فقط بعد feat/follow-v2 — راجع الملاحظة أعلاه) ---
    friends: [{
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User'
    }],
    friendRequestsSent: [{
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User'
    }],
    friendRequestsReceived: [{
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User'
    }],
    // --- ✅ الحقول الجديدة لنظام الحظر ---
    blockedUsers: [{
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User'
    }],
    blockedBy: [{
       type: mongoose.Schema.Types.ObjectId,
       ref: 'User'
    }],
    // --- نهاية الحقول الجديدة --

    // ✅ room-ux-v2 (بند 4): علم خادم واحد "هل شاهد هذا الحساب الجولة التعريفية لغرفة صوتية
    // من قبل؟" — getMeDetails تُرجع المستند كاملاً بلا select() فيصل هذا الحقل للعميل تلقائياً
    // بلا أي تعديل إضافي هناك؛ العميل يخزّنه أيضاً بـlocalStorage (كاش سريع لا يحتاج شبكة
    // بكل دخول غرفة) لكن المرجع الموثوق عبر الأجهزة يبقى هذا الحقل
    onboarding: {
        roomTourSeenAt: { type: Date, default: null }
    }

// 🛡️ راجع #181: validateModifiedOnly يمنع فحص profileImage/coverImage القديم (قيمة سابقة
// للإصلاح، لم تُعدَّل بهذا الحفظ) عند .save() لحقل غير متعلّق تماماً (رصيد/خبرة/آخر ظهور..) —
// بدونه كان أي .save() على مستند قديم فيه قيمة غير مسموحة سيفشل بالكامل حتى لو التعديل الفعلي
// لا يلمس هذين الحقلين إطلاقاً. findByIdAndUpdate بـrunValidators يبقى يفحص فقط الحقول
// الموجودة بالتحديث نفسه بصرف النظر عن هذا الخيار، فلا يتأثر
}, { timestamps: true, validateModifiedOnly: true });

userSchema.pre('validate', async function(next) {
    if (this.isNew && !this.customId) {
        this.customId = await generateCustomId();
    }
    next();
});

userSchema.pre('save', async function(next) {
    if (this.isModified('password')) {
        this.password = await bcrypt.hash(this.password, 12);
    }
    next();
});
// ✅ تسجيل لحظة تغيير كلمة المرور (نطرح ثانية لضمان أن التوكن الجديد يُصدر بعدها دائماً،
// تفادياً لفارق التوقيت البسيط بين الحفظ في القاعدة وإصدار التوكن)
userSchema.pre('save', function(next) {
    if (!this.isModified('password') || this.isNew) return next();
    this.passwordChangedAt = Date.now() - 1000;
    next();
});

userSchema.methods.comparePassword = async function(candidatePassword) {
    return bcrypt.compare(candidatePassword, this.password);
};

userSchema.virtual('age').get(function() {
    if (!this.birthDate) return null;
    const today = new Date();
    const birthDate = new Date(this.birthDate);
    let age = today.getFullYear() - birthDate.getFullYear();
    const m = today.getMonth() - birthDate.getMonth();
    if (m < 0 || (m === 0 && today.getDate() < birthDate.getDate())) {
        age--;
    }
    return age;
});

// ✅ هل تغيّرت كلمة المرور بعد إصدار هذا التوكن؟
userSchema.methods.changedPasswordAfter = function(jwtIat) {
    if (!this.passwordChangedAt) return false;
    const changedTimestamp = parseInt(this.passwordChangedAt.getTime() / 1000, 10);
    return jwtIat < changedTimestamp;
};

// ✅ شبكة أمان مالية: تطبيع كل الحقول المالية قبل أي حفظ
// يمنع تسرّب قيم مثل 57.999999999998 إلى قاعدة البيانات أو واجهة المستخدم
userSchema.pre('save', function(next) {
    const { toMoney } = require('../utils/money');
    if (this.isModified('balance')) {
        this.balance = toMoney(this.balance);
    }
    if (this.isModified('coins')) {
        // الكوينز أعداد صحيحة — نمنع أي كسور نهائياً
        this.coins = Math.max(0, Math.floor(Number(this.coins) || 0));
    }
    for (const field of ['walletCoinsPaid', 'walletCoinsBonus', 'walletBeansW', 'walletBeansP', 'walletUsdCents', 'walletAgentInventory']) {
        if (this.isModified(field)) {
            this[field] = Math.max(0, Math.floor(Number(this[field]) || 0));
        }
    }
    next();
});

userSchema.set('toJSON', { virtuals: true });
userSchema.set('toObject', { virtuals: true });

const User = mongoose.model('User', userSchema);
module.exports = User;


