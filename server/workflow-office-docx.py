"""Read the actual Word package for the local materials audit."""

import io
import json
import sys
from xml.etree import ElementTree as ET
from zipfile import ZipFile

NS = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
REL = "{http://schemas.openxmlformats.org/package/2006/relationships}"
OFFICE_REL = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
INTERNAL = {"ins", "del", "moveFrom", "moveTo", "commentRangeStart", "commentRangeEnd",
            "commentReference", "altChunk", "vanish", "webHidden", "instrText", "object"}
MAX_EXPANDED = 10_000_000


def xml(archive, filename):
    data = archive.read(filename)
    if b"<!DOCTYPE" in data.upper() or b"<!ENTITY" in data.upper():
        raise ValueError("Unsupported XML definitions")
    return ET.fromstring(data)


def read_word(data):
    with ZipFile(io.BytesIO(data)) as archive:
        members = archive.infolist()
        names = {item.filename for item in members}
        if len(members) != len(names) or sum(item.file_size for item in members) > MAX_EXPANDED:
            raise ValueError("Unsupported Word package size")
        if not {"[Content_Types].xml", "_rels/.rels", "word/document.xml"}.issubset(names):
            raise ValueError("Missing editable Word document")
        main = xml(archive, "word/document.xml")
        body = main.find(NS + "body")
        if body is None:
            raise ValueError("Missing Word body")
        issues = []
        lines = []
        links = []
        relationship_file = "word/_rels/document.xml.rels"
        relationships = {}
        if relationship_file in names:
            relationships = {rel.get("Id"): rel for rel in xml(archive, relationship_file).findall(REL + "Relationship")}
        for node in body.iter():
            if node.tag in {NS + field for field in INTERNAL}:
                issues.append("The Word file contains hidden copy, a comment, or revisions.")
            if node.tag == NS + "p":
                parts = []
                for part in node.iter():
                    if part.tag == NS + "t":
                        parts.append(part.text or "")
                    if part.tag in (NS + "br", NS + "tab"):
                        parts.append(" ")
                lines.append("".join(parts).strip())
            if node.tag == NS + "hyperlink" and node.get(OFFICE_REL + "id"):
                ref = relationships.get(node.get(OFFICE_REL + "id"))
                if ref is None or not ref.get("Type", "").endswith("/hyperlink"):
                    issues.append("The Word file contains an unreadable hyperlink.")
                else:
                    links.append(ref.get("Target", ""))
        for filename in names:
            if filename.startswith(("word/comments", "word/footnotes", "word/endnotes", "word/embeddings", "word/vbaProject")):
                issues.append("The Word package contains an unexpected attachment or note.")
            if filename.startswith(("word/header", "word/footer")) and filename.endswith(".xml"):
                for node in xml(archive, filename).iter(NS + "p"):
                    lines.append("".join(part.text or "" for part in node.iter(NS + "t")))
        if not any(lines):
            raise ValueError("Word body contains no editable text")
        page_sizes = body.findall(".//" + NS + "pgSz")
        if not page_sizes or any(node.get(NS + "w") != "12240" or node.get(NS + "h") != "15840" for node in page_sizes):
            issues.append("The Word file does not declare US Letter page size.")
        return {"lines": lines, "links": links, "issues": sorted(set(issues))}


if __name__ == "__main__":
    print(json.dumps(read_word(sys.stdin.buffer.read())))
