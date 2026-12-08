/**
 * ============================================================
 *  作者：沐晖
 *  日期：2026-10-22
 *  版权声明：本代码归沐晖所有。
 *    · 禁止滥用本人代码（含用于违法违规、恶意攻击、侵犯他人权益等用途）；
 *    · 禁止在未经本人授权的情况下直接搬运本代码（含复制、转载、用于商业项目）。
 *    此注释为版权与授权声明，禁止删除。
 * ============================================================
 */

export function coalesceAsync(fn: () => Promise<unknown> | void, minIntervalMs = 800): (() => void) & { cancel: () => void } {
  let running = false;
  let queued = false;
  let lastStart = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function run() {
    running = true;
    lastStart = Date.now();
    try {
      await fn();
    } catch {

    } finally {
      running = false;
      if (queued) {
        queued = false;
        schedule();
      }
    }
  }

  function schedule() {
    const wait = Math.max(0, minIntervalMs - (Date.now() - lastStart));
    if (wait === 0) {
      void run();
      return;
    }
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      void run();
    }, wait);
  }

  const trigger = (() => {
    if (running) {
      queued = true;
      return;
    }
    if (timer) return;
    schedule();
  }) as (() => void) & { cancel: () => void };

  trigger.cancel = () => {
    queued = false;
    if (timer) clearTimeout(timer);
    timer = undefined;
  };

  return trigger;
}
