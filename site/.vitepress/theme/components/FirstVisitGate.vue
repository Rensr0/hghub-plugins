<script setup>
import { ref, computed, onMounted, onBeforeUnmount } from 'vue'

const KEY = 'intro-notice-v1'
const visible = ref(false)
const exiting = ref(false)
const countdown = ref(3)
let timer = null

const canAgree = computed(() => countdown.value <= 0)

onMounted(() => {
  try {
    if (localStorage.getItem(KEY) === '1') return
  } catch (e) {
    /* 隐私模式下 localStorage 不可用：仍然弹窗，仅不记状态 */
  }
  visible.value = true
  timer = setInterval(() => {
    countdown.value -= 1
    if (countdown.value <= 0) clearInterval(timer)
  }, 1000)
})

onBeforeUnmount(() => {
  if (timer) clearInterval(timer)
})

function agree() {
  if (!canAgree.value) return
  try {
    localStorage.setItem(KEY, '1')
  } catch (e) {}
  visible.value = false
}

function disagree() {
  // 非脚本打开的标签页浏览器会拦截 window.close()，拦截后降级为退出态
  try {
    window.close()
  } catch (e) {}
  setTimeout(() => {
    exiting.value = true
    visible.value = false
  }, 300)
}
</script>

<template>
  <div v-if="visible" class="notice-mask">
    <div class="notice-card" role="dialog" aria-modal="true" aria-label="使用须知">
      <h2 class="notice-title">使用须知</h2>
      <p class="notice-lead">
        本页是 HGhub 片源插件的介绍与导入页，仅提供插件说明与导入链接，不存储、不分发任何影视内容。继续浏览前请阅读以下条款：
      </p>
      <ul class="notice-list">
        <li>本页与所介绍的插件<strong>仅供个人测试与学习研究使用</strong>，禁止商用及任何商业用途。</li>
        <li>
          <strong>禁止在任何场景下传播、宣传、分享、复制</strong>本页及插件内容与通过本插件获取的相关资源；不得提供相关下载链接或传播服务。
        </li>
        <li>本条亦适用于上述内容的镜像、转发与二次分发，以及与相关安装包、更新包、合集包捆绑的任何载体。</li>
        <li>通过插件获取的内容请于 24 小时内删除；使用本页与插件产生的一切后果由使用者自行承担。</li>
      </ul>
      <p class="notice-foot">
        点击「同意并进入」即表示接受上述全部条款；点击「不同意并退出」将退出本页。
      </p>
      <div class="notice-actions">
        <button class="notice-btn primary" :disabled="!canAgree" @click="agree">
          {{ canAgree ? '同意并进入' : `请先阅读（${countdown} 秒）` }}
        </button>
        <button class="notice-btn" @click="disagree">不同意并退出</button>
      </div>
    </div>
  </div>
  <div v-else-if="exiting" class="notice-mask">
    <div class="notice-card" role="dialog" aria-modal="true">
      <h2 class="notice-title">已退出</h2>
      <p class="notice-lead">您未接受使用须知，本页不再提供任何内容。请关闭本标签页。</p>
    </div>
  </div>
</template>

<style scoped>
.notice-mask {
  position: fixed;
  inset: 0;
  z-index: 10000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(0, 0, 0, 0.6);
}

.notice-card {
  width: 100%;
  max-width: 540px;
  max-height: 82vh;
  overflow: auto;
  padding: 28px 30px;
  border-radius: 14px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  box-shadow: 0 16px 48px rgba(0, 0, 0, 0.32);
}

.notice-title {
  margin: 0 0 12px;
  font-size: 20px;
  font-weight: 700;
  border: none;
  padding: 0;
}

.notice-lead {
  margin: 0 0 12px;
  line-height: 1.8;
  font-size: 14px;
  color: var(--vp-c-text-2);
}

.notice-list {
  margin: 0;
  padding-left: 1.3em;
  line-height: 1.9;
  font-size: 14px;
}

.notice-list strong {
  color: var(--vp-c-text-1);
}

.notice-foot {
  margin: 14px 0 0;
  font-size: 13px;
  line-height: 1.8;
  color: var(--vp-c-text-2);
}

.notice-actions {
  display: flex;
  gap: 12px;
  margin-top: 22px;
}

.notice-btn {
  flex: 1;
  padding: 10px 16px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-1);
  font-size: 14px;
  cursor: pointer;
  transition: opacity 0.2s, background 0.2s;
}

.notice-btn.primary {
  border-color: transparent;
  background: var(--vp-c-brand-1);
  color: #fff;
  font-weight: 600;
}

.notice-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.notice-btn:not(:disabled):hover {
  background: var(--vp-c-bg-mute);
}

.notice-btn.primary:not(:disabled):hover {
  background: var(--vp-c-brand-2);
}
</style>
