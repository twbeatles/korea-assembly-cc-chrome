import {
  cloneEntry,
  getSessionCharCount,
  type SessionRecord,
  type SubtitleEntry,
} from "../../core/subtitle-models";

export const SESSION_ENTRY_CHUNK_STORE_NAME = "session-entry-chunks";
export const SESSION_ENTRY_CHUNK_INDEX_NAME = "sessionIdChunkIndex";
export const SESSION_ENTRY_CHUNK_SIZE = 250;

export interface SessionEntryChunkRecord {
  id: string;
  sessionId: string;
  chunkIndex: number;
  digest: string;
  entries: SubtitleEntry[];
}

export interface ChunkedSessionMetadataRecord extends Omit<
  SessionRecord,
  "entries"
> {
  entries: [];
  entryChunkCount?: number;
  entryChunkSize?: number;
  entryChunkDigests?: string[];
}

function hashText(value: string, seed: number): string {
  let hash = seed;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function serializeEntry(entry: SubtitleEntry): string {
  const fields = entry as unknown as Record<string, unknown>;
  return JSON.stringify(
    Object.keys(fields)
      .toSorted()
      .filter((key) => fields[key] !== undefined)
      .map((key) => [key, fields[key]]),
  );
}

/**
 * digest 가 같으면 chunk 쓰기를 생략하므로 저장되는 모든 필드를 포함해야 한다.
 * 필드를 직접 나열하지 않아 SubtitleEntry 에 필드가 늘어도 변경을 놓치지 않는다.
 */
function buildChunkDigest(entries: SubtitleEntry[]): string {
  const serialized = entries.map(serializeEntry).join("\n");
  return `v2:${serialized.length.toString(16)}:${hashText(serialized, 2166136261)}${hashText(serialized, 3735928559)}`;
}

export function buildSessionEntryChunkKey(
  sessionId: string,
  chunkIndex: number,
): string {
  return `${sessionId}::chunk::${String(chunkIndex).padStart(6, "0")}`;
}

export function buildSessionEntryChunks(
  sessionId: string,
  entries: SubtitleEntry[],
  chunkSize = SESSION_ENTRY_CHUNK_SIZE,
): SessionEntryChunkRecord[] {
  const safeChunkSize = Math.max(1, Math.floor(chunkSize));
  const chunks: SessionEntryChunkRecord[] = [];

  for (let index = 0; index < entries.length; index += safeChunkSize) {
    const chunkIndex = Math.floor(index / safeChunkSize);
    const chunkEntries = entries
      .slice(index, index + safeChunkSize)
      .map(cloneEntry);
    chunks.push({
      id: buildSessionEntryChunkKey(sessionId, chunkIndex),
      sessionId,
      chunkIndex,
      digest: buildChunkDigest(chunkEntries),
      entries: chunkEntries,
    });
  }

  return chunks;
}

export function stripSessionEntries(
  record: SessionRecord,
  chunks = buildSessionEntryChunks(record.id, record.entries),
): ChunkedSessionMetadataRecord {
  return {
    ...record,
    entries: [],
    entryChunkCount: chunks.length,
    entryChunkSize: SESSION_ENTRY_CHUNK_SIZE,
    entryChunkDigests: chunks.map((chunk) => chunk.digest),
  };
}

export function hasChunkedSessionEntries(
  record: Partial<ChunkedSessionMetadataRecord>,
): boolean {
  return (
    typeof record.entryChunkCount === "number" && record.entryChunkCount >= 0
  );
}

export function getChunkDigests(
  record: Partial<ChunkedSessionMetadataRecord>,
): string[] {
  if (!Array.isArray(record.entryChunkDigests)) {
    return [];
  }

  return record.entryChunkDigests.filter(
    (digest): digest is string =>
      typeof digest === "string" && digest.length > 0,
  );
}

export function toEntrylessSessionRecord(
  record: SessionRecord | ChunkedSessionMetadataRecord,
): SessionRecord {
  return {
    ...record,
    entries: [],
  };
}

export function hydrateChunkedSessionRecord(
  record: SessionRecord | ChunkedSessionMetadataRecord,
  chunks: SessionEntryChunkRecord[],
): SessionRecord {
  const entries = chunks
    .toSorted((left, right) => left.chunkIndex - right.chunkIndex)
    .flatMap((chunk) => chunk.entries.map(cloneEntry));

  return {
    ...record,
    entries,
    subtitleCount: entries.length,
    charCount: getSessionCharCount(entries),
  };
}
