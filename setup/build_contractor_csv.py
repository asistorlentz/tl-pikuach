# Builds contractor_price_items.csv (src='contractor') for table price_items from the private Dekel Excel
# "מאגר_דקל_03-2019_מעודכן_למדד_12-2026.xlsx". No price data is kept in this repo.
# Usage: python3 build_contractor_csv.py <source.xlsx> <out.csv>   – then load the CSV (see setup/price_items.sql).
# BASE = index 03/2019, CUR = current index; price_now = price_base * CUR / BASE.
import re, csv, sys
from openpyxl import load_workbook
SRC, OUT = sys.argv[1], sys.argv[2]
BASE, CUR = 150.9543, 191.5741
HEB = 'א-ת'
def clean(t):
    if t is None: return ''
    t = str(t).replace('״', '"').replace('“', '"').replace('”', '"')
    t = re.sub(r'(?<=")׳', 'י', t)                              # ע"׳ -> ע"י
    t = re.sub(rf'(?<=[{HEB}]{{3}})׳', 'י', t)                   # בלוק׳ -> בלוקי (OCR read final yod as geresh)
    t = t.replace('׳', "'")
    t = re.sub(rf'(?<=[{HEB}"])0(?=[{HEB}"])', 'ס', t)            # 0"מ / חר0ה -> ס
    t = re.sub(rf'(?<![\d.,/])0(?=[{HEB}"])', 'ס', t)
    t = re.sub(rf'(?<=[{HEB}])0(?![\d.,/])', 'ס', t)
    t = re.sub(rf'(?<=[{HEB}])□', 'ם', t)
    t = re.sub(rf'(?<=[{HEB}]{{4}})"(?=[{HEB}](?![{HEB}]))', 'י', t)   # ביטומנ"ם -> ביטומנים (OCR read yod as gershayim)
    t = re.sub(rf'(?<![{HEB}])ם(?=[{HEB}])', 'ס', t)              # a word never starts with final mem: םה"כ / םלארי -> ס
    t = re.sub(r'\s*סה"כ\s*ל.*$', '', t)                        # page-total text glued to the last item of a subchapter
    return re.sub(r'\s+', ' ', t).strip()
UNIT = {'נקי': "נק'", 'יחי': "יח'"}
ws = load_workbook(SRC).active
rows = list(ws.iter_rows(min_row=3, max_row=19520, values_only=True))
items, ch, sub, cur = [], '', '', None
for r in rows:
    a, b, c, d = r[:4]
    if isinstance(a, int) and not isinstance(a, bool):          # later chapters are stored as whole numbers (2, 3, …)
        ch = f'{a:02d} {clean(b)}'; sub = ''; cur = None; continue
    if isinstance(a, float):
        i = int(a); frac = repr(a).split('.')[1]
        if frac == '0': ch = f'{i:02d} {clean(b)}'; sub = ''
        elif len(frac) <= 3: sub = f'{i:02d}.{frac.ljust(3, "0")} {clean(b)}'
        cur = None; continue
    a = a.strip() if isinstance(a, str) else a
    if isinstance(a, str) and re.fullmatch(r'\d\d', a): ch = f'{a} {clean(b)}'; sub = ''; cur = None; continue
    if isinstance(a, str) and re.fullmatch(r'\d\d\.\d\d\d?', a):
        x, y = a.split('.'); sub = f'{x}.{y.ljust(3, "0")} {clean(b)}'; cur = None; continue
    if isinstance(a, str) and re.fullmatch(r'\d\d\.\d\d\d\.\d\d\d\d', a):
        if isinstance(d, str) and re.fullmatch(r'\s*[\d,]+(\.\d+)?-\s*', d): d = -float(d.strip().rstrip('-').replace(',', ''))
        cur = {'code': a, 'chapter': ch, 'subchapter': sub, 'descr': clean(b), 'unit': UNIT.get(clean(c), clean(c)), 'price': d}
        items.append(cur)
    elif a is None and cur is not None and b and d is None:
        cur['descr'] = clean(cur['descr'] + ' ' + str(b))
    elif a is not None:
        cur = None
n = 0
with open(OUT, 'w', newline='', encoding='utf-8') as f:
    w = csv.writer(f)
    w.writerow(['src', 'code', 'chapter', 'subchapter', 'descr', 'unit', 'price_base', 'price_now', 'source', 'price_month', 'base_index', 'cur_index'])
    seen = set()
    for x in items:
        p = x['price']
        if not isinstance(p, (int, float)) or p == 0 or x['unit'] == 'הערה' or not x['descr'] or x['code'] in seen: continue
        seen.add(x['code'])
        w.writerow(['contractor', x['code'], x['chapter'], x['subchapter'], x['descr'], x['unit'], p, round(p * CUR / BASE, 2),
                    'דקל - מאגר מחירי בניה ותשתיות 03/2019 (מחיר קבלני, ללא אחוזי קבלן ראשי)', '2026-12', BASE, CUR])
        n += 1
print(n, 'rows')
