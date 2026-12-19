export interface GroupingVersion {
  major: number;
  minor: number;
}

/**
 * 저장된 편성 이력(오래된 순)의 조 개수 목록을 기반으로 다음 버전(V{major}.{minor})을 계산한다.
 * - 최초 저장: V1.1
 * - 직전 저장과 조 개수가 같으면: minor + 1 (예: V1.1 -> V1.2)
 * - 직전 저장과 조 개수가 바뀌면: major + 1, minor = 1 (예: V1.2 -> V2.1)
 */
export function computeNextGroupingVersion(
  existingNumGroupsChronological: ReadonlyArray<number>,
  nextNumGroups: number
): GroupingVersion {
  let major = 0;
  let minor = 0;
  let prevNumGroups: number | null = null;

  for (const numGroups of existingNumGroupsChronological) {
    if (!Number.isInteger(numGroups) || numGroups < 1) continue;
    if (prevNumGroups === null) {
      major = 1;
      minor = 1;
    } else if (numGroups !== prevNumGroups) {
      major += 1;
      minor = 1;
    } else {
      minor += 1;
    }
    prevNumGroups = numGroups;
  }

  if (prevNumGroups === null) {
    return { major: 1, minor: 1 };
  }
  if (nextNumGroups !== prevNumGroups) {
    return { major: major + 1, minor: 1 };
  }
  return { major, minor: minor + 1 };
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/**
 * KST(UTC+9) 기준으로 `월_일_시분초` 문자열(예: `12_19_181811`)을 생성한다.
 */
export function formatKstTimestampForTitle(date: Date = new Date()): string {
  const kst = new Date(date.getTime() + 9 * 60 * 60 * 1000);
  const month = pad2(kst.getUTCMonth() + 1);
  const day = pad2(kst.getUTCDate());
  const hour = pad2(kst.getUTCHours());
  const minute = pad2(kst.getUTCMinutes());
  const second = pad2(kst.getUTCSeconds());
  return `${month}_${day}_${hour}${minute}${second}`;
}

/**
 * 기본 롤백 옵션 이름 양식: `V1.1_n개조_(월_일_시분초)`
 */
export function formatDefaultGroupingTitle(
  version: GroupingVersion,
  numGroups: number,
  date: Date = new Date()
): string {
  return `V${version.major}.${version.minor}_${numGroups}개조_(${formatKstTimestampForTitle(date)})`;
}
