import React, { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronRight,
  Cloud,
  Folder,
  FolderOpen,
  FolderPlus,
  Globe,
  HardDrive,
  HelpCircle,
  Home,
  Loader2,
  RefreshCw,
  Server,
  ShieldCheck,
  Wifi,
  X,
  XCircle,
} from "lucide-react";
import { api } from "../api";
import type {
  ConnectionTestResult,
  MountedVolumeInfo,
  RemoteBrowseResult,
  StorageTarget,
  TargetConfig,
} from "../types";
import { formatBytes } from "../utils/format";

export interface PortableDrivePreset {
  name: string;
  mountPath: string;
}

interface TargetModalProps {
  initial?: StorageTarget | null;
  presetPortableCard?: PortableDrivePreset | null;
  isMobile: boolean;
  onClose: () => void;
  onSaved: (target: StorageTarget) => void;
}

type KindOption = TargetConfig["kind"];

const KIND_TABS: {
  kind: KindOption;
  label: string;
  desc: string;
  badge?: string;
  icon: React.ReactNode;
}[] = [
  {
    kind: "smb",
    label: "NAS SMB",
    desc: "飞牛 / 群晖 / 威联通",
    badge: "推荐",
    icon: <Server className="w-4 h-4" />,
  },
  {
    kind: "cloud_mount",
    label: "网盘挂载",
    desc: "CD2 / Alist / 同步盘",
    icon: <Cloud className="w-4 h-4" />,
  },
  {
    kind: "web_dav",
    label: "WebDAV",
    desc: "飞牛 / Alist / 坚果云",
    icon: <Globe className="w-4 h-4" />,
  },
  {
    kind: "ftp",
    label: "FTP / FTPS",
    desc: "NAS FTP 服务",
    icon: <Wifi className="w-4 h-4" />,
  },
  {
    kind: "local",
    label: "本地 / 硬盘",
    desc: "移动 SSD / 已挂载盘",
    icon: <HardDrive className="w-4 h-4" />,
  },
];

const SMB_VENDORS = [
  {
    id: "fnos",
    label: "飞牛 fnOS",
    guide: [
      "打开飞牛网页后台 →「系统设置」→「文件共享协议」→ 开启 SMB 服务。",
      "下方只需填写飞牛的局域网 IP（如 192.168.x.x）和您的飞牛账号密码。",
      "无需手动猜共享名！点「连接并获取目录」即可像文件管理器一样直接点选共享与子文件夹。",
    ],
  },
  {
    id: "synology",
    label: "群晖 Synology",
    guide: [
      "打开群晖 DSM →「控制面板」→「文件服务」→ 勾选「启用 SMB 服务」（建议 SMB2/SMB3）。",
      "填写群晖内网 IP（或 .local 主机名）和 DSM 账号密码。",
      "连接后可直接浏览并点选 photo / home 或任意共享目录。",
    ],
  },
  {
    id: "qnap",
    label: "威联通 QNAP",
    guide: [
      "在 QTS「控制台 → 网络与文件服务 → Win/Mac/NFS」中启用 Microsoft 网络。",
      "输入威联通局域网 IP 与账号密码，连接后直接从列表点选 Multimedia 等共享目录。",
    ],
  },
  {
    id: "ugreen",
    label: "绿联 / 极空间",
    guide: [
      "在绿联 UGOS / 极空间 App 的「文件服务 / Samba」中开启局域网 SMB 共享。",
      "填写局域网 IP、开启 SMB 时设置的账号密码即可自动列出共享文件夹。",
    ],
  },
  {
    id: "generic",
    label: "Windows / 通用 SMB",
    guide: [
      "输入局域网主机 IP（默认端口 445）及账号密码，支持 SMB2 / SMB3 协议。",
      "若需域账号登录，用户名可写成 域名\\用户名；匿名共享可留空账号密码。",
    ],
  },
];

const CLOUD_PROVIDERS = [
  {
    id: "clouddrive2",
    label: "CloudDrive2 (CD2)",
    guide: [
      "请先启动 CloudDrive2 并将阿里云盘 / 115 / 夸克 / 百度网盘挂载到本地卷（如 /Volumes/CloudDrive 或 Z:\\）。",
      "下方会自动列出本机已挂载的网盘卷，点一下即可选中，下一步可直接点选网盘里的子目录。",
    ],
  },
  {
    id: "alist",
    label: "Alist / OpenList 挂载",
    guide: [
      "如果已通过 rclone / Mountain Duck 将 Alist 挂载为本地盘，可在下方直接选择挂载卷。",
      "如果未做本地挂载（或在安卓手机上使用），推荐直接切到上方「WebDAV」标签连接 Alist（如 http://IP:5244/dav）。",
    ],
  },
  {
    id: "rclone",
    label: "Rclone Mount",
    guide: [
      "建议使用 rclone mount --vfs-cache-mode writes 挂载网盘后在下方选择挂载根目录。",
      "默认开启「挂载点防误写保护」，网盘掉线时会自动拦截以防撑爆电脑系统盘。",
    ],
  },
  {
    id: "raidrive",
    label: "RaiDrive / Mountain Duck",
    guide: [
      "在 Windows / macOS 中先通过 RaiDrive 或 Mountain Duck 映射好网盘盘符，然后在下方点选即可。",
    ],
  },
  {
    id: "sync_folder",
    label: "网盘本地同步目录",
    guide: [
      "适用于 iCloud Drive、OneDrive、Google Drive、百度网盘同步空间等本地自动同步文件夹。",
    ],
  },
];

const WEBDAV_PRESETS = [
  { label: "飞牛 fnOS", endpoint: "http://192.168.1.100:5005" },
  { label: "群晖 DSM", endpoint: "http://192.168.1.100:5005" },
  { label: "Alist / OpenList", endpoint: "http://192.168.1.100:5244/dav" },
  { label: "坚果云", endpoint: "https://dav.jianguoyun.com/dav" },
];

function defaultConfigFor(kind: KindOption): TargetConfig {
  switch (kind) {
    case "smb":
      return {
        kind: "smb",
        vendor: "fnos",
        host: "",
        port: 445,
        share: "",
        subPath: "",
        username: "",
        password: "",
        localMountHint: "",
      };
    case "cloud_mount":
      return {
        kind: "cloud_mount",
        provider: "clouddrive2",
        mountRoot: "",
        subPath: "",
        verifyMountHealth: true,
        directWrite: false,
      };
    case "web_dav":
      return {
        kind: "web_dav",
        endpoint: "",
        subPath: "",
        username: "",
        password: "",
        acceptInvalidCerts: true,
      };
    case "ftp":
      return {
        kind: "ftp",
        host: "",
        port: 21,
        basePath: "",
        username: "",
        password: "",
        useTls: false,
        passiveMode: true,
        acceptInvalidCerts: true,
      };
    case "local":
      return {
        kind: "local",
        basePath: "",
        isRemovableDrive: false,
        volumeMountRoot: null,
        volumeName: null,
      };
  }
}

/** Extract initial browse path relative to server/mount root from an existing config. */
function initialBrowsePathFromConfig(cfg: TargetConfig): string {
  switch (cfg.kind) {
    case "smb": {
      const sh = cfg.share.trim().replace(/^\/+|\/+$/g, "");
      const sub = cfg.subPath.trim().replace(/^\/+|\/+$/g, "");
      if (!sh) return "";
      return sub ? `${sh}/${sub}` : sh;
    }
    case "cloud_mount":
      return cfg.subPath.trim().replace(/^\/+|\/+$/g, "");
    case "web_dav":
      return cfg.subPath.trim().replace(/^\/+|\/+$/g, "");
    case "ftp":
      return cfg.basePath.trim().replace(/^\/+|\/+$/g, "");
    case "local":
      return "";
  }
}

/** Apply a chosen remote browse path back into TargetConfig fields cleanly. */
function applyBrowsePathToConfig(cfg: TargetConfig, browsePath: string): TargetConfig {
  const clean = browsePath.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  switch (cfg.kind) {
    case "smb": {
      if (!clean) {
        return { ...cfg, share: "", subPath: "" };
      }
      const idx = clean.indexOf("/");
      if (idx === -1) {
        return { ...cfg, share: clean, subPath: "" };
      }
      return {
        ...cfg,
        share: clean.slice(0, idx),
        subPath: clean.slice(idx + 1),
      };
    }
    case "cloud_mount":
      return { ...cfg, subPath: clean };
    case "web_dav":
      return { ...cfg, subPath: clean };
    case "ftp":
      return { ...cfg, basePath: clean };
    case "local":
      return cfg;
  }
}

function suggestDisplayName(cfg: TargetConfig): string {
  switch (cfg.kind) {
    case "smb": {
      const vLabel =
        SMB_VENDORS.find((v) => v.id === cfg.vendor)?.label ?? "NAS SMB";
      const suffix = cfg.subPath
        ? `${cfg.share}/${cfg.subPath.split("/").pop()}`
        : cfg.share;
      return suffix ? `${vLabel} · ${suffix}` : `${vLabel} 照片备份`;
    }
    case "cloud_mount": {
      const pLabel =
        CLOUD_PROVIDERS.find((p) => p.id === cfg.provider)?.label ?? "网盘挂载";
      const leaf = cfg.subPath
        ? cfg.subPath.split("/").pop()
        : cfg.mountRoot.split(/[\\/]/).filter(Boolean).pop();
      return leaf ? `${pLabel} · ${leaf}` : `${pLabel} 备份`;
    }
    case "web_dav": {
      const leaf = cfg.subPath.split("/").filter(Boolean).pop();
      return leaf ? `WebDAV · ${leaf}` : "WebDAV 照片备份";
    }
    case "ftp": {
      const leaf = cfg.basePath.split("/").filter(Boolean).pop();
      return leaf ? `FTP · ${leaf}` : "NAS FTP 照片备份";
    }
    case "local": {
      const leaf = cfg.basePath.split(/[\\/]/).filter(Boolean).pop();
      if (cfg.isRemovableDrive) {
        const vol = cfg.volumeName || leaf || "移动硬盘";
        return leaf && leaf !== vol ? `移动硬盘 · ${vol}/${leaf}` : `移动硬盘 · ${vol}`;
      }
      return leaf ? `本地目录 · ${leaf}` : "本地 / 外置硬盘备份";
    }
  }
}

export const TargetModal: React.FC<TargetModalProps> = ({
  initial,
  presetPortableCard,
  isMobile,
  onClose,
  onSaved,
}) => {
  const initialConfig: TargetConfig = presetPortableCard
    ? {
        kind: "local",
        basePath: presetPortableCard.mountPath,
        isRemovableDrive: true,
        volumeMountRoot: presetPortableCard.mountPath,
        volumeName: presetPortableCard.name,
      }
    : initial?.config ?? defaultConfigFor("smb");

  const [step, setStep] = useState<1 | 2>(1);
  const [name, setName] = useState(
    initial?.name ??
      (presetPortableCard ? `移动硬盘 · ${presetPortableCard.name}` : "")
  );
  const [nameTouched, setNameTouched] = useState(Boolean(initial?.name));
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  const [config, setConfig] = useState<TargetConfig>(initialConfig);

  // Detected local/cloud mounted volumes for Step 1 quick-pick
  const [mountedVolumes, setMountedVolumes] = useState<MountedVolumeInfo[]>([]);

  // Remote browser state (Step 2)
  const [browsing, setBrowsing] = useState(false);
  const [browseResult, setBrowseResult] = useState<RemoteBrowseResult | null>(null);
  const [browseError, setBrowseError] = useState<string | null>(null);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [showNewFolderInput, setShowNewFolderInput] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [manualShareInput, setManualShareInput] = useState("");

  // Write permission test & save state
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<ConnectionTestResult | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .listMountedVolumes()
      .then(setMountedVolumes)
      .catch(() => {});
  }, []);

  // When opened via "设为移动存储目标" on a detected drive, jump right into browsing that drive!
  useEffect(() => {
    if (presetPortableCard) {
      const presetCfg: TargetConfig = {
        kind: "local",
        basePath: presetPortableCard.mountPath,
        isRemovableDrive: true,
        volumeMountRoot: presetPortableCard.mountPath,
        volumeName: presetPortableCard.name,
      };
      void loadRemotePath("", presetCfg, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [presetPortableCard]);

  const buildTargetPayload = (overrideCfg?: TargetConfig): StorageTarget => {
    const activeCfg = overrideCfg ?? config;
    const finalName = name.trim() || suggestDisplayName(activeCfg);
    return {
      id: initial?.id ?? "",
      name: finalName,
      enabled,
      config: activeCfg,
      lastDestSubpath: initial?.lastDestSubpath ?? null,
      lastSyncAt: initial?.lastSyncAt ?? null,
      totalSyncedFiles: initial?.totalSyncedFiles ?? 0,
      totalSyncedBytes: initial?.totalSyncedBytes ?? 0,
    };
  };

  const switchKind = (kind: KindOption) => {
    const nextCfg = defaultConfigFor(kind);
    setConfig(nextCfg);
    setStep(1);
    setBrowseResult(null);
    setBrowseError(null);
    setTestResult(null);
    setError(null);
    if (!initial) {
      setNameTouched(false);
      setName("");
    }
  };

  const loadRemotePath = async (
    targetPath: string,
    overrideCfg?: TargetConfig,
    advanceToStep2 = false
  ) => {
    setBrowsing(true);
    setBrowseError(null);
    setError(null);
    setTestResult(null);

    const baseCfg = overrideCfg ?? config;
    const syncedCfg =
      baseCfg.kind === "local"
        ? baseCfg
        : applyBrowsePathToConfig(baseCfg, targetPath);

    try {
      const res = await api.browseTargetDirectories(
        buildTargetPayload(syncedCfg),
        targetPath
      );
      setBrowseResult(res);
      const updatedCfg =
        baseCfg.kind === "local"
          ? baseCfg
          : applyBrowsePathToConfig(baseCfg, res.currentPath);
      setConfig(updatedCfg);
      if (!nameTouched) {
        setName(suggestDisplayName(updatedCfg));
      }
      if (advanceToStep2) {
        setStep(2);
      }
    } catch (e) {
      const msg = String(e);
      // If an edited target had a non-existent subfolder, gracefully retry root so user can pick!
      if (advanceToStep2 && targetPath !== "") {
        try {
          const rootRes = await api.browseTargetDirectories(
            buildTargetPayload(baseCfg),
            ""
          );
          setBrowseResult(rootRes);
          const rootCfg =
            baseCfg.kind === "local"
              ? baseCfg
              : applyBrowsePathToConfig(baseCfg, rootRes.currentPath);
          setConfig(rootCfg);
          if (!nameTouched) {
            setName(suggestDisplayName(rootCfg));
          }
          setStep(2);
          return;
        } catch {
          // Fall through to display primary error
        }
      }
      setBrowseError(msg);
      if (!advanceToStep2) {
        setError(msg);
      }
    } finally {
      setBrowsing(false);
    }
  };

  const handleConnectAndBrowse = async () => {
    setError(null);
    setBrowseError(null);

    if (config.kind === "smb" && !config.host.trim()) {
      setError("请先填写 NAS 的内网 IP 或主机名（例如 192.168.1.100）");
      return;
    }
    if (config.kind === "web_dav" && !config.endpoint.trim()) {
      setError("请先填写 WebDAV 服务地址（例如 http://192.168.1.100:5005）");
      return;
    }
    if (config.kind === "ftp" && !config.host.trim()) {
      setError("请先填写 FTP 服务器 IP 或主机名");
      return;
    }
    if (config.kind === "cloud_mount" && !config.mountRoot.trim()) {
      setError("请先选择网盘挂载根目录（点击下方已挂载卷或点「选择目录」）");
      return;
    }
    if (config.kind === "local" && !config.basePath.trim()) {
      setError("请先选择本地或外置硬盘目录");
      return;
    }

    // For Local target, browsing inside basePath lets user inspect/pick or create subfolder cleanly!
    if (config.kind === "local") {
      await loadRemotePath("", config, true);
      return;
    }

    const startPath = initialBrowsePathFromConfig(config);
    await loadRemotePath(startPath, config, true);
  };

  const handleEnterFolder = async (folderPath: string) => {
    if (config.kind === "local") {
      const base = config.basePath.replace(/\/+$/, "");
      const nextLocal = `${base}/${folderPath.split("/").pop()}`;
      const nextCfg: TargetConfig = { ...config, basePath: nextLocal };
      setConfig(nextCfg);
      if (!nameTouched) setName(suggestDisplayName(nextCfg));
      await loadRemotePath("", nextCfg, false);
      return;
    }
    await loadRemotePath(folderPath, config, false);
  };

  const handleGoUp = async () => {
    if (config.kind === "local") {
      const normalized = config.basePath.replace(/\/+$/, "");
      // Don't navigate above the portable drive's own mount root if set
      const minRoot = config.volumeMountRoot?.replace(/\/+$/, "");
      if (minRoot && normalized === minRoot) return;
      const idx = normalized.lastIndexOf("/");
      if (idx > 0) {
        const parentAbs = normalized.slice(0, idx);
        const nextCfg: TargetConfig = { ...config, basePath: parentAbs };
        setConfig(nextCfg);
        if (!nameTouched) setName(suggestDisplayName(nextCfg));
        await loadRemotePath("", nextCfg, false);
      }
      return;
    }
    if (browseResult?.parentPath !== null && browseResult?.parentPath !== undefined) {
      await loadRemotePath(browseResult.parentPath, config, false);
    }
  };

  const handleCreateNewFolder = async () => {
    const folderName = newFolderName.trim().replace(/[/\\]/g, "");
    if (!folderName) return;
    setCreatingFolder(true);
    setError(null);
    try {
      const current = browseResult?.currentPath ?? "";
      const targetPath = current ? `${current}/${folderName}` : folderName;
      await api.createTargetDirectory(buildTargetPayload(), targetPath);
      setNewFolderName("");
      setShowNewFolderInput(false);
      // Enter newly created folder immediately!
      if (config.kind === "local") {
        const base = config.basePath.replace(/\/+$/, "");
        const nextCfg: TargetConfig = {
          ...config,
          basePath: `${base}/${folderName}`,
        };
        setConfig(nextCfg);
        if (!nameTouched) setName(suggestDisplayName(nextCfg));
        await loadRemotePath("", nextCfg, false);
      } else {
        await loadRemotePath(targetPath, config, false);
      }
    } catch (e) {
      setError(`新建文件夹失败：${String(e)}`);
    } finally {
      setCreatingFolder(false);
    }
  };

  const handleEnterManualShare = async () => {
    const sh = manualShareInput.trim().replace(/^\/+|\/+$/g, "");
    if (!sh) return;
    setManualShareInput("");
    await loadRemotePath(sh, config, false);
  };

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
    if (config.kind === "smb" && !config.share.trim()) {
      setError("请先在上方目录列表中点击进入一个 NAS 共享文件夹（如 Photos / home）");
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

  const handleBrowseNative = async (onPicked: (path: string) => void) => {
    try {
      const p = await api.pickFolderDialog("选择目标目录");
      if (p) onPicked(p);
    } catch (e) {
      setError(String(e));
    }
  };

  const breadcrumbs = useMemo(() => {
    const cur = browseResult?.currentPath ?? "";
    if (!cur) return [];
    const segs = cur.split("/").filter(Boolean);
    return segs.map((seg, idx) => ({
      label: seg,
      path: segs.slice(0, idx + 1).join("/"),
    }));
  }, [browseResult]);

  const currentGuideLines = useMemo(() => {
    if (config.kind === "smb") {
      return (
        SMB_VENDORS.find((v) => v.id === config.vendor)?.guide ??
        SMB_VENDORS[0].guide
      );
    }
    if (config.kind === "cloud_mount") {
      return (
        CLOUD_PROVIDERS.find((p) => p.id === config.provider)?.guide ??
        CLOUD_PROVIDERS[0].guide
      );
    }
    if (config.kind === "web_dav") {
      return [
        "填写 NAS 或网盘网关的 WebDAV 地址（例如飞牛 http://IP:5005、群晖 http://IP:5005、Alist http://IP:5244/dav）。",
        "无需手填远程子文件夹，连接后下一步可直接可视化点选或新建目录。",
      ];
    }
    if (config.kind === "ftp") {
      return [
        "在飞牛 / 群晖 / 路由器后台开启 FTP 服务（默认端口 21），填写局域网 IP 和账号密码。",
        "如 NAS 强制加密请勾选「启用 FTPS」，已默认兼容局域网自签名证书。",
      ];
    }
    return [
      "适用于直连电脑的移动 SSD、机械硬盘，或已在 macOS Finder / Windows 资源管理器中挂载好的 NAS 盘符。",
      "点击下方已挂载卷或「选择本地目录」，下一步可继续进入子文件夹或一键新建归档目录。",
    ];
  }, [config]);

  const selectedDestinationPreview = useMemo(() => {
    switch (config.kind) {
      case "smb":
        if (!config.share) return `//${config.host || "..."}（请先点击进入一个共享文件夹）`;
        return config.subPath
          ? `//${config.host}/${config.share}/${config.subPath}`
          : `//${config.host}/${config.share}`;
      case "cloud_mount":
        return config.subPath
          ? `${config.mountRoot}/${config.subPath}`
          : config.mountRoot;
      case "web_dav": {
        const ep = config.endpoint.replace(/\/+$/, "");
        return config.subPath ? `${ep}/${config.subPath}` : `${ep}/`;
      }
      case "ftp":
        return config.basePath
          ? `${config.useTls ? "ftps" : "ftp"}://${config.host}:${config.port}/${config.basePath}`
          : `${config.useTls ? "ftps" : "ftp"}://${config.host}:${config.port}/`;
      case "local":
        return config.basePath;
    }
  }, [config]);

  const canCreateFolderHere =
    config.kind !== "smb" || Boolean(browseResult?.currentPath);

  const canSaveNow = config.kind !== "smb" || Boolean(config.share.trim());

  return (
    <div className="fixed inset-0 z-50 flex items-end md:items-center justify-center bg-black/75 backdrop-blur-sm p-0 md:p-4">
      <div className="w-full max-w-2xl max-h-[92vh] flex flex-col rounded-t-2xl md:rounded-2xl bg-[#141821] border border-white/10 shadow-2xl overflow-hidden">
        {/* Header + 2-Step Wizard Indicator */}
        <div className="shrink-0 px-5 py-4 bg-[#141821] border-b border-white/8 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-base font-semibold text-white">
                {initial ? "编辑备份存储目标" : "添加备份存储目标"}
              </h2>
              <p className="text-xs text-zinc-400 mt-0.5">
                两步完成：先连接存储，再可视化点选或新建目标文件夹
              </p>
            </div>
            <button
              onClick={onClose}
              className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/8 transition"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Step pills */}
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setStep(1)}
              className={`flex items-center gap-2 px-3 py-2 rounded-xl border text-xs transition ${
                step === 1
                  ? "bg-[#e89b3c]/15 border-[#e89b3c]/50 text-amber-200 font-medium"
                  : "bg-[#0f131b] border-white/8 text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <span
                className={`w-5 h-5 rounded-full flex items-center justify-center text-[11px] font-bold ${
                  step > 1
                    ? "bg-emerald-500/20 text-emerald-300"
                    : "bg-[#e89b3c] text-[#111318]"
                }`}
              >
                {step > 1 ? <Check className="w-3 h-3" /> : "1"}
              </span>
              第一步：填写连接信息
            </button>

            <button
              type="button"
              disabled={!browseResult}
              onClick={() => browseResult && setStep(2)}
              className={`flex items-center gap-2 px-3 py-2 rounded-xl border text-xs transition disabled:opacity-45 ${
                step === 2
                  ? "bg-[#e89b3c]/15 border-[#e89b3c]/50 text-amber-200 font-medium"
                  : "bg-[#0f131b] border-white/8 text-zinc-400"
              }`}
            >
              <span
                className={`w-5 h-5 rounded-full flex items-center justify-center text-[11px] font-bold ${
                  step === 2
                    ? "bg-[#e89b3c] text-[#111318]"
                    : "bg-white/10 text-zinc-400"
                }`}
              >
                2
              </span>
              第二步：选择目标文件夹并保存
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {step === 1 && (
            <>
              {/* Storage kind selector */}
              <div>
                <label className="block text-xs font-medium text-zinc-300 mb-2">
                  选择你的存储方式
                </label>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                  {KIND_TABS.map((tab) => {
                    const active = config.kind === tab.kind;
                    return (
                      <button
                        key={tab.kind}
                        type="button"
                        onClick={() => switchKind(tab.kind)}
                        className={`relative flex flex-col items-start p-2.5 rounded-xl border text-left transition ${
                          active
                            ? "bg-[#e89b3c]/15 border-[#e89b3c]/60 text-amber-200"
                            : "bg-[#1a202c] border-white/8 text-zinc-300 hover:border-white/20"
                        }`}
                      >
                        {tab.badge && (
                          <span className="absolute top-1.5 right-1.5 text-[9px] px-1.5 py-0.5 rounded bg-[#e89b3c]/25 text-amber-200">
                            {tab.badge}
                          </span>
                        )}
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

              {/* Contextual Beginner Guide Card */}
              <div className="rounded-xl bg-sky-500/8 border border-sky-500/20 p-3.5 space-y-1.5">
                <div className="flex items-center gap-1.5 text-xs font-medium text-sky-200">
                  <HelpCircle className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                  新手配置指引
                </div>
                <ul className="space-y-1 text-[11px] text-sky-100/80 leading-relaxed">
                  {currentGuideLines.map((line, i) => (
                    <li key={i}>• {line}</li>
                  ))}
                </ul>
              </div>

              {/* SMB Step 1 */}
              {config.kind === "smb" && (
                <div className="space-y-4 p-4 rounded-xl bg-[#10141c] border border-white/8">
                  <div>
                    <label className="block text-xs text-zinc-400 mb-2">
                      你的 NAS 品牌（选择后查看对应指引）
                    </label>
                    <div className="flex flex-wrap gap-1.5">
                      {SMB_VENDORS.map((v) => (
                        <button
                          key={v.id}
                          type="button"
                          onClick={() => setConfig({ ...config, vendor: v.id })}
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
                      <label className="block text-xs text-zinc-300 mb-1">
                        NAS 内网 IP 或主机名 <span className="text-amber-400">*</span>
                      </label>
                      <input
                        value={config.host}
                        onChange={(e) => setConfig({ ...config, host: e.target.value })}
                        placeholder="例如：192.168.1.100（支持直接粘贴 smb:// 地址）"
                        className="w-full px-3 py-2.5 rounded-lg bg-[#0b0e14] border border-white/12 text-sm text-white font-mono-num focus:outline-none focus:border-[#e89b3c]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-zinc-400 mb-1">
                        SMB 端口（默认 445）
                      </label>
                      <input
                        type="number"
                        value={config.port}
                        onChange={(e) =>
                          setConfig({ ...config, port: Number(e.target.value) || 445 })
                        }
                        className="w-full px-3 py-2.5 rounded-lg bg-[#0b0e14] border border-white/12 text-sm text-white font-mono-num focus:outline-none focus:border-[#e89b3c]"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs text-zinc-300 mb-1">
                        NAS 登录用户名
                      </label>
                      <input
                        value={config.username}
                        onChange={(e) =>
                          setConfig({ ...config, username: e.target.value })
                        }
                        placeholder="飞牛 / 群晖登录账号（游客可留空）"
                        className="w-full px-3 py-2.5 rounded-lg bg-[#0b0e14] border border-white/12 text-sm text-white focus:outline-none focus:border-[#e89b3c]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-zinc-300 mb-1">
                        NAS 登录密码
                      </label>
                      <input
                        type="password"
                        value={config.password}
                        onChange={(e) =>
                          setConfig({ ...config, password: e.target.value })
                        }
                        placeholder="输入密码（仅保存在本机）"
                        className="w-full px-3 py-2.5 rounded-lg bg-[#0b0e14] border border-white/12 text-sm text-white focus:outline-none focus:border-[#e89b3c]"
                      />
                    </div>
                  </div>
                </div>
              )}

              {/* CloudMount Step 1 */}
              {config.kind === "cloud_mount" && (
                <div className="space-y-4 p-4 rounded-xl bg-[#10141c] border border-white/8">
                  <div>
                    <label className="block text-xs text-zinc-400 mb-2">
                      第三方网盘挂载方式
                    </label>
                    <div className="flex flex-wrap gap-1.5">
                      {CLOUD_PROVIDERS.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() =>
                            setConfig({
                              ...config,
                              provider: p.id,
                              verifyMountHealth: p.id !== "sync_folder",
                            })
                          }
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
                  </div>

                  {/* Auto-discovered mounted volumes */}
                  {mountedVolumes.length > 0 && (
                    <div>
                      <label className="block text-xs text-zinc-400 mb-2">
                        一键选择本机已检测到的挂载卷 / 网盘同步目录：
                      </label>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {mountedVolumes.map((vol) => {
                          const selected = config.mountRoot === vol.path;
                          return (
                            <button
                              key={vol.path}
                              type="button"
                              onClick={() =>
                                setConfig({
                                  ...config,
                                  mountRoot: vol.path,
                                  verifyMountHealth: vol.fileSystem !== "CloudSync",
                                })
                              }
                              className={`p-2.5 rounded-xl border text-left transition flex items-center justify-between gap-2 ${
                                selected
                                  ? "bg-[#e89b3c]/15 border-[#e89b3c]/60"
                                  : "bg-[#0b0e14] border-white/8 hover:border-white/20"
                              }`}
                            >
                              <div className="min-w-0">
                                <div className="text-xs font-medium text-white truncate">
                                  {vol.name}
                                </div>
                                <div className="text-[10px] text-zinc-500 font-mono-num truncate">
                                  {vol.path}
                                </div>
                              </div>
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-white/8 text-zinc-300 shrink-0">
                                {vol.availableBytes > 0
                                  ? `剩 ${formatBytes(vol.availableBytes)}`
                                  : vol.fileSystem}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div>
                    <label className="block text-xs text-zinc-300 mb-1">
                      网盘挂载根目录 <span className="text-amber-400">*</span>
                    </label>
                    <div className="flex gap-2">
                      <input
                        value={config.mountRoot}
                        onChange={(e) =>
                          setConfig({ ...config, mountRoot: e.target.value })
                        }
                        placeholder="点击上方已挂载卷，或点右侧按钮浏览选择"
                        className="flex-1 px-3 py-2.5 rounded-lg bg-[#0b0e14] border border-white/12 text-sm text-white focus:outline-none focus:border-[#e89b3c]"
                      />
                      {!isMobile && (
                        <button
                          type="button"
                          onClick={() =>
                            handleBrowseNative((p) =>
                              setConfig({ ...config, mountRoot: p })
                            )
                          }
                          className="px-3.5 py-2 rounded-lg bg-white/10 hover:bg-white/16 text-xs text-white flex items-center gap-1.5 shrink-0"
                        >
                          <FolderOpen className="w-4 h-4 text-amber-400" />
                          选择目录
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* WebDAV Step 1 */}
              {config.kind === "web_dav" && (
                <div className="space-y-4 p-4 rounded-xl bg-[#10141c] border border-white/8">
                  <div>
                    <label className="block text-xs text-zinc-400 mb-2">
                      常见 WebDAV 地址模板（点击快速填入后修改 IP）
                    </label>
                    <div className="flex flex-wrap gap-1.5">
                      {WEBDAV_PRESETS.map((p) => (
                        <button
                          key={p.label}
                          type="button"
                          onClick={() =>
                            setConfig({ ...config, endpoint: p.endpoint })
                          }
                          className="px-2.5 py-1 rounded-lg text-xs bg-[#171c26] hover:bg-[#222a3a] border border-white/10 text-zinc-300 transition"
                        >
                          {p.label}{" "}
                          <span className="text-zinc-500 font-mono-num text-[10px]">
                            ({p.endpoint.replace(/^https?:\/\//, "")})
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs text-zinc-300 mb-1">
                      WebDAV 服务地址 <span className="text-amber-400">*</span>
                    </label>
                    <input
                      value={config.endpoint}
                      onChange={(e) =>
                        setConfig({ ...config, endpoint: e.target.value })
                      }
                      placeholder="例如：http://192.168.1.100:5005 或 http://192.168.1.100:5244/dav"
                      className="w-full px-3 py-2.5 rounded-lg bg-[#0b0e14] border border-white/12 text-sm text-white font-mono-num focus:outline-none focus:border-[#e89b3c]"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs text-zinc-300 mb-1">用户名</label>
                      <input
                        value={config.username}
                        onChange={(e) =>
                          setConfig({ ...config, username: e.target.value })
                        }
                        placeholder="WebDAV 登录账号"
                        className="w-full px-3 py-2.5 rounded-lg bg-[#0b0e14] border border-white/12 text-sm text-white focus:outline-none focus:border-[#e89b3c]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-zinc-300 mb-1">
                        密码 / 应用密码
                      </label>
                      <input
                        type="password"
                        value={config.password}
                        onChange={(e) =>
                          setConfig({ ...config, password: e.target.value })
                        }
                        className="w-full px-3 py-2.5 rounded-lg bg-[#0b0e14] border border-white/12 text-sm text-white focus:outline-none focus:border-[#e89b3c]"
                      />
                    </div>
                  </div>

                  <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={config.acceptInvalidCerts}
                      onChange={(e) =>
                        setConfig({
                          ...config,
                          acceptInvalidCerts: e.target.checked,
                        })
                      }
                      className="accent-[#e89b3c]"
                    />
                    允许局域网 NAS 自签名 HTTPS 证书（推荐开启）
                  </label>
                </div>
              )}

              {/* FTP Step 1 */}
              {config.kind === "ftp" && (
                <div className="space-y-4 p-4 rounded-xl bg-[#10141c] border border-white/8">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="sm:col-span-2">
                      <label className="block text-xs text-zinc-300 mb-1">
                        FTP 服务器 IP / 主机名 <span className="text-amber-400">*</span>
                      </label>
                      <input
                        value={config.host}
                        onChange={(e) => setConfig({ ...config, host: e.target.value })}
                        placeholder="例如：192.168.1.100"
                        className="w-full px-3 py-2.5 rounded-lg bg-[#0b0e14] border border-white/12 text-sm text-white font-mono-num focus:outline-none focus:border-[#e89b3c]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-zinc-400 mb-1">端口 (21)</label>
                      <input
                        type="number"
                        value={config.port}
                        onChange={(e) =>
                          setConfig({ ...config, port: Number(e.target.value) || 21 })
                        }
                        className="w-full px-3 py-2.5 rounded-lg bg-[#0b0e14] border border-white/12 text-sm text-white font-mono-num focus:outline-none focus:border-[#e89b3c]"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs text-zinc-300 mb-1">用户名</label>
                      <input
                        value={config.username}
                        onChange={(e) =>
                          setConfig({ ...config, username: e.target.value })
                        }
                        placeholder="NAS 账号（留空为 anonymous）"
                        className="w-full px-3 py-2.5 rounded-lg bg-[#0b0e14] border border-white/12 text-sm text-white focus:outline-none focus:border-[#e89b3c]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-zinc-300 mb-1">密码</label>
                      <input
                        type="password"
                        value={config.password}
                        onChange={(e) =>
                          setConfig({ ...config, password: e.target.value })
                        }
                        className="w-full px-3 py-2.5 rounded-lg bg-[#0b0e14] border border-white/12 text-sm text-white focus:outline-none focus:border-[#e89b3c]"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-4 pt-1">
                    <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={config.useTls}
                        onChange={(e) =>
                          setConfig({ ...config, useTls: e.target.checked })
                        }
                        className="accent-[#e89b3c]"
                      />
                      启用 FTPS (TLS 加密)
                    </label>
                    <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={config.acceptInvalidCerts ?? true}
                        onChange={(e) =>
                          setConfig({
                            ...config,
                            acceptInvalidCerts: e.target.checked,
                          })
                        }
                        className="accent-[#e89b3c]"
                      />
                      允许局域网自签名证书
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
                      被动模式 (PASV)
                    </label>
                  </div>
                </div>
              )}

              {/* Local Step 1 */}
              {config.kind === "local" && (
                <div className="space-y-4 p-4 rounded-xl bg-[#10141c] border border-white/8">
                  {mountedVolumes.length > 0 && (
                    <div>
                      <label className="block text-xs text-zinc-400 mb-2">
                        快捷选择外置硬盘 / 已挂载卷：
                      </label>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {mountedVolumes.map((vol) => (
                          <button
                            key={vol.path}
                            type="button"
                            onClick={() =>
                              setConfig({
                                kind: "local",
                                basePath: vol.path,
                                isRemovableDrive: !vol.likelyCloudOrNas,
                                volumeMountRoot: vol.path,
                                volumeName: vol.name,
                              })
                            }
                            className={`p-2.5 rounded-xl border text-left transition flex items-center justify-between gap-2 ${
                              config.basePath === vol.path
                                ? "bg-[#e89b3c]/15 border-[#e89b3c]/60"
                                : "bg-[#0b0e14] border-white/8 hover:border-white/20"
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="text-xs font-medium text-white truncate">
                                  {vol.name}
                                </span>
                                {vol.isReadOnly && (
                                  <span className="text-[9px] px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300 border border-rose-500/35 shrink-0">
                                    只读
                                  </span>
                                )}
                              </div>
                              <div className="text-[10px] text-zinc-500 font-mono-num truncate">
                                {vol.path}
                              </div>
                            </div>
                            <span className="text-[10px] text-zinc-400 shrink-0">
                              {vol.availableBytes > 0
                                ? `剩 ${formatBytes(vol.availableBytes)}`
                                : vol.fileSystem}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {mountedVolumes.some(
                    (v) =>
                      v.isReadOnly &&
                      (config.basePath === v.path ||
                        config.basePath.startsWith(`${v.path}/`))
                  ) && (
                    <div className="rounded-xl bg-amber-500/10 border border-amber-500/35 p-3 text-xs text-amber-200 space-y-1">
                      <div className="font-semibold flex items-center gap-1.5">
                        <AlertCircle className="w-4 h-4 text-amber-400 shrink-0" />
                        该硬盘当前为只读状态（常见于 Windows NTFS 盘插在 macOS 上）
                      </div>
                      <p className="text-[11px] text-amber-200/85 leading-relaxed">
                        macOS 原生无法往 NTFS 分区写入备份照片。建议备份资料后用「磁盘工具」格式化为 <strong>exFAT</strong>（Mac/Windows 通用），或安装 NTFS 写入驱动（如 Paragon / Tuxera / Mounty）。
                      </p>
                    </div>
                  )}

                  <div>
                    <label className="block text-xs text-zinc-300 mb-1">
                      本地或外置目标文件夹 <span className="text-amber-400">*</span>
                    </label>
                    <div className="flex gap-2">
                      <input
                        value={config.basePath}
                        onChange={(e) =>
                          setConfig({ ...config, basePath: e.target.value })
                        }
                        placeholder="点击右侧按钮选择本机或移动硬盘目录"
                        className="flex-1 px-3 py-2.5 rounded-lg bg-[#0b0e14] border border-white/12 text-sm text-white focus:outline-none focus:border-[#e89b3c]"
                      />
                      {!isMobile && (
                        <button
                          type="button"
                          onClick={() =>
                            handleBrowseNative((p) => {
                              const isExternal =
                                p.startsWith("/Volumes/") ||
                                (/^[A-Za-z]:\\/.test(p) && !p.toUpperCase().startsWith("C:\\"));
                              setConfig({
                                ...config,
                                basePath: p,
                                isRemovableDrive: isExternal
                                  ? true
                                  : config.isRemovableDrive,
                              });
                            })
                          }
                          className="px-3.5 py-2 rounded-lg bg-white/10 hover:bg-white/16 text-xs text-white flex items-center gap-1.5 shrink-0"
                        >
                          <FolderOpen className="w-4 h-4 text-amber-400" />
                          选择文件夹
                        </button>
                      )}
                    </div>
                  </div>

                  <label className="flex items-start gap-2.5 p-3 rounded-xl bg-[#161c26] border border-white/8 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(config.isRemovableDrive)}
                      onChange={(e) =>
                        setConfig({
                          ...config,
                          isRemovableDrive: e.target.checked,
                        })
                      }
                      className="accent-[#e89b3c] mt-0.5"
                    />
                    <div className="text-xs">
                      <div className="text-zinc-200 font-medium">
                        标记为「移动硬盘存储目标」（推荐外置 SSD / 移动硬盘开启）
                      </div>
                      <p className="text-[11px] text-zinc-400 mt-0.5">
                        开启后：① 下次插入直接作为存储目标显示，绝不触发 SD 卡备份弹窗；② 接入时优先作为默认同步目标；③ 随时可在「存储目标」页取消恢复为普通设备。
                      </p>
                    </div>
                  </label>
                </div>
              )}

              {/* Connection diagnostic card on Step 1 failure */}
              {browseError && (
                <div className="rounded-xl bg-rose-500/10 border border-rose-500/35 p-3.5 space-y-2.5 text-xs text-rose-200">
                  <div className="flex items-start gap-2 font-medium">
                    <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                    <span className="break-all">{browseError}</span>
                  </div>
                  {browseError.includes("本地网络") && (
                    <div className="pl-6">
                      <button
                        type="button"
                        onClick={() => api.openLocalNetworkSettings()}
                        className="px-3 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-amber-100 font-medium text-xs transition"
                      >
                        一键打开 macOS「隐私与安全性 → 本地网络」设置
                      </button>
                    </div>
                  )}
                  <div className="text-[11px] text-rose-200/80 pl-6 space-y-0.5">
                    <div>排查建议：</div>
                    <div>1. 确认设备与 NAS 处于同一 Wi-Fi / 局域网，且 IP 地址填写正确；</div>
                    <div>2. macOS 15+ 需允许 CardVault 访问「本地网络」（系统设置 → 隐私与安全性 → 本地网络）；</div>
                    <div>3. 确认 NAS 后台已开启对应协议（SMB / FTP / WebDAV）并允许该账号访问；</div>
                    {config.kind === "smb" && (
                      <div>
                        4. 如果您在 macOS 访达 (Finder) 中已经挂载了该 NAS，也可以直接切到「本地 / 硬盘」选择 `/Volumes/...` 挂载卷，同样稳定高速！
                      </div>
                    )}
                  </div>
                </div>
              )}
            </>
          )}

          {/* STEP 2: Visual Remote Directory Browser & Save */}
          {step === 2 && (
            <>
              {/* Connected status + Current selected destination */}
              <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/30 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-emerald-300">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    已成功连接并读取目录
                    {browseResult && browseResult.latencyMs > 0 && (
                      <span className="font-mono-num text-[11px] opacity-80">
                        ({browseResult.latencyMs} ms)
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-white font-mono-num mt-1 truncate">
                    当前归档目录：{selectedDestinationPreview}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setStep(1)}
                  className="self-start sm:self-auto px-2.5 py-1.5 rounded-lg bg-black/25 hover:bg-black/40 text-[11px] text-zinc-200 border border-white/10 shrink-0"
                >
                  修改连接参数
                </button>
              </div>

              {/* Remote Directory Explorer */}
              <div className="rounded-xl bg-[#0d1118] border border-white/12 overflow-hidden">
                {/* Browser toolbar + breadcrumbs */}
                <div className="px-3.5 py-2.5 bg-[#151a24] border-b border-white/8 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1 text-xs min-w-0 flex-wrap">
                    <button
                      type="button"
                      onClick={() =>
                        config.kind === "local"
                          ? handleGoUp()
                          : loadRemotePath("", config, false)
                      }
                      className="flex items-center gap-1 px-2 py-1 rounded-md hover:bg-white/10 text-zinc-300 hover:text-white transition"
                    >
                      <Home className="w-3.5 h-3.5 text-amber-400" />
                      <span>
                        {config.kind === "smb"
                          ? "NAS 共享列表"
                          : config.kind === "local"
                          ? config.basePath
                          : "根目录"}
                      </span>
                    </button>

                    {config.kind !== "local" &&
                      breadcrumbs.map((crumb) => (
                        <React.Fragment key={crumb.path}>
                          <ChevronRight className="w-3.5 h-3.5 text-zinc-600 shrink-0" />
                          <button
                            type="button"
                            onClick={() => loadRemotePath(crumb.path, config, false)}
                            className="px-1.5 py-1 rounded-md hover:bg-white/10 text-amber-200 font-medium truncate max-w-[160px]"
                          >
                            {crumb.label}
                          </button>
                        </React.Fragment>
                      ))}
                  </div>

                  <div className="flex items-center gap-1.5">
                    {(browseResult?.parentPath !== null || config.kind === "local") && (
                      <button
                        type="button"
                        onClick={handleGoUp}
                        disabled={browsing}
                        className="px-2 py-1 rounded-md bg-white/6 hover:bg-white/12 text-[11px] text-zinc-200 flex items-center gap-1"
                      >
                        <ArrowLeft className="w-3 h-3" />
                        上一级
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        loadRemotePath(
                          browseResult?.currentPath ?? "",
                          config,
                          false
                        )
                      }
                      disabled={browsing}
                      className="p-1.5 rounded-md bg-white/6 hover:bg-white/12 text-zinc-300"
                      title="刷新目录"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${browsing ? "animate-spin" : ""}`}
                      />
                    </button>
                    {canCreateFolderHere && (
                      <button
                        type="button"
                        onClick={() => setShowNewFolderInput((v) => !v)}
                        className="px-2.5 py-1 rounded-md bg-[#e89b3c]/20 hover:bg-[#e89b3c]/30 text-amber-200 border border-[#e89b3c]/35 text-[11px] flex items-center gap-1 font-medium"
                      >
                        <FolderPlus className="w-3.5 h-3.5" />
                        新建文件夹
                      </button>
                    )}
                  </div>
                </div>

                {/* Inline New Folder Creator */}
                {showNewFolderInput && (
                  <div className="px-3.5 py-2.5 bg-[#19202d] border-b border-white/8 flex items-center gap-2">
                    <input
                      value={newFolderName}
                      onChange={(e) => setNewFolderName(e.target.value)}
                      onKeyDown={(e) => e.key === "Enter" && handleCreateNewFolder()}
                      placeholder="输入新文件夹名称，例如 CameraBackup 或 摄影归档"
                      autoFocus
                      className="flex-1 px-3 py-1.5 rounded-lg bg-[#0b0e14] border border-[#e89b3c]/50 text-xs text-white focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={handleCreateNewFolder}
                      disabled={creatingFolder || !newFolderName.trim()}
                      className="px-3 py-1.5 rounded-lg bg-[#e89b3c] text-[#111318] font-semibold text-xs flex items-center gap-1 disabled:opacity-50"
                    >
                      {creatingFolder && (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      )}
                      创建并进入
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowNewFolderInput(false)}
                      className="px-2 py-1.5 rounded-lg text-xs text-zinc-400 hover:text-white"
                    >
                      取消
                    </button>
                  </div>
                )}

                {/* Directory listing */}
                <div className="max-h-56 overflow-y-auto divide-y divide-white/5">
                  {browsing ? (
                    <div className="py-10 flex flex-col items-center justify-center gap-2 text-xs text-zinc-400">
                      <Loader2 className="w-5 h-5 animate-spin text-[#e89b3c]" />
                      正在读取远程目录列表...
                    </div>
                  ) : browseResult && browseResult.entries.length > 0 ? (
                    browseResult.entries.map((entry) => (
                      <button
                        key={entry.path}
                        type="button"
                        onClick={() => handleEnterFolder(entry.path)}
                        className="w-full px-4 py-2.5 flex items-center justify-between gap-3 hover:bg-white/6 text-left transition group"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          {entry.isShare ? (
                            <Server className="w-4 h-4 text-amber-400 shrink-0" />
                          ) : (
                            <Folder className="w-4 h-4 text-amber-300/85 shrink-0" />
                          )}
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-zinc-100 group-hover:text-white truncate">
                              {entry.name}
                            </div>
                            {entry.comment && (
                              <div className="text-[10px] text-zinc-500 truncate">
                                {entry.comment}
                              </div>
                            )}
                          </div>
                        </div>
                        <span className="text-[11px] text-zinc-500 group-hover:text-amber-300 flex items-center gap-0.5 shrink-0">
                          {entry.isShare ? "打开共享" : "进入"}
                          <ChevronRight className="w-3.5 h-3.5" />
                        </span>
                      </button>
                    ))
                  ) : (
                    <div className="py-8 px-4 text-center space-y-2">
                      <FolderOpen className="w-7 h-7 text-zinc-600 mx-auto" />
                      {config.kind === "smb" && !browseResult?.currentPath ? (
                        <>
                          <div className="text-xs text-zinc-300">
                            该 NAS 未公开枚举共享列表，可直接输入共享名称进入：
                          </div>
                          <div className="flex items-center justify-center gap-2 max-w-xs mx-auto pt-1">
                            <input
                              value={manualShareInput}
                              onChange={(e) => setManualShareInput(e.target.value)}
                              onKeyDown={(e) =>
                                e.key === "Enter" && handleEnterManualShare()
                              }
                              placeholder="如 Photos / photo / home"
                              className="flex-1 px-2.5 py-1.5 rounded-lg bg-[#161c26] border border-white/12 text-xs text-white focus:outline-none focus:border-[#e89b3c]"
                            />
                            <button
                              type="button"
                              onClick={handleEnterManualShare}
                              className="px-3 py-1.5 rounded-lg bg-[#e89b3c] text-[#111318] font-semibold text-xs"
                            >
                              进入共享
                            </button>
                          </div>
                        </>
                      ) : (
                        <>
                          <div className="text-xs text-zinc-300">
                            当前文件夹内暂无子目录
                          </div>
                          <div className="text-[11px] text-zinc-500">
                            你可以直接将此目录作为备份目标，或点击右上角「新建文件夹」创建一个专用归档目录。
                          </div>
                        </>
                      )}
                    </div>
                  )}
                </div>

                {/* Bottom hint inside browser */}
                <div className="px-3.5 py-2 bg-[#121620] border-t border-white/6 text-[11px] text-zinc-400 flex items-center justify-between gap-2">
                  <span>
                    {config.kind === "smb" && !config.share
                      ? "⚠️ 请先点击上方列表进入一个 NAS 共享文件夹"
                      : "✓ 浏览到目标目录后，直接点击右下角「保存存储目标」即可"}
                  </span>
                </div>
              </div>

              {/* Display Name & Advanced Options */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-zinc-300 mb-1">
                    存储目标名称（显示在首页）
                  </label>
                  <input
                    value={name}
                    onChange={(e) => {
                      setNameTouched(true);
                      setName(e.target.value);
                    }}
                    placeholder={suggestDisplayName(config)}
                    className="w-full px-3 py-2 rounded-lg bg-[#0d1016] border border-white/10 text-sm text-white focus:outline-none focus:border-[#e89b3c]"
                  />
                </div>
                <label className="flex items-center gap-2 px-3 py-2 rounded-lg bg-[#0d1016] border border-white/10 cursor-pointer h-[38px]">
                  <input
                    type="checkbox"
                    checked={enabled}
                    onChange={(e) => setEnabled(e.target.checked)}
                    className="accent-[#e89b3c] w-4 h-4"
                  />
                  <span className="text-xs text-zinc-200">启用自动同步</span>
                </label>
              </div>

              {/* Extra options for Portable Local Drive on Step 2 */}
              {config.kind === "local" && (
                <label className="flex items-start gap-2.5 p-3 rounded-xl bg-[#10141c] border border-emerald-500/25 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(config.isRemovableDrive)}
                    onChange={(e) => {
                      const nextCfg: TargetConfig = {
                        ...config,
                        isRemovableDrive: e.target.checked,
                      };
                      setConfig(nextCfg);
                      if (!nameTouched) setName(suggestDisplayName(nextCfg));
                    }}
                    className="accent-[#e89b3c] mt-0.5"
                  />
                  <div className="text-xs">
                    <div className="text-emerald-200 font-medium">
                      作为「移动硬盘存储目标」记住此设备（同步优先 · 不触发 SD 卡弹窗）
                    </div>
                    <p className="text-[11px] text-zinc-400 mt-0.5">
                      下次插入该移动硬盘时直接显示为在线存储目标；插卡同步时优先选中它，未插入时自动回退到上次使用的 NAS。
                    </p>
                  </div>
                </label>
              )}

              {/* Extra options for CloudMount */}
              {config.kind === "cloud_mount" && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <label className="flex items-start gap-2.5 p-3 rounded-xl bg-[#10141c] border border-white/8 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={config.verifyMountHealth}
                      onChange={(e) =>
                        setConfig({
                          ...config,
                          verifyMountHealth: e.target.checked,
                        })
                      }
                      className="accent-[#e89b3c] mt-0.5"
                    />
                    <div className="text-xs">
                      <div className="text-zinc-200 font-medium flex items-center gap-1">
                        <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                        挂载点防误写保护
                      </div>
                      <p className="text-[10px] text-zinc-400 mt-0.5">
                        网盘挂载断开时拦截写入，防止撑爆本地磁盘
                      </p>
                    </div>
                  </label>
                  <label className="flex items-start gap-2.5 p-3 rounded-xl bg-[#10141c] border border-white/8 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={config.directWrite}
                      onChange={(e) =>
                        setConfig({ ...config, directWrite: e.target.checked })
                      }
                      className="accent-[#e89b3c] mt-0.5"
                    />
                    <div className="text-xs">
                      <div className="text-zinc-200 font-medium">
                        网盘直写模式（跳过 .part 重命名）
                      </div>
                      <p className="text-[10px] text-zinc-400 mt-0.5">
                        部分云盘挂载不支持临时文件重命名时开启
                      </p>
                    </div>
                  </label>
                </div>
              )}

              {/* Optional write test result */}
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
                    <div className="font-medium">{testResult.message}</div>
                    {testResult.details && (
                      <div className="text-[11px] opacity-80 mt-0.5 break-all">
                        {testResult.details}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </>
          )}

          {error && (
            <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200">
              {error}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="shrink-0 flex items-center justify-between gap-3 px-5 py-4 bg-[#141821] border-t border-white/8">
          {step === 1 ? (
            <>
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-lg text-xs text-zinc-400 hover:text-white hover:bg-white/6 transition"
              >
                取消
              </button>
              <button
                type="button"
                onClick={handleConnectAndBrowse}
                disabled={browsing}
                className="px-5 py-2.5 rounded-xl bg-[#e89b3c] hover:bg-[#f2a94c] text-[#111318] font-semibold text-xs flex items-center gap-1.5 transition shadow-lg shadow-amber-500/15 disabled:opacity-50"
              >
                {browsing ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    正在连接并获取目录...
                  </>
                ) : (
                  <>
                    连接并选择目标目录
                    <ArrowRight className="w-4 h-4" />
                  </>
                )}
              </button>
            </>
          ) : (
            <>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setStep(1)}
                  className="px-3 py-2 rounded-lg bg-white/6 hover:bg-white/12 text-xs text-zinc-200 flex items-center gap-1 transition"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  上一步
                </button>
                <button
                  type="button"
                  onClick={handleTest}
                  disabled={testing || !canSaveNow}
                  className="px-3 py-2 rounded-lg bg-white/6 hover:bg-white/12 text-xs text-zinc-200 flex items-center gap-1.5 transition disabled:opacity-40"
                >
                  {testing ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Wifi className="w-3.5 h-3.5" />
                  )}
                  测试权限
                </button>
              </div>

              <button
                type="button"
                onClick={handleSave}
                disabled={saving || !canSaveNow}
                className="px-5 py-2.5 rounded-xl bg-[#e89b3c] hover:bg-[#f2a94c] text-[#111318] font-semibold text-xs flex items-center gap-1.5 transition shadow-lg shadow-amber-500/15 disabled:opacity-40"
              >
                {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                保存此目录为备份目标
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
