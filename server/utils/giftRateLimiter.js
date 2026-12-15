const { createTokenBucket } = require('./tokenBucket');

// 🛡️ طلب صريح (مراجعة أمنية — كومبو الهدايا): سلّة واحدة مشتركة لكل مُرسِل عبر كل مسارات
// إرسال الهدايا معاً (REST /send, /send-batch, /lucky/send، ومسار الكومبو الحيّ gift:combo عبر
// Socket.IO) — بدل عدّادين منفصلين بلا علاقة ببعضهما (كان أحدهما، financialLimiter على
// /lucky/send تحديداً، صارماً جداً: 12 طلب/10 دقائق فقط، يحظر أي ضغط مستمر طبيعي على هدايا
// الحظ). اندفاع 20 طلباً، تعافي 8 طلبات/ثانية — يكفي بوضوح لأسرع ضغط مستمر فعلي مع التجميع
// الحالي بالعميل (دفعة واحدة معلّقة بأي لحظة لكل جلسة كومبو، راجع createComboSender بالعميل)
const giftSendBucket = createTokenBucket({ capacity: 20, refillPerSec: 8 });

function isGiftSendRateLimited(userId) {
    return !giftSendBucket.take(String(userId));
}

module.exports = { isGiftSendRateLimited };
