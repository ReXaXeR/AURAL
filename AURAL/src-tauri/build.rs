fn main() {
    println!("cargo:rerun-if-changed=windows.manifest");
    let permissions = tauri_build::AppManifest::new().commands(&[
        "subscribe_overlay",
        "overlay_ready",
        "overlay_metrics",
        "overlay_edit",
        "subscribe_settings",
        "settings_action",
        "test_lrclib",
        "attach_lrc",
        "search_lyrics",
        "select_lyrics_candidate",
    ]);
    let windows =
        tauri_build::WindowsAttributes::new().app_manifest(include_str!("windows.manifest"));
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .windows_attributes(windows)
            .app_manifest(permissions),
    )
    .expect("Tauri build configuration");
}
