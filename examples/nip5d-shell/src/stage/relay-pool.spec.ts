import { describe, expect, it, vi } from 'vitest';
import { createRelayPoolOptions, type PoolLike, publishToAny } from './relay-pool.js';

type Params = Parameters<PoolLike['subscribeMany']>[2];
type Event = Parameters<PoolLike['publish']>[1];

const event = {
  id: '1'.repeat(64),
  pubkey: '2'.repeat(64),
  sig: '3'.repeat(128),
  kind: 1,
  content: 'x',
  tags: [],
  created_at: 1,
} as Event;

function fakePool() {
  const subscriptions: { relays: string[]; filter: unknown; params: Params; close: () => void }[] =
    [];
  const pool = {
    subscribeMany: vi.fn((relays: string[], filter: unknown, params: Params) => {
      const close = vi.fn();
      subscriptions.push({ relays, filter, params, close });
      return { close };
    }),
    publish: vi.fn((relays: string[], _event: Event) => relays.map(() => Promise.resolve('ok'))),
  };
  return { pool: pool as unknown as PoolLike & typeof pool, subscriptions };
}

const selection = (read: string[], write: string[]) => ({
  getReadRelays: () => read,
  getWriteRelays: () => write,
});

describe('publishToAny', () => {
  it('succeeds when at least one relay accepts', async () => {
    const { pool } = fakePool();
    pool.publish.mockReturnValueOnce([Promise.reject(new Error('down')), Promise.resolve('ok')]);
    await expect(publishToAny(pool, ['wss://a', 'wss://b'], event)).resolves.toBeUndefined();
  });

  it('fails when every relay rejects, with the reasons', async () => {
    const { pool } = fakePool();
    pool.publish.mockReturnValueOnce([Promise.reject(new Error('blocked'))]);
    await expect(publishToAny(pool, ['wss://a'], event)).rejects.toThrow(/blocked/);
  });

  it('fails without relays and de-duplicates targets', async () => {
    const { pool } = fakePool();
    await expect(publishToAny(pool, [], event)).rejects.toThrow(/no relay/);
    await publishToAny(pool, ['wss://a', 'wss://a'], event);
    expect(pool.publish).toHaveBeenLastCalledWith(['wss://a'], event);
  });
});

describe('createRelayPoolOptions', () => {
  it('publishes to write relays, or to the planned destinations', async () => {
    const { pool } = fakePool();
    const options = createRelayPoolOptions(pool, selection(['wss://r'], ['wss://w']));
    await options.publish(event);
    expect(pool.publish).toHaveBeenLastCalledWith(['wss://w'], event);
    await options.publishToRelays?.(['wss://planned'], event);
    expect(pool.publish).toHaveBeenLastCalledWith(['wss://planned'], event);
    expect(options.selectRelayTier([])).toEqual(['wss://r']);
    expect(options.selectPublishRelayTier?.()).toEqual(['wss://w']);
    expect(options.isAvailable()).toBe(true);
  });

  it('opens one subscription per filter and reports EOSE once all are done', () => {
    const { pool, subscriptions } = fakePool();
    const options = createRelayPoolOptions(pool, selection(['wss://r'], []));
    const callback = vi.fn();
    const handle = options.subscribe([{ kinds: [1] }, { kinds: [7] }], callback);
    expect(subscriptions).toHaveLength(2);
    expect(subscriptions[0].relays).toEqual(['wss://r']);

    subscriptions[0].params.onevent(event);
    expect(callback).toHaveBeenCalledWith(event);
    subscriptions[0].params.oneose();
    expect(callback).not.toHaveBeenCalledWith('EOSE');
    subscriptions[1].params.oneose();
    expect(callback).toHaveBeenCalledWith('EOSE');

    handle.unsubscribe();
    for (const sub of subscriptions) expect(sub.close).toHaveBeenCalled();
  });

  it('uses the relays given for the request over the read tier', () => {
    const { pool, subscriptions } = fakePool();
    const options = createRelayPoolOptions(pool, selection(['wss://r'], []));
    options.subscribe([{ kinds: [1] }], vi.fn(), ['wss://hint'], true);
    expect(subscriptions[0].relays).toEqual(['wss://hint']);
  });

  it('answers EOSE immediately when there is nothing to subscribe to', async () => {
    const { pool } = fakePool();
    const options = createRelayPoolOptions(pool, selection([], []));
    const callback = vi.fn();
    options.subscribe([{ kinds: [1] }], callback);
    await Promise.resolve();
    expect(callback).toHaveBeenCalledWith('EOSE');
    expect(pool.subscribeMany).not.toHaveBeenCalled();
    expect(options.isAvailable()).toBe(false);
  });
});
