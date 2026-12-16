// ملف: moneyTransaction.test.js
// 🛡️ هوت فيكس إنتاج (PR #200 review — بند 0): الإنتاج أظهر NoSuchTransaction (كود 251،
// errorLabels:['TransientTransactionError']) يصل فعلياً لمعالج gift:combo رغم session.withTransaction —
// هذا الاختبار يثبت أن runMoneyTransaction يُعيد المحاولة فعلياً (جلسة جديدة كل مرة) لخطأ
// TransientTransactionError حتى النجاح، ولا يُعيد المحاولة إطلاقاً لخطأ عمل عادي (غير عابر)
const mongoose = require('mongoose');
const { runMoneyTransaction } = require('../moneyTransaction');

function transientError(message = 'Transaction with { txnNumber: 2 } has been aborted.') {
    const err = new Error(message);
    err.code = 251;
    err.codeName = 'NoSuchTransaction';
    err.hasErrorLabel = (label) => label === 'TransientTransactionError';
    return err;
}

function makeFakeSession() {
    return {
        startTransaction: jest.fn(),
        commitTransaction: jest.fn().mockResolvedValue(undefined),
        abortTransaction: jest.fn().mockResolvedValue(undefined),
        endSession: jest.fn().mockResolvedValue(undefined)
    };
}

describe('runMoneyTransaction', () => {
    afterEach(() => jest.restoreAllMocks());

    test('خطأ عابر (TransientTransactionError) مرتين ثم نجاح: يُعيد المحاولة بجلسة جديدة كل مرة وينجح بالنهاية', async () => {
        const sessions = [makeFakeSession(), makeFakeSession(), makeFakeSession()];
        let call = 0;
        jest.spyOn(mongoose, 'startSession').mockImplementation(async () => sessions[call++]);
        jest.spyOn(console, 'error').mockImplementation(() => {});

        let attempts = 0;
        const result = await runMoneyTransaction(async (session) => {
            attempts++;
            if (attempts <= 2) throw transientError();
            return { ok: true, session };
        }, { batchId: 'b1', userId: 'u1', units: 1 });

        expect(attempts).toBe(3);
        expect(result.ok).toBe(true);
        expect(result.session).toBe(sessions[2]);
        // ✅ كل محاولة فاشلة أجهضت معاملتها الخاصة (جلسة منفصلة كل مرة — لا إعادة استخدام
        // txnNumber على نفس الجلسة، بالضبط ما يتفادى NoSuchTransaction الحقيقي بالإنتاج)
        expect(sessions[0].abortTransaction).toHaveBeenCalled();
        expect(sessions[1].abortTransaction).toHaveBeenCalled();
        expect(sessions[2].commitTransaction).toHaveBeenCalled();
        expect(sessions[0].endSession).toHaveBeenCalled();
        expect(sessions[1].endSession).toHaveBeenCalled();
        expect(sessions[2].endSession).toHaveBeenCalled();
    });

    test('خطأ عمل عادي (غير عابر، مثل رصيد غير كافٍ): يُرمى فوراً بلا أي إعادة محاولة', async () => {
        const session = makeFakeSession();
        jest.spyOn(mongoose, 'startSession').mockResolvedValue(session);
        jest.spyOn(console, 'error').mockImplementation(() => {});

        let attempts = 0;
        const businessError = Object.assign(new Error('رصيد غير كافٍ'), { code: 'INSUFFICIENT_FUNDS' });
        await expect(runMoneyTransaction(async () => {
            attempts++;
            throw businessError;
        })).rejects.toBe(businessError);

        expect(attempts).toBe(1);
        expect(session.abortTransaction).toHaveBeenCalled();
        expect(console.error).not.toHaveBeenCalled();
    });

    test('خطأ عابر مستمر حتى حد المحاولات الأقصى: يرمي آخر خطأ، لا يعلّق إلى الأبد', async () => {
        jest.spyOn(mongoose, 'startSession').mockImplementation(async () => makeFakeSession());
        jest.spyOn(console, 'error').mockImplementation(() => {});
        jest.spyOn(global, 'setTimeout').mockImplementation((fn) => { fn(); return 0; });

        await expect(runMoneyTransaction(async () => { throw transientError(); }))
            .rejects.toMatchObject({ code: 251, codeName: 'NoSuchTransaction' });
    });
});
