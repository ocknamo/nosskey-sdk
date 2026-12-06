/**
 * shell 全体で signer の操作（署名・暗号化）を 1 件ずつ順番に実行するキュー。
 *
 * shell の確認ダイアログ（`<dialog>.showModal()`）は top layer に出るため、
 * nosskey の同意 overlay（z-index のある通常の要素）と同時に開くと overlay が
 * 下に隠れて操作できなくなる。操作を直列化し、確認 → nosskey の同意 → 次の要求、
 * の順で 1 つずつ進めることで重なりを防ぐ。
 *
 * - napplet（key）ごとの待ち件数に上限を設け、超えた要求はすぐに拒否する。
 * - cancel(key) すると、その napplet のまだ始まっていない要求は拒否で終わる。
 */
export interface RunOptions {
  /**
   * 待ち件数の上限を適用しない。すでに受け付けた操作の続き（publishEncrypted の
   * 暗号化に続く署名など）に使い、途中で捨てられないようにする。
   */
  bypassLimit?: boolean;
}

export interface SerialQueue {
  /** task を順番待ちに入れ、自分の番が来たら実行する。 */
  run<T>(key: string, task: () => Promise<T>, options?: RunOptions): Promise<T>;
  /** key のまだ始まっていない要求を拒否で終わらせる（走っている要求には効かない）。 */
  cancel(key: string): void;
  /** すべての key のまだ始まっていない要求を拒否で終わらせる。 */
  cancelAll(): void;
}

export class SerialQueueRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SerialQueueRejectedError';
  }
}

/** key ごとの待ち件数を maxWaitingPerKey までに抑えた直列キューを作る。 */
export function createSerialQueue(maxWaitingPerKey: number): SerialQueue {
  let tail: Promise<unknown> = Promise.resolve();
  const waiting = new Map<string, number>();
  const generations = new Map<string, number>();
  let globalGeneration = 0;

  const generationOf = (key: string) => generations.get(key) ?? 0;

  return {
    run(key, task, options = {}) {
      const count = waiting.get(key) ?? 0;
      if (!options.bypassLimit && count >= maxWaitingPerKey) {
        return Promise.reject(
          new SerialQueueRejectedError('too many pending signer requests from this napplet')
        );
      }
      waiting.set(key, count + 1);
      const generation = generationOf(key);
      const global = globalGeneration;
      const result = tail.then(() => {
        const left = (waiting.get(key) ?? 1) - 1;
        if (left > 0) waiting.set(key, left);
        else waiting.delete(key);
        if (generationOf(key) !== generation || globalGeneration !== global) {
          throw new SerialQueueRejectedError('napplet was removed before its request ran');
        }
        return task();
      });
      // 失敗しても後ろの要求は進める。
      tail = result.catch(() => undefined);
      return result;
    },
    cancel(key) {
      generations.set(key, generationOf(key) + 1);
    },
    cancelAll() {
      globalGeneration += 1;
      generations.clear();
    },
  };
}
