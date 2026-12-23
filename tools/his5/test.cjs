const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm')
const src=fs.readFileSync(__dirname+'/local.js','utf8'),ctx={}
vm.runInNewContext(src.slice(0,src.indexOf('const el=id=>'))+';this.val=num',ctx)
const d={op:'未設定',stock:10,fluids:['NS'],state:'試算',items:[{liquid:'NS',size:100,bag:'NS 100 mL'}],targets:[80,100],lo:100}
const run=(change,mg=50,v=null,target=null)=>ctx.solve({...d,...change},mg,v,target)
test('fixed diluent and fixed total',()=>{
 assert.equal(ctx.val(run({mode:'定液'}).rows[0].amount),100)
 assert.equal(ctx.val(run({mode:'定總'}).rows[0].amount),95)
 assert.ok(run({mode:'定液'},50,95).rx.issue)
})
test('fixed concentration independent of container',()=>{
 const x={mode:'定濃',op:'固定',low:0.25}
 const a=run(x).rows[0],b=run({...x,items:[{liquid:'NS',size:500,bag:'NS 500 mL'}]}).rows[0]
 assert.equal(ctx.val(a.amount),195);assert.equal(ctx.val(b.amount),195)
 assert.equal(a.bags.length,0);assert.equal(b.bags.length,1)
})
test('dose plus diluent reaches the chosen volume',()=>{
 const x={mode:'濃度',op:'區間',lo:null,low:0.5,high:1}
 const a=run(x,50,75,80);assert.equal(ctx.val(a.rows[0].amount),75);assert.equal(a.rx.issue,'')
 assert.ok(run(x,50,70,80).rx.issue)
 assert.ok(run({...x,op:'<',high:0.5,low:null},50,95,100).rx.issue)
})
test('special boundaries and missing conditions',()=>{
 assert.ok(run({mode:'分劑量定總',split:50,hi:200}).stop)
 assert.ok(run({mode:'依導管',hi:200}).stop)
 assert.ok(run({state:'停算'}).stop)
 assert.equal(ctx.val(run({mode:'分劑量定液',split:50,hi:200}).rows[0].amount),200)
})
test('capacity check is inclusive at 110 percent',()=>{
 assert.equal(run({mode:'定總',lo:110}).rows[0].bags.length,1)
 assert.equal(run({mode:'定總',lo:110.001}).rows[0].bags.length,0)
})
test('reject earlier workbook layouts',()=>assert.throws(()=>ctx.joinBook([[[]],[[]]])))
