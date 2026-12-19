// ملف: luckySeedController.js
// 🛡️ feat/lucky-integrity-jackpot (بند A5): provably-fair من جهة المستخدم — عرض/تدوير البذرة،
// وصفحة "تحقّق من النتائج" (قائمة السحبات + تحقّق مستقل لكل سحبة تخص بذرة مُدوَّرة/مكشوفة)
const LuckySeed = require('../models/LuckySeed');
const LuckyGiftLog = require('../models/LuckyGiftLog');
const User = require('../models/User');
const { rollPpm } = require('../utils/provablyFair');

// 🛡️ بند A7: سقف إنفاق يومي اختياري يضبطه المستخدم نفسه — null/0 يُزيله (بلا سقف)
exports.updateDailySpendLimit = async (req, res) => {
    try {
        const raw = req.body.dailyLimit;
        const dailyLimit = (raw === null || raw === undefined || raw === '') ? null : Number(raw);
        if (dailyLimit !== null && (!Number.isFinite(dailyLimit) || dailyLimit < 0)) {
            return res.status(400).json({ status: 'fail', message: 'سقف الإنفاق اليومي غير صالح' });
        }
        await User.findByIdAndUpdate(req.user.id, { luckyGiftDailyLimit: dailyLimit });
        res.json({ status: 'success', data: { dailyLimit } });
    } catch (error) {
        console.error('[LUCKY SEED] updateDailySpendLimit error:', error);
        res.status(500).json({ status: 'fail', message: 'حدث خطأ في الخادم' });
    }
};

// ✅ البذرة الحالية لا تُكشَف أبداً (serverSeed سرّي حتى التدوير) — فقط هاشها + clientSeed + nonce الحالي
exports.getSeedStatus = async (req, res) => {
    try {
        const seed = await LuckySeed.getOrCreate(req.user.id);
        res.json({ status: 'success', data: { serverSeedHash: seed.serverSeedHash, clientSeed: seed.clientSeed, nonce: seed.nonce } });
    } catch (error) {
        console.error('[LUCKY SEED] getSeedStatus error:', error);
        res.status(500).json({ status: 'fail', message: 'حدث خطأ في الخادم' });
    }
};

// ✅ تغيير clientSeed وحده (بلا تدوير serverSeed): لا يكشف شيئاً، يؤثر فقط على السحبات القادمة
exports.updateClientSeed = async (req, res) => {
    try {
        const clientSeed = String(req.body.clientSeed || '').trim();
        if (!clientSeed || clientSeed.length > 64) {
            return res.status(400).json({ status: 'fail', message: 'clientSeed غير صالح (1-64 حرفاً)' });
        }
        await LuckySeed.getOrCreate(req.user.id);
        const updated = await LuckySeed.findOneAndUpdate({ user: req.user.id }, { $set: { clientSeed } }, { new: true });
        res.json({ status: 'success', data: { serverSeedHash: updated.serverSeedHash, clientSeed: updated.clientSeed, nonce: updated.nonce } });
    } catch (error) {
        console.error('[LUCKY SEED] updateClientSeed error:', error);
        res.status(500).json({ status: 'fail', message: 'حدث خطأ في الخادم' });
    }
};

// 🛡️ التدوير: يكشف serverSeed القديم (كل سحباته تصبح قابلة للتحقّق المستقل الآن) ويولِّد بذرة
// جديدة سرّية + clientSeed اختياري جديد + nonce يُصفَّر — لا يؤثر على أي سحبة ماضية أو مستقبلية
// بغير بذرتها الخاصة
exports.rotateSeed = async (req, res) => {
    try {
        const newClientSeed = req.body.clientSeed ? String(req.body.clientSeed).trim().slice(0, 64) : null;
        const result = await LuckySeed.rotate(req.user.id, newClientSeed);
        res.json({
            status: 'success',
            data: {
                revealedServerSeed: result.revealedServerSeed, revealedServerSeedHash: result.revealedServerSeedHash,
                newServerSeedHash: result.newServerSeedHash, newClientSeed: result.newClientSeed
            }
        });
    } catch (error) {
        console.error('[LUCKY SEED] rotateSeed error:', error);
        res.status(500).json({ status: 'fail', message: 'حدث خطأ في الخادم' });
    }
};

// ✅ سحبات المستخدم نفسه فقط (لا أحد غيره)، الأحدث أولاً — صفحة "تحقّق من النتائج"
exports.getMyDraws = async (req, res) => {
    try {
        const page = Math.max(1, parseInt(req.query.page) || 1);
        const limit = 50;
        const logs = await LuckyGiftLog.find({ sender: req.user.id })
            .sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit)
            .select('tier price qty drawnMultiplier winAmount tableVersion serverSeedHash clientSeed nonce roll batchId createdAt');
        res.json({ status: 'success', data: logs });
    } catch (error) {
        console.error('[LUCKY SEED] getMyDraws error:', error);
        res.status(500).json({ status: 'fail', message: 'حدث خطأ في الخادم' });
    }
};

// 🛡️ التحقّق المستقل: يبحث عن serverSeed المكشوف (طابق serverSeedHash المُسجَّل بالسحبة بسجلّ
// revealed لبذرة المستخدم)، يعيد حساب roll بنفس الصيغة تماماً (HMAC-SHA256)، ويقارنها بالمُسجَّل
// — إن لم تُكشَف البذرة بعد (لم يُدوِّرها المستخدم منذ هذه السحبة)، يُرجِع ذلك صراحة بدل فشل غامض
exports.verifyDraw = async (req, res) => {
    try {
        const { logId } = req.params;
        const log = await LuckyGiftLog.findOne({ _id: logId, sender: req.user.id });
        if (!log) return res.status(404).json({ status: 'fail', message: 'سحبة غير موجودة' });

        const seedDoc = await LuckySeed.getOrCreate(req.user.id);
        let serverSeed = null;
        if (seedDoc.serverSeedHash === log.serverSeedHash) {
            serverSeed = null; // ✅ البذرة النشِطة الآن — لم تُكشَف بعد (التحقّق يصبح ممكناً بعد تدويرها)
        } else {
            const revealed = seedDoc.revealed.find(r => r.serverSeedHash === log.serverSeedHash);
            if (revealed) serverSeed = revealed.serverSeed;
        }

        if (!serverSeed) {
            return res.json({ status: 'success', data: { verifiable: false, reason: 'البذرة لم تُكشَف بعد — دوِّر بذرتك من صفحة الإعدادات للتحقّق من هذه السحبة' } });
        }

        const recomputedRoll = rollPpm(serverSeed, log.clientSeed, log.nonce, 'lucky');
        const matches = recomputedRoll === log.roll;
        res.json({
            status: 'success',
            data: {
                verifiable: true, matches,
                serverSeed, clientSeed: log.clientSeed, nonce: log.nonce,
                recordedRoll: log.roll, recomputedRoll, tableVersion: log.tableVersion
            }
        });
    } catch (error) {
        console.error('[LUCKY SEED] verifyDraw error:', error);
        res.status(500).json({ status: 'fail', message: 'حدث خطأ في الخادم' });
    }
};
