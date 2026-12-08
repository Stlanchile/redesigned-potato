/* Continuous, seekable patrol and equipment-verification scenes. */
(() => {
  'use strict';
  const clamp = (v, lo=0, hi=1) => Math.max(lo, Math.min(hi, v));
  const ramp = (t,a,b) => {const f=clamp((t-a)/(b-a)); return f*f*(3-2*f)};
  const lerp = (a,b,f) => a+(b-a)*f;

  window.createPatrolFilm = function(canvas,route){
    const offline=route==='offline', T=RoadwatchThree;
    const renderer=new T.WebGLRenderer({canvas,antialias:true,powerPreference:'low-power'});
    renderer.setPixelRatio(Math.min(1.45,devicePixelRatio||1));
    renderer.outputColorSpace=T.SRGBColorSpace;
    const scene=new T.Scene(), camera=new T.PerspectiveCamera(57,1,.08,440);
    scene.background=new T.Color(0x8ea4a4);
    scene.fog=new T.FogExp2(0x869b9d,.014);
    const hemi=new T.HemisphereLight(0xe4f4ff,0x605348,1.55);
    const sun=new T.DirectionalLight(0xffead4,2);
    sun.position.set(-9,20,-12); scene.add(hemi,sun);
    const box=new T.BoxGeometry(1,1,1), cyl=new T.CylinderGeometry(.5,.5,1,16);
    const cone=new T.CylinderGeometry(.04,.5,1,10), ball=new T.SphereGeometry(.5,14,10);
    const scratch=new T.Group(), groups=new Map(), materialCache=new Map(), textures=[];
    const geometries=new Set([box,cyl,cone,ball]), instances=[];
    let seed=31267;
    function random(){seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296}
    function material(color,basic=false){
      const key=color+'/'+basic;
      if(!materialCache.has(key))materialCache.set(key,basic?new T.MeshBasicMaterial({color}):new T.MeshStandardMaterial({color,roughness:.78,metalness:.09}));
      return materialCache.get(key);
    }
    function grit(color,scale,rock=false){
      const tile=document.createElement('canvas');tile.width=tile.height=128;
      const ctx=tile.getContext('2d');ctx.fillStyle=color;ctx.fillRect(0,0,128,128);
      for(let i=0;i<6200;i++){
        ctx.fillStyle=random()<.48?'rgba(10,16,18,.095)':'rgba(250,248,228,.081)';
        const n=random();ctx.fillRect(random()*128,random()*128,rock?n*5+.5:n*2+1,rock?n*3+.6:1);
      }
      const tex=new T.CanvasTexture(tile);tex.colorSpace=T.SRGBColorSpace;
      tex.wrapS=tex.wrapT=T.RepeatWrapping;tex.repeat.set(scale[0],scale[1]);textures.push(tex);
      const m=new T.MeshStandardMaterial({map:tex,roughness:.97,side:T.DoubleSide});materialCache.set('grit'+textures.length,m);return m;
    }
    function part(g,m,x,y,z,w,h,d,rx=0,ry=0,rz=0,parent=null){
      const mat=typeof m==='string'?material(m):m;
      if(parent){const mesh=new T.Mesh(g,mat);mesh.position.set(x,y,z);mesh.scale.set(w,h,d);mesh.rotation.set(rx,ry,rz);parent.add(mesh);return mesh}
      scratch.position.set(x,y,z);scratch.scale.set(w,h,d);scratch.rotation.set(rx,ry,rz);scratch.updateMatrix();
      let batch=groups.get(g);if(!batch)groups.set(g,batch=new Map());
      if(!batch.has(mat))batch.set(mat,[]);batch.get(mat).push(scratch.matrix.clone());
    }
    function b(...args){return part(box,...args)}
    function c(...args){return part(cyl,...args)}
    function sphere(...args){return part(ball,...args)}
    function label(word,x,y,z,w,h,bg='#133541',fg='#def8e6',yaw=Math.PI,parent=scene){
      const tile=document.createElement('canvas');tile.width=512;tile.height=128;
      const ctx=tile.getContext('2d');ctx.fillStyle=bg;ctx.fillRect(0,0,512,128);
      ctx.strokeStyle=fg;ctx.lineWidth=3;ctx.strokeRect(5,5,502,118);
      ctx.fillStyle=fg;ctx.font='bold 52px Microsoft YaHei, sans-serif';ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText(word,256,67,492);
      const tex=new T.CanvasTexture(tile);tex.colorSpace=T.SRGBColorSpace;textures.push(tex);
      const m=new T.MeshBasicMaterial({map:tex,side:T.DoubleSide});materialCache.set('sign'+textures.length,m);
      const mesh=new T.Mesh(box,m);mesh.position.set(x,y,z);mesh.scale.set(w,h,.025);mesh.rotation.y=yaw;parent.add(mesh);return mesh;
    }
    function glowTexture(stops){
      const tile=document.createElement('canvas');tile.width=tile.height=96;
      const ctx=tile.getContext('2d');
      const gradient=ctx.createRadialGradient(48,48,0,48,48,47);
      for(const [offset,color] of stops)gradient.addColorStop(offset,color);
      ctx.fillStyle=gradient;ctx.fillRect(0,0,96,96);
      const tex=new T.CanvasTexture(tile);tex.colorSpace=T.SRGBColorSpace;textures.push(tex);
      const mat=new T.MeshBasicMaterial({map:tex,transparent:true,depthWrite:false,side:T.DoubleSide});
      materialCache.set('glow'+textures.length,mat);return mat;
    }
    // Continuous arch vault with texture coordinates, construction joints and ribs.
    function lining(){
      const pos=[],uv=[],idx=[];
      for(const [j,z] of [0,109].entries())for(let i=0;i<=48;i++){
        const a=Math.PI*i/48;
        pos.push(7.25*Math.cos(a),1.88+5.76*Math.sin(a),z);
        uv.push(i/48,j);
      }
      for(let i=0;i<48;i++)idx.push(i,i+1,i+49,i+1,i+50,i+49);
      const g=new T.BufferGeometry();g.setAttribute('position',new T.Float32BufferAttribute(pos,3));
      g.setAttribute('uv',new T.Float32BufferAttribute(uv,2));g.setIndex(idx);g.computeVertexNormals();geometries.add(g);
      scene.add(new T.Mesh(g,grit(offline?'#726b61':'#909899',[7,38],true)));
    }
    lining();
    b(grit(offline?'#736654':'#414b50',[2,40],offline),0,-.23,25,14.8,.46,170);
    for(const x of [-7.2,7.2]){
      b(grit(offline?'#797367':'#b3babb',[14,1],true),x,.92,54.5,.38,1.9,109);
      b('#808d90',x*.94,.17,54.5,.83,.34,109);
      if(!offline)b('#d0b566',x*.97,1.48,54.5,.08,.13,109);
    }
    for(let z=0;z<=108;z+=offline?4:7.2){
      const portal=z===0;
      for(let i=0;i<20;i++){
        const a=Math.PI*(i+.5)/20,span=.158;
        const rx=7.21,ry=5.74;
        const dx=-rx*Math.sin(a),dy=ry*Math.cos(a);
        b(portal?'#c3c9c4':offline?'#555852':'#7e8786',rx*Math.cos(a),1.88+ry*Math.sin(a),z,
          Math.hypot(dx,dy)*span+.045,portal?.75:.11,portal?1.2:offline?.24:.09,0,0,Math.atan2(dy,dx));
      }
      if(offline||portal)for(const x of [-7.19,7.19])b(portal?'#b5b7aa':'#555953',x,.98,z,.31,2,.34);
    }
    const white=material('#f5e8c9',true),jade=material('#96ead3',true);
    if(!offline){
      for(let z=-55;z<108;z+=6)b('#d8d4b9',0,.018,z,.13,.025,2.6);
      for(const x of [-6.03,6.03])b('#d4d6bb',x,.021,25,.14,.027,167);
    }
    for(let z=2;z<107;z+=offline?9:6){
      for(const x of offline?[5.7]:[-5.6,5.6]){
        b('#444f56',x,5.19,z,.39,.21,1.62);
        b(white,x,5.04,z,.32,.075,1.34);
      }
    }
    c(offline?'#b58e55':'#8e5351',6.73,2.53,54,.40,108,.4,Math.PI/2);
    c('#4d5159',6.73,2.89,54,.24,108,.24,Math.PI/2);
    if(offline){
      c('#bd9659',-5.95,4.98,54,1.15,108,1.15,Math.PI/2);
      for(let z=0;z<108;z+=2.7)c('#605d54',-5.95,4.98,z,1.18,.085,1.18,Math.PI/2);
      for(let i=0;i<280;i++){
        const x=(random()-.5)*13,z=random()*108;
        sphere('#908577',x,.045,z,.10+random()*.23,.08+random()*.09,.13+random()*.2,0,random()*4);
      }
      for(let i=0;i<46;i++)sphere(i%3?'#817d71':'#a19882',(i%9-4)*1.58,Math.floor(i/9)*1.53+.43,108+random()*2,2.6,2.44,2.74,0,random()*3);
    }
    // Open approach at the foot of a forested hillside.
    b(grit('#848e68',[15,15],true),0,-.64,-61,270,1,145);
    for(const side of [-1,1])for(let i=0;i<32;i++){
      const x=side*(25+random()*80),z=-76+random()*165;
      sphere('#6b8065',x,-1,z,13+random()*15,4+random()*6,17+random()*16);
      for(let j=0;j<3;j++){
        const tx=x+side*random()*8,tz=z+random()*8;
        c('#736755',tx,2.1,tz,.39,4.2,.4);part(cone,i%2?'#477164':'#527566',tx,5.25,tz,3.2,7,3);
      }
    }
    for(let i=0;i<30;i++)if(Math.abs(i-14.5)>3.7)sphere('#667c69',(i-14.5)*3.6,4+Math.sin(i*.7)*2.5,12+Math.abs(i-14)*.62,12,8+6*Math.sin(i*.5)**2,20);
    // Keep the portal face open; hills above the crown sit behind it.
    b('#99a39a',0,8.4,.68,17.6,1.15,2.4);
    label(offline?'施工便道  ·  巡检入口':'吉坑隧道   A 道',0,8.49,-.55,5.7,.77);
    const shedX=8.8;
    b('#5f7781',shedX,1.35,-7,3.5,2.7,4.9);b('#a3b1ad',shedX,2.8,-7,3.8,.26,5.25);
    b('#b7d7cf',shedX,1.64,-9.48,1.84,1.04,.06);
    for(const z of [-6.2,-7.6])b('#c0d7cb',shedX-1.79,1.55,z,.06,.81,.99);
    const duty=label('洞口值守',shedX-1.84,2.28,-7,1.96,.38,'#285550','#e2f9d6',-Math.PI/2);
    for(let z=-53;z<0;z+=4)for(const x of [-7.9,7.9])b('#747e7f',x,.65,z,.15,1.22,.15);
    for(const x of [-7.9,7.9])b('#a6abaa',x,1.1,-28,.16,.22,54);
    // Sloping rock shoulders connect the portal cap to the bank above ground.
    for(const side of [-1,1])for(let j=0;j<8;j++){
      sphere('#767e69',side*(15.7+j*1.4),2.7+j*.43,3.7+j*1.33,16,11+j*.62,17,0,j*.16);
    }
    for(let j=0;j<9;j++)sphere('#757e6e',(j-4)*3.6,11.6+Math.abs(j-4)*.22,8.3,9,6.2,16);
    for(const x of [-7.64,7.64])b('#a8ac9f',x,3.92,.48,.60,7.88,1.23);
    const cabinetX=-4.4,cabinetZ=-8;
    b('#53646c',cabinetX,1.04,cabinetZ-.97,2.47,2.08,.16);
    for(const x of [-1.23,1.23])b('#7d9191',cabinetX+x,1.08,cabinetZ,.14,2.16,2.05);
    b('#9eb2b2',cabinetX,2.20,cabinetZ,2.69,.2,2.18);b('#384f58',cabinetX,.12,cabinetZ,2.48,.24,2.1);
    label(offline?'采集终端':'巡检机器人',cabinetX,1.91,cabinetZ-1.09,1.94,.41);
    const shutter=new T.Group();scene.add(shutter);shutter.position.set(cabinetX,0,cabinetZ+1.04);
    for(let i=0;i<11;i++)b(i%2?'#7a9198':'#8fa2a6',0,.22+i*.155,0,2.28,.155,.11,0,0,0,shutter);
    const dockLamp=sphere(jade,cabinetX+.94,2.02,cabinetZ+1.114,.13,.13,.13,0,0,0,scene);
    label(offline?'机器人终端':'巡检机柜',cabinetX,2.12,cabinetZ+1.117,1.45,.26,'#194050','#e1f5d7',0);
    const robot=new T.Group();scene.add(robot);
    const shadow=new T.Mesh(new T.PlaneGeometry(1.67,1.59),glowTexture([[0,'rgba(22,25,25,.68)'],[.5,'rgba(25,29,30,.42)'],[1,'rgba(25,28,30,0)']]));
    geometries.add(shadow.geometry);shadow.rotation.x=-Math.PI/2;scene.add(shadow);
    const tireGroups=[];
    for(const x of [-.52,.52]){
      const wheel=new T.Group();tireGroups.push(wheel);robot.add(wheel);wheel.position.set(x,.41,0);
      c('#232d32',0,0,0,.82,.24,.82,0,0,Math.PI/2,wheel);
      c('#889da6',Math.sign(x)*.13,0,0,.53,.065,.53,0,0,Math.PI/2,wheel);
      for(let k=0;k<12;k++){
        const a=k*Math.PI/6;b('#44505a',0,.4*Math.sin(a),.4*Math.cos(a),.27,.084,.135,-a,0,0,wheel);
      }
      c('#318fa5',Math.sign(x)*.179,0,0,.24,.07,.24,0,0,Math.PI/2,wheel);
    }
    b('#253b46',0,.48,0,.86,.52,1.02,0,0,0,robot);b('#cf9b48',0,.76,0,.94,.18,.98,0,0,0,robot);
    b('#40555d',0,.94,-.03,.66,.25,.60,0,0,0,robot);
    b('#233640',0,.61,-.535,.65,.29,.08,0,0,0,robot);
    for(const x of [-.3,.3]){
      b(material('#f77851',true),x,.74,-.506,.13,.055,.028,0,0,0,robot);
      b('#302f30',x,.75,.47,.18,.18,.10,0,0,0,robot);
    }
    for(let j=0;j<6;j++)b('#5b7180',-.21+j*.084,.57,-.584,.038,.12,.02,0,0,0,robot);
    const lensBeam=new T.Mesh(new T.PlaneGeometry(3.2,5.4),glowTexture([[0,'rgba(223,252,230,.64)'],[.58,'rgba(217,241,222,.18)'],[1,'rgba(210,230,220,0)']]));
    geometries.add(lensBeam.geometry);lensBeam.rotation.x=-Math.PI/2;lensBeam.position.set(0,.065,2.64);robot.add(lensBeam);
    c('#25383d',0,1.15,-.18,.36,.29,.36,0,0,0,robot);c(jade,0,1.18,-.18,.37,.06,.37,0,0,0,robot);
    for(const x of [-.24,.24]){
      c('#273c45',x,.87,.47,.22,.17,.22,Math.PI/2,0,0,robot);
      sphere(white,x,.86,.58,.13,.13,.07,0,0,0,robot);
    }
    const signalMeshes=[];
    function signal(z,overhead){
      const group=new T.Group();scene.add(group);group.position.set(0,0,z);
      b('#647781',-6.26,2.65,z,.23,5.3,.23);b('#647781',6.26,2.65,z,.23,5.3,.23);b('#78888d',0,5.34,z,12.75,.24,.23);
      label(overhead?'事故洞入口':'上游交通控制',0,5.73,z,3.48,.54);
      for(const x of [-3,3]){
        b('#24353c',x,4.89,z,1.25,.91,.32);
        const go=b(jade,x,4.88,-.19,.41,.41,.07,0,0,Math.PI/4,group);
        const stop=new T.Group();group.add(stop);stop.position.set(x,4.88,-.2);
        for(const a of [-.79,.79])b(material('#ff534f',true),0,0,0,.16,.83,.08,0,0,a,stop);
        signalMeshes.push({go,stop,threshold:overhead?.10:.255});
      }
    }
    if(!offline){signal(-3,true);signal(-42,false)}

    // Specific observation sites and their original evidence locations.
    const thermalZ=offline?45:36, gasZ=62, slopeZ=78, doorZ=43, fireZ=87;
    b('#67848c',5.9,1.38,thermalZ,1.28,2.45,2.4);
    for(let j=0;j<2;j++){
      b('#91a3a3',5.20,1.40,thermalZ-.59+j*1.17,.10,2.23,1.02);
      b('#314d58',5.13,1.84,thermalZ-.59+j*1.17,.07,.48,.60);
    }
    const heat=new T.Group();scene.add(heat);heat.position.set(5.09,1.48,thermalZ);
    const heatMat=glowTexture([[0,'rgba(255,251,189,1)'],[.18,'rgba(255,215,91,1)'],[.38,'rgba(255,123,49,.94)'],[.55,'rgba(228,65,80,.85)'],[.76,'rgba(153,58,142,.78)'],[1,'rgba(82,49,141,0)']]);
    const thermalPlane=new T.PlaneGeometry(1.57,1.25);geometries.add(thermalPlane);
    for(let j=0;j<3;j++){
      const tile=new T.Mesh(thermalPlane,heatMat);tile.rotation.y=-Math.PI/2;
      tile.position.set(-j*.009,.26-j*.23,.26-j*.31);tile.scale.setScalar(1-j*.14);heat.add(tile);
    }
    const hotspotLabel=label('43.8 ℃',4.97,2.26,thermalZ,1.04,.29,'#552d44','#ffe89e',-Math.PI/2);
    const probe=new T.Group();scene.add(probe);probe.position.set(-4.37,0,gasZ);
    c('#738485',0,.87,0,.12,1.74,.12,0,0,0,probe);
    b('#d9af61',0,1.71,0,.43,.48,.23,0,0,0,probe);
    b(material('#84d4cd',true),0,1.77,-.124,.3,.16,.013,0,0,0,probe);
    const gasLabel=label('O₂ 18.6%    CO 32 ppm',-4.37,2.55,gasZ,2.06,.42,'#173a43','#98ebc9');
    probe.visible=offline;
    if(offline){
      label('环境采样点',-4.38,2.15,gasZ,.95,.3);
      for(let i=0;i<165;i++){
        const z=slopeZ+(random()-.5)*8.4,x=(random()-.5)*4.6;
        const profile=Math.max(0,1-Math.abs(z-slopeZ)/4.2);
        const h=.13+profile*(.35+.62*random());
        sphere(i%2?'#938374':'#afa18b',x,h*.39,z,.39+.65*random(),h,.4+random()*.67,0,random()*3);
      }
    }
    const cloud=new T.Group();scene.add(cloud);
    const count=64*65;
    const dots=new T.InstancedMesh(ball,material('#70ebd4',true),count);
    let n=0;
    for(let row=0;row<64;row++)for(let col=0;col<65;col++){
      const a=(col+.18*Math.sin(row*.7))*Math.PI/64;
      scratch.position.set(6.90*Math.cos(a),1.84+5.52*Math.sin(a),27+row*.46);
      scratch.scale.setScalar(.105);scratch.rotation.set(0,0,0);scratch.updateMatrix();dots.setMatrixAt(n++,scratch.matrix);
    }
    cloud.add(dots);instances.push(dots);
    const ring=new T.Group();scene.add(ring);
    for(let j=0;j<46;j++){
      const a=j*Math.PI/45;
      sphere(material('#aaffed',true),6.85*Math.cos(a),1.84+5.42*Math.sin(a),0,.115,.115,.115,0,0,0,ring);
    }
    const scanCam=label('3D 雷达 / 断面配准',-.5,5.95,37,2.98,.48);
    const guide=new T.Group();scene.add(guide);
    const steps=[];
    for(let j=0;j<22;j++){
      const g=new T.Group();g.position.set(6.13,.40,doorZ+j*1.61);guide.add(g);steps.push(g);
      for(const s of [-1,1])b(jade,s*.12,0,0,.12,.08,.46,0,s*.66,0,g);
    }
    b('#416567',6.91,1.65,doorZ,.35,3.3,2.4);
    b('#658a89',6.62,1.42,doorZ,.22,2.79,1.92);b('#d6cba9',6.47,1.4,doorZ+.44,.14,.12,.35);
    const doorLight=label('←　疏散通道',6.60,3.14,doorZ,2.33,.57,'#247858','#f4fbdf',-Math.PI/2);
    const hornZ=54;
    b('#4e626c',-6.83,2.98,hornZ,.62,.21,.24);
    c('#697d80',-6.4,2.94,hornZ,.59,.48,.59,0,0,Math.PI/2);
    const hornWaves=new T.Group();scene.add(hornWaves);hornWaves.position.set(-6.10,2.94,hornZ);
    const ringGeometry=new T.RingGeometry(.45,.49,40);geometries.add(ringGeometry);
    for(let j=0;j<3;j++){const v=new T.Mesh(ringGeometry,jade);v.rotation.y=Math.PI/2;hornWaves.add(v)}
    const valveZ=68;
    const valveLamp=sphere(jade,-6.44,1.2,valveZ,.13,.13,.13,0,0,0,scene);
    if(!offline){
      b('#a44f43',-6.79,1.48,valveZ,.49,2.16,1.64);
      b('#73423d',-6.51,1.46,valveZ,.07,1.86,1.35);
      label('消防分区阀',-6.45,1.70,valveZ,1.09,.37,'#954b3c','#fff4d2',Math.PI/2);
      c('#a45248',-.35,7.23,valveZ,.22,18,.22,Math.PI/2);
      for(let j=0;j<7;j++){
        const z=valveZ-6+j*2;
        c('#b46958',-.35,6.98,z,.19,.5,.19);
        c('#c4a36a',-.35,6.69,z,.29,.10,.29);
        sphere('#be6454',-.35,6.59,z,.095,.18,.095);
        c('#ac966d',-.35,6.48,z,.24,.045,.24);
      }
    }
    const fire=new T.Group(), smoke=new T.Group();scene.add(fire,smoke);
    const smokePuffs=[];
    if(!offline){
      function vehicle(x,z,isBus){
        const len=isBus?7.2:9.6;
        b('#35444c',x,.78,z,2.35,.49,len);
        b(isBus?'#98ada9':'#a06348',x,1.98,z+(isBus?0:.69),2.44,2.28,isBus?7.2:7.75);
        if(!isBus){
          b('#ac9b7d',x,1.73,z-3.87,2.33,1.82,1.73);
          b('#314c58',x,2.05,z-4.75,2.10,.73,.07);
          b('#192d37',x,1.38,z-4.78,1.04,.35,.09);
          for(const side of [-1,1]){
            b(white,x+side*.85,1.32,z-4.78,.43,.19,.09);
            b('#273c47',x+side*1.29,2.03,z-4.1,.24,.45,.22);
          }
          for(let j=0;j<14;j++)for(const side of [-1,1])b('#90503f',x+side*1.24,2.03,z-2.71+j*.54,.08,2.03,.11);
        }else{
          b('#314e59',x,2.30,z-3.63,2.12,.96,.09);
          for(let j=0;j<6;j++)for(const side of [-1,1])b('#38545d',x+side*1.23,2.35,z-2.71+j*1.10,.06,.80,.86);
        }
        for(const axle of [-len*.34,len*.29,len*.39])for(const side of [-1,1])c('#2c3137',x+side*1.14,.61,z+axle,1.16,.28,1.16,0,0,Math.PI/2);
      }
      vehicle(2.4,fireZ,false);vehicle(-2.75,72.7,true);
      for(let i=0;i<13;i++)part(cone,material(i%2?'#ffd96d':'#fd7233',true),1.31+random()*1.70,3.62+random()*.61,fireZ-2.88+random()*1.98,.40+random()*.60,1.55+random()*.93,.68,0,0,0,fire);
      const puffMat=glowTexture([[0,'rgba(47,48,50,.87)'],[.37,'rgba(57,58,60,.78)'],[.76,'rgba(71,73,73,.38)'],[1,'rgba(75,78,78,0)']]);
      const puffGeo=new T.PlaneGeometry(1,1);geometries.add(puffGeo);
      for(let i=0;i<22;i++){
        const p=new T.Mesh(puffGeo,puffMat);const size=2.42+i*.17;
        p.position.set(2.53+Math.cos(i)*.57,4.6+Math.min(1.29,i*.21),fireZ-3.4-i*.47);
        p.scale.set(size,size,1);smoke.add(p);smokePuffs.push(p);
      }
    }
    // Batch static surfaces once; the objects above are animated independently.
    for(const [geometry,byMaterial] of groups)for(const [mat,matrices] of byMaterial){
      const batch=new T.InstancedMesh(geometry,mat,matrices.length);
      matrices.forEach((matrix,i)=>batch.setMatrixAt(i,matrix));scene.add(batch);instances.push(batch);
    }
    groups.clear();
    const daylight=new T.Color(0x8ea4a4), underground=new T.Color(offline?0x3e3e39:0x535f64);
    const irColor=new T.Color(0xb2c2b6);
    const bundles=new T.Group();scene.add(bundles);
    for(let i=0;i<8;i++)sphere(jade,0,0,0,.13,.13,.13,0,0,0,bundles);
    const gatewayZ=78;
    if(!offline){
      b('#6f8894',5.86,3.13,gatewayZ,.64,.95,.61);
      b('#324852',5.51,3.16,gatewayZ,.08,.62,.43);
      for(const off of [-.19,.19])c('#647980',5.86,3.94,gatewayZ+off,.055,.74,.055);
      label('洞内无线接入',5.52,3.84,gatewayZ,1.52,.33,'#21404a','#b6ece4',-Math.PI/2);
    }
    function waypoints(keys,t){
      let i=1;
      while(i<keys.length-1&&t>keys[i][0])i++;
      const a=keys[i-1],b=keys[i],span=b[0]-a[0],u=clamp((t-a[0])/span);
      const prev=keys[Math.max(0,i-2)],next=keys[Math.min(keys.length-1,i+1)];
      // Time-weighted cubic position makes velocity continuous at each waypoint.
      return a.slice(1).map((v,k)=>{
        const j=k+1,ma=(b[j]-prev[j])/(b[0]-prev[0])*span,mb=(next[j]-a[j])/(next[0]-a[0])*span;
        return (2*u*u*u-3*u*u+1)*v+(u*u*u-2*u*u+u)*ma+(-2*u*u*u+3*u*u)*b[j]+(u*u*u-u*u)*mb;
      });
    }
    const offlineRobot=[[0,-1.3,-6],[.09,-1.2,5],[.20,-.4,18],[.31,.15,31],[.41,2.25,44],[.46,2.12,46],[.54,-1.9,59],[.60,-2.18,63],[.69,-.34,75],[.72,0,78],[.75,.21,82],[.79,.35,84],[.85,1.7,60],[.918,1.8,16],[.949,.62,-1.5],[.974,.4,-4.8],[1,.4,-6]];
    const onlineRobot=[[0,-4.4,-8],[.14,-4.4,-8],[.22,-4.39,-5.5],[.31,-3.85,.7],[.42,-2.11,17],[.58,-1.5,41],[.69,.24,56],[.80,.14,70],[.91,.1,77],[1,.22,77.7]];
    const offFeedback=[
      [0,.4,2.2,-16,-1,1,-6],[.12,-2.4,1.8,-4,4,1.5,-7],[.21,.2,2.1,17,.2,1.6,27],
      [.34,-.04,1.75,58,-4.35,1.55,62],[.44,-.22,1.8,53,3,1.65,48],[.55,1.35,1.72,48.9,5.25,1.46,45],
      [.66,-.3,2.2,64,.6,1.2,74],[.75,-2.25,1.72,74.3,.1,.55,78],[.84,1.5,2.6,49,.5,1.1,32],
      [.93,1.8,2.05,-2.46,6.9,1.55,-7],[1,2.30,2.12,-3.8,8,1.5,-7]];
    const fireFeedback=[
      [0,-2.4,2,-17,0,4.4,-3],[.10,-.7,2.6,-12,0,4.5,-3],[.16,2.9,4,-20,0,3.8,-27],
      [.26,2,3.8,-52,0,4.5,-42],[.33,-.5,4.6,-24,0,3.1,-5],[.38,-1.5,2.5,11,4,1.3,25],
      [.43,3.5,1.74,63.5,6.13,.45,60],[.5,2.2,1.86,53,6.06,.62,47],[.58,1.95,2.01,47.1,6.65,2.2,43],
      [.66,.35,2.3,48,-3.5,2.4,52],[.74,-2.6,2,51,-6.5,2.95,54],[.83,-1.2,2.4,59,-2.3,3.6,66],
      [.90,-4.87,2.28,64.6,-6.6,1.6,68],[.95,-4.9,2.19,65.5,-6.3,2.15,68],[1,-4.8,2.26,65.9,-1.2,6.3,68]];
    const offlineScenes=[
      [0,'机器人离开洞口','两轮巡检平台开始采集，记录保存在机器人本机。','可见光记录'],
      [.095,'暗光区 · 红外补光','进入暗段后照度下降，红外通道切入并保留原始采集时刻。','近红外成像'],
      [.215,'三维激光雷达建图','扫描面沿拱顶和边墙推进，多帧回波配准成断面点云。','激光点云配准'],
      [.365,'配电箱局部温升','热像投影落在侧壁箱体表面，记录热点与相邻面温差。','箱体 43.8℃ / 邻域 27.2℃'],
      [.515,'风管附近气体采样','气体探头记录该点氧气偏低和一氧化碳读数，复测任务随批次提交。','O₂ 18.6% / CO 32 ppm'],
      [.655,'碎石坡 · 两轮越障','轮组接触坡面后车体抬升、越过坡脊、恢复水平姿态。','坡面姿态记录'],
      [.785,'原路返航','传感器记录与机器人位姿一并封装，等待到达洞口。','端侧批次封装'],
      [.95,'洞口恢复联网','机器人回到覆盖区，开始补传带采集时间和里程的离线证据。','批次上传中'],
      [.991,'中台签收采集批次','图像、点云、热像及环境读数已到达演练中台，进入感知分析。','批次签收']
    ];
    const onlineScenes=[
      [0,'入口机器人机柜值守','轮式平台在机柜内充电，例行巡检计划处于待命。','设备自检在线'],
      [.082,'告警触发巡检预案','演练中台接收异常线索，调度入口机柜释放机器人。','开舱指令回读'],
      [.17,'机器人出舱','舱门升起，机器人沿预案路径驶向事故洞。','机柜离位回执'],
      [.31,'在线巡检 · 连续定位','洞内通信可用，沿程图像及位姿同步传到中台。','位置与画面同步'],
      [.62,'可见度下降','机器人记录烟区边缘，保留滞留车辆最后可见位置。','烟区观测'],
      [.80,'半挂车火情定位','机器人在火点外侧停靠，采集货车上部明火和烟羽证据。','火情帧已上传'],
      [.94,'中台实时接收','火点、客车最后可见位置及巡检轨迹转交感知智能体。','双源证据已到达']
    ];
    const feedbackOffline=[
      [0,'洞口证据交接','回到同一处施工洞口，核验补传批次与原始记录。','等待洞口签收'],
      [.12,'洞口签收','洞口终端回传批次签收；镜头沿历史轨迹前往采样位置。','签收已登记'],
      [.34,'气体与通风复核点','环境复核工单已签收，现场气体和风管状态等待人员复测。','环境安全员已接单'],
      [.55,'配电箱温升复核点','机电班已接单，保留待复拍区域和历史热像。','机电检修班已接单'],
      [.75,'碎石坡复核点','班组收到通道核查工单，复核坡面与通行条件。','工区班组已接单'],
      [.93,'洞口汇集回执','洞口联络岗完成签收登记，现场复核结论仍待提交。','任务回执已归档']
    ];
    const feedbackFire=[
      [0,'反馈核验 · 沿线回读','镜头先复核事故洞入口，再追踪上游交通控制点。','入口回读待收'],
      [.10,'洞口红叉已回读','演练运营值班授权后，入口门架禁入信号完成回读。','事故洞入口已禁入'],
      [.255,'上游交通管制','上游控制节点收到授权，独立信号回读已变红。','上游交通值班签收'],
      [.43,'分区引导灯带','接收侧及通道已现场核验，指定分区的灯带朝横通道依次点亮。','灯带回读'],
      [.58,'疏散门灯高亮','横通道门上方标志点亮，现场回执登记通道可用。','通道门灯已亮'],
      [.74,'分区广播启动','声波环显示对应广播终端启动，播报范围限于已核验区段。','广播回读'],
      [.90,'消防设施状态核验','读取分区阀及喷头组状态，处置权限归独立消防系统与现场指挥。','阀位已核验 · 喷头待命']
    ];
    function render(mode,progress){
      const t=clamp(Number(progress)||0), feedback=mode==='feedback';
      const [rx,rz]=waypoints(offline?offlineRobot:onlineRobot,feedback?1:t);
      const rt=feedback?1:t;
      const reverse=offline?ramp(rt,.767,.808):0;
      const rockHeight=offline?.83*Math.max(0,1-Math.abs(rz-slopeZ)/4.4):0;
      robot.position.set(rx,.026+rockHeight,rz);
      shadow.position.set(rx,.044+rockHeight,rz);
      robot.rotation.set(offline&&Math.abs(rz-slopeZ)<4.4?Math.sign(rz-slopeZ)*.17*(1-reverse*2):0,Math.PI*reverse,0);
      for(const wheel of tireGroups)wheel.rotation.x=(offline&&reverse>.5?154-rz:rz)*2.5;
      shutter.scale.y=offline?.13:Math.max(.11,1-ramp(rt,.075,.195)*.90);
      shutter.position.y=(1-shutter.scale.y)*1.99;
      dockLamp.material=material(!offline&&rt>.08&&rt<.22?'#f6b955':'#7de8c5',true);
      const ir=offline&&!feedback?ramp(t,.095,.131)*(1-ramp(t,.22,.255)):0;
      const liveHeat=offline&&(feedback?t>=.46&&t<.68:t>.354&&t<.5);
      heat.visible=hotspotLabel.visible=liveHeat;
      gasLabel.visible=offline&&(feedback?t>=.3&&t<.42:t>=.517&&t<.635);
      duty.visible=offline;
      cloud.visible=offline&&!feedback&&t>=.212&&t<.36;
      dots.count=cloud.visible?Math.max(1,Math.floor(count*clamp((t-.211)/.135))):0;
      ring.visible=scanCam.visible=cloud.visible;
      ring.position.z=27+29*clamp((t-.211)/.135);
      const alarm=!offline&&(feedback||t>=.54);
      fire.visible=smoke.visible=alarm;
      lensBeam.visible=!feedback&&((offline&&t>.09&&t<.25)||(!offline&&t>.28));
      fire.scale.y=1+Math.sin(t*480)*.055;smoke.position.z=-Math.sin(t*100)*.18;
      for(const s of signalMeshes){
        const closed=feedback&&t>=s.threshold;
        s.go.visible=!closed;s.stop.visible=closed;
      }
      guide.visible=!offline&&feedback&&t>=.43;
      steps.forEach((light,i)=>{light.visible=t>.53||i>=(1-ramp(t,.43,.50))*9});
      doorLight.visible=!offline&&feedback&&t>=.58;
      hornWaves.visible=!offline&&feedback&&t>=.74;
      hornWaves.children.forEach((v,i)=>{const f=(t*26+i/3)%1;v.position.x=f*1.62;v.scale.setScalar(.25+f*.96)});
      valveLamp.visible=!offline&&feedback&&t>=.90;
      bundles.visible=!feedback&&(offline?t>=.95:t>=.845);
      for(const [i,dot] of bundles.children.entries()){
        const f=(t*28+i/8)%1;
        dot.position.set(lerp(rx,offline?8.87:5.5,f),lerp(1.3,offline?2.78:3.24,f)+Math.sin(f*Math.PI)*.75,lerp(rz,offline?-7:gatewayZ,f));
      }
      let position,aim;
      if(feedback){
        const values=waypoints(offline?offFeedback:fireFeedback,t);
        position=values.slice(0,3);aim=values.slice(3);
      }else{
        const reverseAngle=Math.PI*reverse;
        const outStart=offline?0:(1-ramp(t,.16,.319));
        const heading=Math.cos(reverseAngle);
        const towardStart=lerp(-1,1,outStart);
        position=[
          rx+2.36+1.94*reverse+.9*outStart,
          1.92+rockHeight*.8+outStart*.43,
          rz+heading*towardStart*(3.25+outStart*.78)
        ];
        aim=[rx-.22,1+rockHeight,rz+heading*(.65-.6*outStart)];
        function look(x,y,z,weight){aim=[lerp(aim[0],x,weight),lerp(aim[1],y,weight),lerp(aim[2],z,weight)]}
        if(offline){
          look(0,2.9,rz+4,.50*ramp(t,.211,.246)*(1-ramp(t,.325,.357)));
          const heatFocus=ramp(t,.35,.399)*(1-ramp(t,.455,.492));
          position[0]=lerp(position[0],.21,heatFocus);position[2]=lerp(position[2],thermalZ-2.7,heatFocus);
          look(4.47,1.3,thermalZ,heatFocus);
          look(-4.37,1.35,gasZ,.8*ramp(t,.502,.539)*(1-ramp(t,.598,.638)));
          look(5.1,1.45,-6.5,.61*ramp(t,.951,.982));
        }else{
          look(-2.4,1.89,68,.54*ramp(t,.62,.683)*(1-ramp(t,.734,.78)));
          const inspect=ramp(t,.763,.896);position[0]=lerp(position[0],-.68,inspect);
          position[1]=lerp(position[1],2.75,inspect);look(2.24,2.95,fireZ,.84*inspect);
        }
      }
      const indoors=ramp(position[2],-2.8,3.8);
      scene.background.copy(daylight).lerp(underground,indoors).lerp(irColor,ir*.42);
      scene.fog.color.copy(scene.background);scene.fog.density=.012+indoors*.005+(!offline&&alarm?.004:0);
      hemi.intensity=lerp(1.54,offline?1.17:1.56,indoors)+ir*.65;sun.intensity=lerp(2.13,offline?.62:.89,indoors);
      canvas.style.filter=ir>.01?'saturate('+ (1-.95*ir).toFixed(2)+') contrast(1.11)':'';
      const width=Math.max(1,Math.round(canvas.clientWidth)),height=Math.max(1,Math.round(canvas.clientHeight));
      if(canvas.width!==Math.floor(width*renderer.getPixelRatio())||canvas.height!==Math.floor(height*renderer.getPixelRatio()))renderer.setSize(width,height,false);
      camera.aspect=width/height;camera.fov=width/height<.95?77:57;camera.updateProjectionMatrix();
      camera.position.set(...position);camera.lookAt(...aim);
      if(alarm)smokePuffs.forEach(p=>p.quaternion.copy(camera.quaternion));
      renderer.render(scene,camera);
      const records=feedback?(offline?feedbackOffline:feedbackFire):(offline?offlineScenes:onlineScenes);
      const [,title,detail,reading]=records.findLast(record=>record[0]<=t);
      const dist=Math.max(0,Math.round((feedback?aim[2]:rz)/(offline?84:87)*(offline?1460:1800)));
      const mileage='K'+Math.floor(dist/1000)+'+'+String(dist%1000).padStart(3,'0');
      const network=offline?(feedback?'中台回看 · 待现场复核':t>=.991?'洞口批次已签收':t>=.95?'洞口联网 · 补传中':t<.05?'洞口出发 · 端侧记录':'洞内离线 · 端侧记录'):'现场联网 · 实时回传';
      return {title,detail,telemetry:[mileage,reading,offline&&!feedback&&rt>=.67&&rt<.78?'双轮越障':feedback?'核验回读':'两轮平台'],network};
    }
    return {render,destroy(){
      canvas.style.filter='';instances.forEach(m=>m.dispose());geometries.forEach(g=>g.dispose());
      materialCache.forEach(m=>m.dispose());textures.forEach(t=>t.dispose());renderer.dispose();renderer.forceContextLoss();scene.clear();
    }};
  };
})();
