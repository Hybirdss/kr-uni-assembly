import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readlinkSync, symlinkSync, unlinkSync } from "node:fs"
import { relative, resolve } from "node:path"
import { check, cli, read, report } from "./lib/state"

const root = ".agents/skills"
const dir = ".claude/skills"
cli(import.meta.url, ["sync", "lint"], async args => {
  const commands = args.filter(arg => arg !== "--json")
  check(commands.length === 1, "Choose sync or lint")
  const names = readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name).sort()
  check(names.length > 0, "No skills found under " + root)
  const scripts = JSON.parse(read("package.json")).scripts
  for (const name of names) {
    const source = root + "/" + name
    const dest = dir + "/" + name
    const path = source + "/SKILL.md"
    const skill = read(path)
    if (commands[0] === "sync") {
      mkdirSync(dir, { recursive: true })
      const current = lstatSync(dest, { throwIfNoEntry: false })
      if (current?.isSymbolicLink() && resolve(dir, readlinkSync(dest)) !== resolve(source)) unlinkSync(dest)
      if (!existsSync(dest)) {
        try { symlinkSync(relative(dir, source), dest, "dir") }
        catch { cpSync(source, dest, { recursive: true, errorOnExist: true, force: false }) }
      } else if (!current?.isSymbolicLink()) {
        check(current?.isDirectory(), "Unexpected skill destination")
        cpSync(source, dest, { recursive: true })
      }
      check(read(dest + "/SKILL.md") === skill, "Skill sync failed: " + name)
      continue
    }
    check(skill.replace(/\n$/, "").split("\n").length <= 250, "Skill exceeds 250 lines: " + name)
    for (const [, scriptName] of skill.matchAll(/\bnpm\s+run\s+([\w:.-]+)/g)) {
      check(scriptName && Object.hasOwn(scripts, scriptName), "Unknown npm script in skill: " + scriptName)
    }
  }
  if (commands[0] === "sync") return report("SYNCED", "npm run skill:lint", { skills: names })
  for (const file of ["AGENTS.md", "CLAUDE.md", ".cursor/rules/kr-uni-assembly.mdc"]) {
    check(read(file).includes(root + "/kr-uni-assembly/SKILL.md"), file + " missing skill reference")
  }
  return report("SKILL_LINT", "", { skills: names })
})
