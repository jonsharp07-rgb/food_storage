"""Flattens data entry into one sheet.

Adds an "Inventory" sheet (one row per batch, plus item / container / location
details typed once) and turns Items, Stock, Containers and Locations into
calculated views of it. Existing data in the old input sheets is moved into
Inventory first. Safe to run twice.

    python tools/flatten_inputs.py excel/Food-Storage-Inventory.xlsx

Close the workbook in Excel first. A .bak copy is written next to the file.
"""
import os
import re
import shutil
import sys

from openpyxl import load_workbook
from openpyxl.comments import Comment
from openpyxl.formatting.rule import FormulaRule
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.worksheet.datavalidation import DataValidation, DataValidationList

ITEMS_N, STOCK_N, CONT_N, LOC_N, LIST_N = 1500, 3000, 300, 100, 40
I_END, S_END, C_END, LOC_END = ITEMS_N + 1, STOCK_N + 1, CONT_N + 1, LOC_N + 1
GREEN = "2F6B3A"


def solid(rgb):
    return PatternFill("solid", start_color=rgb, end_color=rgb)


INPUT, CALC, HEAD, HEAD_CALC = solid("FFFBE6"), solid("EEF1EC"), solid(GREEN), solid("6B7F70")
WHITE_B = Font(bold=True, color="FFFFFF")
DATE = "yyyy-mm-dd"

# Inventory columns
COLS = ["Item", "Qty", "Purchased", "Best by", "Container code", "Container name", "Container kind", "Location",
        "Brand", "Category", "Preservation type", "Storage type", "Unit", "Restock at", "Target stock",
        "Shelf / spot", "Notes", "Status", "Item #", "Container #", "Location #"]
WIDTHS = [28, 8, 12, 12, 14, 18, 12, 18, 14, 18, 22, 20, 8, 10, 10, 14, 24, 10, 6, 6, 6]
R = f"$2:${S_END}"


def rng(col):
    return f"Inventory!${col}$2:${col}${S_END}"


def last_nonblank(key_col, key_ref, val_col, default='""'):
    return f'IFERROR(LOOKUP(2,1/(({rng(key_col)}={key_ref})*({rng(val_col)}<>"")),{rng(val_col)}),{default})'


def read_old(wb):
    """Rows of the old input sheets as plain tuples."""
    def rows(name, ncol, last):
        ws = wb[name]
        out = []
        for r in range(2, last + 1):
            vals = [ws.cell(row=r, column=c).value for c in range(1, ncol + 1)]
            if any(v not in (None, "") for v in vals):
                out.append(vals)
        return out
    return (rows("Items", 12, I_END), rows("Stock", 5, S_END), rows("Containers", 5, C_END), rows("Locations", 1, LOC_END))


def migrate(items, stock, conts, locs):
    """Return Inventory rows as dicts keyed by column letter."""
    L = {n: chr(ord("A") + i) for i, n in enumerate(COLS)}
    item_by = {str(i[0]).strip().lower(): i for i in items if i[0] not in (None, "")}
    cont_by = {str(c[0]).strip().lower(): c for c in conts if c[0] not in (None, "")}
    done_items, done_conts, used_locs, out = set(), set(), set(), []

    def item_attrs(i):
        notes = "" if i[11] in (None, "") else str(i[11])
        if i[2] not in (None, ""):
            notes = (notes + " " if notes else "") + "Barcode: " + str(i[2])
        return {L["Brand"]: i[1], L["Category"]: i[3], L["Preservation type"]: i[4], L["Storage type"]: i[5],
                L["Unit"]: i[8], L["Restock at"]: i[9], L["Target stock"]: i[10], L["Shelf / spot"]: i[7], L["Notes"]: notes or None}

    def cont_attrs(c):
        d = {L["Container name"]: c[1], L["Container kind"]: c[2]}
        if c[4] not in (None, ""):
            d[L["Notes"]] = c[4]
        return d

    for s in stock:
        name, qty, bought, best, code = s
        if name in (None, ""):
            continue
        key = str(name).strip().lower()
        row = {L["Item"]: name, L["Qty"]: qty, L["Purchased"]: bought, L["Best by"]: best}
        i = item_by.get(key)
        loc = i[6] if i else None
        if code not in (None, ""):
            row[L["Container code"]] = code
            c = cont_by.get(str(code).strip().lower())
            if c:
                loc = c[3] or loc
                if str(code).lower() not in done_conts:
                    done_conts.add(str(code).lower())
                    row.update({k: v for k, v in cont_attrs(c).items() if k != L["Notes"]})
        if i and key not in done_items:
            done_items.add(key)
            row.update(item_attrs(i))
        row[L["Location"]] = loc
        out.append(row)
    for i in items:
        if i[0] in (None, "") or str(i[0]).strip().lower() in done_items:
            continue
        row = {L["Item"]: i[0], L["Location"]: i[6]}
        row.update(item_attrs(i))
        out.append(row)
    for c in conts:
        if c[0] in (None, "") or str(c[0]).lower() in done_conts:
            continue
        row = {L["Container code"]: c[0], L["Location"]: c[3]}
        row.update(cont_attrs(c))
        out.append(row)
    for r in out:
        if r.get(L["Location"]) not in (None, ""):
            used_locs.add(str(r[L["Location"]]).lower())
    for lc in locs:
        if lc[0] not in (None, "") and str(lc[0]).lower() not in used_locs:
            out.append({L["Location"]: lc[0]})
    return out


def apply(wb):
    if "Inventory" in wb.sheetnames:
        return False
    items, stock, conts, locs = read_old(wb)
    rows = migrate(items, stock, conts, locs)
    if len(rows) > STOCK_N:
        raise SystemExit(f"{len(rows)} rows do not fit in Inventory (limit {STOCK_N}).")

    # ---------------------------------------------------------- Inventory sheet
    inv = wb.create_sheet("Inventory", index=wb.sheetnames.index("Dashboard") + 1)
    inv.sheet_properties.tabColor = "F2B01E"
    for c, (h, w) in enumerate(zip(COLS, WIDTHS), 1):
        cell = inv.cell(row=1, column=c, value=h)
        cell.font, cell.alignment = WHITE_B, Alignment(wrap_text=True, vertical="center")
        cell.fill = HEAD if c <= 17 else HEAD_CALC
        inv.column_dimensions[chr(64 + c)].width = w
    inv.row_dimensions[1].height = 32
    for col in "STU":
        inv.column_dimensions[col].hidden = True
    for r in range(2, S_END + 1):
        for c in range(1, 18):
            inv.cell(row=r, column=c).fill = INPUT
        inv.cell(row=r, column=3).number_format = DATE
        inv.cell(row=r, column=4).number_format = DATE
        inv.cell(row=r, column=18, value=f'=IF($A{r}="","",Stock!$L{r})').fill = CALC
        inv.cell(row=r, column=19, value=f'=IF($A{r}="","",IF(COUNTIF($A$2:$A{r},$A{r})=1,MAX(S$1:S{r - 1})+1,""))')
        inv.cell(row=r, column=20, value=f'=IF($E{r}="","",IF(COUNTIF($E$2:$E{r},$E{r})=1,MAX(T$1:T{r - 1})+1,""))')
        inv.cell(row=r, column=21, value=f'=IF($H{r}="","",IF(COUNTIF($H$2:$H{r},$H{r})=1,MAX(U$1:U{r - 1})+1,""))')
    for ri, row in enumerate(rows, 2):
        for col, v in row.items():
            if v not in (None, ""):
                inv[f"{col}{ri}"] = v
    inv.freeze_panes = "B2"
    inv.auto_filter.ref = f"A1:R{S_END}"

    def dv(rng_, **kw):
        d = DataValidation(allow_blank=True, **kw)
        inv.add_data_validation(d)
        d.add(rng_)

    soft = dict(type="list", errorStyle="information", showErrorMessage=True, errorTitle="Not in list",
                error="That is not in the list yet. Keep it anyway?")
    dv(f"A2:A{S_END}", formula1=f"=Items!$A$2:$A${I_END}", **soft)
    dv(f"E2:E{S_END}", formula1=f"=Containers!$A$2:$A${C_END}", **soft)
    dv(f"G2:G{S_END}", formula1=f"=Lists!$E$2:$E${LIST_N + 1}", **soft)
    dv(f"H2:H{S_END}", formula1=f"=Locations!$A$2:$A${LOC_END}", **soft)
    dv(f"J2:J{S_END}", formula1=f"=Lists!$A$2:$A${LIST_N + 1}", **soft)
    dv(f"K2:K{S_END}", formula1=f"=Lists!$B$2:$B${LIST_N + 1}", **soft)
    dv(f"L2:L{S_END}", formula1=f"=Lists!$C$2:$C${LIST_N + 1}", **soft)
    dv(f"M2:M{S_END}", formula1=f"=Lists!$D$2:$D${LIST_N + 1}", **soft)
    dv(f"B2:B{S_END}", type="decimal", operator="greaterThanOrEqual", formula1="0", showErrorMessage=True,
       errorTitle="Quantity", error="Enter a number, 0 or more.")
    dv(f"N2:O{S_END}", type="decimal", operator="greaterThanOrEqual", formula1="0", showErrorMessage=True,
       errorTitle="Number", error="Enter a number, 0 or more.")
    for col in "CD":
        dv(f"{col}2:{col}{S_END}", type="date", operator="greaterThan", formula1="36526", errorStyle="warning",
           showErrorMessage=True, errorTitle="Date", error="That does not look like a date (for example 2030-06-15). Keep it anyway?")

    inv.conditional_formatting.add(f"A2:Q{S_END}", FormulaRule(formula=['$R2="Expired"'], fill=solid("FDECEA")))
    inv.conditional_formatting.add(f"A2:Q{S_END}", FormulaRule(formula=['$R2="Soon"'], fill=solid("FFF4DC")))
    inv.conditional_formatting.add(f"A2:Q{S_END}", FormulaRule(formula=['$R2="Empty"'], font=Font(color="999999")))
    inv.conditional_formatting.add(f"R2:R{S_END}", FormulaRule(formula=['OR($R2="Expired",$R2="Soon")'], font=Font(bold=True, color="B42318")))

    def note(ref, text, h=80):
        inv[ref].comment = Comment(text, "Food Storage")
        inv[ref].comment.width, inv[ref].comment.height = 280, h

    note("A1", "One row = one batch. Pick an existing item or type a new one. A new item: also fill Category, Unit and the other item details once; later rows of the same item can leave them blank.", 110)
    note("B1", "Quantity of this batch in the item's unit. Use food by lowering this number (0 when it is gone).")
    note("C1", "Tip: Ctrl + ; (semicolon) types today's date.", 50)
    note("E1", "Bin/bucket/tote code, for example B-012. New container: type the code once and give it a name, kind and Location. Later rows only need the code.", 100)
    note("H1", "Where this batch is. A container's location is taken from its rows (the latest one filled in wins), so you can leave this blank on later rows.", 100)
    note("N1", "Restock at: when the item's total falls to this number or below it appears on the Shopping sheet. Type it once per item.", 90)
    note("O1", "Target stock: the Buy amount on Shopping fills up to this number.", 70)
    note("R1", "Calculated: Expired, Soon, OK, Empty or No date.", 50)

    # ---------------------------------------------------------- views
    it, st, co, lo = wb["Items"], wb["Stock"], wb["Containers"], wb["Locations"]
    for ws in (it, st, co, lo):
        ws.data_validations = DataValidationList()
        for row in ws.iter_rows(min_row=1, max_row=1):
            for cell in row:
                cell.comment = None

    def grey(ws, cols, last):
        for r in range(2, last + 1):
            for c in cols:
                ws.cell(row=r, column=c).fill = CALC
        for c in cols:
            ws.cell(row=1, column=c).fill = HEAD_CALC

    # Items A..L  <- Inventory
    imap = {2: "I", 4: "J", 5: "K", 6: "L", 7: "H", 8: "P", 9: "M", 12: "Q"}
    for r in range(2, I_END + 1):
        n = r - 1
        it.cell(row=r, column=1, value=f'=IFERROR(INDEX({rng("A")},MATCH({n},{rng("S")},0)),"")')
        it.cell(row=r, column=3, value=None)
        for c, src in imap.items():
            it.cell(row=r, column=c, value=f'=IF($A{r}="","",{last_nonblank("A", f"$A{r}", src)})')
        for c, src in ((10, "N"), (11, "O")):
            it.cell(row=r, column=c, value=f'=IF($A{r}="","",{last_nonblank("A", f"$A{r}", src, "0")})')
    grey(it, range(1, 13), I_END)
    # Stock A..E <- Inventory
    for r in range(2, S_END + 1):
        st.cell(row=r, column=1, value=f'=IF(Inventory!$A{r}="","",Inventory!$A{r})')
        st.cell(row=r, column=2, value=f'=IF(OR(Inventory!$A{r}="",Inventory!$B{r}=""),"",Inventory!$B{r})')
        st.cell(row=r, column=3, value=f'=IF(OR(Inventory!$A{r}="",Inventory!$C{r}=""),"",Inventory!$C{r})')
        st.cell(row=r, column=4, value=f'=IF(OR(Inventory!$A{r}="",Inventory!$D{r}=""),"",Inventory!$D{r})')
        st.cell(row=r, column=5, value=f'=IF(Inventory!$A{r}="","",Inventory!$E{r}&"")')
        cl = f'IFERROR(INDEX(Containers!$D$2:$D${C_END},MATCH($E{r},Containers!$A$2:$A${C_END},0))&"","")'
        il = f'IFERROR(INDEX(Items!$G$2:$G${I_END},MATCH($A{r},Items!$A$2:$A${I_END},0))&"","")'
        st.cell(row=r, column=10, value=f'=IF($A{r}="","",IF(Inventory!$H{r}<>"",Inventory!$H{r}&"",IF(LEN({cl})>0,{cl},{il})))')
    grey(st, range(1, 6), S_END)
    # Containers A..E
    for r in range(2, C_END + 1):
        n = r - 1
        co.cell(row=r, column=1, value=f'=IFERROR(INDEX({rng("E")},MATCH({n},{rng("T")},0))&"","")')
        for c, src in ((2, "F"), (3, "G"), (4, "H")):
            co.cell(row=r, column=c, value=f'=IF($A{r}="","",{last_nonblank("E", f"$A{r}", src)})')
        co.cell(row=r, column=5, value=None)
    grey(co, range(1, 6), C_END)
    # Locations
    for r in range(2, LOC_END + 1):
        lo.cell(row=r, column=1, value=f'=IFERROR(INDEX({rng("H")},MATCH({r - 1},{rng("U")},0))&"","")')
    grey(lo, [1], LOC_END)

    for ws, extra in ((it, "item"), (st, "batch"), (co, "container"), (lo, "location")):
        ws.sheet_properties.tabColor = "888888"
        ws["A1"].comment = Comment(f"Calculated from the Inventory sheet. Add or change each {extra} there. This sheet is protected (Review > Unprotect Sheet, no password).", "Food Storage")
        ws.protection.sheet = True
        ws.protection.autoFilter = False
        ws.protection.formatColumns = False
        ws.protection.formatRows = False

    # ---------------------------------------------------------- dashboard counts (formula cells now return "")
    db = wb["Dashboard"]
    for ref in ("B6", "E3"):
        v = db[ref].value
        if isinstance(v, str):
            db[ref].value = re.sub(r"COUNTA\(([^)]+)\)", r'COUNTIF(\1,"?*")', v)

    # ---------------------------------------------------------- Start Here text
    sh0 = wb["Start Here"]
    new = {
        "1. Locations": "1. Enter everything on the Inventory sheet. One row = one batch (for example: White rice, 25 lb, bought 2025-01-10, best by 2050-01-10, bucket B-001).",
        "2. Containers": "2. The first time you add an item, also fill its details once (category, unit, 'Restock at', ...). Later batches of the same item only need Item, Qty, dates and Container.",
        "3. Items": "3. New bin or bucket? Type its code once (for example B-012) with a name, kind and Location. Later rows only need the code. Locations are collected automatically.",
        "4. Stock": "4. Items, Stock, Containers and Locations are calculated from Inventory. Do not type there (grey, protected). To use food, lower its Qty on Inventory (0 when it is gone).",
        "5. Look at": "5. Look at Dashboard (expired, expiring soon, low stock), Shopping (auto list), and Contents (what is in any bin or location).",
    }
    for row in sh0.iter_rows(min_col=1, max_col=1):
        cell = row[0]
        for prefix, text in new.items():
            if isinstance(cell.value, str) and cell.value.startswith(prefix):
                cell.value = text
    for row in sh0.iter_rows(min_col=1, max_col=1):
        cell = row[0]
        if isinstance(cell.value, str):
            if cell.value.startswith("- Capacity"):
                cell.value = "- Capacity: 3,000 inventory rows (1,500 different items, 300 containers, 100 locations). Formulas are already filled down for that many rows."
            elif cell.value.startswith("- Rotation"):
                cell.value = "- Rotation (FIFO): 'Use order' on Stock (and the Dashboard 'Use these next' list) shows which batch of each item to use first."
    return True


if __name__ == "__main__":
    path = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "excel", "Food-Storage-Inventory.xlsx")
    wb = load_workbook(path)
    shutil.copyfile(path, path + ".bak")
    print("flattened" if apply(wb) else "already flat", end=": ")
    wb.calculation.fullCalcOnLoad = True
    wb.save(path)
    print(path)
