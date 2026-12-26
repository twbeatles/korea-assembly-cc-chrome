import {
  compareCaptureSnapshots,
  type CaptureSnapshotVersion,
} from "../capture-snapshot-order";
import { compareIsoTimestamps } from "../../shared/timestamps";
import {
  cloneSessionRecord,
  type SessionRecord,
} from "../../core/subtitle-models";
import type { QueuedExitPersistRecord } from "../types";
import {
  EXIT_PERSIST_INDEX_STORAGE_KEY,
  EXIT_PERSIST_QUEUE_PREFIXES,
  SESSION_DELETED_PREFIX,
  getQueuedRecordStorageKey,
  getQueuedFailureStorageKey,
  getQueuedSnapshotPrefix,
  getQueuedSnapshotStorageKey,
  hasChromeStorageLocal,
  readChromeLocalEntriesByPrefix,
} from "./keys";
import {
  addSessionIdToExitPersistIndex,
  removeSessionIdFromExitPersistIndex,
  writeExitPersistIndex,
} from "./index-store";
import { isSessionDeleted } from "./tombstones";
import { updatePersistReplayDiagnostics } from "./diagnostics";
import { memoryDeletedSessionTombstones, memoryQueuedRecords } from "./state";
import {
  cloneQueuedRecord,
  compareQueuedRecordFreshness,
  mergeQueuedRecordCollections,
  sanitizeQueuedRecord,
} from "./sanitize";

/** replay 연속 실패 임계값. 초과 시 재시도를 중단하고 진단에 고정한다. */
export const QUEUED_EXIT_PERSIST_DEAD_LETTER_AFTER_FAILURES = 3;

function readStoredQueueRecord(
  entries: Record<string, unknown>,
  key: string,
): QueuedExitPersistRecord | undefined {
  const queued = sanitizeQueuedRecord(entries[key]);
  const failures = entries[getQueuedFailureStorageKey(key)];
  if (
    queued &&
    typeof failures === "number" &&
    Number.isSafeInteger(failures)
  ) {
    queued.failedAttempts = Math.max(queued.failedAttempts, failures);
  }
  return queued;
}

/** 종료 복구 큐 enqueue/list/clear (단일 책임: durable 큐 연산). */
async function readSessionQueue(sessionId: string) {
  const snapshot = await readChromeLocalEntriesByPrefix([
    getQueuedRecordStorageKey(sessionId),
    getQueuedFailureStorageKey(getQueuedRecordStorageKey(sessionId)),
    getQueuedSnapshotPrefix(sessionId),
  ]);
  return Object.keys(snapshot).flatMap((key) => {
    const queued = readStoredQueueRecord(snapshot, key);
    return queued?.sessionId === sessionId ? [{ key, queued }] : [];
  });
}

function rememberQueuedRecord(record: QueuedExitPersistRecord): void {
  const current = memoryQueuedRecords.get(record.sessionId);
  if (!current || compareQueuedRecordFreshness(record, current) >= 0) {
    memoryQueuedRecords.set(record.sessionId, record);
  }
}

export async function queueExitPersistRecord(
  record: SessionRecord,
): Promise<void> {
  if (!record.id || record.status !== "stopped") {
    return;
  }

  if (await isSessionDeleted(record.id, record.updatedAt)) {
    return;
  }

  // 같은 세션의 재큐는 실패 카운터를 유지한다. 탭 종료 때마다 스냅샷 시각이
  // 새로워져도 저장 실패 자체는 이어지므로, 0으로 되돌리면 poison record가
  // dead-letter에 절대 도달하지 못한다. 스냅샷 내용은 새 것으로 교체한다.
  const previous = hasChromeStorageLocal()
    ? await readSessionQueue(record.id).catch(() => [])
    : [];
  const preservedAttempts = Math.max(
    memoryQueuedRecords.get(record.id)?.failedAttempts ?? 0,
    ...previous.map(({ queued }) => queued.failedAttempts),
  );
  const nextRecord: QueuedExitPersistRecord = {
    sessionId: record.id,
    queuedAt: new Date().toISOString(),
    record: cloneSessionRecord(record),
    failedAttempts: preservedAttempts,
  };
  rememberQueuedRecord(nextRecord);

  if (!hasChromeStorageLocal()) {
    return;
  }

  try {
    await chrome.storage.local.set({
      [getQueuedSnapshotStorageKey(record)]: cloneQueuedRecord(nextRecord),
    });
    await addSessionIdToExitPersistIndex(record.id);
    await updatePersistReplayDiagnostics((current) => ({
      ...current,
      lastQueueWriteError: null,
    })).catch(() => {
      // Queue write succeeded; diagnostics update is best-effort.
    });
  } catch (error) {
    await updatePersistReplayDiagnostics((current) => ({
      ...current,
      lastQueueWriteError:
        error instanceof Error
          ? error.message
          : "queued exit persist write failed",
    })).catch(() => {
      // Preserve the original queue write failure even if diagnostics cannot be updated.
    });
    throw error;
  }
}

export async function listQueuedExitPersistRecords(): Promise<
  QueuedExitPersistRecord[]
> {
  if (!hasChromeStorageLocal()) {
    return [...memoryQueuedRecords.values()].map(cloneQueuedRecord);
  }

  const memorySnapshotBeforeRead = [...memoryQueuedRecords.values()].map(
    cloneQueuedRecord,
  );

  // durable queue records와 tombstone을 접두사로 전부 스캔한다 (인덱스 누락 및 orphan 방지).
  const allStorage = await readChromeLocalEntriesByPrefix([
    ...EXIT_PERSIST_QUEUE_PREFIXES,
    SESSION_DELETED_PREFIX,
  ]);
  const deletedTombstones = new Map<string, string>();
  for (const [key, value] of Object.entries(allStorage)) {
    if (key.startsWith(SESSION_DELETED_PREFIX) && typeof value === "string") {
      const sessionId = key.slice(SESSION_DELETED_PREFIX.length);
      deletedTombstones.set(sessionId, value);
      memoryDeletedSessionTombstones.set(sessionId, value);
    }
  }

  const storageRecords: QueuedExitPersistRecord[] = [];
  const durableSessionIds: string[] = [];
  const orphanedKeysToRemove: string[] = [];

  for (const key of Object.keys(allStorage)) {
    if (
      EXIT_PERSIST_QUEUE_PREFIXES.some((prefix) => key.startsWith(prefix)) &&
      key !== EXIT_PERSIST_INDEX_STORAGE_KEY
    ) {
      const sanitized = readStoredQueueRecord(allStorage, key);
      if (!sanitized) continue;
      const { sessionId } = sanitized;
      const deletedAt =
        deletedTombstones.get(sessionId) ??
        memoryDeletedSessionTombstones.get(sessionId);

      if (
        deletedAt &&
        compareIsoTimestamps(sanitized.record.updatedAt, deletedAt) <= 0
      ) {
        orphanedKeysToRemove.push(key, getQueuedFailureStorageKey(key));
        continue;
      }

      storageRecords.push(sanitized);
      durableSessionIds.push(sessionId);
    }
  }

  if (orphanedKeysToRemove.length > 0) {
    await chrome.storage.local.remove(orphanedKeysToRemove).catch(() => {
      // best-effort
    });
  }

  // Durable keys 기준으로 index 재동기화
  const uniqueSessionIds = [...new Set(durableSessionIds)];
  await writeExitPersistIndex(uniqueSessionIds).catch(() => {
    // best-effort
  });

  const memorySnapshotAfterRead = [...memoryQueuedRecords.values()].map(
    cloneQueuedRecord,
  );
  const mergedRecords = mergeQueuedRecordCollections(
    storageRecords,
    memorySnapshotBeforeRead,
  );
  const freshestRecords = mergeQueuedRecordCollections(
    mergedRecords,
    memorySnapshotAfterRead,
  );

  // deleted tombstones 필터링
  const activeRecords = freshestRecords.filter((record) => {
    const deletedAt =
      deletedTombstones.get(record.sessionId) ??
      memoryDeletedSessionTombstones.get(record.sessionId);
    if (
      deletedAt &&
      compareIsoTimestamps(record.record.updatedAt, deletedAt) <= 0
    ) {
      memoryQueuedRecords.delete(record.sessionId);
      return false;
    }
    return true;
  });

  return activeRecords.map(cloneQueuedRecord);
}

export async function recordQueuedReplayFailure(
  sessionId: string,
): Promise<number> {
  const candidate = (await listQueuedExitPersistRecords()).find(
    (item) => item.sessionId === sessionId,
  );
  return candidate ? recordQueuedReplayFailureForRecord(candidate) : 0;
}

export async function recordQueuedReplayFailureForRecord(
  attempted: QueuedExitPersistRecord,
): Promise<number> {
  const { sessionId } = attempted;
  const durable = hasChromeStorageLocal()
    ? await readSessionQueue(sessionId).catch(() => [])
    : [];
  const stored = durable.reduce<(typeof durable)[number] | undefined>(
    (latest, item) =>
      !latest || compareQueuedRecordFreshness(item.queued, latest.queued) > 0
        ? item
        : latest,
    undefined,
  );
  const memory = memoryQueuedRecords.get(sessionId);
  const candidate =
    memory &&
    (!stored || compareQueuedRecordFreshness(memory, stored.queued) > 0)
      ? memory
      : stored?.queued;
  if (!candidate) return 0;
  if (compareQueuedRecordFreshness(candidate, attempted) > 0) {
    return candidate.failedAttempts;
  }
  const next = { ...candidate, failedAttempts: candidate.failedAttempts + 1 };
  rememberQueuedRecord(next);
  if (stored && candidate === stored.queued) {
    // A late failure must never recreate a snapshot that cleanup already removed.
    await chrome.storage.local
      .set({ [getQueuedFailureStorageKey(stored.key)]: next.failedAttempts })
      .catch(() => {});
  }
  return next.failedAttempts;
}

async function clearSessionQueue(
  sessionId: string,
  shouldClear: (record: SessionRecord) => boolean,
): Promise<void> {
  if (!sessionId) return;

  const current = memoryQueuedRecords.get(sessionId);
  if (current && shouldClear(current.record)) {
    memoryQueuedRecords.delete(sessionId);
  }
  if (!hasChromeStorageLocal()) return;

  try {
    const candidates = await readSessionQueue(sessionId);
    const keys = candidates
      .filter(({ queued }) => shouldClear(queued.record))
      .map(({ key }) => key);
    if (keys.length) {
      await chrome.storage.local.remove(
        keys.flatMap((key) => [key, getQueuedFailureStorageKey(key)]),
      );
    }
    if (keys.length === candidates.length) {
      await removeSessionIdFromExitPersistIndex(sessionId);
    }
  } catch {
    // Queue cleanup is best-effort and must not block other persistence work.
  }
}

export function clearQueuedExitPersistRecord(sessionId: string): Promise<void> {
  return clearSessionQueue(sessionId, () => true);
}

export function clearQueuedExitPersistRecordsUpTo(
  sessionId: string,
  version: string | CaptureSnapshotVersion,
): Promise<void> {
  return clearSessionQueue(sessionId, (record) =>
    typeof version === "string"
      ? compareIsoTimestamps(record.updatedAt, version) <= 0
      : compareCaptureSnapshots(record, version) <= 0,
  );
}
