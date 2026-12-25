import React from "react";
import {
  AlertTriangle,
  ArrowUpFromLine,
  Camera,
  CheckCircle2,
  ChevronRight,
  Clock,
  FolderOpen,
  FolderPlus,
  HardDrive,
  History,
  Loader2,
  MemoryStick,
  Play,
  RefreshCw,
  Settings2,
  ShieldAlert,
  Smartphone,
  Sparkles,
  Trash2,
  Wrench,
  XCircle,
} from "lucide-react";
import type {
  CardVolume,
  ExternalDriveInfo,
  FileTransferEvent,
  StorageTarget,
  SyncHistoryRecord,
  SyncProgress,
  TargetRuntimeStatus,
} from "../types";
import {
  formatBytes,
  formatSpeed,
  formatTime,
  isPortableTarget,
  isTargetOnline,
  stageLabel,
  targetAddressSummary,
} from "../utils/format";
import { LiveProgressCard } from "./LiveProgressCard";

interface HomeViewProps {
  cards: CardVolume[];
  externalDrives: ExternalDriveInfo[];
  targets: StorageTarget[];
  targetStatuses: TargetRuntimeStatus[];
  history: SyncHistoryRecord[];
  progress: SyncProgress | null;
  fileEvents: FileTransferEvent[];
  autoSyncOnInsert: boolean;
  isMobile: boolean;
  ejectingCardId: string | null;
  ejectingTargetId: string | null;
  ejectingDrivePath: string | null;
  onOpenCardDetail: (cardId: string) => void;
  onQuickSyncPrompt: (card: CardVolume) => void;
  onSetAsPortableTarget: (card: CardVolume) => void;
  onSetExternalDriveAsTarget: (drive: ExternalDriveInfo) => void;
  onAddExternalDriveAsSource: (drive: ExternalDriveInfo) => Promise<void>;
  onEjectCard: (card: CardVolume) => Promise<void>;
  onEjectTargetDrive: (target: StorageTarget) => Promise<void>;
  onEjectExternalDrive: (drive: ExternalDriveInfo) => Promise<void>;
  onOpenDiskUtility: () => Promise<void>;
  onOpenLocalPath: (path: string) => Promise<void>;
  onRefreshCards: () => Promise<void>;
  onAddManualFolder: () => Promise<void>;
  onRemoveManualSource: (cardId: string) => Promise<void>;
  onCreateDemo: () => Promise<void>;
  onCancelSync: () => Promise<void>;
  onOpenFolder: (targetId: string, subpath?: string | null) => Promise<void>;
  onGoToTargets: () => void;
  onViewAllHistory: () => void;
}

export const HomeView: React.FC<HomeViewProps> = ({
  cards,
  externalDrives,
  targets,
  targetStatuses,
  history,
  progress,
  fileEvents,
  autoSyncOnInsert,
  isMobile,
  ejectingCardId,
  ejectingTargetId,
  ejectingDrivePath,
  onOpenCardDetail,
  onQuickSyncPrompt,
  onSetAsPortableTarget,
  onSetExternalDriveAsTarget,
  onAddExternalDriveAsSource,
  onEjectCard,
  onEjectTargetDrive,
  onEjectExternalDrive,
  onOpenDiskUtility,
  onOpenLocalPath,
  onRefreshCards,
  onAddManualFolder,
  onRemoveManualSource,
  onCreateDemo,
  onCancelSync,
  onOpenFolder,
  onGoToTargets,
  onViewAllHistory,
}) => {
  const isRunning =
    progress != null &&
    ["scanning", "organizing", "transferring", "verifying"].includes(
      progress.stage
    );

  const onlinePortableTargets = targets.filter(
    (t) => isPortableTarget(t) && isTargetOnline(t, targetStatuses)
  );

  return (
    <div className="space-y-7">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-white tracking-tight">
            首页 · 存储卡与同步概览
          </h1>
          <p className="text-xs text-zinc-400 mt-1">
            插入相机 SD 卡后自动弹窗并倒计时备份；点击任意存储卡可查看 EXIF 分析与整理预览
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

      {/* Active transfer progress (shown only while running) */}
      {isRunning && progress && (
        <LiveProgressCard
          progress={progress}
          fileEvents={fileEvents}
          onCancelSync={onCancelSync}
          onOpenFolder={onOpenFolder}
        />
      )}

      {/* Connected Portable Storage Targets Banner */}
      {onlinePortableTargets.length > 0 && (
        <section className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-emerald-200">
              <HardDrive className="w-4 h-4 text-emerald-400" />
              已接入的移动存储目标（同步优先 · {onlinePortableTargets.length}）
            </div>
            <button
              type="button"
              onClick={onGoToTargets}
              className="text-[11px] text-zinc-400 hover:text-emerald-300 flex items-center gap-1 transition"
            >
              <Settings2 className="w-3 h-3" />
              管理 / 取消目标
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {onlinePortableTargets.map((target) => {
              const status = targetStatuses.find((s) => s.targetId === target.id);
              const isEjecting = ejectingTargetId === target.id;
              return (
                <div
                  key={target.id}
                  className="rounded-2xl border border-emerald-500/35 bg-gradient-to-r from-[#132022] to-[#141a24] p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/35 flex items-center justify-center text-emerald-400 shrink-0">
                      <HardDrive className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-sm font-semibold text-white truncate">
                          {target.name}
                        </span>
                        {target.enabled ? (
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/35 flex items-center gap-1">
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                            已接入 · 同步优先
                          </span>
                        ) : (
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-zinc-700/60 text-zinc-300 border border-white/10">
                            已暂停
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-zinc-400 font-mono-num truncate mt-0.5">
                        {targetAddressSummary(target.config)}
                        {status && status.totalBytes > 0
                          ? ` · 可用 ${formatBytes(status.availableBytes)}`
                          : ""}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => onOpenFolder(target.id, target.lastDestSubpath)}
                      className="px-2.5 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-200 border border-emerald-500/30 text-[11px] font-medium flex items-center gap-1 transition"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                      打开
                    </button>
                    <button
                      type="button"
                      onClick={() => void onEjectTargetDrive(target)}
                      disabled={isRunning || isEjecting}
                      title="安全推出移动硬盘"
                      className="px-2.5 py-1.5 rounded-lg bg-white/6 hover:bg-white/14 text-zinc-200 border border-white/10 text-[11px] font-medium flex items-center gap-1 transition disabled:opacity-40"
                    >
                      {isEjecting ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <ArrowUpFromLine className="w-3 h-3 text-emerald-400" />
                      )}
                      推出
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
          <p className="text-[11px] text-zinc-500">
            此移动硬盘已被记住为优先存储目标，插入时不会触发 SD 卡备份弹窗；插入相机 SD 卡后将优先同步至此硬盘，拔出后自动回退到上次使用的 NAS。
          </p>
        </section>
      )}

      {/* Unassigned External Hard Drives / SSDs (auto-detected so plugging in a portable HDD never has "no reaction") */}
      {externalDrives.length > 0 && (
        <section className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-sky-200">
              <HardDrive className="w-4 h-4 text-sky-400" />
              检测到未配置的外置移动硬盘（{externalDrives.length}）
            </div>
            <span className="text-[11px] text-zinc-500">
              不会自动处理盘内文件，可一键设为优先存储目标
            </span>
          </div>

          <div className="space-y-3">
            {externalDrives.map((drive) => {
              const isEjecting = ejectingDrivePath === drive.mountPath;
              return (
                <div
                  key={drive.mountPath}
                  className={`rounded-2xl border p-4 space-y-3 ${
                    drive.isReadOnly
                      ? "border-amber-500/40 bg-gradient-to-r from-[#211a14] to-[#151822]"
                      : "border-sky-500/35 bg-gradient-to-r from-[#131d29] to-[#151a24]"
                  }`}
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div
                        className={`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 ${
                          drive.isReadOnly
                            ? "bg-amber-500/15 border-amber-500/35 text-amber-400"
                            : "bg-sky-500/15 border-sky-500/35 text-sky-400"
                        }`}
                      >
                        {drive.isReadOnly ? (
                          <ShieldAlert className="w-5 h-5" />
                        ) : (
                          <HardDrive className="w-5 h-5" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-sm font-semibold text-white truncate">
                            {drive.name}
                          </span>
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-white/8 text-zinc-300 font-mono-num">
                            {drive.fileSystem}
                          </span>
                          {drive.isReadOnly ? (
                            <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/40 font-medium">
                              只读挂载（当前无法写入）
                            </span>
                          ) : (
                            <span className="text-[10px] px-2 py-0.5 rounded-full bg-sky-500/18 text-sky-300 border border-sky-500/35">
                              可读写 · 可设为存储目标
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-zinc-400 font-mono-num truncate mt-0.5">
                          {drive.mountPath}
                          {drive.totalBytes > 0
                            ? ` · 可用 ${formatBytes(drive.availableBytes)} / 共 ${formatBytes(drive.totalBytes)}`
                            : ""}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      {!drive.isReadOnly ? (
                        <button
                          type="button"
                          onClick={() => onSetExternalDriveAsTarget(drive)}
                          disabled={isRunning || isEjecting}
                          className="px-3 py-1.5 rounded-lg bg-[#e89b3c] hover:bg-[#f2a94c] text-[#111318] text-xs font-semibold flex items-center gap-1.5 transition shadow-md shadow-amber-500/15 disabled:opacity-40"
                        >
                          <HardDrive className="w-3.5 h-3.5" />
                          设为移动存储目标（优先）
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => void onOpenLocalPath(drive.mountPath)}
                            className="px-2.5 py-1.5 rounded-lg bg-white/8 hover:bg-white/14 text-zinc-100 border border-white/12 text-[11px] font-medium flex items-center gap-1 transition"
                          >
                            <FolderOpen className="w-3.5 h-3.5 text-amber-300" />
                            打开硬盘拷贝资料
                          </button>
                          <button
                            type="button"
                            onClick={() => void onOpenDiskUtility()}
                            className="px-3 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 border border-amber-500/40 text-[11px] font-semibold flex items-center gap-1 transition"
                          >
                            <Wrench className="w-3.5 h-3.5" />
                            打开磁盘工具（转 exFAT）
                          </button>
                        </>
                      )}

                      <button
                        type="button"
                        onClick={() => void onAddExternalDriveAsSource(drive)}
                        disabled={isRunning || isEjecting}
                        title="把此移动硬盘当作备份源来读取照片视频"
                        className="px-2.5 py-1.5 rounded-lg bg-white/6 hover:bg-white/14 text-zinc-200 border border-white/10 text-[11px] font-medium transition disabled:opacity-40"
                      >
                        作为源读取
                      </button>

                      <button
                        type="button"
                        onClick={() => void onEjectExternalDrive(drive)}
                        disabled={isRunning || isEjecting}
                        title="安全推出移动硬盘"
                        className="px-2.5 py-1.5 rounded-lg bg-white/6 hover:bg-white/14 text-zinc-200 border border-white/10 text-[11px] font-medium flex items-center gap-1 transition disabled:opacity-40"
                      >
                        {isEjecting ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <ArrowUpFromLine className="w-3 h-3" />
                        )}
                        推出
                      </button>
                    </div>
                  </div>

                  {drive.isReadOnly && drive.readOnlyReason && (
                    <div className="rounded-xl bg-black/30 border border-amber-500/25 px-3.5 py-2.5 text-[11px] text-amber-100/90 leading-relaxed">
                      <strong className="text-amber-300">为什么不能直接设为写入目标？</strong>{" "}
                      {drive.readOnlyReason}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Section 1: Empty State or Detected SD Card List */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-xs font-semibold text-zinc-200">
            <MemoryStick className="w-4 h-4 text-[#e89b3c]" />
            当前检测到的相机 SD 卡（{cards.length}）
          </div>
          <span className="text-[11px] text-zinc-500 flex items-center gap-1.5">
            <span
              className={`w-2 h-2 rounded-full ${
                autoSyncOnInsert ? "bg-emerald-400 animate-pulse" : "bg-zinc-600"
              }`}
            />
            {autoSyncOnInsert ? "插卡自动弹窗监听中" : "已关闭插卡自动倒计时"}
          </span>
        </div>

        {cards.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-white/12 bg-gradient-to-b from-[#151a24] to-[#11151d] p-9 text-center">
            <div className="w-14 h-14 rounded-2xl bg-[#1c2332] border border-white/10 mx-auto flex items-center justify-center text-[#e89b3c] mb-4 shadow-inner">
              <Camera className="w-7 h-7" />
            </div>
            <h2 className="text-base font-semibold text-white">
              等待插入相机 SD 卡
            </h2>
            <p className="text-xs text-zinc-400 max-w-md mx-auto mt-1.5 leading-relaxed">
              将相机 SD / CFexpress 卡插入电脑读卡器（或安卓 USB-C OTG 读卡器），影匣会自动弹窗识别 Sony / Canon / Nikon / 富士 / 大疆 / GoPro 并 10 秒倒计时同步到上次使用的 NAS / 网盘。
            </p>
            <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
              <button
                onClick={onAddManualFolder}
                className="px-4 py-2.5 rounded-xl bg-white/8 hover:bg-white/14 text-zinc-100 text-xs font-medium inline-flex items-center gap-1.5 transition border border-white/10"
              >
                <FolderPlus className="w-4 h-4 text-amber-400" />
                {isMobile ? "授权选择安卓 SD/OTG 目录" : "手动选择本地目录"}
              </button>
              <button
                onClick={onCreateDemo}
                className="px-4 py-2.5 rounded-xl bg-[#e89b3c]/16 hover:bg-[#e89b3c]/25 text-amber-200 border border-[#e89b3c]/35 text-xs font-medium inline-flex items-center gap-1.5 transition"
              >
                <Sparkles className="w-4 h-4" />
                生成模拟 Sony SD 卡演练
              </button>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
            {cards.map((card) => {
              const usedBytes = Math.max(0, card.totalBytes - card.availableBytes);
              const usedPct =
                card.totalBytes > 0
                  ? Math.min(100, Math.round((usedBytes / card.totalBytes) * 100))
                  : 0;
              return (
                <div
                  key={card.id}
                  onClick={() => onOpenCardDetail(card.id)}
                  className="group cursor-pointer rounded-2xl border border-white/10 hover:border-[#e89b3c]/60 bg-[#151a24] hover:bg-[#19202d] p-4 transition flex flex-col justify-between gap-3 shadow-lg shadow-black/20"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-10 h-10 rounded-xl bg-[#e89b3c]/16 border border-[#e89b3c]/35 flex items-center justify-center text-[#e89b3c] shrink-0">
                          <MemoryStick className="w-5 h-5" />
                        </div>
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-white truncate group-hover:text-amber-100">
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
                          className="p-1.5 rounded-lg text-zinc-500 hover:text-rose-400 hover:bg-rose-500/10"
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
                            className="h-full rounded-full bg-[#e89b3c]/85"
                            style={{ width: `${usedPct}%` }}
                          />
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Card footer actions */}
                  <div className="pt-3 border-t border-white/8 flex items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onQuickSyncPrompt(card);
                        }}
                        disabled={isRunning || ejectingCardId === card.id}
                        className="px-2.5 py-1.5 rounded-lg bg-[#e89b3c]/16 hover:bg-[#e89b3c]/28 text-amber-200 border border-[#e89b3c]/35 text-[11px] font-medium flex items-center gap-1 transition disabled:opacity-40"
                      >
                        <Play className="w-3 h-3 fill-current" />
                        快速同步
                      </button>

                      {card.isRemovable && !card.isManual && (
                        <>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onSetAsPortableTarget(card);
                            }}
                            disabled={isRunning || ejectingCardId === card.id}
                            title="将此移动硬盘设为优先存储目标，不再作为 SD 卡触发同步"
                            className="px-2.5 py-1.5 rounded-lg bg-sky-500/12 hover:bg-sky-500/22 text-sky-200 border border-sky-500/30 text-[11px] font-medium flex items-center gap-1 transition disabled:opacity-40"
                          >
                            <HardDrive className="w-3 h-3" />
                            设为目标
                          </button>

                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void onEjectCard(card);
                            }}
                            disabled={isRunning || ejectingCardId === card.id}
                            title="安全推出存储卡"
                            className="px-2.5 py-1.5 rounded-lg bg-white/6 hover:bg-white/14 text-zinc-200 hover:text-white border border-white/10 text-[11px] font-medium flex items-center gap-1 transition disabled:opacity-40"
                          >
                            {ejectingCardId === card.id ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <ArrowUpFromLine className="w-3 h-3" />
                            )}
                            推出
                          </button>
                        </>
                      )}
                    </div>

                    <span className="text-xs text-zinc-400 group-hover:text-amber-300 flex items-center gap-0.5 transition shrink-0">
                      详情
                      <ChevronRight className="w-4 h-4" />
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Section 2: Recent Past Sync History */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-xs font-semibold text-zinc-200">
            <History className="w-4 h-4 text-[#e89b3c]" />
            往期同步情况
            {history.length > 0 && (
              <span className="text-[11px] font-normal text-zinc-500">
                （共 {history.length} 次）
              </span>
            )}
          </div>
          {history.length > 5 && (
            <button
              onClick={onViewAllHistory}
              className="text-xs text-amber-300 hover:text-amber-200 flex items-center gap-0.5"
            >
              查看全部历史
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {history.length === 0 ? (
          <div className="rounded-2xl bg-[#13171f] border border-white/8 p-7 text-center">
            <p className="text-xs text-zinc-400">
              还没有历史同步记录。完成第一次 SD 卡转存后，每次备份的速率、文件数与目标文件夹直达入口都会展示在这里。
            </p>
          </div>
        ) : (
          <div className="space-y-2.5">
            {history.slice(0, 6).map((rec) => {
              const isOk = rec.status === "completed" && rec.failedFiles === 0;
              const isWarn = rec.status === "completed" && rec.failedFiles > 0;
              return (
                <div
                  key={rec.id}
                  className="rounded-2xl bg-[#141822] border border-white/8 hover:border-white/14 p-4 transition"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                    <div className="flex items-center gap-2.5 min-w-0 flex-wrap">
                      {isOk ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                      ) : isWarn ? (
                        <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                      ) : (
                        <XCircle className="w-4 h-4 text-rose-400 shrink-0" />
                      )}
                      <span className="text-sm font-semibold text-white">
                        {rec.cardName}
                      </span>
                      <span className="text-[10px] px-2 py-0.5 rounded-full bg-white/8 text-zinc-300">
                        {rec.cameraBrand}
                      </span>
                      <span className="text-xs text-zinc-400 truncate">
                        → {rec.targetNames.join("、")}
                      </span>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-[11px] text-zinc-500 font-mono-num flex items-center gap-1">
                        <Clock className="w-3 h-3" />
                        {formatTime(rec.finishedAt)}
                      </span>
                      {rec.primaryTargetId && (
                        <button
                          onClick={() =>
                            onOpenFolder(rec.primaryTargetId!, rec.lastDestSubpath)
                          }
                          className="px-2.5 py-1.5 rounded-lg bg-[#e89b3c]/15 hover:bg-[#e89b3c]/25 text-amber-200 border border-[#e89b3c]/30 text-[11px] font-medium flex items-center gap-1 transition"
                        >
                          <FolderOpen className="w-3.5 h-3.5" />
                          打开文件夹
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[11px] text-zinc-400 font-mono-num">
                    <span>
                      状态：
                      <strong
                        className={
                          isOk
                            ? "text-emerald-300"
                            : isWarn
                            ? "text-amber-300"
                            : "text-rose-300"
                        }
                      >
                        {stageLabel(rec.status)}
                      </strong>
                    </span>
                    <span>
                      新增 <strong className="text-zinc-200">{rec.transferredFiles}</strong>{" "}
                      / 跳过 <strong className="text-zinc-300">{rec.skippedFiles}</strong>
                    </span>
                    <span>
                      数据量 <strong className="text-zinc-200">{formatBytes(rec.transferredBytes)}</strong>
                    </span>
                    <span>
                      平均速率{" "}
                      <strong className="text-amber-300">
                        {formatSpeed(rec.avgSpeedBytesPerSec)}
                      </strong>
                    </span>
                    {rec.lastDestSubpath && (
                      <span className="text-zinc-500 truncate">
                        目录：{rec.lastDestSubpath}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
};
