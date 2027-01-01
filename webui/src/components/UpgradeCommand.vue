<script setup lang="ts">
import { ref } from 'vue'
import { useUpdateCheck } from '../composables/useUpdateCheck'

const { command } = useUpdateCheck()
const input = ref<HTMLInputElement>()
const feedback = ref('')
async function copy() {
  try {
    await navigator.clipboard.writeText(command.value)
    feedback.value = '已复制，请在服务器项目目录执行。'
  } catch {
    input.value?.select()
    feedback.value = '请手动复制已选中的命令。'
  }
}
</script>

<template>
  <div class="command">
    <input ref="input" aria-label="服务器升级命令" class="mono" :value="command" readonly @focus="input?.select()" />
    <button type="button" class="btn btn-primary btn-sm" @click="copy">复制升级命令</button>
    <span role="status">{{ feedback }}</span>
  </div>
</template>

<style scoped>
.command { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
input { flex: 1 1 250px; min-width: 0; color: var(--ink); background: var(--paper); border: 1px solid var(--line);
  font-size: .84rem; padding: 11px; border-radius: 10px; }
span { color: var(--blue); font-size: .86rem; }
span:empty { display: none; }
</style>
