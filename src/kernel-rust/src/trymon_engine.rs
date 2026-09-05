//! Trymon Engine Machine (TEM)
//!
//! Dedicated subsystem for managing and executing native .trymon packages.
//! Handles installation, lifecycle, and app-specific environment mapping.

use crate::error::{KernelError, Result};
use crate::process_manager::{ProcessInfo, ProcessManager, ProcessState};
use crate::virtual_fs::VirtualFileSystem;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use uuid::Uuid;

/// Trymon Application Information
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppInfo {
    /// Unique application ID
    pub id: String,
    /// Application name
    pub name: String,
    /// Application version
    pub version: String,
    /// Author / Maintainer
    pub author: Option<String>,
    /// Description
    pub description: Option<String>,
    /// Icon data (Base64)
    pub icon: Option<String>,
    /// Installation path in VFS
    pub install_path: String,
    /// Executable entry point relative to install_path
    pub entry_point: String,
    /// Current application status
    pub status: AppStatus,
}

/// Application Lifecycle Status
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Manifest {
    pub name: String,
    pub version: String,
    pub entrypoint: String,
    pub description: Option<String>,
    pub author: Option<String>,
    pub icon: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum AppStatus {
    /// App is installed and ready
    Installed,
    /// App is currently running
    Running,
    /// App was running but is now stopped
    Stopped,
    /// Error state
    Error,
}

/// Trymon Execution Engine Subsystem
pub struct TrymonEngine {
    /// Registry of installed apps (id -> AppInfo)
    apps: HashMap<String, AppInfo>,
    /// Whether initialized
    initialized: bool,
}

impl TrymonEngine {
    /// Create a new Trymon Engine
    pub fn new() -> Self {
        Self {
            apps: HashMap::new(),
            initialized: false,
        }
    }

    /// Initialize the engine and ensure base directory exists
    pub fn init(&mut self, vfs: &mut VirtualFileSystem) -> Result<()> {
        log::info!("TrymonEngine initializing...");

        // Ensure /apps directory exists
        if vfs.get_file("/apps").is_none() {
            vfs.create_directory("/apps")?;
        }

        self.initialized = true;
        log::info!("TrymonEngine ready");
        Ok(())
    }

    /// Install a native .trymon package into the system
    pub fn install_package(
        &mut self,
        vfs: &mut VirtualFileSystem,
        manifest_json: &str,
        zip_data: &[u8],
    ) -> Result<AppInfo> {
        if !self.initialized {
            return Err(KernelError::ExecutionError(
                "TrymonEngine not initialized".into(),
            ));
        }

        let manifest: Manifest = serde_json::from_str(manifest_json)
            .map_err(|e| KernelError::ParseError(format!("Invalid manifest: {}", e)))?;

        log::info!("Installing Trymon package: {}", manifest.name);

        let app_id = Uuid::new_v4().to_string();
        let install_path = format!("/apps/{}", app_id);

        // Create app directory
        vfs.create_directory(&install_path)?;

        // Store the raw .trymon zip file in the VFS
        let package_path = format!("{}/app.trymon", install_path);
        vfs.extract_binary(&package_path, zip_data)?;

        let app_info = AppInfo {
            id: app_id.clone(),
            name: manifest.name,
            version: manifest.version,
            author: manifest.author,
            description: manifest.description,
            icon: manifest.icon,
            install_path,
            entry_point: "app.trymon".into(),
            status: AppStatus::Installed,
        };

        self.apps.insert(app_id, app_info.clone());
        log::info!(
            "App installed successfully: {} (ID: {})",
            app_info.name,
            app_info.id
        );

        Ok(app_info)
    }

    /// List all installed apps
    pub fn list_apps(&self) -> Vec<AppInfo> {
        self.apps.values().cloned().collect()
    }

    /// Run an installed app
    pub fn run_app(
        &mut self,
        processes: &mut ProcessManager,
        _vfs: &mut VirtualFileSystem,
        app_id: &str,
    ) -> Result<ProcessInfo> {
        let app = self.apps.get_mut(app_id).ok_or_else(|| {
            KernelError::ExecutionError(format!("App with ID {} not found", app_id))
        })?;

        log::info!("Starting Trymon App Engine execution: {} ({})", app.name, app.id);

        // Create a process representation for the UI to hook into
        let process_id = Uuid::new_v4().to_string();
        
        let process_info = ProcessInfo {
            pid: process_id.clone(),
            name: app.name.clone(),
            binary_id: app.id.clone(),
            state: ProcessState::Running,
            exit_code: None,
            ppid: None,
            children: Vec::new(),
            start_time: chrono::Utc::now().timestamp(),
            end_time: None,
            memory_usage: 1024 * 1024 * 2, // Dummy memory for JS sandbox overhead
            cpu_usage: 0.0,
            cwd: app.install_path.clone(),
            env: HashMap::new(),
            argv: Vec::new(),
            stdout: String::new(),
            stderr: String::new(),
            stdin_pending: String::new(),
            pgid: Some(process_id.clone()),
            pending_signals: Vec::new(),
            signal_handlers: HashMap::new(),
            pipe_id: None,
            external: true,
        };

        // Instead of executing bytecode, we just register the process.
        // The Javascript side TrymonAppRunner will read the VFS and spawn the worker/iframe!
        // For tracking purposes, we force the ProcessManager to store it.
        processes.register_external_process(process_info.clone())?;

        // Expose a run_token so the JS side (TrymonRuntime) can associate this
        // process lifecycle with the sandbox execution. The JS layer reports
        // real metrics back via process_manager.report_metrics(run_token, ...).
        let run_token = format!("tem-{}", process_id);

        // Store the run_token in the registered process env for JS retrieval.
        let _ = processes.set_env(&process_id, "TRMON_RUN_TOKEN", run_token.clone());

        app.status = AppStatus::Running;

        let mut result = process_info;
        result.env.insert("TRMON_RUN_TOKEN".to_string(), run_token.clone());

        Ok(result)
    }
}
