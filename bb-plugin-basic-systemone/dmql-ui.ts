// dmql-ui.ts — frontend route parsing for the Question Library panel.
//
// The panel's URL is /plugins/basic-systemone/dmql/<subPath>; subPath is
// "" (the list), "new" (a blank entry being authored), or "<uniqueName>"
// (one entry's editor). uniqueNames are URL-safe by validation, so no
// per-segment decoding is needed beyond what navigate gives back.

export const PANEL_PATH = "dmql";

export type LibraryRoute =
  | { view: "list" }
  | { view: "new" }
  | { view: "edit"; uniqueName: string };

export function parseRoute(subPath: string): LibraryRoute {
  const segments = subPath.split("/").filter((segment) => segment !== "");
  if (segments.length === 0) return { view: "list" };
  if (segments[0] === "new") return { view: "new" };
  return { view: "edit", uniqueName: decodeURIComponent(segments[0]!) };
}

/** The per-kind copy the builder shows; "noul" answers the probability of yes. */
export const KIND_LABELS: Record<string, string> = {
  noul: "Noul (yes/no)",
  choice: "Choice",
  score: "Score",
};

export const KIND_HINTS: Record<string, string> = {
  noul: "A yes/no question; the answer is the probability of yes.",
  choice: "Pick one option; `criteria` maps option names to descriptions (2–255 options).",
  score: "Pick a level on an ordered spectrum; `criteria` is an ordered list of 2–10 level descriptions.",
};
