pub mod portable;
use semver::Version;
use serde_json::{json, Value};
use std::{
    io::Read,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

const API: &str = "https://api.github.com/repos/kouryu339/reidom/releases";
pub const RELEASES: &str = "https://github.com/kouryu339/reidom/releases";

fn report(current: &str, release: &Value, preview: bool) -> Result<Value, String> {
    if release["draft"] != false || release["prerelease"] != preview {
        return Err("Unexpected release channel".into());
    }
    let tag = release["tag_name"].as_str().ok_or("Missing release tag")?;
    let latest = Version::parse(tag.strip_prefix('v').unwrap_or(tag)).map_err(|e| e.to_string())?;
    let installed = Version::parse(current).map_err(|e| e.to_string())?;
    if !preview && !latest.pre.is_empty() {
        return Err("Unexpected pre-release tag".into());
    }
    Ok(json!({
        "current": current, "latest": latest.to_string(),
        "update_available": latest.cmp_precedence(&installed).is_gt(),
        "release_url": format!("{RELEASES}/tag/{tag}"), "prerelease":preview,
        "checked_at": SystemTime::now().duration_since(UNIX_EPOCH).map_err(|e|e.to_string())?.as_secs()
    }))
}

/// Blocking: call from a worker, never the UI or audio thread.
pub fn check(current: &str) -> Result<Value, String> {
    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(10))
        .user_agent(format!("Reidom/{current}"))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| e.to_string())?;
    let latest = client
        .get(format!("{API}/latest"))
        .send()
        .map_err(|e| e.to_string())?;
    if latest.status() != reqwest::StatusCode::NOT_FOUND {
        return report(current, &decode(latest)?, false);
    }
    let releases = decode(client.get(API).send().map_err(|e| e.to_string())?)?;
    let preview = releases
        .as_array()
        .ok_or("Invalid releases list")?
        .iter()
        .filter(|r| r["draft"] == false && r["prerelease"] == true)
        .max_by_key(|r| r["published_at"].as_str())
        .ok_or("No published release found")?;
    report(current, preview, true)
}

fn decode(response: reqwest::blocking::Response) -> Result<Value, String> {
    let response = response.error_for_status().map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    response
        .take(2_000_000)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    serde_json::from_slice(&bytes).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stable_releases_only() {
        let mut release = json!({"tag_name":"v0.10.0","draft":false,"prerelease":false});
        for (current, expected) in [
            ("0.9.9", true),
            ("0.10.0-rc.1", true),
            ("0.10.0+dev", false),
            ("1.0.0", false),
        ] {
            assert_eq!(
                report(current, &release, false).unwrap()["update_available"],
                expected
            );
        }
        for field in ["draft", "prerelease"] {
            release[field] = json!(true);
            assert!(report("0.1.0", &release, false).is_err());
            release[field] = json!(false);
        }
        for tag in ["bad", "1.0.0-beta"] {
            release["tag_name"] = json!(tag);
            assert!(report("0.1.0", &release, false).is_err());
        }
        release["prerelease"] = json!(true);
        assert_eq!(report("0.1.0", &release, true).unwrap()["prerelease"], true);
    }
}
