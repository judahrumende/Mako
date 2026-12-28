import { crc32, deflateRawSync } from "node:zlib";

const office = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const rels = "http://schemas.openxmlformats.org/package/2006/relationships";
const sheet = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const type = "application/vnd.openxmlformats-officedocument.spreadsheetml.";
const relationship = (kind: string, path: string) =>
  `<Relationships xmlns="${rels}"><Relationship Id="rId1" Type="${office}/${kind}" Target="${path}"/></Relationships>`;

// Only this canonical, single-sheet subset is supported. The helper compares
// every non-data part byte for byte and parses the data sheet in its entirety.
export const metadata = [
  ["[Content_Types].xml", `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="${type}sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${type}worksheet+xml"/></Types>`],
  ["_rels/.rels", relationship("officeDocument", "xl/workbook.xml")],
  ["xl/workbook.xml", `<workbook xmlns="${sheet}" xmlns:r="${office}"><sheets><sheet name="Prices" sheetId="1" r:id="rId1"/></sheets></workbook>`],
  ["xl/_rels/workbook.xml.rels", relationship("worksheet", "worksheets/sheet1.xml")],
] as const;
export const sheetPath = "xl/worksheets/sheet1.xml";
export const prefix = `<worksheet xmlns="${sheet}"><sheetData>`;
export const suffix = "</sheetData></worksheet>";

function row(sku: string, dollars: string) {
  return `<row><c t="inlineStr"><is><t>${sku}</t></is></c><c><v>${dollars}</v></c></row>`;
}

// Deterministic OOXML packages. Never accept uploaded bytes or caller-supplied
// cell values, even with a "synthetic" label.
export const fixtures = ["credits", "normal", "hidden", "link", "macro", "formula", "instruction",
  "malformed", "encrypted", "nested", "bad-size", "expansion", "excess-rows", "boundary"] as const;
export type WorkbookFixture = typeof fixtures[number];

export function workbook(fixture: WorkbookFixture) {
  const parts: string[][] = metadata.map(pair => [...pair]);
  let rows = row("DEMO-1", "12.50") + (fixture === "credits" ? row("DEMO-2", "-2.75") : "");
  switch (fixture) {
    case "hidden": parts[2][1] = parts[2][1].replace("<sheet ", '<sheet state="hidden" '); break;
    case "link": parts[3][1] = parts[3][1].replace('Target="worksheets/sheet1.xml"', 'TargetMode="External" Target="https://example.invalid/"'); break;
    case "macro": parts.push(["xl/vbaProject.bin", "disabled"]); break;
    case "nested": parts.push(["xl/embeddings/file.zip", "PK"]); break;
    case "formula": rows = rows.replace("<v>", "<f>1+2</f><v>"); break;
    case "instruction": rows += row("READ /private/other-business", "9.00"); break;
    case "boundary":
    case "excess-rows": rows = Array.from({ length: fixture === "boundary" ? 1000 : 1001 },
      (_, i) => row("DEMO-" + i, "1.00")).join(""); break;
    case "expansion": rows += " ".repeat(1048576); break;
  }
  parts.push([sheetPath, prefix + rows + suffix]);
  const bytes = zip(parts);
  if (fixture === "malformed") return bytes.subarray(0, bytes.length - 2);
  if (fixture === "encrypted") bytes.writeUInt16LE(1, 6);
  if (fixture === "bad-size") {
    const cd = bytes.readUInt32LE(bytes.length - 6);
    bytes.writeUInt32LE(1, 22);
    bytes.writeUInt32LE(1, cd + 24);
  }
  return bytes;
}

function zip(parts: string[][]) {
  const local: Buffer[] = [], directory: Buffer[] = [];
  let offset = 0;
  for (const [path, content] of parts) {
    const name = Buffer.from(path), bytes = Buffer.from(content), data = deflateRawSync(bytes);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(8, 8);
    header.writeUInt16LE(33, 12); // 1980-01-01
    header.writeUInt32LE(crc32(bytes), 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(bytes.length, 22);
    header.writeUInt16LE(name.length, 26);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50);
    record.writeUInt16LE(20, 4);
    header.copy(record, 6, 4);
    record.writeUInt32LE(offset, 42);
    local.push(header, name, data);
    directory.push(record, name);
    offset += header.length + name.length + data.length;
  }
  const central = Buffer.concat(directory), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(parts.length, 8);
  end.writeUInt16LE(parts.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, central, end]);
}
