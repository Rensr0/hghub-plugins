# hghub-plugins

HGhub 的第三方片源插件，包含 [好好看](https://www.hhkan0.com)、[多多追剧](https://duoduozhuiju.com)、[101Movies](https://101movies.pages.dev)、[短剧网123](https://www.djw123.com)、[短剧大全](https://djdq.org) 与 [爱玉短剧](https://www.aiyushort.com) 六个片源，另附一个 VitePress 介绍页。仅供学习与研究使用。

## 源项目

- [HGhub 仓库](https://github.com/Minireel/HGhub) — 插件的宿主应用，HPP 协议的实现方
- [HGhub 发布页](https://github.com/Minireel/HGhub/releases/) — 各平台安装包下载
- [好好看](https://www.hhkan0.com) / [多多追剧](https://duoduozhuiju.com) / [101Movies](https://101movies.pages.dev)（[备用域名](https://101movies.cc)）/ [短剧网123](https://www.djw123.com) / [短剧大全](https://djdq.org) / [爱玉短剧](https://www.aiyushort.com) — 六个片源站点

## 目录结构

```
plugins/hhkan/     好好看插件（hhkan.js、manifest.json、联测脚本、VERIFY.md）
plugins/duoduo/    多多追剧插件（duoduo.js、manifest.json、联测脚本、VERIFY.md）
plugins/101movies/ 101Movies 插件（101movies.js、manifest.json、联测脚本、VERIFY.md）
plugins/djw123/    短剧网123 插件（djw123.js、manifest.json、联测脚本、VERIFY.md）
plugins/djdq/      短剧大全插件（djdq.js、manifest.json、联测脚本、VERIFY.md）
plugins/aiyushort/ 爱玉短剧插件（aiyushort.js、manifest.json、联测脚本、VERIFY.md）
site/             介绍页（VitePress）
manifest.json     合集清单，供 URL 导入
```

## 导入方式

安装 HGhub 后，进入插件中心的「导入与订阅」，选择 URL 导入，粘贴以下任一地址即可一次安装全部插件：

- `https://cdn.jsdelivr.net/gh/Rensr0/hghub-plugins@main/manifest.json`
- `https://gh-proxy.com/https://raw.githubusercontent.com/Rensr0/hghub-plugins/main/manifest.json`
- `https://raw.githubusercontent.com/Rensr0/hghub-plugins/main/manifest.json`

也可单独下载 js 文件进行本地导入。加速地址由第三方提供，失效时请更换其他地址。

## 介绍页部署（Cloudflare Pages）

1. 在 CF Pages 中连接本仓库，将站点根目录设为 `site`
2. 构建命令填 `npm ci && npm run docs:build`，输出目录填 `.vitepress/dist`

本地预览：

```sh
cd site
npm install
npm run docs:dev
```

仓库名或分支变更时，同步修改 `site/.vitepress/theme/components/ImportLinks.vue` 中的 `REPO` 常量。

## 插件验证

各插件均附带 Node 假宿主联测脚本，可对真实上游重复执行：

```sh
cd plugins/hhkan && node mock-hg-test.mjs
cd plugins/duoduo && node mock-dd-test.mjs
cd plugins/101movies && node mock-101-test.mjs
cd plugins/djw123 && node mock-djw-test.mjs   # 先 npm install（联测需 jsdom）
cd plugins/djdq && node mock-djdq-test.mjs
cd plugins/aiyushort && node mock-aiyushort-test.mjs
```

详细的验证记录与已知边界见各插件目录下的 `VERIFY.md`。

## 免责声明

插件仅供学习与研究使用，不存储、不分发任何影视内容。请谨慎对待第三方站点的广告与收费提示，下载内容请于 24 小时内删除。完整条款见介绍页的免责声明。
