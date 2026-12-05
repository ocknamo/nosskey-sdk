// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import {
  type ConfirmDialogElements,
  createConfirmDialog,
  describeRequest,
} from './confirm-dialog.js';
import type { ConfirmRequest } from './signer.js';

const source = { windowId: 'w:1', dTag: 'napplet', aggregateHash: '0123456789abcdef'.repeat(4) };
const signRequest: ConfirmRequest = {
  action: 'sign',
  source,
  event: { kind: 1, content: '<img src=x onerror=alert(1)>', tags: [], created_at: 1 },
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
  it('describes signing with kind and content', () => {
    const { title, details } = describeRequest(signRequest);
    expect(title).toContain('kind 1');
    expect(details).toContain('onerror');
  });

  it('describes encryption with scheme, recipient and plaintext', () => {
    const { title, details } = describeRequest({
      action: 'encrypt',
      source,
      scheme: 'nip04',
      peerPubkey: 'e'.repeat(64),
      plaintext: 'secret',
    });
    expect(title).toContain('nip04');
    expect(details).toContain('secret');
    expect(details).toContain('e'.repeat(64));
  });
});

describe('createConfirmDialog', () => {
  let el: ConfirmDialogElements;
  beforeEach(() => {
    el = setup();
  });

  it('resolves true on allow and shows napplet text as text, not HTML', async () => {
    const confirm = createConfirmDialog(el);
    const answer = confirm(signRequest);
    await Promise.resolve();
    expect(el.dialog.hasAttribute('open')).toBe(true);
    expect(el.details.querySelector('img')).toBeNull();
    expect(el.napplet.textContent).toContain('napplet');
    expect(document.activeElement).toBe(el.deny);
    el.allow.click();
    await expect(answer).resolves.toBe(true);
    expect(el.dialog.hasAttribute('open')).toBe(false);
  });

  it('resolves false on deny and on Escape (cancel)', async () => {
    const confirm = createConfirmDialog(el);
    const first = confirm(signRequest);
    await Promise.resolve();
    el.deny.click();
    await expect(first).resolves.toBe(false);

    const second = confirm(signRequest);
    await Promise.resolve();
    el.dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    await expect(second).resolves.toBe(false);
  });

  it('shows queued requests one at a time', async () => {
    const confirm = createConfirmDialog(el);
    const first = confirm(signRequest);
    const second = confirm({ ...signRequest, event: { ...signRequest.event, kind: 7 } });
    await Promise.resolve();
    expect(el.title.textContent).toContain('kind 1');
    el.allow.click();
    await expect(first).resolves.toBe(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(el.title.textContent).toContain('kind 7');
    el.deny.click();
    await expect(second).resolves.toBe(false);
  });
});
