<template>
  <div class="page-container">
    <div class="page-header">
      <h3 class="page-title">总览看板</h3>
      <p class="page-desc">平台核心指标总览(接口留空,接入后端聚合统计服务后可用)</p>
    </div>

    <!-- 4 个统计卡片:数据源数 / 今日事件 / 媒体证据 / 缺陷数,取 /api/v1/dashboard/summary(当前全 0) -->
    <el-row :gutter="16" class="stat-row">
      <el-col :span="6" v-for="card in statCards" :key="card.key">
        <div class="stat-card" :style="{ backgroundColor: card.color }">
          <el-icon :size="30" class="stat-icon"><component :is="card.icon" /></el-icon>
          <div class="stat-info">
            <div class="stat-value">{{ card.value }}</div>
            <div class="stat-label">{{ card.label }}</div>
          </div>
        </div>
      </el-col>
    </el-row>

    <!-- 2 个空 echarts 容器:遥测趋势折线 / 事件类型分布饼图,无数据时显示空态 -->
    <el-row :gutter="16">
      <el-col :span="12">
        <el-card shadow="never" class="chart-card">
          <template #header><span>遥测趋势(折线图)</span></template>
          <div class="chart-box">
            <div ref="trendRef" class="chart"></div>
            <div class="chart-empty">
              <el-empty description="暂无遥测数据(接口留空,接入 TDengine 后展示趋势)" :image-size="80" />
            </div>
          </div>
        </el-card>
      </el-col>
      <el-col :span="12">
        <el-card shadow="never" class="chart-card">
          <template #header><span>事件类型分布(饼图)</span></template>
          <div class="chart-box">
            <div ref="pieRef" class="chart"></div>
            <div class="chart-empty">
              <el-empty description="暂无事件数据(接口留空,接入事件流后展示分布)" :image-size="80" />
            </div>
          </div>
        </el-card>
      </el-col>
    </el-row>
  </div>
</template>

<script setup>
// 总览看板:统计卡片取 /api/v1/dashboard/summary(当前全 0);
// 两个图表容器已初始化 echarts,数据接口留空,待接 TDengine 遥测与事件流后填充
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import * as echarts from 'echarts'
import { Coin, Bell, Picture, Warning } from '@element-plus/icons-vue'
import { getDashboardSummary } from '../api/dashboard'

const summary = reactive({
  sourceCount: 0,
  todayEvents: 0,
  mediaCount: 0,
  defectCount: 0,
  deviceCount: 0
})

const statCards = computed(() => [
  { key: 'source', label: '数据源数', value: summary.sourceCount, color: '#409eff', icon: Coin },
  { key: 'event', label: '今日事件', value: summary.todayEvents, color: '#e6a23c', icon: Bell },
  { key: 'media', label: '媒体证据', value: summary.mediaCount, color: '#67c23a', icon: Picture },
  { key: 'defect', label: '缺陷数', value: summary.defectCount, color: '#f56c6c', icon: Warning }
])

const trendRef = ref(null)
const pieRef = ref(null)
let trendChart = null
let pieChart = null

// 初始化空图表容器(仅渲染标题/坐标轴,不填充假数据)
function initCharts() {
  trendChart = echarts.init(trendRef.value)
  trendChart.setOption({
    title: { text: '遥测趋势', left: 'center', textStyle: { fontSize: 13, color: '#606266' } },
    tooltip: { trigger: 'axis' },
    grid: { left: 50, right: 20, top: 40, bottom: 30 },
    xAxis: { type: 'category', data: [] },
    yAxis: { type: 'value' },
    series: [{ name: '遥测值', type: 'line', smooth: true, data: [] }]
  })
  pieChart = echarts.init(pieRef.value)
  pieChart.setOption({
    title: { text: '事件类型分布', left: 'center', textStyle: { fontSize: 13, color: '#606266' } },
    tooltip: { trigger: 'item' },
    series: [{ name: '事件类型', type: 'pie', radius: ['30%', '60%'], data: [] }]
  })
}

function handleResize() {
  trendChart && trendChart.resize()
  pieChart && pieChart.resize()
}

async function loadSummary() {
  try {
    const data = await getDashboardSummary()
    if (data && typeof data === 'object') Object.assign(summary, data)
  } catch (e) {
    // 接口留空/后端未启动:保持全 0 占位
  }
}

onMounted(() => {
  initCharts()
  loadSummary()
  window.addEventListener('resize', handleResize)
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', handleResize)
  trendChart && trendChart.dispose()
  pieChart && pieChart.dispose()
})
</script>

<style scoped>
.stat-row {
  margin-bottom: 16px;
}

.stat-card {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 18px 16px;
  border-radius: 6px;
  color: #fff;
}

.stat-value {
  font-size: 26px;
  font-weight: 600;
  line-height: 1.2;
}

.stat-label {
  font-size: 13px;
  opacity: 0.9;
  margin-top: 4px;
}

.chart-card {
  margin-bottom: 16px;
}

.chart-box {
  position: relative;
}

.chart {
  width: 100%;
  height: 300px;
}

.chart-empty {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background-color: #fff;
}
</style>
