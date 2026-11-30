// ✅ خارج <script> مضمَّنة عمداً — CSP الحقيقية (server/middleware/globalMiddleware.js) تمنع
// أي سكربت مضمَّن صراحة (script-src بلا 'unsafe-inline')، وهذا صحيح أمنياً ولا يجب تجاوزه هنا

// ✅ fix/shop-bubble-frame-preview: applyBubbleFrameStyle المشتركة (bubble-frame-render.js،
// مُحمَّلة بـ<script> قبل هذا الملف بـbubble-frame-preview.html) — كانت نسخة مكرَّرة هنا
// (bfApplyFrame)؛ لا نسخة ثانية الآن. تُعيد أي بقايا إطار سابق لحالتها الافتراضية أولاً
// (معاينة حيّة تتبدّل بين "بلا إطار"/"بإطار" مع كل تغيير حقل)
function bfResetBubble(el) {
    el.querySelector('.room-chat-bubble-ornament')?.remove();
    el.removeAttribute('style');
}

// ✅ يُستدعى مباشرة من admin.js (نفس الأصل — بلا postMessage) عند أي تغيير حقل/ملف جديد
window.bfApplyLive = function (cfg) {
    ['bfMsgShort', 'bfMsgMulti', 'bfMsgEn'].forEach((id) => {
        const el = document.getElementById(id);
        bfResetBubble(el);
        applyBubbleFrameStyle(el, cfg);
    });
};
