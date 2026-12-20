import type { Gender, ParsedMemberRecord } from "./types.ts";

// ============================================================================
// 오류 클래스 4종
// ============================================================================

export class ParsingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ParsingError";
  }
}

export class UnsupportedFileError extends ParsingError {
  constructor(message: string) {
    super(message);
    this.name = "UnsupportedFileError";
  }
}

export class MissingColumnError extends ParsingError {
  constructor(message: string) {
    super(message);
    this.name = "MissingColumnError";
  }
}

export class EmptyFileError extends ParsingError {
  constructor(message: string) {
    super(message);
    this.name = "EmptyFileError";
  }
}

// ============================================================================
// 상수
// ============================================================================

export const SUNDAY_WORSHIP = "주일예배";
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

// ============================================================================
// 내부 상수 및 타입
// ============================================================================

type CellValue = string | number | boolean | null | undefined;
type SheetData = { name: string; rows: CellValue[][] };

const OLE2_MSG =
  "구형 .xls(OLE2) 포맷은 지원하지 않습니다. .xlsx 또는 .csv 로 저장해 주세요.";
const CORRUPT_MSG =
  "파일을 읽을 수 없습니다(손상되었거나 지원하지 않는 형식).";

const TRUTHY_ATTENDANCE_VALUES = new Set<string>([
  "true",
  "1",
  "1.0",
  "o",
  "y",
  "yes",
  "출석",
  "참석",
  "v",
  "✓",
]);

const NAME_ALIASES = new Set(["이름", "성명", "name"]);
const GENDER_ALIASES = new Set(["성별", "gender"]);
const AGE_ALIASES = new Set([
  "나이_또는_출생연도",
  "나이또는출생연도",
  "나이",
  "출생연도",
  "생년",
  "age",
]);
const PREV_GROUP_ALIASES = new Set(["기존조", "이전조", "작년조", "조"]);

// ============================================================================
// 정규화 헬퍼
// ============================================================================

export function normalizeName(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value).trim().replace(/\s+/g, " ");
}

export function mapGender(value: unknown): Gender {
  if (value === null || value === undefined) return null;
  const normalized = String(value).trim().toLowerCase();
  if (!normalized) return null;

  if (
    normalized === "남" ||
    normalized === "남자" ||
    normalized === "남성" ||
    normalized === "m" ||
    normalized === "male" ||
    normalized === "형제"
  ) {
    return "M";
  }

  if (
    normalized === "여" ||
    normalized === "여자" ||
    normalized === "여성" ||
    normalized === "f" ||
    normalized === "female" ||
    normalized === "자매"
  ) {
    return "F";
  }

  return null;
}

export function splitAgeBirth(
  value: unknown,
  refYear?: number,
): { age: number | null; birth_year: number | null } {
  if (value === null || value === undefined || typeof value === "boolean") {
    return { age: null, birth_year: null };
  }

  let num: number;
  if (typeof value === "number") {
    num = value;
  } else {
    const trimmed = String(value).trim();
    if (!trimmed) return { age: null, birth_year: null };
    const direct = Number(trimmed);
    if (Number.isFinite(direct)) {
      num = direct;
    } else {
      const m = /^(-?\d+(?:\.\d+)?)\s*(?:세|년생|년)?$/.exec(trimmed);
      if (!m) return { age: null, birth_year: null };
      num = Number(m[1]);
    }
  }

  if (!Number.isFinite(num) || num <= 0) {
    return { age: null, birth_year: null };
  }

  const intNum = Math.trunc(num);
  if (intNum <= 0) {
    return { age: null, birth_year: null };
  }

  const currentYear = refYear ?? new Date().getFullYear();
  if (intNum >= 1900) {
    const calcAge = currentYear - intNum;
    return {
      age: calcAge < 0 ? null : calcAge,
      birth_year: intNum,
    };
  }

  return {
    age: intNum,
    birth_year: null,
  };
}

// ============================================================================
// 포맷 판별
// ============================================================================

function toUint8Array(source: Uint8Array | ArrayBuffer): Uint8Array {
  return source instanceof Uint8Array ? source : new Uint8Array(source);
}

function getExtension(filename?: string): string {
  if (!filename) return "";
  const base = filename.split(/[\\/]/).pop() ?? "";
  const dotIdx = base.lastIndexOf(".");
  if (dotIdx <= 0) return "";
  return base.slice(dotIdx).toLowerCase();
}

function detectFormat(bytes: Uint8Array, filename?: string): "xlsx" | "csv" {
  if (bytes.byteLength === 0) {
    throw new EmptyFileError("빈 파일입니다.");
  }

  // PK\x03\x04 (ZIP / OOXML)
  if (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x03 &&
    bytes[3] === 0x04
  ) {
    return "xlsx";
  }

  // D0 CF 11 E0 (OLE2 구형 .xls)
  if (
    bytes.byteLength >= 4 &&
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0
  ) {
    throw new UnsupportedFileError(OLE2_MSG);
  }

  const ext = getExtension(filename);
  if (ext) {
    if (ext === ".xlsx" || ext === ".xlsm") return "xlsx";
    if (ext === ".csv" || ext === ".txt") return "csv";
    if (ext === ".xls") throw new UnsupportedFileError(OLE2_MSG);
    throw new UnsupportedFileError(
      `지원하지 않는 파일 형식입니다(${ext}). .xlsx 또는 .csv 파일을 사용해 주세요.`,
    );
  }

  return "csv";
}

// ============================================================================
// 무의존성 ZIP 파서 + DecompressionStream("deflate-raw")
// ============================================================================

interface ZipEntryMeta {
  name: string;
  compressionMethod: number;
  compressedSize: number;
  localHeaderOffset: number;
}

const textDecoder = new TextDecoder("utf-8");

function normalizeZipPath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\/+/, "");
}

function parseZipDirectory(bytes: Uint8Array): Map<string, ZipEntryMeta> {
  if (bytes.byteLength < 22) {
    throw new UnsupportedFileError(CORRUPT_MSG);
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minOffset = Math.max(0, bytes.byteLength - 22 - 65535);
  let eocdOffset = -1;

  for (let i = bytes.byteLength - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      const commentLen = view.getUint16(i + 20, true);
      if (i + 22 + commentLen <= bytes.byteLength) {
        eocdOffset = i;
        break;
      }
    }
  }

  if (eocdOffset < 0) {
    throw new UnsupportedFileError(CORRUPT_MSG);
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);

  if (cdOffset + cdSize > eocdOffset || cdOffset + cdSize > bytes.byteLength) {
    throw new UnsupportedFileError(CORRUPT_MSG);
  }

  const entries = new Map<string, ZipEntryMeta>();
  let pos = cdOffset;

  for (let i = 0; i < totalEntries; i++) {
    if (pos + 46 > bytes.byteLength || view.getUint32(pos, true) !== 0x02014b50) {
      throw new UnsupportedFileError(CORRUPT_MSG);
    }

    const compressionMethod = view.getUint16(pos + 10, true);
    const compressedSize = view.getUint32(pos + 20, true);
    const fileNameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localHeaderOffset = view.getUint32(pos + 42, true);

    const nextPos = pos + 46 + fileNameLen + extraLen + commentLen;
    if (nextPos > bytes.byteLength) {
      throw new UnsupportedFileError(CORRUPT_MSG);
    }

    const name = normalizeZipPath(
      textDecoder.decode(bytes.subarray(pos + 46, pos + 46 + fileNameLen)),
    );

    entries.set(name, {
      name,
      compressionMethod,
      compressedSize,
      localHeaderOffset,
    });

    pos = nextPos;
  }

  return entries;
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  try {
    const ds = new DecompressionStream("deflate-raw");
    const writer = ds.writable.getWriter();
    const reader = ds.readable.getReader();
    const chunk = new Uint8Array(data);

    const writePromise = (async () => {
      await writer.write(chunk);
      await writer.close();
    })();

    const readPromise = (async () => {
      const chunks: Uint8Array[] = [];
      let totalLength = 0;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) {
          chunks.push(value);
          totalLength += value.byteLength;
        }
      }
      const out = new Uint8Array(totalLength);
      let offset = 0;
      for (const part of chunks) {
        out.set(part, offset);
        offset += part.byteLength;
      }
      return out;
    })();

    const [, result] = await Promise.all([writePromise, readPromise]);
    return result;
  } catch {
    throw new UnsupportedFileError(CORRUPT_MSG);
  }
}

async function readZipEntryText(
  bytes: Uint8Array,
  entries: Map<string, ZipEntryMeta>,
  targetPath: string,
): Promise<string | null> {
  const normalizedTarget = normalizeZipPath(targetPath);
  let meta = entries.get(normalizedTarget);

  if (!meta) {
    const lowerTarget = normalizedTarget.toLowerCase();
    for (const [key, val] of entries) {
      if (key.toLowerCase() === lowerTarget) {
        meta = val;
        break;
      }
    }
  }

  if (!meta) return null;

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const lfh = meta.localHeaderOffset;

  if (lfh + 30 > bytes.byteLength || view.getUint32(lfh, true) !== 0x04034b50) {
    throw new UnsupportedFileError(CORRUPT_MSG);
  }

  const lfhNameLen = view.getUint16(lfh + 26, true);
  const lfhExtraLen = view.getUint16(lfh + 28, true);
  const dataStart = lfh + 30 + lfhNameLen + lfhExtraLen;
  const dataEnd = dataStart + meta.compressedSize;

  if (dataEnd > bytes.byteLength) {
    throw new UnsupportedFileError(CORRUPT_MSG);
  }

  const slice = bytes.subarray(dataStart, dataEnd);
  let rawBytes: Uint8Array;

  if (meta.compressionMethod === 0) {
    rawBytes = slice;
  } else if (meta.compressionMethod === 8) {
    rawBytes = await inflateRaw(slice);
  } else {
    throw new UnsupportedFileError(CORRUPT_MSG);
  }

  return textDecoder.decode(rawBytes);
}

// ============================================================================
// OOXML XML 파서
// ============================================================================

function decodeXmlEntities(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(
    /&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);/g,
    (match, entity: string) => {
      switch (entity) {
        case "amp":
          return "&";
        case "lt":
          return "<";
        case "gt":
          return ">";
        case "quot":
          return '"';
        case "apos":
          return "'";
        default: {
          if (entity.startsWith("#x")) {
            const cp = Number.parseInt(entity.slice(2), 16);
            return Number.isFinite(cp) ? String.fromCodePoint(cp) : match;
          }
          if (entity.startsWith("#")) {
            const cp = Number.parseInt(entity.slice(1), 10);
            return Number.isFinite(cp) ? String.fromCodePoint(cp) : match;
          }
          return match;
        }
      }
    },
  );
}

function parseXmlAttrs(attrText: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(attrText)) !== null) {
    const val = match[2] ?? match[3] ?? "";
    attrs[match[1]] = decodeXmlEntities(val);
  }
  return attrs;
}

function extractTagTextRuns(xmlFragment: string): string {
  // 일본어/한글 발음 루비(<rPh>) 제거 후 <t> 내용 결합
  const cleaned = xmlFragment.replace(
    /<(?:\w+:)?rPh\b[^>]*>[\s\S]*?<\/(?:\w+:)?rPh>/g,
    "",
  );
  const tRegex = /<(?:\w+:)?t\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?t>)/g;
  let result = "";
  let match: RegExpExecArray | null;
  while ((match = tRegex.exec(cleaned)) !== null) {
    if (match[1] !== undefined) {
      result += decodeXmlEntities(match[1]);
    }
  }
  return result;
}

function parseSharedStrings(xml: string | null): string[] {
  if (!xml) return [];
  const strings: string[] = [];
  const siRegex = /<(?:\w+:)?si\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?si>)/g;
  let match: RegExpExecArray | null;
  while ((match = siRegex.exec(xml)) !== null) {
    const inner = match[1];
    strings.push(inner ? extractTagTextRuns(inner) : "");
  }
  return strings;
}

function parseWorkbookRelationships(relsXml: string): Map<string, string> {
  const relMap = new Map<string, string>();
  const relRegex = /<(?:\w+:)?Relationship\b([^>]*?)\/?>/g;
  let match: RegExpExecArray | null;
  while ((match = relRegex.exec(relsXml)) !== null) {
    const attrs = parseXmlAttrs(match[1]);
    const id = attrs["Id"];
    const target = attrs["Target"];
    if (id && target) {
      relMap.set(id, target);
    }
  }
  return relMap;
}

function resolveWorkbookTarget(target: string): string {
  const cleaned = normalizeZipPath(target).replace(/^\.\//, "");
  if (target.startsWith("/") || cleaned.startsWith("xl/")) {
    return cleaned;
  }
  return `xl/${cleaned}`;
}

function parseWorkbookSheets(
  workbookXml: string,
  relsMap: Map<string, string>,
): Array<{ name: string; path: string }> {
  const sheets: Array<{ name: string; path: string }> = [];
  const sheetRegex = /<(?:\w+:)?sheet\b([^>]*?)\/?>/g;
  let match: RegExpExecArray | null;

  while ((match = sheetRegex.exec(workbookXml)) !== null) {
    const attrs = parseXmlAttrs(match[1]);
    const name = attrs["name"] ?? `Sheet${sheets.length + 1}`;
    const rid = attrs["r:id"] ?? attrs["id"];
    if (!rid) continue;
    const target = relsMap.get(rid);
    if (!target) continue;
    sheets.push({
      name,
      path: resolveWorkbookTarget(target),
    });
  }

  return sheets;
}

function colRefToIndex(ref: string): number {
  const match = /^([A-Za-z]+)(\d+)$/.exec(ref.trim());
  if (!match) return -1;
  const letters = match[1].toUpperCase();
  let col = 0;
  for (let i = 0; i < letters.length; i++) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  return col - 1;
}

function parseWorksheetRows(
  sheetXml: string,
  sharedStrings: string[],
): CellValue[][] {
  const sdMatch =
    /<(?:\w+:)?sheetData\b[^>]*>([\s\S]*?)<\/(?:\w+:)?sheetData>/.exec(
      sheetXml,
    );
  if (!sdMatch) return [];

  const sheetDataContent = sdMatch[1];
  const rows: CellValue[][] = [];
  const rowRegex =
    /<(?:\w+:)?row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?row>)/g;
  let rowMatch: RegExpExecArray | null;
  let nextRowIdx = 0;

  while ((rowMatch = rowRegex.exec(sheetDataContent)) !== null) {
    const rowAttrs = parseXmlAttrs(rowMatch[1]);
    const rNum = rowAttrs["r"] ? Number.parseInt(rowAttrs["r"], 10) : NaN;
    const rowIdx = Number.isFinite(rNum) && rNum >= 1 ? rNum - 1 : nextRowIdx;
    nextRowIdx = rowIdx + 1;

    while (rows.length <= rowIdx) {
      rows.push([]);
    }

    const rowBody = rowMatch[2];
    if (!rowBody) continue;

    const row = rows[rowIdx];
    const cellRegex =
      /<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g;
    let cellMatch: RegExpExecArray | null;
    let nextColIdx = 0;

    while ((cellMatch = cellRegex.exec(rowBody)) !== null) {
      const cellAttrs = parseXmlAttrs(cellMatch[1]);
      const cellRef = cellAttrs["r"];
      const parsedCol = cellRef ? colRefToIndex(cellRef) : -1;
      const colIdx = parsedCol >= 0 ? parsedCol : nextColIdx;
      nextColIdx = colIdx + 1;

      const cellBody = cellMatch[2];
      if (!cellBody) continue; // 빈 서식 셀(<c r="A1" s="3"/>) 무시

      const cellType = cellAttrs["t"] ?? "n";
      let value: CellValue = undefined;
      let hasValue = false;

      if (cellType === "inlineStr") {
        const isMatch = /<(?:\w+:)?is\b[^>]*>([\s\S]*?)<\/(?:\w+:)?is>/.exec(
          cellBody,
        );
        if (isMatch) {
          value = extractTagTextRuns(isMatch[1]);
          hasValue = true;
        }
      } else {
        const vMatch = /<(?:\w+:)?v\b[^>]*>([\s\S]*?)<\/(?:\w+:)?v>/.exec(
          cellBody,
        );
        if (vMatch) {
          const rawV = vMatch[1];
          hasValue = true;
          if (cellType === "s") {
            const idx = Number.parseInt(rawV.trim(), 10);
            value = Number.isFinite(idx) ? (sharedStrings[idx] ?? "") : "";
          } else if (cellType === "b") {
            const bStr = rawV.trim().toLowerCase();
            value = bStr === "1" || bStr === "true";
          } else if (cellType === "str") {
            value = decodeXmlEntities(rawV);
          } else if (cellType === "e") {
            value = "";
          } else {
            const num = Number(rawV.trim());
            value = rawV.trim() !== "" && Number.isFinite(num) ? num : rawV;
          }
        }
      }

      if (hasValue) {
        row[colIdx] = value;
      }
    }
  }

  return rows;
}

async function readXlsxSheets(
  bytes: Uint8Array,
  firstSheetOnly: boolean,
): Promise<SheetData[]> {
  const entries = parseZipDirectory(bytes);
  const workbookXml = await readZipEntryText(bytes, entries, "xl/workbook.xml");
  const relsXml = await readZipEntryText(
    bytes,
    entries,
    "xl/_rels/workbook.xml.rels",
  );

  if (!workbookXml || !relsXml) {
    throw new UnsupportedFileError(CORRUPT_MSG);
  }

  const relsMap = parseWorkbookRelationships(relsXml);
  const sheetDefs = parseWorkbookSheets(workbookXml, relsMap);

  if (sheetDefs.length === 0) {
    return [];
  }

  const sharedStringsXml = await readZipEntryText(
    bytes,
    entries,
    "xl/sharedStrings.xml",
  );
  const sharedStrings = parseSharedStrings(sharedStringsXml);

  const targets = firstSheetOnly ? sheetDefs.slice(0, 1) : sheetDefs;
  const result: SheetData[] = [];

  for (const def of targets) {
    const sheetXml = await readZipEntryText(bytes, entries, def.path);
    if (!sheetXml) {
      throw new UnsupportedFileError(CORRUPT_MSG);
    }
    result.push({
      name: def.name,
      rows: parseWorksheetRows(sheetXml, sharedStrings),
    });
  }

  return result;
}

// ============================================================================
// RFC-4180 CSV 파서
// ============================================================================

function parseCsvRows(bytes: Uint8Array): CellValue[][] {
  let text = textDecoder.decode(bytes);
  if (text.charCodeAt(0) === 0xfeff) {
    text = text.slice(1);
  }

  if (!text.trim()) return [];

  const rows: string[][] = [];
  let currentRow: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < text.length && text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      currentRow.push(field);
      field = "";
    } else if (ch === "\r") {
      if (i + 1 < text.length && text[i + 1] === "\n") {
        i++;
      }
      currentRow.push(field);
      rows.push(currentRow);
      currentRow = [];
      field = "";
    } else if (ch === "\n") {
      currentRow.push(field);
      rows.push(currentRow);
      currentRow = [];
      field = "";
    } else {
      field += ch;
    }
  }

  if (inQuotes || field.length > 0 || currentRow.length > 0) {
    currentRow.push(field);
    rows.push(currentRow);
  }

  // 마지막 빈 줄 제거
  while (
    rows.length > 0 &&
    rows[rows.length - 1].length === 1 &&
    rows[rows.length - 1][0] === ""
  ) {
    rows.pop();
  }

  return rows;
}

async function readSheets(
  source: Uint8Array | ArrayBuffer,
  filename?: string,
  firstSheetOnly = false,
): Promise<SheetData[]> {
  const bytes = toUint8Array(source);
  const format = detectFormat(bytes, filename);

  if (format === "xlsx") {
    return readXlsxSheets(bytes, firstSheetOnly);
  }

  const csvRows = parseCsvRows(bytes);
  if (csvRows.length === 0) return [];
  return [{ name: "Sheet1", rows: csvRows }];
}

// ============================================================================
// 공개 파싱 API
// ============================================================================

function normalizeHeader(cell: CellValue): string {
  if (cell === null || cell === undefined) return "";
  return String(cell).trim().toLowerCase().replace(/\s+/g, "");
}

function findColumnIndex(headers: CellValue[], aliases: Set<string>): number {
  for (let i = 0; i < headers.length; i++) {
    const key = normalizeHeader(headers[i]);
    if (key && aliases.has(key)) {
      return i;
    }
  }
  return -1;
}

function isTruthyAttendance(value: CellValue): boolean {
  if (value === true || value === 1) return true;
  if (value === false || value === 0 || value === null || value === undefined) {
    return false;
  }
  if (typeof value === "number") {
    return value === 1;
  }
  const normalized = String(value).trim().toLowerCase();
  return TRUTHY_ATTENDANCE_VALUES.has(normalized);
}

function roundRate(present: number, possible: number): number {
  if (possible <= 0) return 0;
  const rounded = Math.round((present / possible) * 10000) / 10000;
  return Math.min(1, Math.max(0, rounded));
}

export async function parseMembers(
  source: Uint8Array | ArrayBuffer,
  filename?: string,
  opts?: { refYear?: number },
): Promise<ParsedMemberRecord[]> {
  const sheets = await readSheets(source, filename, true);
  if (sheets.length === 0 || sheets[0].rows.length === 0) {
    throw new EmptyFileError("인적사항 파일이 비어 있습니다.");
  }

  const rows = sheets[0].rows;
  const headerRow = rows[0] ?? [];

  const nameCol = findColumnIndex(headerRow, NAME_ALIASES);
  const genderCol = findColumnIndex(headerRow, GENDER_ALIASES);
  const ageCol = findColumnIndex(headerRow, AGE_ALIASES);
  const prevGroupCol = findColumnIndex(headerRow, PREV_GROUP_ALIASES);

  const missing: string[] = [];
  if (nameCol < 0) missing.push("이름");
  if (genderCol < 0) missing.push("성별");
  if (ageCol < 0) missing.push("나이_또는_출생연도");

  if (missing.length > 0) {
    throw new MissingColumnError(
      `필수 컬럼이 누락되었습니다: ${missing.join(", ")}`,
    );
  }

  const refYear = opts?.refYear;
  const seenNames = new Set<string>();
  const records: ParsedMemberRecord[] = [];

  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    if (!row) continue;

    const name = normalizeName(row[nameCol]);
    if (!name || seenNames.has(name)) continue;
    seenNames.add(name);

    const gender = mapGender(row[genderCol]);
    const { age, birth_year } = splitAgeBirth(row[ageCol], refYear);

    let prev_group: string | null = null;
    if (prevGroupCol >= 0) {
      const rawPrev = row[prevGroupCol];
      const trimmedPrev =
        rawPrev === null || rawPrev === undefined ? "" : String(rawPrev).trim();
      prev_group = trimmedPrev === "" ? null : trimmedPrev;
    }

    records.push({
      name,
      gender,
      birth_year,
      age,
      grade: null,
      attendance_rate: null,
      sunday_rate: null,
      prev_group,
    });
  }

  if (records.length === 0) {
    throw new EmptyFileError("유효한 인원 데이터가 없습니다.");
  }

  return records;
}

function isSummaryLabel(text: string): boolean {
  return /%|합계|평균|참석률|출석률|비율|요약|총계/.test(text);
}

function isFractionalRateValue(value: CellValue): boolean {
  if (typeof value === "number") {
    return Number.isFinite(value) && value > 0 && value < 1;
  }
  if (typeof value === "string") {
    return /%$/.test(value.trim());
  }
  return false;
}

function cleanMeetingLabel(value: CellValue): string {
  if (value === null || value === undefined) return "";
  return String(value).replace(/[\r\n]+/g, "").trim();
}

function computeLastDateBlockCol(row0: CellValue[], maxCols: number): number | null {
  const dateCols: number[] = [];
  for (let c = 2; c < maxCols; c++) {
    const raw = row0[c] === null || row0[c] === undefined ? "" : String(row0[c]).trim();
    if (!raw || isSummaryLabel(raw)) continue;
    dateCols.push(c);
  }
  if (dateCols.length < 2) return null;

  const gapCounts = new Map<number, number>();
  for (let i = 1; i < dateCols.length; i++) {
    const gap = dateCols[i] - dateCols[i - 1];
    if (gap > 0) {
      gapCounts.set(gap, (gapCounts.get(gap) ?? 0) + 1);
    }
  }
  if (gapCounts.size === 0) return null;

  let blockWidth = 1;
  let bestCount = -1;
  for (const [gap, cnt] of gapCounts.entries()) {
    if (cnt > bestCount || (cnt === bestCount && gap > blockWidth)) {
      bestCount = cnt;
      blockWidth = gap;
    }
  }

  return dateCols[dateCols.length - 1] + blockWidth - 1;
}

function computeAttendanceByMeeting(
  sheets: SheetData[],
): Map<string, Map<string, { attended: number; held: number }>> {
  const nonSummarySheets = sheets.filter((s) => !s.name.includes("요약"));
  const targetSheets = nonSummarySheets.length > 0 ? nonSummarySheets : sheets;
  const byMember = new Map<string, Map<string, { attended: number; held: number }>>();

  for (const sheet of targetSheets) {
    const rows = sheet.rows;
    if (rows.length < 3) continue;

    const row0 = rows[0] ?? [];
    const row1 = rows[1] ?? [];
    const maxCols = Math.max(row0.length, row1.length);
    if (maxCols <= 2) continue;

    const memberRows: Array<{ name: string; row: CellValue[] }> = [];
    for (let r = 2; r < rows.length; r++) {
      const row = rows[r];
      if (!row) continue;
      const name = normalizeName(row[1]);
      if (!name) continue;
      memberRows.push({ name, row });
    }
    if (memberRows.length === 0) continue;

    const lastDateBlockCol = computeLastDateBlockCol(row0, maxCols);

    for (let c = 2; c < maxCols; c++) {
      const label = cleanMeetingLabel(row1[c]);
      if (!label) continue;
      const topHeader = row0[c] === null || row0[c] === undefined ? "" : String(row0[c]).trim();
      if (isSummaryLabel(label) || isSummaryLabel(topHeader)) continue;
      // 1행 날짜 블록 범위를 벗어난 무헤더 요약 열 제외
      if (lastDateBlockCol !== null && c > lastDateBlockCol && !topHeader) continue;

      let trues = 0;
      let hasFractionalRate = false;
      for (const { row } of memberRows) {
        if (isFractionalRateValue(row[c])) {
          hasFractionalRate = true;
          break;
        }
        if (isTruthyAttendance(row[c])) {
          trues += 1;
        }
      }
      // 소수(0~1 사이 비율)나 '%' 문자열이 섞인 요약 열 제외
      if (hasFractionalRate) continue;
      // 실제 진행되지 않은 회차(전원 미출석)는 분모에서 제외
      if (trues === 0) continue;

      for (const { name, row } of memberRows) {
        let meetingMap = byMember.get(name);
        if (!meetingMap) {
          meetingMap = new Map();
          byMember.set(name, meetingMap);
        }
        let stat = meetingMap.get(label);
        if (!stat) {
          stat = { attended: 0, held: 0 };
          meetingMap.set(label, stat);
        }
        stat.held += 1;
        if (isTruthyAttendance(row[c])) {
          stat.attended += 1;
        }
      }
    }
  }

  return byMember;
}

export async function parseAttendance(
  source: Uint8Array | ArrayBuffer,
  filename?: string,
  opts?: { meetingLabel?: string | null },
): Promise<Map<string, { present: number; possible: number }>> {
  const sheets = await readSheets(source, filename, false);
  if (sheets.length === 0 || sheets.every((s) => s.rows.length === 0)) {
    throw new EmptyFileError("출석부 파일이 비어 있습니다.");
  }

  const targetMeeting =
    opts?.meetingLabel !== undefined && opts.meetingLabel !== null
      ? cleanMeetingLabel(opts.meetingLabel)
      : null;

  const byMember = computeAttendanceByMeeting(sheets);
  const statsMap = new Map<string, { present: number; possible: number }>();

  for (const [name, meetingMap] of byMember.entries()) {
    let present = 0;
    let possible = 0;
    for (const [label, stat] of meetingMap.entries()) {
      if (targetMeeting !== null && label !== targetMeeting) continue;
      present += stat.attended;
      possible += stat.held;
    }
    statsMap.set(name, { present, possible });
  }

  return statsMap;
}

export async function parseAndMerge(
  membersSource: Uint8Array | ArrayBuffer,
  attendanceSource: Uint8Array | ArrayBuffer,
  opts?: {
    membersFilename?: string;
    attendanceFilename?: string;
    refYear?: number;
  },
): Promise<ParsedMemberRecord[]> {
  const [members, attendanceSheets] = await Promise.all([
    parseMembers(membersSource, opts?.membersFilename, {
      refYear: opts?.refYear,
    }),
    readSheets(attendanceSource, opts?.attendanceFilename, false),
  ]);

  if (attendanceSheets.length === 0 || attendanceSheets.every((s) => s.rows.length === 0)) {
    throw new EmptyFileError("출석부 파일이 비어 있습니다.");
  }

  const byMember = computeAttendanceByMeeting(attendanceSheets);

  return members.map((member) => {
    const meetingMap = byMember.get(member.name);
    if (!meetingMap) {
      return {
        ...member,
        attendance_rate: 0,
        sunday_rate: 0,
      };
    }

    const validRates: number[] = [];
    let sunAtt = 0;
    let sunHeld = 0;

    for (const [label, stat] of meetingMap.entries()) {
      if (stat.held <= 0) continue;
      validRates.push(stat.attended / stat.held);
      if (label.replace(/\s+/g, "").includes(SUNDAY_WORSHIP)) {
        sunAtt += stat.attended;
        sunHeld += stat.held;
      }
    }

    const overallRate =
      validRates.length > 0
        ? roundRate(
            validRates.reduce((acc, r) => acc + r, 0),
            validRates.length,
          )
        : 0;
    const sundayRate = sunHeld > 0 ? roundRate(sunAtt, sunHeld) : 0;

    return {
      ...member,
      attendance_rate: overallRate,
      sunday_rate: sundayRate,
    };
  });
}

export async function parseDemographicsSheet(
  source: Uint8Array | ArrayBuffer,
  filename?: string,
): Promise<
  Array<{ name: string; gender: Gender; age_or_birth_year: string | null }>
> {
  const sheets = await readSheets(source, filename, true);
  if (sheets.length === 0 || sheets[0].rows.length === 0) {
    throw new EmptyFileError("파일이 비어 있습니다.");
  }

  const rows = sheets[0].rows;
  const headerRow = rows[0] ?? [];

  const nameCol = findColumnIndex(headerRow, NAME_ALIASES);
  const genderCol = findColumnIndex(headerRow, GENDER_ALIASES);
  const ageCol = findColumnIndex(headerRow, AGE_ALIASES);

  if (nameCol < 0) {
    throw new MissingColumnError("필수 컬럼이 누락되었습니다: 이름");
  }
  if (genderCol < 0 && ageCol < 0) {
    throw new MissingColumnError(
      "성별 또는 나이(출생연도) 컬럼이 필요합니다.",
    );
  }

  const seenNames = new Set<string>();
  const items: Array<{
    name: string;
    gender: Gender;
    age_or_birth_year: string | null;
  }> = [];

  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    if (!row) continue;

    const name = normalizeName(row[nameCol]);
    if (!name || seenNames.has(name)) continue;
    seenNames.add(name);

    const gender = genderCol >= 0 ? mapGender(row[genderCol]) : null;
    let age_or_birth_year: string | null = null;
    if (ageCol >= 0) {
      const rawAge = row[ageCol];
      if (rawAge !== null && rawAge !== undefined) {
        const s = String(rawAge).trim();
        age_or_birth_year = s === "" ? null : s;
      }
    }

    items.push({ name, gender, age_or_birth_year });
  }

  if (items.length === 0) {
    throw new EmptyFileError("유효한 인원 데이터가 없습니다.");
  }

  return items;
}
