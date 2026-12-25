import { activePerson, findSponsor, getSponsorList, openStore, registerStatus, removeSponsorList, settleSponsor, SourceError, type SponsorAnswer, sponsorRegister, SPONSOR_REGISTERS, sponsorsFor, type Store, storePath } from "@ojs/core";

type Out = (human: string, data: unknown) => void;

export const SPONSORS_HELP = `Visa sponsors (for people who need sponsorship, or hold a visa, in the UK):
  sponsors                        The government lists of licensed sponsors: which ones their profile makes useful,
                                  and how old the copy here is
  sponsors get [--country gb]     Download the UK register (about 11 MB, from GOV.UK), or check for a newer one.
                                  After that it's kept up to date weekly when the plan runs
  sponsors check <company>        Whether a company is on it. jobs show and companies list say so too
  sponsors same <company> --company "<name on the list>"   It's that one (--company can be repeated)
  sponsors different <company> --company "<name>"          It isn't. sponsors ask … takes an answer back
  sponsors remove                 Delete the copy here
`;

interface Flags {
  country?: string;
  company?: string[];
}

const day = (iso: string) => iso.slice(0, 10);
const quoted = (s: string) => `"${s.replace(/["\\$`]/g, "\\$&")}"`;

/** An answer with the commands that settle it, for an agent. */
export function sponsorView(company: string, a: SponsorAnswer) {
  return { ...a, ...(a.state === "ask" ? { employers: a.employers.map((e) => ({ ...e, same: `ojs sponsors same ${quoted(company)} --company ${quoted(e.name)}`, different: `ojs sponsors different ${quoted(company)} --company ${quoted(e.name)}` })) } : {}) };
}

export function sponsorLines(company: string, a: SponsorAnswer): string[] {
  return [
    `${a.says} (List of ${day(a.published)}.)`,
    ...(a.state === "on" && a.total > 1 ? a.employers.map((e) => `  ${e.name}${e.towns.length ? ` (${e.towns.slice(0, 3).join(", ")})` : ""}`) : []),
    ...(a.state === "ask" ? a.employers.map((e) => `  ${e.name}${e.towns.length ? ` (${e.towns.slice(0, 3).join(", ")})` : ""}: if it's them, ojs sponsors same ${quoted(company)} --company ${quoted(e.name)}`) : []),
  ];
}

async function status(store: Store, out: Out): Promise<void> {
  let person: string | undefined;
  try {
    person = activePerson();
  } catch {
    // No one set up yet: the lists can still be looked at.
  }
  const needed = person ? ((await sponsorsFor(store, { env: process.env, person }))?.registers.map((r) => r.country) ?? []) : [];
  const registers = Object.values(SPONSOR_REGISTERS).map((r) => ({ ...registerStatus(store, r), useful: needed.includes(r.country) }));
  out(
    registers
      .flatMap((r) => [
        `${r.short} sponsor register: ${r.list ? `${r.list.employers} employers, list of ${day(r.list.published)}, last checked ${day(r.list.checkedAt)}` : `not here yet (ojs sponsors get, about ${r.megabytes} MB)`}`,
        `  ${r.useful ? "Useful for them: their profile says they need sponsorship, or hold a visa, there." : "Their profile doesn't say they need sponsorship, or hold a visa, there, so jobs don't mention it."}`,
        `  ${r.credit} ${r.page}`,
      ])
      .join("\n"),
    { registers },
  );
}

export async function sponsorsCommand(rest: string[], f: Flags, out: Out): Promise<void> {
  const [sub, ...args] = rest;
  const register = sponsorRegister(f.country ?? "gb");
  const company = args.join(" ").trim();
  const store = openStore(storePath());
  try {
    switch (sub) {
      case undefined:
        return await status(store, out);
      case "get": {
        const r = await getSponsorList(store, register.country);
        return out(`${r.changed ? "Got" : "You have the newest list already:"} the ${register.short} sponsor register: ${r.list.employers} employers, list of ${day(r.list.published)}.\n${register.credit}`, { ...registerStatus(store, register), changed: r.changed });
      }
      case "remove":
        return out(removeSponsorList(store, register.country) ? `Deleted the copy of the ${register.short} register.` : "There was no copy here.", { country: register.country });
      case "check":
      case "same":
      case "different":
      case "ask": {
        if (!company) throw new SourceError(`usage: ojs sponsors ${sub} <company>${sub === "check" ? "" : ' --company "<name on the list>"'}`);
        if (sub !== "check") {
          if (!f.company?.length) throw new SourceError('say which name on the list: --company "<name>"');
          try {
            settleSponsor(store, company, f.company, sub);
          } catch (e) {
            throw new SourceError((e as Error).message);
          }
        }
        const a = findSponsor(store, register.country, [company]);
        if (!a) throw new SourceError(`the ${register.short} sponsor register isn't here yet: ojs sponsors get`);
        return out(sponsorLines(company, a).join("\n"), { company, sponsor: sponsorView(company, a) });
      }
      default:
        throw new SourceError(`unknown subcommand "sponsors ${sub}". Run \`ojs help\`.`);
    }
  } finally {
    store.close();
  }
}
