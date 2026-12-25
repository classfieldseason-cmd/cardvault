import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Camera,
  FolderTree,
  History,
  Home,
  Loader2,
  Monitor,
  Server,
  Smartphone,
  Zap,
} from "lucide-react";
import { api, DEFAULT_CONFIG, isTauriRuntime } from "./api";
import { CardDetailView } from "./components/CardDetailView";
import { CardDetectedModal } from "./components/CardDetectedModal";
import { HistoryView } from "./components/HistoryView";
import { HomeView } from "./components/HomeView";
import { RulesView } from "./components/RulesView";
import { SyncSummaryModal } from "./components/SyncSummaryModal";
import { TargetModal, type PortableDrivePreset } from "./components/TargetModal";
import { TargetsView } from "./components/TargetsView";
import type {
  AppConfig,
  CardInsertedPayload,
  CardScanResult,
  CardVolume,
  ExternalDriveInfo,
  FileTransferEvent,
  PlatformInfo,
  StorageTarget,
  SyncHistoryRecord,
  SyncProgress,
  TargetRuntimeStatus,
} from "./types";
import { resolveDefaultTargetSelection } from "./utils/format";

type NavTab = "home" | "targets" | "rules" | "history";

interface ToastState {
  id: number;
  message: string;
  tone: "info" | "success" | "error";
}

export function App() {
  const [tab, setTab] = useState<NavTab>("home");
  const [detailCardId, setDetailCardId] = useState<string | null>(null);

  const [platform, setPlatform] = useState<PlatformInfo | null>(null);
  const [config, setConfig] = useState<AppConfig>(DEFAULT_CONFIG);
  const [cards, setCards] = useState<CardVolume[]>([]);
  const [externalDrives, setExternalDrives] = useState<ExternalDriveInfo[]>([]);
  const [targetStatuses, setTargetStatuses] = useState<TargetRuntimeStatus[]>([]);
  const [scanResult, setScanResult] = useState<CardScanResult | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanTick, setScanTick] = useState(0);
  const [selectedTargetIds, setSelectedTargetIds] = useState<string[]>([]);

  const [progress, setProgress] = useState<SyncProgress | null>(null);
  const [fileEvents, setFileEvents] = useState<FileTransferEvent[]>([]);
  const [history, setHistory] = useState<SyncHistoryRecord[]>([]);

  // Modal states: SD card inserted popup + Sync completion settlement page + Quick portable drive target setup
  const [insertedPrompt, setInsertedPrompt] = useState<CardInsertedPayload | null>(
    null
  );
  const [summaryRecord, setSummaryRecord] = useState<SyncHistoryRecord | null>(
    null
  );
  const [portableSetupCard, setPortableSetupCard] =
    useState<PortableDrivePreset | null>(null);
  const [ejectingCardId, setEjectingCardId] = useState<string | null>(null);
  const [ejectingTargetId, setEjectingTargetId] = useState<string | null>(null);
  const [ejectingDrivePath, setEjectingDrivePath] = useState<string | null>(null);

  const [toast, setToast] = useState<ToastState | null>(null);

  const showToast = useCallback(
    (message: string, tone: "info" | "success" | "error" = "info") => {
      const id = Date.now();
      setToast({ id, message, tone });
      window.setTimeout(() => {
        setToast((cur) => (cur?.id === id ? null : cur));
      }, 4500);
    },
    []
  );

  const refreshConfigAndStatuses = useCallback(async () => {
    const [cfg, statuses] = await Promise.all([
      api.getConfig(),
      api.listTargetStatuses(),
    ]);
    setConfig(cfg);
    setTargetStatuses(statuses);
    setSelectedTargetIds(
      resolveDefaultTargetSelection(
        cfg.targets,
        statuses,
        cfg.lastUsedTargetIds ?? []
      ).ids
    );
  }, []);

  const refreshCards = useCallback(async () => {
    const [list, drives] = await Promise.all([
      api.listCards(),
      api.listExternalDrives(),
    ]);
    setCards(list);
    setExternalDrives(drives);
    setDetailCardId((prev) =>
      prev && list.some((c) => c.id === prev) ? prev : null
    );
  }, []);

  const refreshAllState = useCallback(async () => {
    await Promise.all([refreshConfigAndStatuses(), refreshCards()]);
  }, [refreshCards, refreshConfigAndStatuses]);

  const refreshHistory = useCallback(async () => {
    const items = await api.getHistory();
    setHistory(items);
  }, []);

  // Initial bootstrap + Tauri event subscriptions
  useEffect(() => {
    (async () => {
      try {
        const [plat, activeProg] = await Promise.all([
          api.getPlatformInfo(),
          api.getActiveProgress(),
        ]);
        setPlatform(plat);
        if (
          activeProg &&
          ["scanning", "organizing", "transferring", "verifying"].includes(
            activeProg.stage
          )
        ) {
          setProgress(activeProg);
        }
        await Promise.all([
          refreshConfigAndStatuses(),
          refreshCards(),
          refreshHistory(),
        ]);
      } catch (e) {
        showToast(`初始化失败：${String(e)}`, "error");
      }
    })();

    let unlisteners: Array<() => void> = [];
    (async () => {
      const u1 = await api.onSyncProgress((p) => setProgress(p));
      const u2 = await api.onFileEvent((ev) => {
        setFileEvents((prev) => [ev, ...prev].slice(0, 120));
      });
      const u3 = await api.onSyncFinished(async (rec) => {
        setInsertedPrompt(null);
        await Promise.all([refreshConfigAndStatuses(), refreshHistory()]);
        // Show dedicated Success & Completion Settlement Page!
        setSummaryRecord(rec);
      });
      const u4 = await api.onCardsChanged((nextCards) => {
        setCards(nextCards);
        setDetailCardId((prev) =>
          prev && nextCards.some((c) => c.id === prev) ? prev : null
        );
      });
      const u5 = await api.onCardInserted((payload) => {
        setInsertedPrompt(payload);
      });
      const u6 = await api.onTargetStatusesChanged((statuses) => {
        setTargetStatuses(statuses);
      });
      const u7 = await api.onPortableTargetConnected((payload) => {
        showToast(
          `已识别移动存储目标「${payload.targetName}」（已就绪，插入相机 SD 卡将优先同步至此硬盘）`,
          "success"
        );
      });
      const u8 = await api.onExternalDrivesChanged((drives) => {
        setExternalDrives(drives);
      });
      const u9 = await api.onExternalDriveConnected((drive) => {
        if (drive.isReadOnly) {
          showToast(
            `检测到外置硬盘「${drive.name}」（${drive.fileSystem} 只读）：macOS 无法写入，请在首页查看转换指引`,
            "error"
          );
        } else {
          showToast(
            `检测到外置硬盘「${drive.name}」：可在首页一键设为「移动存储目标（同步优先）」`,
            "info"
          );
        }
      });
      unlisteners = [u1, u2, u3, u4, u5, u6, u7, u8, u9];
    })();

    return () => {
      unlisteners.forEach((fn) => fn());
    };
  }, [refreshCards, refreshConfigAndStatuses, refreshHistory, showToast]);

  // Scan the card whenever user enters Card Detail view
  useEffect(() => {
    if (!detailCardId || !isTauriRuntime()) {
      setScanResult(null);
      return;
    }
    let active = true;
    setScanning(true);
    api
      .scanCard(detailCardId)
      .then((res) => {
        if (active) setScanResult(res);
      })
      .catch((err) => {
        if (active) {
          setScanResult(null);
          showToast(`扫描存储卡失败：${String(err)}`, "error");
        }
      })
      .finally(() => {
        if (active) setScanning(false);
      });
    return () => {
      active = false;
    };
  }, [detailCardId, config.organizer, config.targets.length, scanTick, showToast]);

  const isMobile = platform?.isMobile ?? false;

  const detailCard = useMemo(
    () => (detailCardId ? cards.find((c) => c.id === detailCardId) ?? null : null),
    [cards, detailCardId]
  );

  const handleSaveConfig = async (next: AppConfig) => {
    const saved = await api.saveConfig(next);
    setConfig(saved);
  };

  const handleAddManualFolder = async () => {
    try {
      if (isMobile) {
        const updated = await api.pickAndroidSafDirectory();
        setCards(updated);
        showToast("已授权并加载 Android SD/OTG 存储目录", "success");
      } else {
        const picked = await api.pickFolderDialog("选择相机 SD 卡或素材目录");
        if (picked) {
          const updated = await api.addCustomSource(picked);
          setCards(updated);
          const added = updated.find((c) => c.mountPath === picked);
          if (added) {
            setInsertedPrompt({
              card: added,
              autoStart: false,
              delaySecs: config.autoSyncDelaySecs || 10,
              manualTrigger: true,
            });
          }
          showToast("已添加存储源目录", "success");
        }
      }
    } catch (e) {
      showToast(String(e), "error");
    }
  };

  const handleRemoveManualSource = async (cardId: string) => {
    try {
      const updated = await api.removeCustomSource(cardId);
      setCards(updated);
      if (detailCardId === cardId) setDetailCardId(null);
      showToast("已移除自定义存储源", "info");
    } catch (e) {
      showToast(String(e), "error");
    }
  };

  const handleEjectCard = async (card: CardVolume) => {
    setEjectingCardId(card.id);
    try {
      const updated = await api.ejectCard(card.id);
      setCards(updated);
      if (detailCardId === card.id) setDetailCardId(null);
      if (insertedPrompt?.card.id === card.id) setInsertedPrompt(null);
      showToast(`已安全推出「${card.name}」，现在可以放心拔出存储卡`, "success");
    } catch (e) {
      showToast(String(e), "error");
    } finally {
      setEjectingCardId(null);
    }
  };

  const handleSetAsPortableTarget = (card: CardVolume) => {
    setInsertedPrompt(null);
    setDetailCardId(null);
    setPortableSetupCard({ name: card.name, mountPath: card.mountPath });
  };

  const handleSetExternalDriveAsTarget = (drive: ExternalDriveInfo) => {
    setInsertedPrompt(null);
    setDetailCardId(null);
    setPortableSetupCard({ name: drive.name, mountPath: drive.mountPath });
  };

  const handleAddExternalDriveAsSource = async (drive: ExternalDriveInfo) => {
    try {
      const updated = await api.addCustomSource(drive.mountPath, drive.name);
      setCards(updated);
      const drives = await api.listExternalDrives();
      setExternalDrives(drives);
      showToast(`已将「${drive.name}」添加为可读取的源设备`, "success");
    } catch (e) {
      showToast(String(e), "error");
    }
  };

  const handleEjectExternalDrive = async (drive: ExternalDriveInfo) => {
    setEjectingDrivePath(drive.mountPath);
    try {
      const updated = await api.ejectExternalDrive(drive.mountPath, drive.name);
      setExternalDrives(updated);
      showToast(`已安全推出「${drive.name}」，现在可以放心拔出硬盘`, "success");
    } catch (e) {
      showToast(String(e), "error");
    } finally {
      setEjectingDrivePath(null);
    }
  };

  const handleOpenDiskUtility = async () => {
    try {
      await api.openDiskUtility();
    } catch (e) {
      showToast(`打开磁盘工具失败：${String(e)}`, "error");
    }
  };

  const handleOpenLocalPath = async (path: string) => {
    try {
      await api.openLocalPath(path);
    } catch (e) {
      showToast(`打开文件夹失败：${String(e)}`, "error");
    }
  };

  const handleEjectTargetDrive = async (target: StorageTarget) => {
    setEjectingTargetId(target.id);
    try {
      const statuses = await api.ejectTargetDrive(target.id);
      setTargetStatuses(statuses);
      setSelectedTargetIds(
        resolveDefaultTargetSelection(
          config.targets,
          statuses,
          config.lastUsedTargetIds ?? []
        ).ids
      );
      showToast(`已安全推出移动存储目标「${target.name}」，现在可以拔出硬盘`, "success");
    } catch (e) {
      showToast(String(e), "error");
    } finally {
      setEjectingTargetId(null);
    }
  };

  const handleCreateDemo = async () => {
    try {
      const [card] = await api.createDemoWorkspace();
      await refreshAllState();
      setInsertedPrompt({
        card,
        autoStart: config.autoSyncOnInsert,
        delaySecs: config.autoSyncDelaySecs || 10,
      });
      showToast("已生成模拟 Sony SD 卡，可直接体验自动弹窗与转存！", "success");
    } catch (e) {
      showToast(String(e), "error");
    }
  };

  const handleStartSync = useCallback(
    async (cardId: string, targetIds: string[]) => {
      if (targetIds.length === 0) {
        showToast("请至少选择一个同步目标", "error");
        return;
      }
      setInsertedPrompt(null);
      setFileEvents([]);
      setSelectedTargetIds(targetIds);
      try {
        await api.startSync(cardId, targetIds);
      } catch (e) {
        showToast(String(e), "error");
      }
    },
    [showToast]
  );

  const handleCancelSync = async () => {
    try {
      await api.cancelSync();
      showToast("正在停止当前转存任务...", "info");
    } catch (e) {
      showToast(String(e), "error");
    }
  };

  const handleOpenFolder = async (targetId: string, subpath?: string | null) => {
    try {
      const res = await api.openTargetFolder(targetId, subpath);
      showToast(res.message, res.opened ? "success" : "info");
    } catch (e) {
      showToast(String(e), "error");
    }
  };

  const handleToggleTargetSelection = (targetId: string) => {
    setSelectedTargetIds((prev) =>
      prev.includes(targetId)
        ? prev.filter((id) => id !== targetId)
        : [...prev, targetId]
    );
  };

  const handleDoneGoHome = () => {
    setSummaryRecord(null);
    setProgress(null);
    setFileEvents([]);
    setDetailCardId(null);
    setTab("home");
    void refreshCards();
    void refreshHistory();
  };

  const isRunning =
    progress != null &&
    ["scanning", "organizing", "transferring", "verifying"].includes(
      progress.stage
    );

  const navItems: {
    id: NavTab;
    label: string;
    icon: React.ReactNode;
    badge?: number;
  }[] = [
    {
      id: "home",
      label: "首页",
      icon: <Home className="w-4 h-4" />,
      badge: cards.length > 0 ? cards.length : undefined,
    },
    {
      id: "targets",
      label: "存储目标",
      icon: <Server className="w-4 h-4" />,
      badge: config.targets.filter((t) => t.enabled).length || undefined,
    },
    {
      id: "rules",
      label: "整理规则",
      icon: <FolderTree className="w-4 h-4" />,
    },
    {
      id: "history",
      label: "备份历史",
      icon: <History className="w-4 h-4" />,
      badge: history.length > 0 ? history.length : undefined,
    },
  ];

  const platformBadge =
    platform?.os === "macos"
      ? "macOS"
      : platform?.os === "windows"
      ? "Windows"
      : platform?.os === "android"
      ? "Android"
      : "Desktop";

  return (
    <div className="min-h-screen flex flex-col md:flex-row bg-[#0c0e12] text-[#edf0f5]">
      {/* Desktop Sidebar */}
      <aside className="hidden md:flex md:w-64 lg:w-68 shrink-0 flex-col justify-between border-r border-white/8 bg-[#11141c] p-4">
        <div className="space-y-6">
          {/* Brand */}
          <div
            onClick={() => {
              setTab("home");
              setDetailCardId(null);
            }}
            className="cursor-pointer flex items-center gap-3 px-2 pt-1"
          >
            <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-[#2b3240] to-[#161a22] border border-[#e89b3c]/35 flex items-center justify-center shadow-inner">
              <Camera className="w-5 h-5 text-[#e89b3c]" />
            </div>
            <div>
              <div className="text-sm font-bold tracking-wide text-white flex items-center gap-1.5">
                影匣 <span className="text-[#e89b3c] font-semibold">CardVault</span>
              </div>
              <div className="text-[11px] text-zinc-500">
                相机 SD 卡自动转存归档
              </div>
            </div>
          </div>

          {/* Nav items */}
          <nav className="space-y-1">
            {navItems.map((item) => {
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => {
                    setTab(item.id);
                    if (item.id === "home") setDetailCardId(null);
                  }}
                  className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-xs font-medium transition ${
                    active
                      ? "bg-[#e89b3c]/15 text-amber-200 border border-[#e89b3c]/30"
                      : "text-zinc-400 hover:text-zinc-100 hover:bg-white/5 border border-transparent"
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    {item.icon}
                    {item.label}
                  </span>
                  {item.badge != null && (
                    <span className="px-1.5 py-0.5 rounded-md bg-white/8 font-mono-num text-[10px] text-zinc-300">
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          {/* Active Sync Status Pill */}
          {isRunning && (
            <div
              onClick={() => setTab("home")}
              className="cursor-pointer p-3 rounded-xl bg-[#e89b3c]/12 border border-[#e89b3c]/35 space-y-1.5"
            >
              <div className="flex items-center gap-2 text-xs font-medium text-amber-200">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#e89b3c]" />
                正在高速并发转存...
              </div>
              <div className="text-[11px] text-amber-100/75 truncate">
                {progress?.currentFileName ?? progress?.message}
              </div>
            </div>
          )}
        </div>

        {/* Footer quick toggle + platform badge */}
        <div className="space-y-3 pt-4 border-t border-white/8">
          <div className="flex items-center justify-between px-2 py-2 rounded-xl bg-[#161b25] border border-white/6">
            <div className="flex items-center gap-2 text-xs text-zinc-300">
              <Zap
                className={`w-3.5 h-3.5 ${
                  config.autoSyncOnInsert ? "text-[#e89b3c]" : "text-zinc-500"
                }`}
              />
              插卡自动倒计时
            </div>
            <button
              onClick={() =>
                handleSaveConfig({
                  ...config,
                  autoSyncOnInsert: !config.autoSyncOnInsert,
                })
              }
              className={`relative w-9 h-5 rounded-full transition ${
                config.autoSyncOnInsert ? "bg-[#e89b3c]" : "bg-zinc-700"
              }`}
            >
              <span
                className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white transition-transform ${
                  config.autoSyncOnInsert ? "translate-x-4" : "translate-x-0"
                }`}
              />
            </button>
          </div>

          <div className="px-2 flex items-center justify-between text-[11px] text-zinc-500">
            <span className="flex items-center gap-1.5">
              {isMobile ? (
                <Smartphone className="w-3.5 h-3.5" />
              ) : (
                <Monitor className="w-3.5 h-3.5" />
              )}
              {platformBadge} · v{platform?.appVersion ?? "0.1.0"}
            </span>
            <span className="text-[10px] text-zinc-600">macOS / Win / Android</span>
          </div>
        </div>
      </aside>

      {/* Mobile Top Header */}
      <header className="md:hidden sticky top-0 z-30 flex items-center justify-between px-4 py-3 pt-safe bg-[#11141c]/95 backdrop-blur border-b border-white/8">
        <div
          onClick={() => {
            setTab("home");
            setDetailCardId(null);
          }}
          className="flex items-center gap-2.5"
        >
          <div className="w-8 h-8 rounded-lg bg-[#1d2330] border border-[#e89b3c]/35 flex items-center justify-center">
            <Camera className="w-4 h-4 text-[#e89b3c]" />
          </div>
          <div>
            <div className="text-sm font-bold text-white leading-tight">
              影匣 <span className="text-[#e89b3c]">CardVault</span>
            </div>
            <div className="text-[10px] text-zinc-500">{platformBadge} 版</div>
          </div>
        </div>
        <button
          onClick={() =>
            handleSaveConfig({
              ...config,
              autoSyncOnInsert: !config.autoSyncOnInsert,
            })
          }
          className={`px-2.5 py-1 rounded-full text-[11px] flex items-center gap-1 border ${
            config.autoSyncOnInsert
              ? "bg-[#e89b3c]/15 text-amber-200 border-[#e89b3c]/40"
              : "bg-white/6 text-zinc-400 border-white/10"
          }`}
        >
          <Zap className="w-3 h-3" />
          {config.autoSyncOnInsert ? "自动同步开" : "手动模式"}
        </button>
      </header>

      {/* Main Content */}
      <main className="flex-1 overflow-y-auto px-4 py-5 md:px-8 md:py-7 pb-24 md:pb-8">
        <div className="max-w-6xl mx-auto">
          {!isTauriRuntime() && (
            <div className="mb-4 px-3.5 py-2 rounded-xl bg-sky-500/10 border border-sky-500/25 text-xs text-sky-200">
              当前处于纯浏览器界面预览模式；使用{" "}
              <code className="font-mono-num">pnpm tauri:dev</code> 或打包后的
              macOS / Windows / Android 客户端即可启用真机 SD 卡检测与高速转存。
            </div>
          )}

          {tab === "home" && detailCard ? (
            <CardDetailView
              card={detailCard}
              scanResult={scanResult}
              scanning={scanning}
              targets={config.targets}
              targetStatuses={targetStatuses}
              selectedTargetIds={selectedTargetIds}
              lastUsedTargetIds={config.lastUsedTargetIds ?? []}
              progress={progress}
              fileEvents={fileEvents}
              ejecting={ejectingCardId === detailCard.id}
              onBackHome={() => setDetailCardId(null)}
              onRescan={() => setScanTick((n) => n + 1)}
              onSetAsPortableTarget={handleSetAsPortableTarget}
              onEjectCard={handleEjectCard}
              onToggleTargetSelection={handleToggleTargetSelection}
              onStartSync={handleStartSync}
              onCancelSync={handleCancelSync}
              onOpenFolder={handleOpenFolder}
              onGoToTargets={() => setTab("targets")}
            />
          ) : tab === "home" ? (
            <HomeView
              cards={cards}
              externalDrives={externalDrives}
              targets={config.targets}
              targetStatuses={targetStatuses}
              history={history}
              progress={progress}
              fileEvents={fileEvents}
              autoSyncOnInsert={config.autoSyncOnInsert}
              isMobile={isMobile}
              ejectingCardId={ejectingCardId}
              ejectingTargetId={ejectingTargetId}
              ejectingDrivePath={ejectingDrivePath}
              onOpenCardDetail={(id) => {
                setSelectedTargetIds(
                  resolveDefaultTargetSelection(
                    config.targets,
                    targetStatuses,
                    config.lastUsedTargetIds ?? []
                  ).ids
                );
                setDetailCardId(id);
              }}
              onQuickSyncPrompt={(card) =>
                setInsertedPrompt({
                  card,
                  autoStart: false,
                  delaySecs: config.autoSyncDelaySecs || 10,
                  manualTrigger: true,
                })
              }
              onSetAsPortableTarget={handleSetAsPortableTarget}
              onSetExternalDriveAsTarget={handleSetExternalDriveAsTarget}
              onAddExternalDriveAsSource={handleAddExternalDriveAsSource}
              onEjectCard={handleEjectCard}
              onEjectTargetDrive={handleEjectTargetDrive}
              onEjectExternalDrive={handleEjectExternalDrive}
              onOpenDiskUtility={handleOpenDiskUtility}
              onOpenLocalPath={handleOpenLocalPath}
              onRefreshCards={refreshAllState}
              onAddManualFolder={handleAddManualFolder}
              onRemoveManualSource={handleRemoveManualSource}
              onCreateDemo={handleCreateDemo}
              onCancelSync={handleCancelSync}
              onOpenFolder={handleOpenFolder}
              onGoToTargets={() => setTab("targets")}
              onViewAllHistory={() => setTab("history")}
            />
          ) : null}

          {tab === "targets" && (
            <TargetsView
              targets={config.targets}
              targetStatuses={targetStatuses}
              isMobile={isMobile}
              ejectingTargetId={ejectingTargetId}
              onRefreshAll={refreshAllState}
              onEjectTargetDrive={handleEjectTargetDrive}
              onOpenFolder={handleOpenFolder}
              onToast={showToast}
            />
          )}

          {tab === "rules" && (
            <RulesView
              config={config}
              onSaveConfig={handleSaveConfig}
              onToast={showToast}
            />
          )}

          {tab === "history" && (
            <HistoryView
              history={history}
              onClearHistory={async () => {
                await api.clearHistory();
                await refreshHistory();
                showToast("已清空备份历史记录", "info");
              }}
              onOpenFolder={handleOpenFolder}
            />
          )}
        </div>
      </main>

      {/* Mobile Bottom Navigation */}
      <nav className="md:hidden fixed bottom-0 inset-x-0 z-30 bg-[#11141c]/95 backdrop-blur border-t border-white/10 px-2 pt-2 pb-safe">
        <div className="grid grid-cols-4 gap-1">
          {navItems.map((item) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => {
                  setTab(item.id);
                  if (item.id === "home") setDetailCardId(null);
                }}
                className={`flex flex-col items-center justify-center py-1.5 rounded-xl text-[11px] gap-1 transition ${
                  active ? "text-[#e89b3c] bg-[#e89b3c]/10" : "text-zinc-400"
                }`}
              >
                {item.icon}
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Modal 1: SD Card Detected / Quick Sync Popup */}
      {insertedPrompt && !isRunning && (
        <CardDetectedModal
          key={`${insertedPrompt.card.id}-${insertedPrompt.manualTrigger ? "m" : "a"}`}
          card={insertedPrompt.card}
          targets={config.targets}
          targetStatuses={targetStatuses}
          lastUsedTargetIds={config.lastUsedTargetIds ?? []}
          autoStart={insertedPrompt.autoStart}
          delaySecs={insertedPrompt.delaySecs}
          manualTrigger={insertedPrompt.manualTrigger}
          onStartSync={handleStartSync}
          onSetAsPortableTarget={handleSetAsPortableTarget}
          onViewDetails={(cardId) => {
            setSelectedTargetIds(
              resolveDefaultTargetSelection(
                config.targets,
                targetStatuses,
                config.lastUsedTargetIds ?? []
              ).ids
            );
            setTab("home");
            setDetailCardId(cardId);
          }}
          onGoToTargets={() => setTab("targets")}
          onClose={() => setInsertedPrompt(null)}
        />
      )}

      {/* Modal 2: Convert detected portable drive directly into a Portable Storage Target */}
      {portableSetupCard && (
        <TargetModal
          presetPortableCard={portableSetupCard}
          isMobile={isMobile}
          onClose={() => setPortableSetupCard(null)}
          onSaved={async (saved) => {
            setPortableSetupCard(null);
            await refreshAllState();
            showToast(
              `已将「${saved.name}」设为移动存储目标：后续插入不再触发 SD 卡弹窗，且插入相机 SD 卡时自动优先同步到此盘`,
              "success"
            );
          }}
        />
      )}

      {/* Modal 2: Sync Completion Settlement Page -> Return Home */}
      {summaryRecord && (
        <SyncSummaryModal
          record={summaryRecord}
          targets={config.targets}
          mountedCard={cards.find((c) => c.id === summaryRecord.cardId) ?? null}
          ejecting={ejectingCardId === summaryRecord.cardId}
          onEjectCard={handleEjectCard}
          onOpenFolder={handleOpenFolder}
          onDoneGoHome={handleDoneGoHome}
        />
      )}

      {/* Toast */}
      {toast && (
        <div className="fixed bottom-20 md:bottom-6 right-4 left-4 md:left-auto z-50 md:max-w-md">
          <div
            className={`px-4 py-3 rounded-xl border text-xs shadow-2xl backdrop-blur-md ${
              toast.tone === "success"
                ? "bg-emerald-950/90 border-emerald-500/40 text-emerald-100"
                : toast.tone === "error"
                ? "bg-rose-950/90 border-rose-500/40 text-rose-100"
                : "bg-[#1a202c]/95 border-white/15 text-zinc-100"
            }`}
          >
            {toast.message}
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
