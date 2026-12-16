const mongoose = require('mongoose');
const crypto = require('crypto');
const { generateServerSeed, hashServerSeed } = require('../utils/provablyFair');

// 🛡️ feat/lucky-integrity-jackpot (بند A5): مُولِّد provably-fair لكل مستخدم — serverSeed سرّي
// حتى يُدوَّر (rotate يكشفه بـrevealed[])، clientSeed قابل للتعديل من المستخدم، nonce عدّاد
// تصاعدي صارم (يُستهلَك ذرّياً بـ$inc قبل كل سحبة فعلية — راجع consumeNonce). لا تكرار أبداً
// لنفس (serverSeed, clientSeed, nonce) لنفس المستخدم طالما nonce تصاعدي ولم يُعَد تصفيره إلا
// بتدوير حقيقي (يُغيِّر serverSeed نفسه فيُغيِّر كل سحوبات لاحقة بصرف النظر عن تصفير nonce)
const luckySeedSchema = new mongoose.Schema({
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    serverSeed: { type: String, required: true },
    serverSeedHash: { type: String, required: true },
    clientSeed: { type: String, required: true },
    nonce: { type: Number, default: 0 },
    revealed: [{
        serverSeed: String,
        serverSeedHash: String,
        clientSeed: String,
        nonceUsedUpTo: Number,
        rotatedAt: { type: Date, default: Date.now }
    }]
}, { timestamps: true });

function randomClientSeed() {
    return crypto.randomBytes(16).toString('hex');
}

luckySeedSchema.statics.getOrCreate = async function (userId, session) {
    const serverSeed = generateServerSeed();
    return this.findOneAndUpdate(
        { user: userId },
        { $setOnInsert: { user: userId, serverSeed, serverSeedHash: hashServerSeed(serverSeed), clientSeed: randomClientSeed(), nonce: 0 } },
        { upsert: true, new: true, setDefaultsOnInsert: true, session }
    );
};

// ✅ يُستهلَك ذرّياً ضمن معاملة المستدعي — يُعيد nonce قبل الزيادة (القيمة التي يجب استخدامها
// بهذه السحبة تحديداً) + كامل مُدخَلات السحبة (serverSeed/clientSeed) بنفس القراءة، فلا نافذة
// سباق بين "قراءة nonce" و"استهلاكه" حتى تحت تزامن حقيقي (findOneAndUpdate ذرّي على مستوى القاعدة)
luckySeedSchema.statics.consumeNonce = async function (userId, session) {
    await this.getOrCreate(userId, session);
    const doc = await this.findOneAndUpdate(
        { user: userId },
        { $inc: { nonce: 1 } },
        { session, new: false }
    );
    return { serverSeed: doc.serverSeed, serverSeedHash: doc.serverSeedHash, clientSeed: doc.clientSeed, nonce: doc.nonce };
};

luckySeedSchema.statics.rotate = async function (userId, newClientSeed) {
    const current = await this.getOrCreate(userId);
    const serverSeed = generateServerSeed();
    const clientSeed = (newClientSeed && String(newClientSeed).trim()) || randomClientSeed();
    const updated = await this.findOneAndUpdate(
        { user: userId },
        {
            $push: { revealed: { serverSeed: current.serverSeed, serverSeedHash: current.serverSeedHash, clientSeed: current.clientSeed, nonceUsedUpTo: current.nonce } },
            $set: { serverSeed, serverSeedHash: hashServerSeed(serverSeed), clientSeed, nonce: 0 }
        },
        { new: true }
    );
    return { revealedServerSeed: current.serverSeed, revealedServerSeedHash: current.serverSeedHash, newServerSeedHash: updated.serverSeedHash, newClientSeed: updated.clientSeed };
};

module.exports = mongoose.model('LuckySeed', luckySeedSchema);
