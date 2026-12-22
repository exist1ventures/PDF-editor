#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::fs;
use std::path::{Path, PathBuf};
use tauri::ipc::Response;
use tauri::Emitter;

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
    bytes: Vec<u8>,
) -> Result<String, String> {
    if bytes.is_empty() {
        return Err("저장할 PDF 데이터가 비어 있습니다.".into());
    }
    let target = PathBuf::from(&target_path);
    if let Some(src) = source_path {
        let src_trimmed = src.trim();
        if !src_trimmed.is_empty() {
            let norm_target = normalize_for_compare(&target);
            let norm_src = normalize_for_compare(Path::new(src_trimmed));
            if norm_target == norm_src {
                return Err(
                    "원본 PDF 파일에는 덮어쓸 수 없습니다. 다른 이름으로 저장해 주세요.".into(),
                );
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

    fs::write(&tmp_path, &bytes).map_err(|e| format!("임시 파일 쓰기 실패: {e}"))?;
    if let Err(e) = fs::rename(&tmp_path, &target) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("파일 저장 실패: {e}"));
    }

    Ok(target.to_string_lossy().into_owned())
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![read_binary_file, write_pdf_safe])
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
                        let _ = app_handle.emit(
                            "open-pdf-path",
                            path.to_string_lossy().into_owned(),
                        );
                        break;
                    }
                }
            }
        }
        #[cfg(not(target_os = "macos"))]
        let _ = (app_handle, event);
    });
}
