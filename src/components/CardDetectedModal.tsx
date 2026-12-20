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
  X,
  Zap,
} from "lucide-react";
import type { CardVolume, StorageTarget } from "../types";
import {
  formatBytes,
  targetAddressSummary,
  targetKindLabel,
} from "../utils/format";

interface CardDetectedModalProps {
  card: CardVolume;
  targets: StorageTarget[];
  lastUsedTargetIds: string[];
  autoStart: boolean;
  delaySecs: number;
  manualTrigger?: boolean;
  onStartSync: (cardId: string, targetIds: string[]) => Promise<void>;
  onViewDetails: (cardId: string) => void;
  onGoToTargets: () => void;
  onClose: () => void;
}

export const CardDetectedModal: React.FC<CardDetectedModalProps> = ({
  card,
  targets,
  lastUsedTargetIds,
  autoStart,
  delaySecs,
  manualTrigger = false,
  onStartSync,
  onViewDetails,
  onGoToTargets,
  onClose,
}) => {
  // Default selection: lastUsedTargetIds (filtered to existing targets), else enabled targets.
  const initialSelected = useMemo(() => {
    const validLast = lastUsedTargetIds.filter((id) =>
      targets.some((t) => t.id === id)
    );
    if (validLast.length > 0) return validLast;
    const enabled = targets.filter((t) => t.enabled).map((t) => t.id);
    if (enabled.length > 0) return enabled;
    return targets.length > 0 ? [targets[0].id] : [];
  }, [lastUsedTargetIds, targets]);

  const [selectedIds, setSelectedIds] = useState<string[]>(initialSelected);
  const [secondsLeft, setSecondsLeft] = useState<number>(
    Math.max(1, delaySecs || 10)
  );
  const showCountdownSection = !manualTrigger && autoStart;
  const [countdownActive, setCountdownActive] = useState<boolean>(
    showCountdownSection && initialSelected.length > 0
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

  const toggleTarget = (id: string) => {
    setSelectedIds((prev) => {
      const next = prev.includes(id)
        ? prev.filter((x) => x !== id)
        : [...prev, id];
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

  const totalDelay = Math.max(1, delaySecs || 10);
  const progressPct = Math.round(((totalDelay - secondsLeft) / totalDelay) * 100);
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
                  {manualTrigger ? "快速同步 · 选择目标存储" : "检测到新插入的相机 SD 卡"}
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
                        将同步至下方勾选的 {selectedIds.length} 个目标，可随时增减目标或暂停倒计时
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
                  您尚未添加任何备份存储目标（NAS SMB / FTP / WebDAV / 网盘挂载）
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
                {targets.map((target) => {
                  const checked = selectedIds.includes(target.id);
                  const wasLastUsed = lastUsedTargetIds.includes(target.id);
                  return (
                    <button
                      key={target.id}
                      type="button"
                      onClick={() => toggleTarget(target.id)}
                      className={`w-full p-3 rounded-xl border text-left transition flex items-center justify-between gap-3 ${
                        checked
                          ? "bg-[#e89b3c]/12 border-[#e89b3c]/55"
                          : "bg-[#0e1118] border-white/8 hover:border-white/20"
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div
                          className={`w-5 h-5 rounded-md border flex items-center justify-center shrink-0 transition ${
                            checked
                              ? "bg-[#e89b3c] border-[#e89b3c] text-[#111318]"
                              : "bg-transparent border-white/25"
                          }`}
                        >
                          {checked && <Check className="w-3.5 h-3.5 stroke-[3]" />}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-xs font-semibold text-white truncate">
                              {target.name}
                            </span>
                            {wasLastUsed && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                                上次使用
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-zinc-400 truncate mt-0.5">
                            {targetKindLabel(target.config)} ·{" "}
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
