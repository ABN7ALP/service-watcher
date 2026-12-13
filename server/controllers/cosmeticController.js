// ملف: server/controllers/cosmeticController.js
// ✅ feat/gift-fx-and-cosmetics-base: متجر فقاعات الدردشة الجديد — يحل محل bubbleSkinController
// (ChatBubbleSkin حُذفت نهائياً، راجع migrateDeleteAllChatBubbleSkins بـautoSeed.js). فقط
// source:'shop' قابل للشراء هنا؛ 'welcome' يُمنح تلقائياً عند التسجيل (authController)،
// و'fanclub'/'couple' يُحسَبان حياً بلا شراء ولا ملكية مخزَّنة إطلاقاً (راجع fanClubBubbleClass/
// coupleBubbleClass بـapp.js والتعليق المقابل بدردشة الغرفة)
const mongoose = require('mongoose');
const CosmeticItem = require('../models/CosmeticItem');
const User = require('../models/User');
const walletService = require('../utils/walletService');

// ✅ نفس منطق frameRemainingLabel/activeFrameExpiresAt بالضبط — عنصر نشط فقط لو لم تنتهِ
// صلاحيته بعد؛ CRON_EXPIRE (راجع server/utils/cosmeticExpiryJob.js) ينظّف المنتهي دورياً أيضاً،
// هذا الفحص الحي احتياط إضافي لا يعتمد عليه وحده لحظة القراءة فقط
function isCosmeticActive(expiresAt) {
    return !!expiresAt && new Date(expiresAt).getTime() > Date.now();
}

// ✅ feat/missing-admin-controls: متجر الدخوليات يحتاج نفس الكتالوج بالضبط (ownedCosmetics/
// purchase/equip أصلاً عامّان على item.type) — ?type=entrance يجلب الدخوليات بدل الفقاعات،
// بلا مسار/تحكّم جديد منفصل
exports.getShop = async (req, res) => {
    try {
        const type = req.query?.type === 'entrance' ? 'entrance' : 'bubble';
        const items = await CosmeticItem.find({ type, source: 'shop', isActive: true }).sort('sortOrder');
        const user = await User.findById(req.user.id).select(
            type === 'entrance'
                ? 'ownedCosmetics activeEntranceCosmetic activeEntranceCosmeticExpiresAt coins'
                : 'ownedCosmetics activeBubbleCosmetic activeBubbleCosmeticExpiresAt coins'
        );
        const ownedMap = new Map(
            user.ownedCosmetics
                .filter(o => isCosmeticActive(o.expiresAt))
                .map(o => [o.item.toString(), o])
        );
        const activeId = type === 'entrance'
            ? ((user.activeEntranceCosmetic && isCosmeticActive(user.activeEntranceCosmeticExpiresAt)) ? user.activeEntranceCosmetic.toString() : null)
            : ((user.activeBubbleCosmetic && isCosmeticActive(user.activeBubbleCosmeticExpiresAt)) ? user.activeBubbleCosmetic.toString() : null);

        res.status(200).json({
            status: 'success',
            data: {
                items: items.map(it => ({
                    ...it.toObject(),
                    owned: ownedMap.has(it._id.toString()),
                    expiresAt: ownedMap.get(it._id.toString())?.expiresAt || null
                })),
                activeItemId: activeId,
                coins: user.coins
            }
        });
    } catch (error) {
        res.status(500).json({ status: 'error', message: 'حدث خطأ في الخادم' });
    }
};

// 🛡️ feat/bubble-frames: خريطة إطار/زخرفة الفقاعات المؤطَّرة — cssClass هو مفتاح الربط الوحيد
// مع bubbleClass المحلول بالعميل (fanClubBubbleClass/coupleBubbleClass/activeBubbleCosmeticClass
// — راجع appendRoomChatMessage بـapp.js)، فيعمل بلا أي تمييز إضافي لمصدر العنصر (نادٍ/متجر/
// ترحيب). عناصر بلا frame.url فعلي (الغالبية — لا تزال CSS فقط) تُستبعَد هنا تماماً؛ العميل لا
// يرى حتى شكل الحقل لأي صنف لم يُؤطَّر فعلاً، فيستمر بمساره الحالي بلا أي تغيير
exports.getBubbleFrames = async (req, res) => {
    try {
        // 🛡️ fix/bubble-frames-v2 (مراجعة): بلا isActive/deletedAt هنا عمداً — هذا رسم الدردشة
        // الفعلي لأي مستخدم ما زال مُفعِّلاً (activeBubbleCosmeticClass) لهذا الصنف، لا كتالوج
        // شراء جديد (ذاك getShop، يبقى مفلتراً isActive:true). مالك حالي لعنصر عُطِّل أو حُذِف
        // (حذف ناعم — raw deletedAt) يستمر يرى فقاعته المؤطَّرة كما هي حتى تنتهي صلاحيتها —
        // بالضبط ما يحتاجه "يحتفظ بها حتى الانتهاء"؛ فقط إزالة الحقل أو الصورة نفسها يُسقطها الآن
        const items = await CosmeticItem.find({
            type: 'bubble',
            'frame.url': { $exists: true, $ne: null }
        }).select('cssClass frame ornament reserveTop');
        const frames = {};
        items.forEach(it => {
            frames[it.cssClass] = { frame: it.frame, ornament: it.ornament || null, reserveTop: it.reserveTop || 0 };
        });
        res.status(200).json({ status: 'success', data: { frames } });
    } catch (error) {
        res.status(500).json({ status: 'error', message: 'حدث خطأ في الخادم' });
    }
};

// 🛡️ دفتر الأستاذ: خصم ذرّي (بونص أولاً ثم مدفوع) داخل معاملة واحدة مع إضافة الملكية وتفعيلها
// فوراً — نفس نمط purchaseFrame بالضبط (راجع التعليق هناك)، لكن أبسط: لا "صندوق" ولا تفعيل
// لاحق منفصل، الفقاعة تُفعَّل تلقائياً فور الشراء (تحل محل أي فقاعة نشطة سابقة من نفس النوع)
exports.purchase = async (req, res) => {
    try {
        const { itemId, days } = req.body;
        const item = await CosmeticItem.findById(itemId);
        if (!item || !item.isActive || item.source !== 'shop') {
            return res.status(404).json({ status: 'fail', message: 'غير متوفر' });
        }
        const durationDays = parseInt(days);
        const chosenDuration = item.durations.find(d => d.days === durationDays);
        if (!chosenDuration) {
            return res.status(400).json({ status: 'fail', message: 'مدة غير صالحة' });
        }

        const session = await mongoose.startSession();
        let txError = null;
        let finalCoins = null;
        let newExpiresAt = null;
        try {
            await session.withTransaction(async () => {
                try {
                    const { fromBonus, fromLucky, fromPaid } = await walletService.computeCoinSpendSplit(req.user.id, chosenDuration.price, session);
                    const idemBase = new mongoose.Types.ObjectId();
                    const entries = [];
                    if (fromBonus > 0) entries.push({ user: req.user.id, wallet: 'coins_bonus', delta: -fromBonus, type: 'purchase', refType: 'CosmeticItem', refId: item._id, idempotencyKey: `${idemBase}:bonus` });
                    if (fromLucky > 0) entries.push({ user: req.user.id, wallet: 'coins_lucky', delta: -fromLucky, type: 'purchase', refType: 'CosmeticItem', refId: item._id, idempotencyKey: `${idemBase}:lucky` });
                    if (fromPaid > 0) entries.push({ user: req.user.id, wallet: 'coins_paid', delta: -fromPaid, type: 'purchase', refType: 'CosmeticItem', refId: item._id, idempotencyKey: `${idemBase}:paid` });
                    await walletService.post(entries, session);
                } catch (err) {
                    if (err.code === 'INSUFFICIENT_FUNDS') {
                        throw Object.assign(new Error('رصيد غير كافٍ'), { code: 'INSUFFICIENT' });
                    }
                    throw err;
                }

                const user = await User.findById(req.user.id).session(session);
                if (!user) {
                    throw Object.assign(new Error('يرجى تسجيل الدخول من جديد'), { code: 'USER_NOT_FOUND' });
                }
                const now = new Date();
                newExpiresAt = new Date(now.getTime() + durationDays * 24 * 60 * 60 * 1000);
                user.ownedCosmetics.push({
                    item: item._id,
                    purchasedAt: now,
                    durationDays,
                    activatedAt: now,
                    expiresAt: newExpiresAt
                });
                if (item.type === 'bubble') {
                    user.activeBubbleCosmetic = item._id;
                    user.activeBubbleCosmeticClass = item.cssClass;
                    user.activeBubbleCosmeticExpiresAt = newExpiresAt;
                } else {
                    user.activeEntranceCosmetic = item._id;
                    user.activeEntranceCosmeticClass = item.cssClass;
                    user.activeEntranceCosmeticExpiresAt = newExpiresAt;
                }
                await user.save({ session });
                finalCoins = user.coins;
            });
        } catch (e) {
            txError = e;
        } finally {
            await session.endSession();
        }

        if (txError) {
            if (txError.code === 'USER_NOT_FOUND') return res.status(401).json({ status: 'fail', message: txError.message });
            if (txError.code === 'INSUFFICIENT') return res.status(400).json({ status: 'fail', message: txError.message });
            throw txError;
        }

        res.status(200).json({ status: 'success', message: `تم شراء ${item.name}`, data: { newCoins: finalCoins, expiresAt: newExpiresAt } });
    } catch (error) {
        res.status(500).json({ status: 'error', message: 'حدث خطأ في الخادم' });
    }
};

// ✅ تفعيل عنصر مملوك غير منتهي الصلاحية (أو null لإلغاء التفعيل — يعود المستخدم لحساب الأولوية
// الطبيعي: نادٍ ← ثنائي ← لا شيء، بلا احتياط ترحيب لو انتهت صلاحيته فعلاً)
exports.equip = async (req, res) => {
    try {
        const { itemId } = req.body;
        const user = await User.findById(req.user.id);
        if (!itemId) {
            user.activeBubbleCosmetic = null;
            user.activeBubbleCosmeticClass = null;
            user.activeBubbleCosmeticExpiresAt = null;
            await user.save();
            return res.status(200).json({ status: 'success', data: { activeItemId: null } });
        }

        const owned = user.ownedCosmetics.find(o => o.item.toString() === itemId && isCosmeticActive(o.expiresAt));
        if (!owned) {
            return res.status(403).json({ status: 'fail', message: 'يجب الشراء أولاً أو انتهت صلاحيته' });
        }
        const item = await CosmeticItem.findById(itemId);
        if (!item) return res.status(404).json({ status: 'fail', message: 'غير موجود' });

        if (item.type === 'bubble') {
            user.activeBubbleCosmetic = item._id;
            user.activeBubbleCosmeticClass = item.cssClass;
            user.activeBubbleCosmeticExpiresAt = owned.expiresAt;
        } else {
            user.activeEntranceCosmetic = item._id;
            user.activeEntranceCosmeticClass = item.cssClass;
            user.activeEntranceCosmeticExpiresAt = owned.expiresAt;
        }
        await user.save();
        res.status(200).json({ status: 'success', message: `تم تفعيل ${item.name}`, data: { activeItemId: item._id } });
    } catch (error) {
        res.status(500).json({ status: 'error', message: 'حدث خطأ في الخادم' });
    }
};

// 🛡️ feat/entrance-styles: cssClass → style (نادولية الدخول فقط) — نفس فلسفة خريطة frames
// أعلاه (getBubbleFrames) لكن بكاش بالذاكرة (دقيقة واحدة) بدل استعلام بكل دخول غرفة؛ socketService
// يستخدمها لحلّ User.activeEntranceCosmeticClass المخزَّن (سلسلة فقط) إلى {style,frame,ornament}
// حقيقية تقود المُصيِّر المشترك + applyBubbleFrameStyle معاً. invalidateEntranceStyleCache يُستدعى
// من adminController فور حفظ/حذف عنصر دخول كي لا ينتظر الأدمن دقيقة كاملة ليرى تعديله بالغرفة
// الحقيقية. 🛡️ مراجعة الأدمن: frame/ornament يصلان الآن أيضاً (لا style فقط) — الدخوليات صورة
// قابلة للتمديد كالفقاعات بالضبط، لا تدرّج CSS مسطَّح؛ style يبقى فقط للسلوك (جزيئات/هالة الملكي)
let entranceStyleMapCache = null;
let entranceStyleMapCacheAt = 0;
const ENTRANCE_STYLE_MAP_TTL_MS = 60 * 1000;
async function getEntranceStyleMap() {
    const now = Date.now();
    if (entranceStyleMapCache && (now - entranceStyleMapCacheAt) < ENTRANCE_STYLE_MAP_TTL_MS) return entranceStyleMapCache;
    const items = await CosmeticItem.find({ type: 'entrance' }).select('cssClass style frame ornament');
    const map = {};
    items.forEach(it => {
        map[it.cssClass] = { style: it.style || null, frame: it.frame || null, ornament: it.ornament || null };
    });
    entranceStyleMapCache = map;
    entranceStyleMapCacheAt = now;
    return map;
}
function invalidateEntranceStyleCache() {
    entranceStyleMapCache = null;
}
exports.getEntranceStyleMap = getEntranceStyleMap;
exports.invalidateEntranceStyleCache = invalidateEntranceStyleCache;

exports.isCosmeticActive = isCosmeticActive;
