/**
 * 短剧网123（www.djw123.com）HPP 源插件。
 *
 * 服务端渲染 HTML：详情 /vod/{id}.html，播放 /play/{id}-{sid}-{nid}.html，
 * 播放页内嵌 player_aaaa（encrypt=0 时 url 直接是 m3u8）。
 * 线路 tab（span.mxianlu）与选集网格（div.jisu）给出真实的 sid/nid 与集名。
 *
 * 搜索页有人机验证墙（滑动拼图），验证态记在服务端 PHP 会话；
 * auth「完成安全验证」用 WebView 让用户滑一次（协议 §12：初始 URL 不计完成，
 * 验证页通过后的 reload 触发 doneWhen），之后搜索凭 WebView 会话罐通行。
 */
export const meta = {
  id: 'djw123',
  name: '短剧网123',
  version: '1.0.3',
  protocol: 1,
  kind: 'source',
  description: '短剧网123 免费短剧源（djw123.com）',
  homepage: 'https://www.djw123.com',
  features: ['webview'],
  timeouts: { read: 30 },
};

export default function create(hg) {
  const BASE = 'https://www.djw123.com';
  // 与站点搜索框一致的第 1 页形态；翻页走 /search/{词}----------{页}---.html
  const SEARCH_PAGE1 = '/search/-------------.html';
  const NUM_RE = /^\d+$/;

  function fail(code, msg) {
    return new hg.PluginError(code, msg);
  }

  function isVerifyWall(html) {
    return html.indexOf('<title>安全验证') >= 0 || html.indexOf('verify_slider_init') >= 0;
  }

  // 站点对搜索类请求限速（同会话搜索间隔 ≥3 秒，超频返回「系统提示」页）
  function isRatePage(html) {
    return html.indexOf('系统提示') >= 0 && html.indexOf('频繁') >= 0;
  }

  let lastSearchAt = 0;
  async function paceSearch(ctx) {
    const wait = 3000 - (Date.now() - lastSearchAt);
    if (wait > 0) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, wait);
        if (ctx && ctx.signal) {
          ctx.signal.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              reject(new hg.PluginError('CANCELLED', '已取消'));
            },
            { once: true }
          );
        }
      });
    }
    lastSearchAt = Date.now();
  }

  async function fetchPage(path, ctx) {
    const res = await hg.http.fetch({
      url: BASE + path,
      method: 'GET',
      responseType: 'text',
      charset: 'utf-8',
      timeoutMs: 15000,
      signal: ctx && ctx.signal,
    });
    const html = String(res.data || '');
    if (isVerifyWall(html)) {
      await hg.storage.delete('verifiedAt');
      throw fail('AUTH_REQUIRED', '搜索需要先完成安全验证：在插件面板点「验证码验证」');
    }
    if (isRatePage(html)) {
      throw new hg.PluginError('RATE_LIMITED', '搜索过于频繁，请 3 秒后重试', { retryAfterSec: 3 });
    }
    return { html: html, doc: hg.html.parse(html) };
  }

  // ---------- 字段映射 ----------
  function absImg(src) {
    const s = String(src || '').trim();
    if (!s || s.indexOf('/template/') >= 0) return undefined;
    if (/^https?:\/\//i.test(s)) return s;
    return BASE + (s.charAt(0) === '/' ? s : '/' + s);
  }

  // 列表卡片：首页/分类是 div.pic > a，搜索结果是 li > div.pic > a，统一从带图的
  // /vod/ 锚点出发，向上取卡片容器里的角标、标签。
  function cardFromAnchor(a) {
    const href = a.attr('href') || '';
    const m = href.match(/\/vod\/(\d+)\.html/);
    if (!m) return null;
    const item = { id: m[1], title: (a.attr('title') || a.text() || '').trim() };
    const pic = a.parent();
    const box = pic ? pic.parent() || pic : null;
    const img = a.first('img') || (pic ? pic.first('img') : null);
    const cover = img ? absImg(img.attr('data-original') || img.attr('src')) : undefined;
    if (cover) item.cover = cover;
    if (pic) {
      const score = pic.first('span.s3');
      const n = score ? Number(score.text()) : NaN;
      if (isFinite(n) && n > 0) item.score = n;
      const badge = pic.first('span.s4');
      if (badge) {
        const b = badge.text().trim();
        if (b && b !== '评分') item.badge = b;
      }
    }
    const tags = [];
    if (box) {
      for (const t of box.select('a[href*="/show/"]')) {
        const s = t.text().trim();
        if (s && s !== '更多' && tags.indexOf(s) < 0 && tags.length < 6) tags.push(s);
      }
    }
    if (tags.length) item.tags = tags;
    return item;
  }

  function parseCards(root) {
    const items = [];
    const seen = {};
    for (const a of root.select('a[href*="/vod/"]')) {
      const img = a.first('img') || (a.parent() ? a.parent().first('img') : null);
      if (!img) continue; // 只取带封面的卡片锚点，跳过纯文字链接
      const item = cardFromAnchor(a);
      if (item && !seen[item.id]) {
        seen[item.id] = 1;
        items.push(item);
      }
    }
    return items;
  }

  function parseYear(v) {
    const n = Number(v);
    return n >= 1900 && n <= 2100 ? n : undefined;
  }

  function splitNames(v) {
    return String(v || '')
      .split(/[、／/&＆]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  function playIds(href) {
    const m = String(href || '').match(/\/play\/(\d+)-(\d+)-(\d+)\.html/);
    return m ? { mediaId: m[1], sid: m[2], nid: m[3] } : null;
  }

  // 播放页：span.mxianlu 是线路 tab，div.jisu 是本线选集
  function parsePlayPage(doc, currentSid) {
    const tabs = [];
    for (const a of doc.select('span.mxianlu a')) {
      const ids = playIds(a.attr('href'));
      const cls = a.attr('class') || '';
      let sid = ids ? ids.sid : null;
      if (!sid && cls.indexOf('active') >= 0) sid = String(currentSid);
      const name = a.ownText().trim();
      if (sid && name) tabs.push({ sid: sid, name: name });
    }
    const episodes = [];
    for (const a of doc.select('div.jisu a')) {
      const ids = playIds(a.attr('href'));
      if (!ids) continue;
      const label = a.ownText().trim();
      episodes.push({ sid: ids.sid, nid: ids.nid, label: label });
    }
    return { tabs: tabs, episodes: episodes };
  }

  function episodeOf(sid, nid, label, idx) {
    const episode = {
      id: sid + '-' + nid,
      index: idx,
    };
    const name = String(label || '').trim() || '第' + nid + '集';
    episode.label = name;
    episode.title = name;
    // 只把「第N集/话」当集号；日期串不猜造成集号
    const num = name.match(/第\s*(\d+(?:\.\d+)?)\s*[集话]/);
    if (num && Number(num[1]) < 1e7) episode.episodeNumber = Number(num[1]);
    return episode;
  }

  // ---------- 首页 ----------
  async function getSections(_params, ctx) {
    const { doc } = await fetchPage('/', ctx);
    const sections = [];
    const blocks = doc.select('div.block');
    for (const b of blocks) {
      const h2 = b.first('h2');
      const items = parseCards(b);
      if (!h2 || items.length === 0) continue;
      const title = h2.ownText().trim() || h2.text().replace(/\s+/g, ' ').trim();
      if (!title || title.indexOf('更多') >= 0) continue;
      sections.push({
        id: sections.length === 0 ? 'latest' : 'rank',
        title: title,
        layout: 'row',
        imageAspect: 'portrait',
        items: items,
        more: sections.length === 0,
      });
    }
    if (sections.length === 0) throw fail('UPSTREAM_CHANGED', '首页结构已变化');
    return { items: sections, next: null };
  }

  async function listSection(params, ctx) {
    const sectionId = String((params && params.sectionId) || '');
    if (sectionId !== 'latest') throw fail('NOT_FOUND', '该分区没有更多内容');
    const page = cursorPage(params && params.cursor);
    const path = showPath('duanju', '', page);
    const { doc } = await fetchPage(path, ctx);
    return pageOfCards(doc, page, doc.first('div.category-con'));
  }

  // ---------- 分页 ----------
  function cursorPage(cursor) {
    if (cursor === undefined || cursor === null || cursor === '') return 1;
    const n = Number(cursor);
    return isFinite(n) && n >= 1 ? Math.floor(n) : 1;
  }

  function showPath(type, klass, page) {
    const seg = [type, '', '', klass, '', '', '', '', page > 1 ? String(page) : '', '', '', ''];
    return '/show/' + seg.join('-') + '.html';
  }

  function pageOfCards(doc, page, cardsRoot) {
    const items = parseCards(cardsRoot || doc);
    const next = doc.first('a.page-next');
    return {
      items: items,
      next: next ? String(page + 1) : null,
    };
  }

  // ---------- 搜索 ----------
  async function search(params, ctx) {
    const query = String((params && params.query) || '').trim();
    if (!query) throw fail('INVALID_ARGUMENT', '搜索词不能为空');
    const page = cursorPage(params && params.cursor);
    const path =
      page <= 1
        ? SEARCH_PAGE1 + '?wd=' + encodeURIComponent(query)
        : '/search/' + encodeURIComponent(query) + '----------' + page + '---.html';
    await paceSearch(ctx);
    const { html, doc } = await fetchPage(path, ctx);
    // 拿不到结果页特征时不静默返回空，明确报错（避免「验证误判 + 空结果」双重假象）
    if (html.indexOf('search-con') < 0 && html.indexOf('在线搜索') < 0) {
      const t = (html.match(/<title>([^<]*)<\/title>/) || [])[1] || '?';
      const body = html
        .replace(/<script[\s\S]*?<\/script>/g, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 160);
      throw fail('UPSTREAM_CHANGED', '搜索页响应异常（title=' + t + '，' + html.length + ' 字节）：' + body);
    }
    return pageOfCards(doc, page, doc.first('div.search-con'));
  }

  // ---------- 分类 ----------
  async function getCategories(_params, ctx) {
    const { doc } = await fetchPage('/type/duanju.html', ctx);
    const options = [{ id: '', label: '全部' }];
    const seen = {};
    // 只认题材形态 /show/duanju---{题材}--------.html，排除年份、地区与分页链接
    for (const a of doc.select('a[href*="/show/duanju---"]')) {
      const href = a.attr('href') || '';
      if (!/^\/show\/duanju---[^\/-]+--------\.html$/.test(href)) continue;
      const name = a.text().trim();
      if (!name || name === '全部' || seen[name]) continue;
      seen[name] = 1;
      options.push({ id: name, label: name });
    }
    return [
      {
        id: 'duanju',
        label: '短剧库',
        filters: [{ id: 'class', label: '题材', options: options }],
      },
    ];
  }

  async function catalogList(params, ctx) {
    const categoryId = String((params && params.categoryId) || '');
    if (categoryId !== 'duanju') throw fail('INVALID_ARGUMENT', '无效的分类');
    const filters = (params && params.filters) || {};
    const klass = String((filters.class && filters.class[0]) || '');
    const page = cursorPage(params && params.cursor);
    const path = klass
      ? showPath('duanju', klass, page)
      : page <= 1
        ? '/type/duanju.html'
        : showPath('duanju', '', page);
    const { doc } = await fetchPage(path, ctx);
    return pageOfCards(doc, page, doc.first('div.category-con'));
  }

  // ---------- 详情 ----------
  async function getDetail(params, ctx) {
    const id = String((params && params.id) || '');
    if (!NUM_RE.test(id)) throw fail('INVALID_ARGUMENT', '无效的内容 ID');
    const { doc } = await fetchPage('/vod/' + id + '.html', ctx);
    const info = doc.first('div.info') || doc;
    const h1 = info.first('h1.tit') || doc.first('h1');
    const title = h1 ? h1.text().trim() : '';
    if (!title) throw fail('NOT_FOUND', '内容不存在');
    const detail = { id: id, title: title };

    const pic = info.first('div.pic') || info;
    const img = pic.first('img');
    const cover = img ? absImg(img.attr('data-original') || img.attr('src')) : undefined;
    if (cover) detail.cover = cover;

    const tags = [];
    for (const a of info.select('p.type a, p a[href*="/show/"]')) {
      const s = a.text().trim();
      if (!s) continue;
      const y = parseYear(s);
      if (y && !detail.year) {
        detail.year = y;
        continue;
      }
      if (tags.indexOf(s) < 0 && tags.length < 12) tags.push(s);
    }
    if (tags.length) detail.tags = tags;

    const people = [];
    for (const p of info.select('p')) {
      const t = p.text().trim();
      if (t.indexOf('导演：') === 0) {
        for (const n of splitNames(t.slice(3))) people.push({ name: n, role: '导演' });
      } else if (t.indexOf('主演：') === 0) {
        for (const n of splitNames(t.slice(3)).slice(0, 12)) people.push({ name: n, role: '演员' });
      } else if (t.indexOf('状态：') === 0) {
        const b = t.slice(3).trim();
        if (b) detail.badge = b;
      } else if (t.indexOf('时间：') === 0) {
        const ts = Date.parse(t.slice(3).trim().replace(/-/g, '/'));
        if (isFinite(ts)) detail.updatedAt = ts;
      } else if (t.indexOf('剧情：') === 0) {
        const d = t.slice(3).trim();
        if (d && d !== '暂无') detail.description = d;
      }
    }
    if (people.length) detail.people = people;

    // 播放入口给出首个线路的坐标；其余线路从播放页 tab 补齐
    const first = doc.first('a[href*="/play/"]');
    const ids = first ? playIds(first.attr('href')) : null;
    if (!ids) throw fail('UPSTREAM_CHANGED', '详情页结构已变化（播放入口）');

    const playlists = [];
    const done = {};
    const firstPage = await fetchPage('/play/' + id + '-' + ids.sid + '-' + ids.nid + '.html', ctx);
    const seen = {};
    const sources = [];
    const collect = (parsed) => {
      for (const t of parsed.tabs) {
        if (!seen[t.sid]) {
          seen[t.sid] = 1;
          sources.push(t);
        }
      }
      return parsed;
    };
    let parsed = collect(parsePlayPage(firstPage.doc, ids.sid));
    const grids = {};
    grids[ids.sid] = parsed.episodes;
    done[ids.sid] = 1;

    for (const t of sources) {
      if (done[t.sid]) continue;
      const p = await fetchPage('/play/' + id + '-' + t.sid + '-1.html', ctx);
      collect(parsePlayPage(p.doc, t.sid));
      grids[t.sid] = parsePlayPage(p.doc, t.sid).episodes;
      done[t.sid] = 1;
    }
    if (sources.length === 0) sources.push({ sid: ids.sid, name: '默认' });

    let multi = false;
    for (const t of sources) {
      const raw = grids[t.sid] || [];
      const episodes = raw.map((e, i) => episodeOf(e.sid, e.nid, e.label, i + 1));
      if (episodes.length === 0) continue;
      if (episodes.length > 1) multi = true;
      playlists.push({ id: t.sid, label: t.name, episodes: episodes });
    }
    if (playlists.length === 0) throw fail('UPSTREAM_CHANGED', '详情页结构已变化（选集）');
    detail.playlists = playlists;
    detail.type = multi ? 'series' : 'movie';
    return detail;
  }

  // ---------- 播放 ----------
  async function resolvePlayback(params, ctx) {
    const mediaId = String((params && params.mediaId) || '');
    const episodeId = String((params && params.episodeId) || '');
    const m = episodeId.match(/^(\d+)-(\d+)$/);
    if (!NUM_RE.test(mediaId) || !m) throw fail('INVALID_ARGUMENT', '无效的播放参数');
    const { html } = await fetchPage('/play/' + mediaId + '-' + m[1] + '-' + m[2] + '.html', ctx);
    const jm = html.match(/player_aaaa=(\{[\s\S]*?\})\s*;?\s*<\/script>/);
    if (!jm) throw fail('UPSTREAM_CHANGED', '播放页结构已变化');
    let cfg;
    try {
      cfg = JSON.parse(jm[1]);
    } catch (e) {
      throw fail('UPSTREAM_CHANGED', '播放页配置解析失败');
    }
    if (Number(cfg.encrypt) !== 0) throw fail('UPSTREAM_CHANGED', '播放地址加密方式未核实');
    const url = String(cfg.url || '');
    if (!url) throw fail('CONTENT_LOCKED', '该线路没有可播放地址');
    const hls = /\.m3u8(\?|$)/i.test(url);
    return {
      streams: [{ kind: 'media', format: hls ? 'hls' : 'progressive', url: url }],
      servers: [{ id: m[1], label: String(cfg.from || '默认') }],
    };
  }

  // ---------- 链接识别 ----------
  async function matchUrl(params) {
    const url = String((params && params.url) || '');
    let m = url.match(/\/play\/(\d+)-(\d+)-(\d+)\.html/);
    if (m) return { mediaId: m[1], episodeId: m[2] + '-' + m[3] };
    m = url.match(/\/vod\/(\d+)\.html/);
    if (m) return { mediaId: m[1] };
    return null;
  }

  // ---------- 安全验证 ----------
  // 以「搜索结果页特征」做正向判定：响应是墙页/空页/乱码都一律视为未验证，
  // 避免把异常响应误报成已验证（曾导致面板自己显示验证完成但搜索不通）。
  async function probeVerified(ctx) {
    const cached = await hg.storage.get('verifiedAt');
    if (cached && Date.now() - Number(cached) < 120000) return true;
    await paceSearch(ctx);
    const res = await hg.http.fetch({
      url: BASE + SEARCH_PAGE1 + '?wd=%E7%88%B1',
      method: 'GET',
      responseType: 'text',
      charset: 'utf-8',
      timeoutMs: 12000,
      signal: ctx && ctx.signal,
    });
    const html = String(res.data || '');
    if (isVerifyWall(html)) return false;
    const ok = html.indexOf('search-con') >= 0 || html.indexOf('在线搜索') >= 0;
    if (ok) await hg.storage.set('verifiedAt', Date.now());
    else await hg.storage.delete('verifiedAt');
    return ok;
  }

  function verifyForm(msg) {
    return {
      title: '安全验证',
      description: msg || '输入图片中的字符，通过后即可搜索。',
      fields: [
        {
          key: 'code',
          type: 'captcha',
          label: '图形验证码',
          required: true,
          image: BASE + '/verify/index.html?r=' + Date.now(),
        },
      ],
      submitLabel: '验证',
    };
  }

  async function checkNumericCode(code, ctx) {
    const res = await hg.http.fetch({
      url: BASE + '/ajax/verify_check?type=search',
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'X-Requested-With': 'XMLHttpRequest',
      },
      body: 'mode=numeric&verify=' + encodeURIComponent(code),
      responseType: 'json',
      timeoutMs: 12000,
      signal: ctx && ctx.signal,
    });
    return res.data || {};
  }

  const auth = {
    async getMethods(_params, ctx) {
      // 先碰一次站点首页，把 PHPSESSID 建在插件罐里；验证码图片与提交共用该会话
      try {
        await hg.http.fetch({
          url: BASE + '/',
          method: 'GET',
          responseType: 'text',
          timeoutMs: 10000,
          signal: ctx && ctx.signal,
        });
      } catch (e) {
        // 建会话失败不阻断表单弹出
      }
      const methods = [
        {
          id: 'code',
          label: '验证码验证',
          form: verifyForm(),
        },
      ];
      if (hg.webview && hg.env.features.indexOf('webview') >= 0) {
        methods.push({ id: 'slider', label: '拼图验证（网页）' });
      }
      return { methods: methods };
    },
    async submit(params, ctx) {
      const methodId = String((params && params.methodId) || '');
      const values = (params && params.values) || {};
      if (methodId === 'code') {
        const code = String(values.code || '').trim();
        if (!code) throw fail('INVALID_ARGUMENT', '请输入图形验证码');
        const r = await checkNumericCode(code, ctx);
        if (Number(r.code) !== 1) {
          return {
            status: 'next',
            form: verifyForm(String(r.msg || '验证码错误，请输入新图中的字符。')),
          };
        }
      } else if (methodId === 'slider') {
        if (!hg.webview) throw fail('UNSUPPORTED', '当前宿主不支持网页视图');
        try {
          await hg.webview.open({
            url: BASE + '/search/-------------.html',
            title: '完成安全验证',
            doneWhen: { urlPrefix: BASE + '/search' },
            timeoutSec: 600,
          });
        } catch (e) {
          // 拖完拼图后点「关闭」走 CANCELLED、超时走 TIMEOUT：都按实际验证状态判定
          if (!e || (e.code !== 'CANCELLED' && e.code !== 'TIMEOUT')) throw e;
        }
      } else {
        throw fail('INVALID_ARGUMENT', '未知的操作');
      }
      if (!(await probeVerified(ctx))) {
        throw fail('AUTH_INVALID', '验证尚未生效，请重试');
      }
      return { status: 'ok', user: { id: 'verified', name: '已验证' } };
    },
    async getProfile(_params, ctx) {
      try {
        return (await probeVerified(ctx)) ? { id: 'verified', name: '已验证' } : null;
      } catch (e) {
        if (e && e.code === 'CANCELLED') throw e;
        return null;
      }
    },
    async logout(_params, _ctx) {
      await hg.cookies.clear({ url: BASE + '/' });
    },
  };

  return {
    media: { getDetail, resolvePlayback, matchUrl },
    search: { search },
    home: { getSections, listSection },
    catalog: { getCategories, list: catalogList },
    auth,
  };
}
