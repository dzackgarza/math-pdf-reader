import sys

import pikepdf

source, target = sys.argv[1:]
with pikepdf.open(source) as pdf:
    del pdf.docinfo["/PDFBucketSourceLineage"]
    pdf.save(target)
