import React from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  FolderOpen,
  History,
  Trash2,
  XCircle,
} from "lucide-react";
import type { SyncHistoryRecord } from "../types";
import { formatBytes, formatSpeed, formatTime, stageLabel } from "../utils/format";

interface HistoryViewProps {
  history: SyncHistoryRecord[];
  onClearHistory: () => Promise<void>;
  onOpenFolder: (targetId: string, subpath?: string | null) => Promise<void>;
}

export const HistoryView: React.FC<HistoryViewProps> = ({
  history,
  onClearHistory,
  onOpenFolder,
}) => {
  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-white">转存与整理历史</h1>
          <p className="text-xs text-zinc-400 mt-1">
            查看历史备份记录、传输速率与错误明细，可一键直达目标归档目录
          </p>
        </div>
        {history.length > 0 && (
          <button
            onClick={onClearHistory}
            className="px-3 py-2 rounded-xl bg-white/6 hover:bg-rose-500/15 text-zinc-300 hover:text-rose-300 text-xs flex items-center gap-1.5 transition"
          >
            <Trash2 className="w-3.5 h-3.5" />
            清空记录
          </button>
        )}
      </div>

      {history.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-white/12 bg-[#13171f] p-10 text-center">
          <History className="w-9 h-9 text-zinc-600 mx-auto mb-3" />
          <p className="text-sm text-zinc-300">暂无转存记录</p>
          <p className="text-xs text-zinc-500 mt-1">
            插入相机 SD 卡或使用演练 SD 卡完成一次同步后，记录会显示在这里。
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {history.map((rec) => {
            const isOk = rec.status === "completed" && rec.failedFiles === 0;
            const isWarn = rec.status === "completed" && rec.failedFiles > 0;
            return (
              <div
                key={rec.id}
                className="rounded-2xl bg-[#151a23] border border-white/10 p-4 space-y-3"
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 flex-wrap">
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
                    <span className="text-[11px] px-2 py-0.5 rounded-full bg-white/8 text-zinc-300">
                      {rec.cameraBrand}
                    </span>
                    <span
                      className={`text-[11px] px-2 py-0.5 rounded-full border ${
                        isOk
                          ? "bg-emerald-500/12 text-emerald-300 border-emerald-500/30"
                          : isWarn
                          ? "bg-amber-500/12 text-amber-300 border-amber-500/30"
                          : "bg-rose-500/12 text-rose-300 border-rose-500/30"
                      }`}
                    >
                      {stageLabel(rec.status)}
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    <span className="text-[11px] text-zinc-500 font-mono-num flex items-center gap-1">
                      <Clock className="w-3 h-3" />
                      {formatTime(rec.finishedAt)}
                    </span>
                    {rec.primaryTargetId && (
                      <button
                        onClick={() =>
                          onOpenFolder(rec.primaryTargetId!, rec.lastDestSubpath)
                        }
                        className="px-2.5 py-1.5 rounded-lg bg-[#e89b3c]/15 hover:bg-[#e89b3c]/25 text-amber-200 border border-[#e89b3c]/30 text-xs flex items-center gap-1 transition"
                      >
                        <FolderOpen className="w-3.5 h-3.5" />
                        打开目标文件夹
                      </button>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 p-2.5 rounded-xl bg-[#0d1016] border border-white/6 text-xs">
                  <div>
                    <div className="text-[10px] text-zinc-500">目标存储</div>
                    <div className="text-zinc-200 truncate mt-0.5">
                      {rec.targetNames.join("、")}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-zinc-500">新增转存</div>
                    <div className="text-emerald-300 font-mono-num font-medium mt-0.5">
                      {rec.transferredFiles} 个
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-zinc-500">增量跳过</div>
                    <div className="text-zinc-300 font-mono-num mt-0.5">
                      {rec.skippedFiles} 个
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-zinc-500">传输数据量</div>
                    <div className="text-zinc-200 font-mono-num mt-0.5">
                      {formatBytes(rec.transferredBytes)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-zinc-500">平均速率</div>
                    <div className="text-amber-300 font-mono-num mt-0.5">
                      {formatSpeed(rec.avgSpeedBytesPerSec)}
                    </div>
                  </div>
                </div>

                {rec.lastDestSubpath && (
                  <div className="text-[11px] text-zinc-400 font-mono-num truncate">
                    归档路径：{rec.lastDestSubpath}
                  </div>
                )}

                {rec.errors.length > 0 && (
                  <div className="rounded-xl bg-rose-500/10 border border-rose-500/25 p-2.5 space-y-1">
                    {rec.errors.map((err, i) => (
                      <div key={i} className="text-[11px] text-rose-200 break-all">
                        • {err}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
