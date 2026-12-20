import React, { useMemo } from "react";
import { CheckCircle2, FolderOpen, Loader2, Square } from "lucide-react";
import type { FileTransferEvent, SyncProgress } from "../types";
import {
  formatBytes,
  formatEta,
  formatSpeed,
  mediaKindBadgeClass,
  stageLabel,
} from "../utils/format";

interface LiveProgressCardProps {
  progress: SyncProgress;
  fileEvents: FileTransferEvent[];
  onCancelSync: () => Promise<void>;
  onOpenFolder: (targetId: string, subpath?: string | null) => Promise<void>;
}

export const LiveProgressCard: React.FC<LiveProgressCardProps> = ({
  progress,
  fileEvents,
  onCancelSync,
  onOpenFolder,
}) => {
  const isRunning = [
    "scanning",
    "organizing",
    "transferring",
    "verifying",
  ].includes(progress.stage);

  const overallPercent = useMemo(() => {
    if (progress.stage === "completed") return 100;
    if (progress.totalBytes > 0) {
      return Math.min(
        100,
        Math.round((progress.transferredBytes / progress.totalBytes) * 100)
      );
    }
    if (progress.totalFiles > 0) {
      return Math.min(
        100,
        Math.round((progress.completedFiles / progress.totalFiles) * 100)
      );
    }
    return 0;
  }, [progress]);

  const transferredCount = Math.max(
    0,
    progress.completedFiles - progress.skippedFiles - progress.failedFiles
  );

  return (
    <div className="rounded-2xl bg-[#151a24] border border-[#e89b3c]/35 p-5 space-y-4 shadow-xl shadow-black/30">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div
            className={`w-10 h-10 rounded-xl flex items-center justify-center border shrink-0 ${
              isRunning
                ? "bg-[#e89b3c]/15 border-[#e89b3c]/40 text-[#e89b3c]"
                : progress.stage === "completed"
                ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-400"
                : "bg-rose-500/15 border-rose-500/40 text-rose-400"
            }`}
          >
            {isRunning ? (
              <Loader2 className="w-5 h-5 animate-spin" />
            ) : (
              <CheckCircle2 className="w-5 h-5" />
            )}
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-sm font-semibold text-white">
                {stageLabel(progress.stage)} · {progress.cardName}
              </span>
              {progress.currentTargetName && (
                <span className="text-[11px] px-2 py-0.5 rounded-full bg-white/8 text-amber-200 border border-white/10">
                  目标 {progress.targetIndex}/{progress.targetCount}：
                  {progress.currentTargetName}
                </span>
              )}
            </div>
            <p className="text-xs text-zinc-400 mt-0.5 truncate">
              {progress.message}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {isRunning ? (
            <button
              onClick={onCancelSync}
              className="px-3.5 py-2 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 text-rose-200 border border-rose-500/35 text-xs font-medium flex items-center gap-1.5 transition"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
              停止任务
            </button>
          ) : (
            progress.currentTargetId && (
              <button
                onClick={() =>
                  onOpenFolder(
                    progress.currentTargetId!,
                    progress.lastCreatedFolder
                  )
                }
                className="px-4 py-2 rounded-xl bg-[#e89b3c] hover:bg-[#f2a94c] text-[#111318] font-semibold text-xs flex items-center gap-1.5 transition"
              >
                <FolderOpen className="w-4 h-4" />
                一键打开目标文件夹
              </button>
            )
          )}
        </div>
      </div>

      {/* Progress bar */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-xs font-mono-num">
          <span className="text-zinc-300">
            总进度 {overallPercent}%（{progress.completedFiles} /{" "}
            {progress.totalFiles} 文件）
          </span>
          <span className="text-amber-300">
            {formatBytes(progress.transferredBytes)} /{" "}
            {formatBytes(progress.totalBytes)}
          </span>
        </div>
        <div className="h-2.5 rounded-full bg-[#0b0e14] overflow-hidden border border-white/8">
          <div
            className={`h-full rounded-full transition-all duration-200 ${
              progress.stage === "completed"
                ? "bg-gradient-to-r from-emerald-500 to-teal-300"
                : progress.stage === "failed" || progress.stage === "cancelled"
                ? "bg-rose-500"
                : "bg-gradient-to-r from-[#d4781c] via-[#e89b3c] to-[#ffd27d]"
            }`}
            style={{ width: `${overallPercent}%` }}
          />
        </div>
      </div>

      {/* Live telemetry */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-xs">
        <div className="p-2.5 rounded-xl bg-[#0d1017] border border-white/6">
          <div className="text-[10px] text-zinc-500">实时传输速率</div>
          <div className="font-mono-num text-amber-300 font-semibold mt-0.5">
            {formatSpeed(progress.speedBytesPerSec)}
          </div>
        </div>
        <div className="p-2.5 rounded-xl bg-[#0d1017] border border-white/6">
          <div className="text-[10px] text-zinc-500">预计剩余</div>
          <div className="font-mono-num text-zinc-200 font-semibold mt-0.5">
            {isRunning ? formatEta(progress.etaSecs) : "已结束"}
          </div>
        </div>
        <div className="p-2.5 rounded-xl bg-[#0d1017] border border-white/6">
          <div className="text-[10px] text-zinc-500">已处理 / 跳过</div>
          <div className="font-mono-num text-emerald-300 font-semibold mt-0.5">
            {transferredCount} 新增 · {progress.skippedFiles} 跳过
          </div>
        </div>
        <div className="p-2.5 rounded-xl bg-[#0d1017] border border-white/6">
          <div className="text-[10px] text-zinc-500">失败文件</div>
          <div
            className={`font-mono-num font-semibold mt-0.5 ${
              progress.failedFiles > 0 ? "text-rose-400" : "text-zinc-400"
            }`}
          >
            {progress.failedFiles} 个
          </div>
        </div>
        <div className="p-2.5 rounded-xl bg-[#0d1017] border border-white/6 col-span-2 sm:col-span-1">
          <div className="text-[10px] text-zinc-500">最新归档目录</div>
          <div className="font-mono-num text-zinc-200 truncate mt-0.5">
            {progress.lastCreatedFolder ?? "--"}
          </div>
        </div>
      </div>

      {/* Live file stream */}
      {fileEvents.length > 0 && (
        <div className="rounded-xl bg-[#0b0e14] border border-white/8 overflow-hidden">
          <div className="px-3 py-1.5 border-b border-white/6 text-[11px] text-zinc-400 flex items-center justify-between">
            <span>实时整理明细（最近 {fileEvents.length} 条）</span>
            {progress.currentDestPath && isRunning && (
              <span className="font-mono-num text-amber-300/90 truncate max-w-[60%]">
                当前：{progress.currentDestPath}
              </span>
            )}
          </div>
          <div className="max-h-40 overflow-y-auto divide-y divide-white/5">
            {fileEvents.slice(0, 30).map((ev, idx) => (
              <div
                key={`${ev.timestamp}-${ev.fileName}-${idx}`}
                className="px-3 py-1.5 flex items-center justify-between gap-2 text-[11px]"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className={`px-1.5 py-0.5 rounded text-[9px] border shrink-0 ${mediaKindBadgeClass(
                      ev.kind
                    )}`}
                  >
                    {ev.kind}
                  </span>
                  <span className="font-mono-num text-zinc-200 shrink-0">
                    {ev.fileName}
                  </span>
                  <span className="text-zinc-500 truncate font-mono-num">
                    → {ev.destRelPath}
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="text-zinc-500 font-mono-num hidden sm:inline">
                    {formatBytes(ev.sizeBytes)}
                  </span>
                  <span
                    className={`px-1.5 py-0.5 rounded text-[10px] ${
                      ev.status === "transferred"
                        ? "bg-emerald-500/15 text-emerald-300"
                        : ev.status === "skipped"
                        ? "bg-zinc-700/60 text-zinc-300"
                        : "bg-rose-500/15 text-rose-300"
                    }`}
                  >
                    {ev.status === "transferred"
                      ? "已转存"
                      : ev.status === "skipped"
                      ? "已跳过"
                      : "失败"}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
