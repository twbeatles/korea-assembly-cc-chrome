/**
 * 검색 스캔 일관성 epoch.
 * 라이브러리 형상을 바꾸는 쓰기(가져오기·삭제)가 끝나면 1씩 올린다.
 * 검색은 시작 epoch을 잡아 두고 스캔 단계마다 같은 값인지 확인한다.
 * 진행 중 형상이 바뀌면 그 결과는 버린다(호출측이 조용히 무시한다).
 * 통상 저장·자동저장은 형상을 바꾸지 않으므로 epoch을 올리지 않는다.
 */

export class SearchSupersededError extends Error {
  constructor(message = "검색 중에 기록 목록이 바뀌어 검색을 중단했습니다.") {
    super(message);
    this.name = "SearchSupersededError";
  }
}

let searchEpoch = 0;

export function readSearchEpoch(): number {
  return searchEpoch;
}

export function bumpSearchEpoch(): void {
  searchEpoch += 1;
}

export function throwIfSearchSuperseded(epoch: number): void {
  if (epoch !== searchEpoch) {
    throw new SearchSupersededError();
  }
}

/** 테스트 전용 epoch 초기화 */
export function resetSearchEpochForTests(): void {
  searchEpoch = 0;
}
