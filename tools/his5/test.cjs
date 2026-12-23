// node --test tools/his5/test.cjs
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const src=fs.readFileSync(__dirname+'/local.js','utf8');
const ctx={computeFlags:()=>[]};
vm.runInNewContext(src.slice(0,src.indexOf('function mountCheck')),ctx);

function fixture(){
  const master=[Array(80).fill('')], rules=[Array(22).fill('')];
  Object.assign(master[0],{0:'Drug ID',3:'原液濃度',10:'最終濃度條件',79:'eviQ 2 補充說明'});
  Object.assign(rules[0],{17:'Drug ID',21:'原列分類'});
  for(let i=0;i<86;i++){
    const row=Array(80).fill(''), n=i<61?3:2;
    Object.assign(row,{0:'TEST_'+i,1:'Demo',2:'Test',3:10,4:'mg/mL',6:n,10:'區間',11:0.1,12:2,38:'{濃度} mg/mL'});
    for(let j=0;j<n;j++){
      row.splice(14+4*j,4,'NS',100,100,110);
      const r=Array(22).fill('');
      Object.assign(r,{1:rules.length+1,16:'test',17:row[0],18:j+1,21:'可試算'});
      rules.push(r);
    }
    master.push(row);
  }
  return [master,rules];
}
test('shared concentration drives every bag, preparation and upper limit',()=>{
  const file=fixture();
  file[0][1][3]=5;
  const a=ctx.joinBook(file)[0];
  assert.equal(a.dilution,'5 mg/mL');
  for(const r of a.items){
    assert.equal(ctx.calculate(r,50,90).status,'ok');
    assert.equal(ctx.calculate(r,50,100).status,'ok');
    assert.equal(ctx.calculate(r,50,101).status,'bad');
  }
});
test('reject missing and duplicate links and invalid limits',()=>{
  for(const bad of [x=>x[0].pop(),x=>x[0][1][0]=x[0][2][0],x=>x[1][1][17]='WRONG',x=>x[0][1][3]=0,x=>x[0][1][16]=150]){
    const f=fixture();bad(f);assert.throws(()=>ctx.joinBook(f));
  }
});
test('no dilution or held rows do not return a range',()=>{
  const f=fixture();f[1][1][21]='暫停';f[1][2][21]='不適用';
  const r=ctx.joinBook(f)[0].items;
  assert.equal(ctx.calculate(r[0],10,99).status,'manual');
  assert.equal(ctx.calculate(r[1],10,99).status,'na');
});
