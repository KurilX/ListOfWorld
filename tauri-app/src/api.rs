use axum::{
    extract::{Path as AxumPath, Query, State},
    http::{StatusCode, Uri},
    response::{IntoResponse, Response},
    routing::{get, patch, post},
    Json, Router,
};
use chrono::{Duration as ChronoDuration, Utc};
use once_cell::sync::Lazy;
use percent_encoding::{utf8_percent_encode, AsciiSet, CONTROLS};
use regex::Regex;
use reqwest::Client;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tower_http::services::{ServeDir, ServeFile};

use crate::logger::Logger;
use crate::scraper::{fetch_world_info, parse_world_id};
use crate::store::{gen_id, now_iso, settings_public_json, Group, Store, WorldEntry, WorldList};
use crate::vrchat;

// Match server/index.js: only encode & ? # + % and whitespace; keep : and ~ ( )
const LAUNCH_LOC_ENCODE: &AsciiSet = &CONTROLS
    .add(b' ')
    .add(b'&')
    .add(b'?')
    .add(b'#')
    .add(b'+')
    .add(b'%');

static BULK_ID_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?:wrld|world)_[\w-]+").unwrap());

#[derive(Clone)]
pub struct AppState {
    pub store: Arc<Store>,
    pub logger: Arc<Logger>,
    pub http: Client,
    pub dist_dir: PathBuf,
}

fn json_err(status: StatusCode, msg: impl Into<String>) -> Response {
    (status, Json(json!({ "error": msg.into() }))).into_response()
}

pub fn build_router(state: AppState) -> Router {
    let index_file = state.dist_dir.join("index.html");
    let static_service = ServeDir::new(&state.dist_dir).not_found_service(ServeFile::new(index_file));

    Router::new()
        // settings
        .route("/api/settings", get(get_settings).patch(patch_settings))
        // lists
        .route("/api/lists", get(list_lists).post(create_list))
        .route("/api/lists/:id", patch(rename_list).delete(delete_list))
        .route("/api/lists/:id/groups", post(create_group))
        .route(
            "/api/lists/:id/groups/:gid",
            patch(rename_group).delete(delete_group),
        )
        // worlds
        .route("/api/worlds", get(list_worlds).post(create_world))
        .route("/api/fetch-preview", post(fetch_preview))
        .route("/api/worlds/import-bulk", post(import_bulk))
        .route("/api/worlds/import-favorites", post(import_favorites))
        .route("/api/worlds/:id", patch(update_world).delete(delete_world))
        .route("/api/worlds/:id/refresh", post(refresh_world))
        // vrchat
        .route("/api/vrchat/launch-url", post(launch_url))
        .route("/api/vrchat/favorites", get(get_favorites))
        .route("/api/vrchat/status", get(vrchat_status))
        .route("/api/vrchat/login", post(vrchat_login))
        .route("/api/vrchat/2fa", post(vrchat_2fa))
        .route("/api/vrchat/logout", post(vrchat_logout))
        .route("/api/vrchat/search", get(vrchat_search))
        // logs
        .route("/api/logs/client", post(logs_client))
        .route("/api/logs/info", get(logs_info))
        .route("/api/logs/reveal", post(logs_reveal))
        .route("/api/logs/recent", get(logs_recent))
        // api 404 fallback
        .route("/api/*rest", get(api_not_found).post(api_not_found).patch(api_not_found).delete(api_not_found))
        .fallback_service(static_service)
        .with_state(state)
}

async fn api_not_found(_uri: Uri) -> Response {
    json_err(StatusCode::NOT_FOUND, "接口不存在")
}

// ---------- settings ----------
async fn get_settings(State(s): State<AppState>) -> Response {
    let body = s
        .store
        .read(|db| settings_public_json(db, s.store.data_dir()));
    Json(body).into_response()
}

async fn patch_settings(State(s): State<AppState>, Json(body): Json<Value>) -> Response {
    let res = s.store.write_conditional(|db| {
        let mut changed = false;
        if let Some(cap) = body.get("capture").and_then(|v| v.as_object()) {
            let mut next = db.settings.capture.clone();
            if let Some(v) = cap.get("enabled").and_then(|v| v.as_bool()) {
                next.enabled = v;
            }
            if let Some(v) = cap.get("clipboard").and_then(|v| v.as_bool()) {
                next.clipboard = v;
            }
            if let Some(v) = cap.get("browser").and_then(|v| v.as_bool()) {
                next.browser = v;
            }
            if let Some(v) = cap.get("autoImport").and_then(|v| v.as_bool()) {
                next.auto_import = v;
            }
            if let Some(v) = cap.get("followView").and_then(|v| v.as_bool()) {
                next.follow_view = v;
            }
            if let Some(lid) = cap.get("listId").and_then(|v| v.as_str()) {
                if !lid.is_empty() && !db.lists.iter().any(|l| l.id == lid) {
                    return (false, Err((StatusCode::BAD_REQUEST, "目标列表不存在".to_string())));
                }
                next.list_id = lid.to_string();
            }
            if let Some(gid_val) = cap.get("groupId") {
                let gid = gid_val
                    .as_str()
                    .filter(|st| !st.is_empty())
                    .map(str::to_string);
                if let Some(ref g) = gid {
                    let target_lid = if next.list_id.is_empty() {
                        db.lists.first().map(|l| l.id.as_str()).unwrap_or("")
                    } else {
                        next.list_id.as_str()
                    };
                    let ok = db
                        .lists
                        .iter()
                        .find(|l| l.id == target_lid)
                        .map(|l| l.groups.iter().any(|grp| grp.id == *g))
                        .unwrap_or(false);
                    if !ok {
                        return (false, Err((StatusCode::BAD_REQUEST, "目标子分组不存在".to_string())));
                    }
                }
                next.group_id = gid;
            }
            db.settings.capture = next;
            changed = true;
        }
        if let Some(svr) = body.get("steamvr").and_then(|v| v.as_object()) {
            if let Some(v) = svr.get("closeWithSteamVR").and_then(|v| v.as_bool()) {
                db.settings.steamvr.close_with_steam_vr = v;
                changed = true;
            }
        }
        (
            changed,
            Ok(json!({
                "capture": db.settings.capture,
                "steamvr": { "closeWithSteamVR": db.settings.steamvr.close_with_steam_vr }
            })),
        )
    });

    match res {
        Ok(val) => Json(val).into_response(),
        Err((code, msg)) => json_err(code, msg),
    }
}

// ---------- lists ----------
async fn list_lists(State(s): State<AppState>) -> Response {
    let lists = s.store.read(|db| db.lists.clone());
    Json(lists).into_response()
}

async fn create_list(State(s): State<AppState>, Json(body): Json<Value>) -> Response {
    let name = body
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if name.is_empty() {
        return json_err(StatusCode::BAD_REQUEST, "列表名称不能为空");
    }
    let list = WorldList {
        id: gen_id("l"),
        name,
        created_at: now_iso(),
        groups: Vec::new(),
    };
    s.store.write(|db| db.lists.push(list.clone()));
    (StatusCode::CREATED, Json(list)).into_response()
}

async fn rename_list(
    State(s): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(body): Json<Value>,
) -> Response {
    let name = body
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if name.is_empty() {
        return json_err(StatusCode::BAD_REQUEST, "列表名称不能为空");
    }
    let res = s.store.write_conditional(|db| {
        if let Some(l) = db.lists.iter_mut().find(|l| l.id == id) {
            l.name = name;
            (true, Some(l.clone()))
        } else {
            (false, None)
        }
    });
    match res {
        Some(l) => Json(l).into_response(),
        None => json_err(StatusCode::NOT_FOUND, "列表不存在"),
    }
}

async fn delete_list(State(s): State<AppState>, AxumPath(id): AxumPath<String>) -> Response {
    let res = s.store.write_conditional(|db| {
        let Some(idx) = db.lists.iter().position(|l| l.id == id) else {
            return (false, Err((StatusCode::NOT_FOUND, "列表不存在")));
        };
        if db.lists.len() <= 1 {
            return (false, Err((StatusCode::BAD_REQUEST, "至少保留一个列表")));
        }
        let removed = db.lists.remove(idx);
        db.worlds.retain(|w| w.list_id != removed.id);
        (true, Ok(()))
    });
    match res {
        Ok(()) => Json(json!({ "ok": true })).into_response(),
        Err((code, msg)) => json_err(code, msg),
    }
}

async fn create_group(
    State(s): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(body): Json<Value>,
) -> Response {
    let name = body
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if name.is_empty() {
        return json_err(StatusCode::BAD_REQUEST, "分组名称不能为空");
    }
    let res = s.store.write_conditional(|db| {
        let Some(list) = db.lists.iter_mut().find(|l| l.id == id) else {
            return (false, Err((StatusCode::NOT_FOUND, "列表不存在")));
        };
        if list.groups.iter().any(|g| g.name == name) {
            return (false, Err((StatusCode::CONFLICT, "同名分组已存在")));
        }
        let group = Group {
            id: gen_id("g"),
            name,
            created_at: now_iso(),
        };
        list.groups.push(group.clone());
        (true, Ok(group))
    });
    match res {
        Ok(g) => (StatusCode::CREATED, Json(g)).into_response(),
        Err((code, msg)) => json_err(code, msg),
    }
}

async fn rename_group(
    State(s): State<AppState>,
    AxumPath((id, gid)): AxumPath<(String, String)>,
    Json(body): Json<Value>,
) -> Response {
    let name = body
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if name.is_empty() {
        return json_err(StatusCode::BAD_REQUEST, "分组名称不能为空");
    }
    let res = s.store.write_conditional(|db| {
        let Some(list) = db.lists.iter_mut().find(|l| l.id == id) else {
            return (false, Err((StatusCode::NOT_FOUND, "列表不存在")));
        };
        let Some(group) = list.groups.iter_mut().find(|g| g.id == gid) else {
            return (false, Err((StatusCode::NOT_FOUND, "分组不存在")));
        };
        group.name = name;
        (true, Ok(group.clone()))
    });
    match res {
        Ok(g) => Json(g).into_response(),
        Err((code, msg)) => json_err(code, msg),
    }
}

async fn delete_group(
    State(s): State<AppState>,
    AxumPath((id, gid)): AxumPath<(String, String)>,
) -> Response {
    let res = s.store.write_conditional(|db| {
        let Some(list) = db.lists.iter_mut().find(|l| l.id == id) else {
            return (false, Err((StatusCode::NOT_FOUND, "列表不存在")));
        };
        let before = list.groups.len();
        list.groups.retain(|g| g.id != gid);
        if list.groups.len() == before {
            return (false, Err((StatusCode::NOT_FOUND, "分组不存在")));
        }
        for w in db.worlds.iter_mut() {
            if w.group_id.as_deref() == Some(gid.as_str()) {
                w.group_id = None;
            }
        }
        (true, Ok(()))
    });
    match res {
        Ok(()) => Json(json!({ "ok": true })).into_response(),
        Err((code, msg)) => json_err(code, msg),
    }
}

// ---------- worlds ----------
async fn list_worlds(
    State(s): State<AppState>,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    let list_id = q.get("listId").cloned();
    let worlds = s.store.read(|db| {
        if let Some(ref lid) = list_id {
            db.worlds
                .iter()
                .filter(|w| w.list_id == *lid)
                .cloned()
                .collect::<Vec<_>>()
        } else {
            db.worlds.clone()
        }
    });
    Json(worlds).into_response()
}

async fn fetch_preview(State(s): State<AppState>, Json(body): Json<Value>) -> Response {
    let input = body.get("url").and_then(|v| v.as_str()).unwrap_or("").trim();
    if input.is_empty() {
        return json_err(StatusCode::BAD_REQUEST, "请填写世界链接");
    }
    if parse_world_id(input).is_none() {
        return json_err(
            StatusCode::BAD_REQUEST,
            "链接格式不对，形如 https://vrchat.com/world/wrld_xxx",
        );
    }
    match fetch_world_info(&s.http, input).await {
        Ok(info) => Json(info).into_response(),
        Err(e) => json_err(StatusCode::BAD_GATEWAY, e),
    }
}

async fn create_world(State(s): State<AppState>, Json(body): Json<Value>) -> Response {
    let list_id = body
        .get("listId")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let group_id_raw = body
        .get("groupId")
        .and_then(|v| v.as_str())
        .filter(|st| !st.is_empty())
        .map(str::to_string);
    let url = body.get("url").and_then(|v| v.as_str()).unwrap_or("").to_string();

    let Some(world_id) = parse_world_id(&url) else {
        return json_err(
            StatusCode::BAD_REQUEST,
            "世界链接无效，形如 https://vrchat.com/world/wrld_xxx",
        );
    };

    let precheck = s.store.read(|db| {
        let Some(list) = db.lists.iter().find(|l| l.id == list_id) else {
            return Err((StatusCode::BAD_REQUEST, "请选择有效列表".to_string()));
        };
        let target_gid = group_id_raw
            .as_ref()
            .filter(|gid| list.groups.iter().any(|g| g.id == **gid))
            .cloned();
        let dup = db.worlds.iter().any(|w| {
            w.world_id == world_id
                && w.list_id == list_id
                && w.group_id.as_deref() == target_gid.as_deref()
        });
        if dup {
            let grp_name = target_gid
                .as_ref()
                .and_then(|gid| list.groups.iter().find(|g| g.id == *gid).map(|g| g.name.as_str()))
                .unwrap_or("未分组");
            return Err((
                StatusCode::CONFLICT,
                format!("该世界已在「{} › {grp_name}」中", list.name),
            ));
        }
        Ok(target_gid)
    });

    let target_gid = match precheck {
        Ok(g) => g,
        Err((code, msg)) => return json_err(code, msg),
    };

    let manual_name = body
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let desc_in = body
        .get("description")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let img_in = body
        .get("imageUrl")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let author_in = body
        .get("authorName")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();

    let has_info = !desc_in.is_empty() || !img_in.is_empty() || !author_in.is_empty();
    let info = if manual_name.is_empty() && !has_info {
        match fetch_world_info(&s.http, &url).await {
            Ok(i) => Some(i),
            Err(e) => {
                return json_err(
                    StatusCode::BAD_GATEWAY,
                    format!("自动抓取失败：{e}；可手填名称后重试"),
                );
            }
        }
    } else {
        None
    };

    let mut seen_tags = HashSet::new();
    let mut merged_tags = Vec::new();
    if let Some(arr) = body.get("tags").and_then(|v| v.as_array()) {
        for t in arr {
            if let Some(st) = t.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                if seen_tags.insert(st.to_string()) {
                    merged_tags.push(st.to_string());
                }
            }
        }
    }
    if let Some(ref i) = info {
        for t in &i.tags {
            let st = t.trim();
            if !st.is_empty() && seen_tags.insert(st.to_string()) {
                merged_tags.push(st.to_string());
            }
        }
    }

    let now = now_iso();
    let release_in = body.get("releaseStatus").and_then(|v| v.as_str());
    let release_status = match release_in {
        Some("private") => "private".to_string(),
        Some("public") => "public".to_string(),
        _ => info
            .as_ref()
            .and_then(|i| i.release_status.clone())
            .unwrap_or_else(|| "public".to_string()),
    };

    let world = WorldEntry {
        id: gen_id("w"),
        list_id,
        group_id: target_gid,
        url: info
            .as_ref()
            .map(|i| i.world_url.clone())
            .unwrap_or_else(|| format!("https://vrchat.com/world/{world_id}")),
        name: if !manual_name.is_empty() {
            manual_name
        } else {
            info.as_ref()
                .and_then(|i| i.name.clone())
                .unwrap_or_else(|| world_id.clone())
        },
        description: if !desc_in.is_empty() {
            desc_in
        } else {
            info.as_ref()
                .and_then(|i| i.description.clone())
                .unwrap_or_default()
        },
        image_url: if !img_in.is_empty() {
            img_in
        } else {
            info.as_ref()
                .and_then(|i| i.image_url.clone())
                .unwrap_or_default()
        },
        author_name: if !author_in.is_empty() {
            author_in
        } else {
            info.as_ref()
                .and_then(|i| i.author_name.clone())
                .unwrap_or_default()
        },
        capacity: body
            .get("capacity")
            .and_then(|v| v.as_i64())
            .or_else(|| info.as_ref().and_then(|i| i.capacity)),
        release_status,
        note: body
            .get("note")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string(),
        tags: merged_tags,
        source: info
            .as_ref()
            .and_then(|i| i.source.clone())
            .unwrap_or_else(|| "passed-through".to_string()),
        created_at: now.clone(),
        updated_at: now,
        world_id,
    };

    s.store.write(|db| db.worlds.push(world.clone()));
    (StatusCode::CREATED, Json(world)).into_response()
}

async fn import_bulk(State(s): State<AppState>, Json(body): Json<Value>) -> Response {
    let list_id = body
        .get("listId")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let group_id = body
        .get("groupId")
        .and_then(|v| v.as_str())
        .filter(|st| !st.is_empty())
        .map(str::to_string);
    let text = body.get("text").and_then(|v| v.as_str()).unwrap_or("");

    let check = s.store.read(|db| {
        let Some(list) = db.lists.iter().find(|l| l.id == list_id) else {
            return Err((StatusCode::BAD_REQUEST, "请选择有效列表"));
        };
        let grp_name = if let Some(ref gid) = group_id {
            match list.groups.iter().find(|g| g.id == *gid) {
                Some(g) => g.name.clone(),
                None => return Err((StatusCode::BAD_REQUEST, "目标子分组不存在")),
            }
        } else {
            "未分组".to_string()
        };
        Ok((list.name.clone(), grp_name))
    });

    let (list_name, grp_name) = match check {
        Ok(v) => v,
        Err((code, msg)) => return json_err(code, msg),
    };

    if text.trim().is_empty() {
        return json_err(StatusCode::BAD_REQUEST, "请粘贴至少一行世界链接");
    }

    let mut seen = HashSet::new();
    let ids: Vec<String> = BULK_ID_RE
        .find_iter(text)
        .map(|m| m.as_str().to_string())
        .filter(|id| seen.insert(id.clone()))
        .collect();

    if ids.is_empty() {
        return json_err(StatusCode::BAD_REQUEST, "没有识别到任何世界 ID（形如 wrld_xxx）");
    }

    let mut imported = Vec::new();
    let mut duplicates = Vec::new();
    let mut failed = Vec::new();

    for wid in &ids {
        let dup_name = s.store.read(|db| {
            db.worlds
                .iter()
                .find(|w| {
                    w.world_id == *wid
                        && w.list_id == list_id
                        && w.group_id.as_deref() == group_id.as_deref()
                })
                .map(|w| w.name.clone())
        });
        if let Some(name) = dup_name {
            duplicates.push(json!({
                "worldId": wid,
                "name": name,
                "reason": format!("已在「{list_name} › {grp_name}」中")
            }));
            continue;
        }
        match fetch_world_info(&s.http, wid).await {
            Ok(info) => {
                let now = now_iso();
                let world = WorldEntry {
                    id: gen_id("w"),
                    list_id: list_id.clone(),
                    group_id: group_id.clone(),
                    world_id: wid.clone(),
                    url: info.world_url,
                    name: info.name.unwrap_or_else(|| wid.clone()),
                    description: info.description.unwrap_or_default(),
                    image_url: info.image_url.unwrap_or_default(),
                    author_name: info.author_name.unwrap_or_default(),
                    capacity: info.capacity,
                    release_status: info.release_status.unwrap_or_else(|| "public".to_string()),
                    note: String::new(),
                    tags: info.tags.into_iter().filter(|t| !t.is_empty()).collect(),
                    source: info.source.unwrap_or_else(|| "imported".to_string()),
                    created_at: now.clone(),
                    updated_at: now,
                };
                imported.push(json!({
                    "worldId": wid,
                    "name": world.name,
                    "imageUrl": world.image_url,
                    "releaseStatus": world.release_status
                }));
                s.store.write(|db| db.worlds.push(world));
            }
            Err(e) => {
                failed.push(json!({ "worldId": wid, "error": e }));
            }
        }
    }

    Json(json!({
        "total": ids.len(),
        "imported": imported,
        "duplicates": duplicates,
        "failed": failed
    }))
    .into_response()
}

async fn import_favorites(State(s): State<AppState>, Json(body): Json<Value>) -> Response {
    let list_id = body
        .get("listId")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    let list_name = match s
        .store
        .read(|db| db.lists.iter().find(|l| l.id == list_id).map(|l| l.name.clone()))
    {
        Some(n) => n,
        None => return json_err(StatusCode::BAD_REQUEST, "请选择有效列表"),
    };

    let fav = match vrchat::list_favorites(&s.http, &s.store).await {
        Ok(f) => f,
        Err(e) => {
            let code = if e.contains("过期") || e.contains("未登录") {
                StatusCode::UNAUTHORIZED
            } else {
                StatusCode::BAD_GATEWAY
            };
            return json_err(code, e);
        }
    };

    let fav_groups = fav
        .get("groups")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let group_map: HashMap<String, String> = s.store.write(|db| {
        let mut map = HashMap::new();
        if let Some(list) = db.lists.iter_mut().find(|l| l.id == list_id) {
            for g in &fav_groups {
                let key = g.get("key").and_then(|v| v.as_str()).unwrap_or("");
                let name = g.get("name").and_then(|v| v.as_str()).unwrap_or(key);
                if let Some(existing) = list.groups.iter().find(|x| x.name == name) {
                    map.insert(key.to_string(), existing.id.clone());
                } else {
                    let ng = Group {
                        id: gen_id("g"),
                        name: name.to_string(),
                        created_at: now_iso(),
                    };
                    map.insert(key.to_string(), ng.id.clone());
                    list.groups.push(ng);
                }
            }
        }
        map
    });

    let mut imported = Vec::new();
    let mut duplicates = Vec::new();
    let mut failed = Vec::new();
    let base_time = Utc::now();
    let mut seq = 0i64;

    let group_summaries: Vec<Value> = fav_groups
        .iter()
        .map(|g| json!({ "name": g.get("name"), "count": g.get("count") }))
        .collect();

    for g in &fav_groups {
        let key = g.get("key").and_then(|v| v.as_str()).unwrap_or("");
        let gname = g.get("name").and_then(|v| v.as_str()).unwrap_or(key);
        let gid = group_map.get(key).cloned();
        let wids = g
            .get("worldIds")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();

        for wid_val in wids {
            let Some(wid) = wid_val.as_str() else { continue };
            let dup_name = s.store.read(|db| {
                db.worlds
                    .iter()
                    .find(|w| {
                        w.world_id == wid
                            && w.list_id == list_id
                            && w.group_id.as_deref() == gid.as_deref()
                    })
                    .map(|w| w.name.clone())
            });
            if let Some(name) = dup_name {
                duplicates.push(json!({
                    "worldId": wid,
                    "name": name,
                    "reason": format!("已在「{list_name} › {gname}」中")
                }));
                continue;
            }
            match fetch_world_info(&s.http, wid).await {
                Ok(info) => {
                    let t = (base_time - ChronoDuration::seconds(seq))
                        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
                    seq += 1;
                    let world = WorldEntry {
                        id: gen_id("w"),
                        list_id: list_id.clone(),
                        group_id: gid.clone(),
                        world_id: wid.to_string(),
                        url: info.world_url,
                        name: info.name.unwrap_or_else(|| wid.to_string()),
                        description: info.description.unwrap_or_default(),
                        image_url: info.image_url.unwrap_or_default(),
                        author_name: info.author_name.unwrap_or_default(),
                        capacity: info.capacity,
                        release_status: info.release_status.unwrap_or_else(|| "public".to_string()),
                        note: String::new(),
                        tags: info.tags.into_iter().filter(|t| !t.is_empty()).collect(),
                        source: "favorites-import".to_string(),
                        created_at: t.clone(),
                        updated_at: t,
                    };
                    imported.push(json!({
                        "worldId": wid,
                        "name": world.name,
                        "releaseStatus": world.release_status,
                        "group": gname
                    }));
                    s.store.write(|db| db.worlds.push(world));
                    tokio::time::sleep(Duration::from_millis(120)).await;
                }
                Err(e) => {
                    failed.push(json!({ "worldId": wid, "error": e }));
                }
            }
        }
    }

    Json(json!({
        "total": fav.get("total").and_then(|v| v.as_u64()).unwrap_or(0),
        "groups": group_summaries,
        "imported": imported,
        "duplicates": duplicates,
        "failed": failed
    }))
    .into_response()
}

async fn update_world(
    State(s): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(body): Json<Value>,
) -> Response {
    let res = s.store.write_conditional(|db| {
        let Some(w_idx) = db.worlds.iter().position(|w| w.id == id) else {
            return (false, Err((StatusCode::NOT_FOUND, "世界不存在")));
        };
        if let Some(lid) = body.get("listId").and_then(|v| v.as_str()) {
            if !db.lists.iter().any(|l| l.id == lid) {
                return (false, Err((StatusCode::BAD_REQUEST, "目标列表不存在")));
            }
            if db.worlds[w_idx].list_id != lid {
                db.worlds[w_idx].group_id = None;
            }
            db.worlds[w_idx].list_id = lid.to_string();
        }
        if let Some(gid_val) = body.get("groupId") {
            if gid_val.is_null() {
                db.worlds[w_idx].group_id = None;
            } else if let Some(gid) = gid_val.as_str() {
                if gid.is_empty() {
                    db.worlds[w_idx].group_id = None;
                } else {
                    let current_lid = db.worlds[w_idx].list_id.clone();
                    let ok = db
                        .lists
                        .iter()
                        .find(|l| l.id == current_lid)
                        .map(|l| l.groups.iter().any(|g| g.id == gid))
                        .unwrap_or(false);
                    if !ok {
                        return (false, Err((StatusCode::BAD_REQUEST, "目标分组不存在")));
                    }
                    db.worlds[w_idx].group_id = Some(gid.to_string());
                }
            }
        }
        let w = &mut db.worlds[w_idx];
        if let Some(name) = body.get("name").and_then(|v| v.as_str()) {
            let trimmed = name.trim();
            if !trimmed.is_empty() {
                w.name = trimmed.to_string();
            }
        }
        if let Some(desc) = body.get("description").and_then(|v| v.as_str()) {
            w.description = desc.to_string();
        }
        if let Some(img) = body.get("imageUrl").and_then(|v| v.as_str()) {
            w.image_url = img.trim().to_string();
        }
        if let Some(note) = body.get("note").and_then(|v| v.as_str()) {
            w.note = note.trim().to_string();
        }
        if let Some(tags) = body.get("tags").and_then(|v| v.as_array()) {
            w.tags = tags
                .iter()
                .filter_map(|t| t.as_str().map(str::to_string))
                .filter(|t| !t.is_empty())
                .collect();
        }
        w.updated_at = now_iso();
        (true, Ok(w.clone()))
    });

    match res {
        Ok(w) => Json(w).into_response(),
        Err((code, msg)) => json_err(code, msg),
    }
}

async fn refresh_world(State(s): State<AppState>, AxumPath(id): AxumPath<String>) -> Response {
    let world_id = match s
        .store
        .read(|db| db.worlds.iter().find(|w| w.id == id).map(|w| w.world_id.clone()))
    {
        Some(wid) => wid,
        None => return json_err(StatusCode::NOT_FOUND, "世界不存在"),
    };

    let info = match fetch_world_info(&s.http, &world_id).await {
        Ok(i) => i,
        Err(e) => return json_err(StatusCode::BAD_GATEWAY, e),
    };

    let updated = s.store.write_conditional(|db| {
        let Some(w) = db.worlds.iter_mut().find(|w| w.id == id) else {
            return (false, None);
        };
        if let Some(name) = info.name {
            w.name = name;
        }
        if let Some(desc) = info.description {
            w.description = desc;
        }
        if let Some(img) = info.image_url {
            w.image_url = img;
        }
        if let Some(author) = info.author_name {
            w.author_name = author;
        }
        if info.capacity.is_some() {
            w.capacity = info.capacity;
        }
        if let Some(rs) = info.release_status {
            w.release_status = rs;
        }
        let mut seen = HashSet::new();
        let mut merged = Vec::new();
        for t in w.tags.iter().chain(info.tags.iter()) {
            let st = t.trim();
            if !st.is_empty() && seen.insert(st.to_string()) {
                merged.push(st.to_string());
            }
        }
        w.tags = merged;
        if let Some(src) = info.source {
            w.source = src;
        }
        w.updated_at = now_iso();
        (true, Some(w.clone()))
    });

    match updated {
        Some(w) => Json(w).into_response(),
        None => json_err(StatusCode::NOT_FOUND, "世界不存在"),
    }
}

async fn delete_world(State(s): State<AppState>, AxumPath(id): AxumPath<String>) -> Response {
    let removed = s.store.write_conditional(|db| {
        let Some(idx) = db.worlds.iter().position(|w| w.id == id) else {
            return (false, false);
        };
        db.worlds.remove(idx);
        (true, true)
    });
    if removed {
        Json(json!({ "ok": true })).into_response()
    } else {
        json_err(StatusCode::NOT_FOUND, "世界不存在")
    }
}

// ---------- vrchat ----------
async fn launch_url(State(s): State<AppState>, Json(body): Json<Value>) -> Response {
    let raw_wid = body.get("worldId").and_then(|v| v.as_str()).unwrap_or("");
    let raw_id = body.get("id").and_then(|v| v.as_str()).unwrap_or("");
    let wid = parse_world_id(raw_wid).or_else(|| {
        s.store.read(|db| {
            db.worlds
                .iter()
                .find(|w| w.id == raw_id)
                .and_then(|w| parse_world_id(&w.world_id))
        })
    });
    let Some(world_id) = wid else {
        return json_err(StatusCode::BAD_REQUEST, "世界 ID 无效");
    };

    let (location, instance_id, source) =
        vrchat::resolve_launch_location(&s.http, &s.store, &world_id).await;
    let safe_location = utf8_percent_encode(&location, LAUNCH_LOC_ENCODE).to_string();
    Json(json!({
        "worldId": world_id,
        "location": location,
        "instanceId": instance_id,
        "source": source,
        "launchUrl": format!("vrchat://launch?ref=listofworld&id={safe_location}&attach=1")
    }))
    .into_response()
}

async fn get_favorites(State(s): State<AppState>) -> Response {
    match vrchat::list_favorites(&s.http, &s.store).await {
        Ok(v) => Json(v).into_response(),
        Err(e) => {
            let code = if e.contains("过期") || e.contains("未登录") {
                StatusCode::UNAUTHORIZED
            } else {
                StatusCode::BAD_GATEWAY
            };
            json_err(code, e)
        }
    }
}

async fn vrchat_status(State(s): State<AppState>) -> Response {
    Json(vrchat::status(&s.http, &s.store).await).into_response()
}

async fn vrchat_login(State(s): State<AppState>, Json(body): Json<Value>) -> Response {
    let username = body.get("username").and_then(|v| v.as_str()).unwrap_or("");
    let password = body.get("password").and_then(|v| v.as_str()).unwrap_or("");
    if username.is_empty() || password.is_empty() {
        return json_err(StatusCode::BAD_REQUEST, "请填写账号与密码");
    }
    match vrchat::login(&s.http, &s.store, username, password).await {
        Ok(v) => Json(v).into_response(),
        Err(e) => json_err(StatusCode::UNAUTHORIZED, e),
    }
}

async fn vrchat_2fa(State(s): State<AppState>, Json(body): Json<Value>) -> Response {
    let code = body.get("code").and_then(|v| v.as_str()).unwrap_or("");
    if code.is_empty() {
        return json_err(StatusCode::BAD_REQUEST, "请填写验证码");
    }
    match vrchat::verify_2fa(&s.http, &s.store, code).await {
        Ok(v) => Json(v).into_response(),
        Err(e) => json_err(StatusCode::UNAUTHORIZED, e),
    }
}

async fn vrchat_logout(State(s): State<AppState>) -> Response {
    vrchat::logout(&s.http, &s.store).await;
    Json(json!({ "ok": true })).into_response()
}

async fn vrchat_search(
    State(s): State<AppState>,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    let search = q.get("search").cloned().unwrap_or_default();
    let sort = q
        .get("sort")
        .cloned()
        .unwrap_or_else(|| "relevance".to_string());
    let order = q
        .get("order")
        .cloned()
        .unwrap_or_else(|| "descending".to_string());
    let n = q
        .get("n")
        .and_then(|v| v.parse::<i64>().ok())
        .unwrap_or(12);
    let offset = q
        .get("offset")
        .and_then(|v| v.parse::<i64>().ok())
        .unwrap_or(0);
    let release_status = q.get("releaseStatus").cloned().unwrap_or_default();

    match vrchat::search_worlds(&s.http, &s.store, &search, &sort, &order, n, offset, &release_status)
        .await
    {
        Ok(v) => Json(v).into_response(),
        Err(e) => {
            let code = if e.contains("过期") || e.contains("未登录") {
                StatusCode::UNAUTHORIZED
            } else {
                StatusCode::BAD_GATEWAY
            };
            json_err(code, e)
        }
    }
}

// ---------- logs ----------
async fn logs_client(State(s): State<AppState>, Json(body): Json<Value>) -> Response {
    let Some(events) = body.get("events").and_then(|v| v.as_array()) else {
        return Json(json!({ "ok": true, "written": 0 })).into_response();
    };
    let mut written = 0usize;
    for ev in events.iter().take(200) {
        let Some(obj) = ev.as_object() else { continue };
        let ev_type = obj
            .get("type")
            .and_then(|v| v.as_str())
            .unwrap_or("event")
            .chars()
            .take(40)
            .collect::<String>();
        let detail = obj
            .get("detail")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .chars()
            .take(500)
            .collect::<String>();
        s.logger.info(
            &format!("ui.{ev_type}"),
            json!({
                "detail": detail,
                "selector": obj.get("selector"),
                "text": obj.get("text"),
                "route": obj.get("route"),
                "clientTs": obj.get("t")
            }),
        );
        written += 1;
    }
    Json(json!({ "ok": true, "written": written })).into_response()
}

async fn logs_info(State(s): State<AppState>) -> Response {
    Json(s.logger.info_summary()).into_response()
}

async fn logs_reveal(State(s): State<AppState>) -> Response {
    let info = s.logger.info_summary();
    Json(json!({ "ok": true, "dir": info.dir, "file": info.file, "canReveal": false }))
        .into_response()
}

async fn logs_recent(
    State(s): State<AppState>,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    let limit = q
        .get("limit")
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(500)
        .clamp(1, 5000);
    match s.logger.read_tail(limit) {
        Ok((dir, file, total, lines)) => Json(json!({
            "file": file.to_string_lossy(),
            "dir": dir.to_string_lossy(),
            "totalLines": total,
            "lines": lines
        }))
        .into_response(),
        Err(e) => json_err(StatusCode::NOT_FOUND, e),
    }
}
