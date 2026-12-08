/**
 * ============================================================
 *  作者：沐晖
 *  日期：2026-10-21
 *  版权声明：本代码归沐晖所有。
 *    · 禁止滥用本人代码（含用于违法违规、恶意攻击、侵犯他人权益等用途）；
 *    · 禁止在未经本人授权的情况下直接搬运本代码（含复制、转载、用于商业项目）。
 *    此注释为版权与授权声明，禁止删除。
 * ============================================================
 */

"use strict";
const fs = require("node:fs");
const path = require("node:path");
const store = require("./store.cjs");


const DEFAULTS = {

  "model_map.json": {
    "deepseek-v4-flash": ["DeepSeek-V4-Flash", "deepseek_v4_flash__dev"],
    "deepseek-v4": ["DeepSeek-V4", "deepseek_v4__dev"],
    "glm-4.6": ["GLM-4.6", "glm_4_6__dev"],
    "kimi-k2": ["Kimi-K2", "kimi_k2__dev"],
    "doubao-seed-1.6": ["Doubao-Seed-1.6", "doubao_seed_1_6__dev"],
    "qwen3-coder": ["Qwen3-Coder", "qwen3_coder__dev"],
    "minimax-m2": ["MiniMax-M2", "minimax_m2__dev"],
  },

  "wb_models.json": {
    workbuddy: ["claude-sonnet-4.5", "claude-opus-4.1", "gpt-5", "gpt-5-codex", "hy3-preview", "deepseek-v3.2"],
    workbuddy_ai: ["default-model", "fast-model", "deepseek-v4.1-flash", "kimi-k2.8-preview", "glm-5.3", "glm-5.2"],
  },

  "catalog.json": {
    trae: {
      syncedAt: 0,

      models: [
        "Doubao-Seed-Evolving", "Doubao-Seed-2.1-Pro", "seed-code-pro-0430", "Doubao-Seed-2.1-Turbo",
        "computer_use_subagent", "Doubao-Seed-2.0-Code", "browser_use_subagent",
        "glm-5.3", "glm-5.2", "glm-5-turbo", "glm-5",
        "DeepSeek-V4-Flash-Official", "DeepSeek-V4-Flash", "DeepSeek-V4-Pro-Official", "DeepSeek-V4-Pro",
        "kimi-k3", "kimi-k2.7-code", "kimi-k2.6", "minimax-m3",
        "qwen3.8-max", "qwen-3.7-plus", "sagitta", "aquila",
        "custom_model_gemini", "custom_model_placeholder", "custom_model_1M_text", "custom_model_1M",
        "custom_model_doubao_1M", "custom_model_doubao_256k", "custom_model_kimi", "custom_model_claude",
        "custom_model_gpt-5", "custom_model_no-fc", "custom_model_deepseek_chat", "custom_model_deepseek_reasoner",
        "custom_model_deepseek_v4", "file_search_agent", "explore_sub_agent_v2", "summary",


      ].map((id) => ({ id, name: id, rate: null, capabilities: {}, contextLength: 0, maxOutputTokens: 0 })),
    },
    workbuddy: {
      syncedAt: 0,
      models: ["claude-sonnet-4.5", "claude-opus-4.1", "gpt-5", "gpt-5-codex", "hy3-preview", "deepseek-v3.2"]
        .map((id) => ({ id, name: id, rate: null, capabilities: {}, contextLength: 0, maxOutputTokens: 0 })),
    },
    workbuddy_ai: {
      syncedAt: 0,

      models: [
        "default-model", "fast-model", "balanced-model", "primary-model", "deep-model", "kimi-k2.8-preview",
        "deepseek-v4.1-flash", "deepseek-v4.1-flash-sg", "gpt-6-astra", "hy4-preview-f", "hy4-preview", "hy3",
        "gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna", "gpt-5.5", "gpt-5.4", "gemini-3.5-flash", "glm-5.3", "glm-5.2",
      ].map((id) => ({ id, name: id, rate: null, capabilities: {}, contextLength: 0, maxOutputTokens: 0 })),
    },

    raccoon: {
      syncedAt: 0,
      models: ["raccoon-chat-ml-5-5"].map((id) => ({
        id,
        name: id,
        rate: null,
        capabilities: { images: false, reasoning: true, tools: true },
        contextLength: 180000,
        maxOutputTokens: 80000,
      })),
    },

    modelscope: {
      syncedAt: 0,
      models: [

        { id: "deepseek-ai/DeepSeek-V4.1-Flash", name: "DeepSeek-V4.1-Flash", rate: null, capabilities: { images: true, reasoning: true, tools: true }, contextLength: 1000000, maxOutputTokens: 0 },
        { id: "deepseek-ai/DeepSeek-V4-Flash-0731", name: "DeepSeek-V4-Flash-0731", rate: null, capabilities: { images: false, reasoning: true, tools: true }, contextLength: 1000000, maxOutputTokens: 0 },
        { id: "deepseek-ai/DeepSeek-V4-Pro", name: "DeepSeek-V4-Pro", rate: null, capabilities: { images: false, reasoning: true, tools: true }, contextLength: 1000000, maxOutputTokens: 0 },
        { id: "deepseek-ai/DeepSeek-V4-Pro-0813", name: "DeepSeek-V4-Pro-0813", rate: null, capabilities: { images: false, reasoning: true, tools: true }, contextLength: 1000000, maxOutputTokens: 0 },

        { id: "ZhipuAI/GLM-5.3-Flash", name: "GLM-5.3-Flash", rate: null, capabilities: { images: true, reasoning: true, tools: true }, contextLength: 1000000, maxOutputTokens: 0 },
        { id: "ZhipuAI/GLM-5.2", name: "GLM-5.2", rate: null, capabilities: { images: false, reasoning: true, tools: true }, contextLength: 1000000, maxOutputTokens: 0 },
        { id: "ZhipuAI/GLM-4.7-Flash", name: "GLM-4.7-Flash", rate: null, capabilities: { images: false, reasoning: true, tools: true }, contextLength: 0, maxOutputTokens: 0 },
        { id: "Qwen/Qwen3.8-Flash-Next", name: "Qwen3.8-Flash-Next", rate: null, capabilities: { images: false, reasoning: true, tools: true }, contextLength: 1000000, maxOutputTokens: 0 },

        { id: "Qwen/Qwen3.8-27B", name: "Qwen3.8-27B", rate: null, capabilities: { images: false, reasoning: true, tools: true }, contextLength: 0, maxOutputTokens: 0 },
        { id: "Qwen/Qwen3.5-397B-A17B", name: "Qwen3.5-397B-A17B", rate: null, capabilities: { images: false, reasoning: true, tools: true }, contextLength: 0, maxOutputTokens: 0 },
        { id: "Qwen/Qwen3.5-122B-A10B", name: "Qwen3.5-122B-A10B", rate: null, capabilities: { images: false, reasoning: true, tools: true }, contextLength: 0, maxOutputTokens: 0 },
        { id: "Qwen/Qwen3.5-35B-A3B", name: "Qwen3.5-35B-A3B", rate: null, capabilities: { images: false, reasoning: true, tools: true }, contextLength: 0, maxOutputTokens: 0 },
        { id: "Qwen/Qwen3.5-27B", name: "Qwen3.5-27B", rate: null, capabilities: { images: false, reasoning: true, tools: true }, contextLength: 0, maxOutputTokens: 0 },
        { id: "MiniMax/MiniMax-M3", name: "MiniMax-M3", rate: null, capabilities: { images: false, reasoning: true, tools: true }, contextLength: 1000000, maxOutputTokens: 0 },
        { id: "MiniMax/MiniMax-M1-80k", name: "MiniMax-M1-80k", rate: null, capabilities: { images: false, reasoning: true, tools: true }, contextLength: 80000, maxOutputTokens: 0 },
        { id: "meituan-longcat/LongCat-Flash-Lite", name: "LongCat-Flash-Lite", rate: null, capabilities: { images: false, reasoning: false, tools: true }, contextLength: 0, maxOutputTokens: 0 },
        { id: "stepfun-ai/Step-3.5-Flash", name: "Step-3.5-Flash", rate: null, capabilities: { images: false, reasoning: true, tools: true }, contextLength: 0, maxOutputTokens: 0 },
        { id: "stepfun-ai/Step-3.7-Flash", name: "Step-3.7-Flash", rate: null, capabilities: { images: false, reasoning: true, tools: true }, contextLength: 0, maxOutputTokens: 0 },
        { id: "Shanghai_AI_Laboratory/Intern-S1", name: "Intern-S1", rate: null, capabilities: { images: false, reasoning: true, tools: true }, contextLength: 0, maxOutputTokens: 0 },
        { id: "Shanghai_AI_Laboratory/Intern-S2-Preview", name: "Intern-S2-Preview", rate: null, capabilities: { images: false, reasoning: true, tools: true }, contextLength: 0, maxOutputTokens: 0 },
        { id: "mistralai/Mistral-Large-Instruct-2407", name: "Mistral-Large-Instruct-2407", rate: null, capabilities: { images: false, reasoning: false, tools: true }, contextLength: 0, maxOutputTokens: 0 },
        { id: "nex-agi/Nex-N2.5-Pro", name: "Nex-N2.5-Pro", rate: null, capabilities: { images: false, reasoning: true, tools: true }, contextLength: 0, maxOutputTokens: 0 },
        { id: "nex-agi/Nex-N2.5-mini", name: "Nex-N2.5-mini", rate: null, capabilities: { images: false, reasoning: true, tools: true }, contextLength: 0, maxOutputTokens: 0 },
      ],
    },

    lobster: {
      syncedAt: 0,
      models: [

        { id: "deepseek-flash", name: "DeepSeek-V4.1-Flash", rate: 0.05, capabilities: { images: true, reasoning: true, tools: true }, contextLength: 1000000, maxOutputTokens: 0 },
        { id: "deepseek-v4-pro", name: "DeepSeek-V4-Pro", rate: 0.26, capabilities: { images: false, reasoning: true, tools: true }, contextLength: 1000000, maxOutputTokens: 0 },
        { id: "deepseek-v4-flash", name: "DeepSeek-V4-Flash", rate: 0.05, capabilities: { images: false, reasoning: true, tools: true }, contextLength: 1000000, maxOutputTokens: 0 },
        { id: "deepseek-v4-flash-vision-exp", name: "DeepSeek-V4-Flash-Vision-Exp", rate: 0.05, capabilities: { images: true, reasoning: true, tools: true }, contextLength: 1000000, maxOutputTokens: 0 },
        { id: "glm-5.3-flash", name: "GLM-5.3-Flash", rate: 0.06, capabilities: { images: true, reasoning: true, tools: true }, contextLength: 1000000, maxOutputTokens: 0 },
        { id: "glm-5.3-flashx", name: "GLM-5.3-FlashX", rate: 0.15, capabilities: { images: true, reasoning: true, tools: true }, contextLength: 1000000, maxOutputTokens: 0 },
        { id: "MiniMax-M3", name: "MiniMax-M3", rate: 0.24, capabilities: { images: true, reasoning: true, tools: true }, contextLength: 1000000, maxOutputTokens: 0 },

        { id: "MiniMax-M3.1-Flash-Preview", name: "MiniMax-M3.1-Flash-Preview", rate: 0, capabilities: { images: true, reasoning: true, tools: true }, contextLength: 1000000, maxOutputTokens: 0 },
        { id: "MiniMax-M2.7", name: "MiniMax-M2.7", rate: 0.24, capabilities: { images: false, reasoning: true, tools: true }, contextLength: 0, maxOutputTokens: 0 },
        { id: "qwen3.5-plus-2026-04-20", name: "Qwen3.5-plus", rate: 0.12, capabilities: { images: true, reasoning: true, tools: true }, contextLength: 0, maxOutputTokens: 0 },
        { id: "qwen3.6-plus", name: "Qwen3.6-Plus", rate: 0.34, capabilities: { images: true, reasoning: true, tools: true }, contextLength: 0, maxOutputTokens: 0 },
        { id: "doubao-seed-2-1-turbo-260628", name: "Doubao-Seed-2.1-Turbo", rate: 0.34, capabilities: { images: true, reasoning: true, tools: true }, contextLength: 256000, maxOutputTokens: 0 },
        { id: "kimi-k2.5", name: "Kimi-K2.5", rate: 0.41, capabilities: { images: true, reasoning: true, tools: true }, contextLength: 0, maxOutputTokens: 0 },
        { id: "qwen3.7-plus", name: "Qwen3.7-Plus", rate: 0.53, capabilities: { images: true, reasoning: true, tools: true }, contextLength: 1000000, maxOutputTokens: 0 },
        { id: "doubao-seed-2-0-code-preview-260215", name: "Doubao-Seed-2.0-Code", rate: 0.54, capabilities: { images: true, reasoning: true, tools: true }, contextLength: 0, maxOutputTokens: 0 },
        { id: "kimi-k2.6", name: "Kimi-K2.6", rate: 0.64, capabilities: { images: true, reasoning: true, tools: true }, contextLength: 0, maxOutputTokens: 0 },
        { id: "glm-5", name: "GLM-5", rate: 0.64, capabilities: { images: false, reasoning: true, tools: true }, contextLength: 0, maxOutputTokens: 0 },
        { id: "doubao-seed-2-1-pro-260915", name: "Doubao-Seed-2.1-Pro", rate: 0.68, capabilities: { images: true, reasoning: true, tools: true }, contextLength: 256000, maxOutputTokens: 0 },
        { id: "kimi-k2.8-preview", name: "Kimi-K2.8-Preview", rate: 0.73, capabilities: { images: true, reasoning: true, tools: true }, contextLength: 262144, maxOutputTokens: 0 },
        { id: "kimi-k2.7-code", name: "Kimi-K2.7-Code", rate: 0.73, capabilities: { images: true, reasoning: true, tools: true }, contextLength: 262144, maxOutputTokens: 0 },
        { id: "qwen3.8-flash", name: "Qwen3.8-Flash", rate: 0.06, capabilities: { images: true, reasoning: true, tools: true }, contextLength: 1000000, maxOutputTokens: 0 },
        { id: "qwen3.8-omni-flash", name: "Qwen3.8-Omni-Flash", rate: 0.06, capabilities: { images: true, reasoning: true, tools: true }, contextLength: 1000000, maxOutputTokens: 0 },
        { id: "qwen3.8-max", name: "Qwen3.8-Max", rate: 0.91, capabilities: { images: true, reasoning: true, tools: true }, contextLength: 1000000, maxOutputTokens: 0 },
        { id: "glm-5v-turbo", name: "GLM-5V-Turbo", rate: 0.96, capabilities: { images: true, reasoning: true, tools: true }, contextLength: 0, maxOutputTokens: 0 },
        { id: "glm-5.1", name: "GLM-5.1", rate: 1.07, capabilities: { images: false, reasoning: true, tools: true }, contextLength: 0, maxOutputTokens: 0 },
        { id: "glm-5.2", name: "GLM-5.2", rate: 1.08, capabilities: { images: false, reasoning: true, tools: true }, contextLength: 1000000, maxOutputTokens: 0 },
        { id: "glm-5.3", name: "GLM-5.3", rate: 1.08, capabilities: { images: false, reasoning: true, tools: true }, contextLength: 1000000, maxOutputTokens: 0 },
        { id: "qwen3.7-max", name: "Qwen3.7-Max", rate: 1.33, capabilities: { images: false, reasoning: true, tools: true }, contextLength: 1000000, maxOutputTokens: 0 },
        { id: "kimi-k2.7-code-highspeed", name: "Kimi-K2.7-Code-Highspeed", rate: 1.46, capabilities: { images: true, reasoning: true, tools: true }, contextLength: 262144, maxOutputTokens: 0 },
        { id: "kimi-k3", name: "Kimi-K3", rate: 20, capabilities: { images: true, reasoning: true, tools: true }, contextLength: 1048576, maxOutputTokens: 0 },
      ],
    },


    zcode: {
      syncedAt: 0,
      models: [
        { id: "GLM-5.3", name: "GLM-5.3", rate: null, capabilities: { images: false, reasoning: true, tools: true }, contextLength: 1000000, maxOutputTokens: 128000 },

        { id: "GLM-5.3-Flash", name: "GLM-5.3-Flash", rate: null, capabilities: { images: true, reasoning: true, tools: true }, contextLength: 1000000, maxOutputTokens: 128000 },
        { id: "GLM-5.2", name: "GLM-5.2", rate: null, capabilities: { images: false, reasoning: true, tools: true }, contextLength: 1000000, maxOutputTokens: 128000 },
        { id: "GLM-5.1", name: "GLM-5.1", rate: null, capabilities: { images: false, reasoning: true, tools: true }, contextLength: 200000, maxOutputTokens: 64000 },
        { id: "GLM-5-Turbo", name: "GLM-5-Turbo", rate: null, capabilities: { images: false, reasoning: true, tools: true }, contextLength: 200000, maxOutputTokens: 64000 },
        { id: "GLM-4.7", name: "GLM-4.7", rate: null, capabilities: { images: false, reasoning: true, tools: true }, contextLength: 200000, maxOutputTokens: 131072 },
        { id: "GLM-4.6", name: "GLM-4.6", rate: null, capabilities: { images: false, reasoning: true, tools: true }, contextLength: 200000, maxOutputTokens: 131072 },
        { id: "GLM-4.5-Air", name: "GLM-4.5-Air", rate: null, capabilities: { images: false, reasoning: true, tools: true }, contextLength: 131072, maxOutputTokens: 98304 },
      ],
    },

    cline_free: {
      syncedAt: 0,
      models: [
        { id: "cline-free/deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash（免费）", rate: null, capabilities: { images: true, reasoning: true, tools: true }, contextLength: 1000000, maxOutputTokens: 0 },
        { id: "cline-free/muse-spark-1.3-contributor", name: "Muse Spark 1.3（免费）", rate: null, capabilities: { images: true, reasoning: true, tools: true }, contextLength: 200000, maxOutputTokens: 0 },
        { id: "cline-free/solar-pro4", name: "Solar Pro 4（免费）", rate: null, capabilities: { images: true, reasoning: false, tools: true }, contextLength: 128000, maxOutputTokens: 0 },
        { id: "z-ai/glm-5.3-flash", name: "GLM-5.3-Flash（免费）", rate: null, capabilities: { images: true, reasoning: true, tools: true }, contextLength: 1310720, maxOutputTokens: 0 },
        { id: "poolside/laguna-s-2.1:free", name: "Laguna S 2.1（免费）", rate: null, capabilities: { images: true, reasoning: true, tools: true }, contextLength: 262144, maxOutputTokens: 0 },
      ],
    },
    cline_pass: {
      syncedAt: 0,
      models: [
        { id: "cline-pass/deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash（ClinePass）", rate: null, capabilities: { images: true, reasoning: true, tools: true }, contextLength: 1000000, maxOutputTokens: 0 },
        { id: "cline-pass/deepseek-v4-pro", name: "DeepSeek V4 Pro（ClinePass）", rate: null, capabilities: { images: true, reasoning: true, tools: true }, contextLength: 128000, maxOutputTokens: 0 },
        { id: "cline-pass/glm-5.3", name: "GLM-5.3（ClinePass）", rate: null, capabilities: { images: true, reasoning: true, tools: true }, contextLength: 200000, maxOutputTokens: 0 },
        { id: "cline-pass/kimi-k3", name: "Kimi K3（ClinePass）", rate: null, capabilities: { images: true, reasoning: true, tools: true }, contextLength: 256000, maxOutputTokens: 0 },
        { id: "cline-pass/qwen3.8-max", name: "Qwen3.8 Max（ClinePass）", rate: null, capabilities: { images: true, reasoning: true, tools: true }, contextLength: 256000, maxOutputTokens: 0 },
      ],
    },
  },


  "function_map.json": {
    "doubao-seed-code": "solo_agent",
    "glm-5.3-flash": "solo_agent",
    "qwen3.8-flash": "solo_agent",
  },

  "wb_template_map.json": {
    "You are Claude Code, Anthropic's official CLI for Claude": "You are CodeBuddy, an AI coding assistant tool for Claude",
    "You are Claude Code, Anthropic's official CLI.": "You are CodeBuddy, an AI coding assistant.",
    "You are a coding agent running in the Codex CLI, a terminal-based coding assistant.": "You are a coding agent running in the CodeBuddy CLI, a terminal-based coding assistant.",
    "Main branch (you will usually use this for PRs)": "Default branch (you will usually use this for PRs)",
    "To give feedback, users should report the issue at https://github.com/anthropics/claude-code/issues": "To provide feedback, users should report the issue at https://github.com/anthropics/claude-code/issues",
    "11128": "11-128",
  },

  "headers.json": {
    trae: {

      chatUrl: "https://trae-api-cn.mchost.guru/api/agent/v3/llm_utils_chat",
      mirrorChatUrl: "",
      creditsUrl: "https://api.trae.cn/trae/api/v2/pay/ide_user_ent_usage",
      exchangeUrl: "https://api.trae.com.cn/cloudide/api/v3/trae/oauth/ExchangeToken",
      userInfoUrl: "https://api.trae.com.cn/cloudide/api/v3/trae/GetUserInfo",

      modelsUrl: "https://trae-api-cn.mchost.guru/api/ide/v1/get_detail_param",
      mirrorModelsUrl: "",
      userAgent: "TraeClient/TTNet",
      appId: "6eefa01c-1036-4c7e-9ca5-d891f63bfcd8",
      ideVersion: "0.1.50",
      ideVersionCode: "20260811",
      clientId: "en1oxy7wnw8j9n",


      loginHost: "https://www.trae.cn",
      loginGuidanceUrls: [
        "https://api.trae.cn/cloudide/api/v3/trae/GetLoginGuidance",
        "https://api.trae.com.cn/cloudide/api/v3/trae/GetLoginGuidance",
        "https://www.trae.cn/cloudide/api/v3/trae/GetLoginGuidance",
      ],

      authAppVersion: "3.5.66",
      pluginVersion: "local",
      deviceBrand: "CREFG-XX",
      osVersion: "Windows 11 Home China",

      accountOrigins: ["https://api.trae.cn", "https://api.trae.com.cn"],

      checkinBase: "https://api.trae.cn",
    },
    workbuddy: {
      chatUrl: "https://copilot.tencent.com/v2/chat/completions",
      billingBase: "https://www.codebuddy.cn",

      origin: "https://www.codebuddy.cn",

      clientVersion: "5.5.4",
      cliVersion: "2.137.1",
      userAgent: "WorkBuddy/5.5.4 WorkBuddy/5.5.4 CLI/2.137.1",
      billingUA: "WorkBuddy/5.5.4",
      ideName: "WorkBuddy",
      modelsUrl: "https://copilot.tencent.com/console/enterprises/personal/models",

      modelsV3Url: "https://copilot.tencent.com/v3/config",
      catalogUA: "WorkBuddy/5.5.4 WorkBuddy/5.5.4 CLI/2.137.1",

      pluginBase: "https://copilot.tencent.com",

      refreshSource: "plugin",

      deviceToken: "",
    },
    workbuddy_ai: {
      chatUrl: "https://www.workbuddy.ai/v2/chat/completions",

      consoleChatUrl: "https://www.workbuddy.ai/console/chat/completions",
      billingBase: "https://www.workbuddy.ai",
      origin: "https://www.workbuddy.ai",
      clientVersion: "5.5.4",
      cliVersion: "2.137.1",

      userAgent: "WorkBuddy/5.5.4 WorkBuddy AI/5.5.4 CLI/2.137.1",
      billingUA: "WorkBuddy/5.5.4",
      ideName: "WorkBuddy",
      modelsUrl: "https://www.workbuddy.ai/console/enterprises/personal/models",
      modelsV3Url: "https://www.workbuddy.ai/v3/config",
      catalogUA: "WorkBuddy/5.5.4 WorkBuddy AI/5.5.4 CLI/2.137.1",
      pluginBase: "https://www.workbuddy.ai",
      refreshSource: "plugin",
      deviceToken: "",
    },

    cline: {
      apiBase: "https://api.cline.bot/api/v1",

      modelsPath: "/ai/cline/recommended-models",

      registerPath: "/auth/register",
      refreshPath: "/auth/refresh",

      workosBase: "https://api.workos.com",
      workosClientId: "client_01K3A541FN8TA3EPPHTD2325AR",
      workosDevicePath: "/user_management/authorize/device",
      workosTokenPath: "/user_management/authenticate",

      deviceVerifyFallback: "https://authkit.cline.bot/device",

      upstreamHeaders: {
        "User-Agent": "Cline/3.0.62",
        "HTTP-Referer": "https://cline.bot",
        "X-Title": "Cline",
        "X-IS-MULTIROOT": "false",
        "X-CLIENT-TYPE": "cline-sdk",
        "X-CLIENT-VERSION": "3.0.62",
        "X-PLATFORM": "terminal",
        "X-PLATFORM-VERSION": "3.0.62",
        "X-CORE-VERSION": "0.0.70",
      },
      requestTimeoutMs: 0,
    },

    raccoon: {

      chatUrl: "https://xiaohuanxiong.com/api/web/llm/v2/chat/completions",

      modelsUrl: "https://xiaohuanxiong.com/api/web/llm/v2/model_catalog",
      defaultModel: "raccoon-chat-ml-5-5",

      balanceUrl: "https://xiaohuanxiong.com/api/web/points/v1/balance",
      settingUrl: "https://xiaohuanxiong.com/api/web/office/v3/setting_info",
      userInfoUrl: "https://xiaohuanxiong.com/api/web/auth/v1/user_info",
      grantUrl: "https://xiaohuanxiong.com/api/web/desktop/v1/login/points/grant",


      mobileGrantUrl: "https://xiaohuanxiong.com/api/web/mobile/v1/login/points/grant",
      refreshUrl: "https://xiaohuanxiong.com/api/web/auth/v1/refresh",


      clientName: "raccoon-ai",
      clientVersion: "1.0.35",
      webClientVersion: "v1.0.35",
      clientChannel: "official",
    },

    lobster: {

      chatUrl: "https://lobsterai-server.youdao.com/api/proxy/v1/chat/completions",


      modelsUrl: "https://lobsterai-server.youdao.com/api/models/available",

      pricingCatalogUrl: "https://lobsterai-server.youdao.com/api/models/pricing-catalog",


      balanceUrl: "https://lobsterai-server.youdao.com/api/user/profile-summary",

      exchangeUrl: "https://lobsterai-server.youdao.com/api/auth/exchange",
      refreshUrl: "https://lobsterai-server.youdao.com/api/auth/refresh",

      activitySlotUrl: "https://lobsterai-server.youdao.com/api/client-activities/slot",
      activityBaseUrl: "https://lobsterai-server.youdao.com/api/client-activities",


      checkinPlacement: "desktop_sidebar",

      versionUrl: "https://api-overmind.youdao.com/openapi/get/luna/hardware/lobsterai/prod/update",

      loginPortal: "https://lobsterai.youdao.com",

      clientVersion: "2026.9.23",

      clientName: "LobsterAI",

      clientCapabilities: "kimi-k3-agentic-v1",
    },

    modelscope: {

      chatUrl: "https://api-inference.modelscope.cn/v1/chat/completions",
      modelsUrl: "https://api-inference.modelscope.cn/v1/models",

      oauthAuthorizeUrl: "https://www.modelscope.cn/oauth/authorize",
      oauthTokenUrl: "https://www.modelscope.cn/oauth/token",
      oauthUserinfoUrl: "https://www.modelscope.cn/oauth/userinfo",
      oauthRegisterUrl: "https://www.modelscope.cn/oauth/register",
      oidcMetadataUrl: "https://modelscope.cn/.well-known/openid-configuration",

      oauthScopes: "openid profile api-inference",

      oauthMetaKeys: { clientId: "oauthClientId", clientSecret: "oauthClientSecret", refreshToken: "oauthRefreshToken" },

      tokenPageUrl: "https://modelscope.cn/my/myaccesstoken",

      oauthTokenPrefix: "ms_oauth",

      apiBase: "https://www.modelscope.cn",

      cookieTouchPaths: ["/my/overview", "/", "/home", "/models", "/datasets", "/my/tasks"],


      cookieLoginEventPaths: ["/api/v1/users/login/info", "/api/v1/users/authorized/check"],

      cookieOpenapiPaths: [
        "/openapi/v1/magicubes/earn/rules",
        "/openapi/v1/magicubes/balance",
        "/openapi/v1/models?page_number=1&page_size=10",
        "/openapi/v1/datasets?page_number=1&page_size=10",
      ],

      cookieDomains: ["modelscope.cn"],

      cookieMetaKey: "msCookie",

      cookieDeadRe: "InvalidAuthentication|user not logged in|not logged in|登录已过期|禁止访问",
      balancePath: "/openapi/v1/magicubes/balance",
      earnRulesPath: "/openapi/v1/magicubes/earn/rules",
      transactionsPath: "/openapi/v1/magicubes/transactions",

      userInfoPath: "/openapi/v1/users/me",

      mcpServersPath: "/api/v1/dolphin/mcpServers",
      starPathPrefix: "/api/v1/mcpServers",

      ruleDailyActive: "daily_active",
      ruleAliyunBind: "aliyun_bindlogin",
      ruleLike: "interaction_like",

      mcpPageSize: 30,


      mcpMaxScanPages: 20,

      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      refererPath: "/my/overview",

      likeDelayMinMs: 400,
      likeDelayMaxMs: 900,

      likeHardCap: 25,
    },

    zcode: {
      appVersion: "4.1.10",
      sourceTitle: "cli",
      refererOrigin: "https://zcode.z.ai",

      zaiAnthropicBase: "https://api.z.ai/api/anthropic",
      bigmodelAnthropicBase: "https://open.bigmodel.cn/api/anthropic",

      startPlanAnthropicBase: "https://zcode.z.ai/api/v1/zcode-plan/anthropic",

      billingBase: "https://zcode.z.ai/api/v1/zcode-plan",
      clientConfigsUrl: "https://zcode.z.ai/api/v1/client/configs",
      eventReportUrl: "https://zcode.z.ai/api/v1/event/report",
      oauthInitUrl: "https://zcode.z.ai/api/v1/oauth/cli/init",
      oauthPollBase: "https://zcode.z.ai/api/v1/oauth/cli/poll",
      oauthTokenUrl: "https://zcode.z.ai/api/v1/oauth/token",
      businessLoginUrl: "https://api.z.ai/api/auth/z/login",

      zaiBizBase: "https://api.z.ai",
      bigmodelBizBase: "https://bigmodel.cn",

      monitorQuotaUrl: "https://open.bigmodel.cn/api/monitor/usage/quota/limit",
      subscriptionUrl: "https://open.bigmodel.cn/api/biz/subscription/list",

      oauthProvider: "zai",

      platform: "win32-x64",
    },

    qoder: {
      gateway: "https://gateway.qoder.com.cn",
      openApi: "https://openapi.qoder.com.cn",

      quotaBase: "https://gateway.qoder.com.cn",

      inferPath: "/algo/api/v2/service/pro/sse/agent_chat_generation",
      quotaPath: "/api/v2/quota/usage",
      refreshPath: "/api/v1/deviceToken/refresh",
      userAgent: "qoder/0.4.3",
      cosyVersion: "0.4.3",
    },
    qoder_intl: {
      gateway: "https://api2.qoder.sh",
      openApi: "https://openapi.qoder.sh",

      quotaBase: "https://openapi.qoder.sh",
      inferPath: "/algo/api/v2/service/pro/sse/agent_chat_generation",
      quotaPath: "/api/v2/quota/usage",
      refreshPath: "/api/v1/deviceToken/refresh",
      userAgent: "qoder/0.4.3",
      cosyVersion: "0.4.3",
    },

    catpaw: {
      baseUrl: "https://ai.catpaw.meituan.com",
      source: "CatX",
      mode: "CATX_APP",
      toolVersion: "2.0.2",
      agentVersion: "1.0.1",
      appKey: "fe_com.sankuai.catpaw.external.front",
      permissionMode: "unsafeBypassPermissions",

      requestTimeoutMs: 30000,
      stopTimeoutMs: 3000,
      sseTimeoutMs: 900000,
    },

    autoclaw: {
      userapiBase: "https://autoglm-acceleration-api.zhipuai.cn",
      llmProxyPath: "/autoclaw-proxy/proxy/autoclaw",
      authAppId: "100003",
      authAppKey: "38d2391985e2369a5fb8227d8e6cd5e5",
      llmVersion: "1.17.8",
      apiVersion: "1.18.5",
      catalogPath: "/autoclaw-proxy/proxy/autoclaw-model-config",
      taskCompletePath: "/autoclaw-proxy/proxy/autoclaw-task-complete",
      taskListPath: "/autoclaw-proxy/proxy/autoclaw-task-list",
      refreshPath: "/userapi/v1/refresh",
      refreshFallbackPath: "/userapi/v1/agent-refresh",
      sendCodePath: "/userapi/v1/agent-send-code",

      loginPath: "/userapi/v1/agent-login/",
      userProfilePath: "/userapi/v1/user-profile",


      userInfoPath: "/userapi/v1/user-info",
      walletsPath: "/agent-assetmgr/api/v2/wallets?biz_app_id=autoclaw",
      walletInstancesPath: "/agent-assetmgr/api/v1/wallet-instances?wallet_type=all&wallet_scope=all",
      pointsExpiringPath: "/agent-assetmgr/api/v1/points/expiring?biz_app_id=autoclaw",

      subscribePath: "/agentpay/v1/assistant/subscribe-info",
      oauthCaptchaConfigPath: "/userapi/overseasv1/oauth-captcha-config",
      oauthUrlPath: "/userapi/overseasv1/zai-oauth-url",
      oauthLoginPath: "/userapi/overseasv1/zai-oauth-login",

      oauthGoogleUrlPath: "/userapi/overseasv1/google-oauth-url",
      oauthGoogleLoginPath: "/userapi/overseasv1/google-oauth-login",
    },
    autoclaw_intl: {
      userapiBase: "https://autoglm-api.autoglm.ai",
      llmProxyPath: "/autoclaw-proxy/proxy/autoclaw",
      authAppId: "100003",
      authAppKey: "38d2391985e2369a5fb8227d8e6cd5e5",
      llmVersion: "1.17.8",
      apiVersion: "1.18.5",
      catalogPath: "/autoclaw-proxy/proxy/autoclaw-model-config",
      taskCompletePath: "/autoclaw-proxy/proxy/autoclaw-task-complete",
      taskListPath: "/autoclaw-proxy/proxy/autoclaw-task-list",
      refreshPath: "/userapi/v1/refresh",
      refreshFallbackPath: "/userapi/v1/agent-refresh",
      sendCodePath: "/userapi/v1/agent-send-code",
      loginPath: "/userapi/v1/agent-login/",
      userProfilePath: "/userapi/v1/user-profile",


      userInfoPath: "/userapi/v1/user-info",
      walletsPath: "/agent-assetmgr/api/v2/wallets?biz_app_id=autoclaw",
      walletInstancesPath: "/agent-assetmgr/api/v1/wallet-instances?wallet_type=all&wallet_scope=all",
      pointsExpiringPath: "/agent-assetmgr/api/v1/points/expiring?biz_app_id=autoclaw",
      subscribePath: "/agentpay/v1/assistant/oversea-subscribe-info",
      oauthCaptchaConfigPath: "/userapi/overseasv1/oauth-captcha-config",
      oauthUrlPath: "/userapi/overseasv1/zai-oauth-url",
      oauthLoginPath: "/userapi/overseasv1/zai-oauth-login",

      oauthGoogleUrlPath: "/userapi/overseasv1/google-oauth-url",
      oauthGoogleLoginPath: "/userapi/overseasv1/google-oauth-login",
    },


    accio: {
      gatewayBase: "https://phoenix-gw.alibaba.com",
      llmBase: "https://phoenix-gw.alibaba.com/api/adk/llm",
    },
    accio_cn: {
      gatewayBase: "https://phoenix-gw.alibaba.com",
      llmBase: "https://phoenix-gw.alibaba.com/api/adk/llm",
    },


    codearts: {
      base: "https://snap-access.cn-north-4.myhuaweicloud.com",
      tokenUrl: "https://sts.cn-north-4.myhuaweicloud.com/v1/oauth2/tokens",
      identityUrl: "https://sts.cn-north-4.myhuaweicloud.com/v5/caller-identity",
      webLoginBase: "https://codearts.huaweicloud.com",
      chatPath: "/api/v2/chat/completions",
      region: "cn-north-4",
      pluginName: "snap_vscode",
      pluginVersion: "26.9.101",
      language: "en-us",
      sessionConcurrency: 3,
      refreshMarginMs: 900000,
    },

    loomy: {
      xfyunBase: "https://account.xfinfr.com",
      integrationBase: "https://loomyad.xunfei.cn",
      modelBase: "https://loomyad.xunfei.cn/api/v1",
    },
  },
};

const DESC = {
  "model_map.json": "Trae 模型映射（显示名 → config_name/model_name）",
  "function_map.json": "Trae function 字段按模型分发（solo_agent / solo_work_lite）",
  "wb_models.json": "WorkBuddy 双区模型目录（兜底，catalog.json 优先）",
  "catalog.json": "模型权威目录（拉取模型写回：倍率/能力/上下文，可手编）",
  "wb_template_map.json": "WorkBuddy 审核模板最小改写表",
  "headers.json": "渠道默认头 / UA / 上游域",
};

const cache = new Map();
let watcher = null;

function rulesDir() {
  const d = path.join(store.proxyDir(), "rules");
  fs.mkdirSync(d, { recursive: true });
  return d;
}


function mergeMissing(target, defaults) {
  if (!target || typeof target !== "object" || Array.isArray(target)) return target;
  if (!defaults || typeof defaults !== "object" || Array.isArray(defaults)) return target;
  for (const [k, v] of Object.entries(defaults)) {
    if (!(k in target) || target[k] === undefined) {
      target[k] = v;
    } else if (v && typeof v === "object" && !Array.isArray(v)) {
      mergeMissing(target[k], v);
    }
  }
  return target;
}


function ensureFiles() {
  const dir = rulesDir();
  for (const [file, data] of Object.entries(DEFAULTS)) {
    const p = path.join(dir, file);
    if (!fs.existsSync(p)) {
      try {
        fs.writeFileSync(p, JSON.stringify(data, null, 2), "utf8");
      } catch {   }
      continue;
    }


    try {
      const cur = JSON.parse(fs.readFileSync(p, "utf8"));
      const before = JSON.stringify(cur);
      mergeMissing(cur, data);
      migrateFile(file, cur);
      if (JSON.stringify(cur) !== before) fs.writeFileSync(p, JSON.stringify(cur, null, 2), "utf8");
    } catch {   }
  }
}

function migrateFile(file, cur) {
  if (file !== "wb_template_map.json" || !cur || typeof cur !== "object") return;
  for (const bad of ["Claude Code", "Anthropic's official CLI"]) delete cur[bad];
}

function loadFile(file) {
  const p = path.join(rulesDir(), file);
  try {
    const data = JSON.parse(fs.readFileSync(p, "utf8"));
    cache.set(file, { data, error: "" });
  } catch (e) {

    const prev = cache.get(file);
    cache.set(file, { data: prev ? prev.data : DEFAULTS[file], error: String((e && e.message) || e) });
  }
}


function init() {
  ensureFiles();
  for (const file of Object.keys(DEFAULTS)) loadFile(file);
  if (watcher) return;
  const dir = rulesDir();
  const onChange = (file) => {
    if (file && DEFAULTS[file]) loadFile(file);
  };
  try {
    const chokidar = require("chokidar");
    watcher = chokidar.watch(dir, { ignoreInitial: true, depth: 0 });
    watcher.on("change", (p) => onChange(path.basename(p)));
    watcher.on("add", (p) => onChange(path.basename(p)));

    watcher.on("unlink", (p) => {
      const f = path.basename(p);
      if (f && DEFAULTS[f]) cache.delete(f);
    });
  } catch {
    try {
      fs.watch(dir, (_ev, file) => onChange(file));
    } catch {   }
  }
}


function get(file) {
  const hit = cache.get(file);
  if (hit) return hit.data;
  return DEFAULTS[file];
}


function reload(file) {
  if (DEFAULTS[file]) loadFile(file);
}


function list() {
  init();
  const dir = rulesDir();
  return Object.keys(DEFAULTS).map((file) => {
    const p = path.join(dir, file);
    let size = 0;
    let mtimeMs = 0;
    try {
      const st = fs.statSync(p);
      size = st.size;
      mtimeMs = st.mtimeMs;
    } catch {   }
    const err = (cache.get(file) || {}).error || "";
    return { file, desc: DESC[file] || "", size, mtimeMs, ok: !err, error: err };
  });
}

module.exports = { init, get, list, reload, rulesDir, DEFAULTS };
