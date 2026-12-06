import { describe, expect, it } from 'vitest';
import { createSerialQueue, SerialQueueRejectedError } from './serial-queue.js';

/** 外から resolve できる Promise。 */
function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('createSerialQueue', () => {
  it('runs tasks one at a time, across keys, in arrival order', async () => {
    const queue = createSerialQueue(3);
    const order: string[] = [];
    const first = deferred();
    const a = queue.run('w:1', async () => {
      order.push('a:start');
      await first.promise;
      order.push('a:end');
    });
    const b = queue.run('w:2', async () => {
      order.push('b');
    });
    await flush();
    expect(order).toEqual(['a:start']);
    first.resolve();
    await Promise.all([a, b]);
    expect(order).toEqual(['a:start', 'a:end', 'b']);
  });

  it('keeps going after a task fails', async () => {
    const queue = createSerialQueue(3);
    await expect(
      queue.run('w:1', async () => {
        throw new Error('boom');
      })
    ).rejects.toThrow('boom');
    await expect(queue.run('w:1', async () => 'ok')).resolves.toBe('ok');
  });

  it('rejects immediately beyond the per-key waiting limit', async () => {
    const queue = createSerialQueue(2);
    const gate = deferred();
    const first = queue.run('w:1', () => gate.promise);
    const second = queue.run('w:1', async () => 'second');
    await expect(queue.run('w:1', async () => 'third')).rejects.toBeInstanceOf(
      SerialQueueRejectedError
    );
    // 別の key は数に含めない。
    const other = queue.run('w:2', async () => 'other');
    gate.resolve();
    await first;
    await expect(second).resolves.toBe('second');
    await expect(other).resolves.toBe('other');
    // 待ちが捌けたら、また受け付ける。
    await expect(queue.run('w:1', async () => 'again')).resolves.toBe('again');
  });

  it('drops a cancelled key’s queued tasks without running them', async () => {
    const queue = createSerialQueue(3);
    const gate = deferred();
    let ran = false;
    const running = queue.run('w:1', () => gate.promise);
    const queued = queue
      .run('w:1', async () => {
        ran = true;
      })
      .catch((error: unknown) => error);
    const other = queue.run('w:2', async () => 'other');
    // 先頭の要求が走り始めてから取り消す（始まっていない要求だけが落ちる）。
    await flush();
    queue.cancel('w:1');
    gate.resolve();
    await running;
    expect(await queued).toBeInstanceOf(SerialQueueRejectedError);
    expect(ran).toBe(false);
    await expect(other).resolves.toBe('other');
    // 取り消し後に来た要求は通常どおり動く。
    await expect(queue.run('w:1', async () => 'new')).resolves.toBe('new');
  });

  it('drops every queued task on cancelAll', async () => {
    const queue = createSerialQueue(3);
    const gate = deferred();
    const running = queue.run('w:1', () => gate.promise);
    const a = queue.run('w:1', async () => 'a').catch((error: unknown) => error);
    const b = queue.run('w:2', async () => 'b').catch((error: unknown) => error);
    await flush();
    queue.cancelAll();
    gate.resolve();
    await running;
    expect(await a).toBeInstanceOf(SerialQueueRejectedError);
    expect(await b).toBeInstanceOf(SerialQueueRejectedError);
    await expect(queue.run('w:1', async () => 'after')).resolves.toBe('after');
  });

  it('lets a continuation of an accepted operation through even when the key is at its limit', async () => {
    const queue = createSerialQueue(1);
    const gate = deferred();
    const first = queue.run('w:1', () => gate.promise);
    await expect(queue.run('w:1', async () => 'over')).rejects.toBeInstanceOf(
      SerialQueueRejectedError
    );
    const continuation = queue.run('w:1', async () => 'continued', { bypassLimit: true });
    gate.resolve();
    await first;
    await expect(continuation).resolves.toBe('continued');
  });
});
