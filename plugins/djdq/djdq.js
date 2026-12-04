export const meta = {
  id: 'djdq',
  name: '短剧大全',
  version: '1.0.4',
  protocol: 1,
  description: '短剧大全影视源（djdq.org）',
  homepage: 'https://djdq.org/',
  defaultHeaders: {
    Referer: 'https://djdq.org/',
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  },
  timeouts: { read: 25, playback: 45 },
  linkDomains: ['djdq.org', 'www.djdq.org'],
};

export default function create(hg) {
  const BASE = 'https://djdq.org';
  const UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
  const NUM_ID = /^\d+$/;
  const EP_RE = /^e(\d+)$/;

  const CATEGORIES = [
    { id: 'latest', label: '最新', path: '/latest' },
    { id: 'finished', label: '完结', path: '/finished' },
    { id: 'rank', label: '榜单', path: '/rank' },
    { id: 'real', label: '真人剧', path: '/real' },
    { id: 'comic', label: 'AI漫剧', path: '/comic' },
    { id: 'cat:dushi', label: '都市短剧', path: '/category/dushi' },
    { id: 'cat:guzhuang', label: '古装短剧', path: '/category/guzhuang' },
    { id: 'cat:chuanyue', label: '穿越短剧', path: '/category/chuanyue' },
    { id: 'cat:baju', label: '霸总短剧', path: '/category/baju' },
    { id: 'cat:chongsheng', label: '重生短剧', path: '/category/chongsheng' },
    { id: 'cat:nixi', label: '逆袭短剧', path: '/category/nixi' },
    { id: 'cat:xuanyi', label: '悬疑短剧', path: '/category/xuanyi' },
    { id: 'cat:cibian', label: '擦边短剧', path: '/category/cibian' },
  ];

  function fail(code, message) {
    return new hg.PluginError(code, message);
  }

  // ---------- 网络 ----------
  async function getHtml(path, query, ctx) {
    const res = await hg.http.fetch({
      url: BASE + path,
      method: 'GET',
      headers: { 'User-Agent': UA, Referer: BASE + '/', Accept: 'text/html' },
      query: query,
      responseType: 'text',
      timeoutMs: 20000,
      maxBytes: 6 * 1024 * 1024,
      retry: 1,
      signal: ctx && ctx.signal,
    });
    if (res.status === 404) throw fail('NOT_FOUND', '内容不存在');
    if (res.status >= 400) throw fail('UPSTREAM_ERROR', '来源返回错误（' + res.status + '）');
    return String(res.data || '');
  }

  // ---------- HTML / RSC 解析 ----------
  function unescapeJs(s) {
    return s.replace(/\\(u[0-9a-fA-F]{4}|.)/g, function (_all, c) {
      if (c.charAt(0) === 'u') return String.fromCharCode(parseInt(c.slice(1), 16));
      const map = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '0': '\0' };
      return map[c] !== undefined ? map[c] : c;
    });
  }

  // Next.js RSC flight：把 self.__next_f.push([1,"..."]) 的字符串体拼回来
  function extractFlight(html) {
    const parts = [];
    const re = /self\.__next_f\.push\(\[1,"((?:[^"\\]|\\.)*)"\]\)/g;
    let m;
    while ((m = re.exec(html)) !== null) parts.push(unescapeJs(m[1]));
    return parts.join('\n');
  }

  function balancedSlice(text, start) {
    let depth = 0;
    for (let i = start; i < text.length; i++) {
      const c = text.charAt(i);
      if (c === '[' || c === '{') depth++;
      else if (c === ']' || c === '}') {
        depth--;
        if (depth === 0) return text.slice(start, i + 1);
      }
    }
    return null;
  }

  // 详情页 flight 里的播放数据：eps:[{ep,urls:[{u,full}|"$N"]}]，"$N" 指向共享行
  function parseFlightEps(html) {
    const flight = extractFlight(html);
    const defs = {};
    const defRe = /(\d+):\{"u":"(https:[^"]+)","full":(true|false)\}/g;
    let dm;
    while ((dm = defRe.exec(flight)) !== null) defs[dm[1]] = { u: dm[2], full: dm[3] === 'true' };
    const mark = flight.indexOf('"eps":[');
    if (mark < 0) return null;
    const arrStart = flight.indexOf('[', mark);
    const arrText = balancedSlice(flight, arrStart);
    if (!arrText) return null;
    let arr;
    try {
      arr = JSON.parse(arrText);
    } catch (e) {
      return null;
    }
    if (!Array.isArray(arr)) return null;
    const eps = [];
    for (const row of arr) {
      const ep = row && Number(row.ep);
      const urls = [];
      for (const u of row && Array.isArray(row.urls) ? row.urls : []) {
        if (typeof u === 'string' && u.charAt(0) === '$') {
          const ref = defs[u.slice(1)];
          if (ref) urls.push({ u: ref.u, full: ref.full });
        } else if (u && typeof u.u === 'string') {
          urls.push({ u: u.u, full: !!u.full });
        }
      }
      if (ep > 0 && urls.length > 0) eps.push({ ep: ep, urls: urls });
    }
    eps.sort(function (a, b) {
      return a.ep - b.ep;
    });
    // 返回空数组表示「结构在、线路全挂」（站点会置 play:0 并提示实测无法播放），
    // 与 null（结构变了）区分，避免把资源维护误报成 UPSTREAM_CHANGED
    return eps;
  }

  function parseCards(html) {
    const items = [];
    const re = /<a class="card" href="\/drama\/(\d+)"[^>]*>([\s\S]*?)<\/a>/g;
    let m;
    while ((m = re.exec(html)) !== null) {
      const id = m[1];
      const body = m[2];
      const nameM = body.match(/<div class="name">([^<]*)<\/div>/);
      const imgM = body.match(/<img src="([^"]*)"/);
      const epM = body.match(/<span class="ep">([^<]*)<\/span>/);
      const tags = [];
      const tagRe = /<b>([^<]*)<\/b>/g;
      let t;
      while ((t = tagRe.exec(body)) !== null) if (t[1].trim()) tags.push(t[1].trim());
      const title = nameM ? nameM[1].trim() : '';
      if (!title) continue;
      const item = {
        id: id,
        title: title,
        type: 'short',
        cover: imgM ? imgM[1] : undefined,
        tags: tags.length > 0 ? tags : undefined,
      };
      const ym = tags.find(function (g) {
        return /^(19|20)\d{2}$/.test(g);
      });
      if (ym) item.year = Number(ym);
      const statusM = epM ? epM[1].trim() : '';
      if (statusM === '全集') item.status = 'finished';
      else if (/^\d+$/.test(statusM)) {
        item.status = 'ongoing';
        item.episodeCount = Number(statusM);
      }
      items.push(item);
    }
    return items;
  }

  // 榜单页是排行条目（li > i.no + img.th + .rn + .hit），不是卡片网格
  function parseRank(html) {
    const items = [];
    const re = /<li>[\s\S]*?<a href="\/drama\/(\d+)"[^>]*>([^<]+)<\/a><p>([^<]*)<\/p>[\s\S]*?<\/li>/g;
    let m;
    while ((m = re.exec(html)) !== null) {
      const tags = m[3]
        .split('·')
        .map(function (s) {
          return s.trim();
        })
        .filter(function (s) {
          return s && !/^(19|20)\d{2}$/.test(s) && !/^全?\d+集$/.test(s);
        });
      const item = {
        id: m[1],
        title: m[2].trim(),
        type: 'short',
        tags: tags.length > 0 ? tags : undefined,
      };
      const ym = m[3].match(/((?:19|20)\d{2})/);
      if (ym) item.year = Number(ym[1]);
      if (/已完结|全\d+集/.test(m[3])) item.status = 'finished';
      const coverM = m[0].match(/<img class="th" src="([^"]*)"/);
      if (coverM) item.cover = coverM[1];
      const hotM = m[0].match(/热度\s*<b>(\d+)<\/b>/);
      if (hotM) item.stats = { hot: Number(hotM[1]) };
      items.push(item);
    }
    return items;
  }

  function parseList(html, path) {
    if (path.indexOf('/rank') === 0) {
      const r = parseRank(html);
      if (r.length > 0) return r;
    }
    return parseCards(html);
  }

  function hasNextPage(html, page, pathPrefix) {
    const next = page + 1;
    const re = new RegExp('href="[^"]*page=' + next + '(?:&|")');
    return re.test(html);
  }

  function parseMeta(html, key) {
    const re = new RegExp('<meta[^>]+(?:property|name)="' + key + '"[^>]+content="([^"]*)"', 'i');
    const m = html.match(re);
    return m ? m[1].trim() : '';
  }

  // ---------- 详情 ----------
  function parseDetail(html, id) {
    const eps = parseFlightEps(html);
    if (!eps) throw fail('UPSTREAM_CHANGED', '未解析到分集数据');
    if (eps.length === 0) throw fail('CONTENT_LOCKED', '该内容当前无可用线路，站点资源维护中');
    const titleM = html.match(/<h1 class="ttl">([^<]*)<\/h1>/);
    const title = titleM
      ? titleM[1].trim()
      : parseMeta(html, 'og:title').replace(/短剧全集免费在线观看.*$/, '') || id;
    const desc = parseMeta(html, 'description');
    const coverM = html.match(/<meta property="og:image" content="([^"]*)"/);
    const tipsM = html.match(/<div class="tips">([^<]*)<\/div>/);
    const tips = tipsM ? tipsM[1].trim() : '';
    const statusM = html.match(/状态:([^<·]*)/);
    const yearM = tips.match(/((?:19|20)\d{2})/);
    const actors = [];
    const actorRe = /<a href="\/actor\/[^"]*"[^>]*>([^<]+)<\/a>/g;
    let am;
    while ((am = actorRe.exec(html)) !== null) {
      const n = am[1].trim();
      if (n && actors.indexOf(n) < 0) actors.push(n);
    }
    const updateM = html.match(/更新:([^<]*)/);

    const detail = {
      id: id,
      title: title,
      type: 'short',
      cover: coverM ? coverM[1] : BASE + '/cover/' + id,
      description: desc || undefined,
      year: yearM ? Number(yearM[1]) : undefined,
      status: statusM && /完结/.test(statusM[1]) ? 'finished' : 'ongoing',
      episodeCount: eps.length,
      totalEpisodes: eps.length,
    };
    const tagList = tips
      .split('·')
      .map(function (s) {
        return s.trim();
      })
      .filter(function (s) {
        return s && !/^(19|20)\d{2}$/.test(s) && !/^全?\d+集$/.test(s) && !/^更新/.test(s);
      });
    if (tagList.length > 0) detail.tags = tagList;
    if (actors.length > 0) {
      detail.people = actors.map(function (n) {
        return { name: n, role: '演员' };
      });
    }
    if (updateM) {
      const t = Date.parse(updateM[1].trim());
      if (!isNaN(t)) detail.updatedAt = t;
    }
    // 线路逐条建成播放列表（与站点「N 条线路」一致），集数按该线实际覆盖展开
    detail.playlists = buildLines(eps).map(function (l) {
      return {
        id: l.id,
        label: (l.full ? '合集线 · ' : '分集线 · ') + hostOf(l.sample),
        kind: 'main',
        episodes: eps
          .filter(function (e) {
            return !!l.urls[e.ep];
          })
          .map(function (e) {
            return {
              id: 'e' + e.ep,
              index: e.ep,
              episodeNumber: e.ep,
              label: '第' + e.ep + '集',
              title: '第' + e.ep + '集',
            };
          }),
      };
    });
    if (detail.playlists.length === 0) {
      throw fail('CONTENT_LOCKED', '该内容当前无可用线路，站点资源维护中');
    }
    return detail;
  }

  // ---------- 播放 ----------
  // 线路稳定身份：分集线（full:false）按主机名，合集线（full:true）按整部地址
  function lineKey(entry) {
    if (!entry.full) {
      const m = String(entry.u).match(/^https?:\/\/([^/]+)/i);
      return 'E:' + (m ? m[1].toLowerCase() : entry.u);
    }
    return 'F:' + entry.u;
  }

  function buildLines(eps) {
    const map = {};
    for (const e of eps) {
      for (const entry of e.urls) {
        const key = lineKey(entry);
        if (!map[key]) map[key] = { id: key, full: !!entry.full, urls: {}, sample: entry.u };
        map[key].urls[e.ep] = entry.u;
      }
    }
    const lines = Object.keys(map).map(function (k) {
      return map[k];
    });
    // 分集线在前（边界准确），合集线按地址排定序
    lines.sort(function (a, b) {
      if (a.full !== b.full) return a.full ? 1 : -1;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    return lines;
  }

  function hostOf(url) {
    const m = String(url).match(/^https?:\/\/([^/]+)/i);
    return m ? m[1] : url;
  }

  // 可达性检查：HEAD 轻探（无请求体、与 Range 无关）。
  // 明确 4xx/5xx 才判死；网络类不确定错误按可达处理，交给播放链去试
  async function probePlayable(url, ctx) {
    try {
      const res = await hg.http.fetch({
        url: url,
        method: 'HEAD',
        headers: { 'User-Agent': UA, Referer: BASE + '/' },
        responseType: 'bytes',
        maxBytes: 1024,
        timeoutMs: 5000,
        retry: 0,
        signal: ctx && ctx.signal,
      });
      return res.ok;
    } catch (e) {
      if (e && e.code === 'CANCELLED') throw e;
      return true;
    }
  }

  function firstSuccess(list, run) {
    return new Promise(function (resolve, reject) {
      let left = list.length;
      let settled = false;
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
              left--;
              if (left === 0 && !settled) {
                settled = true;
                reject(fail('CONTENT_LOCKED', '所有线路均不可用'));
              }
            }
          );
      }
    });
  }

  async function resolvePlayback(params, ctx) {
    const mediaId = String((params && params.mediaId) || '');
    const episodeId = String((params && params.episodeId) || '');
    if (!NUM_ID.test(mediaId)) throw fail('INVALID_ARGUMENT', '无效的作品参数');
    const em = episodeId.match(EP_RE);
    if (!em) throw fail('INVALID_ARGUMENT', '无效的分集参数');
    const ep = Number(em[1]);
    const html = await getHtml('/drama/' + mediaId, null, ctx);
    const eps = parseFlightEps(html);
    if (!eps) throw fail('UPSTREAM_CHANGED', '未解析到分集数据');
    if (eps.length === 0) throw fail('CONTENT_LOCKED', '该内容当前无可用线路，站点资源维护中');
    const target = eps.find(function (e) {
      return e.ep === ep;
    });
    if (!target) throw fail('NOT_FOUND', '分集不存在');
    const lines = buildLines(eps);
    const usable = lines.filter(function (l) {
      return !!l.urls[ep];
    });
    if (usable.length === 0) throw fail('CONTENT_LOCKED', '该分集暂无可用地址');

    const want = String((params && params.serverId) || (params && params.playlistId) || '');
    const requested = want
      ? usable.find(function (l) {
          return l.id === want;
        }) || null
      : null;
    const ordered = [];
    if (requested) ordered.push(requested);
    for (const l of usable) if (l !== requested) ordered.push(l);
    const candidates = ordered.slice(0, 6);
    const servers = usable.map(function (l) {
      return {
        id: l.id,
        label: (l.full ? '合集线 · ' : '分集线 · ') + hostOf(l.sample),
      };
    });

    const run = async function (line) {
      const url = line.urls[ep];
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

    const chosen = winner.item;
    const url = winner.value;
    const stream = {
      url: url,
      kind: 'media',
      format: 'hls',
      label: chosen.full ? '合集线' : '分集线',
      serverId: chosen.id,
      headers: { Referer: BASE + '/', 'User-Agent': UA },
    };
    // 合集线是整部拼接的 m3u8，按站点同款等分方式切出本集分片
    if (chosen.full) {
      stream.transforms = {
        playlist: { type: 'plugin', name: 'ep-slice', state: { ep: ep, total: eps.length } },
      };
    }
    return {
      streams: [stream],
      servers: servers.slice(0, 20),
    };
  }

  // 合集 m3u8 切片：纯计算，不联网
  function slicePlaylist(text, ep, total) {
    const lines = String(text).split(/\r?\n/);
    const header = [];
    const segs = [];
    let cur = null;
    let seen = false;
    for (const line of lines) {
      if (line.indexOf('#EXTINF') === 0) {
        cur = [line];
        seen = true;
      } else if (cur) {
        cur.push(line);
        if (line && line.charAt(0) !== '#') {
          segs.push(cur);
          cur = null;
        }
      } else if (!seen) {
        header.push(line);
      }
    }
    if (cur) segs.push(cur);
    const n = segs.length;
    if (n === 0) throw fail('UPSTREAM_CHANGED', '合集清单没有分片');
    const t = Math.max(1, Math.min(total, n));
    const e = Math.max(1, Math.min(ep, t));
    let start = Math.floor(((e - 1) * n) / t);
    let end = Math.floor((e * n) / t);
    if (end <= start) end = start + 1;
    if (end > n) end = n;
    if (start >= n) start = n - 1;
    const out = [];
    let sawSeq = false;
    for (const h of header) {
      if (/^#EXT-X-MEDIA-SEQUENCE/.test(h)) {
        out.push('#EXT-X-MEDIA-SEQUENCE:' + start);
        sawSeq = true;
      } else if (/^#EXT-X-ENDLIST/.test(h)) {
        // 尾部统一补
      } else if (h !== '' || out.length > 0) {
        out.push(h);
      }
    }
    if (!sawSeq) {
      const anchor = out.findIndex(function (l) {
        return /^#EXT-X-(KEY|TARGETDURATION|VERSION|MEDIA)/.test(l);
      });
      out.splice(anchor >= 0 ? anchor + 1 : 1, 0, '#EXT-X-MEDIA-SEQUENCE:' + start);
    }
    for (let i = start; i < end; i++) for (const l of segs[i]) out.push(l);
    out.push('#EXT-X-ENDLIST');
    return out.join('\n');
  }

  function transformResource(params) {
    if (!params || params.kind !== 'playlist' || params.name !== 'ep-slice') {
      throw fail('UNSUPPORTED', '不支持的变换');
    }
    const state = params.state || {};
    const ep = Number(state.ep) || 1;
    const total = Number(state.total) || 1;
    const text = hg.codec.utf8Decode(params.data);
    return { data: hg.codec.utf8Encode(slicePlaylist(text, ep, total)) };
  }

  // ---------- 列表入口 ----------
  async function listByPath(path, cursor, ctx) {
    const page = Math.max(1, parseInt(String(cursor || '1'), 10) || 1);
    const html = await getHtml(path, page > 1 ? { page: String(page) } : null, ctx);
    const items = parseList(html, path);
    return {
      items: items,
      next: hasNextPage(html, page, path) ? String(page + 1) : null,
    };
  }

  async function getSections(params, ctx) {
    const [latest, rank] = await Promise.all([
      getHtml('/latest', null, ctx),
      getHtml('/rank', null, ctx),
    ]);
    const sections = [];
    const li = parseList(latest, '/latest');
    if (li.length > 0) {
      sections.push({ id: 'latest', title: '最新短剧', layout: 'grid', imageAspect: 'portrait', items: li.slice(0, 24), more: true });
    }
    const ri = parseList(rank, '/rank');
    if (ri.length > 0) {
      sections.push({ id: 'rank', title: '短剧榜单', layout: 'grid', imageAspect: 'portrait', items: ri.slice(0, 24), more: true });
    }
    return { items: sections, next: null };
  }

  async function listSection(params, ctx) {
    const sid = String((params && params.sectionId) || 'latest');
    const path = sid === 'rank' ? '/rank' : '/latest';
    return listByPath(path, params && params.cursor, ctx);
  }

  async function getCategories() {
    return CATEGORIES.map(function (c) {
      return { id: c.id, label: c.label };
    });
  }

  async function catalogList(params, ctx) {
    const cid = String((params && params.categoryId) || '');
    const cat = CATEGORIES.find(function (c) {
      return c.id === cid;
    });
    if (!cat) throw fail('INVALID_ARGUMENT', '未知分类');
    return listByPath(cat.path, params && params.cursor, ctx);
  }

  async function search(params, ctx) {
    const query = String((params && params.query) || '').trim();
    if (!query) throw fail('INVALID_ARGUMENT', '搜索词不能为空');
    const page = Math.max(1, parseInt(String((params && params.cursor) || '1'), 10) || 1);
    const html = await getHtml(
      '/search',
      page > 1 ? { q: query, page: String(page) } : { q: query },
      ctx
    );
    const items = parseCards(html);
    return {
      items: items,
      next: hasNextPage(html, page, '/search') ? String(page + 1) : null,
    };
  }

  function matchUrl(params) {
    const raw = String((params && params.url) || '');
    const m = raw.match(/^https?:\/\/(?:www\.)?djdq\.org\/drama\/(\d+)/i);
    if (!m) return null;
    return { mediaId: m[1] };
  }

  return {
    media: {
      getDetail: async function (params, ctx) {
        const id = String((params && params.id) || '');
        if (!NUM_ID.test(id)) throw fail('INVALID_ARGUMENT', '无效的作品参数');
        const html = await getHtml('/drama/' + id, null, ctx);
        return parseDetail(html, id);
      },
      resolvePlayback: resolvePlayback,
      matchUrl: matchUrl,
    },
    search: {
      search: search,
    },
    home: {
      getSections: getSections,
      listSection: listSection,
    },
    catalog: {
      getCategories: getCategories,
      list: catalogList,
    },
    transformResource: transformResource,
  };
}
