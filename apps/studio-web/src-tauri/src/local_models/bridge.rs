use super::*;
use std::{
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    time::Duration,
};

// The existing tool process forwards requests only. Authentication is checked here,
// before dispatch. No project writes or arbitrary output paths are exposed.
pub(super) fn start(manager: Models, token: String) -> Result<()> {
    let listener = TcpListener::bind(("127.0.0.1", 0))?;
    let address = listener.local_addr()?.to_string();
    std::thread::Builder::new()
        .name("model-bridge".into())
        .spawn(move || {
            for mut socket in listener.incoming().flatten() {
                let _ = socket.set_write_timeout(Some(Duration::from_secs(2)));
                let response = match handle(&manager, &token, &mut socket) {
                    Ok(v) => json!({"ok":true,"result":v}),
                    Err(e) => {
                        json!({"ok":false,"error":{"code":"model_request","message":e.to_string()}})
                    }
                };
                let _ = socket.write_all(response.to_string().as_bytes());
            }
        })?;
    std::env::set_var("REIDOM_MODELS_ENDPOINT", address);
    Ok(())
}
fn handle(manager: &Models, token: &str, socket: &mut TcpStream) -> Result<Value> {
    socket.set_read_timeout(Some(Duration::from_secs(2)))?;
    let mut buf = Vec::new();
    socket.take(32769).read_to_end(&mut buf)?;
    ensure!(buf.len() <= 32768, "Request too large");
    let input: Value = serde_json::from_slice(&buf)?;
    ensure!(
        !token.is_empty() && input["_token"].as_str() == Some(token),
        "Unauthorized"
    );
    manager.dispatch(serde_json::from_value(input["request"].clone())?)
}
