<template>
  <div class="page-container">
    <div class="page-header">
      <h3 class="page-title">审计日志</h3>
      <p class="page-desc">操作审计记录(接口留空,接入审计服务后可用)</p>
    </div>

    <!-- 筛选表单:操作人 / 动作 / 时间范围 -->
    <el-card shadow="never" class="filter-card">
      <el-form inline class="filter-form">
        <el-form-item label="操作人">
          <el-input
            v-model="query.operator"
            placeholder="操作人"
            clearable
            style="width: 160px"
            @keyup.enter="handleSearch"
          />
        </el-form-item>
        <el-form-item label="动作">
          <el-input
            v-model="query.action"
            placeholder="动作"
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
        empty-text="暂无审计记录(接口留空,接入审计服务后显示)"
      >
        <el-table-column prop="time" label="时间" width="180">
          <template #default="{ row }">{{ row.time || '-' }}</template>
        </el-table-column>
        <el-table-column prop="operator" label="操作人" width="140">
          <template #default="{ row }">{{ row.operator || '-' }}</template>
        </el-table-column>
        <el-table-column prop="action" label="动作" width="160">
          <template #default="{ row }">
            <el-tag size="small">{{ row.action || '-' }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="detail" label="详情" min-width="300" show-overflow-tooltip>
          <template #default="{ row }">{{ row.detail || '-' }}</template>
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
// 审计日志:未来接审计服务(PostgreSQL 审计表)
import { onMounted, reactive, ref } from 'vue'
import { Search, Refresh } from '@element-plus/icons-vue'
import { listAuditLogs } from '../api/audit'

const query = reactive({ page: 1, pageSize: 10, operator: '', action: '', range: [] })
const list = ref([])
const total = ref(0)
const loading = ref(false)

async function loadList() {
  loading.value = true
  try {
    const params = { page: query.page, pageSize: query.pageSize }
    if (query.operator) params.operator = query.operator
    if (query.action) params.action = query.action
    if (query.range && query.range.length === 2) {
      params.start = query.range[0]
      params.end = query.range[1]
    }
    const res = await listAuditLogs(params)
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
  query.operator = ''
  query.action = ''
  query.range = []
  handleSearch()
}

onMounted(loadList)
</script>
