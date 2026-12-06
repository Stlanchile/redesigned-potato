import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// 数据中台前端构建配置
// - 开发端口 5173
// - /api 代理到后端 http://127.0.0.1:8080(不重写路径,后端接口本身带 /api 前缀)
export default defineConfig({
  plugins: [vue()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8080',
        changeOrigin: true
        // 不配置 rewrite:请求原样转发
      }
    }
  },
  build: {
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      output: {
        // Vite 8 基于 Rolldown:manualChunks 仅支持函数形式(对象形式已移除)
        manualChunks(id) {
          const nid = id.replace(/\\/g, '/')
          if (!nid.includes('/node_modules/')) return undefined
          if (nid.includes('/element-plus/') || nid.includes('/@element-plus/')) return 'element-plus'
          if (nid.includes('/echarts/') || nid.includes('/zrender/')) return 'echarts'
          if (nid.includes('/axios/')) return 'axios'
          if (
            nid.includes('/vue/') ||
            nid.includes('/@vue/') ||
            nid.includes('/vue-router/') ||
            nid.includes('/pinia/')
          ) {
            return 'vue'
          }
          return undefined
        }
      }
    }
  }
})
