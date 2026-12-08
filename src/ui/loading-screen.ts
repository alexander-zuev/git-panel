export type LoadingEntry =
  | { readonly kind: "quote"; readonly text: string; readonly attribution: string }
  | { readonly kind: "status"; readonly text: string };

export const LOADING_ENTRIES: ReadonlyArray<LoadingEntry> = [
  {
    kind: "quote",
    text: "In 3 to 6 months, AI will write 90% of the code.",
    attribution: "March 2025",
  },
  {
    kind: "quote",
    text: "We are now confident we know how to build AGI.",
    attribution: "January 2025",
  },
  {
    kind: "quote",
    text: "Code must not be reviewed by humans.",
    attribution: "Dark Software Factory, Rule #2",
  },
  {
    kind: "quote",
    text: "Don't learn to code.",
    attribution: "February 2024",
  },
  {
    kind: "quote",
    text: "Most developers will stop coding within 24 months.",
    attribution: "August 2024",
  },
  {
    kind: "quote",
    text: "There will be no programmers in five years.",
    attribution: "July 2023",
  },
  {
    kind: "quote",
    text: "An AI that can effectively be a mid-level engineer.",
    attribution: "January 2025",
  },
  {
    kind: "quote",
    text: "A country of geniuses in a datacenter.",
    attribution: "October 2024",
  },
  {
    kind: "status",
    text: "Waiting for AGI (ETA: 2025)…",
  },
  {
    kind: "status",
    text: "Turning the lights back on in the dark factory…",
  },
  {
    kind: "status",
    text: "Locating the 10% of code humans still write…",
  },
  {
    kind: "status",
    text: "Checking if coding is solved yet…",
  },
];

export function pickRandomLoadingEntry(previous?: LoadingEntry | null): LoadingEntry {
  const pool =
    previous && LOADING_ENTRIES.length > 1
      ? LOADING_ENTRIES.filter((entry) => entry.text !== previous.text)
      : LOADING_ENTRIES;
  const idx = Math.floor(Math.random() * pool.length);
  return pool[idx] ?? LOADING_ENTRIES[0] ?? { kind: "status", text: "Loading Git Panel…" };
}

export function renderLoadingScreen(entry: LoadingEntry, label?: string): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "loading-screen";
  wrap.setAttribute("role", "status");
  wrap.setAttribute("aria-live", "polite");

  if (entry.kind === "quote") {
    const figure = document.createElement("figure");
    figure.className = "loading-quote-block";

    const quote = document.createElement("blockquote");
    quote.className = "loading-quote";
    quote.textContent = `“${entry.text}”`;

    const attr = document.createElement("figcaption");
    attr.className = "loading-attribution";
    attr.textContent = `— ${entry.attribution}`;

    figure.append(quote, attr);
    wrap.appendChild(figure);
  } else {
    const line = document.createElement("p");
    line.className = "loading-status-line";
    line.textContent = entry.text;
    wrap.appendChild(line);
  }

  if (label) {
    const sub = document.createElement("div");
    sub.className = "loading-sublabel";
    sub.textContent = label;
    wrap.appendChild(sub);
  }

  return wrap;
}
