/**
 * The page's script and styles: the React app in client/ and the styles in
 * styles/, each bundled by Bun when first asked for and kept in memory.
 * Nothing is built ahead of time or committed, and no other tool is needed.
 */
import { join } from "node:path";

function bundler(entry: string, what: string): () => Promise<string> {
  let bundle: Promise<string> | undefined;
  return () => {
    bundle ??= (async () => {
      const result = await Bun.build({
        entrypoints: [join(import.meta.dir, entry)],
        target: "browser",
        minify: true,
        define: { "process.env.NODE_ENV": '"production"' },
      });
      const out = result.outputs.find((o) => o.kind === "entry-point") ?? result.outputs[0];
      if (!result.success || !out) {
        bundle = undefined;
        throw new Error(`the page's ${what} didn't build: ${result.logs.map((l) => l.message).join("; ")}`);
      }
      return out.text();
    })();
    return bundle;
  };
}

export const clientBundle = bundler("client/main.tsx", "script");
export const styleBundle = bundler("styles/app.css", "styles");
