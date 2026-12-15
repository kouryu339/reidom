use serde_json::{json, Value};

/// Shared Studio requests. Clients cannot forward arbitrary engine method names.
pub fn studio_request(name: &str, args: &Value) -> Result<Value, String> {
    Ok(match name {
        "engine_snapshot" => json!({"method":"snapshot.get"}),
        "engine_export_project" => json!({"method":"project.export_json"}),
        "engine_export_midi" => json!({"method":"project.export_midi"}),
        "engine_command_log" => json!({"method":"history.get"}),
        "engine_transport_state" => json!({"method":"transport.state"}),
        "engine_undo" => json!({"method":"history.undo"}),
        "engine_redo" => json!({"method":"history.redo"}),
        "engine_edit_mode" => json!({"method":"edit.mode","source":"user","mode":args["mode"]}),
        "engine_apply_command" => json!({"method":"command.apply","command":args["command"]}),
        _ => return Err(format!("Unknown Studio operation: {name}")),
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_raw_engine_methods() {
        assert!(studio_request("engine.shutdown", &Value::Null).is_err());
        assert_eq!(
            studio_request("engine_edit_mode", &json!({"mode":"manual","source":"ai"})).unwrap()
                ["source"],
            "user"
        );
    }
}
