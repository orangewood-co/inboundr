import { readFileSync } from "node:fs"
import { readdir, readFile } from "node:fs/promises"
import { createRequire } from "node:module"
import path from "path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig, loadEnv, transformWithEsbuild, type Plugin } from "vite"

const SUPPORT_WIDGET_SOURCE = path.resolve(__dirname, "src/widget/support-widget.ts")

/**
 * Compiles the chat launcher into a standalone classic script at a stable,
 * unhashed URL so customer sites can embed it with a single script tag.
 */
function supportWidget(apiOrigin: string): Plugin {
  async function compile(minify: boolean) {
    const source = await readFile(SUPPORT_WIDGET_SOURCE, "utf8")
    const result = await transformWithEsbuild(source, SUPPORT_WIDGET_SOURCE, {
      format: "iife",
      target: "es2018",
      minify,
      define: { __INBOUNDR_API_ORIGIN__: JSON.stringify(apiOrigin) },
    })
    return result.code
  }

  return {
    name: "inboundr-support-widget",
    configureServer(server) {
      server.middlewares.use("/support-widget.js", (_req, res, next) => {
        compile(false).then((code) => {
          res.setHeader("Content-Type", "text/javascript; charset=utf-8")
          res.setHeader("Cache-Control", "no-store")
          res.end(code)
        }, next)
      })
    },
    async generateBundle() {
      this.emitFile({ type: "asset", fileName: "support-widget.js", source: await compile(true) })
    },
  }
}

/**
 * The pdf.js that react-pdf ships with. Resolved through react-pdf, which pins
 * an exact version, so the bundled library, its worker and the data files
 * served below always come from the same copy.
 */
const PDFJS_ROOT = path.dirname(
  createRequire(createRequire(import.meta.url).resolve("react-pdf/package.json")).resolve("pdfjs-dist/package.json")
)
const PDFJS_VERSION: string = JSON.parse(readFileSync(path.join(PDFJS_ROOT, "package.json"), "utf8")).version
const PDFJS_FOLDERS = ["cmaps", "iccs", "standard_fonts", "wasm"]
const PDFJS_WORKER = "pdf.worker.min.js"

/**
 * Serves the pdf.js worker and the data pdf.js fetches while rendering (the
 * JPEG 2000 decoder, CMaps, standard fonts, the CMYK profile) from this app's
 * own origin at /pdfjs/<version>/, which the signing page derives from
 * pdfjs.version. The worker is the legacy build, lowered to the same browser
 * targets as the app, and named .js so any static host serves it as JavaScript.
 */
function pdfjsAssets(): Plugin {
  const base = `pdfjs/${PDFJS_VERSION}/`
  const workerSource = path.join(PDFJS_ROOT, "legacy/build/pdf.worker.min.mjs")
  let target: string | string[] | false = false
  let worker: Promise<string> | null = null

  function compileWorker(): Promise<string> {
    worker ??= readFile(workerSource, "utf8").then(async (source) => {
      if (!target) return source
      const result = await transformWithEsbuild(source, workerSource, { target, format: "esm", minifyWhitespace: true })
      return result.code
    })
    return worker
  }

  async function load(name: string): Promise<Uint8Array | string | null> {
    if (name === PDFJS_WORKER) return compileWorker()
    const [folder, file, ...rest] = name.split("/")
    if (rest.length > 0 || !PDFJS_FOLDERS.includes(folder) || !file || file.startsWith(".")) return null
    return readFile(path.join(PDFJS_ROOT, folder, file)).catch(() => null)
  }

  function contentType(name: string): string {
    if (name.endsWith(".js")) return "text/javascript; charset=utf-8"
    if (name.endsWith(".wasm")) return "application/wasm"
    return "application/octet-stream"
  }

  return {
    name: "inboundr-pdfjs-assets",
    configResolved(config) {
      target = config.build.target
    },
    configureServer(server) {
      server.middlewares.use(`/${base}`, (req, res, next) => {
        let name: string
        try {
          name = decodeURIComponent(new URL(req.url ?? "/", "http://localhost").pathname).replace(/^\/+/, "")
        } catch {
          name = ""
        }
        load(name).then((body) => {
          if (body === null) {
            res.statusCode = 404
            res.end()
            return
          }
          res.setHeader("Content-Type", contentType(name))
          res.setHeader("Cache-Control", "no-store")
          res.end(body)
        }, next)
      })
    },
    async generateBundle() {
      this.emitFile({ type: "asset", fileName: `${base}${PDFJS_WORKER}`, source: await compileWorker() })
      for (const folder of PDFJS_FOLDERS) {
        for (const file of await readdir(path.join(PDFJS_ROOT, folder))) {
          this.emitFile({
            type: "asset",
            fileName: `${base}${folder}/${file}`,
            source: await readFile(path.join(PDFJS_ROOT, folder, file)),
          })
        }
      }
    },
  }
}

export default defineConfig(({ command, mode }) => {
  const apiOrigin = loadEnv(mode, __dirname, "VITE_").VITE_API_URL?.trim()
  if (command === "build" && !apiOrigin) {
    throw new Error("VITE_API_URL must be set for production builds")
  }

  return {
    plugins: [react(), tailwindcss(), supportWidget(apiOrigin || "http://localhost:3000"), pdfjsAssets()],
    resolve: {
      alias: [
        { find: "@", replacement: path.resolve(__dirname, "./src") },
        // react-pdf imports the modern pdf.js build, which calls APIs missing
        // from Safari before 17.4, Chrome before 119 and Firefox before 121
        // (Promise.withResolvers, URL.parse and more) and fails to open any
        // document there. The legacy build polyfills them. Aliases also apply
        // while Vite pre-bundles react-pdf in dev.
        { find: /^pdfjs-dist$/, replacement: path.join(PDFJS_ROOT, "legacy/build/pdf.mjs") },
      ],
    },
  }
})
