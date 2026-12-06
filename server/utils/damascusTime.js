// ملف: server/utils/damascusTime.js
// 🛡️ fix/popup-admin-room-dates: حقل <input type="datetime-local"> لا يحمل أي منطقة زمنية
// (نص خام "YYYY-MM-DDTHH:mm")؛ `new Date(value)` يُفسِّره بتوقيت عملية Node المحلية (قد تكون
// UTC على الخادم الفعلي، مختلفة عن توقيت دمشق الذي يقصده الأدمن فعلياً) — فيُحفَظ لحظة مزاحة
// بمقدار الفارق، وعرضها لاحقاً بـ`new Date(stored).getHours()` بمتصفح بمنطقة زمنية أخرى يزيحها
// مجدداً. الحل: تفسير/تنسيق صريحان بتوقيت دمشق دوماً (UTC+3 ثابت، لا صيفي — نفس DAMASCUS_OFFSET_MS
// المعتمد بـpoolWeek.js/pkWeek.js) بصرف النظر عن منطقة الخادم أو متصفح الأدمن
const { DAMASCUS_OFFSET_MS } = require('./poolWeek');

// ✅ "YYYY-MM-DDTHH:mm" (أو مع ثوانٍ) فقط — بلا أي Z/إزاحة زمنية لاحقة (هذا بالضبط ما يُرسِله
// input[type=datetime-local] الحقيقي، لا أكثر) ← لحظة UTC حقيقية، بافتراض أن الأرقام المكتوبة
// تمثّل توقيت دمشق المحلي صراحة. غير مطابق (تاريخ فقط بلا وقت، أو ISO صريح المنطقة بـZ/+offset)
// ← null كي يتابع المستدعي بـ`new Date(value)` العادي (راجع adminCreatePopup/adminUpdatePopup)
function parseDamascusDatetimeLocal(value) {
    if (!value || typeof value !== 'string') return null;
    const m = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/);
    if (!m) return null;
    const [, y, mo, d, h, mi, s] = m;
    const utcMs = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s || 0)) - DAMASCUS_OFFSET_MS;
    const date = new Date(utcMs);
    return Number.isNaN(date.getTime()) ? null : date;
}

// ✅ عكس الأعلى — لحظة UTC مخزَّنة ← نص "YYYY-MM-DDTHH:mm" يمثّل نفس اللحظة بتوقيت دمشق،
// صالح مباشرة كقيمة input[type=datetime-local] (راجع نفس الحيلة بـgetDayStartForDate بـpoolWeek.js)
function formatDamascusDatetimeLocal(date) {
    if (!date) return '';
    const d = new Date(date);
    if (Number.isNaN(d.getTime())) return '';
    const damascus = new Date(d.getTime() + DAMASCUS_OFFSET_MS);
    const pad = (n) => String(n).padStart(2, '0');
    return `${damascus.getUTCFullYear()}-${pad(damascus.getUTCMonth() + 1)}-${pad(damascus.getUTCDate())}T${pad(damascus.getUTCHours())}:${pad(damascus.getUTCMinutes())}`;
}

module.exports = { parseDamascusDatetimeLocal, formatDamascusDatetimeLocal };
