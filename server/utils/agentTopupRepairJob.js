// ملف: server/utils/agentTopupRepairJob.js
// =====================================================
// 🛡️ إصلاح شحن الوكلاء (hotfix): تدقيق دفاعي — لكل AgentTransfer، هل يوجد قيد ائتمان
// coins_paid مطابق (refType:'AgentTransfer', refId:transfer._id) بدفتر الأستاذ؟ المسار الحي
// (agentController.transfer) يكتب الخصم+الائتمان ذرّياً بنفس معاملة Mongo عبر walletService.post
// منذ أول إصدار لهذي الميزة (راجع feat/agents-v1) — لا يُفترَض وجود أي تحويل ناقص الائتمان
// بالمسار الطبيعي؛ هذي المهمة شبكة أمان دفاعية فقط (تعديل يدوي بقاعدة البيانات/ترحيل معطَّل/
// إلخ)، نفس فكرة imageUrlCleanupJob: AGENT_TOPUP_REPAIR=off (افتراضي، لا شيء) | dry (عدّ+تسجيل
// فقط) | apply (يُضيف الائتمان الناقص فعلياً، ذرّياً وidempotent عبر idempotencyKey مميَّز
// `${transferId}:repair-credit` — إعادة تشغيل apply لا يمكن أن تُضاعف ائتماناً أُضيف فعلاً)
const mongoose = require('mongoose');
const AgentTransfer = require('../models/AgentTransfer');
const LedgerEntry = require('../models/LedgerEntry');
const walletService = require('../utils/walletService');

async function findMissingCredits() {
    const transfers = await AgentTransfer.find({}).select('_id toUser coins createdAt').lean();
    if (transfers.length === 0) return [];

    const creditedRefIds = new Set(
        (await LedgerEntry.find({ refType: 'AgentTransfer', wallet: 'coins_paid' }).select('refId').lean())
            .map(e => String(e.refId))
    );
    return transfers.filter(t => !creditedRefIds.has(String(t._id)));
}

async function runRepair({ apply = false } = {}) {
    const missing = await findMissingCredits();
    const totalCoins = missing.reduce((sum, t) => sum + t.coins, 0);

    if (apply) {
        for (const transfer of missing) {
            const session = await mongoose.startSession();
            try {
                await session.withTransaction(async () => {
                    await walletService.post([{
                        user: transfer.toUser, wallet: 'coins_paid', delta: transfer.coins,
                        type: 'agent_topup_repair', refType: 'AgentTransfer', refId: transfer._id,
                        idempotencyKey: `${transfer._id}:repair-credit`
                    }], session);
                });
            } finally {
                await session.endSession();
            }
        }
    }

    return { affectedCount: missing.length, totalCoins, transferIds: missing.map(t => String(t._id)) };
}

const AGENT_TOPUP_REPAIR_OFF_MESSAGE = 'Agent top-up repair not run. Set AGENT_TOPUP_REPAIR=dry to preview or =apply to run.';

// ✅ تُستدعى من server.js عند الإقلاع — معلوماتية باللوغ فقط، لا تتحكّم بـmigrationGate
// ولا تحجب أي ترافيك إطلاقاً (نفس نمط imageUrlCleanupJob.resolveStartup)
async function resolveStartup({ env = process.env } = {}) {
    const requested = String(env.AGENT_TOPUP_REPAIR || '').trim().toLowerCase();
    if (requested === 'apply') {
        const result = await runRepair({ apply: true });
        console.log(`[AGENT TOPUP REPAIR] apply — تحويلات أُصلحت=${result.affectedCount}, إجمالي كوينز=${result.totalCoins}`);
        return result;
    }
    if (requested === 'dry') {
        const result = await runRepair({ apply: false });
        console.log(`[AGENT TOPUP REPAIR] معاينة فقط (dry) — تحويلات ناقصة الائتمان=${result.affectedCount}, إجمالي كوينز=${result.totalCoins}`);
        return result;
    }
    console.log(`[AGENT TOPUP REPAIR] ${AGENT_TOPUP_REPAIR_OFF_MESSAGE}`);
    return { skipped: true };
}

module.exports = { runRepair, findMissingCredits, resolveStartup, AGENT_TOPUP_REPAIR_OFF_MESSAGE };
