import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_CACHE_TTL_SECONDS } from './secret-cache-settings.js';
import {
  runSettingsMigrations,
  SETTINGS_MIGRATIONS,
  SETTINGS_VERSION_KEY,
  type SettingsMigration,
} from './settings-migrations.js';

/** Map-backed in-memory Storage stand-in. */
function createFakeStorage(seed: Record<string, string> = {}): Storage {
  const map = new Map<string, string>(Object.entries(seed));
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key) => (map.has(key) ? (map.get(key) as string) : null),
    key: (index) => Array.from(map.keys())[index] ?? null,
    removeItem: (key) => {
      map.delete(key);
    },
    setItem: (key, value) => {
      map.set(key, String(value));
    },
  };
}

const LATEST = SETTINGS_MIGRATIONS[SETTINGS_MIGRATIONS.length - 1].version;

describe('SETTINGS_MIGRATIONS', () => {
  it('has strictly ascending versions starting from 1', () => {
    SETTINGS_MIGRATIONS.forEach((m, i) => {
      expect(m.version).toBe(i + 1);
    });
  });
});

describe('runSettingsMigrations (generic runner)', () => {
  function recordingMigrations(log: number[]): SettingsMigration[] {
    return [1, 2, 3].map((version) => ({
      version,
      description: `m${version}`,
      migrate: () => {
        log.push(version);
      },
    }));
  }

  it('runs every migration in order on storage without a version and records the latest', () => {
    const log: number[] = [];
    const storage = createFakeStorage();
    runSettingsMigrations(storage, recordingMigrations(log));
    expect(log).toEqual([1, 2, 3]);
    expect(storage.getItem(SETTINGS_VERSION_KEY)).toBe('3');
  });

  it('runs only migrations newer than the stored version', () => {
    const log: number[] = [];
    const storage = createFakeStorage({ [SETTINGS_VERSION_KEY]: '1' });
    runSettingsMigrations(storage, recordingMigrations(log));
    expect(log).toEqual([2, 3]);
    expect(storage.getItem(SETTINGS_VERSION_KEY)).toBe('3');
  });

  it('is idempotent once up to date', () => {
    const log: number[] = [];
    const storage = createFakeStorage();
    const migrations = recordingMigrations(log);
    runSettingsMigrations(storage, migrations);
    runSettingsMigrations(storage, migrations);
    expect(log).toEqual([1, 2, 3]);
  });

  it('does nothing when the stored version is newer than the app knows', () => {
    const log: number[] = [];
    const storage = createFakeStorage({ [SETTINGS_VERSION_KEY]: '99' });
    runSettingsMigrations(storage, recordingMigrations(log));
    expect(log).toEqual([]);
    expect(storage.getItem(SETTINGS_VERSION_KEY)).toBe('99');
  });

  it('treats a corrupt stored version as 0', () => {
    const log: number[] = [];
    const storage = createFakeStorage({ [SETTINGS_VERSION_KEY]: 'garbage' });
    runSettingsMigrations(storage, recordingMigrations(log));
    expect(log).toEqual([1, 2, 3]);
  });

  it('stops at a failing migration, keeps prior progress and retries it next time', () => {
    const log: number[] = [];
    const storage = createFakeStorage();
    const failing = vi.fn(() => {
      throw new Error('quota');
    });
    const migrations: SettingsMigration[] = [
      { version: 1, description: 'ok', migrate: () => log.push(1) },
      { version: 2, description: 'fails', migrate: failing },
      { version: 3, description: 'later', migrate: () => log.push(3) },
    ];
    expect(() => runSettingsMigrations(storage, migrations)).toThrow('quota');
    expect(log).toEqual([1]);
    expect(storage.getItem(SETTINGS_VERSION_KEY)).toBe('1');

    failing.mockImplementation(() => {
      log.push(2);
    });
    runSettingsMigrations(storage, migrations);
    expect(log).toEqual([1, 2, 3]);
    expect(storage.getItem(SETTINGS_VERSION_KEY)).toBe('3');
  });

  it('is a no-op without a storage handle', () => {
    expect(() => runSettingsMigrations(null)).not.toThrow();
  });
});

describe('migration v1: legacy cache TTL default', () => {
  it('replaces the legacy 300s default with the new default', () => {
    const storage = createFakeStorage({ nosskey_cache_timeout: '300' });
    runSettingsMigrations(storage);
    expect(storage.getItem('nosskey_cache_timeout')).toBe(String(DEFAULT_CACHE_TTL_SECONDS));
    expect(storage.getItem(SETTINGS_VERSION_KEY)).toBe(String(LATEST));
  });

  it('respects an explicit 300 chosen after the migration ran', () => {
    const storage = createFakeStorage({ nosskey_cache_timeout: '300' });
    runSettingsMigrations(storage);
    storage.setItem('nosskey_cache_timeout', '300');
    runSettingsMigrations(storage);
    expect(storage.getItem('nosskey_cache_timeout')).toBe('300');
  });

  it('leaves a non-legacy stored value untouched', () => {
    const storage = createFakeStorage({ nosskey_cache_timeout: '600' });
    runSettingsMigrations(storage);
    expect(storage.getItem('nosskey_cache_timeout')).toBe('600');
  });

  it('marks fresh storage as up to date without writing a cache timeout', () => {
    const storage = createFakeStorage();
    runSettingsMigrations(storage);
    expect(storage.getItem('nosskey_cache_timeout')).toBeNull();
    expect(storage.getItem(SETTINGS_VERSION_KEY)).toBe(String(LATEST));

    storage.setItem('nosskey_cache_timeout', '300');
    runSettingsMigrations(storage);
    expect(storage.getItem('nosskey_cache_timeout')).toBe('300');
  });
});
