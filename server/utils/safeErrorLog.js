// 🛡️ fix/mongo-error-logging: الأخطاء القادمة من mongoose/MongoClient قد تضمِّن سلسلة الاتصال
// الكاملة (بما فيها اسم المستخدم/كلمة المرور) داخل نص الرسالة نفسها عند أخطاء تحليل الـURI أو
// معالجة الاتصال (CVE-2026-129930 بتعبير mongodb driver <7.9.1 — نسختنا الحالية 5.9.2 مُصابة).
// نطبع err.name + err.message فقط (لا الكائن كاملاً) وبعد إخفاء أي بيانات اعتماد قد تتسرّب
// داخل نص الرسالة نفسها، كطبقة دفاع ثانية مستقلة عن ترقية الحزمة.
const MONGO_URI_CREDENTIALS = /(mongodb(?:\+srv)?:\/\/)([^/@\s]+)@/gi;

function maskMongoCredentials(text) {
    return String(text).replace(MONGO_URI_CREDENTIALS, '$1***@');
}

function formatSafeError(err) {
    const name = (err && err.name) || 'Error';
    const message = maskMongoCredentials((err && err.message) || String(err));
    return `${name}: ${message}`;
}

module.exports = { maskMongoCredentials, formatSafeError };
