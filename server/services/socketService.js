const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const Follow = require('../models/Follow');
const Message = require('../models/Message');
const VoiceRoom = require('../models/VoiceRoom');
const RoomBattle = require('../models/RoomBattle');
const SeatChallenge = require('../models/SeatChallenge');
const pkLeagueEngine = require('../utils/pkLeagueEngine');
// ✅ تُستخدَم فقط لإغناء حمولة دعوة PK (رتبة أسبوعية + سجل مواجهات + نقاط الفائز) — التسوية
// الحقيقية لنقاط الدوري نفسها تبقى حصراً بـpkLeagueEngine.settleBattle عند الحسم، لا هنا
const PkSeason = require('../models/PkSeason');
const PkStanding = require('../models/PkStanding');
const PkHeadToHead = require('../models/PkHeadToHead');
const SystemSettings = require('../models/SystemSettings');
// ✅ متجر أدوات معركة PK (قفاز/ضباب) يُعامِل القفاز "مثل الهدية حرفياً" (طلب صريح) — يستدعي
// نفس خطّافات الهدية الحقيقية بدل تكرار منطق خصم/بث موازٍ؛ لا استدعاء عكسي من giftController
// لهذا الملف فلا تسابق دائري بالتحميل (require)
const { applyGiftToActiveBattle, applyGiftToRoomSupport, schedulePkScoreEmit, clearPkScoreThrottle, clearSeatDuelScoreThrottle, buildGiftWalletEntries } = require('../controllers/giftController');
const { addExperience } = require('../utils/experienceManager'); // ✅✅✅ أضف هذا السطر هنا
const walletService = require('../utils/walletService');
const linkageService = require('../utils/linkageService');
// ✅ feat/live-hours-host-center: تتبّع ساعات البث المؤهّلة لمسبح المضيفين الأسبوعي
const LiveSession = require('../models/LiveSession');
const HostDailyStat = require('../models/HostDailyStat');
const { getDayStartForDate } = require('../utils/poolWeek');

// =================================================
// ✅ نظام CACHE محسّن مع TTL أقصر وتنظيف تلقائي
// =================================================

const blockCache = new Map();
const CACHE_TTL = 30 * 1000; // ⬅️ 30 ثانية فقط (بدل 5 دقائق)

// =================================================
// ✅ قفل تسلسلي لكل مستخدم لعمليات المقعد الصوتي
// -------------------------------------------------
// بدون هذا القفل: لو ضغط المستخدم عدة مقاعد بسرعة (أو تأخرت الشبكة)، تنطلق عدة طلبات
// "join-voice-seat" بالتوازي لنفس المستخدم، وكل واحد يقرأ حالة قاعدة البيانات قبل أن
// يكتب الآخر تغييره — فتنجح كلها بحجز مقاعد مختلفة، ويظهر نفس المستخدم على عدة مقاعد
// بنفس اللحظة (عند كل من يشاهد الغرفة، وليس فقط عنده). القفل يضمن تنفيذ عمليات نفس
// المستخدم واحدة تلو الأخرى دائماً، بغض النظر عن عدد الطلبات المتزامنة الواردة.
const voiceSeatLocks = new Map(); // userId(string) → Promise لآخر عملية قيد التنفيذ

// ✅ محدد معدل بسيط لدردشة الغرف وتفاعلات الإيموجي (userId → آخر وقت إرسال بالميلي ثانية)
const roomChatRateLimit = new Map();

// ✅ محدد معدل لرسائل تفاوض WebRTC (عرض/رد/مرشّحات ICE) — سخي بما يكفي لعدة اتصالات
// متزامنة تتفاوض بنفس اللحظة (كل اتصال قد يحتاج عدة مرشّحات ICE)، ويمنع إغراق متعمّد فقط
const voiceSignalRateLimit = new Map(); // userId(string) → [timestamps]
const VOICE_SIGNAL_WINDOW_MS = 2000;
const VOICE_SIGNAL_MAX = 60;
function isVoiceSignalRateLimited(userId) {
    const now = Date.now();
    const key = userId.toString();
    const timestamps = (voiceSignalRateLimit.get(key) || []).filter(t => now - t < VOICE_SIGNAL_WINDOW_MS);
    timestamps.push(now);
    voiceSignalRateLimit.set(key, timestamps);
    return timestamps.length > VOICE_SIGNAL_MAX;
}

// 🛡️ إصلاح جذري (مراجعة أمنية — redteam-audit-1، البند #7، High): join-room-chat
// وget-room-viewers لم يكن عليهما أي محدِّد معدل إطلاقاً (بخلاف gift:combo) — أُثبِت فعلياً:
// سوكيت واحد مُصادَق عليه أرسل 544.7 get-room-viewers/ثانية و491.0 join-room-chat/ثانية بلا أي
// رفض. get-room-viewers ينفّذ تجميعاً (aggregate) غير مُخزَّن وغير محدود سعره يتناسب مع عدد كل
// الغرف النشطة بالمنصة، وjoin-room-chat يبثّ لكل من بالغرفة (تضخيم يصيب سوكيتات أخرى، لا سوكيت
// المُرسِل فقط). نفس نمط isGiftComboRateLimited تماماً، بسقف سخي كفاية لتبديل غرف حقيقي متكرر
// وتحديث قائمة مشاهدين، بعيد جداً عن معدل الإغراق المُثبَت فعلياً
const roomEventRateLimit = new Map(); // `${userId}:${eventName}` → [timestamps]
const ROOM_EVENT_RATE_WINDOW_MS = 2000;
const ROOM_EVENT_RATE_MAX = 10;
function isRoomEventRateLimited(userId, eventName) {
    const now = Date.now();
    const key = `${userId}:${eventName}`;
    const timestamps = (roomEventRateLimit.get(key) || []).filter(t => now - t < ROOM_EVENT_RATE_WINDOW_MS);
    timestamps.push(now);
    roomEventRateLimit.set(key, timestamps);
    return timestamps.length > ROOM_EVENT_RATE_MAX;
}
setInterval(() => {
    const now = Date.now();
    for (const [key, timestamps] of roomEventRateLimit.entries()) {
        const filtered = timestamps.filter(t => now - t < ROOM_EVENT_RATE_WINDOW_MS);
        if (filtered.length === 0) roomEventRateLimit.delete(key);
        else roomEventRateLimit.set(key, filtered);
    }
}, 30 * 1000);

// 🛡️ feat/fanclub-final: نافذة عدم تكرار "إعلان الدخول المميّز" لنادي المعجبين — مرة واحدة فقط
// لكل دخول حقيقي، لا تتكرر عند إعادة الاتصال (انقطاع شبكة قصير/تحديث الصفحة) خلال دقيقتين من
// آخر إعلان بنفس الغرفة. لا يؤثر على إعلان "فلان دخل" العادي — فقط على تأثير النادي المرفَق به
const fanClubEntranceAnnounceCache = new Map(); // `${roomId}:${userId}` → lastAnnouncedAt(ms)
const FANCLUB_ENTRANCE_DEDUP_MS = 2 * 60 * 1000;
function shouldAnnounceFanClubEntrance(roomId, userId) {
    const key = `${roomId}:${userId}`;
    const now = Date.now();
    const last = fanClubEntranceAnnounceCache.get(key);
    if (last && now - last < FANCLUB_ENTRANCE_DEDUP_MS) return false;
    fanClubEntranceAnnounceCache.set(key, now);
    return true;
}
setInterval(() => {
    const now = Date.now();
    for (const [key, last] of fanClubEntranceAnnounceCache.entries()) {
        if (now - last >= FANCLUB_ENTRANCE_DEDUP_MS) fanClubEntranceAnnounceCache.delete(key);
    }
}, 60 * 1000);

// ✅ حالة تشغيل الموسيقى الحيّة لكل غرفة (بالذاكرة — تكفي، لا تحتاج قاعدة بيانات)
// roomId → { url, title, startedAt(ms), isPlaying, pausedAt(seconds) }
const roomMusicState = new Map();

// ✅ تراكم "عداد الدعم" أسفل مقعد كل مستخدم — مستخرج لملف مشترك (server/utils/roomSupportTally.js)
// كي يحدّثه giftController مباشرة داخل مسار الهدية الفعلي (راجع تعليقه هناك — طلب صريح
// بمراجعة PR: إصلاح ثغرة أمنية. لا socket.on('room-gift-support') بعد الآن)
const { getRoomSupportTotal, addRoomSupportTotal, clearRoomSupportTotal } = require('../utils/roomSupportTally');

// ✅ دعوات المضيف لمقعد محدد — بانتظار قبول/رفض صاحب الدعوة قبل إجلاسه فعلياً (لم يعد
// إجلاساً فورياً كما سابقاً). المفتاح: `${roomId}:${targetUserId}`
// → { seatNumber, hostSocketId, expiresAt }
const pendingSeatInvites = new Map();
const SEAT_INVITE_TTL_MS = 25 * 1000;

// ✅ تهدئة 26 ثانية بعد رفض صريح لنفس الشخص بنفس الغرفة — يمنع إزعاجه بدعوة متكررة فوراً.
// نفس المفتاح: `${roomId}:${targetUserId}` → طابع وقت آخر رفض
const seatInviteDeclineCooldown = new Map();
const SEAT_INVITE_COOLDOWN_MS = 26 * 1000;
function withUserSeatLock(userId, fn) {
    const key = userId.toString();
    const previous = voiceSeatLocks.get(key) || Promise.resolve();
    const run = previous.catch(() => {}).then(fn);
    voiceSeatLocks.set(key, run.catch(() => {})); // نسخة "صامتة" فقط لتسلسل الطلب القادم بأمان
    return run;
}

// 🐛 إصلاح جذري: جرّبت بجولة سابقة قفلاً تسلسلياً هنا (withUserGiftLock، بنفس فكرة
// withUserSeatLock) بنيّة منع تسابق نظري على القراءة قبل الكتابة. لكن خصم الكوينز نفسه
// (findOneAndUpdate + $inc بشرط الرصيد بـprocessGiftCombo) عملية ذرّية واحدة على مستوى
// القاعدة بالفعل — لا حاجة لقفل تطبيقي إضافي لأمانها، كانت موجودة بالتصميم القديم (REST) بلا
// أي قفل طوال عمر المشروع بلا مشكلة. والقفل هنا كان الضرر الفعلي: كل دفعة تنفّذ عدة نداءات
// قاعدة بيانات متتالية (الخصم، سجلّات الهدية، إنشاء/جلب المحادثة والرسالة...) — تسلسل
// الدفعات بقفل واحد يعني الدفعة العاشرة تنتظر التاسعة والثامنة... قبلها، فيتراكم تأخير
// حقيقي أثناء الضغط المستمر حتى يتجاوز مهلة الـack بالعميل (6 ثوانٍ) — فيُعامَل العميل هذا
// كفشل ويتراجع عن الخصم محلياً رغم أن السيرفر يُكمل تنفيذها بنجاح لاحقاً فعلياً (الهدية تصل
// فعلاً، لكن متأخرة، والعميل ظنّ أنها فشلت). الحل: لا قفل إطلاقاً — الدفعات تُنفَّذ بالتوازي
// بأمان كامل (الخصم ذرّي بغض النظر عن الترتيب)، وراجع الإصلاح الموازي بـprocessGiftCombo
// (idempotency عبر "حجز الفتحة" أولاً، لا فحص-ثم-تنفيذ) الذي يُغلق التسابق النظري الوحيد
// المتبقي (طلبان بنفس comboId+seq بالضبط) دون أي قفل تطبيقي

// 🛡️ fix/gift-send-batching: سلّة رموز واحدة مشتركة مع كل مسارات REST لإرسال الهدايا
// (giftController.js /send, /send-batch, /lucky/send — راجع giftRateLimiter.js) بدل نافذة
// منزلقة منفصلة هنا بلا علاقة بتلك — عدّادان مستقلان كانا يحجبان نفس المستخدم بترتيب مختلف
// بلا داعٍ. اندفاع 20 طلباً، تعافي 8 طلبات/ثانية (أعلى بكثير من الـ4-5 طلب/ثانية التي يصلها
// التجميع الحالي بالعميل حتى بأسرع ضغط مستمر فعلي — راجع createComboSender)

// ✅ طلب صريح (الموثوقية والسرعة): قياسات زمن الـack (من استلام الرسالة حتى إرسال ack الناجح)
// خلف علم DEBUG_GIFTS فقط — صفر تكلفة إضافية إنتاجياً إن لم يُفعَّل. نافذة متدحرجة بالذاكرة
// (آخر 500 قياس)، تُطبَع ملخّصاً (p50/p95) كل 10 ثوانٍ لو وصلت قياسات جديدة فعلاً
const DEBUG_GIFTS = process.env.DEBUG_GIFTS === '1' || process.env.DEBUG_GIFTS === 'true';
const giftAckTimings = [];
const GIFT_ACK_TIMINGS_MAX = 500;
function recordGiftAckTiming(ms) {
    giftAckTimings.push(ms);
    if (giftAckTimings.length > GIFT_ACK_TIMINGS_MAX) giftAckTimings.shift();
}
function percentile(arr, p) {
    if (arr.length === 0) return 0;
    const sorted = [...arr].sort((a, b) => a - b);
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
    return sorted[idx];
}
if (DEBUG_GIFTS) {
    let lastReportedCount = 0;
    setInterval(() => {
        if (giftAckTimings.length === 0 || giftAckTimings.length === lastReportedCount) return;
        lastReportedCount = giftAckTimings.length;
        console.log(`[DEBUG_GIFTS] gift:combo ack latency — p50=${percentile(giftAckTimings, 50).toFixed(1)}ms p95=${percentile(giftAckTimings, 95).toFixed(1)}ms (n=${giftAckTimings.length})`);
    }, 10000);
}
const { isGiftSendRateLimited } = require('../utils/giftRateLimiter');
function isGiftComboRateLimited(userId) {
    return isGiftSendRateLimited(userId);
}

// =================================================
// ✅ معارك PK بين غرفتين — منطق التحدي/البدء/الإنهاء بالكامل هنا (نفس أسلوب التحديات
// الفردية startGame/endBattle أعلاه)، معتمداً على مستند RoomBattle كمصدر حقيقة وحيد،
// والمؤقتات هنا فقط لجدولة الإنهاء التلقائي (لا تُخزَّن بها أي بيانات مصيرية).
// =================================================
const pendingChallengeTimers = new Map();  // battleId(string) → Timeout (انتهاء صلاحية طلب لم يُرَد عليه)
const activeBattleTimers = new Map();      // battleId(string) → Timeout (نهاية معركة فعلية)

function clearBattleTimer(map, battleId) {
    const key = battleId.toString();
    const t = map.get(key);
    if (t) { clearTimeout(t); map.delete(key); }
}

async function emitToBothRooms(io, roomAId, roomBId, event, payload) {
    io.to(`room-chat-${roomAId}`).emit(event, payload);
    io.to(`room-chat-${roomBId}`).emit(event, payload);
}

// ✅ نص العنوان الثابت لكل نتيجة — زينة نصّية فقط بلا أي بيانات مستخدم، فلا خطر حقن إطلاقاً
const PK_RESULT_TITLES = { win: 'فوز ساحق!', loss: 'خسارة…', draw: 'تعادل!' };

// ✅ "الأسبوع 41 · ينتهي بعد 2ي 6س" — نص ثابت يُبنى من حقول الموسم فقط (weekKey/endsAt)، بلا
// أي بيانات مستخدم، يطابق شكل week بالنموذج الإلزامي بالضبط
function formatWeekLabel(season) {
    const weekNum = parseInt((season.weekKey || '').split('W')[1], 10) || 0;
    const msLeft = Math.max(0, new Date(season.endsAt).getTime() - Date.now());
    const daysLeft = Math.floor(msLeft / 86400000);
    const hoursLeft = Math.floor((msLeft % 86400000) / 3600000);
    return `الأسبوع ${weekNum} · ينتهي بعد ${daysLeft}ي ${hoursLeft}س`;
}

// ✅ "05:00" — مدة المعركة الفعلية (startedAt→endsAt الحقيقيين) بصيغة mm:ss كما بالنموذج
function formatDuration(seconds) {
    const total = Math.max(0, Math.round(seconds || 0));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

// ✅ 🛡️ "أكبر داعم" بنافذة النتيجة = الأكثر إرساناً كوينز حقيقية لهذي الغرفة بهذا التحدي تحديداً
// (طلب صريح) — يُرتَّب بـrealCoins غير المُضخَّم بالقفاز، لا بـpoints (المضخَّمة، لزينة شريط
// "أفضل 3 داعمين" الحيّ فقط عبر battle.topSupporters) — فلا يفوز بالميدالية داعم صغير فقط لأن
// رميته صادفت نافذة قفاز فعّالة لصفّه
function pickMvp(battle, side) {
    const map = side === 'A' ? battle.supportersA : battle.supportersB;
    if (!map || map.size === 0) return null;
    let best = null;
    for (const data of map.values()) {
        const coins = data?.realCoins || 0;
        if (coins > 0 && (!best || coins > best.coins)) {
            best = { name: data?.username || '', coins, img: data?.profileImage || '' };
        }
    }
    return best;
}

// ✅ يبني حمولة pk:result بمنظور غرفة واحدة بعينها (a = هذي الغرفة، b = الخصم) — كل غرفة
// تستقبل نسختها الخاصة بنداء مستقل (راجع finalizeActiveBattle بالأسفل)، بنفس شكل DATA الذي
// يفرضه نموذج التصميم الإلزامي بالضبط. 🛡️ sub/title لا تحمل أي HTML أو اسم غرفة خام هنا عمداً
// (اسم الغرفة مُدخَل مستخدم) — العميل يبنيها بأمان عبر escapeHtml من حقلي a.name/b.name
// ✅ قسم "الدوري" بمنظور صفّ واحد من نتيجة تسوية settleBattle — مُستخرَج لدالة مستقلة كي
// تُعيد retryFailedLeagueSettlements استخدامه حرفياً عند بثّ pk:league-update بعد نجاح
// إعادة محاولة متأخرة، لا بناء نسخة موازية قد تنحرف عن شكل pk:result الأصلي
function buildPkLeagueSection(settlement, side) {
    const sideSettlement = settlement && settlement.eligible ? settlement[side] : null;
    if (!sideSettlement) return null;
    return {
        week: formatWeekLabel(settlement.season),
        rankBefore: sideSettlement.rankBefore,
        rankAfter: sideSettlement.rankAfter,
        lpBefore: sideSettlement.lpBefore,
        lpAfter: sideSettlement.lpAfter,
        record: sideSettlement.record,
        neighbours: sideSettlement.neighbours,
        passedBy: sideSettlement.hint ? sideSettlement.hint.passedBy : null,
        gapToOld: sideSettlement.hint ? sideSettlement.hint.gapToOld : null,
        headToHead: sideSettlement.headToHead
    };
}

function buildPkResultPayload(battle, mySide, outcome, roomInfo, settlement, durationSeconds) {
    const oppSide = mySide === 'A' ? 'B' : 'A';
    const myRoom = roomInfo[mySide];
    const oppRoom = roomInfo[oppSide];

    return {
        battleId: battle._id.toString(),
        outcome,
        title: PK_RESULT_TITLES[outcome],
        a: { id: (mySide === 'A' ? battle.roomA : battle.roomB).toString(), name: myRoom.name, pts: mySide === 'A' ? battle.scoreA : battle.scoreB, img: myRoom.coverImage || null },
        b: { id: (oppSide === 'A' ? battle.roomA : battle.roomB).toString(), name: oppRoom.name, pts: oppSide === 'A' ? battle.scoreA : battle.scoreB, img: oppRoom.coverImage || null },
        dur: formatDuration(durationSeconds),
        gifts: battle.totalGiftUnits,
        fans: battle.supportersA.size + battle.supportersB.size,
        combo: `x${battle.highestCombo}`,
        mvp: pickMvp(battle, mySide),
        mvpLabel: outcome === 'loss' ? 'صمد حتى النهاية' : 'أكبر داعم',
        // ✅ null لو لم تُحتسَب نقاط الدوري لهذي المعركة بعد (مكافحة التلاعب رفضتها، أو فشلت
        // التسوية وستُعاد محاولتها — راجع retryFailedLeagueSettlements) — العميل يُخفي قسم
        // الدوري بأناقة بدل عرض أرقام فارغة أو مزيَّفة، وقد يصله لاحقاً عبر pk:league-update
        league: buildPkLeagueSection(settlement, mySide)
    };
}

// ✅ 🛡️ ادّعاء ذرّي لمرحلة finalizing — نقطة التزامن الوحيدة التي تمنع تكرار إنهاء نفس
// المعركة (نداءان متزامنان، أو نسختا خادم مختلفتان تحاولان إنهاءها بنفس اللحظة). الفرع
// الثاني يُعيد ادّعاء finalizing "عالقة" (تعطّل الخادم بمنتصف الحساب قبل الوصول لـ'ended')
// بعد مهلة قصيرة فقط — فلا تبقى معلّقة للأبد لمجرد أن حالتها لم تعد 'active'
const FINALIZE_STUCK_MS = 30 * 1000;
async function claimBattleForFinalize(battleId) {
    const now = new Date();
    let claimed = await RoomBattle.findOneAndUpdate(
        { _id: battleId, status: 'active' },
        { $set: { status: 'finalizing', finalizingAt: now } },
        { new: true }
    );
    if (claimed) return claimed;
    return RoomBattle.findOneAndUpdate(
        { _id: battleId, status: 'finalizing', finalizingAt: { $lte: new Date(Date.now() - FINALIZE_STUCK_MS) } },
        { $set: { finalizingAt: now } },
        { new: true }
    );
}

// ✅ ينهي معركة نشطة بمرحلتين idempotent (طلب صريح: حسم المعركة لا يجب أن "يعلق" للأبد إن
// فشلت تسوية الدوري أو تعطّل الخادم منتصف الحساب):
// 1) ادّعاء ذرّي active→finalizing (claimBattleForFinalize أعلاه) — من فشل ادّعاءه يتوقف هنا
//    فوراً (معركة أنهاها غيره بالفعل أو لا تزال finalizing طازجة بيد نسخة أخرى).
// 2) حساب النتيجة واللاعبين (لا حالة متغيّرة تالفة — كل القيم مُشتقّة من حقول المستند نفسها،
//    فإعادة حسابها بمحاولة تالية آمنة ومطابقة تماماً).
// 3) تسوية دوري PK بـtry/catch مستقل تماماً: فشلها لا يمنع pk:result من الوصول أبداً — تصل
//    بـleague:null والخطأ يُسجَّل، وpkLeagueEngine.settleBattle نفسه يُفرِج عن ادّعاء lpSettled
//    عند الفشل (راجع تعليقه هناك) فتُعاد محاولة التسوية تلقائياً بالمكنسة لاحقاً.
// 4) حمولتا النتيجة (resultA/resultB) تُخزَّن بالمستند نفسه قبل status:'ended' — مصدر الحقيقة
//    لمسار GET /api/voice-room/pk/:battleId/result لمن فاته بثّ socket اللحظي.
async function finalizeActiveBattle(io, battleId) {
    try {
        clearBattleTimer(activeBattleTimers, battleId);
        clearPkScoreThrottle(battleId); // 🛡️ طلب صريح بمراجعة PR: لا بثّ pk:score متأخر بعد pk:result
        const battle = await claimBattleForFinalize(battleId);
        if (!battle) return;

        let winner = 'draw';
        if (battle.scoreA > battle.scoreB) winner = 'A';
        else if (battle.scoreB > battle.scoreA) winner = 'B';

        const outcomeA = winner === 'A' ? 'win' : (winner === 'B' ? 'loss' : 'draw');
        const outcomeB = winner === 'B' ? 'win' : (winner === 'A' ? 'loss' : 'draw');
        const durationSeconds = battle.startedAt && battle.endsAt
            ? (new Date(battle.endsAt).getTime() - new Date(battle.startedAt).getTime()) / 1000
            : battle.durationSeconds;

        const [recordA, recordB, roomA, roomB] = await Promise.all([
            VoiceRoom.recordBattleOutcome(battle.roomA, outcomeA),
            VoiceRoom.recordBattleOutcome(battle.roomB, outcomeB),
            VoiceRoom.findById(battle.roomA).select('name coverImage').lean(),
            VoiceRoom.findById(battle.roomB).select('name coverImage').lean()
        ]);

        let settlement = null;
        try {
            settlement = await pkLeagueEngine.settleBattle(battle, winner);
        } catch (settleError) {
            console.error(`[PK LEAGUE] تعذّرت تسوية الدوري للمعركة ${battleId} — النتيجة تصل بلا بيانات دوري، وستُعاد محاولة التسوية تلقائياً:`, settleError);
        }

        const roomInfo = {
            A: { name: roomA?.name || '', coverImage: roomA?.coverImage || null },
            B: { name: roomB?.name || '', coverImage: roomB?.coverImage || null }
        };

        // ✅ "سجل العقد" الدائم (ميزة سابقة منفصلة عن دوري PK الأسبوعي) محفوظ أعلى بالفعل عبر
        // VoiceRoom.recordBattleOutcome (recordA/recordB محسوبتان فقط ليستمر توازي الاستدعاءات،
        // لا مستهلك لبثّها اللحظي)
        const resultA = buildPkResultPayload(battle, 'A', outcomeA, roomInfo, settlement, durationSeconds);
        const resultB = buildPkResultPayload(battle, 'B', outcomeB, roomInfo, settlement, durationSeconds);

        battle.winner = winner;
        battle.resultA = resultA;
        battle.resultB = resultB;
        battle.finalizedAt = new Date();
        battle.status = 'ended';
        await battle.save();

        io.to(`room-chat-${battle.roomA}`).emit('pk:result', resultA);
        io.to(`room-chat-${battle.roomB}`).emit('pk:result', resultB);
    } catch (error) {
        console.error('[PK BATTLE] Finalize error:', error);
    }
}

// ✅ مُكنسة PK: كل 10 ثوانٍ (وعند إقلاع الخادم) تفحص أي معركة active/finalizing تجاوز وقت
// نهايتها المفترض (endsAt) بـ5 ثوانٍ فأكثر، وتُنهيها بنفس finalizeActiveBattle بالضبط —
// هذا هو الشبكة الحقيقية التي تضمن الإنهاء حتى لو ضاع مؤقّت setTimeout بالذاكرة بالكامل
// (إعادة تشغيل/نشر الخادم أثناء المعركة) أو تعطّل نداء الإنهاء الفوري لأي سبب آخر؛ الادّعاء
// الذرّي أعلى يمنع أي تكرار حتى لو مسحت أكثر من نسخة خادم بنفس اللحظة بالضبط
const PK_SWEEP_INTERVAL_MS = 10 * 1000;
const PK_SWEEP_GRACE_MS = 5 * 1000;
async function sweepOverdueBattles(io) {
    try {
        const overdue = await RoomBattle.find({
            status: { $in: ['active', 'finalizing'] },
            endsAt: { $lte: new Date(Date.now() - PK_SWEEP_GRACE_MS) }
        }).select('_id').lean();
        for (const b of overdue) {
            await finalizeActiveBattle(io, b._id);
        }
    } catch (error) {
        console.error('[PK BATTLE] Sweep error:', error);
    }
}

// ✅ مهمة دورية (كل دقيقة — طلب صريح) تعيد محاولة تسوية دوري PK لمعارك انتهت (status:'ended')
// لكن فشلت تسويتها أول مرة (lpSettled:false) — تُغطّي الفجوة التي لم تكن موجودة فعلياً
// بالإصلاح السابق: finalizeActiveBattle يُرسل pk:result بـleague:null عند فشل settleBattle
// ويُسجِّل الخطأ، لكن لا شيء كان يعيد المحاولة لاحقاً. تبحث فقط ضمن آخر 24 ساعة وبسقف 5
// محاولات لكل معركة (settleAttempts) كي لا تُحاوَل معركة ميؤوس منها (مثلاً غرفة محذوفة) للأبد.
// 🛡️ settleBattle نفسه idempotent حقيقياً لكل غرفة على حدة الآن (راجع appliedBattleIds
// بـpkLeagueEngine.js) فلا خطر مضاعفة نقاط غرفة سبق أن نجحت تسويتها بمحاولة سابقة فاشلة جزئياً
const PK_LEAGUE_RETRY_INTERVAL_MS = 60 * 1000;
const PK_LEAGUE_RETRY_MAX_ATTEMPTS = 5;
const PK_LEAGUE_RETRY_WINDOW_MS = 24 * 60 * 60 * 1000;
async function retryFailedLeagueSettlements(io) {
    try {
        const candidates = await RoomBattle.find({
            status: 'ended',
            lpSettled: false,
            settleAttempts: { $lt: PK_LEAGUE_RETRY_MAX_ATTEMPTS },
            finalizedAt: { $gte: new Date(Date.now() - PK_LEAGUE_RETRY_WINDOW_MS) }
        }).select('_id').lean();
        for (const b of candidates) {
            await retryOneLeagueSettlement(io, b._id);
        }
    } catch (error) {
        console.error('[PK LEAGUE] Retry sweep error:', error);
    }
}

async function retryOneLeagueSettlement(io, battleId) {
    try {
        // 🛡️ ادّعاء ذرّي لمحاولة إعادة التسوية (يزيد settleAttempts فوراً قبل أي عمل) — لا
        // يمنع ادّعاءً متزامناً ثانياً من نسخة خادم أخرى بالضبط (لا شرط تساوٍ على القيمة
        // الحالية)، لكن ذلك آمن تماماً: settleBattle نفسه يملك ادّعاءه الذرّي المستقل
        // (lpSettled) الذي يضمن تنفيذ التسوية الحقيقية مرّة واحدة فقط مهما تكرّر هذا الادّعاء
        const battle = await RoomBattle.findOneAndUpdate(
            { _id: battleId, status: 'ended', lpSettled: false, settleAttempts: { $lt: PK_LEAGUE_RETRY_MAX_ATTEMPTS } },
            { $inc: { settleAttempts: 1 } },
            { new: true }
        );
        if (!battle) return;

        let settlement;
        try {
            settlement = await pkLeagueEngine.settleBattle(battle, battle.winner);
        } catch (settleError) {
            console.error(`[PK LEAGUE] إعادة محاولة التسوية فشلت للمعركة ${battleId} (محاولة ${battle.settleAttempts}/${PK_LEAGUE_RETRY_MAX_ATTEMPTS}):`, settleError);
            return;
        }
        if (!settlement || !settlement.eligible) return; // ✅ سُوِّيت من قبل فعلاً (null) أو غير مؤهَّلة — لا بثّ جديد

        const leagueA = buildPkLeagueSection(settlement, 'A');
        const leagueB = buildPkLeagueSection(settlement, 'B');

        // ✅ يحدّث اللقطة المخزَّنة (resultA/resultB) كي يرى من يفتح GET
        // /api/voice-room/pk/:battleId/result لاحقاً قسم الدوري أيضاً، لا league:null دائماً
        await RoomBattle.updateOne(
            { _id: battleId },
            { $set: { 'resultA.league': leagueA, 'resultB.league': leagueB } }
        );

        io.to(`room-chat-${battle.roomA}`).emit('pk:league-update', { battleId: battleId.toString(), league: leagueA });
        io.to(`room-chat-${battle.roomB}`).emit('pk:league-update', { battleId: battleId.toString(), league: leagueB });
    } catch (error) {
        console.error(`[PK LEAGUE] Retry error for battle ${battleId}:`, error);
    }
}

// ✅ يبدأ معركة فعالة بعد قبول التحدي: يحدد وقت البداية/النهاية ويجدول الإنهاء التلقائي
// 🛡️ ادّعاء ذرّي أولاً (status:'pending'→'active' بشرط واحد) — يمنع القبول المزدوج لو ضغط
// مشرفان قبول/رفض بنفس اللحظة تماماً (طلب صريح)؛ يُعيد null بأمان لو فاز طرف آخر بالادّعاء
// أولاً فلا يُكمِل هذا النداء أي عمل تالٍ (جدولة مؤقّت/بثّ) لمعركة سبق أن حُسم أمرها
async function activateBattle(io, battle) {
    const now = new Date();
    const endsAt = new Date(now.getTime() + battle.durationSeconds * 1000);
    const claimed = await RoomBattle.findOneAndUpdate(
        { _id: battle._id, status: 'pending' },
        { $set: { status: 'active', startedAt: now, endsAt } },
        { new: true }
    );
    if (!claimed) return null;

    const timer = setTimeout(() => finalizeActiveBattle(io, claimed._id), claimed.durationSeconds * 1000);
    activeBattleTimers.set(claimed._id.toString(), timer);

    const [roomA, roomB, recordA, recordB] = await Promise.all([
        VoiceRoom.findById(claimed.roomA).select('name coverImage'),
        VoiceRoom.findById(claimed.roomB).select('name coverImage'),
        VoiceRoom.getPkRecord(claimed.roomA),
        VoiceRoom.getPkRecord(claimed.roomB)
    ]);

    await emitToBothRooms(io, claimed.roomA, claimed.roomB, 'pk-battle-started', {
        battleId: claimed._id.toString(),
        roomA: { id: claimed.roomA.toString(), name: roomA?.name || '', coverImage: roomA?.coverImage || null },
        roomB: { id: claimed.roomB.toString(), name: roomB?.name || '', coverImage: roomB?.coverImage || null },
        scoreA: claimed.scoreA,
        scoreB: claimed.scoreB,
        durationSeconds: claimed.durationSeconds,
        endsAt: claimed.endsAt,
        recordA, recordB
    });
    return claimed;
}

// ✅ ينهي طلب تحدٍ معلّق لم يُرَد عليه خلال المهلة (رفض ضمني) — pk-challenge-closed يصل الطرفين
// معاً (راجع التعليق أعلى pk-challenge-closed بالأسفل) فتُغلَق نافذتا الدعوة الواردة والمرسلة فوراً
async function expirePendingChallenge(io, battleId) {
    try {
        clearBattleTimer(pendingChallengeTimers, battleId);
        const battle = await RoomBattle.findOneAndUpdate(
            { _id: battleId, status: 'pending' },
            { $set: { status: 'expired' } },
            { new: true }
        );
        if (!battle) return;
        await emitToBothRooms(io, battle.roomA, battle.roomB, 'pk-challenge-closed', { battleId: battle._id.toString(), reason: 'expired' });
    } catch (error) {
        console.error('[PK BATTLE] Expire error:', error);
    }
}

// ✅ هل هذا المستخدم مضيف هذي الغرفة أو أحد مسؤوليها؟ — معيار الصلاحية الموحَّد لكل عمليات
// دعوة PK (إرسال/قبول/رفض/إلغاء) بعد توسيعها من "المضيف فقط" (طلب صريح هذا الجولة)
function isRoomHostOrModerator(room, userId) {
    if (!room) return false;
    const uid = userId.toString();
    if (room.host && room.host.toString() === uid) return true;
    return (room.moderators || []).some(m => m.toString() === uid);
}

// ✅ إغناء حمولة دعوة PK: رتبة كل غرفة بالدوري الأسبوعي الحالي + نقاط فوز الموسم (من الإعدادات)
// + عدد المتصلين الآن بكل غرفة (مُشتَق من getRoomViewers الحيّة، لا استعلام منفصل) + سجل
// مواجهات الموسم بينهما (PkHeadToHead) — كل ما يحتاجه نموذج التصميم الإلزامي لنافذة الدعوة
async function buildPkInviteEnrichment(io, roomA, roomB) {
    const [settings, season] = await Promise.all([SystemSettings.getSettings(), PkSeason.ensureActiveSeason()]);
    const [standingA, standingB, h2h, recordA, recordB] = await Promise.all([
        PkStanding.findOne({ season: season._id, room: roomA._id }),
        PkStanding.findOne({ season: season._id, room: roomB._id }),
        PkHeadToHead.getForRoomPair(season._id, roomA._id, roomB._id),
        VoiceRoom.getPkRecord(roomA._id),
        VoiceRoom.getPkRecord(roomB._id)
    ]);
    const [rankA, rankB] = await Promise.all([
        PkStanding.getRank(season._id, standingA),
        PkStanding.getRank(season._id, standingB)
    ]);
    return {
        winLp: settings.pkWinLp,
        roomA: { rank: rankA, record: recordA, occupantCount: getRoomViewers(io, roomA._id).length },
        roomB: { rank: rankB, record: recordB, occupantCount: getRoomViewers(io, roomB._id).length },
        headToHead: { aWins: h2h.myWins, bWins: h2h.opponentWins, draws: h2h.draws }
    };
}

// ✅ يبني حمولة نافذة الدعوة بمنظور غرفة واحدة بعينها (us/them) من نفس الإغناء المحسوب مرّة
// واحدة لكلا الطرفين — نفس أسلوب إعادة التوجيه بمنظور كل غرفة المستخدَم بكل أحداث PK الحيّة
function buildPkInviteViewPayload(battle, expiresAt, enrichment, roomADoc, roomBDoc, perspective) {
    const usIsA = perspective === 'A';
    const usRoom = usIsA ? roomADoc : roomBDoc;
    const themRoom = usIsA ? roomBDoc : roomADoc;
    const usEnrich = usIsA ? enrichment.roomA : enrichment.roomB;
    const themEnrich = usIsA ? enrichment.roomB : enrichment.roomA;
    return {
        battleId: battle._id.toString(),
        expiresAt,
        durationSeconds: battle.durationSeconds,
        winLp: enrichment.winLp,
        headToHead: {
            usWins: usIsA ? enrichment.headToHead.aWins : enrichment.headToHead.bWins,
            themWins: usIsA ? enrichment.headToHead.bWins : enrichment.headToHead.aWins,
            draws: enrichment.headToHead.draws
        },
        us: {
            id: usRoom._id.toString(), name: usRoom.name, coverImage: usRoom.coverImage,
            rank: usEnrich.rank, record: usEnrich.record
        },
        them: {
            id: themRoom._id.toString(), name: themRoom.name, coverImage: themRoom.coverImage,
            rank: themEnrich.rank, record: themEnrich.record, occupantCount: themEnrich.occupantCount
        }
    };
}

// =================================================
// ✅ تحدي بين أعضاء داخل نفس الغرفة (وليس بين غرفتين كـ RoomBattle أعلاه) — نفس فلسفة
// معارك PK بالضبط (المستند مصدر الحقيقة، المؤقتات هنا فقط للجدولة)، لكن بدعوات متعددة
// (2 أو 4 أشخاص) بدل طرف واحد يرد. انظر server/models/SeatChallenge.js للصيغة الكاملة
// =================================================
const pendingSeatChallengeTimers = new Map(); // challengeId(string) → Timeout (مهلة دعوة لم يُرَد عليها بالكامل)
const activeSeatChallengeTimers = new Map();  // challengeId(string) → Timeout (نهاية تحدٍ فعلي)

function clearSeatChallengeTimer(map, challengeId) {
    const key = challengeId.toString();
    const t = map.get(key);
    if (t) { clearTimeout(t); map.delete(key); }
}

// ✅ ملخص مبسّط لبثّه للعميل — نفس الشكل يُستخدم بكل أحداث الدورة (إنشاء/انتظار/حالة مشارك/
// بدء/انتهاء). لا يحتسب أفضل الداعمين هنا (غير متزامن، وغير ذي معنى قبل بدء التحدي فعلياً) —
// تلك تصل فقط عبر seat-duel:score الحيّ (giftController.emitSeatDuelScoreNow) أو حمولة
// النتيجة النهائية (buildSeatChallengeResultPayload أدناه)
function buildSeatChallengeSnapshot(challenge) {
    const punishment = SeatChallenge.PUNISHMENTS[challenge.punishmentKey] || SeatChallenge.PUNISHMENTS.none;
    return {
        challengeId: challenge._id.toString(),
        roomId: challenge.room.toString(),
        mode: challenge.mode,
        participants: challenge.participants.map(p => ({
            userId: p.user._id ? p.user._id.toString() : p.user.toString(),
            username: p.user.username || undefined,
            profileImage: p.user.profileImage || undefined,
            activeFrameClass: p.user.activeFrameClass || undefined,
            seatNumber: p.seatNumber,
            team: p.team,
            accepted: p.accepted,
            declined: p.declined,
            score: p.score || 0
        })),
        scoreA: challenge.scoreA,
        scoreB: challenge.scoreB,
        durationSeconds: challenge.durationSeconds,
        startedAt: challenge.startedAt,
        endsAt: challenge.endsAt,
        expiresAt: challenge.expiresAt,
        winner: challenge.winner,
        punishmentKey: challenge.punishmentKey,
        punishment
    };
}

// ✅ حمولة النتيجة النهائية (seat-challenge-ended) — نفس اللقطة أعلى + أفضل 3 داعمين لكل
// فريق (طلب صريح للنتيجة: "أكبر داعم") وأكبر داعم فريد لكل فريق، محسوبان مرّة واحدة فقط هنا
async function buildSeatChallengeResultPayload(challenge) {
    const [topA, topB] = await Promise.all([challenge.topSupporters('A', 3), challenge.topSupporters('B', 3)]);
    return {
        ...buildSeatChallengeSnapshot(challenge),
        topFans: { A: topA, B: topB },
        mvp: { A: topA[0] || null, B: topB[0] || null }
    };
}

// ✅ نفس claimBattleForFinalize بالضبط لكن لـSeatChallenge (راجع تعليقها أعلى الملف) —
// ادّعاء ذرّي active→finalizing، مع إعادة ادّعاء finalizing "عالقة" بعد مهلة قصيرة
async function claimSeatChallengeForFinalize(challengeId) {
    const now = new Date();
    let claimed = await SeatChallenge.findOneAndUpdate(
        { _id: challengeId, status: 'active' },
        { $set: { status: 'finalizing', finalizingAt: now } },
        { new: true }
    );
    if (claimed) return claimed;
    return SeatChallenge.findOneAndUpdate(
        { _id: challengeId, status: 'finalizing', finalizingAt: { $lte: new Date(Date.now() - FINALIZE_STUCK_MS) } },
        { $set: { finalizingAt: now } },
        { new: true }
    );
}

// ✅ نفس فلسفة finalizeActiveBattle بمرحلتين idempotent بالضبط (راجع تعليقها أعلى الملف)
// — لا خطوة تسوية خارجية فعلياً هنا (لا دوري أسبوعي لتحدي المقاعد)، لكن نفس الادّعاء الذرّي
// وتخزين النتيجة بالمستند قبل status:'ended' يبقيان ضروريين لصمود الإنهاء أمام تعطّل الخادم
// أو نداءين متزامنين بالضبط كما عند معارك PK
async function finalizeActiveSeatChallenge(io, challengeId) {
    try {
        clearSeatChallengeTimer(activeSeatChallengeTimers, challengeId);
        clearSeatDuelScoreThrottle(challengeId); // 🛡️ طلب صريح بمراجعة PR: لا بثّ seat-duel:score متأخر بعد النتيجة
        let challenge = await claimSeatChallengeForFinalize(challengeId);
        if (!challenge) return;
        await challenge.populate('participants.user', 'username profileImage activeFrameClass');

        let winner = 'draw';
        if (challenge.scoreA > challenge.scoreB) winner = 'A';
        else if (challenge.scoreB > challenge.scoreA) winner = 'B';

        challenge.winner = winner;
        const result = await buildSeatChallengeResultPayload(challenge);
        challenge.result = result;
        challenge.finalizedAt = new Date();
        challenge.status = 'ended';
        await challenge.save();

        io.to(`room-chat-${challenge.room}`).emit('seat-challenge-ended', result);
    } catch (error) {
        console.error('[SEAT CHALLENGE] Finalize error:', error);
    }
}

// ✅ مُكنسة تحدي المقاعد: نفس فلسفة sweepOverdueBattles بالضبط (كل 10 ثوانٍ + عند الإقلاع)
const SEAT_CHALLENGE_SWEEP_INTERVAL_MS = 10 * 1000;
async function sweepOverdueSeatChallenges(io) {
    try {
        const overdue = await SeatChallenge.find({
            status: { $in: ['active', 'finalizing'] },
            endsAt: { $lte: new Date(Date.now() - PK_SWEEP_GRACE_MS) }
        }).select('_id').lean();
        for (const c of overdue) {
            await finalizeActiveSeatChallenge(io, c._id);
        }
    } catch (error) {
        console.error('[SEAT CHALLENGE] Sweep error:', error);
    }
}

async function activateSeatChallenge(io, challenge) {
    const now = new Date();
    challenge.status = 'active';
    challenge.startedAt = now;
    challenge.endsAt = new Date(now.getTime() + challenge.durationSeconds * 1000);
    await challenge.save();
    await challenge.populate('participants.user', 'username profileImage activeFrameClass');

    const timer = setTimeout(() => finalizeActiveSeatChallenge(io, challenge._id), challenge.durationSeconds * 1000);
    activeSeatChallengeTimers.set(challenge._id.toString(), timer);

    io.to(`room-chat-${challenge.room}`).emit('seat-challenge-started', buildSeatChallengeSnapshot(challenge));
}

// ✅ دعوة لم يوافق عليها الجميع خلال المهلة — إلغاء تلقائي بالكامل (وليس فقط لمن لم يرد)،
// أبسط وأوضح من محاولة تشغيل التحدي بعدد أقل ممن اختاره المضيف أصلاً
async function expirePendingSeatChallenge(io, challengeId) {
    try {
        clearSeatChallengeTimer(pendingSeatChallengeTimers, challengeId);
        const challenge = await SeatChallenge.findOneAndUpdate(
            { _id: challengeId, status: 'pending' },
            { $set: { status: 'expired' } },
            { new: true }
        );
        if (!challenge) return;
        io.to(`room-chat-${challenge.room}`).emit('seat-challenge-expired', { challengeId: challenge._id.toString(), roomId: challenge.room.toString() });
    } catch (error) {
        console.error('[SEAT CHALLENGE] Expire error:', error);
    }
}

/**
 * ✅ التحقق من الحظر مع تنقية البيانات أولاً
 */
async function checkIfBlocked(senderId, receiverId) {
    // 1. نفس المستخدم
    if (senderId === receiverId) return false;
    
    const cacheKey = `${senderId}-${receiverId}`;
    const reverseKey = `${receiverId}-${senderId}`;
    
    // 2. التحقق من Cache أولاً
    if (blockCache.has(cacheKey)) {
        const cached = blockCache.get(cacheKey);
        if (Date.now() - cached.timestamp < CACHE_TTL) {
            return cached.isBlocked;
        }
        blockCache.delete(cacheKey);
    }
    
    // 3. جلب من قاعدة البيانات
    try {
        const [sender, receiver] = await Promise.all([
            User.findById(senderId).select('blockedUsers blockedBy').lean(),
            User.findById(receiverId).select('blockedUsers blockedBy').lean()
        ]);
        
        if (!sender || !receiver) return false;
        
        // 4. التحقق من الحظر المتبادل
        const senderBlockedUsers = sender.blockedUsers?.map(id => id.toString()) || [];
        const receiverBlockedUsers = receiver.blockedUsers?.map(id => id.toString()) || [];
        
        const isBlocked = 
            senderBlockedUsers.includes(receiverId) || 
            receiverBlockedUsers.includes(senderId);
        
        // 5. حفظ في Cache
        blockCache.set(cacheKey, { isBlocked, timestamp: Date.now() });
        blockCache.set(reverseKey, { isBlocked, timestamp: Date.now() });
        
        return isBlocked;
        
    } catch (error) {
        console.error('[BLOCK CHECK ERROR]:', error.message);
        return false;
    }
}

/**
 * ✅ تنظيف Cache شامل
 */
function clearBlockCache(userId1, userId2) {
    const keys = Array.from(blockCache.keys());
    let deletedCount = 0;
    
    keys.forEach(key => {
        const [id1, id2] = key.split('-');
        if (id1 === userId1 || id2 === userId1 || id1 === userId2 || id2 === userId2) {
            blockCache.delete(key);
            deletedCount++;
        }
    });
    
    console.log(`[BLOCK CACHE] Cleared ${deletedCount} entries for ${userId1}/${userId2}`);
}

// تنظيف كل 30 ثانية
setInterval(() => {
    const now = Date.now();
    let cleaned = 0;
    
    for (const [key, value] of blockCache.entries()) {
        if (now - value.timestamp > CACHE_TTL) {
            blockCache.delete(key);
            cleaned++;
        }
    }
    
    if (cleaned > 0) {
        console.log(`[AUTO CLEAN] Removed ${cleaned} expired cache entries`);
    }
}, 30 * 1000);


// --- Middleware للتحقق من توكن المستخدم ---
// 🛡️ إصلاح جذري (مراجعة أمنية — redteam-audit-1، البند #1): كانت تتحقق فقط من توقيع التوكن
// ووجود المستخدم، بخلاف authMiddleware (الحارس الموازي لكل طلب HTTP) الذي يتحقق أيضاً من
// isBanned/banExpires وchangedPasswordAfter. النتيجة: مستخدم محظور، أو مهاجم يحمل توكناً
// مسروقاً بعد تغيير الضحية كلمة مرورها عمداً لإنهاء الجلسة، يحتفظ بوظائف السوكيت الحيّة
// كاملة (بما فيها gift:combo — نقل أموال) بصرف النظر عن الحظر/الإبطال، طالما لا يمر بمسار
// HTTP أبداً. نفس فحوصات authMiddleware بالضبط هنا الآن — راجع أيضاً إنهاء الاتصال الفوري
// الصريح عند الحظر/تغيير كلمة المرور (banUser وتوابعها بـadminController.js، updatePassword
// بـauthController.js) كي لا يبقى اتصال مفتوح فعلاً صالحاً حتى محاولة إعادة اتصال طبيعية
const verifySocketToken = async (socket, next) => {
    const token = socket.handshake.auth.token;
    if (!token) {
        return next(new Error('Authentication error'));
    }
    try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        const currentUser = await User.findById(decoded.id).select('+passwordChangedAt');
        if (!currentUser) {
            return next(new Error('Authentication error'));
        }
        if (currentUser.changedPasswordAfter(decoded.iat)) {
            return next(new Error('Authentication error'));
        }
        if (currentUser.isBanned) {
            if (currentUser.banExpires && new Date(currentUser.banExpires) < new Date()) {
                currentUser.isBanned = false;
                currentUser.banReason = null;
                currentUser.banExpires = null;
                await currentUser.save();
            } else {
                return next(new Error('Authentication error'));
            }
        }
        socket.user = currentUser;
        require('../utils/linkageService').recordDeviceSession(currentUser._id, {
            deviceId: socket.handshake.auth?.deviceId, ip: socket.handshake.address
        });
        next();
    } catch (err) {
        return next(new Error('Authentication error'));
    }
};

// ✅ طلب صريح (مراجعة أمنية — البند #1): يقطع اتصال السوكيت الحيّ فوراً (لا يكفي رفض
// handshake لاحق فقط — اتصال مفتوح أصلاً يبقى يعمل بلا أي إعادة فحص تلقائية من Socket.IO)
// عند حظر مستخدم أو تغيير كلمة مروره — يُستدعى من كل نقاط الحظر/تغيير كلمة المرور الحقيقية
function forceDisconnectUserSocket(io, socketId) {
    if (!io || !socketId) return;
    io.sockets.sockets.get(socketId)?.disconnect(true);
}

// 🗑️ أُزيلت لعبة "التحدي" (الرهان الفردي بالدولار + startGame/endBattle/playerClick) بالكامل
// بطلب صريح — ثغرة أمنية حقيقية (نقر آلي يفوز بمال حقيقي) ومخاطرة تنظيمية محتملة. لا علاقة بمعارك
// PK بين الغرف (RoomBattle) أو تحدي المقاعد (SeatChallenge) أدناه، تلك تبقى كما هي بلا تغيير

// =================================================
// ✅ دورة حياة "بث" غرفة المستخدم — الغرفة تظهر بالتصفح فقط وقت يكون مضيفها مباشراً فعلياً.
// إنهاء البث (صراحة بزر ✕، أو تلقائياً عند انقطاع اتصال المضيف) نفس المسار بالضبط.
// =================================================
// ✅ من يشاهد الغرفة الآن فعلياً — مشتق مباشرة من عضوية قناة دردشتها بالسوكيت (كل من فتح
// شاشة الغرفة منضمّ لها أصلاً عبر join-room-chat)، فلا حاجة لتتبّع "حضور" منفصل بقاعدة البيانات
function getRoomViewers(io, roomId) {
    const channel = `room-chat-${roomId}`;
    const socketIds = io.sockets.adapter.rooms.get(channel);
    if (!socketIds) return [];
    const byUser = new Map(); // ✅ يمنع التكرار لو نفس المستخدم فاتح أكثر من تبويب/جهاز بنفس الوقت
    for (const socketId of socketIds) {
        const s = io.sockets.sockets.get(socketId);
        if (s?.user) byUser.set(s.user.id.toString(), { id: s.user.id.toString(), username: s.user.username, profileImage: s.user.profileImage, activeFrameClass: s.user.activeFrameClass || '' });
    }
    return Array.from(byUser.values());
}

// 🐛 إصلاح جوهري (طلب صريح: "تفعيل/إزالة الإطار لا يتحدث فوري عند الجميع — بالملف الشخصي
// الكامل والمصغّر، وحتى لو كنت جالساً ع مقعد"): كانت النسخة السابقة تبثّ فقط لقنوات
// room-chat-<roomId> التي يكون صاحب الإطار نفسه عضواً بها حالياً + جلساته الخاصة — أي من
// يفتح ملفه الشخصي (كامل/مصغّر) من مكان لا يشاركه فيه غرفة صوتية حالياً (قائمة متابعين،
// صدارة، نادي معجبين، أو حتى غرفة أخرى تماماً) لا يصله الحدث إطلاقاً بصرف النظر عن أي
// إصلاح بجانب العميل. صورة المستخدم قد تظهر بأي مكان بالتطبيق — لا قائمة أماكن محدودة
// يمكن حصرها مسبقاً — فالبث الصحيح الوحيد فعلياً هو بث عام لكل المتصلين؛ applyFrameChangeByUserId
// بالعميل تتحقق محلياً من وجود صورة هذا المستخدم بالصفحة الحالية فلا يُستهلك شيء بلا طائل
// 🐛 إصلاح جوهري لاحق (طلب صريح: "عند تغير الإطار يظهر بالمشاهدين برأس الصفحة، لا يظهر
// بنافذة المشاهدين"): الحدث العام أعلاه يُحدِّث فقط ما هو مرسوم حالياً بالـDOM (البقعة
// الصحيحة لمن يشاهد فعلاً)، لكن أي طلب "جلب قائمة جديدة" لاحق (فتح نافذة المشاهدين،
// دعوة لمقعد، جلوس على مقعد...) كان يقرأ socket.user.activeFrameClass مباشرة — نسخة
// مخزَّنة على السوكيت وقت الاتصال فقط ولا تُحدَّث أبداً بعدها، فتبقى قديمة حتى يُعيد
// المستخدم الاتصال. تحديثها هنا على كل سوكيت حيّ لهذا المستخدم يحل المشكلة من جذرها —
// أي قراءة لاحقة لـsocket.user.activeFrameClass بأي مكان بالكود (getRoomViewers، دعوات
// المقاعد، بث الجلوس...) تعكس القيمة الحقيقية الجديدة فوراً، لا فقط الحدث اللحظي بالعميل
function broadcastUserFrameChange(io, userId, activeFrameClass) {
    const userIdStr = userId.toString();
    for (const [, s] of io.sockets.sockets) {
        if (s.user && s.user.id.toString() === userIdStr) {
            s.user.activeFrameClass = activeFrameClass || '';
        }
    }
    io.emit('user-frame-changed', { userId: userIdStr, activeFrameClass: activeFrameClass || '' });
}

function broadcastRoomViewerCount(io, roomId) {
    const viewers = getRoomViewers(io, roomId);
    // ✅ معاينة صغيرة (أول 3) تُرسَل مع كل تحديث عدد — تُبقي شريط الصور المتراكبة برأس
    // الغرفة حياً فعلياً عند أي دخول/خروج مشاهد، لا فقط الرقم (كان يتحدّث حياً بالفعل،
    // بخلاف الصور التي كانت تجمد على أول قائمة جُلبت عند الدخول فقط)
    io.to(`room-chat-${roomId}`).emit('room-viewer-count', { roomId, count: viewers.length, preview: viewers.slice(0, 3) });
}

// ✅ يبحث عن socketId حيّ لمستخدم معيّن ضمن قناة دردشة غرفة معيّنة تحديداً — نفس منطق
// getRoomViewers لكن لهدف واحد محدد بدل قائمة كاملة
function findRoomMemberSocketId(io, roomId, userId) {
    const channel = `room-chat-${roomId}`;
    const socketIds = io.sockets.adapter.rooms.get(channel);
    if (!socketIds) return null;
    const target = userId.toString();
    for (const socketId of socketIds) {
        const s = io.sockets.sockets.get(socketId);
        if (s?.user && s.user.id.toString() === target) return socketId;
    }
    return null;
}
function isInRoomChannel(io, roomId, userId) {
    return !!findRoomMemberSocketId(io, roomId, userId);
}

// ✅ fix/follow-ux-realtime: يحدِّث فوراً شريط "يبثّون الآن" بنافذة المتابَعين (showFollowConnectionsSheet)
// لكل متابِع لهذا المضيف تحديداً — عبر غرفته الشخصية `user:<id>` (لا بثّاً عاماً؛ هذا منفصل تماماً
// عن room-went-live/room-went-offline العامّين اللذين يخدمان قائمة تصفّح الغرف فقط)
async function notifyFollowersOfLiveChange(io, hostUser, isLive, roomInfo) {
    try {
        const followers = await Follow.find({ followee: hostUser._id }).select('follower').lean();
        if (followers.length === 0) return;
        const rooms = followers.map(f => `user:${f.follower}`);
        io.to(rooms).emit('followed-user-live-changed', {
            hostId: hostUser._id.toString(),
            isLive,
            room: isLive ? roomInfo : null
        });
    } catch (error) {
        console.error('[FOLLOW] notifyFollowersOfLiveChange error:', error);
    }
}

async function endRoomBroadcastForHost(io, hostUser) {
    try {
        const room = await VoiceRoom.findOne({ host: hostUser._id, isOfficial: false, isLive: true });
        if (!room) return;
        const result = await VoiceRoom.endBroadcast(room._id);
        if (!result) return;

        // ✅ يوقف أي أغنية شغّالة فوراً عند انتهاء البث — بدونه كانت الأغنية/المشغّل العائم
        // يبقيان ظاهرين حتى إعادة تحميل الصفحة، وقد تُستأنف أغنية "قديمة" عند بث تالٍ لنفس الغرفة
        const roomIdStr = room._id.toString();
        if (roomMusicState.has(roomIdStr)) {
            roomMusicState.delete(roomIdStr);
            io.to(`room-chat-${roomIdStr}`).emit('room-music-state', null);
        }

        io.to(`room-chat-${room._id}`).emit('room-broadcast-ended', {
            roomId: room._id.toString(),
            hostUsername: hostUser.username,
            hostProfileImage: hostUser.profileImage,
            durationSeconds: result.durationSeconds,
            followerIds: result.room.followers.map(f => f.toString()) // ✅ يمكّن العميل من معرفة "أنا متابع؟" دون طلب REST إضافي (الغرفة عادت isLive:false فلن يقدر يجلبها)
        });
        // ✅ feat/live-hours-host-center: نقطة الإنهاء الوحيدة لكل مسارات انتهاء البث (الثلاثة
        // معاً — ✕ صريح، زر الإنهاء، ومكنسة الانقطاع) — إغلاق جلسة البث هنا يغطّيها كلها بلا تكرار
        closeLiveSession(room._id).catch(error => console.error('[LIVE-HOURS] closeLiveSession error:', error));
        // ✅ تختفي فوراً من قائمة تصفح الغرف عند كل من فتحها حالياً — نفس آلية الظهور الفوري
        io.emit('room-went-offline', { roomId: room._id.toString() });
        // 🛡️ مراجعة #151: لا تُنتظَر — إشعار المتابعين ثانوي (أخطاؤه مُلتقَطة بذاته داخلياً
        // بالفعل)، لا يجب أن يؤخّر إنهاء البث نفسه (Follow.find تكبر مع عدد متابعي المضيف)
        notifyFollowersOfLiveChange(io, hostUser, false, null);
    } catch (error) {
        console.error('[BROADCAST] End error:', error);
    }
}

// 🛡️ طلب صريح بمراجعة PR: إنهاء البث عند انقطاع المضيف لم يعد يعتمد على مؤقّت ذاكرة
// (setTimeout) إطلاقاً — كان السبب الحقيقي وراء "أحياناً ينتهي البث تلقائياً رغم أن المضيف
// شغّال فعلياً": تجمّد تبويب المضيف (لا انقطاع شبكة حقيقي) كان يترك مؤقّتاً معلّقاً بذاكرة
// عملية قد تُعاد تشغيلها (نشر/إعادة تشغيل الخادم) قبل حلوله — فيُفقَد المؤقّت بالكامل ولا
// يُنهي البث أبداً، أو العكس: يُفقَد إلغاؤه لو عاد المضيف فعلياً قبل انتهاء المهلة على نسخة
// خادم أخرى. الحل الآن مطابق تماماً لإصلاح تعلّق PK بالجولة السابقة (نفس الفلسفة): وقت آخر
// انقطاع حقيقي يُحفَظ بالمستند نفسه (VoiceRoom.hostDisconnectedAt)، لا بذاكرة العملية —
// فيصمد أمام أي إعادة تشغيل، ومهمة دورية (sweepDisconnectedHostBroadcasts أدناه) هي ما
// يُنهي البث فعلياً بعد 120 ثانية، لا مؤقّت فردي لكل مضيف
const HOST_DISCONNECT_END_MS = 120 * 1000;
const HOST_DISCONNECT_SWEEP_INTERVAL_MS = 20 * 1000;

// ✅ "اتصال آخر فعّال لنفس المضيف؟" — يبقى ضرورياً بالتصميم الجديد أيضاً: تبويب/جهاز ثانٍ
// للمضيف نفسه لم ينقطع يعني لا داعي لتسجيل وقت انقطاع إطلاقاً (البث مستمر فعلياً من هناك)
function hasAnotherLiveSocket(io, userId, excludeSocketId) {
    const target = userId.toString();
    for (const [id, s] of io.sockets.sockets) {
        if (id === excludeSocketId) continue;
        if (s.user && s.user.id.toString() === target) return true;
    }
    return false;
}

// ✅ يُسجَّل بالمستند مباشرة عند انقطاع آخر سوكيت فعّال لمضيف غرفة مباشرة — ادّعاء ذرّي بسيط
// (updateOne بشرط isLive:true) لا يحتاج قراءة سابقة؛ لا يفعل شيئاً لو لم يكن مضيف غرفة مباشرة
// أصلاً (الشرط بالاستعلام نفسه، لا فحص منفصل)
async function markHostDisconnected(io, hostUser, disconnectingSocketId) {
    if (hasAnotherLiveSocket(io, hostUser._id, disconnectingSocketId)) return; // ما زال متصلاً من مكان آخر
    try {
        await VoiceRoom.updateOne(
            { host: hostUser._id, isOfficial: false, isLive: true },
            { $set: { hostDisconnectedAt: new Date() } }
        );
    } catch (error) {
        console.error('[BROADCAST] markHostDisconnected error:', error);
    }
}

// ✅ يُستدعى عند أي اتصال جديد لهذا المستخدم (أول تبويب أو إعادة اتصال بعد انقطاع) — يُصفِّر
// حقل الانقطاع فوراً لو كان مضيف غرفة مباشرة مسجَّلاً عليها انقطاع سابق؛ لا يفعل شيئاً غير
// ذلك (الشرط hostDisconnectedAt:{$ne:null} يمنع كتابة غير لازمة بكل اتصال عادي)
async function clearHostDisconnected(userId) {
    try {
        await VoiceRoom.updateOne(
            { host: userId, isOfficial: false, hostDisconnectedAt: { $ne: null } },
            { $set: { hostDisconnectedAt: null } }
        );
    } catch (error) {
        console.error('[BROADCAST] clearHostDisconnected error:', error);
    }
}

// =================================================
// ✅ feat/live-hours-host-center: تتبّع ساعات البث المؤهّلة لمسبح المضيفين الأسبوعي — جلسة
// LiveSession واحدة لكل بث حقيقي (راجع تعليقات الاستدعاء بـhost-start-broadcast/
// endRoomBroadcastForHost أعلاه)، وتِك دوري كل 60 ثانية يفحص عدد المستمعين الحقيقيين بكل
// غرفة مباشرة ويُضيف ساعة كاملة فقط لو تحقّق الحد الأدنى
// =================================================
async function openLiveSession(roomId, hostId) {
    await LiveSession.openForRoom(roomId, hostId);
}

async function closeLiveSession(roomId) {
    await LiveSession.closeForRoom(roomId);
}

// ✅ يُجمِّع مستمعي الغرفة الحقيقيين (بعد استثناء المضيف نفسه وكل من يرتبط به جهازياً/محفظة
// شام كاش) بمجموعات الحسابات المرتبطة ببعضها (راجع linkageService.groupLinkedAccounts) —
// مجموعة واحدة = مستمع واحد بغض النظر عن عدد الحسابات بداخلها (جهاز واحد فعلياً بتبويبات/
// حسابات متعددة لا يُحسَب إلا مرة). نداءان فقط لقاعدة البيانات إجمالاً بصرف النظر عن عدد
// المستمعين — لا O(n²) من فحص كل زوج على حدة. 🛡️ مراجعة #154 (بند 2): يُعيد أيضاً hostPresent
// (المضيف نفسه متصل فعلياً بقناة دردشة هذي الغرفة الآن — لا افتراضاً لمجرّد isLive:true)،
// فالمستدعي يستطيع رفض الدقيقة كاملة لو كان المضيف غائباً حتى لو بقي مستمعون بالغرفة محادثين
// 🛡️ fanclub-v2: تُعيد أيضاً listenerIds (كل مستمع فردي غير مرتبط بالمضيف، بلا دمج أعضاء
// المجموعة الواحدة ببعضهم كما بـlistenerCount — هوية المستخدم الفعلية هي ما يهمّ هنا، لا عدد
// "الأجهزة المستقلة") — يُعاد استخدامها من runLiveHoursTick لمنح نقاط استماع نادي المعجبين
// بنفس نداء groupLinkedAccounts هذا تماماً، بلا أي استعلام ربط إضافي
async function countQualifyingListeners(io, roomId, hostId) {
    const hostIdStr = hostId.toString();
    const allViewers = getRoomViewers(io, roomId);
    const hostPresent = allViewers.some(v => v.id === hostIdStr);
    const viewers = allViewers.filter(v => v.id !== hostIdStr);
    if (viewers.length === 0) return { hostPresent, listenerCount: 0, listenerIds: [] };
    const groupKey = await linkageService.groupLinkedAccounts([hostIdStr, ...viewers.map(v => v.id)]);
    const hostGroup = groupKey.get(hostIdStr);
    const countedGroups = new Set();
    const listenerIds = [];
    for (const v of viewers) {
        const g = groupKey.get(v.id);
        if (g === hostGroup) continue; // مرتبط بالمضيف نفسه — مستبعد كاملاً، لا يُحسَب حتى كمجموعة
        countedGroups.add(g);
        listenerIds.push(v.id);
    }
    return { hostPresent, listenerCount: countedGroups.size, listenerIds };
}

const LIVE_HOURS_TICK_INTERVAL_MS = 60 * 1000;

async function runLiveHoursTick(io) {
    try {
        const settings = await SystemSettings.getSettings();
        const minListeners = settings.poolMinListeners || 2;
        // ✅ الغرفة الرسمية host:null مُستثناة صراحةً — لا مضيف حقيقي لها يُحسَب له مسبح
        // 🛡️ مراجعة #154 (بند 2): hostDisconnectedAt ضمن الاختيار — انقطاع آخر سوكيت فعّال
        // للمضيف مُسجَّل هنا فور حدوثه (markHostDisconnected)، فيُستخدَم مباشرة بلا أي استعلام إضافي
        const liveRooms = await VoiceRoom.find({ isLive: true, isOfficial: false, host: { $ne: null } }).select('_id host hostDisconnectedAt').lean();
        if (liveRooms.length === 0) return;
        const now = new Date();
        // 🛡️ مراجعة #155: يوم "الآن" وقت هذا التِك بالضبط — لا يوم بداية الجلسة. هذا ما يجعل
        // جلسة تعبر منتصف الليل تُحسَب دقيقة بدقيقة على يومها الفعلي تلقائياً بلا أي توزيع لاحق
        const day = getDayStartForDate(now);
        for (const room of liveRooms) {
            try {
                const { hostPresent, listenerCount, listenerIds } = await countQualifyingListeners(io, room._id, room.host);
                // 🛡️ مراجعة #154 (بند 2): لا ساعات بلا مضيف حقيقياً — متصل الآن فعلياً (hostPresent)
                // وليس بنافذة سماح انقطاعه (hostDisconnectedAt:null)، فوق الحد الأدنى للمستمعين
                const qualifies = hostPresent && !room.hostDisconnectedAt && listenerCount >= minListeners;
                let session = await LiveSession.findOne({ room: room._id, endedAt: null }).select('_id');
                // 🛡️ شبكة أمان فقط — من المفترض أن تكون الجلسة مفتوحة أصلاً منذ host-start-broadcast
                if (!session) session = await LiveSession.openForRoom(room._id, room.host);
                if (!session) continue;
                // 🛡️ مراجعة #154 (بند 1): HostDailyStat تُزاد فقط لو نجح ادّعاء الدقيقة فعلياً
                // بـapplyTick (قيمة غير null) — رُفض الادّعاء (تِك متقارب جداً من آخر تِك ناجح،
                // راجع تعليق applyTick) يعني لا ثانية تُضاف هنا أيضاً، فلا يتعارض المصدران أبداً
                const updatedSession = await LiveSession.applyTick(session._id, { qualifies, listenerCount, now });
                if (updatedSession && qualifies) {
                    await HostDailyStat.addQualifiedSeconds(room.host, day, 60);
                    // 🛡️ fanclub-v2: نقاط استماع نادي المعجبين تُمنَح من نفس "ادّعاء الدقيقة" هذا
                    // بالضبط (updatedSession && qualifies) — لا آلية منع ازدواج منفصلة تُبنى هنا،
                    // هي نفس الحماية التي يعتمد عليها HostDailyStat أعلاه تماماً (راجع fanClubController.js)
                    if (listenerIds.length > 0) {
                        const { awardListeningMinute } = require('../controllers/fanClubController');
                        await Promise.all(listenerIds.map(listenerId => awardListeningMinute(io, room.host, listenerId, day)));
                    }
                }
            } catch (roomError) {
                console.error('[LIVE-HOURS] tick error for room', room._id, roomError);
            }
        }
    } catch (error) {
        console.error('[LIVE-HOURS] tick loop error:', error);
    }
}

// ✅ المهمة الدورية الحقيقية التي تُنهي البث فعلياً — تُشغَّل فوراً عند إقلاع الخادم (تلتقط
// فوراً أي غرفة بقيت معلّقة من قبل إعادة التشغيل نفسها) ثم كل 20 ثانية. endBroadcast نفسه
// أصبح ادّعاءً ذرّياً (راجع تعليقه بـVoiceRoom.js) فلا خطر إنهاء مزدوج حتى لو تصادفت هذي
// المكنسة مع إنهاء يدوي (host-end-broadcast) بنفس اللحظة تقريباً
async function sweepDisconnectedHostBroadcasts(io) {
    try {
        const overdue = await VoiceRoom.find({
            isOfficial: false,
            isLive: true,
            hostDisconnectedAt: { $ne: null, $lte: new Date(Date.now() - HOST_DISCONNECT_END_MS) }
        }).select('_id host').populate('host', 'username profileImage').lean();
        for (const r of overdue) {
            if (!r.host) continue; // مضيف محذوف — لا شيء منطقي لإنهائه باسمه
            await endRoomBroadcastForHost(io, r.host);
        }
    } catch (error) {
        console.error('[BROADCAST] Disconnect sweep error:', error);
    }
}

// 🐛 إصلاح جوهري: كان أي جالس عادي (غير مضيف) يُنزَل عن مقعده فوراً بمجرد أي انقطاع اتصال،
// ولو انقطاعاً عابراً جداً (تذبذب شبكة، تبويب بالخلفية لحظة، نفق قصير) — بعكس المضيف الذي
// يملك مهلة سماح 90 ثانية بالضبط لنفس السيناريوهات. مع عدة مستخدمين متصلين بآن واحد (كل
// واحد بشبكته الخاصة) يرتفع احتمال حدوث هذا لأحدهم كثيراً، فيبدو وكأن "الناس تنزل عن
// مقاعدها لوحدها عشوائياً" — وهذا بالضبط ما كان يحصل، ليس خللاً عشوائياً بل تصميماً ناقصاً.
// مهلة أقصر من المضيف (45 لا 90 ثانية) توازن بين نفس الحماية وعدم حجز مقعد شاغر فعلياً لوقت طويل
const SEAT_DISCONNECT_GRACE_MS = 45 * 1000;
const pendingSeatReleaseTimers = new Map(); // userId(string) → Timeout

function cancelPendingSeatRelease(userId) {
    const key = userId.toString();
    const timer = pendingSeatReleaseTimers.get(key);
    if (timer) {
        clearTimeout(timer);
        pendingSeatReleaseTimers.delete(key);
    }
}

function scheduleSeatReleaseAfterDisconnect(io, user) {
    const key = user._id.toString();
    cancelPendingSeatRelease(key); // ✅ يمنع تراكم أكثر من مؤقّت لنفس المستخدم
    const timer = setTimeout(async () => {
        pendingSeatReleaseTimers.delete(key);
        try {
            const VoiceRoom = require('../models/VoiceRoom');
            await withUserSeatLock(key, async () => {
                const released = await VoiceRoom.releaseUserSeatEverywhere(user._id) || [];
                released.forEach(r => {
                    io.to(`room-chat-${r.roomId}`).emit('user-left-seat', { roomId: r.roomId, seatNumber: r.seatNumber, userId: key });
                });
            });
        } catch (error) {
            console.error('[SEAT] Delayed release error:', error);
        }
    }, SEAT_DISCONNECT_GRACE_MS);
    pendingSeatReleaseTimers.set(key, timer);
}

// --- دالة التهيئة الرئيسية ---
const initializeSocket = (server) => {
        const io = new Server(server, {
        cors: {
            // ✅ نفس القائمة البيضاء المستخدمة في الـ API
            origin: (origin, callback) => {
                const allowed = (process.env.ALLOWED_ORIGINS || '')
                    .split(',').map(o => o.trim()).filter(Boolean);
                if (!origin || allowed.length === 0) return callback(null, true);
                if (allowed.includes(origin)) return callback(null, true);
                return callback(new Error('Not allowed by CORS'));
            },
            methods: ["GET", "POST"],
            credentials: true
        },
        // ✅ ميزة أصلية بمكتبة Socket.IO نفسها (v4.6+، لا تبعية جديدة): تستعيد تلقائياً عضوية
        // قنوات السوكيت (room-chat-<roomId> وغيرها) عند إعادة الاتصال خلال هذي المهلة، وتُعيد
        // بث أي أحداث فاتت السوكيت أثناء الانقطاع — طبقة حماية إضافية أصيلة تكمّل إعادة
        // الانضمام اليدوية بالعميل (rejoinRoomChatChannel)، لا تُغني عنها لأن الاسترداد قد
        // يفشل أحياناً (انقطاع أطول من المهلة، إعادة تشغيل السيرفر...)
        //
        // 🛡️ إصلاح جذري (hotfix/fix-socket-recovery-auth — علّة إنتاج حقيقية): الإصدار
        // الافتراضي من Socket.IO 4.7 لـskipMiddlewares هو true — أي أن اتصال "مُستعاد" (recovered)
        // يتجاوز io.use(verifySocketToken) بالكامل، فيبقى socket.user غير معرَّف. النتيجة
        // الحقيقية من سجلّات الإنتاج: "TypeError: Cannot read properties of undefined (reading
        // 'username') at socketService.js:1107" — أول سطر بمعالج 'connection' يقرأ
        // socket.user.username فيرمي فوراً، فلا يُسجَّل أي مستمع حدث إطلاقاً لهذا السوكيت (يبدو
        // متصلاً للمستخدم لكن الهدايا والدردشة تفشل بصمت). الأسوأ: نفس التجاوز يُفوِّت فحص
        // الحظر/إبطال كلمة المرور (البند الأمني #1 بمراجعة redteam-audit-1) — مستخدم محظور
        // تماماً يستعيد جلسته الحيّة ببساطة بإعادة اتصال خلال هذي المهلة. الحل: skipMiddlewares
        // صراحةً false — كل اتصال، بما فيها المُستعادة، يُشغِّل verifySocketToken كاملاً دوماً
        connectionStateRecovery: {
            maxDisconnectionDuration: 2 * 60 * 1000,
            skipMiddlewares: false
        },
        // 🛡️ طلب صريح بمراجعة PR: قيم صريحة بدل الاعتماد على افتراضيات المكتبة (قد تتغيّر بين
        // إصدارات مستقبلية بصمت) — هذي بالضبط قيم Socket.IO v4 الافتراضية فعلياً (25s/20s)، فلا
        // تغيير سلوك حقيقي هنا، فقط توثيق صريح لا يعتمد على افتراض ضمني. مجموعهما (~45 ثانية) هو
        // الحد الأقصى الذي قد يستغرقه الخادم ليكتشف أصلاً أن اتصالاً انقطع (قبل أي مهلة سماح إضافية
        // فوقه بمنطق التطبيق — راجع HOST_DISCONNECT_END_MS أدناه)
        pingInterval: 25000,
        pingTimeout: 20000,
        // 🛡️ إصلاح جذري (مراجعة أمنية — redteam-audit-1، البند #8، High): بلا هذا الإعداد،
        // الافتراضي الضمني بمكتبة Socket.IO (1MB) هو الفعلي — بخلاف REST (express.json بحد
        // 10kb صريح)، لا حدّ صريح إطلاقاً لحجم حمولة اتصال WebSocket. أُثبِت فعلياً: سوكيت واحد
        // أرسل ~126.3 ميجابايت/ثانية من حمولة مقبولة فعلياً (بالدمج مع غياب محدِّد المعدل —
        // البند #7 — قبل إصلاحه). 100 كيلوبايت يتجاوز بسخاء أي حمولة مشروعة تُرسَل فعلياً عبر
        // السوكيت بهذا التطبيق (نص دردشة، JSON هدايا gift:combo؛ كل الملفات الحقيقية تُرفَع عبر
        // REST multipart إلى Cloudinary، لا عبر طبقة السوكيت إطلاقاً)
        maxHttpBufferSize: 100 * 1024
    });

    io.use(verifySocketToken);
    
        io.on('connection', (socket) => {
        // 🛡️ دفاع إضافي (hotfix/fix-socket-recovery-auth): لا يُفترَض وصول أي اتصال هنا بلا
        // socket.user إطلاقاً بعد تعيين skipMiddlewares:false أعلى (verifySocketToken يُشغَّل
        // دوماً، لكل اتصال بما فيها المُستعادة) — هذا الفحص دفاع بالعمق محض ضد أي انحدار مستقبلي
        // (ترقية مكتبة تُغيّر الافتراضي مجدداً، خطأ تهيئة...). بلا socket.user، كل سطر تالٍ هنا
        // يرمي فوراً (نفس علّة الإنتاج الحقيقية "Cannot read properties of undefined (reading
        // 'username')") فلا يُسجَّل أي مستمع حدث — قطع الاتصال فوراً أوضح وأسلم من ترك سوكيت
        // "متصل" ظاهرياً بلا أي استجابة فعلية لأي شيء
        if (!socket.user) {
            socket.disconnect(true);
            return;
        }

        console.log(`🟢 User connected: ${socket.id} | UserID: ${socket.user.username}`);

                // 🐛 إصلاح "إنهاء بث شبحي": كان إلغاء مهلة إنهاء البث/تحرير المقعد يحدث بعد await
                // لقاعدة البيانات ضمن نفس try — أي عطل/تأخير مؤقّت بذاك الاستعلام (شائع كسبب
                // "متقطّع") يُسقط التنفيذ مباشرة لـcatch فلا يُنفَّذ الإلغاء إطلاقاً. ننفّذه أولاً
                // دوماً، بلا أي اعتماد على try/catch التالي — clearHostDisconnected أصبح استعلام
                // قاعدة بيانات بالتصميم الجديد (راجع تعليقها)، لكن try/catch الخاص بها داخلياً
                // يحميها من رمي استثناء يُسقط بقية المعالج، وbody التالي لا ينتظرها (fire-and-forget آمن)
                clearHostDisconnected(socket.user._id);
                cancelPendingSeatRelease(socket.user._id); // ✅ عاد بسرعة — يلغي مهلة تحرير مقعده المجدولة إن وُجدت (لم يفقد مقعده أصلاً)

        socket.join('public-room');
        // 🛡️ طلب صريح بمراجعة PR (بند 7): قناة خاصة بهذا المستخدم بعينه — كل أحداثه الخاصة
        // (you-were-kicked وأخواتها) تُبثّ هنا بدل io.emit العام (يصل كل متصل بالمنصة بأكملها
        // بلا داعٍ). كل سوكيت/تبويب/جهاز لنفس المستخدم ينضم لها على حدة، فتصل الأحداث الحسّاسة
        // لكل جلساته المفتوحة معاً — أوثق من الاعتماد على socketId الأخير المحفوظ فقط
        socket.join(`user:${socket.user.id}`);

        // 🛡️ طلب صريح بمراجعة PR (بند 5): نبضة خفيفة يُرسلها العميل فور عودة تبويبه للمقدّمة
        // (visibilitychange بـapp.js) بينما السوكيت ما زال متصلاً فعلياً (لم ينقطع نقلياً إطلاقاً،
        // فلا 'connection' جديد يصل ليُصفِّر hostDisconnectedAt تلقائياً) — حماية إضافية مكمّلة
        // لإعادة الاتصال التلقائية، لا بديلاً عنها
        socket.on('client-heartbeat', () => {
            clearHostDisconnected(socket.user._id);
        });

        // ✅ مؤشر الكتابة (خاص وعام)
        socket.on('typing-start', ({ targetUserId, roomId }) => {
            if (targetUserId) {
                User.findById(targetUserId).select('socketId').then(u => {
                    if (u?.socketId) io.to(u.socketId).emit('userTyping', { userId: socket.user.id.toString(), username: socket.user.username, isTyping: true });
                });
            } else if (roomId === 'public') {
                socket.to('public-room').emit('publicUserTyping', { userId: socket.user.id.toString(), username: socket.user.username, isTyping: true });
            }
        });
        socket.on('typing-stop', ({ targetUserId, roomId }) => {
            if (targetUserId) {
                User.findById(targetUserId).select('socketId').then(u => {
                    if (u?.socketId) io.to(u.socketId).emit('userTyping', { userId: socket.user.id.toString(), isTyping: false });
                });
            } else if (roomId === 'public') {
                socket.to('public-room').emit('publicUserTyping', { userId: socket.user.id.toString(), isTyping: false });
            }
        });
        socket.on('recording-voice', ({ targetUserId, isRecording }) => {
            User.findById(targetUserId).select('socketId').then(u => {
                if (u?.socketId) io.to(u.socketId).emit('userRecordingVoice', { userId: socket.user.id.toString(), isRecording });
            });
        });


// 📨 مستمع لإرسال رسالة خاصة
socket.on('sendPrivateMessage', async (messageData) => {
    console.log(`[PRIVATE CHAT] Message from ${socket.user.id}:`, messageData?.content?.substring(0, 30) || 'non-text');
    
    try {
        // التحقق من الحظر أولاً
        const isBlocked = await checkIfBlocked(socket.user.id, messageData.receiverId);
        
        if (isBlocked) {
            socket.emit('privateMessageError', {
                error: 'لا يمكنك مراسلة مستخدم حظرك أو حظرته'
            });
            return;
        }

        // هنا سيتم التعامل مع الرسالة عبر API
        // سيتم إرسالها عبر HTTP API وليس مباشرة عبر Socket
        // للحفاظ على التسجيل في قاعدة البيانات
        
    } catch (error) {
        console.error('[PRIVATE CHAT ERROR]:', error);
        socket.emit('privateMessageError', {
            error: 'حدث خطأ أثناء إرسال الرسالة'
        });
    }
});

// 📩 مستمع لتسليم رسالة خاصة
socket.on('privateMessageDelivered', async ({ messageId }) => {
    try {
        // تحديث حالة الرسالة في قاعدة البيانات
        // سيتم التعامل معها عبر API
    } catch (error) {
        console.error('[DELIVERY ERROR]:', error);
    }
});

// 👁️ مستمع لقراءة رسالة خاصة
socket.on('privateMessageSeen', async ({ messageId }) => {
    try {
        // تحديث حالة الرسالة في قاعدة البيانات
        // سيتم التعامل معها عبر API
    } catch (error) {
        console.error('[SEEN ERROR]:', error);
    }
});
        
        // --- استبدل مستمع 'sendMessage' بهذا الكود التشخيصي ---
/// ✅ مستمع sendMessage (نظيف + شغال)
socket.on('sendMessage', async (messageData) => {
    console.log(
        `[MESSAGE] User ${socket.user.id} sending: "${messageData?.message?.substring(0, 30) || ''}"`
    );

    try {
        if (!messageData || !messageData.message) return;
        if (messageData.message.trim() === '') return;
        if (messageData.message.length > 300) return;

        // 1️⃣ إنشاء الرسالة
        const newMessageData = {
            content: messageData.message,
            sender: socket.user.id,
        };

        if (messageData.replyTo) {
            newMessageData.replyTo = messageData.replyTo;
        }

        const newMessage = await Message.create(newMessageData);

        // 2️⃣ جلب الرسالة مع populate
             const populatedMessage = await Message.findById(newMessage._id)
            .populate('sender', 'username profileImage activeBubbleCosmeticClass activeFrameClass level')
            .populate({
                path: 'replyTo',
                populate: {
                    path: 'sender',
                    select: 'username',
                },
            });

        if (!populatedMessage) return;

        // 3️⃣ جلب الغرفة
        const room = io.sockets.adapter.rooms.get('public-room');
        if (!room) return;

        const socketsInRoom = Array.from(room);
        const senderId = socket.user.id.toString();

        console.log(`[MESSAGE] ${senderId} -> ${socketsInRoom.length} users`);

        // 4️⃣ إرسال الرسالة مع التحقق من الحظر
        for (const socketId of socketsInRoom) {
            const receiverSocket = io.sockets.sockets.get(socketId);
            if (!receiverSocket || !receiverSocket.user) continue;

            const receiverId = receiverSocket.user.id.toString();
            const isBlocked = await checkIfBlocked(senderId, receiverId);

            if (!isBlocked) {
                receiverSocket.emit(
                    'newMessage',
                    populatedMessage.toObject()
                );
            }
        }

        // 5️⃣ تنظيف الرسائل القديمة
        const fiftiethMessage = await Message.findOne()
            .sort({ createdAt: -1 })
            .skip(50);

        if (fiftiethMessage) {
            const messagesToDelete = await Message.find({
                createdAt: { $lte: fiftiethMessage.createdAt },
            }).select('_id');

            const idsToDelete = messagesToDelete.map(m => m._id.toString());

            if (idsToDelete.length > 0) {
                const result = await Message.deleteMany({
                    _id: { $in: idsToDelete },
                });

                console.log(
                    `[CHAT CLEANUP] Deleted ${result.deletedCount} messages`
                );

                // إعلام المستخدمين
                for (const socketId of socketsInRoom) {
                    const receiverSocket =
                        io.sockets.sockets.get(socketId);

                    if (!receiverSocket || !receiverSocket.user) continue;

                    const receiverId =
                        receiverSocket.user.id.toString();
                    const isBlocked = await checkIfBlocked(
                        senderId,
                        receiverId
                    );

                    if (!isBlocked) {
                        receiverSocket.emit('chatCleanup', { idsToDelete });
                    }
                }
            }
        }
    } catch (error) {
        console.error('[CHAT SERVER ERROR] sendMessage:', error);
    }
});


  // 📍 أضف هذا المستمع في socketService.js
socket.on('removeFriendRequest', async (data) => {
    try {
        const userId = socket.user.id;
        const friendId = data.friendId;
        
        console.log(`[SOCKET REMOVE FRIEND] ${userId} removing ${friendId}`);
        
        // 1. إزالة الصداقة من كلا الطرفين
        await Promise.all([
            User.findByIdAndUpdate(userId, {
                $pull: { 
                    friends: friendId,
                    friendRequestsSent: friendId,
                    friendRequestsReceived: friendId 
                }
            }),
            User.findByIdAndUpdate(friendId, {
                $pull: { 
                    friends: userId,
                    friendRequestsSent: userId,
                    friendRequestsReceived: userId 
                }
            })
        ]);
        
        // 2. جلب البيانات المحدثة
        const [updatedUser, updatedFriend] = await Promise.all([
            User.findById(userId).select('friends').lean(),
            User.findById(friendId).select('friends socketId').lean()
        ]);
        
        // 3. إرسال إشعار للمستخدم الحالي
        socket.emit('friendshipUpdate', {
            action: 'friend_removed_via_socket',
            friendId: friendId,
            timestamp: new Date().toISOString(),
            newFriendsCount: updatedUser.friends ? updatedUser.friends.length : 0
        });
        
        // 4. إرسال إشعار للصديق المزال (إذا كان متصلاً)
        const io = socket.server;
        if (updatedFriend.socketId) {
            io.to(updatedFriend.socketId).emit('friendshipUpdate', {
                action: 'friend_removed_by_other_via_socket',
                userId: userId,
                timestamp: new Date().toISOString(),
                newFriendsCount: updatedFriend.friends ? updatedFriend.friends.length : 0
            });
        }
        
        console.log(`[SOCKET REMOVE FRIEND] Successfully removed friendship between ${userId} and ${friendId}`);
        
    } catch (error) {
        console.error('[SOCKET ERROR] in removeFriendRequest:', error);
        socket.emit('friendshipError', {
            action: 'remove_friend',
            error: error.message
        });
    }
});      

// =================================================
// ✅ مستمعات إضافية لنظام الحظر
// =================================================

// 1. مستمع لتنظيف Cache عند الحظر
socket.on('clearBlockCache', ({ userId, targetUserId }) => {
    try {
        clearBlockCache(userId, targetUserId);
        console.log(`[CACHE CLEAR] Socket event for ${userId}<->${targetUserId}`);
    } catch (error) {
        console.error('[CACHE CLEAR ERROR]:', error);
    }
});

// 2. مستمع لفرض تنظيف Cache (للمستخدم المحظور)
socket.on('forceClearBlockCache', ({ blockedBy, forceAll = false }) => {
    try {
        console.log(`[FORCE CLEAR] User ${socket.user.id} clearing cache for block with ${blockedBy}`);
        
        // تنظيف مباشر
        clearBlockCache(socket.user.id, blockedBy);
        
        // إذا طُلب تنظيف الكل
        if (forceAll) {
            const userPrefix = `${socket.user.id}-`;
            for (const key of blockCache.keys()) {
                if (key.startsWith(userPrefix) || key.includes(`-${socket.user.id}`)) {
                    blockCache.delete(key);
                }
            }
            console.log(`[FORCE CLEAR ALL] Cleared all cache for user ${socket.user.id}`);
        }
        
    } catch (error) {
        console.error('[FORCE CLEAR ERROR]:', error);
    }
});

// 3. مستمع لتحديث بيانات الحظر
socket.on('refreshBlockData', async () => {
    try {
        const userId = socket.user.id;
        console.log(`[REFRESH BLOCK] User ${userId} refreshing block data`);
        
        // جلب أحدث بيانات الحظر
        const user = await User.findById(userId).select('blockedUsers blockedBy').lean();
        
        if (user) {
            // تنظيف cache القديم
            const blockedIds = [...(user.blockedUsers || []), ...(user.blockedBy || [])];
            
            for (const blockedId of blockedIds) {
                clearBlockCache(userId, blockedId.toString());
            }
            
            socket.emit('blockDataRefreshed', {
                blockedUsers: user.blockedUsers || [],
                blockedBy: user.blockedBy || []
            });
        }
        
    } catch (error) {
        console.error('[REFRESH BLOCK ERROR]:', error);
    }
});
        
        // =====================================================
        // ✅ نظام المقاعد الصوتية — حالة حقيقية بقاعدة البيانات
        // -----------------------------------------------------
        // كل عملية حجز/تحرير مقعد ذرّية (findOneAndUpdate بشرط واحد)
        // لمنع تصادم مستخدمَين يضغطان نفس المقعد بنفس اللحظة.
        // الهوية دائماً من socket.user الموثّق بالتوكن — أبداً من بيانات
        // يرسلها العميل — فلا يمكن لأي مستخدم انتحال جلوس شخص آخر.
        // =====================================================
        socket.on('join-voice-seat', ({ roomId, seatNumber, password }) => withUserSeatLock(socket.user._id, async () => {
            try {
                const VoiceRoom = require('../models/VoiceRoom');
                const seatNum = parseInt(seatNumber);
                const targetRoomId = roomId || 'main';

                const room = await VoiceRoom.resolveRoom(targetRoomId);
                if (!room) {
                    return socket.emit('seat-error', 'الغرفة غير موجودة أو أُغلقت');
                }
                if (!room.isOfficial && room.isUserKicked(socket.user._id)) {
                    return socket.emit('seat-error', 'تم طردك من هذي الغرفة');
                }

                if (!Number.isInteger(seatNum) || seatNum < 1 || seatNum > room.seatCount) {
                    return socket.emit('seat-error', 'رقم مقعد غير صالح');
                }

                const isAdminSeat = seatNum <= room.adminSeatCount;
                if (isAdminSeat && !socket.user.isAdmin) {
                    return socket.emit('seat-error', 'لا تملك صلاحية الجلوس على مقاعد الإدارة');
                }

                // 🛡️ الجلوس المباشر بضغطة واحدة صار حصرياً للمضيف/المسؤولين المساعدين — أي ضيف
                // آخر يرسل "رفع يد" (raise-hand) بدلاً من الجلوس الفوري، والمضيف يوافق أو يرفض.
                // ليس مجرد إخفاء زر بالواجهة: نفس القاعدة مُطبَّقة هنا مباشرة على مستوى السيرفر.
                if (targetRoomId !== 'main' && !room.canModerate(socket.user._id)) {
                    return socket.emit('seat-error', 'اضغط "رفع اليد" لطلب الصعود — الجلوس المباشر للمضيف والمسؤولين فقط');
                }

                // 🐛 إصلاح جوهري: مضيف الغرفة ثابت دائماً على مقعده رقم 1 (releaseUserSeatEverywhere
                // يستثني عمداً مقعده الخاص بغرفته المباشرة حتى لا ينقطع بثّه بالخطأ)، فكان بإمكانه
                // النقر على أي مقعد فاضٍ آخر بنفس غرفته والانضمام له أيضاً دون تحرير مقعده الأول —
                // يظهر مستنسخاً على أكثر من مقعد بنفس اللحظة. الرفض هنا صريح (وليس فقط بالواجهة).
                if (room.host && room.host.toString() === socket.user._id.toString() && !room.isOfficial) {
                    return socket.emit('seat-error', 'أنت مضيف هذي الغرفة — ثابت دائماً على مقعد 1');
                }

                // ✅ ملاحظة: كلمة مرور الغرفة الخاصة تُتحقق منها فقط عند "الدخول للغرفة" (getRoomById)
                // — من وصل لهذي النقطة فهو أصلاً دخل الغرفة بنجاح، فلا داعي لتكرار الطلب عند الجلوس.

                // 1) حرّر كل مقعد يشغله هذا المستخدم فعلياً عبر كل الغرف (لا يمكن الجلوس بغرفتين
                //    بنفس الوقت) بقاعدة البيانات وحدها — وليس بذاكرة هذا الاتصال تحديداً
                const released = await VoiceRoom.releaseUserSeatEverywhere(socket.user._id) || [];
                released.forEach(r => {
                    io.to(`room-chat-${r.roomId}`).emit('user-left-seat', { roomId: r.roomId, seatNumber: r.seatNumber, userId: socket.user.id.toString() });
                });
                // ✅ ترحيل حالة الكتم: لو كان مكتوماً بمقعده القديم (أي غرفة كانت)، يبقى مكتوماً بالجديد
                const carryMuted = released.some(r => r.wasMuted);

                // 2) حاول حجز المقعد الجديد بنفس الغرفة الهدف — يفشل تلقائياً لو صار محجوزاً أو مقفلاً
                const updatedRoom = await VoiceRoom.findOneAndUpdate(
                    { _id: room._id, seats: { $elemMatch: { seatNumber: seatNum, user: null, isLocked: false } } },
                    {
                        $set: { 'seats.$.user': socket.user._id, 'seats.$.joinedAt': new Date(), 'seats.$.isMuted': carryMuted },
                        $pull: { handRaises: { user: socket.user._id } }, // ✅ صعد بنفسه — لا داعي تبقى يده مرفوعة بقائمة الانتظار
                        $currentDate: { lastActivityAt: true } // ✅ يغذّي ترتيب "الأكثر نشاطاً" بقائمة الغرف
                    },
                    { new: true }
                );

                if (!updatedRoom) {
                    socket.emit('seat-error', 'هذا المقعد محجوز بالفعل أو مقفل');
                    return;
                }

                // 🛡️ feat/fanclub-v2-ui: شارة نادي معجبين مضيف هذي الغرفة (null لمن ليس عضواً) —
                // لقطة واحدة حين يجلس هذا المستخدم بالذات، لا طلب منفصل لكل مشاهد
                let seatFanClub = null;
                if (room.host) {
                    const { getFanClubBadgeMap } = require('../controllers/fanClubController');
                    const badgeMap = await getFanClubBadgeMap(room.host, [socket.user.id.toString()]);
                    seatFanClub = badgeMap.get(socket.user.id.toString()) || null;
                }

                io.to(`room-chat-${targetRoomId}`).emit('hand-raise-removed', { roomId: targetRoomId, userId: socket.user.id.toString() });
                io.to(`room-chat-${targetRoomId}`).emit('user-joined-seat', {
                    roomId: targetRoomId,
                    seatNumber: seatNum,
                    userId: socket.user.id.toString(),
                    username: socket.user.username,
                    profileImage: socket.user.profileImage,
                    activeFrameClass: socket.user.activeFrameClass,
                    isMuted: carryMuted,
                    supportTotal: getRoomSupportTotal(targetRoomId, socket.user.id.toString()),
                    fanClub: seatFanClub
                });
            } catch (error) {
                console.error('[VOICE SEAT] Join seat error:', error);
                socket.emit('seat-error', 'حدث خطأ أثناء محاولة الجلوس');
            }
        }));

        socket.on('leave-voice-seat', () => withUserSeatLock(socket.user._id, async () => {
            try {
                const VoiceRoom = require('../models/VoiceRoom');

                // 🛡️ مضيف غرفته الخاصة (المباشرة) لا يقدر ينزل من مقعده — عليه إنهاء البث بدل ذلك
                // (host-end-broadcast)؛ هذا لا يشمل الغرفة الرسمية (host: null هناك أصلاً)
                const ownLiveRoom = await VoiceRoom.findOne({ host: socket.user._id, isOfficial: false, isLive: true, 'seats.user': socket.user._id });
                if (ownLiveRoom) {
                    return socket.emit('seat-error', 'أنت مضيف هذي الغرفة — أنهِ البث بدل النزول من المقعد');
                }

                const released = await VoiceRoom.releaseUserSeatEverywhere(socket.user._id) || [];
                released.forEach(r => {
                    io.to(`room-chat-${r.roomId}`).emit('user-left-seat', { roomId: r.roomId, seatNumber: r.seatNumber, userId: socket.user.id.toString() });
                });
            } catch (error) {
                console.error('[VOICE SEAT] Leave seat error:', error);
            }
        }));

        // =====================================================
        // ✅ إشارات WebRTC للصوت الحي بين الجالسين على المقاعد — السيرفر لا يلمس الوسائط
        // إطلاقاً، فقط يُوصّل رسائل التفاوض (SDP/ICE) بين طرفين. 🛡️ لا يُرسِل الإشارة إلا لو
        // الطرفان كلاهما فعلياً بنفس قناة دردشة الغرفة — يمنع استخدام هذا كقناة إشارات
        // تعسفية بين أي مستخدمين (لا علاقة لهما بأي غرفة مشتركة)
        // =====================================================
        function relayVoiceSignal(eventName, { roomId, toUserId, payload }) {
            if (!roomId || !toUserId || !payload) return;
            if (isVoiceSignalRateLimited(socket.user._id)) return;
            if (!isInRoomChannel(io, roomId, socket.user._id) || !isInRoomChannel(io, roomId, toUserId)) return;
            const targetSocketId = findRoomMemberSocketId(io, roomId, toUserId);
            if (!targetSocketId) return;
            io.to(targetSocketId).emit(eventName, { roomId, fromUserId: socket.user.id.toString(), payload });
        }

        socket.on('voice-webrtc-offer', ({ roomId, toUserId, sdp }) => {
            relayVoiceSignal('voice-webrtc-offer', { roomId, toUserId, payload: sdp });
        });
        socket.on('voice-webrtc-answer', ({ roomId, toUserId, sdp }) => {
            relayVoiceSignal('voice-webrtc-answer', { roomId, toUserId, payload: sdp });
        });
        socket.on('voice-webrtc-ice-candidate', ({ roomId, toUserId, candidate }) => {
            relayVoiceSignal('voice-webrtc-ice-candidate', { roomId, toUserId, payload: candidate });
        });

        socket.on('toggle-mute', async ({ isMuted }) => {
            try {
                const VoiceRoom = require('../models/VoiceRoom');
                // ✅ يبحث عن مقعد المستخدم فعلياً بقاعدة البيانات بأي غرفة (بدل الرسمية فقط سابقاً)
                const updatedRoom = await VoiceRoom.findOneAndUpdate(
                    { 'seats.user': socket.user._id },
                    { $set: { 'seats.$.isMuted': !!isMuted } },
                    { new: true }
                );
                if (!updatedRoom) return; // المستخدم غير قاعد على أي مقعد حالياً — لا شيء لتحديثه
                const roomId = updatedRoom.slug === 'main' ? 'main' : updatedRoom._id.toString();
                io.to(`room-chat-${roomId}`).emit('user-toggled-mute', { roomId, userId: socket.user.id.toString(), isMuted: !!isMuted });
            } catch (error) {
                console.error('[VOICE SEAT] Toggle mute error:', error);
            }
        });

        // =====================================================
        // ✅ صلاحيات المضيف/المسؤول المساعد داخل غرفته — كل عملية تتحقق من
        // canModerate() بالسيرفر أولاً (لا تكفي إخفاء الأزرار بالواجهة وحدها)
        // =====================================================
        socket.on('host-kick-seat', ({ roomId, seatNumber }) => withUserSeatLock(`host-${socket.user._id}`, async () => {
            try {
                const VoiceRoom = require('../models/VoiceRoom');
                const room = await VoiceRoom.resolveRoom(roomId);
                if (!room || !room.canModerate(socket.user._id)) {
                    return socket.emit('seat-error', 'لا تملك صلاحية الإدارة بهذي الغرفة');
                }
                const seat = room.seats.find(s => s.seatNumber === parseInt(seatNumber));
                if (!seat || !seat.user) return;
                // 🛡️ لا يمكن لأي مسؤول (حتى نفسه) طرد المضيف من مقعده — المضيف ينهي البث بدل ذلك
                if (room.host && seat.user.toString() === room.host.toString()) {
                    return socket.emit('seat-error', 'لا يمكن طرد مضيف الغرفة من مقعده');
                }
                // 🛡️ fix/bubble-frames-v2 (bug #3): نفس قاعدة host-kick-room أعلى الملف بالضبط —
                // كانت غائبة هنا تماماً (الفجوة المطلوب سدّها صراحة): مسؤول مساعد لا يقدر يُنزل
                // مسؤولاً آخر من مقعده، فقط المضيف يملك هذي الصلاحية عليهم
                const actorIsHost = room.host && room.host.toString() === socket.user._id.toString();
                const targetIsModerator = room.moderators.some(m => m.toString() === seat.user.toString());
                if (targetIsModerator && !actorIsHost) {
                    return socket.emit('seat-error', 'لا يمكن لمسؤول إنزال مسؤول آخر من مقعده');
                }
                const kickedUserId = seat.user.toString();

                // 🛡️ fix/bubble-frames-v2: تحديث ذرّي مشروط بأن المقعد لا يزال لنفس الشاغل
                // المقروء أعلاه بالضبط (لا updateOne غير مشروط سابقاً) — يمنع تضارباً حقيقياً
                // (مسؤولان يُنزلان نفس الشخص بآنٍ واحد تقريباً): الثاني لا يجد تطابقاً فلا يُعيد
                // بث user-left-seat/you-were-kicked لإزالة أنجزها الأول فعلاً
                const updated = await VoiceRoom.findOneAndUpdate(
                    { _id: room._id, 'seats.seatNumber': parseInt(seatNumber), 'seats.user': kickedUserId },
                    { $set: { 'seats.$.user': null, 'seats.$.joinedAt': null, 'seats.$.isMuted': false } }
                );
                if (!updated) return;

                io.to(`room-chat-${roomId}`).emit('user-left-seat', { roomId, seatNumber: parseInt(seatNumber), userId: kickedUserId });
                io.to(`user:${kickedUserId}`).emit('you-were-kicked', { roomId, userId: kickedUserId }); // ✅ إشعار خاص للمطرود نفسه فقط — لا داعي لوصوله لكل متصل بالمنصة
            } catch (error) {
                console.error('[HOST ACTION] Kick error:', error);
            }
        }));

        socket.on('host-mute-seat', async ({ roomId, seatNumber, isMuted }) => {
            try {
                const VoiceRoom = require('../models/VoiceRoom');
                const room = await VoiceRoom.resolveRoom(roomId);
                if (!room || !room.canModerate(socket.user._id)) {
                    return socket.emit('seat-error', 'لا تملك صلاحية الإدارة بهذي الغرفة');
                }
                const seat = room.seats.find(s => s.seatNumber === parseInt(seatNumber));
                if (!seat || !seat.user) return;

                await VoiceRoom.updateOne(
                    { _id: room._id, 'seats.seatNumber': parseInt(seatNumber) },
                    { $set: { 'seats.$.isMuted': !!isMuted } }
                );

                io.to(`room-chat-${roomId}`).emit('user-toggled-mute', { roomId, userId: seat.user.toString(), isMuted: !!isMuted });
            } catch (error) {
                console.error('[HOST ACTION] Mute error:', error);
            }
        });

        // ✅ desiredLock اختياري — لو أُرسل صراحة (true/false) يُفرَض بدل التبديل التلقائي حول
        // الحالة الحالية. تحتاجه قائمة إدارة الملف الشخصي بالغرفة لزر "إنزال وقفل المقعد"
        // الصريح: يجب أن يقفل دائماً بلا شرط، لا أن "يُبدّل" فيفتحه بالخطأ لو كان مقفولاً أصلاً
        socket.on('host-toggle-lock-seat', async ({ roomId, seatNumber, desiredLock }) => {
            try {
                const VoiceRoom = require('../models/VoiceRoom');
                const room = await VoiceRoom.resolveRoom(roomId);
                if (!room || !room.canModerate(socket.user._id)) {
                    return socket.emit('seat-error', 'لا تملك صلاحية الإدارة بهذي الغرفة');
                }
                const seat = room.seats.find(s => s.seatNumber === parseInt(seatNumber));
                if (!seat) return;
                // 🛡️ قفل مقعد المضيف نفسه يعني طرده منه ضمنياً — ممنوع، هو ينهي البث بدل ذلك
                if (room.host && seat.user && seat.user.toString() === room.host.toString()) {
                    return socket.emit('seat-error', 'لا يمكن قفل مقعد المضيف');
                }
                const newLockState = typeof desiredLock === 'boolean' ? desiredLock : !seat.isLocked;

                // ✅ لو المقعد مشغول وقفلناه، نطرد الجالس عليه أولاً (مقعد مقفل يجب أن يكون فاضياً)
                let kickedUserId = null;
                if (newLockState && seat.user) {
                    kickedUserId = seat.user.toString();
                    await VoiceRoom.updateOne(
                        { _id: room._id, 'seats.seatNumber': parseInt(seatNumber) },
                        { $set: { 'seats.$.user': null, 'seats.$.joinedAt': null, 'seats.$.isMuted': false, 'seats.$.isLocked': true } }
                    );
                } else {
                    await VoiceRoom.updateOne(
                        { _id: room._id, 'seats.seatNumber': parseInt(seatNumber) },
                        { $set: { 'seats.$.isLocked': newLockState } }
                    );
                }

                if (kickedUserId) {
                    io.to(`room-chat-${roomId}`).emit('user-left-seat', { roomId, seatNumber: parseInt(seatNumber), userId: kickedUserId });
                    io.to(`user:${kickedUserId}`).emit('you-were-kicked', { roomId, userId: kickedUserId });
                }
                io.to(`room-chat-${roomId}`).emit('seat-lock-changed', { roomId, seatNumber: parseInt(seatNumber), isLocked: newLockState });
            } catch (error) {
                console.error('[HOST ACTION] Lock toggle error:', error);
            }
        });

        // ✅ طرد من الغرفة بالكامل (وليس فقط من مقعد) — يُمنع من الدخول إطلاقاً حتى يُنهي
        // المضيف البث ويبدأ جلسة جديدة. يُستخدم من قائمة إدارة الملف الشخصي عندما يكون
        // الهدف "مشاهداً" غير جالس على أي مقعد (الجالسون لهم زرّا "إنزال"/"إنزال وقفل" بدلاً منه)
        socket.on('host-kick-room', async ({ roomId, targetUserId }) => {
            try {
                const VoiceRoom = require('../models/VoiceRoom');
                const room = await VoiceRoom.resolveRoom(roomId);
                if (!room || !room.canModerate(socket.user._id)) {
                    return socket.emit('seat-error', 'لا تملك صلاحية الإدارة بهذي الغرفة');
                }
                if (room.isOfficial) {
                    return socket.emit('seat-error', 'لا يمكن الطرد من الغرفة الرسمية');
                }
                if (room.host && targetUserId === room.host.toString()) {
                    return socket.emit('seat-error', 'لا يمكن طرد مضيف الغرفة');
                }
                // 🛡️ مسؤول مساعد لا يقدر يطرد مسؤولاً آخر — فقط المضيف يملك هذي الصلاحية عليهم
                const actorIsHost = room.host && room.host.toString() === socket.user._id.toString();
                const targetIsModerator = room.moderators.some(m => m.toString() === targetUserId);
                if (targetIsModerator && !actorIsHost) {
                    return socket.emit('seat-error', 'لا يمكن لمسؤول طرد مسؤول آخر');
                }

                await VoiceRoom.kickUserFromRoom(room._id, targetUserId);

                // 🐛 إصلاح: طلب صعود قديم لهذا الشخص (لو رفع يده قبل طرده) كان يبقى بقائمة
                // الانتظار رغم طرده — فيقدر المضيف "يوافق" عليه لاحقاً بالغلط فيُجلَس شخص
                // مطرود فعلياً بلا أي فحص (host-invite-to-seat أدناه يتحقق الآن من isUserKicked
                // أيضاً كحماية إضافية، لكن إزالته هنا فوراً أنظف: لا يبقى بالقائمة أصلاً)
                const hadHandRaise = room.handRaises.some(h => h.user.toString() === targetUserId);
                if (hadHandRaise) {
                    await VoiceRoom.updateOne({ _id: room._id }, { $pull: { handRaises: { user: targetUserId } } });
                    io.to(`room-chat-${roomId}`).emit('hand-raise-removed', { roomId, userId: targetUserId });
                }

                // ✅ لو كان جالساً فعلياً بلحظة الطرد (سباق توقيت نادر) حرّر مقعده أيضاً
                const seat = room.seats.find(s => s.user && s.user.toString() === targetUserId);
                if (seat) {
                    await VoiceRoom.updateOne(
                        { _id: room._id, 'seats.seatNumber': seat.seatNumber },
                        { $set: { 'seats.$.user': null, 'seats.$.joinedAt': null, 'seats.$.isMuted': false } }
                    );
                    io.to(`room-chat-${roomId}`).emit('user-left-seat', { roomId, seatNumber: seat.seatNumber, userId: targetUserId });
                }

                // ✅ نُخرجه فعلياً من قناة دردشة الغرفة (Socket.IO) حتى لا يبقى "مشاهداً" ظاهراً
                const targetSocketId = findRoomMemberSocketId(io, roomId, targetUserId);
                if (targetSocketId) {
                    io.sockets.sockets.get(targetSocketId)?.leave(`room-chat-${roomId}`);
                }
                io.to(`user:${targetUserId}`).emit('you-were-kicked-from-room', { roomId, userId: targetUserId });
                broadcastRoomViewerCount(io, roomId);
            } catch (error) {
                console.error('[HOST ACTION] Kick from room error:', error);
            }
        });

        // ✅ إلغاء طرد — يسمح للمضيف بمراجعة قائمة المطرودين بالإعدادات والتراجع عن طرد بالخطأ
        // بلا انتظار إنهاء البث بالكامل لإعادة فتحه من جديد
        socket.on('host-unkick-room', async ({ roomId, targetUserId }) => {
            try {
                const VoiceRoom = require('../models/VoiceRoom');
                const room = await VoiceRoom.resolveRoom(roomId);
                if (!room || !room.canModerate(socket.user._id)) {
                    return socket.emit('seat-error', 'لا تملك صلاحية الإدارة بهذي الغرفة');
                }
                await VoiceRoom.updateOne(
                    { _id: room._id },
                    { $pull: { kickedUsers: { user: targetUserId } } }
                );
                socket.emit('room-user-unkicked', { roomId, userId: targetUserId });
            } catch (error) {
                console.error('[HOST ACTION] Unkick error:', error);
            }
        });

        // ✅ تعيين/إلغاء مسؤول مساعد — المضيف فقط يملك هذي الصلاحية (وليس المسؤولون أنفسهم)
        socket.on('host-set-moderator', async ({ roomId, targetUserId, makeMod }) => {
            try {
                const mongoose = require('mongoose');
                const VoiceRoom = require('../models/VoiceRoom');
                if (!mongoose.Types.ObjectId.isValid(targetUserId)) return;

                const room = await VoiceRoom.resolveRoom(roomId);
                if (!room || !room.host || room.host.toString() !== socket.user._id.toString()) {
                    return socket.emit('seat-error', 'المضيف فقط يقدر يعيّن مسؤولين مساعدين');
                }

                if (makeMod) {
                    await VoiceRoom.updateOne({ _id: room._id }, { $addToSet: { moderators: targetUserId } });
                } else {
                    await VoiceRoom.updateOne({ _id: room._id }, { $pull: { moderators: targetUserId } });
                }

                const finalRoomId = room.slug === 'main' ? 'main' : room._id.toString();
                io.to(`room-chat-${finalRoomId}`).emit('moderator-status-changed', { roomId: finalRoomId, userId: targetUserId, isModerator: !!makeMod });
            } catch (error) {
                console.error('[HOST ACTION] Set moderator error:', error);
            }
        });

        // =====================================================
        // ✅ بدء/إنهاء البث — المضيف فقط (وليس المسؤولون المساعدون؛ هذا قرار مصيري للغرفة)
        // =====================================================
        // 🛡️ fix/back-everywhere-ended-room: ack اختياري (startMyBroadcastAndEnter بالعميل
        // يستخدم socket.timeout().emit مع callback) — العميل لا يحاول دخول الغرفة بعد بدء
        // البث إلا بعد تأكيد نجاحه هنا فعلياً، لا بافتراض متفائل قد يسبق اكتمال VoiceRoom.startBroadcast
        socket.on('host-start-broadcast', async ({ roomId }, ack) => {
            try {
                const room = await VoiceRoom.startBroadcast(roomId, socket.user._id);
                if (!room) { if (typeof ack === 'function') ack({ ok: false }); return; } // ✅ ليس مضيف هذي الغرفة، أو الغرفة الرسمية — تجاهل صامت وآمن
                // ✅ feat/live-hours-host-center: بداية جلسة بث جديدة فعلياً (استدعاء صريح فقط،
                // لا يتكرّر عند إعادة تحميل/استعادة اتصال — راجع تعليق VoiceRoom.startBroadcast)
                openLiveSession(room._id, socket.user._id).catch(error => console.error('[LIVE-HOURS] openLiveSession error:', error));
                io.to(`room-chat-${room._id}`).emit('user-joined-seat', {
                    roomId: room._id.toString(),
                    seatNumber: 1,
                    userId: socket.user.id.toString(),
                    username: socket.user.username,
                    profileImage: socket.user.profileImage,
                    activeFrameClass: socket.user.activeFrameClass,
                    isMuted: false,
                    supportTotal: getRoomSupportTotal(room._id.toString(), socket.user.id.toString())
                });
                io.to(`room-chat-${room._id}`).emit('room-broadcast-started', { roomId: room._id.toString() });
                // ✅ تظهر فوراً بقائمة تصفح الغرف عند كل من فتحها حالياً — بلا حاجة لتنقل/تحديث صفحة
                const roomPayload = {
                    id: room._id.toString(),
                    name: room.name,
                    description: room.description,
                    coverImage: room.coverImage,
                    host: { _id: socket.user.id.toString(), username: socket.user.username, profileImage: socket.user.profileImage },
                    category: room.category,
                    seatCount: room.seatCount,
                    isOfficial: false,
                    isPrivate: room.isPrivate,
                    roomCode: room.roomCode,
                    occupied: 1,
                    createdAt: room.createdAt
                };
                io.emit('room-went-live', { room: roomPayload });
                // ✅ لا تُنتظَر — إشعار المتابعين ثانوي، لا يجب أن يؤخّر لحظة "بدء البث" نفسها
                // (أخطاؤها مُلتقَطة بذاتها داخل الدالة نفسها بالفعل)
                notifyFollowersOfLiveChange(io, socket.user, true, roomPayload);
                if (typeof ack === 'function') ack({ ok: true });
            } catch (error) {
                console.error('[BROADCAST] Start error:', error);
                if (typeof ack === 'function') ack({ ok: false });
            }
        });

        socket.on('host-end-broadcast', async ({ roomId }) => {
            try {
                const room = await VoiceRoom.findOne({ _id: roomId, host: socket.user._id, isOfficial: false });
                if (!room) return socket.emit('seat-error', 'لست مضيف هذي الغرفة');
                // ✅ إنهاء صريح — VoiceRoom.endBroadcast الذرّي يُصفِّر hostDisconnectedAt ضمن
                // نفس التحديث، لا حاجة لأي إلغاء منفصل هنا بعد الآن
                await endRoomBroadcastForHost(io, socket.user);
            } catch (error) {
                console.error('[BROADCAST] Explicit end error:', error);
            }
        });

        // ✅ متابعة/إلغاء متابعة غرفة تحديداً — مستقل تماماً عن نظام الأصدقاء
        socket.on('follow-room', async ({ roomId }) => {
            try {
                const mongoose = require('mongoose');
                if (!mongoose.Types.ObjectId.isValid(roomId)) return;
                const room = await VoiceRoom.findOneAndUpdate(
                    { _id: roomId, isOfficial: false },
                    { $addToSet: { followers: socket.user._id } },
                    { new: true }
                );
                if (room) socket.emit('room-follow-updated', { roomId, isFollowing: true, followersCount: room.followers.length });
            } catch (error) {
                console.error('[FOLLOW ROOM] Follow error:', error);
            }
        });

        socket.on('unfollow-room', async ({ roomId }) => {
            try {
                const mongoose = require('mongoose');
                if (!mongoose.Types.ObjectId.isValid(roomId)) return;
                const room = await VoiceRoom.findOneAndUpdate(
                    { _id: roomId, isOfficial: false },
                    { $pull: { followers: socket.user._id } },
                    { new: true }
                );
                if (room) socket.emit('room-follow-updated', { roomId, isFollowing: false, followersCount: room.followers.length });
            } catch (error) {
                console.error('[FOLLOW ROOM] Unfollow error:', error);
            }
        });

        // =====================================================
        // ✅ رفع اليد — طلب الصعود للمايك (بديل صريح عن انتظار مقعد يفضى بالصدفة)
        // -----------------------------------------------------
        // قائمة الطلبات محفوظة بمستند الغرفة نفسها (وليس بالذاكرة) حتى يراها المضيف
        // مهما تأخر بالرد، ولو أعاد فتح الغرفة من جديد (عبر getRoomById).
        // =====================================================
        const MAX_HAND_RAISES = 30; // 🛡️ سقف يمنع إغراق قائمة الانتظار بطلبات وهمية

        socket.on('raise-hand', async ({ roomId }) => withUserSeatLock(`hand-${socket.user._id}`, async () => {
            try {
                const VoiceRoom = require('../models/VoiceRoom');
                const room = await VoiceRoom.resolveRoom(roomId);
                if (!room) return;
                if (!room.isOfficial && room.isUserKicked(socket.user._id)) return; // 🛡️ مطرود من الغرفة — لا يقدر حتى يطلب الصعود

                // ✅ لا فائدة من رفع يد وأنت أصلاً قاعد على مقعد بنفس الغرفة
                const alreadySeated = room.seats.some(s => s.user && s.user.toString() === socket.user._id.toString());
                if (alreadySeated) return;

                const alreadyRaised = room.handRaises.some(h => h.user.toString() === socket.user._id.toString());
                if (alreadyRaised) return;
                if (room.handRaises.length >= MAX_HAND_RAISES) {
                    return socket.emit('seat-error', 'قائمة طلبات الصعود ممتلئة حالياً، حاول لاحقاً');
                }

                await VoiceRoom.updateOne(
                    { _id: room._id },
                    { $push: { handRaises: { user: socket.user._id, requestedAt: new Date() } } }
                );

                const finalRoomId = room.slug === 'main' ? 'main' : room._id.toString();
                io.to(`room-chat-${finalRoomId}`).emit('hand-raise-added', {
                    roomId: finalRoomId,
                    userId: socket.user.id.toString(),
                    username: socket.user.username,
                    profileImage: socket.user.profileImage,
                    activeFrameClass: socket.user.activeFrameClass || '',
                    requestedAt: new Date()
                });
            } catch (error) {
                console.error('[HAND RAISE] Raise error:', error);
            }
        }));

        socket.on('lower-hand', ({ roomId }) => withUserSeatLock(`hand-${socket.user._id}`, async () => {
            try {
                const VoiceRoom = require('../models/VoiceRoom');
                const room = await VoiceRoom.resolveRoom(roomId);
                if (!room) return;

                await VoiceRoom.updateOne({ _id: room._id }, { $pull: { handRaises: { user: socket.user._id } } });

                const finalRoomId = room.slug === 'main' ? 'main' : room._id.toString();
                io.to(`room-chat-${finalRoomId}`).emit('hand-raise-removed', { roomId: finalRoomId, userId: socket.user.id.toString() });
            } catch (error) {
                console.error('[HAND RAISE] Lower error:', error);
            }
        }));

        // ✅ المضيف/المسؤول يدعو شخصاً (صاحب طلب مرفوع، أو أي حاضر بالغرفة) لمقعد محدد — لا
        // يُجلَس فوراً كما سابقاً، بل تُرسَل له دعوة ينتظر قبوله/رفضه صراحة عليها أولاً
        // 🛡️ يقفل بنفس مفتاح مقعد المستهدَف (وليس مفتاح رفع يده) عمداً — هذا يمنع تضارباً حقيقياً
        // مع أي join-voice-seat/leave-voice-seat يصدر منه أو من قِبله بنفس اللحظة (يعدّل نفس صف المقاعد)
        socket.on('host-invite-to-seat', ({ roomId, targetUserId, seatNumber }) => withUserSeatLock(targetUserId, async () => {
            try {
                const mongoose = require('mongoose');
                const VoiceRoom = require('../models/VoiceRoom');
                if (!mongoose.Types.ObjectId.isValid(targetUserId)) return;

                const room = await VoiceRoom.resolveRoom(roomId);
                if (!room || !room.canModerate(socket.user._id)) {
                    return socket.emit('seat-error', 'لا تملك صلاحية الإدارة بهذي الغرفة');
                }
                // 🛡️ حماية من سباق: طلب صعود قديم لشخص طُرد لاحقاً من الغرفة (kickUserFromRoom
                // يُفرّغ handRaises فور الطرد فعلياً، لكن هذا فحص دفاعي إضافي هنا مباشرة قبل
                // أي إجلاس فعلي — يمنع إجلاس مطرود حتى لو نجا طلبه من التنظيف لأي سبب)
                if (!room.isOfficial && room.isUserKicked(targetUserId)) {
                    return socket.emit('seat-error', 'هذا المستخدم مطرود من الغرفة، لا يمكن إجلاسه');
                }

                const seatNum = parseInt(seatNumber);
                const seat = room.seats.find(s => s.seatNumber === seatNum);
                if (!seat) return;
                if (seat.user) return socket.emit('seat-error', 'هذا المقعد مشغول بالفعل');
                if (seat.isLocked) return socket.emit('seat-error', 'هذا المقعد مقفل حالياً');
                const isAdminSeat = seatNum <= room.adminSeatCount;

                const targetUser = await User.findById(targetUserId).select('isAdmin username profileImage activeFrameClass socketId');
                if (!targetUser) return;
                if (isAdminSeat && !targetUser.isAdmin) {
                    return socket.emit('seat-error', 'هذا المقعد محجوز للإدارة فقط');
                }
                if (!targetUser.socketId) {
                    return socket.emit('seat-error', 'هذا المستخدم غير متصل حالياً');
                }

                const finalRoomId = room.slug === 'main' ? 'main' : room._id.toString();

                // ✅ لو هذا الشخص رافع يده أصلاً (طلب الصعود بنفسه)، فموافقة المضيف هنا هي
                // "قبول طلبه" لا "دعوة جديدة" — طلبه هو نفسه القبول، فيُجلَس مباشرة بلا أي
                // نافذة قبول/رفض إضافية له (كانت تُحس غريبة: هو من طلب أصلاً!). آلية القبول/الرفض
                // الصريحة تبقى فقط للدعوة التي يبدأها المضيف بنفسه لشخص لم يطلب شيئاً
                const isApprovingRaisedHand = room.handRaises.some(h => h.user.toString() === targetUserId);
                if (isApprovingRaisedHand) {
                    await VoiceRoom.releaseUserSeatEverywhere(targetUserId);
                    const updatedRoom = await VoiceRoom.findOneAndUpdate(
                        { _id: room._id, seats: { $elemMatch: { seatNumber: seatNum, user: null, isLocked: false } } },
                        {
                            $set: { 'seats.$.user': targetUserId, 'seats.$.joinedAt': new Date(), 'seats.$.isMuted': false },
                            $pull: { handRaises: { user: targetUserId } },
                            $currentDate: { lastActivityAt: true }
                        },
                        { new: true }
                    );
                    if (!updatedRoom) {
                        return socket.emit('seat-error', 'هذا المقعد محجوز بالفعل أو مقفل');
                    }
                    io.to(`room-chat-${finalRoomId}`).emit('user-joined-seat', {
                        roomId: finalRoomId,
                        seatNumber: seatNum,
                        userId: targetUserId,
                        username: targetUser.username,
                        profileImage: targetUser.profileImage,
                        activeFrameClass: targetUser.activeFrameClass,
                        isMuted: false,
                        supportTotal: getRoomSupportTotal(finalRoomId, targetUserId)
                    });
                    io.to(`room-chat-${finalRoomId}`).emit('hand-raise-removed', { roomId: finalRoomId, userId: targetUserId });
                    io.to(targetUser.socketId).emit('you-were-invited-up', { roomId: finalRoomId, seatNumber: seatNum });
                    return;
                }

                const cooldownKey = `${finalRoomId}:${targetUserId}`;

                // 🛡️ تهدئة 26 ثانية بعد رفض صريح لنفس الشخص — يمنع إزعاجه بدعوة متكررة فوراً
                const lastDecline = seatInviteDeclineCooldown.get(cooldownKey);
                if (lastDecline) {
                    const remainingMs = SEAT_INVITE_COOLDOWN_MS - (Date.now() - lastDecline);
                    if (remainingMs > 0) {
                        return socket.emit('seat-error', `انتظر ${Math.ceil(remainingMs / 1000)} ثانية قبل إعادة دعوة هذا الشخص`);
                    }
                    seatInviteDeclineCooldown.delete(cooldownKey);
                }

                pendingSeatInvites.set(cooldownKey, {
                    seatNumber: seatNum,
                    hostSocketId: socket.id, // ✅ مسار سريع فقط — قد يصبح قديماً لو أعاد المضيف الاتصال قبل رد المدعو
                    hostUserId: socket.user.id.toString(), // ✅ مصدر الحقيقة الفعلي — يُعاد تحليله لسوكيت حيّ عند الرد
                    expiresAt: Date.now() + SEAT_INVITE_TTL_MS
                });

                io.to(targetUser.socketId).emit('seat-invite-received', {
                    roomId: finalRoomId,
                    roomName: room.name,
                    seatNumber: seatNum,
                    fromUserId: socket.user.id.toString(),
                    fromUsername: socket.user.username,
                    fromProfileImage: socket.user.profileImage,
                    fromActiveFrameClass: socket.user.activeFrameClass || '',
                    expiresInMs: SEAT_INVITE_TTL_MS
                });
            } catch (error) {
                console.error('[HAND RAISE] Invite error:', error);
            }
        }));

        // ✅ المدعو يرد على دعوة المقعد صراحة — القبول وحده يُجلسه فعلياً (بنفس ذرية join-voice-seat)
        socket.on('seat-invite-respond', ({ roomId, accept }) => withUserSeatLock(socket.user._id, async () => {
            try {
                const VoiceRoom = require('../models/VoiceRoom');
                const room = await VoiceRoom.resolveRoom(roomId);
                if (!room) return;
                // 🛡️ مستخدم طُرد من الغرفة بين إرسال الدعوة وردّه عليها — يُمنع من الإجلاس رغم دعوته السابقة
                if (!room.isOfficial && room.isUserKicked(socket.user._id)) {
                    return socket.emit('seat-error', 'لم تعد جزءاً من هذي الغرفة');
                }

                const finalRoomId = room.slug === 'main' ? 'main' : room._id.toString();
                const key = `${finalRoomId}:${socket.user.id.toString()}`;
                const invite = pendingSeatInvites.get(key);
                pendingSeatInvites.delete(key);
                if (!invite || Date.now() > invite.expiresAt) {
                    return socket.emit('seat-error', 'انتهت صلاحية الدعوة');
                }

                if (!accept) {
                    seatInviteDeclineCooldown.set(key, Date.now());
                    // 🛡️ إصلاح: لو أعاد المضيف الاتصال (سوكيت جديد) بين إرسال الدعوة ورفضها، invite.hostSocketId
                    // يصبح معرّف سوكيت ميت فيضيع الإشعار صامتاً — نُعيد تحليل سوكيته الحيّ الحالي من قاعدة
                    // البيانات أولاً (يُحدَّث عند كل اتصال)، ونستخدم hostSocketId المحفوظ فقط كاحتياط أخير
                    let hostTargetSocketId = invite.hostSocketId;
                    if (invite.hostUserId) {
                        const liveHost = await User.findById(invite.hostUserId).select('socketId').lean();
                        if (liveHost?.socketId) hostTargetSocketId = liveHost.socketId;
                    }
                    if (hostTargetSocketId) {
                        io.to(hostTargetSocketId).emit('seat-invite-declined', {
                            roomId: finalRoomId,
                            targetUsername: socket.user.username,
                            cooldownSeconds: Math.round(SEAT_INVITE_COOLDOWN_MS / 1000)
                        });
                    }
                    return;
                }

                await VoiceRoom.releaseUserSeatEverywhere(socket.user._id);
                const updatedRoom = await VoiceRoom.findOneAndUpdate(
                    { _id: room._id, seats: { $elemMatch: { seatNumber: invite.seatNumber, user: null, isLocked: false } } },
                    {
                        $set: { 'seats.$.user': socket.user._id, 'seats.$.joinedAt': new Date(), 'seats.$.isMuted': false },
                        $pull: { handRaises: { user: socket.user._id } },
                        $currentDate: { lastActivityAt: true }
                    },
                    { new: true }
                );

                if (!updatedRoom) {
                    return socket.emit('seat-error', 'هذا المقعد لم يعد متاحاً — شغله أحد قبلك');
                }

                io.to(`room-chat-${finalRoomId}`).emit('user-joined-seat', {
                    roomId: finalRoomId,
                    seatNumber: invite.seatNumber,
                    userId: socket.user.id.toString(),
                    username: socket.user.username,
                    profileImage: socket.user.profileImage,
                    activeFrameClass: socket.user.activeFrameClass,
                    isMuted: false,
                    supportTotal: getRoomSupportTotal(finalRoomId, socket.user.id.toString())
                });
                io.to(`room-chat-${finalRoomId}`).emit('hand-raise-removed', { roomId: finalRoomId, userId: socket.user.id.toString() });
            } catch (error) {
                console.error('[SEAT INVITE] Respond error:', error);
            }
        }));

        // ✅ المضيف/المسؤول يرفض طلباً مرفوعاً دون دعوته لمقعد
        socket.on('host-dismiss-hand', async ({ roomId, targetUserId }) => {
            try {
                const VoiceRoom = require('../models/VoiceRoom');
                const room = await VoiceRoom.resolveRoom(roomId);
                if (!room || !room.canModerate(socket.user._id)) {
                    return socket.emit('seat-error', 'لا تملك صلاحية الإدارة بهذي الغرفة');
                }

                await VoiceRoom.updateOne({ _id: room._id }, { $pull: { handRaises: { user: targetUserId } } });

                const finalRoomId = room.slug === 'main' ? 'main' : room._id.toString();
                io.to(`room-chat-${finalRoomId}`).emit('hand-raise-removed', { roomId: finalRoomId, userId: targetUserId });

                const targetUser = await User.findById(targetUserId).select('socketId');
                if (targetUser?.socketId) {
                    io.to(targetUser.socketId).emit('hand-raise-dismissed', { roomId: finalRoomId });
                }
            } catch (error) {
                console.error('[HAND RAISE] Dismiss error:', error);
            }
        });

        // =====================================================
        // ✅ معارك PK بين غرفتين — المضيف فقط يبدأ التحدي أو يرد عليه (وليس المسؤولون المساعدون)
        // =====================================================
        socket.on('pk-challenge-room', async ({ roomId, targetRoomId, durationSeconds }) => {
            try {
                if (!roomId || !targetRoomId || roomId === targetRoomId) return;
                const duration = RoomBattle.DURATION_PRESETS_SECONDS.includes(parseInt(durationSeconds))
                    ? parseInt(durationSeconds) : RoomBattle.DURATION_PRESETS_SECONDS[0];

                const [myRoom, targetRoom] = await Promise.all([
                    VoiceRoom.findOne({ _id: roomId, status: 'active' }),
                    VoiceRoom.findOne({ _id: targetRoomId, status: 'active' }).populate('host', 'username socketId').populate('moderators', 'socketId')
                ]);

                // ✅ طلب صريح هذي الجولة: المضيف أو أحد المسؤولين (لا المضيف فقط كسابقاً)
                if (!myRoom || !isRoomHostOrModerator(myRoom, socket.user._id)) {
                    return socket.emit('seat-error', 'المضيف أو أحد المسؤولين فقط يقدر يبدأ معركة PK');
                }
                if (!targetRoom || !targetRoom.host) {
                    return socket.emit('seat-error', 'الغرفة المستهدفة غير متاحة للتحدي');
                }
                if (myRoom.isOfficial || targetRoom.isOfficial) {
                    return socket.emit('seat-error', 'لا يمكن تحدي الغرفة الرسمية');
                }
                if (!targetRoom.isLive) {
                    return socket.emit('seat-error', 'هذي الغرفة ما إلها بث مباشر حالياً');
                }

                const [openForMine, openForTarget] = await Promise.all([
                    RoomBattle.findOpenForRoom(myRoom._id),
                    RoomBattle.findOpenForRoom(targetRoom._id)
                ]);
                if (openForMine) return socket.emit('seat-error', 'غرفتك بمعركة PK قائمة بالفعل');
                if (openForTarget) return socket.emit('seat-error', 'هذي الغرفة بمعركة PK قائمة بالفعل');

                const battle = await RoomBattle.create({
                    roomA: myRoom._id,
                    roomB: targetRoom._id,
                    challengedBy: socket.user._id,
                    durationSeconds: duration,
                    status: 'pending'
                });

                const timer = setTimeout(() => expirePendingChallenge(io, battle._id), RoomBattle.CHALLENGE_EXPIRY_SECONDS * 1000);
                pendingChallengeTimers.set(battle._id.toString(), timer);

                // ✅ مهلة صلاحية حقيقية مُشتقّة من وقت إنشاء المستند فعلياً (createdAt) — لا مدة
                // تقديرية منفصلة قد تنحرف عن مؤقّت expirePendingChallenge أعلاه (طلب صريح: expiresAt حقيقي)
                const expiresAt = new Date(battle.createdAt.getTime() + RoomBattle.CHALLENGE_EXPIRY_SECONDS * 1000);
                const enrichment = await buildPkInviteEnrichment(io, myRoom, targetRoom);

                socket.emit('pk-challenge-sent', buildPkInviteViewPayload(battle, expiresAt, enrichment, myRoom, targetRoom, 'A'));

                const recipientPayload = buildPkInviteViewPayload(battle, expiresAt, enrichment, myRoom, targetRoom, 'B');
                const staffSocketIds = [targetRoom.host?.socketId, ...targetRoom.moderators.map(m => m.socketId)].filter(Boolean);
                staffSocketIds.forEach(sid => io.to(sid).emit('pk-challenge-received', recipientPayload));
            } catch (error) {
                console.error('[PK BATTLE] Challenge error:', error);
            }
        });

        socket.on('pk-challenge-response', async ({ battleId, accept }) => {
            try {
                const battle = await RoomBattle.findOne({ _id: battleId, status: 'pending' });
                if (!battle) return;

                // 🛡️ الرد لا يصح إلا من مضيف الغرفة المتحدّاة (roomB) أو أحد مسؤوليها (طلب صريح)
                const roomB = await VoiceRoom.findById(battle.roomB).select('host moderators');
                if (!isRoomHostOrModerator(roomB, socket.user._id)) {
                    return socket.emit('seat-error', 'ليس لديك تحدٍ بانتظار ردك');
                }

                if (!accept) {
                    // 🛡️ ادّعاء ذرّي (status:'pending'→'declined') — لو ردّ مشرف آخر بالتزامن تماماً
                    // (قبولاً أو رفضاً) أو انتهت المهلة للتو، null يعني حُسم الأمر فعلاً فلا نُكرِّر البثّ
                    const claimed = await RoomBattle.findOneAndUpdate(
                        { _id: battleId, status: 'pending' },
                        { $set: { status: 'declined' } },
                        { new: true }
                    );
                    if (!claimed) return;
                    clearBattleTimer(pendingChallengeTimers, claimed._id);
                    await emitToBothRooms(io, claimed.roomA, claimed.roomB, 'pk-challenge-closed', { battleId: claimed._id.toString(), reason: 'declined' });
                    return;
                }

                const activated = await activateBattle(io, battle); // ✅ ادّعاء ذرّي داخلي (راجع تعليق الدالة)
                if (activated) clearBattleTimer(pendingChallengeTimers, activated._id);
            } catch (error) {
                console.error('[PK BATTLE] Response error:', error);
            }
        });

        // ✅ إلغاء تحدٍ معلّق — المضيف أو أحد مسؤولي الغرفة المُرسِلة (roomA)، لا شرط "نفس من
        // أرسله حرفياً" بعد الآن (طلب صريح: نفس معيار الصلاحية الموحَّد لكل عمليات دعوة PK)
        socket.on('pk-cancel-challenge', async ({ battleId }) => {
            try {
                const battle = await RoomBattle.findOne({ _id: battleId, status: 'pending' });
                if (!battle) return;
                const roomA = await VoiceRoom.findById(battle.roomA).select('host moderators');
                if (!isRoomHostOrModerator(roomA, socket.user._id)) return;

                const claimed = await RoomBattle.findOneAndUpdate(
                    { _id: battleId, status: 'pending' },
                    { $set: { status: 'cancelled' } },
                    { new: true }
                );
                if (!claimed) return;
                clearBattleTimer(pendingChallengeTimers, claimed._id);
                await emitToBothRooms(io, claimed.roomA, claimed.roomB, 'pk-challenge-closed', { battleId: claimed._id.toString(), reason: 'cancelled' });
            } catch (error) {
                console.error('[PK BATTLE] Cancel error:', error);
            }
        });

        // =====================================================
        // ✅ متجر أدوات المعركة (قفاز/ضباب) — أي حاضر بأحد الغرفتين المتنافستين (ليس المضيف
        // فقط، تماماً كإرسال أي هدية عادية بالغرفة) يقدر يشتري. السعر/المدة من RoomBattle.BATTLE_ITEMS
        // حصراً (لا ثقة بأي سعر/مدة قادمة من العميل) — "آخر رمية لم تنتهِ مدتها لنفس المستخدم"
        // شرط ضمن فلتر التحديث الذرّي نفسه (findOneAndUpdate + $not/$elemMatch) فيستحيل تجاوزه
        // حتى بضغطتين متزامنتين تماماً من نفس المستخدم
        // =====================================================
        socket.on('pk-item-throw', async ({ battleId, roomId, item, targetUserId }) => {
            try {
                const mongoose = require('mongoose');
                const config = RoomBattle.BATTLE_ITEMS[item];
                if (!config || !battleId || !roomId || !mongoose.Types.ObjectId.isValid(roomId)) {
                    return socket.emit('pk-item-error', { message: 'أداة غير صالحة' });
                }
                if (item === 'glove') {
                    if (!targetUserId || !mongoose.Types.ObjectId.isValid(targetUserId) || targetUserId === socket.user._id.toString()) {
                        return socket.emit('pk-item-error', { message: 'اختر مستلماً للقفاز' });
                    }
                    const targetExists = await User.exists({ _id: targetUserId, isBot: { $ne: true } });
                    if (!targetExists) {
                        return socket.emit('pk-item-error', { message: 'المستلم غير متاح' });
                    }
                }
                // 🛡️ يجب أن يكون المستخدم حاضراً فعلياً بدردشة الغرفة المرسَلة — لا ثقة بمجرد روايته
                if (!socket.rooms.has(`room-chat-${roomId}`)) {
                    return socket.emit('pk-item-error', { message: 'يجب أن تكون داخل الغرفة لرمي الأداة' });
                }

                // ✅ roomA/roomB ثابتان مدى عمر المستند (لا يتغيّران بعد الإنشاء) — قراءتهما هنا
                // أولاً لا تفتح أي سباق حقيقي، فقط لتحديد الصفّ قبل إدراج الرمية بالتحديث الذرّي أدناه
                const battlePeek = await RoomBattle.findOne({ _id: battleId, status: 'active', $or: [{ roomA: roomId }, { roomB: roomId }] }).select('roomA roomB');
                if (!battlePeek) {
                    return socket.emit('pk-item-error', { message: 'لا توجد معركة نشطة بهذي الغرفة' });
                }
                const side = battlePeek.roomA.toString() === roomId.toString() ? 'A' : 'B';

                const now = new Date();
                const expiresAt = new Date(now.getTime() + config.durationSeconds * 1000);

                // ✅ دفتر الأستاذ (feat/wallet-ledger-v1): حجز الرمية (ذرّي، شرط منع إعادة الرمي)
                // + الخصم/الإيداع عبر walletService معاً بمعاملة Mongo واحدة — لا حاجة بعد الآن
                // لتراجع تعويضي يدوي ($pull) لو فشل الخصم، المعاملة بأكملها تتراجع تلقائياً
                const linked = item === 'glove' ? await linkageService.areLinked(socket.user._id, targetUserId) : false;
                const session = await mongoose.startSession();
                let updatedBattle = null;
                let buyer = null;
                let target = null;
                let txError = null;
                try {
                    await session.withTransaction(async () => {
                        updatedBattle = await RoomBattle.findOneAndUpdate(
                            {
                                _id: battleId,
                                status: 'active',
                                effects: { $not: { $elemMatch: { user: socket.user._id, expiresAt: { $gt: now } } } }
                            },
                            {
                                $push: {
                                    effects: { type: item, side, user: socket.user._id, username: socket.user.username, startedAt: now, expiresAt }
                                }
                            },
                            { new: true, session }
                        );
                        if (!updatedBattle) {
                            throw Object.assign(new Error('انتظر حتى تنتهي مهلة آخر أداة رميتها'), { code: 'THROTTLED' });
                        }

                        const idemBase = new mongoose.Types.ObjectId();
                        try {
                            if (item === 'glove') {
                                // ✅ "مثل الهدية حرفياً" (طلب صريح): بونص أولاً، تقسيم beans_w/beans_p
                                // حسب مصدر التمويل، beans_p كاملة لو الحسابان مرتبطان — نفس منطق الهدية تماماً
                                const entries = await buildGiftWalletEntries({
                                    senderId: socket.user._id, receiverIds: [targetUserId], totalCost: config.price,
                                    session, idemBase, linkedFlags: [linked]
                                });
                                await walletService.post(entries, session);
                            } else {
                                const { fromBonus, fromLucky, fromPaid } = await walletService.computeCoinSpendSplit(socket.user._id, config.price, session);
                                const entries = [];
                                if (fromBonus > 0) entries.push({ user: socket.user._id, wallet: 'coins_bonus', delta: -fromBonus, type: 'purchase', refType: 'RoomBattle', refId: idemBase, idempotencyKey: `${idemBase}:bonus` });
                                if (fromLucky > 0) entries.push({ user: socket.user._id, wallet: 'coins_lucky', delta: -fromLucky, type: 'purchase', refType: 'RoomBattle', refId: idemBase, idempotencyKey: `${idemBase}:lucky` });
                                if (fromPaid > 0) entries.push({ user: socket.user._id, wallet: 'coins_paid', delta: -fromPaid, type: 'purchase', refType: 'RoomBattle', refId: idemBase, idempotencyKey: `${idemBase}:paid` });
                                await walletService.post(entries, session);
                            }
                        } catch (err) {
                            if (err.code === 'INSUFFICIENT_FUNDS' || err.code === 'INSUFFICIENT') {
                                throw Object.assign(new Error('رصيد الكوينز غير كافٍ'), { code: 'INSUFFICIENT' });
                            }
                            throw err;
                        }

                        buyer = await User.findById(socket.user._id).select('coins balance socketId').session(session);
                        if (item === 'glove') {
                            target = await User.findById(targetUserId).select('username profileImage socketId coins balance').session(session);
                        }
                    });
                } catch (e) {
                    txError = e;
                } finally {
                    await session.endSession();
                }

                if (txError) {
                    if (txError.code === 'THROTTLED' || txError.code === 'INSUFFICIENT') {
                        return socket.emit('pk-item-error', { message: txError.message });
                    }
                    console.error('[PK BATTLE] Item throw error:', txError);
                    return socket.emit('pk-item-error', { message: 'حدث خطأ، حاول مجدداً' });
                }

                if (buyer.socketId) io.to(buyer.socketId).emit('balanceUpdate', { newBalance: buyer.balance, newCoins: buyer.coins });

                if (item === 'glove') {
                    // ✅ "مثل الهدية حرفياً" (طلب صريح) — يستلم المستلم قيمتها الحقيقية كاملة (كوينز
                    // + نقاط دعم الغرفة)، وتُضاف لـ"الشريط" عبر نفس خطّاف الهدية الحقيقي الذي يُطبّق
                    // المضاعفة تلقائياً بما أن تأثير القفاز الآن فعّال لصفّه (سُجِّل أعلاه قبل هذا الاستدعاء تحديداً)
                    if (target?.socketId) io.to(target.socketId).emit('balanceUpdate', { newBalance: target.balance, newCoins: target.coins });
                    try { await applyGiftToRoomSupport(io, roomId, config.price, buyer); } catch (e) { console.error('[PK ITEM] support error:', e); }
                    try { await applyGiftToActiveBattle(io, roomId, config.price, buyer); } catch (e) { console.error('[PK ITEM] battle score error:', e); }
                } else {
                    // ✅ ضباب: لا مستلم له — فقط يُفعِّل تعتيم رقم صفّه عن الجمهور المنافس؛ يكفي إعادة
                    // بثّ لقطة النقاط الحالية (ستُعتِّم تلقائياً الآن لأن التأثير الفعّال موجود بالمستند)
                    schedulePkScoreEmit(io, updatedBattle);
                }

                const activatedPayload = {
                    battleId: updatedBattle._id.toString(),
                    roomA: updatedBattle.roomA.toString(),
                    roomB: updatedBattle.roomB.toString(),
                    item, side,
                    thrownBy: { id: socket.user._id.toString(), username: socket.user.username },
                    startedAt: now,
                    expiresAt
                };
                await emitToBothRooms(io, updatedBattle.roomA, updatedBattle.roomB, 'pk-battle-item-activated', activatedPayload);
            } catch (error) {
                console.error('[PK BATTLE] Item throw error:', error);
                socket.emit('pk-item-error', { message: 'حدث خطأ، حاول مجدداً' });
            }
        });

        // =====================================================
        // ✅ تحدٍ بين أعضاء داخل نفس الغرفة — المضيف أو أحد المسؤولين ينشئه (1 ضد 1 / 2 ضد 2 /
        // 3 ضد 3)، يوزّع فريقين متساويين، عقاب اختياري من قائمة ثابتة، ولا يبدأ إلا بموافقة
        // الجميع صراحة
        // =====================================================
        socket.on('create-seat-challenge', async ({ roomId, mode, participants, durationSeconds, punishmentKey }) => {
            try {
                const normalizedMode = parseInt(mode, 10);
                if (!roomId || !SeatChallenge.MODES.includes(normalizedMode)) {
                    return socket.emit('seat-error', 'اختر نظام التحدي: 1 ضد 1 أو 2 ضد 2 أو 3 ضد 3');
                }
                if (!Array.isArray(participants) || participants.length !== normalizedMode * 2) {
                    return socket.emit('seat-error', 'عدد المشاركين لا يطابق النظام المختار');
                }
                const duration = SeatChallenge.DURATION_PRESETS_SECONDS.includes(parseInt(durationSeconds))
                    ? parseInt(durationSeconds) : SeatChallenge.DURATION_PRESETS_SECONDS[0];
                // 🛡️ مفتاح العقاب فقط (لا نص حر) — أي قيمة غير موجودة بالقائمة الثابتة تُرفَض
                // صراحة بدل تجاهلها بصمت، فلا يمرّ عميل مُعدَّل بمفتاح وهمي دون تنبيه
                const safePunishmentKey = punishmentKey || 'none';
                if (!Object.prototype.hasOwnProperty.call(SeatChallenge.PUNISHMENTS, safePunishmentKey)) {
                    return socket.emit('seat-error', 'عقاب غير صالح');
                }

                const room = await VoiceRoom.resolveRoom(roomId);
                if (!room || !room.canModerate(socket.user._id)) {
                    return socket.emit('seat-error', 'لا تملك صلاحية إنشاء تحدٍ بهذي الغرفة');
                }
                if (room.isOfficial) {
                    return socket.emit('seat-error', 'لا يمكن إنشاء تحدٍ بالغرفة الرسمية');
                }

                const open = await SeatChallenge.findOpenForRoom(room._id);
                if (open) return socket.emit('seat-error', 'يوجد تحدٍ قائم بالفعل بهذي الغرفة');

                // 🛡️ كل مشارك مُقترَح يجب أن يكون جالساً فعلياً على مقعد بهذي الغرفة الآن — لا
                // نثق بأي شيء قادم من العميل بخصوص هوية/مقعد المشاركين، فقط نتحقق من مصدر
                // الحقيقة (نسخة الغرفة بقاعدة البيانات) قبل إنشاء أي تحدٍ فعلي
                const myId = socket.user._id.toString();
                const teamCounts = { A: 0, B: 0 };
                const seenUserIds = new Set();
                const finalParticipants = [];
                for (const p of participants) {
                    if (!p || typeof p.userId !== 'string' || !['A', 'B'].includes(p.team)) {
                        return socket.emit('seat-error', 'بيانات مشارك غير صالحة');
                    }
                    if (seenUserIds.has(p.userId)) {
                        return socket.emit('seat-error', 'لا يمكن اختيار نفس الشخص مرتين');
                    }
                    seenUserIds.add(p.userId);
                    const seat = room.seats.find(s => s.user && s.user.toString() === p.userId);
                    if (!seat) {
                        return socket.emit('seat-error', 'أحد المختارين لم يعد جالساً على مقعد');
                    }
                    teamCounts[p.team]++;
                    finalParticipants.push({ user: p.userId, seatNumber: seat.seatNumber, team: p.team, accepted: p.userId === myId });
                }
                if (teamCounts.A !== normalizedMode || teamCounts.B !== normalizedMode) {
                    return socket.emit('seat-error', 'يجب أن يتساوى عدد أفراد الفريقين');
                }

                const challenge = await SeatChallenge.create({
                    room: room._id,
                    createdBy: socket.user._id,
                    mode: normalizedMode,
                    participants: finalParticipants,
                    durationSeconds: duration,
                    punishmentKey: safePunishmentKey,
                    status: 'pending',
                    expiresAt: new Date(Date.now() + SeatChallenge.CHALLENGE_EXPIRY_SECONDS * 1000)
                });
                await challenge.populate('participants.user', 'username profileImage activeFrameClass');

                const timer = setTimeout(() => expirePendingSeatChallenge(io, challenge._id), SeatChallenge.CHALLENGE_EXPIRY_SECONDS * 1000);
                pendingSeatChallengeTimers.set(challenge._id.toString(), timer);

                const snapshot = buildSeatChallengeSnapshot(challenge);
                socket.emit('seat-challenge-created', snapshot);

                // ✅ إشعار كل مدعو (عدا المنشئ نفسه، مقبول تلقائياً) على حدة بدعوته الشخصية
                finalParticipants.forEach(p => {
                    if (p.user === myId) return;
                    const targetSocketId = findRoomMemberSocketId(io, roomId, p.user);
                    if (targetSocketId) {
                        io.to(targetSocketId).emit('seat-challenge-invite', {
                            ...snapshot,
                            invitedBy: socket.user.username
                        });
                    }
                });
                // ✅ الجميع بالغرفة يرى أن تحدياً معلّقاً قائم الآن (بانتظار ردود المدعوين)
                io.to(`room-chat-${room._id}`).emit('seat-challenge-pending', snapshot);
            } catch (error) {
                console.error('[SEAT CHALLENGE] Create error:', error);
            }
        });

        socket.on('seat-challenge-response', async ({ challengeId, accept }) => {
            try {
                const challenge = await SeatChallenge.findOne({ _id: challengeId, status: 'pending' });
                if (!challenge) return;
                const myId = socket.user._id.toString();
                const participant = challenge.participants.find(p => p.user.toString() === myId);
                if (!participant) return socket.emit('seat-error', 'ليس لديك دعوة بانتظار ردك بهذا التحدي');

                if (!accept) {
                    participant.declined = true;
                    clearSeatChallengeTimer(pendingSeatChallengeTimers, challenge._id);
                    challenge.status = 'declined';
                    await challenge.save();
                    // ✅ الرفض يُغلق البطاقة عند الجميع فوراً (طلب صريح — بند 9) — حدث مخصّص
                    // منفصل عن البثّ الحيّ العام أدناه كي تتعامل الواجهة مع الإغلاق بوضوح
                    io.to(`room-chat-${challenge.room}`).emit('seat-challenge-declined', {
                        challengeId: challenge._id.toString(),
                        roomId: challenge.room.toString(),
                        declinedBy: socket.user.username
                    });
                    return;
                }

                participant.accepted = true;
                await challenge.save();

                if (challenge.allAccepted()) {
                    clearSeatChallengeTimer(pendingSeatChallengeTimers, challenge._id);
                    await activateSeatChallenge(io, challenge);
                } else {
                    // ✅ حالة كل مشارك تُبث حياً (طلب صريح — بند 9): اللقطة الكاملة بعد كل ردّ،
                    // لا حدث جزئي بحقل واحد — العميل يُحدِّث بطاقة الانتظار كاملة من مصدر واحد
                    io.to(`room-chat-${challenge.room}`).emit('seat-challenge-participant-status', buildSeatChallengeSnapshot(challenge));
                }
            } catch (error) {
                console.error('[SEAT CHALLENGE] Response error:', error);
            }
        });

        // ✅ إلغاء تحدٍ معلّق أنشأه هذا المستخدم نفسه قبل اكتمال الردود عليه
        socket.on('cancel-seat-challenge', async ({ challengeId }) => {
            try {
                const challenge = await SeatChallenge.findOne({ _id: challengeId, status: 'pending', createdBy: socket.user._id });
                if (!challenge) return;
                clearSeatChallengeTimer(pendingSeatChallengeTimers, challenge._id);
                challenge.status = 'cancelled';
                await challenge.save();
                io.to(`room-chat-${challenge.room}`).emit('seat-challenge-expired', { challengeId: challenge._id.toString(), roomId: challenge.room.toString() });
            } catch (error) {
                console.error('[SEAT CHALLENGE] Cancel error:', error);
            }
        });

        // =====================================================
        // ✅ دردشة خاصة بكل غرفة (بديل الدردشة العامة القديمة)
        // -----------------------------------------------------
        // كل غرفة قناة Socket.IO منفصلة فعلياً (join/leave حقيقيين) — الرسائل توصل فقط
        // لمن هو داخل نفس الغرفة حالياً، وسقف 50 رسالة لكل غرفة على حدة (وليس عالمياً).
        // =====================================================
        socket.on('join-room-chat', async ({ roomId }) => {
            if (!roomId) return;
            if (isRoomEventRateLimited(socket.user._id, 'join-room-chat')) return;

            // ✅ إعلان "انضم فلان" فور دخول الغرفة (مشاهداً، قبل أي طلب صعود) — نُحدّد هل
            // هذا انضمام حقيقي جديد أم مجرد تبويب/جهاز إضافي لنفس الشخص أصلاً موجود، عبر
            // فحص عضوية القناة الحالية قبل انضمام هذا السوكيت نفسه (بلا أي تخزين إضافي)
            const alreadyViewing = roomId !== 'main' && getRoomViewers(io, roomId).some(v => v.id === socket.user.id.toString());

            socket.join(`room-chat-${roomId}`);
            const musicState = roomMusicState.get(roomId);
            if (musicState) socket.emit('room-music-state', musicState); // ✅ مزامنة فورية لمن ينضم متأخراً
            broadcastRoomViewerCount(io, roomId);

            // ✅ طلب صريح (معيار قبول الإصلاح الثلاثي لتعلّق إنهاء PK): من دخل الغرفة أو
            // أعاد الاتصال وفاته بثّ pk:result/seat-challenge-ended اللحظي (أُنهيت المعركة
            // بينما كان غير متصل تماماً) يستلم نتيجتها المحفوظة فوراً لو انتهت خلال آخر 60
            // ثانية فقط — نافذة قصيرة عمداً كي لا يُفاجَأ بنتيجة قديمة بعد غياب طويل
            if (roomId !== 'main' && require('mongoose').Types.ObjectId.isValid(roomId)) {
                try {
                    const [recentBattle, recentChallenge] = await Promise.all([
                        RoomBattle.findRecentlyEndedForRoom(roomId),
                        SeatChallenge.findRecentlyEndedForRoom(roomId)
                    ]);
                    if (recentBattle) {
                        const isA = recentBattle.roomA.toString() === roomId;
                        const result = isA ? recentBattle.resultA : recentBattle.resultB;
                        if (result) socket.emit('pk:result', result);
                    }
                    if (recentChallenge && recentChallenge.result) {
                        socket.emit('seat-challenge-ended', recentChallenge.result);
                    }
                } catch (error) {
                    console.error('[ROOM CHAT] Recent result resend error:', error);
                }
            }

            if (roomId !== 'main' && !alreadyViewing) {
                try {
                    const room = await VoiceRoom.resolveRoom(roomId);
                    // ✅ لا نُعلن دخول المضيف نفسه لغرفته — وجوده مثبَّت أصلاً بالمقعد الأول
                    if (room && room.host?.toString() !== socket.user._id.toString()) {
                        // 🛡️ feat/fanclub-v2-ui: دخول خفيف (مستوى 9+، عضوية نشطة) — يُرفَق هنا بنفس
                        // الحدث (لا حدث منفصل/طلب إضافي)، null لمن لا يستحقه فيبقى الإعلان العادي كما هو
                        const { getFanClubBadgeMap, ENTRANCE_ANNOUNCE_MIN_LEVEL, EXCLUSIVE_GIFT_MIN_LEVEL, LEGEND_FRAME_MIN_LEVEL } = require('../controllers/fanClubController');
                        const { isCosmeticActive, getEntranceStyleMap } = require('../controllers/cosmeticController');
                        const [badgeMap, cosmeticUser, entranceStyleMap] = await Promise.all([
                            getFanClubBadgeMap(room.host, [socket.user._id.toString()]),
                            User.findById(socket.user._id).select('activeEntranceCosmeticClass activeEntranceCosmeticExpiresAt').lean(),
                            getEntranceStyleMap()
                        ]);
                        const badge = badgeMap.get(socket.user._id.toString());
                        const canAnnounce = shouldAnnounceFanClubEntrance(roomId, socket.user._id.toString());
                        // 🛡️ feat/gift-fx-and-cosmetics-base: أولوية إعلان الدخول — نادي المعجبين (داخل
                        // غرفة المضيف فقط) ← الثنائي (معطَّل حالياً، لا مصدر بعد) ← ترحيب/متجر (أي عنصر
                        // إعلان نشط لدى المستخدم، بصرف النظر عن الغرفة). كلاهما يمرّان بنفس نافذة عدم
                        // التكرار (دقيقتان لكل غرفة+مستخدم) كي لا يُزعج دخول متكرر سريع بإعادة الاتصال
                        const fanClubEntrance = (badge && badge.active && badge.level >= ENTRANCE_ANNOUNCE_MIN_LEVEL && canAnnounce) ? badge : null;
                        // 🛡️ feat/entrance-styles: نمط الدخول الموحَّد يصل جاهزاً الآن (style/clubTier/
                        // markText/frame/ornament) بدل cssClass خام يُفسِّره العميل — نادي المعجبين فوق
                        // style:'club' (لون الشريط الاحتياطي يتبع مستوى النادي: ذهبي/بلاتيني/أسطوري،
                        // وصورة الإطار إن وُجدت لعنصر الكتالوج الثابت fanclub-entrance-<tier> المقابل)،
                        // وإلا عنصر الدخول النشط (CosmeticItem.style/frame/ornament، عبر خريطة
                        // cssClass→{style,frame,ornament} المخزَّنة بالذاكرة) — عنصر قديم بلا style
                        // محدَّد صراحة (قبل هذا الحقل) يسقط لبرونزي احتياطاً. applyBubbleFrameStyle
                        // بالعميل تستخدم frame/ornament مباشرة (نفس دالة إطارات الفقاعة بالضبط)، وstyle
                        // يبقى فقط للسلوك (جزيئات/هالة الملكي) + الاحتياط البصري حين لا توجد صورة إطار
                        let entranceStyle = null;
                        if (fanClubEntrance) {
                            const clubTier = fanClubEntrance.level >= LEGEND_FRAME_MIN_LEVEL ? 'legend'
                                : fanClubEntrance.level >= EXCLUSIVE_GIFT_MIN_LEVEL ? 'platinum' : 'gold';
                            const clubItem = entranceStyleMap[`fanclub-entrance-${clubTier}`] || null;
                            entranceStyle = {
                                style: 'club', clubTier, markText: clubTier === 'legend' ? '✦✦ أسطورة النادي' : '✦',
                                frame: clubItem?.frame || null, ornament: clubItem?.ornament || null
                            };
                        } else if (canAnnounce && cosmeticUser?.activeEntranceCosmeticClass
                            && isCosmeticActive(cosmeticUser.activeEntranceCosmeticExpiresAt)) {
                            const item = entranceStyleMap[cosmeticUser.activeEntranceCosmeticClass] || null;
                            entranceStyle = {
                                style: item?.style || 'bronze', clubTier: null, markText: null,
                                frame: item?.frame || null, ornament: item?.ornament || null
                            };
                        }
                        socket.to(`room-chat-${roomId}`).emit('user-entered-room', {
                            roomId,
                            userId: socket.user._id.toString(),
                            username: socket.user.username,
                            profileImage: socket.user.profileImage,
                            fanClubEntrance,
                            entranceStyle,
                            level: socket.user.level || 1,
                            // ✅ لا نظام علاقة ثنائي (Couple) فعلي بعد — المُصيِّر جاهز لنمط 'cp' لكن بلا
                            // مصدر بيانات حقيقي حالياً، فتبقى null دوماً (راجع ملاحظة الفحص الأمني بوصف PR)
                            partnerUsername: null
                        });
                    }
                } catch (error) {
                    console.error('[ROOM CHAT] user-entered-room error:', error);
                }
            }
        });

        socket.on('leave-room-chat', ({ roomId }) => {
            if (!roomId) return;
            socket.leave(`room-chat-${roomId}`);
            broadcastRoomViewerCount(io, roomId);
            // ✅ طلب صريح: عداد الدعم يُصفَّر فقط عند مغادرة الغرفة فعلياً (لا مجرد الوقوف عن
            // مقعد) — نتحقق أولاً أنه لا يوجد تبويب/جهاز آخر لنفس المستخدم لا يزال يشاهد هذي
            // الغرفة (getRoomViewers بعد socket.leave أعلاه) قبل مسح تراكمه، كي لا يُصفَّر
            // بالخطأ لمجرد إغلاق تبويب واحد بينما تبويب آخر له لا يزال مفتوحاً بنفس الغرفة
            const stillViewing = getRoomViewers(io, roomId).some(v => v.id === socket.user.id.toString());
            if (!stillViewing) clearRoomSupportTotal(roomId, socket.user.id.toString());
        });

        // 🛡️ fanclub-v2: أحداث نادي معجبين (fanclub-member-count-updated وغيرها) تُبَث فقط لمن
        // فتح صفحة هذا النادي تحديداً (قناة fanclub:<ownerId>) + صاحب النادي نفسه مباشرة — لا
        // io.emit للجميع كما كان سابقاً. نفس زوج join/leave-room-chat أعلاه بالضبط، لهدف مختلف
        socket.on('join-fanclub-room', ({ ownerId }) => {
            if (!ownerId) return;
            socket.join(`fanclub:${ownerId}`);
        });
        socket.on('leave-fanclub-room', ({ ownerId }) => {
            if (!ownerId) return;
            socket.leave(`fanclub:${ownerId}`);
        });

        // ✅ القائمة الكاملة الحيّة لمن يشاهد الغرفة الآن (مأخوذة من عضوية قناة السوكيت نفسها،
        // بلا حاجة لتخزين إضافي بقاعدة البيانات — نفس مصدر عدّاد المشاهدين تماماً)
        socket.on('get-room-viewers', async ({ roomId }) => {
            if (!roomId) return;
            if (isRoomEventRateLimited(socket.user._id, 'get-room-viewers')) return;
            // ✅ طلب صريح: أضيف رقم دعم كل مشاهد "داخل الروم" بنافذة المشاهدين (نفس الرقم
            // الظاهر أصلاً على شارة مقعده لو كان جالساً — getRoomSupportTotal — الآن يظهر
            // لكل من بالقائمة بصرف النظر هل هو جالس على مقعد أصلاً أم مجرد مشاهد)
            const viewers = getRoomViewers(io, roomId).map(v => ({ ...v, supportTotal: getRoomSupportTotal(roomId, v.id) }));
            // ✅ مرتبة الغرفة ضمن ترتيب أقوى الغرف — لا معنى لها للغرفة الرسمية أو لآيدي غير صالح
            let roomRank = null;
            const mongoose = require('mongoose');
            if (roomId !== 'main' && mongoose.Types.ObjectId.isValid(roomId)) {
                try { roomRank = await VoiceRoom.getRoomRank(roomId); } catch (e) { /* تُترك null بصمت */ }
            }
            socket.emit('room-viewers-list', { roomId, viewers, roomRank });
        });

        socket.on('send-room-message', async ({ roomId, message }) => {
            try {
                if (!roomId || !message || !message.trim() || message.length > 300) return;

                // 🛡️ دردشة مقفلة من المضيف/المسؤولين — يبقى مسموحاً لهم هم فقط الكتابة
                let roomCheck = null;
                if (roomId !== 'main') {
                    roomCheck = await VoiceRoom.resolveRoom(roomId);
                    if (roomCheck?.chatLocked && !roomCheck.canModerate(socket.user._id)) {
                        socket.emit('room-chat-error', 'الدردشة مقفلة حالياً من المضيف');
                        return;
                    }
                }

                // 🛡️ محدد معدل بسيط: رسالة واحدة كل ثانيتين لكل مستخدم — يمنع إغراق دردشة الغرفة
                const rlKey = socket.user._id.toString();
                const now = Date.now();
                const lastSent = roomChatRateLimit.get(rlKey) || 0;
                if (now - lastSent < 2000) return;
                roomChatRateLimit.set(rlKey, now);

                // 🛡️ فلترة الكلمات المسيئة — القائمة العامة أولاً، ثم قائمة الغرفة المخصّصة (إن
                // وُجدت — يضيفها المضيف بإعداداتها كمساعد إضافي لكلمات لم تلتقطها القائمة العامة).
                // ترفض الرسالة كاملة ولا تُحفظ ولا تُبث لأحد بأي من الحالتين
                const { containsProfanity, containsCustomBannedWords } = require('../utils/profanityFilter');
                if (containsProfanity(message) || containsCustomBannedWords(message, roomCheck?.bannedWords)) {
                    socket.emit('room-chat-error', 'رسالتك تحتوي على ألفاظ غير لائقة ولم يتم إرسالها');
                    return;
                }

                const channel = `room-chat-${roomId}`;

                // ✅ مهمة "الدردشة اليومية" بنادي المعجبين — لا تُنتظَر (fire-and-forget)، لا تؤثر
                // على إرسال الرسالة نفسه أبداً حتى لو فشلت. تُمنح فقط لو المرسل عضو بالفعل بنادي
                // مضيف هذي الغرفة تحديداً (roomCheck.host)، مرة واحدة يومياً (تُحسم داخل الدالة)
                if (roomCheck?.host && roomCheck.host.toString() !== socket.user.id.toString()) {
                    const { creditDailyChat } = require('../controllers/fanClubController');
                    creditDailyChat(io, roomCheck.host, socket.user.id);
                }
                // ✅ مهمة "الدردشة اليومية" لمستوى الدعم العام — منفصلة تماماً عن مكافأة نادي
                // المعجبين أعلاه (تلك خاصة بمضيف غرفة معيّن، هذي عامة بأي غرفة)، مرة واحدة يومياً
                {
                    const { creditGlobalChatBonus } = require('../controllers/userController');
                    creditGlobalChatBonus(io, socket.user.id);
                }

                const newMessage = await Message.create({
                    content: message.trim(),
                    sender: socket.user.id,
                    room: channel
                });
                const populatedMessage = await Message.findById(newMessage._id)
                    .populate('sender', 'username profileImage activeFrameClass activeBubbleCosmeticClass level');
                if (!populatedMessage) return;

                const senderId = socket.user.id.toString();
                const messageObj = populatedMessage.toObject();
                // 🛡️ feat/fanclub-v2-ui: شارة نادي معجبين مضيف هذي الغرفة تحديداً (null لمن ليس
                // عضواً) — مرة واحدة هنا قبل البث لكل الحاضرين، لا طلب منفصل لكل مستلم
                if (roomCheck?.host) {
                    const { getFanClubBadgeMap } = require('../controllers/fanClubController');
                    const badgeMap = await getFanClubBadgeMap(roomCheck.host, [senderId]);
                    messageObj.sender.fanClub = badgeMap.get(senderId) || null;
                }

                const roomSockets = io.sockets.adapter.rooms.get(channel);
                if (!roomSockets) return;

                for (const socketId of roomSockets) {
                    const receiverSocket = io.sockets.sockets.get(socketId);
                    if (!receiverSocket || !receiverSocket.user) continue;
                    const receiverId = receiverSocket.user.id.toString();
                    const isBlocked = await checkIfBlocked(senderId, receiverId);
                    if (!isBlocked) {
                        receiverSocket.emit('new-room-message', { roomId, message: messageObj });
                    }
                }

                // ✅ سقف 50 رسالة لهذي الغرفة تحديداً — يحذف الأقدم تلقائياً (نفس مبدأ الدردشة العامة القديمة)
                const fiftiethMessage = await Message.findOne({ room: channel }).sort({ createdAt: -1 }).skip(49);
                if (fiftiethMessage) {
                    const result = await Message.deleteMany({ room: channel, createdAt: { $lt: fiftiethMessage.createdAt } });
                    if (result.deletedCount > 0) {
                        io.to(channel).emit('room-chat-cleanup', { roomId });
                    }
                }
            } catch (error) {
                console.error('[ROOM CHAT] Send error:', error);
            }
        });

        // ✅ تنظيف دردشة الغرفة بالكامل — المضيف/المسؤولون فقط
        socket.on('host-clear-room-chat', async ({ roomId }) => {
            try {
                if (!roomId || roomId === 'main') return;
                const room = await VoiceRoom.resolveRoom(roomId);
                if (!room || !room.canModerate(socket.user._id)) return;

                await Message.deleteMany({ room: `room-chat-${roomId}` });
                io.to(`room-chat-${roomId}`).emit('room-chat-cleared', { roomId });
            } catch (error) {
                console.error('[ROOM CHAT] Clear error:', error);
            }
        });

        // ✅ قفل/فتح إمكانية الكتابة بدردشة الغرفة — المضيف/المسؤولون فقط، ويبقون هم قادرين
        // على الكتابة أثناء القفل (تحقّق send-room-message من هذا صراحة)
        socket.on('host-toggle-chat-lock', async ({ roomId }) => {
            try {
                if (!roomId || roomId === 'main') return;
                const room = await VoiceRoom.resolveRoom(roomId);
                if (!room || !room.canModerate(socket.user._id)) return;

                room.chatLocked = !room.chatLocked;
                await room.save();
                io.to(`room-chat-${roomId}`).emit('room-chat-lock-updated', { roomId, locked: room.chatLocked });
            } catch (error) {
                console.error('[ROOM CHAT] Toggle lock error:', error);
            }
        });

        // ✅ إيموجي تفاعل متحرك فوق صورة مقعد — بث لحظي بدون تخزين بقاعدة البيانات (مجرد تأثير بصري عابر)
        socket.on('send-seat-reaction', async ({ roomId, seatNumber, emoji }) => {
            // ✅ طلب صريح: إيموجي التفاعل أصبحت Fluent 3D من public/assets/pk/emoji (مفاتيح
            // أسماء ملفات لا رموز يونيكود) — نفس القائمة بالعميل (ROOM_REACTION_EMOJIS بـapp.js)
            const allowedEmojis = ['fire', 'party_popper', 'trophy', 'sparkles', 'smiling_face_with_sunglasses', 'handshake', 'flexed_biceps', 'face_screaming_in_fear'];
            if (!roomId || !allowedEmojis.includes(emoji)) return;

            // 🛡️ تحقق فعلي إن هذا المستخدم جالس بالضبط على هذا المقعد بهذي الغرفة —
            // التفاعل مسموح فقط على النفس، ولا يكفي الاعتماد على إخفاء الزر بالواجهة
            const VoiceRoom = require('../models/VoiceRoom');
            const room = await VoiceRoom.resolveRoom(roomId);
            if (!room) return;
            const seat = room.seats.find(s => s.seatNumber === parseInt(seatNumber));
            if (!seat || !seat.user || seat.user.toString() !== socket.user._id.toString()) return;

            // 🛡️ محدد معدل بسيط: تفاعل واحد كل ثانية لكل مستخدم
            const rlKey = `reaction-${socket.user._id}`;
            const now = Date.now();
            const lastSent = roomChatRateLimit.get(rlKey) || 0;
            if (now - lastSent < 1000) return;
            roomChatRateLimit.set(rlKey, now);

            io.to(`room-chat-${roomId}`).emit('seat-reaction-played', { roomId, seatNumber: parseInt(seatNumber), emoji });
        });

        // 🛡️ طلب صريح بمراجعة PR — ثغرة أمنية حُذفت: socket.on('room-gift-support', ...) كان
        // يثق بقيمة value قادمة من العميل مباشرة (حتى مع سقف 100000) ويحدّث بها عداد دعم أي
        // مقعد — أي عميل معدَّل يقدر يُرسل هذا الحدث مباشرة (بلا إرسال أي هدية حقيقية ولا أي
        // خصم فعلي) ويُضخِّم عداد أي مستخدم كيفما شاء. عداد الدعم أسفل المقعد يُحدَّث الآن من
        // الخادم فقط، داخل مسار الهدية الفعلي (applyGiftToRoomSupport بـgiftController.js) —
        // بعد الخصم الذري الحقيقي مباشرة، لا من أي حدث socket منفصل يمكن استدعاؤه بمعزل عنه

        // =====================================================
        // ✅ محرّك الكومبو المُجمَّع للهدايا (gift:combo) — بديل الإرسال عبر HTTP لكل "ضغطة"
        // منفردة بمحرّك الكومبو الدائري (راجع createComboSender بـapp.js). العميل يُجمِّع كل
        // الضغطات المتتالية خلال 250ms برسالة واحدة فقط (comboId + seq تسلسلي + taps)، بدل
        // نداء مستقل لكل ضغطة — نفس المبدأ الذي تعمل به منصات البث الحي الكبرى (جلسة كومبو
        // واحدة، لا هدايا منفصلة). هذا يحل 3 مشاكل حقيقية واجهناها بالتصميم القديم:
        // 1) "الرصيد يرقص" — أصل المشكلة أن استجابات طلبات HTTP متزامنة قد تصل بترتيب مختلف
        //    عن ترتيب إرسالها، فتكتب استجابة طلب أقدم فوق رصيد أحدث. هنا العميل (createComboSender)
        //    يطبّق الرصيد بترتيب seq المنطقي دائماً، لا بترتيب وصول الرد الفعلي.
        // 2) تكرار الخصم لو أعاد العميل إرسال نفس الرسالة (نفس comboId+seq) بعد انقطاع شبكة
        //    قبل استلام ack — GiftComboTx "يحجز" مفتاح كل (مُرسِل+جلسة+رقم) فريد أولاً (إدراج
        //    ذرّي بفهرس unique) قبل أي خصم فعلي؛ محاولة ثانية بنفس المفتاح تصطدم بالحجز
        //    فترجع نتيجته المخزَّنة بدل تنفيذ الخصم ثانية — بلا أي قفل تطبيقي يسلسل الدفعات
        //    (جولة سابقة استخدمت قفلاً لكل مستخدم، فتسبّب بتراكم تأخير حقيقي أثناء الضغط
        //    المستمر حتى تجاوز مهلة ack بالعميل — راجع الشرح الكامل أعلى withUserSeatLock)
        // الخصم نفسه يبقى بالضبط نفس العملية الذرية القديمة (findOneAndUpdate + $inc بشرط
        // توفر الرصيد) داخل processGiftCombo — لم نغيّر جوهر الحماية المالية، فقط النقل.
        // =====================================================
        // 🛡️ طلب صريح (هدايا v2 — تصليب المعالج): حجز GiftComboTx + reserveGiftCombo (فحص
        // المقاعد الحقيقية + الخصم الذري + سجلّات الهدايا) ينفّذان الآن معاً بمعاملة Mongo
        // حقيقية واحدة — راجع settleGiftComboClaim بـgiftController.js (مُختبَرة مباشرة هناك،
        // بلا حاجة لمحاكاة طبقة Socket.IO). تضارب مفتاح GiftComboTx (إعادة إرسال نفس
        // comboId+seq) أو رصيد غير كافٍ يُسقِطان المعاملة بالكامل تلقائياً (لا حجز "شبحي"
        // متبقٍ أبداً، ولا خصم جزئي). الأثر الجانبي (بثّ/خبرة/نقاط معجب) يبقى بعد الالتزام
        // فقط، كما كان — راجع runGiftComboSideEffects
        socket.on('gift:combo', async (payload, ack) => {
            // ✅ بلا ack لا يمكن تأكيد نجاح/فشل العملية بأمان للعميل — نتجاهل أي نداء بلا دالة رد
            if (typeof ack !== 'function') return;
            if (isGiftComboRateLimited(socket.user._id)) {
                return ack({ ok: false, code: 'RATE_LIMITED', message: 'إرسال سريع جداً، انتظر لحظة' });
            }
            const t0 = DEBUG_GIFTS ? process.hrtime.bigint() : 0;
            try {
                const { comboId, seq, taps, giftId, quantity, recipientIds, roomId, audience } = payload || {};
                if (typeof comboId !== 'string' || !comboId || comboId.length > 80) {
                    return ack({ ok: false, code: 'BAD_COMBO_ID' });
                }
                if (!Number.isInteger(seq) || seq < 1 || seq > 1000000) {
                    return ack({ ok: false, code: 'BAD_SEQ' });
                }
                if (!Number.isInteger(taps) || taps < 1 || taps > 200) {
                    return ack({ ok: false, code: 'BAD_TAPS' });
                }

                const { settleGiftComboClaim, runGiftComboSideEffects, runLuckyComboSideEffects } = require('../controllers/giftController');
                const key = `${socket.user._id}:${comboId}:${seq}`;
                const outcome = await settleGiftComboClaim({
                    key, senderId: socket.user._id, comboId, seq, giftId, quantity, taps, recipientIds, roomId, audience, io
                });

                // 🛡️ fix/gift-send-batching: دفعة هدايا حظ (lucky:true) — شكل ack مختلف تماماً
                // (processedQty/qtyRequested/results، لا balanceAfter من كمية ثابتة) وأثر جانبي
                // مختلف (بثّ لكل وحدة مؤهّلة، لا تجربة/نقاط نادي معجبين)
                if (outcome.lucky) {
                    if (outcome.duplicate) {
                        return ack({ ok: true, seq, lucky: true, balanceAfter: outcome.balanceAfter, processedQty: outcome.processedQty, qtyRequested: outcome.qtyRequested, results: outcome.results, stopReason: outcome.stopReason || null });
                    }
                    ack({ ok: true, seq, lucky: true, balanceAfter: outcome.balanceAfter, processedQty: outcome.processedQty, qtyRequested: outcome.qtyRequested, results: outcome.results, stopReason: outcome.stopReason || null });
                    if (DEBUG_GIFTS) recordGiftAckTiming(Number(process.hrtime.bigint() - t0) / 1e6);
                    setImmediate(() => {
                        runLuckyComboSideEffects({
                            io, prepared: outcome.prepared, balanceAfter: outcome.balanceAfter, results: outcome.results, comboId, qty: outcome.qty,
                            totalHostShare: outcome.totalHostShare, totalHostBeansW: outcome.totalHostBeansW, totalHostBeansP: outcome.totalHostBeansP
                        }).catch(sideEffectError => {
                            console.error('[LUCKY COMBO] side effects failed (ack already sent, deduct already committed):', sideEffectError);
                        });
                    });
                    return;
                }

                if (outcome.duplicate) {
                    return ack({ ok: true, seq, balanceAfter: outcome.balanceAfter });
                }

                // 🛡️ إصلاح جذري (الموثوقية والسرعة — السبب الجذري ب): الـack كان يصل بعد تشغيل
                // runGiftComboSideEffects كاملاً (بثّ الغرفة/الدردشة الخاصة، الخبرة، نقاط PK/الدعم،
                // نقاط نادي المعجبين) — فزمن الـack كان يكبر مع حمل الغرفة (عدد المستلمين/الأحداث
                // النشطة بها). الآن: ack فوراً بمجرّد التزام الخصم الذرّي بنجاح — العميل يستلم
                // رصيده الحقيقي المحدَّث خلال جزء من الثانية بصرف النظر عن أي حمل. الأثر الجانبي
                // يبدأ فوراً بعدها (setImmediate، لا ينتظره أحد) — موثَّق بـtry/catch داخلياً
                // (راجع runGiftComboSideEffects) فلا يُسقِط شيئاً وصل العميل أصلاً بنجاح
                ack({ ok: true, seq, balanceAfter: outcome.reserved.sender.coins });
                if (DEBUG_GIFTS) recordGiftAckTiming(Number(process.hrtime.bigint() - t0) / 1e6);

                setImmediate(() => {
                    runGiftComboSideEffects({ io, comboId, ...outcome.reserved }).catch(sideEffectError => {
                        console.error('[GIFT COMBO] side effects failed (ack already sent, deduct already committed):', sideEffectError);
                    });
                });
            } catch (error) {
                if (error && error.code === 'INSUFFICIENT') {
                    return ack({ ok: false, code: 'INSUFFICIENT', balance: error.balance, needed: error.needed });
                }
                // 🛡️ PR #200 review (بند 0 — هوت فيكس إنتاج): سطر سجلّ واحد لكل دفعة فاشلة —
                // معرّف المستخدم فقط (لا بياناته)، بلا أي رابط/URI، مع code/codeName/labels إن
                // وُجدت (TransientTransactionError مثلاً) — يسمح بتتبّع NoSuchTransaction الحقيقي
                // بالإنتاج دون كشف بيانات حسّاسة
                console.error('[GIFT COMBO] error:', JSON.stringify({
                    comboId: payload && payload.comboId, seq: payload && payload.seq, userId: String(socket.user._id),
                    code: error && error.code, codeName: error && error.codeName,
                    labels: (error && typeof error.errorLabels === 'object' && error.errorLabels) || undefined,
                    message: error && error.message
                }));
                ack({ ok: false, code: (error && error.code) || 'ERR', message: error && error.message });
            }
        });

        // 🛡️ PR #200 review (بند 0 — هوت فيكس إنتاج): عند مهلة ack من جهة العميل، لا يجب أبداً
        // افتراض الفشل والإظهار الفوري لتوست "أُعيد رصيدها" — فقد تكون الدفعة التزمت فعلاً
        // بالخادم والإشعار وحده تأخّر. العميل يسأل هنا عن الحالة الحقيقية بنفس مفتاح الدفعة
        // (senderId:comboId:seq) قبل أي توست استرداد (راجع checkComboBatchStatus بـapp.js)
        socket.on('gift:combo-status', async ({ comboId, seq }, ack) => {
            if (typeof ack !== 'function') return;
            try {
                if (typeof comboId !== 'string' || !comboId || comboId.length > 80 || !Number.isInteger(seq) || seq < 1 || seq > 1000000) {
                    return ack({ ok: false, code: 'BAD_REQUEST' });
                }
                const GiftComboTx = require('../models/GiftComboTx');
                const key = `${socket.user._id}:${comboId}:${seq}`;
                const existing = await GiftComboTx.findOne({ key }).select('balanceAfter resultPayload').lean();
                if (!existing) return ack({ ok: true, found: false });
                ack({ ok: true, found: true, balanceAfter: existing.balanceAfter, resultPayload: existing.resultPayload || null });
            } catch (error) {
                console.error('[GIFT COMBO STATUS] error:', JSON.stringify({ comboId, seq, userId: String(socket.user._id), message: error && error.message }));
                ack({ ok: false, code: 'ERR' });
            }
        });

        // =====================================================
        // ✅ مشغّل موسيقى الغرفة — المضيف/المسؤولون فقط يتحكمون، الجميع يسمع نفس المسار متزامناً
        // =====================================================
        socket.on('room-music-play', async ({ roomId, url, title }) => {
            try {
                const VoiceRoom = require('../models/VoiceRoom');
                const room = await VoiceRoom.resolveRoom(roomId);
                if (!room) return socket.emit('room-music-error', 'الغرفة غير موجودة');
                if (!room.canModerate(socket.user._id)) return socket.emit('room-music-error', 'لا تملك صلاحية التحكّم بموسيقى هذي الغرفة');
                if (!url) return socket.emit('room-music-error', 'رابط الأغنية غير صالح');

                const state = { roomId, url, title: title || 'أغنية', startedAt: Date.now(), isPlaying: true, pausedAt: 0 };
                roomMusicState.set(roomId, state);
                io.to(`room-chat-${roomId}`).emit('room-music-state', state);
            } catch (error) {
                console.error('[MUSIC] room-music-play error:', error);
                socket.emit('room-music-error', 'تعذّر تشغيل الأغنية');
            }
        });

        socket.on('room-music-pause', async ({ roomId }) => {
            try {
                const VoiceRoom = require('../models/VoiceRoom');
                const room = await VoiceRoom.resolveRoom(roomId);
                if (!room) return socket.emit('room-music-error', 'الغرفة غير موجودة');
                if (!room.canModerate(socket.user._id)) return socket.emit('room-music-error', 'لا تملك صلاحية التحكّم بموسيقى هذي الغرفة');

                const state = roomMusicState.get(roomId);
                if (!state || !state.isPlaying) return;
                // 🐛 إصلاح: كانت += تجمع فوق pausedAt القديمة، لكن startedAt (مضبوطة عند آخر
                // استئناف بمعادلة now - pausedAt*1000) تتضمنها أصلاً ضمنياً — فـ (الآن - startedAt)
                // تساوي بمفردها موضع التشغيل الحقيقي كاملاً. الجمع كان يُضاعف pausedAt في كل
                // دورة إيقاف/استئناف، فتقفز الأغنية للأمام تراكمياً مع كل تكرار
                state.pausedAt = (Date.now() - state.startedAt) / 1000;
                state.isPlaying = false;
                io.to(`room-chat-${roomId}`).emit('room-music-state', state);
            } catch (error) {
                console.error('[MUSIC] room-music-pause error:', error);
                socket.emit('room-music-error', 'تعذّر إيقاف الأغنية مؤقتاً');
            }
        });

        socket.on('room-music-resume', async ({ roomId }) => {
            try {
                const VoiceRoom = require('../models/VoiceRoom');
                const room = await VoiceRoom.resolveRoom(roomId);
                if (!room) return socket.emit('room-music-error', 'الغرفة غير موجودة');
                if (!room.canModerate(socket.user._id)) return socket.emit('room-music-error', 'لا تملك صلاحية التحكّم بموسيقى هذي الغرفة');

                const state = roomMusicState.get(roomId);
                if (!state || state.isPlaying) return;
                state.startedAt = Date.now() - state.pausedAt * 1000;
                state.isPlaying = true;
                io.to(`room-chat-${roomId}`).emit('room-music-state', state);
            } catch (error) {
                console.error('[MUSIC] room-music-resume error:', error);
                socket.emit('room-music-error', 'تعذّر استئناف الأغنية');
            }
        });

        socket.on('room-music-stop', async ({ roomId }) => {
            try {
                const VoiceRoom = require('../models/VoiceRoom');
                const room = await VoiceRoom.resolveRoom(roomId);
                if (!room) return socket.emit('room-music-error', 'الغرفة غير موجودة');
                if (!room.canModerate(socket.user._id)) return socket.emit('room-music-error', 'لا تملك صلاحية التحكّم بموسيقى هذي الغرفة');

                roomMusicState.delete(roomId);
                io.to(`room-chat-${roomId}`).emit('room-music-state', null);
            } catch (error) {
                console.error('[MUSIC] room-music-stop error:', error);
                socket.emit('room-music-error', 'تعذّر إيقاف الأغنية');
            }
        });

        // ✅ "disconnecting" (وليس "disconnect") لأن socket.rooms ما زالت ممتلئة هنا — بعدها
        // مباشرة يغادرها Socket.IO تلقائياً قبل إطلاق حدث disconnect، فيفوتنا تحديث العدّاد
        socket.on('disconnecting', () => {
            for (const room of socket.rooms) {
                if (room.startsWith('room-chat-')) {
                    const roomId = room.slice('room-chat-'.length);
                    setImmediate(() => broadcastRoomViewerCount(io, roomId)); // ✅ بعد مغادرته فعلياً من القناة
                }
            }
        });

        socket.on('disconnect', async () => {
            console.log(`🔴 User disconnected: ${socket.id} | UserID: ${socket.user.username}`);
            try {
                await User.findByIdAndUpdate(socket.user.id, { isOnline: false, lastActive: new Date() });
                io.emit('userOnlineStatus', { userId: socket.user.id.toString(), isOnline: false, lastActive: new Date() });

                // ✅ لو كان مضيف غرفة مباشرة حالياً، لا نُنهي بثّه فوراً — نُسجِّل وقت الانقطاع فقط
                // بالمستند (راجع markHostDisconnected)؛ مهلة السماح الفعلية (120 ثانية) تُنفَّذها
                // المكنسة الدورية sweepDisconnectedHostBroadcasts، لا مؤقّت ذاكرة هنا بعد الآن
                await markHostDisconnected(io, socket.user, socket.id);

                // 🐛 إصلاح: نفس مهلة السماح تُمنح الآن لأي جالس عادي أيضاً (وليس المضيف فقط) —
                // لا نُنزله عن مقعده فوراً لمجرد انقطاع عابر، بل بعد مهلة قصيرة يُلغيها فوراً لو
                // عاد الاتصال خلالها (انظر معالج 'connection' أعلاه: cancelPendingSeatRelease)
                scheduleSeatReleaseAfterDisconnect(io, socket.user);

                // ✅ تنظيف احتياطي لعداد الدعم: انقطاع اتصال فعلي (إغلاق التطبيق/التبويب) بلا
                // leave-room-chat صريح — نفس منطق التنظيف هناك بالضبط (تحقّق عدم وجود تبويب
                // آخر لنفس المستخدم بالغرفة قبل المسح)، يمنع تسرّب ذاكرة طويل الأمد لمستخدمين
                // لا يعودون. socket.rooms لا تزال تحتوي قنوات هذا السوكيت هنا تحديداً (قبل أن
                // يُزيلها socket.io تلقائياً بعد انتهاء حدث disconnect هذا)
                for (const channel of socket.rooms) {
                    if (!channel.startsWith('room-chat-')) continue;
                    const roomId = channel.slice('room-chat-'.length);
                    const stillViewing = getRoomViewers(io, roomId).some(v => v.id === socket.user.id.toString());
                    if (!stillViewing) clearRoomSupportTotal(roomId, socket.user.id.toString());
                }
            } catch (error) { console.error('Failed to update offline status:', error); }
        });

        // 🛡️ إصلاح جذري (hotfix/fix-socket-recovery-auth): كانت هذي الاستعلامات (تحديث
        // socketId + تسليم الرسائل المعلّقة) أول شيء يُنفَّذ بالمعالج — قبل تسجيل أي مستمع حدث
        // إطلاقاً. أي حدث يُرسله العميل فوراً بعد الاتصال (حتى قبل انتهاء جولة قاعدة البيانات
        // هذي) كان يُفقَد بصمت فعلياً لعدم وجود مستمع مسجَّل بعد يستقبله. الآن كل المستمعين
        // أعلاه مُسجَّلون بالتزامن (synchronous) فوراً عند الاتصال؛ هذي التحديثات تُنفَّذ بعدها
        // best-effort (fire-and-forget) — لا تُعطِّل أو تُؤخِّر تسجيل أي مستمع
        (async () => {
            try {
                await User.findByIdAndUpdate(socket.user.id, { socketId: socket.id, isOnline: true });
                io.emit('userOnlineStatus', { userId: socket.user.id.toString(), isOnline: true });

                // ✅ تحويل كل الرسائل التي وصلته وهو غير متصل إلى "تم التسليم" فوراً + إعلام كل مُرسِل بذلك
                const PrivateMessage = require('../models/PrivateMessage');
                const undelivered = await PrivateMessage.find({ receiver: socket.user.id, 'status.delivered': false });
                if (undelivered.length > 0) {
                    const ids = undelivered.map(m => m._id);
                    await PrivateMessage.updateMany({ _id: { $in: ids } }, { $set: { 'status.delivered': true, 'status.deliveredAt': new Date() } });

                    const senderIds = [...new Set(undelivered.map(m => m.sender.toString()))];
                    const senders = await User.find({ _id: { $in: senderIds } }).select('socketId');
                    const senderSocketMap = {};
                    senders.forEach(s => { senderSocketMap[s._id.toString()] = s.socketId; });

                    undelivered.forEach(m => {
                        const sSocketId = senderSocketMap[m.sender.toString()];
                        if (sSocketId) io.to(sSocketId).emit('messageStatusUpdated', { messageId: m._id, status: 'delivered', updatedAt: new Date() });
                    });
                }
            } catch (error) {
                console.error("Failed to update socketId:", error);
            }
        })();
    });

    // ✅ مكنستا الشبكة الحقيقية لإنهاء المعارك/التحديات المعلّقة بالذاكرة (راجع تعليقي
    // sweepOverdueBattles وsweepOverdueSeatChallenges أعلى الملف) — تُشغَّلان فوراً عند
    // إقلاع الخادم (تلتقط أي معركة/تحدٍ تجاوز وقته أثناء إعادة التشغيل نفسها) ثم كل 10 ثوانٍ
    sweepOverdueBattles(io);
    sweepOverdueSeatChallenges(io);
    retryFailedLeagueSettlements(io);
    setInterval(() => sweepOverdueBattles(io), PK_SWEEP_INTERVAL_MS);
    setInterval(() => sweepOverdueSeatChallenges(io), SEAT_CHALLENGE_SWEEP_INTERVAL_MS);
    setInterval(() => retryFailedLeagueSettlements(io), PK_LEAGUE_RETRY_INTERVAL_MS);

    // ✅ 🛡️ طلب صريح بمراجعة PR: نفس فلسفة مكنستَي PK أعلاه بالضبط — تُشغَّل فوراً عند الإقلاع
    // (تلتقط أي غرفة بقي مضيفها منقطعاً من قبل إعادة التشغيل نفسها) ثم كل 20 ثانية
    sweepDisconnectedHostBroadcasts(io);
    setInterval(() => sweepDisconnectedHostBroadcasts(io), HOST_DISCONNECT_SWEEP_INTERVAL_MS);

    // ✅ feat/live-hours-host-center: نفس فلسفة المكانس أعلاه — تِك فوري عند الإقلاع ثم كل 60 ثانية
    runLiveHoursTick(io);
    setInterval(() => runLiveHoursTick(io), LIVE_HOURS_TICK_INTERVAL_MS);

    return io;
};



module.exports = initializeSocket;
// ✅ تُستخدَم من adminController (حظر) وauthController (تغيير كلمة المرور) لقطع اتصال
// السوكيت الحيّ فوراً — راجع تعليقها الكامل أعلى verifySocketToken (البند الأمني #1)
module.exports.forceDisconnectUserSocket = forceDisconnectUserSocket;
// ✅ تُصدَّر فقط لاختبارات مراجعة أمنية (redteam-audit-1، البند #1) — راجع
// __tests__/socketAuth.security.test.js؛ لا مستهلك إنتاجي خارج io.use(verifySocketToken) هنا
module.exports.verifySocketToken = verifySocketToken;
module.exports.isRoomEventRateLimited = isRoomEventRateLimited; // ✅ تُصدَّر فقط لاختبارات redteam-audit-1 البند #7
module.exports.shouldAnnounceFanClubEntrance = shouldAnnounceFanClubEntrance; // ✅ تُصدَّر فقط لاختبارات نافذة عدم تكرار إعلان الدخول
module.exports.broadcastUserFrameChange = broadcastUserFrameChange;
// ✅ تُستخدَم من واجهات REST (voiceRoomController) لتضمين المجموع التراكمي الحالي لكل
// مستخدم جالس ضمن لقطة حالة الغرفة الأولى (قبل أي حدث Socket حي) — راجع roomSupportTally أعلاه
module.exports.getRoomSupportTotal = getRoomSupportTotal;
// ✅ تُصدَّر فقط لاختبارات Part 1.5 (إصلاح تعلّق إنهاء PK/تحدي المقاعد) — راجع
// __tests__/socketService.finalizeReliability.test.js؛ لا مستهلك إنتاجي خارج هذا الملف نفسه
module.exports.finalizeActiveBattle = finalizeActiveBattle;
// ✅ تُستخدَم من voiceRoomController (getRoomById) لبناء activeSeatChallenge بنفس الشكل
// الغني المبثوث لحظياً بالضبط (mode/punishment/participants.score/accepted...) — مصدر واحد
// للشكل بدل تكراره محلياً بالمتحكّم
module.exports.buildSeatChallengeSnapshot = buildSeatChallengeSnapshot;
module.exports.claimBattleForFinalize = claimBattleForFinalize;
module.exports.sweepOverdueBattles = sweepOverdueBattles;
module.exports.finalizeActiveSeatChallenge = finalizeActiveSeatChallenge;
module.exports.claimSeatChallengeForFinalize = claimSeatChallengeForFinalize;
module.exports.sweepOverdueSeatChallenges = sweepOverdueSeatChallenges;
// ✅ تُصدَّر فقط لاختبارات مراجعة PR (إعادة محاولة تسوية الدوري الدورية)
module.exports.retryFailedLeagueSettlements = retryFailedLeagueSettlements;
module.exports.retryOneLeagueSettlement = retryOneLeagueSettlement;
// ✅ تُصدَّر فقط لاختبارات مراجعة PR (موثوقية إنهاء البث التلقائي، البند 4-5) — راجع
// __tests__/socketService.hostDisconnectSweep.test.js؛ لا مستهلك إنتاجي خارج هذا الملف نفسه
module.exports.markHostDisconnected = markHostDisconnected;
module.exports.clearHostDisconnected = clearHostDisconnected;
module.exports.sweepDisconnectedHostBroadcasts = sweepDisconnectedHostBroadcasts;
// ✅ room-ux-v2: تُستخدَم من واجهة REST الجديدة (voiceRoomController.getRoomViewers) لبناء
// نافذة "الحاضرون" بنافذة المشاهدين — نفس مصدر عدّاد المشاهدين اللحظي بالضبط، لا قائمة منفصلة
module.exports.getRoomViewers = getRoomViewers;
module.exports.countQualifyingListeners = countQualifyingListeners;
module.exports.runLiveHoursTick = runLiveHoursTick;
module.exports.openLiveSession = openLiveSession;
module.exports.closeLiveSession = closeLiveSession;
