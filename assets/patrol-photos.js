/* Replay order follows acquisition; construction frames are reviewed after the portal receipt. */
(() => {
  const frame = (file, title, detail, box) => ({
    src: 'assets/demo-evidence/' + file + '.jpg', title, detail, box
  });
  window.patrolPhotos = {
    offline: [
      frame('construction-portal', '洞口定位', '将临建台架与洞口作为本轮里程起点，保存任务起始帧。', [35, 26, 58, 52]),
      frame('patrol-of-ir', '暗区红外补光', '近红外补光显出初支拱脚的轮廓，普通彩色通道在此处曝光不足。', [10, 18, 31, 62]),
      frame('patrol-of-lidar', '拱部点云配准', '将扫描断面与里程对齐，圈内点迹对应右侧拱部曲面。', [48, 17, 34, 39]),
      frame('construction-seep', '边墙水迹', '沿边墙记录潮湿带和沟边积水的位置，交由排水班组复核来源。', [14, 24, 34, 49]),
      frame('patrol-of-thermal', '桥架接头热区', '热像在接头处出现集中亮斑，将同一高度的邻段作为温差对照。', [46, 40, 14, 16]),
      frame('construction-ventilation', '临时风管连接处', '记录送风支路的连接与外观，供回看气体采样背景。', [53, 8, 27, 37]),
      frame('patrol-of-sample', '多气体采样入口', '绑定采样泵、时间戳和位置，画框指向机器人前部的取样口。', [60, 45, 10, 24]),
      frame('construction-gas', '现场监测仪对照', '将同段监测仪的采样通道与机器人记录关联，标出后续比对点。', [59, 27, 17, 47]),
      frame('construction-oxygen', '氧气通道复测点', '将氧气记录与仪器工位对应，气体组分由传感器采样确认。', [50, 35, 18, 49]),
      frame('patrol-of-ramp', '碎石坡越障', '标记两轮接地点与坡顶碎石，关联通过时的车体姿态和点云切片。', [35, 47, 28, 29]),
      frame('construction-access', '回程通道检查', '横通道旁有围挡和施工器具，记录通道边界后按任务路线返航。', [51, 22, 38, 53]),
      frame('patrol-of-upload', '洞口补传签收', '机器人返回网关覆盖区，洞内缓存的原始证据随批次上传至中台。', [48, 43, 38, 39])
    ],
    fire: [
      frame('jikeng-standby', '入口常态参照', '调取任务前洞口画面，比对道路、洞门和上游车流状态。', [41, 37, 51, 38]),
      frame('patrol-jk-cabinet', '机柜驻守位置', '值守记录定位到洞口机柜和机器人停靠位，核对出动起点。', [54, 34, 40, 52]),
      frame('patrol-jk-launch', '机器人驶出机柜', '机柜相机记录开门和离坞，出动时间与在线巡检任务关联。', [30, 38, 34, 49]),
      frame('patrol-jk-smokeline', '拱部烟层边界', '巡检画面显示烟气在拱顶聚集，记录边界并与固定监控交叉复核。', [51, 8, 40, 36]),
      frame('patrol-jk-cargo', '车辆位置确认', '机器人沿路侧回传货车位置，保留前方受烟遮挡区的观察限制。', [43, 26, 26, 25]),
      frame('patrol-jk-soot', '轮罩附近烟迹', '采集轮罩附近烟迹的细部特征，起火部位仍待现场调查确认。', [55, 17, 32, 57]),
      frame('jikeng-ignition', '案例参照 · 可见火光', '调入案例库同类半挂车的火光示意，辅助比对烟火外观。', [61, 21, 18, 16]),
      frame('jikeng-smoke', '烟区滞留客车', '关联固定摄像组最后可辨认的客车位置，为现场搜救核验提供索引。', [21, 35, 24, 35]),
      frame('patrol-jk-valve', '消防喷头初始状态', '图中喷头处于静止状态，执行阶段再读取所属消防控制器和授权。', [44, 37, 13, 25]),
      frame('jikeng-passage', '横通道门体', '定位门体与接近段，提交通道和对向洞接收条件的核验请求。', [51, 15, 31, 73]),
      frame('patrol-jk-hardware', '门区广播与标志', '对齐通道门、广播与两侧标志的位置，保留设备动作前的画面。', [37, 16, 44, 60]),
      frame('patrol-jk-receiver', '接收侧步道', '查看通道另一侧的通行空间，待现场岗位核验后再授权引导。', [55, 22, 43, 61])
    ]
  };
})();
