/**
 * The people the person has chosen to keep, for finding a way in to jobs:
 * `data/<person>/contacts.yaml`. Only people they pick are saved (never a
 * whole list of connections), with as little as needed: name, company, position, link,
 * how well and how they know them. No email addresses. `forgetContacts`
 * removes someone for good.
 *
 * Contacts never go in the brief or the fit question, and never change a
 * job's band.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { z } from "zod";
import { companyNameKey, slugOf } from "../jobs/companies.ts";
import { SourceError } from "../jobs/source.ts";
import { writeAtomic } from "../files.ts";

export const CONTACTS_FILE = "contacts.yaml";

/** How well they know someone, in their words. Asked only about people who match a job. */
export const CLOSENESS = {
  close: "would happily help: a friend, or someone you've worked closely with",
  know: "you've worked together or keep in touch",
  met: "you've met, or lost touch",
  unsure: "not asked yet",
} as const;
export type Closeness = keyof typeof CLOSENESS;
export const CLOSENESS_IDS = Object.keys(CLOSENESS) as Closeness[];

export const Contact = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  company: z.string().optional(),
  position: z.string().optional(),
  url: z.string().optional(),
  closeness: z.enum(CLOSENESS_IDS as [Closeness, ...Closeness[]]).default("unsure"),
  /** How they know each other, in the person's words: "worked together at Old Co". */
  how: z.string().optional(),
  from: z.enum(["linkedin", "person"]).default("person"),
  connectedOn: z.string().optional(),
  addedAt: z.string(),
});
export type Contact = z.infer<typeof Contact>;

const ContactsFile = z.object({ version: z.literal(1).default(1), contacts: z.array(Contact).default([]) });

/** What `contacts add` takes: a new person, or changes to one (by id, or the same name at the same company). */
export const ContactInput = z.object({
  id: z.string().optional(),
  name: z.string().min(1).optional(),
  company: z.string().nullable().optional(),
  position: z.string().nullable().optional(),
  url: z.string().nullable().optional(),
  closeness: z.enum(CLOSENESS_IDS as [Closeness, ...Closeness[]]).optional(),
  how: z.string().nullable().optional(),
  from: z.enum(["linkedin", "person"]).optional(),
  connectedOn: z.string().nullable().optional(),
});
export type ContactInput = z.infer<typeof ContactInput>;

/** A YAML or JSON list (or one) of contacts to add, checked. */
export function parseContactInputs(text: string): ContactInput[] {
  let data: unknown;
  try {
    data = parseYaml(text);
  } catch (e) {
    throw new SourceError(`not valid YAML: ${(e as Error).message}`);
  }
  return (Array.isArray(data) ? data : [data]).map((x, i) => {
    const p = ContactInput.safeParse(x);
    if (!p.success) throw new SourceError(`contact ${i + 1}: ${p.error.issues.map((e) => `${e.path.join(".")}: ${e.message}`).join("; ")}`);
    return p.data;
  });
}

export function contactsPath(personDir: string): string {
  return join(personDir, CONTACTS_FILE);
}

export async function loadContacts(personDir: string): Promise<Contact[]> {
  let text: string;
  try {
    text = await readFile(contactsPath(personDir), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
  const parsed = ContactsFile.safeParse(parseYaml(text) ?? {});
  if (!parsed.success) throw new SourceError(`${contactsPath(personDir)} isn't valid: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  return parsed.data.contacts;
}

const HEADER = "# People chosen to help find a way in to jobs. Only the people picked are kept.\n# Managed by `ojs contacts`; `ojs contacts forget <id>` removes someone.\n";

async function saveContacts(personDir: string, contacts: Contact[]): Promise<void> {
  const path = contactsPath(personDir);
  await writeAtomic(path, HEADER + stringifyYaml({ version: 1, contacts }));
}

const sameCompany = (a?: string, b?: string) => companyNameKey(a ?? "") === companyNameKey(b ?? "");

/** Adds people, or changes ones already there. `null` clears a field. With `onlyNew`, someone already there is refused, not changed. */
export async function addContacts(personDir: string, inputs: ContactInput[], { now = new Date(), onlyNew = false }: { now?: Date; onlyNew?: boolean } = {}): Promise<{ added: Contact[]; changed: Contact[] }> {
  const contacts = await loadContacts(personDir);
  const added: Contact[] = [];
  const changed: Contact[] = [];
  for (const raw of inputs) {
    const input = ContactInput.parse(raw);
    let have = input.id ? contacts.find((c) => c.id === input.id) : undefined;
    if (input.id && !have && !input.name) throw new SourceError(`no contact "${input.id}" (ojs contacts lists them)`);
    have ??= input.name ? contacts.find((c) => c.name.toLowerCase() === input.name!.trim().toLowerCase() && sameCompany(c.company, input.company ?? undefined)) : undefined;
    if (have && onlyNew) throw new SourceError(`${have.name} is already in your contacts${have.company ? `, at ${have.company}` : ""}`);
    const fields = ["company", "position", "url", "how", "connectedOn"] as const;
    if (have) {
      if (input.name) have.name = input.name.trim();
      if (input.closeness) have.closeness = input.closeness;
      if (input.from) have.from = input.from;
      for (const k of fields) {
        const v = input[k];
        if (v === null) delete have[k];
        else if (v !== undefined && v.trim()) have[k] = v.trim();
      }
      changed.push(have);
      continue;
    }
    if (!input.name) throw new SourceError("a new contact needs a name");
    const base = slugOf(input.name);
    let id = base;
    for (let n = 2; contacts.some((c) => c.id === id); n++) id = `${base}-${n}`;
    const c: Contact = { id, name: input.name.trim(), closeness: input.closeness ?? "unsure", from: input.from ?? "person", addedAt: now.toISOString() };
    for (const k of fields) {
      const v = input[k];
      if (typeof v === "string" && v.trim()) c[k] = v.trim();
    }
    contacts.push(c);
    added.push(c);
  }
  await saveContacts(personDir, contacts);
  return { added, changed };
}

/** Removes people for good. Returns the ones removed; unknown ids are listed apart. */
export async function forgetContacts(personDir: string, ids: string[]): Promise<{ forgotten: Contact[]; unknown: string[] }> {
  const contacts = await loadContacts(personDir);
  const forgotten = contacts.filter((c) => ids.includes(c.id));
  const unknown = ids.filter((id) => !contacts.some((c) => c.id === id));
  if (forgotten.length) await saveContacts(personDir, contacts.filter((c) => !ids.includes(c.id)));
  return { forgotten, unknown };
}
