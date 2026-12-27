#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod macos_drop;
mod quit_guard;

use serde::{Deserialize, Serialize};
use std::ffi::OsStr;
use std::fs;
#[cfg(target_os = "macos")]
use std::io::Write;
use std::path::{Path, PathBuf};
#[cfg(target_os = "macos")]
use std::process::{Command, Stdio};
use std::sync::Mutex;
use tauri::ipc::Response;
#[cfg(target_os = "macos")]
use tauri::Emitter;
use tauri::Manager;

#[derive(Default)]
struct PendingOpenPdf(Mutex<(bool, Option<String>)>);

impl PendingOpenPdf {
    /// Returns true if frontend is already listening (caller should emit directly).
    /// Otherwise stores the path until frontend calls `take_pending_open_pdf`.
    fn queue_or_should_emit(&self, path: String) -> bool {
        if let Ok(mut state) = self.0.lock() {
            if state.0 {
                return true;
            }
            state.1 = Some(path);
        }
        false
    }

    fn take_and_mark_ready(&self) -> Option<String> {
        if let Ok(mut state) = self.0.lock() {
            state.0 = true;
            return state.1.take();
        }
        None
    }
}

fn extract_pdf_path_from_args<I, S>(args: I) -> Option<String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    for arg in args.into_iter().skip(1) {
        let os = arg.as_ref();
        if let Some(s) = os.to_str() {
            if s.starts_with('-') {
                continue;
            }
        }
        let path = Path::new(os);
        let is_pdf = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("pdf"))
            .unwrap_or(false);
        if is_pdf && path.is_file() {
            return Some(path.to_string_lossy().into_owned());
        }
    }
    None
}

#[cfg(any(not(target_os = "macos"), test))]
fn unsupported_vision_ocr_error() -> String {
    "Vision OCR은 macOS 전용입니다. Windows에서는 내장 오프라인 OCR을 사용해 주세요.".into()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct OcrLine {
    text: String,
    bbox: [f64; 4],
    confidence: f64,
}

fn normalize_for_compare(path: &Path) -> PathBuf {
    if let Ok(canon) = fs::canonicalize(path) {
        return canon;
    }
    if let (Some(parent), Some(name)) = (path.parent(), path.file_name()) {
        if let Ok(canon_parent) = fs::canonicalize(parent) {
            return canon_parent.join(name);
        }
    }
    path.to_path_buf()
}

fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    let mut table = [255u8; 256];
    for (i, &b) in b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
        .iter()
        .enumerate()
    {
        table[b as usize] = i as u8;
    }

    let clean: Vec<u8> = input
        .bytes()
        .filter(|b| !b.is_ascii_whitespace())
        .collect();
    if clean.len() % 4 != 0 {
        return Err("잘못된 인코딩 데이터입니다.".into());
    }

    let mut out = Vec::with_capacity((clean.len() / 4) * 3);
    for chunk in clean.chunks_exact(4) {
        let mut vals = [0u8; 4];
        let mut pad = 0;
        for (i, &ch) in chunk.iter().enumerate() {
            if ch == b'=' {
                pad += 1;
                vals[i] = 0;
            } else {
                let v = table[ch as usize];
                if v == 255 {
                    return Err("인코딩 문자열에 허용되지 않은 문자가 있습니다.".into());
                }
                vals[i] = v;
            }
        }
        out.push((vals[0] << 2) | (vals[1] >> 4));
        if pad < 2 {
            out.push((vals[1] << 4) | (vals[2] >> 2));
        }
        if pad < 1 {
            out.push((vals[2] << 6) | vals[3]);
        }
    }
    Ok(out)
}

fn write_pdf_bytes_atomic(
    target_path: &str,
    source_path: Option<&str>,
    source_name: Option<&str>,
    bytes: &[u8],
) -> Result<String, String> {
    if bytes.is_empty() {
        return Err("저장할 PDF 데이터가 비어 있습니다.".into());
    }
    let target = PathBuf::from(target_path);
    let src_trimmed = source_path.map(str::trim).filter(|s| !s.is_empty());
    if let Some(src) = src_trimmed {
        let norm_target = normalize_for_compare(&target);
        let norm_src = normalize_for_compare(Path::new(src));
        if norm_target == norm_src {
            return Err(
                "원본 PDF 파일에는 덮어쓸 수 없습니다. 다른 이름으로 저장해 주세요.".into(),
            );
        }
    } else if let Some(name) = source_name.map(str::trim).filter(|s| !s.is_empty()) {
        let target_base = target.file_name().and_then(|n| n.to_str());
        let src_base = Path::new(name).file_name().and_then(|n| n.to_str());
        if let (Some(tb), Some(sb)) = (target_base, src_base) {
            if tb.to_lowercase() == sb.to_lowercase() {
                return Err(format!(
                    "원본 PDF 위치를 알 수 없어 같은 이름({sb})으로 덮어쓸 수 없습니다. 다른 이름으로 저장해 주세요."
                ));
            }
        }
    }

    let parent = target
        .parent()
        .ok_or_else(|| "저장할 폴더 경로가 올바르지 않습니다.".to_string())?;
    if !parent.exists() {
        return Err("저장할 폴더가 존재하지 않습니다.".into());
    }

    let file_name = target
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "파일 이름이 올바르지 않습니다.".to_string())?;
    let tmp_path = parent.join(format!(".{file_name}.pdfeditor.tmp.{}", std::process::id()));

    fs::write(&tmp_path, bytes).map_err(|e| format!("임시 파일 쓰기 실패: {e}"))?;
    if let Err(e) = fs::rename(&tmp_path, &target) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("파일 저장 실패: {e}"));
    }

    Ok(target.to_string_lossy().into_owned())
}

#[cfg(target_os = "macos")]
fn resolve_ocr_helper(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    if let Ok(res_dir) = app.path().resource_dir() {
        let bundled = res_dir.join("resources").join("vision-ocr");
        if bundled.is_file() {
            return Ok(bundled);
        }
        let flat = res_dir.join("vision-ocr");
        if flat.is_file() {
            return Ok(flat);
        }
    }
    let dev_bin = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("resources")
        .join("vision-ocr");
    if dev_bin.is_file() {
        return Ok(dev_bin);
    }
    Err("오프라인 Vision OCR 도우미를 찾지 못했습니다.".into())
}

#[cfg(target_os = "macos")]
fn run_vision_helper_bytes(helper_path: &Path, png_bytes: &[u8]) -> Result<Vec<OcrLine>, String> {
    if png_bytes.is_empty() {
        return Err("OCR 입력 이미지가 비어 있습니다.".into());
    }
    let mut child = Command::new(helper_path)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Vision OCR 실행 실패: {e}"))?;

    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(png_bytes)
            .map_err(|e| format!("Vision OCR 입력 전달 실패: {e}"))?;
    }

    let output = child
        .wait_with_output()
        .map_err(|e| format!("Vision OCR 대기 실패: {e}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("Vision OCR 오류: {}", stderr.trim()));
    }

    serde_json::from_slice::<Vec<OcrLine>>(&output.stdout)
        .map_err(|e| format!("Vision OCR 결과 파싱 실패: {e}"))
}

#[tauri::command]
fn read_binary_file(path: String) -> Result<Response, String> {
    let p = PathBuf::from(&path);
    if !p.is_file() {
        return Err(format!("파일을 찾을 수 없습니다: {path}"));
    }
    let bytes = fs::read(&p).map_err(|e| format!("파일을 읽지 못했습니다: {e}"))?;
    Ok(Response::new(bytes))
}

#[tauri::command]
fn write_pdf_safe(
    target_path: String,
    source_path: Option<String>,
    source_name: Option<String>,
    bytes_base64: String,
) -> Result<String, String> {
    let bytes = decode_base64(&bytes_base64)?;
    write_pdf_bytes_atomic(
        &target_path,
        source_path.as_deref(),
        source_name.as_deref(),
        &bytes,
    )
}

#[tauri::command]
fn take_pending_open_pdf(state: tauri::State<'_, PendingOpenPdf>) -> Option<String> {
    state.take_and_mark_ready()
}

#[tauri::command]
fn run_vision_ocr(
    app: tauri::AppHandle,
    image_png_base64: String,
) -> Result<Vec<OcrLine>, String> {
    #[cfg(target_os = "macos")]
    {
        let png_bytes = decode_base64(&image_png_base64)?;
        let helper = resolve_ocr_helper(&app)?;
        run_vision_helper_bytes(&helper, &png_bytes)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, image_png_base64);
        Err(unsupported_vision_ocr_error())
    }
}

#[tauri::command]
fn read_dropped_file(path: String) -> Result<macos_drop::DroppedFilePayload, String> {
    macos_drop::read_authorized_dropped_file(&path)
}

#[tauri::command]
fn convert_image_bytes_to_png(
    bytes_base64: String,
    extension: String,
) -> Result<String, String> {
    let raw = decode_base64(&bytes_base64)?;
    let png = macos_drop::convert_bytes_to_png_macos(&raw, &extension)?;
    Ok(macos_drop::encode_base64(&png))
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(PendingOpenPdf::default())
        .setup(|app| {
            if let Some(pdf_path) = extract_pdf_path_from_args(std::env::args_os()) {
                let _ = app.state::<PendingOpenPdf>().queue_or_should_emit(pdf_path);
            }
            #[cfg(target_os = "macos")]
            if !quit_guard::native::install(app.handle().clone()) {
                eprintln!("unsaved-work guard for quit could not be installed");
            }
            #[cfg(target_os = "macos")]
            if let Some(window) = app.get_webview_window("main") {
                let handle = app.handle().clone();
                let _ = window.with_webview(move |wv| {
                    macos_drop::native::install_on_webview(handle, wv.inner());
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            read_binary_file,
            read_dropped_file,
            convert_image_bytes_to_png,
            write_pdf_safe,
            take_pending_open_pdf,
            run_vision_ocr,
            quit_guard::set_unsaved
        ])
        .build(tauri::generate_context!())
        .expect("failed to build PDF 편집 Tauri application");

    app.run(|app_handle, event| {
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Opened { urls } = event {
            for url in urls {
                if let Ok(path) = url.to_file_path() {
                    if path
                        .extension()
                        .and_then(|e| e.to_str())
                        .map(|e| e.eq_ignore_ascii_case("pdf"))
                        .unwrap_or(false)
                    {
                        let path_str = path.to_string_lossy().into_owned();
                        if app_handle
                            .state::<PendingOpenPdf>()
                            .queue_or_should_emit(path_str.clone())
                        {
                            let _ = app_handle.emit("open-pdf-path", path_str);
                        }
                        break;
                    }
                }
            }
        }
        #[cfg(not(target_os = "macos"))]
        let _ = (app_handle, event);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_base64_cleanly() {
        assert_eq!(decode_base64("JVBERi0xLjc=").unwrap(), b"%PDF-1.7");
        assert!(decode_base64("!!!").is_err());
    }

    #[test]
    fn refuses_overwriting_original_pdf() {
        let dir = std::env::temp_dir().join(format!("pdf-editor-rust-test-{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        let orig = dir.join("sample.pdf");
        fs::write(&orig, b"%PDF-1.7 original").unwrap();

        let err = write_pdf_bytes_atomic(
            orig.to_str().unwrap(),
            Some(orig.to_str().unwrap()),
            None,
            b"%PDF-1.7 edited",
        )
        .unwrap_err();
        assert!(err.contains("원본 PDF"));
        assert_eq!(fs::read(&orig).unwrap(), b"%PDF-1.7 original");

        let copy = dir.join("sample-편집.pdf");
        let saved = write_pdf_bytes_atomic(
            copy.to_str().unwrap(),
            Some(orig.to_str().unwrap()),
            None,
            b"%PDF-1.7 edited",
        )
        .unwrap();
        assert!(saved.ends_with("sample-편집.pdf"));
        assert_eq!(fs::read(&copy).unwrap(), b"%PDF-1.7 edited");
        assert_eq!(fs::read(&orig).unwrap(), b"%PDF-1.7 original");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn refuses_same_basename_when_original_path_is_unknown() {
        let dir =
            std::env::temp_dir().join(format!("pdf-editor-rust-unknown-{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        let same_name = dir.join("계약서.PDF");
        let err = write_pdf_bytes_atomic(
            same_name.to_str().unwrap(),
            None,
            Some("계약서.pdf"),
            b"%PDF-1.7 edited",
        )
        .unwrap_err();
        assert!(err.contains("원본 PDF"));
        assert!(!same_name.exists());

        let edited = dir.join("계약서-편집.pdf");
        let saved = write_pdf_bytes_atomic(
            edited.to_str().unwrap(),
            None,
            Some("계약서.pdf"),
            b"%PDF-1.7 edited",
        )
        .unwrap();
        assert!(saved.ends_with("계약서-편집.pdf"));
        assert_eq!(fs::read(&edited).unwrap(), b"%PDF-1.7 edited");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn extracts_existing_pdf_from_os_args_and_queues_until_frontend_ready() {
        let dir = std::env::temp_dir().join(format!("pdf-editor-rust-args-{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        let pdf_path = dir.join("한글 문서.pdf");
        let txt_path = dir.join("notes.txt");
        fs::write(&pdf_path, b"%PDF-1.7").unwrap();
        fs::write(&txt_path, b"hello").unwrap();

        let args = vec![
            std::ffi::OsString::from("C:\\Program Files\\PDF 편집\\pdf-editor.exe"),
            std::ffi::OsString::from("--flag"),
            txt_path.as_os_str().to_os_string(),
            pdf_path.as_os_str().to_os_string(),
        ];
        let found = extract_pdf_path_from_args(args);
        assert_eq!(found.as_deref(), Some(pdf_path.to_str().unwrap()));

        let state = PendingOpenPdf::default();
        assert!(!state.queue_or_should_emit(pdf_path.to_string_lossy().into_owned()));
        assert_eq!(
            state.take_and_mark_ready().as_deref(),
            Some(pdf_path.to_str().unwrap())
        );
        assert_eq!(state.take_and_mark_ready(), None);
        assert!(state.queue_or_should_emit(pdf_path.to_string_lossy().into_owned()));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn non_macos_error_messages_are_clear_korean() {
        let ocr_msg = unsupported_vision_ocr_error();
        assert!(ocr_msg.contains("macOS"));
        let img_msg = macos_drop::unsupported_image_conversion_error();
        assert!(img_msg.contains("PNG"));
        assert!(img_msg.contains("JPG"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn vision_helper_binary_exists_after_build() {
        let dev_bin = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("vision-ocr");
        assert!(dev_bin.is_file(), "vision-ocr helper should be compiled by build.rs");
    }
}
