# QuickBooks posting log

Every write made to QuickBooks through the MCP server (from approvals in the
Cursor chat). Newest first. Each QBO record's memo also carries the bank
description and SimpleFIN id, so it can be found in QBO by searching the memo.

**Undo:** `qbo_delete_transaction` with the QBO id (Purchase, Deposit, Bill, or
VendorCredit), or delete the record in QBO. Transfers: delete in QBO.

**Adding entries:** after any approved write batch, the agent appends a section
here (date, brief #, what, QBO ids) and commits it.

## 2026-12-30 — Deluxe Drywall check 1509

Check 1509, written December 30, is Loomans Kitchen Remodel. QuickBooks purchase 19241, $750.00, Contractors, memo 26130. Jobber expense on job 26130. The Dutch Mill stub for $9,066.86 was not entered: the photo does not show the check number or the job.

## 2026-11-21 — Arturo Moreno check 1500

Check 1500, written November 10, is the Lorens remodel hang. QuickBooks check 18985, $2,200, Contractors, memo 26101. Jobber already had the $2,200 Arturo expense on job 26101, so no second expense was added.

## 2026-11-21 — Deluxe Drywall check 1501

Check 1501, written November 13, is the Lorens remodel texture. QuickBooks check 18984, $750, Contractors, memo 26101. Jobber expense on job 26101.

## 2026-11-21 — Deluxe Drywall check 1499

Check 1499, written November 5, matches the day Brennan was on the Clendenen kitchen ceiling. QuickBooks check 18983, $750, Contractors, memo 26069. Jobber expense on job 26069.

## 2026-11-21 — Sales tax removed to match Jobber

These Jobber invoices have no sales tax. QuickBooks Automated Sales Tax had added tax anyway. The lines were marked non-taxable so the QuickBooks total matches Jobber. Tax removed: **$1,219.40**.

| QBO id | Invoice | Customer | Tax removed | QuickBooks total now | Balance now |
| --- | --- | --- | --- | ---: | ---: |
| 18809 | 25233 | Osky First Assembly of God | 42.00 | 6,025.00 | 0 |
| 18863 | 25240 | Jason & Cossette Clendenen | 196.00 | 2,800.00 | 0 |
| 18935 | 25243 | Cornie Van Den Broek | 50.40 | 907.00 | 0 |
| 18972 | 25249 | Marvin & Betty Vander Molen | 38.50 | 550.00 | 0 |
| 18974 | 25250 | Sheila Vander Leest | 14.00 | 243.52 | 0 |
| 18980 | 25248 | Jason Van Gorp | 263.20 | 3,897.58 | 0 |
| 18979 | 25246 | Lorens Construction | 472.50 | 6,750.00 | 6,750.00 |
| 18981 | 25245 | George Blom | 142.80 | 2,464.08 | 2,464.08 |

Adam Slings 25231 was left alone. QuickBooks shows it paid at $2,297.75, which is $143.85 above the Jobber total of $2,153.90. Removing the tax would make that payment larger than the invoice.

## 2026-10-13 — Brief approvals (all except checks #2 and #3)

| QBO id | Type | Date | Account | Category | Amount | Brief # |
| --- | --- | --- | --- | --- | --- | --- |
| 18614 | Credit Card Credit | 2026-10-01 | CC-Capital One (4558) | Job Supplies | 25.12 | 18 WAL-MART #0751 |
| 18612 | Credit Card Credit | 2026-10-07 | CC-Capital One Spark (7296) | Car & Truck | 1.00 | 23 RBTfuelmanusa |
| 18613 | Credit Card Credit | 2026-10-07 | CC-Capital One Spark (7296) | Car & Truck | 1.00 | 24 RBTfuelmanusa |

Banking: **Match** those three credit feed lines to these records. Do not add them again.

Checks #2 (1485, $800) and #3 (1483, $1,285) were left unposted for manual entry.

The other approved lines are feed-only. Clear them in the QBO Banking feed. Do not post them again: #1 and #4 match existing Intuit payroll tax payments; #5–17 and #19–22 are card charges.

## 2026-10-08 — FasTool refund (brief #21)

| QBO id | Type | Date | Account | Category | Amount | Bank line |
| --- | --- | --- | --- | --- | --- | --- |
| 18609 | Credit Card Credit | 2026-09-23 | CC-Capital One Spark (7296) | Small Tools & Equipment | 159.10 | PAYPAL *FASTOOL INC FA |

Banking: **Match** the Spark +159.10 feed line to 18609.

## 2026-10-07 — Brief approvals (all except #8, #10, #20)

| QBO id | Type | Date | From | To / Category | Amount | Brief # |
| --- | --- | --- | --- | --- | --- | --- |
| 18594 | Expense (Check) | 2026-09-17 | Checking-Marion County Bank (3696) | Wages | 1,685.28 | 1 |
| 18595 | Expense (Check) | 2026-09-17 | Checking-Marion County Bank (3696) | Wages | 1,950.48 | 2 |
| 18596 | Expense (Check) | 2026-09-17 | Checking-Marion County Bank (3696) | Wages | 1,674.19 | 4 |
| 18597 | Expense (Check) | 2026-09-17 | Checking-Marion County Bank (3696) | Wages | 176.76 | 5 |
| 18598 | Expense (Check) | 2026-09-17 | Checking-Marion County Bank (3696) | Wages | 1,390.95 | 6 |
| 18599 | Expense (Check) | 2026-09-17 | Checking-Marion County Bank (3696) | Wages | 1,590.95 | 7 |
| 18600 | Expense (Check) | 2026-09-02 | Checking-Marion County Bank (3696) | Wages | 1,841.21 | 11 |
| 18601 | Expense (Check) | 2026-09-02 | Checking-Marion County Bank (3696) | Wages | 1,613.65 | 13 |
| 18602 | Expense (Check) | 2026-09-02 | Checking-Marion County Bank (3696) | Wages | 1,612.49 | 14 |
| 18603 | Expense (Check) | 2026-09-02 | Checking-Marion County Bank (3696) | Wages | 1,590.96 | 15 |
| 18604 | Expense (Check) | 2026-09-02 | Checking-Marion County Bank (3696) | Wages | 1,390.96 | 16 |
| 18605 | Expense (Check) | 2026-09-02 | Checking-Marion County Bank (3696) | Wages | 212.96 | 17 |
| 18606 | Expense (Check) | 2026-09-02 | Checking-Marion County Bank (3696) | Wages | 119.81 | 18 |
| 18607 | Transfer | 2026-09-15 | Checking-Marion County Bank (3696) | CC-Capital One Spark (7296) | 11,433.24 | 9 + 22 |

Verified after posting: 15 bank lines matched these 14 records (the transfer
covers both feed sides); no duplicates.

Not posted (pending Brennan): #3 and #12 payroll tax (account?), #19 IA Dept of
Rev $470.75 (sales tax vs withholding?). Skipped: #8, #10, #20.

## 2026-10-07 — First 6 approvals

Feed-only approvals: no QuickBooks API writes. Marked processed so they are not
re-emailed; cleared by Brennan in QBO Banking.
