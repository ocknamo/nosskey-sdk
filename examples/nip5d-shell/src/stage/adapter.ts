/**
 * kehto の ShellAdapter を組み立てる。
 *
 * この PoC が napplet に見せる NAP ドメインは shell / identity / relay だけ。
 * それ以外の runtime 組み込みドメインは capabilities.disabledDomains で外す。
 * 必須 hook のうち使わないものは最小のスタブにする。
 * signer は外側 shell（window.parent.__nip5dShell）から napplet ごとに借りる。
 */
import { createIdentityService, createRelayPoolService } from '@kehto/services';
import type { NappletRevocation, ShellAdapter } from '@kehto/shell';
import { verifyEvent } from 'nostr-tools/pure';
import type { NappletSource, Nip5dSigner, RelayMap, ShellHostApi } from '../contract.js';
import { createRelayPoolOptions, type PoolLike } from './relay-pool.js';

/** napplet に提供するドメイン。 */
export const EXPOSED_DOMAINS = ['shell', 'identity', 'relay'] as const;

/** kehto runtime が標準で持つドメインのうち、この PoC では提供しないもの。 */
export const DISABLED_DOMAINS = ['storage', 'inc', 'theme', 'keys', 'media', 'notify'] as const;

export interface StageAdapterOptions {
  host: ShellHostApi;
  pool: PoolLike;
  /** windowId から、読み込み時に計算した napplet の identity を引く。 */
  resolveSource(windowId: string): NappletSource | undefined;
  onRevoked(revocation: NappletRevocation): void;
  log(line: string): void;
}

/**
 * 外側の文書（別 realm）で投げられた例外は、stage 側の `instanceof Error` を通らず
 * kehto がメッセージを捨ててしまう。stage の realm の Error に包み直して理由を残す。
 */
async function inStageRealm<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    const message =
      error && typeof error === 'object' && 'message' in error
        ? String((error as { message: unknown }).message)
        : String(error);
    throw new Error(message || 'signer failed');
  }
}

/** 外側 shell の signer を stage の realm で扱える形に包む。 */
export function wrapSigner(signer: Nip5dSigner): Nip5dSigner {
  return {
    getPublicKey: () => inStageRealm(() => signer.getPublicKey()),
    getRelays: () => inStageRealm(() => signer.getRelays()),
    signEvent: (template) => inStageRealm(() => signer.signEvent(template)),
    nip44: {
      encrypt: (peer, plaintext) => inStageRealm(() => signer.nip44.encrypt(peer, plaintext)),
      decrypt: (peer, ciphertext) => inStageRealm(() => signer.nip44.decrypt(peer, ciphertext)),
    },
    nip04: {
      encrypt: (peer, plaintext) => inStageRealm(() => signer.nip04.encrypt(peer, plaintext)),
      decrypt: (peer, ciphertext) => inStageRealm(() => signer.nip04.decrypt(peer, ciphertext)),
    },
  };
}

interface IdentitySigner {
  getPublicKey(): Promise<string>;
  getRelays(): Promise<RelayMap>;
}

/**
 * identity サービス用の読み取り専用 signer を、ログイン中の pubkey ごとに 1 つだけ作る。
 * kehto の identity サービスは応答前に `getSigner()` が要求時と同じオブジェクトを
 * 返すかを比べる（アカウントが途中で替わっていないかの確認）ため、毎回新しい
 * オブジェクトを返すと応答が捨てられる。
 */
export function createIdentitySignerSource(host: ShellHostApi): () => IdentitySigner | null {
  let cached: { pubkey: string; signer: IdentitySigner } | null = null;
  return () => {
    const pubkey = host.getUserPubkey();
    if (!pubkey) {
      cached = null;
      return null;
    }
    if (cached?.pubkey !== pubkey) {
      // getPublicKey / getRelays はログイン時に取得済みの値を返す。
      // ここで nosskey に問い合わせると、そのたびに同意ダイアログが出てしまう。
      cached = {
        pubkey,
        signer: {
          getPublicKey: async () => pubkey,
          getRelays: async () => host.getRelayMap(),
        },
      };
    }
    return cached.signer;
  };
}

export function createStageAdapter(options: StageAdapterOptions): ShellAdapter {
  const { host, pool, resolveSource, log } = options;

  const identityService = createIdentityService({
    getSigner: createIdentitySignerSource(host),
  });

  const relayService = createRelayPoolService(
    createRelayPoolOptions(pool, {
      getReadRelays: () => host.getReadRelays(),
      getWriteRelays: () => host.getWriteRelays(),
    })
  );

  return {
    relayPool: {
      getRelayPool: () => null,
      trackSubscription() {},
      untrackSubscription() {},
      openScopedRelay() {},
      closeScopedRelay() {},
      publishToScopedRelay: () => false,
      selectRelayTier: () => host.getReadRelays(),
    },
    relayConfig: {
      addRelay() {},
      removeRelay() {},
      getRelayConfig: () => ({ discovery: [], super: [], outbox: [] }),
      getNip66Suggestions: () => null,
    },
    windowManager: { createWindow: () => null },
    auth: {
      getUserPubkey: () => host.getUserPubkey(),
      getSigner(windowId?: string) {
        const source = windowId ? resolveSource(windowId) : undefined;
        if (!source) {
          // どの napplet の要求か分からない署名は受け付けない。
          log(`signer requested without a known napplet (windowId=${windowId ?? '-'})`);
          return null;
        }
        const signer = host.getSigner(source);
        return signer ? wrapSigner(signer) : null;
      },
    },
    config: { getNappUpdateBehavior: () => 'banner' },
    hotkeys: { executeHotkeyFromForward() {} },
    workerRelay: { getWorkerRelay: () => null },
    crypto: {
      verifyEvent: async (event) => verifyEvent(event as Parameters<typeof verifyEvent>[0]),
    },
    capabilities: {
      disabledDomains: DISABLED_DOMAINS,
      // 拒否リストだけだと、kehto の更新で増えたドメインが黙って公開される。
      // 許可リスト（EXPOSED_DOMAINS）との積集合に絞る。
      resolveEnvironment: (_identity, available) => ({
        domains: available.domains.filter((domain) =>
          (EXPOSED_DOMAINS as readonly string[]).includes(domain)
        ),
        services: available.services.filter((service) =>
          (EXPOSED_DOMAINS as readonly string[]).includes(service)
        ),
      }),
    },
    services: { identity: identityService, relay: relayService },
    aclDefaultPolicy: 'permissive',
    onNappletRevoked: options.onRevoked,
    onUnroutedMessage: (info) =>
      log(`dropped an unrouted message (${info.type ?? '<unknown>'}): ${info.reason}`),
    onNappletMessage: (windowId, message) => log(`napplet ${windowId} → ${message.type}`),
  };
}
