use std::{fs, path::{Path, PathBuf}, sync::Arc};

use serde_json::{json, Value};
use tauri::{AppHandle, Manager, State};
use uuid::Uuid;

use super::{engine::call_engine, SharedEngine, SharedToolService};
use crate::{conversation_store::write_atomic, tool_service::ToolServiceState};

pub(crate) const EDITING_GUIDE: &str = include_str!("../../../../../contracts/project-editing-guide.v1.json");
const SKILL: &str = include_str!("../../../../../integrations/codex/skills/reidom/SKILL.md");
const SKILL_REFERENCES: &[(&str, &str)] = &[
    ("cli.md", include_str!("../../../../../integrations/codex/skills/reidom/references/cli.md")),
    ("audio.md", include_str!("../../../../../integrations/codex/skills/reidom/references/audio.md")),
];

fn token() -> String {
    format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple())
}

#[derive(Clone)]
pub(crate) struct DesktopCredentials {
    pub(crate) engine: String,
    pub(crate) orbit: String,
    pub(crate) mcp: String,
}

impl DesktopCredentials {
    pub(crate) fn new() -> Self {
        Self { engine: token(), orbit: token(), mcp: token() }
    }
}

pub(crate) fn export_agent_setup(root: &Path, service: &ToolServiceState, credentials: &DesktopCredentials) -> Result<PathBuf, String> {
    write_agent_setup(root, &service.address().to_string(), service.executable(), &credentials.mcp)
}

fn write_agent_setup(root: &Path, endpoint: &str, executable: &Path, connection_token: &str) -> Result<PathBuf, String> {
    let integration = root.join("integrations");
    let setup = integration.join("agent-setup.json");
    let skill = integration.join("skills").join("reidom");
    let connection = root.join("private").join("mcp-connection.json");
    let views = root.join("projects").join("ai");
    let references = skill.join("references");
    fs::create_dir_all(&references).map_err(|error| error.to_string())?;
    for (name, contents) in SKILL_REFERENCES {
        fs::write(references.join(name), contents).map_err(|error| error.to_string())?;
    }
    fs::write(skill.join("SKILL.md"), SKILL).map_err(|error| error.to_string())?;
    write_atomic(&skill.join("references").join("app.json"), &json!({"setup_path":setup}))?;
    write_atomic(&connection, &json!({
        "schema":"reidom-agent-connection/v2",
        "endpoint":endpoint, "connection_token":connection_token
    }))?;
    write_atomic(&setup, &json!({
        "schema":"reidom-agent-setup/v2",
        "library_index":views.join("index.json"), "active_project_view":views.join("current.json"),
        "project_schema":views.join("schema.json"), "editing_guide":views.join("editing-guide.json"),
        "skill_directory":skill,
        "update_status":super::updates::status_path(root),
        "mcp":{"name":"reidom", "command":executable, "args":["--mcp","--connection",connection]}
    }))?;
    Ok(skill)
}

fn setup_prompt(skill: &Path, locale: Option<&str>) -> String {
    let english = locale
        .and_then(|tag| tag.split('-').next())
        .is_some_and(|language| language.eq_ignore_ascii_case("en"));
    let (instructions, label) = if english {
        ("Follow the SKILL.md in the directory below to install the Reidom skill, register the local Reidom MCP server, and verify the connection to the Reidom host. Preserve existing MCP settings and do not modify any projects.", "Skill directory: ")
    } else {
        ("请按下面目录里的 SKILL.md 安装 Reidom Skill，注册本机 Reidom MCP，并验证宿主连接。保留已有 MCP 配置，不要修改任何作品。", "Skill 目录：")
    };
    format!("{instructions}\n\n{label}{}", skill.display())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restarting_changes_only_the_private_connection() {
        let root = std::env::temp_dir().join(format!("reidom-agent-test-{}", Uuid::new_v4()));
        let exe = root.join("Reidom Studio").join("reidom-midi-tools.exe");
        let integrations = root.join("integrations");
        let manifest = integrations.join("agent-setup.json");
        let skill = integrations.join("skills").join("reidom");
        let read = |path: &Path| fs::read_to_string(path).unwrap();
        let first = write_agent_setup(&root, "127.0.0.1:50120", &exe, "credential-one").unwrap();
        let setup = read(&manifest);
        let second = write_agent_setup(&root, "127.0.0.1:50121", &exe, "credential-two").unwrap();
        assert_eq!(read(&manifest), setup);
        let exported: Value = serde_json::from_str(&setup).unwrap();
        assert_eq!(exported["update_status"], json!(integrations.join("update-status.json")));
        assert_eq!(first, second);
        assert_eq!(first, skill);
        assert_eq!(read(&skill.join("SKILL.md")), SKILL);
        for (name, contents) in SKILL_REFERENCES {
            assert_eq!(read(&skill.join("references").join(name)), *contents);
        }
        let locator: Value = serde_json::from_str(&read(&skill.join("references/app.json"))).unwrap();
        assert_eq!(locator["setup_path"], json!(manifest));
        assert!(!setup.contains("credential-"));
        assert!(!setup_prompt(&second, Some("en")).contains("credential-"));
        let private: Value = serde_json::from_str(&read(&root.join("private/mcp-connection.json"))).unwrap();
        assert_eq!(private["connection_token"], "credential-two");
        assert_eq!(private["endpoint"], "127.0.0.1:50121");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn prompt_matches_locale_without_changing_the_installation_path() {
        let skill = Path::new("C:/Test Studio/本地技能/reidom");
        let zh = setup_prompt(skill, Some("zh-CN"));
        assert!(zh.contains("不要修改任何作品"));
        assert_eq!(zh, setup_prompt(skill, None));
        assert_eq!(zh, setup_prompt(skill, Some("fr")));
        let en = setup_prompt(skill, Some("en-US"));
        assert!(en.contains("Preserve existing MCP settings and do not modify any projects."));
        assert!(en.contains("\n\nSkill directory: "));
        assert_eq!(en, setup_prompt(skill, Some("en")));
        assert!(zh.ends_with(&*skill.to_string_lossy()));
        assert!(en.ends_with(&*skill.to_string_lossy()));
    }
}

#[tauri::command]
pub async fn agent_setup(app: AppHandle, engine: State<'_, SharedEngine>, tools: State<'_, SharedToolService>,
    credentials: State<'_, DesktopCredentials>, locale: Option<String>) -> Result<Value, String> {
    let root = app.path().app_data_dir().map_err(|error| error.to_string())?;
    call_engine(engine, json!({"method":"document.library", "action":"index"})).await?;
    let tools = Arc::clone(tools.inner());
    let credentials = credentials.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut service = tools.lock().map_err(|_| "MCP 服务暂不可用")?;
        service.ensure_running()?;
        let skill = export_agent_setup(&root, &service, &credentials)?;
        Ok(json!({"prompt":setup_prompt(&skill, locale.as_deref())}))
    }).await.map_err(|error| error.to_string())?
}
