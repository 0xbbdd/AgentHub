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

const ALIYUN_CAPTCHA_SCRIPT_URL = "https://o.alicdn.com/captcha-frontend/aliyunCaptcha/AliyunCaptcha.js";
const SCRIPT_ID = "aliyun-captcha-sdk";
const ELEMENT_ID = "aliyun-captcha-element";
const BUTTON_ID = "aliyun-captcha-trigger";

const SCRIPT_LOAD_TIMEOUT_MS = 40000;
const INIT_TIMEOUT_MS = 40000;
const VERIFY_TIMEOUT_MS = 120000;

const MINIMUM_WARMUP_MS = 2100;

const INITIALIZATION_MAX_AGE_MS = 19 * 60000;

export class CaptchaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CaptchaError";
  }
}
export class CaptchaCancelledError extends CaptchaError {
  constructor() {
    super("已取消验证码");
    this.name = "CaptchaCancelledError";
  }
}

interface CaptchaConfig {
  region: string;
  prefix: string;
  sceneId: string;
}

type SdkInstance = { destroy?: () => void } | null;

declare global {
  interface Window {
    AliyunCaptchaConfig?: { region: string; prefix: string };
    initAliyunCaptcha?: (options: Record<string, unknown>) => void;
  }
}

let scriptLoadPromise: Promise<void> | null = null;
let initializationPromise: Promise<void> | null = null;
let initializationKey = "";
let initializationGeneration = 0;
let initializedAt = 0;
let captchaInstance: SdkInstance = null;
let pendingVerification: {
  generation: number;
  instance: SdkInstance;
  request: (verifyParam: string) => Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: number;
  settled: boolean;
} | null = null;

const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));


function resolveAliyunCaptchaLanguage(language: string): string {
  const normalized = String(language || "").trim().replace(/_/g, "-").toLowerCase();
  if (normalized === "zh-tw" || normalized.startsWith("zh-hant")) return "tw";
  if (normalized.startsWith("zh")) return "cn";
  if (normalized.startsWith("ja")) return "ja";
  if (normalized.startsWith("ko")) return "ko";
  if (normalized.startsWith("ar")) return "ar";
  if (normalized.startsWith("de")) return "de";
  if (normalized.startsWith("es")) return "es";
  if (normalized.startsWith("fr")) return "fr";
  if (normalized.startsWith("it")) return "it";
  if (normalized.startsWith("pt")) return "pt";
  if (normalized.startsWith("ru")) return "ru";
  if (normalized.startsWith("th")) return "th";
  if (normalized.startsWith("tr")) return "tr";
  if (normalized.startsWith("vi")) return "vi";
  return "en";
}

const currentLanguage = () => document.documentElement.lang || "zh-CN";

function getInitAliyunCaptcha() {
  const value = window.initAliyunCaptcha;
  return typeof value === "function" ? value : null;
}

function removeCaptchaElements() {
  document.getElementById(ELEMENT_ID)?.remove();
  document.getElementById(BUTTON_ID)?.remove();
}


function invalidateInitialization() {
  const instance = captchaInstance;
  initializationGeneration += 1;
  captchaInstance = null;
  initializationPromise = null;
  initializedAt = 0;
  removeCaptchaElements();
  try { instance?.destroy?.(); } catch {   }
}

function ensureCaptchaElements(): HTMLButtonElement {
  let element = document.getElementById(ELEMENT_ID);
  if (!element) {
    element = document.createElement("div");
    element.id = ELEMENT_ID;
    element.style.position = "relative";
    element.style.zIndex = "2147483000";
    document.body.appendChild(element);
  }
  let button = document.getElementById(BUTTON_ID) as HTMLButtonElement | null;
  if (!button) {
    button = document.createElement("button");
    button.id = BUTTON_ID;
    button.type = "button";
    button.tabIndex = -1;
    button.setAttribute("aria-hidden", "true");
    button.style.position = "fixed";
    button.style.width = "1px";
    button.style.height = "1px";
    button.style.opacity = "0";
    button.style.pointerEvents = "none";
    button.style.overflow = "hidden";
    document.body.appendChild(button);
  }
  return button;
}

function loadAliyunCaptchaScript(config: CaptchaConfig): Promise<void> {
  window.AliyunCaptchaConfig = { region: config.region, prefix: config.prefix };
  if (getInitAliyunCaptcha()) return Promise.resolve();
  if (scriptLoadPromise) return scriptLoadPromise;
  scriptLoadPromise = new Promise<void>((resolve, reject) => {
    const existing = document.getElementById(SCRIPT_ID);
    const script = (existing as HTMLScriptElement) || document.createElement("script");
    let timer = 0;
    const cleanup = () => {
      window.clearTimeout(timer);
      script.removeEventListener("load", onLoad);
      script.removeEventListener("error", onError);
    };
    const fail = (error: CaptchaError) => {
      cleanup();
      scriptLoadPromise = null;
      script.remove();
      reject(error);
    };
    const onLoad = () => {
      cleanup();
      if (getInitAliyunCaptcha()) resolve();
      else fail(new CaptchaError("验证码组件加载异常，请重试"));
    };
    const onError = () => fail(new CaptchaError("验证码组件加载失败，请检查网络后重试"));
    timer = window.setTimeout(() => fail(new CaptchaError("验证码组件加载超时，请检查网络后重试")), SCRIPT_LOAD_TIMEOUT_MS);
    script.addEventListener("load", onLoad);
    script.addEventListener("error", onError);
    if (!existing) {
      script.id = SCRIPT_ID;
      script.async = true;
      script.src = ALIYUN_CAPTCHA_SCRIPT_URL;
      document.head.appendChild(script);
    }
  });
  return scriptLoadPromise;
}

function settlePending(pending: NonNullable<typeof pendingVerification>, outcome: { error?: Error; value?: unknown }): boolean {
  if (pendingVerification !== pending || pending.settled) return false;
  pending.settled = true;
  pendingVerification = null;
  window.clearTimeout(pending.timer);
  if (outcome.error) pending.reject(outcome.error);
  else pending.resolve(outcome.value);
  return true;
}


async function captchaVerifyCallback(generation: number, captchaVerifyParam: string): Promise<{ captchaResult: boolean; bizResult: boolean }> {
  const pending = pendingVerification;
  if (!pending || pending.generation !== generation) return { captchaResult: false, bizResult: false };
  if (typeof captchaVerifyParam !== "string" || captchaVerifyParam.length === 0) {
    settlePending(pending, { error: new CaptchaError("验证码校验失败，请重试") });
    return { captchaResult: false, bizResult: false };
  }
  try {
    const result = await pending.request(captchaVerifyParam);
    if (pendingVerification !== pending || pending.settled) {
      return { captchaResult: true, bizResult: true };
    }
    settlePending(pending, { value: result });
    return { captchaResult: true, bizResult: true };
  } catch (error) {
    settlePending(pending, { error: error instanceof Error ? error : new CaptchaError(String(error || "验证码校验失败")) });
    return { captchaResult: false, bizResult: false };
  }
}


function initializeAliyunCaptcha(config: CaptchaConfig): Promise<void> {
  const language = resolveAliyunCaptchaLanguage(currentLanguage());
  const key = `${config.region}:${config.prefix}:${config.sceneId}:${language}`;
  if (initializationPromise && initializationKey === key) {
    const inFlight = initializedAt === 0;
    const fresh = Date.now() - initializedAt < INITIALIZATION_MAX_AGE_MS;
    if (inFlight || fresh) return initializationPromise;
    invalidateInitialization();
  }
  if (initializationKey && initializationKey !== key) invalidateInitialization();
  initializationKey = key;
  const generation = ++initializationGeneration;
  initializationPromise = (async () => {
    await loadAliyunCaptchaScript(config);
    ensureCaptchaElements();
    const initAliyunCaptcha = getInitAliyunCaptcha();
    if (!initAliyunCaptcha) throw new CaptchaError("验证码组件不可用，请重试");
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let boundInstance: SdkInstance = null;
      const timer = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new CaptchaError("验证码组件初始化超时，请重试"));
      }, INIT_TIMEOUT_MS);
      const settle = (callback: () => void): boolean => {
        if (settled) return false;
        settled = true;
        window.clearTimeout(timer);
        callback();
        return true;
      };
      try {
        initAliyunCaptcha({
          SceneId: config.sceneId,
          mode: "popup",
          element: `#${ELEMENT_ID}`,
          button: `#${BUTTON_ID}`,
          captchaVerifyCallback: (param: string) => captchaVerifyCallback(generation, param),
          onBizResultCallback: () => {},
          getInstance: (instance: SdkInstance) => {
            boundInstance = instance;
            if (generation !== initializationGeneration) {
              try { instance?.destroy?.(); } catch {   }
              return;
            }
            if (!settle(() => {
              captchaInstance = instance;
              initializedAt = Date.now();
              resolve();
            })) {
              try { instance?.destroy?.(); } catch {   }
            }
          },
          slideStyle: { width: 360, height: 40 },
          language,
          onError: (error: { message?: string }) => {
            const pending = pendingVerification;
            if (pending && pending.generation === generation && pending.instance === boundInstance) {
              settlePending(pending, { error: new CaptchaError((error && error.message) || "验证码校验失败，请重试") });
              return;
            }
            if (settled) {
              if (generation === initializationGeneration && (!boundInstance || captchaInstance === boundInstance)) {
                invalidateInitialization();
              }
              return;
            }
            settle(() => reject(new CaptchaError((error && error.message) || "验证码组件不可用，请重试")));
          },
        });
      } catch (error) {
        settle(() => reject(new CaptchaError((error instanceof Error && error.message) || "验证码组件不可用，请重试")));
      }
    });
    if (!captchaInstance) throw new CaptchaError("验证码组件不可用，请重试");
  })();
  initializationPromise.catch(() => {

    if (initializationPromise) initializationPromise = null;
  });
  return initializationPromise;
}

async function waitForWarmup() {
  const remaining = MINIMUM_WARMUP_MS - (Date.now() - initializedAt);
  if (remaining > 0) await sleep(remaining);
}

export async function solveCaptcha(config: CaptchaConfig, request: (verifyParam: string) => Promise<unknown>): Promise<unknown> {
  await initializeAliyunCaptcha(config);
  await waitForWarmup();
  const button = ensureCaptchaElements();
  const instance = captchaInstance;
  if (!instance) throw new CaptchaError("验证码组件不可用，请重试");
  const generation = initializationGeneration;
  if (pendingVerification) {
    settlePending(pendingVerification, { error: new CaptchaCancelledError() });
  }
  return new Promise<unknown>((resolve, reject) => {
    const pending = {
      generation,
      instance,
      request,
      resolve,
      reject,
      timer: 0,
      settled: false,
    };
    pending.timer = window.setTimeout(() => {
      settlePending(pending, { error: new CaptchaError("验证码校验超时，请重试") });
    }, VERIFY_TIMEOUT_MS);
    pendingVerification = pending;
    button.click();
  });
}


export function cancelCaptcha(): boolean {
  const pending = pendingVerification;
  if (!pending) return false;
  const cancelled = settlePending(pending, { error: new CaptchaCancelledError() });
  if (cancelled) invalidateInitialization();
  return cancelled;
}
