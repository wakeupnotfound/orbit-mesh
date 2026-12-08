import React, { useEffect, useState } from "react";
import {
  X,
  SlidersHorizontal,
  Zap,
  Check,
  CircleAlert,
  Eye,
  EyeOff,
  Save,
  Cpu,
  Key,
  RefreshCw,
  CheckCircle2,
  XCircle,
  Lightbulb,
  Info,
  Ban,
  Power,
  Search,
} from "lucide-react";
import { Icon } from "./Icon.js";
import type { HarnessCategory, HarnessTransport } from "@orbit/protocol";
import type { HarnessVisualInfo, SeatView } from "../transport/types.js";
import type { ConfirmOptions, ToastItem } from "./FeedbackOverlay.js";
import type { OrbitRuntimeMode } from "../a2ui/context.js";
import type { StandaloneEngine } from "../standalone/engine.js";
import { BYOK_PROVIDER_PRESETS } from "../standalone/byokClient.js";

export interface HarnessView {
  id: string;
  name: string;
  category?: HarnessCategory;
  transport?: HarnessTransport;
  configured: boolean;
  status: "ok" | "missing" | "error";
  disabled?: boolean;
  cliVersion?: string;
  adapterName?: string;
  adapterVersion?: string;
  checkedAt: string;
  installCommand?: string;
  error?: string;
}

export interface HarnessConfigItem {
  id: string;
  name: string;
  category?: HarnessCategory;
  transport?: HarnessTransport;
  model: string;
  apiKey: string;
  maskedApiKey?: string;
  baseUrl: string;
  hasApiKey: boolean;
  configured: boolean;
  disabled?: boolean;
  installed?: boolean;
  cliVersion?: string;
  status?: string;
}

interface SettingsDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  seats?: Record<string, SeatView>;
  onResetSeatMemory?: (seatId: string) => Promise<void>;
  token?: string;
  initialHarness?: string | null;
  harnessesInfo?: HarnessVisualInfo[];
  onToggleHarnessDisabled?: (harnessId: string, disabled: boolean) => Promise<void>;
  onHarnessesUpdated?: () => void | Promise<void>;
  onNotify?: (toast: Omit<ToastItem, "id">) => void;
  onRequestConfirm?: (opts: ConfirmOptions) => Promise<boolean>;
  runtimeMode?: OrbitRuntimeMode;
  standaloneEngine?: StandaloneEngine | null;
  onResetStandaloneDemo?: () => Promise<void>;
}

export const SettingsDrawer: React.FC<SettingsDrawerProps> = ({
  isOpen,
  onClose,
  seats = {},
  onResetSeatMemory,
  token,
  initialHarness,
  harnessesInfo,
  onToggleHarnessDisabled,
  onHarnessesUpdated,
  onNotify,
  onRequestConfirm,
  runtimeMode,
  standaloneEngine,
  onResetStandaloneDemo,
}) => {
  const [activeTab, setActiveTab] = useState<"models" | "versions" | "memory">("models");
  const [resettingSeatId, setResettingSeatId] = useState<string | null>(null);
  const [togglingHarnessId, setTogglingHarnessId] = useState<string | null>(null);
  const [harnesses, setHarnesses] = useState<HarnessView[]>(() =>
    harnessesInfo
      ? harnessesInfo.map((h) => ({
          id: h.id,
          name: h.name || h.id,
          configured: h.configured,
          status: h.status ?? "ok",
          disabled: Boolean(h.disabled),
          checkedAt: "",
        }))
      : [],
  );
  const [harnessConfigs, setHarnessConfigs] = useState<HarnessConfigItem[]>(() =>
    harnessesInfo
      ? harnessesInfo.map((h) => ({
          id: h.id,
          name: h.name || h.id,
          model: "",
          apiKey: "",
          baseUrl: "",
          hasApiKey: false,
          configured: h.configured,
          disabled: Boolean(h.disabled),
          installed: true,
          status: h.status ?? "ok",
        }))
      : [],
  );
  const [editForms, setEditForms] = useState<Record<string, { model: string; apiKey: string; baseUrl: string }>>({});
  const [testingHarnessId, setTestingHarnessId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, { ok: boolean; latencyMs: number; message?: string; error?: string }>>({});
  const [savingHarnessId, setSavingHarnessId] = useState<string | null>(null);
  const [saveSuccessMap, setSaveSuccessMap] = useState<Record<string, boolean>>({});
  const [showKeyMap, setShowKeyMap] = useState<Record<string, boolean>>({});
  const [fetchedModelsMap, setFetchedModelsMap] = useState<Record<string, string[]>>({});
  const [isFetchingModelsMap, setIsFetchingModelsMap] = useState<Record<string, boolean>>({});
  const [fetchModelStatusMap, setFetchModelStatusMap] = useState<Record<string, { ok: boolean; count?: number; error?: string }>>({});
  const [isLoading, setIsLoading] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [harnessSearch, setHarnessSearch] = useState<string>("");
  const [harnessCategory, setHarnessCategory] = useState<
    "all" | "installed" | HarnessCategory
  >("all");

  const getHeaders = () => {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (token && token !== "auto") {
      headers["Authorization"] = `Bearer ${token}`;
    }
    return headers;
  };

  const fetchHarnessConfigs = async () => {
    if (runtimeMode === "standalone" && standaloneEngine) {
      const list = standaloneEngine.getHarnessConfigs();
      setHarnessConfigs(list);
      setEditForms((prev) => {
        const next = { ...prev };
        for (const h of list) {
          if (!next[h.id]) {
            next[h.id] = {
              model: h.model || "",
              apiKey: h.apiKey || "",
              baseUrl: h.baseUrl || "",
            };
          }
        }
        return next;
      });
      return;
    }
    try {
      const res = await fetch("/api/config/harnesses", { headers: getHeaders() });
      if (!res.ok) return;
      const contentType = res.headers.get("content-type") || "";
      if (!contentType.includes("application/json")) return;
      const data = await res.json();
      if (data.harnesses && Array.isArray(data.harnesses)) {
        setHarnessConfigs(data.harnesses);
        setEditForms((prev) => {
          const next = { ...prev };
          for (const h of data.harnesses) {
            if (!next[h.id]) {
              next[h.id] = {
                model: h.model || "",
                apiKey: h.apiKey || "",
                baseUrl: h.baseUrl || "",
              };
            }
          }
          return next;
        });
      }
    } catch {
      // silent
    }
  };

  const fetchHarnesses = async (
    forceRefresh = false,
    opts?: { suppressError?: boolean },
  ) => {
    if (forceRefresh) {
      setIsSyncing(true);
    } else {
      setIsLoading(true);
    }
    if (!opts?.suppressError) {
      setErrorMsg(null);
    }

    if (runtimeMode === "standalone" && standaloneEngine) {
      setHarnesses(standaloneEngine.getHarnessViews());
      setIsLoading(false);
      setIsSyncing(false);
      return;
    }

    try {
      const url = forceRefresh ? "/api/harnesses/refresh" : "/api/harnesses";
      const method = forceRefresh ? "POST" : "GET";
      const res = await fetch(url, { method, headers: getHeaders() });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${res.statusText}`);
      }
      const contentType = res.headers.get("content-type") || "";
      if (!contentType.includes("application/json")) {
        throw new Error("非 JSON 响应");
      }
      const data = await res.json();
      if (data.harnesses && Array.isArray(data.harnesses)) {
        setHarnesses(data.harnesses);
      }
    } catch (err: any) {
      if (!opts?.suppressError) {
        setErrorMsg(err.message || "获取 Harness 版本失败");
      }
    } finally {
      setIsLoading(false);
      setIsSyncing(false);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    fetchHarnessConfigs();
    fetchHarnesses(false);
  }, [isOpen]);

  useEffect(() => {
    if (isOpen && initialHarness) {
      setActiveTab("models");
    }
  }, [isOpen, initialHarness]);

  useEffect(() => {
    if (!isOpen || !harnessesInfo) return;
    const disabledById = new Map(harnessesInfo.map((h) => [h.id, Boolean(h.disabled)]));
    const applyDisabled = <T extends { id: string; disabled?: boolean }>(items: T[]): T[] =>
      items.map((item) =>
        disabledById.has(item.id)
          ? { ...item, disabled: disabledById.get(item.id) }
          : item,
      );
    setHarnesses((prev) => applyDisabled(prev));
    setHarnessConfigs((prev) => applyDisabled(prev));
  }, [isOpen, harnessesInfo]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isOpen) {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  const handleCopy = (id: string, text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  const handleInputChange = (harnessId: string, field: "model" | "apiKey" | "baseUrl", value: string) => {
    setEditForms((prev) => ({
      ...prev,
      [harnessId]: {
        ...(prev[harnessId] || { model: "", apiKey: "", baseUrl: "" }),
        [field]: value,
      },
    }));
  };

  const handleTestModel = async (harnessId: string) => {
    const form = editForms[harnessId] || { model: "", apiKey: "", baseUrl: "" };
    setTestingHarnessId(harnessId);
    setTestResults((prev) => {
      const next = { ...prev };
      delete next[harnessId];
      return next;
    });

    try {
      if (runtimeMode === "standalone" && standaloneEngine) {
        const data = await standaloneEngine.testHarnessModel({
          harness: harnessId,
          model: form.model,
          apiKey: form.apiKey,
          baseUrl: form.baseUrl,
        });
        setTestResults((prev) => ({ ...prev, [harnessId]: data }));
        if (Array.isArray(data.models) && data.models.length > 0) {
          setFetchedModelsMap((prev) => ({ ...prev, [harnessId]: data.models! }));
        }
        return;
      }

      const res = await fetch("/api/models/test", {
        method: "POST",
        headers: getHeaders(),
        body: JSON.stringify({
          harness: harnessId,
          model: form.model,
          apiKey: form.apiKey,
          baseUrl: form.baseUrl,
        }),
      });
      const data = await res.json();
      setTestResults((prev) => ({ ...prev, [harnessId]: data }));
      // If the endpoint also returned models, auto-populate fetched models list
      if (Array.isArray(data.models) && data.models.length > 0) {
        setFetchedModelsMap((prev) => ({ ...prev, [harnessId]: data.models }));
      }
    } catch (err: any) {
      setTestResults((prev) => ({
        ...prev,
        [harnessId]: { ok: false, latencyMs: 0, error: err.message || "请求失败" },
      }));
    } finally {
      setTestingHarnessId(null);
    }
  };

  const handleFetchModels = async (harnessId: string) => {
    const form = editForms[harnessId] || { model: "", apiKey: "", baseUrl: "" };
    setIsFetchingModelsMap((prev) => ({ ...prev, [harnessId]: true }));
    setFetchModelStatusMap((prev) => {
      const next = { ...prev };
      delete next[harnessId];
      return next;
    });

    try {
      if (runtimeMode === "standalone" && standaloneEngine) {
        const data = await standaloneEngine.listHarnessModels({
          harness: harnessId,
          apiKey: form.apiKey,
          baseUrl: form.baseUrl,
        });
        if (data.models && data.models.length > 0) {
          setFetchedModelsMap((prev) => ({ ...prev, [harnessId]: data.models }));
          setFetchModelStatusMap((prev) => ({
            ...prev,
            [harnessId]: {
              ok: data.ok !== false,
              count: data.models.length,
              error: data.error,
            },
          }));
        } else {
          setFetchModelStatusMap((prev) => ({
            ...prev,
            [harnessId]: { ok: false, error: data.error || "未返回模型列表" },
          }));
        }
        return;
      }

      const res = await fetch("/api/models/list", {
        method: "POST",
        headers: getHeaders(),
        body: JSON.stringify({
          harness: harnessId,
          apiKey: form.apiKey,
          baseUrl: form.baseUrl,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (data.models && Array.isArray(data.models) && data.models.length > 0) {
        setFetchedModelsMap((prev) => ({ ...prev, [harnessId]: data.models }));
        setFetchModelStatusMap((prev) => ({
          ...prev,
          [harnessId]: {
            ok: data.ok !== false,
            count: data.models.length,
            error: data.error,
          },
        }));
      } else {
        setFetchModelStatusMap((prev) => ({
          ...prev,
          [harnessId]: { ok: false, error: data.error || "未返回模型列表" },
        }));
      }
    } catch (err: any) {
      setFetchModelStatusMap((prev) => ({
        ...prev,
        [harnessId]: { ok: false, error: err.message || "获取模型列表失败" },
      }));
    } finally {
      setIsFetchingModelsMap((prev) => ({ ...prev, [harnessId]: false }));
    }
  };

  const handleSaveConfig = async (harnessId: string) => {
    const form = editForms[harnessId] || { model: "", apiKey: "", baseUrl: "" };
    setSavingHarnessId(harnessId);
    try {
      if (runtimeMode === "standalone" && standaloneEngine) {
        await standaloneEngine.saveHarnessConfig(harnessId, {
          model: form.model,
          baseUrl: form.baseUrl,
          apiKey: form.apiKey,
        });
        setEditForms((prev) => ({
          ...prev,
          [harnessId]: {
            ...(prev[harnessId] || { model: form.model, baseUrl: form.baseUrl, apiKey: "" }),
            apiKey: "",
          },
        }));
        setSaveSuccessMap((prev) => ({ ...prev, [harnessId]: true }));
        onNotify?.({ type: "success", message: `已将 ${harnessId} 配置保存至当前浏览器` });
        await fetchHarnessConfigs();
        await onHarnessesUpdated?.();
        setTimeout(() => {
          setSaveSuccessMap((prev) => ({ ...prev, [harnessId]: false }));
        }, 2500);
        return;
      }

      const payload: Record<string, string> = {
        harness: harnessId,
        model: form.model,
        baseUrl: form.baseUrl,
      };
      // Only transmit a new API key if user explicitly entered one; blank leaves server key intact.
      if (form.apiKey.trim().length > 0) {
        payload.apiKey = form.apiKey.trim();
      }
      const res = await fetch("/api/config/harnesses", {
        method: "POST",
        headers: getHeaders(),
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `HTTP ${res.status}`);
      }
      setEditForms((prev) => ({
        ...prev,
        [harnessId]: {
          ...(prev[harnessId] || { model: form.model, baseUrl: form.baseUrl, apiKey: "" }),
          apiKey: "",
        },
      }));
      setSaveSuccessMap((prev) => ({ ...prev, [harnessId]: true }));
      onNotify?.({ type: "success", message: `已保存 ${harnessId} 配置` });
      await fetchHarnessConfigs();
      await onHarnessesUpdated?.();
      setTimeout(() => {
        setSaveSuccessMap((prev) => ({ ...prev, [harnessId]: false }));
      }, 2500);
    } catch (err: any) {
      const msg = `保存失败: ${err.message}`;
      setErrorMsg(msg);
      onNotify?.({ type: "error", message: msg });
    } finally {
      setSavingHarnessId(null);
    }
  };

  const handleToggleDisabled = async (harnessId: string, nextDisabled: boolean) => {
    if (togglingHarnessId === harnessId) return;
    setTogglingHarnessId(harnessId);
    setErrorMsg(null);
    const prevHarnesses = harnesses;
    const prevHarnessConfigs = harnessConfigs;
    setHarnesses((prev) =>
      prev.map((item) =>
        item.id === harnessId ? { ...item, disabled: nextDisabled } : item,
      ),
    );
    setHarnessConfigs((prev) =>
      prev.map((item) =>
        item.id === harnessId ? { ...item, disabled: nextDisabled } : item,
      ),
    );
    try {
      if (onToggleHarnessDisabled) {
        await onToggleHarnessDisabled(harnessId, nextDisabled);
      } else {
        const effectiveToken = token || "auto";
        const res = await fetch(
          `/api/harnesses/${encodeURIComponent(harnessId)}?t=${encodeURIComponent(effectiveToken)}`,
          {
            method: "PATCH",
            headers: getHeaders(),
            body: JSON.stringify({ disabled: nextDisabled }),
          },
        );
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err.error || `HTTP ${res.status}`);
        }
      }
      await onHarnessesUpdated?.();
      if (!onToggleHarnessDisabled) {
        await Promise.all([
          fetchHarnessConfigs(),
          fetchHarnesses(false, { suppressError: true }),
        ]);
      }
    } catch (err: any) {
      setHarnesses(prevHarnesses);
      setHarnessConfigs(prevHarnessConfigs);
      setErrorMsg(err?.message || "切换 Harness 状态失败");
    } finally {
      setTogglingHarnessId(null);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end animate-fadeIn select-none">
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-black/50 backdrop-blur-[3px] transition-opacity"
        onClick={onClose}
      />

      {/* Drawer Panel */}
      <div
        className="relative w-full max-w-lg border-l flex flex-col h-full z-10 animate-slideLeft"
        style={{
          background: "var(--a2-surface)",
          borderColor: "var(--a2-border-strong)",
          color: "var(--a2-text)",
          boxShadow: "var(--a2-shadow-lg)",
        }}
      >
        {/* Header */}
        <div
          className="p-4 border-b flex items-center justify-between shrink-0"
          style={{
            borderColor: "var(--a2-border)",
            background: "var(--a2-bg-alt)",
          }}
        >
          <div className="flex items-center gap-2">
            <Icon icon={SlidersHorizontal} size={14} className="text-[var(--a2-accent)]" />
            <h2
              className="text-xs font-semibold uppercase tracking-wider font-mono"
              style={{ color: "var(--a2-text)" }}
            >
              设置 · HARNESS & MODEL
            </h2>
          </div>

          <div className="flex items-center gap-2">
            {activeTab === "versions" && (
              <button
                type="button"
                onClick={() => fetchHarnesses(true)}
                disabled={isSyncing || isLoading}
                className="px-2.5 py-1 text-xs font-mono font-medium rounded-full border transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                style={{
                  background: "var(--a2-surface-raised)",
                  borderColor: "var(--a2-border-strong)",
                  color: "var(--a2-text)",
                }}
                title="立即重新探测各家 CLI 版本"
              >
                <Icon
                  icon={RefreshCw}
                  size={12}
                  className={isSyncing ? "animate-spin" : ""}
                />
                <span>{isSyncing ? "同步中…" : "同步版本"}</span>
              </button>
            )}

            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-full transition-colors cursor-pointer text-sm"
              style={{ color: "var(--a2-text-muted)" }}
              title="关闭 (Esc)"
              aria-label="关闭设置"
            >
              <Icon icon={X} size={14} />
            </button>
          </div>
        </div>

        {/* Tab Navigation */}
        <div
          className="flex border-b px-3 pt-2 gap-2 text-xs font-mono shrink-0"
          style={{
            borderColor: "var(--a2-border)",
            background: "var(--a2-surface-subtle)",
          }}
        >
          <button
            type="button"
            onClick={() => setActiveTab("models")}
            className="px-3 py-2 border-b-2 font-medium transition-colors cursor-pointer flex items-center gap-1.5"
            style={{
              borderColor: activeTab === "models" ? "var(--a2-accent)" : "transparent",
              color: activeTab === "models" ? "var(--a2-accent)" : "var(--a2-text-muted)",
            }}
          >
            <Icon icon={Key} size={12} />
            模型与 API Key
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("versions")}
            className="px-3 py-2 border-b-2 font-medium transition-colors cursor-pointer flex items-center gap-1.5"
            style={{
              borderColor: activeTab === "versions" ? "var(--a2-accent)" : "transparent",
              color: activeTab === "versions" ? "var(--a2-accent)" : "var(--a2-text-muted)",
            }}
          >
            <Icon icon={Cpu} size={12} />
            CLI 版本状态
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("memory")}
            className="px-3 py-2 border-b-2 font-medium transition-colors cursor-pointer flex items-center gap-1.5"
            style={{
              borderColor: activeTab === "memory" ? "var(--a2-accent)" : "transparent",
              color: activeTab === "memory" ? "var(--a2-accent)" : "var(--a2-text-muted)",
            }}
          >
            <Icon icon={RefreshCw} size={12} />
            Agent 记忆上下文
          </button>
        </div>

        {/* Content Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {errorMsg && (
            <div
              className="p-3 rounded-xl border text-xs font-mono"
              style={{
                background: "var(--a2-danger-soft)",
                borderColor: "var(--a2-danger)",
                color: "var(--a2-danger)",
              }}
            >
              {errorMsg}
            </div>
          )}

          {/* TAB 1: Models & API Keys */}
          {activeTab === "models" && (
            <div className="space-y-4">
              <div
                className="text-[11px] font-mono leading-relaxed p-3 rounded-xl border flex items-center gap-2"
                style={{
                  background: "var(--a2-surface-subtle)",
                  borderColor: "var(--a2-border)",
                  color: "var(--a2-text-secondary)",
                }}
              >
                <Icon
                  icon={Lightbulb}
                  size={14}
                  className="shrink-0 text-[var(--a2-amber)]"
                />
                <span>
                  {runtimeMode === "standalone" ? (
                    <>
                      当前为<b>免登录浏览器隔离沙箱</b>，每个访客的数据均独立保存在当前浏览器本地。
                      可选填入阿里云百炼 / DeepSeek / OpenAI 兼容 Key 切换为<b>BYOK 实时大模型协作</b>（密钥仅存本地）。
                    </>
                  ) : (
                    <>
                      配置当前设备已安装 Harness 的模型与访问密钥。支持点击
                      <b>「获取模型列表」</b>直接从端点拉取模型，或
                      <b>「测试模型与延迟」</b>发起实时往返探测。
                    </>
                  )}
                </span>
              </div>

              {(() => {
                const installedConfigs = harnessConfigs.filter(
                  (h) => h.installed !== false,
                );

                if (installedConfigs.length === 0) {
                  return (
                    <div
                      className="p-8 text-center space-y-2 rounded-xl border"
                      style={{
                        background: "var(--a2-surface-subtle)",
                        borderColor: "var(--a2-border)",
                      }}
                    >
                      <div
                        className="text-xs font-mono font-semibold"
                        style={{ color: "var(--a2-text)" }}
                      >
                        暂无可配置的已安装 Harness
                      </div>
                      <div
                        className="text-[11px] font-mono leading-relaxed"
                        style={{ color: "var(--a2-text-muted)" }}
                      >
                        系统仅允许配置本地已安装的 Harness。请切换至「CLI 版本状态」标签页查看安装指引。
                      </div>
                    </div>
                  );
                }

                return (
                  <>
                    {installedConfigs.map((h) => {
                      const form = editForms[h.id] || {
                        model: h.model || "",
                        apiKey: h.apiKey || "",
                        baseUrl: h.baseUrl || "",
                      };
                      const isTesting = testingHarnessId === h.id;
                      const isSaving = savingHarnessId === h.id;
                      const isFetchingModels = isFetchingModelsMap[h.id] || false;
                      const fetchStatus = fetchModelStatusMap[h.id];
                      const fetchedList = fetchedModelsMap[h.id] || [];
                      const testRes = testResults[h.id];
                      const isSaveSuccess = saveSuccessMap[h.id];
                      const showKey = showKeyMap[h.id] || false;
                      const isFocus = initialHarness === h.id;
                      const statusView = harnesses.find((v) => v.id === h.id);
                      const isDisabled = Boolean(h.disabled ?? statusView?.disabled);
                      const isTogglingDisabled = togglingHarnessId === h.id;

                      return (
                        <div
                          key={h.id}
                          className={`rounded-xl border p-4 space-y-3 transition-all ${
                            isDisabled ? "opacity-80" : ""
                          }`}
                          style={{
                            background: "var(--a2-surface-subtle)",
                            borderColor: isFocus
                              ? "var(--a2-accent)"
                              : isDisabled
                              ? "rgba(229, 72, 77, 0.45)"
                              : "var(--a2-border-strong)",
                            boxShadow: isFocus
                              ? "0 0 0 1px var(--a2-accent)"
                              : "var(--a2-shadow-sm)",
                          }}
                        >
                          {/* Header */}
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span
                                className="text-[13px] font-semibold"
                                style={{ color: "var(--a2-text)" }}
                              >
                                {h.name}
                              </span>
                              <span
                                className="text-[10px] font-mono px-2 py-0.5 rounded-full border"
                                style={{
                                  background: "var(--a2-surface)",
                                  borderColor: "var(--a2-border)",
                                  color: "var(--a2-text-muted)",
                                }}
                              >
                                {h.id}
                              </span>
                              {h.transport && (
                                <span
                                  className="text-[10px] font-mono px-2 py-0.5 rounded-full border uppercase"
                                  style={{
                                    background: "var(--a2-surface-raised)",
                                    borderColor: "var(--a2-border)",
                                    color: "var(--a2-text-secondary)",
                                  }}
                                >
                                  {h.transport}
                                </span>
                              )}
                              {h.cliVersion && (
                                <span
                                  className="text-[10px] font-mono px-2 py-0.5 rounded-full font-medium"
                                  style={{
                                    background: "var(--a2-accent-soft)",
                                    color: "var(--a2-accent)",
                                  }}
                                >
                                  v{h.cliVersion}
                                </span>
                              )}
                            </div>

                            <div className="flex items-center gap-1.5 flex-wrap justify-end">
                              {isDisabled && <HarnessDisabledBadge />}

                              {h.hasApiKey ? (
                                <span
                                  className="text-[10px] font-mono font-medium px-2.5 py-0.5 rounded-full border flex items-center gap-1"
                                  style={{
                                    background: "var(--a2-emerald-soft)",
                                    borderColor: "var(--a2-emerald)",
                                    color: "var(--a2-emerald)",
                                  }}
                                >
                                  <Icon icon={Check} size={10} /> 已配密钥
                                </span>
                              ) : (
                                <span
                                  className="text-[10px] font-mono font-medium px-2.5 py-0.5 rounded-full border flex items-center gap-1"
                                  style={{
                                    background: "var(--a2-danger-soft)",
                                    borderColor: "var(--a2-danger)",
                                    color: "var(--a2-danger)",
                                  }}
                                >
                                  <Icon icon={CircleAlert} size={10} /> 未配密钥
                                </span>
                              )}
                            </div>
                          </div>

                          {/* Model Input & Model List Fetcher */}
                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between">
                              <label
                                className="text-[10.5px] font-mono font-medium block"
                                style={{ color: "var(--a2-text-secondary)" }}
                              >
                                驱动模型 (Model)
                              </label>
                              <button
                                type="button"
                                onClick={() => handleFetchModels(h.id)}
                                disabled={isFetchingModels}
                                className="text-[11px] font-mono hover:underline flex items-center gap-1 cursor-pointer disabled:opacity-50 font-medium"
                                style={{ color: "var(--a2-accent)" }}
                                title="向配置的端点/代理拉取可用模型列表"
                              >
                                <Icon
                                  icon={RefreshCw}
                                  size={11}
                                  className={isFetchingModels ? "animate-spin" : ""}
                                />
                                <span>
                                  {isFetchingModels ? "正在获取模型..." : "获取模型列表"}
                                </span>
                              </button>
                            </div>

                            <input
                              type="text"
                              value={form.model}
                              onChange={(e) =>
                                handleInputChange(h.id, "model", e.target.value)
                              }
                              placeholder={
                                h.id === "claude-code"
                                  ? "claude-sonnet-5-5"
                                  : h.id === "dsh"
                                  ? "deepseek-chat"
                                  : "gemini-3.8-flash"
                              }
                              className="w-full border rounded-lg px-2.5 py-1.5 text-xs font-mono focus:outline-none"
                              style={{
                                background: "var(--a2-surface)",
                                borderColor: "var(--a2-border-strong)",
                                color: "var(--a2-text)",
                              }}
                            />

                            {fetchStatus?.error && (
                              <div
                                className="text-[10px] font-mono px-2.5 py-1 rounded-lg border flex items-center gap-1"
                                style={{
                                  background: "var(--a2-amber-soft)",
                                  borderColor: "var(--a2-amber)",
                                  color: "var(--a2-amber)",
                                }}
                              >
                                <Icon icon={Lightbulb} size={11} className="shrink-0" />
                                <span>{fetchStatus.error}</span>
                              </div>
                            )}

                            {fetchedList.length > 0 && (
                              <div
                                className="space-y-1.5 pt-1 p-2.5 rounded-lg border"
                                style={{
                                  background: "var(--a2-surface)",
                                  borderColor: "var(--a2-border-strong)",
                                }}
                              >
                                <div className="flex items-center justify-between text-[10px] font-mono">
                                  <span
                                    className="font-medium flex items-center gap-1"
                                    style={{ color: "var(--a2-emerald)" }}
                                  >
                                    <Icon icon={CheckCircle2} size={11} />
                                    已拉取 {fetchedList.length} 个可用模型 (选择快速填入):
                                  </span>
                                </div>

                                <select
                                  value={
                                    fetchedList.includes(form.model) ? form.model : ""
                                  }
                                  onChange={(e) => {
                                    if (e.target.value) {
                                      handleInputChange(h.id, "model", e.target.value);
                                    }
                                  }}
                                  className="w-full border rounded-lg px-2 py-1.5 text-xs font-mono focus:outline-none cursor-pointer"
                                  style={{
                                    background: "var(--a2-surface-subtle)",
                                    borderColor: "var(--a2-border-strong)",
                                    color: "var(--a2-text)",
                                  }}
                                >
                                  <option value="">
                                    -- 下拉选择可用模型 ({fetchedList.length}) --
                                  </option>
                                  {fetchedList.map((m) => (
                                    <option key={m} value={m}>
                                      {m}
                                    </option>
                                  ))}
                                </select>

                                <div className="flex flex-wrap gap-1 pt-0.5">
                                  {fetchedList.slice(0, 8).map((m) => (
                                    <button
                                      key={m}
                                      type="button"
                                      onClick={() => handleInputChange(h.id, "model", m)}
                                      className="text-[9.5px] font-mono px-2 py-0.5 rounded-full border transition-colors cursor-pointer truncate max-w-[200px]"
                                      style={
                                        form.model === m
                                          ? {
                                              background: "var(--a2-accent)",
                                              borderColor: "var(--a2-accent)",
                                              color: "var(--a2ui-color-on-primary)",
                                              fontWeight: 600,
                                            }
                                          : {
                                              background: "var(--a2-surface-raised)",
                                              borderColor: "var(--a2-border)",
                                              color: "var(--a2-text-secondary)",
                                            }
                                      }
                                      title={m}
                                    >
                                      {m}
                                    </button>
                                  ))}
                                  {fetchedList.length > 8 && (
                                    <span
                                      className="text-[9.5px] font-mono self-center"
                                      style={{ color: "var(--a2-text-muted)" }}
                                    >
                                      +{fetchedList.length - 8} 更多在下拉菜单中
                                    </span>
                                  )}
                                </div>
                              </div>
                            )}
                          </div>

                          {/* API Key Input */}
                          <div className="space-y-1">
                            <div className="flex items-center justify-between">
                              <label
                                className="text-[10.5px] font-mono font-medium"
                                style={{ color: "var(--a2-text-secondary)" }}
                              >
                                API Key / Token
                              </label>
                              <button
                                type="button"
                                onClick={() =>
                                  setShowKeyMap((p) => ({ ...p, [h.id]: !p[h.id] }))
                                }
                                className="text-[10px] font-mono flex items-center gap-1 cursor-pointer"
                                style={{ color: "var(--a2-text-muted)" }}
                              >
                                <Icon icon={showKey ? EyeOff : Eye} size={11} />
                                {showKey ? "隐藏" : "显示"}
                              </button>
                            </div>
                            <div className="relative">
                              <input
                                type={showKey ? "text" : "password"}
                                value={form.apiKey}
                                onChange={(e) =>
                                  handleInputChange(h.id, "apiKey", e.target.value)
                                }
                                placeholder={
                                  h.hasApiKey
                                    ? `已配置密钥 (${h.maskedApiKey || "••••"}) — 留空保持不变，输入新 Key 覆盖`
                                    : "请输入 API Key (如 sk-...)"
                                }
                                className="w-full border rounded-lg px-2.5 py-1.5 text-xs font-mono focus:outline-none"
                                style={{
                                  background: "var(--a2-surface)",
                                  borderColor: "var(--a2-border-strong)",
                                  color: "var(--a2-text)",
                                }}
                              />
                            </div>
                          </div>

                          {/* Base URL Input */}
                          <div className="space-y-1">
                            <div className="flex items-center justify-between gap-2 flex-wrap">
                              <label
                                className="text-[10.5px] font-mono font-medium block"
                                style={{ color: "var(--a2-text-secondary)" }}
                              >
                                Base URL / {runtimeMode === "standalone" ? "兼容端点预设" : "本地代理地址 (可选)"}
                              </label>
                              {runtimeMode === "standalone" && (
                                <div className="flex items-center gap-1 flex-wrap">
                                  {BYOK_PROVIDER_PRESETS.map((preset) => (
                                    <button
                                      key={preset.id}
                                      type="button"
                                      onClick={() => {
                                        handleInputChange(h.id, "baseUrl", preset.baseUrl);
                                        handleInputChange(h.id, "model", preset.defaultModel);
                                      }}
                                      className="text-[10px] font-mono px-2 py-0.5 rounded-full border cursor-pointer"
                                      style={{
                                        background: "var(--a2-surface)",
                                        borderColor: "var(--a2-border-strong)",
                                        color: "var(--a2-accent)",
                                      }}
                                      title={preset.hint}
                                    >
                                      {preset.label}
                                    </button>
                                  ))}
                                </div>
                              )}
                            </div>
                            <input
                              type="text"
                              value={form.baseUrl}
                              onChange={(e) =>
                                handleInputChange(h.id, "baseUrl", e.target.value)
                              }
                              placeholder={
                                h.id === "claude-code"
                                  ? "http://127.0.0.1:8045 或 https://api.anthropic.com"
                                  : "如 https://api.deepseek.com"
                              }
                              className="w-full border rounded-lg px-2.5 py-1.5 text-xs font-mono focus:outline-none"
                              style={{
                                background: "var(--a2-surface)",
                                borderColor: "var(--a2-border-strong)",
                                color: "var(--a2-text)",
                              }}
                            />
                          </div>

                          {/* Test Result Display */}
                          {testRes && (
                            <div
                              className="p-2.5 rounded-lg border text-xs font-mono space-y-1"
                              style={
                                testRes.ok
                                  ? {
                                      background: "var(--a2-emerald-soft)",
                                      borderColor: "var(--a2-emerald)",
                                      color: "var(--a2-emerald)",
                                    }
                                  : {
                                      background: "var(--a2-danger-soft)",
                                      borderColor: "var(--a2-danger)",
                                      color: "var(--a2-danger)",
                                    }
                              }
                            >
                              <div className="flex items-center justify-between font-medium">
                                <span className="flex items-center gap-1.5">
                                  <Icon
                                    icon={testRes.ok ? CheckCircle2 : XCircle}
                                    size={13}
                                  />
                                  <span>
                                    {testRes.ok ? "端点连接成功" : "端点响应异常"}
                                  </span>
                                </span>
                                <span
                                  className="font-bold px-2 py-0.5 rounded-full border"
                                  style={{
                                    background: "var(--a2-surface)",
                                    borderColor: "currentColor",
                                  }}
                                >
                                  延迟: {testRes.latencyMs}ms
                                </span>
                              </div>
                              <div className="text-[11px] opacity-90 break-all">
                                {testRes.ok
                                  ? testRes.message || "200 OK"
                                  : testRes.error || "请求失败"}
                              </div>
                            </div>
                          )}

                          {/* Action Buttons */}
                          <div
                            className="pt-2 flex items-center justify-between gap-2 flex-wrap border-t"
                            style={{ borderColor: "var(--a2-border)" }}
                          >
                            <div className="flex items-center gap-2 flex-wrap">
                              <button
                                type="button"
                                onClick={() => handleTestModel(h.id)}
                                disabled={isTesting || isSaving || isTogglingDisabled}
                                className="px-3 py-1.5 rounded-full border text-xs font-mono font-medium transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                                style={{
                                  background: "var(--a2-surface)",
                                  borderColor: "var(--a2-border-strong)",
                                  color: "var(--a2-text)",
                                }}
                                title="测试端点连通性并测量往返延迟"
                              >
                                <Icon
                                  icon={Zap}
                                  size={12}
                                  className={
                                    isTesting
                                      ? "animate-bounce text-[var(--a2-amber)]"
                                      : "text-[var(--a2-accent)]"
                                  }
                                />
                                <span>
                                  {isTesting ? "测试中…" : "测试模型与延迟"}
                                </span>
                              </button>

                              <HarnessDisableToggleButton
                                harnessId={h.id}
                                isDisabled={isDisabled}
                                busy={isTogglingDisabled}
                                disabled={isTogglingDisabled || isSaving || isTesting}
                                onToggle={() => handleToggleDisabled(h.id, !isDisabled)}
                              />
                            </div>

                            <div className="flex items-center gap-2">
                              {isSaveSuccess && (
                                <span
                                  className="text-[11px] font-mono flex items-center gap-1"
                                  style={{ color: "var(--a2-emerald)" }}
                                >
                                  <Icon icon={Check} size={11} /> 已生效
                                </span>
                              )}
                              <button
                                type="button"
                                onClick={() => handleSaveConfig(h.id)}
                                disabled={isSaving || isTesting || isTogglingDisabled}
                                className="px-3.5 py-1.5 rounded-full text-xs font-mono font-medium transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                                style={{
                                  background: "var(--a2-accent)",
                                  color: "var(--a2ui-color-on-primary)",
                                }}
                              >
                                <Icon icon={Save} size={12} />
                                <span>{isSaving ? "保存中…" : "保存配置"}</span>
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}

                    <div
                      className="text-[11px] font-mono text-center pt-2 flex items-center justify-center gap-1.5"
                      style={{ color: "var(--a2-text-muted)" }}
                    >
                      <Icon icon={Info} size={13} className="shrink-0" />
                      <span>
                        系统仅允许配置当前设备已安装的 Harness。如需使用其他 Harness，请先在「CLI 版本状态」中安装。
                      </span>
                    </div>
                  </>
                );
              })()}
            </div>
          )}

          {/* TAB 2: Versions & CLI Probes */}
          {activeTab === "versions" && (
            <div className="space-y-3">
              {isLoading && harnesses.length === 0 ? (
                <div
                  className="h-48 flex items-center justify-center text-xs font-mono"
                  style={{ color: "var(--a2-text-muted)" }}
                >
                  正在检查 Harness 版本…
                </div>
              ) : (
                (() => {
                  const installedCount = harnesses.filter((x) => x.status === "ok").length;
                  const q = harnessSearch.trim().toLowerCase();
                  const filtered = harnesses
                    .filter((h) => {
                      if (harnessCategory === "installed" && h.status !== "ok") return false;
                      if (
                        harnessCategory !== "all" &&
                        harnessCategory !== "installed" &&
                        h.category !== harnessCategory
                      ) {
                        return false;
                      }
                      if (!q) return true;
                      return (
                        h.name.toLowerCase().includes(q) ||
                        h.id.toLowerCase().includes(q) ||
                        (h.installCommand || "").toLowerCase().includes(q)
                      );
                    })
                    .sort((a, b) => {
                      const aOk = a.status === "ok" ? 0 : 1;
                      const bOk = b.status === "ok" ? 0 : 1;
                      return aOk - bOk;
                    });

                  return (
                    <>
                      <div className="space-y-2">
                        <div className="flex items-center gap-2">
                          <div
                            className="flex-1 flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5"
                            style={{
                              background: "var(--a2-surface)",
                              borderColor: "var(--a2-border-strong)",
                            }}
                          >
                            <Icon
                              icon={Search}
                              size={12}
                              className="text-[var(--a2-text-muted)]"
                            />
                            <input
                              type="text"
                              value={harnessSearch}
                              onChange={(e) => setHarnessSearch(e.target.value)}
                              placeholder="搜索 Harness 名称 / ID / 安装命令…"
                              className="flex-1 bg-transparent text-xs font-mono outline-none"
                              style={{ color: "var(--a2-text)" }}
                            />
                          </div>
                          <span
                            className="text-[11px] font-mono px-2 py-1 rounded-lg border shrink-0"
                            style={{
                              background: "var(--a2-surface)",
                              borderColor: "var(--a2-border)",
                              color: "var(--a2-text-secondary)",
                            }}
                          >
                            已装 {installedCount}/{harnesses.length}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          {(
                            [
                              ["all", "全部"],
                              ["installed", "已安装"],
                              ["flagship", "主力旗舰"],
                              ["domestic", "国产模型"],
                              ["open-source", "开源热门"],
                              ["ide", "IDE / 商业"],
                              ["custom", "自定义 PTY"],
                            ] as const
                          ).map(([catId, label]) => (
                            <button
                              key={catId}
                              type="button"
                              onClick={() => setHarnessCategory(catId)}
                              className="px-2.5 py-0.5 rounded-full border text-[11px] font-mono cursor-pointer transition-colors"
                              style={{
                                background:
                                  harnessCategory === catId
                                    ? "var(--a2-accent-soft)"
                                    : "var(--a2-surface)",
                                borderColor:
                                  harnessCategory === catId
                                    ? "var(--a2-accent)"
                                    : "var(--a2-border)",
                                color:
                                  harnessCategory === catId
                                    ? "var(--a2-accent)"
                                    : "var(--a2-text-secondary)",
                              }}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                      </div>

                      {filtered.length === 0 ? (
                        <div
                          className="p-6 text-center text-xs font-mono rounded-xl border"
                          style={{
                            background: "var(--a2-surface-subtle)",
                            borderColor: "var(--a2-border)",
                            color: "var(--a2-text-muted)",
                          }}
                        >
                          当前筛选条件下暂无匹配的 Harness
                        </div>
                      ) : (
                        filtered.map((h) => {
                  const isOk = h.status === "ok";
                  const isMissing = h.status === "missing";
                  const isDisabled = Boolean(h.disabled);
                  const isTogglingDisabled = togglingHarnessId === h.id;

                  return (
                    <div
                      key={h.id}
                      className={`rounded-xl border p-3.5 space-y-2 transition-all ${
                        isDisabled ? "opacity-80" : ""
                      }`}
                      style={{
                        background: "var(--a2-surface-subtle)",
                        borderColor: isDisabled
                          ? "rgba(229, 72, 77, 0.45)"
                          : "var(--a2-border)",
                      }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span
                            className="text-[13px] font-semibold"
                            style={{ color: "var(--a2-text)" }}
                          >
                            {h.name}
                          </span>
                          <span
                            className="text-[10px] font-mono px-2 py-0.5 rounded-full border"
                            style={{
                              background: "var(--a2-surface)",
                              borderColor: "var(--a2-border)",
                              color: "var(--a2-text-muted)",
                            }}
                          >
                            {h.id}
                          </span>
                          {h.transport && (
                            <span
                              className="text-[10px] font-mono px-2 py-0.5 rounded-full border uppercase"
                              style={{
                                background: "var(--a2-surface-raised)",
                                borderColor: "var(--a2-border)",
                                color: "var(--a2-text-secondary)",
                              }}
                            >
                              {h.transport}
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-1.5 flex-wrap justify-end">
                          {isDisabled && <HarnessDisabledBadge />}

                          <span
                            className="text-[10.5px] font-mono font-medium px-2.5 py-0.5 rounded-full border flex items-center gap-1.5"
                            style={
                              isOk
                                ? {
                                    background: "var(--a2-emerald-soft)",
                                    borderColor: "var(--a2-emerald)",
                                    color: "var(--a2-emerald)",
                                  }
                                : isMissing
                                ? {
                                    background: "var(--a2-surface-raised)",
                                    borderColor: "var(--a2-border-strong)",
                                    color: "var(--a2-text-muted)",
                                  }
                                : {
                                    background: "var(--a2-danger-soft)",
                                    borderColor: "var(--a2-danger)",
                                    color: "var(--a2-danger)",
                                  }
                            }
                          >
                            <Icon
                              icon={isOk ? CheckCircle2 : isMissing ? XCircle : CircleAlert}
                              size={11}
                            />
                            <span>{isOk ? "正常" : isMissing ? "未安装" : "异常"}</span>
                          </span>
                        </div>
                      </div>

                      <div className="space-y-1">
                        <div
                          className="text-xs font-mono flex items-center justify-between"
                          style={{ color: "var(--a2-text-secondary)" }}
                        >
                          <span style={{ color: "var(--a2-text-muted)" }}>CLI:</span>
                          <span className="font-medium" style={{ color: "var(--a2-text)" }}>
                            {h.cliVersion || (isMissing ? "未安装" : "未检测到版本")}
                          </span>
                        </div>

                        {h.adapterName && (
                          <div
                            className="text-[11px] font-mono flex items-center justify-between"
                            style={{ color: "var(--a2-text-muted)" }}
                          >
                            <span>适配器:</span>
                            <span className="truncate max-w-[220px]" title={h.adapterName}>
                              {h.adapterName.split("/").pop()} {h.adapterVersion || ""}
                            </span>
                          </div>
                        )}
                      </div>

                      {isMissing && h.installCommand && (
                        <div
                          className="mt-2 pt-2 border-t flex items-center justify-between gap-2"
                          style={{ borderColor: "var(--a2-border)" }}
                        >
                          <code
                            className="text-[10px] font-mono px-2.5 py-1 rounded-lg border truncate flex-1"
                            style={{
                              background: "var(--a2-code-bg)",
                              borderColor: "var(--a2-border)",
                              color: "var(--a2-text-secondary)",
                            }}
                          >
                            {h.installCommand}
                          </code>
                          <button
                            type="button"
                            onClick={() => handleCopy(h.id, h.installCommand!)}
                            className="px-2.5 py-1 text-[10px] font-mono rounded-full border shrink-0 cursor-pointer"
                            style={{
                              background: "var(--a2-surface-raised)",
                              borderColor: "var(--a2-border-strong)",
                              color: "var(--a2-text)",
                            }}
                            title="复制安装命令"
                          >
                            {copiedId === h.id ? "已复制!" : "复制"}
                          </button>
                        </div>
                      )}

                      {h.error && !isMissing && (
                        <div
                          className="text-[10px] font-mono p-2 rounded-lg border truncate"
                          style={{
                            background: "var(--a2-danger-soft)",
                            borderColor: "var(--a2-danger)",
                            color: "var(--a2-danger)",
                          }}
                        >
                          {h.error}
                        </div>
                      )}

                      {(h.configured || isOk) && (
                        <div
                          className="pt-2 border-t flex items-center justify-end"
                          style={{ borderColor: "var(--a2-border)" }}
                        >
                          <HarnessDisableToggleButton
                            harnessId={h.id}
                            isDisabled={isDisabled}
                            busy={isTogglingDisabled}
                            disabled={isTogglingDisabled}
                            compact
                            onToggle={() => handleToggleDisabled(h.id, !isDisabled)}
                          />
                        </div>
                      )}
                    </div>
                  );
                        })
                      )}
                    </>
                  );
                })()
              )}
            </div>
          )}

          {/* TAB 3: Agent Memory & Reset */}
          {activeTab === "memory" && (
            <div className="space-y-3">
              <div
                className="text-[11px] font-mono leading-relaxed p-3 rounded-xl border"
                style={{
                  background: "var(--a2-surface-subtle)",
                  borderColor: "var(--a2-border)",
                  color: "var(--a2-text-secondary)",
                }}
              >
                重置底层 ACP / DSH 会话的上下文记忆，清空模型历史记录。
              </div>

              <div className="space-y-2">
                {Object.values(seats).length === 0 ? (
                  <div
                    className="text-[11px] font-mono"
                    style={{ color: "var(--a2-text-muted)" }}
                  >
                    暂无活动席位
                  </div>
                ) : (
                  Object.values(seats).map((seat) => (
                    <div
                      key={seat.seatId}
                      className="flex items-center justify-between p-3 rounded-xl border text-xs font-mono"
                      style={{
                        background: "var(--a2-surface-subtle)",
                        borderColor: "var(--a2-border)",
                      }}
                    >
                      <div className="truncate max-w-[240px]">
                        <span className="font-medium" style={{ color: "var(--a2-text)" }}>
                          {seat.label || seat.seatId.split("/").pop()}
                        </span>
                        <span
                          className="text-[10px] ml-1.5"
                          style={{ color: "var(--a2-text-muted)" }}
                        >
                          ({seat.harness})
                        </span>
                      </div>
                      <button
                        type="button"
                        disabled={
                          resettingSeatId === seat.seatId || seat.status === "working"
                        }
                        onClick={async () => {
                          if (!onResetSeatMemory) return;
                          const displayName = seat.label || seat.seatId.split("/").pop() || seat.seatId;
                          if (onRequestConfirm) {
                            const ok = await onRequestConfirm({
                              title: `重置「${displayName}」记忆`,
                              description: "将清空该成员底层会话的历史上下文与计数，操作不可撤销。",
                              confirmText: "确认重置",
                              tone: "danger",
                            });
                            if (!ok) return;
                          }
                          setResettingSeatId(seat.seatId);
                          try {
                            await onResetSeatMemory(seat.seatId);
                          } catch (err: any) {
                            const msg = err?.message || "重置失败";
                            setErrorMsg(msg);
                            onNotify?.({ type: "error", message: msg });
                          } finally {
                            setResettingSeatId(null);
                          }
                        }}
                        className="px-3 py-1 rounded-full border text-[11px] transition-colors cursor-pointer disabled:opacity-50"
                        style={{
                          background: "var(--a2-surface)",
                          borderColor: "var(--a2-border-strong)",
                          color: "var(--a2-text-secondary)",
                        }}
                        title="清空模型上下文记忆"
                      >
                        {resettingSeatId === seat.seatId ? "重置中…" : "重置记忆"}
                      </button>
                    </div>
                  ))
                )}
              </div>
              {runtimeMode === "standalone" && onResetStandaloneDemo && (
                <div
                  className="mt-4 p-3 rounded-xl border flex items-center justify-between gap-3"
                  style={{
                    background: "var(--a2-surface-subtle)",
                    borderColor: "var(--a2-border-strong)",
                  }}
                >
                  <div className="space-y-0.5">
                    <div
                      className="text-xs font-mono font-medium"
                      style={{ color: "var(--a2-text)" }}
                    >
                      重置浏览器沙箱演示数据
                    </div>
                    <div
                      className="text-[10.5px] font-mono"
                      style={{ color: "var(--a2-text-muted)" }}
                    >
                      清空当前浏览器 localStorage 中的演示会话并恢复初始 3 席位状态（保留 BYOK Key）。
                    </div>
                  </div>
                  <button
                    type="button"
                    data-testid="reset-standalone-demo-btn"
                    onClick={async () => {
                      if (onRequestConfirm) {
                        const ok = await onRequestConfirm({
                          title: "重置 StudyHack 演示数据",
                          description: "将清空本浏览器内保存的演示群聊与任务记录，恢复初始欢迎会话。",
                          confirmText: "确认重置",
                          tone: "danger",
                        });
                        if (!ok) return;
                      }
                      await onResetStandaloneDemo();
                      onClose();
                    }}
                    className="px-3 py-1.5 rounded-full border text-[11px] font-mono cursor-pointer shrink-0"
                    style={{
                      background: "var(--a2-danger-soft)",
                      borderColor: "var(--a2-danger)",
                      color: "var(--a2-danger)",
                    }}
                  >
                    重置演示数据
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer info */}
        <div
          className="p-3 border-t text-[10.5px] font-mono flex items-center justify-between shrink-0"
          style={{
            borderColor: "var(--a2-border)",
            background: "var(--a2-bg-alt)",
            color: "var(--a2-text-muted)",
          }}
        >
          <span>Orbit Mesh · Group Chat</span>
          <span>{Math.max(harnesses.length, harnessConfigs.length, 6)} 个 Harness 适配器</span>
        </div>
      </div>
    </div>
  );
};

const HarnessDisabledBadge: React.FC = () => (
  <span
    className="text-[10px] font-mono font-medium px-2 py-0.5 rounded-full border flex items-center gap-1"
    style={{
      background: "var(--a2-danger-soft)",
      borderColor: "var(--a2-danger)",
      color: "var(--a2-danger)",
    }}
  >
    <Icon icon={Ban} size={10} /> 已禁用
  </span>
);

const HarnessDisableToggleButton: React.FC<{
  harnessId: string;
  isDisabled: boolean;
  busy: boolean;
  disabled: boolean;
  compact?: boolean;
  onToggle: () => void;
}> = ({ harnessId, isDisabled, busy, disabled, compact = false, onToggle }) => (
  <button
    type="button"
    data-testid={`toggle-harness-disabled-${harnessId}`}
    onClick={onToggle}
    disabled={disabled}
    className={`${
      compact ? "px-3 py-1 text-[11px]" : "px-3 py-1.5 text-xs"
    } rounded-full border font-mono font-medium transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-50`}
    style={
      isDisabled
        ? {
            background: "var(--a2-emerald-soft)",
            borderColor: "var(--a2-emerald)",
            color: "var(--a2-emerald)",
          }
        : {
            background: "var(--a2-danger-soft)",
            borderColor: "var(--a2-danger)",
            color: "var(--a2-danger)",
          }
    }
    title={isDisabled ? "恢复启用该 Harness" : "禁止使用与调度该 Harness"}
  >
    <Icon icon={isDisabled ? Power : Ban} size={compact ? 11 : 12} />
    <span>{busy ? "处理中…" : isDisabled ? "启用 Harness" : "禁止使用"}</span>
  </button>
);
