import { A2UI_PROTOCOL_VERSION, BASIC_CATALOG_ID } from "@orbit/a2ui";
import { buildActionFollowupCard, type A2uiWireMessage } from "./a2uiCards.js";

export interface ByokProviderPreset {
  id: string;
  label: string;
  baseUrl: string;
  defaultModel: string;
  hint: string;
}

export const BYOK_PROVIDER_PRESETS: ByokProviderPreset[] = [
  {
    id: "dashscope",
    label: "阿里云百炼",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    defaultModel: "qwen-plus",
    hint: "支持浏览器 CORS 直连，推荐高校选手使用",
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-chat",
    hint: "兼容 OpenAI 格式",
  },
  {
    id: "openai",
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4o-mini",
    hint: "标准 OpenAI Chat Completions",
  },
];

export interface ChatTurnMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface StreamCompletionResult {
  text: string;
  inputTokens: number;
  outputTokens: number;
}

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, "");
}

function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(text.length / 3));
}

export async function streamChatCompletion(opts: {
  baseUrl: string;
  apiKey: string;
  model: string;
  messages: ChatTurnMessage[];
  signal?: AbortSignal;
  onDelta?: (delta: string) => void;
}): Promise<StreamCompletionResult> {
  const cleanBase = normalizeBaseUrl(opts.baseUrl || "https://dashscope.aliyuncs.com/compatible-mode/v1");
  const endpoint = cleanBase.endsWith("/chat/completions")
    ? cleanBase
    : `${cleanBase}/chat/completions`;
  const model = opts.model.trim() || "qwen-plus";

  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${opts.apiKey.trim()}`,
    },
    body: JSON.stringify({
      model,
      messages: opts.messages,
      stream: true,
      temperature: 0.5,
    }),
    signal: opts.signal,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    let msg = `HTTP ${res.status}`;
    try {
      const parsed = JSON.parse(errText);
      msg = parsed?.error?.message || parsed?.message || msg;
    } catch {
      if (errText) msg = errText.slice(0, 200);
    }
    throw new Error(msg);
  }

  const contentType = res.headers.get("content-type") || "";
  if (!res.body || contentType.includes("application/json")) {
    const json = await res.json();
    const content = json?.choices?.[0]?.message?.content || "";
    if (content) opts.onDelta?.(content);
    const usage = json?.usage;
    return {
      text: content,
      inputTokens:
        usage?.prompt_tokens ??
        estimateTokens(opts.messages.map((m) => m.content).join("\n")),
      outputTokens: usage?.completion_tokens ?? estimateTokens(content),
    };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let fullText = "";
  let inputTokens = 0;
  let outputTokens = 0;

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || !line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (payload === "[DONE]") continue;
      try {
        const chunk = JSON.parse(payload);
        const delta = chunk?.choices?.[0]?.delta?.content;
        if (typeof delta === "string" && delta.length > 0) {
          fullText += delta;
          opts.onDelta?.(delta);
        }
        if (chunk?.usage) {
          inputTokens = chunk.usage.prompt_tokens ?? inputTokens;
          outputTokens = chunk.usage.completion_tokens ?? outputTokens;
        }
      } catch {
        // Ignore partial SSE JSON lines
      }
    }
  }

  return {
    text: fullText,
    inputTokens:
      inputTokens || estimateTokens(opts.messages.map((m) => m.content).join("\n")),
    outputTokens: outputTokens || estimateTokens(fullText),
  };
}

export async function fetchByokModels(opts: {
  baseUrl: string;
  apiKey: string;
}): Promise<{ ok: boolean; models: string[]; error?: string }> {
  const cleanBase = normalizeBaseUrl(opts.baseUrl);
  if (!cleanBase || !opts.apiKey.trim()) {
    return { ok: false, models: [], error: "请先填写 Base URL 与 API Key" };
  }
  try {
    const res = await fetch(`${cleanBase}/models`, {
      headers: {
        Authorization: `Bearer ${opts.apiKey.trim()}`,
      },
    });
    if (!res.ok) {
      return { ok: false, models: [], error: `HTTP ${res.status}` };
    }
    const json = await res.json();
    const list: string[] = Array.isArray(json?.data)
      ? json.data
          .map((m: any) => (typeof m?.id === "string" ? m.id : ""))
          .filter(Boolean)
          .slice(0, 60)
      : [];
    return { ok: true, models: list };
  } catch (err: any) {
    return { ok: false, models: [], error: err?.message || "跨域或网络请求失败" };
  }
}

export async function testByokEndpoint(opts: {
  baseUrl: string;
  apiKey: string;
  model: string;
}): Promise<{
  ok: boolean;
  latencyMs: number;
  models?: string[];
  message?: string;
  error?: string;
}> {
  const started = Date.now();
  const cleanBase = normalizeBaseUrl(opts.baseUrl);
  if (!cleanBase || !opts.apiKey.trim()) {
    return {
      ok: false,
      latencyMs: 0,
      error: "请先填写 Base URL 与 API Key",
    };
  }

  const modelsRes = await fetchByokModels({ baseUrl: cleanBase, apiKey: opts.apiKey });
  if (modelsRes.ok) {
    return {
      ok: true,
      latencyMs: Date.now() - started,
      models: modelsRes.models,
      message: `连接成功 (${modelsRes.models.length} 个可用模型)`,
    };
  }

  // Fallback: minimal chat completion check when /models is disabled by provider
  try {
    await streamChatCompletion({
      baseUrl: cleanBase,
      apiKey: opts.apiKey,
      model: opts.model || "qwen-plus",
      messages: [{ role: "user", content: "Reply with OK." }],
    });
    return {
      ok: true,
      latencyMs: Date.now() - started,
      message: "Chat Completions 连通正常",
    };
  } catch (err: any) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      error: err?.message || modelsRes.error || "连接失败（请检查 Key 或 CORS 支持）",
    };
  }
}

export function extractA2uiFromLiveResponse(
  rawText: string,
  surfaceId: string,
  seatLabel: string,
  userPrompt: string,
): {
  cleanText: string;
  surfaceMessages: A2uiWireMessage[];
  surfaceTitle: string;
} {
  const jsonFence = rawText.match(/```a2ui-json\s*([\s\S]*?)```/i);
  if (jsonFence && jsonFence[1]) {
    try {
      const parsed = JSON.parse(jsonFence[1].trim());
      const arr = Array.isArray(parsed) ? parsed : [parsed];
      const normalized = arr.map((item) => {
        if (item && typeof item === "object" && "createSurface" in item) {
          return {
            version: A2UI_PROTOCOL_VERSION,
            createSurface: {
              ...(item as any).createSurface,
              surfaceId,
              catalogId: BASIC_CATALOG_ID,
            },
          };
        }
        return item;
      });
      if (normalized.length > 0 && "createSurface" in (normalized[0] as any)) {
        const cleanText = rawText.replace(jsonFence[0], "").trim();
        return {
          cleanText: cleanText || `${seatLabel} 已生成交互卡片：`,
          surfaceMessages: normalized as A2uiWireMessage[],
          surfaceTitle: `${seatLabel} 交互交付面板`,
        };
      }
    } catch {
      // Fallback to wrapped summary card
    }
  }

  const trimmedSummary =
    rawText.length > 360 ? `${rawText.slice(0, 360)}...` : rawText;

  return {
    cleanText: rawText,
    surfaceTitle: `${seatLabel} · 下一步协作`,
    surfaceMessages: buildActionFollowupCard(
      surfaceId,
      `${seatLabel} 实时输出与后续编排`,
      "点击下方按钮可将本轮结论派发给其他专业席位继续深化",
      trimmedSummary || "已完成本轮实时推理。",
      [
        {
          id: "btn_byok_codex",
          label: "请 Codex 给出可执行代码",
          eventName: "followup_code_template",
          variant: "borderless",
          context: { topic: userPrompt.slice(0, 120) },
        },
        {
          id: "btn_byok_plan",
          label: "整理为 3 步行动清单",
          eventName: "followup_three_step_plan",
          variant: "primary",
          context: { topic: userPrompt.slice(0, 120) },
        },
      ],
      "info",
    ),
  };
}
