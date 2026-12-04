export const meta = {
  id: 'duoduo',
  name: '多多追剧',
  version: '1.1.2',
  protocol: 1,
  description: '多多追剧影视源（duoduozhuiju.com）',
  homepage: 'https://duoduozhuiju.com/',
  timeouts: { read: 25, playback: 45 },
  linkDomains: [
    'duoduozhuiju.com',
    'dduotv01.top',
    '323433ssdfd.top',
    'duoduosdf12223234334.top',
    'xds2435u23422342342u.top',
  ],
};

export default function create(hg) {
  const RELEASE = 'https://duoduozhuiju.com';
  const UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
  const WEB_SIGN = 'ddtvf65f3a83d6d9ad6f';
  const X_CLIENT = '8f3d2a1c7b6e5d4c9a0b1f2e3d4c5b6a';
  const AID = 'com.web.player';
  // 解码签名常量（自站点 WASM 逆出，站点更新后需同步维护）
  const FINGER = 'WF-2c064bc5b3400788f31b848849bc3a60f835423ba2dfe69d7ea93974c216e4f2';
  const SK = 'WEB-50a8e9c84a1dc05669a692ded99a2dac46527229e607a7be15db88dbc59059d1';
  const NUM_ID = /^\d+$/;

  // 发布页挂了时的兜底线路（js/config.js 为准，这里只是引导）
  const BOOTSTRAP_LINES = [
    'https://dduotv01.top',
    'https://323433ssdfd.top',
    'https://duoduosdf12223234334.top',
    'https://xds2435u23422342342u.top',
  ];
  const ENDPOINT_CACHE_KEY = 'endpoints';
  const ENDPOINT_TTL_SEC = 600;
  const PROBE_TIMEOUT_MS = 3000;

  function fail(code, message) {
    return new hg.PluginError(code, message);
  }

  // ---------- protobuf（手写编解码） ----------
  function varintBytes(n, out) {
    let v = n;
    while (v > 0x7f) {
      out.push((v & 0x7f) | 0x80);
      v = Math.floor(v / 128);
    }
    out.push(v);
    return out;
  }

  function pbString(num, s) {
    const out = [];
    varintBytes((num << 3) | 2, out);
    const b = hg.codec.utf8Encode(s);
    varintBytes(b.length, out);
    return new Uint8Array([...out, ...b]);
  }

  function pbVarint(num, v) {
    const out = [];
    varintBytes(num << 3, out);
    varintBytes(v, out);
    return new Uint8Array(out);
  }

  function concatBytes(list) {
    let total = 0;
    for (const b of list) total += b.length;
    const out = new Uint8Array(total);
    let o = 0;
    for (const b of list) {
      out.set(b, o);
      o += b.length;
    }
    return out;
  }

  function parsePb(buf) {
    const out = {};
    let i = 0;
    const rv = () => {
      let v = 0;
      let shift = 1;
      for (;;) {
        const x = buf[i++];
        v += (x & 0x7f) * shift;
        if ((x & 0x80) === 0) return v;
        shift *= 128;
      }
    };
    while (i < buf.length) {
      const tag = rv();
      const f = tag >> 3;
      const w = tag & 7;
      if (w === 0) out[f] = rv();
      else if (w === 2) {
        const len = rv();
        out[f] = hg.codec.utf8Decode(buf.subarray(i, i + len));
        i += len;
      } else break;
    }
    return out;
  }

  // 签名 = SHA256(finger&id&nonce&sk&time&v) 大写十六进制
  function decodeSign(nonceHex, timeMs) {
    const preimage =
      'finger=' + FINGER + '&id=' + AID + '&nonce=' + nonceHex + '&sk=' + SK + '&time=' + timeMs + '&v=1';
    const digest = hg.crypto.digest('sha256', preimage);
    return hg.codec.hexEncode(digest).toUpperCase();
  }

  function makeDecodeBody(playUrl, playFrom) {
    const nonceHex = hg.codec.hexEncode(hg.crypto.randomBytes(16));
    const timeMs = Date.now();
    return concatBytes([
      pbString(1, playUrl),
      pbString(2, playFrom),
      pbVarint(3, timeMs),
      pbString(4, nonceHex),
      pbString(5, decodeSign(nonceHex, timeMs)),
      pbString(6, AID),
      pbVarint(7, 1),
    ]);
  }

  // ---------- 线路 ----------
  function syncCurrentOrigin() {
    const cur = hg.endpoint && hg.endpoint.current;
    if (cur && typeof cur.url === 'string' && /^https:\/\//.test(cur.url)) {
      return cur.url.replace(/\/+$/, '');
    }
    return null;
  }

  async function resolveOrigin() {
    const cur = syncCurrentOrigin();
    if (cur) return cur;
    const cached = await hg.storage.get(ENDPOINT_CACHE_KEY);
    if (cached && Array.isArray(cached.items) && cached.items.length > 0) {
      const first = cached.items[0];
      if (first && typeof first.url === 'string' && /^https:\/\//.test(first.url)) {
        return first.url.replace(/\/+$/, '');
      }
    }
    return BOOTSTRAP_LINES[0];
  }

  async function probeOrigin(origin, ctx) {
    const t0 = Date.now();
    try {
      const res = await hg.http.fetch({
        url: origin + '/favicon.ico',
        method: 'GET',
        headers: { 'User-Agent': UA },
        responseType: 'bytes',
        timeoutMs: PROBE_TIMEOUT_MS,
        maxBytes: 64 * 1024,
        retry: 0,
        credentials: 'omit',
        signal: ctx && ctx.signal,
      });
      return { origin: origin, ms: Date.now() - t0, ok: res.status > 0 };
    } catch (e) {
      if (e && e.code === 'CANCELLED') throw e;
      return { origin: origin, ms: 0, ok: false };
    }
  }

  // 发布页 config.js 里发现线路
  async function discoverLines(ctx) {
    try {
      const res = await hg.http.fetch({
        url: RELEASE + '/js/config.js',
        method: 'GET',
        headers: { 'User-Agent': UA },
        responseType: 'text',
        timeoutMs: 8000,
        maxBytes: 256 * 1024,
        retry: 1,
        credentials: 'omit',
        signal: ctx && ctx.signal,
      });
      const hosts = [];
      const re = /host:\s*'([^']+)'/g;
      let m;
      while ((m = re.exec(res.data)) !== null) {
        const u = 'https://' + m[1];
        if (hosts.indexOf(u) < 0) hosts.push(u);
      }
      if (hosts.length > 0) return hosts;
    } catch (e) {
      if (e && e.code === 'CANCELLED') throw e;
    }
    return BOOTSTRAP_LINES.slice();
  }

  async function listEndpoints(params, ctx) {
    const refresh = !!(params && params.refresh);
    if (!refresh) {
      const cached = await hg.storage.get(ENDPOINT_CACHE_KEY);
      if (cached && Array.isArray(cached.items) && cached.items.length > 0) {
        return cached.items;
      }
    }
    const hosts = await discoverLines(ctx);
    const probed = await Promise.all(hosts.map((o) => probeOrigin(o, ctx)));
    const alive = probed.filter((p) => p.ok).sort((a, b) => a.ms - b.ms);
    const chosen = alive.length > 0 ? alive : probed;
    const items = chosen.map((p) => ({
      id: p.origin.replace(/^https:\/\//, ''),
      label: p.origin.replace(/^https:\/\//, ''),
      url: p.origin,
    }));
    await hg.storage.set(ENDPOINT_CACHE_KEY, { at: Date.now(), items: items }, { ttlSec: ENDPOINT_TTL_SEC });
    return items;
  }

  // ---------- 通用请求 ----------
  async function apiGet(path, query, ctx) {
    const body = await apiGetRaw(path, query, ctx);
    if (body && typeof body === 'object' && body.code !== undefined) {
      if (body.code !== 200) throw fail('UPSTREAM_ERROR', body.msg || '来源返回错误');
      return body.data;
    }
    return body;
  }

  // get_detail 的 vodplayer 在外壳层（与 data 平级），要拿完整外壳
  async function apiGetRaw(path, query, ctx) {
    const origin = await resolveOrigin();
    const headers = {
      'User-Agent': UA,
      Accept: 'application/json',
      'web-sign': WEB_SIGN,
      'X-Client': X_CLIENT,
    };
    const res = await hg.http.fetch({
      url: origin + path,
      method: 'GET',
      headers: headers,
      query: query,
      responseType: 'json',
      timeoutMs: 20000,
      maxBytes: 8 * 1024 * 1024,
      retry: 1,
      signal: ctx && ctx.signal,
    });
    if (res.status === 404) throw fail('NOT_FOUND', '内容不存在');
    if (res.status >= 500) throw fail('UPSTREAM_ERROR', '来源暂时不可用');
    if (!res.ok) throw fail('UPSTREAM_ERROR', '来源返回错误（' + res.status + '）');
    return res.data;
  }

  async function decodeUrl(playUrl, playFrom, ctx) {
    const origin = await resolveOrigin();
    const res = await hg.http.fetch({
      url: origin + '/api.php/web/decode/url',
      method: 'POST',
      headers: {
        'User-Agent': UA,
        'web-sign': WEB_SIGN,
        'X-Client': X_CLIENT,
        'Content-Type': 'application/x-protobuf',
        Accept: 'application/x-protobuf',
      },
      body: makeDecodeBody(playUrl, playFrom),
      responseType: 'bytes',
      timeoutMs: 15000,
      maxBytes: 256 * 1024,
      signal: ctx && ctx.signal,
    });
    if (!res.ok) throw fail('UPSTREAM_ERROR', '解码接口返回错误（' + res.status + '）');
    const pb = parsePb(res.data);
    const msg = typeof pb[2] === 'string' ? pb[2] : '';
    const out = typeof pb[3] === 'string' ? pb[3] : '';
    if (pb[1] === 1 && /^https?:\/\//i.test(out)) return out;
    if (msg.indexOf('停用') >= 0 || msg.indexOf('PLATFORM') >= 0) {
      throw fail('CONTENT_LOCKED', msg || '该线路暂不可用');
    }
    if (msg.indexOf('过期') >= 0 || msg.indexOf('签名') >= 0) {
      throw fail('UPSTREAM_ERROR', '来源校验失败，稍后重试');
    }
    throw fail('UPSTREAM_ERROR', msg || '解码失败');
  }

  // ---------- 字段映射 ----------
  const TYPE_MAP = { 电影: 'movie', 连续剧: 'series', 剧集: 'series', 动漫: 'anime', 动画: 'anime', 综艺: 'variety', 纪录片: 'documentary', 纪录: 'documentary', 短剧: 'short' };

  function mapType(name) {
    const t = String(name || '').trim();
    if (TYPE_MAP[t]) return TYPE_MAP[t];
    for (const k in TYPE_MAP) if (t.indexOf(k) >= 0) return TYPE_MAP[k];
    return undefined;
  }

  function splitList(v) {
    if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
    return String(v || '')
      .split(/[,，、/]/)
      .map((x) => x.trim())
      .filter(Boolean);
  }

  function stripHtml(s) {
    return String(s || '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function toNumber(v) {
    const n = Number(v);
    return isFinite(n) ? n : undefined;
  }

  // 图床有 http:// 和带账号信息的地址，宿主校验会拒：统一改 https，带凭据的直接丢弃
  function normalizeImageUrl(u) {
    let s = String(u || '').trim();
    if (!s) return '';
    if (/^http:\/\//i.test(s)) s = 'https://' + s.slice(7);
    if (!/^https:\/\//i.test(s)) return '';
    if (/^https:\/\/[^/]*@/.test(s)) return '';
    return s;
  }

  function itemFromVod(vod, typeHint) {
    const id = vod && vod.vod_id != null ? String(vod.vod_id) : '';
    const title = vod ? String(vod.vod_name || '').trim() : '';
    if (!id || !title) return null;
    const item = { id: id, title: title };
    const pic = normalizeImageUrl(vod.vod_pic);
    if (pic) item.cover = pic;
    const type = mapType(vod.type_name) || typeHint;
    if (type) item.type = type;
    const year = toNumber(vod.vod_year);
    if (year) item.year = year;
    const score = toNumber(vod.vod_douban_score);
    if (score) item.score = score > 10 ? score / 10 : score;
    const hits = toNumber(vod.vod_hits);
    if (hits) item.stats = { plays: hits };
    const tags = splitList(vod.vod_class);
    if (tags.length) item.tags = tags.slice(0, 20);
    const remark = vod.vod_remarks ? String(vod.vod_remarks).trim() : '';
    if (remark && remark.length <= 8) item.badge = remark;
    const time = toNumber(vod.vod_time);
    if (time) item.updatedAt = time * 1000;
    return item;
  }

  function playPairs(urlStr) {
    return String(urlStr || '')
      .split('#')
      .map((ep) => {
        const i = ep.indexOf('$');
        if (i <= 0) return null;
        return { name: ep.slice(0, i).trim(), url: ep.slice(i + 1).trim() };
      })
      .filter((x) => x && x.name && x.url);
  }

  function parseDetailPayload(data, playersList) {
    const row = Array.isArray(data) ? data[0] : data;
    if (!row || typeof row !== 'object' || !row.vod_id) throw fail('NOT_FOUND', '内容不存在');
    const detail = {
      id: String(row.vod_id),
      title: String(row.vod_name || '').trim(),
      playlists: [],
    };
    const pic = normalizeImageUrl(row.vod_pic);
    if (pic) detail.cover = pic;
    const content = stripHtml(row.vod_content);
    if (content) detail.description = content;
    const year = toNumber(row.vod_year);
    if (year) detail.year = year;
    const score = toNumber(row.vod_douban_score);
    if (score) detail.score = score > 10 ? score / 10 : score;
    const tags = splitList(row.vod_class);
    if (tags.length) detail.tags = tags.slice(0, 20);
    const people = [];
    const directors = splitList(row.vod_director);
    for (const d of directors) people.push({ name: d, role: '导演' });
    for (const a of splitList(row.vod_actor).slice(0, 12)) people.push({ name: a, role: '演员' });
    if (people.length) detail.people = people;
    const addTime = toNumber(row.vod_time_add);
    if (addTime) detail.publishedAt = addTime * 1000;

    const froms = String(row.vod_play_from || '').split('$$$');
    const urls = String(row.vod_play_url || '').split('$$$');
    // vodplayer 在接口外壳层，不在 data 里
    const players = Array.isArray(playersList) ? playersList : Array.isArray(row.vodplayer) ? row.vodplayer : [];
    const byFrom = {};
    for (const p of players) if (p && p.from) byFrom[p.from] = p;

    let multiEpisodeLists = 0;
    for (let i = 0; i < froms.length; i++) {
      const key = froms[i].trim();
      if (!key) continue;
      const episodes = playPairs(urls[i]).map((ep, idx) => {
        const episode = { id: 'e' + (idx + 1), index: idx + 1 };
        if (ep.name) {
          episode.label = ep.name;
          episode.title = ep.name;
          // 只把「第N集/话」当集号；「第N期」（综艺分期）与日期串不猜造成集号
          const num = ep.name.match(/第\s*(\d+(?:\.\d+)?)\s*[集话]/);
          if (num && Number(num[1]) < 1e7) episode.episodeNumber = Number(num[1]);
        }
        return episode;
      });
      if (episodes.length === 0) continue;
      if (episodes.length > 1) multiEpisodeLists++;
      const p = byFrom[key] || {};
      const label = [p.show || key, p.show && p.show !== key ? key : ''].filter(Boolean).join(' ');
      detail.playlists.push({
        id: key,
        label: label || key,
        episodes: episodes,
      });
    }
    if (detail.playlists.length === 0) throw fail('UPSTREAM_CHANGED', '详情页结构已变化（选集）');
    const sorted = players.filter((p) => p && p.from && byFrom[p.from]);
    if (sorted.length > 1) {
      const order = {};
      let rank = 0;
      for (const p of sorted.slice().sort((a, b) => Number(b.sort || 0) - Number(a.sort || 0))) {
        order[p.from] = rank++;
      }
      detail.playlists.sort((a, b) => (order[a.id] != null ? order[a.id] : 999) - (order[b.id] != null ? order[b.id] : 999));
    }
    detail.type = multiEpisodeLists * 2 > detail.playlists.length ? 'series' : 'movie';
    return detail;
  }

  // 站外聚合源：播放页会把其他站的同名资源并进线路列表（search_aggregate）
  async function fetchAggregate(mediaId, ctx) {
    try {
      const data = await apiGet('/api.php/web/internal/search_aggregate', { vod_id: mediaId }, ctx);
      return Array.isArray(data) ? data : [];
    } catch (e) {
      if (e && e.code === 'CANCELLED') throw e;
      return [];
    }
  }

  function externalPlaylists(agg, usedIds) {
    const out = [];
    for (const it of agg) {
      const from = String((it && it.vod_play_from) || '').trim();
      if (!from) continue;
      const pairs = playPairs(it.vod_play_url);
      if (pairs.length === 0) continue;
      let pid = 'ext:' + from;
      let n = 2;
      while (usedIds[pid]) pid = 'ext:' + from + '-' + n++;
      usedIds[pid] = true;
      const label = String(it.site_name || from).trim() || from;
      const episodes = pairs.map((ep, idx) => {
        const episode = { id: 'e' + (idx + 1), index: idx + 1 };
        if (ep.name) {
          episode.label = ep.name;
          episode.title = ep.name;
          // 只把「第N集/话」当集号；「第N期」（综艺分期）与日期串不猜造成集号
          const num = ep.name.match(/第\s*(\d+(?:\.\d+)?)\s*[集话]/);
          if (num && Number(num[1]) < 1e7) episode.episodeNumber = Number(num[1]);
        }
        return episode;
      });
      out.push({ id: pid, label: label, episodes: episodes });
    }
    return out;
  }

  // ---------- 能力 ----------
  async function getDetail(params, ctx) {
    const id = String((params && params.id) || '');
    if (!NUM_ID.test(id)) throw fail('INVALID_ARGUMENT', '无效的内容 ID');
    const body = await apiGetRaw('/api.php/web/vod/get_detail', { vod_id: id }, ctx);
    const data = body && typeof body === 'object' && body.code !== undefined ? body.data : body;
    if (body && typeof body === 'object' && body.code !== undefined && body.code !== 200) {
      throw fail('UPSTREAM_ERROR', body.msg || '来源返回错误');
    }
    const detail = parseDetailPayload(data, body && body.vodplayer);
    const usedIds = {};
    for (const p of detail.playlists) usedIds[p.id] = true;
    const agg = await fetchAggregate(id, ctx);
    for (const p of externalPlaylists(agg, usedIds)) detail.playlists.push(p);
    return detail;
  }

  async function resolvePlayback(params, ctx) {
    const mediaId = String((params && params.mediaId) || '');
    const episodeId = String((params && params.episodeId) || '');
    const playlistId = String((params && params.playlistId) || '');
    if (!NUM_ID.test(mediaId) || !/^e\d+$/.test(episodeId)) {
      throw fail('INVALID_ARGUMENT', '无效的播放参数');
    }
    const idx = Number(episodeId.slice(1));

    // 组装全部线路：请求的排最前，其余按列表顺序，最多取 6 条候选
    const body = await apiGetRaw('/api.php/web/vod/get_detail', { vod_id: mediaId }, ctx);
    const row = body && typeof body === 'object' && body.code !== undefined ? body.data : body;
    const first = Array.isArray(row) ? row[0] : row;
    if (!first) throw fail('NOT_FOUND', '内容不存在');
    const agg = await fetchAggregate(mediaId, ctx);
    const players = Array.isArray(body && body.vodplayer) ? body.vodplayer : [];
    const byFrom = {};
    for (const p of players) if (p && p.from) byFrom[p.from] = p;

    const used = {};
    const internal = [];
    const external = [];
    const froms = String(first.vod_play_from || '').split('$$$');
    const urls = String(first.vod_play_url || '').split('$$$');
    for (let i = 0; i < froms.length; i++) {
      const key = froms[i].trim();
      if (!key || used[key]) continue;
      const pairs = playPairs(urls[i]);
      if (pairs.length === 0) continue;
      used[key] = true;
      const p = byFrom[key] || {};
      const label = [p.show || key, p.show && p.show !== key ? key : ''].filter(Boolean).join(' ');
      internal.push({
        id: key,
        label: label || key,
        sort: Number(p.sort || 0),
        entries: pairs.map((ep) => ({ url: ep.url, from: key, needDecode: true })),
      });
    }
    internal.sort((a, b) => b.sort - a.sort);
    for (const it of agg) {
      const from = String((it && it.vod_play_from) || '').trim();
      if (!from) continue;
      const pairs = playPairs(it.vod_play_url);
      if (pairs.length === 0) continue;
      let pid = 'ext:' + from;
      let n = 2;
      while (used[pid]) pid = 'ext:' + from + '-' + n++;
      used[pid] = true;
      const st = Number(it.decode_status);
      external.push({
        id: pid,
        label: String(it.site_name || from).trim() || from,
        sort: 0,
        entries: pairs.map((ep) => ({ url: ep.url, from: from, needDecode: st === 1 || st === 2 })),
      });
    }
    const lines = internal.concat(external);
    const usable = lines.filter((l) => l.entries[idx - 1]);
    if (usable.length === 0) throw fail('NOT_FOUND', '分集不存在');
    const requested = playlistId ? usable.find((l) => l.id === playlistId) : null;
    if (playlistId && !requested) throw fail('NOT_FOUND', '播放列表不存在');
    const ordered = [];
    if (requested) ordered.push(requested);
    for (const l of usable) if (l !== requested) ordered.push(l);
    const candidates = ordered.slice(0, 6);
    const servers = candidates.map((c) => ({ id: c.id, label: c.label }));

    const run = async (line) => {
      const entry = line.entries[idx - 1];
      let url = entry.url;
      if (entry.needDecode) url = await decodeUrl(entry.url, entry.from, ctx);
      if (!/^https?:\/\//i.test(url)) throw fail('CONTENT_LOCKED', '该线路暂无可用地址');
      const alive = await probePlayable(url, ctx);
      if (!alive) throw fail('UPSTREAM_ERROR', '该线路地址不可用');
      return url;
    };

    // 先试请求的线路；失败后其余候选并发探测，谁先可用用谁
    let winner = null;
    try {
      winner = { item: candidates[0], value: await run(candidates[0]) };
    } catch (e) {
      if (e && e.code === 'CANCELLED') throw e;
    }
    if (!winner) {
      if (candidates.length <= 1) throw fail('CONTENT_LOCKED', '所有线路均不可用');
      try {
        winner = await firstSuccess(candidates.slice(1), run);
      } catch (e) {
        if (e && e.code === 'CANCELLED') throw e;
        throw fail('CONTENT_LOCKED', '所有线路均不可用');
      }
    }
    return finishStream(winner.value, winner.item.id, servers);
  }

  // ---------- 首播选线：自动跳过不可播线路 ----------
  function detectFormat(url) {
    if (/\.(mp4|flv|mkv|avi)(\?|$)/i.test(url) || /\/flv\//i.test(url)) return 'progressive';
    return 'hls';
  }

  // 轻量可达性检查：取一小段响应即可；响应体超限说明服务器有应答，视为可用
  async function probePlayable(url, ctx) {
    try {
      const res = await hg.http.fetch({
        url: url,
        method: 'GET',
        headers: { 'User-Agent': UA, Referer: (await resolveOrigin()) + '/' },
        responseType: 'bytes',
        maxBytes: 256 * 1024,
        timeoutMs: 5000,
        retry: 0,
        signal: ctx && ctx.signal,
      });
      return res.ok;
    } catch (e) {
      if (e && e.code === 'CANCELLED') throw e;
      return !!(e && e.code === 'UPSTREAM_ERROR');
    }
  }

  function firstSuccess(list, run) {
    return new Promise((resolve, reject) => {
      let left = list.length;
      let settled = false;
      let lastErr = null;
      if (left === 0) {
        reject(fail('CONTENT_LOCKED', '所有线路均不可用'));
        return;
      }
      for (const item of list) {
        Promise.resolve()
          .then(() => run(item))
          .then(
            (value) => {
              if (!settled) {
                settled = true;
                resolve({ item: item, value: value });
              }
            },
            (err) => {
              if (err && err.code === 'CANCELLED') {
                if (!settled) {
                  settled = true;
                  reject(err);
                }
                return;
              }
              lastErr = err;
              left--;
              if (left === 0 && !settled) {
                settled = true;
                reject(lastErr || fail('CONTENT_LOCKED', '所有线路均不可用'));
              }
            }
          );
      }
    });
  }

  function finishStream(url, serverId, servers) {
    return {
      streams: [
        {
          url: url,
          kind: 'media',
          format: detectFormat(url),
          headers: { Referer: syncCurrentOrigin() ? syncCurrentOrigin() + '/' : RELEASE + '/' },
          serverId: serverId,
        },
      ],
      servers: servers.slice(0, 20),
    };
  }

  function matchUrl(params) {
    const raw = String((params && params.url) || '');
    const m = raw.match(/^https?:\/\/([^\/]+)(\/[^?#]*)/i);
    if (!m) return null;
    const host = m[1].toLowerCase().replace(/:\d+$/, '');
    const known = ['duoduozhuiju.com'].concat(BOOTSTRAP_LINES.map((o) => o.replace(/^https:\/\//, '')));
    if (known.indexOf(host) < 0) return null;
    const pm = m[2].match(/^\/play\/(\d+)(?:\/|$|\?)/);
    if (pm) return { mediaId: pm[1] };
    return null;
  }

  async function search(params, ctx) {
    const query = String((params && params.query) || '').trim();
    if (!query) throw fail('INVALID_ARGUMENT', '搜索词不能为空');
    const page = params && params.cursor ? Number(params.cursor) : 1;
    const p = isFinite(page) && page >= 1 ? Math.floor(page) : 1;
    const limit = 15;
    const data = await apiGet('/api.php/web/search/index', { wd: query, page: p, limit: limit }, ctx);
    const rows = Array.isArray(data) ? data : Array.isArray(data && data.list) ? data.list : [];
    const items = [];
    for (const r of rows) {
      const it = itemFromVod(r);
      if (it) items.push(it);
    }
    return {
      items: items,
      next: items.length >= limit ? String(p + 1) : null,
    };
  }

  async function trending(params, ctx) {
    const data = await apiGet('/api.php/web/index/home', undefined, ctx);
    const hot = data && Array.isArray(data.hotSearch) ? data.hotSearch : [];
    const words = [];
    for (const h of hot) {
      const w = h && h.vod_name ? String(h.vod_name).trim() : '';
      if (w && words.indexOf(w) < 0) words.push(w);
    }
    return words;
  }

  async function getSections(params, ctx) {
    const data = await apiGet('/api.php/web/index/home', undefined, ctx);
    const sections = [];
    const recommend = data && Array.isArray(data.recommend) ? data.recommend : [];
    if (recommend.length > 0) {
      const items = [];
      for (const r of recommend) {
        const it = itemFromVod(r);
        if (!it) continue;
        if (it.cover) {
          it.backdrop = it.cover;
        }
        items.push(it);
      }
      if (items.length > 0) {
        sections.push({ id: 'recommend', title: '热门推荐', layout: 'banner', imageAspect: 'landscape', items: items.slice(0, 10), more: false });
      }
    }
    const cats = data && Array.isArray(data.categories) ? data.categories : [];
    for (const c of cats) {
      const items = [];
      for (const v of Array.isArray(c.videos) ? c.videos : []) {
        const it = itemFromVod(v, mapType(c.type_name));
        if (it) items.push(it);
      }
      if (items.length === 0) continue;
      sections.push({
        id: 'cat:' + (c.type_id != null ? c.type_id : c.type_name),
        title: String(c.type_name || '列表'),
        layout: 'row',
        items: items.slice(0, 20),
        more: true,
      });
    }
    return { items: sections, next: null };
  }

  async function listSection(params, ctx) {
    const sid = String((params && params.sectionId) || '');
    const m = sid.match(/^cat:(\d+)$/);
    if (!m) throw fail('UNSUPPORTED', '该分区不支持展开');
    const typeName = CATEGORY_NAMES[m[1]];
    if (!typeName) throw fail('UNSUPPORTED', '该分区不支持展开');
    const page = params && params.cursor ? Number(params.cursor) : 1;
    const p = isFinite(page) && page >= 1 ? Math.floor(page) : 1;
    return listByTypeName(typeName, p, ctx);
  }

  function getCategories() {
    return [
      { id: '1', label: '电影' },
      { id: '2', label: '剧集' },
      { id: '3', label: '动漫' },
      { id: '4', label: '综艺' },
    ];
  }

  // filter/vod 实际按 type_name 过滤，type_id 会被忽略
  const CATEGORY_NAMES = { '1': '电影', '2': '剧集', '3': '动漫', '4': '综艺' };
  const PAGE_SIZE = 24;

  async function listByTypeName(typeName, page, ctx) {
    const data = await apiGet(
      '/api.php/web/filter/vod',
      { type_name: typeName, sort: 'hits', page: page },
      ctx
    );
    const rows = Array.isArray(data) ? data : Array.isArray(data && data.list) ? data.list : [];
    const items = [];
    for (const r of rows) {
      const it = itemFromVod(r);
      if (it) items.push(it);
    }
    return { items: items, next: items.length >= PAGE_SIZE ? String(page + 1) : null };
  }

  async function catalogList(params, ctx) {
    const categoryId = String((params && params.categoryId) || '');
    const typeName = CATEGORY_NAMES[categoryId] || (/^[\u4e00-\u9fa5]{2,6}$/.test(categoryId) ? categoryId : '');
    if (!typeName) throw fail('INVALID_ARGUMENT', '无效的分类');
    const page = params && params.cursor ? Number(params.cursor) : 1;
    const p = isFinite(page) && page >= 1 ? Math.floor(page) : 1;
    return listByTypeName(typeName, p, ctx);
  }

  return {
    endpoints: {
      list: listEndpoints,
    },
    media: {
      getDetail: getDetail,
      resolvePlayback: resolvePlayback,
      matchUrl: matchUrl,
    },
    search: {
      search: search,
      trending: trending,
    },
    home: {
      getSections: getSections,
      listSection: listSection,
    },
    catalog: {
      getCategories: getCategories,
      list: catalogList,
    },
  };
}
