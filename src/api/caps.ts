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

export type CommandMode = "read" | "write" | "deny";

export interface CommandCaps {
  mode: CommandMode;
  reason?: string;
}

export interface Caps {
  platform: string;
  version: string;
  modules: string[];
  features: Record<string, boolean>;
  commands: Record<string, CommandCaps>;
}

let caps: Caps | null = null;

export function isWebTransport(): boolean {
  return caps !== null;
}


export async function probeCaps(): Promise<Caps | null> {
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 3000);
    const res = await fetch("/api/capabilities", { signal: ctl.signal });
    clearTimeout(timer);
    if (!res.ok) return null;
    const data = (await res.json()) as Partial<Caps> & { ok?: boolean };
    if (!data || data.ok !== true || !Array.isArray(data.modules) || !data.commands) return null;
    caps = data as Caps;
    return caps;
  } catch {
    return null;
  }
}

export function moduleEnabled(key: string): boolean {
  return !caps || caps.modules.includes(key);
}


export function commandMode(cmd: string): CommandMode | undefined {
  return caps?.commands[cmd]?.mode;
}


export function denyReason(cmd: string): string | null {
  const c = caps?.commands[cmd];
  return c && c.mode === "deny" ? c.reason || "该操作在容器形态不可用" : null;
}
