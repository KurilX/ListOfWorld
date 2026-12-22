fn main() {
    // 前端通过 WebViewUrl::External(本地 HTTP) 加载，Tauri 会把 IPC 来源视为
    // 远程来源，因此所有自定义 command 都必须在 capability 中显式授权。
    // 这里生成 allow-<command> 权限供 capabilities/default.json 引用。
    let attributes = tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "copy_text",
            "read_text",
            "open_external",
            "launch_vrchat",
            "open_log_dir",
            "read_log_tail",
            "apply_capture_settings",
            "get_steamvr_status",
            "set_steamvr_autolaunch",
            "apply_steamvr_settings",
        ]),
    );
    tauri_build::try_build(attributes).expect("failed to run tauri-build");
}
