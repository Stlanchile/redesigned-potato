<template>
  <div class="page-container">
    <div class="page-header">
      <h3 class="page-title">状态存储</h3>
      <p class="page-desc">智能体会话状态(接口留空,接入后端状态服务后可用)</p>
    </div>

    <!-- 筛选表单:智能体类型 / 状态 -->
    <el-card shadow="never" class="filter-card">
      <el-form inline class="filter-form">
        <el-form-item label="智能体类型">
          <el-input
            v-model="query.agentType"
            placeholder="智能体类型"
            clearable
            style="width: 180px"
            @keyup.enter="handleSearch"
          />
        </el-form-item>
        <el-form-item label="状态">
          <!-- 静态枚举占位:契约未提供状态枚举接口,可后续接状态服务 -->
          <el-select v-model="query.status" placeholder="全部状态" clearable style="width: 160px">
            <el-option label="active" value="active" />
            <el-option label="idle" value="idle" />
            <el-option label="finished" value="finished" />
          </el-select>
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
        empty-text="暂无会话状态(接口留空,接入状态服务后显示)"
      >
        <el-table-column prop="sessionId" label="会话ID" min-width="200" show-overflow-tooltip>
          <template #default="{ row }">{{ row.sessionId || '-' }}</template>
        </el-table-column>
        <el-table-column prop="agentType" label="智能体" width="140">
          <template #default="{ row }">
            <el-tag size="small">{{ row.agentType || '-' }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="taskId" label="任务ID" width="160">
          <template #default="{ row }">{{ row.taskId || '-' }}</template>
        </el-table-column>
        <el-table-column prop="status" label="状态" width="120">
          <template #default="{ row }">
            <el-tag v-if="row.status" size="small" :type="row.status === 'active' ? 'success' : 'info'">
              {{ row.status }}
            </el-tag>
            <span v-else>-</span>
          </template>
        </el-table-column>
        <el-table-column prop="updatedAt" label="更新时间" width="170">
          <template #default="{ row }">{{ row.updatedAt || '-' }}</template>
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
// 状态存储:智能体会话状态列表,未来接后端状态服务(会话/检查点)
import { onMounted, reactive, ref } from 'vue'
import { Search, Refresh } from '@element-plus/icons-vue'
import { listStateSessions } from '../api/state'

const query = reactive({ page: 1, pageSize: 10, agentType: '', status: '' })
const list = ref([])
const total = ref(0)
const loading = ref(false)

async function loadList() {
  loading.value = true
  try {
    const params = { page: query.page, pageSize: query.pageSize }
    if (query.agentType) params.agentType = query.agentType
    if (query.status) params.status = query.status
    const res = await listStateSessions(params)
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
  query.agentType = ''
  query.status = ''
  handleSearch()
}

onMounted(loadList)
</script>
