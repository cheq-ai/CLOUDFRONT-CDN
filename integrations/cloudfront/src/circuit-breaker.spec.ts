import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { CircuitBreaker } from './circuit-breaker';

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => { vi.useFakeTimers(); warn = vi.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const fail = (breaker: CircuitBreaker, times: number) => { for (let i = 0; i < times; i++) breaker.onFailure(); };

describe('CircuitBreaker', () => {
    it('is off without settings: never opens', () => {
        const breaker = new CircuitBreaker(undefined);
        fail(breaker, 100);
        expect(breaker.isOpen()).toBe(false);
        expect(warn).not.toHaveBeenCalled();
    });

    it('opens after the threshold, closes after openMs, and opens again at once when the retry fails', () => {
        const breaker = new CircuitBreaker({ failureThreshold: 3, openMs: 1000 });
        fail(breaker, 2);
        expect(breaker.isOpen()).toBe(false);
        fail(breaker, 1);
        expect(breaker.isOpen()).toBe(true);
        vi.advanceTimersByTime(1000);
        expect(breaker.isOpen()).toBe(false);
        fail(breaker, 1);
        expect(breaker.isOpen()).toBe(true);
    });

    it('counts only failures in a row: a success resets it', () => {
        const breaker = new CircuitBreaker({ failureThreshold: 3, openMs: 1000 });
        fail(breaker, 2);
        breaker.onSuccess();
        fail(breaker, 2);
        expect(breaker.isOpen()).toBe(false);
    });

    it.each([{ failureThreshold: 0, openMs: 1000 }, { failureThreshold: 1.5, openMs: 1000 }, { failureThreshold: 3, openMs: 0 }, { failureThreshold: 3, openMs: NaN }])('stays off and warns for invalid settings %j', (settings) => {
        const breaker = new CircuitBreaker(settings);
        fail(breaker, 10);
        expect(breaker.isOpen()).toBe(false);
        expect(warn).toHaveBeenCalledOnce();
    });
});
