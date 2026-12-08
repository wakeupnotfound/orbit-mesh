import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Columns2,
  Copy,
  FileCode2,
  FileDiff,
  Folder,
  FolderOpen,
  GitBranch,
  GitCommitHorizontal,
  GitMerge,
  GripVertical,
  History,
  Link2,
  Maximize2,
  MessageSquarePlus,
  Minimize2,
  Minus,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Rows3,
  ScrollText,
  Search,
  Send,
  Sparkles,
  Terminal,
  Trash2,
  Unlink,
  X,
} from "lucide-react";
import { maskHomePath } from "@orbit/protocol";
import type { SeatView } from "../transport/types.js";
import type { OrbitRuntimeMode } from "../a2ui/context.js";
import type { ConfirmOptions, ToastItem } from "./FeedbackOverlay.js";
import { Icon } from "./Icon.js";
import { InteractiveTerminalView } from "./InteractiveTerminalView.js";
import { LogsViewerPanel } from "./LogsViewerPanel.js";
import { SplitResizeHandle } from "./SplitResizeHandle.js";
import { clampInnerSize, DEFAULT_PANEL_LAYOUT } from "./panelLayout.js";
import {
  buildSplitDiffRows,
  formatCommandFailureForAgent,
  formatFileReferenceForAgent,
  formatReviewCommentsForAgent,
  STANDALONE_DEMO_DIFFS,
  STANDALONE_DEMO_FILE_CONTENTS,
  STANDALONE_DEMO_FILES,
  STANDALONE_DEMO_GIT_STATUS,
  STANDALONE_DEMO_SCRIPTS,
  STANDALONE_DEMO_WORKTREES,
  type DevWorkbenchTab,
  type DiffLine,
  type DiffReviewComment,
  type GitChangedFile,
  type GitCommitSummary,
  type GitFileDiffResult,
  type GitStatusResult,
  type GitWorktreeInfo,
  type WorkspaceExecResult,
  type WorkspaceFileEntry,
  type WorkspaceFileReadResult,
  type WorkspaceScriptPreset,
} from "./devWorkbenchTypes.js";

export interface DevWorkbenchPanelProps {
  token: string;
  currentSessionId: string;
  currentWorkspace: string;
  runtimeMode?: OrbitRuntimeMode;
  seats: Record<string, SeatView>;
  activeTab: DevWorkbenchTab;
  onTabChange: (tab: DevWorkbenchTab) => void;
  expanded: boolean;
  onToggleExpand: () => void;
  onClose: () => void;
  gitStatus: GitStatusResult | null;
  onRefreshGitStatus: () => Promise<void>;
  onSendMessage: (text: string, attachments?: string[], mentions?: string[]) => void;
  onInsertDraft: (text: string, append?: boolean) => void;
  onNotify: (toast: Omit<ToastItem, "id">) => void;
  onRequestConfirm: (opts: ConfirmOptions) => Promise<boolean>;
  headerDragProps?: React.HTMLAttributes<HTMLElement>;
  diffFilesHeight?: number;
  onResizeDiffFiles?: (deltaPx: number) => void;
  onResetDiffFiles?: () => void;
  fileTreeWidth?: number;
  onResizeFileTree?: (deltaPx: number) => void;
  onResetFileTree?: () => void;
}

const STATUS_BADGE: Record<
  GitChangedFile["status"],
  { code: string; label: string; color: string; bg: string }
> = {
  modified: {
    code: "M",
    label: "Modified",
    color: "var(--a2-amber)",
    bg: "var(--a2-amber-soft)",
  },
  added: {
    code: "A",
    label: "Added",
    color: "var(--a2-emerald)",
    bg: "var(--a2-emerald-soft)",
  },
  deleted: {
    code: "D",
    label: "Deleted",
    color: "var(--a2-danger)",
    bg: "var(--a2-danger-soft)",
  },
  renamed: {
    code: "R",
    label: "Renamed",
    color: "var(--a2-accent)",
    bg: "var(--a2-accent-soft)",
  },
  untracked: {
    code: "U",
    label: "Untracked",
    color: "var(--a2-emerald)",
    bg: "var(--a2-emerald-soft)",
  },
  conflicted: {
    code: "!",
    label: "Conflicted",
    color: "var(--a2-danger)",
    bg: "var(--a2-danger-soft)",
  },
};

function getSeatDisplayName(seat: SeatView): string {
  return seat.label?.trim() || seat.seatId.split("/").pop() || seat.seatId;
}

export const DevWorkbenchPanel: React.FC<DevWorkbenchPanelProps> = ({
  token,
  currentSessionId,
  currentWorkspace,
  runtimeMode,
  seats,
  activeTab,
  onTabChange,
  expanded,
  onToggleExpand,
  onClose,
  gitStatus,
  onRefreshGitStatus,
  onSendMessage,
  onInsertDraft,
  onNotify,
  onRequestConfirm,
  headerDragProps,
  diffFilesHeight,
  onResizeDiffFiles,
  onResetDiffFiles,
  fileTreeWidth,
  onResizeFileTree,
  onResetFileTree,
}) => {
  const isStandalone = runtimeMode === "standalone";
  const [localDiffFilesHeight, setLocalDiffFilesHeight] = useState(
    DEFAULT_PANEL_LAYOUT.diffFilesHeight
  );
  const [localFileTreeWidth, setLocalFileTreeWidth] = useState(
    DEFAULT_PANEL_LAYOUT.fileTreeWidth
  );
  const effectiveDiffFilesHeight = diffFilesHeight ?? localDiffFilesHeight;
  const effectiveFileTreeWidth = fileTreeWidth ?? localFileTreeWidth;

  const handleDiffFilesDelta = (deltaPx: number) => {
    if (onResizeDiffFiles) {
      onResizeDiffFiles(deltaPx);
    } else {
      setLocalDiffFilesHeight((v) => clampInnerSize("diffFilesHeight", v + deltaPx));
    }
  };

  const handleDiffFilesReset = () => {
    if (onResetDiffFiles) {
      onResetDiffFiles();
    } else {
      setLocalDiffFilesHeight(DEFAULT_PANEL_LAYOUT.diffFilesHeight);
    }
  };

  const handleFileTreeDelta = (deltaPx: number) => {
    if (onResizeFileTree) {
      onResizeFileTree(deltaPx);
    } else {
      setLocalFileTreeWidth((v) => clampInnerSize("fileTreeWidth", v + deltaPx));
    }
  };

  const handleFileTreeReset = () => {
    if (onResetFileTree) {
      onResetFileTree();
    } else {
      setLocalFileTreeWidth(DEFAULT_PANEL_LAYOUT.fileTreeWidth);
    }
  };

  const [activeWorktree, setActiveWorktree] = useState<string | null>(null);
  const [worktreeGitStatus, setWorktreeGitStatus] = useState<GitStatusResult | null>(null);

  const effectiveWorkspacePath = activeWorktree || currentWorkspace;
  const effectiveGitStatus = activeWorktree
    ? worktreeGitStatus
    : (gitStatus ?? (isStandalone ? STANDALONE_DEMO_GIT_STATUS : null));

  const authHeaders = useCallback(
    (extra?: Record<string, string>) => {
      const headers: Record<string, string> = { ...extra };
      if (token) {
        headers["Authorization"] = `Bearer ${token}`;
      }
      return headers;
    },
    [token]
  );

  // Target Agent selector shared by review comments & runner error handoff
  const activeSeats = useMemo(
    () =>
      Object.values(seats).filter(
        (s) => !s.disabled && s.status !== "offline"
      ),
    [seats]
  );
  const [targetSeatId, setTargetSeatId] = useState<string>("__lead__");

  const resolveMentionTarget = useCallback((): {
    mentionText?: string;
    mentions?: string[];
  } => {
    if (targetSeatId === "__all__") {
      return {
        mentionText: "@all",
        mentions: activeSeats.map((s) => s.seatId),
      };
    }
    if (targetSeatId === "__lead__") {
      const lead =
        activeSeats.find((s) => s.role === "lead") ?? activeSeats[0];
      if (!lead) return {};
      return {
        mentionText: `@${getSeatDisplayName(lead)}`,
        mentions: [lead.seatId],
      };
    }
    const chosen = activeSeats.find((s) => s.seatId === targetSeatId);
    if (!chosen) return {};
    return {
      mentionText: `@${getSeatDisplayName(chosen)}`,
      mentions: [chosen.seatId],
    };
  }, [activeSeats, targetSeatId]);

  // ---------------- Tab 1: Git Diff Review state ----------------
  const [diffScope, setDiffScope] = useState<"all" | "unstaged" | "staged">("all");
  const [diffLayout, setDiffLayout] = useState<"unified" | "split">("unified");
  const [selectedFile, setSelectedFile] = useState<string>("");
  const [fileDiff, setFileDiff] = useState<GitFileDiffResult | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [gitBusy, setGitBusy] = useState(false);

  const [reviewComments, setReviewComments] = useState<DiffReviewComment[]>([]);
  const [activeCommentAnchor, setActiveCommentAnchor] = useState<{
    path: string;
    line: number;
    side: "new" | "old";
    lineContent: string;
  } | null>(null);
  const [draftCommentText, setDraftCommentText] = useState("");

  const [commitMessage, setCommitMessage] = useState("");
  const [showCommitBox, setShowCommitBox] = useState(false);
  const [showGitLog, setShowGitLog] = useState(false);
  const [gitCommits, setGitCommits] = useState<GitCommitSummary[]>([]);

  // ---------------- Worktree Isolation state ----------------
  const [worktrees, setWorktrees] = useState<GitWorktreeInfo[]>([]);
  const [worktreesIsGitRepo, setWorktreesIsGitRepo] = useState<boolean>(true);
  const [worktreesLoading, setWorktreesLoading] = useState<boolean>(false);
  const [newBranchName, setNewBranchName] = useState<string>("");
  const [newWtBindSeatId, setNewWtBindSeatId] = useState<string>("");
  const [wtBusy, setWtBusy] = useState<boolean>(false);

  const loadWorktrees = useCallback(async () => {
    if (isStandalone) {
      setWorktreesIsGitRepo(true);
      setWorktrees(STANDALONE_DEMO_WORKTREES);
      return;
    }
    setWorktreesLoading(true);
    try {
      const qs = new URLSearchParams(
        currentSessionId ? { session: currentSessionId } : {}
      );
      const res = await fetch(`/api/workspace/worktrees?${qs.toString()}`, {
        headers: authHeaders(),
      });
      if (!res.ok) return;
      const data = await res.json();
      setWorktreesIsGitRepo(Boolean(data.isGitRepo));
      setWorktrees(Array.isArray(data.worktrees) ? data.worktrees : []);
    } catch {} finally {
      setWorktreesLoading(false);
    }
  }, [authHeaders, currentSessionId, isStandalone]);

  const refreshActiveGitStatus = useCallback(async () => {
    if (!activeWorktree) {
      await onRefreshGitStatus();
      return;
    }
    if (isStandalone) {
      setWorktreeGitStatus(STANDALONE_DEMO_GIT_STATUS);
      return;
    }
    try {
      const qs = new URLSearchParams({
        worktree: activeWorktree,
        ...(currentSessionId ? { session: currentSessionId } : {}),
      });
      const res = await fetch(`/api/workspace/git/status?${qs.toString()}`, {
        headers: authHeaders(),
      });
      if (res.ok) {
        const data = (await res.json()) as GitStatusResult;
        setWorktreeGitStatus(data);
      }
    } catch {}
  }, [activeWorktree, authHeaders, currentSessionId, isStandalone, onRefreshGitStatus]);

  useEffect(() => {
    setActiveWorktree(null);
    setWorktreeGitStatus(null);
  }, [currentSessionId, currentWorkspace]);

  useEffect(() => {
    if (activeWorktree) {
      void refreshActiveGitStatus();
    }
  }, [activeWorktree, refreshActiveGitStatus]);

  useEffect(() => {
    if (activeTab === "worktrees") {
      void loadWorktrees();
    }
  }, [activeTab, currentWorkspace, currentSessionId, loadWorktrees]);

  const handleCreateWorktree = async () => {
    const branch = newBranchName.trim();
    if (!branch) {
      onNotify({ type: "warning", message: "请输入要创建的分支名（如 feat/auth-fix）" });
      return;
    }
    if (isStandalone) {
      onNotify({ type: "info", message: "在线演示模式不支持创建本地 Git Worktree" });
      return;
    }
    setWtBusy(true);
    try {
      const res = await fetch("/api/workspace/worktrees", {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          sessionId: currentSessionId || undefined,
          branch,
          ...(newWtBindSeatId ? { bindSeatId: newWtBindSeatId } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setNewBranchName("");
      setNewWtBindSeatId("");
      onNotify({
        type: "success",
        message: `已创建隔离 Worktree: ${branch}${data.worktree?.seatId ? `（已绑定席位）` : ""}`,
      });
      await loadWorktrees();
    } catch (err: any) {
      onNotify({ type: "error", message: err?.message || "创建 Worktree 失败" });
    } finally {
      setWtBusy(false);
    }
  };

  const handleBindSeatToWorktree = async (
    seatId: string,
    worktreePath: string | null
  ) => {
    if (isStandalone) {
      onNotify({ type: "info", message: "在线演示模式不支持绑定席位 Worktree" });
      return;
    }
    setWtBusy(true);
    try {
      const res = await fetch("/api/workspace/worktrees/bind", {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          sessionId: currentSessionId || undefined,
          seatId,
          worktreePath,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      onNotify({
        type: "success",
        message: worktreePath
          ? `已将席位隔离至 Worktree`
          : `已将席位切回主工作区`,
      });
      await loadWorktrees();
    } catch (err: any) {
      onNotify({ type: "error", message: err?.message || "绑定 Worktree 失败" });
    } finally {
      setWtBusy(false);
    }
  };

  const handleMergeWorktree = async (
    wt: GitWorktreeInfo,
    strategy: "merge" | "squash"
  ) => {
    if (isStandalone) {
      onNotify({ type: "info", message: "在线演示模式不支持合并 Worktree" });
      return;
    }
    const confirmed = await onRequestConfirm({
      title: strategy === "squash" ? "压缩合并 Worktree" : "合并 Worktree 回主分支",
      description: `确定将分支「${wt.branch || wt.path}」(${strategy}) 合并回主分支，并清理该 Worktree 吗？`,
      confirmText: "合并并清理",
      cancelText: "取消",
      tone: "default",
    });
    if (!confirmed) return;
    setWtBusy(true);
    try {
      const res = await fetch("/api/workspace/worktrees/merge", {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          sessionId: currentSessionId || undefined,
          worktreePath: wt.path,
          strategy,
          cleanup: true,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      if (activeWorktree === wt.path) {
        setActiveWorktree(null);
      }
      onNotify({
        type: "success",
        message: `已将 ${data.sourceBranch} 合并至 ${data.targetBranch}`,
      });
      await Promise.all([loadWorktrees(), onRefreshGitStatus()]);
    } catch (err: any) {
      onNotify({ type: "error", message: err?.message || "合并失败" });
    } finally {
      setWtBusy(false);
    }
  };

  const handleRemoveWorktree = async (wt: GitWorktreeInfo) => {
    if (isStandalone) {
      onNotify({ type: "info", message: "在线演示模式不支持删除 Worktree" });
      return;
    }
    const confirmed = await onRequestConfirm({
      title: "删除隔离 Worktree",
      description: `确定移除 Worktree「${wt.branch || wt.path}」吗？未提交的修改将被强制丢弃。`,
      confirmText: "移除 Worktree",
      cancelText: "取消",
      tone: "danger",
    });
    if (!confirmed) return;
    setWtBusy(true);
    try {
      const res = await fetch("/api/workspace/worktrees", {
        method: "DELETE",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          sessionId: currentSessionId || undefined,
          worktreePath: wt.path,
          force: true,
          deleteBranch: false,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      if (activeWorktree === wt.path) {
        setActiveWorktree(null);
      }
      onNotify({ type: "success", message: `已移除 Worktree ${wt.branch || ""}` });
      await loadWorktrees();
    } catch (err: any) {
      onNotify({ type: "error", message: err?.message || "移除失败" });
    } finally {
      setWtBusy(false);
    }
  };

  // Reset selected file if no longer present in changed files
  useEffect(() => {
    const files = effectiveGitStatus?.files ?? [];
    if (files.length === 0) {
      setSelectedFile("");
      setFileDiff(null);
      return;
    }
    if (!selectedFile || !files.some((f) => f.path === selectedFile)) {
      setSelectedFile(files[0]!.path);
    }
  }, [effectiveGitStatus, selectedFile]);

  const loadFileDiff = useCallback(
    async (filePath: string, scope: "all" | "unstaged" | "staged") => {
      if (!filePath) {
        setFileDiff(null);
        return;
      }
      if (isStandalone) {
        const demo = STANDALONE_DEMO_DIFFS[filePath];
        setFileDiff(demo ? { ...demo, scope } : null);
        setDiffError(null);
        return;
      }
      setDiffLoading(true);
      setDiffError(null);
      try {
        const qs = new URLSearchParams({
          path: filePath,
          scope,
          ...(activeWorktree ? { worktree: activeWorktree } : {}),
          ...(currentSessionId ? { session: currentSessionId } : {}),
        });
        const res = await fetch(`/api/workspace/git/diff?${qs.toString()}`, {
          headers: authHeaders(),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data?.error || `HTTP ${res.status}`);
        }
        setFileDiff(data as GitFileDiffResult);
      } catch (err: any) {
        setDiffError(err?.message || "加载文件差异失败");
        setFileDiff(null);
      } finally {
        setDiffLoading(false);
      }
    },
    [authHeaders, currentSessionId, isStandalone, activeWorktree]
  );

  useEffect(() => {
    if (activeTab !== "diff" || !selectedFile || !effectiveGitStatus?.isGitRepo) {
      return;
    }
    void loadFileDiff(selectedFile, diffScope);
  }, [activeTab, selectedFile, diffScope, effectiveGitStatus?.isGitRepo, loadFileDiff]);

  const handleStageAction = async (
    paths: string[],
    action: "stage" | "unstage"
  ) => {
    if (isStandalone) {
      onNotify({ type: "info", message: "当前为在线演示模式，切换至本地服务可执行 Git 暂存操作" });
      return;
    }
    setGitBusy(true);
    try {
      const res = await fetch("/api/workspace/git/stage", {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          sessionId: currentSessionId || undefined,
          ...(activeWorktree ? { worktree: activeWorktree } : {}),
          paths,
          action,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      await refreshActiveGitStatus();
      if (selectedFile) {
        await loadFileDiff(selectedFile, diffScope);
      }
    } catch (err: any) {
      onNotify({ type: "error", message: err?.message || "Git 操作失败" });
    } finally {
      setGitBusy(false);
    }
  };

  const handleDiscardFile = async (file: GitChangedFile) => {
    if (isStandalone) {
      onNotify({ type: "info", message: "在线演示模式不支持丢弃文件变更" });
      return;
    }
    const isUntracked = file.status === "untracked";
    const confirmed = await onRequestConfirm({
      title: isUntracked ? "删除未跟踪文件" : "还原工作区修改",
      description: isUntracked
        ? `确定永久删除未跟踪文件「${file.path}」吗？此操作不可撤销。`
        : `确定丢弃「${file.path}」上的未提交修改吗？此操作将恢复到 HEAD 版本。`,
      confirmText: isUntracked ? "删除文件" : "确认丢弃",
      cancelText: "取消",
      tone: "danger",
    });
    if (!confirmed) return;

    setGitBusy(true);
    try {
      const res = await fetch("/api/workspace/git/discard", {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          sessionId: currentSessionId || undefined,
          ...(activeWorktree ? { worktree: activeWorktree } : {}),
          paths: [file.path],
          includeUntracked: isUntracked,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      onNotify({ type: "success", message: `已还原 ${file.path}` });
      await refreshActiveGitStatus();
    } catch (err: any) {
      onNotify({ type: "error", message: err?.message || "还原失败" });
    } finally {
      setGitBusy(false);
    }
  };

  const handleCommit = async (stageAll: boolean) => {
    if (isStandalone) {
      onNotify({ type: "info", message: "在线演示模式不支持执行 Git Commit" });
      return;
    }
    const msg = commitMessage.trim();
    if (!msg) {
      onNotify({ type: "warning", message: "请先输入 Commit Message" });
      return;
    }
    setGitBusy(true);
    try {
      const res = await fetch("/api/workspace/git/commit", {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          sessionId: currentSessionId || undefined,
          ...(activeWorktree ? { worktree: activeWorktree } : {}),
          message: msg,
          stageAll,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setCommitMessage("");
      setShowCommitBox(false);
      onNotify({
        type: "success",
        message: `提交成功 (${String(data.commitSha || "").slice(0, 7)})`,
      });
      await refreshActiveGitStatus();
    } catch (err: any) {
      onNotify({ type: "error", message: err?.message || "提交失败" });
    } finally {
      setGitBusy(false);
    }
  };

  const handleToggleGitLog = async () => {
    const next = !showGitLog;
    setShowGitLog(next);
    if (!next) return;
    if (isStandalone) {
      setGitCommits([
        {
          sha: "8a4f21c000000000",
          shortSha: "8a4f21c",
          author: "Developer",
          relativeDate: "12 minutes ago",
          subject: "feat: add citation verifier pipeline",
        },
        {
          sha: "3b91e04000000000",
          shortSha: "3b91e04",
          author: "Codex Worker",
          relativeDate: "2 hours ago",
          subject: "chore: scaffold studyhack baseline tests",
        },
      ]);
      return;
    }
    try {
      const qs = new URLSearchParams({
        limit: "15",
        ...(activeWorktree ? { worktree: activeWorktree } : {}),
        ...(currentSessionId ? { session: currentSessionId } : {}),
      });
      const res = await fetch(`/api/workspace/git/log?${qs.toString()}`, {
        headers: authHeaders(),
      });
      if (res.ok) {
        const data = await res.json();
        setGitCommits(Array.isArray(data.commits) ? data.commits : []);
      }
    } catch {}
  };

  const handleAiDraftCommit = () => {
    const files = effectiveGitStatus?.files ?? [];
    if (files.length === 0) return;
    const summaryList = files
      .slice(0, 12)
      .map((f) => `- ${f.status}: ${f.path} (+${f.additions}/-${f.deletions})`)
      .join("\n");
    const target = resolveMentionTarget();
    const prefix = target.mentionText ? `${target.mentionText} ` : "";
    onSendMessage(
      `${prefix}请基于当前工作区变更帮我起草一条符合 Conventional Commits 规范的简洁 Commit Message（中文或英文均可，给出标题和简短要点即可）：\n${summaryList}`,
      undefined,
      target.mentions
    );
    onNotify({ type: "info", message: "已请求 Agent 起草 Commit Message" });
  };

  const handleSaveComment = () => {
    if (!activeCommentAnchor) return;
    const text = draftCommentText.trim();
    if (!text) return;
    const item: DiffReviewComment = {
      id: `rc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      path: activeCommentAnchor.path,
      line: activeCommentAnchor.line,
      side: activeCommentAnchor.side,
      lineContent: activeCommentAnchor.lineContent,
      comment: text,
      createdAt: Date.now(),
    };
    setReviewComments((prev) => [...prev, item]);
    setDraftCommentText("");
    setActiveCommentAnchor(null);
  };

  const handleSendReviewToAgent = () => {
    if (reviewComments.length === 0) return;
    const target = resolveMentionTarget();
    const payload = formatReviewCommentsForAgent(reviewComments, target.mentionText);
    onSendMessage(payload, undefined, target.mentions);
    setReviewComments([]);
    onNotify({
      type: "success",
      message: `已将 ${reviewComments.length} 条行级审查意见发送给 Agent`,
    });
  };

  const handleInsertReviewDraft = () => {
    if (reviewComments.length === 0) return;
    const target = resolveMentionTarget();
    const payload = formatReviewCommentsForAgent(reviewComments, target.mentionText);
    onInsertDraft(payload, false);
    onNotify({ type: "info", message: "已将审查意见填入底部输入框" });
  };

  // ---------------- Tab 2: File Explorer state ----------------
  const [fileQuery, setFileQuery] = useState("");
  const [treeEntriesByDir, setTreeEntriesByDir] = useState<
    Record<string, WorkspaceFileEntry[]>
  >({});
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(new Set([""]));
  const [searchResults, setSearchResults] = useState<WorkspaceFileEntry[] | null>(
    null
  );
  const [activeFileRead, setActiveFileRead] =
    useState<WorkspaceFileReadResult | null>(null);
  const [fileLoading, setFileLoading] = useState(false);
  const [lineSelection, setLineSelection] = useState<{
    start: number;
    end: number;
  } | null>(null);

  const loadDirectory = useCallback(
    async (dir: string) => {
      if (isStandalone) {
        setTreeEntriesByDir((prev) => ({
          ...prev,
          [dir]: STANDALONE_DEMO_FILES[dir] ?? [],
        }));
        return;
      }
      try {
        const qs = new URLSearchParams({
          ...(dir ? { dir } : {}),
          ...(activeWorktree ? { worktree: activeWorktree } : {}),
          ...(currentSessionId ? { session: currentSessionId } : {}),
        });
        const res = await fetch(`/api/workspace/files/tree?${qs.toString()}`, {
          headers: authHeaders(),
        });
        if (!res.ok) return;
        const data = await res.json();
        setTreeEntriesByDir((prev) => ({
          ...prev,
          [dir]: Array.isArray(data.entries) ? data.entries : [],
        }));
      } catch {}
    },
    [authHeaders, currentSessionId, isStandalone, activeWorktree]
  );

  useEffect(() => {
    if (activeTab !== "files") return;
    setTreeEntriesByDir({});
    setExpandedDirs(new Set([""]));
    void loadDirectory("");
  }, [activeTab, currentWorkspace, currentSessionId, activeWorktree, loadDirectory]);

  useEffect(() => {
    if (activeTab !== "files") return;
    const q = fileQuery.trim();
    if (!q) {
      setSearchResults(null);
      return;
    }
    if (isStandalone) {
      const allDemo = Object.values(STANDALONE_DEMO_FILES).flat();
      setSearchResults(
        allDemo.filter((e) => e.path.toLowerCase().includes(q.toLowerCase()))
      );
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const qs = new URLSearchParams({
          q,
          ...(activeWorktree ? { worktree: activeWorktree } : {}),
          ...(currentSessionId ? { session: currentSessionId } : {}),
        });
        const res = await fetch(`/api/workspace/files/tree?${qs.toString()}`, {
          headers: authHeaders(),
        });
        if (res.ok) {
          const data = await res.json();
          setSearchResults(Array.isArray(data.entries) ? data.entries : []);
        }
      } catch {}
    }, 180);
    return () => clearTimeout(timer);
  }, [activeTab, fileQuery, authHeaders, currentSessionId, isStandalone, activeWorktree]);

  const handleOpenFile = async (relPath: string) => {
    setLineSelection(null);
    if (isStandalone) {
      const demo = STANDALONE_DEMO_FILE_CONTENTS[relPath];
      setActiveFileRead(demo ?? null);
      return;
    }
    setFileLoading(true);
    try {
      const qs = new URLSearchParams({
        path: relPath,
        ...(activeWorktree ? { worktree: activeWorktree } : {}),
        ...(currentSessionId ? { session: currentSessionId } : {}),
      });
      const res = await fetch(`/api/workspace/files/read?${qs.toString()}`, {
        headers: authHeaders(),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      setActiveFileRead(data as WorkspaceFileReadResult);
    } catch (err: any) {
      onNotify({ type: "error", message: err?.message || "读取文件失败" });
    } finally {
      setFileLoading(false);
    }
  };

  const handleToggleDir = (dirPath: string) => {
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(dirPath)) {
        next.delete(dirPath);
      } else {
        next.add(dirPath);
        if (!treeEntriesByDir[dirPath]) {
          void loadDirectory(dirPath);
        }
      }
      return next;
    });
  };

  const handleInjectFileReference = () => {
    if (!activeFileRead) return;
    let snippet: string | undefined;
    if (lineSelection && !activeFileRead.isBinary) {
      const lines = activeFileRead.content.split(/\r?\n/);
      const s = Math.max(1, Math.min(lineSelection.start, lineSelection.end));
      const e = Math.min(
        lines.length,
        Math.max(lineSelection.start, lineSelection.end)
      );
      snippet = lines.slice(s - 1, e).join("\n");
    }
    const refText = formatFileReferenceForAgent(
      activeFileRead.path,
      lineSelection?.start,
      lineSelection?.end,
      snippet
    );
    onInsertDraft(refText, true);
    onNotify({ type: "info", message: `已引用 ${activeFileRead.path} 到对话输入框` });
  };

  // ---------------- Tab 3: Quick Command Runner state ----------------
  const [scripts, setScripts] = useState<WorkspaceScriptPreset[]>([]);
  const [commandInput, setCommandInput] = useState("");
  const [runningCmd, setRunningCmd] = useState(false);
  const [execResult, setExecResult] = useState<WorkspaceExecResult | null>(null);
  const [cmdHistory, setCmdHistory] = useState<string[]>([]);

  useEffect(() => {
    if (activeTab !== "run") return;
    if (isStandalone) {
      setScripts(STANDALONE_DEMO_SCRIPTS);
      return;
    }
    (async () => {
      try {
        const qs = new URLSearchParams({
          ...(activeWorktree ? { worktree: activeWorktree } : {}),
          ...(currentSessionId ? { session: currentSessionId } : {}),
        });
        const res = await fetch(`/api/workspace/scripts?${qs.toString()}`, {
          headers: authHeaders(),
        });
        if (res.ok) {
          const data = await res.json();
          setScripts(Array.isArray(data.scripts) ? data.scripts : []);
        }
      } catch {}
    })();
  }, [activeTab, currentWorkspace, currentSessionId, activeWorktree, authHeaders, isStandalone]);

  const handleRunCommand = async (cmdOverride?: string) => {
    const cmd = (cmdOverride ?? commandInput).trim();
    if (!cmd || runningCmd) return;
    if (cmdOverride) setCommandInput(cmd);

    if (isStandalone) {
      setExecResult({
        ok: false,
        command: cmd,
        exitCode: 1,
        signal: null,
        timedOut: false,
        durationMs: 12,
        stdout: "",
        stderr:
          "当前处于浏览器在线沙箱模式（无本地后端），无法执行宿主机 Shell 命令。\n如需运行真实命令与测试，请在本地执行 npm start 或启动桌面端。",
        truncated: false,
      });
      return;
    }

    setRunningCmd(true);
    setCmdHistory((prev) => [cmd, ...prev.filter((c) => c !== cmd)].slice(0, 8));
    try {
      const res = await fetch("/api/workspace/exec", {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          sessionId: currentSessionId || undefined,
          ...(activeWorktree ? { worktree: activeWorktree } : {}),
          command: cmd,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      setExecResult(data as WorkspaceExecResult);
      // Command might have mutated files or git state
      void refreshActiveGitStatus();
    } catch (err: any) {
      onNotify({ type: "error", message: err?.message || "命令执行失败" });
    } finally {
      setRunningCmd(false);
    }
  };

  const handleSendExecFailureToAgent = () => {
    if (!execResult) return;
    const target = resolveMentionTarget();
    const prompt = formatCommandFailureForAgent(execResult, target.mentionText);
    onSendMessage(prompt, undefined, target.mentions);
    onNotify({ type: "success", message: "已将命令输出发送给 Agent 排查" });
  };

  // ---------------- Render helpers ----------------
  const changedCount = effectiveGitStatus?.files.length ?? 0;

  const renderTargetAgentSelect = () => (
    <select
      aria-label="选择目标 Agent"
      value={targetSeatId}
      onChange={(e) => setTargetSeatId(e.target.value)}
      className="px-2 py-1 rounded-md border text-[11px] font-mono outline-none cursor-pointer max-w-[140px]"
      style={{
        background: "var(--a2-surface)",
        borderColor: "var(--a2-border-strong)",
        color: "var(--a2-text)",
      }}
    >
      <option value="__lead__">@Lead (默认主控)</option>
      {activeSeats.map((s) => (
        <option key={s.seatId} value={s.seatId}>
          @{getSeatDisplayName(s)}
        </option>
      ))}
      {activeSeats.length > 1 && <option value="__all__">@all (全员)</option>}
    </select>
  );

  const renderCommentAnchorBox = (
    path: string,
    line: number,
    side: "new" | "old"
  ) => {
    const existing = reviewComments.filter(
      (c) => c.path === path && c.line === line && c.side === side
    );
    const isComposing =
      activeCommentAnchor &&
      activeCommentAnchor.path === path &&
      activeCommentAnchor.line === line &&
      activeCommentAnchor.side === side;

    if (existing.length === 0 && !isComposing) return null;

    return (
      <div
        className="px-3 py-2 border-y flex flex-col gap-2"
        style={{
          background: "var(--a2-surface-raised)",
          borderColor: "var(--a2-border-strong)",
        }}
      >
        {existing.map((c) => (
          <div
            key={c.id}
            className="flex items-start justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-xs"
            style={{
              background: "var(--a2-surface)",
              borderColor: "var(--a2-accent)",
              color: "var(--a2-text)",
            }}
          >
            <div className="min-w-0 flex-1">
              <span
                className="text-[10px] font-mono mr-2 px-1.5 py-0.5 rounded"
                style={{
                  background: "var(--a2-accent-soft)",
                  color: "var(--a2-accent)",
                }}
              >
                L{c.line}
              </span>
              <span className="whitespace-pre-wrap break-words">{c.comment}</span>
            </div>
            <button
              type="button"
              onClick={() =>
                setReviewComments((prev) => prev.filter((x) => x.id !== c.id))
              }
              className="p-0.5 rounded opacity-70 hover:opacity-100 cursor-pointer shrink-0"
              style={{ color: "var(--a2-danger)" }}
              title="删除此条批注"
            >
              <Icon icon={Trash2} size={12} />
            </button>
          </div>
        ))}

        {isComposing && (
          <div
            className="rounded-lg border p-2 flex flex-col gap-1.5"
            style={{
              background: "var(--a2-surface)",
              borderColor: "var(--a2-accent)",
            }}
          >
            <div
              className="text-[10px] font-mono flex items-center justify-between"
              style={{ color: "var(--a2-text-muted)" }}
            >
              <span>
                批注 {activeCommentAnchor.path}:L{activeCommentAnchor.line} (
                {activeCommentAnchor.side === "old" ? "旧行" : "新行"})
              </span>
            </div>
            <textarea
              autoFocus
              rows={2}
              value={draftCommentText}
              onChange={(e) => setDraftCommentText(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  handleSaveComment();
                } else if (e.key === "Escape") {
                  setActiveCommentAnchor(null);
                }
              }}
              placeholder="写下你的代码审查意见（⌘/Ctrl + Enter 添加到待发队列）..."
              className="w-full rounded-md border px-2 py-1.5 text-xs outline-none resize-none"
              style={{
                background: "var(--a2-bg)",
                borderColor: "var(--a2-border-strong)",
                color: "var(--a2-text)",
              }}
            />
            <div className="flex items-center justify-end gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setActiveCommentAnchor(null);
                  setDraftCommentText("");
                }}
                className="px-2 py-1 rounded-md text-[11px] border cursor-pointer"
                style={{
                  borderColor: "var(--a2-border-strong)",
                  color: "var(--a2-text-secondary)",
                }}
              >
                取消
              </button>
              <button
                type="button"
                onClick={handleSaveComment}
                disabled={!draftCommentText.trim()}
                className="px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer disabled:opacity-40"
                style={{
                  background: "var(--a2-accent)",
                  color: "var(--a2-bg)",
                }}
              >
                添加批注
              </button>
            </div>
          </div>
        )}
      </div>
    );
  };

  const renderUnifiedLine = (line: DiffLine, idx: number, filePath: string) => {
    const isAdd = line.type === "add";
    const isDel = line.type === "del";
    const isMeta = line.type === "meta";
    const targetLine = isDel ? line.oldLine : line.newLine ?? line.oldLine;
    const targetSide: "new" | "old" = isDel ? "old" : "new";

    const bg = isAdd
      ? "var(--a2-emerald-soft)"
      : isDel
        ? "var(--a2-danger-soft)"
        : "transparent";
    const marker = isAdd ? "+" : isDel ? "-" : isMeta ? "\\" : " ";
    const markerColor = isAdd
      ? "var(--a2-emerald)"
      : isDel
        ? "var(--a2-danger)"
        : "var(--a2-text-muted)";

    return (
      <React.Fragment key={`${idx}_${line.oldLine ?? "n"}_${line.newLine ?? "n"}`}>
        <div
          className="group flex items-stretch font-mono text-[11.5px] leading-[19px] hover:brightness-110"
          style={{ background: bg }}
        >
          <span
            className="w-10 shrink-0 px-1.5 text-right select-none opacity-60 tabular-nums border-r"
            style={{
              borderColor: "var(--a2-border)",
              color: "var(--a2-text-muted)",
            }}
          >
            {line.oldLine ?? ""}
          </span>
          <span
            className="w-10 shrink-0 px-1.5 text-right select-none opacity-60 tabular-nums border-r"
            style={{
              borderColor: "var(--a2-border)",
              color: "var(--a2-text-muted)",
            }}
          >
            {line.newLine ?? ""}
          </span>
          <span className="w-6 shrink-0 flex items-center justify-center select-none">
            {targetLine !== null && !isMeta ? (
              <button
                type="button"
                onClick={() => {
                  setActiveCommentAnchor({
                    path: filePath,
                    line: targetLine,
                    side: targetSide,
                    lineContent: line.content,
                  });
                  setDraftCommentText("");
                }}
                className="opacity-0 group-hover:opacity-100 focus:opacity-100 w-4 h-4 rounded flex items-center justify-center cursor-pointer transition-opacity"
                style={{
                  background: "var(--a2-accent)",
                  color: "var(--a2-bg)",
                }}
                title={`对第 ${targetLine} 行添加审查批注`}
              >
                <Icon icon={Plus} size={10} />
              </button>
            ) : null}
          </span>
          <span
            className="w-4 shrink-0 text-center select-none font-bold"
            style={{ color: markerColor }}
          >
            {marker}
          </span>
          <span
            className="flex-1 min-w-0 pr-3 whitespace-pre overflow-x-auto"
            style={{
              color: isMeta ? "var(--a2-text-muted)" : "var(--a2-text)",
            }}
          >
            {line.content}
          </span>
        </div>
        {targetLine !== null &&
          !isMeta &&
          renderCommentAnchorBox(filePath, targetLine, targetSide)}
      </React.Fragment>
    );
  };

  const renderSplitCell = (
    line: DiffLine | null,
    side: "old" | "new",
    filePath: string
  ) => {
    if (!line) {
      return (
        <div
          className="flex-1 min-w-0 font-mono text-[11px] leading-[19px]"
          style={{ background: "var(--a2-surface-subtle)" }}
        />
      );
    }
    const isAdd = line.type === "add";
    const isDel = line.type === "del";
    const bg = isAdd
      ? "var(--a2-emerald-soft)"
      : isDel
        ? "var(--a2-danger-soft)"
        : "transparent";
    const lineNo = side === "old" ? line.oldLine : line.newLine;

    return (
      <div
        className="group flex-1 min-w-0 flex items-stretch font-mono text-[11px] leading-[19px]"
        style={{ background: bg }}
      >
        <span
          className="w-9 shrink-0 px-1 text-right select-none opacity-60 tabular-nums border-r"
          style={{
            borderColor: "var(--a2-border)",
            color: "var(--a2-text-muted)",
          }}
        >
          {lineNo ?? ""}
        </span>
        {lineNo !== null && line.type !== "meta" && (
          <button
            type="button"
            onClick={() => {
              setActiveCommentAnchor({
                path: filePath,
                line: lineNo,
                side,
                lineContent: line.content,
              });
              setDraftCommentText("");
            }}
            className="opacity-0 group-hover:opacity-100 w-4 shrink-0 flex items-center justify-center cursor-pointer"
            style={{ color: "var(--a2-accent)" }}
            title={`批注 ${side === "old" ? "旧" : "新"}行 ${lineNo}`}
          >
            <Icon icon={Plus} size={10} />
          </button>
        )}
        <span className="flex-1 min-w-0 px-1.5 whitespace-pre overflow-x-auto">
          {line.content}
        </span>
      </div>
    );
  };

  const renderDirectoryTree = (dirPath: string, depth: number) => {
    const entries = treeEntriesByDir[dirPath] ?? [];
    return entries.map((ent) => {
      const isDir = ent.kind === "dir";
      const isOpen = isDir && expandedDirs.has(ent.path);
      const isSelected = !isDir && activeFileRead?.path === ent.path;

      return (
        <React.Fragment key={ent.path}>
          <button
            type="button"
            onClick={() =>
              isDir ? handleToggleDir(ent.path) : void handleOpenFile(ent.path)
            }
            className="w-full text-left flex items-center gap-1.5 py-1 pr-2 text-xs font-mono rounded-md cursor-pointer transition-colors"
            style={{
              paddingLeft: `${8 + depth * 14}px`,
              background: isSelected ? "var(--a2-accent-soft)" : "transparent",
              color: isSelected ? "var(--a2-accent)" : "var(--a2-text)",
            }}
          >
            {isDir ? (
              <>
                <Icon
                  icon={isOpen ? ChevronDown : ChevronRight}
                  size={12}
                  className="shrink-0 opacity-60"
                />
                <Icon
                  icon={isOpen ? FolderOpen : Folder}
                  size={13}
                  className="shrink-0 text-[var(--a2-amber)]"
                />
              </>
            ) : (
              <>
                <span className="w-3 shrink-0" />
                <Icon
                  icon={FileCode2}
                  size={13}
                  className="shrink-0 text-[var(--a2-accent)]"
                />
              </>
            )}
            <span className="truncate">{ent.name}</span>
          </button>
          {isDir && isOpen && renderDirectoryTree(ent.path, depth + 1)}
        </React.Fragment>
      );
    });
  };

  return (
    <div
      data-testid="dev-workbench"
      className="h-full w-full flex flex-col overflow-hidden"
      style={{
        background: "var(--a2-bg-alt)",
        color: "var(--a2-text)",
      }}
    >
      {/* Top Workbench Header */}
      <div
        className="px-3 py-2 border-b flex items-center justify-between gap-2 shrink-0"
        style={{
          borderColor: "var(--a2-border)",
          background: "var(--a2-surface)",
        }}
      >
        <div className="flex items-center gap-1 flex-wrap">
          {headerDragProps && (
            <span
              {...headerDragProps}
              data-testid="drag-handle-dev"
              className="hidden md:inline-flex items-center justify-center p-1 -ml-1 rounded cursor-grab active:cursor-grabbing opacity-60 hover:opacity-100 hover:bg-[var(--a2-hover-bg)]"
              style={{ color: "var(--a2-text-muted)" }}
              title="拖动可调整「开发者工作台 / 差异审查」窗口位置（侧边框可拖动调宽）"
            >
              <Icon icon={GripVertical} size={13} />
            </span>
          )}
          <button
            type="button"
            data-testid="dev-tab-diff"
            onClick={() => onTabChange("diff")}
            className="px-2 py-1 rounded-lg text-xs font-medium flex items-center gap-1 cursor-pointer transition-colors"
            style={{
              background:
                activeTab === "diff" ? "var(--a2-accent-soft)" : "transparent",
              color:
                activeTab === "diff"
                  ? "var(--a2-accent)"
                  : "var(--a2-text-secondary)",
            }}
          >
            <Icon icon={FileDiff} size={13} />
            <span>差异审查</span>
            {changedCount > 0 && (
              <span
                className="px-1.5 py-0.2 rounded-full text-[10px] font-mono tabular-nums"
                style={{
                  background: "var(--a2-amber-soft)",
                  color: "var(--a2-amber)",
                }}
              >
                {changedCount}
              </span>
            )}
          </button>

          <button
            type="button"
            data-testid="dev-tab-worktrees"
            onClick={() => onTabChange("worktrees")}
            className="px-2 py-1 rounded-lg text-xs font-medium flex items-center gap-1 cursor-pointer transition-colors"
            style={{
              background:
                activeTab === "worktrees" ? "var(--a2-accent-soft)" : "transparent",
              color:
                activeTab === "worktrees"
                  ? "var(--a2-accent)"
                  : "var(--a2-text-secondary)",
            }}
          >
            <Icon icon={GitBranch} size={13} />
            <span>Worktree</span>
          </button>

          <button
            type="button"
            data-testid="dev-tab-files"
            onClick={() => onTabChange("files")}
            className="px-2 py-1 rounded-lg text-xs font-medium flex items-center gap-1 cursor-pointer transition-colors"
            style={{
              background:
                activeTab === "files" ? "var(--a2-accent-soft)" : "transparent",
              color:
                activeTab === "files"
                  ? "var(--a2-accent)"
                  : "var(--a2-text-secondary)",
            }}
          >
            <Icon icon={Folder} size={13} />
            <span>文件</span>
          </button>

          <button
            type="button"
            data-testid="dev-tab-terminal"
            onClick={() => onTabChange("terminal")}
            className="px-2 py-1 rounded-lg text-xs font-medium flex items-center gap-1 cursor-pointer transition-colors"
            style={{
              background:
                activeTab === "terminal" ? "var(--a2-accent-soft)" : "transparent",
              color:
                activeTab === "terminal"
                  ? "var(--a2-accent)"
                  : "var(--a2-text-secondary)",
            }}
          >
            <Icon icon={Terminal} size={13} />
            <span>终端</span>
          </button>

          <button
            type="button"
            data-testid="dev-tab-run"
            onClick={() => onTabChange("run")}
            className="px-2 py-1 rounded-lg text-xs font-medium flex items-center gap-1 cursor-pointer transition-colors"
            style={{
              background:
                activeTab === "run" ? "var(--a2-accent-soft)" : "transparent",
              color:
                activeTab === "run"
                  ? "var(--a2-accent)"
                  : "var(--a2-text-secondary)",
            }}
          >
            <Icon icon={Play} size={13} />
            <span>命令</span>
          </button>

          <button
            type="button"
            data-testid="dev-tab-logs"
            onClick={() => onTabChange("logs")}
            className="px-2 py-1 rounded-lg text-xs font-medium flex items-center gap-1 cursor-pointer transition-colors"
            style={{
              background:
                activeTab === "logs" ? "var(--a2-accent-soft)" : "transparent",
              color:
                activeTab === "logs"
                  ? "var(--a2-accent)"
                  : "var(--a2-text-secondary)",
            }}
          >
            <Icon icon={ScrollText} size={13} />
            <span>日志</span>
          </button>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {effectiveGitStatus?.isGitRepo && effectiveGitStatus.branch && (
            <span
              className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-mono max-w-[130px]"
              style={{
                background: "var(--a2-bg)",
                borderColor: "var(--a2-border-strong)",
                color: "var(--a2-text-secondary)",
              }}
              title={`分支: ${effectiveGitStatus.branch}\n工作区: ${maskHomePath(effectiveWorkspacePath)}`}
            >
              <Icon icon={GitBranch} size={10} />
              <span className="truncate">{effectiveGitStatus.branch}</span>
            </span>
          )}

          <button
            type="button"
            onClick={() => {
              void refreshActiveGitStatus();
              if (activeTab === "diff" && selectedFile) {
                void loadFileDiff(selectedFile, diffScope);
              } else if (activeTab === "files") {
                void loadDirectory("");
              } else if (activeTab === "worktrees") {
                void loadWorktrees();
              }
            }}
            className="p-1.5 rounded-lg border cursor-pointer"
            style={{
              borderColor: "var(--a2-border)",
              color: "var(--a2-text-secondary)",
            }}
            title="刷新工作区状态"
          >
            <Icon icon={RefreshCw} size={12} />
          </button>

          <button
            type="button"
            onClick={onToggleExpand}
            className="hidden md:inline-flex p-1.5 rounded-lg border cursor-pointer"
            style={{
              borderColor: "var(--a2-border)",
              color: "var(--a2-text-secondary)",
            }}
            title={expanded ? "还原工作台宽度" : "加宽工作台"}
          >
            <Icon icon={expanded ? Minimize2 : Maximize2} size={12} />
          </button>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg border cursor-pointer"
            style={{
              borderColor: "var(--a2-border)",
              color: "var(--a2-text-secondary)",
            }}
            title="关闭开发者工作台"
          >
            <Icon icon={X} size={12} />
          </button>
        </div>
      </div>

      {activeWorktree && (
        <div
          className="px-3 py-1 border-b flex items-center justify-between gap-2 text-[11px] font-mono shrink-0"
          style={{
            background: "var(--a2-amber-soft)",
            borderColor: "var(--a2-amber)",
            color: "var(--a2-amber)",
          }}
        >
          <span className="truncate">
            正在查看隔离 Worktree：{maskHomePath(activeWorktree)}
          </span>
          <button
            type="button"
            onClick={() => setActiveWorktree(null)}
            className="px-2 py-0.5 rounded border text-[10px] shrink-0 cursor-pointer"
            style={{
              background: "var(--a2-surface)",
              borderColor: "var(--a2-border-strong)",
              color: "var(--a2-text)",
            }}
          >
            切回主工作区
          </button>
        </div>
      )}

      {/* TAB 1: GIT DIFF REVIEW */}
      {activeTab === "diff" && (
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {!effectiveGitStatus?.isGitRepo ? (
            <div className="flex-1 flex flex-col items-center justify-center p-6 text-center gap-3">
              <Icon
                icon={GitBranch}
                size={28}
                className="text-[var(--a2-text-muted)]"
              />
              <div className="text-xs font-medium">
                当前工作区未检测到 Git 仓库
              </div>
              <div
                className="text-[11px] font-mono max-w-xs break-all"
                style={{ color: "var(--a2-text-muted)" }}
              >
                {maskHomePath(currentWorkspace) || "未选择工作区"}
              </div>
              <div className="flex items-center gap-2 mt-1">
                <button
                  type="button"
                  onClick={() => onTabChange("files")}
                  className="px-3 py-1.5 rounded-lg border text-xs cursor-pointer"
                  style={{
                    background: "var(--a2-surface)",
                    borderColor: "var(--a2-border-strong)",
                  }}
                >
                  浏览工作区文件
                </button>
                <button
                  type="button"
                  onClick={() => onTabChange("run")}
                  className="px-3 py-1.5 rounded-lg border text-xs cursor-pointer"
                  style={{
                    background: "var(--a2-surface)",
                    borderColor: "var(--a2-border-strong)",
                  }}
                >
                  运行命令
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* Diff Toolbar */}
              <div
                className="px-3 py-1.5 border-b flex flex-wrap items-center justify-between gap-2 shrink-0"
                style={{ borderColor: "var(--a2-border)" }}
              >
                <div className="flex items-center gap-1">
                  {(
                    [
                      ["all", "全部变更"],
                      ["unstaged", "未暂存"],
                      ["staged", "已暂存"],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setDiffScope(id)}
                      className="px-2 py-0.5 rounded-md text-[11px] font-mono cursor-pointer border"
                      style={{
                        background:
                          diffScope === id
                            ? "var(--a2-accent-soft)"
                            : "transparent",
                        borderColor:
                          diffScope === id
                            ? "var(--a2-accent)"
                            : "var(--a2-border)",
                        color:
                          diffScope === id
                            ? "var(--a2-accent)"
                            : "var(--a2-text-secondary)",
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      setDiffLayout((v) => (v === "unified" ? "split" : "unified"))
                    }
                    className="px-2 py-0.5 rounded-md text-[11px] font-mono border flex items-center gap-1 cursor-pointer"
                    style={{
                      background: "var(--a2-surface)",
                      borderColor: "var(--a2-border-strong)",
                      color: "var(--a2-text-secondary)",
                    }}
                    title="切换统一/并排 Diff 视图"
                  >
                    <Icon
                      icon={diffLayout === "unified" ? Rows3 : Columns2}
                      size={11}
                    />
                    <span>{diffLayout === "unified" ? "统一" : "并排"}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleToggleGitLog()}
                    className="px-2 py-0.5 rounded-md text-[11px] font-mono border flex items-center gap-1 cursor-pointer"
                    style={{
                      background: showGitLog
                        ? "var(--a2-accent-soft)"
                        : "var(--a2-surface)",
                      borderColor: showGitLog
                        ? "var(--a2-accent)"
                        : "var(--a2-border-strong)",
                      color: showGitLog
                        ? "var(--a2-accent)"
                        : "var(--a2-text-secondary)",
                    }}
                  >
                    <Icon icon={History} size={11} />
                    <span>历史</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setShowCommitBox((v) => !v)}
                    disabled={changedCount === 0}
                    className="px-2 py-0.5 rounded-md text-[11px] font-mono border flex items-center gap-1 cursor-pointer disabled:opacity-40"
                    style={{
                      background: showCommitBox
                        ? "var(--a2-emerald-soft)"
                        : "var(--a2-surface)",
                      borderColor: showCommitBox
                        ? "var(--a2-emerald)"
                        : "var(--a2-border-strong)",
                      color: showCommitBox
                        ? "var(--a2-emerald)"
                        : "var(--a2-text-secondary)",
                    }}
                  >
                    <Icon icon={GitCommitHorizontal} size={11} />
                    <span>提交</span>
                  </button>
                </div>
              </div>

              {/* Recent Commits Drawer */}
              {showGitLog && (
                <div
                  className="px-3 py-2 border-b max-h-36 overflow-y-auto shrink-0"
                  style={{
                    background: "var(--a2-surface-subtle)",
                    borderColor: "var(--a2-border)",
                  }}
                >
                  <div
                    className="text-[10px] font-mono mb-1"
                    style={{ color: "var(--a2-text-muted)" }}
                  >
                    最近提交记录
                  </div>
                  {gitCommits.length === 0 ? (
                    <div
                      className="text-xs py-1"
                      style={{ color: "var(--a2-text-muted)" }}
                    >
                      暂无提交记录
                    </div>
                  ) : (
                    gitCommits.map((c) => (
                      <div
                        key={c.sha}
                        className="flex items-center gap-2 py-0.5 text-[11px] font-mono"
                      >
                        <span style={{ color: "var(--a2-accent)" }}>
                          {c.shortSha}
                        </span>
                        <span className="truncate flex-1">{c.subject}</span>
                        <span
                          className="shrink-0 text-[10px]"
                          style={{ color: "var(--a2-text-muted)" }}
                        >
                          {c.relativeDate}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              )}

              {/* Quick Commit Box */}
              {showCommitBox && (
                <div
                  className="px-3 py-2 border-b flex flex-col gap-1.5 shrink-0"
                  style={{
                    background: "var(--a2-surface-raised)",
                    borderColor: "var(--a2-border)",
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-mono">
                      快捷提交 ({effectiveGitStatus.stats.stagedCount} 已暂存 /{" "}
                      {changedCount} 变更)
                    </span>
                    <button
                      type="button"
                      onClick={handleAiDraftCommit}
                      className="px-2 py-0.5 rounded-md text-[11px] border flex items-center gap-1 cursor-pointer"
                      style={{
                        background: "var(--a2-accent-soft)",
                        borderColor: "var(--a2-accent)",
                        color: "var(--a2-accent)",
                      }}
                    >
                      <Icon icon={Sparkles} size={11} />
                      <span>AI 起草</span>
                    </button>
                  </div>
                  <input
                    type="text"
                    value={commitMessage}
                    onChange={(e) => setCommitMessage(e.target.value)}
                    placeholder="feat: describe your change..."
                    className="w-full rounded-md border px-2.5 py-1.5 text-xs font-mono outline-none"
                    style={{
                      background: "var(--a2-bg)",
                      borderColor: "var(--a2-border-strong)",
                      color: "var(--a2-text)",
                    }}
                  />
                  <div className="flex items-center justify-end gap-1.5">
                    <button
                      type="button"
                      disabled={
                        gitBusy || effectiveGitStatus.stats.stagedCount === 0
                      }
                      onClick={() => void handleCommit(false)}
                      className="px-2.5 py-1 rounded-md text-[11px] border cursor-pointer disabled:opacity-40"
                      style={{
                        background: "var(--a2-surface)",
                        borderColor: "var(--a2-border-strong)",
                      }}
                    >
                      仅提交已暂存
                    </button>
                    <button
                      type="button"
                      disabled={gitBusy || changedCount === 0}
                      onClick={() => void handleCommit(true)}
                      className="px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer disabled:opacity-40"
                      style={{
                        background: "var(--a2-emerald)",
                        color: "var(--a2-bg)",
                      }}
                    >
                      全部暂存并提交
                    </button>
                  </div>
                </div>
              )}

              {changedCount === 0 ? (
                <div className="flex-1 flex flex-col items-center justify-center p-6 text-center gap-2">
                  <Icon
                    icon={Check}
                    size={24}
                    className="text-[var(--a2-emerald)]"
                  />
                  <div className="text-xs font-medium">
                    工作区干净，暂无未提交代码变更
                  </div>
                  {effectiveGitStatus.headSubject && (
                    <div
                      className="text-[11px] font-mono max-w-sm truncate"
                      style={{ color: "var(--a2-text-muted)" }}
                    >
                      HEAD: {effectiveGitStatus.headSha?.slice(0, 7)}{" "}
                      {effectiveGitStatus.headSubject}
                    </div>
                  )}
                </div>
              ) : (
                <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
                  {/* Changed Files Strip (resizable height) */}
                  <div
                    className="overflow-y-auto px-2 py-1.5 flex flex-col gap-0.5 shrink-0"
                    style={{
                      height: `${effectiveDiffFilesHeight}px`,
                    }}
                  >
                    {effectiveGitStatus.files.map((f) => {
                      const badge = STATUS_BADGE[f.status];
                      const active = selectedFile === f.path;
                      return (
                        <div
                          key={f.path}
                          className="flex items-center gap-1.5 px-2 py-1 rounded-md text-xs font-mono"
                          style={{
                            background: active
                              ? "var(--a2-accent-soft)"
                              : "transparent",
                          }}
                        >
                          <span
                            className="w-4 h-4 rounded text-[10px] font-bold inline-flex items-center justify-center shrink-0"
                            style={{
                              background: badge.bg,
                              color: badge.color,
                            }}
                            title={badge.label}
                          >
                            {badge.code}
                          </span>
                          <button
                            type="button"
                            onClick={() => setSelectedFile(f.path)}
                            className="flex-1 min-w-0 text-left truncate cursor-pointer"
                            style={{
                              color: active
                                ? "var(--a2-accent)"
                                : "var(--a2-text)",
                            }}
                            title={f.path}
                          >
                            {f.oldPath ? `${f.oldPath} → ${f.path}` : f.path}
                          </button>

                          {f.staged && (
                            <span
                              className="px-1 rounded text-[9px] shrink-0"
                              style={{
                                background: "var(--a2-emerald-soft)",
                                color: "var(--a2-emerald)",
                              }}
                            >
                              S
                            </span>
                          )}

                          <span className="text-[10px] shrink-0 tabular-nums">
                            {f.additions > 0 && (
                              <span style={{ color: "var(--a2-emerald)" }}>
                                +{f.additions}
                              </span>
                            )}
                            {f.deletions > 0 && (
                              <span
                                className="ml-1"
                                style={{ color: "var(--a2-danger)" }}
                              >
                                -{f.deletions}
                              </span>
                            )}
                          </span>

                          <div className="flex items-center gap-0.5 shrink-0">
                            {f.unstaged && (
                              <button
                                type="button"
                                disabled={gitBusy}
                                onClick={() =>
                                  void handleStageAction([f.path], "stage")
                                }
                                className="p-0.5 rounded hover:bg-[var(--a2-hover-bg)] cursor-pointer"
                                title="暂存 (git add)"
                              >
                                <Icon icon={Plus} size={11} />
                              </button>
                            )}
                            {f.staged && (
                              <button
                                type="button"
                                disabled={gitBusy}
                                onClick={() =>
                                  void handleStageAction([f.path], "unstage")
                                }
                                className="p-0.5 rounded hover:bg-[var(--a2-hover-bg)] cursor-pointer"
                                title="取消暂存"
                              >
                                <Icon icon={Minus} size={11} />
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={gitBusy}
                              onClick={() => void handleDiscardFile(f)}
                              className="p-0.5 rounded hover:bg-[var(--a2-hover-bg)] cursor-pointer"
                              style={{ color: "var(--a2-danger)" }}
                              title="丢弃变更"
                            >
                              <Icon icon={RotateCcw} size={11} />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  <SplitResizeHandle
                    orientation="horizontal"
                    testId="resize-handle-diff-files"
                    onDelta={handleDiffFilesDelta}
                    onReset={handleDiffFilesReset}
                    title="上下拖动调整变更文件列表高度（双击还原默认）"
                  />

                  {/* Diff Viewer Canvas */}
                  <div
                    className="flex-1 min-h-0 overflow-auto"
                    style={{ background: "var(--a2-code-bg)" }}
                  >
                    {diffLoading ? (
                      <div
                        className="p-4 text-xs font-mono"
                        style={{ color: "var(--a2-text-muted)" }}
                      >
                        正在加载 {selectedFile} 的代码差异…
                      </div>
                    ) : diffError ? (
                      <div
                        className="p-4 text-xs font-mono"
                        style={{ color: "var(--a2-danger)" }}
                      >
                        {diffError}
                      </div>
                    ) : !fileDiff ? (
                      <div
                        className="p-4 text-xs font-mono"
                        style={{ color: "var(--a2-text-muted)" }}
                      >
                        请在上方选择一个变更文件查看差异，悬浮代码行点击「+」可添加行级审查批注。
                      </div>
                    ) : fileDiff.isBinary ? (
                      <div
                        className="p-4 text-xs font-mono"
                        style={{ color: "var(--a2-text-muted)" }}
                      >
                        二进制文件暂不支持文本 Diff 预览：{fileDiff.path}
                      </div>
                    ) : fileDiff.hunks.length === 0 ? (
                      <div
                        className="p-4 text-xs font-mono"
                        style={{ color: "var(--a2-text-muted)" }}
                      >
                        当前筛选条件（{diffScope}）下该文件无文本差异。
                      </div>
                    ) : (
                      <div className="py-1">
                        {fileDiff.truncated && (
                          <div
                            className="mx-3 my-1 px-2.5 py-1 rounded text-[11px] font-mono"
                            style={{
                              background: "var(--a2-amber-soft)",
                              color: "var(--a2-amber)",
                            }}
                          >
                            Diff 内容较大，已截断至前 300KB。
                          </div>
                        )}
                        {fileDiff.hunks.map((hunk, hIdx) => (
                          <div key={`${hIdx}_${hunk.header}`} className="mb-2">
                            <div
                              className="px-3 py-1 font-mono text-[11px] border-y select-none"
                              style={{
                                background: "var(--a2-accent-soft)",
                                borderColor: "var(--a2-border)",
                                color: "var(--a2-accent)",
                              }}
                            >
                              {hunk.header}
                            </div>
                            {diffLayout === "unified" ? (
                              hunk.lines.map((line, lIdx) =>
                                renderUnifiedLine(line, lIdx, fileDiff.path)
                              )
                            ) : (
                              <div>
                                {buildSplitDiffRows(hunk).map((row, rIdx) => {
                                  const anchorLine =
                                    row.right?.newLine ?? row.left?.oldLine;
                                  const anchorSide: "new" | "old" = row.right
                                    ? "new"
                                    : "old";
                                  return (
                                    <React.Fragment key={rIdx}>
                                      <div
                                        className="flex border-b"
                                        style={{ borderColor: "var(--a2-border)" }}
                                      >
                                        <div
                                          className="w-1/2 min-w-0 flex border-r"
                                          style={{
                                            borderColor: "var(--a2-border-strong)",
                                          }}
                                        >
                                          {renderSplitCell(
                                            row.left,
                                            "old",
                                            fileDiff.path
                                          )}
                                        </div>
                                        <div className="w-1/2 min-w-0 flex">
                                          {renderSplitCell(
                                            row.right,
                                            "new",
                                            fileDiff.path
                                          )}
                                        </div>
                                      </div>
                                      {anchorLine != null &&
                                        renderCommentAnchorBox(
                                          fileDiff.path,
                                          anchorLine,
                                          anchorSide
                                        )}
                                    </React.Fragment>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Sticky Review Comments Queue Bar */}
              {reviewComments.length > 0 && (
                <div
                  data-testid="review-queue-bar"
                  className="px-3 py-2 border-t flex flex-wrap items-center justify-between gap-2 shrink-0"
                  style={{
                    background: "var(--a2-surface)",
                    borderColor: "var(--a2-accent)",
                  }}
                >
                  <div className="flex items-center gap-2 text-xs">
                    <Icon
                      icon={MessageSquarePlus}
                      size={14}
                      className="text-[var(--a2-accent)]"
                    />
                    <span className="font-medium">
                      待发审查意见 ({reviewComments.length})
                    </span>
                    {renderTargetAgentSelect()}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setReviewComments([])}
                      className="px-2 py-1 rounded-md text-[11px] border cursor-pointer"
                      style={{
                        borderColor: "var(--a2-border-strong)",
                        color: "var(--a2-text-muted)",
                      }}
                    >
                      清空
                    </button>
                    <button
                      type="button"
                      onClick={handleInsertReviewDraft}
                      className="px-2.5 py-1 rounded-md text-[11px] border cursor-pointer"
                      style={{
                        background: "var(--a2-surface-raised)",
                        borderColor: "var(--a2-border-strong)",
                      }}
                    >
                      填入输入框
                    </button>
                    <button
                      type="button"
                      onClick={handleSendReviewToAgent}
                      className="px-2.5 py-1 rounded-md text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                      style={{
                        background: "var(--a2-accent)",
                        color: "var(--a2-bg)",
                      }}
                    >
                      <Icon icon={Send} size={11} />
                      <span>发送给 Agent</span>
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* TAB 2: FILE EXPLORER & VIEWER */}
      {activeTab === "files" && (
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          <div
            className="px-3 py-2 border-b flex items-center gap-2 shrink-0"
            style={{ borderColor: "var(--a2-border)" }}
          >
            <div
              className="flex-1 flex items-center gap-1.5 rounded-lg border px-2.5 py-1"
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
                value={fileQuery}
                onChange={(e) => setFileQuery(e.target.value)}
                placeholder="搜索工作区文件路径…"
                className="flex-1 bg-transparent text-xs font-mono outline-none"
                style={{ color: "var(--a2-text)" }}
              />
              {fileQuery && (
                <button
                  type="button"
                  onClick={() => setFileQuery("")}
                  className="cursor-pointer opacity-70 hover:opacity-100"
                >
                  <Icon icon={X} size={11} />
                </button>
              )}
            </div>
          </div>

          <div className="flex-1 min-h-0 flex flex-col md:flex-row overflow-hidden">
            {/* Left File Tree (resizable width) */}
            <div
              className="w-full md:w-[var(--orbit-file-tree-w)] max-h-44 md:max-h-none shrink-0 border-b md:border-b-0 overflow-y-auto p-1.5"
              style={
                {
                  borderColor: "var(--a2-border)",
                  "--orbit-file-tree-w": `${effectiveFileTreeWidth}px`,
                } as React.CSSProperties
              }
            >
              {searchResults ? (
                searchResults.length === 0 ? (
                  <div
                    className="p-3 text-xs font-mono"
                    style={{ color: "var(--a2-text-muted)" }}
                  >
                    未匹配到文件
                  </div>
                ) : (
                  searchResults.map((ent) => (
                    <button
                      key={ent.path}
                      type="button"
                      onClick={() =>
                        ent.kind === "file"
                          ? void handleOpenFile(ent.path)
                          : handleToggleDir(ent.path)
                      }
                      className="w-full text-left flex items-center gap-1.5 px-2 py-1 rounded-md text-xs font-mono cursor-pointer hover:bg-[var(--a2-hover-bg)]"
                    >
                      <Icon
                        icon={ent.kind === "dir" ? Folder : FileCode2}
                        size={12}
                        className="shrink-0 text-[var(--a2-accent)]"
                      />
                      <span className="truncate" title={ent.path}>
                        {ent.path}
                      </span>
                    </button>
                  ))
                )
              ) : (
                renderDirectoryTree("", 0)
              )}
            </div>

            <SplitResizeHandle
              orientation="vertical"
              testId="resize-handle-file-tree"
              className="hidden md:flex"
              onDelta={handleFileTreeDelta}
              onReset={handleFileTreeReset}
              title="左右拖动调整目录树宽度（双击还原默认）"
            />

            {/* Right Code Preview */}
            <div
              className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden"
              style={{ background: "var(--a2-code-bg)" }}
            >
              {activeFileRead ? (
                <>
                  <div
                    className="px-3 py-1.5 border-b flex items-center justify-between gap-2 shrink-0"
                    style={{
                      background: "var(--a2-surface)",
                      borderColor: "var(--a2-border)",
                    }}
                  >
                    <div className="min-w-0 flex items-center gap-2 text-xs font-mono">
                      <span className="truncate">{activeFileRead.path}</span>
                      <span
                        className="text-[10px] shrink-0"
                        style={{ color: "var(--a2-text-muted)" }}
                      >
                        {activeFileRead.lineCount} 行
                      </span>
                      {lineSelection && (
                        <span
                          className="px-1.5 py-0.5 rounded text-[10px] shrink-0"
                          style={{
                            background: "var(--a2-accent-soft)",
                            color: "var(--a2-accent)",
                          }}
                        >
                          L{Math.min(lineSelection.start, lineSelection.end)}
                          {lineSelection.end !== lineSelection.start
                            ? `-L${Math.max(lineSelection.start, lineSelection.end)}`
                            : ""}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          try {
                            void navigator.clipboard.writeText(activeFileRead.path);
                            onNotify({
                              type: "success",
                              message: "已复制相对路径",
                            });
                          } catch {}
                        }}
                        className="px-2 py-0.5 rounded border text-[11px] flex items-center gap-1 cursor-pointer"
                        style={{
                          borderColor: "var(--a2-border-strong)",
                          color: "var(--a2-text-secondary)",
                        }}
                      >
                        <Icon icon={Copy} size={11} />
                        <span>复制</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleInjectFileReference}
                        className="px-2 py-0.5 rounded text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                        style={{
                          background: "var(--a2-accent)",
                          color: "var(--a2-bg)",
                        }}
                      >
                        <Icon icon={MessageSquarePlus} size={11} />
                        <span>引用到对话</span>
                      </button>
                    </div>
                  </div>

                  <div className="flex-1 overflow-auto py-1 font-mono text-[11.5px] leading-[19px]">
                    {fileLoading ? (
                      <div
                        className="p-4 text-xs"
                        style={{ color: "var(--a2-text-muted)" }}
                      >
                        读取中…
                      </div>
                    ) : activeFileRead.isBinary ? (
                      <div
                        className="p-4 text-xs"
                        style={{ color: "var(--a2-text-muted)" }}
                      >
                        二进制文件不支持文本预览。
                      </div>
                    ) : (
                      activeFileRead.content.split(/\r?\n/).map((line, i) => {
                        const lineNo = i + 1;
                        const selected =
                          lineSelection &&
                          lineNo >=
                            Math.min(lineSelection.start, lineSelection.end) &&
                          lineNo <=
                            Math.max(lineSelection.start, lineSelection.end);
                        return (
                          <div
                            key={lineNo}
                            onClick={(e) => {
                              if (e.shiftKey && lineSelection) {
                                setLineSelection({
                                  start: lineSelection.start,
                                  end: lineNo,
                                });
                              } else {
                                setLineSelection({ start: lineNo, end: lineNo });
                              }
                            }}
                            className="flex items-stretch cursor-pointer hover:bg-[var(--a2-hover-bg)]"
                            style={{
                              background: selected
                                ? "var(--a2-accent-soft)"
                                : "transparent",
                            }}
                          >
                            <span
                              className="w-11 shrink-0 px-2 text-right select-none tabular-nums border-r"
                              style={{
                                borderColor: "var(--a2-border)",
                                color: selected
                                  ? "var(--a2-accent)"
                                  : "var(--a2-text-muted)",
                              }}
                            >
                              {lineNo}
                            </span>
                            <span className="flex-1 min-w-0 px-3 whitespace-pre overflow-x-auto">
                              {line}
                            </span>
                          </div>
                        );
                      })
                    )}
                  </div>
                </>
              ) : (
                <div
                  className="flex-1 flex flex-col items-center justify-center p-6 text-center text-xs gap-2"
                  style={{ color: "var(--a2-text-muted)" }}
                >
                  <Icon icon={FileCode2} size={24} />
                  <div>
                    选择左侧文件预览源码，点击或 Shift+点击行号区间后可一键引用到对话。
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: QUICK COMMAND RUNNER */}
      {activeTab === "run" && (
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          <div
            className="px-3 py-2.5 border-b flex flex-col gap-2 shrink-0"
            style={{ borderColor: "var(--a2-border)" }}
          >
            {scripts.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  className="text-[10px] font-mono mr-1"
                  style={{ color: "var(--a2-text-muted)" }}
                >
                  快捷脚本:
                </span>
                {scripts.slice(0, 8).map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    disabled={runningCmd}
                    onClick={() => void handleRunCommand(s.command)}
                    className="px-2 py-0.5 rounded-md border text-[11px] font-mono flex items-center gap-1 cursor-pointer hover:brightness-110 disabled:opacity-40"
                    style={{
                      background: "var(--a2-surface)",
                      borderColor: "var(--a2-border-strong)",
                      color: "var(--a2-text)",
                    }}
                  >
                    <Icon
                      icon={Play}
                      size={10}
                      className="text-[var(--a2-emerald)]"
                    />
                    <span>{s.label}</span>
                  </button>
                ))}
              </div>
            )}

            <div className="flex items-center gap-2">
              <div
                className="flex-1 flex items-center gap-2 rounded-lg border px-2.5 py-1.5"
                style={{
                  background: "var(--a2-bg)",
                  borderColor: "var(--a2-border-strong)",
                }}
              >
                <span
                  className="text-xs font-mono select-none"
                  style={{ color: "var(--a2-accent)" }}
                >
                  $
                </span>
                <input
                  type="text"
                  value={commandInput}
                  onChange={(e) => setCommandInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void handleRunCommand();
                    }
                  }}
                  placeholder="输入要在当前工作区运行的命令（如 npm test / git status）"
                  className="flex-1 bg-transparent text-xs font-mono outline-none"
                  style={{ color: "var(--a2-text)" }}
                />
              </div>
              <button
                type="button"
                disabled={runningCmd || !commandInput.trim()}
                onClick={() => void handleRunCommand()}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-40"
                style={{
                  background: "var(--a2-accent)",
                  color: "var(--a2-bg)",
                }}
              >
                <Icon icon={Play} size={12} />
                <span>{runningCmd ? "运行中…" : "运行"}</span>
              </button>
            </div>

            {cmdHistory.length > 0 && (
              <div className="flex flex-wrap items-center gap-1">
                <span
                  className="text-[10px] font-mono"
                  style={{ color: "var(--a2-text-muted)" }}
                >
                  最近:
                </span>
                {cmdHistory.slice(0, 4).map((cmd) => (
                  <button
                    key={cmd}
                    type="button"
                    onClick={() => setCommandInput(cmd)}
                    className="px-1.5 py-0.5 rounded text-[10px] font-mono cursor-pointer truncate max-w-[160px]"
                    style={{
                      background: "var(--a2-surface-subtle)",
                      color: "var(--a2-text-secondary)",
                    }}
                  >
                    {cmd}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div
            className="flex-1 min-h-0 flex flex-col overflow-hidden"
            style={{ background: "var(--a2-code-bg)" }}
          >
            {execResult ? (
              <>
                <div
                  className="px-3 py-1.5 border-b flex flex-wrap items-center justify-between gap-2 shrink-0"
                  style={{
                    background: "var(--a2-surface)",
                    borderColor: "var(--a2-border)",
                  }}
                >
                  <div className="flex items-center gap-2 text-xs font-mono">
                    <span
                      className="px-1.5 py-0.5 rounded text-[10px] font-semibold"
                      style={{
                        background: execResult.ok
                          ? "var(--a2-emerald-soft)"
                          : "var(--a2-danger-soft)",
                        color: execResult.ok
                          ? "var(--a2-emerald)"
                          : "var(--a2-danger)",
                      }}
                    >
                      {execResult.timedOut
                        ? "TIMEOUT"
                        : execResult.ok
                          ? "EXIT 0"
                          : `EXIT ${execResult.exitCode ?? "?"}`}
                    </span>
                    <span style={{ color: "var(--a2-text-muted)" }}>
                      {execResult.durationMs}ms
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5">
                    {!execResult.ok && renderTargetAgentSelect()}
                    <button
                      type="button"
                      onClick={() =>
                        onInsertDraft(
                          formatCommandFailureForAgent(execResult),
                          false
                        )
                      }
                      className="px-2 py-0.5 rounded border text-[11px] cursor-pointer"
                      style={{
                        borderColor: "var(--a2-border-strong)",
                        color: "var(--a2-text-secondary)",
                      }}
                    >
                      填入输入框
                    </button>
                    {!execResult.ok && (
                      <button
                        type="button"
                        onClick={handleSendExecFailureToAgent}
                        className="px-2.5 py-0.5 rounded text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                        style={{
                          background: "var(--a2-danger)",
                          color: "var(--a2-bg)",
                        }}
                      >
                        <Icon icon={Send} size={11} />
                        <span>发给 Agent 修复</span>
                      </button>
                    )}
                  </div>
                </div>

                <pre
                  className="flex-1 overflow-auto p-3 text-[11.5px] font-mono whitespace-pre-wrap break-words leading-relaxed"
                  style={{ color: "var(--a2-text)" }}
                >
                  {execResult.stdout}
                  {execResult.stderr ? (
                    <span style={{ color: "var(--a2-danger)" }}>
                      {execResult.stdout ? "\n" : ""}
                      {execResult.stderr}
                    </span>
                  ) : null}
                  {!execResult.stdout && !execResult.stderr
                    ? "(无输出)"
                    : null}
                </pre>
              </>
            ) : (
              <div
                className="flex-1 flex flex-col items-center justify-center p-6 text-center text-xs gap-2"
                style={{ color: "var(--a2-text-muted)" }}
              >
                <Icon icon={Terminal} size={24} />
                <div>
                  点击上方检测到的项目脚本或输入任意命令运行，失败日志可一键发送给
                  Agent 修复。
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB: GIT WORKTREES */}
      {activeTab === "worktrees" && (
        <div
          data-testid="worktrees-tab-view"
          className="flex-1 min-h-0 flex flex-col overflow-hidden"
        >
          {!worktreesIsGitRepo ? (
            <div className="flex-1 flex flex-col items-center justify-center p-6 text-center gap-2">
              <Icon icon={GitBranch} size={26} className="text-[var(--a2-text-muted)]" />
              <div className="text-xs font-medium">当前工作区不是 Git 仓库，无法创建 Worktree</div>
            </div>
          ) : (
            <>
              <div
                className="px-3 py-2.5 border-b flex flex-col gap-2 shrink-0"
                style={{ borderColor: "var(--a2-border)" }}
              >
                <div className="text-[11px] font-medium flex items-center justify-between">
                  <span>新建隔离 Git Worktree（并行开发互不冲突）</span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <input
                    type="text"
                    value={newBranchName}
                    onChange={(e) => setNewBranchName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void handleCreateWorktree();
                      }
                    }}
                    placeholder="分支名（例如 feat/worker-auth）"
                    className="flex-1 min-w-[160px] rounded-md border px-2.5 py-1 text-xs font-mono outline-none"
                    style={{
                      background: "var(--a2-bg)",
                      borderColor: "var(--a2-border-strong)",
                      color: "var(--a2-text)",
                    }}
                  />
                  <select
                    aria-label="创建后绑定席位"
                    value={newWtBindSeatId}
                    onChange={(e) => setNewWtBindSeatId(e.target.value)}
                    className="rounded-md border px-2 py-1 text-[11px] font-mono outline-none max-w-[150px]"
                    style={{
                      background: "var(--a2-surface)",
                      borderColor: "var(--a2-border-strong)",
                      color: "var(--a2-text)",
                    }}
                  >
                    <option value="">暂不绑定席位</option>
                    {Object.values(seats).map((s) => (
                      <option key={s.seatId} value={s.seatId}>
                        绑定 @{getSeatDisplayName(s)}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={wtBusy || !newBranchName.trim()}
                    onClick={() => void handleCreateWorktree()}
                    className="px-3 py-1 rounded-md text-xs font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-40"
                    style={{
                      background: "var(--a2-accent)",
                      color: "var(--a2-bg)",
                    }}
                  >
                    <Icon icon={Plus} size={12} />
                    <span>创建隔离区</span>
                  </button>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto p-3 flex flex-col gap-2">
                {worktreesLoading && worktrees.length === 0 ? (
                  <div className="text-xs font-mono" style={{ color: "var(--a2-text-muted)" }}>
                    正在扫描 Git Worktree…
                  </div>
                ) : (
                  worktrees.map((wt) => {
                    const isViewing =
                      (wt.isMain && !activeWorktree) || activeWorktree === wt.path;
                    const boundSeat = wt.seatId ? seats[wt.seatId] : undefined;
                    return (
                      <div
                        key={wt.path}
                        className="rounded-xl border p-2.5 flex flex-col gap-2"
                        style={{
                          background: "var(--a2-surface)",
                          borderColor: isViewing
                            ? "var(--a2-accent)"
                            : "var(--a2-border-strong)",
                        }}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <Icon
                                icon={GitBranch}
                                size={12}
                                className="text-[var(--a2-accent)] shrink-0"
                              />
                              <span className="text-xs font-mono font-semibold truncate">
                                {wt.branch || (wt.detached ? "HEAD (detached)" : "worktree")}
                              </span>
                              {wt.isMain && (
                                <span
                                  className="px-1.5 py-0.2 rounded text-[10px] font-mono"
                                  style={{
                                    background: "var(--a2-accent-soft)",
                                    color: "var(--a2-accent)",
                                  }}
                                >
                                  主工作区
                                </span>
                              )}
                              {typeof wt.dirtyCount === "number" && wt.dirtyCount > 0 && (
                                <span
                                  className="px-1.5 py-0.2 rounded text-[10px] font-mono"
                                  style={{
                                    background: "var(--a2-amber-soft)",
                                    color: "var(--a2-amber)",
                                  }}
                                >
                                  {wt.dirtyCount} 变更
                                </span>
                              )}
                              {wt.seatId && (
                                <span
                                  className="px-1.5 py-0.2 rounded text-[10px] font-mono inline-flex items-center gap-1"
                                  style={{
                                    background: "var(--a2-emerald-soft)",
                                    color: "var(--a2-emerald)",
                                  }}
                                >
                                  <Icon icon={Link2} size={10} />
                                  @{boundSeat ? getSeatDisplayName(boundSeat) : wt.seatId.split("/").pop()}
                                </span>
                              )}
                            </div>
                            <div
                              className="text-[10.5px] font-mono truncate mt-0.5"
                              style={{ color: "var(--a2-text-muted)" }}
                              title={wt.path}
                            >
                              {maskHomePath(wt.path)}
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setActiveWorktree(wt.isMain ? null : wt.path);
                              onTabChange("diff");
                            }}
                            className="px-2 py-0.5 rounded border text-[11px] cursor-pointer flex items-center gap-1"
                            style={{
                              borderColor: "var(--a2-border-strong)",
                              color: "var(--a2-text)",
                            }}
                          >
                            <Icon icon={FileDiff} size={11} />
                            <span>查看 Diff</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              setActiveWorktree(wt.isMain ? null : wt.path);
                              onTabChange("terminal");
                            }}
                            className="px-2 py-0.5 rounded border text-[11px] cursor-pointer flex items-center gap-1"
                            style={{
                              borderColor: "var(--a2-border-strong)",
                              color: "var(--a2-text)",
                            }}
                          >
                            <Icon icon={Terminal} size={11} />
                            <span>打开终端</span>
                          </button>

                          {!wt.isMain && (
                            <>
                              {wt.seatId ? (
                                <button
                                  type="button"
                                  disabled={wtBusy}
                                  onClick={() =>
                                    void handleBindSeatToWorktree(wt.seatId!, null)
                                  }
                                  className="px-2 py-0.5 rounded border text-[11px] cursor-pointer flex items-center gap-1"
                                  style={{
                                    borderColor: "var(--a2-border-strong)",
                                    color: "var(--a2-text-secondary)",
                                  }}
                                >
                                  <Icon icon={Unlink} size={11} />
                                  <span>解绑席位</span>
                                </button>
                              ) : (
                                Object.values(seats).length > 0 && (
                                  <select
                                    aria-label={`绑定席位到 ${wt.branch || wt.path}`}
                                    value=""
                                    disabled={wtBusy}
                                    onChange={(e) => {
                                      if (e.target.value) {
                                        void handleBindSeatToWorktree(
                                          e.target.value,
                                          wt.path
                                        );
                                      }
                                    }}
                                    className="px-2 py-0.5 rounded border text-[11px] font-mono outline-none cursor-pointer"
                                    style={{
                                      background: "var(--a2-bg)",
                                      borderColor: "var(--a2-border-strong)",
                                      color: "var(--a2-text-secondary)",
                                    }}
                                  >
                                    <option value="">绑定到席位…</option>
                                    {Object.values(seats).map((s) => (
                                      <option key={s.seatId} value={s.seatId}>
                                        @{getSeatDisplayName(s)}
                                      </option>
                                    ))}
                                  </select>
                                )
                              )}

                              <button
                                type="button"
                                disabled={wtBusy}
                                onClick={() => void handleMergeWorktree(wt, "merge")}
                                className="px-2 py-0.5 rounded border text-[11px] cursor-pointer flex items-center gap-1"
                                style={{
                                  background: "var(--a2-emerald-soft)",
                                  borderColor: "var(--a2-emerald)",
                                  color: "var(--a2-emerald)",
                                }}
                              >
                                <Icon icon={GitMerge} size={11} />
                                <span>合并回主分支</span>
                              </button>

                              <button
                                type="button"
                                disabled={wtBusy}
                                onClick={() => void handleRemoveWorktree(wt)}
                                className="px-2 py-0.5 rounded border text-[11px] cursor-pointer flex items-center gap-1"
                                style={{
                                  borderColor: "var(--a2-border-strong)",
                                  color: "var(--a2-danger)",
                                }}
                              >
                                <Icon icon={Trash2} size={11} />
                                <span>删除</span>
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* TAB: INTERACTIVE PTY TERMINAL */}
      {activeTab === "terminal" && (
        <InteractiveTerminalView
          token={token}
          currentSessionId={currentSessionId}
          effectiveWorkspace={effectiveWorkspacePath}
          runtimeMode={runtimeMode}
          onSendMessage={onSendMessage}
          onInsertDraft={onInsertDraft}
          onNotify={onNotify}
        />
      )}

      {/* TAB: STRUCTURED RUNTIME LOGS */}
      {activeTab === "logs" && (
        <LogsViewerPanel
          token={token}
          runtimeMode={runtimeMode}
          onSendMessage={onSendMessage}
          onInsertDraft={onInsertDraft}
          onNotify={onNotify}
          onRequestConfirm={onRequestConfirm}
        />
      )}
    </div>
  );
};
