// ملف: giftController.luckySideEffectsRoomCounting.test.js
// 🛡️ fix/lucky-core (بند 4 — تدقيق هدايا الحظ): عدّادات الغرفة (⚡/PK/تحدي المقعد) تعكس الآن
// ما يستحقّه المضيف فعلاً (totalHostShare = price×hostPct المُقيَّد فعلاً لمحفظته) لا السعر
// الكامل كما كانت — ذاك كان يجعل رقم المقعد لا يطابق صفحة الاستبدال الحقيقية (تدقيق بند B).
// خبرة المُرسِل ونقاط نادي المعجبين (مُستثناتان سابقاً بالكامل) تستخدمان السعر الكامل المُنفَق
jest.useFakeTimers();
jest.mock('../../utils/roomSupportTally', () => ({
    addRoomSupportTotal: jest.fn().mockReturnValue(999),
    // ✅ القيمة الفعلية غير مهمة هنا — فقط نثبت أن الاستدعاء حصل بالقيم الصحيحة
}));
jest.mock('../fanClubController', () => ({ awardFanPoints: jest.fn().mockResolvedValue(null) }));
jest.mock('../../utils/experienceManager', () => ({ addGiftExperience: jest.fn().mockResolvedValue(null) }));
jest.mock('../../models/HostWeeklyStat', () => ({ addBeans: jest.fn().mockResolvedValue(null) }));

const RoomBattle = require('../../models/RoomBattle');
const VoiceRoom = require('../../models/VoiceRoom');
const SeatChallenge = require('../../models/SeatChallenge');
const { addRoomSupportTotal } = require('../../utils/roomSupportTally');
const { awardFanPoints } = require('../fanClubController');
const { addGiftExperience } = require('../../utils/experienceManager');
const { runLuckyComboSideEffects } = require('../giftController');

function makeIo() {
    return { to: () => ({ emit: jest.fn() }), emit: jest.fn() };
}

describe('runLuckyComboSideEffects — عدّادات الغرفة = حصّة المضيف الحقيقية، خبرة/نادي المعجبين = السعر الكامل', () => {
    // ✅ restoreAllMocks يُعيد spyOn فقط — addBeans/awardFanPoints/addGiftExperience مُموَّهة
    // بـjest.mock (دوال وحدة ثابتة)، تحتاج clearAllMocks صراحة كي لا تتراكم عدّادات استدعاء
    // الاختبار السابق على التالي
    afterEach(() => { jest.restoreAllMocks(); jest.clearAllMocks(); });

    test('دفعة حظ ناجحة (3 وحدات) داخل غرفة: آثار الغرفة تُستدعى بـtotalHostShare لا السعر الكامل؛ الخبرة/نادي المعجبين بالسعر الكامل', async () => {
        const roomId = { toString: () => 'room1', equals: () => false };
        const addSupportPointsSpy = jest.spyOn(VoiceRoom, 'addSupportPoints').mockResolvedValue(null); // ✅ null = لا بثّ إضافي، فقط نتحقق من الاستدعاء
        jest.spyOn(RoomBattle, 'findOne').mockResolvedValue(null); // ✅ لا معركة نشطة — no-op آمن
        jest.spyOn(SeatChallenge, 'findOne').mockResolvedValue(null); // ✅ لا تحدٍ نشط — no-op آمن

        const sender = { _id: 's1', username: 'S', socketId: null, balance: 500 };
        const receiver = { _id: 'r1', username: 'R' };
        const prepared = {
            sender, receiver, receiverId: 'r1', gift: { _id: 'g1', name: 'وردة حظ' }, tier: 'normal',
            cleanRoomId: roomId, price: 100, linked: false
        };
        const results = [
            { multiplier: 0, winAmount: 0, downgraded: false },
            { multiplier: 2, winAmount: 200, downgraded: false },
            { multiplier: 0, winAmount: 0, downgraded: false }
        ]; // processedQty = 3 وحدات فعلية

        // ✅ hostPct=0.10 مثلاً على سعر 100×3=300 مُنفَق فعلياً → totalHostShare=30 (غير مطابق لـ300)
        await runLuckyComboSideEffects({ io: makeIo(), prepared, balanceAfter: 300, results, totalHostShare: 30, totalHostBeansW: 30, totalHostBeansP: 0 });

        const expectedTotalCost = 100 * 3; // price × processedQty — لا qtyRequested
        expect(addSupportPointsSpy).toHaveBeenCalledWith(roomId, 30);
        expect(RoomBattle.findOne).toHaveBeenCalled();
        expect(SeatChallenge.findOne).toHaveBeenCalledWith(expect.objectContaining({ room: roomId, 'participants.user': 'r1' }));
        expect(addRoomSupportTotal).toHaveBeenCalledWith('room1', 'r1', 30);
        expect(addGiftExperience).toHaveBeenCalledWith(expect.anything(), 's1', expectedTotalCost, 'sender');
        expect(awardFanPoints).toHaveBeenCalledWith(expect.anything(), 'r1', 's1', expectedTotalCost);
    });

    test('بلا غرفة (roomId=null): لا استدعاء إطلاقاً لأي من آثار الغرفة الثلاثة، لكن الخبرة/نادي المعجبين يُمنَحان', async () => {
        const addSupportPointsSpy = jest.spyOn(VoiceRoom, 'addSupportPoints').mockResolvedValue(null);
        const battleSpy = jest.spyOn(RoomBattle, 'findOne').mockResolvedValue(null);
        const challengeSpy = jest.spyOn(SeatChallenge, 'findOne').mockResolvedValue(null);

        const prepared = {
            sender: { _id: 's1', username: 'S', socketId: null, balance: 100 },
            receiver: { _id: 'r1', username: 'R' }, receiverId: 'r1',
            gift: { _id: 'g1', name: 'وردة حظ' }, tier: 'normal', cleanRoomId: null, price: 100, linked: false
        };

        await runLuckyComboSideEffects({ io: makeIo(), prepared, balanceAfter: 0, results: [{ multiplier: 0, winAmount: 0, downgraded: false }], totalHostShare: 10, totalHostBeansW: 10, totalHostBeansP: 0 });

        expect(addSupportPointsSpy).not.toHaveBeenCalled();
        expect(battleSpy).not.toHaveBeenCalled();
        expect(challengeSpy).not.toHaveBeenCalled();
        expect(addGiftExperience).toHaveBeenCalledWith(expect.anything(), 's1', 100, 'sender');
        expect(awardFanPoints).toHaveBeenCalledWith(expect.anything(), 'r1', 's1', 100);
    });

    test('totalHostShare=0 (ربح صفر وحصّة مضيف صفرية): لا استدعاء لآثار الغرفة أو إحصائية مسبح المضيف الأسبوعي', async () => {
        const roomId = { toString: () => 'room1', equals: () => false };
        const addSupportPointsSpy = jest.spyOn(VoiceRoom, 'addSupportPoints').mockResolvedValue(null);
        const battleSpy = jest.spyOn(RoomBattle, 'findOne').mockResolvedValue(null);
        const { addBeans } = require('../../models/HostWeeklyStat');

        const prepared = {
            sender: { _id: 's1', username: 'S', socketId: null, balance: 0 },
            receiver: { _id: 'r1', username: 'R' }, receiverId: 'r1',
            gift: { _id: 'g1', name: 'وردة حظ' }, tier: 'normal', cleanRoomId: roomId, price: 0, linked: false
        };

        await runLuckyComboSideEffects({ io: makeIo(), prepared, balanceAfter: 0, results: [], totalHostShare: 0, totalHostBeansW: 0, totalHostBeansP: 0 });

        expect(addSupportPointsSpy).not.toHaveBeenCalled();
        expect(battleSpy).not.toHaveBeenCalled();
        expect(addBeans).not.toHaveBeenCalled();
    });
});
