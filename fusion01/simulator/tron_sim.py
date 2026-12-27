"""TRON1 巡检采集端模拟器 | Python 3.9+ | pip install pillow
运行 python run.py，访问 http://127.0.0.1:8765/
仅在隔离的测试环境使用。巡检存档在内存中，退出清空。
"""
import random
import argparse, base64, csv, hashlib, io, json, math, threading, time
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit, parse_qs
from PIL import Image, ImageDraw, ImageFilter

PAGE = """<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<title>巡检模拟器</title><style>
body{background:#0c1623;color:#edf6ff;font:16px system-ui;max-width:1050px;margin:5vh auto;padding:16px}
small{color:#63dfcd;letter-spacing:2px}button,article{background:#18293d;border:1px solid #31445a;border-radius:10px;color:inherit;padding:12px;margin:4px}
button{cursor:pointer;font:inherit}button:hover,.on{background:#63dfcd;color:#102332}
section{display:flex;flex-wrap:wrap;margin:20px 0}article{flex:1}b{font-size:24px;display:block}img{width:32%;border-radius:8px}p{color:#a8bdd3}
</style><small>TRON1　/　WebSocket 2.1　/　SIMULATION ONLY</small><h1>隧道巡检模拟器</h1>
<p>模拟数据 · 不控制硬件 · 巡检时保留最近 120 组图像和当天气体记录，退出清空</p>
<p id="alerts"></p><p>点击触发，再点解除。可叠加，青色表示已启用。解除后读数逐渐回落。</p><div id="modes"></div><section id="cards"></section><div id="views"></div>
<p id="info"></p><div id="switches"></div><p id="err"></p>
<script>
const el=id=>document.getElementById(id);
function button(id,label,path){
 let b=document.createElement('button');b.textContent=label;
 b.onclick=async()=>{try{let r=await fetch(path,{method:'POST',headers:{'X-Inspection-Control':'1'}});
 if(!r.ok)throw Error(r.status);el('err').textContent=''}catch(e){el('err').textContent='操作失败 '+e}};
 el(id).append(b);return b}
let modes={};
modes.normal=button('modes','全部解除','/sim/normal');
for(let [k,v] of Object.entries({gas:'气体联动',ch4:'甲烷',co:'一氧化碳',h2s:'硫化氢',low:'低氧',heat:'设备发热',smoke:'烟雾',fault:'气体通信故障'}))
 modes[k]=button('modes',v,'/trigger/'+k+'/toggle');
modes.auto=button('modes','自动轮播','/sim/auto');
for(let [k,v] of Object.entries({inspection:'巡检',buzzer:'蜂鸣器',gimbal:'云台'}))
 for(let s of ['on','off'])button('switches',(s=='on'?'开启':'关闭')+v,'/'+k+'/'+s);
for(let k of ['rgb1','rgb2','thermal']){let i=new Image();i.id=k;el('views').append(i)}
let down=new Set();
function connect(k,cb){
 const ws=new WebSocket('ws://'+location.host+'/ws/'+k);
 ws.onmessage=e=>{down.delete(k);el('err').textContent=down.size?'重连中 '+[...down].join(', '):'';cb(e.data)};
 ws.onclose=()=>{down.add(k);el('err').textContent='重连中 '+[...down].join(', ');setTimeout(()=>connect(k,cb),1500)};
}
for(let k of ['rgb1','rgb2','thermal'])connect(k,data=>{
 let i=el(k),old=i.src;i.src=URL.createObjectURL(new Blob([data],{type:k=='thermal'?'image/png':'image/jpeg'}));
 if(old)URL.revokeObjectURL(old)
});
connect('events',raw=>{
 let s=JSON.parse(raw);
 for(let k in modes)modes[k].className=s.triggers.includes(k)||k=='auto'&&s.auto||k=='normal'&&!s.auto&&!s.triggers.length?'on':'';
 el('alerts').textContent=s.active.length?'异常 · '+s.active.join(' / '):'当前无异常';
});
connect('telemetry',raw=>{let s=JSON.parse(raw);
 el('cards').innerHTML=Object.entries(s.gas.readings).map(([k,r])=>'<article>'+k.toUpperCase()+'<b>'+(r.value??'—')+' '+r.unit+'</b>'+(r.message||'正常')+'</article>').join('')+'<article>最高温度<b>'+s.images.maximum_c+' °C</b></article>';
 el('info').textContent=[s.recording?'巡检中':'仅预览',s.controls.buzzer?'蜂鸣器响':'蜂鸣器静音',s.controls.gimbal?'云台扫描':'云台停止',s.gas.time].join('　');
});
</script>"""

lock = threading.RLock()
scene = 'normal'
since = time.monotonic()
recording = False
controls = dict(buzzer=False, gimbal=False, pending=False, centering=False)
files, frames, snapshot = {}, {}, {}
last_save = seq = 0
alarm = False
channels = ('ch4','o2','co','h2s')
units = ('%LEL','%VOL','ppm','ppm')
normal_ranges = [(0,2),(20.7,21.0),(0,4),(0,1),(29,36)]
abnormal_ranges = [(32,55),(17.2,18.6),(35,85),(13,24),(68,93)]
keys = ('ch4','low','co','h2s','heat')
targets = ('normal','gas','smoke','fault',*keys)
enabled=set()
applied=set()
values=[random.uniform(*r) for r in normal_ranges]
goals=values.copy()
next_change=[0.0]*5
previous=[False]*5

def select(name):
    global scene,since
    scene,since=name,time.monotonic()
    enabled.clear()
    if name not in ('normal','auto'):enabled.add(name)

def trigger(name,action):
    global scene
    if name not in targets or name=='normal' or action not in ('on','off','toggle'):
        raise ValueError
    with lock:
        if scene=='auto':enabled.clear()
        if action=='on' or (action=='toggle' and name not in enabled):
            enabled.add(name)
        else:
            enabled.discard(name)
        scene='+'.join(sorted(enabled)) or 'normal'
        return dict(scene=scene,triggers=sorted(enabled))

def sample(t,flags):
    for i,key in enumerate(keys):
        abnormal=key in flags or ('gas' in flags and key in ('ch4','co','h2s'))
        if previous[i]!=abnormal or t>=next_change[i]:
            bounds=(abnormal_ranges if abnormal else normal_ranges)[i]
            goals[i]=random.uniform(*bounds)
            next_change[i]=t+random.uniform(.65,1.6)
            previous[i]=abnormal
        values[i]+=(goals[i]-values[i])*.10

def render(key, mode, peak, now):
    thermal = key=='thermal'
    im=Image.new('RGB',(480,300),'#1e174a' if thermal else '#263644')
    d=ImageDraw.Draw(im)
    x=100 if key=='rgb2' else 220
    if controls['gimbal']:
        x+=int(55*math.sin(time.monotonic()))
    for i in range(5):
        d.rectangle((i*36,40+i*16,480-i*36,290-i*16),outline='#495c70',width=3)
    d.rectangle((x,75,x+140,260),fill='#863779' if thermal else '#96a9ba',outline='white')
    for j in range(6):
        d.rectangle((x+18,100+j*8,x+94,103+j*8),fill='#263547')
    if thermal:
        for r in range(55,0,-1):
            a=(1-r/55)*min(1,peak/80)
            d.ellipse((x+70-r,185-r,x+70+r,185+r),fill=(135+int(120*a),55+int(194*a),121-int(90*a)))
        im=im.filter(ImageFilter.GaussianBlur(5))
        d=ImageDraw.Draw(im)
        d.text((x+45,175),f'{peak} C',fill='black')
    elif 'smoke' in applied:
        for j in range(15):
            u=x+75+int(19*math.sin(j*.4+time.monotonic()*3))
            v=154-j*9
            d.ellipse((u-j-9,v-20,u+j+9,v+10),fill='#ced4da')
    d.text((12,12),f'SIM  /  {key.upper()}  /  {mode.upper()}    {now:%H:%M:%S.%f}',fill='white')
    buf=io.BytesIO()
    im.save(buf,'PNG' if thermal else 'JPEG')
    return buf.getvalue()

def save(now, readings):
    global seq
    seq+=1
    stamp=now.strftime('%Y%m%d_%H%M%S_%f')
    for k,data in frames.items():
        path=f'thermal/thermal_{stamp}.png' if k=='thermal' else f'visible/{k}/color_{stamp}.jpg'
        files[path]=data
    name=f'gas/gas_{now:%Y-%m-%d}.csv'
    out=io.StringIO()
    w=csv.writer(out)
    if name not in files:
        w.writerow(['\ufeff时间','编号','CH4(%LEL)','O2(%VOL)','CO(ppm)','H2S(ppm)','状态'])
    msgs='；'.join(r['message'] for r in readings.values() if r['message'])
    w.writerow([now.isoformat(timespec='microseconds'),f'{seq:06d}',*[r['value'] for r in readings.values()],msgs or '正常'])
    files[name]=files.get(name,b'')+out.getvalue().encode()
    for path in list(files):
        if path!=name and (path.endswith('.csv') or len(files)>361):
            del files[path]

def tick():
    global snapshot, alarm, last_save
    t=time.monotonic()
    now=datetime.now().astimezone()
    mode=('normal','gas','normal','heat','normal','smoke')[int((t-since)//12)%6] if scene=='auto' else scene
    applied.clear()
    applied.update(enabled if scene!='auto' else ([] if mode=='normal' else [mode]))
    sample(t,applied)
    readings={}
    for i,(k,unit,limit) in enumerate(zip(channels,units,[25,23.5,24,10])):
        val=str(round(values[i],1) if i==1 else round(values[i]))
        msg=None
        status='normal'
        if 'fault' in applied:
            val,status,msg=None,'timeout',k.upper()+'状态：timeout'
        elif float(val)>limit:
            msg=k.upper()+('富氧' if i==1 else '超限')+f'：{val}{unit}>{limit}{unit}'
        elif i==1 and float(val)<19.5:
            msg=f'O2低氧报警：{val}%VOL<19.0%VOL' if float(val)<19 else f'O2低氧预警：{val}%VOL<19.5%VOL'
        readings[k]=dict(value=val,unit=unit,status=status,message=msg)
    peak=round(values[4],1)
    active=recording and ('smoke' in applied or any(r['message'] for r in readings.values() if r['value'] is not None))
    if active!=alarm:
        controls['buzzer']=alarm=active
    for k in ['rgb1','rgb2','thermal']:
        frames[k]=render(k,mode,peak,now)
    stamp=now.isoformat()
    snapshot=dict(gas=dict(time=stamp,readings=readings),images=dict(time=stamp,
        times=dict.fromkeys(frames,stamp),fps=dict(rgb1=15.0,rgb2=15.0),maximum_c=peak,
        visible=True,rgb1=True,rgb2=True,thermal=True,image=None))
    if recording and t-last_save>=2:
        save(now,readings)
        last_save=t
    return mode

def loop():
    global current
    while True:
        start=time.monotonic()
        with lock:
            current=tick()
        time.sleep(max(0,1/15-time.monotonic()+start))

def version(data):
    return hashlib.sha256(data).hexdigest()

class Handler(BaseHTTPRequestHandler):
    timeout=5
    def log_message(self,*args): pass
    def reply(self,data,kind='application/json',digest=None):
        if not isinstance(data,bytes):
            data=json.dumps(data,ensure_ascii=False).encode()
        self.send_response(200)
        self.send_header('Content-Type',kind)
        self.send_header('Cache-Control','no-store')
        self.send_header('Content-Length',str(len(data)))
        if digest:self.send_header('X-Archive-SHA256',digest)
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        url=urlsplit(self.path)
        k=url.path[1:]
        if not k:return self.reply(PAGE.encode(),'text/html; charset=utf-8')
        with lock:
            if k=='inspection':data=dict(recording=recording)
            elif k in ('archive','archive/file'):
                if not recording:return self.send_error(423)
                if self.headers.get('X-Inspection-Archive')!='1':return self.send_error(403)
                items=files.copy()
                data=None
            elif k in ('sim','snapshot','visible','rgb1','rgb2','thermal'):
                data=dict(snapshot,recording=recording,controls=controls.copy())
                if k=='sim':data.update(scene=current,auto=scene=='auto',triggers=sorted(applied))
                if k=='visible':k='rgb1'
                if k in frames:data['images']=dict(snapshot['images'],image=base64.b64encode(frames[k]).decode())
            else:return self.send_error(404)
        if k=='archive':
            data=[dict(name=n,size=len(b),version=version(b)) for n,b in items.items()]
        if k=='archive/file':
            try:
                q=parse_qs(url.query,max_num_fields=5)
                b=items[q['name'][0]]
                size,off=int(q['size'][0]),int(q['offset'][0])
                if size!=len(b) or not 0<=off<=size or q['version'][0]!=version(b):raise ValueError
            except (KeyError,ValueError):return self.send_error(409)
            return self.reply(b[off:],'application/octet-stream',version(b))
        self.reply(data)

    def do_POST(self):
        global scene,since,recording,last_save,alarm
        if self.headers.get('X-Inspection-Control')!='1':return self.send_error(403)
        dev,_,action=self.path[1:].partition('/')
        with lock:
            if dev=='sim' and action in (*targets,'auto'):
                select(action)
                data=dict(scene=scene)
            elif dev=='trigger':
                name,_,state=action.partition('/')
                try:data=trigger(name,state)
                except ValueError:return self.send_error(400)
            elif dev in ('inspection','buzzer','gimbal') and action in ('on','off'):
                on=action=='on'
                if dev=='inspection':
                    if recording!=on:
                        recording=on
                        last_save=0
                        controls['buzzer']=alarm=False
                    data=dict(recording=on)
                else:
                    controls[dev]=on
                    data=controls.copy()
            else:return self.send_error(404)
        self.reply(data)
