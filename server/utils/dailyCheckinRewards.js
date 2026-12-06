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

// 🛡️ مراجعة PR: سقف أمان على الكوينز — لا تحقّق Mongoose وحده (الحد الأقصى بالمخطط فضفاض
// عمداً للتوافق الرجعي) بل قاعدة عمل صريحة تُرفَض برسالة عربية واضحة عند الحفظ من الأدمن:
// مكافأة واحدة لا تتجاوز 200 كوينز، ومجموع كوينز خطة كاملة (7 أيام) لا يتجاوز 1000. يفحص
// الجدول الافتراضي وكل حملة (كل منهما "خطة" 7 أيام مستقلة) + كل يوم خاص (مكافأة مفردة، يخضع
// فقط لسقف الـ200 الفردي، لا لسقف المجموع — ليس "خطة" سبعة أيام أصلاً)
const MAX_COINS_PER_REWARD = 200;
const MAX_COINS_PER_PLAN = 1000;

function validateRewardCoinsCap(reward, contextLabel) {
    if (!reward || reward.type !== 'coins') return null;
    const amount = Number(reward.coinsAmount) || 0;
    if (amount > MAX_COINS_PER_REWARD) {
        return `${contextLabel}: مكافأة الكوينز (${amount}) تتجاوز الحد الأقصى المسموح لكل مكافأة (${MAX_COINS_PER_REWARD})`;
    }
    return null;
}

function validatePlanCoinsCap(rewards, planLabel) {
    const total = (rewards || []).reduce((sum, r) => sum + (r && r.type === 'coins' ? (Number(r.coinsAmount) || 0) : 0), 0);
    if (total > MAX_COINS_PER_PLAN) {
        return `${planLabel}: مجموع كوينز الخطة (${total}) يتجاوز الحد الأقصى المسموح لكل خطة 7 أيام (${MAX_COINS_PER_PLAN})`;
    }
    return null;
}

// ✅ نقطة التحقّق الوحيدة المستدعاة من adminController.saveCheckinConfig قبل أي حفظ — تُعيد
// أول رسالة خطأ عربية تصادفها (null لو كل شيء ضمن الحدود)، تفحص الجدول الافتراضي وكل حملة
// (سقف فردي + سقف مجموع لكل منهما) وكل يوم خاص (سقف فردي فقط)
function validateCheckinRewardCaps({ defaultCycle, campaigns, specialDays }) {
    if (defaultCycle) {
        for (const r of defaultCycle) {
            const err = validateRewardCoinsCap(r, 'الجدول الافتراضي');
            if (err) return err;
        }
        const planErr = validatePlanCoinsCap(defaultCycle, 'الجدول الافتراضي');
        if (planErr) return planErr;
    }
    if (campaigns) {
        for (const c of campaigns) {
            for (const r of (c.rewards || [])) {
                const err = validateRewardCoinsCap(r, `حملة "${c.name}"`);
                if (err) return err;
            }
            const planErr = validatePlanCoinsCap(c.rewards, `حملة "${c.name}"`);
            if (planErr) return planErr;
        }
    }
    if (specialDays) {
        for (const d of specialDays) {
            const err = validateRewardCoinsCap(d.reward, `يوم خاص "${d.label || ''}"`);
            if (err) return err;
        }
    }
    return null;
}

module.exports = {
    isSameDamascusCalendarDay, resolveDailyCheckinReward, resolveFullCycle,
    validateCheckinRewardCaps, MAX_COINS_PER_REWARD, MAX_COINS_PER_PLAN
};
