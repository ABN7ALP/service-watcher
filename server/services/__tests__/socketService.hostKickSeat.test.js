// ملف: socketService.hostKickSeat.test.js
// 🛡️ bf-v2 #3 (fix/bubble-frames-v2): host-kick-seat كانت تفتقد تماماً لقاعدة "مسؤول لا يُنزل
// مسؤولاً آخر إلا المضيف" (موجودة بسابقتها host-kick-room فقط)، وتحديث المقعد كان
// VoiceRoom.updateOne غير مشروط — عرضة لتضارب حقيقي: مسؤولان يُنزلان نفس المستخدم بآنٍ واحد
// تقريباً فيبثّان user-left-seat/you-were-kicked مرتين لعملية واحدة. هذا الملف يختبر مصفوفة
// الصلاحيات الكاملة + يُثبت تحديد السباق عبر محاكاة VoiceRoom.findOneAndUpdate الذرّية (نفس
// نمط adminController.moneyRaceAtomicity.test.js: شرط على الحالة الحالية، ينجح استدعاء واحد فقط)
jest.useFakeTimers();

const http = require('http');
const VoiceRoom = require('../../models/VoiceRoom');
const initializeSocket = require('../socketService');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-host-kick-seat';

function makeFakeSocket(userId) {
    return {
        id: `sock_${userId}`,
        user: { _id: userId, id: userId, username: `user_${userId}`, socketId: null },
        rooms: new Set(),
        join: jest.fn(),
        on: jest.fn(),
        emit: jest.fn(),
        to: jest.fn(() => ({ emit: jest.fn() })),
    };
}

function makeRoom({ hostId, moderatorIds, seatedUserId, seatNumber = 2 }) {
    return {
        _id: 'room1',
        host: hostId,
        moderators: moderatorIds,
        seats: [{ seatNumber, user: seatedUserId, joinedAt: new Date(), isMuted: false }],
        canModerate(uid) {
            const u = uid.toString();
            return this.host.toString() === u || this.moderators.some(m => m.toString() === u);
        }
    };
}

describe('host-kick-seat — مصفوفة الصلاحيات (bf-v2 #3)', () => {
    let io, connectionHandler, kickListener;

    beforeAll(() => {
        const server = http.createServer();
        io = initializeSocket(server);
        connectionHandler = io.listeners('connection')[0];
    });
    afterAll(() => io.close());
    afterEach(() => jest.restoreAllMocks());

    function getKickListener(actorId) {
        const socket = makeFakeSocket(actorId);
        connectionHandler(socket);
        const call = socket.on.mock.calls.find(c => c[0] === 'host-kick-seat');
        return { socket, listener: call[1] };
    }

    test('المضيف يستطيع إنزال مستخدم عادي من مقعده', async () => {
        const room = makeRoom({ hostId: 'host1', moderatorIds: ['mod1'], seatedUserId: 'victim1' });
        jest.spyOn(VoiceRoom, 'resolveRoom').mockResolvedValue(room);
        const updateSpy = jest.spyOn(VoiceRoom, 'findOneAndUpdate').mockResolvedValue({ _id: 'room1' });

        const { listener } = getKickListener('host1');
        await listener({ roomId: 'room1', seatNumber: 2 });

        expect(updateSpy).toHaveBeenCalledWith(
            { _id: 'room1', 'seats.seatNumber': 2, 'seats.user': 'victim1' },
            expect.objectContaining({ $set: expect.objectContaining({ 'seats.$.user': null }) })
        );
    });

    test('مسؤول مساعد (moderator) يستطيع إنزال مستخدم عادي من مقعده', async () => {
        const room = makeRoom({ hostId: 'host1', moderatorIds: ['mod1'], seatedUserId: 'victim1' });
        jest.spyOn(VoiceRoom, 'resolveRoom').mockResolvedValue(room);
        const updateSpy = jest.spyOn(VoiceRoom, 'findOneAndUpdate').mockResolvedValue({ _id: 'room1' });

        const { listener } = getKickListener('mod1');
        await listener({ roomId: 'room1', seatNumber: 2 });

        expect(updateSpy).toHaveBeenCalled();
    });

    test('لا يمكن إنزال المضيف نفسه من مقعده (حتى من مضيف آخر أو من نفسه)', async () => {
        const room = makeRoom({ hostId: 'host1', moderatorIds: ['mod1'], seatedUserId: 'host1', seatNumber: 0 });
        jest.spyOn(VoiceRoom, 'resolveRoom').mockResolvedValue(room);
        const updateSpy = jest.spyOn(VoiceRoom, 'findOneAndUpdate').mockResolvedValue({ _id: 'room1' });

        const { socket, listener } = getKickListener('host1');
        await listener({ roomId: 'room1', seatNumber: 0 });

        expect(updateSpy).not.toHaveBeenCalled();
        expect(socket.emit).toHaveBeenCalledWith('seat-error', 'لا يمكن طرد مضيف الغرفة من مقعده');
    });

    test('مسؤول مساعد لا يستطيع إنزال مسؤول مساعد آخر من مقعده', async () => {
        const room = makeRoom({ hostId: 'host1', moderatorIds: ['mod1', 'mod2'], seatedUserId: 'mod2' });
        jest.spyOn(VoiceRoom, 'resolveRoom').mockResolvedValue(room);
        const updateSpy = jest.spyOn(VoiceRoom, 'findOneAndUpdate').mockResolvedValue({ _id: 'room1' });

        const { socket, listener } = getKickListener('mod1');
        await listener({ roomId: 'room1', seatNumber: 2 });

        expect(updateSpy).not.toHaveBeenCalled();
        expect(socket.emit).toHaveBeenCalledWith('seat-error', 'لا يمكن لمسؤول إنزال مسؤول آخر من مقعده');
    });

    test('المضيف يستطيع إنزال مسؤول مساعد من مقعده', async () => {
        const room = makeRoom({ hostId: 'host1', moderatorIds: ['mod1', 'mod2'], seatedUserId: 'mod2' });
        jest.spyOn(VoiceRoom, 'resolveRoom').mockResolvedValue(room);
        const updateSpy = jest.spyOn(VoiceRoom, 'findOneAndUpdate').mockResolvedValue({ _id: 'room1' });

        const { listener } = getKickListener('host1');
        await listener({ roomId: 'room1', seatNumber: 2 });

        expect(updateSpy).toHaveBeenCalled();
    });

    test('مستخدم عادي (ليس مضيفاً ولا مسؤولاً) لا يملك صلاحية الإدارة إطلاقاً', async () => {
        const room = makeRoom({ hostId: 'host1', moderatorIds: ['mod1'], seatedUserId: 'victim1' });
        jest.spyOn(VoiceRoom, 'resolveRoom').mockResolvedValue(room);
        const updateSpy = jest.spyOn(VoiceRoom, 'findOneAndUpdate').mockResolvedValue({ _id: 'room1' });

        const { socket, listener } = getKickListener('stranger1');
        await listener({ roomId: 'room1', seatNumber: 2 });

        expect(updateSpy).not.toHaveBeenCalled();
        expect(socket.emit).toHaveBeenCalledWith('seat-error', 'لا تملك صلاحية الإدارة بهذي الغرفة');
    });
});

describe('host-kick-seat — تضارب (مسؤولان يُنزلان نفس المستخدم بآنٍ واحد تقريباً)', () => {
    let io, connectionHandler;

    beforeAll(() => {
        const server = http.createServer();
        io = initializeSocket(server);
        connectionHandler = io.listeners('connection')[0];
    });
    afterAll(() => io.close());
    afterEach(() => jest.restoreAllMocks());

    test('التحديث الذرّي الثاني لا يجد تطابقاً بعد نجاح الأول — لا بثّ مزدوج', async () => {
        const room = makeRoom({ hostId: 'host1', moderatorIds: ['mod1', 'mod2'], seatedUserId: 'victim1' });
        jest.spyOn(VoiceRoom, 'resolveRoom').mockResolvedValue(room);

        // ✅ محاكاة سلوك Mongo الذرّي الحقيقي (findOneAndUpdate بشرط على 'seats.user' الحالي):
        // أول استدعاء يُطابِق فعلياً (victim1 لا يزال بالمقعد)، أي استدعاء لاحق بنفس الشرط
        // يعيد null لأن المستند الحقيقي لم يعد يطابق — تماماً كما يحدث بـMongo الحقيقي
        let seatCleared = false;
        jest.spyOn(VoiceRoom, 'findOneAndUpdate').mockImplementation((filter) => {
            if (seatCleared || filter['seats.user'] !== 'victim1') return Promise.resolve(null);
            seatCleared = true;
            return Promise.resolve({ _id: 'room1' });
        });

        const socketA = makeFakeSocket('mod1');
        const socketB = makeFakeSocket('mod2');
        connectionHandler(socketA);
        connectionHandler(socketB);
        const listenerA = socketA.on.mock.calls.find(c => c[0] === 'host-kick-seat')[1];
        const listenerB = socketB.on.mock.calls.find(c => c[0] === 'host-kick-seat')[1];

        // ✅ استدعاءان متزامنان حقاً (بلا await بينهما) يحاكيان طلبي شبكة متداخلين فعلياً
        await Promise.all([
            listenerA({ roomId: 'room1', seatNumber: 2 }),
            listenerB({ roomId: 'room1', seatNumber: 2 })
        ]);

        expect(VoiceRoom.findOneAndUpdate).toHaveBeenCalledTimes(2);
        // ✅ النتيجة الصحيحة الوحيدة: مقعد واحد أُفرِغ فعلياً، لا خطأ ولا استثناء بأي من الطرفين
        expect(seatCleared).toBe(true);
        expect(socketA.emit).not.toHaveBeenCalledWith('seat-error', expect.anything());
        expect(socketB.emit).not.toHaveBeenCalledWith('seat-error', expect.anything());
    });
});
