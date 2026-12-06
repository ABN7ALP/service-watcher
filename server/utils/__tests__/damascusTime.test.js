// ملف: damascusTime.test.js
// 🛡️ fix/popup-admin-room-dates: جولة ذهاب-إياب كاملة (parse ← format) يجب أن تُعيد بالضبط نفس
// نص input[type=datetime-local] الذي اختاره الأدمن أول مرة — بصرف النظر عن المنطقة الزمنية
// للعملية التي تُشغِّل الاختبار (CI أو جهاز المطوّر)
const { parseDamascusDatetimeLocal, formatDamascusDatetimeLocal } = require('../damascusTime');

describe('damascusTime', () => {
    test('parseDamascusDatetimeLocal: "15:00" دمشق تُصبح "12:00" UTC', () => {
        expect(parseDamascusDatetimeLocal('2026-12-06T15:00').toISOString()).toBe('2026-12-06T12:00:00.000Z');
    });

    test('parseDamascusDatetimeLocal: يدعم الثواني أيضاً', () => {
        expect(parseDamascusDatetimeLocal('2026-12-06T15:00:30').toISOString()).toBe('2026-12-06T12:00:30.000Z');
    });

    test('parseDamascusDatetimeLocal: يرفض صيغة بها Z أو إزاحة صريحة (ليست datetime-local خاماً) — null', () => {
        expect(parseDamascusDatetimeLocal('2026-12-06T15:00:00Z')).toBeNull();
        expect(parseDamascusDatetimeLocal('2026-12-06T15:00:00+03:00')).toBeNull();
    });

    test('parseDamascusDatetimeLocal: يرفض تاريخاً بلا وقت — null', () => {
        expect(parseDamascusDatetimeLocal('2026-12-06')).toBeNull();
    });

    test('formatDamascusDatetimeLocal: عكس parseDamascusDatetimeLocal بالضبط', () => {
        const picked = '2026-12-06T15:00';
        const utcInstant = parseDamascusDatetimeLocal(picked);
        expect(formatDamascusDatetimeLocal(utcInstant)).toBe(picked);
    });

    test('جولة ذهاب-إياب كاملة: "12/06 15:00" تُعاد "12/06 15:00" بالضبط', () => {
        const picked = '2026-12-06T15:00';
        const savedUtc = parseDamascusDatetimeLocal(picked);
        const reloaded = formatDamascusDatetimeLocal(savedUtc);
        expect(reloaded).toBe(picked);
    });

    test('formatDamascusDatetimeLocal: يعمل حتى لو تجاوزت منتصف الليل محلياً بدمشق (21:30 UTC = 00:30 دمشق اليوم التالي)', () => {
        const utcInstant = new Date('2026-12-06T21:30:00.000Z');
        expect(formatDamascusDatetimeLocal(utcInstant)).toBe('2026-12-07T00:30');
    });

    test('formatDamascusDatetimeLocal: تاريخ فارغ/غير صالح يُعيد نصاً فارغاً', () => {
        expect(formatDamascusDatetimeLocal(null)).toBe('');
        expect(formatDamascusDatetimeLocal('not-a-date')).toBe('');
    });
});
