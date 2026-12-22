import type { CaptureMode } from "../../core/live-capture";
import type { CaptureStatus } from "../../core/subtitle-models";

export function formatDate(value: string | null | number): string {
  if (!value) {
    return "-";
  }
  return new Date(value).toLocaleString("ko-KR");
}

/** 자막 행용 짧은 시각(HH:MM:SS). 날짜는 기록 화면에서 확인한다. */
export function formatRowTime(value: string | null | number): string {
  if (!value) {
    return "-";
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "-";
  }
  return date.toLocaleTimeString("ko-KR", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

export function formatElapsedTime(
  startedAt: string | null,
  status: CaptureStatus,
  endedAt: string | null = null,
): string {
  if (!startedAt) {
    return "-";
  }
  const startedMs = new Date(startedAt).getTime();
  if (!Number.isFinite(startedMs)) {
    return "-";
  }
  // 종료한 뒤에는 화면이 다시 그려져도 경과 시간이 늘지 않게 종료 시각에 고정한다.
  const endedMs = endedAt ? new Date(endedAt).getTime() : Number.NaN;
  const untilMs =
    status !== "running" && Number.isFinite(endedMs) ? endedMs : Date.now();
  const elapsedMs = Math.max(untilMs - startedMs, 0);
  const totalSeconds = Math.floor(elapsedMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (value: number): string => value.toString().padStart(2, "0");
  const formatted =
    hours > 0
      ? `${hours}:${pad(minutes)}:${pad(seconds)}`
      : `${pad(minutes)}:${pad(seconds)}`;
  return formatted;
}

export function formatCaptureMode(mode: CaptureMode): string {
  switch (mode) {
    case "structured":
      return "수집된 자막";
    case "fallback":
      return "실시간 자막";
    default:
      return "자막 대기";
  }
}
