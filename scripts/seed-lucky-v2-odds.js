#!/usr/bin/env node
'use strict';

// ملف: scripts/seed-lucky-v2-odds.js
// ✅ v2 (ضغطة واحدة = سحبة واحدة): يُنشئ نسخة جديدة من جدول الاحتمالات الأساسي (kind='base')
// لكل فئة بالقيم الجديدة المُحدَّدة صراحة (راجع server/utils/luckyOddsGenerate.js) — idempotent:
// لا يفعل شيئاً لو النسخة النشِطة الحالية سببها (reason) يبدأ بـ"v2 per-tap" بالفعل. يُشغَّل يدوياً
// فقط ضد MONGODB_URI بالبيئة — لا تطبيق تلقائي عند إقلاع السيرفر (قرار إداري صريح مطلوب لتفعيل
// أي جدول احتمالات جديد، نفس فلسفة adminController.updateLuckyGiftTiers)
require('dotenv').config();
const mongoose = require('mongoose');

async function main() {
    if (!process.env.MONGODB_URI) {
        console.error('❌ MONGODB_URI غير مُعرَّف بالبيئة');
        process.exit(1);
    }
    await mongoose.connect(process.env.MONGODB_URI);
    console.log('✅ متصل بقاعدة البيانات');

    const LuckyOddsVersion = require('../server/models/LuckyOddsVersion');
    const { V2_BASE_TABLES } = require('../server/utils/luckyOddsGenerate');
    const REASON = 'v2 per-tap';

    for (const tier of ['normal', 'medium', 'premium']) {
        const active = await LuckyOddsVersion.getActive(tier, 'base');
        if (active && active.reason && active.reason.startsWith(REASON)) {
            console.log(`⏭️  ${tier}: نسخة v2 موجودة بالفعل (v${active.version}) — تخطّي`);
            continue;
        }
        const { odds, rtpPpm } = V2_BASE_TABLES[tier];
        // ✅ نسب المضيف/الغرفة/الصندوق تبقى كما كانت بالنسخة النشِطة الحالية (لم يطلب المالك
        // تغييرها بـv2) — لو لم توجد نسخة سابقة أصلاً نستخدم الافتراضي القديم كسقوط آمن فقط
        const { LEGACY_DEFAULTS } = require('../server/utils/luckyOddsSeed');
        const hostPct = active ? active.hostPct : LEGACY_DEFAULTS[tier].hostPct;
        const roomPct = active ? active.roomPct : LEGACY_DEFAULTS[tier].roomPct;
        const poolPct = active ? active.poolPct : LEGACY_DEFAULTS[tier].poolPct;
        const created = await LuckyOddsVersion.createVersion({
            tier, kind: 'base', odds, hostPct, roomPct, poolPct, rtpPpm,
            reason: `${REASON} — RTP ${(rtpPpm / 10000).toFixed(2)}%`, createdBy: null
        });
        console.log(`✅ ${tier}: نسخة v${created.version} أُنشئت — RTP=${(rtpPpm / 10000).toFixed(2)}%`);
    }

    await mongoose.disconnect();
    process.exit(0);
}

main().catch(err => {
    console.error('❌ فشل التوليد:', err);
    process.exit(1);
});
