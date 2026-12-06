import { describe, expect, it, vi } from 'vitest';
import { createShellHost, isRelayUrl, MAX_QUEUED_SIGNER_OPERATIONS, selectRelays } from './host.js';
import type { BaseSigner } from './signer.js';

const PUBKEY = 'a'.repeat(64);
const source = { windowId: 'w:1', dTag: 'napplet', aggregateHash: 'b'.repeat(64) };

function base(): BaseSigner {
  return {
    signEvent: vi.fn(async (event) => ({
      ...event,
      id: '1'.repeat(64),
      pubkey: PUBKEY,
      sig: '2'.repeat(128),
      created_at: 1,
    })),
    nip44: { encrypt: vi.fn(async () => 'c') },
    nip04: { encrypt: vi.fn(async () => 'c') },
  };
}

describe('isRelayUrl', () => {
  it('accepts only ws(s) URLs', () => {
    expect(isRelayUrl('wss://relay.example')).toBe(true);
    expect(isRelayUrl('ws://localhost:7777')).toBe(true);
    expect(isRelayUrl('https://relay.example')).toBe(false);
    expect(isRelayUrl('not a url')).toBe(false);
  });
});

describe('selectRelays', () => {
  const relays = {
    'wss://read.example': { read: true, write: false },
    'wss://write.example': { read: false, write: true },
    'https://bad.example': { read: true, write: true },
  };

  it('picks relays by permission and drops non-relay URLs', () => {
    expect(selectRelays(relays, 'read', [])).toEqual(['wss://read.example']);
    expect(selectRelays(relays, 'write', [])).toEqual(['wss://write.example']);
  });

  it('falls back to the given list when the map has none', () => {
    expect(selectRelays({}, 'write', ['wss://a.example', 'bogus', 'wss://a.example'])).toEqual([
      'wss://a.example',
    ]);
  });
});

describe('createShellHost', () => {
  const options = () => ({
    confirm: vi.fn(async () => true),
    log: vi.fn(),
    getFallbackRelays: () => ['wss://fallback.example'],
  });

  it('offers no signer before login', () => {
    const host = createShellHost(options());
    expect(host.api.getUserPubkey()).toBeNull();
    expect(host.api.getSigner(source)).toBeNull();
    expect(host.api.getWriteRelays()).toEqual(['wss://fallback.example']);
  });

  it('notifies identity listeners on login and logout', () => {
    const host = createShellHost(options());
    const listener = vi.fn();
    const stop = host.api.onIdentityChanged(listener);
    host.login(base(), PUBKEY, { 'wss://r.example': { read: true, write: true } });
    expect(listener).toHaveBeenLastCalledWith(PUBKEY);
    expect(host.api.getUserPubkey()).toBe(PUBKEY);
    expect(host.api.getWriteRelays()).toEqual(['wss://r.example']);
    host.logout();
    expect(listener).toHaveBeenLastCalledWith('');
    expect(host.api.getSigner(source)).toBeNull();
    stop();
    host.login(base(), PUBKEY, {});
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('keeps a failing listener from breaking login', () => {
    const opts = options();
    const host = createShellHost(opts);
    host.api.onIdentityChanged(() => {
      throw new Error('boom');
    });
    expect(() => host.login(base(), PUBKEY, {})).not.toThrow();
    expect(opts.log).toHaveBeenCalledWith(expect.stringContaining('boom'));
  });

  it('routes signing through the shell confirmation with the napplet identity', async () => {
    const opts = options();
    const host = createShellHost(opts);
    host.login(base(), PUBKEY, {});
    const signer = host.api.getSigner(source);
    await signer?.signEvent({ kind: 1, content: 'hi', tags: [], created_at: 1 });
    expect(opts.confirm).toHaveBeenCalledWith(expect.objectContaining({ action: 'sign', source }));
  });

  it('shows the plaintext only to the napplet that asked for the encryption', async () => {
    const opts = options();
    const host = createShellHost(opts);
    const b = base();
    (b.nip44.encrypt as ReturnType<typeof vi.fn>).mockResolvedValue('plain-looking-cipher');
    host.login(b, PUBKEY, {});
    await host.api.getSigner(source)?.nip44.encrypt('e'.repeat(64), 'secret');
    expect(opts.confirm).not.toHaveBeenCalled();

    const event = { kind: 4, content: 'plain-looking-cipher', tags: [], created_at: 1 };
    // 別の napplet が同じ文字列を署名させても、暗号化記録は使われない。
    const other = { ...source, windowId: 'w:2' };
    await host.api.getSigner(other)?.signEvent(event);
    expect(opts.confirm).toHaveBeenLastCalledWith({ action: 'sign', source: other, event });

    // 同じ napplet なら（新しい signer オブジェクトでも）平文付きで確認する。
    await host.api.getSigner(source)?.signEvent(event);
    expect(opts.confirm).toHaveBeenLastCalledWith(
      expect.objectContaining({
        source,
        encryption: expect.objectContaining({ plaintext: 'secret' }),
      })
    );
  });

  it('forgets a removed napplet’s encryption records and tells the shell', async () => {
    const opts = { ...options(), onForgetNapplet: vi.fn() };
    const host = createShellHost(opts);
    const b = base();
    (b.nip44.encrypt as ReturnType<typeof vi.fn>).mockResolvedValue('plain-looking-cipher');
    host.login(b, PUBKEY, {});
    await host.api.getSigner(source)?.nip44.encrypt('e'.repeat(64), 'secret');
    host.api.forgetNapplet(source.windowId);
    expect(opts.onForgetNapplet).toHaveBeenCalledWith(source.windowId);
    const event = { kind: 4, content: 'plain-looking-cipher', tags: [], created_at: 1 };
    await host.api.getSigner(source)?.signEvent(event);
    expect(opts.confirm).toHaveBeenLastCalledWith({ action: 'sign', source, event });
  });

  it('cancels pending confirmations of every napplet on logout', () => {
    const opts = { ...options(), onForgetNapplet: vi.fn() };
    const host = createShellHost(opts);
    host.login(base(), PUBKEY, {});
    host.api.getSigner(source);
    host.api.getSigner({ ...source, windowId: 'w:2' });
    host.logout();
    expect(opts.onForgetNapplet).toHaveBeenCalledWith('w:1');
    expect(opts.onForgetNapplet).toHaveBeenCalledWith('w:2');
  });

  it('does not open the next confirmation until the previous signature has finished', async () => {
    // 確認ダイアログが nosskey の同意 overlay の上に重ならないことの回帰テスト。
    let finishFirstSign: () => void = () => {};
    const b = base();
    (b.signEvent as ReturnType<typeof vi.fn>).mockImplementationOnce(
      (event) =>
        new Promise((resolve) => {
          finishFirstSign = () =>
            resolve({ ...event, id: '1'.repeat(64), pubkey: PUBKEY, sig: '2'.repeat(128) });
        })
    );
    const opts = options();
    const host = createShellHost(opts);
    host.login(b, PUBKEY, {});
    const event = { kind: 1, content: 'hi', tags: [], created_at: 1 };
    const first = host.api.getSigner(source)?.signEvent(event);
    const second = host.api
      .getSigner({ ...source, windowId: 'w:2' })
      ?.signEvent({ ...event, content: 'second' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(opts.confirm).toHaveBeenCalledTimes(1);
    finishFirstSign();
    await first;
    await second;
    expect(opts.confirm).toHaveBeenCalledTimes(2);
  });

  it('rejects a removed napplet’s queued signer requests without asking', async () => {
    let finishFirstSign: () => void = () => {};
    const b = base();
    (b.signEvent as ReturnType<typeof vi.fn>).mockImplementationOnce(
      (event) =>
        new Promise((resolve) => {
          finishFirstSign = () =>
            resolve({ ...event, id: '1'.repeat(64), pubkey: PUBKEY, sig: '2'.repeat(128) });
        })
    );
    const opts = options();
    const host = createShellHost(opts);
    host.login(b, PUBKEY, {});
    const event = { kind: 1, content: 'hi', tags: [], created_at: 1 };
    const first = host.api.getSigner({ ...source, windowId: 'w:2' })?.signEvent(event);
    const queued = host.api
      .getSigner(source)
      ?.signEvent(event)
      .catch((error: unknown) => error);
    await new Promise((resolve) => setTimeout(resolve, 0));
    host.api.forgetNapplet(source.windowId);
    finishFirstSign();
    await first;
    expect(String(await queued)).toMatch(/removed/);
    expect(opts.confirm).toHaveBeenCalledTimes(1);
  });

  describe('signer operation queue', () => {
    /** 外から終わらせられる signEvent / encrypt を持つ base を作る。 */
    function gatedBase() {
      const gates: (() => void)[] = [];
      const b = base();
      const gate = <T>(value: T) =>
        new Promise<T>((resolve) => {
          gates.push(() => resolve(value));
        });
      (b.nip44.encrypt as ReturnType<typeof vi.fn>).mockImplementation(() =>
        gate('plain-looking-cipher')
      );
      return { b, openNext: () => gates.shift()?.() };
    }
    const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
    const event = { kind: 1, content: 'hi', tags: [], created_at: 1 };

    it('never drops the signature of an accepted encryption, even when the napplet floods publishes', async () => {
      const { b, openNext } = gatedBase();
      const opts = options();
      const host = createShellHost(opts);
      host.login(b, PUBKEY, {});
      const signer = host.api.getSigner(source);
      if (!signer) throw new Error('no signer');

      const ciphertext = signer.nip44.encrypt('e'.repeat(64), 'secret');
      await tick();
      // 暗号化の最中に publish を上限まで積む。
      const floods = Array.from({ length: MAX_QUEUED_SIGNER_OPERATIONS }, () =>
        signer.signEvent(event).catch((error: unknown) => error)
      );
      openNext();
      // runtime と同じく、暗号化のあとで同じ暗号文に署名する。
      const signed = signer.signEvent({ ...event, kind: 4, content: await ciphertext });
      await expect(signed).resolves.toMatchObject({ content: 'plain-looking-cipher' });
      // 上限を外れた署名でも、確認には暗号化前の平文が渡る。
      expect(opts.confirm).toHaveBeenLastCalledWith(
        expect.objectContaining({
          encryption: expect.objectContaining({ plaintext: 'secret' }),
        })
      );
      await Promise.all(floods);
      // 暗号化の記録が残らず、次の暗号化も受け付けられる。
      const next = signer.nip44.encrypt('e'.repeat(64), 'again');
      await tick();
      openNext();
      await expect(next).resolves.toBe('plain-looking-cipher');
    });

    it('queues only one encryption per napplet and rejects the rest without asking nosskey', async () => {
      const { b, openNext } = gatedBase();
      const host = createShellHost(options());
      host.login(b, PUBKEY, {});
      const signer = host.api.getSigner(source);
      const first = signer?.nip44.encrypt('e'.repeat(64), 'one');
      await expect(signer?.nip04.encrypt('e'.repeat(64), 'two')).rejects.toThrow(/still pending/);
      expect(b.nip04.encrypt).not.toHaveBeenCalled();
      await tick();
      openNext();
      await first;
      expect(b.nip44.encrypt).toHaveBeenCalledTimes(1);
    });

    it('rejects publishes beyond the per-napplet limit', async () => {
      let release: () => void = () => {};
      const b = base();
      (b.signEvent as ReturnType<typeof vi.fn>).mockImplementationOnce(
        (e) =>
          new Promise((resolve) => {
            release = () =>
              resolve({ ...e, id: '1'.repeat(64), pubkey: PUBKEY, sig: '2'.repeat(128) });
          })
      );
      const host = createShellHost(options());
      host.login(b, PUBKEY, {});
      const signer = host.api.getSigner(source);
      if (!signer) throw new Error('no signer');
      const accepted = Array.from({ length: MAX_QUEUED_SIGNER_OPERATIONS }, () =>
        signer.signEvent(event)
      );
      await expect(signer.signEvent(event)).rejects.toThrow(/too many/);
      await tick();
      release();
      await Promise.all(accepted);
    });

    it('rejects queued requests on logout without asking', async () => {
      let release: () => void = () => {};
      const b = base();
      (b.signEvent as ReturnType<typeof vi.fn>).mockImplementationOnce(
        (e) =>
          new Promise((resolve) => {
            release = () =>
              resolve({ ...e, id: '1'.repeat(64), pubkey: PUBKEY, sig: '2'.repeat(128) });
          })
      );
      const opts = options();
      const host = createShellHost(opts);
      host.login(b, PUBKEY, {});
      const first = host.api.getSigner(source)?.signEvent(event);
      const queued = host.api
        .getSigner({ ...source, windowId: 'w:2' })
        ?.signEvent(event)
        .catch((error: unknown) => error);
      await tick();
      host.logout();
      release();
      await first;
      expect(String(await queued)).toMatch(/removed/);
      expect(opts.confirm).toHaveBeenCalledTimes(1);
    });

    it('runs shell-own operations in the same queue as napplet requests', async () => {
      let release: () => void = () => {};
      let signFinished = false;
      const b = base();
      (b.signEvent as ReturnType<typeof vi.fn>).mockImplementationOnce(
        (e) =>
          new Promise((resolve) => {
            release = () => {
              signFinished = true;
              resolve({ ...e, id: '1'.repeat(64), pubkey: PUBKEY, sig: '2'.repeat(128) });
            };
          })
      );
      const host = createShellHost(options());
      host.login(b, PUBKEY, {});
      const first = host.api.getSigner(source)?.signEvent(event);
      let ranAfterSign: boolean | undefined;
      const own = host.runExclusive(async () => {
        ranAfterSign = signFinished;
      });
      await tick();
      expect(ranAfterSign).toBeUndefined();
      release();
      await Promise.all([first, own]);
      expect(ranAfterSign).toBe(true);
    });

    it('lets the napplet encrypt again after its queued ciphertext signature is dropped on logout', async () => {
      let release: () => void = () => {};
      const b = base();
      (b.nip44.encrypt as ReturnType<typeof vi.fn>).mockResolvedValue('plain-looking-cipher');
      const host = createShellHost(options());
      host.login(b, PUBKEY, {});
      const signer = host.api.getSigner(source);
      if (!signer) throw new Error('no signer');
      const ciphertext = await signer.nip44.encrypt('e'.repeat(64), 'secret');
      // 別の napplet の署名で順番待ちを塞ぎ、その後ろに暗号文の署名を積む。
      (b.signEvent as ReturnType<typeof vi.fn>).mockImplementationOnce(
        (e) =>
          new Promise((resolve) => {
            release = () =>
              resolve({ ...e, id: '1'.repeat(64), pubkey: PUBKEY, sig: '2'.repeat(128) });
          })
      );
      const blocking = host.api.getSigner({ ...source, windowId: 'w:2' })?.signEvent(event);
      const dropped = signer
        .signEvent({ ...event, kind: 4, content: ciphertext })
        .catch((error: unknown) => error);
      await tick();
      host.logout();
      release();
      await blocking;
      expect(String(await dropped)).toMatch(/removed/);
      host.login(b, PUBKEY, {});
      await expect(
        host.api.getSigner(source)?.nip44.encrypt('e'.repeat(64), 'again')
      ).resolves.toBe('plain-looking-cipher');
    });
  });
});
