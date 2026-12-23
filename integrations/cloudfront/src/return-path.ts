// cspell:ignore cheq
// Where a challenge answer may send the visitor. Shared by the handler (fail-open) and the Turnstile example, so
// every redirect after a challenge follows the same rules.

/**
 * Accepts a return URL only when it is a same-site absolute path (query and fragment are fine). It arrives as a query
 * parameter, so any link can carry any value: reflected into `Location` it would be an open redirect.
 * `//host` and `/\host` are rejected too: browsers read both as protocol-relative.
 * Returns undefined so the caller falls back to the request's own path (see sameSitePath).
 */
export function safeReturnPath(raw: string | null | undefined): string | undefined {
    if (!raw || !raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\")) {
        return undefined;
    }
    // Browsers strip tab, CR and LF from a URL before parsing it, so "/\t/evil.com" becomes "//evil.com"
    // (protocol-relative). Reject every control character instead of stripping it.
    if (/[\u0000-\u001f\u007f]/.test(raw)) {
        return undefined;
    }
    return raw;
}

/**
 * Makes the request's own path safe in a relative `Location` or form action. A visitor can be sent to
 * `https://shop//evil.com`, whose path `//evil.com` a browser would read as another host: control characters are
 * removed and the leading slashes and backslashes become one "/".
 */
export const sameSitePath = (path: string): string => `/${path.replace(/[\u0000-\u001f\u007f]/g, "").replace(/^[/\\]+/, "")}`;

/** The name of a raw "name=value" query pair, decoded; the raw name when it is not valid percent-encoding. */
export const queryPairName = (pair: string): string => {
    const name = pair.split("=")[0];
    try { return decodeURIComponent(name.replace(/\+/g, " ")); } catch { return name; }
};
