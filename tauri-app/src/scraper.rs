use once_cell::sync::Lazy;
use regex::Regex;
use serde::Serialize;
use serde_json::Value;
use std::time::Duration;

static UUID_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)(?:wrld|world)_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
        .unwrap()
});
static URL_ID_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)vrchat\.com/(?:world|home/world)/((?:wrld|world)_[\w-]+)").unwrap()
});
static BARE_ID_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"^(?:wrld|world)_[\w-]+$").unwrap());

pub const UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) WorldCollection/0.2";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScrapedWorld {
    pub world_id: String,
    pub world_url: String,
    pub name: Option<String>,
    pub description: Option<String>,
    pub image_url: Option<String>,
    pub author_name: Option<String>,
    pub capacity: Option<i64>,
    pub tags: Vec<String>,
    pub release_status: Option<String>,
    pub source: Option<String>,
}

pub fn parse_world_id(input: &str) -> Option<String> {
    let s = input.trim();
    if s.is_empty() {
        return None;
    }
    if let Some(m) = UUID_RE.find(s) {
        return Some(m.as_str().to_string());
    }
    if let Some(cap) = URL_ID_RE.captures(s) {
        return cap.get(1).map(|m| m.as_str().to_string());
    }
    if BARE_ID_RE.is_match(s) {
        return Some(s.to_string());
    }
    None
}

fn decode_entities(s: &str) -> String {
    s.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&#x27;", "'")
}

fn pick_meta(html: &str, prop: &str) -> Option<String> {
    let p1 = format!(
        r#"(?i)<meta[^>]+(?:property|name)=["']{prop}["'][^>]+content=["']([^"']+)["']"#
    );
    let p2 = format!(
        r#"(?i)<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']{prop}["']"#
    );
    if let Ok(re1) = Regex::new(&p1) {
        if let Some(c) = re1.captures(html) {
            return c.get(1).map(|m| decode_entities(m.as_str()));
        }
    }
    if let Ok(re2) = Regex::new(&p2) {
        if let Some(c) = re2.captures(html) {
            return c.get(1).map(|m| decode_entities(m.as_str()));
        }
    }
    None
}

pub async fn fetch_world_info(client: &reqwest::Client, input: &str) -> Result<ScrapedWorld, String> {
    let world_id = parse_world_id(input).ok_or_else(|| {
        "无法识别世界 ID。请粘贴形如 https://vrchat.com/world/wrld_xxx 的链接或 wrld_ 开头的世界 ID".to_string()
    })?;

    let mut result = ScrapedWorld {
        world_url: format!("https://vrchat.com/world/{world_id}"),
        world_id: world_id.clone(),
        name: None,
        description: None,
        image_url: None,
        author_name: None,
        capacity: None,
        tags: Vec::new(),
        release_status: None,
        source: None,
    };

    // 1) 官方 API（匿名可读）
    let api_url = format!("https://api.vrchat.cloud/api/1/worlds/{world_id}");
    if let Ok(res) = client
        .get(&api_url)
        .header("User-Agent", UA)
        .header("Accept", "application/json, text/plain, */*")
        .timeout(Duration::from_secs(15))
        .send()
        .await
    {
        if res.status().is_success() {
            if let Ok(api) = res.json::<Value>().await {
                if let Some(name) = api.get("name").and_then(|v| v.as_str()) {
                    if !name.is_empty() {
                        result.name = Some(name.to_string());
                        result.description = api
                            .get("description")
                            .and_then(|v| v.as_str())
                            .filter(|s| !s.is_empty())
                            .map(str::to_string);
                        result.image_url = api
                            .get("imageUrl")
                            .and_then(|v| v.as_str())
                            .filter(|s| !s.is_empty())
                            .or_else(|| {
                                api.get("thumbnailImageUrl")
                                    .and_then(|v| v.as_str())
                                    .filter(|s| !s.is_empty())
                            })
                            .map(str::to_string);
                        result.author_name = api
                            .get("authorName")
                            .and_then(|v| v.as_str())
                            .filter(|s| !s.is_empty())
                            .map(str::to_string);
                        result.capacity = api.get("capacity").and_then(|v| v.as_i64());
                        result.tags = api
                            .get("tags")
                            .and_then(|v| v.as_array())
                            .map(|arr| {
                                arr.iter()
                                    .filter_map(|t| t.as_str().map(str::to_string))
                                    .collect()
                            })
                            .unwrap_or_default();
                        result.release_status = Some(
                            if api.get("releaseStatus").and_then(|v| v.as_str()) == Some("private") {
                                "private".to_string()
                            } else {
                                "public".to_string()
                            },
                        );
                        result.source = Some("vrchat-api".to_string());
                        return Ok(result);
                    }
                }
            }
        }
    }

    // 2) 回退：爬官网 HTML meta
    if let Ok(res) = client
        .get(&result.world_url)
        .header("User-Agent", UA)
        .header("Accept", "text/html,*/*")
        .timeout(Duration::from_secs(15))
        .send()
        .await
    {
        if res.status().is_success() {
            if let Ok(html) = res.text().await {
                let title_re = Regex::new(r"(?i)<title[^>]*>([^<]+)</title>").ok();
                let title = title_re
                    .and_then(|re| re.captures(&html))
                    .and_then(|c| c.get(1))
                    .map(|m| decode_entities(m.as_str()));
                result.name = pick_meta(&html, "og:title").or(title).or_else(|| Some(world_id.clone()));
                result.description = pick_meta(&html, "og:description")
                    .or_else(|| pick_meta(&html, "description"));
                result.image_url = pick_meta(&html, "og:image");
                result.source = Some("vrchat-web".to_string());
            }
        }
    }

    if result.name.is_none() {
        return Err(format!(
            "抓取失败：无法从 VRChat 获取「{world_id}」的信息（网络或页面变动），可保存后手动补全"
        ));
    }
    Ok(result)
}
