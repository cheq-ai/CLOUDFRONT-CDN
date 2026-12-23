// cspell:ignore cheq
/** Settings of the optional RTI circuit breaker, see `circuitBreaker` in config.ts. */
export interface CircuitBreakerSettings {
    /** RTI is skipped after this many failed calls in a row (whole number, 1 or more). */
    failureThreshold: number;
    /** How long RTI is skipped, in ms, before one request tries it again. */
    openMs: number;
}

/**
 * Stops calling RTI for a while after several failures in a row, so visitors do not wait for a timeout on every
 * request during an outage. Requests are NOT checked while it is open (they pass, as on any RTI error).
 * The state lives in one Lambda container: each container counts its own failures and recovers on its own.
 * Without valid settings it never opens.
 */
export class CircuitBreaker {
    private readonly settings: CircuitBreakerSettings | undefined;
    private failures = 0;
    private openUntil = 0;

    constructor(settings: CircuitBreakerSettings | undefined) {
        const valid = settings !== undefined && Number.isInteger(settings.failureThreshold) && settings.failureThreshold > 0 && Number.isFinite(settings.openMs) && settings.openMs > 0;
        if (settings !== undefined && !valid) {
            console.warn(`invalid circuitBreaker ${JSON.stringify(settings)}: failureThreshold must be a whole number of 1 or more and openMs a positive number. The circuit breaker is off.`);
        }
        this.settings = valid ? settings : undefined;
    }

    /** True while RTI must be skipped. Once openMs has passed the next request tries RTI again. */
    isOpen(): boolean {
        return Date.now() < this.openUntil;
    }

    onSuccess(): void {
        this.failures = 0;
    }

    /** The count is kept while open, so a failed retry opens it again at once. */
    onFailure(): void {
        this.failures++;
        if (this.settings && this.failures >= this.settings.failureThreshold) {
            this.openUntil = Date.now() + this.settings.openMs;
            console.warn(`RTI failed ${this.failures} times in a row: requests pass unchecked for ${this.settings.openMs}ms (circuitBreaker)`);
        }
    }
}
