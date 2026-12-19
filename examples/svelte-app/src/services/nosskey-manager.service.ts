import { NosskeyManager } from 'nosskey-sdk';
import {
  cacheSecrets,
  cacheTimeout,
  DEFAULT_CACHE_TTL_SECONDS,
} from '../store/secret-cache-settings.js';
import { CookieStorage } from './cookie-storage.js';
import { MultiStorage } from './multi-storage.js';

// シングルトンインスタンス
let instance: NosskeyManager | null = null;

// CookieStorage は iframe 側からも再利用するので別途保持しておく。
// `getNosskeyManager()` 呼び出し前に参照されないよう lazy 初期化。
let cookieStorageInstance: CookieStorage | null = null;

/**
 * NosskeyManager と共通の `CookieStorage` インスタンスを返す。iframe 側で SAA
 * grant 後（Safari 経路）に `manager.setStorageOptions({ storage })` で差し替える
 * 際に、スタンドアロンタブで dual-write された cookie を読むために使う。
 */
export function getCookieStorage(): CookieStorage {
  if (!cookieStorageInstance) {
    cookieStorageInstance = new CookieStorage();
  }
  return cookieStorageInstance;
}

// 設定の現在の値
let currentCacheEnabled = true;
let currentCacheTimeout = DEFAULT_CACHE_TTL_SECONDS;

// キャッシュ設定の更新関数
function updateCacheSettings() {
  if (instance) {
    instance.setCacheOptions({
      enabled: currentCacheEnabled,
      timeoutMs: currentCacheTimeout * 1000, // 秒をミリ秒に変換
    });
  }
}

function getLocalStorageBackend(): Storage | null {
  return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined'
    ? window.localStorage
    : null;
}

/**
 * マネージャ既定のストレージ（グラント前・スタンドアロン）を組み立てる。
 * localStorage を primary、CookieStorage をミラーとする dual-write。
 */
function createDefaultStorage(): Storage {
  const cookieStorage = getCookieStorage();
  const lsBackend = getLocalStorageBackend();
  // localStorage が無い経路 (SSR / Storage Disabled な Private Browsing 等)
  // は CookieStorage 単独にフォールバック。ただし CookieStorage の Set-Cookie
  // 属性は `Secure` 必須なので、HTTPS でないとそもそも書き込みが効かない。
  // 通常ブラウザでは lsBackend が必ず存在するため本経路は実質テスト/SSR 専用。
  return lsBackend
    ? new MultiStorage({ primary: lsBackend, mirrors: [cookieStorage] })
    : cookieStorage;
}

// NosskeyManagerのシングルトンインスタンスを取得
export function getNosskeyManager(): NosskeyManager {
  if (!instance) {
    // 初期化処理

    // サブスクリプション設定
    cacheSecrets.subscribe((value) => {
      currentCacheEnabled = value;
      if (instance) {
        updateCacheSettings();
      }
    });

    cacheTimeout.subscribe((value) => {
      currentCacheTimeout = value;
      if (instance) {
        updateCacheSettings();
      }
    });

    // 開発環境ではnosskey-sdk.pages.devを使用
    let rpId = location.host;
    if (location.host.includes('nosskey-sdk.pages.dev')) {
      rpId = 'nosskey-sdk.pages.dev';
      // サブドメイン(www.nosskey.app'など)ではなく'nosskey.app'を使用
    } else if (location.host.includes('nosskey.app')) {
      rpId = 'nosskey.app';
    }

    // localStorage を primary、CookieStorage をミラーとする dual-write を
    // セットする。スタンドアロンタブで `setCurrentKeyInfo` するたびに cookie
    // へミラーされ、iframe 側 (SAA grant 後の Safari) から first-party cookie
    // 経由で NostrKeyInfo を読み出せる。CookieStorage の Secure 属性は HTTPS
    // 必須なので、localhost dev では mirror がサイレントに失効する場合がある
    // が MultiStorage が隔離しているため primary 動作は影響を受けない。
    const storage = createDefaultStorage();

    instance = new NosskeyManager({
      cacheOptions: {
        enabled: currentCacheEnabled,
        timeoutMs: currentCacheTimeout * 1000, // 秒をミリ秒に変換
      },
      storageOptions: {
        enabled: true, // PWKの自動保存を有効化
        storageKey: 'nosskey_pwk', // SDKのデフォルト値を使用
        storage,
      },
      prfOptions: {
        rpId,
        userVerification: 'required',
      },
    });
  }
  return instance;
}

/**
 * 既に構築済みの NosskeyManager を返す。未構築なら null を返し、新規構築は
 * 行わない。`getNosskeyManager()` は `location.host` 参照などの副作用を伴う
 * ため、モジュール初期化時にストレージハンドルだけ覗きたい経路で使う。
 */
export function peekNosskeyManager(): NosskeyManager | null {
  return instance;
}

/**
 * 永続化に使う Storage ハンドルを解決する。マネージャが Storage Access API
 * グラント後に保持するハンドル（SDK が current 鍵 `nosskey_pwk` を書く先と同一
 * 参照）を優先し、未グラント / スタンドアロンでは `window.localStorage`
 * （ファーストパーティ）を使う。設定・リレー・アカウント登録簿が同じハンドルへ
 * 揃うよう、解決ロジックをここに一元化する。`peekNosskeyManager()` 利用のため
 * モジュール初期化中に呼ばれてもマネージャを新規構築しない。
 */
export function resolveStorageHandle(): Storage | null {
  const handle = peekNosskeyManager()?.getStorageOptions().storage;
  if (handle) return handle;
  return typeof window !== 'undefined' ? window.localStorage : null;
}

/** トップレベルのウィンドウか（iframe に埋め込まれていないか。同一オリジンの iframe も埋め込み扱い）。 */
function isTopLevelWindow(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    return window.self === window.top;
  } catch {
    // cross-origin の top 参照で例外になるブラウザは埋め込みとみなす。
    return false;
  }
}

/** 設定マイグレーションの適用先。 */
export interface SettingsMigrationTargets {
  /** 旧値の読み取り・削除を行うストレージ。 */
  data: Storage;
  /** 移行済みバージョンを読み書きするストレージ。 */
  version: Storage;
}

/**
 * 設定マイグレーションの適用先を解決する。適用すべきでない場合は null。
 *
 * 設定は localStorage を primary、cookie をミラーとする MultiStorage を通って
 * 保存される（cookie は Safari の埋め込み iframe から読むための写し）。ただし
 * cookie はパーティション分割されず、スタンドアロンと埋め込み iframe で共有される
 * のに対し、localStorage は埋め込み iframe ではパーティション分割される。そこで:
 *
 * - バージョンキーは localStorage（primary）だけで読み書きする。cookie で共有すると、
 *   iframe が先に書いたバージョンを見てスタンドアロンが自分の localStorage の移行を
 *   読み飛ばしてしまう。
 * - 旧値の削除はトップレベル（スタンドアロン）でだけ cookie ミラーにも及ぼす。
 *   埋め込み iframe から共有 cookie を移行すると、自分のパーティションのバージョンが
 *   無いだけで、スタンドアロンで移行後にユーザーが設定した値を旧既定値と誤認して
 *   消してしまう。
 * - CookieStorage 単体（Safari の iframe がグラント後に読む先）には適用しない。
 *   cookie ミラーの移行はスタンドアロン側の初期化時に済む。
 *
 * マネージャ未構築時（モジュール初期化時）も、マネージャと同じ構成を組み立てる。
 */
export function resolveSettingsMigrationTargets(): SettingsMigrationTargets | null {
  const topLevel = isTopLevelWindow();
  const handle = peekNosskeyManager()?.getStorageOptions().storage;
  if (handle) {
    if (handle instanceof CookieStorage) return null;
    if (handle instanceof MultiStorage) {
      return { data: topLevel ? handle : handle.primary, version: handle.primary };
    }
    // Chromium のグラント後: handle.localStorage（first-party の localStorage そのもの）
    return { data: handle, version: handle };
  }
  const lsBackend = getLocalStorageBackend();
  if (!lsBackend) return null;
  return { data: topLevel ? createDefaultStorage() : lsBackend, version: lsBackend };
}

// インスタンスのリセット（主にテスト用）。`getCookieStorage()` のシングルトンも
// 同時にクリアし、テストで CookieStorage を別 fake document に差し替えたい
// ケースで前テストの残骸が混入しないようにする。
export function resetNosskeyManager(): void {
  instance = null;
  cookieStorageInstance = null;
}

// シークレットキーのキャッシュをクリア
export function clearSecretCache(): boolean {
  if (instance) {
    // SDKの提供するメソッドを使用
    instance.clearAllCachedKeys();
    return true;
  }
  return false;
}
