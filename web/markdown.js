// Small, dependency-free Markdown renderer for the PTA content we generate.
// All text is escaped first; raw HTML in problem content is never executed.

export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => {
    switch (char) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}

function safeUrl(value) {
  const raw = String(value ?? "").trim();
  return /^https?:\/\//i.test(raw) ? raw : null;
}

export function renderInlineMarkdown(source) {
  let text = String(source ?? "");
  const slots = [];
  const stash = (html) => {
    const token = `\uE000MD${slots.length}\uE001`;
    slots.push(html);
    return token;
  };
  const restore = (value) => {
    let out = value;
    for (let i = 0; i < slots.length; i++) {
      out = out.split(`\uE000MD${i}\uE001`).join(slots[i]);
    }
    return out;
  };

  // Inline code first. It protects markdown characters inside the span.
  text = text.replace(/(`+)([\s\S]*?)\1/g, (_, _ticks, code) => {
    const normalized = String(code).replace(/\n+/g, " ").trim();
    return stash(`<code>${escapeHtml(normalized)}</code>`);
  });

  text = text.replace(
    /!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;[^)]*&quot;)?\)/g,
    (_, alt, url) => {
      const safe = safeUrl(url);
      if (!safe) return alt;
      return stash(
        `<img src="${escapeHtml(safe)}" alt="${escapeHtml(alt)}" loading="lazy" referrerpolicy="no-referrer">`,
      );
    },
  );

  text = text.replace(
    /\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;[^)]*&quot;)?\)/g,
    (_, label, url) => {
      const safe = safeUrl(url);
      if (!safe) return label;
      return stash(
        `<a href="${escapeHtml(safe)}" target="_blank" rel="noreferrer noopener">${escapeHtml(label)}</a>`,
      );
    },
  );

  text = escapeHtml(text);
  text = text.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");
  return restore(text);
}

function isTableSeparator(line) {
  return /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(line);
}

function splitTableRow(line) {
  let value = String(line).trim();
  if (value.startsWith("|")) value = value.slice(1);
  if (value.endsWith("|") && !value.endsWith("\\|")) value = value.slice(0, -1);
  return value.split(/(?<!\\)\|/).map((cell) => cell.trim().replaceAll("\\|", "|"));
}

function isBlockStart(lines, index) {
  const line = lines[index] ?? "";
  if (!line.trim()) return true;
  if (/^\s*(`{3,}|~{3,})/.test(line)) return true;
  if (/^#{1,6}\s+/.test(line)) return true;
  if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) return true;
  if (/^>\s?/.test(line)) return true;
  if (/^\s*[-*]\s+/.test(line)) return true;
  if (/^\s*\d+[.)]\s+/.test(line)) return true;
  if (line.includes("|") && isTableSeparator(lines[index + 1] ?? "")) return true;
  return false;
}

/**
 * @param {string} source Markdown
 * @returns {string} safe HTML
 */
export function renderMarkdown(source) {
  const lines = String(source ?? "").replace(/\r\n?/g, "\n").split("\n");
  let html = "";
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) {
      i++;
      continue;
    }

    const fence = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      const markerChar = fence[1][0];
      const markerLength = fence[1].length;
      const code = [];
      i++;
      while (i < lines.length) {
        const closing = new RegExp(
          "^\\s*" + (markerChar === "`" ? "`" : "~") + "{" + markerLength + ",}\\s*$",
        );
        if (closing.test(lines[i])) {
          i++;
          break;
        }
        code.push(lines[i]);
        i++;
      }
      html += `<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`;
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const level = Math.min(6, heading[1].length);
      html += `<h${level}>${renderInlineMarkdown(heading[2])}</h${level}>`;
      i++;
      continue;
    }

    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      html += "<hr>";
      i++;
      continue;
    }

    if (line.includes("|") && isTableSeparator(lines[i + 1] ?? "")) {
      const header = splitTableRow(line);
      i += 2;
      const body = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
        body.push(splitTableRow(lines[i]));
        i++;
      }
      html += '<div class="overflow-x-auto"><table><thead><tr>';
      html += header.map((cell) => `<th>${renderInlineMarkdown(cell)}</th>`).join("");
      html += "</tr></thead><tbody>";
      for (const row of body) {
        html += "<tr>" + row.map((cell) => `<td>${renderInlineMarkdown(cell)}</td>`).join("") + "</tr>";
      }
      html += "</tbody></table></div>";
      continue;
    }

    if (/^>\s?/.test(line)) {
      const quoted = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        quoted.push(lines[i].replace(/^>\s?/, ""));
        i++;
      }
      html += `<blockquote>${renderMarkdown(quoted.join("\n"))}</blockquote>`;
      continue;
    }

    if (/^\s*[-*]\s+/.test(line)) {
      const items = [];
      while (i < lines.length) {
        const match = /^\s*[-*]\s+(.*)$/.exec(lines[i]);
        if (match) {
          items.push(match[1]);
          i++;
        } else if (lines[i].trim() && !isBlockStart(lines, i)) {
          items[items.length - 1] += "\n" + lines[i].trim();
          i++;
        } else break;
      }
      html += "<ul>" + items.map((item) => `<li>${renderInlineMarkdown(item).replaceAll("\n", "<br>")}</li>`).join("") + "</ul>";
      continue;
    }

    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items = [];
      while (i < lines.length) {
        const match = /^\s*\d+[.)]\s+(.*)$/.exec(lines[i]);
        if (match) {
          items.push(match[1]);
          i++;
        } else if (lines[i].trim() && !isBlockStart(lines, i)) {
          items[items.length - 1] += "\n" + lines[i].trim();
          i++;
        } else break;
      }
      html += "<ol>" + items.map((item) => `<li>${renderInlineMarkdown(item).replaceAll("\n", "<br>")}</li>`).join("") + "</ol>";
      continue;
    }

    const paragraph = [];
    while (i < lines.length && lines[i].trim() && (paragraph.length === 0 || !isBlockStart(lines, i))) {
      paragraph.push(lines[i]);
      i++;
    }
    html += `<p>${paragraph.map(renderInlineMarkdown).join("<br>")}</p>`;
  }

  return html;
}
