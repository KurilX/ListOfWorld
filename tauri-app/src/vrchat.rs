use base64::Engine;
use rand::Rng;
use reqwest::{header, Client, Method, Response};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::Semaphore;

use crate::scraper::UA;
use crate::store::{now_iso, Store, VrchatCreds};

const API: &str = "https://api.vrchat.cloud/api/1";
const REGION_POOL: &[&str] = &["us", "use", "eu", "jp"];

fn pick_cookie(res: &Response, name: &str) -> Option<String> {
    let prefix = format!("{name}=");
    for val in res.headers().get_all(header::SET_COOKIE).iter() {
        if let Ok(s) = val.to_str() {
            if let Some(rest) = s.strip_prefix(&prefix) {
                if let Some(tok) = rest.split(';').next() {
                    if !tok.is_empty() {
                        return Some(tok.to_string());
                    }
                }
            }
        }
    }
    None
}

fn get_creds(store: &Store) -> Option<VrchatCreds> {
    store.read(|db| db.settings.vrchat.clone())
}

fn save_creds(store: &Store, creds: Option<VrchatCreds>) {
    store.write(|db| {
        db.settings.vrchat = creds;
    });
}

async fn api_fetch(
    client: &Client,
    store: &Store,
    method: Method,
    path: &str,
    reauth: bool,
) -> Result<Response, String> {
    let creds = get_creds(store).ok_or_else(|| "未登录 VRChat 账号".to_string())?;
    let auth_cookie = creds
        .auth_cookie
        .clone()
        .ok_or_else(|| "未登录 VRChat 账号".to_string())?;

    let build_cookie = |c: &str| {
        if let Some(ref tf) = creds.two_factor_auth {
            format!("auth={c}; twoFactorAuth={tf}")
        } else {
            format!("auth={c}")
        }
    };

    let url = format!("{API}{path}");
    let mut res = client
        .request(method.clone(), &url)
        .header("User-Agent", UA)
        .header("Accept", "application/json")
        .header(header::COOKIE, build_cookie(&auth_cookie))
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .map_err(|e| format!("网络请求失败: {e}"))?;

    if res.status().as_u16() == 401 && reauth {
        if let Some(ref tf) = creds.two_factor_auth {
            res = client
                .request(method, &url)
                .header("User-Agent", UA)
                .header("Accept", "application/json")
                .header(header::COOKIE, build_cookie(tf))
                .timeout(Duration::from_secs(20))
                .send()
                .await
                .map_err(|e| format!("网络请求失败: {e}"))?;
        }
    }
    Ok(res)
}

pub async fn login(
    client: &Client,
    store: &Store,
    username: &str,
    password: &str,
) -> Result<Value, String> {
    let basic = base64::engine::general_purpose::STANDARD.encode(format!("{username}:{password}"));
    let res = client
        .get(format!("{API}/auth/user"))
        .header("User-Agent", UA)
        .header("Accept", "application/json")
        .header(header::AUTHORIZATION, format!("Basic {basic}"))
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .map_err(|e| format!("网络请求失败: {e}"))?;

    let status = res.status().as_u16();
    let auth_cookie = pick_cookie(&res, "auth");
    let body: Value = res.json().await.unwrap_or_else(|_| json!({}));

    if status == 401 {
        let msg = body
            .pointer("/error/message")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        return Err(if msg.contains("Invalid") {
            "账号或密码错误".to_string()
        } else {
            "登录被拒绝，请稍后再试".to_string()
        });
    }

    if let Some(factors) = body.get("requiresTwoFactorAuth").and_then(|v| v.as_array()) {
        let f_list: Vec<String> = factors
            .iter()
            .filter_map(|x| x.as_str().map(str::to_string))
            .collect();
        save_creds(
            store,
            Some(VrchatCreds {
                username: username.to_string(),
                auth_cookie,
                two_factor_auth: None,
                factors: Some(f_list.clone()),
                saved_at: Some(now_iso()),
            }),
        );
        return Ok(json!({ "requiresTwoFactorAuth": true, "factors": f_list }));
    }

    if !(200..300).contains(&status) {
        let msg = body
            .pointer("/error/message")
            .and_then(|v| v.as_str())
            .map(str::to_string)
            .unwrap_or_else(|| format!("登录失败 (HTTP {status})"));
        return Err(msg);
    }

    let cookie = auth_cookie.ok_or_else(|| "登录响应中未拿到凭证".to_string())?;
    save_creds(
        store,
        Some(VrchatCreds {
            username: username.to_string(),
            auth_cookie: Some(cookie),
            two_factor_auth: None,
            factors: None,
            saved_at: Some(now_iso()),
        }),
    );
    let display_name = body
        .get("displayName")
        .and_then(|v| v.as_str())
        .unwrap_or(username);
    Ok(json!({ "ok": true, "username": username, "displayName": display_name }))
}

pub async fn verify_2fa(client: &Client, store: &Store, code: &str) -> Result<Value, String> {
    let creds = get_creds(store).ok_or_else(|| "登录状态丢失，请重新登录".to_string())?;
    let auth_cookie = creds
        .auth_cookie
        .clone()
        .ok_or_else(|| "登录状态丢失，请重新登录".to_string())?;

    let factor = creds
        .factors
        .as_ref()
        .and_then(|v| v.first())
        .map(String::as_str)
        .unwrap_or("totp");

    let endpoint = match factor {
        "emailOtp" => "/auth/twofactorauth/emailotp/verify",
        "otp" => "/auth/twofactorauth/otpverify",
        _ => "/auth/twofactorauth/totpverify",
    };

    let res = client
        .post(format!("{API}{endpoint}"))
        .header("User-Agent", UA)
        .header("Content-Type", "application/json")
        .header("Accept", "application/json")
        .header(header::COOKIE, format!("auth={auth_cookie}"))
        .json(&json!({ "code": code.trim() }))
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .map_err(|e| format!("网络请求失败: {e}"))?;

    let ok = res.status().is_success();
    let tfa_cookie = pick_cookie(&res, "twoFactorAuth");
    let body: Value = res.json().await.unwrap_or_else(|_| json!({}));

    if !ok || tfa_cookie.is_none() {
        let msg = body
            .pointer("/error/message")
            .and_then(|v| v.as_str())
            .unwrap_or("验证码错误或已过期");
        return Err(msg.to_string());
    }

    save_creds(
        store,
        Some(VrchatCreds {
            two_factor_auth: tfa_cookie,
            factors: None,
            ..creds
        }),
    );
    Ok(json!({ "ok": true }))
}

pub async fn logout(client: &Client, store: &Store) {
    if let Some(creds) = get_creds(store) {
        if let Some(cookie) = creds.auth_cookie {
            let _ = client
                .put(format!("{API}/logout"))
                .header("User-Agent", UA)
                .header("Accept", "application/json")
                .header(header::COOKIE, format!("auth={cookie}"))
                .timeout(Duration::from_secs(10))
                .send()
                .await;
        }
    }
    save_creds(store, None);
}

pub async fn status(client: &Client, store: &Store) -> Value {
    let creds = match get_creds(store) {
        Some(c) if c.auth_cookie.is_some() => c,
        _ => return json!({ "loggedIn": false }),
    };
    match api_fetch(client, store, Method::GET, "/auth/user", true).await {
        Ok(res) => {
            if res.status().as_u16() == 401 {
                save_creds(store, None);
                return json!({ "loggedIn": false, "expired": true });
            }
            let body: Value = res.json().await.unwrap_or_else(|_| json!({}));
            let display_name = body
                .get("displayName")
                .and_then(|v| v.as_str())
                .unwrap_or(&creds.username);
            let avatar_url = body
                .get("currentAvatarThumbnailImageUrl")
                .or_else(|| body.get("currentAvatarImageUrl"))
                .and_then(|v| v.as_str());
            json!({
                "loggedIn": true,
                "username": creds.username,
                "displayName": display_name,
                "userId": body.get("id").and_then(|v| v.as_str()),
                "avatarUrl": avatar_url,
                "avatarImageUrl": body.get("currentAvatarImageUrl").and_then(|v| v.as_str())
            })
        }
        Err(_) => json!({ "loggedIn": false, "networkError": true }),
    }
}

pub async fn list_favorites(client: &Client, store: &Store) -> Result<Value, String> {
    let mut all: Vec<Value> = Vec::new();
    let mut offset = 0usize;
    while offset < 1000 {
        let path = format!("/favorites?type=world&n=50&offset={offset}");
        let res = api_fetch(client, store, Method::GET, &path, true).await?;
        if res.status().as_u16() == 401 {
            save_creds(store, None);
            return Err("VRChat 登录已过期，请重新登录".to_string());
        }
        if !res.status().is_success() {
            let status = res.status().as_u16();
            let body: Value = res.json().await.unwrap_or_else(|_| json!({}));
            let msg = body
                .pointer("/error/message")
                .and_then(|v| v.as_str())
                .map(str::to_string)
                .unwrap_or_else(|| format!("拉取收藏失败 (HTTP {status})"));
            return Err(msg);
        }
        let arr: Vec<Value> = res.json().await.unwrap_or_default();
        let len = arr.len();
        if len == 0 {
            break;
        }
        all.extend(arr);
        if len < 50 {
            break;
        }
        offset += 50;
    }

    let mut display_names: HashMap<String, String> = HashMap::new();
    if let Ok(g_res) = api_fetch(client, store, Method::GET, "/favorite/groups?type=world", true).await {
        if g_res.status().is_success() {
            if let Ok(g_arr) = g_res.json::<Vec<Value>>().await {
                for g in g_arr {
                    if let Some(name) = g.get("name").and_then(|v| v.as_str()) {
                        let dn = g
                            .get("displayName")
                            .and_then(|v| v.as_str())
                            .unwrap_or(name);
                        display_names.insert(name.to_string(), dn.to_string());
                    }
                }
            }
        }
    }

    let mut order_keys: Vec<String> = Vec::new();
    let mut by_group: HashMap<String, Vec<String>> = HashMap::new();
    for f in &all {
        let key = f
            .get("tags")
            .and_then(|v| v.as_array())
            .and_then(|a| a.first())
            .and_then(|v| v.as_str())
            .unwrap_or("ungrouped")
            .to_string();
        if !by_group.contains_key(&key) {
            order_keys.push(key.clone());
        }
        if let Some(fid) = f.get("favoriteId").and_then(|v| v.as_str()) {
            by_group.entry(key).or_default().push(fid.to_string());
        }
    }

    let groups: Vec<Value> = order_keys
        .into_iter()
        .map(|key| {
            let ids = by_group.remove(&key).unwrap_or_default();
            let count = ids.len();
            let mut seen = HashSet::new();
            let unique_ids: Vec<String> = ids
                .into_iter()
                .filter(|id| seen.insert(id.clone()))
                .collect();
            json!({
                "key": key,
                "name": display_names.get(&key).cloned().unwrap_or_else(|| key.clone()),
                "count": count,
                "worldIds": unique_ids
            })
        })
        .collect();

    Ok(json!({ "total": all.len(), "groups": groups }))
}

pub async fn search_worlds(
    client: &Client,
    store: &Arc<Store>,
    search: &str,
    sort: &str,
    order: &str,
    n: i64,
    offset: i64,
    release_status: &str,
) -> Result<Value, String> {
    let n = n.clamp(1, 50);
    let offset = offset.max(0);
    let qs = {
        let mut params = url::form_urlencoded::Serializer::new(String::new());
        if !search.is_empty() {
            params.append_pair("search", search);
        }
        if !sort.is_empty() {
            params.append_pair("sort", sort);
        }
        if !release_status.is_empty() {
            params.append_pair("releaseStatus", release_status);
        }
        params.append_pair("order", order);
        params.append_pair("n", &n.to_string());
        params.append_pair("offset", &offset.to_string());
        params.finish()
    };

    let res = api_fetch(client, store, Method::GET, &format!("/worlds?{qs}"), true).await?;
    let status = res.status().as_u16();
    if status == 401 {
        save_creds(store, None);
        return Err("VRChat 登录已过期，请重新登录".to_string());
    }
    if status == 403 {
        let body: Value = res.json().await.unwrap_or_else(|_| json!({}));
        let msg = body
            .pointer("/error/message")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        if msg.contains("gone too far") || msg.contains("pagination") {
            return Ok(json!([]));
        }
        return Err(if msg.is_empty() {
            "搜索被拒绝 (HTTP 403)".to_string()
        } else {
            msg.to_string()
        });
    }
    if !res.status().is_success() {
        let body: Value = res.json().await.unwrap_or_else(|_| json!({}));
        let msg = body
            .pointer("/error/message")
            .and_then(|v| v.as_str())
            .map(str::to_string)
            .unwrap_or_else(|| format!("搜索失败 (HTTP {status})"));
        return Err(msg);
    }

    let mut arr: Vec<Value> = res.json().await.unwrap_or_default();

    // 并发 6 补齐 description
    let sem = Arc::new(Semaphore::new(6));
    let mut handles = Vec::new();
    for (idx, w) in arr.iter().enumerate() {
        let has_desc = w
            .get("description")
            .and_then(|v| v.as_str())
            .map(|s| !s.is_empty())
            .unwrap_or(false);
        if has_desc {
            continue;
        }
        if let Some(id) = w.get("id").and_then(|v| v.as_str()).map(str::to_string) {
            let client = client.clone();
            let store = Arc::clone(store);
            let sem = Arc::clone(&sem);
            handles.push(tokio::spawn(async move {
                let _permit = sem.acquire().await.ok()?;
                let r = api_fetch(&client, &store, Method::GET, &format!("/worlds/{id}"), true)
                    .await
                    .ok()?;
                if !r.status().is_success() {
                    return None;
                }
                let d: Value = r.json().await.ok()?;
                let desc = d.get("description").and_then(|v| v.as_str())?;
                if desc.is_empty() {
                    return None;
                }
                Some((idx, desc.to_string()))
            }));
        }
    }

    for h in handles {
        if let Ok(Some((idx, desc))) = h.await {
            if let Some(obj) = arr.get_mut(idx).and_then(|v| v.as_object_mut()) {
                obj.insert("description".to_string(), Value::String(desc));
            }
        }
    }

    let out: Vec<Value> = arr
        .into_iter()
        .map(|w| {
            let id = w.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let img = w
                .get("imageUrl")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .or_else(|| w.get("thumbnailImageUrl").and_then(|v| v.as_str()))
                .unwrap_or("");
            json!({
                "worldId": id,
                "worldUrl": format!("https://vrchat.com/world/{id}"),
                "name": w.get("name").and_then(|v| v.as_str()).unwrap_or(id),
                "description": w.get("description").and_then(|v| v.as_str()).unwrap_or(""),
                "imageUrl": img,
                "authorName": w.get("authorName").and_then(|v| v.as_str()).unwrap_or(""),
                "capacity": w.get("capacity").and_then(|v| v.as_i64()),
                "occupancy": w.get("occupancy").and_then(|v| v.as_i64()).unwrap_or(0),
                "heat": w.get("heat").and_then(|v| v.as_i64()),
                "labs": w.get("labsPublicationDate").map(|v| !v.is_null()).unwrap_or(false),
                "releaseStatus": if w.get("releaseStatus").and_then(|v| v.as_str()) == Some("private") { "private" } else { "public" },
                "tags": w.get("tags").and_then(|v| v.as_array()).cloned().unwrap_or_default()
            })
        })
        .collect();

    Ok(Value::Array(out))
}

fn synthetic_instance_id() -> String {
    let mut rng = rand::thread_rng();
    let num: u32 = rng.gen_range(10000..100000);
    let region = REGION_POOL[rng.gen_range(0..REGION_POOL.len())];
    format!("{num}~region({region})")
}

pub async fn resolve_launch_location(
    client: &Client,
    store: &Store,
    world_id: &str,
) -> (String, String, &'static str) {
    let fallback = || {
        let inst = synthetic_instance_id();
        (format!("{world_id}:{inst}"), inst, "synthetic")
    };

    if get_creds(store).and_then(|c| c.auth_cookie).is_none() {
        return fallback();
    }

    let Ok(res) = api_fetch(client, store, Method::GET, &format!("/worlds/{world_id}"), true).await
    else {
        return fallback();
    };
    if !res.status().is_success() {
        return fallback();
    }
    let Ok(body) = res.json::<Value>().await else {
        return fallback();
    };
    let Some(list) = body.get("instances").and_then(|v| v.as_array()) else {
        return fallback();
    };
    let mut best: Option<(String, i64)> = None;
    for it in list {
        if let Some(arr) = it.as_array() {
            if let Some(inst) = arr.first().and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                let occ = arr.get(1).and_then(|v| v.as_i64()).unwrap_or(0);
                if best.as_ref().map(|b| occ > b.1).unwrap_or(true) {
                    best = Some((inst.to_string(), occ));
                }
            }
        }
    }
    match best {
        Some((inst, _)) => (format!("{world_id}:{inst}"), inst, "live"),
        None => fallback(),
    }
}
