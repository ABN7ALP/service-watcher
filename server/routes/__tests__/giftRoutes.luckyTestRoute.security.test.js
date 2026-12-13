// مراجعة PR #193 (بند D): مسار /lucky/__force-draw-for-tests يجب ألا يوجد بالإنتاج إطلاقاً،
// ويُرفَض حتى ضمن NODE_ENV==='test' بلا رمز الحارس الصحيح (x-test-harness-token).
const express = require('express');
const request = require('supertest');

jest.mock('../../middleware/authMiddleware', () => (req, res, next) => next());

function routeIsMounted() {
    jest.resetModules();
    const router = require('../giftRoutes');
    return router.stack.some(layer => layer.route && layer.route.path === '/lucky/__force-draw-for-tests');
}

describe('مسار __force-draw-for-tests — لا يوجد إلا NODE_ENV==="test" ومع رمز الحارس الصحيح', () => {
    const prevEnv = process.env.NODE_ENV;
    const prevToken = process.env.TEST_HARNESS_TOKEN;
    afterEach(() => {
        process.env.NODE_ENV = prevEnv;
        if (prevToken === undefined) delete process.env.TEST_HARNESS_TOKEN; else process.env.TEST_HARNESS_TOKEN = prevToken;
    });

    test('NODE_ENV=production → المسار غير مسجَّل بالتوجيه إطلاقاً', () => {
        process.env.NODE_ENV = 'production';
        expect(routeIsMounted()).toBe(false);
    });

    test('NODE_ENV غير محدَّد إطلاقاً → المسار غير مسجَّل بالتوجيه إطلاقاً', () => {
        delete process.env.NODE_ENV;
        expect(routeIsMounted()).toBe(false);
    });

    test('NODE_ENV="testing" (قيمة مشابهة وليست مطابقة تماماً) → المسار غير مسجَّل', () => {
        process.env.NODE_ENV = 'testing';
        expect(routeIsMounted()).toBe(false);
    });

    test('NODE_ENV=test بلا رأس x-test-harness-token صحيح → 404', async () => {
        process.env.NODE_ENV = 'test';
        process.env.TEST_HARNESS_TOKEN = 'real-secret-only-the-verify-script-knows';
        jest.resetModules();
        const router = require('../giftRoutes');
        const app = express();
        app.use(express.json());
        app.use('/api/gifts', router);

        const noHeader = await request(app).post('/api/gifts/lucky/__force-draw-for-tests').send({ multiplier: 100 });
        expect(noHeader.status).toBe(404);

        const wrongHeader = await request(app)
            .post('/api/gifts/lucky/__force-draw-for-tests')
            .set('x-test-harness-token', 'guessed-wrong-token')
            .send({ multiplier: 100 });
        expect(wrongHeader.status).toBe(404);
    });

    test('NODE_ENV=test مع رأس x-test-harness-token الصحيح (مطابق لـTEST_HARNESS_TOKEN) → 200', async () => {
        process.env.NODE_ENV = 'test';
        process.env.TEST_HARNESS_TOKEN = 'real-secret-only-the-verify-script-knows';
        jest.resetModules();
        const router = require('../giftRoutes');
        const app = express();
        app.use(express.json());
        app.use('/api/gifts', router);

        const res = await request(app)
            .post('/api/gifts/lucky/__force-draw-for-tests')
            .set('x-test-harness-token', 'real-secret-only-the-verify-script-knows')
            .send({ multiplier: 100 });
        expect(res.status).toBe(200);
        expect(res.body.status).toBe('success');
    });
});
