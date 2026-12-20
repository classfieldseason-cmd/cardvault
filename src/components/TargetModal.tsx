import React, { useState } from "react";
import {
  CheckCircle2,
  Cloud,
  FolderOpen,
  Globe,
  HardDrive,
  Loader2,
  Server,
  ShieldCheck,
  Wifi,
  X,
  XCircle,
} from "lucide-react";
import { api } from "../api";
import type { ConnectionTestResult, StorageTarget, TargetConfig } from "../types";

interface TargetModalProps {
  initial?: StorageTarget | null;
  isMobile: boolean;
  onClose: () => void;
  onSaved: (target: StorageTarget) => void;
}

type KindOption = TargetConfig["kind"];

const KIND_TABS: {
  kind: KindOption;
  label: string;
  desc: string;
  icon: React.ReactNode;
}[] = [
  {
    kind: "smb",
    label: "NAS SMB",
    desc: "飞牛 / 群晖 / 威联通",
    icon: <Server className="w-4 h-4" />,
  },
  {
    kind: "cloud_mount",
    label: "网盘挂载",
    desc: "CD2 / Alist / Rclone",
    icon: <Cloud className="w-4 h-4" />,
  },
  {
    kind: "ftp",
    label: "FTP / FTPS",
    desc: "NAS FTP 服务",
    icon: <Wifi className="w-4 h-4" />,
  },
  {
    kind: "web_dav",
    label: "WebDAV",
    desc: "飞牛 / Alist / 坚果云",
    icon: <Globe className="w-4 h-4" />,
  },
  {
    kind: "local",
    label: "本地 / 硬盘",
    desc: "SSD / 已挂载卷",
    icon: <HardDrive className="w-4 h-4" />,
  },
];

const SMB_VENDORS = [
  { id: "fnos", label: "飞牛 fnOS", shareHint: "Photos", subHint: "CameraBackup" },
  { id: "synology", label: "群晖 Synology", shareHint: "photo", subHint: "SDCard" },
  { id: "qnap", label: "威联通 QNAP", shareHint: "Multimedia", subHint: "Camera" },
  { id: "ugreen", label: "绿联 / 极空间", shareHint: "Photos", subHint: "SDCard" },
  { id: "generic", label: "通用 SMB2/3", shareHint: "Shared", subHint: "Camera" },
];

const CLOUD_PROVIDERS = [
  {
    id: "clouddrive2",
    label: "CloudDrive2 (CD2)",
    mountHint: "/Volumes/CloudDrive",
    tip: "配合 CloudDrive2 挂载阿里云盘、115、夸克、百度网盘等，支持挂载点健康检测防误写。",
  },
  {
    id: "alist",
    label: "Alist / OpenList 挂载",
    mountHint: "/Volumes/Alist",
    tip: "配合 Alist + rclone/Mountain Duck 本地挂载使用，也支持直接通过 WebDAV 协议连接。",
  },
  {
    id: "rclone",
    label: "Rclone Mount",
    mountHint: "/Volumes/Rclone",
    tip: "配合 rclone mount --vfs-cache-mode writes 挂载各类对象存储与网盘。",
  },
  {
    id: "raidrive",
    label: "RaiDrive / Mountain Duck",
    mountHint: "Z:\\",
    tip: "Windows 常见网盘映射盘符（如 Z:\\）或 macOS 挂载卷。",
  },
  {
    id: "sync_folder",
    label: "网盘本地同步目录",
    mountHint: "~/Library/CloudStorage/OneDrive",
    tip: "适用于 OneDrive / iCloud Drive / 百度网盘同步空间等本地目录。",
  },
];

function defaultConfigFor(kind: KindOption): TargetConfig {
  switch (kind) {
    case "smb":
      return {
        kind: "smb",
        vendor: "fnos",
        host: "192.168.1.100",
        port: 445,
        share: "Photos",
        subPath: "CameraBackup",
        username: "",
        password: "",
        localMountHint: "",
      };
    case "cloud_mount":
      return {
        kind: "cloud_mount",
        provider: "clouddrive2",
        mountRoot: "",
        subPath: "CameraBackup",
        verifyMountHealth: true,
        directWrite: false,
      };
    case "ftp":
      return {
        kind: "ftp",
        host: "192.168.1.100",
        port: 21,
        basePath: "CameraBackup",
        username: "",
        password: "",
        useTls: false,
        passiveMode: true,
      };
    case "web_dav":
      return {
        kind: "web_dav",
        endpoint: "http://192.168.1.100:5005/dav",
        subPath: "CameraBackup",
        username: "",
        password: "",
        acceptInvalidCerts: true,
      };
    case "local":
      return {
        kind: "local",
        basePath: "",
      };
  }
}

export const TargetModal: React.FC<TargetModalProps> = ({
  initial,
  isMobile,
  onClose,
  onSaved,
}) => {
  const [name, setName] = useState(initial?.name ?? "飞牛 NAS 摄影归档");
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  const [config, setConfig] = useState<TargetConfig>(
    initial?.config ?? defaultConfigFor("smb")
  );
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<ConnectionTestResult | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const switchKind = (kind: KindOption) => {
    setConfig(defaultConfigFor(kind));
    setTestResult(null);
    if (!initial) {
      const defaults: Record<KindOption, string> = {
        smb: "飞牛 NAS 摄影归档",
        cloud_mount: "CloudDrive2 网盘备份",
        ftp: "NAS FTP 照片库",
        web_dav: "NAS WebDAV 归档",
        local: "外置 SSD 归档盘",
      };
      setName(defaults[kind]);
    }
  };

  const buildTargetPayload = (): StorageTarget => ({
    id: initial?.id ?? "",
    name: name.trim(),
    enabled,
    config,
    lastDestSubpath: initial?.lastDestSubpath ?? null,
    lastSyncAt: initial?.lastSyncAt ?? null,
    totalSyncedFiles: initial?.totalSyncedFiles ?? 0,
    totalSyncedBytes: initial?.totalSyncedBytes ?? 0,
  });

  const handleTest = async () => {
    setError(null);
    setTesting(true);
    setTestResult(null);
    try {
      const res = await api.testTargetConnection(buildTargetPayload());
      setTestResult(res);
    } catch (e) {
      setTestResult({
        ok: false,
        latencyMs: 0,
        message: String(e),
        details: null,
      });
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async () => {
    if (!name.trim()) {
      setError("请填写存储目标名称");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const saved = await api.upsertTarget(buildTargetPayload());
      onSaved(saved);
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  };

  const handleBrowse = async (onPicked: (path: string) => void) => {
    try {
      const p = await api.pickFolderDialog("选择存储目录");
      if (p) onPicked(p);
    } catch (e) {
      setError(String(e));
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end md:items-center justify-center bg-black/70 backdrop-blur-sm p-0 md:p-4">
      <div className="w-full max-w-2xl max-h-[92vh] overflow-y-auto rounded-t-2xl md:rounded-2xl bg-[#141821] border border-white/10 shadow-2xl">
        {/* Header */}
        <div className="sticky top-0 z-10 flex items-center justify-between px-5 py-4 bg-[#141821]/95 backdrop-blur border-b border-white/8">
          <div>
            <h2 className="text-base font-semibold text-white">
              {initial ? "编辑存储目标" : "新增备份存储目标"}
            </h2>
            <p className="text-xs text-zinc-400 mt-0.5">
              支持同时启用多个存储目标（例如：飞牛 NAS + 网盘挂载双备份）
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/8 transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-5">
          {/* Storage kind selector */}
          <div>
            <label className="block text-xs font-medium text-zinc-400 mb-2">
              选择存储协议 / 方式
            </label>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
              {KIND_TABS.map((tab) => {
                const active = config.kind === tab.kind;
                return (
                  <button
                    key={tab.kind}
                    type="button"
                    onClick={() => switchKind(tab.kind)}
                    className={`flex flex-col items-start p-2.5 rounded-xl border text-left transition ${
                      active
                        ? "bg-[#e89b3c]/15 border-[#e89b3c]/60 text-amber-200"
                        : "bg-[#1a202c] border-white/8 text-zinc-300 hover:border-white/20"
                    }`}
                  >
                    <div className="flex items-center gap-1.5 font-medium text-xs">
                      {tab.icon}
                      <span>{tab.label}</span>
                    </div>
                    <span className="text-[10px] text-zinc-400 mt-1 line-clamp-1">
                      {tab.desc}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Display name */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                目标显示名称
              </label>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：客厅飞牛 NAS / 阿里云盘挂载"
                className="w-full px-3 py-2 rounded-lg bg-[#0d1016] border border-white/10 text-sm text-white focus:outline-none focus:border-[#e89b3c]"
              />
            </div>
            <label className="flex items-center gap-2 px-3 py-2 rounded-lg bg-[#0d1016] border border-white/10 cursor-pointer select-none h-[38px]">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
                className="accent-[#e89b3c] w-4 h-4"
              />
              <span className="text-xs text-zinc-200">启用自动同步</span>
            </label>
          </div>

          {/* Protocol-specific fields */}
          {config.kind === "smb" && (
            <div className="space-y-4 p-4 rounded-xl bg-[#10141c] border border-white/8">
              <div>
                <label className="block text-xs font-medium text-zinc-400 mb-2">
                  NAS 厂商快捷预设（纯 Rust SMB2/3，macOS / Windows / Android 通用）
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {SMB_VENDORS.map((v) => (
                    <button
                      key={v.id}
                      type="button"
                      onClick={() => {
                        setConfig({
                          ...config,
                          vendor: v.id,
                          share: config.share || v.shareHint,
                          subPath: config.subPath || v.subHint,
                        });
                        if (!initial) setName(`${v.label} 照片备份`);
                      }}
                      className={`px-2.5 py-1 rounded-lg text-xs border transition ${
                        config.vendor === v.id
                          ? "bg-[#e89b3c]/20 border-[#e89b3c]/50 text-amber-200"
                          : "bg-[#171c26] border-white/8 text-zinc-300 hover:border-white/20"
                      }`}
                    >
                      {v.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-xs text-zinc-400 mb-1">
                    NAS IP / 主机名
                  </label>
                  <input
                    value={config.host}
                    onChange={(e) => setConfig({ ...config, host: e.target.value })}
                    placeholder="192.168.1.100 或 fnos.local"
                    className="w-full px-3 py-2 rounded-lg bg-[#0b0e14] border border-white/10 text-sm text-white font-mono-num focus:outline-none focus:border-[#e89b3c]"
                  />
                </div>
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">SMB 端口</label>
                  <input
                    type="number"
                    value={config.port}
                    onChange={(e) =>
                      setConfig({ ...config, port: Number(e.target.value) || 445 })
                    }
                    className="w-full px-3 py-2 rounded-lg bg-[#0b0e14] border border-white/10 text-sm text-white font-mono-num focus:outline-none focus:border-[#e89b3c]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">
                    共享文件夹名 (Share)
                  </label>
                  <input
                    value={config.share}
                    onChange={(e) => setConfig({ ...config, share: e.target.value })}
                    placeholder="例如：Photos 或 photo"
                    className="w-full px-3 py-2 rounded-lg bg-[#0b0e14] border border-white/10 text-sm text-white focus:outline-none focus:border-[#e89b3c]"
                  />
                </div>
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">
                    归档子目录（自动创建）
                  </label>
                  <input
                    value={config.subPath}
                    onChange={(e) => setConfig({ ...config, subPath: e.target.value })}
                    placeholder="例如：CameraBackup"
                    className="w-full px-3 py-2 rounded-lg bg-[#0b0e14] border border-white/10 text-sm text-white focus:outline-none focus:border-[#e89b3c]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">用户名</label>
                  <input
                    value={config.username}
                    onChange={(e) => setConfig({ ...config, username: e.target.value })}
                    placeholder="NAS 账号（留空为匿名）"
                    className="w-full px-3 py-2 rounded-lg bg-[#0b0e14] border border-white/10 text-sm text-white focus:outline-none focus:border-[#e89b3c]"
                  />
                </div>
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">密码</label>
                  <input
                    type="password"
                    value={config.password}
                    onChange={(e) => setConfig({ ...config, password: e.target.value })}
                    placeholder="NAS 登录密码"
                    className="w-full px-3 py-2 rounded-lg bg-[#0b0e14] border border-white/10 text-sm text-white focus:outline-none focus:border-[#e89b3c]"
                  />
                </div>
              </div>

              {!isMobile && (
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">
                    本地已挂载路径提示（可选，填写后「一键打开」秒开本地挂载目录）
                  </label>
                  <div className="flex gap-2">
                    <input
                      value={config.localMountHint ?? ""}
                      onChange={(e) =>
                        setConfig({ ...config, localMountHint: e.target.value })
                      }
                      placeholder="例如：/Volumes/Photos/CameraBackup 或 Z:\CameraBackup"
                      className="flex-1 px-3 py-2 rounded-lg bg-[#0b0e14] border border-white/10 text-xs text-white focus:outline-none focus:border-[#e89b3c]"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        handleBrowse((p) =>
                          setConfig({ ...config, localMountHint: p })
                        )
                      }
                      className="px-3 py-2 rounded-lg bg-white/8 hover:bg-white/14 text-xs text-zinc-200 flex items-center gap-1"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                      浏览
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {config.kind === "cloud_mount" && (
            <div className="space-y-4 p-4 rounded-xl bg-[#10141c] border border-white/8">
              <div>
                <label className="block text-xs font-medium text-zinc-400 mb-2">
                  第三方网盘挂载工具
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {CLOUD_PROVIDERS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        setConfig({
                          ...config,
                          provider: p.id,
                          verifyMountHealth: p.id !== "sync_folder",
                        });
                        if (!initial) setName(`${p.label} 备份`);
                      }}
                      className={`px-2.5 py-1 rounded-lg text-xs border transition ${
                        config.provider === p.id
                          ? "bg-[#e89b3c]/20 border-[#e89b3c]/50 text-amber-200"
                          : "bg-[#171c26] border-white/8 text-zinc-300 hover:border-white/20"
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
                <p className="text-[11px] text-zinc-400 mt-2">
                  {CLOUD_PROVIDERS.find((p) => p.id === config.provider)?.tip}
                </p>
              </div>

              <div>
                <label className="block text-xs text-zinc-400 mb-1">
                  网盘挂载根目录（Mount Root）
                </label>
                <div className="flex gap-2">
                  <input
                    value={config.mountRoot}
                    onChange={(e) => setConfig({ ...config, mountRoot: e.target.value })}
                    placeholder={
                      CLOUD_PROVIDERS.find((p) => p.id === config.provider)?.mountHint ??
                      "/Volumes/CloudDrive"
                    }
                    className="flex-1 px-3 py-2 rounded-lg bg-[#0b0e14] border border-white/10 text-sm text-white focus:outline-none focus:border-[#e89b3c]"
                  />
                  {!isMobile && (
                    <button
                      type="button"
                      onClick={() =>
                        handleBrowse((p) => setConfig({ ...config, mountRoot: p }))
                      }
                      className="px-3 py-2 rounded-lg bg-white/8 hover:bg-white/14 text-xs text-zinc-200 flex items-center gap-1"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                      选择目录
                    </button>
                  )}
                </div>
              </div>

              <div>
                <label className="block text-xs text-zinc-400 mb-1">
                  网盘内归档子路径
                </label>
                <input
                  value={config.subPath}
                  onChange={(e) => setConfig({ ...config, subPath: e.target.value })}
                  placeholder="例如：阿里云盘/摄影原片 或 115/CameraBackup"
                  className="w-full px-3 py-2 rounded-lg bg-[#0b0e14] border border-white/10 text-sm text-white focus:outline-none focus:border-[#e89b3c]"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                <label className="flex items-start gap-2.5 p-3 rounded-lg bg-[#161c26] border border-white/6 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={config.verifyMountHealth}
                    onChange={(e) =>
                      setConfig({ ...config, verifyMountHealth: e.target.checked })
                    }
                    className="accent-[#e89b3c] mt-0.5"
                  />
                  <div>
                    <div className="text-xs font-medium text-zinc-200 flex items-center gap-1">
                      <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                      挂载点防误写保护
                    </div>
                    <p className="text-[11px] text-zinc-400 mt-0.5">
                      检测挂载卷是否在线，防止网盘掉线后误把大文件写入系统盘。
                    </p>
                  </div>
                </label>

                <label className="flex items-start gap-2.5 p-3 rounded-lg bg-[#161c26] border border-white/6 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={config.directWrite}
                    onChange={(e) =>
                      setConfig({ ...config, directWrite: e.target.checked })
                    }
                    className="accent-[#e89b3c] mt-0.5"
                  />
                  <div>
                    <div className="text-xs font-medium text-zinc-200">
                      网盘直写模式（跳过 .part 重命名）
                    </div>
                    <p className="text-[11px] text-zinc-400 mt-0.5">
                      部分网盘挂载对临时文件重命名兼容性较差时开启。
                    </p>
                  </div>
                </label>
              </div>
            </div>
          )}

          {config.kind === "ftp" && (
            <div className="space-y-4 p-4 rounded-xl bg-[#10141c] border border-white/8">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-xs text-zinc-400 mb-1">FTP 主机地址</label>
                  <input
                    value={config.host}
                    onChange={(e) => setConfig({ ...config, host: e.target.value })}
                    placeholder="192.168.1.100"
                    className="w-full px-3 py-2 rounded-lg bg-[#0b0e14] border border-white/10 text-sm text-white font-mono-num focus:outline-none focus:border-[#e89b3c]"
                  />
                </div>
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">端口</label>
                  <input
                    type="number"
                    value={config.port}
                    onChange={(e) =>
                      setConfig({ ...config, port: Number(e.target.value) || 21 })
                    }
                    className="w-full px-3 py-2 rounded-lg bg-[#0b0e14] border border-white/10 text-sm text-white font-mono-num focus:outline-none focus:border-[#e89b3c]"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs text-zinc-400 mb-1">远程根目录</label>
                <input
                  value={config.basePath}
                  onChange={(e) => setConfig({ ...config, basePath: e.target.value })}
                  placeholder="CameraBackup"
                  className="w-full px-3 py-2 rounded-lg bg-[#0b0e14] border border-white/10 text-sm text-white focus:outline-none focus:border-[#e89b3c]"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">用户名</label>
                  <input
                    value={config.username}
                    onChange={(e) => setConfig({ ...config, username: e.target.value })}
                    placeholder="留空为 anonymous"
                    className="w-full px-3 py-2 rounded-lg bg-[#0b0e14] border border-white/10 text-sm text-white focus:outline-none focus:border-[#e89b3c]"
                  />
                </div>
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">密码</label>
                  <input
                    type="password"
                    value={config.password}
                    onChange={(e) => setConfig({ ...config, password: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg bg-[#0b0e14] border border-white/10 text-sm text-white focus:outline-none focus:border-[#e89b3c]"
                  />
                </div>
              </div>

              <div className="flex flex-wrap gap-4 pt-1">
                <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={config.useTls}
                    onChange={(e) => setConfig({ ...config, useTls: e.target.checked })}
                    className="accent-[#e89b3c]"
                  />
                  启用 FTPS (Explicit TLS 加密)
                </label>
                <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={config.passiveMode}
                    onChange={(e) =>
                      setConfig({ ...config, passiveMode: e.target.checked })
                    }
                    className="accent-[#e89b3c]"
                  />
                  被动模式 (PASV，推荐)
                </label>
              </div>
            </div>
          )}

          {config.kind === "web_dav" && (
            <div className="space-y-4 p-4 rounded-xl bg-[#10141c] border border-white/8">
              <div>
                <label className="block text-xs text-zinc-400 mb-1">
                  WebDAV 服务地址（适配飞牛 fnOS / 群晖 / Alist / 坚果云）
                </label>
                <input
                  value={config.endpoint}
                  onChange={(e) => setConfig({ ...config, endpoint: e.target.value })}
                  placeholder="https://nas.local:5006/dav"
                  className="w-full px-3 py-2 rounded-lg bg-[#0b0e14] border border-white/10 text-sm text-white font-mono-num focus:outline-none focus:border-[#e89b3c]"
                />
              </div>

              <div>
                <label className="block text-xs text-zinc-400 mb-1">归档子目录</label>
                <input
                  value={config.subPath}
                  onChange={(e) => setConfig({ ...config, subPath: e.target.value })}
                  placeholder="CameraBackup"
                  className="w-full px-3 py-2 rounded-lg bg-[#0b0e14] border border-white/10 text-sm text-white focus:outline-none focus:border-[#e89b3c]"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">用户名</label>
                  <input
                    value={config.username}
                    onChange={(e) => setConfig({ ...config, username: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg bg-[#0b0e14] border border-white/10 text-sm text-white focus:outline-none focus:border-[#e89b3c]"
                  />
                </div>
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">密码 / 应用专用密码</label>
                  <input
                    type="password"
                    value={config.password}
                    onChange={(e) => setConfig({ ...config, password: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg bg-[#0b0e14] border border-white/10 text-sm text-white focus:outline-none focus:border-[#e89b3c]"
                  />
                </div>
              </div>

              <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={config.acceptInvalidCerts}
                  onChange={(e) =>
                    setConfig({ ...config, acceptInvalidCerts: e.target.checked })
                  }
                  className="accent-[#e89b3c]"
                />
                允许局域网 NAS 自签名 HTTPS 证书
              </label>
            </div>
          )}

          {config.kind === "local" && (
            <div className="space-y-3 p-4 rounded-xl bg-[#10141c] border border-white/8">
              <label className="block text-xs text-zinc-400">
                本地或外置移动硬盘 / 已挂载 NAS 目录
              </label>
              <div className="flex gap-2">
                <input
                  value={config.basePath}
                  onChange={(e) => setConfig({ ...config, basePath: e.target.value })}
                  placeholder="/Volumes/WorkSSD/CameraVault 或 D:\Photos"
                  className="flex-1 px-3 py-2 rounded-lg bg-[#0b0e14] border border-white/10 text-sm text-white focus:outline-none focus:border-[#e89b3c]"
                />
                {!isMobile && (
                  <button
                    type="button"
                    onClick={() =>
                      handleBrowse((p) => setConfig({ ...config, basePath: p }))
                    }
                    className="px-3 py-2 rounded-lg bg-white/8 hover:bg-white/14 text-xs text-zinc-200 flex items-center gap-1"
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                    选择目录
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Connection test feedback */}
          {testResult && (
            <div
              className={`flex items-start gap-2.5 p-3 rounded-xl border text-xs ${
                testResult.ok
                  ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-200"
                  : "bg-rose-500/10 border-rose-500/30 text-rose-200"
              }`}
            >
              {testResult.ok ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              ) : (
                <XCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              )}
              <div className="min-w-0">
                <div className="font-medium">
                  {testResult.message}
                  {testResult.latencyMs > 0 && (
                    <span className="ml-2 font-mono-num text-[11px] opacity-75">
                      ({testResult.latencyMs} ms)
                    </span>
                  )}
                </div>
                {testResult.details && (
                  <div className="text-[11px] opacity-80 mt-0.5 break-all">
                    {testResult.details}
                  </div>
                )}
              </div>
            </div>
          )}

          {error && (
            <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200">
              {error}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="sticky bottom-0 flex items-center justify-between gap-3 px-5 py-4 bg-[#141821]/95 backdrop-blur border-t border-white/8">
          <button
            type="button"
            onClick={handleTest}
            disabled={testing}
            className="px-3.5 py-2 rounded-lg bg-white/8 hover:bg-white/14 text-xs font-medium text-zinc-200 flex items-center gap-1.5 transition disabled:opacity-50"
          >
            {testing ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Wifi className="w-3.5 h-3.5" />
            )}
            测试连接
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-lg text-xs text-zinc-400 hover:text-white hover:bg-white/6 transition"
            >
              取消
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={saving}
              className="px-5 py-2 rounded-lg bg-[#e89b3c] hover:bg-[#f0a94d] text-[#111318] font-semibold text-xs flex items-center gap-1.5 transition disabled:opacity-50"
            >
              {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              保存存储目标
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
