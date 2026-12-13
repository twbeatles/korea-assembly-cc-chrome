import type { SessionRecord } from "../../core/subtitle-models";
import type { PersistReplayDiagnostics } from "../types";
import {
  PERSIST_REPLAY_DIAGNOSTICS_STORAGE_KEY,
  hasChromeStorageLocal,
} from "./keys";
import { memoryDiagnostics, setMemoryDiagnostics } from "./state";
import {
  resolvePersistReplayLastError,
  sanitizePersistReplayDiagnostics,
  sanitizeSessionIdList,
} from "./sanitize";

/** persist/replay 진단 스냅샷 읽기·쓰기 (단일 책임: 복구 상태 관측). */
export async function updatePersistReplayDiagnostics(
  updater: (current: PersistReplayDiagnostics) => PersistReplayDiagnostics,
): Promise<void> {
  const current = await readPersistReplayDiagnostics();
  const next = updater(current);
  await writePersistReplayDiagnostics({
    ...next,
    lastError: resolvePersistReplayLastError(next),
  });
}

export async function recordPageExitPersistAttempt(
  record: SessionRecord,
  error?: unknown,
): Promise<void> {
  await updatePersistReplayDiagnostics((current) => ({
    ...current,
    lastPageExitPersistAttemptAt: new Date().toISOString(),
    lastPageExitPersistSessionId: record.id || null,
    lastPageExitPersistEntryCount: record.entries.length,
    lastPageExitPersistError:
      error === undefined
        ? null
        : error instanceof Error
          ? error.message
          : String(error || "page-exit persist failed"),
  }));
}

export async function readPersistReplayDiagnostics(): Promise<PersistReplayDiagnostics> {
  if (!hasChromeStorageLocal()) {
    return { ...memoryDiagnostics };
  }

  const snapshot = await chrome.storage.local.get(
    PERSIST_REPLAY_DIAGNOSTICS_STORAGE_KEY,
  );
  const diagnostics = sanitizePersistReplayDiagnostics(
    snapshot[PERSIST_REPLAY_DIAGNOSTICS_STORAGE_KEY],
  );
  setMemoryDiagnostics(diagnostics);
  return { ...diagnostics };
}

/** 재시도 중단(dead-letter)된 종료 큐 세션 id 목록. */
export async function readPersistReplayDeadLetterSessionIds(): Promise<
  string[]
> {
  const diagnostics = await readPersistReplayDiagnostics();
  return [...diagnostics.lastReplayDeadLetterSessionIds];
}

/** replay 연속 실패 항목을 dead-letter 목록에 고정한다 (항목 자체는 보존). */
export async function addReplayDeadLetterSession(
  sessionId: string,
): Promise<void> {
  if (!sessionId) {
    return;
  }
  await updatePersistReplayDiagnostics((current) => ({
    ...current,
    lastReplayDeadLetterSessionIds: sanitizeSessionIdList([
      ...current.lastReplayDeadLetterSessionIds,
      sessionId,
    ]),
  }));
}

/**
 * 종료 큐에 더 이상 없는 세션을 dead-letter 목록에서 뺀다. 큐 항목은 정상 저장·
 * 삭제·skip 으로도 사라지므로, replay 때 현재 큐 기준으로 목록을 맞춘다.
 */
export async function retainReplayDeadLetterSessions(
  queuedSessionIds: Iterable<string>,
): Promise<void> {
  const active = new Set(queuedSessionIds);
  await updatePersistReplayDiagnostics((current) => {
    const retained = current.lastReplayDeadLetterSessionIds.filter((id) =>
      active.has(id),
    );
    return retained.length === current.lastReplayDeadLetterSessionIds.length
      ? current
      : {
          ...current,
          lastReplayDeadLetterSessionIds: sanitizeSessionIdList(retained),
        };
  });
}

/** 수동 재시도로 복구된 항목을 dead-letter 목록에서 해제한다. */
export async function removeReplayDeadLetterSession(
  sessionId: string,
): Promise<void> {
  if (!sessionId) {
    return;
  }
  await updatePersistReplayDiagnostics((current) => ({
    ...current,
    lastReplayDeadLetterSessionIds: sanitizeSessionIdList(
      current.lastReplayDeadLetterSessionIds.filter((id) => id !== sessionId),
    ),
  }));
}

export async function writePersistReplayDiagnostics(
  diagnostics: PersistReplayDiagnostics,
): Promise<void> {
  const sanitizedDiagnostics = sanitizePersistReplayDiagnostics(diagnostics);
  const nextDiagnostics = {
    ...sanitizedDiagnostics,
    lastError: resolvePersistReplayLastError(sanitizedDiagnostics),
  };
  setMemoryDiagnostics(nextDiagnostics);
  if (!hasChromeStorageLocal()) {
    return;
  }

  await chrome.storage.local.set({
    [PERSIST_REPLAY_DIAGNOSTICS_STORAGE_KEY]: nextDiagnostics,
  });
}
