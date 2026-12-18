# 프로젝트 문서 인덱스 (`docs/README.md`)

> 에이전트(메인 오케스트레이터 및 모든 서브에이전트)가 작업 전 반드시 참조하는 내부 인덱스 문서입니다.

## 문서 목록
| 문서 | 경로 | 용도 |
| :--- | :--- | :--- |
| PRD | `docs/1_PRD.md` | 한 문장 문제 정의, 핵심 흐름, Must/Won't, 완성 기준, 더미데이터 요구사항 |
| 기술명세서 | `docs/2_TECH_SPEC.md` | Cloudflare Pages + D1 아키텍처, 폴더 구조, SQLite DDL, API 명세, 알고리즘, 보안 기준 |
| 단위 작업 명세서 | `docs/3_WORK_UNITS.md` | 모듈별(`M1`~`M6`) 작업 범위, 의존성·병렬화 맵, 독립 테스트 기준 |
| 최종 체크리스트 | `docs/4_FINAL_CHECKLIST.md` | 통합 동작, 예외 입력 방어, 보안 점검, 디자인·범위 준수, 배포 검증 항목 |
| 모듈 인수인계 요약 | `docs/handoffs/M*_summary.md` | 완료된 모듈의 변경 파일, 공개 인터페이스, 테스트 결과, 다음 모듈 주의사항 |
| 디버깅 로그 | `docs/DEBUG_LOG.md` | 프로젝트 진행 중 발생한 오류의 **발견 · 원인 파악 · 해결** 누적 기록 (마무리 시 루트 `DEBUG_LOG.md`로도 저장) |

## 작업별 필독 가이드
- **신규 모듈 구현 시작 시**: `GEMINI.md` + `docs/3_WORK_UNITS.md`(해당 `M{n}` 모듈) + `docs/2_TECH_SPEC.md`(관련 섹션) + 직전 `docs/handoffs/M{n-1}_summary.md` + `docs/DEBUG_LOG.md`
- **오류 발생·디버깅 시**: 먼저 `docs/DEBUG_LOG.md`에서 유사 이슈 확인 후, 해결 시 `[DBG-xxx]` 형식으로 **발견 · 원인 파악 · 해결** 즉시 기록
- **범위·디자인 판단 필요 시**: `docs/1_PRD.md`(§1.3 Must/Won't) + `docs/2_TECH_SPEC.md`(§2.7)
- **최종 통합·보안 검증 시**: `docs/4_FINAL_CHECKLIST.md` + `docs/2_TECH_SPEC.md`(§2.8)
