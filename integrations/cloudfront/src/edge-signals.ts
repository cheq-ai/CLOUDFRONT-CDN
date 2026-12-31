import { CloudFrontHeaders } from 'aws-lambda/common/cloudfront';

/** Sent as customId3 when CloudFront gives no JA4, and as customId4 when no check matched. */
export const NO_SIGNAL = "none";
/** Sent as customId4 when at least one check matched. Use this exact value in the policy ("Custom Param 4 equals ..."). */
export const EDGE_SUSPICIOUS = "edge_suspicious";

const DECLARED_CRAWLER = /bot|crawl|spider|\+https?:/i;

// Phones and tablets, the only devices where a browser has a data saver setting.
const MOBILE = /Android|Mobile|iPhone|iPad/;

// Second part of the JA4: the hash of the TLS cipher list that Chromium browsers offer.
const CHROMIUM_CIPHERS = "8daaf6152771";

/**
 * Compares what the request says about its browser with how it was sent, and returns the names of the contradictions
 * (empty for a consistent request). A header that is missing never counts: on origin-request CloudFront forwards only
 * the headers in the origin request policy.
 * @param isViewerRequest true on viewer-request, where Accept-Encoding is still the browser's own. Before
 *   origin-request CloudFront rewrites it to what the cache policy allows.
 * @param method the request method. The cookie check is for page views only (GET, HEAD), not for a submitted form.
 */
export function findEdgeSignals(headers: CloudFrontHeaders, isViewerRequest: boolean, method = "GET"): string[] {
    const userAgent = headerValue(headers, "user-agent");
    // Crawlers that say so (Googlebot sends a Chrome user agent with its own Accept) do not pretend to be a visitor.
    // RTI verifies them; a policy on this signal must not turn an allowed crawler into a CAPTCHA.
    if (DECLARED_CRAWLER.test(userAgent)) {
        return [];
    }
    const accept = headerValue(headers, "accept");
    const isChromium = /Chrom(e|ium)\//.test(userAgent);
    // Firefox and Safari, and every browser on iOS (they all use Safari's engine).
    const isOtherBrowser = !isChromium && /Firefox\/|AppleWebKit\//.test(userAgent);
    const signals: string[] = [];

    // "none" means the visitor typed the address or used a bookmark; then there is no page to refer from.
    if (headerValue(headers, "sec-fetch-site") === "none" && headerValue(headers, "referer") !== "") {
        signals.push("referer_without_source");
    }
    // Only Chromium asks for these types when it opens a page.
    if (isOtherBrowser && accept.startsWith("text/html") && /signed-exchange|image\/apng/.test(accept)) {
        signals.push("chromium_accept");
    }
    if (isOtherBrowser && headerValue(headers, "sec-ch-ua") !== "") {
        signals.push("chromium_client_hints");
    }
    // Chrome has listed AVIF next to APNG since version 85, Edge since 121.
    if (isChromium && accept.startsWith("text/html") && accept.includes("image/apng") && !accept.includes("image/avif")
        && majorVersion(userAgent, "Chrome") >= 90 && (!userAgent.includes("Edg/") || majorVersion(userAgent, "Edg") >= 121)) {
        signals.push("outdated_accept");
    }
    // Every current browser accepts Brotli over HTTPS. sec-fetch-site proves HTTPS: browsers do not send it over HTTP.
    const acceptEncoding = headerValue(headers, "accept-encoding");
    if (isViewerRequest && (isChromium || isOtherBrowser) && accept.startsWith("text/html")
        && headerValue(headers, "sec-fetch-site") !== "" && acceptEncoding !== "" && !/\bbr\b/.test(acceptEncoding)) {
        signals.push("no_brotli");
    }
    // Desktop browsers have no data saver setting, so they never send Save-Data.
    if ((isChromium || isOtherBrowser) && !MOBILE.test(userAgent) && headerValue(headers, "save-data").toLowerCase() === "on") {
        signals.push("desktop_save_data");
    }
    // A visitor who opens this page from another page of the same site already has cookies (at least CHEQ's own).
    // Only on viewer-request: before origin-request CloudFront removes the cookies the policies do not name.
    // Not a form post: the challenge page itself is answered with one, by a visitor who may have no cookie yet.
    if (isViewerRequest && (method === "GET" || method === "HEAD") && (isChromium || isOtherBrowser) && accept.startsWith("text/html")
        && headerValue(headers, "sec-fetch-site") === "same-origin" && headerValue(headers, "sec-fetch-mode") === "navigate"
        && headerValue(headers, "cookie") === "") {
        signals.push("same_site_without_cookies");
    }
    // Not checked the other way round: antivirus and company proxies replace the TLS fingerprint of a real Chrome.
    if (isOtherBrowser && getJa4(headers).split("_")[1] === CHROMIUM_CIPHERS) {
        signals.push("chromium_tls");
    }
    return signals;
}

/** The visitor's JA4, or "" when CloudFront did not add it (always on viewer-request). */
export function getJa4(headers: CloudFrontHeaders): string {
    return headerValue(headers, "cloudfront-viewer-ja4-fingerprint");
}

function majorVersion(userAgent: string, product: string): number {
    return Number(userAgent.match(new RegExp(`${product}/(\\d+)`))?.[1] ?? 0);
}

function headerValue(headers: CloudFrontHeaders, name: string): string {
    return headers[name]?.map((kv) => kv.value).join(", ") ?? "";
}
