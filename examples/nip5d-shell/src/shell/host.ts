/**
 * 外側 shell の状態（ログイン中の pubkey・リレー）と、stage に公開する
 * ShellHostApi を組み立てる。DOM には依存しない。
 */
import type { NappletSource, Nip5dSigner, RelayMap, ShellHostApi } from '../contract.js';
import { createSerialQueue, SerialQueueRejectedError } from './serial-queue.js';
import {
  type BaseSigner,
  type Confirm,
  createConfirmedSigner,
  createEncryptionState,
  type EncryptionState,
  SignerDeniedError,
} from './signer.js';

/** shell 自身の操作（復号ツールなど）に使うキューの key。napplet の windowId とは重ならない。 */
const SHELL_QUEUE_KEY = '\u0000shell';

/** napplet 1 つあたり、順番待ちにできる signer 操作の上限。 */
export const MAX_QUEUED_SIGNER_OPERATIONS = 3;

export interface ShellHostOptions {
  confirm: Confirm;
  log: (line: string) => void;
  /** リレー設定が空のときに使うリレー URL 群（入力欄の値）。 */
  getFallbackRelays: () => string[];
  /** napplet が取り除かれたときに呼ばれる（待ち中の確認の取り消しなど）。 */
  onForgetNapplet?: (windowId: string) => void;
}

export interface ShellHost {
  api: ShellHostApi;
  /**
   * shell 自身の nosskey 操作（復号ツールなど）を、napplet の要求と同じキューで実行する。
   * nosskey の同意 overlay と確認ダイアログを重ねないため。
   */
  runExclusive<T>(task: () => Promise<T>): Promise<T>;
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
  // publishEncrypted の署名確認で平文を見せるための暗号化記録。napplet ごとに分ける。
  const pendingByWindow = new Map<string, EncryptionState>();
  const listeners = new Set<(pubkey: string) => void>();
  // 署名と暗号化を shell 全体で 1 件ずつ実行する（確認ダイアログと nosskey の同意を重ねない）。
  const queue = createSerialQueue(MAX_QUEUED_SIGNER_OPERATIONS);
  // 暗号化を順番待ちに入れている napplet（windowId）。
  const encryptQueuedWindows = new Set<string>();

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
        pending = createEncryptionState();
        pendingByWindow.set(source.windowId, pending);
      }
      const signer = createConfirmedSigner({
        base,
        source,
        confirm: options.confirm,
        pubkey,
        relays,
        encryptionState: pending,
      });
      const key = source.windowId;
      const state = pending;
      const encryptQueued = encryptQueuedWindows;
      // 暗号化は napplet ごとに 1 件しか順番待ちに入れない（nosskey の同意を連打させない）。
      const queueEncrypt = (run: () => Promise<string>): Promise<string> => {
        if (encryptQueued.has(key)) {
          return Promise.reject(
            new SignerDeniedError('another encrypted publish from this napplet is still pending')
          );
        }
        encryptQueued.add(key);
        return queue.run(key, run).finally(() => encryptQueued.delete(key));
      };
      return {
        ...signer,
        signEvent: (template) => {
          // 自分が暗号化した暗号文の署名は、受け付け済みの publishEncrypted の続きなので
          // 待ち件数の上限で捨てない。キューで拒否されたら暗号化記録も消す。
          const ownCiphertext = state.pending.has(template.content);
          return queue
            .run(key, () => signer.signEvent(template), { bypassLimit: ownCiphertext })
            .catch((error: unknown) => {
              if (error instanceof SerialQueueRejectedError) state.pending.delete(template.content);
              throw error;
            });
        },
        nip44: {
          ...signer.nip44,
          encrypt: (peer, plaintext) => queueEncrypt(() => signer.nip44.encrypt(peer, plaintext)),
        },
        nip04: {
          ...signer.nip04,
          encrypt: (peer, plaintext) => queueEncrypt(() => signer.nip04.encrypt(peer, plaintext)),
        },
      };
    },
    forgetNapplet(windowId) {
      pendingByWindow.delete(windowId);
      queue.cancel(windowId);
      options.onForgetNapplet?.(windowId);
    },
    log: options.log,
    onIdentityChanged(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };

  return {
    api,
    runExclusive: (task) => queue.run(SHELL_QUEUE_KEY, task, { bypassLimit: true }),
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
      // ログアウト後に確認ダイアログが残らないよう、待ち中の確認も取り消す。
      for (const windowId of pendingByWindow.keys()) options.onForgetNapplet?.(windowId);
      pendingByWindow.clear();
      queue.cancelAll();
      notify('');
    },
  };
}
