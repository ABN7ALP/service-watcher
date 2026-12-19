const mongoose = require('mongoose');
const Gift = require('../models/Gift');
const GiftLog = require('../models/GiftLog');
const User = require('../models/User');
const PrivateChat = require('../models/PrivateChat');
const PrivateMessage = require('../models/PrivateMessage');
const RoomBattle = require('../models/RoomBattle');
const { addGiftExperience, calculateRequiredXp, REQUIRED_XP_PER_LEVEL, GIFT_XP_SENDER_DIVISOR } = require('../utils/experienceManager');
const VoiceRoom = require('../models/VoiceRoom');
// ✅ نقاط "مستوى المعجب" لكل هدية — منح تراكمي دائم بمعدّل 1:1 مع الكوينز المُنفَقة، ينشئ
// عضوية نادي المعجبين تلقائياً لو لم تكن موجودة (انضمام ضمني بأول هدية حقيقية)
const { awardFanPoints } = require('./fanClubController');
// 🛡️ طلب صريح بمراجعة PR: عداد دعم المقعد (roomSupportTally) يُحدَّث هنا مباشرة الآن —
// داخل مسار الهدية الفعلي بعد الخصم الذري — بدل حدث socket منفصل يثق بقيمة من العميل
// (راجع applyGiftToRoomSupport أدناه وتعليق الحذف بـsocketService.js)
const { addRoomSupportTotal } = require('../utils/roomSupportTally');
const walletService = require('../utils/walletService');
const linkageService = require('../utils/linkageService');
// 🛡️ PR #200 review (بند 0 — هوت فيكس إنتاج): إعادة محاولة صريحة ومُسجَّلة لمعاملات المال بدل
// الاعتماد على إعادة المحاولة الضمنية بـsession.withTransaction (راجع moneyTransaction.js)
const { runMoneyTransaction } = require('../utils/moneyTransaction');

// توزيع مبلغ صحيح على n حصة بالتساوي تقريباً بلا أي تسرّب تقريب — المجموع يساوي total تماماً دوماً
function distributeExact(total, n) {
    const shares = [];
    let prevCum = 0;
    for (let i = 1; i <= n; i++) {
        const cum = Math.floor((total * i) / n);
        shares.push(cum - prevCum);
        prevCum = cum;
    }
    return shares;
}

// ✅ دفتر الأستاذ (feat/wallet-ledger-v1): يبني قيود المحفظة لهدية واحدة أو دفعة لعدة مستلمين
// بنفس القيمة لكل واحد — خصم كوينز المرسل (بونص أولاً، ثم ربح الحظ، ثم مدفوع، عبر
// computeCoinSpendSplit)، وإيداع فول كل مستلم مقسَّماً تماماً حسب مصدر التمويل (مدفوع أو ربح
// حظ معاً→beans_w قابلة للسحب، بونص→beans_p ترويجية)، أو الكل beans_p لحساب مرتبط بالمرسل
// (آخر فحص linkageService.areLinked) بصرف النظر عن المصدر. idemBase فريد لكل عملية إهداء فعلية
// (معرّف GiftLog) يمنع أي تكرار عند إعادة محاولة — لا يكتب شيئاً بنفسه، المتصل يمرّر الناتج
// لـwalletService.post بنفس المعاملة
async function buildGiftWalletEntries({ senderId, receiverIds, totalCost, session, idemBase, linkedFlags }) {
    let fromBonus, fromLucky, fromPaid;
    try {
        ({ fromBonus, fromLucky, fromPaid } = await walletService.computeCoinSpendSplit(senderId, totalCost, session));
    } catch (err) {
        // ✅ walletService يرمي INSUFFICIENT_FUNDS — يُترجَم هنا مرة واحدة لكل مسارات الإهداء
        // لعقد 'INSUFFICIENT' {balance,needed} القديم الذي يعتمده socketService.js/app.js فعلياً
        if (err.code === 'INSUFFICIENT_FUNDS') {
            throw Object.assign(new Error(`رصيد الكوينز غير كافٍ (تحتاج ${totalCost} كوينز)`), {
                code: 'INSUFFICIENT', balance: err.balance, needed: err.needed
            });
        }
        throw err;
    }
    fromLucky = fromLucky || 0;
    const entries = [];
    if (fromBonus > 0) entries.push({ user: senderId, wallet: 'coins_bonus', delta: -fromBonus, type: 'gift_send', refType: 'GiftLog', refId: idemBase, idempotencyKey: `${idemBase}:send-bonus` });
    if (fromLucky > 0) entries.push({ user: senderId, wallet: 'coins_lucky', delta: -fromLucky, type: 'gift_send', refType: 'GiftLog', refId: idemBase, idempotencyKey: `${idemBase}:send-lucky` });
    if (fromPaid > 0) entries.push({ user: senderId, wallet: 'coins_paid', delta: -fromPaid, type: 'gift_send', refType: 'GiftLog', refId: idemBase, idempotencyKey: `${idemBase}:send-paid` });

    const bonusShares = distributeExact(fromBonus, receiverIds.length);
    // ✅ ربح الحظ يُنفَق "كالمدفوع" من منظور المستلم — فول قابلة للسحب، لا ترويجية (طلب صريح بمراجعة PR)
    const cashShares = distributeExact(fromLucky + fromPaid, receiverIds.length);
    receiverIds.forEach((receiverId, i) => {
        const bShare = bonusShares[i], cShare = cashShares[i];
        if (linkedFlags[i]) {
            const amount = bShare + cShare;
            if (amount > 0) entries.push({ user: receiverId, wallet: 'beans_p', delta: amount, type: 'gift_receive', refType: 'GiftLog', refId: idemBase, idempotencyKey: `${idemBase}:recv-linked-${i}`, meta: { linked: true } });
        } else {
            if (cShare > 0) entries.push({ user: receiverId, wallet: 'beans_w', delta: cShare, type: 'gift_receive', refType: 'GiftLog', refId: idemBase, idempotencyKey: `${idemBase}:recv-w-${i}` });
            if (bShare > 0) entries.push({ user: receiverId, wallet: 'beans_p', delta: bShare, type: 'gift_receive', refType: 'GiftLog', refId: idemBase, idempotencyKey: `${idemBase}:recv-p-${i}` });
        }
    });
    return entries;
}

// ✅ feat/live-hours-host-center: يُحوِّل قيود دفتر الأستاذ (gift_receive على beans_w/beans_p)
// المُطبَّقة فعلاً بهذا النداء فقط (postedEntries من walletService.post — يستثني ما كان موجوداً
// أصلاً بعلم $locals.alreadyExisted، أي إعادة محاولة/سباق لا تُحسَب هديتها مرتين) إلى $inc ذرّي
// بإحصائية مضيف الأسبوع الحالي. أفضل مجهود عمداً (try/catch لكل قيد على حدة) — لا يُسقِط مسار
// الهدية نفسه أبداً لو فشل. 🛡️ هدايا الحسابات المرتبطة (meta.linked، راجع buildGiftWalletEntries)
// مُستثناة تماماً هنا — لا تُحسَب حتى كـbeans_p بمسبح المضيف الأسبوعي (محفظة المستلم الفعلية
// تستمر بتسجيلها كالمعتاد بلا أي تغيير؛ الاستثناء هنا فقط لغرض تأهّل المسبح بالذات)
async function creditHostWeeklyGiftBeans(postedEntries) {
    if (!postedEntries || postedEntries.length === 0) return;
    const HostWeeklyStat = require('../models/HostWeeklyStat');
    const { getCurrentWeekBounds } = require('../utils/poolWeek');
    const { weekStart } = getCurrentWeekBounds();
    for (const entry of postedEntries) {
        try {
            if (entry.$locals?.alreadyExisted) continue;
            if (entry.type !== 'gift_receive') continue;
            if (entry.wallet !== 'beans_w' && entry.wallet !== 'beans_p') continue;
            if (entry.meta?.linked) continue;
            await HostWeeklyStat.addBeans(entry.user, weekStart, {
                beansW: entry.wallet === 'beans_w' ? entry.delta : 0,
                beansP: entry.wallet === 'beans_p' ? entry.delta : 0
            });
        } catch (error) {
            console.error('[HOST POOL] creditHostWeeklyGiftBeans entry error:', error);
        }
    }
}

// ✅ يُضيف قيمة هدية كنقاط لصف الغرفة التي أُرسلت منها لو كانت طرفاً بمعركة PK نشطة الآن —
// تحديث ذرّي واحد (findOneAndUpdate + $inc/$set) يمنع فقدان نقاط عند إرسال هدايا متزامنة بسرعة.
// 🛡️ مضاعف "القفاز" (battleMultiplier) يُطبَّق هنا فقط على ما يُضاف لـscoreA/scoreB وبطاقة
// الداعم — القيمة الممرَّرة totalPrice نفسها لا تُعدَّل أبداً وتبقى كما هي للمتصل (يستمر بإرسالها
// كاملة وحقيقية إلى applyGiftToRoomSupport/applyGiftToActiveSeatChallenge بنفس الاستدعاء، وإلى
// realSupportA/B هنا أيضاً) — فالمضاعفة مرئية على "الشريط" وتصنيف الداعمين فقط، لا تصل الكوينز
// أو نقاط الدعم الحقيقية أو أي نظام ترتيب خارجي (كدوري PK الأسبوعي) أبداً. sender اختياري: يُستخدم
// لتحديث "أفضل 3 داعمين لهذا التحدي" — هوية الداعم (username/profileImage) تُجمَّد هنا مباشرة في
// نفس التحديث الذرّي (بدل انتظار العميل يراها بمكان آخر) كي تظهر لكل الجمهور فوراً لا للمُرسِل فقط
// ✅ giftUnitsDelta/comboSize لنافذة النتيجة فقط (زينة): giftUnitsDelta = كم قطعة هدية حقيقية
// وصلت بهذا النداء (تراكمي، تُجمع كل مرة)، comboSize = حجم هذا الكومبو بعينه (×999 مثلاً، لا
// يُجمَع بل يُسجَّل الأعلى فقط عبر $max) — راجع RoomBattle.totalGiftUnits/highestCombo
async function applyGiftToActiveBattle(io, roomId, totalPrice, sender, giftUnitsDelta = 1, comboSize = 1) {
    const battle = await RoomBattle.findOne({
        $or: [{ roomA: roomId }, { roomB: roomId }],
        status: 'active'
    });
    if (!battle) return;

    const isRoomA = battle.roomA.toString() === roomId.toString();
    const side = isRoomA ? 'A' : 'B';
    const multiplier = battle.battleMultiplier(side);
    const scoreDelta = totalPrice * multiplier;

    const inc = isRoomA
        ? { scoreA: scoreDelta, realSupportA: totalPrice, totalGiftUnits: giftUnitsDelta }
        : { scoreB: scoreDelta, realSupportB: totalPrice, totalGiftUnits: giftUnitsDelta };
    const update = { $inc: inc, $max: { highestCombo: comboSize } };
    if (sender) {
        const uid = sender._id.toString();
        inc[`supporters${side}.${uid}.points`] = scoreDelta;
        // ✅ 🛡️ نسخة غير مُضخَّمة بالقفاز من مساهمة هذا الداعم بعينه — نفس فلسفة realSupportA/B
        // تماماً لكن لكل داعم على حدة، كي يُحدَّد "أكبر داعم" بدوري PK (pk:result.mvp) بالكوينز
        // الحقيقية التي أرسلها لا بنقاط الشريط المحفَّزة لحظياً (راجع pickMvp بـsocketService.js)
        inc[`supporters${side}.${uid}.realCoins`] = totalPrice;
        update.$set = {
            [`supporters${side}.${uid}.username`]: sender.username,
            [`supporters${side}.${uid}.profileImage`]: sender.profileImage
        };
    }

    const updated = await RoomBattle.findOneAndUpdate(
        { _id: battle._id, status: 'active' },
        update,
        { new: true }
    );
    if (!updated || !io) return;

    // ✅ قلب النتيجة يُكتشَف من الخادم فوراً هنا (لا يُستنتج من العميل أبداً) — نطرح الدلتا التي
    // طبّقناها بالتحديث الذرّي أعلى من الرقم الجديد لنعرف مَن كان متقدّماً *قبل* هذي الهدية
    // بالضبط، بلا أي قراءة إضافية أو حالة بالذاكرة قد تتسابق مع هدية أخرى متزامنة بنفس اللحظة
    const prevScoreA = isRoomA ? updated.scoreA - scoreDelta : updated.scoreA;
    const prevScoreB = isRoomA ? updated.scoreB : updated.scoreB - scoreDelta;
    const prevLeader = prevScoreA === prevScoreB ? null : (prevScoreA > prevScoreB ? 'A' : 'B');
    const newLeader = updated.scoreA === updated.scoreB ? null : (updated.scoreA > updated.scoreB ? 'A' : 'B');
    if (newLeader && prevLeader && newLeader !== prevLeader) {
        emitPkLeadChange(io, updated, newLeader);
    }

    schedulePkScoreEmit(io, updated);
}

// ✅ حالتا الدفعة لكل معركة بذاكرة العملية — تكفي بلا قاعدة بيانات لأن كلتيهما مجرد تحكّم بمعدّل
// البثّ (throttle/rate-limit)، والقيمة الحقيقية (RoomBattle بقاعدة البيانات) محدَّثة ذرّياً بالفعل
// أعلى بصرف النظر عنهما تماماً؛ مرجع معركة منتهية يبقى هنا بأثر تافه حتى إعادة تشغيل الخادم
const pkScoreThrottle = new Map(); // battleId -> { timer, lastEmitAt, latestBattle }
const pkLeadChangeGuard = new Map(); // battleId -> lastEmitAt (ms)

const PK_SCORE_THROTTLE_MS = 300; // ✅ طلب صريح: "كل 300ms كحد أقصى"
const PK_LEAD_CHANGE_MIN_GAP_MS = 3000; // ✅ طلب صريح: "امنع تكرار الانفجار أكثر من مرة كل 3 ثوانٍ"

// ✅ حافة أمامية+خلفية (leading+trailing): أول هدية بعد فترة هدوء تُبثّ فوراً، وأي هدية تالية
// خلال نافذة الـ300ms تُحدِّث فقط "أحدث حالة" دون تمديد المؤقّت، فتُبثّ لحظة انتهاء النافذة
// بأحدث رقم فعلي حتى لو تغيّر عدة مرات أثناءها — لا بثّ منفصل لكل هدية مهما كانت سرعتها
function schedulePkScoreEmit(io, battle) {
    const battleId = battle._id.toString();
    let state = pkScoreThrottle.get(battleId);
    if (!state) {
        state = { timer: null, lastEmitAt: 0, latestBattle: null };
        pkScoreThrottle.set(battleId, state);
    }
    state.latestBattle = battle;
    if (state.timer) return; // ✅ الحافة الخلفية مجدولة بالفعل — ستُبثّ أحدث حالة عند حلولها

    const elapsed = Date.now() - state.lastEmitAt;
    if (elapsed >= PK_SCORE_THROTTLE_MS) {
        state.lastEmitAt = Date.now();
        emitPkScoreNow(io, state.latestBattle);
        return;
    }
    state.timer = setTimeout(() => {
        state.timer = null;
        state.lastEmitAt = Date.now();
        const latest = state.latestBattle;
        if (latest) emitPkScoreNow(io, latest);
    }, PK_SCORE_THROTTLE_MS - elapsed);
}

// ✅ 🛡️ طلب صريح بمراجعة PR: تُستدعى من finalizeActiveBattle (socketService.js) فور إنهاء
// المعركة — تُلغي أي مؤقّت بثّ مؤجَّل (الحافة الخلفية) لم يُطلَق بعد وتحذف مدخل المعركة من
// الخريطة، فلا يبثّ pk:score متأخراً بعد وصول pk:result أصلاً (كان سيُربك العميل: نقاط
// "حيّة" تصل بعد عرض النافذة النهائية). راجع أيضاً فحص الحالة الدفاعي بـemitPkScoreNow أدناه
// (الحماية الثانية المستقلة — تمنع البثّ حتى لو فات أوان هذا الإلغاء لأي سبب)
function clearPkScoreThrottle(battleId) {
    const key = battleId.toString();
    const state = pkScoreThrottle.get(key);
    if (state?.timer) clearTimeout(state.timer);
    pkScoreThrottle.delete(key);
}
exports.clearPkScoreThrottle = clearPkScoreThrottle;

// ✅ حدث قلب النتيجة — مرّة واحدة كحد أقصى كل 3 ثوانٍ لكل معركة (راجع PK_LEAD_CHANGE_MIN_GAP_MS)
// كي لا يتكرّر الانفجار البصري بجنون لو تبادل الصفّان التقدّم عدة مرات بثوانٍ متقاربة. leader
// يُرسَل بمنظور كل غرفة (us/them) بنفس أسلوب pk:score تماماً، لا A/B خام
function emitPkLeadChange(io, battle, newLeaderSide) {
    const battleId = battle._id.toString();
    const now = Date.now();
    const lastEmit = pkLeadChangeGuard.get(battleId) || 0;
    if (now - lastEmit < PK_LEAD_CHANGE_MIN_GAP_MS) return;
    pkLeadChangeGuard.set(battleId, now);

    io.to(`room-chat-${battle.roomA}`).emit('pk:leadChange', { battleId, leader: newLeaderSide === 'A' ? 'us' : 'them' });
    io.to(`room-chat-${battle.roomB}`).emit('pk:leadChange', { battleId, leader: newLeaderSide === 'B' ? 'us' : 'them' });
}

// ✅ يبثّ لقطة النقاط لكل غرفة بحمولتها الخاصة بمنظورها (us/them) — إن كان أحد الصفّين قد رمى
// "ضباباً" فعّالاً الآن، يرى جمهور الغرفة الأخرى رقمه كـnull (محجوب من الخادم نفسه، لا مجرد
// إخفاء بالواجهة فقط) بينما يبقى صفّه هو حقيقياً له؛ راجع RoomBattle.buildAudiencePayload.
// leader لا يُعتَّم عمداً (قرار مصمَّم): يبقى التشويق اللحظي لمن يتقدّم ظاهراً حتى أثناء نافذة
// الضباب، بينما الرقم الحقيقي وحده محجوب — العميل يُجمِّد تقييم الإيموجي أصلاً حين them=null
async function emitPkScoreNow(io, battle) {
    // 🛡️ طلب صريح بمراجعة PR: لا نثق باللقطة المحفوظة بنافذة التحكّم بالمعدّل (قد التُقطت
    // قبل انتهاء المعركة فعلياً، والمؤقّت المؤجَّل يبثّ لاحقاً بعد الانتهاء لو فات أوان
    // clearPkScoreThrottle لأي سبب) — نقرأ الحالة الحقيقية الآن مباشرة قبل أي بثّ؛ معركة
    // لم تعد active (انتهت/أُلغيت) لا تبثّ pk:score إطلاقاً بعد وصول pk:result أصلاً
    const RoomBattle = require('../models/RoomBattle');
    const fresh = await RoomBattle.findById(battle._id);
    if (!fresh || fresh.status !== 'active') return;
    const [payloadA, payloadB] = await Promise.all([
        buildPkScorePayload(fresh, 'A'),
        buildPkScorePayload(fresh, 'B')
    ]);
    io.to(`room-chat-${fresh.roomA}`).emit('pk:score', payloadA);
    io.to(`room-chat-${fresh.roomB}`).emit('pk:score', payloadB);
}

async function buildPkScorePayload(battle, side) {
    const other = side === 'A' ? 'B' : 'A';
    const audience = battle.buildAudiencePayload(side);
    const us = side === 'A' ? audience.scoreA : audience.scoreB;
    const them = side === 'A' ? audience.scoreB : audience.scoreA;
    const [topUs, topThem] = await Promise.all([battle.topSupporters(side, 3), battle.topSupporters(other, 3)]);
    const leader = battle.scoreA === battle.scoreB ? null : (battle.scoreA > battle.scoreB ? 'A' : 'B');
    return {
        battleId: battle._id.toString(),
        roomA: battle.roomA.toString(),
        roomB: battle.roomB.toString(),
        us, them,
        topFans: { us: topUs, them: topThem },
        leader: leader === null ? null : (leader === side ? 'us' : 'them')
    };
}

// ✅ حافة أمامية+خلفية (leading+trailing)، نفس أسلوب schedulePkScoreEmit أدناه بالضبط: أول
// تحديث بعد فترة هدوء يُبثّ فوراً، وأي تحديث تالٍ خلال نافذة الـ500ms يُحدِّث فقط "أحدث حالة"
// بلا تمديد المؤقّت، فتُبثّ لحظة انتهاء النافذة بأحدث لقطة فعلية — طلب صريح بمراجعة PR (بند 1):
// "room-support-points-updated مرة كل 500ms كحد أقصى لكل غرفة" (سيل هدايا 300/10 ثوانٍ)
const roomSupportPointsThrottle = new Map(); // roomId → { timer, lastEmitAt, latestPayload }
const ROOM_SUPPORT_POINTS_THROTTLE_MS = 500;

function emitRoomSupportPointsUpdated(io, roomId, payload) {
    const key = roomId.toString();
    let state = roomSupportPointsThrottle.get(key);
    if (!state) {
        state = { timer: null, lastEmitAt: 0, latestPayload: null };
        roomSupportPointsThrottle.set(key, state);
    }
    state.latestPayload = payload;
    if (state.timer) return; // ✅ الحافة الخلفية مجدولة بالفعل — ستُبثّ أحدث حالة عند حلولها

    const elapsed = Date.now() - state.lastEmitAt;
    if (elapsed >= ROOM_SUPPORT_POINTS_THROTTLE_MS) {
        state.lastEmitAt = Date.now();
        io.to(`room-chat-${key}`).emit('room-support-points-updated', state.latestPayload);
        return;
    }
    state.timer = setTimeout(() => {
        state.timer = null;
        state.lastEmitAt = Date.now();
        io.to(`room-chat-${key}`).emit('room-support-points-updated', state.latestPayload);
    }, ROOM_SUPPORT_POINTS_THROTTLE_MS - elapsed);
}

// ✅ نفس فلسفة emitRoomSupportPointsUpdated أعلاه بالضبط (حافة أمامية+خلفية، 500ms كحد أقصى)
// لكن لعداد الدعم الفردي أسفل كل مقعد (room-support-updated) — طلب صريح بمراجعة PR: كان هذا
// الحدث يُبثّ مع كل هدية بلا أي تجميع (بعكس room-support-points-updated أعلاه المُجمَّع فعلاً)،
// فسيل هدايا سريع لنفس المستلِم يُغرِق المستمعين بعشرات البثّات/ثانية لمجرد تحديث رقم واحد.
// المفتاح `roomId:userId` (لا roomId فقط) لأن كل مستلِم بالغرفة له عدّاده المستقل أسفل مقعده؛
// القيمة المبثوثة هي المجموع التراكمي الحالي دوماً (لا دلتا)، فبثّ "أحدث حالة" فقط عند حلول
// النافذة صحيح بطبيعته بلا فقدان أي تحديث فعلي للرقم المعروض
const roomSupportUpdatedThrottle = new Map(); // "roomId:userId" → { timer, lastEmitAt, latestPayload }
const ROOM_SUPPORT_UPDATED_THROTTLE_MS = 500;

function emitRoomSupportUpdated(io, roomId, userId, value) {
    if (!io) return;
    const roomKey = roomId.toString();
    const key = `${roomKey}:${userId.toString()}`;
    let state = roomSupportUpdatedThrottle.get(key);
    if (!state) {
        state = { timer: null, lastEmitAt: 0, latestPayload: null };
        roomSupportUpdatedThrottle.set(key, state);
    }
    state.latestPayload = { roomId: roomKey, userId: userId.toString(), value };
    if (state.timer) return; // ✅ الحافة الخلفية مجدولة بالفعل — ستُبثّ أحدث حالة عند حلولها

    const elapsed = Date.now() - state.lastEmitAt;
    if (elapsed >= ROOM_SUPPORT_UPDATED_THROTTLE_MS) {
        state.lastEmitAt = Date.now();
        io.to(`room-chat-${roomKey}`).emit('room-support-updated', state.latestPayload);
        return;
    }
    state.timer = setTimeout(() => {
        state.timer = null;
        state.lastEmitAt = Date.now();
        io.to(`room-chat-${roomKey}`).emit('room-support-updated', state.latestPayload);
    }, ROOM_SUPPORT_UPDATED_THROTTLE_MS - elapsed);
}

// 🛡️ feat/gift-display-engine (إعادة تصميم جذرية — لا ترقيع): مصدر الحقيقة الوحيد لعرض أي
// هدية بالغرفة. يحل محل كلٍّ من room-gift-announcement وgift:legendary معاً — حدث واحد (بما
// فيه المُرسِل نفسه؛ راجع توثيق Tencent RTC الرسمي: كل عضو يستقبل نفس الحدث، والمؤثرات تُشغَّل
// منه فقط لا من نتيجة نداء الإرسال) فلا يعود هناك مسار "تفاؤلي محلي" منفصل للمُرسِل يُحتمَل أن
// ينحرف سلوكه عمّا يراه البقية (هذا بالضبط ما تسبَّب بظهور فيديو الهدية خلف المقاعد على جهاز
// المُرسِل تحديداً بمراجعة PR #160 — الطبقة قيست محلياً بتوقيت متزامن مختلف عن صدى الخادم).
//
// 🛡️ مراجعة PR #161 (البند 1): أُعيدت حماية سيل الهدايا التي أُزيلت خطأً مع الملف القديم —
// نافذة دمج 250ms لكل غرفة بمفتاح (مرسل+هدية+نفس مجموعة المستلمين بالضبط): نفس التركيبة
// مرتين خلال النافذة تُدمَج بعدّاد كمية واحد (qty تتراكم) بدل حدثين منفصلين — المحرّك بالعميل
// يتعامل مع qty الكلية أصلاً (حتى 3 تشغيلات + شارة ×N)، فلا حاجة لأي تغيير هناك. الدمج بعد
// نجاح الخصم الذرّي دوماً (يُستدعى من مواقع استدعاء داخل/بعد المعاملة فقط، كالسابق تماماً) —
// فقط تأخير البثّ ذاته 250ms كحد أقصى، لا تأخير أي عملية مالية. مفتاح مختلف (مستلمون مختلفون
// مثلاً) بنفس الغرفة بنفس النافذة يُبثّ بحدثه المستقل فوراً بعد النافذة — لا دمج عشوائي بين
// تركيبات مختلفة. eventId فريد لكل حدث مُبَثّ فعلياً (بعد الدمج، لا قبله) للتكرار (dedupe)
// بجهة العميل؛ comboKey يبقى آخر قيمة وصلت بالنافذة (كالسلوك القديم بالضبط)
const pendingGiftSentEmissions = new Map(); // roomId → Map(mergeKey → entry)
const GIFT_SENT_BATCH_MS = 250;

function emitGiftSent(io, { roomId, sender, receivers, gift, qty, comboKey }) {
    if (!io || !roomId) return;
    const roomKey = roomId.toString();
    const receiverKey = receivers.map(r => r._id.toString()).sort().join(',');
    const mergeKey = `${sender._id.toString()}:${gift._id.toString()}:${receiverKey}`;

    let roomMap = pendingGiftSentEmissions.get(roomKey);
    if (!roomMap) {
        roomMap = new Map();
        pendingGiftSentEmissions.set(roomKey, roomMap);
    }

    const existing = roomMap.get(mergeKey);
    if (existing) {
        existing.qty += (qty || 1);
        if (comboKey) existing.comboKey = comboKey; // ✅ أحدث comboKey لا الأقدم (نفس إصلاح قديم مطابق)
        return;
    }

    const entry = { sender, receivers, gift, qty: qty || 1, comboKey: comboKey || null };
    entry.timer = setTimeout(() => {
        roomMap.delete(mergeKey);
        if (roomMap.size === 0) pendingGiftSentEmissions.delete(roomKey);
        io.to(`room-chat-${roomKey}`).emit('gift:sent', {
            eventId: new mongoose.Types.ObjectId().toString(),
            roomId: roomKey,
            sender: { id: entry.sender._id.toString(), username: entry.sender.username, profileImage: entry.sender.profileImage || null },
            receivers: entry.receivers.map(r => ({ id: r._id.toString(), username: r.username })),
            gift: {
                id: entry.gift._id.toString(), name: entry.gift.name, image: entry.gift.imageUrl || '',
                videoUrl: entry.gift.videoUrl || null, tier: entry.gift.category || 'common',
                seatEffect: entry.gift.seatEffect || null, videoAlpha: entry.gift.videoAlpha || 'luma',
                videoScale: entry.gift.videoScale || 150
            },
            qty: entry.qty,
            comboKey: entry.comboKey,
            sentAt: Date.now()
        });
    }, GIFT_SENT_BATCH_MS);
    roomMap.set(mergeKey, entry);
}

// ✅ يضيف قيمة أي هدية أُرسلت داخل غرفة (بغض النظر عن وجود معركة PK نشطة أم لا) كـ"نقاط دعم"
// تراكمية دائمة لتلك الغرفة — هذا ما يرفع مستوى الغرفة (1-5) ويفتح مزايا كتوسيع المقاعد.
// انظر VoiceRoom.addSupportPoints/LEVEL_THRESHOLDS للصيغة الكاملة. لا يُوقف إرسال الهدية أبداً
// حتى لو فشل (الغرفة الرسمية مثلاً بلا نظام مستوى — يُرجع null بأمان ويُتجاهل بصمت)
// receiverId اختياري: مُستلِم الهدية الفعلي الجالس على مقعد (غير مُمرَّر لشراء أدوات معركة PK
// مثلاً — لا "مستلِم" حقيقي هناك) — طلب صريح بمراجعة PR (بند 6): عداد الدعم أسفل مقعده
// يُحدَّث هنا فقط، بعد الخصم الذري الحقيقي مباشرة، لا من أي حدث socket يثق بقيمة العميل
async function applyGiftToRoomSupport(io, roomId, totalPrice, sender, receiverId = null) {
    const VoiceRoom = require('../models/VoiceRoom');
    const result = await VoiceRoom.addSupportPoints(roomId, totalPrice);
    if (!result || !io) return;

    // ✅ أعلى 3 داعمين بهذي الجلسة (طلب صريح) — نفس استدعاء الهدية بالضبط، عملية ذرّية
    // منفصلة لا تُوقف تحديث مستوى الغرفة أبداً لو فشلت لأي سبب (fire-and-forget آمن)
    let topSupporters = null;
    if (sender) {
        try {
            topSupporters = await VoiceRoom.addSupporterPoints(roomId, sender, totalPrice);
        } catch (supporterError) {
            console.error('[ROOM SUPPORTERS] Failed to apply supporter points:', supporterError);
        }
    }

    emitRoomSupportPointsUpdated(io, roomId, {
        roomId: roomId.toString(),
        supportPoints: result.supportPoints,
        sessionSupportPoints: result.sessionSupportPoints,
        level: result.level,
        pointsToNextLevel: VoiceRoom.pointsToNextLevel(result.supportPoints, result.level),
        levelProgressPercent: VoiceRoom.levelProgressPercent(result.supportPoints, result.level),
        ...(topSupporters ? { topSupporters } : {})
    });

    // ✅ عداد المقعد الفردي أسفله مُجمَّع الآن أيضاً (500ms، نفس نافذة room-support-points-updated
    // أعلاه) — راجع emitRoomSupportUpdated لتفاصيل سبب التجميع (سيل هدايا سريع لنفس المستلِم)
    if (receiverId) {
        const total = addRoomSupportTotal(roomId.toString(), receiverId.toString(), totalPrice);
        emitRoomSupportUpdated(io, roomId, receiverId, total);
    }

    if (result.leveledUp) {
        io.to(`room-chat-${roomId}`).emit('room-leveled-up', {
            roomId: roomId.toString(),
            newLevel: result.level,
            unlockedSeatCounts: result.unlockedSeatCounts
        });
    }
}

// ✅ يضيف قيمة هدية كنقاط لفريق المستلِم ولنقاطه الشخصية لو كان طرفاً بتحدٍ نشط الآن داخل
// نفس الغرفة (تحدٍ بين أعضاء، وليس معركة PK بين غرفتين — راجع applyGiftToActiveBattle أعلاه
// لتلك). 🛡️ نقاط كل مشارك (participants.$.score) تُحسَب هنا حصراً من الهدايا الحقيقية
// المُرسلة إليه هو بعينه (طلب صريح — بند 10)، ونفس المُرسِل يُسجَّل داعماً لفريق مستلِمه
// (supportersA/B، نفس شكل RoomBattle.supportersA/B بالضبط). مثل بقية خطّافات الهدايا: لا
// يُوقف إرسالها أبداً حتى لو فشل (لا تحدٍ نشط غالباً — يُتجاهل بصمت)
async function applyGiftToActiveSeatChallenge(io, roomId, receiverId, totalPrice, sender) {
    const SeatChallenge = require('../models/SeatChallenge');
    const challenge = await SeatChallenge.findOne({ room: roomId, status: 'active', 'participants.user': receiverId });
    if (!challenge) return;

    const participantIdx = challenge.participants.findIndex(p => p.user.toString() === receiverId.toString());
    if (participantIdx === -1) return;
    const team = challenge.participants[participantIdx].team;
    const isTeamA = team === 'A';

    const inc = {
        [isTeamA ? 'scoreA' : 'scoreB']: totalPrice,
        [`participants.${participantIdx}.score`]: totalPrice
    };
    const update = { $inc: inc };
    if (sender) {
        const uid = sender._id.toString();
        const side = isTeamA ? 'A' : 'B';
        inc[`supporters${side}.${uid}.points`] = totalPrice;
        update.$set = {
            [`supporters${side}.${uid}.username`]: sender.username,
            [`supporters${side}.${uid}.profileImage`]: sender.profileImage
        };
    }

    const updated = await SeatChallenge.findOneAndUpdate(
        { _id: challenge._id, status: 'active' },
        update,
        { new: true }
    );
    if (!updated || !io) return;

    scheduleSeatDuelScoreEmit(io, updated);
}

// ✅ نفس فلسفة pkScoreThrottle/schedulePkScoreEmit أعلى حرفياً (حافة أمامية+خلفية، 300ms
// كحد أقصى) لكن لتحدي المقاعد — يبثّ نقاط كل مشارك + أفضل 3 داعمين لكل فريق معاً دفعة واحدة
const seatDuelScoreThrottle = new Map(); // challengeId -> { timer, lastEmitAt, latest }
function scheduleSeatDuelScoreEmit(io, challenge) {
    const challengeId = challenge._id.toString();
    let state = seatDuelScoreThrottle.get(challengeId);
    if (!state) {
        state = { timer: null, lastEmitAt: 0, latest: null };
        seatDuelScoreThrottle.set(challengeId, state);
    }
    state.latest = challenge;
    if (state.timer) return;

    const elapsed = Date.now() - state.lastEmitAt;
    if (elapsed >= PK_SCORE_THROTTLE_MS) {
        state.lastEmitAt = Date.now();
        emitSeatDuelScoreNow(io, state.latest);
        return;
    }
    state.timer = setTimeout(() => {
        state.timer = null;
        state.lastEmitAt = Date.now();
        const latest = state.latest;
        if (latest) emitSeatDuelScoreNow(io, latest);
    }, PK_SCORE_THROTTLE_MS - elapsed);
}

// ✅ 🛡️ طلب صريح بمراجعة PR: تُستدعى من finalizeActiveSeatChallenge (socketService.js) فور
// إنهاء التحدي — تُلغي أي مؤقّت بثّ مؤجَّل (الحافة الخلفية) لم يُطلَق بعد وتحذف مدخل التحدي
// من الخريطة، فلا يبثّ seat-duel:score متأخراً بعد وصول النتيجة النهائية أصلاً. راجع أيضاً
// فحص الحالة الدفاعي بـemitSeatDuelScoreNow أدناه (الحماية الثانية المستقلة)
function clearSeatDuelScoreThrottle(challengeId) {
    const key = challengeId.toString();
    const state = seatDuelScoreThrottle.get(key);
    if (state?.timer) clearTimeout(state.timer);
    seatDuelScoreThrottle.delete(key);
}
exports.clearSeatDuelScoreThrottle = clearSeatDuelScoreThrottle;

async function emitSeatDuelScoreNow(io, challenge) {
    // 🛡️ طلب صريح بمراجعة PR: لا نثق باللقطة المحفوظة (قد التُقطت قبل انتهاء التحدي فعلياً،
    // والمؤقّت المؤجَّل يبثّ لاحقاً بعد الانتهاء لو فات أوان clearSeatDuelScoreThrottle لأي
    // سبب) — نقرأ الحالة الحقيقية الآن مباشرة قبل أي بثّ؛ تحدٍ لم يعد active لا يبثّ
    // seat-duel:score إطلاقاً بعد إعلان النتيجة أصلاً
    const SeatChallenge = require('../models/SeatChallenge');
    const fresh = await SeatChallenge.findById(challenge._id);
    if (!fresh || fresh.status !== 'active') return;
    const [topA, topB] = await Promise.all([fresh.topSupporters('A', 3), fresh.topSupporters('B', 3)]);
    io.to(`room-chat-${fresh.room}`).emit('seat-duel:score', {
        challengeId: fresh._id.toString(),
        scoreA: fresh.scoreA,
        scoreB: fresh.scoreB,
        participants: fresh.participants.map(p => ({ userId: p.user.toString(), score: p.score })),
        topFans: { A: topA, B: topB }
    });
}

// ✅ يبثّ تحديث "مستوى الثروة" (سابقاً "مستوى الدعم") لحظياً لأي واجهة مفتوحة حالياً لهذا
// المستخدم — بث عام خفيف الحمل (نفس نمط follow-changed) بدل نظام اشتراك مخصّص لكل شخص؛ لا
// يُنتظَر (fire-and-forget) كي لا يبطئ استجابة إرسال الهدية نفسها، ولا يُفشلها أبداً لو حدث
// خطأ هنا. 🗑️ طلب صريح: آلية "مستوى التلقي" (receiving) أُزيلت بالكامل — هذه الدالة تُستدعى
// الآن فقط للمُرسِل (kind='giving')، لا للمستقبِل
async function broadcastSupportLevelUpdate(io, userId, kind, delta) {
    if (!io || !userId || kind !== 'giving') return;
    try {
        const { computeSupportLevels } = require('./userController');
        const { computeSupportLevelInfo } = require('../utils/supportLevels');
        const { giving } = await computeSupportLevels(userId);
        io.emit('support-level-updated', { userId: userId.toString(), giving });

        if (delta > 0) {
            const beforeInfo = computeSupportLevelInfo(Math.max(0, giving.points - delta));
            if (giving.level > beforeInfo.level) {
                const user = await User.findById(userId).select('socketId');
                if (user?.socketId) {
                    io.to(user.socketId).emit('support-level-up', {
                        kind,
                        newLevel: giving.level,
                        tierName: giving.tierName,
                        tierIcon: giving.tierIcon,
                        tierGradient: giving.tierGradient
                    });
                }
            }
        }
    } catch (error) {
        console.error('[SUPPORT LEVEL] Failed to broadcast update:', error);
    }
}
exports.broadcastSupportLevelUpdate = broadcastSupportLevelUpdate;

// ✅ fix/gift-send-batching: سلّة رموز مشتركة بين كل مسارات إرسال الهدايا (REST هنا +
// gift:combo بالسوكيت + /lucky/send) — راجع giftRateLimiter.js. تحل محل النافذة المنزلقة
// القديمة لكل مسار على حدة (كانت تحجب دفعات كومبو شرعية بعدّادات منفصلة لا تعرف ببعضها)
const { isGiftSendRateLimited: isGiftRateLimited } = require('../utils/giftRateLimiter');

// ✅ طلب صريح (هدايا v2): ترتيب الفئات الثابت بالواجهة — شائعة←مميزة←ملحمية←أسطورية←مخصّصة.
// فئة مستقبلية غير معروفة (لن تحدث فعلياً طالما enum النموذج محدود بهذي الخمسة) تسقط بأمان
// بصندوق "شائعة" بدل أن تختفي بصمت من الرد بالكامل
const GIFT_CATEGORY_ORDER = ['common', 'rare', 'epic', 'legendary', 'custom'];

// جلب متجر الهدايا — طلب صريح (هدايا v2): الآن مُجمَّعة حسب الفئة (كل مجموعة بترتيب sortOrder
// نفسه)، مع me (رصيد المستخدم الحالي + مستوى/خبرة الثروة) وrules (كل القيم الثابتة التي يحتاجها
// العميل ليحسب معاينة شريط الثروة بنفسه — بلا أي رقم مكتوب يدوياً بالواجهة). مصدر حقيقة واحد:
// GIFT_XP_SENDER_DIVISOR/REQUIRED_XP_PER_LEVEL من experienceManager، ALLOWED_COMBO_QTY أدناه
// 🛡️ إصلاح جذري (الموثوقية والسرعة — السبب الجذري هـ): الكتالوج (أسماء/صور/أسعار/فئات
// الهدايا + rules الإدارية) شبه ثابت فعلياً — لا يتغيّر إلا بتدخّل إداري نادر جداً، بعكس me
// (الرصيد/الخبرة/هدايا المستخدم المخصّصة) الذي يجب أن يبقى حيّاً دوماً. يُحسَب الكتالوج أولاً
// وحده (بلا انتظار me/customGifts الخاصين بالمستخدم) فيمكن حساب بصمته (ETag) ومقارنتها بـ
// If-None-Match قبل أي استعلام آخر إطلاقاً — تطابق تام = 304 فوري بلا حتى استعلام me/customGifts
// (العميل أصلاً لا يحتاج تحديثهما من هنا تحديداً — يصلانه حيّين عبر أحداث socket منفصلة بالفعل:
// coinsUpdated/experienceUpdate/customGiftStatusUpdated، راجع مستمعاتها بالعميل)
exports.getGiftShop = async (req, res) => {
    try {
        const CustomGift = require('../models/CustomGift');
        const SystemSettings = require('../models/SystemSettings');
        const crypto = require('crypto');

        const [gifts, settings] = await Promise.all([
            // 🛡️ feat/fanclub-v2-ui: هدية النادي الحصرية isActive:true (يجب أن تبقى قابلة
            // للإرسال فعلياً عبر مسارات الإرسال العادية) لكنها مستبعدة من المتجر العام هنا تحديداً
            Gift.find({ isActive: true, isFanClubExclusive: { $ne: true } }).sort('sortOrder price'),
            SystemSettings.getSettings()
        ]);

        const grouped = {};
        for (const cat of GIFT_CATEGORY_ORDER) grouped[cat] = [];
        for (const g of gifts) {
            const cat = Object.prototype.hasOwnProperty.call(grouped, g.category) ? g.category : 'common';
            grouped[cat].push({
                id: g._id,
                name: g.name,
                description: g.description,
                imageUrl: g.imageUrl,
                price: g.price,
                discount: g.discount,
                discountedPrice: g.discountedPrice,
                category: g.category,
                animation: g.animation,
                // ✅ طلب صريح: احتياط صريح هنا بدل الاعتماد على افتراضي Mongoose الضمني وقت
                // القراءة (قد يُفلت لو استُخدمت .lean() بأي تعديل مستقبلي — راجع تعليق الهجرة
                // بـautoSeed.js)
                animationUrl: g.animationUrl || null,
                isFullscreen: typeof g.isFullscreen === 'boolean' ? g.isFullscreen : (g.category === 'legendary'),
                sortOrder: g.sortOrder,
                videoAlpha: g.videoAlpha || 'luma',
                videoScale: g.videoScale || 150,
                // بدون هذا الحقل تبويب 🍀 حظ لا يظهر أبداً بالعميل
                lucky: (g.lucky && g.lucky.tier) ? { tier: g.lucky.tier } : null
            });
        }
        // ✅ طلب صريح بالحرف: "The client must compute the wealth-bar preview ONLY from
        // these server values" — لا رقم ثابت مكتوب بالعميل، كل شيء من هنا
        const rules = {
            senderXpDivisor: GIFT_XP_SENDER_DIVISOR,
            requiredXpPerLevel: REQUIRED_XP_PER_LEVEL,
            quantities: (Array.isArray(settings.comboQuantities) && settings.comboQuantities.length > 0)
                ? [...settings.comboQuantities] : [...COMBO_QUANTITIES],
            comboWindowMs: COMBO_WINDOW_MS,
            // ✅ طلب صريح: "values from the server" لمودال "صمّم هديتك" — لا رقم ثابت بالعميل
            customGiftDesignFee: settings.customGiftDesignFeeCoins,
            customGiftSendPrice: settings.customGiftSendPriceCoins
        };

        const catalogEtag = '"' + crypto.createHash('sha1').update(JSON.stringify({ gifts: grouped, rules })).digest('hex') + '"';
        res.set('Cache-Control', 'private, max-age=0, must-revalidate');
        res.set('ETag', catalogEtag);
        if (req.headers['if-none-match'] === catalogEtag) {
            return res.status(304).end();
        }

        const [me, myCustomGifts] = await Promise.all([
            User.findById(req.user.id).select('coins level experience'),
            // ✅ طلب صريح (هدايا v2 — المرحلة 4): هداياي المخصّصة فقط (قيد المراجعة/مقبولة —
            // المرفوضة استُرد رسمها بالفعل ولا تظهر بتبويب "مخصصة" بعد الآن)، لا هدايا أي مستخدم آخر
            CustomGift.find({ owner: req.user.id, status: { $in: ['pending', 'approved'] } }).sort('-createdAt')
        ]);

        const wealthLevel = me ? me.level : 1;
        res.status(200).json({
            status: 'success',
            data: {
                gifts: grouped,
                me: {
                    balance: me ? me.coins : 0,
                    wealthLevel,
                    wealthXp: me ? me.experience : 0,
                    requiredXp: calculateRequiredXp(wealthLevel),
                    // ✅ طلب صريح (هدايا v2 — المرحلة 4): هدايا المستخدم المخصّصة الخاصة به فقط —
                    // التبويب الجديد بشيت الهدايا يعرضها مباشرة بلا نداء شبكة إضافي منفصل
                    customGifts: myCustomGifts.map(cg => ({
                        id: cg._id, name: cg.name, imageUrl: cg.imageUrl, status: cg.status,
                        createCost: cg.createCost, sendPrice: cg.sendPrice
                    }))
                },
                rules
            }
        });
    } catch (error) {
        console.error('[ERROR] in getGiftShop:', error);
        res.status(500).json({ status: 'error', message: 'حدث خطأ في الخادم' });
    }
};

// إرسال هدية لمستخدم آخر
exports.sendGift = async (req, res) => {
    try {
        const senderId = req.user.id;
        const { receiverId, giftId, quantity = 1, context = 'private_chat', roomId } = req.body;

        if (isGiftRateLimited(senderId)) {
            return res.status(429).json({ status: 'fail', message: 'أنت ترسل الهدايا بسرعة كبيرة جداً، انتظر لحظة' });
        }

        if (senderId === receiverId) {
            return res.status(400).json({ status: 'fail', message: 'لا يمكنك إرسال هدية لنفسك' });
        }

        const qty = Math.max(1, Math.min(parseInt(quantity) || 1, 50));

        const [sender, receiver, gift] = await Promise.all([
            User.findById(senderId),
            User.findById(receiverId).select('username profileImage socketId coins level blockedUsers isBot'),
            Gift.findById(giftId)
        ]);

        // 🛡️ sender نادراً ما يكون null (حساب حُذف بلحظة بين إصدار التوكن وهذا الطلب مثلاً)،
        // لكن بدون هذا التحقق كانت القراءات اللاحقة (sender.username...) ترمي خطأ غير
        // متوقع — كانت أحد الأسباب المحتملة لتعطّل الخادم بالكامل (راجع unhandledRejection بـ server.js)
        if (!sender) {
            return res.status(401).json({ status: 'fail', message: 'يرجى تسجيل الدخول من جديد' });
        }
        if (!receiver) {
            return res.status(404).json({ status: 'fail', message: 'المستخدم غير موجود' });
        }
        if (receiver.isBot) {
            return res.status(403).json({ status: 'fail', message: 'لا يمكنك إرسال هدية لهذا الحساب' });
        }
        if (!gift || !gift.isActive) {
            return res.status(404).json({ status: 'fail', message: 'الهدية غير متوفرة حالياً' });
        }

        const senderBlocked = sender.blockedUsers.map(id => id.toString());
        const receiverBlocked = (receiver.blockedUsers || []).map(id => id.toString());
        if (senderBlocked.includes(receiverId) || receiverBlocked.includes(senderId)) {
            return res.status(403).json({ status: 'fail', message: 'لا يمكنك إرسال هدية لهذا المستخدم' });
        }

        // 🛡️ feat/fanclub-v2-ui: "هدية النادي" الحصرية — لا أثر على أي هدية عادية إطلاقاً
        try {
            const { assertFanClubExclusiveGiftEligible } = require('./fanClubController');
            await assertFanClubExclusiveGiftEligible(gift, senderId, receiverId);
        } catch (eligError) {
            if (eligError.code === 'FAN_CLUB_EXCLUSIVE_DENIED') {
                return res.status(403).json({ status: 'fail', message: eligError.message });
            }
            throw eligError;
        }

        const unitPrice = gift.discountedPrice || gift.price;
        const totalPrice = unitPrice * qty;

        // 🛡️ إصلاح جذري (مراجعة أمنية — redteam-audit-1، البند المعروف #1): الخصم وGiftLog
        // كانا عمليتين منفصلتين تماماً بلا معاملة تجمعهما — انهيار/إعادة تشغيل السيرفر بين
        // الخصم ونجاح GiftLog.create كان يُخصِم المُرسِل فعلياً بلا أي سجلّ مقابل للمستلِم، بلا
        // تعافٍ ممكن (نفس فئة الثغرة المُصلَحة بمسار gift:combo — راجع buildGiftLogEntries).
        // نفس العلاج هنا: معاملة Mongo واحدة تحوي الخصم الذرّي (عبر walletService — بونص أولاً
        // ثم مدفوع) + إيداع فول المستلم الفوري (دفتر الأستاذ — feat/wallet-ledger-v1) + إنشاء
        // GiftLog معاً فقط — بقية الآثار (PK/دعم/تحدي/دردشة/خبرة/نادي معجبين) تبقى بعدها
        // best-effort كما كانت
        const cleanRoomId = (roomId && mongoose.Types.ObjectId.isValid(roomId)) ? roomId : null;
        const linked = await linkageService.areLinked(senderId, receiverId);
        const session = await mongoose.startSession();
        let giftLog;
        let postedEntries;
        try {
            await session.withTransaction(async () => {
                const created = await GiftLog.create([{
                    sender: senderId,
                    receiver: receiverId,
                    gift: gift._id,
                    giftName: gift.name,
                    giftImage: gift.imageUrl,
                    quantity: qty,
                    unitPrice: unitPrice,
                    totalPrice: totalPrice,
                    context: context,
                    room: cleanRoomId
                }], { session });
                giftLog = created[0];

                const entries = await buildGiftWalletEntries({
                    senderId, receiverIds: [receiverId], totalCost: totalPrice, session,
                    idemBase: giftLog._id, linkedFlags: [linked]
                });
                postedEntries = await walletService.post(entries, session);
            });
        } catch (txError) {
            if (txError.code === 'INSUFFICIENT') {
                return res.status(400).json({ status: 'fail', message: txError.message });
            }
            throw txError;
        } finally {
            await session.endSession();
        }
        const freshSender = await User.findById(senderId).select('coins balance');
        sender.coins = freshSender.coins;
        sender.balance = freshSender.balance;

        // ✅ لو الهدية أُرسلت من داخل غرفة بها معركة PK نشطة الآن، تُضاف قيمتها لنقاط صفّها فوراً
        if (cleanRoomId) {
            const ioForRoom = req.app.get('socketio');
            try {
                await applyGiftToActiveBattle(ioForRoom, cleanRoomId, totalPrice, sender, qty, qty);
            } catch (battleError) {
                console.error('[PK BATTLE] Failed to apply gift score:', battleError);
            }
            try {
                await applyGiftToRoomSupport(ioForRoom, cleanRoomId, totalPrice, sender, receiverId);
            } catch (supportError) {
                console.error('[ROOM LEVEL] Failed to apply support points:', supportError);
            }
            try {
                await applyGiftToActiveSeatChallenge(ioForRoom, cleanRoomId, receiverId, totalPrice, sender);
            } catch (challengeError) {
                console.error('[SEAT CHALLENGE] Failed to apply gift score:', challengeError);
            }
        }
        // ✅ feat/live-hours-host-center: مستقلة عن سياق الغرفة عمداً (بعكس آثار PK/الدعم/
        // التحدي أعلاه) — هدية بدردشة خاصة لمستخدم يستضيف غرفته الخاصة تُحسَب بمسبحه الأسبوعي
        // تماماً كهدية داخل غرفته، فمحفظته الفعلية (beans_w/beans_p) هي نفسها بصرف النظر عن السياق
        try {
            await creditHostWeeklyGiftBeans(postedEntries);
        } catch (poolError) {
            console.error('[HOST POOL] Failed to credit weekly beans:', poolError);
        }

        const io = req.app.get('socketio');
        const safeGiftImage = gift.imageUrl || '';

        const giftEventPayload = {
            giftId: gift._id,
            giftName: gift.name,
            giftImage: safeGiftImage,
            quantity: qty,
            fromUserId: senderId,
            fromUsername: sender.username,
            fromProfileImage: sender.profileImage,
            animation: gift.animation,
            context: context, // ✅ جديد: يميّز الواجهة بين هدية خاصة وهدية عامة
            timestamp: new Date().toISOString()
        };

        // ✅ الإصلاح الجوهري: ننشئ رسالة حقيقية بالمحادثة الخاصة (تُحفظ بقاعدة البيانات وتصل فوراً للطرف الآخر)
        // — لكن ليس لهدايا الغرفة: هذي تظهر كإعلان داخل دردشة الغرفة نفسها (فقاعة ذهبية)، لا كرسالة
        // خاصة ولا فقاعة إشعار عائمة فوق الغرفة (كان هذا هو السلوك المزعج سابقاً)
        let savedMessage = null;
        let unreadCountForReceiver = 0;

        if (context === 'private_chat' && !cleanRoomId) {
            const participants = [senderId.toString(), receiverId.toString()].sort();
            const chatId = participants.join('_');

            // 🐛 إصلاح تسابق نظري: find-then-create غير ذرّي — لو نُفِّذ نداءان لنفس المحادثة
            // بالتوازي (ممكن الآن بما أن دفعات الكومبو لا تُسلسَل تطبيقياً بعد الآن، راجع
            // processGiftCombo)، كلاهما يجد null فيحاولان الإنشاء معاً فيصطدم أحدهما بفهرس
            // unique على chatId. upsert ذرّي على مستوى القاعدة يغلق هذا تماماً بغض النظر عن التزامن
            const chat = await PrivateChat.findOneAndUpdate(
                { chatId },
                {
                    $setOnInsert: {
                        chatId,
                        participants,
                        participantData: [
                            { userId: senderId, username: sender.username, profileImage: sender.profileImage },
                            { userId: receiverId, username: receiver.username, profileImage: receiver.profileImage }
                        ]
                    }
                },
                { upsert: true, new: true, setDefaultsOnInsert: true }
            );

            const newMessage = await PrivateMessage.create({
                chatId,
                sender: senderId,
                receiver: receiverId,
                type: 'gift',
                content: `${gift.name}${qty > 1 ? ' × ' + qty : ''}`,
                metadata: {
                    giftId: gift._id,
                    giftImage: safeGiftImage,
                    giftPrice: totalPrice,
                    giftQuantity: qty
                }
            });

            chat.lastMessage = `🎁 هدية ${gift.name}`;
            chat.lastMessageAt = new Date();
            chat.lastMessageBy = senderId;
            chat.messageCount += 1;
            const currentUnread = chat.unreadCount.get(receiverId.toString()) || 0;
            chat.unreadCount.set(receiverId.toString(), currentUnread + 1);
            chat.hiddenBy = chat.hiddenBy.filter(id =>
                id.toString() !== senderId.toString() && id.toString() !== receiverId.toString()
            );
            await chat.save();

            savedMessage = await PrivateMessage.findById(newMessage._id)
                .populate('sender', 'username profileImage')
                .lean();

            unreadCountForReceiver = chat.unreadCount.get(receiverId.toString()) || 0;

            if (receiver.socketId && io) {
                io.to(receiver.socketId).emit('privateMessageReceived', {
                    message: savedMessage,
                    chatId: chat.chatId,
                    senderId: senderId,
                    senderName: sender.username
                });
            }
        }

        // ✅ مصدر الحقيقة الوحيد لعرض الهدية بالغرفة (راجع تعليق emitGiftSent) — حدث واحد فوري
        // يصل للجميع بمن فيهم المُرسِل نفسه، فيُشغَّل محرّك العرض الجديد (GiftStage) من نفس
        // المكان تماماً لكل من بالغرفة بلا استثناء
        if (cleanRoomId && io) {
            emitGiftSent(io, { roomId: cleanRoomId, sender, receivers: [receiver], gift, qty });
        }

        if (sender.socketId && io) {
            io.to(sender.socketId).emit('balanceUpdate', { newBalance: sender.balance, newCoins: sender.coins });
        }

        if (receiver.socketId && io) {
            io.to(receiver.socketId).emit('giftReceived', giftEventPayload);
        }
        if (sender.socketId && io) {
            io.to(sender.socketId).emit('giftSentConfirmation', giftEventPayload);
        }

                // 🐛 إصلاح أداء: كانا يُنتظران بالتتابع (await فقرة فقرة) — كل واحد يقرأ ويحفظ مستند
        // مستخدم كامل بشكل منفصل، فيتضاعف زمن استجابة إرسال الهدية بلا فائدة بما أنهما يعدّلان
        // مستخدمين مختلفين تماماً (لا تعارض بينهما). تشغيلهما معاً يقلّص هذا الجزء من التأخير
        // إلى النصف تقريباً — وهو أحد أسباب "تعليق زر الإرسال لحظة" بالإعجاب السريع بالواجهة
        await Promise.all([
            addGiftExperience(io, senderId, totalPrice, 'sender'),
            addGiftExperience(io, receiverId, totalPrice, 'receiver')
        ]);
        // ✅ لا يُنتظَر (fire-and-forget) — تحديث الشارات لا يجب أن يؤخّر استجابة إرسال الهدية
        broadcastSupportLevelUpdate(io, senderId, 'giving', totalPrice);
        awardFanPoints(io, receiverId, senderId, totalPrice);

        res.status(201).json({
            status: 'success',
            message: `تم إرسال هدية ${gift.name} بنجاح`,
            data: {
                giftLog,
                newSenderCoins: sender.coins,
                message: savedMessage,
                unreadCount: unreadCountForReceiver
            }
        });

    } catch (error) {
        console.error('[ERROR] in sendGift:', error);
        res.status(500).json({ status: 'error', message: 'حدث خطأ في الخادم أثناء إرسال الهدية' });
    }
};

// =====================================================
// ✅ قيم الكمية الوحيدة المسموحة بمحرّك الكومبو — طلب صريح (هدايا v2): ×1/×10/×66/×99/×188/
// ×520/×1314 (تطابق rules.quantities بواجهة المتجر وshop prototype حرفياً؛ كانت ×1/×6/×66/
// ×166/×999 بالإصدار السابق). 🐛 إصلاح قديم لا يزال سارياً: قيمة غير ضمن هذي القائمة تُرفَض
// صراحة برمز BAD_QTY بدل تشذيبها لحدّ أقصى صامت (كان يُسلِّم عداً أقل وبسعر أقل مما يراه العميل)
// ✅ القائمة المُعلَنة فقط بـrules.quantities — العميل الجديد (شيت الهدايا v2) لا يرى أو
// يستخدم إطلاقاً القيم القديمة أدناه
const COMBO_QUANTITIES = [1, 10, 66, 99, 188, 520, 1314];
// 🛡️ chore/remove-legacy: حُذفت كميات التوافق الخلفي القديمة (×6/×166/×999 — كانت لعملاء
// الواجهة المخبّأة قبل نشر هدايا v2، راجع PR #106) بعد مضيّ مهلة التوافق كاملة بلا عملاء قدامى

// ✅ طلب صريح (عطل الكمية المالي ×66 — "تعريف الإنجاز"): القائمة أعلاه الآن افتراضي احتياطي
// فقط — المصدر الحقيقي SystemSettings.comboQuantities (قابل للتعديل من لوحة الإدارة، راجع
// adminController.updateComboQuantities). يُستخدَم الافتراضي فقط لو لم تحمل الوثيقة أي قيمة بعد
async function getAllowedComboQuantities() {
    const SystemSettings = require('../models/SystemSettings');
    const settings = await SystemSettings.getSettings();
    const list = (Array.isArray(settings.comboQuantities) && settings.comboQuantities.length > 0)
        ? settings.comboQuantities : COMBO_QUANTITIES;
    return new Set(list);
}
exports.getAllowedComboQuantities = getAllowedComboQuantities;

// ✅ طلب صريح (هدايا v2): مهلة انتهاء جلسة الكومبو بعد آخر ضغطة — رقم إعلاني فقط بواجهة
// rules.comboWindowMs (العميل هو من يُطبِّقها فعلياً بعدّاد دائرة الكومبو)، لا إنفاذ خادمي مباشر لها حالياً
const COMBO_WINDOW_MS = 3000;

// 🛡️ طلب صريح بمراجعة PR #106: مستلمو الهدية داخل غرفة لا يقتصرون على الجالسين على مقعد —
// مستمع (لم يجلس بعد) متصل حالياً بقناة دردشة الغرفة (room-chat-<roomId>، نفس العضوية التي
// يعتمد عليها getRoomViewers/broadcastRoomViewerCount بـsocketService.js) صالح أيضاً كمستلم.
// للقراءة فقط — io.sockets.adapter.rooms محلي بهذي العملية (لا Redis adapter هنا)، فمزامن
// بالكامل بلا حاجة لـfetchSockets غير المتزامنة
function getConnectedRoomUserIds(io, roomId) {
    const ids = new Set();
    if (!io) return ids;
    const socketIds = io.sockets.adapter.rooms.get(`room-chat-${roomId}`);
    if (!socketIds) return ids;
    for (const socketId of socketIds) {
        const s = io.sockets.sockets.get(socketId);
        if (s?.user?.id) ids.add(s.user.id.toString());
    }
    return ids;
}

// 🛡️ إصلاح جذري (الموثوقية والسرعة — السبب الجذري أ): كانت كل هذي القراءات/التحقّقات (الغرفة،
// المستلمون، المُرسِل، الهدية، المستلمون الصالحون) + سجلّ الهدايا تُنفَّذ كلها داخل نفس معاملة
// Mongo التي تحمل الخصم الذري — فتطول مدة المعاملة الفعلية كثيراً، وأي دفعتين متزامنتين لنفس
// المُرسِل (كانتا ممكنتين فعلياً قبل هذا الإصلاح — راجع تعليق createComboSender بالعميل)
// تتضاربان على القراءة قبل الكتابة فتتسبّبان بإعادة محاولات Mongo (write conflict retries)
// تتجاوز أحياناً مهلة الـ6 ثوانٍ بالعميل. الآن: كل هذا التحضير (prepareGiftComboSend) قراءات
// بحتة بلا أي معاملة إطلاقاً — تُنفَّذ قبل بدء أي معاملة، ونتيجتها (التكلفة الإجمالية فقط)
// تُمرَّر لاحقاً لعملية الخصم الذرّية الوحيدة الحرجة مالياً (buildGiftWalletEntries). سجلّ الهدايا
// (GiftLog) لم يعد جزءاً من أي معاملة أيضاً — انتقل لـrunGiftComboSideEffects كأثر جانبي
// best-effort (راجع تعليقها) — فمعاملة مسار gift:combo الآن لا تحمل إطلاقاً أي شيء عدا حجز
// GiftComboTx + الخصم الذرّي نفسه (راجع settleGiftComboClaim بـsocketService.js الجديد)
// 🛡️ طلب صريح بمراجعة PR #106: io مطلوب (للقراءة فقط — فحص عضوية قناة الغرفة الحيّة)
// ✅ audience اختياري ('all'|'selected') — فقط لمسار البث العام (الدردشة العامة، بلا roomId):
// 'all' يُحِل المستلمين من عضوية قناة 'public-room' الحيّة بالسيرفر نفسه (لا يُوثَق بأي قائمة
// من العميل، تماماً كمسار REST القديم sendPublicGift)، 'selected'/افتراضي يستخدم recipientIds
// من العميل بحدّ 20 (نفس حدّ sendPublicGift). بلا audience: السلوك الأصلي (غرفة صوت أو دردشة
// خاصة مباشرة) بلا أي تغيير
async function prepareGiftComboSend({ senderId, giftId, quantity, taps = 1, recipientIds, roomId, audience, io }) {
    const qty = Number(quantity);
    const allowedComboQty = await getAllowedComboQuantities();
    if (!allowedComboQty.has(qty)) {
        throw Object.assign(new Error('كمية غير صالحة'), { code: 'BAD_QTY' });
    }
    // ✅ fix/gift-send-batching: رُفعت من 60 إلى 200 (طلب صريح — سقف معقول لكل دفعة واحدة، كافٍ
    // حتى لأطول نافذة تجميع ممكنة أثناء ضغط مستمر سريع جداً دون إرهاق المعاملة)
    const tapCount = Math.max(1, Math.min(parseInt(taps) || 1, 200));

    let seatFilteredRecipientIds;
    let cleanRoomId = null;

    if (audience) {
        // ✅ مسار البث العام (دردشة عامة، بلا غرفة صوت) — نفس منطق/حماية sendPublicGift تماماً
        if (audience === 'all') {
            const ids = [];
            const room = io ? io.sockets.adapter.rooms.get('public-room') : null;
            if (room) {
                for (const socketId of room) {
                    const s = io.sockets.sockets.get(socketId);
                    if (s?.user?.id && s.user.id.toString() !== senderId.toString()) ids.push(s.user.id.toString());
                }
            }
            seatFilteredRecipientIds = [...new Set(ids)];
        } else {
            seatFilteredRecipientIds = Array.isArray(recipientIds)
                ? [...new Set(recipientIds.map(String))].filter(id => id !== senderId.toString()).slice(0, 20)
                : [];
        }
        if (seatFilteredRecipientIds.length === 0) {
            throw Object.assign(new Error('لا يوجد مستلمون متاحون حالياً'), { code: 'NO_RECIPIENTS' });
        }
    } else {
        // 🛡️ طلب صريح (هدايا v2): roomId مُرسَل يجب أن يحل لغرفة نشطة حقيقية فعلاً — بخلاف
        // السابق (أي ObjectId غير صالح كان يُعامَل بصمت كـ"بلا غرفة")، رفض صريح NO_ROOM الآن.
        // يمنع عميلاً مُعدَّلاً من إرسال roomId وهمي لتفادي فحص "المقعد الحقيقي" أدناه بالكامل
        let room = null;
        cleanRoomId = (roomId && mongoose.Types.ObjectId.isValid(roomId)) ? roomId : null;
        if (roomId && !cleanRoomId) {
            throw Object.assign(new Error('معرّف غرفة غير صالح'), { code: 'NO_ROOM' });
        }
        if (cleanRoomId) {
            room = await VoiceRoom.findOne({ _id: cleanRoomId, status: 'active' }).select('seats.user');
            if (!room) {
                throw Object.assign(new Error('الغرفة غير موجودة أو أُغلقت'), { code: 'NO_ROOM' });
            }
        }

        // 🛡️ طلب صريح: recipientIds تُقبَل فقط لمن هو فعلياً بهذي الغرفة تحديداً الآن (لا أي معرّف
        // مستخدم اعتباطي كالسابق) حين تُرسَل من داخل غرفة — من هو خارج الغرفة كلياً يُستبعَد بصمت
        // (نفس فلسفة استبعاد المحظورين/الحسابات الآلية أدناه، لا رفض الطلب كاملاً لمجرد مستلم
        // واحد غير صالح بينهم). بلا roomId (دردشة خاصة): السلوك القديم كما هو، بلا فحص عضوية
        // 🛡️ طلب صريح بمراجعة PR #106: "مشغول مقعد فعلياً" كان صارماً أكثر من اللازم — إهداء
        // مستمع من ملفه الشخصي (لم يجلس على مقعد بعد) كان يُرفَض خطأً. مقبول الآن أيضاً من هو
        // متصل حالياً بقناة دردشة الغرفة (مستمع)، لا الجالسين فقط — لا يزال مَن هو خارج الغرفة
        // كلياً (لا جالس ولا متصل بقناتها) مرفوضاً تماماً كالسابق
        const seatedUserIds = room ? new Set(room.seats.filter(s => s.user).map(s => s.user.toString())) : null;
        const connectedUserIds = room ? getConnectedRoomUserIds(io, cleanRoomId) : null;
        const cleanRecipientIds = Array.isArray(recipientIds)
            ? [...new Set(recipientIds.map(String))].filter(id => id !== senderId.toString()).slice(0, 80)
            : [];
        seatFilteredRecipientIds = seatedUserIds
            ? cleanRecipientIds.filter(id => seatedUserIds.has(id) || connectedUserIds.has(id))
            : cleanRecipientIds;
        if (seatFilteredRecipientIds.length === 0) {
            throw Object.assign(new Error('يجب اختيار مستلم واحد على الأقل'), { code: 'NO_RECIPIENTS' });
        }
    }

    const [sender, catalogGift, receivers] = await Promise.all([
        User.findById(senderId),
        Gift.findById(giftId),
        User.find({ _id: { $in: seatFilteredRecipientIds } }).select('username profileImage socketId blockedUsers isBot')
    ]);

    if (!sender) {
        throw Object.assign(new Error('يرجى تسجيل الدخول من جديد'), { code: 'NO_SENDER' });
    }

    // ✅ طلب صريح (هدايا v2 — المرحلة 4): giftId قد يكون هدية مخصّصة (CustomGift) لا هدية
    // كتالوج عادية — يُحاوَل أولاً كـGift عادية (الحالة الأشيع بفارق كبير)، وفقط لو لم توجد
    // تُفحَص كـCustomGift. مملوكة لي + "approved" فقط قابلة للإرسال. تُطبَّع هنا لنفس الشكل
    // الذي يتوقعه بقية هذي الدالة (و runGiftComboSideEffects بعدها) — فلا يحتاج أي كود لاحق
    // معرفة مصدرها إطلاقاً (name/imageUrl/price بدل name/imageUrl/discountedPrice+sendPrice)
    let gift = catalogGift;
    if (!gift) {
        const CustomGift = require('../models/CustomGift');
        const customGift = await CustomGift.findById(giftId);
        if (customGift) {
            if (customGift.owner.toString() !== senderId.toString()) {
                throw Object.assign(new Error('لا يمكنك إرسال هدية مخصّصة ليست لك'), { code: 'NO_GIFT' });
            }
            if (customGift.status !== 'approved') {
                throw Object.assign(new Error('هذي الهدية المخصّصة ما زالت قيد المراجعة أو مرفوضة'), { code: 'NO_GIFT' });
            }
            gift = {
                _id: customGift._id, name: customGift.name, imageUrl: customGift.imageUrl,
                category: 'custom', isActive: true, discountedPrice: null, price: customGift.sendPrice,
                animation: null
            };
        }
    }
    if (!gift || !gift.isActive) {
        throw Object.assign(new Error('الهدية غير متوفرة حالياً'), { code: 'NO_GIFT' });
    }

    // 🛡️ استبعاد أي علاقة حظر (بأي اتجاه) والحسابات الآلية — نفس حماية الإرسال الفردي بالضبط
    const senderBlocked = new Set((sender.blockedUsers || []).map(id => id.toString()));
    const validReceivers = receivers.filter(r =>
        !r.isBot &&
        !senderBlocked.has(r._id.toString()) &&
        !(r.blockedUsers || []).map(id => id.toString()).includes(senderId.toString())
    );
    if (validReceivers.length === 0) {
        throw Object.assign(new Error('لا يوجد مستلمون متاحون للإرسال'), { code: 'NO_VALID_RECIPIENTS' });
    }

    // 🛡️ feat/fanclub-v2-ui: "هدية النادي" الحصرية — تُفحَص لكل مستلم على حدة (كل مستلِم هو
    // "مالك نادٍ" محتمل مستقل)؛ رفض الدفعة كاملة لو فشل فحص أي مستلم (رفض ذرّي، لا إرسال جزئي
    // لمستلمين صالحين ومستبعَد صامت للباقي). لا أثر على أي هدية عادية إطلاقاً
    if (gift.isFanClubExclusive) {
        const { assertFanClubExclusiveGiftEligible } = require('./fanClubController');
        for (const r of validReceivers) {
            await assertFanClubExclusiveGiftEligible(gift, senderId, r._id);
        }
    }

    const unitPrice = gift.discountedPrice || gift.price;
    const effectiveQty = qty * tapCount;
    const totalPrice = unitPrice * effectiveQty; // لكل مستلم (تشمل كل الضغطات المُجمَّعة بهذي الدفعة)
    const totalCost = totalPrice * validReceivers.length; // الإجمالي الحقيقي المخصوم فعلياً = price × taps × quantity × recipients.length
    const safeGiftImage = gift.imageUrl || '';

    return { sender, gift, validReceivers, unitPrice, totalPrice, totalCost, effectiveQty, cleanRoomId, safeGiftImage };
}
exports.prepareGiftComboSend = prepareGiftComboSend;

// 🛡️ إصلاح جذري (مراجعة أمنية — سجلّ الهدايا هو سجل القيمة المالية الحقيقي للمُستلِم، لا
// مجرّد أثر عرض): أي عملية إهداء ناجحة (خصم
// المُرسِل التزم بالفعل) يجب أن تُنتج سجلّ GiftLog مطابقاً لها ذرّياً بنفس المعاملة، لا كأثر
// جانبي best-effort بعد الـack كبقية الآثار (دردشة/PK/دعم/خبرة/نادي معجبين — تلك عروض/تنافس
// قابلة لإعادة الحساب، بلا مسار استبدال نقدي مباشر، فيبقى تأجيلها آمناً تماماً). لو انهار
// السيرفر أو أُعيد تشغيله بين التزام الخصم وتشغيل الأثر الجانبي، المُرسِل كان سيُخصَم فعلياً
// بينما المُستلِم لا يحصل على سجلّه أبداً — فقدان قيمة حقيقي بلا أي أثر يسمح بالتعافي
function buildGiftLogEntries({ senderId, gift, validReceivers, effectiveQty, unitPrice, totalPrice, cleanRoomId }) {
    return validReceivers.map(r => ({
        sender: senderId, receiver: r._id, gift: gift._id,
        giftName: gift.name, giftImage: gift.imageUrl,
        quantity: effectiveQty, unitPrice, totalPrice, context: 'private_chat', room: cleanRoomId
    }));
}

// ✅ غلاف رقيق يحافظ على نفس السلوك الخارجي القديم بالضبط (تحضير + خصم + سجلّ الهدايا، كله
// بنفس المعاملة المُمرَّرة) — تستخدمه processGiftCombo (مسار REST/sendGiftBatch) فقط الآن؛
// مسار gift:combo الحيّ (settleGiftComboClaim) يستدعي prepareGiftComboSend وbuildGiftWalletEntries
// منفصلتين (التحضير خارج أي معاملة، الخصم + سجلّ الهدايا معاً داخلها) — راجع التعليق أعلى
// prepareGiftComboSend
async function reserveGiftCombo({ session, senderId, giftId, quantity, taps = 1, recipientIds, roomId, audience, io }) {
    const prepared = await prepareGiftComboSend({ senderId, giftId, quantity, taps, recipientIds, roomId, audience, io });
    const linkedFlags = await Promise.all(prepared.validReceivers.map(r => linkageService.areLinked(senderId, r._id)));

    // ✅ الخصم الذرّي أولاً (كالتصميم الأصلي) — رصيد غير كافٍ يجب ألا يترك أي GiftLog "شبحي"
    // خلفه، حتى لو استُدعيت هذي الدالة مباشرة بلا معاملة محيطة تتراجع عنه بنفسها
    const idemBase = new mongoose.Types.ObjectId();
    const entries = await buildGiftWalletEntries({
        senderId, receiverIds: prepared.validReceivers.map(r => r._id), totalCost: prepared.totalCost, session,
        idemBase, linkedFlags
    });
    const postedEntries = await walletService.post(entries, session);

    await GiftLog.insertMany(buildGiftLogEntries({
        senderId, gift: prepared.gift, validReceivers: prepared.validReceivers, effectiveQty: prepared.effectiveQty,
        unitPrice: prepared.unitPrice, totalPrice: prepared.totalPrice, cleanRoomId: prepared.cleanRoomId
    }), { session });

    const updatedSender = await User.findById(senderId).select('coins').session(session);
    prepared.sender.coins = updatedSender.coins;
    return { ...prepared, postedEntries };
}
exports.reserveGiftCombo = reserveGiftCombo;

// ✅ طلب صريح (هدايا v2): كل "الأثر الجانبي" غير الحرج مالياً — بثّ الغرفة/الدردشة الخاصة،
// نقاط PK/مستوى الغرفة/التحدي، الخبرة (wealthLevel/wealthXp)، نقاط نادي المعجبين — يُنفَّذ
// هنا فقط بعد نجاح التزام معاملة reserveGiftCombo/settleGiftComboClaimInner فعلياً، لا قبله
// ولا ضمن نفس المعاملة (لا حاجة لضمانها ذرّياً مع الخصم نفسه — fire-and-forget/best-effort
// كما كانت دوماً بهذا المشروع؛ كلها قابلة لإعادة الحساب وبلا مسار استبدال نقدي مباشر، بعكس
// سجلّ الهدايا GiftLog الذي التزم بالفعل داخل المعاملة نفسها — راجع buildGiftLogEntries)
// 🛡️ comboId اختياري (موجود فقط لمسار gift:combo عبر Socket.IO — راجع socketService.js؛
// REST/sendGiftBatch بلا مفهوم جلسة كومبو أصلاً) — يُمرَّر لـemitGiftSent كـcomboKey، حقل
// معلوماتي بحت بحمولة gift:sent (منفصل تماماً عن eventId الفريد الحقيقي لكل حدث)
async function runGiftComboSideEffects({ io, sender, gift, validReceivers, unitPrice, totalCost, totalPrice, effectiveQty, cleanRoomId, safeGiftImage, comboId, postedEntries }) {
    const senderId = sender._id;

    // ✅ feat/live-hours-host-center: مستقلة عن سياق الغرفة عمداً (راجع نفس التعليق بمسار
    // الإرسال الفردي) — محفظة كل مستلم (beans_w/beans_p) تُحسَب بمسبحه الأسبوعي بصرف النظر
    // عن كون الهدية دُفِعت بغرفة أو دردشة خاصة
    try {
        await creditHostWeeklyGiftBeans(postedEntries);
    } catch (poolError) {
        console.error('[HOST POOL] Failed to credit weekly beans:', poolError);
    }

    if (cleanRoomId) {
        try {
            await applyGiftToActiveBattle(io, cleanRoomId, totalCost, sender, effectiveQty * validReceivers.length, effectiveQty);
        } catch (battleError) {
            console.error('[PK BATTLE] Failed to apply gift score:', battleError);
        }
        try {
            await applyGiftToRoomSupport(io, cleanRoomId, totalCost, sender);
        } catch (supportError) {
            console.error('[ROOM LEVEL] Failed to apply support points:', supportError);
        }
        // ✅ مصدر الحقيقة الوحيد لعرض الهدية بالغرفة (راجع تعليق emitGiftSent) — مرة واحدة فقط
        // للغرفة كلها بصرف النظر عن عدد المستلمين، يصل للجميع بمن فيهم المُرسِل نفسه
        if (io) {
            emitGiftSent(io, { roomId: cleanRoomId, sender, receivers: validReceivers, gift, qty: effectiveQty, comboKey: comboId });
        }
    }

    // ✅ لكل مستلم بالتوازي: إعلان الغرفة (لو بغرفة) أو رسالة دردشة خاصة حقيقية (لو بلا سياق
    // غرفة — نفس سلوك الإرسال الفردي بالضبط)، ثم بث الحدث اللحظي — الكل بنفس اللحظة تقريباً.
    // savedMessages تُجمَع لإرجاع صدى الرسالة للمرسل نفسه (محادثة 1:1 بلا غرفة فقط — راجع
    // استخدامها بمعالج gift:combo كي يُظهر العميل فقاعة الهدية بنافذة محادثته المفتوحة فوراً)
    const savedMessages = [];
    await Promise.all(validReceivers.map(async (receiver) => {
        const receiverId = receiver._id.toString();
        const giftEventPayload = {
            giftId: gift._id, giftName: gift.name, giftImage: safeGiftImage, quantity: effectiveQty,
            fromUserId: senderId, fromUsername: sender.username, fromProfileImage: sender.profileImage,
            animation: gift.animation, context: 'private_chat', timestamp: new Date().toISOString()
        };

        if (cleanRoomId) {
            // ✅ تحدي الأعضاء يُحسَب لكل مستلم على حدة (بعكس PK/مستوى الغرفة أعلاه، المحسوبين
            // إجمالاً) — مستلمو الإرسال الجماعي قد يكونون بفريقين مختلفين، فلا يصح تجميعهم
            try {
                await applyGiftToActiveSeatChallenge(io, cleanRoomId, receiverId, totalPrice, sender);
            } catch (challengeError) {
                console.error('[SEAT CHALLENGE] Failed to apply gift score:', challengeError);
            }
            // 🛡️ طلب صريح بمراجعة PR (بند 6): عداد دعم مقعد كل مستلم على حدة — بنفس قيمته
            // الحقيقية بهذي الدفعة (totalPrice لكل مستلم، لا totalCost الإجمالي أعلاه)، ومُجمَّع
            // الآن بنفس نافذة 500ms (راجع emitRoomSupportUpdated)
            if (io) {
                const total = addRoomSupportTotal(cleanRoomId.toString(), receiverId, totalPrice);
                emitRoomSupportUpdated(io, cleanRoomId, receiverId, total);
            }
        } else {
            const participants = [senderId.toString(), receiverId].sort();
            const chatId = participants.join('_');
            // 🐛 إصلاح تسابق فعلي: find-then-create غير ذرّي — بما أن دفعات الكومبو المتعددة لنفس
            // المرسل لا تُسلسَل تطبيقياً بعد الآن (راجع الشرح بـsocketService.js/gift:combo)،
            // يمكن لدفعتين متتاليتين بنفس المحادثة أن تُنفَّذا بالتوازي فعلياً، فيجد كلاهما
            // null ويحاولان الإنشاء معاً، فيصطدم أحدهما بفهرس unique على chatId ويفشل الطلب
            // كاملاً رغم أن الخصم نجح فعلاً قبله — هذا بالضبط أحد أسباب "الهدية لا تصل والرصيد
            // يُخصَم". upsert ذرّي على مستوى القاعدة يغلق هذا تماماً بغض النظر عن التزامن
            const chat = await PrivateChat.findOneAndUpdate(
                { chatId },
                {
                    $setOnInsert: {
                        chatId, participants,
                        participantData: [
                            { userId: senderId, username: sender.username, profileImage: sender.profileImage },
                            { userId: receiverId, username: receiver.username, profileImage: receiver.profileImage }
                        ]
                    }
                },
                { upsert: true, new: true, setDefaultsOnInsert: true }
            );
            const newMessage = await PrivateMessage.create({
                chatId, sender: senderId, receiver: receiverId, type: 'gift',
                content: `${gift.name}${effectiveQty > 1 ? ' × ' + effectiveQty : ''}`,
                metadata: { giftId: gift._id, giftImage: safeGiftImage, giftPrice: totalPrice, giftQuantity: effectiveQty }
            });
            chat.lastMessage = `🎁 هدية ${gift.name}`;
            chat.lastMessageAt = new Date();
            chat.lastMessageBy = senderId;
            chat.messageCount += 1;
            const currentUnread = chat.unreadCount.get(receiverId) || 0;
            chat.unreadCount.set(receiverId, currentUnread + 1);
            chat.hiddenBy = chat.hiddenBy.filter(id => id.toString() !== senderId.toString() && id.toString() !== receiverId);
            await chat.save();
            const populatedMessage = await PrivateMessage.findById(newMessage._id)
                .populate('sender', 'username profileImage')
                .lean();
            savedMessages.push(populatedMessage);
            if (receiver.socketId && io) {
                io.to(receiver.socketId).emit('privateMessageReceived', {
                    message: populatedMessage, chatId: chat.chatId, senderId, senderName: sender.username
                });
            }
            // 🛡️ إصلاح جذري (الموثوقية والسرعة — السبب الجذري ب): صدى فقاعة هديتي بنافذة
            // محادثتي المفتوحة كان يصل فقط عبر res.message بالـack — الذي أصبح يُرسَل فوراً
            // الآن قبل وصولنا هنا (راجع معالج gift:combo بـsocketService.js). حدث مخصَّص جديد
            // لصدى المُرسِل نفسه (لا privateMessageReceived — ذاك للمستلم الحقيقي فقط ومبني
            // على افتراض "رسالة من شخص آخر")، يصل خلال الأثر الجانبي بلا حاجة لانتظار الـack
            if (sender.socketId && io) {
                io.to(sender.socketId).emit('privateMessageSentEcho', {
                    message: populatedMessage, chatId: chat.chatId, receiverId
                });
            }
        }

        if (receiver.socketId && io) {
            io.to(receiver.socketId).emit('giftReceived', giftEventPayload);
        }
    }));

    if (sender.socketId && io) {
        io.to(sender.socketId).emit('balanceUpdate', { newBalance: sender.balance, newCoins: sender.coins });
    }

    // 🐛 إصلاح أداء: نفس نمط التتابع غير الضروري بأعلى — دمج المرسل مع كل المستلمين بنداء
    // Promise.all واحد بدل انتظار المرسل أولاً ثم الدُفعة. senderWealth = أول عنصر دوماً
    // (المرسل أول مدخل بالمصفوفة) — طلب صريح: wealthLevel/wealthXp/requiredXp الحقيقية
    // بعد منح الخبرة الفعلي (لا سقف أقصى للمرسل بعد اليوم، راجع addGiftExperience)
    const [senderWealth] = await Promise.all([
        addGiftExperience(io, senderId, totalCost, 'sender'),
        ...validReceivers.map(r => addGiftExperience(io, r._id, totalPrice, 'receiver'))
    ]);
    // ✅ لا يُنتظَر — تحديث الشارات لا يجب أن يؤخّر استجابة إرسال الهدية
    broadcastSupportLevelUpdate(io, senderId, 'giving', totalCost);
    validReceivers.forEach(r => {
        awardFanPoints(io, r._id, senderId, totalPrice); // ✅ totalPrice = لكل مستلم على حدة (وليس totalCost الإجمالي)
    });

    return {
        balance: sender.coins,
        recipientCount: validReceivers.length,
        giftName: gift.name,
        // ✅ صدى الرسالة فقط لحالة الإرسال الخاص الفردي (مستلم واحد بلا غرفة) — نفس حالة
        // الاستخدام الوحيدة التي تحتاجه العميل فعلياً (محادثة 1:1 مفتوحة)
        message: (!cleanRoomId && savedMessages.length === 1) ? savedMessages[0] : null,
        // ✅ احتياط (grantGiftXp يُرجع null نادراً — خطأ غير متوقع بالمنح نفسه فقط، راجع تعليقه)
        // بقيمة sender الحالية بدل قيمة مضلِّلة
        wealthLevel: senderWealth ? senderWealth.level : sender.level,
        wealthXp: senderWealth ? senderWealth.experience : sender.experience,
        requiredXp: senderWealth ? senderWealth.requiredXp : calculateRequiredXp(sender.level)
    };
}
exports.runGiftComboSideEffects = runGiftComboSideEffects;

// ✅ طلب صريح (هدايا v2): الواجهة الخارجية لمسار REST (sendGiftBatch) — بلا GiftComboTx (لا
// idempotency-key لنداء HTTP مباشر، خلاف معالج gift:combo)، فتدير معاملتها الخاصة هنا فقط
// حول reserveGiftCombo، ثم تُشغِّل الأثر الجانبي بعد الالتزام مباشرة. يحافظ على نفس التوقيع
// الخارجي بالضبط الذي كان عليه processGiftCombo قبل الفصل — sendGiftBatch لا يتغيّر إطلاقاً
async function processGiftCombo({ io, senderId, giftId, quantity, taps = 1, recipientIds, roomId }) {
    const session = await mongoose.startSession();
    let reserved;
    try {
        await session.withTransaction(async () => {
            reserved = await reserveGiftCombo({ session, senderId, giftId, quantity, taps, recipientIds, roomId, io });
        });
    } finally {
        await session.endSession();
    }
    return runGiftComboSideEffects({ io, ...reserved });
}
exports.processGiftCombo = processGiftCombo;

// 🛡️ إصلاح جذري (الموثوقية والسرعة — السبب الجذري أ): طابور داخل العملية لكل مُرسِل — يُسلسِل
// محاولات settleGiftComboClaim لنفس المستخدم (يغطي حتى عدّة تبويبات مفتوحة بنفس الحساب) كي لا
// تتنافس معاملتان على نفس وثيقة المستخدم بنفس اللحظة. بخلاف محاولة سابقة بهذا المشروع استخدمت
// قفلاً مشابهاً (راجع تعليقها المحذوف أعلى isGiftComboRateLimited) وتسبّبت بتراكم تأخير حقيقي:
// تلك كانت تُسلسِل "دفعة ثقيلة" (قراءات الغرفة/الهدية/المستلمين + الخصم + سجلّ الهدايا كلها
// معاً) — الآن "القسم الحرج" المُسلسَل هنا صغير جداً (تحضير سريع + خصم ذرّي واحد فقط، لا سجلّ
// هدايا ولا أي أثر جانبي)، فإضافته هنا لا تُراكم تأخيراً محسوساً حتى مع ضغط مستمر سريع. أيضاً
// مع العميل الجديد بعمق أنبوب 1 (pipeline depth 1 — دفعة واحدة فقط معلّقة بأي لحظة لكل جلسة
// كومبو)، هذا الطابور نادراً ما يُسلسِل أي شيء فعلياً بالاستخدام العادي (تبويب واحد) — يبقى فقط
// كحارس ضد تبويبات متعددة/أي عميل مُعدَّل يحاول إرسال دفعات متوازية فعلياً
const giftComboUserQueues = new Map(); // senderId(string) → Promise (ذيل آخر مهمة مجدولة)
function enqueueGiftCombo(senderId, taskFn) {
    const key = senderId.toString();
    const prev = giftComboUserQueues.get(key) || Promise.resolve();
    const result = prev.then(taskFn, taskFn); // ✅ تُنفَّذ المهمة بصرف النظر عن نجاح/فشل سابقتها
    const tracked = result.catch(() => {}).finally(() => {
        if (giftComboUserQueues.get(key) === tracked) giftComboUserQueues.delete(key); // ✅ لا تسرّب ذاكرة لمستخدمين غير نشطين
    });
    giftComboUserQueues.set(key, tracked);
    return result;
}

// ✅ طلب صريح (هدايا v2): يُغلِّف حجز GiftComboTx (idempotency) + الخصم الذرّي معاً بمعاملة
// Mongo حقيقية واحدة — يستخدمها معالج gift:combo بـsocketService.js حصراً (REST/sendGiftBatch
// لا idempotency-key له، يستخدم processGiftCombo أعلاه مباشرة). لا تلمس io/البث إطلاقاً
// (المستدعي يُشغِّل runGiftComboSideEffects بنفسه بعد نجاح الاستدعاء وبعد إرسال الـack فوراً —
// راجع socketService.js). مُصدَّرة منفصلة كي تُختبَر مباشرة بلا أي حاجة لمحاكاة Socket.IO كاملة
async function settleGiftComboClaim({ key, senderId, comboId, seq, giftId, quantity, taps, recipientIds, roomId, audience, io }) {
    return enqueueGiftCombo(senderId, () => settleGiftComboClaimInner({ key, senderId, comboId, seq, giftId, quantity, taps, recipientIds, roomId, audience, io }));
}
exports.settleGiftComboClaim = settleGiftComboClaim;

async function settleGiftComboClaimInner({ key, senderId, comboId, seq, giftId, quantity, taps, recipientIds, roomId, audience, io }) {
    const GiftComboTx = require('../models/GiftComboTx');

    // 🛡️ fix/gift-send-batching: هدايا الحظ لها محرّك إرسال مختلف جذرياً (qty سحبة RNG مستقلة
    // لكل وحدة، لا "ضرب كمية ثابتة × ضغطات") — تُكتشَف هنا مبكراً (قراءة خفيفة فقط) وتُحوَّل
    // لمسارها الخاص قبل أي من منطق prepareGiftComboSend العادي (الذي يفترض جدول الكميات
    // الثابت ALLOWED_COMBO_QTY، لا يصلح لهدايا الحظ إطلاقاً). نفس طابور enqueueGiftCombo لكل
    // مُرسِل يُسلسِل الاثنين معاً فعلياً (استدعاء settleGiftComboClaim الخارجي واحد لكليهما)
    // 🐛 إصلاح: select كان يقتصر على lucky/isActive فقط — price/discountedPrice/name
    // (تحتاجهما prepareLuckyComboSend لحساب السعر وrunLuckyComboSideEffects للبث) كانت
    // undefined دوماً، فكل وحدة تفشل فوراً بـ"amount يجب أن يكون عدداً صحيحاً موجباً"
    // 🛡️ perf/lucky-roundtrips: Gift لا يتغيّر إلا بحفظ إداري — ذاكرة مؤقتة بدل قراءة لكل إرسال
    // 🐛 إصلاح (تدقيق هدايا الحظ، بند 3): كان select يقتصر على lucky/isActive/price/discountedPrice/name
    // فقط — imageUrl/videoUrl/category/seatEffect (التي يحتاجها بثّ emitGiftSent لعرض صورة/فيديو
    // الهدية الحقيقية بالغرفة) كانت undefined دوماً، فكل هدية حظ تصل للعميل بصورة فارغة وتسقط
    // لرمز 🎁 عام، وتفوّت مسار الفيديو كامل الشاشة تماماً مهما أعدّ الإداري لها
    const { getCachedGift } = require('../utils/luckySendCache');
    const earlyGift = await getCachedGift(giftId, (id) => Gift.findById(id).select('lucky isActive price discountedPrice name imageUrl videoUrl category seatEffect videoAlpha videoScale'));
    if (earlyGift && earlyGift.isActive && earlyGift.lucky && earlyGift.lucky.tier) {
        return settleLuckyComboClaimInner({ key, senderId, comboId, seq, gift: earlyGift, taps, quantity, recipientIds, roomId });
    }

    // 🛡️ إصلاح جذري: التحضير (فحص الغرفة/المستلمين/الهدية، حساب التكلفة) قراءات بحتة الآن —
    // تُنفَّذ قبل بدء أي معاملة إطلاقاً (راجع تعليق prepareGiftComboSend الكامل)
    const prepared = await prepareGiftComboSend({ senderId, giftId, quantity, taps, recipientIds, roomId, audience, io });
    // ✅ قراءة بحتة أيضاً — قبل أي معاملة، بنفس منطق prepareGiftComboSend أعلاه
    const linkedFlags = await Promise.all(prepared.validReceivers.map(r => linkageService.areLinked(senderId, r._id)));

    let updatedSender = null;
    let txError = null;
    let postedEntries;
    try {
        await runMoneyTransaction(async (session) => {
            // ✅ حجز "ذرّي" لمفتاح هذي الدفعة أولاً، بنفس المعاملة — فهرس unique على key يضمن
            // أن إدراجين لنفس المفتاح بالتوازي، أحدهما فقط ينجح دائماً بغض النظر عن ترتيب
            // التنفيذ، فيُغلق تسابق "فحص ثم تنفيذ" بلا أي قفل تطبيقي. تضارب المفتاح يُسقِط
            // المعاملة بالكامل (لا حجز "شبحي" متبقٍ لو فشل الخصم لاحقاً بنفسه أيضاً)
            let claim;
            try {
                const created = await GiftComboTx.create([{ key, sender: senderId, comboId, seq, balanceAfter: 0 }], { session });
                claim = created[0];
            } catch (claimError) {
                if (claimError && claimError.code === 11000) {
                    throw Object.assign(new Error('duplicate seq'), { code: 'DUPLICATE_SEQ' });
                }
                throw claimError;
            }

            // 🛡️ إصلاح جذري: هذي المعاملة لا تحمل عدا حجز GiftComboTx أعلاه + الخصم الذرّي +
            // سجلّ الهدايا (GiftLog — قيمة المُستلِم الحقيقية، راجع تعليق buildGiftLogEntries
            // لسبب عودته لداخل المعاملة) — لا قراءات غرفة/مستلمين/هدية هنا (سبقتها خارج
            // المعاملة بـprepareGiftComboSend). إدراج واحد فقط (insertMany) فلا يُثقِل زمن
            // الالتزام محسوساً؛ بقية الآثار (دردشة/PK/دعم/خبرة/نادي معجبين) تبقى بعد الـack
            await GiftLog.insertMany(buildGiftLogEntries({
                senderId, gift: prepared.gift, validReceivers: prepared.validReceivers, effectiveQty: prepared.effectiveQty,
                unitPrice: prepared.unitPrice, totalPrice: prepared.totalPrice, cleanRoomId: prepared.cleanRoomId
            }), { session });

            const entries = await buildGiftWalletEntries({
                senderId, receiverIds: prepared.validReceivers.map(r => r._id), totalCost: prepared.totalCost, session,
                idemBase: claim._id, linkedFlags
            });
            postedEntries = await walletService.post(entries, session);

            const freshSender = await User.findById(senderId).select('coins').session(session);
            updatedSender = freshSender;
            claim.balanceAfter = updatedSender.coins;
            await claim.save({ session });
        }, { batchId: comboId, userId: senderId, units: quantity });
    } catch (e) {
        txError = e;
    }

    if (txError) {
        if (txError.code === 'DUPLICATE_SEQ') {
            // ✅ إعادة محاولة حقيقية بنفس comboId+seq (بعد انقطاع شبكة قبل استلام ack مثلاً، أو
            // إعادة محاولة العميل التلقائية بعد مهلة — راجع createComboSender بالعميل) —
            // المعاملة الأصلية التزمت فعلاً، نُرجع نفس balanceAfter المخزَّن بدل تنفيذ الخصم
            // ثانية. تُقرَأ بعد إغلاق الجلسة تماماً — لا علاقة لها بالمعاملة المُجهَضة أعلاه
            const existing = await GiftComboTx.findOne({ key }).select('balanceAfter').lean();
            return { duplicate: true, balanceAfter: existing ? existing.balanceAfter : 0 };
        }
        // ✅ buildGiftWalletEntries يُترجِم INSUFFICIENT_FUNDS بالفعل إلى عقد socketService.js/
        // العميل القديم (code:'INSUFFICIENT', balance, needed) — يصل هنا جاهزاً، فقط يُعاد رميه
        throw txError;
    }
    prepared.sender.coins = updatedSender.coins;
    return { duplicate: false, reserved: { ...prepared, postedEntries } };
}

// =====================================================
// 🛡️ fix/gift-send-batching: مسار دفعة هدايا الحظ عبر gift:combo — "taps" هنا هو عدد سحبات
// RNG المستقلة المطلوبة بهذي الدفعة (لا ضرب كمية ثابتة × تكرار كالهدايا العادية؛ هدايا الحظ
// ليس لها مفهوم "كمية" إطلاقاً، كل وحدة سحبة مستقلة فعلياً). مستلم واحد فقط (recipientIds
// بعنصر واحد بالضبط) — لا بثّ جماعي/جمهور لهدايا الحظ. نفس تصميم prepareGiftComboSend تماماً:
// كل القراءات (تحقق العمر 18+/الحظر/الغرفة/الإعدادات) تُنفَّذ قبل أي معاملة
// =====================================================
async function prepareLuckyComboSend({ senderId, gift, recipientIds, roomId }) {
    const receiverId = (Array.isArray(recipientIds) && recipientIds.length === 1) ? String(recipientIds[0]) : null;
    if (!receiverId) {
        throw Object.assign(new Error('هدايا الحظ لمستلم واحد فقط'), { code: 'NO_RECIPIENTS' });
    }
    if (receiverId === senderId.toString()) {
        throw Object.assign(new Error('لا يمكنك إرسال هدية لنفسك'), { code: 'NO_RECIPIENTS' });
    }

    const tier = gift.lucky.tier;
    const cleanRoomId = (roomId && mongoose.Types.ObjectId.isValid(roomId)) ? roomId : null;
    const { getActiveTable } = require('../utils/luckyOddsSeed');
    // 🛡️ perf/lucky-roundtrips: جدول الاحتمالات يتغيّر فقط بإصدار إداري جديد — ذاكرة مؤقتة
    // 🛡️ perf/lucky-e2e: القراءات الخمس أدناه مستقلة تماماً عن بعضها (لا نتيجة منها تعتمد على
    // أخرى — الغرفة بـroomId فقط، الارتباط بـsenderId/receiverId فقط، لا على بيانات المُرسِل/
    // المستلم المُحمَّلة). كانت تُنفَّذ بالتتابع (Promise.all للمرسل/المستلم، ثم انتظار منفصل
    // للغرفة، ثم انتظار منفصل لحالة الارتباط) — 3-4 round trips متتالية بدل واحد فعلياً.
    // getCachedLinked تُخزِّن النتيجة مؤقتاً بنفس فلسفة الهدية/جدول الاحتمالات: "غير مرتبطين" هي
    // الحالة الوحيدة القابلة للتغيّر لاحقاً (أبداً العكس)، فمهلة قصيرة كافية ومأمونة
    const { getCachedOddsTable, getCachedLinked } = require('../utils/luckySendCache');
    const [sender, receiver, oddsTable, room, linked] = await Promise.all([
        User.findById(senderId).select('username profileImage socketId birthDate blockedUsers coins balance luckyGiftDailyLimit'),
        User.findById(receiverId).select('username profileImage socketId blockedUsers isBot'),
        getCachedOddsTable(tier, 'base', getActiveTable),
        cleanRoomId ? VoiceRoom.findById(cleanRoomId).select('host') : Promise.resolve(null),
        getCachedLinked(senderId, receiverId, linkageService.areLinked)
    ]);
    if (!sender) throw Object.assign(new Error('يرجى تسجيل الدخول من جديد'), { code: 'NO_SENDER' });
    if (!receiver) throw Object.assign(new Error('المستخدم غير موجود'), { code: 'NO_RECIPIENTS' });
    if (receiver.isBot) throw Object.assign(new Error('لا يمكنك إرسال هدية لهذا الحساب'), { code: 'NO_RECIPIENTS' });

    const { computeAge } = require('../utils/luckyGiftUnit');
    const senderAge = computeAge(sender.birthDate);
    if (senderAge === null || senderAge < 18) {
        throw Object.assign(new Error('هدايا الحظ متاحة لمن أتم 18 عاماً فقط'), { code: 'AGE_GATE' });
    }

    const senderBlocked = (sender.blockedUsers || []).map(id => id.toString());
    const receiverBlocked = (receiver.blockedUsers || []).map(id => id.toString());
    if (senderBlocked.includes(receiverId) || receiverBlocked.includes(senderId.toString())) {
        throw Object.assign(new Error('لا يمكنك إرسال هدية لهذا المستخدم'), { code: 'NO_RECIPIENTS' });
    }
    if (!oddsTable) throw Object.assign(new Error('إعدادات فئة الحظ غير متاحة'), { code: 'NO_GIFT' });

    const price = gift.discountedPrice || gift.price;
    // 🛡️ مراجعة المالك على PR #203 (بند 1): roomOwnerId = null صراحة عندما لا توجد غرفة، أو
    // عندما مالك الغرفة هو المُرسِل أو المستلم نفسه (لا طرف ثالث يستحقّ roomPct) — في الحالتين
    // لا يُدفَع roomPct لأي أحد، فتذهب نسبته كاملة لحصّة المنصّة (platformShareUnit) بدل أن
    // "تضيع" بلا أي قيد كما كانت قبل هذا الإصلاح (راجع settleLuckyComboClaimInner، سطر
    // roomShareNominalUnit/platformShareUnit)
    const roomOwnerId = (room && room.host && room.host.toString() !== receiverId && room.host.toString() !== senderId.toString())
        ? room.host.toString() : null;

    return { sender, receiver, receiverId, tier, oddsTable, price, cleanRoomId, roomOwnerId, linked, gift };
}

// 🛡️ fix/lucky-txn-batching: الإصدار السابق كان ينفّذ قراءة/كتابة DB لكل وحدة بالحلقة
// (ensureReserveForUnit يقرأ الصندوق، applyLuckyUnit يقرأ المحفظة+يسحب nonce+يُدرِج سجلّاً+يكتب
// قيود محفظة منفصلة) — إنتاجياً هذا عنى ~1.5 ثانية/وحدة (دفعة 47 وحدة استغرقت 69 ثانية فعلياً
// وضربت حد عمر معاملة Atlas الـ60 ثانية، فأُجهِضت بـNoSuchTransaction). الآن: قراءة واحدة لكل
// مُدخَل (الصندوق/البذرة/المحفظة/عدّاد الإنفاق) بداية المعاملة، كل السحوبات والفحوصات بالذاكرة
// فقط (HMAC خالص، بلا I/O)، ثم عدد كتابات ثابت بصرف النظر عن qty (دين واحد مُجمَّع، تحديث صندوق
// شرطي واحد، inc واحد لـnonce، insertMany واحد للسجلّات، تحديث واحد لعدّاد الإنفاق)
async function settleLuckyComboClaimInner({ key, senderId, comboId, seq, gift, taps, quantity, recipientIds, roomId }) {
    const GiftComboTx = require('../models/GiftComboTx');
    const LuckyGiftPool = require('../models/LuckyGiftPool');
    const LuckyPlatformLedger = require('../models/LuckyPlatformLedger');
    const LuckySeed = require('../models/LuckySeed');
    const LuckyGiftLog = require('../models/LuckyGiftLog');
    const LuckyDailySpend = require('../models/LuckyDailySpend');
    const AdminLog = require('../models/AdminLog');
    const provablyFair = require('../utils/provablyFair');

    // 🛡️ قراءات بحتة قبل أي معاملة — نفس فلسفة prepareGiftComboSend العادية بالضبط
    const prepared = await prepareLuckyComboSend({ senderId, gift, recipientIds, roomId });

    const qtyRequested = Math.max(1, Math.min(parseInt(taps) || 1, 200));
    // ✅ v2 (ضغطة واحدة بكمية Q = سحبة واحدة فقط): Q ثابتة طوال الجلسة/الدفعة (شرائح الكمية
    // بالواجهة، راجع gift-qty-segment بـapp.js — الأقصى ×999) — qtyRequested أعلاه يبقى "عدد
    // الضغطات الفعلية المُجمَّعة بهذي الدفعة" (كل ضغطة = سحبة مستقلة واحدة بسعر unitPrice×qty)
    const qty = Math.max(1, Math.min(parseInt(quantity) || 1, 999));
    const dailyLimit = prepared.sender.luckyGiftDailyLimit;
    // ✅ perf/lucky-roundtrips: day فقط لو حدٌّ فعلي مضبوط — بلا ذلك، عدّاد الإنفاق لا يُلمَس إطلاقاً
    const day = (dailyLimit && dailyLimit > 0) ? LuckyDailySpend.todayKey() : null;

    const senderObjId = new mongoose.Types.ObjectId(senderId);
    const receiverObjId = new mongoose.Types.ObjectId(prepared.receiverId);
    const roomOwnerObjId = prepared.roomOwnerId ? new mongoose.Types.ObjectId(prepared.roomOwnerId) : null;

    let claim, txError, updatedSenderCoins, processedQty, results, stopReason, totalHostShare, totalHostBeansW, totalHostBeansP;
    const timings = {};
    try {
        await runMoneyTransaction(async (session) => {
            // 🐛 إصلاح جذري: كل المتغيّرات أدناه يجب أن تُصفَّر هنا بالضبط، داخل نص المعاملة —
            // runMoneyTransaction يُعيد تنفيذ هذا الـcallback بالكامل من الصفر (بجلسة جديدة) عند
            // أي TransientTransactionError، فمتغيّرات خارج نطاقه يجب ألا تتراكم بين المحاولات
            processedQty = 0;
            results = [];
            stopReason = null;
            const logs = [];
            let totalFromBonus = 0, totalFromLucky = 0, totalFromPaid = 0, totalWin = 0;
            let totalRoomBeansW = 0, totalRoomBeansP = 0;
            totalHostBeansW = 0; totalHostBeansP = 0;
            // 🛡️ fix/lucky-core (بند 1 — تدقيق هدايا الحظ): كانت حصّة الصندوق (poolPct) نظرية
            // فقط — لا شيء يُموِّل poolBalance من الإرسال فعلياً — وحصّة المنصّة (الباقي) لا تُسجَّل
            // بأي مكان. totalHostShare = مجموع ما قُيِّد فعلاً للمضيف (bonus+cash معاً)، يُستخدَم
            // لاحقاً بالأثر الجانبي بدل "السعر الكامل" لعدّادات المقعد/⚡ الغرفة/PK (بند 4)
            let totalPoolShare = 0, totalPlatformShare = 0;
            totalHostShare = 0;

            // 🛡️ perf/lucky-e2e: GiftComboTx لم يعد يُنشَأ هنا مبكراً ثم يُحدَّث لاحقاً (round trip
            // إضافي لا داعٍ له — claim.save() أسفل الدالة). الـ_id يُولَّد محلياً بلا أي اتصال
            // بقاعدة البيانات (ObjectId عميل بحت) ليُستخدَم فوراً كأساس مفاتيح idempotency بالأسفل،
            // والإدراج الفعلي الوحيد لمستند GiftComboTx يحدث مرّة واحدة لاحقاً وببياناته النهائية
            // كاملة (balanceAfter/resultPayload) — لا فرق بالحماية: فهرس unique على key لا يزال
            // يُسقِط المعاملة بالكامل لو تضاربت (لا التزام جزئي ممكن داخل معاملة واحدة بغضّ النظر
            // عن ترتيب العمليات بداخلها)
            const claimId = new mongoose.Types.ObjectId();

            // 🛡️ perf/lucky-roundtrips: قراءة مُجمَّعة واحدة (aggregate + $lookup) بدل 4 قراءات
            // منفصلة (الصندوق/المرسل/المستلم/عدّاد الإنفاق) — راجع LuckyGiftPool.readBatchState.
            // المسار البارد (null) يعني الصندوق نفسه غير موجود بعد لهذي الفئة — مرة واحدة فعلياً
            // لكل فئة (3 فئات فقط بالتطبيق)، لا لكل مستخدم/إرسال
            let t = Date.now();
            let state = await LuckyGiftPool.readBatchState(session, {
                tier: prepared.tier, senderId: senderObjId, receiverId: receiverObjId, roomOwnerId: roomOwnerObjId, day
            });
            if (!state) {
                await LuckyGiftPool.getOrCreate(prepared.tier, session);
                state = await LuckyGiftPool.readBatchState(session, {
                    tier: prepared.tier, senderId: senderObjId, receiverId: receiverObjId, roomOwnerId: roomOwnerObjId, day
                });
            }
            if (state.pool.paused) {
                throw Object.assign(new Error(`هدايا الحظ لفئة "${prepared.tier}" متوقفة مؤقتاً لمراجعة إدارية — حاول لاحقاً`), { code: 'LUCKY_TIER_PAUSED' });
            }
            timings.readMs = Date.now() - t;

            // ✅ يدمج "قراءة البذرة" و"حجز نطاق nonce للدفعة كاملة" بنداء واحد — راجع تعليق
            // LuckySeed.reserveNonceRange الكامل بالنموذج
            t = Date.now();
            const seedState = await LuckySeed.reserveNonceRange(senderObjId, qtyRequested, session);
            timings.seedMs = Date.now() - t;

            // ✅ نفس بوابة enforceDailySpendLimit السابقة بالضبط: رفض الدفعة بأكملها مقدَّماً لو
            // كامل الطلب (qtyRequested×السعر) يتجاوز السقف — لا تعبئة جزئية هنا (بعكس الاحتياطي/
            // الرصيد)، فهذا حارس "قبل الحدوث" صريح بتصميمه الأصلي، لا نقطة توقّف بمنتصف الدفعة
            if (day && ((state.spendDoc && state.spendDoc.spentCoins) || 0) + (prepared.price * qty * qtyRequested) > dailyLimit) {
                throw Object.assign(
                    new Error(`تجاوزت سقف إنفاقك اليومي على هدايا الحظ (${dailyLimit.toLocaleString('en-US')} كوينز) — عدِّله من إعداداتك إن أردت`),
                    { code: 'DAILY_SPEND_LIMIT' }
                );
            }

            // ✅ كل ما يلي بالذاكرة فقط — بلا أي استعلام قاعدة بيانات داخل الحلقة
            t = Date.now();
            let bonus = (state.sender && state.sender.walletCoinsBonus) || 0;
            let lucky = (state.sender && state.sender.walletCoinsLucky) || 0;
            let paid = (state.sender && state.sender.walletCoinsPaid) || 0;
            // ✅ تُتبَّع هنا أيضاً بالذاكرة (لا قراءة عودة بعد الكتابة) كي يُحسَب balanceAfter كل
            // قيد دفتر أستاذ بدقة دون أي round trip إضافي — راجع walletService.postBulk
            let hostBeansW = (state.receiver && state.receiver.walletBeansW) || 0;
            let hostBeansP = (state.receiver && state.receiver.walletBeansP) || 0;
            let roomBeansW = (state.roomOwner && state.roomOwner.walletBeansW) || 0;
            let roomBeansP = (state.roomOwner && state.roomOwner.walletBeansP) || 0;
            let nonce = seedState.startNonce;

            // 🛡️ fix/lucky-core (بند 1): لا توقّف للمستخدم لأي سبب متعلّق بالصندوق بعد الآن —
            // الاحتياطي يُموَّل من حصّة poolPct بكل وحدة + تغطية تلقائية من دفتر أستاذ المنصّة عند
            // التسوية بعد الحلقة (راجع كتلة ضبط الصندوق أسفل). السبب الوحيد المتبقي للتوقّف
            // منتصف الدفعة هو نفاد رصيد المستخدم الحقيقي (INSUFFICIENT_FUNDS)
            // ✅ v2 (ضغطة واحدة بكمية qty = سحبة واحدة): unitPrice هنا هو كامل المُراهَن به لهذي
            // الضغطة (سعر الهدية × qty) — سحبة RNG واحدة فقط لكل تكرار بالحلقة (لا qty سحبة)
            const unitPrice = prepared.price * qty;
            for (let i = 0; i < qtyRequested; i++) {
                if (bonus + lucky + paid < unitPrice) { stopReason = 'INSUFFICIENT_FUNDS'; break; }

                const fromBonus = Math.min(bonus, unitPrice);
                const fromLucky = Math.min(lucky, unitPrice - fromBonus);
                const fromPaid = unitPrice - fromBonus - fromLucky;

                const roll = provablyFair.rollPpm(seedState.serverSeed, seedState.clientSeed, nonce, 'lucky');
                const multiplier = provablyFair.pickMultiplier(prepared.oddsTable.odds, roll);
                const win = unitPrice * multiplier;

                bonus -= fromBonus; lucky -= fromLucky; paid -= fromPaid;
                lucky += win;
                nonce += 1;

                totalFromBonus += fromBonus; totalFromLucky += fromLucky; totalFromPaid += fromPaid; totalWin += win;

                const hostFromBonus = Math.round(fromBonus * prepared.oddsTable.hostPct);
                const hostFromCash = Math.round((fromLucky + fromPaid) * prepared.oddsTable.hostPct);
                const hostShareUnit = hostFromBonus + hostFromCash;
                totalHostShare += hostShareUnit;
                if (prepared.linked) {
                    hostBeansP += hostShareUnit;
                    totalHostBeansP += hostShareUnit;
                } else {
                    hostBeansW += hostFromCash;
                    hostBeansP += hostFromBonus;
                    totalHostBeansW += hostFromCash;
                    totalHostBeansP += hostFromBonus;
                }
                // ✅ حصّة الغرفة الاسمية (roomPct) تُدفَع فعلياً فقط لو هناك مالك غرفة طرف ثالث؛
                // بخلاف ذلك (لا غرفة/المُرسِل أو المستلم هو المالك) لا أحد يستحقّها فتذهب لإيراد
                // المنصّة بدل أن تضيع بلا أي قيد (كانت تضيع فعلياً قبل هذا الإصلاح)
                const roomShareNominalUnit = Math.round(unitPrice * prepared.oddsTable.roomPct);
                let paidRoomShareUnit = 0;
                if (prepared.roomOwnerId) {
                    const roomW = Math.round((fromLucky + fromPaid) * prepared.oddsTable.roomPct);
                    const roomP = Math.round(fromBonus * prepared.oddsTable.roomPct);
                    roomBeansW += roomW; roomBeansP += roomP;
                    totalRoomBeansW += roomW; totalRoomBeansP += roomP;
                    paidRoomShareUnit = roomW + roomP;
                }
                // ✅ حصّة الصندوق تُموَّل فعلياً الآن من كل وحدة مُرسَلة (poolPct) — لا نسبة نظرية
                // فقط كما كانت؛ حصّة المنصّة = الباقي بالضبط (لا تسرّب/فائض تقريب — راجع distributeExact
                // لنفس الفلسفة بمكان آخر بالملف)
                const poolShareUnit = Math.round(unitPrice * prepared.oddsTable.poolPct);
                const platformShareUnit = unitPrice - hostShareUnit - poolShareUnit - paidRoomShareUnit;
                totalPoolShare += poolShareUnit;
                totalPlatformShare += platformShareUnit;

                logs.push({
                    sender: senderId, receiver: prepared.receiverId, gift: prepared.gift._id, tier: prepared.tier, price: unitPrice, qty,
                    drawnMultiplier: multiplier, paidMultiplier: multiplier, winAmount: win, room: prepared.cleanRoomId || null,
                    hostShare: hostShareUnit, platformShare: platformShareUnit,
                    tableVersion: prepared.oddsTable.version, serverSeedHash: seedState.serverSeedHash, clientSeed: seedState.clientSeed,
                    nonce, roll, batchId: comboId
                });
                results.push({ multiplier, winAmount: win, downgraded: false });
                processedQty++;
            }
            timings.drawsMs = Date.now() - t;

            // ✅ عدد الكتابات أدناه ثابت بصرف النظر عن qty — لا كتابة واحدة داخل الحلقة أعلاه.
            // nonce الآن محجوز سلفاً بـreserveNonceRange أعلاه (بلا كتابة منفصلة هنا)
            if (processedQty > 0) {
                const netPoolDelta = totalPoolShare - totalWin;
                if (netPoolDelta !== 0) {
                    // 🛡️ fix/lucky-core (بند 1) + مراجعة المالك على PR #203 (بند 1/2): تحديث شرطي
                    // واحد أولاً — ينجح دوماً لو الصندوق يغطي صافي الدفعة (شامل حالة الربح الموجب
                    // حيث netPoolDelta قد يكون موجباً أصلاً). لو فشل (صافي سالب أكبر من الرصيد
                    // الحالي)، نسحب الفرق بالكامل من دفتر أستاذ المنصّة (نفس المعاملة الذرّية) —
                    // الفوز يُدفَع كاملاً دوماً، والصندوق نفسه يُستقَر عند صفر بالضبط (لا يُسمح له
                    // بالسالب، فهو احتياطي لا سجلّ دَين). دفتر أستاذ المنصّة بخلاف ذلك **يُسمَح له
                    // بالسالب صراحة** (لا حد أدنى 0 — راجع تعليق LuckyPlatformLedger) ليُسجِّل أي
                    // عجز متبقٍّ كاملاً، لا أن "يختفي" من الحساب: هذا هو الإصلاح الذي يجعل التسوية
                    // (مُرسَل = حصّة مضيف + حصّة غرفة + Δصندوق + Δمنصّة + أرباح) مطابقة للكوينز
                    // بالضبط دوماً، بعكس "العجز المتبقّي" القديم الذي كان يرفع الرصيد المُجمَّع
                    // (صندوق+منصّة) زيفاً بمقدار كل عجز لم يُغطَّ بالكامل
                    t = Date.now();
                    let poolUpdate = await LuckyGiftPool.findOneAndUpdate(
                        { tier: prepared.tier, poolBalance: { $gte: Math.max(0, -netPoolDelta) } },
                        { $inc: { poolBalance: netPoolDelta } },
                        { session }
                    );
                    if (!poolUpdate) {
                        const freshPool = await LuckyGiftPool.getOrCreate(prepared.tier, session);
                        const shortfall = Math.max(0, -netPoolDelta - freshPool.poolBalance);
                        const { resultingBalance: platformAfterPull } = await LuckyPlatformLedger.pull(prepared.tier, shortfall, session);
                        if (platformAfterPull !== null && platformAfterPull < 0) {
                            try {
                                await AdminLog.logAction({
                                    admin: null, action: 'lucky_pool_deficit',
                                    details: { tier: prepared.tier, amount: shortfall, platformBalance: platformAfterPull, batchId: comboId },
                                    severity: 'critical'
                                });
                            } catch (alertError) {
                                console.error('[LUCKY POOL] فشل تنبيه عجز الصندوق:', alertError);
                            }
                        }
                        poolUpdate = await LuckyGiftPool.findOneAndUpdate(
                            { tier: prepared.tier },
                            { $inc: { poolBalance: netPoolDelta + shortfall } },
                            { session }
                        );
                    }
                    timings.poolWriteMs = Date.now() - t;
                }
                if (totalPlatformShare > 0) {
                    await LuckyPlatformLedger.credit(prepared.tier, totalPlatformShare, session);
                }

                t = Date.now();
                await LuckyGiftLog.insertMany(logs, { session });
                timings.logsWriteMs = Date.now() - t;

                t = Date.now();
                const entries = [];
                if (totalFromBonus > 0) entries.push({ user: senderId, wallet: 'coins_bonus', delta: -totalFromBonus, type: 'lucky_send', refType: 'GiftComboTx', refId: claimId, idempotencyKey: `${claimId}:send-bonus`, balanceAfter: bonus });
                if (totalFromPaid > 0) entries.push({ user: senderId, wallet: 'coins_paid', delta: -totalFromPaid, type: 'lucky_send', refType: 'GiftComboTx', refId: claimId, idempotencyKey: `${claimId}:send-paid`, balanceAfter: paid });
                // ✅ خصم coins_lucky (fromLucky) وربح coins_lucky (win) على نفس المحفظة — صافٍ واحد
                // بدل عمليتين منفصلتين، ما دام قيد دفتر الأستاذ الواحد يكفي لوصف الأثر الصافي
                const netLucky = totalWin - totalFromLucky;
                if (netLucky !== 0) entries.push({ user: senderId, wallet: 'coins_lucky', delta: netLucky, type: netLucky >= 0 ? 'lucky_win' : 'lucky_send', refType: 'GiftComboTx', refId: claimId, idempotencyKey: `${claimId}:lucky-net`, balanceAfter: lucky });
                if (totalHostBeansW > 0) entries.push({ user: prepared.receiverId, wallet: 'beans_w', delta: totalHostBeansW, type: 'lucky_host_share', refType: 'GiftComboTx', refId: claimId, idempotencyKey: `${claimId}:host-w`, balanceAfter: hostBeansW });
                if (totalHostBeansP > 0) entries.push({ user: prepared.receiverId, wallet: 'beans_p', delta: totalHostBeansP, type: 'lucky_host_share', refType: 'GiftComboTx', refId: claimId, idempotencyKey: `${claimId}:host-p`, meta: prepared.linked ? { linked: true } : undefined, balanceAfter: hostBeansP });
                if (totalRoomBeansW > 0) entries.push({ user: prepared.roomOwnerId, wallet: 'beans_w', delta: totalRoomBeansW, type: 'lucky_room_share', refType: 'GiftComboTx', refId: claimId, idempotencyKey: `${claimId}:room-w`, balanceAfter: roomBeansW });
                if (totalRoomBeansP > 0) entries.push({ user: prepared.roomOwnerId, wallet: 'beans_p', delta: totalRoomBeansP, type: 'lucky_room_share', refType: 'GiftComboTx', refId: claimId, idempotencyKey: `${claimId}:room-p`, balanceAfter: roomBeansP });
                // 🛡️ perf/lucky-roundtrips: postBulk بدل post — bulkWrite واحد على User +
                // insertMany واحد على LedgerEntry بصرف النظر عن عدد القيود (راجع walletService.js)
                if (entries.length > 0) await walletService.postBulk(entries, session);
                timings.walletWriteMs = Date.now() - t;

                if (day) {
                    t = Date.now();
                    await LuckyDailySpend.findOneAndUpdate(
                        { user: senderId, day },
                        { $setOnInsert: { user: senderId, day }, $inc: { spentCoins: processedQty * unitPrice } },
                        { upsert: true, session }
                    );
                    timings.spendWriteMs = Date.now() - t;
                }
            }

            // ✅ perf/lucky-roundtrips: balanceAfter يُحسَب بالذاكرة (bonus+paid+lucky معروفة
            // تماماً من القراءة الأولية + كل دلتا الحلقة) — بلا أي قراءة عودة من القاعدة، بعكس
            // User.findById السابقة هنا تحديداً
            updatedSenderCoins = bonus + paid + lucky;

            // 🛡️ perf/lucky-e2e: إدراج GiftComboTx الوحيد الآن — ببياناته النهائية كاملة مباشرة
            // (claimId أعلاه مُولَّد محلياً بلا اتصال)، بدل إنشاء مبكر فارغ ثم حفظ لاحق لنفس
            // المستند (round trip إضافي بلا داعٍ). فهرس unique على key يبقى يحمي من التكرار
            // بالضبط كما كان: تضارب هنا يُسقِط المعاملة بالكامل، فلا التزام جزئي ممكن
            t = Date.now();
            try {
                const created = await GiftComboTx.create([{
                    _id: claimId, key, sender: senderId, comboId, seq,
                    balanceAfter: updatedSenderCoins,
                    resultPayload: { processedQty, qtyRequested, results, stopReason }
                }], { session });
                claim = created[0];
            } catch (claimError) {
                if (claimError && claimError.code === 11000) {
                    throw Object.assign(new Error('duplicate seq'), { code: 'DUPLICATE_SEQ' });
                }
                throw claimError;
            }
            timings.claimCreateMs = Date.now() - t;
        }, { batchId: comboId, userId: senderId, units: qtyRequested, timings });
    } catch (e) {
        txError = e;
    }

    if (txError) {
        if (txError.code === 'DUPLICATE_SEQ') {
            const existing = await GiftComboTx.findOne({ key }).select('balanceAfter resultPayload').lean();
            const payload = (existing && existing.resultPayload) || { processedQty: 0, qtyRequested, results: [], stopReason: null };
            return { duplicate: true, lucky: true, balanceAfter: existing ? existing.balanceAfter : 0, ...payload };
        }
        throw txError;
    }

    prepared.sender.coins = updatedSenderCoins;
    return {
        duplicate: false, lucky: true, balanceAfter: updatedSenderCoins,
        processedQty, qtyRequested, results, stopReason, prepared, totalHostShare, totalHostBeansW, totalHostBeansP, qty
    };
}

// ✅ أثر جانبي best-effort بعد التزام دفعة حظ — بثّ الرصيد للمرسل + إعلان الغرفة/الجمهور لكل
// وحدة مؤهّلة (×10 فصاعداً) بنفس تدرّج sendLuckyGift الفردي بالضبط، وحدة بوحدة بترتيب حدوثها
// الحقيقي. يُستدعى مرة واحدة فقط لكل batchId حقيقي (comboId) — settleGiftComboClaim يُرجع
// نتيجة مخزَّنة بلا استدعاء هذي الدالة أصلاً عند أي إعادة محاولة بنفس المفتاح (راجع DUPLICATE_SEQ
// بالأعلى)، فـaddGiftExperience/awardFanPoints أدناه آمنتان من الازدواج "بحكم البنية" بلا أي
// حاجة لجدول idempotency إضافي (طلب صريح بند 4: "idempotent by batchId")
async function runLuckyComboSideEffects({ io, prepared, balanceAfter, results, comboId, qty, totalHostShare, totalHostBeansW, totalHostBeansP }) {
    const { sender, receiver, receiverId, gift, tier, cleanRoomId, price } = prepared;
    if (sender.socketId && io) {
        io.to(sender.socketId).emit('balanceUpdate', { newBalance: sender.balance, newCoins: balanceAfter });
    }
    // ✅ v2: السعر الكامل المُنفَق فعلياً هذي الدفعة = سعر الوحدة × qty × عدد الضغطات المُعالَجة
    // فعلياً (processedQty فقط، لا qtyRequested) — price هنا سعر الهدية وحدها (راجع prepared.price)
    const totalCost = price * (qty || 1) * results.length;
    // 🛡️ تدقيق هدايا الحظ (بند 4 — طلب صريح المالك): عدّادات المقعد/⚡ الغرفة/PK/تحدّي المقعد
    // تعكس الآن ما يستحقّه المضيف فعلاً (price×hostPct، نفس الفول المُقيَّدة لمحفظته) لا السعر
    // الكامل كما كانت (ذاك كان يجعل رقم المقعد لا يطابق صفحة الاستبدال الحقيقية إطلاقاً — تدقيق
    // بند B). خبرة المُرسِل ونقاط نادي المعجبين تبقيان على السعر الكامل المُنفَق (أسفل)
    if (cleanRoomId && results.length > 0 && totalHostShare > 0) {
        try {
            await applyGiftToActiveBattle(io, cleanRoomId, totalHostShare, sender, results.length * (qty || 1), results.length * (qty || 1));
        } catch (battleError) {
            console.error('[PK BATTLE] Failed to apply lucky gift score:', battleError);
        }
        try {
            await applyGiftToRoomSupport(io, cleanRoomId, totalHostShare, sender);
        } catch (supportError) {
            console.error('[ROOM LEVEL] Failed to apply lucky gift support points:', supportError);
        }
        try {
            await applyGiftToActiveSeatChallenge(io, cleanRoomId, receiverId, totalHostShare, sender);
        } catch (challengeError) {
            console.error('[SEAT CHALLENGE] Failed to apply lucky gift score:', challengeError);
        }
        if (io) {
            const total = addRoomSupportTotal(cleanRoomId.toString(), receiverId, totalHostShare);
            emitRoomSupportUpdated(io, cleanRoomId, receiverId, total);
        }
    }
    if (cleanRoomId && results.length > 0) {
        // ✅ طلب صريح (بند 2 — تعليق المنسِّق): هدايا الحظ لم تكن تبثّ 'gift:sent' إطلاقاً
        // (كانت فقط تبثّ luckyGift:roomResult لـ×10 فأكثر) — فالشريط الجانبي/الدردشة العادية لم
        // يكونا يريان بقية المشاهدين إرسال هدية حظ بأي عدد كان. نفس القناة المُستخدَمة بالهدايا
        // العادية بالضبط الآن، بنفس comboId (لا "كمية" لهدايا الحظ، العدد الحقيقي = الوحدات
        // المُعالَجة فعلياً وحدها)
        if (io) emitGiftSent(io, { roomId: cleanRoomId, sender, receivers: [receiver], gift, qty: results.length * (qty || 1), comboKey: comboId });
    }
    // 🛡️ تدقيق هدايا الحظ (بند 4): كانتا مُستثناتين بالكامل من مسار هدايا الحظ — خبرة المُرسِل
    // ونقاط نادي المعجبين الآن على كامل السعر المُنفَق فعلياً (totalCost)، بعد الالتزام، أفضل مجهود
    if (totalCost > 0) {
        try {
            await addGiftExperience(io, sender._id, totalCost, 'sender');
        } catch (xpError) {
            console.error('[LUCKY XP] Failed to grant sender XP:', xpError);
        }
        try {
            await awardFanPoints(io, receiverId, sender._id, totalCost);
        } catch (fanError) {
            console.error('[LUCKY FAN CLUB] Failed to award fan points:', fanError);
        }
    }
    // ✅ إحصائية مضيف الأسبوع الحالي: نفس القيود الفعلية (beans_w/beans_p حسب مصدر التمويل)
    // المُقيَّدة فعلاً لمحفظة المضيف أعلاه — نفس تحويل creditHostWeeklyGiftBeans المُستخدَم بالهدايا
    // العادية (entries من شكل قيد دفتر الأستاذ، لا السعر الكامل كما كان الوضع قبل هذا الإصلاح)
    if (totalHostShare > 0) {
        try {
            const hostStatEntries = [];
            const meta = prepared.linked ? { linked: true } : {};
            if (totalHostBeansW > 0) hostStatEntries.push({ user: receiverId, wallet: 'beans_w', delta: totalHostBeansW, type: 'gift_receive', meta });
            if (totalHostBeansP > 0) hostStatEntries.push({ user: receiverId, wallet: 'beans_p', delta: totalHostBeansP, type: 'gift_receive', meta });
            await creditHostWeeklyGiftBeans(hostStatEntries);
        } catch (poolError) {
            console.error('[HOST POOL] Failed to credit weekly lucky beans:', poolError);
        }
    }
    if (!io) return;
    results.forEach(r => {
        if (r.multiplier < 10) return;
        const payload = {
            giftId: gift._id, giftName: gift.name, tier,
            senderId: sender._id, senderUsername: sender.username,
            receiverId, receiverUsername: receiver.username,
            multiplier: r.multiplier, winAmount: r.winAmount, downgraded: r.downgraded,
            roomId: cleanRoomId
        };
        if (cleanRoomId) io.to(`room-chat-${cleanRoomId}`).emit('luckyGift:roomResult', payload);
        if (r.multiplier >= 500) io.emit('luckyGift:jackpot', payload);
    });
}
exports.runLuckyComboSideEffects = runLuckyComboSideEffects;

// =====================================================
// ✅ إرسال هدية لعدّة مستلمين دفعة واحدة (غرفة/دردشة خاصة) — الآن غلاف HTTP رقيق فقط حول
// processGiftCombo أعلاه (taps=1)؛ كل منطق الخصم/البث/السجلّات موحَّد بمكان واحد يشاركه
// محرّك الكومبو الجديد عبر Socket.IO (gift:combo بـsocketService.js)
// =====================================================
exports.sendGiftBatch = async (req, res) => {
    try {
        const senderId = req.user.id;
        const { recipientIds, giftId, quantity = 1, roomId } = req.body;

        if (isGiftRateLimited(senderId)) {
            return res.status(429).json({ status: 'fail', message: 'أنت ترسل الهدايا بسرعة كبيرة جداً، انتظر لحظة' });
        }

        const io = req.app.get('socketio');
        const result = await processGiftCombo({ io, senderId, giftId, quantity, taps: 1, recipientIds, roomId });

        res.status(201).json({
            status: 'success',
            message: `تم إرسال هدية ${result.giftName} بنجاح`,
            data: { newSenderCoins: result.balance, recipientCount: result.recipientCount, message: result.message }
        });

    } catch (error) {
        if (error && error.code) {
            const statusMap = {
                BAD_QTY: 400, NO_RECIPIENTS: 400, NO_SENDER: 401, NO_GIFT: 404,
                NO_VALID_RECIPIENTS: 400, INSUFFICIENT: 400, NO_ROOM: 404, FAN_CLUB_EXCLUSIVE_DENIED: 403
            };
            return res.status(statusMap[error.code] || 400).json({ status: 'fail', message: error.message });
        }
        console.error('[ERROR] in sendGiftBatch:', error);
        res.status(500).json({ status: 'error', message: 'حدث خطأ في الخادم أثناء إرسال الهدية' });
    }
};

// المتصدرين: أكثر شخص أرسل هدايا هذا الشهر
function getDateRange(range) {
    const now = new Date();
    if (range === 'week') {
        const start = new Date(now);
        start.setDate(now.getDate() - now.getDay());
        start.setHours(0, 0, 0, 0);
        return { start, end: now };
    }
    if (range === 'year') {
        return { start: new Date(now.getFullYear(), 0, 1), end: now };
    }
    if (range === 'all') {
        return { start: new Date(2000, 0, 1), end: now };
    }
    return { start: new Date(now.getFullYear(), now.getMonth(), 1), end: now }; // month (افتراضي)
}

exports.getTopSendersThisMonth = async (req, res) => {
    try {
        const { start, end } = getDateRange(req.query.range);
        const topSenders = await GiftLog.getTopSenders(start, end, 20);
        res.status(200).json({ status: 'success', data: { leaders: topSenders } });
    } catch (error) {
        res.status(500).json({ status: 'error', message: 'حدث خطأ في الخادم' });
    }
};

exports.getTopReceiversThisMonth = async (req, res) => {
    try {
        const { start, end } = getDateRange(req.query.range);
        const topReceivers = await GiftLog.getTopReceivers(start, end, 20);
        res.status(200).json({ status: 'success', data: { leaders: topReceivers } });
    } catch (error) {
        res.status(500).json({ status: 'error', message: 'حدث خطأ في الخادم' });
    }
};

// ✅ ملخص الهدايا المستلمة لمستخدم محدد (لعرضها بصفحة الملف الشخصي الكامل) — يشمل الآن أيضاً
// تفصيلاً حسب نوع الهدية (صورة/اسم/عدد) لعرضه كشريط فيلم قابل للسحب بلوحة الشرف (طلب صريح)،
// بلا تقييد بـcontext (كل هدية استلمها من أي مكان بالتطبيق، بعكس getUserContributors المقيَّد بـ'profile')
exports.getUserGiftsSummary = async (req, res) => {
    try {
        const targetUserId = req.params.userId;
        const targetObjId = new mongoose.Types.ObjectId(targetUserId);
        const [summary, giftsBreakdown] = await Promise.all([
            GiftLog.aggregate([
                { $match: { receiver: targetObjId } },
                { $group: { _id: null, totalGiftsCount: { $sum: '$quantity' }, totalCoinsValue: { $sum: '$totalPrice' } } }
            ]),
            GiftLog.aggregate([
                { $match: { receiver: targetObjId } },
                { $group: { _id: '$gift', giftName: { $first: '$giftName' }, giftImage: { $first: '$giftImage' }, totalCount: { $sum: '$quantity' } } },
                { $sort: { totalCount: -1 } },
                { $limit: 30 }
            ])
        ]);
        const data = summary[0] || { totalGiftsCount: 0, totalCoinsValue: 0 };
        res.status(200).json({
            status: 'success',
            data: {
                totalGiftsCount: data.totalGiftsCount,
                totalCoinsValue: data.totalCoinsValue,
                gifts: giftsBreakdown.map(g => ({ giftId: g._id, name: g.giftName, image: g.giftImage, count: g.totalCount }))
            }
        });
    } catch (error) {
        console.error('[ERROR] in getUserGiftsSummary:', error);
        res.status(500).json({ status: 'error', message: 'حدث خطأ في الخادم' });
    }
};

// ✅ مساهمون (من دعم هذا المستخدم بالهدايا) + الهدايا المتلقّاة — لعرض بطاقة "المساهمون
// والهدايا" بنافذة الإعجاب السريع بالملف الشخصي (اضغط عدد الداعمين → قائمة مساهمين + تبويب هدايا)
exports.getUserContributors = async (req, res) => {
    try {
        const targetUserId = req.params.userId;
        if (!mongoose.Types.ObjectId.isValid(targetUserId)) {
            return res.status(400).json({ status: 'fail', message: 'معرّف مستخدم غير صالح' });
        }
        const targetObjId = new mongoose.Types.ObjectId(targetUserId);

        // ✅ يُحتسب فقط من هدايا "الإعجاب السريع" (context: profile) — أي عبر هذا الزر تحديداً
        // بالملف الشخصي، وليس كل هدايا المستخدم من كل مكان بالتطبيق
        const [contributors, totalAgg, giftsBreakdown] = await Promise.all([
            GiftLog.aggregate([
                { $match: { receiver: targetObjId, context: 'profile' } },
                { $group: { _id: '$sender', totalContributed: { $sum: '$totalPrice' }, giftsCount: { $sum: '$quantity' } } },
                { $sort: { totalContributed: -1 } },
                { $limit: 50 },
                { $lookup: { from: 'users', localField: '_id', foreignField: '_id', as: 'user' } },
                { $unwind: '$user' },
                { $project: {
                    userId: '$_id', username: '$user.username', profileImage: '$user.profileImage',
                    activeFrameClass: '$user.activeFrameClass', totalContributed: 1, giftsCount: 1
                } }
            ]),
            GiftLog.aggregate([
                { $match: { receiver: targetObjId, context: 'profile' } },
                { $group: { _id: null, totalGiftsCount: { $sum: '$quantity' }, totalCoinsValue: { $sum: '$totalPrice' } } }
            ]),
            GiftLog.aggregate([
                { $match: { receiver: targetObjId, context: 'profile' } },
                { $group: { _id: '$gift', giftName: { $first: '$giftName' }, giftImage: { $first: '$giftImage' }, totalCount: { $sum: '$quantity' } } },
                { $sort: { totalCount: -1 } },
                { $limit: 30 }
            ])
        ]);

        const totals = totalAgg[0] || { totalGiftsCount: 0, totalCoinsValue: 0 };
        res.status(200).json({
            status: 'success',
            data: {
                contributorsCount: contributors.length,
                totalGiftsCount: totals.totalGiftsCount,
                totalCoinsValue: totals.totalCoinsValue,
                contributors,
                gifts: giftsBreakdown.map(g => ({ giftId: g._id, name: g.giftName, image: g.giftImage, count: g.totalCount }))
            }
        });
    } catch (error) {
        console.error('[ERROR] in getUserContributors:', error);
        res.status(500).json({ status: 'error', message: 'خطأ في الخادم' });
    }
};

// إرسال هدية جماعية بالشات العام (لأشخاص محددين أو للجميع)
exports.sendPublicGift = async (req, res) => {
    try {
        const senderId = req.user.id;
        const { giftId, recipientIds, audience } = req.body; // audience: 'all' | 'selected'

        if (isGiftRateLimited(senderId)) {
            return res.status(429).json({ status: 'fail', message: 'أنت ترسل الهدايا بسرعة كبيرة جداً، انتظر لحظة' });
        }

        const sender = await User.findById(senderId);
        if (!sender) return res.status(401).json({ status: 'fail', message: 'يرجى تسجيل الدخول من جديد' });
        const gift = await Gift.findById(giftId);
        if (!gift || !gift.isActive) return res.status(404).json({ status: 'fail', message: 'الهدية غير متوفرة' });

        const io = req.app.get('socketio');
        let finalRecipientIds = [];

        if (audience === 'all') {
            const room = io.sockets.adapter.rooms.get('public-room');
            if (room) {
                for (const socketId of room) {
                    const s = io.sockets.sockets.get(socketId);
                    if (s?.user?.id && s.user.id.toString() !== senderId.toString()) {
                        finalRecipientIds.push(s.user.id.toString());
                    }
                }
            }
            finalRecipientIds = [...new Set(finalRecipientIds)];
        } else {
            finalRecipientIds = (recipientIds || [])
                .filter(id => id !== senderId)
                .slice(0, 20);
        }

        // ✅ حماية جديدة: استبعاد أي علاقة حظر (بأي اتجاه) من قائمة المستلمين
        const blockedSet = new Set([
            ...(sender.blockedUsers || []).map(id => id.toString()),
            ...(sender.blockedBy || []).map(id => id.toString())
        ]);
        finalRecipientIds = finalRecipientIds.filter(id => !blockedSet.has(id.toString()));

        if (finalRecipientIds.length === 0) {
            return res.status(400).json({ status: 'fail', message: 'لا يوجد مستلمون متاحون حالياً' });
        }

        // 🛡️ feat/fanclub-v2-ui: "هدية النادي" الحصرية — تُفحَص لكل مستلم (رفض الدفعة كاملة لو
        // فشل فحص أي مستلم). لا أثر على أي هدية عادية إطلاقاً
        if (gift.isFanClubExclusive) {
            try {
                const { assertFanClubExclusiveGiftEligible } = require('./fanClubController');
                for (const rid of finalRecipientIds) {
                    await assertFanClubExclusiveGiftEligible(gift, senderId, rid);
                }
            } catch (eligError) {
                if (eligError.code === 'FAN_CLUB_EXCLUSIVE_DENIED') {
                    return res.status(403).json({ status: 'fail', message: eligError.message });
                }
                throw eligError;
            }
        }

        const unitPrice = gift.discountedPrice || gift.price;
        const totalCost = unitPrice * finalRecipientIds.length;

        const receivers = await User.find({ _id: { $in: finalRecipientIds } }).select('username socketId');
        const linkedFlags = await Promise.all(finalRecipientIds.map(rid => linkageService.areLinked(senderId, rid)));

        // 🛡️ إصلاح جذري (مراجعة أمنية — redteam-audit-1، البند المعروف #1): نفس علّة sendGift
        // بالضبط — الخصم وGiftLog كانا عمليتين منفصلتين بلا معاملة تجمعهما. معاملة واحدة الآن
        // تحوي الخصم الذرّي (walletService) + إيداع فول كل مستلم + إدراج كل سجلّات GiftLog معاً
        const session = await mongoose.startSession();
        let updatedSenderPublic;
        let postedEntries;
        try {
            await session.withTransaction(async () => {
                const logs = finalRecipientIds.map(rid => ({
                    sender: senderId, receiver: rid, gift: gift._id,
                    giftName: gift.name, giftImage: gift.imageUrl,
                    quantity: 1, unitPrice, totalPrice: unitPrice, context: 'public_chat'
                }));
                const logDocs = await GiftLog.insertMany(logs, { session });

                const entries = await buildGiftWalletEntries({
                    senderId, receiverIds: finalRecipientIds, totalCost, session,
                    idemBase: logDocs[0]._id, linkedFlags
                });
                postedEntries = await walletService.post(entries, session);

                updatedSenderPublic = await User.findById(senderId).select('coins').session(session);
            });
        } catch (txError) {
            if (txError.code === 'INSUFFICIENT') {
                return res.status(400).json({ status: 'fail', code: 'INSUFFICIENT', message: txError.message });
            }
            throw txError;
        } finally {
            await session.endSession();
        }
        sender.coins = updatedSenderPublic.coins;
        try {
            await creditHostWeeklyGiftBeans(postedEntries);
        } catch (poolError) {
            console.error('[HOST POOL] Failed to credit weekly beans:', poolError);
        }

                receivers.forEach(r => {
            if (r.socketId) {
                io.to(r.socketId).emit('giftReceived', {
                    giftId: gift._id, giftName: gift.name, giftImage: gift.imageUrl,
                    quantity: 1, fromUserId: senderId, fromUsername: sender.username,
                    fromProfileImage: sender.profileImage, animation: gift.animation,
                    context: 'public_chat', // ✅ جديد
                    timestamp: new Date().toISOString()
                });
            }
        });

        // ✅ منح الخبرة: المرسل حسب إجمالي ما أنفقه، وكل مستلم حسب قيمة الهدية التي استلمها فعلياً
        // 🐛 إصلاح أداء: كانت حلقة for تنتظر مستلماً تلو الآخر بالتتابع (نداء قاعدة بيانات كامل
        // لكل واحد) — بطيء جداً مع جمهور كبير. الآن الكل بالتوازي بنداء Promise.all واحد
        await Promise.all([
            addGiftExperience(io, senderId, totalCost, 'sender'),
            ...finalRecipientIds.map(rid => addGiftExperience(io, rid, unitPrice, 'receiver'))
        ]);
        // ✅ لا يُنتظَر — نفس مبدأ نقاط المعجب بالإرسال الفردي/الجماعي، لكل مستلم بقيمة ما استلمه فعلياً
        finalRecipientIds.forEach(rid => awardFanPoints(io, rid, senderId, unitPrice));
        // 🐛 إصلاح: كان هذا المسار (الشات العام) الوحيد الذي لا يستدعي broadcastSupportLevelUpdate
        // إطلاقاً — فمستوى "الثروة" (supportGiving، المختلف تماماً عن نظام الخبرة addGiftExperience
        // أعلاه) لا يتحدّث لا بالشارات ولا بمعاينة نافذة الهدايا لمن يرسل من الشات العام تحديداً،
        // رغم عمله بشكل سليم بالإرسال الخاص/الغرفة
        broadcastSupportLevelUpdate(io, senderId, 'giving', totalCost);

        const audienceText = audience === 'all'
            ? `للجميع (${finalRecipientIds.length} شخص)`
            : (finalRecipientIds.length === 1 ? `لـ ${receivers[0]?.username || 'شخص'}` : `لـ ${finalRecipientIds.length} أشخاص`);

        io.to('public-room').emit('publicGiftAnnouncement', {
            senderUsername: sender.username,
            senderProfileImage: sender.profileImage,
            giftName: gift.name,
            giftImage: gift.imageUrl,
            audienceText,
            timestamp: new Date()
        });

        res.status(200).json({ status: 'success', message: 'تم إرسال الهدية بنجاح', data: { newCoins: sender.coins } });

    } catch (error) {
        console.error('[ERROR] in sendPublicGift:', error);
        res.status(500).json({ status: 'error', message: 'حدث خطأ في الخادم أثناء إرسال الهدية' });
    }
};

// ✅ يُصدِّر خطّافات الهدية-للمعركة/الدعم لإعادة استخدامها من socketService.js — متجر أدوات
// المعركة (قفاز/ضباب، pk-item-throw) يُعامِل القفاز "مثل الهدية حرفياً" (طلب المستخدم صراحة):
// يستدعي نفس هذي الدوال الحقيقية بدل إعادة كتابة منطق خصم/بث موازٍ قد ينحرف عنها لاحقاً
module.exports.applyGiftToActiveBattle = applyGiftToActiveBattle;
module.exports.applyGiftToRoomSupport = applyGiftToRoomSupport;
module.exports.applyGiftToActiveSeatChallenge = applyGiftToActiveSeatChallenge;
// ✅ تُستدعى مباشرة من pk-item-throw (ضباب) لإعادة بثّ لقطة النقاط فوراً فتُعتِّم رقم الخصم
// بلا انتظار الدفعة التالية — نفس المسار الحقيقي بالضبط (pk:score)، لا بثّ موازٍ منفصل
module.exports.schedulePkScoreEmit = schedulePkScoreEmit;
// ✅ تُستدعى مباشرة من pk-item-throw (قفاز) — نفس آلية "دفتر الأستاذ" للهدية الحقيقية
// (بونص أولاً، تقسيم beans_w/beans_p، فحص الربط) بلا تكرار منطقها هنا
module.exports.buildGiftWalletEntries = buildGiftWalletEntries;
// ✅ تُصدَّران فقط لاختبارات مراجعة PR (سيل الهدايا، البند 1-3) — راجع
// __tests__/giftController.giftFloodBatching.test.js؛ لا مستهلك إنتاجي خارج هذا الملف نفسه
module.exports.emitGiftSent = emitGiftSent;
module.exports.emitRoomSupportPointsUpdated = emitRoomSupportPointsUpdated;
module.exports.emitRoomSupportUpdated = emitRoomSupportUpdated;
