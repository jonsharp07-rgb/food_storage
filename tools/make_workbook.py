"""Builds excel/Food-Storage-Inventory.xlsx (needs: pip install openpyxl).

The workbook uses only plain formulas (SUMIFS, COUNTIFS, INDEX/MATCH, MINIFS),
so it works in Excel for Windows, Mac, the web and iPhone/Android. The input
columns match what the web app exports/imports (js/excel.js).
"""
import datetime as dt
import os

from openpyxl import Workbook
from openpyxl.formatting.rule import CellIsRule, FormulaRule
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.styles.differential import DifferentialStyle
from openpyxl.utils import get_column_letter as L
from openpyxl.worksheet.datavalidation import DataValidation
from openpyxl.worksheet.pagebreak import Break

ITEMS_N, STOCK_N, CONT_N, LOC_N, LIST_N = 1500, 3000, 300, 100, 40
I_END, S_END, C_END = ITEMS_N + 1, STOCK_N + 1, CONT_N + 1

GREEN = "2F6B3A"
HEAD = PatternFill("solid", fgColor=GREEN)
CALC = PatternFill("solid", fgColor="EEF1EC")
INPUT = PatternFill("solid", fgColor="FFFBE6")
WHITE_B = Font(bold=True, color="FFFFFF")
GREY = Font(color="666666", size=9)
DATE = "yyyy-mm-dd"
HIDE0 = '[=0]"";General'

DEFAULTS = {
    "Category": ["Grains", "Beans & legumes", "Meat & protein", "Fruit", "Vegetables", "Dairy & eggs",
                 "Fats & oils", "Sugar & honey", "Baking", "Spices & condiments", "Soups & meals",
                 "Beverages", "Water", "Other"],
    "Preservation type": ["Commercially canned", "Pressure canned", "Water-bath canned", "Freeze dried",
                          "Dehydrated", "Dry goods (O2 absorber)", "Dry goods", "Frozen", "Fermented",
                          "Pickled", "Smoked / cured", "Shelf-stable packaged"],
    "Storage type": ["Mylar bag", "Vacuum sealed", "Can (commercial)", "#10 can", "Glass jar",
                     "Food-grade bucket", "PETE bottle", "Original packaging", "Freezer bag",
                     "Plastic container"],
    "Unit": ["each", "can", "jar", "bag", "bucket", "box", "bottle", "lb", "oz", "kg", "g", "gal", "qt", "L"],
    "Container kind": ["Bin", "Bucket", "Tote", "Box", "Crate", "Shelf", "Drawer", "Cabinet", "Freezer", "Barrel"],
}

today = dt.date.today()


def yrs(n):
    return today.replace(year=today.year + n)


SAMPLE_LOCS = ["Basement pantry", "Garage"]
SAMPLE_CONT = [
    ("B-001", "Bucket 1", "Bucket", "Basement pantry", "Rice and oats"),
    ("B-002", "Blue bin", "Bin", "Basement pantry", ""),
    ("T-003", "Tote 3", "Tote", "Garage", ""),
]
SAMPLE_ITEMS = [  # name, brand, barcode, cat, pres, stor, loc, shelf, unit, min, target, notes
    ("White rice", "", "", "Grains", "Dry goods (O2 absorber)", "Mylar bag", "Basement pantry", "Shelf 2", "lb", 20, 60, ""),
    ("Black beans", "", "", "Beans & legumes", "Commercially canned", "Can (commercial)", "Basement pantry", "Shelf 1", "can", 12, 36, ""),
    ("Rolled oats", "", "", "Grains", "Dry goods", "Food-grade bucket", "Garage", "", "lb", 10, 30, ""),
    ("Honey", "", "", "Sugar & honey", "Shelf-stable packaged", "Plastic container", "", "", "jar", 0, 0, ""),
]
SAMPLE_STOCK = [  # item, qty, purchased, expires, container
    ("White rice", 25, yrs(-1), yrs(24), "B-001"),
    ("White rice", 10, yrs(-2), yrs(23), "B-002"),
    ("Black beans", 8, yrs(-1), yrs(2), "B-002"),
    ("Black beans", 6, today, yrs(3), ""),
    ("Rolled oats", 5, yrs(-1), today + dt.timedelta(days=40), "T-003"),
    ("Honey", 2, today, "", ""),
]


def style_header(ws, row, ncols, calc_from=None):
    for c in range(1, ncols + 1):
        cell = ws.cell(row=row, column=c)
        cell.font = WHITE_B
        cell.fill = PatternFill("solid", fgColor="6B7F70" if calc_from and c >= calc_from else GREEN)
        cell.alignment = Alignment(wrap_text=True, vertical="center")
    ws.row_dimensions[row].height = 32


def widths(ws, ws_widths):
    for i, w in enumerate(ws_widths, 1):
        ws.column_dimensions[L(i)].width = w


def shade_calc(ws, first_col, last_col, last_row):
    for r in range(2, last_row + 1):
        for c in range(first_col, last_col + 1):
            ws.cell(row=r, column=c).fill = CALC


def list_validation(ws, rng, source, strict=False):
    dv = DataValidation(type="list", formula1=source, allow_blank=True,
                        errorStyle="stop" if strict else "information", showErrorMessage=not strict)
    dv.errorTitle = "Not in list"
    dv.error = "That value is not in the list. Keep it anyway?"
    ws.add_data_validation(dv)
    dv.add(rng)


wb = Workbook()

# ---------------------------------------------------------------- Start Here
ws = wb.active
ws.title = "Start Here"
ws.sheet_properties.tabColor = GREEN
lines = [
    ("Food Storage Inventory", "title"),
    ("A long-term food storage workbook. Works in Excel on Windows, Mac, the web and iPhone/Android.", None),
    ("", None),
    ("How to use it", "h"),
    ("1. Locations: list your rooms/areas on the Locations sheet.", None),
    ("2. Containers: add each bin, bucket or tote on the Containers sheet (a short Code such as B-012, a name, a kind and its location).", None),
    ("3. Items: add each food product once on the Items sheet. Set 'Restock at' to get it on the shopping list when stock runs low.", None),
    ("4. Stock: add one row per batch (quantity, purchase date, best-by date, container code). Pick the Item from the drop-down so the spelling matches exactly.", None),
    ("5. Look at Dashboard (expired, expiring soon, low stock), Shopping (auto list), and Contents (what is in any bin or location).", None),
    ("6. Print bin labels from the Labels sheet (File > Print).", None),
    ("", None),
    ("Tips", "h"),
    ("- Yellow cells are for you to type in. Grey columns are calculated; do not type over them.", None),
    ("- The example rows are there to show how it works. Delete the sample text (not the grey calculated cells) before you start.", None),
    ("- Rotation (FIFO): in Stock, 'Use order' 1 is the batch of that item to use first.", None),
    ("- Dashboard C3 sets how many days count as 'expiring soon'.", None),
    ("- Capacity: 1,500 items, 3,000 stock rows, 300 containers, 100 locations. Formulas are already filled down for that many rows.", None),
    ("- Contents: type a container code (e.g. B-001) or a location name in C2, and choose Category / Preservation type / Storage type in C3 for the quantity breakdown. The breakdown shows the first 8 units from the Lists sheet.", None),
    ("- Lists: edit the drop-down values (categories, preservation types, storage types, units, container kinds) on the Lists sheet.", None),
    ("- On iPhone: open the file from OneDrive in the Excel app. Drop-downs appear when you tap a yellow cell. Keep the workbook in OneDrive/Dropbox so every device sees the same file.", None),
    ("- Barcode and QR scanning, and the one-tap 'use 1' button, are only in the web app. You can move data between the two: in the web app use Settings > Export to Excel / Import from Excel.", None),
    ("- Sharing between devices: edit one copy at a time. If two people edit at once, Excel/OneDrive may create conflict copies.", None),
]
for i, (text, kind) in enumerate(lines, 1):
    c = ws.cell(row=i, column=1, value=text)
    c.alignment = Alignment(wrap_text=True, vertical="top")
    if kind == "title":
        c.font = Font(size=20, bold=True, color=GREEN)
    elif kind == "h":
        c.font = Font(size=13, bold=True, color=GREEN)
ws.column_dimensions["A"].width = 110

# ---------------------------------------------------------------- Dashboard
db = wb.create_sheet("Dashboard")
db.sheet_properties.tabColor = "B42318"
db["A1"] = "Dashboard"
db["A1"].font = Font(size=18, bold=True, color=GREEN)
db["B3"] = "Expiring-soon window (days)"
db["C3"] = 90
db["C3"].fill = INPUT
db["B3"].font = Font(bold=True)
tiles = [
    ("Items", f'=COUNTA(Items!$A$2:$A${I_END})'),
    ("Stock rows", f'=COUNTIFS(Stock!$A$2:$A${S_END},"<>",Stock!$B$2:$B${S_END},">0")'),
    ("Expired", f'=COUNTIF(Stock!$L$2:$L${S_END},"Expired")'),
    ("Expiring soon", f'=COUNTIF(Stock!$L$2:$L${S_END},"Soon")'),
    ("Low stock items", f'=COUNTIF(Items!$N$2:$N${I_END},"Low")'),
    ("Out of stock", f'=COUNTIF(Items!$N$2:$N${I_END},"Out")'),
]
for i, (label, f) in enumerate(tiles):
    col = 2 + i
    a = db.cell(row=5, column=col, value=label)
    a.font = Font(size=10, color="555555")
    a.alignment = Alignment(horizontal="center")
    b = db.cell(row=6, column=col, value=f)
    b.font = Font(size=22, bold=True, color=GREEN)
    b.alignment = Alignment(horizontal="center")
db["D6"].font = Font(size=22, bold=True, color="B42318")
db["E6"].font = Font(size=22, bold=True, color="9A5B00")
db["F6"].font = Font(size=22, bold=True, color="9A5B00")
db["B8"] = "Expired and expiring soon (soonest first)"
db["B8"].font = Font(size=13, bold=True, color=GREEN)
hdr = ["Item", "Qty", "Unit", "Best by", "Days left", "Status", "Container"]
for i, h in enumerate(hdr):
    db.cell(row=9, column=2 + i, value=h)
style_header(db, 9, 1)
for c in range(2, 9):
    cell = db.cell(row=9, column=c)
    cell.font, cell.fill = WHITE_B, HEAD
src_cols = {"Item": "A", "Qty": "B", "Unit": "F", "Best by": "D", "Days left": "K", "Status": "L", "Container": "E"}
for r in range(10, 40):
    n = r - 9
    for i, h in enumerate(hdr):
        col = src_cols[h]
        f = (f'=IFERROR(INDEX(Stock!${col}$2:${col}${S_END},MATCH({n},Stock!$N$2:$N${S_END},0))&"","")'
             if h in ("Item", "Unit", "Status", "Container") else
             f'=IFERROR(INDEX(Stock!${col}$2:${col}${S_END},MATCH({n},Stock!$N$2:$N${S_END},0)),"")')
        c = db.cell(row=r, column=2 + i, value=f)
        if h == "Best by":
            c.number_format = DATE
db.cell(row=40, column=2, value="Shows the first 30. Items to buy are on the Shopping sheet.").font = GREY
widths(db, [3, 28, 12, 12, 14, 12, 14, 14])
db.conditional_formatting.add("G10:G39", CellIsRule(operator="equal", formula=['"Expired"'],
                                                    fill=PatternFill("solid", bgColor="FDECEA"), font=Font(color="B42318", bold=True)))
db.conditional_formatting.add("G10:G39", CellIsRule(operator="equal", formula=['"Soon"'],
                                                    fill=PatternFill("solid", bgColor="FFF4DC"), font=Font(color="9A5B00", bold=True)))
db.sheet_view.showGridLines = False

# ---------------------------------------------------------------- Items
it = wb.create_sheet("Items")
it.sheet_properties.tabColor = "2F6B3A"
item_hdr = ["Name", "Brand", "Barcode", "Category", "Preservation type", "Storage type", "Location", "Shelf / spot",
            "Unit", "Restock at", "Target stock", "Notes",
            "Total", "Status", "Next best-by", "Buy", "Shop #"]
for i, h in enumerate(item_hdr, 1):
    it.cell(row=1, column=i, value=h)
style_header(it, 1, len(item_hdr), calc_from=13)
for r in range(2, I_END + 1):
    it.cell(row=r, column=13, value=f'=IF($A{r}="","",SUMIFS(Stock!$B$2:$B${S_END},Stock!$A$2:$A${S_END},$A{r}))')
    it.cell(row=r, column=14, value=f'=IF($A{r}="","",IF(M{r}<=0,"Out",IF(AND(J{r}>0,M{r}<=J{r}),"Low","OK")))')
    mf = (f'_xlfn.MINIFS(Stock!$D$2:$D${S_END},Stock!$A$2:$A${S_END},$A{r},Stock!$B$2:$B${S_END},">0",Stock!$D$2:$D${S_END},">0")')
    it.cell(row=r, column=15, value=f'=IF($A{r}="","",IF({mf}=0,"",{mf}))').number_format = DATE
    it.cell(row=r, column=16, value=f'=IF($A{r}="","",IF(AND(J{r}>0,M{r}<=J{r}),MAX(0,IF(K{r}>0,K{r},J{r}*2)-M{r}),""))')
    it.cell(row=r, column=17, value=f'=IF(P{r}="","",COUNT(P$2:P{r}))')
shade_calc(it, 13, 17, I_END)
widths(it, [28, 16, 16, 18, 22, 20, 18, 14, 8, 11, 11, 24, 9, 9, 13, 9, 8])
it.freeze_panes = "B2"
it.auto_filter.ref = f"A1:Q{I_END}"
list_validation(it, f"D2:D{I_END}", f"=Lists!$A$2:$A${LIST_N + 1}")
list_validation(it, f"E2:E{I_END}", f"=Lists!$B$2:$B${LIST_N + 1}")
list_validation(it, f"F2:F{I_END}", f"=Lists!$C$2:$C${LIST_N + 1}")
list_validation(it, f"G2:G{I_END}", f"=Locations!$A$2:$A${LOC_N + 1}")
list_validation(it, f"I2:I{I_END}", f"=Lists!$D$2:$D${LIST_N + 1}")
it.conditional_formatting.add(f"N2:N{I_END}", CellIsRule(operator="equal", formula=['"Out"'], fill=PatternFill("solid", bgColor="FDECEA"), font=Font(color="B42318", bold=True)))
it.conditional_formatting.add(f"N2:N{I_END}", CellIsRule(operator="equal", formula=['"Low"'], fill=PatternFill("solid", bgColor="FFF4DC"), font=Font(color="9A5B00", bold=True)))
for r, row in enumerate(SAMPLE_ITEMS, 2):
    for c, v in enumerate(row, 1):
        it.cell(row=r, column=c, value=v if v != "" else None)

# ---------------------------------------------------------------- Stock
st = wb.create_sheet("Stock")
st.sheet_properties.tabColor = "2F6B3A"
stock_hdr = ["Item", "Qty", "Purchased", "Best by", "Container code",
             "Unit", "Category", "Preservation type", "Storage type", "Location", "Days left", "Status",
             "Alert", "Alert rank", "Contents #", "Use order"]
for i, h in enumerate(stock_hdr, 1):
    st.cell(row=1, column=i, value=h)
style_header(st, 1, len(stock_hdr), calc_from=6)


def item_lookup(col, r):
    return f'IFERROR(INDEX(Items!${col}$2:${col}${I_END},MATCH($A{r},Items!$A$2:$A${I_END},0))&"","")'


for r in range(2, S_END + 1):
    st.cell(row=r, column=3).number_format = DATE
    st.cell(row=r, column=4).number_format = DATE
    st.cell(row=r, column=6, value=f'=IF($A{r}="","",{item_lookup("I", r)})')
    st.cell(row=r, column=7, value=f'=IF($A{r}="","",{item_lookup("D", r)})')
    st.cell(row=r, column=8, value=f'=IF($A{r}="","",{item_lookup("E", r)})')
    st.cell(row=r, column=9, value=f'=IF($A{r}="","",{item_lookup("F", r)})')
    cl = f'IFERROR(INDEX(Containers!$D$2:$D${C_END},MATCH($E{r},Containers!$A$2:$A${C_END},0))&"","")'
    st.cell(row=r, column=10, value=f'=IF($A{r}="","",IF(LEN({cl})>0,{cl},{item_lookup("G", r)}))')
    st.cell(row=r, column=11, value=f'=IF(OR($A{r}="",$D{r}=""),"",$D{r}-TODAY())')
    st.cell(row=r, column=12, value=f'=IF($A{r}="","",IF(N($B{r})<=0,"Empty",IF($D{r}="","No date",IF(K{r}<0,"Expired",IF(K{r}<=Dashboard!$C$3,"Soon","OK")))))')
    st.cell(row=r, column=13, value=f'=IF(OR(L{r}="Expired",L{r}="Soon"),1,0)')
    st.cell(row=r, column=14, value=f'=IF(M{r}=1,COUNTIFS($M$2:$M${S_END},1,$K$2:$K${S_END},"<"&K{r})+COUNTIFS($M$2:M{r},1,$K$2:K{r},K{r}),"")')
    st.cell(row=r, column=15, value=f'=IF(AND($A{r}<>"",N($B{r})>0,Contents!$C$2<>"",OR($E{r}=Contents!$C$2,$J{r}=Contents!$C$2)),MAX(O$1:O{r - 1})+1,"")')
    st.cell(row=r, column=16, value=f'=IF(AND($A{r}<>"",N($B{r})>0,$D{r}<>""),COUNTIFS($A$2:$A${S_END},$A{r},$B$2:$B${S_END},">0",$D$2:$D${S_END},"<"&$D{r})+1,"")')
shade_calc(st, 6, 16, S_END)
widths(st, [28, 8, 12, 12, 14, 8, 18, 22, 20, 18, 9, 10, 7, 9, 10, 10])
st.freeze_panes = "B2"
st.auto_filter.ref = f"A1:P{S_END}"
list_validation(st, f"A2:A{S_END}", f"=Items!$A$2:$A${I_END}")
list_validation(st, f"E2:E{S_END}", f"=Containers!$A$2:$A${C_END}")
st.conditional_formatting.add(f"L2:L{S_END}", CellIsRule(operator="equal", formula=['"Expired"'], fill=PatternFill("solid", bgColor="FDECEA"), font=Font(color="B42318", bold=True)))
st.conditional_formatting.add(f"L2:L{S_END}", CellIsRule(operator="equal", formula=['"Soon"'], fill=PatternFill("solid", bgColor="FFF4DC"), font=Font(color="9A5B00", bold=True)))
for r, row in enumerate(SAMPLE_STOCK, 2):
    for c, v in enumerate(row, 1):
        st.cell(row=r, column=c, value=v if v != "" else None)

# ---------------------------------------------------------------- Containers
co = wb.create_sheet("Containers")
co.sheet_properties.tabColor = "2F6B3A"
cont_hdr = ["Code", "Name", "Kind", "Location", "Notes", "Stock rows", "Earliest best-by"]
for i, h in enumerate(cont_hdr, 1):
    co.cell(row=1, column=i, value=h)
style_header(co, 1, len(cont_hdr), calc_from=6)
for r in range(2, C_END + 1):
    co.cell(row=r, column=6, value=f'=IF($A{r}="","",COUNTIFS(Stock!$E$2:$E${S_END},$A{r},Stock!$B$2:$B${S_END},">0"))')
    mf = f'_xlfn.MINIFS(Stock!$D$2:$D${S_END},Stock!$E$2:$E${S_END},$A{r},Stock!$B$2:$B${S_END},">0",Stock!$D$2:$D${S_END},">0")'
    co.cell(row=r, column=7, value=f'=IF($A{r}="","",IF({mf}=0,"",{mf}))').number_format = DATE
shade_calc(co, 6, 7, C_END)
widths(co, [12, 24, 12, 22, 30, 12, 16])
co.freeze_panes = "A2"
list_validation(co, f"C2:C{C_END}", f"=Lists!$E$2:$E${LIST_N + 1}")
list_validation(co, f"D2:D{C_END}", f"=Locations!$A$2:$A${LOC_N + 1}")
for r, row in enumerate(SAMPLE_CONT, 2):
    for c, v in enumerate(row, 1):
        co.cell(row=r, column=c, value=v if v != "" else None)

# ---------------------------------------------------------------- Locations
lo = wb.create_sheet("Locations")
lo.sheet_properties.tabColor = "2F6B3A"
for i, h in enumerate(["Location", "Containers", "Stock rows"], 1):
    lo.cell(row=1, column=i, value=h)
style_header(lo, 1, 3, calc_from=2)
for r in range(2, LOC_N + 2):
    lo.cell(row=r, column=2, value=f'=IF($A{r}="","",COUNTIF(Containers!$D$2:$D${C_END},$A{r}))')
    lo.cell(row=r, column=3, value=f'=IF($A{r}="","",COUNTIFS(Stock!$J$2:$J${S_END},$A{r},Stock!$B$2:$B${S_END},">0"))')
shade_calc(lo, 2, 3, LOC_N + 1)
widths(lo, [30, 12, 12])
for r, v in enumerate(SAMPLE_LOCS, 2):
    lo.cell(row=r, column=1, value=v)

# ---------------------------------------------------------------- Contents
ct = wb.create_sheet("Contents")
ct.sheet_properties.tabColor = "1F4F8F"
ct["A1"] = "What is in a bin or location?"
ct["A1"].font = Font(size=18, bold=True, color=GREEN)
ct["B2"], ct["B3"] = "Container code or location", "Break down by"
ct["B2"].font = ct["B3"].font = Font(bold=True)
ct["C2"], ct["C3"] = "B-002", "Category"
ct["C2"].fill = ct["C3"].fill = INPUT
list_validation(ct, "C2", f"=Containers!$A$2:$A${C_END}")
dv = DataValidation(type="list", formula1='"Category,Preservation type,Storage type"', allow_blank=False)
ct.add_data_validation(dv)
dv.add("C3")
ct["B4"] = '=IF(C2="","Choose a container code or type a location name in C2.",COUNT(Stock!$O$2:$O$' + str(S_END) + ')&" stock row(s) found")'
ct["B4"].font = GREY
for i, h in enumerate(["#", "Item", "Qty", "Unit", "Container", "Best by", "Status"]):
    ct.cell(row=6, column=1 + i, value=h)
for c in range(1, 8):
    ct.cell(row=6, column=c).font, ct.cell(row=6, column=c).fill = WHITE_B, HEAD
csrc = {"Item": ("A", True), "Qty": ("B", False), "Unit": ("F", True), "Container": ("E", True), "Best by": ("D", False), "Status": ("L", True)}
for r in range(7, 67):
    n = r - 6
    ct.cell(row=r, column=1, value=f'=IF(ISNUMBER(MATCH({n},Stock!$O$2:$O${S_END},0)),{n},"")').font = GREY
    for i, h in enumerate(["Item", "Qty", "Unit", "Container", "Best by", "Status"]):
        col, text = csrc[h]
        m = f'MATCH({n},Stock!$O$2:$O${S_END},0)'
        core = f'INDEX(Stock!${col}$2:${col}${S_END},{m})'
        c = ct.cell(row=r, column=2 + i, value=f'=IFERROR({core}&"","")' if text else f'=IFERROR({core},"")')
        if h == "Best by":
            c.number_format = DATE
ct["I5"] = "Quantity by type and unit"
ct["I5"].font = Font(size=13, bold=True, color=GREEN)
ct["I6"] = '=C3'
for j in range(8):
    ct.cell(row=6, column=10 + j, value=f'=IF(Lists!$D${2 + j}="","",Lists!$D${2 + j})')
for c in range(9, 18):
    ct.cell(row=6, column=c).font, ct.cell(row=6, column=c).fill = WHITE_B, HEAD
SEL = 'MATCH($C$3,{"Category","Preservation type","Storage type"},0)'
for r in range(7, 27):
    k = r - 6
    ct.cell(row=r, column=9, value=f'=IFERROR(INDEX(CHOOSE({SEL},Lists!$A$2:$A${LIST_N + 1},Lists!$B$2:$B${LIST_N + 1},Lists!$C$2:$C${LIST_N + 1}),{k})&"","")')
    for j in range(8):
        col = L(10 + j)
        c = ct.cell(row=r, column=10 + j,
                    value=f'=IF(OR($I{r}="",{col}$6=""),"",SUMIFS(Stock!$B$2:$B${S_END},Stock!$O$2:$O${S_END},">0",INDEX(Stock!$G$2:$I${S_END},0,{SEL}),$I{r},Stock!$F$2:$F${S_END},{col}$6))')
        c.number_format = HIDE0
ct["I27"] = "Shows the first 8 units and 20 types from the Lists sheet."
ct["I27"].font = GREY
widths(ct, [5, 28, 9, 9, 12, 12, 10, 3, 24, 8, 8, 8, 8, 8, 8, 8, 8])
ct.sheet_view.showGridLines = False

# ---------------------------------------------------------------- Shopping
sh = wb.create_sheet("Shopping")
sh.sheet_properties.tabColor = "9A5B00"
sh["A1"] = "Shopping list"
sh["A1"].font = Font(size=18, bold=True, color=GREEN)
sh["A2"] = "Automatic: items at or below their 'Restock at' level (set on the Items sheet). 'Buy' fills up to Target stock."
sh["A2"].font = GREY
for i, h in enumerate(["Item", "Have", "Restock at", "Buy", "Unit"]):
    sh.cell(row=3, column=1 + i, value=h)
for c in range(1, 6):
    sh.cell(row=3, column=c).font, sh.cell(row=3, column=c).fill = WHITE_B, HEAD
for r in range(4, 104):
    n = r - 3
    m = f'MATCH({n},Items!$Q$2:$Q${I_END},0)'
    for i, col in enumerate(["A", "M", "J", "P", "I"]):
        core = f'INDEX(Items!${col}$2:${col}${I_END},{m})'
        sh.cell(row=r, column=1 + i, value=f'=IFERROR({core}&"","")' if col in ("A", "I") else f'=IFERROR({core},"")')
sh["G3"], sh["H3"], sh["I3"] = "Other things to buy", "Qty", "Got it? (x)"
for c in range(7, 10):
    sh.cell(row=3, column=c).font, sh.cell(row=3, column=c).fill = WHITE_B, HEAD
for r in range(4, 104):
    for c in range(7, 10):
        sh.cell(row=r, column=c).fill = INPUT
widths(sh, [32, 9, 11, 9, 9, 3, 32, 9, 12])
sh.conditional_formatting.add("G4:G103", FormulaRule(formula=['$I4<>""'], font=Font(strike=True, color="888888")))

# ---------------------------------------------------------------- Lists
li = wb.create_sheet("Lists")
li.sheet_properties.tabColor = "888888"
for i, (name, vals) in enumerate(DEFAULTS.items(), 1):
    li.cell(row=1, column=i, value=name)
    for r, v in enumerate(vals, 2):
        li.cell(row=r, column=i, value=v)
    li.column_dimensions[L(i)].width = 26
style_header(li, 1, len(DEFAULTS))
li["G1"] = "Edit the values in each column to change the drop-downs. Leave no gaps."
li["G1"].font = GREY

# ---------------------------------------------------------------- Labels
lb = wb.create_sheet("Labels")
lb.sheet_properties.tabColor = "6B7F70"
LAB_N, BLOCK = 100, 6
thin = Side(style="thin", color="888888")
for col, w in zip("ABCDEFG", [13, 13, 13, 3, 13, 13, 13]):
    lb.column_dimensions[col].width = w
heights = [40, 24, 16, 16, 6, 10]
for k in range(1, LAB_N + 1):
    rb, cb = (k - 1) // 2, (k - 1) % 2
    base = 1 + rb * BLOCK
    c0 = 1 if cb == 0 else 5
    src = k + 1
    lbl_range = f"{L(c0)}{base}:{L(c0 + 2)}{base + 3}"
    for off in range(4):
        lb.merge_cells(start_row=base + off, start_column=c0, end_row=base + off, end_column=c0 + 2)
    code = lb.cell(row=base, column=c0, value=f'=IF(Containers!$A${src}="","",Containers!$A${src})')
    code.font, code.alignment = Font(size=30, bold=True, name="Consolas"), Alignment(horizontal="center", vertical="center")
    nm = lb.cell(row=base + 1, column=c0, value=f'=IF(Containers!$A${src}="","",Containers!$B${src})')
    nm.font, nm.alignment = Font(size=14, bold=True), Alignment(horizontal="center", vertical="center", shrink_to_fit=True)
    kd = lb.cell(row=base + 2, column=c0, value=f'=IF(Containers!$A${src}="","",TRIM(Containers!$C${src}&IF(AND(Containers!$C${src}<>"",Containers!$D${src}<>"")," - ","")&Containers!$D${src}))')
    kd.font, kd.alignment = Font(size=10, color="444444"), Alignment(horizontal="center", vertical="center", shrink_to_fit=True)
    ln = lb.cell(row=base + 3, column=c0, value=f'=IF(Containers!$A${src}="","",IF(Containers!$F${src}=0,"Empty",Containers!$F${src}&" stock row(s)"&IF(Containers!$G${src}<>""," - earliest "&TEXT(Containers!$G${src},"yyyy-mm"),"")))')
    ln.font, ln.alignment = Font(size=9, color="666666"), Alignment(horizontal="center", vertical="center", shrink_to_fit=True)
    lb.conditional_formatting.add(lbl_range, FormulaRule(formula=[f'${L(c0)}${base}<>""'], border=Border(left=thin, right=thin, top=thin, bottom=thin)))
for rb in range(LAB_N // 2):
    base = 1 + rb * BLOCK
    for off, h in enumerate(heights):
        lb.row_dimensions[base + off].height = h
last_row = (LAB_N // 2) * BLOCK
lb.print_area = f"A1:G{last_row}"
lb.page_setup.orientation = "portrait"
lb.page_setup.paperSize = lb.PAPERSIZE_LETTER
lb.page_setup.fitToWidth = 1
lb.page_setup.fitToHeight = 0
lb.sheet_properties.pageSetUpPr.fitToPage = True
lb.page_margins.left = lb.page_margins.right = 0.6
for p in range(1, 7):
    lb.row_breaks.append(Break(id=p * 7 * BLOCK))
lb.sheet_view.showGridLines = False

# Order and save
order = ["Start Here", "Dashboard", "Items", "Stock", "Contents", "Shopping", "Containers", "Locations", "Lists", "Labels"]
wb._sheets = [wb[n] for n in order]
wb.calculation.fullCalcOnLoad = True
import workbook_ui  # noqa: E402  (same folder)

workbook_ui.apply(wb)
import flatten_inputs  # noqa: E402

flatten_inputs.apply(wb)
out = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "excel")
os.makedirs(out, exist_ok=True)
path = os.path.join(out, "Food-Storage-Inventory.xlsx")
wb.save(path)
print("wrote", path, os.path.getsize(path) // 1024, "KB")
