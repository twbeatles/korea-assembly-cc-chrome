/** storage 키 상수·키 빌더·chrome storage 가드 (단일 책임: 키 관리). */
export const EXIT_PERSIST_RECORD_PREFIX = "assembly-subtitle-exit-persist:";
const EXIT_PERSIST_SNAPSHOT_PREFIX = "assembly-subtitle-exit-snapshot:";
export const EXIT_PERSIST_QUEUE_PREFIXES = [
  EXIT_PERSIST_RECORD_PREFIX,
  EXIT_PERSIST_SNAPSHOT_PREFIX,
] as const;

/**
 * 큐 세션 id 목록. 조회는 인덱스에 빠진 고아 레코드도 찾도록 접두사로 durable 키를
 * 전부 훑고(`readChromeLocalEntriesByPrefix`), 이 인덱스는 그 결과로 재동기화한다.
 */
export const EXIT_PERSIST_INDEX_STORAGE_KEY =
  "assembly-subtitle-exit-persist:index";

export const PERSIST_REPLAY_DIAGNOSTICS_STORAGE_KEY =
  "assembly-subtitle-persist-replay-diagnostics";

export const SESSION_DELETED_PREFIX = "assembly-subtitle-deleted-session:";

export function hasChromeStorageLocal(): boolean {
  return typeof chrome !== "undefined" && Boolean(chrome.storage?.local);
}

/**
 * 주어진 접두사로 시작하는 `chrome.storage.local` 항목만 읽는다.
 * `getKeys()`(Chrome 130+)가 있으면 키 목록만 받아 해당 키만 읽어, 폴백 세션 본문처럼
 * 큰 값을 메모리에 올리지 않는다. 없으면 `get(null)` 뒤 걸러 낸다.
 */
export async function readChromeLocalEntriesByPrefix(
  prefixes: readonly string[],
): Promise<Record<string, unknown>> {
  const area = chrome.storage.local as chrome.storage.StorageArea & {
    getKeys?: () => Promise<string[]>;
  };
  const matches = (key: string): boolean =>
    prefixes.some((prefix) => key.startsWith(prefix));
  if (typeof area.getKeys === "function") {
    // this 바인딩을 유지하도록 area 에서 직접 호출한다.
    const keys = (await area.getKeys()).filter(matches);
    return keys.length ? await area.get(keys) : {};
  }
  const all = await area.get(null);
  return Object.fromEntries(
    Object.entries(all).filter(([key]) => matches(key)),
  );
}

export function getQueuedRecordStorageKey(sessionId: string): string {
  return `${EXIT_PERSIST_RECORD_PREFIX}${sessionId}`;
}

export function getQueuedSnapshotPrefix(sessionId: string): string {
  return `${EXIT_PERSIST_SNAPSHOT_PREFIX}${JSON.stringify(sessionId)}:`;
}

export function getQueuedSnapshotStorageKey(record: {
  id: string;
  updatedAt: string;
  captureRevision?: number;
}): string {
  return `${getQueuedSnapshotPrefix(record.id)}${JSON.stringify([
    record.captureRevision ?? null,
    record.updatedAt,
  ])}`;
}

export function getQueuedFailureStorageKey(recordKey: string): string {
  return recordKey.startsWith(EXIT_PERSIST_SNAPSHOT_PREFIX)
    ? `${recordKey}:attempts`
    : `${EXIT_PERSIST_SNAPSHOT_PREFIX}attempts:${recordKey}`;
}

export function getDeletedSessionStorageKey(sessionId: string): string {
  return `${SESSION_DELETED_PREFIX}${sessionId}`;
}
