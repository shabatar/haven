// Writes Word (.docx) files from marked's tokens. A .docx is a zip of XML files, so no library is needed.
// No DOM: images come from a loader passed in, which makes this testable directly.

import { inlineRuns, isExternalLink } from './exportFormats.js';

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const MAX_IMAGE_EMU = 5731510; // the text width of an A4 page with 1 inch margins
const EMU_PER_PIXEL = 9525;
const TEXT_WIDTH_DXA = 9026;
const BULLETS = '•◦▪';

// Control characters are not legal in XML, and Word refuses a file that has them.
const xml = (text) => String(text ?? '')
  // eslint-disable-next-line no-control-regex
  .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F￾￿]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const textRun = (text, props = '') => `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}<w:t xml:space="preserve">${xml(text)}</w:t></w:r>`;

class Writer {
  relationships = [];
  media = [];
  orderedLists = []; // start number of each numbered list; each one needs its own numbering instance
  drawingId = 0;

  constructor(loadImage) { this.loadImage = loadImage; }

  relationship(type, target, external = false) {
    const id = `rId${this.relationships.length + 10}`;
    this.relationships.push(`<Relationship Id="${id}" Type="${REL}/${type}" Target="${xml(target)}"${external ? ' TargetMode="External"' : ''}/>`);
    return id;
  }

  async image({ href, alt }) {
    const placeholder = textRun(alt ? `[Image: ${alt}]` : '[Image]');
    let image = null;
    try { image = await this.loadImage?.(href); } catch { /* shown as a placeholder */ }
    if (!image) return placeholder;
    const file = `image${this.media.length + 1}.${image.type === 'jpeg' ? 'jpeg' : 'png'}`;
    this.media.push({ name: `word/media/${file}`, data: image.bytes });
    const id = this.relationship('image', `media/${file}`);
    const scale = Math.min(1, MAX_IMAGE_EMU / (image.width * EMU_PER_PIXEL));
    const cx = Math.round(image.width * EMU_PER_PIXEL * scale);
    const cy = Math.round(image.height * EMU_PER_PIXEL * scale);
    const n = ++this.drawingId;
    return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${n}" name="Image ${n}" descr="${xml(alt)}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${n}" name="${file}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
  }

  async runs(tokens, marks = {}) {
    let out = '';
    for (const run of inlineRuns(tokens, marks)) {
      if (run.br) out += '<w:r><w:br/></w:r>';
      else if (run.image) out += await this.image(run.image);
      else {
        const props = [
          run.href && '<w:rStyle w:val="Hyperlink"/>',
          run.code && '<w:rStyle w:val="InlineCode"/>',
          run.bold && '<w:b/>', run.italic && '<w:i/>', run.strike && '<w:strike/>',
        ].filter(Boolean).join('');
        const piece = textRun(run.text, props);
        out += run.href && isExternalLink(run.href) ? `<w:hyperlink r:id="${this.relationship('hyperlink', run.href, true)}">${piece}</w:hyperlink>` : piece;
      }
    }
    return out;
  }

  async list(list, level, style) {
    const numId = list.ordered ? this.orderedLists.push(Number(list.start) || 1) + 1 : 1;
    let out = '';
    for (const item of list.items) {
      let first = true;
      const bullet = item.task
        ? `<w:ind w:left="${360 * (level + 1)}" w:hanging="360"/>`
        : `<w:numPr><w:ilvl w:val="${Math.min(level, 8)}"/><w:numId w:val="${numId}"/></w:numPr>`;
      for (const t of item.tokens ?? []) {
        if (t.type === 'list') { out += await this.list(t, level + 1, style); continue; }
        if (t.type === 'space' || t.type === 'checkbox') continue;
        const box = first && item.task ? textRun(item.checked ? '☑ ' : '☐ ') : '';
        const inner = t.tokens ? await this.runs(t.tokens) : textRun(t.text ?? '');
        out += `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ''}${first ? bullet : `<w:ind w:left="${360 * (level + 1)}"/>`}</w:pPr>${box}${inner}</w:p>`;
        first = false;
      }
    }
    return out;
  }

  async table(t) {
    const width = Math.floor(TEXT_WIDTH_DXA / Math.max(1, t.header.length));
    const row = async (cells, head) => {
      let out = `<w:tr>${head ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}`;
      for (const cell of cells) {
        const align = cell.align ? `<w:jc w:val="${{ left: 'left', center: 'center', right: 'right' }[cell.align] ?? 'left'}"/>` : '';
        const inner = await this.runs(cell.tokens, head ? { bold: true } : {});
        out += `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${head ? '<w:shd w:val="clear" w:color="auto" w:fill="F1F1EE"/>' : ''}</w:tcPr><w:p>${align ? `<w:pPr>${align}</w:pPr>` : ''}${inner}</w:p></w:tc>`;
      }
      return `${out}</w:tr>`;
    };
    let rows = await row(t.header, true);
    for (const cells of t.rows) rows += await row(cells, false);
    const border = (side) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="CCCCCC"/>`;
    return `<w:tbl><w:tblPr><w:tblW w:w="${TEXT_WIDTH_DXA}" w:type="dxa"/><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(border).join('')}</w:tblBorders></w:tblPr><w:tblGrid>${t.header.map(() => `<w:gridCol w:w="${width}"/>`).join('')}</w:tblGrid>${rows}</w:tbl><w:p/>`;
  }

  async blocks(tokens, style = '') {
    let out = '';
    const pPr = (name) => (name ? `<w:pPr><w:pStyle w:val="${name}"/></w:pPr>` : '');
    for (const t of tokens) {
      if (t.type === 'heading') out += `<w:p>${pPr(`Heading${Math.min(t.depth, 4)}`)}${await this.runs(t.tokens)}</w:p>`;
      else if (t.type === 'paragraph' || t.type === 'text') out += `<w:p>${pPr(style)}${await this.runs(t.tokens ?? [{ type: 'text', text: t.text }])}</w:p>`;
      else if (t.type === 'list') out += await this.list(t, 0, style);
      else if (t.type === 'blockquote') out += await this.blocks(t.tokens, 'Quote');
      else if (t.type === 'table') out += await this.table(t);
      else if (t.type === 'code') out += `<w:p>${pPr('CodeBlock')}${t.text.split('\n').map((line, i) => `${i ? '<w:r><w:br/></w:r>' : ''}${textRun(line)}`).join('')}</w:p>`;
      else if (t.type === 'hr') out += '<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="CCCCCC"/></w:pBdr></w:pPr></w:p>';
      else if (t.type === 'html') {
        const text = t.text.replace(/<[^>]*>/g, '').trim();
        if (text) out += `<w:p>${pPr(style)}${textRun(text)}</w:p>`;
      }
    }
    return out;
  }

  numbering() {
    const levels = (format, text) => Array.from({ length: 9 }, (_, i) => `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${text(i)}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${360 * (i + 1)}" w:hanging="360"/></w:pPr></w:lvl>`).join('');
    const ordered = this.orderedLists.map((start, i) => `<w:num w:numId="${i + 2}"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="${start}"/></w:lvlOverride></w:num>`).join('');
    return `${XML_HEAD}<w:numbering ${NS}><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>${levels('bullet', (i) => BULLETS[i % BULLETS.length])}</w:abstractNum><w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>${levels('decimal', (i) => `%${i + 1}.`)}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>${ordered}</w:numbering>`;
  }
}

function styles() {
  const heading = (n, size) => `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="80"/><w:outlineLvl w:val="${n - 1}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${size}"/></w:rPr></w:style>`;
  return `${XML_HEAD}<w:styles ${NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
${heading(1, 40)}${heading(2, 32)}${heading(3, 26)}${heading(4, 24)}
<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:pPr><w:pBdr><w:left w:val="single" w:sz="18" w:space="8" w:color="CCCCCC"/></w:pBdr><w:ind w:left="240"/></w:pPr><w:rPr><w:color w:val="555555"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="CodeBlock"><w:name w:val="Code Block"/><w:basedOn w:val="Normal"/><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F1F1EE"/><w:spacing w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:rFonts w:ascii="Menlo" w:hAnsi="Menlo" w:cs="Menlo"/><w:sz w:val="18"/></w:rPr></w:style>
<w:style w:type="character" w:styleId="InlineCode"><w:name w:val="Inline Code"/><w:rPr><w:rFonts w:ascii="Menlo" w:hAnsi="Menlo" w:cs="Menlo"/><w:sz w:val="20"/><w:shd w:val="clear" w:color="auto" w:fill="F1F1EE"/></w:rPr></w:style>
<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style>
</w:styles>`;
}

// `documents` is a list of token arrays; each one starts on a new page.
export async function buildDocx(documents, { loadImage = null } = {}) {
  const writer = new Writer(loadImage);
  const parts = [];
  for (const tokens of documents) parts.push(await writer.blocks(tokens));
  const body = parts.join('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
  const sectPr = '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>';
  const hasJpeg = writer.media.some((m) => m.name.endsWith('.jpeg'));
  const hasPng = writer.media.some((m) => m.name.endsWith('.png'));
  return zip([
    ['[Content_Types].xml', `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${hasJpeg ? '<Default Extension="jpeg" ContentType="image/jpeg"/>' : ''}${hasPng ? '<Default Extension="png" ContentType="image/png"/>' : ''}<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/></Types>`],
    ['_rels/.rels', `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`],
    ['word/document.xml', `${XML_HEAD}<w:document ${NS}><w:body>${body}${sectPr}</w:body></w:document>`],
    ['word/styles.xml', styles()],
    ['word/numbering.xml', writer.numbering()],
    ['word/_rels/document.xml.rels', `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="${REL}/numbering" Target="numbering.xml"/>${writer.relationships.join('')}</Relationships>`],
    ...writer.media.map((m) => [m.name, m.data]),
  ]);
}

// ---- zip (stored, not compressed: the XML is small and the images are compressed already) ---------

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function record(fields) {
  const size = fields.reduce((n, [, width]) => n + width, 0);
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  let at = 0;
  for (const [value, width] of fields) {
    if (width === 2) view.setUint16(at, value, true);
    else view.setUint32(at, value, true);
    at += width;
  }
  return out;
}

const DOS_DATE_1980 = 0x21; // 1 January 1980: a fixed date, so a file reveals nothing about when it was made

function zip(files) {
  const encoder = new TextEncoder();
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const [name, content] of files) {
    const nameBytes = encoder.encode(name);
    const data = typeof content === 'string' ? encoder.encode(content) : content;
    const crc = crc32(data);
    const shared = [[20, 2], [0x0800, 2], [0, 2], [0, 2], [DOS_DATE_1980, 2], [crc, 4], [data.length, 4], [data.length, 4], [nameBytes.length, 2], [0, 2]];
    const local = record([[0x04034B50, 4], ...shared]);
    chunks.push(local, nameBytes, data);
    central.push(record([[0x02014B50, 4], [20, 2], ...shared, [0, 2], [0, 2], [0, 2], [0, 4], [offset, 4]]), nameBytes);
    offset += local.length + nameBytes.length + data.length;
  }
  const centralSize = central.reduce((n, c) => n + c.length, 0);
  const end = record([[0x06054B50, 4], [0, 2], [0, 2], [files.length, 2], [files.length, 2], [centralSize, 4], [offset, 4], [0, 2]]);
  const parts = [...chunks, ...central, end];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
}
