export const meta = {
  id: 'hhkan',
  name: '好好看',
  version: '1.1.2',
  protocol: 1,
  description: '好好看影视源（hhkan0.com）',
  homepage: 'https://www.hhkan0.com/',
  defaultHeaders: {
    Referer: 'https://www.hhkan0.com/',
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  },
  timeouts: { read: 25, playback: 45 },
  linkDomains: [
    'hhkan0.com', 'www.hhkan0.com',
    'hhkan1.com', 'www.hhkan1.com',
    'hhkan2.com', 'www.hhkan2.com',
    'hhkan3.com', 'www.hhkan3.com',
    'hhkan4.com', 'www.hhkan4.com',
    'hhkan5.com', 'www.hhkan5.com',
    'hhkan6.com', 'www.hhkan6.com',
    'hhkan7.com', 'www.hhkan7.com',
    'hhkan8.com', 'www.hhkan8.com',
    'hhkan9.com', 'www.hhkan9.com',
  ],
};

export default function create(hg) {
  const RESOURCE_BASE = 'https://vres.jzxjlj.com';
  const UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
  const NUM_ID = /^\d+$/;

  // 引导地址：探测与无线路时的兜底。主站镜像为 hhkan0-9.com 的 www 域。
  const BOOTSTRAP = [
    'https://www.hhkan0.com',
    'https://www.hhkan1.com',
    'https://www.hhkan2.com',
    'https://www.hhkan3.com',
    'https://www.hhkan4.com',
    'https://www.hhkan5.com',
    'https://www.hhkan6.com',
    'https://www.hhkan7.com',
    'https://www.hhkan8.com',
    'https://www.hhkan9.com',
  ];
  const ENDPOINT_CACHE_KEY = 'endpoints';
  const ENDPOINT_TTL_SEC = 600;
  const PROBE_TIMEOUT_MS = 3000;

  const CHANNELS = [
    { id: '1', label: '电影', type: 'movie' },
    { id: '2', label: '连续剧', type: 'series' },
    { id: '3', label: '动漫', type: 'anime' },
    { id: '4', label: '综艺纪录', type: 'variety' },
    { id: '6', label: '短剧', type: 'short' },
  ];

  const SORTS = [
    { id: '1', label: '综合' },
    { id: '2', label: '最新' },
    { id: '3', label: '最热' },
    { id: '4', label: '评分' },
  ];

  const TYPE_BY_LABEL = {
    电影: 'movie',
    连续剧: 'series',
    动漫: 'anime',
    综艺: 'variety',
    纪录: 'documentary',
    短剧: 'short',
    直播: 'live',
  };

  function fail(code, message) {
    return new hg.PluginError(code, message);
  }

  function isChallenge(res) {
    return (
      res.status === 850 ||
      (typeof res.data === 'string' && res.data.indexOf('cdndefend_js_cookie') >= 0)
    );
  }

  // cdndefend 质询：求 i 使 SHA1(secret+i) 的第 n1、n1+1 字节为 0xB0、0x0B，
  // cookie 值为 secret+i。n1 取 secret 首字符的十六进制值。
  // 摘要要算几万次，分片 await，避免超出运行时同步时间片被当成死循环中断。
  async function solvePow(secret) {
    const n1 = parseInt(secret.charAt(0), 16);
    if (!(n1 >= 0 && n1 <= 15)) return null;
    const max = 2000000;
    for (let i = 0; i < max; i++) {
      const d = hg.crypto.digest('sha1', secret + String(i));
      if (d[n1] === 0xb0 && d[n1 + 1] === 0x0b) return secret + String(i);
      if ((i & 1023) === 1023) await null;
    }
    return null;
  }

  function extractSecret(html) {
    let m = html.match(/=\[\s*['"]([0-9A-Fa-f]{40})['"]/);
    if (!m) m = html.match(/['"]([0-9A-Fa-f]{40})['"]/);
    return m ? m[1] : null;
  }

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

  async function rawFetch(pathOrUrl, ctx, opts) {
    opts = opts || {};
    let url = pathOrUrl;
    if (!/^https?:\/\//i.test(url)) {
      url = (await resolveOrigin()) + (url.charAt(0) === '/' ? url : '/' + url);
    }
    const req = {
      url: url,
      method: 'GET',
      headers: { 'User-Agent': UA },
      responseType: 'text',
      timeoutMs: opts.timeoutMs || 20000,
      maxBytes: opts.maxBytes || 3 * 1024 * 1024,
      retry: opts.retry !== undefined ? opts.retry : 1,
    };
    if (opts.credentials) req.credentials = opts.credentials;
    if (ctx && ctx.signal) req.signal = ctx.signal;
    return hg.http.fetch(req);
  }

  async function fetchHtml(pathOrUrl, ctx) {
    let res = await rawFetch(pathOrUrl, ctx);
    for (let attempt = 0; attempt < 2 && isChallenge(res); attempt++) {
      const secret = extractSecret(res.data);
      if (!secret) throw fail('UPSTREAM_CHANGED', '站点验证结构已变化');
      const value = await solvePow(secret);
      if (!value) throw fail('UPSTREAM_CHANGED', '站点验证未通过');
      const cookieUrl = res.url || ((await resolveOrigin()) + '/');
      await hg.cookies.set({
        url: cookieUrl,
        cookie: { name: 'cdndefend_js_cookie', value: value, path: '/' },
      });
      res = await rawFetch(pathOrUrl, ctx);
    }
    if (isChallenge(res)) throw fail('UPSTREAM_CHANGED', '站点验证未通过');
    if (res.status === 404) throw fail('NOT_FOUND', '内容不存在');
    if (res.status >= 500) throw fail('UPSTREAM_ERROR', '来源暂时不可用');
    if (!res.ok) throw fail('UPSTREAM_ERROR', '来源返回错误（' + res.status + '）');
    return res;
  }

  function parsePage(res) {
    return hg.html.parse(res.data);
  }

  function attrOf(node, name) {
    const v = node.attr(name);
    return v == null ? '' : String(v);
  }

  function hiddenByStyle(node) {
    const st = attrOf(node, 'style').toLowerCase().replace(/\s+/g, '');
    return st.indexOf('display:none') >= 0;
  }

  function pickVisibleText(nodes) {
    for (const n of nodes) {
      if (hiddenByStyle(n)) continue;
      const t = n.text().trim();
      if (t) return t;
    }
    return '';
  }

  // 封面走资源域（页面内相对路径经 resourceDomainChecker 解析到 vres）。
  // 占位图（logo_placeholder / noneCoverImg）是反爬干扰项，跳过。
  function imageRef(node) {
    if (!node) return undefined;
    const raw = attrOf(node, 'data-original') || attrOf(node, 'src');
    if (!raw) return undefined;
    if (raw.indexOf('logo_placeholder') >= 0) return undefined;
    if (attrOf(node, 'id') === 'noneCoverImg') return undefined;
    if (/^https?:\/\//i.test(raw)) return raw;
    if (raw.indexOf('//') === 0) return 'https:' + raw;
    if (raw.indexOf('/vod1/') === 0) return RESOURCE_BASE + raw;
    return SITE + raw;
  }

  function detailHrefToId(href) {
    const m = String(href || '').match(/\/detail\/(\d+)\.html/);
    return m ? m[1] : null;
  }

  function playHrefToIds(href) {
    const m = String(href || '').match(/\/play\/(\d+)-(\d+)-(\d+)\.html/);
    return m ? { mediaId: m[1], playlistId: m[2], episodeId: m[3] } : null;
  }

  function mapTypeLabel(text) {
    const t = String(text || '').trim();
    if (TYPE_BY_LABEL[t]) return TYPE_BY_LABEL[t];
    for (const key in TYPE_BY_LABEL) {
      if (t.indexOf(key) >= 0) return TYPE_BY_LABEL[key];
    }
    return undefined;
  }

  function parseEpisodeNumber(label) {
    const m = String(label || '').match(/第\s*(\d+(?:\.\d+)?)\s*[集话]/);
    if (!m) return undefined;
    const n = Number(m[1]);
    // 「第20260905集」这类 8 位日期串不是集号
    return n < 1e7 ? n : undefined;
  }

  // 列表卡片：兼容节目列表（a.v-item）与搜索结果（a.search-result-item）。
  // 标题存在“隐藏干扰标题”（style="display: none"），只取可见项。
  function parseCards(root, typeHint) {
    const items = [];
    const anchors = root
      .select('a.v-item[href*="/detail/"]')
      .concat(root.select('a.search-result-item[href*="/detail/"]'));
    for (const a of anchors) {
      const id = detailHrefToId(attrOf(a, 'href'));
      if (!id) continue;
      let title = pickVisibleText(a.select('.v-item-title'));
      if (!title) title = pickVisibleText(a.select('.search-result-item-main .title'));
      if (!title) title = pickVisibleText(a.select('.title'));
      if (!title) continue;
      const item = { id: id, title: title };
      let cover;
      for (const img of a.select('img')) {
        const ref = imageRef(img);
        if (ref) {
          cover = ref;
          break;
        }
      }
      if (cover) item.cover = cover;
      const full = a.text();
      const score = full.match(/豆瓣[:：]\s*([\d.]+)\s*分/);
      if (score) item.score = Number(score[1]);
      const headerType = mapTypeLabel(
        (a.first('.search-result-item-header') || { text: () => '' }).text()
      );
      if (headerType) item.type = headerType;
      else if (typeHint) item.type = typeHint;
      const yearTag = full.match(/(?:^|\s|\/)((?:19|20)\d{2})(?:\s|\/|$)/);
      if (yearTag) item.year = Number(yearTag[1]);
      items.push(item);
    }
    return items;
  }

  function findNextHref(root) {
    for (const a of root.select('a')) {
      const t = a.text().replace(/\s+/g, '');
      if (t === '下一页') {
        const href = attrOf(a, 'href');
        if (href.indexOf('/') === 0) return href;
      }
    }
    return null;
  }

  function toIntPage(cursor) {
    if (cursor == null || cursor === '') return 1;
    const n = parseInt(String(cursor), 10);
    return n >= 1 && n < 100000 ? n : 1;
  }

  async function getSearchToken(ctx, force) {
    const origin = await resolveOrigin();
    const key = 'searchT:' + origin;
    if (!force) {
      const cached = await hg.storage.get(key);
      if (typeof cached === 'string' && cached.length > 0) return cached;
    }
    const res = await fetchHtml('/', ctx);
    const m = res.data.match(/name=["']t["']\s+value=["']([^"']+)["']/);
    if (!m) throw fail('UPSTREAM_CHANGED', '搜索令牌结构已变化');
    const token = m[1].replace(/&amp;/g, '&').replace(/&#61;/g, '=').replace(/&#43;/g, '+');
    await hg.storage.set(key, token, { ttlSec: 1800 });
    return token;
  }

  function showSlotFromHref(href) {
    const m = String(href || '').match(/\/show\/(\d+)-([^-]*)-([^-]*)-([^-]*)-([^-]*)-([^-]*)-([^-]*)\.html/);
    if (!m) return null;
    return { genre: m[2], area: m[3], lang: m[4], year: m[5], order: m[6], page: m[7] };
  }

  function buildShowPath(categoryId, slots) {
    const enc = (s) => encodeURIComponent(s || '');
    return (
      '/show/' +
      categoryId +
      '-' +
      enc(slots.genre) +
      '-' +
      enc(slots.area) +
      '-' +
      enc(slots.lang) +
      '-' +
      enc(slots.year) +
      '-' +
      enc(slots.order || '3') +
      '-' +
      enc(slots.page || '1') +
      '.html'
    );
  }

  function pickFilterValue(filters, key) {
    const arr = filters && filters[key];
    if (!Array.isArray(arr) || arr.length === 0) return '';
    const v = String(arr[0] || '');
    return v === '*' ? '' : v;
  }

  function parseDetailDoc(d, id) {
    const pic = d.first('.detail-pic img');
    let title = pic ? attrOf(pic, 'alt').trim() : '';
    if (!title) {
      const tm = (d.first('title') ? d.first('title').text() : '').split('-')[0].trim();
      title = tm;
    }
    if (!title) {
      const strongs = d.select('.detail-title strong');
      // 标题区插入了隐藏干扰文本，正牌标题在偶数位（与站点 CSS nth-child 规则一致）。
      const even = strongs.filter((_, idx) => idx % 2 === 1);
      title = pickVisibleText(even.length ? even : strongs);
    }
    if (!title) throw fail('UPSTREAM_CHANGED', '详情页结构已变化（标题）');

    const detail = { id: id, title: title, playlists: [] };
    const cover = imageRef(pic);
    if (cover) detail.cover = cover;

    const desc = d.first('.detail-desc');
    if (desc) {
      const dt = desc.text().trim();
      if (dt) detail.description = dt;
    }

    const tags = [];
    for (const a of d.select('.detail-tags-item')) {
      const t = a.text().trim();
      if (!t) continue;
      if (/^\d{4}$/.test(t)) detail.year = Number(t);
      else tags.push(t);
    }
    if (tags.length) detail.tags = tags.slice(0, 20);

    const people = [];
    let published;
    for (const row of d.select('.detail-info-row')) {
      const side = row.first('.detail-info-row-side');
      const main = row.first('.detail-info-row-main');
      if (!side || !main) continue;
      const label = side.text().replace(/[:：]/g, '').trim();
      const value = main.text().trim();
      if (!value) continue;
      if (label.indexOf('导演') >= 0) {
        people.push({ name: value, role: '导演' });
      } else if (label.indexOf('演员') >= 0 || label.indexOf('主演') >= 0) {
        for (const part of value.split('/')) {
          const n = part.trim();
          if (n) people.push({ name: n, role: '演员' });
        }
      } else if (label.indexOf('首映') >= 0 || label.indexOf('上映') >= 0) {
        const p = value.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
        if (p) published = Date.UTC(Number(p[1]), Number(p[2]) - 1, Number(p[3]));
      }
    }
    if (people.length) detail.people = people.slice(0, 20);
    if (published != null) detail.publishedAt = published;

    const sourceItems = d.select('.play-box .source-item').length
      ? d.select('.play-box .source-item')
      : d.select('.source-item');
    const lists = d.select('.episode-list-box-main .episode-list');
    const count = Math.min(sourceItems.length, lists.length);
    let multiEpisodeLists = 0;
    for (let i = 0; i < count; i++) {
      const labelA = pickVisibleText(sourceItems[i].select('.source-item-label'));
      const labelB = pickVisibleText(sourceItems[i].select('.source-item-sublabel'));
      const playlist = { id: '', label: (labelA + ' ' + labelB).trim() || '线路' + (i + 1), episodes: [] };
      let lineSeg = '';
      for (const ep of lists[i].select('a.episode-item')) {
        const ids = playHrefToIds(attrOf(ep, 'href'));
        if (!ids) continue;
        if (!lineSeg) lineSeg = ids.playlistId;
        const span = ep.first('span');
        const epLabel = (span ? span.text() : ep.text()).trim();
        const idxAttr = parseInt(attrOf(ep, 'data-index'), 10);
        const episode = {
          id: ids.episodeId,
          index: idxAttr >= 1 ? idxAttr : playlist.episodes.length + 1,
        };
        if (epLabel) {
          episode.label = epLabel;
          episode.title = epLabel;
        }
        const num = parseEpisodeNumber(epLabel);
        if (num != null) episode.episodeNumber = num;
        playlist.episodes.push(episode);
      }
      if (playlist.episodes.length) {
        if (playlist.episodes.length > 1) multiEpisodeLists++;
        // 稳定 ID：线路类型段 + 该线最小分集的真实 play id。站点增删线路不会改变它
        let minEp = playlist.episodes[0].id;
        for (const ep of playlist.episodes) {
          if (Number(ep.id) < Number(minEp)) minEp = ep.id;
        }
        playlist.id = lineSeg + '-' + minEp;
        detail.playlists.push(playlist);
      }
    }
    if (!detail.playlists.length) throw fail('UPSTREAM_CHANGED', '详情页结构已变化（选集）');
    detail.type = multiEpisodeLists * 2 > detail.playlists.length ? 'series' : 'movie';
    return detail;
  }

  async function getDetail(params, ctx) {
    const id = String((params && params.id) || '');
    if (!NUM_ID.test(id)) throw fail('INVALID_ARGUMENT', '无效的内容 ID');
    const res = await fetchHtml('/detail/' + id + '.html', ctx);
    return parseDetailDoc(parsePage(res), id);
  }

  function playlistUrlSegment(playlistId) {
    // 形如 "4-2118510"：点前为播放页地址第二段（线路类型），点后为该线最小分集的真实 play id。
    // 用 play id 做锚点而不是列表序号——站点增删线路时序号会移位，play id 不变。
    const seg = String(playlistId).split('-')[0];
    return NUM_ID.test(seg) ? seg : null;
  }

  // ---------- 首播选线：自动跳过不可播线路 ----------
  function detectFormat(url, type) {
    if (type.indexOf('mpegURL') >= 0 || /\.m3u8(\?|$)/i.test(url)) return 'hls';
    if (type.indexOf('mp4') >= 0 || /\.(mp4|flv)(\?|$)/i.test(url)) return 'progressive';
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

  async function resolvePlayback(params, ctx) {
    const mediaId = String((params && params.mediaId) || '');
    const episodeId = String((params && params.episodeId) || '');
    let playlistId = String((params && params.playlistId) || '');
    if (!NUM_ID.test(mediaId) || !NUM_ID.test(episodeId)) {
      throw fail('INVALID_ARGUMENT', '无效的播放参数');
    }
    if (playlistId && !playlistUrlSegment(playlistId)) {
      throw fail('INVALID_ARGUMENT', '无效的播放列表 ID');
    }
    const detail = await getDetail({ id: mediaId }, ctx);
    // 分集 id 是线路内独有的，先定位它在列表中的序号，再按同序号找各线路候选
    let idx = 0;
    if (playlistId) {
      const pl = detail.playlists.find((p) => p.id === playlistId);
      if (!pl) throw fail('NOT_FOUND', '播放列表不存在');
      const ep = pl.episodes.find((e) => e.id === episodeId);
      if (!ep) throw fail('NOT_FOUND', '分集不存在');
      idx = ep.index;
    } else {
      for (const pl of detail.playlists) {
        const ep = pl.episodes.find((e) => e.id === episodeId);
        if (ep) {
          idx = ep.index;
          playlistId = pl.id;
          break;
        }
      }
      if (!idx) throw fail('NOT_FOUND', '分集不存在');
    }
    const usable = detail.playlists.filter((pl) => pl.episodes.some((e) => e.index === idx));
    const requested = playlistId ? usable.find((p) => p.id === playlistId) : null;
    const ordered = [];
    if (requested) ordered.push(requested);
    for (const pl of usable) {
      if (pl !== requested) ordered.push(pl);
    }
    const candidates = ordered.slice(0, 6).map((pl) => {
      const ep = pl.episodes.find((e) => e.index === idx);
      return {
        id: pl.id,
        label: pl.label,
        seg: playlistUrlSegment(pl.id),
        epId: ep.id,
      };
    });
    const servers = candidates.map((c) => ({ id: c.id, label: c.label }));

    const run = async (line) => {
      // reason 为 refresh 时同样直接重取，不返回缓存地址
      const res = await fetchHtml(
        '/play/' + mediaId + '-' + line.seg + '-' + line.epId + '.html',
        ctx
      );
      const m = res.data.match(
        /playSource\s*=\s*\{\s*src:\s*"([^"]*)"\s*,\s*type:\s*"([^"]*)"/
      );
      if (!m) throw fail('UPSTREAM_ERROR', '该线路播放页结构异常');
      const src = m[1];
      const type = m[2];
      if (!src) throw fail('CONTENT_LOCKED', '该播放线路仅供 APP 端观看');
      let url = src;
      if (url.indexOf('//') === 0) url = 'https:' + url;
      if (!/^https?:\/\//i.test(url)) {
        url = (await resolveOrigin()) + (url.charAt(0) === '/' ? url : '/' + url);
      }
      const alive = await probePlayable(url, ctx);
      if (!alive) throw fail('UPSTREAM_ERROR', '该线路地址不可用');
      return { url: url, format: detectFormat(url, type) };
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
    return {
      streams: [
        {
          url: winner.value.url,
          kind: 'media',
          format: winner.value.format,
          headers: {
            Referer: syncCurrentOrigin() ? syncCurrentOrigin() + '/' : SITE + '/',
          },
          serverId: winner.item.id,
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
    if (!/^(?:www\.)?hhkan[0-9]\.com$/.test(host)) return null;
    const path = m[2];
    let pm = path.match(/^\/detail\/(\d+)\.html$/);
    if (pm) return { mediaId: pm[1] };
    pm = path.match(/^\/play\/(\d+)-(\d+)-(\d+)\.html$/);
    if (pm) return { mediaId: pm[1], episodeId: pm[3] };
    return null;
  }

  async function fetchSearchPage(query, page, token, ctx) {
    return fetchHtml(
      '/search?k=' +
        encodeURIComponent(query) +
        '&t=' +
        encodeURIComponent(token) +
        (page > 1 ? '&page=' + page : ''),
      ctx
    );
  }

  async function search(params, ctx) {
    const query = String((params && params.query) || '').trim();
    if (!query) throw fail('INVALID_ARGUMENT', '搜索词不能为空');
    const page = toIntPage(params && params.cursor);
    const token = await getSearchToken(ctx, false);
    let res = await fetchSearchPage(query, page, token, ctx);
    let d = parsePage(res);
    let totalMatch = res.data.match(
      /找到\s*<span class="highlight-text">\s*(\d+)\s*<\/span>\s*部影片/
    );
    // 缓存令牌可能失效：首页取新令牌重试一次。
    if (totalMatch && Number(totalMatch[1]) === 0 && page === 1) {
      const fresh = await getSearchToken(ctx, true);
      if (fresh !== token) {
        const res2 = await fetchSearchPage(query, page, fresh, ctx);
        const t2 = res2.data.match(
          /找到\s*<span class="highlight-text">\s*(\d+)\s*<\/span>\s*部影片/
        );
        if (!t2 || Number(t2[1]) !== 0) {
          res = res2;
          d = parsePage(res2);
          totalMatch = t2;
        }
      }
    }
    const items = parseCards(d);
    const next = findNextHref(d) ? String(page + 1) : null;
    const out = { items: items, next: next };
    if (totalMatch) out.total = Number(totalMatch[1]);
    return out;
  }

  async function trending(params, ctx) {
    const res = await fetchHtml('/', ctx);
    const d = parsePage(res);
    const words = [];
    for (const a of d.select('.search-rec .search-tag a')) {
      const w = a.text().trim();
      if (w && words.indexOf(w) < 0) words.push(w);
      if (words.length >= 10) break;
    }
    return words;
  }

  async function getSections(params, ctx) {
    const res = await fetchHtml('/', ctx);
    const d = parsePage(res);
    const sections = [];

    const bannerItems = [];
    for (const a of d.select('a.carousel-item')) {
      const id = detailHrefToId(attrOf(a, 'href'));
      if (!id) continue;
      const item = {
        id: id,
        title: pickVisibleText(a.select('.carousel-item-title')) || '推荐',
      };
      let cover;
      for (const img of a.select('img')) {
        const ref = imageRef(img);
        if (ref) {
          cover = ref;
          break;
        }
      }
      if (cover) item.backdrop = cover;
      bannerItems.push(item);
    }
    if (bannerItems.length) {
      sections.push({
        id: '0:',
        title: '推荐',
        layout: 'banner',
        imageAspect: 'landscape',
        items: bannerItems.slice(0, 10),
        more: false,
      });
    }

    const boxes = d.select('div.section-box');
    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i];
      const title = pickVisibleText(box.select('.section-header-title'));
      const items = parseCards(box);
      if (!items.length) continue;
      let morePath = '';
      for (const a of box.select('a')) {
        const t = a.text().replace(/\s+/g, '');
        const href = attrOf(a, 'href');
        if ((t === '查看更多' || t === '更多') && href.indexOf('/') === 0) {
          morePath = href;
          break;
        }
      }
      // 专题页无可用列表结构，不提供“查看更多”。
      if (morePath.indexOf('/topic') === 0) morePath = '';
      sections.push({
        id: String(i + 1) + ':' + morePath,
        title: title || '列表' + (i + 1),
        layout: 'row',
        items: items.slice(0, 20),
        more: morePath ? true : false,
      });
    }
    return { items: sections, next: null };
  }

  async function listSection(params, ctx) {
    const sid = String((params && params.sectionId) || '');
    const sep = sid.indexOf(':');
    const path = sep >= 0 ? sid.slice(sep + 1) : '';
    if (!path || path.indexOf('/') !== 0) {
      throw fail('UNSUPPORTED', '该分区不支持展开');
    }
    const cursor = params && params.cursor ? String(params.cursor) : '';
    const target = cursor && cursor.indexOf('/') === 0 ? cursor : path;
    const res = await fetchHtml(target, ctx);
    const d = parsePage(res);
    return { items: parseCards(d), next: findNextHref(d) };
  }

  function getCategories() {
    return CHANNELS.map((c) => ({ id: c.id, label: c.label }));
  }

  async function getFilters(params, ctx) {
    const categoryId = String((params && params.categoryId) || '');
    if (!NUM_ID.test(categoryId)) throw fail('INVALID_ARGUMENT', '无效的分类');
    const res = await fetchHtml('/show/' + categoryId + '-'.repeat(6) + '.html', ctx);
    const d = parsePage(res);
    const filters = [];
    for (const row of d.select('div.filter-row')) {
      const side = row.first('.filter-row-side');
      const label = side ? side.text().replace(/[:：]/g, '').trim() : '';
      const options = [];
      for (const a of row.select('a.filter-item, a.filter-item-active')) {
        const text = a.text().trim();
        if (!text) continue;
        const slots = showSlotFromHref(attrOf(a, 'href'));
        let optId = '*';
        if (slots) {
          if (label.indexOf('类型') === 0) optId = slots.genre || '*';
          else if (label.indexOf('地区') === 0) optId = slots.area || '*';
          else if (label.indexOf('语言') === 0) optId = slots.lang || '*';
          else if (label.indexOf('年份') === 0) optId = slots.year || '*';
        }
        options.push({ id: optId, label: text });
      }
      if (!options.length) continue;
      if (label.indexOf('排序') === 0) continue;
      let key = 'f' + filters.length;
      if (label.indexOf('类型') === 0) key = 'genre';
      else if (label.indexOf('地区') === 0) key = 'area';
      else if (label.indexOf('语言') === 0) key = 'lang';
      else if (label.indexOf('年份') === 0) key = 'year';
      filters.push({ id: key, label: label.replace(/[:：]$/, ''), options: options });
    }
    return { filters: filters, sorts: SORTS };
  }

  async function list(params, ctx) {
    const categoryId = String((params && params.categoryId) || '');
    if (!NUM_ID.test(categoryId)) throw fail('INVALID_ARGUMENT', '无效的分类');
    const page = toIntPage(params && params.cursor);
    const filters = (params && params.filters) || {};
    const slots = {
      genre: pickFilterValue(filters, 'genre'),
      area: pickFilterValue(filters, 'area'),
      lang: pickFilterValue(filters, 'lang'),
      year: pickFilterValue(filters, 'year'),
      order: (params && params.sort) || '3',
      page: String(page),
    };
    const res = await fetchHtml(buildShowPath(categoryId, slots), ctx);
    const d = parsePage(res);
    const ch = CHANNELS.find((c) => c.id === categoryId);
    return {
      items: parseCards(d, ch ? ch.type : undefined),
      next: findNextHref(d) ? String(page + 1) : null,
    };
  }

  // 线路探测：GET 根路径，850 质询或 2xx 都算活着，按延时排序。
  async function probeOrigin(origin, ctx) {
    const t0 = Date.now();
    try {
      const res = await rawFetch(origin + '/', ctx, {
        timeoutMs: PROBE_TIMEOUT_MS,
        maxBytes: 1024 * 1024,
        retry: 0,
        credentials: 'omit',
      });
      const ms = Date.now() - t0;
      const body = typeof res.data === 'string' ? res.data : '';
      const ok = res.ok || res.status === 850 || body.indexOf('cdndefend_js_cookie') >= 0;
      return { origin: origin, ms: ms, ok: ok };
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
    const probed = await Promise.all(BOOTSTRAP.map((origin) => probeOrigin(origin, ctx)));
    const alive = probed.filter((p) => p.ok).sort((a, b) => a.ms - b.ms);
    // 全挂时也返回完整引导列表，保证非空。
    const chosen = alive.length > 0 ? alive : probed;
    const items = chosen.map((p) => ({
      id: p.origin.replace(/^https:\/\/(?:www\.)?/, '').replace(/\.com$/, ''),
      label: p.origin.replace(/^https:\/\//, ''),
      url: p.origin,
    }));
    await hg.storage.set(ENDPOINT_CACHE_KEY, { at: Date.now(), items: items }, { ttlSec: ENDPOINT_TTL_SEC });
    return items;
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
      getFilters: getFilters,
      list: list,
    },
  };
}
