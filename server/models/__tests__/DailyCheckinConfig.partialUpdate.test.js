// ملف: DailyCheckinConfig.partialUpdate.test.js
// 🛡️ fix/checkin-admin-simple: اكتُشف أثناء بناء الواجهة الجديدة — findOneAndUpdate بـupsert:true
// + runValidators:true (نمط adminController.saveCheckinConfig) كان يُحقِّق المستند الفرضي
// للإدراج حتى حين يكون التحديث جزئياً فعلياً (مثلاً {specialDays} فقط بلا defaultCycle)، وبلا
// default على defaultCycle كان هذا يفشل زائفاً بخطأ "7 هدايا بالضبط" دوماً. هذا الاختبار يحتاج
// محرّك Mongo حقيقياً (سلوك findOneAndUpdate/validators الفعلي، لا محاكاة) فيستخدم
// mongodb-memory-server خلافاً للنمط المعتمد بباقي اختبارات هذا المشروع — لكنه يستورد الموديل
// فقط (لا socketService ولا أي setInterval حيّ)، فلا يُسبِّب التعليق الموصوف بتلك الاختبارات
const mongoose = require('mongoose');

describe('DailyCheckinConfig — تحديث جزئي (PUT بحقل واحد فقط) على مستند موجود مسبقاً', () => {
    let replSet;

    beforeAll(async () => {
        const { MongoMemoryReplSet } = require('mongodb-memory-server');
        replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
        await mongoose.connect(replSet.getUri());
    }, 60000);

    afterAll(async () => {
        await mongoose.disconnect();
        await replSet.stop();
    });

    test('حفظ specialDays فقط (بلا لمس defaultCycle) لا يفشل بخطأ "7 هدايا بالضبط" زائف', async () => {
        const DailyCheckinConfig = require('../DailyCheckinConfig');
        await DailyCheckinConfig.getOrCreateConfig();

        const updated = await DailyCheckinConfig.findOneAndUpdate(
            { singleton: 'singleton' },
            { specialDays: [{ date: new Date(), label: 'العيد', reward: { type: 'coins', coinsAmount: 100 } }] },
            { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }
        );

        expect(updated.specialDays).toHaveLength(1);
        expect(updated.defaultCycle).toHaveLength(7);
    });

    test('حفظ campaigns فقط يبقى يرفض حملة بعدد هدايا خاطئ (التحقّق الحقيقي لم يُعطَّل)', async () => {
        const DailyCheckinConfig = require('../DailyCheckinConfig');
        await DailyCheckinConfig.getOrCreateConfig();

        await expect(DailyCheckinConfig.findOneAndUpdate(
            { singleton: 'singleton' },
            { campaigns: [{ name: 'رمضان', from: new Date(), to: new Date(), rewards: [{ type: 'xp', xpAmount: 10 }] }] },
            { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }
        )).rejects.toThrow(/7 هدايا بالضبط/);
    });
});
