//! Slack desktop-web integration in an isolated provider session.
use url::Url;

pub(crate) const APP: &str = "https://app.slack.com/";

pub(crate) fn browser_url(saved_url: &str) -> Option<Url> {
    crate::providers::ProviderId::Slack
        .validate_url(saved_url)
        .ok()
        .and_then(|value| Url::parse(&value).ok())
        .and_then(|url| Url::parse(&url.origin().ascii_serialization()).ok())
        .map(|url| crate::providers::ProviderId::Slack.entry_url(url))
}

#[cfg(any(target_os = "macos", test))]
pub(crate) fn macos_user_agent(webkit_build: &str) -> Option<String> {
    // Match production WebKit engineering branches in Apple's Safari release notes.
    // The first two digits select the macOS deployment, the remainder identifies WebKit.
    let fields = webkit_build.split('.').collect::<Vec<_>>();
    if !(3..=6).contains(&fields.len())
        || fields[0].len() != 5
        || !fields
            .iter()
            .all(|s| !s.is_empty() && s.len() <= 5 && s.bytes().all(|b| b.is_ascii_digit()))
    {
        return None;
    }
    let (platform, engine) = fields[0].split_at(2);
    if !matches!(platform, "19" | "20" | "21" | "22") {
        return None;
    }
    let version = match (engine, fields[1], fields[2]) {
        ("622", "1", "22") => "26.0",
        ("622", "2", "11") => "26.1",
        ("623", "1", "14") => "26.2",
        ("623", "2", "7") => "26.3",
        ("624", "1", "16") => "26.4",
        ("624", "2", "5") => "26.5",
        ("624", "4", "5") => "26.6",
        ("625", "1", "29") => "27.0", // 27 and 27.1 share this branch. Use the lower version.
        ("625", "2", "8") => "27.2",
        _ => return None,
    };
    Some(format!("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/{version} Safari/605.1.15 ChatPlus/WKWebView"))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "the native macOS smoke explicitly requests this receipt"]
    fn write_hosted_runtime_identity() {
        let build = tauri::webview_version().unwrap();
        let receipt =
            serde_json::json!({"webKitBuild": build, "selectedUA": macos_user_agent(&build)});
        std::fs::write(
            std::env::var_os("CHATPLUS_QA_SLACK_RECEIPT").unwrap(),
            serde_json::to_vec(&receipt).unwrap(),
        )
        .unwrap();
    }

    #[test]
    fn only_a_reviewed_production_branch_receives_a_browser_version() {
        for (build, version) in [
            ("20622.1.22", "26.0"),
            ("21624.1.16.11.3", "26.4"),
            ("22625.1.29.2", "27.0"),
        ] {
            let ua = macos_user_agent(build).unwrap();
            assert!(ua.contains(&format!("Version/{version} Safari/")));
            assert!(ua.ends_with("ChatPlus/WKWebView"));
        }
        for build in [
            "",
            "605.1.15",
            "26.4",
            "19619.1.20",
            "22625.2.9",
            "21624.1.16+",
            "99999.0.0",
            "20622.a.22",
            "20622.1.22.",
        ] {
            assert!(macos_user_agent(build).is_none());
        }
    }

    #[test]
    fn browser_fallback_only_opens_the_saved_slack_origin() {
        assert_eq!(
            browser_url("https://team.slack.com/client/example")
                .unwrap()
                .as_str(),
            "https://team.slack.com/"
        );
        assert_eq!(
            browser_url(APP).unwrap().as_str(),
            "https://app.slack.com/client/"
        );
        assert!(browser_url("https://slack.com.example/signin").is_none());
        assert!(browser_url("https://team.slack.com/signin?state=private").is_none());
    }
}
