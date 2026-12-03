export const meta = {
  id: '101movies',
  name: '101Movies',
  version: '1.1.0',
  protocol: 1,
  description: '101Movies 影视源（101movies.pages.dev）',
  homepage: 'https://101movies.pages.dev/',
  defaultHeaders: {
    Referer: 'https://101movies.pages.dev/',
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  },
  timeouts: { read: 25, playback: 45 },
  linkDomains: ['101movies.pages.dev', '101movies.cc'],
};

export default function create(hg) {
  const TMDB_IMG = 'https://image.tmdb.org/t/p';
  const UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
  // 同一套应用的两个入口域名，探测选快的
  const BOOTSTRAP = ['https://101movies.pages.dev', 'https://101movies.cc'];
  const ENDPOINT_CACHE_KEY = 'endpoints';
  const ENDPOINT_TTL_SEC = 600;
  const PROBE_TIMEOUT_MS = 5000;
  // 各接口的 v 为站点版本号，实测固定值
  const V_TREND = '7';
  const V_DISCOVER = '7';
  const V_SEARCH = '9';
  const V_DETAIL = '8';
  const V_RESOLVE = '15';
  const MEDIA_RE = /^(movie|tv):(\d+)$/;
  const EP_RE = /^e(\d+)$/;

  function fail(code, message) {
    return new hg.PluginError(code, message);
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
    return BOOTSTRAP[0];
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

  async function listEndpoints(params, ctx) {
    const refresh = !!(params && params.refresh);
    if (!refresh) {
      const cached = await hg.storage.get(ENDPOINT_CACHE_KEY);
      if (cached && Array.isArray(cached.items) && cached.items.length > 0) {
        return cached.items;
      }
    }
    const probed = await Promise.all(BOOTSTRAP.map((o) => probeOrigin(o, ctx)));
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

  // ---------- 网络 ----------
  // 站点接口对 Referer 有校验，不带会 403
  async function apiGet(path, query, ctx) {
    const origin = await resolveOrigin();
    const res = await hg.http.fetch({
      url: origin + path,
      method: 'GET',
      headers: { 'User-Agent': UA, Referer: origin + '/', Accept: 'application/json' },
      query: query,
      responseType: 'json',
      timeoutMs: 20000,
      maxBytes: 8 * 1024 * 1024,
      retry: 1,
      signal: ctx && ctx.signal,
    });
    if (res.status === 404) throw fail('NOT_FOUND', '内容不存在');
    if (res.status === 403) throw fail('UPSTREAM_ERROR', '来源拒绝访问');
    if (res.status >= 500) throw fail('UPSTREAM_ERROR', '来源暂时不可用');
    if (!res.ok) throw fail('UPSTREAM_ERROR', '来源返回错误（' + res.status + '）');
    return res.data;
  }

  // ---------- 字段映射 ----------
  function parseMediaId(id) {
    const m = String(id || '').match(MEDIA_RE);
    if (!m) return null;
    return { type: m[1], tmdbId: m[2] };
  }

  function img(path, size) {
    if (!path) return undefined;
    const p = String(path);
    if (/^https?:\/\//i.test(p)) return p;
    return TMDB_IMG + '/' + size + (p.charAt(0) === '/' ? p : '/' + p);
  }

  function pickTitle(r) {
    return String(r.zh_title || r.title || r.name || '').trim();
  }

  function mapType(v) {
    if (v === 'tv') return 'series';
    if (v === 'movie') return 'movie';
    return undefined;
  }

  function yearOf(r) {
    const d = String(r.release_date || r.first_air_date || '');
    const y = Number(d.slice(0, 4));
    return isFinite(y) && y > 1900 ? y : undefined;
  }

  function toNumber(v) {
    const n = Number(v);
    return isFinite(n) ? n : undefined;
  }

  function itemFromResult(r) {
    if (!r || r.id == null) return null;
    const title = pickTitle(r);
    if (!title) return null;
    const type = mapType(r.media_type);
    const id = (type || 'movie') + ':' + r.id;
    const item = { id: id, title: title };
    if (type) item.type = type;
    const cover = img(r.poster_path, 'w500');
    if (cover) item.cover = cover;
    const year = yearOf(r);
    if (year) item.year = year;
    const score = toNumber(r.vote_average);
    if (score) item.score = score;
    const overview = String(r.overview || '').trim();
    if (overview) item.description = overview;
    return item;
  }

  function episodesFrom(list) {
    const episodes = [];
    for (const ep of Array.isArray(list) ? list : []) {
      const url = ep && ep.url ? String(ep.url).trim() : '';
      if (!url) continue;
      const episode = { id: 'e' + (episodes.length + 1), index: episodes.length + 1 };
      const name = ep.name ? String(ep.name).trim() : '';
      if (name) {
        episode.label = name;
        const num = name.match(/第\s*(\d+(?:\.\d+)?)\s*[集话期]/);
        if (num) episode.episodeNumber = Number(num[1]);
      }
      episodes.push(episode);
    }
    return episodes;
  }

  // ---------- 内容 ----------
  async function resolveSources(type, tmdbId, ctx) {
    const data = await apiGet(
      '/api/vod/resolve',
      { type: type, id: tmdbId, v: V_RESOLVE },
      ctx
    );
    return Array.isArray(data && data.sources) ? data.sources : [];
  }

  async function getDetail(params, ctx) {
    const parsed = parseMediaId((params && params.id) || '');
    if (!parsed) throw fail('INVALID_ARGUMENT', '无效的内容 ID');
    const row = await apiGet('/api/tmdb/' + parsed.type + '/' + parsed.tmdbId, { v: V_DETAIL }, ctx);
    if (!row || row.id == null) throw fail('NOT_FOUND', '内容不存在');

    const detail = {
      id: parsed.type + ':' + row.id,
      title: pickTitle(row) || String(row.id),
      playlists: [],
    };
    const cover = img(row.poster_path, 'w500');
    if (cover) detail.cover = cover;
    const backdrop = img(row.backdrop_path, 'w780');
    if (backdrop) detail.backdrop = backdrop;
    const desc = String(row.zh_overview || row.overview || '').trim();
    if (desc) detail.description = desc;
    const year = yearOf(row);
    if (year) detail.year = year;
    const score = toNumber(row.vote_average);
    if (score) detail.score = score;
    const type = mapType(row.media_type) || mapType(parsed.type);
    if (type) detail.type = type;
    const tags = [];
    for (const g of Array.isArray(row.genres) ? row.genres : []) {
      const n = g && g.name ? String(g.name).trim() : '';
      if (n) tags.push(n);
    }
    if (tags.length) detail.tags = tags.slice(0, 20);
    const people = [];
    for (const c of Array.isArray(row.cast) ? row.cast.slice(0, 12) : []) {
      const n = typeof c === 'string' ? c : c && (c.name || c.real_name);
      if (n) people.push({ name: String(n).trim(), role: '演员' });
    }
    if (people.length) detail.people = people;
    const runtime = toNumber(row.runtime);
    if (runtime && runtime > 0) detail.durationSec = runtime * 60;
    const released = String(row.release_date || row.first_air_date || '');
    const pm = released.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (pm) detail.publishedAt = Date.UTC(Number(pm[1]), Number(pm[2]) - 1, Number(pm[3]));

    // 播放列表来自多线路搜索结果，按接口返回顺序排列
    const sources = await resolveSources(parsed.type, parsed.tmdbId, ctx);
    const used = {};
    for (const s of sources) {
      const key = s && s.sourceId ? String(s.sourceId) : '';
      if (!key || used[key]) continue;
      const episodes = episodesFrom(s.episodes);
      if (episodes.length === 0) continue;
      used[key] = true;
      const quality = s.quality ? String(s.quality).trim() : '';
      detail.playlists.push({
        id: key,
        label: quality ? String(s.sourceName || key) + ' · ' + quality : String(s.sourceName || key),
        episodes: episodes,
      });
    }
    if (detail.playlists.length === 0) {
      throw fail('CONTENT_LOCKED', '未找到可用片源');
    }
    return detail;
  }

  async function resolvePlayback(params, ctx) {
    const parsed = parseMediaId((params && params.mediaId) || '');
    const episodeId = String((params && params.episodeId) || '');
    const playlistId = String((params && params.playlistId) || '');
    if (!parsed || !EP_RE.test(episodeId)) {
      throw fail('INVALID_ARGUMENT', '无效的播放参数');
    }
    const idx = Number(EP_RE.exec(episodeId)[1]);
    // 地址带时效，播放与刷新时都重新解析
    const sources = await resolveSources(parsed.type, parsed.tmdbId, ctx);
    if (sources.length === 0) throw fail('CONTENT_LOCKED', '未找到可用片源');
    let source = null;
    if (playlistId) {
      source = sources.find((s) => String(s && s.sourceId) === playlistId) || null;
    } else {
      source = sources.find((s) => episodesFrom(s.episodes).length >= idx) || sources[0];
    }
    if (!source) throw fail('NOT_FOUND', '播放列表不存在');
    const episodes = episodesFrom(source.episodes);
    if (idx < 1 || idx > episodes.length) throw fail('NOT_FOUND', '分集不存在');
    // episodesFrom 去掉了空地址，按顺序取回原始地址
    const rawList = (source.episodes || []).filter((ep) => ep && ep.url);
    const target = rawList[idx - 1];
    const url = target ? String(target.url).trim() : '';
    if (!/^https?:\/\//i.test(url)) throw fail('CONTENT_LOCKED', '该分集暂无可用地址');
    let format = 'hls';
    if (/\.mp4(\?|$)/i.test(url)) format = 'progressive';
    else if (/\.m3u8(\?|$)/i.test(url)) format = 'hls';
    return {
      streams: [
        {
          url: url,
          kind: 'media',
          format: format,
          headers: { Referer: (await resolveOrigin()) + '/' },
        },
      ],
    };
  }

  // ---------- 首页与分类 ----------
  async function getSections(params, ctx) {
    const [movies, tvs] = await Promise.all([
      apiGet('/api/tmdb/trending/movie', { v: V_TREND }, ctx),
      apiGet('/api/tmdb/trending/tv', { v: V_TREND }, ctx),
    ]);
    const sections = [];
    const movieRows = Array.isArray(movies) ? movies : movies.results || [];
    const tvRows = Array.isArray(tvs) ? tvs : tvs.results || [];
    const movieItems = movieRows.map(itemFromResult).filter(Boolean);
    const tvItems = tvRows.map(itemFromResult).filter(Boolean);
    if (movieItems.length > 0) {
      // 轮播用横版图
      const banner = [];
      for (const r of movieRows.slice(0, 8)) {
        const it = itemFromResult(r);
        if (!it) continue;
        const bd = img(r.backdrop_path, 'w780');
        if (bd) it.backdrop = bd;
        banner.push(it);
      }
      if (banner.length > 0) {
        sections.push({ id: 'banner', title: '热门推荐', layout: 'banner', imageAspect: 'landscape', items: banner, more: false });
      }
    }
    if (movieItems.length > 0) {
      sections.push({ id: 'movie', title: '热门电影', layout: 'row', items: movieItems.slice(0, 20), more: false });
    }
    if (tvItems.length > 0) {
      sections.push({ id: 'tv', title: '热门剧集', layout: 'row', items: tvItems.slice(0, 20), more: false });
    }
    return { items: sections, next: null };
  }

  async function search(params, ctx) {
    const query = String((params && params.query) || '').trim();
    if (!query) throw fail('INVALID_ARGUMENT', '搜索词不能为空');
    const data = await apiGet('/api/tmdb/search', { q: query, v: V_SEARCH }, ctx);
    const rows = Array.isArray(data) ? data : Array.isArray(data.results) ? data.results : [];
    const items = [];
    for (const r of rows) {
      const it = itemFromResult(r);
      if (it) items.push(it);
    }
    // 站点搜索未分页，一次返回全部结果
    return { items: items, next: null };
  }

  async function trending(params, ctx) {
    const data = await apiGet('/api/tmdb/trending/movie', { v: V_TREND }, ctx);
    const rows = Array.isArray(data) ? data : data.results || [];
    const words = [];
    for (const r of rows) {
      const t = pickTitle(r);
      if (t && words.indexOf(t) < 0) words.push(t);
      if (words.length >= 10) break;
    }
    return words;
  }

  function getCategories() {
    return [
      { id: 'movie', label: '电影' },
      { id: 'tv', label: '剧集' },
    ];
  }

  async function catalogList(params, ctx) {
    const categoryId = String((params && params.categoryId) || '');
    if (categoryId !== 'movie' && categoryId !== 'tv') {
      throw fail('INVALID_ARGUMENT', '无效的分类');
    }
    const data = await apiGet(
      '/api/tmdb/discover/' + categoryId,
      { year: '', genre: '', v: V_DISCOVER },
      ctx
    );
    const rows = Array.isArray(data) ? data : Array.isArray(data.results) ? data.results : [];
    const items = [];
    for (const r of rows) {
      const it = itemFromResult(r);
      if (it) items.push(it);
    }
    // discover 实测不支持翻页，固定返回 20 条
    return { items: items, next: null };
  }

  return {
    endpoints: {
      list: listEndpoints,
    },
    media: {
      getDetail: getDetail,
      resolvePlayback: resolvePlayback,
    },
    search: {
      search: search,
      trending: trending,
    },
    home: {
      getSections: getSections,
    },
    catalog: {
      getCategories: getCategories,
      list: catalogList,
    },
  };
}
