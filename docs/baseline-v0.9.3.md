# V0.9.3 隔离验证

只在包含完整 Git 历史的新克隆中运行。不要复制本地环境文件、密钥、运行数据或构建产物。使用空白环境，保留工具路径并将 HOME 指向临时目录。默认关闭机器人、传感器、外部上传和历史传输。演练仅使用合成数据、注入模型和回环服务。

## 依赖与复现

Linux x86_64、CPython 3.11 使用下列锁定文件。它与通用版本清单 requirements-swarm.txt 对应，限定已核验的 PyPI wheel 和 SHA-256。直接依赖包括 langgraph、langgraph-checkpoint、langgraph-checkpoint-sqlite、langsmith、pypdf 和 python-dotenv。其他平台需要单独核对构建产物。升级时同步两份清单并按 [pip 安全安装指南](https://pip.pypa.io/en/stable/topics/secure-installs/) 重新校验。

使用 Node 26.2.0、npm 12.0.1、Xvfb、unzip 和 curl。脚本核对 Electron 45.7.0 官方 Linux x64 压缩包的 SHA-256。可设置 ELECTRON_ARCHIVE 指向本地压缩包，未设置时下载官方发行包。保留 Electron 沙箱。

```bash
python3.11 -m venv .venv
source .venv/bin/activate
python -m pip install --require-hashes -r requirements-swarm-linux-cp311.txt
python -m pip check
python -m roadwatch_config check
python -m unittest discover -s tests -v
python -m roadwatch_evaluation run
python -m roadwatch_evaluation run --suite knowledge
python -m roadwatch_evaluation run --suite missions
PYTHONPATH=. python tests/spatial_recovery.py
node --test tests/*.mjs
scripts/test-electron.sh offline
npm --prefix frontend ci --no-audit
npm --prefix frontend run build
scripts/test-electron.sh
```

## 升级检查

- 使用 Bearer 认证时，配置的令牌至少需要 24 个字符。即使关闭 Live，旧版写接口也会校验令牌。无令牌演示仅供隔离环境使用。操作席仍为共享身份，普通看板仍允许读取，上线前须单独评估访问控制。
- 两类历史查询仅在允许传输运行历史且模型地址与可信端点匹配时传出摘要。历史问题原文留在本地。旧检查点使用本地 FTS5，构建向量索引及外发资料仍须单独授权。
- 按[知识迁移说明](knowledge-v0.9.2.md)在副本上运行 migrate --dry-run。若 unsupported_documents 列出正文无效或超过 10,000 段的版本，先停止升级并核实原件。旧审核名保留在 documents 中，不符合新审计字段要求时，迁移事件的执行者记作 migrate。
- 已登记经验但缺少回执时重试原会话。超限候选转人工登记结论。已有运行日志损坏时先恢复日志再重试任务结束，避免遗漏维修跟进。
- 升级前停止全部写入，成套备份证据、原图、知识库、运行日志、检查点、空间导出、传感记录和 SQLite 伴随文件。回退时在隔离路径恢复匹配的旧代码和整套快照，另存新增记录供核对。
