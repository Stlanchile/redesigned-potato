import axios from 'axios'
import { ElMessage } from 'element-plus'

// 统一 axios 实例:baseURL 为 /api,开发环境经 vite 代理转发到 http://127.0.0.1:8080
const request = axios.create({
  baseURL: '/api',
  timeout: 15000
})

// 响应拦截器:后端统一返回 { code, message, data }
// - code === 0:解包返回 data
// - code !== 0:ElMessage.error 提示并 reject
request.interceptors.response.use(
  (response) => {
    const res = response.data
    if (res && typeof res === 'object' && 'code' in res) {
      if (res.code === 0) {
        return res.data
      }
      ElMessage.error(res.message || '请求失败')
      return Promise.reject(new Error(res.message || '业务错误'))
    }
    // 非标准结构直接返回
    return res
  },
  (error) => {
    if (error.response) {
      ElMessage.error(`请求失败(HTTP ${error.response.status})`)
    } else {
      ElMessage.error('无法连接后端服务(127.0.0.1:8080),请确认后端已启动')
    }
    return Promise.reject(error)
  }
)

export default request
