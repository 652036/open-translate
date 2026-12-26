"""Generate and reopen Office files with independent readers. No network access."""
from pathlib import Path
from sys import argv

from docx import Document
from openpyxl import Workbook, load_workbook
from openpyxl.styles import Font
from pptx import Presentation

directory = Path("test-results/office")
directory.mkdir(exist_ok=True, parents=True)


def generate():
    doc = Document()
    doc.add_heading("Research notes", 0)
    doc.add_paragraph("Open ").add_run("source").bold = True
    table = doc.add_table(rows=2, cols=2)
    table.cell(0, 0).text = "Material"
    table.cell(1, 1).text = "New ideas"
    doc.sections[0].footer.paragraphs[0].text = "Page footer"
    doc.save(directory / "notes.docx")

    presentation = Presentation()
    for i in ["First", "Second"]:
        slide = presentation.slides.add_slide(presentation.slide_layouts[0])
        slide.shapes.title.text = i + " slide"
        slide.placeholders[1].text = "Small details & real examples"
        slide.notes_slide.notes_text_frame.text = i + " speaker note"
    presentation.save(directory / "notes.pptx")

    book = Workbook()
    sheet = book.active
    sheet.append(["Stock name", "Amount", "Total"])
    sheet.append(["Sample <number>", 33.5, "=2*B2"])
    sheet["A1"].font = Font(bold=True)
    sheet["A3"] = "Line one\nNext line"
    book.create_sheet().append(["Another sheet"])
    book.save(directory / "notes.xlsx")


def verify(dual):
    suffix = ".bilingual" if dual else ".zh-CN"

    def expected(src, sep="\n"):
        return (src + sep if dual else "") + "译文 " + " ".join(src.split())

    doc = Document(directory / f"notes{suffix}.docx")
    assert doc.paragraphs[0].text == expected("Research notes")
    assert doc.paragraphs[1].text == expected("Open source")
    assert doc.tables[0].cell(0, 0).text == expected("Material")
    assert doc.sections[0].footer.paragraphs[0].text == expected("Page footer")
    if dual:
        assert doc.paragraphs[1].runs[1].bold
    presentation = Presentation(directory / f"notes{suffix}.pptx")
    assert len(presentation.slides) == 2
    for i, word in enumerate(["First", "Second"]):
        slide = presentation.slides[i]
        assert slide.shapes.title.text == expected(word + " slide", "\v")
        assert slide.placeholders[1].text == expected("Small details & real examples", "\v")
        assert slide.notes_slide.notes_text_frame.text == expected(word + " speaker note", "\v")
    book = load_workbook(directory / f"notes{suffix}.xlsx")
    assert book.active["A1"].value == expected("Stock name")
    assert book.active["A1"].font.bold
    assert book.active["A2"].value == expected("Sample <number>")
    assert book.active["A3"].value == expected("Line one\nNext line")
    assert book.active["B2"].value == 33.5
    assert book.active["C2"].value == "=2*B2"
    assert book.worksheets[1]["A1"].value == expected("Another sheet")


if argv[1] == "generate":
    generate()
else:
    verify(True)
    verify(False)
