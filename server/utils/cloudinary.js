// ملف: server/utils/cloudinary.js

const cloudinary = require('cloudinary').v2;
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const os = require('os');
const sharp = require('sharp');
const { execFile } = require('child_process');

// ✅ طلب صريح (مراجعة PR #185): Railway/nixpacks لا يضمن وجود ffmpeg/ffprobe كبرنامج نظام —
// ffmpeg-static/ffprobe-static (dependencies حقيقية بـpackage.json، لا devDependencies) تُنزِّل
// ثنائياً مستقلاً عن المنصّة وقت npm install فتعمل بأي بيئة نشر بلا اعتماد على حزمة نظام خارجية
const FFMPEG_PATH = require('ffmpeg-static') || 'ffmpeg';
const FFPROBE_PATH = require('ffprobe-static').path || 'ffprobe';

// 1. إعداد Cloudinary باستخدام متغيرات البيئة
cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET,
    secure: true,
});

// 2. إعداد Multer لتخزين الملفات مؤقتًا في الذاكرة
const storage = multer.memoryStorage();

// 3. دالة للتحقق من أن الملف هو صورة (للملفات الشخصية)
const profileImageFilter = (req, file, cb) => {
     // ✅ فحص مبدئي سريع (الفحص الحاسم يتم على البايتات بعد الرفع للذاكرة)
    const filetypes = /^(jpeg|jpg|png|gif|webp)$/;;
     const mimetype = /^image\/(jpeg|png|gif|webp)$/.test(file.mimetype);
    const extname = filetypes.test(path.extname(file.originalname).toLowerCase().replace('.', ''));

    if (mimetype && extname) {
        return cb(null, true);
    }
    cb(new Error(`خطأ: الرفع مسموح للصور فقط (jpeg, jpg, png, gif).`));
};

// 4. دالة للتحقق من ملفات الدردشة
const chatMediaFilter = (req, file, cb) => {
    const allowedTypes = {
    // صور
    'image/jpeg': true,
    'image/png': true,
    'image/gif': true,
    'image/webp': true,

    // صوت
    'audio/mpeg': true,
    'audio/wav': true,
    'audio/ogg': true,
    'audio/webm': true,

    // فيديو
    'video/mp4': true,
    'video/webm': true
};

    if (allowedTypes[file.mimetype]) {
        cb(null, true);
    } else {
        cb(new Error('نوع الملف غير مدعوم. المسموح: صور، صوت، فيديو'), false);
    }
};

// 5. Multer للملفات الشخصية
const upload = multer({
    storage: storage,
    fileFilter: profileImageFilter,
    limits: { fileSize: 5 * 1024 * 1024 } // 5MB
}).single('profileImage');

// 5ب. Multer لصورة غلاف الغرفة (نفس فلتر/سقف الصور الشخصية، حقل مختلف بالاسم فقط)
const roomCoverUpload = multer({
    storage: storage,
    fileFilter: profileImageFilter,
    limits: { fileSize: 5 * 1024 * 1024 } // 5MB
}).single('coverImage');

// 5ج. Multer لصورة الهدية المخصّصة (هدايا v2 — المرحلة 4) — سقف أصغر (2MB) صريح بالطلب،
// نفس الفلتر المبدئي (الفحص الحاسم assertRealType يبقى بعد الرفع كالعادة، قبل Cloudinary)
const customGiftUploadRaw = multer({
    storage: storage,
    fileFilter: profileImageFilter,
    limits: { fileSize: 2 * 1024 * 1024 } // 2MB
}).single('giftImage');

// 🐛 إصلاح (مراجعة PR #109 — بند 3): multer يمرّر أخطاءه (كتجاوز 2MB) عبر next(err) الافتراضي —
// تصل للمعالج العام (globalErrorHandler بـserver/middleware/errorHandlers.js) الذي يُرجعها 500
// برسالة MulterError الإنجليزية الخام ("File too large") لا 400 عربي واضح قبل أي معالجة فعلية.
// يُلتقَط هنا صراحةً (نمط multer الموثَّق لتخصيص رسائل الخطأ) ويُترجَم لرسالة عربية بـ400 —
// قبل الوصول لـcreateCustomGift بالكامل (لا أي قراءة/معالجة لاحقة لملف مرفوض الحجم)
function customGiftUpload(req, res, next) {
    customGiftUploadRaw(req, res, (err) => {
        if (!err) return next();
        if (err.code === 'LIMIT_FILE_SIZE') {
            return res.status(400).json({ status: 'fail', message: 'حجم الصورة يجب ألا يتجاوز 2 ميجابايت' });
        }
        return res.status(400).json({ status: 'fail', message: err.message || 'تعذّر رفع الصورة' });
    });
}

// 5د. Multer لأصل إطار بروفايل (استوديو الإطارات بلوحة التحكم) — webp/gif/png (وapng، لا
// توقيع بايتات منفصل عنها — راجع detectRealFileType) فقط؛ لا jpeg (الإطارات تحتاج قناة ألفا
// شفافة للفتحة المركزية، jpeg لا تدعمها). سقف 8MB صريح بالطلب — أعلى من بقية الرفوعات هنا
// لأن أصول المصدر الخام (قبل تطبيع normalize-frames.js التي تُصغِّرها لـ≤400KB) قد تصل لعدة
// ميجابايتات فعلياً (GIF متحركة بجودة عالية تحديداً)
const frameAssetFilter = (req, file, cb) => {
    const allowed = { 'image/png': true, 'image/gif': true, 'image/webp': true };
    if (allowed[file.mimetype]) return cb(null, true);
    cb(new Error('نوع الملف غير مدعوم. المسموح: webp, gif, png (apng)'));
};
const frameAssetUploadRaw = multer({
    storage: storage,
    fileFilter: frameAssetFilter,
    limits: { fileSize: 8 * 1024 * 1024 } // 8MB
}).single('frameFile');

// 🐛 نفس نمط customGiftUpload أعلاه بالضبط: يلتقط أخطاء multer (تجاوز 8MB، نوع مرفوض) صراحةً
// ويُترجمها لرسالة عربية 400 واضحة، بدل تركها تصل بصمت لمعالج next(err) العام (500 إنجليزي خام)
function frameAssetUpload(req, res, next) {
    frameAssetUploadRaw(req, res, (err) => {
        if (!err) return next();
        if (err.code === 'LIMIT_FILE_SIZE') {
            return res.status(400).json({ status: 'fail', message: 'حجم ملف الإطار يجب ألا يتجاوز 8 ميجابايت' });
        }
        return res.status(400).json({ status: 'fail', message: err.message || 'تعذّر رفع ملف الإطار' });
    });
}

// 5هـ. Multer لفيديو مؤثر الهدية (لوحة التحكم — طلب صريح: "تحديث الطريق، لا شحن أسرار Cloudinary
// لهذا الحاوية" — الرفع يمر دوماً بمسار الخادم الحالي نفسه كاستوديو الإطارات، لا أي مصدر آخر).
// mp4 فقط (نفس توقيع ftyp بـdetectRealFileType أسفل)، سقف 2MB صريح بالطلب — الفيديوهات
// الحقيقية مضغوطة أصلاً لحوالي 0.45-0.75MB لكل هدية (راجع docs/design/fx-studio-prototype.html)
const giftVideoFilter = (req, file, cb) => {
    if (file.mimetype === 'video/mp4') return cb(null, true);
    cb(new Error('نوع الملف غير مدعوم. المسموح: mp4 فقط'));
};
const giftVideoUploadRaw = multer({
    storage: storage,
    fileFilter: giftVideoFilter,
    limits: { fileSize: 2 * 1024 * 1024 } // 2MB
}).single('giftVideo');

// 🐛 نفس نمط frameAssetUpload أعلاه بالضبط
function giftVideoUpload(req, res, next) {
    giftVideoUploadRaw(req, res, (err) => {
        if (!err) return next();
        if (err.code === 'LIMIT_FILE_SIZE') {
            return res.status(400).json({ status: 'fail', message: 'حجم فيديو الهدية يجب ألا يتجاوز 2 ميجابايت' });
        }
        return res.status(400).json({ status: 'fail', message: err.message || 'تعذّر رفع فيديو الهدية' });
    });
}

// 5و. Multer لأصول فقاعة الدردشة المؤطَّرة (feat/bubble-frames) — حتى صورتين اختياريتين
// (frameFile للإطار border-image، ornamentFile للزخرفة الزاوية) بنفس طلب حفظ عنصر الفقاعة
// الواحد. نفس فلتر webp/gif/png أعلاه (شفافية لازمة لكليهما)؛ سقف أصغر (4MB) — صور تقطيع
// ثابتة صغيرة، لا أصل إطار بروفايل متحرك عالي الجودة يحتاج سقف 8MB الأعلى
const cosmeticAssetUploadRaw = multer({
    storage: storage,
    fileFilter: frameAssetFilter,
    limits: { fileSize: 4 * 1024 * 1024 } // 4MB لكل ملف
}).fields([{ name: 'frameFile', maxCount: 1 }, { name: 'ornamentFile', maxCount: 1 }]);

// 🐛 نفس نمط frameAssetUpload أعلاه بالضبط
function cosmeticAssetUpload(req, res, next) {
    cosmeticAssetUploadRaw(req, res, (err) => {
        if (!err) return next();
        if (err.code === 'LIMIT_FILE_SIZE') {
            return res.status(400).json({ status: 'fail', message: 'حجم صورة الفقاعة يجب ألا يتجاوز 4 ميجابايت' });
        }
        return res.status(400).json({ status: 'fail', message: err.message || 'تعذّر رفع صورة الفقاعة' });
    });
}

// ✅ رفع صورة إطار/زخرفة فقاعة — نفس نمط uploadGiftVideo أعلاه (buffer بالذاكرة، لا ملف قرص)
const uploadCosmeticAsset = (fileBuffer) => {
    return new Promise((resolve, reject) => {
        const uploadStream = cloudinary.uploader.upload_stream(
            { folder: 'cosmetic_bubble_assets', resource_type: 'image' },
            (error, result) => {
                if (error) reject(error);
                else resolve(result);
            }
        );
        uploadStream.end(fileBuffer);
    });
};

// ✅ رفع فيديو مؤثر الهدية الفعلي — بعد اجتياز assertRealType (توقيع بايتات حقيقي، لا امتداد/
// mimetype مزوَّران من العميل) بالكنترولر. Cloudinary يضع Cache-Control طويل الأمد + رابطاً
// مُرقَّماً (versioned) تلقائياً لكل أصل مرفوع — نفس التخزين المؤقت الدائم المطلوب بلا أي إعداد إضافي
const uploadGiftVideo = (fileBuffer) => {
    return new Promise((resolve, reject) => {
        const uploadStream = cloudinary.uploader.upload_stream(
            { folder: 'gift_fx_videos', resource_type: 'video' },
            (error, result) => {
                if (error) reject(error);
                else resolve(result);
            }
        );
        uploadStream.end(fileBuffer);
    });
};

// 5ز. Multer لوسائط نافذة الإعلان المنبثقة (feat/announcement-popups، وسَّعها
// feat/popup-transparent-media لحقلين اختياريين: صورة (jpeg/png/gif/webp، سقف 1.5MB) أو فيديو
// mp4 قصير (شكل "بلا خلفية"، نفس تنسيق الألفا المكدَّس المستخدَم بفيديو الهدايا، سقف 3MB).
// حد multer نفسه هو الأعلى بينهما (3MB) لأن مثيل multer واحد لا يملك سقفاً منفصلاً لكل حقل؛
// سقف الصورة الأدق (1.5MB) يُطبَّق صريحاً بالكنترولر بعد نجاح الرفع (راجع adminCreate/UpdatePopup)
const announcementPopupMediaFilter = (req, file, cb) => {
    if (file.fieldname === 'video') {
        if (file.mimetype === 'video/mp4') return cb(null, true);
        return cb(new Error('نوع فيديو الإعلان غير مدعوم. المسموح: mp4 فقط'));
    }
    return profileImageFilter(req, file, cb);
};
const announcementPopupUploadRaw = multer({
    storage: storage,
    fileFilter: announcementPopupMediaFilter,
    limits: { fileSize: 3 * 1024 * 1024 } // 3MB (سقف الفيديو الأعلى؛ سقف الصورة 1.5MB يُفرَض بالكنترولر)
}).fields([{ name: 'image', maxCount: 1 }, { name: 'video', maxCount: 1 }]);

// 🐛 نفس نمط customGiftUpload أعلاه بالضبط
function announcementPopupUpload(req, res, next) {
    announcementPopupUploadRaw(req, res, (err) => {
        if (!err) return next();
        if (err.code === 'LIMIT_FILE_SIZE') {
            return res.status(400).json({ success: false, message: 'حجم ملف الإعلان يجب ألا يتجاوز 3 ميجابايت' });
        }
        return res.status(400).json({ success: false, message: err.message || 'تعذّر رفع وسائط الإعلان' });
    });
}

// ✅ رفع صورة نافذة الإعلان — نفس نمط uploadCosmeticAsset أعلاه بالضبط
const uploadAnnouncementPopupImage = (fileBuffer) => {
    return new Promise((resolve, reject) => {
        const uploadStream = cloudinary.uploader.upload_stream(
            { folder: 'announcement_popups', resource_type: 'image' },
            (error, result) => {
                if (error) reject(error);
                else resolve(result);
            }
        );
        uploadStream.end(fileBuffer);
    });
};

const smoothstep = (edge0, edge1, x) => {
    const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
    return t * t * (3 - 2 * t);
};

const execFileP = (cmd, args) => new Promise((resolve, reject) => {
    execFile(cmd, args, { maxBuffer: 10 * 1024 * 1024 }, (error, stdout) => {
        if (error) reject(error);
        else resolve(stdout);
    });
});

// ✅ طلب صريح (مراجعة PR #185): poster الفيديو كان يُولَّد بـeager Cloudinary خام (jpg لإطار غير
// مُفكوك الترميز من فيديو الألفا المكدَّس) فيظهر صندوقاً أسود معتماً بوضع lite/no-WebGL. هذه
// الدالة تستخرج إطاراً فعلياً عبر ffmpeg/ffprobe، تفكّه بنفس تقسيم stackedAlphaVideoRenderer.js
// (نصف علوي = لون، نصف سفلي = قناة ألفا من قناة R) عبر sharp، وترفع PNG شفاف حقيقي. أي فشل في
// أي خطوة يُبتلَع (poster بديل غير ضروري لإتمام رفع الفيديو) فيُترَك videoPosterUrl فارغاً، والعميل
// يتراجع تلقائياً للبطاقة النصية المصغَّرة بدل عرض صندوق أسود (راجع buildPopupVideoMedia)
async function generateStackedAlphaPoster(fileBuffer) {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'popup-poster-'));
    try {
        const srcPath = path.join(tempDir, 'source.mp4');
        const framePath = path.join(tempDir, 'frame.png');
        fs.writeFileSync(srcPath, fileBuffer);

        const durationOut = await execFileP(FFPROBE_PATH, [
            '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', srcPath
        ]);
        const duration = parseFloat(String(durationOut).trim()) || 0;
        const timestamp = duration > 0.2 ? duration / 2 : 0;

        await execFileP(FFMPEG_PATH, [
            '-ss', String(timestamp), '-i', srcPath, '-frames:v', '1', '-f', 'image2', '-y', framePath
        ]);

        const { data, info } = await sharp(framePath).raw().toBuffer({ resolveWithObject: true });
        const { width, height, channels } = info;
        const topHeight = Math.floor(height / 2);
        const rgba = Buffer.alloc(width * topHeight * 4);
        for (let y = 0; y < topHeight; y++) {
            // ⚠️ نفس GFX_EDGE_FEATHER_GLSL بـstackedAlphaVideoRenderer.js بالضبط (نفس smoothstep
            // بنفس الحواف) كي يتطابق الـposter الثابت مع إطار الفيديو الحقيقي المرسوم بـWebGL حرفياً
            const ny = (y + 0.5) / topHeight;
            const featherY = smoothstep(0, 0.08, ny) * smoothstep(0, 0.08, 1 - ny);
            for (let x = 0; x < width; x++) {
                const nx = (x + 0.5) / width;
                const featherX = smoothstep(0, 0.04, nx) * smoothstep(0, 0.04, 1 - nx);
                const topIdx = (y * width + x) * channels;
                const bottomIdx = ((y + topHeight) * width + x) * channels;
                const outIdx = (y * width + x) * 4;
                rgba[outIdx] = data[topIdx];
                rgba[outIdx + 1] = data[topIdx + 1];
                rgba[outIdx + 2] = data[topIdx + 2];
                rgba[outIdx + 3] = Math.round(data[bottomIdx] * featherY * featherX); // قناة R من النصف السفلي = الألفا
            }
        }
        const posterBuffer = await sharp(rgba, { raw: { width, height: topHeight, channels: 4 } }).png().toBuffer();

        return await new Promise((resolve, reject) => {
            const uploadStream = cloudinary.uploader.upload_stream(
                { folder: 'announcement_popup_video_posters', resource_type: 'image' },
                (error, result) => (error ? reject(error) : resolve(result))
            );
            uploadStream.end(posterBuffer);
        });
    } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
    }
}

// ✅ feat/popup-transparent-media: رفع فيديو نافذة الإعلان الشفاف — نفس نمط uploadGiftVideo
// بالضبط، بالإضافة لتوليد poster شفاف حقيقي (راجع generateStackedAlphaPoster أعلاه). فشل توليد
// الـposter لا يُفشِل رفع الفيديو نفسه — posterUrl يُترَك فارغاً فقط
const uploadAnnouncementPopupVideo = async (fileBuffer) => {
    const uploaded = await new Promise((resolve, reject) => {
        const uploadStream = cloudinary.uploader.upload_stream(
            { folder: 'announcement_popup_videos', resource_type: 'video' },
            (error, result) => (error ? reject(error) : resolve(result))
        );
        uploadStream.end(fileBuffer);
    });

    let posterUrl = '';
    try {
        const poster = await generateStackedAlphaPoster(fileBuffer);
        posterUrl = poster.secure_url || '';
        console.log('[announcement-popup] poster شفاف وُلِّد بنجاح:', posterUrl);
    } catch (err) {
        console.warn('[announcement-popup] تعذّر توليد poster شفاف (غير حرج — الفيديو رُفع، lite mode سيتراجع للبطاقة النصية):', err.message);
    }

    return { ...uploaded, posterUrl };
};

// 6. Multer للدردشات
const chatUpload = multer({
    storage: storage,
    limits: {
        fileSize: 10 * 1024 * 1024, // 10MB كحد أقصى
        files: 1
    },
    fileFilter: chatMediaFilter
});

// =================================================
// 🛡️ 6.5 التحقق من النوع الحقيقي للملف عبر توقيع البايتات (Magic Numbers)
// السبب: mimetype واسم الملف يرسلهما العميل ويمكن تزويرهما بسهولة.
// هنا نقرأ البايتات الأولى من المحتوى الفعلي — وهي لا تُزوَّر لأنها الملف نفسه.
// =================================================

// يتحقق من تطابق تسلسل بايتات معيّن عند إزاحة محددة
const bytesMatch = (buf, offset, signature) =>
    signature.every((byte, i) => buf[offset + i] === byte);

const detectRealFileType = (buffer) => {
    if (!buffer || buffer.length < 12) return null;

    // --- صور ---
    if (bytesMatch(buffer, 0, [0xFF, 0xD8, 0xFF])) return 'image/jpeg';
    if (bytesMatch(buffer, 0, [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])) return 'image/png';
    if (bytesMatch(buffer, 0, [0x47, 0x49, 0x46, 0x38])) return 'image/gif';
    // WEBP: "RIFF" ثم "WEBP" عند الإزاحة 8
    if (bytesMatch(buffer, 0, [0x52, 0x49, 0x46, 0x46]) &&
        bytesMatch(buffer, 8, [0x57, 0x45, 0x42, 0x50])) return 'image/webp';

    // --- فيديو/حاويات ---
    // MP4/MOV: "ftyp" عند الإزاحة 4
    if (bytesMatch(buffer, 4, [0x66, 0x74, 0x79, 0x70])) return 'video/mp4';
    // WEBM/MKV (EBML) — تُستخدم للفيديو والصوت المسجّل من المتصفح
    if (bytesMatch(buffer, 0, [0x1A, 0x45, 0xDF, 0xA3])) return 'video/webm';

    // --- صوت ---
    // MP3: إما ترويسة ID3 أو إطار MPEG
    if (bytesMatch(buffer, 0, [0x49, 0x44, 0x33])) return 'audio/mpeg';
    if (buffer[0] === 0xFF && (buffer[1] & 0xE0) === 0xE0) return 'audio/mpeg';
    // WAV: "RIFF" ثم "WAVE"
    if (bytesMatch(buffer, 0, [0x52, 0x49, 0x46, 0x46]) &&
        bytesMatch(buffer, 8, [0x57, 0x41, 0x56, 0x45])) return 'audio/wav';
    // OGG
    if (bytesMatch(buffer, 0, [0x4F, 0x67, 0x67, 0x53])) return 'audio/ogg';

    return null; // نوع غير معروف = مرفوض
};

// حارس يُستدعى بعد اكتمال الرفع للذاكرة، قبل أي إرسال لـ Cloudinary
const assertRealType = (buffer, allowedTypes) => {
    const realType = detectRealFileType(buffer);
    if (!realType) {
        throw new Error('تعذّر التعرف على نوع الملف. الملف تالف أو غير مدعوم.');
    }
    if (!allowedTypes.includes(realType)) {
        throw new Error('محتوى الملف لا يطابق نوعاً مسموحاً به.');
    }
    return realType;
};

// 7. دالة مساعدة لحذف الصورة (أو الفيديو، راجع resourceType — feat/popup-transparent-media)
// القديمة من Cloudinary
const deleteFromCloudinary = async (publicId, resourceType = 'image') => {
    try {
        await cloudinary.uploader.destroy(publicId, { resource_type: resourceType });
    } catch (error) {
        console.error("Error deleting old media from Cloudinary:", error);
    }
};

// 8. دالة مساعدة لاستخراج Public ID من رابط Cloudinary
const getPublicIdFromUrl = (url) => {
    try {
        const parts = url.split('/');
        const publicIdWithExtension = parts[parts.length - 1];
        const publicId = publicIdWithExtension.split('.')[0];
        return publicId;
    } catch (error) {
        return null;
    }
};



// 9. دالة لرفع صور الدردشة مع خيارات حماية
const uploadChatImage = (fileBuffer, options = {}) => {
    return new Promise((resolve, reject) => {
        const uploadOptions = {
            folder: 'chat_images',
            resource_type: 'image',
            transformation: []
        };

        // خيارات الحماية
        if (options.viewOnce) {
            uploadOptions.tags = ['view_once'];
            uploadOptions.context = `view_once=true`;
        }

        if (options.disableSave) {
            uploadOptions.type = 'private';
            uploadOptions.access_mode = 'authenticated';
        }

        if (options.hasWatermark) {
            uploadOptions.transformation.push({
                overlay: {
                    font_family: 'Arial',
                    font_size: 20,
                    text: options.watermarkText || 'Battle Platform',
                    color: 'white'
                },
                gravity: 'south_east',
                x: 10,
                y: 10,
                opacity: 50
            });
        }

        // ضغط الصورة
        uploadOptions.transformation.push({
            quality: 'auto:good',
            fetch_format: 'webp'
        });

        const uploadStream = cloudinary.uploader.upload_stream(
            uploadOptions,
            (error, result) => {
                if (error) reject(error);
                else resolve(result);
            }
        );

        uploadStream.end(fileBuffer);
    });
};

// 10. دالة لرفع صوت الدردشة
const uploadChatVoice = (fileBuffer, duration) => {
    return new Promise((resolve, reject) => {
        // التحقق من المدة (15 ثانية كحد أقصى)
        if (duration && duration > 15) {
            reject(new Error('مدة الرسالة الصوتية تتجاوز 15 ثانية'));
            return;
        }

        const uploadOptions = {
            folder: 'chat_voice',
            resource_type: 'video', // Cloudinary يعامل الصوت كـ video
            format: 'mp3'
        };

        const uploadStream = cloudinary.uploader.upload_stream(
            uploadOptions,
            (error, result) => {
                if (error) reject(error);
                else resolve(result);
            }
        );

        uploadStream.end(fileBuffer);
    });
};

// 11. دالة لرفع فيديو الدردشة
const uploadChatVideo = (fileBuffer, duration, options = {}) => {
    return new Promise((resolve, reject) => {
        // التحقق من المدة (30 ثانية كحد أقصى)
        if (duration && duration > 30) {
            reject(new Error('مدة الفيديو تتجاوز 30 ثانية'));
            return;
        }

        const uploadOptions = {
            folder: 'chat_videos',
            resource_type: 'video',
            format: 'mp4'
        };

        // خيارات الحماية
        if (options.disableSave) {
            uploadOptions.type = 'private';
            uploadOptions.access_mode = 'authenticated';
        }

        if (options.hasWatermark) {
            uploadOptions.overlay = {
                font_family: 'Arial',
                font_size: 24,
                text: options.watermarkText || 'Battle Platform',
                color: 'white'
            };
            uploadOptions.gravity = 'south_east';
            uploadOptions.x = 10;
            uploadOptions.y = 10;
            uploadOptions.opacity = 60;
        }

        const uploadStream = cloudinary.uploader.upload_stream(
            uploadOptions,
            (error, result) => {
                if (error) reject(error);
                else resolve(result);
            }
        );

        uploadStream.end(fileBuffer);
    });
};

// 12. دالة حذف وسائط الدردشة
const deleteChatMedia = async (publicId, resourceType = 'image') => {
    try {
        await cloudinary.uploader.destroy(publicId, {
            resource_type: resourceType,
            invalidate: true
        });
        return true;
    } catch (error) {
        console.error("Error deleting chat media:", error);
        return false;
    }
};

// 12.4 Multer لإيصال تحويل شحن الكوينزات (شام كاش) — صور فقط، سقف 5MB صريح بالطلب. الفحص
// الحاسم (assertRealType على البايتات الفعلية) يبقى بالكنترولر بعد الرفع للذاكرة، قبل
// Cloudinary، كبقية مسارات الرفع بهذا الملف — fileFilter هنا مجرّد فلتر أولي رخيص (mimetype
// يُزوَّر بسهولة من العميل، لا يُعتمَد عليه وحده)
const receiptImageFilter = (req, file, cb) => {
    const allowed = { 'image/jpeg': true, 'image/png': true, 'image/webp': true };
    if (allowed[file.mimetype]) return cb(null, true);
    cb(new Error('الرفع مسموح لصور jpeg/png/webp فقط'));
};
const receiptUploadRaw = multer({
    storage: storage,
    fileFilter: receiptImageFilter,
    limits: { fileSize: 5 * 1024 * 1024 } // 5MB
}).single('file');

// 🐛 نفس نمط customGiftUpload أعلاه بالضبط: يلتقط أخطاء multer (تجاوز 5MB، نوع مرفوض) صراحةً
// ويُترجمها لرسالة عربية 400 واضحة
function receiptUpload(req, res, next) {
    receiptUploadRaw(req, res, (err) => {
        if (!err) return next();
        if (err.code === 'LIMIT_FILE_SIZE') {
            return res.status(400).json({ status: 'fail', message: 'حجم صورة الإيصال يجب ألا يتجاوز 5 ميجابايت' });
        }
        return res.status(400).json({ status: 'fail', message: err.message || 'تعذّر رفع صورة الإيصال' });
    });
}

// 12.5 دالة رفع صورة إشعار تحويل الكوينزات
const uploadReceiptImage = (fileBuffer) => {
    return new Promise((resolve, reject) => {
        const uploadStream = cloudinary.uploader.upload_stream(
            { folder: 'coin_purchase_receipts', resource_type: 'image' },
            (error, result) => {
                if (error) reject(error);
                else resolve(result);
            }
            
        );
        uploadStream.end(fileBuffer);
    });
};

// ✅ صور شرح "أين أجد رقم العملية؟" (لوحة الإدارة — شحن الكوينزات) — نفس middleware الإيصال
// (receiptUpload) بالضبط، مجلّد Cloudinary مختلف فقط
const uploadShamCashHelpImage = (fileBuffer) => {
    return new Promise((resolve, reject) => {
        const uploadStream = cloudinary.uploader.upload_stream(
            { folder: 'sham_cash_help', resource_type: 'image' },
            (error, result) => {
                if (error) reject(error);
                else resolve(result);
            }
        );
        uploadStream.end(fileBuffer);
    });
};

// 12.5. دالة لرفع أغاني مكتبة الغرفة الصوتية (بدون سقف الـ15 ثانية الخاص برسائل الدردشة الصوتية)
const uploadRoomMusic = (fileBuffer) => {
    return new Promise((resolve, reject) => {
        const uploadOptions = {
            folder: 'room_music',
            resource_type: 'video', // Cloudinary يعامل الصوت كـ video
            format: 'mp3'
        };
        const uploadStream = cloudinary.uploader.upload_stream(
            uploadOptions,
            (error, result) => {
                if (error) reject(error);
                else resolve(result);
            }
        );
        uploadStream.end(fileBuffer);
    });
};

// 12.6 دالة رفع أصل إطار بروفايل مُطبَّع محلياً (ملفا webp متحرك+ثابت ناتجا normalize-frames.js
// مباشرة من مسار على القرص، لا buffer بالذاكرة — الملفان جاهزان فعلياً على القرص بهذي النقطة)
// — public_id صريح يضمن تطابق لاحقة "-static" بالرابط الناتج (يُستخدَم بالعميل كاحتياطي اشتقاق
// لو تعذّر وصول حقل staticUrl الصريح من قاعدة البيانات لأي سبب — راجع staticFrameUrl بـapp.js)
const uploadFrameAsset = (filePath, publicId) => {
    return cloudinary.uploader.upload(filePath, {
        folder: 'profile_frames',
        public_id: publicId,
        overwrite: true,
        resource_type: 'image'
    });
};

// 13. التصدير
module.exports = {
    cloudinary,
    upload,                    // للملفات الشخصية (middleware)
    roomCoverUpload,          // لصورة غلاف الغرفة (middleware)
    customGiftUpload,         // لصورة الهدية المخصّصة (middleware)
    frameAssetUpload,         // لأصل إطار بروفايل (middleware — استوديو الإطارات)
    giftVideoUpload,          // لفيديو مؤثر الهدية (middleware — لوحة التحكم)
    uploadGiftVideo,          // دالة رفع فيديو مؤثر الهدية
    cosmeticAssetUpload,      // لصورتَي إطار/زخرفة فقاعة الدردشة (middleware — لوحة التحكم)
    uploadCosmeticAsset,      // دالة رفع صورة إطار/زخرفة فقاعة
    announcementPopupUpload,      // لوسائط نافذة الإعلان المنبثقة (middleware — لوحة التحكم)
    uploadAnnouncementPopupImage, // دالة رفع صورة نافذة الإعلان
    uploadAnnouncementPopupVideo, // دالة رفع فيديو نافذة الإعلان الشفاف + poster
    generateStackedAlphaPoster, // دالة توليد poster شفاف من فيديو ألفا مكدَّس (للاختبار المباشر)
    chatUpload,               // للدردشات (middleware)
    uploadChatImage,          // دالة رفع صور الدردشة
    uploadChatVoice,          // دالة رفع صوت الدردشة
    uploadChatVideo,          // دالة رفع فيديو الدردشة
    uploadRoomMusic,          // دالة رفع أغاني مكتبة الغرفة
    uploadFrameAsset,         // دالة رفع أصل إطار (من ملف على القرص)
    deleteChatMedia,          // دالة حذف وسائط الدردشة
    uploadReceiptImage,        // دالة رفع صورة إشعار التحويل
    receiptUpload,             // لإيصال تحويل الشحن (middleware — صور فقط، 5MB)
    uploadShamCashHelpImage,   // دالة رفع صور شرح "أين أجد رقم العملية؟"
    deleteFromCloudinary,     // دالة حذف عامة
        getPublicIdFromUrl,   // دالة استخراج publicId
    detectRealFileType,       //  كشف النوع الحقيقي من البايتات
    assertRealType            //  حارس التحقق قبل الرفع
};
