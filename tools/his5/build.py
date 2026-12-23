"""Build the local-only workbook view. No drug data is copied into the result."""
from pathlib import Path
import sys

def build(page, script):
    def replace(value, new):
        nonlocal page
        if page.count(value) != 1:
            raise ValueError('Check upstream template: ' + value[:60])
        page = page.replace(value, new)

    def section(start, end, new):
        i = page.index(start)
        replace(page[i:page.index(end, i)], new)

    section('<section id="dilution-print">','<div class="shell">','<section id="dilution-print"></section>')
    section('const DRUGS = ', '\n','const DRUGS = [];')
    section('<button onclick="window.print()', '</div>', '<button id="loadBook">選取 Excel</button><input id="pickBook" type="file" accept=".xlsx" hidden>\n')
    replace('  const localBox = d.ext_class','  const localBox = d.ext_class || d.ext_mgmt')
    replace('院內表未收錄此藥（僅 43 品項）','目前沒有配對的院內外滲資料')
    replace('監控參數表 · 全表僅 43 品項','依 Drug ID 配對')
    replace('本表未標註特別警示項目','請核對院內資料')
    replace('    <div class="hz">${chips}</div>', '    <div class="hz">${chips}</div>\n    <section id="doseCheck"></section>')
    replace('安定性表記載之溶解','本版原液／溶解濃度')
    replace("cell('稀釋後濃度',d.finalconc,true)","cell('最終濃度與體積條件',d.finalconc,true)")
    replace("cellYN('稀釋後避光',!!d.light,'需避光 ◎')","cell('稀釋後避光',d.light)")
    section('    資料來源：化療稀釋表格','    <b>本頁','    資料來自目前載入的主管維護工作表，未簽核，僅供院內核對。<br>\n')
    replace('/* 鍵盤 */','const baseCard=card; card=()=>{baseCard(); if(view[cur]) mountCheck(view[cur]);};\n/* 鍵盤 */')
    replace("  const q=document.getElementById('q');\n  if(e.key", "  if(e.target.closest('#doseCheck')) return;\n  const q=document.getElementById('q');\n  if(e.key")
    section("document.getElementById('topmeta').textContent =",'</script>',script+'\n')
    page=page.replace('1150914','院內核對稿')
    replace('</style>', """
    #doseCheck{padding:16px 20px;background:#eef7f5;border-block:1px solid #bccfcd}
    #doseCheck h3{font-size:16px;margin:0 0 10px} #doseCheck label{font-size:13px;font-weight:600}
    .rxinputs{display:flex;flex-wrap:wrap;gap:12px}
    .rxinputs input{display:block;box-sizing:border-box;width:145px;padding:8px;margin-top:5px;font:inherit;font-size:18px;border:1px solid #90aaa5;border-radius:5px}
    #doseCheck table{width:100%;font-size:14px;border-collapse:collapse;margin:10px 0}
    #doseCheck td,#doseCheck th{text-align:left;border-bottom:1px solid #ccdcd7;padding:7px 4px}
    #doseCheck tr.bad{color:#98221b;background:#ffefec}
    #doseCheck tr.manual{color:#7a4d0e;background:#fff4da}
    #doseCheck small{display:block;line-height:1.5;font-size:12px}
    .bookStatus{padding:9px 12px;color:#184946;background:#e0f0f1;font-size:12px;overflow-wrap:anywhere}
    .startBook{padding:28px;line-height:1.65}.startBook button{padding:10px 16px;background:#00626d;color:white;border:none;border-radius:5px;cursor:pointer}
    @media print{#dilution-print:after{content:"未簽核，請使用核定資料。"}}
    </style>""")
    return page

if __name__=='__main__':
    here=Path(__file__).resolve().parent
    result=build((here.parents[1]/'index.html').read_text(encoding='utf8'), (here/'local.js').read_text(encoding='utf8'))
    with Path(sys.argv[1]).open('x',encoding='utf8') as dest:
        dest.write(result)
