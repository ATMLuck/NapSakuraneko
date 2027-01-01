<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useUpdateCheck } from '../composables/useUpdateCheck'
import UpgradeCommand from './UpgradeCommand.vue'

const { result, visible, ignored, ignore } = useUpdateCheck()
const dialog = ref<HTMLDialogElement>()
onMounted(() => dialog.value?.showModal())
onBeforeUnmount(() => dialog.value?.close())
</script>

<template>
  <dialog v-if="result?.release" ref="dialog" aria-labelledby="release-title" @cancel.prevent="visible = false">
    <div class="row">
      <h2 id="release-title">{{ result.updateAvailable ? '发现 NapSakuraneko 新版本' : '正式版发布说明' }}</h2>
      <button class="btn btn-icon" aria-label="关闭版本提醒" autofocus @click="visible = false">×</button>
    </div>
    <div class="versions">
      <span>当前 v{{ result.currentVersion }}</span>
      <span class="pill pill-info">最新 {{ result.release.tag }}</span>
      <span>发布于 {{ result.release.publishedAt.slice(0, 10) }}</span>
    </div>
    <section tabindex="0" aria-label="更新内容">
      <strong>{{ result.release.name }}</strong>
      <p>{{ result.release.notes }}</p>
    </section>
    <template v-if="result.updateAvailable">
      <h3>在服务器项目目录执行</h3>
      <UpgradeCommand />
      <label>
        <input type="checkbox" :checked="ignored === result.latestVersion"
          @change="ignore(($event.target as HTMLInputElement).checked)" />
        不再提醒此版本
      </label>
    </template>
    <div class="row actions">
      <button class="btn btn-soft btn-sm" @click="visible = false">{{ result.updateAvailable ? '暂不更新' : '关闭' }}</button>
      <a class="btn btn-ghost btn-sm" :href="result.release.url" target="_blank" rel="noopener noreferrer">查看 Release ↗</a>
    </div>
  </dialog>
</template>

<style scoped>
dialog {
  margin: auto; width: min(560px, 94vw); max-height: 92dvh; padding: clamp(16px, 4vw, 28px);
  border: 1px solid var(--line); border-radius: 22px; background: var(--panel); color: var(--ink);
  box-shadow: var(--shade-hover); overflow: auto; overflow-wrap: anywhere; overscroll-behavior: contain;
}
dialog::backdrop { background: rgb(8 22 50 / 52%); backdrop-filter: blur(4px); }
.row, .versions, label { display: flex; align-items: center; gap: 10px; }
.row { justify-content: space-between; }
h2 { font-size: 1.15rem; }
h3 { font-size: .93rem; margin-block: 18px 10px; }
.btn-icon { font-size: 1.35rem; flex: none; }
.versions, label { font-size: .86rem; color: var(--muted); margin-block: 15px; flex-wrap: wrap; }
section { padding: 15px; background: var(--paper); border-radius: 14px; max-height: 30dvh; overflow: auto; }
p { white-space: pre-wrap; margin-top: 8px; color: var(--copy); font-size: .91rem; line-height: 1.65; }
label { cursor: pointer; color: var(--copy); }
input { width: 17px; height: 17px; accent-color: var(--blue); }
.actions { border-top: 1px solid var(--line); padding-top: 16px; margin-top: 18px; flex-wrap: wrap; }
</style>
