<script setup>
import { ref } from 'vue'

// 仓库信息：换仓库或分支只改这里
const REPO = { owner: 'Rensr0', name: 'hghub-plugins', branch: 'main' }
const raw = `https://raw.githubusercontent.com/${REPO.owner}/${REPO.name}/${REPO.branch}/manifest.json`

const links = [
  {
    label: 'jsDelivr 加速',
    tag: '推荐',
    url: `https://cdn.jsdelivr.net/gh/${REPO.owner}/${REPO.name}@${REPO.branch}/manifest.json`,
  },
  { label: 'gh-proxy 加速', tag: '', url: `https://gh-proxy.com/${raw}` },
  {
    label: 'gitmirror 加速',
    tag: '',
    url: `https://raw.gitmirror.com/${REPO.owner}/${REPO.name}/${REPO.branch}/manifest.json`,
  },
  { label: 'GitHub 原始地址', tag: '', url: raw },
]

const copied = ref('')
function copy(url, label) {
  const done = () => {
    copied.value = label
    setTimeout(() => {
      if (copied.value === label) copied.value = ''
    }, 1600)
  }
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(url).then(done, () => fallback(url, done))
  } else {
    fallback(url, done)
  }
}
function fallback(text, done) {
  const ta = document.createElement('textarea')
  ta.value = text
  ta.style.position = 'fixed'
  ta.style.left = '-9999px'
  document.body.appendChild(ta)
  ta.select()
  try {
    document.execCommand('copy')
  } catch (e) {
    /* 剪贴板不可用时静默 */
  }
  document.body.removeChild(ta)
  done()
}
</script>

<template>
  <div class="ilinks">
    <div v-for="l in links" :key="l.label" class="ilink">
      <div class="meta">
        <div class="name">
          <span>{{ l.label }}</span>
          <span v-if="l.tag" class="tag">{{ l.tag }}</span>
        </div>
        <div class="url">{{ l.url }}</div>
      </div>
      <button class="copy" type="button" @click="copy(l.url, l.label)">
        {{ copied === l.label ? '已复制' : '复制' }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.ilinks {
  margin-top: 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.ilink {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 14px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
  background: var(--vp-c-bg-soft);
  transition: border-color 0.25s ease;
}
.ilink:hover {
  border-color: var(--vp-c-brand-1);
}
.meta {
  min-width: 0;
  flex: 1;
}
.name {
  display: flex;
  align-items: center;
  gap: 8px;
  font-weight: 600;
  font-size: 14px;
  margin-bottom: 2px;
}
.tag {
  background: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1);
  border-radius: 999px;
  padding: 1px 8px;
  font-size: 12px;
  font-weight: 600;
}
.url {
  font-family: var(--vp-font-family-mono);
  font-size: 12.5px;
  color: var(--vp-c-text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.copy {
  flex-shrink: 0;
  padding: 7px 14px;
  min-height: 36px;
  border-radius: 8px;
  border: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.25s ease, color 0.25s ease, border-color 0.25s ease;
}
.copy:hover {
  background: var(--vp-c-brand-1);
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-white);
}
.copy:focus-visible {
  outline: 2px solid var(--vp-c-brand-1);
  outline-offset: 2px;
}
@media (max-width: 480px) {
  .ilink {
    flex-wrap: wrap;
  }
  .copy {
    width: 100%;
  }
}
</style>
