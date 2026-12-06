import { createApp } from 'vue'
import { createPinia } from 'pinia'
import ElementPlus from 'element-plus'
import zhCn from 'element-plus/dist/locale/zh-cn.mjs'
import 'element-plus/dist/index.css'
import * as ElementPlusIconsVue from '@element-plus/icons-vue'
import App from './App.vue'
import router from './router'
import './styles/index.css'

const app = createApp(App)

// Pinia 状态管理(页面暂未使用 store,预留)
app.use(createPinia())
// 路由
app.use(router)
// Element Plus 组件库(中文语言包)
app.use(ElementPlus, { locale: zhCn })
// 全局注册所有 Element Plus 图标,模板中可直接以组件形式使用
for (const [key, component] of Object.entries(ElementPlusIconsVue)) {
  app.component(key, component)
}

app.mount('#app')
