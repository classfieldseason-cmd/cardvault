import React, { useState } from "react";
import {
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
  Trash2,
  Wifi,
  XCircle,
} from "lucide-react";
import { api } from "../api";
import type { ConnectionTestResult, StorageTarget } from "../types";
import {
  formatBytes,
  formatTime,
  targetAddressSummary,
  targetKindLabel,
} from "../utils/format";
import { TargetModal } from "./TargetModal";

interface TargetsViewProps {
  targets: StorageTarget[];
  isMobile: boolean;
  onRefreshConfig: () => Promise<void>;
  onOpenFolder: (targetId: string, subpath?: string | null) => Promise<void>;
  onToast: (msg: string, tone?: "info" | "success" | "error") => void;
}

function TargetIcon({ kind }: { kind: StorageTarget["config"]["kind"] }) {
  switch (kind) {
    case "smb":
      return <Server className="w-5 h-5 text-amber-400" />;
    case "cloud_mount":
      return <Cloud className="w-5 h-5 text-sky-400" />;
    case "ftp":
      return <Wifi className="w-5 h-5 text-emerald-400" />;
    case "web_dav":
      return <Globe className="w-5 h-5 text-violet-400" />;
    case "local":
      return <HardDrive className="w-5 h-5 text-zinc-300" />;
  }
}

export const TargetsView: React.FC<TargetsViewProps> = ({
  targets,
  isMobile,
  onRefreshConfig,
  onOpenFolder,
  onToast,
}) => {
  const [modalTarget, setModalTarget] = useState<StorageTarget | null | undefined>(
    undefined
  );
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, ConnectionTestResult>>(
    {}
  );

  const handleToggle = async (target: StorageTarget) => {
    try {
      await api.toggleTarget(target.id, !target.enabled);
      await onRefreshConfig();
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

  const handleDelete = async (target: StorageTarget) => {
    try {
      await api.deleteTarget(target.id);
      await onRefreshConfig();
      onToast(`已删除存储目标「${target.name}」`, "info");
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
            配置 NAS SMB（飞牛/群晖等）、FTP/FTPS、WebDAV、第三方网盘挂载或外置硬盘，支持多目标同时备份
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

      {targets.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-white/12 bg-[#13171f] p-10 text-center">
          <div className="w-12 h-12 rounded-2xl bg-[#e89b3c]/12 border border-[#e89b3c]/25 mx-auto flex items-center justify-center text-[#e89b3c] mb-4">
            <Server className="w-6 h-6" />
          </div>
          <h3 className="text-sm font-medium text-white">尚未添加备份存储目标</h3>
          <p className="text-xs text-zinc-400 max-w-md mx-auto mt-1.5 leading-relaxed">
            支持局域网 NAS（飞牛 fnOS、群晖 Synology、威联通）SMB2/3 直连、FTP/FTPS、WebDAV，以及 CloudDrive2 / Alist / Rclone 等网盘挂载目录。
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
          {targets.map((target) => {
            const testRes = testResults[target.id];
            return (
              <div
                key={target.id}
                className={`rounded-2xl border p-4 transition ${
                  target.enabled
                    ? "bg-[#151a23] border-white/12"
                    : "bg-[#11141c] border-white/6 opacity-70"
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0">
                    <div className="w-10 h-10 rounded-xl bg-[#1d2432] border border-white/8 flex items-center justify-center shrink-0">
                      <TargetIcon kind={target.config.kind} />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="text-sm font-semibold text-white truncate">
                          {target.name}
                        </h3>
                        <span className="text-[10px] px-2 py-0.5 rounded-full bg-white/8 text-zinc-300 border border-white/10">
                          {targetKindLabel(target.config)}
                        </span>
                      </div>
                      <p className="text-xs text-zinc-400 font-mono-num truncate mt-1">
                        {targetAddressSummary(target.config)}
                      </p>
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
                  <div className="flex items-center gap-1.5">
                    <button
                      onClick={() => onOpenFolder(target.id, target.lastDestSubpath)}
                      className="px-3 py-1.5 rounded-lg bg-[#e89b3c]/15 hover:bg-[#e89b3c]/25 text-amber-200 border border-[#e89b3c]/30 text-xs font-medium flex items-center gap-1.5 transition"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                      一键打开文件夹
                    </button>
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
                    <button
                      onClick={() => handleDelete(target)}
                      title="删除目标"
                      className="p-1.5 rounded-lg text-zinc-400 hover:text-rose-400 hover:bg-rose-500/10 transition"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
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
            await onRefreshConfig();
            onToast("存储目标已保存", "success");
          }}
        />
      )}
    </div>
  );
};
