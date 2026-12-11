// Copies the spelling dictionaries (Hunspell .aff/.dic) into public/dict so
// the browser loads them from our own origin. Each keeps its licence file.
import { copyFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";

const LANGS = { "en-US": "dictionary-en", "en-GB": "dictionary-en-gb", es: "dictionary-es", nl: "dictionary-nl" };
const out = join(process.cwd(), "public", "dict");
mkdirSync(out, { recursive: true });
for (const [lang, pkg] of Object.entries(LANGS)) {
  const dir = join(process.cwd(), "node_modules", pkg);
  copyFileSync(join(dir, "index.aff"), join(out, `${lang}.aff`));
  copyFileSync(join(dir, "index.dic"), join(out, `${lang}.dic`));
  const licence = readdirSync(dir).find((f) => /^licen[cs]e/i.test(f));
  if (licence && existsSync(join(dir, licence))) copyFileSync(join(dir, licence), join(out, `${lang}.LICENSE.txt`));
}
console.log(`[dict] ${Object.keys(LANGS).join(", ")} copied to public/dict`);
