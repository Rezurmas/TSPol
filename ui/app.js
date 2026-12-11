/* TSPol: zachowanie interfejsu (ustawienia, motywy, upuszczanie plików, kolejka, wyniki).
   Grafika WebGL jest w gl.js (window.TSGL), kolory w theme.js (window.TSTheme). */
(function(){
'use strict';
const $=s=>document.querySelector(s), $$=s=>[...document.querySelectorAll(s)];
const TOKEN=window.TSPOL.token, SAVED=window.TSPOL.saved||{};
const G=window.TSGL, TH=window.TSTheme, stage=G.stage, bgfx=G.bg;
const OSRM=matchMedia('(prefers-reduced-motion: reduce)').matches;
let motion=['full','low','off'].includes(SAVED.motion)?SAVED.motion:'full';
let RM=OSRM||motion==='off';
const COLORS=['--spk0','--spk1','--spk2','--spk3','--spk4','--spk5'];
const STAGES=[['audio','Audio'],['asr','Rozpoznawanie mowy'],['diar','Mówcy'],['save','Zapis']];
const STAGE_END={audio:.04,asr:.94,diar:.94,save:1};
const AUDIO_EXT=/\.(m4a|wav|mp3|flac|aac|ogg|opus|wma)$/i;
const opts={accuracy:'best',speakers:-1,srt:true,json:false,fps:0};
const jobsEl=$('#jobs'), nodes=new Map();
const pad=(n,l=2)=>String(Math.floor(n)).padStart(l,'0');
const tc=G.tc, mm=G.mmss;
const tc3=s=>`${pad(s/3600)}:${pad(s%3600/60)}:${pad(s%60)}.${pad((s%1)*1000,3)}`;
const tcf=(s,f)=>`${pad(s/3600)}:${pad(s%3600/60)}:${pad(s%60)}:${pad(Math.min(Math.round((s%1)*f),f-1))}`;   // jak w pliku: najbliższa klatka
const esc=s=>String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const cssVar=n=>getComputedStyle(document.documentElement).getPropertyValue(n).trim();
/* kolory mówców (--spk0..5) są stałe w app.css, więc czytamy je raz. Odczyt getComputedStyle tuż po zmianie motywu wymuszał
   przeliczenie stylów całej strony (~20 ms) w każdym zdarzeniu suwaka odcienia. Kolor akcentu bierzemy z TH.current (bez odczytu stylów). */
const SPKC={}, spkColor=n=>SPKC[n]||(SPKC[n]=cssVar(n)), accHex=()=>TH.current.css['--amber'];
/* przeniesienie okna na monitor o innej skali zmienia gęstość pikseli bez zmiany rozmiaru (ResizeObserver milczy):
   płótna torów mówców rysujemy wtedy od nowa, inaczej byłyby rozmyte */
(function watchDpr(){ matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener('change',()=>{
  document.querySelectorAll('.lanes').forEach(l=>l._draw&&l._draw()); watchDpr() },{once:true}) })();
const hexRGB=h=>{const m=/^#?(..)(..)(..)$/.exec(h);return m?[1,2,3].map(i=>parseInt(m[i],16)):[255,255,255]};
const center=el=>{const r=el.getBoundingClientRect();return[r.left+r.width/2,r.top+r.height/2]};
/* zapis tylko przy zmianie: odpytywanie co 0,4–2 s ustawiało te same teksty od nowa, a każda podmiana węzła tekstu
   to ponowne przeliczenie stylów, układu i warstw całej listy zadań (przy długim transkrypcie: zauważalne szarpnięcie) */
const setT=(el,v)=>{ v=String(v); if(el.textContent!==v) el.textContent=v };
const setP=(el,k,v)=>{ if(el.style.getPropertyValue(k)!==v) el.style.setProperty(k,v) };
const setAttr=(el,k,v)=>{ if(el[k]!==v) el[k]=v };

/* ───────── API ───────── */
const api=(p,body)=>fetch('/api/'+p,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json','X-Token':TOKEN},body:body===undefined?undefined:JSON.stringify(body)}).then(r=>r.json());
function toast(t){const e=$('#toast');e.classList.remove('show');e.textContent=t;void e.offsetWidth;e.classList.add('show');clearTimeout(toast.t);toast.t=setTimeout(()=>e.classList.remove('show'),2400)}

/* ───────── ruch: Pełny / Oszczędny / Wyłączony ───────── */
const mseg=$('#mseg');
function setMotion(m,save=true){
  motion=m; RM=OSRM||m==='off';
  document.body.classList.toggle('m-low',m==='low'); document.body.classList.toggle('m-off',m==='off');
  mseg.querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.m===m)));
  G.setMode(RM?'off':m);
  if(save) persist();
}
mseg.addEventListener('click',e=>{ const b=e.target.closest('button'); if(b) setMotion(b.dataset.m) });

/* ───────── motywy ───────── */
const pop=$('#pop'), tb=$('#themebtn'), hueIn=$('#hue'), swWrap=$('#swatches');
swWrap.innerHTML=TH.THEMES.map((t,n)=>{const s=TH.swatch(t);return `<button type="button" class="swatch" data-id="${t.id}" style="--a:${s.a};--b:${s.b};--c:${s.c};--n:${n}" aria-pressed="false"><i></i><span>${t.name}</span></button>`}).join('')+
  `<button type="button" class="swatch rainbow" data-id="wlasny" style="--n:${TH.THEMES.length}" aria-pressed="false"><i></i><span>Własny</span></button>`;
function markTheme(){ swWrap.querySelectorAll('.swatch').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.id===TH.state.id))); hueIn.value=TH.state.hue }
function persist(){ opts.theme={id:TH.state.id,hue:TH.state.hue}; opts.motion=motion; api('opts',opts).catch(()=>{}) }
function revealAt(fn,x,y){
  if(RM||!document.startViewTransition){ fn(); return }
  const R=document.documentElement.style; R.setProperty('--vx',x+'px'); R.setProperty('--vy',y+'px');
  R.setProperty('--vr',Math.hypot(Math.max(x,innerWidth-x),Math.max(y,innerHeight-y))+'px');
  document.startViewTransition(fn);
}
function chooseTheme(id,x,y,animate=true){
  if(id===TH.state.id&&id!=='wlasny') return;
  const go=()=>{ TH.apply({id,hue:TH.state.hue}); markTheme(); persist() };   // zapis po podmianie (przejście wywołuje go asynchronicznie)
  if(animate) revealAt(go,x,y); else go();
  setTimeout(()=>{ bgfx.pulse(x,y); stage.pulse() },animate?260:0);
}
swWrap.addEventListener('click',e=>{ const b=e.target.closest('.swatch'); if(!b) return; const[x,y]=center(b); chooseTheme(b.dataset.id,x,y) });
/* suwak odcienia: nowy motyw najwyżej raz na klatkę. Każda zmiana zmiennych na :root to przeliczenie stylów całej strony,
   a w czasie przeciągania przychodzi kilka zdarzeń input na klatkę. markTheme tylko przy zmianie motywu na „Własny”. */
let hueT=null, hueRaf=0;
hueIn.addEventListener('input',()=>{
  if(!hueRaf) hueRaf=requestAnimationFrame(()=>{ hueRaf=0; const was=TH.state.id; TH.apply({id:'wlasny',hue:+hueIn.value}); if(was!=='wlasny') markTheme() });
  clearTimeout(hueT); hueT=setTimeout(persist,250) });
function setPop(o){ pop.classList.toggle('open',o); tb.setAttribute('aria-expanded',String(o)) }
tb.addEventListener('click',e=>{ e.stopPropagation(); setPop(!pop.classList.contains('open')) });
addEventListener('click',e=>{ if(!e.target.closest('.themewrap')) setPop(false) });
markTheme();
setMotion(motion,false);          // przy starcie tylko ustawiamy wygląd, nie zapisujemy

/* ───────── przełączniki z wskaźnikiem na sprężynie ───────── */
function place(seg,still){
  const th=seg.querySelector('.thumb'), b=seg.querySelector('button[aria-pressed=true]:not(.fixed)'); if(!th||!b||seg.dataset.multi) return;
  if(still) th.classList.add('still');
  th.style.width=b.offsetWidth+'px'; th.style.transform=`translateX(${b.offsetLeft}px)`;
  if(still) requestAnimationFrame(()=>requestAnimationFrame(()=>th.classList.remove('still')));
}
$$('.seg').forEach(seg=>{
  seg.addEventListener('click',e=>{
    const b=e.target.closest('button'); if(!b||b.classList.contains('fixed')) return;
    const key=seg.dataset.key;
    if(seg.dataset.multi){ const on=b.getAttribute('aria-pressed')!=='true'; b.setAttribute('aria-pressed',String(on)); opts[b.dataset.v]=on; api('opts',opts).catch(()=>{}); return }
    seg.querySelectorAll('button').forEach(x=>x.setAttribute('aria-pressed',String(x===b)));
    opts[key]=key==='accuracy'?b.dataset.v:Number(b.dataset.v);
    place(seg); api('opts',opts).catch(()=>{});
  });
  new ResizeObserver(()=>place(seg,true)).observe(seg);
});
(document.fonts?document.fonts.ready:Promise.resolve()).then(()=>{ $$('.seg').forEach(s=>place(s,true)); measureMark();
  /* start animacji wejścia dopiero teraz: skrypty, konteksty WebGL i czcionki są gotowe, więc pierwsze klatki wejścia nie trafiają
     na ich inicjalizację (zakaz startu: html:not(.go) w app.css; awaryjnie theme.js włącza po 1,2 s) */
  requestAnimationFrame(()=>requestAnimationFrame(()=>document.documentElement.classList.add('go'))) });

/* ───────── kursor: poświata kafelków, połysk logo, magnes przycisku, przewijanie nagłówka ─────────
   Zdarzenia tylko zapamiętują pozycję. Całą pracę robi jedna funkcja w pętli klatek (gl.js): najpierw odczyty geometrii, potem zapisy,
   więc przeglądarka nie musi układać strony kilka razy w klatce. To, co jedzie za kursorem, przesuwa transform (kompozytor):
   bez zmiennych CSS na kafelku, które przeliczały style całego poddrzewa i malowały gradienty od nowa przy każdym ruchu. */
const mark=$('.mark'), letters=[...mark.children], brand=$('.brand'), mag=$('.mag'), drop=$('#drop'), pickB=$('#pick');
/* wycinki połysku logo: litery zmieniają szerokość (oś wdth przy wejściu i fali), więc po każdej takiej animacji mierzymy na nowo.
   Tylko flaga; pomiar robi funkcja klatki w fazie odczytów (dawniej wymuszony układ strony przy końcu animacji każdej litery). */
let markNeed=true, markR=null, scrolled=true;
const measureMark=()=>{ markNeed=true };
/* epoka układu: rośnie przy przewinięciu, zmianie okna i zmianie wysokości strony (np. rozwinięty wynik nad kursorem).
   Prostokąty kafelka, przycisku i torów mówców trzymamy w pamięci do następnej epoki: odczyt geometrii w każdej klatce
   wymuszał przeliczenie stylów zaraz po zmianie stanu :hover, a potem drugie po zapisach (~0,7 ms na klatkę) */
let geoE=0; const geoBump=()=>{ geoE++ };
new ResizeObserver(geoBump).observe(document.body);
const rectOf=el=>{ if(el._re!==geoE){ el._re=geoE; el._r=el.getBoundingClientRect() } return el._r };
addEventListener('resize',()=>{ markNeed=true; markR=null; geoE++ },{passive:true});
letters.forEach(s=>s.addEventListener('animationend',measureMark));
const ptr={x:-1e4,y:-1e4,moved:false,tile:null};
const magS={x:0,y:0,tx:0,ty:0};
addEventListener('pointermove',e=>{ ptr.x=e.clientX; ptr.y=e.clientY; ptr.moved=true;
  const t=e.target.closest?e.target.closest('.tile.lit'):null; if(t!==ptr.tile){ ptr.tile=t; if(t) t._re=-1 } },{passive:true});   // nowy kafelek: zmierz go świeżo
document.documentElement.addEventListener('pointerleave',()=>{ ptr.tile=null; ptr.x=ptr.y=-1e4; ptr.moved=true });
addEventListener('scroll',()=>{ scrolled=true; markR=null; geoE++ },{passive:true});
/* w trakcie przewijania (strony albo listy) wiersze nie reagują na kursor: treść przesuwa się pod stojącym kursorem, więc w każdej klatce
   inny wiersz łapał :hover (pasek, animacja, przejścia kolorów) — przewijanie spadało do ~70–100 kl./s. 140 ms po ostatnim ruchu wraca. */
let scrT=0;
document.addEventListener('scroll',()=>{ if(!scrT) document.documentElement.classList.add('scrolling'); clearTimeout(scrT);
  scrT=setTimeout(()=>{ scrT=0; document.documentElement.classList.remove('scrolling') },140) },{capture:true,passive:true});
function fxOf(t){
  if(!t._fx){ const mk=c=>{ const i=document.createElement('i'); i.className=c; i.setAttribute('aria-hidden','true'); i.append(document.createElement('b')); return i };
    const s=mk('spot'), e=mk('edge'); t.prepend(s); t.append(e); t._fx={s:s.firstChild,e:e.firstChild} }
  return t._fx;
}
const near=(r,x,y,m)=>x>r.left-m&&x<r.right+m&&y>r.top-m&&y<r.bottom+m;
G.onFrame((now,dt)=>{
  dt=Math.min(dt,.05);
  // ── odczyty (układ strony jest tu jeszcze świeży z poprzedniej klatki)
  const t=ptr.tile, moved=ptr.moved; ptr.moved=false;
  const tr=t&&moved?rectOf(t):null;
  const mm=markNeed?[mark.scrollWidth,letters.map(s=>s.offsetLeft)]:null; markNeed=false;
  if(moved&&(!markR||mm)) markR=mark.getBoundingClientRect();
  // środek przycisku bez własnego przesunięcia magnesu (prostokąt z pamięci zawiera przesunięcie z chwili pomiaru)
  let pr=null; if(moved&&t===drop&&!RM){ if(pickB._ce!==geoE){ const r=pickB.getBoundingClientRect(); pickB._ce=geoE; pickB._c=[r.left+r.width/2-magS.x,r.top+r.height/2-magS.y] } pr=pickB._c }
  // ── zapisy
  if(mm){ mark.style.setProperty('--mw',mm[0]+'px'); letters.forEach((s,i)=>s.style.setProperty('--ox',mm[1][i]+'px')) }
  if(scrolled){ scrolled=false; const y=Math.min(scrollY,420); if(y!==brand._y){ brand._y=y; brand.style.transform=y?`translateY(${(-y*.22).toFixed(1)}px)`:''; brand.style.opacity=y?Math.max(0,1-y/380).toFixed(3):'' } }
  if(tr){ const f=fxOf(t), m=`translate3d(${(ptr.x-tr.left).toFixed(1)}px,${(ptr.y-tr.top).toFixed(1)}px,0)`;
    f.s.style.transform=m; f.e.style.transform=m }
  // połysk logo liczymy tylko, gdy kursor jest blisko (dawniej przy każdym ruchu w dowolnym miejscu okna)
  if(moved&&markR&&near(markR,ptr.x,ptr.y,260)){ const gx=Math.round(ptr.x-markR.left)+'px', gy=Math.round(ptr.y-markR.top)+'px';
    if(gx!==mark._gx||gy!==mark._gy){ mark._gx=gx; mark._gy=gy; mark.style.setProperty('--gx',gx); mark.style.setProperty('--gy',gy) } }
  // magnes: przycisk lekko przyciąga się do kursora, tylko w jego pobliżu (każde przesunięcie warstwy to ponowne składanie warstw,
  // więc dalej od przycisku nic nie zapisujemy); środek liczony bez własnego przesunięcia, więc przycisk nie „ucieka”
  if(pr){ const dx=ptr.x-pr[0], dy=ptr.y-pr[1], d=Math.hypot(dx,dy), k=d<140?(1-d/140)*.3:0; magS.tx=dx*k; magS.ty=dy*k }
  else if(moved&&t!==drop){ magS.tx=0; magS.ty=0 }
  if(magS.x||magS.y||magS.tx||magS.ty){ const b=1-Math.exp(-dt*16); magS.x+=(magS.tx-magS.x)*b; magS.y+=(magS.ty-magS.y)*b;
    if(Math.abs(magS.x)<.05&&Math.abs(magS.y)<.05&&!magS.tx&&!magS.ty){ magS.x=magS.y=0; mag.style.transform='' } else mag.style.transform=`translate(${magS.x.toFixed(2)}px,${magS.y.toFixed(2)}px)` }
});
mark.addEventListener('click',()=>{ mark.classList.remove('wave'); void mark.offsetWidth; mark.classList.add('wave'); setTimeout(()=>mark.classList.remove('wave'),1400);
  stage.pulse(); const [x,y]=center(mark); bgfx.pulse(x,y) });

/* kółko od kliknięcia */
addEventListener('pointerdown',e=>{
  if(RM) return;
  const h=e.target.closest&&e.target.closest('.btn,.seg button,.x'); if(!h||h.disabled) return;
  const r=h.getBoundingClientRect(), d=document.createElement('span'); d.className='rip';
  d.style.left=(e.clientX-r.left)+'px'; d.style.top=(e.clientY-r.top)+'px'; d.style.setProperty('--rs',(Math.hypot(r.width,r.height)/10+2).toFixed(1));
  h.append(d); setTimeout(()=>d.remove(),650);
});

/* własny dymek (oś mówców) */
/* elementy dymka tworzone raz; przy ruchu tylko przesunięcie (translate, kompozytor). Środkowanie i trzymanie w oknie robi CSS
   (procenty w translate = szerokość dymka), więc nic nie mierzymy: dawniej offsetWidth po zmianie tekstu wymuszał przeliczenie
   stylów i układ strony (~3 ms przy każdym przejściu na inny odcinek toru) */
const tip=$('#tip'); tip.innerHTML='<b></b><span></span><em></em>';
function showTip(x,y,color,text,time){
  if(tip._c!==color){ tip._c=color; tip.style.setProperty('--c',color) }
  const a=tip.children[1], b=tip.children[2]; time=time||'';
  if(a.textContent!==text) a.textContent=text;
  if(b.textContent!==time) b.textContent=time;
  tip.classList.add('show');
  const tr=`clamp(8px,calc(${Math.round(x)}px - 50%),calc(100vw - 100% - 8px)) ${Math.round(y-44)}px`;
  if(tip._tr!==tr){ tip._tr=tr; tip.style.translate=tr }
}
const hideTip=()=>tip.classList.remove('show');

/* ───────── skróty ───────── */
addEventListener('keydown',e=>{
  if(e.ctrlKey||e.metaKey||e.altKey) return;
  if(e.target.matches&&e.target.matches('input:not([type=range]),textarea,[contenteditable]')){
    if(e.key==='Escape'&&e.target.matches('.search input')){ e.target.value=''; e.target.dispatchEvent(new Event('input')); e.target.blur() }
    return;
  }
  const k=e.key.toLowerCase();
  if(e.key==='Escape'){ if(pop.classList.contains('open')){ setPop(false); tb.focus() } }
  else if(k==='t'){ const list=TH.THEMES, i=list.findIndex(t=>t.id===TH.state.id), nx=list[(i+1)%list.length], [x,y]=center(tb); chooseTheme(nx.id,x,y,false) }   // skrót: bez animacji przejścia
  else if(k==='o'){ e.preventDefault(); if(!e.repeat) $('#pick').click() }
  else if(k==='f'){ fpsToggle() }
  else if(e.key==='/'){ const s=[...$$('.job.done .search input')].pop(); if(s){ e.preventDefault(); s.focus(); s.scrollIntoView({block:'center',behavior:RM?'auto':'smooth'}) } }
});

/* ───────── licznik klatek (F) ───────── */
const fpsEl=$('#fps'), fpsN=$('#fpsn'), fpsX=$('#fpsx'), fpsG=$('#fpsg'), fg=fpsG.getContext('2d');
const ft=new Float32Array(120); let fi=0, fAcc=0, fCnt=0, fLast=0;
function fpsToggle(){ fpsEl.hidden=!fpsEl.hidden }
G.onFrame((now,dt)=>{
  if(fpsEl.hidden) return;
  ft[fi=(fi+1)%120]=dt*1000; fAcc+=dt; fCnt++;
  if(now-fLast<250) return; fLast=now;
  fpsN.textContent=Math.round(fCnt/fAcc); fAcc=0; fCnt=0;
  let mx=0; for(const v of ft) mx=Math.max(mx,v); fpsX.textContent='· najdłuższa '+mx.toFixed(1)+' ms';
  fg.clearRect(0,0,240,52); fg.fillStyle=accHex();
  for(let i=0;i<120;i++){ const v=ft[(fi+1+i)%120], h=Math.min(52,v/33*52); fg.globalAlpha=v>20?1:.55; fg.fillRect(i*2,52-h,1.5,h) }
  fg.globalAlpha=.4; fg.fillRect(0,52-16.7/33*52,240,1);
});

/* ───────── konfetti z „klatek taśmy” na koniec zadania ───────── */
const fx=(()=>{
  const c=$('#fx'), x=c.getContext('2d'); let ps=[], run=false, dpr=1;
  c.style.display='none';             // płótno na całe okno istnieje (i jest składane co klatkę) tylko wtedy, gdy coś na nim leci
  const size=()=>{dpr=Math.min(2,devicePixelRatio||1);c.width=innerWidth*dpr;c.height=innerHeight*dpr}; size(); addEventListener('resize',size);
  function loop(){
    x.setTransform(dpr,0,0,dpr,0,0); x.clearRect(0,0,innerWidth,innerHeight); ps=ps.filter(p=>p.l>0&&p.y<innerHeight+30);
    for(const p of ps){ p.vy+=.16; p.vx*=.985; p.vy*=.992; p.x+=p.vx; p.y+=p.vy; p.rot+=p.vr; p.fl+=p.vf; p.l-=.011;
      x.save(); x.translate(p.x,p.y); x.rotate(p.rot); x.scale(1,Math.cos(p.fl)); x.globalAlpha=Math.max(0,Math.min(1,p.l)); x.fillStyle=p.c;
      if(p.round){x.beginPath();x.arc(0,0,p.s*.8,0,6.283);x.fill()} else x.fillRect(-p.s/2,-p.s*1.4,p.s,p.s*2.8); x.restore() }
    if(ps.length) requestAnimationFrame(loop); else { run=false; x.clearRect(0,0,innerWidth,innerHeight); c.style.display='none' }
  }
  return{burst(px,py,cols){ if(RM) return; cols=cols||[accHex(),...COLORS.map(spkColor)];
    for(let i=0;i<90;i++){ const a=-Math.PI/2+(Math.random()-.5)*2.4, sp=4+Math.random()*9;
      ps.push({x:px,y:py,vx:Math.cos(a)*sp,vy:Math.sin(a)*sp,l:1.2+Math.random()*.7,c:cols[i%cols.length],s:2.4+Math.random()*2.6,rot:Math.random()*6,vr:(Math.random()-.5)*.3,fl:Math.random()*6,vf:.08+Math.random()*.2,round:Math.random()<.25}) }
    if(!run){ run=true; c.style.display=''; requestAnimationFrame(loop) } }};
})();

/* ───────── wybór i upuszczanie plików ───────── */
async function start(paths){
  if(!paths.length) return;
  stage.pulse(); const [x,y]=center($('#drop')); bgfx.pulse(x,y);
  await api('jobs',{paths,options:opts}); poll();
}
pickB.onclick=async e=>{ e.stopPropagation(); try{ const r=await api('pick',{}); if(r.paths&&r.paths.length) start(r.paths); else if(r.unavailable) $('#file').click() }catch{ $('#file').click() } };
drop.addEventListener('click',e=>{ if(e.target.closest('#pick')) return; stage.pulse(e.clientX-drop.getBoundingClientRect().left); pickB.click() });
drop.addEventListener('keydown',e=>{ if(e.target===drop&&(e.key==='Enter'||e.key===' ')){ e.preventDefault(); pickB.click() } });
const dragOn=e=>{ if(e.dataTransfer&&e.dataTransfer.types&&![...e.dataTransfer.types].includes('Files')) return; e.preventDefault(); drop.classList.add('over'); stage.drag(true,e.clientX); paintStage() };
const dragOff=()=>{ drop.classList.remove('over'); stage.drag(false); paintStage() };
['dragenter','dragover'].forEach(t=>addEventListener(t,dragOn));
['dragleave','drop'].forEach(t=>addEventListener(t,e=>{ if(t==='drop'||e.target===document.documentElement||!e.relatedTarget) dragOff() }));
addEventListener('drop',dragOff,true);                 // faza przechwytywania: zawsze zdejmij podświetlenie
addEventListener('drop',e=>{ e.preventDefault(); if(window.pywebview){ stage.pulse(); poll(); return } handleFiles([...(e.dataTransfer?.files||[])]) });   // okno natywne: pliki obsługuje Python (zna ścieżki)
$('#file').onchange=e=>{ const fs=[...e.target.files]; e.target.value=''; handleFiles(fs) };
async function handleFiles(files){
  const paths=[];
  for(const f of files){
    const p=f.pywebviewFullPath||f.path; if(p){ paths.push(p); continue }
    $('#up').textContent='Kopiuję '+f.name+'…';                // przeglądarka: wyślij na serwer lokalny
    try{ const r=await fetch('/api/upload?name='+encodeURIComponent(f.name),{method:'POST',headers:{'X-Token':TOKEN},body:f}).then(r=>r.json());
      if(r.path) paths.push(r.path); else toast('Nie udało się wgrać pliku '+f.name) }
    catch{ toast('Nie udało się wgrać pliku '+f.name) }
    finally{ $('#up').textContent='' }
  }
  start(paths);
}

/* teksty na scenie zależą od tego, co się dzieje */
const stageText={mode:'idle',name:'',stage:''};
function scramble(el,text){            // litery „dekodują się” od lewej
  if(el.dataset.t===text) return; el.dataset.t=text;
  if(RM){ el.textContent=text; return }
  const A='ąćęłńóśźżabcdefghijklmnoprstuwyz', t0=performance.now();
  (function f(t){ if(el.dataset.t!==text) return; const k=Math.min(1,(t-t0)/420), n=Math.floor(text.length*k); let o=text.slice(0,n);
    for(let i=n;i<text.length;i++) o+=text[i]===' '?' ':A[Math.random()*A.length|0];
    el.textContent=k<1?o:text; if(k<1) requestAnimationFrame(f) })(t0);
}
function paintStage(){
  const h=$('#st-h'), p=$('#st-p'), lbl=pickB.querySelector('span');
  if(drop.classList.contains('over')){ scramble(h,'Puść, żeby dodać'); setT(p,'Nagranie trafi na koniec kolejki.'); return }
  if(stageText.mode==='work'){ scramble(h,'Przetwarzam '+stageText.name); setT(p,stageText.stage+'. Kolejne nagrania możesz dodać już teraz, poczekają w kolejce.'); setT(lbl,'Dodaj pliki'); return }
  scramble(h,'Upuść nagranie'); setT(p,'MP4, MOV, MKV, M4A lub WAV. Możesz dodać kilka plików naraz.'); setT(lbl,'Wybierz pliki');
}

/* ───────── zegar timecode ───────── */
let clockBase=null, clockOn=false;
const clockEl=$('#tc'), digitCols=[], frEls=[];
'00:00:00:00'.split('').forEach((ch,i)=>{
  if(ch===':'){ const c=document.createElement('span'); c.className='cl'; c.textContent=':'; clockEl.append(c) }
  else if(i>=9){ const f=document.createElement('span'); f.className='fr'; f.textContent='0'; clockEl.append(f); frEls.push(f) }   // klatki zmieniają się za szybko, żeby je obracać
  else { const d=document.createElement('span'); d.className='dg'; d.innerHTML='<span class="col">'+[0,1,2,3,4,5,6,7,8,9].map(n=>`<i>${n}</i>`).join('')+'</span>'; clockEl.append(d); digitCols.push({col:d.firstChild,v:0}) }
});
function setClock(str){ const d=str.replace(/:/g,''); digitCols.forEach((c,i)=>{ const v=+d[i]; if(v!==c.v){ c.v=v; c.col.style.transform=`translateY(${-v}em)` } }); frEls.forEach((f,i)=>setT(f,d[6+i])) }   // klatki: tekst tylko przy zmianie (dawniej co klatkę ekranu)
G.onFrame(()=>{ if(clockOn) setClock(tc((performance.now()-clockBase)/1000)) });

/* ───────── render zadań (aktualizujemy istniejące węzły, nic nie miga) ───────── */
let synced=false;
function syncOpts(o){
  Object.assign(opts,o);
  $$('.seg').forEach(seg=>{ const key=seg.dataset.key;
    seg.querySelectorAll('button:not(.fixed)').forEach(b=>{
      if(seg.dataset.multi) b.setAttribute('aria-pressed',String(!!opts[b.dataset.v]));
      else b.setAttribute('aria-pressed',String(String(opts[key])===b.dataset.v));
    }); place(seg,true) });
}
function tween(el,to){
  if(el.dataset.v===String(to)) return;
  const from=+el.dataset.v||0, first=el.dataset.v===undefined; el.dataset.v=to; const id=el._tw=(el._tw||0)+1;
  if(!first&&to>from&&!RM){ el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump') }   // licznik „podskakuje”, gdy przybywa gotowych
  if(RM||from===to||first){ el.textContent=to; return }
  const t0=performance.now(); (function f(t){ if(id!==el._tw) return; const k=Math.min(1,(t-t0)/600); el.textContent=Math.round(from+(to-from)*(1-Math.pow(1-k,3))); if(k<1) requestAnimationFrame(f) })(t0);
}
const CHECK='<svg class="ck" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5l3.2 3.2L13 4.8"/></svg>';
function flashBtn(b,txt){
  if(b.dataset.busy) return; b.dataset.busy=1; const old=b.innerHTML.replace(/<span class="rip"[^>]*><\/span>/g,'');
  b.innerHTML=CHECK+'<span></span>'; b.lastElementChild.textContent=txt;
  setTimeout(()=>{ b.innerHTML=old; delete b.dataset.busy },1700);
}
function countTo(el,N){
  if(RM){ el.textContent='gotowe w '+N+' s'; return }
  const t0=performance.now(); (function f(t){ const k=Math.min(1,(t-t0)/850); el.textContent='gotowe w '+Math.round(N*(1-Math.pow(1-k,3)))+' s'; if(k<1) requestAnimationFrame(f) })(t0);
}

function render(state){
  if(!synced&&state.opts){ synced=true; syncOpts(state.opts) }
  const g=state.gpu, chip=$('#gpu');
  setT(chip.querySelector('.gname'),g.name?g.name.replace(/^NVIDIA\s+/,'').replace(/^GeForce\s+/,'').replace(/\s+Laptop GPU/,' Laptop')+' · wolne '+(g.free_mb/1024).toFixed(1)+' GB':'bez karty NVIDIA (CPU)');
  const vr=chip.querySelector('.vram'); setAttr(vr,'hidden',!g.name); setP(vr.firstElementChild,'--v',Math.min(100,g.free_mb/(g.total_mb||8192)*100).toFixed(0)+'%');
  chip.classList.toggle('warn',!g.name||g.free_mb<3500);
  const em=$('#empty'), gone=state.jobs.length>0;
  if(!render.once){ render.once=true;    // przy starcie z zadaniami pusty stan znika od razu: zwijanie wysokości (0,55 s) przeliczało układ całej strony w każdej klatce, w trakcie animacji wejścia
    em.classList.add('still'); requestAnimationFrame(()=>requestAnimationFrame(()=>em.classList.remove('still'))) }
  em.classList.toggle('gone',gone);
  setP($('#count'),'opacity',state.jobs.length?'1':'0');
  tween($('#c1'),state.jobs.filter(j=>j.status==='done').length); tween($('#c2'),state.jobs.length);
  const running=state.jobs.find(j=>j.status==='running');
  if(running){ const el=running.elapsed; if(!clockOn) clockBase=performance.now()-el*1000; else clockBase+=(performance.now()-el*1000-clockBase)*.2;
    clockOn=true; $('#clock').classList.add('live') } else { clockOn=false; $('#clock').classList.remove('live') }
  document.body.classList.toggle('busy',!!running); bgfx.busy(!!running);
  setAttr(document,'title',running?Math.round(running.progress*100)+'% · TSPol':'TSPol');
  $('#st-h').classList.toggle('shimmer',!!running&&!RM&&!drop.classList.contains('over'));
  if(running){ stageText.mode='work'; stageText.name=running.name; stageText.stage=(STAGES.find(s=>s[0]===running.stage)||[0,'Pracuję'])[1]; stage.work({f:running.progress,dur:running.duration||0}) }
  else { stageText.mode='idle'; if(stage.work(null)) stage.done() }
  paintStage();
  const seen=new Set(); let qn=0;
  state.jobs.forEach(j=>{ seen.add(j.id); if(j.status==='queued') j.qpos=++qn; let n=nodes.get(j.id); if(!n){ n=mk(j); nodes.set(j.id,n); jobsEl.append(n.el) } upd(n,j) });
  for(const [id,n] of nodes) if(!seen.has(id)){ nodes.delete(id); const e=n.el; e.style.height=e.offsetHeight+'px'; void e.offsetWidth; e.classList.add('leave'); setTimeout(()=>e.remove(),RM?0:460) }
  const tbar=$('#topbar'); tbar.classList.toggle('on',!!running);
  if(running){ setP(tbar,'transform',`scaleX(${running.progress})`); tbar.dataset.w=1 }
  else if(tbar.dataset.w){ delete tbar.dataset.w; if(!state.jobs.some(j=>j.status==='error')) tbar.style.transform='scaleX(1)'; setTimeout(()=>{ if(!tbar.classList.contains('on')) tbar.style.transform='scaleX(0)' },900) }
}

const ICON_VIDEO='<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="13" height="14" rx="3"/><path d="M16 10l5-3v10l-5-3"/></svg>';
const ICON_AUDIO='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 10v4M8 7v10M12 4v16M16 8v8M20 11v2"/></svg>';
const ICON_X='<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>';
function mk(j){
  const el=document.createElement('article'); el.className='tile lit job'+(synced?' enter':'');
  el.innerHTML=`
   <div class="job-top"><span class="kind">${AUDIO_EXT.test(j.name)?ICON_AUDIO:ICON_VIDEO}</span>
     <div class="job-id"><div class="job-name"></div><div class="job-sub"></div></div>
     <div class="job-meta"><span class="pill dur"></span><span class="pill st"></span><button type="button" class="x" title="Usuń z listy" aria-label="Usuń z listy">${ICON_X}</button></div></div>
   <div class="pipe">${STAGES.map(s=>`<div class="ps" data-s="${s[0]}"><div class="tr"><i></i></div><span>${s[1]}</span></div>`).join('')}</div>
   <div class="msg"><span class="mt"></span><span class="eta"></span></div>
   <div class="result">
     <div class="lanes"><i class="lcur"></i></div>
     <div class="tools"><label class="search"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg><input type="search" placeholder="Szukaj w transkrypcie" aria-label="Szukaj w transkrypcie"><span class="hits"></span></label></div>
     <div class="lines"></div>
     <div class="hint">Kliknij wiersz, żeby go skopiować. Najedź na tor mówcy, żeby przejść do tego miejsca. Nazwy mówców zmienisz w polach po lewej.</div>
     <div class="acts"><button type="button" class="btn sm save" disabled>Zapisz nazwy mówców</button><button type="button" class="btn sm ghost open">Otwórz folder</button><button type="button" class="btn sm ghost copy">Kopiuj TXT</button><span class="grow"></span><span class="files"></span></div>
   </div>`;
  const n={el,done:false,j,was:null,stStart:{}};
  el.querySelector('.x').onclick=()=>api('remove',{id:j.id}).then(()=>poll());
  el.querySelector('.open').onclick=()=>api('reveal',{id:j.id});
  el.querySelector('.copy').onclick=async e=>{ const b=e.currentTarget; try{ const r=await api('txt/'+j.id); await navigator.clipboard.writeText(r.text); flashBtn(b,'Skopiowano'); toast('Skopiowano cały transkrypt') }catch{ toast('Nie udało się skopiować') } };
  el.querySelector('.save').onclick=async()=>{
    const names={}; el.querySelectorAll('.lname input').forEach(i=>names[i.dataset.id]=i.value.trim()||i.placeholder);
    const r=await api('rename',{id:j.id,names}).catch(()=>({}));
    if(r.ok){ n.orig=names; markDirty(n); flashBtn(el.querySelector('.save'),'Zapisano'); toast('Zapisano nazwy w plikach TXT i SRT') } else toast('Nie udało się zapisać nazw');
  };
  return n;
}
function stageFill(n,j){            // wypełnienie każdego odcinka toru: etap zakończony = pełny, bieżący = jego część postępu
  const order=STAGES.map(s=>s[0]), idx=j.status==='done'?4:order.indexOf(j.stage);
  if(j.status==='running'&&!(j.stage in n.stStart)) n.stStart[j.stage]=j.progress;
  n.el.querySelectorAll('.ps').forEach((s,i)=>{
    let f=i<idx?1:0;
    if(i===idx&&j.status==='running'){ const a=n.stStart[j.stage]||0, b=STAGE_END[j.stage]||1; f=Math.max(.04,Math.min(1,(j.progress-a)/Math.max(.01,b-a))) }
    const fail=j.status==='error'&&i===idx; if(fail) f=1;           // etap, na którym zadanie przerwał błąd
    s.classList.toggle('done',i<idx); s.classList.toggle('now',i===idx&&j.status==='running'); s.classList.toggle('fail',fail);
    setP(s.querySelector('i'),'--f',f.toFixed(3));
  });
}
function upd(n,j){
  const el=n.el; n.j=j;
  const nameEl=el.querySelector('.job-name'); setT(nameEl,j.name); setAttr(nameEl,'title',j.path);
  setT(el.querySelector('.dur'),j.duration?mm(j.duration):'—');
  ['queued','running','done','error'].forEach(s=>el.classList.toggle(s,j.status===s));
  const st=el.querySelector('.st'), sub=el.querySelector('.job-sub');
  if(j.status==='done'){
    if(n.was!=='done'){ st.innerHTML=CHECK.replace('class="ck"','')+'<span></span>'; n.cnt=n.was==='running'?performance.now()+900:0; if(n.was==='running') countTo(st.lastElementChild,Math.round(j.elapsed)) }
    if(performance.now()>(n.cnt||0)) setT(st.lastElementChild,'gotowe w '+Math.round(j.elapsed)+' s');
    const ns=(j.speakers||[]).length; setT(sub,`${ns} ${ns===1?'mówca':ns<5?'mówców':'mówców'} · ${(j.lines||[]).length} wierszy · ${j.path}`);
  } else {
    setT(st,{queued:'w kolejce',running:Math.round(j.progress*100)+'%',error:'błąd'}[j.status]);
    setT(sub,j.status==='queued'?`czeka w kolejce, pozycja ${j.qpos}`:j.path);
  }
  setAttr(st,'className','pill st '+(j.status==='done'?'ok':j.status==='error'?'err':j.status==='running'?'run':''));
  const sx=j.stats; setAttr(st,'title',sx?`audio ${sx.audio_s} s · model ${sx.model_load_s} s · rozpoznawanie mowy ${sx.asr_s} s · razem ${sx.total_before_save_s} s`:'');
  stageFill(n,j);
  const msg=el.querySelector('.msg'); setT(msg.querySelector('.mt'),j.message||''); msg.classList.toggle('err',j.status==='error');
  const eta=msg.querySelector('.eta');
  if(j.status==='running'&&j.progress>.08&&j.elapsed>3){ const left=j.elapsed/j.progress*(1-j.progress); setT(eta,'jeszcze ok. '+(left<60?Math.max(1,Math.round(left))+' s':Math.round(left/60)+' min')) } else setT(eta,'');
  if(j.status==='error'&&!msg.querySelector('.retry')){
    const b=document.createElement('button'); b.type='button'; b.className='btn sm ghost retry'; b.textContent='Spróbuj ponownie';
    b.onclick=async()=>{ const r=await api('jobs',{paths:[j.path],options:opts}).catch(()=>({})); if(r.ids&&r.ids.length){ api('remove',{id:j.id}); poll() } else toast('Tego pliku już nie ma. Dodaj nagranie jeszcze raz.') };
    eta.after(b);
  }
  if(j.status==='done'&&!n.done){
    n.done=true;
    /* wyniki zadań gotowych już przy starcie budujemy w wolnej chwili: setki wierszy to długie zadanie, które przy starcie
       trafiało w środek animacji wejścia. Świeżo skończone zadanie wypełniamy od razu. */
    const go=()=>{ fill(n,j); el.classList.add('filled') };
    if(n.was===null&&window.requestIdleCallback) requestIdleCallback(go,{timeout:2200}); else go();
    if(n.was==='running'){                // szczyt: koniec zadania
      el.classList.remove('enter'); el.classList.add('just'); setTimeout(()=>el.classList.remove('just'),1700); toast('Gotowe: '+j.name);
      const [x,y]=center(st); const cols=(j.speakers||[]).map(s=>spkColor(COLORS[(s.id-1)%6]));
      fx.burst(x,y,cols.length?[accHex(),...cols]:undefined);
      const [cx,cy]=center(el); (cols.length?cols:[accHex()]).slice(0,4).forEach((c,i)=>setTimeout(()=>bgfx.pulse(cx,cy,hexRGB(c),1.2),i*160));
    }
  }
  n.was=j.status;
}

/* ───────── wynik: tory mówców, wyszukiwarka, wiersze ───────── */
const fold=s=>{ let o=''; for(const ch of s){ let f=ch.toLowerCase(); f=f==='ł'?'l':f.normalize('NFD').replace(/\p{M}/gu,''); o+=f.length===1?f:ch.toLowerCase() } return o };   // „ą”→„a”, indeksy znaków bez zmian
function markDirty(n){
  const b=n.el.querySelector('.save'), cur={}; n.el.querySelectorAll('.lname input').forEach(i=>cur[i.dataset.id]=i.value.trim()||i.placeholder);
  const dirty=Object.keys(cur).some(k=>cur[k]!==(n.orig||{})[k]);
  b.disabled=!dirty; if(dirty) b.dataset.dirty=1; else delete b.dataset.dirty;
}
function fill(n,j){
  const el=n.el, tot=j.duration||Math.max(1,...j.lines.map(l=>l.end)), spk=j.speakers||[], res=el.querySelector('.result');
  const lanes=el.querySelector('.lanes'), lines=el.querySelector('.lines');
  if(!j.lines.length){                       // nagranie bez mowy: powiedz to wprost zamiast pustego wyniku
    lanes.style.display='none'; el.querySelector('.tools').style.display='none'; el.querySelector('.hint').style.display='none';
    lines.innerHTML='<div class="none">Nie wykryto mowy w tym nagraniu. Sprawdź, czy ma ścieżkę audio z głosem.</div>';
    el.querySelector('.save').style.display='none'; el.querySelector('.copy').style.display='none';
    return;
  }
  const nm=Object.fromEntries(spk.map(s=>[s.id,s.name])), total=spk.reduce((a,s)=>a+s.seconds,0)||1;
  const color=id=>`var(${COLORS[(id-1)%6]})`;
  n.orig=Object.fromEntries(spk.map(s=>[String(s.id),s.name]));
  /* tory mówców: odcinki rysowane raz na płótnie (zmiana tylko przy zmianie rozmiaru lub motywu), najechany odcinek to jeden element
     .lsel na tor. Dawniej każdy odcinek był osobnym elementem z własną warstwą malowania: przy ~1500 odcinkach każda klatka z jakąkolwiek
     zmianą przemalowywała i składała je wszystkie (~9 ms), a jazda po torze spadała do ~35 kl./s. */
  lanes.innerHTML='<i class="lcur" aria-hidden="true"><b></b></i>'+spk.map((s,li)=>`<div class="lane" data-s="${s.id}" style="--c:${color(s.id)};--li:${li}">
     <label class="lname"><b></b><input data-id="${s.id}" value="${esc(s.name)}" placeholder="Mówca ${s.id}" aria-label="Nazwa mówcy ${s.id}" spellcheck="false"><svg class="pen" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20l1-4L16 5l3 3L8 19z"/></svg></label>
     <div class="ltrack"><canvas aria-hidden="true"></canvas><i class="lsel"></i></div>
     <div class="lstat"><b>${mm(s.seconds)}</b>${Math.round(s.seconds/total*100)}%</div></div>`).join('');
  const segBy={}; j.segments.forEach((g,k)=>{ (segBy[g.speaker]=segBy[g.speaker]||[]).push({s:g.start,e:Math.max(g.end,g.start+.05),k}) });
  for(const a of Object.values(segBy)) a.sort((x,y)=>x.s-y.s);
  // odcinek mówcy pod czasem t (wyszukiwanie binarne); tol = pół piksela w sekundach, bo najkrótsze odcinki rysujemy na min. 2 px
  const segAt=(sp,t,tol)=>{ const a=segBy[sp]||[]; let lo=0,hi=a.length-1; while(lo<=hi){ const m=(lo+hi)>>1; if(a[m].e+tol<t) lo=m+1; else if(a[m].s-tol>t) hi=m-1; else return a[m] } return null };
  const drawLanes=()=>{ const dpr=Math.min(2,devicePixelRatio||1);
    lanes.querySelectorAll('.lane').forEach(ln=>{ const cv=ln.querySelector('canvas'), W=cv.clientWidth, H=cv.clientHeight; if(!W||!H) return;
      const pw=Math.round(W*dpr), ph=Math.round(H*dpr); if(cv.width!==pw||cv.height!==ph){ cv.width=pw; cv.height=ph }
      const g=cv.getContext('2d'), sp=+ln.dataset.s; g.setTransform(dpr,0,0,dpr,0,0); g.clearRect(0,0,W,H);
      g.fillStyle=spkColor(COLORS[(sp-1)%6]); g.globalAlpha=.88; g.beginPath();
      for(const a of segBy[sp]||[]){ const x=a.s/tot*W, w=Math.max(2,(a.e-a.s)/tot*W); g.roundRect(x,3,w,H-6,Math.min(4,w/2)) }
      g.fill() }) };
  lanes._draw=drawLanes; new ResizeObserver(drawLanes).observe(lanes);
  const stamp=l=>j.fps?tcf(l.start,j.fps):tc3(l.start);
  /* wiersze w blokach po CH: content-visibility siedzi na bloku, nie na wierszu. Przy godzinnym nagraniu (~1500 wierszy) przeglądarka
     w każdej klatce sprawdzała widoczność każdego wiersza osobno: ~4,6 ms na klatkę nawet w spoczynku (tło WebGL rysuje się co klatkę),
     a jazda po torze spadała do ~15 kl./s. Bloków jest ~30, poza widokiem dalej nie są układane ani malowane. */
  const CH=50, row=(l,k)=>`<div class="ln${k<16?' a':''}" data-k="${k}" data-s="${l.speaker}" title="Kliknij, żeby skopiować wiersz" style="--k:${k};--c:${color(l.speaker)}"><time>${stamp(l)}</time><div class="who">${esc(nm[l.speaker]||'')}</div><span>${esc(l.text)}</span></div>`;
  let html=''; for(let c=0;c<j.lines.length;c+=CH){ const part=j.lines.slice(c,c+CH); html+=`<div class="lch" style="contain-intrinsic-size:auto ${part.length*38}px">${part.map((l,i)=>row(l,c+i)).join('')}</div>` }
  lines.innerHTML=html;
  el.querySelector('.files').textContent=j.outputs.map(p=>p.split(/[\\/]/).pop()).join('  ·  ');
  const chunks=[...lines.children], rows=[...lines.querySelectorAll('.ln')], texts=j.lines.map(l=>l.text), folded=texts.map(fold);

  // nazwy mówców: podgląd na żywo w transkrypcie, zapis tylko po zmianie
  lanes.addEventListener('input',e=>{ const i=e.target.closest('.lname input'); if(!i) return;
    const v=i.value.trim()||i.placeholder; rows.forEach(r=>{ if(r.dataset.s===i.dataset.id) r.querySelector('.who').textContent=v }); markDirty(n) });
  lanes.addEventListener('keydown',e=>{ if(e.key==='Enter'&&e.target.matches('.lname input')){ e.preventDefault(); const b=el.querySelector('.save'); if(!b.disabled) b.click(); e.target.blur() } });

  // najazd na mówcę wygasza resztę
  let focused=null;
  const focus=s=>{ if(focused===s) return; focused=s;
    if(s==null){ delete res.dataset.focus; lanes.querySelectorAll('.lane.f').forEach(x=>x.classList.remove('f')); rows.forEach(r=>r.classList.remove('f')); return }
    res.dataset.focus=s; lanes.querySelectorAll('.lane').forEach(x=>x.classList.toggle('f',x.dataset.s===s)); rows.forEach(r=>r.classList.toggle('f',r.dataset.s===s)) };
  lanes.addEventListener('pointerover',e=>{ const ln=e.target.closest('.lname'); if(ln) focus(ln.closest('.lane').dataset.s) });
  lanes.addEventListener('pointerout',e=>{ if(e.target.closest('.lname')&&!(e.relatedTarget&&e.relatedTarget.closest&&e.relatedTarget.closest('.lname'))) focus(null) });

  // tor czasu: kursor z timecode, podświetlenie wiersza z tego momentu, przewinięcie listy
  const cur=lanes.querySelector('.lcur'), curT=cur.firstChild.appendChild(document.createTextNode('')); let curRow=null, onSeg=null, lp=null, lraf=0;
  /* wiersz pod kursorem: kursor i timecode jadą w każdej klatce, ale podświetlenie wiersza i przewinięcie listy najwyżej ~14×/s
     (pierwsza zmiana od razu, ostatnia zawsze dojeżdża). Przy szybkiej jeździe wiersz zmieniał się prawie w każdej klatce, a każda
     zmiana to przebudowa paska wiersza, przejścia kolorów i odblokowanie wierszy content-visibility: połowa klatek przy 144 Hz spóźniona */
  /* lista dojeżdża do wiersza dopiero, gdy kursor przystanie (~140 ms bez zmiany wiersza): przy szybkiej jeździe przez godzinną rozmowę
     każde przewinięcie odsłaniało nowy blok wierszy do ułożenia (klatki po 15–17 ms), a lista latająca w tę i z powrotem tylko przeszkadza */
  let wantK=-1, hlTmr=0, hlAt=0, folTmr=0;
  const applyHl=()=>{ hlTmr=0; hlAt=performance.now(); if(wantK<0) return; hl(wantK); const k=wantK; clearTimeout(folTmr); folTmr=setTimeout(()=>{ folTmr=0; if(wantK===k) scrollTo(k,true) },140) };
  const hl=k=>{ const r=k==null?null:rows[k]; if(r===curRow) return; if(curRow) curRow.classList.remove('hl'); curRow=r; if(curRow) curRow.classList.add('hl') };
  // wiersz w chwili t albo najbliższy (wyszukiwanie binarne po początkach; dawniej przegląd wszystkich wierszy w każdej klatce)
  const lineAt=t=>{ const L=j.lines; let lo=0,hi=L.length-1; while(lo<hi){ const m=(lo+hi+1)>>1; if(L[m].start<=t) lo=m; else hi=m-1 }
    const a=L[lo], b=L[lo+1], da=t<a.start?a.start-t:t>a.end?t-a.end:0; return b&&b.start-t<da?lo+1:lo };
  /* soft (najazd na tor): przewijamy listę tylko, gdy wiersz wyjdzie ze środkowego pasa widoku. Dawniej każde przejście na inny wiersz
     centrowało listę, więc przy jeździe kursorem lista przewijała się bez przerwy, a wiersze z content-visibility odblokowywały się
     klatka po klatce (style i układ ~2–3 ms na klatkę, połowa klatek przy 144 Hz spóźniona) */
  const scrollTo=(k,soft)=>{ const r=rows[k]; if(r.classList.contains('hide')) return;   // ukryty przez wyszukiwarkę: nie ma dokąd przewijać
    // pozycja względem treści listy z prostokątów (wiersz siedzi w bloku z contain, więc offsetTop nie musi liczyć się od listy)
    const rr=r.getBoundingClientRect(), lb=lines.getBoundingClientRect(), v=lines.scrollTop, top=rr.top-lb.top-lines.clientTop+v, h=rr.height, ch=lines.clientHeight;
    if(soft&&top>=v+ch*.18&&top+h<=v+ch*.82) return;
    // daleki skok (np. z początku na koniec godzinnej rozmowy): od razu w pobliże, płynnie tylko ostatni ekran
    // (płynne przewinięcie o dziesiątki tysięcy pikseli trwało ~1,6 s)
    const to=top-ch/2+h/2; if(!RM&&Math.abs(to-v)>ch*2) lines.scrollTo({top:to-Math.sign(to-v)*ch,behavior:'instant'});   // CSS ma scroll-behavior:smooth
    lines.scrollTo({top:to,behavior:RM?'auto':'smooth'}) };
  /* ruch po torze: zdarzenie tylko zapamiętuje pozycję, praca raz na klatkę (najpierw pomiary, potem zapisy), a klasy, tekst
     i przewijanie listy zmieniamy tylko wtedy, gdy zmienił się wiersz lub odcinek (dawniej ~88% wątku głównego przy ruchu myszą) */
  lanes.addEventListener('pointermove',e=>{ lp={x:e.clientX,tr:e.target.closest('.ltrack')}; if(!lraf) lraf=requestAnimationFrame(trackFrame) });
  lanes.addEventListener('pointerenter',()=>{ lanes._re=-1; lanes.querySelectorAll('.ltrack').forEach(x=>x._re=-1) });   // wejście: zmierz świeżo
  /* tryb jazdy po torze (.scrub): wiersze i odcinki przełączają się bez przejść CSS. Każde przejście to kilkanaście klatek animacji
     na wątku głównym, a przy jeździe zmieniają się co chwilę (pomiar: ~3 ms na klatkę zamiast ~1 ms). Ruch daje kursor z timecode'em. */
  let scrub=false;
  const setScrub=on=>{ if(scrub===on) return; scrub=on; lanes.classList.toggle('hover',on); res.classList.toggle('scrub',on) };
  let onSel=null;
  const segOff=()=>{ if(onSel){ onSel.classList.remove('on'); onSel=null } onSeg=null; hideTip() };
  function trackFrame(){
    lraf=0; const q=lp; if(!q) return;
    if(!q.tr){ setScrub(false); segOff(); return }
    const r=rectOf(q.tr), lr=rectOf(lanes), t=Math.min(1,Math.max(0,(q.x-r.left)/r.width))*tot;
    setScrub(true); cur.style.transform=`translateX(${(q.x-lr.left).toFixed(1)}px)`;
    const s=stamp({start:t}); if(curT.data!==s) curT.data=s;
    const k=lineAt(t); if(k!==wantK){ wantK=k; if(!hlTmr) hlTmr=setTimeout(applyHl,Math.max(0,70-(performance.now()-hlAt))) }
    // dymek stoi nad środkiem odcinka i zmienia się tylko przy przejściu na inny odcinek (nie goni kursora: spokojniej i bez zapisu w każdej klatce)
    const sp=+q.tr.parentNode.dataset.s, seg=segAt(sp,t,tot/r.width);
    if(seg!==onSeg){ segOff(); onSeg=seg;
      if(seg){ const sel=q.tr.lastElementChild, g=j.segments[seg.k], i=lanes.querySelector(`.lname input[data-id="${sp}"]`);
        sel.style.left=(seg.s/tot*100).toFixed(4)+'%'; sel.style.width=`max(2px,${((seg.e-seg.s)/tot*100).toFixed(4)}%)`; sel.classList.add('on'); onSel=sel;
        const cx=Math.min(r.right,Math.max(r.left,r.left+(seg.s+seg.e)/2/tot*r.width));
        showTip(cx,lr.top,color(sp),(i&&(i.value.trim()||i.placeholder))||'',mm(g.start)+'–'+mm(g.end)) } }
  }
  lanes.addEventListener('pointerleave',()=>{ lp=null; cancelAnimationFrame(lraf); lraf=0; setScrub(false); clearTimeout(hlTmr); clearTimeout(folTmr); hlTmr=folTmr=0; wantK=-1; hl(null); segOff() });
  lanes.addEventListener('click',e=>{ const tr=e.target.closest('.ltrack'); if(!tr) return; const r=tr.getBoundingClientRect(), k=lineAt((e.clientX-r.left)/r.width*tot);
    scrollTo(k); const row=rows[k]; row.classList.remove('copied'); void row.offsetWidth; row.classList.add('copied') });

  // wyszukiwarka: bez rozróżniania wielkości liter i polskich znaków, z podświetleniem trafień
  /* przy wyszukiwaniu bloki są zwykłe (.q): ukryty blok pamiętałby wysokość sprzed filtrowania i w liście zostałyby dziury.
     Bloki bez trafień znikają w całości. Po wyczyszczeniu lista układa się raz w całości (świeże wysokości bloków) i wraca do pomijania. */
  const sIn=el.querySelector('.search input'), hits=el.querySelector('.hits'), marked=new Set();
  let qOff=0;
  sIn.addEventListener('input',()=>{
    const q=fold(sIn.value.trim()); let cnt=0, first=-1;
    cancelAnimationFrame(qOff); if(q) lines.classList.add('q');
    rows.forEach((r,k)=>{
      if(!q){ r.classList.remove('hide'); if(marked.has(k)){ r.querySelector('span').textContent=texts[k] } return }
      let at=folded[k].indexOf(q); if(at<0){ r.classList.add('hide'); return }
      r.classList.remove('hide'); cnt++; if(first<0) first=k;
      let h='', from=0; while(at>=0){ h+=esc(texts[k].slice(from,at))+'<mark>'+esc(texts[k].slice(at,at+q.length))+'</mark>'; from=at+q.length; at=folded[k].indexOf(q,from) }
      r.querySelector('span').innerHTML=h+esc(texts[k].slice(from)); marked.add(k) });
    if(!q) marked.clear();
    chunks.forEach((c,i)=>{ let any=!q; if(q) for(let k=i*CH;k<Math.min(rows.length,(i+1)*CH);k++) if(!rows[k].classList.contains('hide')){ any=true; break } c.classList.toggle('hide',!any) });
    if(!q&&lines.classList.contains('q')) qOff=requestAnimationFrame(()=>{ qOff=requestAnimationFrame(()=>lines.classList.remove('q')) });
    hits.textContent=q?(cnt?cnt+' z '+rows.length:'brak'):''; hits.classList.toggle('none',!!q&&!cnt);
    if(first>=0) lines.scrollTo({top:0});
  });

  // klik w wiersz kopiuje „[timecode] Mówca: tekst”
  lines.addEventListener('click',async e=>{ const ln=e.target.closest('.ln'); if(!ln) return; const l=j.lines[+ln.dataset.k];
    const inp=lanes.querySelector(`.lname input[data-id="${l.speaker}"]`), who=inp?(inp.value.trim()||inp.placeholder):nm[l.speaker];
    try{ await navigator.clipboard.writeText(`[${stamp(l)}] ${who}: ${l.text}`); ln.classList.remove('copied'); void ln.offsetWidth; ln.classList.add('copied'); toast('Skopiowano wiersz') }catch{ toast('Nie udało się skopiować wiersza') } });
  markDirty(n);
}

/* ───────── odpytywanie serwera ───────── */
let timer=null;
async function poll(){
  clearTimeout(timer);
  try{ const st=await api('state'); render(st); const busy=st.jobs.some(j=>j.status==='running'||j.status==='queued'); timer=setTimeout(poll,busy?400:2000) }
  catch{ timer=setTimeout(poll,2500) }
}
poll();
})();
