import { describe, expect, it } from 'vitest';
import { CloudFrontHeaders } from 'aws-lambda/common/cloudfront';
import { findEdgeSignals, getJa4 } from './edge-signals';

const find = (headers: CloudFrontHeaders) => findEdgeSignals(headers, true);
const h = (values: Record<string, string>): CloudFrontHeaders =>
    Object.fromEntries(Object.entries(values).map(([key, value]) => [key, [{ key, value }]]));

const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/160.0.0.0 Safari/537.36';
const SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Safari/605.1.15';
const FIREFOX = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0';
const CHROME_IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/140.0 Mobile/15E148 Safari/604.1';
const CHROME_ACCEPT = 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7';
const PLAIN_ACCEPT = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
const CHROME_JA4 = 't13d1516h2_8daaf6152771_aaaaaaaaaaaa';
const SAFARI_JA4 = 't13d2013h2_a09f3c656075_aaaaaaaaaaaa';
const JA4 = 'cloudfront-viewer-ja4-fingerprint';

describe('findEdgeSignals', () => {
    it.each([
        ['Chrome', { 'user-agent': CHROME, accept: CHROME_ACCEPT, 'sec-fetch-site': 'none', 'sec-ch-ua': '"Chromium";v="160"', [JA4]: CHROME_JA4 }],
        ['Chrome coming from another site', { 'user-agent': CHROME, accept: CHROME_ACCEPT, 'sec-fetch-site': 'cross-site', referer: 'https://www.example.com/' }],
        ['Chrome behind a proxy that changes the TLS fingerprint', { 'user-agent': CHROME, accept: CHROME_ACCEPT, [JA4]: 't13d1611h2_1711a4c0508c_aaaaaaaaaaaa' }],
        ['Safari', { 'user-agent': SAFARI, accept: PLAIN_ACCEPT, 'sec-fetch-site': 'none', [JA4]: SAFARI_JA4 }],
        ['Firefox', { 'user-agent': FIREFOX, accept: PLAIN_ACCEPT, 'sec-fetch-site': 'same-origin', referer: 'https://shop.example.com/' }],
        ['Chrome on iOS', { 'user-agent': CHROME_IOS, accept: PLAIN_ACCEPT, [JA4]: SAFARI_JA4 }],
        ['an app without browser headers', { 'user-agent': 'ShopApp/3.1' }],
        ['no headers at all', {}],
    ])('finds nothing for %s', (_name, headers) => {
        expect(find(h(headers as Record<string, string>))).toEqual([]);
    });

    it('finds a Referer on a request that says it has no source page', () => {
        expect(find(h({ 'user-agent': CHROME, 'sec-fetch-site': 'none', referer: 'https://www.example.com/' }))).toEqual(['referer_without_source']);
    });

    it.each([['Safari', SAFARI], ['Firefox', FIREFOX], ['Chrome on iOS', CHROME_IOS]])('finds Chromium traits under a %s user agent', (_name, ua) => {
        expect(find(h({ 'user-agent': ua, accept: CHROME_ACCEPT }))).toEqual(['chromium_accept']);
        expect(find(h({ 'user-agent': ua, 'sec-ch-ua': '"Chromium";v="160"' }))).toEqual(['chromium_client_hints']);
        expect(find(h({ 'user-agent': ua, [JA4]: CHROME_JA4 }))).toEqual(['chromium_tls']);
    });

    it('looks at Accept only when a page is opened, not on image requests', () => {
        expect(find(h({ 'user-agent': SAFARI, accept: 'image/webp,image/apng,*/*;q=0.8' }))).toEqual([]);
    });

    describe('Chrome Accept without AVIF', () => {
        const OLD_ACCEPT = 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3';
        it.each([
            ['Chrome 123', CHROME.replace('160', '123'), ['outdated_accept']],
            ['Edge 123', `${CHROME.replace('160', '123')} Edg/123.0.0.0`, ['outdated_accept']],
            ['Edge 119, which had no AVIF yet', `${CHROME.replace('160', '119')} Edg/119.0.0.0`, []],
            ['Chrome 80, which had no AVIF yet', CHROME.replace('160', '80'), []],
        ])('%s', (_name, ua, expected) => {
            expect(find(h({ 'user-agent': ua, accept: OLD_ACCEPT }))).toEqual(expected);
        });
    });

    describe('Save-Data', () => {
        const ANDROID = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/160.0.0.0 Mobile Safari/537.36';
        it.each([
            ['desktop Chrome', CHROME, 'on', ['desktop_save_data']],
            ['a made-up desktop platform', CHROME.replace('Windows NT 10.0; Win64; x64', 'SS; Linux x86_64'), 'on', ['desktop_save_data']],
            ['desktop Chrome with another value', CHROME, 'off', []],
            ['Android, which has a data saver', ANDROID, 'on', []],
            ['an app', 'ShopApp/3.1', 'on', []],
        ])('%s', (_name, ua, value, expected) => {
            expect(find(h({ 'user-agent': ua, 'save-data': value }))).toEqual(expected);
        });
    });

    describe('same-site page view without cookies', () => {
        const page = { 'user-agent': CHROME, accept: CHROME_ACCEPT, 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'navigate', referer: 'https://shop.example.com/' };
        it('is marked', () => {
            expect(find(h(page))).toEqual(['same_site_without_cookies']);
        });
        it.each([
            ['with a cookie', { ...page, cookie: '_cq_duid=1' }],
            ['coming from another site', { ...page, 'sec-fetch-site': 'cross-site' }],
            ['a typed address', { ...page, 'sec-fetch-site': 'none', referer: '' }],
            ['a script request', { ...page, 'sec-fetch-mode': 'cors', accept: '*/*' }],
        ])('is not marked %s', (_name, headers) => {
            expect(find(h(headers))).toEqual([]);
        });
        it('is not marked on a form post, such as the answer to the challenge', () => {
            expect(findEdgeSignals(h(page), true, 'POST')).toEqual([]);
            expect(findEdgeSignals(h(page), true, 'HEAD')).toEqual(['same_site_without_cookies']);
        });
        it('is not checked on origin-request, where cookies may have been removed', () => {
            expect(findEdgeSignals(h(page), false)).toEqual([]);
        });
    });

    describe('browser without Brotli', () => {
        const page = { accept: PLAIN_ACCEPT, 'sec-fetch-site': 'none' };
        it.each([['gzip'], ['gzip, deflate']])('finds "%s"', (encoding) => {
            expect(find(h({ ...page, 'user-agent': SAFARI, 'accept-encoding': encoding }))).toEqual(['no_brotli']);
        });
        it.each([['gzip, deflate, br'], ['gzip, deflate, br, zstd'], ['br,gzip']])('accepts "%s"', (encoding) => {
            expect(find(h({ ...page, 'user-agent': SAFARI, 'accept-encoding': encoding }))).toEqual([]);
        });
        it('is not checked on origin-request, where CloudFront rewrites the header', () => {
            expect(findEdgeSignals(h({ ...page, 'user-agent': SAFARI, 'accept-encoding': 'gzip' }), false)).toEqual([]);
        });
        it('is not checked over HTTP, where browsers leave Brotli out', () => {
            expect(find(h({ accept: PLAIN_ACCEPT, 'user-agent': SAFARI, 'accept-encoding': 'gzip, deflate' }))).toEqual([]);
        });
    });

    it.each([
        ['Googlebot', 'Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/160.0.0.0 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)'],
        ['Applebot', `${SAFARI} (Applebot/0.1; +http://www.apple.com/go/applebot)`],
    ])('never marks a declared crawler: %s', (_name, ua) => {
        expect(find(h({ 'user-agent': ua, accept: 'text/html,image/webp,image/apng,*/*;q=0.8', 'accept-encoding': 'gzip', 'sec-fetch-site': 'none', referer: 'https://www.example.com/', 'sec-ch-ua': 'x', [JA4]: CHROME_JA4 }))).toEqual([]);
    });

    it('does not mark the Accept of a Google crawler under a plain Chrome user agent', () => {
        expect(find(h({ 'user-agent': CHROME, accept: 'text/html,application/xhtml+xml,application/signed-exchange;v=b3,application/xml;q=0.9,*/*;q=0.8' }))).toEqual([]);
    });

    it('does not throw on a malformed JA4', () => {
        expect(find(h({ 'user-agent': SAFARI, [JA4]: 'x' }))).toEqual([]);
    });
});

describe('getJa4', () => {
    it('returns the header, or an empty string', () => {
        expect(getJa4(h({ [JA4]: CHROME_JA4 }))).toBe(CHROME_JA4);
        expect(getJa4({})).toBe('');
    });
});
