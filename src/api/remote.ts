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


import { reactive } from "vue";
import type { RemoteTarget } from "../types";

export const remoteState = reactive({
  ready: false,
  activeId: "local",
  targets: [] as RemoteTarget[],
});

export function remoteActive(): boolean {
  return remoteState.ready && remoteState.activeId !== "local";
}

export function activeTarget(): RemoteTarget | undefined {
  return remoteState.targets.find((t) => t.id === remoteState.activeId);
}

export function activeTargetName(): string {
  return activeTarget()?.alias || "本机";
}


export async function refreshRemoteState(): Promise<void> {
  const bridge = window.agenthub;
  if (!bridge) return;
  try {
    const r = (await bridge.invoke("remote_targets_list")) as { activeId?: string; targets?: RemoteTarget[] } | null;
    if (r && Array.isArray(r.targets)) {
      remoteState.activeId = String(r.activeId || "local");
      remoteState.targets = r.targets;
      remoteState.ready = true;
    }
  } catch {

  }
}
