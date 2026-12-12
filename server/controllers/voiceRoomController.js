const mongoose = require('mongoose');
// ✅ room-ux-v2: getRoomViewers (الدالة الحقيقية بـsocketService) تُستورَد بلقب مختلف هنا
// (getLiveRoomViewers) لتفادي تعارض الاسم مع exports.getRoomViewers بهذا الملف نفسه (واجهة
// REST الجديدة أدناه — ليست نفس الدالة، بل تستخدمها كمصدر بيانات لحظي)
const { getRoomSupportTotal, buildSeatChallengeSnapshot, getRoomViewers: getLiveRoomViewers } = require('../services/socketService');
const VoiceRoom = require('../models/VoiceRoom');
const Message = require('../models/Message');
const User = require('../models/User');
const RoomBattle = require('../models/RoomBattle');
const SeatChallenge = require('../models/SeatChallenge');
const GiftLog = require('../models/GiftLog');
const walletService = require('../utils/walletService');

// =====================================================
// ✅ GET /api/voice-room/ice-servers — إعدادات خوادم ICE (STUN/TURN) لاتصالات الصوت الحي
// (WebRTC) — سبب جوهري لعطل الصوت بين مستخدمَين خلف شبكتَين/دولتَين مختلفتين: STUN وحده
// (السابق) يكفي فقط عندما تسمح شبكة الطرفين باتصال مباشر (NAT بسيط)؛ خلف NAT متماثل
// (شائع بشبكات الجوال/الشركات، وأكثر احتمالاً بين شبكتين/دولتين مختلفتين) يفشل الاتصال
// المباشر تماماً ولا ينقذه إلا خادم TURN يُعيد توجيه الوسائط كوسيط. القيم تُقرأ من متغيرات
// بيئة الخادم (TURN_URLS مفصولة بفواصل + TURN_USERNAME + TURN_CREDENTIAL) لو أراد المشروع
// حساب TURN مخصّصاً موثوقاً للإنتاج؛ بدونها يُستخدم احتياطي مجاني عام (Open Relay Project —
// بيانات اعتماد مشتركة منشورة رسمياً من مزوّدها metered.ca للاستخدام المفتوح بلا تسجيل).
// 🐛 هذا الاحتياطي المشترك ثبت عملياً أنه غير موثوق دائماً (سعته محدودة ومُتقاسَمة مع تطبيقات
// أخرى حول العالم تستخدم نفس بيانات الاعتماد العامة تماماً) — الحل الحقيقي طويل الأمد هو
// حساب TURN مخصّص مجاني بالكامل: التسجيل بـhttps://dashboard.metered.ca/signup يمنح 20GB
// مجاناً شهرياً بحساب خاص (لا مشاركة سعته مع أحد)، ثم تُضبَط متغيرات البيئة الثلاثة أعلاه
// بقيم ذاك الحساب على Railway — تغيير إعداد بحت، بلا أي تعديل كود إضافي مطلوب
// =====================================================
// ✅ تحذير مرة واحدة عند إقلاع الخادم (وليس بكل طلب) — يوضّح بسجلات Railway مباشرة هل هذي
// النسخة تعتمد على TURN مخصّص موثوق أو على الاحتياطي المجاني المشترك (Open Relay Project)
// الذي ثبت بالاختبار الفعلي أنه غير موثوق دائماً (سعته محدودة ومشتركة مع تطبيقات أخرى حول
// العالم) — أول شيء يُتحقَّق منه عند تكرار شكوى "الصوت لا يعمل بين شبكات مختلفة"
if (!process.env.TURN_URLS || !process.env.TURN_USERNAME || !process.env.TURN_CREDENTIAL) {
    console.warn('[VOICE] ⚠️ لا يوجد خادم TURN مخصّص مضبوط (TURN_URLS/TURN_USERNAME/TURN_CREDENTIAL) — سيُستخدم الاحتياطي المجاني المشترك (Open Relay Project)، وهو غير مضمون الموثوقية دائماً. للحصول على صوت موثوق بين شبكات مختلفة: أنشئ حساباً مجانياً بـhttps://dashboard.metered.ca/signup (20GB مجاناً شهرياً) واضبط متغيرات البيئة الثلاثة أعلاه بقيم حسابك');
}
// 🐛 إصلاح جوهري: قيمة TURN_URLS كانت تُستخدم كما هي بلا أي تحقق — أي خطأ لصق بسيط بلوحة
// متغيرات البيئة (مسافة زائدة تُفسَد لاحقاً، أو رابط بمعامل غير "transport" أو بقيمة نقل
// غير udp/tcp) كان يمر للعميل كما هو، فيرمي `new RTCPeerConnection(...)` استثناءً متزامناً
// ("ICE server parsing failed") يمنع تكوين أي اتصال صوتي بالكامل — أسوأ من عدم ضبط TURN
// إطلاقاً. الآن نتحقق من كل رابط صراحة قبل إرساله؛ أي رابط غير صالح يُستبعَد وحده (لا يُسقط
// الإعداد بالكامل)، مع تحذير بالسجلات يوضّح بالضبط أي رابط كان المشكلة
const VALID_TURN_URL_PATTERN = /^(turn|turns|stun):[^?]+(\?transport=(udp|tcp))?$/i;
function sanitizeTurnUrls(rawUrls) {
    const valid = [];
    const rejected = [];
    rawUrls.forEach(u => {
        if (VALID_TURN_URL_PATTERN.test(u)) valid.push(u);
        else rejected.push(u);
    });
    if (rejected.length > 0) {
        console.warn(`[VOICE] ⚠️ ${rejected.length} رابط TURN بمتغير TURN_URLS غير صالح واستُبعِد (تحقّق من القيمة بلوحة Railway — لا مسافات/أحرف زائدة، وصيغة المعامل ?transport=udp أو ?transport=tcp فقط):`, rejected);
    }
    return valid;
}

exports.getIceServers = (req, res) => {
    const iceServers = [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' }
    ];

    const turnUrlsEnv = (process.env.TURN_URLS || '').trim();
    if (turnUrlsEnv && process.env.TURN_USERNAME && process.env.TURN_CREDENTIAL) {
        const urls = sanitizeTurnUrls(turnUrlsEnv.split(',').map(u => u.trim()).filter(Boolean));
        if (urls.length > 0) {
            iceServers.push({ urls, username: process.env.TURN_USERNAME, credential: process.env.TURN_CREDENTIAL });
        }
    } else {
        iceServers.push(
            { urls: 'turn:openrelay.metered.ca:80', username: 'openrelayproject', credential: 'openrelayproject' },
            { urls: 'turn:openrelay.metered.ca:443', username: 'openrelayproject', credential: 'openrelayproject' },
            { urls: 'turn:openrelay.metered.ca:443?transport=tcp', username: 'openrelayproject', credential: 'openrelayproject' }
        );
    }

    res.status(200).json({ status: 'success', iceServers });
};

// ✅ لقطة معركة PK الحالية لغرفة معينة (معلّقة أو فعلية) — تُستخدم لعرض شريط المعركة
// فوراً عند فتح/إعادة فتح شاشة الغرفة، دون انتظار حدث Socket قد يكون فات وقته. تشمل الآن
// "سجل العقد" لكل غرفة، وتأثيرات القفاز/الضباب الفعّالة حالياً (لتستعيد الواجهة عدّادات
// التنازل الصحيحة بعد إعادة تحميل الصفحة)، ونقاط تُعتَّم حسب الجمهور (roomId) تماماً كبثّ
// pk-score-update الحي — صفحة أُعيد تحميلها أثناء ضباب فعّال يجب ألا ترى القيمة الحقيقية
async function getActiveBattleSnapshot(roomId) {
    const battle = await RoomBattle.getOpenForRoomPopulated(roomId);
    if (!battle) return null;
    const side = battle.roomA._id.toString() === roomId.toString() ? 'A' : 'B';
    const audience = battle.status === 'active' ? battle.buildAudiencePayload(side) : { scoreA: battle.scoreA, scoreB: battle.scoreB, fogged: { A: false, B: false } };
    const [recordA, recordB, topSupportersA, topSupportersB] = await Promise.all([
        VoiceRoom.getPkRecord(battle.roomA._id),
        VoiceRoom.getPkRecord(battle.roomB._id),
        battle.topSupporters('A'),
        battle.topSupporters('B')
    ]);
    const now = Date.now();
    const activeEffects = (battle.effects || [])
        .filter(e => new Date(e.expiresAt).getTime() > now)
        .map(e => ({ type: e.type, side: e.side, thrownBy: { id: e.user.toString(), username: e.username }, expiresAt: e.expiresAt }));
    return {
        battleId: battle._id,
        status: battle.status,
        roomA: { id: battle.roomA._id, name: battle.roomA.name, coverImage: battle.roomA.coverImage },
        roomB: { id: battle.roomB._id, name: battle.roomB.name, coverImage: battle.roomB.coverImage },
        ...audience,
        durationSeconds: battle.durationSeconds,
        endsAt: battle.endsAt,
        recordA, recordB,
        activeEffects,
        topSupportersA, topSupportersB
    };
}

// ✅ لقطة تحدي الأعضاء الفعلي الحالي (لو موجود) — نفس فكرة لقطة معركة PK أعلاه، يعرض شريط
// التحدي فوراً لمن يفتح/يعيد فتح شاشة الغرفة أثناء تحدٍ جارٍ، بلا انتظار حدث Socket فائت
async function getActiveSeatChallengeSnapshot(roomId) {
    const challenge = await SeatChallenge.getActiveForRoomPopulated(roomId);
    if (!challenge) return null;
    // ✅ نفس الشكل الغني المبثوث لحظياً بالضبط (mode/punishment/participants.score...) —
    // مصدر واحد للشكل (راجع buildSeatChallengeSnapshot بـsocketService.js)
    return buildSeatChallengeSnapshot(challenge);
}

// ✅ قائمة المطرودين من الغرفة بأسماء/صور واضحة (للمضيف/المسؤولين فقط) — تسمح بمراجعتهم
// وإلغاء طرد أحدهم بالخطأ دون انتظار إنهاء البث بالكامل لإعادة فتحه من جديد
async function getKickedUsersSnapshot(room) {
    if (!room.kickedUsers.length) return [];
    const User = require('../models/User');
    const ids = room.kickedUsers.map(k => k.user);
    const users = await User.find({ _id: { $in: ids } }).select('username profileImage').lean();
    const userMap = new Map(users.map(u => [u._id.toString(), u]));
    return room.kickedUsers
        .map(k => {
            const u = userMap.get(k.user.toString());
            if (!u) return null;
            return { id: u._id, username: u.username, profileImage: u.profileImage, kickedAt: k.kickedAt };
        })
        .filter(Boolean)
        .reverse(); // الأحدث طرداً أولاً
}

// =====================================================
// ✅ كتالوج خلفيات الغرفة — خلفية مجانية دائمة + خلفيات مدفوعة (10 كوينز / 5 أيام)
// =====================================================
const FREE_DEFAULT_BACKGROUND = 'https://res.cloudinary.com/dntlt5xry/image/upload/v1790798203/voice_room_background.png';
// 🛡️ دفتر الأستاذ (feat/wallet-ledger-v1 — إعادة تسمية ×10): كل سعر ×10 بالضبط بالتزامن مع
// تضخيم كل أسعار الكوينز ×10 — نفس القيمة الحقيقية بالدولار بالضبط
const PREMIUM_BACKGROUNDS = [
    { id: 'bg_galaxy', url: 'https://images.unsplash.com/photo-1502134249126-9f3755a50d78?w=800&q=60', price: 100 },
    { id: 'bg_neon', url: 'https://images.unsplash.com/photo-1493246507139-91e8fad9978e?w=800&q=60', price: 100 },
    { id: 'bg_gold', url: 'https://images.unsplash.com/photo-1518998053901-5348d3961a04?w=800&q=60', price: 100 },
    { id: 'bg_ocean', url: 'https://images.unsplash.com/photo-1441974231531-c6227db76b6e?w=800&q=60', price: 100 },
    { id: 'bg_desert', url: 'https://images.unsplash.com/photo-1509316975850-ff9c5deb0cd9?w=800&q=60', price: 100 },
    { id: 'bg_forest', url: 'https://images.unsplash.com/photo-1441974231531-c6227db76b6e?w=800&q=60', price: 100 }
];
const BACKGROUND_DAYS = 5;

// =====================================================
// ✅ GET /api/voice-room/rooms — قائمة التصفح (الرسمية + غرف المستخدمين)
// =====================================================
exports.listRooms = async (req, res) => {
    try {
        const { search, sort, page, limit } = req.query;
        const result = await VoiceRoom.listRooms({
            search,
            sort: sort === 'active' ? 'active' : 'newest',
            page,
            limit
        });
        res.json({ status: 'success', ...result });
    } catch (error) {
        res.status(500).json({ status: 'error', message: error.message });
    }
};

// =====================================================
// ✅ GET /api/voice-room/rankings — أقوى 10 غرف (منصّة تتويج) بأكبر متابعين+دعم معاً
// =====================================================
exports.getRoomRankings = async (req, res) => {
    try {
        const rooms = await VoiceRoom.getTopRankedRooms(10);
        res.json({ status: 'success', rooms });
    } catch (error) {
        res.status(500).json({ status: 'error', message: error.message });
    }
};

// =====================================================
// ✅ GET /api/voice-room/my-room — غرفتي الخاصة إن وُجدت (لتوجيه أيقونة الإنشاء مباشرة إليها)
// =====================================================
exports.getMyRoom = async (req, res) => {
    try {
        const room = await VoiceRoom.findOne({ host: req.user.id, status: 'active' }).select('-password -seats');
        res.json({ status: 'success', room: room ? { id: room._id, name: room.name, coverImage: room.coverImage, seatCount: room.seatCount, isPrivate: room.isPrivate, isOfficial: false, isLive: room.isLive, roomCode: room.roomCode || null, host: req.user.id } : null });
    } catch (error) {
        res.status(500).json({ status: 'error', message: error.message });
    }
};

// =====================================================
// ✅ POST /api/voice-room/rooms — إنشاء غرفة صوتية جديدة (اسم + غلاف فقط أول مرة —
// بقية الإعدادات (خصوصية/عدد مقاعد/تصنيف) تُعدَّل لاحقاً من إعدادات المضيف داخل غرفته)
// =====================================================
exports.createRoom = async (req, res) => {
    try {
        const { name, coverImage } = req.body;

        // 🛡️ تحقق صارم من كل مدخل — لا نثق بأي شيء قادم من العميل مهما بدا الشكل بالواجهة سليماً
        const cleanName = String(name || '').trim();
        if (!cleanName || cleanName.length < 2 || cleanName.length > 22) {
            return res.status(400).json({ status: 'fail', message: 'اسم الغرفة يجب أن يكون بين 2 و22 حرفاً' });
        }

        // 🛡️ غرفة واحدة فقط لكل مستخدم — أيقونة الإنشاء تأخذه مباشرة لغرفته لو عنده وحدة أصلاً
        const existingRoom = await VoiceRoom.findOne({ host: req.user.id, status: 'active' });
        if (existingRoom) {
            return res.status(400).json({ status: 'fail', message: 'لديك غرفة بالفعل — لا يمكن إنشاء أكثر من غرفة واحدة' });
        }

        // 🛡️ الغلاف: من قائمة جاهزة فقط حالياً (لا يوجد رفع ملفات بعد) — يمنع إدخال روابط عشوائية
        const presetCovers = [
            'https://images.unsplash.com/photo-1470225620780-dba8ba36b745?w=400&q=60',
            'https://images.unsplash.com/photo-1614850523459-c2f4c699c52e?w=400&q=60',
            'https://images.unsplash.com/photo-1470813740244-df37b8c1edcb?w=400&q=60',
            'https://images.unsplash.com/photo-1533158307587-828f0a76ef46?w=400&q=60',
            'https://images.unsplash.com/photo-1478760329108-5c3ed9d495a0?w=400&q=60',
            'https://images.unsplash.com/photo-1506318137071-a8e063b4bec0?w=400&q=60'
        ];
        const cleanCover = presetCovers.includes(coverImage) ? coverImage : presetCovers[0];

        const room = await VoiceRoom.createRoom({
            hostId: req.user.id,
            name: cleanName,
            description: '',
            coverImage: cleanCover,
            category: 'chat',
            seatCount: 9,
            isPrivate: false,
            password: undefined
        });

        // ✅ الغرفة "مباشرة" فوراً عند الإنشاء (isLive افتراضياً) — تظهر فوراً لكل من يتصفح
        // قائمة الغرف بلا حاجة لتنقل أو تحديث صفحة (نفس آلية بدء بث غرفة موجودة مسبقاً)
        if (req.io) {
            req.io.emit('room-went-live', {
                room: {
                    id: room._id.toString(),
                    name: room.name,
                    description: room.description,
                    coverImage: room.coverImage,
                    host: { _id: req.user.id, username: req.user.username, profileImage: req.user.profileImage },
                    category: room.category,
                    seatCount: room.seatCount,
                    isOfficial: false,
                    isPrivate: room.isPrivate,
                    roomCode: room.roomCode,
                    occupied: 1,
                    createdAt: room.createdAt
                }
            });
        }

        res.status(201).json({
            status: 'success',
            room: { id: room._id, name: room.name, coverImage: room.coverImage, seatCount: room.seatCount, isPrivate: room.isPrivate, roomCode: room.roomCode }
        });
    } catch (error) {
        res.status(500).json({ status: 'error', message: error.message });
    }
};

// =====================================================
// ✅ GET /api/voice-room/rooms/:id — حالة غرفة محددة بمعرّفها
// =====================================================
exports.getRoomById = async (req, res) => {
    try {
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
            return res.status(400).json({ status: 'fail', message: 'معرّف غرفة غير صالح' });
        }
        // نحتاج +password لو الغرفة خاصة للتحقق يدوياً، ثم نزيله قبل الإرسال للعميل أبداً
        const room = await VoiceRoom.findOne({ _id: req.params.id, status: 'active' })
            .select('+password')
            .populate('seats.user', 'username profileImage activeFrameClass isAdmin')
            .populate('host', 'username profileImage activeFrameClass')
            .populate('moderators', 'username profileImage activeFrameClass')
            .populate('handRaises.user', 'username profileImage activeFrameClass');
        if (!room) {
            return res.status(404).json({ status: 'fail', message: 'الغرفة غير موجودة أو أُغلقت' });
        }

        // ✅ يسقط الخلفية المدفوعة تلقائياً لو انتهت مدتها قبل إرسال الرد
        await room.checkBackgroundExpiry();

        // ✅ ترقية ذاتية لغرف أُنشئت قبل إضافة نظام الآيدي القصير — مرة واحدة فقط لكل غرفة قديمة
        if (!room.isOfficial && !room.roomCode) {
            room.roomCode = await VoiceRoom.generateRoomCode();
            await room.save();
        }

        const isHost = room.host && room.host._id.toString() === req.user.id;
        // 🛡️ fix/bubble-frames-v2 (bug #3 — "room admins cannot remove a user from a seat"):
        // الجذر الحقيقي — .populate('moderators', ...) أعلاه يجعل كل عنصر مستنداً كاملاً (id/
        // username/...) لا ObjectId خاماً؛ m.toString() على مستند كامل لا يُعيد معرّفه أبداً
        // (ينحدر لـ"[object Object]" الافتراضي)، فتبقى isModerator=false لأي مسؤول مساعد حقيقي
        // دوماً — myRole تصل العميل 'guest' فيختفي زر "طرد"/"إنزال" من ورقة الملف الشخصي كلياً،
        // رغم أن التحقّق الفعلي بـhost-kick-seat (canModerate، على مستند غير مُرفَق) كان سليماً
        // طوال الوقت. نفس نمط isHost أعلاه بالضبط (._id.toString() لا .toString() المباشر)
        const isModerator = room.moderators.some(m => m._id.toString() === req.user.id);

        // 🛡️ مستخدم مطرود من هذي الغرفة بالكامل (وليس فقط من مقعد) — يُمنع من الدخول إطلاقاً
        // حتى يُنهي المضيف البث ويبدأ جلسة جديدة (kickedUsers تُفرَّغ تلقائياً حينها، انظر
        // VoiceRoom.startBroadcast)؛ فحص أولوية قبل أي شيء آخر — حتى قبل حالة القفل/الخصوصية
        if (!room.isOfficial && !isHost && room.isUserKicked(req.user.id)) {
            return res.status(403).json({ status: 'fail', message: 'تم طردك من هذي الغرفة من قِبل الإدارة', kicked: true });
        }

        // 🛡️ مراجعة واقع-جهاز حقيقي (fix/back-everywhere-ended-room): غرفة مستخدم غير مباشرة
        // حالياً (انتهى بثها) — بما فيها المضيف نفسه الآن (كان يُستثنى هنا، فيتلقّى العميل رداً
        // ناجحاً فيُعيد بدء البث تلقائياً فوراً — أي إعادة تحميل لرابط غرفته بعد إنهاء بثّه
        // تُعيد فتحه قسراً دون أي فعل صريح منه). الخادم مصدر الحقيقة الوحيد الآن: "غير مباشر"
        // تعني "انتهى البث" لأي زائر كان، المضيف بلا استثناء — يبدأ بثاً جديداً عبر فعل صريح فقط
        // (أيقونة الإنشاء → startMyBroadcastAndEnter بـapp.js، تُرسِل host-start-broadcast أولاً
        // وتنتظر تأكيده قبل محاولة الدخول هنا من جديد)
        if (!room.isOfficial && !room.isLive) {
            return res.status(404).json({ status: 'fail', message: 'انتهى البث المباشر بهذي الغرفة', broadcastEnded: true });
        }

        // 🛡️ غرفة مقفولة بالكامل — لا يدخلها أحد غير المضيف/المسؤولين (منفصل عن حماية كلمة المرور)
        if (room.isLocked && !isHost && !isModerator) {
            return res.status(403).json({ status: 'fail', message: 'هذه الغرفة مقفلة حالياً من المضيف' });
        }

        // 🛡️ حماية دخول الغرفة نفسها بكلمة مرور (وليس فقط الجلوس على مقعد) — لا يشمل المضيف/المسؤولين
        if (room.isPrivate && !isHost && !isModerator) {
            const suppliedPassword = req.query.password || '';
            if (!suppliedPassword || suppliedPassword !== room.password) {
                return res.status(403).json({ status: 'fail', message: 'كلمة مرور الغرفة غير صحيحة', requiresPassword: true });
            }
        }

        // 🛡️ feat/fanclub-v2-ui: دفعة واحدة لشارات نادي المعجبين لكل الجالسين بهذي اللقطة —
        // لا طلب منفصل لكل مقعد (راجع fanClubController.getFanClubBadgeMap)
        const { getFanClubBadgeMap } = require('./fanClubController');
        const seatedUserIds = room.seats.filter(s => s.user).map(s => s.user._id.toString());
        const seatBadgeMap = room.host ? await getFanClubBadgeMap(room.host._id, seatedUserIds) : new Map();

        const seats = room.seats.map(s => ({
            seatNumber: s.seatNumber,
            isLocked: s.isLocked,
            isMuted: s.isMuted,
            user: s.user ? {
                id: s.user._id,
                username: s.user.username,
                profileImage: s.user.profileImage,
                activeFrameClass: s.user.activeFrameClass,
                // ✅ طلب صريح: مجموع عداد الدعم التراكمي لهذا المستخدم بهذي الغرفة — مصدر
                // الحقيقة بالذاكرة بـsocketService (roomSupportTally)، يُضمَّن هنا كي يظهر
                // فوراً عند الدخول الأول للغرفة (لا ينتظر أول حدث Socket حي بعده فقط)
                supportTotal: getRoomSupportTotal(req.params.id, s.user._id.toString()),
                // ✅ شارة نادي معجبين مضيف هذي الغرفة (null لمن ليس عضواً به) — تغذّي شارة
                // المقعد/لون الاسم/إطار "الأسطورة" بالعميل، كلها من هذا الحقل الواحد
                fanClub: seatBadgeMap.get(s.user._id.toString()) || null
            } : null
        }));

        res.json({
            status: 'success',
            id: room._id,
            name: room.name,
            description: room.description,
            category: room.category,
            roomCode: room.roomCode || null,
            coverImage: room.coverImage,
            host: room.host,
            isOfficial: room.isOfficial,
            isPrivate: room.isPrivate,
            isLocked: room.isLocked,
            backgroundImage: room.backgroundImage,
            backgroundExpiresAt: room.backgroundExpiresAt,
            seatCount: room.seatCount,
            adminSeatCount: room.adminSeatCount,
            seats,
            moderators: room.moderators.map(m => ({ id: m._id, username: m.username, profileImage: m.profileImage })),
            myRole: isHost ? 'host' : (isModerator ? 'moderator' : 'guest'),
            isLive: room.isLive,
            chatLocked: room.chatLocked,
            followersCount: room.followers.length,
            isFollowing: room.followers.some(f => f.toString() === req.user.id),
            // ✅ نظام مستوى الغرفة — يُرسَل دائماً (حتى للضيوف، تُبنى منه شارة المستوى بالواجهة)
            level: room.isOfficial ? null : room.level,
            supportPoints: room.isOfficial ? null : room.supportPoints,
            // ✅ دعم جلسة البث الحالية فقط (يُصفَّر تلقائياً بكل بدء بث جديد) — يُعرض برأس
            // الغرفة بدل آيدي الغرفة الثابت
            sessionSupportPoints: room.isOfficial ? null : room.sessionSupportPoints,
            // ✅ أعلى 3 داعمين بهذي الجلسة — يُرسَل مع لقطة الحالة الأولى فيظهر الودجت فوراً
            // عند الدخول حتى بلا انتظار هدية جديدة بعدها (التحديث الحي يأتي لاحقاً عبر السوكيت)
            topSupporters: room.isOfficial ? [] : await VoiceRoom.topSupportersFromMap(room.sessionSupporters),
            pointsToNextLevel: room.isOfficial ? null : VoiceRoom.pointsToNextLevel(room.supportPoints, room.level),
            levelProgressPercent: room.isOfficial ? null : VoiceRoom.levelProgressPercent(room.supportPoints, room.level),
            unlockedSeatCounts: room.isOfficial ? null : VoiceRoom.getUnlockedSeatCounts(room.level),
            // 🛡️ قائمة المطرودين لا تُرسَل إلا للمضيف/المسؤولين — بيانات إدارية داخلية بحتة
            kickedUsers: (!room.isOfficial && (isHost || isModerator))
                ? await getKickedUsersSnapshot(room)
                : [],
            // 🛡️ قائمة الكلمات المحظورة المخصّصة — للمضيف فقط (هو من يضبطها بالإعدادات)
            bannedWords: (!room.isOfficial && isHost) ? room.bannedWords : [],
            // 🛡️ قائمة طلبات الصعود لا تُرسَل إلا للمضيف/المسؤولين — لا فائدة (وربما إحراج) لبقية الحاضرين برؤيتها
            handRaises: (isHost || isModerator)
                ? room.handRaises.filter(h => h.user).map(h => ({ userId: h.user._id, username: h.user.username, profileImage: h.user.profileImage, activeFrameClass: h.user.activeFrameClass || '' }))
                : [],
            activeBattle: await getActiveBattleSnapshot(room._id),
            activeSeatChallenge: room.isOfficial ? null : await getActiveSeatChallengeSnapshot(room._id)
        });
    } catch (error) {
        res.status(500).json({ status: 'error', message: error.message });
    }
};

// =====================================================
// ✅ GET /api/voice-room/rooms/:id/analytics — تحليلات مركز المضيف (المضيف فقط):
// اتجاه الدعم أسبوعياً (آخر 7 أيام)/شهرياً (آخر 12 شهراً)/سنوياً (آخر 5 سنوات)، أكبر داعم،
// وتوزيع جنس متابعي الغرفة. 🛡️ مراجعة بعد #154 (بند 2): weekly/monthly/yearly فقط تقرأ
// LedgerEntry الآن (نفس مصدر/قاعدة aggregateReceivedBeans بـgetHostPoolSummary بالضبط —
// محصورة بالمستلِم بصرف النظر عن سياق الغرفة، تستثني الحسابات المرتبطة، حدود دمشق) — كانت
// تقرأ GiftLog.room فتعرض "لا يوجد دعم" حتى مع ألماس حقيقي مسجَّل بنفس الفترة (هدية بدردشة
// خاصة مثلاً). topSupporter/genderBreakdown مقياسان مختلفان تماماً (نشاط هذي الغرفة/متابعوها
// تحديداً، لا أرباح المضيف) وبقيا كما كانا عمداً — GiftLog.room بلا تغيير
// =====================================================
exports.getRoomAnalytics = async (req, res) => {
    try {
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
            return res.status(400).json({ status: 'fail', message: 'معرّف غرفة غير صالح' });
        }
        const room = await VoiceRoom.findById(req.params.id).select('host followers');
        if (!room) return res.status(404).json({ status: 'fail', message: 'الغرفة غير موجودة' });
        if (!room.host || room.host.toString() !== req.user.id) {
            return res.status(403).json({ status: 'fail', message: 'هذي الإحصائيات متاحة لمالك الغرفة فقط' });
        }

        const LedgerEntry = require('../models/LedgerEntry');
        const { getDayStartForDate, getMonthStartForDate } = require('../utils/poolWeek');
        const now = new Date();
        // ✅ حدود دمشق الحقيقية لكل نافذة (لا منتصف ليل الخادم المحلي/UTC) — نفس أسلوب
        // aggregateReceivedBeans: تاريخ "خام" داخل الفترة المطلوبة، ثم تطبيق بداية اليوم/الشهر
        // بتوقيت دمشق عليه عبر الدوال المُصدَّرة أصلاً من poolWeek.js
        const sevenDaysAgo = getDayStartForDate(new Date(now.getTime() - 6 * 86400000));
        const twelveMonthsAgo = getMonthStartForDate(new Date(now.getFullYear(), now.getMonth() - 11, 15));
        const fiveYearsAgo = getMonthStartForDate(new Date(now.getFullYear() - 4, 0, 15));
        const ledgerMatch = (since) => ({ user: room.host, wallet: { $in: ['beans_w', 'beans_p'] }, type: 'gift_receive', createdAt: { $gte: since }, 'meta.linked': { $ne: true } });

        const [weeklyAgg, monthlyAgg, yearlyAgg, topSupporterAgg, genderAgg] = await Promise.all([
            LedgerEntry.aggregate([
                { $match: ledgerMatch(sevenDaysAgo) },
                { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: '+03:00' } }, total: { $sum: '$delta' } } },
                { $sort: { _id: 1 } }
            ]),
            LedgerEntry.aggregate([
                { $match: ledgerMatch(twelveMonthsAgo) },
                { $group: { _id: { $dateToString: { format: '%Y-%m', date: '$createdAt', timezone: '+03:00' } }, total: { $sum: '$delta' } } },
                { $sort: { _id: 1 } }
            ]),
            LedgerEntry.aggregate([
                { $match: ledgerMatch(fiveYearsAgo) },
                { $group: { _id: { $dateToString: { format: '%Y', date: '$createdAt', timezone: '+03:00' } }, total: { $sum: '$delta' } } },
                { $sort: { _id: 1 } }
            ]),
            GiftLog.aggregate([
                { $match: { room: room._id } },
                { $group: { _id: '$sender', total: { $sum: '$totalPrice' } } },
                { $sort: { total: -1 } },
                { $limit: 1 },
                { $lookup: { from: 'users', localField: '_id', foreignField: '_id', as: 'user' } },
                { $unwind: '$user' },
                { $project: { userId: '$_id', username: '$user.username', profileImage: '$user.profileImage', activeFrameClass: '$user.activeFrameClass', total: 1 } }
            ]),
            User.aggregate([
                { $match: { _id: { $in: room.followers } } },
                { $group: { _id: '$gender', count: { $sum: 1 } } }
            ])
        ]);

        const genderBreakdown = { male: 0, female: 0 };
        genderAgg.forEach(g => {
            if (g._id === 'male') genderBreakdown.male = g.count;
            else if (g._id === 'female') genderBreakdown.female = g.count;
        });

        res.status(200).json({
            status: 'success',
            data: {
                weekly: weeklyAgg.map(d => ({ label: d._id, value: d.total })),
                monthly: monthlyAgg.map(d => ({ label: d._id, value: d.total })),
                yearly: yearlyAgg.map(d => ({ label: d._id, value: d.total })),
                topSupporter: topSupporterAgg[0] || null,
                genderBreakdown
            }
        });
    } catch (error) {
        console.error('[ERROR] in getRoomAnalytics:', error);
        res.status(500).json({ status: 'error', message: 'خطأ في الخادم' });
    }
};

// =====================================================
// ✅ GET /api/voice-room/rooms/:id/host-pool — ملخّص مسبح المضيفين الأسبوعي (مركز المضيف،
// المضيف فقط) — راجع feat/live-hours-host-center: تقدّم الشرطين (ساعات مؤهّلة/ألماس) هذا
// الأسبوع، ترتيبه، أيام متبقية، إحصائيات اليوم، رسم ساعات الأسبوع، وتقسيم ألماس الشهر
// =====================================================
// 🛡️ مراجعة #154 (بند 3): مصدر وحيد لكل أرقام "الألماس" بمركز المضيف (اليوم/الأسبوع/الشهر) —
// دفتر الأستاذ مباشرة (LedgerEntry، لا GiftLog محصورة بالغرفة ولا HostWeeklyStat.beansW/P
// التقريبية)، بنفس القاعدة دوماً: محصورة بالمستلِم (بصرف النظر عن سياق الغرفة — خلاف الرسم
// البياني القديم sessionSupportPoints/analytics المحصور بالغرفة عمداً، مقياس مختلف تماماً:
// "نشاط هذي الغرفة" لا "أرباح هذا المضيف الحقيقية")، وتستثني هدايا الحسابات المرتبطة بالمضيف
// دوماً (meta.linked) — نفس استثناء مسبح الأسبوع بالضبط، لا رقماً "كاملاً" بقاعدة مختلفة.
// 🛡️ مراجعة #154 (بند 4): هذا استعلام حيّ من دفتر الأستاذ نفسه — وليس HostWeeklyStat.beansW/P
// (عدّاد يُحدَّث بعد التزام المعاملة لا ضمنها، راجع تعليق HostWeeklyStat.js) — فهو الرقم الصحيح
// للعرض الآن؛ أي PR توزيع مستقبلي يجب أن يُعيد نفس هذا الاستعلام لحساب المبلغ الفعلي القابل
// للتوزيع، لا أن يثق بعدّاد HostWeeklyStat المُقرَّب
async function aggregateReceivedBeans(hostId, since) {
    const LedgerEntry = require('../models/LedgerEntry');
    const rows = await LedgerEntry.aggregate([
        { $match: { user: hostId, wallet: { $in: ['beans_w', 'beans_p'] }, type: 'gift_receive', createdAt: { $gte: since }, 'meta.linked': { $ne: true } } },
        { $group: { _id: '$wallet', total: { $sum: '$delta' } } }
    ]);
    const out = { beans_w: 0, beans_p: 0 };
    rows.forEach(r => { out[r._id] = r.total; });
    return out;
}

// ✅ نفس قاعدة aggregateReceivedBeans أعلاه بالضبط (محصورة بالمستلِم بصرف النظر عن الغرفة،
// الحسابات المرتبطة بالمضيف مستبعدة) — بدونها كان "أكبر الداعمين هذا الأسبوع" يعرض شخصاً
// قد لا يظهر إطلاقاً برقم "ألماس الأسبوع" أعلاه (هدية بدردشة خاصة)، أو حساباً مرتبطاً بالمضيف
// لا يُفترَض ظهوره كداعم إطلاقاً. مرشّحون أكثر من المطلوب (limit+10) يُجمَعون أولاً عبر GiftLog
// (المصدر الوحيد الذي يحمل هوية المُرسِل) ثم تُستبعَد مجموعة المضيف منهم بنداء ربط واحد فقط
async function getTopSupportersExcludingLinked(hostId, since, limit = 3) {
    const linkageService = require('../utils/linkageService');
    const candidates = await GiftLog.aggregate([
        { $match: { receiver: hostId, sender: { $ne: hostId }, createdAt: { $gte: since } } },
        { $group: { _id: '$sender', total: { $sum: '$totalPrice' } } },
        { $sort: { total: -1 } },
        { $limit: limit + 10 },
        { $lookup: { from: 'users', localField: '_id', foreignField: '_id', as: 'user' } },
        { $unwind: '$user' },
        { $project: { userId: '$_id', username: '$user.username', profileImage: '$user.profileImage', activeFrameClass: '$user.activeFrameClass', total: 1 } }
    ]);
    if (candidates.length === 0) return [];
    const hostIdStr = hostId.toString();
    const groupKey = await linkageService.groupLinkedAccounts([hostIdStr, ...candidates.map(c => c.userId.toString())]);
    const hostGroup = groupKey.get(hostIdStr);
    return candidates.filter(c => groupKey.get(c.userId.toString()) !== hostGroup).slice(0, limit);
}

exports.getHostPoolSummary = async (req, res) => {
    try {
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
            return res.status(400).json({ status: 'fail', message: 'معرّف غرفة غير صالح' });
        }
        const room = await VoiceRoom.findById(req.params.id).select('host');
        if (!room) return res.status(404).json({ status: 'fail', message: 'الغرفة غير موجودة' });
        if (!room.host || room.host.toString() !== req.user.id) {
            return res.status(403).json({ status: 'fail', message: 'هذي الإحصائيات متاحة لمالك الغرفة فقط' });
        }
        const hostId = room.host;

        const HostDailyStat = require('../models/HostDailyStat');
        const LiveSession = require('../models/LiveSession');
        const Follow = require('../models/Follow');
        const SystemSettings = require('../models/SystemSettings');
        const { getCurrentWeekBounds, getCurrentMonthStart, getCurrentDayStart } = require('../utils/poolWeek');

        const { weekStart, weekEnd } = getCurrentWeekBounds();
        const monthStart = getCurrentMonthStart();
        const dayStart = getCurrentDayStart();
        const now = new Date();

        // 🛡️ مراجعة #155: HostDailyStat هو مصدر الحقيقة الوحيد للساعات — مجموع الأسبوع ورسمه
        // البياني كلاهما من نفس هذي السبعة أيام بالضبط، لا مصدرين مختلفين كما كان سابقاً
        // (LiveSession مُجمَّعة بيوم *بداية* الجلسة كانت تتعارض بصمت مع HostWeeklyStat.qualifiedSeconds
        // لأي جلسة تعبر منتصف الليل، أو حين لا توجد جلسة مطابقة أصلاً — راجع مراجعة #155).
        // "دعم تراكمي" أعلى الصفحة (lifetimeBeans) و"المستوى" (hostLevel) من نفس قاعدة أرقام
        // الألماس الأخرى بالضبط (aggregateReceivedBeans) و req.user.level الحقيقي — لا حقل
        // مستوى/دعم الغرفة (room.level/room.supportPoints) المستقل تماماً عن أرباح المضيف الفعلية
        const [settings, dailyStats, newFollowersToday, todaySessions, todayBeans, weekBeans, monthBeans, lifetimeBeans, weekTopSupporters] = await Promise.all([
            SystemSettings.getSettings(),
            HostDailyStat.find({ host: hostId, day: { $gte: weekStart, $lte: weekEnd } }).select('day qualifiedSeconds').lean(),
            Follow.countDocuments({ followee: hostId, createdAt: { $gte: dayStart } }),
            LiveSession.find({ host: hostId, startedAt: { $gte: dayStart } }).select('peakListeners').lean(),
            aggregateReceivedBeans(hostId, dayStart),
            aggregateReceivedBeans(hostId, weekStart),
            aggregateReceivedBeans(hostId, monthStart),
            aggregateReceivedBeans(hostId, new Date(0)),
            getTopSupportersExcludingLinked(hostId, weekStart, 3)
        ]);

        // ✅ توزيع ساعات الأسبوع على أيامه (الأحد=0 ... السبت=6) — day كلّها لحظات منتصف ليل
        // دمشقية UTC حقيقية (راجع getDayStartForDate)، فالفارق عن weekStart بالأيام هو الفهرس مباشرة
        const weeklyBarsSeconds = [0, 0, 0, 0, 0, 0, 0];
        let myQualifiedSeconds = 0, todayLiveSeconds = 0;
        for (const d of dailyStats) {
            const dayIdx = Math.round((d.day.getTime() - weekStart.getTime()) / 86400000);
            if (dayIdx < 0 || dayIdx > 6) continue;
            weeklyBarsSeconds[dayIdx] += d.qualifiedSeconds || 0;
            myQualifiedSeconds += d.qualifiedSeconds || 0;
            if (d.day.getTime() === dayStart.getTime()) todayLiveSeconds = d.qualifiedSeconds || 0;
        }
        const todayPeakListeners = todaySessions.reduce((max, s) => Math.max(max, s.peakListeners || 0), 0);

        const beansThisWeek = weekBeans.beans_w + weekBeans.beans_p;
        // ✅ رتبتك بين كل المضيفين — نفس مصدر الساعات الوحيد (HostDailyStat)، مُجمَّعاً عبر كل
        // المضيفين لهذا الأسبوع بدل عدّاد HostWeeklyStat.qualifiedSeconds المحذوف
        const higherRankedCount = await HostDailyStat.aggregate([
            { $match: { day: { $gte: weekStart, $lte: weekEnd } } },
            { $group: { _id: '$host', total: { $sum: '$qualifiedSeconds' } } },
            { $match: { total: { $gt: myQualifiedSeconds } } },
            { $count: 'n' }
        ]);
        const rank = (higherRankedCount[0]?.n || 0) + 1;
        const daysLeft = Math.max(0, Math.ceil((weekEnd.getTime() - now.getTime()) / 86400000));

        res.status(200).json({
            status: 'success',
            data: {
                hostLevel: req.user.level || 1,
                lifetimeBeans: lifetimeBeans.beans_w + lifetimeBeans.beans_p,
                pool: {
                    qualifiedHours: Math.round((myQualifiedSeconds / 3600) * 100) / 100,
                    minHours: settings.poolMinHours,
                    beansThisWeek,
                    minBeans: settings.poolMinBeans,
                    minListeners: settings.poolMinListeners,
                    daysLeft,
                    rank,
                    qualified: myQualifiedSeconds >= settings.poolMinHours * 3600 && beansThisWeek >= settings.poolMinBeans
                },
                today: {
                    liveSeconds: todayLiveSeconds,
                    peakListeners: todayPeakListeners,
                    beans: todayBeans.beans_w + todayBeans.beans_p,
                    newFollowers: newFollowersToday
                },
                weeklyHoursChart: weeklyBarsSeconds.map(sec => Math.round((sec / 3600) * 100) / 100),
                monthBeans: {
                    withdrawable: monthBeans.beans_w,
                    free: monthBeans.beans_p
                },
                topSupportersThisWeek: weekTopSupporters
            }
        });
    } catch (error) {
        console.error('[ERROR] in getHostPoolSummary:', error);
        res.status(500).json({ status: 'error', message: 'خطأ في الخادم' });
    }
};

// =====================================================
// ✅ PATCH /api/voice-room/rooms/:id — تعديل إعدادات الغرفة (المضيف فقط)
// =====================================================
exports.updateRoom = async (req, res) => {
    try {
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
            return res.status(400).json({ status: 'fail', message: 'معرّف غرفة غير صالح' });
        }
        const room = await VoiceRoom.findOne({ _id: req.params.id, status: 'active' });
        if (!room) {
            return res.status(404).json({ status: 'fail', message: 'الغرفة غير موجودة' });
        }
        // 🛡️ المضيف فقط يعدّل إعدادات الغرفة (وليس المسؤولون المساعدون — صلاحياتهم محصورة بإدارة المقاعد)
        if (!room.host || room.host.toString() !== req.user.id) {
            return res.status(403).json({ status: 'fail', message: 'لا تملك صلاحية تعديل هذه الغرفة' });
        }

        const { name, description, isPrivate, password, isLocked, kickAll, seatCount, bannedWords } = req.body;

        if (name !== undefined) {
            const cleanName = String(name).trim();
            if (!cleanName || cleanName.length < 2 || cleanName.length > 22) {
                return res.status(400).json({ status: 'fail', message: 'اسم الغرفة يجب أن يكون بين 2 و22 حرفاً' });
            }
            room.name = cleanName;
        }

        if (description !== undefined) {
            room.description = String(description).trim().slice(0, 120);
        }

        // ✅ قائمة كلمات محظورة إضافية خاصة بهذي الغرفة — طبقة مساعدة يضبطها المضيف بنفسه
        // فوق الفلتر العام؛ سقف 50 كلمة و30 حرفاً لكل كلمة يمنع إساءة استخدام الحقل نفسه
        if (bannedWords !== undefined) {
            if (!Array.isArray(bannedWords)) {
                return res.status(400).json({ status: 'fail', message: 'قائمة الكلمات المحظورة غير صالحة' });
            }
            room.bannedWords = bannedWords
                .map(w => String(w).trim().slice(0, 30))
                .filter(Boolean)
                .slice(0, 50);
        }

        if (isPrivate !== undefined) {
            const finalIsPrivate = isPrivate === true || isPrivate === 'true';
            if (finalIsPrivate) {
                // لازم كلمة مرور جديدة، أو تبقى الحالية لو الغرفة كانت خاصة أصلاً وما تغيّرت
                if (password && String(password).trim().length > 0) {
                    room.password = String(password).trim();
                } else if (!room.isPrivate) {
                    return res.status(400).json({ status: 'fail', message: 'يرجى إدخال كلمة مرور لتفعيل الخصوصية' });
                }
            } else {
                room.password = undefined;
            }
            room.isPrivate = finalIsPrivate;
        }

        // ✅ الخلفية الآن تُدار عبر نقطتي /background/shop و/background/purchase المخصصتين (تدعم الشراء والانتهاء)

        // ✅ تغيير عدد المقاعد (توسيع أو تقليص) — مربوط بمستوى الغرفة (انظر VoiceRoom.setSeatCount)
        let seatCountChanged = false;
        if (seatCount !== undefined) {
            const result = room.setSeatCount(parseInt(seatCount));
            if (!result.ok) {
                return res.status(400).json({ status: 'fail', message: result.message });
            }
            seatCountChanged = result.changed;
        }

        const io = req.app.get('socketio');

        // ✅ قفل/فتح الغرفة — طرد الجميع (إن طُلب) يتم بعد الحفظ كعملية منفصلة، وإلا فإن حفظ هذا
        // المستند سيُعيد كتابة مصفوفة المقاعد بنسخته القديمة بالذاكرة ويُلغي التفريغ عن طريق الخطأ
        let shouldKickAll = false;
        if (isLocked !== undefined) {
            const finalIsLocked = isLocked === true || isLocked === 'true';
            room.isLocked = finalIsLocked;
            shouldKickAll = finalIsLocked && (kickAll === true || kickAll === 'true');
        }

        await room.save();

        let kickedSeats = [];
        if (shouldKickAll) {
            kickedSeats = await VoiceRoom.releaseAllSeatsInRoom(room._id);
        }

        // ✅ البث بعد الحفظ: تحرير المقاعد المطرودة + إشعار كل من بالغرفة بإغلاقها لو تم طردهم
        if (io && kickedSeats.length > 0) {
            const roomIdStr = room._id.toString();
            kickedSeats.forEach(({ seatNumber, userId }) => {
                io.to(`room-chat-${roomIdStr}`).emit('user-left-seat', { roomId: roomIdStr, seatNumber, userId });
            });
            io.to(`room-chat-${roomIdStr}`).emit('room-force-closed', { roomId: roomIdStr, reason: 'locked' });
        }

        // ✅ تغيير المقاعد يظهر فوراً للجميع بالغرفة بلا حاجة للخروج والعودة — العميل يعيد جلب
        // لقطة الحالة ويُعيد رسم شبكة المقاعد بالعدد الجديد فور استقبال هذا الحدث
        if (io && seatCountChanged) {
            io.to(`room-chat-${room._id}`).emit('room-seat-count-updated', {
                roomId: room._id.toString(),
                seatCount: room.seatCount
            });
        }

        // ✅ طلب صريح: يُبث تحديث الإعلان (description) بالسوكيت — بدونه لا يرى المشاهدون
        // الحاليون الإعلان الجديد إلا بعد إعادة فتح الغرفة (كانت تصل للمضيف نفسه محلياً فقط
        // عبر استجابة هذا الطلب، بلا أي بثّ لبقية من يشاهد الغرفة بنفس اللحظة)
        if (io && description !== undefined) {
            io.to(`room-chat-${room._id}`).emit('room-description-updated', {
                roomId: room._id.toString(),
                description: room.description
            });
        }

        res.json({
            status: 'success',
            room: {
                id: room._id,
                name: room.name,
                description: room.description,
                isPrivate: room.isPrivate,
                isLocked: room.isLocked,
                backgroundImage: room.backgroundImage,
                seatCount: room.seatCount,
                level: room.level,
                supportPoints: room.supportPoints,
                unlockedSeatCounts: VoiceRoom.getUnlockedSeatCounts(room.level),
                bannedWords: room.bannedWords
            }
        });
    } catch (error) {
        res.status(500).json({ status: 'error', message: error.message });
    }
};

// =====================================================
// ✅ PATCH /api/voice-room/rooms/:id/cover — رفع صورة غلاف مخصّصة من جهاز المضيف (المضيف فقط)
// نفس نمط تحديث الصورة الشخصية بالضبط (userController.updateProfilePicture): فحص المحتوى
// الفعلي للملف بالبايتات (لا الترويسة القابلة للتزوير)، ثم رفع لـCloudinary بمجلد مخصّص
// =====================================================
exports.uploadRoomCover = async (req, res) => {
    try {
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
            return res.status(400).json({ status: 'fail', message: 'معرّف غرفة غير صالح' });
        }
        if (!req.file) {
            return res.status(400).json({ status: 'fail', message: 'الرجاء اختيار ملف صورة' });
        }

        const room = await VoiceRoom.findOne({ _id: req.params.id, status: 'active', isOfficial: { $ne: true } });
        if (!room) {
            return res.status(404).json({ status: 'fail', message: 'الغرفة غير موجودة' });
        }
        if (!room.host || room.host.toString() !== req.user.id) {
            return res.status(403).json({ status: 'fail', message: 'لا تملك صلاحية تعديل هذه الغرفة' });
        }

        const { cloudinary, deleteFromCloudinary, getPublicIdFromUrl, assertRealType } = require('../utils/cloudinary');

        // 🛡️ التحقق من المحتوى الفعلي للملف قبل رفعه (لا من الترويسة القابلة للتزوير)
        try {
            assertRealType(req.file.buffer, ['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
        } catch (typeErr) {
            return res.status(400).json({ status: 'fail', message: typeErr.message });
        }

        if (room.coverImage && room.coverImage.includes('cloudinary')) {
            const oldPublicId = getPublicIdFromUrl(room.coverImage);
            if (oldPublicId) await deleteFromCloudinary(oldPublicId);
        }

        const result = await new Promise((resolve, reject) => {
            const uploadStream = cloudinary.uploader.upload_stream(
                {
                    folder: 'battle_platform_room_covers',
                    public_id: room._id.toString(),
                    overwrite: true,
                    format: 'webp',
                    transformation: [{ width: 480, height: 270, crop: 'fill' }] // نسبة 16:9 تطابق بطاقة الغرفة بقائمة التصفح
                },
                (error, uploaded) => { if (error) reject(error); else resolve(uploaded); }
            );
            uploadStream.end(req.file.buffer);
        });

        room.coverImage = result.secure_url;
        await room.save();

        // ✅ يبث الغلاف الجديد لحظياً لكل من بالغرفة (رأس الصفحة + بطاقة معلومات الغرفة) —
        // بدون هذا كان يبقى القديم ظاهراً عند الجميع غيري حتى يعيدوا فتح الغرفة يدوياً
        if (req.io) {
            req.io.to(`room-chat-${room._id}`).emit('room-cover-updated', {
                roomId: room._id.toString(),
                coverImage: room.coverImage
            });
        }

        res.json({ status: 'success', coverImage: room.coverImage });
    } catch (error) {
        console.error('Error in uploadRoomCover:', error);
        res.status(500).json({ status: 'error', message: 'فشل رفع صورة الغلاف' });
    }
};

// =====================================================
// ✅ GET /api/voice-room/rooms/:id/messages — آخر رسائل دردشة الغرفة (حتى 50)
// =====================================================
exports.getRoomMessages = async (req, res) => {
    try {
        if (!mongoose.Types.ObjectId.isValid(req.params.id) && req.params.id !== 'main') {
            return res.status(400).json({ status: 'fail', message: 'معرّف غرفة غير صالح' });
        }
        const channel = `room-chat-${req.params.id}`;
        const messages = await Message.find({ room: channel })
            .sort({ createdAt: -1 })
            .limit(50)
            .populate('sender', 'username profileImage activeFrameClass activeBubbleCosmeticClass level')
            .lean();

        // 🛡️ feat/fanclub-v2-ui: دفعة واحدة لشارات نادي المعجبين لكل مرسلي سجل الدردشة —
        // لا طلب منفصل لكل رسالة/مرسل (راجع fanClubController.getFanClubBadgeMap)
        if (req.params.id !== 'main' && messages.length) {
            const room = await VoiceRoom.findById(req.params.id).select('host').lean();
            if (room?.host) {
                const { getFanClubBadgeMap } = require('./fanClubController');
                const senderIds = messages.filter(m => m.sender).map(m => m.sender._id.toString());
                const badgeMap = await getFanClubBadgeMap(room.host, senderIds);
                for (const m of messages) {
                    if (m.sender) m.sender.fanClub = badgeMap.get(m.sender._id.toString()) || null;
                }
            }
        }

        res.json({ status: 'success', messages: messages.reverse() });
    } catch (error) {
        res.status(500).json({ status: 'error', message: error.message });
    }
};

// =====================================================
// ✅ GET /api/voice-room — لقطة الحالة الحالية للمقاعد
// -----------------------------------------------------
// تُستدعى عند فتح واجهة الغرفة الصوتية لأول مرة، لتعرض الواجهة
// مين قاعد فعلياً على أي مقعد بدل شبكة فاضية (كان هذا مفقوداً بالكامل).
// الأحداث اللحظية (join/leave/mute) تُبث بعدها عبر Socket.IO فقط،
// بنفس نمط بقية المشروع (REST للتحميل الأولي + Socket للتحديث الحي).
// =====================================================
exports.getVoiceRoomState = async (req, res) => {
    try {
        const room = await VoiceRoom.getMainRoom();
        await room.populate('seats.user', 'username profileImage activeFrameClass isAdmin');

        const seats = room.seats.map(s => ({
            seatNumber: s.seatNumber,
            isLocked: s.isLocked,
            isMuted: s.isMuted,
            user: s.user ? {
                id: s.user._id,
                username: s.user.username,
                profileImage: s.user.profileImage,
                activeFrameClass: s.user.activeFrameClass,
                supportTotal: getRoomSupportTotal('main', s.user._id.toString())
            } : null
        }));

        res.json({
            status: 'success',
            seatCount: room.seatCount,
            adminSeatCount: room.adminSeatCount,
            seats
        });
    } catch (error) {
        res.status(500).json({ status: 'error', message: error.message });
    }
};

// =====================================================
// ✅ GET /api/voice-room/background-shop — كتالوج الخلفيات (مجانية + مدفوعة)
// =====================================================
exports.getBackgroundShop = async (req, res) => {
    res.json({
        status: 'success',
        freeDefault: FREE_DEFAULT_BACKGROUND,
        premium: PREMIUM_BACKGROUNDS,
        days: BACKGROUND_DAYS
    });
};

// =====================================================
// ✅ POST /api/voice-room/rooms/:id/background — تفعيل خلفية (مجانية فورية أو شراء مدفوعة)
// =====================================================
exports.purchaseBackground = async (req, res) => {
    try {
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
            return res.status(400).json({ status: 'fail', message: 'معرّف غرفة غير صالح' });
        }
        const room = await VoiceRoom.findOne({ _id: req.params.id, status: 'active' });
        if (!room) {
            return res.status(404).json({ status: 'fail', message: 'الغرفة غير موجودة' });
        }
        // 🛡️ المضيف فقط يغيّر خلفية غرفته
        if (!room.host || room.host.toString() !== req.user.id) {
            return res.status(403).json({ status: 'fail', message: 'لا تملك صلاحية تعديل هذه الغرفة' });
        }

        const { backgroundId } = req.body;

        // ✅ الرجوع للخلفية المجانية الافتراضية — فوري ومجاني دائماً
        if (backgroundId === 'free') {
            room.backgroundImage = null;
            room.backgroundExpiresAt = null;
            await room.save();
            return res.json({ status: 'success', backgroundImage: null, backgroundExpiresAt: null, newBalance: null });
        }

        // 🛡️ التحقق من وجود الخلفية بالكتالوج الفعلي بالسيرفر (لا نثق بسعر يرسله العميل)
        const chosen = PREMIUM_BACKGROUNDS.find(bg => bg.id === backgroundId);
        if (!chosen) {
            return res.status(400).json({ status: 'fail', message: 'خلفية غير موجودة بالمتجر' });
        }

        // 🛡️ دفتر الأستاذ (feat/wallet-ledger-v1): خصم ذرّي عبر walletService (بونص أولاً) ضمن
        // معاملة Mongo تشمل أيضاً تفعيل الخلفية بالغرفة — فشل أي خطوة يُسقِط الأخرى تلقائياً
        const session = await mongoose.startSession();
        let finalCoins = null;
        let expiresAt = null;
        let txError = null;
        try {
            await session.withTransaction(async () => {
                try {
                    const { fromBonus, fromLucky, fromPaid } = await walletService.computeCoinSpendSplit(req.user.id, chosen.price, session);
                    const idemBase = new mongoose.Types.ObjectId();
                    const entries = [];
                    if (fromBonus > 0) entries.push({ user: req.user.id, wallet: 'coins_bonus', delta: -fromBonus, type: 'purchase', refType: 'VoiceRoom', refId: room._id, idempotencyKey: `${idemBase}:bonus` });
                    if (fromLucky > 0) entries.push({ user: req.user.id, wallet: 'coins_lucky', delta: -fromLucky, type: 'purchase', refType: 'VoiceRoom', refId: room._id, idempotencyKey: `${idemBase}:lucky` });
                    if (fromPaid > 0) entries.push({ user: req.user.id, wallet: 'coins_paid', delta: -fromPaid, type: 'purchase', refType: 'VoiceRoom', refId: room._id, idempotencyKey: `${idemBase}:paid` });
                    await walletService.post(entries, session);
                } catch (err) {
                    if (err.code === 'INSUFFICIENT_FUNDS') {
                        throw Object.assign(new Error('رصيد الكوينز غير كافٍ'), { code: 'INSUFFICIENT' });
                    }
                    throw err;
                }

                const freshUser = await User.findById(req.user.id).select('coins').session(session);
                finalCoins = freshUser.coins;

                expiresAt = new Date(Date.now() + BACKGROUND_DAYS * 24 * 60 * 60 * 1000);
                room.backgroundImage = chosen.url;
                room.backgroundExpiresAt = expiresAt;
                await room.save({ session });
            });
        } catch (e) {
            txError = e;
        } finally {
            await session.endSession();
        }

        if (txError) {
            if (txError.code === 'INSUFFICIENT') return res.status(400).json({ status: 'fail', message: txError.message });
            throw txError;
        }

        res.json({
            status: 'success',
            backgroundImage: room.backgroundImage,
            backgroundExpiresAt: room.backgroundExpiresAt,
            newBalance: finalCoins
        });
    } catch (error) {
        res.status(500).json({ status: 'error', message: error.message });
    }
};

// ✅ هل يملك هذا المستخدم صلاحية الوصول الحالية لهذي الغرفة؟ — نفس معيار الدخول بـgetRoomById
// بالضبط (مضيف/مسؤول يتجاوزان أي قيد، غرفة عامة مسموحة للجميع، خاصة تتطلب كلمة المرور
// الصحيحة) — يُستخدم هنا لتقييد مسارات نتيجة PK/تحدي المقاعد "للأطراف فقط" (طلب صريح)
function userCanAccessRoom(room, userId, suppliedPassword) {
    if (!room) return false;
    const isHost = room.host && room.host.toString() === userId;
    const isModerator = (room.moderators || []).some(m => m.toString() === userId);
    if (isHost || isModerator) return true;
    if (!room.isPrivate) return true;
    return !!suppliedPassword && suppliedPassword === room.password;
}

// =====================================================
// ✅ GET /api/voice-room/pk/:battleId/result?roomId=... — نتيجة معركة PK محفوظة بالمستند
// نفسه (resultA/resultB، راجع finalizeActiveBattle بـsocketService.js) — شبكة أمان لمن فاته
// بثّ pk:result اللحظي (أغلق التطبيق/انقطع اتصاله لحظة الحسم بالضبط). roomId يحدد منظور أي
// غرفة يطلبها العميل (يعرف غرفته الحالية فقط، لا الطرف الآخر) — "للأطراف فقط" (طلب صريح):
// يُرفض الطلب لو roomId ليست إحدى طرفَي هذي المعركة، أو كانت غرفة خاصة بلا صلاحية وصول حقيقية
// =====================================================
exports.getPkBattleResult = async (req, res) => {
    try {
        const { battleId } = req.params;
        const { roomId } = req.query;
        if (!mongoose.Types.ObjectId.isValid(battleId) || !roomId || !mongoose.Types.ObjectId.isValid(roomId)) {
            return res.status(400).json({ status: 'fail', message: 'معرّف غير صالح' });
        }
        const battle = await RoomBattle.findById(battleId).select('roomA roomB status resultA resultB');
        if (!battle) {
            return res.status(404).json({ status: 'fail', message: 'المعركة غير موجودة' });
        }
        const isA = battle.roomA.toString() === roomId;
        const isB = battle.roomB.toString() === roomId;
        if (!isA && !isB) {
            return res.status(403).json({ status: 'fail', message: 'هذي الغرفة ليست طرفاً بهذي المعركة' });
        }

        const room = await VoiceRoom.findById(roomId).select('host moderators isPrivate password');
        if (!userCanAccessRoom(room, req.user.id, req.query.password)) {
            return res.status(403).json({ status: 'fail', message: 'لا تملك صلاحية الوصول لهذي الغرفة' });
        }

        const result = isA ? battle.resultA : battle.resultB;
        if (battle.status === 'ended' && result) {
            return res.json({ status: 'success', ready: true, result });
        }
        // ✅ لا تزال قيد الحساب (active/finalizing) — العميل يستمر بالاستطلاع كما يُتوقَّع منه
        return res.json({ status: 'success', ready: false });
    } catch (error) {
        res.status(500).json({ status: 'error', message: error.message });
    }
};

// =====================================================
// ✅ GET /api/voice-room/seat-challenge/:challengeId/result — نتيجة تحدي مقاعد محفوظة
// بالمستند نفسه (result، راجع finalizeActiveSeatChallenge بـsocketService.js) — نفس فلسفة
// مسار نتيجة PK أعلى بالضبط، لكن غرفة واحدة فقط (لا منظور A/B بين غرفتين)
// =====================================================
exports.getSeatChallengeResult = async (req, res) => {
    try {
        const { challengeId } = req.params;
        if (!mongoose.Types.ObjectId.isValid(challengeId)) {
            return res.status(400).json({ status: 'fail', message: 'معرّف تحدٍ غير صالح' });
        }
        const challenge = await SeatChallenge.findById(challengeId).select('room status result');
        if (!challenge) {
            return res.status(404).json({ status: 'fail', message: 'التحدي غير موجود' });
        }

        const room = await VoiceRoom.findById(challenge.room).select('host moderators isPrivate password');
        if (!userCanAccessRoom(room, req.user.id, req.query.password)) {
            return res.status(403).json({ status: 'fail', message: 'لا تملك صلاحية الوصول لهذي الغرفة' });
        }

        if (challenge.status === 'ended' && challenge.result) {
            return res.json({ status: 'success', ready: true, result: challenge.result });
        }
        return res.json({ status: 'success', ready: false });
    } catch (error) {
        res.status(500).json({ status: 'error', message: error.message });
    }
};

// ✅ مكتبة أغاني الغرفة الخاصة (رفع/تخزين لكل غرفة على حدة) أُزيلت — استُبدلت بمكتبة موسيقى
// مشتركة منسَّقة من لوحة التحكم فقط (راجع server/routes/musicRoutes.js و server/controllers/musicController.js)

// =====================================================
// ✅ room-ux-v2 — نافذة "المشاهدون والمساهمون" الجديدة: GET /rooms/:id/contributors
// وGET /rooms/:id/viewers. كلتاهما تُضيفان "شارة الحالة" (مضيف/على المقعد) وشارة الانتماء
// لنادي معجبين صاحب الغرفة فوق بياناتهما الأساسية — دالة مشتركة واحدة تجلب الحالة اللحظية
// لتفادي تكرار منطق seats/host بين المسارين
// =====================================================
// 🛡️ feat/fanclub-v2-ui: badgeMap دفعة واحدة (fanClubController.getFanClubBadgeMap) — لا طلب
// منفصل لكل مستخدم بالقائمة. isFanClubMember يبقى كما كان (استخدام عميل قائم — راجع app.js)،
// fanClub الآن يحمل شارة المستوى/الفئة الكاملة (أو null لمن ليس عضواً) لعرضها بأي مكان تظهر
// فيه هذي الصفوف بالعميل (قائمة المشاهدين/المساهمين)
async function enrichWithRoomStatusAndFanClub(room, rows) {
    const hostId = room.host ? room.host.toString() : null;
    const seatedIds = new Set((room.seats || []).filter(s => s.user).map(s => s.user.toString()));
    const ids = rows.map(r => r.userId.toString());
    const { getFanClubBadgeMap } = require('./fanClubController');
    const badgeMap = hostId && ids.length ? await getFanClubBadgeMap(hostId, ids) : new Map();
    return rows.map(r => {
        const idStr = r.userId.toString();
        return {
            ...r,
            status: idStr === hostId ? 'host' : (seatedIds.has(idStr) ? 'seat' : null),
            isFanClubMember: badgeMap.has(idStr),
            fanClub: badgeMap.get(idStr) || null
        };
    });
}

// ✅ كاش ذاكرة بسيط (لا Redis — غير مضمون التوفّر بكل البيئات، وهذا المسار الوحيد المطلوب له
// كاش 30 ثانية صريحاً) لمجموع هدايا كل مرسِل بغرفة بفترة معيّنة فقط — لا الحالة اللحظية
// (مضيف/مقعد/نادي معجبين) التي تُحسَب حيّة بكل طلب (راجع enrichWithRoomStatusAndFanClub أعلاه)
// لأنها قد تتغيّر بأي لحظة وليست مادة تستحق تثبيتها 30 ثانية
const contributorsCache = new Map();
const CONTRIBUTORS_CACHE_TTL_MS = 30 * 1000;
function getCachedContributorEntries(key) {
    const hit = contributorsCache.get(key);
    if (!hit || hit.expiresAt < Date.now()) return null;
    return hit.entries;
}
function setCachedContributorEntries(key, entries) {
    contributorsCache.set(key, { entries, expiresAt: Date.now() + CONTRIBUTORS_CACHE_TTL_MS });
    if (contributorsCache.size > 500) {
        const now = Date.now();
        for (const [k, v] of contributorsCache) { if (v.expiresAt < now) contributorsCache.delete(k); }
    }
}

// =====================================================
// ✅ GET /api/voice-room/rooms/:id/contributors?period=day|week|month — أكبر داعمي هذي
// الغرفة تحديداً (GiftLog.room، مثل getRoomAnalytics) خلال الفترة المطلوبة، 50 الأعلى + ترتيب/
// مجموع طالب الطلب نفسه مثبّتاً أسفل القائمة حتى لو كان خارج أعلى 50. الغرفة الرسمية ('main')
// غير مدعومة: GiftLog.room يبقى null لكل هداياها (راجع cleanRoomId بـgiftController) فلا معنى
// لتجميع بـroom:'main' — تُرفض صريحاً بدل قائمة فاضية مضلِّلة
// =====================================================
exports.getRoomContributors = async (req, res) => {
    try {
        const { id } = req.params;
        if (!mongoose.Types.ObjectId.isValid(id)) {
            return res.status(400).json({ status: 'fail', message: 'المساهمون غير متاحين لهذي الغرفة' });
        }
        const room = await VoiceRoom.findById(id).select('host seats moderators isPrivate password');
        if (!room) return res.status(404).json({ status: 'fail', message: 'الغرفة غير موجودة' });
        if (!userCanAccessRoom(room, req.user.id, req.query.password)) {
            return res.status(403).json({ status: 'fail', message: 'لا تملك صلاحية الوصول لهذي الغرفة' });
        }

        const period = ['day', 'week', 'month'].includes(req.query.period) ? req.query.period : 'day';
        const cacheKey = `${id}:${period}`;
        let entries = getCachedContributorEntries(cacheKey);
        if (!entries) {
            const now = new Date();
            const startDate = new Date(now);
            if (period === 'day') startDate.setHours(0, 0, 0, 0);
            else if (period === 'week') { startDate.setDate(startDate.getDate() - 6); startDate.setHours(0, 0, 0, 0); }
            else { startDate.setDate(startDate.getDate() - 29); startDate.setHours(0, 0, 0, 0); }

            entries = await GiftLog.aggregate([
                { $match: { room: room._id, createdAt: { $gte: startDate } } },
                { $group: { _id: '$sender', total: { $sum: '$totalPrice' } } },
                { $sort: { total: -1 } },
                { $lookup: { from: 'users', localField: '_id', foreignField: '_id', as: 'user' } },
                { $unwind: '$user' },
                // 🛡️ "لا تُعرَض أبداً حسابات مخفية/محظورة" — تُستبعَد هنا كلياً، لا فقط تُموَّه
                { $match: { 'user.isHidden': { $ne: true }, 'user.isBanned': { $ne: true } } },
                { $project: {
                    userId: '$_id', username: '$user.username', profileImage: '$user.profileImage',
                    level: '$user.level', activeFrameClass: '$user.activeFrameClass', total: 1
                } }
            ]);
            setCachedContributorEntries(cacheKey, entries);
        }

        const myIdStr = req.user.id.toString();
        const myIndex = entries.findIndex(e => e.userId.toString() === myIdStr);
        const topRaw = entries.slice(0, 50).map((e, i) => ({ ...e, rank: i + 1 }));
        const meRaw = myIndex >= 0
            ? { ...entries[myIndex], rank: myIndex + 1 }
            : { userId: req.user.id, username: req.user.username, profileImage: req.user.profileImage, level: req.user.level, activeFrameClass: req.user.activeFrameClass, rank: null, total: 0 };

        const [top, meList] = await Promise.all([
            enrichWithRoomStatusAndFanClub(room, topRaw),
            enrichWithRoomStatusAndFanClub(room, [meRaw])
        ]);

        res.status(200).json({ status: 'success', data: { period, list: top, me: meList[0] } });
    } catch (error) {
        console.error('[ERROR] in getRoomContributors:', error);
        res.status(500).json({ status: 'error', message: 'خطأ في الخادم' });
    }
};

// =====================================================
// ✅ GET /api/voice-room/rooms/:id/viewers?cursor=&q= — تبويب "الحاضرون" بنافذة المشاهدين:
// مشتقّة حيّاً من عضوية قناة دردشة الغرفة بالسوكيت (getLiveRoomViewers، لا تتبّع DB منفصل)،
// مُقسَّمة لمن على مقعد (المضيف أولاً، ثم بقية المقاعد) ثم المستمعين، 30 بكل صفحة، بحث اختياري
// بالاسم (q). تدعم 'main' أيضاً (قناتها الحيّة هي room-chat-main حرفياً — راجع getLiveRoomViewers)
// =====================================================
exports.getRoomViewers = async (req, res) => {
    try {
        const { id } = req.params;
        if (!mongoose.Types.ObjectId.isValid(id) && id !== 'main') {
            return res.status(400).json({ status: 'fail', message: 'معرّف غرفة غير صالح' });
        }
        const room = id === 'main' ? await VoiceRoom.getMainRoom() : await VoiceRoom.findById(id).select('host seats moderators isPrivate password');
        if (!room) return res.status(404).json({ status: 'fail', message: 'الغرفة غير موجودة' });
        if (!userCanAccessRoom(room, req.user.id, req.query.password)) {
            return res.status(403).json({ status: 'fail', message: 'لا تملك صلاحية الوصول لهذي الغرفة' });
        }

        const io = req.app.get('socketio');
        const liveViewers = getLiveRoomViewers(io, id);
        if (!liveViewers.length) {
            return res.status(200).json({ status: 'success', data: { viewers: [], nextCursor: null, total: 0, seatedCount: 0 } });
        }

        const viewerIds = liveViewers.map(v => v.id);
        const users = await User.find({ _id: { $in: viewerIds } }).select('level isHidden isBanned').lean();
        const userMap = new Map(users.map(u => [u._id.toString(), u]));

        // 🛡️ "لا تُعرَض أبداً حسابات مخفية/محظورة" — نفس الاستبعاد الكلي بمسار المساهمين أعلاه.
        // u غير موجود أصلاً (حساب حُذف بين فتح السوكيت وهذا الطلب — نادر جداً) يُستبعَد بأمان أيضاً
        let visible = liveViewers.filter(v => {
            const u = userMap.get(v.id);
            return u && !u.isHidden && !u.isBanned;
        });

        const q = String(req.query.q || '').trim().toLowerCase().slice(0, 40);
        if (q) visible = visible.filter(v => (v.username || '').toLowerCase().includes(q));

        const rows = visible.map(v => ({
            userId: v.id, username: v.username, profileImage: v.profileImage,
            activeFrameClass: v.activeFrameClass, level: userMap.get(v.id).level
        }));
        const enriched = await enrichWithRoomStatusAndFanClub(room, rows);

        // ✅ على مقعد (مضيف أولاً ضمنياً — Array.sort مستقرة بمحركات JS الحديثة تحافظ على ترتيب
        // liveViewers الأصلي بين عنصرين من نفس المجموعة) ثم المستمعون، كما يطلب النموذج الأولي بالحرف
        enriched.sort((a, b) => (a.status ? 0 : 1) - (b.status ? 0 : 1));

        const cursor = Math.max(0, parseInt(req.query.cursor, 10) || 0);
        const PAGE_SIZE = 30;
        const page = enriched.slice(cursor, cursor + PAGE_SIZE);
        const nextCursor = cursor + PAGE_SIZE < enriched.length ? cursor + PAGE_SIZE : null;
        const seatedCount = enriched.filter(v => v.status).length;

        res.status(200).json({ status: 'success', data: { viewers: page, nextCursor, total: enriched.length, seatedCount } });
    } catch (error) {
        console.error('[ERROR] in getRoomViewers:', error);
        res.status(500).json({ status: 'error', message: 'خطأ في الخادم' });
    }
};
