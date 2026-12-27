"""模拟仓库实时链路，默认仅绑定本机。"""
import argparse, json, threading, time
from http.client import HTTPConnection, HTTPException
from urllib.parse import urlsplit, parse_qs
from http.server import ThreadingHTTPServer
import tron_sim as pi

class Live(pi.Handler):
    def forward(self, path):
        conn=HTTPConnection('127.0.0.1',args.port,timeout=3)
        try:
            conn.request(self.command,path,headers={'X-Inspection-Control':'1'} if self.command=='POST' else {})
            res=conn.getresponse()
            body=res.read()
            if res.status!=200 or res.headers.get_content_type()!='application/json':
                return self.send_error(502)
            self.reply(body)
        except (OSError,HTTPException):
            self.send_error(503)
        finally:
            conn.close()

    def do_GET(self):
        url=urlsplit(self.path)
        if url.path!='/api/v1/live':return self.send_error(404)
        channel=parse_qs(url.query,keep_blank_values=True).get('channel',['snapshot'])[-1]
        if channel not in ('snapshot','visible','thermal','rgb1','rgb2'):return self.send_error(422)
        self.forward('/'+channel)

    def do_POST(self):
        if self.headers.get('X-Inspection-Control')!='1':return self.send_error(403)
        prefix='/api/v1/live/'
        if not self.path.startswith(prefix):return self.send_error(404)
        dev,_,state=self.path[len(prefix):].partition('/')
        if dev not in ('inspection','gimbal','buzzer') or state not in ('on','off'):
            return self.send_error(422)
        self.forward('/'+dev+'/'+state)

import asyncio
from aiohttp import web, ClientSession, WSMsgType, ClientTimeout

rates={'telemetry':2,'rgb1':15,'rgb2':15,'thermal':4}
listeners=set()

def event_state():
    with pi.lock:
        active=[k for k,r in pi.snapshot['gas']['readings'].items() if r['message']]
        if 'smoke' in pi.applied:active.append('smoke')
        if pi.snapshot['images']['maximum_c']>=60:active.append('heat')
        return dict(scene=pi.current,triggers=sorted(pi.applied),auto=pi.scene=='auto',recording=pi.recording,
                    controls=pi.controls.copy(),active=active)

async def events():
    old=None
    while True:
        state=event_state()
        if state!=old:
            for q in tuple(listeners):
                if q.full():q.get_nowait()
                q.put_nowait(state)
            old=state
        await asyncio.sleep(.04)

async def send(ws,k,q):
    due=time.monotonic()
    last=None
    while True:
        if k=='events':
            state=await q.get()
            if state!=last:
                before=set(last['active']) if last else set()
                now=set(state['active'])
                await ws.send_json(dict(state,type='change' if last else 'initial',
                    time=pi.datetime.now().astimezone().isoformat(),
                    raised=sorted(now-before),cleared=sorted(before-now)))
                last=state
        else:
            with pi.lock:
                data=dict(pi.snapshot,recording=pi.recording,controls=pi.controls.copy()) if k=='telemetry' else pi.frames[k]
            if k=='telemetry':await ws.send_json(data)
            else:await ws.send_bytes(data)
            due=max(time.monotonic(),due+1/rates[k])
            await asyncio.sleep(max(0,due-time.monotonic()))

async def stream(req):
    k=req.match_info['topic']
    if k not in (*rates,'events','control'):raise web.HTTPNotFound()
    origin=req.headers.get('Origin')
    if origin and origin not in (f'http://127.0.0.1:{args.port}',f'http://localhost:{args.port}'):
        raise web.HTTPForbidden()
    ws=web.WebSocketResponse(heartbeat=20,max_msg_size=8192,compress=False)
    await ws.prepare(req)
    q=asyncio.Queue(maxsize=64)
    if k=='events':
        listeners.add(q)
        q.put_nowait(event_state())
    sender=None
    if k!='control':
        sender=asyncio.create_task(send(ws,k,q))
        sender.add_done_callback(lambda task: asyncio.create_task(ws.close()) if not ws.closed else None)
    try:
        async for msg in ws:
            if k!='control' or msg.type!=WSMsgType.TEXT:continue
            try:
                cmd=json.loads(msg.data)
                dev,state=cmd['device'],cmd['state']
                if dev=='trigger':
                    result=pi.trigger(cmd['name'],state)
                    await ws.send_json(dict(ok=True,id=cmd.get('id'),result=result))
                    continue
                if dev not in ('inspection','buzzer','gimbal') or state not in ('on','off'):
                    raise ValueError
                async with req.app[CLIENT].post(base+'/'+dev+'/'+state,headers={'X-Inspection-Control':'1'}) as res:
                    result=await res.json()
                await ws.send_json(dict(ok=True,id=cmd.get('id'),result=result))
            except (KeyError,ValueError,TypeError):
                await ws.send_json(dict(ok=False,error='expected device and state (on/off)'))
    finally:
        listeners.discard(q)
        if sender:
            sender.cancel()
            await asyncio.gather(sender,return_exceptions=True)
    return ws

CLIENT=web.AppKey('client',ClientSession)
async def http(req):
    if req.method not in ('GET','POST'):raise web.HTTPMethodNotAllowed(req.method,['GET','POST'])
    headers={k:req.headers[k] for k in ('X-Inspection-Control','X-Inspection-Archive') if k in req.headers}
    async with req.app[CLIENT].request(req.method,base+req.raw_path,headers=headers,allow_redirects=False) as res:
        return web.Response(status=res.status,body=await res.read(),headers={
            k:v for k,v in res.headers.items() if k.lower() in ('content-type','cache-control','x-archive-sha256')})

async def main():
    global base
    local='127.0.0.1'
    pi.select(args.scene)
    pi.recording=not args.preview
    pi.current=pi.tick()
    with ThreadingHTTPServer((local,0),pi.Handler) as source, ThreadingHTTPServer((local,args.live_port),Live) as live:
        base=f'http://127.0.0.1:{source.server_port}'
        async with ClientSession(timeout=ClientTimeout(total=8),auto_decompress=False) as client:
            app=web.Application()
            app[CLIENT]=client
            app.router.add_get('/ws/{topic}',stream)
            app.router.add_route('*','/{tail:.*}',http)
            runner=web.AppRunner(app,shutdown_timeout=1)
            await runner.setup()
            await web.TCPSite(runner,local,args.port).start()
            for task in (pi.loop,source.serve_forever,live.serve_forever):
                threading.Thread(target=task,daemon=True).start()
            print(f'控制页面 http://{local}:{args.port}/\n实时订阅 ws://{local}:{args.port}/ws/telemetry\nHTTP http://{local}:{args.live_port}/api/v1/live',flush=True)
            event_task=asyncio.create_task(events())
            try:
                while True:
                    print(pi.snapshot['gas']['time'],event_state()['active'],flush=True)
                    await asyncio.sleep(1)
            finally:
                event_task.cancel()
                await runner.cleanup()

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--port',type=int,default=8765)
    p.add_argument('--live-port',type=int,default=8000)
    p.add_argument('--scene',choices=[*pi.targets,'auto'],default='normal')
    p.add_argument('--preview',action='store_true')
    args=p.parse_args()
    try:asyncio.run(main())
    except KeyboardInterrupt:pass
