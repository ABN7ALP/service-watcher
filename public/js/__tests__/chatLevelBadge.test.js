// ملف: chatLevelBadge.test.js
// 🛡️ feat/chat-bubble-layout (بند 2): شارة المستوى يجب أن تعرض "Lv7" لا رقماً مجرَّداً؛ دالة
// واحدة مشتركة بدل نسختين شبه متطابقتين كانتا بدردشة الغرفة والعامة سابقاً (راجع
// chatLevelBadgeHTML بـbubble-frame-render.js)

const { chatLevelBadgeHTML } = require('../bubble-frame-render.js');

describe('chatLevelBadgeHTML — "LvN" لا رقماً مجرَّداً', () => {
    test('يعرض "Lv7" لمستوى 7 بتدرّج اللون العادي (لا hi)', () => {
        const html = chatLevelBadgeHTML(7);
        expect(html).toContain('Lv7');
        expect(html).not.toContain('hi');
    });

    test('مستوى >= 20 يحمل صنف hi (التدرّج الذهبي-الوردي)', () => {
        expect(chatLevelBadgeHTML(20)).toContain('class="room-chat-msg-lvb hi"');
        expect(chatLevelBadgeHTML(45)).toContain('class="room-chat-msg-lvb hi"');
    });

    test('مستوى < 20 لا يحمل صنف hi', () => {
        expect(chatLevelBadgeHTML(19)).toContain('class="room-chat-msg-lvb "');
    });

    test('قيمة غير صالحة/مفقودة تسقط لمستوى 1 افتراضياً، لا NaN', () => {
        expect(chatLevelBadgeHTML(undefined)).toContain('Lv1');
        expect(chatLevelBadgeHTML(null)).toContain('Lv1');
        expect(chatLevelBadgeHTML('not-a-number')).toContain('Lv1');
    });
});
