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
const CatPawError = require("./errors.cjs");
const log = require("./log.cjs");
const util = require("../util.cjs");
const { resolveCredentials } = require("./credentials.cjs");
const { prepare } = require("./prepare.cjs");
const { decide, submittedFingerprints } = require("./decision.cjs");
const { fingerprintsFor } = require("./fingerprint.cjs");
const { registry, identityOf, isAwaitingToolResults, REASONS, shortId } = require("./registry.cjs");
const { HistoryFingerprints, FinishGuard, turnContext, driveStream } = require("./turnExecutor.cjs");
const { postJson, reportStatus, reportTerminal, stopTurn, turnRequest, upstreamBaseUrl, settings } = require("./upstreamHttp.cjs");


function identityFields() {
  const cfg = settings();
  return {
    source: String(cfg.source),
    mode: String(cfg.mode),
    toolVersion: String(cfg.toolVersion),
    permissionMode: String(cfg.permissionMode),
  };
}

function sessionIdOf(ctx) {
  const raw = String((ctx.meta && ctx.meta.conversationId) || util.stableConvId(ctx.body && ctx.body.messages) || "").trim();
  if (!raw || raw.length > 256) return "";
  return raw;
}


function roundBody(prepared, conversationId, messages) {
  const identity = identityFields();
  const body = {
    conversationId,
    source: identity.source,
    messages,
    modelType: prepared.resolution.modelType,
    mode: identity.mode,
    permissionMode: identity.permissionMode,
    toolVersion: identity.toolVersion,
  };
  if (prepared.systemPrompt) body.systemPromptContext = { systemPromptOverride: prepared.systemPrompt };
  if (prepared.rulesMessage) body.rulesMessage = prepared.rulesMessage;
  const declarative = {};
  if (prepared.effort) declarative.effort = prepared.effort;
  if (prepared.context) declarative.context = prepared.context;
  if (Object.keys(declarative).length) {
    body.requestContext = { modelParams: { declarativeParams: declarative } };
  }
  return body;
}


function buildTurnBody(prepared, decision, guard) {
  const message = decision.mode === "tool-continuation" ? decision.continuation : prepared.finalMessage;
  if (!message) throw CatPawError.badRequest("工具结果续接请求缺少 tool 消息");
  const finalType = String(message.type || "");
  const availableTools = prepared.selectedTools.map((tool) => tool.name);
  const identity = identityFields();
  const body = {
    conversationId: guard.conversationId,
    turnRequestId: guard.turnRequestId,
    source: identity.source,
    action: "turn",
    message,
    modelType: prepared.resolution.modelType,
    mode: identity.mode,
    permissionMode: identity.permissionMode,
    toolVersion: identity.toolVersion,
    toolConfigs: prepared.selectedTools,
    availableTools,
  };
  if (prepared.systemPrompt) body.systemPromptContext = { systemPromptOverride: prepared.systemPrompt };
  if (prepared.rulesMessage) body.rulesMessage = prepared.rulesMessage;
  return { body, finalType };
}

function isBusyError(error) {
  return String((error && error.message) || "").includes("执行中");
}


async function submitRound(baseUrl, credentials, prepared, conversationId, messages) {
  const startedAt = Date.now();
  await postJson(baseUrl, "/api/agent/conversation/round", credentials, roundBody(prepared, conversationId, messages));
  log.verbose(`round 完成 conversationId=${shortId(conversationId)} msgs=${messages.length} durationMs=${Date.now() - startedAt}`);
}


async function submitRoundWithSelfHeal(baseUrl, credentials, prepared, guard, decision, sessionId) {
  try {
    await submitRound(baseUrl, credentials, prepared, guard.conversationId, decision.roundMessages || []);
    return "fresh";
  } catch (error) {
    if (decision.mode !== "session-round" || !isBusyError(error)) throw error;
    log.verbose("上一轮仍在上游执行中，作废会话映射并改为全新会话重试一次");
    registry.invalidate(sessionId, REASONS.UpstreamRejected);
    guard.conversationId = util.uuid();
    await submitRound(baseUrl, credentials, prepared, guard.conversationId, prepared.messages);
    return "healed";
  }
}

async function runConversation(ctx) {
  const credentials = resolveCredentials(ctx.account, ctx.secrets);
  if (!String(credentials.token || "").trim()) {
    throw new CatPawError(503, "CatPaw 没有可用的登录凭证：请在账号页添加账号，或配置环境变量", { fatal: true });
  }
  const prepared = prepare(ctx.body);
  return execute(ctx, prepared, credentials);
}

async function execute(ctx, prepared, credentials) {
  const body = ctx.body || {};
  const emit = typeof ctx.emit === "function" ? ctx.emit : () => {};
  const baseUrl = upstreamBaseUrl();
  const sessionId = sessionIdOf(ctx);
  const stateless = body.stream !== true;
  const accountId = String((ctx.account && ctx.account.id) || "");
  const identity = identityOf(accountId, credentials.uid);

  registry.reconcileIdentity(identity);

  let inflight = false;
  if (sessionId && !stateless) {
    inflight = registry.markInflight(sessionId, identity);
    if (!inflight) log.verbose("同一会话已有流式请求在跑，本次走独立 conversation");
  }
  const persistent = inflight;

  let decision;
  try {
    decision = decide({
      rawMessages: Array.isArray(body.messages) ? body.messages : [],
      sessionId,
      modelType: prepared.resolution.modelType,
      accountId,
      prepared,
      persistent,
    });
  } catch (error) {

    if (inflight) registry.releaseInflight(sessionId);
    throw error;
  }

  const tctx = turnContext({
    baseUrl,
    credentials,
    conversationId: decision.conversationId,
    turnRequestId: util.uuid(),
    modelName: prepared.resolution.displayName,
    modelType: prepared.resolution.modelType,
    accountId,
    sessionId,
    persistent,
    choice: prepared.choice,
    registry,
  });
  let history = new HistoryFingerprints(
    decision.session ? decision.session.fingerprints : [],
    submittedFingerprints(decision)
  );
  const guard = new FinishGuard(tctx, inflight);
  try {
    if (decision.roundMessages) {


      const session = decision.session;
      if (session && isAwaitingToolResults(session) && session.turnRequestId) {
        await stopTurn(baseUrl, credentials, session.conversationId, session.turnRequestId);
        await reportTerminal(baseUrl, credentials, session.conversationId, "canceled", null);
      }
      const outcome = await submitRoundWithSelfHeal(baseUrl, credentials, prepared, guard, decision, sessionId);
      if (outcome === "healed") {


        history = new HistoryFingerprints([], fingerprintsFor(prepared.messages));
        tctx.conversationId = guard.conversationId;
      }

      try {
        await reportStatus(baseUrl, credentials, guard.conversationId, "running", null);
      } catch (error) {

        guard.markActive();
        await guard.close("failed", error);
        throw error;
      }
    }
    guard.markActive();

    const turn = buildTurnBody(prepared, decision, guard);
    if (decision.mode !== "tool-continuation" && turn.finalType !== "user" && persistent) {


      registry.invalidate(sessionId, REASONS.Explicit);
      await guard.close("failed", null);
      throw CatPawError.badRequest("工具会话已失效，请重新发起当前回合");
    }
    log.verbose(
      `mode=${decision.mode} conversationId=${shortId(guard.conversationId)} modelType=${prepared.resolution.modelType}`
      + ` msgs=${prepared.messages.length} roundMsgs=${decision.roundMessages ? decision.roundMessages.length : 0}`
      + ` finalType=${turn.finalType} tools=${prepared.selectedTools.length} stream=${body.stream === true}`
      + ` persistent=${persistent} stateless=${stateless}`
    );

    let stream;
    try {
      stream = await turnRequest(baseUrl, credentials, turn.body);
    } catch (error) {


      log.verbose(`turn 请求失败: ${error.message}`);
      await guard.close("failed", error);
      throw error;
    }
    await driveStream(tctx, stream, guard, history, emit);
    return { status: 200, planLimit: false };
  } catch (error) {

    if (!guard.settled && guard.active) {


      log.verbose(`轮次未显式收尾（异常路径），补 stop + canceled：${(error && error.message) || ""}`);
      await guard.interrupt();
      await guard.close("canceled", null);
    } else if (!guard.settled) {
      await guard.close("canceled", null);
    }
    throw error;
  }
}

module.exports = { runConversation, sessionIdOf, buildTurnBody, isBusyError };
