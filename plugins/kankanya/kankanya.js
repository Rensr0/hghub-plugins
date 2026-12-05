/**
 * 看看鸭（kankanya）HPP 源插件 —— 苹果 CMS 站点 + yaplay 取流。
 *
 * 站点形态（kankanya.pro 等镜像，站名蛋蛋鸭/看看鸭）：
 *   - 列表：/show/{类型}-{地区}-{排序}-{题材}-{演员}-{首字母}-{语言}-{?}-{页码}---{?}.html（虚线为筛选槽位）
 *   - 搜索：/search/-------------.html?wd=<词>&page=<N>
 *   - 详情：/detail/<id>.html（多线路，播放链接 /play/<id>-<线路>-<集>.html）
 *   - 取流：播放页 `player_aaaa` 内嵌 vid → POST 取流接口（各镜像不同，由 playerconfig.js 发现）→ {url, type, urlmode}
 *     urlmode=1 → Decode1（atob → 与 md5("test") 逐字异或 → atob → 两置换表映射 A[B.indexOf(ch)]）
 *     urlmode=2 → Decode2（atob → 每 3 字取 1 字符经固定表 (idx+59)%62 映射）
 *   - 发布页 kankanya.vip 列「最新地址」，域名轮换时由 endpoints 刷新
 *
 * 入口人机验证：自动 JS 挑战（页面计算 value/token 后 POST robot.php，会话盖章于 PHPSESSID），
 * 无人工输入；WebView 打开一次即可过门，会话按插件+域名归宿主管理。不去逆向挑战算法。
 * CDN 对带 Referer 的请求一律 403：meta.defaultHeaders 只留 User-Agent，媒体流不附加任何头。
 */
export const meta = {
  id: 'kankanya',
  name: '看看鸭',
  version: '1.0.4',
  protocol: 1,
  description: '看看鸭影视源（kankanya.pro）',
  homepage: 'https://www.kankanya.vip/',
  defaultHeaders: {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  },
  timeouts: { read: 30, playback: 60 },
  linkDomains: ['kankanya.vip', 'kankanya.pro', 'kankanya.fun', 'kankanya.me', 'kankanya.tv', 'kankanya.la', 'kankanya.art'],
};

export default function create(hg) {
  const UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
  const PUBLISH = 'https://www.kankanya.vip/';
  // 静态备选线路（发布页不可达时兜底）；id 用域名，刷新时以发布页为准合并
  const LINES = [
    { id: 'kankanya.pro', label: 'kankanya.pro（推荐）', url: 'https://www.kankanya.pro' },
    { id: 'kankanya.fun', label: 'kankanya.fun', url: 'https://www.kankanya.fun' },
    { id: 'kankanya.me', label: 'kankanya.me', url: 'https://www.kankanya.me' },
    { id: 'kankanya.tv', label: 'kankanya.tv', url: 'https://www.kankanya.tv' },
    { id: 'kankanya.la', label: 'kankanya.la', url: 'https://www.kankanya.la' },
    { id: 'kankanya.art', label: 'kankanya.art', url: 'https://www.kankanya.art' },
  ];
  const DECODE2_KEY = 'PXhw7UT1B0a9kQDKZsjIASmOezxYG4CHo5Jyfg2b8FLpEvRr3WtVnlqMidu6cN';

  function fail(code, message) {
    return new hg.PluginError(code, message);
  }

  // ---------- 网络 ----------
  function isGated(html) {
    return typeof html === 'string' && (html.indexOf('robot.php') >= 0 || /<title>\s*人机验证/.test(html));
  }

  async function getHtml(path, ctx) {
    const res = await hg.http.fetch({
      url: hg.endpoint.url(path),
      method: 'GET',
      headers: { 'User-Agent': UA, Referer: hg.endpoint.url('/') },
      responseType: 'text',
      timeoutMs: 20000,
      maxBytes: 8 * 1024 * 1024,
      retry: 1,
      signal: ctx && ctx.signal,
    });
    if (res.status >= 400) throw fail('UPSTREAM_ERROR', '来源返回错误（' + res.status + '）');
    const html = String(res.data || '');
    if (isGated(html)) throw fail('AUTH_REQUIRED', '需要通过人机验证');
    return html;
  }

  async function postForm(path, form, ctx) {
    const res = await hg.http.fetch({
      url: hg.endpoint.url(path),
      method: 'POST',
      headers: { 'User-Agent': UA, Referer: hg.endpoint.url('/'), 'Content-Type': 'application/x-www-form-urlencoded' },
      body: { form: form },
      responseType: 'text',
      timeoutMs: 20000,
      maxBytes: 2 * 1024 * 1024,
      retry: 0,
      signal: ctx && ctx.signal,
    });
    if (res.status >= 400) throw fail('UPSTREAM_ERROR', '来源返回错误（' + res.status + '）');
    return String(res.data || '');
  }

  // ---------- 取流解码（yaplay/kkyplayer api 的 urlmode 两套） ----------
  // 取流接口各镜像不同：.pro 是 /yaplay/api.php，.me/.fun/.tv/.la/.art 是 /kkyplayer/api.php。
  // playerconfig.js 不过门，parse 字段形如 /yaplay/index.php?vid=，换成 api.php 即 POST 端点。
  const PLAY_API_FALLBACKS = ['/yaplay/api.php', '/kkyplayer/api.php'];
  const playApiByOrigin = {};

  async function discoverPlayApi(ctx) {
    try {
      const res = await hg.http.fetch({
        url: hg.endpoint.url('/static/js/playerconfig.js'),
        method: 'GET',
        headers: { 'User-Agent': UA },
        responseType: 'text',
        timeoutMs: 15000,
        maxBytes: 256 * 1024,
        retry: 0,
        signal: ctx && ctx.signal,
      });
      const text = String(res.data || '');
      const m = text.match(/"parse"\s*:\s*"([^"]+)"/);
      if (m) {
        const p = String(m[1]).split('\\').join('/');
        const api = p.replace(/index\.php[\s\S]*$/, 'api.php');
        if (/^\/[A-Za-z0-9_-]+\/api\.php$/.test(api)) return api;
      }
    } catch (e) {
      if (e && e.code === 'CANCELLED') throw e;
    }
    return null;
  }

  async function postPlayApi(form, ctx) {
    const origin = hg.endpoint.url('/');
    const candidates = [];
    if (playApiByOrigin[origin]) candidates.push(playApiByOrigin[origin]);
    const discovered = await discoverPlayApi(ctx);
    if (discovered && candidates.indexOf(discovered) < 0) candidates.push(discovered);
    for (const p of PLAY_API_FALLBACKS) {
      if (candidates.indexOf(p) < 0) candidates.push(p);
    }
    let lastErr = null;
    for (const path of candidates) {
      try {
        const raw = await postForm(path, form, ctx);
        playApiByOrigin[origin] = path;
        return raw;
      } catch (e) {
        if (e && (e.code === 'CANCELLED' || e.code === 'AUTH_REQUIRED')) throw e;
        lastErr = e;
      }
    }
    throw lastErr || fail('UPSTREAM_CHANGED', '取流接口不可用');
  }

  function decode2(s) {
    const raw = hg.codec.base64Decode(String(s || ''));
    let out = '';
    for (let i = 1; i < raw.length; i += 3) {
      const ch = String.fromCharCode(raw[i]);
      const idx = DECODE2_KEY.indexOf(ch);
      if (idx === -1) out += ch;
      else {
        const t = (idx + 0x3b) % 0x3e;
        out += t < DECODE2_KEY.length ? DECODE2_KEY.charAt(t) : ch;
      }
    }
    return out;
  }

  function decode1(s) {
    const raw = hg.codec.base64Decode(String(s || ''));
    const key = hg.codec.hexEncode(hg.crypto.digest('md5', 'test'));
    const x = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) x[i] = raw[i] ^ key.charCodeAt(i % key.length);
    const three = hg.codec.utf8Decode(hg.codec.base64Decode(hg.codec.utf8Decode(x))).split('/');
    if (three.length < 3) return null;
    const A = JSON.parse(hg.codec.utf8Decode(hg.codec.base64Decode(three[0])));
    const B = JSON.parse(hg.codec.utf8Decode(hg.codec.base64Decode(three[1])));
    const C = hg.codec.utf8Decode(hg.codec.base64Decode(three.slice(2).join('/')));
    let out = '';
    for (let i = 0; i < C.length; i++) {
      const ch = C.charAt(i);
      const j = B.indexOf(ch);
      out += j >= 0 && j < A.length ? A[j] : ch;
    }
    return out;
  }

  function decodeUrl(urlmode, s) {
    const mode = Number(urlmode) || 0;
    if (mode === 2) return decode2(s);
    if (mode === 1) return decode1(s) || '';
    return String(s || '');
  }

  // ---------- 解析 ----------
  function unescapeHtml(s) {
    return String(s || '')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/[\u200b-\u200d\ufeff]/g, '')
      .trim();
  }

  function parseCards(html) {
    const items = [];
    const seen = {};
    const chunks = String(html).split('<a href="/detail/');
    for (let i = 1; i < chunks.length; i++) {
      const c = chunks[i];
      const idm = c.match(/^([A-Za-z0-9]+)\.html"/);
      if (!idm) continue;
      const id = idm[1];
      if (seen[id]) continue;
      seen[id] = 1;
      const tm = c.match(/title="([^"]*)"/);
      const nm = c.match(/module-item-note">([^<]*)</);
      const im = c.match(/data-original="([^"]+)"/) || c.match(/src="(https:[^"]+)"/);
      items.push({
        id: id,
        title: unescapeHtml(tm ? tm[1] : ''),
        cover: im ? im[1] : undefined,
        status: nm && /全|完|正片/.test(nm[1]) ? 'finished' : nm && /更新|连载/.test(nm[1]) ? 'ongoing' : undefined,
      });
    }
    return items;
  }

  function extractPlayer(html) {
    const mark = String(html).indexOf('player_aaaa');
    if (mark < 0) return null;
    const start = String(html).indexOf('{', mark);
    if (start < 0) return null;
    let depth = 0;
    let end = -1;
    for (let k = start; k < html.length; k++) {
      const ch = html.charAt(k);
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          end = k + 1;
          break;
        }
      }
    }
    if (end < 0) return null;
    try {
      return JSON.parse(String(html).slice(start, end));
    } catch (e) {
      return null;
    }
  }

  // 播放页 vid：player_aaaa.encrypt 为 maccms 层编码（0 明文 / 1 base64 / 2 base64 反转）
  function decodeVid(cfg) {
    let vid = String((cfg && cfg.url) || '');
    const enc = Number((cfg && cfg.encrypt) || 0);
    if (enc === 1) {
      try {
        vid = hg.codec.utf8Decode(hg.codec.base64Decode(vid));
      } catch (e) {}
    } else if (enc === 2) {
      try {
        vid = hg.codec.utf8Decode(hg.codec.base64Decode(vid.split('').reverse().join('')));
      } catch (e) {}
    }
    return vid;
  }

  function escapeRe(s) {
    return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function parsePlayGroups(html, mediaId) {
    const re = new RegExp('/play/' + escapeRe(mediaId) + '-(\\d+)-(\\d+)\\.html', 'g');
    const bySrc = {};
    let m;
    while ((m = re.exec(String(html))) !== null) {
      const src = m[1];
      const ep = m[2];
      if (!bySrc[src]) bySrc[src] = [];
      if (bySrc[src].indexOf(ep) < 0) bySrc[src].push(ep);
    }
    return bySrc;
  }

  // 站方 tab 名（自营c/FF有广…）按顺序映射到线路号 1..N
  // 详情页在 data-dropdown-value；播放页 tab 是 <div>/<a class="module-tab-item"> 混排，名在 <span> 或裸文本
  // 播放页有 mobile-box 与 swiper 两份同名 tab，按名字去重只取首次出现
  function parsePlayLabels(html) {
    const labels = {};
    const seen = {};
    const re = /<(?:div|a)\s[^>]*class="[^"]*module-tab-item\b[^"]*"[^>]*>([\s\S]*?)<\/(?:div|a)>/g;
    let m;
    while ((m = re.exec(String(html))) !== null) {
      const dm = m[0].match(/data-dropdown-value="([^"]+)"/);
      const sm = m[1].match(/<span>([^<]*)<\/span>/);
      const raw = sm ? sm[1] : String(m[1]).replace(/<[^>]*>/g, ' ');
      const name = unescapeHtml(dm ? dm[1] : raw).replace(/\s+/g, ' ').trim();
      if (!name || /^\d+$/.test(name) || seen[name]) continue;
      seen[name] = 1;
      labels[String(Object.keys(seen).length)] = name;
    }
    return labels;
  }

  function epSort(a, b) {
    return Number(a) - Number(b);
  }

  function stripTags(s) {
    return unescapeHtml(String(s || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' '));
  }

  // ---------- 列表页 URL（show 路由槽位：0=类型 1=地区 2=排序 3=题材 4=语言 5=首字母 8=页码 11=年份） ----------
  function showPath(typeId, page, sort, f) {
    const slots = ['', '', '', '', '', '', '', '', '', '', '', ''];
    slots[0] = String(typeId || '');
    if (sort) slots[2] = String(sort);
    if (f) {
      if (f.area && f.area[0]) slots[1] = String(f.area[0]);
      if (f.class && f.class[0]) slots[3] = String(f.class[0]);
      if (f.lang && f.lang[0]) slots[4] = String(f.lang[0]);
      if (f.letter && f.letter[0]) slots[5] = String(f.letter[0]);
      if (f.year && f.year[0]) slots[11] = String(f.year[0]);
    }
    slots[8] = String(page || 1);
    return '/show/' + slots.join('-') + '.html';
  }

  // 筛选块按槽位归组；各分类选项不同（如综艺题材=选秀/情感/访谈…），从页面动态解析
  function parseFilterLinks(html, typeId) {
    const slotKind = { 1: 'area', 3: 'class', 4: 'lang', 5: 'letter', 11: 'year' };
    const kindLabel = { area: '地区', class: '剧情', lang: '语言', letter: '字母', year: '年份' };
    const groups = { area: [], class: [], lang: [], letter: [], year: [] };
    const sorts = [];
    const seen = {};
    const re = /<a[^>]+href="\/show\/([^"]+?)\.html"[^>]*>([^<]*)<\/a>/g;
    let m;
    while ((m = re.exec(String(html))) !== null) {
      const text = unescapeHtml(m[2]);
      if (!text || text === '全部') continue;
      const parts = String(m[1]).split('-');
      // 先摘掉类型槽 f0（它与 f1 地区相邻，合并会误吞），其余槽内合并相邻非空段（字母 0-9 含连字符）
      if (parts[0] !== String(typeId)) continue;
      const tokens = [];
      for (let i = 1; i < parts.length; ) {
        if (!parts[i]) {
          i++;
          continue;
        }
        const slot = i;
        let val = parts[i++];
        while (i < parts.length && parts[i]) val += '-' + parts[i++];
        tokens.push({ slot: slot, val: decodeURIComponent(val) });
      }
      for (const t of tokens) {
        if (t.slot === 8) continue;
        if (t.slot === 2) {
          if (!sorts.some((s) => s.id === t.val)) sorts.push({ id: t.val, label: text });
          continue;
        }
        const kind = slotKind[t.slot];
        if (!kind) continue;
        const key = kind + ':' + t.val;
        if (seen[key]) continue;
        seen[key] = 1;
        groups[kind].push({ id: t.val, label: text });
      }
    }
    const out = [];
    for (const kind of ['area', 'class', 'lang', 'letter', 'year']) {
      if (groups[kind].length > 0) out.push({ id: kind, label: kindLabel[kind], options: groups[kind] });
    }
    return { filters: out, sorts: sorts };
  }

  function pageItems(html) {
    return parseCards(html);
  }

  function makePage(items, page, html) {
    const more = /下一页|下页/.test(String(html || ''));
    return {
      items: items,
      next: items.length > 0 && more ? String(page + 1) : null,
    };
  }

  // ---------- 能力 ----------
  async function getSections(_params, ctx) {
    const sections = [];
    const fresh = parseCards(await getHtml('/label/new.html', ctx));
    if (fresh.length > 0) sections.push({ id: 'new', title: '今日更新', layout: 'grid', imageAspect: 'portrait', items: fresh.slice(0, 24), more: true });
    const hot = parseCards(await getHtml('/label/hot.html', ctx));
    if (hot.length > 0) sections.push({ id: 'hot', title: '热榜', layout: 'grid', imageAspect: 'portrait', items: hot.slice(0, 24), more: true });
    return { items: sections, next: null };
  }

  function getCategories() {
    return [
      { id: '1', label: '电影', sorts: [{ id: 'time', label: '最新' }, { id: 'hits', label: '热门' }, { id: 'score', label: '评分' }] },
      { id: '2', label: '剧集', sorts: [{ id: 'time', label: '最新' }, { id: 'hits', label: '热门' }, { id: 'score', label: '评分' }] },
      { id: '3', label: '综艺', sorts: [{ id: 'time', label: '最新' }, { id: 'hits', label: '热门' }, { id: 'score', label: '评分' }] },
      { id: '4', label: '动漫', sorts: [{ id: 'time', label: '最新' }, { id: 'hits', label: '热门' }, { id: 'score', label: '评分' }] },
    ];
  }

  async function listCategory(params, ctx) {
    const cid = String((params && params.categoryId) || '2');
    if (!/^[1-4]$/.test(cid)) throw fail('INVALID_ARGUMENT', '无效的分类');
    const page = Math.max(1, parseInt(String((params && params.cursor) || '1'), 10) || 1);
    const sort = params && params.sort ? String(params.sort) : '';
    const html = await getHtml(showPath(cid, page, sort, params && params.filters), ctx);
    return makePage(pageItems(html), page, html);
  }

  async function getFilters(params, ctx) {
    const cid = String((params && params.categoryId) || '2');
    if (!/^[1-4]$/.test(cid)) throw fail('INVALID_ARGUMENT', '无效的分类');
    const html = await getHtml(showPath(cid, 1, '', null), ctx);
    return parseFilterLinks(html, cid);
  }

  async function search(params, ctx) {
    const q = String((params && params.query) || '').trim();
    if (!q) throw fail('INVALID_ARGUMENT', '搜索词不能为空');
    const page = Math.max(1, parseInt(String((params && params.cursor) || '1'), 10) || 1);
    const path = '/search/-------------.html?wd=' + encodeURIComponent(q) + (page > 1 ? '&page=' + page : '');
    const html = await getHtml(path, ctx);
    return makePage(pageItems(html), page, html);
  }

  async function getDetail(params, ctx) {
    const id = String((params && params.id) || '');
    if (!/^[A-Za-z0-9]+$/.test(id)) throw fail('INVALID_ARGUMENT', '无效的内容参数');
    const html = await getHtml('/detail/' + id + '.html', ctx);
    const hm = html.match(/<h1[^>]*>([^<]*)<\/h1>/);
    const om =
      html.match(/<meta[^>]+property="og:image"[^>]+content="([^"]+)"/) ||
      html.match(/module-info-poster[\s\S]*?data-original="([^"]+)"/) ||
      html.match(/(https:\/\/img\.doubanic\.com\/[^"']+)/);
    // 简介：正文 module-info-introduction-content 的 <p>，回退 meta description（去掉「标题剧情:」前缀）
    let desc = '';
    const im = html.match(/module-info-introduction-content">[\s\S]*?<p>([\s\S]*?)<\/p>/);
    if (im) desc = stripTags(im[1]);
    if (!desc) {
      const dm = html.match(/<meta[^>]+name="description"[^>]+content="([^"]*)"/) || html.match(/<meta[^>]+content="([^"]*)"[^>]+name="description"/);
      if (dm) desc = unescapeHtml(String(dm[1]).replace(/^[^:：]{0,40}剧情[:：]/, ''));
    }
    // 标题下标签行（年份/地区/类型）与信息条目分属两块，别混
    const tags = [];
    let year;
    const tagBlock = html.match(/<div class="module-info-tag">([\s\S]*?)(?:<div class="module-mobile-play"|<div class="module-info-content")/);
    if (tagBlock) {
      const linkRe = /<a[^>]*href="[^"]*"[^>]*>([^<]*)<\/a>/g;
      let a;
      while ((a = linkRe.exec(tagBlock[1])) !== null) {
        const text = unescapeHtml(a[1]);
        if (!text) continue;
        if (/^\d{4}$/.test(text)) {
          year = Number(text);
          continue;
        }
        if (tags.indexOf(text) < 0) tags.push(text);
      }
    }
    // 信息条目（导演/编剧/主演/更新/连载）：module-info-item-title + -content 成对
    const people = [];
    let status;
    let episodeCount;
    let totalEpisodes;
    const itemRe = /module-info-item-title">([^<]+)<\/span>[\s\S]*?module-info-item-content">([\s\S]*?)<\/div>/g;
    let it;
    while ((it = itemRe.exec(html)) !== null) {
      const label = unescapeHtml(it[1]).replace(/[:：]/g, '');
      const block = it[2];
      if (label === '导演' || label === '编剧' || label === '主演') {
        const names = [...block.matchAll(/<a[^>]*>([^<]*)<\/a>/g)].map((x) => unescapeHtml(x[1])).filter(Boolean);
        for (const n of names) people.push({ name: n, role: label });
      } else if (label === '连载') {
        const text = stripTags(block);
        const nums = text.match(/\d+/g);
        if (/全/.test(text)) {
          status = 'finished';
          if (nums) totalEpisodes = Number(nums[nums.length - 1]);
        } else if (/更新|连载/.test(text)) {
          status = 'ongoing';
          if (nums) episodeCount = Number(nums[nums.length - 1]);
        }
      }
    }
    const bySrc = parsePlayGroups(html, id);
    const labels = parsePlayLabels(html);
    const srcIds = Object.keys(bySrc).sort(function (a, b) {
      return Number(a) - Number(b);
    });
    const playlists = [];
    for (const src of srcIds) {
      const eps = bySrc[src].slice().sort(epSort).map(function (ep, i) {
        return { id: src + '-' + ep, index: i + 1, episodeNumber: Number(ep), label: '第' + Number(ep) + '集' };
      });
      playlists.push({ id: src, label: labels[src] || '线路' + src, kind: 'main', episodes: eps });
    }
    if (playlists.length === 0) throw fail('NOT_FOUND', '未找到可播放线路');
    const detail = {
      id: id,
      title: unescapeHtml(hm ? hm[1] : ''),
      playlists: playlists,
    };
    if (om) detail.cover = om[1];
    if (desc) detail.description = desc;
    if (year) detail.year = year;
    if (tags.length > 0) detail.tags = tags;
    if (people.length > 0) detail.people = people;
    if (status) detail.status = status;
    if (episodeCount) detail.episodeCount = episodeCount;
    if (totalEpisodes) detail.totalEpisodes = totalEpisodes;
    return detail;
  }

  // ---------- 取流单线 ----------
  async function resolveOne(mediaId, src, ep, ctx) {
    const playPath = '/play/' + mediaId + '-' + src + '-' + ep + '.html';
    const html = await getHtml(playPath, ctx);
    const cfg = extractPlayer(html);
    const vid = decodeVid(cfg);
    if (!vid) throw fail('UPSTREAM_CHANGED', '未解析到播放凭据');
    const raw = await postPlayApi({ vid: vid }, ctx);
    const jstart = raw.indexOf('{');
    if (jstart < 0) throw fail('UPSTREAM_CHANGED', '取流响应异常');
    let data;
    try {
      const j = JSON.parse(raw.slice(jstart));
      if (Number(j.code) !== 200 || !j.data) throw fail('UPSTREAM_ERROR', '取流失败：' + String(j.message || j.code));
      data = j.data;
    } catch (e) {
      if (e && e.code) throw e;
      throw fail('UPSTREAM_CHANGED', '取流响应解析失败');
    }
    const url = decodeUrl(data.urlmode, data.url);
    if (!/^https?:\/\//.test(url)) throw fail('UPSTREAM_CHANGED', '解码结果不是有效地址');
    const type = String(data.type || '').toLowerCase();
    const isHls = type === 'hls' || type === 'm3u8' || /\.m3u8(\?|$)/i.test(url);
    return { url: url, format: isHls ? 'hls' : 'progressive', html: html };
  }

  // 轻量可达性：取一小段即可；响应体超限说明服务器有应答，视为可用
  async function probePlayable(url, ctx) {
    try {
      const res = await hg.http.fetch({
        url: url,
        method: 'GET',
        headers: { 'User-Agent': UA },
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
    return new Promise(function (resolve, reject) {
      let left = list.length;
      let settled = false;
      let lastErr = null;
      if (left === 0) {
        reject(fail('CONTENT_LOCKED', '所有线路均不可用'));
        return;
      }
      for (const item of list) {
        Promise.resolve()
          .then(function () {
            return run(item);
          })
          .then(
            function (value) {
              if (!settled) {
                settled = true;
                resolve({ item: item, value: value });
              }
            },
            function (err) {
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

  // ---------- 解析播放（多线路竞速：先试请求线路，失败后其余候选并发探测） ----------
  async function resolvePlayback(params, ctx) {
    const mediaId = String((params && params.mediaId) || '');
    const episodeId = String((params && params.episodeId) || '');
    const serverId = String((params && params.serverId) || '');
    if (!/^[A-Za-z0-9]+$/.test(mediaId)) throw fail('INVALID_ARGUMENT', '无效的内容参数');
    const em = episodeId.match(/^(\d+)-(\d+)$/);
    if (!em) throw fail('INVALID_ARGUMENT', '无效的分集参数');
    const epNum = em[2];
    const preferSrc = /^\d+$/.test(serverId) ? serverId : em[1];

    // 先解析请求线路；顺带从播放页拿同集其它线路（站方 tab 都列在页面上）
    let prefer = null;
    let siblingSrcs = [];
    let labels = {};
    try {
      prefer = await resolveOne(mediaId, preferSrc, epNum, ctx);
      labels = parsePlayLabels(prefer.html);
      const groups = parsePlayGroups(prefer.html, mediaId);
      siblingSrcs = Object.keys(groups)
        .filter(function (s) {
          return s !== preferSrc && groups[s].indexOf(epNum) >= 0;
        })
        .sort(function (a, b) {
          return Number(a) - Number(b);
        });
    } catch (e) {
      // 验证门/取消/参数错误必须原样抛，不要吞成「线路不可用」
      if (e && (e.code === 'CANCELLED' || e.code === 'AUTH_REQUIRED' || e.code === 'INVALID_ARGUMENT')) throw e;
      prefer = null;
      // 请求线路失败时不知道兄弟线路，按 1..6 兜底候选
      siblingSrcs = ['1', '2', '3', '4', '5', '6'].filter(function (s) {
        return s !== preferSrc;
      });
    }

    const ordered = [preferSrc].concat(siblingSrcs);
    const candidates = ordered.slice(0, 6);
    const servers = candidates.map(function (s) {
      return { id: s, label: labels[s] || '线路' + s };
    });

    const run = async function (src) {
      const r = src === preferSrc && prefer ? prefer : await resolveOne(mediaId, src, epNum, ctx);
      const alive = await probePlayable(r.url, ctx);
      if (!alive) throw fail('UPSTREAM_ERROR', '该线路地址不可用');
      return r;
    };

    // 先试请求的线路；失败后其余候选并发探测，谁先可用用谁
    let winner = null;
    if (prefer) {
      try {
        winner = { item: preferSrc, value: await run(preferSrc) };
      } catch (e) {
        if (e && (e.code === 'CANCELLED' || e.code === 'AUTH_REQUIRED')) throw e;
      }
    }
    if (!winner) {
      const rest = candidates.slice(1);
      if (rest.length === 0) throw fail('CONTENT_LOCKED', '所有线路均不可用');
      try {
        winner = await firstSuccess(rest, run);
      } catch (e) {
        if (e && (e.code === 'CANCELLED' || e.code === 'AUTH_REQUIRED')) throw e;
        // 全部候选失败：优先透传最有信息量的那条错误
        if (e && e.code === 'UPSTREAM_CHANGED') throw e;
        throw fail('CONTENT_LOCKED', '所有线路均不可用');
      }
    }

    return {
      streams: [
        {
          url: winner.value.url,
          kind: 'media',
          format: winner.value.format,
          serverId: winner.item,
          // 签名 CDN（byteimg/tiktokcdn 等）不挑 Referer；流不附加任何头
        },
      ],
      servers: servers,
      expiresAt: Date.now() + 30 * 60 * 1000,
    };
  }

  function matchUrl(params) {
    const url = String((params && params.url) || '');
    let m = url.match(/\/play\/([A-Za-z0-9]+)-(\d+)-(\d+)\.html/);
    if (m) return { mediaId: m[1], episodeId: m[2] + '-' + m[3] };
    m = url.match(/\/detail\/([A-Za-z0-9]+)\.html/);
    if (m) return { mediaId: m[1] };
    return null;
  }

  // ---------- 站点线路（发布页发现 + 静态备选；协议要求直接返回 Endpoint[]） ----------
  async function listEndpoints(_params, ctx) {
    const items = [];
    const seen = {};
    for (const line of LINES) {
      seen[line.id] = 1;
      items.push({ id: line.id, label: line.label, url: line.url });
    }
    try {
      // 发布页可能同样有人机验证：拿不到就退回静态备选，不阻塞
      const res = await hg.http.fetch({
        url: PUBLISH,
        method: 'GET',
        headers: { 'User-Agent': UA },
        responseType: 'text',
        timeoutMs: 15000,
        maxBytes: 1024 * 1024,
        retry: 0,
        signal: ctx && ctx.signal,
      });
      const html = String(res.data || '');
      const found = {};
      const re = /https:\/\/(www\.)?(kankanya\.[a-z]+)\/?/g;
      let m;
      while ((m = re.exec(html)) !== null) {
        const host = m[2];
        if (seen[host] || found[host]) continue;
        found[host] = 1;
        items.push({ id: host, label: host + '（发布页）', url: 'https://' + host });
      }
    } catch (e) {
      if (e && e.code === 'CANCELLED') throw e;
    }
    return items;
  }

  // ---------- 人机验证（WebView 过门；会话 Cookie 归宿主管理） ----------
  function gateProbeHtml(html) {
    return isGated(html);
  }

  async function authGetProfile(_params, ctx) {
    try {
      const res = await hg.http.fetch({
        url: hg.endpoint.url('/'),
        method: 'GET',
        headers: { 'User-Agent': UA },
        responseType: 'text',
        timeoutMs: 15000,
        maxBytes: 1024 * 1024,
        retry: 0,
        signal: ctx && ctx.signal,
      });
      const html = String(res.data || '');
      if (isGated(html)) return null;
      return { id: 'verified', name: '已通过人机验证' };
    } catch (e) {
      return null;
    }
  }

  function authGetMethods() {
    if (!(hg.env.features || []).includes('webview')) return { methods: [] };
    return {
      methods: [{ id: 'gate', label: '通过人机验证', description: '打开验证页自动放行后关闭窗口即可' }],
    };
  }

  async function authSubmit(params, ctx) {
    const methodId = String((params && params.methodId) || '');
    if (methodId !== 'gate') throw fail('INVALID_ARGUMENT', '未知的验证方式');
    if (!(hg.env.features || []).includes('webview')) throw fail('UNSUPPORTED', '当前环境不支持 WebView');
    await hg.webview.open({
      url: hg.endpoint.url('/'),
      title: '人机验证',
      doneWhen: { cookieNames: ['PHPSESSID'] },
      timeoutSec: 120,
    });
    return { status: 'ok', user: { id: 'verified', name: '已通过人机验证' } };
  }

  async function authLogout(_params, _ctx) {
    await hg.cookies.clear();
  }

  return {
    home: { getSections: getSections },
    catalog: { getCategories: getCategories, list: listCategory, getFilters: getFilters },
    search: { search: search },
    media: { getDetail: getDetail, resolvePlayback: resolvePlayback, matchUrl: matchUrl },
    endpoints: { list: listEndpoints },
    auth: { getMethods: authGetMethods, submit: authSubmit, getProfile: authGetProfile, logout: authLogout },
  };
}
