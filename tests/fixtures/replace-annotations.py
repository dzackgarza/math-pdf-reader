import sys

import pikepdf

source, target = sys.argv[1:]
with pikepdf.open(source) as pdf:
    highlight = pikepdf.Dictionary(
        Type=pikepdf.Name.Annot,
        Subtype=pikepdf.Name.Highlight,
        Rect=[72, 700, 300, 714],
        QuadPoints=[72, 714, 300, 714, 72, 700, 300, 700],
        Contents="the main theorem",
    )
    pdf.pages[0].Annots = pdf.make_indirect(
        pikepdf.Array([pdf.make_indirect(highlight)])
    )
    pdf.save(target)
