# Folio Desktop — Electron + Vite

폴더의 `.md` 파일을 편집하는 데스크톱 앱입니다. 화면은 브라우저 버전과 같은 코드를 사용합니다.

## 시작

Node.js 22.12 이상을 사용합니다. 이 저장소의 `.nvmrc`는 Node 22를 지정합니다.

```sh
nvm use
npm install
npm run dev:desktop
```

`nvm use`가 해당 버전을 찾지 못하면 `nvm install 22`를 먼저 실행합니다. Node를 다른 도구로 관리한다면 Node 22.12 이상이 활성화된 터미널에서 같은 npm 명령을 실행하면 됩니다.

개발 서버와 Electron 창을 함께 엽니다. 기본 주소는 `http://127.0.0.1:5174/`이며 이미 사용 중이면 다음 빈 포트를 선택합니다. 터미널에 실제 주소가 표시됩니다. Electron을 완전히 종료하거나 터미널에서 Ctrl+C를 누르면 개발 서버도 종료합니다. 이미 Electron 앱이 실행 중이면 새 창 대신 기존 창을 활성화합니다. 개발 모드와 패키지 앱을 전환할 때는 기존 앱을 먼저 종료하세요.

## 변경 반영

| 변경 파일 | 반영 방식 |
| --- | --- |
| `style.css`, `desktop.css` | CSS HMR: 앱/페이지 재시작 없이 스타일 교체 |
| `app.js`와 그 모듈 | 저장하지 못한 변경을 기록하고 페이지를 새로고침. 열린 노트, 보기 모드, 목록 필터, 선택 영역 복원 |
| `index.html` | 페이지 자동 새로고침. 저장된 노트와 편집 화면 상태 복원 |
| `desktop/`, `shared/` | 저장 완료 후 Electron 자동 종료·재시작. 화면 상태는 초기화될 수 있음 |
| `vite.config.js` / 의존성 | 개발 명령 재실행 권장 |

개발 중에는 서비스 워커를 해제해 예전 캐시가 새 코드를 가리지 않도록 합니다.

## 배포용 Mac 앱

```sh
npm run package:desktop
```

앱에는 [`folio` 명령](../docs/folio-command.md)이 함께 들어갑니다. 다른 폴더에 만들려면 `npm run package:desktop -- <폴더>`를 실행합니다.

현재 Apple Silicon 환경의 결과:

`release/Folio Desktop-darwin-arm64/Folio Desktop.app`

이 앱은 개발 서버나 Node 설치 없이 실행되며 배포용 화면 파일을 포함합니다. 실행 중 소스 수정은 반영되지 않습니다. HMR은 `dev:desktop`에서 사용합니다. Mac 결과물에는 로컬 실행용 ad-hoc 서명을 적용·검증합니다. Developer ID 서명·공증·자동 업데이트·App Store 배포는 포함하지 않습니다. 다른 OS/CPU에서는 해당 환경에서 패키징하고 별도 검증해야 합니다.

```sh
npm run dev       # 브라우저용 Vite 개발 서버
npm run build     # dist/에 웹 배포 파일 생성
npm run preview   # 웹 배포 결과 미리보기
npm run desktop   # dist를 빌드하고 Electron으로 실행
npm test          # 웹 코어 + 데스크톱 보관함 테스트
```

## 저장

처음 실행하면 노트 폴더를 고릅니다. 이후에는 왼쪽 위 폴더 이름이나 **설정 → 다른 폴더 열기**에서 바꿉니다. 고른 폴더 목록은 `~/Library/Application Support/Folio Desktop/settings.json`에 저장합니다.

| 항목 | 동작 |
| --- | --- |
| 노트 | `.md` 파일 하나가 노트 하나. 파일 이름이 제목이고 하위 폴더가 폴더입니다 |
| 건드리지 않는 것 | 점으로 시작하는 파일과 폴더(`.obsidian`, `.trash` 등), `.md`가 아닌 파일, 바로가기(symlink) |
| 파일 형식 | 속성, 줄바꿈(CRLF/LF), BOM, 한글 파일 이름(NFC/NFD)을 유지. UTF-8이 아니거나 20MB가 넘으면 읽기 전용 |
| Finder 태그 등 | 저장해도 태그, 다른 확장 속성, 숨김 표시, 권한, 만든 날짜를 유지합니다(macOS). 접근 제어 목록(ACL)은 유지하지 않습니다 |
| 저장 시점 | 입력을 0.4초 멈출 때, 계속 입력하면 2초마다, 창을 벗어날 때, 종료할 때 |
| 저장 방법 | 디스크의 내용이 마지막으로 읽은 내용과 같을 때만 새 파일로 교체. 다르면 먼저 합칩니다 |
| 같은 줄이 양쪽에서 바뀜 | 편집 중인 내용을 유지하고, 다른 쪽 내용 전체를 `제목 (충돌 날짜 시각)` 노트로 남긴 뒤 알립니다 |
| 저장 실패 | 5초마다 다시 시도. 앱이 꺼져도 저장하지 못한 변경은 다음 실행에서 합칩니다 |

폴더 안 `.folio/`는 앱이 쓰는 자리입니다. iCloud Drive에 있을 때는 [이 문서](../docs/icloud.md)를 보세요.

| 경로 | 내용 |
| --- | --- |
| `.folio/history/날짜/` | 그날 처음 고치기 전의 노트. 최근 14일 |
| `.folio/trash/` | 휴지통. **영구 삭제**하면 macOS 휴지통으로 옮깁니다 |
| `.folio/state.json` | 즐겨찾기 |
| `.folio/links.json` | 이름이나 폴더를 바꾼 뒤 아직 저장하지 못한 링크. 저장이 끝나거나 다음 실행에서 한 번 시도하면 지웁니다 |
| `.folio/tmp/` | 저장 중인 임시 파일 |

이전 버전으로 되돌리려면 `.folio/history/날짜/`에서 같은 경로의 파일을 찾아 노트 폴더로 복사합니다. Finder에서는 `⇧⌘.`으로 숨김 폴더를 표시합니다.

Obsidian과 같은 폴더를 함께 여는 경우 [docs/obsidian-coexistence.md](../docs/obsidian-coexistence.md)를 먼저 읽어 주세요.

### 기존 Folio 노트 옮기기

이전 버전은 모든 노트를 `~/Library/Application Support/Folio Desktop/Vault/folio-vault.json` 한 파일에 저장했습니다. 이 파일이 있으면 폴더 선택 화면에 **기존 Folio 노트 옮기기**가 나타납니다. 고른 위치에 `Folio 노트` 폴더를 새로 만들어 노트를 `.md`로 옮깁니다. 태그는 파일의 속성(`tags`)으로, 휴지통과 즐겨찾기는 `.folio/`로 옮깁니다. 파일 이름에 쓸 수 없는 문자가 제목에 있으면 바꿉니다. JSON 파일은 바꾸거나 지우지 않습니다.

SwiftUI 앱에서는 JSON 백업을 만든 뒤 **설정 → 노트 추가**로 가져옵니다. 첨부파일은 JSON에 들어 있지 않습니다.

수동 테스트용 설정 분리:

```sh
FOLIO_USER_DATA_DIR=/absolute/path/to/test-profile npm run dev:desktop
```

## Electron과 Tauri 선택

이번에는 기존 HTML/CSS/JS를 바로 실행하고 Chromium의 일관된 렌더링과 JavaScript 기반 개발 흐름을 사용할 수 있는 Electron을 채택했습니다. 패키지는 Chromium을 포함해 상대적으로 큽니다. 현재 생성된 Mac 앱은 약 300MB입니다.

Tauri 2는 같은 Vite UI를 쓰면서 OS WebView와 Rust 백엔드를 이용합니다. iOS/Android 앱으로도 확장할 수 있어 모바일까지 같은 UI를 공유하려면 검토할 만합니다. 다만 파일 저장 브리지와 네이티브 빌드 도구 구성이 추가로 필요하고, iOS 서명/Xcode 문제도 그대로 남습니다. 이 저장소에는 아직 Tauri 구성은 추가하지 않았습니다.

- [Electron 보안 구성](https://www.electronjs.org/docs/latest/tutorial/security)
- [Vite HMR](https://vite.dev/guide/api-hmr)
- [Tauri 프런트엔드 구성](https://v2.tauri.app/start/frontend/)
- [Tauri 개발 및 모바일 명령](https://v2.tauri.app/develop/)

## 보안 경계

렌더러는 Node API에 접근하지 않습니다. sandbox와 contextIsolation을 켜고 preload가 폴더 선택, 노트 읽기·쓰기, 종료 응답만 노출합니다. 메인 프로세스는 IPC 발신 창/프레임과 origin을 검증합니다. 화면이 보낸 경로는 열린 폴더 안의 `.md` 파일일 때만 사용하며, 폴더는 시스템 선택 창이나 최근 목록에서만 엽니다. 외부 링크는 허용된 프로토콜만 기본 브라우저에서 열고, Electron 창의 외부 페이지 이동과 웹뷰·권한 요청은 차단합니다.
