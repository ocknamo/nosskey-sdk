// @vitest-environment happy-dom
import { get } from 'svelte/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getNosskeyManager, resetNosskeyManager } from '../services/nosskey-manager.service.js';
import { listAccounts } from './accounts.js';
import {
  consentPolicy,
  currentScreen,
  hasLoggedInBefore,
  isLoggedIn,
  isScreenName,
  loginWith,
  migrateSettingsStorage,
  publicKey,
  reloadSettings,
  restoreLoginState,
  trustedOrigins,
} from './app-state.js';
import {
  cacheSecrets,
  cacheTimeout,
  DEFAULT_CACHE_TTL_SECONDS,
  MAX_CACHE_TTL_SECONDS,
  MIN_CACHE_TTL_SECONDS,
} from './secret-cache-settings.js';

/** Map-backed in-memory Storage stand-in for a first-party storage handle. */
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

/**
 * Point the shared SDK manager at a fresh first-party storage handle, the
 * way IframeHostScreen does after a Storage Access API grant. Settings then
 * resolve their storage through the same manager handle the relay sync uses.
 */
function grantFirstPartyStorage(seed: Record<string, string> = {}): Storage {
  const firstParty = createFakeStorage(seed);
  getNosskeyManager().setStorageOptions({ storage: firstParty });
  return firstParty;
}

beforeEach(() => {
  resetNosskeyManager();
  trustedOrigins.set([]);
  consentPolicy.set({ connect: 'ask', signEvent: 'ask', nip44: 'ask', nip04: 'ask' });
  cacheSecrets.set(true);
  cacheTimeout.set(DEFAULT_CACHE_TTL_SECONDS);
});

describe('isScreenName', () => {
  it('accepts every routed screen including the apps showcase', () => {
    for (const name of ['account', 'key', 'apps', 'settings', 'iframe']) {
      expect(isScreenName(name)).toBe(true);
    }
  });

  it('rejects unknown screen names', () => {
    expect(isScreenName('')).toBe(false);
    expect(isScreenName('unknown')).toBe(false);
  });
});

describe('reloadSettings', () => {
  it('reads consent policy and trusted origins from the granted storage handle', () => {
    grantFirstPartyStorage({
      nosskey_consent_policy: JSON.stringify({ signEvent: 'always', nip44: 'deny', nip04: 'ask' }),
      nosskey_trusted_origins_v2: JSON.stringify([
        { origin: 'https://parent.example', methods: ['signEvent'] },
      ]),
    });
    reloadSettings();
    // 旧形式（connect キー無し）の保存値は connect: 'ask' に倒れる。
    expect(get(consentPolicy)).toEqual({
      connect: 'ask',
      signEvent: 'always',
      nip44: 'deny',
      nip04: 'ask',
    });
    expect(get(trustedOrigins)).toEqual([
      { origin: 'https://parent.example', methods: ['signEvent'] },
    ]);
  });

  it('reads cache settings from the granted storage handle', () => {
    grantFirstPartyStorage({ nosskey_cache_secrets: 'false', nosskey_cache_timeout: '60' });
    reloadSettings();
    expect(get(cacheSecrets)).toBe(false);
    expect(get(cacheTimeout)).toBe(60);
  });

  it('falls back to defaults when the granted storage is empty', () => {
    grantFirstPartyStorage();
    reloadSettings();
    expect(get(consentPolicy)).toEqual({
      connect: 'ask',
      signEvent: 'ask',
      nip44: 'ask',
      nip04: 'ask',
    });
    expect(get(trustedOrigins)).toEqual([]);
    expect(get(cacheSecrets)).toBe(true);
    expect(get(cacheTimeout)).toBe(DEFAULT_CACHE_TTL_SECONDS);
  });

  it('falls back to the default cache timeout when the stored value is corrupt', () => {
    grantFirstPartyStorage({ nosskey_cache_timeout: 'not-a-number' });
    reloadSettings();
    expect(get(cacheTimeout)).toBe(DEFAULT_CACHE_TTL_SECONDS);
  });

  it('migrates the granted first-party storage before reloading (embedded iframe)', () => {
    // スタンドアロンを新版で開いていないユーザーの first-party に旧既定値が残っている。
    const firstParty = grantFirstPartyStorage({ nosskey_cache_timeout: '300' });
    migrateSettingsStorage();
    reloadSettings();
    expect(get(cacheTimeout)).toBe(DEFAULT_CACHE_TTL_SECONDS);
    expect(firstParty.getItem('nosskey_cache_timeout')).toBeNull();
  });

  it('clamps a tampered oversized cache timeout to the maximum', () => {
    // localStorage は改ざん可能。巨大値が SDK の timeoutMs まで伝播しないこと。
    grantFirstPartyStorage({ nosskey_cache_timeout: '999999999' });
    reloadSettings();
    expect(get(cacheTimeout)).toBe(MAX_CACHE_TTL_SECONDS);
  });

  it('clamps a tampered negative cache timeout to the minimum', () => {
    grantFirstPartyStorage({ nosskey_cache_timeout: '-100' });
    reloadSettings();
    expect(get(cacheTimeout)).toBe(MIN_CACHE_TTL_SECONDS);
  });
});

describe('settings migrations and persistence at module initialization', () => {
  /**
   * cookie ミラーの中身。CookieStorage を Map ベースの実装に差し替え、
   * localStorage + cookie ミラー（MultiStorage）経路を決定的に検証する。
   */
  const cookieJar = new Map<string, string>();

  /** localStorage / cookie を seed してから app-state を新規に読み込み直す。 */
  async function freshImport(
    seed: Record<string, string> = {},
    cookieSeed: Record<string, string> = {}
  ) {
    localStorage.clear();
    for (const [k, v] of Object.entries(seed)) localStorage.setItem(k, v);
    cookieJar.clear();
    for (const [k, v] of Object.entries(cookieSeed)) cookieJar.set(k, v);
    vi.resetModules();
    vi.doMock('../services/cookie-storage.js', () => ({
      CookieStorage: class implements Storage {
        get length() {
          return cookieJar.size;
        }
        clear() {
          cookieJar.clear();
        }
        getItem(key: string) {
          return cookieJar.get(key) ?? null;
        }
        key() {
          return null;
        }
        removeItem(key: string) {
          cookieJar.delete(key);
        }
        setItem(key: string, value: string) {
          cookieJar.set(key, String(value));
        }
      },
    }));
    const app = await import('./app-state.js');
    const settings = await import('./secret-cache-settings.js');
    const migrations = await import('./settings-migrations.js');
    const service = await import('../services/nosskey-manager.service.js');
    return { app, settings, migrations, service };
  }

  afterEach(() => {
    vi.doUnmock('./settings-migrations.js');
    vi.doUnmock('../services/cookie-storage.js');
    localStorage.clear();
    cookieJar.clear();
    vi.resetModules();
  });

  it('removes legacy values from the cookie mirror too so they cannot come back', async () => {
    // 旧版で localStorage と cookie ミラーの両方に '300' がある状態。localStorage
    // だけ消すと、MultiStorage が cookie から拾って localStorage へ書き戻してしまう。
    const { settings, migrations, service } = await freshImport(
      { nosskey_cache_timeout: '300' },
      { nosskey_cache_timeout: '300' }
    );
    const latest = String(migrations.SETTINGS_MIGRATIONS.at(-1)?.version);
    expect(cookieJar.has('nosskey_cache_timeout')).toBe(false);
    // バージョンキーは localStorage だけに持ち、共有 cookie には書かない。
    expect(localStorage.getItem(migrations.SETTINGS_VERSION_KEY)).toBe(latest);
    expect(cookieJar.has(migrations.SETTINGS_VERSION_KEY)).toBe(false);

    // マネージャ構築後（MultiStorage 経由）に別タブ起因で読み直しても復活しない。
    service.getNosskeyManager();
    window.dispatchEvent(new StorageEvent('storage', { key: 'nosskey_consent_policy' }));
    expect(get(settings.cacheTimeout)).toBe(settings.DEFAULT_CACHE_TTL_SECONDS);
    expect(localStorage.getItem('nosskey_cache_timeout')).toBeNull();
  });

  it('ignores a settings version found only in the shared cookie', async () => {
    // 埋め込み iframe などが共有 cookie にバージョンを書いていても、スタンドアロンは
    // 自分の localStorage が未移行なら移行する（cookie のバージョンを信用しない）。
    const { settings, migrations } = await freshImport(
      { nosskey_cache_timeout: '300', nosskey_cache_secrets: 'true' },
      { nosskey_settings_version: '2' }
    );
    expect(localStorage.getItem('nosskey_cache_timeout')).toBeNull();
    expect(localStorage.getItem('nosskey_cache_secrets')).toBeNull();
    expect(get(settings.cacheTimeout)).toBe(settings.DEFAULT_CACHE_TTL_SECONDS);
    expect(localStorage.getItem(migrations.SETTINGS_VERSION_KEY)).toBe(
      String(migrations.SETTINGS_MIGRATIONS.at(-1)?.version)
    );
  });

  it('does not touch the shared cookie mirror when initialized inside an iframe', async () => {
    // 埋め込み iframe のパーティション分割された localStorage は未移行でも、共有 cookie
    // にはスタンドアロンで移行後にユーザーが設定した 300 が入っている。消してはいけない。
    const topSpy = vi.spyOn(window, 'top', 'get').mockReturnValue({} as Window);
    try {
      const { migrations } = await freshImport(
        { nosskey_cache_timeout: '300' },
        { nosskey_cache_timeout: '300' }
      );
      expect(cookieJar.get('nosskey_cache_timeout')).toBe('300');
      expect(cookieJar.has(migrations.SETTINGS_VERSION_KEY)).toBe(false);
      // 自分のパーティションの localStorage は移行する。
      expect(localStorage.getItem('nosskey_cache_timeout')).toBeNull();
    } finally {
      topSpy.mockRestore();
    }
  });

  it('migrates only localStorage after a grant that keeps MultiStorage (Firefox)', async () => {
    // Firefox はグラントで window.localStorage がパーティション解除され、マネージャは
    // MultiStorage のまま。iframe 内なので共有 cookie は触らず、localStorage だけ移行する。
    const topSpy = vi.spyOn(window, 'top', 'get').mockReturnValue({} as Window);
    try {
      const { app, migrations, service } = await freshImport();
      service.getNosskeyManager();
      localStorage.removeItem(migrations.SETTINGS_VERSION_KEY);
      localStorage.setItem('nosskey_cache_timeout', '300');
      cookieJar.set('nosskey_cache_timeout', '300');
      app.migrateSettingsStorage();
      expect(localStorage.getItem('nosskey_cache_timeout')).toBeNull();
      expect(cookieJar.get('nosskey_cache_timeout')).toBe('300');
      expect(cookieJar.has(migrations.SETTINGS_VERSION_KEY)).toBe(false);
    } finally {
      topSpy.mockRestore();
    }
  });

  it('does not migrate the Safari cookie-only storage after a grant', async () => {
    // 移行後にユーザーが自分で 300 を選び、cookie ミラーにも書かれた状態。
    // Safari の iframe はグラント後に CookieStorage 単体を読む。バージョンの cookie が
    // 期限切れでも、そこでマイグレーションを流して 300 を消してはいけない。
    const { app, settings, migrations, service } = await freshImport();
    const manager = service.getNosskeyManager();
    settings.cacheTimeout.set(300);
    expect(cookieJar.get('nosskey_cache_timeout')).toBe('300');
    cookieJar.delete(migrations.SETTINGS_VERSION_KEY);

    manager.setStorageOptions({ storage: service.getCookieStorage() });
    app.migrateSettingsStorage();
    app.reloadSettings();
    expect(get(settings.cacheTimeout)).toBe(300);
    expect(cookieJar.get('nosskey_cache_timeout')).toBe('300');
  });

  it('migrates legacy defaults before the cache settings are loaded', async () => {
    // 初期化時の配線（呼び出し自体と読み込みより前という順序）を担保する。
    const { settings, migrations } = await freshImport({
      nosskey_cache_timeout: '300',
      nosskey_cache_secrets: 'true',
    });
    expect(get(settings.cacheTimeout)).toBe(settings.DEFAULT_CACHE_TTL_SECONDS);
    expect(get(settings.cacheSecrets)).toBe(true);
    expect(localStorage.getItem('nosskey_cache_timeout')).toBeNull();
    expect(localStorage.getItem('nosskey_cache_secrets')).toBeNull();
    const latest = migrations.SETTINGS_MIGRATIONS.at(-1)?.version;
    expect(localStorage.getItem(migrations.SETTINGS_VERSION_KEY)).toBe(String(latest));
  });

  it('does not write default cache settings back on startup', async () => {
    // キーが無い＝既定値利用者のまま保たれ、将来の既定値変更が自動で反映される。
    await freshImport();
    expect(localStorage.getItem('nosskey_cache_timeout')).toBeNull();
    expect(localStorage.getItem('nosskey_cache_secrets')).toBeNull();
  });

  it('persists cache settings once the user changes them', async () => {
    const { settings } = await freshImport();
    settings.cacheTimeout.set(600);
    settings.cacheSecrets.set(false);
    expect(localStorage.getItem('nosskey_cache_timeout')).toBe('600');
    expect(localStorage.getItem('nosskey_cache_secrets')).toBe('false');
  });

  it('keeps loading saved settings when the migration throws', async () => {
    // マイグレーション失敗が後続の読み込み・購読を巻き込まないこと。
    vi.doMock('./settings-migrations.js', () => ({
      runSettingsMigrations: () => {
        throw new Error('quota');
      },
      SETTINGS_MIGRATIONS: [],
      SETTINGS_VERSION_KEY: 'nosskey_settings_version',
    }));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { settings } = await freshImport({ nosskey_cache_timeout: '60' });
      expect(get(settings.cacheTimeout)).toBe(60);
      expect(errorSpy).toHaveBeenCalledWith(
        '設定のマイグレーションに失敗しました:',
        expect.any(Error)
      );
      settings.cacheTimeout.set(120);
      expect(localStorage.getItem('nosskey_cache_timeout')).toBe('120');
    } finally {
      errorSpy.mockRestore();
    }
  });
});

describe('settings persistence after a storage grant', () => {
  it('persists a trustedOrigins.update() to the granted storage handle', () => {
    // Mirrors iframe-mode.ts rememberOriginIfRequested: the consent dialog
    // "always allow" path appends via update(), not set().
    const firstParty = grantFirstPartyStorage();
    reloadSettings();

    trustedOrigins.update((list) => [
      ...list,
      { origin: 'https://parent.example', methods: ['signEvent'] },
    ]);

    expect(JSON.parse(firstParty.getItem('nosskey_trusted_origins_v2') as string)).toEqual([
      { origin: 'https://parent.example', methods: ['signEvent'] },
    ]);
  });

  it('writes through the same handle the SDK manager exposes for relay sync', () => {
    const firstParty = grantFirstPartyStorage();
    reloadSettings();

    consentPolicy.set({ connect: 'ask', signEvent: 'always', nip44: 'ask', nip04: 'ask' });

    // The settings handle and the relay handle are one and the same:
    // manager.getStorageOptions().storage. No second copy is kept.
    expect(getNosskeyManager().getStorageOptions().storage).toBe(firstParty);
    expect(JSON.parse(firstParty.getItem('nosskey_consent_policy') as string)).toEqual({
      connect: 'ask',
      signEvent: 'always',
      nip44: 'ask',
      nip04: 'ask',
    });
  });
});

describe('cross-context sync via storage events', () => {
  it('reloads settings when another context changes a watched key', () => {
    const firstParty = grantFirstPartyStorage();
    firstParty.setItem(
      'nosskey_consent_policy',
      JSON.stringify({ signEvent: 'deny', nip44: 'ask', nip04: 'ask' })
    );
    firstParty.setItem(
      'nosskey_trusted_origins_v2',
      JSON.stringify([{ origin: 'https://parent.example', methods: ['signEvent'] }])
    );

    // 別タブ / iframe からの書き込み相当。実際のブラウザでは書き込んだ当人には
    // storage イベントは発火しないが、テストでは経路検証のため明示的に dispatch する。
    window.dispatchEvent(new StorageEvent('storage', { key: 'nosskey_consent_policy' }));

    expect(get(consentPolicy)).toEqual({
      connect: 'ask',
      signEvent: 'deny',
      nip44: 'ask',
      nip04: 'ask',
    });
    expect(get(trustedOrigins)).toEqual([
      { origin: 'https://parent.example', methods: ['signEvent'] },
    ]);
  });

  it('reloads settings when storage is cleared (event.key === null)', () => {
    const firstParty = grantFirstPartyStorage({
      nosskey_consent_policy: JSON.stringify({ signEvent: 'always', nip44: 'ask', nip04: 'ask' }),
    });
    reloadSettings();
    expect(get(consentPolicy).signEvent).toBe('always');

    firstParty.clear();
    window.dispatchEvent(new StorageEvent('storage', { key: null }));

    expect(get(consentPolicy)).toEqual({
      connect: 'ask',
      signEvent: 'ask',
      nip44: 'ask',
      nip04: 'ask',
    });
  });

  it('ignores storage events for keys it does not own', () => {
    const firstParty = grantFirstPartyStorage();
    reloadSettings();
    consentPolicy.set({ connect: 'ask', signEvent: 'always', nip44: 'ask', nip04: 'ask' });
    // ストレージ側だけ deny に差し替える（in-memory は always のまま）。
    firstParty.setItem(
      'nosskey_consent_policy',
      JSON.stringify({ signEvent: 'deny', nip44: 'ask', nip04: 'ask' })
    );

    window.dispatchEvent(new StorageEvent('storage', { key: 'unrelated_key' }));

    // 監視外キーなので reloadSettings は呼ばれず、in-memory は always のまま。
    expect(get(consentPolicy).signEvent).toBe('always');
  });

  it('does not write loaded values back to storage during reloadSettings', () => {
    const firstParty = grantFirstPartyStorage({
      nosskey_consent_policy: JSON.stringify({ signEvent: 'always', nip44: 'ask', nip04: 'ask' }),
    });
    const setItemSpy = vi.spyOn(firstParty, 'setItem');

    reloadSettings();

    // applyingExternalUpdate ガードにより、読み込んだ値を永続化 subscriber が
    // 書き戻さない（冗長な setItem と余計な storage イベントを防ぐ）。
    expect(setItemSpy).not.toHaveBeenCalled();

    // ガードは reloadSettings の外では解除され、通常の変更は永続化される。
    consentPolicy.set({ connect: 'ask', signEvent: 'deny', nip44: 'ask', nip04: 'ask' });
    expect(setItemSpy).toHaveBeenCalledWith(
      'nosskey_consent_policy',
      JSON.stringify({ connect: 'ask', signEvent: 'deny', nip44: 'ask', nip04: 'ask' })
    );
  });
});

describe('loginWith', () => {
  // 新規作成 / nsec インポート / 保存済みアカウント再ログインが共有する活性化処理。
  it('登録簿へ追加し、current 鍵・ストア・履歴フラグを更新して account 画面へ遷移する', async () => {
    const firstParty = grantFirstPartyStorage();
    const keyInfo = {
      credentialId: 'cred-login',
      pubkey: 'pubkey-login-abc',
      salt: '6e6f7374722d70776b',
      username: 'carol',
    };

    await loginWith(keyInfo);

    // current 鍵（nosskey_pwk）へ設定され、公開鍵がストアへ反映される。
    expect(getNosskeyManager().getCurrentKeyInfo()?.pubkey).toBe('pubkey-login-abc');
    expect(get(publicKey)).toBe('pubkey-login-abc');
    expect(get(isLoggedIn)).toBe(true);
    expect(get(currentScreen)).toBe('account');
    expect(hasLoggedInBefore()).toBe(true);

    // 登録簿へ upsert され、同一ハンドルへ永続化される。
    expect(listAccounts().some((a) => a.pubkey === 'pubkey-login-abc')).toBe(true);
    const persisted = JSON.parse(firstParty.getItem('nosskey_accounts') as string);
    expect(persisted.some((a: { pubkey: string }) => a.pubkey === 'pubkey-login-abc')).toBe(true);
  });
});

describe('restoreLoginState', () => {
  // 画面非依存のログイン状態復元。`#/key` などへ直接リロードした場合でも
  // AccountScreen のマウントを待たずにログイン状態を反映できることを保証する。
  it('鍵情報があり未ログインなら公開鍵を復元してログイン状態にする', async () => {
    grantFirstPartyStorage();
    await loginWith({
      credentialId: 'cred-restore',
      pubkey: 'pubkey-restore-abc',
      salt: '6e6f7374722d70776b',
    });
    // リロード相当: SDK manager は鍵を保持したまま、ストアだけ初期状態へ戻す。
    isLoggedIn.set(false);
    publicKey.set(null);

    await restoreLoginState();

    expect(get(isLoggedIn)).toBe(true);
    expect(get(publicKey)).toBe('pubkey-restore-abc');
  });

  it('すでにログイン済みなら何もしない（早期 return）', async () => {
    grantFirstPartyStorage();
    await loginWith({
      credentialId: 'cred-restore',
      pubkey: 'pubkey-restore-abc',
      salt: '6e6f7374722d70776b',
    });
    // 既ログイン状態。公開鍵ストアの値は上書きされず保持される。
    publicKey.set('sentinel-unchanged');

    await restoreLoginState();

    expect(get(isLoggedIn)).toBe(true);
    expect(get(publicKey)).toBe('sentinel-unchanged');
  });

  it('鍵情報が無ければログイン状態をリセットする', async () => {
    grantFirstPartyStorage();
    // 鍵が無いのにログイン状態が残っているケース（ログアウト跨ぎ等）。
    isLoggedIn.set(true);
    publicKey.set('stale-pubkey');

    await restoreLoginState();

    expect(get(isLoggedIn)).toBe(false);
    expect(get(publicKey)).toBe(null);
  });
});
