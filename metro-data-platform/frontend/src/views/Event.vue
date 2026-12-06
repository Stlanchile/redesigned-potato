<template>
  <div class="page-container">
    <div class="page-header">
      <h3 class="page-title">历史事件流</h3>
      <p class="page-desc">历史事件流(接口留空,接入 MQTT/Kafka 事件流后可用)</p>
    </div>

    <!-- 筛选表单:类型 / 来源 / 时间范围 -->
    <el-card shadow="never" class="filter-card">
      <el-form inline class="filter-form">
        <el-form-item label="类型">
          <el-select v-model="query.type" placeholder="全部类型" clearable style="width: 160px">
            <el-option v-for="t in typeOptions" :key="t" :label="t" :value="t" />
          </el-select>
        </el-form-item>
        <el-form-item label="来源">
          <el-input
            v-model="query.source"
            placeholder="事件来源"
            clearable
            style="width: 160px"
            @keyup.enter="handleSearch"
          />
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
        empty-text="暂无事件记录(接口留空,接入事件流后显示)"
      >
        <el-table-column prop="time" label="时间" width="180">
          <template #default="{ row }">{{ row.time || '-' }}</template>
        </el-table-column>
        <el-table-column prop="type" label="类型" width="140">
          <template #default="{ row }">
            <el-tag size="small">{{ row.type || '-' }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="source" label="来源" width="140">
          <template #default="{ row }">{{ row.source || '-' }}</template>
        </el-table-column>
        <el-table-column prop="summary" label="摘要" min-width="300" show-overflow-tooltip>
          <template #default="{ row }">{{ row.summary || '-' }}</template>
        </el-table-column>
      </el-table>
      <div class="pagination">
        <el-pagination
          v-model:current-page="query.page"
          v-model:page-size="query.pageSize"
          :total="total"
          :page-sizes="[10, 20, 50]"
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
// 历史事件流:未来接 MQTT/Kafka 事件流落库
// 类型下拉取 /api/v1/events/types 静态枚举接口
import { onMounted, reactive, ref } from 'vue'
import { Search, Refresh } from '@element-plus/icons-vue'
import { listEvents, getEventTypes } from '../api/event'

const query = reactive({ page: 1, pageSize: 10, type: '', source: '', range: [] })
const list = ref([])
const total = ref(0)
const loading = ref(false)
const typeOptions = ref([])

async function loadTypes() {
  try {
    const res = await getEventTypes()
    typeOptions.value = res?.list || []
  } catch (e) {
    typeOptions.value = []
  }
}

async function loadList() {
  loading.value = true
  try {
    const params = { page: query.page, pageSize: query.pageSize }
    if (query.type) params.type = query.type
    if (query.source) params.source = query.source
    if (query.range && query.range.length === 2) {
      params.start = query.range[0]
      params.end = query.range[1]
    }
    const res = await listEvents(params)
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
  query.type = ''
  query.source = ''
  query.range = []
  handleSearch()
}

onMounted(() => {
  loadTypes()
  loadList()
})
</script>
