import { defineConfig } from 'vitepress'

export default defineConfig({
  title: 'HGhub 片源插件',
  description: '三个开源的 HGhub 片源插件，一条链接导入即用。',
  head: [
    ['link', { rel: 'icon', type: 'image/svg+xml', href: '/app-icon.svg' }],
    ['meta', { property: 'og:title', content: 'HGhub 片源插件 · 好好看、多多追剧 与 101Movies' }],
    ['meta', { property: 'og:description', content: '一条链接导入即用的 HGhub 片源插件，完全开源。' }],
    ['meta', { property: 'og:type', content: 'website' }],
  ],
  themeConfig: {
    logo: { src: '/app-icon.svg', alt: 'HGhub' },
    nav: [
      { text: '插件', link: '#三个插件三种片源' },
      { text: '使用方法', link: '#三步开始观看' },
      { text: '导入', link: '#导入链接' },
      { text: '常见问题', link: '#常见问题' },
      { text: 'HGhub', link: 'https://github.com/Minireel/HGhub', target: '_blank' },
    ],
    footer: {
      message: '仅供学习与研究使用 · 下载内容请于 24 小时内删除',
      copyright: '开源 · HPP 1.0',
    },
    socialLinks: [{ icon: 'github', link: 'https://github.com/Rensr0/hghub-plugins' }],
    search: { provider: 'local' },
    outline: { label: '本页目录' },
    docFooter: { prev: '上一页', next: '下一页' },
  },
})
