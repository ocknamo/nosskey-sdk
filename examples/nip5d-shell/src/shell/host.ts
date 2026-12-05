/**
 * 外側 shell の状態（ログイン中の pubkey・リレー）と、stage に公開する
 * ShellHostApi を組み立てる。DOM には依存しない。
 */
import type { NappletSource, Nip5dSigner, RelayMap, ShellHostApi } from '../contract.js';
import { type BaseSigner, type Confirm, createConfirmedSigner } from './signer.js';

export interface ShellHostOptions {
  confirm: Confirm;
  log: (line: string) => void;
  /** リレー設定が空のときに使うリレー URL 群（入力欄の値）。 */
  getFallbackRelays: () => string[];
}

export interface ShellHost {
  api: ShellHostApi;
  /** ログイン完了時に呼ぶ。 */
  login(base: BaseSigner, pubkey: string, relays: RelayMap): void;
  /** 切断時に呼ぶ。 */
  logout(): void;
}

/** wss:// / ws:// の URL だけを通す。 */
export function isRelayUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'wss:' || url.protocol === 'ws:';
  } catch {
    return false;
  }
}

/** RelayMap から read / write 用の URL を取り出す。空ならフォールバックを使う。 */
export function selectRelays(
  relays: RelayMap,
  mode: 'read' | 'write',
  fallback: string[]
): string[] {
  const picked = Object.entries(relays)
    .filter(([url, perm]) => perm[mode] && isRelayUrl(url))
    .map(([url]) => url);
  const list = picked.length > 0 ? picked : fallback.filter(isRelayUrl);
  return [...new Set(list)];
}

export function createShellHost(options: ShellHostOptions): ShellHost {
  let base: BaseSigner | null = null;
  let pubkey: string | null = null;
  let relays: RelayMap = {};
  // publishEncrypted の「暗号化 → 署名」を 1 回の確認で済ませるための記録。napplet ごとに分ける。
  const pendingByWindow = new Map<string, Set<string>>();
  const listeners = new Set<(pubkey: string) => void>();

  const notify = (value: string) => {
    for (const listener of listeners) {
      try {
        listener(value);
      } catch (error) {
        options.log(`identity listener failed: ${String(error)}`);
      }
    }
  };

  const api: ShellHostApi = {
    getUserPubkey: () => pubkey,
    getRelayMap: () => relays,
    getReadRelays: () => selectRelays(relays, 'read', options.getFallbackRelays()),
    getWriteRelays: () => selectRelays(relays, 'write', options.getFallbackRelays()),
    getSigner(source: NappletSource): Nip5dSigner | null {
      if (!base || !pubkey) return null;
      let pending = pendingByWindow.get(source.windowId);
      if (!pending) {
        pending = new Set();
        pendingByWindow.set(source.windowId, pending);
      }
      return createConfirmedSigner({
        base,
        source,
        confirm: options.confirm,
        pubkey,
        relays,
        pendingCiphertexts: pending,
      });
    },
    log: options.log,
    onIdentityChanged(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };

  return {
    api,
    login(nextBase, nextPubkey, nextRelays) {
      base = nextBase;
      pubkey = nextPubkey;
      relays = nextRelays;
      pendingByWindow.clear();
      notify(nextPubkey);
    },
    logout() {
      base = null;
      pubkey = null;
      relays = {};
      pendingByWindow.clear();
      notify('');
    },
  };
}
