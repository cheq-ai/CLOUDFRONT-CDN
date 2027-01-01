# Changelog

All notable changes to the CloudFront integration. Versions are git tags (`v1.0.0`); the version in `package.json`
is the version you run. Upgrade instructions are in [UPGRADE.md](UPGRADE.md).

## 1.3.1 — 2027-01-01

No configuration change is required. Steps: [UPGRADE.md, section 3.1](UPGRADE.md#31-from-1x-to-131).

### Challenge

- **Optional CHEQ tag on the challenge page** (`tagHtml` in the Turnstile settings): the tag examines the browser while
  the visitor solves the challenge, and its device, page view and session ids arrive with the answer. Paste the tag
  exactly as it is on your pages, without changing any of its attributes.
- **Optional `autoContinue`:** the page continues by itself once the challenge is solved. Leave it off where the
  challenge protects pages against scraping tools (README, *Setup*).
- **Custom Param 1 is `captcha_answer`** on the request that carries a solved challenge (it was the event type).
- **A solved challenge is refused from an automated browser:** when a tag session was found and RTI identifies the
  browser as automated, the answer gets HTTP 403 and no session, whatever verdict a policy assigned.
- **Optional `refuseChallengeAnswerReasons`:** combinations of RTI reason codes; a solved challenge whose reasons contain
  one whole combination is refused. Checked on the answer only.

## 1.3.0 — 2026-12-31

No configuration change is required. Steps: [UPGRADE.md, section 3.1](UPGRADE.md#31-from-1x-to-131).

### Detection

- **Two more edge signals** behind Custom Param 4 (`edge_suspicious`): a data saver header from a desktop browser, and a
  page opened from the same site without any cookie (viewer-request only). An existing policy on Custom Param 4 uses
  them without a change.
- **Optional check for new visitors.** `challengeNewVisitorPaths` (off by default) shows the challenge once to every new
  visitor on the pages you list, also when RTI allows the request, for every request method. Crawlers that RTI confirms
  by IP address (Google, Bing, Meta) are not challenged. See *Challenge for new visitors* in the README.

### Challenge

- **Optional `bindSessionToIp`** (Turnstile settings, off by default): a solved challenge is valid from the visitor's IP
  address only, so it cannot be shared between many addresses. Sessions and cookies are unchanged while it is off.

## 1.2.0 — 2026-12-24

No configuration change is required, and no visitor is treated differently until you add a policy. Steps:
[UPGRADE.md, section 3.1](UPGRADE.md#31-from-1x-to-131).

### Detection

- **Edge signals for policies.** Every RTI request now carries the visitor's JA4 as Custom Param 3 (origin-request only,
  otherwise `none`) and, as Custom Param 4, `edge_suspicious` when the request headers contradict the browser they claim
  to come from (otherwise `none`). Use them in Defend → Policy Management. `edgeSignals: false` turns this off. See
  *Edge signals* in the README.

## 1.1.1 — 2026-12-23

Hardening after a security review of 1.1.0. No configuration change. Steps:
[UPGRADE.md, section 3.1](UPGRADE.md#31-from-1x-to-131).

### Security

- **`ignorePaths` can no longer be reached with a crafted path.** A path with `;`, a backslash, `..`, `//`, a control
  character or an encoded slash, backslash, semicolon, dot, NUL or percent sign is always checked by RTI, so
  `/account/login;x.css` or `/static/..%2fcheckout` no longer skip the check. See *Ignored paths are unchecked paths*
  in the README for what the list still means for origins with catch-all routes.
- **Debug logs are redacted.** With `debug: true` the logged event and RTI payload contained cookie values,
  `Authorization` headers, the request body, Turnstile tokens and the API key. They are now `[REDACTED]`; cookie names
  are kept. The README described these logs as "headers and IP addresses"; it now lists what is logged.
- **The carried Referer (`_cq_ref`) is restored on `GET` and `HEAD` only,** never on a form post.
- A missing or malformed `Host` header no longer makes a request skip RTI.
- The redirect after a challenge percent-encodes a space or non-ASCII character in the return URL instead of writing
  it raw into `Location`. A lone UTF-16 surrogate in a path or Referer no longer makes the challenge fail open.
- A `HEAD` request that carries a token is not sent to verification.

## 1.1.0 — 2026-12-23

Contains a **security fix**; upgrading from 1.0.0 is recommended. No configuration change is required. Steps:
[UPGRADE.md, section 3.1](UPGRADE.md#31-from-1x-to-131).

### Security

- **Open redirect fixed.** When a challenge answer could not be verified (verification error) or was not verified
  (`MONITORING` mode), the redirect back to the page accepted `cheq_original_url=/\host`, which browsers read as
  `//host`. The handler now uses the same check as the Turnstile example (`src/return-path.ts`).
- The same redirect, and the challenge form's action, could also leave the site when the page path itself started with
  `//` or `/\`. Leading slashes and backslashes are now reduced to one `/`.

### Reliability

- **Shared deadline:** RTI, the challenge verification and the logger share one limit, `maxDurationMs` (default 4000 on
  viewer-request, 10000 on origin-request), besides their own timeouts. A custom `challenge` receives it as `deadline`.
- **Error logging no longer holds the visitor:** the handler waits at most 250 ms for the logger (was 1 s). Errors are
  always written to CloudWatch.
- **Optional circuit breaker** (`circuitBreaker`, off by default): skips RTI for a while after repeated failures.
  Requests pass unchecked while it is open.
- A challenge answer is no longer forwarded to the origin when RTI fails or when the query contains a malformed
  percent-encoded parameter name; the visitor is sent back to the page.

### Build

- `npm test` works on a fresh checkout. In 1.0.0 its type check stopped with "Cannot find module 'vitest'".

## 1.0.0 — 2026-10-30

A major release: the CAPTCHA flow was reworked after a production review. Visitors who are not challenged see no
difference. Breaking changes are marked **(breaking)** and listed with their migration notes in UPGRADE.md, section 4.

### CAPTCHA flow

- The solved challenge is **POSTed**; the one-time token is no longer in the URL, browser history, logs or Referer.
  The answer is marked `?cheq_challenge=1`. Requires *Include body* on the Lambda@Edge association, or
  `submitMethod: "GET"`. **(breaking)**
- Challenge parameters are prefixed: `cheq_original_url`, `cheq_request_id`, `cheq_challenge`, so they cannot
  collide with a site's own `original_url` or `request_id`. **(breaking)**
- The visitor returns to the **exact original URL**: path, full query string (byte for byte: encoding, `+`,
  duplicate names, order) and `#fragment`. Advertising and attribution parameters survive the challenge.
- The **original Referer** is carried in the `_cq_ref` cookie while the challenge is open and **restored** on the
  request that follows the challenge, before RTI and the origin see it. The cookie is readable by the page's
  scripts because `document.referrer` cannot be restored by any CAPTCHA product.
- **Non-GET requests are never challenged** (POST, PUT, PATCH, DELETE): they are forwarded with `x-cheq-rti-result`
  so bodies such as payment returns (3-D Secure) and logins are never lost. A block, 404 or redirect still applies.
  **(breaking)**
- A request with a valid session that is itself an answer is still verified, never forwarded as a form.
- A link that merely contains `cf-turnstile-response=` is an ordinary request, not an answer; an answer needs the
  marker and a non-empty token.
- Refresh, Back and Forward on the challenge or landing page never show "verification failed"; the spinner resets
  on Back (bfcache), widget error and token expiry; an expired token resets the widget instead of dead-ending.
- The retry page keeps the original return URL; an empty POST is treated as "not solved" rather than as a missing
  body.
- Verification failures are answered with the widget and an error line, and logged with Cloudflare's error codes,
  action and hostname (`[turnstile] verification rejected: …`).
- If verification itself fails (network, timeout), an answer is redirected back to its page; it is never forwarded
  to the origin as a form.
- In `MONITORING` mode nothing is ever challenged or verified; an answer is sent back to its page unverified.

### Security

- Turnstile verification checks the token's **action** (`cheq-challenge`) and **hostname** against the request
  (or `allowedHostnames`), not only the success flag.
- The session cookie `_cq_se` is bound to the **User-Agent** in its signature: a copied cookie does not work in
  another client. Existing sessions become invalid once. **(breaking)**
- `x-cheq-rti-result` sent by a client is stripped from every incoming request; only the Lambda sets it.
- `cheq_original_url` is accepted only as a same-site path; control characters and protocol-relative values are
  rejected.
- Debug logs never contain cookie or token values.
- Cloudflare siteverify is called through the same bounded HTTPS client as RTI (1.5 s), not `fetch`, which could
  leave the Lambda unanswered after a freeze.

### Caching and CloudFront

- Every generated response (challenge, retry, redirects, block page) is `Cache-Control: no-store`. Behaviours with
  the trigger need Minimum TTL 0. **(breaking: configuration)**
- The origin request policies in `template.yaml` list `x-cheq-rti-result`, so CloudFront no longer drops the header
  the Lambda adds for the origin. `true-client-ip` was removed to stay within the 10-header quota. **(breaking)**
- `HEAD` is challenged like `GET`.

### Challenge page

- Redesigned as a neutral page: no logo, no vendor name, system font, light and dark mode, "Session ID" shown for
  support. No Google Fonts; preconnect to `challenges.cloudflare.com`.

### Configuration

- `createTurnstileChallenge` returns four callbacks: `challenge`, `validateChallenge`, `isChallengeAnswer`,
  `restoreReferer`. Wire all four in `src/config.ts`. A start-up warning is logged when `challenge` is set without
  `isChallengeAnswer`.
- New Turnstile settings: `submitMethod` (`"POST"` default, `"GET"`), `allowedHostnames`.
- A missing body on a POSTed answer (Include body off) is logged clearly and answered with a GET form, so a
  misconfiguration never traps visitors.

### Documentation and tests

- README: challenge flow, what survives the challenge, the original Referer, policy and forged-header notes,
  troubleshooting for cached challenge pages and failing verification on origin-request.
- UPGRADE.md and this changelog.
- 320 unit tests.

## 0.2.0 — baseline

The CloudFront integration as released before this repository: viewer-request and origin-request Lambdas,
Turnstile CAPTCHA example with a GET form, origin request policies, README.
