import { useEffect, useRef, useState } from "react";

const indentUnit = "  ";
const maxIndent = 6;

export default function RichMarkdownEditor({ value, onChange }) {
  const [blocks, setBlocks] = useState(() => parseBlocks(value));
  const lastSerialized = useRef(serializeBlocks(blocks));
  const refs = useRef(new Map());
  const composing = useRef(false);

  useEffect(() => {
    if (value !== lastSerialized.current) {
      const nextBlocks = parseBlocks(value);
      lastSerialized.current = serializeBlocks(nextBlocks);
      setBlocks(nextBlocks);
    }
  }, [value]);

  function commit(nextBlocks, focus) {
    const normalized = (nextBlocks.length ? nextBlocks : [newBlock("p", "")]).map(normalizeBlock);
    setBlocks(normalized);
    const serialized = serializeBlocks(normalized);
    lastSerialized.current = serialized;
    onChange(serialized);
    if (focus) {
      requestAnimationFrame(() => focusBlock(focus.id, focus.offset));
    }
  }

  function updateBlock(id, text, caretOffset) {
    const current = blocks.find((block) => block.id === id);
    if (!current) return;

    const shortcut = detectShortcut(text);
    if (shortcut) {
      const nextBlocks = blocks.map((block) =>
        block.id === id
          ? {
              ...block,
              type: shortcut.type,
              text: shortcut.text,
              indent: shortcut.indent ?? (canIndentType(shortcut.type) ? getBlockIndent(block) : 0)
            }
          : block
      );
      commit(nextBlocks, { id, offset: shortcut.text.length });
      return;
    }

    if (current.text === text) return;
    const nextBlocks = blocks.map((block) => (block.id === id ? { ...block, text } : block));
    commit(nextBlocks, { id, offset: caretOffset });
  }

  function handleInput(event) {
    if (composing.current || event.nativeEvent?.isComposing) return;
    const active = getActiveBlockInfo(event.currentTarget, blocks);
    if (!active) return;
    updateBlock(active.block.id, active.element.textContent || "", getCaretOffset(active.element));
  }

  function handleKeyDown(event) {
    if (composing.current || event.nativeEvent?.isComposing) return;
    const active = getActiveBlockInfo(event.currentTarget, blocks);
    if (!active) return;
    const { block, element, index } = active;
    const selectedBlocks = getSelectedBlockInfos(event.currentTarget, blocks);
    const selection = window.getSelection();
    const isCollapsed = !selection || selection.rangeCount === 0 || selection.isCollapsed;

    if (event.key === "Tab") {
      event.preventDefault();
      const caret = element ? getCaretOffset(element) : block.text.length;
      const indentTargets = selectedBlocks.length ? selectedBlocks : [active];
      if (block.type === "code" && indentTargets.length === 1) {
        if (!event.shiftKey) insertTextAtCaret(block, index, "\t");
        return;
      }
      adjustIndent(indentTargets, event.shiftKey ? -1 : 1, { id: block.id, offset: caret });
      return;
    }

    if ((event.key === "ArrowUp" || event.key === "ArrowDown") && isCollapsed) {
      const caret = getCaretOffset(element);
      const goingUp = event.key === "ArrowUp";
      const targetIndex = goingUp ? index - 1 : index + 1;
      const shouldMove = goingUp ? isCaretOnFirstLine(element) : isCaretOnLastLine(element);
      if (shouldMove && blocks[targetIndex]) {
        event.preventDefault();
        const target = blocks[targetIndex];
        focusBlock(target.id, Math.min(caret, target.text.length));
        return;
      }
    }

    if (event.key === "Enter") {
      event.preventDefault();
      const caret = element ? getCaretOffset(element) : block.text.length;
      const before = block.text.slice(0, caret);
      const after = block.text.slice(caret);

      if (block.type === "li" && block.text.trim() === "") {
        const indent = getBlockIndent(block);
        const nextBlocks = blocks.map((item) =>
          item.id === block.id
            ? { ...item, type: indent > 0 ? "li" : "p", text: "", indent: Math.max(0, indent - 1) }
            : item
        );
        commit(nextBlocks, { id: block.id, offset: 0 });
        return;
      }

      const nextType = block.type === "li" ? "li" : "p";
      const inserted = newBlock(nextType, after, getBlockIndent(block));
      const nextBlocks = [
        ...blocks.slice(0, index),
        { ...block, text: before },
        inserted,
        ...blocks.slice(index + 1)
      ];
      commit(nextBlocks, { id: inserted.id, offset: 0 });
      return;
    }

    if (event.key === "Backspace") {
      const caret = element ? getCaretOffset(element) : block.text.length;
      const indent = getBlockIndent(block);
      if (isCollapsed && caret === 0 && indent > 0 && canIndentType(block.type)) {
        event.preventDefault();
        adjustIndent([active], -1, { id: block.id, offset: 0 });
        return;
      }

      if (block.text.length === 0 && blocks.length > 1) {
        event.preventDefault();
        const previous = blocks[index - 1];
        const nextBlocks = blocks.filter((item) => item.id !== block.id);
        commit(nextBlocks, {
          id: previous?.id || nextBlocks[0].id,
          offset: previous?.text.length || 0
        });
        return;
      }

      if (caret === 0 && block.type !== "p") {
        event.preventDefault();
        const nextBlocks = blocks.map((item) => (item.id === block.id ? { ...item, type: "p" } : item));
        commit(nextBlocks, { id: block.id, offset: 0 });
      }
    }
  }

  function insertTextAtCaret(block, index, insertion) {
    const element = refs.current.get(block.id);
    const caret = element ? getCaretOffset(element) : block.text.length;
    const nextText = `${block.text.slice(0, caret)}${insertion}${block.text.slice(caret)}`;
    const nextBlocks = blocks.map((item, itemIndex) =>
      itemIndex === index ? { ...item, text: nextText } : item
    );
    commit(nextBlocks, { id: block.id, offset: caret + insertion.length });
  }

  function adjustIndent(targets, delta, focus) {
    const targetIds = new Set(targets.filter(({ block }) => canIndentType(block.type)).map(({ block }) => block.id));
    if (!targetIds.size) return;
    const nextBlocks = blocks.map((item) => {
      if (!targetIds.has(item.id)) return item;
      return { ...item, indent: clampIndent(getBlockIndent(item) + delta) };
    });
    commit(nextBlocks, focus);
  }

  function handlePaste(event) {
    if (composing.current || event.nativeEvent?.isComposing) return;
    const active = getActiveBlockInfo(event.currentTarget, blocks);
    if (!active) return;
    const { block, element, index } = active;
    const text = event.clipboardData.getData("text/plain");
    if (!text.includes("\n")) return;
    event.preventDefault();

    const caret = element ? getCaretOffset(element) : block.text.length;
    const before = block.text.slice(0, caret);
    const after = block.text.slice(caret);
    const pasted = parseBlocks(text);
    if (!pasted.length) return;

    pasted[0] = { ...pasted[0], text: before + pasted[0].text };
    pasted[pasted.length - 1] = {
      ...pasted[pasted.length - 1],
      text: pasted[pasted.length - 1].text + after
    };

    const nextBlocks = [...blocks.slice(0, index), ...pasted, ...blocks.slice(index + 1)];
    commit(nextBlocks, { id: pasted[pasted.length - 1].id, offset: pasted[pasted.length - 1].text.length - after.length });
  }

  return (
    <div
      className="rich-editor"
      aria-label="Markdown editor"
      contentEditable
      suppressContentEditableWarning
      onCompositionStart={() => {
        composing.current = true;
      }}
      onCompositionEnd={(event) => {
        composing.current = false;
        const active = getActiveBlockInfo(event.currentTarget, blocks);
        if (!active) return;
        updateBlock(active.block.id, active.element.textContent || "", getCaretOffset(active.element));
      }}
      onInput={handleInput}
      onKeyDown={handleKeyDown}
      onPaste={handlePaste}
    >
      {blocks.map((block, index) => {
        const Tag = tagForBlock(block.type);
        return (
          <Tag
            key={block.id}
            ref={(node) => {
              if (node) refs.current.set(block.id, node);
              else refs.current.delete(block.id);
            }}
            className={`md-block ${block.type}`}
            data-block-focus={block.id}
            data-indent={getBlockIndent(block)}
            style={{ "--indent-level": getBlockIndent(block) }}
            data-placeholder={placeholderForBlock(block, index)}
          >
            {block.text}
          </Tag>
        );
      })}
    </div>
  );
}

export function parseBlocks(markdown) {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const blocks = [];
  let codeMode = false;
  let codeLines = [];

  for (const line of lines) {
    if (/^```/.test(line)) {
      if (codeMode) {
        blocks.push(newBlock("code", codeLines.join("\n")));
        codeLines = [];
        codeMode = false;
      } else {
        codeMode = true;
      }
      continue;
    }

    if (codeMode) {
      codeLines.push(line);
      continue;
    }

    if (line.trim() === "") {
      if (blocks.length && blocks[blocks.length - 1].text !== "") {
        continue;
      }
      if (!blocks.length) blocks.push(newBlock("p", ""));
      continue;
    }

    const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      blocks.push(newBlock(`h${heading[1].length}`, heading[2]));
      continue;
    }

    const list = /^([ \t]*)[-*](?:\s+(.*))?$/.exec(line);
    if (list) {
      blocks.push(newBlock("li", list[2] || "", indentFromWhitespace(list[1])));
      continue;
    }

    const quote = /^([ \t]*)>\s?(.*)$/.exec(line);
    if (quote) {
      blocks.push(newBlock("quote", quote[2], indentFromWhitespace(quote[1])));
      continue;
    }

    const paragraph = /^([ \t]+)(\S.*)$/.exec(line);
    if (paragraph) {
      blocks.push(newBlock("p", paragraph[2], indentFromWhitespace(paragraph[1])));
      continue;
    }

    blocks.push(newBlock("p", line));
  }

  if (codeMode && codeLines.length) {
    blocks.push(newBlock("code", codeLines.join("\n")));
  }

  return blocks.length ? blocks : [newBlock("p", "")];
}

export function serializeBlocks(blocks) {
  return blocks.reduce((markdown, block, index) => {
    const line = serializeBlock(block);
    const previous = blocks[index - 1];
    if (index === 0) return line;
    const separator = block.type === "li" && previous?.type === "li" ? "\n" : "\n\n";
    return `${markdown}${separator}${line}`;
  }, "");
}

function serializeBlock(block) {
  const prefix = canIndentType(block.type) ? indentUnit.repeat(getBlockIndent(block)) : "";
  if (/^h[1-6]$/.test(block.type)) {
    return `${"#".repeat(Number(block.type.slice(1)))} ${block.text}`.trimEnd();
  }
  if (block.type === "li") return `${prefix}- ${block.text}`.trimEnd();
  if (block.type === "quote") return `${prefix}> ${block.text}`.trimEnd();
  if (block.type === "code") return `\`\`\`\n${block.text}\n\`\`\``;
  return `${prefix}${block.text}`.trimEnd();
}

function detectShortcut(text) {
  const heading = /^(#{1,6})\s(.*)$/.exec(text);
  if (heading) return { type: `h${heading[1].length}`, text: heading[2] };

  const list = /^([ \t]*)[-*]\s(.*)$/.exec(text);
  if (list) {
    return {
      type: "li",
      text: list[2],
      indent: list[1] ? indentFromWhitespace(list[1]) : undefined
    };
  }

  const quote = /^([ \t]*)>\s(.*)$/.exec(text);
  if (quote) {
    return {
      type: "quote",
      text: quote[2],
      indent: quote[1] ? indentFromWhitespace(quote[1]) : undefined
    };
  }

  const code = /^```\s(.*)$/.exec(text);
  if (code) return { type: "code", text: code[1] };

  return null;
}

function newBlock(type, text, indent = 0) {
  return {
    id: `b-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
    type,
    text,
    indent: canIndentType(type) ? clampIndent(indent) : 0
  };
}

function normalizeBlock(block) {
  return {
    ...block,
    indent: canIndentType(block.type) ? clampIndent(block.indent || 0) : 0
  };
}

function getBlockIndent(block) {
  return canIndentType(block.type) ? clampIndent(block.indent || 0) : 0;
}

function canIndentType(type) {
  return type === "p" || type === "li" || type === "quote";
}

function clampIndent(indent) {
  return Math.max(0, Math.min(maxIndent, Number.isFinite(indent) ? Math.round(indent) : 0));
}

function indentFromWhitespace(whitespace = "") {
  let units = 0;
  for (const char of whitespace) {
    units += char === "\t" ? 1 : 0.5;
  }
  return clampIndent(Math.floor(units));
}

function tagForBlock(type) {
  if (type === "h1") return "h1";
  if (type === "h2") return "h2";
  if (type === "h3") return "h3";
  if (type === "h4") return "h4";
  if (type === "h5") return "h5";
  if (type === "h6") return "h6";
  if (type === "li") return "div";
  if (type === "quote") return "blockquote";
  if (type === "code") return "pre";
  return "p";
}

function placeholderForBlock(block, index) {
  if (index === 0 && block.type === "p") return "输入 # 空格可创建标题";
  if (block.type === "li") return "列表项";
  if (block.type === "code") return "代码";
  return "继续写...";
}

function getActiveBlockInfo(root, blocks) {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return null;
  const element = closestBlockElement(selection.focusNode, root) || closestBlockElement(selection.anchorNode, root);
  if (!element) return null;
  const id = element.dataset.blockFocus;
  const index = blocks.findIndex((block) => block.id === id);
  if (index < 0) return null;
  return { element, block: blocks[index], index };
}

function getSelectedBlockInfos(root, blocks) {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return [];
  const range = selection.getRangeAt(0);
  return Array.from(root.querySelectorAll("[data-block-focus]"))
    .filter((element) => {
      try {
        return range.intersectsNode(element);
      } catch {
        return false;
      }
    })
    .map((element) => {
      const index = blocks.findIndex((block) => block.id === element.dataset.blockFocus);
      return index >= 0 ? { element, block: blocks[index], index } : null;
    })
    .filter(Boolean);
}

function closestBlockElement(node, root) {
  if (!node) return null;
  const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  if (!element || !root.contains(element)) return null;
  return element.closest("[data-block-focus]");
}

function focusBlock(id, offset) {
  const element = document.querySelector(`[data-block-focus="${id}"]`) || null;
  if (element) {
    setCaretOffset(element, offset);
  }
}

function getCaretOffset(element) {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return element.textContent?.length || 0;
  const range = selection.getRangeAt(0);
  const cloned = range.cloneRange();
  cloned.selectNodeContents(element);
  cloned.setEnd(range.endContainer, range.endOffset);
  return cloned.toString().length;
}

function isCaretOnFirstLine(element) {
  const caretRect = getCaretRect(element);
  if (!caretRect) return getCaretOffset(element) === 0;
  const blockRect = element.getBoundingClientRect();
  const lineHeight = getLineHeight(element);
  return caretRect.top <= blockRect.top + lineHeight * 0.7;
}

function isCaretOnLastLine(element) {
  const caretRect = getCaretRect(element);
  if (!caretRect) return getCaretOffset(element) >= (element.textContent?.length || 0);
  const blockRect = element.getBoundingClientRect();
  const lineHeight = getLineHeight(element);
  return caretRect.bottom >= blockRect.bottom - lineHeight * 0.7;
}

function getCaretRect(element) {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!element.contains(range.endContainer)) return null;
  const rects = range.getClientRects();
  if (rects.length) return rects[rects.length - 1];
  const rect = range.getBoundingClientRect();
  return rect.width || rect.height ? rect : null;
}

function getLineHeight(element) {
  const lineHeight = Number.parseFloat(window.getComputedStyle(element).lineHeight);
  return Number.isFinite(lineHeight) ? lineHeight : 24;
}

function setCaretOffset(element, offset) {
  const host = element.closest("[contenteditable='true']") || element;
  host.focus();
  const textNode = ensureTextNode(element);
  const range = document.createRange();
  range.setStart(textNode, Math.min(offset, textNode.textContent.length));
  range.collapse(true);
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
}

function ensureTextNode(element) {
  if (element.firstChild && element.firstChild.nodeType === Node.TEXT_NODE) {
    return element.firstChild;
  }
  const textNode = document.createTextNode("");
  element.textContent = "";
  element.appendChild(textNode);
  return textNode;
}
