import type { MakerAction, MakerInput, MakerMarket } from './contracts.mts';
import { orders } from './contracts.mts';
import type { MarketEvent } from './makerQueue.mts';
import type { ReplayTape } from './tape.mts';

/** An offline mechanical fixture. Orders and outcomes are deliberately independent of any live feed. */
export function demoTape(): ReplayTape {
  const markets: MakerMarket[] = [], inputs: MakerInput[] = [];
  for (let i=0; i<24; i++) {
    const market = 'round-' + String(i+1).padStart(2,'0'), start = i * 20_000;
    const a = market + '/A', b = market + '/B';
    markets.push({ id:market, tokens:[a,b], openMs:start, endMs:start+18_000, minSize:1, tickSize:.01, takerFeeRate:.02 });
    const feed = (event: MarketEvent, delay = 10) => inputs.push({kind:'feed',market,at:event.timestamp+delay,event});
    const send = (time: number, action: MakerAction) => inputs.push({kind:'command',market,at:start+time,action});
    const id = (suffix: string) => market + '-' + suffix;
    const special = i%6 === 5;
    const bids = special ? [{price:.96,size:3}] : [{price:.42,size:8}];
    const asks = special ? [{price:.98,size:5}] : [{price:.54,size:2},{price:.58,size:6}];
    feed({type:'book',assetId:a,timestamp:start,bids,asks},8+i%7);
    feed({type:'book',assetId:b,timestamp:start,
      bids:asks.map(l=>({price:(100-Math.round(100*l.price))/100,size:l.size})),
      asks:bids.map(l=>({price:(100-Math.round(100*l.price))/100,size:l.size}))},15+i%4);
    const trade = (when: number, price: number, size: number, side: 'BUY'|'SELL') =>
      feed({type:'last_trade_price',assetId:a,timestamp:start+when,side,price,size,executionId:id(String(when))},20+i*3);
    switch (i%6) {
      case 0:
        send(50,orders.split(id('split'),6));
        send(3100,orders.maker(id('offer'),0,'SELL',.54,4));
        send(3120,orders.maker(id('other'),1,'BUY',.46,3));
        trade(3600,.54,7,'BUY');
        send(3700,orders.cancel(id('other')));
        trade(3910,.54,3,'BUY');
        send(9000,orders.merge(id('merge'),2));
        break;
      case 1:
        send(100,orders.buyUsd(id('spend'),0,.58,2.24));
        send(4300,orders.taker(id('trim'),0,'SELL',.42,2));
        break;
      case 2:
        send(150,orders.maker(id('bid'),0,'BUY',.48,4));
        trade(230,.48,1,'SELL');
        trade(420,.48,2,'SELL');
        send(700,orders.cancel(id('bid')));
        trade(920,.48,4,'SELL');
        break;
      case 3:
        send(200,orders.taker(id('atomic'),1,'BUY',.58,5,'FOK'));
        send(380,orders.taker(id('partial'),1,'BUY',.58,5));
        break;
      case 4:
        send(60,orders.split(id('pairs'),4));
        send(3300,orders.taker(id('sell'),1,'SELL',.46,2));
        send(8400,orders.merge(id('combine'),2));
        break;
      case 5:
        inputs.push({kind:'rules',market,at:start+510,exchangeAt:start+450,tickSize:.001,minSize:1});
        send(550,orders.maker(id('fine'),1,'BUY',.031,3));
        trade(1000,.969,2,'BUY');
        break;
    }
    // Keep publishing top-of-book observations while a residual maker can remain exposed.
    if (special || i%6===0) for (const when of [4500,9000,13500]) {
      feed({type:'best_bid_ask',assetId:a,timestamp:start+when,bestBid:bids[0].price,bestAsk:asks[0].price});
    }
    const sequence = [1,0,1,0,1,0, 0,1,1,0,0,0, 0,1,0,1,0,0, 1,0,1,1,1,1] as const;
    inputs.push({ kind:'outcome', market, at:start+18_100, winner:sequence[i] });
  }
  return {version:1,cashUsd:100,markets,inputs};
}
