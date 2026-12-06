// ملف: server/utils/announcementPopupEligibility.js
// ✅ feat/announcement-popups: منطق الأهلية الخالص (جمهور/مدى تاريخين/تكرار) — بلا أي استعلام
// قاعدة بيانات هنا عمداً (نفس فلسفة dailyCheckinRewards.js) كي يبقى قابلاً للاختبار مباشرة
// بوحدات Jest بلا mongodb-memory-server. يستقبل مرشَّحين جاهزين (استُبعِد منهم أصلاً عبر
// استعلام enabled/from/to بالكنترولر) + سجلّات "شوهدت" الحالية، ويحسم الواحدة الأحقّ بالعرض
// الآن (أو null لو لا أحقّية لأي منها فعلاً)
const { getDayStartForDate } = require('./poolWeek');

const NEW_ACCOUNT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000; // "<7 أيام" حرفياً بالمواصفة — مدة زمنية صِرفة، لا تقويم أيام دمشق

// ✅ جمهور الاستهداف — "all" يطابق الجميع دوماً، "female"/"male" يطابقان جنس المستخدم حرفياً،
// "new_accounts" يطابق فقط من أنشأ حسابه قبل أقل من 7 أيام فعلية من هذه اللحظة
function isAudienceEligible(popup, user, now) {
    const audience = popup.audience || 'all';
    if (audience === 'all') return true;
    if (audience === 'female') return user.gender === 'female';
    if (audience === 'male') return user.gender === 'male';
    if (audience === 'new_accounts') {
        if (!user.createdAt) return false;
        return (now.getTime() - new Date(user.createdAt).getTime()) < NEW_ACCOUNT_WINDOW_MS;
    }
    return false;
}

// ✅ مدى التاريخين — from/to كلاهما شامل (from <= now <= to)
function isDateEligible(popup, now) {
    if (!popup.from || !popup.to) return false;
    return now >= new Date(popup.from) && now <= new Date(popup.to);
}

// ✅ seenRecord: {lastSeenAt} أو null/undefined لو لم تُشاهَد إطلاقاً بعد. once_per_user: أي
// مشاهدة سابقة (أياً كان تاريخها) تكفي لإسقاط الأهلية للأبد. once_per_day: فقط مشاهدة ضمن
// نفس يوم دمشق التقويمي الحالي تُسقِط الأهلية — يوم دمشق جديد يعيدها مؤهَّلة من جديد
function isFrequencyEligible(popup, seenRecord, now) {
    if (!seenRecord || !seenRecord.lastSeenAt) return true;
    if (popup.frequency === 'once_per_user') return false;
    // once_per_day (أو أي قيمة أخرى غير متوقَّعة — نفس سلوك once_per_day الافتراضي الآمن)
    return getDayStartForDate(new Date(seenRecord.lastSeenAt)).getTime() !== getDayStartForDate(now).getTime();
}

function isPopupEligible(popup, seenRecord, user, now) {
    if (!popup.enabled) return false;
    return isDateEligible(popup, now) && isAudienceEligible(popup, user, now) && isFrequencyEligible(popup, seenRecord, now);
}

// ✅ تختار الواحدة الأحقّ من بين المرشّحين المؤهّلين فعلياً: الأولوية (priority) الأعلى أولاً،
// فالأحدث إنشاءً (createdAt) عند تعادل الأولوية — ضمان حتمي (لا اعتماد على ترتيب المصفوفة
// المُمرَّرة أصلاً) حتى لو تعادلتا بكل شيء آخر أيضاً (آخر فرز بـ_id كحسم نهائي لا لبس فيه)
// seenByPopupId: Map أو كائن عادي {popupIdString: {lastSeenAt}}
function pickEligiblePopup(popups, seenByPopupId, user, now) {
    const getSeen = (id) => (seenByPopupId instanceof Map ? seenByPopupId.get(String(id)) : seenByPopupId[String(id)]);
    const eligible = (popups || []).filter((p) => isPopupEligible(p, getSeen(p._id), user, now));
    if (eligible.length === 0) return null;
    eligible.sort((a, b) => {
        if (b.priority !== a.priority) return (b.priority || 0) - (a.priority || 0);
        const bCreated = new Date(b.createdAt || 0).getTime();
        const aCreated = new Date(a.createdAt || 0).getTime();
        if (bCreated !== aCreated) return bCreated - aCreated;
        return String(b._id).localeCompare(String(a._id));
    });
    return eligible[0];
}

module.exports = { isAudienceEligible, isDateEligible, isFrequencyEligible, isPopupEligible, pickEligiblePopup, NEW_ACCOUNT_WINDOW_MS };
