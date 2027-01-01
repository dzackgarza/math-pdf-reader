import sys

import pikepdf

with pikepdf.open(sys.argv[1]) as pdf:
    print(pdf.pages[0].Annots[0].Contents)
