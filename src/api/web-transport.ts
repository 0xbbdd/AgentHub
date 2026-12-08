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

const TOKEN_KEY = "agenthub.adminToken";

export function getToken(): string {
  try {
    return localStorage.getItem(TOKEN_KEY) || "";
  } catch {
    return "";
  }
}

export function setToken(token: string): void {
  try {
    localStorage.setItem(TOKEN_KEY, token);
  } catch {

  }
}

export function clearToken(): void {
  try {
    localStorage.removeItem(TOKEN_KEY);
  } catch {

  }
}

let authLostReloading = false;

function handleAuthLost(): never {
  clearToken();
  if (!authLostReloading) {
    authLostReloading = true;
    window.location.reload();
  }
  throw new Error("登录已失效，请重新输入管理令牌");
}

export async function webInvoke(cmd: string, args?: Record<string, unknown>): Promise<unknown> {
  const token = getToken();
  let res: Response;
  try {
    res = await fetch("/api/rpc", {
      method: "POST",
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ cmd, args: args || {} }),
    });
  } catch (e) {
    throw new Error(`无法连接网关：${(e as Error).message || e}`);
  }
  if (res.status === 401) handleAuthLost();
  const data = (await res.json().catch(() => null)) as { message?: string } | null;
  if (!res.ok) throw new Error((data && data.message) || `命令 ${cmd} 执行失败（HTTP ${res.status}）`);
  return data;
}
