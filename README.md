# S&R Lab 문서실 (hwp-web)

브라우저에서 HWP·HWPX 문서를 열고 고쳐서 다시 저장하는 **정적 웹앱**입니다. 설치도 서버도 없이
GitHub Pages에서 그대로 돌고, 태블릿·휴대폰 브라우저에서 바로 열어 쓸 수 있습니다. 문서는 편집하는
동안에도 이 기기 브라우저 안에서만 처리되며, 연구실 공유문서함에 넣기로 한 때만 구글 드라이브로
오갑니다.

상단 바·로그인 화면·파비콘·앱 아이콘은 S&R Lab 브랜드(엠블럼 + 딥 슬레이트 틸 `#182C2E` · 웜
아이보리 `#F4F3EE`)로 맞춰져 있고, 브라우저 탭 제목도 `문서명 · S&R Lab 문서실`입니다.

- 배포 주소: **https://beanalogue.github.io/hwp-web/**
- 문서함(3단계): 연구실 드라이브의 `S&R_HWP_공유문서함` — **공용폴더 / 계정별 개인 폴더**로 나뉘고,
  로그인 뒤 목록·검색·최근 문서·열기·덮어쓰기 저장, 폴더 만들기·이름 바꾸기·휴지통, 손서명·자주 쓰는 문구
- 문서 도구(4~6단계): **Word(.docx) 보기·가져오기**, **버전 비교(Diff)**, **도장·직인 원탭 찍기**
- 추가 4종: **드라이브 목록의 .docx**, **문서 상태 배지(작성중·검토요청·서명완료)**, **HWPX → Word(.docx) 저장**, **✨ 스파크 AI(BYOK)**
- 이 저장소의 `main` 브랜치는 소스, `gh-pages` 브랜치는 빌드 결과(배포본)입니다.

## 무엇을 가져왔나

[이음오피스(IeumOffice)](https://github.com/pblsketch/ieumoffice)의 HWP 편집기(`apps/hwp`)와 그
WASM 엔진을 떼어내, Electron 없이 브라우저에서만 도는 형태로 포팅했습니다.

| 구성 | 내용 |
| --- | --- |
| 편집기 | [rhwp-studio](https://github.com/edwardkim/rhwp) v0.9.1 (MIT) — 이음오피스가 쓰는 소스 패치와 플러그인(한글 단축키, 중첩 표, 메모·인용, 한자 변환 등) 그대로 |
| 엔진 | `vendor/rhwp-core` — 이음오피스가 패치해 빌드한 `@rhwp/core` 0.9.1 WASM |
| 껍데기 | `shell/tablet-bar.js` — 상단 파일 바(새 문서·열기·저장·HWP 저장·HWPX 저장)와 PWA 매니페스트. 편집기의 공개 자동화 표면(`window.rhwpStudio.automation`)으로 명령을 보내므로 메뉴·단축키와 완전히 같은 경로로 실행됩니다 |

Electron 전용 기능(파일 열기/저장 다이얼로그, IPC, 로컬 폰트 목록)은 브라우저 API로 바뀌었습니다.
파일 열기는 `showOpenFilePicker`(있으면) 또는 `<input type=file>`·끌어다 놓기, 저장은
`showSaveFilePicker` 또는 Blob 다운로드, 자동 저장은 IndexedDB 복구 초안입니다.

## 문서함 연결 (2단계)

상단 바의 `드라이브`(또는 휴대폰의 ☰)에서 연구실 Drive 문서함을 씁니다.

| 하는 일 | 내용 |
| --- | --- |
| 로그인 | 연구실이 나눠 준 아이디·비밀번호. 로그인 상태는 이 기기에 남는다(로그아웃 버튼 있음) |
| 목록 | `S&R_HWP_공유문서함` 폴더와 그 아래 폴더의 HWP·HWPX·HML·**Word(.docx)** 파일, 크기·수정 시각·상태 배지 |
| 열기 | 파일을 눌러 편집기로 연다. 저장하지 않은 변경이 있으면 먼저 묻는다 |
| 저장 | 연 파일에 **덮어쓰기**(드라이브가 이전 버전을 남긴다) 또는 **새 파일로 저장**(폴더 고르기 가능) |
| 공유 | 파일의 드라이브 링크를 복사한다(공유 범위는 드라이브의 현재 설정 그대로) |
| 계정 | 본인 비밀번호 변경, 관리자는 계정 추가·목록·비밀번호 초기화·**비활성화/다시 사용**·**삭제**(admin과 자기 계정은 보호) |
| 폴더 | `공용폴더`(모두 함께)와 `개인_{아이디}`(본인만). 서버가 세션의 아이디로 권한을 검사해 남의 개인 폴더·문서는 `FORBIDDEN` |
| 검색·최근 | 시트 위쪽에서 파일 이름을 실시간 검색(현재 폴더 + 문서함 전체), 최근 연 문서 5개 바로가기 |
| 최근 목록 분리 | 최근 연 문서 바로가기는 **계정별**로 이 기기에 남는다 — 같은 태블릿에서 아이디를 바꿔도 앞 계정이 열었던 문서 이름은 보이지 않는다(계정 구분 전에 쌓인 목록은 한 번 지운다) |
| 정리 | 새 폴더 만들기, 폴더·문서 이름 바꾸기, 휴지통으로 옮기기(드라이브에서 30일 복구 가능) |
| 공용 기기 | 로그인 화면의 **로그인 유지(30일)** 를 끄면 탭을 닫을 때 자동 로그아웃(`sessionStorage`)이고, 서버 토큰도 **1일**로 짧아진다 |
| 손서명 | 캔버스에 손가락·마우스로 그려 커서 자리에 그림으로 삽입(글자처럼 취급). 마지막 서명은 기기에 저장해 원탭 재사용 |
| 도장·직인 | 이름(한자 포함)·소속·모양(원형/사각)·색으로 **투명 배경 도장 PNG를 즉시 생성**, 또는 가진 PNG·JPG를 등록(흰 바탕은 투명으로). 15~30mm 크기로 골라 커서 자리에 원탭 삽입. 도장은 이 기기 브라우저에만 저장 |
| Word 문서 | `열기`·끌어다 놓기·드라이브 목록에서 **.docx** 도 열린다. 브라우저 안에서 변환해 문서처럼 보여 주고, `HWPX 새 문서로 가져오기` 로 제목·표·글자 서식을 HWPX 문서로 옮긴다(본문 복사도 가능) |
| Word로 저장 | `Word(.docx) 저장` — 지금 문서를 HWPX로 내보낸 뒤 브라우저 안에서 Word 문서로 바꿔 내려받는다(문단·굵게/기울임·표). 그림·도형·각주·머리말은 빠진다. 드라이브 저장 시트의 형식에서도 `Word (.docx)` 를 고를 수 있다 |
| 문서 상태 | 문서 줄과 상단 바의 색 배지(작성중·검토요청·서명완료)를 **한 번 눌러** 다음 상태로 바꾼다. 상태는 서버(Apps Script 스크립트 속성)에 파일별로 저장되고, `⋯ → 상태 바꾸기` 로 하나를 골라 지정할 수도 있다 |
| 스파크 AI | ☰ → `✨ 스파크 AI`. Gemini·OpenAI·Claude 중 하나의 **내 API 키(BYOK)** 를 넣고(키는 이 브라우저 localStorage에만), 선택 영역이나 전체 문서 글자를 불러와 **맞춤법·문맥 교정 / 공문·보고서 톤 / 영문 번역 / 핵심 요약**을 실행한다. 결과는 복사하거나 커서 위치에 삽입 |
| 다른 앱에서 바로 열기 | 주소 뒤에 `?open=<파일ID>&name=<문서명>` 을 붙이면 **공유문서함의 그 문서를 바로 연다**(로그인이 안 되어 있으면 먼저 로그인). `?folder=<폴더ID>` 는 문서함의 그 폴더를 연다. IRB 커맨드 센터 같은 랩 앱이 쓰는 연결로, 공유문서함 밖 문서는 열지 않고 대신 공유문서함·내 기기 파일로 가는 길을 안내한다 |
| 버전 비교 | 시트에서 `현재 문서 / 내 기기 파일 / 드라이브 문서` 중 둘을 골라 **줄 단위 글자 차이**를 빨강(삭제)·초록(추가)으로 본다. HWP·HWPX·Word 모두 글자를 뽑아 비교하며, 공백·빈 줄 무시를 켜고 끌 수 있다. 서식·그림은 견주지 않는다 |
| 자주 쓰는 문구 | 소속·직위·성명 같은 프리셋을 편집·저장하고 커서 자리에 원탭 삽입 |
| PDF | `PDF로 저장` — 페이지를 인쇄용으로 조판한 뒤 브라우저 인쇄 창에서 'PDF로 저장' |

백엔드는 `beanalogue.snrlab@gmail.com` 계정의 Apps Script 웹앱이며, 이 저장소에는 들어 있지 않습니다
(계정 비밀번호를 다루므로 공개 저장소에 두지 않음). 웹앱 주소는 `shell/drive.js`의
`BUILTIN_ENDPOINT`에 들어 있고, 다른 주소를 쓰려면 앱의 ☰ → 설정에서 바꿀 수 있습니다.

## 되는 것

- HWP·HWPX·HML 열기(파일 선택, 끌어다 놓기), 최근 문서
- 본문 편집: 글자·문단 서식, 표(셀 병합·크기·테두리), 그림, 각주/미주, 머리말/꼬리말, 다단, 개체
- 한글(HWP) 단축키 세트, 한자로 바꾸기, 찾기/찾아 바꾸기, 문서 비교, 문서 이력
- Word(.docx) 보기와 HWPX 가져오기, 두 문서의 글자 비교(Diff), 도장·직인 생성·등록·원탭 삽입
- 저장: HWP / HWPX / HML, PDF로 저장(브라우저 인쇄), 인쇄, HTML·DOC 내보내기
- 자동 저장·복구 초안, 다크 테마, PWA(홈 화면에 추가)
- 태블릿·휴대폰 레이아웃: 휴대폰(≤640px)에서는 상단 바가 한 줄(☰·문서명·열기·드라이브·저장)로
  접히고, 편집기 자체의 메뉴·도구·서식 막대는 기본으로 접힌다(☰ → '편집 메뉴·도구 보이기'로 복원).
  열자마자 폭 맞춤, 두 손가락 확대로 문서 배율 조절

## 안 되는 것 / 한계

- **로컬 PC 글꼴 사용 불가**: 브라우저가 설치 글꼴 목록을 주지 않으면 웹폰트로 대체해 그립니다.
  함초롬·HY·맑은 고딕 같은 상용 폰트는 재배포할 수 없어 포함하지 않았습니다(같은 모양의 오픈
  라이선스 폰트로 대체).
- **파일 저장 방식**: File System Access API가 없는 브라우저(iPad Safari, Firefox)에서는
  다운로드 폴더로 저장됩니다. 저장할 때 이름을 한 번 더 확인합니다.
- **Word(.docx)**: 보기·가져오기와 **Word로 저장(내보내기)** 을 지원한다. 내보내기는 글과 표를
  옮기고 그림·도형·각주·머리말/꼬리말·필드는 빠진다. 드라이브 문서함도 .docx 를 목록에 넣는다.
- **AI**: `스파크 AI` 는 사용자의 API 키로만 돌고, 키는 이 브라우저에만 저장된다. 다듬기를 누를 때만
  그 글자가 고른 AI 서비스로 전송되며(브라우저 → 서비스 직접), 그 밖의 문서는 어디로도 나가지 않는다.

## 빌드

Node 22.12 이상이 필요합니다. `node`가 없으면 이 작업 공간의 `work/node/bin/node`를 PATH 앞에 둡니다.

새 문서 서식(`shell/templates/*.hwpx`)은 편집기로 만들었습니다. 내용을 바꾸려면 편집기에서 서식을
고쳐 HWPX로 저장해 같은 이름으로 두면 됩니다. 다시 만들려면 `node scripts/make-templates.mjs`
(빌드된 dist를 띄워 서식을 만들고 `shell/templates/`에 저장).

```bash
npm install
npm run build      # dist/ 에 /hwp-web/ 기준 경로로 빌드
npm run serve      # dist/ 를 http://127.0.0.1:8791/hwp-web/ 로 서빙
```

빌드는 편집기 소스를 GitHub의 `edwardkim/rhwp` v0.9.1 태그에서 sparse clone 으로 받아
(`.cache/rhwp`, 엔진이 지정한 커밋과 일치하는지 확인) 이음오피스의 소스 패치를 적용합니다.
패치가 더 이상 맞지 않으면 빌드가 그 자리에서 실패합니다.

검증 스크립트는 헤드리스 Chromium으로 실제 HWP 파일(`임상전문가_자문의견서_권찬영.hwp`)을 열어
3쪽 렌더링·본문 입력·HWP/HWPX 저장·저장본 재열기·휴대폰/태블릿/데스크톱 레이아웃·새 문서 서식·콘솔 에러까지
19개 항목을 확인합니다. 배포 후에는 같은 스크립트를 라이브 URL로 돌립니다.

```bash
node tests/local-e2e.mjs                                   # dist/ 로컬
BASE_URL=https://beanalogue.github.io/hwp-web/ node tests/local-e2e.mjs   # 배포본

# 문서함(로그인 → 목록 → 열기 → 편집 → 드라이브 저장 → 다시 열기)
node tests/drive-e2e.mjs                                   # 로컬 dist + 가짜 문서함(tests/mock-gas.mjs)
BASE_URL=https://beanalogue.github.io/hwp-web/ GAS_URL=<웹앱 주소> node tests/drive-e2e.mjs   # 라이브

# 모바일 가상 키보드(안드로이드) 숫자·한글 입력이 엉뚱하게 끼지 않는지
node tests/mobile-ime.mjs

# 임시저장 → 마지막 작업 이어쓰기 → 로그아웃 시 삭제 (라이브 백엔드)
node tests/autosave-resume.mjs

# 관리자 패널: 계정 추가 → 비활성화 → 다시 사용 → 삭제 (라이브 백엔드, 임시 계정은 지운다)
node tests/admin-panel.mjs

# 문서 도구(4~6단계): Word 보기·가져오기, 버전 비교, 도장 — 데스크톱·휴대폰
node tests/tools-e2e.mjs
BASE_URL=https://beanalogue.github.io/hwp-web/ node tests/tools-e2e.mjs   # 배포본

# 추가 4종: 드라이브 .docx · 상태 배지 · Word(.docx) 내보내기 · 스파크 AI(가짜 AI 응답)
node tests/features4-e2e.mjs

# 같은 4종을 배포본·실제 문서함으로(시험용 .docx 를 개인_test 에 올렸다가 휴지통으로)
node tests/live-features.mjs

# HWPX → Word 변환만 따로(만든 .docx 를 mammoth 로 되읽어 표·글자 확인)
node tests/docx-export.mjs

# 휴대폰 입력(안드로이드 IME): 숫자·한글·`-`·셀 이동 뒤 재입력
node tests/mobile-ime.mjs
```

`tests/tools-e2e.mjs`는 `tests/fixtures/docx-sample.docx`(제목·표·목록이 든 시험 문서)를 써서
`.docx` 보기 → 표가 표로 그려지는지 → HWPX 새 문서로 가져오기 → HWPX 저장본에 표가 남는지,
같은 HWP끼리 비교(차이 없음) → HWP↔Word 비교(빨강·초록), 도장 생성·삽입 → HWPX 저장본의
`BinData/`에 그림이 들어갔는지까지 19개 항목을 확인하고 `artifacts/tools-*.png` 스크린샷을 남깁니다.

파일을 고치지 않고 코드로만 확인하려면 저장 결과물에 대해 rhwp CLI(0.8.7)로 교차 검증할 수 있습니다:
`rhwp explain saved.hwp` → 원본과 같은 "HWP5, 3쪽, 문단 18개, 표 3개(7×12, 병합 셀)".

## 라이선스

- 이 프로젝트(껍데기·빌드): Apache License 2.0 — [LICENSE](LICENSE), [NOTICE](NOTICE)
- Word 변환 [mammoth.js](https://github.com/mwilliamson/mammoth.js) 1.13 (BSD-2-Clause), 글자 비교
  [jsdiff](https://github.com/kpdecker/jsdiff) 9.0 (BSD-3-Clause), [diff2html](https://github.com/rtfpessoa/diff2html) 3.5 (MIT)
  — npm 패키지의 브라우저 배포판을 빌드가 `dist/shell/vendor/`로 옮기며, 각 라이선스 파일도 함께 갑니다
- Word 내보내기 [docx](https://github.com/dolanmiu/docx) 9.16 (MIT), HWPX 풀기 [JSZip](https://github.com/Stuk/jszip) 3.x (MIT 또는 GPLv3 중 MIT 선택)
  — 둘 다 `Word(.docx) 저장`을 처음 누를 때만 `dist/shell/vendor/`에서 불러옵니다
- 편집기 rhwp: MIT — [LICENSE-rhwp.txt](https://beanalogue.github.io/hwp-web/LICENSE-rhwp.txt)
- 엔진 `@rhwp/core`: MIT, 제3자 고지는 `THIRD-PARTY-LICENSES-rhwp-core.md`
- 웹폰트: SIL OFL 1.1 등 (각 폰트 고지는 빌드에 함께 배포)
- 한자 사전: libhangul `hanja.txt` (BSD-3-Clause)

이 제품은 한글과컴퓨터의 한글 문서 파일(.hwp) 공개 문서를 참고하여 개발하였습니다.
"한글", "한컴", "HWP", "HWPX"는 한컴 주식회사의 등록상표이며, 이 프로젝트는 한컴과 무관합니다.
