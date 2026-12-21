"""Generate and reopen Office and EPUB files with independent readers. No network access."""
from pathlib import Path
from sys import argv
import xml.etree.ElementTree as ET
import zipfile

from docx import Document
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.opc.constants import RELATIONSHIP_TYPE as RT
from openpyxl import Workbook, load_workbook
from openpyxl.styles import Font
from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.util import Pt

directory = Path("test-results/office")
directory.mkdir(exist_ok=True, parents=True)


def add_docx_hyperlink(paragraph, url, text):
    part = paragraph.part
    r_id = part.relate_to(url, RT.HYPERLINK, is_external=True)
    hyperlink = OxmlElement("w:hyperlink")
    hyperlink.set(qn("r:id"), r_id)
    run = OxmlElement("w:r")
    rPr = OxmlElement("w:rPr")
    rStyle = OxmlElement("w:rStyle")
    rStyle.set(qn("w:val"), "Hyperlink")
    rPr.append(rStyle)
    run.append(rPr)
    t = OxmlElement("w:t")
    t.text = text
    run.append(t)
    hyperlink.append(run)
    paragraph._p.append(hyperlink)


def generate():
    doc = Document()
    doc.add_heading("Research notes", 0)
    doc.add_paragraph("Open ").add_run("source").bold = True
    lead = doc.add_paragraph()
    lead_run = lead.add_run("Note:")
    lead_run.bold = True
    lead.add_run(" Keep this safe.")
    br_p = doc.add_paragraph()
    br_run = br_p.add_run("First line")
    br_run.add_break()
    br_p.add_run("Second line")
    link_p = doc.add_paragraph("Read ")
    add_docx_hyperlink(link_p, "https://example.com/guide", "the guide")
    link_p.add_run(" now.")
    table = doc.add_table(rows=2, cols=2)
    table.cell(0, 0).text = "Material"
    table.cell(1, 1).text = "New ideas"
    doc.sections[0].footer.paragraphs[0].text = "Page footer"
    doc.save(directory / "notes.docx")

    presentation = Presentation()
    for i in ["First", "Second"]:
        slide = presentation.slides.add_slide(presentation.slide_layouts[0])
        title_p = slide.shapes.title.text_frame.paragraphs[0]
        title_run = title_p.add_run()
        title_run.text = i + " slide"
        title_run.font.name = "Calibri"
        title_run.font.size = Pt(28)
        title_run.font.bold = True
        title_run.font.color.rgb = RGBColor(0xFF, 0xFF, 0xFF)
        body_p = slide.placeholders[1].text_frame.paragraphs[0]
        body_p.text = "Small details & real examples"
    # Slide 3: line break and hyperlink run
    slide3 = presentation.slides.add_slide(presentation.slide_layouts[1])
    slide3.shapes.title.text = "Links and breaks"
    body3 = slide3.placeholders[1].text_frame.paragraphs[0]
    r1 = body3.add_run()
    r1.text = "Line one"
    br = OxmlElement("a:br")
    body3._p.append(br)
    r2 = body3.add_run()
    r2.text = "Visit "
    r3 = body3.add_run()
    r3.text = "docs"
    r3.hyperlink.address = "https://example.com/docs"
    presentation.save(directory / "notes.pptx")

    book = Workbook()
    sheet = book.active
    sheet.append(["Stock name", "Amount", "Total"])
    sheet.append(["Sample <number>", 33.5, "=2*B2"])
    sheet["A1"].font = Font(bold=True)
    sheet["A3"] = "Line one\nNext line"
    book.create_sheet().append(["Another sheet"])
    book.save(directory / "notes.xlsx")

    epub_files = {
        "mimetype": "application/epub+zip",
        "META-INF/container.xml": (
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">'
            '<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>'
            "</container>"
        ),
        "OEBPS/content.opf": (
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<package xmlns="http://www.idpf.org/2007/opf" version="3.0">'
            '<manifest><item id="c1" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest>'
            '<spine><itemref idref="c1"/></spine>'
            "</package>"
        ),
        "OEBPS/chapter.xhtml": (
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<html xmlns="http://www.w3.org/1999/xhtml"><body>'
            '<p>Run <code>build()</code> and read <a href="ch2.xhtml">Chapter 2</a>.</p>'
            '<p><strong>Warning:</strong> First line<br/>Second line.</p>'
            "</body></html>"
        ),
    }
    with zipfile.ZipFile(directory / "notes.epub", "w") as zf:
        zf.writestr("mimetype", epub_files["mimetype"], compress_type=zipfile.ZIP_STORED)
        for name, content in epub_files.items():
            if name != "mimetype":
                zf.writestr(name, content)


def verify(dual):
    suffix = ".bilingual" if dual else ".zh-CN"

    def expected(src, sep="\n"):
        return (src + sep if dual else "") + "译文 " + " ".join(src.split())

    doc = Document(directory / f"notes{suffix}.docx")
    assert doc.paragraphs[0].text == expected("Research notes")
    assert doc.paragraphs[1].text == expected("Open source")
    assert doc.paragraphs[2].text == expected("Note: Keep this safe.")
    # Ensure bold lead-in does not bleed onto the plain body run
    body_runs = [r for r in doc.paragraphs[2].runs if "Keep this safe." in r.text]
    assert body_runs and all(not r.bold for r in body_runs), [(r.text, r.bold) for r in doc.paragraphs[2].runs]
    lead_runs = [r for r in doc.paragraphs[2].runs if "Note:" in r.text]
    assert lead_runs and all(r.bold for r in lead_runs)
    # Line break preserved
    expected_br = "First line\nSecond line\n译文 First line\nSecond line" if dual else "译文 First line\nSecond line"
    assert doc.paragraphs[3].text == expected_br, repr(doc.paragraphs[3].text)
    # Hyperlink preserved with non-empty text and target r:id
    w_ns = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
    links = doc.paragraphs[4]._p.findall("w:hyperlink", w_ns)
    assert len(links) == (2 if dual else 1), len(links)
    for link in links:
        assert link.get(qn("r:id")), "missing hyperlink r:id"
        link_text = "".join(t.text or "" for t in link.findall(".//w:t", w_ns))
        assert link_text == "the guide", repr(link_text)
    assert doc.tables[0].cell(0, 0).text == expected("Material")
    assert doc.sections[0].footer.paragraphs[0].text == expected("Page footer")
    if dual:
        assert doc.paragraphs[1].runs[1].bold

    presentation = Presentation(directory / f"notes{suffix}.pptx")
    assert len(presentation.slides) == 3
    for i, word in enumerate(["First", "Second"]):
        slide = presentation.slides[i]
        title_p = slide.shapes.title.text_frame.paragraphs[0]
        assert slide.shapes.title.text == expected(word + " slide", "\v")
        # Translated run must retain cloned white 28pt bold Calibri <a:rPr>
        translated_runs = [r for r in title_p.runs if "译文" in r.text]
        assert translated_runs, [r.text for r in title_p.runs]
        for r in translated_runs:
            assert r.font.size == Pt(28), r.font.size
            assert r.font.bold is True, r.font.bold
            assert r.font.name == "Calibri", r.font.name
            assert r.font.color.rgb == RGBColor(0xFF, 0xFF, 0xFF), r.font.color.rgb
        assert slide.placeholders[1].text == expected("Small details & real examples", "\v")
    # Slide 3: line break and hyperlink preserved
    slide3 = presentation.slides[2]
    p3 = slide3.placeholders[1].text_frame.paragraphs[0]
    expected_s3 = (
        "Line one\vVisit docs\v译文 Line one\vVisit docs"
        if dual
        else "译文 Line one\vVisit docs"
    )
    assert slide3.placeholders[1].text == expected_s3, repr(slide3.placeholders[1].text)
    link_runs = [r for r in p3.runs if r.hyperlink and r.hyperlink.address]
    assert len(link_runs) == (2 if dual else 1), [(r.text, r.hyperlink.address) for r in p3.runs]
    assert all(r.hyperlink.address == "https://example.com/docs" and r.text == "docs" for r in link_runs)

    book = load_workbook(directory / f"notes{suffix}.xlsx")
    assert book.active["A1"].value == expected("Stock name")
    assert book.active["A1"].font.bold
    assert book.active["A2"].value == expected("Sample <number>")
    assert book.active["A3"].value == expected("Line one\nNext line")
    assert book.active["B2"].value == 33.5
    assert book.active["C2"].value == "=2*B2"
    assert book.worksheets[1]["A1"].value == expected("Another sheet")

    with zipfile.ZipFile(directory / f"notes{suffix}.epub", "r") as zf:
        root = ET.fromstring(zf.read("OEBPS/chapter.xhtml"))
    xhtml = {"x": "http://www.w3.org/1999/xhtml"}
    ps = root.findall(".//x:p", xhtml)
    assert len(ps) == 2
    target0 = ps[0].find("x:span[@lang='zh-CN']", xhtml) if dual else ps[0]
    assert target0 is not None
    code0 = target0.find("x:code", xhtml)
    link0 = target0.find("x:a", xhtml)
    assert code0 is not None and code0.text == "build()"
    assert link0 is not None and link0.get("href") == "ch2.xhtml" and link0.text == "Chapter 2"
    target1 = ps[1].find("x:span[@lang='zh-CN']", xhtml) if dual else ps[1]
    assert target1 is not None
    strong1 = target1.find("x:strong", xhtml)
    br1 = target1.find("x:br", xhtml)
    assert strong1 is not None and strong1.text == "Warning:"
    assert br1 is not None
    assert strong1.tail == " First line", repr(strong1.tail)
    assert br1.tail == "Second line.", repr(br1.tail)


if argv[1] == "generate":
    generate()
else:
    verify(True)
    verify(False)
