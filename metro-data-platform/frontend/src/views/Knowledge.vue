<template>
  <div class="page-container">
    <div class="page-header">
      <h3 class="page-title">知识库 RAG</h3>
      <p class="page-desc">知识库检索增强生成(接口留空,接入 RAGFlow 文档解析与 Milvus 向量检索后可用)</p>
    </div>

    <!-- 文档统计三卡片:调 /api/v1/knowledge/stats -->
    <el-row :gutter="16" class="stat-row">
      <el-col :span="8" v-for="c in statCards" :key="c.key">
        <el-card shadow="never">
          <div class="stat-inline">
            <span class="stat-label">{{ c.label }}</span>
            <span class="stat-value">{{ c.value }}</span>
          </div>
        </el-card>
      </el-col>
    </el-row>

    <!-- 上半:文档表格 + 新增弹窗 -->
    <el-card shadow="never" class="section-card">
      <template #header>
        <div class="card-header">
          <span>文档列表</span>
          <div>
            <el-input
              v-model="query.keyword"
              placeholder="文档关键词"
              clearable
              style="width: 200px"
              @keyup.enter="handleSearch"
            />
            <el-button type="primary" :icon="Search" @click="handleSearch">查询</el-button>
            <el-button type="success" :icon="Plus" @click="openAdd">新增文档</el-button>
          </div>
        </div>
      </template>
      <el-table
        v-loading="loading"
        :data="list"
        border
        stripe
        empty-text="暂无文档(接口留空,接入 RAGFlow 后显示)"
      >
        <el-table-column prop="name" label="名称" min-width="160">
          <template #default="{ row }">{{ row.name || '-' }}</template>
        </el-table-column>
        <el-table-column prop="source" label="来源" width="120">
          <template #default="{ row }">{{ row.source || '-' }}</template>
        </el-table-column>
        <el-table-column prop="chunkCount" label="切片数" width="90">
          <template #default="{ row }">{{ row.chunkCount ?? 0 }}</template>
        </el-table-column>
        <el-table-column prop="vectorCount" label="向量数" width="90">
          <template #default="{ row }">{{ row.vectorCount ?? 0 }}</template>
        </el-table-column>
        <el-table-column prop="status" label="状态" width="100">
          <template #default="{ row }">
            <el-tag v-if="row.status" size="small" :type="row.status === 'ready' ? 'success' : 'info'">
              {{ row.status }}
            </el-tag>
            <span v-else>-</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="100" fixed="right">
          <template #default="{ row }">
            <el-button link type="danger" @click="handleDelete(row)">删除</el-button>
          </template>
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

    <!-- 下半:检索测试面板,调 POST /api/v1/knowledge/search,当前显示空结果 -->
    <el-card shadow="never" class="section-card">
      <template #header><span>检索测试面板</span></template>
      <div class="search-panel">
        <el-input
          v-model="searchQuery"
          placeholder="输入检索问题"
          clearable
          style="flex: 1"
          @keyup.enter="handleSearchTest"
        />
        <el-input-number v-model="topK" :min="1" :max="20" style="width: 140px" />
        <el-button type="primary" :icon="Search" :loading="searching" @click="handleSearchTest">检索</el-button>
      </div>
      <div class="search-result">
        <el-empty
          v-if="!searching && searchResults.length === 0"
          description="无结果(接口留空,接入 RAGFlow/Milvus 后返回检索片段)"
          :image-size="80"
        />
        <div v-else-if="searchResults.length" class="result-list">
          <div v-for="(item, i) in searchResults" :key="i" class="result-item">
            <div class="result-head">
              <span class="result-index">#{{ i + 1 }}</span>
              <span v-if="item.score !== undefined" class="result-score">相似度 {{ item.score }}</span>
            </div>
            <div class="result-text">{{ item.text ?? item.content ?? '-' }}</div>
          </div>
        </div>
      </div>
    </el-card>

    <!-- 新增文档弹窗(占位:调用接口后提示"接口留空,待实现") -->
    <el-dialog v-model="dialogVisible" title="新增文档" width="520px">
      <el-form ref="formRef" :model="form" :rules="rules" label-width="70px">
        <el-form-item label="名称" prop="name">
          <el-input v-model="form.name" placeholder="文档名称" />
        </el-form-item>
        <el-form-item label="来源" prop="source">
          <el-input v-model="form.source" placeholder="如 巡检手册、运维规程" />
        </el-form-item>
        <el-form-item label="内容" prop="content">
          <el-input v-model="form.content" type="textarea" :rows="5" placeholder="文档正文内容" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="submitting" @click="handleSubmit">确定</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
// 知识库 RAG:未来接 RAGFlow 文档解析 + Milvus 向量检索
// 文档统计调 /api/v1/knowledge/stats,检索测试调 /api/v1/knowledge/search(当前均为占位)
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Search, Plus } from '@element-plus/icons-vue'
import {
  listKnowledgeDocuments,
  createKnowledgeDocument,
  deleteKnowledgeDocument,
  getKnowledgeStats,
  searchKnowledge
} from '../api/knowledge'

const stats = reactive({ docCount: 0, chunkCount: 0, vectorCount: 0 })

const statCards = computed(() => [
  { key: 'doc', label: '文档数', value: stats.docCount },
  { key: 'chunk', label: '切片数', value: stats.chunkCount },
  { key: 'vector', label: '向量数', value: stats.vectorCount }
])

const query = reactive({ page: 1, pageSize: 10, keyword: '' })
const list = ref([])
const total = ref(0)
const loading = ref(false)

const dialogVisible = ref(false)
const submitting = ref(false)
const formRef = ref(null)
const form = reactive({ name: '', source: '', content: '' })
const rules = {
  name: [{ required: true, message: '请输入文档名称', trigger: 'blur' }],
  source: [{ required: true, message: '请输入来源', trigger: 'blur' }],
  content: [{ required: true, message: '请输入文档内容', trigger: 'blur' }]
}

const searchQuery = ref('')
const topK = ref(3)
const searching = ref(false)
const searchResults = ref([])

async function loadStats() {
  try {
    const data = await getKnowledgeStats()
    if (data && typeof data === 'object') Object.assign(stats, data)
  } catch (e) {
    // 接口留空:保持 0 占位
  }
}

async function loadList() {
  loading.value = true
  try {
    const params = { page: query.page, pageSize: query.pageSize }
    if (query.keyword) params.keyword = query.keyword
    const res = await listKnowledgeDocuments(params)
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

function openAdd() {
  Object.assign(form, { name: '', source: '', content: '' })
  dialogVisible.value = true
}

async function handleSubmit() {
  try {
    await formRef.value.validate()
  } catch (e) {
    return
  }
  submitting.value = true
  try {
    await createKnowledgeDocument({ name: form.name, source: form.source, content: form.content })
    ElMessage.info('接口留空,待实现')
    dialogVisible.value = false
    loadList()
  } catch (e) {
    // 请求失败时拦截器已提示
  } finally {
    submitting.value = false
  }
}

async function handleDelete(row) {
  try {
    await ElMessageBox.confirm(`确认删除文档「${row.name}」吗?(占位操作,不会真实删除)`, '提示', {
      type: 'warning'
    })
  } catch (e) {
    return
  }
  try {
    await deleteKnowledgeDocument(row.id)
    ElMessage.info('接口留空,待实现')
    loadList()
  } catch (e) {
    // 请求失败时拦截器已提示
  }
}

async function handleSearchTest() {
  if (!searchQuery.value.trim()) {
    ElMessage.warning('请输入检索问题')
    return
  }
  searching.value = true
  try {
    const res = await searchKnowledge({ query: searchQuery.value, topK: topK.value })
    searchResults.value = res?.list || res?.results || []
  } catch (e) {
    searchResults.value = []
  } finally {
    searching.value = false
  }
}

onMounted(() => {
  loadStats()
  loadList()
})
</script>

<style scoped>
.stat-row {
  margin-bottom: 16px;
}

.stat-inline {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.stat-label {
  font-size: 13px;
  color: #909399;
}

.stat-value {
  font-size: 24px;
  font-weight: 600;
  color: #303133;
}

.search-panel {
  display: flex;
  gap: 8px;
  align-items: center;
}

.search-result {
  margin-top: 16px;
}

.result-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.result-item {
  border: 1px solid #ebeef5;
  border-radius: 6px;
  padding: 10px 12px;
}

.result-head {
  display: flex;
  justify-content: space-between;
  margin-bottom: 6px;
}

.result-index {
  font-weight: 600;
  color: #409eff;
}

.result-score {
  font-size: 12px;
  color: #909399;
}

.result-text {
  font-size: 13px;
  color: #606266;
  line-height: 1.6;
}
</style>
