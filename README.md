# PDF 편집 (`pdf-editor-mac`)

맥(macOS)에서 바탕화면 더블클릭으로 실행하는 **완전 오프라인 PDF 편집 앱**입니다.

- **앱 이름**: `PDF 편집`
- **번들 ID**: `com.exist1.pdfeditor`
- **엔진**: MuPDF WASM (`mupdf` 1.28.x) + Tauri 2 (Rust + WKWebView) + Vite + TypeScript + React
- **내장 한글 글꼴**: Noto Sans KR (SIL OFL 1.1)

## 라이선스 및 사용 범위

> **개인용, 외부 배포 없음**
>
> 이 앱은 **MuPDF (`mupdf`, AGPL-3.0-or-later)**를 단일 PDF 엔진으로 사용합니다.
> 개인 사용 목적이며 외부에 배포하지 않습니다. 외부 배포가 필요한 경우 AGPL-3.0 의무(전체 소스 공개)를 준수하거나 별도 상업 라이선스가 필요합니다.
> 동봉된 `NotoSansKR.ttf` / `NotoSansKR-*.woff2` 글꼴은 **SIL Open Font License 1.1 (OFL-1.1)** (`public/fonts/NotoSansKR-OFL.txt`)을 따릅니다.

## 주요 기능

1. **열기 · 렌더 · 안전 저장**
   - `⌘O`로 로컬 PDF 열기, MuPDF WASM으로 페이지 렌더링.
   - `⌘⇧S` '다른 이름으로 저장' 전용(기본 파일명 `<원본>-편집.pdf`).
   - 원본 PDF 경로와 동일한 저장 시도를 프론트엔드 및 Rust 백엔드 양쪽에서 거부해 원본 파일을 보호합니다.
   - `⌘Z` / `⌘⇧Z` 실행 취소·다시 실행 지원.
2. **주석 추가 · 수정**
   - 글자(FreeText, Noto Sans KR 내장 렌더), 사각형(Square), 선(Line), 화살표(Line + ClosedArrow), 그림(PNG/JPG Stamp), 펜(Ink), 형광펜(Highlight, 글자 위 드래그 자동 스냅).
   - 선택·이동·삭제(`Delete`)·색상·굵기·글자 크기·내용 수정 지원.
3. **페이지 정리 (왼쪽 썸네일)**
   - 썸네일 드래그로 순서 변경.
   - 우클릭 메뉴: 90° 회전, 페이지 빼기, 뒤에 빈 페이지 넣기, 다른 PDF 넣기(합치기).
   - 체크박스로 원하는 페이지만 골라 `'선택한 N쪽을 새 파일로'` 저장(나누기).
4. **원래 글자 고치기**
   - 클릭한 줄의 글자·위치·크기·색(`stext`)을 읽어 원래 글자만 제거(그림·선 유지 옵션)한 뒤 같은 자리에 Noto Sans KR로 새 글자를 삽입합니다.
   - 길어지면 원래 칸에 맞춰 글자 크기를 줄이고, 그래도 넘치면 경고를 표시합니다.
   - **한계 4가지** (첫 사용 시 + 도움말에 안내):
     1. 고친 부분 글꼴이 원래와 다를 수 있음(내장 Noto Sans KR).
     2. 줄 단위 편집이며, 문단 자동 재배치 없음.
     3. 스캔(글자 없는 그림) PDF는 불가 → '글자 추가' 도구로 안내.
     4. 윤곽선으로 바뀐 글자·암호 걸린 PDF 불가.

## 오프라인 보장 (인터넷 전송 0)

- Tauri CSP: `default-src 'self'` (+ WASM/blob/data 최소 권한만 허용).
- `tauri-plugin-http` 등 네트워크 플러그인 및 외부 URL 호출 0건.
- 단위 시험(`test/phase4-offline-and-security.test.ts`)으로 `src/` 및 `dist/` 빌드 결과에 외부 `http://`/`https://` 요청이 없음을 자동 검증합니다.

## 개발 · 시험 · 빌드

```bash
npm install
npm run typecheck
npm test
npm run build
# Rust 빌드 전 memory_pressure 25% 이상 확인 필요
PATH="$HOME/.cargo/bin:$PATH" npm run tauri -- build
```
