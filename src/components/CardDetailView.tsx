import React from "react";
import {
  ArrowLeft,
  ArrowUpFromLine,
  Check,
  Cpu,
  FolderOpen,
  HardDrive,
  Loader2,
  MemoryStick,
  Play,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import type {
  CardScanResult,
  CardVolume,
  FileTransferEvent,
  StorageTarget,
  SyncProgress,
  TargetRuntimeStatus,
} from "../types";
import {
  formatBytes,
  isPortableTarget,
  isTargetOnline,
  mediaKindBadgeClass,
  sortTargetsByPriority,
  targetAddressSummary,
  targetKindLabel,
} from "../utils/format";
import { LiveProgressCard } from "./LiveProgressCard";

interface CardDetailViewProps {
  card: CardVolume;
  scanResult: CardScanResult | null;
  scanning: boolean;
  targets: StorageTarget[];
  targetStatuses: TargetRuntimeStatus[];
  selectedTargetIds: string[];
  lastUsedTargetIds: string[];
  progress: SyncProgress | null;
  fileEvents: FileTransferEvent[];
  ejecting: boolean;
  onBackHome: () => void;
  onRescan: () => void;
  onSetAsPortableTarget: (card: CardVolume) => void;
  onEjectCard: (card: CardVolume) => Promise<void>;
  onToggleTargetSelection: (targetId: string) => void;
  onStartSync: (cardId: string, targetIds: string[]) => Promise<void>;
  onCancelSync: () => Promise<void>;
  onOpenFolder: (targetId: string, subpath?: string | null) => Promise<void>;
  onGoToTargets: () => void;
}

export const CardDetailView: React.FC<CardDetailViewProps> = ({
  card,
  scanResult,
  scanning,
  targets,
  targetStatuses,
  selectedTargetIds,
  lastUsedTargetIds,
  progress,
  fileEvents,
  ejecting,
  onBackHome,
  onRescan,
  onSetAsPortableTarget,
  onEjectCard,
  onToggleTargetSelection,
  onStartSync,
  onCancelSync,
  onOpenFolder,
  onGoToTargets,
}) => {
  const isRunning =
    progress != null &&
    ["scanning", "organizing", "transferring", "verifying"].includes(
      progress.stage
    );

  const sortedTargets = sortTargetsByPriority(targets, targetStatuses);
  const activeOnlineSelectedIds = selectedTargetIds.filter((id) => {
    const t = targets.find((x) => x.id === id);
    return t != null && isTargetOnline(t, targetStatuses);
  });

  const usedBytes = Math.max(0, card.totalBytes - card.availableBytes);
  const usedPct =
    card.totalBytes > 0
      ? Math.min(100, Math.round((usedBytes / card.totalBytes) * 100))
      : 0;

  return (
    <div className="space-y-5">
      {/* Breadcrumb / Back header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <button
            onClick={onBackHome}
            className="px-3 py-2 rounded-xl bg-white/6 hover:bg-white/12 text-zinc-200 text-xs flex items-center gap-1.5 border border-white/10 transition"
          >
            <ArrowLeft className="w-4 h-4" />
            返回首页
          </button>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-lg font-semibold text-white">{card.name}</h1>
              <span className="text-[11px] px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30">
                {card.cameraBrand}
              </span>
              <span className="text-[11px] text-zinc-500 font-mono-num">
                {card.fileSystem}
              </span>
            </div>
            <p className="text-xs text-zinc-500 font-mono-num mt-0.5 truncate max-w-xl">
              {card.mountPath}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
          <button
            onClick={onRescan}
            disabled={scanning}
            className="px-3 py-2 rounded-xl bg-white/6 hover:bg-white/12 text-zinc-200 text-xs flex items-center gap-1.5 border border-white/8 transition disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${scanning ? "animate-spin" : ""}`} />
            重新扫描 EXIF
          </button>
          {card.isRemovable && !card.isManual && (
            <>
              <button
                onClick={() => onSetAsPortableTarget(card)}
                disabled={isRunning || ejecting}
                title="将此移动硬盘设为优先存储目标，不再作为 SD 卡触发同步"
                className="px-3 py-2 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 text-sky-200 text-xs flex items-center gap-1.5 border border-sky-500/35 transition disabled:opacity-40"
              >
                <HardDrive className="w-3.5 h-3.5" />
                设为移动存储目标
              </button>
              <button
                onClick={() => void onEjectCard(card)}
                disabled={isRunning || ejecting}
                className="px-3 py-2 rounded-xl bg-white/8 hover:bg-white/14 text-zinc-100 text-xs flex items-center gap-1.5 border border-white/12 transition disabled:opacity-40"
              >
                {ejecting ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <ArrowUpFromLine className="w-3.5 h-3.5 text-amber-400" />
                )}
                安全推出
              </button>
            </>
          )}
        </div>
      </div>

      {/* Card capacity banner */}
      {card.totalBytes > 0 && (
        <div className="rounded-2xl bg-[#151a24] border border-white/10 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#e89b3c]/16 border border-[#e89b3c]/35 flex items-center justify-center text-[#e89b3c]">
              <MemoryStick className="w-5 h-5" />
            </div>
            <div className="text-xs">
              <div className="text-zinc-200 font-medium">
                存储卡容量：{formatBytes(usedBytes)} 已用 / 共{" "}
                {formatBytes(card.totalBytes)}（剩余 {formatBytes(card.availableBytes)}）
              </div>
              {card.mediaRoots.length > 0 && (
                <div className="text-[11px] text-zinc-400 font-mono-num mt-0.5">
                  已识别相机目录：{card.mediaRoots.map((r) => `/${r}`).join("  ")}
                </div>
              )}
            </div>
          </div>
          <div className="w-full sm:w-48">
            <div className="h-2 rounded-full bg-black/40 overflow-hidden border border-white/6">
              <div
                className="h-full rounded-full bg-[#e89b3c]"
                style={{ width: `${usedPct}%` }}
              />
            </div>
          </div>
        </div>
      )}

      {/* Live progress card if currently transferring */}
      {isRunning && progress && (
        <LiveProgressCard
          progress={progress}
          fileEvents={fileEvents}
          onCancelSync={onCancelSync}
          onOpenFolder={onOpenFolder}
        />
      )}

      {/* Detail grid: Left EXIF analysis + preview, Right multi-target selector */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-7 rounded-2xl bg-[#151a23] border border-white/10 p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Cpu className="w-4 h-4 text-[#e89b3c]" />
              <h2 className="text-sm font-semibold text-white">
                卡内素材 EXIF 分析与整理预览
              </h2>
            </div>
            {scanning && (
              <span className="text-xs text-amber-300 flex items-center gap-1.5">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                正在解析 EXIF...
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

              {scanResult.sampleFiles.length > 0 && (
                <div className="rounded-xl bg-[#0b0e14] border border-white/6 overflow-hidden">
                  <div className="px-3 py-1.5 border-b border-white/6 text-[11px] text-zinc-400">
                    即将自动整理后的目录预览（共展示前 {Math.min(20, scanResult.sampleFiles.length)} 项）
                  </div>
                  <div className="divide-y divide-white/5 max-h-72 overflow-y-auto">
                    {scanResult.sampleFiles.slice(0, 20).map((f) => (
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
            <div className="text-xs text-zinc-500 py-10 text-center">
              正在读取存储卡文件与 EXIF 元数据...
            </div>
          )}
        </div>

        {/* Right: Multi-target selector & launch */}
        <div className="lg:col-span-5 rounded-2xl bg-[#151a23] border border-white/10 p-5 flex flex-col justify-between gap-4">
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-white flex items-center gap-2">
                <HardDrive className="w-4 h-4 text-[#e89b3c]" />
                同步目标存储（支持多选）
              </h2>
              <button
                onClick={onGoToTargets}
                className="text-[11px] text-amber-300 hover:text-amber-200"
              >
                管理存储 →
              </button>
            </div>

            {targets.length === 0 ? (
              <div className="p-5 rounded-xl bg-[#0d1016] border border-dashed border-white/12 text-center space-y-2">
                <p className="text-xs text-zinc-400">
                  尚未配置 NAS / 网盘挂载 / 本地存储目标
                </p>
                <button
                  onClick={onGoToTargets}
                  className="px-3 py-1.5 rounded-lg bg-[#e89b3c]/20 text-amber-200 text-xs border border-[#e89b3c]/35"
                >
                  去添加存储目标
                </button>
              </div>
            ) : (
              <div className="space-y-2">
                {sortedTargets.map((t) => {
                  const portable = isPortableTarget(t);
                  const online = isTargetOnline(t, targetStatuses);
                  const checked = online && selectedTargetIds.includes(t.id);
                  const wasLastUsed = lastUsedTargetIds.includes(t.id);
                  const status = targetStatuses.find((s) => s.targetId === t.id);

                  return (
                    <div
                      key={t.id}
                      onClick={() => {
                        if (online) onToggleTargetSelection(t.id);
                      }}
                      className={`p-3 rounded-xl border transition flex items-center justify-between gap-2 ${
                        !online
                          ? "bg-[#0b0e14] border-white/5 opacity-50 cursor-not-allowed"
                          : checked
                          ? "cursor-pointer bg-[#e89b3c]/12 border-[#e89b3c]/55"
                          : "cursor-pointer bg-[#0d1016] border-white/8 hover:border-white/20"
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0 flex-1">
                        <div
                          className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${
                            checked
                              ? "bg-[#e89b3c] border-[#e89b3c] text-[#111318]"
                              : "border-white/25"
                          }`}
                        >
                          {checked && <Check className="w-3 h-3 stroke-[3]" />}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-xs font-medium text-white truncate">
                              {t.name}
                            </span>
                            {portable && online && (
                              <span className="text-[9px] px-1.5 py-0.5 rounded bg-emerald-500/18 text-emerald-300 border border-emerald-500/35 flex items-center gap-0.5">
                                <Sparkles className="w-2.5 h-2.5" />
                                移动目标优先 · 已接入
                              </span>
                            )}
                            {portable && !online && (
                              <span className="text-[9px] px-1.5 py-0.5 rounded bg-zinc-700/60 text-zinc-400 border border-white/10">
                                未接入
                              </span>
                            )}
                            {!portable && wasLastUsed && (
                              <span className="text-[9px] px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/30">
                                上次使用
                              </span>
                            )}
                          </div>
                          <div className="text-[10px] text-zinc-400 truncate mt-0.5">
                            {targetKindLabel(t.config)}
                            {status && status.availableBytes > 0
                              ? ` · 可用 ${formatBytes(status.availableBytes)}`
                              : ""}{" "}
                            · {targetAddressSummary(t.config)}
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={!online}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (online) onOpenFolder(t.id, t.lastDestSubpath);
                        }}
                        title="一键打开目标文件夹"
                        className="p-1.5 rounded-lg bg-white/6 hover:bg-white/14 text-zinc-300 hover:text-amber-200 transition shrink-0 disabled:opacity-40"
                      >
                        <FolderOpen className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="space-y-2 pt-3 border-t border-white/8">
            <button
              onClick={() => onStartSync(card.id, activeOnlineSelectedIds)}
              disabled={isRunning || activeOnlineSelectedIds.length === 0}
              className="w-full py-3 rounded-xl bg-gradient-to-r from-[#d98223] to-[#f0a846] hover:from-[#e38e2d] hover:to-[#f7b557] text-[#111318] font-bold text-sm flex items-center justify-center gap-2 transition shadow-lg shadow-amber-500/20 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {isRunning ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  正在高速并发转存与整理...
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
              SMB 长连接复用 + 并发流水线加速，已备份素材自动跳过
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};
