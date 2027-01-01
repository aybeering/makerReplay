import type { Point } from '../risk.mts';

/** This function is embedded intact in a self-contained document. It has no runtime imports. */
export function drawCurve(host: HTMLElement, points: Point[], start: number, end: number, chinese: boolean) {
  host.replaceChildren();
  const text = (en: string, zh: string) => chinese ? zh : en;
  if (!points.length) { host.textContent = text('No valued events','暂无可估值的事件'); return; }
  const width = Math.max(240,Math.floor(host.getBoundingClientRect().width)), mobile = width < 500;
  const left = mobile ? 53 : 64, right = width-16, top = 20, base = mobile ? 158 : 180;
  const lower = base+32, bottom = lower+55, height = bottom+28;
  start = Math.min(start,points[0].at);
  end = Math.max(start+1,end,points.at(-1)!.at);
  const rows = [{at:start,pnlUsd:0,drawdownUsd:0,market:'—'},...points];
  let min = 0, max = 0, worst = 0;
  for (const p of points) { min = Math.min(min,p.pnlUsd); max = Math.max(max,p.pnlUsd); worst = Math.max(worst,p.drawdownUsd); }
  if (max === min) { max = 1; min = -1; }
  const step = (max-min) / 4, unit = 10 ** Math.floor(Math.log10(step));
  const tick = [1,2,2.5,5,10].find(v=>v*unit >= step)! * unit;
  const lo = Math.floor(min/tick)*tick, hi = Math.ceil(max/tick)*tick;
  const x = (at: number) => left+(at-start)/(end-start)*(right-left);
  const y = (n: number) => top+(hi-n)/(hi-lo)*(base-top);
  const d = (n: number) => lower+n/(worst||1)*(bottom-lower);
  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox',[0,0,width,height].join(' '));
  svg.setAttribute('width','100%');
  svg.setAttribute('height',String(height));
  const mark = (tag: string,attrs:Record<string,number|string>,content?:string) => {
    const element = document.createElementNS(svg.namespaceURI,tag);
    for(const [k,v] of Object.entries(attrs)) element.setAttribute(k,String(v));
    if(content !== undefined) element.textContent=content;
    svg.append(element);
    return element;
  };
  const fmt = (n:number) => new Intl.NumberFormat('en-US',{notation:'compact',maximumSignificantDigits:3}).format(n);
  const line = (level:number,emphasis=false) => mark('line',{x1:left,x2:right,y1:level,y2:level,
    stroke:emphasis?'#9baaaa':'#e3e8e6','stroke-width':1,'shape-rendering':'crispEdges'});
  const label = (a:number,b:number,s:string,anchor='end') => mark('text',{x:a,y:b,'text-anchor':anchor,fill:'#526464','font-size':11},s);
  for(let i=0; i<=Math.round((hi-lo)/tick); i++) {
    const n=lo+i*tick, zero=Math.abs(n)<tick*1e-6;
    line(y(n),zero);
    label(left-9,y(n)+4,zero?'0':fmt(n));
  }
  line(lower,true); line(bottom);
  label(left-9,lower+4,'0');
  label(left-9,bottom+4,worst?'−'+fmt(worst):'0');
  label(left,lower-9,text('Drawdown · USD','回撤 · 美元'),'start');
  const clock = (t:number) => {
    if (start > 1e11 && end < 8.64e15) {
      const iso=new Date(t).toISOString(), span=end-start;
      return span>7*86400000 ? iso.slice(5,10) : span>86400000 ? iso.slice(5,16).replace('T',' ')
        : span>=360000 ? iso.slice(11,16) : span>6000 ? iso.slice(11,19) : iso.slice(14,23);
    }
    const relative = t-start;
    return relative < 1000 ? fmt(relative)+' ms' : relative < 60000 ? fmt(relative/1000)+' s' : fmt(relative/60000)+' m';
  };
  const ticks = mobile ? 2 : width<760 ? 4 : 6;
  for (let i=0;i<=ticks;i++) {
    const t = start+(end-start)*i/ticks;
    label(x(t),bottom+21,clock(t),i===0?'start':i===ticks?'end':'middle');
  }
  // Keep the first, last, high, low and deepest drawdown in each screen column.
  const selected: number[] = [];
  for (let i=0; i<rows.length;) {
    let j = i+1, high = i, low = i, draw = i;
    const col = Math.floor(x(rows[i].at));
    while(j<rows.length && Math.floor(x(rows[j].at))===col) {
      if(rows[j].pnlUsd>rows[high].pnlUsd) high=j;
      if(rows[j].pnlUsd<rows[low].pnlUsd) low=j;
      if(rows[j].drawdownUsd>rows[draw].drawdownUsd) draw=j;
      j++;
    }
    selected.push(...[...new Set([i,low,high,draw,j-1])].sort((a,b)=>a-b));
    i=j;
  }
  const path = (pos:(p:Point)=>number) => 'M'+left+','+pos(rows[0])+selected.map(i=>
    'H'+x(rows[i].at).toFixed(2)+'V'+pos(rows[i]).toFixed(2)).join('')+'H'+right;
  const pnl = path(p=>y(p.pnlUsd)), dd = path(p=>d(p.drawdownUsd));
  mark('path',{ d:pnl,fill:'none',stroke:'#007361','stroke-width':2.3,'stroke-linejoin':'round' });
  mark('path',{ d:dd+'V'+lower+'H'+left+'Z',fill:'#fce2dc' });
  mark('path',{ d:dd,fill:'none',stroke:'#ad3e2d','stroke-width':1.6 });
  const cursor = mark('line',{x1:left,x2:left,y1:top,y2:bottom,stroke:'#5a696c','stroke-dasharray':'3 3'});
  const dot = mark('circle',{cx:left,cy:0,r:4.5,fill:'#007361',stroke:'white','stroke-width':1.5});
  const output = document.createElement('div');
  output.className='readout';
  let selectedIndex = rows.length-1;
  function show(i:number) {
    selectedIndex = Math.max(0,Math.min(i,rows.length-1));
    const p = rows[selectedIndex], xValue = String(x(p.at));
    cursor.setAttribute('x1',xValue); cursor.setAttribute('x2',xValue);
    dot.setAttribute('cx',xValue); dot.setAttribute('cy',String(y(p.pnlUsd)));
    const dollars = (v:number) => (v < 0 ? '−' : '')+'$'+Math.abs(v);
    output.textContent = [p.market,clock(p.at)+(start>1e11?' UTC':''),text('P&L ','损益 ')+dollars(p.pnlUsd),
      text('Drawdown ','回撤 ')+dollars(p.drawdownUsd)].join('   ·   ');
    svg.setAttribute('aria-valuenow',String(selectedIndex));
    svg.setAttribute('aria-valuetext',output.textContent);
  }
  svg.setAttribute('role','slider');
  svg.setAttribute('tabindex','0');
  svg.setAttribute('aria-label',text('P&L over time. Use arrow keys to inspect','损益时间线，按左右键查看'));
  svg.setAttribute('aria-valuemin','0'); svg.setAttribute('aria-valuemax',String(rows.length-1));
  svg.addEventListener('keydown',e=>{
    const move = {ArrowLeft:-1,ArrowRight:1,Home:-rows.length,End:rows.length}[e.key];
    if(move !== undefined) { e.preventDefault(); show(selectedIndex+move); }
  });
  const pick = (event:PointerEvent) => {
    const px = event.clientX-svg.getBoundingClientRect().left;
    let a=0,b=rows.length;
    while(a<b){ const m=(a+b)>>>1; if(x(rows[m].at)<=px) a=m+1; else b=m; }
    show(a-1);
  };
  svg.addEventListener('pointerdown',pick);
  svg.addEventListener('pointermove',e=>{ if(e.pointerType==='mouse') pick(e); });
  show(selectedIndex);
  host.append(svg,output);
}
