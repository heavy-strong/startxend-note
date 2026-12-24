# Folio Desktop — Electron + Vite

기존 웹 UI를 그대로 사용하는 Electron 앱입니다. SwiftUI 버전은 `Native/`에 유지됩니다. macOS 개발 중 UI 변경을 빠르게 확인하는 것이 이 구성의 목적입니다.

## 시작

Node.js 22.12 이상을 사용합니다. 이 저장소의 `.nvmrc`는 Node 22를 지정합니다.

```sh
nvm use
npm install
npm run dev:desktop
```

`nvm use`가 해당 버전을 찾지 못하면 `nvm install 22`를 먼저 실행합니다. Node를 다른 도구로 관리한다면 Node 22.12 이상이 활성화된 터미널에서 같은 npm 명령을 실행하면 됩니다.

개발 서버와 Electron 창을 함께 엽니다. 기본 주소는 `http://127.0.0.1:5174/`이며 이미 사용 중이면 다음 빈 포트를 선택합니다. 터미널에 실제 주소가 표시됩니다. Electron을 완전히 종료하거나 터미널에서 Ctrl+C를 누르면 개발 서버도 종료합니다. 이미 같은 보관함의 Electron 앱이 실행 중이면 새 창 대신 기존 창을 활성화합니다. 개발 모드와 패키지 앱을 전환할 때는 기존 앱을 먼저 종료하세요.

## 변경 반영

| 변경 파일 | 반영 방식 |
| --- | --- |
| `style.css`, `desktop.css` | CSS HMR: 앱/페이지 재시작 없이 스타일 교체 |
| `app.js`, `core.js` | 모듈 HMR: 이벤트 핸들러를 정리하고 다시 연결. 열린 노트, 분할 모드, 목록 필터, 선택 영역·스크롤 복원 |
| `index.html` | 페이지 자동 새로고침. 저장된 노트와 편집 화면 상태 복원 |
| `desktop/*.cjs` | 저장 완료 후 Electron 자동 종료·재시작. 화면 상태는 초기화될 수 있음 |
| `vite.config.js` / 의존성 | 개발 명령 재실행 권장 |

이 앱은 Vanilla JavaScript이므로 React Fast Refresh를 사용하는 구성은 아닙니다. Vite의 모듈 HMR과 명시적인 화면 상태 복원을 사용합니다. 개발 중 서비스 워커를 해제해 예전 캐시가 새 코드를 가리지 않도록 했습니다. `storage.js` 같은 저장 계층 자체 변경 시에는 일반 페이지 새로고침을 권장합니다.

## 배포용 Mac 앱

```sh
npm run package:desktop
```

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

## 저장과 기존 노트 이전

Mac 기본 저장 파일:

`~/Library/Application Support/Folio Desktop/Vault/folio-vault.json`

설정 및 백업에서 실제 경로 확인과 Finder의 파일 위치 열기가 가능합니다. 개발 앱과 패키지 앱은 같은 파일을 사용합니다. Swift 앱의 보관함과 브라우저의 localStorage는 자동 공유되지 않습니다.

Swift 앱 또는 웹 앱에서 JSON 백업을 만든 뒤 Electron의 **설정 및 백업 → 가져오기**로 추가할 수 있습니다. 같은 백업을 반복해서 가져오면 중복 노트가 생깁니다. Swift 버전의 첨부파일 실제 데이터는 JSON에 포함되지 않으며, 현재 웹/Electron 화면에는 첨부·버전 이력·캔버스 편집 기능이 없습니다. 편집기의 ⌘-클릭/hover는 Swift 구현에만 있고 웹에서는 읽기/분할 미리보기의 위키 링크를 클릭합니다. Swift 앱과 아직 기능이 완전히 같지는 않습니다.

파일은 임시 파일 작성·동기화 후 원자적으로 교체합니다. 화면은 바뀐 노트만 메인 프로세스로 보냅니다. 저장 직전 디스크의 revision이 다르면 디스크 내용을 다시 읽어 합칩니다. 같은 노트를 양쪽에서 고쳤으면 디스크 쪽 내용을 `(충돌 사본)` 노트로 남깁니다. 같은 보관함의 여러 Electron 인스턴스는 단일 인스턴스로 제한합니다.

종료 요청은 저장이 끝날 때까지 기다립니다. 실패하면 **계속 편집**과 **저장하지 않고 닫기** 중에서 고릅니다. 디스크에 닿지 못한 변경은 로컬 저널에 남고 다음 실행에서 자동으로 복구합니다.

매일 첫 변경 직전의 보관함을 `Vault/Backups/folio-vault-날짜.json`으로 14개까지 보관합니다. 되돌리려면 앱을 종료하고 백업 파일을 `Vault/folio-vault.json`으로 복사하거나, **가져오기**로 노트를 추가합니다. 저장 한도는 200MB입니다.

수동 테스트용 데이터 분리:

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

렌더러는 Node API에 접근하지 않습니다. sandbox와 contextIsolation을 켜고 preload가 저장소 읽기·쓰기·위치 표시·종료 응답만 노출합니다. 메인 프로세스는 IPC 발신 창/프레임과 origin을 검증합니다. 임의 경로 읽기/쓰기는 노출하지 않습니다. 외부 링크는 허용된 프로토콜만 기본 브라우저에서 열고, Electron 창의 외부 페이지 이동과 웹뷰·권한 요청은 차단합니다.

## 확인한 범위

macOS Apple Silicon에서 개발 앱 실행, 화면 변경 후 열린 노트/분할 보기 유지, 패키지 앱의 `folio://app/` 로드, 한글 노트 작성과 디스크 JSON 저장, 정상 종료를 확인했습니다. 패키지 코드 서명 검증도 통과했습니다. 자동 테스트는 Markdown 처리, 파일 저장·손상 보호, 외부 변경 병합, 종료 시 쓰기 대기, 저장 실패 후 복구, 노트 5,000개 저장을 검사합니다. Windows/Linux, iOS는 이번 검증 범위에 포함하지 않았습니다.
