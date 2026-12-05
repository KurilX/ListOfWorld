// 统一的前端 API 封装
async function request(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...options
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `请求失败 (${res.status})`);
  return data;
}

export const api = {
  settings: {
    get: () => request('/api/settings'),
    update: (payload) => request('/api/settings', { method: 'PATCH', body: JSON.stringify(payload) })
  },
  lists: {
    list: () => request('/api/lists'),
    create: (name) => request('/api/lists', { method: 'POST', body: JSON.stringify({ name }) }),
    rename: (id, name) => request(`/api/lists/${id}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
    remove: (id) => request(`/api/lists/${id}`, { method: 'DELETE' })
  },
  worlds: {
    list: (listId) => request(listId ? `/api/worlds?listId=${encodeURIComponent(listId)}` : '/api/worlds'),
    preview: (url) => request('/api/fetch-preview', { method: 'POST', body: JSON.stringify({ url }) }),
    create: (payload) => request('/api/worlds', { method: 'POST', body: JSON.stringify(payload) }),
    importBulk: (listId, text, groupId = null) => request('/api/worlds/import-bulk', { method: 'POST', body: JSON.stringify({ listId, text, groupId }) }),
    importFavorites: (listId) => request('/api/worlds/import-favorites', { method: 'POST', body: JSON.stringify({ listId }) }),
    update: (id, payload) => request(`/api/worlds/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),
    refresh: (id) => request(`/api/worlds/${id}/refresh`, { method: 'POST' }),
    remove: (id) => request(`/api/worlds/${id}`, { method: 'DELETE' })
  },
  vrchat: {
    status: () => request('/api/vrchat/status'),
    login: (username, password) => request('/api/vrchat/login', { method: 'POST', body: JSON.stringify({ username, password }) }),
    verify2fa: (code) => request('/api/vrchat/2fa', { method: 'POST', body: JSON.stringify({ code }) }),
    logout: () => request('/api/vrchat/logout', { method: 'POST' }),
    favorites: () => request('/api/vrchat/favorites'),
    search: (params = {}) => {
      const q = new URLSearchParams();
      for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') q.set(k, v);
      const qs = q.toString();
      return request(`/api/vrchat/search${qs ? '?' + qs : ''}`);
    }
  },
  logs: {
    info: () => request('/api/logs/info'),
    recent: (limit = 200) => request(`/api/logs/recent?limit=${limit}`),
    client: (events) => request('/api/logs/client', { method: 'POST', body: JSON.stringify({ events }) })
  }
};
