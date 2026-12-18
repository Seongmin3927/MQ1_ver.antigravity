# 디버깅 로그 (`docs/DEBUG_LOG.md`)

> 프로젝트 진행 중 오류가 발생해 디버깅할 때마다 아래 형식으로 **발견 · 원인 파악 · 해결** 과정을 즉시 누적 기록합니다.
> 비밀 키·토큰·개인정보는 절대 기록하지 않습니다.
> 프로젝트 마무리 시 본 로그를 프로젝트 루트 `DEBUG_LOG.md` 파일로도 별도 저장합니다.

---

<!-- 기록 양식 예시 (오류 발생 시 [DBG-001]부터 아래에 누적)
## [DBG-001] YYYY-MM-DD | M{n} | 한 줄 요약
- **발견 (Symptom & Context)**:
  - 발생 단계/명령:
  - 증상 및 핵심 에러 메시지:
  - 재현 조건:
- **원인 파악 (Root Cause)**:
  - 확인한 가설과 실제 근본 원인:
- **해결 (Resolution & Verification)**:
  - 수정 내용 및 변경 파일:
  - 검증 결과(테스트 명령/확인 내용):
  - 재발 방지 메모(필요 시):
-->

## [DBG-001] 2026-12-18 | M1 | `tsc --noEmit`에서 `PagesFunction` 반환형과 전역 `Response`/`Headers` 타입 충돌
- **발견 (Symptom & Context)**:
  - 발생 단계/명령: `M1` / `npm run typecheck` (`tsc --noEmit`)
  - 증상 및 핵심 에러 메시지: `functions/_middleware.ts`, `functions/api/health.ts`에서 `Type 'Promise<Response>' is not assignable to type 'Response | Promise<Response>'` (`getAll`/`getSetCookie` 불일치) 오류 발생
  - 재현 조건: `tsconfig.json`에 `@cloudflare/workers-types`와 `node`를 동시에 포함해 `PagesFunction` 핸들러 반환 시
- **원인 파악 (Root Cause)**:
  - `tsconfig.json`의 `"types": ["@cloudflare/workers-types", "node"]` 조합에서 전역 `Response`/`Headers`가 DOM/`undici-types`로 해석되는 반면, `PagesFunction` 반환 타입은 `@cloudflare/workers-types`의 `Response`를 요구함
- **해결 (Resolution & Verification)**:
  - 수정 내용 및 변경 파일: `functions/_middleware.ts`, `functions/api/health.ts`에서 `import type { Response as CfResponse } from "@cloudflare/workers-types"`를 명시하고 응답 헤더 복사 후 `CfResponse`로 반환
  - 검증 결과: `npm run typecheck` exit code 0 통과

## [DBG-002] 2026-12-18 | M1 | Windows Application Control 정책으로 `workerd.exe`·`rollup` 네이티브 바이너리 실행 차단 및 Wrangler OAuth 만료
- **발견 (Symptom & Context)**:
  - 발생 단계/명령: `M1` / `npm run db:local`, `workerd.exe --version`, `npx vitest --version`, `npx wrangler whoami`
  - 증상 및 핵심 에러 메시지:
    - `workerd.exe` / `rollup.win32-x64-msvc.node`: `An Application Control policy has blocked this file` (`spawn UNKNOWN`, `ERR_DLOPEN_FAILED`)
    - `wrangler whoami`: `Not logged in. Your auth token has expired`
  - 재현 조건: 미서명 네이티브 바이너리 실행이 차단된 호스트 Windows 환경에서 `workerd`·`vitest(rollup)` 실행 시
- **원인 파악 (Root Cause)**:
  - 호스트 Windows Application Control 정책이 미서명 `workerd.exe` 및 `rollup` 네이티브 `.node` 바이너리를 차단함. (반면 서명된 `node.exe` v26.15.0과 `node --test`, `node:sqlite`, `tsc`, `wrangler pages functions build`는 정상 동작: `Compiled Worker successfully` 확인)
  - 로컬 Wrangler CLI OAuth 토큰은 만료되었으나 `cloudflare_cloudflare` MCP 연결은 활성 상태임.
- **해결 (Resolution & Verification)**:
  - 조치: OS 보안 정책 우회를 시도하지 않고 계획 재수립(`enter_plan_mode`)을 거쳐 실행 환경에 맞게 테스트·빌드·배포 경로를 전환함
  - 전환 내용:
    1) 테스트 러너: `vitest` 대신 서명된 Node.js v26 내장 `node --test` + `node:sqlite` 기반 `tests/helpers/mock-d1.ts` 채택
    2) 파서: 번들 크기 최소화 및 Workers 호환성을 위해 Web `DecompressionStream('deflate-raw')` 기반 무의존성 순수 TypeScript OOXML/CSV 파서 채택
    3) 로컬 E2E 및 원격 배포: Node HTTP 로컬 서버(`scripts/local-dev.ts`) + `wrangler pages functions build` + `cloudflare_cloudflare` MCP Direct Upload/D1 API 활용
  - 검증 결과: `npm run typecheck`, `npm test` (`tests/health.test.ts`), `npm run build:functions` (`Compiled Worker successfully`) 통과 확인

## [DBG-003] 2026-12-18 | M5 | `wrangler pages functions build --outfile=.wrangler/build/_worker.js` 재실행 시 기존 `multipart/form-data` 출력 파일 충돌
- **발견 (Symptom & Context)**:
  - 발생 단계/명령: `M5` / `npm run build:functions` (`wrangler pages functions build functions --outfile=.wrangler/build/_worker.js --minify`) 2회차 실행
  - 증상 및 핵심 에러 메시지: `X [ERROR] Expected ";" but found ":"` (`_worker.js:2:19: Content-Disposition: form-data; name="metadata"`)
  - 재현 조건: 이전 빌드에서 생성된 `.wrangler/build/_worker.js`가 디스크에 남아 있는 상태에서 `npm run build:functions`를 재실행할 때
- **원인 파악 (Root Cause)**:
  - `wrangler pages functions build --outfile`이 생성하는 파일은 `multipart/form-data` 헤더로 시작하는 번들이며, 기존 `.wrangler/build/_worker.js`가 존재할 경우 재빌드 과정에서 esbuild가 이를 JS 소스로 파싱하려다 구문 오류를 일으킴
- **해결 (Resolution & Verification)**:
  - 수정 내용 및 변경 파일: M5 허용 범위 밖인 `package.json`은 수정하지 않고, `npm run build:functions` 실행 전 `.wrangler/build/_worker.js`를 먼저 제거한 뒤 빌드하도록 절차 확립
  - 검증 결과: `.wrangler/build/_worker.js` 삭제 후 `npm run build:functions` 실행 시 `✨ Compiled Worker successfully` (`.wrangler/build/_worker.js`, `59,334` bytes) 통과
  - 재발 방지 메모: `M6` 배포 및 빌드 검증 시 `build:functions` 실행 전 `.wrangler/build/_worker.js`를 선제 삭제하거나 `--outdir` 전환 검토

## [DBG-004] 2026-12-18 | M6 | MCP Direct Upload 인라인 Base64 에셋 업로드 HTTP 500 (`error code: 1101`) 및 전사 변형
- **발견 (Symptom & Context)**:
  - 발생 단계/명령: `M6` / `cloudflare_cloudflare:execute`로 `/accounts/{accountId}/pages/projects/mq1-antigravity` Direct Upload(`/pages/assets/upload`) 실행
  - 증상 및 핵심 에러 메시지: 정적 에셋(`public/app.js` 79KB base64, `app.min.js` 61KB base64) 업로드 요청 시 Cloudflare HTTP 500 `error code: 1101` 반복 발생. (작은 파일인 `index.html`에서도 인라인 전사 시 식별자 변형 위험 확인됨)
  - 재현 조건: 수십 KB 규모의 base64 문자열을 LLM 도구 호출 인자로 인라인 전달해 `/pages/assets/upload`를 호출할 때
- **원인 파악 (Root Cause)**:
  - 대용량 base64 문자열을 LLM 출력 토큰으로 수동 전사하는 과정에서 문자 변형 및 조기 패딩(`==`) 삽입이 발생하여, 업로드 워커가 손상된 base64 페이로드를 디코딩하다 `1101` 예외를 발생시킴
- **해결 (Resolution & Verification)**:
  - 조치: 인라인 base64 Direct Upload 방식을 폐기하고, Cloudflare 계정에 이미 연동된 GitHub(`Seongmin3927`) 소스로 Pages 프로젝트(`mq1-antigravity`)를 생성하여 GitHub `main` 브랜치에서 `public/`과 `functions/`를 바이트 무결성으로 직접 빌드·배포하도록 전환
  - 재발 방지 메모: 대용량 에셋·바이너리·base64 데이터는 절대 LLM 토큰을 경유해 인라인 전사하지 않고 Git 연동 배포 또는 디스크 직접 업로드를 사용함
