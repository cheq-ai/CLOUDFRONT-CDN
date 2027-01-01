<!-- cspell:ignore CHEQ cheq Paradome duid pvid referer siteverify healthcheck smarttv -->
<div align="center">
  <img src="https://raw.githubusercontent.com/cheq-ai/rti-cdn-integrations/main/assets/cheq-logo.svg">
</div>

# CHEQ RTI — CloudFront Lambda@Edge Integration

![Integration Version](https://img.shields.io/github/v/release/cheq-ai/rti-cdn-integrations?label=Integration%20Version)
![Lambda Edge Runtime](https://img.shields.io/badge/Lambda%40Edge_Runtime-Node.js_20-44cc11)
![AWS SAM CLI](https://img.shields.io/badge/AWS_SAM_CLI-v1.95.0-44cc11)

---

## Table of Contents

- [Overview](#overview)
- [Architecture](#architecture)
- [Project Structure](#project-structure)
- [Prerequisites](#prerequisites)
- [Quick Start](#quick-start)
- [Configuration Reference](#configuration-reference)
- [Request Processing Flow](#request-processing-flow)
- [Action Decision Logic](#action-decision-logic)
- [SAM Template Resources](#sam-template-resources)
- [Origin Request Policies](#origin-request-policies)
- [Turnstile CAPTCHA Integration](#turnstile-captcha-integration)
- [Build, Test & Deploy](#build-test--deploy)
- [Monitoring & Debugging](#monitoring--debugging)
- [Troubleshooting](#troubleshooting)
- [Core Library Reference](#core-library-reference)
- [Additional Resources](#additional-resources)

---

## Overview

This integration deploys [CHEQ RTI (Real-Time Interception)](https://cheq.ai) as an AWS Lambda@Edge function attached to your CloudFront distribution. Every incoming request is evaluated by the RTI API to detect bots, fraud, and invalid traffic. Based on the verdict, the Lambda can:

- **Allow** — pass the request to your origin unchanged (with an `x-cheq-rti-result` header injected for origin-side visibility)
- **Block** — return HTTP 403 or 404 immediately at the edge
- **Challenge** — present a CAPTCHA/challenge page (e.g. Cloudflare Turnstile)
- **Redirect** — return HTTP 302 to a configured URL

Two deployment models are provided. Choose based on your caching strategy and security requirements:

| Solution | Lambda Trigger | Timeout | Runs on | Headers available | Recommended |
|----------|---------------|---------|---------|-------------------|-------------|
| **Viewer-Request** | Before cache | 5 s hard limit | Every request | All viewer headers automatically | **Yes** — sees every request and all headers, best fit for malicious traffic detection |
| **Origin-Request** | After cache check | 30 s | Cache misses only | Whitelisted via origin request policy (max 10) | Not recommended — misses cached requests and receives a limited header set, reducing detection accuracy |

> **Recommendation:** Use the **Viewer-Request** model. It runs on every request before the cache and has access to all viewer headers (IP, user-agent, accept-language, ...), making it the right trigger point for detecting malicious activity. The Origin-Request model can technically work but is not well-suited — it skips cached traffic entirely and only receives the headers you explicitly whitelist. (CloudFront's TLS / JA3 / JA4 fingerprint headers are the exception: they are only available to the origin-request trigger.)
>
> For a detailed comparison see [docs/LAMBDA-EDGE-COMPARISON.md](docs/LAMBDA-EDGE-COMPARISON.md).

---

## Architecture

### Origin-Request Flow vs Viewer-Request Flow

**Key difference:** Viewer-Request runs *before* the cache on every request and receives all viewer headers automatically. Origin-Request runs *after* the cache check — only on cache misses — and only receives headers you explicitly whitelist in the origin request policy. By default this means cached requests are never inspected by RTI.

You can work around the cache issue by attaching the built-in `CachingDisabled` managed cache policy, which forces every request to be a cache miss. However, this still leaves three significant drawbacks compared to Viewer-Request:

- **Headers** — you're still limited to what the origin request policy whitelists (max ~10 headers). Viewer-Request gets all of them automatically.
- **Latency** — disabling caching defeats CloudFront's main purpose and adds an extra hop (CloudFront → Lambda → Origin) on every request.
- **Cost** — origin-request invocations are billed differently and you lose all caching benefits.

### Origin-Request Flow

```
User Request
     │
     ▼
CloudFront Edge
     │
     ▼
Cache Lookup (you can configure build in caching policy "CachingDisabled" and it will be cache miss every request)
     ├─── Cache HIT ──────────────────────────────────────► Return to User
     │                                                       (RTI never runs)
     │
     └─── Cache MISS
               │
               ▼
     ┌───────────────────────────────────────────────────┐
     │  Lambda@Edge (Origin-Request, 30s timeout)        │
     │                                                   │
     │  1. shouldIgnore? ──► YES ──► pass through        │
     │  2. Call RTI API (also with a challenge session)  │
     │  3. verdict/code/reasons ──► Action               │
     │     CAPTCHA + valid session ──► treated as ALLOW  │
     │         │                                         │
     │  ALLOW  │  Block (403/404)  Challenge  Redirect   │
     │         │      │                │         │       │
     └─────────┼──────┼────────────────┼─────────┼───────┘
               │      │                │         │
               │      └── Response ◄───┘         └── 302
               │          to User
               ▼
     Inject x-cheq-rti-result header
               │
               ▼
          Origin Server
```

### Viewer-Request Flow

```
User Request
     │
     ▼
CloudFront Edge
     │
     ▼
┌─────────────────────────────────────────────────────────┐
│  Lambda@Edge (Viewer-Request, 5s hard limit)             │
│  (same RTI logic as above)                               │
└─────────────────────────────────────────────────────────┘
     │
     ▼
Cache Lookup → Cache HIT / MISS → Origin
```

---

## Project Structure

```
integrations/cloudfront/
│
├── src/
│   ├── config.ts                      # All runtime configuration — edit this before deploying
│   ├── origin-request.ts              # Lambda@Edge entry point for origin-request trigger
│   ├── viewer-request.ts              # Lambda@Edge entry point for viewer-request trigger
│   ├── request-helper.ts              # Shared RTI processing logic (both lambdas call this)
│   ├── return-path.ts                 # Same-site check for every redirect after a challenge
│   ├── circuit-breaker.ts             # Optional: skip RTI for a while after repeated failures
│   ├── log-redaction.ts               # Removes secrets from debug log lines
│   ├── turnstile-challenge-example.ts # Reference CAPTCHA challenge implementation (Cloudflare Turnstile)
│   ├── request-helper.spec.ts         # Unit tests for the handler (+ the shared behavioral suite)
│   ├── request-helper.integration.spec.ts # Shared integration suite with the real decision logic
│   ├── turnstile-challenge-example.spec.ts # Challenge page, siteverify, session signing and validation
│   ├── config.spec.ts                 # The shipped config.ts: defaults and Turnstile wiring
│   └── validate-config.spec.ts        # Sanity-check that config.ts passes validation
│
├── events/
│   ├── origin-request-event.json      # Test event for sam local invoke / direct testing
│   └── viewer-request-event.json      # Test event for viewer-request testing
│
├── docs/
│   └── LAMBDA-EDGE-COMPARISON.md      # Deep-dive: origin-request vs viewer-request
│
├── test-sam-local-origin-request.ts   # Run origin-request handler directly (npx tsx)
├── test-sam-local-viewer-request.ts   # Run viewer-request handler directly (npx tsx)
├── template.yaml                      # AWS SAM template (Lambda functions + IAM + policies)
├── samconfig.toml                     # SAM deployment defaults (stack name, region, etc.)
├── tsconfig.json                      # TypeScript config (type-check only, esbuild bundles)
├── vitest.config.ts                   # Test config (per-file coverage thresholds)
└── package.json                       # npm scripts and dependencies

integrations/core/                     # Shared library (bundled by esbuild at build time)
├── helpers/
│   ├── block-page-helpers.ts          # Generates default HTML block pages (403/404)
│   └── block-page-helpers.spec.ts     # Unit tests for block page generation
├── models/
│   ├── config.interface.ts            # Base Config interface (all options)
│   ├── action.model.ts                # Action enum: ALLOW, CHALLENGE, BLOCK, REDIRECT
│   ├── action-strategy.model.ts       # ActionStrategy enum: ACCESS_DENIED, NOT_FOUND, REDIRECT, CAPTCHA
│   ├── mode.model.ts                  # Mode enum: MONITORING, BLOCKING
│   ├── event-type.model.ts            # EventType enum: PAGE_LOAD, PURCHASE, SEARCH, etc.
│   ├── headers-map.model.ts           # Type for the flattened header name→value map
│   ├── route-to-event-type.model.ts   # RouteToEventType model (path + method → EventType mapping)
│   ├── rti-logger.interface.ts        # IRTILogger interface
│   ├── rti-params.model.ts            # RTI params model
│   ├── rti-request.model.ts           # RTI API request payload interface
│   ├── rti-response.model.ts          # RTI API response interface (decision, classification, etc.)
│   └── rti-service.interface.ts       # IRTIService interface
├── services/
│   ├── https-client.ts                # node:http/https keep-alive POST client with retry (used by the https services)
│   ├── https-client.spec.ts           # Unit tests for the https client
│   ├── rti-service.base.ts            # Shared request flow for the RTI callers (config, status check, JSON parse, errors)
│   ├── rti-service.base.spec.ts       # Unit tests for the shared RTI flow
│   ├── rti-https.service.ts           # node:http/https RTI caller (used by CloudFront)
│   ├── rti-https.service.spec.ts      # Unit tests for the https RTI caller
│   ├── rti.service.ts                 # fetch-based RTI caller (used by other CDNs)
│   ├── rti.service.spec.ts            # Unit tests for RTI service
│   ├── rti-helper.service.ts          # Action/strategy decision logic
│   ├── rti-helper.service.spec.ts     # Unit tests for helper service
│   ├── rti-logger.service.base.ts     # Shared payload and error handling for the RTI loggers
│   ├── rti-logger.service.base.spec.ts # Unit tests for the shared logger logic
│   ├── rti-https-logger.service.ts    # node:http/https logger with a timeout (used by CloudFront)
│   ├── rti-https-logger.service.spec.ts # Unit tests for the https logger
│   ├── rti-logger.service.ts          # fetch-based logger (used by other CDNs)
│   └── rti-logger.service.spec.ts     # Unit tests for logger service
├── testing/                           # Shared test suites and adapters, run by every CDN integration
│   ├── shared-unit-tests.ts           # Behavioral suite (mocked decisions)
│   ├── shared-integration-tests.ts    # Integration suite (real RTIHelperService)
│   ├── test-adapter.interface.ts      # Adapter contract for the behavioral suite
│   ├── integration-test-adapter.interface.ts # Adapter contract for the integration suite
│   └── rti-response.fixture.ts        # buildRTIResponse() test factory
├── tsconfig.json                      # TypeScript config for core library
└── package.json                       # Core library package (private, devDeps only)
```

---

## Prerequisites

| Requirement | Version | Notes |
|------------|---------|-------|
| [AWS SAM CLI](https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/install-sam-cli.html) | v1.95+ | Used to build and deploy |
| Node.js | 20.x | Matches Lambda runtime |
| AWS account | — | Deployed to **us-east-1** (Lambda@Edge requirement) |
| CloudFront distribution | — | Existing or create new during setup |
| CHEQ Paradome API key | — | From **Defend → Settings → Integration -> API Integration** in the Paradome platform |
| CHEQ Paradome Tag hash | — | From **Account Settings → Tags** in the Paradome platform |

---

## Quick Start

### 1. Install dependencies

```bash
cd integrations/cloudfront
npm install
```

### 2. Configure

Open [`src/config.ts`](src/config.ts) and set your credentials:

```typescript
export const config: CloudfrontConfig = {
     apiKey: 'YOUR_API_KEY',       // From Paradome → Defend → Settings → Integration → API Integration
     tagHash: 'YOUR_TAG_HASH',     // From Paradome → Account Settings → Tags
     mode: Mode.MONITORING,         // Start with MONITORING to observe, switch to BLOCKING to enforce
     // redirectLocation: 'https://example.com/blocked', // only together with redirectReasons (config validation fails otherwise); default https://www.cheq.ai/
     ignorePaths: undefined, // Set the paths that should be skip the RTI logic, for example: ['/images', '/api/test', '\\.css$', '\\.js$']
     telemetry: false, // Relevant when need/want to monitor telemetry
     timeout: 2000, // RTI call timeout in ms (2000 is also the default). Lower values make cold starts time out, see Memory, CPU and Cold Starts
     debug: false, // Set to true to enable debug logging, false for production
     keepHeadersNames: [], // Optional: specify headers to keep in the request sent to the RTI, otherwise all headers will be kept
     // ... rest of config
};
```

### 3. Verify config

```bash
npm test   # runs TypeScript type-check + Vitest unit tests
```

### 4. Build

Perform build after any change you want to deploy 

```bash
sam build
```

### 5. Test locally (optional)

```bash
# Direct TypeScript execution (fastest, no Docker required)
npx tsx test-sam-local-origin-request.ts
npx tsx test-sam-local-viewer-request.ts

# SAM local invocation (requires Docker)
sam local invoke OriginRequest -e events/origin-request-event.json
sam local invoke ViewerRequest -e events/viewer-request-event.json
```

### 6. Deploy

Deploy after any change to the code or SAM template (always run `sam build` first).

```bash
# Standard deploy (creates a new IAM role automatically)
sam deploy --region us-east-1

# Deploy using an existing IAM role instead of creating one (replace 123456789012 with your account id)
sam deploy --region us-east-1 --parameter-overrides ExistingRoleArn=arn:aws:iam::123456789012:role/your-role-name
```

> **DeletionPolicy:** By default, both `OriginRequest` and `ViewerRequest` Lambda functions are deleted when the stack is deleted (`DeletionPolicy` is commented out on both). To retain a function after stack deletion — preserving it and all its published versions — uncomment `#DeletionPolicy: Retain` on the relevant function in [`template.yaml`](template.yaml) before deploying.

### 7. Attach to CloudFront

After deployment, SAM outputs the Lambda version ARNs and origin request policy names:

| Output | What it is | When to use |
|--------|-----------|-------------|
| `ViewerRequestVersionARN` | Version ARN for the viewer-request Lambda | **Recommended.** Attach as the `viewer-request` Lambda@Edge trigger. Runs before the cache on every request with all viewer headers. |
| `OriginRequestVersionARN` | Version ARN for the origin-request Lambda | Attach as the `origin-request` Lambda@Edge trigger. Only runs on cache misses. The Viewer Request is the recommended approach but this one is also an option to use in specific cases  |
| `OriginRequestPolicy` | Origin request policy (with host header) | Use with the **origin-request** trigger when your origin supports the CloudFront distribution hostname. Forwards RTI-relevant headers + host. |
| `OriginRequestPolicyNoHost` | Origin request policy (no host header) | Use with the **origin-request** trigger when your origin expects its own hostname and cannot resolve the CloudFront distribution hostname (e.g. S3 REST endpoints). |
| `OriginRequestPolicyTrustedIP` *(conditional)* | Same as `OriginRequestPolicy` + the custom header specified by `TrustedIPHeader` | Only created when `TrustedIPHeader` parameter is set during deployment. The exact use case for TrustedIPHeader is unclear — carried over from the old repo without documentation. |
| `OriginRequestPolicyNoHostTrustedIP` *(conditional)* | Same as `OriginRequestPolicyNoHost` + the custom header specified by `TrustedIPHeader` | Only created when `TrustedIPHeader` parameter is set during deployment. The exact use case for TrustedIPHeader is unclear — carried over from the old repo without documentation. |

> **Note:** Origin request policies are only relevant for the **origin-request** trigger. The viewer-request trigger always receives all viewer headers automatically — no origin request policy is needed. You can use those policies but probably you like to control them yourself for your origin.

In your CloudFront distribution → **Behaviors** → **Edit**:
- Set **Lambda function associations** → add the `ViewerRequestVersionARN` as the `viewer-request` trigger (recommended), or `OriginRequestVersionARN` as the `origin-request` trigger, and tick **Include body** (`IncludeBody: true`): the Turnstile answer is POSTed, and without the body the Lambda cannot read the token (it then falls back to a GET form and logs an error)
- If using origin-request: set **Origin request policy** to the policy name that matches your origin type (see table above)

---

## Configuration Reference

All configuration lives in [`src/config.ts`](src/config.ts) as a single exported `config` object.

### Required Fields

| Field | Type | Description |
|-------|------|-------------|
| `apiKey` | `string` | Your CHEQ API key. Available in Paradome Console (See Prerequisites section). |
| `tagHash` | `string` | Your tag hash. Available in Paradome Console (See Prerequisites section) |
| `mode` | `Mode` | `Mode.MONITORING` = observe only (no blocking). `Mode.BLOCKING` = enforce actions. Start with MONITORING to validate traffic patterns before enforcing. |


### Edge signals (Custom Param 3 and 4)

Scraping services often send headers that do not fit the browser they claim to be. The Lambda compares them and sends two
values with every RTI request. **They change nothing by themselves:** a policy in **Defend → Policy Management** decides.

| Policy field | Value |
|---|---|
| Custom Param 3 | The visitor's JA4, or `none`. CloudFront provides the JA4 on **origin-request** only |
| Custom Param 4 | `edge_suspicious` when a check matched, otherwise `none` |

What is compared: a `Referer` on a request that says it has no source page (`sec-fetch-site: none`), and Chromium-only
`Accept` types, client hints or TLS fingerprint under a Firefox or Safari user agent, an `Accept` header that the claimed
Chrome version no longer sends, a browser without Brotli support, a data saver header (`save-data`) from a desktop
browser, and a page opened from the same site without any cookie. Crawlers that identify themselves in the user agent,
such as Googlebot, are never marked. A missing header never counts, so on origin-request only the headers in the origin
request policy are used; the shipped policies do not include `sec-fetch-site` or `sec-ch-ua`, and Brotli and
cookies are checked on viewer-request only.

To use it, add a policy *Custom Param 4 equals `edge_suspicious`* with the result **Suspicious** (a CAPTCHA by default). Do
not block on it: a few real visitors also match. Set `edgeSignals: false` to stop sending both values.

### Challenge for new visitors

Scraping services repeat a request from many IP addresses until one is allowed. `challengeNewVisitorPaths` makes that much
less useful: on the pages you list, every new visitor gets the challenge once, also when RTI allows the request.

```typescript
challengeNewVisitorPaths: ['/products/'],   // regex strings, not case-sensitive
```

- Off by default. It needs `Mode.BLOCKING` and a configured `challenge`. RTI still checks every request, and blocked traffic
  stays blocked.
- **Real visitors see it too,** for a moment or with a click, depending on the Turnstile widget mode. A solved challenge is
  remembered for `sessionTtlSeconds` (300 by default). Visitors without cookies or JavaScript cannot pass.
- **Keep `sessionTtlSeconds` short, 300 to 900.** Until it expires, one solved challenge opens every listed page for that
  visitor. A tool that does solve the challenge gets that time too.
- **Limit requests per IP address on these pages,** for example with an AWS WAF rate-based rule. With `bindSessionToIp` a
  solved challenge is tied to one address, so the limit caps what a single solved challenge is worth.
- **Keep malicious traffic on a block** (`blockingStrategy: ACCESS_DENIED`, the default). With `blockingStrategy: CAPTCHA`
  a solved challenge also lets traffic through that RTI calls malicious.
- **SEO:** crawlers that RTI confirms by their IP address and your policies allow are not challenged and get the normal page:
  Google (Search, Ads, Shopping, Search Console tests), Bing and Meta (Facebook, Instagram and WhatsApp previews). A client
  that only uses such a name is challenged, and so is a request that comes through one of Google's user-triggered tools
  (page translation, PageSpeed Insights). Other crawlers and link previews, for example Pinterest and X, get the challenge
  page (HTTP 403), and a search engine removes a page that answers 403. After you turn it on, test a listed page with
  *URL inspection* in Search Console.
- **Every method is checked on these pages,** because an origin that answers a POST with the page would otherwise give it to
  anyone who asks that way. A POST from a visitor without a solved challenge gets the challenge page and its data is lost,
  so never list a payment return or a form target. Everywhere else a POST is still forwarded with `x-cheq-rti-result`.
- **The same data on another URL is not covered.** If a JSON or API route returns what the page shows (with Next.js,
  `/_next/data/…/products/x.json`), it must not be in `ignorePaths`; the shipped list ignores all of `/_next/`. Narrow it to
  `'^/_next/static/'`, and add the route to this list if your site loads the page again when the route answers 403
  (Next.js does).
- Monitoring tools and other clients that you allow by IP **are** challenged: leave their pages out of the list.
- List only pages that visitors open. A path that your scripts load with `fetch()` would get the challenge page instead of
  data.
- On origin-request, pages that CloudFront answers from its cache never reach the Lambda. Use viewer-request.
- **Use it with `bindSessionToIp: true`** (in `turnstileConfig`). Otherwise one solved challenge, copied with its
  User-Agent, opens the listed pages from any number of IP addresses until it expires.
- A service that runs a real browser and solves challenges can still get through, one address at a time and for as long
  as `sessionTtlSeconds`.

Try it on staging first, then on a few pages in production, and compare conversion before you extend it.

### Custom Param 1 on a challenge answer

Custom Param 1 carries the event type (`page_load`, …). On the request that carries a solved challenge it is
`captcha_answer` instead, so these requests can be selected in reports and in **Defend → Policy Management**.

A solved challenge is refused (HTTP 403) when a tag session was found for the visitor and RTI identifies the browser as
automated (`cheqDetection.isAutomated`), whatever verdict a policy assigned: a tool that solves the challenge does not get
a session for it. This needs the CHEQ tag on your pages or on the challenge page (`tagHtml`).

`refuseChallengeAnswerReasons` (off by default) adds your own conditions: combinations of RTI reason codes that identify a
browser which must not pass by solving the challenge. The answer is refused when its reasons contain every code of one
combination:

```typescript
refuseChallengeAnswerReasons: [[-1001], [-1002, -1003]],   // code -1001, or codes -1002 and -1003 together
```

It is checked on the answer only, so it never affects a visitor who is not at the challenge. The codes in the example are
placeholders: ask your CHEQ contact for the current list, and review it from time to time, because the tools change.

### Action Routing

These determine which traffic classification triggers which action. All fields accept arrays of numeric codes from the RTI response.
The preferable way is to do it via **Defend → Policy Management** where most of the options are available and not require redeploying the lambda

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `blockTTCodes` | `number[]` | `undefined` | Threat-type classification codes that trigger a BLOCK action. Maps to `rtiResponse.classification.code`. |
| `blockReasons` | `number[]` | `undefined` | Reason codes that trigger BLOCK. Maps to `rtiResponse.cheqDetection.reasons`. |
| `challengeTTCodes` | `number[]` | `undefined` | Threat-type codes that trigger a CHALLENGE action. |
| `challengeReasons` | `number[]` | `undefined` | Reason codes that trigger CHALLENGE. |
| `redirectTTCodes` | `number[]` | `undefined` | Threat-type codes that trigger a REDIRECT action. |
| `redirectReasons` | `number[]` | `undefined` | Reason codes that trigger REDIRECT. **Must** be paired with `redirectLocation`. |
| `redirectLocation` | `string` | `'https://www.cheq.ai/'` | URL to redirect to when a REDIRECT action is triggered. Must be set together with `redirectReasons`: config validation fails if only one of the two is set. Without it, a REDIRECT goes to `https://www.cheq.ai/`. |

**Evaluation priority (first match wins, only in `Mode.BLOCKING`):**

1. **BLOCK** — if `verdict === 'malicious'` OR `classification.code` is in `blockTTCodes` OR any of `cheqDetection.reasons` is in `blockReasons`
2. **CHALLENGE** — else if `verdict === 'suspicious'` OR `classification.code` is in `challengeTTCodes` OR any reason is in `challengeReasons`
3. **REDIRECT** — else if `classification.code` is in `redirectTTCodes` OR any reason is in `redirectReasons`
4. **ALLOW** — if none of the above match, or if `mode === Mode.MONITORING`

Within each tier, `verdict` is checked first, then `TTCodes`, then `reasons`. BLOCK always takes precedence over CHALLENGE, which always takes precedence over REDIRECT — there is no way for a REDIRECT rule to fire if a BLOCK or CHALLENGE condition also matches.

### Action Strategies

These control *how* a BLOCK or CHALLENGE is executed.

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `blockingStrategy` | `ActionStrategy` | `ActionStrategy.ACCESS_DENIED` | How to respond to a BLOCK decision. `ACCESS_DENIED` = HTTP 403. `NOT_FOUND` = HTTP 404. `REDIRECT` = HTTP 302 to `redirectLocation`. `CAPTCHA` = invoke the `challenge` function. |
| `challengingStrategy` | `ActionStrategy` | `ActionStrategy.CAPTCHA` | How to respond to a CHALLENGE decision. Same options as `blockingStrategy`. |

### Path Filtering

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `ignorePaths` | `string[]` | `undefined` | Array of regex pattern strings. Paths matching any pattern are passed through without RTI evaluation. Example: `['example1', '\\.css$', '\\.js$', '\\.png$', '^/health']`. Note: patterns are strings, not regex literals — do not wrap in `/` delimiters. **Ignored paths are not checked at all**, see [Ignored paths are unchecked paths](#ignored-paths-are-unchecked-paths). |
| `routeToEventType` | `RouteToEventType[]` | `undefined` | Maps URL path + HTTP method patterns to CHEQ event types (e.g. PAGE_LOAD, PURCHASE, SEARCH). Used for analytics segmentation in the RTI payload. |

**`RouteToEventType` structure:**
This one seems less important for rti v4 and kept in case it will be needed.

```typescript
{
  path: string,        // regex string matched against the request pathname
  method: string,      // regex string matched against the HTTP method (e.g. 'POST|PUT')
  event_type: EventType
}
```

### Challenge Functions (CloudFront-specific)

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `challenge` | `(request: CloudFrontRequest, response: RTIResponse, addRtiResultHeader?: (headers: CloudFrontHeaders) => void) => Promise<CloudFrontRequestResult \| CloudFrontResponseResult>` | `undefined` | Called when action strategy is `CAPTCHA` (and the visitor has no valid session). Receives the full CloudFront request and RTI response. Must return a CloudFront response (e.g. challenge page) or the request (pass-through). `addRtiResultHeader` sets `x-cheq-rti-result` on the headers you pass it; call it on the responses that should carry the verdict (the example does so only on the 302 after a solved challenge). See `turnstile-challenge-example.ts` for a reference implementation. |
| `validateChallenge` | `(request: CloudFrontRequest, isDebug?: boolean) => Promise<boolean>` | `undefined` | Called only when the RTI action strategy is `CAPTCHA` and `challenge` is set. Return `true` when the visitor already solved the challenge (e.g. a valid session cookie): the challenge is waived and the request is forwarded with `x-cheq-rti-result` carrying the real verdict. It does **not** skip RTI: every request still gets a verdict. Only the `CAPTCHA` strategy is waived: `ACCESS_DENIED`, `NOT_FOUND` and `REDIRECT` are always enforced. If you set `blockingStrategy: CAPTCHA`, a valid session also waives blocked (malicious) traffic. If it throws, the request is passed through without the header (fail-open). |
| `isChallengeAnswer` | `(request: CloudFrontRequest) => boolean` | `undefined` | Tells the handler that a request carries a solved challenge (the example: a POST marked `?cheq_challenge=1`, or a GET with that marker and a non-empty token). Such a request is always passed to `challenge`, whatever the verdict (never in MONITORING, where it is sent back to its page by a 302; and if `challenge` throws, the answer fails open by that same 302, never by forwarding the form) — with ALLOW it must not reach the origin as a stray form submission, and it is verified although other POSTs are never challenged. Block, 404 and redirect still win. |
| `keepHeadersNames` | `string[]` | — | **Required** (pass `[]` to send all headers). When non-empty, only these header names are sent to RTI, on both triggers. Useful for reducing payload size when only certain headers are relevant. On origin-request, the origin request policy also limits which headers exist in the first place. |

### Network & Endpoints

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `timeout` | `number` | `2000` | RTI API request timeout in milliseconds. The viewer-request Lambda has a 5-second hard limit — keep this well below 5000 for viewer-request deployments. Values around 150ms are too low for cold starts; see [Memory, CPU and Cold Starts](#memory-cpu-and-cold-starts) before choosing a value. |
| `maxDurationMs` | `number` | `4000` viewer-request, `10000` origin-request | One time limit shared by everything the Lambda waits for in a request (RTI, challenge verification, logger). Each call also keeps its own timeout. Keep it below 5000 on viewer-request, where CloudFront stops the Lambda. |
| `circuitBreaker` | `{ failureThreshold: number, openMs: number }` | `undefined` (off) | Skips RTI for `openMs` after `failureThreshold` failed calls in a row, so an RTI outage does not slow down every request. **Requests pass without a check while it is open**, without `x-cheq-rti-result`. Each Lambda container counts on its own. Example: `{ failureThreshold: 5, openMs: 30000 }`. |
| `edgeSignals` | `boolean` | `true` | Sends the visitor's JA4 as Custom Param 3 and `edge_suspicious` as Custom Param 4 when the request headers contradict each other. See [Edge signals](#edge-signals-custom-param-3-and-4). |
| `refuseChallengeAnswerReasons` | `number[][]` | `undefined` | Combinations of RTI reason codes; a solved challenge whose reasons contain one whole combination is refused. See [Custom Param 1 on a challenge answer](#custom-param-1-on-a-challenge-answer). |
| `challengeNewVisitorPaths` | `string[]` | `undefined` | Page paths (regex strings) where every new visitor gets the challenge once. See [Challenge for new visitors](#challenge-for-new-visitors). |
| `rtiServiceURI` | `string` | `'https://rti-global.cheqzone.com/defend/4.1/traffic'` | Override the RTI service endpoint. Leave `undefined` for production. Set to a dev/staging URL for testing. |
| `rtiLoggerURI` | `string` | `'https://rtilogger.production.cheq-platform.com'` | Override the RTI logger endpoint. Leave `undefined` for production. |

### Ignored paths are unchecked paths

A request whose path matches `ignorePaths` goes to the origin without an RTI call and without `x-cheq-rti-result`,
whatever its method. The shipped list covers static file extensions, health checks and asset folders. Keep in mind:

- **Only the path decides.** If your origin answers `/account/login/x.css` or `/index.php/x.js` with the page itself
  (catch-all routes, PHP path info, single-page application fallbacks), an extension pattern lets a client skip the
  check for that page by adding the suffix. In that case remove the extension patterns and ignore only folders that
  contain nothing but files, for example `^/static/`, or better, serve static files from their own CloudFront
  behaviour without the Lambda.
- **Paths that a server may read differently are never ignored.** A path with `;`, a backslash, `..`, `//`, a control
  character or an encoded slash, backslash, semicolon, dot, NUL or percent sign (`%2f`, `%5c`, `%3b`, `%2e`, `%00`,
  `%25`) is always checked, so `/account/login;x.css` and `/static/..%2fcheckout` do not match the list. A URL with
  `;jsessionid=` is therefore checked even when it is a static file.
- **Anchor your own patterns** (`^/health$`, not `health`): an unanchored pattern matches anywhere in the path.

### Debug & Observability

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `debug` | `boolean` | `false` | Enables verbose `console.log` output: full CloudFront event, RTI request payload, RTI response, determined action, and action strategy. These appear in CloudWatch Logs. Cookie values, `Authorization` headers, the request body, Turnstile tokens and the API key are replaced by `[REDACTED]`; URLs, IP addresses, cookie names and all other headers are logged. **Disable in production.** |
| `telemetry` | `boolean` | — | Required. When `true`, sends RTI request duration (`rti_duration: {ms}`) to the logger endpoint after each RTI call. The handler waits for it (up to 1,000ms), so keep it `false` unless you are measuring. See [Telemetry](#telemetry). |
| `logErrors` | `boolean` | `true` | When `true`, errors caught while handling a request (including challenge errors) are sent to the logger endpoint. Set to `false` to stop sending them; they are still written to `console.error` (CloudWatch Logs). The handler waits at most 250ms for this call, so during an outage some of these copies can be lost; CloudWatch has all of them. |

### Complete Config Example

```typescript
// Replaces the `turnstile` block and the `config` object in src/config.ts. All imports are shown for
// completeness: src/config.ts already has Mode and createTurnstileChallenge, so add only ActionStrategy and EventType.
import { Mode } from '../../core/models/mode.model';
import { ActionStrategy } from '../../core/models/action-strategy.model';
import { EventType } from '../../core/models/event-type.model';
import { createTurnstileChallenge } from './turnstile-challenge-example';

const turnstile = {
  siteKey: "REPLACE_ME",
  secretKey: "REPLACE_ME",
  sessionSigningSecret: "REPLACE_ME", // NOT the Turnstile secret: `openssl rand -hex 32`
  sessionTtlSeconds: 300,
};
const turnstileChallenge = createTurnstileChallenge(turnstile); // both undefined until configured

export const config: CloudfrontConfig = {
  // --- Required ---
  apiKey: 'YOUR_API_KEY',
  tagHash: 'YOUR_TAG_HASH',
  mode: Mode.BLOCKING,
  telemetry: false, // true adds a logger call (up to 1s) to every request, see Telemetry

  // --- Action routing ---
  // Block traffic classified with threat type code 15 (known bot)
  blockTTCodes: [15],
  // Block traffic that triggered reason code 9005
  blockReasons: [9005],
  // Challenge suspicious traffic (code 14)
  challengeTTCodes: [14],
  // Redirect specific reason codes to a landing page
  redirectReasons: [100],
  redirectLocation: 'https://your-domain.com/blocked',

  // --- Strategies ---
  blockingStrategy: ActionStrategy.ACCESS_DENIED,    // 403
  challengingStrategy: ActionStrategy.CAPTCHA,        // invoke challenge function

  // --- Path filtering ---
  // Skip RTI for static assets, bots/crawlers, monitoring, and known-safe internal paths.
  // Each entry is a regex string matched against the request pathname (not the full URL).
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

  // Map checkout to a PURCHASE event type for analytics
  routeToEventType: [
    { path: '^/checkout', method: 'POST', event_type: EventType.PURCHASE },
    { path: '^/search', method: 'GET', event_type: EventType.SEARCH },
  ],

  // --- Challenge (CAPTCHA) ---
  challenge: turnstileChallenge.challenge,
  validateChallenge: turnstileChallenge.validateChallenge,

  // --- Origin-request header filtering ---
  // [] or undefined = forward all available headers to RTI (recommended)
  // Explicit list = forward only these headers (reduces payload size, use when you want fine-grained control)
  keepHeadersNames: [],
  // keepHeadersNames: [
  //   // Standard viewer request headers (forwarded by all policies)
  //   'user-agent',
  //   'accept',
  //   'accept-language',
  //   'referer',
  //   'host',                               // not included in NoHost policies
  //   // IP identification
  //   'x-forwarded-for',
  //   'true-client-ip',
  //   // CloudFront TLS + fingerprint headers (forwarded by all policies)
  //   'cloudfront-viewer-tls',
  //   'cloudfront-viewer-ja3-fingerprint',
  //   'cloudfront-viewer-ja4-fingerprint',
  //   // CloudFront geo + device headers (only forwarded with OriginRequestPolicyAllHeadersAllowed)
  //   'cloudfront-viewer-country',
  //   'cloudfront-viewer-city',
  //   'cloudfront-is-mobile-viewer',
  //   'cloudfront-is-tablet-viewer',
  //   'cloudfront-is-smarttv-viewer',
  //   'cloudfront-viewer-header-order',
  //   'cloudfront-viewer-header-count',
  // ],

  // --- Network ---
  timeout: 2000, // lower values make cold starts time out, see Memory, CPU and Cold Starts
  // rtiServiceURI: undefined,  // uses production default
  // rtiLoggerURI: undefined,   // uses production default

  // --- Debug ---
  debug: false,
};
```

---

## Request Processing Flow

The full RTI flow is implemented in [`src/request-helper.ts`](src/request-helper.ts). Both `origin-request.ts` and `viewer-request.ts` are thin wrappers that call this shared helper with a `RequestType` enum value.

### Step-by-step

```
CloudFront Event
       │
       ▼
┌─────────────────────────────────────────────────────────────────┐
│ 1. DEBUG LOGGING                                                 │
│    If config.debug: log event (secrets redacted) + type label    │
└─────────────────────────────────────────────────────────────────┘
       │
       ▼
┌─────────────────────────────────────────────────────────────────┐
│ 2. IGNORE PATH CHECK                                             │
│    shouldIgnore(requestURL.pathname)                             │
│    Match against config.ignorePaths (regex strings)             │
│    YES → return cfRequest unchanged (pass-through, no RTI call)  │
└─────────────────────────────────────────────────────────────────┘
       │
       ▼
┌─────────────────────────────────────────────────────────────────┐
│ 3. BUILD RTI PAYLOAD                                             │
│    - URL: constructed from host header + uri + querystring       │
│    - Headers: all headers, or filtered by keepHeadersNames       │
│    - Cookies: _cq_duid, _cq_pvid extracted (v4.0+);              │
│              _cq_s extracted (v4.1+, sent as sCookie)            │
│    - JA3/JA4: from cloudfront-viewer-ja3/ja4-fingerprint headers │
│    - Event type: from routeToEventType mapping or PAGE_LOAD      │
│    - Channel: "cloudfront-cdn-integration"                       │
└─────────────────────────────────────────────────────────────────┘
       │
       ▼
┌─────────────────────────────────────────────────────────────────┐
│ 4. CALL RTI API                                                  │
│    POST to config.rtiServiceURI (timeout: config.timeout ms)    │
│    On HTTP >= 400: throw Error (caught below → fail-open)       │
│    On network error: throw Error (caught below → fail-open)     │
└─────────────────────────────────────────────────────────────────┘
       │
       ▼
┌─────────────────────────────────────────────────────────────────┐
│ 5. TELEMETRY                                                     │
│    If config.telemetry: log "rti_duration: {ms}" via logger     │
└─────────────────────────────────────────────────────────────────┘
       │
       ▼
┌─────────────────────────────────────────────────────────────────┐
│ 6. DETERMINE ACTION                                              │
│    getAction(rtiResponse) → ALLOW | BLOCK | CHALLENGE | REDIRECT │
│    In MONITORING mode: always returns ALLOW                      │
└─────────────────────────────────────────────────────────────────┘
       │
       ├─── ALLOW ──────────────────────────────────────────────────►
       │                  Inject x-cheq-rti-result header
       │                  Return cfRequest to origin
       │
       └─── BLOCK / CHALLENGE / REDIRECT
                    │
                    ▼
         getActionStrategy(action)
                    │
            ┌───────┼────────────────┬────────────────┐
            │       │                │                │
      ACCESS_DENIED  NOT_FOUND    REDIRECT          CAPTCHA
       HTTP 403      HTTP 404     HTTP 302       no config.challenge → as ALLOW
       block page    block page   Location hdr   validateChallenge(req) true
                                                   → as ALLOW (header, real verdict)
                                                 else config.challenge(req, resp)
                                                   → challenge page / cookie redirect
                                                 On error: fail-open (no header)

┌─────────────────────────────────────────────────────────────────┐
│ ERROR HANDLING (outer try/catch)                                 │
│ Any exception → console.error (+ logger unless logErrors: false) │
│                → return cfRequest                                │
│ FAIL-OPEN: on any error, traffic is allowed through              │
└─────────────────────────────────────────────────────────────────┘
```

### `x-cheq-rti-result` Header Format

This header is set on every request forwarded to the origin after an RTI verdict: ALLOW, a CAPTCHA waived by a valid session, or a CAPTCHA with no `challenge` configured. The Turnstile example also adds it to the 302 after a solved challenge (seen by the browser). A copy sent by the client is always removed first, so the origin never receives a verdict the client made up (for example on an ignored path or when RTI fails):

```
x-cheq-rti-result: version={v};verdict={v};threat-type-code={n};ids={json}
```

Example:
```
x-cheq-rti-result: version=4.1;verdict=benign;threat-type-code=0;ids={"rayId":"abc123",...}
```

Your origin server can read this header for logging, analytics, or additional business logic.

---

## Action Decision Logic

### `getAction()` — Priority Order

Evaluated **only in `Mode.BLOCKING`**. In `Mode.MONITORING`, always returns `ALLOW`.

The first matching condition wins (BLOCK is evaluated before CHALLENGE, which is before REDIRECT):

| Priority | Condition | Action |
|----------|-----------|--------|
| 1 (highest) | `rtiResponse.decision.verdict === 'malicious'` | `BLOCK` |
| 1 | `classification.code` is in `blockTTCodes` | `BLOCK` |
| 1 | any of `cheqDetection.reasons` is in `blockReasons` | `BLOCK` |
| 2 | `rtiResponse.decision.verdict === 'suspicious'` | `CHALLENGE` |
| 2 | `classification.code` is in `challengeTTCodes` | `CHALLENGE` |
| 2 | any of `cheqDetection.reasons` is in `challengeReasons` | `CHALLENGE` |
| 3 | `classification.code` is in `redirectTTCodes` | `REDIRECT` |
| 3 | any of `cheqDetection.reasons` is in `redirectReasons` | `REDIRECT` |
| 4 (lowest) | none of the above | `ALLOW` |

### `getActionStrategy()` — How to Execute the Action

| Action | Strategy used | HTTP Response |
|--------|--------------|---------------|
| `BLOCK` | `config.blockingStrategy` (default: `ACCESS_DENIED`) | 403, 404, 302, or CAPTCHA |
| `CHALLENGE` | `config.challengingStrategy` (default: `CAPTCHA`) | 403, 404, 302, or CAPTCHA |
| `REDIRECT` | Always `REDIRECT` | HTTP 302 → `config.redirectLocation` |
| `ALLOW` | `null` | Request forwarded to origin |

### Block Page Response

For `ACCESS_DENIED` (403) and `NOT_FOUND` (404), the response body is a styled HTML page generated by `generateDefaultBlockPage()` containing:

- HTTP status code and title (e.g. "403 — Access Denied")
- RTI Ray ID reference (`rtiResponse.ids.rayId`)
- CloudFront request ID (`x-amz-cf-id`) as an additional reference

---

## SAM Template Resources

The [`template.yaml`](template.yaml) defines all AWS infrastructure.

### Parameters

| Parameter | Type | Default | Usage |
|-----------|------|---------|-------|
| `TrustedIPHeader` | `String` | `''` | Name of a custom header to add to the origin request policy whitelist. When set, two additional origin request policy variants are created that include this header alongside the standard RTI headers. |
| `ExistingRoleArn` | `String` | `''` | ARN of an existing IAM execution role for the Lambdas. When empty, a new role is created automatically. |

### Lambda Functions

| Resource | Trigger | Timeout | Memory | Entry point |
|----------|---------|---------|--------|-------------|
| `OriginRequest` | `origin-request` | 30 s | 128 MB (can be raised to 10,240 MB) | `origin-request.ts` → `handle` |
| `ViewerRequest` | `viewer-request` | **5 s** (hard limit) | **128 MB** (AWS maximum for viewer triggers) | `viewer-request.ts` → `handle` |

Both functions:
- Runtime: `nodejs20.x`, x86_64
- Built with esbuild (minified, ES2020 target, no sourcemaps)
- `AutoPublishAlias: live` — automatically publishes a new version on each deploy
- IAM role: created automatically or reused via `ExistingRoleArn`

> **Important:** The viewer-request 5-second timeout is a hard CloudFront limit. The `config.timeout` (RTI API timeout) must be kept well below 5000ms for viewer-request deployments.

### Memory, CPU and Cold Starts

AWS limits for Lambda@Edge ([Lambda@Edge Limits and Quotas](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/lambda-requirements-limits.html)):

| Trigger | Max memory | Max timeout |
|---------|-----------|-------------|
| Viewer-request / viewer-response | **128 MB** | **5 s** |
| Origin-request / origin-response | 10,240 MB | 30 s |

Lambda allocates CPU in proportion to memory. At 128 MB a function gets roughly 7% of one vCPU (a full vCPU corresponds to 1,769 MB). The viewer-request Lambda cannot be given more CPU; moving to origin-request is the only way to raise memory, at the cost of the trade-offs described in [Origin-Request Flow vs Viewer-Request Flow](#origin-request-flow-vs-viewer-request-flow).

**Why this matters for `timeout`:** the `config.timeout` timer starts when the RTI call starts, so it covers everything that call does. On a warm container that is only the request itself. On a cold container (the first request it serves) the same call also pays for:

1. Loading the HTTP client. Node 20's global `fetch` (undici) is loaded and compiled on first use, which is why this integration uses `node:https` (`RTIHttpsService`) instead.
2. DNS lookup, TCP connect and the TLS handshake to the RTI endpoint.

Both are CPU-heavy, so on 128 MB they take far longer than on a developer machine. When they exceed `config.timeout`, the call fails with `request error: The operation was aborted due to timeout` and the request is passed through without an RTI decision (fail-open).

**Observed in production:** a viewer-request deployment with `timeout: 1500` saw 8–17% of RTI calls per day abort with this error. The failed CloudFront request ids we investigated were cold starts. Low-traffic deployments are hit hardest: traffic is spread across many edge regions, so containers are often new or idle.

**Measured cost** (cold first POST to the RTI endpoint, Node 20 in Docker with CPU capped at 0.072 vCPU to approximate 128 MB, from one developer location):

| Client | Cold call, CPU capped | Cold call, no CPU cap | Warm call |
|--------|----------------------|-----------------------|-----------|
| `fetch` (previous implementation, `RTIService`) | 1,445–2,090 ms (median ~1,600) | ~670–700 ms | ~155 ms |
| `node:https` (current implementation, `RTIHttpsService`) | 1,117–1,340 ms (median ~1,180) | ~655–680 ms | ~155 ms |

These numbers show that the network cost is the same for both clients and the difference is CPU spent by the client on a cold start. Docker CPU limits only approximate Lambda's allocation and network latency from an AWS edge region differs, so treat them as indicative rather than exact.

**Guidance:**

- Do not set a timeout around 150ms for viewer-request: every cold call will time out. The fallback when `config.timeout` is not set is 2000ms.
- Switching to `node:https` removes most of the client's cold-start cost, but the connection setup (DNS, TCP, TLS) remains. At ~1.2 s per cold call in our measurement, a 1,500ms timeout leaves little margin, so edge regions far from the RTI endpoint may still time out on cold starts.
- Use the `rti_duration` telemetry (sent to the CHEQ logger endpoint, not to CloudWatch) and CloudWatch `REPORT` lines (an `Init Duration` field marks a cold start) to see how often your deployment hits this.

**The logger call adds to the same request.** With `telemetry` on, the handler waits for the log after every RTI call (up to 1,000ms). For errors it waits at most 250ms: the full error is always in CloudWatch, and the copy to the logger may finish when the container handles its next request, or be lost. On a cold container a log is a second new TLS connection, to a different host, so the logger also uses `node:https` (`RTIHttpsLoggerService`). All of it, including the challenge verification, ends within `maxDurationMs` (4,000ms by default on viewer-request). A log that times out is written to CloudWatch (`rti logger api error (continue running): ...`) and dropped. The logger endpoint also closes idle connections after 60s, so its connections are closed after 50s like the RTI ones.

#### Reused connections

Warm invocations reuse the open connection, which saves the cost of a new TLS connection: 460–765ms at the 128 MB CPU cap in our freeze test, against ~155ms on a reused connection. Both the RTI and the logger endpoint close a connection after 60s idle, so the client closes its own after 50s. Two mechanisms enforce that (the agent's timer also honours a shorter `Keep-Alive: timeout=` hint from the server; the clock check uses 50s):

- While the process runs, the agent's idle timer closes the connection.
- Between invocations the Lambda is frozen and timers do not run, so after a thaw the request could start before that overdue timer fires. Each call therefore also checks the idle time by the clock (`Date.now()` keeps moving during a freeze) and closes connections idle for 50s or more before sending.

That leaves one case: the server's close and our next request can cross on the wire. The request then fails at once with `ECONNRESET` (`socket hang up`) or `EPIPE`, usually before the server read it. The client then **retries once on a new connection**, inside the same deadline: `config.timeout` for RTI, 1,000ms for the logger (no retry is started once that time is used up). Without the retry, such a request would pass through without an RTI decision. In rare cases the server had already processed the request before the connection was reset; that request is then evaluated (or logged) twice. It is never retried when:

- the connection was new (the failure is real);
- a response had started (the server may already have handled the request);
- the error is a timeout or any other error;
- it was already retried once.

#### Differences from the previous `fetch` client

`node:https` is lower level than `fetch` and does less on its own. With the default `rtiServiceURI` and `rtiLoggerURI` none of this matters; it only does if you point them somewhere else:

- **User-Agent:** `node:https` sends none, and some firewalls reject requests without one. `HttpsClient` sends `User-Agent: cheq-rti-cloudfront` on the RTI and logger calls, which also makes them easy to find in the endpoints' logs.
- **Redirects are not followed.** `fetch` followed a 301/302/307/308 automatically; `node:https` returns it as the answer. For RTI the redirect has no JSON body, so the call fails with a JSON parse error (e.g. `request error: Unexpected end of JSON input`) and the request passes through without a decision; for the logger the log line is lost. If you override a URL, use the final address (for example `https://`, not an `http://` URL that redirects to it).
- **A byte order mark (BOM) at the start of the response is not removed.** `fetch` strips a leading `U+FEFF` before parsing; `node:https` passes it on, and `JSON.parse` fails on it (`request error: Unexpected token ...`). The RTI endpoint does not send one; a proxy or custom endpoint in front of it must not add one either.

### Origin Request Policy Resources

Three CloudFront origin request policies are always created, plus two more (`…TrustedIP`) when `TrustedIPHeader` is set. They control which viewer headers CloudFront forwards to the origin-request Lambda.

| Resource | Includes host | Includes `TrustedIPHeader` | Use case |
|----------|-------------|---------------------------|----------|
| `OriginRequestPolicy` | ✅ | ❌ | Origin supports the CloudFront distribution hostname |
| `OriginRequestPolicyNoHost` | ❌ | ❌ | Origin expects its own hostname (e.g. S3 REST API, own-domain origins) |
| `OriginRequestPolicyTrustedIP` | ✅ | ✅ | Same as `OriginRequestPolicy` + the custom header specified by `TrustedIPHeader` |
| `OriginRequestPolicyNoHostTrustedIP` | ❌ | ✅ | Same as `OriginRequestPolicyNoHost` + the custom header specified by `TrustedIPHeader` |
| `OriginRequestPolicyAllHeadersAllowed` | ✅ all viewer | N/A | Maximum header coverage (all viewer + CloudFront geo/device headers) |

> The exact use case for `TrustedIPHeader` is unclear — it was carried over from the old repo without documentation. It adds a custom header name to the origin request policy whitelist.

All policies forward:
- All cookies
- All query strings
- Whitelisted headers: `cloudfront-viewer-tls`, `cloudfront-viewer-ja3-fingerprint`, `cloudfront-viewer-ja4-fingerprint`, `accept`, `accept-language`, `referer`, `user-agent`, `x-forwarded-for`, `true-client-ip`

### Outputs

| Output Key | Description |
|-----------|-------------|
| `OriginRequestVersionARN` | Version ARN to attach as origin-request Lambda@Edge trigger |
| `ViewerRequestVersionARN` | Version ARN to attach as viewer-request Lambda@Edge trigger |
| `OriginRequestPolicy` | Policy name for custom origins (with host header) |
| `OriginRequestPolicyNoHost` | Policy name for S3/own-domain origins |
| `OriginRequestPolicyNoHostTrustedIP` | *(if TrustedIPHeader set)* Policy name without host, with trusted IP |
| `OriginRequestPolicyTrustedIP` | *(if TrustedIPHeader set)* Policy name with host and trusted IP |

`OriginRequestPolicyAllHeadersAllowed` has no output; it is named `<stack name>-origin-request-policy-all-headers-allowed`.

---

## Origin Request Policies

Origin request policies are only relevant for the **origin-request** trigger. They tell CloudFront which viewer headers to pass to the Lambda (CloudFront does not forward all viewer headers by default).

> The viewer-request trigger always receives all viewer headers — no origin request policy is needed.

### Decision Guide

```
Which origin request policy should I use?
                    │
       ┌────────────┴───────────────┐
       │                            │
  Using S3 REST origin?       Using custom origin?
  (or origin has its own       (ALB / EC2 / API GW)
   domain name)                     │
       │                ┌───────────┴──────────┐
       │           Origin resolves           Origin needs
       │           by its own host?          CloudFront host?
       │                │                        │
  NoHost policy    NoHost policy            Default policy
  (no host header)  (no host header)        (includes host header)

Add TrustedIP variant if you need an additional custom header forwarded (set via TrustedIPHeader parameter).
Use AllHeadersAllowed during development/testing for maximum visibility. The exact use case for TrustedIPHeader is unclear — carried over from the old repo without documentation.
```

### The `x-cheq-rti-result` header must be allowed by the policy

CloudFront applies the behaviour's origin request policy to the request that reaches the origin, **including headers added by an origin-request Lambda**. With a whitelist policy that does not list `x-cheq-rti-result`, the header set by the Lambda reaches the origin only intermittently; with the header whitelisted, or with an all-viewer-headers policy, it arrives on every request. The policies in `template.yaml` therefore list `x-cheq-rti-result`. The quota is **10 headers per policy**, so `true-client-ip` was dropped to make room (it only carries a client IP when another CDN sits in front of CloudFront, which `x-forwarded-for` also covers). If you use your own policy on the behaviour, add `x-cheq-rti-result` to it, or the origin will not see the verdict. The same applies on viewer-request: the header added there also passes through the policy.

**Trust the header only where the Lambda runs.** A policy that allows `x-cheq-rti-result` forwards a *viewer-supplied* `x-cheq-rti-result` too; the Lambda strips it before adding its own, but only on behaviours it is attached to. Use such a policy only on CHEQ-protected behaviours, or strip the header at the origin on other paths, or the origin may act on a forged verdict sent on `/api/*` or `/static/*`.

### Why Policies Matter for RTI

The RTI API uses HTTP headers (user-agent, accept-language, referer, TLS fingerprints, etc.) as signals for bot detection. The more headers available in the Lambda, the higher the detection accuracy. The origin request policy whitelists the specific headers that CloudFront will forward to the Lambda.

The `keepHeadersNames` config option provides a second layer of filtering — it controls which of the forwarded headers are actually included in the RTI payload. Leave it empty (`[]`) to include all forwarded headers.

---

## Turnstile CAPTCHA Integration

This is just an example for Captcha using Cloudflare Turnstile, the customer can replace it with any implementation he wants or we can provide one.

[`src/turnstile-challenge-example.ts`](src/turnstile-challenge-example.ts) is a fully functional reference implementation of a challenge flow using [Cloudflare Turnstile](https://developers.cloudflare.com/turnstile/).

### Setup

The settings live in the `turnstile` block at the top of [`src/config.ts`](src/config.ts). Replace three values:

| Setting | Where it comes from |
|---------|---------------------|
| `siteKey` | Turnstile dashboard → site key (rendered in the challenge page) |
| `secretKey` | Turnstile dashboard → secret key (sent to Cloudflare's `siteverify`) |
| `sessionSigningSecret` | A random string of at least 32 bytes: run `openssl rand -hex 32`, which prints 64 hex characters such as `4f8c2a9e61d07b35c9e2f4a18d6b03e7a5c1f9d2e8b47a06c3d5e1f9b2a84c7d` (generate your own; never reuse an example). Shorter or guessable values work but can be brute-forced, which lets anyone forge sessions. It signs the `_cq_se` session cookie. **Not the Turnstile secret.** Changing it ends every open session (visitors are challenged again). |

`bindSessionToIp` (optional, default `false`) also binds the session to the visitor's IP address (an IPv6 address counts by its /64 network), so one solved challenge cannot be reused from other addresses. A visitor whose address changes, for example from Wi-Fi to mobile data, is challenged again. Turning it on or off invalidates the open sessions once.

`sessionTtlSeconds` (default 300) sets how long a solved challenge is remembered. It must be a positive whole number of seconds; any other value (0, negative, fractional, a string) logs a warning and 300 is used.

`allowedHostnames` (optional, e.g. `["www.example.com"]`) lists the hostnames the challenge page is served on. Cloudflare reports the hostname a token was solved on; it must be one of these, and the redirect after the challenge goes there. Leave it unset on **viewer-request**: the request's Host header is used. Set it on **origin-request** when the origin request policy does not forward `host` (the `-no-host` policies): the Lambda then sees the origin's own domain, so without the list every verification fails and the redirect would point at the origin.

`tagHtml` (optional) is the HTML of your CHEQ tag, the `<script …>` snippet you have on your pages, inserted into the challenge page as it is. The tag then examines the browser while the visitor solves the challenge, and its cookies (`_cq_duid`, `_cq_pvid`, `_cq_s`) arrive with the answer, so RTI knows the device, the page view and the tag session of the visitor who solved it. The page waits up to 3 seconds for the tag.

**Paste the snippet exactly as it is on your pages. Do not change any of its attributes** (`src`, `data-ch`, `class`, `data-jsonp`, …): they belong to the tag. A template string keeps its quotes and line breaks:

```typescript
tagHtml: `<script async
  src='https://…/….js'
  data-ch='…' class='ct_clicktrue_…' data-jsonp='onCheqResponse'>
</script>`,
```

With the tag on it, the challenge page is recorded as a page view of that tag, in addition to the page that follows a solved challenge. To tell the two apart in the RTI data, use Custom Param 1: the request that carries a solved challenge has `captcha_answer`.

`autoContinue` (optional, default `false`) continues to the website as soon as the challenge is solved (and the tag, when `tagHtml` is set, has answered), without a click on the button. The button stays as a fallback. Leave it off where the challenge protects pages against scraping tools: the click on the button is a step that a tool which solves the widget does not take by itself.

`submitMethod` (optional, default `"POST"`) is how the solved widget is sent back. `"POST"` keeps the single-use Turnstile token out of the URL, browser history, logs and Referer, and needs **`IncludeBody: true`** on the Lambda@Edge association (and POST allowed on the behaviour). `"GET"` needs nothing but puts the token in the URL. A POSTed answer that arrives without a body is answered with a GET form plus an error in the logs, so a missing IncludeBody never traps visitors.

`config.ts` passes them to `createTurnstileChallenge(turnstile)`, which returns `challenge`, `validateChallenge` and `isChallengeAnswer`; wire all three into `config`. Until all three secrets are set (not empty, not `REPLACE_ME`) it returns neither and logs a warning once per cold start: the CAPTCHA is disabled, and challenged traffic is forwarded to the origin with `x-cheq-rti-result`.

### How the Challenge Flow Works

```
Request arrives → RTI verdict triggers CHALLENGE → config.challenge() called
        │
        ▼
 Does the request carry a solved widget? (a POST marked `?cheq_challenge=1` with the form in the body — default —
 or, with `submitMethod: "GET"`, a GET carrying `cheq_challenge=1` and a non-empty `cf-turnstile-response`; a link with only the token is an ordinary request)
        │
   NO ──┤──► Return HTTP 403 with CAPTCHA challenge page
        │       (Turnstile widget + hidden form)
        │       User solves the CAPTCHA
        │       Turnstile widget injects hidden `cf-turnstile-response` input into the form
        │       Form submits (POST, body) to the same path: `?cheq_challenge=1&cheq_original_url=…`
        │       (CloudFront passes the body only with IncludeBody: true on the association;
        │        without it the Lambda answers with a GET form and logs an error, so nobody is stuck)
        │
   YES ──► POST token to Cloudflare siteverify API (server-side)
               │
          siteverify times out (1.5 s), errors or answers non-JSON ──► throws: the handler fails open
          Verification fails, or the token is for another action/hostname ──► 403 challenge page again
                                  with a "Verification failed" message and a fresh widget (no-store)
               │
          Verification passes
               │
               ▼
          Generate signed session token:
          "{expiresAt}.{HMAC-SHA256(sessionSigningSecret, ["se", expiresAt, rayId, userAgent])[0:32 hex]}"
               │
               ▼
          Return HTTP 302 redirect to original URL, including its query string (Cache-Control: no-store,
          Referrer-Policy: no-referrer)
          (host from the Host header, never the query string; original_url must be a
           same-site path, otherwise the request URI is used)
          Set-Cookie: _cq_se={token}|{rayId}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=300
          Set-Cookie: _cq_ref={returnPath}|{originalReferer}; Path=/; Secure; SameSite=Lax; Max-Age=120   (when carried)
          x-cheq-rti-result: version=…;verdict=…;threat-type-code=…;ids={…}
               │
               ▼
          Browser requests the original URL (no Referer, or the page itself)
          → restoreReferer puts the stored Referer back before RTI and the origin see the request
```

### What survives the challenge, and what does not

| Part of the original request | After the challenge |
|---|---|
| Path and query string | Kept **verbatim**: percent-encoding, `+`, duplicate names and order are untouched (the return URL is carried in `cheq_original_url`; only the challenge's own `cheq_*` / `cf-turnstile-response` parameters are removed). A site's own `original_url` / `request_id` parameters are not touched. |
| Fragment (`#section`) | Kept: the page script appends `location.hash` to the return URL (the server never sees fragments). |
| Protocol / host / port | Host from the request (or `allowedHostnames`); always `https`; CloudFront serves no custom ports. |
| Cookies | Untouched; `_cq_se` is added, and `_cq_ref` (the carried Referer, see below) while a challenge is open. |
| Request body | A POST is never challenged (forwarded with the verdict), so bodies are never lost. The only POST the challenge consumes is its own answer form. |
| Referer | **Restored for RTI and the origin.** The browser can only send the challenge page as referrer (or nothing, because of `Referrer-Policy: no-referrer`), so the challenge page stores the Referer of the request it interrupted in the `_cq_ref` cookie and the Lambda puts it back on that page's next request (see *The original Referer* below). `document.referrer` in the browser cannot be restored by anyone; the page's scripts can read `_cq_ref` instead. |
| Redirect chains | The session cookie (`Path=/`) is sent on every hop, so an origin-side redirect after the challenge is not challenged again. |

### The original Referer

A challenge is a detour. The request that comes back after it is a new navigation from the challenge page, so the
only Referer a browser can send is the challenge page itself (and with `Referrer-Policy: no-referrer` on the
challenge responses it sends none). A site that reads the Referer (traffic source attribution, affiliate tracking,
"back to where you came from" redirects, referrer-based rules) would see every challenged visitor as coming from
itself. The example therefore carries it:

1. **Challenge page (403):** when the interrupted request has a Referer that is an absolute http(s) URL (at most
   2048 characters), the response sets `_cq_ref={return URL}|{Referer}` (both percent-encoded; `Path=/; Secure;
   SameSite=Lax; Max-Age=1800`). Nothing is set for a direct visit, and an answer or retry never overwrites it.
2. **302 after a solved challenge:** the cookie is set again with `Max-Age=120`; it only has to survive the redirect.
3. **Every `GET` and `HEAD`, before RTI** (`config.restoreReferer`, wired by `createTurnstileChallenge`; never on a
   `POST` or another method, so a Referer check on a form post cannot be satisfied by a cookie): when the request is
   for the URL stored in `_cq_ref` and has **no Referer or names that page itself** (what a browser sends after the
   challenge, or on a reload), the `Referer` header is set to the stored value. RTI and the origin then see the real
   source. A Referer from any other page is left alone, so normal navigation is never rewritten.

The cookie is deliberately **not** `HttpOnly`: `document.referrer` is set by the browser from the navigation that
produced the page and cannot be influenced by a CDN or a CAPTCHA product, so a front end that attributes the visit in
JavaScript reads the original source from the cookie instead (the second part, after `|`, percent-decoded):

```js
const carried = document.cookie.split('; ').find(c => c.startsWith('_cq_ref='));
const originalReferrer = carried ? decodeURIComponent(carried.split('|')[1] ?? '') : document.referrer;
```

For the origin-request trigger the origin request policy must forward cookies (CHEQ's policies forward all) and the
`referer` header (it is in CHEQ's whitelist), as for `_cq_se`. The stored values are validated on the way back:
the URL must be a same-site path and the Referer an absolute http(s) URL without control characters; a malformed
cookie is ignored. A Referer is a client-supplied header in the first place, so this restores what the visitor's
browser sent, nothing more.

> **The 302 carries `x-cheq-rti-result`.** The example adds it with the `addRtiResultHeader` function the handler passes to
> `challenge`. It is a response to the **browser**, not the origin, so the client (bots included) can read the verdict,
> threat-type code and ids. The redirected request goes through RTI again and gets its own header on the way to the origin.

> **Why `SameSite=Lax` and not `Strict`:** visitors who arrive from another site (a link, an ad, a redirect) make a cross-site
> top-level navigation. With `Strict` the browser does not send `_cq_se` on that request, so the challenge validation sees no
> session and the visitor is challenged again every time they come in from outside. `Lax` sends the cookie on top-level `GET`
> navigations while still withholding it from cross-site subrequests (iframes, images, `fetch`) and cross-site `POST`s.
> Keep `Lax` if you copy or adapt the challenge example.

On subsequent requests RTI always runs. `config.validateChallenge` is called only when RTI asks for a CAPTCHA again:

```
Read _cq_se (from all Cookie headers) → parse _cq_se as {token}|{rayId}
  (an x-cheq-challenge / x-cheq-ray-id request header, if present, overrides the token / rayId)
     │
     ▼
Split token → {expiresAt}.{signature}
     │
     ├── expired? (Date.now() > expiresAt) → return false (challenged again)
     │
     └── Recompute HMAC(sessionSigningSecret, ["se", expiresAt, rayId, userAgent]), constant-time compare
              │
         Matches? → return true (CAPTCHA waived: forwarded with x-cheq-rti-result, real verdict)
         No match? → return false (challenged again)
```

Only `GET` and `HEAD` requests are challenged. A `POST`, `PUT`, `PATCH`, `DELETE` or `OPTIONS` request whose strategy is `CAPTCHA` is forwarded with `x-cheq-rti-result` instead: a challenge page cannot keep a request body, so a login, a payment or a 3DS return from the bank (a cross-site `POST`, which never carries the `SameSite=Lax` session cookie) would break. Visitors are challenged on the `GET` page before it. `ACCESS_DENIED`, `NOT_FOUND` and `REDIRECT` still apply to every method.

A valid session waives only the `CAPTCHA` strategy (with `blockingStrategy: CAPTCHA` that includes blocked traffic). An `ACCESS_DENIED`, `NOT_FOUND` or `REDIRECT` response is enforced as usual, and a benign verdict is forwarded
with the header without checking the cookie. The session expiry is fixed (not extended on later requests).

> **Cost:** a request with a valid session now makes an RTI call too, which matters for cold-start timeouts on viewer-request
> (see [Memory, CPU and Cold Starts](#memory-cpu-and-cold-starts)). Checking the signature itself takes microseconds.

### Session Cookie Format

```
_cq_se={expiresAtMs}.{hexSignature}|{rayId}
```

- `expiresAtMs`: Unix timestamp in milliseconds (TTL default: 300 seconds)
- `hexSignature`: first 32 hex characters of HMAC-SHA256 keyed with `sessionSigningSecret` over the JSON array `["se", expiresAtMs, rayId, userAgent]`. Without the secret nobody can make a valid cookie, and a cookie copied into a client with another User-Agent is rejected. Cookies issued before the User-Agent was added fail validation once (one more challenge after the upgrade). Cookies issued by the previous, unkeyed version (SHA-256 of `{expiresAtMs}:{rayId}`) fail validation, so those visitors are challenged once more after the upgrade.
- **Not bound to `_cq_duid`:** on a first visit the challenge is solved before the CHEQ tag has set `_cq_duid`, so a session bound to it stopped working as soon as the cookie appeared and the visitor had to solve the CAPTCHA twice. A copied `_cq_se` cookie therefore works in another browser until it expires (`sessionTtlSeconds`).
- `rayId`: RTI ray ID from the original BLOCK/CHALLENGE response

### Implementing a Custom Challenge

Replace `turnstileChallenge.challenge` / `turnstileChallenge.validateChallenge` in `config.ts` with your own functions (one or both) matching these signatures:

```typescript
// config.challenge
async (
  request: CloudFrontRequest,
  rtiResponse: RTIResponse,
  addRtiResultHeader?: (headers: CloudFrontHeaders) => void // optional: adds x-cheq-rti-result to these headers
): Promise<CloudFrontRequestResult | CloudFrontResponseResult>

// config.validateChallenge
async (
  request: CloudFrontRequest,
  isDebug?: boolean
): Promise<boolean>

// config.isChallengeAnswer (optional): true when the request carries a solved challenge
(request: CloudFrontRequest): boolean
```

The `challenge` function must return either:
- A CloudFront **response** object (e.g. 403 with challenge page HTML, or 302 redirect)
- The original **request** (pass-through, if you want to allow after custom logic). It reaches the origin **without** `x-cheq-rti-result` unless you call `addRtiResultHeader(request.headers)` first.

> **Note:** If `config.challenge` throws, the error is caught and the request is passed through (fail-open). Errors are logged via `console.error`, and to the RTI logger unless `logErrors` is `false`.

---

## Build, Test & Deploy

### Build

```bash
sam build
```

SAM reads `template.yaml` and invokes esbuild for each Lambda entry point:

```
src/origin-request.ts ──esbuild──► .aws-sam/build/OriginRequest/origin-request.js
src/viewer-request.ts ──esbuild──► .aws-sam/build/ViewerRequest/viewer-request.js
```

The entire `../../core/` shared library is bundled into each Lambda at build time (no runtime dependency on the core package). Minification is enabled and sourcemaps are disabled to stay within Lambda@Edge's 1 MB package size limit.

> After **any** code or config change, always run `sam build` before deploying or local testing.

### Unit Tests

```bash
npm test
# Runs: tsc (type-check) then vitest --reporter=verbose --watch false
```

Tests are in:
- `src/request-helper.spec.ts` — the handler's own tests plus the shared behavioral suite (`core/testing/shared-unit-tests.ts`)
- `src/request-helper.integration.spec.ts` — the shared integration suite, with the real decision logic
- `src/turnstile-challenge-example.spec.ts` — challenge page, siteverify, session signing and validation
- `src/config.spec.ts` — the shipped `config.ts`: defaults and Turnstile wiring
- `src/validate-config.spec.ts` — verifies `config.ts` passes validation
- `../../core/services/*.spec.ts` — unit tests for core services (run separately from `integrations/core/`)

### Local Testing

Three approaches, from fastest to most complete:

**Option 1: Direct TypeScript execution** (fastest, no Docker)
```bash
npx tsx test-sam-local-origin-request.ts
npx tsx test-sam-local-viewer-request.ts
```
These scripts import the handler directly, call it with a test event, and print the result including the parsed `x-cheq-rti-result` header.

**Option 2: SAM local invoke** (requires Docker, closer to production)
```bash
sam build
sam local invoke OriginRequest -e events/origin-request-event.json
sam local invoke ViewerRequest -e events/viewer-request-event.json
```

**Option 3: VS Code debugger**
Use the launch configurations in `.vscode/launch.json` at the repository root:
- `Debug Origin-Request (Direct TS)` — run with breakpoints
- `Debug CloudFront Tests (Vitest)` — debug unit tests

To use a custom test event, edit the JSON files in `events/` or create a new one. The event structure must match the [CloudFront Lambda@Edge event format](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/lambda-event-structure.html).

### Deploy

Lambda@Edge **must** be deployed to `us-east-1` regardless of your CloudFront distribution's region.

```bash
# Standard deploy
sam deploy --region us-east-1

# Deploy with trusted IP header parameter
sam deploy --region us-east-1 --parameter-overrides TrustedIPHeader=X-Real-IP

# Deploy with existing IAM role
sam deploy --region us-east-1 --parameter-overrides ExistingRoleArn=arn:aws:iam::123456789:role/my-role
```

The stack name and other defaults are configured in [`samconfig.toml`](samconfig.toml).

### Attaching to CloudFront

After deploying, note the ARNs from the SAM output. In the AWS Console or via CLI:

1. Go to **CloudFront** → select your distribution → **Behaviors** tab
2. Click **Edit** on the behavior you want to protect
3. Under **Function associations**:
   - For origin-request: set the `OriginRequestVersionARN` as the origin request Lambda@Edge
   - For viewer-request: set the `ViewerRequestVersionARN` as the viewer request Lambda@Edge
4. Under **Origin request policy** (origin-request only): select the policy name from the SAM output

> When using the origin-request approach, ensure your cache policy is configured to allow the Lambda to run on every request. If your distribution has caching enabled and you need the Lambda on every request, create a separate CloudFront distribution pointing to your existing distribution as an origin.

---

## Monitoring & Debugging

### Debug Mode

Set `debug: true` in `config.ts` to enable verbose logging. The Lambda will emit to CloudWatch Logs:

```
Original CF Event (Origin Request Flow): {"Records":[...]}
RTI Request payload: {"tagHash":"...","endUserParams":{"clientIp":"...","headers":{...}}}
RTI Response: {"metadata":{"version":"..."},"decision":{"verdict":"benign"},...}
action upon response: ALLOW (0)
```

> Never leave `debug: true` in production. The debug lines contain the full request URL with its query string, the
> client IP, cookie **names** and every other request header. Cookie values, `Authorization` and `Proxy-Authorization`
> headers, the request body, Turnstile tokens and the CHEQ API key are replaced by `[REDACTED]` in the log
> (`src/log-redaction.ts`). Only the log is changed: RTI and the origin receive the real values. A secret that your site
> puts in a URL or in a custom header is logged as is.

### Telemetry

Set `telemetry: true` to send the RTI call duration to the CHEQ RTI logger endpoint for centralized monitoring, as a log message like:

```
rti_duration: 145
```

It is not written to CloudWatch (only the logger's response line is, with `debug: true`).

**Cost:** the handler waits for this log call before it answers the viewer. Usually that is one fast POST on a reused connection, but on a cold start it opens a new TLS connection, and if the logger endpoint is slow it waits up to 1,000ms. Keep `telemetry: false` (as shipped in `config.ts`) unless you are actively measuring.

### CloudWatch Logs

Lambda@Edge functions log to CloudWatch in the region **closest to the viewer**, not us-east-1. Find logs at:

```
/aws/lambda/us-east-1.{function-name}
```

**Finding the right region from a request:** The `x-amz-cf-id` response header that CloudFront adds to every response encodes the edge POP (Point of Presence) that served the request. You can decode it to find which AWS region handled the request and therefore where its CloudWatch logs are:

1. Take the `x-amz-cf-id` value from the browser DevTools → Network tab (response headers)
2. Base64-decode the first part (before the `_`) — it contains the POP code (e.g. `LHR`, `IAD`, `NRT`)
3. Map the POP code to its AWS region — e.g. `LHR` = `eu-west-2`, `IAD` = `us-east-1`, `NRT` = `ap-northeast-1`
4. Open CloudWatch Logs in that region and search for `/aws/lambda/us-east-1.{function-name}`

Alternatively, check the CloudFront access logs for the `x-edge-location` field, which directly shows the POP code for each request.

If you don't want to decode manually, check multiple regions or enable CloudFront access logs to see the `x-edge-location` field alongside each request.

### The `x-cheq-rti-result` Header

For every request forwarded after an RTI verdict (ALLOW, a waived CAPTCHA, or a CAPTCHA with no challenge configured), this header is injected into the request before it reaches your origin. Your origin server can read it to:
- Log RTI verdicts without modifying the Lambda
- Apply additional business logic based on threat scores
- Debug discrepancies between edge and origin behavior

---

## Troubleshooting

### Lambda times out

**Symptom:** CloudWatch shows `Task timed out after X seconds`.

**Cause:** The whole handler took longer than the Lambda limit (5 s for viewer-request, 30 s for origin-request). The calls the handler makes share one limit, `maxDurationMs`, so a slow RTI, siteverify or logger call does not cause this by default. Check for a `maxDurationMs` of 5000 or more on viewer-request, or a custom `challenge` that ignores its `deadline` argument.

**Fix:** Keep `maxDurationMs` at or below about 4,000ms on viewer-request, and end every network call in a custom `challenge` before `deadline`. Use the origin-request approach if you need more time. Consider checking `rti_duration` logs to understand your P99 latency.

### RTI call aborted due to timeout

**Symptom:** CloudWatch shows `request error: The operation was aborted due to timeout` for a share of requests, and those requests pass through without an RTI decision.

**Cause:** Usually a cold start. The first RTI call in a new container has to load the HTTP client and open the TLS connection on the limited CPU of a 128 MB Lambda, and that can take longer than `config.timeout`. See [Memory, CPU and Cold Starts](#memory-cpu-and-cold-starts).

**How to confirm:** In the regional log group (`/aws/lambda/us-east-1.<function-name>` in the region that ran the request), find the `REPORT` line for the failed invocation. If it has an `Init Duration` field, the failure was a cold start.

**Fix:** The viewer-request Lambda's memory (and so its CPU) cannot be raised. Raising `config.timeout` gives cold calls more room, at the cost of a slower fail-open when RTI really is unreachable.

### Headers missing from RTI payload

**Symptom:** RTI decisions seem inaccurate; expected headers not in debug payload logs.

**Cause (origin-request):** The header is not whitelisted in the origin request policy attached to the behavior.

**Fix:** Check which policy is attached to the CloudFront behavior. Add the missing header to your policy or switch to `OriginRequestPolicyAllHeadersAllowed` for testing.

**Cause (viewer-request):** `keepHeadersNames` is set and the header name is not in the list.

**Fix:** Add the header name to `keepHeadersNames`, or set it to `[]` to forward all headers.

### Block and challenge pages cached (origin-request)

**Symptom:** After one bot is blocked or redirected, every visitor of that URL gets the block page or the redirect for a while.

**Cause:** The Lambda answers with `Cache-Control: no-store`, but CloudFront still caches a response for the cache policy's **minimum TTL** when it is above 0, 302 responses included.

**Fix:** On the origin-request trigger use a cache policy with Minimum TTL = 0 (for example `UseOriginCacheControlHeaders-QueryStrings`, as in `template.yaml`), never `CachingOptimized` or a custom policy with a minimum TTL.

### Verification always fails on origin-request

**Symptom:** Every visitor loops on "Verification failed", and CloudWatch shows `[turnstile] verification rejected: ... hostname=www.shop.com expected=internal-alb...`.

**Cause:** The behaviour's origin request policy does not forward `host` (the `-no-host` policies), so the Lambda compares Cloudflare's hostname with the origin's.

**Fix:** Set `turnstile.allowedHostnames` to the site's hostnames, exactly as the browser sees them (lowercase, no scheme, no port, no path).

### Cache bypasses RTI (origin-request)

**Symptom:** Some requests reach the origin without the `x-cheq-rti-result` header.

**Cause:** Those requests are cache hits. Origin-request Lambda does not run on cache hits.

**Fix:** This is expected behavior. If you need RTI on every request, either: (1) disable caching on the behavior, (2) switch to the viewer-request approach, or (3) configure a cache policy with a very short TTL for sensitive paths.

### Turnstile challenge loops infinitely

**Symptom:** Users keep seeing the CAPTCHA after completing it.

**Cause:** The `_cq_se` cookie is not being set or not being sent on subsequent requests (e.g. the cookie was set with `SameSite=Strict`, which the browser drops when the visitor arrives from another site, or the cookie domain is wrong).

**Fix:** Verify the `Set-Cookie` header in the 302 response. Check that the cookie `Path=/` is correct for your URL structure. Make sure the cookie uses `SameSite=Lax` (the shipped example does). `SameSite=Strict` breaks visitors coming from other sites: the cookie is not sent on the cross-site navigation, so they are challenged again.

A second cause: the `_cq_session` cookie name starts with `_cq_se` — the example matches `_cq_se=` (with the `=`) to avoid this collision. Verify this is the case in your implementation.

### "Verification failed" after a refresh, Back, or a long wait

**Symptom:** The challenge page shows "Verification failed. Please try again." above the widget.

**Cause:** The Turnstile token is single-use and expires after 300 seconds. With the default `submitMethod: "POST"` the token is in the form body, so refresh, Back/Forward and bookmarks never resend it (a browser asks before resubmitting a POST, and the 302 target is the clean URL). With `"GET"` the token sits in the URL and a refresh or Back resends it. Either way, a used or expired token Cloudflare's siteverify rejects it (`timeout-or-duplicate`). The example then shows the widget again with the message, so the visitor solves it once more.

**Fix:** Nothing to do for the visitor beyond solving the widget again. The same message appears, rarely, when the siteverify call was retried on a new connection after Cloudflare had already consumed the token (the connection's idle close crossed our request); solving again fixes it. On origin-request it appears on **every** attempt when the Lambda does not see the viewer's Host header: set `allowedHostnames` (see Setup). The token must also come from this widget (`data-action="cheq-challenge"`) on this site (siteverify `hostname` equals the request Host); Cloudflare's always-pass test secret answers `hostname: example.com` with an empty action, so it fails this check outside unit tests. Log siteverify's `error-codes` when they are not `timeout-or-duplicate`; codes such as `invalid-input-secret` mean the `secretKey` in `config.ts` is wrong.

### SAM deploy fails with `CAPABILITY_NAMED_IAM`

**Fix:** Ensure your `samconfig.toml` includes `capabilities = "CAPABILITY_NAMED_IAM"` under `[default.deploy.parameters]`, or pass `--capabilities CAPABILITY_NAMED_IAM` to the deploy command.

### Fail-open behavior

If the RTI API is unreachable, times out, or returns an unexpected error, the Lambda **always passes the request through** to the origin unchanged (apart from removing any client-sent `x-cheq-rti-result`). This is by design — the integration prioritizes availability over security in error scenarios. A malformed `rtiServiceURI` or `rtiLoggerURI` also fails open: the services are created when the Lambda starts, but the URL is only checked on each call.

Errors are logged to CloudWatch (via `console.error`) and, unless `logErrors` is `false`, to the RTI logger endpoint (via `RTIHttpsLoggerService`, which gives up after 1,000ms).

---

## Core Library Reference

The `integrations/core/` package is a shared TypeScript library bundled into each Lambda at build time. You should not need to modify it for standard use cases.

### Services

| Service | File | Purpose |
|---------|------|---------|
| `RTIHttpsService` | `services/rti-https.service.ts` | RTI caller used by this integration. Sends `POST` with the request payload over `node:https` with a keep-alive agent (idle connections are closed after 50s, before the RTI endpoint's 60s idle timeout; if a pooled connection is still found dropped, the call is retried once on a new one, see [Reused connections](#reused-connections)), applies `config.timeout` to the whole call (connect, send, read body), parses the JSON response. |
| `RTIService` | `services/rti.service.ts` | `fetch`-based RTI caller used by the other CDN integrations. Same timeout handling (`config.timeout` covers the whole call) and HTTP-status error messages as `RTIHttpsService` (network errors differ: fetch reports `fetch failed`, `node:https` the Node error such as `connect ECONNREFUSED ...`), but falls back to a 150ms timeout (instead of 2000ms) when `config.timeout` is not set; handles timeouts via `AbortSignal.timeout()`. Both extend `RTIServiceBase` (`services/rti-service.base.ts`), which resolves the URL and timeout from config. |
| `RTIHelperService` | `services/rti-helper.service.ts` | Decision logic: `shouldIgnore()`, `getEventType()`, `parseCookies()`, `getAction()`, `getActionStrategy()`, `buildRtiResultHeader()`, `getCheqCookie()`, `getHeaderByName()`, `validateConfig()`. |
| `RTIHttpsLoggerService` | `services/rti-https-logger.service.ts` | Logger used by this integration. Sends log messages to the RTI logger endpoint over `node:https` with a keep-alive agent (idle connections closed after 50s) and gives up after 1,000ms. Swallows all errors to avoid breaking the request flow. |
| `RTILoggerService` | `services/rti-logger.service.ts` | `fetch`-based logger used by the other CDN integrations. Same payload and error handling, no timeout. Both extend `RTILoggerServiceBase` (`services/rti-logger.service.base.ts`). |
| `HttpsClient` | `services/https-client.ts` | Keep-alive JSON `POST` client on `node:http`/`node:https`, shared by `RTIHttpsService` and `RTIHttpsLoggerService`. Sends `User-Agent: cheq-rti-cloudfront`; does not follow redirects or strip a BOM (see [Differences from the previous `fetch` client](#differences-from-the-previous-fetch-client)). |

### Key Enums

| Enum | Values | File |
|------|--------|------|
| `Action` | `ALLOW=0, CHALLENGE=1, BLOCK=2, REDIRECT=3` | `models/action.model.ts` |
| `ActionStrategy` | `ACCESS_DENIED=0, NOT_FOUND=1, REDIRECT=2, CAPTCHA=3` | `models/action-strategy.model.ts` |
| `Mode` | `MONITORING=0, BLOCKING=1` | `models/mode.model.ts` |
| `EventType` | `PAGE_LOAD, PURCHASE, SEARCH, REGISTRATION, ...` | `models/event-type.model.ts` |

### RTI Response Shape

The RTI API returns an `RTIResponse` object. The fields used by the integration logic are:

```typescript
{
  metadata: {
    version: string        // response schema version
  },
  decision: {
    verdict: 'benign' | 'suspicious' | 'malicious'
  },
  classification: {
    code: number           // threat type code (matched against blockTTCodes, etc.)
  },
  ids: {
    rayId: string          // unique request trace ID (included in block pages + headers)
  },
  cheqDetection: {
    reasons: number[]      // reason codes contributing to detection
  }
}
```

The full response schema (including device fingerprints, geo data, ASN, and 40+ additional fields) is documented in [`core/models/rti-response.model.ts`](../core/models/rti-response.model.ts).

---

## Additional Resources

- [Lambda@Edge Developer Guide](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/lambda-at-the-edge.html)
- [Lambda@Edge Limits and Quotas](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/lambda-requirements-limits.html) — pay attention to package size (1 MB), timeout limits, and supported runtimes
- [CloudFront Origin Request Policies](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/controlling-origin-requests.html)
- [CloudFront Lambda@Edge Event Structure](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/lambda-event-structure.html)
- [Cloudflare Turnstile Documentation](https://developers.cloudflare.com/turnstile/)
- [AWS SAM CLI Documentation](https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/using-sam-cli.html)
- [docs/LAMBDA-EDGE-COMPARISON.md](docs/LAMBDA-EDGE-COMPARISON.md) — in-depth comparison of origin-request vs viewer-request approaches with cost analysis, security trade-offs, and real-world scenarios

---

**Integration Version:** 0.2.0  
**Lambda Runtime:** Node.js 20.x  
**Last Updated:** October 2026
