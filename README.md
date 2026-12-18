# 청년부 조편성 스튜디오 (Antigravity Edition)

> Cloudflare Pages + Pages Functions + Cloudflare D1 기반 청년부 출석·인적사항 연동 자동 조편성 및 수동 미세 조정 스튜디오

---

## 1. 배포 URL
- **서비스 주소**: https://mq1-antigravity-7gj.pages.dev
- **GitHub 저장소**: https://github.com/Seongmin3927/MQ1_ver.antigravity

---

## 2. APP 소개
- **핵심 가치**: 엑셀(`.xlsx` / `.csv`) 인적사항·분기별 출석부 파일을 업로드해 출석률을 자동 산출하고, **성비 · 출석률 · 나이 균형 + 직전 조원 중복 최소화**를 동시에 고려한 새 조편성을 생성한 뒤, 운영자가 보드에서 직접 미세 조정하고 **Cloudflare D1**에 영구 저장·이력 관리할 수 있는 웹 애플리케이션입니다.
- **아키텍처**:
  - **Frontend**: HTML5 + Tailwind CSS + Vanilla ES JS (참고 대시보드 Tab 6 `조 편성 스튜디오` UI 및 수동 조정 기능 반영, 기타 대시보드 탭·막대 차트·JSON 백업 등 제외)
  - **Backend**: Cloudflare Pages Functions (TypeScript · 무의존성 순수 TS OOXML/CSV 파서 · 다기준 로컬 탐색 조편성 엔진)
  - **Database**: Cloudflare D1 (`members`, `groupings`, `grouping_assignments` · 모든 쿼리 `prepare().bind(...)` 파라미터 바인딩 적용)
- **보안 및 범위 설계**:
  - `project-process-lite` 보안 기준을 준수하기 위해 Cloudflare 단독 환경에서 미검증 자체 로그인 구현을 제외하고, SQL 파라미터 바인딩, 업로드 5MB/확장자/매직바이트 검증, 보안 응답 헤더(`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`) 및 비노출 오류 처리를 기본 적용했습니다.
  - 저장소 기본 샘플 데이터(`DB/sample_data/`)는 44명 합성 더미데이터와 원본 구조를 그대로 사용하며 실명 데이터를 포함하지 않습니다.

---

## 3. APP 사용 방법

### Step 1. 인적사항 · 출석부 파일 업로드 (`.xlsx` / `.csv`)
1. 상단 우측 **`파일 업로드 (.xlsx/.csv)`** 버튼을 클릭해 업로드 모달을 엽니다. (`DB/sample_data/members_sample.xlsx`, `DB/sample_data/attendance_sample.xlsx` 사용 가능)
2. 두 파일을 선택하고 **`병합 및 D1 저장`**을 클릭하면 이름 기준으로 병합·출석률이 계산되어 Cloudflare D1에 저장됩니다.

![파일 업로드 모달](docs/screenshots/01_upload_modal.png)

### Step 2. 자동 조편성 실행 및 균형 요약표 확인
1. **새 조 개수**(예: `6개 조`)와 **출석 기준**(`연간 전체 평균` 또는 `주일예배 평균`)을 선택한 뒤 **`자동 조 편성`**을 클릭합니다.
2. 상단 **새 조별 균형 요약표**(인원수, 평균 출석률/점수, 남/여 성비, 평균 나이, 기존 조 겹침 쌍 수)와 하단 **조 편성 보드**가 생성됩니다.

![자동 조 편성 스튜디오 화면](docs/screenshots/02_studio_main.png)

### Step 3. 수동 미세 조정 및 D1 저장 (`현재 조정 저장`)
1. **조 이름 인라인 수정**: 각 조 열 상단의 조 이름 입력칸을 클릭해 이름을 바로 바꿀 수 있습니다(예: `1조 (수정)`).
2. **인원 이동 · 제외/복원**: 인원 카드를 다른 조 열로 **드래그 앤 드롭**하거나 카드 우측 **`<select>` 드롭다운**으로 즉시 이동합니다. 카드의 **`×`** 버튼(또는 하단 제외 영역 드롭)으로 편성에서 제외할 수 있으며, 제외된 인원 칩을 클릭하면 다시 조에 포함됩니다.
3. 모든 조정 시 **새 조별 균형 요약표**와 조 헤더 통계가 즉시 재계산되며, **`현재 조정 저장`**을 누르면 D1에 반영되어 새로고침 후에도 유지됩니다.

![수동 미세 조정 및 저장 후 복원 화면](docs/screenshots/03_manual_tuned.png)

### Step 4. 인원 관리 모달 · 이력 불러오기 · 내보내기
- **`인원 추가`** 및 **`포함·제외 인원`** 모달로 신규 인원을 추가하거나 0% 장기 미출석자 등을 일괄 제외할 수 있습니다.
- **`성별·나이 입력 / 엑셀`** 모달에서 개별 성별·나이·출생연도를 편집하거나 양식(`.xlsx`)을 내려받아 일괄 업로드할 수 있습니다.
- 상단 이력 드롭다운으로 이전 조편성을 다시 불러오거나 삭제할 수 있으며, **`편성 복사`** 및 **`엑셀 저장`**으로 결과를 바로 공유할 수 있습니다.

![성별·나이 입력 모달 화면](docs/screenshots/04_modal_view.png)

---

## 4. GitHub 폴더 구조

```text
MQ1_ver.antigravity/
├── DB/
│   ├── schema.sql                  # Cloudflare D1 테이블/인덱스 정의 (members, groupings, grouping_assignments)
│   └── sample_data/                # 원본 구조 유지 44명 더미데이터 (members_sample.xlsx, attendance_sample.xlsx)
├── docs/
│   ├── 1_PRD.md                    # 제품 요구사항 명세서
│   ├── 2_TECH_SPEC.md              # 시스템 아키텍처 · D1 스키마 · API · 엔진 설계서
│   ├── 3_WORK_UNITS.md             # 모듈별(M1~M6) 작업 명세 및 진행 현황
│   ├── 4_FINAL_CHECKLIST.md        # 최종 보안·기능·배포 검증 체크리스트
│   ├── DEBUG_LOG.md                # 개발·배포 중 디버깅 기록 (발견-원인 파악-해결)
│   ├── README.md                   # 문서 목차 및 온보딩 허브
│   ├── handoffs/                   # 모듈별(M1~M6) 인수인계 요약서
│   └── screenshots/                # README용 라이브 배포 E2E 화면 캡처 4종
├── functions/
│   ├── _middleware.ts              # 보안 응답 헤더 + JSON 안전 오류 래퍼
│   └── api/                        # Cloudflare Pages Functions API (/health, /upload, /members*, /groupings*)
├── public/
│   ├── index.html                  # Tab 6 조 편성 스튜디오 단일 HTML 및 모달 UI
│   ├── styles.css                  # 참고 대시보드 팔레트·카드·테이블 커스텀 CSS
│   └── app.js                      # 상태 관리, 드래그 앤 드롭 수동 조정, 요약표 실시간 재계산, 엑셀/복사 로직
├── scripts/
│   └── local-dev.ts                # Node.js v26 + node:sqlite 기반 로컬 E2E 개발 서버
├── src/core/
│   ├── types.ts                    # 공통 도메인·API·DB 타입 정의
│   ├── parsing.ts                  # 무의존성 OOXML(.xlsx)/CSV 파서 및 출석률 병합 모듈
│   ├── grouping.ts                 # 다기준 균형 + 이전 조 겹침 최소화 조편성 엔진
│   └── db.ts                       # D1 파라미터 바인딩 CRUD 리포지토리
├── tests/                          # node:test + node:sqlite 단위·회귀·API 통합 테스트 (24케이스)
├── DEBUG_LOG.md                    # 프로젝트 루트 별도 디버깅 로그 사본 (요구사항 6)
├── GEMINI.md                       # 프로젝트 상시 개발·보안 규율
├── package.json                    # 스크립트(typecheck, test, build:functions, dev:local)
├── retrospective.md                # 사용자 직접 작성용 프로젝트 회고 질문 템플릿
├── tsconfig.json                   # TypeScript 설정
└── wrangler.jsonc                  # Cloudflare Pages + D1 바인딩 설정
```
