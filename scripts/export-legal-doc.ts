import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { parseArgs } from "node:util"
import { crc32, deflateRawSync } from "node:zlib"
import * as v from "valibot"
import { SiteConfigSchema, UniversityCatalogSchema } from "../src/shared/schema"
import { check, Failure } from "./lib/state"

interface SignatureRow {
  status: "enrolled" | "alumni"
  name: string
  studentId: string
  department: string
  emailDomain: string
  signedAt: string
}

interface TableCell {
  text: string
  align: "LEFT" | "CENTER" | "RIGHT"
  bold?: boolean
  fill?: "body" | "header" | "total" | "label"
  colSpan?: number
  charPr?: number
}

interface DocOptions {
  csvPath: string
  outDir: string
  stem: string
  configPath: string
  school: string | undefined
  representative: string | undefined
  contact: string | undefined
  recipient: string | undefined
  dateText: string | undefined
  font: string
  fontPath: string
  rhwpBin: string
  previewPng: boolean
  json: boolean
}

const NS_HEAD = 'xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hp10="http://www.hancom.co.kr/hwpml/2016/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hhs="http://www.hancom.co.kr/hwpml/2011/history" xmlns:hm="http://www.hancom.co.kr/hwpml/2011/master-page" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf/" xmlns:epub="http://www.idpf.org/2007/ops" xmlns:ooxmlchart="http://www.hancom.co.kr/hwpml/2016/ooxmlchart" xmlns:hwpunitchar="http://www.hancom.co.kr/hwpml/2016/HwpUnitChar" xmlns:hpf="http://www.hancom.co.kr/schema/2011/hpf" xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0"'

const xmlEscape = (value: string) =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&apos;")

function parseCsv(text: string): string[][] {
  const input = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  const rows: string[][] = []
  let row: string[] = []
  let field = ""
  let quoted = false
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!
    if (quoted) {
      if (ch === '"' && input[i + 1] === '"') { field += '"'; i++ }
      else if (ch === '"') quoted = false
      else field += ch
    } else if (ch === '"') {
      quoted = true
    } else if (ch === ",") {
      row.push(field); field = ""
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && input[i + 1] === "\n") i++
      row.push(field); field = ""
      if (row.some(cell => cell !== "")) rows.push(row)
      row = []
    } else {
      field += ch
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field)
    if (row.some(cell => cell !== "")) rows.push(row)
  }
  return rows
}

function unescapeFormula(value: string) {
  return /^'[=+@|%\t\r\n-]/.test(value) ? value.slice(1) : value
}

function loadSignatures(csvPath: string): SignatureRow[] {
  check(existsSync(csvPath), "Missing CSV file: " + csvPath)
  const raw = parseCsv(readFileSync(csvPath, "utf8"))
  check(raw.length >= 1, "Empty CSV file")
  const header = raw[0]!.map(h => h.trim())
  const expected = ["status", "name", "student_id", "department", "email_domain", "signed_at"]
  check(expected.every((col, idx) => header[idx] === col), "Unexpected CSV header; expected " + expected.join(","))
  const rows: SignatureRow[] = []
  for (let i = 1; i < raw.length; i++) {
    const cols = raw[i]!
    check(cols.length >= 6, "Malformed CSV row at line " + (i + 1))
    const status = unescapeFormula(cols[0]!.trim())
    check(status === "enrolled" || status === "alumni", "Invalid status at line " + (i + 1))
    rows.push({
      status,
      name: unescapeFormula(cols[1]!.trim()),
      studentId: unescapeFormula(cols[2]!.trim()),
      department: unescapeFormula(cols[3]!.trim()),
      emailDomain: unescapeFormula(cols[4]!.trim()),
      signedAt: unescapeFormula(cols[5]!.trim()),
    })
  }
  return rows.sort((a, b) => a.signedAt.localeCompare(b.signedAt))
}

function formatKstStamp(iso: string) {
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) return iso.slice(0, 16)
  const kst = new Date(ts + 9 * 3600000)
  const y = kst.getUTCFullYear()
  const m = String(kst.getUTCMonth() + 1).padStart(2, "0")
  const d = String(kst.getUTCDate()).padStart(2, "0")
  const hh = String(kst.getUTCHours()).padStart(2, "0")
  const mm = String(kst.getUTCMinutes()).padStart(2, "0")
  return `${y}-${m}-${d} ${hh}:${mm}`
}

function formatKoreanDate(isoDate?: string) {
  const ts = isoDate ? Date.parse(isoDate + "T00:00:00+09:00") : Date.now()
  const kst = new Date((Number.isFinite(ts) ? ts : Date.now()) + 9 * 3600000)
  return `${kst.getUTCFullYear()}년  ${kst.getUTCMonth() + 1}월  ${kst.getUTCDate()}일`
}

function formatKoreanDateTime(ts: number) {
  const kst = new Date(ts + 9 * 3600000)
  const y = kst.getUTCFullYear()
  const m = kst.getUTCMonth() + 1
  const d = kst.getUTCDate()
  const hh = String(kst.getUTCHours()).padStart(2, "0")
  const mm = String(kst.getUTCMinutes()).padStart(2, "0")
  return `${y}년 ${m}월 ${d}일 ${hh}:${mm} KST`
}

function buildZip(entries: { name: string; data: Buffer; store?: boolean }[]) {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8")
    const method = entry.store ? 0 : 8
    const payload = entry.store ? entry.data : deflateRawSync(entry.data)
    const sum = crc32(entry.data) >>> 0
    const local = Buffer.alloc(30 + nameBuf.length)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(0, 10)
    local.writeUInt16LE(0x0021, 12)
    local.writeUInt32LE(sum, 14)
    local.writeUInt32LE(payload.length, 18)
    local.writeUInt32LE(entry.data.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    local.writeUInt16LE(0, 28)
    nameBuf.copy(local, 30)
    locals.push(local, payload)

    const central = Buffer.alloc(46 + nameBuf.length)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt16LE(0, 12)
    central.writeUInt16LE(0x0021, 14)
    central.writeUInt32LE(sum, 16)
    central.writeUInt32LE(payload.length, 20)
    central.writeUInt32LE(entry.data.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(offset, 42)
    nameBuf.copy(central, 46)
    centrals.push(central)
    offset += local.length + payload.length
  }
  const cdSize = centrals.reduce((acc, buf) => acc + buf.length, 0)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(cdSize, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)
  return Buffer.concat([...locals, ...centrals, eocd])
}

function borderFillXml(id: number, sides: [string, string, string, string], widths: [string, string, string, string], faceColor?: string) {
  const fill = faceColor
    ? `<hc:fillBrush><hc:winBrush faceColor="${faceColor}" hatchColor="#999999" alpha="0"/></hc:fillBrush>`
    : ""
  return [
    `<hh:borderFill id="${id}" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0">`,
    `<hh:slash type="NONE" Crooked="0" isCounter="0"/>`,
    `<hh:backSlash type="NONE" Crooked="0" isCounter="0"/>`,
    `<hh:leftBorder type="${sides[0]}" width="${widths[0]}" color="#000000"/>`,
    `<hh:rightBorder type="${sides[1]}" width="${widths[1]}" color="#000000"/>`,
    `<hh:topBorder type="${sides[2]}" width="${widths[2]}" color="#000000"/>`,
    `<hh:bottomBorder type="${sides[3]}" width="${widths[3]}" color="#000000"/>`,
    fill,
    `</hh:borderFill>`,
  ].join("")
}

function charPrXml(id: number, height: number, bold: boolean, color = "#000000", spacing = 0) {
  return [
    `<hh:charPr id="${id}" height="${height}" textColor="${color}" shadeColor="#FFFFFFFF" useFontSpace="0" useKerning="0" symMark="NONE" borderFillIDRef="1">`,
    `<hh:fontRef hangul="0" latin="0" hanja="0" japanese="0" other="0" symbol="0" user="0"/>`,
    `<hh:ratio hangul="100" latin="100" hanja="100" japanese="100" other="100" symbol="100" user="100"/>`,
    `<hh:spacing hangul="${spacing}" latin="${spacing}" hanja="${spacing}" japanese="${spacing}" other="${spacing}" symbol="${spacing}" user="${spacing}"/>`,
    `<hh:relSz hangul="100" latin="100" hanja="100" japanese="100" other="100" symbol="100" user="100"/>`,
    `<hh:offset hangul="0" latin="0" hanja="0" japanese="0" other="0" symbol="0" user="0"/>`,
    bold ? `<hh:bold/>` : "",
    `<hh:underline type="NONE" shape="SOLID" color="#000000"/>`,
    `<hh:strikeout shape="NONE" color="#000000"/>`,
    `<hh:outline type="NONE"/>`,
    `<hh:shadow type="NONE" color="#000000" offsetX="0" offsetY="0"/>`,
    `</hh:charPr>`,
  ].join("")
}

function paraPrXml(
  id: number,
  align: "JUSTIFY" | "LEFT" | "CENTER" | "RIGHT",
  prev: number,
  next: number,
  lineSpacing = 160,
  left = 0,
  borderFillId = 1,
  offsetBottom = 0,
) {
  const margin = (p: number, n: number) =>
    `<hh:margin><hc:intent value="0" unit="HWPUNIT"/><hc:left value="${left}" unit="HWPUNIT"/><hc:right value="0" unit="HWPUNIT"/><hc:prev value="${p}" unit="HWPUNIT"/><hc:next value="${n}" unit="HWPUNIT"/></hh:margin>` +
    `<hh:lineSpacing type="PERCENT" value="${lineSpacing}" unit="HWPUNIT"/>`
  return [
    `<hh:paraPr id="${id}" tabPrIDRef="0" condense="0" fontLineHeight="0" snapToGrid="1" suppressLineNumbers="0" checked="0">`,
    `<hh:align horizontal="${align}" vertical="BASELINE"/>`,
    `<hh:heading type="NONE" idRef="0" level="0"/>`,
    `<hh:breakSetting breakLatinWord="KEEP_WORD" breakNonLatinWord="KEEP_WORD" widowOrphan="0" keepWithNext="0" keepLines="0" pageBreakBefore="0" lineWrap="BREAK"/>`,
    `<hh:autoSpacing eAsianEng="0" eAsianNum="0"/>`,
    `<hp:switch>`,
    `<hp:case hp:required-namespace="http://www.hancom.co.kr/hwpml/2016/HwpUnitChar">${margin(Math.round(prev / 2), Math.round(next / 2))}</hp:case>`,
    `<hp:default>${margin(prev, next)}</hp:default>`,
    `</hp:switch>`,
    `<hh:border borderFillIDRef="${borderFillId}" offsetLeft="0" offsetRight="0" offsetTop="0" offsetBottom="${offsetBottom}" connect="0" ignoreMargin="0"/>`,
    `</hh:paraPr>`,
  ].join("")
}

function buildHeaderXml(font: string) {
  const escapedFont = xmlEscape(font)
  const langs = ["HANGUL", "LATIN", "HANJA", "JAPANESE", "OTHER", "SYMBOL", "USER"]
  const fontfaces = langs.map(lang =>
    `<hh:fontface lang="${lang}" fontCnt="1"><hh:font id="0" face="${escapedFont}" type="TTF" isEmbedded="0"/></hh:fontface>`).join("")
  const borderFills = [
    borderFillXml(1, ["NONE", "NONE", "NONE", "NONE"], ["0.1 mm", "0.1 mm", "0.1 mm", "0.1 mm"]),
    borderFillXml(2, ["SOLID", "SOLID", "SOLID", "SOLID"], ["0.12 mm", "0.12 mm", "0.12 mm", "0.12 mm"]),
    borderFillXml(3, ["SOLID", "SOLID", "SOLID", "SOLID"], ["0.12 mm", "0.12 mm", "0.4 mm", "0.4 mm"], "#EFEFEF"),
    borderFillXml(4, ["SOLID", "SOLID", "SOLID", "SOLID"], ["0.12 mm", "0.12 mm", "0.4 mm", "0.4 mm"], "#F6F6F6"),
    borderFillXml(5, ["NONE", "NONE", "NONE", "SOLID"], ["0.1 mm", "0.1 mm", "0.1 mm", "0.5 mm"]),
    borderFillXml(6, ["SOLID", "SOLID", "SOLID", "SOLID"], ["0.12 mm", "0.12 mm", "0.12 mm", "0.12 mm"], "#F2F2F2"),
  ].join("")
  const charPrs = [
    charPrXml(0, 1050, false),
    charPrXml(1, 2000, true, "#000000", 8),
    charPrXml(2, 1150, true),
    charPrXml(3, 950, true),
    charPrXml(4, 920, false),
    charPrXml(5, 1150, true),
    charPrXml(6, 850, false, "#444444"),
    charPrXml(7, 980, false),
    charPrXml(8, 1350, true),
    charPrXml(9, 450, false),
  ].join("")
  const paraPrs = [
    paraPrXml(0, "JUSTIFY", 0, 320, 185),
    paraPrXml(1, "CENTER", 0, 1100, 160),
    paraPrXml(2, "LEFT", 720, 360, 175),
    paraPrXml(3, "JUSTIFY", 0, 320, 185, 560),
    paraPrXml(4, "CENTER", 1100, 520, 170),
    paraPrXml(5, "RIGHT", 0, 760, 170),
    paraPrXml(6, "LEFT", 640, 0, 170),
    paraPrXml(7, "CENTER", 0, 0, 150),
    paraPrXml(8, "LEFT", 0, 0, 150),
    paraPrXml(9, "RIGHT", 0, 0, 150),
    paraPrXml(10, "RIGHT", 0, 300, 160),
    paraPrXml(11, "LEFT", 0, 200, 160),
    paraPrXml(12, "LEFT", 0, 0, 100),
    paraPrXml(13, "LEFT", 0, 0, 100),
  ].join("")
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>',
    `<hh:head ${NS_HEAD} version="1.2" secCnt="1">`,
    '<hh:beginNum page="1" footnote="1" endnote="1" pic="1" tbl="1" equation="1"/>',
    "<hh:refList>",
    `<hh:fontfaces itemCnt="${langs.length}">${fontfaces}</hh:fontfaces>`,
    `<hh:borderFills itemCnt="6">${borderFills}</hh:borderFills>`,
    `<hh:charProperties itemCnt="10">${charPrs}</hh:charProperties>`,
    '<hh:tabProperties itemCnt="1"><hh:tabPr id="0" autoTabLeft="0" autoTabRight="0"/></hh:tabProperties>',
    `<hh:paraProperties itemCnt="14">${paraPrs}</hh:paraProperties>`,
    '<hh:styles itemCnt="1"><hh:style id="0" type="PARA" name="바탕글" engName="Normal" paraPrIDRef="0" charPrIDRef="0" nextStyleIDRef="0" langID="1042" lockForm="0"/></hh:styles>',
    "</hh:refList>",
    '<hh:compatibleDocument targetProgram="HWP201X"><hh:layoutCompatibility/></hh:compatibleDocument>',
    '<hh:docOption><hh:linkinfo path="" pageInherit="0" footnoteInherit="0"/></hh:docOption>',
    '<hh:trackchageConfig flags="56"/>',
    "</hh:head>",
  ].join("")
}

function buildSectionXml(params: {
  schoolName: string
  recipient: string
  agendaTitle: string
  agendaSummary: string
  agendaItems: string[]
  organizerName: string
  representative: string
  contact: string
  dateText: string
  generatedAt: string
  enrolled: SignatureRow[]
  alumni: SignatureRow[]
}) {
  let pid = 0
  let tid = 1
  const nextPid = () => pid++

  const para = (text: string, paraPr: number, charPr: number, pageBreak = false) =>
    `<hp:p id="${nextPid()}" paraPrIDRef="${paraPr}" styleIDRef="0" pageBreak="${pageBreak ? 1 : 0}" columnBreak="0" merged="0">` +
    `<hp:run charPrIDRef="${charPr}"><hp:t>${xmlEscape(text)}</hp:t></hp:run></hp:p>`

  const alignToParaPr = (align: "LEFT" | "CENTER" | "RIGHT") =>
    align === "CENTER" ? 7 : align === "RIGHT" ? 9 : 8
  const fillToBorder = (fill?: TableCell["fill"]) =>
    fill === "header" ? 3 : fill === "total" ? 4 : fill === "label" ? 6 : 2

  const table = (widths: number[], rows: TableCell[][], repeatHeader: boolean, rowHeight: number, cellMarginH: number, cellMarginV: number) => {
    const totalW = widths.reduce((a, b) => a + b, 0)
    const totalH = rows.length * rowHeight
    const trs = rows.map((cells, rIdx) => {
      let colCursor = 0
      const tcs = cells.map(cell => {
        const span = cell.colSpan ?? 1
        let w = 0
        for (let k = 0; k < span; k++) w += widths[colCursor + k]!
        const addr = colCursor
        colCursor += span
        const isHeaderRow = repeatHeader && rIdx === 0
        const charPr = cell.charPr ?? (cell.bold ? 3 : 7)
        const bId = fillToBorder(cell.fill)
        return [
          `<hp:tc name="" header="${isHeaderRow ? 1 : 0}" hasMargin="1" protect="0" editable="0" dirty="0" borderFillIDRef="${bId}">`,
          `<hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="CENTER" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">`,
          `<hp:p id="${nextPid()}" paraPrIDRef="${alignToParaPr(cell.align)}" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">`,
          `<hp:run charPrIDRef="${charPr}"><hp:t>${xmlEscape(cell.text)}</hp:t></hp:run>`,
          `</hp:p></hp:subList>`,
          `<hp:cellAddr colAddr="${addr}" rowAddr="${rIdx}"/>`,
          `<hp:cellSpan colSpan="${span}" rowSpan="1"/>`,
          `<hp:cellSz width="${w}" height="${rowHeight}"/>`,
          `<hp:cellMargin left="${cellMarginH}" right="${cellMarginH}" top="${cellMarginV}" bottom="${cellMarginV}"/>`,
          `</hp:tc>`,
        ].join("")
      }).join("")
      return `<hp:tr>${tcs}</hp:tr>`
    }).join("")
    const tblId = tid++
    return [
      `<hp:p id="${nextPid()}" paraPrIDRef="12" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">`,
      `<hp:run charPrIDRef="0">`,
      `<hp:tbl id="${tblId}" zOrder="0" numberingType="NONE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="${repeatHeader ? 1 : 0}" rowCnt="${rows.length}" colCnt="${widths.length}" cellSpacing="0" borderFillIDRef="2" noAdjust="0">`,
      `<hp:sz width="${totalW}" widthRelTo="ABSOLUTE" height="${totalH}" heightRelTo="ABSOLUTE" protect="0"/>`,
      `<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>`,
      `<hp:outMargin left="0" right="0" top="260" bottom="480"/>`,
      `<hp:inMargin left="${cellMarginH}" right="${cellMarginH}" top="${cellMarginV}" bottom="${cellMarginV}"/>`,
      trs,
      `</hp:tbl></hp:run></hp:p>`,
    ].join("")
  }

  const headerRunning = `${params.schoolName} 학생총회 소집 요구서 및 연서명부`
  const headerCtrl = `<hp:ctrl><hp:header id="0" applyPageType="BOTH"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0"><hp:p id="0" paraPrIDRef="9" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="6"><hp:t>${xmlEscape(headerRunning)}</hp:t></hp:run></hp:p></hp:subList></hp:header></hp:ctrl>`
  const footerCtrl = `<hp:ctrl><hp:footer id="0" applyPageType="BOTH"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0"><hp:p id="0" paraPrIDRef="7" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="6"><hp:t>- </hp:t></hp:run><hp:run charPrIDRef="6"><hp:ctrl><hp:autoNum num="1" numType="PAGE"><hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar="" supscript="0"/></hp:autoNum></hp:ctrl></hp:run><hp:run charPrIDRef="6"><hp:t> -</hp:t></hp:run></hp:p></hp:subList></hp:footer></hp:ctrl>`

  const firstPara = [
    `<hp:p id="${nextPid()}" paraPrIDRef="1" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">`,
    `<hp:run charPrIDRef="1">`,
    `<hp:secPr id="" textDirection="HORIZONTAL" spaceColumns="0" tabStop="8000" tabStopVal="4000" tabStopUnit="HWPUNIT" outlineShapeIDRef="0" memoShapeIDRef="0" textVerticalWidthHead="0" masterPageCnt="0">`,
    `<hp:grid lineGrid="0" charGrid="0" wonggojiFormat="0"/>`,
    `<hp:startNum pageStartsOn="BOTH" page="0" pic="0" tbl="0" equation="0"/>`,
    `<hp:visibility hideFirstHeader="1" hideFirstFooter="0" hideFirstMasterPage="0" border="SHOW_ALL" fill="SHOW_ALL" hideFirstPageNum="0" hideFirstEmptyLine="0" showLineNumber="0"/>`,
    `<hp:lineNumberShape restartType="0" countBy="0" distance="0" startNumber="0"/>`,
    `<hp:pagePr landscape="WIDELY" width="59528" height="84188" gutterType="LEFT_ONLY">`,
    `<hp:margin header="3402" footer="3402" gutter="0" left="5669" right="5670" top="5669" bottom="4252"/>`,
    `</hp:pagePr>`,
    `<hp:footNotePr><hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar=")" supscript="0"/><hp:noteLine length="0" type="NONE" width="0.1 mm" color="#000000"/><hp:noteSpacing betweenNotes="0" belowLine="0" aboveLine="0"/><hp:numbering type="CONTINUOUS" newNum="0"/><hp:placement place="EACH_COLUMN" beneathText="0"/></hp:footNotePr>`,
    `<hp:endNotePr><hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar=")" supscript="0"/><hp:noteLine length="0" type="NONE" width="0.1 mm" color="#000000"/><hp:noteSpacing betweenNotes="0" belowLine="0" aboveLine="0"/><hp:numbering type="CONTINUOUS" newNum="0"/><hp:placement place="END_OF_DOCUMENT" beneathText="0"/></hp:endNotePr>`,
    `<hp:pageBorderFill type="BOTH" borderFillIDRef="1" textBorder="CONTENT" headerInside="0" footerInside="0" fillArea="PAPER"><hp:offset left="1417" right="1417" top="1417" bottom="1417"/></hp:pageBorderFill>`,
    `</hp:secPr>`,
    `<hp:ctrl><hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="1" sameSz="1" sameGap="0"/></hp:ctrl>`,
    headerCtrl,
    footerCtrl,
    `</hp:run>`,
    `<hp:run charPrIDRef="1"><hp:t>학 생 총 회  소 집  요 구 서</hp:t></hp:run>`,
    `</hp:p>`,
  ].join("")

  const spacer = () =>
    `<hp:p id="${nextPid()}" paraPrIDRef="13" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="9"><hp:t></hp:t></hp:run></hp:p>`

  const totalCount = params.enrolled.length + params.alumni.length
  const metaWidths = [7937, 16158, 7937, 16157]
  const metaTable = table(metaWidths, [
    [
      { text: "수    신", align: "CENTER", bold: true, fill: "label" },
      { text: `${params.recipient} 귀중`, align: "LEFT", colSpan: 3 },
    ],
    [
      { text: "제    목", align: "CENTER", bold: true, fill: "label" },
      { text: params.agendaTitle, align: "LEFT", bold: true, colSpan: 3 },
    ],
    [
      { text: "대 표 자", align: "CENTER", bold: true, fill: "label" },
      { text: params.representative, align: "LEFT" },
      { text: "연 락 처", align: "CENTER", bold: true, fill: "label" },
      { text: params.contact, align: "LEFT" },
    ],
    [
      { text: "요구주체", align: "CENTER", bold: true, fill: "label" },
      { text: params.organizerName, align: "LEFT" },
      { text: "집계기준", align: "CENTER", bold: true, fill: "label" },
      { text: params.generatedAt, align: "LEFT" },
    ],
  ], false, 2250, 567, 360)

  const summaryWidths = [12047, 12047, 24095]
  const summaryTable = table(summaryWidths, [
    [
      { text: "구  분", align: "CENTER", bold: true, fill: "header" },
      { text: "인  원", align: "CENTER", bold: true, fill: "header" },
      { text: "비  고", align: "CENTER", bold: true, fill: "header" },
    ],
    [
      { text: "재 학 생", align: "CENTER" },
      { text: `${params.enrolled.length.toLocaleString("ko-KR")}명`, align: "RIGHT" },
      { text: "별첨 1. 재학생 연서명부", align: "LEFT" },
    ],
    [
      { text: "졸 업 생", align: "CENTER" },
      { text: `${params.alumni.length.toLocaleString("ko-KR")}명`, align: "RIGHT" },
      { text: params.alumni.length ? "별첨 2. 졸업생 연서명부" : "해당 없음", align: "LEFT" },
    ],
    [
      { text: "합    계", align: "CENTER", bold: true, fill: "total" },
      { text: `${totalCount.toLocaleString("ko-KR")}명`, align: "RIGHT", bold: true, fill: "total" },
      { text: "대학 공식 이메일 OTP 단독 인증", align: "LEFT", fill: "total" },
    ],
  ], false, 2100, 567, 340)

  const agendaParas = params.agendaItems.length
    ? params.agendaItems.map((item, idx) => para(`제${idx + 1}호 안건.  ${item}`, 3, 0))
    : [para(`제1호 안건.  ${params.agendaSummary || params.agendaTitle}`, 3, 0)]

  const attachments = [
    `별첨 1. 재학생 연서명부 (${params.enrolled.length.toLocaleString("ko-KR")}명) 1부.`,
    ...(params.alumni.length ? [`별첨 2. 졸업생 연서명부 (${params.alumni.length.toLocaleString("ko-KR")}명) 1부.`] : []),
  ]

  const rosterWidths = [3685, 6520, 7654, 13323, 8504, 8503]
  const rosterSection = (title: string, rows: SignatureRow[]) => {
    const headerRow: TableCell[] = [
      { text: "연번", align: "CENTER", bold: true, fill: "header", charPr: 3 },
      { text: "성명", align: "CENTER", bold: true, fill: "header", charPr: 3 },
      { text: "학번", align: "CENTER", bold: true, fill: "header", charPr: 3 },
      { text: "학과(부)", align: "CENTER", bold: true, fill: "header", charPr: 3 },
      { text: "인증 도메인", align: "CENTER", bold: true, fill: "header", charPr: 3 },
      { text: "서명일시 (KST)", align: "CENTER", bold: true, fill: "header", charPr: 3 },
    ]
    const bodyRows: TableCell[][] = rows.map((row, index) => [
      { text: String(index + 1), align: "CENTER", charPr: 4 },
      { text: row.name, align: "CENTER", charPr: 4 },
      { text: row.studentId, align: "CENTER", charPr: 4 },
      { text: row.department, align: "LEFT", charPr: 4 },
      { text: row.emailDomain, align: "CENTER", charPr: 4 },
      { text: formatKstStamp(row.signedAt), align: "CENTER", charPr: 4 },
    ])
    return [
      para(title, 11, 2, true),
      para(`총 ${rows.length.toLocaleString("ko-KR")}명 · 기준시각 ${params.generatedAt}`, 10, 6),
      table(rosterWidths, [headerRow, ...bodyRows], true, 1880, 380, 240),
    ].join("")
  }

  const parts = [
    firstPara,
    spacer(),
    metaTable,
    spacer(),
    para("1. 상정 안건", 2, 2),
    ...agendaParas,
    para("2. 연서명 현황", 2, 2),
    summaryTable,
    spacer(),
    para("3. 소집 요구", 2, 2),
    para(`가. ${params.schoolName} 학생회칙에 따라 위 상정 안건의 심의·의결을 위한 학생총회 소집을 별첨 연서명부와 함께 요구합니다.`, 3, 0),
    para("나. 별첨 연서명부는 대학 공식 이메일 일회용 인증번호(OTP) 단독 인증 및 중복 검증을 거쳐 작성되었으며, 소집 요건 확인 외의 목적에 사용할 수 없습니다.", 3, 0),
    para("4. 별첨", 2, 2),
    ...attachments.map(line => para(line, 3, 0)),
    spacer(),
    para(params.dateText, 4, 0),
    para(`소집 요구 대표자    ${params.representative}    (서명 또는 인)`, 5, 5),
    para(`${params.recipient}  귀중`, 6, 8),
    ...(params.enrolled.length ? [rosterSection("별첨 1. 재학생 연서명부", params.enrolled)] : []),
    ...(params.alumni.length ? [rosterSection("별첨 2. 졸업생 연서명부", params.alumni)] : []),
  ]

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes" ?><hs:sec ${NS_HEAD}>${parts.join("")}</hs:sec>`
}

function buildHwpxBuffer(headerXml: string, sectionXml: string) {
  const mimetype = Buffer.from("application/hwp+zip", "ascii")
  const versionXml = Buffer.from('<?xml version="1.0" encoding="UTF-8" standalone="yes" ?><hv:HCFVersion xmlns:hv="http://www.hancom.co.kr/hwpml/2011/version" tagetApplication="WORDPROCESSOR" major="5" minor="1" micro="0" buildNumber="1" os="1" xmlVersion="1.5" application="rhwp" appVersion="0.9.2"/>', "utf8")
  const settingsXml = Buffer.from('<?xml version="1.0" encoding="UTF-8" standalone="yes" ?><ha:HWPApplicationSetting xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app" xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0"><ha:CaretPosition listIDRef="0" paraIDRef="0" pos="0"/></ha:HWPApplicationSetting>', "utf8")
  const containerXml = Buffer.from('<?xml version="1.0" encoding="UTF-8" standalone="yes" ?><ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:hpf="http://www.hancom.co.kr/schema/2011/hpf"><ocf:rootfiles><ocf:rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/></ocf:rootfiles></ocf:container>', "utf8")
  const containerRdf = Buffer.from('<?xml version="1.0" encoding="UTF-8" standalone="yes" ?><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about=""><ns0:hasPart xmlns:ns0="http://www.hancom.co.kr/hwpml/2016/meta/pkg#" rdf:resource="Contents/header.xml"/></rdf:Description><rdf:Description rdf:about="Contents/header.xml"><rdf:type rdf:resource="http://www.hancom.co.kr/hwpml/2016/meta/pkg#HeaderFile"/></rdf:Description><rdf:Description rdf:about=""><ns0:hasPart xmlns:ns0="http://www.hancom.co.kr/hwpml/2016/meta/pkg#" rdf:resource="Contents/section0.xml"/></rdf:Description><rdf:Description rdf:about="Contents/section0.xml"><rdf:type rdf:resource="http://www.hancom.co.kr/hwpml/2016/meta/pkg#SectionFile"/></rdf:Description><rdf:Description rdf:about=""><rdf:type rdf:resource="http://www.hancom.co.kr/hwpml/2016/meta/pkg#Package"/></rdf:Description></rdf:RDF>', "utf8")
  const manifestXml = Buffer.from('<?xml version="1.0" encoding="UTF-8" standalone="yes" ?><odf:manifest xmlns:odf="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"/>', "utf8")
  const contentHpf = Buffer.from([
    '<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>',
    '<opf:package xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf/" version="" unique-identifier="" id="">',
    '<opf:metadata><opf:title></opf:title><opf:language>ko</opf:language></opf:metadata>',
    '<opf:manifest>',
    '<opf:item id="header" href="Contents/header.xml" media-type="application/xml"/>',
    '<opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/>',
    '<opf:item id="settings" href="settings.xml" media-type="application/xml"/>',
    '</opf:manifest>',
    '<opf:spine><opf:itemref idref="header" linear="yes"/><opf:itemref idref="section0" linear="yes"/></opf:spine>',
    '</opf:package>',
  ].join(""), "utf8")

  return buildZip([
    { name: "mimetype", data: mimetype, store: true },
    { name: "version.xml", data: versionXml },
    { name: "Contents/header.xml", data: Buffer.from(headerXml, "utf8") },
    { name: "Contents/section0.xml", data: Buffer.from(sectionXml, "utf8") },
    { name: "settings.xml", data: settingsXml },
    { name: "META-INF/container.rdf", data: containerRdf },
    { name: "Contents/content.hpf", data: contentHpf },
    { name: "META-INF/container.xml", data: containerXml },
    { name: "META-INF/manifest.xml", data: manifestXml },
  ])
}

function runRhwp(bin: string, args: string[]) {
  const result = spawnSync(bin, args, { encoding: "utf8", stdio: "pipe" })
  if (result.error) throw new Failure(`Failed to run ${bin}: ${result.error.message}`)
  if (result.status !== 0) {
    throw new Failure(`${bin} ${args[0]} failed (exit ${result.status}): ${(result.stderr || result.stdout).trim().slice(0, 400)}`)
  }
  return result.stdout.trim()
}

function sha256File(path: string) {
  return createHash("sha256").update(readFileSync(path)).digest("hex")
}

function main() {
  const { values } = parseArgs({
    options: {
      csv: { type: "string" },
      "out-dir": { type: "string" },
      basename: { type: "string" },
      config: { type: "string" },
      school: { type: "string" },
      representative: { type: "string" },
      contact: { type: "string" },
      recipient: { type: "string" },
      date: { type: "string" },
      font: { type: "string" },
      "font-path": { type: "string" },
      rhwp: { type: "string" },
      "preview-png": { type: "boolean" },
      json: { type: "boolean" },
    },
  })
  check(values.csv, "Provide --csv <path/to/signatures.csv>")
  const csvPath = resolve(values.csv)
  const outDir = resolve(values["out-dir"] ?? "exports")
  const stem = values.basename ?? basename(csvPath, ".csv") + "-petition"
  check(/^[\w.-]+$/.test(stem), "Invalid --basename")
  const opts: DocOptions = {
    csvPath,
    outDir,
    stem,
    configPath: resolve(values.config ?? "site.config.json"),
    school: values.school,
    representative: values.representative,
    contact: values.contact,
    recipient: values.recipient,
    dateText: values.date,
    font: values.font ?? "Noto Serif CJK KR",
    fontPath: values["font-path"] ?? "/usr/share/fonts",
    rhwpBin: values.rhwp ?? "rhwp",
    previewPng: Boolean(values["preview-png"]),
    json: Boolean(values.json),
  }

  const site = v.parse(SiteConfigSchema, JSON.parse(readFileSync(opts.configPath, "utf8")))
  const catalogPath = resolve(dirname(opts.configPath), "data/universities.kr.json")
  const catalog = v.parse(UniversityCatalogSchema, JSON.parse(readFileSync(catalogPath, "utf8")))
  const uni = catalog.universities.find(u => u.presetId === site.presetId)
  check(uni, "Unknown presetId in site.config.json: " + site.presetId)

  const signatures = loadSignatures(opts.csvPath)
  const enrolled = signatures.filter(s => s.status === "enrolled")
  const alumni = signatures.filter(s => s.status === "alumni")
  const latestTs = signatures.length
    ? Math.max(...signatures.map(s => Date.parse(s.signedAt)).filter(Number.isFinite))
    : Date.now()

  const headerXml = buildHeaderXml(opts.font)
  const sectionXml = buildSectionXml({
    schoolName: opts.school ?? uni.nameKo,
    recipient: opts.recipient ?? site.thirdPartyRecipient,
    agendaTitle: site.agendaTitle,
    agendaSummary: site.agendaSummary,
    agendaItems: site.agendaItems,
    organizerName: site.organizerName,
    representative: opts.representative ?? site.representative,
    contact: opts.contact ?? (site.handoffContact || site.mailFrom),
    dateText: formatKoreanDate(opts.dateText),
    generatedAt: formatKoreanDateTime(latestTs),
    enrolled,
    alumni,
  })

  mkdirSync(opts.outDir, { recursive: true, mode: 0o700 })
  const stageDir = mkdtempSync(join(opts.outDir, ".stage-"))
  const rawHwpx = join(stageDir, "raw.hwpx")
  const finalHwpx = join(opts.outDir, opts.stem + ".hwpx")
  const finalPdf = join(opts.outDir, opts.stem + ".pdf")
  try {
    writeFileSync(rawHwpx, buildHwpxBuffer(headerXml, sectionXml), { mode: 0o600 })
    runRhwp(opts.rhwpBin, ["edit", "sanitize", rawHwpx, "-o", finalHwpx, "--json"])
    chmodSync(finalHwpx, 0o600)
    const expectedTables = 2 + (enrolled.length ? 1 : 0) + (alumni.length ? 1 : 0)
    runRhwp(opts.rhwpBin, [
      "verify", finalHwpx, "--expect-table-count", String(expectedTables),
      "--expect-contains", "학 생 총 회", "--expect-format", "hwpx", "--json",
    ])
    const anomalyRaw = runRhwp(opts.rhwpBin, ["layout-anomaly", finalHwpx, "--strict", "--json"])
    const anomaly = JSON.parse(anomalyRaw) as { hasSignal: boolean; pageCount: number; overflowCount: number; textOverlapCount: number }
    check(!anomaly.hasSignal, "Layout anomaly detected in generated HWPX")
    const pdfRaw = runRhwp(opts.rhwpBin, [
      "export-pdf", finalHwpx, "-o", finalPdf,
      "--font-path", opts.fontPath, "--fallback-serif", opts.font, "--profile", "print", "--json",
    ])
    chmodSync(finalPdf, 0o600)
    const pdfMeta = JSON.parse(pdfRaw) as { pageCount: number; bytes: number }
    let previewFiles: string[] = []
    if (opts.previewPng) {
      const previewDir = join(opts.outDir, opts.stem + "-preview")
      mkdirSync(previewDir, { recursive: true, mode: 0o700 })
      const pngRaw = runRhwp(opts.rhwpBin, [
        "export-png", finalHwpx, "-o", previewDir,
        "--font-path", opts.fontPath, "--profile", "print", "--dpi", "150", "--json",
      ])
      const pngMeta = JSON.parse(pngRaw) as { pages: { path: string }[] }
      previewFiles = pngMeta.pages.map(p => p.path)
    }
    const output = {
      ok: true,
      hwpx: finalHwpx,
      pdf: finalPdf,
      pages: pdfMeta.pageCount,
      pdfBytes: pdfMeta.bytes,
      counts: { total: signatures.length, enrolled: enrolled.length, alumni: alumni.length },
      layoutAnomalies: 0,
      sha256: { hwpx: sha256File(finalHwpx), pdf: sha256File(finalPdf) },
      ...(previewFiles.length ? { previewFiles } : {}),
    }
    console.log(opts.json ? JSON.stringify(output) : [
      `GENERATED ${finalHwpx}`,
      `PDF       ${finalPdf} (${pdfMeta.pageCount}p, ${pdfMeta.bytes} bytes)`,
      `COUNTS    total=${signatures.length} enrolled=${enrolled.length} alumni=${alumni.length}`,
      `SHA256    hwpx=${output.sha256.hwpx.slice(0, 16)} pdf=${output.sha256.pdf.slice(0, 16)}`,
    ].join("\n"))
  } finally {
    rmSync(stageDir, { recursive: true, force: true })
  }
}

try {
  main()
} catch (error) {
  process.exitCode = error instanceof Failure ? error.code : 1
  const msg = error instanceof Error ? error.message : String(error)
  console.error(JSON.stringify({ ok: false, error: msg }))
}
