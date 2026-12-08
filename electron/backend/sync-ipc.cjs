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
const path = require("node:path");
const fs = require("node:fs");
const config = require("./sync-config.cjs");
const db = require("./db.cjs");
const adapter = require("./sync-adapter.cjs");
const webdav = require("./webdav.cjs");
const sync = require("./sync.cjs");
const billing = require("./billing.cjs");


function applyBillingFx(cfg) {
  const b = (cfg && cfg.billing) || {};
  db.setBillingFx(b.displayCurrency, b.usdToCny);
}

const sourceEnabled = config.sourceEnabled;


function syncBusy() {
  return sync.isBusy();
}


function registerSync(ctx) {
  const { ipcMain, app, shell } = ctx;


  ipcMain.handle("sync_load_config", () => {
    const cfg = config.loadConfig();
    applyBillingFx(cfg);

    if (cfg.webdav) cfg.webdav.password = cfg.webdav.password ? config.PASSWORD_MASK : "";
    if (cfg.billing && cfg.billing.newApi) {
      cfg.billing.newApi.token = cfg.billing.newApi.token ? config.PASSWORD_MASK : "";
    }
    return cfg;
  });

  ipcMain.handle("sync_save_config", (_e, args) => {
    try {

      if (args.config && args.config.webdav && args.config.webdav.password === config.PASSWORD_MASK) {
        args.config.webdav.password = config.loadConfig().webdav.password;
      }

      if (args.config && args.config.billing && args.config.billing.newApi
        && args.config.billing.newApi.token === config.PASSWORD_MASK) {
        const disk = config.loadConfig();
        args.config.billing.newApi.token = (disk.billing && disk.billing.newApi && disk.billing.newApi.token) || "";
      }


      if (args.config && args.config.update && typeof args.config.update === "object") {

        const fwConfig = require("./config.cjs");
        const diskVersion = fwConfig.getUpdateNotified();
        if (diskVersion && args.config.update.notifiedVersion !== diskVersion) {
          args.config.update.notifiedVersion = diskVersion;
        }
      }
      config.saveConfig(args.config);
      applyBillingFx(args.config);
      const localId = db.getLocalDeviceId();
      if (localId && args.config && args.config.deviceName) {
        const sources = sync.enabledSourceIds(args.config).join(",");
        db.upsertDevice(localId, args.config.deviceName, sources, db.getLastSyncAt(localId));
      }
      return { ok: true, message: "设置保存成功" };
    } catch (e) {
      return { ok: false, message: `设置保存失败：${e.message}` };
    }
  });

  ipcMain.handle("list_sources", () => {
    const cfg = config.loadConfig();
    const vis = (cfg.sourceVisibility || { order: [], hidden: [] });
    const hidden = new Set(vis.hidden || []);
    const order = vis.order || [];
    const rank = new Map(order.map((id, i) => [id, i]));
    return adapter.sources
      .map((s) => ({
        id: s.id,
        name: s.name,
        enabled: sourceEnabled(cfg, s.id),
        visible: !hidden.has(s.id),
      }))
      .sort((a, b) => (rank.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b.id) ?? Number.MAX_SAFE_INTEGER));
  });

  ipcMain.handle("detect_source", (_e, args) => {
    const src = adapter.byId(args.source);
    if (!src) return { ok: false, path: null, deviceId: null };
    const dir = src.detect();
    if (!dir) return { ok: false, path: null, deviceId: null };
    return { ok: src.validate(dir), path: dir, deviceId: src.getDeviceId(dir) };
  });

  ipcMain.handle("health_source", () => {
    const cfg = config.loadConfig();
    const localId = db.getLocalDeviceId();
    const lastSyncAt = localId ? db.getLastSyncAt(localId) : null;
    return adapter.sources.map((s) => {
      const sourceCfg = (cfg.sources || []).find((item) => item.source === s.id);
      const dir = sourceCfg?.dataDir || s.detect();
      return {
        source: s.id,
        name: s.name,
        detected: !!dir,
        dataDir: dir,
        readable: dir ? s.validate(dir) : false,
        lastSyncAt,
      };
    });
  });


  ipcMain.handle("get_summary", (_e, args) => db.getSummary(args.mode, args.deviceId, args.source));
  ipcMain.handle("get_trend", (_e, args) => db.getTrend(args.mode, args.days, args.deviceId, args.source, args.day));
  ipcMain.handle("get_heatmap", (_e, args) => db.getHeatmap(args.mode, args.start, args.end, args.deviceId, args.source));
  ipcMain.handle("get_aggregate", (_e, args) => db.getAggregate(args.mode, args.dim, args.from, args.to, args.source));

  ipcMain.handle("get_dimensions", (_e, args) => db.getDimensions(args.dim, args.source));
  ipcMain.handle("get_device_breakdowns", (_e, args) => db.getDeviceBreakdowns(db.getLocalDeviceId(), args.mode, args.deviceId, args.source));
  ipcMain.handle("get_records", (_e, args) => db.getRecords(args));

  ipcMain.handle("start_sync", async (_e, args) => {


    const p = sync.progress();
    if (p && p.running) return { ok: false, message: "同步正在进行中" };
    if (p && p.restoring) return { ok: false, message: "正在恢复备份，请稍候" };

    if (syncBusy()) return { ok: false, message: "本地统计进行中，请稍后再同步" };
    const cfg = config.loadConfig();
    const opts = args && args.mode === "backup" ? { mode: "backup" } : {};
    sync.run(cfg, opts).catch((e) => console.error("[sync]", e));
    return null;
  });

  ipcMain.handle("cancel_sync", () => {
    sync.cancel();
    return null;
  });

  ipcMain.handle("get_sync_progress", () => sync.progress());
  ipcMain.handle("get_sync_logs", (_e, args) => db.getLogs(args || {}));
  ipcMain.handle("clear_sync_logs", () => {
    db.clearLogs();
    return null;
  });

  ipcMain.handle("get_backup_info", () => {
    try {
      const cfg = config.loadConfig();
      const dir = config.resolveBackupDir(cfg);
      const file = path.join(dir, config.BACKUP_FILE);
      let archiveExists = false;
      let archiveSize = 0;
      let lastBackupAt = null;
      try {
        const st = fs.statSync(file);
        archiveExists = true;
        archiveSize = st.size;
        lastBackupAt = Math.floor(st.mtimeMs);
      } catch {   }
      if (!lastBackupAt) lastBackupAt = Number(db.getMeta("local_backup_at")) || null;
      return {
        ok: true,
        dir,
        isDefault: !(cfg.localBackup && typeof cfg.localBackup.dir === "string" && cfg.localBackup.dir.trim()),
        lastBackupAt,
        archiveExists,
        archiveSize,
      };
    } catch (e) {
      return { ok: false, message: e.message, dir: "", isDefault: true, lastBackupAt: null, archiveExists: false, archiveSize: 0 };
    }
  });


  ipcMain.handle("browse_backup_file", async () => {
    const { dialog } = require("electron");
    const result = await dialog.showOpenDialog({
      title: "选择备份压缩包",
      filters: [{ name: "备份压缩包", extensions: ["zip"] }],
      properties: ["openFile"],
    });
    if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
      return { ok: false, canceled: true, path: null };
    }
    return { ok: true, canceled: false, path: result.filePaths[0] };
  });


  ipcMain.handle("restore_backup", async (_e, args) => {
    try {
      const p = args && args.path;
      if (!p || typeof p !== "string") return { ok: false, message: "缺少压缩包路径" };
      return await sync.startRestore(p);
    } catch (e) {
      return { ok: false, message: `恢复失败：${e.message}` };
    }
  });


  ipcMain.handle("get_devices", (_e, args) => {
    const cfg = config.loadConfig();
    const localId = sync.ensureLocalDeviceId(cfg);
    db.upsertDevice(localId, cfg.deviceName || "这台电脑", sync.enabledSourceIds(cfg).join(","), db.getLastSyncAt(localId));
    return db.getDevices(localId, args.mode, args.source);
  });


  ipcMain.handle("delete_device", async (_e, args) => {
    const deviceId = args && args.deviceId;
    try {
      if (!deviceId || typeof deviceId !== "string") return { ok: false, message: "缺少设备 ID" };
      const localId = db.getLocalDeviceId();
      if (deviceId === localId) return { ok: false, message: "本机设备不能删除" };

      if (syncBusy()) return { ok: false, message: "同步或恢复正在进行中，请稍后再删除设备" };
      const cfg = config.loadConfig();
      const hasRemote = !!(cfg.webdav && cfg.webdav.endpoint && String(cfg.webdav.endpoint).trim());
      if (hasRemote) {
        await webdav.remove(
          webdav.joinUrl(cfg.webdav.endpoint, cfg.webdav.root, `${sync.DEVICES_DIR}/${deviceId}.json`),
          cfg.webdav
        );
        await webdav.remove(
          webdav.joinUrl(cfg.webdav.endpoint, cfg.webdav.root, `${sync.DATA_DIR}/${deviceId}`),
          cfg.webdav
        );
      }
      db.deleteDeviceData(deviceId);
      db.addLog("merge", "info", hasRemote ? `已删除退役设备 ${deviceId}（本地记录与 WebDAV 数据）` : `已删除退役设备 ${deviceId} 的本地记录（未配置 WebDAV，远端未动）`);

      return {
        ok: true,
        message: hasRemote
          ? "设备已删除"
          : "设备本地记录已删除；未配置 WebDAV，若远端存有该设备数据，重新配置并同步后会再次拉取",
      };
    } catch (e) {
      return { ok: false, message: `删除设备失败：${e.message}` };
    }
  });


  ipcMain.handle("export_data", async (_e, args) => {
    try {
      const ext = args.format === "json" ? "json" : "csv";

      const filter = args.filter && typeof args.filter === "object" ? args.filter : {};
      const { content, count } = args.format === "json" ? db.exportJson(filter) : db.exportCsv(filter);
      const dir = app.getPath("downloads");

      const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 23);
      const file = path.join(dir, `dosage-export-${stamp}.${ext}`);

      const buf = args.format === "json" ? content : "\uFEFF" + content;
      await fs.promises.writeFile(file, buf, "utf8");

      return { ok: true, path: file, message: count > 0 ? `导出成功（${count} 条记录）` : "导出成功，但当前筛选条件下没有任何记录" };
    } catch (e) {
      return { ok: false, path: null, message: `导出失败：${e.message}` };
    }
  });


  ipcMain.handle("get_prices", () => db.listCurrentPrices());

  ipcMain.handle("get_price_versions", (_e, args) => db.listPriceVersions(args.providerId || null, args.modelId));

  ipcMain.handle("save_price", (_e, args) => {
    try {
      const cfg = config.loadConfig();
      db.savePrice(args.price, cfg.deviceName || "这台电脑");
      return { ok: true, message: "价格已保存，历史费用已按新版本重算" };
    } catch (e) {
      return { ok: false, message: e.message };
    }
  });

  ipcMain.handle("delete_model_prices", (_e, args) => {
    try {
      db.deleteModelPrices(args.providerId || null, args.modelId);
      return { ok: true, message: `已删除 ${args.modelId} 的全部价格版本` };
    } catch (e) {
      return { ok: false, message: e.message };
    }
  });

  ipcMain.handle("get_unpriced_models", () => db.listUnpricedModels());

  ipcMain.handle("pull_remote_pricing", async (_e, args) => {
    try {
      const cfg = config.loadConfig();
      const rp = (cfg.billing && cfg.billing.remotePricing) || {};
      if (!rp.url) return { ok: false, message: "未配置拉取网址" };
      const r = await billing.pullRemotePricing({
        url: rp.url, hashUrl: rp.hashUrl, proxy: cfg.billing.importProxy || "", force: !!(args && args.force),
      });
      if (r.action === "unchanged") return { ok: true, message: "远程价格源无变化，本地价格已是最新" };
      if (r.action === "skipped") return { ok: false, message: r.reason || "已跳过" };
      return { ok: true, message: `拉取完成：新增 ${r.added} · 调价 ${r.updated} · 未变 ${r.skipped}（本地 ${r.models} 个模型命中，远端共 ${r.total} 个）` };
    } catch (e) {
      return { ok: false, message: `拉取失败：${e.message}` };
    }
  });

  ipcMain.handle("get_remote_pricing_status", () => {
    const cfg = config.loadConfig();
    const rp = (cfg.billing && cfg.billing.remotePricing) || {};
    const st = billing.getRemotePricingStatus();
    return { ...rp, ...st };
  });

  function skippedSummary(s) {
    if (!s || typeof s !== "object") return "";
    const parts = [];
    if (s.request && s.request.length) parts.push(`${s.request.length} 个按次计费`);
    if (s.tiered && s.tiered.length) parts.push(`${s.tiered.length} 个阶梯计费`);
    if (s.suspect && s.suspect.length) parts.push(`${s.suspect.length} 个倍率异常`);
    if (s.invalid && s.invalid.length) parts.push(`${s.invalid.length} 个倍率无效`);
    return parts.length ? `；已跳过 ${parts.join("、")}` : "";
  }

  ipcMain.handle("pull_newapi_pricing", async (_e, args) => {
    try {
      const cfg = config.loadConfig();
      const na = (cfg.billing && cfg.billing.newApi) || {};
      if (!na.baseUrl) return { ok: false, message: "未配置 New API 站点地址" };
      const r = await billing.pullNewApiPricing({
        baseUrl: na.baseUrl, token: na.token, group: na.group,
        proxy: (cfg.billing && cfg.billing.importProxy) || "",
        force: !!(args && args.force),
      });
      if (r.action === "unchanged") return { ok: true, message: "站点价格无变化，本地价格已是最新" };
      if (r.action === "skipped") return { ok: false, message: r.reason || "已跳过" };
      if (r.action === "empty") {
        return { ok: false, message: `未匹配到任何本地模型（站点共 ${r.total} 个模型）${skippedSummary(r.skipped)}，已保留原价格` };
      }
      return {
        ok: true,
        message: `拉取完成：新增 ${r.added} · 调价 ${r.updated} · 未变 ${r.same}（命中 ${r.models}/${r.total} 个模型，分组 ${r.group || "default"} ×${r.groupRatio}）`
          + (r.shadowed ? `；其中 ${r.shadowed} 个已有手动价，New API 价暂不生效` : "")
          + skippedSummary(r.skipped),
      };
    } catch (e) {
      return { ok: false, message: `拉取失败：${e.message}` };
    }
  });

  ipcMain.handle("get_newapi_pricing_status", () => {
    const cfg = config.loadConfig();
    const na = (cfg.billing && cfg.billing.newApi) || {};

    return { ...na, token: na.token ? config.PASSWORD_MASK : "", ...billing.getNewApiStatus() };
  });

  ipcMain.handle("preview_newapi_pricing", async () => {
    try {
      const cfg = config.loadConfig();
      const na = (cfg.billing && cfg.billing.newApi) || {};
      if (!na.baseUrl) return { ok: false, message: "未配置 New API 站点地址" };
      const r = await billing.previewNewApi({
        baseUrl: na.baseUrl, token: na.token, group: na.group,
        proxy: (cfg.billing && cfg.billing.importProxy) || "",
      });
      return { ok: true, ...r };
    } catch (e) {
      return { ok: false, message: e.message };
    }
  });


  ipcMain.handle("apply_newapi_pricing", (_e, args) => {
    try {
      const items = Array.isArray(args && args.items) ? args.items : [];
      if (!items.length) return { ok: false, message: "没有勾选任何条目" };

      const entries = items.map((it) => ({
        providerId: null,
        modelId: it.modelId,
        inputPerM: it.inputPerM,
        outputPerM: it.outputPerM,
        cacheReadPerM: it.cacheReadPerM,
        cacheWritePerM: it.cacheWritePerM,
        currency: it.currency,
      }));
      const r = db.applySourcePricing(entries, "newapi");
      return { ok: true, message: `已应用 ${r.added + r.updated} 项（新增 ${r.added} · 调价 ${r.updated} · 未变 ${r.skipped}），历史费用已重算` };
    } catch (e) {
      return { ok: false, message: `应用失败：${e.message}` };
    }
  });

  ipcMain.handle("import_prices_preview", async (_e, args) => {
    try {
      const cfg = config.loadConfig();
      const proxy = (cfg.billing && cfg.billing.importProxy) || "";
      return { ok: true, ...(await billing.previewImport(args.source, proxy)) };
    } catch (e) {
      return { ok: false, message: e.message, additions: [], changes: [], missing: [] };
    }
  });

  ipcMain.handle("import_prices_apply", (_e, args) => {
    try {
      const cfg = config.loadConfig();
      const n = billing.applyImport(args.items, args.effectiveFrom, cfg.deviceName || "这台电脑");
      return { ok: true, message: `已导入 ${n} 条价格，历史费用已重算` };
    } catch (e) {
      return { ok: false, message: e.message };
    }
  });


  ipcMain.handle("add_alias", (_e, args) => {
    try {
      const r = db.addAlias(args.alias, args.targetModelId);

      let message = `已将 ${args.alias} 归并到 ${args.targetModelId}，历史费用已重算`;
      if (r.affected === 0) message = `已将 ${args.alias} 归并到 ${args.targetModelId}（该模型暂无用量记录）`;
      else if (r.unresolved > 0) message = `归并已生效，但仍有 ${r.unresolved} 条记录无价格可套用：目标模型缺少可匹配的价格行，请拉取价格或手动填价`;
      return { ok: true, message };
    } catch (e) {
      return { ok: false, message: e.message };
    }
  });
  ipcMain.handle("remove_alias", (_e, args) => {
    try {
      db.removeAlias(args.alias);
      return { ok: true, message: `已取消 ${args.alias} 的归并，相关费用按未配置重算` };
    } catch (e) {
      return { ok: false, message: e.message };
    }
  });
  ipcMain.handle("list_aliases", () => db.listAliases());


  ipcMain.handle("sync_open_data_dir", async () => {
    const dir = config.dataDir();
    await shell.openPath(dir);
    return null;
  });

  ipcMain.handle("sync_get_data_dir", () => config.dataDir());


  ipcMain.handle("get_data_dir_info", () => {
    const custom = config.customDataDir();
    return {
      dataDir: config.dataDir(),
      defaultDataDir: config.defaultDataDir(),
      isCustom: !!custom,
    };
  });


  ipcMain.handle("browse_data_dir", async () => {
    const { dialog } = require("electron");
    const result = await dialog.showOpenDialog({
      title: "选择数据缓存目录",
      defaultPath: config.dataDir(),
      properties: ["openDirectory", "createDirectory"],
    });
    if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
      return { ok: false, canceled: true, path: null };
    }
    return { ok: true, canceled: false, path: result.filePaths[0] };
  });


  ipcMain.handle("set_data_dir", (_e, args) => {
    const target = args && args.path;
    const migrate = !!(args && args.migrate);
    try {

      if (syncBusy()) return { ok: false, message: "同步或恢复正在进行中，请稍后再修改目录" };
      const check = config.validateDataDir(target);
      if (!check.ok) return check;
      const newDir = check.resolved;
      const oldDir = config.dataDir();

      db.addLog("merge", "info",
        migrate
          ? `数据缓存目录已迁移到 ${newDir}（原目录数据已复制，重启后生效）`
          : `数据缓存目录已更改为 ${newDir}（保留原目录，重启后生效）`);
      const migrated = migrate && config.migrateDataDir(oldDir, newDir);
      config.setCustomDataDir(newDir);
      return {
        ok: true,
        message: migrated
          ? `目录已更改并迁移缓存数据，重启应用后生效`
          : `目录已更改，重启应用后生效`,
        migrated,
        dataDir: newDir,
        defaultDataDir: config.defaultDataDir(),
      };
    } catch (e) {
      return { ok: false, message: `设置数据目录失败：${e.message}` };
    }
  });


  ipcMain.handle("reset_data_dir", () => {
    try {
      config.clearCustomDataDir();
      return { ok: true, message: "已恢复默认目录，重启应用后生效", dataDir: config.defaultDataDir(), defaultDataDir: config.defaultDataDir() };
    } catch (e) {
      return { ok: false, message: e.message };
    }
  });

  ipcMain.handle("reset_local_cache", () => {
    try {
      if (syncBusy()) return { ok: false, message: "同步或恢复正在进行中，请稍后再清空" };
      db.clearLocalCache(db.getLocalDeviceId());
      db.addLog("merge", "info", "已清空本地缓存（WebDAV 数据不受影响，下次同步将自动重拉）");
      return { ok: true, message: "本地缓存已清空" };
    } catch (e) {
      return { ok: false, message: e.message };
    }
  });


}

module.exports = { registerSync };
