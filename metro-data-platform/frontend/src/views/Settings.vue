<template>
  <div class="page-container">
    <div class="page-header">
      <h3 class="page-title">系统设置</h3>
      <p class="page-desc">基础组件连接配置(接口留空,接入配置服务后可用)</p>
    </div>

    <el-form label-width="90px">
      <!-- 分组表单:PostgreSQL / TDengine / MinIO / Milvus / MQTT,默认空 -->
      <el-card v-for="group in groups" :key="group.key" shadow="never" class="section-card">
        <template #header><span>{{ group.title }}</span></template>
        <el-row :gutter="16">
          <el-col :span="8" v-for="field in group.fields" :key="field.key">
            <el-form-item :label="field.label">
              <el-input
                v-model="form[group.key][field.key]"
                :type="field.type === 'password' ? 'password' : 'text'"
                :show-password="field.type === 'password'"
                :placeholder="field.placeholder || ''"
                clearable
              />
            </el-form-item>
          </el-col>
        </el-row>
      </el-card>

      <div class="settings-actions">
        <el-button :icon="Refresh" @click="loadSettings">重新加载</el-button>
        <el-button type="primary" :icon="Check" :loading="saving" @click="handleSave">保存配置</el-button>
      </div>
    </el-form>
  </div>
</template>

<script setup>
// 系统设置:加载 GET /api/v1/settings,保存 PUT /api/v1/settings(提示"接口留空")
// 未来接配置服务:PostgreSQL/TDengine/MinIO/Milvus/MQTT 连接信息加密落库
import { onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { Refresh, Check } from '@element-plus/icons-vue'
import { getSettings, updateSettings } from '../api/settings'

const groups = [
  {
    key: 'postgres',
    title: 'PostgreSQL',
    fields: [
      { key: 'host', label: '主机地址', placeholder: '127.0.0.1' },
      { key: 'port', label: '端口', placeholder: '5432' },
      { key: 'user', label: '用户名', placeholder: 'postgres' },
      { key: 'password', label: '密码', type: 'password' },
      { key: 'database', label: '数据库', placeholder: 'metro_platform' }
    ]
  },
  {
    key: 'tdengine',
    title: 'TDengine',
    fields: [
      { key: 'host', label: '主机地址', placeholder: '127.0.0.1' },
      { key: 'port', label: '端口', placeholder: '6041' },
      { key: 'user', label: '用户名', placeholder: 'root' },
      { key: 'password', label: '密码', type: 'password' },
      { key: 'database', label: '数据库', placeholder: 'metro_telemetry' }
    ]
  },
  {
    key: 'minio',
    title: 'MinIO',
    fields: [
      { key: 'host', label: '主机地址', placeholder: '127.0.0.1' },
      { key: 'port', label: '端口', placeholder: '9000' },
      { key: 'accessKey', label: 'AccessKey' },
      { key: 'secretKey', label: 'SecretKey', type: 'password' },
      { key: 'bucket', label: '默认桶', placeholder: 'metro-media' }
    ]
  },
  {
    key: 'milvus',
    title: 'Milvus',
    fields: [
      { key: 'host', label: '主机地址', placeholder: '127.0.0.1' },
      { key: 'port', label: '端口', placeholder: '19530' },
      { key: 'token', label: 'Token', type: 'password' },
      { key: 'collection', label: '集合名', placeholder: 'metro_knowledge' }
    ]
  },
  {
    key: 'mqtt',
    title: 'MQTT',
    fields: [
      { key: 'host', label: '主机地址', placeholder: '127.0.0.1' },
      { key: 'port', label: '端口', placeholder: '1883' },
      { key: 'username', label: '用户名' },
      { key: 'password', label: '密码', type: 'password' },
      { key: 'topic', label: '订阅主题', placeholder: 'metro/+/telemetry' }
    ]
  }
]

// 表单默认空,由 groups 定义生成各分组字段
const form = reactive({})
groups.forEach((g) => {
  form[g.key] = {}
  g.fields.forEach((f) => {
    form[g.key][f.key] = ''
  })
})

const saving = ref(false)

async function loadSettings() {
  try {
    const data = await getSettings()
    if (data && typeof data === 'object') {
      groups.forEach((g) => {
        const section = data[g.key]
        if (section && typeof section === 'object') {
          g.fields.forEach((f) => {
            if (section[f.key] !== undefined) form[g.key][f.key] = section[f.key]
          })
        }
      })
    }
  } catch (e) {
    // 接口留空:保持默认空表单
  }
}

async function handleSave() {
  saving.value = true
  try {
    await updateSettings(JSON.parse(JSON.stringify(form)))
    ElMessage.info('接口留空,待实现')
  } catch (e) {
    // 请求失败时拦截器已提示
  } finally {
    saving.value = false
  }
}

onMounted(loadSettings)
</script>

<style scoped>
.settings-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding-bottom: 16px;
}
</style>
