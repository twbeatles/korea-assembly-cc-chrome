import { SESSION_RECORD_VERSION } from "../shared/constants";
import { createPrefixedRandomToken } from "../shared/random-token";

export type ExportFormat = "txt" | "srt" | "vtt" | "json" | "md" | "csv";
export type CaptureStatus = "idle" | "running" | "stopped" | "error";
export type PersistedSessionStatus = "running" | "stopped" | "saved";
export type SpeakerChannel = "primary" | "secondary" | "unknown";
export type SubtitleCaptureMode = "structured" | "fallback";

export interface SessionQualityStats {
  health: "good" | "warning" | "unstable";
  entryCount: number;
  charCount: number;
  estimatedBytes: number;
  fallbackOnly?: boolean;
  lastComputedAt: string;
}

export type SpeakerLabels = Partial<Record<SpeakerChannel, string>>;

export interface SubtitleEntry {
  id: string;
  text: string;
  timestamp: string;
  startTime: string;
  endTime: string;
  sourceSelector?: string;
  sourceFramePath?: number[];
  sourceNodeKey?: string;
  sourceCaptureMode?: SubtitleCaptureMode;
  speakerColor?: string;
  speakerChannel?: SpeakerChannel;
  speakerChanged?: boolean;
  originalText?: string;
  highlighted?: boolean;
  entryNote?: string;
  labels?: string[];
  speakerLabel?: string;
  sourceEntryIds?: string[];
}

export interface SessionRecord {
  id: string;
  version: string;
  title: string;
  committeeName: string;
  sourceUrl: string;
  startedAt: string;
  endedAt: string | null;
  createdAt: string;
  updatedAt: string;
  subtitleCount: number;
  charCount: number;
  status: PersistedSessionStatus;
  starred: boolean;
  pinnedAt: string | null;
  note: string;
  tags?: string[];
  category?: string;
  speakerLabels?: SpeakerLabels;
  qualityStats?: SessionQualityStats;
  lineageId?: string;
  segmentNumber?: number;
  /**
   * 수집 탭이 스냅샷을 만들 때마다 늘리는 번호. 늦게 도착한 이전 스냅샷을
   * 저장소가 구분한다. 내부용이라 JSON 내보내기·백업에는 넣지 않는다.
   */
  captureRevision?: number;
  /** 마지막으로 반영한 수집 스냅샷 시각. 편집 시각과 분리한다. */
  captureUpdatedAt?: string;
  /**
   * 사용자가 삭제·병합·분할로 없앤 자막 id. 값이 있으면(빈 배열 포함) 저장된 자막
   * 구성이 수집 스냅샷보다 우선한다. 내부용이라 JSON 내보내기·백업에는 넣지 않는다.
   */
  removedEntryIds?: string[];
  entries: SubtitleEntry[];
}

export type StoredSessionRecord = Omit<
  SessionRecord,
  | "starred"
  | "pinnedAt"
  | "note"
  | "tags"
  | "category"
  | "speakerLabels"
  | "qualityStats"
> &
  Partial<
    Pick<
      SessionRecord,
      | "starred"
      | "pinnedAt"
      | "note"
      | "tags"
      | "category"
      | "speakerLabels"
      | "qualityStats"
    >
  >;

export interface SessionBackupSplitInfo {
  groupId: string;
  part: number;
  total: number;
}

export interface SessionBackupBundle {
  kind: string;
  version: string;
  exportedAt: string;
  sessions: SessionRecord[];
  /** 분할 백업 파트 표시. 없으면 단일 파일 백업이다. 구버전 가져오기는 무시한다. */
  split?: SessionBackupSplitInfo;
}

export interface SessionState {
  sessionId: string;
  lineageId: string;
  segmentNumber: number;
  status: CaptureStatus;
  title: string;
  committeeName: string;
  sourceUrl: string;
  startedAt: string | null;
  endedAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  entries: SubtitleEntry[];
  previewText: string;
  pendingPreviews: string[];
  confirmedCompact: string;
  trailingSuffix: string;
  lastObservedRaw: string;
  lastProcessedRaw: string;
  previewDesyncCount: number;
  previewAmbiguousSkipCount: number;
  currentSelector: string;
  currentFramePath: number[];
  observerActive: boolean;
  lastObserverEventAt: number | null;
  lastKeepaliveAt: number | null;
  lastPersistedAt: string | null;
  lastCommittedResetAt: number | null;
}

export function createId(prefix: string): string {
  return createPrefixedRandomToken(prefix);
}

export function resolveSessionLineageId(
  sessionId: string,
  lineageId?: string | null,
): string {
  return typeof lineageId === "string" && lineageId.trim().length > 0
    ? lineageId
    : sessionId;
}

export function resolveSessionSegmentNumber(
  segmentNumber?: number | null,
): number {
  return typeof segmentNumber === "number" &&
    Number.isFinite(segmentNumber) &&
    segmentNumber >= 1
    ? Math.floor(segmentNumber)
    : 1;
}

export function cloneEntry(entry: SubtitleEntry): SubtitleEntry {
  return {
    ...entry,
    sourceFramePath: entry.sourceFramePath
      ? [...entry.sourceFramePath]
      : undefined,
    labels: entry.labels ? [...entry.labels] : undefined,
    sourceEntryIds: entry.sourceEntryIds
      ? [...entry.sourceEntryIds]
      : undefined,
  };
}

export function cloneSessionRecord(record: SessionRecord): SessionRecord {
  return {
    ...record,
    pinnedAt: record.pinnedAt,
    note: record.note,
    tags: record.tags ? [...record.tags] : undefined,
    speakerLabels: record.speakerLabels
      ? { ...record.speakerLabels }
      : undefined,
    qualityStats: record.qualityStats ? { ...record.qualityStats } : undefined,
    removedEntryIds: record.removedEntryIds
      ? [...record.removedEntryIds]
      : undefined,
    entries: record.entries.map(cloneEntry),
  };
}

/** 백업 파일용 복제. 저장소 내부 표식을 뺀다. */
export function cloneSessionRecordForBackup(
  record: SessionRecord,
): SessionRecord {
  return {
    ...cloneSessionRecord(record),
    captureRevision: undefined,
    captureUpdatedAt: undefined,
    removedEntryIds: undefined,
  };
}

export function cloneState(state: SessionState): SessionState {
  return {
    ...state,
    entries: state.entries.map(cloneEntry),
    pendingPreviews: [...state.pendingPreviews],
    currentFramePath: [...state.currentFramePath],
  };
}

export function getSessionCharCount(entries: SubtitleEntry[]): number {
  return entries.reduce((sum, entry) => sum + entry.text.length, 0);
}

export function withSessionEntries(
  session: SessionRecord,
  entries: SubtitleEntry[],
): SessionRecord {
  const nextEntries = entries.map(cloneEntry);
  return {
    ...cloneSessionRecord(session),
    entries: nextEntries,
    subtitleCount: nextEntries.length,
    charCount: getSessionCharCount(nextEntries),
  };
}

export function createEmptySessionState(
  sourceUrl: string,
  title = "",
  committeeName = "",
): SessionState {
  const sessionId = createId("session");
  return {
    sessionId,
    lineageId: sessionId,
    segmentNumber: 1,
    status: "idle",
    title,
    committeeName,
    sourceUrl,
    startedAt: null,
    endedAt: null,
    createdAt: null,
    updatedAt: null,
    entries: [],
    previewText: "",
    pendingPreviews: [],
    confirmedCompact: "",
    trailingSuffix: "",
    lastObservedRaw: "",
    lastProcessedRaw: "",
    previewDesyncCount: 0,
    previewAmbiguousSkipCount: 0,
    currentSelector: "",
    currentFramePath: [],
    observerActive: false,
    lastObserverEventAt: null,
    lastKeepaliveAt: null,
    lastPersistedAt: null,
    lastCommittedResetAt: null,
  };
}

export function toSessionRecord(
  state: SessionState,
  persistedStatus: PersistedSessionStatus,
): SessionRecord {
  const createdAt =
    state.createdAt ?? state.startedAt ?? new Date().toISOString();
  const startedAt = state.startedAt ?? createdAt;
  const updatedAt = state.updatedAt ?? new Date().toISOString();
  const endedAt =
    state.endedAt ?? (persistedStatus === "running" ? null : updatedAt);
  const entries = state.entries.map(cloneEntry);

  return {
    id: state.sessionId,
    version: SESSION_RECORD_VERSION,
    title: state.title || "국회 자막 세션",
    committeeName: state.committeeName,
    sourceUrl: state.sourceUrl,
    startedAt,
    endedAt,
    createdAt,
    updatedAt,
    subtitleCount: entries.length,
    charCount: getSessionCharCount(entries),
    status: persistedStatus,
    starred: false,
    pinnedAt: null,
    note: "",
    tags: [],
    category: "",
    speakerLabels: {},
    lineageId: resolveSessionLineageId(state.sessionId, state.lineageId),
    segmentNumber: resolveSessionSegmentNumber(state.segmentNumber),
    entries,
  };
}
