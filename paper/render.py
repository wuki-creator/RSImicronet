"""Render the manuscript's small Markdown subset as a self-contained PDF."""
import re
from pathlib import Path
from xml.sax.saxutils import escape

import reportlab
from reportlab.lib import colors
from reportlab.lib.enums import TA_LEFT
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.lib.utils import ImageReader
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import Image, PageBreak, Paragraph, SimpleDocTemplate

ROOT = Path(__file__).resolve().parent
FONTS = Path(reportlab.__file__).resolve().parent / "fonts"
for name, file in [("Vera", "Vera.ttf"), ("VeraBold", "VeraBd.ttf")]:
    pdfmetrics.registerFont(TTFont(name, str(FONTS / file)))
pdfmetrics.registerFontFamily("Vera", normal="Vera", bold="VeraBold")
width, height = 210*mm, 297*mm
doc = SimpleDocTemplate(str(ROOT/"RSImicronet.pdf"), pagesize=(width,height),
                        topMargin=23*mm,bottomMargin=20*mm,leftMargin=21*mm,rightMargin=21*mm,
                        title="Testing adaptive microfluidic control against a washout endpoint in a virtual islet rack",
                        author="RSImicronet project", invariant=1)
def style(name, size, leading, bold=False, before=0, after=6):
    return ParagraphStyle(name, fontName="VeraBold" if bold else "Vera", fontSize=size, leading=leading,
                          alignment=TA_LEFT, spaceBefore=before, spaceAfter=after,
                          textColor=colors.HexColor("#17282d"),keepWithNext=bold)
styles = {"title":style("title",22,27,True,0,12),"section":style("section",15,19,True,9,6),
          "sub":style("sub",12,16,True,7,6),"body":style("body",9.25,14.1),
          "caption":style("caption",8.1,11.5,False,3,9),"ref":style("ref",8.5,12.2)}

def inline(text):
    text = escape(text).replace("10⁻⁹","10<super>−9</super>")
    text = re.sub(r"\*\*(.+?)\*\*",r"<b>\1</b>",text)
    return re.sub(r"\[([^\]]+)\]\((https?://[^)]+)\)",r'<a color="#086e67" href="\2">\1</a>',text)

def furniture(canvas, document):
    canvas.saveState()
    canvas.setFillColor(colors.HexColor("#19665d"))
    canvas.setFont("VeraBold",8)
    canvas.drawString(23*mm,height-15*mm,"RSImicronet  /  Computational research")
    canvas.setStrokeColor(colors.HexColor("#b5cac5"))
    canvas.line(23*mm,height-17.5*mm,width-23*mm,height-17.5*mm)
    canvas.setFont("Vera",8)
    canvas.drawRightString(width-23*mm,12*mm,str(document.page))
    canvas.restoreState()

story=[]
for block in (ROOT/"manuscript.md").read_text(encoding="utf8").strip().split("\n\n"):
    if block == "<!-- page -->":
        story.append(PageBreak())
    elif block.startswith("!["):
        path=ROOT / re.fullmatch(r"!\[[^\]]+\]\(([^)]+)\)",block).group(1)
        w,h=ImageReader(str(path)).getSize()
        available=doc.width-12
        story.append(Image(str(path),width=available,height=available*h/w))
    else:
        key="caption" if block.startswith("**Figure") else "ref" if re.match(r"^\[\d+\]",block) else "body"
        for prefix,heading in [("### ","sub"),("## ","section"),("# ","title")]:
            if block.startswith(prefix):
                block,key=block[len(prefix):],heading
                break
        story.append(Paragraph(inline(block),styles[key]))
doc.build(story,onFirstPage=furniture,onLaterPages=furniture)
