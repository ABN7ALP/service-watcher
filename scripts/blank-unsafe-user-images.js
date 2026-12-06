#!/usr/bin/env node
'use strict';

// ملف: scripts/blank-unsafe-user-images.js
// 🛡️ fix/user-image-safety: بعد إضافة تحقق isAllowedImageUrl (Cloudinary سحابتنا فقط أو فارغ)
// على User.profileImage/coverImage، أي قيمة محفوظة سابقاً (الافتراضي القديم الخارجي ibb.co، أو
// أي رابط آخر كان قد دخل بطريقة ما قبل هذا الإصلاح) تصبح غير صالحة الآن — لا تُرفَض تلقائياً
// بالمستندات الموجودة أصلاً (التحقق يعمل فقط عند .save()/findOneAndUpdate بـrunValidators، لا
// بقراءتها)، فتبقى محفوظة كما هي إلى أن تُعدَّل. هذا السكربت يفحصها صراحة ويُفرِّغها (null) —
// dry-run افتراضياً (لا كتابة، تقرير فقط)؛ --apply للتنفيذ الفعلي.
require('dotenv').config();
const mongoose = require('mongoose');
const { isAllowedImageUrl } = require('../server/utils/mediaUrl');

async function main() {
    const apply = process.argv.includes('--apply');

    if (!process.env.MONGODB_URI) {
        console.error('❌ MONGODB_URI غير مُعرَّف بالبيئة');
        process.exit(1);
    }
    if (!process.env.CLOUDINARY_CLOUD_NAME) {
        console.error('❌ CLOUDINARY_CLOUD_NAME غير مُعرَّف بالبيئة — isAllowedImageUrl سيرفض كل رابط');
        process.exit(1);
    }

    await mongoose.connect(process.env.MONGODB_URI);
    console.log(`✅ متصل بقاعدة البيانات — ${apply ? 'تنفيذ فعلي (--apply)' : 'معاينة فقط (dry-run)، لا كتابة فعلية'}`);

    const User = require('../server/models/User');

    // ✅ كل مستند بحقل profileImage أو coverImage غير فارغ — الفحص الفعلي (isAllowedImageUrl)
    // يحدث بالذاكرة هنا، لا بالاستعلام نفسه (رابط Cloudinary سحابتنا شكله متغيّر بالمسار، لا
    // يمكن حصره بتعبير نمطي Mongo بسيط وموثوق بنفس دقة الدالة المُستخدَمة بالتحقق الحقيقي)
    const candidates = await User.find({
        $or: [{ profileImage: { $nin: [null, ''] } }, { coverImage: { $nin: [null, ''] } }]
    }).select('username customId profileImage coverImage').lean();

    const badProfileImage = [];
    const badCoverImage = [];
    for (const u of candidates) {
        if (u.profileImage && !isAllowedImageUrl(u.profileImage)) badProfileImage.push(u);
        if (u.coverImage && !isAllowedImageUrl(u.coverImage)) badCoverImage.push(u);
    }

    console.log(`\nفُحص ${candidates.length} مستخدماً بصورة/غلاف محفوظ.`);
    console.log(`profileImage غير مسموح به: ${badProfileImage.length}`);
    console.log(`coverImage غير مسموح به: ${badCoverImage.length}`);

    const sample = (list) => list.slice(0, 10).map(u => `  - ${u.username} (${u.customId}): ${u.profileImage || u.coverImage}`).join('\n');
    if (badProfileImage.length) console.log(`\nعيّنة profileImage (أول 10):\n${sample(badProfileImage)}`);
    if (badCoverImage.length) console.log(`\nعيّنة coverImage (أول 10):\n${sample(badCoverImage)}`);

    if (apply) {
        const profileIds = badProfileImage.map(u => u._id);
        const coverIds = badCoverImage.map(u => u._id);
        if (profileIds.length) await User.updateMany({ _id: { $in: profileIds } }, { $set: { profileImage: null } });
        if (coverIds.length) await User.updateMany({ _id: { $in: coverIds } }, { $set: { coverImage: null } });
        console.log(`\n✅ تم التفريغ فعلياً: profileImage×${profileIds.length}, coverImage×${coverIds.length}`);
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
