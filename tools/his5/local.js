async function readXlsx(file){
 const fail=()=>{throw Error('請選用相符的單表維護 .xlsx')};
 if(!file||file.size>5000000||file.size<22||!file.name.toLowerCase().endsWith('.xlsx'))fail();
 const buf=await file.arrayBuffer(),dv=new DataView(buf),u=i=>dv.getUint16(i,true),l=i=>dv.getUint32(i,true),dec=new TextDecoder();
 let p=buf.byteLength-22;
 while(p>0&&l(p)!==0x06054b50)p--;
 if(!p||u(p+10)>160)fail();
 let pos=l(p+16);const files=new Map();
 for(let j=0;j<u(p+10);j++){
  if(l(pos)!==0x02014b50)fail();
  let name=dec.decode(buf.slice(pos+46,pos+46+u(pos+28)));
  if(files.has(name))fail();
  files.set(name,{offset:l(pos+42),size:l(pos+20),method:u(pos+10)});
  pos+=46+u(pos+28)+u(pos+30)+u(pos+32);
 }
 async function xml(name){
  if(!files.has(name))fail();
  const {offset:o,size,method}=files.get(name);
  if(l(o)!==0x04034b50||![0,8].includes(method))fail();
  let f=o+30+u(o+26)+u(o+28),stream=new Blob([buf.slice(f,f+size)]).stream();
  if(method)stream=stream.pipeThrough(new DecompressionStream('deflate-raw'));
  const reader=stream.getReader(),parts=[];let len=0;
  for(;;){const {done,value}=await reader.read();if(done)break;
    len+=value.length;if(len>5000000){await reader.cancel();fail()}parts.push(value)}
  const s=await new Blob(parts).text();if(/<!DOCTYPE/i.test(s))fail();
  const doc=new DOMParser().parseFromString(s,'application/xml');if(doc.querySelector('parsererror'))fail();return doc;
 }
 const book=await xml('xl/workbook.xml'),sheets=book.getElementsByTagNameNS('*','sheet');
 const rel=await xml('xl/_rels/workbook.xml.rels')
 const strings=files.has('xl/sharedStrings.xml')?Array.from((await xml('xl/sharedStrings.xml')).getElementsByTagNameNS('*','si'),s=>s.textContent):[]
 async function sheet(name,width,allowFormulas){
   const sh=Array.from(sheets).find(x=>x.getAttribute('name')===name)
   if(!sh)fail()
   const path=Array.from(rel.getElementsByTagNameNS('*','Relationship')).find(x=>x.getAttribute('Id')===sh.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships','id'))?.getAttribute('Target')
   if(!path||! /^(?:\/xl\/)?worksheets\/sheet\d+\.xml$/.test(path))fail()
   const data=await xml(path.startsWith('/')?path.slice(1):'xl/'+path)
   const rows=[]
   for(const row of data.getElementsByTagNameNS('*','row')){
     const r=Array(width).fill('')
     for(const cell of row.getElementsByTagNameNS('*','c')){
       const col=cell.getAttribute('r').match(/^[A-Z]+/)[0]
       const i=Array.from(col).reduce((a,v)=>26*a+v.charCodeAt(0)-64,0)-1
       if(i>=width)continue
       if(cell.getElementsByTagNameNS('*','f')[0]){if(!allowFormulas.includes(i))fail();continue}
       const t=cell.getAttribute('t'),v=cell.getElementsByTagNameNS('*','v')[0]?.textContent
       if(t==='e')fail()
       if(t==='inlineStr')r[i]=cell.getElementsByTagNameNS('*','is')[0]?.textContent||''
       else if(v!=null&&v!=='')r[i]=t==='s'?strings[Number(v)]:t==='str'?v:Number(v)
     }
     if(r.some(x=>x!==''))rows.push(r)
   }
   return rows
 }
 const master=await sheet('主管維護',95,[9]),ids=new Set(master.slice(1).map(r=>r[0])),legacy=[];
 for(const [name,width] of [['監控參數',4],['外滲處理',5],['eviq-Extravasation',7],['調配',4]]){
   legacy.push((await sheet('1151030_'+name,width,[])).slice(1).filter(r=>r[0]&&!ids.has(r[0])));
 }
 return [master,await sheet('稀釋液規則',22,[0,2,3,4,5,6,7,8,9,10,11,19]),legacy]
}
const fmt=x=>Number.isFinite(x)?x.toLocaleString('en-US',{maximumFractionDigits:6,useGrouping:false}):'—';
function numberOf(s){
 s=String(s).trim();
 if(!s)return null;
 return /^(?:\d{1,8}(?:\.\d{1,6})?|\.\d{1,6})$/.test(s)&&Number(s)>0?Number(s):NaN;
}
function joinBook([master, rules, legacy]) {
  const valid=ok=>{if(!ok)throw Error('欄位、代碼、規則或數值異常，請核對主管維護表。')};
  const pos=x=>typeof x==='number' && x>0 && x<1e7 && +x.toFixed(6)===x;
  const [h,...rows]=master,[header,...source]=rules;
  valid(h[80]==='五類規則' && h[94]==='目標總量 6 mL' && h[0]==='Drug ID' && h[3]==='原液濃度' && h[10]==='最終濃度條件' && h[79]==='eviQ 2 補充說明' &&
        header[17]==='Drug ID' && header[21]==='原列分類' && source.length===233 && rows.length===86);
  const keyed=new Map(source.map(b=>[b[17]+'｜'+b[18],b]));
  valid(keyed.size===source.length);
  const ids=new Set();
  const result=rows.map(row=>{
    const [id,brand,gen,stock,unit,origin,n,version,raw,,op,low,high,special]=row;
    valid([id,brand,gen].every(s=>typeof s==="string"&&s.trim()) && !ids.has(id) && Number.isInteger(n) && n>=0 && n<=6);
    ids.add(id);
    valid(op==='固定'&&pos(low)&&!high||op==='未設定'||op==='區間'&&pos(low)&&pos(high)&&low<=high||op==='<'&&pos(high)||op==='≥'&&pos(low));
    const conc=op==='未設定'?null:op==='區間'?['range',low,high]:[op,op==='<'?high:low];
    const [cls,mode,lo,hi,fluidsRaw,state,reason,split,sourceUrl,...trg]=row.slice(80);
    const targets=trg.filter(x=>x!==''),fluids=String(fluidsRaw||'').split('/').filter(Boolean);
    const modes=['定液','定總','定濃','濃度','總量區間','分劑量定液','分劑量定總','依導管','依反應','需複核','不適用'];
    const classes=['固定稀釋液體積','固定最終體積','固定最終濃度','最終濃度區間','特殊條件'];
    valid(modes.includes(mode)&&cls===classes[Math.min(4,modes.indexOf(mode))]&&['試算','停算','待核'].includes(state));
    if(state!=='停算'){
     valid(!['需複核','不適用'].includes(mode)&&pos(stock)&&unit==='mg/mL'&&fluids.length&&fluids.every(x=>['NS','D5W','L-Ringers'].includes(x)));
     if(mode==='定濃')valid(op==='固定');
     if(mode==='濃度')valid(['區間','≥','<'].includes(op));
     if(mode==='濃度'||mode==='總量區間')valid(targets.length&&targets.every(pos)&&(!lo||pos(lo))&&(!hi||pos(hi))&&(!lo||!hi||hi>=lo));
     else if(mode!=='定濃'){valid(pos(lo));if(mode!=='定液'&&mode!=='定總')valid(pos(hi));if(mode.startsWith('分劑量'))valid(pos(split))}
    }
    const items=[];
    for(let j=0;j<n;j++){
      const key=id+'｜'+(j+1), b=keyed.get(key);
      valid(b);keyed.delete(key);
      const [liquid,size,lo,hi]=row.slice(14+4*j,18+4*j);
      const hold=b[21],na=hold==='不適用',block=hold==='暫停'||na;
      valid(['暫停','不適用','另核對','可試算'].includes(hold));
      if(!na)valid(typeof liquid==='string'&&liquid.trim()&&pos(size));
      if(!block)valid(['NS','D5W','L-Ringers'].includes(liquid)&&pos(stock)&&unit==='mg/mL'&&pos(size)&&liquid&&liquid!=='無');
      const cap=hi;
      
      items.push({liquid,size,note:b[16],stock,lo,hi:cap,na,block:block?b[15]||'原列暫停':'',warn:hold==='另核對'?b[15]||'需另核對':'',
        bag:na?'無':liquid+' '+size+' mL'+(b[20]?' '+b[20]:''),conc:b[16]?conc:null,
        bounds:b[14]==='區間'?[b[12],b[13]]:null,minExclusive:b[14]==='>'?b[12]:null,
        extra:b[16]?'':b[15],sourceRow:b[1],condition:b[14],min:b[12],max:b[13]});
    }
    const v=i=>String(row[i]??'');
    const stockText=stock?stock+' '+unit:raw;
    const dilution=v(38).replaceAll('{濃度}',String(stock))||stockText||'無配對資料';
    if(stock&&unit==='mg/mL'&&!v(38).includes('{濃度}')&&/\d+(?:\.\d+)?\s*mg\s*\/\s*ml\b/i.test(v(38)))valid(false);
    const d={cls,mode,lo,hi,fluids,state,reason,split,sourceUrl,targets,op,low,high,stock,id,gen,brand,dil_brand:brand,items,stockText,version,special,origin,
      dilution,recon:stockText,recon_stab:v(39),diluent:v(40),dil_stab:v(41),light:v(42),appear:v(43),container:v(44),ivset:v(45),
      finalconc:(conc?'現行條件 '+(op==='區間'?low+'–'+high:op+' '+conc[1])+' mg/mL　':'')+(v(46)?'原文備查 '+v(46):''),
      route:v(47),inftime:v(48),elim:v(49),hepatic:v(50),renal:v(51),note:v(52),caution:v(53),filter:v(54),niosh:v(55),haznote:v(56),
      monitor:v(57),ext_class:v(58),ext_mgmt:v(59),eviq:[66,73].filter(i=>v(i)).map(i=>({name:v(i),class:v(i+1),compress:v(i+2),antidote:v(i+3)}))};
    d.raw=raw; d.original=v(46);d.linked=[]; d._s=[gen,brand,id].join(' ').toLowerCase();
    return d;
  });
  valid(!keyed.size);
  const numbers=new Set();
  for(const d of result)for(const r of d.items){
    valid(Number.isInteger(r.sourceRow)&&r.sourceRow>=2&&r.sourceRow<=234&&!numbers.has(r.sourceRow));numbers.add(r.sourceRow);
    if(r.bounds)valid(pos(r.min)&&pos(r.max)&&r.min<=r.max);
    if(r.condition==='>'||r.condition==='總量≤')valid(pos(r.minExclusive||r.max));
    if(!r.note&&d.original&&!r.block)r.warn=r.warn||'本袋型 L 欄空白，其他列條件請另核對。';
  }
  if(legacy){
    valid(legacy.length===4&&legacy.every(g=>g.length===1));
    const rows=legacy.map(g=>g[0]),[monitor,ext,ev,prep]=rows;
    valid(monitor[0]&&rows.every(x=>x[0]===monitor[0]&&x[1]===monitor[1]&&x[3])&&!ids.has(monitor[0]));
    const candidates=result.filter(x=>x.gen===monitor[1]);
    valid(candidates.length===1);
    const d=candidates[0];
    valid(ext[2]===d.brand&&prep[2]===d.brand&&[monitor,ev].every(x=>[d.brand,d.gen].includes(x[2])));
    d.linked=rows;d._s+=' '+monitor[0].toLowerCase();
    for(const r of d.items)if(!r.block)r.warn=r.warn||'舊碼調配方式待核。';
  }
  return result;
}

function frac(s){
 const [i,f='']=String(s).split('.');return {n:BigInt(i+f),d:10n**BigInt(f.length)}
}
const div=(a,b)=>({n:a.n*b.d,d:a.d*b.n}),add=(a,b)=>({n:a.n*b.d+b.n*a.d,d:a.d*b.d}),sub=(a,b)=>({n:a.n*b.d-b.n*a.d,d:a.d*b.d});
const cmp=(a,b)=>{const t=a.n*b.d-b.n*a.d;return t>0n?1:t<0n?-1:0}
const num=z=>Number(z.n)/Number(z.d);
const show=z=>(z.n*1000000n%z.d?'約 ':'')+fmt(num(z));
const isTarget=d=>['濃度','總量區間'].includes(d.mode)
function capacity(d,t){
 const bags=[...new Map(d.items.filter(r=>!r.na&&!r.block&&d.fluids.includes(r.liquid)&&10n*t.n*frac(r.size).d<=11n*frac(r.size).n*t.d).map(r=>[r.bag,r])).values()].sort((a,b)=>a.size-b.size)
 return bags.map(r=>r.bag)
}
function solve(d,mg,vol=null,target=null,branch=''){
 if(d.state==='停算')return {stop:d.reason||'暫停試算'};
 if(!mg||![mg,vol,target].every(x=>x===null||Number.isFinite(x)&&x>0))return {stop:'請確認輸入值'};
 const dose=frac(mg),drug=div(dose,frac(d.stock));
 const check=t=>{
  if(cmp(t,drug)<=0)return '藥液量已達或超過目標總量';
  if(isTarget(d)&&((d.lo&&cmp(t,frac(d.lo))<0)||(d.hi&&cmp(t,frac(d.hi))>0)))return '超出表列總體積限制';
  const c=div(dose,t);
  if(d.op==='固定'&&cmp(c,frac(d.low))!==0)return '與固定最終濃度不符';
  if((d.low&&cmp(c,frac(d.low))<0)||(d.high&&cmp(c,frac(d.high))>0)||(d.op==='<'&&cmp(c,frac(d.high))===0))return '超出表列濃度限制';
  return ''
 };
 let totals=[],selected=d.lo;
 if(isTarget(d))totals=(target?[target]:d.targets).map(frac);
 else{
  if(d.mode==='分劑量定總'&&mg===d.split)return {stop:'院內原表未列分界等值，請核對仿單與處方。'};
  if(d.mode.startsWith('分劑量'))selected=mg<d.split?d.lo:d.hi;
  if(['依導管','依反應'].includes(d.mode)){
   if(!['1','2'].includes(branch))return {stop:d.mode==='依導管'?'請選擇給藥途徑。':'請確認前一週輸注反應。'};
   selected=branch==='1'?d.lo:d.hi
  }
  totals=[d.mode==='定濃'?div(dose,frac(d.low)):['定液','分劑量定液','依導管'].includes(d.mode)?add(frac(selected),drug):frac(selected)]
 }
 const rows=totals.map(t=>({total:t,amount:sub(t,drug),concentration:div(dose,t),issue:check(t),bags:capacity(d,t)}))
 let rx=null;
 if(vol!==null){
  const t=add(frac(vol),drug),fault=check(t);
  const wrong=(!isTarget(d)||target!==null)&&cmp(t,totals[0])!==0;
  rx={total:t,concentration:div(dose,t),bags:capacity(d,t),issue:fault||(wrong?'與指定體積不符':'')};
 }
 return {drug,rows,rx}
}
const el=id=>document.getElementById(id),q=el('q'),dose=el('dose'),vol=el('vol'),pane=el('pane'),sheet=el('sheet');
const esc=s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const norm=s=>s.normalize('NFKC').toLowerCase().replace(/[\s_()‐–-]/g,'');
const real=x=>x&&!/^(nil|無)$/i.test(x.trim());
let DRUGS=[],current=null,options=[],index=-1,handle=null,stamp='',busy=false;
function closePanel(){if(sheet.open)sheet.close();el('detail').textContent=''}
el('close').onclick=closePanel;
function detail(){
 const d=current;if(!d)return;
 const pair=(k,v)=>v?'<div class="pair"><b>'+esc(k)+'</b><span>'+esc(v)+'</span></div>':'';
 let html='<h3>調配與安定性</h3>'+pair('Drug ID',d.id)+pair('原液濃度',d.stockText)+pair('調配',d.dilution)+pair('溶解後保存',d.recon_stab)+pair('稀釋液',d.diluent)+pair('目前條件',d.finalconc.split('原文備查')[0])+pair('原表條件',d.original)+pair('稀釋後保存',d.dil_stab)+pair('避光',d.light)+pair('外觀',d.appear)+pair('容器',d.container)+pair('IV set',d.ivset)+pair('Filter',d.filter);
 if(d.linked.length){
  const [m,x,e,p]=d.linked;
  html+='<h3>舊碼原文 · 待核對</h3><div class="note">新舊調配說明不同。此區僅供比對，未用於試算。</div>'+pair('舊 Drug ID',m[0])+pair('現行原表',d.raw)+pair('舊調配',p[3])+pair('舊監控參數',m[3])+pair('舊院內外滲',x.slice(3).join(' ／ '))+pair('舊 eviQ',e.slice(3).join(' ／ '));
 }
 html+='<h3>注意事項與監測</h3>'+pair('危害註記',d.haznote)+pair('NIOSH',d.niosh)+pair('給藥途徑',d.route)+pair('輸注時間',d.inftime)+pair('注意事項',d.caution)+pair('備註',d.note)+pair('監控參數',d.monitor)+pair('排除途徑',d.elim)+pair('肝功能',d.hepatic)+pair('腎功能',d.renal);
 if(d.ext_class||d.ext_mgmt||d.eviq.length)html+='<h3>外滲處理</h3>'+pair('院內分類',d.ext_class)+pair('處理方式',d.ext_mgmt)+d.eviq.map(x=>pair('eviQ',x.name+'\n'+x.class+'\n'+[x.compress,x.antidote].filter(Boolean).join(' ／ '))).join('');
 html+='<h3>試算依據</h3>'+pair('資料版本',d.version)+pair('五類規則',d.cls)+pair('規則說明',d.reason)+pair('參考資料',d.sourceUrl)+pair('計算方式','固定稀釋液直接使用指定量。固定總體積及一般指定總量均扣除藥液。固定濃度先反推總量。袋身 110% 僅核容量，不改變處方。');
 for(const r of d.items)html+=pair('原表 '+r.sourceRow+' 列',[r.bag,r.block?'':('舊表總量 '+r.lo+'–'+r.hi+' mL'),r.note||'本列 L 欄空白',r.block||r.warn].filter(Boolean).join('\n'));
 el('dialogTitle').textContent=d.brand;el('detail').innerHTML=html;sheet.showModal();sheet.scrollTop=0;
}
function resetValues(){dose.value=vol.value='';closePanel()}
function choose(d,focus=false){
 if(current!==d)resetValues();
 current=d;index=-1;options=[];
 if(focus)q.value=d.brand;
 const active=d.state!=='停算';
 dose.disabled=vol.disabled=!active;
 pane.innerHTML='<div class="top"><div class="name"><b>'+esc(d.brand)+'</b><span>'+esc(d.gen)+'</span></div><button id="more" class="link">藥品資料 ↗</button></div><div id="answer"></div><div id="context"></div>';
 el('more').onclick=detail;
 if(active&&isTarget(d)){
  el('answer').insertAdjacentHTML('beforebegin','<div class="goal"><label for="goal">指定總量 mL</label><input id="goal" autocomplete="off" inputmode="decimal" placeholder="選填，加藥後總量"></div>');el('goal').oninput=renderAnswer;
 }
 if(active&&['依導管','依反應'].includes(d.mode)){
  const opts=d.mode==='依導管'?['中心靜脈','周邊靜脈']:['前週無輸注反應','前週有輸注反應'];
  el('answer').insertAdjacentHTML('beforebegin','<select id="branch" aria-label="特殊條件"><option value="">選擇條件</option><option value="1">'+opts[0]+'</option><option value="2">'+opts[1]+'</option></select>');el('branch').onchange=renderAnswer;
 }
 const context=[];
 if(active&&d.reason)context.push('<div class="tip"><b>核對　</b>'+esc(d.reason)+'</div>');
 if(d.linked.length)context.push('<div class="note">舊碼調配待核 ｜ 現行 '+esc(d.raw)+' ／ 舊調配 '+esc(d.linked[3][3])+'。監控與外滲原文見藥品資料。</div>');
 if(d.finalconc.startsWith('現行條件'))context.push('<div class="tip"><b>濃度限制　</b>'+esc(d.finalconc.split('原文備查')[0].replace('現行條件 ',''))+'</div>');
 if((d.original||d.special)&&(!d.finalconc.startsWith('現行條件')||!/^[<>≥≤0-9.\s~–-]+mg\/ml$/i.test(d.original)))context.push('<div class="tip"><b>原表條件　</b>'+esc(d.original||d.special)+'</div>');
 if(d.ext_class||d.eviq.length)context.push('<div class="tip"><b>外滲分類　</b>'+esc([d.ext_class?'院內 '+d.ext_class:'',...d.eviq.map(e=>'eviQ '+e.name+' · '+e.class)].filter(Boolean).join(' ／ '))+'</div>');
 if(real(d.haznote))context.push('<div class="tip"><b>危害註記　</b>'+esc(d.haznote)+'</div>');
 el('context').innerHTML=context.join('');
 renderAnswer();if(focus&&active){dose.focus();dose.select()}
}
function renderAnswer(){
 const d=current;if(!d)return;
 const a=el('answer'),mg=numberOf(dose.value),v=numberOf(vol.value),target=el('goal')?numberOf(el('goal').value):null;
 const note=x=>'<div class="note">'+esc(x)+'</div>';
 const lead='<div class="hint"><b>'+esc(d.cls)+'</b>'+(d.stockText?'<span>原液 '+esc(d.stockText)+'</span>':'')+(d.state==='待核'?'<b style="color:#914400">須人工核對</b>':'')+'</div>';
 if(d.state==='停算'){a.innerHTML=lead+note(d.reason)+(d.original?'':'<div class="tip">'+esc(d.dilution)+'</div>');return}
 if([v,mg,target].some(Number.isNaN)){a.innerHTML=lead+note('請填大於 0 的數字，最多六位小數。');return}
 if(!mg){a.innerHTML=lead+'<div class="empty"><h2>請輸入總劑量</h2><div class="muted">表列稀釋液　'+esc(d.fluids.join(' 或 '))+'</div></div>';return}
 const result=solve(d,mg,v,target,el('branch')?.value)
 if(result.stop){a.innerHTML=lead+note(result.stop);return}
 const {drug,rows,rx}=result,ok=rows.filter(r=>!r.issue),out=rows.filter(r=>r.issue)
 const fluids=d.fluids.join(' 或 ');
 let h=lead;
 if(rx){
  const label=rx.issue||(isTarget(d)&&!target&&!rows.some(r=>cmp(rx.total,r.total)===0)?'請確認目標總量':'')||(d.state==='待核'?'仍須人工核對':d.op==='未設定'?'符合體積條件，未判定濃度':'符合已設定的數值條件')
  h+='<div class="band '+(rx.issue?'bad':d.state==='待核'||!rx.bags.length?'warn':'')+'">已開 '+fmt(v)+' mL · '+esc(label)+'</div><div class="hint">實際總量 '+show(rx.total)+' mL　濃度 '+show(rx.concentration)+' mg/mL</div>';
  if(!rx.bags.length)h+=note('處方總量無可配對的表列袋型，請核對容量及液種。');
  if(isTarget(d)&&!target&&!rx.issue&&!rows.some(r=>cmp(rx.total,r.total)===0))h+=note('處方總量與預設值不同，請確認醫師指定總量。');
 }
 const title=d.state==='待核'?'試算稀釋液 · 待核對':'應開稀釋液';
 const unit='<small> mL</small>';
 if(ok.length===1){
  const r=ok[0];
  h+='<div class="direct"'+(d.state==='待核'?' style="background:#fff3d9;color:#774108"':'')+'><div>'+title+'</div><strong>'+esc(fluids)+'　'+show(r.amount)+' mL</strong><div>藥液 '+show(drug)+' mL　＋　稀釋液 '+show(r.amount)+' mL　＝　總量 '+show(r.total)+' mL</div><div>最終濃度 '+show(r.concentration)+' mg/mL</div></div>'
 }else if(ok.length>1){
  h+='<div class="band '+(d.state==='待核'?'warn':'')+'">'+esc(fluids)+'　·　藥液 '+show(drug)+' mL</div><div class="line head"><span>目標總量</span><span>濃度 mg/mL</span><span>'+title+'</span></div>';
  for(const r of ok)h+='<div class="line"><b>'+show(r.total)+unit+'</b><span>'+show(r.concentration)+'</span><strong>'+show(r.amount)+unit+'</strong></div>';
 }else{
  h+=note(rows.length===1?out[0].issue+'，不提供開立量。':'預設總量均未符合數值條件。請核對劑量及指定總體積。')
 }
 if(out.length&&ok.length)h+='<details><summary>未列入的總量（'+out.length+'）</summary>'+out.map(r=>'<div class="tip">'+show(r.total)+' mL　'+esc(r.issue)+'</div>').join('')+'</details>';
 const checked=ok.slice();
 if(rx&&!ok.some(r=>cmp(r.total,rx.total)===0))checked.unshift(rx);
 if(checked.length){
  const compact=checked.map(r=>'<div class="tip"><b>'+(r===rx?'已開':'')+'總量 '+show(r.total)+' mL</b>　'+esc(r.bags.join('、')||'無可用袋型，請核對')+'</div>').join('');
  if(ok.some(r=>!r.bags.length))h+=note('部分總量無符合容量的表列袋型。請另核對容器，不自動調整稀釋液量。');
  h+='<details '+(checked.length===1?'open':'')+'><summary>袋型容量核對 · 僅檢查 110% 上限</summary>'+compact+'<div class="tip">袋身標示容量不等於開立量。請核對實際裝量與液種。</div></details>';
 }
 if(ok.some(r=>r.amount.n*1000000n%r.amount.d))h+='<div class="tip">「約」為顯示近似值。試算不設取位容差，實際取量須複核。</div>';
 a.innerHTML=h;
}
function search(){
 const key=norm(q.value);
 if(current||dose.value||vol.value)resetValues();
 current=null;index=-1;dose.disabled=vol.disabled=true;
 options=DRUGS.filter(d=>norm(d._s).includes(key)).sort((x,y)=>Number(!norm(x.brand).startsWith(key))-Number(!norm(y.brand).startsWith(key))||x.brand.localeCompare(y.brand));
 if(!DRUGS.length)return;
 const exact=options.filter(d=>norm(d.brand)===key||norm(d.id)===key);
 if(key&&exact.length===1&&options.every(d=>d===exact[0]||!norm(d.brand).includes(key))){choose(exact[0]);return}
 if(key&&options.length===1){choose(options[0]);return}
 if(!key){
  pane.innerHTML='<div class="empty"><h2>查藥名，輸入總劑量</h2><span class="muted">直接看稀釋液與開立體積。已有處方時，再填入稀釋液 mL 核對。</span><div class="shortcuts"></div></div>';
  const box=pane.querySelector('.shortcuts');
  for(const d of options.filter(x=>x.state==='試算').slice(0,5)){
   const btn=document.createElement('button');btn.textContent=d.brand;btn.onclick=()=>choose(d,true);box.append(btn)
  }
  const btn=document.createElement('button');btn.textContent='全部 '+options.length+' 項';btn.onclick=showList;box.append(btn);return
 }
 showList();
}
function showList(){
 pane.innerHTML='<div class="bar"><h2>'+(options.length?'選擇品項 · '+options.length:'查無品項，請確認藥名')+'</h2><span class="muted">↑ ↓ 選擇　Enter 確認</span></div><div class="options">'+options.map((d,i)=>'<button class="opt" data-i="'+i+'"><b>'+esc(d.brand)+'</b><span>'+esc(d.gen)+'</span><i>›</i></button>').join('')+'</div>';
 pane.querySelectorAll('.opt').forEach(b=>b.onclick=()=>choose(options[Number(b.dataset.i)],true));
}
q.oninput=search;q.onfocus=()=>q.select();
q.onkeydown=e=>{
 if(e.isComposing)return;
 if(e.key==='Enter'){e.preventDefault();if(current){dose.focus();dose.select()}else if(index>=0)choose(options[index],true);return}
 if(!options.length||!['ArrowDown','ArrowUp'].includes(e.key))return;
 e.preventDefault();if(!pane.querySelector('.opt'))showList();
 index=(index<0?(e.key==='ArrowDown'?0:options.length-1):(index+(e.key==='ArrowDown'?1:-1)+options.length)%options.length);
 pane.querySelectorAll('.opt').forEach((b,i)=>{b.classList.toggle('pick',i===index);if(i===index)b.scrollIntoView({block:'nearest'})});
};
dose.oninput=vol.oninput=renderAnswer;
dose.onkeydown=e=>{if(e.key==='Enter'){vol.focus();vol.select()}};
vol.onkeydown=e=>{if(e.key==='Enter')vol.blur()};
el('clear').onclick=()=>{q.value='';resetValues();search();q.focus()};
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!sheet.open&&!e.isComposing)el('clear').click()});
function clearBook(msg){
 DRUGS=[];current=null;options=[];resetValues();q.value='';q.disabled=dose.disabled=vol.disabled=true;pane.textContent=msg;el('stamp').textContent='尚未連結資料';
}
function install(data,label){
 const rows=joinBook(data);DRUGS=rows;resetValues();q.disabled=false;q.value='';el('stamp').textContent=label+'　·　'+rows.length+' 品項';search();
}
async function loadLocal(file,continuous=false){
 install(await readXlsx(file),file.name+' · '+(continuous?'已連動':'更新後請重選')+' '+new Date().toLocaleTimeString('zh-TW'));stamp=file.lastModified+'-'+file.size;
}
async function syncBook(){
  if(busy||!handle)return;
  busy=true;
  try{
    const file=await handle.getFile();
    if(stamp!==file.lastModified+'-'+file.size)await loadLocal(file,true);
  }catch(e){handle=null;stamp='';clearBook('讀取失敗，已清除前次資料。請重新選擇正確版本。')}
  finally{busy=false}
}
async function chooseBook(){
  if(busy)return;
  if(!window.showOpenFilePicker){el('pickBook').click();return}
  try{
    const [selected]=await window.showOpenFilePicker({multiple:false,types:[{description:'Excel',accept:{'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':['.xlsx']}}]});
    handle=selected;stamp='';await syncBook();
  }catch(e){if(e.name!=='AbortError')el('pickBook').click()}
}
el('pickBook').onchange=async e=>{
  const file=e.target.files[0];if(!file||busy)return;
  handle=null;busy=true;
  try{await loadLocal(file)}catch(e){clearBook('讀取失敗，已清除前次資料。請核對單表維護版。')}
  finally{busy=false;e.target.value=''}
};
el('loadBook').onclick=chooseBook;
const snapshot=/*DATA*/null;
try{if(snapshot)install(snapshot,'五類版 · 內建 1151223 · 未連結 Excel');else clearBook('請連結本機五類規則 Excel。')}
catch(e){clearBook('內建資料驗證失敗，請選取正確工作簿。')}
window.addEventListener('focus',syncBook);
setInterval(()=>{if(!document.hidden)syncBook()},5000);
