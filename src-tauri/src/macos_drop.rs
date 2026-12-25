use serde::Serialize;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
#[cfg(target_os = "macos")]
use std::process::Command;
#[cfg(target_os = "macos")]
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

pub const MAX_DROPPED_FILE_BYTES: u64 = 50 * 1024 * 1024; // 50 MiB

#[cfg(target_os = "macos")]
static TEMP_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DroppedFileKind {
    DirectImage, // png, jpg, jpeg
    ConvertImage, // heic, heif, tiff, tif, webp, gif, bmp -> PNG via macOS sips
    Pdf,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DroppedFilePayload {
    pub kind: String, // "image" | "pdf"
    pub mime: String,
    pub file_name: String,
    pub bytes_base64: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeDragStateEvent {
    pub phase: String, // "over" | "leave"
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeDropEvent {
    pub kind: String, // "files" | "image-bytes" | "url-only" | "error"
    pub paths: Vec<String>,
    pub bytes_base64: Option<String>,
    pub file_name: Option<String>,
    pub url: Option<String>,
    pub message: Option<String>,
    pub x: f64,
    pub y: f64,
}

#[derive(Default)]
pub struct AllowedDropRegistry {
    /// Canonical path -> cleanup_after_read (true for fulfilled NSFilePromise temp files)
    entries: Mutex<HashMap<PathBuf, bool>>,
}

static DROP_REGISTRY: OnceLock<AllowedDropRegistry> = OnceLock::new();

pub fn drop_registry() -> &'static AllowedDropRegistry {
    DROP_REGISTRY.get_or_init(AllowedDropRegistry::default)
}

impl AllowedDropRegistry {
    pub fn allow(&self, path: &Path, cleanup_after_read: bool) -> PathBuf {
        let canon = canonical_best_effort(path);
        if let Ok(mut guard) = self.entries.lock() {
            guard.insert(canon.clone(), cleanup_after_read);
        }
        canon
    }

    pub fn take_if_allowed(&self, path: &Path) -> Option<(PathBuf, bool)> {
        let canon = canonical_best_effort(path);
        let mut guard = self.entries.lock().ok()?;
        let cleanup = guard.remove(&canon)?;
        Some((canon, cleanup))
    }
}

fn canonical_best_effort(path: &Path) -> PathBuf {
    fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

pub fn encode_base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(((bytes.len() + 2) / 3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((n >> 6) & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(n & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

pub fn classify_extension(ext: &str) -> Result<DroppedFileKind, String> {
    let lower = ext.trim().trim_start_matches('.').to_ascii_lowercase();
    match lower.as_str() {
        "png" | "jpg" | "jpeg" => Ok(DroppedFileKind::DirectImage),
        "heic" | "heif" | "tiff" | "tif" | "webp" | "gif" | "bmp" => {
            Ok(DroppedFileKind::ConvertImage)
        }
        "pdf" => Ok(DroppedFileKind::Pdf),
        _ => Err(format!(
            "지원하지 않는 파일 형식입니다(.{}). PNG, JPG, HEIC, PDF 파일만 끌어다 놓을 수 있습니다.",
            if lower.is_empty() { "확장자 없음" } else { &lower }
        )),
    }
}

#[cfg(any(not(target_os = "macos"), test))]
pub fn unsupported_image_conversion_error() -> String {
    "이 운영체제에서는 HEIC 등 특수 이미지 자동 변환을 지원하지 않습니다. PNG 또는 JPG로 변환한 뒤 넣어 주세요.".into()
}

#[cfg(target_os = "macos")]
pub fn convert_file_to_png_macos(src_path: &Path) -> Result<Vec<u8>, String> {
    let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp_out = std::env::temp_dir().join(format!(
        "pdf-editor-sips-{}-{seq}.png",
        std::process::id()
    ));

    let output = Command::new("/usr/bin/sips")
        .args(["-s", "format", "png"])
        .arg(src_path)
        .arg("--out")
        .arg(&tmp_out)
        .output()
        .map_err(|e| format!("macOS 이미지 변환(sips) 실행 실패: {e}"))?;

    if !output.status.success() {
        let _ = fs::remove_file(&tmp_out);
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("이미지를 PNG로 변환하지 못했습니다: {}", stderr.trim()));
    }

    let png_bytes = fs::read(&tmp_out)
        .map_err(|e| format!("변환된 PNG를 읽지 못했습니다: {e}"))?;
    let _ = fs::remove_file(&tmp_out);

    if png_bytes.len() < 8 || &png_bytes[0..8] != b"\x89PNG\r\n\x1a\n" {
        return Err("변환된 이미지가 올바른 PNG 형식이 아닙니다.".into());
    }
    Ok(png_bytes)
}

#[cfg(not(target_os = "macos"))]
pub fn convert_file_to_png_macos(_src_path: &Path) -> Result<Vec<u8>, String> {
    Err(unsupported_image_conversion_error())
}

pub fn convert_bytes_to_png_macos(raw: &[u8], ext: &str) -> Result<Vec<u8>, String> {
    if raw.is_empty() {
        return Err("이미지 데이터가 비어 있습니다.".into());
    }
    if raw.len() as u64 > MAX_DROPPED_FILE_BYTES {
        return Err("50MB를 넘는 이미지는 넣을 수 없습니다.".into());
    }
    let clean_ext: String = ext
        .trim()
        .trim_start_matches('.')
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect::<String>()
        .to_ascii_lowercase();
    let kind = classify_extension(&clean_ext)?;
    if kind == DroppedFileKind::Pdf {
        return Err("PDF는 이미지 변환 대상이 아닙니다.".into());
    }
    if kind == DroppedFileKind::DirectImage {
        return Ok(raw.to_vec());
    }

    #[cfg(not(target_os = "macos"))]
    {
        Err(unsupported_image_conversion_error())
    }

    #[cfg(target_os = "macos")]
    {
        let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let tmp_in = std::env::temp_dir().join(format!(
            "pdf-editor-in-{}-{seq}.{clean_ext}",
            std::process::id()
        ));
        fs::write(&tmp_in, raw).map_err(|e| format!("임시 이미지 기록 실패: {e}"))?;
        let res = convert_file_to_png_macos(&tmp_in);
        let _ = fs::remove_file(&tmp_in);
        res
    }
}

pub fn read_validated_dropped_path(path: &Path) -> Result<DroppedFilePayload, String> {
    if !path.is_file() {
        return Err(format!("파일을 찾을 수 없습니다: {}", path.display()));
    }
    let meta = fs::metadata(path).map_err(|e| format!("파일 정보를 읽지 못했습니다: {e}"))?;
    if meta.len() == 0 {
        return Err("빈 파일은 끌어다 놓을 수 없습니다.".into());
    }
    if meta.len() > MAX_DROPPED_FILE_BYTES {
        return Err(format!(
            "50MB를 넘는 파일은 끌어다 놓을 수 없습니다({:.1}MB).",
            meta.len() as f64 / (1024.0 * 1024.0)
        ));
    }

    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("");
    let kind = classify_extension(ext)?;
    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("dropped-file")
        .to_string();

    match kind {
        DroppedFileKind::DirectImage => {
            let bytes = fs::read(path).map_err(|e| format!("이미지 읽기 실패: {e}"))?;
            let lower = ext.to_ascii_lowercase();
            let mime = if lower == "png" {
                "image/png"
            } else {
                "image/jpeg"
            };
            Ok(DroppedFilePayload {
                kind: "image".into(),
                mime: mime.into(),
                file_name,
                bytes_base64: encode_base64(&bytes),
            })
        }
        DroppedFileKind::ConvertImage => {
            let png_bytes = convert_file_to_png_macos(path)?;
            Ok(DroppedFilePayload {
                kind: "image".into(),
                mime: "image/png".into(),
                file_name,
                bytes_base64: encode_base64(&png_bytes),
            })
        }
        DroppedFileKind::Pdf => {
            let bytes = fs::read(path).map_err(|e| format!("PDF 읽기 실패: {e}"))?;
            Ok(DroppedFilePayload {
                kind: "pdf".into(),
                mime: "application/pdf".into(),
                file_name,
                bytes_base64: encode_base64(&bytes),
            })
        }
    }
}

pub fn read_authorized_dropped_file(raw_path: &str) -> Result<DroppedFilePayload, String> {
    let p = PathBuf::from(raw_path);
    let (canon, cleanup_after_read) = drop_registry()
        .take_if_allowed(&p)
        .ok_or_else(|| "드롭으로 전달되지 않은 경로는 읽을 수 없습니다.".to_string())?;
    let result = read_validated_dropped_path(&canon);
    if cleanup_after_read {
        let _ = fs::remove_file(&canon);
    }
    result
}

#[cfg(target_os = "macos")]
pub mod native {
    use super::*;
    use block2::RcBlock;
    use objc2::ffi::{method_getImplementation, method_setImplementation};
    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, Bool, Imp, ProtocolObject, Sel};
    use objc2::{sel, ClassType};
    use objc2_app_kit::{
        NSDragOperation, NSDraggingInfo, NSFilePromiseReceiver, NSPasteboard,
        NSPasteboardTypeFileURL, NSPasteboardTypePDF, NSPasteboardTypePNG, NSPasteboardTypeString,
        NSPasteboardTypeTIFF, NSPasteboardTypeURL, NSView,
    };
    use objc2_foundation::{
        NSArray, NSDictionary, NSError, NSMutableArray, NSOperationQueue, NSPoint, NSRect, NSString,
        NSURL,
    };
    use std::ffi::{c_void, CStr};
    use std::ptr::NonNull;
    use std::sync::atomic::AtomicPtr;
    use tauri::Emitter;

    static APP_HANDLE: OnceLock<tauri::AppHandle> = OnceLock::new();
    static ORIG_ENTERED: AtomicPtr<c_void> = AtomicPtr::new(std::ptr::null_mut());
    static ORIG_UPDATED: AtomicPtr<c_void> = AtomicPtr::new(std::ptr::null_mut());
    static ORIG_EXITED: AtomicPtr<c_void> = AtomicPtr::new(std::ptr::null_mut());
    static ORIG_PERFORM: AtomicPtr<c_void> = AtomicPtr::new(std::ptr::null_mut());

    fn emit_drag_state(phase: &str, x: f64, y: f64) {
        if let Some(app) = APP_HANDLE.get() {
            let _ = app.emit(
                "native-drag-state",
                NativeDragStateEvent {
                    phase: phase.to_string(),
                    x,
                    y,
                },
            );
        }
    }

    fn emit_drop(payload: NativeDropEvent) {
        if let Some(app) = APP_HANDLE.get() {
            let _ = app.emit("native-drop-payload", payload);
        }
    }

    unsafe fn drag_point_in_view(
        view: &NSView,
        drag_info: &ProtocolObject<dyn NSDraggingInfo>,
    ) -> (f64, f64) {
        let win_pt: NSPoint = drag_info.draggingLocation();
        let local: NSPoint = view.convertPoint_fromView(win_pt, None);
        let bounds: NSRect = view.bounds();
        let y = if view.isFlipped() {
            local.y
        } else {
            bounds.size.height - local.y
        };
        (local.x, y)
    }

    unsafe fn collect_local_file_paths(pb: &NSPasteboard) -> Vec<PathBuf> {
        let mut out = Vec::new();
        let url_classes = NSArray::from_slice(&[NSURL::class()]);
        if let Some(items) = pb.readObjectsForClasses_options(&url_classes, None) {
            for item in items.iter() {
                if let Some(url) = item.downcast_ref::<NSURL>() {
                    if !url.isFileURL() {
                        continue;
                    }
                    if let Some(path) = url.filePathURL().and_then(|u| u.path()) {
                        let s = CStr::from_ptr(path.UTF8String()).to_string_lossy();
                        out.push(PathBuf::from(s.into_owned()));
                    }
                }
            }
        }
        out
    }

    unsafe fn collect_file_promise_receivers(
        pb: &NSPasteboard,
    ) -> Vec<Retained<NSFilePromiseReceiver>> {
        let mut out = Vec::new();
        let classes = NSArray::from_slice(&[NSFilePromiseReceiver::class()]);
        if let Some(items) = pb.readObjectsForClasses_options(&classes, None) {
            for item in items.iter() {
                if let Ok(receiver) = item.downcast::<NSFilePromiseReceiver>() {
                    out.push(receiver);
                }
            }
        }
        out
    }

    pub unsafe fn extract_pasteboard_image(pb: &NSPasteboard) -> Option<(Vec<u8>, String)> {
        let png_type = NSPasteboardTypePNG;
        if let Some(data) = pb.dataForType(png_type) {
            let bytes = data.to_vec();
            if !bytes.is_empty() {
                return Some((bytes, "pasted-drop.png".into()));
            }
        }
        let jpeg_uti = NSString::from_str("public.jpeg");
        if let Some(data) = pb.dataForType(&jpeg_uti) {
            let bytes = data.to_vec();
            if !bytes.is_empty() {
                return Some((bytes, "pasted-drop.jpg".into()));
            }
        }
        let heic_uti = NSString::from_str("public.heic");
        if let Some(data) = pb.dataForType(&heic_uti) {
            let raw = data.to_vec();
            if let Ok(png) = convert_bytes_to_png_macos(&raw, "heic") {
                return Some((png, "pasted-drop.png".into()));
            }
        }
        let tiff_type = NSPasteboardTypeTIFF;
        if let Some(data) = pb.dataForType(tiff_type) {
            let raw = data.to_vec();
            if let Ok(png) = convert_bytes_to_png_macos(&raw, "tiff") {
                return Some((png, "pasted-drop.png".into()));
            }
        }
        None
    }

    unsafe fn extract_remote_url(pb: &NSPasteboard) -> Option<String> {
        if let Some(s) = pb.stringForType(NSPasteboardTypeURL) {
            let val = CStr::from_ptr(s.UTF8String()).to_string_lossy().into_owned();
            if val.starts_with("http://") || val.starts_with("https://") {
                return Some(val);
            }
        }
        if let Some(s) = pb.stringForType(NSPasteboardTypeString) {
            let val = CStr::from_ptr(s.UTF8String())
                .to_string_lossy()
                .trim()
                .to_string();
            if val.starts_with("http://") || val.starts_with("https://") {
                return Some(val);
            }
        }
        None
    }

    unsafe fn pasteboard_has_supported_external_payload(pb: &NSPasteboard) -> bool {
        if !collect_local_file_paths(pb).is_empty() {
            return true;
        }
        if !collect_file_promise_receivers(pb).is_empty() {
            return true;
        }
        if pb.dataForType(NSPasteboardTypePNG).is_some()
            || pb.dataForType(NSPasteboardTypeTIFF).is_some()
            || pb.dataForType(&NSString::from_str("public.jpeg")).is_some()
            || pb.dataForType(&NSString::from_str("public.heic")).is_some()
        {
            return true;
        }
        extract_remote_url(pb).is_some()
    }

    extern "C-unwind" fn hook_dragging_entered(
        this: *mut AnyObject,
        cmd: Sel,
        drag_info: *const ProtocolObject<dyn NSDraggingInfo>,
    ) -> NSDragOperation {
        unsafe {
            let info = &*drag_info;
            // Internal drag (e.g. ThumbnailSidebar HTML5 reorder) -> delegate to WKWebView
            if info.draggingSource().is_some() {
                let orig = ORIG_ENTERED.load(Ordering::Acquire);
                if !orig.is_null() {
                    let f: extern "C-unwind" fn(
                        *mut AnyObject,
                        Sel,
                        *const ProtocolObject<dyn NSDraggingInfo>,
                    ) -> NSDragOperation = std::mem::transmute(orig);
                    return f(this, cmd, drag_info);
                }
                return NSDragOperation::None;
            }

            let view = &*(this as *const NSView);
            let pb = info.draggingPasteboard();
            if pasteboard_has_supported_external_payload(&pb) {
                let (x, y) = drag_point_in_view(view, info);
                emit_drag_state("over", x, y);
                NSDragOperation::Copy
            } else {
                emit_drag_state("leave", 0.0, 0.0);
                NSDragOperation::None
            }
        }
    }

    extern "C-unwind" fn hook_dragging_updated(
        this: *mut AnyObject,
        cmd: Sel,
        drag_info: *const ProtocolObject<dyn NSDraggingInfo>,
    ) -> NSDragOperation {
        unsafe {
            let info = &*drag_info;
            if info.draggingSource().is_some() {
                let orig = ORIG_UPDATED.load(Ordering::Acquire);
                if !orig.is_null() {
                    let f: extern "C-unwind" fn(
                        *mut AnyObject,
                        Sel,
                        *const ProtocolObject<dyn NSDraggingInfo>,
                    ) -> NSDragOperation = std::mem::transmute(orig);
                    return f(this, cmd, drag_info);
                }
                return NSDragOperation::None;
            }

            let view = &*(this as *const NSView);
            let pb = info.draggingPasteboard();
            if pasteboard_has_supported_external_payload(&pb) {
                let (x, y) = drag_point_in_view(view, info);
                emit_drag_state("over", x, y);
                NSDragOperation::Copy
            } else {
                emit_drag_state("leave", 0.0, 0.0);
                NSDragOperation::None
            }
        }
    }

    extern "C-unwind" fn hook_dragging_exited(
        this: *mut AnyObject,
        cmd: Sel,
        drag_info: *const ProtocolObject<dyn NSDraggingInfo>,
    ) {
        unsafe {
            let info = &*drag_info;
            if info.draggingSource().is_some() {
                let orig = ORIG_EXITED.load(Ordering::Acquire);
                if !orig.is_null() {
                    let f: extern "C-unwind" fn(
                        *mut AnyObject,
                        Sel,
                        *const ProtocolObject<dyn NSDraggingInfo>,
                    ) = std::mem::transmute(orig);
                    f(this, cmd, drag_info);
                }
                return;
            }
            emit_drag_state("leave", 0.0, 0.0);
        }
    }

    extern "C-unwind" fn hook_perform_drag_operation(
        this: *mut AnyObject,
        cmd: Sel,
        drag_info: *const ProtocolObject<dyn NSDraggingInfo>,
    ) -> Bool {
        unsafe {
            let info = &*drag_info;
            if info.draggingSource().is_some() {
                let orig = ORIG_PERFORM.load(Ordering::Acquire);
                if !orig.is_null() {
                    let f: extern "C-unwind" fn(
                        *mut AnyObject,
                        Sel,
                        *const ProtocolObject<dyn NSDraggingInfo>,
                    ) -> Bool = std::mem::transmute(orig);
                    return f(this, cmd, drag_info);
                }
                return Bool::NO;
            }

            emit_drag_state("leave", 0.0, 0.0);
            let view = &*(this as *const NSView);
            let (x, y) = drag_point_in_view(view, info);
            let pb = info.draggingPasteboard();

            // 1. Direct local file URLs (Finder + temporary screenshot files)
            let local_paths = collect_local_file_paths(&pb);
            if !local_paths.is_empty() {
                let allowed: Vec<String> = local_paths
                    .iter()
                    .map(|p| {
                        let canon = drop_registry().allow(p, false);
                        canon.to_string_lossy().into_owned()
                    })
                    .collect();
                emit_drop(NativeDropEvent {
                    kind: "files".into(),
                    paths: allowed,
                    bytes_base64: None,
                    file_name: None,
                    url: None,
                    message: None,
                    x,
                    y,
                });
                return Bool::YES;
            }

            // 2. macOS File Promises (NSFilePromiseReceiver: Screenshot floating preview & Safari)
            let receivers = collect_file_promise_receivers(&pb);
            if !receivers.is_empty() {
                let dest_dir = std::env::temp_dir().join("pdf-editor-drop-promises");
                let _ = fs::create_dir_all(&dest_dir);
                let dest_ns = NSString::from_str(&dest_dir.to_string_lossy());
                let dest_url = NSURL::fileURLWithPath_isDirectory(&dest_ns, true);
                let empty_opts = NSDictionary::new();
                let queue = NSOperationQueue::new();

                for receiver in receivers {
                    let block = RcBlock::new(move |file_url: NonNull<NSURL>, err: *mut NSError| {
                        if !err.is_null() {
                            emit_drop(NativeDropEvent {
                                kind: "error".into(),
                                paths: vec![],
                                bytes_base64: None,
                                file_name: None,
                                url: None,
                                message: Some(
                                    "스크린샷 파일을 받지 못했습니다. 이미지를 저장한 뒤 끌어다 놓아 주세요.".into(),
                                ),
                                x,
                                y,
                            });
                            return;
                        }
                        if let Some(ns_path) = file_url.as_ref().path() {
                            let s = CStr::from_ptr(ns_path.UTF8String())
                                .to_string_lossy()
                                .into_owned();
                            let canon = drop_registry().allow(Path::new(&s), true);
                            emit_drop(NativeDropEvent {
                                kind: "files".into(),
                                paths: vec![canon.to_string_lossy().into_owned()],
                                bytes_base64: None,
                                file_name: None,
                                url: None,
                                message: None,
                                x,
                                y,
                            });
                        }
                    });
                    receiver.receivePromisedFilesAtDestination_options_operationQueue_reader(
                        &dest_url,
                        &empty_opts,
                        &queue,
                        &block,
                    );
                }
                return Bool::YES;
            }

            // 3. Direct PNG / JPEG / HEIC / TIFF bytes on dragging pasteboard
            if let Some((img_bytes, file_name)) = extract_pasteboard_image(&pb) {
                if img_bytes.len() as u64 > MAX_DROPPED_FILE_BYTES {
                    emit_drop(NativeDropEvent {
                        kind: "error".into(),
                        paths: vec![],
                        bytes_base64: None,
                        file_name: None,
                        url: None,
                        message: Some("50MB를 넘는 이미지는 넣을 수 없습니다.".into()),
                        x,
                        y,
                    });
                } else {
                    emit_drop(NativeDropEvent {
                        kind: "image-bytes".into(),
                        paths: vec![],
                        bytes_base64: Some(encode_base64(&img_bytes)),
                        file_name: Some(file_name),
                        url: None,
                        message: None,
                        x,
                        y,
                    });
                }
                return Bool::YES;
            }

            // 4. Remote URL only (offline app: never download; instruct user to save first)
            if let Some(url) = extract_remote_url(&pb) {
                emit_drop(NativeDropEvent {
                    kind: "url-only".into(),
                    paths: vec![],
                    bytes_base64: None,
                    file_name: None,
                    url: Some(url),
                    message: Some("이미지를 저장한 뒤 끌어다 놓아 주세요.".into()),
                    x,
                    y,
                });
                return Bool::YES;
            }

            Bool::NO
        }
    }

    pub fn install_on_webview(app: tauri::AppHandle, webview_ptr: *mut c_void) {
        let _ = APP_HANDLE.set(app);
        if webview_ptr.is_null() {
            return;
        }
        unsafe {
            let view = &*(webview_ptr as *const NSView);

            // Register all dragged types including NSFilePromiseReceiver.readableDraggedTypes
            let merged: Retained<NSMutableArray<NSString>> = NSMutableArray::new();
            for existing in view.registeredDraggedTypes().iter() {
                merged.addObject(&*existing);
            }
            for promise_type in NSFilePromiseReceiver::readableDraggedTypes().iter() {
                merged.addObject(&*promise_type);
            }
            merged.addObject(NSPasteboardTypeFileURL);
            merged.addObject(NSPasteboardTypePNG);
            merged.addObject(NSPasteboardTypeTIFF);
            merged.addObject(NSPasteboardTypePDF);
            merged.addObject(NSPasteboardTypeURL);
            let jpeg_s = NSString::from_str("public.jpeg");
            let heic_s = NSString::from_str("public.heic");
            merged.addObject(&*jpeg_s);
            merged.addObject(&*heic_s);
            view.registerForDraggedTypes(&merged);

            // Install method hooks on WryWebView once
            if ORIG_PERFORM.load(Ordering::Acquire).is_null() {
                let cls = (*(webview_ptr as *const AnyObject)).class();
                let cls_ptr = cls as *const _ as *mut objc2::runtime::AnyClass;

                if let Some(m) = class_method_ptr(cls_ptr, sel!(draggingEntered:)) {
                    if let Some(prev) = method_getImplementation(m) {
                        ORIG_ENTERED.store(prev as *mut c_void, Ordering::Release);
                    }
                    let imp: Imp = std::mem::transmute::<*const c_void, Imp>(
                        hook_dragging_entered as *const c_void,
                    );
                    method_setImplementation(m, imp);
                }
                if let Some(m) = class_method_ptr(cls_ptr, sel!(draggingUpdated:)) {
                    if let Some(prev) = method_getImplementation(m) {
                        ORIG_UPDATED.store(prev as *mut c_void, Ordering::Release);
                    }
                    let imp: Imp = std::mem::transmute::<*const c_void, Imp>(
                        hook_dragging_updated as *const c_void,
                    );
                    method_setImplementation(m, imp);
                }
                if let Some(m) = class_method_ptr(cls_ptr, sel!(draggingExited:)) {
                    if let Some(prev) = method_getImplementation(m) {
                        ORIG_EXITED.store(prev as *mut c_void, Ordering::Release);
                    }
                    let imp: Imp = std::mem::transmute::<*const c_void, Imp>(
                        hook_dragging_exited as *const c_void,
                    );
                    method_setImplementation(m, imp);
                }
                if let Some(m) = class_method_ptr(cls_ptr, sel!(performDragOperation:)) {
                    if let Some(prev) = method_getImplementation(m) {
                        ORIG_PERFORM.store(prev as *mut c_void, Ordering::Release);
                    }
                    let imp: Imp = std::mem::transmute::<*const c_void, Imp>(
                        hook_perform_drag_operation as *const c_void,
                    );
                    method_setImplementation(m, imp);
                }
            }
        }
    }

    unsafe fn class_method_ptr(
        cls: *mut objc2::runtime::AnyClass,
        selector: Sel,
    ) -> Option<*mut objc2::runtime::Method> {
        let m = objc2::ffi::class_getInstanceMethod(cls, selector);
        if m.is_null() {
            None
        } else {
            Some(m as *mut objc2::runtime::Method)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_extensions_and_rejects_disallowed_or_oversized_files() {
        assert_eq!(classify_extension("png").unwrap(), DroppedFileKind::DirectImage);
        assert_eq!(classify_extension("JPG").unwrap(), DroppedFileKind::DirectImage);
        assert_eq!(classify_extension("heic").unwrap(), DroppedFileKind::ConvertImage);
        assert_eq!(classify_extension("pdf").unwrap(), DroppedFileKind::Pdf);
        assert!(classify_extension("exe").is_err());
        assert!(classify_extension("sh").is_err());
        assert!(classify_extension("txt").is_err());

        // Unauthorized path (not registered via drop event) must be rejected
        let dir = std::env::temp_dir().join(format!("pdf-editor-drop-guard-{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        let secret = dir.join("not-dropped.png");
        fs::write(&secret, b"\x89PNG\r\n\x1a\nfake").unwrap();
        let err = read_authorized_dropped_file(secret.to_str().unwrap()).unwrap_err();
        assert!(err.contains("드롭으로 전달되지 않은"));

        // Oversized (>50MB) file must be rejected even if dropped
        let big = dir.join("huge.png");
        let f = fs::File::create(&big).unwrap();
        f.set_len(MAX_DROPPED_FILE_BYTES + 1024).unwrap();
        drop(f);
        drop_registry().allow(&big, true);
        let size_err = read_authorized_dropped_file(big.to_str().unwrap()).unwrap_err();
        assert!(size_err.contains("50MB"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn converts_heic_offline_via_sips_and_verifies_file_promise_types() {
        use objc2_app_kit::NSFilePromiseReceiver;

        // Verify macOS AppKit exposes file-promise dragged types for screenshot previews
        let types = NSFilePromiseReceiver::readableDraggedTypes();
        assert!(types.count() > 0, "NSFilePromiseReceiver must expose readableDraggedTypes");

        // Build a valid 1x1 PNG, convert to HEIC via sips, then test our offline HEIC->PNG converter
        let tiny_png: &[u8] = &[
            0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48,
            0x44, 0x52, 0x00, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00, 0x02, 0x08, 0x02, 0x00, 0x00,
            0x00, 0xfd, 0xd4, 0x9a, 0x73, 0x00, 0x00, 0x00, 0x14, 0x49, 0x44, 0x41, 0x54, 0x08,
            0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00, 0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d,
            0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
        ];
        let dir = std::env::temp_dir().join(format!("pdf-editor-heic-test-{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        let src_png = dir.join("src.png");
        let src_heic = dir.join("sample.heic");
        fs::write(&src_png, tiny_png).unwrap();

        let status = Command::new("/usr/bin/sips")
            .args(["-s", "format", "heic"])
            .arg(&src_png)
            .arg("--out")
            .arg(&src_heic)
            .status()
            .unwrap();
        assert!(status.success(), "macOS sips should create test HEIC");

        // Register via drop registry and read through authorized dropped-file command
        drop_registry().allow(&src_heic, false);
        let payload = read_authorized_dropped_file(src_heic.to_str().unwrap()).unwrap();
        assert_eq!(payload.kind, "image");
        assert_eq!(payload.mime, "image/png");
        assert!(payload.bytes_base64.starts_with("iVBORw0KGgo"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn extracts_png_and_tiff_from_unique_pasteboard() {
        use objc2_app_kit::{NSPasteboard, NSPasteboardTypePNG};
        use objc2_foundation::NSData;

        let tiny_png: &[u8] = &[
            0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48,
            0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00,
            0x00, 0x90, 0x77, 0x53, 0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x08,
            0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00, 0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d,
            0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
        ];
        unsafe {
            let pb = NSPasteboard::pasteboardWithUniqueName();
            let ns_data = NSData::with_bytes(tiny_png);
            pb.clearContents();
            pb.setData_forType(Some(&ns_data), NSPasteboardTypePNG);
            let extracted = native::extract_pasteboard_image(&pb).expect("should read PNG from pasteboard");
            assert_eq!(extracted.0, tiny_png);
        }
    }
}
