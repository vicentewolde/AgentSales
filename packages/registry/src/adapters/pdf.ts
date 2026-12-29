import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { PageText } from "../diligence/page-text.js";

const run = promisify(execFile);

/** Un PDF hostil no puede colgar el proceso: 60 s y 20 MB de texto como máximo. */
const PDFTOTEXT_OPTIONS = { maxBuffer: 20_000_000, timeout: 60_000 };

export async function pdfPages(path: string): Promise<PageText[]> {
  const [raw, layout] = await Promise.all([
    run("pdftotext", ["--", path, "-"], PDFTOTEXT_OPTIONS),
    run("pdftotext", ["-layout", "--", path, "-"], PDFTOTEXT_OPTIONS),
  ]);
  const split = (s: string): string[] =>
    s.split("\f").filter((p, i, a) => !(i === a.length - 1 && p.trim() === ""));
  const r = split(raw.stdout);
  const l = split(layout.stdout);
  return r.map((text, i) => ({ raw: text, layout: l[i] ?? text }));
}

export async function hasPdftotext(): Promise<boolean> {
  try {
    await run("pdftotext", ["-v"]);
    return true;
  } catch (e) {
    return (e as { stderr?: string }).stderr?.includes("pdftotext") === true;
  }
}
