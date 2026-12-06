# 地铁隧道无人机器人智能巡检平台 · 数据中台(骨架)

> 基于《地铁隧道巡检平台-后端架构分析.md》搭建的本地数据中台框架:**所有业务接口留空,只做框架与页面**,供协作人员填充实现。

## 项目结构

```
metro-data-platform/
├── backend/    Spring Boot 4.2.0 后端骨架(JDK 25,自带 Maven Wrapper)
│   ├── pom.xml / mvnw / mvnw.cmd
│   └── src/main/java/com/metro/datacenter/
│       ├── controller/   11 个控制器、33 个留空接口(含中文 TODO 说明)
│       ├── common/       Result<T> 统一响应 / PageData<T> 分页 / 全局异常
│       └── config/       CORS(允许 5173 端口)
└── frontend/   Vue 3.5 + Vite 8 + Element Plus + ECharts 前端页面
    └── src/
        ├── api/           axios 封装与 10 个模块接口
        ├── layout/        侧边栏布局(若依风格)
        └── views/         10 个页面
```

## 快速启动

**后端(端口 8080,所有业务接口留空):**

```powershell
cd metro-data-platform\backend
.\mvnw.cmd spring-boot:run        # 首次自动下载 Maven 与依赖
```

**前端(端口 5173,已配置 /api 代理到 8080):**

```powershell
cd metro-data-platform\frontend
npm install                        # 首次
npm run dev                        # 打开 http://127.0.0.1:5173
```

## 页面与接口

| 模块 | 前端路由 | 后端控制器 | 未来接入 |
|---|---|---|---|
| 总览看板 | /dashboard | DashboardController | 统计聚合 |
| 数据源管理 | /data-source | DataSourceController | MQTT/GB28181/机器人/文件接入 |
| 遥测时序 | /telemetry | TelemetryController | TDengine |
| 媒体证据库 | /media | MediaController | MinIO 对象存储 |
| 缺陷库 | /defect | DefectController | AI 感知结果 + 人工复核闭环 |
| 历史事件流 | /event | EventController | Kafka/MQTT 多源融合事件 |
| 知识库 RAG | /knowledge | KnowledgeController | RAGFlow + Milvus |
| 状态存储 | /state | StateController | 智能体会话 checkpoint(Mem0) |
| 审计日志 | /audit | AuditLogController | 全链路审计 |
| 系统设置 | /settings | SettingsController | PG/TDengine/MinIO/Milvus/MQTT 连接配置 |

- 统一响应:`{ "code": 0, "message": "ok", "data": ... }`;分页 `data = { "list": [], "total": 0 }`
- 枚举接口(data-sources/types、telemetry/metrics、defects/types、events/types)已返回静态列表
- 数据模型参照分析文档 §3.4:device / inspection_task / task_waypoint / media_asset / defect / alarm·work_order·approval_record / agent_memory_event / audit_log / telemetry
