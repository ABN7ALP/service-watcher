#!/usr/bin/env node
'use strict';

// 🛡️ طلب صريح (المالك — نقطة 0، عطل الكمية المالي ×66): هذا الفحص لا يوصل بيانات الإنتاج محلياً
// أبداً — يُشغَّل فقط على Railway خلف GIFT_QTY_AUDIT=dry (قراءة فقط) ويقرأ MONGODB_URI من بيئته
// الخاصة هناك، لا من أي قيمة يُمرّرها أحد هنا. off (الافتراضي) لا يفعل شيئاً إطلاقاً.
//
// 🔍 حدود هذا الفحص (مهم): سجلّ GiftLog الحالي لا يحفظ comboId/seq إطلاقاً (GiftComboTx الذي
// يحملهما له TTL 24 ساعة فقط ولا يحفظ quantity أصلاً) — فلا يوجد أي عمود بقاعدة البيانات
// يُميّز "إرسال ×1 شرعي حقيقي" عن "جلسة كومبو انهارت كميتها لـ1 بسبب العطل القديم". هذا الفحص
// بوضع dry لا "يُصلح" ولا "يُحدِّد" شيئاً بثقة — فقط يُعِدّ تقريراً إحصائياً (عدد/مجموع سجلّات
// quantity=1 بسياق غرفة/دردشة خاصة خلال الفترة المطلوبة) لمراجعة المالك اليدوية بنفسه عبر Atlas،
// تماماً كما تطلب تعليمات المشروع ("لا وصول مباشر لقاعدة الإنتاج — فقط عبر Atlas أو job مُسيَّج").
// apply غير مُنفَّذة عمداً: لا يوجد أي تصحيح آلي آمن ممكن بلا مراجعة بشرية لكل حالة على حدة.
const mode = process.env.GIFT_QTY_AUDIT || 'off';
if (mode === 'off') {
    console.log('[GIFT_QTY_AUDIT] off — لا شيء يُنفَّذ');
    process.exit(0);
}
if (mode === 'apply') {
    console.error('[GIFT_QTY_AUDIT] apply غير مدعومة — لا يوجد تصحيح آلي آمن بلا مراجعة المالك اليدوية لكل سجلّ. استخدم dry فقط.');
    process.exit(1);
}
if (mode !== 'dry') {
    console.error(`[GIFT_QTY_AUDIT] قيمة غير معروفة: ${mode} (المسموح: off|dry|apply)`);
    process.exit(1);
}

const mongoose = require('mongoose');

async function main() {
    const uri = process.env.MONGODB_URI;
    if (!uri) {
        console.error('[GIFT_QTY_AUDIT] MONGODB_URI غير مضبوطة بهذي البيئة — توقّف بلا أي اتصال');
        process.exit(1);
    }
    await mongoose.connect(uri);
    try {
        const GiftLog = require('../server/models/GiftLog');
        const since = new Date(Date.now() - 1000 * 60 * 60 * 24 * 30); // آخر 30 يوماً فقط — نافذة مراجعة معقولة

        // ✅ مرشّحون محتملون فقط (لا تأكيد): quantity=1 بسياق غرفة صوت، لهدية غير حظ (الحظ
        // دوماً وحداتها الحقيقية 1 لكل سحبة RNG مستقلة أصلاً — لا علاقة لها بهذا العطل إطلاقاً)
        const [totalCount, byDay] = await Promise.all([
            GiftLog.countDocuments({ quantity: 1, room: { $ne: null }, createdAt: { $gte: since } }),
            GiftLog.aggregate([
                { $match: { quantity: 1, room: { $ne: null }, createdAt: { $gte: since } } },
                { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } }, count: { $sum: 1 }, totalPrice: { $sum: '$totalPrice' } } },
                { $sort: { _id: 1 } }
            ])
        ]);

        console.log(`[GIFT_QTY_AUDIT] dry — مرشّحون محتملون (quantity=1 بسياق غرفة، آخر 30 يوماً): ${totalCount}`);
        console.log('[GIFT_QTY_AUDIT] هذا عدد "محتمل" فقط — لا تمييز ممكن بالبيانات الحالية بين إرسال ×1 شرعي وجلسة كومبو انهارت كميتها. راجع يدوياً عبر Atlas قبل أي إجراء.');
        for (const row of byDay) {
            console.log(`  ${row._id}: ${row.count} سجلّ، مجموع totalPrice=${row.totalPrice}`);
        }
    } finally {
        await mongoose.disconnect();
    }
}

main().catch((err) => {
    console.error('[GIFT_QTY_AUDIT] فشل:', err);
    process.exit(1);
});
