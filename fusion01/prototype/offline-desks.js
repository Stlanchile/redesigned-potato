;(()=>{
// 03 本地接入。台账与文件分表保存，浏览列表时不读取文件内容。
function makeDcStorage() {
  const records = new Map(), memory = new Map(), writing = new Set();
  const limit = 50 * 1024 * 1024;
  let db = null, durable = false, ready;

  function connect() {
    return new Promise((resolve,reject) => {
      const request = indexedDB.open('xunlian-data-03:' + location.pathname, 1);
      let expired = false;
      const fail = () => { expired = true; clearTimeout(timer); reject(new Error('本机存储不可用')); };
      const timer = setTimeout(fail, 3200);
      request.onblocked = request.onerror = fail;
      request.onupgradeneeded = () => {
        request.result.createObjectStore('metadata', {keyPath:'id'});
        request.result.createObjectStore('files');
      };
      request.onsuccess = () => {
        clearTimeout(timer);
        if (expired) { request.result.close(); return; }
        resolve(request.result);
      };
    });
  }
  function transaction(names,mode,operation) {
    return new Promise((resolve,reject) => {
      const tx = db.transaction(names,mode);
      let request;
      tx.oncomplete = () => resolve(request?.result);
      tx.onabort = () => reject(tx.error || new Error('本地文件操作失败'));
      try { request = operation(name => tx.objectStore(name)); }
      catch(error) { tx.abort(); reject(error); }
    });
  }
  async function start() {
    try {
      db = await connect();
      db.onversionchange = db.onclose = () => { durable = false; db?.close(); db = null; };
      const rows = await transaction(['metadata'],'readonly',s=>s('metadata').getAll());
      for (const r of rows) records.set(r.id,r);
      durable = true;
    } catch {
      db?.close(); db = null; durable = false;
    }
  }
  async function init() {
    await (ready ||= start());
    return Array.from(records.values(),r=>structuredClone(r));
  }
  const duplicate = () => new Error('此数据编号已存在，请更换编号后重试。');
  async function put(record,blob) {
    await (ready ||= start());
    const id = record?.id;
    if (!((typeof id==='string' && id.trim()) || Number.isFinite(id))) throw new Error('缺少有效数据编号。');
    if (!(blob instanceof Blob) || !blob.size || blob.size>limit) throw new Error('请选择非空且不超过 50 MB 的文件。');
    if (records.has(id) || writing.has(id)) throw duplicate();
    const copy = structuredClone(record);
    writing.add(id);
    try {
      if (durable) {
        try {
          await transaction(['metadata','files'],'readwrite',s=>{
            s('metadata').add(copy);
            s('files').add(blob,id);
          });
        } catch (e) {
          if (e.name==='ConstraintError') throw duplicate();
          // 配额不足等情况改用本页缓存。此前已入库的文件仍可从数据库读取。
          durable = false;
        }
      }
      if (!durable) memory.set(id,blob);
      records.set(id,copy);
    } finally { writing.delete(id); }
  }
  async function get(id) {
    await (ready ||= start());
    if (memory.has(id)) return memory.get(id);
    if (!db || id==null) return null;
    try { return (await transaction(['files'],'readonly',s=>s('files').get(id))) || null; }
    catch { durable = false; return null; }
  }
  async function remove(id) {
    await (ready ||= start());
    if (writing.has(id)) throw new Error('文件正在保存，请稍后再试。');
    if (!memory.has(id) && records.has(id)) {
      if (!db) throw new Error('本机存储不可用，暂时无法移除已保存的文件。');
      try {
        await transaction(['metadata','files'],'readwrite',s=>{
          s('metadata').delete(id);
          s('files').delete(id);
        });
      } catch { throw new Error('本机未能移除此文件，请稍后再试。'); }
    }
    memory.delete(id);
    records.delete(id);
  }
  async function digest(blob) {
    if (!globalThis.crypto?.subtle) throw new Error('浏览器不支持文件摘要，请使用新版 Edge 或 Chrome。');
    const bytes = await crypto.subtle.digest('SHA-256',await blob.arrayBuffer());
    return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('');
  }

  const photos = ['jpg','jpeg','png','webp'], tables = ['csv','json'];
  const formats = {image:[...photos,'mp4','webm'],point:['ply','pcd','xyz'],env:tables,
    heat:[...photos,...tables],machine:[...photos,...tables],event:tables};
  async function videoReadable(blob) {
    const url = URL.createObjectURL(blob), el = document.createElement('video');
    try {
      return await new Promise(resolve=>{
        const end = ok => { clearTimeout(timer); resolve(ok); };
        const timer = setTimeout(()=>end(false),6500);
        el.onloadedmetadata = ()=>end(el.videoWidth>0 && el.videoHeight>0);
        el.onerror = ()=>end(false);
        el.preload='metadata'; el.muted=true; el.src=url;
      });
    } finally {
      el.onloadedmetadata = el.onerror = null;
      el.removeAttribute('src'); el.load(); URL.revokeObjectURL(url);
    }
  }
  function pointHeader(bytes,ext) {
    const text = new TextDecoder().decode(bytes);
    if (ext==='ply') {
      const h = text.split(/^end_header[ \t]*\r?$/mi);
      return h.length>1 && /^ply\s/i.test(h[0]) && /^format\s+(ascii|binary_little_endian|binary_big_endian)\s+/mi.test(h[0])
        && /^element\s+vertex\s+[1-9]\d*\s*$/mi.test(h[0])
        && ['x','y','z'].every(k=>new RegExp('^property\\s+\\w+\\s+'+k+'\\s*$','mi').test(h[0]))
        && h[1].length>1;
    }
    if (ext==='pcd') {
      const info = text.match(/^FIELDS?\s+(.+)$/mi)?.[1]?.toLowerCase().trim().split(/\s+/);
      return !!info && ['x','y','z'].every(k=>info.includes(k)) && /^(POINTS|WIDTH)\s+[1-9]\d*\s*$/mi.test(text)
        && /^DATA\s+(binary_compressed|binary|ascii)[ \t]*\r?\n[\s\S]+/mi.test(text);
    }
    const lines = text.split(/\r?\n/).map(s=>s.trim()).filter(s=>s && !s.startsWith('#'));
    if (lines.length && /^x[\s,]+y[\s,]+z\b/i.test(lines[0])) lines.shift();
    if (bytes.length===65536 && lines.length>1) lines.pop();
    return lines.length>0 && lines.slice(0,100).every(line=>{
      const a=line.split(/[\s,]+/);
      return a.length>=3 && a.slice(0,3).every(v=>v!=='' && Number.isFinite(Number(v)));
    });
  }
  // 按行计数，不拆出大批数组。兼容双引号转义、带换行的单元格和制表符导出。
  function csvError(text) {
    if (text.includes('\0')) return 'CSV 中含有无效字符。';
    let quoted=false,after=false,begin=true,nonempty=false,cols=1,width=0,rows=0,sep='';
    for(let i=0;i<=text.length;i++) {
      const c=i===text.length?'\n':text[i];
      if(quoted) {
        if(c==='"') {
          if(text[i+1]==='"') i++;
          else {quoted=false;after=true;}
        }
        continue;
      }
      if(c==='\n'||c==='\r') {
        if(nonempty||cols>1) {
          if(!width) width=cols;
          if(cols!==width) return 'CSV 第 '+(rows+1)+' 条记录的列数不一致。';
          rows++;
        }
        begin=true;after=false;nonempty=false;cols=1;
      } else if(c===sep||(!sep && (c===','||c===';'||c==='\t'))) {
        sep=c;cols++;begin=true;after=false;
      } else if(c==='"'&&begin) {
        quoted=true;begin=false;nonempty=true;
      } else if(c!==' ') {
        if(after||c==='"') return 'CSV 引号或分隔符有误。';
        begin=false;nonempty=true;
      }
    }
    if(quoted) return 'CSV 有未闭合的引号。';
    return rows>=2&&width>=2?'':'CSV 至少需要两列和两行记录。';
  }
  async function validate(blob,filename,category) {
    if (!(blob instanceof Blob) || !blob.size) return '文件为空，请重新选择。';
    if (blob.size>limit) return '单个文件不能超过 50 MB。';
    const ext = /\.([a-z0-9]+)$/i.exec(String(filename))?.[1].toLowerCase();
    if (!Object.hasOwn(formats,category) || !formats[category].includes(ext)) return '文件格式与数据目录不匹配。';
    try {
      const head = new Uint8Array(await blob.slice(0,category==='point'?65536:32).arrayBuffer());
      const sig = String.fromCharCode(...head.slice(0,32));
      if (photos.includes(ext)) {
        const ok=ext==='png'?sig.startsWith('\x89PNG\r\n\x1a\n'):ext==='webp'?sig.startsWith('RIFF')&&sig.slice(8,12)==='WEBP':sig.startsWith('\xff\xd8\xff');
        if (!ok) return '图片文件头与扩展名不符。';
        const bitmap = await createImageBitmap(blob);
        const valid=bitmap.width>0&&bitmap.height>0;
        bitmap.close();
        return valid?'':'未能读取图像尺寸。';
      }
      if(ext==='mp4'||ext==='webm') {
        if(ext==='mp4'?sig.slice(4,8)!=='ftyp':!sig.startsWith('\x1a\x45\xdf\xa3')) return '视频文件头与扩展名不符。';
        return await videoReadable(blob)?'':'浏览器无法读取视频，请检查文件和编码。';
      }
      if(category==='point') return pointHeader(head,ext)?'':'点云文件缺少有效的三维坐标或文件头。';
      const bytes = await blob.arrayBuffer();
      let text;
      try { text = new TextDecoder('utf-8',{fatal:true}).decode(bytes); }
      catch { text = new TextDecoder('gb18030',{fatal:true}).decode(bytes); }
      if(ext==='csv')return csvError(text);
      let data;
      try { data=JSON.parse(text); } catch { return 'JSON 解析失败，请检查格式。'; }
      return data && typeof data==='object' && (Array.isArray(data)?data.length:Object.keys(data).length)?'':'JSON 须包含非空对象或数组。';
    } catch {
      return photos.includes(ext)?'图片解码失败，请检查原始文件。':'文件读取失败，请检查格式与编码。';
    }
  }
  async function archive(id,blob){
    await (ready ||= start());
    if(!durable)throw Error('本机持久存储未启用，请先导出证据。');
    try{await transaction(['files'],'readwrite',s=>s('files').put(blob,id))}
    catch{throw Error('归档空间不足或不可写，请导出证据。')}
  }
  return {init,get persistent(){return durable},put,get,remove,digest,validate,archive};
}

async function dcLocalPoints(blob,filename) {
  // 本地文件仅在预览时转为查看器所需的 XYZI，不重写原件。
  const ext=String(filename).split('.').pop().toLowerCase();
  if(!['xyz','ply','pcd'].includes(ext)) throw Error('点云预览仅支持 XYZ、PLY 和 PCD。');
  if(!blob?.size || blob.size>50*1024*1024) throw Error('请选择非空且不超过 50 MB 的点云文件。');
  const limit=120000, decoder=new TextDecoder();
  const fields=[];
  let count=0,headerSize=0,binary=false,little=true,stride=0,columns=0;
  function integer(n,what){
    if(!Number.isSafeInteger(+n)||+n<1||+n>blob.size) throw Error('点云的'+what+'无效。');
    return +n
  }
  function field(name,size,getter,n=1){
    if(fields.length>=1024 || stride+size*n>1048576)throw Error('点云的字段数量或每点字节数异常。');
    fields.push({name:name.toLowerCase(),offset:stride,column:columns,getter});
    stride+=size*n; columns+=n;
  }
  if(ext!=='xyz'){
    // 单字节解码确保头部注释中的多字节字符不会改变后续二进制数据偏移量。
    const prefix=new TextDecoder('windows-1252').decode(await blob.slice(0,65536).arrayBuffer());
    const end=(ext==='ply'?/^end_header[ \t]*(?:\r\n|\n|\r)/im:/^DATA[ \t]+\S+[ \t]*(?:\r\n|\n|\r)/im).exec(prefix);
    if(!end)throw Error('缺少点云头部结束标记，或头部超出 64 KB。');
    headerSize=end.index+end[0].length;
    const lines=decoder.decode(await blob.slice(0,headerSize).arrayBuffer()).split(/\r\n?|\n/).map(t=>t.trim().split(/\s+/));
    if(ext==='ply'){
      const fmt=lines.find(a=>a[0]==='format')?.[1];
      if(lines[0][0]!=='ply'||!['ascii','binary_little_endian','binary_big_endian'].includes(fmt))throw Error('不支持此 PLY 编码。');
      binary=fmt!=='ascii';little=fmt!=='binary_big_endian';
      const types={
        char:[1,'getInt8'],uchar:[1,'getUint8'],short:[2,'getInt16'],ushort:[2,'getUint16'],
        int:[4,'getInt32'],uint:[4,'getUint32'],float:[4,'getFloat32'],double:[8,'getFloat64'],
        int8:[1,'getInt8'],uint8:[1,'getUint8'],int16:[2,'getInt16'],uint16:[2,'getUint16'],
        int32:[4,'getInt32'],uint32:[4,'getUint32'],float32:[4,'getFloat32'],float64:[8,'getFloat64']
      };
      for(const [key,type,name] of lines){
        if(key==='element'){
          if(count)break;
          if(type==='vertex')count=integer(name,'顶点数');
          else if(Number(name)!==0)throw Error('仅支持顶点在文件开头的 PLY 点云。');
        }else if(key==='property'&&count){
          if(!Object.hasOwn(types,type)||!name)throw Error('不支持此 PLY 顶点属性类型。');
          field(name,...types[type]);
        }
      }
      if(!count)throw Error('PLY 缺少顶点记录。');
    }else{
      const prop=key=>lines.find(a=>a[0].toUpperCase()===key)?.slice(1)||[];
      const fmt=prop('DATA')[0]?.toLowerCase();
      if(!['ascii','binary'].includes(fmt))throw Error('暂不支持压缩 PCD，请使用 ASCII 或未压缩二进制格式。');
      binary=fmt==='binary';
      count=integer(prop('POINTS')[0]??Number(prop('WIDTH')[0])*Number(prop('HEIGHT')[0]||1),'点数');
      const names=prop('FIELDS'),sizes=prop('SIZE'),types=prop('TYPE'),nums=prop('COUNT');
      for(let i=0;i<names.length;i++){
        const size=Number(sizes[i]||4),kind=(types[i]||'F').toUpperCase();
        if(!(['U','I'].includes(kind)&&[1,2,4].includes(size)||kind==='F'&&[4,8].includes(size)))throw Error('不支持此 PCD 字段类型或字节长度。');
        const getter=(kind==='F'?'getFloat':kind==='I'?'getInt':'getUint')+size*8;
        field(names[i],size,getter,integer(nums[i]||1,'字段分量数'));
      }
    }
  }
  const text=binary?'':await blob.slice(headerSize).text();
  let xyzTitle=false;
  function* rows(){
    const pattern=/[^\r\n]+/g;
    let match,first=true;
    while((match=pattern.exec(text))){
      const line=match[0].trim();
      if(!line||line[0]==='#')continue;
      if(first && ext==='xyz'){
        first=false;
        if(/^x[\s,]+y[\s,]+z\b/i.test(line)){
          xyzTitle=true;
          if(!fields.length)for(const name of line.split(/[\s,]+/))field(name,4,'getFloat32');
          continue
        }
      }
      yield line
    }
  }
  if(ext==='xyz'){
    for(const unused of rows())count++;
    if(!count)throw Error('XYZ 文件中没有有效点。');
    if(!xyzTitle)for(const axis of ['x','y','z','intensity'])field(axis,4,'getFloat32');
  }
  const xyz=['x','y','z'].map(k=>fields.find(f=>f.name===k));
  if(xyz.some(f=>!f))throw Error('点云缺少 X、Y 或 Z 坐标字段。');
  const intensity=fields.find(f=>['intensity','reflectance','reflectivity','scalar_intensity','i'].includes(f.name));
  if(binary&&blob.size-headerSize<count*stride)throw Error('二进制点云长度小于头部声明的点数。');
  const n=Math.min(count,limit),coords=new Float64Array(n*4),lo=[Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity];
  let sampled=0,peak=0;
  function add(x,y,z,i){
    if(!Number.isFinite(x)||!Number.isFinite(y)||!Number.isFinite(z))return;
    if(Math.max(Math.abs(x),Math.abs(y),Math.abs(z))>1e38)throw Error('点云坐标超出可显示范围。');
    const pos=sampled++*4;
    coords[pos]=x;coords[pos+1]=y;coords[pos+2]=z;
    coords[pos+3]=Number.isFinite(i)?Math.max(0,i):NaN;
    if(Number.isFinite(i))peak=Math.max(peak,i);
    for(let j=0;j<3;j++){
      lo[j]=Math.min(lo[j],coords[pos+j]);
      hi[j]=Math.max(hi[j],coords[pos+j]);
    }
  }
  // 按输入记录号均匀抽取，保留首尾。ASCII 文件逐行扫描，不构建整份行数组。
  const nth=k=>n===1?0:Math.round(k*(count-1)/(n-1));
  if(binary){
    const view=new DataView(await blob.slice(headerSize).arrayBuffer());
    const value=(base,f)=>view[f.getter](base+f.offset,little);
    for(let k=0;k<n;k++){
      const base=nth(k)*stride;
      add(value(base,xyz[0]),value(base,xyz[1]),value(base,xyz[2]),intensity?value(base,intensity):NaN);
    }
  }else{
    let j=0,k=0,target=0;
    for(const row of rows()){
      if(j===target){
        if(row.length>1048576)throw Error('点云单行过长，请检查换行格式。');
        const parts=row.split(/[\s,]+/,columns);
        add(+parts[xyz[0].column],+parts[xyz[1].column],+parts[xyz[2].column],intensity?+parts[intensity.column]:NaN);
        if(++k===n)break;
        target=nth(k);
      }
      j++
    }
    if(k<n)throw Error('点云记录不完整，实际点数小于头部声明值。');
  }
  if(!sampled)throw Error('没有可显示的有效三维坐标。');
  const centers=lo.map((v,j)=>(v+hi[j])/2),size=Math.max(...hi.map((v,j)=>v-lo[j]));
  // 和原查看器的投影中心一致。只对超出视锥或过小的样本做等比缩放。
  const scale=size>90?60/size:size>0&&size<0.5?10/size:1;
  const viewerCenter=[21,3.3,1.8],out=new DataView(new ArrayBuffer(sampled*16));
  for(let k=0;k<sampled;k++){
    for(let j=0;j<3;j++)out.setFloat32(k*16+j*4,(coords[k*4+j]-centers[j])*scale+viewerCenter[j],true);
    const v=coords[k*4+3];
    const i=!Number.isFinite(v)?128:peak<=1?v*255:peak>255?v/peak*255:v;
    out.setFloat32(k*16+12,i,true);
  }
  const bytes=new Uint8Array(out.buffer),chunks=[];
  for(let j=0;j<bytes.length;j+=16384)chunks.push(String.fromCharCode(...bytes.subarray(j,j+16384)));
  return {encoded:btoa(chunks.join('')),count,sampled}
}
// 03 复用 01 热像和点云；二维温度矩阵的行列标注自 1 起算。
let dcThermalRecord;
function dcThermal(){
  if(dcThermalRecord)return dcThermalRecord;
  const raw=window.dashHeatValues(),i=raw.indexOf(Math.max(...raw));
  const matrix=Array.from({length:24},(_,r)=>raw.slice(r*32,(r+1)*32));
  return dcThermalRecord={src:window.dashHeatThumb(),matrix,peak:{row:1+Math.floor(i/32),col:1+i%32,value:raw[i]}};
}

// 内嵌样本本身即为小端 float32 XYZI。导出时保留原始坐标、反射强度和原始顺序，
// 不套用三维查看器为方便观察添加的中心偏移。
const dcCloudCache=new Map();
function dcCloud(version='v2'){
  const stride=/^v?1$/i.test(String(version))?4:1;
  if(dcCloudCache.has(stride))return dcCloudCache.get(stride);
  const source=JSON.parse(document.getElementById('cloud-data').textContent);
  const encoded=typeof source==='string'?source:source.pcd;
  const b64=encoded.slice(encoded.indexOf(',')+1);
  const rawLength=b64.length/4*3-(b64.endsWith('==')?2:b64.endsWith('=')?1:0);
  if(!rawLength||rawLength%16)throw Error('点云样本格式错误');
  const count=Math.ceil(rawLength/16/stride);
  const header=`ply\nformat binary_little_endian 1.0\ncomment Offline XYZI sample, stride ${stride}\nelement vertex ${count}\nproperty float x\nproperty float y\nproperty float z\nproperty float intensity\nend_header\n`;
  let payload,blob;
  function getBytes(){
    if(!payload){
      const raw=atob(b64);
      payload=new Uint8Array(count*16);
      for(let offset=0,j=0;offset<raw.length;offset+=stride*16)
        for(let c=0;c<16;c++)payload[j++]=raw.charCodeAt(offset+c);
    }
    return payload;
  }
  function getBlob(){return blob??=new Blob([header,getBytes()],{type:'application/octet-stream'})}
  const record={count,bytes:header.length+count*16,get blob(){return getBlob()},getBlob,getBytes};
  dcCloudCache.set(stride,record);
  return record;
}
window.dcCloudInputV1=()=>{
  const data=dcCloud(1).getBytes();
  let raw='';
  for(let i=0;i<data.length;i+=8192)raw+=String.fromCharCode(...data.subarray(i,i+8192));
  return btoa(raw);
};

const dcPanelImages=new Map();
function dcCabinet(kind='meter'){
  if(dcPanelImages.has(kind))return dcPanelImages.get(kind);
  const lamp=kind==='lamp',canvas=document.createElement('canvas'),W=canvas.width=960,H=canvas.height=540;
  const c=canvas.getContext('2d');
  const pi=Math.PI,tau=pi*2;
  const stops=(g,arr)=>{arr.forEach((v,i)=>Array.isArray(v)?g.addColorStop(v[0],v[1]):g.addColorStop(i/(arr.length-1),v));return g};
  const linear=(x,y,u,v,...colors)=>stops(c.createLinearGradient(x,y,u,v),colors);
  const radial=(u,v,w,x,y,r,...colors)=>stops(c.createRadialGradient(u,v,w,x,y,r),colors);
  function box(x,y,w,h,r,color,edge,line=1){
    c.beginPath();c.roundRect(x,y,w,h,r);c.fillStyle=color;c.fill();
    if(edge){c.lineWidth=line;c.strokeStyle=edge;c.stroke()}
  }
  function disk(x,y,r,col,edge,line=1){
    c.beginPath();c.arc(x,y,r,0,tau);c.fillStyle=col;c.fill();
    if(edge){c.lineWidth=line;c.strokeStyle=edge;c.stroke()}
  }
  function label(s,x,y,sz,col,weight=500,align='center',font='"Microsoft YaHei",sans-serif'){
    c.textAlign=align;c.textBaseline='middle';c.font=`${weight} ${sz}px ${font}`;c.fillStyle=col;c.fillText(s,x,y);
  }
  function shadow(color,blur,dy,draw){
    c.save();c.shadowColor=color;c.shadowBlur=blur;c.shadowOffsetY=dy;draw();c.restore();
  }
  function screw(x,y,rot=0,r=9){
    c.save();c.translate(x,y);
    disk(0,1.5,r+2.7,'#8f9aa4');disk(0,0,r+2.3,'#080e10');
    disk(0,0,r,linear(-r,-r,r,r,'#475155','#e8ebed','#a8b2b8','#57656c','#182123'));
    disk(0,0,r-2,linear(0,-r,0,r,'#cdd1d5','#465358'));
    c.rotate(rot);
    for(let i=0;i<2;i++){
      box(-r*.72,-r*.135+1,r*1.44,r*.27,.5,'#bdc2c3');
      box(-r*.72,-r*.135,r*1.44,r*.27,.5,'#131a1e');
      c.rotate(pi/2);
    }
    c.restore();
  }
  // 柜门、折边及拉丝面板
  box(0,0,W,H,0,linear(0,0,0,H,'#2c3941','#0f151a','#434f56'));
  box(20,16,920,508,12,linear(60,0,730,H,'#909ea9','#485660','#26313a','#4b5860','#1a2126'),'#0b1115',3);
  box(24,20,912,500,10,linear(120,0,800,510,'#53616a','#3b4851','#36434d','#283640','#3a474e'),'#3b4a55');
  box(35,32,890,104,5,'#16222873','#ffffff11');
  for(let x of [51,909])for(let y of [53,485])screw(x,y,x*.015+y*.001);
  box(87,61,7,48,2,'#d2b359');
  label(lamp?'配电柜 · 状态指示灯':'配电柜 · 数字仪表',116,86,29,'#f3f6f7',600,'left');
  label('右洞 146 m',865,85,23,'#d2dce1',500,'right');
  box(76,134,808,2,0,'#07131993');box(76,136,808,1,0,'#dbe9f02e');
  // 设备固定标签
  function plaque(x,title,code){
    box(x-99,369,198,53,4,'#101b22','#67727b');
    box(x-96,372,192,47,3,linear(x,371,x,419,'#38454d','#202b30','#263338'),'#131c23');
    label(title,x,396,23,'#e4eaec',600);
    screw(x-82,396,.3,4.2);screw(x+82,396,-.5,4.2);
    label(code,x,344,15,'#bfcbd0',600,'center','Consolas,monospace');
  }
  // 通过七段数码显示图形还原表头，不依赖额外字体。
  const segs=['abcdef','bc','abdeg','abcdg','bcfg','acdfg','acdefg','abc','abcdefg','abcdfg'];
  function digit(n,x,y,hue){
    const active=segs[n]||'';
    c.save();c.translate(x,y);c.transform(1,0,-.055,1,0,0);
    [['a',0,0,0],['g',0,31,0],['d',0,62,0],['b',31,0,1],['c',31,31,1],['e',0,31,1],['f',0,0,1]].forEach(([key,dx,dy,t])=>{
      c.save();c.translate(dx,dy);if(t)c.rotate(pi/2);
      const on=active.includes(key);
      c.beginPath();c.moveTo(1,0);c.lineTo(4.5,-3.5);c.lineTo(26.5,-3.5);c.lineTo(30,0);
      c.lineTo(26.5,3.5);c.lineTo(4.5,3.5);c.closePath();
      if(on){c.shadowBlur=10;c.shadowColor=hue}
      c.fillStyle=on?hue:'#49252865';c.fill();c.restore();
    });
    c.restore();
  }
  function meter(x,title,code,value,unit,hue){
    c.save();c.translate(x,242);
    shadow('#000b',19,10,()=>box(-123,-78,246,158,10,'#0a0e11'));
    box(-122,-79,244,156,10,linear(0,-79,0,76,'#68747b','#1d2428','#080b0d'),'#0c1012',2);
    box(-118,-73,236,145,7,linear(-118,-73,118,64,'#343a3d','#1a1f21','#2e3333'),'#2d353c');
    box(-104,-58,208,117,5,'#090e10','#363d40',2);
    box(-100,-55,200,109,4,linear(0,-58,0,58,'#151719','#0c0e10','#151819'));
    for(const dx of [-111,111])for(const dy of [-65,64])screw(dx,dy,dx*.001+dy*.002,3.7);
    const numeric=value.replace('.','');
    const start=numeric.length===2?-31:-75;
    for(let i=0;i<3;i++)digit(' ', -75+i*44,-32,hue);
    for(let i=0;i<numeric.length;i++)digit(numeric[i],start+i*44,-32,hue);
    if(value.includes('.'))shadow(hue,8,0,()=>disk(start+44*(value.indexOf('.')-1)+36,30,3.5,hue));
    label(unit,77,13,24,'#e7ecea',600);
    c.save();c.beginPath();c.roundRect(-100,-55,200,109,4);c.clip();
    c.fillStyle=linear(-63,-47,16,68,'#d9edf535','#d9edf500');
    c.beginPath();c.moveTo(-102,-57);c.lineTo(136,-57);c.lineTo(-116,46);c.fill();
    c.fillStyle=linear(70,-52,45,50,'#ffffff0c','#ffffff00');
    c.beginPath();c.moveTo(62,-58);c.lineTo(105,-58);c.lineTo(105,57);c.lineTo(17,57);c.fill();
    c.restore();c.restore();
    plaque(x,title,code);
  }
  function light(x,title,code,on,hue){
    c.save();c.translate(x,246);
    const rim=c.createConicGradient(-pi/2,0,0);
    stops(rim,['#b7c1c7','#53616b','#e7edf0','#36444a','#829197','#d2d9db','#39464b','#94a2a7','#f2f5f5','#53616b','#b7c1c7']);
    shadow('#020406e6',18,9,()=>disk(0,0,83,'#080e12'));
    disk(0,0,82,linear(-30,-82,26,82,'#819199','#334147','#0d151a'));
    disk(0,0,79,'#18232b','#12191f');
    for(let i=0;i<96;i++){
      c.rotate(tau/96);box(-1.2,-79,2.4,5,1,'#7f898d85');
    }
    disk(0,0,74,rim,'#0b1319',2);disk(0,0,66,'#121a20','#4b5963');
    disk(0,0,62,'#0d1417','#5b666a');
    if(on)disk(0,0,131,radial(0,0,5,0,0,131,'#00fd8b99','#0ce7785b','#0ce7780c','#0ce77800'));
    const lens=on?['#edffe6','#75ff9d','#08ed74','#03b455','#006239']:hue==='red'?['#903338','#70242c','#54151d','#370d10','#180608']:['#926021','#79501f','#59391a','#39230d','#160f07'];
    disk(0,0,59,radial(-9,-13,0,0,0,64,...lens));
    c.save();c.beginPath();c.arc(0,0,59,0,tau);c.clip();
    for(let i=0;i<2;i++){
      c.rotate(i?pi/2:pi/4);
      for(let j=-56;j<59;j+=6){
        box(-61,j,122,1,0,'#23100828');box(-61,j+2,122,.8,0,'#ffe9d315')
      }
    }
    c.restore();
    for(let r=6;r<=59;r+=4){
      disk(0,0,r,'#0000','#1004073d',1.1);
      disk(0,0,r+1,'#0000','#ffffff26',.9);
    }
    disk(0,0,59,radial(-22,-27,0,0,-12,55,'#ffffff47','#ffffff04','#0000'));
    c.fillStyle=linear(-11,-53,-8,-18,'#ffffffa8','#ffffff08');
    c.beginPath();c.ellipse(-10,-33,37,14,-.36,0,tau);c.fill();
    c.fillStyle='#ffffff97';c.beginPath();c.ellipse(-29,-39,12,3,-.42,0,tau);c.fill();
    if(on)disk(0,0,72,radial(0,0,3,0,0,72,'#ddffad80','#13ff8e40','#18f98600'));
    c.restore();
    plaque(x,title,code);
  }
  if(lamp){
    light(208,'运行','HL1',true,'green');light(480,'故障','HL2',false,'red');light(752,'备用','HL3',false,'amber');
  }else{
    meter(208,'柜内温度','PT1','36.5','℃','#ff7047');
    meter(480,'电压','PV1','220','V','#ff593f');
    meter(752,'电流','PA1','5.6','A','#ff7549');
  }
  for(let k=0;k<9;k++){
    const x=80+35*k;
    box(x,469,29,7,3,'#78838a');box(x,468,29,7,3,'#10191d');box(x+1,469,27,3,2,'#050a0d');
  }
  label('TRON1-01',692,473,20,'#b9c6cd',600,'right','Consolas,monospace');
  box(725,452,150,42,4,'#423824','#baa36b');
  label('离线模拟',800,475,21,'#ffdf95',600);
  // 模拟采集时的镜头暗角和细颗粒。固定序列确保重复下载内容稳定。
  box(0,0,W,H,0,radial(450,210,90,480,270,612,'#00000000','#0010200b','#01080f52'));
  const frame=c.getImageData(0,0,W,H);
  let seed=331;
  for(let i=0;i<frame.data.length;i+=4){
    seed=(1664525*seed+1013904223)>>>0;
    const noise=((seed>>>24)-128)/55;
    for(let j=0;j<3;j++)frame.data[i+j]+=noise;
  }
  c.putImageData(frame,0,0);

const src=canvas.toDataURL('image/png');dcPanelImages.set(kind,src);return src;
}

async function dcDetect(host,first,onBack){

// 04 工作台只保留对统一目录的引用。每次推理单独留档，复核意见追加保存。
const one=s=>host.querySelector(s),all=s=>Array.from(host.querySelectorAll(s));
const lib=()=>records.filter(actionable), find=r=>r&&records.find(f=>identity(f)===r.uid), pic=r=>r?.kind==='image',isArr=r=>r?.category==='heat'&&!pic(r);
const ai=state.ai04??={runs:[],disabled:{},name:'',prefs:{reference:28.8,threshold:15}};
const logs=ai.runs,latest=(r,key)=>logs.find(x=>x.uid===identity(r)&&(!key||key===x.key));
const models={
 structure:typeof aiStructureInfo!=='undefined'?aiStructureInfo:{},meter:typeof aiMachineInfo!=='undefined'?aiMachineInfo.meter:{},
 lamp:typeof aiMachineInfo!=='undefined'?aiMachineInfo.lamp:{},heat:typeof aiVisionInfo!=='undefined'?aiVisionInfo.heat:{},
 enhance:typeof aiVisionInfo!=='undefined'?aiVisionInfo.enhance:{}
};
const modules={desk:['检测工作台','ixdashboard'],enhance:['图像增强','aiTune'],structure:['结构病害检测','aiCrack'],meter:['仪表智能识别','dcMeter'],lamp:['指示灯识别','aiLamp'],heat:['红外热像分析','dcHeat'],pair:['多模态对照','aiPair'],results:['检测结果','ixlist'],review:['人工复核','aiReview'],models:['模型管理','aiChip']};

const title=k=>modules[k]?.[0]||'',ic=k=>modules[k][1],pct=n=>Number.isFinite(n)?(100*n).toFixed(1)+'%':'—';
const shortKey=k=>({structure:'结构病害',meter:'数字仪表',lamp:'指示灯',heat:'红外测温',enhance:'图像增强'})[k];
const clean=v=>String(v??'').trim(),tag=(s,t='mint')=>badge(s,t),statusTag=s=>tag(s||'待检测',s==='待复核'?'amber':s==='已归档'?'blue':!s||s==='待检测'?'gray':'mint');
const b=(key,caption,ico='',style='',more='')=>`<button type="button" data-ai="${esc(key)}" class="dc-btn ${style}" ${more}>${ico?icon(ico):''}${esc(caption)}</button>`;
const seg=(list,selected)=>`<div class="dc-seg">${list.map(([k,v])=>b(k,v,'',selected===k?'active':'')).join('')}</div>`;
const tool=(k,ico,title)=>b(k,'',ico,'quiet',`title="${esc(title)}" aria-label="${esc(title)}"`);
const lines=rows=>`<dl class="ai-lines">${rows.map(([l,v])=>`<div><dt>${esc(l)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>`;
const choice=(list,current)=>list.map(([k,v])=>`<option value="${esc(k)}" ${String(k)===String(current)?'selected':''}>${esc(v)}</option>`).join('');
const card=(h,body,cls='')=>`<section class="dc-card ${cls}">${h}${body}</section>`;
const panel=(ico,caption,actions='')=>head(ico,`<span>${esc(caption)}</span>`,actions);
const placeholder=text=>`<div class="ai-empty">${icon('ixfolder')}<strong>${esc(text)}</strong>${b('go:desk','检测工作台','ixdashboard','quick')}</div>`;
const defParams=()=>({light:32,denoise:25,sharp:42,contrast:32}),zero=()=>({light:0,denoise:0,sharp:0,contrast:0});
const sourceTitle=r=>r.sim?'结构合成样本':`${r.site} · ${r.tube} ${r.meter} m`;
const modeOf=r=>r?.category==='heat'?'heat':r?.category==='machine'?(/灯|LED/i.test(r.file)?'lamp':'meter'):'structure';
const accepts=(r,key)=>r&&actionable(r)&&(key==='desk'||(key==='heat'?r.category==='heat':pic(r)&&(key==='enhance'||r.category!=='heat')));
const preferred={structure:example,meter:'MTR-2026-0001',lamp:'LED-2026-0001',heat:'IR-2026-0001',enhance:example};
const ideal=(key)=>lookup(preferred[key])||lib().find(r=>accepts(r,key)&&modeOf(r)===key);
const recent=r=>logs.find(x=>x.uid===identity(r));
const status=r=>analysis(r)?.status||'待检测';
const reviewOf=x=>x?.checks?.at(-1);
const summaryOf=x=>reviewOf(x)?.conclusion||x?.summary||'';
let page='desk',row=first,mode=modeOf(first),item=first&&recent(first),view='source',zoom=1,dx=0,dy=0,split=50,showMarks=true;
let raw=null,src='',matrix=null,matRecord=null,loadError='',params=zero(),output=null,enhanced=null,roi=null,field=0,draw='',annotation=null;
let ref=ai.prefs.reference,threshold=ai.prefs.threshold,historyFilter='',filterKind='',term='',openRecord=null,chosenModel='structure',pairV,pairT;
let epoch=0,stopped=false,pendingRun=false,release=new Set(),abort=new AbortController(),resize=null,raf=0,drag=null;
const inLibrary=r=>r&&records.some(v=>identity(v)===identity(r));
const track=(el,key,fn,opt={})=>el.addEventListener(key,fn,{...opt,signal:abort.signal});
const small=(s,c='')=>`<small class="${c}">${esc(s)}</small>`;

function pickEdge(r,key){
 if(!r)return {};
 if(r.edge)return {title:r.edge,sub:'随文件上传的初检记录'};
 if(r.id===example)return {title:'疑似衬砌裂缝',score:.916,sub:'机器人初检 · 原包样例',box:{x:.4,y:.22,w:.18,h:.55,label:'疑似裂缝',score:.916}};
 if(r.sim)return {title:'合成样本',sub:'用于验证结构病害识别，无现场点位'};
 if(r.local)return {title:'未上传初检结论',sub:'用户导入 · 由中台独立分析'};
 const raw=records.find(q=>q.task===r.task&&q.subtype==='仪表原始读数')?.payload;
 if(r.category==='machine'&&raw){
  if(modeOf(r)==='lamp')return {title:`运行灯${raw.运行灯} · 故障灯${raw.故障灯} · 备用灯${raw.备用灯}`,sub:'TRON1 机柜状态回执 · 模拟图像'};
  return {title:`${raw['温度 (℃)']} ℃　${raw['电压 (V)']} V　${raw['电流 (A)']} A`,sub:'TRON1 仪表读数 · 模拟图像'};
 }
 if(r.category==='heat')return {title:'峰值 41.6 ℃ · 热像留证',sub:'端侧温度矩阵 32 × 24 · 未触发报警'};
 return {title:'通行画面抓拍',sub:'未上报结构异常'};
}
const mname=k=>models[k]?.name||shortKey(k);
const version=k=>models[k]?.version||'';
const formatTime=x=>x?.slice(5,16)||'—';
const canvasOf=data=>{const c=document.createElement('canvas');c.width=data.width;c.height=data.height;c.getContext('2d').putImageData(data,0,0);return c};
const rowURL=async r=>{if(r.src)return r.src;const url=URL.createObjectURL(r.archivedImage||await read(r));if(stopped){URL.revokeObjectURL(url);return ''}release.add(url);return url};
const free=()=>{for(const url of release)URL.revokeObjectURL(url);release.clear()};
const matrixFor=r=>r?.archivedImage?null:isArr(r)?r:r?.thermal?lookup('TMP-2026-0001'):lib().find(m=>isArr(m)&&m.local&&m.task===r.task&&m.meter===r.meter&&m.time===r.time&&m.device===r.device);
const matrixOf=async r=>r.thermal?dcThermal().matrix:aiReadMatrix(await (await read(r)).text());
async function decode(r,source){
 let mat=null,m=matrixFor(r),url='';
 if(r.category==='heat'&&m){
  mat=await matrixOf(m);
  if(!pic(r))url=r.thermal?dcThermal().src:aiHeatMap(mat).toDataURL()
 }
 url=url||source||await rowURL(r);
 const img=new Image();img.src=url;
 try{await img.decode()}catch{throw Error('无法解码这份影像，请更换数据。')}
 const c=document.createElement('canvas'),ratio=Math.min(1,1600/Math.max(img.naturalWidth,img.naturalHeight));
 c.width=Math.max(1,Math.round(img.naturalWidth*ratio));c.height=Math.max(1,Math.round(img.naturalHeight*ratio));
 const ctx=c.getContext('2d');ctx.drawImage(img,0,0,c.width,c.height);
 return {url,data:ctx.getImageData(0,0,c.width,c.height),mat,m}
}
function keepLog(x){
 const c=reviewOf(x);
 const record={status:x.status==='已归档'?'已复核':x.status,at:c?.time||x.at,note:c?.note||'',conclusion:summaryOf(x),run:x.id,model:x.model,archived:!!x.archived,reviewer:c?.name||'',action:c?.action||''};
 for(const uid of [x.uid,x.peer].filter(Boolean)){
  if(logs.find(k=>k.uid===uid||k.peer===uid)===x)state.analyses[uid]=record
 }
 commit()
}
function formatErr(err){return err?.message||'无法完成操作，请检查所选数据。'}
function error(err){
 if(stopped)return;
 const o=one('.ai-error');if(o)o.textContent=formatErr(err);else note(formatErr(err),4300)
}
function replaceHistory(){
 try{history.replaceState({layer:'detect',image:row?.id},'','#detect')}catch{}
}
async function selectSource(r,key='desk',existing=null,stay=false){
 const seq=++epoch;free();cleanupView();loadError='';src='';raw=matrix=matRecord=null;
 row=r;page=key;mode=(key==='desk'||key==='review')?(existing?.key||(r?.local?recent(r)?.key:null)||modeOf(r)):key;
 item=existing||(r&&latest(r,mode))||null;
 if(!existing&&r&&mode==='heat')item=logs.find(x=>x.peer===identity(r)||x.uid===identity(r))||null;
 params=key==='enhance'?defParams():item?.params?{...item.params}:zero();enhanced=output=null;
 roi=item?.roi||null;field=item?.field||0;draw='';annotation=null;showMarks=true;
 ref=item?.reference??ai.prefs.reference;threshold=item?.threshold??ai.prefs.threshold;
 view=key==='enhance'?'compare':item?.enhanced?'process':'source';split=50;resetPan();replaceHistory();
 if(!r){if(existing){row=existing.record;loadError='原始文件已移除或已切换演练。可查阅检测与复核记录。'}paint();return}
 if(!stay&&!one('.ai-board'))host.innerHTML=side()+`<div class="ai-empty">${icon('scan')}正在读取数据…</div>`;
 try{
  const decoded=await decode(r);
  if(stopped||seq!==epoch)return;
  raw=decoded.data;src=decoded.url;matrix=decoded.mat;matRecord=decoded.m;
  if(!stay&&!r.archivedImage){logCall(r,0);if(matRecord&&matRecord.id!==r.id)logCall(matRecord,0)}
  if(key==='enhance'||item?.enhanced)compute()
 }catch(e){if(seq!==epoch||stopped)return;loadError=formatErr(e)}
 if(seq===epoch&&!stopped)paint()
}


function compute(){
 if(!raw)return;
 output=aiEnhance(raw,params);
 enhanced=canvasOf(output.image);
}
function checkEnabled(k){
 if(ai.disabled[k])throw Error(title(k)+'已停用，请先在「模型管理」中启用。')
}
function infer(r,k,data,mat,opts={}){
 checkEnabled(k);
 const start=performance.now(),snap={...zero(),...opts.params},enh=Object.values(snap).some(Boolean);
 if(enh)checkEnabled('enhance');
 const input=enh?aiEnhance(data,snap).image:data;
 let out;
 if(k==='structure')out=aiStructure(input,{threshold:ai.prefs.minScore??.73});
 else if(k==='heat'){
  if(!mat)throw Error('没有对应的温度矩阵。请先选择 CSV 或 JSON 格式的摄氏度矩阵。');
  out=aiHeat(mat,{reference:opts.ref??ai.prefs.reference,threshold:opts.threshold??ai.prefs.threshold})
 }else out=aiMachine(input,k,{roi:opts.roi,field:opts.field});
 const ms=Math.round(performance.now()-start);
 const maxScore=out.score||Math.max(0,...out.boxes.map(b=>b.score||0))||null;
 const id='JC-'+beijing().slice(2,10).replace(/-/g,'')+'-'+String(logs.length+1).padStart(3,'0');
 const peer=r.thermal?lookup(pic(r)?'TMP-2026-0001':'IR-2026-0001'):null;
 const x={id,uid:identity(r),peer:peer&&identity(peer),record:meta(r),matrixId:opts.m?.id||null,key:k,at:beijing(),ms,model:mname(k),version:version(k),params:snap,enhanced:enh,roi:opts.roi,field:opts.field,initial:pickEdge(r,k),minScore:k==='structure'?ai.prefs.minScore??.73:null,...out,score:maxScore||null,checks:[],status:'待复核'};
 logs.unshift(x);keepLog(x);return x
}
function inputs(){
 const refEl=one('[name=reference]'),limit=one('[name=threshold]');
 if(refEl&&limit){if(!refEl.reportValidity()||!limit.reportValidity())return false;ref=Number(refEl.value);threshold=Number(limit.value)}
 return true
}
async function run(){
 if(!inputs()||!row||!raw||pendingRun)return;
 const seq=epoch;pendingRun=true;
 try{
  const el=one('[data-ai="run"]');
  if(el){el.disabled=true;el.textContent='分析中…'}
  await new Promise(res=>setTimeout(res,55));
  if(stopped||epoch!==seq)return;
  const k=mode==='enhance'?modeOf(row):mode;
  const isEnhance=page==='enhance';
  const set=mode==='structure'&&view!=='source'||isEnhance?params:zero();
  item=infer(row,k,raw,matrix,{params:set,roi,field,ref,threshold,m:matRecord});
  if(isEnhance){page=k;mode=k}
  draw='';showMarks=true;view=item.enhanced?'process':'source';if(item.enhanced)compute();
  resetPan();paint()
 }finally{pendingRun=false;if(!stopped&&seq===epoch&&one('[data-ai="run"]:disabled'))paint()}
}
const suitable=r=>r&&actionable(r)&&(!isArr(r)||r.local)&&!(pic(r)&&r.category==='heat'&&!matrixFor(r))&&!ai.disabled[modeOf(r)];
function batchList(){return lib().filter(r=>row?.task&&row.task===r.task&&suitable(r)&&status(r)==='待检测')}
async function batch(){
 const list=batchList(),seq=epoch;
 if(pendingRun||!list.length)return;
 pendingRun=true;
 let n=0,errs=[];
 try{
  for(let i=0;i<list.length;i++){
   const r=list[i];
   const line=one('.ai-dialog .ai-error');if(line)line.textContent=`正在分析 ${i+1} / ${list.length}　${r.file}`;
   try{
    const {data,mat,m}=await decode(r);
    if(stopped||seq!==epoch)return;
    if(status(r)!=='待检测')continue;
    logCall(r,0);infer(r,modeOf(r),data,mat,{m});n++
   }catch(e){errs.push(r.file+'　'+formatErr(e))}
  }
  if(stopped||seq!==epoch)return;
  hidePopup();historyFilter='';term=row.task;filterKind='';pendingRun=false;go('results',true);
  if(errs.length)popup('部分数据未分析',`<p>已完成 ${n} 项</p>${errs.map(e=>`<p>${esc(e)}</p>`).join('')}`);
  else note(`已生成 ${n} 条检测记录，可逐条复核。`)
 }finally{pendingRun=false}
}
function side(){
 return `<aside class="dc-nav"><div class="dc-brand"><i>04</i>智能检测</div><nav aria-label="智能检测功能">${Object.entries(modules).map(([k,[label,ico]])=>{
 const n=k==='results'?logs.length:k==='review'?logs.filter(x=>x.status==='待复核').length:0;
 return `${k==='enhance'?'<div class="dc-label">影像分析</div>':k==='results'?'<div class="dc-label">结果管理</div>':''}<button data-ai="go:${k}" ${page===k?'aria-current="page"':''}>${icon(ico)}${label}${n?`<em>${n}</em>`:''}</button>`}).join('')}</nav>
 <button class="dc-local" data-ai="go:models">${icon('aiChip')}<span>本地分析引擎<small>${Object.keys(models).filter(k=>!ai.disabled[k]).length} / 5 已启用</small></span></button></aside>`
}
function header(extra='',caption=''){
 return `<div class="ai-header"><div><h2>${esc(title(page))}</h2>${caption?`<span class="ai-path">${esc(caption)}</span>`:''}</div><div>${extra}${b('back','返回数据中心','ixleft','quiet','data-det="back"')}</div></div>`
}
const statusOf=x=>x?.status||'待检测';
function stageHeader(){
 const ops=raw&&(page==='enhance'||mode==='structure')?seg([['view:source','原图'],['view:process','增强'],['view:compare','对比']],'view:'+view):'';
 return panel(pic(row)?'dcImage':'dcHeat',row.file,ops||small(row.id))
}
function inputChoice(){
 return b('pick','选择数据','dcDb','')+(page==='desk'?b('batch','批量检测','aiBatch','quick',!batchList().length?'disabled title="同任务下没有待检测数据"':''):'')
}
const tone=k=>k==='structure'?'#ffba64':k==='heat'?'#ff916b':'#4af0d4';
function art(){
 if(loadError||!src)return `<div class="ai-empty">${icon('ixwarn')}<strong>${esc(loadError||'未选择数据')}</strong>${b('pick','选择数据','dcDb')}</div>`;
 return `<div class="ai-stage"><div class="ai-art dt-art">
 <img class="ai-raw dt-raw" draggable="false" alt="${esc(row.file)}" src="${esc(src)}">
 <div class="ai-adjust"></div><div class="ai-tags"></div><div class="ai-check"></div><div class="ai-marker"></div>
 <div class="ai-slide" tabindex="0" role="slider" aria-label="对比分界线" aria-valuemin="0" aria-valuemax="100" aria-valuenow="50" hidden><span>‹ ›</span></div>
 </div>
 <span class="ai-corner">${esc(row.sim?'合成样本':row.id)}</span>
 <div class="ai-probe" hidden></div>
 </div>`
}
function tools(){
 return `<div class="ai-toolbar"><div>${tool('minus','aiMinus','缩小')}<span class="ai-zoom">${Math.round(zoom*100)}%</span>${tool('plus','aiPlus','放大')}${tool('fit','aiFit','适应窗口')}${tool('full','full','大图查看')}</div>
 <div>${page==='enhance'?b('saveImage','导出增强图','ixdown','quiet'):b('original',row.archivedImage?'归档图像':'原始文件','ixdown','quiet')}
 <label><input type="checkbox" name="marks" ${showMarks?'checked':''}>显示标注</label></div></div>`
}
function stageCard(extra=''){
 return card(stageHeader(),art()+(src?tools():'')+extra,'ai-source')
}
function orderSources(){
 const keys=[example,preferred.meter,preferred.lamp,preferred.heat,'IMG-2026-0002','SIM-LEAK-01','SIM-SPALL-01'];
 const rank=r=>keys.includes(r.id)?keys.indexOf(r.id):99;
 let list=lib().filter(r=>!r.thermal||pic(r)||row?.id===r.id);
 list.sort((a,b)=>rank(a)-rank(b));if(row&&list.findIndex(t=>t.id===row.id)>4)list=[row,...list.filter(x=>x.id!==row.id)];
 return list
}
function film(){
 const items=orderSources();
 const names={'IMG-2026-0001':'衬砌裂缝','IMG-2026-0002':'道路抓拍','MTR-2026-0001':'机柜仪表','LED-2026-0001':'指示灯','IR-2026-0001':'红外热像','SIM-LEAK-01':'渗漏水样本','SIM-SPALL-01':'剥落样本'};
 return card(panel('layers','检测数据',b('pick',`数据中心 · ${lib().length} 份可选`,'','link')+tool('prev','ixleft','向前翻阅')+tool('more','ixright','向后翻阅')),`<div class="ai-filmstrip">${items.map(r=>`<button class="ai-shot ${row?.id===r.id?'is-on':''}" data-ai="choose:${r.id}" title="${esc(r.file)}">${r.src?`<img src="${r.src}" alt="">`:icon(ic(modeOf(r)))}<div><b>${esc(names[r.id]||r.file)}</b>${small(r.sim?'合成样本':locationText(r))}${small(status(r),analysis(r)?analysis(r).status==='待复核'?'amber':'ai-mint':'')}</div></button>`).join('')}</div>`,'ai-film')
}
function edgeBanner(){
 const x=pickEdge(row,mode);
 return `<div class="ai-edge"><div><b>${esc(x.title)}</b>${Number.isFinite(x.score)?`<strong>${pct(x.score)}</strong>`:''}</div>${small(x.sub)}</div>`
}
function rowInfo(){
 return card(panel('bot','端侧初检',tag(row.sim?'合成样本':row.local?'本地上传':'模拟回传','blue')),
 `<div class="ai-info">${edgeBanner()}${lines([['采集位置',sourceTitle(row)],['采集时间',row.time],['采集设备',row.device],['巡检任务',row.task||'未关联']])}</div>`,'ai-origin')
}
function modePills(){
 const allowed=row.category==='heat'?['heat']:['structure','meter','lamp'];
 return `<div class="ai-radios">${allowed.map(k=>b('mode:'+k,shortKey(k),ic(k),mode===k?'active':'')).join('')}</div>`
}
function actionButton(){
 const disabled=loadError||!raw||ai.disabled[mode]||mode==='heat'&&!matrix;
 if(ai.disabled[mode])return b('go:models','前往启用分析引擎','aiChip','main');
 return b('run',item?'重新检测':'开始检测','scan',item?'':'main',`data-det="run" ${disabled?'disabled':''}`)
}
function summaryRow(x){
 const high=x.key==='structure'&&x.boxes.length||x.alarm;
 return `<div class="ai-out ${high?'alert':''}"><div><strong>${esc(x.summary)}</strong>${x.score?`<b>${pct(x.score)}</b>`:''}</div>
 ${small(x.key==='heat'?`按温差阈值 ${x.threshold} ℃ 进行判定`:x.key==='structure'?'中台候选得分 · 合成数据训练':'读数匹配度 · 图像分析')}
 ${reviewOf(x)?`<p>复核　${esc(reviewOf(x).conclusion)}</p>`:''}</div>`
}
function deskRight(){
 const noteText={structure:'分析裂缝、渗漏水和剥落候选区域。',meter:'校验数码读数，核对端侧与历史数据。',lamp:'提取指示灯颜色与亮灭状态。',heat:matrix?'定位热区，计算峰值与参照温度的差值。':'仅有伪彩图，请在红外热像分析中选择温度矩阵。'};
 return `<div class="ai-deskright">${rowInfo()}${card(panel('aiChip','中台分析',statusTag(statusOf(item))),`<div class="ai-insight">${modePills()}
 ${item?summaryRow(item):`<div class="ai-modelbrief"><div>${icon(ic(mode))}<strong>${esc(mname(mode))}</strong>${small('v'+version(mode))}</div><p>${esc(noteText[mode])}</p></div>`}
 <div class="ai-actions">${item?b('go:'+mode,'分析详情','','quiet'):b('go:'+(mode==='structure'?'enhance':mode),mode==='structure'?'图像增强':'参数设置','aiTune')}${actionButton()}${item?b('inspect:'+item.id,item.status==='待复核'?'人工复核':'查看结果','aiReview','main'):''}</div></div>`,'ai-center')}</div>`
}


const levels=[['light','低照度增强'],['denoise','去噪强度'],['sharp','清晰度'],['contrast','对比度']];
function tuning(){
 return card(panel('aiTune','增强参数',b('reset','还原原图','ixrefresh','link')),`<div class="ai-detail"><div class="ai-radios">${[['auto','均衡'],['dark','低照度'],['detail','细节']].map(([k,v])=>b('preset:'+k,v)).join('')}</div>
 ${levels.map(([key,name])=>`<label class="ai-range"><span>${name}<output>${params[key]}</output></span><input type="range" min="0" max="100" name="${key}" value="${params[key]}"></label>`).join('')}
 <div class="ai-metrics"><b>原图与增强图</b><div class="ai-stat">${statsBlock(output)}</div></div>
 ${small('处理当前预览副本，保留数据中心原件。')}
 <div class="ai-actions">${b('store','存入数据中心','dcDb','',!row.task?'disabled title="合成样本无关联任务，可使用导出增强图"':'')}${b('run','增强后检测','scan','main',row.category==='heat'?'disabled title="测温使用原始数值矩阵"':'')}</div></div>`,'ai-detailcard')
}
const statsBlock=x=>x?lines(x.stats.map(s=>[s.label,s.value])):'';
function numericComparison(x,r){
 const group=records.filter(t=>t.site===r.site&&t.tube===r.tube&&t.meter===r.meter&&t.subtype==='仪表原始读数');
 const actual=group.find(t=>t.task===r.task),prev=group.find(t=>t.time<r.time&&t.task!==r.task);
 const fields=x.key==='lamp'?['运行灯','故障灯','备用灯']:['温度 (℃)','电压 (V)','电流 (A)'];
 return `<div class="ai-mini-table"><table><thead><tr><th>项目</th><th>端侧</th><th>中台</th><th>上次</th><th>校验</th></tr></thead><tbody>${x.readings.map(t=>{
  const k=fields[t.field],v=actual?.payload[k],ok=t.value===v;
  return `<tr><td>${esc(t.name)}</td><td>${esc(v??'—')}</td><td class="ai-mint">${esc(t.value==null?'未识别':(t.color||'')+t.value+t.unit)}</td><td>${esc(prev?.payload[k]??'—')}</td><td class="${ok?'ai-mint':'amber'}">${v==null?'无参照':ok?'一致':'待核'}</td></tr>`
 }).join('')}</tbody></table>${small(prev?'上次采集　'+prev.time+' · 同洞同里程':'暂无同点历史记录')}</div>`
}
function trackChart(r,k,x){
 const thermal=k==='heat',key=thermal?'最高温度 (℃)':'温度 (℃)';
 const old=records.filter(t=>t.site===r.site&&t.tube===r.tube&&t.meter===r.meter&&t.payload&&t.payload[key]!=null&&t.time<r.time&&t.task!==r.task).slice(0,6).reverse();
 const pts=old.map(t=>[t.time,t.payload[key]]);
 const n=thermal?x?.peak?.value:x?.readings?.find(t=>t.field===0)?.value;
 if(n!=null)pts.push([r.time,n]);
 if(pts.length<2)return '';
 const data=pts.map(t=>t[1]),min=Math.min(...data),max=Math.max(...data),pos=i=>[22+312*i/(pts.length-1),44-24*(data[i]-min)/(max-min||1)];
 return `<div class="ai-trend"><b>${icon('aiTrend')}同点${thermal?'峰值':'温度'}趋势　℃</b>${small(n!=null?'含本次':'历史数据')}<svg viewBox="0 0 356 67" role="img" aria-label="温度趋势">
 <path d="M10 21H346M10 44H346" stroke="#285370" stroke-dasharray="4 4" stroke-width="1"/><polyline points="${pts.map((_,i)=>pos(i).join(',')).join(' ')}" fill="none" stroke="#4bdbcf" stroke-width="2"/>
 ${pts.map(([time,v],i)=>{const [px,py]=pos(i);return `<circle cx="${px}" cy="${py}" r="3" stroke="#61f0d9" fill="#10324c"/><text x="${px}" y="${py-8}" fill="#ddf6ff">${v}</text><text x="${px}" y="63" fill="#8eb2ce">${time.slice(5,10)}</text>`}).join('')}</svg></div>`
}
function roiEdit(){
 return `<div class="ai-roi"><select name="field" aria-label="框选项目">${choice((mode==='meter'?['温度','电压','电流']:['运行灯','故障灯','备用灯']).map((l,i)=>[i,l]),field)}</select>${b('roi',draw==='roi'?'取消框选':'框选单项','aiBox',draw?'active':'')}${roi?b('clearbox','整图','','link'):''}</div>
 ${small(draw==='roi'?mode==='meter'?'拖框圈住七段数字和小数点，避开单位。':'拖框包含整颗灯罩及少量边缘。':roi?'已选单项范围，点击检测重新识别。':'整图适配示例三联面板，可框选单项。')}`
}
function thermalEdit(){
 return `<div class="ai-numbers"><label>参照温度 (℃)<input type="number" name="reference" value="${ref}" step="0.1" min="-273.1" max="9999" required></label>
 <label>温差阈值 (℃)<input type="number" name="threshold" value="${threshold}" step="0.1" min="0" max="9999" required></label></div>`+
 (matrix?small(`${matrix[0].length} × ${matrix.length} 矩阵 · 阈值仅供演示`):`<p class="amber">伪彩图无法直接测温，请选择同点位的温度矩阵。</p>${b('pick','选择测温数据','dcDb')}`)
}
function detailCard(){
 const meter=['lamp','meter'].includes(page),hot=page==='heat';
 return card(panel('aiChip','中台分析',statusTag(statusOf(item))),`<div class="ai-detail">
 <div class="ai-modelname">${icon(ic(mode))}<b>${esc(mname(mode))}</b>${small('v'+version(mode))}${b('model:'+mode,'模型详情','','link')}</div>
 ${meter?roiEdit():hot?thermalEdit():`<div class="ai-toggles">${b('go:enhance','图像增强','aiTune')}${b('sims','合成样本','dcImage')}</div>`}
 ${item?`<div>${summaryRow(item)}${meter?numericComparison(item,row):statsBlock(item)}</div>
 ${hot||mode==='meter'?trackChart(row,mode,item):''}
 ${mode==='structure'?`<div class="ai-zones">${item.boxes.map((z,i)=>b('zoom:'+i,`${i+1}　${z.label} · ${pct(z.score)}`,'aiPlus','')).join('')}</div>${small(item.detail)}`:''}
 ${hot?small(item.detail):''}`:`<div class="ai-tip">${small(models[mode].method)}<p>${esc(models[mode].limits)}</p></div>${hot||mode==='meter'?trackChart(row,mode,null):''}`}
 <div class="ai-actions">${actionButton()}${item?b('inspect:'+item.id,'人工复核','aiReview','main'):''}</div>
 </div>`,'ai-detailcard')
}
function footMeta(){
 const edge=pickEdge(row,mode);
 return `<div class="ai-bottom"><div>${icon('bot')}<span>端侧初检</span><b>${esc(edge.title)}</b>${edge.score?tag(pct(edge.score),'amber'):''}</div><div>${small(row.device)}${small(row.time)}${small(row.task||'独立样本')}</div></div>`
}
function workspace(){
 if(!row)return header(b('pick','选择数据','dcDb'))+placeholder(page==='heat'?'暂未收到热像。请在 02 补齐 XL-001 的环境回执，或在 03 上传测温矩阵。':'当前没有适用数据，请先从数据中心接入。');
 const desk=page==='desk';
 return header(inputChoice(),desk?`${row.task||'独立样本'}　/　${sourceTitle(row)}`:sourceTitle(row))+
 `<div class="ai-grid ${desk?'ai-work':'ai-special'}">${stageCard(desk?'':footMeta())}${desk?deskRight():page==='enhance'?tuning():detailCard()}</div>`+(desk?film():'')
}
function popup(t,content,wide=false){
 hidePopup();
 host.insertAdjacentHTML('beforeend',`<dialog class="ai-dialog ${wide?'big':''}" aria-label="${esc(t)}">${panel('scan',t,tool('dismiss','close','关闭'))}<div class="ai-dialog-body">${content}<output class="ai-error" role="status"></output></div></dialog>`);
 const d=one('.ai-dialog');d.showModal();d.onclose=()=>d.remove()
}
function hidePopup(){const d=one('.ai-dialog');if(d){d.close();d.remove()}}
function picker(sim=false){
 const targets=lib().filter(r=>!sim||r.sim);
 popup(sim?'结构病害 · 合成样本':'从数据中心选择',`<div class="ai-filter"><input type="search" placeholder="文件名、任务、里程、设备" name="search" aria-label="搜索数据">
 <select name="kind" aria-label="数据类别">${choice([['','全部类别'],['image','影像数据'],['machine','机电数据'],['heat','热成像数据']],sim?'image':'')}</select>
 <select name="status" aria-label="检测进度">${choice(['','待检测','待复核','已复核'].map(t=>[t,t||'全部进度']),'')}</select></div><div class="ai-source-list"></div>${b('upload','前往 03 上传新数据','dcUp','link')}`,true);
 const drawList=()=>{
  const q=one('[name=search]').value.trim().toLowerCase(),st=one('[name=status]').value,k=one('[name=kind]').value;
  const rows=targets.filter(r=>(!k||r.category===k)&&(!st||status(r)===st)&&[r.id,r.file,r.device,r.site,r.task,r.meter].join(' ').toLowerCase().includes(q));
  one('.ai-source-list').innerHTML=rows.map(r=>`<button data-ai="choose:${r.id}">${thumb(r)}<div><b>${esc(r.file)}</b>${small(r.id+' · '+r.subtype)}</div><div>${esc(sourceTitle(r))}${small([r.task,r.device,formatTime(r.time)].filter(Boolean).join(' · '))}</div>${statusTag(status(r))}${icon('ixright')}</button>`).join('')||'<p>没有符合条件的文件。</p>'
 };
 drawList();one('.ai-filter').oninput=drawList
}
function batchAsk(){
 popup('批量检测 · '+row.task,`<p>按数据类型分析同一任务的待检测文件。已检测文件和关联热像的同源矩阵会自动跳过。</p>${lines(batchList().map(r=>[r.file,shortKey(modeOf(r))]))}<div class="ai-actions">${b('dismiss','取消')}${b('batchRun',`检测 ${batchList().length} 份数据`,'scan','main')}</div>`)
}


function pairPage(){
 const vis=lib().filter(r=>pic(r)&&r.category!=='heat'&&!r.sim),hot=lib().filter(r=>r.category==='heat');
 if(!vis.some(r=>r.id===pairV?.id))pairV=vis.find(r=>r.id===example)||vis[0];
 if(!hot.some(r=>r.id===pairT?.id))pairT=hot.find(pic)||hot[0];
 const choose=(list,r,kind,label)=>card(panel(kind==='visible'?'dcImage':'dcHeat',label,`<select aria-label="${label}" name="${kind}">${choice(list.map(a=>[a.id,a.file]),r?.id)}</select>`),
 r?`<div class="ai-pairpic" data-pair="${kind}"></div><div class="ai-pairinfo">${lines([['点位',sourceTitle(r)],['来源',r.device+' · '+r.task+' · '+r.time]])}${b('openPair:'+kind,'单独分析','scan','quick')}</div>`:placeholder('请在 03 上传'+label),'ai-paircard');
 const diff=pairV&&pairT&&pairV.site===pairT.site&&pairV.tube===pairT.tube?Math.abs(pairV.meter-pairT.meter):null;
 const matchesTask=pairV&&pairT&&pairV.task===pairT.task;
 const msg=diff==null?'缺少相同隧道与洞别的数据':diff===0?'同里程采集 · 未做像素配准':`相距 ${Math.round(diff*100)/100} m · 不同点位，仅供关联查看`;
 const trace=pairT?records.filter(r=>r.task===pairT.task&&(r.ev||r.id.startsWith('IR-'))).reverse():[];
 return header(b('pairMatch','匹配同点位','ixloc'),matchesTask?'同一任务 · '+pairV.task:'跨任务对照')+
 `<div class="ai-pair">${choose(vis,pairV,'visible','可见光影像')}${choose(hot,pairT,'thermal','红外热像')}</div>
 <div class="ai-hint">${icon('i')}<span>${esc(msg)}</span>${small('并排查看，分别保留原始坐标')}</div>`+
 card(panel('dcClock','红外任务 · 关联事件',small(pairT?.task)),`<div class="ai-trace">${trace.map(r=>`<button data-ai="trace:${r.id}"><small>${r.time.slice(11)}</small><i></i><b>${esc(r.subtype)}</b></button>`).join('')||small('该任务没有关联的报警与扫描回执。')}</div>`,'ai-timeline')
}
async function fillPair(){
 const seq=epoch;
 for(const [k,r] of [['visible',pairV],['thermal',pairT]]){
  const target=one(`[data-pair="${k}"]`);if(!r||!target)continue;
  try{
   const d=await decode(r);
   if(stopped||epoch!==seq)return;
   logCall(r,0);
   target.innerHTML=`<img alt="${esc(r.file)}" src="${esc(d.url)}"><span class="ai-corner">${esc(r.id)}</span>`;
   if(d.mat){const p=aiHeat(d.mat,ai.prefs).peak;target.insertAdjacentHTML('beforeend',`<b>峰值 ${p.value} ℃　·　第 ${p.row} 行 ${p.col} 列</b>`)}
  }catch(e){target.textContent=formatErr(e)}
 }
}
function modelPage(){
 const k=chosenModel,m=models[k],enabled=!ai.disabled[k],runs=logs.filter(x=>k==='enhance'?x.enhanced:x.key===k),checked=runs.filter(x=>reviewOf(x)),n=checked.filter(x=>reviewOf(x).action==='确认').length;
 const examples={structure:'裂缝、渗漏水和剥落候选',lamp:'指示灯颜色与亮灭状态',meter:'七段数字仪表的温度、电压、电流',heat:'摄氏度矩阵的温差与热区',enhance:'低照度、噪声与轮廓模糊'};
 const types={structure:'神经网络',lamp:'颜色分割',meter:'七段编码',enhance:'图像处理',heat:'矩阵分析'};
 return header('',`已启用 ${Object.keys(models).filter(t=>!ai.disabled[t]).length} / 5`)+`<div class="ai-modelgrid">${card(panel('aiChip','本地模型与算法'),`<div class="ai-models">${Object.entries(models).map(([key,m])=>`<button class="${k===key?'active':''}" data-ai="model:${key}">${icon(ic(key))}<div><b>${esc(m.name)}</b>${small('v'+m.version+' · '+types[key])}</div>${ai.disabled[key]?tag('停用','gray'):tag('启用')}</button>`).join('')}</div>`)}
 ${card(panel(ic(k),m.name,tag('v'+version(k),'blue')),`<div class="ai-modeldetail">
 <div class="ai-counts">${[['分析记录',runs.length],['已复核',checked.length],['确认原结论',n]].map(([l,n])=>`<div>${small(l)}<b>${n}</b></div>`).join('')}</div>
 ${lines([['应用场景',examples[k]],['分析方法',m.method],...(m.training?[['训练数据',m.training]]:[]),['验证结果',m.validation],['使用限制',m.limits]])}
 ${k==='structure'?`<label class="ai-range"><span>候选置信度下限<output>${Math.round((ai.prefs.minScore??.73)*100)}%</output></span><input name="confidence" type="range" min="40" max="99" value="${Math.round((ai.prefs.minScore??.73)*100)}"></label>`:''}
 <div class="ai-actions">${b('toggle',enabled?'停用':'启用','',enabled?'danger':'main')}${b('go:'+k,'前往分析','scan','quick',enabled?'':'disabled')}</div></div>`,'ai-modelcard')}</div>`
}
function listed(){
 return logs.filter(x=>(!historyFilter||x.status===historyFilter)&&(!filterKind||x.key===filterKind)&&[x.record.file,x.record.task,x.record.id,x.id,summaryOf(x),x.record.site,reviewOf(x)?.name].join(' ').toLowerCase().includes(term.toLowerCase().trim()))
}
function resultTable(){
 const rows=listed();
 return `<div class="ai-records"><table><thead><tr>${['数据 / 检测编号','分析类型','检测结论','置信度¹','检测时间','状态','操作'].map(x=>`<th>${x}</th>`).join('')}</tr></thead><tbody>
 ${rows.map(x=>`<tr><td><b>${esc(x.record.file)}</b>${small(x.id+' · '+(x.record.task||'样本'))}</td><td>${esc(shortKey(x.key))}</td>
 <td title="${esc(summaryOf(x))}">${esc(summaryOf(x))}</td><td class="${x.score?'amber':''}">${pct(x.score)}</td><td>${esc(x.at.slice(5))}</td><td>${statusTag(x.status)}</td><td>${b('inspect:'+x.id,x.status==='待复核'?'复核':'详情','','link')}${b('report:'+x.id,'导出','','link')}</td></tr>`).join('')}</tbody></table>
 ${rows.length?'':placeholder(logs.length?'当前筛选没有匹配结果':'运行检测后，结果和复核记录会显示在这里。')}</div>`
}
function resultsPage(){
 const filter=`<div class="ai-filter"><input name="term" placeholder="检测编号、文件、任务、复核人" aria-label="搜索结果" value="${esc(term)}">
 <select name="taskType" aria-label="分析类型">${choice([['','全部类型'],...['structure','meter','lamp','heat'].map(k=>[k,shortKey(k)])],filterKind)}</select>
 <select name="runStatus" aria-label="复核状态">${choice(['','待复核','已复核','已归档'].map(k=>[k,k||'全部状态']),historyFilter)}</select>
 ${b('clear','重置','ixrefresh','quiet')}</div>`;
 const tabs=[['','全部检测','ixlist'],['待复核','待复核','dcClock'],['已复核','已复核','aiReview'],['已归档','已归档','ixfolder']];
 return header(b('export','导出清单','ixdown'),page==='review'?'选择待复核记录':'')+
 `<div class="ai-countbar">${tabs.map(([v,name,i])=>`<button data-ai="filter:${v}" class="dc-card ${historyFilter===v?'active':''}">${icon(i)}<span>${name}</span><b>${logs.filter(x=>!v||x.status===v).length}</b></button>`).join('')}</div>`+
 card(filter,`<div class="ai-loglist">${resultTable()}</div><div class="ai-legend">${small('¹ 结构显示最高候选分数，仪表与灯态显示图像匹配度。热像按温度矩阵计算，无概率分数。')}</div>`,'ai-recordpanel')
}
function reviewForm(){
 const x=openRecord,c=reviewOf(x),closed=!!x.archived;
 const prior=x.checks.length?`<details class="ai-prior"><summary>复核历史 · ${x.checks.length} 次</summary>${x.checks.slice().reverse().map(v=>`<p><b>${esc(v.conclusion)}</b>　${esc(v.note)}${small(v.name+' · '+v.time)}</p>`).join('')}</details>`:'';
 return card(panel('aiReview','复核意见',statusTag(x.status)),`<form class="ai-detail ai-review" id="ai-review">
 ${summaryRow(x)}${small(`${x.model} v${x.version}　·　${x.at}`)}
 ${closed?lines([['复核人',c.name],['处理',c.action],['意见',c.note||'无补充意见'],['归档时间',x.archived]])+prior:
 `<div class="ai-fields"><label>复核人<input name="name" value="${esc(c?.name||ai.name||'')}" placeholder="填写姓名或工号" maxlength="24" required></label>
 <label>处理方式<select name="decision">${choice(['确认','误检','修正','复拍'].map((k,i)=>[k,['确认检测结果','排除误检','修正结果','建议复拍'][i]]),c?.action||'确认')}</select></label></div>
 <label>最终结论<input name="verdict" maxlength="180" value="${esc(c?.conclusion||x.summary)}" required></label>
 <label>复核意见<textarea name="note" rows="2" maxlength="400" placeholder="记录复核依据、修正读数或后续建议">${esc(c?.note||'')}</textarea></label>
 ${raw?`<div class="ai-roi">${b('annotate',draw==='annotate'?'取消框选':'人工标注','aiBox',draw?'active':'')}${annotation?b('removeMark','清除标注','','link'):''}${small(draw?'在图上拖动框选':annotation?'已保存选区':'可选')}</div>`:''}
 ${prior}<output class="ai-error"></output>`}
 <div class="ai-actions">${b('report:'+x.id,'导出证据','ixdown')}${c&&[example,'MTR-2026-0001'].includes(x.record.id)&&find(x)&&analysis(find(x))?.run===x.id?b('risk05','风险研判','','quick'):''}${c&&!closed?b('archive','归档','ixfolder','quick'):''}${!closed?'<button type="submit" class="dc-btn main">保存复核</button>':''}</div>
 </form>`,'ai-detailcard')
}
function reviewPage(){
 const x=openRecord;
 return header(b('list','返回列表','ixleft'),x.id+'　/　'+sourceTitle(x.record))+
 `<div class="ai-grid ai-special">${stageCard(`<div class="ai-bottom"><div>${icon('bot')}<span>端侧初检</span><b>${esc(x.initial.title)}</b>${x.initial.score?tag(pct(x.initial.score),'amber'):''}</div><div>${small(x.record.device+' · '+x.record.id)}</div></div>`)}${reviewForm()}</div>`
}
function submitCheck(f){
 const x=openRecord;if(x.archived)return;
 const d=Object.fromEntries(new FormData(f));
 if(!clean(d.name)||!clean(d.verdict))return error(Error('请填写复核人和最终结论。'));
 if(d.decision==='修正'&&clean(d.verdict)===x.summary)return error(Error('请在最终结论中填写修正后的内容。'));
 if(d.decision!=='确认'&&!clean(d.note))return error(Error('请填写处理依据。'));
 x.checks.push({time:beijing(),name:clean(d.name),conclusion:clean(d.verdict),note:clean(d.note),action:d.decision,box:annotation});
 ai.name=clean(d.name);x.status='已复核';keepLog(x);draw='';paint();
 note('复核记录已保存。')
}
async function snapshot(x){
 if(!x?.snapshot)return null;
 const blob=await db.get(x.snapshot);if(!blob)return null;
 return {...x.record,kind:'image',uid:x.uid,archivedImage:blob,sim:x.record.id.startsWith('SIM-')}
}
async function inspect(x){
 openRecord=x;
 const r=await snapshot(x)||find(x);
 await selectSource(r,'review',x);
 if(stopped||openRecord!==x)return;
 item=x;mode=x.key;annotation=reviewOf(x)?.box||null;
 if(!r){row=x.record;loadError='原始文件已移除或已切换演练。可查阅检测与复核记录。'}
 paint()
}


function cleanupView(){resize?.disconnect();resize=null;clearTimeout(raf);hidePopup();drag=null}
function resetPan(){zoom=1;dx=dy=0}
function paint(){
 if(stopped)return;
 cleanupView();
 const body=page==='results'||page==='review'&&!openRecord?resultsPage():page==='review'?reviewPage():page==='models'?modelPage():page==='pair'?pairPage():workspace();
 host.innerHTML=side()+`<main class="ai-board" data-work="${page}">${body}</main>`;
 host.scrollTop=0;
 const nav=one('nav'),cur=one('nav [aria-current]');
 if(nav&&cur&&nav.scrollWidth>nav.clientWidth)nav.scrollLeft=cur.offsetLeft-nav.offsetLeft-10;
 if(page==='pair')fillPair().catch(error);
 if(one('.ai-stage')){
  const art=one('.ai-art');updateImage();resize=new ResizeObserver(layout);resize.observe(one('.ai-stage'));layout();
  art.onpointerdown=start;art.onpointermove=move;art.onpointerup=stopDrag;art.onpointercancel=stopDrag;
  art.onpointerleave=()=>{if(one('.ai-probe'))one('.ai-probe').hidden=true}
 }
 if(page==='review'&&openRecord&&!openRecord.archived){
  const f=one('#ai-review');
  f.onchange=e=>{if(e.target.name==='decision'){
   const decision=f.elements.decision.value;
   f.elements.verdict.value=decision==='误检'?'排除误检':decision==='复拍'?'证据不足，建议复拍':decision==='确认'?item.summary:'';
   if(decision==='修正')f.elements.verdict.focus()
  }}
 }
}
const rectStyle=z=>`left:${100*z.x}%;top:${100*z.y}%;width:${100*z.w}%;height:${100*z.h}%;`;
function marks(){
 const g=one('.ai-tags');if(!g)return;
 const edge=pickEdge(row,mode),list=item?.boxes||(!item&&edge.box&&mode==='structure'?[edge.box]:[]);
 g.innerHTML=showMarks?list.map((v,i)=>`<div class="ai-mark ${item?.readings?.length===3?'triplet':''} ${item?'':'edge'}" style="${rectStyle(v)}--tone:${item?tone(mode):'#ffbc64'}"><span class="${v.x>.67?'right':''} ${v.y<.1?'inside':''}">${item?'':'端侧 · '}${esc(v.label)}${v.score?`<i>　${pct(v.score)}</i>`:''}</span></div>`).join(''):'';
 const check=annotation||(item?.boxes?.length?null:roi);
 one('.ai-check').innerHTML=check?`<div class="ai-mark edge ${annotation?'manual':''}" style="${rectStyle(check)}--tone:#84e8ff"><span>${annotation?'复核标注':'识别范围'}</span></div>`:'';
 one('.ai-art').classList.toggle('drawing',!!draw)
}
function updateImage(){
 if(!one('.ai-art'))return;
 const adj=one('.ai-adjust');adj.innerHTML='';
 if(view!=='source'){
  if(!enhanced){if(!Object.values(params).some(Boolean))params=defParams();compute()}
  adj.appendChild(enhanced)
 }
 one('.ai-slide').hidden=view!=='compare';
 one('.ai-stage').classList.toggle('compare',view==='compare');
 one('.ai-art').style.setProperty('--split',split+'%');
 one('.ai-slide').setAttribute('aria-valuenow',Math.round(split));
 if(one('.ai-stat'))one('.ai-stat').innerHTML=statsBlock(output);
 all('[data-ai^="view:"]').forEach(t=>t.classList.toggle('active',t.dataset.ai==='view:'+view));
 marks()
}
function layout(){
 const a=one('.ai-art'),s=one('.ai-stage');if(!a||!s||!raw)return;
 const k=Math.min(s.clientWidth/raw.width,s.clientHeight/raw.height)*zoom;
 const w=raw.width*k,h=raw.height*k;
 dx=Math.max(-Math.max(0,(w-s.clientWidth)/2),Math.min(dx,Math.max(0,(w-s.clientWidth)/2)));
 dy=Math.max(-Math.max(0,(h-s.clientHeight)/2),Math.min(dy,Math.max(0,(h-s.clientHeight)/2)));
 Object.assign(a.style,{width:w+'px',height:h+'px',left:(s.clientWidth-w)/2+dx+'px',top:(s.clientHeight-h)/2+dy+'px'});
 one('.ai-zoom').textContent=Math.round(100*zoom)+'%';
}
function cursor(e){
 const c=one('.ai-art').getBoundingClientRect();
 return {x:Math.min(1,Math.max(0,(e.clientX-c.left)/c.width)),y:Math.min(1,Math.max(0,(e.clientY-c.top)/c.height))}
}
function start(e){
 if(e.button!==0)return;
 const a=one('.ai-art');drag={op:e.target.closest('.ai-slide')?'split':draw||'pan',...cursor(e),left:e.clientX-dx,top:e.clientY-dy};
 a.setPointerCapture(e.pointerId);e.preventDefault()
}
function move(e){
 const {x,y}=cursor(e);
 if(!drag){
  if(matrix){
   const i=Math.min(matrix.length-1,Math.floor(y*matrix.length)),j=Math.min(matrix[0].length-1,Math.floor(x*matrix[0].length));
   one('.ai-probe').hidden=false;one('.ai-probe').textContent=`${i+1} 行 ${j+1} 列　${matrix[i][j]} ℃`
  }
  return
 }
 if(drag.op==='split'){split=x*100;one('.ai-art').style.setProperty('--split',split+'%');one('.ai-slide').setAttribute('aria-valuenow',Math.round(split));return}
 if(drag.op==='pan'){dx=e.clientX-drag.left;dy=e.clientY-drag.top;layout();return}
 const z=drag.z={x:Math.min(x,drag.x),y:Math.min(y,drag.y),w:Math.abs(x-drag.x),h:Math.abs(y-drag.y)};
 one('.ai-marker').style.cssText=rectStyle(z)+'display:block'
}
function stopDrag(){
 const z=drag?.z;drag=null;if(!z)return;
 one('.ai-marker').style.display='none';
 if(z.w<.01||z.h<.01){note('选区过小，请重新框选。');return}
 if(draw==='annotate'){annotation=z;draw='';updateDraw()}
 else{roi=z;item=null;draw='';paint()}
}
function updateDraw(){
 const el=one('.ai-roi');if(el&&page==='review')el.innerHTML=b('annotate',draw?'取消框选':'人工标注','aiBox',draw?'active':'')+(annotation?b('removeMark','清除标注','','link'):'')+small(draw?'请在图上拖动框选':annotation?'已框选':'可选');
 marks()
}
function csv(){
 const list=listed();if(!list.length)return note('筛选结果为空。');
 const rows=[['检测编号','检测时间','数据编号','文件','任务','隧道','点位','模型','版本','端侧初检','检测结果','置信度或匹配度','状态','复核人','复核结论','意见','归档时间'],...list.map(x=>{const r=x.record,c=reviewOf(x);return [x.id,x.at,r.id,r.file,r.task,r.site,r.meter,x.model,x.version,x.initial.title,x.summary,pct(x.score),x.status,c?.name,c?.conclusion,c?.note,x.archived]})];
 const safe=v=>{const s=String(v??'');return '"'+(/^\s*[=+@-]/.test(s)?"'":'')+s.replaceAll('"','""')+'"'};
 download('智能检测清单_'+today+'.csv','\ufeff'+rows.map(r=>r.map(safe).join(',')).join('\r\n'),'text/csv')
}
async function report(x){
 const r=x.record,c=reviewOf(x),match=await snapshot(x)||find(x);let image='<p>原始数据不在本轮目录，仅导出记录。</p>';
 if(match)try{
  const {data}=await decode(match);
  const plot=canvasOf(x.enhanced?aiEnhance(data,x.params).image:data),ctx=plot.getContext('2d');
  for(const v of [...x.boxes,...(c?.box?[{...c.box,label:'人工标注',manual:true}]:[])]){
   const w=plot.width,h=plot.height,l=v.x*w,t=v.y*h,sz=Math.max(11,Math.round(w*.018));
   ctx.lineWidth=Math.max(2,w*.003);ctx.strokeStyle=v.manual?'#4affff':'#ffb04e';
   ctx.strokeRect(l,t,v.w*w,v.h*h);
   ctx.font=`bold ${sz}px sans-serif`;const text=v.label+(v.score?' '+pct(v.score):'');
   const tw=ctx.measureText(text).width+8,tx=Math.max(0,Math.min(w-tw,l)),ty=Math.max(sz+4,t);
   ctx.fillStyle=ctx.strokeStyle;ctx.fillRect(tx,ty-sz-4,tw,sz+4);ctx.fillStyle='#031323';ctx.fillText(text,tx+4,ty-4)
  }
  image=`<figure><img src="${plot.toDataURL('image/png')}"><figcaption>${x.enhanced?'增强图':'原始画面'} · 检测及复核标注</figcaption></figure>`;
 }catch{}
 const info=[['来源',`${r.file}  /  ${r.id}  /  ${r.task||'合成样本'}`],['采集',`${sourceTitle(r)}  /  ${r.device}  /  ${r.time}`],['端侧初检',x.initial.title+(x.initial.score?'　'+pct(x.initial.score):'')],['中台分析',x.model+' v'+x.version+'　'+x.at],['检测结果',x.summary],['依据',x.detail],...(x.stats||[]).map(y=>[y.label,y.value]),...(x.minScore!=null?[['置信度下限',pct(x.minScore)]]:[]),...(x.enhanced?[['增强参数',levels.map(([k,v])=>v+' '+x.params[k]).join('　')]]:[]),['复核状态',x.status+(x.archived?'　'+x.archived:'')],...x.checks.map(v=>[v.name+' · '+v.action,v.time+'　'+v.conclusion+'　'+v.note])];
 const html=`<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8"><title>${esc(x.id)} 智能检测证据</title><style>body{margin:4% auto;max-width:850px;padding:0 3%;font:15px/1.65 system-ui;color:#18364c}h1{border-bottom:3px solid #038479;font-size:25px;padding-bottom:.5em}dl>div{display:grid;grid-template-columns:9em auto;border-bottom:1px solid #dde5e8;padding:.5em;break-inside:avoid}dd{margin:0;overflow-wrap:anywhere}dt,b{color:#00726b}figure{text-align:center;break-inside:avoid}img{max-width:100%;max-height:21em}footer,figcaption{font-size:.9em;color:#486379}@media print{body{font-size:11px;margin:0}}</style><b>巡联智枢 AI　/　04 智能检测</b><h1>检测证据　${esc(x.id)}</h1>${image}${lines(info)}<footer>离线分析记录 · 结构模型采用合成样本训练，机电图像匹配与温差规则未经现场标定。以专业复核为准。</footer></html>`;
 download(x.id+'_检测证据.html',html,'text/html')
}


function go(k,keep=false){
 if(pendingRun)return;
 if(k==='results'||k==='review'||k==='models'||k==='pair'){
  ++epoch;openRecord=null;
  if(!keep){term='';filterKind='';historyFilter=k==='review'?'待复核':''}
  if(k==='pair'&&row&&!row.sim){if(row.category==='heat')pairT=row;else if(pic(row)&&row.category==='image')pairV=row}
  page=k;paint();return
 }
 const here=row&&inLibrary(row)?lookup(row.id):null;
 let r=k==='desk'?here||lookup(example)||lib()[0]:accepts(here,k)&&(k==='enhance'||modeOf(here)===k||here.local&&mode===k)?here:ideal(k);
 if(k==='enhance'&&(!pic(here)||here?.category==='heat'))r=ideal(k);
 if(k==='enhance'&&ai.disabled[k]){note('增强已停用，请在模型管理中启用。');chosenModel=k;return go('models')}
 openRecord=null;return selectSource(r,k)
}
async function exportImage(store){
 checkEnabled('enhance');compute();
 const blob=await new Promise(res=>enhanced.toBlob(res,'image/png'));
 if(!blob)throw Error('无法生成增强图。');
 const name=row.id+'_增强图.png';
 if(!store)return download(name,blob);
 const v={category:row.category,task:row.task,device:row.device,meter:row.meter,taken:row.time,edge:'由 '+row.id+' 生成的增强副本'};
 const saved=await enqueue(new File([blob],name,{type:'image/png'}),v);
 note('增强副本已存入 03　'+saved.id)
}
function setParams(next){
 params=next;clearTimeout(raf);
 for(const [key] of levels){const el=one('[name='+key+']');if(el){el.value=next[key];el.previousElementSibling.querySelector('output').textContent=next[key]}}
 if(view==='source')view='compare';
 raf=setTimeout(()=>{if(!stopped){compute();updateImage()}},55)
}
function refreshRows(){const out=one('.ai-loglist');if(out)out.innerHTML=resultTable()}
async function route(key){
 const [k,v]=key.split(':'),x=logs.find(t=>t.id===v);
 if(pendingRun)return;
 switch(k){
  case 'go':return go(v);
  case 'back':return onBack();
  case 'upload':onBack();return uploadForm();
  case 'pick':return picker();
  case 'sims':return picker(true);
  case 'choose':{
   const r=lookup(v),p=page==='desk'?'desk':accepts(r,page)&&(r.local||page==='enhance'||page===modeOf(r))?page:modeOf(r);
   hidePopup();return selectSource(r,p)
  }
  case 'prev':case 'more':{const a=one('.ai-filmstrip');a.scrollBy({left:(k==='more'?1:-1)*a.clientWidth*.81,behavior:'smooth'});return}
  case 'mode':mode=v;roi=null;item=latest(row,mode)||null;params=zero();view='source';paint();return;
  case 'batch':return batchAsk();
  case 'batchRun':return batch();
  case 'run':return run();
  case 'view':if(v!=='source')checkEnabled('enhance');view=v;updateImage();return;
  case 'fit':resetPan();layout();return;
  case 'plus':case 'minus':zoom=Math.max(1,Math.min(6,zoom*(k==='plus'?1.25:.8)));layout();return;
  case 'full':one('.ai-source').classList.toggle('expanded');resetPan();layout();return;
  case 'zoom':{
   const z=item.boxes[+v],a=one('.ai-art');resetPan();layout();
   zoom=Math.min(5,Math.max(1,.85/Math.max(z.w,z.h)));dx=(.5-z.x-z.w/2)*a.clientWidth*zoom;dy=(.5-z.y-z.h/2)*a.clientHeight*zoom;layout();return
  }
  case 'preset':return setParams(v==='auto'?defParams():v==='dark'?{light:78,denoise:46,sharp:23,contrast:29}:{light:18,denoise:20,sharp:80,contrast:57});
  case 'reset':return setParams(zero());
  case 'store':case 'saveImage':return exportImage(k==='store');
  case 'original':if(row.archivedImage)return download(item.id+'_归档图像.png',row.archivedImage);return download(row.file,await read(row));
  case 'roi':draw=draw?'':'roi';paint();return;
  case 'clearbox':draw='';roi=null;item=null;paint();return;
  case 'openPair':return selectSource(v==='visible'?pairV:pairT,v==='visible'?modeOf(pairV):'heat');
  case 'pairMatch':{
   const same=(a,b)=>a.site===b.site&&a.tube===b.tube&&a.meter===b.meter;
   const combos=lib().filter(v=>pic(v)&&v.category!=='heat'&&!v.sim).flatMap(v=>lib().filter(t=>t.category==='heat'&&same(v,t)).map(t=>({v,t})));
   const match=combos.find(t=>t.t.id===pairT?.id||t.v.id===pairV?.id)||combos[0];
   if(!match)return note('未找到同洞同里程的影像。可在 03 导入对应点位数据。');
   pairV=match.v;pairT=match.t;paint();return
  }
  case 'trace':{const r=lookup(v);return popup(r.subtype,lines([['数据编号',r.id],['时间',r.time],['点位',sourceTitle(r)],...Object.entries(r.payload||{}).filter(([k,v])=>typeof v!=='object')])+b('traceSource:'+r.id,'查看数据','dcDb','quick'))}
  case 'traceSource':onBack();return navigate('find',{word:v});
  case 'model':chosenModel=v;return go('models');
  case 'toggle':ai.disabled[chosenModel]=!ai.disabled[chosenModel];commit();paint();return;
  case 'inspect':return inspect(x);
  case 'list':return go('results',true);
  case 'filter':historyFilter=v;paint();return;
  case 'clear':filterKind=historyFilter=term='';paint();return;
  case 'report':return report(x);
  case 'risk05':if(openRecord?.record)return open('risk',true,openRecord.record.id);return;
  case 'export':return csv();
  case 'annotate':draw=draw?'':'annotate';return updateDraw();
  case 'removeMark':draw='';annotation=null;return updateDraw();
  case 'archive':{const f=one('#ai-review'),d=Object.fromEntries(new FormData(f)),c=reviewOf(openRecord);if(clean(d.name)!==c.name||clean(d.verdict)!==c.conclusion||clean(d.note)!==c.note||d.decision!==c.action||annotation!==c.box)return error(Error('复核内容已改动，请先保存复核。'))}return popup('归档检测证据',`<p>归档将锁定 ${esc(openRecord.id)} 已保存的结论，并单独保留本次分析图像。以后移除数据中心的原文件，归档副本仍会保留。</p><div class="ai-actions">${b('dismiss','取消')}${b('seal','确认归档','ixfolder','main')}</div>`);
  case 'seal':{
   const x=openRecord;if(!reviewOf(x)||x.archived||pendingRun)return;
   if(!raw)throw Error('本次分析影像不可用，无法归档。可导出已有记录。');
   if(!durable)throw Error('本机持久存储受限，建议导出证据。');
   pendingRun=true;
   try{
    const key='archive-04-'+x.id+'-'+Date.now();
    const blob=await new Promise(res=>canvasOf(raw).toBlob(res,'image/png'));
    if(!blob)throw Error('无法生成证据图像，请重试。');
    await db.archive(key,blob);x.snapshot=key;
   }finally{pendingRun=false}
   x.archived=beijing();x.status='已归档';keepLog(x);if(stopped)return;annotation=reviewOf(x).box;draw='';paint();note('检测证据已归档。');return
  }
  case 'dismiss':return hidePopup()
 }
}
track(host,'click',e=>{const a=e.target.closest('[data-ai]');if(a&&!a.disabled)route(a.dataset.ai).catch(error)});
track(host,'submit',e=>{e.preventDefault();if(e.target.id==='ai-review')submitCheck(e.target)});
track(host,'change',e=>{
 const a=e.target,v=a.value;
 if(a.name==='marks'){showMarks=a.checked;marks()}
 if(a.name==='field'){field=Number(v);roi=null;item=null;paint()}
 if(a.name==='visible'||a.name==='thermal'){if(a.name==='visible')pairV=lookup(v);else pairT=lookup(v);++epoch;paint()}
 if(a.name==='runStatus'){historyFilter=v;paint()}
 if(a.name==='taskType'){filterKind=v;refreshRows()}
 if(a.name==='confidence'){ai.prefs.minScore=+v/100;commit()}
});
track(host,'input',e=>{
 const a=e.target;if(levels.some(([k])=>k===a.name))setParams({...params,[a.name]:+a.value});
 if(a.name==='term'){term=a.value;refreshRows()}
 if(a.name==='confidence')a.previousElementSibling.querySelector('output').textContent=a.value+'%';
});
track(document,'keydown',e=>{
 if(e.key==='Escape'&&!one('dialog'))one('.ai-source')?.classList.remove('expanded');
 if(e.target.classList.contains('ai-slide')&&['ArrowLeft','ArrowRight'].includes(e.key)){
  split=Math.min(100,Math.max(0,split+(e.key==='ArrowRight'?2:-2)));updateImage();e.preventDefault()
 }
});
host._dcRelease=()=>{stopped=true;++epoch;abort.abort();cleanupView();free();host._aiHome=host._aiHelp=host._dcRelease=null};
host._aiHome=()=>go('desk');
host._aiHelp=()=>popup('04 智能检测 · 演示说明','<p>在工作台选择数据，先查看端侧初检，再点击「开始检测」。中台直接分析图像像素或温度矩阵。保存人工意见可回写数据中心，复核后可归档并导出证据。</p><p>原包裂缝初检分数为 91.6%。中台结构模型以合成训练图为主，模型分数和现场准确率含义不同。仪表与指示灯按机柜版式匹配，测温参照和阈值仅供演示。</p>');
await selectSource(first,'desk')


}
// 03 数据中心：按巡检任务的采集回执构建统一目录，文件与元数据分开存储。
const root=$('dc'),dest=$('dc-detect'),modal=$('dc-modal'),shell=$('app');
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const z=n=>String(n).padStart(2,'0'),beijing=(ms=Date.now())=>new Date(ms+28800000).toISOString().slice(0,19).replace('T',' '),today=beijing(demoStart).slice(0,10);
const dayBefore=n=>beijing(demoStart-86400000*n).slice(0,10);
const pretty=n=>Number(n).toLocaleString('zh-CN');
const sizeOf=n=>n<1024?n+' B':n<1048576?(n/1024).toFixed(1)+' KB':n<1073741824?(n/1048576).toFixed(2)+' MB':(n/1073741824).toFixed(2)+' GB';
const categories={
 image:['影像数据','dcImage','#49e5d3','可见光图片、视频和抓拍原图'],
 point:['点云数据','box','#69aaff','激光雷达点云和三维地图版本'],
 env:['环境数据','wave','#46c6fd','四合一气体、温湿度与烟雾记录'],
 heat:['热成像数据','dcHeat','#ffae62','红外图像、温度矩阵和热区数据'],
 machine:['机电数据','dcMeter','#a896ff','仪表照片、原始读数与指示灯图像'],
 event:['事件数据','alarm','#ff7d88','异常信号、报警、扫描和复位记录']
};
const catList=Object.keys(categories),label=k=>categories[k]?.[0]||({home:'数据总览',access:'数据接入',quality:'数据治理',find:'数据检索',share:'数据共享'})[k];
const catOptions=catList.map(k=>[k,label(k)]);

const navItems=[['home','ixdashboard'],['access','dcPlug'],...catList.map(k=>[k,categories[k][1]]),['quality','shield'],['find','ixsearch'],['share','dcShare']];
const db=makeDcStorage(),cacheKey='xl-hub-03-v1';
let durable=true;
const blank=()=>({govern:{},analyses:{},calls:[],audit:[],checkTime:'',failed:[]});
function load(){
 try{return {...blank(),...JSON.parse(localStorage.getItem(cacheKey)||'{}')}}catch{durable=false;return blank()}
}
const state=load();
function commit(){
 try{localStorage.setItem(cacheKey,JSON.stringify(state))}catch{durable=false;note('本地存储受限，本次变更仅在页面内保留。')}
}
let records=[],uploads=[],pending=[],taskList=[],ready=false,visible=false,detecting=false,section='home',offset=0,filters={},chartTime='7',focusId='',detectedId='',token=0,viewURL='',manualSize=0,openedAt=0;

const loaded=db.init().then(list=>{uploads=list;ready=true}).catch(()=>{durable=false;ready=true});
const cache=new Map();
const bytesData=src=>{const raw=src.split(',')[1];return raw.length*3/4-(raw.endsWith('==')?2:raw.endsWith('=')?1:0)};
function blobOf(src){
 const mime=src.slice(5,src.indexOf(';')),txt=atob(src.slice(src.indexOf(',')+1)),arr=new Uint8Array(txt.length);
 for(let i=0;i<txt.length;i++)arr[i]=txt.charCodeAt(i);
 return new Blob([arr],{type:mime})
}
const dcSimSrc={};
const example='IMG-2026-0001';
const meta=r=>({id:r.id,file:r.file,category:r.category,subtype:r.subtype,device:r.device,site:r.site,tube:r.tube,meter:r.meter,task:r.task,time:r.time,uploaded:r.uploaded,status:'已入库',bytes:r.bytes,kind:r.kind,edge:r.edge||''});
const identity=r=>r.uid||r.id;
const analysis=r=>state.analyses[identity(r)];
const result=r=>analysis(r)?.status||(actionable(r)?'待检测':'');
const locationText=r=>r.meter==null?(r.sim?'合成样本':'独立样本'):`${r.tube} ${r.meter} m`;
const lookup=id=>records.find(r=>r.id===id);
const actionable=r=>r?.kind==='image'||(r?.category==='heat'&&(r.id==='TMP-2026-0001'||r.local&&['csv','json'].includes(r.kind)));
const textContent=r=>JSON.stringify({数据编号:r.id,类型:r.subtype,来源:r.device,隧道:r.site,位置:locationText(r),关联任务:r.task,采集时间:r.time,数据:r.payload},null,2);
const order=(a,b)=>b.uploaded.localeCompare(a.uploaded)||b.time.localeCompare(a.time)||a.id.localeCompare(b.id);
const bytesText=s=>new TextEncoder().encode(s).length;
function register(r){
 r.uid=r.uid||r.id;r.uploaded=r.uploaded||r.time;
 if(!r.bytes)r.bytes=r.src?bytesData(r.src):bytesText(r.content||textContent(r));
 records.push(r)
}
async function read(r){
 if(!r)throw Error('数据不存在。');
 if(r.local){const b=await db.get(r.id);if(!b)throw Error('本机文件不可用。');return b}
 if(r.version)return dcCloud(r.version).blob;
 if(r.src)return blobOf(r.src);
 return new Blob([r.content||textContent(r)],{type:r.content?'text/csv;charset=utf-8':'application/json;charset=utf-8'})
}
const makeJson=(t,row,code,cat,subtype,payload,extra={})=>{
 const id=extra.id||`${code}-${t.id}-${row.k+1}`;
 register({id,category:cat,subtype,kind:'json',file:`${subtype}_${t.id}.json`,site:t.site,tube:t.tube,meter:parseInt(row.pos),device:t.bot,task:t.id,uid:t.uid+'_'+id,time:t.date+' '+row.time,payload,...extra})
};
function fromTask(t){
 for(const row of t.observed){
  const k=row.k,isMain=t.id==='XL-001',p=(code,cat,title,data,extra)=>makeJson(t,row,code,cat,title,data,extra);
  const info={项目:row.project,结果:row.result,记录:row.text};
  if(k===0||k===3)p('EVT','event',k===0?'道路通行记录':'台阶坡道记录',info);
  if(k===1){
   if(isMain){
    p('IMG','image','可见光图像',null,{id:example,file:'侧墙裂缝_112m.webp',src:$('evidence').src,kind:'image',pinned:true});
    p('VID','image','巡检视频',null,{id:'VID-2026-0001',file:'右洞巡检_102-126m.mp4',src:savedVideo,kind:'video',meter:102});
    p('IMG','image','抓拍原图',null,{id:'IMG-2026-0002',file:'右洞抓拍_102m.webp',src:savedCover,kind:'image',meter:102})
   }
   p('EVT','event',row.abnormal?'结构异常信号':'结构巡查记录',info)
  }
  if(k===2){
   if(isMain){
    p('MTR','machine','仪表照片',null,{id:'MTR-2026-0001',file:'机柜仪表_146m.png',src:dcCabinet('meter'),kind:'image'});
    p('LED','machine','指示灯图像',null,{id:'LED-2026-0001',file:'机柜灯态_146m.png',src:dcCabinet('lamp'),kind:'image'})
   }
   p('ELE','machine','仪表原始读数',isMain?{'温度 (℃)':36.5,'电压 (V)':220,'电流 (A)':5.6,运行灯:'亮',故障灯:'灭',备用灯:'灭'}:{...info,'温度 (℃)':t.sampleDay?[0,35.9,35.6,36.1,35.7,35.5,35.4][t.sampleDay]:round(31+1.3*t.loc),'电压 (V)':t.sampleDay?[0,221,220,220,219,221,220][t.sampleDay]:220+t.loc%2,'电流 (A)':t.sampleDay?[0,5.4,5.3,5.5,5.5,5.3,5.2][t.sampleDay]:round(4+t.loc*.4),运行灯:'亮',故障灯:row.abnormal?'亮':'灭'});
   if(row.abnormal)p('EVT','event','回路异常信号',info)
  }
  if(k===4){
   p('ENV','env','四合一气体',{'氧气 (%VOL)':20.9,'甲烷 (%LEL)':0,'一氧化碳 (ppm)':round(2.1+t.loc*.1),'硫化氢 (ppm)':0,说明:'四合一基线独立于 ESP32 模拟报警。'});
   p('TH','env','温湿度记录',{'温度 (℃)':round(23.6+t.loc*.3),'相对湿度 (%)':61+t.loc,'照度 (lx)':86+t.loc},{device:isMain?'HJ-01':t.bot,meter:isMain?46:parseInt(row.pos)})
  }
  if(k===5){
   if(isMain){
    const th=dcThermal();
    p('IR','heat','红外热成像',null,{id:'IR-2026-0001',file:'红外留证_170m.png',kind:'image',src:th.src,thermal:true});
    const csv='\uFEFF'+th.matrix.map(row=>row.join(',')).join('\r\n')+'\r\n';
    p('TMP','heat','温度矩阵',null,{id:'TMP-2026-0001',file:'温度矩阵_32×24.csv',kind:'csv',content:csv,thermal:true})
   }
   p('HOT','heat','热区记录',isMain?{'热区峰值 (℃)':41.6,'参照温度 (℃)':28.8,'温差 (℃)':12.8,最高温位置:'第 22 列 · 第 10 行',处理:'仅留证，未触发报警。'}:{'最高温度 (℃)':t.sampleDay?[0,40.3,39.7,40.1,38.6,38.8,38.2][t.sampleDay]:round(28.4+t.loc*.8),处理:'温度对照留证，未报警。'})
  }
  if(k===6)p('SMK','env','烟雾数据',{信号:row.ev?'已触发':'未触发',数字输入:row.ev?1:0,当前状态:row.ev?window.sitCore.phase(row.ev):'正常'});
  if(row.ev){
   const e=row.ev;
   for(const [key,title] of [['start','报警触发'],['scan','扫描响应'],['clear','信号解除'],['end','确认复位']]){
    if(!e[key])continue;
    const title2=(k===4?'气体':'烟雾')+title;
    p('EVT','event',title2,{信号名称:e.name,信号来源:e.from,动作:title,记录时间:e[key],报警次序:k===4?'第一次报警':'第二次报警',信号值:k===4?'独立模拟输入 31 %LEL':'烟雾数字输入触发'},{id:`EVT-${e.kind.toUpperCase()}-${key.toUpperCase()}`,time:t.date+' '+e[key],ev:e})
   }
  }
 }
}
function round(n){return Math.round(n*10)/10}
function rebuild(){
 taskList=window.inspection.tasks();records=[];pending=[];
 for(const t of taskList)fromTask(t);
 if(typeof aiStructureDemo==='function'){
  for(const [k,n] of [['leak','渗漏水'],['spall','剥落']]){
   const id='SIM-'+k.toUpperCase()+'-01',time=dayBefore(2)+' 09:00:00';
   register({id,file:n+'_合成样本.png',kind:'image',category:'image',subtype:'结构合成样本',device:'模拟样本',site:'合成样本',task:'',tube:'',meter:null,time,src:dcSimSrc[k]??=aiStructureDemo(k),sim:true})
  }
 }
 for(const version of ['v2','v1']){
  const point=dcCloud(version),time=dayBefore(version==='v1'?3:1)+' 14:42:00';
  register({id:'PCD-2026-000'+version[1],category:'point',kind:'point',subtype:'激光雷达点云',file:`三维点云_${version.toUpperCase()}.ply`,site:'独立点云样本',meter:null,tube:'',task:'',device:'LiDAR-01',time,version,count:point.count,bytes:point.bytes})
 }
 // 用三份可修复的模拟接入报文演示校验流程，不污染正式目录。
 const origin=records.find(r=>r.id==='ENV-LS-003-5')||records.find(r=>r.category==='env'&&r.time.slice(0,10)!==today);
 if(origin){
  const stages=[['dup','重复上传','与原始报文内容相同','去重'],['missing','字段缺失','里程字段为空','补齐里程'],['clock','时间偏差','终端时钟快 120 秒','同步时间']];
  for(const [key,title,desc,fix] of stages){
   if(state.govern[today+key])continue;
   const raw={...meta(origin),id:'QC-0'+(stages.findIndex(a=>a[0]===key)+1),file:`${title}_重传样例.json`,payload:origin.payload};
   if(key==='missing')raw.meter=null;
   if(key==='clock')raw.time=beijing(Date.parse(origin.time.replace(' ','T')+'+08:00')+120000);
   pending.push({key,title,desc,fix,raw,origin})
  }
 }
 records.push(...uploads);records.sort(order)
}
const iconFor=r=>r.kind==='video'?'ixplay':categories[r.category][1];
const typeMark=(k,labelText=label(k))=>`<span class="dc-class" style="--cc:${categories[k][2]}"><i></i>${esc(labelText)}</span>`;
const badge=(v,tone='mint')=>`<span class="dc-pill ${tone}">${esc(v)}</span>`;
const btn=(key,title,ico='',cls='',attr='')=>`<button class="dc-btn ${cls}" type="button" data-dc="${esc(key)}" ${attr}>${ico?icon(ico):''}${title}</button>`;
const head=(i,h,actions='')=>`<div class="dc-head"><h2>${icon(i)}${h}</h2><div class="dc-h-actions">${actions}</div></div>`;
const opt=(arr,current='')=>arr.map(p=>{const [v,l]=Array.isArray(p)?p:[p,p];return `<option value="${esc(v)}"${String(current)===String(v)?' selected':''}>${esc(l)}</option>`}).join('');
const pick=(name,placeholder,list,v=filters[name])=>`<select name="${name}" aria-label="${esc(placeholder)}">${opt([['',placeholder],...list],v)}</select>`;
const unique=key=>[...new Set(records.map(r=>r[key]).filter(Boolean))];
const tabButton=k=>btn('tab:'+k,label(k),navItems.find(v=>v[0]===k)[1],section===k?'current':'',section===k?'aria-current="page"':'');
const statusNote=()=>db.persistent&&durable?'已启用本地存储':'仅在本页保留';
function sidebar(){
 return `<aside class="dc-nav"><div class="dc-brand"><i>03</i><strong>数据中心</strong></div><nav aria-label="数据中心功能">
 ${navItems.map(([k,i],j)=>`${j===2?'<div class="dc-label">数据目录</div>':j===8?'<div class="dc-label">数据服务</div>':''}<button data-dc="tab:${k}" ${section===k?'aria-current="page"':''}>${icon(i)}${label(k)}${categories[k]?`<small>${records.filter(r=>r.category===k).length}</small>`:k==='quality'&&pending.length?`<em>${pending.length}</em>`:''}</button>`).join('')}</nav>
 <button data-dc="help" class="dc-local">${icon('dcDisk')}<span>${statusNote()}<small>离线演示</small></span></button></aside>`
}


const recent=()=>records.filter(r=>r.uploaded.slice(0,10)===today);
const storageSize=()=>records.reduce((a,r)=>a+r.bytes,0);
const passRate=()=>{const rejects=pending.length+state.failed.filter(x=>!x.closed).length;return Math.round(1000*records.length/Math.max(1,records.length+rejects))/10};
function kpis(){
 const n=recent().length;
 return `<div class="dc-kpis">${[
 ['find','dcDb','数据总量',pretty(records.length),'条','6 类数据','#55e6da'],
 ['today','dcUp','今日新增',pretty(n),'条',`昨日 ${records.filter(r=>r.uploaded.startsWith(dayBefore(1))).length} 条`,'#69baff'],
 ['access','bot','接入终端',5,'台','4 在线 · 1 离线','#50dfb7'],
 ['quality','dcTick','上传成功率',passRate(),'% ',`${pending.length+state.failed.filter(x=>!x.closed).length} 条待处理`,'#ffbd70'],
 ['disk','dcDisk','存储占用',...sizeOf(storageSize()).split(' '),`${uploads.length} 个本地文件`,'#ac9aff']
 ].map(([key,i,title,num,u,cap,col])=>`<button class="dc-card dc-kpi" data-dc="kpi:${key}" style="--cc:${col}"><span class="dc-metal">${icon(i)}</span><div>${title}<b>${num}<em>${u}</em></b><small>${cap}</small></div></button>`).join('')}</div>`
}
function trend(){
 const daily=chartTime==='7',n=daily?7:8,span=daily?86400000:10800000;
 const newest=daily?Date.parse(today+'T00:00:00+08:00'):Math.floor(Date.now()/span)*span;
 const data=Array.from({length:n},(_,i)=>{
  const start=newest-(n-1-i)*span,time=beijing(start),rr=records.filter(r=>r.uploaded>=time&&r.uploaded<beijing(start+span));
  return {time,caption:daily?(i===n-1?'今天':time.slice(5,10).replace('-','/')):time.slice(11,16),value:rr.length,files:rr}
 });
 const w=630,h=183,y0=148,x0=43,max=Math.max(4,Math.ceil(Math.max(...data.map(r=>r.value))/4)*4);
 const pos=data.map((d,i)=>[x0+i*(w-76)/(n-1),y0-122*d.value/max]);
 const path=pos.map(([x,y],i)=>{if(!i)return `M${x} ${y}`;let [u,v]=pos[i-1],m=(x+u)/2;return `C${m} ${v},${m} ${y},${x} ${y}`}).join('');
 return `<section class="dc-card dc-trend">${head('dcChart','机器人上传数据趋势',`<div class="dc-seg">${['7','24'].map(c=>btn('range:'+c,c==='7'?'近 7 日':'近 24 小时','',chartTime===c?'active':'')).join('')}</div>`)}
 <div class="dc-chart"><svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="上传条数 ${data.map(x=>x.caption+' '+x.value+'条').join('，')}">
 <defs><linearGradient id="dc-fade" x1="0" x2="0" y1="0" y2="1"><stop stop-color="#35ead7" stop-opacity=".36"/><stop offset="1" stop-color="#27bfce" stop-opacity=".01"/></linearGradient></defs>
 ${[0,1,2,3,4].map(k=>`<path d="M${x0} ${y0-k*30.5}H${w-24}" stroke="#3d637f" stroke-width=".85" stroke-dasharray="${k?'4 5':'none'}"/><text x="${x0-11}" y="${y0-k*30.5+4}" text-anchor="end">${k*max/4}</text>`).join('')}
 <path d="${path}V${y0}H${x0}Z" fill="url(#dc-fade)"/><path d="${path}" stroke="#4ae7d6" stroke-width="2.65"/>
 ${pos.map(([x,y],i)=>`<g class="dc-node" data-dc="bucket:${data[i].time}" tabindex="0" role="button" aria-label="${data[i].caption} ${data[i].value} 条"><rect x="${x-30}" y="0" width="60" height="181" fill="transparent"/><circle cx="${x}" cy="${y}" r="8" opacity="${i===n-1?.29:0}" fill="#55e9d6"/><circle cx="${x}" cy="${y}" r="4" fill="#082537" stroke="#61efdb" stroke-width="2.1"/><text x="${x}" y="${y-10}" text-anchor="middle" class="dc-qty">${data[i].value}</text><text x="${x}" y="172" text-anchor="middle">${data[i].caption}</text></g>`).join('')}
 </svg></div></section>`
}
function distribution(){
 let last=0;
 const pieces=catList.map(k=>{const value=records.filter(r=>r.category===k).length,percent=100*value/records.length,color=categories[k][2],before=last;last+=percent;return {k,value,percent,color,before}});
 return `<section class="dc-card dc-distribution">${head('dcRing','数据类型分布','<small>按入库条数</small>')}
 <div class="dc-donutArea"><div class="dc-donut"><svg viewBox="0 0 172 172" role="img" aria-label="六类入库数据的条数">
 <circle cx="86" cy="86" r="80" stroke="#315775" stroke-width="1.5" stroke-dasharray="1 4"/>
 <circle cx="86" cy="86" r="52" stroke="#2e5878" stroke-width="1"/>
 ${pieces.map(({k,value,percent,color,before})=>value?`<circle data-dc="tab:${k}" transform="rotate(-90 86 86)" cx="86" cy="86" r="65" stroke="${color}" stroke-width="18" pathLength="100" stroke-dasharray="${Math.max(.28,percent-.55)} 100" stroke-dashoffset="${-before}"><title>${label(k)} ${value} 条</title></circle>`:'').join('')}</svg>
 <div><b>${pretty(records.length)}</b><small>数据总量</small></div></div><div class="dc-legend">
 ${pieces.map(({k,value,percent})=>`<button data-dc="tab:${k}">${typeMark(k)}<b>${value}</b><small>${percent.toFixed(1)}%</small></button>`).join('')}</div></div></section>`
}
const thumb=r=>`<span class="dc-thumb" style="--cc:${categories[r.category][2]}">${r.src&&r.kind==='image'?`<img src="${r.src}" alt="">`:r.src&&r.kind==='video'?`<img src="${savedCover}" alt="">${icon('ixplay')}`:icon(iconFor(r))}</span>`;
const mainAction=r=>actionable(r)?btn('detect:'+r.id,analysis(r)?'查看检测':'智能检测','scan','quick'):btn('share:'+r.id,'调用数据','dcShare','quiet');
const fileCell=r=>`<button data-dc="view:${r.id}" class="dc-file">${thumb(r)}<span><b title="${esc(r.file)}">${esc(r.file)}</b><small>${esc(r.id)}</small></span></button>`;
function uploadTable(rows,full=false){
 if(!rows.length)return empty('没有匹配的数据',true);
 return `<div class="dc-tbl ${full?'full':''}"><table><thead><tr>${['文件名 / 数据编号',full?'数据类型':'数据来源',full?'来源 / 任务':'上传时间',full?'采集时间':'采集点位',...(full?['采集点位','大小']:[]),'状态','操作'].map(s=>`<th>${s}</th>`).join('')}</tr></thead>
 <tbody>${rows.map(r=>`<tr>
 <td>${fileCell(r)}</td>
 <td>${full?typeMark(r.category,r.subtype):esc(r.device)}</td>
 ${full?`<td>${esc(r.device)}<small>${esc(r.task||'独立样本')}</small></td>`:''}
 <td class="dc-mono">${(full?r.time:r.uploaded).slice(5).replace(' ','　')}</td>
 <td>${esc(r.meter===null?(r.sim?'合成样本':'独立样本'):r.site.replace('隧道',''))}${r.meter!==null?`<small>${esc(locationText(r))}</small>`:''}</td>
 ${full?`<td>${sizeOf(r.bytes)}</td>`:''}
 <td>${badge('已入库')}${actionable(r)?`<small class="${analysis(r)?'blue':'amber'}">${esc(result(r))}</small>`:''}</td>
 <td><div class="dc-ops">${btn('view:'+r.id,'预览','','link')}${btn('download:'+r.id,'下载','','link')}${r.task?btn('task:'+r.id,'关联任务','','link'):'<span>—</span>'}${mainAction(r)}</div></td>
 </tr>`).join('')}</tbody></table></div>`
}
let latestMode='cat';
function overview(){
 const list=latestMode==='cat'?['image','heat','machine','env','event','point'].map(k=>{
  const latest=records.find(r=>r.category===k);
  if(!latest)return null;
  const tied=records.filter(r=>r.category===k&&r.uploaded===latest.uploaded);
  return tied.find(r=>r.pinned)||tied.find(r=>r.kind==='image')||latest
 }).filter(Boolean):records.slice(0,6);
 return `<div class="dc-home">${kpis()}<div class="dc-graphs">${trend()}${distribution()}</div>
 <section class="dc-card dc-latest">${head('ixlist','最新上传数据',`<div class="dc-seg">${btn('latest:cat','各类最新','',latestMode==='cat'?'active':'')}${btn('latest:time','按时间','',latestMode==='time'?'active':'')}</div>${btn('upload','上传数据','dcUp','main')}${btn('tab:find','全部数据 ›','','link')}`)}
 ${uploadTable(list)}</section></div>`
}
function empty(title,reset=false){return `<div class="dc-empty">${icon('ixfolder')}<b>${title}</b>${reset?btn('reset','清除筛选','ixrefresh'):''}</div>`}
function pageNav(total,n){
 const count=Math.ceil(total/n);
 return `<div class="dc-pages"><small>共 ${pretty(total)} 条数据</small><div>${btn('page:'+(offset-1),'','ixleft','',`aria-label="上一页" ${offset?'':'disabled'}`)}
 ${Array.from({length:count},(_,i)=>Math.abs(offset-i)<=1||!i||i===count-1?btn('page:'+i,i+1,'',i===offset?'active':''):Math.abs(offset-i)===2?'…':'').join('')}
 ${btn('page:'+(offset+1),'','ixright','',`aria-label="下一页" ${offset+1>=count?'disabled':''}`)}</div></div>`
}
function matches(r,q){
 const norm=t=>String(t||'').toLowerCase().replace(/\s+/g,'');
 if(q.word&&!norm([r.id,r.file,r.task,r.site,r.device,r.subtype,r.payload?JSON.stringify(r.payload):''].join(' ')).includes(norm(q.word)))return false;
 for(const key of ['category','site','device','task','subtype','tube'])if(q[key]&&r[key]!==q[key])return false;
 if(q.result&&q.result!==result(r))return false;
 if(q.start&&r.time<q.start.replace('T',' '))return false;
 if(q.end&&r.time>q.end.replace('T',' ')+(q.end.length===16?':59':''))return false;
 if(q.min!==''&&q.min!=null&&(r.meter==null||r.meter<Number(q.min)))return false;
 if(q.max!==''&&q.max!=null&&(r.meter==null||r.meter>Number(q.max)))return false;
 if(q.bucket&&(r.uploaded<q.bucket||r.uploaded>=beijing(Date.parse(q.bucket.replace(' ','T')+'+08:00')+q.span)))return false;
 return true
}
const filterRows=q=>records.filter(r=>matches(r,q));
const inputText=(name,caption,type='text',extra='')=>`<input type="${type}" name="${name}" aria-label="${caption}" value="${esc(filters[name])}" placeholder="${caption}" ${extra}>`;
function catalog(){
 const find=section==='find',rows=filterRows({...filters,...(find?{}:{category:section})});
 const n=7;
 offset=Math.min(offset,Math.max(0,Math.ceil(rows.length/n)-1));
 const tags=unique('subtype').filter(v=>records.some(r=>r.category===section&&r.subtype===v));
 return `<section class="dc-card dc-library">${head(find?'ixsearch':categories[section][1],label(section),`${section==='point'?btn('versions','版本对比','layers'):''}${btn('manifest','导出清单','ixdown')}${btn('upload','上传数据','dcUp','main')}`)}
 <form id="dc-query" class="dc-query ${find?'extended':''}">
 <div><label class="dc-search">${icon('ixsearch')}${inputText('word','文件名 / 编号 / 关键词','search','maxlength="80"')}</label>${find?pick('category','全部类型',catOptions):pick('subtype','全部子类型',tags)}${pick('site','全部隧道',unique('site'))}${pick('task','全部任务',unique('task').sort())}${pick('device','全部设备',unique('device').sort())}
 ${!find?`${['image','heat','machine'].includes(section)?pick('result','检测状态',['待检测','待复核','已复核']):''}<button class="dc-btn main">查询</button>${btn('reset','重置')}`:''}</div>
 ${find?`<div><span>里程 (m)</span>${pick('tube','全部洞别',['右洞','左洞'])}${inputText('min','起点','number','step="any" min="0"')} 至 ${inputText('max','终点','number','step="any" min="0"')}<span>采集时间</span>${inputText('start','起始时间','datetime-local')} 至 ${inputText('end','结束时间','datetime-local')}
 <button class="dc-btn main">${icon('ixsearch')}查询</button>${btn('reset','重置')}</div>`:''}
 ${filters.bucket?`<div class="dc-bucket">上传时段　${filters.bucket} 起 ${filters.span/3600000} 小时${btn('reset','取消时段','close','link')}</div>`:''}<output class="dc-error" aria-live="polite"></output></form>
 ${section==='point'?`<div class="dc-banner">${icon('box')}内置点云为独立样本。V1 为抽稀演示版本，V2 保留全部点位，均支持三维预览及 PLY 导出。</div>`:''}
 ${gallery(rows)}${uploadTable(rows.slice(offset*n,(offset+1)*n),true)}
 ${rows.length?pageNav(rows.length,n):''}</section>`
}


const grid=(headers,items)=>`<div class="dc-tbl dc-simple"><table><thead><tr>${headers.map(x=>`<th>${x}</th>`).join('')}</tr></thead><tbody>${items.map(arr=>`<tr>${arr.map(x=>`<td>${x}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
const kv=(k,v)=>`<div class="dc-kv"><span>${k}</span><b>${esc(v)}</b></div>`;
const cards=items=>`<div class="dc-statrow">${items.map(([name,i,count,b])=>`<section class="dc-card"><span>${icon(i)}${name}</span><strong>${count}</strong><small>${b}</small></section>`).join('')}</div>`;
function access(){
 const rows=tunnels.map((s,i)=>{
  const id='TRON1-'+z(i+1),list=records.filter(r=>r.device===id);
  return [icon('bot')+id,s,badge(i===4?'离线':'在线',i===4?'gray':'mint'),list.length+' 条',list[0]?.uploaded||'—',i===4?'保留历史数据':badge('正常'),btn('dev:'+id,'查看数据','','link')]
 });
 const bad=pending.length+state.failed.filter(x=>!x.closed).length;
 return `<div class="dc-stack dc-access">${cards([['机器人接入','bot','4 / 5','在线终端 / 登记终端'],['已入库','dcDb',records.length+' 条','含 '+uploads.length+' 个本地文件'],['待处理','ixwarn',bad+' 条','含待校验及失败记录'],['本地接口','dcPlug',ready?'已就绪':'初始化中',statusNote()]])}
 <section class="dc-card">${head('dcPlug','数据接入',btn('api','本地接口说明','i')+btn('upload','上传数据','dcUp','main'))}${grid(['终端编号','所属隧道','连接状态','已入库','最近上传','数据接口','操作'],rows)}</section>
 <section class="dc-card">${head('dcUp','接入记录',btn('tab:quality','查看数据治理 ›','','link'))}
 ${grid(['文件名','数据来源','接入时间','上传状态','处理结果'],[
 ...state.failed.slice(0,4).map(x=>[esc(x.file),esc(x.device),x.at,badge(x.closed?'已处理':'上传失败',x.closed?'gray':'red'),esc(x.message)]),
 ...records.slice(0,4).map(r=>[btn('view:'+r.id,esc(r.file),'','link'),esc(r.device),r.uploaded,badge('已入库'),r.local?'本地文件校验通过':'离线演示回执'])
 ].sort((a,b)=>b[2].localeCompare(a[2])).slice(0,4))}</section></div>`
}
const issueTypes=[['dup','重复上传','dcImage','核对文件内容'],['missing','字段缺失','ixlist','核对必填元数据'],['clock','时间偏差','dcClock','对照源采集时间']];
const failureList=()=>state.failed.filter(x=>!x.closed);
function quality(){
 const bad=failureList();
 return `<div class="dc-stack">${cards([['数据校验','shield',records.length+' 条',state.checkTime?'上次检查 '+state.checkTime.slice(5):'已入库数据'],...issueTypes.map(([k,title,i,cap])=>[title,i,pending.filter(x=>x.key===k).length+' 条',cap])])}
 <section class="dc-card">${head('shield','数据治理',btn('validate','运行校验','dcTick','main'))}
 <div class="dc-banner">${icon('i')}三份模拟重传报文用于演示去重、缺失检查和时间同步。校验通过前单独存放，修复后与源记录合并。</div>
 ${pending.length||bad.length?grid(['接入报文','问题类型','检查结果','关联数据','操作'],[
 ...pending.map(x=>[esc(x.raw.file),badge(x.title,'amber'),x.desc,btn('view:'+x.origin.id,x.origin.id,'','link'),btn('fix:'+x.key,x.fix,'ixrefresh')]),
 ...bad.map(x=>[esc(x.file),badge('接入失败','red'),esc(x.message),esc(x.device),btn('ignore:'+x.id,'标记已处理','','link')])
 ]):empty('当前没有待处理的报文')}
 </section><section class="dc-card">${head('ixlist','治理记录',btn('audit','导出记录','ixdown','',state.audit.length?'':'disabled'))}
 ${state.audit.length?grid(['时间','处理动作','数据编号','结果'],state.audit.slice(0,15).map(x=>[x.at,esc(x.title),esc(x.id),esc(x.text)])):empty('运行校验或处理问题后可查看记录')}</section></div>`
}
function audit(title,id,text){
 state.audit.unshift({title,id,text,at:beijing()});state.audit=state.audit.slice(0,300);commit()
}
async function validate(){
 const b=root.querySelector('[data-dc="validate"]');b.disabled=true;b.textContent='校验中…';
 try{
  const keys=new Set(),hashes=new Set(),issues=[];
  for(const r of records){
   if(keys.has(r.id)||!r.device||!r.file||!r.bytes||(r.meter!==null&&(!Number.isFinite(r.meter)||r.meter<0))||!Number.isFinite(Date.parse(r.time.replace(' ','T')+'+08:00')))issues.push(r.id);
   keys.add(r.id);
   if(r.local){
    const blob=await read(r);
    if(blob.size!==r.bytes||await db.validate(blob,r.file,r.category)||await db.digest(blob)!==r.hash||hashes.has(r.hash))issues.push(r.id);
    hashes.add(r.hash)
   }
  }
  for(const x of pending){
   const source=x.origin,raw=x.raw;
   if(x.key==='dup')x.desc=JSON.stringify(source.payload)===JSON.stringify(raw.payload)?'与原始报文内容相同':'报文已改变';
   if(x.key==='missing')x.desc=raw.meter===null?'缺少里程，源记录为 '+source.meter+' m':'里程完整';
   if(x.key==='clock')x.desc=`终端 ${raw.time.slice(11)}，参考 ${source.time.slice(11)}`
  }
  state.checkTime=beijing();
  audit('数据校验','全库',`入库 ${records.length} 条，${issues.length?'异常编号 '+issues.join('、'):'全部通过'}。待处理报文 ${pending.length+failureList().length} 条。`);
  if(visible&&section==='quality'){render();note('校验完成，结果已写入治理记录。')}
 }finally{b.disabled=false}
}
function fix(key,confirm=false){
 const item=pending.find(x=>x.key===key);if(!item)return;
 const {raw,origin}=item;
 const differences={dup:['重复内容',raw.file,'保留 '+origin.id],missing:['里程',raw.meter??'缺失',origin.meter+' m'],clock:['采集时间',raw.time,origin.time]}[key];
 if(!confirm)return show('处理'+item.title,`<div class="dc-info">${kv('重传报文',raw.file)}${kv('源数据',origin.id)}${kv(differences[0],differences[1])}${kv('处理后',differences[2])}</div><p>本次仅处理模拟重传报文，保留源数据及其采集记录。</p>${footer(btn('correct:'+key,'确认'+item.fix,'check','main'))}`);
 raw.meter=origin.meter;raw.time=origin.time;
 if(JSON.stringify(raw.payload)!==JSON.stringify(origin.payload))throw Error('内容不一致，无法合并。');
 state.govern[today+key]={at:beijing(),source:origin.id,corrected:{meter:raw.meter,time:raw.time}};
 audit(item.fix,origin.id,`${differences[1]} → ${differences[2]}，已合并重传报文。`);
 modal.close();rebuild();render();note('处理完成，源记录已保留。')
}
const clients=['智能检测','风险研判','智能体协同'];
function logCall(r,i){
 state.calls.unshift({at:beijing(),id:r.id,uid:identity(r),file:r.file,client:clients[i],task:r.task});
 state.calls=state.calls.slice(0,250);commit()
}
async function invoke(r,i){
 if(!r||!clients[i])throw Error('请选择有效数据和调用方。');
 const blob=await read(r);
 logCall(r,i);return {metadata:{...meta(r),detection:result(r),review:analysis(r)?{...analysis(r)}:null},blob}
}
// 可供同页业务模块调用的本地接口，无需对外发送文件。
window.xlDataHub=Object.freeze({
 ingest:enqueue,
 async list(q={}){await loaded;rebuild();return filterRows(q).map(r=>({...meta(r),detection:result(r)}))},
 async read(id,consumer='智能体协同'){await loaded;rebuild();return invoke(lookup(id),clients.indexOf(consumer))}
});
function sharePage(){
 return `<div class="dc-stack"><section class="dc-card">${head('dcShare','数据共享',btn('api','调用说明','i'))}
 <div class="dc-clients">${clients.map((name,i)=>`<div><strong>${icon(['scan','shield','nodes'][i])}${name}</strong>
 <p>${['调取原图，在 04 工作台中增强、检测并复核。','调取异常信号和关联证据，核对同一任务的报警记录。','按任务汇总多源记录，生成可下载的本地分析材料。'][i]}</p>
 <div>${btn('choose:'+i,'选择数据','dcShare',i===0?'main':'')}<small>已调用 ${state.calls.filter(c=>c.client===name).length} 次</small></div></div>`).join('')}</div>
 <div class="dc-banner">${icon('i')}共享在当前浏览器内完成。风险研判可定位关联记录，智能体协同可从关联事件发起流程，未连接外部服务。</div></section>
 <section class="dc-card">${head('time','数据调用记录',btn('calls','导出记录','ixdown','',state.calls.length?'':'disabled'))}
 ${state.calls.length?grid(['调用时间','调用方','数据编号','文件名','任务','结果'],state.calls.slice(0,20).map(c=>[c.at,esc(c.client),lookup(c.id)&&identity(lookup(c.id))===c.uid?btn('view:'+c.id,esc(c.id),'','link'):esc(c.id),esc(c.file),esc(c.task||'—'),badge('已读取')])):empty('暂未调用数据')}</section></div>`
}
function shareForm(r,client=actionable(r)?0:1){
 const options=records.filter(x=>client!==0||actionable(x));
 show('选择共享数据',`<form id="dc-invoke" class="dc-form"><label>调用方<select name="client">${opt(clients.map((c,i)=>[i,c]),client)}</select></label>
 <label>数据文件<select required name="entry">${opt(options.map(x=>[x.id,x.id+'　'+x.file]),r?.id)}</select></label>
 <p>调用方将读取所选文件和任务来源。此操作不会向浏览器外发送数据。</p>${footer('<button class="dc-btn main">确认调用</button>')}</form>`)
}
let prepared;
async function sendTo(id,i){
 const r=lookup(id);if(!r)return;
 if(!i)return detect(r);
 const {metadata,blob}=await invoke(r,i);
 const entries=r.task?records.filter(x=>x.task===r.task):[r];
 const hits=entries.filter(x=>x.category==='event'&&/报警触发|异常信号/.test(x.subtype));
 prepared={用途:clients[i],时间:beijing(),来源:metadata,文件字节:blob.size,关联记录:entries.map(meta),关联异常:hits.map(h=>({id:h.id,描述:h.payload})),检测复核:analysis(r)||null,说明:'离线数据调用材料，未执行外部模型推理。'};
 show(clients[i]+' · 调用结果',`<div class="dc-info">${kv('已读取',r.file)}${kv('文件大小',sizeOf(blob.size))}${kv('任务编号',r.task||'独立样本')}${kv('关联记录',entries.length+' 条')}${kv('结构与设备异常、报警触发',hits.length+' 条')}</div>
 <p>${hits.map(x=>`${esc(x.subtype)}　${esc(x.time.slice(11))}`).join('<br>')||'关联记录中暂无报警触发或异常信号。'}</p>
 ${footer((i===1?btn('risk:'+r.id,'进入风险研判','shield','quick'):i===2?btn('team:'+r.id,'进入智能体协同','nodes','quick'):'')+btn('package','下载调用材料','ixdown','main'))}`);
 if(section==='share')render()
}
function uploadForm(){
 const current=categories[section]?section:'image',eligible=taskList.filter(t=>t.start&&t.status!=='待执行');
 show('上传数据',`<form id="dc-upload" class="dc-form">
 <div class="dc-fields"><label>数据目录<select name="category">${opt(catOptions,current)}</select></label>
 <label>关联任务<select name="task" required>${opt(eligible.map(t=>[t.id,t.id+'　'+t.title]),filters.task||'XL-001')}</select></label>
 <label>所属隧道 / 洞别<output id="dc-site"></output></label>
 <label>数据来源<select name="device"></select></label>
 <label>采集里程（m）<input name="meter" required type="number" min="0" max="999999" step="any" value="112"></label>
 <label>采集时间<input name="taken" required type="datetime-local" step="1" max="${beijing().replace(' ','T')}"></label></div>
 <label>端侧初检（可选）<input name="edge" maxlength="120" placeholder="例如　疑似渗漏水，需复核"></label><label class="dc-uploadbox">${icon('dcUp')}<b>选择本地文件</b><span id="dc-formats"></span><input type="file" name="file" required></label>
 <p>文件保存在本机浏览器中，单个文件不超过 50 MB。校验通过后自动入库并生成编号。</p>
 <output class="dc-error" role="status"></output>${footer('<button class="dc-btn main">校验并入库</button>')}</form>`);
 const f=$('dc-upload'),ui=f.elements;
 const fill=()=>{
  const t=eligible.find(x=>x.id===ui.task.value);
  $('dc-site').textContent=t.site+' · '+t.tube;
  ui.device.innerHTML=opt([t.bot,...(t.loc===0?['HJ-01']:[]),'LiDAR-01']);
  const row=t.observed.find(r=>r.k===({image:1,point:0,env:4,heat:5,machine:2,event:6})[ui.category.value])||t.observed.at(-1);
  ui.meter.value=parseInt(row?.pos)||0;
  ui.taken.value=t.date+'T'+(row?.time||t.start);
  ui.taken.max=beijing().replace(' ','T');
  const formats={image:'jpg jpeg png webp mp4 webm',point:'ply pcd xyz',env:'json csv',heat:'jpg jpeg png webp json csv',machine:'jpg jpeg png webp json csv',event:'json csv'}[ui.category.value];
  $('dc-formats').textContent=formats.replace('jpeg ','').toUpperCase().replaceAll(' ',' · ');
  ui.file.accept=formats.split(' ').map(e=>'.'+e).join(',')
 };
 ui.category.onchange=ui.task.onchange=fill;fill()
}
async function receive(form){
 const v=Object.fromEntries(new FormData(form)),err=form.querySelector('.dc-error'),submit=form.querySelector('button:not([type])');
 submit.disabled=true;err.textContent='正在校验文件格式与重复内容…';
 try{
  const r=await enqueue(v.file,v);
  if(form.isConnected&&modal.open){modal.close();navigate('find',{word:r.id})}
  note(db.persistent?'文件已入库，编号 '+r.id:'浏览器限制本地存储，文件仅在本页有效，请及时下载。')
 }catch(e){err.textContent=e.message}finally{submit.disabled=false}
}
let receiving=Promise.resolve();
function enqueue(file,details={}){
 const v={...details};
 const next=receiving.then(()=>ingest(file,v));
 receiving=next.catch(()=>{});
 return next
}
async function ingest(file,v){
 await loaded;rebuild();
 const t=taskList.find(t=>t.id===v.task&&t.start&&t.status!=='待执行');
 if(!(file instanceof File)||!file.name)throw Error('请选择本地文件。');
 if(!t||!catList.includes(v.category))throw Error('请指定有效的数据目录及已开始的任务。');
 v.device=v.device||t.bot;
 if(![t.bot,...(t.loc===0?['HJ-01']:[]),'LiDAR-01'].includes(v.device))throw Error('来源设备与任务不匹配。');
 if(!['number','string'].includes(typeof v.meter)||!String(v.meter).trim()||!(Number(v.meter)>=0&&Number(v.meter)<=999999))throw Error('请填写有效的采集里程。');
 v.taken=String(v.taken||beijing()).replace(' ','T');
 const ms=Date.parse(v.taken+'+08:00');
 if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?$/.test(v.taken)||!Number.isFinite(ms)||ms>Date.now()||beijing(ms).replace(' ','T').slice(0,v.taken.length)!==v.taken)throw Error('请使用有效的北京时间，不能晚于当前时间。');
 let issue='';
 try{
  issue=await db.validate(file,file.name,v.category);
  if(issue)throw Error(issue);
  const hash=await db.digest(file);
  for(const r of records.filter(x=>x.bytes===file.size)){
   const existing=r.hash||cache.get(r.id)||await db.digest(await read(r));
   if(!r.local)cache.set(r.id,existing);
   if(existing===hash){issue='已拦截重复上传，原记录为 '+r.id;throw Error(issue)}
  }
  const id='UP-'+Date.now().toString(36).toUpperCase()+'-'+Math.random().toString(36).slice(2,6).toUpperCase();
  const ext=file.name.split('.').at(-1).toLowerCase(),kind=/^(jpg|jpeg|webp|png)$/.test(ext)?'image':/^(mp4|webm)$/.test(ext)?'video':v.category==='point'?'point':ext;
  const subtype=kind==='image'?({image:'可见光图像',machine:'机电照片',heat:'红外热成像'})[v.category]:kind==='video'?'巡检视频':kind==='point'?'激光雷达点云':label(v.category).replace('数据','')+'记录';
  const r={id,file:file.name,category:v.category,subtype,kind,device:v.device,meter:Number(v.meter),site:t.site,tube:t.tube,task:t.id,bytes:file.size,local:true,hash,edge:String(v.edge||'').trim().slice(0,120),time:v.taken.replace('T',' ')+(v.taken.length===16?':00':''),uploaded:beijing()};
  const blob=file.slice(0,file.size,file.type);
  await db.put(r,blob);uploads.unshift(r);rebuild();render();
  return {...meta(r),detection:result(r)}
 }catch(e){
  if(issue){state.failed.unshift({id:'F'+Date.now(),at:beijing(),message:issue,file:file.name,device:v.device});state.failed=state.failed.slice(0,50);commit();render()}
  throw e
 }
}

function download(name,content,mime='application/json'){
 const obj=typeof content==='string'?new Blob([content],{type:mime+';charset=utf-8'}):content;
 const a=document.createElement('a');a.href=URL.createObjectURL(obj);a.download=name.replace(/[\\/:*?"<>|\x00-\x1f]/g,'_');
 document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),30000)
}
function manifest(){
 const rows=filterRows({...filters,...(categories[section]?{category:section}:{})});
 if(!rows.length){note('当前筛选条件下没有可导出的数据。');return}
 const values=[['数据编号','文件名','目录','类型','隧道','洞别','里程(m)','设备','任务','采集时间','上传时间','字节数','入库状态','检测状态'],...rows.map(r=>[r.id,r.file,label(r.category),r.subtype,r.site,r.tube,r.meter,r.device,r.task,r.time,r.uploaded,r.bytes,'已入库',result(r)])];
 const quote=v=>{const s=String(v??'');return '"'+(/^\s*[+\-@=]/.test(s)?"'":'')+s.replaceAll('"','""')+'"'};
 download('数据清单_'+today+'.csv','\uFEFF'+values.map(a=>a.map(quote).join(',')).join('\r\n'),'text/csv')
}
function footer(tools){return `<div class="dc-foot">${btn('close','关闭')}${tools}</div>`}
let previewURL='';
function disposePreview(){
 modal.querySelector('video')?.pause();
 if(previewURL){URL.revokeObjectURL(previewURL);previewURL=''}
}
function show(title,body,wide=false){
 disposePreview();modal.className=wide?'dc-wide':'';
 modal.innerHTML=`${head('dcDb',`<span id="dc-heading">${esc(title)}</span>`,btn('close','','close','quiet','aria-label="关闭"'))}<div class="dc-modal-body">${body}</div>`;
 if(!modal.open)modal.showModal();modal.scrollTop=0
}
function describe(r){
 const review=analysis(r);
 return `<div class="dc-about">${kv('数据编号',r.id)}${kv('数据来源',r.device)}${kv('所属隧道',r.site)}${kv('采集位置',locationText(r))}${kv('所属任务',r.task||'独立样本')}${kv('数据类型',r.subtype)}${kv('采集时间',r.time)}${kv('上传时间',r.uploaded)}${r.edge?kv('端侧初检',r.edge):''}${kv('文件大小',sizeOf(r.bytes))}${kv('上传状态','已入库')}${actionable(r)?kv('检测状态',result(r)):''}${review?kv('检测结果',review.conclusion)+(review.note?kv('复核意见',review.note):'')+kv('更新时间',review.at):''}</div>`
}
function mediaPanel(r){
 if(r.thermal)return `<div class="dc-thermal"><img id="dc-thermal" src="${dcThermal().src}" alt="红外留证，点击热像逐点测温"><output id="dc-temperature">第 22 列 · 第 10 行　41.6 ℃　最高温</output><small>32 × 24 温度矩阵　·　点击图像读取测温点</small></div>`;
 if(r.kind==='image')return `<img id="dc-photo" alt="${esc(r.file)}" title="点击放大原图">${r.id===example?'<p>右洞 112 m · 可见光原图，未叠加检测框</p>':''}`;
 if(r.kind==='video')return '<video id="dc-film" controls playsinline muted preload="metadata"></video>';
 if(r.kind==='point')return `<div class="dc-object">${icon('box')}<b>${r.version?pretty(r.count)+' 个点 · '+r.version.toUpperCase():'本地点云文件'}</b><p>${r.version?'独立样本，坐标未与隧道模型配准。':'预览时按点数自动抽稀，下载保留原始文件。'}</p>${btn('cloud:'+r.id,'三维预览','box','main')}<output class="dc-error"></output></div>`;
 if(r.local)return '<pre id="dc-text"></pre>';
 return `<div class="dc-values">${Object.entries(r.payload).map(([k,v])=>kv(k,v)).join('')}${r.ev?`<div class="dc-signals">${[['触发','start'],['扫描','scan'],['解除','clear'],['复位','end']].map(([key,field])=>`<span>${key}<b>${r.ev[field]||'—'}</b></span>`).join('')}</div>`:''}</div>`
}
async function preview(r){
 if(!r)return;
 focusId=r.id;
 show('数据预览 · '+r.file,`<div class="dc-preview"><div class="dc-object">${mediaPanel(r)}</div>${describe(r)}</div>
 ${footer((r.local?btn('remove:'+r.id,'移除本地副本','','danger'):'')+(r.task?btn('task:'+r.id,'关联任务','ixlist'):'')+btn('download:'+r.id,'下载','ixdown')+btn('share:'+r.id,'数据共享','dcShare')+(actionable(r)?btn('detect:'+r.id,'智能检测','scan','main'):''))}`,true);
 const pic=$('dc-photo')||$('dc-film');
 if(pic){
  if(r.src)pic.src=r.src;
  else{const source=await read(r);if(!pic.isConnected||!modal.open)return;previewURL=URL.createObjectURL(source);pic.src=previewURL}
  if(pic.id==='dc-photo')pic.onclick=()=>pic.classList.toggle('zoom')
 }
 if(r.thermal)$('dc-thermal').onclick=e=>{
  const rect=e.target.getBoundingClientRect(),x=clamp(Math.floor((e.clientX-rect.left)*32/rect.width),0,31),y=clamp(Math.floor((e.clientY-rect.top)*24/rect.height),0,23);
  $('dc-temperature').textContent=`第 ${x+1} 列 · 第 ${y+1} 行　${dcThermal().matrix[y][x].toFixed(1)} ℃`+(x===21&&y===9?'　最高温':'')
 };
 const pre=$('dc-text');
 if(pre){
  const b=await read(r),subset=await b.slice(0,80000).arrayBuffer();let plain;
  try{plain=new TextDecoder('utf8',{fatal:true}).decode(subset)}catch{plain=new TextDecoder('gb18030').decode(subset)}
  try{if(r.kind==='json')plain=JSON.stringify(JSON.parse(plain),null,2)}catch{}
  pre.textContent=plain+(b.size>80000?'\n\n内容较长，下载文件可查看完整数据。':'')
 }
}
function versions(){
 show('三维点云 · 历史版本',`<p>两个版本来自原包同一份 XYZI 点云。V1 每四点取一点，V2 保留全部点位，演示不同采样精度。</p>
 ${records.filter(r=>r.version).map(r=>`<div class="dc-version"><span>${r.version.toUpperCase()}　${pretty(r.count)} 个点<small>${r.time}　${sizeOf(r.bytes)}</small></span>${btn('cloud:'+r.id,'三维预览','box')}${btn('download:'+r.id,'下载','ixdown')}</div>`).join('')}`)
}
function help(){
 show('数据中心 · 演示说明',`<p>采集目录与 02 的任务回执同步。XL-001 的裂缝原图与录像取自原包，机柜图片按原始读数模拟生成。激光雷达点云为独立样本。</p><p>上传成功率按入库条数占入库与待处理总数的比例计算。占用为可下载文件的字节数之和。趋势按上传时间统计，可点击图中数据点筛选。</p><p>本地接入支持单个 50 MB 以内的文件。${statusNote()}，建议及时导出。机器人与传感器为演示数据。04 在本地分析图像与温度矩阵，渗漏水和剥落为合成样本。</p>${footer(btn('tab:access','查看接入','dcPlug','main'))}`)
}
let riskView=null;
function leaveDetect(){
 dest.classList.remove("fx-host");
 if(riskView){riskView.dispose();riskView=null}
 shell.classList.remove('fx-open','tm-open','ld-open','wo-open','kb-open');dest.setAttribute('aria-label','04 智能检测');

 dest._dcRelease?.();dest.hidden=true;dest.innerHTML='';shell.classList.remove('dc-detecting');
 if(viewURL){URL.revokeObjectURL(viewURL);viewURL=''}
 detecting=false
}
function returnData(){
 leaveDetect();root.hidden=false;render();try{history.replaceState({layer:'data'},'','#data')}catch{}
}
async function detect(r,push=true){
 if(modal.open)modal.close();
 ++token;leaveDetect();detecting=true;root.hidden=true;dest.hidden=false;dest.scrollTop=0;shell.classList.add('dc-detecting');
 if(push&&location.hash!=='#detect')try{history.pushState({layer:'detect',image:r?.id},'','#detect')}catch{}
 await dcDetect(dest,r,returnData);
}

function drawPage(){
 return categories[section]||section==='find'?catalog():section==='home'?overview():section==='access'?access():section==='quality'?quality():sharePage()
}
function render(){
 if(!visible||detecting)return;
 const y=root.querySelector('.dc-stage')?.scrollTop||0;
 unmountMaps();root.innerHTML=`${sidebar()}<div class="dc-stage">${drawPage()}</div>`;
 root.querySelector('.dc-stage').scrollTop=y;
 for(const el of root.querySelectorAll('[data-map-version]'))miniClouds.push(window.mountDcCloud(el,el.dataset.mapVersion));
 const a=root.querySelector('nav [aria-current]');
 if(a&&a.parentElement.scrollWidth>a.parentElement.clientWidth)a.parentElement.scrollLeft=a.offsetLeft-a.parentElement.offsetLeft-10
}
function navigate(k,q={}){
 root.scrollTop=0;
 if(modal.open)modal.close();if(detecting)returnData();
 section=k;offset=0;filters={...q};render();root.querySelector('.dc-stage').scrollTop=0
}
const demoHandler=$('demo').onclick;
$('demo').onclick=()=>riskView?riskView.help():detecting?dest._aiHelp?.():visible?help():demoHandler();
async function open(which='data',push=true,task=''){
 if(riskView){
  if(which===(riskView.orders?'orders':riskView.knowledge?'knowledge':riskView.command?'command':riskView.team?'team':'risk')&&push&&!task){riskView.home();return}
  if(which==='data'&&push)try{history.pushState({layer:'data'},'','#data')}catch{}
  leaveDetect();root.hidden=false;
 }
 if((which==='risk'||which==='team'||which==='command'||which==='orders'||which==='knowledge')&&detecting)leaveDetect();

 if(visible&&detecting&&which==='data'){returnData();return}
 if(visible&&detecting&&which==='detect'&&push){dest._aiHome?.();return}
 if(window.inspection.visible())window.inspection.close(false);
 if(!visible){
  closeAside();media.pause();spin=playing=false;stopCut();if(focused)cleanMode(false);
  for(const el of shell.children)if(!['HEADER','DIALOG'].includes(el.tagName)&&el!==root&&el!==dest&&el.id!=='toast'&&!el.inert){el.inert=true;el.setAttribute('data-dc-rest','')}
  visible=true;shell.classList.add('dc-open');root.hidden=false;
  const d=document.querySelector('.sv-directory');d.innerHTML=icon('ixleft')+'综合态势';d.title='返回综合态势';d.setAttribute('aria-label',d.title);
  window.inspection.remember();
  if(which!=='risk'&&which!=='team'&&which!=='command'&&which!=='orders'&&which!=='knowledge'&&push&&location.hash!=='#data')try{
   if(!location.hash&&in3)history.replaceState(history.state,'','#xrx1');
   history.pushState({layer:'data'},'','#data')
  }catch{}
 }
 const marker=++token;
 await loaded;if(!visible||token!==marker)return;
 if(which==='risk'||which==='team'||which==='command'||which==='orders'||which==='knowledge'){
  const tm=which==='team',ld=which==='command',wo=which==='orders',kb=which==='knowledge';rebuild();unmountMaps();if(modal.open)modal.close();
  if(!root.querySelector('.dc-stage'))navigate('home');
  leaveDetect();root.hidden=true;dest.hidden=false;dest.setAttribute('aria-label',wo?'08 工单闭环':kb?'09 知识中心':ld?'07 联动指挥':tm?'06 智能体协同':'05 风险研判');dest.scrollTop=0;
  detecting=true;shell.classList.add('dc-detecting',wo?'wo-open':kb?'kb-open':ld?'ld-open':tm?'tm-open':'fx-open');
  if(push&&location.hash!=='#'+which)try{
   if(!location.hash&&in3)history.replaceState(history.state,'','#xrx1');
   history.pushState({layer:which},'','#'+which)
  }catch{}
  if(tm&&task.includes('|')){const [q,lc]=task.split('|');task=q;try{history.replaceState({layer:which,focusFX:q,lc},'','#team')}catch{}}riskView=wo||kb?makeRisk(dest,'',false,which,task||history.state?.woid||history.state?.kfocus||''):ld?makeCommand(dest,task||history.state?.ld||''):makeRisk(dest,task||history.state?.focusFX||'',tm);
  return
 }
 if(which==='detect'&&root.querySelector('.dc-stage')){rebuild();return detect(lookup(history.state?.image||example)||records.find(actionable),push)}
 rebuild();navigate(task?'find':'home',task?{task}:{});
 if(which==='detect')await detect(lookup(history.state?.image||example)||records.find(actionable),push)
}
function close(replace=true){
 ++token;visible=false;if(modal.open)modal.close();
 unmountMaps();leaveDetect();root.innerHTML='';root.hidden=true;
 for(const el of Q('[data-dc-rest]')){el.inert=false;el.removeAttribute('data-dc-rest')}
 shell.classList.remove('dc-open');
 const d=document.querySelector('.sv-directory');d.innerHTML=icon('layers')+'专业模块';d.title='专业模块';d.setAttribute('aria-label',d.title);
 if(replace)try{history.replaceState(null,'',in3?'#xrx1':'#region')}catch{}
 repaint()
}
function linkedTask(r){
 if(!taskList.some(t=>t.id===r.task)){note('本轮未找到对应的巡检任务。');return}
 close(false);window.inspection.open();window.inspection.focusTask(r.task)
}
async function act(action){
 const at=action.indexOf(':'),key=at===-1?action:action.slice(0,at),v=at===-1?'':action.slice(at+1),r=lookup(v);
 switch(key){
  case 'tab':return navigate(v);
  case 'page':offset=+v;return render();
  case 'reset':return navigate(section);
  case 'range':chartTime=v;return render();
  case 'latest':latestMode=v;return render();
  case 'bucket':return navigate('find',{bucket:v,span:chartTime==='7'?86400000:10800000});
  case 'kpi':if(v==='disk')return show('存储占用 · '+sizeOf(storageSize()),`<div class="dc-info">${catList.map(k=>kv(label(k),sizeOf(records.filter(r=>r.category===k).reduce((n,x)=>n+x.bytes,0)))).join('')}</div><p>按各类文件的实际导出字节数统计，含演示样本和本地上传文件。</p>`);
   return v==='today'?navigate('find',{bucket:today+' 00:00:00',span:86400000}):navigate(v);
  case 'close':modal.close();return;
  case 'view':return preview(r);
  case 'task':return linkedTask(r);
  case 'detect':return detect(r);
  case 'download':return download(r.file,await read(r));
  case 'share':return shareForm(r);
  case 'choose':return shareForm(lookup(example),+v);
  case 'manifest':return manifest();
  case 'versions':return versions();
  case 'cloud':{
   let batch;
   if(!r.version){
    try{batch=await dcLocalPoints(await read(r),r.file)}catch(e){modal.querySelector('.dc-error').textContent=e.message;return}
   }
   window.openSituationCloud(r.version,batch?.encoded);
   const hint=document.querySelector('#situation-cloud .sc-hint span');
   if(hint)hint.textContent=batch?`${r.file}　原始 ${pretty(batch.count)} 点，预览 ${pretty(batch.sampled)} 点。`:r.file+'　独立点云样本，未与隧道模型配准。';
   return
  }
  case 'dev':return navigate('find',{device:v});
  case 'help':return help();
  case 'upload':return uploadForm();
  case 'remove':return show('移除本地副本',`<p>确认从当前浏览器移除「${esc(r.file)}」及本机入库记录？电脑上的原文件和已归档的检测证据会保留。</p>${footer(btn('confirmRemove:'+r.id,'确认移除','','danger'))}`);
  case 'confirmRemove':if(!r.local)return;await db.remove(r.id);uploads=uploads.filter(x=>x.id!==r.id);modal.close();rebuild();navigate(section);note('已移除本地副本。');return;
  case 'validate':return validate();
  case 'fix':case 'correct':return fix(v,key==='correct');
  case 'ignore':{
   const e=state.failed.find(x=>x.id===v);e.closed=true;audit('接入失败处理',e.id,'保留失败记录，未写入文件：'+e.file);return render()
  }
  case 'audit':return download('治理记录.json',JSON.stringify(state.audit,null,2));
  case 'calls':return download('调用记录.json',JSON.stringify(state.calls,null,2));
  case 'team':return open('team',true,v);
  case 'risk':return open('risk',true,v);
  case 'package':return download('调用材料_'+prepared.来源.id+'.json',JSON.stringify(prepared,null,2));
  case 'api':return show('同页数据调用',`<p>同页接口支持文件入库、元数据查询与原件读取。读取操作写入调用记录。文件只在本机处理。</p><pre>// file 为用户选取的 File 对象，时间默认为当前北京时间
await xlDataHub.ingest(file, {
  task: "XL-001", category: "image", meter: 112,
  device: "TRON1-01"
})

await xlDataHub.list({ task: "XL-001" })\n\nconst { metadata, blob } = await xlDataHub.read(\n  "IMG-2026-0001", "风险研判"\n)</pre><p>可用调用方为智能检测、风险研判、智能体协同。检索条件可使用 task、device、site、category、min、max、start、end。</p>`)
 }
}
const fail=err=>{if(modal.open){const o=modal.querySelector('.dc-error');if(o){o.textContent=err.message;return}modal.close()}note(err.message||'操作未完成，请重试。')};
for(const target of [root,modal]){
 target.addEventListener('click',e=>{const b=e.target.closest('[data-dc]');if(b&&!b.disabled)act(b.dataset.dc).catch(fail)});
 target.addEventListener('submit',e=>{
  e.preventDefault();const f=e.target;
  if(f.id==='dc-upload'){receive(f).catch(fail);return}
  const q=Object.fromEntries(new FormData(f));
  if(f.id==='dc-invoke'){sendTo(q.entry,+q.client).catch(fail);return}
  if(f.id==='dc-query'){
   if(q.min&&q.max&&Number(q.min)>Number(q.max)){f.querySelector('.dc-error').textContent='起点里程不能大于终点。';return}
   if(q.start&&q.end&&q.start>q.end){f.querySelector('.dc-error').textContent='开始时间不能晚于结束时间。';return}
   if(filters.bucket)Object.assign(q,{bucket:filters.bucket,span:filters.span});navigate(section,q)
  }
 })
}
root.addEventListener('keydown',e=>{if(e.target.matches('g[data-dc]')&&['Enter',' '].includes(e.key)){e.preventDefault();act(e.target.dataset.dc).catch(fail)}});
modal.addEventListener('change',e=>{if(e.target.name==='client')shareForm(lookup($('dc-invoke').elements.entry.value),+e.target.value)});
modal.addEventListener('close',()=>{if(!modal.open){disposePreview();modal.innerHTML='';if(visible&&section==='quality')render()}});



const cache89=window.__work89??={},files89=window.__woBlobs??new Map();window.__woBlobs=files89;
function read89(uid){
 const k='xunlian-89-v1-'+uid;
 if(!cache89[k]){try{cache89[k]=JSON.parse(localStorage.getItem(k)||'null')}catch{}}
 return cache89[k]??={db:{},cases:[],jobs:[],serial:30}
}
function store89(uid){
 const data=read89(uid);try{localStorage.setItem('xunlian-89-v1-'+uid,JSON.stringify(data));return true}
 catch{note('浏览器未能写入，记录暂存于本页，请导出存档。');return false}
}
window.orderLinks=t=>{
 const uid=window.inspection?.tasks().find(q=>q.id==='XL-001')?.uid;
 if(!uid)return [];
 return read89(uid).jobs.filter(j=>j.task===t.id&&(!j.taskUid||j.taskUid===t.uid)).map(j=>({...j,result:j.result||(j.next?'转入维修 '+j.next:'')}));
};
function fileStore89(id,file){
 return new Promise((resolve,reject)=>{
 const req=indexedDB.open('xl-workfiles-v1',1);
 req.onupgradeneeded=()=>req.result.createObjectStore('body');
 req.onerror=()=>reject(req.error);
 req.onsuccess=()=>{const db=req.result,tx=db.transaction('body',file?'readwrite':'readonly'),table=tx.objectStore('body');
 const op=file?table.put(file,id):table.get(id);
 tx.oncomplete=()=>{db.close();resolve(op.result)};tx.onabort=()=>{db.close();reject(tx.error)}}
 })
}

function makeCommand(host,focus){

// 07 从 01 机载演练与 03 回执读取，单独保存人工处理和道具演练记录。
const E=esc,I=icon,n2=n=>String(n).padStart(2,'0'),n3=n=>String(n).padStart(3,'0');

const get=q=>host.querySelector(q),life=new AbortController(),on=(el,key,fn)=>el.addEventListener(key,fn,{signal:life.signal});
const task=taskList.find(t=>t.id==='XL-001'),scope=task?.uid||today,storeKey='xunlian-07-v1-'+scope;
const mem=window.__ldMem??={},core=window.sitCore;
let kept=true;
function fetchLocal(k){try{return JSON.parse(localStorage.getItem(k)||'null')}catch{kept=false;return null}}
const book=mem[storeKey]??=fetchLocal(storeKey)||{entries:{},drills:[],serial:0,active:''};
function save(){try{localStorage.setItem(storeKey,JSON.stringify(book));kept=true}catch{kept=false}}
const shape={
 gas:{id:'LD-001',title:'甲烷模拟超限',input:'ESP32 模拟',read:'31 %LEL',value:'独立模拟输入 31 %LEL',fx:'FX-005',symbol:'wave',plan:'YA-001',planName:'模拟气体信号复核',about:'对照 ESP32 独立模拟输入与四合一基线，核对蜂鸣器与双轴云台的响应和复位。此演练不配置隧道设备任务。'},
 smoke:{id:'LD-002',title:'烟雾模拟触发',input:'烟雾数字输入',read:'数字输入 1',value:'模拟数字输入触发',fx:'FX-006',symbol:'lSmoke',plan:'KB-006',planName:'烟雾信号联动演练',about:'核对同一轮烟雾触发、扫描、解除、复位。材料完整且另行授权时，可在本页演练指示灯点亮、回执与恢复。'}
};
const position='仙人溪 1 号隧道 · 右洞 170 m';
const keys=['start','scan','clear','end'],stageNames=['报警触发','扫描响应','信号解除','确认复位'];
const seconds=t=>t.split(':').reduce((a,x)=>60*a+Number(x),0);
const elapsed=(a,b)=>!a||!b?null:(seconds(b)-seconds(a)+86400)%86400;
const duration=x=>x==null?'—':x>=60?Math.floor(x/60)+' 分 '+x%60+' 秒':x+' 秒';
const tShort=t=>String(t||'').slice(-8)||'—';
const copyId=(e,i)=>'EVT-'+e.kind.toUpperCase()+'-'+keys[i].toUpperCase();
const stateOf=e=>book.entries[e.id]??={logs:[]};
const faultName={pan:'未收到云台归中反馈',bell:'未收到蜂鸣器停鸣反馈',normal:'完整过程演练'};
const inputTime=(e,i)=>e[keys[i]]||'';
function official(){
 return core.alerts().filter(e=>shape[e.kind]&&e.start).map(e=>({...e,...shape[e.kind],engineId:e.id,date:task.date,kind:e.kind})).reverse()
}
function all(){return [...book.drills,...official()]}
let selected='',filter={status:'all',src:'',day:'',start:'',end:'',q:''},logTab='全部',cursor=null,playing=false,timer,disposed=false;
const current=()=>all().find(e=>e.id===selected);
const byFocus=v=>all().find(e=>[e.fx,e.id,e.kind].includes(v)&&(!e.clone||e.id===v));
selected=byFocus(focus)?.id||official().find(e=>!e.end)?.id||byFocus(book.active)?.id||all()[0]?.id||'';
const hasGap=e=>!!(e.clone&&e.fault!=='normal'&&!stateOf(e).extra);
const okTiming=e=>keys.every(k=>!!e[k])&&keys.slice(1).every((k,i)=>elapsed(e.start,e[k])>=elapsed(e.start,e[keys[i]])&&elapsed(e.start,e[k])<43200);
const checked=e=>okTiming(e)&&!hasGap(e);
const lastStage=e=>e.end?3:e.clear?2:e.scan?1:0;
const lampOn=s=>!!s.light&&!s.restore;
const pending=e=>!stateOf(e).closed;
const signalStatus=e=>!e.clear?'触发中':'已解除';
const progress=e=>!e.clear?(e.scan?'扫描中':'已触发'):!e.end?'待复位':!okTiming(e)?'时序待核':hasGap(e)?'反馈缺失':'已复位';
const human=e=>{const s=stateOf(e);return s.closed?'已归档':lampOn(s)?'待恢复':s.auth&&!s.light?'已授权':s.mode?'待确认':s.receive?'已受理':'待受理'};
const teamBook=()=>window.__teamCache?.['xunlian-06-v1-'+scope]||fetchLocal('xunlian-06-v1-'+scope);
function teamData(e){
 if(e.clone)return null;
 const tb=teamBook();
 const list=tb?.runs?.filter(r=>r.fx===e.fx&&r.task==='XL-001')||[];
 return list.find(r=>r.id===tb?.active)||list[0]
}
function riskData(e){return e.clone?null:(window.__fxMem?.['xunlian-05-v3-'+scope]||fetchLocal('xunlian-05-v3-'+scope))?.[e.fx]}
function match(e){
 const s=filter;
 if(s.status==='open'&&!pending(e)||s.status==='closed'&&pending(e)||s.status==='gap'&&!hasGap(e)||s.status==='clone'&&!e.clone)return false;
 if(s.src&&e.kind!==s.src||s.day&&e.date!==s.day||s.start&&e.start.slice(0,5)<s.start||s.end&&e.start.slice(0,5)>s.end)return false;
 return !s.q||[e.id,e.input,e.title,position,position.replace(/ /g,''),e.fx,'XL-001','右洞170米','170米'].join(' ').toLowerCase().includes(s.q.toLowerCase())
}
const freshFilter=()=>({status:'all',src:'',day:'',start:'',end:'',q:''});
function stageData(e,i){
 const raw=lookup(copyId(e,i));
 if(e.clone||!raw||raw.task!=='XL-001'||raw.uid!==scope+'_'+raw.id||raw.tube!=='右洞'||raw.meter!==170||raw.site!==task.site||raw.payload?.信号来源!==e.from||raw.payload?.动作!==stageNames[i]||raw.payload?.记录时间!==inputTime(e,i))return null;
 return raw
}
function timeLine(e){
 const out=[];
 for(const [i,key] of keys.entries()){
  if(!e[key])continue;
  const id=e.clone?e.id+'-'+n2(i+1):copyId(e,i);
  const raw=stageData(e,i),at=e.dates?.[i]||e.date+' '+e[key];
  const title=stageNames[i],origin=e.clone?'演练副本':raw?'03 回执':'01 机载演练';
  const msg=[e.input+' · '+e.value+'，联动蜂鸣器鸣响。','双轴云台开始扫描，蜂鸣器保持鸣响。','信号已解除，等待核对停鸣和归中。','机载复位已确认，蜂鸣器停鸣、双轴云台归中。'][i];
  out.push({at,id,title,category:'机载',origin,desc:msg,i,who:'',type:'stage'})
 }
 if(e.clone&&e.fault!=='normal')out.push({at:e.faultAt,id:e.id+'-ERR',title:'反馈缺失',category:'异常',origin:'演练副本',desc:faultName[e.fault]+'，已暂停复位确认。',who:'',type:'fault'});
 return out.concat(stateOf(e).logs).sort((x,y)=>x.at.localeCompare(y.at))
}
function addLog(e,title,desc,who,category='人工'){
 const st=stateOf(e),v={at:beijing(),id:e.id+'-L'+n3(st.logs.length+1),title,desc,who,category,origin:who||'本机演练',type:'local'};st.logs.push(v);return v
}
function nextAction(e){
 const s=stateOf(e);
 if(s.closed)return ['summary','查看归档','lDoc'];
 if(!s.receive)return ['receive','受理事件','lUser'];
 if(hasGap(e))return ['extra','补录复位反馈','lPlus'];
 if(!checked(e))return ['scene','回到机载演练','lDoor'];
 if(!s.mode)return ['plan','核对预案','lBook'];
 if(s.mode==='lamp'&&!s.auth)return ['authorize','授权模拟','lUser'];
 if(s.mode==='lamp'&&!s.light)return ['light','模拟点亮','lLight'];
 if(lampOn(s))return ['restore','模拟恢复','lRestart'];
 return ['accept','确认处置','lCheck']
}


function deviceGraphic(type,active){
 const a=['#51ead9','#f8bc71','#7cbcff'][type],b=['#119dba','#b26c2b','#386dda'][type],n='ld-plate-'+type;
 const top='url(#'+n+'t)',side='url(#'+n+'s)',dim='#0d2942',dark='#061728',reflect='#b8e9ff';
 const shell=`<defs>
 <linearGradient id="${n}t" x1="0" y1="0" x2=".85" y2="1"><stop stop-color="#c7e8ff"/><stop offset=".43" stop-color="#729ebd"/><stop offset="1" stop-color="#2b516e"/></linearGradient>
 <linearGradient id="${n}s"><stop stop-color="#234766"/><stop offset=".15" stop-color="#759cba"/><stop offset=".4" stop-color="#406581"/><stop offset=".8" stop-color="#102b44"/><stop offset="1" stop-color="#31546d"/></linearGradient>
 <radialGradient id="${n}g"><stop stop-color="${a}" stop-opacity=".3"/><stop offset="1" stop-color="${b}" stop-opacity="0"/></radialGradient></defs>
 <ellipse cx="58" cy="85" rx="57" ry="15" fill="url(#${n}g)"/>
 <ellipse cx="58" cy="84" rx="45" ry="10.5" fill="none" stroke="${a}" opacity=".45" stroke-dasharray="5 3"/>
 <ellipse cx="58" cy="84" rx="35" ry="7.5" fill="${dark}" fill-opacity=".3" stroke="${a}" stroke-opacity=".54"/>`;
 const shapes=[
 `<path d="M20 34l48-12 29 11-47 14z" fill="${top}"/><path d="M20 34l30 12v37L20 70z" fill="${side}"/><path d="M50 46l47-13v36L50 83z" fill="#23506b"/>
 <path d="M54 50l39-11v24L54 75z" fill="#071e32" stroke="#699abd" stroke-width="1.2"/><path d="M59 63l6-2 3-8 5 13 4-12 3 4 8-2" fill="none" stroke="${a}" stroke-width="2.3"/>
 <circle cx="89" cy="68" r="1.8" fill="${a}"/><circle cx="82" cy="70" r="1.8" fill="#9cbbd8"/>
 <path d="M25 44l19 8m-19-2 19 8m-19-2 19 8m-19-2 19 8" stroke="#0f2d4a" stroke-width="2.4"/>
 <path d="M40 22v10q18 11 36 0V22" fill="${side}"/><ellipse cx="58" cy="22" rx="18" ry="6.5" fill="${top}"/><ellipse cx="58" cy="22" rx="12" ry="4" fill="${dim}"/>
 <path d="M51 22h14M57 19v6" stroke="${a}" stroke-width="1.6"/><path d="M39 11q-10 9 0 17M32 6q-16 14 0 27M77 11q10 9 0 17M84 6q16 14 0 27" fill="none" stroke="${a}" stroke-width="2.2" opacity="${active?1:.43}"/>`,
 `<path d="M23 67v7q10 12 35 12t35-12v-7" fill="${side}"/><ellipse cx="58" cy="67" rx="35" ry="11" fill="${top}"/>
 <path d="M30 37v30q3 8 28 8t28-8V37" fill="${side}" stroke="#517091"/>
 <path d="M30 56q27 13 56 0v7q-28 13-56 0z" fill="${active?a:dim}"/><ellipse cx="58" cy="37" rx="28" ry="12" fill="${top}"/>
 <ellipse cx="58" cy="36" rx="23" ry="9.5" fill="${dark}" stroke="#487395" stroke-width="2"/>
 <ellipse cx="58" cy="36" rx="15.5" ry="6" fill="none" stroke="#577b92" stroke-width="2"/><ellipse cx="58" cy="36" rx="8" ry="3" fill="none" stroke="${a}" stroke-width="1.7"/>
 <g fill="none" stroke="${a}" opacity="${active?1:.48}" stroke-width="2.6"><path d="M43 20q15-10 30 0M35 14q23-16 46 0M20 32q-7 8 0 16m76-16q7 8 0 16"/><path d="M12 25q-13 14 0 30m92-30q13 14 0 30"/></g>`,
 `<path d="M33 70v8q25 13 50 0v-8" fill="${side}"/><ellipse cx="58" cy="70" rx="25" ry="8" fill="${top}"/><path d="M44 54v16q14 5 28 0V54" fill="${dim}"/>
 <g class="${active?'l-scan':''}"><path d="M25 29v21Q25 67 58 67t33-17V29h-9v15q0 13-24 13T34 44V29Z" fill="${side}" stroke="#6b99b9" stroke-width="1.5"/>
 <rect x="29" y="13" width="58" height="42" rx="13" fill="${top}"/><rect x="31" y="17" width="51" height="36" rx="12" fill="#112d4a"/>
 <circle cx="57" cy="35" r="16" fill="${side}" stroke="${reflect}" stroke-width="1"/><circle cx="57" cy="35" r="12" fill="${dark}" stroke="${a}" stroke-width="2"/><circle cx="57" cy="35" r="7" fill="#235095"/><circle cx="54" cy="32" r="3" fill="#83defc"/><circle cx="76" cy="25" r="2" fill="#52f5db"/>
 <rect x="20" y="27" width="8" height="16" rx="3" fill="${top}"/><rect x="88" y="27" width="8" height="16" rx="3" fill="${top}"/></g>
 <path d="M35 7Q58-3 81 7M23 60q-18 8 1 14m-8-1 9 1-3-8m70-6q18 8-1 14m8-1-9 1 3-8" stroke-width="2" fill="none" stroke="${a}" opacity="${active?1:.63}"/>`
 ];
 return `<svg class="l-art" aria-hidden="true" viewBox="0 0 116 100" stroke="none">${shell}${shapes[type]}</svg>`
}


const btn=(k,body,c='',attrs='')=>`<button type="button" data-la="${E(k)}" class="l-btn ${c}" ${attrs}>${body}</button>`;
const link=(k,t,ic='',c='')=>btn(k,(ic?I(ic):'')+E(t),'link '+c);
const tag=(t,c='')=>`<span class="l-tag ${c}">${E(t)}</span>`;
const h=(ic,title,right='')=>`<div class="l-head"><h2>${I(ic)}${title}</h2>${right}</div>`;
const box=(title,body,c='')=>`<section class="l-card ${c}">${title}${body}</section>`;
const tip=(t,c='')=>`<div class="l-info ${c}">${I('i')}<span>${E(t)}</span></div>`;
const kv=(a,b)=>`<div class="l-kv"><span>${E(a)}</span><b>${E(b||'—')}</b></div>`;
const btnRow=body=>`<div class="l-row">${body}</div>`;
const topL=()=>`<div class="l-title"><div class="l-row"><i>07</i><h1>联动指挥</h1><span class="l-location">${I('lPin')}${position}　/　XL-001</span></div>
 <div class="l-row">${link('help','演练说明','i')}${btn('drill',I('lPlus')+'异常演练','',official().length?'':'disabled')}\n${btn('export',I('ixdown')+'导出日志','',current()?'':'disabled')}</div></div>`;
function queue(){
 const list=all().filter(match),orig=official();
 const extra=filter.src||filter.day||filter.q||filter.start||filter.end;
 const tabs=[['all','全部'],['open','待确认'],['closed','已归档']].map(([k,v])=>btn('status:'+k,v+(k==='all'?' '+all().length:''),'tab '+(filter.status===k?'on':''))).join('');
 const item=e=>btn('pick:'+e.id,`<span class="l-line"><strong>${E(e.id)}</strong><time>${e.start}</time></span><b>${I(e.symbol)}${E(e.title)}</b><small>${E(e.input)} · 右洞 170 m</small>
  <span class="l-event-tags">${tag(progress(e),checked(e)?'green':'gold')}${tag(human(e),stateOf(e).closed?'green':'blue')}${e.clone?tag('副本','purple'):''}</span>`,'l-event '+(selected===e.id?'chosen':''),`aria-pressed="${selected===e.id}"`);
 const body=`<div class="l-tabs">${tabs}</div>
 ${extra||['gap','clone'].includes(filter.status)?btn('reset','清除筛选 '+I('lClose'),'link reset'):''}
 <div class="l-event-list">${list.map(item).join('')||'<div class="l-empty small">'+(orig.length?'暂无符合条件的事件'+link('reset','查看全部'):'本轮尚无报警')+'</div>'}</div>
 <div class="l-references"><div class="l-line"><b>同点位资料</b>${link('evidence','查看','lDoor')}</div>
 <div class="l-line"><span>${I('lGauge')}四合一基线</span><strong>${baseline()?E(String(baseline().payload['甲烷 (%LEL)']))+' %LEL':'待回传'}</strong></div><div class="l-line"><span>${I('temp')}热像留证</span><strong>${heat()?E(String(heat().payload['热区峰值 (℃)']))+' ℃':'待回传'}</strong></div>
 <small>两项资料均未触发本轮报警</small></div>
 <div class="l-foot">${btn('scene',I('box')+'返回机载演练','')}<small>${kept?'按轮次保存在本机':'仅当前页面保留'}</small></div>`;
 return box(h('lAlarm','告警事件',link('filter','筛选','lFilter')),body,'l-side')
}
const baseline=()=>records.find(r=>r.task==='XL-001'&&r.subtype==='四合一气体'&&r.meter===170);
const heat=()=>records.find(r=>r.task==='XL-001'&&r.subtype==='热区记录'&&r.meter===170);
function devicesAt(e,at){
 const failed=hasGap(e),b=failed&&e.fault==='bell',p=failed&&e.fault==='pan';
 const a=at<2,c=at===2;
 return [
 ['信号源',a?'已触发':'已解除',a?e.read:e.input,a],
 ['蜂鸣器',a?'鸣响中':c?(b?'停鸣待核':'待确认'):'已停鸣',a?'机载模拟':c?'等待停鸣反馈':'复位已确认',a],
 ['双轴云台',!at?'启动中':a?'扫描中':c?(p?'归中待核':'待确认'):'已归中',a?'机载模拟':c?'等待归中反馈':'复位已确认',a]
 ]
}
function mainFlow(e){
 const last=lastStage(e),at=cursor??last,exam=cursor!==null,s=stateOf(e);
 const cards=devicesAt(e,at).map(([k,t,extra,on],i)=>btn('device:'+i,deviceGraphic(i,on)+`<span><small>${k}</small><b class="${on||at===2&&i?'hot':''}">${t}</b><em>${E(extra)}</em></span>`,'l-sensor')).join('');
 const cols=keys.map((k,i)=>btn('detail:'+i,`<b>${stageNames[i]}</b><i></i><time>${e[k]||(i===3&&e.clear?'待核验':'—')}</time>`,'l-key '+(i===3&&e.clear&&!e.end?'l-unconfirmed ':'')+(i<at?'past':i===at?'now':'future'),!e[k]?'disabled':'')).join('');
 const rows=[['lSignal','信号','触发','持续','已解除','解除保持'],['lBuzzer','蜂鸣器','鸣响','持续鸣响','停鸣待核','已停鸣'],['lPan','双轴云台','启动','扫描中','归中待核','已归中']];
 const lanes=rows.map(([ic,t,...times],j)=>`<div class="l-lane" style="--lane:${['#47e5da','#ffbd6e','#78bafa'][j]}"><b>${I(ic)}${t}</b>${times.map((a,i)=>`<span class="${i>at?'dim':i<2?'busy':i===2&&j?'wait':'rest'}">${i<=at?a:'—'}</span>`).join('')}</div>`).join('');
 const buttons=btnRow((exam?link('latest','回到最新'):'')+btn('play',I(playing?'lStop':'lRun')+(playing?'暂停':exam&&at!==last?'继续':'回放'),'slim',last?'':'disabled'));
 const dur=e.end?duration(elapsed(e.start,e.end)):'待复位';
 const title=`<div class="l-main-h"><div class="l-line"><h2><span>${E(e.id)}</span>${E(e.title)}${exam?tag('回放中','blue'):tag(progress(e),checked(e)?'green':'gold')}</h2>${buttons}</div>
 <div class="l-meta">${e.clone?'独立副本 · 源自 '+e.sourceId:e.date+'　'+e.input+' · '+(e.kind==='smoke'?e.read:e.value)}<span>触发至复位　<b>${dur}</b></span></div></div>`;
 return box(title,`<div class="l-flow"><div class="l-sensors">${cards}</div>
 <div class="l-rail"><div class="l-ruler"><b>联动时序</b>${cols}</div>${lanes}</div>
 <div class="l-line l-caption"><span>${I('i')}${exam?'正在回放机载过程，处置操作已暂停。':hasGap(e)?faultName[e.fault]+'，请补录后再确认。':'阶段等距排列，点击节点可查回执。机载动作来自演练记录。'}</span>${link('onboard','机载明细','lDoor')}</div></div>`,'l-flow-card')
}
function logs(e){
 const allrows=timeLine(e).slice().reverse(),rows=allrows.filter(v=>logTab==='全部'||v.category===logTab);
 const opts=['全部','机载','人工','设备','异常'].map(t=>btn('category:'+t,t,'l-chip '+(t===logTab?'sel':''))).join('');
 const lines=rows.map(v=>btn('entry:'+v.id,`<time>${tShort(v.at)}</time><b>${E(v.title)}</b><span>${E(v.desc)}</span><small>${E(v.origin)}</small>${I('lDoor')}`,'l-logrow '+(v.category==='异常'?'err':''))).join('');
 return box(h('lList','联动日志',btnRow('<div class="l-minitabs">'+opts+'</div>'+link('log','全部 '+allrows.length+' 条','lDoor'))),`<div class="l-loglist">${lines||'<div class="l-empty small">没有此类日志</div>'}</div>`,'l-logs')
}
function right(e){
 const s=stateOf(e),tr=teamData(e),risk=riskData(e),nxt=nextAction(e),rc=checked(e);
 const row=(k,t,desc,ok,act)=>btn(k,`<i class="${ok?'ok':act?'active':''}">${ok?I('lCheck'):act?'●':''}</i><span><b>${t}</b><small>${E(desc)}</small></span>${I('lDoor')}`,'l-step');
 const confirm=row('receive','事件受理',s.receive?s.receive.who+' · '+tShort(s.receive.at):'等待值班人员受理',s.receive,!s.receive)+
 row('onboard','机载复位核查',rc?'停鸣与归中已确认':hasGap(e)?faultName[e.fault]:'等待机载演练反馈',rc,!rc&&s.receive)+
 row('plan','预案与授权',!s.mode?'核对适用条件与任务范围':s.mode==='verify'?'已选仅核对机载':s.restore?'道具已恢复':lampOn(s)?'道具已点亮，待恢复':s.auth?'单次授权已确认':'道具模拟待单独授权',s.mode==='verify'||s.restore,rc&&s.receive&&!s.restore&&s.mode!=='verify')+
 row('accept','处置确认',s.closed?s.closed.who+' · '+tShort(s.closed.at):'核实处置意见并归档',s.closed,nxt[0]==='accept');
 const status=s.restore?'已恢复':lampOn(s)?'已点亮':s.auth?'已授权':s.mode==='verify'||e.kind==='gas'?'无任务':'未授权';
 const plan=`<div class="l-block"><div class="l-line"><h3>${I('lBook')}应急预案</h3>${link('plan','查看预案','lDoor')}</div>
 ${btn('plan',`<span>${E(e.planName)}</span><small>${e.plan}　v1.0　·　演练样例</small>${I('lDoor')}`,'l-plan')}</div>`;
 const dev=`<div class="l-block"><div class="l-line"><h3>${I('lLight')}隧道设备联动</h3>${link('devices','设备清单','lDoor')}</div>
 ${btn('devices','<i class="l-dot '+(lampOn(s)?'lit':'')+'"></i><span>指示灯道具</span>'+tag(status,lampOn(s)?'green':'blue'),'l-lamp')}
 <small>本机模拟 · 外部设备接口未接入</small></div>`;
 return box(h('lUser','处置与授权',tag(human(e),s.closed?'green':'gold')),`<div class="l-sidebody">
 ${plan}${dev}<div class="l-block l-track"><div class="l-line"><h3>${I('lCheck')}人工确认</h3>${link('summary','处置记录')}</div><div class="l-steps">${confirm}</div></div></div>
 <div class="l-action">${e.clone?'<small>演练副本与原事件分别保存</small>':btnRow(link('risk',risk?.order?.id||'05 风险研判','shield')+link('team',tr?.id?'06 '+tr.id:'06 智能体协同','nodes'))}
 ${btn(cursor!==null?'latest':nxt[0],I(cursor!==null?'lRestart':nxt[2])+(cursor!==null?'结束回放':nxt[1]),'solid wide')}</div>`,'l-right')
}
function draw(){
 if(disposed)return;
 const e=current(),was=get('.l-sidebody')?.scrollTop||0,qy=get('.l-event-list')?.scrollTop||0;
 const empty=`<div class="l-card l-blank"><div class="l-empty">${I('lSignal')}<h2>${all().length?'当前筛选下没有事件':'本轮尚无报警'}</h2><p>${all().length?'调整时间、来源、位置或状态，查看其他联动记录。':'可在 01 启动机载演练。信号触发后，本页将显示本轮联动过程。'}</p>${all().length?btn('reset','清除筛选','solid'):btn('scene','进入机载演练','solid')}</div></div>`;
 shellL.innerHTML=topL()+`<div class="l-stage">${queue()}${e?'<div class="l-center">'+mainFlow(e)+logs(e)+'</div>'+right(e):empty}</div>`;
 if(get('.l-sidebody'))get('.l-sidebody').scrollTop=was;
 if(get('.l-event-list'))get('.l-event-list').scrollTop=qy;
 try{history.replaceState({layer:'command',ld:selected},'','#command')}catch{}
}


const closeBtn=()=>btn('close','关闭'),submitBtn=t=>`<button class="l-btn solid" form="l-form" type="submit">${t}</button>`;
const group=(title,inner)=>`<section class="l-group"><h3>${E(title)}</h3>${inner}</section>`;
const label=(name,t,type='text',value='',other='')=>`<label>${t}<input name="${name}" type="${type}" value="${E(value)}" ${other}></label>`;
const dropdown=(name,t,list,value='')=>`<label>${t}<select name="${name}">${list.map(([v,x])=>`<option value="${E(v)}" ${v===value?'selected':''}>${E(x)}</option>`).join('')}</select></label>`;
const memo=t=>`<label>${t}<textarea rows="3" name="desc" maxlength="380" required placeholder="填写${t}"></textarea></label>`;
const check=(t,n='ok')=>`<label class="l-checkbox"><input type="checkbox" name="${n}" required><span>${E(t)}</span></label>`;
const person=t=>label('who',t,'text','','required maxlength="24" placeholder="请填写'+t+'"');
function pop(title,body,foot=closeBtn(),wide=false){
 stop();if(cursor!==null){cursor=null;draw()}
 modalL.className='l-modal'+(wide?' wide':'');modalL.setAttribute('aria-label',title);
 modalL.innerHTML=`<div class="l-mh"><h2>${I('tpLink')}${E(title)}</h2>${btn('close',I('lClose'),'link','aria-label="关闭"')}</div><div class="l-mbody">${body}<output role="alert" class="l-error"></output></div><div class="l-mfoot">${foot}</div>`;
 if(!modalL.open)modalL.showModal();
 get('.l-mbody').scrollTop=0;get('.l-mh .l-btn').focus({preventScroll:true})
}
const form=(k,title,body,ok,cancel=btn('close','取消'))=>pop(title,`<form data-lf="${k}" data-id="${E(selected)}" id="l-form">${body}</form>`,cancel+submitBtn(ok));
function helpL(){
 pop('联动指挥 · 演练说明',group('一次报警，一条联动时间线','两次报警共用右洞 170 m 点位，按事件号分别追踪。当前轮次 XL-001 中，ESP32 模拟甲烷与烟雾数字输入独立触发。四合一基线与热像仅供对照。')+
 group('复位和处置分开确认','触发后查看蜂鸣器和云台如何响应。信号解除后仍要核对停鸣、归中。值班人员受理事件并核对预案，填入处置意见后归档。回放只读，选择节点可核对回执。')+
 group('演示例外情况','在“异常演练”中创建独立副本，模拟缺少停鸣或归中反馈。补录后可继续核查。副本单独保存，不改动 01 和 03 的回执。')+
 group('授权范围','烟雾演练可选择本机指示灯。每次模拟单独授权，点亮与恢复分别留痕。06 的设备任务仅供回查。这里不连接现场设备、不派发工单，姓名仅作演练记录。')+
 tip('按本机浏览器和巡检轮次保存。换设备、清除浏览记录或开始新轮次前，可导出当前事件日志。'))
}
function filterL(){
 const f=filter;
 form('filter','筛选告警事件',dropdown('src','报警来源',[['','全部来源'],['gas','ESP32 模拟'],['smoke','烟雾数字输入']],f.src)+
 dropdown('status','处理状态',[['all','全部'],['open','待确认'],['closed','已归档'],['gap','反馈缺失'],['clone','独立演练副本']],f.status)+
 label('day','触发日期','date',f.day)+`<div class="l-duo">${label('start','起始时间','time',f.start)}${label('end','结束时间','time',f.end)}</div>`+
 label('q','位置、事件编号或关键词','text',f.q,'maxlength="56" placeholder="例如 右洞、170 米、LD-002"')+tip('时间按北京时间筛选。仅显示本轮事件和本轮创建的演练副本。'),'应用筛选',btn('reset','重置'))
}
function drillL(){
 const list=official().filter(checked);
 if(!list.length)return pop('异常演练',tip('本轮暂无已复位的机载样例，请先完成 01 的信号解除和复位确认。','warn'),btn('scene','返回机载演练','solid'));
 form('drill','新建独立演练',dropdown('base','原始事件',list.map(e=>[e.id,e.id+' · '+e.title]),current()?.id)+
 dropdown('fault','演练条件',[['pan','缺少双轴云台归中反馈'],['bell','缺少蜂鸣器停鸣反馈'],['normal','完整回执对照']])+
 tip('副本保留相同的信号类型与阶段间隔，另编事件号。缺少反馈时停在解除阶段，需补录并人工核验。不会修改原事件或继承任何授权。'),'创建演练')
}
function sourceL(e){
 const b=baseline(),t=heat(),ir=lookup('IR-2026-0001');
 pop('同点位资料 · 右洞 170 m',group('四合一气体基线',b?kv('记录编号',b.id)+kv('采集时间',b.time)+Object.entries(b.payload).map(([k,v])=>kv(k,String(v))).join(''):'本轮尚无回执。')+
 group('红外热像留证',t?kv('记录编号',t.id)+kv('采集时间',t.time)+kv('热区峰值',t.payload['热区峰值 (℃)']+' ℃')+kv('处理说明',t.payload.处理)+(ir?.src?`<img class="l-heat" src="${ir.src}" alt="本轮热像留证">`:''):'本轮尚无热像资料。')+
 tip('ESP32 模拟输入与四合一基线分别保存。热像只作留证，不计入两次机载报警。'),closeBtn()+btn('data','进入 03 数据中心','solid'))
}
function stepL(e,i){
 const v=timeLine(e).find(v=>v.i===i),raw=stageData(e,i);if(!v)return;
 const a=devicesAt(e,i);
 pop(e.id+' · '+v.title,group('回执来源',kv('记录编号',v.id)+kv('记录时间',v.at)+kv('来源',v.origin+' · '+e.input)+kv('点位',position)+kv('触发依据',e.value))+
 group('对应机载状态',a.map(([k,t])=>kv(k,t)).join('')+tip(v.desc))+
 (raw?group('03 原始字段',Object.entries(raw.payload).map(([k,x])=>kv(k,String(x))).join('')):tip(e.clone?'独立演练记录。编号与时间只适用于本副本。':'本轮 01 阶段记录，未匹配到完整的 03 回执。'))+
 tip('机载动作来自演练状态和复位记录，未接入独立设备遥测。','l-origin'),(raw?btn('raw:'+i,'下载原始回执'):'')+btn('onboard','机载明细')+btn('close','返回','solid'))
}
function onboardL(e,dev){
 const head=dev!=null?['信号源','蜂鸣器','双轴云台'][+dev]:'机载联动';
 const a=devicesAt(e,lastStage(e)),v=stateOf(e),gap=hasGap(e);
 pop(e.id+' · '+head,group('当前状态',kv('报警来源',e.input+' · '+e.value)+a.map(([k,t])=>kv(k,t)).join('')+kv('机载复位',progress(e)))+
 group('分阶段核对',timeLine(e).filter(q=>q.type==='stage').map(q=>btn('detail:'+q.i,`<time>${tShort(q.at)}</time><span><b>${q.title}</b><small>${E(q.desc)}</small></span>${I('lDoor')}`,'l-receipt')).join(''))+
 (v.extra?group('补录记录',kv('确认人',v.extra.who)+kv('时间',v.extra.at)+kv('依据',v.extra.desc)):'')+
 tip(gap?faultName[e.fault]+'。补齐复位反馈前不得归档。':'鸣响和扫描来自机载演练。解除后需等停鸣、归中均已核对，方可确认复位。未采集两个动作各自独立的遥测时刻。',gap?'warn':''),
 closeBtn()+(gap?btn(v.receive?'extra':'receive',v.receive?'补录反馈':'受理事件','solid'):!e.clone?btn('scene','返回机载演练','solid'):''))
}
function auth06(e){
 const t=teamData(e);if(!t)return tip(e.clone?'独立演练不引用 06 的授权与回执。':'06 暂无对应运行。');
 const valid=t.task==='XL-001'&&t.fx==='FX-006'&&t.plan.base==='p4'&&t.signed&&t.auth&&t.tasks.some(x=>x.lane==='设备')&&t.refs.some(x=>x.id==='KB-006');
 return group('06 智能体协同 · 只读',kv('运行编号',t.id+' · '+t.plan.title)+kv('材料审核',t.signed?t.signed.who+' · '+t.signed.at:'尚未签署')+
 (valid?kv('授权',t.auth.by+' · '+t.auth.at)+kv('模拟回执',t.receipt.length?t.receipt.map(x=>x.target+' · '+x.status+' · '+x.at).join('，'):'已授权，未回执'):kv('设备授权','无可用授权'))+(t.accepted?kv('验收记录',t.accepted.by+' · '+t.accepted.desc):'')+tip('06 的任务、授权和回执只在该次运行内生效。'))
}
function devicesL(e){
 const s=stateOf(e),smoke=e.kind==='smoke',live=lampOn(s),next=nextAction(e);
 const lines=[['疏散指示灯道具','SIM-L01',smoke?'模拟点亮 / 恢复':'当前预案无动作','仅当前事件'],['洞口信号灯','外部接口','只读','无授权'],['风机与防火门','外部接口','只读','无授权']];
 const cards=lines.map(([name,src,act,scope],i)=>`<div class="l-devline"><div><b>${name}</b><small>${src}</small></div>${tag(i?'未接入':'本机模拟',i?'':'green')}<span>${act}</span><span>${i||!smoke?'无授权':s.restore?'本次已完成':s.auth?scope:'未授权'}</span></div>`).join('');
 pop('隧道设备联动 · '+e.id,group('设备 / 接口 / 动作 / 授权范围',cards)+group('当前事件 · SIM-L01',`<div class="l-lightbox ${live?'on':''}"><i></i><b>${s.restore?'已恢复':live?'已点亮':s.auth?'已授权，待点亮':'未启动'}</b><span>本机道具模拟</span></div>`+
 kv('授权记录',s.auth?s.auth.who+' · '+s.auth.at:'未授权')+kv('点亮回执',s.light?.at)+kv('恢复回执',s.restore?.at))+auth06(e)+
 tip('本页无现场设备控制能力。外部接口仅列出接入状态。演练道具需经本次事件独立授权。'),
 closeBtn()+(!e.clone?btn('team',teamData(e)?'查看 06 运行':'前往 06 分析'):'')+btn(next[0],next[1],'solid'),true)
}
function planL(e){
 const s=stateOf(e),isSmoke=e.kind==='smoke';
 const body=group(e.planName,kv('预案版本',e.plan+' · v1.0 · 本地演练样例')+kv('适用来源',e.input)+kv('核对结果',checked(e)?'四阶段记录齐全，机载已复位':hasGap(e)?faultName[e.fault]:'未确认机载复位')+tip(e.about+(isSmoke?'':' 烟雾演练预案 KB-006 不适用于本事件。')));
 if(s.mode||!checked(e)||!s.receive)return pop('应急预案 · '+e.id,body+(s.mode?group('核对记录',kv('选择方案',s.mode==='lamp'?'机载核查及道具模拟':'仅核对机载')+kv('核对人',s.plan.who+' · '+s.plan.at)+kv('说明',s.plan.desc)):tip('先受理事件并核对机载复位记录。','warn')),closeBtn()+(s.mode?btn('devices','查看设备'):btn(nextAction(e)[0],nextAction(e)[1],'solid')));
 const list=[['verify','仅核对机载响应与复位']];if(isSmoke)list.push(['lamp','附加演练 · 指示灯点亮与恢复']);
 form('plan','核对预案 · '+e.id,body+dropdown('mode','本次处置范围',list)+person('预案核对人')+check('已核对事件类型、来源、预案版本和适用条件。选用指示灯时仍须单独授权。'),'确认处置范围')
}
function handleL(k,e){
 const s=stateOf(e),title=e.id+' · '+e.title;
 if(k==='receive'){
  if(s.receive)return summaryL(e);
  return form(k,'受理事件',group(title,kv('触发时间',e.date+' '+e.start)+kv('位置',position)+kv('来源',e.input))+person('受理人')+memo('受理意见与核查要求'),'确认受理')
 }
 if(k==='extra')return form(k,'补录复位反馈 · '+e.id,tip(faultName[e.fault]+'。补录仅对本演练副本有效，缺失原因会保留在日志中。','warn')+person('核对人')+memo('异常原因、核查经过和反馈依据')+check('已核对蜂鸣器停鸣','bell')+check('已核对双轴云台归中','pan'),'补录并确认复位');
 if(k==='authorize')return form(k,'单次授权 · '+e.id,group('道具模拟范围',kv('预案','KB-006 · v1.0')+kv('唯一对象','SIM-L01 · 疏散指示灯道具')+kv('允许动作','本机模拟点亮一次，核对回执后恢复')+kv('授权终止','模拟恢复后失效，不适用于其他事件。'))+person('授权人')+memo('授权意见')+check('核对本次事件、道具与范围，同意进行本机模拟。不会下发真实设备指令。'),'授权本次模拟');
 if(k==='accept'){
  const n=nextAction(e);if(s.closed)return summaryL(e);
  if(n[0]!=='accept')return pop('暂不能确认处置',tip((hasGap(e)?faultName[e.fault]+'。':'')+'请先完成“'+n[1]+'”。','warn'),closeBtn()+btn(n[0],n[1],'solid'));
  return form(k,'确认处置 · '+e.id,group(title,kv('机载',progress(e))+kv('预案',e.planName)+kv('道具反馈',s.restore?'点亮、恢复均已回执':'本次没有设备任务'))+person('确认人')+memo('处置意见与复核依据')+check('确认停鸣、归中及所需回执已经核实，仅归档本次联动记录。'),'确认并归档')
 }
}
function summaryL(e){
 const s=stateOf(e);
 const body=group(e.id+' · '+e.title,kv('关联任务',e.clone?'独立副本 · '+e.sourceId:'XL-001 · '+e.fx)+kv('信号状态',signalStatus(e))+kv('机载状态',progress(e))+kv('处置状态',human(e)))+
 [['receive','受理记录'],['extra','补录说明'],['plan','预案核对'],['auth','单次授权'],['closed','归档意见']].map(([k,t])=>s[k]?group(t,kv('操作人',s[k].who)+kv('时间',s[k].at)+kv('意见',s[k].desc)):'').join('')+tip('本页归档仅确认联动过程。工单验收与风险状态仍由 05 负责人管理。');
 pop('处置记录 · '+e.id,body,closeBtn()+btn('log','联动日志')+btn('export','导出日志','solid'))
}
function logL(e){
 const rows=timeLine(e).slice().reverse().map(v=>btn('entry:'+v.id,`<time>${tShort(v.at)}</time><span><b>${E(v.title)}　${E(v.origin)}</b><small>${E(v.desc)}</small></span>${I('lDoor')}`,'l-receipt')).join('');
 pop('联动日志 · '+e.id,group(e.date+'　'+e.title,rows),closeBtn()+btn('export','导出日志','solid'),true)
}
function entryL(e,id){
 const x=timeLine(e).find(v=>v.id===id);
 if(!x)return;
 if(x.type==='stage')return stepL(e,x.i);
 pop(e.id+' · '+x.title,group('日志明细',kv('编号',x.id)+kv('时间',x.at)+kv('类别',x.category)+kv('记录来源',x.origin)+kv('内容',x.desc)),closeBtn()+btn('log','全部日志','solid'))
}


function stop(){clearTimeout(timer);playing=false}
function rewind(){stop();cursor=null}
function shut(){if(modalL.open)modalL.close();modalL.innerHTML=''}
function choose(e){
 rewind();shut();logTab='全部';selected=e?.id||'';book.active=selected;save();draw()
}
function firstMatched(){const hits=all().filter(match);choose(hits.find(x=>x.id===selected)||hits[0])}
function replay(e){
 if(playing){stop();draw();return}
 const last=lastStage(e);if(!last)return;
 if(cursor===null||cursor>=last)cursor=0;
 playing=true;draw();
 const tick=()=>{
  if(disposed||!playing)return;
  if(cursor>=last){rewind();draw();return}
  cursor++;draw();timer=setTimeout(tick,1550)
 };
 timer=setTimeout(tick,1550)
}
function makeDrill(e,fault){
 const s=Date.now(),dates=keys.map(k=>beijing(s-elapsed(e[k],e.end)*1000));
 const v={...shape[e.kind],kind:e.kind,from:e.from,sourceId:e.id,clone:true,id:'YL-'+n3(++book.serial),date:dates[0].slice(0,10),dates,
  fault,faultAt:dates[3],start:tShort(dates[0]),scan:tShort(dates[1]),clear:tShort(dates[2]),end:fault==='normal'?tShort(dates[3]):''};
 book.drills.unshift(v);filter=freshFilter();choose(v)
}
function guard(cond,msg='当前操作条件未满足，请核对事件进度。'){if(!cond)throw Error(msg)}
function submitL(formL){
 const e=current(),s=e&&stateOf(e),d=Object.fromEntries(new FormData(formL)),k=formL.dataset.lf;
 guard(!formL.dataset.sent&&formL.dataset.id===selected,'已切换事件，请重新打开操作。');
 const who=d.who?.trim(),desc=d.desc?.trim();
 for(const n of formL.elements)if(n.required)guard(n.type==='checkbox'?n.checked:n.value.trim(),'请填写有效内容并核对所有确认项。');
 if(k==='filter'){
  guard(!d.start||!d.end||d.end>=d.start,'结束时间应晚于或等于起始时间。');
  filter={...d,q:d.q.replace(/\s/g,'').trim()};return firstMatched()
 }
 if(k==='drill'){const o=official().find(x=>x.id===d.base);guard(o&&checked(o)&&Object.hasOwn(faultName,d.fault));return makeDrill(o,d.fault)}
 guard(e&&!s.closed&&nextAction(e)[0]===k&&cursor===null);
 const at=beijing(),info={who,desc,at};
 if(k==='receive'){s.receive=info;addLog(e,'事件受理',desc,who)}
 else if(k==='extra'){
  guard(e.clone&&hasGap(e)&&d.pan&&d.bell);
  e.end=tShort(at);e.dates[3]=at;s.extra=info;addLog(e,'复位补录',desc,who)
 }else if(k==='plan'){
  guard(checked(e)&&(d.mode==='verify'||e.kind==='smoke'&&d.mode==='lamp')&&d.ok);
  s.mode=d.mode;s.plan={who,at,id:e.plan,version:'v1.0',desc:e.plan+' · v1.0　'+(s.mode==='lamp'?'附加演练指示灯点亮及恢复':'仅核查机载响应和复位')};addLog(e,'核对预案',s.plan.desc,who)
 }else if(k==='authorize'){
  guard(e.kind==='smoke'&&s.mode==='lamp'&&s.plan?.id==='KB-006'&&checked(e)&&!s.auth&&d.ok);
  s.auth={...info,device:'SIM-L01',version:'KB-006 v1.0',event:e.id};addLog(e,'单次授权','SIM-L01 · '+desc,who)
 }else if(k==='accept'){
  guard(checked(e)&&s.receive&&s.plan&&d.ok&&(s.mode==='verify'||s.auth&&s.light&&s.restore));
  s.closed=info;addLog(e,'处置归档',desc,who)
 }else return;
 formL.dataset.sent='1';shut();logTab='全部';save();
 if(k==='accept'||k==='extra'&&filter.status==='gap')filter=freshFilter();
 draw();if(k==='accept')summaryL(e)
}
function deviceAction(k,e){
 const s=stateOf(e);
 guard(cursor===null&&checked(e)&&!s.closed&&e.kind==='smoke'&&s.mode==='lamp'&&s.auth?.device==='SIM-L01'&&s.auth.event===e.id&&s.auth.version==='KB-006 v1.0'&&nextAction(e)[0]===k);
 const light=k==='light',name=light?'点亮回执':'恢复回执';
 s[k]=addLog(e,name,'SIM-L01 指示灯已'+(light?'点亮':'恢复至熄灭状态')+' · 本机模拟，授权人 '+s.auth.who,'本机模拟','设备');
 save();logTab='全部';draw();devicesL(e)
}
function exportL(e){
 const s=stateOf(e),x=teamData(e);
 const report={说明:'巡联智枢 07 · 本地联动演练。设备动作为演练状态。',事件编号:e.id,数据性质:e.clone?'独立演练副本':'机载演练记录',原事件:e.sourceId||e.id,轮次:scope,点位:position,类型:e.title,报警来源:e.input,信号:e.value,
  阶段:keys.map((key,i)=>({名称:stageNames[i],时间:e[key]||null,原始回执:stageData(e,i)?.id||null})),机载状态:progress(e),处置进度:human(e),适用预案:e.plan+' · v1.0 '+e.planName,人工处理与模拟回执:s,联动日志:timeLine(e),关联风险:e.clone?null:e.fx,
  协同运行摘要:x?{说明:'06 只读记录，本页未继承授权',编号:x.id,模拟回执:x.receipt}:null,导出时间:beijing()};
 download('联动日志_'+e.id+'_'+e.date+'.json',JSON.stringify(report,null,2))
}
function toScene(){
 close(true);window.situationGo('scene');skipTravel?.();
 let tries=0;
 function show(){if(window.dataCenter.visible()||window.inspection.visible())return;
  if(in3&&!busy)return window.situationGo('linkage');
  if(tries++<50)setTimeout(show,100)
 }show()
}
async function actL(key){
 const [k,v]=key.split(':'),e=current();
 switch(k){
 case 'close':return shut();
 case 'help':return helpL();
 case 'reset':filter=freshFilter();return firstMatched();
 case 'pick':choose(all().find(t=>t.id===v));if(matchMedia('(max-width:760px)').matches)get('.l-center')?.scrollIntoView({block:'start'});return;
 case 'status':filter.status=v;return firstMatched();
 case 'filter':return filterL();
 case 'drill':return drillL();
 case 'scene':shut();return toScene();
 case 'data':shut();return open('data',true,'XL-001');
 case 'evidence':return sourceL(e)
 }
 if(!e)return;
 if(cursor!==null&&!['play','latest','detail','device','onboard','category','log','entry','export'].includes(k)){rewind();draw();return note('已退出回放，请在最新状态下操作。')}
 switch(k){
 case 'play':return replay(e);
 case 'latest':rewind();return draw();
 case 'category':logTab=v;return draw();
 case 'entry':return entryL(e,v);
 case 'detail':return stepL(e,+v);
 case 'raw':{const r=stageData(e,+v);if(r)return download(r.file,await read(r));return}
 case 'device':case 'onboard':return onboardL(e,v);
 case 'log':return logL(e);
 case 'plan':return planL(e);
 case 'receive':case 'accept':case 'authorize':case 'extra':return handleL(k,e);
 case 'light':case 'restore':return deviceAction(k,e);
 case 'devices':return devicesL(e);
 case 'summary':return summaryL(e);
 case 'risk':shut();return open('risk',true,e.fx);
 case 'team':{shut();const team=teamData(e);return open('team',true,e.fx+(team?'|'+team.id:''))}
 case 'export':return exportL(e)
 }
}
function problem(err){
 const field=get('.l-error');
 if(field){field.textContent=err.message;field.scrollIntoView({block:'nearest'})}
 else note(err.message||'请检查当前记录。')
}
host.classList.add('l-host');
const shellL=document.createElement('div'),modalL=document.createElement('dialog');
shellL.className='l-shell';modalL.className='l-modal';host.append(shellL,modalL);
on(host,'click',ev=>{
 const b=ev.target.closest('[data-la]');if(!b||b.disabled)return;
 ev.preventDefault();actL(b.dataset.la).catch(problem)
});
on(host,'submit',ev=>{if(!ev.target.dataset.lf)return;ev.preventDefault();try{submitL(ev.target)}catch(err){problem(err)}});
on(modalL,'cancel',ev=>{ev.preventDefault();shut()});
on(modalL,'click',ev=>{if(ev.target!==modalL)return;const b=modalL.getBoundingClientRect();if(ev.clientY<b.top||ev.clientY>b.bottom||ev.clientX<b.left||ev.clientX>b.right)shut()});
let prev=JSON.stringify(core.alerts());
draw();
return {command:true,sync(){const now=JSON.stringify(core.alerts());if(now===prev)return;prev=now;rewind();if(!current())selected=all().filter(match)[0]?.id||'';draw()},help:helpL,home(){shut();rewind();filter=freshFilter();draw()},dispose(){disposed=true;life.abort();stop();shut();host.classList.remove('l-host')}}

}
function makeRisk(host,focusFX,tm=false,extra='',jump=''){

// 05 · 所有记录按点位与事件分别索引，图表、清单和导出读取同一份数据。
const el=q=>host.querySelector(q),els=q=>Array.from(host.querySelectorAll(q));
const tail=id=>id.split('-').pop(),shortSite=i=>tunnels[i].replace('隧道',''),pos=r=>r.tube+' '+r.m+' m';
const phases=['待研判','待补证','待确认','已复核'],ink=['#54baff','#ffb257','#b29aff','#41dec8'];
const types=['结构病害','设备异常','环境事件'],axes=['安全影响','业务影响','处置紧迫性','影响范围','历史复发性','处置复杂度'];
const lengths=[175,320,420,680,550],team=['隧道养护一组','机电维护组','环境巡检组'];
const scales=[
 ['已核清','有待核对','疑点需核实','涉及多处','已有直接影响'],
 ['未报影响','协调核查','局部调整','区段运行受扰','多区段受扰'],
 ['例行留档','计划复核','本轮确认','跟踪在办','首批核查'],
 ['单设备','局部区域','一个区段','多区段','多座隧道'],
 ['未见新增','单条复现','连续反馈','多轮复现','处置后反复'],
 ['记录核验','现场复读','多源协查','带尺同位复拍','跨专业协查']
];
const ruleBook=[
 ['R01','疑似结构病害','人工保留候选区域，尺寸或同位对比条件缺失。优先安排现场复查，暂缓判级。'],
 ['R02','同一事件已有工单','沿用原单及受理班组，补充材料后继续跟踪。再次上报不重复建单。'],
 ['R03','读数变化待核对','与同点位、同单位的历史记录对照，建议例行复查，需人工确认。'],
 ['R04','信号解除后复核','核对触发、响应、解除及复位记录，由责任人确认是否归档。'],
 ['R05','已核验的演练记录','保留原结论、核验人和现场回执，后续变化另行记录。'],
 ['R06','检测意见有变化','04 的复核意见与预置候选不一致，需人工核对原图与标注，暂停沿用旧建议。']
];
const ST=host.ownerDocument.defaultView;
const scope=taskList.find(t=>t.id==='XL-001')?.uid||today;
const key05='xunlian-05-v3-'+scope;
const bank=ST.__fxMem??={};
let saved=true;
function read05(){try{return JSON.parse(localStorage.getItem(key05)||'{}')}catch{saved=false;return {}}}
const memo=bank[key05]??=read05();
function persist(){try{localStorage.setItem(key05,JSON.stringify(memo));saved=true}catch{saved=false;note('浏览器限制存储，本次变更仅保留在当前页面。')}}
const db05=id=>memo[id]??={proof:[],log:[]};
const rowTime=(mins)=>beijing(demoStart-mins*60000);
const series=[
 // 编号，关联区域事件，位置，分类，阶段，任务，来源，已核事实，待补材料，建议，六轴示例
 [1,0,0,'右洞',112,0,0,'疑似衬砌裂缝','XL-001',example,
 '侧墙影像有 1 处线状暗纹，演练复核保留了候选区域。','缺少同角度、带尺度的影像','核对暗纹与接缝的位置，带标尺按同角度复拍，登记尺寸和拍摄条件。',[3,2,5,2,null,4]],
 [2,1,3,'右洞',620,1,0,'照明回路异常','XL-002','EVT-XL-002-3',
 '同一区段连续两次反馈照明异常，机电组已受理。','','沿用原单，核对两次反馈与维修记录，补录复测结果。',[3,4,4,3,3,3]],
 [3,-1,0,'右洞',146,1,0,'机柜温度复查','XL-001','MTR-2026-0001',
 '本次表头读数为 36.5 ℃，需核对同表历史记录。','','核对表头、单位和采集时刻，复读仪表并记录机柜工况。',[2,1,2,1,null,2]],
 [4,2,2,'左洞',206,0,1,'边墙局部渗水','XL-003','EVT-XL-003-2',
 '现场已提交维修记录，尚未核对修复范围。','缺少维修后同位置复检原图','将复检原图和维修范围附入原工单，交原受理人复核。',[3,2,4,2,null,3]],
 [5,-1,0,'右洞',170,2,2,'甲烷模拟报警','XL-001','EVT-GAS-START',
 'ESP32 模拟输入触发，峰值 31 %LEL。四合一基线为单独记录。','','核查模拟输入来源和复位回执，分别留存基线与报警记录。',[3,2,3,2,null,3]],
 [6,-1,0,'右洞',170,2,2,'烟雾模拟触发','XL-001','EVT-SMOKE-START',
 '烟雾数字输入触发，热像只作留证。','','核查数字输入、扫描响应及复位记录，独立登记本次演练。',[3,2,3,2,null,3]],
 [7,5,0,'左洞',53,0,3,'墙面水迹','','','复查确认未见新增水迹，已归档。','','保留同点位照片索引，按原计划回看。',[1,1,1,2,1,2]],
 [8,7,1,'右洞',78,0,3,'疑似墙面裂纹','','','人工核对为施工缝，记录已归档。','','保留施工缝位置与复核意见。',[1,1,1,1,null,1]],
 [9,4,4,'左洞',240,1,3,'灯具状态异常','','','灯具状态已恢复，复查通过。','','保留恢复回执，纳入例行巡检。',[1,1,1,1,null,2]],
 [10,3,1,'右洞',86,2,3,'检修道杂物','','','杂物已清理，复查通过。','','核对清理前后记录。',[1,1,1,1,null,1]],
 [11,6,3,'左洞',320,2,3,'巡检通道占用','','','检修设备已移走，复查通过。','','保留设备移交与现场确认记录。',[1,1,1,2,null,1]]
];
const rows=series.map(([n,ev,site,tube,m,cat,phase,title,task,src,fact,lack,advice,points])=>{
 const id='FX-'+String(n).padStart(3,'0'),st=db05(id),e=events[ev],isGas=n===5,isSmoke=n===6;
 const record=src&&lookup(src),det=record&&analysis(record);
 const same=records.filter(v=>v.site===tunnels[site]&&v.tube===tube&&v.meter===m&&v.task===task);
 const inputs=same.filter(v=>!isGas&&!isSmoke|| (isGas?/气体|甲烷/:/烟雾/).test(v.subtype));
 const t0=record?.time||rowTime([0,3,19,9,43,6,4,118,166,89,67,135][n]);
 const tc=Date.parse(t0.replace(' ','T')+'+08:00');
 const context=inputs.filter(a=>Math.abs(Date.parse(a.time.replace(' ','T')+'+08:00')-tc)<=15*60000);
 if(isGas||isSmoke){
  const kind=isGas?'gas':'smoke',alarm=window.getDashState()[kind];
  if(!record){fact='本轮暂未收到该信号，以下为独立演练样例。';lack='本轮缺少触发和复位记录';phase=0}
  else if(!alarm?.end){lack='尚无确认复位回执';phase=0;advice='核查演练信号状态，等待复位记录后再提交确认。'}
  else fact+=' 已记录信号解除及确认复位。';
 }
 if(n===1&&!record){fact='本轮尚无右洞 112 m 的原始影像。';lack='缺少本轮原图和尺度参照';points=[null,null,null,null,null,null]}
 if(n===3&&!record){fact='本轮暂未接收机柜影像。';lack='缺少本轮表头原图'}
 const discrepancy=!!(n===1&&det?.reviewer&&(det.action==='误检'||/误检|误报|排除|未见|无异常|否决|不保留|不成立|正常|驳回/.test(det.conclusion)));
 if(discrepancy){fact='04 复核意见与演练候选有差异，需重新核对。';advice='比对原图和最新复核意见，再决定是否需要现场核查。';points=[null,null,null,null,null,null]}
 if(n===1&&det?.reviewer&&!discrepancy)fact='原图有 1 处候选区域。04 复核意见为“'+det.conclusion+'”。';
 if(n===1&&det?.reviewer){
  const seen=det.run+'|'+det.at;
  if(st.check!==seen&&discrepancy&&!st.order&&!e?.stage){
   st.phase=0;st.decision='';st.level='待确认';st.name='';st.review='';
   st.log.push({at:det.at,title:'04 复核意见变化',desc:'需重新核对 '+det.run+'，保留先前操作记录。'})
  }
  st.check=seen
 }
 if(e&&ev>=0&&ev<=2&&e.stage>0){
  if(!st.order)st.order={id:'GD-'+tail(id),person:team[cat],stage:e.stage,origin:'01 综合态势',at:t0,requirement:advice};
  st.order.stage=Math.max(st.order.stage,e.stage);
 }
 if(st.order&&e&&e.stage<st.order.stage)e.stage=st.order.stage;
 if(st.order?.stage===3)st.phase=3;
 if(n===1&&ev===0&&st.order&&e)window.inspection.remember();
 return {n,ev,site,tube,m,cat,phase,title,task,src,fact,lack,advice,points,id,st,record,det,context,at:t0,discrepancy}
});
const phaseOf=r=>r.st.phase??r.phase;
const orderOf=r=>r.st.order;
const closed=r=>orderOf(r)?.stage===3;
const reviewed=r=>phaseOf(r)===3;
const orderOpen=r=>orderOf(r)&&!closed(r);
const sign=r=>r.st.name||(r.phase===3?'原台账复核岗':closed(r)?'综合态势复核岗':'待签署');
const rule=r=>closed(r)||r.phase===3?4:orderOpen(r)?1:r.discrepancy?5:r.n===1?0:r.n===3?2:3;
const adviceOf=r=>closed(r)?'复检已回填，保留复核记录。':r.st.decision==='归档'?'保留研判依据，纳入巡检台账。':orderOpen(r)?'沿用 '+orderOf(r).id+'，由原班组补充复检记录。':r.advice;
const priority=r=>closed(r)||r.phase===3||r.st.decision==='归档'?'已归档':orderOpen(r)?'跟踪原单':r.discrepancy?'核对意见':r.src&&!r.record?'待补原件':r.n===1?'优先复查':r.n===2||r.n===4?'跟踪原单':r.n===3?'例行复查':'核对复位';
const level=r=>r.st.level||(closed(r)?'已回填':r.phase===3?'已排查':!r.record||r.discrepancy||r.n===1||r.n===4?'待确认':r.n===2?'建议关注':'建议观察');
const missing=r=>closed(r)?'':r.st.request||r.lack;
const proofOf=r=>r.st.proof;
const statusProof=r=>closed(r)?'复检已回填':proofOf(r).length?'已补充 '+proofOf(r).length+' 项':r.st.request?'待补材料':r.n===1?(r.record?'缺尺度参照':'缺本轮原图'):missing(r)?(r.n===4?'缺复检原图':'缺回执'):r.phase===3?'复核记录齐全':r.n===2?'两次反馈':r.n===3?'原始读数可查':'复位记录齐全';
const sourceOf=r=>r.record?.id||(r.ev>=0?'区域事件 '+z(r.ev+1):'独立演练记录');
const vnum=r=>r.st.log.length+1;
const incidentKey=r=>[tunnels[r.site],r.tube,r.m+' m',r.title,r.task||r.id].join(' / ');
function explanation(r,j){
 const p=r.points[j];
 if(p===null)return j===4?'没有可比的同点位复发记录，暂不评分。':'当前证据不足，待复核后重评。';
 const text=[
  r.phase===3?r.fact:r.n===1?'线状暗纹尚未确认为裂缝，需现场辨别。':r.fact,
  r.n===2?'照明回路重复反馈，涉及区段运行。':p===1?'原记录未报告通行受阻。':'需协调现场核验，暂无中断记录。',
  r.n===1?'保留疑似标注且缺标尺，优先核查现场。':r.n===2||r.n===4?'原工单仍需跟踪办理。':r.phase===3?'原台账已完成复查。':r.n===3?'同表读数需在例检中复读。':'已触发演练信号，需核对复位回执。',
  r.n===2?'同一照明区段反馈，未扩展至全线。':p===1?'单一设备或点位。':'仅涉及当前点位的局部区域。',
  r.n===2?'同一回路有两次连续反馈，尚未判定为两个故障。':'历史复查未发现新增水迹。',
  r.n===1?'需核对点位、角度、标尺及接缝关系。':p===1?'原记录经现场核对即可归档。':p===2?'需核对原始记录和复查记录。':'需关联多个来源和班组回执。'
 ];
 return text[j]
}
const filters0=()=>({site:'',tube:'',period:'0',cat:-1,phase:-1,seg:null,q:''});
let f=filters0(),selected=rows[0].id,axis=2,page05='map',metric=0,clockIndex=-1;
function allowed(r,except=''){
 if(f.site!==''&&r.site!==+f.site||f.tube&&f.tube!==r.tube)return false;
 if(+f.period&&Date.parse(r.at.replace(' ','T')+'+08:00')<demoStart-Number(f.period)*60*1000)return false;
 if(except!=='cat'&&f.cat!==-1&&r.cat!==f.cat||except!=='phase'&&f.phase!==-1&&phaseOf(r)!==f.phase)return false;
 if(f.seg&&except!=='seg'&&(r.site!==f.seg.site||segIndex(r)!==f.seg.i))return false;
 if(f.q&&![r.title,r.id,pos(r),tunnels[r.site],r.task,r.src,orderOf(r)?.id].join(' ').toLowerCase().includes(f.q.toLowerCase()))return false;
 return true
}
const filtered=(except='')=>rows.filter(r=>allowed(r,except));
const segIndex=r=>Math.min(4,Math.floor(r.m*5/lengths[r.site]));
const current=()=>rows.find(r=>r.id===selected);
if(focusFX){
 const r=rows.find(r=>r.id===focusFX||r.src===focusFX||r.context.some(c=>c.id===focusFX));
 if(r)selected=r.id;else if(!tm)note('该数据尚无同点位的研判记录，已显示全部。')
}
const clickFx=(key,label,cls='',more='')=>`<button type="button" data-fx="${esc(key)}" class="${cls}" ${more}>${label}</button>`;
const chip=(str,c='#57e1d0')=>`<span class="fx-chip" style="--accent:${c}">${esc(str)}</span>`;
const phaseTag=r=>chip(phases[phaseOf(r)],ink[phaseOf(r)]);
const iconFx=(k)=>icon(k);
const optionFx=(arr,sel)=>arr.map(([k,l])=>`<option value="${esc(k)}" ${String(sel)===String(k)?'selected':''}>${esc(l)}</option>`).join('');
const headFx=(ico,n,actions='')=>`<div class="fx-head"><h2>${iconFx(ico)}${n}</h2>${actions}</div>`;
const caption=(k,t)=>`<div class="fx-pair"><span>${k}</span><strong>${esc(t)}</strong></div>`;
const hint=(t)=>`<div class="fx-hint">${iconFx('i')}<span>${t}</span></div>`;
const heading=r=>shortSite(r.site)+' · '+pos(r);
const subId=r=>r.det?.run||(r.n===1?'JC-001':'');



// 双洞里程图。沿轴按真实比例投影，透视横断面只表达洞别。
function tubeArt(right){
 const x=right?106:60,y=right?205:128,L=428;
 const arch='M-21 -13 C-27 -55,12 -57,21 13',outer='M-27 -16 C-35 -66,18 -69,27 17';
 const deck=`<g transform="matrix(1 -.17 .68 .85 0 0)">
  <rect x="0" y="-28" width="428" height="61" rx="1" fill="#020f20" opacity=".8"/>
  <rect x="0" y="-24" width="428" height="48" fill="url(#fxAsphalt)" stroke="#8bd3ff" stroke-width="1.2"/>
  <path d="M1 -19H427 M1 19H427" stroke="#e4f4ff" stroke-width="1.3" opacity=".86"/>
  <path d="M4 0H424" stroke="#d7efff" stroke-width="1.8" stroke-dasharray="11 10"/>
  <path d="M0 -22H428 M0 22H428" stroke="#ffd277" stroke-width="1.1" stroke-dasharray="14 2"/>
  ${[65,199,335].map(t=>`<g transform="translate(${t},0) scale(${right?1:-1} 1)" fill="#e0f6ff" opacity=".62"><path d="M-9 -12h12v-3l8 4-8 4v-3H-9ZM-9 10h12V7l8 4-8 4v-3H-9Z"/></g>`).join('')}
 </g>`;
 return `<g transform="translate(${x} ${y})">
 <path d="M-21 -13 L407 -85.76 L449 -59.76 L449 -51 L21 22 L-21 -5Z" fill="#0a1e39" stroke="#4c9ed2"/>
 <path d="M21 18 L449 -55" stroke="#48a5dc" stroke-width="5" opacity=".38"/>
 <path d="M-25 -15L403 -87.76L416 -119L-13 -46Z" fill="#154672" opacity=".92"/>
 <g transform="translate(428 -72.76)"><path d="${outer} L-27 -16" fill="#203c55" stroke="#5fbbef" stroke-width="1.3"/><path d="${arch}Z" fill="#071629" stroke="#77d9ff" stroke-width="1.5"/></g>
 ${deck}
 <path d="M-12 -46L416 -118.76Q449 -108 449 -59.76L21 13Q15 -40 -12 -46Z" fill="url(#fxGlass)" stroke="#85ccff" stroke-width="1.2" opacity=".82"/>
 ${Array.from({length:21},(_,j)=>`<g transform="translate(${(j+1)*19.7} ${-(j+1)*3.349})"><path d="${arch}" stroke="#94dfff" stroke-width="${j%5===4?1.5:.8}" opacity="${j%5===4?.54:.23}"/><circle cx="-14" cy="-30" r="1.8" fill="#b5fbff"/></g>`).join('')}
 <path d="M-18 -31L410 -103.76 M16 -5L444 -77.76" stroke="#88edff" stroke-width="1.6" stroke-dasharray="7 13" opacity=".78"/>
 <path d="M-7 -44L421 -116.76 M11 -24 L439 -96.76 M21 13 L449 -59.76" stroke="#83dcff" stroke-width="1.25" opacity=".69"/>
 <path d="${outer} L21 13 C12 -57,-27 -55,-21 -13 Z" fill="url(#fxPort)" stroke="#b8e8ff" stroke-width="1.2"/>
 <path d="M-24 -15 C-32 -60,15 -64,24 14" stroke="#65edff" stroke-width="1.7" opacity=".9"/>
 <path d="M-27 -16l-1 8 7 3v-8M21 13v9l6 3v-8" fill="#2d83b5" stroke="#7ccaff"/>
 <text x="-18" y="28" font-size="16" font-weight="600" text-anchor="middle" fill="#c4e9ff">${right?'右洞':'左洞'}</text>
 </g>`;
}
function mapFx(r,list){
 const here=list.filter(q=>q.site===r.site),groups=new Map();
 for(const a of here){const k=a.tube+a.m;if(!groups.has(k))groups.set(k,[]);groups.get(k).push(a)}
 const points=Array.from(groups.values()).sort((a,b)=>Number(a.includes(r))-Number(b.includes(r))).map(arr=>{
  const on=arr.includes(r),v=on?r:arr[0],right=v.tube==='右洞',t=v.m/lengths[r.site],x=(right?106:60)+428*t,y=(right?205:128)-72.76*t;
  const color=ink[phaseOf(v)],tag=v.m+' m'+(arr.length>1?' · '+arr.length+'项':''),nx=t>.94?-5:t>.78?-25:t<.19?22:0;
  const caption=on?v.tube+' '+tag:tag;
  const width=caption.length*9+20,ty=on?-66:right?(v.m===146?57:33):-45;
  const name=arr.map(a=>a.title).join('、');
  const key=arr.length>1?'cluster:'+arr.map(a=>a.n).join(','):'select:'+v.id;
  return `<g data-fx="${key}" role="button" aria-label="${esc(pos(v)+' '+name)}" tabindex="0" transform="translate(${x} ${y})" class="fx-dot">
   <title>${esc(pos(v)+' · '+name)}</title>
   <ellipse rx="${on?24:16}" ry="${on?12:9}" fill="${color}" fill-opacity=".21" stroke="${color}" stroke-width="1.2" transform="rotate(-10)"/>
   ${on?`<ellipse rx="18" ry="9" class="fx-pulse" fill="none" stroke="#71ffed" stroke-width="1.8"/>`:''}
   <path d="M0 0V${on?-48:-22}" stroke="${color}" stroke-width="${on?3:2}"/>
   <path d="M-20 -55L-6 1H6L20 -55Z" fill="url(#fxSpot)" opacity="${on?.96:.36}"/>
   <circle cy="${on?-36:-19}" r="16" opacity=".22" fill="${color}"/>
   <circle cy="${on?-36:-19}" r="9" fill="${color}" stroke="#e9fdff" stroke-width="2"/>
   ${arr.length>1?`<text y="${on?-31.6:-14.6}" fill="#09203a" font-size="14" text-anchor="middle" font-weight="800">${arr.length}</text>`:`<circle cy="${on?-36:-19}" r="3.5" fill="#062342"/>`}
   <rect x="${nx-width/2}" y="${ty-16}" rx="5" width="${width}" height="28" fill="${on?'#0c4056':'#061b32'}" stroke="${on?'#60ffee':color}" stroke-opacity="${on?1:.62}" stroke-width="1.5"/>
   <text x="${nx}" y="${ty+4}" font-size="${on?17:15.6}" text-anchor="middle" fill="${on?'#85fff0':'#e4f3ff'}" font-weight="650">${caption}</text>
  </g>`
 }).join('');
 const svg=`<svg class="fx-drawing" viewBox="0 0 600 247" role="group" aria-label="双洞里程示意，点位颜色按研判状态显示">
 <defs>
 <linearGradient id="fxPort" x2="0" y2="1"><stop stop-color="#95dbff"/><stop offset=".6" stop-color="#3279b6"/><stop offset="1" stop-color="#124872"/></linearGradient>
 <linearGradient id="fxAsphalt" x2="0" y2="1"><stop stop-color="#112844"/><stop offset=".55" stop-color="#29455e"/><stop offset="1" stop-color="#122339"/></linearGradient>
 <linearGradient id="fxGlass" x2=".03" y2="1"><stop stop-color="#74cfff" stop-opacity=".48"/><stop offset=".53" stop-color="#3c9dfd" stop-opacity=".14"/><stop offset="1" stop-color="#56ccff" stop-opacity=".36"/></linearGradient>
 <linearGradient id="fxSpot" x2="0" y2="1"><stop stop-color="#65eeff" stop-opacity="0"/><stop offset="1" stop-color="#52ecff" stop-opacity=".7"/></linearGradient>
 <pattern id="fxGridMap" width="34" height="24" patternUnits="userSpaceOnUse" patternTransform="matrix(1 -.17 .68 .85 0 0)"><path d="M34 0H0V24" stroke="#478bc6" opacity=".29" stroke-width="1"/></pattern>
 </defs>
 <rect width="600" height="247" fill="url(#fxGridMap)"/>
 <g stroke="#4c96c6" opacity=".42" stroke-dasharray="4 6" stroke-width="1"><path d="M26 91l82 131 465-78-80-132z"/></g>
 ${tubeArt(false)}${tubeArt(true)}${points}
 </svg>`;
 const dist=lengths[r.site]/5;
 const segs=Array.from({length:5},(_,i)=>{
  const count=filtered('seg').filter(q=>q.site===r.site&&segIndex(q)===i).length;
  return clickFx('seg:'+i,`<span>${i*dist}–${(i+1)*dist}</span><b>${count||'—'}</b>`,'fx-seg'+(f.seg?.i===i?' on':''),`title="${i*dist}–${(i+1)*dist} m · ${count} 条记录" style="--opacity:${count?Math.min(.67,.12+count*.14):0}" ${count?'':'disabled'}`)
 }).join('');
 return `<section class="fx-card fx-map">${headFx('fxTunnel','隧道风险分布',clickFx('onlysite',shortSite(r.site)+' · '+here.length+' 项 '+iconFx('fxArrow'),'fx-link','title="切换该隧道与全部隧道"'))}
 <div class="fx-map-art">${svg}</div>
 <div class="fx-strip"><div class="fx-strip-h"><span>区段记录数 <em>／ m</em></span>${f.seg?clickFx('unseg','清除区段 ×','fx-link'):'<span>— 无记录</span>'}</div><div>${segs}</div></div></section>`;
}
let compareMode='both';
function radarFx(r){
 const at=(i,n=5)=>[186+87*n/5*Math.sin(i*Math.PI/3),121-87*n/5*Math.cos(i*Math.PI/3)];
 const polygon=n=>axes.map((a,i)=>at(i,n).join(',')).join(' ');
 const extra=r.st.reassess,after=extra&&compareMode!=='first';
 const p=after?extra.points:r.points,color='#49f3da';
 const before=extra?.initial||r.points;
 const reason=i=>after?(p[i]===null?'未录入该维度的复检依据。':extra.by+' · '+extra.reason):explanation(r,i);
 const compare=extra&&compareMode==='both'?before.map((v,i)=>{
  const w=before[(i+1)%6];if(v===null)return '';
  const [x,y]=at(i,v);
  return `${w!==null?`<path d="M${x} ${y}L${at(i+1,w)}" stroke="#ffc077" stroke-width="2.4" stroke-dasharray="5 4"/>`:''}<circle cx="${x}" cy="${y}" r="3.4" fill="#ffbe70"/>`
 }).join(''):'';
 const toolbar=extra?`<div class="fx-switch">${[['first','初判'],['last','复检'],['both','叠加']].map(([k,t])=>clickFx('compare:'+k,t,compareMode===k?'on':'')).join('')}${clickFx('axes','依据','fx-link')}</div>`:clickFx('axes','评分依据 '+iconFx('fxArrow'),'fx-link');
 const pin=p.map((v,i)=>v===null?null:at(i,v));
 const bg=[5,4,3,2,1].map(v=>`<polygon points="${polygon(v)}" fill="${v%2?'#315e81':'#0d273e'}" fill-opacity=".19" stroke="#467395" stroke-width="1" opacity=".93"/>`).join('');
 const rays=axes.map((a,i)=>`<path d="M186 121L${at(i).join(' ')}" stroke="${p[i]===null?'#eeb86c':'#5281a3'}" stroke-dasharray="${p[i]===null?'4 4':'2 3'}" stroke-width="1.2"/>`).join('');
 const plot=pin.every(Boolean)?`<polygon points="${pin.join(' ')}" stroke="${color}" fill="url(#fxRadarFade)" stroke-width="2.7"/>`:pin.map((v,i)=>{
  const nxt=pin[(i+1)%6];
  return v&&nxt?`<path d="M186 121L${v}L${nxt}Z" fill="url(#fxRadarFade)"/><path d="M${v}L${nxt}" stroke="${color}" stroke-width="2.8"/>`:''
 }).join('');
 const names=axes.map((a,i)=>{
  const sel=i===axis,n=p[i],co=n===null?'#ffbf72':sel?'#8affee':'#d5eaff',x=[186,310,310,186,62,62][i],y=[16,51,190,229,190,51][i];
  let mark=n===null?at(i):pin[i];
  return `<g data-fx="axis:${i}" tabindex="0" role="button" aria-label="${a} ${n??'未评估'}" class="fx-axis">
   <title>${esc(reason(i))}</title>
   <path d="M186 121L${x} ${y}" stroke="transparent" stroke-width="23"/>
   <circle cx="${mark[0]}" cy="${mark[1]}" r="${sel?11:7.5}" fill="${n===null?'#ffb967':color}" opacity="${sel?.34:.14}"/>
   ${n===null?`<path transform="translate(${mark})" stroke="#ffbd62" stroke-width="2" d="M-4 -4L4 4M-4 4L4 -4"/>`:`<circle cx="${mark[0]}" cy="${mark[1]}" r="4.5" stroke="${color}" stroke-width="2.4" fill="${sel?'#eaffff':'#0c2b44'}"/>`}
   <rect x="${x-59}" y="${y-14}" width="118" height="27" rx="5" fill="${sel?'#154654':'transparent'}" stroke="${sel?'#42ccbf':'transparent'}" stroke-width="1"/>
   <text x="${x}" y="${y+5}" text-anchor="middle" font-size="${n===null?14:15.4}" font-weight="${sel?650:500}" fill="${co}">${a} <tspan font-weight="700" fill="${n===null?'#ffc16c':color}">${n??'未评估'}</tspan></text>
  </g>`
 }).join('');
 const d=`<svg class="fx-drawing" viewBox="0 0 372 246" role="group" aria-label="六维研判雷达图，五级演示标度。未评估处断开。">
 <defs><linearGradient id="fxRadarFade" x2=".5" y2="1"><stop stop-color="#51ffe5" stop-opacity=".51"/><stop offset="1" stop-color="#21b2ff" stop-opacity=".19"/></linearGradient></defs>
 ${bg}${rays}${[1,3,5].map(v=>`<text x="177" y="${125-17.4*v}" font-size="11" text-anchor="end" fill="#90b2cb">${v}</text>`).join('')}
 <g class="fx-poly">${plot}${compare}</g>${names}</svg>`;
 return `<section class="fx-card fx-radar">${headFx('fxRadar','六维研判',toolbar)}<div class="fx-radar-plot">${d}</div>
 <div class="fx-explain" aria-live="polite"><b>${axes[axis]}　${compare?'<em>初判 '+(before[axis]??'未评估')+'</em>　复检 ':''}${p[axis]===null?'未评估':p[axis]+' / 5'}</b><span>${esc(reason(axis))}</span></div></section>`;
}


function sidebarFx(){
 const filter=(key,title,arr)=>`<label><span>${title}</span><select name="${key}" data-filterfx="${key}">${optionFx(arr,f[key])}</select></label>`;
 return `<aside class="fx-side"><div class="fx-name"><i>05</i> 风险研判</div>
 <nav>${[['map','fxTunnel','风险地图'],['archive','fxList','研判记录'],['rules','fxRule','研判规则']].map(([k,ic,t])=>clickFx('page:'+k,iconFx(ic)+t,page05===k?'on':'',page05===k?'aria-current="page"':'')).join('')}</nav>
 <div class="fx-label">筛选范围${clickFx('reset','重置','fx-link')}</div><div class="fx-filters">
 ${filter('site','隧道',[['','全部隧道'],...tunnels.map((t,i)=>[i,t])])}
 ${filter('tube','洞别',[['','双洞'],['左洞','左洞'],['右洞','右洞']])}
 ${filter('period','时间',[['0','本轮全部'],['30','近 30 分钟'],['60','近 1 小时'],['120','近 2 小时']])}</div>
 <div class="fx-label">风险分类</div><div class="fx-types">
 ${['全部风险',...types].map((t,i)=>{const count=filtered('cat').filter(r=>i===0||i===r.cat+1).length;return clickFx('cat:'+(i-1),iconFx(['fxGrid','crack','power','wave'][i])+t+`<small>${count}</small>`,f.cat===i-1?'on':'')}).join('')}</div>
 <div class="fx-foot">${clickFx('help',iconFx('i')+'演示说明','fx-link')}<span>${saved?'本机保存':'本页暂存'} · 演练数据</span></div></aside>`
}
function kpisFx(){
 const pool=filtered('phase'),counts=phases.map((_,i)=>pool.filter(r=>phaseOf(r)===i).length);
 let offset=0;
 const ring=`<svg class="fx-ring" viewBox="0 0 52 52" aria-hidden="true"><circle cx="26" cy="26" r="20" stroke-width="6" stroke="#2b4e68"/>${counts.map((n,i)=>{
  let t=n/Math.max(1,pool.length)*125.66;
  const a=n?`<circle cx="26" cy="26" r="20" stroke-width="6" stroke="${ink[i]}" stroke-dasharray="${t-1.8} 126" stroke-dashoffset="${-offset}" transform="rotate(-90 26 26)" style="stroke-linecap:butt"/>`:'';
  offset+=t;return a
 }).join('')}<circle cx="26" cy="26" r="12.5" stroke="#538aa9" stroke-dasharray="2 4"/></svg>`;
 return `<div class="fx-kpis">${['全部记录',...phases].map((t,i)=>{
 const color=i?ink[i-1]:'#b8ecff',n=i?counts[i-1]:pool.length;
 return clickFx('phase:'+(i-1),(i?`<span class="fx-kicon">${iconFx(['','fxRadar','fxAdd','fxCheck','dcTick'][i])}</span>`:ring)+`<span class="fx-ktext"><span>${t}</span><strong>${n}</strong><small>项</small></span>`,'fx-card fx-kpi'+(f.phase===i-1?' on':''),`style="--accent:${color}" aria-pressed="${f.phase===i-1}"`)
 }).join('')}</div>`
}
function miniPhoto(r,large=false){
 if(!r.record?.src)return '';
 return clickFx('original',`<img alt="${esc(r.record.file)}" src="${r.record.src}">${r.n===1?'<i class="fx-box"></i>':''}<span>${iconFx('dcEye')}原图</span>`,large?'fx-picture large':'fx-picture')
}
function nextAction(r){
 if(orderOf(r))return ['order',closed(r)?'查看复检记录':'查看已有工单'];
 if(reviewed(r))return r.st.decision==='现场复核'?['create','创建复核工单']:['pack','查看复核材料'];
 if(phaseOf(r)===2)return ['approve','审核去向'];
 if(phaseOf(r)===1)return ['supply','补充证据'];
 return ['submit','提交审核']
}
function summaryFx(r){
 const [cmd,t]=nextAction(r);
 const small=r.n===1&&!r.discrepancy&&r.record?'同角度带尺复拍，核对接缝与暗纹。':adviceOf(r);
 return `<section class="fx-card fx-summary">${headFx('shield','研判摘要',`<span class="fx-code">${r.id}</span>`)}
 <div class="fx-sbody"><div class="fx-overline"><div><strong>${r.title}</strong><span>${heading(r)}</span></div>${miniPhoto(r)||phaseTag(r)}</div>
 <div class="fx-reco"><div><small>${r.st.decision?'审核去向':'建议优先级'}</small><b>${r.st.decision&&!orderOf(r)?r.st.decision:priority(r)}</b></div><div><small>风险等级</small><b>${esc(level(r))}</b></div></div>
 <div class="fx-reason"><span>${missing(r)?'证据缺项':'当前依据'}</span><b class="${missing(r)?'warn':''}">${esc(missing(r)?proofOf(r).length?'材料已补，待人工核验':missing(r):statusProof(r))}</b></div>
 <div class="fx-reason"><span>处置建议</span><b>${esc(orderOf(r)||reviewed(r)?adviceOf(r):small)}</b></div>
 <div class="fx-summary-actions">${clickFx('detail','查看依据 '+iconFx('fxArrow'),'fx-btn primary')}${clickFx(cmd,t,'fx-btn')}</div></div></section>`
}
function listFx(list,wide=false){
 const label=f.phase===-1?(wide?'全部研判记录':'风险研判清单'):phases[f.phase]+'清单';
 const status=list.length?`<small>${list.length} 项</small>`:'';
 return `<section class="fx-card fx-ledger ${wide?'wide':''}">${headFx('fxList',label+status,`<div class="fx-actions"><form data-fxform="search" class="fx-search">${iconFx('fxSearch')}<input name="search" maxlength="65" value="${esc(f.q)}" placeholder="编号、点位或事件" aria-label="搜索编号、点位或事件">${f.q?clickFx('clearQuery','×','fx-link','aria-label="清除搜索"'):'<button type="submit">搜索</button>'}</form>${clickFx('csv',iconFx('ixdown')+'导出清单','fx-link',list.length?'':'disabled')}</div>`)}
 <div class="fx-table-wrap"><table><thead><tr><th>研判编号</th><th>隧道 / 点位</th><th>事件类型</th><th>证据状态</th><th>建议优先级</th><th>研判状态</th>${wide?'<th>审核人</th><th>关联工单</th>':''}<th>操作</th></tr></thead>
 <tbody>${list.map(q=>{
 const hi=selected===q.id,op=nextAction(q);
 const acct=wide?`<td>${esc(sign(q))}</td><td>${orderOf(q)?clickFx('order:'+q.id,esc(orderOf(q).id),'fx-link'):'—'}</td>`:'';
 return `<tr data-fx="select:${q.id}" class="${hi?'chosen':''}" aria-selected="${hi}"><td>${clickFx('select:'+q.id,q.id,'fx-id')}${wide?`<small>${q.at.slice(5,16)}</small>`:''}</td>
 <td>${shortSite(q.site)}<small>${pos(q)}</small></td><td>${q.title}${wide?`<small>${types[q.cat]}</small>`:''}</td><td><span class="fx-state ${missing(q)?'warn':''}">${esc(statusProof(q))}</span></td>
 <td><span class="fx-pr ${priority(q)==='优先复查'?'warn':''}">${priority(q)==='优先复查'?'<i></i>':''}${priority(q)}</span></td><td>${phaseTag(q)}</td>${acct}<td>
 <div class="fx-row-links">${clickFx('detail:'+q.id,'查看依据','fx-link')}${clickFx('trend:'+q.id,'历史对比','fx-link')}${wide?clickFx(op[0]+':'+q.id,op[1],'fx-link'):''}</div></td></tr>`
 }).join('')}</tbody></table>
 ${list.length?'':emptyFx()}</div></section>`
}
function emptyFx(){return `<div class="fx-empty">${iconFx('fxSearch')}<strong>当前范围内没有匹配记录</strong>${clickFx('reset','重置筛选','fx-btn')}</div>`}
function rulesFx(){
 return `<div class="fx-book"><section class="fx-card">${headFx('fxRule','研判规则',chip('V1.0 · 演练'))}
 <div class="fx-copy">${hint('先核对原始证据，再按事件类型与工单状态选择复核路径。所有等级、分值和流程都用于离线演练。')}
 ${ruleBook.map(([id,t,l])=>`<div class="fx-ruleline"><b>${id}</b><strong>${t}</strong><span>${l}</span></div>`).join('')}
 <h3>六维图怎么看</h3><p>1 到 5 表示该维度从低到高的演示刻度。点击维度可查记录与理由。资料缺失时保留空档，既不填零，也不计算面积或总分。</p>
 <p>风险等级随人工复核更新。优先级决定先核查哪一项。图像置信度只描述候选识别结果，不能直接推断事故概率、裂缝宽度或安全等级。</p>
 <div class="fx-scales"><b>评估维度</b>${[1,2,3,4,5].map(i=>'<b>演练 '+i+' 级</b>').join('')}${axes.map((a,i)=>'<b>'+a+'</b>'+scales[i].map(s=>'<span>'+s+'</span>').join('')).join('')}</div><h3>同位记录怎么关联</h3><p>按隧道、洞别、里程、任务和采集时间前后 15 分钟匹配本次材料。同位历史按指标和单位分开。区段色带只统计筛选范围内的研判条数，无记录的区段无法据此判断安全。</p>
 <p>同一轮次按事件、点位和任务复用未结工单。170 m 的气体与烟雾信号各有独立触发来源，分开保留。审核人确认去向后才可在本模块建单。</p>
 <div class="fx-actions">${clickFx('page:map','返回风险地图','fx-btn primary')}${clickFx('help','演示说明','fx-btn')}</div></div></section></div>`
}
let overlay,story='',scroll05=0;
function renderFx(keep=true){
 const list=filtered(),r=list.find(r=>r.id===selected)||list[0];
 if(r)selected=r.id;
 const yy=keep?el('.fx-table-wrap')?.scrollTop||0:0,sy=el('.fx-side')?.scrollTop||0;
 let board=page05==='rules'?rulesFx():kpisFx()+(page05==='map'&&r?`<div class="fx-main">${mapFx(r,list)}${radarFx(r)}${summaryFx(r)}</div>`:'')+listFx(list,page05==='archive');
 const v=host.querySelector('.fx-shell')||document.createElement('div');v.className='fx-shell';
 v.innerHTML=sidebarFx()+`<div class="fx-stage ${page05==='map'&&r?'map':'simple'}">${board}</div>`;
 if(!v.isConnected)host.appendChild(v);
 if(el('.fx-table-wrap'))el('.fx-table-wrap').scrollTop=yy;
 el('.fx-side').scrollTop=sy;
 try{history.replaceState({layer:'risk',focusFX:selected},'','#risk')}catch{}
}


const basePair=r=>`<div class="fx-bar"><div><b>${r.title}</b><span>${esc(tunnels[r.site])}　${pos(r)}　${esc(r.task||'区域台账')}</span></div>${phaseTag(r)}</div>`;
function pop(mode,title,content,buttons='',wide=false){
 story=mode;overlay.className='fx-dialog'+(wide?' wide':'');
 overlay.innerHTML=`<div class="fx-mhead"><h2>${iconFx('shield')}${esc(title)}</h2>${clickFx('close',iconFx('close'),'fx-x','aria-label="关闭窗口"')}</div>
 <div class="fx-modal-body">${content}</div>${buttons?'<div class="fx-bottom">'+buttons+'</div>':''}`;
 overlay.setAttribute('aria-label',title);
 if(!overlay.open)overlay.showModal();
 el('.fx-modal-body').scrollTop=0;el('.fx-x')?.focus({preventScroll:true})
}
function backFx(r){return clickFx('detail','返回依据','fx-btn')}
function logFx(r){
 const steps=[{at:r.at,title:'关联原始记录',desc:sourceOf(r)}];
 if(r.phase===1)steps.push({at:r.at,title:'申请补证',desc:r.lack});
 if(r.phase===2)steps.push({at:r.at,title:'已提交审核',desc:'待责任人确认去向'});
 if(r.phase===3)steps.push({at:r.at,title:'原台账已复核',desc:r.fact});
 if(r.st.order?.origin==='01 综合态势')steps.push({at:r.at,title:'关联已有工单',desc:r.st.order.id+' · '+r.st.order.person});
 steps.push(...r.st.log);
 return `<div class="fx-log">${steps.slice().reverse().map(x=>`<div><small>${esc(x.at)}</small><b>${esc(x.title)}</b><p>${esc(x.desc)}</p></div>`).join('')}</div>`
}
function inputsFx(r){
 const entry=(k,v)=>`<div class="fx-eitem"><span>${esc(k)}</span><b>${esc(v)}</b></div>`;
 let body=entry('来源',r.task?r.task+' · '+sourceOf(r):sourceOf(r));
 if(r.n===1)body+=entry('检测样例','JC-001 · 端侧候选 91.6%（识别置信度）');
 if(r.det)body+=entry('04 智能检测',[r.det.run,r.det.status,r.det.conclusion,r.det.reviewer,r.det.note].filter(Boolean).join(' · '));
 if(r.ev>=0)body+=entry('区域事件',events[r.ev].name+' · '+states[events[r.ev].stage]);
 if(r.context.length)body+=r.context.map(v=>`<div class="fx-eitem"><span>${esc(v.subtype)}</span>${clickFx('source:'+v.id,esc(v.id)+'　'+esc(v.time.slice(11))+' '+iconFx('fxArrow'),'fx-link')}</div>`).join('');
 return `<div class="fx-evid">${body}</div>`
}
function proofFx(r){
 const citations=(r.st.krefs||[]).map((c,i)=>clickFx('kcite:'+i,esc(c.id)+' · '+esc(c.version)+'　'+esc(c.section)+' '+iconFx('fxArrow'),'fx-link')).join('');
 const links=citations+(r.st.teamNotes||[]).map((x,i)=>clickFx('teamNote:'+i,esc(x.run)+' · '+esc(x.version)+' 审核清单 '+iconFx('fxArrow'),'fx-link')).join('');
 if(!proofOf(r).length)return links;
 return links+`<div class="fx-proof">${proofOf(r).map((v,i)=>`<div>${clickFx('proof:'+i,esc(v.name)+' '+iconFx('dcEye'),'fx-link')}<span>${esc(v.note)} · ${esc(v.by)}</span></div>`).join('')}</div>`
}
function detailFx(r){
 const st=r.st,o=orderOf(r),[cmd,t]=nextAction(r);
 const reviewHead=clickFx('trend',iconFx('dcChart')+' 历史对比','fx-link');
 const wall=r.n===1;
 const truth=wall?`<div class="fx-compare">
 <div class="fx-now">${miniPhoto(r,true)||'<div class="fx-noimg">本轮尚无影像</div>'}<p>本次巡检　${esc(sourceOf(r))}</p></div>
 <div class="fx-then"><div><b>上次巡检</b>${chip('演练档案','#a1bddb')}</div>
 <p>上次影像角度不同，缺少尺度参照。</p><small>LS-112 · 定性参考　${clickFx('know09:AL-018','查看 AL-018','fx-link')}</small>
 <div class="fx-nocompare">暂不能判断宽度变化</div>${lookup('VID-2026-0001')?clickFx('clip','查看本次连续帧 '+iconFx('fxArrow'),'fx-link'):''}</div></div>`:
 r.n===3?`<div class="fx-compare"><div class="fx-now">${miniPhoto(r,true)}<p>机柜仪表 · 演练图</p></div><div class="fx-then"><b>同表复读</b><p>${esc(r.fact)}</p><small>对比温度、电压和电流记录</small>${reviewHead}</div></div>`:
 `<div class="fx-evidence-text"><b>${esc(r.title)}</b><p>${esc(r.fact)}</p>${reviewHead}</div>`;
 const decision=`<div class="fx-block">${headFx('fxCheck','研判结论',clickFx('axes','六维评分依据 '+iconFx('fxArrow'),'fx-link'))}
 <div class="fx-inner">
 <div class="fx-reco"><div><small>建议优先级</small><b>${esc(priority(r))}</b></div><div><small>风险等级</small><b>${esc(level(r))}</b></div></div>
 <div class="fx-call"><b>已知事实</b><p>${esc(r.fact)}</p></div>
 <div class="fx-call warn"><b>${missing(r)?'缺少的依据':'核验状态'}</b><p>${esc(missing(r)||statusProof(r))}${proofOf(r).length&&!closed(r)?'。新材料已附入记录，需人工核验。':''}</p></div>
 <div class="fx-call mint"><b>建议动作</b><p>${esc(adviceOf(r))}</p></div>
 ${caption('匹配规则',ruleBook[rule(r)][0]+' · '+ruleBook[rule(r)][1])}
 ${caption('审核人',sign(r))}
 ${st.decision?caption('审核去向',st.decision):''}
 ${o?`<div class="fx-pair"><span>关联工单</span>${clickFx('order',esc(o.id)+'　'+(o.flow||states[o.stage])+' ›','fx-link')}</div>`:caption('工单查重',r.phase===3?'原台账已归档':'未发现同事件未结单')}
 </div></div>`;
 const side=`<div class="fx-stack">
 <div class="fx-block">${headFx(wall?'dcImage':'dcChart',wall?'同点位影像核对':'点位证据',reviewHead)}${truth}</div>
 <div class="fx-block">${headFx('dcShare','关联证据',`<small>同任务 · 同位 ±15 分钟</small>`)}<div class="fx-inner">${inputsFx(r)}${proofFx(r)}</div></div>
 </div>`;
 const audit=`<details class="fx-history"><summary>研判记录　V${vnum(r)}　·　查看操作时间与责任人</summary>${logFx(r)}</details>`;
 activeRunT='';const buttons=clickFx('work08','08 工单闭环','fx-btn')+clickFx('know09','09 知识中心','fx-btn')+(r.n===5||r.n===6?clickFx('command07','07 联动指挥','fx-btn'):'')+clickFx('team06',iconFx('nodes')+' 智能体协同','fx-btn')+(r.record?.src?clickFx('original','回看原图','fx-btn'):'')+(!reviewed(r)&&phaseOf(r)!==1?clickFx('request','申请补证','fx-btn'):'')+(cmd!=='supply'&&!closed(r)&&r.phase!==3?clickFx('supply','补充证据','fx-btn'):'')+(cmd!=='pack'?clickFx('pack',iconFx('bot')+' 整理复核材料','fx-btn'):'')+clickFx(cmd,t,'fx-btn primary');
 pop('detail',r.id+'　研判依据',basePair(r)+`<div class="fx-details">${side}<div class="fx-stack">${decision}${audit}</div></div>`,buttons,true)
}
function axesFx(r){
 const audit=r.st.reassess,ss=audit?.initial||r.points;
 const d=axes.map((a,i)=>`<div class="fx-axis-line"><b>${a}</b><span class="fx-steps">${ss[i]===null?'未评估':Array.from({length:5},(_,j)=>`<i class="${j<ss[i]?'on':''}"></i>`).join('')+' <strong>'+ss[i]+'</strong>'}</span><p>${ss[i]===null?'':'<b>'+scales[i][ss[i]-1]+'</b>　'}${esc(explanation(r,i))}</p></div>`).join('');
 pop('axes',r.id+'　六维评分依据',basePair(r)+`<div class="fx-booklet"><small>初判 · 演练标度 1–5　从低到高　·　规则 V1.0</small>${d}</div>`+
 (audit?`<div class="fx-booklet"><b>复检 · ${esc(audit.by)}　${esc(audit.at)}</b><p>${esc(audit.reason)}</p>${axes.map((a,i)=>caption(a,audit.points[i]===null?'未评估':audit.points[i]+' · '+scales[i][audit.points[i]-1])).join('')}</div>`:'')+hint('各轴为演练人员按记录预设的判断，不汇总为风险分。缺证项保留空档，复检结果另行记录。')+
 `<p class="fx-small">来源　${esc(sourceOf(r))}　·　${r.at}</p>`,backFx(r)+clickFx('trend','历史对比','fx-btn primary'))
}
function viewSource(r,id,raw=false){
 const v=lookup(id);
 if(!v)return note('该记录当前不可用。');
 logCall(v,1);
 const body=v.src&&v.kind==='image'?`<div class="fx-actual ${raw?'':'marked'}"><img src="${v.src}" alt="${esc(v.file)}">${!raw&&id===example?'<span></span>':''}</div>`:
 v.kind==='video'?`<video class="fx-video" controls autoplay muted playsinline src="${v.src}#t=8.33"></video>`:
 `<div class="fx-booklet">${Object.entries(v.payload||{}).map(([k,val])=>caption(esc(k),typeof val==='object'?JSON.stringify(val):val)).join('')}</div>`;
 pop('source',v.id+'　'+(v.kind==='video'?'本轮巡检视频':v.kind==='image'?raw?'原始影像':'候选区域':v.subtype),basePair(r)+body+
 `<p class="fx-small">${esc(v.time)}　·　${esc(v.device)}　·　${esc(v.file)}</p>`+(v.kind==='video'?hint('本次视频覆盖右洞 102–126 m，跳转至约 112 m 处。只能核对同轮上下文。'):''),
 backFx(r)+(v.id===example?clickFx(raw?'mark':'original',raw?'显示端侧标注':'隐藏标注','fx-btn'):'')+clickFx('download:'+v.id,'下载原件','fx-btn primary'),true)
}

function readingsFx(r){
 const name=['温度 (℃)','电压 (V)','电流 (A)'][metric],unit=['℃','V','A'][metric];
 const points=Array.from({length:7},(_,i)=>{
  const day=dayBefore(6-i);
  const v=records.find(v=>v.subtype==='仪表原始读数'&&v.site===tunnels[r.site]&&v.tube===r.tube&&v.meter===r.m&&v.time.startsWith(day)&&v.payload&&Object.hasOwn(v.payload,name)&&(i===6?v.task===r.task:v.task.endsWith('-HJ')));
  return {val:v?.payload?.[name]??null,v,day}
 });
 const values=points.filter(a=>a.val!==null).map(q=>q.val),max=Math.max(...values),min=Math.min(...values),rng=max-min||1;
 const xx=i=>64+i*94,yy=v=>146-93*(v-min)/rng;
 const graph=points.map(({val,day},i)=>{
  const x=xx(i),y=yy(val),prev=points[i-1]?.val;
  return `<g role="button" tabindex="0" class="fx-point" data-fx="pt:${i}" aria-label="${day} ${val??'缺测'}"><rect x="${x-42}" width="84" height="192" fill="${clockIndex===i?'#19455e':'transparent'}"/><text x="${x}" y="181" text-anchor="middle" font-size="13" fill="#a9cbe3">${day.slice(5)}</text>
   ${val!==null?`${prev!=null?`<path d="M${xx(i-1)} ${yy(prev)}L${x} ${y}" stroke="#56ead8" stroke-width="3"/>`:''}
   <circle cx="${x}" cy="${y}" r="5" stroke="#6dfde1" fill="#135467" stroke-width="2.4"/><text x="${x}" y="${y-15}" fill="#e0f4ff" font-size="15" text-anchor="middle">${val}</text>`:`<text x="${x}" y="96" font-size="14" fill="#a0bed6" text-anchor="middle">缺测</text>`}</g>`
 }).join('');
 const ind=clockIndex<0?6:clockIndex,v=points[ind].v;
 return `<div class="fx-actions">${['温度','电压','电流'].map((t,i)=>clickFx('metric:'+i,t,'fx-btn'+(metric===i?' primary':''))).join('')}<small>近 7 天 · 同点位 · ${unit}</small></div>
 <div class="fx-trend"><svg class="fx-drawing" role="group" viewBox="0 0 696 198" aria-label="仪表读数趋势，点击节点查看对应数据">${[52,99,146].map(y=>`<path d="M24 ${y}H675" stroke="#497293" stroke-width="1" stroke-dasharray="5 6"/>`).join('')}${graph}</svg></div>
 <div class="fx-bar"><b>${points[ind].day}　${v?points[ind].val+' '+unit:'无读数'}</b>${v?clickFx('source:'+v.id,esc(v.id)+'　查看读数 ›','fx-link'):''}</div>${hint('仅连接有记录的相邻日期。读数取自 03 的演练回执，采集时刻及工况可能不同。')}`;
}
function trendFx(r){
 let body='';
 if(r.n===1){
  body=`<div class="fx-block"><div class="fx-quality">
  <b>可比条件</b><b>上次巡检</b><b>本次巡检</b>
  <span>点位</span><span>右洞 112 m</span><span>右洞 112 m</span>
  <span>影像来源</span><span>GD-018 归档照</span><span>${esc(sourceOf(r))}</span>
  <span>拍摄角度</span><span>斜向记录</span><span class="warn">与上次不一致</span>
  <span>尺度参照</span><span>未记录</span><span class="warn">未见标尺</span>
  <span>裂缝宽度</span><span>无法量化</span><span>无法量化</span></div></div>
  <div class="fx-call warn"><b>暂不能判断宽度变化</b><p>没有可换算的两次测量值。保留候选标注，申请同点位、同角度、带标尺的复拍材料。</p></div>
  ${hint('LS-112 为上轮文字摘要，历史照片见 GD-018 归档材料。两次巡检影像不具备量化对比条件。')}${proofFx(r)}`
 }else if(r.n===3)body=readingsFx(r);
 else body=`<div class="fx-block">${headFx('dcClock','同位事件时间轴')}<div class="fx-inner">${logFx(r)}${inputsFx(r)}</div></div>${hint('当前没有同点、同单位的连续量测序列，仅展示可追溯的事件和工单记录。')}`;
 pop('trend',r.id+'　历史对比',basePair(r)+body,backFx(r)+(r.n===1&&!closed(r)?clickFx('supply','补充证据','fx-btn primary'):clickFx('pack','整理复核材料','fx-btn primary')))
}


const labelFx=(k,t,v='',ph='')=>`<label>${t}<input name="${k}" value="${esc(v)}" maxlength="36" required placeholder="${esc(ph||'填写姓名或工号')}"></label>`;
const areaFx=(t,v='')=>`<label>${t}<textarea name="desc" maxlength="420" required rows="3" placeholder="填写依据和核查要求">${esc(v)}</textarea></label>`;
const selectFx=(k,t,options)=>`<label>${t}<select name="${k}">${optionFx(options.map(a=>[a,a]),options[0])}</select></label>`;
function refreshAxesForm(){
 return `<details class="fx-history"><summary>录入复检六维评价（可选）</summary><small>仅选有复检依据的维度。未选的维度不计分，验收意见中请写明理由。</small><div class="fx-rate">${axes.map((a,i)=>`<label>${a}<select name="score${i}">${optionFx([['','未评估'],...scales[i].map((t,j)=>[j+1,(j+1)+' · '+t])],'')}</select></label>`).join('')}</div></details>`
}
function formFx(r,k){
 const o=orderOf(r),st=r.st;
 if(k==='create'&&o)return orderFx(r);
 const route=r.n<5||missing(r)?['现场复核','退回补证']:['归档','现场复核','退回补证'];
 const needsImage=r.n===4&&!proofOf(r).some(p=>p.fileId);
 const bind=o?'将补充至 '+o.id+'，受理人和进度保持不变。':'材料关联至 '+r.id+'，不自动更改等级。';
 const data={
  request:['申请补证','确认申请',labelFx('by','申请人')+areaFx('需要补充的材料',missing(r)||r.advice),'保存后进入待补证清单，保留已有研判意见。'],
  supply:['补充证据','保存证据',labelFx('by','提交人')+`<label>现场照片（${needsImage?'本次须补复检原图':'可选'}，最大 12 MB）<input type="file" name="image" ${needsImage?'required':''} accept="image/jpeg,image/png,image/webp"></label>`+areaFx('材料说明或复检记录'),bind],
  submit:['提交审核','确认提交',labelFx('by','提交人')+areaFx('处置建议与核查要求',r.advice),'提交后等待责任人确认。证据不全时可以申请现场复核，风险等级保留待确认。'],
  approve:['确认审核去向','保存审核',labelFx('by','审核人')+selectFx('route','处理去向',route)+selectFx('level','风险等级（演练）',missing(r)||r.n===1?['待确认']:['待确认','关注','观察'])+areaFx('审核意见',st.submit||r.advice),'退回补证时，请在审核意见中写清需要补充的材料。审核通过后由责任人确认建单。'],
  create:['创建复核工单','确认建单',caption('关联证据',sourceOf(r)+' · 补充 '+proofOf(r).length+' 项')+caption('审核人',sign(r))+labelFx('by','受理班组',team[r.cat])+areaFx('现场核查要求',(st.review||st.submit||r.advice).slice(0,420))+(st.teamNotes?.length?caption('随单清单',st.teamNotes.map(t=>t.run+' '+t.version).join('、')):''),'已检查同一任务、事件与点位的在办记录。仅生成本机演练单。'],
  return:['提交复检结果','提交复检',labelFx('by','复检人')+areaFx('现场复检结果、材料编号及测量条件'),'回填原工单并提交验收，等待复核人确认。'],
  finish:['复检验收','保存验收',caption('现场反馈',o?.feedback||'参见原工单处置记录')+labelFx('by','验收人')+selectFx('route','验收结果',['通过并归档','退回继续核查'])+selectFx('level','复检结论（演练）',['待确认','观察','关注','已排除'])+refreshAxesForm()+areaFx('验收意见与依据'),'通过后同时更新研判记录与工单。原始检测结论保留。']
 }[k];
 if(!data)return;
 const [title,submitName,body,helpText]=data;
 const form=`<form class="fx-form" id="fx-task" data-fxform="${k}">${body}<output class="fx-error" role="alert"></output></form>`;
 pop(k,title+'　'+r.id,basePair(r)+hint(helpText)+form,(['return','finish'].includes(k)?clickFx('order','返回工单','fx-btn'):backFx(r))+`<button type="submit" class="fx-btn primary" form="fx-task">${submitName}</button>`)
}
function orderFx(r){
 const o=orderOf(r);if(!o)return detailFx(r);
 const next=o.managed?'':r.n===4&&!proofOf(r).some(p=>p.fileId)?'<small>补齐复检原图后可验收</small>':o.stage===1?clickFx('return','提交复检结果','fx-btn primary'):o.stage===2?clickFx('finish','复检验收','fx-btn primary'):'';
 const flow=['已建单','班组受理','待复核','已闭环'].map((x,i)=>`<span class="${i<=o.stage?'on':''}">${x}</span>`).join('');
 pop('order',o.id+'　复核工单',basePair(r)+`<div class="fx-flow">${flow}</div><div class="fx-booklet">
 ${caption('关联研判',r.id+'　·　'+o.origin)}${caption('原受理班组',o.person)}${caption('办理进度',o.flow||states[o.stage])}
 ${caption('核查要求',o.requirement)}${caption('原始证据',sourceOf(r))}${caption('补充材料',proofOf(r).length+' 项')}
 ${o.feedback?caption('复检结果',o.feedback):''}${o.final?caption('验收意见',o.final):''}${proofFx(r)}</div>
 ${closed(r)?hint('复检结果已归档。研判记录保留本次验收意见。'):hint('此事件已有在办工单。补充材料将直接附入原单，受理班组和进度保持不变。')}
 ${logFx(r)}`,backFx(r)+clickFx('work08','进入 08 工单闭环','fx-btn primary')+(closed(r)?clickFx('pack','复核材料','fx-btn primary'):clickFx('supply','补充证据','fx-btn')+next))
}
function packageFx(r){
 const o=orderOf(r);
 return {
  研判编号:r.id,研判版本:'V'+vnum(r),处置规则:'V1.0 · '+ruleBook[rule(r)].slice(0,2).join(' '),生成时间:beijing(),
  来源任务:r.task||'区域台账',事件定位:incidentKey(r),来源检测:subId(r)||'—',原始证据:sourceOf(r),本次记录:r.context.map(meta),智能检测复核:r.det||null,
  已知事实:r.fact,缺少依据:missing(r)||'未列缺项',风险等级:level(r),建议优先级:priority(r),复核要求:adviceOf(r),
  可比性:r.n===1?'LS-112 为演练文字记录，拍摄角度不同且缺少标尺。不能量化宽度变化。':'请核实同点、同源、同单位及采集条件。',
  研判状态:phases[phaseOf(r)],审核人:sign(r),审核去向:r.st.decision||'—',审核意见:r.st.review||'—',关联工单:o||null,
  六维演练依据:axes.map((a,i)=>({维度:a,刻度:r.points[i]??'未评估',原因:explanation(r,i)})),
  知识引用:r.st.krefs||[],协同清单:r.st.teamNotes||[],复检六维评价:r.st.reassess||null,补充材料索引:proofOf(r).map(({name,by,note,at})=>({name,by,note,at})),操作记录:r.st.log,
  说明:'离线演练，规则整理，导出仅含材料索引与记录。未调用外部模型或发送真实工单。'}
}
function packFx(r){
 const pkg=packageFx(r);
 const data=Object.entries(pkg).filter(([k,v])=>typeof v==='string'&&k!=='说明').map(([k,v])=>caption(k,v)).join('');
 pop('pack','复核材料　'+r.id,basePair(r)+hint('本地助手根据当前证据与演练规则整理草稿，请逐项核对。导出含六维依据、材料索引和操作记录。')+
 `<div class="fx-booklet">${data}${caption('关联工单',orderOf(r)?.id||'未建单')}${proofFx(r)}</div>`,backFx(r)+clickFx('team06',iconFx('nodes')+' 智能体协同','fx-btn')+clickFx('json',iconFx('ixdown')+' 导出材料','fx-btn primary')+(phaseOf(r)===0&&!orderOf(r)?clickFx('submit','提交审核','fx-btn'):''))
}
function csvFx(){
 const vals=[['研判编号','任务编号','点位','发现时间','分类','事件类型','证据状态','缺少依据','建议优先级','风险等级','状态','审核人','工单','工单进度','处置要求','规则','六维版本',...axes],...filtered().map(r=>[r.id,r.task,heading(r),r.at,types[r.cat],r.title,statusProof(r),missing(r),priority(r),level(r),phases[phaseOf(r)],sign(r),orderOf(r)?.id||'',orderOf(r)?(orderOf(r).flow||states[orderOf(r).stage]):'',adviceOf(r),ruleBook[rule(r)][0],r.st.reassess?'复检':'初判',...(r.st.reassess?.points||r.points).map(v=>v??'未评估')])];
 const safe=s=>'"'+String(s).replace(/^\s*[=+\-@]/,m=>"'"+m).replaceAll('"','""')+'"';
 download('风险研判清单_'+today+'.csv','\uFEFF'+vals.map(a=>a.map(safe).join(',')).join('\r\n'),'text/csv')
}
function helpFx(){
 pop('help','05 风险研判 · 演示说明',`<div class="fx-copy compact">
 <h3>先讲复查理由</h3><p>选择右洞 112 m，点雷达图的“历史复发性”。缺少可比材料，这一轴留空。打开“查看依据”，历史照片见 AL-018，本次原图可以放大核对。</p>
 <h3>再展示两种历史对比</h3><p>在 FX-001 查看拍摄条件，在 FX-003 切换同一表头的温度、电压、电流。点击曲线节点可核查对应读数。地图颜色对应上方四种状态，色带表示事件数。</p>
 <h3>最后确认处置去向</h3><p>提交审核后，由责任人确认现场复核或退回补证。通过后才可创建复核工单。FX-004 已有关联工单，新增材料直接附入原单。</p>
 <h3>演练范围</h3><p>内置 11 条研判案例，关联 01 台账、03 回执与 04 检测记录。六维刻度、研判规则和未接入的材料均为演示。附件保留在当前浏览器，导出文件仅含索引，请另存原件。</p>
 <p>当前状态　${saved?'按本次 XL-001 演练保存在本机':'仅本页保留'}。更换文件、浏览器、演练轮次或日期可能导致记录不可见。</p>
 </div>`,clickFx('case:FX-001','112 米案例','fx-btn primary')+clickFx('case:FX-003','同表趋势','fx-btn')+clickFx('case:FX-004','已有工单','fx-btn'))
}


// 演练附件与研判索引分开保存。
const cacheFx=ST.__fxFiles??=new Map();
async function file05(id,v){
 if(v)cacheFx.set(id,v);else if(cacheFx.has(id))return cacheFx.get(id);
 return new Promise((ok,no)=>{
  const req=indexedDB.open('xl-risks-proof',1);
  req.onupgradeneeded=()=>req.result.createObjectStore('file');
  req.onerror=()=>no(req.error);
  req.onsuccess=()=>{
   const con=req.result,tx=con.transaction('file',v?'readwrite':'readonly'),table=tx.objectStore('file');
   const job=v?table.put(v,id):table.get(id);
   tx.oncomplete=()=>{con.close();ok(job.result)};
   tx.onabort=()=>{con.close();no(tx.error)}
  }
 })
}
let fileUrl='';
function release05(){if(fileUrl){URL.revokeObjectURL(fileUrl);fileUrl=''}}
async function openProof(r,i){
 const p=proofOf(r)[i];let img='';
 if(p.fileId){
  const v=await file05(p.fileId).catch(()=>null);
  if(lifeFx.signal.aborted)return;
  if(v){release05();fileUrl=URL.createObjectURL(v);img=`<img class="fx-upload" alt="补充证据" src="${fileUrl}">`}
  else img=hint('此浏览器未找到附件，请核对原件。')
 }
 pop('proof','补充材料　'+r.id,basePair(r)+img+`<div class="fx-booklet">${caption('文件',p.name)}${caption('提交人',p.by)}${caption('时间',p.at)}${caption('说明',p.note)}</div>`,backFx(r)+(img&&fileUrl?clickFx('saveProof:'+i,'下载附件','fx-btn primary'):''))
}
function updateOrder(r){
 const o=orderOf(r),e=events[r.ev];
 if(o&&e){
  if(e.stage!==o.stage){e.stage=o.stage;e.logs.push('研判 · '+shortTime(Date.now())+'　'+states[o.stage])}
  window.inspection.remember()
 }
}
function actionLog(r,title,desc){
 r.st.log.push({title,desc,at:beijing()});
 updateOrder(r);persist();
 if(f.phase!==-1&&f.phase!==phaseOf(r))f.phase=-1;
 renderFx(true)
}
async function saveFx(form){
 const k=form.dataset.fxform,fd=new FormData(form);
 if(k==='search'){f.q=String(fd.get('search')||'').trim();renderFx(false);return}
 const r=current(),st=r.st,o=orderOf(r),d=Object.fromEntries(fd),who=d.by.trim(),what=d.desc.trim();
 if(!who||!what)throw Error('请完整填写责任人和说明。');
 const desc=who+' · '+what;
 if(k==='request'){
  if(reviewed(r)||phaseOf(r)===1)return detailFx(r);
  st.phase=1;st.request=what;
  actionLog(r,'申请补证',desc);return detailFx(r)
 }
 if(k==='supply'){
  if(closed(r)||r.phase===3)return detailFx(r);
  const file=fd.get('image');let fileId='',name='现场记录 '+z(proofOf(r).length+1);
  if(r.n===4&&!proofOf(r).some(p=>p.fileId)&&!file?.size)throw Error('请附上本次复检原图。');
  if(file?.size){
   if(file.size>12*1024*1024||!['image/png','image/jpeg','image/webp'].includes(file.type))throw Error('请选择 12 MB 以内的 PNG、JPEG 或 WebP 照片。');
   const b=await createImageBitmap(file).catch(()=>null);if(!b)throw Error('无法读取这张照片，请更换文件。');b.close();
   name=file.name;fileId=key05+r.id+'-'+Date.now();
   await file05(fileId,file).catch(()=>{saved=false;note('照片仅保留在当前页面，请保留原件。')});
  }
  if(lifeFx.signal.aborted)return;
  st.proof.push({name,by:who,note:what,fileId,at:beijing()});
  if(phaseOf(r)===1)st.phase=0;
  actionLog(r,o?'材料附入 '+o.id:'补充证据',name+' · '+desc);
  return o?orderFx(r):detailFx(r)
 }
 if(k==='submit'){
  if(phaseOf(r)!==0||o)return detailFx(r);
  st.phase=2;st.submit=what;actionLog(r,'提交审核',desc);return detailFx(r)
 }
 if(k==='approve'){
  if(phaseOf(r)!==2||o)return detailFx(r);
  st.name=who;st.review=what;st.decision=d.route;st.level=d.level;
  if(d.route==='退回补证'){st.phase=1;st.request=what}
  else st.phase=3;
  actionLog(r,'审核 · '+d.route,desc);return detailFx(r)
 }
 if(k==='create'){
  if(o)return orderFx(r);
  if(!reviewed(r)||st.decision!=='现场复核')throw Error('请先由责任人完成现场复核去向的审核。');
  st.order={notes:(st.teamNotes||[]).map(t=>t.run),id:'GD-'+tail(r.id),person:who,at:beijing(),stage:1,origin:'05 风险研判',requirement:what};
  actionLog(r,'创建复核工单 '+st.order.id,desc);return orderFx(r)
 }
 if(k==='return'&&o?.stage===1){
  o.feedback=desc;o.stage=2;actionLog(r,'提交复检结果',desc);return orderFx(r)
 }
 if(k==='finish'&&o?.stage===2){
  o.final=desc;
  if(d.route==='通过并归档'){
   const points=axes.map((a,i)=>Number(d['score'+i])||null);
   if(points.some(Boolean)){
    st.reassess={points,initial:r.points.slice(),by:who,reason:what,at:beijing()};compareMode='both'
   }
   o.stage=3;st.phase=3;st.level=d.level;st.name=who;st.decision='归档'
  }
  else{o.stage=1;st.phase=1;st.request=what}
  actionLog(r,'复检验收 · '+d.route,desc);return orderFx(r)
 }
}
function close05(){if(overlay.open)overlay.close();overlay.innerHTML='';story='';release05()}
function reset05(){close05();page05='map';f=filters0();selected=rows[0].id;axis=2;renderFx(false)}
function select05(id,reveal=false){
 if(!rows.some(q=>q.id===id))return;
 selected=id;axis=2;renderFx();
 if(reveal){
  const table=el('.fx-table-wrap'),line=el('tr.chosen');
  if(table&&line){const y=line.getBoundingClientRect().top-table.getBoundingClientRect().top;if(y<42||y+line.offsetHeight>table.clientHeight)table.scrollTop+=y-44}
 }
}
async function doFx(cmd){
 const [k,v]=cmd.split(':');
 if(k!=='case'&&k!=='select'&&v?.startsWith('FX-')&&v!==selected)select05(v);
 const r=current();
 switch(k){
 case 'close':close05();return;
 case 'page':page05=v;renderFx(false);return;
 case 'case':reset05();select05(v,true);if(v==='FX-003')return trendFx(current());if(v==='FX-004')return orderFx(current());return;
 case 'reset':f=filters0();selected=rows[0].id;axis=2;renderFx(false);return;
 case 'clearQuery':f.q='';renderFx(false);return;
 case 'cat':case 'phase':f[k]=f[k]===+v?-1:+v;f.seg=null;if(page05==='rules')page05='map';renderFx(false);return;
 case 'compare':compareMode=v;renderFx();return;
 case 'axis':axis=+v;renderFx();return;
 case 'axes':return axesFx(r);
 case 'seg':f.seg=f.seg?.i===+v?null:{site:r.site,i:+v};renderFx(false);return;
 case 'unseg':f.seg=null;renderFx(false);return;
 case 'onlysite':f.site=f.site===''?String(r.site):'';f.seg=null;renderFx(false);return;
 case 'cluster':{
  const group=v.split(',').map(n=>rows[+n-1]);
  pop('cluster',heading(group[0])+' · 同位事件',hint('同一位置的不同信号分别研判。点击事件查看各自来源。')+group.map(q=>clickFx('pick:'+q.id,`<b>${q.id}</b><span>${q.title}</span>${phaseTag(q)}${iconFx('fxArrow')}`,'fx-choice')).join(''));return
 }
 case 'pick':close05();select05(v,true);return detailFx(current());
 case 'select':select05(v,true);if(page05==='archive')return detailFx(current());return;
 case 'detail':return detailFx(r);
 case 'trend':metric=0;clockIndex=-1;return trendFx(r);
 case 'metric':metric=+v;return trendFx(r);
 case 'pt':clockIndex=+v;return trendFx(r);
 case 'source':return viewSource(r,v,true);
 case 'original':return viewSource(r,r.src,true);
 case 'mark':return viewSource(r,r.src);
 case 'clip':return viewSource(r,'VID-2026-0001');
 case 'download':{const rec=lookup(v);if(rec)download(rec.file,await read(rec));return}
 case 'order':return orderFx(r);
 case 'request':case 'supply':case 'submit':case 'approve':case 'return':case 'finish':return formFx(r,k);case 'create':return open('orders',true,r.id);
 case 'teamNote':{
 const x=r.st.teamNotes[+v];if(!x)return;activeRunT=x.run;
 return pop('teamNote',x.run+' · 已审核清单',basePair(r)+caption('审核人',x.who+' · '+x.time)+caption('引用',x.refs.join('、'))+'<p style="white-space:pre-wrap;overflow-wrap:anywhere">'+esc(x.text)+'</p>',backFx(r)+clickFx('team06','进入智能体协同','fx-btn primary'))}
 case 'proof':return openProof(r,+v);
 case 'saveProof':{const p=proofOf(r)[+v];const file=await file05(p.fileId);if(file)download(p.name,file);return}
 case 'work08':return open('orders',true,r.id);
 case 'know09':return open('knowledge',true,v||'');
 case 'kcite':{
  const x=r.st.krefs[+v];if(!x)return;
  return pop('kcite','引用快照　'+x.id+' · '+x.version,caption('条目',x.title)+caption('段落',x.section)+caption('原文',x.text)+caption('出处',x.source)+caption('引用记录',x.by+' · '+x.at),backFx(r)+clickFx('know09:'+x.id+'|'+x.version,'打开原版本','fx-btn primary'))}
 case 'command07':return open('command',true,r.id);
 case 'team06':return open('team',true,r.id+(activeRunT?'|'+activeRunT:''));
 case 'pack':return packFx(r);
 case 'json':return download(r.id+'_复核材料_V'+vnum(r)+'.json',JSON.stringify(packageFx(r),null,2));
 case 'csv':return csvFx();
 case 'help':return helpFx()
 }
}
let activeRunT='';function teamWorkspace(){
// 06 离线分析。只读元数据、结构化字段和已保存意见。返回值不持有输入记录或媒体对象。
function teamAnalyze({r, records, knowledge=[], allowDevice=true}){
 const n=Number(r.n),st=r.st||{},order=st.order,closed=order?.stage===3||r.phase===3||st.decision==='归档';
 const alarm=n===5||n===6,existing=order&&order.stage<3;
 const text=(value,len=330)=>String(value??'').replace(/data:[^,\s]*;base64,[A-Za-z0-9+/=]+/gi,'[原件见数据中心]').replace(/\s+/g,' ').trim().slice(0,len);
 const join=(a,sep=' · ')=>a.filter(Boolean).join(sep);
 const unique=a=>Array.from(new Set(a.filter(Boolean)));
 const location=`${r.siteName} · ${r.tube} ${r.m} m`;
 const refs=[], tasks=[];
 function ref(stage,id,title,kind,body){
  if(!id)return '';
  if(!refs.some(v=>v.id===id))refs.push({id,title:text(title,64),kind:text(kind,40),body:kind+'｜'+text(body,700),stage});
  return id
 }
 function task(lane,target,action,ids){
  tasks.push({lane,target:text(target,60),action:text(action,150),refIds:unique(ids)})
 }
 // 同轮关联按任务、隧道、洞别、里程、时间匹配。与本轮无关的记录只能经下方独立的历史逻辑进入。
 const all=records??[r.record,...(r.context||[])].filter(Boolean);
 const same=d=>d.site===r.siteName&&d.tube===r.tube&&d.meter===r.m;
 const stamp=s=>Date.parse(String(s||'').replace(' ','T')+'+08:00');
 const within=(s,t)=>Number.isFinite(stamp(s))&&Math.abs(stamp(s)-stamp(t))<=900000;
 const pool=all.filter(d=>r.task&&d.task===r.task&&same(d)&&within(d.time,r.at));
 const pick=id=>pool.find(x=>x.id===id);
 const primary=pick(r.src);
 const missingRaw=!!r.src&&!primary;
 const taskId=r.task||'QY-'+String(r.ev+1).padStart(2,'0');
 const label=r.task?'02 巡检任务':'01 区域台账';
 const caseSource=r.task?'巡检演练':'区域演练';
 const gap0=[],gap1=[],gap2=[];
 const base=ref(0,taskId,r.task?'任务与点位':'区域事件索引',label,join([location,r.at,r.task?'仅列关联点位':r.fact]));
 const evidence=(d,stage=0,kind='03 演练回执',summary='')=>{
  if(!d)return '';
  const p=d.payload||{};
  return ref(stage,d.id,d.subtype||d.file,kind,join([d.time,location,d.device,summary||p.记录||p.结果||d.file]))
 };
 const mainId=evidence(primary,0,primary?.kind==='image'?'03 演练影像':alarm?'03 模拟触发':'03 演练回执',alarm?join([primary?.payload?.信号来源,primary?.payload?.信号值]):'');
 const sourceId=mainId||base;
 const signalIds=[],trendIds=[],supplements=[];
 const origin=r.task?join([caseSource,alarm?primary?.payload?.信号来源:primary?.device]):'01 区域台账';
 let observation=missingRaw?'当前点位缺少本轮原件。':text(r.fact,160),limit='',finding='',reading='',history='',cycle=false;
 const stageTitle=['','提取结构线索','核对回路反馈','读取同表数据','关联维修记录','区分气体信号','核对烟雾回执'][n]||'读取区域台账';
 let mark='',prev='',meterId='',trend='',trendRef='',det=r.det;
 if(missingRaw)gap0.push('本轮未匹配到 '+r.src+'，请核对任务、时间和点位。');
 if(det&&mainId&&det.run){
  mark=ref(0,det.run,det.reviewer?'检测复核意见':'检测结果',det.reviewer?'04 人工复核':'04 本地检测',
   join([r.src,det.at,det.model,det.status,det.action,det.conclusion,det.note,det.reviewer]));
 }
 if(n===1){
  const eventRow=pool.find(x=>x.subtype==='结构异常信号');
  if(eventRow)evidence(eventRow);
  if(mainId&&!mark)mark=ref(0,'JC-001','疑似裂缝标注','04 预设检测样例',r.src+' 的端侧标注有 1 处候选区域。样例置信度 91.6% 仅用于说明识别结果。');
  prev=ref(1,'LS-112','上轮同位巡检摘要','05 历史演练档案',location+'。上次为斜向拍摄。历史照片见 GD-018，缺少可比的尺度依据。');
  if(!missingRaw){
   observation=r.discrepancy?'检测复核意见有变化，原候选需重新核对。':det?.reviewer?'已调阅原图索引和人工复核意见。':'原图标出 1 处线状暗纹，待核实成因。';
   if(det?.reviewer)reading=join([det.action,text(det.conclusion,56)]);
  }
  limit='上轮记录缺少同角度、带尺度的对照影像。';
  trend='宽度不可比';trendRef=prev;
  finding=r.discrepancy?'复核意见有冲突，暂停沿用初判。':'现有影像不能说明宽度变化。';
  if(r.discrepancy)gap1.push('请核对 04 的最新复核意见与候选标注。')
 }else if(n===3){
  const meter=pool.find(d=>d.subtype==='仪表原始读数');
  const T='温度 (℃)',value=meter?.payload?.[T];
  const unit=(d,k,u)=>Number.isFinite(d?.payload?.[k])?d.payload[k]+' '+u:'';
  const display=d=>join([unit(d,T,'℃'),unit(d,'电压 (V)','V'),unit(d,'电流 (A)','A')]);
  meterId=evidence(meter,0,'03 本轮仪表回执',display(meter));
  if(Number.isFinite(value)){
   reading=display(meter);observation='本轮仪表回执为 '+reading+'。';
   const series=all.filter(d=>same(d)&&d.subtype==='仪表原始读数'&&/^LS-.*-HJ$/.test(d.task)&&Number.isFinite(d.payload?.[T])&&d.time.slice(0,10)<meter.time.slice(0,10)&&stamp(meter.time)-stamp(d.time)<7*86400000)
    .sort((a,b)=>b.time.localeCompare(a.time));
   const prior=series[0];
   if(prior){
    prev=evidence(prior,1,'03 同表历史回执',display(prior));
    trendIds.push(prev);
    const delta=Number((value-prior.payload[T]).toFixed(1));
    trend=`${delta>0?'+':''}${delta.toFixed(1)} ℃`;trendRef=prev;
    history=`上次 ${prior.payload[T]} ℃，本次 ${value} ℃，相差 ${trend}。`
   }else gap1.push('无最近一周的同点位同单位历史读数。')
  }else gap0.push('缺少本次表头温度回执。');
  limit='工况未核对，读数差不能直接判定故障。';
  finding=history||limit
 }else if(alarm){
  const prefix=n===5?'GAS':'SMOKE',tag=n===5?'气体':'烟雾';
  const steps=['报警触发','扫描响应','信号解除','确认复位'];
  const chain=['START','SCAN','CLEAR','END'].map((k,i)=>{
   const d=pick('EVT-'+prefix+'-'+k);
   if(!d||d.subtype!==tag+steps[i]||d.payload?.动作!==steps[i]||
      !d.payload?.信号来源||d.payload.信号来源!==primary?.payload?.信号来源||
      !d.device||d.device!==primary?.device)return null;
   if(i)signalIds.push(evidence(d,0,'03 模拟回执',join([d.payload.信号来源,d.payload.动作])));
   return d
  });
  const missing=steps.filter((s,i)=>!chain[i]);
  cycle=!missing.length&&chain.every((d,i)=>!i||d.time>=chain[i-1].time);
  if(missing.length)gap0.push('缺少'+tag+missing.join('、')+'记录。');
  else if(!cycle)gap0.push('回执时序异常，请人工核验。');
  observation=chain[0]?(n===5?'ESP32 甲烷模拟输入触发。':'烟雾数字输入在演练中触发。'):'未匹配本轮'+tag+'触发信号。';
  if(n===5){
   const baseline=pool.find(d=>d.subtype==='四合一气体');
   const bg=baseline?.payload?.['甲烷 (%LEL)'];
   const val=text(chain[0]?.payload?.信号值,50);
   reading=join([val,Number.isFinite(bg)?'四合一基线 '+bg+' %LEL':'']);
   if(Number.isFinite(bg))evidence(baseline,0,'03 独立基线回执','甲烷 '+bg+' %LEL，属于独立基线记录。');
   limit='独立模拟输入与四合一基线分开记录，不能换算为现场暴露量。'
  }else{
   const smk=pool.find(d=>d.subtype==='烟雾数据');
   if(smk){
    evidence(smk,0,'03 模拟数字输入',join([smk.payload?.信号,smk.payload?.当前状态]));
    if(smk.payload?.数字输入!==1){cycle=false;gap0.push('数字输入与触发记录不一致。')}
   }
   reading=cycle?'四项回执齐全，原信号已复位。':`已找到 ${chain.filter(Boolean).length} 项回执，共需 4 项。`;
   limit='仅核对烟雾模拟信号。同里程的气体事件与热像留证另行处理。'
  }
  finding=cycle?'已确认复位，保留完整演练时间线。':'回执未核清，转人工复核。';
  trend=cycle?'已确认复位':'回执待核';trendRef=cycle?chain[3].id:sourceId
 }else if(n===2){
  finding='两次反馈指向同一区段，先查原工单。';limit='反馈次数不能直接认定故障次数。'
 }else if(n===4){
  finding='需对照维修范围及修复后复检材料。';limit='维修记录无法替代同位复检原图。'
 }else{
  finding='原台账已复核，保留历史结论。';limit='本条为区域历史案例，不作为本轮新警报。'
 }
 const rawFact=missingRaw||alarm?observation:r.fact;
 const fx=ref(1,r.id,r.title,'05 研判记录',join([location,rawFact,r.grade,r.priority,r.missing,st.name,st.review]));
 const rawRule=text(Array.isArray(r.rule)?r.rule.join(' · '):r.rule,108);
 const ruleId=rawRule?ref(1,rawRule.match(/^R\d+/)?.[0]||'RULE-'+r.id,'研判规则','05 演练规则',join([rawRule,r.adviceText])):'';
 if(order?.id)ref(1,order.id,'关联工单',order.origin||'05 本地工单',join([order.person,['待受理','处置中','待复核','已闭环'][order.stage],order.requirement,order.feedback,order.final]));
 for(const [i,p] of (st.proof||[]).entries()){
  supplements.push(ref(1,'BZ-'+r.id+'-'+(i+1),p.name||'补充材料','05 补证索引',join([p.at,p.by,p.note,'附件内容需人工核验。'])))
 }
 // 知识库只按显式适用案例检索，不把其他点位的文字当成本次测量。
 const hits=knowledge.filter(k=>k.id&&Array.isArray(k.cases)&&k.cases.includes(n));
 const plan=n===6&&allowDevice?hits.find(k=>k.id==='KB-006'&&k.kind==='应急预案'&&text(k.body)) : null;
 const hitIds=[];
 for(const k of hits){
  if(refs.some(x=>x.id===k.id))continue;
  hitIds.push(ref(1,k.id,k.title,k.kind||'知识条目',join([k.source||'本地知识库',k.kver,k.body])))
 }
 if(!closed){
  if(r.missing)gap1.push(text(r.missing,120));
  if(!hits.length)gap1.push('未匹配适用知识条目，需人工核对。');
  if(supplements.length)gap1.push('补充材料待人工核验。')
 }
 if(closed){
  finding=order?.final?'复检已回填，保留验收意见。':'原记录已审核归档。'
 }
 const ruleSet=[fx,ruleId,order?.id];
 const planOK=plan&&hitIds.includes(plan.id);
 const crew=order?.person||['隧道养护组','机电维护组','环境巡检组'][r.cat]||'值班人员';
 const kit=unique([sourceId,mark,prev,fx,...supplements]);
 const follow=existing?'沿用 '+order.id+'，':'';
 const riskIds=unique([...ruleSet,...hitIds]);
 if(closed){
  task('人员','档案复核岗','核对原结论和验收材料，保留档案，不再派单。',ruleSet)
 }else if(missingRaw||r.discrepancy||(alarm&&!cycle)){
  task('人员','复核负责人',follow+(r.discrepancy?'核对最新检测意见与原始标注，再确定复核去向。':'核对来源，补齐本轮原件或回执后重新研判。'),[...kit,...signalIds,order?.id]);
  gap2.push('证据待核验，仅保留人工复核任务。')
 }else if(n===1){
  task('人员',crew,follow+'核对右洞 112 米的暗纹位置、走向及其与接缝的关系。',[...kit,order?.id]);
  task('感知','现场复拍','同角度带标尺复拍，记录拍摄方向、时间、距离和尺寸。',[...kit,...hitIds]);
  task('人员','复核负责人','核对复拍原图与记录，注明无法比较的项目并签署意见。',riskIds)
 }else if(n===2||n===4){
  task('人员',crew,follow+(n===2?'比对两次照明反馈与维修记录，保留工单进度。':'核对维修范围、受理班组及已有复检材料。'),[...riskIds,sourceId]);
  task('感知',n===2?'回路复测':'同位复拍',n===2?'登记复测时间、回路编号和反馈状态。':'核对左洞 206 米的复检原图，补齐同位照片及拍摄时间。',[...riskIds,...supplements])
 }else if(n===3){
  task('人员',crew,follow+'核对表头标识、单位和机柜工况，与原始回执逐项比对。',[sourceId,meterId,mark,fx,order?.id]);
  task('感知','仪表复读','记录同表复读值、时间和单位，注明与历史工况的差异。',[sourceId,meterId,...trendIds,fx])
 }else if(n===5){
  task('人员',crew,follow+'分列四合一原始基线和独立模拟输入，核对触发及复位记录。',[sourceId,...signalIds,fx,order?.id,...refs.filter(q=>q.kind==='03 独立基线回执').map(q=>q.id)])
 }else if(n===6&&!allowDevice){
  task('人员',crew,follow+'单独核对烟雾模拟输入的触发、扫描响应、解除与复位记录。',[sourceId,...signalIds,fx,order?.id])
 }else if(n===6&&planOK){
  task('人员','演练负责人',follow+'审核演练预案与联动对象，确认现场道具和授权范围。',[...ruleSet,plan.id]);
  task('设备','模拟指示灯','仅在人工授权后演示指示灯状态变化，记录模拟回执。',[sourceId,...signalIds,fx,plan.id]);
  task('人员','现场复核岗','核对模拟回执和现场反馈，登记演练结果。',[...ruleSet,plan.id])
 }else{
  task('人员','复核负责人',follow+'核对事件来源和适用条件，补齐演练预案。',ruleSet);
  gap2.push('未匹配烟雾演练预案，不生成设备任务。')
 }
 if(existing)gap2.push('材料仅附入 '+order.id+'，不重复派单。');
 if(!closed&&n===6&&planOK&&cycle)gap2.push('设备演示须另经人工授权。');
 const dimensions=['结构安全','环境异常','机电设备','通行安全','人员安全','发展趋势'].map(name=>({name,value:'未评估',refId:fx}));
 const assess=(i,value,refId)=>{dimensions[i]={name:dimensions[i].name,value,refId:refId||fx}};
 if(!missingRaw){
  if(n===1)assess(0,r.discrepancy?'意见待核':'疑似裂缝',mark);
  if(n===2)assess(2,'回路异常',sourceId);
  if(n===3&&meterId)assess(2,'读数待核',meterId);
  if(n===4)assess(0,'渗水复查',sourceId);
  if(alarm)assess(1,n===5?'模拟甲烷':'模拟烟雾',sourceId);
  if(n===7||n===8)assess(0,n===7?'水迹已核':'确认施工缝',base);
  if(n===9)assess(2,'灯态已恢复',base);
  if(n===10||n===11)assess(3,'已清理',base);
  if(trend)assess(5,trend,trendRef)
 }
 const idsFor=i=>refs.filter(v=>v.stage===i).map(v=>v.id);
 const status=closed?'已归档':existing?'跟踪原单':missingRaw||r.discrepancy||alarm&&!cycle?'人工核验':text(r.priority||'待确认');
 const level=missingRaw||r.discrepancy||alarm&&!cycle?'待确认':text(r.grade||'待确认');
 const event={title:text(r.title),location,time:r.at||'',source:origin,observation,limit};
 const stages=[
  {summary:stageTitle,tool:alarm?'信号时序核验':'点位与原件匹配',inputs:[taskId,location,r.at].filter(Boolean),outputs:[observation,reading].filter(Boolean),refIds:idsFor(0),gap:gap0.join(' ')},
  {summary:status,tool:'知识检索与规则核对',inputs:[text(r.title),r.id,rawRule].filter(Boolean),outputs:[finding,join(['等级 '+level,'去向 '+status]),`匹配 ${hitIds.length} 条知识，${dimensions.filter(x=>x.value==='未评估').length} 个维度未评估。`],refIds:unique([sourceId,mark,meterId,...signalIds,...idsFor(1)]),gap:gap1.join(' ')},
  {summary:closed?'核验归档记录':existing?'补入在办工单':tasks.some(t=>t.lane==='设备')?'拟定模拟联动方案':'拟定核查清单',tool:'任务分解与工单查重',inputs:[status,existing?order.id:'',planOK?plan.id:''].filter(Boolean),outputs:tasks.map(t=>join([t.target,t.action])),refIds:unique(tasks.flatMap(t=>t.refIds)),gap:gap2.join(' ')}
 ];
 const draft=[
  `${location}　${r.title} [${r.id}]`,
  join([observation,reading],' ')+' ['+unique([sourceId,mark,meterId,...signalIds.slice(-1),...refs.filter(v=>v.kind==='03 独立基线回执').map(v=>v.id)]).join('、')+']',
  join(unique([finding,closed?'':limit]),' ')+' ['+unique([fx,prev,order?.id]).join('、')+']',
  ...tasks.map((t,i)=>`${i+1}. ${t.target}　${t.action} [${t.refIds.join('、')}]`),
  ...unique([...gap0,...gap1,...gap2]).map(msg=>'待核对　'+msg)
 ].filter(Boolean).join('\n');
 return {event,refs,stages,dimensions,tasks,draft}
}


// 06 使用当前轮次的实际台账。运行、引用和审批均保留独立快照。
const E=esc,I=icon,now=()=>beijing(),fmt=d=>d?.slice(5,16)||'—',pad06=n=>String(n).padStart(3,'0');
const goBtn=(key,t,cl='',more='')=>`<button type="button" class="t-btn ${cl}" data-ta="${E(key)}" ${more}>${t}</button>`;
const textBtn=(key,t,ic='',cl='')=>goBtn(key,(ic?I(ic):'')+E(t),'t-link '+cl);
const pill=(t,cl='')=>`<span class="t-badge ${cl}">${E(t)}</span>`;
const opts=(arr,sel)=>optionFx(arr,sel);
const roleList=[
 {name:'感知智能体',short:'感知',en:'PERCEPTION',ic:'tpEye',c:'#50e8d6',role:'读入多源记录，核对位置、采集时间与数据来源，形成标准化异常事件。',scope:'02 巡检回执、03 原始数据、04 检测及复核意见',tool:'读取原件与事件结构化',output:'标准化异常事件'},
 {name:'研判智能体',short:'研判',en:'ANALYSIS',ic:'tpMind',c:'#66b4ff',role:'关联风险记录与共享知识，核查规则依据，标出未评估项和缺少的材料。',scope:'标准化事件、05 风险记录、案例与规则索引',tool:'案例检索与规则核对',output:'风险依据与处置建议'},
 {name:'处置智能体',short:'处置',en:'RESPONSE',ic:'tpSend',c:'#bfa1ff',role:'依据研判结论和演练预案拟定复核清单、人员任务与模拟设备任务，记录授权及回执。',scope:'研判结果、预案索引、原工单及人工授权记录',tool:'任务编排与工单查重',output:'待审草稿与任务计划'}
];

const seeds=[
 ['KB-001','历史案例','侧墙暗纹与施工缝','仙人溪 2 号右洞 78 m 的演练记录曾将墙面裂纹复核为施工缝。与 112 m 属不同位置，仅提示核对接缝，不能替代同位历史影像。',[1,8]],
 ['KB-002','运维规范','结构复拍要素核对','演练作业卡。记录洞别、里程、角度与尺度参照，保留原图和接缝位置。缺少可比材料时不判断宽度变化。',[1,4,7,8]],
 ['KB-003','历史工单','照明回路与维修记录','演练工单 GD-002 有两次照明反馈，核对是否同一回路，已有在办单时由原班组继续记录。',[2]],
 ['KB-004','历史工单','边墙渗水原单核对','演练工单 GD-004 对应碴盐山左洞 206 m，检查维修后原图是否已随单补齐。',[4]],
 ['KB-005','运维规范','环境信号来源核验','本地演练说明。分别核查四合一基线、ESP32 模拟输入、烟雾数字输入和热像留证。每次触发独立核实响应、解除、复位。',[5,6]],
 ['KB-006','应急预案','烟雾信号联动演练','道具演练草案。仅限烟雾模拟记录齐全的离线演练。核对预案、对象与顺序，经人工单独授权后展示指示灯模拟回执，由人员核验。不能用于实际消防控制。',[6]],
 ['KB-007','运维规范','机电记录复读','演练作业卡。同表头、同单位核对仪表读数和灯态，记录采集时间及工况。',[2,3,9]],
 ['KB-008','历史案例','检修通道复核','区域演练档案。检修设备移走后保留现场确认记录，通行前后状态分别留档。',[10,11]]
].map(([id,kind,title,body,cases])=>({id,kind,title,body,cases,tags:[],version:1,origin:'内置演练资料'}));
const defaults=[
 {id:'p1',title:'病害复核材料',n:1,ic:'crack',cases:[1,4,7,8]},
 {id:'p2',title:'机电读数核查',n:3,ic:'dcMeter',cases:[2,3,9]},
 {id:'p3',title:'环境事件摘要',n:5,ic:'wave',cases:[5,6]},
 {id:'p4',title:'烟雾联动演练',n:6,ic:'alarm',cases:[6]},
 {id:'p5',title:'巡检报告草稿',n:1,ic:'tpFile',cases:rows.map(r=>r.n)}
].map(t=>({...t,base:t.id,version:1,pause:false,retry:1,hint:''}));
const mem=ST.__teamCache??={},storageKey='xunlian-06-v1-'+scope;
let kept=true,local;
try{local=mem[storageKey]??JSON.parse(localStorage.getItem(storageKey)||'null')}catch{kept=false}
const book=mem[storageKey]=local||{runs:[],custom:[],library:[],profile:roleList.map(t=>({enabled:true,version:1,role:t.role})),serial:0,active:''};
function saveT(){try{localStorage.setItem(storageKey,JSON.stringify(book));kept=true}catch{kept=false}}
const library=()=>[...book.library,...seeds,...library89()],plans=()=>[...defaults,...book.custom];
const planFor=q=>defaults.find(t=>t.n===q.n)||defaults.find(t=>t.cases.includes(q.n));
const enriched=q=>({...q,siteName:tunnels[q.site],grade:level(q),priority:priority(q),missing:missing(q),rule:ruleBook[rule(q)].slice(0,3).join(' · '),adviceText:adviceOf(q)});
let run=book.runs.find(v=>v.id===book.active),tab='desk',pane=1,kbKind='全部',busyT=false,notice='',disposed=false,dialogT,sourceIndex=0,searchK='',waiting=false;
const life=new AbortController(),on=(n,k,fn)=>n.addEventListener(k,fn,{signal:life.signal});
const byId=id=>rows.find(q=>q.id===id),rowT=()=>byId(run.fx),stageRefs=(r=run)=>r.refs.filter(v=>r.steps.some(step=>step.refIds.includes(v.id)));
const timeline=(t,body)=>run.log.unshift({at:now(),title:t,body:String(body||'')});
const statusT=(r=run)=>r.archived?'已入库':r.accepted?'已验收':r.signed?'待跟踪':r.block?'待补充':r.done===3?'待审核':r.done?'进行中':'未运行';
const stamp=q=>JSON.stringify([q.st.krefs?.map(x=>x.at),q.det?.run,q.det?.at,q.det?.conclusion,q.det?.reviewer,q.det?.action,q.st.level,q.st.name,q.st.order?.stage,q.st.order?.id,q.st.review,q.st.proof.map(v=>v.at),q.st.decision,!!q.record,q.discrepancy,missing(q),q.record?.uid,q.fact]);
const changed=()=>run.done>0&&run.stamp!==stamp(rowT());
const freshRefs=()=>stageRefs().filter(x=>!run.checked.includes(x.id));
function newRun(q,plan,mode='手动发起'){
 run={id:'LC-'+pad06(++book.serial),fx:q.id,title:q.title,task:q.task,at:now(),place:heading(q),plan:{...plan},done:0,steps:[],log:[],refs:[],checked:[],draft:'',versions:[],tasks:[],receipt:[],notes:[],stamp:stamp(q),block:'',exclude:[]};
 book.runs.unshift(run);book.active=run.id;pane=0;tab='desk';timeline(mode,plan.title+' · '+q.id);saveT()
}
const unmatched=focusFX&&!rows.some(v=>v.id===focusFX||v.src===focusFX||v.context.some(f=>f.id===focusFX));
const sampleAllowed=q=>!(q.src&&!q.record);
function stageRun(i){
 const q=rowT(),p=book.profile[i],name=roleList[i].name;
 if(i!==run.done||i>=3||run.signed)return false;
 run.block='';
 if(!p.enabled)run.block=name+'已停用。请在智能体管理中启用后重试。';
 else if(!sampleAllowed(q))run.block='本轮缺少对应原始记录。请先在巡检管理接收演练回执，再回到本步骤重试。';
 else if(i>0&&changed())run.block='上游记录发生变化，请从感知步骤重新读取。';
 if(run.block){timeline(name+' · 暂停',run.block);pane=i;saveT();return false}
 let data;
 for(let j=0;j<=run.plan.retry;j++){
  try{data=teamAnalyze({r:enriched(q),records,allowDevice:run.plan.base==='p4',knowledge:library().filter(x=>!run.exclude.includes(x.id))});if(!data?.stages?.[i])throw Error('数据处理未完成');break}
  catch(e){timeline(name+' · 运行失败',e.message);if(j===run.plan.retry){run.block=e.message;saveT();return false}}
 }
 const s=JSON.parse(JSON.stringify(data.stages[i]));
 if(run.plan.base==='p5'&&q.task){
  const t=taskList.find(x=>x.id===q.task),src=data.refs.find(x=>x.id===q.task);
  if(t&&src){
   src.body='02 巡检任务｜'+t.title+'　'+t.id+'　'+t.observed.length+'/'+t.rows.length+' 项\n'+t.observed.map(v=>v.pos+'　'+v.project+' · '+v.result).join('\n');
   if(!s.refIds.includes(q.task))s.refIds.push(q.task)
  }
 }
 s.at=now();s.version=p.version;s.scope=roleList[i].scope;s.role=p.role;
 if(!i){run.event=data.event;run.stamp=stamp(q)}
 if(i===1)run.dimensions=data.dimensions;
 if(i===2){
  run.tasks=data.tasks.filter(t=>t.lane!=='设备'||(run.plan.base==='p4'&&q.n===6));
  run.draft=data.draft;
  if(run.plan.base==='p5'){
   const t=taskList.find(x=>x.id===q.task);
   if(t)run.draft=[t.title+'　['+t.id+']　'+t.observed.length+'/'+t.rows.length+' 项',...t.observed.map(v=>v.pos+'　'+v.project+' · '+v.result+' ['+t.id+']'),'本次重点核查',data.draft].join('\n');
   else run.draft='区域事件复核摘要\n'+data.draft
  }
  const kc=run.refs.filter(x=>x.kver);if(kc.length)run.draft+='\n知识引用　'+kc.map(x=>x.id+' '+x.kver+' · '+x.title+' ['+x.ksrc+']').join('、');
  if(run.plan.hint)run.draft+='\n模板要求　'+run.plan.hint;
  if(run.notes.length)run.draft+='\n人工补充　'+run.notes.map(n=>n.text+' ['+n.id+']').join('。');
  run.versions.push({at:now(),text:run.draft,by:'处置智能体'})
 }
 const refIds=new Set(s.refIds);
 for(const k of data.refs.filter(v=>refIds.has(v.id))){
  if(!run.refs.some(v=>v.id===k.id)){const a=library().find(x=>x.id===k.id&&x.kver);run.refs.push({...k,...(a?{kver:a.kver,ksrc:a.source}:{})})}
  const file=lookup(k.id);if(file)logCall(file,2)
 }
 for(const k of run.notes.filter(n=>n.stage===i)){
  s.refIds.push(k.id);if(!run.refs.some(v=>v.id===k.id))run.refs.push({id:k.id,title:'人工补充记录',kind:'人工说明',stage:i,body:k.by+' · '+k.text})
 }
 if(i===2){
  for(const t of run.tasks)for(const id of t.refIds||[])if(!run.refs.some(a=>a.id===id)){const k=data.refs.find(x=>x.id===id);if(k){run.refs.push(k);s.refIds.push(id)}}
 }
 run.steps[i]=s;run.done=i+1;pane=i;timeline(name+' · '+s.tool,s.summary);saveT();return true
}
function rollBack(i,why,by='操作人'){
 if(run.signed)return;
 run.done=Math.min(i,run.done);run.steps=run.steps.slice(0,run.done);
 run.refs=stageRefs();run.checked=run.checked.filter(id=>run.refs.some(x=>x.id===id));
 run.draft='';run.tasks=[];run.block=why;pane=run.done;run.accepted=null;
 if(i<=1)run.dimensions=null;if(!i)run.event=null;
 timeline(by+' · 退回'+roleList[i].short,why);saveT()
}
function hydrate(){
 if(unmatched){run=null;return}
 const want=focusFX&&!unmatched?byId(selected):null;
 if(want)run=book.runs.find(x=>x.fx===want.id&&(!history.state?.lc||history.state.lc===x.id));
 if(want&&run&&!history.state?.lc&&changed())run=null;
 if(!run){
  const q=want||rows[0];newRun(q,planFor(q),'本轮案例载入');
  if(!unmatched)for(let j=0;j<3;j++)if(!stageRun(j))break;
 }else book.active=run.id;
 pane=run.done>=2?1:run.done;saveT()
}
const labelState=(i)=>busyT&&run.done===i?'运行中':i<run.done?'已完成':run.block&&i===run.done?'待补充':i===run.done?'待运行':'未开始';
const target=r=>r.n===6&&run.plan.base==='p4'?'模拟联动方案':run.plan.base==='p5'?'巡检报告草稿':run.plan.base==='p3'?'环境事件摘要':'现场核查清单';


const navT=[['desk','协同工作台','fxGrid'],['history','运行记录','dcClock'],['roles','智能体管理','tpTool'],['kb','行业知识库','tpBook']];
const hT=(i,t,tools='')=>`<div class="t-head"><h2>${I(i)}${t}</h2><div class="t-tools">${tools}</div></div>`;
const cardT=(head,body,cls='')=>`<section class="t-card ${cls}">${head}${body}</section>`;
const warnT=(msg,cl='')=>`<div class="t-info ${cl}">${I('i')}<span>${E(msg)}</span></div>`;
const copyT=(label,text)=>`<div class="t-kv"><span>${E(label)}</span><b>${E(text)}</b></div>`;
const tagT=(r=run)=>pill(statusT(r),r.block?'orange':r.signed?'green':r.done===3?'orange':'blue');
function sideT(){
 return `<aside class="t-side"><div class="t-brand"><i>06</i> 智能体协同</div>
 <nav>${navT.map(([k,t,i])=>goBtn('nav:'+k,I(i)+t+(k==='history'?'<small>'+book.runs.length+'</small>':''),'t-nav '+(tab===k?'on':''))).join('')}</nav>
 <div class="t-line">流程模板${textBtn('config','编排','tpTool')}</div>
 <div class="t-templates">${plans().map(p=>goBtn('plan:'+p.id,I(p.ic)+'<span>'+E(p.title)+'</span>','t-nav '+(run.plan.id===p.id&&tab==='desk'?'chosen':''),'title="'+E(p.title)+'"')).join('')}</div>
 <div class="t-foot">${textBtn('help','演练说明','i')}<span><i></i>${kept?'本机保存':'仅本页保留'} · 离线规则</span></div></aside>`
}
function titleT(){
 const q=rowT(),kind=run.plan.title;
 return `<div class="t-titlebar"><div><h1>${E(kind)}${tagT()}</h1>
 <p>${E([run.id,run.task||'区域事件',run.fx].join('　/　'))}<span>${E(run.place)}</span> <b>${E(run.title)}</b></p></div>
 <div class="t-actions">${goBtn('choose',I('fxPin')+'选择事件')}${goBtn('log',I('dcClock')+'运行明细')}${goBtn('new',I('tpPlus')+'新建运行','solid')}</div></div>`
}
function orb(i){
 const a=roleList[i],id='orb'+i;
 return `<svg class="t-orb" viewBox="0 0 112 88" aria-hidden="true"><defs>
 <radialGradient id="${id}"><stop stop-color="${a.c}" stop-opacity=".3"/><stop offset="1" stop-color="${a.c}" stop-opacity="0"/></radialGradient>
 <linearGradient id="${id}s" x2="0" y2="1"><stop stop-color="${a.c}" stop-opacity=".33"/><stop offset=".82" stop-color="${a.c}" stop-opacity=".03"/></linearGradient></defs>
 <ellipse cx="56" cy="67" rx="54" ry="19" fill="url(#${id})"/>
 <g stroke="${a.c}"><ellipse cx="56" cy="69" rx="42" ry="11" opacity=".5"/><ellipse cx="56" cy="67" rx="33" ry="8" stroke-width="1.8" opacity=".72"/>
 <path d="M23 38v30q33 16 66 0V38" fill="url(#${id}s)" opacity=".35" stroke-dasharray="3 4"/>
 <path d="M56 3L84 19v32L56 68 28 51V19Z" fill="#0b233d" stroke-width="1.6"/>
 <path d="M56 3L84 19v32L56 68 28 51V19Z" fill="url(#${id}s)"/>
 <path d="M24 25v-8l8-5M80 12l8 5v8M24 44v10l8 4M80 58l8-4V44" opacity=".65"/>
 <path transform="translate(37 16) scale(1.58)" stroke-width="1.6" d="${icons[a.ic]}"/>
 <path d="M16 27v5m-2-2h4M96 43v5m-2-2h4" opacity=".7"/></g></svg>`
}
function flowT(){
 const tools=run.done===3?textBtn('again','重新运行','fxRoll'):goBtn('play',I('tpPlay')+(run.block?'重试步骤':run.done?'继续运行':'连续运行'),'small solid');
 const nodes=roleList.map((a,i)=>{
  const done=i<run.done;
  const label=labelState(i);
  return goBtn('node:'+i,`<span class="t-num">0${i+1}</span><span class="t-node-state ${done?'ok':''}">${done?I('tpCheck'):''}${label}</span>${orb(i)}<b>${a.name}</b><span class="t-stage-sub">${E(run.steps[i]?.summary||a.output)}</span>`,'t-node '+(pane===i?'active ':'')+(busyT&&i===run.done?'working':''),`style="--tc:${a.c}" aria-pressed="${pane===i}"`)
 }).join('<div class="t-wire" aria-hidden="true"><i></i></div>');
 const hits=library().filter(k=>run.refs.some(v=>v.id===k.id));
 return cardT(hT('tpLink','协作流程',`<span class="t-count">${run.done} / 3 步</span>${tools}`),`<div class="t-pipe">
 <div class="t-nodes">${nodes}</div>
 <div class="t-bus"><i></i><i></i><i></i></div>
 ${goBtn('hits',I('tpBook')+'<b>共享行业知识库</b><span>案例　规范　预案　工单</span><strong>'+(run.done>=2?'引用 '+hits.length+' 条':'待检索')+'</strong>'+I('fxArrow'),'t-busbar')}
 </div>`,'t-graph')
}
const linkedT=id=>goBtn('ref:'+id,E(id),'t-ref');
const taskDesc=(t,i,detail=false)=>`<div class="t-todo"><i>${z(i+1)}</i><div><b>${E(t.target)}</b><span>${E(t.action)}</span>${detail?`<div class="t-tags">${t.refIds.map(linkedT).join('')}</div>`:''}</div>${detail?'':textBtn('basis:'+i,'依据','dcEye')}</div>`;
function outputT(){
 const q=rowT(),signed=run.signed,hasDev=run.tasks.some(t=>t.lane==='设备');
 const isDone=run.done===3;
 const head=hT('fxCheck',isDone?target(q):'协作输出',isDone?textBtn('draft',signed?'审核版本':'查看草稿','tpFile')+(!signed?textBtn('edit','修改','tpEdit'):''):textBtn('log','调用日志','tpCode'));
 let body='',foot='';
 if(!isDone){
  body=(run.block?warnT(run.block,'warn')+'<div class="t-actions t-fix">'+textBtn('supplement','补充说明','tpEdit')+(run.done?textBtn('materials','调整检索材料'):'')+textBtn('risk','查看 05','fxArrow')+'</div>':'')+`<div class="t-steps">${roleList.map((a,i)=>`<div><i class="${run.done>i?'ok':''}">${run.done>i?I('tpCheck'):(i+1)}</i><b>${a.output}</b><span>${E(run.steps[i]?.summary||labelState(i))}</span></div>`).join('')}</div>`;
  foot=`<span>下一步　${roleList[run.done].name}</span>`+goBtn('step',I('tpPlay')+(run.block?'重试当前步骤':'运行当前步骤'),'solid')
 }else if(signed){
  body=`<div class="t-signed"><b>${I('dcTick')}${E(signed.who)} 已确认清单 V${signed.v}</b><small>${fmt(signed.at)}</small></div>
  <div class="t-steps">${[[true,'材料审核','全部引用已核对'],[run.attached,'人员协同',run.attached||'待交 05 负责人'],...(hasDev?[[!!run.receipt.length,'设备演练',run.receipt.length?'已收到模拟回执':run.auth?'已授权，待模拟':'需单独授权']]:[]),[run.accepted,'现场复核',run.accepted?'验收已确认':'待人工核验'],[run.archived,'知识反哺',run.archived||'验收后入库']].map(([done,k,v],i)=>`<div><i class="${done?'ok':''}">${done?I('tpCheck'):i+1}</i><b>${k}</b><span>${E(v)}</span></div>`).join('')}</div>`;
  foot=textBtn('export','导出记录','ixdown')+goBtn('follow',I('tpLink')+(run.archived?'查看闭环':'跟踪处置与回执'),'solid')
 }else{
  const edited=run.versions.at(-1)?.manual||run.versions.at(-1)?.by!=='处置智能体';
  body=`<div class="t-statement">${pill(E(priority(q)),'orange')}<span>${E(run.event?.limit||run.event?.observation)}</span></div>`;
  body+=edited||run.plan.base==='p5'?`<div class="t-plain">${E(run.draft)}</div>`:run.tasks.map((t,i)=>taskDesc(t,i)).join('');
  if(run.plan.hint&&!edited)body+=warnT(run.plan.hint);
  foot=`<span>已核引用　<b>${run.checked.length} / ${stageRefs().length}</b></span><div class="t-actions">${goBtn('return','退回补充')}${goBtn('audit','检查引用')}${goBtn('review',I('tpUser')+'人工审核','solid')}</div>`
 }
 if(changed()&&(!signed||!run.attached))body=warnT('原记录已更新，请新建运行并重新核查。','warn')+body;
 return cardT(head,`<div class="t-output-scroll">${body}</div><div class="t-final">${foot}</div>`,'t-result')
}
function traceT(){
 const a=roleList[pane],s=run.steps[pane],q=rowT(),refs=stageRefs().filter(v=>s?.refIds.includes(v.id)),pic=q.record?.src&&refs.find(v=>v.id===q.src),out=s?.outputs||[];
 const h=hT(a.ic,a.name,textBtn('trace','工具调用','tpCode'));
 const block=(label,body,btn='')=>`<div class="t-sub"><h3>${label}${btn}</h3>${body}</div>`;
 const intro=`<div class="t-trace-who"><span>${a.en}　v${s?.version||book.profile[pane].version}.0</span>${pill(labelState(pane),s?'green':'blue')}</div>`;
 if(!s)return cardT(h,`<div class="t-trace-body">${intro}${block('可读取范围','<p>'+E(a.scope)+'</p>')}${block('职责','<p>'+E(book.profile[pane].role)+'</p>')}${block('预期产物','<p>'+a.output+'</p>')}${warnT(run.block||'执行后展示本步骤实际读取的资料和生成结果。')}</div>`,'t-trace');
 const input=`<div class="t-evidence">${pic?goBtn('ref:'+q.src,`<img src="${q.record.src}" alt="原始影像">${q.n===1?'<i></i>':''}<span>${I('dcEye')}查看原件</span>`,'t-thumb'):''}<div><b>${E(q.title)}</b><span>${E(run.place)}</span><small>${E(s.inputs.filter(t=>t!==q.title&&t!==run.event.location).map(t=>t.match(/^R\d+ · /)?t.split(' · ').slice(0,2).join(' · '):t).join('　'))}</small></div></div>`;
 const tool=goBtn('trace',I('tpCode')+'<b>'+E(s.tool)+'</b><small>'+E(s.at.slice(11))+'</small>'+I('fxArrow'),'t-tool');
 const data=`<ul>${out.map(t=>'<li>'+E(t)+'</li>').join('')}</ul>`;
 const show=refs.map(v=>goBtn('ref:'+v.id,(run.checked.includes(v.id)?I('tpCheck'):'')+E(v.id),'t-ref','title="'+E(v.title)+'"')).join('');
 return cardT(h,`<div class="t-trace-body">${intro}${block('输入资料',input,textBtn('input','查看输入'))}${tool}${block('输出结果',data,pane===1?textBtn('dims','六维核对','fxRadar'):pane===0?textBtn('event','标准事件'):textBtn('lanes','联动分工','tpLink'))}${s.gap?warnT(s.gap,'warn'):''}${block('引用来源 · '+refs.length,`<div class="t-tags">${show}</div>`,textBtn('audit','逐条核对','fxCheck'))}</div>
 <div class="t-trace-end">${textBtn('risk','05 风险研判','shield')+(q.n===5||q.n===6?textBtn('command','07 联动指挥','tpLink'):'')}${textBtn('export','导出记录','ixdown')}</div>`,'t-trace')
}
function drawT(){
 if(disposed)return;
 const y=el('.t-side')?.scrollTop||0;
 const body=tab==='desk'?titleT()+`<div class="t-board">${flowT()}${outputT()}${traceT()}</div>`:secondaryT();
 const box=el('.t-shell')||document.createElement('div');
 box.className='t-shell';box.innerHTML=sideT()+`<div class="t-stage">${body}</div>`;if(!box.isConnected)host.prepend(box);
 el('.t-side').scrollTop=y;
 box.inert=busyT;
 try{history.replaceState({layer:'team',lc:run.id,focusFX:run.fx},'','#team')}catch{}
}


function popT(title,body,actions='',wide=false){
 freeProofT();dialogT.setAttribute('aria-label',title);dialogT.className='t-modal'+(wide?' large':'');
 dialogT.innerHTML=`<div class="t-mheading"><h2>${I('tpLink')}${E(title)}</h2>${goBtn('close',I('close'),'t-link','aria-label="关闭"')}</div><div class="t-modal-body">${body}<output class="t-error" role="alert"></output></div>${actions?'<div class="t-buttons">'+actions+'</div>':''}`;
 if(!dialogT.open)dialogT.showModal();el('.t-modal-body').scrollTop=0;el('.t-modal .t-link')?.focus({preventScroll:true})
}
const cancelT=()=>goBtn('close','取消');
const submitBtn=t=>`<button class="t-btn solid" type="submit" form="t-form">${E(t)}</button>`;
const formT=(mode,body)=>`<form id="t-form" data-tf="${E(mode)}">${body}</form>`;
const nameT=(t='审核人',k='by',val='',len=32)=>`<label>${E(t)}<input name="${k}" required maxlength="${len}" value="${E(val)}" placeholder="请填写${E(t)}"></label>`;
const memoT=(t,value='',req=true,lines=3,max=500)=>`<label>${E(t)}<textarea name="desc" rows="${lines}" maxlength="${max}" ${req?'required':''}>${E(value)}</textarea></label>`;
const selectT=(key,t,vals,v)=>`<label>${E(t)}<select name="${key}">${opts(vals,v)}</select></label>`;
const modalForm=(key,title,body,ok,back=cancelT(),wide=false)=>popT(title,formT(key,body),back+submitBtn(ok),wide);
const caseLabel=q=>[q.id,q.task||'区域台账',heading(q),q.title].join('　');
const stageText=(title,info)=>`<div class="t-group"><h3>${E(title)}</h3><div class="t-plain">${E(info)}</div></div>`;
const refRow=v=>`<div class="t-listline"><div><b>${E(v.title)}</b><small>${E(v.id)}　${E(v.kind)}</small></div>${textBtn('ref:'+v.id,'核对来源','dcEye')}</div>`;
const logBody=()=>`<div class="t-logs">${run.log.map(m=>`<div><small>${E(m.at)}</small><b>${E(m.title)}</b><p>${E(m.body)}</p></div>`).join('')}</div>`;
function helpT(){
 popT('智能体协同 · 演练说明',[
 ['从哪里开始','首次打开用 FX-001 运行三个本地步骤。点选任一智能体，查看输入、工具和结果。点“新建运行”可逐步执行，也可连续运行至人工审核。'],
 ['核对与修订','点击任务右侧的依据核对来源。可退回对应步骤，早先步骤和已保存版本保留。手工编辑后须重新核对引用。'],
 ['人员与设备分开授权','审核清单可附到 05，由工单负责人决定去向。烟雾联动演练使用独立的道具预案，只有另行授权后才生成模拟回执。'],
 ['知识回用','现场核验人确认结果后，再审核入库。同一事件再次运行可检索到新案例。知识条目按适用事件匹配，未接入外部检索或语言模型。'],
 ['演练范围','浏览器本地规则演练。单机保存，不接真实设备，不向外派单。05 的处置优先级和本页的六维风险核对分开使用。']
 ].map(x=>stageText(...x)).join(''),goBtn('close','知道了','solid'))
}
function chooseT(msg='',planId='',which){
 const t=plans().find(p=>p.id===planId)||run?.plan||defaults[0],q=which||((planId||!run)?rows[t.n-1]:rowT());
 const pool=plans().filter(p=>p.cases.includes(q.n));
 modalForm('choose','选择事件并发起运行',(msg?warnT(msg,'warn'):'')+
 selectT('event','任务与关联事件',rows.map(a=>[a.id,caseLabel(a)]),q.id)+selectT('template','适用模板',pool.map(a=>[a.id,a.title]),t.id)+
 warnT('新建独立运行记录并保留原版本。这里列出本轮 05 风险台账关联的事件。'),'创建运行')
}
function setTemplates(form){
 const q=byId(form.elements.event.value);
 form.elements.template.innerHTML=opts(plans().filter(t=>t.cases.includes(q.n)).map(t=>[t.id,t.title]),planFor(q).id)
}
function configT(){
 const p=run.plan;
 modalForm('config','编排与保存模板',selectT('caseTemplate','基础模板',plans().map(v=>[v.id,v.title]),p.id)+nameT('新模板名称','title',p.title.slice(0,16)+'副本',18)+
 `<div class="t-config">${roleList.map((a,i)=>`<div>${I(a.ic)}<b>${a.short}</b><span>${i?roleList[i-1].output:'任务与现场数据'}</span>${I('dcArrow')}<span>${a.output}</span></div>`).join('')}</div>`+
 selectT('pause','连续运行时的人工检查点',[[0,'草稿生成后审核'],[1,'研判后暂停核对，草稿生成后再审核']],+p.pause)+selectT('retry','工具异常时自动重试',[[0,'不自动重试'],[1,'重试 1 次'],[2,'重试 2 次']],p.retry)+memoT('追加核查要求（选填）',p.hint,false,2,180)+warnT('按业务依赖固定感知、研判、处置的顺序。人工授权不可跳过，新模板可在左侧复用。'),'保存模板')
}
function selectTemplate(form){
 const p=plans().find(t=>t.id===form.elements.caseTemplate.value);
 form.elements.title.value=(p.title+'副本').slice(0,18);form.elements.pause.value=+p.pause;form.elements.retry.value=p.retry;form.elements.desc.value=p.hint
}
const captionT=(a,b)=>`<div class="t-box">${copyT('可用工具',a)}${copyT('只读范围',b)}</div>`;
function profileT(i){
 const a=roleList[i],cfg=book.profile[i];
 modalForm('profile:'+i,a.name+' · 管理版本',captionT(a.tool,a.scope)+memoT('职责说明',cfg.role,true,3,300)+selectT('enabled','工具状态',[[1,'启用本地工具'],[0,'暂停执行']],+cfg.enabled)+warnT('只读范围与可用工具按角色固定。历史调用记录保留原版本。停用后流程在该步暂停。'),'保存新版本')
}
function secondaryT(){
 if(tab==='history'){
  const html=`<div class="t-pad t-table"><table><thead><tr>${['运行记录','模板','任务与事件','来源点位','进度','状态','操作'].map(t=>'<th>'+t+'</th>').join('')}</tr></thead>
  <tbody>${book.runs.map(v=>`<tr><td><b>${E(v.id)}</b><small>${fmt(v.at)}</small></td><td>${E(v.plan.title)}</td><td>${E(v.task||'区域')}　${E(v.fx)}<small>${E(v.title)}</small></td><td>${E(v.place)}</td><td>${v.done} / 3</td><td>${tagT(v)}</td><td>${textBtn('resume:'+v.id,'查看运行','fxArrow')}</td></tr>`).join('')}</tbody></table></div>`;
  return cardT(hT('dcClock','运行记录',goBtn('new',I('tpPlus')+'新建运行','small solid')),html,'t-secondary')
 }
 if(tab==='roles')return cardT(hT('tpTool','智能体管理',pill('本地规则工具','blue')),`<div class="t-pad">
 <div class="t-profiles">${roleList.map((a,i)=>{const p=book.profile[i];return `<article style="--tc:${a.c}">${orb(i)}<h3>${a.name}　v${p.version}.0</h3>${pill(p.enabled?'已启用':'已暂停',p.enabled?'green':'orange')}<p>${E(p.role)}</p><div>${copyT('读取',a.scope)}${copyT('工具',a.tool)}${copyT('输出',a.output)}</div>${goBtn('profile:'+i,'管理版本','')}</article>`}).join('')}</div>
 ${warnT('三个智能体共享行业知识库。巡检、病害、机电和环境是适用场景，报告是协作成果。设备演练授权与派单确认由人员完成。')}</div>`,'t-secondary');
 const items=library().filter(t=>(kbKind==='全部'||t.kind===kbKind)&&(!searchK||[t.id,t.title,t.body].join(' ').toLowerCase().includes(searchK.toLowerCase())));
 return cardT(hT('tpBook','行业知识库',textBtn('kpage','09 知识中心','tpBook')+goBtn('import',I('tpPlus')+'导入已复核工单','small')),`<div class="t-pad">
 <div class="t-kfilters"><div class="t-actions">${['全部','历史案例','运维规范','应急预案','历史工单'].map(k=>goBtn('kind:'+k,k,k===kbKind?'solid':'')).join('')}</div>
 <form data-tf="search"><input type="search" aria-label="搜索知识" name="word" maxlength="60" value="${E(searchK)}" placeholder="搜索标题、内容或编号"><button class="t-btn">搜索</button></form></div>
 ${warnT('按适用事件匹配。内置规范与预案为演练样例，人工验收并确认入库的案例可在下一次运行时检索。')}
 ${items.map(k=>`<div class="t-listline"><div><b>${E(k.title)}　${pill(k.kind,'blue')}</b><small>${E(k.id)}　${E(k.origin)}　适用 ${k.cases.map(i=>rows[i-1].id).join('、')}</small><p>${E(k.body)}</p></div>${textBtn('kb:'+k.id,'查看','fxArrow')}</div>`).join('')||'<p class="t-empty">未找到匹配条目</p>'}</div>`,'t-secondary')
}


function knowledgeT(id){
 const k=library().find(v=>v.id===id);
 if(!k)return;
 popT(k.id+'　'+k.title,copyT('资料类别',k.kind)+copyT('来源',k.origin)+copyT('资料版本',k.kver?k.kver+' · 09 已审核条目':'v'+(k.version||1)+'.0 · '+(k.reviewer?'审核人 '+k.reviewer+'　'+k.at:'内置演练样例'))+(k.received?copyT('验收记录',k.received.by+'　'+k.received.desc):'')+(k.proof?copyT('原引用',k.proof.join('、')):'')+stageText('原文摘要',k.body)+stageText('适用案例',k.cases.map(n=>caseLabel(rows[n-1])).join('\n'))+warnT('资料用于本地检索和演练，引用时仍需核对点位、时效及适用条件。'),goBtn('close','关闭')+(k.cases.length?goBtn('chooseKB:'+k.cases[0],'发起同类核查','solid'):goBtn('kpage:'+k.id+'|'+k.kver,'查看知识原文','solid')))
}
function hitT(){
 const hits=run.refs.filter(v=>library().some(k=>k.id===v.id));
 const previous=book.runs.slice(book.runs.indexOf(run)+1).find(x=>x.fx===run.fx&&x.done>=2);
 const last=previous?.refs.filter(v=>library().some(k=>k.id===v.id))||[],extra=hits.filter(x=>!last.some(v=>v.id===x.id)),gone=last.filter(x=>!hits.some(v=>v.id===x.id));
 const comparison=previous&&run.done>=2?stageText('与 '+previous.id+' 对照','同一事件上次引用 '+last.length+' 条，本次引用 '+hits.length+' 条。'+(extra.length?'\n新增　'+extra.map(x=>x.id+' '+x.title).join('、'):'')+(gone.length?'\n未沿用　'+gone.map(x=>x.id).join('、'):'')+(!extra.length&&!gone.length?'引用条目相同。':'')):'';
 popT('共享知识 · 本次检索',copyT('匹配条件',caseLabel(rowT()))+copyT('检索结果',run.done<2?'尚未执行研判':'本次引用 '+hits.length+' 条')+comparison+hits.map(refRow).join('')+warnT('本次结果随运行保存。可修改参与检索的材料，再从研判步骤重试。历史案例只作参考。'),(!run.signed?goBtn('materials','选择材料'):'')+goBtn('nav:kb','查看知识库','solid'))
}
function materialsT(){
 const list=library().filter(k=>k.cases.includes(rowT().n));
 modalForm('materials','选择本次检索材料',warnT('保存后从研判步骤重试。已读取的原始证据保留，原草稿留在版本记录。')+list.map(k=>`<label class="t-choice"><input type="checkbox" name="use" value="${k.id}" ${run.exclude.includes(k.id)?'':'checked'}><span>${E(k.title)}<small>${E(k.id+' · '+k.kind)}</small></span></label>`).join(''),'更新材料')
}
function detailsT(mode){
 const a=roleList[pane],s=run.steps[pane];
 if(mode==='log')return popT(run.id+'　运行明细',copyT('模板',run.plan.title+'　v'+(run.plan.version||1)+'.0')+copyT('当前事件',caseLabel(rowT()))+logBody(),goBtn('export','导出记录')+goBtn('close','完成','solid'));
 if(mode==='event')return popT('感知输出 · 标准化异常事件',Object.entries({事件:run.event.title,点位:run.event.location,时间:run.event.time,来源:run.event.source,观察:run.event.observation,限制:run.event.limit}).map(a=>copyT(...a)).join('')+warnT('关联键包含任务、隧道、洞别、里程和采集时段。不同信号独立核验。'),goBtn('audit','核对来源','solid'));
 if(mode==='dims')return popT('研判输出 · 六维风险核对',warnT('逐项核对结构、环境、机电、通行、人员与趋势。05 的处置优先级另行保留。权重尚未核定，不计算综合风险分。')+run.dimensions.map(d=>`<div class="t-listline"><b>${E(d.name)}</b><span>${E(d.value)}</span>${linkedT(d.refId)}</div>`).join(''),goBtn('close','返回','solid'));
 popT(a.name+' · '+(mode==='input'?'输入资料':'工具调用'),captionT(s?.tool||a.tool,s?.scope||a.scope)+(s?copyT('版本与时间','v'+s.version+'.0　'+s.at)+stageText('输入',s.inputs.join('\n'))+stageText('输出',s.outputs.join('\n'))+(s.gap?warnT(s.gap,'warn'):'')+'<div class="t-tags">'+s.refIds.map(linkedT).join('')+'</div>':warnT('当前步骤还没有调用记录。')),goBtn('log','全部明细')+(pane===1&&!run.signed?goBtn('materials','选择材料','solid'):''))
}
let proofUrlT='';
function freeProofT(){if(proofUrlT){URL.revokeObjectURL(proofUrlT);proofUrlT=''}}
async function showProofT(proof){
 const node=el('.t-supplement');if(!node)return;
 const blob=await file05(proof.fileId).catch(()=>null);
 if(!node.isConnected||disposed)return;
 if(!blob){node.textContent='本机未找到该补证文件，请核对原件。';return}
 proofUrlT=URL.createObjectURL(blob);
 const img=document.createElement('img');img.className='t-original';img.alt=proof.name;img.src=proofUrlT;node.replaceChildren(img)
}
function auditT(id){
 const refs=stageRefs(),v=refs.find(a=>a.id===id)||freshRefs()[0]||refs[0];
 if(!v)return note('当前步骤还没有引用。');
 const r=lookup(v.id),m=run.checked.includes(v.id),idx=refs.indexOf(v);
 sourceIndex=idx;
 const used=run.steps.map((a,i)=>a.refIds.includes(v.id)?roleList[i].short:'').filter(Boolean).join(' / ');
 const lines=run.draft.split('\n').filter(l=>l.includes(v.id));
 const left=refs.map((q,i)=>goBtn('ref:'+q.id,`<i class="${run.checked.includes(q.id)?'ok':''}">${run.checked.includes(q.id)?I('tpCheck'):z(i+1)}</i><span>${E(q.title)}<small>${E(q.id)}</small></span>`,'t-audit-item '+(q.id===v.id?'on':''))).join('');
 const proof=v.id.startsWith('BZ-'+run.fx+'-')?rowT().st.proof[+v.id.split('-').at(-1)-1]:null;
 const photo=proof?.fileId?'<div class="t-supplement">正在读取补证原件…</div>':r?.kind==='image'&&r.src?`<img class="t-original" src="${r.src}" alt="${E(r.file)}">`:'';
 const raw=r?.payload?stageText('原始回执',Object.entries(r.payload).map(([k,x])=>k+'　'+(typeof x==='object'?JSON.stringify(x):x)).join('\n')):'';
 const main=`<div class="t-group"><h3>${E(v.title)}　${pill(m?'已确认':'待核对',m?'green':'orange')}</h3>${copyT('引用编号',v.id)}${copyT('使用步骤',used)}${photo}<p style="white-space:pre-line">${E(v.body)}</p>${raw}</div>`+
 stageText(lines.length?'所引草稿内容':'引用位置',lines.length?lines.join('\n'):roleList[v.stage]?.name+' · '+(run.steps[v.stage]?.summary||'材料核验'))+
 (v.id==='LS-112'?warnT('LS-112 为文字摘要。归档照片的角度和尺度不一致，不能推算本次尺寸。','warn'):'');
 const controls=(v.kver?goBtn('kpage:'+v.id+'|'+v.kver,'查看原版本'):'')+(r?textBtn('download:'+v.id,'下载原件','ixdown'):'')+(!run.signed?goBtn('return:'+v.stage,'退回该步'):'')+
 (m&&freshRefs().length?goBtn('audit','下一条待核'):'')+(!m&&!run.signed?goBtn('confirm','确认引用'+(freshRefs().length>1?'并继续':''),'solid'):goBtn('close','完成','solid'));
 popT('引用核对　'+run.checked.length+' / '+refs.length,`<div class="t-audit"><div class="t-audit-list">${left}</div><div class="t-audit-main">${main}</div></div>`,controls,true);
 if(proof?.fileId)showProofT(proof);
 el('.t-audit-item.on')?.scrollIntoView({block:'nearest',inline:'nearest'})
}
function returnT(i){
 const index=i==null?Math.min(2,run.done-1):+i;
 modalForm('return','退回补充',selectT('backStep','退回步骤',roleList.slice(0,run.done).map((a,i)=>[i,a.name]),Math.max(0,index))+nameT('退回人')+memoT('退回原因与补充要求')+warnT('保留前面已完成的步骤和历史草稿。该步与后续结果须重新生成。可选择其他知识材料，或前往 05 补充原件。'),'确认退回')
}
function versionT(){
 const previous=run.versions.slice(0,-1).map((v,i)=>`<details><summary>V${i+1}　${E(v.by)}　${E(v.at)}</summary><div class="t-plain">${E(v.text)}</div></details>`).join('');
 return stageText('V'+run.versions.length+' · '+(run.signed?'已审核':'待审核'),run.draft)+previous
}
function reviewT(){
 if(changed())return popT('来源已更新',warnT('上游检测或研判记录已变化，请重新运行后再审核。','warn'),goBtn('again','新建运行','solid'));
 if(freshRefs().length)return popT('人工审核 · 核对资料',warnT('仍有 '+freshRefs().length+' 条引用未核对。请逐条核实来源与适用范围，再签署清单。','warn')+freshRefs().map(refRow).join(''),goBtn('return','退回补充')+goBtn('audit','开始核对','solid'));
 modalForm('review','人工审核 · '+run.id,versionT()+nameT('审核人')+memoT('审核意见')+warnT('签署仅确认本版清单及其引用。派单和设备模拟分别授权，缺失证据仍需现场核查。'),'确认审核版本',goBtn('return','退回补充'))
}
function lanesT(){
 const tasks=run.tasks,q=rowT(),dev=tasks.find(t=>t.lane==='设备');
 const members=lane=>tasks.filter(t=>t.lane===lane).map(t=>t.target+' · '+t.action).join('\n');
 const handoff=run.attached||(orderOpen(q)?'已有 '+q.st.order.id+'，审核后附入原单。':'清单审核后由 05 负责人确认去向。');
 const data=run.archived?'已入库 '+run.archived:run.accepted?'已验收，等待审核入库。':'验收后保存处置依据、人员反馈与适用条件，供下一次同类事件检索。';
 const body=warnT('同一处置计划中的四类联动。此处展示演练分工，任务均需按各自的权限确认。')+
 stageText('感知联动 · 补采与复查',members('感知')||'本次未生成新增采集任务。复核人员可按需补充现场材料。')+
 stageText('业务联动 · 班组与工单',[members('人员'),handoff].filter(Boolean).join('\n'))+
 stageText('设备联动 · 演练道具',dev?members('设备')+'\nKB-006 · v1.0　'+(run.receipt.length?'已收到回执':run.auth?'已授权':'待人工单独授权'):'本次无设备任务。')+
 stageText('数据联动 · 归档与知识回用',data);
 popT('处置智能体 · 联动分工',body,goBtn('draft','查看清单')+(run.signed?goBtn('follow','跟踪处置','solid'):goBtn('audit','检查引用','solid')))
}
function followT(){
 const dev=run.tasks.filter(t=>t.lane==='设备'),q=rowT();
 const step=(h,body,cmd)=>`<div class="t-listline"><div><b>${h}</b><p>${E(body)}</p></div>${cmd}</div>`;
 const attached=run.attached,auth=run.auth,done=run.receipt.length,accepted=run.accepted;
 const ready=attached&&(!dev.length||done);
 let html=copyT('审核人',run.signed.who+' · '+run.signed.at)+copyT('关联资料',caseLabel(q))+warnT('本页只记录清单移交和演练回执。现场工单由 05 负责人确认，设备仅在本机模拟。');
 html+=step('人员协同',attached||'审核版本待移交。若已有在办工单，将附入原单。',attached?goBtn('risk','查看 05'):goBtn('attach','移交清单','solid'));
 if(dev.length){
  html+=step('设备演练授权',auth?auth.by+' · '+auth.at+' · '+auth.desc:'待授权，仅对本次演练生效。',auth?pill('已授权'):goBtn('authorize','人工授权','solid'));
  html+='<div class="t-device '+(done?'lit':'')+'"><span class="t-light" aria-hidden="true"></span><div><b>演练指示灯　'+(done?'已点亮':'未点亮')+'</b><small>本机模拟 · '+E(run.id)+' · KB-006 / v1.0</small></div></div>';
  html+=step('模拟回执',done?run.receipt.map(v=>v.target+' · '+v.at+' · '+v.status).join('，'):'等待人工授权后在本页运行指示灯模拟。',done?pill('已回执','green t-led'):goBtn('simulate','运行模拟','solid',auth?'':'disabled'));
 }
 html+=step('现场复核验收',accepted?accepted.by+' · '+accepted.desc:'核实材料移交、现场反馈与应有的模拟回执。',accepted?pill('已验收'):goBtn('accept','登记验收','',ready?'':'disabled'));
 html+=step('行业知识库',run.archived?'已收录 '+run.archived:'验收结果经确认后可供后续同类事件参考。',run.archived?goBtn('kb:'+run.archived,'查看案例'):goBtn('archive','审核入库','',accepted?'':'disabled'));
 popT('处置跟踪 · '+run.id,html,(q.n===5||q.n===6?goBtn('command','07 联动指挥'):'')+goBtn('lanes','联动分工')+goBtn('log','运行明细')+goBtn('close','返回工作台','solid'))
}
function gateT(k){
 const dev=run.tasks.find(t=>t.lane==='设备'),q=rowT(),o=orderOf(q);
 if(!run.signed)return;
 const pages={
 attach:['移交已审核清单',nameT('移交人')+stageText('清单去向',o?(closed(q)?'已闭环，仅附入研判档案。':'原工单 '+o.id+' · '+o.person+'。保持原受理人和进度。'):q.id+' 研判档案，等待 05 负责人决定是否建单。')+versionT(),'确认移交'],
 authorize:['单独授权 · 本机道具模拟',stageText('允许的唯一对象',dev?.target||'无')+copyT('演练预案','KB-006 · v1.0　烟雾信号联动演练')+copyT('执行顺序','核对预案与对象 → 指示灯模拟 → 查看回执 → 人工验收')+warnT('仅本次运行、仅模拟指示灯。不会向设备或人员发送指令。','warn')+nameT('授权人')+memoT('核对预案、道具及演练范围')+'<label class="t-permit"><input type="checkbox" name="permit" required>仅授权本次运行模拟指示灯点亮，预期收到一条本机回执。</label>','授权本次模拟'],
 accept:['登记现场复核',nameT('验收人')+memoT('现场反馈、复核凭据与验收结果')+warnT('这里登记协同事项验收，不修改 05 风险等级或现场工单状态。'),'确认验收'],
 archive:['审核入库',nameT('入库审核人')+memoT('可复用经验与适用限制',run.accepted?.desc||'')+warnT('保存为本地演练案例。新运行可检索，旧版本的引用保持不变。'),'确认入库']
 };
 const [title,body,ok]=pages[k];modalForm(k,title,body,ok,goBtn('follow','返回'))
}
function importT(){
 const all=rows.filter(q=>closed(q)&&!book.library.some(k=>k.fromOrder===q.id));
 if(!all.length)return popT('导入已复核工单',warnT('当前没有可导入的新工单。请先在 05 完成工单复检与验收，或在协同工作台验收后审核入库。'),goBtn('risk','打开 05','solid'));
 modalForm('import','导入已复核工单',selectT('order','选择已闭环工单',all.map(q=>[q.id,q.st.order.id+' · '+caseLabel(q)]),all[0].id)+nameT('审核人')+memoT('经验摘要与适用范围'),'确认入库')
}


const mustT=(ok,s='当前记录暂不符合此操作的条件。')=>{if(!ok)throw Error(s)};
const approvedT=()=>run.signed&&run.done===3&&run.signed.v===run.versions.length&&!freshRefs().length;
const devicesT=()=>run.plan.base==='p4'&&rowT().n===6&&stageRefs().some(r=>r.id==='KB-006')?run.tasks.filter(t=>t.lane==='设备'):[];
function checkGate(k){
 mustT(approvedT(),'请完成引用核对和人工审核。');
 if(['attach','authorize','simulate'].includes(k))mustT(!changed(),'原始记录已更新，请新建运行后再审核移交。');
 if(k==='attach')mustT(!run.attached);
 if(k==='authorize'||k==='simulate')mustT(devicesT().length&&!run.receipt.length&&(k==='authorize'?!run.auth:!!run.auth),'本次模拟尚未获授权，或已收到回执。');
 if(k==='accept')mustT(run.attached&&!run.accepted&&(!devicesT().length||run.receipt.length));
 if(k==='archive')mustT(run.accepted&&!run.archived)
}
async function executeT(one){
 if(run.done>=3||run.signed||busyT)return;
 endDialog();busyT=true;
 try{
  do{
   pane=run.done;drawT();
   await new Promise(resolve=>setTimeout(resolve,345));
   if(disposed||!stageRun(run.done))break;
   if(one||run.plan.pause&&run.done===2)break
  }while(run.done<3)
 }finally{busyT=false;drawT()}
}
async function actT(cmd){
 const [k,v]=cmd.split(':'),q=run&&rowT();
 switch(k){
 case 'nav':endDialog();tab=v;drawT();return;
 case 'close':return endDialog();
 case 'plan':return chooseT('',v);
 case 'new':case 'choose':case 'again':return chooseT();
 case 'chooseKB':return chooseT('',planFor(rows[+v-1]).id,rows[+v-1]);
 case 'resume':run=book.runs.find(r=>r.id===v);book.active=run.id;pane=run.done>=2?1:run.done;saveT();return homeT();
 case 'node':pane=+v;drawT();if(matchMedia('(max-width:739px)').matches)el('.t-trace')?.scrollIntoView({block:'start'});return;
 case 'play':case 'step':return executeT(k==='step');
 case 'hits':return hitT();
 case 'config':return configT();
 case 'help':return helpT();
 case 'profile':return profileT(+v);
 case 'kind':kbKind=v;return drawT();
 case 'kb':return knowledgeT(v);
 case 'materials':if(!run.signed)return materialsT();return;
 case 'log':case 'event':case 'dims':case 'input':case 'trace':return detailsT(k);
 case 'kpage':endDialog();return open('knowledge',true,v||'');
 case 'command':endDialog();return open('command',true,run.fx);
 case 'risk':endDialog();return open('risk',true,run.fx);
 case 'draft':return popT(run.id+'　'+target(q),versionT(),goBtn('document','导出可打印稿')+(run.signed?goBtn('follow','跟踪处置','solid'):goBtn('edit','修改草稿')+goBtn('audit','检查引用','solid')),true);
 case 'basis':return popT('任务依据 · '+target(q),taskDesc(run.tasks[+v],+v,true)+warnT('点击编号查看对应记录和引用位置。'),goBtn('close','返回','solid'));
 case 'ref':return auditT(v);
 case 'audit':return auditT();
 case 'confirm':{
  const src=stageRefs()[sourceIndex];
  mustT(!run.signed&&src&&!run.checked.includes(src.id));
  run.checked.push(src.id);timeline('核对引用',src.id+' · '+src.title);saveT();drawT();
  if(freshRefs().length)return auditT();
  endDialog();return note('本次引用已核对。清单仍需人工审核。')
 }
 case 'download':{const raw=lookup(v);if(raw)return download(raw.file,await read(raw));return}
 case 'edit':if(!run.signed)return modalForm('edit','修改草稿',nameT('修改人')+memoT('本版草稿',run.draft,true,12,7000)+warnT('修改后保留旧版本，需要重新核对引用。'),'保存版本',cancelT(),true);return;
 case 'return':if(!run.signed)return returnT(v);return;
 case 'supplement':return modalForm('supplement','补充说明 · '+roleList[run.done].name,nameT('记录人')+memoT('补充说明与待核查项')+warnT('人工说明会列入引用，原始影像仍需从上游补充。'),'保留说明');
 case 'review':if(run.done===3&&!run.signed)return reviewT();return;
 case 'lanes':mustT(run.done===3);return lanesT();
 case 'follow':mustT(approvedT());return followT();
 case 'attach':case 'authorize':case 'accept':case 'archive':checkGate(k);return gateT(k);
 case 'simulate':
  checkGate(k);run.receipt=devicesT().map(t=>({target:t.target,at:now(),status:'指示灯已点亮（本机模拟）'}));
  timeline('模拟回执',run.receipt.map(t=>t.target+' · '+t.status).join('，'));saveT();drawT();return followT();
 case 'import':return importT();
 case 'document':return printT();
 case 'export':return download('巡联智枢_协同运行_'+run.id+'.json',JSON.stringify({范围:'离线规则演练 · 引用以编号和摘要保存，设备回执均为模拟',导出时间:now(),运行:run},null,2));
 }
}
function transferT(q,by){
 const st=q.st,o=orderOf(q),v=run.signed;
 const item={run:run.id,version:'V'+v.v,who:v.who,time:v.at,text:run.draft,refs:run.checked.slice()};
 st.teamNotes??=[];
 if(!st.teamNotes.some(x=>x.run===run.id))st.teamNotes.unshift(item);
 if(o&&!closed(q)){
  o.notes??=[];if(!o.notes.includes(run.id))o.notes.push(run.id);
  run.attached='已附入原工单 '+o.id+' · '+o.person
 }else run.attached='已附入 '+run.fx+' 研判档案';
 st.log.push({at:now(),title:'协同清单 '+run.id,desc:by+' 移交 '+item.version+' · '+run.attached});persist();
 run.transfer={by,at:now(),to:run.attached};
 timeline(by+' · 移交清单',run.attached)
}
function submitT(form){
 const [k,v]=form.dataset.tf.split(':'),fd=new FormData(form),d=Object.fromEntries(fd),by=d.by?.trim(),desc=d.desc?.trim()||'',q=run&&rowT();
 if(busyT||form.dataset.sent)return;
 if(k!=='search')for(const n of form.elements)if(n.required)mustT(n.value.trim(),'必填项请填写有效内容。');
 if(['attach','authorize','accept','archive'].includes(k))checkGate(k);
 if(['return','supplement','review','edit','materials'].includes(k))mustT(!run.signed);
 switch(k){
 case 'choose':{
  const r=byId(d.event),plan=plans().find(t=>t.id===d.template&&t.cases.includes(r.n));mustT(plan);
  newRun(r,plan);break
 }
 case 'config':{
  const p=plans().find(t=>t.id===d.caseTemplate),title=d.title.trim();
  mustT(!plans().some(t=>t.title===title),'已有同名模板，请修改名称。');
  book.custom.push({...p,version:(p.version||1)+1,id:'custom'+(book.custom.length+1),title,pause:d.pause==='1',retry:+d.retry,hint:desc});saveT();endDialog();drawT();return note('模板已保存，可在左侧发起新运行。')
 }
 case 'profile':{
  const cfg=book.profile[+v];cfg.enabled=d.enabled==='1';cfg.role=desc;cfg.version++;saveT();endDialog();return drawT()
 }
 case 'search':searchK=(d.word||'').trim();return drawT();
 case 'materials':{
  const used=fd.getAll('use');run.exclude=library().filter(a=>a.cases.includes(q.n)&&!used.includes(a.id)).map(a=>a.id);
  if(run.done)rollBack(1,'检索材料已更新，请重新核对研判结论。');
  timeline('更新检索范围',used.join('、')||'仅使用本轮资料');break
 }
 case 'supplement':{
  mustT(run.done<3);
  const id='NOTE-'+pad06(run.notes.length+1);run.notes.push({id,stage:run.done,by,text:desc,at:now()});
  timeline(by+' · 补充说明 '+id,desc);break
 }
 case 'edit':mustT(run.done===3);run.versions.push({at:now(),text:desc,by,manual:true});run.draft=desc;run.checked=[];
  timeline(by+' · 修改草稿','V'+run.versions.length+'，须重新核对引用。');break;
 case 'return':mustT(+d.backStep>=0&&+d.backStep<run.done);rollBack(+d.backStep,desc,by);break;
 case 'review':{
  mustT(!changed()&&run.done===3&&run.draft&&stageRefs().length&&!freshRefs().length,'请先核对本次运行的全部引用。');
  run.signed={who:by,at:now(),v:run.versions.length,opinion:desc};timeline(by+' · 确认 V'+run.signed.v,desc);break
 }
 case 'attach':transferT(q,by);break;
 case 'authorize':mustT(d.permit==='on','请勾选授权范围。');run.auth={by,desc,at:now(),version:run.signed.v,object:devicesT()[0].target,plan:'KB-006 · v1.0'};timeline(by+' · 单次模拟授权',desc);break;
 case 'accept':run.accepted={by,desc,at:now()};timeline(by+' · 现场复核验收',desc);break;
 case 'archive':{
  const id='KB-'+run.id;run.archived=id;
  book.library.unshift({id,kind:'历史案例',title:q.title+' · 复核经验',body:desc,origin:run.id+' · '+q.id+' · '+by,cases:[q.n],tags:[],at:now(),version:1,reviewer:by,proof:run.checked.slice(),sourceRun:run.id,received:run.accepted});
  timeline(by+' · 审核入库 '+id,desc);break
 }
 case 'import':{
  const r=byId(d.order);mustT(r&&closed(r)&&!book.library.some(x=>x.fromOrder===r.id));
  book.library.unshift({id:'KB-'+r.st.order.id,kind:'历史工单',title:r.title+' · 工单复检',body:desc,origin:r.st.order.id+' · '+by,cases:[r.n],tags:[],at:now(),version:1,reviewer:by,proof:[r.id,r.st.order.id],fromOrder:r.id});
  kbKind='历史工单';searchK='';saveT();endDialog();return drawT()
 }
 default:return
 }
 form.dataset.sent='1';saveT();homeT();
 if(['attach','authorize','accept','archive'].includes(k))followT()
}


function printT(){
 const v=run.versions.length,sign=run.signed,tag=sign?'已审核':'待审核草稿',caption=target(rowT()).replace(/草稿$/,'');
 const content=`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${E(run.id+' · '+caption)}</title>
 <style>
 *{box-sizing:border-box}body{margin:0 auto;padding:3em;max-width:920px;color:#153149;background:#fff;font:15px/1.7 "Microsoft YaHei",sans-serif}header{color:#057972;font-weight:700;border-bottom:2px solid #097c75;padding-bottom:.6em}header span{float:right}h1{font-size:1.64em;margin:.72em 0 .35em}h2{font-size:1.14em;color:#09716e;margin:1.45em 0 .58em;break-after:avoid}p{margin:.5em 0}article{white-space:pre-wrap;line-height:1.9;overflow-wrap:anywhere}section{padding:.78em 1em;background:#eff7f7;border-left:3px solid #299991;overflow-wrap:anywhere;white-space:pre-wrap}table{border-collapse:collapse;width:100%;font-size:.9em}td,th{border:1px solid #c3d8de;padding:.5em .68em;text-align:left;vertical-align:top;overflow-wrap:anywhere;white-space:pre-line}th{background:#ebf4f8}td:first-child{width:25%}tr{break-inside:avoid}footer{border-top:1px solid #bdcfd7;padding-top:.72em;margin-top:2em;font-size:.86em;color:#576f80}@page{size:A4;margin:17mm}@media print{body{padding:0;font-size:10.5pt}}@media(max-width:600px){body{font-size:13px;padding:1.3em}}
 </style></head><body><header>巡联智枢 AI　/　智能体协同 <span>${tag} · V${v}</span></header>
 <h1>${E(caption)}　${E(run.id)}</h1>
 <p>${E([run.place,run.title,run.task||'区域事件',run.fx].join('　·　'))}</p>
 <p>生成时间　${E(run.versions.at(-1).at)}　　模板　${E(run.plan.title)} v${run.plan.version||1}.0</p>
 <h2>任务与核查要求</h2><article>${E(run.draft)}</article>
 <h2>人工审核</h2><section>${sign?E(sign.who+'　'+sign.at+'\n'+sign.opinion):'尚未签署。核对依据并确认版本后，交责任人处理。'}<br>引用已核对　${run.checked.length} / ${stageRefs().length}　　${E(run.attached||'尚未移交')}</section>
 <h2>引用明细</h2><table><thead><tr><th>编号与名称</th><th>引用内容或出处</th></tr></thead><tbody>${stageRefs().map(v=>'<tr><td>'+E(v.id)+'<br>'+E(v.title)+'</td><td>'+E(v.body)+'</td></tr>').join('')}</tbody></table>
 <footer>本地规则演练　·　此稿记录资料与审核意见，工单派发和设备模拟须分别授权。原始文件请按编号回查。</footer></body></html>`;
 return download('巡联智枢_'+run.id+'_'+caption+'_V'+v+'.html',content,'text/html')
}


function endDialog(){freeProofT();if(!run&&!disposed){open('data',true);return}if(dialogT.open)dialogT.close();dialogT.innerHTML=''}
function homeT(){endDialog();if(!run)return;tab='desk';drawT()}
function inform(err){const o=el('.t-error');if(o){o.textContent=err.message||String(err);o.scrollIntoView({block:'nearest'})}else note(err.message||String(err),3200)}
host.classList.add('t-host');
dialogT=document.createElement('dialog');dialogT.className='t-modal';host.appendChild(dialogT);
hydrate();if(run)drawT();
on(host,'click',ev=>{
 const node=ev.target.closest('[data-ta]');
 if(!node||node.disabled||busyT)return;
 ev.preventDefault();Promise.resolve().then(()=>actT(node.dataset.ta)).catch(inform)
});
on(host,'submit',ev=>{const form=ev.target;if(!form.dataset.tf)return;ev.preventDefault();Promise.resolve().then(()=>submitT(form)).catch(inform)});
on(host,'change',ev=>{const n=ev.target;
 if(n.name==='event'&&n.form?.dataset.tf==='choose')setTemplates(n.form);
 if(n.name==='caseTemplate'&&n.form?.dataset.tf==='config')selectTemplate(n.form);

});
on(dialogT,'cancel',ev=>{ev.preventDefault();endDialog()});
on(dialogT,'click',ev=>{if(ev.target===dialogT){const b=dialogT.getBoundingClientRect();if(ev.clientX<b.left||ev.clientX>b.right||ev.clientY<b.top||ev.clientY>b.bottom)endDialog()}});
if(unmatched)chooseT('来源 '+focusFX+' 暂无匹配的风险事件。请选择要分析的独立案例，该来源不会附入。');
return {team:true,home:homeT,help:()=>helpT(),dispose(){disposed=true;life.abort();endDialog();host.classList.remove('t-host')}};

}

function library89(){
 const terms=read89(scope).db.active||knowledgeDesk(null,'',makeBridge());
 const final=terms.filter(k=>k.id!=='KB-006'&&k.id!=='KB-001'&&k.id!=='KB-002');
 return final.map(k=>({...k,origin:'09 知识中心 · '+k.version+' · '+k.source,kver:k.version,version:parseInt(String(k.version).replace(/[^\d].*?(\d)/,'$1'))||1,tags:[],cases:(k.cases||[]).map(Number).filter(n=>n&&n<=rows.length)}))
}
function makeBridge(){
 const data=read89(scope),urls=ST.__workUrls??=new Map();
 const save=()=>store89(scope),get=async id=>files89.get(id)||await fileStore89(id).catch(()=>null);
 async function put(file){
  const id='WF-'+Date.now()+'-'+Math.random().toString(36).slice(2);
  try{await fileStore89(id,file)}catch{files89.set(id,file);note('附件仅能在本页暂存，请保留原件。')}
  return id
 }
 async function getURL(f){
  if(f.asset)return suppliedPhotos[f.asset]||'';
  if(f.srcId)return lookup(f.srcId)?.src||'';
  if(!urls.has(f.id)){
   const blob=f.proof?await file05(f.id).catch(()=>null):await get(f.id);
   if(!blob)return '';
   urls.set(f.id,URL.createObjectURL(blob))
  }
  return urls.get(f.id)
 }
 async function media(id){
  const j=data.jobs.find(q=>q.id===id);
  const fs=id==='GD-018'?[{name:'原工单侧墙纹理 · 历史演练照片',asset:'crack-before'}]:(j?.feedback||[]).flatMap(v=>v.photos||[]);
  return Promise.all(fs.map(async f=>({name:f.name,url:await getURL(f)})))
 }
 function refs(id){
  const list=rows.flatMap(r=>r.st.krefs||[]).filter(v=>v.id===id);
  for(const j of data.jobs)for(const ref of j.references||[])if(ref.id===id)list.push({...ref,fx:j.id});
  const key='xunlian-06-v1-'+scope;
  let b=ST.__teamCache?.[key];if(!b)try{b=JSON.parse(localStorage.getItem(key)||'null')}catch{}
  for(const run of b?.runs||[])for(const k of run.refs||[])if(k.id===id&&k.kver)list.push({id,version:k.kver,fx:run.fx,section:'06 知识检索 · '+run.id,by:'研判智能体',at:run.steps[1]?.at||run.at});
  return list
 }
 function risk(id){ST.__showOrderRisk=id;return open('risk',true,id)}
 function cite(v){
  const q=rows.find(r=>r.id===v.fx);
  if(!q||!v.text||!v.id||!v.version)throw Error('请确认目标研判和引用段落。');
  const list=q.st.krefs??=[];
  if(!list.some(c=>c.id===v.id&&c.version===v.version&&c.section===v.section&&c.text===v.text)){
   const x={...v,at:beijing()};list.unshift(x);q.st.log.push({at:x.at,title:'引用 '+v.id+' '+v.version,desc:v.by+' · '+v.section});persist()
  }
  return risk(q.id)
 }
 function availableOrders(){
  if(!data.initialized)orderDesk(null,'',makeBridge());
  return data.jobs.filter(j=>j.stage!=='已销号')
 }
 function bindOrder(target,v){
  const j=availableOrders().find(j=>j.id===target);
  if(!j)throw Error('请确认目标工单仍在办理中。');
  const refs=j.references??=[];
  if(!refs.some(k=>k.id===v.id&&k.version===v.version&&k.section===v.section&&k.text===v.text)){
   const at=beijing();
   refs.unshift({...v,at});j.logs.push({title:'关联知识条目',by:v.by,at,desc:[v.id,v.version,v.title,v.section].join(' · ')});save()
  }
  return open('orders',true,target)
 }
 return {data,db:data.db,cases:data.cases,media,save,get,put,getURL,refs,cite,risk,availableOrders,bindOrder,order:id=>open('orders',true,id),risks:rows.map(q=>({id:q.id,title:q.title,site:tunnels[q.site],tube:q.tube,meter:q.m}))}
}

function orderDesk(host,focus,X){
const E=esc,I=icon,dbO=X.data,jobs=dbO.jobs,nowO=()=>beijing(),offsetO=(mins,base=Date.now())=>beijing(base+mins*60000),msO=t=>Date.parse(t.replace(' ','T')+'+08:00');
const numO=n=>String(n).padStart(3,'0'),shortO=t=>t?.slice(5,16)||'—',posO=j=>j.tube+' '+j.meter+' m',locO=j=>j.site+' · '+posO(j);
const phasesO=['待受理','处置中','待复检','退回','待销号','已销号'],colorsO=['#ffbf72','#69b8ff','#b6a3ff','#ff908a','#54e2dc','#4ae0b4'];
const typesO=['现场复核','设施维修','机电检修','环境核查','通道清障'],crewO=[
 {name:'结构巡检组',lead:'陈宇',work:[0],sites:[0,1,2]},
 {name:'隧道养护一组',lead:'王斌',work:[1,0,4],sites:[0,1,2]},
 {name:'隧道养护二组',lead:'李峰',work:[1,0,4],sites:[3,4]},
 {name:'机电维护组',lead:'周航',work:[2],sites:[0,1,2,3,4]},
 {name:'环境巡检组',lead:'刘静',work:[3],sites:[0,1,2,3,4]},
 {name:'应急协调组',lead:'林涛',work:[4,3],sites:[0,1,2,3,4]}
];
const findO=id=>jobs.find(v=>v.id===id),riskO=id=>rows.find(v=>v.id===id),stageO=j=>phasesO.indexOf(j.stage),latestO=j=>j.feedback.at(-1);
const colorO=j=>colorsO[stageO(j)],doneO=j=>j.stage==='已销号',overO=j=>!doneO(j)&&j.due&&j.due<nowO(),groupO=j=>j.stage==='待复检'?j.reviewer:j.stage==='待销号'?j.dispatch:j.owner;
const newIdO=()=>{let id;do{id='GD-'+numO(++dbO.serial)}while(findO(id));return id};
const rankO=(site,type)=>crewO.map((v,i)=>{
 const match=v.work.includes(typesO.indexOf(type)),local=v.sites.includes(tunnels.indexOf(site)),load=jobs.filter(x=>x.team===v.name&&!doneO(x)).length;
 return {...v,i,match,local,load,score:40*match+18*local+(v.work[0]===typesO.indexOf(type)?7:0)-Math.min(12,load*2)}
}).sort((a,b)=>b.score-a.score);
const orderFor=r=>r&&(findO(r.st.order?.id)||jobs.find(j=>j.fx===r.id&&!j.next));
const evtO=(j,title,by,desc,at=nowO())=>j.logs.push({title,by,desc,at});
const linkTask=j=>taskList.find(t=>t.id===j.task);
function syncO(j,title,by){
 const r=riskO(j.fx);
 if(!r||j.next)return;
 const st=r.st,prior=st.order||{},v=stageO(j),e=r.ev>=0?events[r.ev]:null,stat=[0,1,2,1,2,3][v];
 st.order={...prior,id:j.id,person:j.team,owner:j.owner,stage:stat,flow:j.stage,at:j.created,origin:prior.origin||'08 工单闭环',requirement:j.requirement,notes:[...new Set([...(prior.notes||[]),...(st.teamNotes||[]).map(t=>t.run)])],feedback:latestO(j)?.desc||'',final:j.result||j.review?.desc||'',managed:true,deadline:j.due};
 if(j.parent)st.order.parent=j.parent;
 if(doneO(j)){if(st.name||st.review)st.initialReview??={name:st.name,review:st.review,decision:st.decision};st.phase=3;st.name=by;st.review=j.result;st.decision='归档';st.request='';st.level='已回填'}
 if(title)st.log.push({title:j.id+' · '+title,desc:by+' · '+j.stage+(j.result?' · '+j.result:''),at:nowO()});
 if(e){
  e.stage=stat;
  if(title)e.logs.push('工单 '+j.id+' · '+shortTime(Date.now())+'　'+j.stage);
  if(stat===3&&selectedEvent===e.id)selectedEvent=null;
  window.inspection.remember()
 }
 persist()
}
function makeO(q){
 const t=crewO.find(v=>v.name===q.team)||crewO[0];
 const j={fx:'',task:'',owner:t.lead,dispatch:'值班主管',reviewer:'赵宁',feedback:[],logs:[],proof:[],requirement:'记录位置、时间、处置情况及现场证据。',checks:['位置与对象一致','现场资料完整','处理结论明确'],closed:'',result:'',stage:'待受理',...q};
 j.taskUid=linkTask(j)?.uid||'';return j
}
function baseRiskO(r){
 return {fx:r.id,site:tunnels[r.site],tube:r.tube,meter:r.m,task:r.task,type:typesO[r.cat===0?0:r.cat===1?2:3],src:r.src||'',det:r.det?.run||(r.n===1?'JC-001':''),fact:r.fact,title:r.n===1?'疑似衬砌裂缝复核':r.title,requirement:r.st.review||r.st.submit||r.advice,
 checks:r.n===1?['洞别、里程和现场位置可核对','局部影像有尺度参照，拍摄角度有记录','核查说明与现场结论完整']:['点位和设备信息可核对','工作记录及现场照片完整','复核结果满足建单要求']}
}
function seedO(){
 const initialized=dbO.initialized;
 if(!initialized){
  dbO.initialized=true;
  const sample=(no,title,site,tube,m,type,unit,stage,elapsed,remain,asset='')=>{
   const created=offsetO(-elapsed),j=makeO({id:'GD-'+numO(no),title,site:tunnels[site],tube,meter:m,type:typesO[type],team:crewO[unit].name,stage:phasesO[stage],created,due:offsetO(remain),template:true,asset,task:no===18?'XL-018':'',fact:title+' · 区域运维演练台账'});
   evtO(j,'登记派发',j.dispatch,j.requirement,created);
   if(stage>0){j.taken=offsetO(7,msO(created));evtO(j,'受理任务',j.owner,'已核对现场要求。',j.taken)}
   if(stage===5){
    const took=[87,236,116,66,52][type]+(no%4)*17,at=offsetO(took-27,msO(created)),desc=no===18?'已核实右洞 112 米侧墙纹理位置，旧片拍摄角度不同，缺少可比尺度。':'按建单要求完成'+title+'，保留演练工作记录。';
    j.feedback.push({at,by:j.owner,work:'核对点位并复查现场情况。',desc,completed:at,photos:asset?[{asset,name:'现场演练照片'}]:[]});evtO(j,'提交反馈',j.owner,desc,at);
    j.review={who:j.reviewer,desc:no===18?'历史照片可用于核对位置与材料清单，不能推算本次裂缝宽度。':'现场复核完成，验收通过。',at:offsetO(took-11,msO(created))};
    evtO(j,'验收通过',j.reviewer,j.review.desc,j.review.at);j.closed=offsetO(took,msO(created));j.result=j.review.desc;evtO(j,'销号归档',j.dispatch,j.result,j.closed)
   }
   jobs.push(j)
  };
  sample(12,'检修道异物清理',1,'左洞',85,4,5,0,26,360);
  sample(13,'排水沟淤积核查',2,'右洞',121,0,1,0,47,750);
  sample(14,'机柜运行灯检查',4,'左洞',192,2,3,1,165,-25,'cabinet-before');
  sample(15,'排水槽修复',3,'右洞',458,1,2,1,75,240);
  sample(18,'右洞衬砌纹理复核记录',0,'右洞',112,0,0,5,10080,-9700,'crack-before');
  [['洞口照明灯复检',3,195,2,3],['侧沟积水复查',0,82,0,0],['风机柜运行灯维护',1,219,2,3],['检修通道清障',2,117,4,5],['环境监测仪复测',0,148,3,4],['排水管修复',3,325,1,2],['检修道护栏复查',4,260,0,2]].forEach(([t,x,m,k,c],i)=>sample(19+i,t,x,i%2?'右洞':'左洞',m,k,c,5,1500+735*i,980-1500-735*i,i===2?'cabinet-after':''));
  const r=rows[0];
  if((!focus||focus==='GD-018')&&r.record&&!r.discrepancy&&!r.st.order&&!r.st.log.length&&!r.st.proof.length&&!r.st.decision&&!r.det?.reviewer&&!ST.__teamCache?.['xunlian-06-v1-'+scope]?.runs?.length){
   const j=makeO({...baseRiskO(r),id:'GD-001',team:crewO[0].name,stage:'待复检',created:offsetO(-70),due:offsetO(1440).slice(0,10)+' 16:00:00',demo:true});
   j.taken=offsetO(-62);evtO(j,'确认派发',j.dispatch,'演练工单，核对暗纹与接缝。',j.created);evtO(j,'受理任务',j.owner,'确认点位与验收要求。',j.taken);
   const v={by:j.owner,at:offsetO(-12),completed:offsetO(-14),work:'核对洞别和里程，补拍侧墙及带尺局部图。',desc:'右洞 112 米已定位，复拍时记录了尺度参照。照片只作演练核查，不能据此判断宽度变化。',photos:[{name:'侧墙定位照 · 演练',asset:'crack-before'},{name:'带尺复拍 · 演练',asset:'crack-after'}]};
   j.feedback.push(v);evtO(j,'提交复检',v.by,v.desc,v.at);jobs.unshift(j);syncO(j,'演练资料已提交',j.owner)
  }
 }
 for(const r of rows){
  const o=r.st.order;if(!o||findO(o.id))continue;
  const t=crewO.find(x=>x.name===o.person)||crewO[r.cat===1?3:r.cat===2?4:1];
  const j=makeO({...baseRiskO(r),team:t.name,id:o.id,stage:phasesO[[0,1,2,5][o.stage]],created:o.at||nowO(),due:offsetO(1380),requirement:o.requirement||r.advice,origin:o.origin,owner:crewO.some(x=>x.name===o.person)?t.lead:o.person||t.lead,asset:r.n===2?'cabinet-before':''});
  evtO(j,'同步原单',j.dispatch,(o.origin||'风险研判')+' · '+j.requirement,j.created);
  if(o.stage){j.taken=j.created;evtO(j,'受理任务',j.owner,'原工单已受理，继续跟踪。',j.taken)}
  if(o.feedback||o.stage>=2){
   const v={by:j.owner,completed:nowO(),at:nowO(),work:'原单维修反馈',desc:o.feedback||'已提交维修记录，待补充同点位原图。',photos:r.st.proof.filter(p=>p.fileId).map(p=>({name:p.name,id:p.fileId,proof:true}))};
   j.feedback.push(v);evtO(j,'原单反馈',v.by,v.desc,v.at)
  }
  if(o.stage===3){j.result=o.final||r.st.review||'原单已闭环';j.closed=r.st.log.at(-1)?.at||nowO();evtO(j,'销号归档',r.st.name||j.reviewer,j.result,j.closed)}
  jobs.splice(jobs[0]?.id==='GD-001'?1:0,0,j);syncO(j,'',j.owner)
 }
 X.save()
}
seedO();
if(!host)return;
const getO=s=>host.querySelector(s),lifeO=new AbortController(),listenO=(n,e,fn)=>n.addEventListener(e,fn,{signal:lifeO.signal});
const panelO=document.createElement('div'),modalO=document.createElement('dialog');
let currentO=focus&&findO(focus)||orderFor(riskO(focus))||findO(dbO.active)||jobs[0],tabO='all',modeO='detail',lockO=false,tokenO=0,disposedO=false;
let actorO=dbO.actor||'赵宁',draftO=null,pausedO=false;
const filterZero=()=>({phase:'',site:'',type:'',team:'',deadline:'',word:''});
let conditions=filterZero();
const filteredO=(phase=true)=>jobs.filter(j=>{
 const f=conditions;if(tabO==='mine'&&(doneO(j)||groupO(j)!==actorO))return false;
 if(phase&&f.phase&&j.stage!==f.phase||f.site&&j.site!==f.site||f.team&&j.team!==f.team||f.type&&j.type!==f.type)return false;
 if(f.deadline==='late'&&!overO(j)||f.deadline==='today'&&(doneO(j)||j.due.slice(0,10)!==nowO().slice(0,10))||f.deadline==='soon'&&(doneO(j)||overO(j)||j.due>offsetO(1440)))return false;
 return !f.word||[j.title,j.site,j.team,j.owner,j.id,j.fx,j.task,posO(j)].join('').replace(/\s/g,'').toLowerCase().includes(f.word.replace(/\s/g,'').toLowerCase())
});
const viewO=(j,full=false)=>{
 if(full){tabO='all';conditions=filterZero()}
 modeO='detail';currentO=j||filteredO()[0];if(j)dbO.active=j.id;X.save();closeO();drawO()
};



const oi=['oAccept','oFix','oReview','oBack','oBox','oClose'];
const btnO=(k,t,cl='',attr='')=>`<button type="button" class="o-btn ${cl}" data-oa="${E(k)}" ${attr}>${t}</button>`;
const linkO=(k,t,ic='',cl='')=>btnO(k,(ic?I(ic):'')+E(t),'link '+cl);
const tagO=(j)=>`<span class="o-badge" style="--oc:${colorO(j)}">${j.stage}</span>`;
const kvO=(k,v)=>`<div class="o-kv"><span>${E(k)}</span><b>${E(v||'—')}</b></div>`;
const infoO=(s,w=false)=>`<div class="o-info ${w?'warn':''}">${I('i')}<span>${E(s)}</span></div>`;
const headO=(ic,t,tools='')=>`<div class="o-line o-h"><h3>${I(ic)}${E(t)}</h3>${tools}</div>`;
const titleO=()=>`<div class="o-title o-line"><div class="o-inline"><h1><i>08</i>工单闭环</h1><div class="o-nav">${[['all','全部工单','lList'],['mine','我的待办','lUser'],['stats','统计分析','oStat']].map(([k,t,i])=>btnO('tab:'+k,I(i)+t,'nav '+(k===tabO?'on':''))).join('')}</div></div>
 <div class="o-inline">${linkO('actor',actorO,'lUser')+linkO('help','演练说明','i')+btnO('new',I('lPlus')+'新建工单','solid')}</div></div>`;
function cardsO(){
 const f=filteredO(false);
 return `<div class="o-cards">${phasesO.map((v,i)=>{const n=f.filter(j=>j.stage===v).length;return btnO('phase:'+i,`<i>${I(oi[i])}</i><span>${v}</span><b>${n}</b>`,'phase '+(conditions.phase===v?'on':''),`style="--oc:${colorsO[i]}" aria-pressed="${conditions.phase===v}"`)}).join('')}</div>`
}
function listO(list){
 const set=Object.values(conditions).some(Boolean);
 return `<aside class="o-card o-queue">${headO('lList',(tabO==='mine'?'待办清单':'工单清单')+'　'+list.length,'<div class="o-inline">'+(set?linkO('clear','清除'):'')+linkO('filter','筛选','lFilter')+'</div>')}
 <div class="o-items">${list.map(j=>btnO('select:'+j.id,`<span class="o-line"><strong>${E(j.id)}</strong>${tagO(j)}</span><b>${E(j.title)}</b><small>${E(locO(j))}</small><small class="o-line"><span>${E(j.team)} · ${E(j.owner)}</span><em class="${overO(j)?'late':''}">${doneO(j)?shortO(j.closed)+' 销号':overO(j)?'已逾期':shortO(j.due)+' 前'}</em></small>`,'ticket '+(j===currentO?'on':''))).join('')||'<div class="o-empty">当前条件下没有工单。'+linkO('clear','清除筛选')+'</div>'}</div>
 <div class="o-line o-tail"><small>${set?'已按条件筛选':'本机演练台账'} · ${list.filter(overO).length} 项逾期</small>${linkO('ledger','查看台账','oStat')}</div></aside>`
}
const flowO=j=>{
 const at=[0,1,2,1,3,4][stageO(j)];
 return `<div class="o-flow">${['派发','受理','反馈','复检','销号'].map((v,i)=>`<div class="${i<=at?'passed':i===at+1?'active':''}"><i>${i<=at?I('lCheck'):i+1}</i><span>${j.stage==='退回'&&i===2?'退回补充':i<=at?'已'+v:'待'+v}</span></div>`).join('')}</div>`
};
function radarO(j){
 const r=riskO(j.fx),a=r?.points||[],p=(i,n)=>[140+Math.sin(i*Math.PI/3)*n,97-Math.cos(i*Math.PI/3)*n],xy=(i,n)=>p(i,n).join(',');
 if(!a.some(Number.isFinite))return `<div class="o-archive">${kvO('来源',j.fx||j.task||'人工登记')+kvO('建单时间',shortO(j.created))+kvO('派发人',j.dispatch)+kvO('复检人',j.reviewer)+kvO('反馈版本',j.feedback.length?j.feedback.length+' 版':'暂无反馈')}<small>暂无六维依据，保留实际办理记录。</small></div>`;
 const all=a.every(Number.isFinite),full=a.filter(Number.isFinite).length;
 return btnO('radar',`<svg class="o-radar" viewBox="0 0 280 196" aria-label="六维处置优先级依据"><g stroke="#31597a" stroke-width="1" fill="none">${[1,2,3,4,5].map(n=>`<polygon points="${axes.map((_,i)=>xy(i,n*12)).join(' ')}"/>`).join('')}${axes.map((_,i)=>`<path d="M140,97 L${xy(i,60)}"/>`).join('')}</g>
 <g stroke="#46e4d1" stroke-width="2" fill="#45f5cf24">${all?`<polygon points="${a.map((v,i)=>xy(i,v*12)).join(' ')}"/>`:a.map((v,i)=>{const k=(i+1)%6;return v&&a[k]?`<path fill="none" d="M${xy(i,v*12)} L${xy(k,a[k]*12)}"/>`:''}).join('')}
 ${a.map((v,i)=>v?`<circle fill="#092838" stroke-width="2.4" cx="${p(i,v*12)[0]}" cy="${p(i,v*12)[1]}" r="3.2"/>`:'').join('')}</g>
 ${axes.map((name,i)=>{const x=[140,236,236,140,44,44][i],y=[13,53,124,178,124,53][i];return `<text x="${x}" y="${y}" text-anchor="middle" fill="#bdd8ec" font-size="13">${shortAxis(name)}<tspan x="${x}" dy="14" font-size="12" fill="${a[i]?'#74f1dc':'#ffbd6a'}">${a[i]||'未评估'}</tspan></text>`}).join('')}</svg><small>已评估 ${full} / 6 项　·　查看依据 ›</small>`,'radar')
}
function shortAxis(n){return n.replace('历史复发性','历史复发').replace('处置复杂度','复杂程度').replace('处置紧迫性','处置紧迫')}
function proofList(j){
 const parent=j.parent&&findO(j.parent),r=riskO(j.fx);
 const items=[];
 const add=(obj,origin)=>{if(obj&&!items.some(x=>x.id&&x.id===obj.id||x.asset&&x.asset===obj.asset))items.push({...obj,origin})};
 if(j.src&&lookup(j.src)?.src&&lookup(j.src).kind==='image')add({srcId:j.src,name:'巡检原图'},j.src);
 if(j.asset)add({asset:j.asset,name:'演练资料'},'示例影像');
 for(const p of r?.st.proof||[])if(p.fileId)add({id:p.fileId,proof:true,name:p.name},'05 补证');
 for(const p of parent?.feedback||[])for(const f of p.photos)add(f,'原单 '+parent.id);
 for(const f of j.proof)add(f,'登记附件');
 j.feedback.forEach((v,i)=>v.photos.forEach(f=>add(f,'现场反馈 V'+(i+1))));
 return items
}
function compareO(j){
 const files=proofList(j);
 if(!files.length)return `<div class="o-nopic">${I('oPhoto')}<b>尚无可对照影像</b><small>${E(j.fact||'提交反馈后可核查现场资料。')}</small>${linkO('detail','查看登记依据','lDoc')}</div>`;
 const first=Math.max(0,files.findIndex(v=>v.asset==='crack-before')),last=files.length-1,pair=first!==last;
 return `<div class="o-compare" style="--cut:50%"><img data-img="${first}" alt="${E(files[first].name)}">
 ${pair?`<img data-img="${last}" class="o-after" alt="${E(files[last].name)}"><div class="o-divider"><i>${I('oMove')}</i></div><input aria-label="拖动对照两张影像" type="range" min="1" max="99" value="50" class="o-slider">`:''}
 <div class="o-line o-picture-label"><span>${E(files[first].asset==='crack-before'?'侧墙定位照':files[first].origin)}</span>${pair?'<span>'+E(files[last].asset==='crack-after'?'带尺复拍':files[last].origin)+'</span>':''}</div></div>
 <div class="o-line o-picture-foot"><small>${pair?'拖动分隔线查看两张影像':'仅有一张影像，待补齐对照资料'}</small>${linkO('gallery:'+first,'全部影像 '+files.length,'oEye')}</div>`
}
async function fillPhotos(root,j){
 const fs=proofList(j);
 for(const node of root.querySelectorAll('[data-img]')){
  const f=fs[Number(node.dataset.img)];if(!f)continue;
  const url=await X.getURL(f);if(disposedO||!node.isConnected)continue;
  if(url)node.src=url;else node.alt='本机附件缺失，请核查原件'
 }
}
function footO(j){
 const next=[['take','受理任务'],['feedback','提交反馈'],['pass','验收通过'],['feedback','补充反馈'],['finish','确认销号'],['case','提交案例草稿']][stageO(j)];
 const has=dbO.cases.some(x=>x.order===j.id)||j.id==='GD-018';
 const a=j.next?['child','查看维修单']:doneO(j)&&has?['case','查看关联案例']:next;
 return `<div class="o-footer o-line"><div class="o-inline">${linkO('detail','工单详情','lDoc')+linkO('log','流转记录','lTime')+linkO('export','导出','ixdown')}</div><div class="o-inline">
 ${j.stage==='待复检'?btnO('back','退回补充')+(j.type==='现场复核'?btnO('repair','转维修工单'):''):''}
 ${btnO(a[0],I(doneO(j)?'lBook':'lCheck')+a[1],'solid')}</div></div>`
}
function mainO(j){
 if(!j)return '<section class="o-card o-empty">请切换筛选条件或选择其他办理人。</section>';
 const r=riskO(j.fx),v=latestO(j),check=r?.points?.some(Number.isFinite);
 return `<section class="o-card o-desk"><div class="o-scroll">
 <div class="o-case"><div class="o-line"><h2><span>${E(j.id)}</span>${E(j.title)}${tagO(j)}</h2>${j.fx?linkO('risk',j.fx+' 研判依据','shield'):j.parent?linkO('parent','原工单','file'):linkO('detail','登记依据','file')}</div>
 <div class="o-line o-sub"><span>${I('lPin')}${E(locO(j))}　·　${E(j.type)}</span>${j.task?linkO('task',j.task,'tpLink'):'<small>人工登记</small>'}</div>
 <div class="o-meta">${kvO('责任班组',j.team)+kvO('经办人',j.owner)+kvO('复检人',j.reviewer)+kvO(doneO(j)?'销号时间':overO(j)?'办理期限 · 逾期':'办理期限',shortO(j.closed||j.due))}</div></div>
 ${flowO(j)}
 <div class="o-evidence"><div class="o-summary">${headO('oPhoto','现场证据',j.src?linkO('original','查看原件','oEye'):linkO('detail','材料清单'))}${compareO(j)}</div>
 <div class="o-summary">${headO(check?'fxRadar':'lDoc',check?'处置优先级':'办理摘要',check?'<small>05 研判</small>':'')}${radarO(j)}</div></div>
 <div class="o-details"><div>${headO('lCheck','验收要求',j.references?.length?linkO('book','关联资料 '+j.references.length,'lBook'):'')}<ul>${j.checks.map(t=>'<li>'+E(t)+'</li>').join('')}</ul></div>
 <div>${headO('lDoc',doneO(j)?'销号结论':j.stage==='退回'?'退回要求':j.review?'复检意见':v?'现场反馈 V'+j.feedback.length:'办理要求',v?linkO('versions','历次反馈','lDoor'):'')}<p>${E(j.result||j.rejection?.desc||j.review?.desc||v?.desc||j.requirement)}</p>
 <small>${E(j.rejection?.who||j.closer||j.review?.who||v?.by||j.dispatch)}　${shortO(j.closed||j.rejection?.at||j.review?.at||v?.at||j.created)}</small></div></div>
 </div>${footO(j)}</section>`
}
function drawO(){
 if(disposedO)return;
 const y=getO('.o-items')?.scrollTop||0;
 const list=filteredO();if(!list.includes(currentO))currentO=list[0];
 panelO.innerHTML=titleO()+(tabO==='stats'?'<div class="o-stats"></div>':cardsO()+'<div class="o-stage">'+listO(list)+mainO(currentO)+'</div>');
 if(tabO==='stats')orderStats(getO('.o-stats'),jobs,id=>viewO(findO(id),true),{esc,download,now:beijing()});
 else{
  getO('.o-items').scrollTop=y;
  if(currentO){fillPhotos(panelO,currentO);
   const active=getO('.ticket.on'),parent=getO('.o-items');
   if(active){const a=active.getBoundingClientRect(),p=parent.getBoundingClientRect();if(a.bottom>p.bottom||a.top<p.top)parent.scrollTop+=a.top-p.top;if(a.left<p.left||a.right>p.right)parent.scrollLeft+=a.left-p.left}
  }
 }
 try{history.replaceState({layer:'orders',woid:currentO?.id||'',otab:tabO},'','#orders')}catch{}
}


const wrapO=(content,cls='')=>`<div class="o-group ${cls}">${content}</div>`;
const stackO=(...items)=>'<div class="o-stack">'+items.join('')+'</div>';
const gridO=(...items)=>'<div class="o-grid">'+items.join('')+'</div>';
const inputO=(n,t,v='',attr='required',kind='text')=>`<label class="o-field"><span>${E(t)}</span><input name="${n}" type="${kind}" value="${E(String(v??''))}" ${attr.includes('maxlength')?'':'maxlength="75"'} ${attr}></label>`;
const areaO=(n,t,v='',hint='',lines=2)=>`<label class="o-field"><span>${E(t)}</span><textarea name="${n}" required maxlength="1200" rows="${lines}" placeholder="${E(hint)}">${E(v||'')}</textarea></label>`;
const checkO=(n,t)=>`<label class="o-check"><input name="${n}" type="checkbox" required><span>${E(t)}</span></label>`;
function selectO(n,t,items,chosen,attr=''){
 return `<label class="o-field"><span>${E(t)}</span><select name="${n}" ${attr}>${items.map(x=>{const [v,l]=Array.isArray(x)?x:[x,x];return `<option value="${E(String(v))}" ${v===chosen?'selected':''}>${E(l)}</option>`}).join('')}</select></label>`
}
const photosO=(req=false)=>inputO('photos',req?'现场照片 · 可多选':'登记照片 · 选填','','multiple accept="image/jpeg,image/png,image/webp" '+(req?'required':''),'file');
const dtO=(t=nowO())=>t.replace(' ','T').slice(0,16);
function popO(title,html,actions='',wide=false){
 modalO.classList.toggle('wide',wide);modalO.setAttribute('aria-labelledby','o-caption');
 modalO.innerHTML=`<div class="o-pophead o-line"><h2 id="o-caption">${E(title)}</h2>${btnO('close','×','link','aria-label="关闭窗口"')}</div><div class="o-modal-body">${html}</div><div class="o-error" role="alert" hidden></div><div class="o-popfoot">${actions||btnO('close','返回工单','solid')}</div>`;
 if(!modalO.open)modalO.showModal();
 if(currentO)fillPhotos(modalO,currentO)
}
const formO=(k,title,content,ok,wide=false)=>popO(title,`<form data-of="${k}" id="o-form">${content}</form>`,btnO('close','取消')+`<button class="o-btn solid" form="o-form" type="submit">${E(ok)}</button>`,wide);
function errorO(e){const msg=e.message||String(e),d=modalO.querySelector('.o-error');if(!d||!modalO.open)return note(msg);d.hidden=false;d.textContent=msg}
const refsO=j=>[j.fx,j.task,j.det,j.src].filter(Boolean).join('  /  ');
const introO=j=>wrapO(headO('lPin',j.id+'　'+j.title,tagO(j))+kvO('办理点位',locO(j))+kvO('责任班组',j.team+' · '+j.owner)+kvO('办理期限',j.due));
const galleryO=j=>'<div class="o-picks">'+proofList(j).map((f,i)=>btnO('gallery:'+i,`<img data-img="${i}" alt=""><span>${E(f.name)}<small>${E(f.origin)}</small></span>`,'pick')).join('')+'</div>';
const auditO=j=>'<div class="o-trace">'+[...j.logs].reverse().map(t=>`<div><b>${E(t.title)}</b><small>${E(t.at)}　${E(t.by)}</small><p>${E(t.desc)}</p></div>`).join('')+'</div>';
const versionsO=j=>j.feedback.map((v,i)=>wrapO(headO('lDoc','现场反馈 V'+(i+1),'<small>'+E(v.by)+' · '+E(v.at)+'</small>')+kvO('工作记录',v.work)+kvO('处置说明',v.desc)+kvO('完成时间',v.completed)+kvO('照片',v.photos.map(f=>f.name).join('、')||'原记录未附照片')+(v.returned?infoO('退回人 '+v.returned.who+' · '+v.returned.at+'　'+v.returned.desc,true):''))).reverse().join('');
function contentO(j){
 const r=riskO(j.fx),parent=findO(j.parent);
 return stackO(introO(j),wrapO(headO('lDoc','登记依据')+kvO('建单时间',j.created)+kvO('人员分工',j.dispatch+' 派发 · '+j.reviewer+' 复检')+kvO('来源记录',refsO(j)||'人工登记')+kvO('原始事实',j.fact)+kvO('办理要求',j.requirement)+kvO('验收清单',j.checks.join('\n'))+(parent?kvO('转自复核单',j.parent+' · '+latestO(parent)?.desc):'')+(j.next?kvO('转至维修单',j.next):'')+(j.review?kvO('复检结论',j.review.desc+' · '+j.review.who+' · '+j.review.at):'')+(j.closed?kvO('销号归档',j.closed+' · '+j.result):'')),
 ...(r?.st.teamNotes||[]).map(t=>wrapO(headO('lDoc','协同清单 · '+t.run+' '+t.version)+kvO(t.who,t.text))),
 ...[...(j.references||[]),...(parent?.references||[]),...(r?.st.krefs||[])].map(c=>wrapO(headO('lBook',c.id+' · '+c.version+' · '+c.section)+kvO('引用原文',c.text)+kvO('出处',c.source)+kvO('引用记录',c.by+' · '+c.at))),
 ...(r?.st.proof||[]).map(p=>wrapO(kvO('研判补证',[p.name,p.desc||p.text||p.note,p.at].filter(Boolean).join(' · ')))),
 galleryO(j),versionsO(j))
}
function showO(j){
 popO('工单详情　'+j.id,contentO(j),(j.references?.length?linkO('book','查看关联原文'):'')+(j.src?linkO('original','查看原件'):'')+(j.parent?btnO('parent','原工单 '+E(j.parent)):'')+(j.next?btnO('child','维修单 '+E(j.next)):'')+(j.fx?btnO('risk','研判记录'):'')+btnO('log','流转记录')+btnO('close','返回工单','solid'),true)
}
function showFileO(j,id){
 const fs=proofList(j),idx=Number(id),f=fs[idx];
 if(!f)return popO('建单原始记录',wrapO(kvO('来源',refsO(j))+kvO('原始事实',j.fact)+kvO('建单要求',j.requirement)),(j.fx?btnO('risk','核对研判依据'):'')+btnO('close','返回工单','solid'));
 const origin=`<img class="o-hero" data-img="${idx}" alt="${E(f.name)}">`;
 const img=f.srcId==='IMG-2026-0001'?`<div class="o-original"><label class="o-check"><input type="checkbox" checked>显示端侧初检标注 · JC-001 演练样例</label><div><figure>${origin}<i>疑似裂缝</i></figure></div></div>`:origin;
 popO(f.origin+'　'+f.name,stackO(img,infoO(f.asset?'影像来自《通用智能工单系统》的演练样例，供流程对照。':f.srcId?'来自中台采集记录 '+f.srcId+'。保存原件时保留原始影像，演练标注单独显示。':'来自 '+f.origin+'，请按实际拍摄角度、点位和参照物核对。'),galleryO(j)),linkO('file:'+idx,'保存原件','ixdown')+btnO('detail','工单详情')+btnO('close','返回工单','solid'),true)
}
function filterO(){
 const f=conditions,all=(n,t,a)=>selectO(n,t,[['','全部'],...a],f[n]);
 formO('filter','筛选工单',stackO(inputO('word','编号、事项、点位或经办人',f.word,'placeholder="如 GD-001 或 112"'),gridO(all('site','隧道名称',tunnels),all('team','责任班组',[...new Set(jobs.map(j=>j.team))]),all('type','工单类型',typesO),all('deadline','办理期限',[['late','逾期未结'],['today','今日到期'],['soon','24 小时内到期']]))),'应用筛选')
}
function ledgerO(){
 const list=filteredO();popO('工单台账　'+list.length+' 项',stackO(...list.map(j=>btnO('view:'+j.id,`<b>${E(j.id)}</b><span>${E(j.title)}<small>${E(locO(j))}</small></span><span>${E(j.team)}<small>${E(j.owner)} · ${E(shortO(j.due))} 前</small></span>${tagO(j)}`,'row')),list.length?'':infoO('没有符合条件的工单。')),btnO('filter','调整筛选')+btnO('close','返回工单','solid'),true)
}
function helpO(){
 popO('08 工单闭环 · 演练说明',stackO(wrapO(headO('lPin','从右洞 112 米开始')+kvO('对照证据','在 GD-001 拖动分隔线，核对侧墙和带尺复拍图。查看原件可打开中台巡检影像。')+kvO('复检退回','填写退回原因和补充要求。提交补拍照片后，用“历次反馈”回看原材料。')+kvO('验收销号','逐项核对验收要求，通过后另行确认销号。归档记录可生成待审案例。')+kvO('转入维修','现场复核需要维修时，派发关联新单并保留原单，事件跟随维修单继续办理。')),wrapO(headO('lUser','责任分工')+kvO('我的待办','点顶栏姓名切换当前办理人。受理和反馈归经办人，复检归复检人，销号归派发人。')+kvO('演练范围','全部工单可分角色演练。姓名用于记录签署人，未连接真实权限系统。')+kvO('保存范围','本机浏览器按巡检轮次存储。换浏览器或重置演练前请导出。')),infoO('带尺图等对照素材来自《通用智能工单系统》，影像及各维度仅供演练。')))
}
function eligibleO(r){return !orderFor(r)&&reviewed(r)&&r.st.decision==='现场复核'}
function beginO(r=null,parent=null){
 const repair=!!parent,base=repair?parent:r?baseRiskO(r):{site:tunnels[0],type:typesO[0],tube:'右洞',meter:'',title:'',checks:['点位与对象核对无误','现场照片和工作记录齐全','处理结果符合建单要求']};
 const existing=!repair&&orderFor(r),blocked=r&&!repair&&!eligibleO(r);
 const src=repair?'repair':r?.id||'manual';
 draftO={r,parent,src};
 const choose=repair?'':selectO('source','隐患来源',[['manual','人工登记'],...rows.slice(0,6).map(x=>[x.id,x.id+'　'+x.title+'　· '+(orderFor(x)?.id|| (eligibleO(x)?'已确认现场复核':'需确认去向'))])],src);
 if(existing||blocked){
  return popO('从研判记录建单',`<form data-of="create">${stackO(choose,wrapO(kvO('点位',locO(base))+kvO('研判依据',base.fact)+kvO('建议',base.requirement)),infoO(existing?'已有 '+existing.id+' · '+existing.stage+'。沿用原工单和办理记录。':'请先在 05 风险研判完成审核，确认去向为“现场复核”后再派发。',true))}</form>`,btnO('close','取消')+(existing?btnO('view:'+existing.id,'查看已有工单','solid'):btnO('verify:'+r.id,'前往 05 确认','solid')))
 }
 const type=repair?typesO[1]:base.type,rec=rankO(base.site,type)[0];
 const linked=!!(r||repair);
 const intro=linked?wrapO(headO('lPin',locO(base))+kvO('来源',[parent?.id,refsO(base)].filter(Boolean).join(' · '))+kvO('已知事实',base.fact)+kvO(repair?'复核反馈':'审核意见',repair?latestO(parent)?.desc:base.requirement)):'';
 const checks=repair?['维修范围与原核查位置相符','维修前后照片及施工记录完整','复检结论明确']:base.checks;
 const right=stackO(headO('lUser','派单建议'),'<div class="o-recommend"></div>',selectO('team','责任班组',crewO.map(t=>t.name),rec.name),gridO(inputO('owner','经办人',rec.lead,'required maxlength="14"'),inputO('reviewer','复检人',parent?.reviewer||'赵宁','required maxlength="14"')),inputO('due','办理期限 · 北京时间',dtO(offsetO(1440)).slice(0,11)+'16:00','required','datetime-local'),inputO('dispatch','派发负责人',parent?.dispatch||'值班主管','required maxlength="14"'),checkO('confirm',repair?'确认复核结论和责任班组，结束复核单并转入维修。':'已核对证据、责任人、验收要求及期限，确认派单。'));
 const left=stackO(choose,intro,linked?'':gridO(selectO('site','隧道名称',tunnels,base.site),gridO(selectO('tube','洞别',['右洞','左洞'],base.tube),inputO('meter','里程（米）','','required min="0" max="999999"','number'))),gridO(inputO('title','工单事项',repair?base.title.replace(/复核$/,'')+'维修':base.title,'required maxlength="40"'),repair?wrapO(kvO('任务类型',type)):selectO('type','任务类型',typesO,type)),!linked?areaO('fact','隐患描述','','记录现场情况及核查依据')+photosO():'',repair?areaO('transfer','转维修意见','','说明复核结果以及需维修的范围'):'',areaO('requirement',repair?'维修要求':'办理要求',repair?'':base.requirement,'说明要核查或处理的内容'),areaO('checks','验收要求 · 每行一项',checks.join('\n'),'',3));
 formO('create',repair?'转维修工单　'+parent.id:'隐患登记与派单',gridO(left,right),repair?'确认转维修':'确认派发',true);changeDraftO()
}
function changeDraftO(el){
 const form=modalO.querySelector('form'),{r,parent}=draftO;
 if(el?.name==='source')return beginO(riskO(el.value)||null);
 if(el&&!['site','team','type'].includes(el.name))return;
 const field=form.elements,site=field.site?.value||parent?.site||tunnels[r.site],type=field.type?.value||typesO[1];
 const all=rankO(site,type),best=all[0];if(el?.name!=='team')field.team.value=best.name;
 const t=all.find(x=>x.name===field.team.value);
 field.owner.value=t.lead;
 form.querySelector('.o-recommend').innerHTML=wrapO(kvO('推荐班组',best.name+' · 未结 '+best.load+' 项')+kvO('匹配依据',(best.local?'辖区内':'跨辖区')+' · '+(best.match?'专业匹配':'专业待核对'))+kvO('当前选择',t.name+' · 未结 '+t.load+' 项')+(!t.local||!t.match?infoO('当前班组'+(!t.match?'专业不符':'跨辖区')+'，请确认调配条件。',true):''))
}


function permitO(ok,m='工单环节已更新，请重新选择工单。'){if(!ok)throw Error(m)}
function canReviewO(j){
 return latestO(j)?.photos?.length||riskO(j.fx)?.st.proof.some(v=>v.fileId)
}
const signO=(who,label)=>inputO('by',label,who,'required maxlength="18"');
async function actO(k,v){
 const j=currentO,r=riskO(j?.fx);
 switch(k){
 case 'help':return helpO();
 case 'actor':return formO(k,'切换办理人',stackO(selectO('actor','当前办理人',[...new Set([actorO,...jobs.flatMap(q=>[q.owner,q.reviewer,q.dispatch])])].map(w=>[w,w+' · '+jobs.filter(q=>!doneO(q)&&groupO(q)===w).length+' 项待办']),actorO),infoO('待办按当前环节分配。经办人接单和反馈，复检人验收，派发人销号。')),'查看我的待办');
 case 'filter':return filterO();
 case 'clear':conditions=filterZero();return drawO();
 case 'ledger':return ledgerO();
 case 'new':return beginO();
 case 'view':return viewO(findO(v),true);
 case 'verify':closeO();return X.risk(v);
 case 'detail':return showO(j);
 case 'book':return popO('工单知识引用',stackO(...j.references.map((c,i)=>wrapO(headO('lBook',c.id+' · '+c.version,linkO('sourcebook:'+i,'查看原版本'))+kvO('段落',c.section)+kvO('原文',c.text)+kvO('出处',c.source)))),btnO('detail','工单详情')+btnO('close','关闭','solid'));
 case 'sourcebook':{const c=j.references[+v];closeO();return open('knowledge',true,c.id+'|'+c.version)}
 case 'risk':closeO();return X.risk(j.fx);
 case 'task':if(linkTask(j)){closeO();return linkedTask(j)}
  return popO('历史任务索引　'+j.task,stackO(introO(j),infoO('该任务属于历史归档批次，当前巡检列表中仅显示本轮数据。可在原工单核对照片和复检记录。'),versionsO(j)),btnO('detail','打开工单详情','solid'));
 case 'parent':return viewO(findO(j.parent),true);
 case 'child':return viewO(findO(j.next),true);
 case 'original':return showFileO(j,proofList(j).findIndex(v=>v.srcId===j.src));
 case 'gallery':return showFileO(j,+v);
 case 'file':{
  const f=proofList(j)[+v],src=await X.getURL(f);permitO(src,'未能读取该文件，请检查本机附件。');
  const a=document.createElement('a');a.href=src;a.download=f.asset?f.asset+'.jpg':f.srcId?f.srcId+'.'+(src.startsWith('data:image/png')?'png':'jpg'):f.name;a.click();return
 }
 case 'log':return popO('流转记录　'+j.id,stackO(introO(j),auditO(j)),btnO('detail','工单详情')+btnO('close','返回工单','solid'));
 case 'radar':return popO('六维处置优先级　'+r.id,stackO(wrapO(axes.map((a,i)=>kvO(a,(r.points[i]?r.points[i]+' / 5　'+scales[i][r.points[i]-1]:'未评估')+'\n'+explanation(r,i))).join('')),infoO('沿用 05 风险研判的演练依据。缺失项保持空白，不合计为风险等级。')),btnO('risk','查看研判依据')+btnO('close','返回工单','solid'));
 case 'versions':return popO('历次反馈　'+j.id,stackO(versionsO(j),galleryO(j)));
 case 'export':return exportO(j);
 case 'take':return formO(k,'受理任务',stackO(introO(j),wrapO(kvO('办理要求',j.requirement)+kvO('验收要求',j.checks.join('\n'))),signO(j.owner,'受理人'),checkO('confirm','已核对责任范围、办理期限和交付材料。')),'确认受理');
 case 'feedback':return formO(k,(j.rejection?'补充反馈':'提交反馈')+'　'+j.id,stackO(j.rejection?infoO(j.rejection.desc,true):'',wrapO(kvO('办理要求',j.requirement)+kvO('验收要求',j.checks.join('\n'))),gridO(signO(j.owner,'经办人'),inputO('completed','完成时间 · 北京时间',dtO(),'required','datetime-local')),photosO(true),areaO('work','工作记录','','填写现场操作、位置及取证过程'),areaO('desc','处置说明','','说明核查结论、尺寸参照及遗留事项'),infoO('支持 JPG、PNG、WebP。新资料会另存为 V'+(j.feedback.length+1)+'，原反馈及退回意见可随时回看。')),'提交复检');
 case 'back':return formO(k,'退回补充　'+j.id,stackO(wrapO(kvO('退回给',j.team+' · '+j.owner)+kvO('反馈内容',latestO(j)?.desc)),signO(j.reviewer,'复检人'),areaO('reason','退回原因','','指出材料或现场结果中的问题'),areaO('more','补充要求','','列出需补拍或说明的内容'),infoO('原反馈将保留。退回后由原经办人继续补充。')),'确认退回');
 case 'pass':if(!canReviewO(j))return popO('待补复检原图',stackO(introO(j),infoO('当前单缺少现场复检照片。请退回经办人补充原图，再按建单要求验收。',true)),btnO('close','返回')+btnO('back','退回补充','solid'));
  return formO(k,'复检验收　'+j.id,stackO(wrapO(kvO('工作记录',latestO(j)?.work)+kvO('反馈内容',latestO(j)?.desc)),galleryO(j),wrapO(headO('oReview','逐项核对验收要求')+j.checks.map((s,i)=>checkO('c'+i,s)).join('')),signO(j.reviewer,'复检人'),areaO('desc','复检意见','','记录核对结果、证据和结论'),infoO('通过后进入待销号，由派发负责人确认归档。')),'验收通过');
 case 'finish':return formO(k,'销号归档　'+j.id,stackO(introO(j),wrapO(kvO('复检人',j.review.who)+kvO('复检结论',j.review.desc)+kvO('关联来源',refsO(j)||'人工登记')),signO(j.dispatch,'销号负责人'),areaO('desc','归档结论',j.review.desc),checkO('confirm','已核对证据和复检结论，确认归档并更新关联记录。')),'确认销号');
 case 'repair':if(!canReviewO(j))return actO('pass');permitO(j.type===typesO[0]&&stageO(j)===2);return beginO(r,j);
 case 'case':{
  permitO(doneO(j)&&!j.next);
  if(j.id==='GD-018'||dbO.cases.some(q=>q.order===j.id))return open('knowledge',true,j.id==='GD-018'?'AL-018':'order:'+j.id);
  return formO(k,'提交案例草稿　'+j.id,stackO(wrapO(kvO('工单来源',refsO(j)||j.id)+kvO('适用点位',locO(j))+kvO('销号结论',j.result)),gridO(inputO('title','案例标题',j.title),signO(j.dispatch,'提交人')),areaO('body','现场材料摘要',[latestO(j)?.work,latestO(j)?.desc].filter(Boolean).join('\n')),areaO('limits','适用范围和限制','仅供同类点位核查对照。本次结论需结合当次采集的原始证据。'),infoO('提交至 09 知识中心，审核通过后才可用于检索与引用。')),'提交审核')
 }
 }
}
async function savePhotosO(list){
 const files=list.filter(f=>f.size);
 for(const f of files){
  permitO(['image/png','image/jpeg','image/webp'].includes(f.type),'照片需使用 JPG、PNG 或 WebP 格式。');
  try{const img=await createImageBitmap(f);img.close()}catch{throw Error('无法读取照片 '+f.name+'，请检查原文件。')}
 }
 const a=[];for(const file of files)a.push({id:await X.put(file),name:file.name});return a
}
async function submitO(fm){
 const k=fm.dataset.of,data=new FormData(fm),d=Object.fromEntries([...data.entries()].map(([a,b])=>[a,typeof b==='string'?b.trim():b]));
 for(const el of fm.querySelectorAll('[required]'))if(!el.value.trim()||el.type==='checkbox'&&!el.checked){el.focus();throw Error('请补齐必填项并核对确认事项。')}
 const j=currentO,who=d.by;
 if(k==='filter'){Object.assign(conditions,d);closeO();return drawO()}
 if(k==='actor'){actorO=dbO.actor=d.actor;tabO='mine';conditions=filterZero();X.save();closeO();return drawO()}
 if(k==='create'){
  const {r,parent}=draftO;
  if(parent)permitO(stageO(parent)===2&&!parent.next);
  else if(r)permitO(eligibleO(r),'该事件已有工单或尚未通过审核，请返回研判记录核对。');
  const checks=[...new Set(d.checks.split(/\r?\n/).map(a=>a.trim()).filter(Boolean))],due=d.due.replace('T',' ')+':00';
  permitO(checks.length>0,'请填写验收要求。');permitO(due>nowO(),'请设置未来的办理期限。');
  permitO(d.owner!==d.reviewer,'经办人和复检人应分别签署。');
  const base=r?baseRiskO(r):parent?{site:parent.site,tube:parent.tube,meter:parent.meter,fact:parent.fact,task:parent.task}:{site:d.site,tube:d.tube,meter:+d.meter,fact:d.fact};
  const proof=parent?[...parent.proof]:await savePhotosO(data.getAll('photos'));if(disposedO)return;
  const next=makeO({...base,type:parent?typesO[1]:d.type,id:!parent&&r?'GD-'+r.id.slice(-3):newIdO(),title:d.title,team:d.team,owner:d.owner,reviewer:d.reviewer,dispatch:d.dispatch,checks,requirement:d.requirement,due,proof,created:nowO(),parent:parent?.id||''});
  if(parent){
   parent.next=next.id;parent.review={who:parent.reviewer,at:nowO(),desc:d.transfer};parent.closed=nowO();parent.stage='已销号';parent.result='复核结束，转维修 '+next.id+'。'+d.transfer;
   evtO(parent,'复核转维修',parent.reviewer,d.transfer);evtO(parent,'原单归档',d.dispatch,parent.result);
   evtO(next,'承接现场复核',parent.reviewer,parent.id+' · '+d.transfer)
  }
  const choice=rankO(next.site,next.type)[0];
  evtO(next,'确认派发',d.dispatch,'推荐 '+choice.name+'（未结 '+choice.load+' 项） · 派至 '+d.team+' / '+d.owner+' · '+d.requirement);
  jobs.unshift(next);syncO(next,parent?'转维修 · '+parent.id:'确认派发',d.dispatch);return viewO(next,true)
 }
 const expected={take:[0],feedback:[1,3],back:[2],pass:[2],finish:[4],case:[5]};
 permitO(expected[k]?.includes(stageO(j)));
 const move=(to,t,desc)=>{j.stage=phasesO[to];evtO(j,t,who,desc);syncO(j,t,who);viewO(j,true)};
 if(k==='take'){permitO(who!==j.reviewer,'请由复检人以外的经办人受理。');j.owner=who;j.taken=nowO();return move(1,'受理任务',j.requirement)}
 if(k==='feedback'){
  const completed=d.completed.replace('T',' ')+':00';
  permitO(completed.slice(0,16)>=(j.taken||j.created).slice(0,16)&&completed<=nowO(),'完成时间应在受理后至当前时间之间。');
  permitO(who===j.owner,'请由本单经办人 '+j.owner+' 提交现场反馈。');
  const photos=await savePhotosO(data.getAll('photos'));if(disposedO)return;
  permitO(photos.length,'请上传现场照片。');
  j.feedback.push({at:nowO(),by:who,work:d.work,desc:d.desc,completed,photos});j.rejection=null;
  return move(2,'提交反馈 V'+j.feedback.length,d.desc)
 }
 if(k==='back'||k==='pass')permitO(who!==j.owner,'请由经办人以外的复检人核对。');
 if(k==='back'){
  j.reviewer=who;j.rejection={who,at:nowO(),desc:'原因　'+d.reason+'\n补充要求　'+d.more};
  latestO(j).returned={...j.rejection};return move(3,'退回补充',j.rejection.desc)
 }
 if(k==='pass'){
  permitO(canReviewO(j),'缺少现场照片，请退回补充。');
  j.reviewer=who;j.review={who,at:nowO(),desc:d.desc,checks:[...j.checks]};return move(4,'验收通过',d.desc)
 }
 if(k==='finish'){
  j.closed=nowO();j.closer=who;j.result=d.desc;return move(5,'销号归档',d.desc)
 }
 if(k==='case'){
  permitO(!j.next&&!dbO.cases.some(o=>o.order===j.id));
  dbO.cases.push({order:j.id,task:j.task,title:d.title,site:j.site,tube:j.tube,meter:j.meter,fx:j.fx,body:d.body,result:j.result,by:who,at:nowO(),limits:d.limits});
  evtO(j,'提交案例草稿',who,d.title+' · 转至 09 知识中心审核');X.save();closeO();return open('knowledge',true,'order:'+j.id)
 }
}
async function exportO(j){
 const temp=document.createElement('div');temp.innerHTML=contentO(j)+auditO(j);temp.querySelectorAll('svg,.o-picks').forEach(n=>n.remove());
 const photos=[];
 for(const f of proofList(j)){
  let url=await X.getURL(f);
  if(url?.startsWith('blob:')){
   const file=f.proof?await file05(f.id):await X.get(f.id);
   if(file)url=await new Promise((res,rej)=>{const a=new FileReader();a.onload=()=>res(a.result);a.onerror=()=>rej(Error('附件读取失败'));a.readAsDataURL(file)})
  }
  photos.push(`<figure><figcaption>${E(f.origin)} · ${E(f.name)}</figcaption>${url?.startsWith('data:image/')?'<img alt="" src="'+E(url)+'">':'请核对本机原件'}</figure>`)
 }
 const html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>${E(j.id+' · '+j.title)}</title><style>body{max-width:850px;margin:3em auto;padding:0 1em;color:#123554;font:16px/1.7 'Microsoft YaHei',sans-serif;overflow-wrap:anywhere}.o-group,figure,.o-trace>div{padding:1em 0;border-top:1px solid #adbdca;break-inside:avoid}.o-kv{display:grid;grid-template-columns:8em 1fr;white-space:pre-wrap}b{font-weight:500}h3,figcaption{margin:.3em 0;color:#006862}small,.o-info{display:block;color:#526575}img{max-width:100%;max-height:70vh}p{margin:0;white-space:pre-wrap}</style><h1>巡联智枢 · 工单记录</h1><p>本机演练台账　${E(nowO())}</p>${temp.innerHTML}${photos.join('')}</html>`;
 download(j.id+'_'+j.title+'_工单记录.html',html,'text/html')
}


function closeO(){if(modalO.open)modalO.close();modalO.innerHTML=''}
function homeO(){conditions=filterZero();tabO='all';closeO();drawO()}
host.classList.add('o-host');panelO.className='o-shell';modalO.className='o-modal';host.append(panelO,modalO);
if(history.state?.otab)tabO=history.state.otab;
listenO(host,'click',e=>{
 const b=e.target.closest('[data-oa]');if(!b||b.disabled||lockO)return;e.preventDefault();
 const [k,v]=b.dataset.oa.split(':');
 if(k==='tab'){tabO=v;conditions=filterZero();return drawO()}
 if(k==='select')return viewO(findO(v));
 if(k==='phase'){conditions.phase=conditions.phase===phasesO[+v]?'':phasesO[+v];return drawO()}
 if(k==='close')return closeO();
 Promise.resolve().then(()=>actO(k,v)).catch(errorO)
});
listenO(host,'input',e=>{if(e.target.matches('.o-slider'))e.target.parentElement.style.setProperty('--cut',e.target.value+'%')});
listenO(host,'change',e=>{if(e.target.form?.dataset.of==='create')changeDraftO(e.target)});
listenO(host,'submit',e=>{const fm=e.target;if(!fm.dataset.of)return;e.preventDefault();if(lockO)return;lockO=true;
 Promise.resolve().then(()=>submitO(fm)).catch(errorO).finally(()=>{lockO=false})});
listenO(modalO,'cancel',e=>{e.preventDefault();if(!lockO)closeO()});
drawO();
if(focus&&riskO(focus)&&!orderFor(riskO(focus))&&typeof beginO==='function')beginO(riskO(focus));
return {orders:true,home:homeO,help:()=>helpO(),dispose(){disposedO=true;lifeO.abort();closeO();host.classList.remove('o-host')}}

}
function knowledgeDesk(host,focus,X){
// 09｜版本快照独立保留，问答只抽取已通过审核且有效的原文。
const D=X.db, E=esc, now=()=>beijing(), pad=n=>('00'+n).slice(-3);
const site='仙人溪 1 号隧道', example='仙人溪 1 号隧道 右洞 112 米 裂缝复核';
const kinds=['行业规范','病害知识','设备资料','应急预案','历史案例'], paths={
 grid:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
 rules:'M3 4q5-2 9 1 4-3 9-1v15q-5-2-9 1-4-3-9-1zM12 5v15M6 8h3M15 8h3M6 12h3M15 12h3',
 crack:'M9 3H3v6m0 6v6h6m6 0h6v-6m0-6V3h-6M14 3l-5 8 5 1-4 9',
 device:'M4 17a10 10 0 1 1 16 0l-3 3H7zM12 14l5-6M5 12h1m6-6v1m6 5h1M10 15a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
 plan:'M12 2 3 6v6q1 7 9 10 8-3 9-10V6zM12 7v9m-4-4h8',
 case:'M3 7H1V4h9l2 2h9v4M2 8h7l2 2h12l-3 10H2zM7 14h8',
 time:'M4 7A10 10 0 1 1 2 14M3 3v5h5m4 0v5l3 2',
 edit:'M4 16 17 3l4 4L8 20l-5 1zM14 6l4 4M13 21h8',
 search:'M17 17l5 5M19 10.5a8.5 8.5 0 1 0-17 0 8.5 8.5 0 1 0 17 0',
 add:'M12 4v16M4 12h16', close:'M5 5l14 14M19 5 5 19',check:'M5 12l4 4 10-10',
 docs:'M4 2h10l6 6v14H4zM14 2v6h6m-12 4h8M8 16h6',
 ask:'M3 4h18v13H9l-6 4zM7 9h10M7 13h6',
 info:'M12 2a10 10 0 1 1 0 20 10 10 0 1 1 0-20M12 11v6M12 7v.3',
 dot:'M4 10a8 8 0 1 1 16 0q0 5-8 12-8-7-8-12M9 10a3 3 0 1 0 6 0 3 3 0 1 0-6 0',
 link:'M9 15l6-6M9 9l3-3q5-6 9-2 4 4-2 9l-2 2m-2 0-3 3q-5 6-9 2-4-4 2-9l2-2',
 expand:'M5 6h13v13M5 19 18 6', down:'M5 9l7 7 7-7', sort:'M4 6h16M4 12h11M4 18h6',
 pin:'M9 9v7a3 3 0 1 0 6 0V6a5 5 0 1 0-10 0v10a7 7 0 1 0 14 0V7',
 more:'M9 5l7 7-7 7', folder:'M4 7v14h16V7M2 3h20v5H2zm7 10h6',
};
const I=k=>'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+paths[k]+'"/></svg>';
const glyph=['rules','crack','device','plan','case'], states={active:'已审核',pending:'待审核',returned:'已退回',expired:'已失效',replaced:'已替代'};
const fields=['裂缝','回路','仪表','渗水','气体','烟雾','水迹','施工缝','照明','通道','通道障碍'];
const seed=(id,kind,title,subject,scope,source,tags,cases,paragraphs,meta={})=>({
 id,kind:kinds[kind],title,subject,scope,source,tags,cases,sections:paragraphs.map(([title,text])=>({title,text})),
 version:'V1.0',state:'active',by:'资料员 · 演练',at:'演练初始版',reviewer:'复核员 · 演练',review:'核对来源与适用范围，仅供离线演练。',reviewed:'演练初始版',...meta
});
function starter(){
 return [
 seed('AL-018',4,'右洞衬砌纹理复核记录','土建结构','仅供同点位对照，不能替代本次核查。','XL-018 · 归档工单 GD-018','裂缝复核 纹理 结构 复拍 复检 历史',[1],[
  ['问题描述','仙人溪 1 号隧道右洞 112 米的衬砌表面有细长纹理，需核对位置与拍摄条件。'],
  ['现场材料','上次按洞别和里程核对衬砌位置，调阅现场影像、巡检记录和归档工单，核对拍摄角度与尺度参照。'],
  ['核查结果','上次影像与本次影像拍摄角度不同，缺少统一尺度参照，无法比较裂缝宽度变化。本次仍需核查原图和现场情况。']
 ],{site,tube:'右洞',meter:112,task:'XL-018',order:'GD-018',topic:'裂缝',art:'photo'}),
 seed('BH-001',1,'衬砌裂缝与接缝的影像对照','土建结构','衬砌表面纹理初筛与复核。','病害图册 · 演练样页 01','裂缝 裂纹 纹理 接缝 特征 复拍',[1,8],[
  ['特征对照','同一画面中标出纹理起止位置，检查是否沿施工缝延伸。单张影像保留为候选线索。'],
  ['复核要点','补拍同角度且带尺度参照的近景，同时保留能定位接缝和周边构件的全景。']
 ],{art:'crack',topic:'裂缝'}),
 seed('GF-001',0,'衬砌影像复拍与资料归档','土建结构','项目演练条目，不作为行业标准或验收依据。','巡检作业卡 · 教学样例 A','裂缝 渗水 衬砌 复核 资料清单',[1,4,7],[
  ['位置记录','按隧道、洞别、里程和构件位置记录复拍点位，记录拍摄方向和采集时间。'],
  ['影像归档','整理全景、同角度近景和尺度参照，保留原图编号、拍摄人及对应任务编号。']
 ]),
 seed('AL-012',4,'施工缝附近线状纹理复查','土建结构','不同里程案例，仅供核查方法参考。','XL-012 · 本地案例摘录（演练）','裂缝 复核 施工缝 历史',[1,8],[
  ['问题描述','仙人溪 1 号隧道右洞 146 米有一处疑似裂缝，邻近施工缝。'],
  ['现场材料','复查时先拍摄构件全景，再补拍施工缝与线状纹理的交界处。'],
  ['核查结果','记录纹理走向和接缝位置。其他里程的纹理不能据此直接定性。']
 ],{site,tube:'右洞',meter:146,task:'XL-012',topic:'裂缝',art:'crack'}),
 seed('BH-002',1,'渗漏水与残留水迹对照','土建结构','衬砌潮湿区域的巡检记录。','病害图册 · 演练样页 02','水迹 渗水 渗漏水',[4,7],[
  ['特征对照','对照水迹边界、表面反光与连续画面中的滴落现象，分别标注潮湿区域与残留痕迹。'],
  ['核查要点','记录相同位置的拍摄时间、现场环境与水迹范围，缺少连续记录时保留待核查状态。']
 ],{art:'water',topic:'渗漏水'}),
 seed('BH-003',1,'混凝土表层剥落的影像记录','土建结构','衬砌表面缺损的图像资料。','病害图册 · 演练样页 03','剥落 混凝土 掉块',[],[
  ['特征对照','对照边缘、色差及表层缺损区，保留周围完好区域作为参照。'],
  ['核查要点','记录构件部位、局部近景与尺度参照。单视角图像不能支持缺损深度测算。']
 ],{art:'spall',topic:'剥落'}),
 seed('SB-001',2,'指针式仪表读数与复读','机电设备','本地仪表样例，型号为教学代号。','仪表读数说明 · 模拟手册','仪表 图像 表头 压力表 读数',[3],[
  ['使用说明','先核对表头、量程与单位，记录采集时刻和指针指向。'],
  ['常见问题','表面反光遮住刻度时，记录无法辨认的区间并补拍正视图，保留原始影像。']
 ],{model:'DEMO-M01'}),
 seed('SB-002',2,'演练指示灯的状态回执','机电设备','仅限07本机道具模拟。','指示灯道具 · 离线手册','指示灯 灯态 回路 照明 点亮',[2,6,9],[
  ['使用说明','受理烟雾演练事件后，按适用预案单独授权。核对指示灯模拟点亮与恢复两次回执。'],
  ['常见问题','未授权或回执缺失时保留待确认项。道具状态不能说明真实设备是否工作。']
 ],{model:'SIM-L01'}),
 seed('SB-003',2,'气体传感器与模拟输入识别','环境感知','仅用于区分本轮演练数据来源。','环境采集 · 模拟手册','传感器 甲烷 气体 ESP32 四合一',[5],[
  ['使用说明','分别查看传感器基线与ESP32模拟输入，保留通道名称、记录时间和单位。'],
  ['常见问题','模拟输入不代表实测气体浓度，热像也不能代替气体传感器读数。']
 ],{model:'DEMO-G04'}),
 seed('KB-006',3,'烟雾信号联动演练','应急联动','仅用于离线烟雾数字输入演练，不用于实际消防控制。','07 联动指挥 · 道具演练草案','烟雾 模拟 联动 预案 指示灯',[6],[
  ['适用条件','核对同一轮烟雾信号的触发、扫描、解除与复位。确认记录完整后方可选择演练指示灯。'],
  ['职责分工','值班员核对预案、对象和顺序，授权人单独授权，确认人核对指示灯模拟点亮与恢复回执并验收。']
 ],{model:'SIM-L01'}),
 seed('GF-002',0,'设备影像校对记录项','机电设备','旧版演练清单，已停止引用。','机电作业卡 · 教学旧样','设备 仪表',[3],[
  ['示例段落','记录设备名称、表头和影像编号。']
 ],{state:'expired',endReason:'旧清单未包括单位和工况，仅保留归档。',endBy:'复核员 · 演练',ended:'初始版'}),
 seed('YA-002',3,'通道占用演练资料复核','通行管理','待审演练草稿，不能用于现场指挥。','内部演练稿 · 通道复核','通道 预案 占用',[10,11],[
  ['适用条件','仅用于比较演练中通道占用前后的影像。'],
  ['职责分工','巡检员整理原图，值班员核对位置和采集时间，复核人记录证据缺项。']
 ],{state:'pending',reviewer:'',review:'',reviewed:''})
 ]
}
const key=d=>d.id+'|'+d.version, status=d=>states[d.state], body=d=>d.sections.map(s=>s.title+'　'+s.text).join('\n');
const place=d=>[d.site,d.tube,d.meter!=null&&d.meter!==''?d.meter+' 米':''].filter(Boolean).join(' '), active=d=>d.state==='active';
D.docs??=starter();D.imported??={};D.serial??=100;const all=D.docs;
function persist(){
 D.active=all.filter(active).map(d=>({id:d.id,version:d.version,title:d.title,kind:d.kind,body:body(d)+'\n适用范围　'+d.scope,source:d.source,cases:[...d.cases]}));
 X.save()
}
function importCases(){
 for(const o of X.cases||[]){
  if(!o.order||Object.hasOwn(D.imported,o.order))continue;
  const n=Number(String(o.fx||'').replace(/^FX-/i,''))||0;
  const id='AL-'+(++D.serial);
  all.unshift(seed(id,4,o.title||'工单复核案例','巡检复核',o.limits||'仅限本点位核查对照。',(o.task?o.task+' · ':'')+'归档工单 '+o.order,[o.fx,fields[n-1]].filter(Boolean).join(' '),n?[n]:[],[
   ['问题描述',o.title||'现场反馈待审核'],['现场材料',o.body||'暂未提交反馈摘要'],['核查结果',o.result||'验收结论待补充']
  ],{order:o.order,site:o.site,tube:o.tube,meter:o.meter,task:o.task,by:o.by,at:o.at,state:'pending',review:'',reviewed:'',reviewer:'',topic:fields[n-1]||'',fromCase:true}));
  D.imported[o.order]=id
 }
}
importCases();persist();
if(!host)return D.active;


const shell=document.createElement('div'),modal=document.createElement('dialog'),life=new AbortController();
shell.className='k-shell';modal.className='k-modal';host.classList.add('k-host');host.append(shell,modal);
const $=s=>host.querySelector(s),on=(node,event,handler)=>node.addEventListener(event,handler,{signal:life.signal});
const button=(a,t,c='',attr='')=>'<button type="button" data-ka="'+E(a)+'" class="k-btn '+c+'" '+attr+'>'+t+'</button>';
const link=(a,t)=>button(a,t,'k-link'), group=(...p)=>'<div class="k-row">'+p.join('')+'</div>',between=(...p)=>'<div class="k-between">'+p.join('')+'</div>';
const badge=(t,c='')=>'<span class="k-tag '+c+'">'+E(t)+'</span>',stateTag=d=>badge(status(d),d.state),kindIcon=n=>'<span class="k-kind i'+n+'">'+I(glyph[n])+'</span>';
const hint=(t,c='')=>'<div class="k-tip '+c+'">'+I('info')+'<div>'+t+'</div></div>';
const fold=s=>String(s??'').normalize('NFKC').toLowerCase().replace(/[\s,，。？?、：:;；！!·]/g,'').replace(/(\d+)m(?![a-z])/g,'$1米').replace(/裂纹/g,'裂缝').replace(/渗漏水/g,'渗水');
const plain=s=>fold(s).replace(/[-_]/g,'');
const noNoise=t=>t.replace(/请问|请帮我|想知道|查一下|查找|查询|检索|搜索|上一[次回]|上次|以前|历史|现场|怎么样|怎么|怎样|如何|什么|是否|能否|哪里|多少|哪些|一下|需要|方法|要点|有没有|曾经|记录|问题|资料|原文|处置|描述|说明|条目|案例|情况|使用|当时|本次|复核|核查|核对|处理|做过|进行|请|查|的|做|了|是|吗|有|要|呢|和|与|为|时|该|在|我|看/g,'');
function parse(raw){
 const q=fold(raw),pos=q.match(/(\d{1,6})米/),tube=q.match(/(右洞|左洞)/),tunnel=q.match(/([^\d]+?)?(\d+)号隧道/);
 let rest=q,loc='';
 if(tunnel){
  loc=tunnel[0].replace(/^(?:请问|查找|查询|检索|请|在|查一下|搜索)+/,'');rest=rest.replace(tunnel[0],'')
 }else if(q.includes('仙人溪')){loc='仙人溪';rest=rest.replace('仙人溪','')}
 if(pos)rest=rest.replace(pos[0],'');if(tube)rest=rest.replace(tube[0],'');
 const has=!!(pos||tube||loc),history=/上次|上一次|历史|以前|上回/.test(q);
 const core=noNoise(rest),words=core.split(/(施工缝|指示灯|复拍|尺度参照|拍摄角度|裂缝|衬砌|纹理|宽度|渗水|水迹|剥落|烟雾|气体|甲烷|仪表|传感器|检测|复检|照片|影像|型号|设备|预案|适用范围|版本|常见|对照|记录|特征|原图|表头|手册|联动|回执|养护|模拟|输入|读数|反馈)/).filter(Boolean);
 return {q,has,tube:tube?.[0],meter:pos?.[1],loc,history,core,words,rest}
}
function paragraph(d,P){
 if(d.kind==='历史案例'){
  const expected=P.history&&!/宽度|变化/.test(P.q)?'现场材料':(!P.q||/宽度|变化|裂缝|复核/.test(P.q))?'核查结果':'';
  const pos=d.sections.findIndex(s=>s.title===expected);
  if(pos>=0)return pos
 }
 const scores=d.sections.map(s=>{const t=plain(s.title+s.text);return P.words.reduce((a,w)=>a+(t.includes(plain(w))?w.length:0),0)});
 return scores.indexOf(Math.max(...scores))
}
function find(P,list,expanded=false){
 const out=[];
 for(const d of list){
  const sameTunnel=!P.loc||fold(d.site).includes(P.loc);
  const same=sameTunnel&&(!P.tube||d.tube===P.tube)&&(P.meter==null||String(d.meter)===P.meter);
  if(P.history&&d.kind!=='历史案例')continue;
  if(P.has&&!same&&!(expanded&&sameTunnel&&d.site&&d.kind==='历史案例'))continue;
  const search=plain([d.title,d.id,d.version,d.source,d.subject,d.kind,d.tags,d.model,d.topic,d.scope,place(d),body(d),d.task,d.order].join(' '));
  const test=w=>w==='型号'?!!d.model:w==='照片'?/照片|影像|原图/.test(search):search.includes(plain(w));
  if(P.q&&!search.includes(plain(P.q))){
   if(P.core){if(!test(P.core)&&!P.words.every(test))continue}
   else if(!P.has&&!P.history&&(!P.rest||!test(P.rest)))continue
  }
  const i=paragraph(d,P);
  out.push({d,i,same,score:(same?1e4:0)+(P.q&&plain(d.title).includes(plain(P.q))?150:0)+(P.q&&P.core&&plain(d.title).includes(plain(P.core))?80:0)+(P.q&&P.has&&d.kind==='历史案例'?60:0)})
 }
 const primary=out.filter(x=>x.same),topics=primary.filter(x=>x.d.topic).map(x=>x.d.topic);
 const within=d=>P.loc||primary.some(x=>fold(x.d.site)===fold(d.site));
 return out.filter(x=>x.same||within(x.d)&&(!topics.length||topics.includes(x.d.topic))).sort((a,b)=>b.score-a.score)
}
let view='active',kind=-1,q='',parsed=parse(''),wide=false,selected='',part=0,hits=[],disposed=false,seq=0,previewURL='',opened='',expandedAsk=false,askQuery='';
const doc=()=>all.find(d=>key(d)===selected),current=()=>all.filter(d=>view==='old'?['expired','replaced'].includes(d.state):d.state===view);
function target(value){
 const d=value?.startsWith('order:')?all.find(d=>d.order===value.slice(6)):all.find(d=>key(d)===value)||all.find(d=>d.id===value&&active(d))||all.find(d=>d.id===value);
 if(!d)return false;
 kind=-1;view=['expired','replaced'].includes(d.state)?'old':d.state;
 selected=key(d);part=paragraph(d,parse(''));q='';wide=false;return true
}
function shut(){seq++;if(modal.open)modal.close();modal.innerHTML='';opened='';if(previewURL){URL.revokeObjectURL(previewURL);previewURL=''}}
function pop(title,html,footer='',type='',big=false){
 shut();opened=type;
 modal.className='k-modal'+(big?' k-large':'');modal.setAttribute('aria-label',title);
 modal.innerHTML='<form data-kf="'+E(type)+'"><div class="k-mh">'+between('<h2>'+E(title)+'</h2>',button('close',I('close'),'k-link','aria-label="关闭"'))+'</div><div class="k-mbody">'+html+'</div><div class="k-mf"><div class="k-err" role="alert"></div>'+group(footer||button('close','关闭'))+'</div></form>';
 modal.showModal()
}
const canFilter=(v,d)=>v==='old'?['expired','replaced'].includes(d.state):d.state===v;
function sidebar(list){
 const counts=kinds.map(k=>list.filter(x=>x.d.kind===k).length);
 const row=(a,i,t,n,sel)=>button(a,I(i)+'<span>'+E(t)+'</span><b>'+n+'</b>','k-filter'+(sel?' on':''),'aria-pressed="'+sel+'"');
 return '<aside class="k-panel k-side"><div class="k-head"><h2>'+I('grid')+'知识分类</h2></div><div class="k-menu">'+row('kind:-1','folder','全部资料',list.length,kind===-1)+kinds.map((k,i)=>row('kind:'+i,glyph[i],k,counts[i],kind===i)).join('')+'</div><div class="k-head k-sub"><h2>'+I('time')+'审核与版本</h2></div><div class="k-menu">'+[['active','check','已审核 · 有效'],['pending','docs','待审核'],['returned','edit','已退回'],['old','time','失效与旧版']].map(([v,i,t])=>row('view:'+v,i,t,all.filter(d=>canFilter(v,d)).length,view===v)).join('')+'</div>'+button('help',I('info')+'检索与引用说明','k-hlp')+'</aside>'
}
function hitRow({d,i,same}){
 const k=kinds.indexOf(d.kind),s=d.sections[i];
 return button('choose:'+key(d),
  '<span class="k-item-top">'+kindIcon(k)+'<b>'+E(d.title)+'</b>'+(view==='active'?'<span class="k-version">'+E(d.version)+'</span>':stateTag(d))+'</span>'+
  '<span class="k-item-text"><strong>'+E(s.title)+'</strong>　'+E(s.text)+'</span>'+
  '<span class="k-item-foot">'+E(d.kind)+'<i></i>'+E(d.id)+'<i></i><span>'+E(place(d)||d.model||d.subject)+'</span></span>',
  'k-hit'+(selected===key(d)?' on':''),'aria-pressed="'+(selected===key(d))+'"')
}
function hitList(){
 const a=hits.filter(x=>x.same),b=hits.filter(x=>!x.same);
 const noteGroup=t=>'<div class="k-group">'+E(t)+'</div>',canExpand=parsed.has&&view==='active'&&[-1,4].includes(kind);
 return '<section class="k-panel k-results"><div class="k-head">'+between('<h2>'+I('docs')+'检索结果 <em>'+hits.length+'</em></h2>',canExpand?link('expand',wide?'收起同类案例':'扩大到同隧道同类'):'<small>'+I('sort')+'同点位优先</small>')+'</div><div class="k-feed">'+
 (parsed.has&&a.length?noteGroup('点位匹配 · '+a.length):'')+a.map(hitRow).join('')+
 (b.length?noteGroup('同隧道同类 · 不同点位 · '+b.length)+b.map(hitRow).join(''):wide?'<div class="k-empty">暂无其他同类案例</div>':'')+
 (!hits.length?'<div class="k-empty">'+I('search')+'<b>'+(view==='active'?'未找到可引用资料':'当前条件下没有记录')+'</b>可调整点位、型号或知识分类。'+button('reset','清除筛选')+'</div>':'')+
 '</div></section>'
}
function diagram(d){
 const options={
  crack:['纹理','接缝','M105 3l-4 20 9 15-20 13 4 21-15 17 1 13-17 13M94 72l-15-3-6 8','M315 0v120m8-120v120'],
  water:['潮湿区','水迹边界','M55 1Q50 45 65 35T75 79Q110 104 125 67T145 0','M269 15Q320 2 357 27T350 83Q300 105 275 68Z'],
  spall:['缺损边缘','完好表面','M54 58L68 25 110 10 155 30 144 86 118 97 72 87Z','M282 22h65M282 51h65M282 80h65']
 };
 const [a,b,u,v]=options[d.art]||options.crack;
 return '<svg class="k-illustration" viewBox="0 0 420 118" role="img" aria-label="病害对照示意图"><defs><pattern id="kg" x="0" y="0" width="21" height="24" patternUnits="userSpaceOnUse"><path d="M0 24V0H21" stroke="#25506a" fill="none"/></pattern></defs><rect width="420" height="118" fill="#0a2237"/><rect width="420" height="118" fill="url(#kg)"/><path d="M210 0v118" stroke="#507998"/><path d="'+u+'" fill="'+(d.art==='crack'?'none':'#95653966')+'" stroke="#ffbf70" stroke-width="2.7"/><path d="'+v+'" fill="none" stroke="#5ee8d0" stroke-width="2"/><g fill="#dbefff" font-size="14"><text x="12" y="105">'+a+'</text><text x="223" y="105">'+b+'</text></g></svg>'
}
function hero(d){
 if(d.order)return '<div class="k-image" data-photo="'+E(key(d))+'"></div>';
 if(d.art)return diagram(d);
 return ''
}
async function photo(d){
 const box=$('[data-photo]');if(!box||!d?.order)return;
 try{
  const images=await X.media(d.order);if(!box.isConnected||!images?.[0]?.url)return;
  box.innerHTML=button('files','<img src="'+E(images[0].url)+'" alt="历史现场演练图"/><span>'+I('expand')+'查看附件</span><b>'+E(d.id==='AL-018'?'上次影像 · 历史演练样例':'现场反馈 · 演练附件')+'</b>','k-cover');
 }catch{if(box.isConnected)box.innerHTML=hint('图片暂不可用，可从原工单核对材料。')}
}
const attachments=d=>!!(d.order||d.files?.length||d.art&&d.art!=='photo');
function preview(){
 const d=doc();
 if(!d)return '<section class="k-panel k-preview"><div class="k-empty">'+I('rules')+'<b>原文与证据</b>选择左侧条目查看来源及版本。</div></section>';
 const s=d.sections[part],busy=all.find(x=>x.id===d.id&&['pending','returned'].includes(x.state));
 const actions=active(d)?button('edit',busy?'查看修订稿':'提交修订')+button('cite',I('link')+'引用到研判','solid'):d.state==='pending'?button('review','审核条目','solid'):d.state==='returned'?button('edit','修改并提交','solid'):button('versions','版本记录');
 return '<section class="k-panel k-preview"><div class="k-head">'+between('<h2>'+I('rules')+'原文与证据</h2>',link('versions',I('time')+'版本记录'))+'</div><div class="k-source">'+
 between(group('<strong>'+E(d.id)+'</strong>',stateTag(d),badge(d.version)),link('audit',E(active(d)?'审核信息':'提交信息')+I('more')))+
 '<h3>'+E(d.title)+'</h3><div class="k-stamp">'+I('dot')+E(place(d)||[d.subject,d.model].filter(Boolean).join(' · '))+'</div>'+hero(d)+
 '<div class="k-meta"><p><span>来源</span>'+E(d.source)+'</p><p><span>适用</span>'+E(d.scope)+'</p></div>'+
 (d.order||attachments(d)||active(d)?group(d.order?link('order',I('case')+'打开原工单'):'',attachments(d)?link('files',I('pin')+'查看附件'):'',active(d)?link('attach',I('link')+'关联工单'):''):'')+
 (!active(d)?hint(E(d.endReason||d.review||'待核对来源与适用范围，当前版本不可引用。'),'warn'):'')+
 '<div class="k-sections">'+d.sections.map((x,i)=>button('part:'+i,E(x.title),'k-tab'+(part===i?' on':''))).join('')+button('refs','引用记录','k-tab')+'</div><p class="k-extract">'+E(s.text)+'</p>'+
 (active(d)?'<div class="k-picked">'+I('link')+'<span>已选段落　'+E(trail(d)+' · '+s.title)+'</span></div>':'')+'</div>'+
 '<div class="k-actions">'+button('read','查看原文')+actions+'</div></section>'
}
function draw(reset=false){
 if(disposed)return;
 parsed=parse(q);
 const list=find(parsed,current(),wide);
 hits=list.filter(x=>kind<0||x.d.kind===kinds[kind]);
 if(reset||!hits.some(x=>key(x.d)===selected)){selected=hits[0]?key(hits[0].d):'';part=hits[0]?.i||0}
 shell.innerHTML='<div class="k-top"><h1><i>09</i> 知识中心</h1><form data-kf="search"><label>'+I('search')+'<input name="query" type="search" autocomplete="off" list="k-prompts" value="'+E(q)+'" placeholder="检索点位、病害、型号或编号" aria-label="统一检索" maxlength="180"><datalist id="k-prompts"><option value="仙人溪 1 号隧道 右洞 112 米 裂缝复核"><option value="右洞112米上一次如何核查"><option value="KB-006"><option value="SIM-L01"></datalist></label><button class="k-btn solid">搜索</button></form>'+group(button('ask',I('ask')+'知识问答','k-ask'),button('new',I('add')+'新增条目'))+'</div><div class="k-layout">'+sidebar(list)+hitList()+preview()+'</div>';
 photo(doc())
}
function refreshPreview(move=false){
 const old=$('.k-preview');old.outerHTML=preview();photo(doc());
 shell.querySelectorAll('.k-hit').forEach(b=>{const on=b.dataset.ka==='choose:'+selected;b.classList.toggle('on',on);b.setAttribute('aria-pressed',String(on))});
 if(move&&matchMedia('(max-width:900px)').matches)$('.k-preview').scrollIntoView({block:'start'})
}


const field=(name,t,v='',attrs='',type='text')=>'<label>'+E(t)+'<input type="'+type+'" name="'+name+'" value="'+E(v)+'" '+attrs+'></label>';
const area=(name,t,v='',attrs='required maxlength="1800"')=>'<label>'+E(t)+'<textarea rows="3" name="'+name+'" '+attrs+'>'+E(v)+'</textarea></label>';
const choose=(name,t,items,val)=>'<label>'+E(t)+'<select name="'+name+'">'+items.map(([v,l])=>'<option value="'+E(v)+'" '+(v===val?'selected':'')+'>'+E(l)+'</option>').join('')+'</select></label>';
const check=(n,t)=>'<label class="k-check"><input type="checkbox" name="'+n+'" required>'+E(t)+'</label>';
const submit=t=>'<button type="submit" class="k-btn solid">'+t+'</button>',pair=t=>button('close','取消')+submit(t);
const info=(name,text)=>'<div class="k-info"><small>'+E(name)+'</small><span>'+E(text||'未填写')+'</span></div>';
const block=(t,html)=>'<div class="k-block"><h3>'+E(t)+'</h3>'+html+'</div>';
const trail=d=>d.id+' · '+d.version;
const reviewDetails=d=>info('提交人',[d.by,d.at].filter(Boolean).join(' · '))+info('修订说明',d.reason||'初始收录')+(d.reviewer?info('审核人',d.reviewer+' · '+d.reviewed)+info('审核意见',d.review):info('审核状态','待审核'))+
 (d.ended?info('状态变更',[d.endBy,d.ended,d.endReason].filter(Boolean).join(' · ')):'');
const fieldsOf=d=>info('来源',d.source)+info('适用范围',d.scope)+info('专业',d.subject)+(d.model?info('设备型号',d.model):'')+(place(d)?info('位置',place(d)):'')+(d.topic?info('病害类型',d.topic):'')+(d.order?info('任务与工单',[d.task,d.order].filter(Boolean).join(' · ')):'');
const mark=(d,i)=>'<div class="k-para'+(part===i?' focus':'')+'" id="kp-'+i+'">'+between('<b>'+E(d.sections[i].title)+'</b>',button('locate:'+i,part===i?I('check')+'已选段落':'选择段落','k-link'))+'<p>'+E(d.sections[i].text)+'</p></div>';
function readDoc(){
 const d=doc();
 pop('查看原文 · '+trail(d),between('<h2>'+E(d.title)+'</h2>',stateTag(d))+fieldsOf(d)+
 '<div class="k-index">'+d.sections.map((s,i)=>link('locate:'+i,E(s.title))).join('')+link('refs','引用记录')+'</div>'+
 d.sections.map((s,i)=>mark(d,i)).join('')+block('提交与审核',reviewDetails(d)),
 button('close','返回结果')+(d.order?button('order','打开原工单'):'')+(attachments(d)?button('files','查看附件'):'')+(active(d)?button('cite','引用到研判','solid'):d.state==='pending'?button('review','审核条目','solid'):''),'read',true);
 $('#kp-'+part)?.scrollIntoView({block:'nearest'})
}
function versions(){
 const d=doc();pop('版本记录 · '+d.id,all.filter(x=>x.id===d.id).map(x=>block(x.version+'　'+x.title,between(stateTag(x),link('goto:'+key(x),'查看此版'+I('more')))+reviewDetails(x))).join('')+
 hint('审核通过后，新检索使用新版本。已引用的内容仍可在原版本和研判记录中查阅。'),button('close','返回结果')+(active(d)?button('stop','标记失效')+button('edit','提交修订','solid'):''),'versions')
}
function references(){
 const d=doc(),refs=(X.refs?.(d.id)||[]).filter(r=>!r.version||r.version===d.version);
 pop('引用记录 · '+trail(d),refs.length?refs.map(r=>block([r.fx,r.section].filter(Boolean).join(' · '),info('引用人',r.by)+info('引用时间',r.at))).join(''):hint('当前版本暂无研判、工单或智能体引用记录。'),button('read','查看原文')+button('close','关闭'),'refs')
}
function attach(){
 const d=doc();if(!active(d))return;
 const jobs=X.availableOrders().slice(),score=j=>+(d.site===j.site)+3*(d.site===j.site&&d.tube===j.tube&&String(d.meter)===String(j.meter))+2*d.cases.includes(+j.fx.slice(3));
 jobs.sort((a,b)=>score(b)-score(a));
 if(!jobs.length)return pop('关联工单',hint('本轮暂时没有可关联的在办工单。'),button('close','关闭'));
 pop('关联工单 · '+trail(d),info('资料来源',d.source)+info('适用范围',d.scope)+choose('idx','所选段落',d.sections.map((s,i)=>[i,s.title]),part)+
 '<div id="k-quote" class="k-para focus">'+E(d.sections[part].text)+'</div>'+
 choose('job','在办工单',jobs.map(j=>[j.id,[j.id,j.title,place(j),j.stage].join(' · ')]),jobs[0].id)+
 field('by','关联人','','required maxlength="32"')+check('scope','已核对点位与适用范围，保留此版原文供工单经办人参考。'),pair('确认关联并打开工单'),'attach')
}
function cite(){
 const d=doc();if(!active(d))return;
 const risks=X.risks||[],eligible=risks.find(x=>d.order&&D.imported[d.order]===d.id&&X.cases.find(o=>o.order===d.order)?.fx===x.id)||risks.find(x=>d.cases.includes(+x.id.split('-')[1])&&(!d.site||fold(x.site)===fold(d.site)&&x.tube===d.tube&&+x.meter===+d.meter))||risks.find(x=>d.cases.includes(+x.id.split('-')[1]))||risks[0];
 if(!eligible)return pop('引用到研判',hint('当前没有可关联的研判记录，请先在05建立研判记录。'));
 pop('引用到研判 · '+trail(d),info('条目',d.title)+info('来源',d.source)+info('适用范围',d.scope)+choose('idx','所选段落',d.sections.map((s,i)=>[i,s.title]),part)+
 '<div id="k-quote" class="k-para focus">'+E(d.sections[part].text)+'</div>'+
 choose('fx','目标研判',risks.map(x=>[x.id,[x.id,x.title,place(x)].join(' · ')]),eligible.id)+
 field('by','引用人','','required maxlength="32"')+
 check('scope','已核对来源版本、适用范围与目标点位。当前结论仍需结合本次原图和现场核查结果。'),pair('确认引用并打开研判'),'cite')
}
function readFile(d,f){
 const i=+f,request=seq,meta=d.files?.[i];if(!meta)return;
 X.get(meta.id).then(b=>{
  if(request!==seq)return;
  if(!b)return fail(Error('附件不可用，请核对本机文件。'));
  if(previewURL)URL.revokeObjectURL(previewURL);
  previewURL=URL.createObjectURL(b);$('#k-upload').innerHTML=(meta.pdf?'<iframe title="PDF 附件" src="'+previewURL+'"></iframe>':'<img alt="附件预览" src="'+previewURL+'">')+
  '<a href="'+previewURL+'" download="'+E(meta.name)+'">下载 '+E(meta.name)+'</a>'
 }).catch(fail)
}
async function files(){
 const d=doc(),arr=d.files||[];
 pop('查看附件 · '+trail(d),(d.order?'<div id="k-archive">正在查找归档资料…</div>':'')+(d.art&&d.art!=='photo'?block('教学对照示意图',diagram(d)+hint('示意图用于特征对照，非现场原图。')):'')+
 (arr.length?block('条目附件',group(...arr.map((x,i)=>link('file:'+i,I('pin')+E(x.name))))+'<div id="k-upload"></div>'):''),
 button('read','查看原文')+(d.order?button('order','打开原工单'):'')+button('close','关闭'),'files',true);
 if(arr.length)readFile(d,0);
 if(!d.order)return;
 const request=seq,pics=(await X.media(d.order)).filter(p=>p.url);if(request!==seq)return;
 const original=d.id==='AL-018'?lookup('IMG-2026-0001')?.src:null;
 $('#k-archive').innerHTML=(pics.length?pics.map(x=>block('历史演练样例 · '+d.order+' · '+x.name,'<img alt="原工单历史附件" src="'+E(x.url)+'">')).join(''):hint('原工单没有可预览的现场照片。'))+
 (d.id==='AL-018'?hint('上次影像无统一尺度，拍摄角度与本次不同，不能比较裂缝宽度变化。','warn')+(original?block('本次样例 · IMG-2026-0001 · 仅供对照','<img alt="本次影像" src="'+E(original)+'">'):''):'')
}
function ask(value='',broaden=false){
 askQuery=value;expandedAsk=broaden;
 const P=parse(value),matches=value?find(P,all.filter(d=>active(d)&&(kind<0||d.kind===kinds[kind])),broaden):[];
 const direct=matches.filter(x=>x.same),others=matches.filter(x=>!x.same);
 function answer(items){
  return items.slice(0,3).map(({d,i})=>{
   let indices=[i];
   if(P.history&&d.kind==='历史案例')indices=Array.from(new Set([i,d.sections.findIndex(x=>x.title==='核查结果')])).filter(index=>index>=0);
   return indices.map(j=>'<div class="k-answer"><p>'+E(d.sections[j].text)+'</p>'+
   link('source:'+key(d)+':'+j,I('link')+E(trail(d)+' · '+d.sections[j].title)+'　查看原文')+'<small>'+E([d.title,d.source,place(d)].filter(Boolean).join(' · '))+'</small></div>').join('')
  }).join('')
 }
 pop('知识问答',hint('从已审核且有效的'+(kind<0?'资料':kinds[kind])+'中检索，逐段摘录原文。回答仅供核查对照。')+
 field('question','位置与问题',value,'required maxlength="180" placeholder="右洞112米上一次如何核查"')+
 between(link('askcase','示例　右洞112米上一次如何核查'),submit('查询答案'))+
 (!value?'':direct.length?block(P.has?'同点位案例':'原文摘录',answer(direct)):hint('未找到可引用资料。请调整点位、病害、型号或分类。','warn'))+
 (broaden?block('同隧道同类案例 · 不同点位',answer(others)||hint('未找到其他同类案例。')):''),
 (P.has&&!broaden?button('askmore','扩大到同隧道同类'):'')+button('close','返回结果'),'ask',true);
 if(!value)$('[name="question"]').focus()
}
const sectionFields=(s,n)=>'<div class="k-section-edit">'+field('sec','段落标题',s.title,'required maxlength="36"')+area('para','段落原文',s.text)+(n?link('remove','移除此段'):'')+'</div>';
function editor(d){
 const pending=d&&all.find(x=>x.id===d.id&&x!==d&&['pending','returned'].includes(x.state));
 if(pending)return jump(key(pending));
 if(d&&!active(d)&&d.state!=='returned')return;
 let version=d?'V'+d.version.slice(1).split('.')[0]+'.'+(+d.version.split('.')[1]+1):'V1.0';
 const v=d||{sections:[{title:'核查要点',text:''}],kind:kinds[kind<0?0:kind]};
 pop((d?'提交修订 · '+d.id:'新增条目')+' · '+version,
 hint(d?'提交后生成独立待审草稿，原有效版本在新稿审核通过后才被替代。'+(d.id==='KB-006'?'07 的道具演练固定绑定 V1.0。':''):'填写来源、适用范围和段落原文。审核通过后才可用于问答和研判。')+
 '<div class="k-fields">'+choose('kind','知识类别',kinds.map(t=>[t,t]),v.kind)+field('title','条目标题',v.title,'required maxlength="70"')+
 field('subject','专业',v.subject,'required maxlength="45"')+field('source','来源文件、版本或工单',v.source,'required maxlength="120"')+
 field('model','设备型号（设备资料必填）',v.model,'maxlength="40"')+field('topic','病害类型或主题',v.topic,'maxlength="50"')+
 field('site','隧道（历史案例必填）',v.site,'maxlength="55"')+field('tube','洞别（历史案例必填）',v.tube,'maxlength="20"')+
 field('meter','里程（米）',v.meter,'min="0" max="999999" step="1"','number')+field('tags','检索关键词',v.tags,'maxlength="120"')+'</div>'+
 field('scope','适用范围',v.scope,'required maxlength="240"')+
 '<div id="k-paras">'+v.sections.map(sectionFields).join('')+'</div>'+link('addsec',I('add')+'添加段落')+
 '<div class="k-block"><h3>关联研判类型</h3><div class="k-checks">'+fields.map((t,i)=>'<label class="k-check"><input type="checkbox" name="case" value="'+(i+1)+'" '+(v.cases?.includes(i+1)?'checked':'')+'>'+t+'</label>').join('')+'</div></div>'+
 (v.files?.length?'<div class="k-block"><h3>保留附件</h3>'+v.files.map((f,i)=>'<label class="k-check"><input type="checkbox" name="keep" value="'+i+'" checked>'+E(f.name)+'</label>').join('')+'</div>':'')+
 '<label>补充附件（PDF 或图片，单个不超过 8 MB）<input type="file" accept=".pdf,.png,.jpg,.jpeg,.webp" name="file" multiple></label>'+
 field('by','提交人','','required maxlength="32"')+area('reason',d?'修订说明':'收录说明','',d?'required maxlength="500"':'maxlength="500"'),
 pair('提交审核'),'edit',true);
 modal.querySelector('form').dataset.orig=d?key(d):'';modal.querySelector('form').dataset.ver=version;
 if(v.order)for(const n of ['site','tube','meter'])modal.querySelector('[name="'+n+'"]').readOnly=true
}
function audit(stop=false){
 const d=doc();
 pop((stop?'标记失效':'审核条目')+' · '+trail(d),
 info('标题',d.title)+fieldsOf(d)+reviewDetails(d)+
 (stop?hint('失效后停止新检索与引用，已有引用可追溯原版本。','warn'):d.sections.map(s=>block(s.title,'<p>'+E(s.text)+'</p>')).join('')+
 (attachments(d)?link('files',I('pin')+'查看附件'):'')+choose('decision','审核结果',[['pass','审核通过，发布新版本'],['return','退回补充']],'pass'))+
 field('reviewer',stop?'操作人':'审核人','','required maxlength="32"')+area('opinion',stop?'失效原因':'审核意见')+check('confirmed',stop?'已核对失效范围和原引用。':'已核实来源、适用范围、段落内容及附件。'),
 pair(stop?'确认失效':'提交审核结果'),stop?'stop':'review',true)
}
function help(){
 pop('检索与引用说明',block('1　先找同点位记录',link('example',E(example))+hint('点击示例检索，再选择“扩大到同隧道同类”对照其他里程。'))+
 block('2　核对原文和证据','点击段落标题或“查看原文”，从原工单检查上次影像。引用时选择目标研判及引用人。')+
 block('3　审核后再引用','问答只检索已审核的有效条目。修订后生成待审稿，审核通过的新版替代旧版。旧版保留原引用。')+
 hint('本机离线演示，采用关键词与位置匹配。内置规范、型号和预案是教学样例，不能作为现场操作依据。'),button('close','关闭')+button('askcase','试用问答','solid'),'help')
}


const ensure=(b,t)=>{if(!b)throw Error(t)};
async function send(form){
 const f=new FormData(form),data=Object.fromEntries(f),d=doc(),act=form.dataset.kf;
 for(const k in data)if(typeof data[k]==='string')data[k]=data[k].trim();
 for(const el of form.elements)if(el.required&&el.type!=='checkbox')ensure(el.value.trim(),'请完整填写必填内容。');
 if(act==='search'){q=data.query;wide=false;draw(true);return}
 if(act==='ask'){q=data.question;wide=false;view='active';draw(true);return ask(data.question)}
 if(act==='attach'){
  ensure(active(d)&&data.job,'请核对在办工单和有效来源。');
  const s=d.sections[+data.idx];part=+data.idx;shut();
  return X.bindOrder(data.job,{id:d.id,version:d.version,title:d.title,section:s.title,text:s.text,source:d.source,by:data.by})
 }
 if(act==='cite'){
  ensure(active(d)&&data.fx,'请确认目标研判和来源有效性。');
  const s=d.sections[+data.idx];part=+data.idx;shut();refreshPreview();
  return X.cite({fx:data.fx,id:d.id,version:d.version,title:d.title,section:s.title,text:s.text,source:d.source,order:d.order||'',by:data.by})
 }
 if(act==='edit'){
  const orig=all.find(x=>key(x)===form.dataset.orig);
  const {kind,title,subject,model,source,site,tube,tags,topic,scope,by,reason}=data,meter=data.meter===''?'':+data.meter;
  ensure(!orig||orig.kind===kind,'修订时请保留原知识类别。');
  ensure(kind!==kinds[2]||model,'设备资料需填写适用型号。');
  ensure(kind!==kinds[4]||(site&&tube&&meter!==''),'历史案例需填写隧道、洞别和里程。');
  const sec=f.getAll('sec'),p=f.getAll('para'),sections=sec.map((t,i)=>({title:t.trim(),text:p[i].trim()}));
  ensure(new Set(sections.map(s=>s.title)).size===sections.length,'请为不同段落填写独立标题。');
  const files=f.getAll('keep').map(i=>orig.files[+i]),incoming=f.getAll('file').filter(x=>x.name);
  ensure(files.length+incoming.length<=6,'单个版本最多保存 6 份附件。');
  for(const x of incoming)ensure(x.size&&x.size<=8*1024*1024&&['application/pdf','image/jpeg','image/png','image/webp'].includes(x.type),'附件需为 8 MB 以内的 PDF、PNG、JPG 或 WEBP。');
  for(const x of incoming){
   const id=await X.put(x);ensure(id,'附件保存失败。');files.push({id,name:x.name,pdf:x.type==='application/pdf'});
   if(!form.isConnected)return
  }
  const next={...orig,id:orig?.id||['GF','BH','SB','YA','AL'][kinds.indexOf(kind)]+'-'+(++D.serial),version:form.dataset.ver,kind,title,subject,model,source,site,tube,meter,tags,topic,scope,by,reason,sections,files,cases:f.getAll('case').map(Number),at:now(),state:'pending',review:'',reviewed:'',reviewer:''};
  if(orig?.state==='returned'){orig.state='replaced';orig.endReason='退回后修订为 '+next.version;orig.endBy=by;orig.ended=next.at}
  all.unshift(next);persist();jump(key(next));note('已提交待审稿 · '+trail(next));return
 }
 if(act==='review'&&d?.state==='pending'){
  const pass=data.decision==='pass',prev=all.find(x=>x.id===d.id&&active(x)),at=now();
  if(pass&&prev)Object.assign(prev,{state:'replaced',endBy:data.reviewer,ended:at,endReason:'由 '+d.version+' 替代，保留原引用。'});
  Object.assign(d,{reviewer:data.reviewer,reviewed:at,review:data.opinion,state:pass?'active':'returned'});
  persist();jump(key(d));note(pass?'审核通过 · '+trail(d):'已退回补充');return
 }
 if(act==='stop'&&active(d)){
  Object.assign(d,{state:'expired',ended:now(),endBy:data.reviewer,endReason:data.opinion});
  persist();jump(key(d));note('已停止新引用，保留原版记录。')
 }
}
function jump(val,idx){
 if(!target(val))return;
 shut();if(idx!=null)part=idx;draw();shell.querySelector('.k-hit.on')?.scrollIntoView({block:'nearest'})
}
function home(){shut();q='';wide=false;kind=-1;view='active';draw(true);host.scrollTop=0}
async function act(b){
 const [a,v,w]=b.dataset.ka.split(':'),d=doc();
 switch(a){
 case 'help':return help();
 case 'kind':kind=+v;wide=false;return draw(true);
 case 'view':view=v;kind=-1;q='';wide=false;return draw(true);
 case 'choose':selected=v;part=hits.find(x=>key(x.d)===v).i;return refreshPreview(true);
 case 'part':{const y=$('.k-source').scrollTop;part=+v;refreshPreview();$('.k-source').scrollTop=y;return}
 case 'read':return readDoc();
 case 'locate':part=+v;refreshPreview();return readDoc();
 case 'file':return readFile(d,v);
 case 'files':return files();
 case 'order':shut();return X.order(d.order);
 case 'expand':wide=!wide;return draw();
 case 'refs':return references();
 case 'audit':return pop('审核信息 · '+trail(d),fieldsOf(d)+reviewDetails(d),button('close','关闭')+button('versions','版本记录','solid'),'audit');
 case 'versions':return versions();
 case 'goto':return jump(v);
 case 'source':{
  q=askQuery;wide=expandedAsk;view='active';selected=v;part=+w;shut();draw();
  if(selected!==v)jump(v,+w);
  return readDoc()
 }
 case 'attach':return attach();
 case 'cite':return cite();
 case 'ask':return ask($('.k-top input').value.trim());
 case 'askcase':q='右洞112米上一次如何核查';view='active';wide=false;draw(true);return ask(q);
 case 'askmore':q=$('[name="question"]').value.trim();wide=true;view='active';draw(true);return ask(q,true);
 case 'review':return audit();
 case 'stop':return audit(true);
 case 'edit':return editor(d);
 case 'new':return editor();
 case 'remove':return b.closest('.k-section-edit')?.remove();
 case 'addsec':{
  const box=$('#k-paras');if(box.children.length>=12)return fail(Error('一个条目最多设置 12 个段落。'));
  box.insertAdjacentHTML('beforeend',sectionFields({title:'',text:''},box.children.length));box.lastElementChild.querySelector('input').focus();return
 }
 case 'example':home();q=example;return draw(true);
 case 'close':return shut();
 case 'reset':return home()
 }
}
function fail(e){const err=$('.k-err');if(err)err.textContent=e.message;else note(e.message||'操作未完成，请重试。')}
on(host,'click',ev=>{const b=ev.target.closest('[data-ka]');if(!b||b.disabled)return;ev.preventDefault();act(b).catch(fail)});
on(host,'submit',ev=>{const f=ev.target;if(!f.dataset.kf)return;ev.preventDefault();if(f.dataset.lock)return;f.dataset.lock='1';send(f).catch(fail).finally(()=>delete f.dataset.lock)});
on(host,'change',ev=>{if(ev.target.name==='idx')$('#k-quote').textContent=doc().sections[+ev.target.value].text});
on(modal,'cancel',ev=>{ev.preventDefault();shut()});
on(modal,'click',ev=>{if(ev.target!==modal||['edit','review','cite'].includes(opened))return;const r=modal.getBoundingClientRect();if(ev.clientX<r.left||ev.clientX>r.right||ev.clientY<r.top||ev.clientY>r.bottom)shut()});
if(focus&&!target(focus))note('没有找到对应的资料版本，已返回知识检索。');
draw();shell.querySelector('.k-hit.on')?.scrollIntoView({block:'nearest'});
return {knowledge:true,home,help,dispose(){disposed=true;life.abort();shut();host.classList.remove('k-host')}}


}

if(extra){const X=makeBridge();return extra==='orders'?orderDesk(host,jump,X):knowledgeDesk(host,jump,X)}
if(tm)return teamWorkspace();
const lifeFx=new AbortController(),listen05=(node,event,fn)=>node.addEventListener(event,fn,{signal:lifeFx.signal});
function showErrorFx(err){const out=el('.fx-error');if(out)out.textContent=err.message;else note(err.message||'操作未完成，请重试。')}
host.classList.add('fx-host');
renderFx(false);
overlay=document.createElement('dialog');overlay.className='fx-dialog';host.appendChild(overlay);
listen05(host,'click',e=>{
 const n=e.target.closest('[data-fx]');if(n&&!n.disabled){e.preventDefault();doFx(n.dataset.fx).catch(showErrorFx)}
});
listen05(host,'keydown',e=>{
 const g=e.target.closest('g[data-fx]');
 if(g&&(e.key==='Enter'||e.key===' ')){e.preventDefault();doFx(g.dataset.fx).catch(showErrorFx)}
});
listen05(host,'change',e=>{const k=e.target.dataset.filterfx;if(k){f[k]=e.target.value;f.seg=null;if(page05==='rules')page05='map';renderFx(false)}});
listen05(host,'submit',e=>{
 if(!e.target.dataset.fxform)return;e.preventDefault();const b=e.submitter;if(b?.disabled)return;
 if(b)b.disabled=true;saveFx(e.target).catch(showErrorFx).finally(()=>{if(b)b.disabled=false})
});
listen05(overlay,'cancel',e=>{e.preventDefault();close05()});
listen05(overlay,'click',e=>{if(e.target===overlay){const a=overlay.getBoundingClientRect();if(e.clientY<a.top||e.clientY>a.bottom||e.clientX<a.left||e.clientX>a.right)close05()}});
if(ST.__showOrderRisk===selected){ST.__showOrderRisk='';detailFx(current())}
return {home:reset05,help:helpFx,dispose(){close05();lifeFx.abort();host.classList.remove('fx-host')}};

}
window.dataCenter={refresh(){if(visible&&ready){rebuild();if(riskView?.command)riskView.sync();else render()}},open:(...args)=>open(...args).catch(fail),close,visible:()=>visible};


let miniClouds=[];
function unmountMaps(){for(const view of miniClouds)view.destroy();miniClouds=[]}
function gallery(rows){
 if(!rows.length||offset!==0||Object.values(filters).some(Boolean))return '';
 if(section==='point'){
  const sources=rows.filter(r=>r.version);
  return `<div class="dc-miniMaps">${sources.map(r=>`<div><div class="dc-miniHead"><span>${badge(r.version.toUpperCase(),r.version==='v2'?'mint':'blue')} ${r.version==='v2'?'全量点云':'抽稀版本'}　${pretty(r.count)} 点</span>
  ${btn('cloud:'+r.id,'三维预览','box','link')}</div><canvas data-map-version="${r.version}" aria-label="点云 ${r.version} 可拖动旋转"></canvas></div>`).join('')}</div>`
 }
 if(section!=='image')return '';
 const media=rows.filter(r=>r.src).slice(0,3);
 if(!media.length)return '';
 return `<div class="dc-photos">${media.map(r=>`<button data-dc="view:${r.id}"><img src="${r.kind==='video'?savedCover:r.src}" alt="${esc(r.subtype)}"><span>${icon(iconFor(r))}${esc(r.subtype)}</span>${r.kind==='video'?icon('ixplay'):''}<div><strong>${esc(r.file)}</strong><small>${esc(locationText(r))}</small></div></button>`).join('')}</div>`
}


})();
window.onresize=size;syncLayers();paintVideo();repaint();terrain();size();window.presetEvidence();
if(['#data','#detect','#risk','#team','#command','#orders','#knowledge'].includes(location.hash))window.dataCenter.open(location.hash.slice(1),false);else if(location.hash==='#inspection')window.inspection.open(false);else if(location.hash!=='#region'){
 enter(false,'robot',false);skipTravel?.();
}
