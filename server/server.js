require('dotenv').config();
const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const mongoose = require('mongoose');
const setupMiddleware = require('./middleware/globalMiddleware');
const setupErrorHandlers = require('./middleware/errorHandlers');
const initializeSocket = require('./services/socketService');
const migrationGate = require('./utils/migrationGate');

// --- تهيئة التطبيق والخادم ---
const app = express();
const server = http.createServer(app);

// 🛡️ مراجعة ما قبل الدمج (6 عوائق — PR #131، عائق #1): أول middleware على الإطلاق — ترافيك
// HTTP يُرفَض بـ503 طالما ترحيل إعادة التسمية ×10 لم يكتمل بعد (راجع migrationGate.js). لا
// قيمة لهذي الحراسة إلا لو server.listen() أيضاً لا يُستدعى إلا بعد اكتمال الترحيل — راجع
// أسفل الملف (نُقل من استدعاء فوري متوازٍ مع الاتصال بقاعدة البيانات إلى داخل سلسلة الإقلاع)
app.use(migrationGate.maintenanceMiddleware);

// --- إعدادات أساسية ---
// 🛡️ إصلاح جذري (مراجعة أمنية — redteam-audit-1، البند #4): كانت 1 ثابتة دوماً — تجعل
// Express يثق بآخر قيمة X-Forwarded-For كعنوان العميل الحقيقي حتى بلا أي خادم وكيل حقيقي
// أمامها فعلياً يُعيد كتابة هذا الرأس. أُثبِت فعلياً: 520 طلباً بقيمة X-Forwarded-For مزوَّرة
// مختلفة كل مرة لم تُصطَد بمحدد المعدل العام/تسجيل الدخول/التسجيل إطلاقاً (كلها مفاتيحها من
// req.ip) — تجاوز كامل لحماية مكافحة التخمين/إنشاء حسابات جماعية.
//
// 🛡️ تصحيح لاحق (مراجعة PR #111 — BLOCKER حقيقي رصده المُراجِع): الإصلاح الأصلي جعل false
// الافتراضي دوماً بلا TRUST_PROXY صريح — لكن الإنتاج الفعلي يعمل على Railway خلف وكيلها
// الحقيقي (edge proxy) دوماً. false هناك يعني req.ip = عنوان Railway الداخلي نفسه لكل
// المستخدمين جميعاً بلا استثناء — فكل محددات المعدل (العام/الدخول/التسجيل) تتقاسم دلواً واحداً
// فعلياً: محاولات دخول فاشلة من مستخدم واحد تُقفِل الموقع كاملاً لكل المستخدمين بضع دقائق فقط.
// resolveTrustProxySetting تكتشف الآن Railway تلقائياً (RAILWAY_ENVIRONMENT/RAILWAY_PROJECT_ID
// مُضبوطتان تلقائياً بكل بيئة Railway حقيقية) وتفترض 1 (قفزة وكيل حقيقية واحدة تُعيد كتابة
// X-Forwarded-For بنفسها فعلياً) — TRUST_PROXY الصريح يبقى له الأولوية دوماً فوق هذا الاكتشاف
const { resolveTrustProxySetting, isRailwayEnvironment } = require('./utils/trustProxy');
const trustProxySetting = resolveTrustProxySetting(process.env);
app.set('trust proxy', trustProxySetting);
console.log(`🔒 trust proxy = ${JSON.stringify(trustProxySetting)}${
    process.env.TRUST_PROXY ? ' (من متغيّر البيئة TRUST_PROXY)' :
    isRailwayEnvironment(process.env) ? ' (اكتُشفت بيئة Railway تلقائياً)' :
    ' (لا TRUST_PROXY ولا بيئة Railway — افتراضي آمن)'
}`);

// --- تطبيق الـ Middleware العام ---
setupMiddleware(app);


// --- تهيئة وتشغيل Socket.IO ---
const io = initializeSocket(server);
// 🛡️ نفس حراسة الصيانة أعلاه لكن لاتصالات Socket.IO — ترفض الاتصال فوراً طالما الترحيل
// لم يكتمل بعد (بديل middleware الطلب العادي، فلا تواصل حيّ غير محمي بهذي الفترة القصيرة)
io.use(migrationGate.socketGate);
// ✅ مهمة دورية لإنهاء الإطارات المنتهية تلقائياً
const { startFrameExpiryJob } = require('./utils/frameExpiryJob');
startFrameExpiryJob(io);
app.set('socketio', io);
app.use((req, res, next) => {
    req.io = io;
    next();
});



// --- خدمة الملفات الثابتة للواجهة الأمامية ---
// 🛡️ feat/gift-display-engine (بند 5): /js و/dist تُخدَّمان بتخزين مؤقت عام لعام كامل (immutable)
// — كل رابط هنا يحمل ?v=<commit> (راجع appVersion.js + index.html أدناه)، فنشرة جديدة تعني رابطاً
// جديداً كلياً لا نسخة قديمة مخبّأة بالهاتف، بينما إعادة فتح الصفحة بنفس النشرة لا تُعيد التنزيل
// إطلاقاً. يجب أن تسبق express.static(public) العام أدناه (الأسبقية بترتيب التسجيل بـExpress)
const STATIC_CACHE_OPTIONS = { maxAge: 31536000000, immutable: true }; // ✅ 31536000 ثانية بالضبط (1y تقريبية بـms تساوي 365.25 يوماً، لا 365)
app.use('/js', express.static(path.join(__dirname, '../public/js'), STATIC_CACHE_OPTIONS));
app.use('/dist', express.static(path.join(__dirname, '../public/dist'), STATIC_CACHE_OPTIONS));
// 🛡️ chore/no-cdn: مكتبات الواجهة الخارجية (Chart.js/Cropper.js/canvas-confetti) تُخدَّم من
// node_modules مباشرة بدل CDN خارجي — رقم الإصدار بالمسار نفسه (immutable 1y) كـ/js و/dist
// أعلاه، فترقية الحزمة بـpackage.json تعني مساراً جديداً كلياً لا نسخة قديمة مخبّأة بالهاتف.
// عميل Socket.IO لا يحتاج مساراً مماثلاً — socket.io الخادم نفسه يخدمه تلقائياً على
// /socket.io/socket.io.js بإصدار يطابق خادمنا دوماً (serveClient لم يُعطَّل بـsocketService.js)
const readVendorVersion = (pkg) => JSON.parse(fs.readFileSync(path.join(__dirname, `../node_modules/${pkg}/package.json`), 'utf8')).version;
const chartjsVersion = readVendorVersion('chart.js');
const cropperjsVersion = readVendorVersion('cropperjs');
const confettiVersion = readVendorVersion('canvas-confetti');
app.use(`/vendor/chart.js@${chartjsVersion}`, express.static(path.join(__dirname, '../node_modules/chart.js/dist'), STATIC_CACHE_OPTIONS));
app.use(`/vendor/cropperjs@${cropperjsVersion}`, express.static(path.join(__dirname, '../node_modules/cropperjs/dist'), STATIC_CACHE_OPTIONS));
app.use(`/vendor/canvas-confetti@${confettiVersion}`, express.static(path.join(__dirname, '../node_modules/canvas-confetti/dist'), STATIC_CACHE_OPTIONS));
// يخدم باقي الملفات الثابتة (صور، vendor، إلخ) بتخزين مؤقت افتراضي عادي (لا immutable)
// 🛡️ index:false ضروري — وإلا express.static يخدم public/index.html تلقائياً لطلب "/" قبل أن
// يصل مسار "التقاط الكل" أسفل الملف إطلاقاً، فتظهر النسخة الأصلية بلا ?v= المحقونة دوماً
app.use(express.static(path.join(__dirname, '../public'), { index: false }));


// --- مسارات API ---
app.use('/api/auth', require('./routes/authRoutes')); // ✅ أضف هذا السطر
app.use('/api/messages', require('./routes/messageRoutes')); // ✅ أضف هذا السطر
app.use('/api/users', require('./routes/userRoutes')); // ✅✅ أضف هذا السطر
app.use('/api/friends', require('./routes/friendRoutes')); // ✅✅ أضف هذا السطر
app.use('/api/blocks', require('./routes/blockRoutes')); // ✅ أضف هذا السطر
app.use('/api/private-chat', require('./routes/privateChatRoutes')); // ⭐ الجديد
app.use('/api/chat-media', require('./routes/chatMediaRoutes')); // ⭐ الجديد
app.use('/api/admin', require('./routes/admin')); // ✅ لوحة التحكم
app.use('/api/frames', require('./routes/frameRoutes')); // ✅ سنضيفها بالفقرة 6
app.use('/api/gifts', require('./routes/giftRoutes')); // ✅ نظام الهدايا والمتصدرين
app.use('/api/fanclub', require('./routes/fanClubRoutes')); // ✅ نظام نادي المعجبين
app.use('/api/withdrawals', require('./routes/withdrawalRoutes'));
app.use('/api/voice-room', require('./routes/voiceRoomRoutes')); // ✅ حالة مقاعد الغرفة الصوتية
app.use('/api/pk-league', require('./routes/pkLeagueRoutes')); // ✅ دوري PK الأسبوعي (ترتيب/غرفتي/مواجهات)
app.use('/api/coin-purchase', require('./routes/coinPurchaseRoutes')); // ✅ تحويل داخلي رصيد↔كوينز فقط (الشحن الخارجي انتقل لـ/api/wallet)
app.use('/api/wallet', require('./routes/walletRoutes')); // ✅ شحن الكوينزات عبر شام كاش بالعروض (feat/wallet-recharge-v1)
app.use('/api/cosmetics', require('./routes/cosmeticRoutes')); // ✅ فقاعات الدردشة/إعلانات الدخول (يحل محل bubble-skins)
app.use('/api/checkin', require('./routes/checkinRoutes')); // ✅ هدايا الدخول اليومي (feat/daily-checkin)
app.use('/api/announcements', require('./routes/announcementRoutes')); // ✅ نوافذ الإعلانات المنبثقة (feat/announcement-popups)
app.use('/api/gift-redemption', require('./routes/giftRedemptionRoutes'));
app.use('/api/deposits', require('./routes/depositRoutes')); // ✅ نظام شحن الرصيد الدولاري (منفصل عن الكوينز)
app.use('/api/reports', require('./routes/reportRoutes')); // ✅ نظام البلاغات
app.use('/api/agents', require('./routes/agentRoutes')); // ✅ وكلاء الشحن المعتمدون (feat/agents-v1)
app.use('/api/support', require('./routes/supportRoutes')); // ✅ نظام الدعم الفني والاستئناف
app.use('/api/music', require('./routes/musicRoutes')); // ✅ مكتبة أغاني مشتركة للغرف الصوتية
app.use('/api/suggestions', require('./routes/suggestionRoutes')); // ✅ صندوق اقتراحات/ملاحظات عام
app.use('/api/client-errors', require('./routes/clientErrorRoutes')); // ✅ أخطاء الواجهة التي يواجهها المستخدمون -> لوحة التحكم
app.use('/api/client-compat', require('./routes/clientCompatRoutes')); // ✅ room-ux-v2 بند 5: عدّاد مجهول لمتصفحات لا تدعم الميزات الحرجة -> لوحة التحكم


// --- مسار "التقاط الكل" لخدمة الواجهة الأمامية --
// 🛡️ feat/gift-display-engine (بند 5): نُحقِن ?v=<commit> بمصدري style.css وbrowser-gate.js هنا
// مرة واحدة فقط عند الإقلاع (لا بكل طلب — index.html لا يتغيّر بنفس عملية التشغيل) — browser-gate.js
// يُمرِّر نفس المعرّف بدوره لـgiftEngine.js/app.js (راجع تعليقه). بلا هذا الحقن تبقى هذي الروابط
// الثلاثة تحت rendering عام 1y/immutable أعلاه فتُخدَّم نسخة قديمة مخبّأة بالهاتف للأبد بعد كل نشرة
const { resolveAppVersion } = require('./utils/appVersion');
const appVersion = resolveAppVersion(process.env);
console.log(`📦 appVersion (تخزين مؤقت الأصول الثابتة) = ${appVersion}`);
const indexHtmlTemplate = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
const indexHtmlVersioned = indexHtmlTemplate
    .replace('href="/dist/style.css"', `href="/dist/style.css?v=${appVersion}"`)
    .replace('src="/js/browser-gate.js"', `src="/js/browser-gate.js?v=${appVersion}"`);
app.get('*', (req, res) => {
    res.type('html').send(indexHtmlVersioned);
});

// --- معالجة الأخطاء (يجب أن يكون آخر middleware) ---
setupErrorHandlers(app);

// --- الاتصال بقاعدة البيانات ---
const PORT = process.env.PORT || 5000;
mongoose.connect(process.env.MONGODB_URI)
        .then(async () => {
        console.log('✅ MongoDB connected successfully.');
        await require('./utils/autoSeed')();

        // 🛡️ راجع #181: تفريغ profileImage/coverImage القديمة غير المسموحة (ما قبل isAllowedUserImageUrl)
        // — تحكّم مُشغِّل صريح عبر IMAGE_URL_CLEANUP (off|dry|apply)، إضافي بالكامل ولا يحجب شيئاً
        await require('./utils/imageUrlCleanupJob').resolveStartup();

        // 🛡️ hotfix: تدقيق دفاعي لشحن الوكلاء (راجع agentTopupRepairJob.js) — AGENT_TOPUP_REPAIR=off|dry|apply
        await require('./utils/agentTopupRepairJob').resolveStartup();

        // 🛡️ fanclub-v2: يُعيد حساب عدّادي User.fanClub.memberCount/activeCount تصحيحاً دورياً —
        // إضافي بالكامل تماماً كترحيل المتابعة أعلاه (راجع fanClubV2Migration.js)
        await require('./utils/fanClubV2Migration').resolveMigrationStartup();

        // 🛡️ دفتر الأستاذ (feat/wallet-ledger-v1): إعادة تسمية العملة ×10 — تحكّم مُشغِّل صريح
        // عبر WALLET_MIGRATION بدل تشغيل تلقائي عند كل إقلاع (مراجعة ما قبل الدمج، تعليق
        // لاحق): unset/'off' لا يُشغِّل الترحيل إطلاقاً ويبقى الموقع بوضع الصيانة (503)؛ 'dry'
        // يُعاين فقط (بلا كتابة) ويبقى بوضع الصيانة أيضاً؛ 'apply' يُنفِّذ فعلياً (قابل
        // للاستئناف) ثم يفتح الموقع. القيمة تُتجاهَل تماماً إن كان الترحيل مكتملاً فعلاً —
        // راجع resolveMigrationStartup. مهام منح الكوينز/المكافآت الدورية (نادي المعجبين/PK)
        // لا تبدأ إلا بعد ready:true كي لا تعمل على مقياس قديم بينما الترحيل معلَّق
        const migrationStartup = await require('./utils/walletRedenominationMigration').resolveMigrationStartup();
        if (migrationStartup.ready) {
            migrationGate.markReady();
            require('./utils/mediaCleanupJob').startMediaCleanupJob(); // ✅ حذف تلقائي كل 24 ساعة (رسائل + وسائط Cloudinary)
            require('./utils/fanClubWeeklyFrameJob').startFanClubWeeklyFrameJob(io); // ✅ منح إطار المساهم لفائزي الأسبوع تلقائياً
            require('./utils/fanClubWeeklyResultJob').startFanClubWeeklyResultJob(); // ✅ تجميد ترتيب نوادي المعجبين لكل أسبوع مكتمل (تبويب "الأسبوع الماضي")
            require('./utils/pkSeasonCloseJob').startPkSeasonCloseJob(io); // ✅ إغلاق موسم دوري PK الأسبوعي + منح مكافآت المراكز تلقائياً
            require('./utils/dependencyHealthJob').startDependencyHealthJob(); // ✅ فحص صحة الاعتماديات (outdated/audit) — مؤجَّل دقيقتين عند الإقلاع ثم يومياً
            require('./utils/walletReconciliationJob').startWalletReconciliationJob(); // ✅ تحقّق يومي: مجموع دفتر الأستاذ = الرصيد المخزَّن لكل محفظة — مؤجَّل 3 دقائق عند الإقلاع ثم يومياً
            require('./utils/depositIntentExpiryJob').startDepositIntentExpiryJob(); // ✅ شحن الكوينزات: تعطيل طلبات awaiting_payment منتهية الصلاحية (30 دقيقة) تلقائياً
            // ✅ استوديو الإطارات: تهيئة idempotent — تملأ assetUrl/staticUrl/display الناقصة فقط
            // (الإطارات الـ11 الأصلية من frame-display.json)، بلا لمس أي إطار عدَّله الأدمن مسبقاً
            await require('./models/ProfileFrame').seedDisplayDefaults();
            // ✅ إصلاح فهرس slug القديم قبل أي شيء (يمنع خطأ E11000 عند إنشاء غرف جديدة)
            await require('./models/VoiceRoom').fixSlugIndex();
            // ✅ تنظيف أي مقاعد صوتية مكررة تراكمت قبل إصلاح القفل التسلسلي (مرة واحدة عند كل إقلاع، آمنة تماماً)
            await require('./models/VoiceRoom').deduplicateSeats();
            // ✅ feat/live-hours-host-center: تعافٍ من انهيار الخادم — جلسة بث بقيت مفتوحة من
            // عملية سابقة (لا host-end-broadcast ولا مكنسة انقطاع وصلت لها) تُغلَق عند آخر تِك
            // مؤكَّد فعلياً (راجع LiveSession.recoverStaleOnBoot)
            const recoveredSessions = await require('./models/LiveSession').recoverStaleOnBoot();
            if (recoveredSessions > 0) console.log(`🛡️ [LIVE-HOURS] أُغلقت ${recoveredSessions} جلسة بث عالقة من تشغيل سابق`);
        } else {
            console.log(`🛑 الموقع بوضع الصيانة (503) — الترحيل لم يكتمل بعد (WALLET_MIGRATION=${migrationStartup.mode})`);
        }

        // --- تشغيل الخادم --- ✅ دوماً (بصرف النظر عن ready) كي يستطيع الموقع الاستجابة فعلياً
        // بـ503 صيانة حين لا يكون جاهزاً، بدل تعطّل الاتصال بالكامل
        server.listen(PORT, () => {
            console.log(`🚀 Server running in ${process.env.NODE_ENV} mode on port ${PORT}`);
        });
    })
    .catch(err => console.error('❌ MongoDB connection error:', require('./utils/safeErrorLog').formatSafeError(err)));

// --- معالجة الأخطاء غير المتوقعة ---
// 🐛 إصلاح جوهري لعلّة "الموقع يتوقف بالكامل 30-60 ثانية أحياناً": كان أي وعد (Promise)
// مرفوض بلا معالجة بأي مكان بالتطبيق (حتى خطأ بسيط بطلب واحد من مستخدم واحد، مثل قراءة
// حقل من مستند لم يُملأ/populate بشكل متوقع) يوقف الخادم بأكمله فوراً (server.close +
// process.exit) — لكل المستخدمين، كل الغرف، كل البثوث المباشرة دفعة واحدة، لحين إعادة
// تشغيل المنصة المستضيفة للعملية (Railway/PM2...) تلقائياً — وهذا ما يفسّر التعطّل الكامل
// المتكرر لدقيقة تقريباً. هذا النمط ("crash on any unhandled rejection") مناسب لسكربتات
// قصيرة العمر، لكنه هش جداً لسيرفر Socket.IO حيّ يخدم عشرات الغرف والمستخدمين المتزامنين
// بآن واحد — خطأ منعزل بطلب هدية واحد مثلاً لا يجب أن يُسقط الجميع. الحل: تسجيل الخطأ
// بوضوح بالسجلات للتشخيص، دون إيقاف الخدمة — بقية الغرف/المستخدمين يستمرون بلا انقطاع.
process.on('unhandledRejection', (err) => {
    console.error('⚠️ UNHANDLED REJECTION (تم تسجيله، الخادم مستمر بالعمل):');
    console.error(err?.stack || err);
});

// ✅ نفس المنطق لأي استثناء متزامن غير مُمسوك بالكامل — يُسجَّل بوضوح دون إسقاط الخدمة بأكملها
process.on('uncaughtException', (err) => {
    console.error('⚠️ UNCAUGHT EXCEPTION (تم تسجيله، الخادم مستمر بالعمل):');
    console.error(err?.stack || err);
});
