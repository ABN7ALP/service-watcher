// ملف: server/utils/imageUrlCleanupJob.js
// 🛡️ راجع #181: نفس منطق scripts/blank-unsafe-user-images.js، لكن مُشغَّلاً عند الإقلاع عبر
// IMAGE_URL_CLEANUP=off|dry|apply (نفس فكرة FOLLOW_MIGRATION) بدل تسليم رابط قاعدة البيانات
// لأحد لتشغيله يدوياً بالإنتاج. off (الافتراضي): لا شيء. dry: يعدّ فقط ويُسجّل بالِـlog. apply:
// يُفرِّغ (null) فعلياً القيم غير المسموحة ويُسجّل العدد. لا يحجب server.listen() — إضافي بطبيعته
// تماماً كترحيل المتابعة (لا تعارض مع مسار الحفظ الحي: نفس isAllowedUserImageUrl المستخدَم بالتحقق)
const User = require('../models/User');
const { isAllowedUserImageUrl } = require('./mediaUrl');

async function findUnsafeImages() {
    const candidates = await User.find({
        $or: [{ profileImage: { $nin: [null, ''] } }, { coverImage: { $nin: [null, ''] } }]
    }).select('_id profileImage coverImage').lean();

    const badProfileImage = candidates.filter(u => u.profileImage && !isAllowedUserImageUrl(u.profileImage));
    const badCoverImage = candidates.filter(u => u.coverImage && !isAllowedUserImageUrl(u.coverImage));
    return { badProfileImage, badCoverImage };
}

async function runCleanup({ dryRun = true } = {}) {
    const { badProfileImage, badCoverImage } = await findUnsafeImages();

    if (!dryRun) {
        const profileIds = badProfileImage.map(u => u._id);
        const coverIds = badCoverImage.map(u => u._id);
        if (profileIds.length) await User.updateMany({ _id: { $in: profileIds } }, { $set: { profileImage: null } });
        if (coverIds.length) await User.updateMany({ _id: { $in: coverIds } }, { $set: { coverImage: null } });
    }

    return { dryRun, badProfileImageCount: badProfileImage.length, badCoverImageCount: badCoverImage.length };
}

const IMAGE_URL_CLEANUP_OFF_MESSAGE = 'Image URL cleanup not run. Set IMAGE_URL_CLEANUP=dry to preview or =apply to run.';

// ✅ تُستدعى من server.js بالتوازي مع FOLLOW_MIGRATION — معلوماتية باللوغ فقط، لا تتحكّم
// بـmigrationGate ولا تحجب أي ترافيك إطلاقاً
async function resolveStartup({ env = process.env } = {}) {
    const requested = String(env.IMAGE_URL_CLEANUP || '').trim().toLowerCase();
    if (requested === 'apply') {
        const result = await runCleanup({ dryRun: false });
        console.log(`[IMAGE URL CLEANUP] apply — profileImage مُفرَّغ=${result.badProfileImageCount}, coverImage مُفرَّغ=${result.badCoverImageCount}`);
        return result;
    }
    if (requested === 'dry') {
        const result = await runCleanup({ dryRun: true });
        console.log(`[IMAGE URL CLEANUP] معاينة فقط (dry) — profileImage سيُفرَّغ=${result.badProfileImageCount}, coverImage سيُفرَّغ=${result.badCoverImageCount}`);
        return result;
    }
    console.log(`[IMAGE URL CLEANUP] ${IMAGE_URL_CLEANUP_OFF_MESSAGE}`);
    return { dryRun: null, skipped: true };
}

module.exports = { runCleanup, findUnsafeImages, resolveStartup, IMAGE_URL_CLEANUP_OFF_MESSAGE };
