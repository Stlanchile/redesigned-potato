import { createRouter, createWebHistory } from 'vue-router'
import Layout from '../layout/Layout.vue'

// 数据中台路由:Layout 作为壳组件,10 个页面为其子路由,菜单与路由一一对应
const routes = [
  {
    path: '/',
    component: Layout,
    redirect: '/dashboard',
    children: [
      {
        path: 'dashboard',
        name: 'Dashboard',
        component: () => import('../views/Dashboard.vue'),
        meta: { title: '总览看板' }
      },
      {
        path: 'data-source',
        name: 'DataSource',
        component: () => import('../views/DataSource.vue'),
        meta: { title: '数据源管理' }
      },
      {
        path: 'telemetry',
        name: 'Telemetry',
        component: () => import('../views/Telemetry.vue'),
        meta: { title: '遥测时序' }
      },
      {
        path: 'media',
        name: 'Media',
        component: () => import('../views/Media.vue'),
        meta: { title: '媒体证据库' }
      },
      {
        path: 'defect',
        name: 'Defect',
        component: () => import('../views/Defect.vue'),
        meta: { title: '缺陷库' }
      },
      {
        path: 'event',
        name: 'Event',
        component: () => import('../views/Event.vue'),
        meta: { title: '历史事件流' }
      },
      {
        path: 'knowledge',
        name: 'Knowledge',
        component: () => import('../views/Knowledge.vue'),
        meta: { title: '知识库 RAG' }
      },
      {
        path: 'state',
        name: 'State',
        component: () => import('../views/State.vue'),
        meta: { title: '状态存储' }
      },
      {
        path: 'audit',
        name: 'Audit',
        component: () => import('../views/Audit.vue'),
        meta: { title: '审计日志' }
      },
      {
        path: 'settings',
        name: 'Settings',
        component: () => import('../views/Settings.vue'),
        meta: { title: '系统设置' }
      }
    ]
  },
  { path: '/:pathMatch(.*)*', redirect: '/dashboard' }
]

const router = createRouter({
  history: createWebHistory(),
  routes
})

export default router
