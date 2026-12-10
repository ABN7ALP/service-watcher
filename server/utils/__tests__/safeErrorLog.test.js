const { maskMongoCredentials, formatSafeError } = require('../safeErrorLog');

describe('safeErrorLog', () => {
    test('maskMongoCredentials يخفي user:pass من رابط mongodb:// و mongodb+srv://', () => {
        expect(maskMongoCredentials('failed to connect to mongodb://admin:S3cr3t@cluster0.example.net/db'))
            .toBe('failed to connect to mongodb://***@cluster0.example.net/db');
        expect(maskMongoCredentials('mongodb+srv://user:pass@cluster0.mongodb.net/db'))
            .toBe('mongodb+srv://***@cluster0.mongodb.net/db');
    });

    test('maskMongoCredentials لا يغيّر نصاً بلا بيانات اعتماد', () => {
        expect(maskMongoCredentials('getaddrinfo ENOTFOUND cluster0.example.net'))
            .toBe('getaddrinfo ENOTFOUND cluster0.example.net');
    });

    test('formatSafeError يطبع name + message المُقنَّع فقط، لا الكائن كاملاً', () => {
        const err = new Error('Invalid connection string "mongodb://admin:S3cr3t@cluster0.example.net/db"');
        err.name = 'MongoParseError';
        const formatted = formatSafeError(err);

        expect(formatted).toBe(
            'MongoParseError: Invalid connection string "mongodb://***@cluster0.example.net/db"'
        );
        expect(formatted).not.toContain('S3cr3t');
    });

    test('formatSafeError يتعامل مع خطأ بلا name صريح', () => {
        expect(formatSafeError({ message: 'connection refused' })).toBe('Error: connection refused');
    });
});
