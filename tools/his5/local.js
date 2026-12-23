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
 const master=await sheet('主管維護',80,[9]),ids=new Set(master.slice(1).map(r=>r[0])),legacy=[];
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
function checkNotes(r,compare){
 if(r.warn)return r.warn;
 if(r.condition==='總量≤'&&compare(r.max)>0n)return '超過原表總量上限。';
 if(r.minExclusive&&compare(r.minExclusive)<=0n)return '原表要求大於 '+r.minExclusive+' mL，請核對下限。';
 if(r.bounds){
  const [lo,hi]=r.bounds;
  if(compare(lo)<0n||compare(hi)>0n)return '總體積落在公式範圍內，但與原表列出的 '+(lo===hi?lo:lo+'–'+hi)+' mL 不一致，請核對。';
 }
 return '';
}
// Compare unrounded quantities, using exact decimal products for edge cases.
function fraction(x){
 const [a,b='']=String(x).split('.');
 return [BigInt(a+b),10n**BigInt(b.length)];
}
function calculate(r,d,v){
 if(r.na)return {status:'na',label:'不適用',reason:r.block};
 if(r.block)return {status:'manual',label:'需人工核對',reason:r.block};
 if(!(d>0&&Number.isFinite(d)))return {status:'empty',label:'待輸入劑量'};
 const drug=d/r.stock,low=r.lo-drug,high=r.hi-drug;
 const [D,P]=fraction(d),[S,Q]=fraction(r.stock);
 const [V,W]=fraction(v>0&&Number.isFinite(v)?v:0);
 const totalNum=D*Q*W+V*S*P,totalDen=P*S*W;
 const compare=x=>{const [A,B]=fraction(x);return totalNum*B-A*totalDen};
 const z={drug,low,high};
 if(high<=0||low<0)return {...z,status:'manual',label:'需人工核對',reason:high<=0?'上限不大於 0，無正值區間。':'公式得出負的稀釋液下限，不自動修正。'};
 z.range=(low===0?'大於 0 至 '+fmt(high):low===high?fmt(low):fmt(low)+' – '+fmt(high));
 if(v===null)return {...z,status:r.warn?'manual':'info',label:r.warn?'需人工核對':'待輸入體積',reason:r.warn};
 if(!(v>0&&Number.isFinite(v)))return {...z,status:'invalid',label:'請檢查體積'};
 z.total=v+drug;z.concentration=d/z.total;
 if(r.conc){
  const [op,min,max]=r.conc;
  const cmp=x=>{const [a,b]=fraction(x);return D*totalDen*b-P*totalNum*a};
  z.concOK=op==='range'?cmp(min)>=0n&&cmp(max)<=0n:op==='<'?cmp(min)<0n:op==='>'?cmp(min)>0n:op==='≥'?cmp(min)>=0n:cmp(min)<=0n;
 }
 const under=compare(r.lo)<0n,over=compare(r.hi)>0n;
 z.volume=under?'低於下限':over?'高於上限':'表列範圍內';
 const reasons=[];
 if(under||over){const gap=under?low-v:v-high;reasons.push(z.volume+' '+(gap<0.000001?'不到 0.000001':fmt(gap))+' mL。')}
 if(z.concOK===false)reasons.push('計算濃度不符合 L 欄數值條件。');
 const warning=under||over?r.warn:checkNotes(r,compare);
 z.warning=warning;
 if(warning)reasons.push(warning);
 if(under||over||z.concOK===false)return {...z,status:'bad',label:under||over?'體積'+z.volume:'濃度超出表列範圍',reason:reasons.join(' ')};
 if(warning)return {...z,status:'manual',label:'體積範圍內，需核對',reason:warning};
 return {...z,status:'ok',label:z.concOK===true?'體積、濃度符合':'體積符合',reason:z.concOK===true?'體積及濃度符合表列範圍。':'僅核對表列體積，未判定濃度。'};
}

// Fixed schema. Do not take cached spreadsheet formula values as clinical inputs.
function joinBook([master, rules, legacy]) {
  const valid=ok=>{if(!ok)throw Error('欄位、代碼、規則或數值異常，請核對主管維護表。')};
  const pos=x=>typeof x==='number' && x>0 && x<1e7 && +x.toFixed(6)===x;
  const [h,...rows]=master,[header,...source]=rules;
  valid(h[0]==='Drug ID' && h[3]==='原液濃度' && h[10]==='最終濃度條件' && h[79]==='eviQ 2 補充說明' &&
        header[17]==='Drug ID' && header[21]==='原列分類' && source.length===233 && rows.length===86);
  const keyed=new Map(source.map(b=>[b[17]+'｜'+b[18],b]));
  valid(keyed.size===source.length);
  const ids=new Set();
  const result=rows.map(row=>{
    const [id,brand,gen,stock,unit,origin,n,version,raw,,op,low,high,special]=row;
    valid([id,brand,gen].every(s=>typeof s==="string"&&s.trim()) && !ids.has(id) && Number.isInteger(n) && n>=0 && n<=6);
    ids.add(id);
    valid(op==='未設定'||op==='區間'&&pos(low)&&pos(high)&&low<=high||op==='<'&&pos(high)||op==='≥'&&pos(low));
    const conc=op==='未設定'?null:op==='區間'?['range',low,high]:[op,op==='<'?high:low];
    const items=[];
    for(let j=0;j<n;j++){
      const key=id+'｜'+(j+1), b=keyed.get(key);
      valid(b);keyed.delete(key);
      const [liquid,size,lo,hi]=row.slice(14+4*j,18+4*j);
      const hold=b[21],na=hold==='不適用',block=hold==='暫停'||na;
      valid(['暫停','不適用','另核對','可試算'].includes(hold));
      if(!na)valid(typeof liquid==='string'&&liquid.trim()&&pos(size));
      if(!block)valid(['NS','D5W','L-Ringers'].includes(liquid)&&pos(stock)&&unit==='mg/mL'&&pos(lo)&&pos(hi)&&lo<=hi&&pos(size)&&liquid&&liquid!=='無');
      const cap=Math.min(hi,Number((size*1.10).toFixed(8)));
      if(!block)valid(lo<=cap);
      items.push({liquid,size,note:b[16],stock,lo,hi:cap,na,block:block?b[15]||'原列暫停':'',warn:hold==='另核對'?b[15]||'需另核對':'',
        bag:na?'無':liquid+' '+size+' mL'+(b[20]?' '+b[20]:''),conc:b[16]?conc:null,
        bounds:b[14]==='區間'?[b[12],b[13]]:null,minExclusive:b[14]==='>'?b[12]:null,
        extra:b[16]?'':b[15],sourceRow:b[1],condition:b[14],min:b[12],max:b[13]});
    }
    const v=i=>String(row[i]??'');
    const stockText=stock?stock+' '+unit:raw;
    const dilution=v(38).replaceAll('{濃度}',String(stock))||stockText||'無配對資料';
    if(stock&&unit==='mg/mL'&&!v(38).includes('{濃度}')&&/\d+(?:\.\d+)?\s*mg\s*\/\s*ml\b/i.test(v(38)))valid(false);
    const d={id,gen,brand,dil_brand:brand,items,stockText,version,special,origin,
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

// Use the full dose branches from the workbook. Never extrapolate an omitted boundary.
function restrict(r,dose){
 const note=String(r.note||'').replace(/\s+/g,'');
 const paths=[...note.matchAll(/([<>≧≥])([\d.]+)mgin(NS|D5W)([\d.]+)ml/ig)];
 if(paths.length===2&&r.warn){
  const keep=paths.filter(([,op,a])=>op==='<'?dose<+a:op==='>'?dose>+a:dose>=+a);
  if(keep.length!==1)return {stop:'原表未明列這個劑量的袋型，請人工核對。'};
  const [,, ,liquid,mL]=keep[0],size=Number(mL);
  if(liquid!==r.liquid||size!==r.size)return {stop:'此劑量原文列 '+liquid+' '+mL+' mL，與本袋型不同。',outside:true};
  return {rule:{...r,bounds:[size,size],min:size,max:size}};
 }
 if(r.warn&&/體重|幫浦|試驗計畫|恩慈/.test(r.warn))return {stop:r.warn};
 if(r.warn&&/^\d+(?:\.\d+)?mg\/ml$/i.test(note)){
   const c=Number(note.replace(/mg\/ml/i,''));
   if(c>0)return {rule:{...r,conc:['range',c,c]}};
 }
 const route=note.match(/中心靜脈.*?([0-9]+)ml.*?周邊靜脈.*?([0-9]+)ml/);
 if(route&&r.warn)return {rule:{...r,warn:r.size===+route[1]?'限中心靜脈導管，請核對途徑。':r.size===+route[2]?'限周邊靜脈導管，請核對途徑。':r.warn}};
 return {rule:r};
}
// Exact total-volume limits. Only display two-decimal values inside the intersection.
function frac(x){const [n,d]=fraction(x);return {n,d,open:false}}
function quotient(x,y,open=false){const a=frac(x),b=frac(y);return {n:a.n*b.d,d:a.d*b.n,open}}
function cmp(a,b){const delta=a.n*b.d-b.n*a.d;return delta<0n?-1:delta>0n?1:0}
function minus(a,b){return {n:a.n*b.d-b.n*a.d,d:a.d*b.d,open:a.open}}
function interval(r,dose){
 const drug=quotient(dose,r.stock);
 let lo=frac(r.lo),hi=frac(r.hi);
 const floor=x=>{if(cmp(x,lo)>0||cmp(x,lo)===0&&x.open)lo=x};
 const ceil=x=>{if(cmp(x,hi)<0||cmp(x,hi)===0&&x.open)hi=x};
 if(r.bounds){floor(frac(r.min));ceil(frac(r.max))}
 if(r.condition==='總量≤')ceil(frac(r.max));
 if(r.minExclusive)floor({...frac(r.minExclusive),open:true});
 if(r.conc){
   const [op,a,b]=r.conc;
   if(op==='range'){floor(quotient(dose,b));ceil(quotient(dose,a))}
   else if(op==='<'||op==='≤')floor(quotient(dose,a,op==='<'));
   else ceil(quotient(dose,a,op==='>'));
 }
 const l=minus(lo,drug),h=minus(hi,drug);
 if(cmp(l,h)>0||cmp(l,h)===0&&(l.open||h.open)||h.n<=0n)return {fail:'體積與表列限制無交集'};
 if(l.n<0n)return {fail:'藥液超過表列下限，須人工核對',review:true};
 const left=(l.n*100n+l.d-1n+(l.open?1n:0n))/l.d,right=(h.n*100n-(h.open?1n:0n))/h.d;
 const start=left<1n?1n:left;
 if(start>right)return {fail:'無符合條件的兩位小數值，請核對精度',review:true};
 const a=Number(start)/100,b=Number(right)/100;
 const label=a===b?fmt(a):fmt(a)+'–'+fmt(b);
 return {a,b,label};
}
function reviewBag(r,dose,vol){
 if(!r.na&&!r.block){
   const branch=restrict(r,dose);
   if(branch.stop)return {kind:branch.outside?'out':'review',range:'—',msg:branch.stop};
   r=branch.rule;
 }
 const z=calculate(r,dose,vol);
 if(r.na||r.block||!z.range)return {kind:r.na?'na':'review',msg:z.reason,range:'—'};
 const x=interval(r,dose);
 const bad=vol!==null&&z.status==='bad';
 if(x.fail)return {kind:x.review?'review':'out',msg:x.fail,range:'—'};
 const flag=r.warn||z.warning;
 if(vol!==null){
   const v=frac(vol),drug=quotient(dose,r.stock);
   const total={n:v.n*drug.d+drug.n*v.d,d:v.d*drug.d};
   if(bad||r.bounds&&(cmp(total,frac(r.min))<0||cmp(total,frac(r.max))>0)||r.minExclusive&&cmp(total,frac(r.minExclusive))<=0||r.condition==='總量≤'&&cmp(total,frac(r.max))>0)
    return {kind:'bad',range:x.label,msg:bad?z.label:'總量不符原表'};
 }
 return {kind:flag?'review':'match',range:x.label,msg:flag||''};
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
 html+='<h3>試算依據</h3>'+pair('資料版本',d.version)+pair('計算方式','總體積取表列上下限、袋身 110% 上限及已結構化的條件交集，再扣除藥液體積。範圍向內取至小數兩位。未自動判定給藥途徑、體重及其他文字限制。');
 for(const r of d.items)html+=pair('原表 '+r.sourceRow+' 列',[r.bag,r.block?'':('公式總量 '+r.lo+'–'+r.hi+' mL'),r.note||'本列 L 欄空白',r.block||r.warn].filter(Boolean).join('\n'));
 el('dialogTitle').textContent=d.brand;el('detail').innerHTML=html;sheet.showModal();sheet.scrollTop=0;
}
function resetValues(){dose.value=vol.value='';closePanel()}
function choose(d,focus=false){
 if(current!==d)resetValues();
 current=d;index=-1;options=[];
 if(focus)q.value=d.brand;
 const active=d.items.some(r=>!r.block&&!r.na);
 dose.disabled=vol.disabled=!active;
 pane.innerHTML='<div class="top"><div class="name"><b>'+esc(d.brand)+'</b><span>'+esc(d.gen)+'</span></div><button id="more" class="link">藥品資料 ↗</button></div><div id="answer"></div><div id="context"></div>';
 el('more').onclick=detail;
 const context=[];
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
 const a=el('answer'),doseN=numberOf(dose.value),v=numberOf(vol.value);
 const bags=[...new Set(d.items.map(r=>r.bag))].join('、');
 if(!d.items.length){a.innerHTML='<div class="note">此品項只有原調配資料，未提供 HIS5 袋型。請查藥品資料。</div>';return}
 if(dose.disabled){a.innerHTML='<div class="note">'+esc(d.items[0].na?'原表未列稀釋液，袋型計算不適用。':'暫停自動試算。'+d.items[0].block)+'</div>'+(!d.items[0].na?'<div class="tip">'+esc(bags)+'</div>':'')+'<div class="tip">'+esc(d.dilution)+'</div>';return}
 const stock=d.items[0].stock;
 const hint='<div class="hint"><span>原液 <b>'+esc(d.stockText)+'</b></span>';
 if(!doseN||Number.isNaN(v)){
   a.innerHTML=hint+'</div>'+(doseN===null&&!Number.isNaN(v)?'<div class="empty"><h2>輸入總劑量，即可換算稀釋液體積</h2><span class="muted">表列袋型　'+esc(bags)+'</span></div>':'<div class="note">'+(Number.isNaN(v)?'已開稀釋液體積':'總劑量')+'請填大於 0 的數字，最多六位小數。</div>');return
 }
 const drug=doseN/stock,total=v+drug;
 const rows=d.items.map(r=>({r,...reviewBag(r,doseN,v)}));
 if(rows.every(y=>y.kind==='out'&&y.msg.startsWith('此劑量原文列'))){
   a.innerHTML=hint+'</div><div class="note">'+esc(rows[0].msg)+'原表與袋型無法配對，暫不提供開立量。</div>';return
 }
 const hits=rows.filter(y=>y.kind==='match'),review=rows.filter(y=>y.kind==='review'),others=rows.filter(y=>!['match','review'].includes(y.kind));
 const head='<div class="line head"><span>稀釋液</span><span>袋型 mL</span><span>開立體積 mL</span></div>';
 function lines(items){
  const grouped=[];
  for(const y of items){
   const same=grouped.find(g=>g.r.size===y.r.size&&g.range===y.range&&g.msg===y.msg&&g.kind===y.kind&&y.r.bag.endsWith(' mL')&&g.r.bag.endsWith(' mL')&&!g.fluids.includes(y.r.liquid));
   if(same)same.fluids.push(y.r.liquid);else grouped.push({...y,fluids:[y.r.liquid]})
  }
  grouped.sort((x,y)=>x.r.size-y.r.size);
  return grouped.map(({r,range,msg,kind,fluids})=>'<div class="line '+kind+'"><b>'+esc(fluids.join(' 或 '))+'</b><span>'+esc(r.bag.slice(r.liquid.length).trim().replace(' mL',''))+'</span><strong>'+esc(range)+'</strong>'+(msg?'<em>'+esc(msg)+'</em>':'')+'</div>').join('')
 }
 let html=hint+'<span>藥液 <b>'+fmt(drug)+' mL</b></span>'+(v!==null?'<span>總量 <b>'+fmt(total)+' mL</b></span><span>最終濃度 <b>'+fmt(doseN/total)+' mg/mL</b></span>':'')+'</div><div id="results">';
 if(hits.length){
  const first=hits[0],single=hits.every(y=>y.range===first.range&&y.r.size===first.r.size&&y.r.bag.endsWith(' mL'));
  if(single){
   const bags=hits.map(y=>y.r.liquid).join(' 或 ');
   html+='<div class="direct"><div>'+(v===null?'稀釋液開立體積 · 已扣藥液量':fmt(v)+' mL 符合下列'+(hits.every(y=>y.r.conc)?'體積及濃度':'體積')+'條件')+'</div><strong>'+esc(bags)+'　'+esc(first.range)+' mL</strong><span>使用 '+esc(first.r.size)+' mL 袋型</span></div>';
  }else html+='<div class="band">'+(v===null?'稀釋液開立範圍 · 已扣藥液量':fmt(v)+' mL 符合下列袋型的'+(hits.every(y=>y.r.conc)?'體積及濃度':'體積')+'條件')+'</div>'+head+lines(hits);
  html+='<div class="tip">'+(hits.every(y=>y.r.conc)?'已納入表列濃度限制。':'僅核對表列體積，未判定最終濃度。')+(v!==null?'請比對處方的稀釋液種類及袋型。':'')+'</div>';
 }else if(!review.length){
   html+='<div class="band bad">'+(v!==null?'已開體積未符合任何表列袋型':'此劑量無符合表列條件的袋型')+'</div>';
 }
 if(review.length){
  if(review.every(y=>y.range==='—'&&y.msg===review[0].msg)){
   html+='<div class="note">'+esc(review[0].msg)+'</div>';
  }else html+='<div class="band warn">'+(hits.length?'其他袋型須核對':'須人工核對 · 不可直接開立')+'</div>'+head.replace('開立體積','試算體積')+lines(review)
 }
 if(others.length){
  const body=head+lines(others);
  html+=hits.length||review.length?'<details><summary>不符合的袋型（'+others.length+'）</summary>'+body+'</details>':body;
 }
 a.innerHTML=html+'</div>';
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
  for(const d of options.filter(x=>x.items.some(r=>!r.block&&!r.warn)).slice(0,5)){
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
try{if(snapshot)install(snapshot,'內建 1151223 · 未連結 Excel');else clearBook('請連結本機單表維護 Excel。')}
catch(e){clearBook('內建資料驗證失敗，請選取正確工作簿。')}
window.addEventListener('focus',syncBook);
setInterval(()=>{if(!document.hidden)syncBook()},5000);
