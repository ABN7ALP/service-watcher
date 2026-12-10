// ملف: public/js/stackedAlphaVideoRenderer.js
// ✅ feat/popup-transparent-media: استُخرجت من app.js (كانت gfxMakeLumaKeyRenderer ومُرسِلات
// الشيدر المرفقة بها محلّية هناك فقط — راجع التعليقات الأصلية المفصّلة بتاريخ #163 وfeat/gift-
// alpha-video بنفس المكان بـapp.js) لتصبح وحدة مشتركة بلا تغيير بالمنطق إطلاقاً: app.js (فيديو
// مؤثر الهدية) وannouncementPopupRender.js (فيديو نافذة الإعلان الشفاف الجديد، يحمّلها app.js
// وadmin.js كلاهما) يستخدمان نفس تطبيق قص الألفا بالضبط — لا نسخة ثانية من منطق الرسم (نفس
// اتفاقية هذا المشروع بباقي ملفات *Render.js المشتركة)
const GFX_EDGE_FEATHER_GLSL = 'float e=smoothstep(0.0,0.08,uv.y)*smoothstep(0.0,0.08,1.0-uv.y)*smoothstep(0.0,0.04,uv.x)*smoothstep(0.0,0.04,1.0-uv.x);';
function gfxLumaKeyFragmentShader() {
    return 'precision mediump float;varying vec2 uv;uniform sampler2D t;void main(){vec3 c=texture2D(t,uv).rgb;float m=max(c.r,max(c.g,c.b));float a=smoothstep(0.035,0.22,m);' + GFX_EDGE_FEATHER_GLSL + 'a*=e;gl_FragColor=vec4(c*step(0.035,m)*e,a);}';
}
function gfxStackedAlphaFragmentShader() {
    return 'precision mediump float;varying vec2 uv;uniform sampler2D t;void main(){vec3 c=texture2D(t,vec2(uv.x,uv.y*0.5)).rgb;float a=texture2D(t,vec2(uv.x,0.5+uv.y*0.5)).r;' + GFX_EDGE_FEATHER_GLSL + 'a*=e;gl_FragColor=vec4(c*a,a);}';
}
function gfxMakeLumaKeyRenderer(video, canvas, onError, mode) {
    const gl = canvas.getContext('webgl', { premultipliedAlpha: true, alpha: true, antialias: false, preserveDrawingBuffer: true });
    if (!gl) return null;
    const stacked = mode === 'stacked';
    const vs = 'attribute vec2 p;varying vec2 uv;void main(){uv=vec2((p.x+1.)/2.,1.-(p.y+1.)/2.);gl_Position=vec4(p,0.,1.);}';
    const fs = stacked ? gfxStackedAlphaFragmentShader() : gfxLumaKeyFragmentShader();
    const sh = (type, src) => { const o = gl.createShader(type); gl.shaderSource(o, src); gl.compileShader(o); return o; };
    const pr = gl.createProgram();
    gl.attachShader(pr, sh(gl.VERTEX_SHADER, vs));
    gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(pr);
    gl.useProgram(pr);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(pr, 'p');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T].forEach(k => gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE));
    [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER].forEach(k => gl.texParameteri(gl.TEXTURE_2D, k, gl.LINEAR));
    let alive = true;
    const draw = () => {
        if (!alive) return;
        if (video.readyState >= 2) {
            try {
                const srcH = stacked ? Math.round(video.videoHeight / 2) : video.videoHeight;
                if (canvas.width !== video.videoWidth || canvas.height !== srcH) { canvas.width = video.videoWidth; canvas.height = srcH; gl.viewport(0, 0, canvas.width, canvas.height); }
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, video);
                gl.clearColor(0, 0, 0, 0);
                gl.clear(gl.COLOR_BUFFER_BIT);
                gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
            } catch (e) {
                alive = false;
                onError && onError(e);
                return;
            }
        }
        if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(draw); else requestAnimationFrame(draw);
    };
    draw();
    return {
        stop() {
            alive = false;
            const ext = gl.getExtension('WEBGL_lose_context');
            if (ext) ext.loseContext();
        }
    };
}
// ✅ فحص دعم WebGL السريع — بلا إنشاء سياق فعلي يُستهلَك (كانفاس منفصل مؤقت)؛ يُستخدَم لتقرير
// "لا WebGL" بالمستهلكين (راجع buildPopupVideoMedia بـannouncementPopupRender.js) قبل حتى
// محاولة تشغيل فيديو
function stackedAlphaWebglSupported() {
    try {
        const c = document.createElement('canvas');
        return !!(c.getContext('webgl') || c.getContext('experimental-webgl'));
    } catch (_) { return false; }
}

if (typeof window !== 'undefined') {
    window.StackedAlphaVideoRenderer = { createRenderer: gfxMakeLumaKeyRenderer, isSupported: stackedAlphaWebglSupported };
}
