<template>
  <div class="page-container">
    <div class="page-header">
      <h3 class="page-title">媒体证据库</h3>
      <p class="page-desc">媒体证据库(接口留空,接入 MinIO 后可用)</p>
    </div>

    <!-- 筛选表单:任务ID / 点位ID / 类型 / 最低质量分 -->
    <el-card shadow="never" class="filter-card">
      <el-form inline class="filter-form">
        <el-form-item label="任务ID">
          <el-input
            v-model="query.taskId"
            placeholder="任务ID"
            clearable
            style="width: 160px"
            @keyup.enter="handleSearch"
          />
        </el-form-item>
        <el-form-item label="点位ID">
          <el-input
            v-model="query.waypointId"
            placeholder="点位ID"
            clearable
            style="width: 160px"
            @keyup.enter="handleSearch"
          />
        </el-form-item>
        <el-form-item label="类型">
          <!-- 静态枚举占位:契约未提供媒体类型枚举接口,可后续扩展 -->
          <el-select v-model="query.type" placeholder="全部类型" clearable style="width: 140px">
            <el-option label="image" value="image" />
            <el-option label="video" value="video" />
            <el-option label="audio" value="audio" />
          </el-select>
        </el-form-item>
        <el-form-item label="最低质量分">
          <el-input-number
            v-model="query.qualityMin"
            :min="0"
            :max="1"
            :step="0.01"
            :precision="2"
            placeholder="0.00"
            style="width: 140px"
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
        empty-text="暂无媒体证据(接口留空,接入 MinIO 后显示)"
      >
        <el-table-column label="缩略图" width="90">
          <template #default="{ row }">
            <el-image
              v-if="row.thumbnailUrl"
              :src="row.thumbnailUrl"
              fit="cover"
              class="thumb"
              :preview-src-list="[row.thumbnailUrl]"
            />
            <div v-else class="thumb-placeholder">
              <el-icon><Picture /></el-icon>
            </div>
          </template>
        </el-table-column>
        <el-table-column prop="type" label="类型" width="100">
          <template #default="{ row }">
            <el-tag size="small">{{ row.type || '-' }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="taskId" label="任务" width="140">
          <template #default="{ row }">{{ row.taskId || '-' }}</template>
        </el-table-column>
        <el-table-column prop="waypointId" label="点位" width="140">
          <template #default="{ row }">{{ row.waypointId || '-' }}</template>
        </el-table-column>
        <el-table-column prop="hash" label="哈希" min-width="220" show-overflow-tooltip>
          <template #default="{ row }">{{ row.hash || '-' }}</template>
        </el-table-column>
        <el-table-column prop="qualityScore" label="质量分" width="100">
          <template #default="{ row }">{{ row.qualityScore ?? '-' }}</template>
        </el-table-column>
        <el-table-column prop="createdAt" label="时间" width="170">
          <template #default="{ row }">{{ row.createdAt || '-' }}</template>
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
// 媒体证据库:文件实体未来存 MinIO,元数据存 PostgreSQL;当前接口留空
import { onMounted, reactive, ref } from 'vue'
import { Search, Refresh, Picture } from '@element-plus/icons-vue'
import { listMedia } from '../api/media'

const query = reactive({
  page: 1,
  pageSize: 10,
  taskId: '',
  waypointId: '',
  type: '',
  qualityMin: null
})
const list = ref([])
const total = ref(0)
const loading = ref(false)

async function loadList() {
  loading.value = true
  try {
    const params = { page: query.page, pageSize: query.pageSize }
    if (query.taskId) params.taskId = query.taskId
    if (query.waypointId) params.waypointId = query.waypointId
    if (query.type) params.type = query.type
    if (query.qualityMin !== null && query.qualityMin !== undefined) params.qualityMin = query.qualityMin
    const res = await listMedia(params)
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
  query.taskId = ''
  query.waypointId = ''
  query.type = ''
  query.qualityMin = null
  handleSearch()
}

onMounted(loadList)
</script>

<style scoped>
.thumb {
  width: 56px;
  height: 42px;
  border-radius: 4px;
}

.thumb-placeholder {
  width: 56px;
  height: 42px;
  display: flex;
  align-items: center;
  justify-content: center;
  background-color: #f5f7fa;
  color: #c0c4cc;
  border-radius: 4px;
}
</style>
