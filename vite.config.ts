import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { defineConfig } from "vite"
import * as v from "valibot"

const metaSchema = v.strictObject({
  title: v.string(),
  desc: v.string(),
  nameKo: v.string(),
  shortKo: v.string(),
  logoPath: v.string(),
  ogUrl: v.string(),
  ogImageUrl: v.string(),
  themeColor: v.string(),
})

function escapeHtml(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;")
}

export default defineConfig({
  root: resolve(__dirname, "src/client"),
  publicDir: resolve(__dirname, "public"),
  plugins: [{
    name: "university-meta",
    transformIndexHtml(html) {
      const meta = v.parse(metaSchema, JSON.parse(readFileSync(resolve(__dirname, "src/generated/meta.json"), "utf8")))
      const tokens: Record<string, string> = {
        TITLE: meta.title,
        DESC: meta.desc,
        NAME_KO: meta.nameKo,
        SHORT_KO: meta.shortKo,
        LOGO_PATH: meta.logoPath,
        OG_URL: meta.ogUrl,
        OG_IMAGE: meta.ogImageUrl,
        THEME_COLOR: meta.themeColor,
      }
      return html.replace(/%UNI_([A-Z_]+)%/g, (original, key: string) =>
        Object.hasOwn(tokens, key) ? escapeHtml(tokens[key]!) : original)
    },
  }],
  build: {
    outDir: resolve(__dirname, "dist/client"),
    emptyOutDir: true,
    cssCodeSplit: false,
    rollupOptions: {
      input: {
        main: resolve(__dirname, "src/client/index.html"),
        admin: resolve(__dirname, "src/client/admin.html"),
      },
    },
  },
})
