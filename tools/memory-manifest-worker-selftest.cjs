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

"use strict";
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const assert = require("assert");

const ROOT = path.resolve(__dirname, "..");
const CORE = path.join(ROOT, "electron", "backend", "memory", "manifest-core.cjs");
const SYNC = path.join(ROOT, "electron", "backend", "memory", "sync.cjs");
const manifestCore = require(CORE);
const { buildManifest } = require(SYNC);

let pass = 0;
let fail = 0;
const failures = [];
async function T(name, fn) {
  try {
    await fn();
    pass++;
    console.log(`  ok  ${name}`);
  } catch (e) {
    fail++;
    failures.push(`${name}: ${(e && e.message) || e}`);
    console.log(`FAIL  ${name}: ${(e && e.message) || e}`);
  }
}


function makeTree() {
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), "mf-selftest-"));
  const mk = (rel, size = 512) => {
    const p = path.join(tree, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, crypto.randomBytes(size).toString("hex").slice(0, size));
  };
  for (let d = 0; d < 6; d++) for (let f = 0; f < 50; f++) mk(`l1/2026-10/d${d}/note-${f}.md`);
  mk("projects/ok/p1.md");
  mk("projects/ok/p2.md");
  for (let f = 0; f < 10; f++) mk(`projects/secret/s-${f}.md`);
  mk(".trash/dead.md");
  mk("index/db.sqlite");
  mk("node_modules/x.js");
  mk("l1/a.md.bak");
  mk("l1/b.md.tmp");
  return tree;
}


function gapProbe() {
  const gaps = [];
  let last = Date.now();
  const timer = setInterval(() => {
    const now = Date.now();
    gaps.push(now - last);
    last = now;
  }, 4);
  return {
    stop: () => {
      clearInterval(timer);
      gaps.push(Date.now() - last);
      return { maxGap: Math.max(...gaps) };
    },
  };
}


function buildViaWorker(dir, opts) {
  return buildManifest(dir, opts);
}

async function main() {
  const tree = makeTree();
  const LOCAL_ONLY = ["secret"];
  console.log(`沙箱树: ${tree}\n`);

  try {
    const expected = manifestCore.buildManifestSync(tree, { localOnly: LOCAL_ONLY });

    await T("V1a 排除项与隐私白名单均缺席（排除目录/后缀、永不上传项目）", () => {
      const keys = Object.keys(expected);
      assert.ok(keys.length > 0, "清单不应为空");
      assert.ok(!keys.some((k) => k.includes("projects/secret")), "永不上传项目必须缺席");
      assert.ok(!keys.some((k) => /(^|\/)(\.trash|index|node_modules)\//.test(k)), "排除目录缺席");
      assert.ok(!keys.some((k) => /\.bak$|\.tmp$/.test(k)), ".bak/.tmp 缺席");
      assert.ok(keys.some((k) => k.startsWith("projects/ok/")), "非白名单项目应正常收录");
    });

    await T("V1b 抽检哈希与直算一致", () => {
      const probe = Object.keys(expected)[0];
      const direct = crypto.createHash("sha256").update(fs.readFileSync(path.join(tree, probe))).digest("hex");
      assert.strictEqual(expected[probe].hash, direct, "抽检哈希应一致");
    });

    const probeW = gapProbe();
    const actual = await buildViaWorker(tree, { localOnly: LOCAL_ONLY });
    const gapWorker = probeW.stop();

    await T("V1c worker 版清单与同步版深比较一致", () => {
      assert.deepStrictEqual(actual, expected, "worker 版清单必须与同步版深比较一致");
    });

    await T("V2 worker 版事件循环卡顿不劣于同步版（基线足够大时要求显著更小）", async () => {
      const probeS = gapProbe();
      await new Promise((r) => setImmediate(r));
      manifestCore.buildManifestSync(tree, { localOnly: LOCAL_ONLY });
      const gapSync = probeS.stop();
      console.log(`      同步版最大卡顿 ${gapSync.maxGap}ms / worker 版 ${gapWorker.maxGap}ms`);

      const BASELINE_MIN_MS = 40;
      if (gapSync.maxGap < BASELINE_MIN_MS) {
        assert.ok(
          gapWorker.maxGap <= gapSync.maxGap + 15,
          `基线卡顿过小（${gapSync.maxGap}ms < ${BASELINE_MIN_MS}ms），退化为不劣化断言：worker ${gapWorker.maxGap}ms 不应明显更大`
        );
        console.log(`      基线过小（<${BASELINE_MIN_MS}ms），退化为「不劣化」断言`);
      } else {
        assert.ok(
          gapWorker.maxGap < gapSync.maxGap / 3,
          `worker 版应显著更小（同步 ${gapSync.maxGap}ms / worker ${gapWorker.maxGap}ms）`
        );
      }
    });

    await T("V3 读不到的文件不得以空哈希条目进清单（与旧版跳过语义一致）", () => {
      const d = fs.mkdtempSync(path.join(os.tmpdir(), "mf-unreadable-"));
      try {
        fs.writeFileSync(path.join(d, "ok.md"), "hello");
        fs.mkdirSync(path.join(d, "weird.md"));
        const m = manifestCore.buildManifestSync(d, {});
        assert.ok(m["ok.md"], "正常文件应收录");
        assert.ok(!("weird.md" in m), "读不到的文件必须整条缺席（不得进空哈希条目）");
        for (const [k, v] of Object.entries(m)) assert.strictEqual(v.hash.length, 64, `${k} 的哈希应为 64 位`);
      } finally { fs.rmSync(d, { recursive: true, force: true }); }
    });

    await T("V4 worker 引导用毕清理临时源码目录（%TEMP% 不留残骸）", async () => {
      const count = () => fs.readdirSync(os.tmpdir()).filter((x) => x.startsWith("agenthub-manifest-")).length;
      const before = count();
      await buildViaWorker(tree, { localOnly: LOCAL_ONLY });
      await new Promise((r) => setTimeout(r, 300));
      assert.strictEqual(count(), before, "不应新增 agenthub-manifest-* 残留目录");
    });

    await T("V5 docstring 不得声称未实现的让出行为", () => {
      const src = fs.readFileSync(SYNC, "utf8");
      assert.ok(!/每 40 个文件让出一轮/.test(src), "不应声称未实现的让出");
      assert.ok(!/async 化 \+ 周期性让出/.test(src), "不应以「周期性让出」作为已实现特性宣称");
    });
  } finally {
    fs.rmSync(tree, { recursive: true, force: true });
  }

  console.log(`\n${pass} 通过 / ${fail} 失败`);
  if (fail) {
    console.log(failures.join("\n"));
    process.exit(1);
  }
  console.log("[OK] 清单构建 worker 化自测全部通过");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
