"""Generate and reopen Office files with independent readers. No network access."""
from pathlib import Path
from sys import argv

from docx import Document
from docx.shared import Pt as DocxPt, RGBColor as DocxRGBColor
from openpyxl import Workbook, load_workbook
from openpyxl.cell.rich_text import CellRichText, TextBlock
from openpyxl.cell.text import InlineFont
from openpyxl.styles import Font
from pptx import Presentation
from pptx.chart.data import CategoryChartData
from pptx.dml.color import RGBColor as PptxRGBColor
from pptx.enum.chart import XL_CHART_TYPE
from pptx.util import Inches as PptxInches, Pt as PptxPt

directory = Path("test-results/office")
directory.mkdir(exist_ok=True, parents=True)


def generate():
    doc = Document()
    doc.add_heading("Research notes", 0)
    doc.add_paragraph("Open ").add_run("source").bold = True
    styled = doc.add_paragraph()
    styled_run = styled.add_run("Styled report heading")
    styled_run.bold = True
    styled_run.font.name = "Georgia"
    styled_run.font.size = DocxPt(14)
    styled_run.font.color.rgb = DocxRGBColor(0x11, 0x22, 0x33)
    doc.add_comment(runs=styled_run, text="Review this paragraph", author="Reviewer")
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
        if i == "First":
            run = slide.placeholders[1].text_frame.paragraphs[0].runs[0]
            run.font.bold = True
            run.font.size = PptxPt(20)
            run.font.color.rgb = PptxRGBColor(0xAA, 0x22, 0x44)
            slide.notes_slide.notes_text_frame.text = "Speaker note for slide one"
            chart_data = CategoryChartData()
            chart_data.categories = ["East", "West"]
            chart_data.add_series("Sales", (19.2, 21.4))
            chart = slide.shapes.add_chart(
                XL_CHART_TYPE.COLUMN_CLUSTERED,
                PptxInches(1),
                PptxInches(4),
                PptxInches(4),
                PptxInches(2.5),
                chart_data,
            ).chart
            chart.has_title = True
            chart.chart_title.text_frame.text = "Quarterly revenue"
    presentation.save(directory / "notes.pptx")

    book = Workbook()
    sheet = book.active
    sheet.append(["Stock name", "Amount", "Total"])
    sheet.append(["Sample <number>", 33.5, "=2*B2"])
    sheet["A1"].font = Font(bold=True)
    sheet["A3"] = "Line one\nNext line"
    sheet["A4"] = CellRichText(
        TextBlock(InlineFont(b=True, color="0000FF"), "Styled bold "),
        TextBlock(InlineFont(i=True), "tag"),
    )
    book.create_sheet().append(["Another sheet"])
    book.save(directory / "notes.xlsx")


def verify(dual):
    suffix = ".bilingual" if dual else ".zh-CN"

    def expected(src, sep="\n"):
        return (src + sep if dual else "") + "译文 " + " ".join(src.split())

    doc = Document(directory / f"notes{suffix}.docx")
    assert doc.paragraphs[0].text == expected("Research notes")
    assert doc.paragraphs[1].text == expected("Open source")
    assert doc.paragraphs[2].text == expected("Styled report heading")
    assert list(doc.comments)[0].text == expected("Review this paragraph")
    assert doc.tables[0].cell(0, 0).text == expected("Material")
    assert doc.sections[0].footer.paragraphs[0].text == expected("Page footer")
    if dual:
        assert doc.paragraphs[1].runs[1].bold
        inserted = doc.paragraphs[2].runs[-1]
        assert inserted.bold
        assert inserted.font.name == "Georgia"
        assert inserted.font.size == DocxPt(14)
        assert inserted.font.color.rgb == DocxRGBColor(0x11, 0x22, 0x33)
    else:
        first = doc.paragraphs[2].runs[0]
        assert first.bold
        assert first.font.name == "Georgia"
        assert first.font.size == DocxPt(14)
        assert first.font.color.rgb == DocxRGBColor(0x11, 0x22, 0x33)

    presentation = Presentation(directory / f"notes{suffix}.pptx")
    assert len(presentation.slides) == 2
    for i, word in enumerate(["First", "Second"]):
        slide = presentation.slides[i]
        assert slide.shapes.title.text == expected(word + " slide", "\v")
        assert slide.placeholders[1].text == expected("Small details & real examples", "\v")
    first_slide = presentation.slides[0]
    assert first_slide.notes_slide.notes_text_frame.text == expected("Speaker note for slide one", "\v")
    chart = next(shape.chart for shape in first_slide.shapes if shape.has_chart)
    assert chart.chart_title.text_frame.text == expected("Quarterly revenue", "\v")
    styled_runs = first_slide.placeholders[1].text_frame.paragraphs[0].runs
    pptx_target = styled_runs[-1] if dual else styled_runs[0]
    assert pptx_target.font.bold
    assert pptx_target.font.size == PptxPt(20)
    assert pptx_target.font.color.rgb == PptxRGBColor(0xAA, 0x22, 0x44)

    book = load_workbook(directory / f"notes{suffix}.xlsx")
    assert book.active["A1"].value == expected("Stock name")
    assert book.active["A1"].font.bold
    assert book.active["A2"].value == expected("Sample <number>")
    assert book.active["A3"].value == expected("Line one\nNext line")
    assert book.active["A4"].value == expected("Styled bold tag")
    assert book.active["B2"].value == 33.5
    assert book.active["C2"].value == "=2*B2"
    assert book.worksheets[1]["A1"].value == expected("Another sheet")
    if dual:
        assert book.active["A1"].alignment.wrap_text is True
        assert book.active["A2"].alignment.wrap_text is True
        assert book.active["A4"].alignment.wrap_text is True
        assert book.worksheets[1]["A1"].alignment.wrap_text is True
        assert not book.active["B2"].alignment.wrap_text
        assert not book.active["C2"].alignment.wrap_text

    rich_book = load_workbook(directory / f"notes{suffix}.xlsx", rich_text=True)
    rich = rich_book.active["A4"].value
    assert isinstance(rich, CellRichText)
    if dual:
        assert len(rich) == 3
        assert rich[0].text == "Styled bold " and rich[0].font.b
        assert rich[1].text == "tag" and rich[1].font.i
        assert rich[2].text == "\n译文 Styled bold tag" and rich[2].font.b
    else:
        assert len(rich) == 1
        assert rich[0].text == "译文 Styled bold tag" and rich[0].font.b


if argv[1] == "generate":
    generate()
else:
    verify(True)
    verify(False)
