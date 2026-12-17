const mongoose = require('mongoose');
const User = require('../models/User');
const LedgerEntry = require('../models/LedgerEntry');

// ✅ الحقل المخزَّن على User لكل محفظة — المرجع الوحيد؛ لا مكان آخر بالكود يجب أن يعرف هذا الربط
const WALLET_TO_USER_FIELD = {
    coins_paid: 'walletCoinsPaid',
    coins_bonus: 'walletCoinsBonus',
    coins_lucky: 'walletCoinsLucky',
    beans_w: 'walletBeansW',
    beans_p: 'walletBeansP',
    usd_cents: 'walletUsdCents',
    agent_inventory: 'walletAgentInventory'
};

/**
 * الدالة الوحيدة المخوَّلة بتغيير أي رصيد بالتطبيق (coins_paid/coins_bonus/beans_w/beans_p/
 * usd_cents). تُطبَّق كل entries ذرّياً ضمن معاملة المستدعي (session إلزامية): لكل entry خصم
 * (delta سالب) حارسة $gte تمنع رصيداً سالباً، ثم قيد LedgerEntry واحد يُكتَب. عند تصادم
 * idempotencyKey (إعادة محاولة لعملية طُبِّقت فعلاً) يُعاد القيد الموجود بلا أي $inc إضافي.
 * @param {Array<{user, wallet, delta:number, type, refType?, refId?, idempotencyKey, meta?}>} entries
 * @param {import('mongoose').ClientSession} session
 * @returns {Promise<Array>} مستندات LedgerEntry (الموجودة فعلاً أو المُنشأة الآن)
 */
async function post(entries, session) {
    if (!session) throw new Error('walletService.post يتطلب session ضمن معاملة Mongo فعلية');
    if (!Array.isArray(entries) || entries.length === 0) {
        throw new Error('walletService.post: entries يجب أن تكون مصفوفة غير فارغة');
    }

    const results = [];
    for (const entry of entries) {
        const { user, wallet, delta, type, refType = null, refId = null, idempotencyKey, meta = {} } = entry;
        if (!user || !wallet || !Number.isInteger(delta) || delta === 0 || !type || !idempotencyKey) {
            throw new Error('walletService.post: entry غير مكتمل (user/wallet/type/idempotencyKey مطلوبة، delta عدد صحيح غير صفري)');
        }
        const userField = WALLET_TO_USER_FIELD[wallet];
        if (!userField) throw new Error(`walletService.post: محفظة غير معروفة "${wallet}"`);

        const existing = await LedgerEntry.findOne({ idempotencyKey }).session(session);
        // ✅ feat/live-hours-host-center: $locals غير مُخزَّن (ميزة Mongoose للبيانات اللحظية
        // بالمستند لا قاعدة البيانات) — يُعلِم المستدعي أن هذا القيد كان موجوداً أصلاً (إعادة
        // محاولة/سباق)، لا قيداً جديداً فعلياً بهذا النداء؛ يُستخدَم لمنع عدّ هدية مرتين بإحصائية
        // مسبح المضيف الأسبوعي عند إعادة محاولة تحمل idempotencyKey نفسه (راجع giftController.js)
        if (existing) { (existing.$locals || (existing.$locals = {})).alreadyExisted = true; results.push(existing); continue; }

        const condition = { _id: user };
        if (delta < 0) condition[userField] = { $gte: -delta };
        const updatedUser = await User.findOneAndUpdate(
            condition,
            { $inc: { [userField]: delta } },
            { new: true, session }
        );
        if (!updatedUser) {
            throw Object.assign(new Error('رصيد غير كافٍ لإتمام العملية'), { code: 'INSUFFICIENT_FUNDS', wallet, user });
        }

        // ✅ coins/balance (الحقلان القديمان اللذان تعتمد عليهما كل واجهات العرض الحالية) يبقيان
        // مرآة متزامنة تلقائياً مع كل تحديث محفظة — لا حاجة لأي تعديل بواجهة المستخدم بهذي المرحلة
        const newCoinsTotal = updatedUser.walletCoinsPaid + updatedUser.walletCoinsBonus + (updatedUser.walletCoinsLucky || 0);
        const newBalance = Math.round(updatedUser.walletUsdCents) / 100;
        if (updatedUser.coins !== newCoinsTotal || updatedUser.balance !== newBalance) {
            await User.updateOne({ _id: user }, { $set: { coins: newCoinsTotal, balance: newBalance } }, { session });
        }

        const created = await LedgerEntry.create([{
            user, wallet, delta, balanceAfter: updatedUser[userField], type, refType, refId, idempotencyKey, meta
        }], { session });
        results.push(created[0]);
    }
    return results;
}

// ✅ محافظ coins_* الثلاث فقط تُحدِّث مرآة coins/balance — beans_w/beans_p/usd_cents/
// agent_inventory عملات مختلفة تماماً لا تدخل بحساب coins إطلاقاً (نفس منطق post() أعلاه)
const COINS_MIRROR_WALLETS = new Set(['coins_paid', 'coins_bonus', 'coins_lucky']);

/**
 * 🛡️ perf/lucky-roundtrips: نسخة bulk من post() أعلاه — بدل (findOne + findOneAndUpdate +
 * updateOne؟ + create) لكل entry (حتى 4 رحلات ذهاب-إياب × N قيد)، نداءان ثابتان بصرف النظر عن
 * عدد القيود: bulkWrite واحد على User (كل خصم/إيداع + مرآة coins/balance محسوبة بخط أنابيب
 * تجميع MongoDB من القيمة الحالية مباشرة — بلا أي قراءة عودة)، وinsertMany واحد على
 * LedgerEntry. balanceAfter يُحسَب بالذاكرة من القيم المعروفة مسبقاً (قراءة أولية) + delta —
 * لا حاجة لقراءة ما بعد الكتابة. الحارسة الذرّية بالخصم نفسها ($gte بالمرشِّح) محفوظة بالضبط،
 * لكن bulkWrite لا يرمي خطأً لو لم يُطابِق مرشِّح عملية بعينها (خلاف findOneAndUpdate) — matchedCount
 * الإجمالي يُقارَن بعدد القيود، فأي عدم تطابق واحد (سباق حقيقي) يُسقِط الدفعة بالكامل (retryable)
 * بدل الاستمرار وكأن الخصم نجح فعلياً. idempotencyKey لا يزال يُكتَب (الفهرس unique يبقى حارساً
 * لأي استدعاء مستقبلي آخر لهذا السجلّ) لكن بلا فحص findOne مسبق هنا تحديداً — الحارس الأعلى
 * (GiftComboTx.key الفريد + مسار DUPLICATE_SEQ) يكفي لمنع إعادة تنفيذ هذي الدالة بالذات على
 * نفس الطلب فعلياً (راجع giftController.js/settleLuckyComboClaimInner)
 * @param {Array<{user, wallet, delta:number, type, refType?, refId?, idempotencyKey, meta?, balanceAfter:number}>} entries
 *   balanceAfter هنا مطلوب من المستدعي نفسه (محسوب بالذاكرة من قيمه المعروفة مسبقاً)
 * @param {import('mongoose').ClientSession} session
 */
async function postBulk(entries, session) {
    if (!session) throw new Error('walletService.postBulk يتطلب session ضمن معاملة Mongo فعلية');
    if (!Array.isArray(entries) || entries.length === 0) {
        throw new Error('walletService.postBulk: entries يجب أن تكون مصفوفة غير فارغة');
    }

    const userOps = entries.map((entry) => {
        const { user, wallet, delta, balanceAfter } = entry;
        if (!user || !wallet || !Number.isInteger(delta) || delta === 0 || !Number.isFinite(balanceAfter)) {
            throw new Error('walletService.postBulk: entry غير مكتمل (user/wallet/delta/balanceAfter مطلوبة)');
        }
        const userField = WALLET_TO_USER_FIELD[wallet];
        if (!userField) throw new Error(`walletService.postBulk: محفظة غير معروفة "${wallet}"`);

        const filter = { _id: user };
        if (delta < 0) filter[userField] = { $gte: -delta };

        const updatePipeline = [{ $set: { [userField]: { $add: [`$${userField}`, delta] } } }];
        if (COINS_MIRROR_WALLETS.has(wallet)) {
            updatePipeline.push({
                $set: {
                    coins: { $add: ['$walletCoinsPaid', '$walletCoinsBonus', { $ifNull: ['$walletCoinsLucky', 0] }] },
                    balance: { $divide: [{ $round: ['$walletUsdCents', 0] }, 100] }
                }
            });
        }
        return { updateOne: { filter, update: updatePipeline } };
    });

    const bulkResult = await User.bulkWrite(userOps, { session, ordered: true });
    // ✅ matchedCount الإجمالي يجب أن يساوي عدد العمليات بالضبط — أي نقص (مرشِّح $gte لم يُطابِق،
    // أي خصم تجاوز الرصيد الفعلي تحت سباق حقيقي) يعني خصماً لم يُنفَّذ صامتاً، فيُسقِط الدفعة
    // بالكامل (retryable: المعاملة تُعاد ببيانات طازجة بدل الاستمرار وكأن كل شيء خُصِم فعلاً)
    if (bulkResult.matchedCount !== userOps.length) {
        throw Object.assign(new Error('رصيد غير كافٍ لإتمام العملية تحت تزامن حقيقي — إعادة محاولة ببيانات طازجة'), { code: 'WALLET_RACE', retryable: true });
    }

    const ledgerDocs = entries.map((entry) => ({
        user: entry.user, wallet: entry.wallet, delta: entry.delta, balanceAfter: entry.balanceAfter,
        type: entry.type, refType: entry.refType || null, refId: entry.refId || null,
        idempotencyKey: entry.idempotencyKey, meta: entry.meta || {}
    }));
    return LedgerEntry.insertMany(ledgerDocs, { session });
}

/**
 * يحسب كيفية تقسيم خصم كوينز بين الأرصدة (البونص أولاً، ثم ربح الحظ، ثم المدفوع) بناءً على
 * قراءة حيّة لرصيد المستخدم ضمن نفس المعاملة — القراءة الحيّة + حارسات $gte بـpost() معاً
 * (لا القراءة وحدها) هما ما يمنعان التسابق: أي تعارض كتابة متزامن على نفس المستند يُسقِط هذه
 * المعاملة بأكملها فتُعاد المحاولة تلقائياً (نمط Mongo write-conflict + session.withTransaction القائم).
 * ✅ (fallback ||0) لـwalletCoinsLucky يحافظ على توافق أي مستند/mock قديم لا يحمل هذا الحقل بعد
 * @returns {Promise<{fromBonus:number, fromLucky:number, fromPaid:number}>}
 */
async function computeCoinSpendSplit(userId, amount, session) {
    if (!Number.isInteger(amount) || amount <= 0) throw new Error('computeCoinSpendSplit: amount يجب أن يكون عدداً صحيحاً موجباً');
    const user = await User.findById(userId).select('walletCoinsBonus walletCoinsLucky walletCoinsPaid').session(session);
    if (!user) throw Object.assign(new Error('المستخدم غير موجود'), { code: 'USER_NOT_FOUND' });
    const bonus = user.walletCoinsBonus || 0;
    const lucky = user.walletCoinsLucky || 0;
    const paid = user.walletCoinsPaid || 0;
    const balance = bonus + lucky + paid;
    if (balance < amount) {
        throw Object.assign(new Error('رصيد غير كافٍ لإتمام العملية'), { code: 'INSUFFICIENT_FUNDS', balance, needed: amount });
    }
    const fromBonus = Math.min(bonus, amount);
    const fromLucky = Math.min(lucky, amount - fromBonus);
    const fromPaid = amount - fromBonus - fromLucky;
    return { fromBonus, fromLucky, fromPaid };
}

/** مفتاح idempotency موحَّد: مصدر + نوع + معرّف ثابتَين يصفان العملية بلا تكرار محتمل */
function idempotencyKeyFor(...parts) {
    return parts.map(String).join(':');
}

module.exports = { post, postBulk, computeCoinSpendSplit, idempotencyKeyFor, WALLET_TO_USER_FIELD };
