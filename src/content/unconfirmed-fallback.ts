import { PIPELINE_DEFAULTS } from "../shared/constants";

/**
 * 미확정 필터가 막은 container fallback 을 언제 풀지 정하는 게이트 (순수 함수).
 *
 * 데스크톱(korea-assembly-cc) `core/unconfirmed_fallback.py` 와 같은 규칙이며
 * `parity/pipeline-vectors.json` 의 `unconfirmedFallbackGate` 벡터로 함께 검증한다.
 *
 * - 화면에 인식 중(하이라이트) 자막 줄이 있으면 확정될 때까지 기다린다. 한 줄이 확정되기까지
 *   실측 최대 14.6초가 걸리므로 차단 횟수로 풀면 미완성 문장이 저장된다.
 *   대기 시간이 지나도 확정된 줄이 없으면 사이트의 확정 표시가 깨진 것으로 보고 풀며,
 *   확정된 줄을 다시 읽을 때까지 푼 상태를 유지한다.
 * - 자막 줄 없이 하이라이트만 있으면 연속 차단 횟수로 푼다. 첫 줄이 뜨기 전에도 배경이 있는
 *   상자의 `로딩중..` 때문에 횟수가 쌓이므로, 이 허용은 읽는 순간 인식 중인 줄이 있으면 쓰지 않는다.
 */
export interface UnconfirmedFallbackGate {
  blockStreak: number;
  /** 확정된 줄 없이 인식 중인 줄만 보이기 시작한 시각 */
  pendingRowsSince: number | null;
}

export interface UnconfirmedFallbackSignal {
  blockedByUnconfirmedFilter?: boolean;
  /** 화면에 있는 인식 중 자막 줄 수 */
  filteredUnconfirmedCount?: number;
  found?: boolean;
  text?: string | null;
  /** 필터를 통과한 자막 줄 */
  rows?: readonly unknown[];
}

export function createUnconfirmedFallbackGate(): UnconfirmedFallbackGate {
  return { blockStreak: 0, pendingRowsSince: null };
}

/** 이번 읽기에서 container fallback 을 어디까지 허용할지. 최종 판정은 읽는 문서의 줄 상태로 한다. */
export type UnconfirmedFallbackAllowance =
  "none" | "without-pending-rows" | "always";

export function resolveUnconfirmedFallbackAllowance(
  gate: UnconfirmedFallbackGate,
  now: number,
): UnconfirmedFallbackAllowance {
  if (gate.pendingRowsSince !== null) {
    return now - gate.pendingRowsSince >=
      PIPELINE_DEFAULTS.unconfirmedPendingRowsWaitMs
      ? "always"
      : "none";
  }
  return gate.blockStreak >= PIPELINE_DEFAULTS.unconfirmedFallbackAllowStreak
    ? "without-pending-rows"
    : "none";
}

export function isUnconfirmedFallbackAllowed(
  allowance: UnconfirmedFallbackAllowance | undefined,
  pendingRowCount: number,
): boolean {
  return (
    allowance === "always" ||
    (allowance === "without-pending-rows" && pendingRowCount <= 0)
  );
}

export function updateUnconfirmedFallbackGate(
  gate: UnconfirmedFallbackGate,
  signal: UnconfirmedFallbackSignal,
  now: number,
): UnconfirmedFallbackGate {
  const hasConfirmedRows = Boolean(signal.rows?.length);
  if (!hasConfirmedRows && (signal.filteredUnconfirmedCount ?? 0) > 0) {
    return { blockStreak: 0, pendingRowsSince: gate.pendingRowsSince ?? now };
  }

  if (signal.blockedByUnconfirmedFilter) {
    return { blockStreak: gate.blockStreak + 1, pendingRowsSince: null };
  }

  if (signal.found && typeof signal.text === "string" && signal.text.trim()) {
    return createUnconfirmedFallbackGate();
  }

  return { blockStreak: gate.blockStreak, pendingRowsSince: null };
}
