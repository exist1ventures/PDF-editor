# 개발 문서

- **앱 이름**: `PDF 편집`
- **번들 ID**: `com.exist1.pdfeditor`
- **엔진**: MuPDF WASM (`mupdf` 1.28.x) + Tauri 2 (Rust + WKWebView) + Vite + TypeScript + React
- **오프라인 OCR**: macOS는 내장 Apple Vision (`VNRecognizeTextRequest`, `ko-KR` · `en-US`, 네이티브 Swift 헬퍼), 윈도우는 `tesseract.js`
- **내장 한글 글꼴 (전부 SIL OFL 1.1)**:
  - 고딕 일반: `NotoSansKR.ttf` (+ UI용 `NotoSansKR-{Regular,Bold}.woff2`)
  - 고딕 굵게: `IBMPlexSansKR-Bold.ttf`
  - 명조: `NanumMyeongjo-Regular.ttf`
  - 고정폭: `NanumGothicCoding-Regular.ttf`

## 라이선스

PDF 엔진인 MuPDF가 AGPL-3.0-or-later라서 이 앱 전체도 같은 라이선스를 따릅니다. 설치 파일을 나눠 줄 때는 그 버전의 소스도 받을 수 있어야 합니다. 함께 넣은 글꼴과 글자 인식 자료는 [THIRD-PARTY.md](../THIRD-PARTY.md)에 있습니다.

## 주요 기능

1. **pdf24식 인라인 글자 상자 · 1행 서식바 · 부분 서식**
   - `글자` 도구로 페이지 클릭 시 팝업 없이 그 자리에 바로 편집 가능한 글자 상자를 생성합니다.
   - 아무것도 선택되지 않은 상태에서 바로 글자 키를 입력하면 현재 보이는 화면 가운데에 상자가 열리며 즉시 입력됩니다.
   - 글자 없이 포커스가 빠지면 빈 상자가 자동으로 삭제됩니다.
   - 글자가 들어가면 상자 바로 위에 1행 서식바(폰트 · 크기 · 굵게 `⌘B` · 기울임 `⌘I` · 밑줄 `⌘U` · 취소선 `⌘⇧X` · 색 · 좌/중/우 정렬)가 나타납니다.
   - 드래그로 선택한 일부 구간에만 부분 서식을 적용할 수 있으며, 저장 시 PDF에도 굵은 글꼴·기울임 변환·밑줄/취소선 선·색상이 구간 그대로 기록됩니다.
2. **클립보드 그림 붙여넣기 (`⌘V`) 및 도형·펜·형광펜**
   - 스크린샷 등 클립보드 이미지를 `⌘V`로 현재 페이지에 바로 삽입하고 끌어서 이동할 수 있습니다(글자 상자 편집 중에는 일반 텍스트 붙여넣기 유지).
   - 사각형(Square), 선(Line), 화살표(Line + ClosedArrow), 그림(PNG/JPG Stamp), 펜(Ink), 형광펜(Highlight, 글자 위 드래그 자동 스냅), 선택·이동·삭제·`⌘Z`/`⌘⇧Z` 실행 취소/다시 실행.
3. **페이지 정리 (왼쪽 썸네일)**
   - 썸네일 드래그 순서 변경, 우클릭 메뉴(90° 회전 · 빼기 · 뒤에 빈 페이지 넣기 · 다른 PDF 합치기), 체크박스 선택 페이지 새 파일로 분리(나누기).
4. **오프라인 자동 OCR (스캔·그림 페이지)**
   - 글자가 없는 스캔 페이지를 감지하면 macOS 내장 Vision(`ko-KR`, `en-US`)으로 오프라인 글자 인식을 자동 실행합니다.
   - 인식 결과는 보이지 않는 검색·선택 텍스트 층(`3 Tr`)으로 PDF에 심어져 검색·선택·'글자 고치기'가 바로 가능해지며, 원하면 '편집 상자로 변환'도 할 수 있습니다.
5. **원래 글자 고치기 및 한계 4가지**
   - 클릭한 줄의 `stext`를 읽어 원래 글자만 제거(그림·선 유지)한 뒤 같은 자리·크기·색으로 Noto Sans KR을 삽입합니다(길면 자동 축소, 그래도 넘치면 경고).
   - **한계 4가지** (첫 사용 시 + 도움말에 안내):
     1. 고친 부분 글꼴이 원래와 다를 수 있음(내장 Noto Sans KR).
     2. 줄 단위 편집이며, 문단 자동 재배치 없음.
     3. 스캔(글자 없는 그림) PDF는 직접 고치기 불가 → 오프라인 OCR 또는 '글자 추가' 도구 안내.
     4. 윤곽선으로 바뀐 글자 불가. 암호 걸린 PDF는 암호를 넣어야 열림.

## 오프라인 OCR 엔진 비교

| 엔진 | 라이선스 | 추가 번들 크기 | 한국어 품질 | 오프라인 / 채택 판단 |
| --- | --- | --- | --- | --- |
| **macOS Vision (`VNRecognizeTextRequest`)** | macOS 시스템 내장 프레임워크 | **~0.09 MB** (네이티브 Swift 헬퍼만; 언어 모델 OS 내장) | **매우 높음** (`ko-KR`+`en-US` 혼용·문맥 보정·Neural Engine 가속) | **채택.** 외부 모델 다운로드·추가 용량 없이 완전 오프라인 동작 |
| Tesseract / `tesseract.js` (`kor.traineddata`) | Apache-2.0 | ~15–25 MB (WASM + `kor`/`eng` 학습 데이터 동봉 필요) | 보통 (인쇄체 양호, 작은 글씨·한영 혼용·배경 노이즈에 약함) | **윈도우에서 채택.** 학습 데이터를 앱에 넣어 오프라인으로 동작 |
| PaddleOCR (PP-OCRv4 Korean) | Apache-2.0 | ~50–120 MB+ (추론 런타임 + 검출/인식/방향 모델) | 높음 (한글·표·기울어진 문서 강점) | 보류. 맥 전용 경량 앱 목표 대비 번들 크기·메모리 부담 큼 |

## 오프라인 보장 (인터넷 전송 0)

- Tauri CSP: `default-src 'self'` (+ WASM/blob/data 최소 권한만 허용).
- `tauri-plugin-http`·`reqwest` 등 네트워크 크레이트 및 외부 URL 호출 0건.
- 원본 PDF 경로 덮어쓰기 프론트엔드 + Rust(`write_pdf_safe`) 이중 차단, 기본 파일명 `<원본>-편집.pdf`.

## 개발 · 시험 · 빌드

```bash
npm install
npm run typecheck
npm test
npm run build
# Rust 빌드 전 memory_pressure 25% 이상 확인 필요 (빌드 + ad-hoc 재서명 + codesign 검증 포함)
npm run build:app
# 이미 빌드된 번들 서명 검증만 실행
npm run verify:codesign
```

## 릴리스

1. `package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`의 버전을 맞춥니다.
2. `git tag v1.0.0 && git push origin v1.0.0`
3. `.github/workflows/release.yml`이 맥과 윈도우에서 시험·빌드한 뒤 릴리스를 만들고 설치 파일 두 개를 붙입니다. 하나라도 실패하면 릴리스를 만들지 않습니다.

맥용 dmg만 직접 만들려면 `npm run package:mac`.
