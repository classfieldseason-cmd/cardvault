import React, { useEffect, useState } from "react";
import {
  Check,
  FolderTree,
  Save,
  ShieldCheck,
  Sparkles,
  Zap,
} from "lucide-react";
import { api } from "../api";
import type {
  AppConfig,
  ConflictPolicy,
  OrganizerPreviewItem,
  OrganizerRule,
} from "../types";
import { mediaKindBadgeClass } from "../utils/format";

interface RulesViewProps {
  config: AppConfig;
  onSaveConfig: (next: AppConfig) => Promise<void>;
  onToast: (msg: string, tone?: "info" | "success" | "error") => void;
}

const PRESETS = [
  {
    id: "date_type",
    name: "日期 + 格式分类（推荐）",
    template: "{year}/{date}/{type}",
    example: "2026/2026-12-20/RAW/DSC04821.ARW",
  },
  {
    id: "date_camera_type",
    name: "日期 + 相机型号 + 格式",
    template: "{year}/{date}/{camera}/{type}",
    example: "2026/2026-12-20/ILCE-7M4/RAW/DSC04821.ARW",
  },
  {
    id: "year_month_date",
    name: "年 / 年月 / 日期（摄影师归档）",
    template: "{year}/{year}-{month}/{date}",
    example: "2026/2026-12/2026-12-20/DSC04821.ARW",
  },
  {
    id: "camera_date",
    name: "按机身 / 拍摄日期",
    template: "{camera}/{year}/{date}",
    example: "ILCE-7M4/2026/2026-12-20/DSC04821.ARW",
  },
  {
    id: "flat_date",
    name: "极简日期目录",
    template: "{date}",
    example: "2026-12-20/DSC04821.ARW",
  },
];

const TOKENS = [
  { token: "{year}", label: "年份 (2026)" },
  { token: "{month}", label: "月份 (12)" },
  { token: "{day}", label: "日期 (20)" },
  { token: "{date}", label: "完整日期 (2026-12-20)" },
  { token: "{camera}", label: "相机型号 (EXIF)" },
  { token: "{type}", label: "素材分类 (RAW/JPG/VIDEO)" },
  { token: "{card}", label: "存储卡卷标" },
  { token: "{ext}", label: "扩展名" },
];

export const RulesView: React.FC<RulesViewProps> = ({
  config,
  onSaveConfig,
  onToast,
}) => {
  const [draft, setDraft] = useState<AppConfig>(config);
  const [preview, setPreview] = useState<OrganizerPreviewItem[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setDraft(config);
  }, [config]);

  useEffect(() => {
    let active = true;
    api
      .previewOrganizer(draft.organizer, "SONY_A7M4")
      .then((items) => {
        if (active) setPreview(items);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [draft.organizer]);

  const updateRule = (patch: Partial<OrganizerRule>) => {
    setDraft((prev) => ({
      ...prev,
      organizer: { ...prev.organizer, ...patch },
    }));
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSaveConfig(draft);
      onToast("自动同步与整理规则已保存", "success");
    } catch (e) {
      onToast(String(e), "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-white">自动整理与同步规则</h1>
          <p className="text-xs text-zinc-400 mt-1">
            基于照片 EXIF 与视频拍摄时间自动分类归档，支持插卡自动倒计时同步
          </p>
        </div>
        <button
          onClick={handleSave}
          disabled={saving}
          className="self-start sm:self-auto px-4 py-2.5 rounded-xl bg-[#e89b3c] hover:bg-[#f2a94c] text-[#111318] font-semibold text-xs flex items-center gap-1.5 transition"
        >
          <Save className="w-4 h-4" />
          保存规则配置
        </button>
      </div>

      {/* Auto-sync trigger settings */}
      <div className="rounded-2xl bg-[#151a23] border border-white/10 p-5 space-y-4">
        <div className="flex items-center gap-2 text-sm font-semibold text-white">
          <Zap className="w-4 h-4 text-[#e89b3c]" />
          插卡自动识别与自动同步（类似手机连 NAS 自动备份）
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <label className="flex items-start gap-3 p-3.5 rounded-xl bg-[#0e1118] border border-white/8 cursor-pointer">
            <input
              type="checkbox"
              checked={draft.autoSyncOnInsert}
              onChange={(e) =>
                setDraft({ ...draft, autoSyncOnInsert: e.target.checked })
              }
              className="accent-[#e89b3c] mt-0.5 w-4 h-4"
            />
            <div>
              <div className="text-xs font-medium text-white">
                插入相机 SD 卡自动同步
              </div>
              <p className="text-[11px] text-zinc-400 mt-1">
                检测到包含 DCIM / M4ROOT 的相机卡后，倒计时自动开始增量备份与整理。
              </p>
            </div>
          </label>

          <div className="p-3.5 rounded-xl bg-[#0e1118] border border-white/8">
            <label className="block text-xs font-medium text-white mb-1">
              自动同步倒计时缓冲（秒）
            </label>
            <input
              type="number"
              min={1}
              max={60}
              value={draft.autoSyncDelaySecs}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  autoSyncDelaySecs: Math.max(1, Number(e.target.value) || 10),
                })
              }
              className="w-24 px-2.5 py-1.5 rounded-lg bg-[#161b25] border border-white/10 text-sm text-white font-mono-num focus:outline-none focus:border-[#e89b3c]"
            />
            <p className="text-[11px] text-zinc-500 mt-1">
              倒计时期间可随时一键取消本次自动备份。
            </p>
          </div>

          <label className="flex items-start gap-3 p-3.5 rounded-xl bg-[#0e1118] border border-white/8 cursor-pointer">
            <input
              type="checkbox"
              checked={draft.detectAllRemovable}
              onChange={(e) =>
                setDraft({ ...draft, detectAllRemovable: e.target.checked })
              }
              className="accent-[#e89b3c] mt-0.5 w-4 h-4"
            />
            <div>
              <div className="text-xs font-medium text-white">
                显示全部外置移动卷 / U 盘
              </div>
              <p className="text-[11px] text-zinc-400 mt-1">
                默认仅识别含相机目录结构的存储卡；开启后也显示普通外置盘。
              </p>
            </div>
          </label>
        </div>
      </div>

      {/* Directory template presets & custom builder */}
      <div className="rounded-2xl bg-[#151a23] border border-white/10 p-5 space-y-4">
        <div className="flex items-center gap-2 text-sm font-semibold text-white">
          <FolderTree className="w-4 h-4 text-[#e89b3c]" />
          目录自动整理模板
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
          {PRESETS.map((p) => {
            const selected = draft.organizer.pathTemplate === p.template;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() =>
                  updateRule({ presetId: p.id, pathTemplate: p.template })
                }
                className={`p-3 rounded-xl border text-left transition ${
                  selected
                    ? "bg-[#e89b3c]/12 border-[#e89b3c]/55"
                    : "bg-[#0e1118] border-white/8 hover:border-white/20"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-white">{p.name}</span>
                  {selected && <Check className="w-3.5 h-3.5 text-[#e89b3c]" />}
                </div>
                <div className="text-[11px] font-mono-num text-amber-300/90 mt-1.5 truncate">
                  {p.template}
                </div>
                <div className="text-[10px] font-mono-num text-zinc-500 mt-0.5 truncate">
                  例：{p.example}
                </div>
              </button>
            );
          })}
        </div>

        {/* Custom template input + tokens */}
        <div className="space-y-2 pt-2">
          <label className="block text-xs font-medium text-zinc-300">
            自定义整理路径模板（点击下方变量快速插入）
          </label>
          <input
            value={draft.organizer.pathTemplate}
            onChange={(e) =>
              updateRule({ presetId: "custom", pathTemplate: e.target.value })
            }
            className="w-full px-3.5 py-2.5 rounded-xl bg-[#0b0e14] border border-white/10 text-sm text-amber-200 font-mono-num focus:outline-none focus:border-[#e89b3c]"
          />
          <div className="flex flex-wrap gap-1.5">
            {TOKENS.map((t) => (
              <button
                key={t.token}
                type="button"
                onClick={() =>
                  updateRule({
                    presetId: "custom",
                    pathTemplate: draft.organizer.pathTemplate
                      ? `${draft.organizer.pathTemplate}/${t.token}`
                      : t.token,
                  })
                }
                className="px-2.5 py-1 rounded-lg bg-[#1c2331] hover:bg-[#262f42] border border-white/8 text-[11px] text-zinc-300 transition"
              >
                <span className="font-mono-num text-amber-300">{t.token}</span>
                <span className="text-zinc-500 ml-1">{t.label}</span>
              </button>
            ))}
          </div>
        </div>

        {/* Live preview */}
        <div className="rounded-xl bg-[#0c0f15] border border-white/8 overflow-hidden">
          <div className="px-3.5 py-2 border-b border-white/6 flex items-center gap-1.5 text-[11px] text-zinc-400">
            <Sparkles className="w-3.5 h-3.5 text-amber-400" />
            实时整理效果预览
          </div>
          <div className="divide-y divide-white/5">
            {preview.map((item) => (
              <div
                key={item.sampleName}
                className="px-3.5 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-xs"
              >
                <div className="flex items-center gap-2">
                  <span
                    className={`px-1.5 py-0.5 rounded text-[10px] border font-medium ${mediaKindBadgeClass(
                      item.kind
                    )}`}
                  >
                    {item.kind}
                  </span>
                  <span className="font-mono-num text-zinc-300">
                    {item.sampleName}
                  </span>
                  <span className="text-[11px] text-zinc-500">({item.camera})</span>
                </div>
                <div className="font-mono-num text-emerald-300/90 text-[11px] truncate">
                  → {item.resolvedPath}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Category filters, conflict policy & checksum */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-2xl bg-[#151a23] border border-white/10 p-5 space-y-4">
          <h3 className="text-sm font-semibold text-white">媒体筛选与附属文件</h3>
          <div className="grid grid-cols-2 gap-2.5 text-xs">
            {[
              { key: "includeRaw" as const, label: "RAW 原片 (.ARW/.CR3/.NEF/.RAF/.DNG)" },
              { key: "includeJpg" as const, label: "直出图片 (.JPG/.HEIF/.HIF)" },
              { key: "includeVideo" as const, label: "视频素材 (.MP4/.MOV/.MXF)" },
              { key: "includeSidecar" as const, label: "附属文件 (.XMP/.XML/.SRT)" },
            ].map((item) => (
              <label
                key={item.key}
                className="flex items-center gap-2 p-2.5 rounded-xl bg-[#0e1118] border border-white/8 cursor-pointer"
              >
                <input
                  type="checkbox"
                  checked={draft.organizer[item.key]}
                  onChange={(e) => updateRule({ [item.key]: e.target.checked })}
                  className="accent-[#e89b3c]"
                />
                <span className="text-zinc-300 leading-tight">{item.label}</span>
              </label>
            ))}
          </div>

          <label className="flex items-start gap-2.5 p-3 rounded-xl bg-[#0e1118] border border-white/8 cursor-pointer">
            <input
              type="checkbox"
              checked={draft.organizer.colocateSidecars}
              onChange={(e) => updateRule({ colocateSidecars: e.target.checked })}
              className="accent-[#e89b3c] mt-0.5"
            />
            <div className="text-xs">
              <div className="text-zinc-200 font-medium">
                Sidecar 附属文件自动跟随主素材目录
              </div>
              <p className="text-[11px] text-zinc-400 mt-0.5">
                例如索尼视频 C0019M01.XML 自动和 C0019.MP4 归入同一 VIDEO 文件夹，方便 Catalyst Browse / 达芬奇读取陀螺仪防抖数据。
              </p>
            </div>
          </label>
        </div>

        <div className="rounded-2xl bg-[#151a23] border border-white/10 p-5 space-y-4">
          <h3 className="text-sm font-semibold text-white flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            去重策略与完整性校验
          </h3>

          <div className="space-y-2">
            {(
              [
                {
                  id: "skip_duplicate",
                  title: "增量跳过已备份文件（推荐）",
                  desc: "比对快速内容指纹与远端大小，重复插卡自动只同步新拍摄照片。",
                },
                {
                  id: "rename",
                  title: "同名文件自动编号重命名 (_1, _2)",
                  desc: "保留目标端旧文件，新文件追加序号保存。",
                },
                {
                  id: "overwrite",
                  title: "覆盖同名文件",
                  desc: "每次均重新写入目标路径。",
                },
              ] as { id: ConflictPolicy; title: string; desc: string }[]
            ).map((opt) => (
              <label
                key={opt.id}
                className={`flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer transition ${
                  draft.organizer.conflictPolicy === opt.id
                    ? "bg-[#e89b3c]/10 border-[#e89b3c]/45"
                    : "bg-[#0e1118] border-white/8"
                }`}
              >
                <input
                  type="radio"
                  name="conflictPolicy"
                  checked={draft.organizer.conflictPolicy === opt.id}
                  onChange={() => updateRule({ conflictPolicy: opt.id })}
                  className="accent-[#e89b3c] mt-0.5"
                />
                <div className="text-xs">
                  <div className="text-zinc-200 font-medium">{opt.title}</div>
                  <div className="text-[11px] text-zinc-400 mt-0.5">{opt.desc}</div>
                </div>
              </label>
            ))}
          </div>

          <label className="flex items-start gap-2.5 p-3 rounded-xl bg-[#0e1118] border border-white/8 cursor-pointer">
            <input
              type="checkbox"
              checked={draft.organizer.verifyChecksum}
              onChange={(e) => updateRule({ verifyChecksum: e.target.checked })}
              className="accent-[#e89b3c] mt-0.5"
            />
            <div className="text-xs">
              <div className="text-zinc-200 font-medium">
                写入后执行 SHA-256 哈希校验（本地 / 挂载盘）
              </div>
              <p className="text-[11px] text-zinc-400 mt-0.5">
                确保珍贵 RAW 与视频素材零比特损坏，校验通过才标记完成。
              </p>
            </div>
          </label>
        </div>
      </div>
    </div>
  );
};
