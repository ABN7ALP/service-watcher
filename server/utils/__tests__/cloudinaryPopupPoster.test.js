const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');

const cloudinaryUtils = require('../cloudinary');

// 🛡️ لا يوجد ffmpeg على النظام في production — نفس ffmpeg-static الذي تستخدمه cloudinary.js
const FFMPEG_PATH = require('ffmpeg-static') || 'ffmpeg';

// 🛡️ "How I tried to break this" (poster شفاف): يبني فيديو ألفا مكدَّس تخليقياً حقيقياً (ffmpeg
// lavfi — نصف علوي أحمر، نصف سفلي نصفه أبيض (ألفا عالية) ونصفه أسود (ألفا منخفضة)) ويشغِّل أنبوب
// الاستخراج/التفكيك/التركيب الفعلي (لا mock لـffmpeg/sharp) للتحقق أن الناتج PNG شفافية حقيقية
// متفاوتة مكانياً — لا إطار خام معتم (الصندوق الأسود الذي أصلحه PR #185 الجولة 2)
function buildSyntheticStackedAlphaMp4() {
    return new Promise((resolve, reject) => {
        const outPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ap-poster-test-')), 'src.mp4');
        execFile(FFMPEG_PATH, [
            '-f', 'lavfi', '-i', 'color=c=red:s=100x50:d=1',
            '-f', 'lavfi', '-i', 'color=c=white:s=50x50:d=1',
            '-f', 'lavfi', '-i', 'color=c=black:s=50x50:d=1',
            '-filter_complex', '[1][2]hstack=inputs=2[bottom];[0][bottom]vstack=inputs=2[out]',
            '-map', '[out]', '-frames:v', '1', '-y', outPath
        ], (error) => (error ? reject(error) : resolve(outPath)));
    });
}

describe('generateStackedAlphaPoster — poster شفاف حقيقي من فيديو ألفا مكدَّس', () => {
    afterEach(() => jest.restoreAllMocks());

    test('ينتج PNG بألفا متفاوتة مكانياً (شفاف حقيقي)، لا صندوقاً معتماً موحَّداً', async () => {
        const srcPath = await buildSyntheticStackedAlphaMp4();
        const fileBuffer = fs.readFileSync(srcPath);
        fs.rmSync(path.dirname(srcPath), { recursive: true, force: true });

        let uploadedBuffer = null;
        jest.spyOn(cloudinaryUtils.cloudinary.uploader, 'upload_stream').mockImplementation((_opts, cb) => {
            const chunks = [];
            return {
                end: (buf) => {
                    chunks.push(buf);
                    uploadedBuffer = Buffer.concat(chunks);
                    cb(null, { secure_url: 'https://res.cloudinary.com/x/image/upload/v1/poster.png' });
                }
            };
        });

        const result = await cloudinaryUtils.generateStackedAlphaPoster(fileBuffer);
        expect(result.secure_url).toBe('https://res.cloudinary.com/x/image/upload/v1/poster.png');
        expect(uploadedBuffer).toBeTruthy();

        const { data, info } = await sharp(uploadedBuffer).raw().toBuffer({ resolveWithObject: true });
        expect(info.channels).toBe(4);

        // ⚠️ يأخذ عيّنة من منتصف الارتفاع (لا الحافة) كي لا يتداخل مع edge feather المتعمَّد
        // (GFX_EDGE_FEATHER_GLSL — نفس stackedAlphaVideoRenderer.js) الذي يُطفئ الألفا قرب حواف الإطار
        const midRow = Math.floor(info.height / 2);
        const rowOffset = midRow * info.width * 4;
        const leftAlpha = data[rowOffset + Math.floor(info.width / 4) * 4 + 3];
        const rightAlpha = data[rowOffset + Math.floor(info.width * 3 / 4) * 4 + 3];
        // النصف السفلي الأيسر أبيض (ألفا عالية)، الأيمن أسود (ألفا منخفضة) — تفاوت حقيقي
        expect(leftAlpha).toBeGreaterThan(200);
        expect(rightAlpha).toBeLessThan(55);
    }, 20000);
});
