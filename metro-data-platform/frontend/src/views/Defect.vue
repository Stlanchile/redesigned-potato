<template>
  <div class="page-container">
    <div class="page-header">
      <h3 class="page-title">缺陷库</h3>
      <p class="page-desc">缺陷库管理(接口留空,接入视觉检测模型输出与人工复核流后可用)</p>
    </div>

    <!-- 筛选表单:类型 / 状态(取静态枚举接口) / 最低置信度 / 任务ID -->
    <el-card shadow="never" class="filter-card">
      <el-form inline class="filter-form">
        <el-form-item label="类型">
          <el-select v-model="query.type" placeholder="全部类型" clearable style="width: 160px">
            <el-option v-for="t in typeOptions" :key="t" :label="t" :value="t" />
          </el-select>
        </el-form-item>
        <el-form-item label="状态">
          <el-select v-model="query.status" placeholder="全部状态" clearable style="width: 160px">
            <el-option v-for="s in statusOptions" :key="s" :label="s" :value="s" />
          </el-select>
        </el-form-item>
        <el-form-item label="最低置信度">
          <el-input-number
            v-model="query.confidenceMin"
            :min="0"
            :max="1"
            :step="0.01"
            :precision="2"
            placeholder="0.00"
            style="width: 140px"
          />
        </el-form-item>
        <el-form-item label="任务ID">
          <el-input
            v-model="query.taskId"
            placeholder="任务ID"
            clearable
            style="width: 160px"
            @keyup.enter="handleSearch"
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
        empty-text="暂无缺陷记录(接口留空,接入视觉检测模型后显示)"
      >
        <el-table-column prop="type" label="类型" width="120">
          <template #default="{ row }">
            <el-tag size="small">{{ row.type || '-' }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="severity" label="严重度" width="100">
          <template #default="{ row }">
            <el-tag v-if="row.severity" size="small" :type="severityMap[row.severity] || 'info'">
              {{ row.severity }}
            </el-tag>
            <span v-else>-</span>
          </template>
        </el-table-column>
        <el-table-column prop="confidence" label="置信度" width="100">
          <template #default="{ row }">{{ row.confidence ?? '-' }}</template>
        </el-table-column>
        <el-table-column prop="modelVersion" label="模型版本" width="120">
          <template #default="{ row }">{{ row.modelVersion || '-' }}</template>
        </el-table-column>
        <el-table-column prop="status" label="状态" width="110">
          <template #default="{ row }">
            <el-tag v-if="row.status" size="small" :type="row.status === 'reviewed' ? 'success' : 'warning'">
              {{ row.status }}
            </el-tag>
            <span v-else>-</span>
          </template>
        </el-table-column>
        <el-table-column prop="location" label="位置" min-width="140" show-overflow-tooltip>
          <template #default="{ row }">{{ row.location || '-' }}</template>
        </el-table-column>
        <el-table-column prop="createdAt" label="时间" width="170">
          <template #default="{ row }">{{ row.createdAt || '-' }}</template>
        </el-table-column>
        <el-table-column label="操作" width="90" fixed="right">
          <template #default="{ row }">
            <el-button link type="primary" @click="openReview(row)">复核</el-button>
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

    <!-- 复核弹窗:结论(确认/误报) + 备注,调 PATCH /api/v1/defects/{id}/review,提交后提示"接口留空,待实现" -->
    <el-dialog v-model="dialogVisible" title="缺陷复核" width="480px">
      <el-form ref="formRef" :model="form" :rules="rules" label-width="70px">
        <el-form-item label="结论" prop="verdict">
          <el-radio-group v-model="form.verdict">
            <el-radio value="confirmed">确认</el-radio>
            <el-radio value="false_positive">误报</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="备注" prop="remark">
          <el-input v-model="form.remark" type="textarea" :rows="4" placeholder="复核备注(可选)" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="submitting" @click="handleSubmit">提交复核</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
// 缺陷库:未来接视觉检测模型输出与人工复核工作流
// 类型/状态下拉取静态枚举接口 /api/v1/defects/types 与 /api/v1/defects/statuses
import { onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { Search, Refresh } from '@element-plus/icons-vue'
import { listDefects, reviewDefect, getDefectTypes, getDefectStatuses } from '../api/defect'

const severityMap = { critical: 'danger', major: 'warning', minor: 'info' }

const query = reactive({
  page: 1,
  pageSize: 10,
  type: '',
  status: '',
  confidenceMin: null,
  taskId: ''
})
const list = ref([])
const total = ref(0)
const loading = ref(false)
const typeOptions = ref([])
const statusOptions = ref([])

const dialogVisible = ref(false)
const submitting = ref(false)
const formRef = ref(null)
const form = reactive({ id: null, verdict: 'confirmed', remark: '' })
const rules = {
  verdict: [{ required: true, message: '请选择复核结论', trigger: 'change' }]
}

async function loadEnums() {
  try {
    const res = await getDefectTypes()
    typeOptions.value = res?.list || []
  } catch (e) {
    typeOptions.value = []
  }
  try {
    const res = await getDefectStatuses()
    statusOptions.value = res?.list || []
  } catch (e) {
    statusOptions.value = []
  }
}

async function loadList() {
  loading.value = true
  try {
    const params = { page: query.page, pageSize: query.pageSize }
    if (query.type) params.type = query.type
    if (query.status) params.status = query.status
    if (query.confidenceMin !== null && query.confidenceMin !== undefined) params.confidenceMin = query.confidenceMin
    if (query.taskId) params.taskId = query.taskId
    const res = await listDefects(params)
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
  query.status = ''
  query.confidenceMin = null
  query.taskId = ''
  handleSearch()
}

function openReview(row) {
  Object.assign(form, { id: row.id, verdict: 'confirmed', remark: '' })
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
    await reviewDefect(form.id, { verdict: form.verdict, remark: form.remark })
    ElMessage.info('接口留空,待实现')
    dialogVisible.value = false
    loadList()
  } catch (e) {
    // 请求失败时拦截器已提示
  } finally {
    submitting.value = false
  }
}

onMounted(() => {
  loadEnums()
  loadList()
})
</script>
