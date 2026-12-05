// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import {
  type ConfirmDialogElements,
  createConfirmDialog,
  describeRequest,
  MAX_PENDING_PER_NAPPLET,
} from './confirm-dialog.js';
import type { ConfirmRequest } from './signer.js';

const NOW = 1_700_000_000;
const source = { windowId: 'w:1', dTag: 'napplet', aggregateHash: '0123456789abcdef'.repeat(4) };
const signRequest: ConfirmRequest = {
  action: 'sign',
  source,
  event: { kind: 1, content: '<img src=x onerror=alert(1)>', tags: [], created_at: NOW },
};

function setup(): ConfirmDialogElements {
  document.body.innerHTML = `
    <dialog id="d"><h2 id="t"></h2><code id="n"></code><pre id="p"></pre>
      <button id="deny"></button><button id="allow"></button></dialog>`;
  const dialog = document.getElementById('d') as HTMLDialogElement;
  // happy-dom の showModal / close は open 属性だけを扱えれば十分。
  dialog.showModal = function () {
    this.setAttribute('open', '');
  };
  dialog.close = function () {
    this.removeAttribute('open');
  };
  return {
    dialog,
    title: document.getElementById('t') as HTMLElement,
    napplet: document.getElementById('n') as HTMLElement,
    details: document.getElementById('p') as HTMLPreElement,
    allow: document.getElementById('allow') as HTMLButtonElement,
    deny: document.getElementById('deny') as HTMLButtonElement,
  };
}

describe('describeRequest', () => {
  it('shows kind, created_at, tags and content for a plain signature', () => {
    const { title, details } = describeRequest(
      { ...signRequest, event: { ...signRequest.event, tags: [['p', 'x']] } },
      NOW
    );
    expect(title).toContain('kind 1');
    expect(details).toContain('onerror');
    expect(details).toContain(String(NOW));
    expect(details).toContain('"p"');
    expect(details).not.toContain('warning');
  });

  it('shows the whole event plus recipient and plaintext for an encrypted publish', () => {
    const { title, details } = describeRequest(
      {
        action: 'sign',
        source,
        event: { kind: 3, content: 'CIPHERTEXT', tags: [['p', 'attacker']], created_at: NOW },
        encryption: { scheme: 'nip04', peerPubkey: 'e'.repeat(64), plaintext: 'secret' },
      },
      NOW
    );
    // kind を差し替えられても、確認でそのまま見える。
    expect(title).toContain('kind 3');
    expect(title).toContain('nip04');
    expect(details).toContain('attacker');
    expect(details).toContain('secret');
    expect(details).toContain('e'.repeat(64));
    expect(details).not.toContain('CIPHERTEXT');
  });

  it('warns when created_at is far from now', () => {
    const { details } = describeRequest(
      { ...signRequest, event: { ...signRequest.event, created_at: NOW + 365 * 24 * 3600 } },
      NOW
    );
    expect(details).toContain('warning');
  });
});

describe('createConfirmDialog', () => {
  let el: ConfirmDialogElements;
  beforeEach(() => {
    el = setup();
  });

  it('resolves true on allow and shows napplet text as text, not HTML', async () => {
    const { confirm } = createConfirmDialog(el);
    const answer = confirm(signRequest);
    expect(el.dialog.hasAttribute('open')).toBe(true);
    expect(el.details.querySelector('img')).toBeNull();
    expect(el.napplet.textContent).toContain('napplet');
    expect(document.activeElement).toBe(el.deny);
    el.allow.click();
    await expect(answer).resolves.toBe(true);
    expect(el.dialog.hasAttribute('open')).toBe(false);
  });

  it('resolves false on deny and on Escape (cancel)', async () => {
    const { confirm } = createConfirmDialog(el);
    const first = confirm(signRequest);
    el.deny.click();
    await expect(first).resolves.toBe(false);

    const second = confirm(signRequest);
    el.dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    await expect(second).resolves.toBe(false);
  });

  it('shows queued requests one at a time', async () => {
    const { confirm } = createConfirmDialog(el);
    const first = confirm(signRequest);
    const second = confirm({ ...signRequest, event: { ...signRequest.event, kind: 7 } });
    expect(el.title.textContent).toContain('kind 1');
    el.allow.click();
    await expect(first).resolves.toBe(true);
    expect(el.title.textContent).toContain('kind 7');
    el.deny.click();
    await expect(second).resolves.toBe(false);
  });

  it('denies requests beyond the per-napplet limit without showing them', async () => {
    const { confirm } = createConfirmDialog(el);
    const accepted = Array.from({ length: MAX_PENDING_PER_NAPPLET }, () => confirm(signRequest));
    await expect(confirm(signRequest)).resolves.toBe(false);
    // 別の napplet の要求は数に含めない。
    const other = confirm({ ...signRequest, source: { ...source, windowId: 'w:2' } });
    for (let i = 0; i < accepted.length; i++) el.allow.click();
    await expect(Promise.all(accepted)).resolves.toEqual(Array(MAX_PENDING_PER_NAPPLET).fill(true));
    el.allow.click();
    await expect(other).resolves.toBe(true);
  });

  it('denies a removed napplet’s shown and queued requests, then moves on', async () => {
    const { confirm, cancelWindow } = createConfirmDialog(el);
    const shown = confirm(signRequest);
    const queued = confirm(signRequest);
    const other = confirm({ ...signRequest, source: { ...source, windowId: 'w:2' } });
    cancelWindow('w:1');
    await expect(shown).resolves.toBe(false);
    await expect(queued).resolves.toBe(false);
    expect(el.dialog.hasAttribute('open')).toBe(true);
    el.allow.click();
    await expect(other).resolves.toBe(true);
  });

  it('denies a request it cannot display and keeps the queue moving', async () => {
    const { confirm } = createConfirmDialog(el);
    const first = confirm(signRequest);
    const broken = confirm({
      ...signRequest,
      event: { ...signRequest.event, created_at: Number.NaN },
    });
    const third = confirm({ ...signRequest, source: { ...source, windowId: 'w:2' } });
    el.allow.click();
    await expect(first).resolves.toBe(true);
    await expect(broken).resolves.toBe(false);
    expect(el.dialog.hasAttribute('open')).toBe(true);
    el.allow.click();
    await expect(third).resolves.toBe(true);
  });
});
