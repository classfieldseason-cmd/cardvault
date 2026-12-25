export type MediaKind = "RAW" | "JPG" | "VIDEO" | "SIDECAR";

export type ConflictPolicy = "skip_duplicate" | "rename" | "overwrite";

export type SyncStage =
  | "idle"
  | "scanning"
  | "organizing"
  | "transferring"
  | "verifying"
  | "completed"
  | "cancelled"
  | "failed";

export interface CardVolume {
  id: string;
  name: string;
  mountPath: string;
  cameraBrand: string;
  confidence: number;
  isRemovable: boolean;
  isManual: boolean;
  totalBytes: number;
  availableBytes: number;
  fileSystem: string;
  mediaRoots: string[];
  estimatedFiles: number | null;
  estimatedBytes: number | null;
  platform: string;
}

export interface MediaFile {
  sourcePath: string;
  relSourcePath: string;
  fileName: string;
  extension: string;
  kind: MediaKind;
  sizeBytes: number;
  mtimeSecs: number;
  capturedAt: string;
  captureYear: string;
  captureMonth: string;
  captureDay: string;
  cameraMake: string | null;
  cameraModel: string | null;
  fingerprint: string;
  destRelPath: string;
  alreadyBackedUp: boolean;
}

export interface CardScanResult {
  card: CardVolume;
  totalFiles: number;
  newFiles: number;
  skippedFiles: number;
  totalBytes: number;
  newBytes: number;
  rawCount: number;
  jpgCount: number;
  videoCount: number;
  sidecarCount: number;
  detectedCameras: string[];
  dateRange: [string, string] | null;
  sampleFiles: MediaFile[];
}

export interface OrganizerRule {
  presetId: string;
  pathTemplate: string;
  rawFolder: string;
  jpgFolder: string;
  videoFolder: string;
  sidecarFolder: string;
  colocateSidecars: boolean;
  unknownCameraLabel: string;
  conflictPolicy: ConflictPolicy;
  verifyChecksum: boolean;
  includeRaw: boolean;
  includeJpg: boolean;
  includeVideo: boolean;
  includeSidecar: boolean;
}

export type TargetConfig =
  | {
      kind: "local";
      basePath: string;
      isRemovableDrive?: boolean;
      volumeMountRoot?: string | null;
      volumeName?: string | null;
    }
  | {
      kind: "cloud_mount";
      provider: string;
      mountRoot: string;
      subPath: string;
      verifyMountHealth: boolean;
      directWrite: boolean;
    }
  | {
      kind: "smb";
      vendor: string;
      host: string;
      port: number;
      share: string;
      subPath: string;
      username: string;
      password: string;
      localMountHint?: string | null;
    }
  | {
      kind: "ftp";
      host: string;
      port: number;
      basePath: string;
      username: string;
      password: string;
      useTls: boolean;
      passiveMode: boolean;
      acceptInvalidCerts?: boolean;
    }
  | {
      kind: "web_dav";
      endpoint: string;
      subPath: string;
      username: string;
      password: string;
      acceptInvalidCerts: boolean;
    };

export interface StorageTarget {
  id: string;
  name: string;
  enabled: boolean;
  config: TargetConfig;
  lastDestSubpath: string | null;
  lastSyncAt: string | null;
  totalSyncedFiles: number;
  totalSyncedBytes: number;
}

export interface CustomSourceEntry {
  id: string;
  name: string;
  path: string;
}

export interface AppConfig {
  autoSyncOnInsert: boolean;
  autoSyncDelaySecs: number;
  detectAllRemovable: boolean;
  lastUsedTargetIds: string[];
  customSources: CustomSourceEntry[];
  targets: StorageTarget[];
  organizer: OrganizerRule;
}

export interface SyncProgress {
  taskId: string;
  cardId: string;
  cardName: string;
  stage: SyncStage;
  currentTargetId: string | null;
  currentTargetName: string | null;
  targetIndex: number;
  targetCount: number;
  totalFiles: number;
  completedFiles: number;
  skippedFiles: number;
  failedFiles: number;
  totalBytes: number;
  transferredBytes: number;
  currentFileName: string | null;
  currentDestPath: string | null;
  currentFileBytes: number;
  currentFileTotalBytes: number;
  speedBytesPerSec: number;
  etaSecs: number | null;
  lastCreatedFolder: string | null;
  message: string;
}

export interface FileTransferEvent {
  taskId: string;
  targetId: string;
  targetName: string;
  fileName: string;
  destRelPath: string;
  kind: MediaKind;
  sizeBytes: number;
  status: "transferred" | "skipped" | "failed" | string;
  error: string | null;
  timestamp: string;
}

export interface SyncHistoryRecord {
  id: string;
  cardId: string;
  cardName: string;
  cameraBrand: string;
  targetIds: string[];
  targetNames: string[];
  startedAt: string;
  finishedAt: string;
  status: SyncStage;
  totalFiles: number;
  transferredFiles: number;
  skippedFiles: number;
  failedFiles: number;
  transferredBytes: number;
  avgSpeedBytesPerSec: number;
  transferDurationSecs?: number;
  primaryTargetId: string | null;
  lastDestSubpath: string | null;
  errors: string[];
}

export interface ConnectionTestResult {
  ok: boolean;
  latencyMs: number;
  message: string;
  details: string | null;
}

export interface OpenTargetResult {
  opened: boolean;
  displayLocation: string;
  method: string;
  message: string;
}

export interface OrganizerPreviewItem {
  sampleName: string;
  kind: MediaKind;
  camera: string;
  capturedDate: string;
  resolvedPath: string;
}

export interface PlatformInfo {
  os: string;
  arch: string;
  isMobile: boolean;
  appVersion: string;
  dataDir: string;
}

export interface CardInsertedPayload {
  card: CardVolume;
  autoStart: boolean;
  delaySecs: number;
  manualTrigger?: boolean;
}

export interface RemoteDirEntry {
  name: string;
  path: string;
  isShare: boolean;
  comment: string | null;
}

export interface RemoteBrowseResult {
  currentPath: string;
  parentPath: string | null;
  entries: RemoteDirEntry[];
  latencyMs: number;
  hint: string | null;
}

export interface MountedVolumeInfo {
  name: string;
  path: string;
  fileSystem: string;
  totalBytes: number;
  availableBytes: number;
  likelyCloudOrNas: boolean;
  isReadOnly?: boolean;
}

export interface ExternalDriveInfo {
  id: string;
  name: string;
  mountPath: string;
  fileSystem: string;
  totalBytes: number;
  availableBytes: number;
  isReadOnly: boolean;
  readOnlyReason: string | null;
  likelyCloudOrNas: boolean;
}

export interface TargetRuntimeStatus {
  targetId: string;
  isRemovableDrive: boolean;
  online: boolean;
  mountRoot: string | null;
  totalBytes: number;
  availableBytes: number;
  isReadOnly?: boolean;
}

export interface PortableTargetConnectedPayload {
  targetId: string;
  targetName: string;
  mountRoot: string | null;
}
