import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { parseTape, replayMaker } from '../src/index.mts';
import { printIdentity } from '../src/orderBook.mts';

const { values } = parseArgs({ options: { 'mirrored-depth': { type: 'boolean' } } });
const tape = parseTape(JSON.parse(readFileSync(new URL('./elevenShares.json', import.meta.url), 'utf8')));
const [market] = tape.markets;
const result = replayMaker({ ...tape, mirroredDepth: values['mirrored-depth'] });
const unique = new Map<string, number>();
let reports = 0;
for (const input of tape.inputs) if (input.kind === 'feed' && input.event.type === 'last_trade_price') {
  const event = input.event;
  unique.set(printIdentity(event, market.tokens.indexOf(event.assetId)), event.size);
  reports++;
}
const volume = [...unique.values()].reduce((total, q) => total + q, 0);
const ahead = Number(result.audit.find(e => e.kind === 'arrival')!.ahead);
const allocations = [ahead];
console.log(`${reports} trade reports | ${unique.size} unique trade | ${volume} shares`);
console.log(`Depth uses the ${values['mirrored-depth'] ? 'maximum of the two displays' : 'sum of the two displays'}.`);
console.log(`${ahead} shares ahead of the first order`);
for (const input of tape.inputs) if (input.kind === 'command' && input.action.kind === 'place') {
  const { id, side, leg, price, size } = input.action;
  const filled = result.audit.filter(e => e.kind === 'match' && e.id === id).reduce((total, e) => total + Number(e.size), 0);
  allocations.push(filled);
  console.log(`${id}  ${side} ${market.tokens[leg]} at ${price.toFixed(2)}  filled ${filled} of ${size}`);
}
if (allocations.reduce((a, b) => a + b, 0) !== volume) throw Error('The example did not conserve the trade volume');
console.log(`${allocations.join(' + ')} = ${volume} shares accounted for`);
