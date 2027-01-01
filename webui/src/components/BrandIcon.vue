<script setup lang="ts">
export type IconName =
  | 'cat'
  | 'power'
  | 'sun'
  | 'moon'
  | 'sparkle'
  | 'qr'
  | 'refresh'
  | 'bolt'
  | 'shield'
  | 'pulse'
  | 'lock'
  | 'unlock'
  | 'logout'
  | 'eye'
  | 'eye-off'
  | 'phone'
  | 'alert'
  | 'check'
  | 'link'
  | 'server'
  | 'close'
  | 'key'
  | 'folder'
  | 'home'

withDefaults(
  defineProps<{
    name: IconName
    size?: number
  }>(),
  { size: 18 }
)
</script>

<template>
  <svg
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.9"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <template v-if="name === 'power'">
      <path d="M12 2v10M6 5.8a9 9 0 1 0 12 0" />
    </template>
    <template v-else-if="name === 'cat'">
      <path d="M5 10.5L3.8 4.6c-.1-.7.7-1.2 1.3-.8l4.3 2.9a9.5 9.5 0 0 1 5.2 0l4.3-2.9c.6-.4 1.4.1 1.3.8L19 10.5a7.2 7.2 0 0 1 1.2 4c0 4.1-3.7 7-8.2 7s-8.2-2.9-8.2-7c0-1.5.4-2.8 1.2-4Z" />
      <circle cx="9.2" cy="14" r="1" fill="currentColor" stroke="none" />
      <circle cx="14.8" cy="14" r="1" fill="currentColor" stroke="none" />
      <path d="M10.4 16.7c.5.6 1.1.7 1.6.1.5.6 1.1.5 1.6-.1" />
    </template>
    <template v-else-if="name === 'sun'">
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2.5v2.2M12 19.3v2.2M4.9 4.9l1.6 1.6M17.5 17.5l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.9 19.1l1.6-1.6M17.5 6.5l1.6-1.6" />
    </template>
    <template v-else-if="name === 'moon'">
      <path d="M20.2 14.4A8.2 8.2 0 1 1 9.6 3.8a6.4 6.4 0 0 0 10.6 10.6Z" />
    </template>
    <template v-else-if="name === 'sparkle'">
      <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3Z" />
      <path d="M18.5 16.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8.8-2Z" />
    </template>
    <template v-else-if="name === 'qr'">
      <rect x="3" y="3" width="7" height="7" rx="1.4" />
      <rect x="14" y="3" width="7" height="7" rx="1.4" />
      <rect x="3" y="14" width="7" height="7" rx="1.4" />
      <path d="M14 14h3v3h-3zM20 14v3h-1M14 20h3M20 20h1" />
    </template>
    <template v-else-if="name === 'refresh'">
      <path d="M20 12a8 8 0 1 1-2.3-5.7" />
      <path d="M20 4v5h-5" />
    </template>
    <template v-else-if="name === 'bolt'">
      <path d="M13 2L4.5 13.5h6.5L10 22l9.5-11.5H13L13 2Z" />
    </template>
    <template v-else-if="name === 'shield'">
      <path d="M12 2.8l7.5 3.1v5.6c0 4.8-3.1 8.6-7.5 9.8-4.4-1.2-7.5-5-7.5-9.8V5.9L12 2.8Z" />
      <path d="M9.3 12.2l1.8 1.8 3.8-4" />
    </template>
    <template v-else-if="name === 'pulse'">
      <path d="M3 12h4l2.2-6.5L13.6 18 16.5 12H21" />
    </template>
    <template v-else-if="name === 'lock'">
      <rect x="4.5" y="10.5" width="15" height="10" rx="2.2" />
      <path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" />
    </template>
    <template v-else-if="name === 'unlock'">
      <rect x="4.5" y="10.5" width="15" height="10" rx="2.2" />
      <path d="M8 10.5V7.5a4 4 0 0 1 7.6-1.7" />
    </template>
    <template v-else-if="name === 'logout'">
      <path d="M9 21H5.5A2.5 2.5 0 0 1 3 18.5v-13A2.5 2.5 0 0 1 5.5 3H9" />
      <path d="M15.5 16.5L20 12l-4.5-4.5M20 12H9" />
    </template>
    <template v-else-if="name === 'eye'">
      <path d="M2.5 12s3.5-6.5 9.5-6.5S21.5 12 21.5 12s-3.5 6.5-9.5 6.5S2.5 12 2.5 12Z" />
      <circle cx="12" cy="12" r="2.8" />
    </template>
    <template v-else-if="name === 'eye-off'">
      <path d="M3 3l18 18" />
      <path d="M10.6 10.7a2.8 2.8 0 0 0 3.7 3.7" />
      <path d="M9.4 5.8A9.8 9.8 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a16.8 16.8 0 0 1-3.1 4.1M6.3 7.5A15.8 15.8 0 0 0 2.5 12s3.5 6.5 9.5 6.5c1.3 0 2.5-.3 3.6-.8" />
    </template>
    <template v-else-if="name === 'phone'">
      <rect x="6.5" y="2.5" width="11" height="19" rx="2.2" />
      <path d="M11 18h2" />
    </template>
    <template v-else-if="name === 'alert'">
      <path d="M10.4 4.1L2.7 17.6A1.8 1.8 0 0 0 4.3 20.3h15.4a1.8 1.8 0 0 0 1.6-2.7L13.6 4.1a1.8 1.8 0 0 0-3.2 0Z" />
      <path d="M12 9.5v4.3M12 17h.01" />
    </template>
    <template v-else-if="name === 'check'">
      <circle cx="12" cy="12" r="9" />
      <path d="M8.5 12.2l2.4 2.4 4.8-5" />
    </template>
    <template v-else-if="name === 'link'">
      <path d="M10 13a5 5 0 0 0 7.1.3l2.2-2.2a5 5 0 0 0-7.1-7.1l-1.3 1.3" />
      <path d="M14 11a5 5 0 0 0-7.1-.3L4.7 12.9a5 5 0 1 0 7.1 7.1l1.2-1.2" />
    </template>
    <template v-else-if="name === 'server'">
      <rect x="3" y="4" width="18" height="6.5" rx="1.8" />
      <rect x="3" y="13.5" width="18" height="6.5" rx="1.8" />
      <path d="M7 7.2h.01M7 16.7h.01M11 7.2h6M11 16.7h6" />
    </template>
    <template v-else-if="name === 'close'">
      <path d="M6 6l12 12M18 6L6 18" />
    </template>
    <template v-else-if="name === 'key'">
      <circle cx="8" cy="14" r="4" />
      <path d="M11.2 11.2L20 2.5M16.5 6l2.5 2.5M14 8.5l2 2" />
    </template>
    <template v-else-if="name === 'folder'">
      <path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h4l2 2.2h7A2.5 2.5 0 0 1 21 9.7v7.8a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5v-10Z" />
    </template>
    <template v-else-if="name === 'home'">
      <path d="M3.5 10.5L12 3.5l8.5 7v9a1.5 1.5 0 0 1-1.5 1.5H5a1.5 1.5 0 0 1-1.5-1.5v-9Z" />
      <path d="M9.5 21v-6.5h5V21" />
    </template>
  </svg>
</template>
