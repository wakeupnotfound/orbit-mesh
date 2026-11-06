import React, { useEffect, useState } from "react";
import { X, Folder, FolderOpen, ChevronUp, ArrowUp, Check, CircleCheck, MessageSquarePlus } from "lucide-react";
import { Icon } from "./Icon.js";
import type { SessionMeta } from "@orbit/protocol";

interface NewSessionModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentWorkspace?: string;
  onCreated: (session: SessionMeta) => void;
  token?: string;
}

const RECENT_WORKSPACES_KEY = "orbit_recent_workspaces";

export const NewSessionModal: React.FC<NewSessionModalProps> = ({
  isOpen,
  onClose,
  currentWorkspace,
  onCreated,
  token,
}) => {
  const [title, setTitle] = useState("");
  const [workspace, setWorkspace] = useState(currentWorkspace || "");
  const [inheritMemory, setInheritMemory] = useState(false);
  const [recentWorkspaces, setRecentWorkspaces] = useState<string[]>([]);
  const [isValidating, setIsValidating] = useState(false);
  const [validationResult, setValidationResult] = useState<{
    ok: boolean;
    isGitRepo?: boolean;
    error?: string;
  } | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // F4-#5: Directory browser state
  const [isBrowsing, setIsBrowsing] = useState(false);
  const [browseData, setBrowseData] = useState<{
    path: string;
    parent: string | null;
    dirs: { name: string; path: string }[];
  } | null>(null);
  const [isBrowseLoading, setIsBrowseLoading] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setTitle("");
      setErrorMsg(null);
      setWorkspace(currentWorkspace || "");
      setValidationResult(null);

      // Load recent workspaces from localStorage
      try {
        const raw = localStorage.getItem(RECENT_WORKSPACES_KEY);
        if (raw) {
          const list = JSON.parse(raw);
          if (Array.isArray(list)) setRecentWorkspaces(list.slice(0, 8));
        }
      } catch {}
    }
  }, [isOpen, currentWorkspace]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isOpen) {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  const loadDirectory = async (targetPath?: string) => {
    setIsBrowseLoading(true);
    try {
      const p = targetPath ? `?path=${encodeURIComponent(targetPath)}` : "";
      const res = await fetch(`/api/fs/dirs${p}`);
      if (res.ok) {
        const data = await res.json();
        setBrowseData(data);
      }
    } catch {}
    setIsBrowseLoading(false);
  };

  const handleOpenBrowser = () => {
    const next = !isBrowsing;
    setIsBrowsing(next);
    if (next) {
      loadDirectory(workspace.trim() || undefined);
    }
  };

  const handleSelectBrowsedDir = (dirPath: string) => {
    setWorkspace(dirPath);
    setIsBrowsing(false);
    validateWorkspace(dirPath);
  };

  const validateWorkspace = async (targetPath: string) => {
    if (!targetPath.trim()) {
      setValidationResult(null);
      return;
    }
    setIsValidating(true);
    setValidationResult(null);
    try {
      const res = await fetch("/api/workspaces/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: targetPath.trim() }),
      });
      const data = await res.json();
      setValidationResult(data);
    } catch (err: any) {
      setValidationResult({ ok: false, error: err.message });
    } finally {
      setIsValidating(false);
    }
  };

  const saveRecentWorkspace = (pathToAdd: string) => {
    try {
      const updated = [pathToAdd, ...recentWorkspaces.filter((p) => p !== pathToAdd)].slice(0, 8);
      setRecentWorkspaces(updated);
      localStorage.setItem(RECENT_WORKSPACES_KEY, JSON.stringify(updated));
    } catch {}
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);
    setErrorMsg(null);

    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (token && token !== "auto") {
        headers["Authorization"] = `Bearer ${token}`;
      }

      const res = await fetch("/api/sessions", {
        method: "POST",
        headers,
        body: JSON.stringify({
          title: title.trim() || undefined,
          workspace: workspace.trim() || undefined,
          inheritMemory,
        }),
      });

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error || `新建会话失败 (${res.status})`);
      }

      const created: SessionMeta = await res.json();
      if (workspace.trim()) {
        saveRecentWorkspace(workspace.trim());
      }
      onCreated(created);
      onClose();
    } catch (err: any) {
      setErrorMsg(err.message || "新建会话失败");
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 select-none">
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-black/30 backdrop-blur-[2px] transition-opacity"
        onClick={onClose}
      />

      {/* Modal Dialog */}
      <div className="relative w-full max-w-lg bg-white border border-[#17191c] rounded-[6px] shadow-2xl p-6 z-10 animate-scaleUp text-[#17191c]">
        {/* Header */}
        <div className="flex items-center justify-between pb-4 border-b border-[#d8dbdf] mb-4">
          <div className="flex items-center gap-2">
            <Icon icon={MessageSquarePlus} size={14} className="text-[#17191c]" />
            <h2 className="text-sm font-semibold uppercase tracking-wider font-mono text-[#17191c]">
              新建会话与工作区
            </h2>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded text-[#6b7280] hover:text-[#17191c] hover:bg-[#eceef0] transition-colors cursor-pointer text-sm"
          >
            <Icon icon={X} size={13} />
          </button>
        </div>

        {errorMsg && (
          <div className="mb-4 p-3 rounded-[4px] bg-[#fef2f2] border border-[#fecaca] text-[#b91c1c] text-xs font-mono">
            {errorMsg}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Title */}
          <div>
            <label className="text-[11px] font-mono uppercase tracking-wide text-[#43484f] block mb-1.5 font-medium">
              会话名称 (可选)
            </label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="默认从首条指令生成（如：重构网络层）"
              className="w-full bg-[#f6f7f8] border border-[#d8dbdf] rounded-[4px] px-3 py-2 text-xs text-[#17191c] focus:outline-none focus:border-[#17191c] focus:bg-white transition-colors"
            />
          </div>

          {/* Workspace directory */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-[11px] font-mono uppercase tracking-wide text-[#43484f] font-medium">
                工作区目录 (Workspace Path)
              </label>
              <span className="text-[10px] font-mono text-[#6b7280]">
                必须是本地绝对路径
              </span>
            </div>

            <div className="flex gap-2">
              <input
                type="text"
                value={workspace}
                onChange={(e) => {
                  setWorkspace(e.target.value);
                  setValidationResult(null);
                }}
                placeholder="/Users/username/Projects/my-repo"
                className="flex-1 bg-[#f6f7f8] border border-[#d8dbdf] rounded-[4px] px-3 py-2 text-xs font-mono text-[#17191c] focus:outline-none focus:border-[#17191c] focus:bg-white transition-colors"
              />
              <button
                type="button"
                onClick={handleOpenBrowser}
                className={`px-3 py-2 rounded-[4px] border text-xs font-mono transition-colors cursor-pointer ${
                  isBrowsing
                    ? "bg-[#17191c] text-white border-[#17191c]"
                    : "bg-[#eceef0] hover:bg-[#e2e4e7] border-[#d8dbdf] text-[#17191c]"
                }`}
                title="打开目录浏览选择器"
              >
                {isBrowsing ? <><Icon icon={ChevronUp} size={11} className="inline mr-1" />收起</> : <><Icon icon={FolderOpen} size={11} className="inline mr-1" />浏览</>}
              </button>
              <button
                type="button"
                onClick={() => validateWorkspace(workspace)}
                disabled={isValidating || !workspace.trim()}
                className="px-3 py-2 rounded-[4px] bg-[#eceef0] hover:bg-[#e2e4e7] border border-[#d8dbdf] text-xs font-mono text-[#17191c] transition-colors cursor-pointer disabled:opacity-50"
              >
                {isValidating ? "检查中…" : "校验"}
              </button>
            </div>

            {/* F4-#5: Visual Directory Browser Pane */}
            {isBrowsing && (
              <div className="mt-2.5 p-3 rounded-[4px] bg-[#f6f7f8] border border-[#d8dbdf] space-y-2 animate-fadeIn">
                <div className="flex items-center justify-between text-xs font-mono pb-2 border-b border-[#d8dbdf]">
                  <div className="flex items-center gap-1.5 truncate max-w-[320px]">
                    <span className="text-[#6b7280]">当前位置:</span>
                    <span className="font-medium text-[#17191c] truncate" title={browseData?.path}>
                      {browseData?.path || "加载中…"}
                    </span>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    {browseData?.parent && (
                      <button
                        type="button"
                        onClick={() => loadDirectory(browseData.parent!)}
                        className="px-2 py-0.5 rounded bg-white hover:bg-[#e2e4e7] border border-[#d8dbdf] text-[10.5px] cursor-pointer"
                        title="返回上一级目录"
                      >
                        <Icon icon={ArrowUp} size={10} className="inline mr-1" />上一级
                      </button>
                    )}
                    {browseData?.path && (
                      <button
                        type="button"
                        onClick={() => handleSelectBrowsedDir(browseData.path)}
                        className="px-2 py-0.5 rounded bg-[#17191c] hover:bg-[#2a2e33] text-white text-[10.5px] font-medium cursor-pointer"
                      >
                        <Icon icon={Check} size={10} className="inline mr-1" />选定此目录
                      </button>
                    )}
                  </div>
                </div>

                <div className="max-h-44 overflow-y-auto space-y-1 pr-1">
                  {isBrowseLoading ? (
                    <div className="py-4 text-center text-xs font-mono text-[#6b7280]">
                      读取目录列表中…
                    </div>
                  ) : browseData?.dirs.length === 0 ? (
                    <div className="py-4 text-center text-xs font-mono text-[#6b7280]">
                      此目录下无子文件夹
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 gap-1.5">
                      {browseData?.dirs.map((dir) => (
                        <div
                          key={dir.path}
                          className="flex items-center justify-between p-1.5 rounded bg-white hover:bg-[#eceef0] border border-[#d8dbdf] text-xs font-mono group"
                        >
                          <button
                            type="button"
                            onClick={() => loadDirectory(dir.path)}
                            className="flex items-center gap-1.5 truncate flex-1 text-left cursor-pointer hover:text-[#0e7569]"
                            title={dir.path}
                          >
                            <Icon icon={Folder} size={12} className="text-[#b45309]" />
                            <span className="truncate">{dir.name}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleSelectBrowsedDir(dir.path)}
                            className="opacity-0 group-hover:opacity-100 text-[9.5px] text-[#0e7569] font-medium ml-1 cursor-pointer hover:underline"
                          >
                            选择
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Validation Feedback */}
            {validationResult && (
              <div className="mt-2 flex items-center gap-2 text-xs font-mono">
                {validationResult.ok ? (
                  <span className="text-[#15803d] flex items-center gap-1.5 bg-[#dcfce7] px-2 py-0.5 rounded border border-[#bbf7d0]">
                    <span className="inline-flex items-center gap-1"><Icon icon={CircleCheck} size={11} />目录有效</span>
                    {validationResult.isGitRepo && (
                      <span className="text-[10px] bg-white px-1.5 py-0.2 rounded border border-[#86efac] text-[#0e7569]">
                        Git 仓库
                      </span>
                    )}
                  </span>
                ) : (
                  <span className="text-[#b91c1c] bg-[#fee2e2] px-2 py-0.5 rounded border border-[#fecaca]">
                    ✗ {validationResult.error || "路径无效"}
                  </span>
                )}
              </div>
            )}

            {/* Recent Workspaces Chips */}
            {recentWorkspaces.length > 0 && (
              <div className="mt-2.5">
                <span className="text-[10px] font-mono text-[#6b7280] block mb-1">
                  最近使用的工作区:
                </span>
                <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                  {recentWorkspaces.map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => {
                        setWorkspace(p);
                        validateWorkspace(p);
                      }}
                      className="px-2 py-0.5 text-[10px] font-mono rounded bg-[#f2f3f4] hover:bg-[#e2e4e7] border border-[#d8dbdf] text-[#43484f] max-w-[200px] truncate cursor-pointer"
                      title={p}
                    >
                      <Icon icon={Folder} size={10} className="inline mr-1" />{p.split("/").pop() || p}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* S2-11: Inherit memory checkbox */}
          <div className="pt-2 border-t border-[#d8dbdf]">
            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={inheritMemory}
                onChange={(e) => setInheritMemory(e.target.checked)}
                className="mt-0.5 rounded border-[#d8dbdf] text-[#17191c] focus:ring-0 cursor-pointer"
              />
              <div>
                <span className="text-xs font-medium text-[#17191c] block">
                  继承上一个会话的 Agent 记忆 (Fork Memory)
                </span>
                <span className="text-[10.5px] text-[#6b7280] leading-normal block mt-0.5">
                  默认不勾选：新会话将自动重置 Agent 上下文，从最小记忆开跑（推荐）；勾选后沿用上个会话的对话历史。
                </span>
              </div>
            </label>
          </div>

          {/* Submit buttons */}
          <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-[#d8dbdf]">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-[3px] border border-[#d8dbdf] bg-white hover:bg-[#f6f7f8] text-xs font-mono text-[#43484f] cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="px-5 py-2 rounded-[3px] bg-[#17191c] hover:bg-[#2a2e33] text-white text-xs font-mono font-medium cursor-pointer shadow-sm disabled:opacity-50"
            >
              {isSubmitting ? "创建中…" : "创建并切换"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
