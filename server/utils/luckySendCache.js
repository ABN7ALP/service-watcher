// ملف: luckySendCache.js
// 🛡️ perf/lucky-roundtrips: يُلغي قراءة Gift وجدول احتمالات هدايا الحظ (LuckyOddsVersion) من
// القاعدة في كل إرسال — كلاهما يتغيّر فقط عند حفظ إداري، لا في المسار الحار. ذاكرة تخزين مؤقت
// بعملية واحدة (in-process) بمهلة قصيرة (TTL_MS) كحدّ أقصى للتقادم + إبطال صريح فوري عند أي حفظ
// إداري معروف (gift/odds — راجع adminController.js). ⚠️ لا يُزامَن عبر عدّة نسخ خادم منفصلة
// (Railway قد يشغّل أكثر من نسخة) — نسخة أخرى تُبطِل تلقائياً خلال TTL_MS على الأكثر فقط، لا فوراً
const TTL_MS = 5000;

const giftCache = new Map(); // giftId -> { value, at }
const oddsCache = new Map(); // `${tier}:${kind}` -> { value, at }
const linkedCache = new Map(); // `${sortedA}:${sortedB}` -> { value, at }

function isFresh(entry) {
    return !!entry && (Date.now() - entry.at) < TTL_MS;
}

async function getCachedGift(giftId, loader) {
    const key = String(giftId);
    const existing = giftCache.get(key);
    if (isFresh(existing)) return existing.value;
    const value = await loader(giftId);
    giftCache.set(key, { value, at: Date.now() });
    return value;
}

async function getCachedOddsTable(tier, kind, loader) {
    const key = `${tier}:${kind}`;
    const existing = oddsCache.get(key);
    if (isFresh(existing)) return existing.value;
    const value = await loader(tier, kind);
    oddsCache.set(key, { value, at: Date.now() });
    return value;
}

// 🛡️ perf/lucky-e2e: areLinked() نفسها تكلّف round trip-ين (DeviceSession ثم Withdrawal، كل
// منهما لكلا الطرفين بتوازٍ) — ذاكرة مؤقتة قصيرة المهلة هنا تُلغيها فعلياً لبقية ضغطات نفس
// الكومبو (كلها نفس المُرسِل+المستلم خلال نافذة الإرسال المستمر). "غير مرتبطين" هو الحكم الوحيد
// القابل للتغيّر لاحقاً (جهاز/محفظة سحب مشتركة جديدة) — أبداً العكس — فمهلة قصيرة كافية ومأمونة
async function getCachedLinked(userIdA, userIdB, loader) {
    const [a, b] = [String(userIdA), String(userIdB)].sort();
    const key = `${a}:${b}`;
    const existing = linkedCache.get(key);
    if (isFresh(existing)) return existing.value;
    const value = await loader(userIdA, userIdB);
    linkedCache.set(key, { value, at: Date.now() });
    return value;
}

function invalidateGift(giftId) {
    if (giftId) giftCache.delete(String(giftId));
    else giftCache.clear();
}

function invalidateOddsTables() {
    oddsCache.clear();
}

// يُستدعى عند أي حدث قد يجعل حسابين "مرتبطين" حديثاً (جهاز/محفظة سحب مشتركة جديدة) — راجع
// التعليق أعلاه getCachedLinked: هذا هو الاتجاه الوحيد القابل للتغيّر، فالإبطال الفوري هنا ضروري
function invalidateLinked(userIdA, userIdB) {
    if (userIdA && userIdB) {
        const [a, b] = [String(userIdA), String(userIdB)].sort();
        linkedCache.delete(`${a}:${b}`);
    } else {
        linkedCache.clear();
    }
}

module.exports = { getCachedGift, getCachedOddsTable, getCachedLinked, invalidateGift, invalidateOddsTables, invalidateLinked };
