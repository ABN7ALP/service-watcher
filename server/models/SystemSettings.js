const mongoose = require('mongoose');

const systemSettingsSchema = new mongoose.Schema({
    singletonKey: { type: String, default: 'main', unique: true },
    // ✅ علم استئناف تضخيم ×10 لهذا المستند (singleton — لكن نفس الآلية الموحّدة لبقية المجموعات)
    redenominatedV1: { type: Boolean, default: false },

    // 🛡️ مراجعة ما قبل الدمج v2 (البند 1): الافتراضيات الحيّة هنا بمقياس ×10 الجديد مباشرة —
    // تخدم فقط إنشاء مستند إعدادات جديد من الصفر (منشأة جديدة لم تُرحَّل أصلاً، أو اختبار).
    // ترحيل مستند قديم فعلي لا يعتمد على هذي القيم إطلاقاً — يحمل جدول افتراضياته القديمة
    // الخاص به (SETTINGS_OLD_DEFAULTS بـwalletRedenominationMigration.js) لحساب "effective"
    // الصحيحة لحقل مفتقَد بمستند موجود مسبقاً، فلا تضارب بين الغرضين المختلفين لهذي القيمة
    coinExchangeRate: { type: Number, default: 1000 },
    minPurchaseUSD: { type: Number, default: 1 },
    maxPurchaseUSD: { type: Number, default: 1000 },

    shamCashWallet: { type: String, default: '' },
    shamCashHolderName: { type: String, default: '' },
    shamCashQrUrl: { type: String, default: '' },

    visaCardNumber: { type: String, default: '' },
    visaHolderName: { type: String, default: '' },

    minWithdrawUSD: { type: Number, default: 5 },
    withdrawalFeePer10USD: { type: Number, default: 0.5 },

    // ✅ آلية استبدال قديمة مُستبدَلة بالكامل (coinsPerUsd هي المصدر الحقيقي الآن) — لا تُقرَأ
    // بعد الآن بأي منطق، الافتراضي مُحدَّث هنا فقط تفادياً لرقم قديم مُضلِّل بلوحة الإدارة
    coinsToUsdRedemptionRate: { type: Number, default: 1000 }, // كم كوينز = 1$ عند الاستبدال (اجعلها = coinExchangeRate لتكافؤ عادل)
    giftRedemptionHaircutPercent: { type: Number, default: 90, min: 1, max: 100 }, // النسبة المستردة فعلياً (الباقي "ضريبة" مضادة للتلاعب)
    maxDailyWithdrawalUSD: { type: Number, default: 500 }, // ✅ سيُستخدم لاحقاً بالبند 10

    maintenanceMode: { type: Boolean, default: false },
    maintenanceMessage: { type: String, default: 'الموقع تحت الصيانة حالياً، عد لاحقاً' },

    // ✅ صيغة نقاط دوري PK الأسبوعي (قابلة للتعديل من لوحة الإدارة) — راجع pkLeagueEngine.js
    // للصيغة الكاملة: lp = نتيجة_الثابتة + floor(الدعم_الحقيقي_المُستلَم ÷ pkSupportLpDivisor)،
    // بحد أقصى pkLpCapPerBattle لكل تحدٍّ واحد مهما بلغ الدعم
    pkWinLp: { type: Number, default: 300 },
    pkLossLp: { type: Number, default: 50 },
    pkDrawLp: { type: Number, default: 120 },
    pkSupportLpDivisor: { type: Number, default: 1000 }, // كل N كوينز دعم حقيقي = نقطة دوري واحدة
    pkLpCapPerBattle: { type: Number, default: 2000 },
    // ✅ مكافحة التلاعب — راجع pkLeagueEngine.checkAntiCheat للتفاصيل الكاملة
    pkMinDurationSeconds: { type: Number, default: 60 },
    pkMinSupportCoins: { type: Number, default: 500 },
    pkMaxDailyMatchesPerPair: { type: Number, default: 3 },

    // ✅ هدايا v2 — المرحلة 4: "صمّم هديتك" — رسم تصميم لمرة واحدة (createCost) وسعر كل
    // إرسال لاحق (sendPrice) للهدايا المخصّصة. يُقرآن هنا فقط عند إنشاء CustomGift جديدة
    // (تُجمَّدان بالوثيقة نفسها بعدها) — أبداً من قيمة يرسلها العميل مباشرة
    customGiftDesignFeeCoins: { type: Number, default: 5000 },
    customGiftSendPriceCoins: { type: Number, default: 1000 },

    // ✅ دفتر الأستاذ (feat/wallet-ledger-v1): سعر الصرف الجديد بعد إعادة التسمية ×10 (=
    // coinExchangeRate القديم × 10) — يُستخدَم بترحيل إعادة التسمية ومطابقة الالتزامات، منفصل
    // عمداً عن coinExchangeRate القديم (لا يزال buyWithBalance يعتمده) تفادياً لأي تغيير سلوك
    // خارج نطاق هذه المهمة
    coinsPerUsd: { type: Number, default: 1000 },
    // وكلاء الشحن — ثلاث شرائح أسعار (كوينز لكل دولار)، تُضبَط من لوحة الإدارة لاحقاً
    agentTier1Rate: { type: Number, default: 1050 },
    agentTier2Rate: { type: Number, default: 1080 },
    agentTier3Rate: { type: Number, default: 1100 },
    // ✅ feat/agents-v1: حدود تحويل الوكيل → مستخدم
    agentTransferMinCoins: { type: Number, default: 1000 },
    agentTransferMaxCoins: { type: Number, default: 500000 },
    agentDailyCapCoins: { type: Number, default: 2000000 },
    // ✅ fix/wallet-pin-and-polish دُمِجت — withdrawalPinService متاحة فعلياً الآن، فرمز السحب
    // مفعَّل افتراضياً لكل تحويل وكيل → مستخدم (قابل للتعطيل من لوحة الإدارة عند الحاجة فقط)
    agentTransferRequirePin: { type: Boolean, default: true },
    // نسبة صرف الفول (beans_w) إلى دولار: فترة الإطلاق أسخى (جذب مبكر)، ثم القاعدة، أو الأعلى
    // للمضيفين بمستوى highHostLevel فأعلى بصرف النظر عن الفترة. العرض يُطبَّق فقط بين
    // payoutLaunchStartsAt وpayoutLaunchEndsAt معاً (كلا الطرفين) — قبل البدء تُطبَّق basePct
    // العادية، لا payoutLaunchPct، حتى لو كانت endsAt بالمستقبل. الافتراضي: لم يبدأ بعد (null)
    // — الإدارة تُفعِّله يدوياً من لوحة التحكم عندما تريد فعلاً بدء العرض، لا تلقائياً عند الإقلاع
    payoutLaunchPct: { type: Number, default: 70 },
    payoutLaunchStartsAt: { type: Date, default: null },
    payoutLaunchEndsAt: { type: Date, default: () => { const d = new Date(); d.setMonth(d.getMonth() + 3); return d; } },
    payoutBasePct: { type: Number, default: 65 },
    payoutHighPct: { type: Number, default: 70 },
    highHostLevel: { type: Number, default: 30 },
    // فول أقل عمراً من هذا (ساعات) لا يمكن صرفه نقداً (beans_w فقط، beans_p لا تصل USD أبداً)
    // 🛡️ مراجعة الأمان v2 (البند 1): 72→24 افتراضياً — قابل للتعديل من لوحة الإدارة
    beanHoldHours: { type: Number, default: 24 },
    // ميزانية دعم مضيف جديد (دولار) حتى نهاية فترة الإطلاق، وهامش أمان النسبة المئوية عليها
    hostBudgetSeedUsd: { type: Number, default: 50 },
    hostBudgetMarginPct: { type: Number, default: 30 },

    // ✅ شحن الكوينزات عبر شام كاش (feat/wallet-recharge-v1) — كل الأرقام هنا قابلة للتعديل من
    // لوحة الإدارة، لا يوجد رقم ثابت بالكود (راجع depositIntentController.js)
    maxDepositUsd: { type: Number, default: 1000 },
    maxOpenDepositIntentsPerUser: { type: Number, default: 3 },
    dailyDepositCapUsd: { type: Number, default: 500 },
    depositIntentExpiryMinutes: { type: Number, default: 30 },
    depositPackages: {
        type: [{
            usd: { type: Number, required: true },
            bonusPct: { type: Number, default: 0 },
            hot: { type: Boolean, default: false }
        }],
        default: [
            { usd: 1, bonusPct: 0, hot: false },
            { usd: 5, bonusPct: 0, hot: false },
            { usd: 10, bonusPct: 10, hot: true },
            { usd: 25, bonusPct: 12, hot: false },
            { usd: 50, bonusPct: 15, hot: false },
            { usd: 100, bonusPct: 20, hot: false }
        ]
    },
    shamCashBonusPct: { type: Number, default: 5 },
    firstRechargeEnabled: { type: Boolean, default: true },
    firstRechargeMultiplierUpToUsd: { type: Number, default: 5 },
    firstRechargeOfferHours: { type: Number, default: 24 },
    // 🛡️ مراجعة PR (لقطات شام كاش حقيقية — البند A، صُحِّح لاحقاً: شام كاش يقبل الكسور فعلياً) —
    // السنتات الفريدة تبقى آلية المطابقة الأساسية (افتراضي true)؛ إيقافها متاح للإدارة فقط لو
    // لزم لاحقاً. "اسم المرسل" (senderName) اختياري دوماً بصرف النظر عن هذا الإعداد — يساعد
    // المطابقة اليدوية بلوحة الإدارة، لا يُستبدَل به
    depositUniqueCentsEnabled: { type: Boolean, default: true },
    // ✅ صورتا شرح "أين أجد رقم العملية؟" (قائمة التحويلات + الإشعار) — رفع فعلي من لوحة الإدارة
    // (راجع server/routes/admin.js: /settings/sham-cash-help-image/:slot)، لا رابط نصّي يُكتَب يدوياً
    shamCashHelpImage1: { type: String, default: '' },
    shamCashHelpImage2: { type: String, default: '' },

    // 🛡️ مراجعة الأمان v2 (البند 2) — رمز السحب: بعد أي إعادة تعيين/تغيير للرمز، تُحظَر طلبات
    // السحب لهذه المدة (ساعات) — حماية إضافية لو حدث التغيير فعلياً من مخترِق استولى على الحساب
    // (كلمة المرور + البريد)، يمنحان صاحب الحساب الحقيقي وقتاً لملاحظة إشعار البوت والتدخّل
    withdrawalPinPostResetBlockHours: { type: Number, default: 24 },

    // ✅ feat/live-hours-host-center: شروط التأهل لمسبح المضيفين الأسبوعي — راجع
    // server/services/socketService.js (runLiveHoursTick) وHostWeeklyStat
    poolMinHours: { type: Number, default: 8 },
    poolMinBeans: { type: Number, default: 30000 },
    poolMinListeners: { type: Number, default: 2 },

    // ✅ طلب صريح (عطل الكمية المالي ×66 — بند "تعريف الإنجاز"): قيم الكمية المسموحة بمحرّك
    // الكومبو (شرائح الشيت ×1/×10/...) كانت ثابتة بالكود (COMBO_QUANTITIES بـgiftController.js)
    // بلا أي ضابط إداري — قابلة للتعديل من لوحة الإدارة الآن (adminController.updateComboQuantities)
    comboQuantities: { type: [Number], default: [1, 10, 66, 99, 188, 520, 1314] },

    // ✅ feat/lucky-gifts: جدول احتمالات/حدود كل فئة هدية محظوظة — كل الأرقام قابلة للتعديل من
    // لوحة الإدارة فقط (adminController.updateLuckyGiftTiers يفرض قاعدة التحقق أدناه قبل الحفظ،
    // راجع validateLuckyGiftTier). odds: مضاعف → نسبة احتمال (٪)، يجب أن يجمع 100 تماماً.
    // hostPct: نسبة ثابتة للمضيف (ألماس) من كل إرسال. roomPct: نسبة الغرفة/الوكالة.
    // poolPct: نسبة صندوق الجوائز (يجب أن تتجاوز RTP المحسوبة من odds لتبقى مربحة للمنصة على
    // المدى الطويل). perWinCap: كوينز، أقصى ربح بالمرة الواحدة لهذي الفئة.
    // 🛡️ مراجعة المالك (PR #199): لا dailyWinCap بعد الآن — كان يُصفِّر أي ربح حقيقي مسحوب
    // بصمت بعد استهلاك سقف يومي وهمي، بينما السحبات نفسها تستمر مدفوعة بالكامل (راجع
    // luckyGiftEngine.js لتفصيل العطل وسبب إزالته)
    luckyGiftTiers: {
        type: new mongoose.Schema({
            normal: { type: mongoose.Schema.Types.Mixed, required: true },
            medium: { type: mongoose.Schema.Types.Mixed, required: true },
            premium: { type: mongoose.Schema.Types.Mixed, required: true }
        }, { _id: false }),
        default: () => ({
            normal: {
                odds: [
                    { multiplier: 0, probability: 58.122 },
                    { multiplier: 1, probability: 25 },
                    { multiplier: 2, probability: 12 },
                    { multiplier: 5, probability: 4.5 },
                    { multiplier: 10, probability: 0.32 },
                    { multiplier: 50, probability: 0.05 },
                    { multiplier: 100, probability: 0.008 }
                ],
                hostPct: 0.10, roomPct: 0.02, poolPct: 0.80, perWinCap: 10000
            },
            medium: {
                odds: [
                    { multiplier: 0, probability: 57.563 },
                    { multiplier: 1, probability: 25 },
                    { multiplier: 2, probability: 12 },
                    { multiplier: 5, probability: 5 },
                    { multiplier: 10, probability: 0.4 },
                    { multiplier: 50, probability: 0.03 },
                    { multiplier: 100, probability: 0.005 },
                    { multiplier: 500, probability: 0.002 }
                ],
                hostPct: 0.10, roomPct: 0.02, poolPct: 0.83, perWinCap: 10000
            },
            premium: {
                odds: [
                    { multiplier: 0, probability: 57.50825 },
                    { multiplier: 1, probability: 25 },
                    { multiplier: 2, probability: 12 },
                    { multiplier: 5, probability: 5 },
                    { multiplier: 10, probability: 0.4 },
                    { multiplier: 50, probability: 0.08 },
                    { multiplier: 100, probability: 0.01 },
                    { multiplier: 500, probability: 0.0015 },
                    { multiplier: 1000, probability: 0.00025 }
                ],
                hostPct: 0.10, roomPct: 0.02, poolPct: 0.86, perWinCap: 10000
            }
        })
    },

    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }
}, { timestamps: true });

// 🛡️ قاعدة التحقق الوحيدة لكل فئة هدية محظوظة (البند المطلوب صريحاً): odds يجب أن تجمع 100٪
// تماماً (سماحية تقريب 1e-6)، RTP المحسوبة من odds يجب أن تبقى أقل من poolPct (الصندوق يغطيها
// دوماً)، وhostPct + RTP×0.70 يجب ألا يتجاوز 0.80 (سقف إجمالي حصة المستخدمين من كل إرسال) —
// يُستدعى من adminController.updateLuckyGiftTiers قبل أي حفظ، يرمي رسالة عربية واضحة عند الرفض
function validateLuckyGiftTier(tierKey, cfg) {
    if (!cfg || !Array.isArray(cfg.odds) || cfg.odds.length === 0) {
        throw new Error(`فئة "${tierKey}": جدول الاحتمالات (odds) مطلوب`);
    }
    let sum = 0, rtp = 0;
    for (const row of cfg.odds) {
        const m = Number(row.multiplier), p = Number(row.probability);
        if (!Number.isFinite(m) || m < 0 || !Number.isFinite(p) || p < 0) {
            throw new Error(`فئة "${tierKey}": قيمة مضاعف/احتمال غير صالحة بجدول الاحتمالات`);
        }
        sum += p;
        rtp += (m * p) / 100;
    }
    if (Math.abs(sum - 100) > 1e-6) {
        throw new Error(`فئة "${tierKey}": مجموع نسب الاحتمالات يجب أن يساوي 100٪ تماماً (الحالي: ${sum.toFixed(6)}٪)`);
    }
    const hostPct = Number(cfg.hostPct), roomPct = Number(cfg.roomPct), poolPct = Number(cfg.poolPct);
    if (![hostPct, roomPct, poolPct].every(Number.isFinite) || hostPct < 0 || roomPct < 0 || poolPct <= 0) {
        throw new Error(`فئة "${tierKey}": hostPct/roomPct/poolPct يجب أن تكون أرقاماً صالحة`);
    }
    if (rtp >= poolPct) {
        throw new Error(`فئة "${tierKey}": RTP المحسوبة (${(rtp * 100).toFixed(3)}٪) يجب أن تكون أقل من poolPct (${(poolPct * 100).toFixed(1)}٪)`);
    }
    if (hostPct + rtp * 0.70 > 0.80) {
        throw new Error(`فئة "${tierKey}": hostPct + RTP×0.70 (${((hostPct + rtp * 0.70) * 100).toFixed(2)}٪) يجب ألا يتجاوز 80٪`);
    }
    const perWinCap = Number(cfg.perWinCap);
    if (!Number.isFinite(perWinCap) || perWinCap <= 0) {
        throw new Error(`فئة "${tierKey}": perWinCap يجب أن يكون رقماً موجباً`);
    }
    return { rtp };
}

// 🛡️ إصلاح (مراجعة المالك — PR #199، بند 5): الحد الأقصى هنا كان مضبوطاً خطأً على 200 —
// خلط بين "الكمية لكل ضغطة" (هذا الحقل) و"سقف الضغطات بكل طلب شبكة واحد" (GFX_COMBO_MAX_TAPS_PER_BATCH
// بـapp.js، قيمة مختلفة تماماً: الخادم يُقسِّم أي كمية كبيرة إلى دفعات ≤200 وحدة بكل طلب تلقائياً،
// فلا علاقة لها بالحد الأعلى لقيمة الشريحة الواحدة). القائمة المحفوظة فعلاً (520، 1314) كانت
// بالفعل تتجاوز 200 قبل هذا الإصلاح — السقف الآن 1314 (أعلى قيمة مُستخدَمة فعلياً بالشيت الحالي)
function validateComboQuantities(list) {
    if (!Array.isArray(list) || list.length === 0) {
        throw new Error('قائمة الكمية يجب أن تحتوي قيمة واحدة على الأقل');
    }
    const MAX_QTY_PER_TAP = 1314;
    const seen = new Set();
    for (const raw of list) {
        const n = Number(raw);
        if (!Number.isInteger(n) || n < 1 || n > MAX_QTY_PER_TAP) {
            throw new Error(`قيمة كمية غير صالحة: ${raw} (يجب أن تكون عدداً صحيحاً بين 1 و${MAX_QTY_PER_TAP})`);
        }
        if (seen.has(n)) throw new Error(`قيمة كمية مكرَّرة: ${n}`);
        seen.add(n);
    }
    if (!seen.has(1)) throw new Error('يجب أن تحتوي القائمة على ×1');
}

function validateLuckyGiftTiers(tiers) {
    if (!tiers) throw new Error('luckyGiftTiers مطلوبة');
    for (const key of ['normal', 'medium', 'premium']) {
        if (!tiers[key]) throw new Error(`فئة "${key}" مفقودة بـluckyGiftTiers`);
        validateLuckyGiftTier(key, tiers[key]);
    }
}

// 🛡️ طلب صريح بمراجعة PR (سيل الهدايا، البند 1-3): "find-then-create" السابقة لم تكن ذرّية —
// عدة طلبات متزامنة (كعدة مرسلين يسجّلون الدخول بنفس اللحظة تقريباً، أو عدة هدايا متزامنة
// تصل هنا عبر مسارات أخرى تستدعي getSettings) على قاعدة بيانات لم تُنشأ بها الوثيقة الوحيدة
// بعد، تجد جميعها null فتحاول الإنشاء معاً — فيصطدم كل طلب لاحق بفهرس unique على singletonKey
// (E11000)، بنفس فئة علّة "سباق find-then-create" المُصلَحة سابقاً بمسارات أخرى بهذا المشروع
// (راجع PrivateChat.findOneAndUpdate بـgiftController.js). upsert ذرّي على مستوى القاعدة
// يغلق هذا تماماً: إما يجد الوثيقة الموجودة، أو يُنشئها، دون نافذة سباق بينهما إطلاقاً
systemSettingsSchema.statics.getSettings = async function () {
    return this.findOneAndUpdate(
        { singletonKey: 'main' },
        { $setOnInsert: { singletonKey: 'main' } },
        { upsert: true, new: true, setDefaultsOnInsert: true }
    );
};

module.exports = mongoose.model('SystemSettings', systemSettingsSchema);
module.exports.validateLuckyGiftTiers = validateLuckyGiftTiers;
module.exports.validateLuckyGiftTier = validateLuckyGiftTier;
module.exports.validateComboQuantities = validateComboQuantities;
