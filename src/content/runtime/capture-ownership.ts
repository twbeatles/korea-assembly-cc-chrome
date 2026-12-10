/**
 * 탭별 수집 소유권 스냅샷.
 * - 수집 시작 시 다중 탭 경고 notice 판정 (20초 fresh 기준)
 * - 기록 삭제·구조 편집 가드의 "수집 중일 수 있음" 판정 (5분 guard 기준)
 * 에 함께 쓰인다. 수집 자체를 막는 hard lock 은 아니다.
 */

export const CAPTURE_OWNERSHIP_STORAGE_KEY = "assembly-subtitle-capture-owner";
/** 이 시간 안에 갱신된 소유권이 있으면 "다른 탭 수집 중"으로 본다. */
export const CAPTURE_OWNERSHIP_STALE_MS = 20_000;
/**
 * 삭제·구조 편집 가드용 판정 폭. 숨김·무음 탭은 Chrome 타이머 쓰로틀링으로
 * heartbeat(8초)가 분 단위로 밀릴 수 있으므로, 파괴적 동작은 이보다 넓은
 * 폭 안에 heartbeat 가 있었으면 "수집 중일 수 있음"으로 보고 거부한다.
 */
export const CAPTURE_OWNERSHIP_GUARD_MS = 5 * 60_000;
/**
 * persisted `running` 기록이 이 시간 넘게 갱신되지 않았고 소유권 heartbeat 도
 * guard 폭 안에 없으면, 비정상 종료로 남은 고아 기록으로 본다.
 */
export const ORPHANED_RUNNING_RECORD_MIN_AGE_MS = 5 * 60_000;
const CAPTURE_OWNERSHIP_LOCK_NAME = "assembly-capture-ownership-write";

export interface CaptureOwnershipSnapshot {
  ownerId: string;
  updatedAt: number;
  committeeName?: string;
  sessionId?: string;
  /**
   * 탭별 수집 세션의 마지막 heartbeat 시각. 단일 `sessionId`만으로는
   * 다중 탭 수집 시 먼저 시작한 세션의 삭제 가드가 무력화되므로,
   * 세션별 fresh 여부를 별도로 추적한다.
   */
  sessions?: Record<string, number>;
}

/** 세션별 heartbeat 보관 상한 (guard 판정 폭의 2배). */
const SESSION_ENTRY_PRUNE_AFTER_MS = CAPTURE_OWNERSHIP_GUARD_MS * 2;

interface OwnershipLockManager {
  request: <T>(name: string, callback: () => Promise<T>) => Promise<T>;
}

/**
 * 소유권 스냅샷 read-modify-write 를 같은 origin 의 탭 사이에서 직렬화한다.
 * 소유권 기록자는 국회 중계 페이지 origin 의 content script 뿐이다.
 * Web Locks 가 없으면(테스트 등) 그대로 실행한다.
 */
async function withOwnershipWriteLock<T>(task: () => Promise<T>): Promise<T> {
  const locks =
    typeof navigator !== "undefined"
      ? (navigator as Navigator & { locks?: OwnershipLockManager }).locks
      : undefined;
  if (!locks || typeof locks.request !== "function") {
    return task();
  }
  // request 는 반드시 locks 객체에서 직접 호출한다 (Illegal invocation 방지).
  return locks.request(CAPTURE_OWNERSHIP_LOCK_NAME, task);
}

export interface CaptureOwnershipStorage {
  get: (keys?: string | string[] | null) => Promise<Record<string, unknown>>;
  set: (items: Record<string, unknown>) => Promise<void>;
  remove: (keys: string | string[]) => Promise<void>;
}

function isOwnershipSnapshot(
  value: unknown,
): value is CaptureOwnershipSnapshot {
  if (!value || typeof value !== "object") {
    return false;
  }
  const record = value as Partial<CaptureOwnershipSnapshot>;
  return (
    typeof record.ownerId === "string" &&
    record.ownerId.length > 0 &&
    typeof record.updatedAt === "number" &&
    Number.isFinite(record.updatedAt)
  );
}

function sanitizeSessionEntries(
  sessions: unknown,
): Record<string, number> | undefined {
  if (!sessions || typeof sessions !== "object" || Array.isArray(sessions)) {
    return undefined;
  }
  const entries: Record<string, number> = {};
  for (const [sessionId, timestamp] of Object.entries(
    sessions as Record<string, unknown>,
  )) {
    if (
      sessionId &&
      typeof timestamp === "number" &&
      Number.isFinite(timestamp)
    ) {
      entries[sessionId] = timestamp;
    }
  }
  return Object.keys(entries).length ? entries : undefined;
}

function normalizeOwnershipSnapshot(
  snapshot: CaptureOwnershipSnapshot | null,
): CaptureOwnershipSnapshot | null {
  if (!snapshot) {
    return null;
  }
  return {
    ...snapshot,
    sessions: sanitizeSessionEntries(snapshot.sessions),
  };
}

function mergeSessionEntry(
  previous: CaptureOwnershipSnapshot | null,
  sessionId: string | undefined,
  now: number,
): Record<string, number> | undefined {
  const merged: Record<string, number> = {};
  const previousEntries = previous?.sessions;
  if (previousEntries) {
    for (const [key, timestamp] of Object.entries(previousEntries)) {
      if (now - timestamp <= SESSION_ENTRY_PRUNE_AFTER_MS) {
        merged[key] = timestamp;
      }
    }
  }
  const trimmed = sessionId?.trim();
  if (trimmed) {
    merged[trimmed] = now;
  }
  return Object.keys(merged).length ? merged : undefined;
}

export function isForeignActiveOwnership(
  snapshot: CaptureOwnershipSnapshot | null,
  ownerId: string,
  now = Date.now(),
  staleMs = CAPTURE_OWNERSHIP_STALE_MS,
): boolean {
  if (!snapshot || snapshot.ownerId === ownerId) {
    return false;
  }
  return now - snapshot.updatedAt <= staleMs;
}

/**
 * 스냅샷에서 현재 수집 중인 모든 세션 id를 구한다.
 * history 삭제 가드·표시는 단일 세션이 아니라 이 집합 기준으로 판정한다.
 */
export function resolveLiveCaptureSessionIds(
  snapshot: CaptureOwnershipSnapshot | null,
  now = Date.now(),
  staleMs = CAPTURE_OWNERSHIP_STALE_MS,
): string[] {
  if (!snapshot) {
    return [];
  }
  const live = new Set<string>();
  const sessions = snapshot.sessions;
  if (sessions && typeof sessions === "object") {
    for (const [sessionId, timestamp] of Object.entries(sessions)) {
      if (
        sessionId &&
        typeof timestamp === "number" &&
        Number.isFinite(timestamp) &&
        now - timestamp <= staleMs
      ) {
        live.add(sessionId);
      }
    }
  }
  const legacySessionId = snapshot.sessionId;
  if (
    typeof legacySessionId === "string" &&
    legacySessionId &&
    isLiveCaptureOwnershipForSession(snapshot, legacySessionId, now, staleMs)
  ) {
    live.add(legacySessionId);
  }
  return [...live];
}

export function isLiveCaptureOwnershipForSession(
  snapshot: CaptureOwnershipSnapshot | null,
  sessionId: string,
  now = Date.now(),
  staleMs = CAPTURE_OWNERSHIP_STALE_MS,
): boolean {
  if (!snapshot || !sessionId) {
    return false;
  }
  const entryTimestamp = snapshot.sessions?.[sessionId];
  if (typeof entryTimestamp === "number" && Number.isFinite(entryTimestamp)) {
    return now - entryTimestamp <= staleMs;
  }
  // 구버전 스냅샷 호환: 세션별 맵이 없으면 기존 단일 필드로 판정한다.
  if (snapshot.sessionId !== sessionId) {
    return false;
  }
  return now - snapshot.updatedAt <= staleMs;
}

export async function isLiveCapturingSession(
  sessionId: string,
  now = Date.now(),
): Promise<boolean> {
  const snapshot = await readCaptureOwnership(getChromeLocalOwnershipStorage());
  return isLiveCaptureOwnershipForSession(snapshot, sessionId, now);
}

/**
 * 삭제·구조 편집 가드용 "수집 중일 수 있음" 판정.
 * - 소유권 heartbeat 가 20초 안에 있으면 상태와 무관하게 true.
 * - persisted `running` 기록이면 heartbeat 가 guard 폭(5분) 안에 있거나,
 *   기록이 고아 판정 시간보다 최근에 갱신되었을 때 true. 숨김·무음 탭의
 *   타이머 쓰로틀링으로 heartbeat 가 늦어져도 수집 중인 기록을 보호한다.
 * 정상 종료·페이지 이탈로 저장된 기록(`saved`/`stopped`)은 20초 기준만 쓰므로
 * 탭을 닫은 직후 삭제가 오래 막히지 않는다.
 */
export function isPossiblyCapturingSession(
  record: { id: string; status?: string; updatedAt?: string },
  snapshot: CaptureOwnershipSnapshot | null,
  now = Date.now(),
): boolean {
  if (!record?.id) {
    return false;
  }
  if (isLiveCaptureOwnershipForSession(snapshot, record.id, now)) {
    return true;
  }
  return (
    record.status === "running" &&
    !isOrphanedRunningRecord(record, snapshot, now)
  );
}

/**
 * persisted `running` 이지만 수집 탭이 사라진 고아 기록인지 판정한다.
 * (렌더러 크래시, 종료 저장 실패 등으로 startup 정리 전까지 남은 기록)
 * updatedAt 을 해석하지 못하면 보수적으로 고아가 아닌 것으로 본다.
 */
export function isOrphanedRunningRecord(
  record: { id: string; status?: string; updatedAt?: string },
  snapshot: CaptureOwnershipSnapshot | null,
  now = Date.now(),
): boolean {
  if (!record?.id || record.status !== "running") {
    return false;
  }
  if (
    isLiveCaptureOwnershipForSession(
      snapshot,
      record.id,
      now,
      CAPTURE_OWNERSHIP_GUARD_MS,
    )
  ) {
    return false;
  }
  const updatedAtMs = Date.parse(record.updatedAt ?? "");
  if (!Number.isFinite(updatedAtMs)) {
    return false;
  }
  return now - updatedAtMs > ORPHANED_RUNNING_RECORD_MIN_AGE_MS;
}

export async function readCaptureOwnership(
  storage: CaptureOwnershipStorage | null | undefined,
): Promise<CaptureOwnershipSnapshot | null> {
  if (!storage) {
    return null;
  }
  try {
    const result = await storage.get(CAPTURE_OWNERSHIP_STORAGE_KEY);
    const value = result[CAPTURE_OWNERSHIP_STORAGE_KEY];
    return normalizeOwnershipSnapshot(
      isOwnershipSnapshot(value) ? value : null,
    );
  } catch {
    return null;
  }
}

export async function claimCaptureOwnership(options: {
  storage: CaptureOwnershipStorage | null | undefined;
  ownerId: string;
  committeeName?: string;
  sessionId?: string;
  now?: number;
}): Promise<{
  foreignActive: boolean;
  previous: CaptureOwnershipSnapshot | null;
}> {
  if (!options.storage) {
    const previous = await readCaptureOwnership(options.storage);
    return {
      foreignActive: isForeignActiveOwnership(
        previous,
        options.ownerId,
        options.now ?? Date.now(),
      ),
      previous,
    };
  }
  const storage = options.storage;
  return withOwnershipWriteLock(() =>
    claimCaptureOwnershipUnlocked({ ...options, storage }),
  );
}

async function claimCaptureOwnershipUnlocked(options: {
  storage: CaptureOwnershipStorage;
  ownerId: string;
  committeeName?: string;
  sessionId?: string;
  now?: number;
}): Promise<{
  foreignActive: boolean;
  previous: CaptureOwnershipSnapshot | null;
}> {
  const now = options.now ?? Date.now();
  const previous = await readCaptureOwnership(options.storage);
  const foreignActive = isForeignActiveOwnership(
    previous,
    options.ownerId,
    now,
  );

  const next: CaptureOwnershipSnapshot = {
    ownerId: options.ownerId,
    updatedAt: now,
    committeeName: options.committeeName?.trim() || previous?.committeeName,
    sessionId: options.sessionId?.trim() || previous?.sessionId,
    sessions: mergeSessionEntry(previous, options.sessionId, now),
  };

  try {
    await options.storage.set({
      [CAPTURE_OWNERSHIP_STORAGE_KEY]: next,
    });
  } catch {
    // 소유권은 soft 신호 — 저장 실패해도 수집은 계속
  }

  return { foreignActive, previous };
}

export async function heartbeatCaptureOwnership(options: {
  storage: CaptureOwnershipStorage | null | undefined;
  ownerId: string;
  committeeName?: string;
  sessionId?: string;
  now?: number;
}): Promise<void> {
  const storage = options.storage;
  if (!storage) {
    return;
  }
  const now = options.now ?? Date.now();
  try {
    await withOwnershipWriteLock(() =>
      heartbeatCaptureOwnershipUnlocked({ ...options, storage }, now),
    );
  } catch {
    // ignore
  }
}

async function heartbeatCaptureOwnershipUnlocked(
  options: {
    storage: CaptureOwnershipStorage;
    ownerId: string;
    committeeName?: string;
    sessionId?: string;
  },
  now: number,
): Promise<void> {
  const previous = await readCaptureOwnership(options.storage);
  const foreignFresh =
    !!previous &&
    previous.ownerId !== options.ownerId &&
    isForeignActiveOwnership(previous, options.ownerId, now);
  if (foreignFresh && previous) {
    // 다른 탭이 소유권을 가져간 경우 전역 필드는 유지하되,
    // 자신의 세션 heartbeat만 병합한다. 병합하지 않으면 먼저 시작한
    // 탭의 삭제 가드가 무력화된다.
    await options.storage.set({
      [CAPTURE_OWNERSHIP_STORAGE_KEY]: {
        ...previous,
        sessions: mergeSessionEntry(previous, options.sessionId, now),
      } satisfies CaptureOwnershipSnapshot,
    });
    return;
  }
  await options.storage.set({
    [CAPTURE_OWNERSHIP_STORAGE_KEY]: {
      ownerId: options.ownerId,
      updatedAt: now,
      committeeName: options.committeeName?.trim() || previous?.committeeName,
      sessionId: options.sessionId?.trim() || previous?.sessionId,
      sessions: mergeSessionEntry(previous, options.sessionId, now),
    } satisfies CaptureOwnershipSnapshot,
  });
}

export async function releaseCaptureOwnership(options: {
  storage: CaptureOwnershipStorage | null | undefined;
  ownerId: string;
  sessionId?: string;
}): Promise<void> {
  const storage = options.storage;
  if (!storage) {
    return;
  }
  try {
    await withOwnershipWriteLock(() =>
      releaseCaptureOwnershipUnlocked({ ...options, storage }),
    );
  } catch {
    // ignore
  }
}

async function releaseCaptureOwnershipUnlocked(options: {
  storage: CaptureOwnershipStorage;
  ownerId: string;
  sessionId?: string;
}): Promise<void> {
  const previous = await readCaptureOwnership(options.storage);
  if (!previous) {
    return;
  }
  const trimmedSessionId = options.sessionId?.trim();
  if (trimmedSessionId) {
    // 자신의 세션 항목만 제거하고 다른 탭의 항목은 유지한다.
    const sessions = { ...(previous.sessions ?? {}) };
    delete sessions[trimmedSessionId];
    if (!Object.keys(sessions).length) {
      const legacyBelongsToOther =
        previous.ownerId !== options.ownerId &&
        !!previous.sessionId &&
        previous.sessionId !== trimmedSessionId;
      if (legacyBelongsToOther) {
        await options.storage.set({
          [CAPTURE_OWNERSHIP_STORAGE_KEY]: {
            ...previous,
            sessions: undefined,
          } satisfies CaptureOwnershipSnapshot,
        });
      } else {
        await options.storage.remove(CAPTURE_OWNERSHIP_STORAGE_KEY);
      }
      return;
    }
    const nextSessionId =
      previous.sessionId && sessions[previous.sessionId] !== undefined
        ? previous.sessionId
        : Object.keys(sessions)[0];
    await options.storage.set({
      [CAPTURE_OWNERSHIP_STORAGE_KEY]: {
        ...previous,
        sessionId: nextSessionId,
        sessions,
      } satisfies CaptureOwnershipSnapshot,
    });
    return;
  }
  if (previous.ownerId !== options.ownerId) {
    return;
  }
  await options.storage.remove(CAPTURE_OWNERSHIP_STORAGE_KEY);
}

export function getChromeLocalOwnershipStorage(): CaptureOwnershipStorage | null {
  if (typeof chrome === "undefined" || !chrome.storage?.local) {
    return null;
  }
  return {
    get: (keys) => chrome.storage.local.get(keys),
    set: (items) => chrome.storage.local.set(items),
    remove: (keys) => chrome.storage.local.remove(keys),
  };
}
