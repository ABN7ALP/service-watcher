// عام: محدِّد معدّل بنمط "سلّة الرموز" (token bucket) — سعة اندفاع قصوى + معدّل تعبئة ثابت/ثانية.
// بخلاف النافذة المنزلقة الثابتة (حصر عدد الطلبات خلال نافذة زمنية)، هذا يسمح باندفاع قصير
// يُستهلك فوراً ثم يتعافى تدريجياً — يناسب تدفّق الكومبو الحقيقي (طلب واحد لكل جولة ذهاب وإياب
// فقط، لا طلب لكل ضغطة) بلا حجب استخدام شرعي، بينما يبقى يردع القصف الآلي المستمر فعلياً.
function createTokenBucket({ capacity, refillPerSec }) {
    const buckets = new Map(); // key -> { tokens, lastRefill }

    function take(key) {
        const now = Date.now();
        let b = buckets.get(key);
        if (!b) {
            b = { tokens: capacity, lastRefill: now };
            buckets.set(key, b);
        }
        const elapsedSec = (now - b.lastRefill) / 1000;
        b.tokens = Math.min(capacity, b.tokens + elapsedSec * refillPerSec);
        b.lastRefill = now;
        if (b.tokens < 1) return false;
        b.tokens -= 1;
        return true;
    }

    // ✅ تنظيف دوري — سلّة ممتلئة بالكامل منذ أكثر من دقيقة لا تضيف شيئاً بالاحتفاظ بها (لا تسرّب ذاكرة لمستخدمين غير نشطين)
    const sweep = setInterval(() => {
        const now = Date.now();
        for (const [key, b] of buckets) {
            if (b.tokens >= capacity && now - b.lastRefill > 60000) buckets.delete(key);
        }
    }, 60 * 1000);
    sweep.unref?.();

    return { take };
}

module.exports = { createTokenBucket };
