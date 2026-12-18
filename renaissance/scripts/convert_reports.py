#!/usr/bin/env python3
"""Convert Renaissance West Marin report DOCX files into readable HTML bodies."""

from __future__ import annotations

import html
import os
import re
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET

NS = {
    "w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
    "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    "wp": "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing",
}

ROOT = Path(__file__).resolve().parents[1]
UPLOADS = Path(
    "/home/ubuntu/.cursor/projects/agent-repos-west-marin-civic/uploads"
)

REPORTS = [
    {
        "id": "report-1",
        "docx": UPLOADS
        / "Report_1_-_We_Are_West_Marin__Oct_31_2026___1__0dd6.docx",
        "out": ROOT / "report-1.html",
        "media_dir": ROOT / "media" / "report-1",
        "title": "We Are West Marin!",
        "subtitle": "A love for land and communities on the edge",
        "number": "1 of 3",
        "download": "downloads/we-are-west-marin.docx",
        "prev": None,
        "next": ("report-2.html", "Vitality and Resilience"),
    },
    {
        "id": "report-2",
        "docx": UPLOADS
        / "Report_2_-_Adding_to_West_Marin_s_Vitality_and_Resilience__Oct_31_2026__21c4.docx",
        "out": ROOT / "report-2.html",
        "media_dir": ROOT / "media" / "report-2",
        "title": "Adding to West Marin's Vitality and Resilience",
        "subtitle": "Being careful stewards of a fragile place",
        "number": "2 of 3",
        "download": "downloads/vitality-and-resilience.docx",
        "prev": ("report-1.html", "We Are West Marin!"),
        "next": ("report-3.html", "Facts and Cases"),
    },
    {
        "id": "report-3",
        "docx": UPLOADS
        / "Report_3_-_West_Marin_Relevant_Facts_and_Cases__Oct_31_2026__183d.docx",
        "out": ROOT / "report-3.html",
        "media_dir": ROOT / "media" / "report-3",
        "title": "West Marin Relevant Facts and Cases",
        "subtitle": "The record behind the companion reports",
        "number": "3 of 3",
        "download": "downloads/facts-and-cases.docx",
        "prev": ("report-2.html", "Vitality and Resilience"),
        "next": None,
    },
]


def qn(tag: str) -> str:
    prefix, local = tag.split(":")
    return f"{{{NS[prefix]}}}{local}"


def load_relationships(z: zipfile.ZipFile) -> dict[str, str]:
    rels_path = "word/_rels/document.xml.rels"
    if rels_path not in z.namelist():
        return {}
    root = ET.fromstring(z.read(rels_path))
    out = {}
    for rel in root:
        rid = rel.attrib.get("Id")
        target = rel.attrib.get("Target")
        if rid and target:
            out[rid] = target
    return out


def extract_media(z: zipfile.ZipFile, media_dir: Path) -> dict[str, str]:
    import subprocess

    media_dir.mkdir(parents=True, exist_ok=True)
    # Clear previous extract so reconverts do not accumulate unused assets.
    for old in media_dir.iterdir():
        if old.is_file():
            old.unlink()

    mapping = {}
    for name in z.namelist():
        if not name.startswith("word/media/"):
            continue
        raw = Path(name).name
        dest = media_dir / raw
        dest.write_bytes(z.read(name))
        final = dest
        if dest.suffix.lower() == ".png" and dest.stat().st_size > 400_000:
            jpg = dest.with_suffix(".jpg")
            try:
                subprocess.run(
                    ["ffmpeg", "-y", "-i", str(dest), "-q:v", "4", str(jpg)],
                    check=True,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
                dest.unlink()
                final = jpg
            except (subprocess.CalledProcessError, FileNotFoundError):
                final = dest
        rel = f"media/{media_dir.name}/{final.name}"
        mapping[name] = rel
        mapping[raw] = rel
        mapping[Path(name).name] = rel
    return mapping


def paragraph_runs_text(p: ET.Element) -> str:
    parts = []
    for node in p.iter():
        if node.tag == qn("w:t") and node.text:
            parts.append(node.text)
        elif node.tag == qn("w:tab"):
            parts.append("\t")
        elif node.tag == qn("w:br"):
            parts.append("\n")
    return "".join(parts)


def heading_level(p: ET.Element) -> int | None:
    style = p.find("w:pPr/w:pStyle", NS)
    if style is None:
        return None
    val = style.attrib.get(qn("w:val"), "")
    m = re.match(r"Heading(\d+)$", val, re.I)
    if m:
        return int(m.group(1))
    if val.lower() in {"title", "heading"}:
        return 1
    return None


def is_list_item(p: ET.Element) -> bool:
    return p.find("w:pPr/w:numPr", NS) is not None


def find_images(p: ET.Element, rels: dict[str, str], media_map: dict[str, str]) -> list[str]:
    urls = []
    for blip in p.findall(".//a:blip", NS):
        rid = blip.attrib.get(qn("r:embed")) or blip.attrib.get(
            "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}embed"
        )
        if not rid:
            continue
        target = rels.get(rid)
        if not target:
            continue
        target = target.replace("\\", "/")
        if target.startswith("/"):
            target = target[1:]
        if not target.startswith("word/"):
            target = "word/" + target.lstrip("/")
        url = media_map.get(target) or media_map.get(Path(target).name)
        if url:
            urls.append(url)
    return urls


def slugify(text: str) -> str:
    s = re.sub(r"[^a-zA-Z0-9]+", "-", text.strip().lower()).strip("-")
    return s[:80] or "section"


def looks_like_toc_line(text: str) -> bool:
    if re.search(r"\t\d+$", text):
        return True
    if re.search(r"\.{3,}\s*\d+$", text):
        return True
    if re.match(r"^.+\s\d+$", text) and len(text) < 90 and not text.endswith("."):
        # Contents entries like "Why We Wrote This2"
        if re.search(r"[A-Za-z]\d+$", text):
            return True
    return False


def is_figure_caption(text: str) -> bool:
    # Case studies are section titles ("Case 1, San Juan County"), not figure captions.
    return bool(re.match(r"^(Figure|Table|Map|Chart)\s+\d+", text, re.I))


def is_case_title(text: str) -> bool:
    return bool(re.match(r"^Case\s+\d+\b", text, re.I))


def clean_text(text: str) -> str:
    text = text.replace("\u00a0", " ")
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def cell_text(tc: ET.Element) -> str:
    parts = []
    for p in tc.findall("./w:p", NS):
        t = clean_text(paragraph_runs_text(p))
        if t:
            parts.append(t)
    return " / ".join(parts)


def convert_table(tbl: ET.Element) -> str:
    rows = tbl.findall("./w:tr", NS)
    if not rows:
        return ""
    html_rows = []
    for i, tr in enumerate(rows):
        cells = tr.findall("./w:tc", NS)
        tag = "th" if i == 0 else "td"
        cell_html = "".join(
            f"<{tag}>{html.escape(cell_text(tc))}</{tag}>" for tc in cells
        )
        html_rows.append(f"<tr>{cell_html}</tr>")
    return (
        '<div class="table-wrap"><table class="report-table">'
        + "".join(html_rows)
        + "</table></div>"
    )


def convert_body(docx: Path, media_dir: Path) -> tuple[str, list[dict]]:
    with zipfile.ZipFile(docx) as z:
        rels = load_relationships(z)
        media_map = extract_media(z, media_dir)
        root = ET.fromstring(z.read("word/document.xml"))

    body = root.find("w:body", NS)
    if body is None:
        raise RuntimeError(f"No body in {docx}")

    toc: list[dict] = []
    html_parts: list[str] = []
    seen_slugs: dict[str, int] = {}
    started = False
    skip_front_matter = True
    start_re = re.compile(
        r"^(why we wrote this|good stewards are careful stewards|about this volume)\b",
        re.I,
    )

    for child in list(body):
        if child.tag == qn("w:tbl"):
            if not started:
                continue
            table_html = convert_table(child)
            if table_html:
                html_parts.append(table_html)
            continue

        if child.tag != qn("w:p"):
            continue

        images = find_images(child, rels, media_map)
        text = clean_text(paragraph_runs_text(child))
        level = heading_level(child)

        # Skip cover, title block, and contents until the first real section.
        if skip_front_matter:
            if text and start_re.match(text):
                skip_front_matter = False
                started = True
                if not level:
                    level = 1
            else:
                continue

        if not started and not text and not images:
            continue
        started = True

        if looks_like_toc_line(text) and not images:
            continue
        if re.match(r"^contents?$", text, re.I):
            continue

        for url in images:
            html_parts.append(
                f'<figure class="report-figure"><img src="{html.escape(url)}" alt="" loading="lazy"></figure>'
            )

        if not text:
            continue

        if level:
            slug_base = slugify(text)
            n = seen_slugs.get(slug_base, 0)
            seen_slugs[slug_base] = n + 1
            slug = slug_base if n == 0 else f"{slug_base}-{n + 1}"
            # Map Word Heading1 -> h2 in article (h1 is page title)
            tag = {1: "h2", 2: "h3", 3: "h4"}.get(level, "h4")
            toc.append({"level": level, "text": text, "id": slug})
            html_parts.append(
                f'<{tag} id="{html.escape(slug)}">{html.escape(text)}</{tag}>'
            )
            continue

        if is_case_title(text):
            slug_base = slugify(text)
            n = seen_slugs.get(slug_base, 0)
            seen_slugs[slug_base] = n + 1
            slug = slug_base if n == 0 else f"{slug_base}-{n + 1}"
            toc.append({"level": 2, "text": text, "id": slug})
            html_parts.append(
                f'<h3 id="{html.escape(slug)}" class="case-title">{html.escape(text)}</h3>'
            )
            continue

        if is_figure_caption(text):
            html_parts.append(f'<p class="caption">{html.escape(text)}</p>')
            continue

        if is_list_item(child):
            html_parts.append(f"<li>{html.escape(text)}</li>")
            continue

        # Group consecutive list items later; for now wrap lone li if previous wasn't ul
        html_parts.append(f"<p>{html.escape(text)}</p>")

    # Wrap consecutive <li> into <ul>
    wrapped: list[str] = []
    in_list = False
    for part in html_parts:
        if part.startswith("<li>"):
            if not in_list:
                wrapped.append("<ul>")
                in_list = True
            wrapped.append(part)
        else:
            if in_list:
                wrapped.append("</ul>")
                in_list = False
            wrapped.append(part)
    if in_list:
        wrapped.append("</ul>")

    return "\n".join(wrapped), toc


SHELL = """<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#0B3D4A">
<meta name="description" content="{meta_desc}">
<title>{title} — Renaissance West Marin</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,500;9..144,700&family=Manrope:wght@400;500;600;700&display=swap" rel="stylesheet">
<link rel="icon" href="assets/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="assets/site.css">
</head>
<body class="report-page">
<a class="skip-link" href="#article">Skip to report</a>
<header class="site-header">
  <div class="site-header-inner">
    <a class="brand" href="index.html">Renaissance <span>West Marin</span></a>
    <nav class="site-nav" aria-label="Primary">
      <a href="index.html#reports">Reports</a>
      <a href="index.html#event">Event</a>
      <a href="index.html#download">Download</a>
    </nav>
  </div>
</header>

<main class="report-layout">
  <aside class="toc" aria-label="On this page">
    <p class="toc-kicker">Report {number}</p>
    <p class="toc-title">{title}</p>
    <ol class="toc-list">
{toc_items}
    </ol>
  </aside>

  <article class="report-article" id="article">
    <header class="report-hero">
      <p class="eyebrow">Report {number} · October 31, 2026</p>
      <h1>{title}</h1>
      <p class="lede">{subtitle}</p>
      <p class="byline">Authored by Derek Lidow · Shared by Renaissance West Marin</p>
      <div class="report-actions">
        <a class="btn btn-primary" href="index.html#download">Email to download</a>
        <a class="btn btn-ghost" href="mailto:derek.lidow@gmail.com,john.p.josi@gmail.com?subject=Comment on {title_enc}">Send a comment</a>
      </div>
    </header>

    <div class="report-body">
{body}
    </div>

    <footer class="report-footer">
      <div class="report-nav">
{prev_link}
{next_link}
      </div>
      <p>For comments, questions, and suggestions: <a href="mailto:derek.lidow@gmail.com,john.p.josi@gmail.com">derek.lidow@gmail.com</a>, <a href="mailto:derek.lidow@gmail.com,john.p.josi@gmail.com">john.p.josi@gmail.com</a></p>
    </footer>
  </article>
</main>

<footer class="site-footer">
  <div class="site-footer-inner">
    <p><strong>Renaissance West Marin</strong> shares these reports for community access and discussion.</p>
    <p>Supported by the Good Luck Fund and Fund for West Marin · <a href="index.html">Home</a></p>
  </div>
</footer>
<script src="assets/site.js"></script>
</body>
</html>
"""


def render_page(meta: dict, body: str, toc: list[dict]) -> str:
    toc_items = []
    for item in toc:
        if item["level"] > 2:
            continue
        cls = "toc-h2" if item["level"] == 2 else "toc-h1"
        toc_items.append(
            f'      <li class="{cls}"><a href="#{html.escape(item["id"])}">{html.escape(item["text"])}</a></li>'
        )
    if not toc_items:
        toc_items.append("      <li><a href=\"#article\">Start of report</a></li>")

    prev_link = "<span></span>"
    if meta["prev"]:
        href, label = meta["prev"]
        prev_link = f'<a class="btn btn-ghost" href="{href}">← {html.escape(label)}</a>'
    next_link = "<span></span>"
    if meta["next"]:
        href, label = meta["next"]
        next_link = f'<a class="btn btn-ghost" href="{href}">{html.escape(label)} →</a>'

    return SHELL.format(
        title=html.escape(meta["title"]),
        title_enc=html.escape(meta["title"], quote=True),
        subtitle=html.escape(meta["subtitle"]),
        number=html.escape(meta["number"]),
        download=html.escape(meta["download"]),
        meta_desc=html.escape(f"{meta['title']} — Renaissance West Marin"),
        toc_items="\n".join(toc_items),
        body=body,
        prev_link=prev_link,
        next_link=next_link,
    )


def main() -> None:
    for meta in REPORTS:
        print(f"Converting {meta['id']}...")
        body, toc = convert_body(meta["docx"], meta["media_dir"])
        page = render_page(meta, body, toc)
        meta["out"].write_text(page, encoding="utf-8")
        print(
            f"  wrote {meta['out'].name}: {len(page):,} chars, {len(toc)} headings, "
            f"{len(list(meta['media_dir'].glob('*')))} media files"
        )


if __name__ == "__main__":
    main()
