import { resolveShellEnvironment } from '@kehto/shell';
import { describe, expect, it, vi } from 'vitest';
import type { Nip5dSigner, ShellHostApi } from '../contract.js';
import {
  createIdentitySignerSource,
  createStageAdapter,
  DISABLED_DOMAINS,
  wrapSigner,
} from './adapter.js';
import type { PoolLike } from './relay-pool.js';

const PUBKEY = 'a'.repeat(64);

function host(overrides: Partial<ShellHostApi> = {}): ShellHostApi {
  return {
    getUserPubkey: () => PUBKEY,
    getRelayMap: () => ({ 'wss://r': { read: true, write: true } }),
    getReadRelays: () => ['wss://r'],
    getWriteRelays: () => ['wss://r'],
    getSigner: vi.fn(() => null),
    forgetNapplet: vi.fn(),
    log: vi.fn(),
    onIdentityChanged: () => () => {},
    ...overrides,
  };
}

const pool = { subscribeMany: vi.fn(), publish: vi.fn(() => []) } as unknown as PoolLike;

describe('wrapSigner', () => {
  it('re-throws errors from another realm as this realm’s Error, keeping the message', async () => {
    // 別 realm の例外を模して、Error を継承しない例外オブジェクトを投げる。
    const foreign = { name: 'SignerDeniedError', message: 'signing denied by shell user' };
    const inner = {
      signEvent: vi.fn(async () => {
        throw foreign;
      }),
    } as unknown as Nip5dSigner;
    const error = await wrapSigner(inner)
      .signEvent({ kind: 1, content: '', tags: [], created_at: 1 })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe('signing denied by shell user');
  });

  it('passes results through', async () => {
    const inner = {
      nip44: { encrypt: vi.fn(async () => 'cipher'), decrypt: vi.fn() },
    } as unknown as Nip5dSigner;
    await expect(wrapSigner(inner).nip44.encrypt('p', 'm')).resolves.toBe('cipher');
  });
});

describe('createIdentitySignerSource', () => {
  it('returns the same object while the account is unchanged (kehto compares identity)', async () => {
    let pubkey: string | null = PUBKEY;
    const get = createIdentitySignerSource(host({ getUserPubkey: () => pubkey }));
    const first = get();
    expect(get()).toBe(first);
    await expect(first?.getPublicKey()).resolves.toBe(PUBKEY);

    pubkey = 'b'.repeat(64);
    const second = get();
    expect(second).not.toBe(first);
    await expect(second?.getPublicKey()).resolves.toBe(pubkey);

    pubkey = null;
    expect(get()).toBeNull();
  });
});

describe('createStageAdapter', () => {
  it('exposes only shell, identity and relay', () => {
    const adapter = createStageAdapter({
      host: host(),
      pool,
      resolveSource: () => undefined,
      onRevoked: vi.fn(),
      log: vi.fn(),
    });
    expect(adapter.capabilities?.disabledDomains).toEqual(DISABLED_DOMAINS);
    expect(Object.keys(adapter.services ?? {}).sort()).toEqual(['identity', 'relay']);
    // kehto が実際に組み立てる環境で確かめる（定数の比較だけにしない）。
    const environment = resolveShellEnvironment(adapter, { dTag: 'n', aggregateHash: 'h' });
    expect([...environment.capabilities.domains].sort()).toEqual(['identity', 'relay', 'shell']);
  });

  it('narrows to the allowlist even if kehto offers more domains', () => {
    const adapter = createStageAdapter({
      host: host(),
      pool,
      resolveSource: () => undefined,
      onRevoked: vi.fn(),
      log: vi.fn(),
    });
    const narrowed = adapter.capabilities?.resolveEnvironment?.(
      { dTag: 'n', aggregateHash: 'h' },
      { domains: ['shell', 'relay', 'identity', 'future-domain'], services: ['relay', 'x'] }
    );
    expect(narrowed).toEqual({ domains: ['shell', 'relay', 'identity'], services: ['relay'] });
    expect(adapter.aclDefaultPolicy).toBe('permissive');
  });

  it('gives no signer for an unknown napplet window', () => {
    const h = host();
    const log = vi.fn();
    const adapter = createStageAdapter({
      host: h,
      pool,
      resolveSource: () => undefined,
      onRevoked: vi.fn(),
      log,
    });
    expect(adapter.auth.getSigner('unknown')).toBeNull();
    expect(adapter.auth.getSigner()).toBeNull();
    expect(h.getSigner).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalled();
  });

  it('borrows the shell signer with the napplet identity', () => {
    const signer = {} as Nip5dSigner;
    const h = host({ getSigner: vi.fn(() => signer) });
    const source = { windowId: 'w:1', dTag: 'n', aggregateHash: 'h' };
    const adapter = createStageAdapter({
      host: h,
      pool,
      resolveSource: (id) => (id === 'w:1' ? source : undefined),
      onRevoked: vi.fn(),
      log: vi.fn(),
    });
    expect(adapter.auth.getSigner('w:1')).not.toBeNull();
    expect(h.getSigner).toHaveBeenCalledWith(source);
    expect(adapter.auth.getUserPubkey()).toBe(PUBKEY);
  });
});
