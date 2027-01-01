import type { BacktestReport } from '../backtest.mts';
import { drawCurve } from './chart.mts';
import { mount } from './browser.mts';
import { styles } from './styles.mts';

/** A self-contained local viewer. The data block is inert even for hostile market identifiers. */
export function renderReport(report: BacktestReport) {
  const values = { ...report, paths:report.paths.map(({commands:_,...p}) => p) };
  const data = JSON.stringify(values).replaceAll('<','\\u003c').replaceAll('&','\\u0026');
  const fallback = report.sensitivity ? 'Crossing sensitivity only. See the paired results in summary.json.' : report.range ? 'Net P&amp;L from $'+report.range.worst.netUsd+' to $'+report.range.best.netUsd :
    'See summary.json for per-path results and data quality.';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>makerReplay · Execution report</title><style>${styles}</style></head>
<body><header><div><b class="brand">makerReplay</b><span id="subtitle">Execution report</span><button id="language" type="button">简体中文</button></div></header>
<main><noscript>${fallback} Enable JavaScript for the interactive view.</noscript></main>
<dialog aria-labelledby="dialog-title"></dialog><footer></footer>
<script type="application/json" id="report">${data}</script>
<script>(${mount.toString()})(JSON.parse(document.getElementById('report').textContent),${drawCurve.toString()});</script>
</body></html>\n`;
}
