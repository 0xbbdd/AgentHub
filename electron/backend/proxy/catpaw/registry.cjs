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

const log = require("./log.cjs");


const CLIENT_SESSION_TTL_MS = 2 * 60 * 60 * 1000;

const CLIENT_TOOL_SESSION_TTL_MS = 10 * 60 * 1000;

const MAX_CLIENT_SESSIONS = 200;


function sessionRecord({
  conversationId,
  fingerprints,
  modelType,
  accountId,
  createdAt,
  inflight = false,
  sessionId,
  pendingCallIds = [],
  turnRequestId = null,
}) {
  return {
    conversationId: String(conversationId || ""),
    fingerprints: Array.isArray(fingerprints) ? fingerprints : [],
    modelType: Number(modelType) || 0,
    accountId: String(accountId || ""),
    createdAt: Number(createdAt) || 0,
    lastActiveAt: 0,
    inflight: !!inflight,
    sessionId: String(sessionId || ""),
    pendingCallIds: Array.isArray(pendingCallIds) ? pendingCallIds : [],
    turnRequestId: turnRequestId || null,
  };
}

function ttlMs(record) {
  return record.sessionId ? CLIENT_SESSION_TTL_MS : CLIENT_TOOL_SESSION_TTL_MS;
}

function isExpired(record, now) {
  return now >= record.lastActiveAt + ttlMs(record);
}

function isAwaitingToolResults(record) {
  return record.pendingCallIds.length > 0;
}


function identityOf(accountId, userId) {
  return { accountId: String(accountId || ""), userId: String(userId || "") };
}

function identityMatches(a, b) {
  return a.accountId === b.accountId && a.userId === b.userId;
}

const REASONS = {
  SyncMismatch: "sync-mismatch",
  ModelMismatch: "model-mismatch",
  AccountMismatch: "account-mismatch",
  IdentityChanged: "identity-changed",
  Expired: "expired",
  EvictedCapacity: "evicted-capacity",
  Replaced: "replaced-by-new-conversation",
  AccountSwitch: "account-switch",
  UpstreamRejected: "upstream-rejected",
  Explicit: "explicit",
};

class SessionRegistry {
  constructor() {
    this.sessions = new Map();
    this.anonymous = new Map();
    this.callIndex = new Map();
    this.inflight = new Set();
    this.recordIdentities = new Map();
    this.currentIdentities = new Map();
    this.inflightIdentities = new Map();
    this.sequence = 0;
    this.lastSequence = new Map();
    this.generation = 0;
  }

  markInflight(sessionId, identity) {
    if (!sessionId) return true;
    if (this.inflight.has(sessionId)) return false;
    this.inflight.add(sessionId);


    this.inflightIdentities.set(sessionId, identity || identityOf("", ""));
    const record = this.sessions.get(sessionId);
    if (record) record.inflight = true;
    return true;
  }


  releaseInflight(sessionId) {
    if (!sessionId) return false;
    const removed = this.inflight.delete(sessionId);
    this.inflightIdentities.delete(sessionId);
    const record = this.sessions.get(sessionId);
    if (record) record.inflight = false;
    return removed;
  }

  isInflight(sessionId) {
    return !!sessionId && this.inflight.has(sessionId);
  }


  resolve(sessionId, modelType, accountId) {
    const now = Date.now();
    this._cleanupExpired(now);
    if (!sessionId) return { kind: "rebuild", reason: null };
    const record = this.sessions.get(sessionId);
    if (!record) return { kind: "rebuild", reason: null };
    if (record.modelType !== Number(modelType)) {
      this._invalidate(sessionId, REASONS.ModelMismatch);
      return { kind: "rebuild", reason: REASONS.ModelMismatch };
    }
    if (record.accountId !== String(accountId || "")) {
      this._invalidate(sessionId, REASONS.AccountMismatch);
      return { kind: "rebuild", reason: REASONS.AccountMismatch };
    }
    if (!this._identityConsistent(record)) {
      this._invalidate(sessionId, REASONS.IdentityChanged);
      return { kind: "rebuild", reason: REASONS.IdentityChanged };
    }
    record.lastActiveAt = now;
    record.inflight = this.inflight.has(sessionId);
    this.sessions.set(sessionId, record);
    this._touch(record.conversationId);
    return { kind: "reuse", record };
  }

  register(record) {
    const now = Date.now();
    record.lastActiveAt = now;
    const identity = this.inflightIdentities.get(record.sessionId)
      || this.currentIdentities.get(record.accountId);
    if (identity) this.recordIdentities.set(record.conversationId, identity);
    if (!record.sessionId) {
      this._registerAnonymous(record);
      return;
    }
    const previous = this.sessions.get(record.sessionId);
    if (previous) {
      if (previous.conversationId !== record.conversationId) {
        this._invalidate(record.sessionId, REASONS.Replaced);
      } else {
        this._clearCallIndex(previous);
      }
    }
    if (this.sessions.size >= MAX_CLIENT_SESSIONS && !this.sessions.has(record.sessionId)) {
      this._evictLru();
    }
    record.inflight = this.inflight.has(record.sessionId);
    this._touch(record.conversationId);
    this._indexCalls(record);
    this.sessions.set(record.sessionId, record);
  }

  lookupByCallId(callId) {
    if (!callId) return null;
    const conversationId = this.callIndex.get(callId);
    if (!conversationId) return null;
    let record = null;
    for (const item of this.sessions.values()) {
      if (item.conversationId === conversationId) {
        record = item;
        break;
      }
    }
    if (!record) record = this.anonymous.get(conversationId) || null;
    if (!record) return null;
    if (!this._identityConsistent(record)) return null;
    return record;
  }


  lookupByConversation(conversationId) {
    if (!conversationId) return null;
    for (const record of this.sessions.values()) {
      if (record.conversationId === conversationId) return record;
    }
    return this.anonymous.get(conversationId) || null;
  }


  invalidate(sessionId, reason) {
    if (!sessionId) return null;
    return this._invalidate(sessionId, reason);
  }


  invalidateByConversation(conversationId, reason) {
    if (!conversationId) return null;
    for (const [sessionId, record] of this.sessions) {
      if (record.conversationId === conversationId) return this._invalidate(sessionId, reason);
    }
    return this._removeAnonymous(conversationId, reason);
  }


  clearAll() {
    const count = this.sessions.size + this.anonymous.size;
    this.sessions.clear();
    this.anonymous.clear();
    this.callIndex.clear();
    this.lastSequence.clear();
    this.recordIdentities.clear();
    this.generation += 1;
    return count;
  }


  clearAccount(accountId) {
    const wanted = String(accountId || "");
    let count = 0;
    const sessionIds = [];
    for (const [sessionId, record] of this.sessions) {
      if (record.accountId === wanted) sessionIds.push(sessionId);
    }
    for (const sessionId of sessionIds) {
      if (this._invalidate(sessionId, REASONS.AccountSwitch)) count += 1;
    }
    const anonymousIds = [];
    for (const [conversationId, record] of this.anonymous) {
      if (record.accountId === wanted) anonymousIds.push(conversationId);
    }
    for (const conversationId of anonymousIds) {
      if (this._removeAnonymous(conversationId, REASONS.AccountSwitch)) count += 1;
    }
    return count;
  }

  reconcileIdentity(identity) {
    const accountId = String((identity && identity.accountId) || "");
    const known = this.currentIdentities.get(accountId);
    if (known && identityMatches(known, identity)) return 0;
    const previous = this.currentIdentities.has(accountId);
    this.currentIdentities.set(accountId, identity);
    if (!previous) {


      return 0;
    }
    let count = 0;
    const victims = [];
    for (const [sessionId, record] of this.sessions) {
      if (record.accountId !== accountId) continue;
      const recorded = this.recordIdentities.get(record.conversationId);
      if (recorded && !identityMatches(recorded, identity)) victims.push(sessionId);
    }
    for (const sessionId of victims) {
      if (this._invalidate(sessionId, REASONS.IdentityChanged)) count += 1;
    }
    const anonymousVictims = [];
    for (const [conversationId, record] of this.anonymous) {
      if (record.accountId !== accountId) continue;
      const recorded = this.recordIdentities.get(conversationId);
      if (recorded && !identityMatches(recorded, identity)) anonymousVictims.push(conversationId);
    }
    for (const conversationId of anonymousVictims) {
      if (this._removeAnonymous(conversationId, REASONS.IdentityChanged)) count += 1;
    }
    return count;
  }

  stats() {
    return {
      generation: this.generation,
      sessions: this.sessions.size,
      anonymousToolSessions: this.anonymous.size,
      inflight: this.inflight.size,
    };
  }

  _cleanupExpired(now) {
    const expired = [];
    for (const [sessionId, record] of this.sessions) {
      if (isExpired(record, now)) expired.push(sessionId);
    }
    for (const sessionId of expired) this._invalidate(sessionId, REASONS.Expired);
    const expiredAnonymous = [];
    for (const [conversationId, record] of this.anonymous) {
      if (isExpired(record, now)) expiredAnonymous.push(conversationId);
    }
    for (const conversationId of expiredAnonymous) this._removeAnonymous(conversationId, REASONS.Expired);
  }

  _invalidate(sessionId, reason) {
    const record = this.sessions.get(sessionId);
    if (!record) return null;
    this.sessions.delete(sessionId);
    this._clearCallIndex(record);
    this.lastSequence.delete(record.conversationId);
    this.recordIdentities.delete(record.conversationId);
    logRemoval(record, reason);
    return record;
  }

  _removeAnonymous(conversationId, reason) {
    const record = this.anonymous.get(conversationId);
    if (!record) return null;
    this.anonymous.delete(conversationId);
    this._clearCallIndex(record);
    this.lastSequence.delete(conversationId);
    this.recordIdentities.delete(conversationId);
    logRemoval(record, reason);
    return record;
  }

  _evictLru() {
    let victim = null;
    let victimSequence = Infinity;
    for (const record of this.sessions.values()) {
      const seq = this.lastSequence.has(record.conversationId) ? this.lastSequence.get(record.conversationId) : -1;
      if (seq < victimSequence) {
        victimSequence = seq;
        victim = record.sessionId;
      }
    }
    if (victim) this._invalidate(victim, REASONS.EvictedCapacity);
  }

  _registerAnonymous(record) {
    const conversationId = record.conversationId;
    const previous = this.anonymous.get(conversationId);
    this.anonymous.set(conversationId, record);
    if (previous) this._clearCallIndex(previous);
    this._touch(conversationId);
    this._indexCalls(record);
  }

  _indexCalls(record) {
    for (const callId of record.pendingCallIds) {
      if (callId) this.callIndex.set(callId, record.conversationId);
    }
  }

  _clearCallIndex(record) {
    for (const callId of record.pendingCallIds) {
      if (this.callIndex.get(callId) === record.conversationId) this.callIndex.delete(callId);
    }
  }

  _touch(conversationId) {
    this.sequence += 1;
    this.lastSequence.set(conversationId, this.sequence);
  }

  _identityConsistent(record) {
    const recorded = this.recordIdentities.get(record.conversationId);
    const current = this.currentIdentities.get(record.accountId);
    if (recorded && current) return identityMatches(recorded, current);
    return true;
  }
}


function logRemoval(record, reason) {
  log.verbose(`session-remove reason=${reason} sessionId=${shortId(record.sessionId)} conversationId=${shortId(record.conversationId)} syncedCount=${record.fingerprints.length}`);
}

function shortId(value) {
  const text = String(value || "");
  if (!text) return "-";
  return text.slice(0, 8);
}


const singleton = new SessionRegistry();

module.exports = {
  SessionRegistry,
  registry: singleton,
  sessionRecord,
  isExpired,
  ttlMs,
  isAwaitingToolResults,
  identityOf,
  shortId,
  CLIENT_SESSION_TTL_MS,
  CLIENT_TOOL_SESSION_TTL_MS,
  MAX_CLIENT_SESSIONS,
  REASONS,
};
