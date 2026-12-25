import React, { useState } from "react";
import {
  ArrowUpFromLine,
  CheckCircle2,
  Cloud,
  FolderOpen,
  Globe,
  HardDrive,
  Loader2,
  Pencil,
  Plus,
  RotateCcw,
  Server,
  Sparkles,
  Trash2,
  Undo2,
  Wifi,
  XCircle,
} from "lucide-react";
import { api } from "../api";
import type {
  ConnectionTestResult,
  StorageTarget,
  TargetRuntimeStatus,
} from "../types";
import {
  formatBytes,
  formatTime,
  isPortableTarget,
  isTargetOnline,
  sortTargetsByPriority,
  targetAddressSummary,
  targetKindLabel,
} from "../utils/format";
import { TargetModal } from "./TargetModal";

interface TargetsViewProps {
  targets: StorageTarget[];
  targetStatuses: TargetRuntimeStatus[];
  isMobile: boolean;
  ejectingTargetId: string | null;
  onRefreshAll: () => Promise<void>;
  onEjectTargetDrive: (target: StorageTarget) => Promise<void>;
  onOpenFolder: (targetId: string, subpath?: string | null) => Promise<void>;
  onToast: (msg: string, tone?: "info" | "success" | "error") => void;
}

function TargetIcon({ target }: { target: StorageTarget }) {
  switch (target.config.kind) {
    case "smb":
      return <Server className="w-5 h-5 text-amber-400" />;
    case "cloud_mount":
      return <Cloud className="w-5 h-5 text-sky-400" />;
    case "ftp":
      return <Wifi className="w-5 h-5 text-emerald-400" />;
    case "web_dav":
      return <Globe className="w-5 h-5 text-violet-400" />;
    case "local":
      return (
        <HardDrive
          className={`w-5 h-5 ${
            target.config.isRemovableDrive ? "text-emerald-400" : "text-zinc-300"
          }`}
        />
      );
  }
}

export const TargetsView: React.FC<TargetsViewProps> = ({
  targets,
  targetStatuses,
  isMobile,
  ejectingTargetId,
  onRefreshAll,
  onEjectTargetDrive,
  onOpenFolder,
  onToast,
}) => {
  const [modalTarget, setModalTarget] = useState<StorageTarget | null | undefined>(
    undefined
  );
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<
    Record<string, ConnectionTestResult>
  >({});

  const sortedTargets = sortTargetsByPriority(targets, targetStatuses);

  const handleToggle = async (target: StorageTarget) => {
    try {
      await api.toggleTarget(target.id, !target.enabled);
      await onRefreshAll();
    } catch (e) {
      onToast(String(e), "error");
    }
  };

  const handleTest = async (target: StorageTarget) => {
    setTestingId(target.id);
    try {
      const res = await api.testTargetConnection(target);
      setTestResults((prev) => ({ ...prev, [target.id]: res }));
      onToast(res.message, res.ok ? "success" : "error");
    } catch (e) {
      onToast(String(e), "error");
    } finally {
      setTestingId(null);
    }
  };

  const handleDeleteOrRevert = async (target: StorageTarget) => {
    const portable = isPortableTarget(target);
    try {
      await api.deleteTarget(target.id);
      await onRefreshAll();
      if (portable) {
        onToast(
          `已取消「${target.name}」的移动存储目标身份，现在可重新作为 SD 卡 / 源设备读取备份`,
          "success"
        );
      } else {
        onToast(`已删除存储目标「${target.name}」`, "info");
      }
    } catch (e) {
      onToast(String(e), "error");
    }
  };

  const handleResetLedger = async (target: StorageTarget) => {
    try {
      await api.clearTargetLedger(target.id);
      onToast(`已清空「${target.name}」的增量去重记录，下次将重新校验`, "info");
    } catch (e) {
      onToast(String(e), "error");
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-white">存储目标</h1>
          <p className="text-xs text-zinc-400 mt-1">
            管理 NAS（飞牛/群晖 SMB、FTP、WebDAV）、移动硬盘与网盘挂载；接入移动存储目标时自动优先同步，未接入时回退到上次使用的 NAS
          </p>
        </div>
        <button
          onClick={() => setModalTarget(null)}
          className="self-start sm:self-auto px-4 py-2.5 rounded-xl bg-[#e89b3c] hover:bg-[#f2a94c] text-[#111318] font-semibold text-xs flex items-center gap-1.5 transition shadow-lg shadow-amber-500/15"
        >
          <Plus className="w-4 h-4" />
          新增存储目标
        </button>
      </div>

      {sortedTargets.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-white/12 bg-[#13171f] p-10 text-center">
          <div className="w-12 h-12 rounded-2xl bg-[#e89b3c]/12 border border-[#e89b3c]/25 mx-auto flex items-center justify-center text-[#e89b3c] mb-4">
            <Server className="w-6 h-6" />
          </div>
          <h3 className="text-sm font-medium text-white">尚未添加备份存储目标</h3>
          <p className="text-xs text-zinc-400 max-w-md mx-auto mt-1.5 leading-relaxed">
            支持局域网 NAS（飞牛 fnOS、群晖 Synology、威联通）SMB2/3、外置移动硬盘（接入优先）、FTP/FTPS、WebDAV，以及 CloudDrive2 / Alist / Rclone 等网盘挂载目录。
          </p>
          <button
            onClick={() => setModalTarget(null)}
            className="mt-5 px-4 py-2 rounded-xl bg-[#e89b3c] text-[#111318] font-semibold text-xs inline-flex items-center gap-1.5 hover:bg-[#f2a94c] transition"
          >
            <Plus className="w-4 h-4" />
            添加第一个存储目标
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {sortedTargets.map((target) => {
            const testRes = testResults[target.id];
            const portable = isPortableTarget(target);
            const online = isTargetOnline(target, targetStatuses);
            const status = targetStatuses.find((s) => s.targetId === target.id);

            return (
              <div
                key={target.id}
                className={`rounded-2xl border p-4 transition ${
                  portable && online && target.enabled
                    ? "bg-[#151d24] border-emerald-500/35"
                    : target.enabled
                    ? "bg-[#151a23] border-white/12"
                    : "bg-[#11141c] border-white/6 opacity-70"
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0">
                    <div className="w-10 h-10 rounded-xl bg-[#1d2432] border border-white/8 flex items-center justify-center shrink-0">
                      <TargetIcon target={target} />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <h3 className="text-sm font-semibold text-white truncate">
                          {target.name}
                        </h3>
                        <span className="text-[10px] px-2 py-0.5 rounded-full bg-white/8 text-zinc-300 border border-white/10">
                          {targetKindLabel(target.config)}
                        </span>
                        {portable && online && (
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/18 text-emerald-300 border border-emerald-500/35 flex items-center gap-1">
                            <Sparkles className="w-2.5 h-2.5" />
                            已接入 · 同步优先
                          </span>
                        )}
                        {portable && status?.online && status?.isReadOnly && (
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/40">
                            已接入但只读（无法写入）
                          </span>
                        )}
                        {portable && !status?.online && (
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-zinc-700/60 text-zinc-400 border border-white/10">
                            未接入
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-zinc-400 font-mono-num truncate mt-1">
                        {targetAddressSummary(target.config)}
                      </p>
                      {portable && online && status && status.totalBytes > 0 && (
                        <p className="text-[11px] text-emerald-300/80 font-mono-num mt-0.5">
                          可用空间 {formatBytes(status.availableBytes)} / 共{" "}
                          {formatBytes(status.totalBytes)}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Enable toggle */}
                  <button
                    onClick={() => handleToggle(target)}
                    title={target.enabled ? "已启用自动同步" : "已暂停"}
                    className={`relative w-10 h-5 rounded-full transition shrink-0 ${
                      target.enabled ? "bg-[#e89b3c]" : "bg-zinc-700"
                    }`}
                  >
                    <span
                      className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white transition-transform ${
                        target.enabled ? "translate-x-5" : "translate-x-0"
                      }`}
                    />
                  </button>
                </div>

                {/* Stats bar */}
                <div className="grid grid-cols-3 gap-2 mt-4 p-2.5 rounded-xl bg-[#0e1117] border border-white/6 text-[11px]">
                  <div>
                    <div className="text-zinc-500">已归档文件</div>
                    <div className="text-zinc-200 font-mono-num font-medium mt-0.5">
                      {target.totalSyncedFiles} 个
                    </div>
                  </div>
                  <div>
                    <div className="text-zinc-500">累计备份量</div>
                    <div className="text-zinc-200 font-mono-num font-medium mt-0.5">
                      {formatBytes(target.totalSyncedBytes)}
                    </div>
                  </div>
                  <div>
                    <div className="text-zinc-500">最近同步</div>
                    <div className="text-zinc-200 font-mono-num font-medium mt-0.5 truncate">
                      {formatTime(target.lastSyncAt)}
                    </div>
                  </div>
                </div>

                {target.lastDestSubpath && (
                  <div className="mt-2.5 text-[11px] text-zinc-400 flex items-center gap-1.5 truncate">
                    <span className="text-zinc-500 shrink-0">最近整理目录：</span>
                    <span className="font-mono-num text-amber-300/90 truncate">
                      {target.lastDestSubpath}
                    </span>
                  </div>
                )}

                {testRes && (
                  <div
                    className={`mt-3 px-3 py-2 rounded-lg text-[11px] flex items-center gap-2 ${
                      testRes.ok
                        ? "bg-emerald-500/10 text-emerald-300 border border-emerald-500/25"
                        : "bg-rose-500/10 text-rose-300 border border-rose-500/25"
                    }`}
                  >
                    {testRes.ok ? (
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    ) : (
                      <XCircle className="w-3.5 h-3.5 shrink-0" />
                    )}
                    <span className="truncate">
                      {testRes.message}
                      {testRes.details ? ` · ${testRes.details}` : ""}
                    </span>
                  </div>
                )}

                {/* Actions */}
                <div className="flex flex-wrap items-center justify-between gap-2 mt-4 pt-3 border-t border-white/6">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      onClick={() => onOpenFolder(target.id, target.lastDestSubpath)}
                      disabled={portable && !online}
                      className="px-3 py-1.5 rounded-lg bg-[#e89b3c]/15 hover:bg-[#e89b3c]/25 text-amber-200 border border-[#e89b3c]/30 text-xs font-medium flex items-center gap-1.5 transition disabled:opacity-40"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                      打开文件夹
                    </button>

                    {portable && online && (
                      <button
                        onClick={() => void onEjectTargetDrive(target)}
                        disabled={ejectingTargetId === target.id}
                        className="px-2.5 py-1.5 rounded-lg bg-white/6 hover:bg-white/12 text-zinc-200 text-xs flex items-center gap-1 transition disabled:opacity-40"
                      >
                        {ejectingTargetId === target.id ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <ArrowUpFromLine className="w-3.5 h-3.5 text-emerald-400" />
                        )}
                        推出
                      </button>
                    )}

                    {!portable && (
                      <button
                        onClick={() => handleTest(target)}
                        disabled={testingId === target.id}
                        className="px-2.5 py-1.5 rounded-lg bg-white/6 hover:bg-white/12 text-zinc-200 text-xs flex items-center gap-1 transition disabled:opacity-50"
                      >
                        {testingId === target.id ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Wifi className="w-3.5 h-3.5" />
                        )}
                        测试
                      </button>
                    )}

                    {portable && (
                      <button
                        onClick={() => void handleDeleteOrRevert(target)}
                        title="取消作为存储目标，恢复为普通可识别的 SD 卡 / 源设备"
                        className="px-2.5 py-1.5 rounded-lg bg-white/5 hover:bg-amber-500/15 text-zinc-300 hover:text-amber-200 border border-white/8 text-[11px] flex items-center gap-1 transition"
                      >
                        <Undo2 className="w-3 h-3" />
                        取消目标（恢复为源设备）
                      </button>
                    )}
                  </div>

                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => handleResetLedger(target)}
                      title="重置增量去重记录"
                      className="p-1.5 rounded-lg text-zinc-400 hover:text-amber-300 hover:bg-white/8 transition"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() => setModalTarget(target)}
                      title="编辑目标"
                      className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/8 transition"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    {!portable && (
                      <button
                        onClick={() => void handleDeleteOrRevert(target)}
                        title="删除目标"
                        className="p-1.5 rounded-lg text-zinc-400 hover:text-rose-400 hover:bg-rose-500/10 transition"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {modalTarget !== undefined && (
        <TargetModal
          initial={modalTarget}
          isMobile={isMobile}
          onClose={() => setModalTarget(undefined)}
          onSaved={async () => {
            setModalTarget(undefined);
            await onRefreshAll();
            onToast("存储目标已保存", "success");
          }}
        />
      )}
    </div>
  );
};
