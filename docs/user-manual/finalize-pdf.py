"""Retain pages, links and outlines while assigning neutral PDF metadata."""
import sys
from pypdf import PdfWriter

source, destination, title = sys.argv[1:4]
writer = PdfWriter(clone_from=source)
writer.metadata = None
writer.add_metadata({
    "/Title": title,
    "/Author": "sonyrpm",
    "/Subject": "Software workflow, setup and review guidance",
    "/Keywords": "SJMR Accounting, user manual, VAT, GST",
})
if "/Metadata" in writer._root_object:
    del writer._root_object["/Metadata"]
with open(destination, "wb") as output:
    writer.write(output)
