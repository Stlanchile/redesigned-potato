<template>
  <el-container class="layout">
    <!-- 左侧深色侧边栏(RuoYi 风格):平台名 + 10 项菜单 -->
    <el-aside width="210px" class="sidebar">
      <div class="logo">
        <div class="logo-title">数据中台</div>
        <div class="logo-sub">地铁隧道无人机器人智能巡检平台</div>
      </div>
      <el-menu
        class="menu"
        :default-active="$route.path"
        router
        background-color="#304156"
        text-color="#bfcbd9"
        active-text-color="#409eff"
      >
        <el-menu-item v-for="m in menus" :key="m.path" :index="m.path">
          <el-icon><component :is="m.icon" /></el-icon>
          <span>{{ m.title }}</span>
        </el-menu-item>
      </el-menu>
    </el-aside>

    <el-container class="body">
      <!-- 顶栏:当前页面标题 + 右侧占位用户信息 -->
      <el-header class="header" height="50px">
        <div class="header-title">{{ $route.meta.title || '数据中台' }}</div>
        <div class="header-user">
          <el-avatar :size="26" class="user-avatar">A</el-avatar>
          <span class="user-name">admin</span>
        </div>
      </el-header>
      <!-- 内容区 -->
      <el-main class="main">
        <router-view />
      </el-main>
    </el-container>
  </el-container>
</template>

<script setup>
// 整体布局:侧边栏 + 顶栏 + 内容区,风格参考 RuoYi/若依
// 菜单共 10 项,与 router/index.js 中的路由一一对应
import {
  Odometer,
  Coin,
  TrendCharts,
  Picture,
  Warning,
  Bell,
  Reading,
  Connection,
  Document,
  Setting
} from '@element-plus/icons-vue'

const menus = [
  { path: '/dashboard', title: '总览看板', icon: Odometer },
  { path: '/data-source', title: '数据源管理', icon: Coin },
  { path: '/telemetry', title: '遥测时序', icon: TrendCharts },
  { path: '/media', title: '媒体证据库', icon: Picture },
  { path: '/defect', title: '缺陷库', icon: Warning },
  { path: '/event', title: '历史事件流', icon: Bell },
  { path: '/knowledge', title: '知识库 RAG', icon: Reading },
  { path: '/state', title: '状态存储', icon: Connection },
  { path: '/audit', title: '审计日志', icon: Document },
  { path: '/settings', title: '系统设置', icon: Setting }
]
</script>

<style scoped>
.layout {
  height: 100vh;
}

.sidebar {
  background-color: #304156;
  overflow-y: auto;
}

.logo {
  height: 60px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  color: #fff;
  background-color: #2b3649;
}

.logo-title {
  font-size: 18px;
  font-weight: 600;
  letter-spacing: 2px;
}

.logo-sub {
  font-size: 10px;
  color: #8899aa;
  margin-top: 2px;
}

.menu {
  border-right: none;
}

.body {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.header {
  background-color: #fff;
  border-bottom: 1px solid #e6e6e6;
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.header-title {
  font-size: 15px;
  font-weight: 600;
  color: #303133;
}

.header-user {
  display: flex;
  align-items: center;
  gap: 8px;
  color: #606266;
}

.user-avatar {
  background-color: #409eff;
  font-size: 12px;
}

.user-name {
  font-size: 13px;
}

.main {
  background-color: #f0f2f5;
  padding: 16px;
  overflow-y: auto;
}
</style>
