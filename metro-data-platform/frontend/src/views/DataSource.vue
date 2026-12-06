<template>
  <div class="page-container">
    <div class="page-header">
      <h3 class="page-title">数据源管理</h3>
      <p class="page-desc">数据源管理(接口留空,接入数据源适配层 MQTT/GB28181/机器人/文件后可用)</p>
    </div>

    <!-- 搜索表单:类型下拉 + 关键词 -->
    <el-card shadow="never" class="filter-card">
      <el-form inline class="filter-form">
        <el-form-item label="类型">
          <el-select v-model="query.type" placeholder="全部类型" clearable style="width: 160px">
            <el-option v-for="t in typeOptions" :key="t" :label="t" :value="t" />
          </el-select>
        </el-form-item>
        <el-form-item label="关键词">
          <el-input
            v-model="query.keyword"
            placeholder="名称/端点关键词"
            clearable
            style="width: 200px"
            @keyup.enter="handleSearch"
          />
        </el-form-item>
        <el-form-item>
          <el-button type="primary" :icon="Search" @click="handleSearch">查询</el-button>
          <el-button :icon="Refresh" @click="handleReset">重置</el-button>
          <el-button type="success" :icon="Plus" @click="openAdd">新增数据源</el-button>
        </el-form-item>
      </el-form>
    </el-card>

    <el-card shadow="never" class="table-card">
      <el-table v-loading="loading" :data="list" border stripe empty-text="暂无数据源(接口留空,接入后显示)">
        <el-table-column prop="name" label="名称" min-width="140" />
        <el-table-column prop="type" label="类型" width="110">
          <template #default="{ row }">
            <el-tag size="small">{{ row.type || '-' }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="endpoint" label="端点" min-width="200" show-overflow-tooltip />
        <el-table-column label="状态" width="100">
          <template #default="{ row }">
            <el-switch :model-value="!!row.enabled" @change="(val) => handleToggle(row, val)" />
          </template>
        </el-table-column>
        <el-table-column prop="updatedAt" label="更新时间" width="170">
          <template #default="{ row }">{{ row.updatedAt || '-' }}</template>
        </el-table-column>
        <el-table-column label="操作" width="150" fixed="right">
          <template #default="{ row }">
            <el-button link type="primary" @click="openEdit(row)">编辑</el-button>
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

    <!-- 新增/编辑弹窗(占位:调用接口后提示"接口留空,待实现") -->
    <el-dialog
      v-model="dialogVisible"
      :title="dialogMode === 'add' ? '新增数据源' : '编辑数据源'"
      width="480px"
    >
      <el-form ref="formRef" :model="form" :rules="rules" label-width="70px">
        <el-form-item label="名称" prop="name">
          <el-input v-model="form.name" placeholder="数据源名称" />
        </el-form-item>
        <el-form-item label="类型" prop="type">
          <el-select v-model="form.type" placeholder="选择类型" style="width: 100%">
            <el-option v-for="t in typeOptions" :key="t" :label="t" :value="t" />
          </el-select>
        </el-form-item>
        <el-form-item label="端点" prop="endpoint">
          <el-input v-model="form.endpoint" placeholder="如 mqtt://127.0.0.1:1883" />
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
// 数据源管理:查询/启停/编辑/删除/新增均为占位操作,
// 统一调用后端契约接口后提示"接口留空,待实现",未来接数据源适配层
import { onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Search, Refresh, Plus } from '@element-plus/icons-vue'
import {
  listDataSources,
  createDataSource,
  updateDataSource,
  deleteDataSource,
  toggleDataSource,
  getDataSourceTypes
} from '../api/dataSource'

const query = reactive({ page: 1, pageSize: 10, type: '', keyword: '' })
const list = ref([])
const total = ref(0)
const loading = ref(false)
const typeOptions = ref([])

const dialogVisible = ref(false)
const dialogMode = ref('add')
const submitting = ref(false)
const formRef = ref(null)
const form = reactive({ id: null, name: '', type: '', endpoint: '' })
const rules = {
  name: [{ required: true, message: '请输入名称', trigger: 'blur' }],
  type: [{ required: true, message: '请选择类型', trigger: 'change' }],
  endpoint: [{ required: true, message: '请输入端点', trigger: 'blur' }]
}

async function loadTypes() {
  try {
    const res = await getDataSourceTypes()
    typeOptions.value = res?.list || []
  } catch (e) {
    // 接口留空时回退契约枚举值,便于表单演示
    typeOptions.value = ['mqtt', 'gb28181', 'robot', 'file']
  }
}

async function loadList() {
  loading.value = true
  try {
    const params = { page: query.page, pageSize: query.pageSize }
    if (query.type) params.type = query.type
    if (query.keyword) params.keyword = query.keyword
    const res = await listDataSources(params)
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
  query.keyword = ''
  handleSearch()
}

function openAdd() {
  dialogMode.value = 'add'
  Object.assign(form, { id: null, name: '', type: '', endpoint: '' })
  dialogVisible.value = true
}

function openEdit(row) {
  dialogMode.value = 'edit'
  Object.assign(form, { id: row.id, name: row.name || '', type: row.type || '', endpoint: row.endpoint || '' })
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
    if (dialogMode.value === 'add') {
      await createDataSource({ name: form.name, type: form.type, endpoint: form.endpoint })
    } else {
      await updateDataSource(form.id, { name: form.name, type: form.type, endpoint: form.endpoint })
    }
    ElMessage.info('接口留空,待实现')
    dialogVisible.value = false
    loadList()
  } catch (e) {
    // 请求失败时拦截器已提示
  } finally {
    submitting.value = false
  }
}

async function handleToggle(row, val) {
  try {
    await toggleDataSource(row.id, val)
    ElMessage.info('接口留空,待实现')
  } catch (e) {
    // 请求失败时拦截器已提示,保持原状态
  }
  loadList()
}

async function handleDelete(row) {
  try {
    await ElMessageBox.confirm(`确认删除数据源「${row.name}」吗?(占位操作,不会真实删除)`, '提示', {
      type: 'warning'
    })
  } catch (e) {
    return
  }
  try {
    await deleteDataSource(row.id)
    ElMessage.info('接口留空,待实现')
    loadList()
  } catch (e) {
    // 请求失败时拦截器已提示
  }
}

onMounted(() => {
  loadTypes()
  loadList()
})
</script>
