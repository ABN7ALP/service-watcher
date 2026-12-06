// ملف: noRawProfileImageImg.test.js
// 🛡️ fix/user-image-safety (بند 3): كل <img> لصورة مستخدم يجب أن يمرّ عبر avatarHTML()
// (تهريب + قائمة سماح Cloudinary، راجع isAllowedAvatarSrc/avatarHTML بـapp.js) — لا <img
// src="${...profileImage}"> خام متبقٍ. بحث نصّي فقط، لا تنفيذ — أي <img> جديد يحقن profileImage
// مباشرة بالمستقبل يُسقِط هذا الاختبار فوراً مع رقم السطر بالضبط
const fs = require('fs');
const path = require('path');

const APP_JS = path.join(__dirname, '..', 'app.js');
const RAW_IMG_PROFILE_IMAGE = /<img[^>]*[Pp]rofile[Ii]mage/;

describe('لا <img> خام يحقن profileImage مباشرة — كل مكان يمرّ عبر avatarHTML()', () => {
    test('بحث نصّي شامل بـ app.js', () => {
        const lines = fs.readFileSync(APP_JS, 'utf8').split('\n');
        const violations = [];
        lines.forEach((line, i) => {
            if (RAW_IMG_PROFILE_IMAGE.test(line)) violations.push(`app.js:${i + 1}: ${line.trim()}`);
        });
        expect(violations).toEqual([]);
    });
});
