/* Deterministic, seekable exercise UI. Decisions and approvals are scenario records. */
(() => {
  'use strict';

  const glyph = {
    brain:'M5 9a4 4 0 0 1 6-4v14a3 3 0 0 1-5 0 4 4 0 0 1-1-7Zm14 0a4 4 0 0 0-6-4v14a3 3 0 0 0 5 0 4 4 0 0 0 1-7ZM7 9l3 2m4 3 3-2',
    db:'M4 6c0-4 16-4 16 0s-16 4-16 0Zm0 0v6c0 4 16 4 16 0V6M4 12v6c0 4 16 4 16 0v-6',
    eye:'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Zm13 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
    wire:'M4 6h5l3 6h8M4 18h5l3-6m5-3 3 3-3 3',
    signal:'M4 20v-4m5 4v-8m5 8V8m5 12V4',
    clock:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9-5v6l4 2',
    check:'m4 12 5 5L20 6', file:'M5 3h9l5 5v13H5Zm9 0v5h5M8 12h8m-8 4h6',
    team:'M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm-6 8v-2c0-5 12-5 12 0v2m1-14a3 3 0 0 1 0 6m1 2c3 0 4 2 4 4v2',
    meter:'M3 16a9 9 0 1 1 18 0M7 16h10m-6-3 6-6',
    map:'m3 5 6-2 6 3 6-2v15l-6 2-6-3-6 2Zm6-2v15m6-12v15'
  };
  function icon(key){
    return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+glyph[key]+'"/></svg>';
  }
  const offline = {
    title:'施工巡检复核意见',
    intake:'洞口补传批次', intakeDetail:'原始图像、点云切片、环境记录', unit:'施工巡检中台',
    phases:[
      {
        title:'核验补传证据',summary:'已对齐采集里程和洞口签收记录。暗光、温升和气体读数进入专业复核。',
        sources:[['clock','证据时序库'],['eye','红外影像索引'],['map','点云配准模型'],['meter','温度趋势模型'],['meter','气体检测专家'],['db','原始帧索引']],
        rows:[
          ['批次接收','读取洞口上传回执与任务编号'],['时序校验','复核原始采集时刻和补传时刻'],['里程配准','将机器人姿态投影到巡检路径'],['图像定位','检索暗光转换前后的同点位帧'],
          ['红外校对','核对红外灯状态和画面曝光'],['点云匹配','对齐掌子面、支护拱架和地面轮廓'],['障碍证据','关联碎石坡前后的车体姿态'],['测温索引','匹配局部热区与探头位置'],
          ['温差比对','将热区和邻近区域采样对齐'],['气体通道','核查氧气及有害气体记录的时间'],['采样条件','登记通风工况及探头复测需求'],['数据时效','将入洞影像标为历史采集记录']
        ]
      },{
        title:'专家联合研判',summary:'多源证据支持分点复查，优先核实作业环境。电气温升与碎石坡交由对应岗位。',
        sources:[['brain','施工安全专家'],['brain','通风与职卫专家'],['brain','机电维护专家'],['brain','岩土支护专家'],['db','既往复查工单'],['db','传感器知识库']],
        rows:[
          ['专家分诊','把环境、机电和地质证据分别送审'],['环境复核','圈定气体采样点与邻近作业面'],['职业健康','列出需要现场确认的作业人员区域'],['通风核查','关联临时风管检查点和现场工况'],
          ['仪器对照','附上传感器校验、复测与交叉比对项'],['电气复核','登记桥架热区的邻近设备和负荷信息需求'],['热像会审','保留局部温差与观测角度'],['岩土复核','提取坡面和散石区点云切片'],
          ['通行复核','比较车体越障记录与人员通行条件'],['工单检索','调取同类管线与作业面复查记录'],['证据边界','将疑似成因标注为待现场确认'],['会商归并','生成三组带里程与证据帧的核查项']
        ]
      },{
        title:'预案匹配与派工',summary:'已匹配专项复核流程。生成面向安全、机电和施工岗位的派工意见，等待值班室签发。',
        sources:[['file','施工专项预案'],['map','作业区台账'],['team','岗位职责表'],['db','历史整改库'],['check','授权规则'],['file','复核工单模板']],
        rows:[
          ['预案检索','按施工阶段和风险类别匹配复核流程'],['岗位映射','定位现场安全员、机电和施工负责人'],['优先顺序','环境异常先送项目值班室'],['工单范围','附证据点位与邻近可复测位置'],
          ['人员反馈','要求班组回报作业人员和现场状态'],['仪器复测','留出独立仪器复测及记录附件'],['机电任务','补拍热区并核查对应回路工况'],['通道任务','复核坡面稳定性及人员通行条件'],
          ['通联校验','指定洞口值守端和现场联络人'],['权限核查','现场处置由项目授权岗位决定'],['回执条件','签收、到场、复查结果分别记录'],['形成意见','输出专项复查任务及下一次巡检重点']
        ]
      }
    ],
    report:'洞口已签收本轮离线证据。请项目值班室优先安排气体与通风复查，同步派机电岗位核验局部温升，施工班组复核碎石坡和作业通道。各任务附原始采集时刻、里程及影像。现场作业安排以复测和授权岗位回执为准。',
    actions:[
      ['项目值班室','气体与通风专项复核','项目值班负责人已采纳，签发环境复核任务。','现场安全员'],
      ['机电值班室','局部温升排查','机电值班负责人已接单，安排复测及同点位复拍。','机电检修班'],
      ['施工调度室','碎石坡与通道核查','施工负责人已采纳，安排班组现场核查。','工区班组'],
      ['洞口值守岗','交接证据与任务单','洞口联络员已签收，登记各组回执。','洞口值守端']
    ]
  };
  const fire = {
    title:'吉坑车辆火情联动意见',
    intake:'在线机器人任务',intakeDetail:'实时视频、定位、烟区观察',unit:'隧道运营中台',
    phases:[
      {
        title:'核验现场证据',summary:'已定位起火车辆及烟区，客车保留最后可见位置。下一步核验横通道与接收侧。',
        sources:[['eye','机器人视觉模型'],['db','洞内视频索引'],['map','定位融合模型'],['meter','烟区观测模型'],['clock','数据时序库'],['signal','通信质量模型']],
        rows:[
          ['任务关联','匹配入口机柜出动回执与巡检任务'],['时钟校准','按帧时间与设备上报时间配对'],['位姿对齐','将机器人观察位置叠加到事故洞'],['图像复核','读取车辆与上部烟火的标注区域'],
          ['视频交叉','比对固定摄像与机器人两个视角'],['火点登记','写入事故洞、方向和演练里程'],['烟区序列','按时间排列烟区边界观测值'],['目标跟踪','保留客车最后清晰画面'],
          ['遮挡标记','登记失去视野的车道区段'],['接近条件','查看机器人前方能见度记录'],['时效筛选','区分实时回传与历史证据帧'],['证据交接','提交车辆火情、烟区与待核验通路']
        ]
      },{
        title:'专家和案例会商',summary:'运营、烟控、疏散与交通专家完成分区会商。出口条件和交通指令分别提交授权岗位。',
        sources:[['brain','消防烟控专家'],['brain','疏散评估专家'],['brain','交通组织专家'],['db','车辆火灾案例库'],['map','横通道拓扑'],['db','设备知识库']],
        rows:[
          ['烟控会商','读取多个观测点的烟区变化'],['环境交叉','将机器人反馈与固定监测比对'],['通道检索','定位最近的候选横通道'],['通行核验','调阅通道门及接近段状态'],
          ['接收侧','请求核实对向洞接收条件'],['分区研判','将已核验段写入疏散方案'],['交通会商','核对洞口与上游交通控制点'],['消防会商','登记扑救条件及现场指挥接口'],
          ['供电核查','隔离与消防水系统保留专业控制权'],['案例检索','对照车辆滞留、烟区遮挡的同类记录'],['救援交接','整理受困车辆最后位置给救援岗位'],['条件汇总','归并进车控制、疏散和搜救建议']
        ]
      },{
        title:'预案授权匹配',summary:'已形成入口封控、上游协同和分区疏散意见。各设备执行与回读独立登记。',
        sources:[['file','运营火灾预案'],['team','值班授权矩阵'],['db','消防设备台账'],['map','交通控制分区'],['check','设备互锁规则'],['file','协同通报模板']],
        rows:[
          ['预案命中','匹配运营隧道车辆火情流程'],['入口管制','提交事故洞入口禁入请求'],['上游协调','向交通值班室提交远端控制建议'],['救援接口','形成火点、烟区、受困目标摘要'],
          ['疏散授权','核对横通道接收侧和现场签认'],['灯带方向','只提交已核验分区的指引请求'],['广播方案','将核验分区映射到广播终端'],['消防接口','将水灭火设施状态提交消防值班'],
          ['设备边界','记录消防系统独立联锁和授权条件'],['回执设计','分别登记请求、授权、设备回读'],['持续观察','保留烟区变化后的路线复核项'],['形成意见','向执行协调智能体交接处置正文']
        ]
      }
    ],
    report:'建议运营值班室先核准事故洞入口禁入，并请求交通值班室协同上游控制。向消防救援岗位同步火点、烟区和受困车辆最后位置。横通道及接收侧核验后，按授权联动分区灯带、门灯和广播。消防设施由专业控制系统按现场指挥处置，逐项回读。',
    actions:[
      ['运营值班室','事故洞入口控制','运营值班长已批准入口禁入并发布洞口警示。','入口控制器'],
      ['交通指挥值班室','上游交通协同','交通值班负责人已采纳上游管制方案。','上游信号终端'],
      ['现场疏散协调岗','核准分区疏散','接收侧已确认可用，现场负责人批准分区指引和广播。','灯带、门灯及广播'],
      ['消防控制室','消防设施核查','消防值班员已签收现场资料，按专业控制权限核验设备。','消防控制台']
    ]
  };


  const receipts={
    offline:[
      [.12,'洞口值守端','批次签收','上传记录与证据索引已对齐，保留采集与接收两个时刻。'],
      [.34,'现场安全员','环境复核任务已签收','原气体采样点已列入复测清单，现场读数待回报。'],
      [.55,'机电检修班','热区复查任务已签收','配电与临电回路的历史热区已关联到工单。'],
      [.75,'工区班组','通道核查任务已签收','碎石坡及邻近作业面加入到场核查清单。'],
      [.93,'项目值班室','签收记录已归集','下一次巡检保留同点位复拍与独立仪器复测。']
    ],
    fire:[
      [.10,'事故洞入口','禁入已回读','事故洞车道灯转红，入口控制器返回执行状态。'],
      [.26,'上游信号终端','路口红灯已回读','上游管制点回传当前灯相，交警值班台登记。'],
      [.43,'分区疏散灯带','引导方向已回读','灯带指向已确认可用的横通道。'],
      [.58,'横通道门灯','入口高亮已回读','门上方标识切换到高亮状态。'],
      [.74,'分区广播终端','播报状态已回读','核准的分区提示已进入本地广播。'],
      [.90,'消防控制台','专业系统状态已核验','显示喷头分区及阀位回执，处置权限由现场指挥与消防系统掌握。']
    ]
  };
  const clamp=(n,a=0,b=1)=>Math.max(a,Math.min(b,n));
  const motion=(n)=>1-Math.pow(1-clamp(n),3);
  function packetPaths(paths){
    return '<svg class="ds-links" viewBox="0 0 1000 210" preserveAspectRatio="none" aria-hidden="true">'+paths.map(d=>'<path d="'+d+'"/><path d="'+d+'" class="ds-packet" pathLength="1"/>').join('')+'</svg>';
  }
  const inbound=['M133 32H290Q330 32 362 65L444 105','M133 105H444','M133 178H290Q330 178 362 145L444 105','M867 32H710Q670 32 638 65L556 105','M867 105H556','M867 178H710Q670 178 638 145L556 105'];
  function element(tag,cls,text){
    const node=document.createElement(tag);
    node.className=cls;
    if(text!==undefined)node.textContent=text;
    return node;
  }
  function core(symbol,title,sub){
    return '<div class="ds-core"><span class="ds-core-emblem">'+icon(symbol)+'</span><strong>'+title+'</strong><small>'+sub+'</small></div>';
  }
  function setText(el,text){if(el.textContent!==text)el.textContent=text}
  function signalTime(el,t){
    el.style.setProperty('--signal-shift',String(-(t*12%1)));
  }
  const caption=(n)=>String(n).padStart(2,'0');

  window.createDispatchStudio=function(host,route){
    const which=route==='offline'?'offline':'fire';
    const plan=which==='offline'?offline:fire;
    let stage='',batch=-1,view={},lastCount=-1,phaseRefs=[],closed=false;
    const root=element('section','ds-studio');
    host.replaceChildren(root);
    let pathsDirty=true;
    const observer=new ResizeObserver(()=>{pathsDirty=true;if(stage==='execution')routeLinks()});
    observer.observe(root);

    function head(symbol,title,meta){
      return '<header class="ds-head"><div><span class="ds-role-icon">'+icon(symbol)+'</span><h2>'+title+'</h2></div><small>'+meta+'</small></header>';
    }
    function receiptPaper(){
      return '<div class="ds-paper"><div>'+icon('file')+'<b>'+plan.title+'</b></div><p></p></div>';
    }
    function initDecision(){
      root.innerHTML=head('brain','决策智能体','多源会商 · 演练记录')+
        '<div class="ds-batch-tabs">'+plan.phases.map(p=>'<span>'+p.title+'</span>').join('')+'</div>'+
        '<div class="ds-network">'+packetPaths(inbound)+core('brain','决策智能体',plan.unit)+
        Array.from({length:6},(_,i)=>'<div class="ds-source ds-source-'+i+'"></div>').join('')+'</div>'+
        '<section class="ds-record"><div class="ds-record-head"><b>研判工作记录</b><small></small></div><ol aria-label="本批工具与证据记录"></ol></section>'+
        '<div class="ds-archive"></div>'+receiptPaper();
      view={tabs:[...root.querySelectorAll('.ds-batch-tabs span')],net:root.querySelector('.ds-network'),sources:[...root.querySelectorAll('.ds-source')],record:root.querySelector('.ds-record'),count:root.querySelector('.ds-record-head small'),feed:root.querySelector('ol'),archive:root.querySelector('.ds-archive'),paper:root.querySelector('.ds-paper')};
      // Archive nodes stay mounted so opening an earlier batch survives later ticks.
      phaseRefs=plan.phases.map(phase=>{
        const details=element('details','ds-fold');
        const summary=element('summary','ds-fold-head');
        summary.innerHTML=icon('check')+'<strong>'+phase.title+'</strong><span>'+phase.summary+'</span>';
        const list=element('ol','ds-archive-rows');
        phase.rows.forEach(([name,text])=>list.append(element('li','',name+' · '+text)));
        details.append(summary,list);view.archive.append(details);return details;
      });
    }
    function decision(t){
      const batchEnd=.84;
      const i=Math.min(2,Math.floor(t/(batchEnd/3)));
      const phase=plan.phases[i],p=clamp((t-i*batchEnd/3)/(batchEnd/3));
      const final=t>=batchEnd;
      if(batch!==i){
        batch=i;lastCount=-1;
        view.feed.replaceChildren();
        view.sources.forEach((el,k)=>{
          const [g,label]=phase.sources[k];
          el.innerHTML='<i>'+icon(g)+'</i><span>'+label+'</span>';
        });
      }
      signalTime(view.net,t);
      view.tabs.forEach((tab,k)=>tab.dataset.state=final||k<i?'done':k===i?'active':'pending');
      view.sources.forEach((el,k)=>{
        const emerge=motion((p-.015*k)/.15);
        el.style.opacity=String(emerge);
        el.style.transform='translateX('+((k<3?-1:1)*(1-emerge)*360)+'px)';
      });
      const written=clamp((p-.10)/.84)*phase.rows.length;
      const count=Math.min(phase.rows.length,Math.ceil(written));
      const stayNearBottom=view.feed.scrollHeight-view.feed.scrollTop-view.feed.clientHeight<38;
      if(count<lastCount)view.feed.replaceChildren();
      while(view.feed.children.length<count){
        const n=view.feed.children.length;
        const li=element('li','ds-row');li.innerHTML='<small>'+caption(n+1)+'</small><b>'+phase.rows[n][0]+'</b><span></span>';
        view.feed.append(li);
      }
      // Seek and reduced motion both use the same completed row set.
      [...view.feed.children].forEach((li,n)=>{
        const full=phase.rows[n][1],part=clamp((written-n)*2.7);
        setText(li.lastElementChild,full.slice(0,Math.ceil(full.length*part)));
        li.classList.toggle('ds-typing',part>0&&part<1);
      });
      if(stayNearBottom&&count!==lastCount)view.feed.scrollTop=view.feed.scrollHeight;
      lastCount=count;
      setText(view.count,caption(count)+' / '+phase.rows.length+' 条');
      phaseRefs.forEach((el,k)=>el.hidden=!(final||k<i));
      view.record.hidden=final;
      view.paper.hidden=!final;
      if(final){
        const line=view.paper.querySelector('p');
        setText(line,plan.report.slice(0,Math.ceil(plan.report.length*clamp((t-batchEnd)/.09))));
      }
    }
    function initExecution(){
      root.innerHTML=head('wire','执行协调智能体','岗位授权 · 设备协调')+
        '<svg class="ds-dynamic-links" aria-hidden="true"></svg>'+
        '<div class="ds-ex-input">'+receiptPaper()+'<div class="ds-transfer">'+icon('wire')+'<span>处置正文下传</span></div>'+core('wire','执行协调','拆分指令与接收岗位')+'</div>'+
        '<div class="ds-branches">'+plan.actions.map((a,i)=>'<article class="ds-action"><div class="ds-action-port"></div><header><i>'+icon('team')+'</i><b>'+a[0]+'</b></header><h3>'+a[1]+'</h3><p></p><footer>'+icon('signal')+a[3]+'</footer></article>').join('')+'</div>'+
        '<div class="ds-handoff">'+icon('wire')+'<div><strong>回读任务队列</strong><p></p></div></div>';
      setText(root.querySelector('.ds-paper p'),plan.report);
      view={cards:[...root.querySelectorAll('.ds-action')],handoff:root.querySelector('.ds-handoff'),core:root.querySelector('.ds-core')};
      pathsDirty=true;
    }
    function routeLinks(){
      if(!pathsDirty||!view.core||closed)return;
      const diagram=root.querySelector('.ds-dynamic-links');
      const rect=root.getBoundingClientRect();
      if(!rect.width||!rect.height||!diagram)return;
      pathsDirty=false;
      const anchor=(el,x,y)=>{
        const r=el.getBoundingClientRect();
        return [Math.round(r.left-rect.left+r.width*x),Math.round(r.top-rect.top+r.height*y)];
      };
      const paths=[];
      function connect(from,to,type){
        const [x,y]=from,[u,v]=to;
        const mid=Math.round((y+v)/2);
        const d=type==='intake'?'M'+x+' '+y+' L'+u+' '+v:'M'+x+' '+y+' V'+mid+' H'+u+' V'+v;
        paths.push('<g data-wire="'+type+'"><path d="'+d+'"/><path class="ds-packet" pathLength="1" d="'+d+'"/></g>');
      }
      connect(anchor(root.querySelector('.ds-paper'),1,.58),anchor(view.core,0,.58),'intake');
      view.cards.forEach((card,i)=>{
        connect(anchor(view.core,.5,1),anchor(card,.5,0),'request'+i);
        connect(anchor(card,.5,1),anchor(view.handoff,.5,0),'return'+i);
      });
      diagram.innerHTML=paths.join('');
    }
    function execution(t){
      routeLinks();
      signalTime(root,t);
      const delivered=[];
      view.cards.forEach((el,i)=>{
        const a=plan.actions[i], start=.12+i*.075, approved=.52+i*.09,dispatch=approved+.075;
        const state=t<start?'queued':t<approved?'waiting':t<dispatch?'approved':'sent';
        const text={queued:'接收任务已编排',waiting:'已送达，等待值班岗位决策。',approved:a[2],sent:a[2]}[state];
        if(el.dataset.state!==state){el.dataset.state=state;setText(el.querySelector('p'),text)}
        const request=root.querySelector('[data-wire=request'+i+']'),reply=root.querySelector('[data-wire=return'+i+']');
        if(request)request.style.opacity=t>=start?'1':'.22';
        if(reply)reply.style.opacity=state==='sent'?'1':'.10';
        el.style.setProperty('--enter',String(motion((t-start+.10)/.11)));
        if(state==='sent')delivered.push(a[3]);
      });
      setText(view.handoff.querySelector('p'),delivered.length?delivered.join('　·　'):'等待值班岗位授权回执');
      view.handoff.dataset.ready=delivered.length?'yes':'no';
    }
    function initFeedback(){
      root.innerHTML=head('check','反馈核验智能体','逐项回读')+
        '<div class="ds-feedback-head"><i>'+icon('signal')+'</i><div><small>执行交接</small><strong></strong></div></div>'+
        '<ol class="ds-receipts">'+receipts[which].map(row=>'<li><i>'+icon('clock')+'</i><div><small>'+row[1]+'</small><strong>等待回读</strong><p></p></div></li>').join('')+'</ol>';
      view={read:root.querySelector('.ds-feedback-head strong'),items:[...root.querySelectorAll('.ds-receipts li')]};
    }
    function feedback(t){
      const rows=receipts[which];let received=0;
      rows.forEach(([at,name,state,detail],i)=>{
        const el=view.items[i],done=t>=at;
        const next=done?'done':i===0||t>=rows[i-1][0]?'reading':'waiting';
        if(el.dataset.state!==next){
          el.dataset.state=next;
          setText(el.querySelector('strong'),done?state:next==='reading'?'正在核验':'等待回读');
          setText(el.querySelector('p'),done?detail:'');
          el.querySelector('i').innerHTML=icon(done?'check':next==='reading'?'signal':'clock');
        }
        if(done)received++;
      });
      setText(view.read,received+' / '+rows.length+' 项回执');
    }
    return {
      render(whichStage,progress){
        if(closed||!['decision','execution','feedback'].includes(whichStage))return;
        const t=clamp(Number.isFinite(progress)?progress:0);
        if(stage!==whichStage){
          stage=whichStage;batch=-1;lastCount=-1;phaseRefs=[];root.dataset.stage=stage;
          if(stage==='decision')initDecision();
          else if(stage==='execution')initExecution();
          else initFeedback();
        }
        if(stage==='decision')decision(t);
        else if(stage==='execution')execution(t);
        else feedback(t);
      },
      destroy(){closed=true;observer.disconnect();root.remove();view={};phaseRefs=[]}
    };
  };
})();
