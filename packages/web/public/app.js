// Placeholder until the first screens land. Text only: nothing from the API is put into the page as HTML.
const item = (text, muted = false) => {
  const li = document.createElement("li");
  li.textContent = text;
  if (muted) li.className = "muted";
  return li;
};

async function load(url, id, render) {
  const ul = document.getElementById(id);
  try {
    const res = await fetch(url);
    const data = await res.json();
    ul.replaceChildren(...render(data));
  } catch {
    ul.replaceChildren(item("Couldn't load this.", true));
  }
}

load("/api/providers", "providers", (d) =>
  d.configured.length ? d.configured.map((p) => item(`${p.default ? "★ " : ""}${p.id} (${p.type})`)) : [item("None set up yet. Run: bun run ojs init", true)],
);
load("/api/people", "people", (d) =>
  d.people.length ? d.people.map((p) => item(`${p.id}${p.searches.length ? `: ${p.searches.join(", ")}` : ""}`)) : [item("No one set up yet.", true)],
);
