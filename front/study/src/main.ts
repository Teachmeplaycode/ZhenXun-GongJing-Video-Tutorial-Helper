import { createPinia } from 'pinia'
import { createApp } from 'vue'
import './style.css'
import './programming.css'
import './ui.css'
import './frameSeek.css'
import App from './App.vue'

document.documentElement.toggleAttribute('data-frameseek-embedded', window.parent !== window)
createApp(App).use(createPinia()).mount('#app')
