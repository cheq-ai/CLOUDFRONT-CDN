import { CloudFrontRequestResult, CloudFrontResponseResult } from 'aws-lambda';
import { CloudFrontHeaders, CloudFrontRequest } from 'aws-lambda/common/cloudfront';
import { Config } from '../../core/models/config.interface';
import { RTIResponse } from '../../core/models/rti-response.model';
import { Mode } from '../../core/models/mode.model';
import { createTurnstileChallenge } from './turnstile-challenge-example';
import { CircuitBreakerSettings } from './circuit-breaker';

/**
 * See {@link https://cheq-ai.github.io/cheq-rti-client-core-js/interfaces/Config.html | Config}
 */
export interface CloudfrontConfig extends Config {
    /**
     * Called when the action strategy is `CAPTCHA` (by default for CHALLENGE actions, see `challengingStrategy`)
     * and the visitor has no valid session (see `validateChallenge`).
     * @param request
     * @param response
     * @param addRtiResultHeader sets `x-cheq-rti-result` (the verdict that triggered the challenge) on the
     *   headers you pass it. Optional to use: call it on the responses that should carry the verdict.
     *   The example calls it only on the 302 after a solved challenge.
     * @param deadline when the handler must have answered (epoch ms, see `maxDurationMs`). End network calls before it.
     */
    challenge?: (
        request: CloudFrontRequest,
        response: RTIResponse,
        addRtiResultHeader?: (headers: CloudFrontHeaders) => void,
        deadline?: number,
    ) => Promise<CloudFrontRequestResult | CloudFrontResponseResult>;

    /**
     * Checks whether the visitor already solved the challenge (a valid session). Called only when the RTI
     * action is CAPTCHA and `challenge` is set: a valid session waives the challenge, and the request is
     * forwarded with `x-cheq-rti-result`. It does not skip RTI. ACCESS_DENIED, NOT_FOUND and REDIRECT are never
     * waived; with `blockingStrategy: CAPTCHA`, blocked traffic is waived too.
     * @param request
     * @param isDebug
     */
    validateChallenge?: (request: CloudFrontRequest, isDebug: boolean | undefined) => Promise<boolean>;

    /**
     * Tells the handler that a request carries a solved challenge (for the example: the Turnstile form POST, or a GET
     * with the token). Such a request is always passed to `challenge` for verification, whatever the verdict, and is
     * never forwarded to the origin as a stray form submission.
     * @param request
     */
    isChallengeAnswer?: (request: CloudFrontRequest) => boolean;

    /**
     * Called on every request before RTI is consulted. The example uses it to put the original Referer back on the
     * request that follows a solved challenge (the browser can only send the challenge page, or nothing), so RTI
     * and the origin see where the visitor really came from. May modify `request.headers` in place.
     * @param request
     */
    restoreReferer?: (request: CloudFrontRequest) => void;

    /**
     * Time limit in ms for everything the Lambda waits for in one request: RTI, the challenge verification and the
     * logger share it, each also keeping its own timeout. Default: 4000 on viewer-request (CloudFront stops the Lambda
     * at 5000) and 10000 on origin-request.
     */
    maxDurationMs?: number;

    /**
     * Optional, off by default. Skips RTI for `openMs` after `failureThreshold` failed calls in a row, so an RTI outage
     * does not slow down every request. Requests pass WITHOUT a check while it is open.
     * Example: `{ failureThreshold: 5, openMs: 30000 }`
     */
    circuitBreaker?: CircuitBreakerSettings;

    /**
     * On by default. Sends two extra values that can be used in Defend → Policy Management:
     * - Custom Param 3: the visitor's JA4 (`none` when CloudFront does not provide it, always on viewer-request)
     * - Custom Param 4: `edge_suspicious` when the request headers contradict each other, otherwise `none`
     * They change nothing until a policy uses them. Set to `false` to stop sending them.
     */
    edgeSignals?: boolean;

    /**
     * Off by default. Regex strings (not case-sensitive) of page paths where every new visitor gets the challenge once,
     * even when RTI allows the request, for example `['/products/']`. A solved challenge is remembered for
     * `sessionTtlSeconds`. Crawlers that RTI confirms by IP address are not challenged. Needs `Mode.BLOCKING` and a configured
     * `challenge`. Applies to every method: a POST without a solved challenge gets the challenge page and its data is lost.
     * List only pages that visitors open: never a payment return, a form target or a path that scripts load with fetch().
     */
    challengeNewVisitorPaths?: string[];

    /**
     * Off by default. Combinations of RTI reason codes that identify a browser which must not pass by solving the
     * challenge. A request that carries a solved challenge is answered with 403, and gets no session, when its reasons
     * (`cheqDetection.reasons`) contain every code of one combination, for example `[[-1001], [-1002, -1003]]`: code -1001,
     * or codes -1002 and -1003 together. It applies to the answer only, never to other requests. The codes come from the
     * CHEQ tag, so the tag must run on the challenge page (`tagHtml`). Ask your CHEQ contact for the current list.
     */
    refuseChallengeAnswerReasons?: number[][];

    /**
     * The list of headers to keep in the request that will be sent to RTI. 
     * This is optional and can be used to reduce the size of the request if there are many headers that are not needed. 
     * If not provided (meaning empty array, null or undefined are not allowed), all headers will be kept.
     */
    keepHeadersNames: string[];
}

// Cloudflare Turnstile + CHEQ challenge-session settings (used by the example challenge).
// Until all three secrets are replaced, the CAPTCHA is disabled: challenged traffic is forwarded with x-cheq-rti-result.
const turnstileConfig = {
    siteKey: "REPLACE_ME", // Turnstile dashboard → site key
    secretKey: "REPLACE_ME", // Turnstile dashboard → secret key (sent to Cloudflare siteverify)
    
    sessionSigningSecret: "REPLACE_ME",    // NOT the Turnstile secret. A random string of at least 32 bytes: run `openssl rand -hex 32` (64 hex characters).
    // Example of the format (generate your own, never use this one): "4f8c2a9e61d07b35c9e2f4a18d6b03e7a5c1f9d2e8b47a06c3d5e1f9b2a84c7d"
    
    sessionTtlSeconds: 300, // how long a solved challenge is remembered (5 minutes)
};

// Both callbacks are undefined until the three secrets above are set.
const turnstileChallenge = createTurnstileChallenge(turnstileConfig);

// Example for maintaining developer debug configuration can be found in cheq repo under: cheq-testing-website/src/frontend/pages/cdn/cloudfront/README.md
export const config: CloudfrontConfig = {
    mode: Mode.MONITORING, // Start with MONITORING to observe before enforcing with BLOCKING

    apiKey: "REPLACE_ME", // Replace with your actual API key
    tagHash: "REPLACE_ME", // Replace with your actual Tag Hash
    
    // By default we use ActionStrategy.ACCESS_DENIED but you can set it to REDIRECT or CAPTCHA as well, but make sure to implement the relevant functions and configurations for each strategy
    //blockingStrategy: ActionStrategy.ACCESS_DENIED, 
    
    // By default we use ActionStrategy.CAPTCHA but you can set it to REDIRECT or ACCESS_DENIED as well, but make sure to implement the relevant functions and configurations for each strategy
    //challengingStrategy: ActionStrategy.CAPTCHA

    // The redirect url when decision was made to redirect the traffic
    //redirectLocation: 'https://www.cheq.ai/',

    challenge: turnstileChallenge.challenge,
    validateChallenge: turnstileChallenge.validateChallenge,
    isChallengeAnswer: turnstileChallenge.isChallengeAnswer,
    restoreReferer: turnstileChallenge.restoreReferer,

    // Example for ignored paths
    ignorePaths: [
        // Static assets — no user interaction, no value in RTI evaluation
        '\\.css$', '\\.js$', '\\.mjs$', '\\.map$',
        '\\.png$', '\\.jpg$', '\\.jpeg$', '\\.gif$', '\\.webp$', '\\.svg$', '\\.ico$',
        '\\.woff$', '\\.woff2$', '\\.ttf$', '\\.eot$',
        '\\.mp4$', '\\.webm$', '\\.mp3$',
        '\\.pdf$', '\\.zip$',

        // Well-known browser/crawl requests
        '^/favicon\\.ico$',
        '^/robots\\.txt$',
        '^/sitemap.*\\.xml$',
        '^/ads\\.txt$',

        // Health checks and monitoring (AWS ALB, Route53, uptime services)
        '^/health$',
        '^/healthcheck$',
        '^/ping$',
        '^/status$',

        // Internal / infrastructure paths
        '^/_next/',        // Next.js static files and HMR
        '^/__webpack',     // Webpack HMR
        '^/static/',       // Generic static directory
        '^/assets/',       // Generic assets directory
    ],
        
    timeout: 2000,
    debug: false, // Set to true to enable debug logging, false for production
    telemetry: false,
    logErrors: true, // Set to false to stop sending caught errors to the RTI Logger service (console.error is unaffected)
    keepHeadersNames: [], // Optional: specify headers to keep in the request sent to RTI, otherwise all headers will be kept (in this case, pass empty array)
};
