/**
 * 爱玉短剧（aiyushort.com）HPP 源插件 —— CENC 解密交付版。
 *
 * 站点把 MP4 做了 CENC（AES-CTR）样本加密（schm=cenc，tenc 全 8 字节 IV，
 * 取号响应带 16 字节 key），浏览器用 mp4box 页面内解密。插件在宿主侧等价实现：
 *
 *   resolvePlayback  →  返回 HLS 流（url 为极小载体页）+ 两级变换（明文/加密同管线）：
 *     transforms.playlist → 把载体字节替换为 fMP4-HLS 多段清单（每段独立载体 URL）
 *     transforms.segment  → 初始段由样本索引组装；分片按 Range 自取后打包成 moof+mdat
 *                            （加密集 AES-CTR 解密，IV||8 零；明文集免解密直通）
 *
 * 宿主侧硬约束（协议固定）：transformResource 调用预算上限 10 秒、参数/结果各 ≤8MiB、
 * hg.storage 单值 ≤256KiB。故样本索引随变换 state 下发（不进存储），分片密文用小 Range
 * GET 自取（≤200KB/段，与拉 moov 同类操作，实测稳定）；宿主全量 GET 大文件会被限流挂死，
 * 且整文件进变换装不下 8MiB 上限——两条路都不能走。
 *
 * 设备身份按站点真实形态本地生成（device_id 纯数字、ttreq 1$+40hex），不调注册接口。
 * CDN 对带 Referer 的请求一律 403：meta.defaultHeaders 只留 User-Agent。
 */
export const meta = {
  id: 'aiyushort',
  name: '爱玉短剧',
  version: '1.2.3',
  protocol: 1,
  description: '爱玉短剧影视源（aiyushort.com）',
  homepage: 'https://aiyushort.com/',
  defaultHeaders: {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  },
  // 宿主把声明值夹在 [5s, 表上限]：read≤30、playback≤60、transform≤10
  timeouts: { read: 30, playback: 60, transform: 10 },
  linkDomains: ['aiyushort.com', 'www.aiyushort.com'],
};

export default function create(hg) {
  const BASE = 'https://aiyushort.com';
  const UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
  const NUM_ID = /^\d+$/;
  const EP_RE = /^e(\d+)$/;
  const DEVICE_KEY = 'device';
  const SEG_PARAM = 'aiyseg';
  // init/分片载体：全站最小 200 页（robots.txt，858B），宿主取回后仅作变换入口
  const INIT_CARRIER = BASE + '/robots.txt';

  const TYPE_FILTERS = [
    { id: 'romance', label: '爱情' },
    { id: 'period', label: '年代' },
    { id: 'comeback', label: '逆袭' },
    { id: 'legend', label: '传奇' },
    { id: 'growth', label: '成长' },
    { id: 'family', label: '家庭' },
    { id: 'clan', label: '家族' },
    { id: 'cute-kids', label: '萌宝' },
    { id: 'suspense', label: '悬疑' },
    { id: 'costume', label: '古装' },
    { id: 'fantasy', label: '玄幻' },
    { id: 'wonder', label: '奇幻' },
    { id: 'urban', label: '都市' },
    { id: 'youth', label: '青春' },
    { id: 'drama', label: '剧情' },
  ];
  const YEAR_OPTIONS = ['2026', '2025', '2024', '2023'].map(function (y) {
    return { id: y, label: y };
  });
  const SORTS = [
    { id: 'latest', label: '最新' },
    { id: 'hot', label: '最热' },
  ];

  function fail(code, message) {
    return new hg.PluginError(code, message);
  }

  // ---------- 网络（页面/接口显式带 Referer；媒体相关一律不带） ----------
  async function getHtml(path, query, ctx) {
    const res = await hg.http.fetch({
      url: BASE + path,
      method: 'GET',
      headers: { 'User-Agent': UA, Referer: BASE + '/', Accept: 'text/html' },
      query: query,
      responseType: 'text',
      timeoutMs: 10000,
      maxBytes: 8 * 1024 * 1024,
      retry: 1,
      signal: ctx && ctx.signal,
    });
    if (res.status === 404) throw fail('NOT_FOUND', '内容不存在');
    if (res.status >= 400) throw fail('UPSTREAM_ERROR', '来源返回错误（' + res.status + '）');
    return String(res.data || '');
  }

  async function getJson(path, query, ctx) {
    try {
      const res = await hg.http.fetch({
        url: BASE + path,
        method: 'GET',
        headers: { 'User-Agent': UA, Referer: BASE + '/', Accept: 'application/json' },
        query: query,
        responseType: 'json',
        timeoutMs: 10000,
        maxBytes: 4 * 1024 * 1024,
        retry: 1,
        signal: ctx && ctx.signal,
      });
      if (res.status >= 400) throw fail('UPSTREAM_ERROR', '来源返回错误（' + res.status + '）');
      return res.data;
    } catch (e) {
      if (e && e.code === 'CANCELLED') throw e;
      // 带上取数上下文，宿主日志只留兜底文案时也能定位是哪一步炸的
      throw fail((e && e.code) || 'UPSTREAM_ERROR', '取号接口：' + String((e && e.message) || e));
    }
  }

  function decodeEntities(s) {
    return String(s)
      .replace(/&quot;/g, '"')
      .replace(/&#0*39;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&');
  }

  // ---------- 设备身份（站点真实形态：纯数字 device_id/iid + 1$40hex ttreq，不调注册） ----------
  function synthDevice() {
    const hex = (n) => {
      let s = '';
      for (let i = 0; i < n; i++) s += Math.floor(Math.random() * 16).toString(16);
      return s;
    };
    const n = '4' + String(Date.now()).slice(-10) + String(Math.floor(Math.random() * 90000) + 10000);
    return {
      device_id: n,
      iid: n.slice(0, 11) + String(Math.floor(Math.random() * 90000) + 10000),
      cookies: {
        'store-region': 'jp',
        'store-region-src': 'did',
        install_id: n,
        ttreq: '1$' + hex(40),
      },
    };
  }

  async function getDevice(ctx) {
    const cached = await hg.storage.get(DEVICE_KEY);
    if (cached && cached.device_id && cached.cookies && NUM_ID.test(String(cached.device_id))) return cached;
    const dev = synthDevice();
    await hg.storage.set(DEVICE_KEY, dev, { ttlSec: 7 * 24 * 3600 });
    return dev;
  }

  // ---------- 列表解析 ----------
  function parseCards(html) {
    const items = [];
    const re = /<a href="https:\/\/aiyushort\.com\/video\/(\d+)"[^>]*>([\s\S]*?)<\/a>/g;
    let m;
    while ((m = re.exec(html)) !== null) {
      const id = m[1];
      const body = m[2];
      const titleM = body.match(/<h3[^>]*>([^<]+)<\/h3>/);
      const imgM = body.match(/<img src="([^"]+)"/);
      const title = titleM ? titleM[1].trim() : '';
      if (!title) continue;
      const tags = [];
      const tagRe = /<b>([^<]*)<\/b>/g;
      let t;
      while ((t = tagRe.exec(body)) !== null) if (t[1].trim()) tags.push(t[1].trim());
      const item = {
        id: id,
        title: title,
        type: 'series',
        cover: imgM ? imgM[1] : undefined,
        tags: tags.length > 0 ? tags : undefined,
      };
      const ym = body.match(/((?:19|20)\d{2})/);
      if (ym) item.year = Number(ym[1]);
      items.push(item);
    }
    return items;
  }

  function extractPlayerData(html) {
    const mark = html.indexOf('videoPlayer(');
    if (mark < 0) return null;
    const start = html.indexOf('{', mark);
    if (start < 0) return null;
    let depth = 0;
    let end = -1;
    for (let i = start; i < html.length; i++) {
      const c = html.charAt(i);
      if (c === '{') depth++;
      else if (c === '}') {
        depth--;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end < 0) return null;
    try {
      return JSON.parse(decodeEntities(html.slice(start, end + 1)));
    } catch (e) {
      return null;
    }
  }

  function parseLdJson(html) {
    const re = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g;
    let m;
    while ((m = re.exec(html)) !== null) {
      try {
        const obj = JSON.parse(m[1]);
        const graph = obj && (obj['@graph'] || [obj]);
        for (const node of Array.isArray(graph) ? graph : []) {
          if (node && (node['@type'] === 'TVSeries' || node['@type'] === 'Movie')) return node;
        }
      } catch (e) {
        // 单块损坏不影响其它块
      }
    }
    return null;
  }

  function parseDetail(html, id) {
    const player = extractPlayerData(html);
    const sources = (player && Array.isArray(player.sources) ? player.sources : []).filter(function (s) {
      return s && Array.isArray(s.episodes) && s.episodes.length > 0;
    });
    if (sources.length === 0) throw fail('UPSTREAM_CHANGED', '未解析到分集数据');
    const ld = parseLdJson(html);
    const detail = {
      id: id,
      title: String((ld && ld.name) || '').trim(),
      type: 'series',
    };
    const ogImg = html.match(/<meta property="og:image" content="([^"]+)"/);
    const panelImg = html.match(/<img[^>]+src="(https:\/\/aiyushort\.com\/cover\/[^"]+)"/);
    detail.cover = (panelImg && panelImg[1]) || (ogImg && ogImg[1]) || undefined;
    if (ld && ld.description) detail.description = String(ld.description).trim();
    const tagRe = /<a href="https:\/\/aiyushort\.com\/tag\/[^"]*"[^>]*>([^<]+)<\/a>/g;
    const tags = [];
    let tm;
    while ((tm = tagRe.exec(html)) !== null) {
      const s = tm[1].trim();
      if (s && tags.indexOf(s) < 0 && tags.length < 12) tags.push(s);
    }
    if (tags.length) detail.tags = tags;
    const ym = html.match(/((?:19|20)\d{2})/);
    if (ym) detail.year = Number(ym[1]);
    detail.playlists = sources.map(function (s, si) {
      return {
        id: String(s.id != null ? s.id : si),
        label: String(s.name || '资源' + (si + 1)),
        kind: 'main',
        episodes: s.episodes
          .map(function (e) {
            return {
              id: 'e' + e.no,
              index: Number(e.no),
              episodeNumber: Number(e.no),
              label: e.name || '第' + e.no + '集',
              title: e.name || '第' + e.no + '集',
            };
          })
          .sort(function (a, b) {
            return a.index - b.index;
          }),
      };
    });
    return detail;
  }

  // ---------- 字节与盒子 ----------
  function u32be(n) {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, n >>> 0);
    return b;
  }
  function u64be(n) {
    // 两段 u32 写 64 位大端：不依赖 BigInt（不同 QuickJS 构建兼容性不一）
    const b = new Uint8Array(8);
    const dv = new DataView(b.buffer);
    const hi = Math.floor(n / 4294967296);
    dv.setUint32(0, hi >>> 0);
    dv.setUint32(4, (n - hi * 4294967296) >>> 0);
    return b;
  }
  function concatBytes(list) {
    let total = 0;
    for (const p of list) total += p.length;
    const out = new Uint8Array(total);
    let o = 0;
    for (const p of list) {
      out.set(p, o);
      o += p.length;
    }
    return out;
  }
  function fourcc(s) {
    const b = new Uint8Array(4);
    for (let i = 0; i < 4; i++) b[i] = s.charCodeAt(i) & 255;
    return b;
  }
  function boxOf(type, payload) {
    return concatBytes([u32be(payload.length + 8), fourcc(type), payload]);
  }
  function readU32(b, o) {
    return (b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3];
  }

  // 遍历一层盒子：返回 {type, start, size, hdr} 列表
  function listBoxes(buf, start, end) {
    const out = [];
    let p = start;
    while (p + 8 <= end) {
      let size = readU32(buf, p);
      const type = String.fromCharCode(buf[p + 4], buf[p + 5], buf[p + 6], buf[p + 7]);
      let hdr = 8;
      if (size === 1) {
        size = Number(new DataView(buf.buffer, buf.byteOffset).getBigUint64(p + 8));
        hdr = 16;
      }
      if (size < hdr) break;
      out.push({ type: type, start: p, size: size, hdr: hdr, end: p + size });
      p += size;
    }
    return out;
  }

  function childBox(buf, parent, type) {
    return listBoxes(buf, parent.start + parent.hdr, parent.end).find((b) => b.type === type) || null;
  }

  // 采样表：stts 时长 / stsz 大小 / stco+stsc 偏移 / stss 同步 / senc IV
  // 大文件样本表可上万：长同步循环必须按批真让出（宿主「单段同步 1 秒」超限即强断报「插件调用超时」）
  const yieldNow = () => new Promise((r) => setTimeout(r, 0));
  const capCnt = (n, box, per, at) => Math.max(0, Math.min(n, Math.floor((box.end - at) / per) || 0));

  async function parseTrackStbl(buf, stbl, ivSize) {
    const kids = listBoxes(buf, stbl.start + stbl.hdr, stbl.end);
    const get = (t) => kids.find((k) => k.type === t) || null;
    const sizes = [];
    const stsz = get('stsz');
    if (stsz) {
      const p = stsz.start + stsz.hdr + 4;
      const constSize = readU32(buf, p);
      const raw = readU32(buf, p + 4);
      const cnt = constSize ? Math.min(raw, 2000000) : capCnt(raw, stsz, 4, p + 8);
      if (constSize) for (let i = 0; i < cnt; i++) sizes.push(constSize);
      else for (let i = 0; i < cnt; i++) sizes.push(readU32(buf, p + 8 + i * 4));
    }
    const durs = [];
    const stts = get('stts');
    if (stts) {
      const p = stts.start + stts.hdr + 4;
      const n = capCnt(readU32(buf, p), stts, 8, p + 4);
      for (let i = 0; i < n; i++) {
        const cnt = readU32(buf, p + 4 + i * 8);
        const d = readU32(buf, p + 8 + i * 8);
        for (let k = 0; k < cnt && durs.length < 2000000; k++) durs.push(d);
        if ((i & 255) === 255) await yieldNow();
      }
    }
    const sync = {};
    const stss = get('stss');
    if (stss) {
      const p = stss.start + stss.hdr + 4;
      const n = capCnt(readU32(buf, p), stss, 4, p + 4);
      for (let i = 0; i < n; i++) sync[readU32(buf, p + 4 + i * 4)] = true;
    }
    const coffs = [];
    const ctts = get('ctts');
    if (ctts) {
      const p = ctts.start + ctts.hdr;
      const ver = buf[p];
      const n = capCnt(readU32(buf, p + 4), ctts, 8, p + 8);
      let q = p + 8;
      for (let i = 0; i < n; i++) {
        const cnt = readU32(buf, q);
        const off = readU32(buf, q + 4);
        const val = ver === 1 ? (off | 0) : off;
        for (let k = 0; k < cnt && coffs.length < 2000000; k++) coffs.push(val);
        q += 8;
        if ((i & 255) === 255) await yieldNow();
      }
    }
    const chunkOffs = [];
    const stco = get('stco');
    const co64 = get('co64');
    if (stco) {
      const p = stco.start + stco.hdr + 4;
      const n = capCnt(readU32(buf, p), stco, 4, p + 4);
      for (let i = 0; i < n; i++) chunkOffs.push(readU32(buf, p + 4 + i * 4));
    } else if (co64) {
      const p = co64.start + co64.hdr + 4;
      const n = capCnt(readU32(buf, p), co64, 8, p + 4);
      for (let i = 0; i < n; i++) {
        chunkOffs.push(Number(new DataView(buf.buffer, buf.byteOffset).getBigUint64(p + 4 + i * 8)));
      }
    }
    const runs = [];
    const stsc = get('stsc');
    if (stsc) {
      const p = stsc.start + stsc.hdr + 4;
      const n = capCnt(readU32(buf, p), stsc, 12, p + 4);
      for (let i = 0; i < n; i++) runs.push({ first: readU32(buf, p + 4 + i * 12), per: readU32(buf, p + 8 + i * 12) });
    }
    const samples = [];
    let si = 0;
    for (let ci = 0; ci < chunkOffs.length && si < sizes.length; ci++) {
      let per = 1;
      for (const r of runs) if (r.first <= ci + 1) per = r.per;
      let off = chunkOffs[ci];
      for (let k = 0; k < per && si < sizes.length; k++, si++) {
        samples.push({ off: off, size: sizes[si], dur: durs[si] || 0, sync: !!sync[si + 1], coff: coffs[si] || 0, iv: '' });
        off += sizes[si];
      }
      if ((ci & 255) === 255) await yieldNow();
    }
    const senc = get('senc');
    if (senc) {
      const p = senc.start + senc.hdr;
      const flags = readU32(buf, p) & 0xffffff;
      const cnt = readU32(buf, p + 4);
      let q = p + 8;
      for (let i = 0; i < cnt && i < samples.length; i++) {
        samples[i].iv = hg.codec.hexEncode(buf.slice(q, q + ivSize));
        q += ivSize;
        if (flags & 2) {
          const n = (buf[q] << 8) | buf[q + 1];
          q += 2 + n * 6;
        }
      }
    }
    return samples;
  }

  // 取 moov 所在字节段（Range 小段，绝不整片下载），解析样本索引与明文 stsd 条目
  async function fetchMoov(media, ctx) {
    const opts = {
      url: media,
      method: 'GET',
      headers: { 'User-Agent': UA, Range: 'bytes=0-262143' },
      responseType: 'bytes',
      maxBytes: 320 * 1024,
      timeoutMs: 15000,
      retry: 0,
      signal: ctx && ctx.signal,
    };
    let buf = (await hg.http.fetch(opts)).data;
    let moov = listBoxes(buf, 0, buf.length).find((b) => b.type === 'moov');
    if (!moov) {
      // moov 在尾部的排布：取最后 512KB（maxBytes 必须容得下整段，否则必报「响应体超过 maxBytes」）
      buf = (
        await hg.http.fetch(Object.assign({}, opts, { headers: { 'User-Agent': UA, Range: 'bytes=-524288' }, maxBytes: 560 * 1024 }))
      ).data;
      moov = listBoxes(buf, 0, buf.length).find((b) => b.type === 'moov');
      return moov ? { buf: buf, moov: moov } : null;
    }
    if (moov.end > buf.length) {
      // moov 跨过首窗：补取到 moov 末尾（maxBytes 按实际长度放宽）
      buf = (
        await hg.http.fetch(Object.assign({}, opts, { headers: { 'User-Agent': UA, Range: 'bytes=0-' + (moov.end - 1) }, maxBytes: moov.end + 8192 }))
      ).data;
      moov = listBoxes(buf, 0, buf.length).find((b) => b.type === 'moov');
    }
    return moov ? { buf: buf, moov: moov } : null;
  }

  async function buildIndex(media, ctx) {
    let got = null;
    try {
      got = await fetchMoov(media, ctx);
    } catch (e) {
      if (e && e.code === 'CANCELLED') throw e;
      throw fail((e && e.code) || 'UPSTREAM_ERROR', '取 moov：' + String((e && e.message) || e));
    }
    if (!got) throw fail('UPSTREAM_CHANGED', 'MP4 缺少 moov');
    const buf = got.buf;
    const moov = got.moov;
    const mvhd = childBox(buf, moov, 'mvhd');
    const tracks = [];
    for (const trak of listBoxes(buf, moov.start + moov.hdr, moov.end).filter((b) => b.type === 'trak')) {
      const mdia = childBox(buf, trak, 'mdia');
      const minf = mdia && childBox(buf, mdia, 'minf');
      const stbl = minf && childBox(buf, minf, 'stbl');
      const hdlr = mdia && childBox(buf, mdia, 'hdlr');
      if (!stbl || !hdlr) continue;
      const kindFlag = String.fromCharCode(buf[hdlr.start + hdlr.hdr + 8], buf[hdlr.start + hdlr.hdr + 9], buf[hdlr.start + hdlr.hdr + 10], buf[hdlr.start + hdlr.hdr + 11]);
      const kind = kindFlag === 'vide' ? 'video' : kindFlag === 'soun' ? 'audio' : null;
      if (!kind) continue;
      const mdhd = childBox(buf, mdia, 'mdhd');
      const tsOff = mdhd.start + mdhd.hdr + (buf[mdhd.start + mdhd.hdr] === 1 ? 20 : 12);
      const timescale = readU32(buf, tsOff);
      // tenc：在 stsd>enc*>sinf>schi 里取 IV 长度
      let ivSize = 8;
      const stsd = childBox(buf, stbl, 'stsd');
      const entry0 = stsd && listBoxes(buf, stsd.start + stsd.hdr + 8, stsd.end)[0];
      const tenc = entry0 && findDeep(buf, entry0, 'tenc');
      if (tenc) ivSize = buf[tenc.start + tenc.hdr + 7] || 8;
      const samples = await parseTrackStbl(buf, stbl, ivSize);
      // 构建 init 段要用的原始盒：tkhd+mdhd+hdlr+vmhd|smhd+dinf，按序拼接存档
      const auxParts = [];
      for (const t of ['tkhd', 'mdhd', 'hdlr', 'vmhd', 'smhd', 'dinf']) {
        const b = childBox(buf, trak, t) || childBox(buf, mdia, t) || childBox(buf, minf, t);
        if (b) auxParts.push(buf.slice(b.start, b.end));
      }
      tracks.push({
        id: tracks.length + 1,
        kind: kind,
        timescale: timescale,
        entry: hg.codec.base64Encode(patchStsdEntry(buf, entry0, kind)),
        aux: hg.codec.base64Encode(concatBytes(auxParts)),
        samples: samples,
      });
    }
    if (tracks.length === 0) throw fail('UPSTREAM_CHANGED', 'MP4 没有可识别轨道');
    // 分片规划：按字节累积到 ~200KB 或 ~12 秒，在样本边界切分（含两轨、按文件序≈解码序）
    const all = [];
    for (const tr of tracks) {
      for (let i = 0; i < tr.samples.length; i++) {
        const s = tr.samples[i];
        all.push({ tr: tr, i: i, off: s.off, end: s.off + s.size, dur: s.dur / tr.timescale });
      }
      await yieldNow();
    }
    all.sort((a, b) => a.off - b.off);
    await yieldNow();
    const segs = [];
    let cur = [];
    let curBytes = 0;
    let curDur = 0;
    for (let ai = 0; ai < all.length; ai++) {
      const s = all[ai];
      cur.push(s);
      curBytes += s.end - s.off;
      curDur += s.dur;
      if (curBytes >= 200000 || curDur >= 12) {
        segs.push(cur);
        cur = [];
        curBytes = 0;
        curDur = 0;
      }
      if ((ai & 4095) === 4095) await yieldNow();
    }
    if (cur.length) segs.push(cur);
    // 样本转元组、分片 pick 展开都要分批让出：大文件 2 万样本，连续同步会撞 1 秒切片上限
    const tracksOut = [];
    for (const t of tracks) {
      const tuples = [];
      for (let i = 0; i < t.samples.length; i++) {
        const s = t.samples[i];
        tuples.push([s.off, s.size, s.dur, s.sync ? 1 : 0, s.iv, s.coff || 0]);
        if ((i & 4095) === 4095) await yieldNow();
      }
      tracksOut.push({ id: t.id, kind: t.kind, timescale: t.timescale, entry: t.entry, aux: t.aux, samples: tuples });
      await yieldNow();
    }
    const segsOut = [];
    for (let gi = 0; gi < segs.length; gi++) {
      const g = segs[gi];
      segsOut.push({
        off: g[0].off,
        end: g[g.length - 1].end,
        inf: Math.round(g.reduce((a, b) => a + b.dur, 0) * 1000) / 1000,
        pick: g.map((s) => [s.tr.id, s.i]),
      });
      if ((gi & 15) === 15) await yieldNow();
    }
    return {
      media: media,
      mvhd: mvhd ? hg.codec.base64Encode(buf.slice(mvhd.start, mvhd.end)) : '',
      tracks: tracksOut,
      segs: segsOut,
    };
  }

  function findDeep(buf, parent, type) {
    const list = listBoxes(buf, parent.start + parent.hdr, parent.end);
    for (const b of list) {
      if (b.type === type) return b;
      const r = findDeep(buf, b, type);
      if (r) return r;
    }
    return null;
  }

  // stsd 条目：encv→hvc1/avc1、enca→mp4a，并摘掉 sinf（加密包装）。
  // 样本条目布局：盒头 + 基础 8 字节（reserved/data_ref）+ 视觉 70 / 音频 20 字节固定字段 + 子盒
  function patchStsdEntry(buf, entry, kind) {
    const body = buf.slice(entry.start + entry.hdr, entry.end);
    const fixed = 8 + (kind === 'video' ? 70 : 20);
    const kids = listBoxes(body, fixed, body.length);
    let outType = entry.type;
    if (entry.type === 'encv' || entry.type === 'enca') {
      if (kids.some((k) => k.type === 'hvcC')) outType = 'hvc1';
      else if (kids.some((k) => k.type === 'avcC')) outType = 'avc1';
      else if (entry.type === 'enca') outType = 'mp4a';
      else outType = 'avc1';
    }
    const keep = [];
    for (const k of kids) {
      if (k.type === 'sinf') continue;
      keep.push(body.slice(k.start, k.end));
    }
    const payload = concatBytes([body.slice(0, fixed), ...keep]);
    return concatBytes([u32be(payload.length + 8), fourcc(outType), payload]);
  }

  // ---------- fMP4 打包与 CENC 解密 ----------
  function utf8(s) {
    return hg.codec.utf8Encode(s);
  }

  // CENC AES-CTR：计数器块 = 8 字节 IV + 8 字节零（已对真实样本校验）
  function decryptSample(keyBytes, ivHex, enc) {
    const iv = new Uint8Array(16);
    iv.set(hg.codec.hexDecode(String(ivHex || '')), 0);
    return hg.crypto.aesDecrypt({ mode: 'ctr', key: keyBytes, iv: iv, padding: 'none' }, enc);
  }

  function buildInit(index) {
    const ftyp = boxOf('ftyp', concatBytes([fourcc('isom'), u32be(512), fourcc('isom'), fourcc('iso6'), fourcc('mp41')]));
    const traks = [];
    for (const tr of index.tracks) {
      const aux = hg.codec.base64Decode(tr.aux);
      const parts = listBoxes(aux, 0, aux.length);
      const byType = {};
      for (const b of parts) byType[b.type] = aux.slice(b.start, b.end);
      const stsd = boxOf('stsd', concatBytes([new Uint8Array(4), u32be(1), hg.codec.base64Decode(tr.entry)]));
      const empty = (type) => boxOf(type, concatBytes([new Uint8Array(4), u32be(0)]));
      // stsz 空盒需 12 字节 body（sample_size + sample_count），少 4 字节会被解封装器判解析失败
      const stsz = boxOf('stsz', concatBytes([new Uint8Array(4), u32be(0), u32be(0)]));
      const stbl = boxOf('stbl', concatBytes([stsd, empty('stts'), empty('stss'), empty('stsc'), stsz, empty('stco')]));
      const minf = boxOf('minf', concatBytes([byType.vmhd || byType.smhd || boxOf('vmhd', new Uint8Array(12)), byType.dinf || boxOf('dinf', concatBytes([boxOf('dref', concatBytes([new Uint8Array(4), u32be(1), boxOf('url ', new Uint8Array(4))]))])), stbl]));
      const mdia = boxOf('mdia', concatBytes([byType.mdhd || new Uint8Array(0), byType.hdlr || new Uint8Array(0), minf]));
      traks.push(boxOf('trak', concatBytes([byType.tkhd || new Uint8Array(0), mdia])));
    }
    const mvhd = index.mvhd
      ? hg.codec.base64Decode(index.mvhd)
      : boxOf('mvhd', concatBytes([new Uint8Array(4), u32be(0), u32be(0), u32be(1000), u32be(0), u32be(0x00010000), u32be(0x01000000), u32be(0), u32be(0), new Uint8Array(36), new Uint8Array(24), u32be(2)]));
    // fMP4 必须带 mvex（每轨一个 trex），否则 MSE 解封装器判「非分片 MP4」拒收
    const trex = (id) => boxOf('trex', concatBytes([new Uint8Array(4), u32be(id), u32be(1), u32be(0), u32be(0), u32be(0)]));
    const mvex = boxOf('mvex', concatBytes(index.tracks.map((t) => trex(t.id))));
    return concatBytes([ftyp, boxOf('moov', concatBytes([mvhd, ...traks, mvex]))]);
  }

  // seg 形如 { off, seq, pick: [[trackId, sampleIdx], ...] }；样本存的是元组 [off, size, dur, sync, iv, coff]
  async function buildFragment(index, seg, keyHex, encData) {
    // keyHex 为空 = 明文集，样本原样打包（免解密直通）
    const keyBytes = keyHex ? hg.codec.hexDecode(keyHex) : null;
    const perTrack = [];
    for (const tr of index.tracks) {
      const picks = seg.pick.filter((p) => p[0] === tr.id);
      if (picks.length === 0) continue;
      const items = picks.map((p) => ({ s: tr.samples[p[1]], i: p[1] }));
      for (const it of items) if (!it.s) throw fail('UPSTREAM_CHANGED', '样本索引越界');
      let base = 0;
      for (let k = 0; k < items[0].i; k++) base += tr.samples[k][2] || 0;
      perTrack.push({ tr: tr, items: items, base: base });
    }
    // moof 尺寸按盒结构直接算（trun 头 20B + 每样本 16B，traf 64B + 每样本 16B），
    // 免掉占位 trun 的整轮全样本构建
    let moofSize = 8 + 16;
    for (const pt of perTrack) moofSize += 64 + pt.items.length * 16;
    let mdatOff = moofSize + 8;
    const offsets = [];
    for (const pt of perTrack) {
      offsets.push(mdatOff);
      for (const it of pt.items) mdatOff += it.s[1] || 0;
    }
    const buildTruns = (dataOffsetOf) =>
      perTrack.map((pt, ti) => {
        const n = pt.items.length;
        const flags = 0x0001 | 0x0100 | 0x0200 | 0x0400 | 0x0800;
        const body = concatBytes([
          u32be(flags),
          u32be(n),
          u32be(dataOffsetOf(ti)),
          ...pt.items.map((it) =>
            concatBytes([
              u32be(it.s[2] || 0),
              u32be(it.s[1] || 0),
              u32be(it.s[3] ? 0x02000000 : 0x01010000),
              u32be(it.s[5] || 0),
            ])
          ),
        ]);
        return boxOf('trun', body);
      });
    const tfhds = perTrack.map((pt) => boxOf('tfhd', concatBytes([u32be(0x020000), u32be(pt.tr.id)])));
    const tfdts = perTrack.map((pt) => boxOf('tfdt', concatBytes([u32be(0x01000000), u64be(Math.round(pt.base))])));
    const truns = buildTruns((ti) => offsets[ti]);
    const trafs = perTrack.map((pt, i) => boxOf('traf', concatBytes([tfhds[i], tfdts[i], truns[i]])));
    const moof = boxOf('moof', concatBytes([boxOf('mfhd', concatBytes([new Uint8Array(4), u32be((seg.seq != null ? seg.seq : 0) + 1)])), ...trafs]));
    const chunks = [];
    let tick = 0;
    for (const pt of perTrack) {
      for (const it of pt.items) {
        const start = it.s[0] - seg.off;
        const enc = encData.slice(start, start + (it.s[1] || 0));
        chunks.push(keyBytes ? decryptSample(keyBytes, it.s[4], enc) : enc);
        // 逐样本 aesDecrypt 跨桥且密集：每 24 样本用宏任务真让出事件循环
        //（微任务未必算「让出」，连续同步 >1 秒会被宿主强断并重建运行时）
        if (++tick % 24 === 0) await new Promise((r) => setTimeout(r, 0));
      }
    }
    return concatBytes([moof, boxOf('mdat', concatBytes(chunks))]);
  }

  // 载体/分片 URL 追加 aiyseg 参数（CDN 忽略附加查询参数、照常 206）
  function segUrl(base, which) {
    return base + (String(base).indexOf('?') >= 0 ? '&' : '?') + SEG_PARAM + '=' + which;
  }

  // 小分片多段交付：每段独立载体 URL（宿主只取 robots.txt 858B），密文由分片变换内部
  // 按 Range 自取（≤200KB/段，与 resolve 拉 moov 同类的小 Range GET，实测稳定）。
  // 不用 EXT-X-BYTERANGE：宿主对「带字节变换的 BYTERANGE」明确 UNSUPPORTED；
  // 也不整文件交付：全量 GET 大文件会被限流挂死，且 8MiB 变换上限装不下大集。
  function buildPlaylist(state) {
    // 只带各段时长（durs）：state 里绝不放样本索引——同一对象被 playlist/segment 两处引用
    // 会被宿主可传递性检查判「不可传递」（要求纯树形值）
    const durs = state.durs || [];
    let maxInf = 1;
    for (const d of durs) maxInf = Math.max(maxInf, Math.ceil(d));
    const lines = [
      '#EXTM3U',
      '#EXT-X-VERSION:7',
      '#EXT-X-TARGETDURATION:' + maxInf,
      '#EXT-X-MEDIA-SEQUENCE:0',
      '#EXT-X-PLAYLIST-TYPE:VOD',
      '#EXT-X-MAP:URI="' + segUrl(INIT_CARRIER, 'init') + '"',
    ];
    for (let i = 0; i < durs.length; i++) {
      lines.push('#EXTINF:' + Number(durs[i] || 0).toFixed(3) + ',');
      lines.push(segUrl(INIT_CARRIER, i));
    }
    lines.push('#EXT-X-ENDLIST');
    return lines.join('\n');
  }

  // ---- 内存预存（成品分片）：硬顶 8MiB LRU，按媒体地址换代；不碰 hg.storage（256KiB/5MiB 会满）。
  // 只在初始段变换时预热前几段——播放中的调用绝不搭车预取（会把当前段响应拖慢，串行拉片净亏）。
  let fragGen = '';
  const fragCache = new Map();
  let fragBytes = 0;
  const FRAG_CACHE_MAX = 8 * 1024 * 1024;

  function touchCache(state) {
    const g = String((state && state.media) || '');
    if (g !== fragGen) {
      fragCache.clear();
      fragBytes = 0;
      fragGen = g;
    }
  }

  function putCache(segIdx, data) {
    if (!data || !data.length || data.length > 4 * 1024 * 1024) return;
    const prev = fragCache.get(segIdx);
    if (prev) fragBytes -= prev.length;
    fragCache.set(segIdx, data);
    fragBytes += data.length;
    while (fragBytes > FRAG_CACHE_MAX && fragCache.size > 1) {
      const oldest = fragCache.keys().next().value;
      const d = fragCache.get(oldest);
      fragCache.delete(oldest);
      fragBytes -= d.length;
    }
  }

  async function warmUp(idx, state, ctx) {
    const t0 = Date.now();
    for (let i = 0; i < idx.segs.length && i < 6; i++) {
      if (Date.now() - t0 > 5000) break;
      if (fragCache.has(i)) continue;
      try {
        const g = idx.segs[i];
        const enc = await fetchSegBytes(state.media, g.off, g.end, ctx);
        putCache(i, await buildFragment(idx, { off: g.off, seq: i, pick: g.pick }, state.key || '', enc));
      } catch (e) {
        if (e && e.code === 'CANCELLED') throw e;
        break;
      }
    }
    hg.log.info('aiy 预存就绪：' + fragCache.size + ' 段 / ' + Math.round(fragBytes / 1024) + 'KB');
  }

  // 密文区间自取：宿主只取回极小载体，真正的密文由变换内部按 Range 拉取。
  async function fetchSegBytes(media, off, end, ctx) {
    const need = end - off;
    const res = await hg.http.fetch({
      url: media,
      method: 'GET',
      headers: { 'User-Agent': UA, Range: 'bytes=' + off + '-' + (end - 1) },
      responseType: 'bytes',
      maxBytes: need,
      timeoutMs: 4000,
      retry: 0,
      signal: ctx && ctx.signal,
    });
    if (res.status !== 206 && res.status !== 200) throw fail('UPSTREAM_ERROR', '分片获取失败：HTTP ' + res.status);
    const data = res.data;
    if (!data || data.length !== need) throw fail('UPSTREAM_ERROR', '分片区间长度不符：' + (data ? data.length : 0) + '/' + need);
    return data;
  }

  // 变换按宿主传入的 kind 分发；segment 再按 URL 的 aiyseg 参数区分 init / 第 N 分片。
  //（kind 缺失时按自有 URL 形态回退。）
  async function transformResource(params, ctx) {
    const state = params.state || {};
    const m = String(params.url || '').match(/[?&]aiyseg=([^&]+)/);
    const which = m ? decodeURIComponent(m[1]) : '';
    const kind = params.kind || (which === 'init' || /^\d+$/.test(which) ? 'segment' : 'playlist');
    // 入口日志：分片变换有没有被调用、带没带数据，一眼可辨
    hg.log.info('aiy 变换进入：' + kind + '/' + (which || '-') + ' data=' + (params.data && params.data.length ? params.data.length : 0) + 'B');
    if (kind === 'playlist') {
      const out = utf8(buildPlaylist(state));
      hg.log.info('aiy 播放列表变换：' + ((state.durs || []).length) + ' 段');
      return { data: out, contentType: 'application/vnd.apple.mpegurl' };
    }
    if (kind === 'segment') {
      const idx = state.idx;
      if (!idx || !idx.tracks || !idx.tracks.length) throw fail('UPSTREAM_CHANGED', '缺少样本索引');
      touchCache(state);
      if (which === 'init') {
        const out = buildInit(idx);
        hg.log.info('aiy 初始段变换：' + out.length + 'B');
        await warmUp(idx, state, ctx);
        return { data: out, contentType: 'video/mp4' };
      }
      const segIdx = which === '' ? NaN : Number(which);
      if (!isFinite(segIdx) || !idx.segs || !idx.segs[segIdx]) throw fail('NOT_FOUND', '分片不存在');
      const hit = fragCache.get(segIdx);
      if (hit) {
        hg.log.info('aiy 分片 #' + segIdx + '：命中预存 ' + hit.length + 'B');
        return { data: hit, contentType: 'video/mp4' };
      }
      const g = idx.segs[segIdx];
      try {
        const enc = await fetchSegBytes(state.media, g.off, g.end, ctx);
        const out = await buildFragment(idx, { off: g.off, seq: segIdx, pick: g.pick }, state.key, enc);
        putCache(segIdx, out);
        hg.log.info('aiy 分片解密 #' + segIdx + '：' + out.length + 'B');
        return { data: out, contentType: 'video/mp4' };
      } catch (e) {
        // 宿主日志只留栈尾、丢了错误消息行；这里把真实异常记下来
        hg.log.error('aiy 分片异常 #' + segIdx + '：' + (e && e.code ? e.code + ' ' : '') + String((e && e.message) || e).slice(0, 200));
        throw e;
      }
    }
    throw fail('UNSUPPORTED', '未知变换类型');
  }

  // ---------- 列表入口 ----------
  function hasNextPage(html, page) {
    return /rel="next"/.test(html) || new RegExp('[?&]page=' + (page + 1) + '\\b').test(html);
  }

  async function listByQuery(query, cursor, ctx) {
    const page = Math.max(1, parseInt(String(cursor || '1'), 10) || 1);
    const q = Object.assign({}, query);
    if (page > 1) q.page = String(page);
    const html = await getHtml('/browse', q, ctx);
    return {
      items: parseCards(html),
      next: hasNextPage(html, page) ? String(page + 1) : null,
    };
  }

  async function getSections(_params, ctx) {
    const sections = [];
    const fresh = await getHtml('/browse', { sort: 'latest' }, ctx);
    const fi = parseCards(fresh);
    if (fi.length > 0) {
      sections.push({ id: 'new', title: '每日上新', layout: 'grid', imageAspect: 'portrait', items: fi.slice(0, 24), more: true });
    }
    const hot = await getHtml('/browse', { sort: 'hot' }, ctx);
    const hi = parseCards(hot);
    if (hi.length > 0) {
      sections.push({ id: 'hot', title: '热门短剧', layout: 'grid', imageAspect: 'portrait', items: hi.slice(0, 24), more: true });
    }
    return { items: sections, next: null };
  }

  function getCategories() {
    return [
      { id: 'real', label: '真人剧', filters: [{ id: 'category', label: '分类', options: TYPE_FILTERS }, { id: 'year', label: '年份', options: YEAR_OPTIONS }], sorts: SORTS },
      { id: 'anime', label: '漫剧', filters: [{ id: 'year', label: '年份', options: YEAR_OPTIONS }], sorts: SORTS },
      { id: 'ai', label: 'AI剧', filters: [{ id: 'year', label: '年份', options: YEAR_OPTIONS }], sorts: SORTS },
    ];
  }

  async function catalogList(params, ctx) {
    const cid = String((params && params.categoryId) || 'real');
    if (cid !== 'real' && cid !== 'anime' && cid !== 'ai') throw fail('INVALID_ARGUMENT', '无效的分类');
    const filters = (params && params.filters) || {};
    const cat = Array.isArray(filters.category) ? filters.category[0] : undefined;
    const year = Array.isArray(filters.year) ? filters.year[0] : undefined;
    const sort = String((params && params.sort) || 'latest');
    const query = { type: cid, sort: /^(latest|hot)$/.test(sort) ? sort : 'latest' };
    if (cat) query.category = String(cat);
    if (year) query.year = String(year);
    return listByQuery(query, params && params.cursor, ctx);
  }

  async function search(params, ctx) {
    const query = String((params && params.query) || '').trim();
    if (!query) throw fail('INVALID_ARGUMENT', '搜索词不能为空');
    const page = Math.max(1, parseInt(String((params && params.cursor) || '1'), 10) || 1);
    const html = await getHtml('/search', page > 1 ? { q: query, page: String(page) } : { q: query }, ctx);
    return {
      items: parseCards(html),
      next: hasNextPage(html, page) ? String(page + 1) : null,
    };
  }

  async function getDetail(params, ctx) {
    const id = String((params && params.id) || '');
    if (!NUM_ID.test(id)) throw fail('INVALID_ARGUMENT', '无效的作品参数');
    const html = await getHtml('/video/' + id, null, ctx);
    return parseDetail(html, id);
  }

  function matchUrl(params) {
    const raw = String((params && params.url) || '');
    const m = raw.match(/^https?:\/\/(?:www\.)?aiyushort\.com\/video\/(\d+)/i);
    if (!m) return null;
    return { mediaId: m[1] };
  }

  // ---------- 播放：取号 → CENC 索引 → HLS 交付 ----------
  async function resolvePlayback(params, ctx) {
    const mediaId = String((params && params.mediaId) || '');
    const episodeId = String((params && params.episodeId) || '');
    if (!NUM_ID.test(mediaId)) throw fail('INVALID_ARGUMENT', '无效的作品参数');
    const em = episodeId.match(EP_RE);
    if (!em) throw fail('INVALID_ARGUMENT', '无效的分集参数');
    const epNo = Number(em[1]);
    // 宿主探测到的解码能力（保守交集）：本站内容全为 HEVC(hvc1)，能力缺 hevc 时播放必挂在解码层
    const probed = Array.isArray(params && params.codecs) ? params.codecs : [];
    const envMedia = hg.env && hg.env.media ? hg.env.media : {};
    hg.log.info('aiy 能力：codecs=[' + probed.join(',') + '] formats=[' + (envMedia.formats || []).join(',') + ']');
    if (probed.length > 0 && probed.indexOf('hevc') < 0) {
      hg.log.warn('aiy 本站内容全为 HEVC(hvc1)，但宿主探测到的解码能力不含 hevc——播放器解码层会失败');
    }
    const html = await getHtml('/video/' + mediaId, null, ctx);
    const player = extractPlayerData(html);
    const sources = (player && Array.isArray(player.sources) ? player.sources : []).filter(function (s) {
      return s && Array.isArray(s.episodes) && s.episodes.length > 0;
    });
    if (sources.length === 0) throw fail('UPSTREAM_CHANGED', '未解析到分集数据');
    // 进度标记：预算被宿主强杀时，日志停在哪一步就是死在哪一步
    hg.log.info('aiy 详情就绪：' + sources.length + ' 线路');

    const usable = [];
    for (let si = 0; si < sources.length; si++) {
      const s = sources[si];
      if (
        (s.episodes || []).some(function (e) {
          return Number(e.no) === epNo;
        })
      ) {
        usable.push({ s: s, sid: String(s.id != null ? s.id : si) });
      }
    }
    if (usable.length === 0) throw fail('NOT_FOUND', '分集不存在');

    const want = String((params && params.serverId) || (params && params.playlistId) || '');
    const requested = want
      ? usable.find(function (x) {
          return x.sid === want;
        }) || null
      : null;
    const ordered = [];
    if (requested) ordered.push(requested);
    for (const x of usable) if (x !== requested) ordered.push(x);
    const candidates = ordered.slice(0, 6);

    const dev = await getDevice(ctx);
    const endpoint = String(
      (player && player.recommendSourceUrl) || BASE + '/video/' + mediaId + '/recommend-line/source'
    ).replace(/^https?:\/\/[^/]+/, '');
    const run = async function (x) {
      const epRow = x.s.episodes.find(function (e) {
        return Number(e.no) === epNo;
      });
      const vid = String(epRow.vid || '');
      if (!vid) throw fail('CONTENT_LOCKED', '该分集暂无可用地址');
      const askSource = (q) =>
        getJson(
          endpoint,
          {
            vid: vid,
            q: q,
            device_id: dev.device_id,
            iid: dev.iid,
            'cookies[store-region]': dev.cookies['store-region'],
            'cookies[store-region-src]': dev.cookies['store-region-src'],
            'cookies[install_id]': dev.cookies.install_id,
            'cookies[ttreq]': dev.cookies.ttreq,
          },
          ctx
        );
      let data = await askSource(1080);
      let url = data && typeof data.url === 'string' ? data.url : '';
      let key = data && typeof data.key === 'string' ? data.key : '';
      if (!url) throw fail('CONTENT_LOCKED', '该分集暂无可用地址');
      let durationSec = Number(data.duration) > 0 ? Number(data.duration) : undefined;
      // 明文（key 空）与 CENC 一律走小分片管线：建样本索引（顺带充当可达性探测），
      // 明文集免解密直通。不再直交 progressive——宿主媒体代理全量取 CDN 有 Referer/挂死风险。
      hg.log.info('aiy 取号 ok：' + (key ? 'CENC' : '明文') + '，建索引中');
      const idx = await buildIndex(url, ctx);
      return { url: url, key: key || '', idx: idx, plain: !key, durationSec: durationSec };
    };

    // 先试请求的线路；失败后其余候选并发抢跑，谁先可用用谁
    let winner = null;
    try {
      winner = { item: candidates[0], value: await run(candidates[0]) };
    } catch (e) {
      if (e && e.code === 'CANCELLED') throw e;
      // 兜底文案会盖掉根因，先把真实异常记进日志
      hg.log.error('aiy 线路失败：' + ((e && e.code) || '异常') + ' ' + String((e && e.message) || e).slice(0, 160));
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

    const v = winner.value;
    hg.log.info('aiy 解析完成：' + (v.plain ? '明文 fMP4-HLS（免解密）' : 'CENC fMP4-HLS') + '，线路 ' + candidates.length + ' 条');
    // 载体只作播放列表变换入口（robots.txt，858B）；真正的地址在变换产物里。
    // 明文/加密同管线，只差分片变换里解不解决。
    const stream = {
      url: INIT_CARRIER,
      kind: 'media',
      format: 'hls',
      label: String(winner.item.s.name || '默认'),
      serverId: winner.item.sid,
      transforms: {
        playlist: { type: 'plugin', name: 'aiy', state: { media: v.url, durs: v.idx.segs.map((g) => g.inf) } },
        segment: { type: 'plugin', name: 'aiy', state: { media: v.url, key: v.key, idx: v.idx } },
      },
    };
    return {
      streams: [stream],
      servers: usable
        .map(function (x, xi) {
          return { id: x.sid, label: String(x.s.name || '资源' + (xi + 1)) };
        })
        .slice(0, 20),
      durationSec: v.durationSec,
      // 签名地址时效未知，保守 30 分钟；刷新时重新解析
      expiresAt: Date.now() + 30 * 60 * 1000,
    };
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
              hg.log.error('aiy 线路失败：' + ((err && err.code) || '异常') + ' ' + String((err && err.message) || err).slice(0, 160));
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

  return {
    home: { getSections: getSections },
    catalog: { getCategories: getCategories, list: catalogList },
    search: { search: search },
    media: {
      getDetail: getDetail,
      // 全程兜底日志：run() 之外的失败（详情页/剧集解析等）此前是静默的
      resolvePlayback: async function (params, ctx) {
        try {
          return await resolvePlayback(params, ctx);
        } catch (e) {
          if (!e || e.code !== 'CANCELLED') {
            hg.log.error('aiy 解析失败：' + ((e && e.code) || '异常') + ' ' + String((e && e.message) || e).slice(0, 160));
          }
          throw e;
        }
      },
      matchUrl: matchUrl,
    },
    transformResource: transformResource,
  };
}
