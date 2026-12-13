import {
  createEmptyPersistReplayDiagnostics,
  readPersistReplayDiagnostics,
  writePersistReplayDiagnostics,
} from "../storage/persist-recovery";
import {
  closeRunningSessionsOnStartup,
  replayQueuedExitPersistRecords,
} from "../storage/session-store";
import type {
  PersistReplayDiagnostics,
  PersistReplaySummary,
  ReplayQueuedExitPersistOptions,
  StartupCleanupSummary,
} from "../storage/types";
import { createStartupPersistenceGuard } from "./startup-persistence-guard";

export interface StartupPersistenceResult {
  cleanupSummary: StartupCleanupSummary;
  diagnostics: PersistReplayDiagnostics;
  replaySummary: PersistReplaySummary;
}

export interface PersistReplayOnlyResult {
  diagnostics: PersistReplayDiagnostics;
  replaySummary: PersistReplaySummary;
}

const startupPersistenceGuard =
  createStartupPersistenceGuard<StartupPersistenceResult>();

const manualReplayGuard =
  createStartupPersistenceGuard<PersistReplayOnlyResult>();

/**
 * 자동 replay 와 수동 재시도를 직렬화하는 체인. 같은 큐를 두 실행이
 * 동시에 읽고 정리하는 경합을 막는다.
 */
let replayChain: Promise<unknown> = Promise.resolve();

function chainReplay<T>(task: () => Promise<T>): Promise<T> {
  const next = replayChain.then(task, task);
  replayChain = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

async function runStartupPersistenceMaintenanceOnce(
  dependencies: {
    replay?: typeof replayQueuedExitPersistRecords;
    cleanup?: typeof closeRunningSessionsOnStartup;
    readDiagnostics?: typeof readPersistReplayDiagnostics;
    writeDiagnostics?: typeof writePersistReplayDiagnostics;
    now?: () => string;
    /** 이 시각 이후에 갱신된 running 기록은 새 수집으로 보고 닫지 않는다. */
    cutoffMs?: number;
  } = {},
): Promise<StartupPersistenceResult> {
  // replay 가 오래 걸려도 그사이 새로 시작된 수집을 닫지 않도록 기준 시각을 먼저 잡는다.
  const cutoffMs = dependencies.cutoffMs ?? Date.now();
  const replay = dependencies.replay ?? replayQueuedExitPersistRecords;
  const cleanup = dependencies.cleanup ?? closeRunningSessionsOnStartup;
  const readDiagnostics =
    dependencies.readDiagnostics ?? readPersistReplayDiagnostics;
  const writeDiagnostics =
    dependencies.writeDiagnostics ?? writePersistReplayDiagnostics;
  const now = dependencies.now ?? (() => new Date().toISOString());

  const emptyReplaySummary: PersistReplaySummary = {
    queuedCount: 0,
    replayedCount: 0,
    skippedCount: 0,
    failedCount: 0,
  };
  const emptyCleanupSummary: StartupCleanupSummary = {
    detectedCount: 0,
    closedCount: 0,
    failedCount: 0,
  };

  let replaySummary = emptyReplaySummary;
  let cleanupSummary = emptyCleanupSummary;
  let lastReplayError: string | null = null;
  let lastCleanupError: string | null = null;

  try {
    replaySummary = await chainReplay(() => replay());
  } catch (error) {
    lastReplayError =
      error instanceof Error
        ? error.message
        : "queued exit persistence replay failed";
  }

  try {
    cleanupSummary = await cleanup({ cutoffMs });
  } catch (error) {
    lastCleanupError =
      error instanceof Error ? error.message : "startup cleanup failed";
  }

  const existingDiagnostics = await readDiagnostics().catch(() =>
    createEmptyPersistReplayDiagnostics(),
  );
  const diagnostics: PersistReplayDiagnostics = {
    ...existingDiagnostics,
    lastReplayAt: now(),
    lastReplayQueuedCount: replaySummary.queuedCount,
    lastReplayReplayedCount: replaySummary.replayedCount,
    lastReplaySkippedCount: replaySummary.skippedCount,
    lastReplayFailedCount: replaySummary.failedCount,
    lastReplayError,
    lastCleanupAt: now(),
    lastCleanupDetectedCount: cleanupSummary.detectedCount,
    lastCleanupClosedCount: cleanupSummary.closedCount,
    lastCleanupFailedCount: cleanupSummary.failedCount,
    lastCleanupError,
    lastError:
      lastCleanupError ??
      lastReplayError ??
      existingDiagnostics.lastPageExitPersistError ??
      existingDiagnostics.lastQueueWriteError ??
      null,
  };
  await writeDiagnostics(diagnostics);

  return {
    replaySummary,
    cleanupSummary,
    diagnostics,
  };
}

export async function runStartupPersistenceMaintenance(
  dependencies: {
    replay?: typeof replayQueuedExitPersistRecords;
    cleanup?: typeof closeRunningSessionsOnStartup;
    readDiagnostics?: typeof readPersistReplayDiagnostics;
    writeDiagnostics?: typeof writePersistReplayDiagnostics;
    now?: () => string;
    cutoffMs?: number;
    /** 테스트에서 debounce 우회 */
    bypassDebounce?: boolean;
  } = {},
): Promise<StartupPersistenceResult> {
  if (dependencies.bypassDebounce) {
    return runStartupPersistenceMaintenanceOnce(dependencies);
  }

  return startupPersistenceGuard.run({
    run: () => runStartupPersistenceMaintenanceOnce(dependencies),
  });
}

/** 한 번의 수동 재시도에서 처리할 최대 스냅샷 수. */
export const MANUAL_REPLAY_DEFAULT_LIMIT = 25;

async function runPersistReplayOnlyOnce(
  dependencies: {
    replay?: typeof replayQueuedExitPersistRecords;
    readDiagnostics?: typeof readPersistReplayDiagnostics;
    writeDiagnostics?: typeof writePersistReplayDiagnostics;
    now?: () => string;
    replayOptions?: ReplayQueuedExitPersistOptions;
  } = {},
): Promise<PersistReplayOnlyResult> {
  const replay = dependencies.replay ?? replayQueuedExitPersistRecords;
  const readDiagnostics =
    dependencies.readDiagnostics ?? readPersistReplayDiagnostics;
  const writeDiagnostics =
    dependencies.writeDiagnostics ?? writePersistReplayDiagnostics;
  const now = dependencies.now ?? (() => new Date().toISOString());

  let replaySummary: PersistReplaySummary = {
    queuedCount: 0,
    replayedCount: 0,
    skippedCount: 0,
    failedCount: 0,
  };
  let lastReplayError: string | null = null;

  try {
    // 수동 재시도는 재시도 중단 항목까지 다시 시도한다.
    replaySummary = await chainReplay(() =>
      replay({
        limit: MANUAL_REPLAY_DEFAULT_LIMIT,
        includeDeadLetter: true,
        ...dependencies.replayOptions,
      }),
    );
  } catch (error) {
    lastReplayError =
      error instanceof Error
        ? error.message
        : "queued exit persistence replay failed";
  }

  const existingDiagnostics = await readDiagnostics().catch(() =>
    createEmptyPersistReplayDiagnostics(),
  );
  const diagnostics: PersistReplayDiagnostics = {
    ...existingDiagnostics,
    lastReplayAt: now(),
    lastReplayQueuedCount: replaySummary.queuedCount,
    lastReplayReplayedCount: replaySummary.replayedCount,
    lastReplaySkippedCount: replaySummary.skippedCount,
    lastReplayFailedCount: replaySummary.failedCount,
    lastReplayError,
    lastError:
      lastReplayError ??
      existingDiagnostics.lastCleanupError ??
      existingDiagnostics.lastPageExitPersistError ??
      existingDiagnostics.lastQueueWriteError ??
      null,
  };
  await writeDiagnostics(diagnostics);

  return {
    replaySummary,
    diagnostics,
  };
}

/**
 * Options 「저장 복구 상태」의 「복구 다시 시도」용 진입점.
 * running 정리 전체를 호출하지 않고 replay 만 수행한다.
 * 자동 replay 와 같은 체인으로 직렬화하고, 짧은 창의 중복 클릭은 coalesce한다.
 */
export async function runPersistReplayOnly(
  dependencies: {
    replay?: typeof replayQueuedExitPersistRecords;
    readDiagnostics?: typeof readPersistReplayDiagnostics;
    writeDiagnostics?: typeof writePersistReplayDiagnostics;
    now?: () => string;
    replayOptions?: ReplayQueuedExitPersistOptions;
    /** 테스트에서 debounce 우회 */
    bypassDebounce?: boolean;
  } = {},
): Promise<PersistReplayOnlyResult> {
  if (dependencies.bypassDebounce) {
    return runPersistReplayOnlyOnce(dependencies);
  }

  return manualReplayGuard.run({
    run: () => runPersistReplayOnlyOnce(dependencies),
  });
}

/** 테스트 전용 */
export function resetStartupPersistenceGuardForTests(): void {
  startupPersistenceGuard.resetForTests();
  manualReplayGuard.resetForTests();
  replayChain = Promise.resolve();
}
