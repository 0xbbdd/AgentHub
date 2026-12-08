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

import { getToken } from "./web-transport";

type Listener = (payload: unknown) => void;

const listeners = new Set<Listener>();
let ctl: AbortController | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryMs = 1000;
let running = false;

function stopStream() {
  running = false;
  if (retryTimer !== null) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  try {
    ctl?.abort();
  } catch {

  }
  ctl = null;
}

async function runStream() {
  if (!running || listeners.size === 0) return;
  ctl = new AbortController();
  let authFailed = false;
  try {
    const token = getToken();
    const res = await fetch("/api/events", {
      headers: token ? { authorization: `Bearer ${token}` } : {},
      signal: ctl.signal,
    });
    if (res.status === 401) {
      authFailed = true;
      throw new Error("HTTP 401");
    }
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    retryMs = 1000;
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let cut;
      while ((cut = buf.indexOf("\n\n")) >= 0) {
        const frame = buf.slice(0, cut);
        buf = buf.slice(cut + 2);
        for (const line of frame.split("\n")) {
          if (!line.startsWith("data:")) continue;
          let payload: unknown;
          try {
            payload = JSON.parse(line.slice(5).trim());
          } catch {
            continue;
          }
          for (const fn of [...listeners]) {
            try {
              fn(payload);
            } catch {

            }
          }
        }
      }
    }
  } catch {

  } finally {
    ctl = null;
  }
  if (!running || listeners.size === 0 || authFailed) {
    running = false;
    return;
  }
  const wait = retryMs;
  retryMs = Math.min(retryMs * 2, 30000);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void runStream();
  }, wait);
}

export function subscribeWebEvents(cb: Listener): () => void {
  listeners.add(cb);
  if (!running) {
    running = true;
    retryMs = 1000;
    void runStream();
  }
  return () => {
    listeners.delete(cb);
    if (listeners.size === 0) stopStream();
  };
}
