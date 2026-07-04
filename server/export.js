import fs from "node:fs";
import PDFDocument from "pdfkit";

const fontCandidates = [
  "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
  "/System/Library/Fonts/STHeiti Light.ttc",
  "/System/Library/Fonts/STHeiti Medium.ttc"
];

const pageMargin = 54;

export function exportMarkdown({ markdown, comments = [], includeComments = false }) {
  const body = markdown.trimEnd();
  if (!includeComments || comments.length === 0) return `${body}\n`;
  return `${body}\n\n---\n\n${formatCommentsMarkdown(comments)}\n`;
}

export function createPdfBuffer({ markdown, comments = [], includeComments = false, title = "Markdown Export" }) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    const doc = new PDFDocument({
      size: "A4",
      margins: {
        top: pageMargin,
        bottom: pageMargin,
        left: pageMargin,
        right: pageMargin
      },
      bufferPages: true,
      info: {
        Title: title || "Markdown Export",
        Creator: "Markdown Writing Coach"
      }
    });

    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("error", reject);
    doc.on("end", () => resolve(Buffer.concat(chunks)));

    const fontPath = findReadableFont();
    if (fontPath) {
      doc.registerFont("body", fontPath);
      doc.registerFont("bold", fontPath);
      doc.registerFont("mono", fontPath);
    }

    doc.font(fontPath ? "body" : "Helvetica");
    renderMarkdown(doc, markdown);

    if (includeComments && comments.length) {
      doc.addPage();
      writeHeading(doc, "写作评论", 1);
      renderComments(doc, comments);
    }

    addPageNumbers(doc);
    doc.end();
  });
}

export function safeFilename(name = "writing-export") {
  const safe = name
    .trim()
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return safe || "writing-export";
}

function renderMarkdown(doc, markdown) {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  let inCode = false;
  let codeLines = [];

  for (const line of lines) {
    if (/^```/.test(line)) {
      if (inCode) {
        writeCodeBlock(doc, codeLines.join("\n"));
        codeLines = [];
        inCode = false;
      } else {
        inCode = true;
      }
      continue;
    }

    if (inCode) {
      codeLines.push(line);
      continue;
    }

    if (line.trim() === "") {
      doc.moveDown(0.5);
      continue;
    }

    const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      writeHeading(doc, heading[2], heading[1].length);
      continue;
    }

    const list = /^([ \t]*)[-*]\s+(.*)$/.exec(line);
    if (list) {
      writeListItem(doc, list[2], indentFromWhitespace(list[1]));
      continue;
    }

    const quote = /^>\s?(.*)$/.exec(line);
    if (quote) {
      writeQuote(doc, quote[1]);
      continue;
    }

    const paragraph = /^([ \t]+)(\S.*)$/.exec(line);
    if (paragraph) {
      writeParagraph(doc, paragraph[2], indentFromWhitespace(paragraph[1]));
      continue;
    }

    writeParagraph(doc, line, 0);
  }

  if (inCode && codeLines.length) {
    writeCodeBlock(doc, codeLines.join("\n"));
  }
}

function renderComments(doc, comments) {
  const grouped = new Map();
  for (const comment of comments) {
    const heading = comment.headingText || "整篇文档";
    if (!grouped.has(heading)) grouped.set(heading, []);
    grouped.get(heading).push(comment);
  }

  for (const [heading, items] of grouped) {
    writeHeading(doc, heading, 3);
    for (const comment of items) {
      writeComment(doc, comment);
    }
  }
}

function writeHeading(doc, text, level) {
  const size = [0, 23, 18, 15, 13, 12, 12][Math.min(level, 6)];
  const before = level === 1 ? 0.3 : 0.8;
  const after = level === 1 ? 0.45 : 0.25;
  ensureSpace(doc, size * 2.2);
  doc.moveDown(before);
  doc
    .font("bold")
    .fontSize(size)
    .fillColor("#202621")
    .text(text, {
      lineGap: 2
    });
  doc.moveDown(after);
}

function writeParagraph(doc, text, indent = 0) {
  ensureSpace(doc, 42);
  doc
    .font("body")
    .fontSize(11)
    .fillColor("#202621")
    .text(text, {
      indent: indent * 18,
      lineGap: 4
    });
  doc.moveDown(0.45);
}

function writeListItem(doc, text, indent = 0) {
  ensureSpace(doc, 34);
  const x = doc.page.margins.left + indent * 18;
  const width = doc.page.width - doc.page.margins.right - x;
  doc.font("body").fontSize(11).fillColor("#202621");
  doc.text(`- ${text}`, x, doc.y, {
    width,
    lineGap: 4
  });
  doc.moveDown(0.25);
}

function writeQuote(doc, text) {
  ensureSpace(doc, 48);
  const startY = doc.y;
  const x = doc.page.margins.left + 12;
  const width = doc.page.width - doc.page.margins.right - x;
  doc
    .save()
    .strokeColor("#dce4dc")
    .lineWidth(3)
    .moveTo(doc.page.margins.left, startY + 2)
    .lineTo(doc.page.margins.left, startY + 22)
    .stroke()
    .restore();
  doc.font("body").fontSize(10.5).fillColor("#4d5a52").text(text, x, startY, {
    width,
    lineGap: 4
  });
  doc.moveDown(0.55);
}

function writeCodeBlock(doc, text) {
  ensureSpace(doc, 70);
  const x = doc.page.margins.left;
  const width = doc.page.width - doc.page.margins.left - doc.page.margins.right;
  const y = doc.y;
  const height = Math.max(34, estimateTextHeight(doc, text, width, 9.5) + 18);
  doc.roundedRect(x, y, width, height, 6).fill("#202621");
  doc.font("mono").fontSize(9.5).fillColor("#f5f7f4").text(text, x + 12, y + 10, {
    width: width - 24,
    lineGap: 3
  });
  doc.y = y + height + 12;
}

function writeComment(doc, comment) {
  ensureSpace(doc, 90);
  const x = doc.page.margins.left;
  const width = doc.page.width - doc.page.margins.left - doc.page.margins.right;
  const top = doc.y;

  const parts = [
    `${typeLabel(comment.type)} / ${categoryLabel(comment.category)} / ${severityLabel(comment.severity)}`,
    comment.quote ? `引用：${comment.quote}` : "",
    comment.comment || "",
    comment.suggestion ? `建议：${comment.suggestion}` : "",
    comment.replaceWith ? `可替换为：${comment.replaceWith}` : ""
  ].filter(Boolean);

  const height = Math.max(70, estimateTextHeight(doc, parts.join("\n"), width - 24, 10) + 28);
  doc.roundedRect(x, top, width, height, 6).fill("#f8faf7").stroke("#dce4dc");
  doc
    .font("body")
    .fontSize(10)
    .fillColor("#202621")
    .text(parts.join("\n"), x + 12, top + 12, {
      width: width - 24,
      lineGap: 4
    });
  doc.y = top + height + 10;
}

function addPageNumbers(doc) {
  const pages = doc.bufferedPageRange();
  for (let index = pages.start; index < pages.start + pages.count; index += 1) {
    doc.switchToPage(index);
    doc
      .font("body")
      .fontSize(8)
      .fillColor("#68716b")
      .text(`${index + 1} / ${pages.count}`, pageMargin, doc.page.height - doc.page.margins.bottom - 18, {
        align: "center",
        lineBreak: false,
        width: doc.page.width - pageMargin * 2
      });
  }
}

function estimateTextHeight(doc, text, width, fontSize) {
  const currentFontSize = doc._fontSize;
  doc.fontSize(fontSize);
  const height = doc.heightOfString(text || " ", {
    width,
    lineGap: 4
  });
  doc.fontSize(currentFontSize);
  return height;
}

function ensureSpace(doc, height) {
  if (doc.y + height > doc.page.height - doc.page.margins.bottom) {
    doc.addPage();
  }
}

function formatCommentsMarkdown(comments) {
  const grouped = new Map();
  for (const comment of comments) {
    const heading = comment.headingText || "整篇文档";
    if (!grouped.has(heading)) grouped.set(heading, []);
    grouped.get(heading).push(comment);
  }

  const sections = ["## 写作评论"];
  for (const [heading, items] of grouped) {
    sections.push("", `### ${heading}`);
    for (const comment of items) {
      sections.push(
        "",
        `- **${typeLabel(comment.type)} / ${categoryLabel(comment.category)} / ${severityLabel(comment.severity)}**`
      );
      if (comment.quote) sections.push(`  - 引用：${comment.quote}`);
      if (comment.comment) sections.push(`  - 评论：${comment.comment}`);
      if (comment.suggestion) sections.push(`  - 建议：${comment.suggestion}`);
      if (comment.replaceWith) sections.push(`  - 可替换为：${comment.replaceWith}`);
    }
  }
  return sections.join("\n");
}

function findReadableFont() {
  return fontCandidates.find((fontPath) => fs.existsSync(fontPath)) || null;
}

function indentFromWhitespace(whitespace = "") {
  let units = 0;
  for (const char of whitespace) {
    units += char === "\t" ? 1 : 0.5;
  }
  return Math.max(0, Math.floor(units));
}

function typeLabel(type) {
  return { quick: "快评", deep: "深评", codex: "Codex" }[type] || type || "评论";
}

function categoryLabel(category) {
  return {
    structure: "结构",
    clarity: "清晰",
    style: "表达",
    logic: "逻辑",
    tone: "语气",
    markdown: "MD"
  }[category] || category || "评论";
}

function severityLabel(severity) {
  return { low: "轻", medium: "中", high: "高" }[severity] || severity || "中";
}
