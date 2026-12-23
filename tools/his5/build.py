from pathlib import Path
import sys
def build():
    here=Path(__file__).resolve().parent
    return (here/'quick.html').read_text().replace('/*ENGINE*/',(here/'local.js').read_text())
if __name__=='__main__':
    with Path(sys.argv[1]).open('x',encoding='utf8') as out:out.write(build())
