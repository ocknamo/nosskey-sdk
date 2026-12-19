import { get } from 'svelte/store';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  cacheTimeout,
  clampCacheTimeout,
  DEFAULT_CACHE_TTL_SECONDS,
  MAX_CACHE_TTL_SECONDS,
  MIN_CACHE_TTL_SECONDS,
  parseCacheTimeoutInput,
} from './secret-cache-settings.js';

describe('DEFAULT_CACHE_TTL_SECONDS', () => {
  it('is 30 minutes and lies within the allowed range', () => {
    expect(DEFAULT_CACHE_TTL_SECONDS).toBe(30 * 60);
    expect(DEFAULT_CACHE_TTL_SECONDS).toBeGreaterThanOrEqual(MIN_CACHE_TTL_SECONDS);
    expect(DEFAULT_CACHE_TTL_SECONDS).toBeLessThanOrEqual(MAX_CACHE_TTL_SECONDS);
    expect(clampCacheTimeout(DEFAULT_CACHE_TTL_SECONDS)).toBe(DEFAULT_CACHE_TTL_SECONDS);
  });
});

describe('parseCacheTimeoutInput', () => {
  it('accepts whole numbers within the allowed range, including both ends', () => {
    expect(parseCacheTimeoutInput(String(MIN_CACHE_TTL_SECONDS))).toBe(MIN_CACHE_TTL_SECONDS);
    expect(parseCacheTimeoutInput('600')).toBe(600);
    expect(parseCacheTimeoutInput(` ${MAX_CACHE_TTL_SECONDS} `)).toBe(MAX_CACHE_TTL_SECONDS);
  });

  it('rejects values outside the range instead of clamping them', () => {
    expect(parseCacheTimeoutInput(String(MAX_CACHE_TTL_SECONDS + 1))).toBeNull();
    expect(parseCacheTimeoutInput('7200')).toBeNull();
    expect(parseCacheTimeoutInput(String(MIN_CACHE_TTL_SECONDS - 1))).toBeNull();
    expect(parseCacheTimeoutInput('-5')).toBeNull();
  });

  it('rejects empty, non-numeric and fractional input', () => {
    expect(parseCacheTimeoutInput('')).toBeNull();
    expect(parseCacheTimeoutInput('   ')).toBeNull();
    expect(parseCacheTimeoutInput('abc')).toBeNull();
    expect(parseCacheTimeoutInput('100abc')).toBeNull();
    expect(parseCacheTimeoutInput('30.5')).toBeNull();
    expect(parseCacheTimeoutInput('Infinity')).toBeNull();
  });

  it('rejects non-decimal notations that Number() would accept', () => {
    expect(parseCacheTimeoutInput('0x100')).toBeNull();
    expect(parseCacheTimeoutInput('1e3')).toBeNull();
    expect(parseCacheTimeoutInput('+600')).toBeNull();
    expect(parseCacheTimeoutInput('600.0')).toBeNull();
  });
});

describe('clampCacheTimeout', () => {
  it('keeps values within the allowed range unchanged', () => {
    expect(clampCacheTimeout(MIN_CACHE_TTL_SECONDS)).toBe(MIN_CACHE_TTL_SECONDS);
    expect(clampCacheTimeout(300)).toBe(300);
    expect(clampCacheTimeout(MAX_CACHE_TTL_SECONDS)).toBe(MAX_CACHE_TTL_SECONDS);
  });

  it('clamps values below the minimum up to MIN', () => {
    expect(clampCacheTimeout(0)).toBe(MIN_CACHE_TTL_SECONDS);
    expect(clampCacheTimeout(-100)).toBe(MIN_CACHE_TTL_SECONDS);
    expect(clampCacheTimeout(MIN_CACHE_TTL_SECONDS - 1)).toBe(MIN_CACHE_TTL_SECONDS);
  });

  it('clamps values above the maximum down to MAX', () => {
    expect(clampCacheTimeout(MAX_CACHE_TTL_SECONDS + 1)).toBe(MAX_CACHE_TTL_SECONDS);
    expect(clampCacheTimeout(999999999)).toBe(MAX_CACHE_TTL_SECONDS);
  });

  it('falls back to the default for non-finite values', () => {
    expect(clampCacheTimeout(Number.NaN)).toBe(DEFAULT_CACHE_TTL_SECONDS);
    expect(clampCacheTimeout(Number.POSITIVE_INFINITY)).toBe(DEFAULT_CACHE_TTL_SECONDS);
    expect(clampCacheTimeout(Number.NEGATIVE_INFINITY)).toBe(DEFAULT_CACHE_TTL_SECONDS);
  });

  it('floors fractional values', () => {
    expect(clampCacheTimeout(300.9)).toBe(300);
  });
});

describe('cacheTimeout store', () => {
  // モジュールシングルトンを共有するため各テスト前に既知値へ戻し、状態漏れを防ぐ。
  beforeEach(() => {
    cacheTimeout.set(DEFAULT_CACHE_TTL_SECONDS);
  });

  it('clamps on set so out-of-range values never reach subscribers', () => {
    cacheTimeout.set(999999999);
    expect(get(cacheTimeout)).toBe(MAX_CACHE_TTL_SECONDS);

    cacheTimeout.set(-5);
    expect(get(cacheTimeout)).toBe(MIN_CACHE_TTL_SECONDS);

    cacheTimeout.set(300);
    expect(get(cacheTimeout)).toBe(300);
  });

  it('clamps the result of update() at both ends', () => {
    cacheTimeout.set(300);
    cacheTimeout.update((v) => v * 100000);
    expect(get(cacheTimeout)).toBe(MAX_CACHE_TTL_SECONDS);

    cacheTimeout.set(300);
    cacheTimeout.update((v) => v - 100000);
    expect(get(cacheTimeout)).toBe(MIN_CACHE_TTL_SECONDS);
  });
});
