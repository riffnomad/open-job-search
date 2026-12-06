import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type GenerateRequest, type LLMProvider, ProviderAbortError, type ProviderEvent, ProviderError } from "../types.ts";

export interface AgentCliPreset {
  command: string;
  args: string[];
  /** Flag used to pick a model, e.g. "--model". */
  modelFlag?: string;
  /** Flag that writes the final answer to a file, for CLIs that print progress to stdout. */
  outputFileFlag?: string;
  /** Verified against the real CLI by a maintainer. Unverified presets are best-effort. */
  verified: boolean;
  /** Args to use instead when the caller wants progress, and how to read their output line by line. */
  stream?: { args: string[]; format: "claude-stream-json" };
}

/** What one line of streamed output says: text so far, what was used, or the final answer. */
type StreamLine = ProviderEvent | { type: "final"; text: string; error?: string };

/**
 * Claude Code's `--output-format stream-json`: one JSON object a line. Text
 * arrives in `stream_event` deltas; the last line (`type: "result"`) holds the
 * answer, the tokens and an estimated cost. Lines it doesn't know are skipped,
 * since the format grows between versions.
 */
export function parseClaudeStreamLine(line: string): StreamLine[] {
  let d: Record<string, any>;
  try {
    d = JSON.parse(line);
  } catch {
    return [];
  }
  if (d.type === "stream_event" && d.event?.type === "content_block_delta" && d.event.delta?.type === "text_delta" && typeof d.event.delta.text === "string") {
    return [{ type: "text", text: d.event.delta.text }];
  }
  if (d.type === "result") {
    const out: StreamLine[] = [];
    const u = d.usage ?? {};
    const input = [u.input_tokens, u.cache_creation_input_tokens, u.cache_read_input_tokens].reduce((n: number, x: unknown) => n + (typeof x === "number" ? x : 0), 0);
    out.push({
      type: "usage",
      ...(input ? { inputTokens: input } : {}),
      ...(typeof u.output_tokens === "number" ? { outputTokens: u.output_tokens } : {}),
      ...(typeof d.total_cost_usd === "number" ? { costUsd: d.total_cost_usd } : {}),
    });
    out.push({ type: "final", text: typeof d.result === "string" ? d.result : "", ...(d.is_error ? { error: String(d.result ?? d.subtype ?? "error") } : {}) });
    return out;
  }
  return [];
}

/**
 * Built-in presets for agent CLIs people already pay for and are signed in
 * to. `{prompt}` in args is replaced with the prompt; if absent, the prompt
 * is sent on stdin. Each CLI runs in an empty temporary directory so it has
 * no project files to read or change.
 */
export const AGENT_CLI_PRESETS: Record<string, AgentCliPreset> = {
  claude: {
    command: "claude",
    args: ["-p", "--no-session-persistence", "--output-format", "text"],
    modelFlag: "--model",
    verified: true,
    stream: { args: ["-p", "--no-session-persistence", "--output-format", "stream-json", "--verbose", "--include-partial-messages"], format: "claude-stream-json" },
  },
  codex: {
    command: "codex",
    args: ["exec", "--skip-git-repo-check", "--sandbox", "read-only"],
    modelFlag: "-m",
    outputFileFlag: "--output-last-message",
    verified: true,
  },
  agy: {
    command: "agy",
    args: ["--print", "{prompt}"],
    modelFlag: "--model",
    verified: true,
  },
  // One-shot mode skips approvals and keeps tools on, so only the harmless to-do
  // toolset is allowed: no terminal, files or MCP servers for an ad to steer.
  // Its own config (provider, model) is kept.
  hermes: {
    command: "hermes",
    args: ["--ignore-rules", "-t", "todo", "-z", "{prompt}"],
    modelFlag: "-m",
    verified: true,
  },
  opencode: {
    command: "opencode",
    args: ["run", "{prompt}"],
    modelFlag: "-m",
    verified: false,
  },
};

export interface AgentCliOptions {
  id: string;
  preset: string;
  command?: string;
  args?: string[];
  model?: string;
  timeoutMs: number;
}

export class AgentCliProvider implements LLMProvider {
  readonly kind = "agent-cli" as const;
  readonly id: string;
  private readonly command: string;
  private readonly args: string[];
  private readonly preset: AgentCliPreset | undefined;

  constructor(private readonly opts: AgentCliOptions) {
    this.id = opts.id;
    this.preset = AGENT_CLI_PRESETS[opts.preset];
    if (!this.preset && !opts.command) {
      throw new ProviderError(
        opts.id,
        `unknown preset "${opts.preset}" and no command given. Presets: ${Object.keys(AGENT_CLI_PRESETS).join(", ")}`,
      );
    }
    this.command = opts.command ?? this.preset!.command;
    this.args = opts.args ?? this.preset?.args ?? [];
  }

  async generateText(req: GenerateRequest): Promise<string> {
    if (req.signal?.aborted) throw new ProviderAbortError(this.id);
    // Agent CLIs have no separate system channel, so the system prompt leads the input.
    const fullPrompt = req.system ? `${req.system}\n\n---\n\n${req.prompt}` : req.prompt;
    const workdir = await mkdtemp(join(tmpdir(), "ojs-agent-"));
    try {
      // Streamed output only for presets that have it and callers that want it, and never with custom args.
      const stream = req.onEvent && !this.opts.args ? this.preset?.stream : undefined;
      const base = stream ? stream.args : this.args;
      const usesArg = base.some((a) => a.includes("{prompt}"));
      const args = base.map((a) => a.replaceAll("{prompt}", fullPrompt));
      // Appended, not prepended: presets may start with a subcommand (`codex exec`, `opencode run`).
      if (this.opts.model && this.preset?.modelFlag) args.push(this.preset.modelFlag, this.opts.model);
      const outFile = this.preset?.outputFileFlag ? join(workdir, "answer.txt") : undefined;
      if (outFile) args.push(this.preset!.outputFileFlag!, outFile);

      let final: { text: string; error?: string } | undefined;
      const onLine = stream
        ? (line: string) => {
            for (const e of parseClaudeStreamLine(line)) {
              if (e.type === "final") final = e;
              else req.onEvent!(e);
            }
          }
        : undefined;
      const stdout = await this.run(args, usesArg ? undefined : fullPrompt, workdir, req.signal, onLine);
      if (final?.error) throw new ProviderError(this.id, final.error.slice(0, 500));
      const answer = stream ? (final?.text ?? "") : outFile ? await readFile(outFile, "utf8").catch(() => stdout) : stdout;
      if (!answer.trim()) throw new ProviderError(this.id, "the CLI returned no output");
      if (!stream) req.onEvent?.({ type: "text", text: answer.trim() });
      return answer.trim();
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  }

  private run(args: string[], stdin: string | undefined, cwd: string, signal?: AbortSignal, onLine?: (line: string) => void): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.command, args, { cwd, stdio: ["pipe", "pipe", "pipe"] });
      let out = "";
      let err = "";
      let pending = "";
      let settled = false;
      const done = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        fn();
      };
      // SIGTERM first; SIGKILL if the CLI is still there a few seconds later.
      const stop = () => {
        child.kill("SIGTERM");
        setTimeout(() => {
          if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        }, 3000).unref();
      };
      const onAbort = () => {
        stop();
        done(() => reject(new ProviderAbortError(this.id)));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      const timer = setTimeout(() => {
        stop();
        done(() => reject(new ProviderError(this.id, `timed out after ${this.opts.timeoutMs / 1000}s`)));
      }, this.opts.timeoutMs);
      child.stdout.on("data", (d) => {
        out += d;
        if (!onLine) return;
        pending += d;
        const lines = pending.split("\n");
        pending = lines.pop() ?? "";
        for (const l of lines) if (l.trim()) onLine(l);
      });
      child.stderr.on("data", (d) => (err += d));
      child.on("error", (e: NodeJS.ErrnoException) => {
        done(() =>
          reject(
            new ProviderError(
              this.id,
              e.code === "ENOENT" ? `"${this.command}" is not installed or not on PATH` : e.message,
              { cause: e },
            ),
          ),
        );
      });
      child.on("close", (code) => {
        if (onLine && pending.trim()) onLine(pending);
        done(() => {
          if (code === 0) resolve(out);
          else reject(new ProviderError(this.id, `"${this.command}" exited with code ${code}: ${err.trim().slice(-500)}`));
        });
      });
      if (stdin !== undefined) child.stdin.end(stdin);
      else child.stdin.end();
    });
  }
}
