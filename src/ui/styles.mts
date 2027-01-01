export const styles = `
:root{--ink:#122d30;--muted:#546b6c;--line:#d7e0de;--page:#f4f6f4;--green:#006957;--loss:#a53728;--focus:#5251cd}
*{box-sizing:border-box}
body{background:var(--page);margin:0;font:14px/1.48 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif;color:var(--ink);font-variant-numeric:tabular-nums}
body,button,input,select{letter-spacing:.002em}
main,header>div,footer{max-width:1200px;margin:auto;padding:0 28px}
header{background:#123335;color:white}
header>div,.row,.toolbar,.tabs,.controls{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
header>div{min-height:62px}
.brand{font-size:19px;letter-spacing:-.035em;font-weight:730;display:flex;align-items:center;gap:10px}
.brand:before{content:"";width:19px;height:18px;border-left:5px solid #6cdebe;border-right:5px solid #6cdebe;background:linear-gradient(to right,transparent 36%,#6cdebe 36% 64%,transparent 64%);transform:skew(-16deg)}
header span{color:#cae1db;font-size:13px}
header button{margin-left:auto;background:transparent;color:white;border-color:#5f8581}
.row,.toolbar{justify-content:space-between}
h1,h2,h3,p{margin:0}h1{font-size:clamp(25px,3.2vw,45px);line-height:1.22;letter-spacing:-.04em;overflow-wrap:anywhere}
h2{font-size:19px;letter-spacing:-.02em;line-height:1.36}
h3{font-size:15px}p,.muted,footer{color:var(--muted)}small{font-size:12px}
.hero{display:grid;grid-template-columns:1.1fr 1fr;align-items:center;gap:30px;padding:30px 0 24px}
.hero h1{margin:8px 0}.hero p{font-size:13px;max-width:560px}.hero p+p{margin-top:4px}
.eyebrow,.tag,th{font-size:11px;font-weight:670;letter-spacing:.075em;text-transform:uppercase;color:var(--muted)}
.tag{display:inline-block;background:#dceee8;color:var(--green);border-radius:4px;padding:4px 8px;margin-left:6px}
:lang(zh) .eyebrow,:lang(zh) th,:lang(zh) .tag{letter-spacing:.04em;font-size:12px}
.notice{background:#fff3d8;border:1px solid #ead3a4;color:#784710;padding:12px 18px;border-radius:8px;margin:8px 0 16px}
section,.box{background:white;border:1px solid var(--line);border-radius:12px;overflow:hidden;min-width:0}
section{margin:14px 0;padding:20px 22px}
.box{padding:4px 16px}
.tabs{gap:4px;flex-wrap:nowrap;overflow-x:auto;padding:5px 1px;max-width:100%}
button,select,input{font:inherit;font-size:13px;background:white;border:1px solid #c5d0ce;color:inherit;border-radius:7px;min-height:36px;padding:6px 12px;max-width:100%}
button,select,summary{cursor:pointer}
button:hover{background:#eaf4f0;color:var(--green)}
button[aria-pressed=true]{color:white;background:#115c54;border-color:#115c54}
button:disabled{opacity:.5;cursor:default}
button,th,td{white-space:nowrap}
a,.link{color:var(--green);text-underline-offset:3px}
.link{font-weight:600;text-align:left;border:0;padding:0;background:transparent;min-height:28px;text-decoration:underline}
:focus-visible{outline:3px solid var(--focus);outline-offset:-3px}
.scroll{overflow:auto;max-width:100%}
table{border-collapse:collapse;width:100%;font-size:13px;text-align:right}
td,th{padding:10px 12px;border-bottom:1px solid #e5ebe9}td:first-child,th:first-child{text-align:left;padding-left:2px}
td:last-child,th:last-child{padding-right:2px}tbody tr:last-child td{border-bottom:0}
tr.selected{background:#eff7f3}tr:hover td{background:#f3f8f5}
.neg,.bad{color:var(--loss)}.pos{color:var(--green)}
.money{font-weight:640}
.metrics{display:grid;grid-template-columns:repeat(4,1fr);margin:16px 0 18px;border-block:1px solid var(--line)}
.metrics>div{padding:15px 12px 15px 0;min-width:0}
.metrics strong{display:block;font-size:clamp(19px,2vw,27px);line-height:1.6;letter-spacing:-.035em;overflow-wrap:anywhere}
.metric-caption,.readout,.note{color:var(--muted);font-size:12px;overflow-wrap:anywhere}
.readout{text-align:center;background:#f3f7f5;border-radius:5px;padding:8px 10px;color:var(--ink);font-family:ui-monospace,monospace}
.note{margin-top:10px}.chart{margin-top:10px;min-height:70px}.chart svg{display:block;touch-action:pan-y}
.summary{display:grid;grid-template-columns:1fr 1fr;gap:14px}.summary section{margin:0}
section h2+div.scroll,.filters{margin-top:12px}
dl{margin:10px 0 0}dl>div{display:flex;justify-content:space-between;gap:14px;padding:8px 0;border-bottom:1px solid #e5ebe9}
dt{color:var(--muted)}dd{margin:0;text-align:right;font-weight:560;overflow-wrap:anywhere}dl>div:last-child{border:0}
summary{font-weight:620;padding:8px 0}
details+details{border-top:1px solid var(--line)}
pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px;margin:8px 0;font-family:ui-monospace,monospace}
footer{padding-block:15px 34px;font-size:12px;overflow-wrap:anywhere}
footer div+div{margin-top:6px}
dialog{color:var(--ink);width:min(900px,96%);max-height:85vh;border:1px solid var(--line);border-radius:12px;padding:18px 20px}
dialog::backdrop{background:rgba(9,32,35,.42)}
dialog h2{overflow-wrap:anywhere}
dialog .scroll{max-height:55vh;margin-top:12px}
dialog th{position:sticky;top:0;background:white}
.page{margin-top:12px}.page span{font-size:13px;color:var(--muted)}
@media(max-width:900px){
 .hero{grid-template-columns:1fr;gap:12px;padding-top:20px}.summary{grid-template-columns:1fr}
 .hero h1{font-size:32px}.metrics{grid-template-columns:1fr 1fr}
}
@media(max-width:600px){
 main,header>div,footer{padding-inline:12px}header>div{min-height:56px}header span{display:none}
 .hero{padding:19px 0 12px}.hero h1{font-size:27px}.hero p{font-size:12px}
 section{padding:16px 12px}.box{padding:4px 8px}td,th{padding:9px 7px}
 .hero table{font-size:12px}.hero th{font-size:10px}.hero td,.hero th{padding-inline:4px}
 .metrics{margin:14px 0}.metrics>div{padding:9px 5px 9px 0}
 .metrics strong{font-size:21px}.metric-caption{font-size:11px}
 .controls,.row,.toolbar{gap:8px}.toolbar{align-items:stretch}
 button,select,input,.link{min-height:42px}
 .controls{width:100%}.controls>*{flex:1 1 auto}
 .tabs{width:100%}.tabs button{flex:1}
 dialog{padding:14px}.filters input{width:100%}
}
@media print{
 body{background:white}header,button:not(.link),input,.controls,.tabs{display:none}
 .hero{grid-template-columns:1fr 1fr}section,.summary{break-inside:avoid}
 .scroll{overflow:visible}.link{text-decoration:none;color:inherit}table{font-size:10px}
}`;
