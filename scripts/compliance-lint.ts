import { existsSync } from "node:fs"
import ts from "typescript"
import { check, checkIgnore, cli, config, files, read, report, template } from "./lib/state"

function scanSource(path: string) {
  const text = read(path)
  check(!/[123]x0000|unsafe-(?:inline|eval)/i.test(text), "Forbidden test key or CSP in " + path)
  check(!/(?:\b(?:header|get|has)\s*\(\s*|\[\s*)["'`]cf-ipcountry["'`]/i.test(text), "Untrusted country header in " + path)
  check(!/\bdb\s*\??\.\s*exec\s*\(/i.test(text), "Forbidden db.exec in " + path)
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true)
  function visit(node: ts.Node) {
    if (ts.isTemplateExpression(node)) {
      const parent = node.parent
      const prepared = ts.isCallExpression(parent) && /\bprepare$/.test(parent.expression.getText(source))
      check(!prepared && !/\b(?:select|insert|update|delete|replace|create|alter|drop|pragma|with)\b/i.test(node.head.text.trimStart().split(/\s/)[0] ?? ""), "SQL interpolation in " + path)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
}

function scanHtml(file: string) {
  const path = "dist/client/" + file
  check(existsSync(path), "Incomplete build, missing " + file)
  const html = read(path)
  check(!/<style\b|\sstyle\s*=|<svg\b|[\s/]on[a-z]+\s*=|javascript\s*:|data:image\/|quorum|target|progressbar|campus/i.test(html), "Prohibited markup in " + file)
  for (const [, attributes, content] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    check(attributes && /\ssrc\s*=\s*(?:"[^"]+"|'[^']+'|[^\s"'>]+)/i.test(attributes) && !content?.trim(), "Inline script in " + file)
  }
  check(!/<script\b(?![^>]*\ssrc\s*=)/i.test(html), "Missing script src in " + file)
  if (file === "index.html") {
    const boxes = (html.match(/<input\b[^>]*>/gi) ?? []).filter(tag => /\stype\s*=\s*["']?checkbox\b/i.test(tag))
    check(boxes.length === 2 && boxes.every(tag => !/\schecked\b/i.test(tag)) &&
      ["consentCollect", "consentThirdParty"].every(name => boxes.some(tag => new RegExp("\\sname\\s*=\\s*[\"']?" + name + "\\b").test(tag))), "Check two unchecked consents")
  }
}

cli(import.meta.url, ["--allow-example-placeholders"], async args => {
  checkIgnore()
  const w = template()
  check(w.workers_dev === false && w.preview_urls === false && w.assets.run_worker_first === true, "Unsafe Wrangler template")
  const site = config()
  if (!args.includes("--allow-example-placeholders")) check(!/홍길동|OOO|TODO|example\.com/i.test(JSON.stringify(site)), "Replace placeholder configuration")
  for (const path of files("src")) {
    if (/\.[cm]?[jt]sx?$/.test(path)) scanSource(path)
  }
  if (existsSync("dist/client")) {
    scanHtml("index.html")
    scanHtml("admin.html")
  }
  return report("COMPLIANT")
})
