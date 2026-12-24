import { createHash } from "node:crypto";

/**
 * The cards themselves: one self-contained page (no outside scripts, fonts or requests) that speaks MCP Apps
 * (spec 2026-01-26) to its host over postMessage. Brand text is only ever set with textContent, never as HTML.
 */

const CSS = String.raw`
:root{color-scheme:light dark;
--bg:var(--color-background-primary,light-dark(#fff,#1b1f27));--soft:var(--color-background-secondary,light-dark(#f3f4f6,#272c36));
--ink:var(--color-text-primary,light-dark(#0f1b33,#eef1f6));--ink2:var(--color-text-secondary,light-dark(#5b6270,#aab2c0));
--line:var(--color-border-primary,light-dark(#e7e9ed,#383e4a));--danger:var(--color-text-danger,light-dark(#b42318,#ff9b91))}
*{box-sizing:border-box}body{margin:0;background:transparent;color:var(--ink);font:14px/1.5 var(--font-sans,-apple-system,system-ui,sans-serif)}
main{padding:16px;background:var(--bg)}h1{font-size:18px;line-height:1.3;margin:0;font-weight:600;overflow-wrap:anywhere}p{margin:0}
.why{margin-top:10px}.top{display:flex;justify-content:space-between;gap:12px;align-items:baseline}.sub{color:var(--ink2);font-size:13px}
dl{margin:12px 0 0;border-top:1px solid var(--line)}dl>div{padding:8px 0;border-bottom:1px solid var(--line)}
dt{color:var(--ink2);font-size:12px}dd{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
.was{display:block;color:var(--ink2);text-decoration:line-through}.none{color:var(--ink2);font-style:italic}
ul{list-style:none;margin:12px 0 0;padding:0;border-top:1px solid var(--line)}li{padding:10px 0;border-bottom:1px solid var(--line)}
li label{display:flex;gap:10px}li input{width:20px;height:20px;flex:none;margin:1px 0;accent-color:#1bb59b}li b{font-weight:600;overflow-wrap:anywhere}
.text{white-space:pre-wrap;overflow-wrap:anywhere}#status.alert{margin:0 0 12px}.alert{margin-top:8px;padding:8px 10px;border-radius:8px;background:var(--soft);font-size:13px;overflow-wrap:anywhere}
.bad{color:var(--danger)}.acts{display:flex;gap:8px;margin-top:16px}button{font:inherit;font-weight:500;min-height:44px;border-radius:22px;padding:0 18px;cursor:pointer;border:1px solid var(--line);background:transparent;color:var(--ink)}
.acts button{flex:1}button.go{background:#1bb59b;border-color:#1bb59b;color:#111827}button:disabled{opacity:.5;cursor:default}
button.link{border:0;padding:0;min-height:44px;text-decoration:underline;text-underline-offset:2px;color:var(--ink2)}
:focus-visible{outline:2px solid #13987f;outline-offset:2px}.url{margin-top:12px;padding:10px;border-radius:8px;background:var(--soft);font:12px/1.5 var(--font-mono,monospace);overflow-wrap:anywhere;user-select:all}
`;

const JS = String.raw`
(function(){
var root=document.getElementById("app"),status=document.getElementById("status"),host=window.parent,next=1,waiting={},view=null,at=0,tool=null,busy=false,retired=false,seen=true,at0=0,polls=0;
function post(m){m.jsonrpc="2.0";host.postMessage(m,"*")}
function ask(method,params){return new Promise(function(ok,no){var id=next++;waiting[id]=[ok,no];post({id:id,method:method,params:params})})}
function call(name,args){return ask("tools/call",{name:name,arguments:args}).then(function(r){
  if(r.isError)throw new Error(r.content&&r.content[0]&&r.content[0].text||"That didn’t work. Try again.");return r})}
function el(tag,cls,text){var e=document.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=text;for(var i=3;i<arguments.length;i++)if(arguments[i])e.appendChild(arguments[i]);return e}
function button(text,cls,fn){var b=el("button",cls,text);b.type="button";b.onclick=fn;return b}
function say(text){status.textContent=text||"";status.className=text?"alert":""}
function open(url){ask("ui/open-link",{url:url}).catch(function(){say("Open this address: "+url)})}
function size(){post({method:"ui/notifications/size-changed",params:{height:Math.ceil(document.documentElement.getBoundingClientRect().height)}})}
function theme(c){if(!c)return;if(c.theme)document.documentElement.style.colorScheme=c.theme;var v=c.styles&&c.styles.variables;for(var k in v||{})if(v[k])document.documentElement.style.setProperty(k,v[k])}
function take(r){var v=r&&r._meta&&r._meta["vybd/view"];if(!v)return false;view=v;at=v.at;if(!at0)at0=v.at;draw();return true}
function reload(){return call(view.card==="brand"?"show_brand":"review_changes",{brandId:view.brand.id}).then(take)}
function run(p){if(busy)return;busy=true;say("");lock();return p().catch(function(e){say(e.message)}).then(function(){busy=false;lock()})}
function lock(){[].forEach.call(root.querySelectorAll("button"),function(b){b.disabled=busy||b.dataset.off==="1"})}

function draw(){
  root.textContent="";
  if(retired){root.appendChild(el("p","sub","There’s a newer copy of this card."));root.appendChild(button("Use this one","link",function(){retired=false;at0=Date.now();claim();run(reload)}));return}
  (view.card==="brand"?brand:review)();
}
function head(title,sub){root.appendChild(el("div","top",null,el("h1",null,title),sub?el("span","sub",sub):null))}

function brand(){
  head(view.brand.name,view.team.length===1?"Just you so far":view.team.length+" people");
  var dl=el("dl");view.facts.forEach(function(f){dl.appendChild(el("div",null,null,el("dt",null,f.label),el("dd",f.value?null:"none",f.value||"Not decided yet")))});root.appendChild(dl);
  var notes=[];if(view.missing.length)notes.push("Still to decide: "+view.missing.slice(0,4).join(", ")+(view.missing.length>4?" and "+(view.missing.length-4)+" more":""));
  if(view.waiting)notes.push(view.waiting+(view.waiting===1?" change is":" changes are")+" waiting for approval");
  if(notes.length)root.appendChild(el("p","alert",notes.join(". ")+"."));
  var acts=el("div","acts");
  if(view.invite)acts.appendChild(button("Invite",null,function(){
    if(!view.invite.token)return open(view.invite.url);
    run(function(){return call("card_invite",{token:view.invite.token}).then(function(r){
      var u=r._meta&&r._meta["vybd/invite"];if(!u)return say(r.content[0].text);
      say("Send this to your team. Anyone with it can join as a member.");
      var box=document.getElementById("url")||el("div","url");box.id="url";box.textContent=u;root.insertBefore(box,acts);
      if(navigator.clipboard)return navigator.clipboard.writeText(u).then(function(){say("Copied. Anyone with this link can join as a member.")}).catch(function(){})})})}));
  acts.appendChild(button(view.next.label,"go",function(){run(function(){return ask("ui/message",{role:"user",content:[{type:"text",text:view.next.say}]}).then(function(r){if(r&&r.isError)throw new Error("Type this instead: "+view.next.say)})})}));
  root.appendChild(acts);
}

function review(){
  var i=view.items[0];
  if(!i){head("Nothing waiting",view.brand.name);root.appendChild(el("p","sub","You’re all caught up."));return}
  head(i.title,view.total>1?view.total+" waiting":null);
  root.appendChild(el("p","sub","Asked by "+i.by+" for "+view.brand.name+". Nothing has changed yet."));
  if(i.note)root.appendChild(el("p","alert","Their note: "+i.note));
  i.alerts.forEach(function(a){root.appendChild(el("p","alert bad",a))});
  if(i.lines.length){var dl=el("dl");i.lines.forEach(function(l){
    var dd=el("dd");if(l.from){var w=el("span","was",l.from);w.setAttribute("aria-label","Was: "+l.from);dd.appendChild(w)}
    dd.appendChild(el("span",l.to?null:"none",l.to||"Removed"));dl.appendChild(el("div",null,null,el("dt",null,l.label),dd))});root.appendChild(dl)}
  var boxes=[],yes;
  if(i.picks.length){var ul=el("ul");i.picks.forEach(function(p){
    var body=el("div",null,null,el("b",null,p.title),el("p","text",p.text),p.meta?el("p","sub",p.meta):null);
    if(p.full){var more=button("Show all","link",function(e){e.preventDefault();body.children[1].textContent=p.full;more.remove()});body.appendChild(more)}
    p.alerts.forEach(function(a){body.appendChild(el("p","alert bad",a))});
    var row=el(i.choose&&!p.off&&i.token?"label":"div");
    if(row.tagName==="LABEL"){var c=el("input");c.type="checkbox";c.checked=true;c.value=p.n;c.onchange=count;boxes.push(c);row.appendChild(c)}
    row.appendChild(body);ul.appendChild(el("li",null,null,row))});root.appendChild(ul)}
  if(i.reasons.length)root.appendChild(el("p","sub why",i.reasons.join(". ")));
  function count(){var n=boxes.filter(function(b){return b.checked}).length;yes.dataset.off=n?"0":"1";yes.textContent=n===boxes.length?"Approve all "+n:"Approve "+n+" of "+boxes.length;lock()}
  var acts=el("div","acts");
  if(i.token){
    var go=function(d){return function(){run(function(){
      var a={token:i.token,decision:d};if(d==="approved"&&boxes.length&&!boxes.every(function(b){return b.checked}))a.only=boxes.filter(function(b){return b.checked}).map(function(b){return Number(b.value)});
      return call("decide_approval",a).then(function(r){
        take(r);var t=r.content[0].text;say(t);
        ask("ui/update-model-context",{content:[{type:"text",text:t}]}).catch(function(){})},
        function(e){return reload().then(function(){throw e})})})}};
    acts.appendChild(button("Reject",null,go("rejected")));yes=button("Approve","go",go("approved"));acts.appendChild(yes);
    if(i.blocked){yes.dataset.off="1";root.appendChild(el("p","alert",i.blocked))}
    root.appendChild(acts);if(boxes.length&&!i.blocked)count();lock();
  }else if(view.isOwner){acts.appendChild(button("Decide in Vybd","go",function(){open(view.url)}));root.appendChild(acts)}
  else root.appendChild(el("p","alert","Waiting for the owner to decide."));
}

var bus=null;try{bus=new BroadcastChannel("vybd-cards")}catch(e){}
function claim(){if(bus&&view&&!retired)bus.postMessage({card:view.card,brand:view.brand.id,at:at0})}
if(bus)bus.onmessage=function(e){var m=e.data;if(!view||retired||m.card!==view.card||m.brand!==view.brand.id)return;
  if(m.at>at0){retired=true;say("");draw()}else if(m.at<at0)claim()};

window.addEventListener("message",function(e){
  if(e.source!==host||!e.data||e.data.jsonrpc!=="2.0")return;var m=e.data;
  if(m.id!=null&&!m.method){var w=waiting[m.id];delete waiting[m.id];if(w)m.error?w[1](new Error(m.error.message||"That didn’t work.")):w[0](m.result||{});return}
  if(m.method==="ui/notifications/tool-result"){
    if(!take(m.params))return say("Open Vybd to see this.");claim();
    // An old conversation reopened: what it shows may be long decided.
    if(Date.now()-at>60000)run(reload)}
  else if(m.method==="ui/notifications/tool-cancelled")say("Stopped.");
  else if(m.method==="ui/notifications/host-context-changed")theme(m.params);
  else if(m.id!=null)post({id:m.id,result:{}});
});
if(window.IntersectionObserver)new IntersectionObserver(function(x){seen=x[x.length-1].isIntersecting}).observe(document.documentElement);
// Teammates change the brand from their own AI: keep the brand card current while it's on screen, for ten minutes.
setInterval(function(){if(view&&view.card==="brand"&&seen&&!document.hidden&&!busy&&!retired&&!document.getElementById("url")&&polls++<20)reload().catch(function(){})},30000);
new ResizeObserver(size).observe(document.documentElement);
ask("ui/initialize",{appInfo:{name:"Vybd",version:"1.0.0"},appCapabilities:{},protocolVersion:"2026-01-26"}).then(function(r){theme(r.hostContext);post({method:"ui/notifications/initialized",params:{}});size()});
})();
`;

export const CARD_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Vybd</title><style>${CSS}</style></head><body><main><p id="status" role="status"></p><div id="app"><p class="sub">Loading…</p></div></main><script>${JS}</script></body></html>`;

/** Hosts cache a card by its address, so the address changes whenever the card does. */
const version = createHash("sha256").update(CARD_HTML).digest("hex").slice(0, 10);
export const CARD_URIS = { brand: `ui://vybd/brand-${version}.html`, review: `ui://vybd/review-${version}.html` } as const;
export const CARD_MIME = "text/html;profile=mcp-app";
