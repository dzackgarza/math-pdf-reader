import sys

import pikepdf

source, target = sys.argv[1:]
with pikepdf.open(source) as pdf, pikepdf.new() as book:
    for _ in range(5):
        book.pages.extend(pdf.pages)
    book.save(target)
