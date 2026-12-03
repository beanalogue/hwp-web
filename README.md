# HWP 웹 편집기 (hwp-web)

브라우저에서 HWP·HWPX 문서를 열고 고쳐서 다시 저장하는 **정적 웹앱**입니다. 설치도 서버도 없이
GitHub Pages에서 그대로 돌고, 태블릿·휴대폰 브라우저에서 바로 열어 쓸 수 있습니다. 문서는 편집하는
동안에도 이 기기 브라우저 안에서만 처리되며, 연구실 공유문서함에 넣기로 한 때만 구글 드라이브로
오갑니다.

- 배포 주소: **https://beanalogue.github.io/hwp-web/**
- 문서함(2단계): 연구실 드라이브의 `S&R_HWP_공유문서함` — 아이디·비밀번호 로그인 뒤 목록·열기·덮어쓰기 저장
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
| 목록 | `S&R_HWP_공유문서함` 폴더와 그 아래 폴더의 HWP·HWPX·HML 파일, 크기·수정 시각 |
| 열기 | 파일을 눌러 편집기로 연다. 저장하지 않은 변경이 있으면 먼저 묻는다 |
| 저장 | 연 파일에 **덮어쓰기**(드라이브가 이전 버전을 남긴다) 또는 **새 파일로 저장**(폴더 고르기 가능) |
| 공유 | 파일의 드라이브 링크를 복사한다(공유 범위는 드라이브의 현재 설정 그대로) |
| 계정 | 본인 비밀번호 변경, 관리자는 계정 추가·목록·비밀번호 초기화 |

백엔드는 `beanalogue.snrlab@gmail.com` 계정의 Apps Script 웹앱이며, 이 저장소에는 들어 있지 않습니다
(계정 비밀번호를 다루므로 공개 저장소에 두지 않음). 웹앱 주소는 `shell/drive.js`의
`BUILTIN_ENDPOINT`에 들어 있고, 다른 주소를 쓰려면 앱의 ☰ → 설정에서 바꿀 수 있습니다.

## 되는 것

- HWP·HWPX·HML 열기(파일 선택, 끌어다 놓기), 최근 문서
- 본문 편집: 글자·문단 서식, 표(셀 병합·크기·테두리), 그림, 각주/미주, 머리말/꼬리말, 다단, 개체
- 한글(HWP) 단축키 세트, 한자로 바꾸기, 찾기/찾아 바꾸기, 문서 비교, 문서 이력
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
- AI 도우미·매크로 실행·외부 서비스 연동은 넣지 않았습니다(정적 사이트, 문서가 밖으로 나가지 않음).
- 문서는 브라우저 안에서만 처리되고 어디로도 전송되지 않습니다.

## 빌드

Node 22.12 이상이 필요합니다.

```bash
npm install
npm run build      # dist/ 에 /hwp-web/ 기준 경로로 빌드
npm run serve      # dist/ 를 http://127.0.0.1:8791/hwp-web/ 로 서빙
```

빌드는 편집기 소스를 GitHub의 `edwardkim/rhwp` v0.9.1 태그에서 sparse clone 으로 받아
(`.cache/rhwp`, 엔진이 지정한 커밋과 일치하는지 확인) 이음오피스의 소스 패치를 적용합니다.
패치가 더 이상 맞지 않으면 빌드가 그 자리에서 실패합니다.

검증 스크립트는 헤드리스 Chromium으로 실제 HWP 파일(`임상전문가_자문의견서_권찬영.hwp`)을 열어
3쪽 렌더링·본문 입력·HWP/HWPX 저장·저장본 재열기·휴대폰/태블릿/데스크톱 레이아웃·콘솔 에러까지
17개 항목을 확인합니다. 배포 후에는 같은 스크립트를 라이브 URL로 돌립니다.

```bash
node tests/local-e2e.mjs                                   # dist/ 로컬
BASE_URL=https://beanalogue.github.io/hwp-web/ node tests/local-e2e.mjs   # 배포본

# 문서함(로그인 → 목록 → 열기 → 편집 → 드라이브 저장 → 다시 열기)
node tests/drive-e2e.mjs                                   # 로컬 dist + 가짜 문서함(tests/mock-gas.mjs)
BASE_URL=https://beanalogue.github.io/hwp-web/ GAS_URL=<웹앱 주소> node tests/drive-e2e.mjs   # 라이브
```

파일을 고치지 않고 코드로만 확인하려면 저장 결과물에 대해 rhwp CLI(0.8.7)로 교차 검증할 수 있습니다:
`rhwp explain saved.hwp` → 원본과 같은 "HWP5, 3쪽, 문단 18개, 표 3개(7×12, 병합 셀)".

## 라이선스

- 이 프로젝트(껍데기·빌드): Apache License 2.0 — [LICENSE](LICENSE), [NOTICE](NOTICE)
- 편집기 rhwp: MIT — [LICENSE-rhwp.txt](https://beanalogue.github.io/hwp-web/LICENSE-rhwp.txt)
- 엔진 `@rhwp/core`: MIT, 제3자 고지는 `THIRD-PARTY-LICENSES-rhwp-core.md`
- 웹폰트: SIL OFL 1.1 등 (각 폰트 고지는 빌드에 함께 배포)
- 한자 사전: libhangul `hanja.txt` (BSD-3-Clause)

이 제품은 한글과컴퓨터의 한글 문서 파일(.hwp) 공개 문서를 참고하여 개발하였습니다.
"한글", "한컴", "HWP", "HWPX"는 한컴 주식회사의 등록상표이며, 이 프로젝트는 한컴과 무관합니다.
