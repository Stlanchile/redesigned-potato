<template>
  <div class="page-container">
    <div class="page-header">
      <h3 class="page-title">遥测数据查询</h3>
      <p class="page-desc">遥测数据查询(接口留空,接入 TDengine 后可用)</p>
    </div>

    <!-- 查询表单:设备ID / 指标下拉(取 /api/v1/telemetry/metrics) / 时间范围 -->
    <el-card shadow="never" class="filter-card">
      <el-form inline class="filter-form">
        <el-form-item label="设备ID">
          <el-input
            v-model="query.deviceId"
            placeholder="设备ID"
            clearable
            style="width: 160px"
            @keyup.enter="handleSearch"
          />
        </el-form-item>
        <el-form-item label="指标">
          <el-select v-model="query.metric" placeholder="全部指标" clearable style="width: 160px">
            <el-option v-for="m in metricOptions" :key="m" :label="m" :value="m" />
          </el-select>
        </el-form-item>
        <el-form-item label="时间范围">
          <el-date-picker
            v-model="query.range"
            type="datetimerange"
            range-separator="至"
            start-placeholder="开始时间"
            end-placeholder="结束时间"
            value-format="YYYY-MM-DD HH:mm:ss"
            style="width: 360px"
          />
        </el-form-item>
        <el-form-item>
          <el-button type="primary" :icon="Search" @click="handleSearch">查询</el-button>
          <el-button :icon="Refresh" @click="handleReset">重置</el-button>
        </el-form-item>
      </el-form>
    </el-card>

    <el-card shadow="never" class="table-card">
      <el-table
        v-loading="loading"
        :data="list"
        border
        stripe
        empty-text="暂无遥测数据(接口留空,接入 TDengine 后显示)"
      >
        <el-table-column prop="time" label="时间" width="180">
          <template #default="{ row }">{{ row.time || '-' }}</template>
        </el-table-column>
        <el-table-column prop="deviceId" label="设备" width="140">
          <template #default="{ row }">{{ row.deviceId || '-' }}</template>
        </el-table-column>
        <el-table-column prop="metric" label="指标" width="120">
          <template #default="{ row }">{{ row.metric || '-' }}</template>
        </el-table-column>
        <el-table-column prop="value" label="值" min-width="120">
          <template #default="{ row }">{{ row.value ?? '-' }}</template>
        </el-table-column>
      </el-table>
      <div class="pagination">
        <el-pagination
          v-model:current-page="query.page"
          v-model:page-size="query.pageSize"
          :total="total"
          :page-sizes="[20, 50, 100]"
          layout="total, sizes, prev, pager, next"
          background
          @size-change="loadList"
          @current-change="loadList"
        />
      </div>
    </el-card>
  </div>
</template>

<script setup>
// 遥测时序:查询遥测指标数据,未来接 TDengine 时序数据库
// 契约查询参数为 deviceId/metric/start/end/limit,分页大小映射为 limit
import { onMounted, reactive, ref } from 'vue'
import { Search, Refresh } from '@element-plus/icons-vue'
import { queryTelemetry, getTelemetryMetrics } from '../api/telemetry'

const query = reactive({ page: 1, pageSize: 20, deviceId: '', metric: '', range: [] })
const list = ref([])
const total = ref(0)
const loading = ref(false)
const metricOptions = ref([])

async function loadMetrics() {
  try {
    const res = await getTelemetryMetrics()
    metricOptions.value = res?.list || []
  } catch (e) {
    // 接口留空时回退契约枚举值,便于表单演示
    metricOptions.value = ['pose', 'battery', 'temperature', 'signal']
  }
}

async function loadList() {
  loading.value = true
  try {
    const params = { limit: query.pageSize }
    if (query.deviceId) params.deviceId = query.deviceId
    if (query.metric) params.metric = query.metric
    if (query.range && query.range.length === 2) {
      params.start = query.range[0]
      params.end = query.range[1]
    }
    const res = await queryTelemetry(params)
    list.value = res?.list || []
    total.value = res?.total || 0
  } catch (e) {
    list.value = []
    total.value = 0
  } finally {
    loading.value = false
  }
}

function handleSearch() {
  query.page = 1
  loadList()
}

function handleReset() {
  query.deviceId = ''
  query.metric = ''
  query.range = []
  handleSearch()
}

onMounted(() => {
  loadMetrics()
  loadList()
})
</script>
