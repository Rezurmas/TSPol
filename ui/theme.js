/* TSPol: motywy kolorystyczne.
   Ładowany synchronicznie w <head>, zanim cokolwiek się narysuje, więc zapamiętany motyw jest od pierwszej klatki (bez mignięcia).
   Kolory liczone w OKLCH (percepcyjnie równa jasność, jak w systemie motywów Lineara): każdy motyw to tylko odcień tła,
   kolor akcentu i drugi odcień do poświat. Z tego wyliczamy wszystkie powierzchnie, linie i teksty o stałym kontraście. */
(function(){
  'use strict';
  // ── OKLCH → sRGB (Björn Ottosson), z przycięciem chromy do gamutu, żeby odcień się nie przesuwał
  function oklabToLinear(L,a,b){
    const l_=L+.3963377774*a+.2158037573*b, m_=L-.1055613458*a-.0638541728*b, s_=L-.0894841775*a-1.291485548*b;
    const l=l_*l_*l_, m=m_*m_*m_, s=s_*s_*s_;
    return [4.0767416621*l-3.3077115913*m+.2309699292*s, -1.2684380046*l+2.6097574011*m-.3413193965*s, -.0041960863*l-.7034186147*m+1.707614701*s];
  }
  const gam=v=>v<=.0031308?12.92*v:1.055*Math.pow(v,1/2.4)-.055;
  const inG=c=>c.every(v=>v>=-1e-4&&v<=1.0001);
  function oklch(L,C,h){
    const hr=h*Math.PI/180; let lo=0, hi=C, lin=oklabToLinear(L,C*Math.cos(hr),C*Math.sin(hr));
    if(!inG(lin)){ for(let i=0;i<18;i++){ const m=(lo+hi)/2, t=oklabToLinear(L,m*Math.cos(hr),m*Math.sin(hr)); if(inG(t)){lo=m;lin=t}else hi=m } }
    return lin.map(v=>Math.round(Math.min(1,Math.max(0,gam(v)))*255));
  }
  const hex=c=>'#'+c.map(v=>v.toString(16).padStart(2,'0')).join('');

  // ── palety: h = odcień tła (bardzo lekki), ac = akcent [L,C,h], a2 = odcień drugiej poświaty
  const THEMES=[
    {id:'bursztyn', name:'Bursztyn', h:255, ac:[.83,.155,72],  a2:250},
    {id:'lod',      name:'Lód',      h:240, ac:[.81,.125,232], a2:295},
    {id:'fiolet',   name:'Fiolet',   h:290, ac:[.76,.150,296], a2:350},
    {id:'szmaragd', name:'Szmaragd', h:175, ac:[.84,.150,163], a2:235},
    {id:'zachod',   name:'Zachód',   h:20,  ac:[.75,.160,14],  a2:70},
    {id:'limonka',  name:'Limonka',  h:140, ac:[.91,.190,125], a2:190},
    {id:'roz',      name:'Róż',      h:330, ac:[.79,.140,348], a2:285},
    {id:'mono',     name:'Mono',     h:270, ac:[.95,0,0],      a2:260, gray:1},
  ];
  const custom=hue=>({id:'wlasny', name:'Własny', h:hue, ac:[.8,.15,hue], a2:(hue+150)%360});

  function build(t){
    const H=t.h, c=t.gray?.004:.013;
    const S=(L,k=1)=>hex(oklch(L,c*k,H));
    const [aL,aC,aH]=t.ac, acc=oklch(aL,aC,aH), acc2=oklch(.78,t.gray?.02:.13,t.a2);
    return {
      id:t.id,
      css:{
        '--bg':S(.165), '--bg2':S(.145), '--s1':S(.2), '--s2':S(.232), '--s3':S(.268), '--s4':S(.31),
        '--line':S(.305,1.1), '--line-hi':S(.39,1.1), '--wave':S(.47,1.2),
        '--text':S(.965,.4), '--dim':S(.79,.8), '--faint':S(.68,1),
        '--amber':hex(acc), '--amber-deep':hex(oklch(aL-.11,aC,aH)), '--amber-hi':hex(oklch(Math.min(.97,aL+.08),aC*.7,aH)),
        '--amber-ink':hex(oklch(.21,t.gray?0:.06,aH)),
        '--acc':acc.join(','), '--acc2':acc2.join(','),
        '--bgc':oklch(.165,c,H).join(','),
      },
      gl:{ bg:oklch(.165,c,H), bg2:oklch(.12,c*1.3,H), acc, acc2, wave:oklch(.47,c*1.2,H), dim:oklch(.79,c*.8,H), ink:oklch(.21,t.gray?0:.06,aH) },
    };
  }

  const listeners=new Set();
  const state={id:'bursztyn', hue:200};
  let current=null;
  function themeOf(st){ return st.id==='wlasny'?custom(st.hue):(THEMES.find(t=>t.id===st.id)||THEMES[0]) }
  let rethemeT=0;
  function apply(st){
    if(st){ state.id=st.id; state.hue=st.hue }
    const first=!current;
    current=build(themeOf(state));
    const de=document.documentElement, r=de.style;
    /* na czas zmiany motywu bez przejść CSS (klasa retheme, reguła w app.css): każda zmiana kolorów uruchamiała przejścia
       tła, ramek i tekstu na wszystkich elementach naraz, a te liczą się na wątku głównym. Suwak odcienia miał przez to
       ~48 kl./s, bez nich 144. Klasa schodzi 300 ms po ostatniej zmianie, czyli w spoczynku. Przy pierwszym wywołaniu
       (ładowanie strony) jej nie ma, żeby nie dokładać przeliczenia stylów całej strony obok startu animacji wejścia. */
    if(!first){ de.classList.add('retheme'); clearTimeout(rethemeT); rethemeT=setTimeout(()=>de.classList.remove('retheme'),300) }
    for(const k in current.css) r.setProperty(k,current.css[k]);
    listeners.forEach(f=>{ try{f(current)}catch(e){console.error(e)} });
    return current;
  }

  // zapamiętany wybór (wstrzyknięty przez serwer w window.TSPOL.saved)
  const saved=(window.TSPOL&&window.TSPOL.saved)||{};
  if(saved.theme&&typeof saved.theme==='object'){
    const id=saved.theme.id, hue=+saved.theme.hue;
    if(id==='wlasny'||THEMES.some(t=>t.id===id)) state.id=id;
    if(Number.isFinite(hue)) state.hue=Math.min(360,Math.max(0,hue));
  }
  apply();
  // awaryjnie: animacje wejścia ruszają najpóźniej po 1,2 s, nawet gdyby app.js nie doszedł do włączenia (inaczej treść zostałaby ukryta)
  setTimeout(()=>document.documentElement.classList.add('go'),1200);

  window.TSTheme={
    THEMES, state, apply, oklch, hex, preview:t=>build(t),
    get current(){ return current },
    swatch:t=>{ const b=build(t); return {a:b.css['--amber'], b:b.css['--s3'], c:'rgb('+b.css['--acc2']+')'} },
    custom, onChange:f=>listeners.add(f),
  };
})();
