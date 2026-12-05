# hghub-plugins

> **仅供个人测试与学习研究使用。** 禁止在任何场景下传播、宣传、分享、复制，不得提供相关下载链接或传播服务；详见文末[免责声明与使用须知](#免责声明与使用须知)。

HGhub 的第三方片源插件合集：七个单文件片源插件，覆盖首页、分类、搜索与多线路播放，另附一个 VitePress 介绍页。合集清单支持 URL 一次导入全部插件，也可按需单独导入。

## 插件列表

| 插件 | 片源站点 | 说明 |
| --- | --- | --- |
| 好好看 | [hhkan0.com](https://www.hhkan0.com) | 电影、电视剧、综艺、动漫均有收录 |
| 多多追剧 | [duoduozhuiju.com](https://duoduozhuiju.com) | 内容与好好看相近，线路数量更多 |
| 101Movies | [101movies.pages.dev](https://101movies.pages.dev)（[备用域名](https://101movies.cc)） | 影片信息来自 TMDB，单片聚合多条线路 |
| 短剧网123 | [djw123.com](https://www.djw123.com) | 免费短剧专站，全集与分集版并存，多线路切换 |
| 短剧大全 | [djdq.org](https://djdq.org) | 万余部短剧聚合，分集线与合集线并存 |
| 爱玉短剧 | [aiyushort.com](https://www.aiyushort.com) | 真人剧、漫剧、AI 剧分类齐全，签名地址起播快 |
| 看看鸭 | [kankanya.pro](https://www.kankanya.pro)（[发布页](https://www.kankanya.vip)） | 电影、剧集、综艺、动漫聚合，详情带简介/演职员，分类可按题材等筛选，多线路切换 |

## 快速开始

1. **安装 HGhub**（宿主应用）：从 [发布页](https://github.com/Minireel/HGhub/releases/) 下载对应平台安装包，支持 Windows 与 Android。
2. **导入插件**：进入插件中心「导入与订阅」，选择 URL 导入，粘贴下方任一地址，即可一次安装全部插件。
3. **开始观看**：搜索片名，进入详情页选择线路播放；卡顿可随时换线，播放进度自动保留。

### 导入地址

| 线路 | 地址 | 适用 |
| --- | --- | --- |
| jsDelivr | `https://cdn.jsdelivr.net/gh/Rensr0/hghub-plugins@main/manifest.json` | 海外网络 |
| gh-proxy | `https://gh-proxy.com/https://raw.githubusercontent.com/Rensr0/hghub-plugins/main/manifest.json` | 国内加速 |
| GitHub Raw | `https://raw.githubusercontent.com/Rensr0/hghub-plugins/main/manifest.json` | 直连 |

也可单独下载 `plugins/<名称>/<名称>.js` 进行本地导入。加速地址由第三方提供，失效时请更换其他地址。

## 仓库结构

```
hghub-plugins/
├── manifest.json            # 合集清单，供 URL 导入
├── plugins/
│   ├── hhkan/               # 好好看
│   ├── duoduo/              # 多多追剧
│   ├── 101movies/           # 101Movies
│   ├── djw123/              # 短剧网123
│   ├── djdq/                # 短剧大全
│   ├── aiyushort/           # 爱玉短剧
│   └── kankanya/            # 看看鸭
│       ├── kankanya.js      # 插件本体
│       └── manifest.json    # 单插件清单
└── site/                    # 介绍页（VitePress）
```

每个插件目录同构：`<id>.js` 插件本体（单文件 ES 模块，零运行时依赖）与 `manifest.json` 单插件清单。

## 介绍页

介绍页位于 `site/`（VitePress），提供插件介绍、导入链接、常见问题与免责声明。

### 本地预览

```sh
cd site
npm install
npm run docs:dev
```

### 部署（Cloudflare Pages）

1. 连接本仓库，站点根目录设为 `site`
2. 构建命令填 `npm ci && npm run docs:build`，输出目录填 `.vitepress/dist`

> 仓库名或分支变更时，同步修改 `site/.vitepress/theme/components/ImportLinks.vue` 中的 `REPO` 常量。

## 相关项目

- [HGhub](https://github.com/Minireel/HGhub) — 插件宿主应用，HPP 协议实现方
- [HGhub 发布页](https://github.com/Minireel/HGhub/releases/) — 各平台安装包下载

## 免责声明与使用须知

插件仅供个人测试与学习研究使用，禁止商用及任何商业用途。插件不存储、不分发任何影视内容；请谨慎对待第三方站点的广告与收费提示，通过插件获取的内容请于 24 小时内删除。

- **禁止在任何场景下传播、宣传、分享、复制**本仓库内容及通过本插件获取的相关资源；不得提供相关下载链接或传播服务。
- 本条亦适用于上述内容的镜像、转发与二次分发，以及与相关安装包、更新包、合集包捆绑的任何载体。
- 若不符合本条要求，请停止获取、传播本仓库内容并退出使用。
- 使用本插件产生的一切直接或间接后果由使用者自行承担，与作者无关。
