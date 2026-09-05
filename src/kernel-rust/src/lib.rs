//! # TRYMON Kernel Rust Module
//!
//! Kernel-level Rust module for loading and executing Linux binaries
//! (.AppImage, .deb, .rpm) in a WASM-based virtualized environment.
//! And native Trymon Engine Machine (.trymon) apps.

#![allow(missing_docs)]
#![allow(clippy::missing_safety_doc)]

use once_cell::sync::Lazy;
use parking_lot::Mutex;
use wasm_bindgen::prelude::*;

mod binary_loader;
mod error;
mod kernel_api;
mod process_manager;
mod shell;
mod trymon_engine;
mod virtual_fs;

pub use binary_loader::*;
pub use error::*;
pub use kernel_api::*;
pub use process_manager::*;
pub use trymon_engine::*;
pub use virtual_fs::*;

/// Kernel operational states
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum SystemState {
    Booting,
    Ready,
    Running,
    ShuttingDown,
    Halted,
}

/// Kernel status information for the frontend
#[derive(serde::Serialize)]
pub struct SystemInfo {
    pub state: SystemState,
    pub uptime: u64,
    pub boot_logs: Vec<String>,
    pub memory_usage: u64,
}

// Global kernel state
static KERNEL: Lazy<Mutex<Option<TrymonKernel>>> = Lazy::new(|| Mutex::new(None));

/// Main kernel structure - holds all subsystems
pub struct TrymonKernel {
    pub loader: BinaryLoader,
    pub vfs: VirtualFileSystem,
    pub processes: ProcessManager,
    pub shell: shell::Shell,
    pub engine: TrymonEngine,
    pub config: KernelConfig,
    pub uptime: u64,
    pub state: SystemState,
    pub boot_logs: Vec<String>,
}

/// Kernel configuration
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct KernelConfig {
    #[serde(default = "default_max_memory_mb")]
    pub max_memory_mb: u32,
    #[serde(default)]
    pub enable_network: bool,
    #[serde(default)]
    pub enable_sound: bool,
    #[serde(default = "default_log_level")]
    pub log_level: u8,
    #[serde(default = "default_sandbox_enabled")]
    pub sandbox_enabled: bool,
    #[serde(default = "default_max_processes")]
    pub max_processes: u32,
}

fn default_max_memory_mb() -> u32 { 128 }
fn default_log_level() -> u8 { 1 }
fn default_sandbox_enabled() -> bool { true }
fn default_max_processes() -> u32 { 10 }

impl Default for KernelConfig {
    fn default() -> Self {
        Self {
            max_memory_mb: 128,
            enable_network: false,
            enable_sound: false,
            log_level: 1,
            sandbox_enabled: true,
            max_processes: 10,
        }
    }
}

impl TrymonKernel {
    pub fn new(config: KernelConfig) -> Self {
        Self {
            loader: BinaryLoader::new(),
            vfs: VirtualFileSystem::new(),
            processes: ProcessManager::new(config.max_processes),
            shell: shell::Shell::new(),
            engine: TrymonEngine::new(),
            config,
            uptime: 0,
            state: SystemState::Booting,
            boot_logs: vec!["[ KERNEL ] Starting Trymon Kernel...".into()],
        }
    }

    pub fn log_boot(&mut self, msg: &str) {
        let log_msg = format!("[ KERNEL ] {}", msg);
        log::info!("{}", log_msg);
        self.boot_logs.push(log_msg);
    }

    pub fn init(&mut self) -> crate::error::Result<()> {
        self.log_boot("Initializing subsystems...");
        self.log_boot("Loading BinaryLoader...");
        self.loader.init()?;
        self.log_boot("Mounting VirtualFileSystem...");
        self.vfs.init()?;
        self.shell.update_prompt(&self.vfs);
        self.log_boot("Starting ProcessManager...");
        self.processes.init()?;
        self.log_boot("Initializing TrymonEngine...");
        self.engine.init(&mut self.vfs)?;
        self.state = SystemState::Running;
        self.log_boot("System is RUNNING");
        Ok(())
    }
}

#[wasm_bindgen]
pub fn kernel_init() -> std::result::Result<(), JsValue> {
    let mut kernel = TrymonKernel::new(KernelConfig::default());
    kernel.init().map_err(JsValue::from)?;
    *KERNEL.lock() = Some(kernel);
    Ok(())
}

#[wasm_bindgen]
pub fn kernel_load_binary(name: &str, data: &[u8]) -> std::result::Result<String, JsValue> {
    let mut k = KERNEL.lock();
    let kernel = k.as_mut().ok_or_else(|| JsValue::from_str("Kernel not initialized"))?;
    kernel.loader.load_binary(name, data)
        .map(|info| serde_json::to_string(&info).unwrap_or_default())
        .map_err(JsValue::from)
}

#[wasm_bindgen]
pub fn kernel_execute_binary(binary_id: &str) -> std::result::Result<String, JsValue> {
    let mut k = KERNEL.lock();
    let kernel = k.as_mut().ok_or_else(|| JsValue::from_str("Kernel not initialized"))?;
    kernel.processes.execute_binary(&kernel.loader, &mut kernel.vfs, binary_id)
        .map(|info| serde_json::to_string(&info).unwrap_or_default())
        .map_err(JsValue::from)
}

#[derive(serde::Serialize)]
struct KernelStatus {
    initialized: bool,
    uptime: u64,
    loaded_binaries: Vec<BinaryInfo>,
    running_processes: usize,
    memory_usage: u64,
    config: KernelConfig,
}

#[wasm_bindgen]
pub fn kernel_status() -> String {
    let k = KERNEL.lock();
    match k.as_ref() {
        Some(kernel) => {
            let status = KernelStatus {
                initialized: true,
                uptime: kernel.uptime,
                loaded_binaries: kernel.loader.loaded_binaries(),
                running_processes: kernel.processes.running_count(),
                memory_usage: kernel.processes.memory_usage(),
                config: kernel.config.clone(),
            };
            serde_json::to_string(&status).unwrap_or_default()
        }
        None => serde_json::to_string(&KernelStatus {
            initialized: false,
            uptime: 0,
            loaded_binaries: vec![],
            running_processes: 0,
            memory_usage: 0,
            config: KernelConfig::default(),
        }).unwrap_or_default(),
    }
}

#[wasm_bindgen]
pub fn kernel_stop_process(process_id: &str) -> std::result::Result<(), JsValue> {
    let mut k = KERNEL.lock();
    let kernel = k.as_mut().ok_or_else(|| JsValue::from_str("Kernel not initialized"))?;
    kernel.processes.stop_process(process_id).map_err(JsValue::from)
}

#[wasm_bindgen]
pub fn kernel_list_processes() -> String {
    let k = KERNEL.lock();
    match k.as_ref() {
        Some(kernel) => serde_json::to_string(&kernel.processes.list_processes()).unwrap_or_default(),
        None => "[]".to_string(),
    }
}

#[wasm_bindgen]
pub fn kernel_get_output(process_id: &str) -> String {
    let k = KERNEL.lock();
    match k.as_ref() {
        Some(kernel) => kernel.processes.get_output(process_id).unwrap_or_default(),
        None => String::new(),
    }
}

#[wasm_bindgen]
pub fn kernel_send_input(process_id: &str, input: &str) -> std::result::Result<(), JsValue> {
    let mut k = KERNEL.lock();
    let kernel = k.as_mut().ok_or_else(|| JsValue::from_str("Kernel not initialized"))?;
    kernel.processes.send_input(process_id, input).map_err(JsValue::from)
}

#[wasm_bindgen]
pub fn kernel_export_vfs() -> std::result::Result<String, JsValue> {
    let k = KERNEL.lock();
    let kernel = k.as_ref().ok_or_else(|| JsValue::from_str("Kernel not initialized"))?;
    serde_json::to_string(&kernel.vfs).map_err(|e| JsValue::from_str(&format!("Failed to export VFS: {}", e)))
}

#[wasm_bindgen]
pub fn kernel_import_vfs(json: &str) -> std::result::Result<(), JsValue> {
    let mut k = KERNEL.lock();
    let kernel = k.as_mut().ok_or_else(|| JsValue::from_str("Kernel not initialized"))?;
    let vfs: VirtualFileSystem = serde_json::from_str(json).map_err(|e| JsValue::from_str(&format!("Failed to import VFS: {}", e)))?;
    kernel.vfs = vfs;
    kernel.shell.update_prompt(&kernel.vfs);
    Ok(())
}

// ============================================================
// TEM (Trymon Engine Machine) API
// ============================================================

/// Install a native .trymon package
#[wasm_bindgen]
pub fn tem_install_package(manifest_json: &str, zip_data: &[u8]) -> std::result::Result<String, JsValue> {
    let mut k = KERNEL.lock();
    let kernel = k.as_mut().ok_or_else(|| JsValue::from_str("Kernel not initialized"))?;

    kernel
        .engine
        .install_package(&mut kernel.vfs, manifest_json, zip_data)
        .map(|info| serde_json::to_string(&info).unwrap_or_default())
        .map_err(JsValue::from)
}

/// List all installed Trymon apps
#[wasm_bindgen]
pub fn tem_list_apps() -> String {
    let k = KERNEL.lock();
    match k.as_ref() {
        Some(kernel) => {
            let apps = kernel.engine.list_apps();
            serde_json::to_string(&apps).unwrap_or_default()
        }
        None => "[]".to_string(),
    }
}

/// Run an installed Trymon app
#[wasm_bindgen]
pub fn tem_run_app(app_id: &str) -> std::result::Result<String, JsValue> {
    let mut k = KERNEL.lock();
    let kernel = k.as_mut().ok_or_else(|| JsValue::from_str("Kernel not initialized"))?;

    kernel
        .engine
        .run_app(&mut kernel.processes, &mut kernel.vfs, app_id)
        .map(|info| serde_json::to_string(&info).unwrap_or_default())
        .map_err(JsValue::from)
}
