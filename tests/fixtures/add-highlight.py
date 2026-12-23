"""Writes the PDF of the first argument to the second, with one more highlight on its first page."""

import sys

import pikepdf

source, target = sys.argv[1:]
with pikepdf.open(source) as pdf:
    highlight = pikepdf.Dictionary(
        Type=pikepdf.Name.Annot,
        Subtype=pikepdf.Name.Highlight,
        Rect=[72, 600, 300, 614],
        QuadPoints=[72, 614, 300, 614, 72, 600, 300, 600],
        C=[1, 1, 0],
        Contents="the second lemma",
    )
    pdf.pages[0].Annots.append(pdf.make_indirect(highlight))
    pdf.save(target)
