// Builds index.html, one page that works on its own.   node build.mjs   (--check only compares)
import { build } from "esbuild";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
const at = (p) => fileURLToPath(new URL(p, import.meta.url));
const text = (p) => fs.readFileSync(at(p), "utf8").replace(/\r\n/g, "\n");
const { outputFiles } = await build({ entryPoints: [at("recovery/tool.ts")], bundle: true, minify: true, format: "iife", target: "es2022", write: false, legalComments: "none", tsconfigRaw: "{}" });
const html = text("recovery/index.html").replace("/*TOOL*/", () => outputFiles[0].text.replace(/<\/script/g, "<\\/script"));
if (process.argv.includes("--check")) {
  if (text("index.html") !== html) throw new Error("index.html is not what this code builds");
  console.log("index.html is exactly what this code builds");
} else fs.writeFileSync(at("index.html"), html);
