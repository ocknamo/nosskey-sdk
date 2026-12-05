/**
 * shell 独自の確認ダイアログ。どの napplet（dTag と artifact ハッシュ）が
 * 何を求めているかを示す。要求は 1 件ずつ順番に表示する。
 * 表示はすべて textContent で行い、napplet 由来の文字列を HTML として扱わない。
 */
import type { Confirm, ConfirmRequest } from './signer.js';

export interface ConfirmDialogElements {
  dialog: HTMLDialogElement;
  title: HTMLElement;
  napplet: HTMLElement;
  details: HTMLPreElement;
  allow: HTMLButtonElement;
  deny: HTMLButtonElement;
}

/** 確認ダイアログに表示する本文を組み立てる（テスト用に分離）。 */
export function describeRequest(request: ConfirmRequest): { title: string; details: string } {
  if (request.action === 'sign') {
    const { event } = request;
    return {
      title: `kind ${event.kind} のイベントに署名して送信しますか？`,
      details: JSON.stringify(
        { kind: event.kind, content: event.content, tags: event.tags },
        null,
        2
      ),
    };
  }
  return {
    title: `${request.scheme} で暗号化して送信しますか？`,
    details: JSON.stringify(
      { recipient: request.peerPubkey, plaintext: request.plaintext },
      null,
      2
    ),
  };
}

/** napplet の identity を短く表示する。 */
export function describeSource(request: ConfirmRequest): string {
  const { dTag, aggregateHash } = request.source;
  return `${dTag}（artifact ${aggregateHash.slice(0, 16)}…）`;
}

export function createConfirmDialog(el: ConfirmDialogElements): Confirm {
  let queue: Promise<unknown> = Promise.resolve();

  const ask = (request: ConfirmRequest): Promise<boolean> =>
    new Promise<boolean>((resolve) => {
      const { title, details } = describeRequest(request);
      el.title.textContent = title;
      el.napplet.textContent = describeSource(request);
      el.details.textContent = details;

      const finish = (answer: boolean) => {
        el.allow.removeEventListener('click', onAllow);
        el.deny.removeEventListener('click', onDeny);
        el.dialog.removeEventListener('cancel', onCancel);
        if (el.dialog.open) el.dialog.close();
        resolve(answer);
      };
      const onAllow = () => finish(true);
      const onDeny = () => finish(false);
      // Escape は拒否として扱う。
      const onCancel = (event: Event) => {
        event.preventDefault();
        finish(false);
      };
      el.allow.addEventListener('click', onAllow);
      el.deny.addEventListener('click', onDeny);
      el.dialog.addEventListener('cancel', onCancel);
      el.dialog.showModal();
      // 初期フォーカスは拒否側に置く。
      el.deny.focus();
    });

  return (request) => {
    const next = queue.then(() => ask(request));
    queue = next.catch(() => undefined);
    return next;
  };
}
