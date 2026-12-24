import { describe, it, expect } from 'vitest';
import { asLocation, isAmbiguousPath, safeReturnPath, sameSitePath } from './return-path';

describe('return-path', () => {
    it.each(['/a', '/a/b.css?x=1#f', '/caf%C3%A9', '/a%20b', '/a.b-c_d~e'])('isAmbiguousPath(%j) is false', (uri) => {
        expect(isAmbiguousPath(uri)).toBe(false);
    });

    it.each(['/a;b', '/a\\b', '/a%2Fb', '/a%5cb', '/a%3Bb', '/%2e%2e/a', '/a%00', '/a%252f', '/a/../b', '/a//b', '/a\n'])('isAmbiguousPath(%j) is true', (uri) => {
        expect(isAmbiguousPath(uri)).toBe(true);
    });

    it('asLocation percent-encodes everything outside printable ASCII and keeps the rest byte for byte', () => {
        expect(asLocation('/a?b=%20&c=d#e')).toBe('/a?b=%20&c=d#e');
        expect(asLocation('/\u00e9 \ud83d\ude00\ud800')).toBe('/%C3%A9%20%F0%9F%98%80%EF%BF%BD');
    });

    it('safeReturnPath refuses a lone surrogate, sameSitePath replaces it', () => {
        expect(safeReturnPath('/a\ud800')).toBeUndefined();
        expect(safeReturnPath('/a\ud83d\ude00')).toBe('/a\ud83d\ude00');
        expect(sameSitePath('/a\udc00')).toBe('/a\ufffd');
    });
});
