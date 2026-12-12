import {
  cloneEntry,
  cloneSessionRecord,
  type PersistedSessionStatus,
  type SessionBackupBundle,
  type SessionQualityStats,
  type SessionRecord,
  type SpeakerChannel,
  type SpeakerLabels,
  type StoredSessionRecord,
  type SubtitleEntry,
} from "../core/subtitle-models";
import {
  SESSION_RECORD_VERSION,
  isSupportedAssemblyUrl,
} from "../shared/constants";

export const SESSION_BACKUP_KIND = "assembly-subtitle-session-backup";
export const SESSION_BACKUP_VERSION = "1";
export const SESSION_LIBRARY_TRANSFER_LIMIT_BYTES = 25 * 1024 * 1024;
export const SESSION_LIBRARY_TRANSFER_LIMIT_LABEL = "25 MiB";
// 한 번에 가져오는 파일 합계 상한. 탭 메모리를 보호하기 위한 것으로,
// 넘으면 읽기 전에 거부하므로 부분 반영이 생기지 않는다.
export const SESSION_LIBRARY_TRANSFER_AGGREGATE_LIMIT_BYTES = 100 * 1024 * 1024;
export const SESSION_LIBRARY_TRANSFER_AGGREGATE_LIMIT_LABEL = "100 MiB";
const SUPPORTED_SESSION_BACKUP_VERSIONS = new Set([SESSION_BACKUP_VERSION]);

export interface ParsedSessionImportPayload {
  records: StoredSessionRecord[];
  invalidCount: number;
}

function isRecordLike(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object";
}

function isNumberArray(value: unknown): value is number[] {
  return Array.isArray(value) && value.every((item) => Number.isInteger(item));
}

function isValidDateString(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    !Number.isNaN(Date.parse(value))
  );
}

function sanitizeOptionalString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function sanitizeStringList(
  value: unknown,
  maxItems = 50,
  maxLength = 80,
): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return [
    ...new Set(
      value
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim())
        .filter(Boolean)
        .map((item) => item.slice(0, maxLength)),
    ),
  ].slice(0, maxItems);
}

function sanitizeSpeakerLabels(value: unknown): SpeakerLabels {
  if (!value || typeof value !== "object") {
    return {};
  }

  const labels: SpeakerLabels = {};
  (["primary", "secondary", "unknown"] satisfies SpeakerChannel[]).forEach(
    (channel) => {
      const label = (value as Partial<Record<SpeakerChannel, unknown>>)[
        channel
      ];
      if (typeof label === "string" && label.trim()) {
        labels[channel] = label.trim().slice(0, 80);
      }
    },
  );
  return labels;
}

function sanitizeQualityStats(value: unknown): SessionQualityStats | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }

  const stats = value as Partial<Record<keyof SessionQualityStats, unknown>>;
  const health = stats.health;
  const lastComputedAt = stats.lastComputedAt;
  if (health !== "good" && health !== "warning" && health !== "unstable") {
    return undefined;
  }
  if (!isValidDateString(lastComputedAt)) {
    return undefined;
  }

  const entryCount = Number(stats.entryCount);
  const charCount = Number(stats.charCount);
  const estimatedBytes = Number(stats.estimatedBytes);
  if (
    !Number.isFinite(entryCount) ||
    !Number.isFinite(charCount) ||
    !Number.isFinite(estimatedBytes)
  ) {
    return undefined;
  }

  return {
    health,
    entryCount: Math.max(0, Math.floor(entryCount)),
    charCount: Math.max(0, Math.floor(charCount)),
    estimatedBytes: Math.max(0, Math.floor(estimatedBytes)),
    fallbackOnly:
      typeof stats.fallbackOnly === "boolean" ? stats.fallbackOnly : undefined,
    lastComputedAt,
  };
}

function sanitizeOptionalNullableDateString(
  value: unknown,
): string | null | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === null) {
    return null;
  }
  return isValidDateString(value) ? value : undefined;
}

function sanitizePersistedStatus(
  value: unknown,
): PersistedSessionStatus | undefined {
  return value === "running" || value === "stopped" || value === "saved"
    ? value
    : undefined;
}

function sanitizeLineageId(value: unknown): string | undefined {
  const lineageId = sanitizeOptionalString(value).trim();
  return lineageId ? lineageId : undefined;
}

function sanitizeSegmentNumber(value: unknown): number | undefined {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 1
    ? Math.floor(parsed)
    : undefined;
}

function sanitizeSubtitleEntry(value: unknown): SubtitleEntry | undefined {
  if (!isRecordLike(value)) {
    return undefined;
  }

  const id = sanitizeOptionalString(value.id);
  const text = sanitizeOptionalString(value.text);
  const timestamp = isValidDateString(value.timestamp)
    ? value.timestamp
    : undefined;
  const startTime = isValidDateString(value.startTime)
    ? value.startTime
    : undefined;
  const endTime = isValidDateString(value.endTime) ? value.endTime : undefined;
  if (
    !id ||
    timestamp === undefined ||
    startTime === undefined ||
    endTime === undefined
  ) {
    return undefined;
  }

  return {
    id,
    text,
    timestamp,
    startTime,
    endTime,
    sourceSelector:
      "sourceSelector" in value
        ? sanitizeOptionalString(value.sourceSelector, "") || undefined
        : undefined,
    sourceFramePath:
      "sourceFramePath" in value && value.sourceFramePath !== undefined
        ? isNumberArray(value.sourceFramePath)
          ? [...value.sourceFramePath]
          : undefined
        : undefined,
    sourceNodeKey:
      "sourceNodeKey" in value
        ? sanitizeOptionalString(value.sourceNodeKey, "") || undefined
        : undefined,
    sourceCaptureMode:
      value.sourceCaptureMode === "structured" ||
      value.sourceCaptureMode === "fallback"
        ? value.sourceCaptureMode
        : undefined,
    speakerColor:
      "speakerColor" in value
        ? sanitizeOptionalString(value.speakerColor, "") || undefined
        : undefined,
    speakerChannel:
      value.speakerChannel === "primary" ||
      value.speakerChannel === "secondary" ||
      value.speakerChannel === "unknown"
        ? value.speakerChannel
        : undefined,
    speakerChanged:
      typeof value.speakerChanged === "boolean"
        ? value.speakerChanged
        : undefined,
    originalText:
      "originalText" in value
        ? sanitizeOptionalString(value.originalText, "") || undefined
        : undefined,
    highlighted:
      typeof value.highlighted === "boolean" ? value.highlighted : undefined,
    entryNote:
      "entryNote" in value
        ? sanitizeOptionalString(value.entryNote, "") || undefined
        : undefined,
    labels: sanitizeStringList(value.labels),
    speakerLabel:
      "speakerLabel" in value
        ? sanitizeOptionalString(value.speakerLabel, "") || undefined
        : undefined,
    sourceEntryIds: sanitizeStringList(value.sourceEntryIds, 200, 160),
  };
}

function sanitizeStoredSessionRecord(
  value: unknown,
): StoredSessionRecord | undefined {
  if (
    !isRecordLike(value) ||
    typeof value.id !== "string" ||
    !Array.isArray(value.entries)
  ) {
    return undefined;
  }

  const id = value.id.trim();
  if (!id) {
    return undefined;
  }

  const entries = value.entries.map((entry) => sanitizeSubtitleEntry(entry));
  if (entries.some((entry) => entry === undefined)) {
    return undefined;
  }

  const startedAt = isValidDateString(value.startedAt)
    ? value.startedAt
    : undefined;
  const createdAt = isValidDateString(value.createdAt)
    ? value.createdAt
    : undefined;
  const updatedAt = isValidDateString(value.updatedAt)
    ? value.updatedAt
    : undefined;
  const endedAt = sanitizeOptionalNullableDateString(value.endedAt);
  if (
    startedAt === undefined ||
    createdAt === undefined ||
    updatedAt === undefined
  ) {
    return undefined;
  }
  if ("endedAt" in value && endedAt === undefined) {
    return undefined;
  }

  const status = sanitizePersistedStatus(value.status);
  if ("status" in value && status === undefined) {
    return undefined;
  }

  if (
    "pinnedAt" in value &&
    sanitizeOptionalNullableDateString(value.pinnedAt) === undefined
  ) {
    return undefined;
  }

  const sourceUrlCandidate = sanitizeOptionalString(value.sourceUrl);
  const sourceUrl = isSupportedAssemblyUrl(sourceUrlCandidate)
    ? sourceUrlCandidate
    : "";

  return {
    id,
    version:
      typeof value.version === "string" && value.version
        ? value.version
        : SESSION_RECORD_VERSION,
    title: sanitizeOptionalString(value.title, "국회 자막 세션"),
    committeeName: sanitizeOptionalString(value.committeeName),
    sourceUrl,
    startedAt,
    endedAt: endedAt ?? null,
    createdAt,
    updatedAt,
    subtitleCount:
      typeof value.subtitleCount === "number" &&
      Number.isFinite(value.subtitleCount)
        ? value.subtitleCount
        : entries.length,
    charCount:
      typeof value.charCount === "number" && Number.isFinite(value.charCount)
        ? value.charCount
        : entries.reduce((sum, entry) => sum + entry!.text.length, 0),
    status: status ?? "saved",
    starred: typeof value.starred === "boolean" ? value.starred : undefined,
    pinnedAt: sanitizeOptionalNullableDateString(value.pinnedAt) ?? undefined,
    note: typeof value.note === "string" ? value.note : undefined,
    tags: sanitizeStringList(value.tags),
    category:
      typeof value.category === "string"
        ? value.category.trim().slice(0, 120)
        : undefined,
    speakerLabels: sanitizeSpeakerLabels(value.speakerLabels),
    qualityStats: sanitizeQualityStats(value.qualityStats),
    lineageId: sanitizeLineageId(value.lineageId),
    segmentNumber: sanitizeSegmentNumber(value.segmentNumber),
    entries: entries.map((entry) => cloneEntry(entry!)),
  };
}

function cloneImportedRecord(record: StoredSessionRecord): StoredSessionRecord {
  return {
    id: record.id,
    version: record.version,
    title: record.title,
    committeeName: record.committeeName,
    sourceUrl: record.sourceUrl,
    startedAt: record.startedAt,
    endedAt: record.endedAt,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    subtitleCount: record.subtitleCount,
    charCount: record.charCount,
    status: record.status,
    starred: record.starred,
    pinnedAt: record.pinnedAt,
    note: record.note,
    tags: record.tags ? [...record.tags] : undefined,
    category: record.category,
    speakerLabels: record.speakerLabels
      ? { ...record.speakerLabels }
      : undefined,
    qualityStats: record.qualityStats ? { ...record.qualityStats } : undefined,
    lineageId: record.lineageId,
    segmentNumber: record.segmentNumber,
    entries: record.entries.map((entry) => cloneEntry(entry)),
  };
}

function normalizeImportList(value: unknown): ParsedSessionImportPayload {
  if (!Array.isArray(value)) {
    throw new Error("가져온 JSON 형식이 올바르지 않습니다.");
  }

  const records = value
    .map((item) => sanitizeStoredSessionRecord(item))
    .filter((item): item is StoredSessionRecord => Boolean(item));
  return {
    records: records.map(cloneImportedRecord),
    invalidCount: value.length - records.length,
  };
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

export function assertSessionLibraryTransferSizeWithinLimit(
  byteLength: number,
  actionLabel: "전체 JSON 백업" | "JSON 가져오기",
): void {
  if (!Number.isFinite(byteLength) || byteLength < 0) {
    return;
  }

  if (byteLength <= SESSION_LIBRARY_TRANSFER_LIMIT_BYTES) {
    return;
  }

  throw new Error(
    `${actionLabel} 작업은 ${SESSION_LIBRARY_TRANSFER_LIMIT_LABEL} 이하에서만 지원합니다. ` +
      "기록 화면에서 각 세그먼트 전체를 JSON으로 개별 저장한 뒤 파일별로 가져오세요(각 파일도 25 MiB 이하). " +
      "같은 기록을 시간 범위나 일부 자막으로 나누면 복원 시 합쳐지지 않습니다. 단일 세그먼트가 한도를 넘으면 현재 JSON 복원은 지원하지 않습니다.",
  );
}

export function buildSessionBackupBundle(
  sessions: SessionRecord[],
  exportedAt = new Date().toISOString(),
): SessionBackupBundle {
  return {
    kind: SESSION_BACKUP_KIND,
    version: SESSION_BACKUP_VERSION,
    exportedAt,
    sessions: sessions.map((session) => cloneSessionRecord(session)),
  };
}

export function buildSessionBackupFilename(exportedAt = new Date()): string {
  const year = exportedAt.getFullYear();
  const month = pad(exportedAt.getMonth() + 1);
  const date = pad(exportedAt.getDate());
  const hours = pad(exportedAt.getHours());
  const minutes = pad(exportedAt.getMinutes());
  const seconds = pad(exportedAt.getSeconds());
  return `assembly_subtitle_backup_${year}${month}${date}_${hours}${minutes}${seconds}.json`;
}

export function buildSessionBackupPartFilename(
  exportedAt: Date,
  groupId: string,
  part: number,
  total: number,
): string {
  const base = buildSessionBackupFilename(exportedAt).replace(/\.json$/, "");
  const width = Math.max(2, String(total).length);
  // 같은 초에 만든 분할 백업끼리 파일명이 겹치지 않도록 그룹 식별자를 붙인다.
  // 가져오기는 JSON 안의 split.groupId로 판별하므로 파일명과 무관하다.
  const groupSuffix =
    groupId.replace(/[^A-Za-z0-9]/g, "").slice(-8) || "nogroup";
  return `${base}_part${String(part).padStart(width, "0")}of${String(total).padStart(width, "0")}_g${groupSuffix}.json`;
}

function isBackupSplitInfoLike(value: unknown): boolean {
  if (!isRecordLike(value)) {
    return false;
  }
  const groupId = value.groupId;
  const part = Number(value.part);
  const total = Number(value.total);
  return (
    typeof groupId === "string" &&
    groupId.trim().length > 0 &&
    Number.isInteger(part) &&
    part >= 1 &&
    Number.isInteger(total) &&
    total >= part
  );
}

export interface ParsedBackupSplitInfo {
  groupId: string;
  part: number;
  total: number;
}

function toSplitInfo(record: Record<string, unknown>): ParsedBackupSplitInfo {
  return {
    groupId: (record.groupId as string).trim(),
    part: Number(record.part),
    total: Number(record.total),
  };
}

/**
 * 분할 백업 파트 표시를 읽는다. 번들 전체·split 객체 모두 받는다.
 * 단일 파일·구버전·형식 오류면 null.
 */
export function extractBackupSplitInfo(
  value: unknown,
): ParsedBackupSplitInfo | null {
  if (isRecordLike(value) && "split" in value) {
    return isBackupSplitInfoLike(value.split)
      ? toSplitInfo(value.split as Record<string, unknown>)
      : null;
  }
  return isBackupSplitInfoLike(value)
    ? toSplitInfo(value as Record<string, unknown>)
    : null;
}

export interface BackupSplitGroupSummary {
  groupId: string;
  total: number;
  parts: number[];
  complete: boolean;
}

/** 같은 그룹의 확인된 파트 번호를 모아 누락 여부를 판단한다. */
export function summarizeBackupSplitGroups(
  infos: ParsedBackupSplitInfo[],
): BackupSplitGroupSummary[] {
  const byGroup = new Map<string, { total: number; parts: Set<number> }>();
  for (const info of infos) {
    const group = byGroup.get(info.groupId) ?? {
      total: info.total,
      parts: new Set<number>(),
    };
    group.total = Math.max(group.total, info.total);
    group.parts.add(info.part);
    byGroup.set(info.groupId, group);
  }
  return [...byGroup.entries()].map(([groupId, group]) => {
    const parts = [...group.parts].sort((left, right) => left - right);
    return {
      groupId,
      total: group.total,
      parts,
      complete:
        parts.length >= group.total &&
        parts.every((part, index) => part === index + 1),
    };
  });
}

export function parseSessionImportPayload(
  value: unknown,
): ParsedSessionImportPayload {
  const singleRecord = sanitizeStoredSessionRecord(value);
  if (singleRecord) {
    return {
      records: [cloneImportedRecord(singleRecord)],
      invalidCount: 0,
    };
  }

  if (
    isRecordLike(value) &&
    value.kind === SESSION_BACKUP_KIND &&
    typeof value.version === "string" &&
    SUPPORTED_SESSION_BACKUP_VERSIONS.has(value.version) &&
    isValidDateString(value.exportedAt)
  ) {
    return normalizeImportList(value.sessions);
  }

  throw new Error("가져온 JSON 형식이 올바르지 않습니다.");
}
