import { describe, expect, test } from "bun:test";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENT_CLI_PRESETS, Config, ConfigError, createProvider, detectProviders, loadConfig, refusedClis, ProviderError, resolveProvider, saveConfig } from "../src/index.ts";
import { OpenAICompatibleProvider } from "../src/llm/providers/openai-compatible.ts";

describe("agent-cli provider", () => {
  test("sends the prompt on stdin and returns stdout (custom command)", async () => {
    const p = createProvider("echo", { type: "agent-cli", preset: "custom", command: "cat", timeoutMs: 5000 });
    expect(await p.generateText({ system: "SYS", prompt: "hello" })).toBe("SYS\n\n---\n\nhello");
  });

  test("substitutes {prompt} into args", async () => {
    const p = createProvider("echo", {
      type: "agent-cli",
      preset: "custom",
      command: "echo",
      args: ["{prompt}"],
      timeoutMs: 5000,
    });
    expect(await p.generateText({ prompt: "hi there" })).toBe("hi there");
  });

  test("reports a missing command clearly", async () => {
    const p = createProvider("ghost", {
      type: "agent-cli",
      preset: "custom",
      command: "ojs-definitely-not-installed",
      timeoutMs: 5000,
    });
    await expect(p.generateText({ prompt: "x" })).rejects.toThrow(/not installed/);
  });

  test("runs claude as a plain model: no tools, MCP servers or skills, and our system prompt in a file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ojs-fake-claude-"));
    try {
      // Stands in for claude: prints its args, the system prompt file it was given, and its stdin.
      const fake = join(dir, "claude");
      await writeFile(fake, `#!/bin/sh\nfor a in "$@"; do printf '[%s]' "$a"; done\necho\nwhile [ $# -gt 0 ]; do [ "$1" = --system-prompt-file ] && cat "$2" && echo; shift; done\ncat\n`);
      await chmod(fake, 0o755);
      const p = createProvider("claude-cli", { type: "agent-cli", preset: "claude", command: fake, timeoutMs: 5000 });
      const [args, system, stdin] = (await p.generateText({ system: "SYS", prompt: "hello" })).split("\n");
      expect(args).toContain("[--tools][]");
      expect(args).toContain("[--strict-mcp-config]");
      expect(args).toContain("[--disable-slash-commands]");
      expect(args).toContain("[--system-prompt-file]");
      expect(system).toBe("SYS");
      expect(stdin).toBe("hello");
      // No system prompt of the caller's: still a short one of ours, never the CLI's own.
      const [args2, system2] = (await p.generateText({ prompt: "hi" })).split("\n");
      expect(args2).toContain("[--system-prompt-file]");
      expect(system2).toContain("Do what the request below asks");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("every preset is held back, or refused with a reason", () => {
    for (const [name, p] of Object.entries(AGENT_CLI_PRESETS)) expect(Boolean(p.limits) !== Boolean(p.refused), name).toBe(true);
    expect(AGENT_CLI_PRESETS.codex!.args.join(" ")).toContain("--sandbox read-only");
    expect(AGENT_CLI_PRESETS.hermes!.args.join(" ")).toContain("-t todo");
  });

  test("runs agy as an agent with no tools, with rules denying them as well", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ojs-fake-agy-"));
    try {
      // Stands in for agy: prints its args, then the agent file it finds in its folder.
      const fake = join(dir, "agy");
      await writeFile(fake, `#!/bin/sh\nfor a in "$@"; do printf '[%s]' "$a"; done\necho\ncat .agents/agents/ojs-plain.md\n`);
      await chmod(fake, 0o755);
      const p = createProvider("agy-cli", { type: "agent-cli", preset: "agy", command: fake, model: "m", timeoutMs: 5000 });
      const [args, ...agent] = (await p.generateText({ prompt: "hello" })).split("\n");
      expect(args).toContain("[--agent][ojs-plain]");
      expect(args).toContain("[--print][hello][--model][m]");
      expect(args).not.toContain("dangerously");
      for (const a of ["command", "read_file", "write_file", "read_url", "execute_url", "mcp"]) expect(args).toContain(`"${a}(*)"`);
      expect(agent).toContain("name: ojs-plain");
      expect(agent).toContain("tools: []");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("won't run or set up opencode, and says why", async () => {
    expect(() => createProvider("opencode-cli", { type: "agent-cli", preset: "opencode", timeoutMs: 5000 })).toThrow(/doesn't run opencode by itself yet/);
    const dir = await mkdtemp(join(tmpdir(), "ojs-fake-opencode-"));
    try {
      for (const name of ["opencode", "codex"]) {
        await writeFile(join(dir, name), "#!/bin/sh\n");
        await chmod(join(dir, name), 0o755);
      }
      expect(detectProviders({ PATH: dir }).map((d) => d.id)).toEqual(["codex-cli"]);
      expect(refusedClis({ PATH: dir }).map((r) => r.preset)).toEqual(["opencode"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("rejects unknown presets without a command", () => {
    expect(() => createProvider("x", { type: "agent-cli", preset: "nope", timeoutMs: 5000 })).toThrow(ProviderError);
  });
});

describe("openai-compatible provider", () => {
  test("posts chat completions and reads the reply", async () => {
    let body: any;
    const fakeFetch = (async (_url: string, init: RequestInit) => {
      body = JSON.parse(init.body as string);
      return Response.json({ choices: [{ message: { content: "pong" }, finish_reason: "stop" }] });
    }) as unknown as typeof fetch;
    const p = new OpenAICompatibleProvider({
      id: "ds",
      baseUrl: "https://api.example.com/v1/",
      model: "m",
      apiKey: "k",
      jsonMode: true,
      fetch: fakeFetch,
    });
    expect(await p.generateText({ system: "s", prompt: "ping" })).toBe("pong");
    expect(body.messages).toEqual([
      { role: "system", content: "s" },
      { role: "user", content: "ping" },
    ]);
  });

  test("surfaces HTTP errors", async () => {
    const fakeFetch = (async () => new Response("bad key", { status: 401 })) as unknown as typeof fetch;
    const p = new OpenAICompatibleProvider({ id: "ds", baseUrl: "https://x/v1", model: "m", jsonMode: false, fetch: fakeFetch });
    await expect(p.generateText({ prompt: "x" })).rejects.toThrow(/HTTP 401/);
  });
});

describe("config", () => {
  test("round-trips through disk and resolves the default provider", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ojs-test-"));
    try {
      const path = join(dir, "config.json");
      expect(await loadConfig(path)).toEqual(Config.parse({}));
      await saveConfig(
        Config.parse({ defaultProvider: "cat", providers: { cat: { type: "agent-cli", preset: "custom", command: "cat" } } }),
        path,
      );
      const cfg = await loadConfig(path);
      expect(resolveProvider(cfg).id).toBe("cat");
      // Light jobs use the light model when there is one, and the main model when not.
      expect(resolveProvider(cfg, undefined, {}, { light: true }).id).toBe("cat");
      const withLight = Config.parse({ defaultProvider: "c", providers: { c: { type: "agent-cli", preset: "claude", lightModel: "haiku" } } });
      expect(resolveProvider(withLight, undefined, {}, { light: true }).id).toBe("c (haiku)");
      expect(resolveProvider(withLight).id).toBe("c");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("rejects invalid config with a readable error", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ojs-test-"));
    try {
      const path = join(dir, "config.json");
      await Bun.write(path, JSON.stringify({ providers: { x: { type: "telepathy" } } }));
      await expect(loadConfig(path)).rejects.toBeInstanceOf(ConfigError);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("API keys come from env vars, never from config", () => {
    expect(() =>
      createProvider("ds", { type: "openai-compatible", baseUrl: "https://x/v1", model: "m", apiKeyEnv: "OJS_TEST_UNSET", jsonMode: true }, {}),
    ).toThrow(/OJS_TEST_UNSET is not set/);
  });
});
