// cspell:ignore duid pvid
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest';
import { Mode } from '../../core/models/mode.model';
import type { CloudFrontRequestEvent } from 'aws-lambda';

const { mockCallRTI, integrationConfig } = vi.hoisted(() => {
    const mockCallRTI = vi.fn();
    // Mode.BLOCKING = 1. Using the raw value here since imports are not available in vi.hoisted.
    const integrationConfig: Record<string, any> = {
        mode: 1,
        apiKey: 'test-api-key',
        tagHash: 'test-tag-hash',
        debug: false,
        telemetry: false,
        redirectLocation: 'https://www.cheq.ai/',
        ignorePaths: [],
        keepHeadersNames: [],
        challenge: undefined,
        validateChallenge: undefined,
        blockTTCodes: undefined,
        redirectTTCodes: undefined,
        blockingStrategy: undefined,
        challengingStrategy: undefined,
    };
    return { mockCallRTI, integrationConfig };
});

vi.mock('../package.json', () => ({ name: 'test', version: '1.0.0' }));

vi.mock('./config', () => ({ config: integrationConfig }));

// Mock only the network boundary — RTIHttpsService.callRTI.
// RTIHelperService is NOT mocked, so real decision logic runs.
vi.mock('../../core/services/rti-https.service', () => ({
    RTIHttpsService: vi.fn().mockImplementation(function () { return { callRTI: mockCallRTI }; }),
}));

vi.mock('../../core/services/rti-https-logger.service', () => ({
    RTIHttpsLoggerService: vi.fn().mockImplementation(function () {
        return { info: vi.fn().mockResolvedValue(undefined), error: vi.fn().mockResolvedValue(undefined) };
    }),
}));

vi.mock('../../core/helpers/block-page-helpers', () => ({
    generateDefaultBlockPage: vi.fn().mockReturnValue('<html>blocked</html>'),
}));

import { handle, RequestType } from './request-helper';
import type { IntegrationTestAdapter, IntegrationNormalizedResult, IntegrationInvokeOptions } from '../../core/testing/integration-test-adapter.interface';
import { registerSharedIntegrationTests } from '../../core/testing/shared-integration-tests';
import { buildRTIResponse } from '../../core/testing/rti-response.fixture';

function buildEvent(uri = '/page', opts: {
    cookies?: string;
    querystring?: string;
    clientIp?: string;
    method?: string;
    extraHeaders?: Record<string, string>;
} = {}): CloudFrontRequestEvent {
    const headers: Record<string, any> = {
        host: [{ key: 'Host', value: 'example.com' }],
        'user-agent': [{ key: 'User-Agent', value: 'Mozilla/5.0' }],
    };
    if (opts.cookies) headers['cookie'] = [{ key: 'Cookie', value: opts.cookies }];
    if (opts.extraHeaders) {
        for (const [k, v] of Object.entries(opts.extraHeaders)) {
            headers[k.toLowerCase()] = [{ key: k, value: v }];
        }
    }
    return {
        Records: [{
            cf: {
                config: {
                    distributionDomainName: 'xxx.cloudfront.net',
                    distributionId: 'DIST123',
                    eventType: 'origin-request',
                    requestId: 'req-123',
                },
                request: {
                    clientIp: opts.clientIp ?? '1.2.3.4',
                    method: opts.method ?? 'GET',
                    uri,
                    querystring: opts.querystring ?? '',
                    headers,
                },
            },
        }],
    } as CloudFrontRequestEvent;
}

const cloudfrontIntegrationAdapter: IntegrationTestAdapter = {
    name: 'cloudfront',

    async invoke(options: IntegrationInvokeOptions = {}): Promise<IntegrationNormalizedResult> {
        const event = buildEvent(options.path ?? '/page', {
            cookies: options.cookies,
            querystring: options.querystring,
            clientIp: options.ip,
            method: options.method,
            extraHeaders: options.headers,
        });
        const cfRequest = event.Records[0].cf.request;

        const callsBefore = mockCallRTI.mock.calls.length;
        const result = await handle(event, RequestType.ORIGIN_REQUEST);

        // Pass-through: the original cfRequest object was returned
        if (result === cfRequest) {
            const rtiHeader = (cfRequest.headers?.['x-cheq-rti-result'] as any)?.[0]?.value;
            return {
                status: 200,
                headers: rtiHeader ? { 'x-cheq-rti-result': rtiHeader } : {},
                body: '',
                passedThrough: true,
                rtiPayload: mockCallRTI.mock.calls.length > callsBefore
                    ? mockCallRTI.mock.calls[mockCallRTI.mock.calls.length - 1]?.[0]
                    : undefined,
            };
        }

        // Block/redirect: a response object was returned
        const cfResult = result as any;
        const status = parseInt(cfResult.status ?? '200', 10);
        const headers: Record<string, string> = {};
        if (cfResult.headers) {
            for (const [key, values] of Object.entries(cfResult.headers as Record<string, any[]>)) {
                headers[key.toLowerCase()] = values.map((v: any) => v.value).join(', ');
            }
        }
        const rtiPayload = mockCallRTI.mock.calls.length > callsBefore
            ? mockCallRTI.mock.calls[mockCallRTI.mock.calls.length - 1]?.[0]
            : undefined;
        return {
            status,
            headers,
            body: cfResult.body ?? '',
            passedThrough: false,
            rtiPayload,
        };
    },

    setRtiResponse(rtiResponse) {
        mockCallRTI.mockResolvedValue(rtiResponse);
    },

    setRtiError(error) {
        mockCallRTI.mockRejectedValue(error);
    },
};

function setConfig(overrides: any) {
    const defaults: Record<string, any> = {
        mode: Mode.BLOCKING,
        apiKey: 'test-api-key',
        tagHash: 'test-tag-hash',
        debug: false,
        telemetry: false,
        redirectLocation: 'https://www.cheq.ai/',
        ignorePaths: [],
        keepHeadersNames: [],
        challenge: undefined,
        validateChallenge: undefined,
        blockTTCodes: undefined,
        redirectTTCodes: undefined,
        blockingStrategy: undefined,
        challengingStrategy: undefined,
        challengeNewVisitorPaths: undefined,
    };
    for (const [k, v] of Object.entries({ ...defaults, ...overrides })) {
        integrationConfig[k] = v;
    }
}

beforeEach(() => {
    vi.clearAllMocks();
    mockCallRTI.mockResolvedValue(buildRTIResponse());
});

registerSharedIntegrationTests(cloudfrontIntegrationAdapter, setConfig);

describe('challengeNewVisitorPaths', () => {
    const PAGE = '/uk/products/jacket-1';
    const challenge = vi.fn();
    const validateChallenge = vi.fn();
    const send = (path: string, options: IntegrationInvokeOptions = {}) => cloudfrontIntegrationAdapter.invoke({ path, ...options });
    const allowed = (reasons: number[]) => {
        const response = buildRTIResponse();
        return { ...response, cheqDetection: { ...response.cheqDetection, reasons } };
    };

    beforeEach(() => {
        challenge.mockResolvedValue({ status: '403', body: 'challenge' });
        validateChallenge.mockResolvedValue(false);
        setConfig({ challenge, validateChallenge, challengeNewVisitorPaths: ['/products/'] });
    });

    it.each([[PAGE], ['/%70roducts/jacket-1'], ['/PRODUCTS/jacket-1'], ['/products%2fjacket-1'], ['//products/jacket-1'], ['/products/%zz']])('challenges a new visitor on %s', async (path) => {
        expect((await send(path)).status).toBe(403);
        expect(challenge).toHaveBeenCalledTimes(1);
    });

    it.each([['/products/x'], ['//products/x'], ['/a/..%2fproducts/x'], ['/a/../products/x'], ['/products;v=1/x'], ['/%2570roducts/x'], ['/%5cproducts/x'], ['/./products/x']])('an anchored pattern also matches %s', async (path) => {
        setConfig({ challenge, validateChallenge, challengeNewVisitorPaths: ['^/products/'] });
        expect((await send(path)).status).toBe(403);
    });

    it.each([['/static/app;v=2.js'], ['/a//b'], ['/img/https%3A%2F%2Fcdn.example.com%2Fx.jpg'], ['/x/../cart']])('does not challenge an unusual path that is not listed: %s', async (path) => {
        expect((await send(path)).passedThrough).toBe(true);
        expect(challenge).not.toHaveBeenCalled();
    });

    it('lets a visitor with a solved challenge through, with the verdict', async () => {
        validateChallenge.mockResolvedValue(true);
        const result = await send(PAGE);
        expect(result.passedThrough).toBe(true);
        expect(result.headers['x-cheq-rti-result']).toBeDefined();
    });

    it.each([
        ['Google and Bing', [116, 20, 112, 115, 6, -27, -29]],
        ['Google ads crawler', [116, 20, 112, 6, -26, -29]],
        ['Google tools without a crawler name', [20, 112, 6, -27]],
        ['Meta', [117, 112, 115]],
    ])('does not challenge a confirmed crawler: %s', async (_name, reasons) => {
        mockCallRTI.mockResolvedValue(allowed(reasons));
        expect((await send(PAGE)).passedThrough).toBe(true);
    });

    it.each([
        ['only has the name of one', [116, 112, 115]],
        ['has the name of one and a hosting address', [116, 112, 101, 6]],
        ['comes through a Google user-triggered fetcher', [20, 6, -24, -29]],
        ['uses the name Googlebot through such a fetcher', [116, 20, 112, 6, -24, -29]],
        ['has no reasons', []],
    ])('challenges a client that %s', async (_name, reasons) => {
        mockCallRTI.mockResolvedValue(allowed(reasons));
        expect((await send(PAGE)).status).toBe(403);
    });

    it.each([
        ['another page', '/cart', {}, {}],
        ['a CORS preflight', PAGE, { method: 'OPTIONS' }, {}],
        ['a POST to another page', '/cart', { method: 'POST' }, {}],
        ['MONITORING', PAGE, {}, { mode: Mode.MONITORING }],
        ['no list', PAGE, {}, { challengeNewVisitorPaths: undefined }],
        ['an empty list', PAGE, {}, { challengeNewVisitorPaths: [] }],
        ['no challenge configured', PAGE, {}, { challenge: undefined }],
    ])('does nothing for %s', async (_name, path, options, overrides) => {
        setConfig({ challenge, validateChallenge, challengeNewVisitorPaths: ['/products/'], ...overrides });
        expect((await send(path, options)).passedThrough).toBe(true);
        expect(challenge).not.toHaveBeenCalled();
    });

    it.each([['POST'], ['PUT'], ['HEAD']])('challenges a %s to a listed page as well', async (method) => {
        expect((await send(PAGE, { method })).status).toBe(403);
        validateChallenge.mockResolvedValue(true);
        expect((await send(PAGE, { method })).passedThrough).toBe(true);
    });

    it('challenges a suspicious POST to a listed page, which is forwarded elsewhere', async () => {
        const response = buildRTIResponse();
        mockCallRTI.mockResolvedValue({ ...response, decision: { ...response.decision, verdict: 'suspicious' } });
        expect((await send(PAGE, { method: 'POST' })).status).toBe(403);
        expect((await send('/cart', { method: 'POST' })).passedThrough).toBe(true);
    });

    it('still blocks malicious traffic, also with a solved challenge', async () => {
        validateChallenge.mockResolvedValue(true);
        const response = buildRTIResponse();
        mockCallRTI.mockResolvedValue({ ...response, decision: { ...response.decision, verdict: 'malicious' } });
        expect((await send(PAGE)).body).toContain('blocked');
        expect(challenge).not.toHaveBeenCalled();
    });

    it('fails open when the challenge throws or a pattern is not a valid regex', async () => {
        challenge.mockRejectedValue(new Error('x'));
        expect((await send(PAGE)).passedThrough).toBe(true);
        setConfig({ challenge, validateChallenge, challengeNewVisitorPaths: ['('] });
        expect((await send(PAGE)).passedThrough).toBe(true);
    });
});

describe('a solved challenge from an automated browser', () => {
    const challenge = vi.fn();
    const answer = (sessionFound: boolean | null, isAutomated: boolean, verdict = 'suspicious') => {
        const response = buildRTIResponse();
        mockCallRTI.mockResolvedValue({ ...response, decision: { ...response.decision, verdict }, metadata: { ...response.metadata, sessionFound }, cheqDetection: { ...response.cheqDetection, isAutomated } });
        return cloudfrontIntegrationAdapter.invoke({ path: '/products/x', method: 'POST', querystring: 'cheq_challenge=1' });
    };

    beforeEach(() => {
        challenge.mockResolvedValue({ status: '302', headers: { location: [{ key: 'Location', value: '/products/x' }] } });
        setConfig({ challenge, validateChallenge: vi.fn().mockResolvedValue(false), isChallengeAnswer: () => true });
    });
    afterEach(() => { setConfig({ isChallengeAnswer: undefined }); });

    it.each([['suspicious'], ['benign']])('is blocked when the tag ran and RTI calls the browser automated (%s verdict)', async (verdict) => {
        const result = await answer(true, true, verdict);
        expect(result.status).toBe(403);
        expect(result.body).toContain('blocked');
        expect(challenge).not.toHaveBeenCalled();
    });

    it.each([
        ['the browser is not automated', true, false],
        ['no tag session was found', false, true],
        ['the session is unknown', null, true],
    ])('is verified as usual when %s', async (_name, sessionFound, isAutomated) => {
        expect((await answer(sessionFound, isAutomated)).status).toBe(302);
        expect(challenge).toHaveBeenCalledTimes(1);
    });

    it('is verified as usual in MONITORING', async () => {
        setConfig({ challenge, isChallengeAnswer: () => true, mode: Mode.MONITORING });
        expect((await answer(true, true)).status).not.toBe(403);
    });
});

describe('Custom Param 1 on a challenge answer', () => {
    afterEach(() => { setConfig({ isChallengeAnswer: undefined }); });

    it('is captcha_answer for the request that carries a solved challenge', async () => {
        setConfig({ challenge: vi.fn().mockResolvedValue({ status: '302', headers: {} }), isChallengeAnswer: () => true });
        const result = await cloudfrontIntegrationAdapter.invoke({ path: '/products/x', method: 'POST', querystring: 'cheq_challenge=1' });
        expect(result.rtiPayload.customId1).toBe('captcha_answer');
    });

    it.each([
        ['an ordinary request', true, false],
        ['no challenge configured', false, true],
    ])('stays the event type for %s', async (_name, hasChallenge, isAnswer) => {
        setConfig({ challenge: hasChallenge ? vi.fn() : undefined, isChallengeAnswer: () => isAnswer });
        expect((await cloudfrontIntegrationAdapter.invoke({ path: '/products/x' })).rtiPayload.customId1).toBe('page_load');
    });
});

describe('refuseChallengeAnswerReasons', () => {
    const challenge = vi.fn();
    const send = (reasons: number[], isAnswer = true, verdict = 'benign') => {
        const response = buildRTIResponse();
        mockCallRTI.mockResolvedValue({ ...response, decision: { ...response.decision, verdict }, cheqDetection: { ...response.cheqDetection, reasons } });
        setConfig({ challenge, validateChallenge: vi.fn().mockResolvedValue(false), isChallengeAnswer: () => isAnswer, refuseChallengeAnswerReasons: [[-1001], [-1002, -1003], []] });
        return cloudfrontIntegrationAdapter.invoke({ path: '/products/x', method: isAnswer ? 'POST' : 'GET' });
    };

    beforeEach(() => { challenge.mockResolvedValue({ status: '302', headers: {} }); });
    afterEach(() => { setConfig({ isChallengeAnswer: undefined, refuseChallengeAnswerReasons: undefined }); });

    it.each([
        ['a single listed code', [4, -1001]],
        ['all codes of a combination', [-1003, 9001, -1002]],
    ])('refuses an answer with %s', async (_name, reasons) => {
        const result = await send(reasons);
        expect(result.status).toBe(403);
        expect(result.body).toContain('blocked');
        expect(challenge).not.toHaveBeenCalled();
    });

    it.each([
        ['only part of a combination', [-1002, 4]],
        ['other reasons', [1, 3, 9001]],
        ['no reasons (the empty combination matches nothing)', []],
    ])('verifies an answer with %s as usual', async (_name, reasons) => {
        expect((await send(reasons)).status).toBe(302);
        expect(challenge).toHaveBeenCalledTimes(1);
    });

    it('never applies to a request that is not an answer', async () => {
        expect((await send([-1001], false)).passedThrough).toBe(true);
    });

    it('does nothing in MONITORING', async () => {
        setConfig({ mode: Mode.MONITORING });
        const response = buildRTIResponse();
        mockCallRTI.mockResolvedValue({ ...response, cheqDetection: { ...response.cheqDetection, reasons: [-1001] } });
        setConfig({ challenge, isChallengeAnswer: () => true, refuseChallengeAnswerReasons: [[-1001]], mode: Mode.MONITORING });
        expect((await cloudfrontIntegrationAdapter.invoke({ path: '/products/x', method: 'POST' })).status).not.toBe(403);
    });
});
