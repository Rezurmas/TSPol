/* TSPol: grafika WebGL2.
   - TSGL.bg    : tło całego okna (zorza z zawijanego szumu fbm w kolorach motywu, światło za kursorem, fale od zdarzeń,
                  ziarno, które przy okazji usuwa pasmowanie ciemnych gradientów)
   - TSGL.stage : scena z falą na osi czasu (słupki jako instancje z poświatą liczoną w shaderze, sprężyny, iskry, promień znacznika);
                  napisy i linijka idą na nakładkę 2D (#ov). Bez WebGL2 scena rysuje się prościej na samej nakładce.
   - jedna pętla requestAnimationFrame dla wszystkiego, w trybie „Pełny” bez ograniczania klatek (tyle, ile odświeża ekran). */
(function(){
'use strict';
const TSGL={mode:'full'};
const hooks=[];
const clamp=(v,a=0,b=1)=>Math.min(b,Math.max(a,v));
const T0=performance.now();
const secs=now=>(now-T0)/1000;
const C=a=>[a[0]/255,a[1]/255,a[2]/255];
const hexRGB=h=>{const m=/^#?(..)(..)(..)$/.exec(String(h).trim());return m?[1,2,3].map(i=>parseInt(m[i],16)):[255,255,255]};
const pad=(n,l=2)=>String(Math.floor(n)).padStart(l,'0');
const tc=s=>{s=Math.max(0,s);return `${pad(s/3600)}:${pad(s%3600/60)}:${pad(s%60)}:${pad((s%1)*25)}`};
const mmss=s=>`${pad(s/60)}:${pad(s%60)}`;

/* kompilacja bez czekania: pytanie o COMPILE_STATUS/LINK_STATUS zaraz po kompilacji zatrzymywało skrypt (~100 ms przy starcie,
   akurat w trakcie animacji wejścia). Z KHR_parallel_shader_compile sterownik kompiluje w tle, a ready() sprawdza w pętli klatek,
   czy już można rysować; do tego czasu scena pomija rysowanie WebGL. */
function compile(gl,vs,fs){
  const ext=gl.getExtension('KHR_parallel_shader_compile');
  const sh=(t,src)=>{const s=gl.createShader(t);gl.shaderSource(s,src);gl.compileShader(s);return s};
  const v=sh(gl.VERTEX_SHADER,vs), f=sh(gl.FRAGMENT_SHADER,fs), p=gl.createProgram();
  gl.attachShader(p,v); gl.attachShader(p,f); gl.linkProgram(p);
  const prog={p,u:null,ok:null};
  prog.ready=()=>{
    if(prog.ok!==null) return prog.ok;
    if(ext&&!gl.getProgramParameter(p,ext.COMPLETION_STATUS_KHR)) return false;
    if(!gl.getProgramParameter(p,gl.LINK_STATUS)){ console.error(gl.getShaderInfoLog(v)||'',gl.getShaderInfoLog(f)||'',gl.getProgramInfoLog(p)||''); prog.ok=false; return false }
    const u={}; const n=gl.getProgramParameter(p,gl.ACTIVE_UNIFORMS);
    for(let i=0;i<n;i++){const info=gl.getActiveUniform(p,i);const name=info.name.replace(/\[0\]$/,'');u[name]=gl.getUniformLocation(p,info.name)}
    prog.u=u; prog.ok=true; return true;
  };
  return prog;
}
const FULL_VS=`#version 300 es
void main(){vec2 p=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));gl_Position=vec4(p*2.-1.,0.,1.);}`;

/* ═════════════════════════ tło ═════════════════════════ */
const BG_FS=`#version 300 es
precision highp float;
out vec4 o;
uniform vec2 uRes; uniform float uT, uBusy, uEnergy, uScroll, uGrain;
uniform vec3 uBg, uBg2, uA, uA2;
uniform vec2 uM;
uniform vec4 uP[8]; uniform vec3 uPC[8];
float h21(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);vec2 u=f*f*(3.-2.*f);
  return mix(mix(h21(i),h21(i+vec2(1,0)),u.x),mix(h21(i+vec2(0,1)),h21(i+vec2(1,1)),u.x),u.y);}
float fbm(vec2 p){float s=0.,a=.5;mat2 m=mat2(1.6,1.2,-1.2,1.6);for(int i=0;i<5;i++){s+=a*noise(p);p=m*p;a*=.5;}return s;}
void main(){
  vec2 fc=gl_FragCoord.xy; vec2 uv=fc/uRes; uv.y=1.-uv.y;
  float asp=uRes.x/uRes.y; vec2 p=vec2(uv.x*asp,uv.y+uScroll*.00035);
  float t=uT*(.028+.02*uBusy);
  vec2 q=vec2(fbm(p*1.25+vec2(0.,t)),fbm(p*1.25+vec2(5.2,1.3)-t));
  vec2 r=vec2(fbm(p*1.5+3.2*q+vec2(1.7,9.2)+t*1.2),fbm(p*1.5+3.2*q+vec2(8.3,2.8)-t*.9));
  float f=fbm(p*1.1+2.6*r);
  vec3 col=mix(uBg,uBg2,smoothstep(.0,1.1,uv.y));
  float top=smoothstep(1.05,-.05,uv.y);
  float a1=smoothstep(.42,.98,f)*top*top;
  float a2=smoothstep(.5,1.05,r.y)*smoothstep(.15,1.,uv.y)*smoothstep(.1,.9,uv.x);
  col+=uA*a1*(.21+.09*uBusy)*uEnergy;
  col+=uA2*a2*(.095+.035*uBusy)*uEnergy;
  /* smuga światła z góry, jak reflektor nad sceną */
  float beam=exp(-pow((uv.x-.5)*asp*1.25,2.))*smoothstep(.75,0.,uv.y);
  col+=mix(uA,uA2,.35)*beam*.045*uEnergy;
  /* światło za kursorem */
  vec2 m=uM/uRes; float d=length((uv-m)*vec2(asp,1.));
  col+=uA*.06*exp(-d*d*7.)*uEnergy;
  /* fale od zdarzeń (dodanie pliku, koniec zadania, motyw) */
  for(int i=0;i<8;i++){vec4 P=uP[i]; if(P.w<=0.) continue; float age=uT-P.z; if(age<0.||age>2.6) continue;
    vec2 c=P.xy/uRes; float dd=length((uv-c)*vec2(asp,1.)); float rad=age*.75; float w=.035+age*.07; float k=1.-age/2.6;
    col+=uPC[i]*exp(-pow((dd-rad)/w,2.))*k*k*.22*P.w;
    col+=uPC[i]*exp(-dd*dd*22.)*max(0.,1.-age*1.6)*.18*P.w;}
  col*=mix(1.,.78,smoothstep(.45,1.35,length((uv-vec2(.5,.3))*vec2(asp*.75,1.))));
  float g=h21(fc+fract(uT*13.)*91.7);
  col+=(g-.5)*(2./255.)+(g-.5)*.022*uGrain;
  o=vec4(col,1.);
}`;

const bg=(()=>{
  const cv=document.getElementById('bg');
  let gl=null, P=null, W=0, H=0, dirty=true, lost=false;
  const mouse=[innerWidth/2,innerHeight*.25], ms=[innerWidth/2,innerHeight*.25];
  let pulses=[]; let busy=0, busyT=0, energy=0, scrollY=0;
  function init(){
    /* bez desynchronized: ten tryb (dla rysowania piórem) daje płótnu własny łańcuch wymiany, którego Present co klatkę blokował
       wątek GPU, a za nim wątek główny (GpuChannelHost::VerifyFlush); przy przewijaniu kończyło się gubieniem klatek */
    gl=cv.getContext('webgl2',{antialias:false,alpha:false,depth:false,stencil:false,powerPreference:'high-performance'});
    if(!gl){document.body.classList.add('nogl');return false}
    P=compile(gl,FULL_VS,BG_FS);
    gl.bindVertexArray(gl.createVertexArray());
    document.body.classList.remove('nogl'); dirty=true; return true;
  }
  /* zanim shader będzie gotowy, płótno ma kolor tła strony (nieprzezroczyste płótno startuje czarne) */
  function clearToBg(){ if(!gl) return; const c=window.TSTheme.current.gl.bg; gl.viewport(0,0,W,H); gl.clearColor(c[0]/255,c[1]/255,c[2]/255,1); gl.clear(gl.COLOR_BUFFER_BIT) }
  cv.addEventListener('webglcontextlost',e=>{e.preventDefault();lost=true;document.body.classList.add('nogl')});
  cv.addEventListener('webglcontextrestored',()=>{lost=false;init();clearToBg()});
  function size(){ const d=1; W=Math.round(innerWidth*d); H=Math.round(innerHeight*d); cv.width=W; cv.height=H; dirty=true }
  addEventListener('resize',size,{passive:true});
  addEventListener('pointermove',e=>{mouse[0]=e.clientX;mouse[1]=e.clientY},{passive:true});
  addEventListener('scroll',()=>{scrollY=window.scrollY;dirty=true},{passive:true});
  const ok=init(); size(); clearToBg();
  const PU=new Float32Array(32), PC=new Float32Array(24);
  let last=0, thRef=null, cBg, cBg2, cA, cA2;      // kolory motywu przeliczane tylko po zmianie motywu, nie co klatkę
  function frame(now,dt){
    if(!gl||lost) return;
    if(!P.ready()){ if(P.ok===false){ gl=null; document.body.classList.add('nogl') } return }
    const mode=TSGL.mode, anim=mode==='full';
    const k=1-Math.exp(-dt*(anim?3.2:1e3));
    ms[0]+=(mouse[0]-ms[0])*k; ms[1]+=(mouse[1]-ms[1])*k;
    busy+=(busyT-busy)*(1-Math.exp(-dt*1.5));
    energy+=(1-energy)*(1-Math.exp(-dt*(anim?.9:1e3)));      // tło wyłania się z ciemności przy starcie
    const t=secs(now);
    if(pulses.length) pulses=pulses.filter(p=>t-p.t<2.6);
    if(!anim && !dirty && !pulses.length) return;            // oszczędny / wyłączony: tło stoi, rysujemy tylko po zmianie
    if(mode==='low' && now-last<33 && !dirty) return;
    last=now; dirty=false;
    gl.viewport(0,0,W,H); gl.useProgram(P.p); const u=P.u, th=window.TSTheme.current.gl;
    if(th!==thRef){ thRef=th; cBg=C(th.bg); cBg2=C(th.bg2); cA=C(th.acc); cA2=C(th.acc2) }
    gl.uniform2f(u.uRes,W,H); gl.uniform1f(u.uT,anim?t:7.3); gl.uniform1f(u.uBusy,busy); gl.uniform1f(u.uEnergy,energy);
    gl.uniform1f(u.uScroll,scrollY); gl.uniform1f(u.uGrain,mode==='full'?1:.5);
    gl.uniform3fv(u.uBg,cBg); gl.uniform3fv(u.uBg2,cBg2); gl.uniform3fv(u.uA,cA); gl.uniform3fv(u.uA2,cA2);
    gl.uniform2f(u.uM,ms[0],ms[1]);
    PU.fill(0); PC.fill(0);
    for(let i=0,s=Math.max(0,pulses.length-8);s+i<pulses.length;i++){ const p=pulses[s+i], o=i*4, c=i*3; PU[o]=p.x;PU[o+1]=p.y;PU[o+2]=p.t;PU[o+3]=p.s; PC[c]=p.c[0];PC[c+1]=p.c[1];PC[c+2]=p.c[2] }
    gl.uniform4fv(u.uP,PU); gl.uniform3fv(u.uPC,PC);
    gl.drawArrays(gl.TRIANGLES,0,3);
  }
  return{
    ok, frame,
    invalidate(){dirty=true},
    busy(on){busyT=on?1:0},
    /* w trybie oszczędnym tło stoi, więc i fal nie ma */
    pulse(x,y,col,str=1){ if(TSGL.mode!=='full') return; if(pulses.length>=16) pulses.shift(); pulses.push({x,y,t:secs(performance.now()),s:str,c:col?C(col):C(window.TSTheme.current.gl.acc)}); dirty=true },
  };
})();

/* ═════════════════════════ scena ═════════════════════════ */
const Q_VS=`#version 300 es
layout(location=0) in vec2 aQ;
layout(location=1) in vec4 aB;     // środek x,y; połowa szerokości, połowa wysokości (px CSS)
layout(location=2) in vec4 aC;     // kolor rgb, siła poświaty
uniform vec2 uRes; uniform float uG;
out vec2 vP; out vec2 vHalf; out vec4 vC; out vec2 vE;
void main(){
  vec2 e=aB.zw+vec2(uG*(.35+.65*min(aC.a,1.)));
  vec2 pos=aB.xy+aQ*e; vP=aQ*e; vHalf=aB.zw; vC=aC; vE=e;
  vec2 n=pos/uRes*2.-1.; gl_Position=vec4(n.x,-n.y,0.,1.);
}`;
const Q_FS=`#version 300 es
precision highp float;
in vec2 vP; in vec2 vHalf; in vec4 vC; in vec2 vE; out vec4 o;
uniform float uDpr;
float sdr(vec2 p,vec2 b,float r){vec2 q=abs(p)-b+r;return length(max(q,0.))+min(max(q.x,q.y),0.)-r;}
void main(){
  float r=min(vHalf.x,vHalf.y);
  float d=sdr(vP,vHalf,r);
  float core=clamp(.5-d*uDpr,0.,1.);
  float dd=max(d,0.);
  /* poświata gaśnie do zera przed krawędzią kwadratu, więc nie widać jego granic */
  float room=max(1.,min(vE.x-vHalf.x,vE.y-vHalf.y));
  float edge=1.-smoothstep(.45,1.,dd/room);
  float glow=(exp(-dd/2.5)*.42+exp(-dd/8.)*.22+exp(-dd/18.)*.08)*vC.a*edge;
  float spec=1.+.35*smoothstep(0.,1.,-vP.y/max(vHalf.y,1.))*core;      // jaśniejszy wierzch słupka
  vec3 c=vC.rgb;
  o=vec4(c*core*spec+c*glow*(1.-core),core);
}`;
const S_FS=`#version 300 es
precision highp float;
out vec4 o;
uniform vec2 uRes; uniform float uDpr, uT, uPhX, uPhA, uWork, uWf, uDrag, uHover;
uniform vec3 uA, uG;
uniform vec4 uR[6];
void main(){
  vec2 p=gl_FragCoord.xy/uDpr; p.y=uRes.y-p.y;
  vec3 c=vec3(0.);
  float dx=p.x-uPhX;
  c+=uA*exp(-dx*dx/(2.*70.*70.))*.11*uPhA*smoothstep(uRes.y,30.,p.y);
  c+=uA*exp(-dx*dx/(2.*8.*8.))*.06*uPhA;
  float x=p.x/uRes.x;
  if(uWork>0.){ c+=uA*.05*uWork*smoothstep(uWf-.35,uWf,x)*step(x,uWf); }
  float floorY=uRes.y-110.;
  c+=mix(uG,uA,uDrag)*(.02+.08*uDrag)*exp(-pow((p.y-floorY)/70.,2.));
  c+=uA*uDrag*.06*(.5+.5*sin(uT*5.+x*12.));
  for(int i=0;i<6;i++){ vec4 R=uR[i]; if(R.w<=0.) continue; float age=uT-R.y; if(age<0.||age>1.6) continue;
    float d=abs(abs(p.x-R.x)-age*760.); c+=uA*exp(-d*d/(2.*22.*22.))*(1.-age/1.6)*.16*R.w; }
  /* drobna siatka pionowa, widoczna mocniej pod kursorem */
  float gx=step(fract(p.x/16.),1./16.)*step(30.,p.y);
  c+=uG*gx*(.018+.05*uHover*exp(-dx*dx/(2.*120.*120.)));
  o=vec4(c,0.);
}`;

const stage=(()=>{
  const cv=document.getElementById('cv'), ov=document.getElementById('ov'), host=document.getElementById('drop');
  const ox=ov.getContext('2d');
  let gl=null, QP=null, SP=null, qbuf=null, ibuf=null, lost=false, glOn=false;
  function init(){
    gl=cv.getContext('webgl2',{antialias:false,alpha:true,premultipliedAlpha:true,depth:false,stencil:false,powerPreference:'high-performance'});
    if(!gl) return false;
    QP=compile(gl,Q_VS,Q_FS); SP=compile(gl,FULL_VS,S_FS);
    const vao=gl.createVertexArray(); gl.bindVertexArray(vao);
    qbuf=gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER,qbuf);
    gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,1,-1,-1,1,1,1]),gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0,2,gl.FLOAT,false,0,0);
    ibuf=gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER,ibuf);
    gl.bufferData(gl.ARRAY_BUFFER,MAXI*32,gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1,4,gl.FLOAT,false,32,0); gl.vertexAttribDivisor(1,1);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2,4,gl.FLOAT,false,32,16); gl.vertexAttribDivisor(2,1);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
    return true;
  }
  const MAXI=600, inst=new Float32Array(MAXI*8), RIP=new Float32Array(24);
  /* po utracie i odzyskaniu kontekstu nakładka musi się przerysować: bez tego zostawały na niej słupki z rysowania awaryjnego */
  cv.addEventListener('webglcontextlost',e=>{e.preventDefault();lost=true;OVK.fill(NaN);dirty=true});
  cv.addEventListener('webglcontextrestored',()=>{lost=false;init();OVK.fill(NaN);rC=null;dirty=true});
  const glOK=init();

  const BW=3.4, GAP=4.6, RULER=30, IDLE=.32;
  let W=0,H=0,dpr=1,bars=[],blocks=[],sweepAt=performance.now()+240,dirty=true,lastDraw=0;
  let GREY,AMBER,DIM,INK,SPK,ACC2,cAMB,cGREY;
  /* kolory mówców są stałe w app.css: czytane raz. Odczyt stylów w refresh() (wołanym przy każdej zmianie motywu) wymuszał
     przeliczenie stylów całej strony w każdym zdarzeniu suwaka odcienia. */
  { const cs=getComputedStyle(document.documentElement); SPK=['--spk0','--spk1','--spk2'].map(n=>hexRGB(cs.getPropertyValue(n))) }
  function refresh(){ const g=window.TSTheme.current.gl; GREY=g.wave; AMBER=g.acc; DIM=g.dim; INK=g.ink; ACC2=g.acc2; cAMB=C(AMBER); cGREY=C(GREY);
    rC=null; dirty=true }
  /* linijka u góry rysowana raz do osobnego płótna: zmienia się tylko z szerokością, skalą czasu i motywem (dawniej ~70 kresek
     i kilkanaście napisów co klatkę). Nakładka 2D jest przerysowywana tylko wtedy, gdy jej stan faktycznie się zmienił. */
  const rc=document.createElement('canvas'), rx=rc.getContext('2d'); let rW=-1,rD=-1,rS=-1,rC=null;
  const OVK=new Float64Array(16).fill(NaN), OVN=new Float64Array(16), LA=new Float32Array(8);
  refresh();
  if(document.fonts) document.fonts.ready.then(()=>{ rC=null; OVK.fill(NaN); dirty=true });

  let px=null,phx=0,phA=0,dragging=false,work=null,wf=0,wt=0,nextIdle=performance.now()+6500,doneAt=-1e9;
  let ripples=[];
  const motes=Array.from({length:46},()=>({x:Math.random(),y:Math.random(),v:.012+Math.random()*.035,r:.7+Math.random()*1.5,s:.6+Math.random(),vx:0,vy:0}));
  let sparks=[];

  function rnd(seed){return()=>{seed|=0;seed=seed+0x6D2B79F5|0;let t=Math.imul(seed^seed>>>15,1|seed);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296}}
  function build(){
    const IN=Math.min(40,W*.04), n=Math.max(24,Math.floor((W-2*IN+GAP)/(BW+GAP))), r=rnd(11);
    const plan=[[0,.15,0],[.18,.31,1],[.33,.43,0],[.46,.66,2],[.68,.79,1],[.82,1,0]];
    const old=bars; bars=[];
    for(let i=0;i<n;i++){
      const t=i/(n-1); let spk=-1,local=0,k=-1;
      plan.forEach((p,ix)=>{ if(t>=p[0]&&t<=p[1]){spk=p[2];local=(t-p[0])/(p[1]-p[0]);k=ix} });
      let a;
      if(spk<0) a=.04+r()*.035;
      else { const word=Math.abs(Math.sin(i*.55+r()*2)), env=Math.pow(Math.sin(Math.PI*clamp(local*.9+.05)),.5); a=.13+.87*(.25+.75*word)*(.5+.5*r())*(.55+.45*env) }
      const x=i*(BW+GAP)+IN+(W-2*IN-(n*(BW+GAP)-GAP))/2+BW/2;
      const o=old[i];
      bars.push({a,spk,t,k,x,u:x/W,r:o?o.r:((reduced()||performance.now()>sweepAt+1800)?1:.04),v:0,h:o?o.h:0,hv:0,c:[0,0,0]});
    }
    blocks=plan.map((p,ix)=>{const m=bars.filter(b=>b.k===ix);return m.length?{spk:p[2],x:m[0].x,m}:null}).filter(Boolean);
  }
  function size(){
    dpr=Math.min(2,window.devicePixelRatio||1); W=host.clientWidth; H=host.clientHeight;
    for(const c of [cv,ov]){ c.width=Math.round(W*dpr); c.height=Math.round(H*dpr) }
    build(); OVK.fill(NaN); hostL=null; dirty=true;
  }
  const reduced=()=>TSGL.mode==='off';
  /* lewa krawędź sceny zapamiętana (pomiar przy każdym ruchu myszy wymuszał układ strony w środku klatki) */
  let hostL=null;
  const hostLeft=()=>hostL===null?(hostL=host.getBoundingClientRect().left):hostL;
  addEventListener('resize',()=>{hostL=null},{passive:true});
  host.addEventListener('pointerenter',()=>{hostL=null});
  host.addEventListener('pointermove',e=>{px=e.clientX-hostLeft();dirty=true});
  host.addEventListener('pointerleave',()=>{px=null;dirty=true});
  new ResizeObserver(size).observe(host);
  /* zmiana skali monitora bez zmiany rozmiaru (ResizeObserver milczy): płótna sceny w nowej gęstości pikseli */
  (function watchDpr(){ matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener('change',()=>{ size(); watchDpr() },{once:true}) })();

  const mixc=(a,b,t,o)=>{o[0]=a[0]+(b[0]-a[0])*t;o[1]=a[1]+(b[1]-a[1])*t;o[2]=a[2]+(b[2]-a[2])*t;return o};
  const TMP=[0,0,0];                  // bufor koloru wielokrotnego użytku (zero nowych tablic w klatce = mniej przerw na odśmiecanie)

  function frame(now,dt){
    if(!W) return;
    const mode=TSGL.mode, RM=mode==='off', LOW=mode==='low';
    const p=RM?1:clamp((now-sweepAt)/1700), e=p<.5?4*p*p*p:1-Math.pow(-2*p+2,3)/2;
    const t=secs(now);
    if(ripples.length) ripples=ripples.filter(q=>t-q.t<1.6);
    if(!RM&&!LOW&&!work&&!dragging&&px===null&&now>nextIdle&&document.hasFocus()){ ripples.push({x:Math.random()*W,t,s:.8}); nextIdle=now+8000+Math.random()*7000 }
    const animating=!RM && (mode==='full' || p<1 || dragging || ripples.length || px!==null || work);
    if(!animating && !dirty) return;
    if(LOW && work && !dragging && px===null && now-lastDraw<33) return;
    dt=Math.min(.05,dt); lastDraw=now; dirty=false;
    if(work) wf+=(wt-wf)*(1-Math.exp(-dt*(RM?1e3:3)));
    const span=work&&work.dur?work.dur:600;
    const cy=RULER+(H-RULER)*.43, HMAX=(H-RULER)*.36;
    const sinceDone=(now-doneAt)/1000;

    let n=0;
    const push=(x,y,hw,hh,c,g)=>{ if(n>=MAXI) return; const o=n*8; inst[o]=x;inst[o+1]=y;inst[o+2]=hw;inst[o+3]=hh;inst[o+4]=c[0]/255;inst[o+5]=c[1]/255;inst[o+6]=c[2]/255;inst[o+7]=g; n++ };

    /* drobiny w tle: unoszą się; przy przeciąganiu pliku zbiegają się do kursora; w trakcie pracy z ostrza znacznika lecą iskry */
    if(!RM&&!LOW){
      for(const m of motes){
        if(dragging&&px!==null){ const tx=px/W, ty=(cy)/H; m.vx+=(tx-m.x)*dt*2.2; m.vy+=(ty-m.y)*dt*2.2; m.vx*=Math.exp(-dt*2.5); m.vy*=Math.exp(-dt*2.5); m.x+=m.vx*dt; m.y+=m.vy*dt }
        else { m.vx*=Math.exp(-dt*3); m.vy*=Math.exp(-dt*3); m.x+=m.vx*dt; m.y+=m.vy*dt-m.v*dt }
        if(m.y<-.05){m.y=1.05;m.x=Math.random()}
        if(m.x<-.05||m.x>1.05){m.x=Math.random();m.y=1.05}
        const tw=.35+.65*(.5+.5*Math.sin(t*m.s*1.3+m.x*9));
        push(m.x*W+Math.sin(t*.6*m.s+m.y*5)*12, RULER+m.y*(H-RULER), m.r, m.r, dragging?AMBER:mixc(AMBER,ACC2,m.s-.6,TMP), .35*tw);
      }
      if(work&&wf>0){
        if(Math.random()<dt*38) sparks.push({x:wf*W,y:cy+(Math.random()-.5)*HMAX*1.2,vx:(Math.random()-.2)*60,vy:-30-Math.random()*90,l:1,r:.8+Math.random()*1.2});
      }
      if(sparks.length) sparks=sparks.filter(s=>s.l>0);
      for(const s of sparks){ s.vy+=40*dt; s.x+=s.vx*dt; s.y+=s.vy*dt; s.l-=dt*1.1; push(s.x,s.y,s.r,s.r,AMBER,.9*s.l) }
    } else if(sparks.length) sparks=[];

    /* słupki (stałe sprężyny policzone raz na klatkę, nie dla każdego słupka) */
    const col=TMP, SK=p<1?260:190, SD=Math.exp(-(p<1?20:11)*dt), HK=1-Math.exp(-dt*(p<1?16:9));
    for(let i=0;i<bars.length;i++){
      const b=bars[i]; let rt=1, ht=IDLE;
      if(p<1){ rt=e>b.u?1:.04; ht=e>b.u?1:0 }
      else if(work){ const lit=b.u<wf; rt=lit?1:.45; ht=lit?1:0 }
      else if(dragging){ rt=1.15+.14*Math.sin(t*9+i*.7); ht=1 }
      else if(px!==null){ const g=Math.exp(-Math.pow((b.x-px)/95,2)); rt=1+.55*g; ht=Math.max(IDLE,g) }
      let bo=0; for(const q of ripples){ const age=t-q.t, d=Math.abs(Math.abs(b.x-q.x)-age*760); if(d<70) bo+=(1-d/70)*(1-age/1.6)*q.s }
      if(bo>0){ rt*=1+bo*.9; ht=Math.max(ht,Math.min(1,.4+bo)) }
      if(RM){ b.r=rt; b.h=ht; b.v=0 }
      else { b.v=(b.v+(rt-b.r)*SK*dt)*SD; b.r+=b.v*dt; b.h+=(ht-b.h)*HK }
      let amp=b.a*Math.max(0,b.r);
      if(!RM&&p>=1){
        amp*=1+.06*Math.sin(t*1.3+i*.4)+.03*Math.sin(t*2.9-i*.23);         // oddech
        if(work&&b.u<wf&&b.u>wf-.07) amp*=1+.45*Math.abs(Math.sin(t*16+i*1.7)); // „żywe” audio pod ostrzem
      }
      const hh=Math.min(HMAX,Math.max(1.6,amp*HMAX))/1;
      const tint=work&&p>=1?AMBER:(b.spk<0?GREY:SPK[b.spk]);
      if(b.spk<0&&!work) mixc(GREY,DIM,b.h*.5,col); else mixc(GREY,tint,b.h,col);
      let glow=b.h*(b.spk>=0||work?.62:.12)+bo*.5;
      if(sinceDone<2.2&&b.spk>=0) glow+=Math.max(0,1-sinceDone/2.2)*.6;
      push(b.x,cy,BW/2,hh,col,Math.min(1.4,glow));
    }
    /* znacznik odtwarzania */
    let tx=null;
    if(p<1) tx=e*W; else if(work) tx=wf*W; else if(px!==null) tx=px;
    const kf=1-Math.exp(-dt*(p<1?16:9));
    if(tx!==null){ phA+=(1-phA)*(RM?1:kf); phx=(RM||p<1||(work&&px===null))?tx:phx+(tx-phx)*(1-Math.exp(-dt*24)); if(phA<.02) phx=tx } else phA+=(0-phA)*(RM?1:kf);
    if(phA>.02){
      push(phx,(RULER+H)/2,.8,(H-RULER)/2,AMBER,.9*phA);
      push(phx,RULER+1,4.5,4.5,AMBER,1.2*phA);
    }

    if(gl&&!lost&&(QP.ok===false||SP.ok===false)) gl=null;            // shader się nie złożył: dalej rysuje nakładka 2D
    glOn=!!(gl&&!lost&&QP.ready()&&SP.ready());
    if(glOn){
      gl.viewport(0,0,cv.width,cv.height); gl.clearColor(0,0,0,0); gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(SP.p); const s=SP.u;
      gl.uniform2f(s.uRes,W,H); gl.uniform1f(s.uDpr,dpr); gl.uniform1f(s.uT,t); gl.uniform1f(s.uPhX,phx); gl.uniform1f(s.uPhA,phA);
      gl.uniform1f(s.uWork,work?1:0); gl.uniform1f(s.uWf,wf); gl.uniform1f(s.uDrag,dragging?1:0); gl.uniform1f(s.uHover,px!==null&&!work?1:0);
      gl.uniform3fv(s.uA,cAMB); gl.uniform3fv(s.uG,cGREY);
      RIP.fill(0); for(let i=0,s0=Math.max(0,ripples.length-6);s0+i<ripples.length;i++){ const q=ripples[s0+i], o=i*4; RIP[o]=q.x; RIP[o+1]=q.t; RIP[o+3]=q.s } gl.uniform4fv(s.uR,RIP);
      gl.drawArrays(gl.TRIANGLES,0,3);
      gl.useProgram(QP.p); gl.uniform2f(QP.u.uRes,W,H); gl.uniform1f(QP.u.uG,30); gl.uniform1f(QP.u.uDpr,dpr);
      gl.bindBuffer(gl.ARRAY_BUFFER,ibuf); gl.bufferSubData(gl.ARRAY_BUFFER,0,inst,0,n*8);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,n);
    }
    overlay(n,cy,span,p,work);
  }

  function rr(x,y,w,h,r){ox.beginPath();ox.roundRect?ox.roundRect(x,y,w,h,r):ox.rect(x,y,w,h);ox.fill()}
  const rgb=c=>`rgb(${c[0]|0},${c[1]|0},${c[2]|0})`;
  /* linijka u góry, jak w montażówce (do płótna pomocniczego, tylko gdy zmieni się szerokość, skala czasu lub motyw) */
  function ruler(span){
    if(W===rW&&dpr===rD&&span===rS&&DIM===rC) return false;
    rW=W; rD=dpr; rS=span; rC=DIM;
    rc.width=Math.max(1,Math.round(W*dpr)); rc.height=Math.round(RULER*dpr);
    rx.setTransform(dpr,0,0,dpr,0,0); rx.clearRect(0,0,W,RULER);
    rx.globalAlpha=1; rx.fillStyle='rgba(0,0,0,.18)'; rx.fillRect(0,0,W,RULER);
    rx.fillStyle=rgb(DIM); rx.globalAlpha=.32; rx.fillRect(0,RULER-.5,W,1);
    rx.font='500 10px "Mona Sans Mono","Cascadia Mono",monospace'; rx.textBaseline='top';
    for(let x=0,k=0;x<W;x+=16,k++){ const major=k%5===0; rx.globalAlpha=major?.5:.28; rx.fillRect(x,RULER-(major?9:5),1,major?9:5); if(major&&k>0&&x<W-34){ rx.globalAlpha=.6; rx.fillText(mmss(x/W*span),x+4,8) } }
    return true;
  }
  function overlay(n,cy,span,p,work){
    const fresh=ruler(span);
    /* etykiety mówców nad wypowiedziami, gdy fala „zapalona” */
    for(let k=0;k<blocks.length;k++){ const bl=blocks[k]; let a=0;
      if(!work&&p>=1){ let sum=0; for(const b of bl.m) sum+=b.h; a=clamp((sum/bl.m.length-.3)*1.6); if(phA>.05) a*=clamp(Math.abs(phx-bl.x-40)/100) }
      LA[k]=a<.03?0:a }
    if(glOn){                                        // stan nakładki taki sam jak w poprzedniej klatce: płótno zostaje, nic nie rysujemy
      let i=0; OVN[i++]=fresh?NaN:0; OVN[i++]=phA>.02?Math.round(phA*64):0; OVN[i++]=phA>.02?Math.round(phx*2):0; OVN[i++]=dragging?1:0;
      OVN[i++]=work&&work.dur?Math.floor(wf*work.dur*25):-1;
      for(let k=0;k<blocks.length&&i<16;k++) OVN[i++]=Math.round(LA[k]*96);
      let same=true; for(let k=0;k<i;k++) if(!(OVN[k]===OVK[k])){ same=false; OVK[k]=OVN[k] }
      if(same) return;
    }
    ox.setTransform(dpr,0,0,dpr,0,0); ox.clearRect(0,0,W,H);
    if(!glOn&&(!gl||lost)){                          // bez WebGL: te same dane, prostsze rysowanie (shader w kompilacji: chwilę nic)
      for(let i=0;i<n;i++){ const o=i*8; ox.globalAlpha=1; ox.fillStyle=`rgb(${inst[o+4]*255|0},${inst[o+5]*255|0},${inst[o+6]*255|0})`; rr(inst[o]-inst[o+2],inst[o+1]-inst[o+3],inst[o+2]*2,inst[o+3]*2,inst[o+2]) }
    }
    ox.globalAlpha=1; ox.drawImage(rc,0,0,W,RULER);
    ox.font='600 11px "Mona Sans","Segoe UI",sans-serif'; ox.textBaseline='top';
    for(let k=0;k<blocks.length;k++){ const a=LA[k]; if(!a) continue; const bl=blocks[k];
      ox.globalAlpha=a; ox.fillStyle=rgb(SPK[bl.spk]);
      ox.beginPath(); ox.arc(bl.x+3,RULER+15,3,0,6.283); ox.fill(); ox.fillText('Mówca '+(bl.spk+1),bl.x+11,RULER+9);
    }
    /* etykieta znacznika z timecode */
    if(phA>.02){
      const label=dragging?'Puść tutaj':work&&work.dur?tc(wf*work.dur):tc(phx/W*span);
      ox.font='600 11px "Mona Sans Mono","Cascadia Mono",monospace';
      const w=Math.ceil(ox.measureText(label).width)+16, lx=clamp(phx-w/2,2,W-w-2);
      ox.globalAlpha=phA; ox.fillStyle=rgb(AMBER); rr(lx,5,w,19,6);
      ox.beginPath(); ox.moveTo(phx-4,23.5); ox.lineTo(phx+4,23.5); ox.lineTo(phx,28); ox.fill();
      ox.fillStyle=rgb(INK); ox.fillText(label,lx+8,9.5);
    }
    ox.globalAlpha=1;
  }

  return{
    ok:glOK, frame, refresh,
    sweep(){sweepAt=performance.now();dirty=true},
    done(){doneAt=performance.now();this.sweep()},
    pulse(x){ if(TSGL.mode==='off') return; ripples.push({x:x===undefined?W/2:x,t:secs(performance.now()),s:1}); dirty=true },
    drag(on,x){ if(on&&!dragging) hostL=null; dragging=on; if(x!=null) px=x-hostLeft(); if(!on&&!host.matches(':hover')) px=null; dirty=true},
    work(w){ const was=!!work; work=w; if(w){ if(!was||w.f<wf-.2) wf=w.f; wt=w.f } dirty=true; return was&&!w },
    invalidate(){dirty=true},
  };
})();

/* ═════════════════════════ pętla ═════════════════════════ */
let last=performance.now();
function loop(now){
  requestAnimationFrame(loop);
  const dt=Math.min(.1,(now-last)/1000)||.016; last=now;
  if(document.hidden) return;
  bg.frame(now,dt); stage.frame(now,dt);
  for(const h of hooks) h(now,dt);
}
requestAnimationFrame(loop);
window.TSTheme.onChange(()=>{ bg.invalidate(); stage.refresh() });

TSGL.bg=bg; TSGL.stage=stage;
TSGL.onFrame=f=>hooks.push(f);
TSGL.setMode=m=>{ TSGL.mode=m; bg.invalidate(); stage.invalidate() };
TSGL.tc=tc; TSGL.mmss=mmss;
window.TSGL=TSGL;
})();
