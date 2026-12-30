import sys
from pypdf import PdfWriter, PdfReader
cover, body, dst = sys.argv[1:4]
w = PdfWriter()
w.append(PdfReader(cover))
w.append(PdfReader(body), import_outline=True)
w.add_metadata({"/Title": "SJMR Accounting - User Manual", "/Author": "sonyrpm", "/Subject": "User manual: common workflows, VAT and GST"})
with open(dst, "wb") as f:
    w.write(f)
