# Project Rules (Antigravity)

이 프로젝트(`AIFFEL_MQ1_ver.antigravity`)의 모든 작업(메인 오케스트레이터 및 모든 서브에이전트 포함)은 아래 규칙을 따른다.

1. **사전 문서 우선 읽기**: 코드를 작성하거나 수정하기 전에 반드시 `docs/README.md`를 확인하고 현재 작업에 해당하는 계획 문서(`docs/1_PRD.md`, `docs/2_TECH_SPEC.md`, `docs/3_WORK_UNITS.md`, `docs/4_FINAL_CHECKLIST.md`) 및 직전 `docs/handoffs/` 요약을 읽는다.
2. **단위 작업 범위 준수**: 할당된 `M{n}` 모듈 범위를 벗어나는 리팩터링이나 미합의 기능 추가를 임의로 수행하지 않는다. 특히 **로그인/회원가입, Chart.js 균형 막대 차트, 참고 HTML의 Tab 1~5·Apps Script·JSON 백업 기능**은 명시적 제외 항목(`Won't`)이므로 절대 추가하지 않는다.
3. **테스트 우선 완료**: 각 모듈은 실행 가능한 독립 테스트(`vitest` 또는 `wrangler pages dev` 로컬 확인)를 통과한 뒤에만 완료로 보고한다.
4. **디버깅 로그 의무 기록**: 오류를 발견해 디버깅할 때마다 반드시 `docs/DEBUG_LOG.md`에 **발견 · 원인 파악 · 해결** 3요소 항목을 추가한다. (병렬 실행 워커는 반환 보고서에 해당 내역을 담아 오케스트레이터가 병합 기록하게 한다.)
5. **인수인계 기록**: 모듈 완료 시 `docs/handoffs/M{n}_summary.md`에 변경 파일, 주요 결정, 테스트 결과, 관련 디버깅 로그 ID, 다음 모듈 주의사항을 남긴다.
6. **보안 준수**: 비밀 키·API 토큰·`.dev.vars`·개인정보를 클라이언트 코드(`public/`), Git 저장소, `docs/DEBUG_LOG.md`에 절대 포함하지 않으며, 모든 D1 SQL 쿼리는 `prepare().bind(...)` 파라미터 바인딩만 사용한다.
7. **더미데이터 보호**: 참고 HTML 내 `INITIAL_DATASET` 실명을 복사하지 않고 `DB/sample_data/` 구조와 합성 더미데이터만 사용한다.
