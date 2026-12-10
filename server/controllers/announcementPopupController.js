// ملف: server/controllers/announcementPopupController.js
// ✅ feat/announcement-popups: نفس نمط frameController.js — دوال المستخدم (getEligiblePopup)
// ودوال لوحة التحكم (adminList/Create/Update/Delete) بملف واحد لنفس الميزة. منطق الأهلية
// الخالص (جمهور/تاريخ/تكرار) بـannouncementPopupEligibility.js — هنا فقط استعلامات
// قاعدة البيانات + التحقّق من صحة المدخلات + رفع الصورة
const mongoose = require('mongoose');
const AnnouncementPopup = require('../models/AnnouncementPopup');
const AnnouncementPopupSeen = require('../models/AnnouncementPopupSeen');
const User = require('../models/User');
const AdminLog = require('../models/AdminLog');
const { pickEligiblePopup } = require('../utils/announcementPopupEligibility');
const { parsePagination } = require('../utils/queryHelpers');
const { ACTION_TYPES, ACTION_TYPES_REQUIRING_TARGET, AUDIENCE_TYPES, FREQUENCY_TYPES, SHAPE_TYPES } = require('../models/AnnouncementPopup');
// ✅ feat/popup-transparent-media: سقف الصورة الأدق (1.5MB بالمواصفة) — multer نفسه يسمح
// بالأعلى بين الصورة/الفيديو (3MB، راجع cloudinary.js) فيُفرَض هذا الحد الأصغر هنا صريحاً
const ANNOUNCEMENT_IMAGE_MAX_BYTES = 1.5 * 1024 * 1024;
const { parseDamascusDatetimeLocal } = require('../utils/damascusTime');

// 🛡️ fix/popup-admin-room-dates: input[type=datetime-local] الخام ("2026-12-06T15:00"، بلا Z)
// يُفسَّر بتوقيت دمشق صراحة؛ أي صيغة أخرى (تاريخ فقط، أو ISO بمنطقة زمنية صريحة) تتابع لـ
// `new Date(value)` العادي كما كانت دوماً (راجع damascusTime.js)
function parseAnnouncementDate(value) {
    if (value instanceof Date) return value;
    if (!value) return null;
    return parseDamascusDatetimeLocal(value) || new Date(value);
}

// =====================================================
// ✅ جهة المستخدم
// =====================================================

// ✅ نقطة الدخول الوحيدة من العميل — تُستدعى مرة واحدة بعد إغلاق نافذة الدخول اليومي (راجع
// initAnnouncementPopups بـapp.js)، تحسم الواحدة الأحقّ بالعرض الآن (أو null) وتُسجِّل
// "شوهدت" لها فوراً بنفس الاستدعاء (لا نداء /seen منفصل — العرض نفسه هو "المشاهدة")
exports.getEligiblePopup = async (req, res) => {
    try {
        const user = await User.findById(req.user.id).select('gender createdAt');
        if (!user) return res.status(404).json({ success: false, message: 'المستخدم غير موجود' });

        const now = new Date();
        const candidates = await AnnouncementPopup.find({ enabled: true, from: { $lte: now }, to: { $gte: now } }).lean();
        if (candidates.length === 0) return res.json({ success: true, popup: null });

        const seenDocs = await AnnouncementPopupSeen.find({
            user: user._id, popup: { $in: candidates.map((c) => c._id) }
        }).select('popup lastSeenAt').lean();
        const seenByPopupId = new Map(seenDocs.map((s) => [String(s.popup), s]));

        const chosen = pickEligiblePopup(candidates, seenByPopupId, user, now);
        if (!chosen) return res.json({ success: true, popup: null });

        // ✅ upsert ذرّي — لا race حقيقي هنا (ليست قيمة مالية) لكنها نفس الاتفاقية المتَّبعة
        // بهذا المشروع لأي كتابة حالة (لا read-then-write منفصلين)
        await AnnouncementPopupSeen.findOneAndUpdate(
            { user: user._id, popup: chosen._id },
            { $set: { lastSeenAt: now }, $inc: { seenCount: 1 }, $setOnInsert: { user: user._id, popup: chosen._id } },
            { upsert: true }
        );

        res.json({
            success: true,
            popup: {
                _id: chosen._id, imageUrl: chosen.imageUrl, imageIsOpaque: chosen.imageIsOpaque,
                shape: chosen.shape, videoUrl: chosen.videoUrl, videoPosterUrl: chosen.videoPosterUrl,
                title: chosen.title, text: chosen.text, buttonLabel: chosen.buttonLabel, action: chosen.action
            }
        });
    } catch (error) {
        console.error('[ERROR] in getEligiblePopup:', error);
        res.status(500).json({ success: false, message: error.message });
    }
};

// =====================================================
// ✅ جهة لوحة التحكم
// =====================================================

// 🛡️ نقطة التحقّق الوحيدة من صحة الإجراء — يُستدعى من adminCreatePopup/adminUpdatePopup قبل أي
// حفظ. room/profile يحتاجان targetId صالحاً لمستند موجود فعلاً؛ البقية (shop/recharge/fanclub/
// none) لا تقبل targetId إطلاقاً (لا معنى له، وقبوله بصمت قد يوحي بدعم استهداف غير موجود فعلياً)
async function validateActionTarget(action) {
    const type = (action && action.type) || 'none';
    if (!ACTION_TYPES.includes(type)) return 'نوع الإجراء غير صالح';
    const targetId = (action && action.targetId) ? String(action.targetId).trim() : '';

    if (!ACTION_TYPES_REQUIRING_TARGET.includes(type)) {
        if (targetId) return 'هذا النوع من الإجراءات لا يقبل معرّف هدف';
        return null;
    }

    if (!targetId) return type === 'room' ? 'معرّف الغرفة مطلوب' : 'معرّف الملف الشخصي مطلوب';

    if (type === 'room') {
        // 🛡️ fix/popup-admin-room-dates: الأدمن يرى/ينسخ غالباً رقم الغرفة العام القصير
        // (roomCode، 6 أرقام — ما يُعرَض فعلياً بالعميل كـ"ID: 263216") لا معرّف Mongo الخام،
        // فيُرفَض دوماً رغم صحته فعلياً. نقبل الصيغتين هنا ونحسمه بالخادم، لكن القيمة المحفوظة
        // بالنهاية تبقى _id الحقيقي دوماً (لا roomCode) — مسار فتح الغرفة بالعميل
        // (`/room/${action.targetId}` بـapp.js → getRoomById) يتطلّب معرّف Mongo حصراً
        const VoiceRoom = require('../models/VoiceRoom');
        const isMongoId = /^[0-9a-fA-F]{24}$/.test(targetId);
        const isRoomCode = /^\d{4,}$/.test(targetId);
        if (!isMongoId && !isRoomCode) return 'معرّف الغرفة غير صالح';
        const room = isMongoId
            ? await VoiceRoom.findById(targetId).select('_id')
            : await VoiceRoom.findOne({ roomCode: targetId }).select('_id');
        if (!room) return 'الغرفة المحدَّدة غير موجودة';
        action.targetId = room._id.toString();
        return null;
    }

    // profile — يقبل معرّف Mongo حقيقي أو customId (9 أرقام)، نفس اتفاقية showFullProfilePage بالعميل
    const isMongoId = /^[0-9a-fA-F]{24}$/.test(targetId);
    const exists = isMongoId
        ? await User.exists({ _id: targetId })
        : (/^\d{9}$/.test(targetId) ? await User.exists({ customId: targetId }) : false);
    if (!exists) return 'المستخدم المحدَّد غير موجود';
    return null;
}

// 🛡️ feat/popup-transparent-media: نقطة واحدة لتحقّق/رفع وسائط الإعلان (صورة و/أو فيديو) —
// تُستدعى من الإنشاء والتعديل كلاهما. تعيد رسالة الخطأ الأولى أو null عند النجاح، وتضع نتيجة
// الرفع (إن وُجدت) بـmedia.image / media.video
async function validateAndUploadMedia(req, media) {
    const imageFile = req.files?.image?.[0];
    const videoFile = req.files?.video?.[0];
    const { assertRealType, uploadAnnouncementPopupImage, uploadAnnouncementPopupVideo } = require('../utils/cloudinary');

    if (imageFile) {
        if (imageFile.size > ANNOUNCEMENT_IMAGE_MAX_BYTES) return 'حجم صورة الإعلان يجب ألا يتجاوز 1.5 ميجابايت';
        let realType;
        try {
            realType = assertRealType(imageFile.buffer, ['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
        } catch (typeErr) { return typeErr.message; }
        const uploaded = await uploadAnnouncementPopupImage(imageFile.buffer);
        media.image = { url: uploaded.secure_url, isOpaque: realType === 'image/jpeg' };
    }
    if (videoFile) {
        try {
            assertRealType(videoFile.buffer, ['video/mp4']);
        } catch (typeErr) { return typeErr.message; }
        const uploaded = await uploadAnnouncementPopupVideo(videoFile.buffer);
        media.video = { url: uploaded.secure_url, posterUrl: uploaded.eager?.[0]?.secure_url || '' };
    }
    return null;
}

function parseActionInput(body) {
    // ✅ multer يُسلِّم كل الحقول غير الملف كسلسلة نصية — يصل action إما ككائن (JSON نصي) أو
    // حقلين مسطَّحين (actionType/actionTargetId)؛ ندعم الصيغتين تحسّباً لصيغة إرسال العميل
    if (body.action) {
        try {
            const parsed = typeof body.action === 'string' ? JSON.parse(body.action) : body.action;
            return { type: parsed.type || 'none', targetId: parsed.targetId ? String(parsed.targetId).trim() : '' };
        } catch (_) {
            return { type: 'none', targetId: '' };
        }
    }
    return { type: body.actionType || 'none', targetId: body.actionTargetId ? String(body.actionTargetId).trim() : '' };
}

exports.adminListPopups = async (req, res) => {
    try {
        const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 50, maxLimit: 100 });
        const popups = await AnnouncementPopup.find({}).sort({ priority: -1, createdAt: -1 }).skip(skip).limit(limit);
        const total = await AnnouncementPopup.countDocuments({});
        res.json({ success: true, popups, total, page, totalPages: Math.ceil(total / limit) || 1 });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

exports.adminCreatePopup = async (req, res) => {
    try {
        if (req.body.shape && !SHAPE_TYPES.includes(req.body.shape)) {
            return res.status(400).json({ success: false, message: 'شكل النافذة غير صالح' });
        }

        // ✅ الصورة/الفيديو اختياريان — نافذة نص فقط مسموحة (بطاقة مدمجة بلا وسائط بالعميل)
        const media = {};
        const mediaError = await validateAndUploadMedia(req, media);
        if (mediaError) return res.status(400).json({ success: false, message: mediaError });

        const action = parseActionInput(req.body);
        const actionError = await validateActionTarget(action);
        if (actionError) return res.status(400).json({ success: false, message: actionError });

        if (req.body.audience && !AUDIENCE_TYPES.includes(req.body.audience)) {
            return res.status(400).json({ success: false, message: 'جمهور الاستهداف غير صالح' });
        }
        if (req.body.frequency && !FREQUENCY_TYPES.includes(req.body.frequency)) {
            return res.status(400).json({ success: false, message: 'تكرار الظهور غير صالح' });
        }

        const from = req.body.from ? parseAnnouncementDate(req.body.from) : null;
        const to = req.body.to ? parseAnnouncementDate(req.body.to) : null;
        if (!from || isNaN(from.getTime()) || !to || isNaN(to.getTime())) {
            return res.status(400).json({ success: false, message: 'تاريخا البداية والنهاية مطلوبان وبصيغة صحيحة' });
        }
        if (to <= from) {
            return res.status(400).json({ success: false, message: 'تاريخ النهاية يجب أن يكون بعد تاريخ البداية' });
        }

        const popup = await AnnouncementPopup.create({
            imageUrl: media.image ? media.image.url : '',
            imageIsOpaque: media.image ? media.image.isOpaque : false,
            shape: req.body.shape || 'card',
            videoUrl: media.video ? media.video.url : '',
            videoPosterUrl: media.video ? media.video.posterUrl : '',
            title: (req.body.title || '').trim(),
            text: (req.body.text || '').trim(),
            buttonLabel: (req.body.buttonLabel || '').trim() || 'اذهب',
            action,
            audience: req.body.audience || 'all',
            from, to,
            frequency: req.body.frequency || 'once_per_day',
            priority: Number.isFinite(parseInt(req.body.priority, 10)) ? parseInt(req.body.priority, 10) : 0,
            enabled: req.body.enabled !== 'false' && req.body.enabled !== false,
            createdBy: req.admin._id
        });

        await AdminLog.logAction({
            admin: req.admin._id, action: 'create_announcement_popup', targetEntity: 'announcement_popup', entityId: popup._id,
            details: { title: popup.title, audience: popup.audience }, ipAddress: req.ip
        });

        res.status(201).json({ success: true, message: 'تم إنشاء نافذة الإعلان بنجاح', popup });
    } catch (error) {
        console.error('[ERROR] in adminCreatePopup:', error);
        res.status(500).json({ success: false, message: error.message });
    }
};

exports.adminUpdatePopup = async (req, res) => {
    try {
        const popup = await AnnouncementPopup.findById(req.params.popupId);
        if (!popup) return res.status(404).json({ success: false, message: 'نافذة الإعلان غير موجودة' });

        if (req.body.shape !== undefined && !SHAPE_TYPES.includes(req.body.shape)) {
            return res.status(400).json({ success: false, message: 'شكل النافذة غير صالح' });
        }

        const { deleteFromCloudinary, getPublicIdFromUrl } = require('../utils/cloudinary');
        const media = {};
        const mediaError = await validateAndUploadMedia(req, media);
        if (mediaError) return res.status(400).json({ success: false, message: mediaError });

        let action = popup.action;
        if (req.body.action !== undefined || req.body.actionType !== undefined) {
            action = parseActionInput(req.body);
            const actionError = await validateActionTarget(action);
            if (actionError) return res.status(400).json({ success: false, message: actionError });
        }

        if (req.body.audience !== undefined && !AUDIENCE_TYPES.includes(req.body.audience)) {
            return res.status(400).json({ success: false, message: 'جمهور الاستهداف غير صالح' });
        }
        if (req.body.frequency !== undefined && !FREQUENCY_TYPES.includes(req.body.frequency)) {
            return res.status(400).json({ success: false, message: 'تكرار الظهور غير صالح' });
        }

        const from = req.body.from !== undefined ? parseAnnouncementDate(req.body.from) : popup.from;
        const to = req.body.to !== undefined ? parseAnnouncementDate(req.body.to) : popup.to;
        if (isNaN(from.getTime()) || isNaN(to.getTime())) {
            return res.status(400).json({ success: false, message: 'تاريخا البداية والنهاية غير صالحين' });
        }
        if (to <= from) {
            return res.status(400).json({ success: false, message: 'تاريخ النهاية يجب أن يكون بعد تاريخ البداية' });
        }

        if (media.image) {
            const oldPublicId = getPublicIdFromUrl(popup.imageUrl);
            if (oldPublicId) deleteFromCloudinary(oldPublicId).catch(() => {});
            popup.imageUrl = media.image.url;
            popup.imageIsOpaque = media.image.isOpaque;
        }
        if (media.video) {
            const oldVideoPublicId = getPublicIdFromUrl(popup.videoUrl);
            if (oldVideoPublicId) deleteFromCloudinary(oldVideoPublicId, 'video').catch(() => {});
            popup.videoUrl = media.video.url;
            popup.videoPosterUrl = media.video.posterUrl;
        }
        if (req.body.shape !== undefined) popup.shape = req.body.shape;
        if (req.body.title !== undefined) popup.title = req.body.title.trim();
        if (req.body.text !== undefined) popup.text = req.body.text.trim();
        if (req.body.buttonLabel !== undefined) popup.buttonLabel = req.body.buttonLabel.trim() || 'اذهب';
        popup.action = action;
        if (req.body.audience !== undefined) popup.audience = req.body.audience;
        popup.from = from;
        popup.to = to;
        if (req.body.frequency !== undefined) popup.frequency = req.body.frequency;
        if (req.body.priority !== undefined) popup.priority = parseInt(req.body.priority, 10) || 0;
        if (req.body.enabled !== undefined) popup.enabled = req.body.enabled !== 'false' && req.body.enabled !== false;

        await popup.save();

        await AdminLog.logAction({
            admin: req.admin._id, action: 'update_announcement_popup', targetEntity: 'announcement_popup', entityId: popup._id,
            details: { title: popup.title, audience: popup.audience }, ipAddress: req.ip
        });

        res.json({ success: true, message: 'تم تحديث نافذة الإعلان بنجاح', popup });
    } catch (error) {
        console.error('[ERROR] in adminUpdatePopup:', error);
        res.status(500).json({ success: false, message: error.message });
    }
};

exports.adminDeletePopup = async (req, res) => {
    try {
        const popup = await AnnouncementPopup.findByIdAndDelete(req.params.popupId);
        if (!popup) return res.status(404).json({ success: false, message: 'نافذة الإعلان غير موجودة' });

        const { deleteFromCloudinary, getPublicIdFromUrl } = require('../utils/cloudinary');
        const publicId = getPublicIdFromUrl(popup.imageUrl);
        if (publicId) deleteFromCloudinary(publicId).catch(() => {});
        const videoPublicId = getPublicIdFromUrl(popup.videoUrl);
        if (videoPublicId) deleteFromCloudinary(videoPublicId, 'video').catch(() => {});

        // ✅ لا داعي لإبقاء سجلّات "شوهدت" يتيمة لنافذة محذوفة نهائياً — تُنظَّف معها
        await AnnouncementPopupSeen.deleteMany({ popup: popup._id });

        await AdminLog.logAction({
            admin: req.admin._id, action: 'delete_announcement_popup', targetEntity: 'announcement_popup', entityId: popup._id,
            details: { title: popup.title }, ipAddress: req.ip
        });

        res.json({ success: true, message: 'تم حذف نافذة الإعلان بنجاح' });
    } catch (error) {
        console.error('[ERROR] in adminDeletePopup:', error);
        res.status(500).json({ success: false, message: error.message });
    }
};

exports.validateActionTarget = validateActionTarget; // ✅ للاختبارات
