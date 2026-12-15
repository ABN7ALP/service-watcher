// ملف: giftController.luckySideEffectsRoomCounting.test.js
// 🐛 اختبار ارتداد (طلب صريح — نقطة 5): هدايا الحظ كانت مستثناة بالكامل من ⚡ الغرفة/المقعد
// ومعركة PK — runLuckyComboSideEffects لم تكن تستدعي applyGiftToActiveBattle/
// applyGiftToRoomSupport/applyGiftToActiveSeatChallenge إطلاقاً (بعكس runGiftComboSideEffects
// للهدايا العادية). يثبت هذا الاختبار أن دفعة حظ ناجحة داخل غرفة الآن تُحسَب بنفس وزن هدية
// عادية بسعرها (totalCost = سعر الوحدة × عدد الوحدات المُعالَجة فعلياً فقط)
jest.useFakeTimers();
jest.mock('../../utils/roomSupportTally', () => ({
    addRoomSupportTotal: jest.fn().mockReturnValue(999),
    // ✅ القيمة الفعلية غير مهمة هنا — فقط نثبت أن الاستدعاء حصل بالقيم الصحيحة
}));

const RoomBattle = require('../../models/RoomBattle');
const VoiceRoom = require('../../models/VoiceRoom');
const SeatChallenge = require('../../models/SeatChallenge');
const { addRoomSupportTotal } = require('../../utils/roomSupportTally');
const { runLuckyComboSideEffects } = require('../giftController');

function makeIo() {
    return { to: () => ({ emit: jest.fn() }), emit: jest.fn() };
}

describe('runLuckyComboSideEffects — هدايا الحظ تُحسَب بالغرفة (⚡/PK/تحدي المقعد) كهدية عادية بنفس السعر', () => {
    afterEach(() => jest.restoreAllMocks());

    test('دفعة حظ ناجحة (3 وحدات) داخل غرفة: applyGiftToRoomSupport وapplyGiftToActiveBattle وaddRoomSupportTotal تُستدعى بـtotalCost = price × processedQty فقط', async () => {
        const roomId = { toString: () => 'room1', equals: () => false };
        const addSupportPointsSpy = jest.spyOn(VoiceRoom, 'addSupportPoints').mockResolvedValue(null); // ✅ null = لا بثّ إضافي، فقط نتحقق من الاستدعاء
        jest.spyOn(RoomBattle, 'findOne').mockResolvedValue(null); // ✅ لا معركة نشطة — no-op آمن
        jest.spyOn(SeatChallenge, 'findOne').mockResolvedValue(null); // ✅ لا تحدٍ نشط — no-op آمن

        const sender = { _id: 's1', username: 'S', socketId: null, balance: 500 };
        const receiver = { _id: 'r1', username: 'R' };
        const prepared = {
            sender, receiver, receiverId: 'r1', gift: { _id: 'g1', name: 'وردة حظ' }, tier: 'normal',
            cleanRoomId: roomId, price: 100
        };
        const results = [
            { multiplier: 0, winAmount: 0, downgraded: false },
            { multiplier: 2, winAmount: 200, downgraded: false },
            { multiplier: 0, winAmount: 0, downgraded: false }
        ]; // processedQty = 3 وحدات فعلية

        await runLuckyComboSideEffects({ io: makeIo(), prepared, balanceAfter: 300, results });

        const expectedTotalCost = 100 * 3; // price × processedQty — لا qtyRequested
        expect(addSupportPointsSpy).toHaveBeenCalledWith(roomId, expectedTotalCost);
        expect(RoomBattle.findOne).toHaveBeenCalled();
        expect(SeatChallenge.findOne).toHaveBeenCalledWith(expect.objectContaining({ room: roomId, 'participants.user': 'r1' }));
        expect(addRoomSupportTotal).toHaveBeenCalledWith('room1', 'r1', expectedTotalCost);
    });

    test('بلا غرفة (roomId=null): لا استدعاء إطلاقاً لأي من آثار الغرفة الثلاثة', async () => {
        const addSupportPointsSpy = jest.spyOn(VoiceRoom, 'addSupportPoints').mockResolvedValue(null);
        const battleSpy = jest.spyOn(RoomBattle, 'findOne').mockResolvedValue(null);
        const challengeSpy = jest.spyOn(SeatChallenge, 'findOne').mockResolvedValue(null);

        const prepared = {
            sender: { _id: 's1', username: 'S', socketId: null, balance: 100 },
            receiver: { _id: 'r1', username: 'R' }, receiverId: 'r1',
            gift: { _id: 'g1', name: 'وردة حظ' }, tier: 'normal', cleanRoomId: null, price: 100
        };

        await runLuckyComboSideEffects({ io: makeIo(), prepared, balanceAfter: 0, results: [{ multiplier: 0, winAmount: 0, downgraded: false }] });

        expect(addSupportPointsSpy).not.toHaveBeenCalled();
        expect(battleSpy).not.toHaveBeenCalled();
        expect(challengeSpy).not.toHaveBeenCalled();
    });
});
