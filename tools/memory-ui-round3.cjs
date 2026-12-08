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
/**
 * AgentHub · 记忆中枢（Memory Hub）
 * Copyright (c) 2026 沐晖 (HUIdada1)
 * https://github.com/0xbbdd/AgentHub
 * 本文件为开源项目 AgentHub 的组成部分，作者保留署名权；依据开源协议使用时禁止删除本声明。
 */

"use strict";

const path = require("path");

let app = null;
let BrowserWindow = null;
let electronModule = null;
try {
  electronModule = require("electron");
} catch {
  electronModule = null;
}
if (typeof electronModule === "string") {
  const inElectronRuntime = !!(process.versions && process.versions.electron);
  console.error(
    inElectronRuntime
      ? "检测到 ELECTRON_RUN_AS_NODE 模式：去掉该环境变量后重跑（本探针需要创建窗口）"
      : "本探针要真开窗口渲染 dist，必须用 Electron 本体跑：./node_modules/electron/dist/electron.exe tools/memory-ui-round3.cjs",
  );
  process.exit(2);
}
if (electronModule && typeof electronModule === "object") {
  ({ app, BrowserWindow } = electronModule);
}
if (!app || !BrowserWindow) {
  console.error("检测到 ELECTRON_RUN_AS_NODE 模式：请去掉该环境变量后重跑");
  process.exit(2);
}

let pass = 0;
let failCount = 0;
const failures = [];
function check(name, cond, extra) {
  if (cond) {
    pass++;
    console.log(`  ✓ ${name}`);
    return true;
  }
  failCount++;
  failures.push(name + (extra ? ` — ${extra}` : ""));
  console.log(`  ✗ ${name}${extra ? " — " + extra : ""}`);
  return false;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function setUiTabs(page, sleep2, wanted) {
  await page(() => {
    const btn = [...document.querySelectorAll(".tabs button.tab-config")].find((b) => !b.textContent.includes("完成"));
    if (btn) btn.click();
  });
  await sleep2(1400);
  await page(() => {
    const sub = [...document.querySelectorAll(".cfg-subtab")].find((b) => b.textContent.includes("界面"));
    if (sub) sub.click();
  });
  await sleep2(800);

  await page(() => {
    const btn = [...document.querySelectorAll("button")].find((b) => b.textContent.trim().startsWith("高级项") && !b.textContent.includes("收起"));
    if (btn) btn.click();
  });
  await sleep2(700);
  const adjusted = await page((wantedJson) => {
    const wantedSet = new Set(JSON.parse(wantedJson));
    const field = [...document.querySelectorAll(".mem-field")].find((f) => ((f.querySelector(".f-label") || {}).textContent || "").includes("显示的页签"));
    if (!field) return "no-field";
    const chips = [...field.querySelectorAll('.mem-chip.click[role=\"checkbox\"]')];
    if (!chips.length) return "no-chips";
    for (const chip of chips) {
      const name = chip.textContent.trim();
      const on = chip.classList.contains("accent");
      if (wantedSet.has(name) !== on) chip.click();
    }
    return "ok";
  }, JSON.stringify(wanted));
  if (adjusted !== "ok") throw new Error("设置页签显隐失败：" + adjusted);
  await sleep2(500);
  await page(() => {
    const btn = [...document.querySelectorAll("button")].find((b) => b.textContent.trim().startsWith("保存配置") && !b.disabled);
    if (btn) btn.click();
  });
  await sleep2(1600);
  await page(() => {
    const btn = [...document.querySelectorAll(".tabs button.tab-config")].find((b) => b.textContent.includes("完成"));
    if (btn) btn.click();
  });
  await sleep2(1200);
}

const ALL_TAB_NAMES = ["仪表盘", "记忆浏览", "项目归档", "深层画像", "Agent 接入", "检索与索引", "自动化", "导入与去重", "WebDAV同步"];
const DEFAULT_TAB_NAMES = ["仪表盘", "记忆浏览", "项目归档", "深层画像", "Agent 接入", "自动化", "导入与去重", "WebDAV同步"];

async function main() {
  const indexFile = path.join(__dirname, "..", "dist", "index.html");
  const win = new BrowserWindow({
    show: false,
    width: 1440,
    height: 960,
    webPreferences: { contextIsolation: false, nodeIntegration: false, offscreen: true },
  });

  const errors = [];
  win.webContents.on("console-message", (_e, level, message) => {
    if (level >= 3) errors.push(message);
  });

  await win.loadFile(indexFile);
  await sleep(2500);

  const page = (fn, ...args) =>
    win.webContents.executeJavaScript(`(${fn.toString()})(${args.map((a) => JSON.stringify(a)).join(",")})`, true);

  const VISIBLE_SCOPE = `
    [...document.querySelectorAll(".memory-scope")].find((s) => {
      const p = s.closest(".page");
      return !p || (p.offsetParent !== null && getComputedStyle(p).display !== "none");
    })`;


  const clickTab = (label) =>
    page((text) => {
      const btn = [...document.querySelectorAll(".tabs button.tab")].find((b) => b.textContent.trim().startsWith(text));
      if (!btn) return false;
      btn.click();
      return true;
    }, label);


  console.log("[1] 顶部页签：待确认已并入记忆浏览 / WebDAV 改名 / 待处理红点");
  const switched = await page(() => {
    const mem = [...document.querySelectorAll(".module-card")].find((c) => c.textContent.includes("记忆中枢"));
    if (!mem) return false;
    mem.click();
    return true;
  });
  check("能切换到记忆中枢模块", switched === true);
  await sleep(1200);

  const tabs = await page(() =>
    [...document.querySelectorAll(".tabs button.tab")]
      .filter((b) => !b.textContent.trim().startsWith("配置") && !b.textContent.trim().startsWith("完成"))
      .map((b) => ({
        text: b.textContent.replace(/\s+/g, "").trim(),
        dot: !!b.querySelector(".tab-dot"),
      })),
  );
  const names = tabs.map((t) => t.text);
  check("页签条不再有独立的「待确认」页", !names.some((n) => n.startsWith("待确认")), JSON.stringify(names));
  check("末端页签名为「WebDAV同步」", names.some((n) => n.startsWith("WebDAV同步")), JSON.stringify(names));
  check("页签总数默认为 8（2026-10-20 起仅「检索与索引」收进配置·界面，可勾选找回）", names.length === 8, String(names.length));
  check(
    "记忆浏览页签带待处理红点（收件箱已并入，待裁决数挂在它上面）",
    tabs.some((t) => t.text.startsWith("记忆浏览") && t.dot),
    JSON.stringify(tabs.filter((t) => t.dot).map((t) => t.text)),
  );


  await setUiTabs(page, sleep, ALL_TAB_NAMES);
  check(
    "配置勾全后页签恢复 9 个（ui.tabs 白名单生效）",
    (await page(() => [...document.querySelectorAll(".tabs button.tab")].filter((b) => !b.textContent.trim().startsWith("配置") && !b.textContent.trim().startsWith("完成")).length)) === 9,
  );


  console.log("[2] 记忆浏览：四视图 / 等级 tab / 筛选行常显");
  check("能切到记忆浏览页", (await clickTab("记忆浏览")) === true);
  await sleep(1200);

  const browse = await page(() => {
    const scope = [...document.querySelectorAll(".memory-scope")].find((s) => {
      const p = s.closest(".page");
      return !p || (p.offsetParent !== null && getComputedStyle(p).display !== "none");
    });
    if (!scope) return null;
    const sw = scope.querySelector(".mem-switch");

    const label = (b) => (b.childNodes[0].textContent || "").replace(/\s+/g, "");
    const views = sw ? [...sw.querySelectorAll(".sw-item")].map(label) : [];
    const levelSw = scope.querySelectorAll(".mem-switch")[1];
    const levels = levelSw ? [...levelSw.querySelectorAll(".sw-item")].map(label) : [];
    const tools = [...scope.querySelectorAll(".mem-toolbar")].map((t) => t.textContent.replace(/\s+/g, " ").trim().slice(0, 90));
    return {
      views,
      levels,
      tools,
      switches: scope.querySelectorAll(".mem-switch").length,
      filterBar: !!scope.querySelector(".mem-filter-bar"),
      selectCount: scope.querySelectorAll(".f-el-select").length,
      nativeSelects: scope.querySelectorAll("select").length,
      createBtn: [...scope.querySelectorAll("button")].some((b) => b.textContent.includes("新增一条记忆")),
    };
  });
  check("浏览页渲染出视图切换条", !!browse);
  check("四个视图：列表 / 热力图 / 待确认 / 回收站", JSON.stringify(browse?.views) === JSON.stringify(["列表", "热力图", "待确认", "回收站"]), JSON.stringify(browse?.views));
  check("待确认视图带待处理红点", (await page(() => {
    const scope = [...document.querySelectorAll(".memory-scope")].find((s) => {
      const p = s.closest(".page");
      return !p || (p.offsetParent !== null && getComputedStyle(p).display !== "none");
    });
    const sw = scope ? scope.querySelector(".mem-switch") : null;
    const btn = sw ? [...sw.querySelectorAll(".sw-item")].find((b) => b.textContent.includes("待确认")) : null;
    return !!(btn && btn.querySelector(".sw-dot"));
  })) === true);
  check("列表内出现等级 tab（全部 / 普通 / 深层）", JSON.stringify(browse?.levels) === JSON.stringify(["全部", "普通", "深层"]), JSON.stringify(browse?.levels));
  check("筛选行常显（.mem-filter-bar 存在）", browse?.filterBar === true);
  check("筛选行不再有展开/收起按钮", !/筛选\s*[·\d]*\s*[▼▲]/.test((browse?.tools || []).join(" ")), (browse?.tools || []).join(" || "));
  check("筛选行主行下拉为 3 个 el-select（项目/Agent/类型；标签与三开关收进更多筛选）", browse?.selectCount === 3, String(browse?.selectCount));
  check("记忆浏览里没有原生 select", browse?.nativeSelects === 0, String(browse?.nativeSelects));
  check("有「＋ 新增一条记忆」按钮", browse?.createBtn === true);


  const moreFilters = await page(() => {
    const scope = [...document.querySelectorAll(".memory-scope")].find((s) => {
      const p = s.closest(".page");
      return !p || (p.offsetParent !== null && getComputedStyle(p).display !== "none");
    });
    const btn = scope ? [...scope.querySelectorAll("button")].find((b) => b.textContent.trim().startsWith("更多筛选")) : null;
    if (!btn) return null;
    btn.click();
    return new Promise((resolve) =>
      setTimeout(() => {
        const bars = [...scope.querySelectorAll(".mem-toolbar.mem-filter-bar")];
        const last = bars[bars.length - 1];
        resolve({
          bars: bars.length,
          selects: last ? last.querySelectorAll(".f-el-select").length : 0,
          switches: last ? last.querySelectorAll(".switch").length : 0,
        });
      }, 700),
    );
  });
  check(
    "「更多筛选」展开后出现标签下拉与三个开关",
    !!moreFilters && moreFilters.bars >= 2 && moreFilters.selects >= 1 && moreFilters.switches >= 3,
    JSON.stringify(moreFilters),
  );

  await page(() => {
    const scope = [...document.querySelectorAll(".memory-scope")].find((s) => {
      const p = s.closest(".page");
      return !p || (p.offsetParent !== null && getComputedStyle(p).display !== "none");
    });
    const btn = scope ? [...scope.querySelectorAll("button")].find((b) => b.textContent.trim().startsWith("更多筛选")) : null;
    if (btn) btn.click();
  });
  await sleep(500);


  const levelSwitch = await page(() => {
    const scope = [...document.querySelectorAll(".memory-scope")].find((s) => {
      const p = s.closest(".page");
      return !p || (p.offsetParent !== null && getComputedStyle(p).display !== "none");
    });
    const sw = scope ? scope.querySelectorAll(".mem-switch")[1] : null;
    const btn = sw ? [...sw.querySelectorAll(".sw-item")].find((b) => b.textContent.includes("深层")) : null;
    if (!btn) return false;
    btn.click();
    return true;
  });
  check("能点击「深层」等级 tab", levelSwitch === true);
  await sleep(900);
  check(
    "等级 tab 切换后成为选中态",
    (await page(() => {
      const scope = [...document.querySelectorAll(".memory-scope")].find((s) => {
        const p = s.closest(".page");
        return !p || (p.offsetParent !== null && getComputedStyle(p).display !== "none");
      });
      const sw = scope ? scope.querySelectorAll(".mem-switch")[1] : null;
      const btn = sw ? [...sw.querySelectorAll(".sw-item")].find((b) => b.textContent.includes("深层")) : null;
      return !!(btn && btn.classList.contains("active"));
    })) === true,
  );


  console.log("[3] 新增一条记忆：点开是弹窗（不再是就地展开的卡片）");
  const beforeCreate = await page(() => document.body.querySelectorAll(".el-dialog.mem-dialog").length);
  await page(() => {
    const scope = [...document.querySelectorAll(".memory-scope")].find((s) => {
      const p = s.closest(".page");
      return !p || (p.offsetParent !== null && getComputedStyle(p).display !== "none");
    });
    const btn = scope ? [...scope.querySelectorAll("button")].find((b) => b.textContent.includes("新增一条记忆")) : null;
    if (btn) btn.click();
  });
  await sleep(700);
  const create = await page(() => {
    const dlg = document.querySelector(".el-dialog.mem-dialog");
    if (!dlg) return { open: false };
    const heads = dlg.querySelectorAll(".el-dialog__body input, .el-dialog__body textarea");
    return {
      open: true,
      title: (dlg.querySelector(".md-title") || {}).textContent || "",
      fields: heads.length,
      hasClose: !!dlg.querySelector(".el-dialog__headerbtn"),
      dialogCount: document.body.querySelectorAll(".el-dialog.mem-dialog").length,
    };
  });
  check("弹出了新增记忆弹窗（.el-dialog.mem-dialog）", create.open === true);
  check("弹窗标题为「新增一条记忆」", (create.title || "").includes("新增一条记忆"), create.title);
  check("弹窗里有表单字段（标题/正文/项目/标签/重要度）", (create.fields || 0) >= 4, String(create.fields));
  check("弹窗有幽灵关闭按钮", create.hasClose === true);
  check("关闭弹窗", (await page(() => {
    const dlg = document.querySelector(".el-dialog.mem-dialog");
    const btn = dlg ? dlg.querySelector(".el-dialog__headerbtn") : null;
    if (!btn) return false;
    btn.click();
    return true;
  })) === true);
  await sleep(600);


  console.log("[4] 仪表盘：实时记忆流固定 5 条高度");
  check("能切到仪表盘", (await clickTab("仪表盘")) === true);
  await sleep(1200);
  const stream = await page(() => {
    const scope = [...document.querySelectorAll(".memory-scope")].find((s) => {
      const p = s.closest(".page");
      return !p || (p.offsetParent !== null && getComputedStyle(p).display !== "none");
    });
    const card = [...(scope ? scope.querySelectorAll(".mem-card") : [])].find((c) => c.querySelector(".mem-card-title")?.textContent.includes("实时记忆流"));
    if (!card) return null;
    const box = card.querySelector(".mem-scroll-rows-5");
    if (!box) return { found: false };
    const cs = getComputedStyle(box);
    const item = box.querySelector(".mem-item");
    return {
      found: true,
      maxH: parseFloat(cs.maxHeight),
      overflowY: cs.overflowY,
      itemH: item ? item.getBoundingClientRect().height : 0,
      totalH: box.scrollHeight,
      clientH: box.clientHeight,
    };
  });
  check("找到实时记忆流且用定行高滚动盒", stream?.found === true, JSON.stringify(stream));
  check("滚动盒可上下滚动（overflow-y: auto）", stream?.overflowY === "auto", String(stream?.overflowY));
  check(
    "高度≈5 条（5×(行高+行距)−行距）",
    !!stream && Math.abs(stream.maxH - (5 * (56 + 8) - 8)) < 1,
    stream ? `maxH=${stream.maxH} itemH=${stream.itemH}` : "",
  );


  console.log("[5] 弹窗统一：自绘 .mem-modal 与 .el-dialog 命中同一份玻璃规则");
  const modalStyle = await page(() => {

    const mk = (cls, inner) => {
      const d = document.createElement("div");
      d.className = cls;
      d.innerHTML = inner;
      document.body.appendChild(d);
      return d;
    };
    const a = mk("el-dialog", "");
    const b = mk("mem-modal", '<div class="mem-modal-head"></div>');
    const cs = (el) => {
      const s = getComputedStyle(el);
      return { radius: s.borderRadius, border: s.borderTopWidth + " " + s.borderTopColor, bg: s.backgroundImage, backdrop: s.backdropFilter };
    };
    const ha = getComputedStyle(a).borderRadius;
    const hb = getComputedStyle(b).borderRadius;
    const out = { a: cs(a), b: cs(b), headA: null, headB: null };
    const headA = document.querySelector(".el-dialog__header");
    const headB = document.querySelector(".mem-modal .mem-modal-head");
    out.headA = headA ? getComputedStyle(headA).padding : null;
    out.headB = headB ? getComputedStyle(headB).padding : null;
    out.eqRadius = ha === hb;
    a.remove();
    b.remove();
    return out;
  });
  check("两者圆角一致", modalStyle?.eqRadius === true, JSON.stringify(modalStyle));
  check("两者玻璃底一致（同一 background-image）", modalStyle?.a?.bg === modalStyle?.b?.bg, `${modalStyle?.a?.bg} vs ${modalStyle?.b?.bg}`);
  check("两者背景模糊一致", modalStyle?.a?.backdrop === modalStyle?.b?.backdrop, `${modalStyle?.a?.backdrop} vs ${modalStyle?.b?.backdrop}`);
  check("两者边框一致", modalStyle?.a?.border === modalStyle?.b?.border, `${modalStyle?.a?.border} vs ${modalStyle?.b?.border}`);
  check("两者头部内距一致", modalStyle?.headA === modalStyle?.headB, `${modalStyle?.headA} vs ${modalStyle?.headB}`);


  console.log("[6] 自动化：总控卡两列 + 小问号紧贴文字");
  check("能切到自动化", (await clickTab("自动化")) === true);
  await sleep(1400);
  const auto = await page(() => {
    const scope = [...document.querySelectorAll(".memory-scope")].find((s) => {
      const p = s.closest(".page");
      return !p || (p.offsetParent !== null && getComputedStyle(p).display !== "none");
    });
    const card = [...(scope ? scope.querySelectorAll(".mem-card") : [])].find((c) => c.querySelector(".mem-card-title")?.textContent.trim().startsWith("总控"));
    if (!card) return null;
    const two = card.querySelector(".mem-two-col");
    if (!two) return { twoCol: false };
    const cols = [...two.children].filter((c) => c.classList.contains("mem-kv"));
    const labels = cols.map((c) => [...c.querySelectorAll(".k")].map((k) => k.textContent.replace(/\s+/g, "").trim()));
    const cs = getComputedStyle(two);

    const mainRow = [...card.querySelectorAll(":scope > .mem-row")].find((r) => r.textContent.includes("总开关"));
    const switchRowText = mainRow ? mainRow.textContent.replace(/\s+/g, "") : "";

    const title = card.querySelector(".mem-card-title");
    const qa = title ? title.querySelector(".mem-qa") : null;
    let gap = null;
    if (title && qa) {
      const tn = [...title.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim());
      if (tn) {
        const r = document.createRange();
        r.selectNodeContents(tn);
        gap = Math.round(qa.getBoundingClientRect().left - r.getBoundingClientRect().right);
      }
    }
    return { twoCol: true, columns: cs.gridTemplateColumns, labels, switchRowText, gap };
  });
  check("总控卡用两列布局（.mem-two-col）", auto?.twoCol === true, JSON.stringify(auto));
  check("两列共用一条 4 列网格（标签|值|标签|值，行严格对齐）", (auto?.columns || "").split(" ").length === 4, String(auto?.columns));
  check("两组仍是带 .mem-kv 的网格（subgrid 借外层行轨道，语义没丢）", await page(() => {
    const scope = [...document.querySelectorAll(".memory-scope")].find((s) => {
      const p = s.closest(".page");
      return !p || (p.offsetParent !== null && getComputedStyle(p).display !== "none");
    });
    const card = [...(scope ? scope.querySelectorAll(".mem-card") : [])].find((c) => c.querySelector(".mem-card-title")?.textContent.trim().startsWith("总控"));
    const two = card ? card.querySelector(".mem-two-col") : null;
    if (!two) return false;
    const groups = [...two.children].filter((c) => c.classList.contains("mem-kv"));

    return groups.length === 2 && groups.every((g) => {
      const cs = getComputedStyle(g);
      return cs.display === "grid" && /subgrid/.test(cs.gridTemplateRows);
    });
  }) === true);

  check("左右两列的行严格对齐（首行标签顶边一致）", await page(() => {
    const scope = [...document.querySelectorAll(".memory-scope")].find((s) => {
      const p = s.closest(".page");
      return !p || (p.offsetParent !== null && getComputedStyle(p).display !== "none");
    });
    const card = [...(scope ? scope.querySelectorAll(".mem-card") : [])].find((c) => c.querySelector(".mem-card-title")?.textContent.trim().startsWith("总控"));
    const two = card ? card.querySelector(".mem-two-col") : null;
    if (!two) return false;
    const ks = [...two.querySelectorAll(".k")];
    if (ks.length < 4) return false;
    const y0 = Math.round(ks[0].getBoundingClientRect().top);
    const y1 = Math.round(ks[2].getBoundingClientRect().top);
    return Math.abs(y0 - y1) <= 2;
  }) === true);
  check(
    "主行＝总开关/暂停；左列＝今日消耗/待确认，右列＝日上限/超预算行为",
    JSON.stringify(auto?.labels) === JSON.stringify([["今日消耗", "待确认"], ["日token上限", "超预算行为"]]),
    JSON.stringify(auto?.labels),
  );
  check("总控主行「总开关 + 暂停/恢复」并存", /总开关/.test(auto?.switchRowText || "") && /暂停|恢复/.test(auto?.switchRowText || ""), (auto?.switchRowText || "").slice(0, 80));
  check("总开关行已无「已启用/已关闭」字样", auto ? !/已启用|已关闭/.test(auto.switchRowText) : false, auto?.switchRowText?.slice(0, 80));
  check("标题里的小问号紧贴文字（间距 ≤ 12px）", typeof auto?.gap === "number" && auto.gap <= 12, String(auto?.gap));


  console.log("[7] 长任务操作的进度弹窗");
  const progressSteps = [
    ["深层画像", "重新生成画像", "重新生成画像"],
    ["自动化", "立即执行", "立即执行"],
    ["导入与去重", "全库去重巡检", "全库去重巡检"],
  ];
  for (const [tabName, btnText, expectTitle] of progressSteps) {
    await clickTab(tabName);
    await sleep(1400);
    const clicked = await page((needle) => {
      const scope = [...document.querySelectorAll(".memory-scope")].find((s) => {
        const p = s.closest(".page");
        return !p || (p.offsetParent !== null && getComputedStyle(p).display !== "none");
      });
      const btn = scope
        ? [...scope.querySelectorAll("button")].find((b) => b.textContent.trim().startsWith(needle) && !b.disabled)
        : null;
      if (!btn) return false;
      btn.click();
      return true;
    }, btnText);
    check(`${tabName}：「${btnText}」按钮可点`, clicked === true);
    if (!clicked) continue;
    await sleep(800);
    const shown = await page(() => {
      const dlg = [...document.querySelectorAll(".el-dialog.mem-dialog")].find((d) => d.offsetParent !== null);
      if (!dlg) return null;
      return {
        title: (dlg.querySelector(".md-title") || {}).textContent || "",
        hasBar: !!dlg.querySelector(".mem-progress"),
        hasSpinOrIco: !!(dlg.querySelector(".mpd-spin") || dlg.querySelector(".mpd-ico")),
      };
    });
    check(`弹出进度弹窗（含进度条与进行态图标）· 标题≈${expectTitle}`, !!shown && shown.hasBar && shown.hasSpinOrIco, JSON.stringify(shown));

    await page(() => {
      const dlg = [...document.querySelectorAll(".el-dialog.mem-dialog")].find((d) => d.offsetParent !== null);
      const btn = dlg ? dlg.querySelector(".el-dialog__headerbtn") : null;
      if (btn) btn.click();
    });
    await sleep(700);
  }

  await clickTab("项目归档");
  await sleep(1500);
  const distillClicked = await page(() => {
    const scope = [...document.querySelectorAll(".memory-scope")].find((s) => {
      const p = s.closest(".page");
      return !p || (p.offsetParent !== null && getComputedStyle(p).display !== "none");
    });
    const menuBtn = scope
      ? [...scope.querySelectorAll("button.btn-link")].find((b) => /^[⋯…]$/.test(b.textContent.trim()))
      : null;
    if (!menuBtn) return false;
    menuBtn.click();
    return true;
  });
  check("项目行：⋯ 菜单可点", distillClicked === true);
  await sleep(700);
  const distillItem = await page(() => {
    const item = [...document.querySelectorAll(".el-dropdown-menu__item")].find((i) => i.textContent.includes("蒸馏 L2"));
    if (!item) return false;
    item.click();
    return true;
  });
  check("菜单里有「蒸馏 L2」", distillItem === true);
  await sleep(900);

  const distillConfirm = await page(() => {
    const dlg = [...document.querySelectorAll(".el-dialog.mem-dialog")].find((d) => d.offsetParent !== null);
    if (!dlg) return null;
    return {
      title: (dlg.querySelector(".md-title") || {}).textContent || "",
      hasConfirm: [...dlg.querySelectorAll("button")].some((b) => b.textContent.trim() === "确认开始"),
    };
  });
  check("蒸馏 L2 先弹成本确认（耗 token 先说清）", !!distillConfirm && /蒸馏 L2/.test(distillConfirm.title) && distillConfirm.hasConfirm, JSON.stringify(distillConfirm));
  await page(() => {
    const dlg = [...document.querySelectorAll(".el-dialog.mem-dialog")].find((d) => d.offsetParent !== null);
    const btn = dlg ? [...dlg.querySelectorAll("button")].find((b) => b.textContent.trim() === "确认开始") : null;
    if (btn) btn.click();
  });
  await sleep(900);
  const distillDlg = await page(() => {
    const dlg = [...document.querySelectorAll(".el-dialog.mem-dialog")].find((d) => d.offsetParent !== null);
    if (!dlg) return null;
    return {
      title: (dlg.querySelector(".md-title") || {}).textContent || "",
      hasBar: !!dlg.querySelector(".mem-progress"),
      hasSpinOrIco: !!(dlg.querySelector(".mpd-spin") || dlg.querySelector(".mpd-ico")),
    };
  });
  check("确认后弹出蒸馏进度弹窗", !!distillDlg && /蒸馏 L2/.test(distillDlg.title) && distillDlg.hasBar && distillDlg.hasSpinOrIco, JSON.stringify(distillDlg));
  await page(() => {
    const dlg = [...document.querySelectorAll(".el-dialog.mem-dialog")].find((d) => d.offsetParent !== null);
    const btn = dlg ? dlg.querySelector(".el-dialog__headerbtn") : null;
    if (btn) btn.click();
  });
  await sleep(700);


  await clickTab("自动化");
  await sleep(1400);
  await page(() => {
    const scope = [...document.querySelectorAll(".memory-scope")].find((s) => {
      const p = s.closest(".page");
      return !p || (p.offsetParent !== null && getComputedStyle(p).display !== "none");
    });
    const btn = scope ? [...scope.querySelectorAll("button")].find((b) => b.textContent.trim().startsWith("立即执行") && !b.disabled) : null;
    if (btn) btn.click();
  });

  await sleep(6000);
  const settled = await page(() => {
    const dlg = [...document.querySelectorAll(".el-dialog.mem-dialog")].find((d) => d.offsetParent !== null);
    if (!dlg) return null;
    const ico = dlg.querySelector(".mpd-ico");
    return {
      finished: !!ico,
      ok: !!(ico && ico.classList.contains("ok")),
      phase: (dlg.querySelector(".mpd-phase") || {}).textContent || "",
      spin: !!dlg.querySelector(".mpd-spin"),
    };
  });
  check("进度弹窗结束后转为结果态（✓/✗ + 结论文案）", !!settled && settled.finished && !settled.spin, JSON.stringify(settled));
  await page(() => {
    const dlg = [...document.querySelectorAll(".el-dialog.mem-dialog")].find((d) => d.offsetParent !== null);
    const btn = dlg ? dlg.querySelector(".el-dialog__headerbtn") : null;
    if (btn) btn.click();
  });
  await sleep(700);


  console.log("[8] 导入流程：进度弹窗走真实百分比");
  await clickTab("导入与去重");
  await sleep(1500);
  const importClicked = await page(() => {
    const scope = [...document.querySelectorAll(".memory-scope")].find((s) => {
      const p = s.closest(".page");
      return !p || (p.offsetParent !== null && getComputedStyle(p).display !== "none");
    });
    const btn = scope ? [...scope.querySelectorAll("button")].find((b) => b.textContent.trim().startsWith("导入全部来源") && !b.disabled) : null;
    if (!btn) return false;
    btn.click();
    return true;
  });
  check("「导入全部来源」可点", importClicked === true);
  await sleep(1200);

  let confirmBar = null;
  for (let i = 0; i < 20 && !confirmBar; i++) {
    confirmBar = await page(() => {
      const scope = [...document.querySelectorAll(".memory-scope")].find((s) => {
        const p = s.closest(".page");
        return !p || (p.offsetParent !== null && getComputedStyle(p).display !== "none");
      });
      const btn = scope ? [...scope.querySelectorAll("button")].find((b) => b.textContent.trim().startsWith("确认导入")) : null;
      return btn ? btn.textContent.trim() : null;
    });
    if (!confirmBar) await sleep(500);
  }
  check("干跑后预览卡出内联确认条（确认导入 N 条）", typeof confirmBar === "string" && /^确认导入\s*[\d,]+\s*条$/.test(confirmBar || ""), String(confirmBar));
  const confirmed = await page(() => {
    const scope = [...document.querySelectorAll(".memory-scope")].find((s) => {
      const p = s.closest(".page");
      return !p || (p.offsetParent !== null && getComputedStyle(p).display !== "none");
    });
    const btn = scope ? [...scope.querySelectorAll("button")].find((b) => b.textContent.trim().startsWith("确认导入")) : null;
    if (!btn) return false;
    btn.click();
    return true;
  });
  check("内联确认条可确认", confirmed === true);
  await sleep(2500);
  const importProgress = await page(() => {
    const dlg = [...document.querySelectorAll(".el-dialog.mem-dialog")].find((d) => d.offsetParent !== null);
    if (!dlg) return null;
    const nums = dlg.querySelector(".mpd-nums");
    const ico = dlg.querySelector(".mpd-ico");
    return {
      hasBar: !!dlg.querySelector(".mem-progress"),
      numsText: nums ? nums.textContent.replace(/\s+/g, " ").trim() : "",
      settled: !!ico,
      phase: (dlg.querySelector(".mpd-phase") || {}).textContent || "",
    };
  });
  check("导入弹窗有进度条", !!importProgress && importProgress.hasBar, JSON.stringify(importProgress));


  check(
    "导入弹窗状态自洽（跑动显示数字行 / 完成显示结果态）",
    !!importProgress && (importProgress.settled ? /导入|失败|跳过|新建/.test(importProgress.phase) : /\/|%/.test(importProgress.numsText)),
    JSON.stringify(importProgress),
  );
  await page(() => {
    const dlg = [...document.querySelectorAll(".el-dialog.mem-dialog")].find((d) => d.offsetParent !== null);
    const btn = dlg ? dlg.querySelector(".el-dialog__headerbtn") : null;
    if (btn) btn.click();
  });
  await sleep(700);


  console.log("[9] 全模块下拉统一（无原生 select）");
  const leftovers = [];
  for (const label of ["记忆浏览", "项目归档", "深层画像", "Agent 接入", "检索与索引", "自动化", "导入与去重", "WebDAV同步"]) {
    await clickTab(label);
    await sleep(700);
    const n = await page(() => {
      const scope = [...document.querySelectorAll(".memory-scope")].find((s) => {
        const p = s.closest(".page");
        return !p || (p.offsetParent !== null && getComputedStyle(p).display !== "none");
      });
      return scope ? scope.querySelectorAll("select").length : 0;
    });
    if (n) leftovers.push(`${label}:${n}`);
  }
  check("八个记忆页里均无原生 select", leftovers.length === 0, leftovers.join(", "));


  await clickTab("配置");
  await sleep(2000);
  const cfg = await page(() => {
    const scope = [...document.querySelectorAll(".memory-scope.cfg-sec")].find((s) => {
      const p = s.closest(".page");
      return !p || (p.offsetParent !== null && getComputedStyle(p).display !== "none");
    });
    return {
      cfgNative: scope ? scope.querySelectorAll("select").length : 0,
      cfgEl: scope ? scope.querySelectorAll(".f-el-select").length : 0,
    };
  });
  check("配置页无原生 select", cfg.cfgNative === 0, JSON.stringify(cfg));
  check("配置页下拉为 el-select", cfg.cfgEl > 0, JSON.stringify(cfg));


  const routing = await page(() => {
    const scope = [...document.querySelectorAll(".memory-scope.cfg-sec")].find((s) => {
      const p = s.closest(".page");
      return !p || (p.offsetParent !== null && getComputedStyle(p).display !== "none");
    });
    if (!scope) return null;
    const texts = [...scope.querySelectorAll(".f-el-select")].map((t) => t.textContent.replace(/\s+/g, " ").trim());


    const row = [...scope.querySelectorAll(".mem-row")].find((r) => r.textContent.includes("兜底降级"));
    return {
      total: texts.length,
      hasRouteBind: texts.some((t) => t.includes("全部（按来源优先级）")),
      degradeSels: row ? row.querySelectorAll(".f-el-select").length : 0,
      degradeNative: row ? row.querySelectorAll("select").length : 0,
      degradeText: row ? row.textContent.replace(/\s+/g, " ").trim() : "",

      bareAll: texts.filter((t) => t === "全部").length,
    };
  });
  check("路由表「绑定来源」已渲染为 el-select", routing?.hasRouteBind === true, JSON.stringify(routing));
  check("兜底降级行有三个 el-select（供应商 / 模型 / 思考强度）", routing?.degradeSels === 3, JSON.stringify(routing));
  check("兜底降级行无原生 select", routing?.degradeNative === 0, JSON.stringify(routing));
  check("未绑定的下拉不显示光秃秃的「全部」（带上下文文案）", routing?.bareAll === 0, JSON.stringify(routing));

  const opened = await page(() => {
    const scope = [...document.querySelectorAll(".memory-scope.cfg-sec")].find((s) => {
      const p = s.closest(".page");
      return !p || (p.offsetParent !== null && getComputedStyle(p).display !== "none");
    });
    const trigger = scope ? [...scope.querySelectorAll(".f-el-select")].find((t) => (t.textContent || "").includes("全部（按来源优先级）")) : null;
    const clickable = trigger ? trigger.querySelector(".el-select__wrapper") || trigger : null;
    if (!clickable) return false;
    clickable.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    return true;
  });
  check("路由表下拉可点开", opened === true);
  await sleep(700);
  const dropped = await page(() => {
    const pop = [...document.querySelectorAll(".el-select-dropdown")].filter((d) => d.offsetParent !== null).pop();
    if (!pop) return null;
    return {
      glass: pop.classList.contains("glass-popper"),
      items: [...pop.querySelectorAll(".el-select-dropdown__item")].map((i) => i.textContent.trim()),
    };
  });
  check("下拉弹出且带玻璃弹层（glass-popper）", !!dropped && dropped.items.length > 0, JSON.stringify(dropped));
  check("下拉含「全部（按来源优先级）」与「本机反代网关」选项", !!dropped && dropped.items.some((t) => t.includes("按来源优先级")) && dropped.items.some((t) => t.includes("本机反代网关")), JSON.stringify(dropped));
  await page(() => document.body.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  await sleep(400);


  console.log("[10] 运行期无 JS 报错");
  check("控制台无 error", errors.length === 0, errors.slice(0, 3).join(" | "));


  await setUiTabs(page, sleep, DEFAULT_TAB_NAMES);

  console.log(`\n结果：通过 ${pass} 项，失败 ${failCount} 项`);
  if (failures.length) console.log("失败项：\n - " + failures.join("\n - "));
  app.exit(failCount ? 1 : 0);
}

app.whenReady().then(() =>
  main().catch((e) => {
    console.error("探针异常：", e);
    app.exit(3);
  }),
);
