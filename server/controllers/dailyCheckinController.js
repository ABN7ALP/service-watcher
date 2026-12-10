// ملف: server/controllers/dailyCheckinController.js
// ✅ feat/daily-checkin: نافذة الدخول اليومي — حالة اليوم (getStatus) ومطالبة ذرّية (claim).
// نفس نمط claimSupportCheckIn بـuserController.js بالضبط للبوابة الذرّية (findOneAndUpdate
// شرطي على lastClaimDate، لا قراءة-ثم-كتابة) — يمنع استلام مزدوج حتى لو ضُغط الزر مرتين أو من
// جهازين بنفس اللحظة تقريباً
const mongoose = require('mongoose');
const User = require('../models/User');
const DailyCheckin = require('../models/DailyCheckin');
const DailyCheckinConfig = require('../models/DailyCheckinConfig');
const CosmeticItem = require('../models/CosmeticItem');
const ProfileFrame = require('../models/ProfileFrame');
const walletService = require('../utils/walletService');
const linkageService = require('../utils/linkageService');
// 🛡️ لا تفكيك مباشر (destructure) هنا عمداً — jest.spyOn(experienceManager, 'grantGiftXp')
// بالاختبارات يستبدل الخاصية على كائن الوحدة نفسه؛ ثابت مُفكَّك مسبقاً يحتفظ بالدالة الأصلية
// فيفلت أي محاكاة اختبارية بصمت (نفس السبب الذي يمنع تفكيك walletService/linkageService هنا)
const experienceManager = require('../utils/experienceManager');
const { getCurrentDayStart } = require('../utils/poolWeek');
const { resolveDailyCheckinReward, resolveFullCycle } = require('../utils/dailyCheckinRewards');

function serializeReward(reward, thumbMap) {
    if (!reward) return null;
    const out = { type: reward.type, label: reward.label || '' };
    if (reward.type === 'xp') out.xpAmount = reward.xpAmount || 0;
    if (reward.type === 'coins') out.coinsAmount = reward.coinsAmount || 0;
    if (reward.type === 'cosmetic') {
        out.cosmeticType = reward.cosmeticType;
        out.cosmeticItem = reward.cosmeticItem;
        out.cosmeticDays = reward.cosmeticDays || 1;
        out.cosmeticThumbUrl = (thumbMap && reward.cosmeticItem) ? (thumbMap.get(String(reward.cosmeticItem)) || null) : null;
    }
    return out;
}

// ✅ feat/checkin-popup-design: صورة التجميلي الحقيقية بالنافذة (بدل أيقونة عامة دوماً) — استعلام
// واحد مجمَّع لكل نوع (لا N+1 لكل يوم بالدورة، 7 أيام كحد أقصى على أي حال) قبل بناء fullCycle
async function buildCosmeticThumbMap(rawCycleRewards) {
    const frameIds = [], cosIds = [];
    for (const reward of rawCycleRewards) {
        if (reward && reward.type === 'cosmetic' && reward.cosmeticItem) {
            (reward.cosmeticType === 'frame' ? frameIds : cosIds).push(reward.cosmeticItem);
        }
    }
    const map = new Map();
    if (!frameIds.length && !cosIds.length) return map;
    const [frames, items] = await Promise.all([
        frameIds.length ? ProfileFrame.find({ _id: { $in: frameIds } }).select('assetUrl staticUrl').lean() : Promise.resolve([]),
        cosIds.length ? CosmeticItem.find({ _id: { $in: cosIds } }).select('imageUrl').lean() : Promise.resolve([])
    ]);
    frames.forEach((f) => map.set(String(f._id), f.assetUrl || f.staticUrl || null));
    items.forEach((i) => map.set(String(i._id), i.imageUrl || null));
    return map;
}

// ✅ حالة اليوم — تُستدعى عند كل فتح للتطبيق/الموقع لمعرفة هل استُلمت هدية اليوم بعد، والجدول
// الكامل (7 أيام) بالأولوية الصحيحة (خاص ← حملة ← افتراضي) لعرضه بالنافذة
exports.getStatus = async (req, res) => {
    try {
        const config = await DailyCheckinConfig.getOrCreateConfig();
        const now = new Date();
        const todayStart = getCurrentDayStart();

        let checkin = await DailyCheckin.findOne({ user: req.user.id });
        const yesterdayStart = new Date(todayStart.getTime() - 24 * 60 * 60 * 1000);
        // ✅ معاينة اليوم المستحق "لو طالَب الآن" بلا أي كتابة — نفس منطق claim لحساب الاستمرارية
        // (راجع التعليق هناك)، لعرض الرقم الصحيح بالنافذة قبل الضغط على زر الاستلام فعلياً
        const continuesStreak = checkin && checkin.lastClaimDate && checkin.lastClaimDate >= yesterdayStart && checkin.lastClaimDate < todayStart;
        const dayToClaim = continuesStreak ? checkin.day : 1;
        const alreadyClaimedToday = !!(checkin && checkin.lastClaimDate && checkin.lastClaimDate >= todayStart);

        const rawCycle = resolveFullCycle(config, now, dayToClaim);
        const thumbMap = await buildCosmeticThumbMap(rawCycle.map((d) => d.reward));
        const fullCycle = rawCycle.map((d) => ({
            day: d.day,
            reward: serializeReward(d.reward, thumbMap),
            source: d.source,
            claimed: d.day < dayToClaim || (d.day === dayToClaim && alreadyClaimedToday),
            isToday: d.day === dayToClaim
        }));

        const { source } = resolveDailyCheckinReward(config, now, dayToClaim);
        const campaign = source === 'campaign' ? config.campaigns.find((c) => now >= new Date(c.from) && now <= new Date(c.to)) : null;

        res.status(200).json({
            status: 'success',
            data: {
                alreadyClaimedToday,
                currentDay: dayToClaim,
                cycle: fullCycle,
                theme: campaign ? { title: campaign.title, themeColors: campaign.themeColors, name: campaign.name } : null,
                popupReappearMinutes: config.popupReappearMinutes
            }
        });
    } catch (error) {
        console.error('[DAILY CHECKIN] getStatus error:', error);
        res.status(500).json({ status: 'error', message: 'خطأ في الخادم' });
    }
};

// ✅ منح الهدية الفعلي بعد نجاح البوابة الذرّية — البوابة وحدها (claim أدناه) هي ما يحسم
// السباق؛ بحلول هذي النقطة لا يوجد طلب آخر يمكنه منح نفس يوم هذا المستخدم مرة أخرى، فالمنح هنا
// آمن بلا حاجة لمعاملة شاملة كاملة — إلا الكوينز تحديداً (دفتر الأستاذ يتطلب معاملة صريحة)
async function grantReward(io, userId, reward, checkinDoc) {
    const result = { granted: reward.type, blocked: false };
    if (reward.type === 'xp') {
        const xpResult = await experienceManager.grantGiftXp(io, userId, reward.xpAmount || 0);
        result.xpState = xpResult;
        return result;
    }
    if (reward.type === 'coins') {
        // 🛡️ طلب صريح: "كوينز فقط لحساب واحد لكل جهاز/محفظة" — يمنع استغلال حسابات وهمية
        // مرتبطة لمضاعفة مكافأة الكوينز الحقيقية. نبحث عن أي مستخدم آخر مُنِح كوينز دخول يومي
        // اليوم (نفس يوم دمشق)، ونتحقق هل هو مرتبط بهذا المستخدم (areLinked — نفس معيار حظر
        // هدايا الحسابات المرتبطة المُستخدَم بكل مكان آخر بالتطبيق)
        const todayStart = getCurrentDayStart();
        const todaysCoinClaimers = await DailyCheckin.find({
            lastCoinClaimDate: { $gte: todayStart },
            user: { $ne: userId }
        }).select('user').lean();

        let isLinkedToAnother = false;
        for (const other of todaysCoinClaimers) {
            // eslint-disable-next-line no-await-in-loop
            if (await linkageService.areLinked(userId, other.user)) { isLinkedToAnother = true; break; }
        }

        if (isLinkedToAnother) {
            result.blocked = true;
            result.blockedReason = 'linked_account';
            return result;
        }

        const session = await mongoose.startSession();
        try {
            await session.withTransaction(async () => {
                await walletService.post([{
                    user: userId, wallet: 'coins_bonus', delta: reward.coinsAmount || 0, type: 'daily_checkin',
                    refType: 'DailyCheckin', refId: checkinDoc._id,
                    idempotencyKey: walletService.idempotencyKeyFor('daily_checkin', userId, todayStart.getTime())
                }], session);
            });
        } finally {
            await session.endSession();
        }
        await DailyCheckin.updateOne({ _id: checkinDoc._id }, { $set: { lastCoinClaimDate: todayStart } });
        return result;
    }
    if (reward.type === 'cosmetic') {
        const now = new Date();
        const expiresAt = new Date(now.getTime() + (reward.cosmeticDays || 1) * 24 * 60 * 60 * 1000);
        if (reward.cosmeticType === 'frame') {
            const frame = await ProfileFrame.findById(reward.cosmeticItem);
            if (frame) {
                await User.updateOne({ _id: userId }, {
                    $push: { ownedFrames: { frame: frame._id, purchasedAt: now, durationDays: reward.cosmeticDays || 1, activatedAt: now, expiresAt } }
                });
            }
        } else {
            const item = await CosmeticItem.findById(reward.cosmeticItem);
            if (item) {
                await User.updateOne({ _id: userId }, {
                    $push: { ownedCosmetics: { item: item._id, purchasedAt: now, durationDays: reward.cosmeticDays || 1, activatedAt: now, expiresAt } }
                });
            }
        }
        return result;
    }
    return result;
}

// ✅ المطالبة — نفس بنية claimSupportCheckIn: بوابة ذرّية أولاً (تحسم السباق فعلياً)، ثم حساب
// الاستمرارية/إعادة التعيين من القيمة القديمة المُعادة بأمان (لا سباق ممكن بعد البوابة لأن يوم
// هذا المستخدم "محسوم" أصلاً)، ثم منح الهدية
exports.claim = async (req, res) => {
    try {
        const todayStart = getCurrentDayStart();
        const yesterdayStart = new Date(todayStart.getTime() - 24 * 60 * 60 * 1000);

        // ✅ ضمان وجود مستند الحالة أولاً (upsert — فهرس user الفريد يحمي من تكرار المستند حتى
        // لو تزامنت أول مطالبة من نفس المستخدم على جهازين معاً؛ E11000 من الطرف "الخاسر" بهذا
        // السباق النادر جداً يعني ببساطة أن الطرف الآخر أنشأ المستند للتو — نتجاهله بأمان)
        try {
            await DailyCheckin.updateOne(
                { user: req.user.id },
                { $setOnInsert: { user: req.user.id, day: 1, lastClaimDate: null, lastCoinClaimDate: null } },
                { upsert: true }
            );
        } catch (err) {
            if (err.code !== 11000) throw err;
        }

        // 🛡️ البوابة الذرّية الحقيقية — findOneAndUpdate شرطي، لا قراءة ثم كتابة. new:false
        // يُعيد المستند كما كان *قبل* هذا التحديث (آخر حالة حقيقية قبل المطالبة الحالية)
        const prev = await DailyCheckin.findOneAndUpdate(
            { user: req.user.id, $or: [{ lastClaimDate: null }, { lastClaimDate: { $lt: todayStart } }] },
            { $set: { lastClaimDate: todayStart } },
            { new: false }
        );
        if (!prev) {
            return res.status(400).json({ status: 'fail', message: 'استلمت هدية اليوم بالفعل' });
        }

        const continuesStreak = prev.lastClaimDate && prev.lastClaimDate >= yesterdayStart && prev.lastClaimDate < todayStart;
        const dayClaimed = continuesStreak ? prev.day : 1;
        const nextDay = dayClaimed >= 7 ? 1 : dayClaimed + 1;
        await DailyCheckin.updateOne({ _id: prev._id }, { $set: { day: nextDay } });

        const config = await DailyCheckinConfig.getOrCreateConfig();
        const { reward } = resolveDailyCheckinReward(config, new Date(), dayClaimed);
        const checkinDoc = await DailyCheckin.findById(prev._id);
        const io = req.app.get('socketio');
        const grantResult = await grantReward(io, req.user.id, reward, checkinDoc);

        res.status(200).json({
            status: 'success',
            data: {
                dayClaimed,
                nextDay,
                reward: serializeReward(reward),
                blocked: grantResult.blocked || false,
                blockedReason: grantResult.blockedReason || null
            }
        });
    } catch (error) {
        console.error('[DAILY CHECKIN] claim error:', error);
        res.status(500).json({ status: 'error', message: 'خطأ في الخادم' });
    }
};
