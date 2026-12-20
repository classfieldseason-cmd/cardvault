import type { MediaKind, SyncStage, TargetConfig } from "../types";

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

export function formatSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return "0 MB/s";
  return `${formatBytes(bytesPerSec)}/s`;
}

export function formatEta(secs: number | null | undefined): string {
  if (secs == null || !Number.isFinite(secs) || secs <= 0) return "--";
  if (secs < 60) return `${Math.ceil(secs)} 秒`;
  const m = Math.floor(secs / 60);
  const s = Math.ceil(secs % 60);
  if (m < 60) return `${m} 分 ${s} 秒`;
  const h = Math.floor(m / 60);
  return `${h} 小时 ${m % 60} 分`;
}

export function formatTime(iso: string | null | undefined): string {
  if (!iso) return "--";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

export function targetKindLabel(cfg: TargetConfig): string {
  switch (cfg.kind) {
    case "smb": {
      const map: Record<string, string> = {
        fnos: "飞牛 NAS · SMB",
        synology: "群晖 NAS · SMB",
        qnap: "威联通 · SMB",
        ugreen: "绿联/极空间 · SMB",
        generic: "NAS · SMB2/3",
      };
      return map[cfg.vendor] ?? "NAS · SMB2/3";
    }
    case "cloud_mount": {
      const map: Record<string, string> = {
        clouddrive2: "CloudDrive2 网盘挂载",
        alist: "Alist / OpenList 挂载",
        rclone: "Rclone 网盘挂载",
        raidrive: "RaiDrive / Mountain Duck",
        sync_folder: "网盘本地同步目录",
        custom: "第三方网盘挂载",
      };
      return map[cfg.provider] ?? "第三方网盘挂载";
    }
    case "ftp":
      return cfg.useTls ? "NAS · FTPS (TLS)" : "NAS · FTP";
    case "web_dav":
      return "WebDAV / 网盘网关";
    case "local":
      return "本地 / 外置硬盘";
  }
}

export function targetAddressSummary(cfg: TargetConfig): string {
  switch (cfg.kind) {
    case "local":
      return cfg.basePath || "未设置目录";
    case "cloud_mount":
      return cfg.subPath ? `${cfg.mountRoot} / ${cfg.subPath}` : cfg.mountRoot;
    case "smb":
      return `smb://${cfg.host}:${cfg.port}/${cfg.share}${cfg.subPath ? `/${cfg.subPath}` : ""}`;
    case "ftp":
      return `${cfg.useTls ? "ftps" : "ftp"}://${cfg.host}:${cfg.port}/${cfg.basePath}`;
    case "web_dav":
      return `${cfg.endpoint}${cfg.subPath ? `/${cfg.subPath}` : ""}`;
  }
}

export function stageLabel(stage: SyncStage): string {
  switch (stage) {
    case "idle":
      return "就绪";
    case "scanning":
      return "扫描 EXIF";
    case "organizing":
      return "规划整理";
    case "transferring":
      return "高速转存中";
    case "verifying":
      return "校验完整性";
    case "completed":
      return "已完成";
    case "cancelled":
      return "已取消";
    case "failed":
      return "失败";
  }
}

export function mediaKindBadgeClass(kind: MediaKind): string {
  switch (kind) {
    case "RAW":
      return "bg-amber-500/15 text-amber-300 border-amber-500/30";
    case "JPG":
      return "bg-sky-500/15 text-sky-300 border-sky-500/30";
    case "VIDEO":
      return "bg-violet-500/15 text-violet-300 border-violet-500/30";
    case "SIDECAR":
      return "bg-zinc-500/20 text-zinc-300 border-zinc-500/30";
  }
}
