use std::fs;
use std::path::PathBuf;
use std::process::Command;

fn compile_macos_vision_helper() {
    #[cfg(target_os = "macos")]
    {
        if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("macos") {
            return;
        }
        println!("cargo:rerun-if-changed=swift/vision_ocr.swift");
        let manifest_dir = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap());
        let src = manifest_dir.join("swift/vision_ocr.swift");
        let out_dir = manifest_dir.join("resources");
        let out_bin = out_dir.join("vision-ocr");
        fs::create_dir_all(&out_dir).expect("failed to create src-tauri/resources");

        let needs_build = match (fs::metadata(&src), fs::metadata(&out_bin)) {
            (Ok(s), Ok(b)) => s.modified().ok() > b.modified().ok(),
            _ => true,
        };

        if needs_build {
            // Without a target, swiftc only supports the macOS version of the build machine.
            let arch = match std::env::var("CARGO_CFG_TARGET_ARCH").as_deref() {
                Ok("aarch64") => "arm64",
                _ => "x86_64",
            };
            let status = Command::new("/usr/bin/swiftc")
                .args(["-target", &format!("{arch}-apple-macos13.0")])
                .args(["-O", "-framework", "Vision", "-framework", "ImageIO"])
                .arg(&src)
                .arg("-o")
                .arg(&out_bin)
                .status()
                .expect("failed to execute /usr/bin/swiftc for vision-ocr helper");
            assert!(
                status.success(),
                "swiftc failed to build vision-ocr helper with status: {status}"
            );
        }
    }
}

fn main() {
    compile_macos_vision_helper();
    tauri_build::build();
}
