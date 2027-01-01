import type { BacktestReport } from '../backtest.mts';
import type { drawCurve } from './chart.mts';

/** Offline viewer. Only text nodes receive strings from the tape or strategy. */
export function mount(report: BacktestReport, draw: typeof drawCurve) {
  const { metadata:meta, paths, sensitivity } = report;
  const range = sensitivity?.range ?? report.range;
  const app = document.querySelector('main')!, foot=document.querySelector('footer')!;
  const dialog = document.querySelector('dialog')!, language = document.querySelector<HTMLButtonElement>('#language')!;
  const state = new URLSearchParams(location.hash.slice(1));
  let zh = state.has('lang') ? state.get('lang')==='zh' : navigator.language.startsWith('zh');
  let selected = Number(state.get('path') ?? (paths.length===3 && meta.scenariosSource==='illustrative' ? 1 : 0));
  if (!Number.isInteger(selected) || !paths[selected]) selected=0;
  let floor = state.get('curve')==='floor';
  const text = (en:string,cn:string) => zh ? cn : en;
  const money = (v:number|null) => v===null?'—':(v<0?'−':'')+'$'+Math.abs(v).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:6});
  const number = (v:number|null) => v===null?'—':v.toLocaleString('en-US',{maximumFractionDigits:6});
  const pct = (v:number|null) => v===null?'—':number(Math.round(v*100)/100)+'%';
  const duration = (v:number|null) => v===null?'—':v<1000?number(v)+' ms':number(v/1000)+' s';
  const tone = (n:number|null) => n===null || n===0?'':n<0?'neg':'pos';
  const el = <T extends keyof HTMLElementTagNameMap,>(tag:T, label='', cls='') => {
    const node=document.createElement(tag);
    if (label) node.textContent=label;
    if (cls) node.className=cls;
    return node;
  };
  const btn = (label:string,action:()=>void,cls='',active?:boolean) => {
    const b=el('button',label,cls); b.type='button'; b.onclick=action;
    if (active!==undefined) b.setAttribute('aria-pressed',String(active));
    return b;
  };
  const group = (cls:string,...items:Node[]) => {const div=el('div','',cls); div.append(...items); return div;};
  const note = (s:string) => el('p',s,'note');
  const usd = (n:number|null) => el('span',money(n),'money '+tone(n));
  const details = (label:string,content:Node) => {
    const d=el('details'); d.append(el('summary',label),content); return d;
  };
  type Cell = string|number|HTMLElement;
  function table(head:string[],rows:Cell[][],highlight=-1) {
    const t=el('table'), th=t.createTHead().insertRow(), body=t.createTBody();
    for(const name of head) { const c=el('th',name); c.scope='col'; th.append(c); }
    rows.forEach((fields,i)=>{
      const row=body.insertRow();
      if(i===highlight) row.className='selected';
      for(const field of fields){const td=row.insertCell(); td.append(field instanceof HTMLElement?field:String(field));}
    });
    return group('scroll',t);
  }
  const pairs = (rows:[string,Cell][]) => {
    const list=el('dl');
    for(const [k,v] of rows) {const dd=el('dd'); dd.append(v instanceof HTMLElement?v:String(v));list.append(group('',el('dt',k),dd));}
    return list;
  };
  const open = (title:string,...body:Node[])=>{
    const h=el('h2',title); h.id='dialog-title';
    dialog.replaceChildren(group('row',h,btn(text('Close','关闭'),()=>dialog.close())),...body);
    if(!dialog.open) dialog.showModal();
    dialog.scrollTop=0;
  };
  const time=(ms:number)=>ms>1e11 ? new Date(ms).toISOString().replace('T',' ').slice(0,-1):number(ms)+' ms';
  const status = (s:string) => s==='incomplete' ? text('Incomplete','证据不全') :
    s==='inactive' ? text('Inactive','无成交') : text('Scored','已核对');
  const pathName = (i:number) => sensitivity ? sensitivity.pairs[Math.floor(i/2)].name+' · '+
    (paths[i].settings.crossingPolicy==='samePrice'?text('Same price','仅同价'):text('Through','穿价分配')) : paths[i].name;
  const displayName = (name:string) => pathName(paths.findIndex(p=>p.name===name));
  const pathBtn = (i:number) => btn(pathName(i),()=>{selected=i; refresh('path-'+i);},'link');
  const observer = new ResizeObserver(()=>paint());
  let paint=()=>{};
  function refresh(focusId?:string) {
    state.set('path',String(selected)); state.set('lang',zh?'zh':'en'); state.set('curve',floor?'floor':'settled');
    try { history.replaceState(null,'','#'+state.toString()); } catch { /* Some offline viewers block changes to the URL. */ }
    observer.disconnect(); app.replaceChildren(); foot.replaceChildren();
    const path=paths[selected], {execution:e,risk,latencyMs:times,attribution:parts}=path;
    const {settled}=risk;
    const floorMode=floor || !settled;
    document.documentElement.lang=zh?'zh-CN':'en';
    document.title=text('Execution report','执行报告')+' · makerReplay';
    language.textContent=zh?'English':'简体中文';
    language.onclick=()=>{zh=!zh;refresh('language');};
    document.querySelector('#subtitle')!.textContent=text('Execution report','执行报告');
    const synthetic = meta.strategyId==='synthetic-demo';
    const intro = el('div');
    const label = el('div',sensitivity ? text('Crossing sensitivity only','穿价假设下的净损益') :
      text('Net P&L across execution paths','各执行情景净损益'),'eyebrow');
    label.append(el('span',synthetic?text('Synthetic demo','合成演示'):text('Offline replay','离线回放'),'tag'));
    const headline = range ? money(range.worst.netUsd)+text(' to ',' 至 ')+money(range.best.netUsd) :
      paths.length===1 && path.netUsd!==null ? money(path.netUsd) : text('Range withheld','区间未出具');
    intro.append(label,el('h1',headline),el('p',range?
      text('Low · ','最低 · ')+displayName(range.worst.name)+'     /     '+text('High · ','最高 · ')+displayName(range.best.name)+'     /     '+
      text('Spread ','差额 ')+money(range.widthUsd) :
      paths.length===1 && path.netUsd!==null ? text('Single execution path','单条执行路径') :
        text('Resolve all flagged paths before comparing returns.','先核对所有被标记的异常路径。')));
    intro.append(el('p',text('After costs, before rebates. Tested scenarios only.','已扣费，不计返佣。区间仅覆盖所测情景。')));
    if(meta.scenariosSource==='illustrative') intro.append(el('p',text('Illustrative delays and queues.','延迟与排队采用示例假设。')));
    const singles = report.markets.filter(m=>m.depthLeg !== undefined).length;
    if (singles) intro.append(el('p',text('Markets with a single depth stream','仅有单侧深度的市场')+' · '+singles));
    const comparison=table([text('Path','情景'),text('Net','净损益'),text('Traded','成交场次'),text('Max DD','最大回撤')],
      paths.map((p,i)=>[pathBtn(i),usd(p.netUsd),p.affectedMarkets?el('span',p.affectedMarkets+' '+text('flagged','场异常'),'bad'):
        p.tradedMarkets+' / '+p.markets.length,money(p.risk.settled?.maxDrawdownUsd ?? null)]),selected);
    app.append(group('hero',intro,group('box',comparison)));
    if(sensitivity) {
      const comparison = el('section');
      comparison.append(el('h2',text('How much do through-prints change P&L?','穿价成交假设影响了多少收益？')),
        table([text('Scenario','情景'),text('Same price only','仅同价'),text('Through volume','穿价分配'),text('Change','差额')],
          sensitivity.pairs.map(p=>[p.name,usd(p.samePriceUsd),usd(p.throughVolumeUsd),usd(p.differenceUsd)]),Math.floor(selected/2)),
        note(text('Both paths require printed volume. The second allocates it to better resting prices first. Quotes alone never fill an order. These assumptions are excluded from the primary range.',
          '两条路径都要求有成交记录。第二条优先将已成交的份数分给报价更优的挂单。仅盘口穿价不会触发成交。这些假设不计入常规区间。')),
        note(text('Markets affected on the selected path','当前路径受此假设影响的市场数')+' · '+path.modeledMarkets));
      app.append(comparison);
    }
    if(path.status==='incomplete'||path.status==='inactive'){
      const reasons = [...new Set(path.markets.flatMap(m=>m.issues))].join(', ');
      app.append(group('notice',el('strong',status(path.status)+' · '+pathName(selected)+'  '),el('span',reasons ||
        text('No executed orders or position operations.','无成交、拆仓或合仓。'))));
    }
    const tabs=group('tabs');
    paths.forEach((_,i)=>{
      const control=btn(pathName(i),()=>{selected=i;refresh('path-'+i);},'',i===selected);
      control.id='path-'+i; tabs.append(control);
    });
    const pnl=el('section');
    pnl.append(group('toolbar',el('h2',text('Portfolio','组合表现')),tabs));
    const metric = (title:string,v:string,detail:string,cls='') =>
      group('',el('div',title,'eyebrow'),el('strong',v,cls),el('div',detail,'metric-caption'));
    pnl.append(group('metrics',
      metric(text('Net P&L','净损益'),money(path.netUsd),text('Opening cash ','期初 ')+money(meta.openingCashUsd),tone(path.netUsd)),
      metric(text('Max drawdown','最大回撤'),money(settled?.maxDrawdownUsd ?? null),
        pct(settled?.maxDrawdownPct ?? null)+text(' of peak equity',' 峰值回撤')),
      metric(text('Filled orders','有成交订单'),(e.filled+e.partial)+' / '+e.submitted,
        e.partial+text(' partial · ',' 部分成交 · ')+e.unfilled+text(' empty',' 零成交')+
          (e.pendingOrders?' · '+e.pendingOrders+text(' pending',' 未决'):'')),
      metric(text('Order ACK · p99','下单回执 · p99'),duration(times.orderAck.p99),
        'n = '+times.orderAck.n+' · '+e.missingOrderAcks+text(' missing',' 无回执'))));
    const selector=group('controls');
    const realized=btn(text('Settled P&L','结算损益'),()=>{floor=false;refresh('settled');},'',!floorMode);
    realized.disabled=!settled; realized.id='settled';
    const downside=btn(text('Settlement floor','最坏结算'),()=>{floor=true;refresh('floor');},'',floorMode);
    downside.id='floor'; selector.append(realized,downside);
    const chart=el('div','','chart'), source=floorMode?risk.floor:settled!;
    pnl.append(group('toolbar',el('h3',text('Cumulative P&L · USD','累计损益 · 美元')),selector),chart,
      note(floorMode?text('Each unresolved market pays the less favorable outcome at every execution.','每次成交后，未决市场按对持仓更不利的结果估值。'):
        text('Markets enter at finalization. Same-time results are combined.','按最终结算时间计入，同一时刻的结果合并。')));
    app.append(pnl);
    const start=report.markets.reduce((t,m)=>Math.min(t,m.openMs),Infinity);
    const end=meta.until ?? report.markets.reduce((t,m)=>Math.max(t,m.endMs),-Infinity);
    paint=()=>draw(chart,source.points,start,end,zh); paint(); observer.observe(chart);
    const pnlDetail=el('section'),riskDetail=el('section');
    pnlDetail.append(el('h2',text('P&L attribution','损益归因')),pairs([
      [text('Realized sales','已实现卖出'),usd(parts?.sellsUsd ?? null)],
      [text('Merged pairs','已合仓配对'),usd(parts?.mergesUsd ?? null)],
      [text('Held pairs','持有配对'),usd(parts?.heldPairsUsd ?? null)],
      [text('Directional remainder','单边余仓'),usd(parts?.directionalUsd ?? null)],
      [text('Total costs','总成本'),money(path.feesUsd)],
      [text('Posted rebates','已入账返佣'),money(path.rebatesUsd)],
      [text('Net incl. rebates','含返佣净损益'),usd(path.netWithRebatesUsd)],
    ]),note(text('FIFO attribution. A split basis can move profit between components.','按先进先出归因。拆仓成本分配会影响分项金额。')));
    riskDetail.append(el('h2',text('Capital & downside','资金与风险')),pairs([
      [text('Net return','净回报率'),pct(risk.returnPct)],
      [text('Worst 5% of markets · mean','最差 5% 场次均值'),usd(settled?.worstFivePercentMeanUsd ?? null)],
      [text('Recovery from deepest trough','最大回撤谷底至恢复'),settled?.maxDrawdownUsd ?
        (settled.recoveryMs===null ? text('Not recovered','尚未恢复') : duration(settled.recoveryMs)) : '—'],
      [text('Longest time below peak','最长未恢复时间'),duration(settled?.longestUnderwaterMs ?? null)],
      [text('Lowest open P&L floor','最坏结算损益最低点'),usd(risk.worstOpenPnlUsd)],
      [text('Peak unpaired shares','最大未配对份数'),number(risk.peakDirectionalShares)],
      [text('Minimum available cash','最低可用现金'),money(risk.minAvailableUsd)],
      [text('Ending cash / due','期末现金 / 待兑付'),money(path.wallet.cashUsd)+' / '+money(path.wallet.payoutDueUsd)],
    ]),note(text('Settled drawdown and the open inventory floor answer different questions.','结算回撤和未决持仓的最坏结算损益分别计算。')));
    app.append(group('summary',pnlDetail,riskDetail));
    const inspect=(market:string)=>{
      const row=path.markets.find(m=>m.market===market)!;
      const events=path.audit.filter(a=>a.market===market);
      const summary=note([text('Net','净损益')+' '+money(row.scoredNetExRebate),
        text('Leg 0 wins','结果 0 获胜')+' '+money(row.netIfWinner[0]),text('Leg 1 wins','结果 1 获胜')+' '+money(row.netIfWinner[1]),
        row.issues.join(', '),row.modeledCrossings.join(', ')].filter(Boolean).join(' · '));
      const list=table([text('Time','时间'),text('Event','事件'),'ID',text('Detail','详情'),text('Available','可用资金')],
        events.slice(0,500).map(a=>[time(a.at),a.kind,String(a.id ?? '—'),
          String(a.reason ?? a.status ?? (a.price!==undefined?(a.side ?? '')+' '+(a.size ?? '')+' @ '+a.price+
            (a.allocation==='throughVolume'?text(' · through',' · 穿价分配'):''):
            a.tickSize ?? a.winner ?? a.cashUsd ?? a.action ?? a.orderIds ?? '—')),money(Number(a.availableUsd))]));
      open(market,summary,list,note(events.length>500?text('First 500 rows shown. Full history in audit.ndjson.','显示前 500 行，完整记录见 audit.ndjson。'):
        events.length?text('Times in ms or UTC. Full evidence in audit.ndjson.','时间为毫秒或 UTC，逐笔依据见 audit.ndjson。'):text('No audit events.','无事件。')));
    };
    const jump=(market:string)=>btn(market,()=>inspect(market),'link');
    const stats=el('section');
    stats.append(el('h2',text('Execution & latency','执行与延迟')),note([
      text('Maker shares ','挂单成交 ')+number(e.makerShares),text('Taker shares ','吃单成交 ')+number(e.takerShares),
      text('Taker fees ','吃单费用 ')+money(e.takerFeesUsd),text('Fills during cancellation ','撤单中成交 ')+e.cancelRaceFills,
      text('Auto-cancelled remainders ','自动撤销余量 ')+e.autoCancelledRemainders,
      text('Local / venue rejects ','本地 / 场内拒单 ')+e.localRejects+' / '+e.venueRejects,
    ].join('   ·   ')));
    const labels:Record<keyof typeof times,string> = {
      feed:text('Feed delivery','行情传输'),decisionToSend:text('Decision → request','决策至发单'),
      orderEffect:text('Order → venue','下单生效'),orderAck:text('Order → ACK','下单回执'),cancelWait:text('Cancel wait','撤单等待'),
      cancelEffect:text('Cancel → venue','撤单生效'),cancelAck:text('Cancel → ACK','撤单回执'),bookAge:text('Book age','盘口年龄'),
      firstFill:text('First fill','首次成交'),matchToNotice:text('Match → notice','成交至回报'),
      noticeToMined:text('Notice → available','回报至到账'),split:text('Split','拆仓'),merge:text('Merge','合仓'),
      resolutionToCredit:text('Resolution → cash','结算至兑付'),
    };
    type Series=typeof times.feed;
    const quantiles=(heading:string,rows:[string,string,Series|undefined][])=>table(
      [heading,'n','p50','p90','p95','p99',text('Max','最大值'),text('Tail','尾部事件')],
      rows.map(([name,unit,s])=>{
        const show=()=>{
          if (!s) return;
          open(name+' · p99',note(text('At or above p99 · ','达到或高于 p99 的样本 · ')+s.countAtOrAboveP99+
            text(' in total. Showing up to ten.',' 条，最多展示十条。')),
            table([text('Market','市场'),'ID',text('Time','时间'),unit],
              s.tail.map(t=>[jump(t.market),t.id ?? '—',time(t.at),number(t.value)])));
        };
        return [unit==='ms'?name:name+' · '+unit,s?.n ?? 0,number(s?.p50 ?? null),number(s?.p90 ?? null),
          number(s?.p95 ?? null),el('strong',number(s?.p99 ?? null)),number(s?.max ?? null),
          s?.n?btn(text('Inspect','查看'),show,'link'):'—'];
      }));
    stats.append(quantiles(text('Duration · ms','耗时 · 毫秒'),
      (Object.keys(labels) as (keyof typeof times)[]).map(key=>[labels[key],'ms',times[key]])));
    stats.append(note(text('Nearest rank. Blank means no observations. Model delays are recorded separately for each path.',
      '按最近秩计算。没有样本时显示横线。各情景的模拟延迟分开统计。')));
    const shareUnit=text('shares','份');
    stats.append(quantiles(text('Execution & loss','成交与损失'),[
      [text('Queue ahead','入队时前方数量'),shareUnit,e.queueAheadShares],
      [text('Fill size','单笔成交量'),shareUnit,e.fillShares],
      [text('Price improvement','相对限价的改善'),text('USD/share','美元/份'),e.priceImprovementUsdPerShare],
      [text('Market loss','单场损失'),'USD',settled?.lossUsd],
      [text('Settled drawdown','结算回撤'),'USD',settled?.drawdownUsd],
      [text('Floor drawdown','最坏结算回撤'),'USD',risk.floor.drawdownUsd],
    ]),note(text('Loss is zero on non-losing markets. Drawdowns are sampled at curve events, without duration weighting.',
      '盈利或持平的场次按零损失计。回撤按曲线上的事件统计，未按持续时间加权。')));
    if(Object.keys(e.reasons).length) stats.append(details(text('Rejects and misses','拒单及未成交原因'),pairs(Object.entries(e.reasons))));
    app.append(stats);
    const ledger=el('section'), search=el('input'), sort=el('select'), listing=el('div');
    search.type='search'; search.placeholder=text('Filter markets','筛选市场'); search.setAttribute('aria-label',search.placeholder);
    sort.setAttribute('aria-label',text('Market order','市场排序'));
    for(const label of [text('Worst first','亏损优先'),text('Best first','盈利优先'),text('Chronological','时间顺序'),text('Flagged only','仅异常')])
      sort.append(el('option',label));
    if(sensitivity) sort.append(el('option',text('Modeled crossings','含穿价假设')));
    let page=0;
    function showPage() {
      const query=search.value.toLowerCase();
      const rows=path.markets.filter(m=>m.market.toLowerCase().includes(query) && (sort.selectedIndex!==3 || m.issues.length) &&
        (sort.selectedIndex!==4 || m.modeledCrossings.length));
      if(sort.selectedIndex<2) rows.sort((a,b)=>{
        if(a.scoredNetExRebate===null || b.scoredNetExRebate===null) return b.issues.length-a.issues.length;
        return (a.scoredNetExRebate-b.scoredNetExRebate)*(sort.selectedIndex===1?-1:1);
      }); else rows.sort((a,b)=>a.openMs-b.openMs);
      const start=page*20, end=Math.min(start+20,rows.length);
      const slice=rows.slice(start,end);
      const prev=btn(text('Previous','上一页'),()=>{page--;showPage();});
      const next=btn(text('Next','下一页'),()=>{page++;showPage();});
      prev.disabled=page===0; next.disabled=end===rows.length;
      const pageText=rows.length?(start+1)+'–'+end+' / '+rows.length:text('No results','无匹配市场');
      listing.replaceChildren(table([text('Market','市场'),text('Net','净损益'),text('Fills','成交笔数'),
        text('If 0 wins','若 0 胜'),text('If 1 wins','若 1 胜'),text('Fees','成本'),sensitivity?text('Issues / assumptions','异常及假设'):text('Issues','异常')],
        slice.map(m=>[jump(m.market),usd(m.scoredNetExRebate),m.fills,usd(m.netIfWinner[0]),usd(m.netIfWinner[1]),
          money(m.fees),el('span',[...m.issues,...m.modeledCrossings].join(', ')||'—',m.issues.length?'bad':'')])),
        group('row page',el('span',pageText),group('controls',prev,next)));
    }
    search.oninput=sort.onchange=()=>{page=0;showPage();};
    ledger.append(group('toolbar',el('h2',text('Market ledger','逐场账本')),group('controls filters',search,sort)),listing);
    showPage(); app.append(ledger);
    const method=el('section');
    method.append(details(text('Assumptions & provenance','执行假设与来源'),
      el('pre',JSON.stringify({ ...meta, scenario:path.settings, latencyPools:path.latencyPools },null,2))));
    app.append(method);
    foot.append(el('div','makerReplay '+meta.engineVersion+'   ·   '+text('Run ','运行 ')+meta.runSha256.slice(0,16)+'   ·   '+
      text('Full precision in summary.json and CSV.','完整数值见 summary.json 与 CSV。')));
    if(focusId) document.getElementById(focusId)?.focus({preventScroll:true});
  }
  refresh();
}
