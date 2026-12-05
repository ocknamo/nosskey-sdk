/**
 * nostr-tools の SimplePool を kehto の `createRelayPoolService` が求める形
 * （RelayPoolServiceOptions）に合わせる。リレーの選び方は外側 shell に任せる。
 */
import type { RelayPoolServiceOptions } from '@kehto/services';

type NostrFilter = Parameters<RelayPoolServiceOptions['subscribe']>[0][number];
type NostrEvent = Parameters<RelayPoolServiceOptions['publish']>[0];

/** SimplePool のうち使う部分（テストで差し替えられるよう最小化）。 */
export interface PoolLike {
  subscribeMany(
    relays: string[],
    filter: NostrFilter,
    params: { onevent: (event: NostrEvent) => void; oneose: () => void }
  ): { close(): void };
  publish(relays: string[], event: NostrEvent): Promise<string>[];
}

export interface RelaySelection {
  getReadRelays(): string[];
  getWriteRelays(): string[];
}

/**
 * 1 件でも受理されれば成功とし、全滅なら例外にする。
 * kehto は例外を `relay.publish.result { ok: false }` として napplet に返す。
 */
export async function publishToAny(
  pool: PoolLike,
  relays: readonly string[],
  event: NostrEvent
): Promise<void> {
  const targets = [...new Set(relays)];
  if (targets.length === 0) throw new Error('no relay to publish to');
  const results = await Promise.allSettled(pool.publish(targets, event));
  if (!results.some((result) => result.status === 'fulfilled')) {
    const reasons = results
      .map((result) => (result.status === 'rejected' ? String(result.reason) : ''))
      .filter(Boolean);
    throw new Error(`all relays rejected the event: ${reasons.join('; ')}`);
  }
}

export function createRelayPoolOptions(
  pool: PoolLike,
  selection: RelaySelection
): RelayPoolServiceOptions {
  return {
    subscribe(filters, callback, relayUrls) {
      const relays = relayUrls && relayUrls.length > 0 ? relayUrls : selection.getReadRelays();
      if (relays.length === 0 || filters.length === 0) {
        queueMicrotask(() => callback('EOSE'));
        return { unsubscribe() {} };
      }
      // SimplePool の subscribeMany はフィルタ 1 つを取るため、フィルタごとに開き、
      // 全部の EOSE が揃ったところで 1 回だけ EOSE を返す。
      let pendingEose = filters.length;
      const closers = filters.map((filter) =>
        pool.subscribeMany(relays, filter, {
          onevent: (event) => callback(event),
          oneose: () => {
            pendingEose -= 1;
            if (pendingEose === 0) callback('EOSE');
          },
        })
      );
      return {
        unsubscribe() {
          for (const closer of closers) closer.close();
        },
      };
    },
    publish: (event) => publishToAny(pool, selection.getWriteRelays(), event),
    publishToRelays: (relayUrls, event) => publishToAny(pool, relayUrls, event),
    selectRelayTier: () => selection.getReadRelays(),
    selectPublishRelayTier: () => selection.getWriteRelays(),
    isAvailable: () =>
      selection.getWriteRelays().length > 0 || selection.getReadRelays().length > 0,
  };
}
