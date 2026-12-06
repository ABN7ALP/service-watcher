// ملف: server/utils/mediaUrl.js
// 🛡️ fix/user-image-safety: الحارس الوحيد الموحَّد لأي رابط صورة يُحفَظ كنص خام قادم (مباشرة
// أو مستقبلاً) من إدخال مستخدم — profileImage/coverImage وغيرها. يسمح فقط برابط Cloudinary
// الخاص بسحابتنا نحن (cloud_name من البيئة) أو فارغ/null (يعني "لا صورة" — العميل يعرض بديل
// الحرف الملوَّن). نفس المنطق بالضبط كان مكرَّراً بـisAllowedCosmeticAssetUrl (CosmeticItem.js)
// وisValidMediaUrl (privateChatController.js) — موحَّد هنا الآن، وكلاهما يستدعيانه بدل تكرار الشرط
function isAllowedImageUrl(url) {
    if (url === null || url === undefined || url === '') return true;
    if (typeof url !== 'string' || url.length > 2000) return false;
    const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
    if (!cloudName) return false;
    try {
        const parsed = new URL(url);
        return parsed.protocol === 'https:' &&
            parsed.hostname === 'res.cloudinary.com' &&
            parsed.pathname.startsWith(`/${cloudName}/`);
    } catch {
        return false;
    }
}

module.exports = { isAllowedImageUrl };
