import type {
  ExportFormat,
  SessionRecord,
  SpeakerLabels,
  StoredSessionRecord,
  SubtitleEntry,
} from "../core/subtitle-models";

export interface AssemblyPreset {
  id: string;
  name: string;
  url: string;
  committeeName: string;
  autoStartEnabled: boolean;
  noiseFilterEnabled: boolean;
}

export type SegmentPreset = "stability" | "balanced" | "capacity" | "custom";

export interface ExtensionSettings {
  autoScroll: boolean;
  segmentPreset: SegmentPreset;
  keepaliveIntervalMs: number;
  pollingFallbackIntervalMs: number;
  maxBufferLength: number;
  maxEntriesPerSegment: number;
  maxCharsPerSegment: number;
  maxSegmentDurationMinutes: number;
  noiseFilterEnabled: boolean;
  recentDuplicateMinLength: number;
  filenamePattern: string;
  txtExportTimestampsEnabled: boolean;
  txtExportSpeakerEnabled: boolean;
  txtExportEntryNotesEnabled: boolean;
  /** 우측 패널 수집된 자막에 발언자 색·뱃지 표시 */
  panelSpeakerHighlightEnabled: boolean;
  /** 우측 패널을 좁은 폭(320px)으로 표시 */
  panelNarrowEnabled: boolean;
  runningAutoSaveEnabled: boolean;
  runningAutoSaveDebounceMs: number;
  recentCopyLineCount: number;
  debugLogging: boolean;
  autoStartEnabled: boolean;
  filterUnconfirmedEnabled: boolean;
  presets: AssemblyPreset[];
}

export interface ExportPayload {
  filename: string;
  format: ExportFormat;
  mimeType: string;
  content: string;
}

export interface SessionListOptions {
  limit?: number;
}

export interface SessionPageOptions {
  page: number;
  pageSize: number;
  starredOnly?: boolean;
  signal?: AbortSignal;
}

export interface SessionPageResult {
  sessions: SessionRecord[];
  totalCount: number;
  page: number;
  pageSize: number;
}

export interface SessionLineageSearchHit {
  /** 일치한 세그먼트 세션 id. 편집·내보내기 범위(전체 lineage)와 구분된다. */
  sessionId: string;
  /** 본문·자막 메모 일치 시에만 존재한다. */
  entryId?: string;
  field: SessionSearchHit["field"];
  snippet: string;
  segmentNumber?: number;
}

export interface SessionLineageSummary {
  lineageId: string;
  representativeSessionId: string;
  title: string;
  committeeName: string;
  sourceUrl: string;
  startedAt: string;
  endedAt: string | null;
  updatedAt: string;
  segmentCount: number;
  subtitleCount: number;
  charCount: number;
  status: SessionRecord["status"];
  starred: boolean;
  pinnedAt: string | null;
  note: string;
  sessionIds: string[];
  representativeSession: SessionRecord;
}

export interface SessionLineagePageResult {
  lineages: SessionLineageSummary[];
  totalCount: number;
  page: number;
  pageSize: number;
}

export interface SessionLineageSearchPageResult extends SessionLineagePageResult {
  /** lineageId → 대표 일치 정보. 일치 없는 lineage는 키가 없다. */
  hits: Record<string, SessionLineageSearchHit>;
}

export interface SessionExportOptions {
  filenamePattern?: string;
  entries?: SubtitleEntry[];
  entryIds?: string[];
  txtExportTimestampsEnabled?: boolean;
  txtExportSpeakerEnabled?: boolean;
  txtExportEntryNotesEnabled?: boolean;
  filenameSuffix?: string;
  timeRange?: {
    from?: string;
    to?: string;
  };
}

export interface SessionMetadataPatch {
  starred?: boolean;
  pinnedAt?: string | null;
  note?: string;
  tags?: string[];
  category?: string;
  speakerLabels?: SpeakerLabels;
}

export interface SessionContentPatch {
  entries?: SubtitleEntry[];
  expectedEntries?: readonly SubtitleEntry[];
  entryEdit?: {
    id: string;
    expected?: SubtitleEntry;
    changes: Partial<
      Pick<
        SubtitleEntry,
        "text" | "speakerLabel" | "entryNote" | "labels" | "highlighted"
      >
    >;
  };
  tags?: string[];
  category?: string;
  speakerLabels?: SpeakerLabels;
}

export interface SessionSearchHit {
  field: "title" | "committeeName" | "note" | "tag" | "category" | "entry";
  entryId?: string;
  text: string;
}

export interface SessionSearchResult {
  session: SessionRecord;
  matchCount: number;
  firstHit: SessionSearchHit | null;
}

export interface SessionSearchOptions {
  query?: string;
  starredOnly?: boolean;
  tag?: string;
  category?: string;
  highlightedOnly?: boolean;
  page: number;
  pageSize: number;
  signal?: AbortSignal;
}

export interface SessionSearchPageResult {
  results: SessionSearchResult[];
  totalCount: number;
  page: number;
  pageSize: number;
}

export interface SessionImportSummary {
  addedCount: number;
  updatedCount: number;
  keptCount: number;
  failedCount: number;
}

export type SessionLongTaskKind = "backup" | "import";

export interface SessionLongTaskProgress {
  kind: SessionLongTaskKind;
  phase: string;
  completed: number;
  total: number;
  message: string;
}

export interface SessionLongTaskOptions {
  signal?: AbortSignal;
  onProgress?: (progress: SessionLongTaskProgress) => void;
}

export interface BuildSessionLibraryBackupExportOptions extends SessionLongTaskOptions {
  pageSize?: number;
}

export type ImportSessionRecordsOptions = SessionLongTaskOptions;

export interface StartupCleanupSummary {
  detectedCount: number;
  closedCount: number;
  failedCount: number;
}

export interface PersistReplaySummary {
  queuedCount: number;
  replayedCount: number;
  skippedCount: number;
  failedCount: number;
}

export interface ReplayQueuedExitPersistOptions {
  /** 한 번의 작업에서 처리할 최대 스냅샷 수. 미지정 시 모두 처리한다. */
  limit?: number;
  /** true 이면 재시도 중단(dead-letter) 항목도 다시 시도한다. 수동 복구용. */
  includeDeadLetter?: boolean;
}

export interface PersistReplayDiagnostics {
  lastReplayAt: string | null;
  lastReplayQueuedCount: number;
  lastReplayReplayedCount: number;
  lastReplaySkippedCount: number;
  lastReplayFailedCount: number;
  lastReplayError: string | null;
  /** 3회 연속 replay 실패로 재시도를 중단한 세션 id 목록 (항목은 보존). */
  lastReplayDeadLetterSessionIds: string[];
  lastCleanupAt: string | null;
  lastCleanupDetectedCount: number;
  lastCleanupClosedCount: number;
  lastCleanupFailedCount: number;
  lastCleanupError: string | null;
  lastQueueWriteError: string | null;
  lastPageExitPersistAttemptAt: string | null;
  lastPageExitPersistSessionId: string | null;
  lastPageExitPersistEntryCount: number;
  lastPageExitPersistError: string | null;
  lastError: string | null;
}

export interface QueuedExitPersistRecord {
  sessionId: string;
  queuedAt: string;
  record: SessionRecord;
  /** 누적 replay 실패 횟수. 임계값 초과 시 재시도 중단(dead-letter). */
  failedAttempts: number;
}

export interface SessionLibraryPreview {
  id: string;
  title: string;
  committeeName: string;
  updatedAt: string;
}

export interface SessionLibraryOverview {
  totalCount: number;
  previewSessions: SessionLibraryPreview[];
}

export interface LibraryBackupExport {
  sessionCount: number;
  payload: ExportPayload;
}

export interface LibraryBackupPartExport {
  part: number;
  total: number;
  sessionCount: number;
  payload: ExportPayload;
}

export interface LibraryBackupPartExports {
  groupId: string;
  totalParts: number;
  sessionCount: number;
  parts: LibraryBackupPartExport[];
}

export interface SessionStoreApi {
  saveSession: (
    session: SessionRecord,
    options?: {
      clearQueuedUpToUpdatedAt?: string;
      preserveTimestamps?: boolean;
      skipIfStoredNewer?: boolean;
    },
  ) => Promise<SessionRecord>;
  upsertSessionRecord: (session: SessionRecord) => Promise<SessionRecord>;
  updateSessionMetadata: (
    sessionId: string,
    patch: SessionMetadataPatch,
  ) => Promise<SessionRecord>;
  updateSessionContent: (
    sessionId: string,
    patch: SessionContentPatch,
  ) => Promise<SessionRecord>;
  loadSession: (id: string) => Promise<SessionRecord | undefined>;
  loadSessionsByIds: (ids: string[]) => Promise<SessionRecord[]>;
  listSessionLineageSegments: (lineageId: string) => Promise<SessionRecord[]>;
  listSessions: (options?: SessionListOptions) => Promise<SessionRecord[]>;
  listSessionsPage: (options: SessionPageOptions) => Promise<SessionPageResult>;
  listSessionLineagesPage: (
    options: SessionPageOptions,
  ) => Promise<SessionLineagePageResult>;
  getSessionLibraryOverview: (
    previewLimit?: number,
  ) => Promise<SessionLibraryOverview>;
  buildSessionLibraryBackupExport: (
    options?: BuildSessionLibraryBackupExportOptions,
  ) => Promise<LibraryBackupExport>;
  buildSessionLibraryBackupPartExports: (
    options?: BuildSessionLibraryBackupExportOptions,
  ) => Promise<LibraryBackupPartExports>;
  deleteSession: (id: string) => Promise<void>;
  deleteSessionLineage: (lineageId: string) => Promise<void>;
  deleteAllSessions: () => Promise<void>;
  updateSessionLineageMetadata: (
    lineageId: string,
    patch: SessionMetadataPatch,
  ) => Promise<SessionRecord[]>;
  updateRunningSession: (session: SessionRecord) => Promise<SessionRecord>;
  replayQueuedExitPersistRecords: (
    options?: ReplayQueuedExitPersistOptions,
  ) => Promise<PersistReplaySummary>;
  importSessionRecords: (
    sessions: StoredSessionRecord[],
    options?: ImportSessionRecordsOptions,
  ) => Promise<SessionImportSummary>;
  exportSessionData: (
    session: SessionRecord,
    format: ExportFormat,
    options?: SessionExportOptions,
  ) => Promise<ExportPayload>;
  exportSessionLineageData: (
    lineageId: string,
    format: ExportFormat,
    options?: SessionExportOptions,
  ) => Promise<ExportPayload>;
  closeRunningSessionsOnStartup: (options?: {
    cutoffMs?: number;
  }) => Promise<StartupCleanupSummary>;
}
