import {
  SESSION_SEGMENT_THRESHOLD_LIMITS,
  DEFAULT_EXTENSION_SETTINGS,
  EXTENSION_STORAGE_KEY,
  SESSION_SEGMENT_PRESETS,
  isSupportedAssemblyUrl,
} from "../shared/constants";
import {
  sanitizeFilenamePattern,
  validateFilenamePattern,
} from "../shared/filename-pattern";
import { createPrefixedRandomToken } from "../shared/random-token";
import type { ExtensionSettings } from "./types";
import type { SegmentPreset } from "./types";
import { isSupportedAssemblySiteUrl } from "../shared/constants";
import { sendRuntimeMessage } from "../shared/chrome-api";
import { enqueueSettingsWrite } from "./session-write-queue";

let memorySettings: ExtensionSettings = { ...DEFAULT_EXTENSION_SETTINGS };

type StoredSettings = Partial<ExtensionSettings> & {
  noiseMinLength?: number;
  /** 레거시/별칭: txtExportSpeakerEnabled 와 동일 의미 */
  exportSpeakerEnabled?: boolean;
};

function sanitizePresetList(value: unknown): ExtensionSettings["presets"] {
  if (!Array.isArray(value)) {
    return [];
  }

  const seenUrls = new Set<string>();
  return value
    .filter(
      (item): item is Record<string, unknown> =>
        Boolean(item) && typeof item === "object",
    )
    .map((item) => {
      const url =
        typeof item.url === "string" && isSupportedAssemblyUrl(item.url)
          ? item.url
          : "";
      const name =
        typeof item.name === "string" ? item.name.trim().slice(0, 80) : "";
      if (!url || !name) {
        return null;
      }
      if (seenUrls.has(url)) {
        return null;
      }
      seenUrls.add(url);
      return {
        id:
          typeof item.id === "string" && item.id.trim()
            ? item.id.trim()
            : createPrefixedRandomToken("preset"),
        name,
        url,
        committeeName:
          typeof item.committeeName === "string"
            ? item.committeeName.trim().slice(0, 120)
            : "",
        autoStartEnabled:
          typeof item.autoStartEnabled === "boolean"
            ? item.autoStartEnabled
            : true,
        noiseFilterEnabled:
          typeof item.noiseFilterEnabled === "boolean"
            ? item.noiseFilterEnabled
            : true,
      };
    })
    .filter((item): item is ExtensionSettings["presets"][number] =>
      Boolean(item),
    )
    .slice(0, 50);
}

function getChromeLocalStorage(): typeof chrome.storage.local | null {
  if (typeof chrome === "undefined" || !chrome.storage?.local) {
    return null;
  }
  return chrome.storage.local;
}

function sanitizeInteger(
  value: unknown,
  fallback: number,
  minimum: number,
  maximum = Number.POSITIVE_INFINITY,
): number {
  const parsed = Number(value);
  if (Number.isInteger(parsed) && parsed >= minimum) {
    // 상한 초과값은 사용자의 "크게" 의도를 살려 상한으로 맞춘다.
    return Math.min(parsed, maximum);
  }
  return fallback;
}

function isSegmentPreset(value: unknown): value is SegmentPreset {
  return (
    value === "stability" ||
    value === "balanced" ||
    value === "capacity" ||
    value === "custom"
  );
}

function resolveSegmentPreset(settings: StoredSettings): SegmentPreset {
  if (isSegmentPreset(settings.segmentPreset)) {
    return settings.segmentPreset;
  }

  if (
    settings.maxEntriesPerSegment !== undefined ||
    settings.maxCharsPerSegment !== undefined ||
    settings.maxSegmentDurationMinutes !== undefined
  ) {
    return "custom";
  }

  return DEFAULT_EXTENSION_SETTINGS.segmentPreset;
}

function resolveSegmentThresholds(
  settings: StoredSettings,
): Pick<
  ExtensionSettings,
  "maxEntriesPerSegment" | "maxCharsPerSegment" | "maxSegmentDurationMinutes"
> {
  const segmentPreset = resolveSegmentPreset(settings);
  if (segmentPreset !== "custom") {
    return SESSION_SEGMENT_PRESETS[segmentPreset];
  }

  return {
    maxEntriesPerSegment: sanitizeInteger(
      settings.maxEntriesPerSegment,
      DEFAULT_EXTENSION_SETTINGS.maxEntriesPerSegment,
      SESSION_SEGMENT_THRESHOLD_LIMITS.maxEntriesPerSegment.min,
      SESSION_SEGMENT_THRESHOLD_LIMITS.maxEntriesPerSegment.max,
    ),
    maxCharsPerSegment: sanitizeInteger(
      settings.maxCharsPerSegment,
      DEFAULT_EXTENSION_SETTINGS.maxCharsPerSegment,
      SESSION_SEGMENT_THRESHOLD_LIMITS.maxCharsPerSegment.min,
      SESSION_SEGMENT_THRESHOLD_LIMITS.maxCharsPerSegment.max,
    ),
    maxSegmentDurationMinutes: sanitizeInteger(
      settings.maxSegmentDurationMinutes,
      DEFAULT_EXTENSION_SETTINGS.maxSegmentDurationMinutes,
      SESSION_SEGMENT_THRESHOLD_LIMITS.maxSegmentDurationMinutes.min,
      SESSION_SEGMENT_THRESHOLD_LIMITS.maxSegmentDurationMinutes.max,
    ),
  };
}

function sanitizeSettings(settings: StoredSettings): ExtensionSettings {
  const legacyRecentDuplicateMinLength =
    settings.recentDuplicateMinLength ?? settings.noiseMinLength;
  const segmentPreset = resolveSegmentPreset(settings);
  const segmentThresholds = resolveSegmentThresholds(settings);
  return {
    autoScroll:
      typeof settings.autoScroll === "boolean"
        ? settings.autoScroll
        : DEFAULT_EXTENSION_SETTINGS.autoScroll,
    segmentPreset,
    keepaliveIntervalMs: sanitizeInteger(
      settings.keepaliveIntervalMs,
      DEFAULT_EXTENSION_SETTINGS.keepaliveIntervalMs,
      250,
    ),
    pollingFallbackIntervalMs: sanitizeInteger(
      settings.pollingFallbackIntervalMs,
      DEFAULT_EXTENSION_SETTINGS.pollingFallbackIntervalMs,
      100,
    ),
    maxBufferLength: sanitizeInteger(
      settings.maxBufferLength,
      DEFAULT_EXTENSION_SETTINGS.maxBufferLength,
      1000,
    ),
    maxEntriesPerSegment: segmentThresholds.maxEntriesPerSegment,
    maxCharsPerSegment: segmentThresholds.maxCharsPerSegment,
    maxSegmentDurationMinutes: segmentThresholds.maxSegmentDurationMinutes,
    noiseFilterEnabled:
      typeof settings.noiseFilterEnabled === "boolean"
        ? settings.noiseFilterEnabled
        : DEFAULT_EXTENSION_SETTINGS.noiseFilterEnabled,
    recentDuplicateMinLength: sanitizeInteger(
      legacyRecentDuplicateMinLength,
      DEFAULT_EXTENSION_SETTINGS.recentDuplicateMinLength,
      1,
    ),
    filenamePattern: sanitizeFilenamePattern(settings.filenamePattern),
    txtExportTimestampsEnabled:
      typeof settings.txtExportTimestampsEnabled === "boolean"
        ? settings.txtExportTimestampsEnabled
        : DEFAULT_EXTENSION_SETTINGS.txtExportTimestampsEnabled,
    txtExportSpeakerEnabled:
      typeof settings.txtExportSpeakerEnabled === "boolean"
        ? settings.txtExportSpeakerEnabled
        : typeof settings.exportSpeakerEnabled === "boolean"
          ? settings.exportSpeakerEnabled
          : DEFAULT_EXTENSION_SETTINGS.txtExportSpeakerEnabled,
    txtExportEntryNotesEnabled:
      typeof settings.txtExportEntryNotesEnabled === "boolean"
        ? settings.txtExportEntryNotesEnabled
        : DEFAULT_EXTENSION_SETTINGS.txtExportEntryNotesEnabled,
    panelSpeakerHighlightEnabled:
      typeof settings.panelSpeakerHighlightEnabled === "boolean"
        ? settings.panelSpeakerHighlightEnabled
        : DEFAULT_EXTENSION_SETTINGS.panelSpeakerHighlightEnabled,
    panelNarrowEnabled:
      typeof settings.panelNarrowEnabled === "boolean"
        ? settings.panelNarrowEnabled
        : DEFAULT_EXTENSION_SETTINGS.panelNarrowEnabled,
    runningAutoSaveEnabled:
      typeof settings.runningAutoSaveEnabled === "boolean"
        ? settings.runningAutoSaveEnabled
        : DEFAULT_EXTENSION_SETTINGS.runningAutoSaveEnabled,
    runningAutoSaveDebounceMs: sanitizeInteger(
      settings.runningAutoSaveDebounceMs,
      DEFAULT_EXTENSION_SETTINGS.runningAutoSaveDebounceMs,
      250,
    ),
    recentCopyLineCount: sanitizeInteger(
      settings.recentCopyLineCount,
      DEFAULT_EXTENSION_SETTINGS.recentCopyLineCount,
      1,
    ),
    debugLogging:
      typeof settings.debugLogging === "boolean"
        ? settings.debugLogging
        : DEFAULT_EXTENSION_SETTINGS.debugLogging,
    autoStartEnabled:
      typeof settings.autoStartEnabled === "boolean"
        ? settings.autoStartEnabled
        : DEFAULT_EXTENSION_SETTINGS.autoStartEnabled,
    filterUnconfirmedEnabled:
      typeof settings.filterUnconfirmedEnabled === "boolean"
        ? settings.filterUnconfirmedEnabled
        : DEFAULT_EXTENSION_SETTINGS.filterUnconfirmedEnabled,
    presets: sanitizePresetList(settings.presets),
  };
}

export async function getSettings(): Promise<ExtensionSettings> {
  const localStorage = getChromeLocalStorage();
  if (!localStorage) {
    return memorySettings;
  }

  const data = await localStorage.get(EXTENSION_STORAGE_KEY);
  // sanitizeSettings supplies defaults after resolving aliases and migrations.
  // Prepending canonical defaults would hide every legacy-only setting.
  const merged = sanitizeSettings(
    (data[EXTENSION_STORAGE_KEY] as StoredSettings | undefined) ?? {},
  );
  memorySettings = merged;
  return merged;
}

export { sanitizeSettings };

let settingsWriteQueue: Promise<unknown> = Promise.resolve();

export async function saveSettings(
  partial: Partial<ExtensionSettings>,
): Promise<ExtensionSettings> {
  // Web Locks in a content script belong to the page origin, so route those
  // mutations to the extension SW rather than using a different-origin lock.
  if (
    typeof window !== "undefined" &&
    isSupportedAssemblySiteUrl(window.location.href) &&
    typeof chrome !== "undefined" &&
    typeof chrome.runtime?.sendMessage === "function"
  ) {
    const response = await sendRuntimeMessage({
      type: "UPDATE_SETTINGS",
      settings: partial,
    });
    if (!response.ok || !response.settings)
      throw new Error(
        response.ok ? "설정 저장 결과를 받지 못했습니다." : response.error,
      );
    memorySettings = sanitizeSettings(response.settings);
    return memorySettings;
  }
  const run = async (): Promise<ExtensionSettings> => {
    const filenamePatternError =
      typeof partial.filenamePattern === "string"
        ? validateFilenamePattern(partial.filenamePattern)
        : undefined;
    if (filenamePatternError) {
      throw new Error(filenamePatternError);
    }

    const next = sanitizeSettings({
      ...(await getSettings()),
      ...partial,
    });
    const localStorage = getChromeLocalStorage();
    if (localStorage) {
      await localStorage.set({
        [EXTENSION_STORAGE_KEY]: next,
      });
    }
    memorySettings = next;
    return next;
  };

  const write = () => enqueueSettingsWrite(run);
  const queued = settingsWriteQueue.then(write, write);
  settingsWriteQueue = queued.then(
    () => undefined,
    () => undefined,
  );
  return queued;
}

export async function resetSettings(): Promise<ExtensionSettings> {
  return saveSettings({ ...DEFAULT_EXTENSION_SETTINGS });
}
