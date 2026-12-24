import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Camera,
  Check,
  Clock,
  HardDrive,
  MemoryStick,
  Pause,
  Play,
  Plus,
  Sparkles,
  X,
  Zap,
} from "lucide-react";
import type {
  CardVolume,
  StorageTarget,
  TargetRuntimeStatus,
} from "../types";
import {
  formatBytes,
  isPortableTarget,
  isTargetOnline,
  resolveDefaultTargetSelection,
  sortTargetsByPriority,
  targetAddressSummary,
  targetKindLabel,
} from "../utils/format";

interface CardDetectedModalProps {
  card: CardVolume;
  targets: StorageTarget[];
  targetStatuses: TargetRuntimeStatus[];
  lastUsedTargetIds: string[];
  autoStart: boolean;
  delaySecs: number;
  manualTrigger?: boolean;
  onStartSync: (cardId: string, targetIds: string[]) => Promise<void>;
  onSetAsPortableTarget: (card: CardVolume) => void;
  onViewDetails: (cardId: string) => void;
  onGoToTargets: () => void;
  onClose: () => void;
}

export const CardDetectedModal: React.FC<CardDetectedModalProps> = ({
  card,
  targets,
  targetStatuses,
  lastUsedTargetIds,
  autoStart,
  delaySecs,
  manualTrigger = false,
  onStartSync,
  onSetAsPortableTarget,
  onViewDetails,
  onGoToTargets,
  onClose,
}) => {
  const sortedTargets = useMemo(
    () => sortTargetsByPriority(targets, targetStatuses),
    [targets, targetStatuses]
  );

  // Priority rule: Online portable storage target FIRST -> else lastUsedTargetIds -> else enabled online targets.
  const defaultResolution = useMemo(
    () =>
      resolveDefaultTargetSelection(targets, targetStatuses, lastUsedTargetIds),
    [targets, targetStatuses, lastUsedTargetIds]
  );

  const [selectedIds, setSelectedIds] = useState<string[]>(
    defaultResolution.ids
  );
  const [secondsLeft, setSecondsLeft] = useState<number>(
    Math.max(1, delaySecs || 10)
  );
  const showCountdownSection = !manualTrigger && autoStart;
  const [countdownActive, setCountdownActive] = useState<boolean>(
    showCountdownSection && defaultResolution.ids.length > 0
  );
  const triggeredRef = useRef(false);

  const selectedIdsRef = useRef(selectedIds);
  selectedIdsRef.current = selectedIds;

  useEffect(() => {
    if (!countdownActive || selectedIds.length === 0) return;

    const timer = window.setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          window.clearInterval(timer);
          if (!triggeredRef.current && selectedIdsRef.current.length > 0) {
            triggeredRef.current = true;
            void onStartSync(card.id, selectedIdsRef.current);
          }
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => window.clearInterval(timer);
  }, [countdownActive, selectedIds.length, card.id, onStartSync]);

  const toggleTarget = (target: StorageTarget) => {
    if (!isTargetOnline(target, targetStatuses)) return;
    setSelectedIds((prev) => {
      const next = prev.includes(target.id)
        ? prev.filter((x) => x !== target.id)
        : [...prev, target.id];
      if (next.length === 0) {
        setCountdownActive(false);
      }
      return next;
    });
  };

  const handleManualStart = () => {
    if (selectedIds.length === 0 || triggeredRef.current) return;
    triggeredRef.current = true;
    setCountdownActive(false);
    void onStartSync(card.id, selectedIds);
  };

  const handleConvertToPortableTarget = () => {
    setCountdownActive(false);
    onSetAsPortableTarget(card);
  };

  const totalDelay = Math.max(1, delaySecs || 10);
  const progressPct = Math.round(
    ((totalDelay - secondsLeft) / totalDelay) * 100
  );
  const usedBytes = Math.max(0, card.totalBytes - card.availableBytes);

  return (
    <div className="fixed inset-0 z-50 flex items-end md:items-center justify-center bg-black/75 backdrop-blur-sm p-0 md:p-4">
      <div className="w-full max-w-xl rounded-t-2xl md:rounded-2xl bg-[#141821] border border-[#e89b3c]/45 shadow-2xl overflow-hidden">
        {/* Top amber accent bar */}
        <div className="h-1 bg-[#1f2533] overflow-hidden">
          {countdownActive && (
            <div
              className="h-full bg-gradient-to-r from-[#d4781c] via-[#e89b3c] to-[#ffd27d] transition-all duration-1000 ease-linear"
              style={{ width: `${progressPct}%` }}
            />
          )}
        </div>

        {/* Header */}
        <div className="px-5 py-4 border-b border-white/8 flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-[#e89b3c]/18 border border-[#e89b3c]/40 flex items-center justify-center text-[#e89b3c] shrink-0">
              <MemoryStick className="w-6 h-6" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-base font-semibold text-white">
                  {manualTrigger
                    ? "快速同步 · 选择目标存储"
                    : "检测到新插入的存储设备 / SD 卡"}
                </h2>
                <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30">
                  {card.cameraBrand}
                </span>
              </div>
              <p className="text-xs text-zinc-400 mt-0.5 font-mono-num">
                {card.name} · {card.fileSystem}
                {card.totalBytes > 0
                  ? ` · 已用 ${formatBytes(usedBytes)} / ${formatBytes(card.totalBytes)}`
                  : ""}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/8 transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4">
          {/* Quick Convert Banner for Removable Drives (so users plugging in a portable HDD know immediately what to click!) */}
          {card.isRemovable && !card.isManual && !manualTrigger && (
            <div className="rounded-xl bg-sky-500/8 border border-sky-500/25 px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="text-[11px] text-sky-100/90 leading-relaxed">
                这是你的<strong>移动硬盘</strong>而不是相机卡？点击右侧设为「移动存储目标」，将不处理盘内文件，下次插入自动作为优先备份目标。
              </div>
              <button
                type="button"
                onClick={handleConvertToPortableTarget}
                className="self-start sm:self-auto px-3 py-1.5 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 text-sky-100 border border-sky-400/40 text-xs font-medium flex items-center gap-1.5 shrink-0 transition"
              >
                <HardDrive className="w-3.5 h-3.5" />
                设为移动存储目标
              </button>
            </div>
          )}

          {/* Countdown status banner (only shown for automatic SD card insert trigger) */}
          {showCountdownSection && targets.length > 0 && (
            <div
              className={`rounded-xl border px-4 py-3 flex items-center justify-between gap-3 ${
                countdownActive
                  ? "bg-amber-500/12 border-amber-500/35"
                  : "bg-[#0e1118] border-white/10"
              }`}
            >
              <div className="flex items-center gap-3">
                <div
                  className={`w-9 h-9 rounded-xl flex items-center justify-center font-mono-num font-bold text-base shrink-0 ${
                    countdownActive
                      ? "bg-[#e89b3c] text-[#111318]"
                      : "bg-white/10 text-zinc-400"
                  }`}
                >
                  {countdownActive ? secondsLeft : <Clock className="w-4 h-4" />}
                </div>
                <div className="text-xs">
                  {countdownActive ? (
                    <>
                      <div className="font-semibold text-amber-100 flex items-center gap-1">
                        <Zap className="w-3.5 h-3.5 text-amber-400" />
                        {secondsLeft} 秒后自动开始增量备份与整理
                      </div>
                      <div className="text-[11px] text-amber-200/75 mt-0.5">
                        {defaultResolution.reason === "portable_priority"
                          ? "检测到已接入移动存储目标，已按优先级默认选中（可增减目标）"
                          : `将同步至下方勾选的 ${selectedIds.length} 个目标，可随时增减目标或暂停`}
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="font-medium text-zinc-200">
                        自动倒计时已暂停
                      </div>
                      <div className="text-[11px] text-zinc-400 mt-0.5">
                        请勾选需要同步的目标后点击「立即开始同步」
                      </div>
                    </>
                  )}
                </div>
              </div>

              {selectedIds.length > 0 && (
                <button
                  type="button"
                  onClick={() => setCountdownActive((v) => !v)}
                  className="px-2.5 py-1.5 rounded-lg bg-black/30 hover:bg-black/50 border border-white/12 text-[11px] text-zinc-200 flex items-center gap-1 shrink-0"
                >
                  {countdownActive ? (
                    <>
                      <Pause className="w-3 h-3" />
                      暂停
                    </>
                  ) : (
                    <>
                      <Play className="w-3 h-3" />
                      继续
                    </>
                  )}
                </button>
              )}
            </div>
          )}

          {/* Target multi-select list */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-zinc-300 flex items-center gap-1.5">
                <HardDrive className="w-3.5 h-3.5 text-[#e89b3c]" />
                选择要同步到的存储目标（支持多选）
              </span>
              <span className="text-[11px] text-zinc-500">
                已选 {selectedIds.length} / {targets.length}
              </span>
            </div>

            {targets.length === 0 ? (
              <div className="rounded-xl bg-[#0e1118] border border-dashed border-white/15 p-6 text-center space-y-2">
                <Camera className="w-7 h-7 text-zinc-600 mx-auto" />
                <div className="text-xs text-zinc-300">
                  您尚未添加任何备份存储目标（NAS SMB / FTP / WebDAV / 移动硬盘 / 网盘挂载）
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onGoToTargets();
                  }}
                  className="mt-1 px-3.5 py-2 rounded-lg bg-[#e89b3c] text-[#111318] font-semibold text-xs inline-flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" />
                  去添加存储目标
                </button>
              </div>
            ) : (
              <div className="max-h-60 overflow-y-auto space-y-2 pr-0.5">
                {sortedTargets.map((target) => {
                  const portable = isPortableTarget(target);
                  const online = isTargetOnline(target, targetStatuses);
                  const checked = selectedIds.includes(target.id);
                  const wasLastUsed = lastUsedTargetIds.includes(target.id);
                  const status = targetStatuses.find(
                    (s) => s.targetId === target.id
                  );

                  return (
                    <button
                      key={target.id}
                      type="button"
                      disabled={!online}
                      onClick={() => toggleTarget(target)}
                      className={`w-full p-3 rounded-xl border text-left transition flex items-center justify-between gap-3 ${
                        !online
                          ? "bg-[#0b0e14] border-white/5 opacity-50 cursor-not-allowed"
                          : checked
                          ? "bg-[#e89b3c]/12 border-[#e89b3c]/55"
                          : "bg-[#0e1118] border-white/8 hover:border-white/20"
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div
                          className={`w-5 h-5 rounded-md border flex items-center justify-center shrink-0 transition ${
                            checked && online
                              ? "bg-[#e89b3c] border-[#e89b3c] text-[#111318]"
                              : "bg-transparent border-white/25"
                          }`}
                        >
                          {checked && online && (
                            <Check className="w-3.5 h-3.5 stroke-[3]" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-xs font-semibold text-white truncate">
                              {target.name}
                            </span>
                            {portable && online && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/18 text-emerald-300 border border-emerald-500/35 flex items-center gap-0.5">
                                <Sparkles className="w-2.5 h-2.5" />
                                移动目标优先 · 已接入
                              </span>
                            )}
                            {portable && !online && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-700/60 text-zinc-400 border border-white/10">
                                未接入
                              </span>
                            )}
                            {!portable && wasLastUsed && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/30">
                                上次使用
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-zinc-400 truncate mt-0.5">
                            {targetKindLabel(target.config)}
                            {status && status.availableBytes > 0
                              ? ` · 可用 ${formatBytes(status.availableBytes)}`
                              : ""}{" "}
                            ·{" "}
                            <span className="font-mono-num text-zinc-500">
                              {targetAddressSummary(target.config)}
                            </span>
                          </div>
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-4 bg-[#10141c] border-t border-white/8 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-lg text-xs text-zinc-400 hover:text-white hover:bg-white/6 transition"
            >
              暂不同步
            </button>
            <button
              type="button"
              onClick={() => {
                onClose();
                onViewDetails(card.id);
              }}
              className="px-3 py-2 rounded-lg bg-white/6 hover:bg-white/12 text-xs text-zinc-200 transition"
            >
              查看卡内详情
            </button>
          </div>

          <button
            type="button"
            onClick={handleManualStart}
            disabled={selectedIds.length === 0}
            className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-[#d98223] to-[#f0a846] hover:from-[#e38e2d] hover:to-[#f7b557] text-[#111318] font-bold text-xs flex items-center gap-1.5 transition shadow-lg shadow-amber-500/20 disabled:opacity-40"
          >
            <Play className="w-3.5 h-3.5 fill-current" />
            立即开始同步
            {selectedIds.length > 0 ? `（${selectedIds.length} 个目标）` : ""}
          </button>
        </div>
      </div>
    </div>
  );
};
