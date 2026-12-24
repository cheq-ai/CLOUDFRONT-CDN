// cspell:ignore cheq apikey
// Debug logs go to CloudWatch, which is often readable by more people than the site's own data. The event and the
// RTI payload are therefore logged without the values that would let a reader act as the visitor or as the site.

const REDACTED = "[REDACTED]";
/** Headers whose whole value is a credential. */
const SECRET_HEADERS = ["authorization", "proxy-authorization", "x-cheq-challenge"];
/** Query or form parameters that carry a one-time token. */
const SECRET_PARAMS = /(cf-turnstile-response=)[^&\s"]+/g;

/** "a=1; b=2" becomes "a=[REDACTED]; b=[REDACTED]": the names help debugging, the values are sessions. */
const cookieNamesOnly = (value: string): string =>
    value.split(";").map((cookie) => cookie.trim()).filter(Boolean).map((cookie) => `${cookie.split("=")[0]}=${REDACTED}`).join("; ");

/** A header is a string in the RTI payload and a list of { key, value } in the CloudFront event. */
function redactHeader(header: unknown, redact: (value: string) => string): unknown {
    if (typeof header === "string") {
        return redact(header);
    }
    if (Array.isArray(header)) {
        return header.map((entry) => (entry && typeof entry.value === "string" ? { ...entry, value: redact(entry.value) } : entry));
    }
    return header;
}

/**
 * JSON for a debug log line. Removed: cookie values (names are kept), Authorization headers, the request body, the
 * CHEQ API key and Turnstile tokens. Everything else (URL, IP, other headers, ids, verdict) is logged as is.
 */
export function stringifyForLog(value: unknown): string {
    return JSON.stringify(value, function (this: unknown, key: string, entry: unknown) {
        const name = key.toLowerCase();
        if (name === "apikey") {
            return REDACTED;
        }
        if (name === "cookie" || name === "set-cookie") {
            return redactHeader(entry, cookieNamesOnly);
        }
        if (SECRET_HEADERS.includes(name)) {
            return redactHeader(entry, () => REDACTED);
        }
        // The request body as CloudFront passes it: { action, data, encoding, inputTruncated }.
        if (name === "data" && typeof entry === "string" && this !== null && typeof this === "object" && "encoding" in this) {
            return `${REDACTED} (${entry.length} characters)`;
        }
        return typeof entry === "string" ? entry.replace(SECRET_PARAMS, `$1${REDACTED}`) : entry;
    });
}
