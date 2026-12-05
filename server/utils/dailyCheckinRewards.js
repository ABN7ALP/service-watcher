// ملف: server/utils/dailyCheckinRewards.js
// ✅ feat/daily-checkin: حلّ الهدية الفعلية ليوم معيّن — الأولوية (مطابقة المواصفة حرفياً):
// يوم خاص ← حملة ← الجدول الافتراضي. حدود يوم دمشق (poolWeek.js) هي المرجع الوحيد لـ"نفس اليوم
// التقويمي" و"ضمن مدى الحملة" — لا حسابات منطقة زمنية مكرَّرة هنا
const { getDayStartForDate } = require('./poolWeek');

// ✅ "نفس يوم دمشق التقويمي" — لا يكفي ==) بين تاريخين خامين لأن أحدهما قد يحمل وقتاً (منتصف
// الليل المُخزَّن) والآخر لحظة فعلية أثناء اليوم؛ طرح بداية اليوم من كليهما يُطبّعهما لمقارنة آمنة
function isSameDamascusCalendarDay(dateA, dateB) {
    if (!dateA || !dateB) return false;
    return getDayStartForDate(new Date(dateA)).getTime() === getDayStartForDate(new Date(dateB)).getTime();
}

// ✅ dayNumber: اليوم المُطالَب به فعلياً هذه اللحظة (1-7) — يُستخدَم فقط لو لم تنطبق حملة ولا
// يوم خاص (كلاهما له هديته المستقلة بصرف النظر عن رقم اليوم بالدورة).
// considerSpecialDay (افتراضي true): يوم خاص مثبَّت بتاريخ تقويمي واحد فعلي — لا معنى لمطابقته
// إلا على الخانة التي "اليوم" فيها فعلاً الآن (راجع resolveFullCycle: أي خانة أخرى بالمعاينة
// تمثّل يوماً مستقبلياً افتراضياً بتاريخ تقويمي مجهول تماماً، تطبيق يوم خاص واحد عليها جميعاً
// خطأ عرض واضح — لو طالَب المستخدم فعلياً بيوم 3 مثلاً مستقبلاً، resolveDailyCheckinReward
// تُستدعى وقتها من جديد بـnow الحقيقي لتلك اللحظة فتحسم الأمر بشكل صحيح عندها)
function resolveDailyCheckinReward(config, now, dayNumber, considerSpecialDay = true) {
    if (considerSpecialDay) {
        const specialDay = (config.specialDays || []).find((sd) => isSameDamascusCalendarDay(sd.date, now));
        if (specialDay) return { reward: specialDay.reward, source: 'special', sourceDoc: specialDay };
    }

    const campaign = (config.campaigns || []).find((c) => now >= new Date(c.from) && now <= new Date(c.to));
    if (campaign) {
        const idx = Math.min(Math.max(dayNumber, 1), 7) - 1;
        return { reward: campaign.rewards[idx], source: 'campaign', sourceDoc: campaign };
    }

    const idx = Math.min(Math.max(dayNumber, 1), 7) - 1;
    return { reward: config.defaultCycle[idx], source: 'default', sourceDoc: null };
}

// ✅ الجدول الكامل (7 أيام) المطلوب عرضه بنافذة الدخول — نفس منطق resolveDailyCheckinReward
// لكل يوم 1-7، لِـgetStatus. يوم خاص (تاريخ تقويمي واحد) يُطبَّق فقط على خانة "اليوم" الحقيقية
// (todayDayNumber)، لا كل الخانات السبع — خلاف ذلك حملة نشطة (مدى تاريخين فعلي يغطي الدورة
// غالباً) تُعرَض بحق على كل الخانات السبع كما هي
function resolveFullCycle(config, now, todayDayNumber) {
    const days = [];
    for (let d = 1; d <= 7; d++) {
        const { reward, source } = resolveDailyCheckinReward(config, now, d, d === todayDayNumber);
        days.push({ day: d, reward, source });
    }
    return days;
}

module.exports = { isSameDamascusCalendarDay, resolveDailyCheckinReward, resolveFullCycle };
