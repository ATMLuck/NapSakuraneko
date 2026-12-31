import { createApp } from 'vue'
import './styles/tokens.css'
import './styles/base.css'
import './styles/motion.css'
import { initThemeAndMotion } from './composables/useTheme'
import App from './App.vue'

initThemeAndMotion()
createApp(App).mount('#app')
