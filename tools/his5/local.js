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
 return [await sheet('主管維護',80,[9]),await sheet('稀釋液規則',22,[0,2,3,4,5,6,7,8,9,10,11,19])]
}
const fmt=x=>Number.isFinite(x)?x.toLocaleString('en-US',{maximumFractionDigits:6,useGrouping:false}):'—';
function numberOf(s){
 s=String(s).trim();
 if(!s)return null;
 return /^(?:\d{1,8}(?:\.\d{1,6})?|\.\d{1,6})$/.test(s)&&Number(s)>0?Number(s):NaN;
}
function checkNotes(r,compare){
 if(r.warn)return r.warn;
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
function joinBook([master, rules]) {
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
    valid(id && !ids.has(id) && brand && gen && Number.isInteger(n) && n>=0 && n<=6);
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
      if(!block)valid(['NS','D5W','L-Ringers'].includes(liquid)&&pos(stock)&&unit==='mg/mL'&&pos(lo)&&pos(hi)&&lo<=hi&&pos(size)&&liquid&&liquid!=='無');
      const cap=Math.min(hi,Number((size*1.10).toFixed(8)));
      if(!block)valid(lo<=cap);
      items.push({stock,lo,hi:cap,na,block:block?b[15]||'原列暫停':'',warn:hold==='另核對'?b[15]||'需另核對':'',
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
    d._f=computeFlags(d); d._s=[gen,brand,id].join(' ').toLowerCase();
    return d;
  });
  valid(!keyed.size);return result;
}

function mountCheck(d){
  const area=document.getElementById('doseCheck');
  area.innerHTML='<h3>HIS5 稀釋液檢核　'+esc(d.stockText)+'</h3><small>'+esc(d.id)+'　'+esc(d.version)+'</small>';
  if(!d.items.length){area.innerHTML+='<p>本品項沒有 HIS5 規則。</p>';return}
  if(d.items.some(r=>!r.block))area.innerHTML+='<div class="rxinputs"><label>總劑量 mg<input id="rxDose" inputmode="decimal" autocomplete="off"></label><label>開立稀釋液 mL<input id="rxVolume" inputmode="decimal" autocomplete="off"></label></div>';
  area.innerHTML+='<div id="rxResult"></div><small>'+esc(d.special)+'</small><small>範圍已扣藥液。開立量不含藥液。核對稿，請另查適用條件。</small>';
  function update(){
    const dose=numberOf(document.getElementById('rxDose')?.value||''),vol=numberOf(document.getElementById('rxVolume')?.value||'');
    let result='<table><thead><tr><th>袋型</th><th>稀釋液 mL</th><th>判讀與核對事項</th></tr></thead><tbody>';
    for(const r of d.items){
      const z=calculate(r,dose,vol);
      const msg=[z.label,z.reason];
      if(!r.block && (Number.isNaN(dose)||Number.isNaN(vol))){msg[0]='請確認正數輸入';z.status='bad'}
      if(!r.block&&!r.warn&&r.extra)msg.push(r.extra);
      if(!r.block&&r.warn&&!msg.includes(r.warn))msg.push(r.warn);
      if(!r.block&&z.status==='info'&&r.bounds&&(r.lo<r.bounds[0]||r.hi>r.bounds[1]))msg.push('公式與原文體積有差異，請核對。');
      if(!r.block&&z.total!=null&&!Number.isNaN(vol)){
        if(r.condition==='總量≤'&&z.total>r.max||r.condition==='≥'&&z.total<r.min){z.status='manual';msg[0]='核對體積限制'}
        msg.push('濃度 '+fmt(z.concentration)+' mg/mL');
      }
      result+='<tr class="'+z.status+'"><td>'+esc(r.bag)+'</td><td>'+esc(z.range||'—')+'</td><td>'+esc(msg.shift())+'<small>'+esc(msg.filter(Boolean).join(' '))+'</small></td></tr>';
    }
    document.getElementById('rxResult').innerHTML=result+'</tbody></table>';
  }
  area.oninput=update;update();
}

const el=id=>document.getElementById(id);
const banner=document.createElement('div');
banner.className='bookStatus';
el('q').parentElement.before(banner);
document.body.dataset.view='list';
let handle=null,stamp='',busy=false;
function clearBook(message){
  DRUGS.length=0;view=[];cur=0;
  document.body.dataset.view='list';el('list').textContent='';el('count').textContent='';el('topmeta').textContent='未載入 · 未簽核';
  banner.textContent=message;
  el('pane').innerHTML='<div class="startBook"><h2>化療調配與稀釋液</h2><p>選取本機的單表維護 Excel，資料僅在此頁讀取。</p><button id="startBook">選取 Excel</button></div>';
  el('startBook').onclick=chooseBook;
}
async function loadLocal(file, continuous=false){
  const rows=joinBook(await readXlsx(file));
  DRUGS.splice(0,DRUGS.length,...rows);
  active.clear();cur=0;el('q').value='';
  document.querySelectorAll('#filters .on').forEach(e=>e.classList.remove('on'));
  stamp=file.lastModified+'-'+file.size;
  el('topmeta').textContent=rows.length+' 品項 · 院內核對稿';
  banner.textContent=file.name+' ｜ '+(continuous?'已連動':'更新後請重選檔案')+' ｜ '+new Date().toLocaleTimeString('zh-TW')+'　未簽核';
  document.body.dataset.view='list';render();el('q').focus();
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
clearBook('請選擇主管維護工作簿');
window.addEventListener('focus',syncBook);
setInterval(()=>{if(!document.hidden)syncBook()},5000);
