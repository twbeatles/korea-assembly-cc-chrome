import { compareIsoTimestamps } from "../../shared/timestamps";
import {
  cloneSessionRecord,
  type SessionRecord,
} from "../../core/subtitle-models";
import type { QueuedExitPersistRecord } from "../types";
import {
  EXIT_PERSIST_INDEX_STORAGE_KEY,
  EXIT_PERSIST_RECORD_PREFIX,
  SESSION_DELETED_PREFIX,
  getQueuedRecordStorageKey,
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

/** 종료 복구 큐 enqueue/list/clear (단일 책임: durable 큐 연산). */
async function readQueuedAttemptsForEnqueue(
  sessionId: string,
): Promise<number> {
  let attempts = 0;
  const memory = memoryQueuedRecords.get(sessionId);
  if (memory) {
    attempts = Math.max(attempts, memory.failedAttempts);
  }
  if (!hasChromeStorageLocal()) {
    return attempts;
  }
  try {
    const snapshot = await chrome.storage.local.get(
      getQueuedRecordStorageKey(sessionId),
    );
    const stored = sanitizeQueuedRecord(
      snapshot[getQueuedRecordStorageKey(sessionId)],
    );
    if (stored) {
      attempts = Math.max(attempts, stored.failedAttempts);
    }
  } catch {
    // best-effort: 메모리 카운터는 유지한다.
  }
  return attempts;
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
  const preservedAttempts = await readQueuedAttemptsForEnqueue(record.id);
  const nextRecord: QueuedExitPersistRecord = {
    sessionId: record.id,
    queuedAt: new Date().toISOString(),
    record: cloneSessionRecord(record),
    failedAttempts: preservedAttempts,
  };
  memoryQueuedRecords.set(record.id, cloneQueuedRecord(nextRecord));

  if (!hasChromeStorageLocal()) {
    return;
  }

  try {
    await chrome.storage.local.set({
      [getQueuedRecordStorageKey(record.id)]: cloneQueuedRecord(nextRecord),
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
    EXIT_PERSIST_RECORD_PREFIX,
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

  for (const [key, value] of Object.entries(allStorage)) {
    if (
      key.startsWith(EXIT_PERSIST_RECORD_PREFIX) &&
      key !== EXIT_PERSIST_INDEX_STORAGE_KEY
    ) {
      const sessionId = key.slice(EXIT_PERSIST_RECORD_PREFIX.length);
      const sanitized = sanitizeQueuedRecord(value);
      const deletedAt =
        deletedTombstones.get(sessionId) ??
        memoryDeletedSessionTombstones.get(sessionId);

      if (
        deletedAt &&
        sanitized &&
        compareIsoTimestamps(sanitized.record.updatedAt, deletedAt) <= 0
      ) {
        orphanedKeysToRemove.push(key);
        continue;
      }

      if (sanitized) {
        storageRecords.push(sanitized);
        durableSessionIds.push(sessionId);
      }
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

  activeRecords.forEach((record) => {
    const current = memoryQueuedRecords.get(record.sessionId);
    if (!current || compareQueuedRecordFreshness(record, current) >= 0) {
      memoryQueuedRecords.set(record.sessionId, cloneQueuedRecord(record));
    }
  });

  return activeRecords.map(cloneQueuedRecord);
}

/**
 * replay 실패를 1회 누적하고 새 누적 횟수를 반환한다.
 * 항목·진단 갱신 실패는 호출측이 best-effort로 처리하도록 0을 반환한다.
 */
export async function recordQueuedReplayFailure(
  sessionId: string,
): Promise<number> {
  if (!sessionId) {
    return 0;
  }

  const current = memoryQueuedRecords.get(sessionId);
  let attempts = (current?.failedAttempts ?? 0) + 1;

  if (hasChromeStorageLocal()) {
    try {
      const storageKey = getQueuedRecordStorageKey(sessionId);
      const snapshot = await chrome.storage.local.get(storageKey);
      const stored = sanitizeQueuedRecord(snapshot[storageKey]);
      attempts = (stored?.failedAttempts ?? current?.failedAttempts ?? 0) + 1;
      if (stored) {
        const next = cloneQueuedRecord({
          ...stored,
          failedAttempts: attempts,
        });
        memoryQueuedRecords.set(sessionId, next);
        await chrome.storage.local.set({ [storageKey]: next });
        return attempts;
      }
    } catch {
      return 0;
    }
  }

  if (current) {
    memoryQueuedRecords.set(
      sessionId,
      cloneQueuedRecord({ ...current, failedAttempts: attempts }),
    );
    return attempts;
  }
  return 0;
}

/**
 * replay 시도 시점의 큐 리비전과 현재 durable 항목을 비교해 실패 횟수를 누적한다.
 * 시도 이후 더 최신 스냅샷이 적재됐으면(compare > 0) 새 항목의 카운터를 건드리지 않고
 * 현재 횟수를 그대로 반환한다. 같은 리비전일 때만 1회 누적한다.
 */
export async function recordQueuedReplayFailureForRecord(
  attempted: QueuedExitPersistRecord,
): Promise<number> {
  const sessionId = attempted?.sessionId;
  if (!sessionId) {
    return 0;
  }

  const currentMemory = memoryQueuedRecords.get(sessionId);
  let stored: QueuedExitPersistRecord | null = null;
  if (hasChromeStorageLocal()) {
    try {
      const snapshot = await chrome.storage.local.get(
        getQueuedRecordStorageKey(sessionId),
      );
      stored =
        sanitizeQueuedRecord(snapshot[getQueuedRecordStorageKey(sessionId)]) ??
        null;
    } catch {
      stored = null;
    }
  }

  const candidate =
    stored ?? (currentMemory ? cloneQueuedRecord(currentMemory) : null);
  if (!candidate) {
    return 0;
  }

  // 시도본보다 최신 항목이 있으면 새 항목의 실패 횟수를 보존한다.
  if (compareQueuedRecordFreshness(candidate, attempted) > 0) {
    memoryQueuedRecords.set(sessionId, cloneQueuedRecord(candidate));
    return candidate.failedAttempts;
  }

  const attempts = candidate.failedAttempts + 1;
  const next = cloneQueuedRecord({ ...candidate, failedAttempts: attempts });
  memoryQueuedRecords.set(sessionId, cloneQueuedRecord(next));
  if (hasChromeStorageLocal()) {
    try {
      await chrome.storage.local.set({
        [getQueuedRecordStorageKey(sessionId)]: cloneQueuedRecord(next),
      });
    } catch {
      // best-effort: 메모리 카운터는 유지한다.
    }
  }
  return attempts;
}

export async function clearQueuedExitPersistRecord(
  sessionId: string,
): Promise<void> {
  if (!sessionId) {
    return;
  }

  memoryQueuedRecords.delete(sessionId);
  if (!hasChromeStorageLocal()) {
    return;
  }

  try {
    await chrome.storage.local.remove(getQueuedRecordStorageKey(sessionId));
    await removeSessionIdFromExitPersistIndex(sessionId);
  } catch {
    // Queue cleanup is best-effort and must not block other persistence work.
  }
}

export async function clearQueuedExitPersistRecordsUpTo(
  sessionId: string,
  updatedAt: string,
): Promise<void> {
  if (!sessionId) {
    return;
  }

  const current = memoryQueuedRecords.get(sessionId);
  if (
    current &&
    compareIsoTimestamps(current.record.updatedAt, updatedAt) <= 0
  ) {
    memoryQueuedRecords.delete(sessionId);
  }

  if (!hasChromeStorageLocal()) {
    return;
  }

  const storageKey = getQueuedRecordStorageKey(sessionId);
  try {
    const snapshot = await chrome.storage.local.get(storageKey);
    const queued = sanitizeQueuedRecord(snapshot[storageKey]);
    if (
      queued &&
      compareIsoTimestamps(queued.record.updatedAt, updatedAt) <= 0
    ) {
      await chrome.storage.local.remove(storageKey);
      await removeSessionIdFromExitPersistIndex(sessionId);
    }
  } catch {
    // Queue cleanup is best-effort and must not block other persistence work.
  }
}
