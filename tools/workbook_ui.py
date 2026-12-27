"""UI upgrades for Food-Storage-Inventory.xlsx (plain formulas, no macros).

make_workbook.py calls apply() on a fresh workbook. You can also run this on a
workbook you already fill with data; it only adds things and is safe to repeat:

    python tools/workbook_ui.py excel/Food-Storage-Inventory.xlsx

Close the workbook in Excel first. A .bak copy is written next to the file.
"""
import os
import shutil
import sys

from openpyxl import load_workbook
from openpyxl.chart import BarChart, Reference
from openpyxl.comments import Comment
from openpyxl.formatting.rule import CellIsRule, FormulaRule
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter as L
from openpyxl.worksheet.datavalidation import DataValidation
from openpyxl.worksheet.hyperlink import Hyperlink

ITEMS_N, STOCK_N, CONT_N = 1500, 3000, 300
I_END, S_END, C_END = ITEMS_N + 1, STOCK_N + 1, CONT_N + 1
GREEN = "2F6B3A"
MARK = "Chart data (do not edit)"


def solid(rgb):
    return PatternFill("solid", start_color=rgb, end_color=rgb)


INPUT = solid("FFFBE6")
CALC = solid("EEF1EC")
HEAD = solid(GREEN)
GREY = Font(color="666666", size=9)
WHITE_B = Font(bold=True, color="FFFFFF")
RED_BG, AMBER_BG = solid("FDECEA"), solid("FFF4DC")
RED_F, AMBER_F = Font(color="B42318", bold=True), Font(color="9A5B00", bold=True)
DATE = "yyyy-mm-dd"


def note(ws, ref, text, w=260, h=90):
    c = ws[ref]
    if c.comment is None:
        c.comment = Comment(text, "Food Storage")
        c.comment.width, c.comment.height = w, h


def row_rules(ws, rng, col, red_text, amber_text, grey_text=None):
    first = rng.split(":")[0]
    row = "".join(ch for ch in first if ch.isdigit())
    ws.conditional_formatting.add(rng, FormulaRule(formula=[f'${col}{row}="{red_text}"'], fill=RED_BG))
    ws.conditional_formatting.add(rng, FormulaRule(formula=[f'${col}{row}="{amber_text}"'], fill=AMBER_BG))
    if grey_text:
        ws.conditional_formatting.add(rng, FormulaRule(formula=[f'${col}{row}="{grey_text}"'], font=Font(color="999999")))


def apply(wb):
    db = wb["Dashboard"]
    if db["T1"].value == MARK:
        return False
    it, st, co, lo, ct, sh = (wb[n] for n in ("Items", "Stock", "Containers", "Locations", "Contents", "Shopping"))

    # ---- 1. Entry-friendly sheets: yellow input cells, validation, hints
    for ws, cols, last in ((it, 12, I_END), (st, 5, S_END), (co, 5, C_END), (lo, 1, 101)):
        for r in range(2, last + 1):
            for c in range(1, cols + 1):
                ws.cell(row=r, column=c).fill = INPUT

    def add_dv(ws, rng, dv):
        ws.add_data_validation(dv)
        dv.add(rng)

    qty = DataValidation(type="decimal", operator="greaterThanOrEqual", formula1="0", allow_blank=True, showErrorMessage=True,
                         errorTitle="Quantity", error="Enter a number, 0 or more.")
    add_dv(st, f"B2:B{S_END}", qty)
    nums = DataValidation(type="decimal", operator="greaterThanOrEqual", formula1="0", allow_blank=True, showErrorMessage=True,
                          errorTitle="Number", error="Enter a number, 0 or more.")
    add_dv(it, f"J2:K{I_END}", nums)
    for col in "CD":
        d = DataValidation(type="date", operator="greaterThan", formula1="36526", allow_blank=True, errorStyle="warning",
                           showErrorMessage=True, errorTitle="Date", error="That does not look like a date (for example 2030-06-15). Keep it anyway?")
        add_dv(st, f"{col}2:{col}{S_END}", d)

    note(st, "A1", "Pick the item from the drop-down so the spelling matches the Items sheet. Add the item on Items first if it is new.")
    note(st, "B1", "Quantity in this batch, in the item's unit (shown in Unit).")
    note(st, "C1", "Tip: press Ctrl + ; (semicolon) to type today's date. Dates show as yyyy-mm-dd.", h=70)
    note(st, "D1", "Best-by / expiration date. Leave blank if there is none.", h=60)
    note(st, "E1", "Pick the bin/bucket code from the Containers sheet. Blank = not in a container (location comes from the Item).")
    note(st, "P1", "1 = use this batch first. Oldest best-by date first, per item (FIFO).", h=60)
    note(it, "J1", "Restock at: when the total falls to this number or below, the item turns Low and goes on the Shopping sheet.")
    note(it, "K1", "Target stock: the 'Buy' amount fills up to this number.", h=60)
    note(it, "A1", "Type each product once. Barcode is optional.", h=50)
    note(co, "A1", "A short unique code you can write on the bin, for example B-012.", h=60)

    # ---- 2. Stock: container name and overall rotation rank (new columns Q, R)
    st["Q1"], st["R1"] = "Container name", "Use next rank"
    for c in (17, 18):
        cell = st.cell(row=1, column=c)
        cell.font, cell.fill, cell.alignment = WHITE_B, solid("6B7F70"), Alignment(wrap_text=True, vertical="center")
    for r in range(2, S_END + 1):
        st.cell(row=r, column=17, value=f'=IF($A{r}="","",IFERROR(INDEX(Containers!$B$2:$B${C_END},MATCH($E{r},Containers!$A$2:$A${C_END},0))&"",""))').fill = CALC
        st.cell(row=r, column=18, value=(
            f'=IF(AND($A{r}<>"",N($B{r})>0,$D{r}<>""),COUNTIFS($B$2:$B${S_END},">0",$D$2:$D${S_END},"<"&$D{r})'
            f'+COUNTIFS($B$2:$B{r},">0",$D$2:$D{r},$D{r}),"")')).fill = CALC
    st.column_dimensions["Q"].width = 18
    st.column_dimensions["R"].width = 10
    st.auto_filter.ref = f"A1:R{S_END}"
    note(st, "R1", "Rank of this batch by best-by date across ALL items (1 = oldest). Feeds the 'Use these next' list on the Dashboard.")

    # ---- 3. Color flags on whole rows
    row_rules(st, f"A2:E{S_END}", "L", "Expired", "Soon", "Empty")
    row_rules(it, f"A2:L{I_END}", "N", "Out", "Low")
    co.conditional_formatting.add(f"A2:E{C_END}", FormulaRule(formula=['AND($A2<>"",$F2=0)'], font=Font(color="999999")))

    # ---- 4. Dashboard: tile colors, links, capacity, use-next list, charts
    for col, rule in (("D", RED_BG), ("E", AMBER_BG), ("F", AMBER_BG), ("G", RED_BG)):
        db.conditional_formatting.add(f"{col}6", CellIsRule(operator="greaterThan", formula=["0"], fill=rule))
    for col, sheet in (("B", "Items"), ("C", "Stock"), ("D", "Stock"), ("E", "Stock"), ("F", "Shopping"), ("G", "Shopping")):
        cell = db[f"{col}5"]
        cell.hyperlink = Hyperlink(ref=cell.coordinate, location=f"{sheet}!A1", tooltip=f"Go to {sheet}")
        cell.font = Font(size=10, color="1F4F8F", underline="single")
    db["E3"] = (f'="Capacity used: items "&COUNTA(Items!$A$2:$A${I_END})&"/{ITEMS_N}, stock rows "&COUNTA(Stock!$A$2:$A${S_END})&"/{STOCK_N}, containers "&COUNTA(Containers!$A$2:$A${C_END})&"/{CONT_N}"'
                f'&IF(OR(COUNTA(Items!$A$2:$A${I_END})>={int(ITEMS_N * .9)},COUNTA(Stock!$A$2:$A${S_END})>={int(STOCK_N * .9)},COUNTA(Containers!$A$2:$A${C_END})>={int(CONT_N * .9)}),"  - NEARLY FULL","")')
    db["E3"].font = GREY
    db.conditional_formatting.add("E3", FormulaRule(formula=['ISNUMBER(SEARCH("NEARLY",$E$3))'], font=Font(color="B42318", bold=True)))

    db["B43"] = "Use these next (oldest best-by across everything)"
    db["B43"].font = Font(size=13, bold=True, color=GREEN)
    hdr = ["Item", "Qty", "Unit", "Best by", "Days left", "Status", "Container"]
    src = {"Item": "A", "Qty": "B", "Unit": "F", "Best by": "D", "Days left": "K", "Status": "L", "Container": "E"}
    for i, h in enumerate(hdr):
        c = db.cell(row=44, column=2 + i, value=h)
        c.font, c.fill = WHITE_B, HEAD
    for r in range(45, 55):
        n = r - 44
        for i, h in enumerate(hdr):
            col = src[h]
            core = f'INDEX(Stock!${col}$2:${col}${S_END},MATCH({n},Stock!$R$2:$R${S_END},0))'
            c = db.cell(row=r, column=2 + i, value=f'=IFERROR({core}&"","")' if h in ("Item", "Unit", "Status", "Container") else f'=IFERROR({core},"")')
            if h == "Best by":
                c.number_format = DATE
    db.conditional_formatting.add("G45:G54", CellIsRule(operator="equal", formula=['"Expired"'], fill=RED_BG, font=RED_F))
    db.conditional_formatting.add("G45:G54", CellIsRule(operator="equal", formula=['"Soon"'], fill=AMBER_BG, font=AMBER_F))

    # chart helper tables (columns T:Z)
    db["T1"] = MARK
    db["T1"].font = GREY
    for col, w in zip("TUVWXYZ", (22, 9, 7, 22, 9, 3, 3)):
        db.column_dimensions[col].width = w

    def ranked(top, name_formula, count_formula, label, n_src, out_col):
        # helper: raw name/count/rank on T:V, sorted copy on W:X
        db[f"T{top - 1}"], db[f"U{top - 1}"], db[f"V{top - 1}"] = label, "Batches", "Rank"
        for k in range(n_src):
            r = top + k
            db[f"T{r}"] = name_formula(k)
            db[f"U{r}"] = f'=IF(T{r}="","",{count_formula(r)})'
            db[f"V{r}"] = f'=IF(OR(T{r}="",N(U{r})=0),"",COUNTIF(U${top}:U${top + n_src - 1},">"&U{r})+COUNTIF(U${top}:U{r},U{r}))'
        db[f"W{top - 1}"], db[f"X{top - 1}"] = label + " (sorted)", "Batches"
        for k in range(1, 13):
            r = top + k - 1
            m = f'MATCH({k},$V${top}:$V${top + n_src - 1},0)'
            db[f"W{r}"] = f'=IFERROR(INDEX($T${top}:$T${top + n_src - 1},{m}),"")'
            db[f"X{r}"] = f'=IFERROR(INDEX($U${top}:$U${top + n_src - 1},{m}),"")'

    ranked(4, lambda k: f'=IF(Lists!$A${2 + k}="","",Lists!$A${2 + k})',
           lambda r: f'COUNTIFS(Stock!$G$2:$G${S_END},T{r},Stock!$B$2:$B${S_END},">0")', "Category", 30, "W")
    ranked(40, lambda k: f'=IF(Locations!$A${2 + k}="","",Locations!$A${2 + k})',
           lambda r: f'COUNTIFS(Stock!$J$2:$J${S_END},T{r},Stock!$B$2:$B${S_END},">0")', "Location", 30, "W")

    buckets = [("Expired", None, -1), ("0-30 days", 0, 30), ("31-90 days", 31, 90), ("91-180 days", 91, 180),
               ("181-365 days", 181, 365), "1-2 years|366|730", "2-5 years|731|1825", ("5+ years", 1826, None)]
    db["T76"], db["U76"] = "Best-by in", "Batches"
    for i, b in enumerate(buckets):
        r = 77 + i
        if isinstance(b, str):
            name, lo_d, hi_d = b.split("|")
            b = (name, int(lo_d), int(hi_d))
        name, lo_d, hi_d = b
        crit = f'Stock!$B$2:$B${S_END},">0"'
        kcol = f'Stock!$K$2:$K${S_END}'
        if lo_d is None:
            f = f'COUNTIFS({kcol},"<=" & {hi_d},{crit})'
        elif hi_d is None:
            f = f'COUNTIFS({kcol},">=" & {lo_d},{crit})'
        else:
            f = f'COUNTIFS({kcol},">=" & {lo_d},{kcol},"<=" & {hi_d},{crit})'
        db[f"T{r}"], db[f"U{r}"] = name, "=" + f

    def chart(title, cats, vals, anchor, horizontal=True, color=GREEN):
        ch = BarChart()
        ch.type = "bar" if horizontal else "col"
        ch.title = title
        ch.legend = None
        ch.add_data(vals, titles_from_data=False)
        ch.set_categories(cats)
        ch.height, ch.width = 7.5, 15
        ch.series[0].graphicalProperties.solidFill = color
        if horizontal:
            ch.x_axis.scaling.orientation = "maxMin"
            ch.y_axis.crosses = "max"
        ch.title.overlay = False
        ch.gapWidth = 40
        ch.x_axis.delete = False
        ch.y_axis.delete = False
        db.add_chart(ch, anchor)

    chart("Stock batches by category", Reference(db, min_col=23, min_row=4, max_row=15), Reference(db, min_col=24, min_row=4, max_row=15), "J2")
    chart("Stock batches by location", Reference(db, min_col=23, min_row=40, max_row=51), Reference(db, min_col=24, min_row=40, max_row=51), "J18")
    chart("When batches expire", Reference(db, min_col=20, min_row=77, max_row=84), Reference(db, min_col=21, min_row=77, max_row=84), "J34", horizontal=False, color="9A5B00")

    # ---- 5. Contents header summary
    ct["D2"] = (f'=IF($C$2="","",IFERROR(INDEX(Containers!$B$2:$B${C_END},MATCH($C$2,Containers!$A$2:$A${C_END},0))&" - "&'
                f'INDEX(Containers!$C$2:$C${C_END},MATCH($C$2,Containers!$A$2:$A${C_END},0))&" in "&'
                f'INDEX(Containers!$D$2:$D${C_END},MATCH($C$2,Containers!$A$2:$A${C_END},0)),"Location: "&$C$2))')
    ct["D2"].font = Font(bold=True, color="1F4F8F")

    # ---- 6. Shopping: 'Got it' tick column for the automatic list
    sh["F3"] = "Got it (x)"
    sh["F3"].font, sh["F3"].fill = WHITE_B, HEAD
    for r in range(4, 104):
        sh.cell(row=r, column=6).fill = INPUT
    sh.column_dimensions["F"].width = 11
    sh.conditional_formatting.add("A4:E103", FormulaRule(formula=['$F4<>""'], font=Font(strike=True, color="888888")))

    # ---- 7. Printing
    for ws in (db, it, st, co, lo, ct, sh):
        ws.page_setup.orientation = "landscape"
        ws.page_setup.fitToWidth = 1
        ws.page_setup.fitToHeight = 0
        ws.sheet_properties.pageSetUpPr.fitToPage = True
    for ws in (it, st, co):
        ws.print_title_rows = "1:1"
    sh.print_title_rows = "3:3"
    db.print_area = "A1:S56"
    st.print_area = f"A1:R{S_END}"

    # ---- 8. Start Here
    sh0 = wb["Start Here"]
    start = sh0.max_row + 2
    extra = [
        ("Interface helpers", "h"),
        ("- Yellow cells are inputs. Rows turn red (expired / out of stock) or amber (expiring soon / low) so problems stand out on Items and Stock.", None),
        ("- Hover over a column header with a red corner for a short hint. In date cells press Ctrl + ; to enter today.", None),
        ("- Dashboard: click a tile title to jump to that sheet, see charts by category, location and expiry, and the 'Use these next' list. The capacity note turns red near the row limits.", None),
        ("- Shopping: tick 'Got it (x)' to strike an automatic line through; use the right-hand list for anything else you need.", None),
        ("- Use the filter buttons in the header row of Items and Stock to narrow by category, location or status.", None),
    ]
    for i, (text, kind) in enumerate(extra):
        c = sh0.cell(row=start + i, column=1, value=text)
        c.alignment = Alignment(wrap_text=True, vertical="top")
        if kind == "h":
            c.font = Font(size=13, bold=True, color=GREEN)
    return True


if __name__ == "__main__":
    path = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "excel", "Food-Storage-Inventory.xlsx")
    wb = load_workbook(path)
    shutil.copyfile(path, path + ".bak")
    print("upgraded" if apply(wb) else "already upgraded", end=": ")
    wb.calculation.fullCalcOnLoad = True
    wb.save(path)
    print(path)
