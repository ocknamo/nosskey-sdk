import { describe, expect, it, vi } from 'vitest';
import type { EventTemplate, NappletSource } from '../contract.js';
import {
  type BaseSigner,
  type ConfirmRequest,
  createConfirmedSigner,
  looksLikeCiphertext,
  SignerDeniedError,
} from './signer.js';

const source: NappletSource = {
  windowId: 'w:1',
  dTag: 'test-napplet',
  aggregateHash: 'ab'.repeat(32),
};
const PUBKEY = 'f'.repeat(64);
const PEER = 'e'.repeat(64);

// 実際の NIP-44 v2 暗号文（先頭バイト 0x02 の base64）。
const NIP44_CIPHERTEXT =
  'ArsxavCptn6BuVvGvVAoWjgsLJ+JgYE0orOGtEIBVZIjpv7MT3/wuD3n1fbIx/K0uACMHm1DGSSsoaaBpddu0QE9K/c7a8zVot0CbP9nk8v7IkSjP/46nq5HwDG8Uy/2uimigmj0h840hvWOBtJIQygjYDAL4S1v4i2BfT/SVXBhAVw=';
const NIP04_CIPHERTEXT =
  '9i59o1RvckCot+2iSUVs/gTeevPpONTsTKocTTHS6c6VJKwCYX0o73Vr50/mmFEg?iv=HHumbQOaCOHn087npWNYyg==';

function createBase(ciphertext = 'cipher-from-base'): BaseSigner & {
  signEvent: ReturnType<typeof vi.fn>;
} {
  return {
    signEvent: vi.fn(async (event: Partial<EventTemplate> & { kind: number; content: string }) => ({
      ...event,
      id: '1'.repeat(64),
      pubkey: PUBKEY,
      sig: '2'.repeat(128),
    })),
    nip44: { encrypt: vi.fn(async () => ciphertext) },
    nip04: { encrypt: vi.fn(async () => ciphertext) },
  };
}

const template: EventTemplate = { kind: 1, content: 'hello', tags: [], created_at: 1_700_000_000 };

describe('looksLikeCiphertext', () => {
  it('detects NIP-44 v2 and NIP-04 payloads', () => {
    expect(looksLikeCiphertext(NIP44_CIPHERTEXT)).toBe(true);
    expect(looksLikeCiphertext(NIP04_CIPHERTEXT)).toBe(true);
  });

  it('does not flag ordinary text or short base64', () => {
    expect(looksLikeCiphertext('hello world')).toBe(false);
    expect(looksLikeCiphertext('SGVsbG8=')).toBe(false);
    expect(looksLikeCiphertext('')).toBe(false);
  });

  it('does not flag long base64 whose first byte is not the NIP-44 version', () => {
    const notVersion2 = btoa(`\x01${'a'.repeat(120)}`);
    expect(notVersion2.length).toBeGreaterThanOrEqual(132);
    expect(looksLikeCiphertext(notVersion2)).toBe(false);
  });
});

describe('createConfirmedSigner', () => {
  it('returns the cached pubkey and relays without asking the base signer', async () => {
    const base = createBase();
    const relays = { 'wss://relay.example': { read: true, write: true } };
    const confirm = vi.fn();
    const signer = createConfirmedSigner({ base, source, confirm, pubkey: PUBKEY, relays });
    await expect(signer.getPublicKey()).resolves.toBe(PUBKEY);
    await expect(signer.getRelays()).resolves.toBe(relays);
    expect(confirm).not.toHaveBeenCalled();
  });

  it('asks the shell user with the napplet identity before signing', async () => {
    const base = createBase();
    const confirm = vi.fn(async (_request: ConfirmRequest) => true);
    const signer = createConfirmedSigner({ base, source, confirm, pubkey: PUBKEY, relays: {} });
    const signed = await signer.signEvent(template);
    expect(confirm).toHaveBeenCalledWith({ action: 'sign', source, event: template });
    expect(base.signEvent).toHaveBeenCalledWith(template);
    expect(signed).toMatchObject({ kind: 1, content: 'hello', pubkey: PUBKEY });
  });

  it('never reaches nosskey when the shell user denies', async () => {
    const base = createBase();
    const signer = createConfirmedSigner({
      base,
      source,
      confirm: async () => false,
      pubkey: PUBKEY,
      relays: {},
    });
    await expect(signer.signEvent(template)).rejects.toBeInstanceOf(SignerDeniedError);
    expect(base.signEvent).not.toHaveBeenCalled();
  });

  it('refuses to sign ciphertext-looking content sent through relay.publish', async () => {
    const base = createBase();
    const confirm = vi.fn(async () => true);
    const signer = createConfirmedSigner({ base, source, confirm, pubkey: PUBKEY, relays: {} });
    await expect(
      signer.signEvent({ ...template, kind: 4, content: NIP44_CIPHERTEXT })
    ).rejects.toThrow(/ciphertext/);
    expect(confirm).not.toHaveBeenCalled();
    expect(base.signEvent).not.toHaveBeenCalled();
  });

  it('confirms publishEncrypted once: encrypt asks, the following sign of that ciphertext does not', async () => {
    const base = createBase(NIP44_CIPHERTEXT);
    const confirm = vi.fn(async (_request: ConfirmRequest) => true);
    const signer = createConfirmedSigner({ base, source, confirm, pubkey: PUBKEY, relays: {} });

    const ciphertext = await signer.nip44.encrypt(PEER, 'secret');
    expect(confirm).toHaveBeenCalledWith({
      action: 'encrypt',
      source,
      scheme: 'nip44',
      peerPubkey: PEER,
      plaintext: 'secret',
    });
    await signer.signEvent({ ...template, kind: 4, content: ciphertext });
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(base.signEvent).toHaveBeenCalledTimes(1);

    // 同じ暗号文の再署名は一度きりの免除を使い切っているので拒否される。
    await expect(signer.signEvent({ ...template, kind: 4, content: ciphertext })).rejects.toThrow(
      /ciphertext/
    );
  });

  it('does not encrypt when the shell user denies', async () => {
    const base = createBase();
    const signer = createConfirmedSigner({
      base,
      source,
      confirm: async () => false,
      pubkey: PUBKEY,
      relays: {},
    });
    await expect(signer.nip04.encrypt(PEER, 'secret')).rejects.toBeInstanceOf(SignerDeniedError);
    expect(base.nip04.encrypt).not.toHaveBeenCalled();
  });

  it('does not offer decrypt to napplets', async () => {
    const signer = createConfirmedSigner({
      base: createBase(),
      source,
      confirm: async () => true,
      pubkey: PUBKEY,
      relays: {},
    });
    await expect(signer.nip44.decrypt(PEER, NIP44_CIPHERTEXT)).rejects.toThrow(/decrypt/);
    await expect(signer.nip04.decrypt(PEER, NIP04_CIPHERTEXT)).rejects.toThrow(/decrypt/);
  });

  it('fills missing template fields before asking and signing', async () => {
    const base = createBase();
    const confirm = vi.fn(async (_request: ConfirmRequest) => true);
    const signer = createConfirmedSigner({ base, source, confirm, pubkey: PUBKEY, relays: {} });
    await signer.signEvent({ kind: 1, content: 'x' } as EventTemplate);
    const request = confirm.mock.calls[0][0];
    expect(request.action).toBe('sign');
    if (request.action === 'sign') {
      expect(request.event.tags).toEqual([]);
      expect(typeof request.event.created_at).toBe('number');
    }
  });

  it('rejects an incomplete event from the base signer', async () => {
    const base = createBase();
    base.signEvent.mockResolvedValueOnce({ kind: 1, content: 'hello' });
    const signer = createConfirmedSigner({
      base,
      source,
      confirm: async () => true,
      pubkey: PUBKEY,
      relays: {},
    });
    await expect(signer.signEvent(template)).rejects.toThrow(/incomplete/);
  });
});
