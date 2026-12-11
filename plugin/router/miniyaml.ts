// A small, STRICT YAML-subset parser for policy.yaml. No dependencies.
//
// Why not a YAML library: Pi 1.8.0 lets extensions import only Pi's own packages and typebox
// (see dist/core/extensions/loader.js getAliases), and the Harbor task container has no npm install.
//
// Supported: block maps, block lists (of scalars or of maps), inline lists of scalars [a, b],
// quoted and plain scalars, integers/decimals, true/false, null/~, # comments.
// Everything else is an ERROR, never a guess: tabs, anchors/aliases/tags, multi-line strings,
// inline maps, duplicate keys, and YAML 1.1 words (yes/no/on/off) that other parsers read as booleans.
// plugin/router/miniyaml.check.py checks that PyYAML reads policy.yaml the same way.

export type YamlValue = string | number | boolean | null | YamlValue[] | { [key: string]: YamlValue };

export class YamlError extends Error {
  line: number;
  constructor(message: string, line: number) {
    super(`policy YAML line ${line}: ${message}`);
    this.line = line;
  }
}

interface Line { indent: number; text: string; no: number }

const KEY_RE = /^([A-Za-z0-9_][A-Za-z0-9_./-]*):(?:\s+(.*))?$/;
const AMBIGUOUS = new Set(["yes", "no", "on", "off", "y", "n", "true", "false", "null", "~"].flatMap((w) => [w, w.toUpperCase(), w[0].toUpperCase() + w.slice(1)]));

function stripComment(raw: string, no: number): string {
  let quote: string | null = null;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (quote) {
      if (c === "\\" && quote === '"') i++;
      else if (c === quote) quote = null;
    } else if (c === '"' || c === "'") quote = c;
    else if (c === "#" && (i === 0 || raw[i - 1] === " ")) return raw.slice(0, i);
  }
  if (quote) throw new YamlError("unclosed quote", no);
  return raw;
}

function toLines(text: string): Line[] {
  const out: Line[] = [];
  text.split(/\r?\n/).forEach((raw, idx) => {
    const no = idx + 1;
    if (raw.includes("\t")) throw new YamlError("tab character; indent with spaces only", no);
    const body = stripComment(raw, no).replace(/\s+$/, "");
    if (!body.trim()) return;
    if (/^(---|\.\.\.)(\s|$)/.test(body)) throw new YamlError("document markers (--- / ...) are not supported", no);
    const indent = body.length - body.trimStart().length;
    out.push({ indent, text: body.trimStart(), no });
  });
  return out;
}

function parseScalar(s: string, no: number): YamlValue {
  if (s.startsWith('"')) {
    if (!s.endsWith('"') || s.length < 2) throw new YamlError(`bad double-quoted string: ${s}`, no);
    try { return JSON.parse(s) as string; } catch { throw new YamlError(`bad double-quoted string: ${s}`, no); }
  }
  if (s.startsWith("'")) {
    if (!s.endsWith("'") || s.length < 2) throw new YamlError(`bad single-quoted string: ${s}`, no);
    const inner = s.slice(1, -1);
    if (/'(?!')/.test(inner.replace(/''/g, ""))) throw new YamlError(`bad single-quoted string: ${s}`, no);
    return inner.replace(/''/g, "'");
  }
  if (s.startsWith("[")) return parseFlowList(s, no);
  if (s.startsWith("{")) throw new YamlError("inline maps { } are not supported; use block style", no);
  if (/^[&*!|>%@`]/.test(s)) throw new YamlError(`unsupported YAML feature or unquoted special character: ${s}`, no);
  if (s === "true") return true;
  if (s === "false") return false;
  if (s === "null" || s === "~") return null;
  if (AMBIGUOUS.has(s)) throw new YamlError(`"${s}" is read differently by YAML parsers; write true/false or quote it`, no);
  if (/^-?\d+$/.test(s)) return parseInt(s, 10);
  if (/^-?\d+\.\d+$/.test(s)) return parseFloat(s);
  if (/^[-+.]?\d/.test(s) || /^0x/i.test(s)) throw new YamlError(`unclear number "${s}"; write a plain integer or decimal, or quote it`, no);
  if (/:\s/.test(s) || s.endsWith(":")) throw new YamlError(`unexpected ": " in a value; quote it: ${s}`, no);
  return s;
}

function parseFlowList(s: string, no: number): YamlValue[] {
  if (!s.endsWith("]")) throw new YamlError(`inline list must end with ]: ${s}`, no);
  const inner = s.slice(1, -1).trim();
  if (!inner) return [];
  const items: string[] = [];
  let cur = "", quote: string | null = null;
  for (const c of inner) {
    if (quote) { cur += c; if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'") { quote = c; cur += c; continue; }
    if (c === "[" || c === "]" || c === "{" || c === "}") throw new YamlError("nested inline lists/maps are not supported", no);
    if (c === ",") { items.push(cur.trim()); cur = ""; continue; }
    cur += c;
  }
  items.push(cur.trim());
  return items.map((it) => {
    if (!it) throw new YamlError(`empty item in inline list: ${s}`, no);
    return parseScalar(it, no);
  });
}

function isListItem(l: Line): boolean { return l.text === "-" || l.text.startsWith("- "); }

/** Parse the block that starts at lines[i] with exactly `indent`. Returns [value, next index]. */
function parseBlock(lines: Line[], i: number, indent: number): [YamlValue, number] {
  return isListItem(lines[i]) ? parseList(lines, i, indent) : parseMap(lines, i, indent);
}

function parseMap(lines: Line[], i: number, indent: number): [YamlValue, number] {
  const obj: { [k: string]: YamlValue } = {};
  while (i < lines.length && lines[i].indent === indent) {
    const l = lines[i];
    if (isListItem(l)) throw new YamlError("list item where a key was expected", l.no);
    const m = KEY_RE.exec(l.text);
    if (!m) throw new YamlError(`expected "key: value", got: ${l.text}`, l.no);
    const key = m[1];
    if (Object.prototype.hasOwnProperty.call(obj, key)) throw new YamlError(`duplicate key "${key}"`, l.no);
    const rest = m[2];
    i++;
    if (rest !== undefined && rest !== "") {
      obj[key] = parseScalar(rest, l.no);
    } else if (i < lines.length && lines[i].indent > indent) {
      [obj[key], i] = parseBlock(lines, i, lines[i].indent);
    } else if (i < lines.length && lines[i].indent === indent && isListItem(lines[i])) {
      [obj[key], i] = parseList(lines, i, indent); // "key:\n- a" (list at the key's indent)
    } else {
      obj[key] = null;
    }
  }
  if (i < lines.length && lines[i].indent > indent) throw new YamlError("unexpected indentation", lines[i].no);
  return [obj, i];
}

function parseList(lines: Line[], i: number, indent: number): [YamlValue, number] {
  const arr: YamlValue[] = [];
  while (i < lines.length && lines[i].indent === indent && isListItem(lines[i])) {
    const l = lines[i];
    const rest = l.text === "-" ? "" : l.text.slice(2).trimStart();
    if (!rest) {
      i++;
      if (i < lines.length && lines[i].indent > indent) [arr[arr.length], i] = parseBlock(lines, i, lines[i].indent);
      else arr.push(null);
    } else if (KEY_RE.test(rest)) {
      // "- key: v" starts a map whose keys sit at the column of "key".
      const col = indent + (l.text.length - rest.length);
      lines[i] = { indent: col, text: rest, no: l.no };
      let v: YamlValue;
      [v, i] = parseMap(lines, i, col);
      arr.push(v);
    } else if (rest.startsWith("- ") || rest === "-") {
      throw new YamlError("nested lists on one line are not supported", l.no);
    } else {
      arr.push(parseScalar(rest, l.no));
      i++;
    }
  }
  if (i < lines.length && lines[i].indent > indent) throw new YamlError("unexpected indentation", lines[i].no);
  return [arr, i];
}

export function parseYaml(text: string): YamlValue {
  const lines = toLines(text);
  if (!lines.length) return null;
  if (lines[0].indent !== 0) throw new YamlError("the first line must not be indented", lines[0].no);
  const [v, i] = parseBlock(lines, 0, 0);
  if (i < lines.length) throw new YamlError("unexpected content (check indentation)", lines[i].no);
  return v;
}
