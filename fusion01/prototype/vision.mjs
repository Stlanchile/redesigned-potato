// 04 影像预处理。所有参数以原图为基准，重复调整不会累积前一次的像素修改。
function aiEnhance(imageData,params={}){
 const {width:w,height:h,data:src}=imageData;
 const n=w*h, out=new ImageData(w,h),dst=out.data;
 const level=key=>Math.min(100,Math.max(0,Number(params[key])||0))*.01;
 const light=level('light'),denoise=level('denoise'),sharp=level('sharp'),contrast=level('contrast');
 const y=new Uint8Array(n);
 const curve=new Float32Array(256);
 // 暗部伽马校正带黑位过渡，随后用单调 S 曲线调整中间调，黑白端点保持不变。
 const toe=.015,gamma=Math.exp(-1.24*light),base=Math.pow(toe,gamma),norm=Math.pow(1+toe,gamma)-base;
 for(let i=0;i<256;i++){
  const x=light?(Math.pow(i/255+toe,gamma)-base)/norm:i/255;
  curve[i]=255*(x+contrast*x*(1-x)*(2*x-1));
 }
 let sum=0,sq=0,grad=0;
 for(let a=0,b=0;a<n;a++,b+=4){
  const v=(77*src[b]+150*src[b+1]+29*src[b+2]+128)>>8;
  y[a]=v;sum+=v;sq+=v*v;
  if(a>=w)grad+=Math.abs(y[a-w]-v);
  if(a%w)grad+=Math.abs(y[a-1]-v);
 }
 dst.set(src);
 if(denoise){
  // 3×3 双边滤波，在亮度差异大的轮廓两侧减少跨边混色。
  const range=new Float32Array(256),sigma=13+denoise*24;
  for(let i=0;i<256;i++)range[i]=Math.exp(-(i*i)/(2*sigma*sigma))/255;
  const offsets=[-w-1,-w,-w+1,-1,1,w-1,w,w+1],spatial=[1,2,1,2,2,1,2,1];
  for(let r=1;r<h-1;r++){
   for(let a=r*w+1;a<(r+1)*w-1;a++){
    const b=a*4,v=y[a];
    if(src[b+3]===0)continue;
    let red=0,green=0,blue=0,weight=4;
    for(let j=0;j<8;j++){
     const index=a+offsets[j],k=index*4;
     const t=range[Math.abs(v-y[index])]*spatial[j]*src[k+3];
     weight+=t;
     red+=(src[k]-src[b])*t;
     green+=(src[k+1]-src[b+1])*t;
     blue+=(src[k+2]-src[b+2])*t;
    }
    const blend=denoise/weight;
    dst[b]=src[b]+red*blend;
    dst[b+1]=src[b+1]+green*blend;
    dst[b+2]=src[b+2]+blue*blend;
   }
  }
  for(let a=0,b=0;a<n;a++,b+=4)y[a]=(77*dst[b]+150*dst[b+1]+29*dst[b+2]+128)>>8;
 }
 let sum2=0,sq2=0,grad2=0;
 const last=new Uint8Array(w);
 for(let r=0,a=0,b=0;r<h;r++){
  for(let x=0;x<w;x++,a++,b+=4){
   const v=y[a];
   if(dst[b+3]&&(light||contrast||sharp)){
    let inc=curve[v]-v;
    if(sharp&&r&&x&&r<h-1&&x<w-1){
     const high=v-(y[a-1]+y[a+1]+y[a-w]+y[a+w])*.25;
     // 限幅高频细节，避免在暗部或强边界生成白色光晕。
     if(Math.abs(high)>1)inc+=sharp*Math.max(-28,Math.min(28,1.65*high));
    }
    // 亮度增量等量叠加到三个通道，保留色差及透明度。
    dst[b]+=inc;dst[b+1]+=inc;dst[b+2]+=inc;
   }
   const f=(77*dst[b]+150*dst[b+1]+29*dst[b+2]+128)>>8;
   sum2+=f;sq2+=f*f;
   if(r)grad2+=Math.abs(last[x]-f);
   if(x)grad2+=Math.abs(last[x-1]-f);
   last[x]=f;
  }
 }
 const compare=(label,a,b,d=1)=>({label,value:a.toFixed(d)+' → '+b.toFixed(d)});
 const sd=(s,q)=>Math.sqrt(Math.max(0,q/n-(s/n)**2)),pairs=Math.max(1,2*n-w-h);
 const stats=[compare('平均亮度',sum/n,sum2/n),compare('均方根对比度',sd(sum,sq),sd(sum2,sq2)),compare('平均梯度',grad/pairs,grad2/pairs,2)];
 const modes=[light&&'低照度增强',denoise&&'去噪',sharp&&'锐化',contrast&&'对比度优化'].filter(Boolean);
 return {image:out,stats,summary:modes.length?modes.join('、')+' · 平均亮度 '+stats[0].value:'保留原图 · 所有增强参数均为 0'};
}

function aiReadMatrix(text){
 if(typeof text!=='string'||!text.trim())throw Error('温度矩阵为空，请选择摄氏度 CSV 或 JSON 文件。');
 if(text.length>16777216)throw Error('温度文本较大，请分成多个不超过 16 MB 的矩阵文件。');
 const s=text.trim();
 let rows;
 if(s[0]==='['||s[0]==='{'){
  let data;
  try{data=JSON.parse(s)}catch{throw Error('无法解析 JSON，请检查括号和数字格式。')}
  rows=Array.isArray(data)?data:(data.matrix??data.temperatures??data.温度矩阵);
  if(!Array.isArray(rows)||!rows.length||!Array.isArray(rows[0]))throw Error('请提供二维温度数组，或使用 JSON 的 matrix 字段。');
 }else{
  rows=s.split(/\r\n?|\n/,2049);
  if(rows.length>2048)throw Error('矩阵行数超过 2048，请分区后再分析。');
  const sep=rows[0].includes(',')?',':rows[0].includes('\t')?'\t':rows[0].includes(';')?';':/\s+/;
  let count=0;
  for(let y=0;y<rows.length;y++){
   const raw=rows[y].trim();
   if(!raw)throw Error(`第 ${y+1} 行为空，请补齐所有温度值。`);
   rows[y]=raw.split(sep,2049);
   count+=rows[y].length;
   if(count>1048576||rows[y].length>2048)throw Error('矩阵过大，请缩小至每边 2048 以内、总计不超过 1,048,576 个值。');
  }
 }
 const width=rows[0].length;
 if(rows.length>2048||width>2048||rows.length*width>1048576)throw Error('矩阵过大，请缩小至每边 2048 以内、总计不超过 1,048,576 个值。');
 if(!width)throw Error('温度矩阵的首行为空。');
 for(let r=0;r<rows.length;r++){
  const row=rows[r];
  if(!Array.isArray(row)||row.length!==width)throw Error(`第 ${r+1} 行应有 ${width} 列，矩阵不能缺列。`);
  for(let c=0;c<width;c++){
   let v=row[c];
   if(typeof v==='string'){
    let raw=v.trim();
    if(raw.length>=2&&raw[0]==='"'&&raw.at(-1)==='"')raw=raw.slice(1,-1).trim();
    v=/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw)?Number(raw):NaN;
   }
   if(!Number.isFinite(v)||v< -273.15||v>1e6)throw Error(`第 ${r+1} 行第 ${c+1} 列需要有效的摄氏度数值。请移除表头和单位。`);
   row[c]=v;
  }
 }
 return rows;
}


function aiHeat(matrix,options={}){
 if(!Array.isArray(matrix)||!matrix.length||!Array.isArray(matrix[0])||!matrix[0].length)throw Error('请选择有效的二维温度矩阵。');
 const rows=matrix.length,cols=matrix[0].length,count=rows*cols;
 if(rows>2048||cols>2048||count>1048576)throw Error('矩阵过大，请分区后再分析。');
 const rounded=v=>Math.round(v*10)/10;
 const parameter=(key,fallback,min,label)=>{
  const value=options[key]===undefined?fallback:options[key];
  if(!['number','string'].includes(typeof value)||!String(value).trim()||!Number.isFinite(+value)||+value<min||+value>1e6)throw Error(`请填写有效的${label}。`);
  return +value;
 };
 const ref=parameter('reference',28.8,-273.15,'参照温度'),limit=parameter('threshold',15,0,'温差阈值');
 const reference=rounded(ref),threshold=rounded(limit);
 let hi=-Infinity,lo=Infinity,total=0,peakAt=0;
 for(let y=0;y<rows;y++){
  const row=matrix[y];
  if(!Array.isArray(row)||row.length!==cols)throw Error(`温度矩阵第 ${y+1} 行列数不一致。`);
  for(let x=0;x<cols;x++){
   const v=row[x];
   if(!Number.isFinite(v)||v< -273.15||v>1e6)throw Error(`温度矩阵第 ${y+1} 行第 ${x+1} 列不是有效的温度。`);
   if(v>hi){hi=v;peakAt=y*cols+x}
   if(v<lo)lo=v;
   total+=v;
  }
 }
 const max=rounded(hi),min=rounded(lo),mean=rounded(total/count),delta=rounded(max-reference);
 const alarm=delta>=threshold,peak={row:Math.floor(peakAt/cols)+1,col:peakAt%cols+1,value:max};
 // 相对色阶上端 20% 内、与最高温点相连的八邻域。热区边界与告警阈值独立。
 const boundary=lo+.8*(hi-lo),boxes=[];
 let pixels=0;
 if(hi>lo||alarm){
  const queue=new Int32Array(count),seen=new Uint8Array(count);
  queue[0]=peakAt;seen[peakAt]=1;pixels=1;
  let x0=cols,x1=-1,y0=rows,y1=-1;
  for(let i=0;i<pixels;i++){
   const q=queue[i],x=q%cols,y=Math.floor(q/cols);
   if(x<x0)x0=x;if(x>x1)x1=x;if(y<y0)y0=y;if(y>y1)y1=y;
   for(let j=Math.max(y-1,0);j<=y+1&&j<rows;j++){
    for(let k=Math.max(x-1,0);k<=x+1&&k<cols;k++){
     const p=j*cols+k;
     if(seen[p])continue;
     seen[p]=1;
     if(matrix[j][k]>=boundary)queue[pixels++]=p;
    }
   }
  }
  boxes.push({x:x0/cols,y:y0/rows,w:(x1-x0+1)/cols,h:(y1-y0+1)/rows,label:`峰值 ${max.toFixed(1)} ℃`,score:null});
 }
 const temp=n=>n.toFixed(1)+' ℃',diff=(delta>0?'+':'')+temp(delta);
 const area=hi===lo?'矩阵温度均一。':`从峰值沿八邻域提取不低于 ${temp(rounded(boundary))} 的相连热区，共 ${pixels} 个测点。`;
 const stats=[{label:'最高温度',value:temp(max)},{label:'参照温度',value:temp(reference)},{label:'温差',value:diff},{label:'峰值位置',value:`${peak.row} 行 ${peak.col} 列`}];
 const summary=(alarm?'疑似异常发热，建议复核':'未达演示阈值，仅留证')+' · 温差 '+diff;
 const detail=`${cols} × ${rows} 温度矩阵。最低 ${temp(min)}，平均 ${temp(mean)}。${area}峰值与参照温度之差${alarm?'达到':'低于'}演示阈值 ${temp(threshold)}。`;
 return {boxes,peak,min,max,mean,reference,delta,threshold,alarm,summary,stats,detail};
}

function aiHeatMap(matrix){
 // 颜色与 01 色带一致。矩阵按最近邻放大，保证单个显示格只对应一个原始温度值。
 const rows=matrix.length,cols=matrix[0].length;
 const palette=[0x0d1039,0x293490,0x55369d,0xa33183,0xdb405b,0xfb7226,0xffae32,0xfff280,0xffffe8];
 let lo=Infinity,hi=-Infinity;
 for(const row of matrix)for(const v of row){if(v<lo)lo=v;if(v>hi)hi=v}
 const grid=document.createElement('canvas');grid.width=cols;grid.height=rows;
 const ctx=grid.getContext('2d'),image=ctx.createImageData(cols,rows);
 let k=0;
 for(const row of matrix)for(const v of row){
  const p=hi>lo?(v-lo)/(hi-lo)*(palette.length-1):0;
  const idx=Math.min(palette.length-2,Math.floor(p)),f=p-idx;
  const a=palette[idx],b=palette[idx+1];
  for(let bit=16;bit>=0;bit-=8)image.data[k++]=Math.round(((a>>bit)&255)*(1-f)+((b>>bit)&255)*f);
  image.data[k++]=255;
 }
 ctx.putImageData(image,0,0);
 const scale=Math.max(1,Math.floor(960/Math.max(cols,rows)));
 if(scale===1)return grid;
 const canvas=document.createElement('canvas');
 canvas.width=scale*cols;canvas.height=scale*rows;
 const output=canvas.getContext('2d');
 output.imageSmoothingEnabled=false;
 output.drawImage(grid,0,0,canvas.width,canvas.height);
 return canvas;
}
const aiVisionInfo={
 enhance:{name:'低照度图像增强',version:'1.1',method:'可调伽马曲线、双边滤波、限幅锐化与 S 形对比度调整。',validation:'原包 960 × 540 图像逐像素核验，关闭全部参数可还原原图。',limits:'图像处理算法。过曝和遮挡造成的信息缺失无法恢复，复核请对照原图。'},
 heat:{name:'红外温差分析',version:'1.0',method:'摄氏度矩阵统计、峰值连通域与参照温差比较。',validation:'32 × 24 样例峰值 41.6 ℃，第 10 行第 22 列，温差 12.8 ℃。',limits:'仅分析摄氏度数值矩阵，伪彩图本身不含可直接读取的温度。阈值用于演示。'}
};


const aiStructureInfo={"name": "衬砌病害筛查", "version": "1.0.0", "method": "双尺度对比定位候选，提取 22 项形态、边缘与灰度特征，由 24 个隐单元的神经网络区分裂缝、渗漏水、剥落与背景。", "training": "1,024 张合成图，另用 1 张原包隧道远景作背景样本。", "validation": "合成验证集 482 / 512（94.1%）。阈值 0.73，正常图 126/128 未误报，病害图 356/384 首选类别正确且框交并比 ≥ 0.4。", "limits": "合成场景仅供展演，未验证现场精度。接缝、阴影易造成误报，模型分数不代表现场检出率。"};
// 两尺度局部对比生成候选，以离线训练的小型神经网络对区域特征进行四分类。
function aiStructure(imageData,options={}){
 const {width:iw,height:ih,data}=imageData;
 if(!iw||!ih||data.length!==iw*ih*4)throw Error('结构检测需要 RGBA 图像');
 const scale=Math.min(1,480/Math.max(iw,ih)),w=Math.max(1,Math.round(iw*scale)),h=Math.max(1,Math.round(ih*scale)),n=w*h;
 const light=new Float32Array(n),sat=new Float32Array(n),indices=new Int32Array(n),d=new Uint8Array(n),b=new Uint8Array(n);
 // 对超大图像做分区采样，限制运行开销。
 const step=Math.max(1,Math.floor(1/(scale*3)));
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){
  let red=0,green=0,blue=0,mass=0;
  const ux=Math.floor((x+1)*iw/w),uy=Math.floor((y+1)*ih/h);
  for(let v=Math.floor(y*ih/h);v<uy;v+=step)for(let u=Math.floor(x*iw/w);u<ux;u+=step){
   const i=(v*iw+u)*4;
   red+=data[i];green+=data[i+1];blue+=data[i+2];mass++;
  }
  light[y*w+x]=(.3*red+.59*green+.11*blue)/mass;
  sat[y*w+x]=(Math.max(red,green,blue)-Math.min(red,green,blue))/mass;
 }
 function contrast(i,x,y,r){
  let a=0;
  if(x>=r&&x+r<w){
   a=Math.min(light[i-r],light[i+r]);
   if(y>=r&&y+r<h)a=Math.max(a,Math.min(light[i-r*(w+1)],light[i+r*(w+1)]),Math.min(light[i-r*(w-1)],light[i+r*(w-1)]))
  }
  if(y>=r&&y+r<h)a=Math.max(a,Math.min(light[i-r*w],light[i+r*w]));
  return a-light[i];
 }
 const radius=Math.max(8,Math.round(Math.min(w,h)*.17));
 for(let y=0,i=0;y<h;y++)for(let x=0;x<w;x++,i++){
  const L=light[i];
  if(sat[i]>54||L>214)continue;
  d[i]=contrast(i,x,y,3)>Math.max(13,L*.2)?1:0;
  b[i]=contrast(i,x,y,radius)>Math.max(22,L*.28)?1:0;
 }
 // 过滤顺贯大半画面的水平或竖直窄缝，减少拼装缝与候选连在一起造成的偏差。
 function suppress(mask){
  const cols=new Int16Array(w),rows=new Int16Array(h),m=mask.slice();
  for(let j=0;j<n;j++)if(m[j]){cols[j%w]++;rows[Math.floor(j/w)]++}
  for(let j=0;j<n;j++)if(m[j]){
   const x=j%w,y=Math.floor(j/w);
   if((cols[x]+(cols[x-1]||0)+(cols[x+1]||0))>h*.54&&x>=3&&x+3<w&&!m[j-3]&&!m[j+3])mask[j]=0;
   if((rows[y]+(rows[y-1]||0)+(rows[y+1]||0))>w*.54&&y>=3&&y+3<h&&!m[j-3*w]&&!m[j+3*w])mask[j]=0;
  }
 }
 suppress(d);suppress(b);
 const regions=[];
 function scan(mask,kind){
  for(let i=0;i<n;i++){
   if(!mask[i])continue;
   mask[i]=0;indices[0]=i;
   let x0=w,y0=h,x1=0,y1=0,k=1;
   for(let j=0;j<k;j++){
    const v=indices[j],x=v%w,y=Math.floor(v/w);
    if(x<x0)x0=x;if(x>x1)x1=x;if(y<y0)y0=y;if(y>y1)y1=y;
    for(let a=Math.max(0,y-2);a<=Math.min(h-1,y+2);a++)for(let t=Math.max(0,x-2);t<=Math.min(w-1,x+2);t++){
     let next=a*w+t;
     if(mask[next]){mask[next]=0;indices[k++]=next}
    }
   }
   const W=x1-x0+1,H=y1-y0+1,M=Math.max(W,H),m=Math.min(W,H);
   if(M<17||m<4||k<20||W>.76*w||H>.82*h||k>.19*n)continue;
   let xx=0,yy=0,xy=0,u=0,v=0,avg=0,avg2=0,chr=0,grad=0,rough=0,core=0,corner=0,near=0,edge=0;
   const rows=new Int16Array(H),cols=new Int16Array(W),hist=new Float32Array(8);
   for(let j=0;j<k;j++){
    const idx=indices[j],x=idx%w,y=Math.floor(idx/w),a=x-x0,c=y-y0,L=light[idx];
    xx+=a*a;yy+=c*c;xy+=a*c;u+=a;v+=c;
    avg+=L;avg2+=L*L;chr+=sat[idx];cols[a]++;rows[c]++;
    let ex=Math.abs((a+.5)/W-.5),ey=Math.abs((c+.5)/H-.5);
    if(ex<.25&&ey<.25)core++;
    if(ex>.28&&ey>.28)corner++;
    if(ex>.445||ey>.445)edge++;
    if(x>0&&y>0&&x<w-1&&y<h-1){
     const gx=light[idx+1]-light[idx-1],gy=light[idx+w]-light[idx-w],
      val=Math.hypot(gx,gy),dis=Math.abs(light[idx+1]+light[idx-1]+light[idx+w]+light[idx-w]-4*L);
     grad+=val;rough+=dis;
     hist[(8+Math.round(8*Math.atan2(gy,gx)/Math.PI))%8]+=val;
     if(dis<12)near++
    }
   }
   xx=xx/k-(u/k)**2;yy=yy/k-(v/k)**2;xy=xy/k-u*v/(k*k);
   const disc=Math.hypot(xx-yy,2*xy);
   const profile=arr=>{let p=0;for(let j=1;j<arr.length;j++)p+=Math.abs(arr[j]-arr[j-1]);return p/k};
   const lineScore=Math.max(...hist)/(grad||1);
   const features=[kind,m/M,M/Math.max(h,w),k/(W*H),Math.sqrt(k)/M,Math.sqrt(Math.max(0,(xx+yy-disc)/(xx+yy+disc))),
    Math.max(...rows)/W,Math.max(...cols)/H,Math.max(...cols,...rows)/M,core/k,corner/k,edge/k,
    avg/k/255,Math.sqrt(Math.max(0,avg2/k-(avg/k)**2))/85,chr/k/65,
    grad/k/130,rough/k/180,near/k,lineScore,(hist[0]+hist[4])/(grad||1),profile(rows),profile(cols)];
   regions.push({x:x0/w,y:y0/h,w:W/w,h:H/h,features});
  }
 }
 scan(d,0);scan(b,1);
 /* structTrainingOutput */
 const model={"mu":[0.502805,0.537175,0.157805,0.30088,0.359871,0.386223,0.604402,0.610826,0.624531,0.352842,0.153959,0.105708,0.271428,0.205323,0.19208,0.318066,0.256991,0.327091,0.421384,0.376799,0.259468,0.2962],"sd":[0.499992,0.271871,0.077248,0.230338,0.20417,0.299467,0.307106,0.312087,0.309021,0.132254,0.129207,0.098196,0.087398,0.103102,0.129712,0.224715,0.18257,0.277386,0.225679,0.267232,0.258356,0.309687],"w":[[-0.016654,-0.171291,-0.027204,-0.130379,-0.256279,0.256509,0.088294,0.005957,-0.053757,0.075053,-0.229491,-0.088331,-0.016858,0.023236,0.047365,-0.085533,-0.157724,-0.093915,-0.022892,-0.21718,0.28783,0.276254,0.174884,0.284139],[0.114367,-0.383524,-0.058675,-0.131593,0.043597,0.088403,0.068838,-0.12082,-0.095134,0.046916,-0.017772,0.273918,-0.267084,-0.376619,-0.480497,0.05571,0.254657,0.076596,0.655168,-0.01172,0.029252,-0.222057,-0.213472,0.367454],[0.00258,-0.818779,-0.433077,0.502909,0.027775,0.170612,-0.137229,-0.119442,-1.27994,0.583402,-0.567786,1.052074,-0.344189,-0.13283,-0.546309,-0.311953,-0.040152,0.009497,0.020735,-0.467418,0.254606,0.117225,-0.558689,0.072627],[-0.058067,0.757901,0.077366,0.613039,-0.234963,-0.365906,0.418229,0.525261,0.211097,0.078559,-0.062321,0.01178,0.500396,0.278945,0.457858,-0.00709,-0.161814,0.24778,-0.149962,0.187543,-0.156234,-0.136962,0.269641,-0.033617],[-0.043726,0.356013,-0.052671,0.429632,-0.291574,-0.455494,0.27155,0.501195,0.07403,0.17106,-0.067609,0.029636,0.229624,0.40422,0.398922,-0.064102,-0.080068,0.407487,0.184726,0.085699,-0.242414,-0.336548,0.265065,0.085792],[-0.014665,-0.017862,-0.187996,0.628275,-0.296835,-0.26146,0.157447,-0.544519,-0.181203,0.358284,-0.152274,0.980806,-0.785817,-0.198159,-0.539269,0.063253,-0.761402,0.281481,0.157649,0.0449,-0.056652,-0.377405,0.40039,-0.093108],[-0.120724,0.443225,-0.265478,0.077508,0.259989,-0.268535,0.250815,0.094411,-0.257705,-0.137573,0.290117,-0.001453,-0.040753,-0.027523,-0.26238,0.296272,-0.008098,0.300475,-0.305577,0.203482,0.382717,-0.22995,-0.394959,-0.241059],[-0.016029,0.003328,0.315037,0.271592,-0.102509,0.075323,0.105122,0.083931,0.06046,0.451153,0.308824,-0.140078,0.272053,0.047556,0.302542,0.192868,-0.210195,0.251794,-0.261977,0.102445,0.394309,0.054914,0.088797,-0.36411],[-0.017036,0.168682,0.104218,-0.208032,0.008559,-0.131142,-0.005297,0.127871,0.103262,0.355299,0.465726,-0.024053,-0.148473,-0.377949,-0.325239,0.301431,-0.181599,0.477967,-0.250831,0.174214,0.246181,0.143676,-0.141221,-0.07887],[-0.096308,-0.103438,-0.154321,-0.104173,0.522148,0.317297,0.084576,0.204014,-0.312829,-0.405192,0.00683,0.291441,0.230451,0.067379,0.649687,-0.229218,0.228677,-0.615885,-0.849175,-0.053331,0.432887,0.10817,-0.113264,0.414918],[-0.036391,-0.045387,-0.678476,-0.297837,-0.43929,-0.040663,0.07797,0.435636,0.769292,0.366573,0.005884,-0.303302,0.63805,0.022883,0.539514,0.02989,0.686837,-0.145264,-0.015988,0.165613,-0.616253,-0.009559,0.794002,0.077975],[-0.0194,0.605884,0.175488,-0.206187,-0.395619,0.271298,-0.190424,-0.322222,0.462355,0.00149,0.046033,-0.409481,-0.272709,-0.3305,-0.384017,0.154762,0.078903,-0.376787,0.34556,-0.317408,-0.376198,0.326249,-0.007315,0.333209],[0.015782,0.042148,-0.542028,-0.002777,0.185259,-0.408149,0.457566,0.321097,0.007803,-0.628431,0.523573,0.27948,0.264468,-0.35259,0.062667,0.157823,-0.488565,0.652024,-0.035537,0.588985,-0.042828,0.028803,0.289192,-0.163385],[0.104465,-0.39186,0.431935,0.136308,0.084459,0.098681,-0.228545,-0.107994,-0.256233,0.119,-0.48562,-0.048476,-0.074293,0.246034,-0.133254,-0.170118,-0.068354,-0.464764,0.059535,-0.332697,0.221581,0.088032,0.017977,-0.498002],[0.000807,-0.092608,-0.126164,-0.119047,0.020478,-0.059322,0.025695,0.220399,-0.052765,-0.219961,0.085346,0.100059,0.383311,0.170093,0.245497,-0.224551,0.282406,0.153501,0.152557,0.129816,0.08931,0.163955,-0.405261,0.061693],[-0.009087,-0.057522,0.118003,-0.147759,0.309562,0.477153,0.032458,-0.144207,0.18425,-0.005098,-0.135016,-0.367369,-0.012597,-0.095414,-0.055132,-0.078044,0.136473,-0.609195,-0.050849,-0.248161,0.121193,0.074449,0.035748,0.611888],[-0.118349,0.286169,-0.020803,-0.055451,0.349264,0.325198,0.026093,-0.114173,-0.001964,-0.241384,-0.020229,-0.081513,-0.231642,0.144854,-0.268111,0.043063,0.186379,-0.125683,0.525373,-0.20967,0.422149,0.074134,-0.295164,0.627626],[-0.215897,-0.644278,-0.408763,-0.342594,0.037831,-0.748536,0.097111,0.330112,0.24317,-0.352897,0.900451,0.56387,0.302386,0.167157,0.799618,0.307483,0.039697,0.560775,-0.063666,0.795113,0.026994,-0.110305,-0.286622,0.516168],[-0.386999,-0.054364,-0.481238,-0.561766,0.046334,0.251339,0.120971,0.530858,0.5704,-0.579446,0.350848,-0.128631,0.614326,-0.231133,0.609942,0.210851,-0.183101,-0.385613,0.281099,0.224709,-0.155363,0.353944,0.507583,0.230457],[-0.184141,-0.1592,-0.770053,-0.002047,-0.725017,-0.393523,0.228556,0.432668,-0.004571,0.242656,0.12773,0.736773,0.614354,-0.018061,0.382893,0.091337,-0.366076,0.431597,-0.153592,0.350826,-0.385156,0.505149,-0.410721,-0.740397],[-0.159165,0.802941,0.292409,-0.269218,0.051641,0.320348,-0.128928,0.148584,-0.089723,-0.532763,0.374838,-0.372163,-0.069126,-0.344404,-0.663871,0.261497,0.136653,0.156085,0.486322,-0.018908,-0.401775,-0.119562,-0.647233,0.041249],[0.000835,0.474338,0.587054,-0.275967,-0.064674,-0.05141,-0.028926,0.041756,0.378485,0.154686,0.472707,-0.344228,0.140889,-0.098518,0.130014,0.118947,0.0843,0.214587,-0.080921,0.043115,-0.089222,0.242763,-0.119913,-0.166093]],"bias":[-0.290106,-0.909311,0.029863,-1.017228,0.01549,-1.058179,-0.850086,0.942261,-0.196528,-0.171978,-0.086044,0.509327,0.153933,-0.392014,0.017882,-0.18574,-1.261737,1.144652,0.962595,-0.978216,-0.631428,0.262813,-1.22222,0.021199],"out":[[-0.002616,-0.217762,-0.038354,-0.022523],[1.184072,-0.641585,-1.048092,0.040228],[-0.199576,0.517174,-0.608336,0.337027],[-0.798761,0.096512,0.473498,0.639494],[0.664106,-0.272265,-0.097018,-0.371993],[0.053083,0.633743,0.349186,-1.045447],[-0.516609,0.345237,0.317196,0.077034],[0.461464,-0.44674,-0.347751,-0.237284],[0.600087,0.123437,-0.854261,-0.050102],[-0.488729,0.52563,0.198464,-0.227105],[0.189875,-0.108233,0.714478,-1.126703],[1.004252,-0.902073,-0.838864,0.308426],[0.337332,-0.636079,0.120684,0.016685],[0.427933,-0.470842,-0.450802,-0.118343],[0.768046,-0.803864,0.192458,-0.522069],[0.13263,-0.030813,0.191677,-0.58438],[-0.746248,0.741579,0.133654,0.221698],[0.675486,-0.998871,-0.155171,0.915675],[0.887581,-0.360326,-0.311873,-0.032835],[-0.528352,0.901916,0.538505,-1.093046],[-0.432973,0.380756,0.369458,-0.060867],[0.343577,0.357877,-0.74575,-0.061286],[0.692119,-1.168006,-0.005457,0.29554],[0.53477,-0.034706,-0.28682,-0.837968]],"offset":[0.406832,0.025088,-0.321335,-0.99125]};
 const names=['背景','疑似裂缝','疑似渗漏水','疑似剥落'];
 const linear=(v,W,bias)=>bias.map((b,j)=>v.reduce((sum,x,i)=>sum+x*W[i][j],b));
 const selected=[],branches=[];
 for(const r of regions){
  const z=r.features.map((v,i)=>Math.max(-3,Math.min(3,(v-model.mu[i])/model.sd[i])));
  const hidden=linear(z,model.w,model.bias).map(Math.tanh);
  const logits=linear(hidden,model.out,model.offset);
  const index=logits.indexOf(Math.max(...logits));
  const score=1/logits.reduce((v,q)=>v+Math.exp(q-logits[index]),0);
  if(!index&&Math.exp(logits[1]-logits[0])*score>.12&&r.features[3]<.24&&r.features[5]>.09)branches.push(r);
  if(index&&score>=(Number.isFinite(options.threshold)?options.threshold:.73)){
   selected.push({x:r.x,y:r.y,w:r.w,h:r.h,label:names[index],score:Math.min(.999,Math.round(score*1000)/1000)})
  }
 }
 selected.sort((a,b)=>(b.score+.055*Math.sqrt(b.w*b.h))-(a.score+.055*Math.sqrt(a.w*a.h)));
 const boxes=[];
 for(const r of selected){
  const dup=boxes.find(a=>r.x<a.x+a.w+.016&&r.x+r.w+.016>a.x&&r.y<a.y+a.h+.022&&r.y+r.h+.022>a.y);
  if(dup){
   if(dup.label===r.label){
    const x=Math.min(dup.x,r.x),y=Math.min(dup.y,r.y);
    dup.w=Math.max(dup.x+dup.w,r.x+r.w)-x;dup.h=Math.max(dup.y+dup.h,r.y+r.h)-y;
    dup.x=x;dup.y=y
   }
  }else if(boxes.length<8)boxes.push(r);
 }
 for(let r of boxes){
  // 若小型暗线分支紧接已确认候选，纳入人工复核框，不另报病害。
  if(r.label==='疑似裂缝'){
   const parts=branches.filter(a=>Math.max(a.w*w,a.h*h)<.44*Math.max(r.w*w,r.h*h)
    &&a.x<r.x+r.w+.013&&a.x+a.w+.013>r.x&&a.y<r.y+r.h+.013&&a.y+a.h+.013>r.y);
   for(const a of parts){
    const x=Math.min(r.x,a.x),y=Math.min(r.y,a.y);
    r.w=Math.max(r.x+r.w,a.x+a.w)-x;r.h=Math.max(r.y+r.h,a.y+a.h)-y;r.x=x;r.y=y;
   }
  }
  const x=Math.max(0,r.x-.019),y=Math.max(0,r.y-.024);
  r.w=Math.min(1,r.x+r.w+.019)-x;r.h=Math.min(1,r.y+r.h+.024)-y;r.x=x;r.y=y;
 }
 const peak=boxes.length?Math.max(...boxes.map(r=>r.score)):null;
 return {boxes,summary:boxes.length?[...new Set(boxes.map(r=>r.label))].join('、')+' · '+boxes.length+' 处':'未检出明确病害候选',
  stats:[{label:'候选区域',value:boxes.length+' 处'},{label:'最高置信度',value:peak?(peak*100).toFixed(1)+'%':'—'},{label:'分析分辨率',value:w+' × '+h}],
  detail:'小型神经网络基于局部亮度、边缘方向和形态特征筛选衬砌表面候选。分数为合成样本模型输出，需人工核对。'};
}

// 算法演示数据均为离线程序绘制。训练、验证与交付样例分别使用互斥的随机种子。
function aiStructureDemo(kind='leak',seed){
 const presets={leak:9176,spall:32791,crack:71462,normal:71464};
 let s=(seed??presets[kind]??61981)>>>0;
 const rand=()=>{s=Math.imul(1664525,s)+1013904223>>>0;return s/4294967296},
  q=(a,b)=>a+(b-a)*rand(),integer=(a,b)=>Math.floor(q(a,b+1)),g=(v,b=0,a=1)=>'rgba('+[v-b,v+b/3,v+b,a].join(',')+')';
 const training=seed!=null,w=training?416:960,h=w*9/16;
 const c=document.createElement('canvas');c.width=w;c.height=h;
 const p=c.getContext('2d');p.scale(w/480,w/480);
 const L=training?q(84,188):144,B=training?q(-7,13):7;
 const base=p.createLinearGradient(0,0,90,270);
 base.addColorStop(0,g(.75*L,B));base.addColorStop(.6,g(L*1.1,B));base.addColorStop(1,g(L*.78,B));
 p.fillStyle=base;p.fillRect(0,0,480,270);
 function path(pts,color,width,fill=false){
  p.beginPath();pts.forEach(([x,y],i)=>i?p.lineTo(x,y):p.moveTo(x,y));p.strokeStyle=p.fillStyle=color;p.lineWidth=width;
  if(fill){p.closePath();p.fill()}else p.stroke();
 }
 function dot(x,y,r,co){p.fillStyle=co;p.beginPath();p.arc(x,y,r,0,Math.PI*2);p.fill()}
 const xs=training?q(20,112):87,spacing=training?q(126,205):162;
 for(let x=xs;x<475;x+=spacing){
  const a=x+q(-5,5);
  path([[x,0],[a,270]],g(L*q(.46,.83),B),q(1.1,2.5));
  path([[x+1.7,0],[a+1.7,270]],g(220,B,.3),1);
  for(let y=30;y<251;y+=66)for(let j of [-8,8]){dot(x+j,y,1.8,g(L*.58,B));dot(x+j+.2,y+.6,1.1,g(L*.89,B))}
 }
 for(let y of [34,training?q(86,188):148,235]){
  const y2=y+q(-4,4);path([[0,y],[480,y2]],g(L*q(.44,.93),B),q(.9,2.4));
  path([[0,y+1.7],[480,y2+1.7]],g(232,B,.32),1);
 }
 if(rand()>.18){
  p.fillStyle='#1b3446';p.fillRect(0,227,480,13);p.fillStyle='#247a7a';p.fillRect(0,220,480,4);
 }
 for(let i=0;i<(training?400:3400);i++){
  dot(q(0,480),q(0,270),q(.15,1),g(q(30,221),B,q(.06,.34)));
 }
 for(let i=0;i<5;i++){
  const x=q(0,480),y=q(0,270),r=q(15,120),m=p.createRadialGradient(x,y,0,x,y,r);
  m.addColorStop(0,g(rand()>.5?239:30,B,q(.04,.2)));m.addColorStop(1,g(90,B,0));p.fillStyle=m;p.fillRect(x-r,y-r,r*2,r*2)
 }
 let x=training?q(109,375):255,y=training?q(96,150):128,pts=[];
 if(kind==='normal'){
  if(training){
   for(let k=0;k<integer(0,4);k++){
    let co=g(q(21,80),B),h=q(18,100),w=q(3,55),t=q(10,150),u=q(0,423);
    switch(integer(0,5)){
     case 0:case 1:path([[u,t],[u+q(-100,100),t+h]],co,q(1.1,5));break;
     case 2:dot(u,t,w*.3,co);break;
     default:p.fillStyle=rand()>.5?co:'#803329';p.fillRect(u,t,w,h)
    }
   }
  }
 }
 if(kind==='crack'){
  const scale=q(.73,1.3),base=rand()>.6?Math.PI/2:0,angle=base+q(-.49,.49),
    step=q(8,14)*scale,t=q(1.25,4.1),n=integer(7,12);
  let xx=0;const xy=(u,v)=>[x+Math.cos(angle)*u-Math.sin(angle)*v,y+Math.cos(angle)*v+Math.sin(angle)*u];
  p.lineJoin='round';p.lineCap='round';
  for(let j=0;j<n;j++){
   xx+=q(-12,12);let a=xy(xx,(j-(n-1)/2)*step);
   if(j)path([pts[j-1],a],g(q(.1,.44)*L,B),t*(.28+.78*Math.sin(Math.PI*j/n)));
   pts.push(a)
  }
  if(rand()>.19){
   let a=pts[Math.round(n*.47)],sg=rand()>.5?-1:1;
   for(let k=0;k<integer(3,6);k++){
    let b=[a[0]+q(2,11)*sg,a[1]+q(-8,4)];
    path([a,b],g(L*.28,B),t*q(.24,.63));a=b;pts.push(b)
   }
  }
 }
 if(kind==='spall'||kind==='leak'){
  const wet=kind==='leak',w=training?q(17,56):52,h=training?q(16,46):43;
  const shape=Array.from({length:28},(_,i)=>{
   const a=Math.PI*2*i/28,v=q(.69,1.18);
   return [Math.cos(a)*w*v,Math.sin(a)*h*v]
  });
  function layer(r,col,ox=0,oy=0){const loop=shape.map(([u,v])=>[x+u*r+ox,y+v*r+oy]);path(loop,col,0,true);if(r===1)pts.push(...loop)}
  if(wet){
   for(let a=1.12;a>.54;a-=.055)layer(a,g(.25*L,B+6,.092));
   layer(1,g(.32*L,B,.16));
   for(let i=0;i<13;i++){
    let xx=x+w*q(-.66,.66),yy=y+h*q(.12,.53),r=q(14,53);
    const m=p.createLinearGradient(0,yy,0,yy+r);
    m.addColorStop(0,g(L*.19,B,.35));m.addColorStop(1,g(L*.22,B,.1));
    let v=xx+q(-4,4);
    path([[xx,yy],[xx+q(-1,1),yy+.6*r],[v,yy+r]],m,q(1.5,4));pts.push([v,yy+r])
   }
   for(let i=0;i<16;i++)dot(x+w*q(-.63,.63),y+h*q(-.6,.78),q(.2,1.1),g(211,B,.56));
  }else{
   layer(1,g(.25*L,B));layer(.86,g(.48*L,-2),1,2);
   layer(.79,g(L*.69,B-8),2,3);layer(.54,g(L*.52,B-6),3,4);
   for(let i=0;i<w*h*.2;i++){
    let a=q(0,Math.PI*2),r=Math.sqrt(rand())*.72,u=x+w*r*Math.cos(a),v=y+h*r*Math.sin(a);
    const co=g(L*q(.29,1.42),B+q(-15,6),q(.52,.95));
    dot(u,v,q(.55,2.35),co)
   }
   for(let i=2;i<12;i++){let a=shape[i],b=shape[i+1];path([[x+a[0],y+a[1]],[x+b[0],y+b[1]]],g(L*1.35,B),1.2)}
  }
 }
 /* structSampleOutput */
 return c.toDataURL('image/png')
}


// 分数衡量七段形状或灯罩颜色与观察区域的匹配程度，不是现场正确率。
const aiMachineInfo={
 meter:{
  name:'七段数码读数',version:'1.0',method:'自适应亮度分割、七段匹配与小数点定位',
  validation:'10 张模拟图的 30 项示数与 3 个单表框选样本均读对。未做现场标定。',
  limits:'默认识别三联表。单表请只框住正视的发光数字和小数点，避开单位。仅支持非负数字。'
 },
 lamp:{
  name:'指示灯颜色与亮灭',version:'1.0',method:'色相聚类、中心亮度分位数与灯罩边缘对照',
  validation:'两张模拟图的 6 个灯位及 4 个单灯框选样本的颜色、亮灭均相符。未做现场标定。',
  limits:'默认识别三联灯。单灯请框住整个彩色灯罩及少量边缘。反光、偏色与曝光会影响亮灭判断。'
 }
};
function aiMachine(imageData,mode,options={}){
 const {width:W,height:H,data}=imageData;
 const isLamp=mode==='lamp',names=isLamp?['运行灯','故障灯','备用灯']:['温度','电压','电流'],units=isLamp?['','','']:['℃','V','A'];
 const clamp=(x,lo=0,hi=1)=>Math.min(hi,Math.max(lo,x));
 const prob=x=>Math.round(clamp(x,0,.995)*1000)/1000;
 const boxes=[],readings=[];
 const fields=options.roi?[clamp(Math.trunc(Number(options.field)||0),0,2)]:[0,1,2];
 // 三联表采用归一化定位。局部框选后直接在该区域中分割单个器件。
 function sample(roi){
  const x0=Math.floor(clamp(roi.x)*W),y0=Math.floor(clamp(roi.y)*H);
  const sw=Math.ceil(clamp(roi.x+roi.w)*W)-x0,sh=Math.ceil(clamp(roi.y+roi.h)*H)-y0;
  if(!(sw>=6&&sh>=12))return;
  const scale=Math.min(1,600/sw,240/sh),w=Math.round(sw*scale),h=Math.round(sh*scale);
  if(w<5||h<12)return;
  const rgb=new Uint8ClampedArray(3*w*h);
  for(let y=0,i=0;y<h;y++){
   const row=(y0+Math.floor((y+.5)*sh/h))*W;
   for(let x=0;x<w;x++){
    const j=4*(row+x0+Math.floor((x+.5)*sw/w)),a=data[j+3]/255;
    for(let k=0;k<3;k++)rgb[i++]=data[j+k]*a;
   }
  }
  function bounds(x=0,y=0,width=w,height=h){
   const l=clamp(x,0,w),t=clamp(y,0,h),r=clamp(x+width,l,w),b=clamp(y+height,t,h);
   return {x:(x0+l*sw/w)/W,y:(y0+t*sh/h)/H,w:(r-l)*sw/w/W,h:(b-t)*sh/h/H}
  }
  return {rgb,w,h,bounds};
 }
 function percentile(hist,n,p){
  let threshold=Math.max(1,Math.round(n*p));
  for(let i=0;i<hist.length;i++)if((threshold-=hist[i])<=0)return i;
  return hist.length-1;
 }
 function display({rgb,w,h,bounds}){
  // 优先提取饱和发光字符，低色度单色显示器改用高亮区域。
  const n=w*h,v=new Uint8Array(n),chroma=new Uint8Array(n),vh=new Uint32Array(256),ch=new Uint32Array(256);
  for(let i=0,j=0;i<n;i++,j+=3){
   const r=rgb[j],g=rgb[j+1],b=rgb[j+2];
   v[i]=Math.max(r,g,b);chroma[i]=v[i]-Math.min(r,g,b);vh[v[i]]++;ch[chroma[i]]++;
  }
  const top=percentile(vh,n,.995),base=percentile(vh,n,.32);
  const chromaTop=percentile(ch,n,.995),chromaBase=percentile(ch,n,.32);
  if(top-base<42)return;
  const colored=chromaTop-chromaBase>40;
  const mask=new Uint8Array(n),rows=new Uint16Array(h);
  const level=base+(top-base)*(colored ? .45 : .60);
  for(let i=0;i<n;i++){
   if(v[i]>=level&&(!colored||chroma[i]>=chromaBase+.55*(chromaTop-chromaBase))){
    mask[i]=1;rows[Math.floor(i/w)]++
   }
  }
  // 取发光行带，跳过孤立亮点。
  let topY=0,lastY=h-1;
  const minRow=Math.max(1,Math.floor(Math.max(...rows)*.046));
  while(topY<h&&rows[topY]<minRow)topY++;
  while(lastY>=0&&rows[lastY]<minRow)lastY--;
  const dh=lastY-topY+1;
  if(dh<13||dh<h*.22)return;
  const cols=new Uint16Array(w);
  for(let y=topY;y<=lastY-.17*dh;y++)for(let x=0;x<w;x++)cols[x]+=mask[y*w+x];
  const spans=[];
  const gap=Math.floor(.022*dh);
  for(let x=0;x<w;x++){
   if(cols[x]<Math.max(1,Math.floor(.022*dh)))continue;
   const last=spans.at(-1);
   if(last&&x-last.b<=gap+1)last.b=x;
   else spans.push({a:x,b:x});
  }
  if(!spans.length||spans.length>7)return;
  // 按发光线段在其长轴上的覆盖率匹配标准七段码。
  function segment(left,top,right,bottom,vertical=false){
   const x0=clamp(Math.round(left),0,w-1),x1=clamp(Math.round(right),x0+1,w);
   const y0=clamp(Math.round(top),0,h-1),y1=clamp(Math.round(bottom),y0+1,h);
   let count=0;
   if(vertical){
    for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++)if(mask[y*w+x]){count++;break}
   }else{
    for(let x=x0;x<x1;x++)for(let y=y0;y<y1;y++)if(mask[y*w+x]){count++;break}
   }
   return count/(vertical?y1-y0:x1-x0)
  }
  const y=t=>topY+dh*t;
  const glyphs=['abcdef','bc','abdeg','abcdg','bcfg','acdfg','acdefg','abc','abcdefg','abcdfg'];
  let text='',quality=1;
  for(let k=0;k<spans.length;k++){
   const {a,b}=spans[k],dw=b-a+1;
   if(dw<.04*dh||dw>.87*dh)return;
   const narrow=dw<.235*dh;
   const step=narrow ? .54*dh : dw;
   const x=t=>b+1-(1-t)*step;
   const horiz=(t,u)=>segment(x(.27),y(t),x(.73),y(u));
   const vert=(s,t)=>segment(x(s-.15),y(t-.095),x(s+.15),y(t+.095),true);
   const seg=narrow?[0,vert(.87,.27),vert(.87,.73),0,0,0,0]:
     [horiz(0,.16),vert(.87,.27),vert(.87,.73),horiz(.84,1),vert(.13,.73),vert(.13,.27),horiz(.42,.58)];
   // 排除纯色块和过密纹理。1 的窄字形只核对两段竖线。
   if(!narrow&&Math.max(horiz(.23,.31),horiz(.69,.77))>.36)return;
   const pattern=seg.map((s,i)=>s>.56?'abcdefg'[i]:'').join('');
   const digit=glyphs.indexOf(pattern);
   if(digit<0||seg.some(s=>s>.27&&s<.71))return;
   quality=Math.min(quality,...seg.map(s=>Math.max(s,1-s)));
   text+=digit;
   if(k+1<spans.length){
    const next=spans[k+1],gap=next.a-b-1;
    if(gap<1||gap>dh*.93)return;
    const lo=b+1,hi=Math.min(next.a,lo+Math.ceil(dh*.20));
    let points=0,occupied=0,columns=0;
    for(let x=lo;x<hi;x++){
     let hit=0;
     for(let j=Math.floor(y(.83));j<=lastY;j++)hit+=mask[j*w+x];
     if(hit>.038*dh){points+=hit;columns++;occupied=Math.max(occupied,hit)}
    }
    if(points>=Math.max(2,dh*dh*.002)&&occupied>=dh*.053&&columns>=Math.max(1,dh*.027)){
     if(text.includes('.'))return;
     text+='.';
    }
   }
  }
  const score=prob(.64*quality+.22*clamp((top-base)/255)+.13*clamp(dh/75));
  const left=spans[0].a,right=spans.at(-1).b+1,pad=dh*.105;
  if(score<.68)return;
  return {value:Number(text),score,box:bounds(left-pad,topY-pad,right-left+2*pad,dh+2*pad)}
 }
 function indicator({rgb,w,h,bounds}){
  const mx=w/2,my=h/2;
  if(Math.min(w,h)<10||w/h<.5||w/h>2)return;
  const tones=['红色','黄色','绿色','青色','蓝色','紫色'];
  const colorOf=(r,g,b,v,s)=>{
   if(v<22||s<13||s/v<.25)return -1;
   const hue=((v===r?(g-b)/s:v===g?2+(b-r)/s:4+(r-g)/s)+6)%6*60;
   return hue<16||hue>=327?0:hue<67?1:hue<167?2:hue<198?3:hue<254?4:5
  };
  const counts=tones.map(()=>0),light=tones.map(()=>new Uint32Array(256)),edges=tones.map(()=>0);
  let center=0,rim=0;
  for(let y=0,i=0;y<h;y++)for(let x=0;x<w;x++,i+=3){
   const d=((x+.5-mx)/mx)**2+((y+.5-my)/my)**2;
   if(d>.49&&d<.87)continue;
   const r=rgb[i],g=rgb[i+1],b=rgb[i+2],v=Math.max(r,g,b);
   const color=colorOf(r,g,b,v,v-Math.min(r,g,b));
   if(d<=.49){
    center++;
    if(color>=0){counts[color]++;light[color][v]++}
   }else{
    rim++;
    if(color>=0)edges[color]++;
   }
  }
  const size=Math.max(...counts),tone=counts.indexOf(size),fraction=size/center,contrast=fraction-edges[tone]/rim;
  const spread=percentile(light[tone],size,.85)-percentile(light[tone],size,.15);
  if(fraction<.52||contrast<.20||spread>128)return;
  const value=percentile(light[tone],size,.56);
  if(value>=141&&value<=169)return;
  const on=value>169;
  const score=prob(.44*fraction+.26*clamp(contrast/.8)+.29*clamp(Math.abs(value-155)/75));
  if(score<.61)return;
  return {color:tones[tone],value:on?'亮':'灭',on,score,box:bounds()}
 }
 for(const field of fields){
  const mid=208+272*field;
  const roi=options.roi||(isLamp?{x:(mid-68)/960,y:178/540,w:136/960,h:136/540}:{x:(mid-89)/960,y:193/540,w:146/960,h:96/540});
  const crop=sample(roi);
  const found=crop&&(isLamp?indicator(crop):display(crop));
  const name=names[field],unit=units[field];
  const item={field,name,unit,value:found?.value??null,score:found?.score||0,color:found?.color||'',on:found?.on??null};
  readings.push(item);
  if(found)boxes.push({...found.box,label:name+' '+(isLamp?found.color+' · ':'')+found.value+unit,score:item.score});
 }
 const stats=readings.map(r=>({label:r.name,value:r.value===null?'无法判读':(r.color?r.color+' · ':'')+r.value+r.unit}));
 const count=boxes.length;
 const summary=count?stats.map(t=>t.label+' '+t.value).join('　'):'无法判读，请重新框选或更换图像';
 const detail=count<fields.length?(isLamp?'请框选整颗彩色指示灯，保留少量边缘，避开反光。':'请仅框选明亮的七段数字和小数点，避免边框或单位。')
  :(isLamp?'颜色取自灯罩中心。亮灭按有效色块亮度判断，受环境光影响。':'读数来自发光段及小数点。单位按所选表位标注。');
 return {boxes,readings,summary,stats,detail,score:count?prob(boxes.reduce((tot,b)=>tot+b.score,0)/count):0};
}

export {aiEnhance, aiStructure, aiMachine, aiReadMatrix, aiHeat, aiHeatMap, aiStructureDemo};
