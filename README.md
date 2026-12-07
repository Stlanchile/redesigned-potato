# 路域智巡 · 隧道巡检与联动 V0.5.4

## 1. 快速运行

直接使用 Chrome 或 Edge 打开 `index.html`，并保留同目录的 `assets/`。演练照片随目录读取，页面不依赖 CDN。浏览器若禁止本地文件存储，仍可体验当前会话，建议使用下面的本地服务方式。

打开「联动处置」进入吉坑隧道车辆火灾场景。事故位置引用公开通报，节点布置、疏散路线、时间线和联动回执为演练配置。打开右上角「团山隧道巡检联动」可进入 K0+335 桥架接头案例。该演练以喻家湖路侧洞口为 K0+000，向团山路方向取 600 米。

- [新华社报道的吉坑隧道事故地点](https://www.xinhuanet.com/20261205/aed67b22e7824ad484cea6699090f041/c.html)
- [湖北交通职业技术学院校区地址](https://www.hbctc.edu.cn/)
- [武汉城建集团东湖通道工程概况](https://www.whucg.cn/municipal-infrastructure/13034.html)
- [中建三局团山隧道结构与车道说明](https://3bur.cscec.com/zgjzdsgcj/xwzx11/gskx11/201404/2699223.html)
- [中国建筑业协会报道中的团山路与喻家湖路衔接](https://www.zgjzy.org.cn/menu21/newsDetail/6033.html)

使用 Python 3.10+ 启动图片上报服务（标准库，无额外依赖）：

```bash
python server.py
```

浏览器打开 `http://127.0.0.1:8765/`。若机器人处于同一可信隔离局域网，按需指定 `--host 0.0.0.0`，从操作端打开工控机实际局域网地址。此服务仅用于演示，未实现鉴权、TLS 或生产级持久化，不应暴露公网。

## 2. 工作页面

| 页面 | 功能 |
|---|---|
| 指挥中心 | 左侧为事件统计、三个智能体、工单调度概要、折线图、雷达图与风险关注提示；右侧为实时检测事件流 |
| 隧道总览 | 支持按周、月、年对比与筛选指标。点击分区打开 WebGL 3D 窗口，切换剖切与洞内视角，查看部件、模拟温度和形变示意，并在部件侧栏对比异常图与复检图。 |
| 联动处置 | 吉坑隧道火灾、常规照明故障及施工隧道离线巡检。全线里程轴上可查看八条线性设施轨与点位。三维现场、演练影像、机器人本地缓存和中台智能体依演练阶段联动。 |
| 事件处置 | 现场图像、延迟识别框、分阶段层叠动画、决策工作流、知识引用、历史关联、三个智能体的详细模拟研判摘要与工具记录、工单跳转 |
| 消息中心 | 决策智能体生成的工单及联动通知台账；筛选、搜索、接收方、消息内容、关联事件、状态及时间线 |
| 专属维护知识库 | 作业规程、设备知识、处置预案、历史案例、维护经验；分类搜索、审核、新增、人工知识编辑、历史版本及引用记录 |

## 3. 建议的展演路线

### 施工隧道离线巡检

1. 在「联动处置」选择「施工隧道 · 离线巡检」，或使用 `index.html#dispatch/offline`。施工隧道按鄂西山区通用条件布置，全线演练里程 1.8 km。
2. 观察机器人进入无网络覆盖区。机器人可沿线自动记录，并在 K1+460 记录积水相关的视频、照片和环境数据。地图上标注的是演练任务轨迹，中台四个智能体保持等待补传。
3. 机器人原路返回洞外同步点。恢复链路、上传批次、中台校验签收分步显示。签收后，感知使用原采集时间和点位识别历史积水，决策匹配施工排水复核预案，派发现场复查工单。签收表示班组收到工单，当前水位须经现场复核。
4. 点地图图层筛选全线设施，点节点查位置与详情。洞外同步点和洞内排水沟可打开演练样图或三维现场。传输和智能体回执在本地演练生成。

<details>
<summary>演练影像生成提示词</summary>

两组影像使用内置 imagegen 生成。

**construction-views.png**

> Use case photorealistic-natural. Generate ONE landscape diptych asset for a RoadWatch tunnel robot offline inspection dashboard. Two independent documentary construction inspection photos of the SAME unfinished remote Chinese mountain road tunnel project, exact 50:50 vertical split with a straight border, NO text, logos, graphics, humans, or distressed people. Left half: outside of adit entrance in overcast damp pine mountains, rough excavated portal edged with concrete, temporary site power box, muddy tracked roadway, compact black and orange inspection rover near entrance. Right half: robot-onboard wide angle frame inside deep unfinished same tunnel, rough gray shotcrete and exposed rock, flexible orange ventilation duct suspended high on the right, temporary practical white work lights with dark gaps, shallow water collecting in the left drainage channel, muddy vehicle passage, yellow hard-shell inspection rover partially visible low in foreground. Light from robot allows inspection detail with restrained contrast, realistic industrial engineering imagery. Both halves must be independently cropped portrait-ish 4:5 site evidence compositions; decisive visual contrast outside daylight vs deep underground. No paved highway markings, no permanent traffic equipment, no accident injuries.

**jikeng-views.png**

> Use case photorealistic-natural. ONE landscape diptych for a Chinese road tunnel emergency operations DEMONSTRATION dashboard, explicitly invented location with no real signage. Exactly 50:50 vertical split with a clean straight seam and NO labels, letters, numbers, watermark, blood or people. Left half looks like a slightly elevated road-tunnel CCTV still, a heavy brown semi trailer in a highway tunnel with small fire near the trailer roof and a thick dark gray smoke layer starting to collect against the concrete roof, a white coach stopped behind at a safe enough visible distance, realistic physical detail and camera perspective. Right half looks like a daytime traffic management camera still outside a real-looking Chinese twin-bore mountain road tunnel, portal gantry with red X lane signals glowing and blank black amber electronic sign body, empty closed upstream lanes and forested slope. Both halves independently composed for cropping and UI thumbnails, restrained documentary industrial photography, no readable lettering.

</details>

### 吉坑隧道车辆火灾与照明演练

1. 打开「联动处置」。感知智能体自动接入证据，随后依次演练火情定位、入口禁入、对外通知、路径核验、分区引导、搜救和复通。可用上一步与下一步查阅状态，点击「回到自动值守」回到自动循环。
2. 点智能体的工具卡查看调用输入、预案编号及输出。每轮调用完成时，线路从智能体流向对应地图区段。左侧「三维联动」自动切换监看、火点、洞口、烟区、横通道和复通镜头。放大 3D 后可手动走查。
3. 切到「常规照明线路故障」。主回路故障经核验后，执行协调智能体请求本地控制器切换 A04 应急灯组。反馈核验智能体获得回执后，地图和 3D 才显示应急灯点亮。
4. 预案库在本地匹配演练条件。流式输出、专家模型结果、现场授权、设备回执和第三方终端签收均由本地情景脚本驱动。

### 团山隧道巡检联动

1. 打开「联动处置」，右侧联动研判智能体自动值守。实时回传演练从正常画面自动演进到 K0+335 接头温升、冒烟和方案生成，镜头自动指向异常接头。出洞补传时，先按提示模拟机器人采集与上传，再核实当前画面，智能体随后自动研判。
2. 通知电气值班人员核实带电情况及隔离范围，确认洞口指示灯、信息牌和对外通知方案。点击右侧联动对象可切换到洞内或洞口。可变信息牌超时后使用「人工核验」登记回读。
3. 观察消防灾情受理与交通管理部门反馈，完成班组签收并回传复核图。回执齐备后确认恢复，等待设备状态回读。
4. 班组回传复核照片后可查看烟雾消散效果。完成恢复、验收和经验审核，开启下一次巡检时检查是否带入柜号全景及信息牌状态核验要求。

24H 值守是浏览器演练里的持续状态展示。智能体使用本地流式脚本输出证据与建议，并随设备和人员回执更新。
既有团山隧道联动记录和已审核经验可继续查看。

### 原有巡检和知识复用

1. 在「隧道总览」点击 P03，在 3D 窗口选择「D-03 右侧排水沟」。可拖动旋转、滚轮或双指缩放，拖动里程条沿区段移动。在洞内将焦点移到模型后可用方向键走查，点「定位」返回当前部件。对比异常图和复检图后，创建该点模拟事件。
2. 在事件处置页启动协同处置，观察图像扫描动画、检测框随感知阶段出现、决策工作流逐节点点亮（维护知识库与历史记录汇聚到工程研判、任务编排、权限校验）、复盘智能体历史关联与经验预研。协同工作流支持展开长摘要，工具记录标签页展示分阶段模拟调用。
3. 打开工单，查看现场位置、历史案例和往期模拟图片，点击「生成 AI 派工建议」。建议就绪后，在任务内容框内按 Tab 或点击「采用建议」。已有人工改动时可先看差异，再决定是否替换。确认接收方和任务正文后授权下发。
4. 模拟接收方签收，填写回执并上传本地照片，也可选择「使用模拟照片」，再登记回执并验收。高关注事件在审批后同时向运维负责人生成模拟通知。
5. 返回关联事件，观察工单及事件状态同步；复盘智能体根据工单内容、回执和历史记录生成候选经验。
6. 在维护知识库点击「AI 辅助复盘」查看证据摘要和建议。人工审核通过后，点击「创建下一次同类巡检」。
7. 新事件完成分析后，再生成派工建议。同一部件有匹配的已审核经验时，建议中会加入追加复检要求。采用并保留该要求、授权下发后，计入「已采纳工单」。
8. 在新工单登记照片回执，验收时勾选查验追加动作。回到来源经验查看引用次数、已采纳工单、已验收证据和区域异常率趋势。

消防队通信通知为独立模拟演练样本，不对应真实事故、火警或出动指令，不会向任何真实应急部门、团队或个人发送消息。

## 4. 图片上报 API

`POST /api/events`，Content-Type: `application/json`。

```json
{
  "source": "TRON1-01",
  "location": "ST-01 · P03 排水设施",
  "title": "新上报图片 · 待分析",
  "image": "data:image/jpeg;base64,<完整图片Base64>"
}
```

- `image` 为有效 JPEG、PNG 或 WebP data URL，解码后大小不超过 3,200,000 字节。
- `source`、`location`、`title` 可省略，使用服务默认值。
- 成功返回 HTTP 201，含 `id`、`status` 和 `mode`。
- `GET /api/events` 返回当前服务进程最近 20 条上报事件。页面在 HTTP 模式下每 2.5 秒轮询，按事件 ID 去重。
- `send_image.py` 为图像上传测试脚本。执行 `python send_image.py --help` 查看参数。
- 真实上报图像仅登记证据和上报元数据，不自动伪造检测分类、模型置信度或风险等级。

## 5. 数据及状态

- V0.4.3 沿用 V0.4.2 的浏览器存储，可继续查看同一个页面地址下已有的事件、工单、知识和照片回执。
- 主工单为每事件一个，通知可额外关联事件。工单授权后才能进入签收状态；签收后可登记回执，必须有回执才能验收闭环。
- 事件与主工单状态联动。复盘经验仅在已闭环且属于已知模拟场景时生成，防止从未知图片中虚构专业结论。
- 决策时保留匹配知识的版本快照。审核后的知识按已知模拟场景类别匹配，并非真实 RAG 检索；预置历史案例单独用于历史关联分析。人工历史案例暂作为知识条目保存，不计入自动异常频次。
- 每张工单可登记两张回执照片，支持 JPG、PNG、WebP，单张输入最多 12 MB。页面压缩照片后保存到当前浏览器。
- 总览用 2026 年 12 月 7 日前的完整周期演示。异常率为异常巡检次数除以总巡检次数，周期变化百分比以上一期异常率计算。经验复用次数来自当前浏览器的演示记录。
- 「重置演示」清除当前页面地址下的本地演示数据。服务进程尚存的上报记录可能再次同步。

## 6. 原型边界

三智能体输出、检测样本、置信度、统计折线与雷达评分为演示数据；历史复盘采用同点位同类别历史记录及阈值规则，非真实预测模型。消息投递、团队签收、任务执行与审批均为本地模拟，不会调用真实通信或控制系统。图片上报接口已实现；实际 LLM、专业视觉模型、向量检索、业务后台、多用户权限和 TRON1 硬件接入待开发。

## 7. 动画及展示说明

- 14 个阶段（感知 4、决策 6、复盘 4），总时长约 7 秒，决策阶段占用最多时间与空间。逐步输出为预先编写的演示摘要与模拟工具返回，不是真实 LLM 推理或内部思维链。
- 感知智能体在第三步产生示例识别框与置信度；新上传图片没有真实模型结果，不产生标注。
- 决策阶段匹配已审核知识、记录版本快照，工作流中的知识编号可以跳转独立维护知识库。工程工单含接收对象、复核事项及回执要求。
- 完成后可展开三智能体的全部阶段摘要。待审批事件可重新分析；已有下发或验收的事件保持原有工单记录。
- 支持浏览器减少动效设置；演示计时仍按阶段推进。
- 派工建议与经验复盘在点击后逐段展示模拟专家摘要和建议。3D、现场样本、历史照片、模拟回执和传感器读数均为演示素材与数据。
- 3D 使用内嵌的 Three.js（MIT 许可），断网可运行。浏览器未启用 WebGL2 时会显示简化预览，仍可点选部件和查看证据图。
- 现场图和复检图由内置 ImageGen 生成。生成提示要求按同点位、同机位配对，参考竞赛 PPT 里的附属通道、衬砌表观和配电柜，分别模拟墙脚积水与清理、细裂缝与带尺度复测、柜组红灯与复核后绿灯。图片中避免人员、标识和可读编号，页面标注为 AI 模拟素材。

| 点位 | 模拟异常图 | 模拟复检图 |
|---|---|---|
| P02 衬砌 | [细裂缝](assets/demo-evidence/crack-before.jpg) | [带尺复测](assets/demo-evidence/crack-after.jpg) |
| P03 排水 | [墙脚积水](assets/demo-evidence/water-before.jpg) | [清理后复拍](assets/demo-evidence/water-after.jpg) |
| P04 机电 | [柜组红灯](assets/demo-evidence/cabinet-before.jpg) | [复核后绿灯](assets/demo-evidence/cabinet-after.jpg) |

## 8. 验证范围

- 已在 Edge 文件模式验证日期切换、3D 定位、原有 14 步分析、派工建议与 Tab 采纳、照片回执、经验审核、下一轮复用和刷新后的存储恢复。
- 已在本地 Python 服务验证页面响应与图片上报 API。传感器、模型和硬件交互为演示。
- 已在 Edge 验证 WebGL2 剖切旋转、洞内走查、里程跳转、温度及形变图层、异常与复检图切换，以及照片进入工单回执。另验证了 WebGL2 关闭时的简化预览。
- V0.5 已验证实时回传、出洞补传、洞内与洞口状态联动、信息牌超时和人工核验、设备恢复、刷新续接以及下一轮任务经验带入。
- V0.5.1 已验证实时场景无点击演进、接头烟雾动画、联动智能体自动研判、人工审批、刷新续接和出洞补传前的中台等待状态。
