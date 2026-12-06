#!/usr/bin/env node
'use strict';

// ملف: scripts/blank-unsafe-user-images.js
// 🛡️ fix/user-image-safety: فحص/تفريغ يدوي من سطر الأوامر — نفس منطق server/utils/imageUrlCleanupJob.js
// (المُشغَّل تلقائياً عند الإقلاع عبر IMAGE_URL_CLEANUP). dry-run افتراضياً؛ --apply للتنفيذ الفعلي.
require('dotenv').config();
const mongoose = require('mongoose');

async function main() {
    const apply = process.argv.includes('--apply');

    if (!process.env.MONGODB_URI) {
        console.error('❌ MONGODB_URI غير مُعرَّف بالبيئة');
        process.exit(1);
    }
    if (!process.env.CLOUDINARY_CLOUD_NAME) {
        console.error('❌ CLOUDINARY_CLOUD_NAME غير مُعرَّف بالبيئة — isAllowedUserImageUrl سيرفض كل رابط Cloudinary');
        process.exit(1);
    }

    await mongoose.connect(process.env.MONGODB_URI);
    console.log(`✅ متصل بقاعدة البيانات — ${apply ? 'تنفيذ فعلي (--apply)' : 'معاينة فقط (dry-run)، لا كتابة فعلية'}`);

    const { findUnsafeImages, runCleanup } = require('../server/utils/imageUrlCleanupJob');
    const { badProfileImage, badCoverImage } = await findUnsafeImages();

    console.log(`\nprofileImage غير مسموح به: ${badProfileImage.length}`);
    console.log(`coverImage غير مسموح به: ${badCoverImage.length}`);

    const sample = (list) => list.slice(0, 10).map(u => `  - ${u._id}: ${u.profileImage || u.coverImage}`).join('\n');
    if (badProfileImage.length) console.log(`\nعيّنة profileImage (أول 10):\n${sample(badProfileImage)}`);
    if (badCoverImage.length) console.log(`\nعيّنة coverImage (أول 10):\n${sample(badCoverImage)}`);

    const result = await runCleanup({ dryRun: !apply });
    if (apply) {
        console.log(`\n✅ تم التفريغ فعلياً: profileImage×${result.badProfileImageCount}, coverImage×${result.badCoverImageCount}`);
    } else {
        console.log(`\nهذي معاينة فقط — لم تُكتَب أي قيمة. أعد التشغيل بـ--apply للتنفيذ الفعلي.`);
    }

    await mongoose.disconnect();
    process.exit(0);
}

main().catch(err => {
    console.error('❌ فشل تشغيل السكربت:', err);
    process.exit(1);
});
