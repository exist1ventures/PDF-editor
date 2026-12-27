//! ⌘Q, Dock quit and logout end the app without a window close request, so unsaved work would vanish.
//! While work is unsaved they are turned into a close request, which asks the user first.

use std::sync::atomic::{AtomicBool, Ordering};

static UNSAVED: AtomicBool = AtomicBool::new(false);

#[tauri::command]
pub fn set_unsaved(unsaved: bool) {
    UNSAVED.store(unsaved, Ordering::Relaxed);
}

#[cfg(target_os = "macos")]
pub mod native {
    use super::*;
    use objc2::ffi::class_addMethod;
    use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
    use objc2::{class, msg_send, sel};
    use std::sync::OnceLock;
    use tauri::Manager;

    static APP: OnceLock<tauri::AppHandle> = OnceLock::new();
    const TERMINATE_CANCEL: usize = 0;
    const TERMINATE_NOW: usize = 1;

    unsafe extern "C-unwind" fn should_terminate(
        _this: *mut AnyObject,
        _sel: Sel,
        _app: *mut AnyObject,
    ) -> usize {
        if !UNSAVED.load(Ordering::Relaxed) {
            return TERMINATE_NOW;
        }
        match APP.get().and_then(|app| app.get_webview_window("main")) {
            Some(window) if window.close().is_ok() => {
                let _ = window.set_focus();
                TERMINATE_CANCEL
            }
            _ => TERMINATE_NOW,
        }
    }

    /// Adds the one delegate method tao does not implement. Returns false if it is already there.
    pub fn install(app: tauri::AppHandle) -> bool {
        let _ = APP.set(app);
        unsafe {
            let ns_app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            let delegate: *mut AnyObject = msg_send![ns_app, delegate];
            if delegate.is_null() {
                return false;
            }
            let cls = (*delegate).class() as *const AnyClass as *mut AnyClass;
            let imp: Imp = std::mem::transmute(should_terminate as *const ());
            class_addMethod(cls, sel!(applicationShouldTerminate:), imp, c"Q@:@".as_ptr()).as_bool()
        }
    }
}
