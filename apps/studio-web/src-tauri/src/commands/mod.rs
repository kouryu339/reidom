use std::sync::{Arc, Mutex};

use crate::engine_client::EngineState;
use crate::tool_service::ToolServiceState;

pub mod practice;
pub mod practice_excerpt;
pub mod ai;
pub mod agents;
pub mod engine;
pub mod audio;
pub mod encode;
pub mod system;
pub mod updates;
pub mod projects;
pub mod history;
pub mod providers;
pub mod disband;

pub type SharedEngine = Arc<Mutex<EngineState>>;
pub type SharedToolService = Arc<Mutex<ToolServiceState>>;
pub mod vst3;
pub mod sound_packs;
