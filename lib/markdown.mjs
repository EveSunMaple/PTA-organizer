const NAMED_ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  ldquo: "“",
  rdquo: "”",
  lsquo: "‘",
  rsquo: "’",
  middot: "·",
  times: "×",
  divide: "÷",
  le: "≤",
  ge: "≥",
  ne: "≠",
  plusmn: "±",
};

export function decodeEntities(text) {
  return String(text ?? "")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      try {
        return String.fromCodePoint(parseInt(hex, 16));
      } catch {
        return _;
      }
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      try {
        return String.fromCodePoint(Number(dec));
      } catch {
        return _;
      }
    })
    .replace(/&([a-z][a-z0-9]+);/gi, (all, name) =>
      Object.hasOwn(NAMED_ENTITIES, name) ? NAMED_ENTITIES[name] : all,
    );
}

function parseAttributes(tag) {
  const attrs = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>`=]+))/g;
  let match;
  while ((match = re.exec(tag))) {
    attrs[match[1].toLowerCase()] = decodeEntities(
      match[2] ?? match[3] ?? match[4] ?? "",
    );
  }
  return attrs;
}

export function resolveResourceUrl(src, context = {}) {
  const raw = String(src ?? "").trim();
  if (!raw) return "";
  if (raw.startsWith("~/")) {
    const { setId = "", problemId = "", origin = "https://pintia.cn" } = context;
    if (!setId || !problemId) return raw;
    return `${origin}/problem-sets/${encodeURIComponent(setId)}/problems/${encodeURIComponent(problemId)}/files/${raw.slice(2)}`;
  }
  if (raw.startsWith("//")) return `https:${raw}`;
  if (raw.startsWith("/")) return `${context.origin ?? "https://pintia.cn"}${raw}`;
  return raw;
}

function renderFenced(code, language = "") {
  const text = String(code ?? "").replace(/\r\n?/g, "\n");
  const runs = text.match(/`+/g) ?? [];
  const longest = runs.reduce((max, run) => Math.max(max, run.length), 0);
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}${language}\n${text.replace(/\n+$/, "")}\n${fence}`;
}

export function stripToText(input) {
  return decodeEntities(
    String(input ?? "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, "\n")
      .replace(/<[^>]+>/g, ""),
  )
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Convert the limited rich-text HTML returned by PTA into readable Markdown.
 * It never passes raw HTML through, which also keeps the local UI free of
 * script injection from problem content.
 */
export function htmlToMarkdown(input, context = {}) {
  if (input === null || input === undefined) return "";
  let s = String(input).replace(/\r\n?/g, "\n");
  if (!s.trim()) return "";

  const stash = [];
  const put = (value) => {
    const token = `\uE000PTABLOCK${stash.length}\uE001`;
    stash.push(value);
    return token;
  };

  // Tables and <pre> blocks first, so their inner whitespace and tags survive.
  s = s.replace(/<table\b[^>]*>([\s\S]*?)<\/table>/gi, (_, table) => {
    const rows = [];
    const rowRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
    let rowMatch;
    while ((rowMatch = rowRe.exec(table))) {
      const cells = [];
      const cellRe = /<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi;
      let cellMatch;
      while ((cellMatch = cellRe.exec(rowMatch[1]))) {
        const value = stripToText(cellMatch[1])
          .replace(/\s+/g, " ")
          .replace(/\|/g, "\\|")
          .trim();
        cells.push(value);
      }
      if (cells.length) rows.push(cells);
    }
    if (!rows.length) return "";
    const width = Math.max(...rows.map((row) => row.length));
    const padded = rows.map((row) => [...row, ...Array(width - row.length).fill("")]);
    const lines = [
      `| ${padded[0].join(" | ")} |`,
      `| ${Array(width).fill("---").join(" | ")} |`,
      ...padded.slice(1).map((row) => `| ${row.join(" | ")} |`),
    ];
    return `\n\n${put(lines.join("\n"))}\n\n`;
  });

  s = s.replace(/<pre\b([^>]*)>([\s\S]*?)<\/pre>/gi, (_, attrsText, inner) => {
    const codeTag = /<code\b([^>]*)>/i.exec(inner);
    const classText = `${attrsText} ${codeTag?.[1] ?? ""}`;
    const langMatch =
      /(?:language-|lang-)([a-zA-Z0-9_+#.-]+)/i.exec(classText) ||
      /data-lang=["']([^"']+)["']/i.exec(classText);
    let code = inner
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<[^>]+>/g, "");
    code = decodeEntities(code).replace(/\u00a0/g, " ");
    code = code.replace(/^\n+|\n+$/g, "");
    return `\n\n${put(renderFenced(code, langMatch?.[1]?.toLowerCase() ?? ""))}\n\n`;
  });

  // Images must be rewritten before removing all remaining tags.
  s = s.replace(/<img\b[^>]*>/gi, (tag) => {
    const attrs = parseAttributes(tag);
    const rawSrc = String(attrs.src ?? "").trim();
    // Drop unsafe schemes; PTA only legitimately serves http(s) or relative images.
    const isSafe =
      /^https?:\/\//i.test(rawSrc) ||
      rawSrc.startsWith("~/") ||
      rawSrc.startsWith("/") ||
      rawSrc.startsWith("//");
    if (!isSafe) return "";
    const src = resolveResourceUrl(rawSrc, context);
    if (!src) return "";
    const alt = (attrs.alt || "图片").replace(/[[\]]/g, " ");
    return `\n\n![${alt}](${src})\n\n`;
  });

  s = s.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (_, attrsText, inner) => {
    const attrs = parseAttributes(attrsText);
    const href = attrs.href || "";
    const label = stripToText(inner) || href;
    return href && /^(https?:|\/|#)/i.test(href)
      ? `[${label.replace(/[[\]]/g, "")}](${resolveResourceUrl(href, context)})`
      : label;
  });

  s = s.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, level, inner) => {
    const text = stripToText(inner);
    return `\n\n${"#".repeat(Math.min(6, Number(level) + 1))} ${text}\n\n`;
  });
  s = s.replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, _tag, inner) => {
    const text = stripToText(inner);
    return text ? ` **${text}** ` : "";
  });
  s = s.replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, _tag, inner) => {
    const text = stripToText(inner);
    return text ? ` *${text}* ` : "";
  });
  s = s.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, inner) => {
    const text = decodeEntities(inner.replace(/<[^>]+>/g, "")).replace(/\s+/g, " ");
    const ticks = text.includes("`") ? "``" : "`";
    return `${ticks}${text}${ticks}`;
  });
  s = s.replace(/<br\s*\/?>/gi, "\n");
  s = s.replace(/<hr\b[^>]*>/gi, "\n\n---\n\n");
  s = s.replace(/<li\b[^>]*>/gi, "\n- ");
  s = s.replace(/<\/(p|div|section|article|li|ul|ol|blockquote)>/gi, "\n\n");
  s = s.replace(/<(p|div|section|article|ul|ol|blockquote)\b[^>]*>/gi, "\n\n");
  s = s.replace(/<[^>]+>/g, "");

  s = decodeEntities(s).replace(/\u00a0/g, " ");
  // PTA answer placeholders such as ~@[](2) or @[](1).
  s = s.replace(/~?\s*@+\s*\[[^\]]*\]\([^)]*\)/g, "______");
  s = s.replace(/[ \t]+\n/g, "\n");
  s = s.replace(/[ \t]{2,}/g, " ");
  s = s.replace(/\n[ \t]+/g, "\n");
  s = s.replace(/\n{3,}/g, "\n\n");

  for (let i = 0; i < stash.length; i++) {
    s = s.split(`\uE000PTABLOCK${i}\uE001`).join(stash[i]);
  }
  s = s.replace(/\n{3,}/g, "\n\n").trim();
  // Make sure fenced blocks have one blank line on either side.
  s = s.replace(/\n+([ \t]*)(```[\s\S]*?```)[ \t]*\n+/g, "\n\n$2\n\n");
  s = s.replace(/\n+(\|[^\n]+\|\n\|[ :|-]+\|\n(?:\|[^\n]+\|\n?)+)/g, "\n\n$1");
  s = s.replace(/\n{3,}/g, "\n\n").trim();
  return s;
}

const RICH_HTML_TAG =
  /<\/?(?:p|div|br|img|pre|code|strong|b|em|i|u|s|del|ul|ol|li|table|thead|tbody|tfoot|tr|td|th|h[1-6]|span|a|sub|sup|hr)\b[^>]*>/i;

function containsRichHtml(text) {
  // Tags inside Markdown fenced code (for example a sample HTML program)
  // must not turn the whole description into an HTML document.
  const withoutCode = String(text)
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/~~~[\s\S]*?~~~/g, " ")
    .replace(/`[^`\n]*`/g, " ");
  return RICH_HTML_TAG.test(withoutCode);
}

function resolveMarkdownLinkTarget(target, context) {
  const url = String(target ?? "").trim();
  if (!url) return url;
  if (/^https?:\/\//i.test(url)) return url;
  if (url.startsWith("~/") || url.startsWith("/")) {
    return resolveResourceUrl(url, context);
  }
  return url;
}

/**
 * PTA currently stores new problem descriptions as Markdown while legacy
 * content (and some problem types) use HTML. Choose the matching converter
 * and resolve PTA-relative Markdown image/link targets along the way.
 */
export function richTextToMarkdown(input, context = {}) {
  if (input === null || input === undefined) return "";
  const text = String(input).replace(/\r\n?/g, "\n");
  if (!text.trim()) return "";
  if (containsRichHtml(text)) return htmlToMarkdown(text, context);
  let markdown = text.replace(
    /(!?\[[^\]]*\]\()([^)\s]+)(\))/g,
    (all, prefix, target, suffix) => {
      const resolved = resolveMarkdownLinkTarget(target, context);
      return resolved === target ? all : `${prefix}${resolved}${suffix}`;
    },
  );
  markdown = decodeEntities(markdown);
  return markdown.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function markdownExcerpt(markdown, length = 140) {
  const text = String(markdown ?? "")
    .replace(/```[\s\S]*?```/g, " [代码] ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " [图片] ")
    .replace(/[#>*_`~\-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > length ? text.slice(0, length - 1) + "…" : text;
}
