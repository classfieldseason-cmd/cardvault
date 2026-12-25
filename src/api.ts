import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import type {
  AppConfig,
  CardInsertedPayload,
  CardScanResult,
  CardVolume,
  ConnectionTestResult,
  ExternalDriveInfo,
  FileTransferEvent,
  MountedVolumeInfo,
  OpenTargetResult,
  OrganizerPreviewItem,
  OrganizerRule,
  PlatformInfo,
  PortableTargetConnectedPayload,
  RemoteBrowseResult,
  StorageTarget,
  SyncHistoryRecord,
  SyncProgress,
  TargetRuntimeStatus,
} from "./types";

export const isTauriRuntime = (): boolean =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export const DEFAULT_CONFIG: AppConfig = {
  autoSyncOnInsert: true,
  autoSyncDelaySecs: 10,
  detectAllRemovable: false,
  lastUsedTargetIds: [],
  customSources: [],
  targets: [],
  organizer: {
    presetId: "date_type",
    pathTemplate: "{year}/{date}/{type}",
    rawFolder: "RAW",
    jpgFolder: "JPG",
    videoFolder: "VIDEO",
    sidecarFolder: "SIDECAR",
    colocateSidecars: true,
    unknownCameraLabel: "Camera",
    conflictPolicy: "skip_duplicate",
    verifyChecksum: false,
    includeRaw: true,
    includeJpg: true,
    includeVideo: true,
    includeSidecar: true,
  },
};

export const api = {
  async getPlatformInfo(): Promise<PlatformInfo> {
    if (!isTauriRuntime()) {
      return {
        os: "browser-preview",
        arch: "web",
        isMobile: window.innerWidth < 768,
        appVersion: "0.1.0",
        dataDir: "~/.cardvault",
      };
    }
    return invoke<PlatformInfo>("get_platform_info");
  },

  async getConfig(): Promise<AppConfig> {
    if (!isTauriRuntime()) return DEFAULT_CONFIG;
    return invoke<AppConfig>("get_config");
  },

  async saveConfig(config: AppConfig): Promise<AppConfig> {
    if (!isTauriRuntime()) return config;
    return invoke<AppConfig>("save_config", { config });
  },

  async listCards(): Promise<CardVolume[]> {
    if (!isTauriRuntime()) return [];
    return invoke<CardVolume[]>("list_cards");
  },

  async addCustomSource(path: string, name?: string): Promise<CardVolume[]> {
    return invoke<CardVolume[]>("add_custom_source", { path, name: name ?? null });
  },

  async removeCustomSource(sourceId: string): Promise<CardVolume[]> {
    return invoke<CardVolume[]>("remove_custom_source", { sourceId });
  },

  async ejectCard(cardId: string): Promise<CardVolume[]> {
    return invoke<CardVolume[]>("eject_card", { cardId });
  },

  async listTargetStatuses(): Promise<TargetRuntimeStatus[]> {
    if (!isTauriRuntime()) return [];
    return invoke<TargetRuntimeStatus[]>("list_target_statuses");
  },

  async listExternalDrives(): Promise<ExternalDriveInfo[]> {
    if (!isTauriRuntime()) return [];
    return invoke<ExternalDriveInfo[]>("list_external_drives");
  },

  async ejectExternalDrive(
    mountPath: string,
    driveName: string
  ): Promise<ExternalDriveInfo[]> {
    return invoke<ExternalDriveInfo[]>("eject_external_drive", {
      mountPath,
      driveName,
    });
  },

  async ejectTargetDrive(targetId: string): Promise<TargetRuntimeStatus[]> {
    return invoke<TargetRuntimeStatus[]>("eject_target_drive", { targetId });
  },

  async createDemoWorkspace(): Promise<[CardVolume, StorageTarget]> {
    return invoke<[CardVolume, StorageTarget]>("create_demo_workspace");
  },

  async scanCard(cardId: string): Promise<CardScanResult> {
    return invoke<CardScanResult>("scan_card", { cardId });
  },

  async upsertTarget(target: StorageTarget): Promise<StorageTarget> {
    return invoke<StorageTarget>("upsert_target", { target });
  },

  async deleteTarget(targetId: string): Promise<void> {
    return invoke<void>("delete_target", { targetId });
  },

  async toggleTarget(targetId: string, enabled: boolean): Promise<StorageTarget> {
    return invoke<StorageTarget>("toggle_target", { targetId, enabled });
  },

  async testTargetConnection(target: StorageTarget): Promise<ConnectionTestResult> {
    return invoke<ConnectionTestResult>("test_target_connection", { target });
  },

  async browseTargetDirectories(
    target: StorageTarget,
    path: string
  ): Promise<RemoteBrowseResult> {
    return invoke<RemoteBrowseResult>("browse_target_directories", { target, path });
  },

  async createTargetDirectory(target: StorageTarget, path: string): Promise<void> {
    return invoke<void>("create_target_directory", { target, path });
  },

  async listMountedVolumes(): Promise<MountedVolumeInfo[]> {
    if (!isTauriRuntime()) return [];
    return invoke<MountedVolumeInfo[]>("list_mounted_volumes");
  },

  async clearTargetLedger(targetId: string): Promise<void> {
    return invoke<void>("clear_target_ledger", { targetId });
  },

  async previewOrganizer(
    rule: OrganizerRule,
    cardName?: string
  ): Promise<OrganizerPreviewItem[]> {
    if (!isTauriRuntime()) {
      return [
        {
          sampleName: "DSC04821.ARW",
          kind: "RAW",
          camera: "ILCE-7M4",
          capturedDate: "2026-12-20",
          resolvedPath: `${rule.pathTemplate
            .replace("{year}", "2026")
            .replace("{month}", "12")
            .replace("{day}", "20")
            .replace("{date}", "2026-12-20")
            .replace("{camera}", "ILCE-7M4")
            .replace("{type}", rule.rawFolder || "RAW")
            .replace("{card}", cardName || "SONY_A7M4")
            .replace("{ext}", "ARW")}/DSC04821.ARW`,
        },
      ];
    }
    return invoke<OrganizerPreviewItem[]>("preview_organizer", {
      rule,
      cardName: cardName ?? null,
    });
  },

  async startSync(cardId: string, targetIds?: string[]): Promise<string> {
    return invoke<string>("start_sync", {
      cardId,
      targetIds: targetIds && targetIds.length > 0 ? targetIds : null,
    });
  },

  async cancelSync(): Promise<boolean> {
    return invoke<boolean>("cancel_sync");
  },

  async getActiveProgress(): Promise<SyncProgress | null> {
    if (!isTauriRuntime()) return null;
    return invoke<SyncProgress | null>("get_active_progress");
  },

  async getHistory(): Promise<SyncHistoryRecord[]> {
    if (!isTauriRuntime()) return [];
    return invoke<SyncHistoryRecord[]>("get_history");
  },

  async clearHistory(): Promise<void> {
    return invoke<void>("clear_history");
  },

  async openTargetFolder(
    targetId: string,
    subpath?: string | null
  ): Promise<OpenTargetResult> {
    return invoke<OpenTargetResult>("open_target_folder", {
      targetId,
      subpath: subpath ?? null,
    });
  },

  async openLocalNetworkSettings(): Promise<boolean> {
    if (!isTauriRuntime()) return false;
    return invoke<boolean>("open_local_network_settings");
  },

  async openDiskUtility(): Promise<boolean> {
    if (!isTauriRuntime()) return false;
    return invoke<boolean>("open_disk_utility");
  },

  async openLocalPath(path: string): Promise<boolean> {
    if (!isTauriRuntime()) return false;
    return invoke<boolean>("open_local_path", { path });
  },

  async pickFolderDialog(title: string): Promise<string | null> {
    if (!isTauriRuntime()) return null;
    const selected = await openDialog({
      directory: true,
      multiple: false,
      title,
    });
    return typeof selected === "string" ? selected : null;
  },

  async pickAndroidSafDirectory(): Promise<CardVolume[]> {
    return invoke<CardVolume[]>("pick_android_saf_directory");
  },

  async onSyncProgress(cb: (p: SyncProgress) => void): Promise<UnlistenFn> {
    if (!isTauriRuntime()) return () => {};
    return listen<SyncProgress>("cardvault:sync-progress", (e) => cb(e.payload));
  },

  async onFileEvent(cb: (ev: FileTransferEvent) => void): Promise<UnlistenFn> {
    if (!isTauriRuntime()) return () => {};
    return listen<FileTransferEvent>("cardvault:file-event", (e) => cb(e.payload));
  },

  async onSyncFinished(cb: (rec: SyncHistoryRecord) => void): Promise<UnlistenFn> {
    if (!isTauriRuntime()) return () => {};
    return listen<SyncHistoryRecord>("cardvault:sync-finished", (e) => cb(e.payload));
  },

  async onCardsChanged(cb: (cards: CardVolume[]) => void): Promise<UnlistenFn> {
    if (!isTauriRuntime()) return () => {};
    return listen<CardVolume[]>("cardvault:cards-changed", (e) => cb(e.payload));
  },

  async onCardInserted(
    cb: (payload: CardInsertedPayload) => void
  ): Promise<UnlistenFn> {
    if (!isTauriRuntime()) return () => {};
    return listen<CardInsertedPayload>("cardvault:card-inserted", (e) =>
      cb(e.payload)
    );
  },

  async onTargetStatusesChanged(
    cb: (statuses: TargetRuntimeStatus[]) => void
  ): Promise<UnlistenFn> {
    if (!isTauriRuntime()) return () => {};
    return listen<TargetRuntimeStatus[]>(
      "cardvault:target-statuses-changed",
      (e) => cb(e.payload)
    );
  },

  async onPortableTargetConnected(
    cb: (payload: PortableTargetConnectedPayload) => void
  ): Promise<UnlistenFn> {
    if (!isTauriRuntime()) return () => {};
    return listen<PortableTargetConnectedPayload>(
      "cardvault:portable-target-connected",
      (e) => cb(e.payload)
    );
  },

  async onExternalDrivesChanged(
    cb: (drives: ExternalDriveInfo[]) => void
  ): Promise<UnlistenFn> {
    if (!isTauriRuntime()) return () => {};
    return listen<ExternalDriveInfo[]>(
      "cardvault:external-drives-changed",
      (e) => cb(e.payload)
    );
  },

  async onExternalDriveConnected(
    cb: (drive: ExternalDriveInfo) => void
  ): Promise<UnlistenFn> {
    if (!isTauriRuntime()) return () => {};
    return listen<ExternalDriveInfo>(
      "cardvault:external-drive-connected",
      (e) => cb(e.payload)
    );
  },
};
