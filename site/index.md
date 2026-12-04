---
layout: home

hero:
  name: HGhub 片源插件
  text: 一条链接 · 多个片源
  tagline: 为 HGhub 提供好好看、多多追剧、101Movies、短剧网123、短剧大全与爱玉短剧六个片源，覆盖首页、分类、搜索与多线路播放。单文件开源，导入即可使用。
  image:
    src: /app-icon.svg
    alt: HGhub
  actions:
    - theme: brand
      text: 复制导入链接
      link: "#导入链接"
    - theme: alt
      text: 下载 HGhub
      link: https://github.com/Minireel/HGhub/releases/
      target: _blank

features:
  - icon: 🎬
    title: 好好看
    details: 电影、电视剧、综艺、动漫均有收录。
    link: https://www.hhkan0.com/
    linkText: 访问站点
  - icon: 📺
    title: 多多追剧
    details: 内容与好好看相近，线路数量更多。
    link: https://duoduozhuiju.com/
    linkText: 访问站点
  - icon: 🎞️
    title: 101Movies
    details: 影片信息来自 TMDB，单部影片聚合多条线路，两个访问域名可切换。
    link: https://101movies.pages.dev/
    linkText: 访问站点
  - icon: 🍿
    title: 短剧网123
    details: 免费短剧专站，全集与分集版并存，多线路切换。
    link: https://www.djw123.com/
    linkText: 访问站点
  - icon: 📡
    title: 短剧大全
    details: 万余部短剧聚合，分集线与合集线并存，多线路自动换线。
    link: https://djdq.org/
    linkText: 访问站点
  - icon: 🌸
    title: 爱玉短剧
    details: 真人剧、漫剧、AI 剧分类齐全，签名 MP4 直链起播。
    link: https://www.aiyushort.com/
    linkText: 访问站点
  - icon: 🧩
    title: 单文件零依赖
    details: 单个 js 文件即为完整插件，无需安装依赖或构建。修改后以相同 ID 重新导入即可生效。
  - icon: 📖
    title: 代码可读
    details: 取数、签名与播放链均附注释说明，可用于学习 HPP 协议的完整接入方式。
---

<script setup>
import ImportLinks from './.vitepress/theme/components/ImportLinks.vue'
</script>

## 六个插件，六种片源

[好好看](https://www.hhkan0.com)是一个影视站点，收录电影、电视剧、综艺与动漫，支持按片名搜索。

[多多追剧](https://duoduozhuiju.com)是另一个影视站点，内容与好好看相近，线路更多，单部影片最多可提供 16 条线路供切换。

[101Movies](https://101movies.pages.dev)是第三个影视站点，影片信息来自 TMDB，单部影片聚合多条线路。它提供两个等效的访问域名，可在插件页的“站点线路”中切换。

[短剧网123](https://www.djw123.com)是第四个片源，专注免费短剧：既有全集合并的单视频，也有第 1 集到第 N 集的分集版，同一部剧常提供多条线路。搜索前需过一次滑块验证（弹窗里拖一下即可，之后长期免验）。

[短剧大全](https://djdq.org)收录万余部短剧，按最新/完结/榜单/题材分类。同一集常见多条线路：分集线边界准确、合集线整部一条，插件按线路建列表，首播自动探测可用线路。

[爱玉短剧](https://www.aiyushort.com)分真人剧、漫剧与 AI 剧三个频道，支持题材、年份与热度筛选，播放地址为签名 MP4 直链，起播快。

多个插件均免费开源。安装 HGhub 后，将下方任一链接复制到导入框即可使用。

::: warning 跳转前请注意
- 站点为第三方网站。跳转后请谨慎对待广告、弹窗及各类收费提示，谨防诈骗。
- 站点地址会不定期更换，页面上的链接失效属正常现象。安装插件后可在插件页点“刷新站点线路”恢复访问。
- 请认准 GitHub Releases 下载 HGhub 安装包，第三方渠道的安装包无法保证安全。
:::

## 三步开始观看

1. **安装 HGhub**：从 [发布页](https://github.com/Minireel/HGhub/releases/) 下载对应平台的安装包，支持 Windows 与 Android。
2. **URL 导入**：打开插件中心的“导入与订阅”，选择 URL 导入，粘贴下方任意一条链接。
3. **搜索观看**：返回首页搜索片名，进入详情页选择线路。若某条线路卡顿可随时切换，播放进度自动保留。

## 导入链接

复制任意一条，在 HGhub 的 URL 导入中粘贴即可。国内网络环境建议优先使用带加速前缀的地址。

<ImportLinks />

加速地址由第三方提供，失效时请更换其他地址。

## 常见问题

::: details 这些插件是什么
它们是 HGhub 的 HPP 数据源插件，负责向播放器提供内容来源与播放地址解析。插件本身不存储、不分发任何影片内容。
:::

::: details 如何导入
打开 HGhub 的插件中心，选择“导入与订阅”，粘贴上方的清单链接。也可以单独下载 js 文件进行本地导入。
:::

::: details 导入后无线路或无法打开
此类站点的域名会不定期更换。可在插件页点击“刷新站点线路”，或更换导入链接后重试。播放卡顿时可在详情页切换线路。
:::

::: details 代码是否可以自行修改
可以。插件为单文件、零依赖，注释齐全，修改后以相同 ID 重新导入即可生效。欢迎对照代码学习 HPP 协议的完整接入方式。
:::

::: details 使用时需要注意什么
插件仅供学习研究，请遵守当地法律法规，不得用于商业用途。通过插件访问或缓存的内容请在下载后 24 小时内删除，内容版权归各原始权利人所有。
:::

## 免责声明

1. 本页介绍的插件为第三方开源作品，仅供学习与研究使用，不得用于任何商业用途。
2. 插件不存储、不上传、不分发任何影视内容。一切内容来自公开网络，版权归原作者所有，本站与内容提供方无任何关联。
3. 通过插件访问、缓存或下载的任何内容，请于下载后 24 小时内自行删除。因未及时删除产生的任何后果由使用者自行承担。
4. 如本页或插件涉及的内容侵犯了您的合法权益，请通过仓库 Issue 联系我们，核实后立即处理。
5. 使用本插件产生的一切直接或间接后果由使用者自行承担，与插件作者无关。
