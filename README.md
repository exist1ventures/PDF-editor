# PDF 편집

맥과 윈도우에서 쓰는 PDF 편집 앱입니다. 인터넷 없이 동작하고, 연 파일을 어디로도 보내지 않습니다.

## 내려받기

| | 파일 | 필요한 환경 |
| --- | --- | --- |
| **맥** | [PDF-Editor-macOS-arm64.dmg](../../releases/latest/download/PDF-Editor-macOS-arm64.dmg) | macOS 13 이상, 애플 실리콘(M1 이후) |
| **윈도우** | [PDF-Editor-Windows-x64-setup.exe](../../releases/latest/download/PDF-Editor-Windows-x64-setup.exe) | 윈도우 10·11, 64비트 |

지난 버전은 [릴리스 목록](../../releases)에 있습니다.

### 맥에 설치하기

1. 받은 dmg를 열고 `PDF 편집`을 `Applications` 폴더로 끌어 놓습니다.
2. 앱을 한 번 엽니다. 확인할 수 없는 앱이라는 경고가 뜨면 닫습니다.
3. 시스템 설정 → 개인정보 보호 및 보안에서 아래로 내려 `그래도 열기`를 누릅니다. 이 단추는 앱을 열어 본 뒤 한 시간쯤만 보입니다.

### 윈도우에 설치하기

1. 받은 exe를 실행합니다.
2. 파란 경고 창이 뜨면 `추가 정보` → `실행`을 누릅니다.
3. 설치가 끝나면 시작 메뉴에서 `PDF 편집`을 엽니다.

경고가 뜨는 이유는 유료 개발자 인증서로 서명하지 않았기 때문입니다. 이 저장소에서 받은 파일일 때만 진행하세요.

![PDF 편집 화면](docs/screenshot.png)

## 할 수 있는 일

- 빈 곳에 글자를 넣고 글꼴, 크기, 색, 정렬을 바꿉니다.
- 원래 있던 글자를 줄 단위로 고칩니다.
- 그림, 도형, 화살표, 펜, 형광펜을 넣습니다. 그림은 붙여넣기와 자르기도 됩니다.
- 페이지 순서를 바꾸고, 돌리고, 빼고, 다른 PDF와 합치거나 나눕니다.
- 스캔한 페이지의 한국어와 영어를 인식해 검색하고 선택할 수 있게 만듭니다.
- 문서에서 글자를 찾고, 골라서 복사하고, 밑줄·취소선·메모를 답니다.
- 양식 칸을 채우고 서명을 넣습니다.
- 가리기로 글자와 그림을 덮는 데 그치지 않고 파일에서 지웁니다.
- 쪽 번호와 워터마크를 넣습니다.
- 암호를 걸거나 용량을 줄여 저장합니다.
- 그림을 PDF로 만들고, 쪽을 그림으로 저장합니다.
- 인쇄하고, 목차와 링크로 이동합니다.

저장하면 `원래이름-편집.pdf`가 새로 생기고 원본은 덮어쓰지 않습니다.

## 안 되는 것

- 고친 글자의 글꼴이 원래와 다를 수 있습니다.
- 줄을 고쳐도 문단이 자동으로 다시 정렬되지 않습니다.
- 글자가 윤곽선으로 바뀐 PDF의 글자는 고칠 수 없습니다.
- 암호가 걸린 PDF는 암호를 넣어야 열립니다. 그냥 저장하면 새 파일에는 암호가 없습니다.
- 가리기는 칸에 닿은 도형과 선도 통째로 지웁니다. 보내기 전에 저장한 파일을 한 번 열어 보세요.
- 윈도우의 글자 인식은 맥보다 작은 글씨에 약합니다.

## 라이선스

[AGPL-3.0-or-later](LICENSE). PDF 엔진으로 쓴 MuPDF의 라이선스를 따릅니다. 글꼴과 다른 오픈소스는 [THIRD-PARTY.md](THIRD-PARTY.md)에, 직접 빌드하는 방법은 [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)에 있습니다.

---

## English

An offline PDF editor for macOS and Windows. It never uploads your files. The interface is in Korean.

Download: [macOS (Apple silicon)](../../releases/latest/download/PDF-Editor-macOS-arm64.dmg) or [Windows (64-bit)](../../releases/latest/download/PDF-Editor-Windows-x64-setup.exe).

The installers are not signed with a paid certificate, so both systems warn you the first time. On macOS, open the app once, then go to System Settings → Privacy & Security and click Open Anyway. On Windows, click More info → Run anyway.

You can add and edit text, insert images and shapes, draw, reorder, merge and split pages, and run Korean and English OCR on scans. You can also search, mark up, fill in forms, sign, redact, add page numbers and watermarks, set a password, shrink files, convert images to and from PDF, and print. The original file is never overwritten.

Licensed under [AGPL-3.0-or-later](LICENSE), as required by MuPDF. See [THIRD-PARTY.md](THIRD-PARTY.md).
