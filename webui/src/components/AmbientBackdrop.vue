<script setup lang="ts">
import { useTheme } from '../composables/useTheme'

const { theme, motionEnabled } = useTheme()

const petals = [
  { left: '8%', delay: '0s', duration: '14s', drift: '48px', size: '11px' },
  { left: '24%', delay: '3.2s', duration: '17s', drift: '-36px', size: '9px' },
  { left: '46%', delay: '6.5s', duration: '15s', drift: '54px', size: '12px' },
  { left: '72%', delay: '1.8s', duration: '16s', drift: '-44px', size: '10px' },
  { left: '89%', delay: '5.1s', duration: '18s', drift: '32px', size: '11px' },
]

const stars = [
  { top: '12%', left: '14%', delay: '0.2s', size: '5px' },
  { top: '20%', left: '82%', delay: '1.4s', size: '6px' },
  { top: '34%', left: '92%', delay: '2.1s', size: '4px' },
  { top: '15%', left: '54%', delay: '0.9s', size: '5px' },
  { top: '42%', left: '7%', delay: '1.8s', size: '5px' },
]
</script>

<template>
  <div class="ambient-layer" aria-hidden="true">
    <div class="sky-glow sky-glow-left" />
    <div class="sky-glow sky-glow-right" />

    <template v-if="motionEnabled && theme === 'day'">
      <span
        v-for="(p, idx) in petals"
        :key="'p-' + idx"
        class="petal"
        :style="{
          left: p.left,
          width: p.size,
          height: p.size,
          animationDelay: p.delay,
          animationDuration: p.duration,
          '--drift': p.drift,
        }"
      />
    </template>

    <template v-if="motionEnabled && theme === 'night'">
      <span
        v-for="(s, idx) in stars"
        :key="'s-' + idx"
        class="glint"
        :style="{
          top: s.top,
          left: s.left,
          width: s.size,
          height: s.size,
          animationDelay: s.delay,
        }"
      />
    </template>
  </div>
</template>

<style scoped>
.ambient-layer {
  position: fixed;
  inset: 0;
  z-index: 0;
  overflow: hidden;
  pointer-events: none;
}

.sky-glow {
  position: absolute;
  border-radius: 50%;
  filter: blur(72px);
  opacity: 0.45;
}

.sky-glow-left {
  top: -160px;
  left: -120px;
  width: 460px;
  height: 460px;
  background: radial-gradient(circle, color-mix(in srgb, var(--aqua) 36%, transparent), transparent 70%);
}

.sky-glow-right {
  top: -120px;
  right: -100px;
  width: 420px;
  height: 420px;
  background: radial-gradient(circle, color-mix(in srgb, var(--accent-sakura) 24%, transparent), transparent 70%);
}

:root[data-theme='night'] .sky-glow-left {
  opacity: 0.28;
  background: radial-gradient(circle, rgb(38 148 252 / 34%), transparent 70%);
}

:root[data-theme='night'] .sky-glow-right {
  opacity: 0.22;
  background: radial-gradient(circle, rgb(147 118 244 / 30%), transparent 70%);
}

.petal {
  position: absolute;
  top: -20px;
  border-radius: 80% 10% 80% 10%;
  background: linear-gradient(135deg, #fff3f9, #ffa3c5 60%, #ff78ad);
  box-shadow: 0 2px 6px rgb(255 120 173 / 22%);
  animation-name: petalFall;
  animation-timing-function: linear;
  animation-iteration-count: infinite;
}

.glint {
  position: absolute;
  border-radius: 50%;
  background: #ffdd73;
  box-shadow: 0 0 12px 2px rgb(117 195 255 / 65%);
  animation: twinkleStar 3.8s ease-in-out infinite;
}
</style>
