import type { ExtensionSettings } from "../storage/types";

export const EXTENSION_STORAGE_KEY = "assembly-extension-settings";
export const SESSION_LIBRARY_REVISION_STORAGE_KEY =
  "assembly-subtitle-session-library-revision";
export const SESSION_DB_NAME = "assembly-subtitle-sessions";
export const SESSION_STORE_NAME = "sessions";
export const SESSION_RECORD_VERSION = "4";
export const SESSION_DB_SCHEMA_VERSION = 5;

export const OBSERVER_CONFIG_EVENT = "assembly-subtitle-observer:config";
export const OBSERVER_STOP_EVENT = "assembly-subtitle-observer:stop";
export const OBSERVER_ACTIVATE_EVENT = "assembly-subtitle-observer:activate";
export const OBSERVER_BRIDGE_SOURCE = "assembly-subtitle-observer";
export const FRAME_FORWARD_SOURCE = "assembly-subtitle-frame-forward";
export const FRAME_FORWARD_NONCE_SOURCE =
  "assembly-subtitle-frame-forward:nonce";
export const POPUP_PORT_NAME = "assembly-subtitle-popup";
export const OFFSCREEN_DOCUMENT_PATH = "offscreen.html";
export const DEFAULT_RUNTIME_SESSION_SEGMENT_MAX_ENTRIES = 2000;
export const DEFAULT_RUNTIME_SESSION_SEGMENT_MAX_CHARS = 120000;
export const DEFAULT_RUNTIME_SESSION_SEGMENT_MAX_DURATION_MINUTES = 90;
export const SESSION_SEGMENT_PRESETS = {
  stability: {
    maxEntriesPerSegment: 1000,
    maxCharsPerSegment: 60000,
    maxSegmentDurationMinutes: 45,
  },
  balanced: {
    maxEntriesPerSegment: DEFAULT_RUNTIME_SESSION_SEGMENT_MAX_ENTRIES,
    maxCharsPerSegment: DEFAULT_RUNTIME_SESSION_SEGMENT_MAX_CHARS,
    maxSegmentDurationMinutes:
      DEFAULT_RUNTIME_SESSION_SEGMENT_MAX_DURATION_MINUTES,
  },
  capacity: {
    maxEntriesPerSegment: 4000,
    maxCharsPerSegment: 240000,
    maxSegmentDurationMinutes: 120,
  },
} as const;

/**
 * 사용자 지정 분할 임계값의 허용 범위. 최대값은 한 세그먼트의 직렬화 크기가
 * SW persist 경계 상한(8 MiB · 5만 entry, `PERSIST_SESSION_RECORD_MAX_*`)보다
 * 충분히 작게 유지되도록 잡는다. entry 당 메타데이터 약 0.4 KB + 한글 3 byte/자 기준
 * 1만 문장 · 60만 자 ≈ 6 MB 이하.
 */
export const SESSION_SEGMENT_THRESHOLD_LIMITS = {
  maxEntriesPerSegment: { min: 100, max: 10_000 },
  maxCharsPerSegment: { min: 5000, max: 600_000 },
  maxSegmentDurationMinutes: { min: 10, max: 600 },
} as const;

export const SUBTITLE_SELECTOR_CANDIDATES = [
  "#viewSubtit .smi_word:last-child",
  "#viewSubtit .smi_word",
  "#viewSubtit .incont",
  "#viewSubtit span",
  "#viewSubtit",
  ".subtitle_area",
  ".ai_subtitle",
  "[class*='subtitle']",
] as const;

export const DEFAULT_EXTENSION_SETTINGS: ExtensionSettings = {
  autoScroll: true,
  segmentPreset: "balanced",
  keepaliveIntervalMs: 1000,
  pollingFallbackIntervalMs: 200,
  maxBufferLength: 50000,
  maxEntriesPerSegment: DEFAULT_RUNTIME_SESSION_SEGMENT_MAX_ENTRIES,
  maxCharsPerSegment: DEFAULT_RUNTIME_SESSION_SEGMENT_MAX_CHARS,
  maxSegmentDurationMinutes:
    DEFAULT_RUNTIME_SESSION_SEGMENT_MAX_DURATION_MINUTES,
  noiseFilterEnabled: true,
  recentDuplicateMinLength: 8,
  filenamePattern: "{date}_{committee}_{time}",
  txtExportTimestampsEnabled: false,
  txtExportSpeakerEnabled: false,
  txtExportEntryNotesEnabled: false,
  panelSpeakerHighlightEnabled: false,
  panelNarrowEnabled: false,
  runningAutoSaveEnabled: true,
  runningAutoSaveDebounceMs: 800,
  recentCopyLineCount: 5,
  debugLogging: false,
  autoStartEnabled: true,
  filterUnconfirmedEnabled: true,
  presets: [],
};

export const PIPELINE_DEFAULTS = {
  suffixLength: 50,
  previewResyncThreshold: 10,
  previewAmbiguousResyncThreshold: 6,
  confirmedCompactMaxLength: 50000,
  fallbackInternalRawMaxChars: 4096,
  fallbackPreviewMaxChars: 400,
  fallbackPreviewMaxLines: 3,
  unconfirmedFallbackAllowStreak: 6,
  unconfirmedPendingRowsWaitMs: 60_000,
  recentDuplicateMinLength: 8,
  mergeGapSeconds: 5,
  fallbackMergeGapFactor: 0.4,
  mergeMaxChars: 1000,
  keepaliveIntervalMs: 1000,
  recentHistoryEntries: 12,
  recentHistoryCompactLength: 5000,
  recentResyncEntries: 5,
  frameProbeMaxDepth: 3,
  frameProbeMaxFrames: 60,
  observerPollIntervalMs: 180,
  liveLedgerMaxRows: 300,
} as const;

export const ASSEMBLY_HOSTS = [
  "https://assembly.webcast.go.kr/",
  "https://webcast.assembly.go.kr/",
] as const;

export const ASSEMBLY_SITE_MATCH_PATTERNS = [
  "https://assembly.webcast.go.kr/main",
  "https://assembly.webcast.go.kr/main/",
  "https://webcast.assembly.go.kr/main",
  "https://webcast.assembly.go.kr/main/",
  "https://assembly.webcast.go.kr/main/player*",
  "https://webcast.assembly.go.kr/main/player*",
  "https://assembly.webcast.go.kr/main/pressplayer*",
  "https://webcast.assembly.go.kr/main/pressplayer*",
] as const;

export const ASSEMBLY_CAPTURE_MATCH_PATTERNS = [
  "https://assembly.webcast.go.kr/main/player*",
  "https://webcast.assembly.go.kr/main/player*",
  "https://assembly.webcast.go.kr/main/pressplayer*",
  "https://webcast.assembly.go.kr/main/pressplayer*",
] as const;

const ASSEMBLY_HOME_PATH = "/main/";
const ASSEMBLY_HOME_PATH_WITHOUT_TRAILING_SLASH = "/main";
const ASSEMBLY_PLAYER_PATH_PREFIX = "/main/player";
const ASSEMBLY_PRESS_PLAYER_PATH_PREFIX = "/main/pressplayer";
const PLENARY_XCODE = "10";
const PLENARY_XCGCD_PREFIX = "DCM000010";

function normalizeAssemblyPathname(pathname: string): string {
  return pathname.toLowerCase();
}

function isAssemblyHomePath(pathname: string): boolean {
  const normalizedPath = normalizeAssemblyPathname(pathname);
  return (
    normalizedPath === ASSEMBLY_HOME_PATH ||
    normalizedPath === ASSEMBLY_HOME_PATH_WITHOUT_TRAILING_SLASH
  );
}

export function isSupportedAssemblySiteUrl(url?: string): boolean {
  if (typeof url !== "string") {
    return false;
  }

  try {
    const parsed = new URL(url);
    const normalizedPath = normalizeAssemblyPathname(parsed.pathname);
    return (
      isSupportedAssemblyHostname(parsed.hostname) &&
      (isAssemblyHomePath(parsed.pathname) ||
        normalizedPath.startsWith(ASSEMBLY_PLAYER_PATH_PREFIX) ||
        normalizedPath.startsWith(ASSEMBLY_PRESS_PLAYER_PATH_PREFIX))
    );
  } catch {
    return false;
  }
}

export function isSupportedAssemblyUrl(url?: string): boolean {
  if (!isSupportedAssemblySiteUrl(url) || typeof url !== "string") {
    return false;
  }

  return !isAssemblyHomePath(new URL(url).pathname);
}

export function isSupportedAssemblyHostname(hostname: string): boolean {
  return ASSEMBLY_HOSTS.some((host) => {
    try {
      return new URL(host).hostname === hostname;
    } catch {
      return false;
    }
  });
}

export function isAssemblyPlenaryUrl(url?: string): boolean {
  if (typeof url !== "string" || !isSupportedAssemblyUrl(url)) {
    return false;
  }

  try {
    const parsed = new URL(url);
    const xcode = parsed.searchParams.get("xcode")?.trim().toUpperCase();
    const xcgcd = parsed.searchParams.get("xcgcd")?.trim().toUpperCase();
    return (
      xcode === PLENARY_XCODE ||
      Boolean(xcgcd?.startsWith(PLENARY_XCGCD_PREFIX))
    );
  } catch {
    return false;
  }
}
