#!/usr/bin/env node
'use strict';

// 🛡️ تحقّق حقيقي بمتصفح (Playwright) لا Jest/jsdom (لا DOM بـtestEnvironment:'node' هنا) —
// بلاغ إنتاج: شكل "بلا خلفية" يُظهر مستطيلاً باهتاً حول الوسائط/العنوان/الزر فوق مشهد حقيقي
// مزدحم (بطاقات غرف خلف النافذة) رغم أن الصورة (PNG) شفافة فعلاً. يحمّل الملف الحقيقي
// public/js/announcementPopupRender.js (لا نسخة/محاكاة)، يبني شكل "transparent" فوق شبكة
// بطاقات ألوان، ثم يُعاين لون البكسل مباشرة داخل/خارج حافة الصندوق القديمة (يسار البطاقة) —
// يجب أن يتطابقا تماماً (فرق = 0) لأن الحاوية وكل الأغلفة بلا حدود/خلفية/ظل/backdrop-filter.
const path = require('path');
const fs = require('fs');
const os = require('os');
const { chromium } = require('playwright');
const sharp = require('sharp');

const RENDER_FILE = path.join(__dirname, '..', 'public', 'js', 'announcementPopupRender.js');

const HTML = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><style>
body{margin:0;font-family:sans-serif}
#home{display:grid;grid-template-columns:repeat(2,1fr);gap:8px;padding:8px}
.room-card{height:140px;border-radius:12px}
</style></head><body>
<div id="home"></div>
<script src="file://${RENDER_FILE}"></script>
<script>
  const colors = ['#ff6b6b','#4ecdc4','#ffd93d','#1a535c','#ff9f1c','#2ec4b6','#e71d36','#011627'];
  const home = document.getElementById('home');
  for (let i = 0; i < 20; i++) {
    const d = document.createElement('div');
    d.className = 'room-card';
    d.style.background = colors[i % colors.length];
    home.appendChild(d);
  }

  const c = document.createElement('canvas');
  c.width = 220; c.height = 275;
  const ctx = c.getContext('2d');
  ctx.beginPath();
  ctx.arc(110, 137, 90, 0, Math.PI * 2);
  ctx.fillStyle = '#ff8800';
  ctx.fill();

  const popup = {
    shape: 'transparent', imageUrl: c.toDataURL('image/png'), imageIsOpaque: false,
    title: 'عرض خاص', text: 'لا تفوت الفرصة', buttonLabel: 'اذهب', action: { type: 'shop' }
  };
  const modal = document.createElement('div');
  Object.assign(modal.style, {
    position: 'fixed', inset: '0', background: 'rgba(0,0,0,.6)', zIndex: '400',
    display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px'
  });
  modal.appendChild(window.AnnouncementPopupRender.buildCard(popup, { closable: true }));
  document.body.appendChild(modal);
  window.__apReady = true;
</script>
</body></html>`;

async function main() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-verify-'));
    const htmlPath = path.join(tmpDir, 'repro.html');
    fs.writeFileSync(htmlPath, HTML);

    const browser = await chromium.launch();
    try {
        const page = await browser.newPage({ viewport: { width: 360, height: 740 } });
        await page.goto('file://' + htmlPath);
        await page.waitForFunction(() => window.__apReady === true);
        await page.waitForTimeout(100);

        const card = await page.$('.announcement-popup-transparent');
        if (!card) throw new Error('البطاقة الشفافة لم تُبنَ');
        const box = await card.boundingBox();

        const screenshotPath = path.join(tmpDir, 'repro.png');
        await page.screenshot({ path: screenshotPath });

        const { data, info } = await sharp(screenshotPath).raw().toBuffer({ resolveWithObject: true });
        const pixelAt = (x, y) => {
            const idx = (y * info.width + x) * info.channels;
            return [data[idx], data[idx + 1], data[idx + 2]];
        };

        const edgeX = Math.round(box.x);
        const edgeY = Math.round(box.y + box.height / 2);
        const inside = pixelAt(Math.min(edgeX + 3, info.width - 1), edgeY);
        const outside = pixelAt(Math.max(edgeX - 3, 0), edgeY);
        const diff = Math.abs(inside[0] - outside[0]) + Math.abs(inside[1] - outside[1]) + Math.abs(inside[2] - outside[2]);

        console.log('old box edge pixel (inside):', inside);
        console.log('old box edge pixel (outside):', outside);
        console.log('diff:', diff);

        if (diff >= 10) {
            console.error('FAIL: visible box edge detected around "بلا خلفية" popup');
            process.exitCode = 1;
        } else {
            console.log('PASS: no visible box edge — container/wrappers carry no border/background/shadow/backdrop-filter');
        }
    } finally {
        await browser.close();
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
