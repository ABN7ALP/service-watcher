const mongoose = require('mongoose');

// ✅ feat/lucky-gifts: صندوق جوائز واحد لكل فئة (normal/medium/premium) — ليس محفظة مستخدم،
// لا يمر عبر walletService (لذا الحقل poolBalance لا balance — يُستثنى صراحة من فحص
// noDirectCoinsWrite.test.js الذي يفحص حقول محفظة المستخدم فقط). لا يمكن أن يصبح سالباً أبداً
// (شرط $gte ذرّي بكل خصم عند الربح + الاعتماد على اكتشاف Mongo الحقيقي لتضارب الكتابة + إعادة
// محاولة withTransaction التلقائية عند قراءتين متزامنتين لنفس المستند — نفس نمط purchaseFrame،
// راجع luckyGiftEngine.js). seed يُضبَط من لوحة الإدارة فقط (لا قيمة ثابتة بالكود)
const luckyGiftPoolSchema = new mongoose.Schema({
    tier: { type: String, enum: ['normal', 'medium', 'premium'], required: true, unique: true },
    poolBalance: { type: Number, default: 0, min: 0 },
    // 🛡️ feat/lucky-integrity-jackpot (بند A4): يُضبَط تلقائياً لو رفض الاحتياطي دفعة (الصندوق
    // لا يغطي qty×price×أعلى مضاعف) — يحظر أي إرسال جديد لهذه الفئة حتى يرفعه إداري الصندوق
    // ويُعيد فتحها يدوياً من لوحة الإدارة (لا إعادة فتح تلقائية: تمنع استنزافاً متكرراً صامتاً)
    paused: { type: Boolean, default: false },
    pausedReason: { type: String, default: '' },
    pausedAt: { type: Date, default: null }
}, { timestamps: true });

luckyGiftPoolSchema.statics.getOrCreate = async function (tier, session) {
    return this.findOneAndUpdate(
        { tier },
        { $setOnInsert: { tier, poolBalance: 0 } },
        { upsert: true, new: true, setDefaultsOnInsert: true, session }
    );
};

// 🛡️ perf/lucky-roundtrips: قراءة مُجمَّعة واحدة (aggregate + $lookup) تغطي الصندوق + محفظة
// المرسل + محفظة المستلم (الحظ حصّة ثابتة له دوماً) + محفظة مالك الغرفة إن وُجد + عدّاد الإنفاق
// اليومي إن كان مفعَّلاً — بدل 4 قراءات منفصلة على 4 مجموعات. يُعيد null فقط لو الصندوق نفسه
// غير موجود بعد لهذه الفئة (مسار بارد مرة واحدة فعلياً لكل فئة — getOrCreate ثم إعادة المحاولة)
luckyGiftPoolSchema.statics.readBatchState = async function (session, { tier, senderId, receiverId, roomOwnerId, day }) {
    const usersCollection = mongoose.model('User').collection.name;
    const pipeline = [
        { $match: { tier } },
        { $limit: 1 },
        { $lookup: { from: usersCollection, pipeline: [{ $match: { _id: senderId } }, { $project: { walletCoinsBonus: 1, walletCoinsLucky: 1, walletCoinsPaid: 1 } }], as: '_sender' } },
        { $lookup: { from: usersCollection, pipeline: [{ $match: { _id: receiverId } }, { $project: { walletBeansW: 1, walletBeansP: 1 } }], as: '_receiver' } }
    ];
    if (roomOwnerId) {
        pipeline.push({ $lookup: { from: usersCollection, pipeline: [{ $match: { _id: roomOwnerId } }, { $project: { walletBeansW: 1, walletBeansP: 1 } }], as: '_roomOwner' } });
    }
    if (day) {
        const spendCollection = mongoose.model('LuckyDailySpend').collection.name;
        pipeline.push({ $lookup: { from: spendCollection, pipeline: [{ $match: { user: senderId, day } }, { $project: { spentCoins: 1 } }], as: '_spendDoc' } });
    }
    const [row] = await this.aggregate(pipeline).session(session);
    if (!row) return null;
    return {
        pool: { poolBalance: row.poolBalance, paused: row.paused },
        sender: row._sender[0] || null,
        receiver: row._receiver[0] || null,
        roomOwner: roomOwnerId ? (row._roomOwner && row._roomOwner[0]) || null : null,
        spendDoc: day ? (row._spendDoc && row._spendDoc[0]) || null : null
    };
};

module.exports = mongoose.model('LuckyGiftPool', luckyGiftPoolSchema);
