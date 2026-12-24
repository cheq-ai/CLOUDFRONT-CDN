import { describe, it, expect } from 'vitest';
import { stringifyForLog } from './log-redaction';

describe('stringifyForLog', () => {
    it('redacts a CloudFront event: cookie values, credentials, body and tokens', () => {
        const event = { Records: [{ cf: { request: {
            clientIp: '1.2.3.4', method: 'POST', uri: '/login', querystring: 'a=1&cf-turnstile-response=TOKEN&b=2',
            headers: {
                cookie: [{ key: 'Cookie', value: 'sid=S1; theme=dark' }, { key: 'Cookie', value: '_cq_se=T|r' }],
                authorization: [{ key: 'Authorization', value: 'Bearer B' }],
                'proxy-authorization': [{ key: 'Proxy-Authorization', value: 'Basic P' }],
                'x-cheq-challenge': [{ key: 'x-cheq-challenge', value: 'C' }],
                'user-agent': [{ key: 'User-Agent', value: 'Mozilla/5.0' }],
            },
            body: { action: 'read-only', data: 'cGFzcw==', encoding: 'base64', inputTruncated: false },
        } } }] };

        expect(JSON.parse(stringifyForLog(event)).Records[0].cf.request).toEqual({
            clientIp: '1.2.3.4', method: 'POST', uri: '/login', querystring: 'a=1&cf-turnstile-response=[REDACTED]&b=2',
            headers: {
                cookie: [{ key: 'Cookie', value: 'sid=[REDACTED]; theme=[REDACTED]' }, { key: 'Cookie', value: '_cq_se=[REDACTED]' }],
                authorization: [{ key: 'Authorization', value: '[REDACTED]' }],
                'proxy-authorization': [{ key: 'Proxy-Authorization', value: '[REDACTED]' }],
                'x-cheq-challenge': [{ key: 'x-cheq-challenge', value: '[REDACTED]' }],
                'user-agent': [{ key: 'User-Agent', value: 'Mozilla/5.0' }],
            },
            body: { action: 'read-only', data: '[REDACTED] (8 characters)', encoding: 'base64', inputTruncated: false },
        });
    });

    it('redacts an RTI payload: API key, cookie and Authorization header strings, token in the URL', () => {
        const payload = { apiKey: 'K', tagHash: 'h', endUserParams: { requestUrl: 'https://x.test/p?cf-turnstile-response=TOKEN', headers: { cookie: 'sid=S1; a=b=c', authorization: 'Bearer B', accept: '*/*' } } };

        expect(JSON.parse(stringifyForLog(payload))).toEqual({ apiKey: '[REDACTED]', tagHash: 'h', endUserParams: { requestUrl: 'https://x.test/p?cf-turnstile-response=[REDACTED]', headers: { cookie: 'sid=[REDACTED]; a=[REDACTED]', authorization: '[REDACTED]', accept: '*/*' } } });
    });

    it('leaves a "data" field alone when it is not a request body, and does not change its input', () => {
        const value = { data: 'keep', headers: { cookie: [{ key: 'Cookie', value: 'a=1' }] } };
        expect(JSON.parse(stringifyForLog(value)).data).toBe('keep');
        expect(value.headers.cookie[0].value).toBe('a=1');
    });
});
