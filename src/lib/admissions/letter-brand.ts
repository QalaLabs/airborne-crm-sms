/**
 * Airborne Aviation Academy letterhead styling for printable admission letters.
 * Source of truth: "Airborne Aviation Academy Brand Book 2026" — Captain's Navy #00274C,
 * Ascend Red #DB241E, Stark White, Light Grey #F5F6F8, Obsidian #212121, Mid Grey #8A9BB0.
 * Montserrat (headings) + Roboto (body) with system fallbacks: the letter route's CSP blocks
 * remote web fonts, so brand fonts are used when installed and degrade to a clean sans-serif.
 * No gradients, no shadows, no hand-drawn elements (brand illustration rules).
 */

export const LETTERHEAD = {
  legalName: "Airborne Aviation Private Limited",
  cin: "U85306DL2026PTC465670",
  addressLines: ["E-549, 2nd Floor, Ramphal Chowk,", "Sector-7, Dwarka, New Delhi-110075"],
  phone: "+91 9953-777-320",
  email: "info@airborneaviation.in",
  web: "airborneaviation.in",
  tagline: "From Dream to Cockpit",
} as const;

export const LETTER_CSS = `
:root{--navy:#00274C;--red:#DB241E;--ink:#212121;--grey:#8A9BB0;--light:#F5F6F8}
*{box-sizing:border-box}
@page{size:A4;margin:0}
html{-webkit-print-color-adjust:exact;print-color-adjust:exact}
body{margin:0;background:var(--light);color:var(--ink);font-family:Roboto,'Segoe UI',Arial,Helvetica,sans-serif;font-size:10.5pt;line-height:1.5}
.page{position:relative;width:210mm;min-height:297mm;margin:12mm auto;background:#fff;display:flex;flex-direction:column;overflow:hidden;border:1px solid #e3e6ea}
.page>*{position:relative}
.topbar{height:5mm;background:var(--navy);border-bottom:1.2mm solid var(--red)}
.inner{padding:9mm 15mm 0 15mm;flex:1 0 auto}
.letterhead{display:flex;justify-content:space-between;align-items:flex-start;gap:12mm;padding-bottom:6mm;border-bottom:.4mm solid var(--navy)}
.letterhead img{display:block;width:44mm;height:auto}
.contact{text-align:right;font-size:8.5pt;line-height:1.55;color:var(--ink)}
.contact .org{font-family:Montserrat,Inter,'Segoe UI',Arial,sans-serif;font-weight:700;font-size:10pt;letter-spacing:.06em;text-transform:uppercase;color:var(--navy);margin-bottom:1mm}
.contact .sep{color:var(--red);padding:0 1mm}
.refrow{display:flex;justify-content:space-between;gap:10mm;margin:7mm 0 6mm;font-size:9.5pt}
.refrow .k{color:var(--grey);font-size:8pt;letter-spacing:.12em;text-transform:uppercase;display:block}
.refrow .v{font-weight:600;color:var(--navy)}
.refrow .right{text-align:right}
.addressee{margin:0 0 6mm;font-size:10pt}
.addressee .name{font-family:Montserrat,Inter,'Segoe UI',Arial,sans-serif;font-weight:600;color:var(--navy);font-size:11pt}
.kicker{font-family:Montserrat,Inter,'Segoe UI',Arial,sans-serif;font-weight:700;font-size:8.5pt;letter-spacing:.3em;text-transform:uppercase;color:var(--red);margin:0 0 1.5mm}
.subject{font-family:Montserrat,Inter,'Segoe UI',Arial,sans-serif;font-weight:700;font-size:13pt;line-height:1.25;color:var(--navy);margin:0 0 5mm;padding-bottom:3mm;border-bottom:.2mm solid var(--grey)}
.body p{margin:0 0 3.2mm;text-align:left}
.draft{border:.5mm dashed #b45309;background:#fffbeb;color:#92400e;padding:3.5mm 4mm;margin:0 0 5mm;font-size:9.5pt}
.watermark{position:absolute;top:46%;left:50%;transform:translate(-50%,-50%) rotate(-30deg);font-family:Montserrat,Inter,Arial,sans-serif;font-weight:800;font-size:88pt;letter-spacing:.15em;color:rgba(219,36,30,.07);pointer-events:none;z-index:0;white-space:nowrap}
h2{font-family:Montserrat,Inter,'Segoe UI',Arial,sans-serif;font-weight:600;font-size:10.5pt;color:var(--navy);margin:7mm 0 2.5mm;display:flex;align-items:center;gap:2.5mm;break-after:avoid}
h2:before{content:"";width:1.4mm;height:4.2mm;background:var(--red);display:block}
table{border-collapse:collapse;width:100%;break-inside:avoid}
th,td{text-align:left;padding:2mm 3mm;font-size:9.5pt;vertical-align:top}
.details th[scope=row]{width:36%;color:#4b5a6b;font-weight:500;background:var(--light);border-bottom:.2mm solid #fff}
.details td{background:var(--light);border-bottom:.2mm solid #fff;font-weight:500}
.fees{border-top:.4mm solid var(--navy)}
.fees th[scope=row]{width:62%;font-weight:500;border-bottom:.2mm solid #dde2e8}
.fees td{text-align:right;border-bottom:.2mm solid #dde2e8;font-variant-numeric:tabular-nums}
.fees tr.total th,.fees tr.total td{background:var(--navy);color:#fff;font-weight:700;border-bottom:0}
.fees tr.balance th,.fees tr.balance td{font-weight:700;color:var(--navy)}
.grid thead th{background:var(--navy);color:#fff;font-family:Montserrat,Inter,'Segoe UI',Arial,sans-serif;font-weight:600;font-size:8.5pt;letter-spacing:.08em;text-transform:uppercase}
.grid tbody tr:nth-child(even) td{background:var(--light)}
.grid td{border-bottom:.2mm solid #e8ebef}
.grid th:nth-child(2),.grid td:nth-child(2){text-align:right;font-variant-numeric:tabular-nums}
.signoff{margin-top:12mm;break-inside:avoid;font-size:10pt}
.signoff .for{color:var(--ink)}
.signoff .line{width:58mm;border-bottom:.3mm solid var(--navy);height:16mm}
.signoff .who{font-weight:700;color:var(--navy);margin-top:1.5mm}
.signoff .sub{color:#4b5a6b;font-size:9pt}
.meta{font-size:8pt;color:#4b5a6b;margin:6mm 0 0}
.footer{margin-top:10mm;background:var(--navy);color:#fff;padding:5mm 15mm 5.5mm;font-size:8pt;line-height:1.55;border-top:1.2mm solid var(--red)}
.footer .row{display:flex;justify-content:space-between;align-items:flex-end;gap:10mm}
.footer .legal{font-weight:600;letter-spacing:.04em}
.footer .tag{font-family:Montserrat,Inter,'Segoe UI',Arial,sans-serif;font-weight:700;letter-spacing:.2em;text-transform:uppercase;font-size:7.5pt;text-align:right}
.footer .dim{color:#c3cedb}
@media print{body{background:#fff}.page{margin:0;border:0;width:auto;min-height:297mm}}
@media screen and (max-width:230mm){.page{width:auto;margin:0}}
`;
