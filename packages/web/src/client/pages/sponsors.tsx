/**
 * Visa sponsorship, for people whose profile says it matters: whether a
 * company is on a government's list of licensed sponsors, asking when names
 * only look alike, and getting the list in the first place.
 */
import { useState } from "react";
import { post } from "../api.ts";
import type { Who } from "../main.tsx";
import { ErrorBox, Notice, useAction } from "../ui.tsx";
import { Out } from "./waysin.tsx";

export interface Register {
  country: string;
  short: string;
  page: string;
  credit: string;
  megabytes: number;
  list?: { published: string; employers: number };
}

export interface SponsorAnswer {
  country: string;
  state: "on" | "ask" | "not-found";
  employers: { name: string; towns: string[]; can: "yes" | "not-now" | "other-visas"; settled?: true }[];
  total: number;
  notThem?: string[];
  published: string;
  says: string;
}

const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
const inTowns = (towns: string[]) => (towns.length ? `, ${towns.slice(0, 3).join(", ")}` : "");

/** Offers to get each list that would help and isn't here. Nothing is downloaded until they press the button. */
export function GetRegisters({ who, registers, onDone }: { who: Who; registers: Register[]; onDone: () => void }) {
  const a = useAction();
  return (
    <>
      {registers
        .filter((r) => !r.list)
        .map((r) => (
          <Notice key={r.country}>
            <p>
              <b>Your profile says you need sponsorship, or hold a visa, in the {r.short}.</b> The government lists the employers that are licensed to sponsor. Get the list and you'll see which companies are on it.
            </p>
            <p className="small">
              About {r.megabytes} MB, from <Out href={r.page}>GOV.UK</Out>, kept on this computer. After that it's checked weekly when this app looks for jobs.
            </p>
            <ErrorBox error={a.error} />
            <div className="actions">
              <button type="button" disabled={a.busy} onClick={() => void a.run(() => post("/api/sponsors/get", { person: who.person, country: r.country })).then((x) => x && onDone())}>
                {a.busy ? "Getting the list…" : `Get the ${r.short} list`}
              </button>
            </div>
          </Notice>
        ))}
    </>
  );
}

/** Where the lists come from and how old they are, as their licence asks. */
export function RegisterCredit({ registers }: { registers: Register[] }) {
  return (
    <>
      {registers.map(
        (r) =>
          r.list && (
            <p className="small" key={r.country}>
              Sponsor list of {day(r.list.published)}: <Out href={r.page}>{r.credit}</Out>
            </p>
          ),
      )}
    </>
  );
}

/** What the lists say about one company, and the question when only they can tell. */
export function Sponsors({ who, company, answers, onDone }: { who: Who; company: string; answers: SponsorAnswer[]; onDone: () => void }) {
  const a = useAction();
  const [said, setSaid] = useState("");
  const settle = (names: string[], verdict: "same" | "different" | "ask", say: string) =>
    void a.run(() => post("/api/sponsors/settle", { person: who.person, company, names, verdict })).then((r) => {
      if (!r) return;
      setSaid(say);
      onDone();
    });
  return (
    <>
      <p role="status" className={said ? "small" : "visually-hidden"}>
        {said}
      </p>
      {answers.map((x) => {
        const settled = x.employers.filter((e) => e.settled).map((e) => e.name);
        if (x.state === "ask")
          return (
            <Notice key={x.country}>
              <p>
                <b>Visa sponsorship:</b> {x.says} {x.employers.length === 1 ? `Is this ${company}?` : `Is ${company} one of these?`}
              </p>
              <ul className="pick">
                {x.employers.map((e) => (
                  <li key={e.name}>
                    <button type="button" className="secondary" disabled={a.busy} onClick={() => settle([e.name], "same", `Noted: ${company} is ${e.name} on the list.`)}>
                      {x.employers.length === 1 && "Yes: "}
                      {e.name}
                      {inTowns(e.towns)}
                    </button>
                  </li>
                ))}
              </ul>
              <div className="actions">
                <button type="button" className="quiet" disabled={a.busy} onClick={() => settle(x.employers.map((e) => e.name), "different", "Noted. You won't be asked about those names again.")}>
                  {x.employers.length === 1 ? "No, it isn't" : "None of these"}
                </button>
              </div>
              <p className="small">If you don't know, leave it.</p>
            </Notice>
          );
        return (
          <div key={x.country}>
            <p>
              <b>Visa sponsorship:</b> {x.says}
            </p>
            {x.total > 1 && (
              <p className="small">
                {x.employers.map((e) => `${e.name}${e.towns.length ? ` (${e.towns.slice(0, 3).join(", ")})` : ""}`).join("; ")}
                {x.total > x.employers.length ? `; and ${x.total - x.employers.length} more` : ""}
              </p>
            )}
            {settled.length > 0 && (
              <button type="button" className="link small" disabled={a.busy} onClick={() => settle(settled, "ask", "")}>
                That isn't them
              </button>
            )}
            {x.state === "not-found" && x.notThem && (
              <button type="button" className="link small" disabled={a.busy} onClick={() => settle(x.notThem!, "ask", "")}>
                Ask me about similar names again
              </button>
            )}
          </div>
        );
      })}
      <ErrorBox error={a.error} />
    </>
  );
}
