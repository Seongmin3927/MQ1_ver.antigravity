# M1 인수인계 요약 (`M1: 기반 스캐폴드 · D1 스키마 · 헬스체크`)

- **상태**: 완료
- **작성일**: 2026-12-18

---

## 1. 변경 및 생성 파일 목록
| 파일 경로 | 용도 |
| :--- | :--- |
| `package.json` | ESM(`"type": "module"`), `node --test` 기반 테스트, `build:functions`, `typecheck` 스크립트 정의 |
| `tsconfig.json` | `ES2022`, `ESNext`, `bundler`, `allowImportingTsExtensions: true`, `verbatimModuleSyntax: true`, `strict: true` |
| `wrangler.jsonc` | Cloudflare Pages Functions 설정(`pages_build_output_dir: "./public"`, `compatibility_date: "2026-12-18"`, `nodejs_compat`, D1 바인딩 `DB`) |
| `DB/schema.sql` | `members`, `groupings`, `grouping_assignments` 테이블 및 인덱스 3종 DDL |
| `src/core/types.ts` | `Env`, `Gender`, `AttendanceCriteria`, `ParsedMemberRecord`, `MemberRow`, `MemberRecord`, `GroupingMember`, `GroupingWeights`, `CostBreakdown`, `GroupingParams`, `GroupStats`, `GroupingResult`, `GroupingSummary`, `GroupingDetail`, `ManualAssignmentInput` 등 도메인 타입 정의 |
| `functions/_middleware.ts` | 전역 `try/catch` 500 JSON 오류 래퍼(스택/PII 비노출) + 보안 헤더(`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`) 적용 |
| `functions/api/health.ts` | `GET /api/health` — `SELECT COUNT(*) AS cnt FROM members` 실행 후 `{ ok: true, db: "connected", memberCount }` (200) 반환 |
| `public/index.html` | M1 최소 플레이스홀더 HTML |
| `tests/helpers/mock-d1.ts` | Node 26 `node:sqlite` 기반 `D1Database` 호환 테스트 하니스 (`prepare/bind/all/first/run/batch/exec`) |
| `tests/health.test.ts` | `node --test` 기반 `/api/health` 및 `_middleware.ts` 500/보안 헤더 단위 테스트 |

---

## 2. 주요 결정 및 M2~M5 주의사항
1. **테스트·런타임 환경 규약 (Node 26 네이티브 TS + `verbatimModuleSyntax`)**:
   - 모든 상대 임포트에 `.ts` 확장자를 명시하고 타입 임포트는 반드시 `import type`을 사용한다.
   - TS `enum`, `namespace`, 생성자 파라미터 프로퍼티를 사용하지 않는다.
   - 단위 테스트는 `node:test` + `node:assert/strict`를 사용한다.
2. **Cloudflare Workers `Response` 타입 대응**:
   - `functions/**`에서는 `import type { Response as CfResponse } from "@cloudflare/workers-types"`를 사용해 `tsc --noEmit` 타입 충돌을 방지한다.
3. **무의존성 순수 TS 파서 채택 (`M2`)**:
   - `functions/` 번들 경량화 및 Direct Upload 안정성을 위해 `src/core/parsing.ts`는 런타임 외부 패키지 없이 Web `DecompressionStream('deflate-raw')` 기반 순수 TypeScript로 구현한다.

---

## 3. 독립 테스트 및 검증 결과
- `npm run typecheck` (`tsc --noEmit`): **PASS** (exit 0)
- `npm test` (`node --test tests/*.test.ts`): **PASS** (`tests/health.test.ts` 2/2 통과)
- `npm run build:functions` (`wrangler pages functions build`): **PASS** (`Compiled Worker successfully`, `.wrangler/build/_worker.js` 생성 확인)

---

## 4. 관련 디버깅 로그
- `DBG-001` (`PagesFunction` 반환형 vs 전역 `Response` 타입 충돌 해결)
- `DBG-002` (Windows Application Control 차단 → `node --test` + `node:sqlite` + MCP 배포 경로로 적응)
