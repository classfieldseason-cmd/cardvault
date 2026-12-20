import React from "react";
import {
  AlertTriangle,
  ArrowUpFromLine,
  CheckCircle2,
  FolderOpen,
  Gauge,
  HardDrive,
  Home,
  Loader2,
  Timer,
  XCircle,
} from "lucide-react";
import type { CardVolume, StorageTarget, SyncHistoryRecord } from "../types";
import { formatBytes, formatSpeed, targetKindLabel } from "../utils/format";

interface SyncSummaryModalProps {
  record: SyncHistoryRecord;
  targets: StorageTarget[];
  mountedCard: CardVolume | null;
  ejecting: boolean;
  onEjectCard: (card: CardVolume) => Promise<void>;
  onOpenFolder: (targetId: string, subpath?: string | null) => Promise<void>;
  onDoneGoHome: () => void;
}

export const SyncSummaryModal: React.FC<SyncSummaryModalProps> = ({
  record,
  targets,
  mountedCard,
  ejecting,
  onEjectCard,
  onOpenFolder,
  onDoneGoHome,
}) => {
  const isFullSuccess =
    record.status === "completed" && record.failedFiles === 0;
  const isPartial = record.status === "completed" && record.failedFiles > 0;

  const durationSecs =
    record.transferDurationSecs && record.transferDurationSecs > 0
      ? record.transferDurationSecs
      : Math.max(
          0.1,
          (new Date(record.finishedAt).getTime() -
            new Date(record.startedAt).getTime()) /
            1000
        );

  const durationText =
    durationSecs >= 60
      ? `${Math.floor(durationSecs / 60)} 分 ${Math.round(durationSecs % 60)} 秒`
      : `${durationSecs.toFixed(1)} 秒`;

  const syncedTargets = record.targetIds
    .map((id, i) => {
      const found = targets.find((t) => t.id === id);
      return {
        id,
        name: found?.name ?? record.targetNames[i] ?? "存储目标",
        kindLabel: found ? targetKindLabel(found.config) : "",
        subpath: found?.lastDestSubpath ?? record.lastDestSubpath,
      };
    });

  return (
    <div className="fixed inset-0 z-50 flex items-end md:items-center justify-center bg-black/80 backdrop-blur-sm p-0 md:p-4">
      <div className="w-full max-w-xl rounded-t-2xl md:rounded-2xl bg-[#141821] border border-white/12 shadow-2xl overflow-hidden">
        {/* Hero celebration header */}
        <div
          className={`px-6 pt-7 pb-5 text-center border-b border-white/8 ${
            isFullSuccess
              ? "bg-gradient-to-b from-emerald-500/15 via-emerald-500/5 to-transparent"
              : isPartial
              ? "bg-gradient-to-b from-amber-500/15 via-amber-500/5 to-transparent"
              : "bg-gradient-to-b from-rose-500/15 via-rose-500/5 to-transparent"
          }`}
        >
          <div
            className={`w-14 h-14 rounded-2xl mx-auto flex items-center justify-center border mb-3 ${
              isFullSuccess
                ? "bg-emerald-500/20 border-emerald-400/40 text-emerald-300"
                : isPartial
                ? "bg-amber-500/20 border-amber-400/40 text-amber-300"
                : "bg-rose-500/20 border-rose-400/40 text-rose-300"
            }`}
          >
            {isFullSuccess ? (
              <CheckCircle2 className="w-8 h-8" />
            ) : isPartial ? (
              <AlertTriangle className="w-8 h-8" />
            ) : (
              <XCircle className="w-8 h-8" />
            )}
          </div>

          <h2 className="text-lg font-bold text-white">
            {isFullSuccess
              ? "备份与整理全部完成！"
              : isPartial
              ? "同步已完成（部分文件失败）"
              : record.status === "cancelled"
              ? "同步已手动停止"
              : "同步未能完成"}
          </h2>
          <p className="text-xs text-zinc-400 mt-1">
            {record.cardName}（{record.cameraBrand}）
            {record.transferredFiles === 0 && record.skippedFiles > 0
              ? " · 卡内全部照片此前均已安全备份，本次无需重复拷贝"
              : ""}
          </p>
        </div>

        {/* Settlement KPI Grid */}
        <div className="p-5 space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div className="p-3 rounded-xl bg-[#0d1016] border border-white/8">
              <div className="text-[10px] text-zinc-500">新增转存</div>
              <div className="text-lg font-bold font-mono-num text-emerald-300 mt-0.5">
                {record.transferredFiles}
                <span className="text-xs font-normal text-zinc-400 ml-1">个</span>
              </div>
              <div className="text-[10px] text-zinc-500 mt-0.5">
                跳过 {record.skippedFiles} 个已备份
              </div>
            </div>

            <div className="p-3 rounded-xl bg-[#0d1016] border border-white/8">
              <div className="text-[10px] text-zinc-500">传输数据量</div>
              <div className="text-lg font-bold font-mono-num text-white mt-0.5">
                {formatBytes(record.transferredBytes)}
              </div>
              <div className="text-[10px] text-zinc-500 mt-0.5">
                {record.failedFiles > 0 ? (
                  <span className="text-rose-400">{record.failedFiles} 个失败</span>
                ) : (
                  "零损坏归档"
                )}
              </div>
            </div>

            <div className="p-3 rounded-xl bg-[#0d1016] border border-white/8">
              <div className="text-[10px] text-zinc-500 flex items-center gap-1">
                <Gauge className="w-3 h-3 text-amber-400" />
                平均速率
              </div>
              <div className="text-lg font-bold font-mono-num text-amber-300 mt-0.5">
                {formatSpeed(record.avgSpeedBytesPerSec)}
              </div>
              <div className="text-[10px] text-zinc-500 mt-0.5">纯传输阶段均值</div>
            </div>

            <div className="p-3 rounded-xl bg-[#0d1016] border border-white/8">
              <div className="text-[10px] text-zinc-500 flex items-center gap-1">
                <Timer className="w-3 h-3 text-sky-400" />
                传输耗时
              </div>
              <div className="text-lg font-bold font-mono-num text-sky-200 mt-0.5">
                {durationText}
              </div>
              <div className="text-[10px] text-zinc-500 mt-0.5">
                共 {record.targetIds.length} 个目标
              </div>
            </div>
          </div>

          {/* Synced targets with One-Click Open Folder */}
          <div className="space-y-2">
            <div className="text-xs font-medium text-zinc-300 flex items-center gap-1.5">
              <HardDrive className="w-3.5 h-3.5 text-[#e89b3c]" />
              已同步的目标存储（点击直接打开归档文件夹）
            </div>
            <div className="space-y-2 max-h-44 overflow-y-auto">
              {syncedTargets.map((t) => (
                <div
                  key={t.id}
                  className="p-3 rounded-xl bg-[#0e1118] border border-white/8 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-white truncate">
                      {t.name}
                    </div>
                    <div className="text-[11px] text-zinc-400 font-mono-num truncate mt-0.5">
                      {t.subpath ? `归档至：${t.subpath}` : t.kindLabel}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onOpenFolder(t.id, t.subpath)}
                    className="px-3 py-1.5 rounded-lg bg-[#e89b3c]/18 hover:bg-[#e89b3c]/28 text-amber-200 border border-[#e89b3c]/35 text-xs font-medium flex items-center gap-1.5 shrink-0 transition"
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                    打开文件夹
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* Errors if any */}
          {record.errors.length > 0 && (
            <div className="rounded-xl bg-rose-500/10 border border-rose-500/25 p-3 space-y-1 max-h-28 overflow-y-auto">
              <div className="text-[11px] font-medium text-rose-300">
                失败明细（{record.errors.length}）：
              </div>
              {record.errors.map((err, i) => (
                <div key={i} className="text-[11px] text-rose-200/90 break-all">
                  • {err}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Footer CTA: Eject + Finish & Return Home */}
        <div className="px-5 py-4 bg-[#10141c] border-t border-white/8 flex flex-wrap items-center justify-between gap-2">
          <div>
            {mountedCard && mountedCard.isRemovable && !mountedCard.isManual && (
              <button
                type="button"
                onClick={() => void onEjectCard(mountedCard)}
                disabled={ejecting}
                className="px-4 py-2.5 rounded-xl bg-white/8 hover:bg-white/14 text-zinc-100 border border-white/12 text-xs font-medium flex items-center gap-1.5 transition disabled:opacity-40"
              >
                {ejecting ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <ArrowUpFromLine className="w-3.5 h-3.5 text-amber-400" />
                )}
                安全推出 SD 卡
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={onDoneGoHome}
            className="w-full sm:w-auto px-6 py-2.5 rounded-xl bg-[#e89b3c] hover:bg-[#f2a94c] text-[#111318] font-bold text-xs flex items-center justify-center gap-2 transition shadow-lg shadow-amber-500/20"
          >
            <Home className="w-4 h-4" />
            完成并返回首页
          </button>
        </div>
      </div>
    </div>
  );
};
