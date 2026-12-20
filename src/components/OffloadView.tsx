import React, { useMemo } from "react";
import {
  Camera,
  CheckCircle2,
  Cpu,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Loader2,
  MemoryStick,
  Play,
  RefreshCw,
  Smartphone,
  Sparkles,
  Square,
  Trash2,
  Zap,
} from "lucide-react";
import type {
  AutoSyncCountdownPayload,
  CardScanResult,
  CardVolume,
  FileTransferEvent,
  StorageTarget,
  SyncProgress,
} from "../types";
import {
  formatBytes,
  formatEta,
  formatSpeed,
  mediaKindBadgeClass,
  stageLabel,
  targetKindLabel,
} from "../utils/format";

interface OffloadViewProps {
  cards: CardVolume[];
  selectedCardId: string | null;
  scanResult: CardScanResult | null;
  scanning: boolean;
  targets: StorageTarget[];
  selectedTargetIds: string[];
  progress: SyncProgress | null;
  fileEvents: FileTransferEvent[];
  countdown: AutoSyncCountdownPayload | null;
  autoSyncOnInsert: boolean;
  isMobile: boolean;
  onSelectCard: (cardId: string) => void;
  onToggleTargetSelection: (targetId: string) => void;
  onRefreshCards: () => Promise<void>;
  onAddManualFolder: () => Promise<void>;
  onRemoveManualSource: (cardId: string) => Promise<void>;
  onCreateDemo: () => Promise<void>;
  onStartSync: () => Promise<void>;
  onCancelSync: () => Promise<void>;
  onDismissCountdown: () => Promise<void>;
  onOpenFolder: (targetId: string, subpath?: string | null) => Promise<void>;
  onGoToTargets: () => void;
}

export const OffloadView: React.FC<OffloadViewProps> = ({
  cards,
  selectedCardId,
  scanResult,
  scanning,
  targets,
  selectedTargetIds,
  progress,
  fileEvents,
  countdown,
  autoSyncOnInsert,
  isMobile,
  onSelectCard,
  onToggleTargetSelection,
  onRefreshCards,
  onAddManualFolder,
  onRemoveManualSource,
  onCreateDemo,
  onStartSync,
  onCancelSync,
  onDismissCountdown,
  onOpenFolder,
  onGoToTargets,
}) => {
  const isRunning =
    progress != null &&
    ["scanning", "organizing", "transferring", "verifying"].includes(
      progress.stage
    );

  const selectedCard = useMemo(
    () => cards.find((c) => c.id === selectedCardId) ?? null,
    [cards, selectedCardId]
  );

  const overallPercent = useMemo(() => {
    if (!progress) return 0;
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

  return (
    <div className="space-y-5">
      {/* Top header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-white tracking-tight">
            SD 卡转存工作台
          </h1>
          <p className="text-xs text-zinc-400 mt-1">
            插入相机存储卡后自动识别品牌目录、读取 EXIF 拍摄时间并增量归档至 NAS / 网盘
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={onRefreshCards}
            className="px-3 py-2 rounded-xl bg-white/6 hover:bg-white/12 text-zinc-200 text-xs flex items-center gap-1.5 transition border border-white/8"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            刷新检测
          </button>
          <button
            onClick={onAddManualFolder}
            className="px-3 py-2 rounded-xl bg-white/6 hover:bg-white/12 text-zinc-200 text-xs flex items-center gap-1.5 transition border border-white/8"
          >
            {isMobile ? (
              <Smartphone className="w-3.5 h-3.5 text-amber-400" />
            ) : (
              <FolderPlus className="w-3.5 h-3.5 text-amber-400" />
            )}
            {isMobile ? "选择 SD/OTG 卡" : "添加目录 / 读卡器"}
          </button>
        </div>
      </div>

      {/* Auto-sync countdown banner */}
      {countdown && countdown.secondsLeft > 0 && (
        <div className="rounded-2xl bg-gradient-to-r from-amber-500/20 via-amber-500/10 to-transparent border border-amber-500/40 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-amber-500/20 border border-amber-400/40 flex items-center justify-center text-amber-300 font-mono-num font-bold text-lg">
              {countdown.secondsLeft}
            </div>
            <div>
              <div className="text-sm font-semibold text-amber-100 flex items-center gap-1.5">
                <Zap className="w-4 h-4 text-amber-400" />
                检测到新插入的 {countdown.cameraBrand} 存储卡「{countdown.cardName}」
              </div>
              <p className="text-xs text-amber-200/80 mt-0.5">
                {countdown.secondsLeft} 秒后自动开始增量备份并按规则整理...
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={onDismissCountdown}
              className="px-3 py-1.5 rounded-lg bg-black/30 hover:bg-black/50 text-xs text-amber-100 border border-amber-400/30"
            >
              取消自动同步
            </button>
            <button
              onClick={onStartSync}
              className="px-3.5 py-1.5 rounded-lg bg-[#e89b3c] text-[#111318] font-semibold text-xs"
            >
              立即开始
            </button>
          </div>
        </div>
      )}

      {/* Live Progress Console (shown while running OR right after finishing) */}
      {progress && progress.stage !== "idle" && (
        <div className="rounded-2xl bg-[#151a24] border border-white/12 p-5 space-y-4 shadow-xl">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div
                className={`w-10 h-10 rounded-xl flex items-center justify-center border ${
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
              <div>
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
                <p className="text-xs text-zinc-400 mt-0.5 break-all">
                  {progress.message}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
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
                    className="px-4 py-2 rounded-xl bg-[#e89b3c] hover:bg-[#f2a94c] text-[#111318] font-semibold text-xs flex items-center gap-1.5 transition shadow-lg shadow-amber-500/15"
                  >
                    <FolderOpen className="w-4 h-4" />
                    一键打开目标文件夹
                  </button>
                )
              )}
            </div>
          </div>

          {/* Main progress bar */}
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

          {/* Live telemetry metrics */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-xs">
            <div className="p-2.5 rounded-xl bg-[#0d1017] border border-white/6">
              <div className="text-[10px] text-zinc-500">实时速率</div>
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
                {progress.completedFiles - progress.skippedFiles - progress.failedFiles} 新增 ·{" "}
                {progress.skippedFiles} 跳过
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
              <div className="max-h-44 overflow-y-auto divide-y divide-white/5">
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
      )}

      {/* Detected SD Cards Section */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-xs font-medium text-zinc-300">
            <MemoryStick className="w-4 h-4 text-[#e89b3c]" />
            已检测到的相机 SD 卡 / 存储源（{cards.length}）
          </div>
          <span className="text-[11px] text-zinc-500">
            {autoSyncOnInsert ? "● 插卡自动识别监听中" : "○ 已关闭自动同步"}
          </span>
        </div>

        {cards.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-white/12 bg-[#13171f] p-8 text-center">
            <div className="w-12 h-12 rounded-2xl bg-[#1b2230] border border-white/10 mx-auto flex items-center justify-center text-[#e89b3c] mb-3">
              <Camera className="w-6 h-6" />
            </div>
            <h3 className="text-sm font-semibold text-white">
              等待插入相机 SD 卡...
            </h3>
            <p className="text-xs text-zinc-400 max-w-md mx-auto mt-1.5 leading-relaxed">
              将相机 SD / CFexpress 卡插入读卡器（或通过 USB-C 读卡器连接安卓手机）后，影匣会自动识别 Sony / Canon / Nikon / 富士 / 大疆 / GoPro 目录结构。
            </p>
            <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
              <button
                onClick={onCreateDemo}
                className="px-4 py-2 rounded-xl bg-[#e89b3c] hover:bg-[#f2a94c] text-[#111318] font-semibold text-xs inline-flex items-center gap-1.5 transition"
              >
                <Sparkles className="w-4 h-4" />
                一键生成模拟 Sony SD 卡体验完整转存
              </button>
              <button
                onClick={onAddManualFolder}
                className="px-4 py-2 rounded-xl bg-white/8 hover:bg-white/14 text-zinc-200 text-xs inline-flex items-center gap-1.5 transition border border-white/10"
              >
                <FolderPlus className="w-4 h-4" />
                {isMobile ? "授权选择安卓 SD/OTG 目录" : "手动选择本地目录"}
              </button>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
            {cards.map((card) => {
              const active = card.id === selectedCardId;
              const usedBytes = Math.max(0, card.totalBytes - card.availableBytes);
              const usedPct =
                card.totalBytes > 0
                  ? Math.min(100, Math.round((usedBytes / card.totalBytes) * 100))
                  : 0;
              return (
                <div
                  key={card.id}
                  onClick={() => onSelectCard(card.id)}
                  className={`cursor-pointer rounded-2xl border p-4 transition relative ${
                    active
                      ? "bg-[#1a202c] border-[#e89b3c]/70 shadow-lg shadow-amber-500/8"
                      : "bg-[#141821] border-white/8 hover:border-white/20"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div
                        className={`w-9 h-9 rounded-xl flex items-center justify-center border shrink-0 ${
                          active
                            ? "bg-[#e89b3c]/20 border-[#e89b3c]/40 text-amber-300"
                            : "bg-[#1c2330] border-white/8 text-zinc-400"
                        }`}
                      >
                        <MemoryStick className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-white truncate">
                          {card.name}
                        </div>
                        <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/25">
                            {card.cameraBrand}
                          </span>
                          <span className="text-[10px] text-zinc-500 font-mono-num">
                            {card.fileSystem}
                          </span>
                        </div>
                      </div>
                    </div>

                    {card.isManual && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onRemoveManualSource(card.id);
                        }}
                        title="移除此手动源"
                        className="p-1 rounded-lg text-zinc-500 hover:text-rose-400 hover:bg-rose-500/10"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>

                  <div className="mt-3 text-[11px] font-mono-num text-zinc-500 truncate">
                    {card.mountPath}
                  </div>

                  {card.mediaRoots.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1">
                      {card.mediaRoots.map((r) => (
                        <span
                          key={r}
                          className="text-[10px] px-1.5 py-0.5 rounded bg-white/5 text-zinc-400 font-mono-num"
                        >
                          /{r}
                        </span>
                      ))}
                    </div>
                  )}

                  {card.totalBytes > 0 && (
                    <div className="mt-3 space-y-1">
                      <div className="flex justify-between text-[10px] font-mono-num text-zinc-400">
                        <span>已用 {formatBytes(usedBytes)}</span>
                        <span>总计 {formatBytes(card.totalBytes)}</span>
                      </div>
                      <div className="h-1.5 rounded-full bg-black/40 overflow-hidden">
                        <div
                          className="h-full rounded-full bg-[#e89b3c]/80"
                          style={{ width: `${usedPct}%` }}
                        />
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Scan summary & Multi-target launch deck */}
      {selectedCard && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Left: Media breakdown & preview */}
          <div className="lg:col-span-7 rounded-2xl bg-[#151a23] border border-white/10 p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Cpu className="w-4 h-4 text-[#e89b3c]" />
                <h2 className="text-sm font-semibold text-white">
                  卡内素材分析 · {selectedCard.name}
                </h2>
              </div>
              {scanning && (
                <span className="text-xs text-amber-300 flex items-center gap-1.5">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  解析 EXIF 中...
                </span>
              )}
            </div>

            {scanResult ? (
              <>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  <div className="p-3 rounded-xl bg-[#0d1016] border border-white/6">
                    <div className="text-[10px] text-zinc-500">待新增同步</div>
                    <div className="text-base font-bold font-mono-num text-amber-300 mt-0.5">
                      {scanResult.newFiles}
                    </div>
                    <div className="text-[10px] text-zinc-400 font-mono-num">
                      {formatBytes(scanResult.newBytes)}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-[#0d1016] border border-white/6">
                    <div className="text-[10px] text-zinc-500">已备份(跳过)</div>
                    <div className="text-base font-bold font-mono-num text-emerald-300 mt-0.5">
                      {scanResult.skippedFiles}
                    </div>
                    <div className="text-[10px] text-zinc-500">增量去重保护</div>
                  </div>
                  <div className="p-3 rounded-xl bg-[#0d1016] border border-white/6">
                    <div className="text-[10px] text-zinc-500">卡内总文件</div>
                    <div className="text-base font-bold font-mono-num text-white mt-0.5">
                      {scanResult.totalFiles}
                    </div>
                    <div className="text-[10px] text-zinc-400 font-mono-num">
                      {formatBytes(scanResult.totalBytes)}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-[#0d1016] border border-white/6">
                    <div className="text-[10px] text-zinc-500">拍摄日期跨度</div>
                    <div className="text-xs font-semibold font-mono-num text-zinc-200 mt-1">
                      {scanResult.dateRange
                        ? scanResult.dateRange[0] === scanResult.dateRange[1]
                          ? scanResult.dateRange[0]
                          : `${scanResult.dateRange[0]} ~ ${scanResult.dateRange[1]}`
                        : "--"}
                    </div>
                    {scanResult.detectedCameras.length > 0 && (
                      <div className="text-[10px] text-zinc-400 truncate mt-0.5">
                        {scanResult.detectedCameras.join(", ")}
                      </div>
                    )}
                  </div>
                </div>

                {/* Format chips */}
                <div className="flex flex-wrap gap-2 text-[11px]">
                  <span className="px-2.5 py-1 rounded-lg bg-amber-500/12 text-amber-300 border border-amber-500/25 font-mono-num">
                    RAW: {scanResult.rawCount}
                  </span>
                  <span className="px-2.5 py-1 rounded-lg bg-sky-500/12 text-sky-300 border border-sky-500/25 font-mono-num">
                    JPG/HEIF: {scanResult.jpgCount}
                  </span>
                  <span className="px-2.5 py-1 rounded-lg bg-violet-500/12 text-violet-300 border border-violet-500/25 font-mono-num">
                    VIDEO: {scanResult.videoCount}
                  </span>
                  <span className="px-2.5 py-1 rounded-lg bg-zinc-500/15 text-zinc-300 border border-zinc-500/25 font-mono-num">
                    SIDECAR: {scanResult.sidecarCount}
                  </span>
                </div>

                {/* Preview of planned destination paths */}
                {scanResult.sampleFiles.length > 0 && (
                  <div className="rounded-xl bg-[#0b0e14] border border-white/6 overflow-hidden">
                    <div className="px-3 py-1.5 border-b border-white/6 text-[11px] text-zinc-400">
                      即将自动整理后的目录预览（前 {Math.min(8, scanResult.sampleFiles.length)} 项）
                    </div>
                    <div className="divide-y divide-white/5 max-h-48 overflow-y-auto">
                      {scanResult.sampleFiles.slice(0, 8).map((f) => (
                        <div
                          key={f.sourcePath}
                          className="px-3 py-1.5 flex items-center justify-between gap-2 text-[11px]"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className={`px-1.5 py-0.5 rounded text-[9px] border shrink-0 ${mediaKindBadgeClass(
                                f.kind
                              )}`}
                            >
                              {f.kind}
                            </span>
                            <span className="font-mono-num text-zinc-200 shrink-0">
                              {f.fileName}
                            </span>
                            <span className="font-mono-num text-zinc-500 truncate">
                              → {f.destRelPath}
                            </span>
                          </div>
                          {f.alreadyBackedUp ? (
                            <span className="text-[10px] text-emerald-400 shrink-0">
                              已备份
                            </span>
                          ) : (
                            <span className="text-[10px] text-amber-300 shrink-0 font-mono-num">
                              {formatBytes(f.sizeBytes)}
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </>
            ) : (
              <div className="text-xs text-zinc-500 py-6 text-center">
                正在读取存储卡媒体索引...
              </div>
            )}
          </div>

          {/* Right: Target selector & Start sync button */}
          <div className="lg:col-span-5 rounded-2xl bg-[#151a23] border border-white/10 p-5 flex flex-col justify-between gap-4">
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-white flex items-center gap-2">
                  <HardDrive className="w-4 h-4 text-[#e89b3c]" />
                  本次转存目标（可多选）
                </h2>
                <button
                  onClick={onGoToTargets}
                  className="text-[11px] text-amber-300 hover:text-amber-200"
                >
                  管理存储 →
                </button>
              </div>

              {targets.length === 0 ? (
                <div className="p-4 rounded-xl bg-[#0d1016] border border-dashed border-white/12 text-center space-y-2">
                  <p className="text-xs text-zinc-400">
                    尚未配置 NAS / 网盘挂载 / 本地存储目标
                  </p>
                  <button
                    onClick={onGoToTargets}
                    className="px-3 py-1.5 rounded-lg bg-[#e89b3c]/20 text-amber-200 text-xs border border-[#e89b3c]/35"
                  >
                    去配置存储目标
                  </button>
                </div>
              ) : (
                <div className="space-y-2">
                  {targets.map((t) => {
                    const checked = selectedTargetIds.includes(t.id);
                    return (
                      <div
                        key={t.id}
                        className={`p-3 rounded-xl border transition flex items-center justify-between gap-2 ${
                          checked
                            ? "bg-[#e89b3c]/10 border-[#e89b3c]/45"
                            : "bg-[#0d1016] border-white/8"
                        }`}
                      >
                        <label className="flex items-center gap-2.5 cursor-pointer min-w-0 flex-1">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => onToggleTargetSelection(t.id)}
                            className="accent-[#e89b3c] w-4 h-4 shrink-0"
                          />
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-white truncate">
                              {t.name}
                            </div>
                            <div className="text-[10px] text-zinc-400 truncate">
                              {targetKindLabel(t.config)}
                            </div>
                          </div>
                        </label>
                        <button
                          onClick={() => onOpenFolder(t.id, t.lastDestSubpath)}
                          title="一键打开目标文件夹"
                          className="p-1.5 rounded-lg bg-white/6 hover:bg-white/14 text-zinc-300 hover:text-amber-200 transition shrink-0"
                        >
                          <FolderOpen className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="space-y-2 pt-2 border-t border-white/8">
              <button
                onClick={onStartSync}
                disabled={isRunning || selectedTargetIds.length === 0}
                className="w-full py-3 rounded-xl bg-gradient-to-r from-[#d98223] to-[#f0a846] hover:from-[#e38e2d] hover:to-[#f7b557] text-[#111318] font-bold text-sm flex items-center justify-center gap-2 transition shadow-lg shadow-amber-500/20 disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {isRunning ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    正在转存与整理...
                  </>
                ) : (
                  <>
                    <Play className="w-4 h-4 fill-current" />
                    立即转存并自动整理
                    {scanResult && scanResult.newFiles > 0
                      ? `（${scanResult.newFiles} 个新文件）`
                      : ""}
                  </>
                )}
              </button>
              <p className="text-[11px] text-center text-zinc-500">
                增量备份保护：已安全转存的文件会自动跳过，绝不重复拷贝
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
