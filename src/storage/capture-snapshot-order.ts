import type { SessionRecord } from "../core/subtitle-models";
import { compareIsoTimestamps } from "../shared/timestamps";

export type CaptureSnapshotVersion = Pick<
  SessionRecord,
  "updatedAt" | "captureRevision" | "captureUpdatedAt"
>;

export function compareCaptureSnapshots(
  left: CaptureSnapshotVersion,
  right: CaptureSnapshotVersion,
): number {
  if (
    left.captureRevision !== undefined &&
    right.captureRevision !== undefined
  ) {
    return left.captureRevision - right.captureRevision;
  }
  return compareIsoTimestamps(
    left.captureUpdatedAt ?? left.updatedAt,
    right.captureUpdatedAt ?? right.updatedAt,
  );
}
