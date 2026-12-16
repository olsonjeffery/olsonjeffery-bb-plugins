import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Structural guards over app.css.
 *
 * jsdom does not resolve the real cascade, so these assert on the stylesheet
 * text for classes of bug that are invisible to a render test.
 */
// The test sits beside app.css at the package root.
const css = readFileSync(
  resolve(import.meta.dirname ?? ".", "app.css"),
  "utf8",
);

/** Every `selector { body }` block, with comments stripped. */
function rules(source = css): { selector: string; body: string }[] {
  const stripped = source.replace(/\/\*[\s\S]*?\*\//g, "");
  return [...stripped.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({
    selector: selector.trim(),
    body,
  }));
}

describe("app.css", () => {
  it("never styles BB's own elements", () => {
    // BB owns its sidebar, panel, toggle and navigation rail.
    const selectors = rules().flatMap((rule) => rule.selector.split(/,(?![^()]*\))/));
    expect(selectors.filter((selector) => /\[data-sidebar=|\.group\.peer|\[data-testid=|\bhtml\b|data-spooler-rail/.test(selector))).toEqual([]);
  });

  it("never anchors :has() on the page", () => {
    // body:has() made the browser restyle the page on every DOM change in
    // BB: about 4-5ms per streamed chunk or tooltip in a 20k-element page.
    const selectors = rules().flatMap((rule) => rule.selector.split(/,(?![^()]*\))/));
    expect(selectors.filter((selector) =>
      /(^|[\s>+~(])(body|html|:root)(\[[^\]]*\]|\.[\w-]+)*:has\(/.test(selector),
    )).toEqual([]);
  });

  it("keeps the chip row off container queries (chips wrap instead)", () => {
    // The old 284px fold is retired: status chips are a wrapping row and the
    // narrow drawer grows taller rather than hiding labels.
    expect(css).not.toContain("@container spooler-thread-list (max-width: 284px)");
    for (const file of ["README.md", "CHANGELOG.md"]) {
      const copy = readFileSync(resolve(import.meta.dirname, file), "utf8");
      expect(copy).not.toMatch(/284px/);
    }
  });

  it("the active thread's highlight outranks the LRQ parked tints (cascade order)", () => {
    // The .spooler-row-lrq / -lrq-top tints tie .spooler-row-active on
    // specificity and sit LATER in the file — before the active-lrq rules
    // were added, they painted over the open thread's highlight in the
    // Group By LRQ view. Guard both the rules' existence AND their order:
    // they must come after every parked-tint rule they must beat.
    const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
    const lastTint = stripped.lastIndexOf(".spooler-row-lrq-top > .spooler-row-main");
    const activePlain = stripped.indexOf(".spooler-row-lrq.spooler-row-active > .spooler-row-main");
    const activeTop = stripped.indexOf(".spooler-row-lrq-top.spooler-row-active > .spooler-row-main");
    expect(lastTint).toBeGreaterThan(-1);
    expect(activePlain).toBeGreaterThan(lastTint);
    expect(activeTop).toBeGreaterThan(activePlain);
    // The top-pool row keeps its green identity under the active ring.
    const topRule = rules().find(
      (rule) => rule.selector === ".spooler-row-lrq-top.spooler-row-active > .spooler-row-main",
    );
    expect(topRule?.body).toMatch(/var\(--success\)/);
  });

  it("lets a swiped-away row fold shut whatever its density", () => {
    // The compact and two-line rules set a min-height at the same specificity
    // and come later in the file, so only !important lets the fold win.
    const fold = rules().find((rule) =>
      rule.selector.includes('.spooler-row[data-swipe-phase="fold"]'),
    );
    expect(fold?.body).toMatch(/min-height:\s*0\s*!important/);
    // The wait in useRowSwipe is the one place the duration is set.
    expect(fold?.body).toMatch(/height var\(--spooler-swipe-fold,/);
  });

  it("lays the sub-head as one line: status · provider · time over the right-justified side", () => {
    const sub = rules().find((rule) => rule.selector === ".spooler-row-sub");
    expect(sub?.body).toMatch(/display:\s*flex/);
    expect(sub?.body).toMatch(/margin-left:\s*24px/);
    expect(sub?.body).toMatch(/white-space:\s*nowrap/);
    expect(rules().find((rule) => rule.selector === ".spooler-row-sub-right")?.body)
      .toMatch(/max-width:\s*60%/);
    const project = rules().find((rule) => rule.selector === ".spooler-row-project");
    expect(project?.body).toMatch(/border-left:\s*1px solid var\(--border\)/);
    expect(project?.body).toMatch(/text-overflow:\s*ellipsis/);
    expect(rules().find((rule) => rule.selector === ".spooler-status-wording")?.body)
      .toMatch(/font-weight:\s*500/);
    expect(rules().find((rule) => rule.selector === ".spooler-status-pill")?.body)
      .toMatch(/border-radius:\s*4px/);
    const compactSub = rules().find(
      (rule) => rule.selector === ".spooler-density-compact .spooler-row-sub,\n.spooler-row-compact .spooler-row-sub",
    );
    expect(compactSub?.body).toMatch(/flex-wrap:\s*nowrap/);
    expect(compactSub?.body).toMatch(/overflow:\s*hidden/);
    expect(rules().filter((rule) => /\.spooler-row-meta\.?$/.test(rule.selector)))
      .toEqual([]);
  });

  it("keeps thread titles at one line; only spool and group labels wrap", () => {
    expect(rules().filter((rule) =>
      /spooler-thread-title/.test(rule.selector) && /-webkit-line-clamp/.test(rule.body)))
      .toEqual([]);
    expect(rules().find((rule) => rule.selector === ".spooler-title-wrap .spooler-row-title")?.body)
      .toMatch(/flex-wrap:\s*nowrap/);
    // The redesigned section list keeps the structurally clamped titles:
    for (const selector of [
      ".spooler-spool-title",
      ".spooler-group-header-right .spooler-group-label",
    ]) {
      const rule = rules().find((candidate) => candidate.selector === selector);
      expect(rule?.body).toMatch(/-webkit-line-clamp:\s*2/);
      expect(rule?.body).toMatch(/overflow-wrap:\s*anywhere/);
    }
  });

  it("keeps the wrap class inert for thread rows (spool titles wrap on their own)", () => {
    expect(rules().filter((rule) => /\.spooler-title-wrap .*spooler-row-grid/.test(rule.selector)))
      .toEqual([]);
    expect(rules().find((rule) => rule.selector === ".spooler-spool-title")?.body)
      .toMatch(/-webkit-line-clamp:\s*2/);
  });

  it("keeps the permanent ellipsis in the trailing cluster, always visible", () => {
    // The hover cluster retired: the row's one menu affordance is the ⋯
    // that lives in the title line's trailing cluster, left of the short
    // time, with no hover gating anywhere.
    expect(rules().find((rule) => rule.selector === ".spooler-row-more")?.body)
      .toMatch(/place-items:\s*center/);
    expect(rules().filter((rule) => /\.spooler-row-cluster\b/.test(rule.selector)))
      .toEqual([]);
    expect(rules()
      .filter((rule) => /\.spooler-row-more/.test(rule.selector) && /opacity:\s*0/.test(rule.body)))
      .toEqual([]);
    // The spool card's ⋯ shares the recipe, left of the "Spool" meta.
    expect(rules().find((rule) => rule.selector === ".spooler-spool-more")?.body)
      .toMatch(/place-items:\s*center/);
    // The old actions bar and lift machinery stay retired.
    expect(rules().filter((rule) => /\.spooler-row-actions\b/.test(rule.selector)))
      .toEqual([]);
    expect(css).not.toContain("--spooler-actions-lift");
  });

  it("shows the provider icon in the gutter, over an unhiding guide", () => {
    // The provider icon lives in the grip's old slot; guides — including
    // the spool roster's — never hide on hover, so the icon overlays them.
    const provider = rules().find((rule) => rule.selector === ".spooler-row-provider");
    expect(provider?.body).toMatch(/place-items:\s*center/);
    expect(rules().filter((rule) => /hover::before/.test(rule.selector) && /opacity:\s*0/.test(rule.body)))
      .toEqual([]);
  });

  it("estimates unrendered rows by the header tube + sub-head", () => {
    const estimate = (selector: RegExp) => Number(
      rules()
        .find((rule) => selector.test(rule.selector) && /contain-intrinsic-size/.test(rule.body))
        ?.body.match(/contain-intrinsic-size:\s*auto\s+(\d+)px/)?.[1],
    );
    expect(rules().filter((rule) => /spooler-title-wrap/.test(rule.selector) && /contain-intrinsic-size/.test(rule.body)))
      .toEqual([]);
    expect(estimate(/^\.spooler-row$/)).toBe(58);
    expect(estimate(/^\.spooler-row-compact$/)).toBe(46);
    expect(estimate(/^\.spooler-density-compact \.spooler-row$/)).toBe(46);
  });

  it("never resets the row margin with the shorthand", () => {
    // `margin: 0` also zeroes margin-left, which silently wipes the child
    // thread indent that .spooler-row-child / .spooler-row-deep own.
    const offenders = rules()
      .filter((rule) => /\.spooler-row\b/.test(rule.selector))
      .filter((rule) => /(^|[;{\s])margin:\s*0\s*[;]?\s*$/.test(rule.body));

    expect(offenders.map((rule) => rule.selector)).toEqual([]);
  });

  it("keeps the child indent defined", () => {
    const child = rules().find((rule) => rule.selector === ".spooler-row-child");
    const deep = rules().find((rule) => rule.selector === ".spooler-row-deep");
    expect(child?.body).toMatch(/margin-left:\s*16px/);
    expect(deep?.body).toMatch(/margin-left:\s*28px/);
  });

  it("keeps the trailing time cluster on the title line, beside the title", () => {
    // The title and the trailing badges share one head row, aligned on
    // their vertical centers; the meta line is its own row beneath.
    const head = rules().find((rule) => rule.selector === ".spooler-row-head");
    expect(head?.body).toMatch(/display:\s*flex/);
    expect(head?.body).toMatch(/align-items:\s*center/);
    expect(rules().find((rule) => rule.selector === ".spooler-row-head > .spooler-row-title")?.body)
      .toMatch(/flex:\s*1 1 auto/);
  });

  it("renders spool rosters one step deeper with one straight guide", () => {
    // Members render at depth 1 for their row logic; the roster hangs one
    // stock step (48px) deeper than the bucket's own rows, with no elbow
    // tree guides — ONE straight hairline per member dropping back to the
    // section icon's axis, plus one 2px gap between members. The member
    // rules name the bucket so the bucket's own family steps (40/52px)
    // can't outbid them on source order again (that tie once silently
    // pulled the roster to 40px and its guide off the section axis).
    const members = rules().find((rule) => rule.selector === ".spooler-spool-members");
    expect(members?.body).toMatch(/padding:\s*0/);
    expect(members?.body).toMatch(/margin-top:\s*0/);
    expect(members?.body).toMatch(/border-top:\s*none/);
    expect(members?.body).toMatch(/gap:\s*2px/);
    const member = rules().find(
      (rule) =>
        rule.selector ===
        ".spooler-group-bucket .spooler-spool-member .spooler-row-child",
    );
    expect(member?.body).toMatch(/margin-left:\s*48px/);
    const deep = rules().find(
      (rule) =>
        rule.selector ===
        ".spooler-group-bucket .spooler-spool-member .spooler-row-deep",
    );
    // Member families hang nested (0.13.3): replies step to 64px so the
    // family elbow lands on the member's provider axis (64 - 7 = 57px).
    expect(deep?.body).toMatch(/margin-left:\s*64px/);
    const guides = rules().filter((rule) =>
      /\.spooler-spool-member \.spooler-row-child::(before|after)/.test(rule.selector),
    );
    expect(guides.map((rule) => rule.selector.split("::")[1])).toEqual(["before", "after"]);
    // C: the once-retired ::after returns as the roster stub — the guide
    // elbows out to each member's provider icon (33px → 57px), behind the
    // row's own paint so tubes and glyphs cover it.
    const stub = guides[1];
    expect(stub?.body).toMatch(/left:\s*-15px/);
    expect(stub?.body).toMatch(/width:\s*24px/);
    expect(stub?.body).toMatch(/top:\s*15px/);
    expect(stub?.body).toMatch(/z-index:\s*-1/);
    // The row-level roster guide is retired: the member wrapper carries the
    // line now, unbroken behind nested families (33px, bridging the 2px
    // roster gap; first starts at its top, last ends at the roster's end).
    const guide = rules().find((rule) =>
      rule.selector === ".spooler-spool-member .spooler-row-child::before",
    );
    expect(guide?.body).toMatch(/content:\s*none/);
    const wrapperGuide = rules().find(
      (rule) => rule.selector === ".spooler-spool-member::before",
    );
    expect(wrapperGuide?.body).toMatch(/left:\s*33px/);
    expect(wrapperGuide?.body).toMatch(/top:\s*-2px/);
    expect(wrapperGuide?.body).toMatch(/bottom:\s*-2px/);
    expect(wrapperGuide?.body).toMatch(/z-index:\s*-1/);
    expect(
      rules().find((rule) => rule.selector === ".spooler-spool-member:first-child::before")?.body,
    ).toMatch(/top:\s*0/);
    expect(
      rules().find((rule) => rule.selector === ".spooler-spool-member:last-child::before")?.body,
    ).toMatch(/bottom:\s*0/);
  });

  it("gives no row a person glyph or a grid inset", () => {
    // The glyph was the only reason the grid stepped in under child rows.
    expect(css).not.toContain("spooler-child-glyph");
    expect(rules().filter((rule) => /\.spooler-row-(child|deep) \.spooler-row-grid/.test(rule.selector)))
      .toEqual([]);
  });

  it("keeps compact inline padding identical to comfortable", () => {
    // Compact must compress vertically only, or the tree guides drift off
    // the text they belong to.
    const main = rules().find((rule) =>
      /\.spooler-density-compact \.spooler-row-main/.test(rule.selector),
    );
    expect(main?.body).toMatch(/padding:\s*\d+px 8px/);
  });

  it("keeps badge-row titles readable when the row is squeezed", () => {
    // The project yields first (it is the flex-shrink item), the title
    // keeps a floor, the time ellipsizes instead of overflowing, and the
    // row clips any pathological residue at the text edge.
    const project = rules()
      .filter((rule) => rule.selector === ".spooler-row-project")
      .find((rule) => /flex:/.test(rule.body));
    expect(project?.body).toMatch(/flex:\s*0 1 auto/);
    expect(project?.body).toMatch(/text-overflow:\s*ellipsis/);
    expect(rules().find((rule) => rule.selector === ".spooler-row-title-text")?.body)
      .toMatch(/min-width:\s*40px/);
    const time = rules().find((rule) => rule.selector === ".spooler-row-time");
    expect(time?.body).toMatch(/flex:\s*0 1 auto/);
    expect(time?.body).toMatch(/white-space:\s*nowrap/);
    expect(time?.body).toMatch(/text-overflow:\s*ellipsis/);
    expect(rules().find((rule) => rule.selector === ".spooler-row-title")?.body)
      .toMatch(/overflow:\s*clip/);
  });

  it("declares each row-affecting selector at most once", () => {
    const seen = new Map<string, number>();
    for (const rule of rules()) {
      if (!/\.spooler-row-main|\.spooler-row-extra/.test(rule.selector)) continue;
      seen.set(rule.selector, (seen.get(rule.selector) ?? 0) + 1);
    }
    const duplicated = [...seen].filter(([, count]) => count > 1);
    // A later duplicate silently wins by source order — that is how the
    // padding regression came back during this fix.
    expect(duplicated.map(([selector]) => selector)).toEqual([]);
  });

  it("presents one pill pip: numeral center-massed, spinner behind it", () => {
    // Both pips — the section header's and the spool card's — share the
    // same recipe: a circular 18px pill (min-width, never a stretched
    // width) that can only widen horizontally when a second digit needs
    // the room.
    for (const selector of [
      ".spooler-group-count-pip",
      ".spooler-spool-pip .spooler-spool-count",
    ]) {
      const rule = rules().find(
        (candidate) => candidate.selector === selector,
      );
      expect(rule?.body).toMatch(/min-width:\s*18px/);
      expect(rule?.body).toMatch(/height:\s*18px/);
      expect(rule?.body).toMatch(/padding-inline:\s*5px/);
      expect(rule?.body).toMatch(/border-radius:\s*999px/);
      expect(rule?.body).toMatch(/box-sizing:\s*border-box/);
      expect(rule?.body).not.toMatch(/(?<![\w-])width:\s*18px/);
      expect(rule?.body).not.toMatch(/padding:\s*[1-9]/);
    }
    // The numeral paints above the overlay spinner (it is positioned and
    // later in DOM), reads in the host's mono face so a count flip only
    // widens the pill, and trims itself to the digit's cap band so
    // centering is the ink's center of mass, not the metrics box.
    const numeral = rules().find(
      (rule) => rule.selector === ".spooler-pip-numeral",
    );
    expect(numeral?.body).toMatch(/position:\s*relative/);
    expect(numeral?.body).toMatch(/z-index:\s*1/);
    expect(numeral?.body).toMatch(/line-height:\s*1/);
    expect(numeral?.body).toMatch(/font-family:\s*var\(--font-mono/);
    expect(numeral?.body).toMatch(/text-box-trim:\s*trim-both/);
    expect(numeral?.body).toMatch(/text-box-edge:\s*cap\s+alphabetic/);
    // Spinning geometry: every spooler spinner rotates about its viewBox
    // center — a px origin (e.g. 12px 12px) resolves against the CSS box
    // rather than the 24-unit viewBox, so the rotation center lands off
    // center and the ticks orbit instead of spinning in place. Percentages
    // with transform-box: view-box hit the viewport center at any size.
    const spin = rules().find(
      (rule) => rule.selector === ".spooler-spinner [data-icon-root]",
    );
    expect(spin?.body).toMatch(/transform-box:\s*view-box/);
    expect(spin?.body).toMatch(/transform-origin:\s*50%\s+50%/);
    // The pip's spinner is pip-sized (ticks ring the numeral without
    // trading paint) and constant: it must not stretch with the pill.
    const pipIcon = rules().find(
      (rule) =>
        rule.selector.includes(
          ".spooler-spool-pip .spooler-spool-pip-status [data-icon-root]",
        ),
    );
    expect(pipIcon?.body).toMatch(/width:\s*18px/);
    expect(pipIcon?.body).toMatch(/height:\s*18px/);
    // The spool pip's spinner spans its pip exactly like the section's —
    // and centers the svg itself: bare flex content parks it up-left.
    const status = rules().find(
      (rule) =>
        rule.selector === ".spooler-spool-pip .spooler-spool-pip-status",
    );
    expect(status?.body).toMatch(/position:\s*absolute/);
    expect(status?.body).toMatch(/inset:\s*0/);
    expect(status?.body).toMatch(/display:\s*flex/);
    expect(status?.body).toMatch(/align-items:\s*center/);
    expect(status?.body).toMatch(/justify-content:\s*center/);
  });

  it("retired the stacked-deck layers under spool cards", () => {
    // The layers poked out below the card's negative bottom margin, so the
    // panel border had blank space under it; the card now sits plainly.
    expect(css).not.toContain("spooler-spool-stack-layer");
  });

  it("overlays the section status on a neutral pip that tones only by state", () => {
    const pip = rules().find((rule) =>
      rule.selector === ".spooler-group-count-pip",
    );
    // Shannon style: neutral fg tint at rest — the slab mixes are gone.
    expect(pip?.body).toMatch(/border-radius:\s*999px/);
    expect(pip?.body).toMatch(/color-mix\(in srgb, var\(--foreground\) 6%, transparent\)/);
    const status = rules().find(
      (rule) =>
        rule.selector === ".spooler-group-count-pip .spooler-group-status",
    );
    // The status spans the pip exactly: inset zero, not resized separately.
    expect(status?.body).toMatch(/position:\s*absolute/);
    expect(status?.body).toMatch(/inset:\s*0/);
    // A state may only tint WHOLE pips (:has on the overlaid status), one
    // tint per state: running green, needs-you amber, failed red.
    const tints = rules().filter((rule) =>
      rule.selector.startsWith(".spooler-group-count-pip:"),
    );
    expect(tints.map((rule) => rule.selector)).toEqual([
      ".spooler-group-count-pip:has(.spooler-dot-error)",
      ".spooler-group-count-pip:has(.spooler-dot-attention)",
      ".spooler-group-count-pip:has(.spooler-tone-running)",
    ]);
    // The spinner is success green — the same mix the WORKING badges read —
    // and does not pulse inside the pip: the numeral above it stays steady.
    const tone = rules().find(
      (rule) =>
        rule.selector === ".spooler-group-count-pip .spooler-tone-running",
    );
    expect(tone?.body).toMatch(/--success/);
    expect(tone?.body).toMatch(/animation:\s*none/);
  });

  it("right-justifies the section caption's chevron; other modes keep it leading", () => {
    // C: the section caption reads icon-first at the shallow rail — the
    // collapse chevron parks at the far end by flex order (no DOM change,
    // so the toggle keeps its aria-expanded target), while every other
    // grouping keeps the shipped leading chevron.
    const toggle = rules().find((rule) => rule.selector === ".spooler-group-toggle");
    expect(toggle?.body).toMatch(/display:\s*flex/);
    const chevron = rules().find((rule) => rule.selector === ".spooler-group-chevron");
    expect(chevron?.body).toMatch(/width:\s*14px/);
    const right = rules().find(
      (rule) => rule.selector === ".spooler-group-header-right .spooler-group-chevron",
    );
    expect(right?.body).toMatch(/order:\s*10/);
    expect(right?.body).toMatch(/margin-left:\s*auto/);
    // The relocation rides the shared chevron class — no far-right variant.
    expect(rules().filter((rule) => /spooler-group-chevron-right/.test(rule.selector)))
      .toEqual([]);
  });

  it("lays bucket boxes on one vertical rhythm, flush under the header", () => {
    const fold = rules().find(
      (rule) =>
        rule.selector ===
        ".spooler-list-sections .spooler-group > .spooler-fold > .spooler-fold-inner",
    );
    // The fold is the spacing authority: the 2px entry gap for every
    // adjacency, no top inset (the first box rides right under the rim),
    // and the column simply ends at the last entry.
    expect(fold?.body).toMatch(/flex-direction:\s*column/);
    expect(fold?.body).toMatch(/gap:\s*2px/);
    expect(fold?.body).toMatch(/padding-top:\s*0/);
    expect(fold?.body).toMatch(/padding-bottom:\s*0/);
    // A mangled merge once spliced a 999px radius in here, clipping whole
    // sections into pills when expanded (0fr hid it while collapsed).
    expect(fold?.body).not.toMatch(/border-radius|box-shadow/);
    // Neither card kind carries its own vertical margin at the bucket's top
    // level, so the rhythm can't drift between spool cards and thread cards.
    const card = rules().find(
      (rule) =>
        rule.selector === ".spooler-group-bucket .spooler-spool-card",
    );
    expect(card?.body).toMatch(/margin-block:\s*0/);
    const row = rules().find((rule) =>
      rule.selector ===
      ".spooler-group-bucket > .spooler-fold > .spooler-fold-inner > .spooler-thread-cluster > .spooler-row",
    );
    expect(row?.body).toMatch(/margin-block:\s*0/);
    // Boxed panels separate themselves: no hairline between top-level runs.
    const sep = rules().find((rule) =>
      rule.selector ===
      ".spooler-group-bucket > .spooler-fold > .spooler-fold-inner > .spooler-thread-cluster + .spooler-thread-cluster::before",
    );
    expect(sep?.body).toMatch(/content:\s*none/);
    // Member separators are gone: the flat roster separates by the same
    // 2px entry rhythm instead of hairlines inside the card.
    expect(
      rules().find(
        (rule) => rule.selector === ".spooler-spool-member + .spooler-spool-member",
      ),
    ).toBeUndefined();
    const first = rules().find(
      (rule) =>
        rule.selector ===
        ".spooler-list-sections .spooler-fold-inner > :first-child",
    );
    expect(first?.body).toMatch(/margin-top:\s*0/);
  });

  it("draws the section tree: caption-axis trunk, child elbows, member stubs", () => {
    // C: the trunk drops from the caption icon's shallow axis (15px)
    // through every bucket child, terminating at the last child's icon —
    // every segment ends at a glyph, nothing dangles.
    const trunk = rules().find((rule) =>
      rule.selector.includes("spooler-thread-cluster::after") &&
      rule.selector.includes("spooler-spool-slot::after"),
    );
    expect(trunk?.selector.split(",").map((part) => part.trim())).toEqual([
      ".spooler-group-bucket > .spooler-fold > .spooler-fold-inner > .spooler-thread-cluster::after",
      ".spooler-group-bucket > .spooler-fold > .spooler-fold-inner > .spooler-spool-slot::after",
    ]);
    expect(trunk?.body).toMatch(/left:\s*15px/);
    expect(trunk?.body).toMatch(/width:\s*1px/);
    expect(trunk?.body).toMatch(/z-index:\s*-1/);
    // Later children reach back across the fold's 2px gap; the last child
    // trims to its icon's centre (17px = 15px + the bridged gap), and an
    // only child bridges nothing.
    const bridge = rules().find(
      (rule) =>
        rule.selector ===
        ".spooler-group-bucket > .spooler-fold > .spooler-fold-inner > :not(:first-child)::after",
    );
    expect(bridge?.body).toMatch(/top:\s*-2px/);
    const trim = rules().find(
      (rule) =>
        rule.selector ===
        ".spooler-group-bucket > .spooler-fold > .spooler-fold-inner > :last-child::after",
    );
    expect(trim?.body).toMatch(/height:\s*17px/);
    const only = rules().find(
      (rule) =>
        rule.selector ===
        ".spooler-group-bucket > .spooler-fold > .spooler-fold-inner > :first-child:last-child::after",
    );
    expect(only?.body).toMatch(/height:\s*15px/);
    // Loose rows and spool headers elbow out to the shared 33px child axis.
    const rowStub = rules().find(
      (rule) =>
        rule.selector ===
        ".spooler-group-bucket > .spooler-fold > .spooler-fold-inner > .spooler-thread-cluster > .spooler-row-root::before",
    );
    expect(rowStub?.body).toMatch(/left:\s*-9px/);
    expect(rowStub?.body).toMatch(/width:\s*18px/);
    expect(rowStub?.body).toMatch(/top:\s*15px/);
    const cardStub = rules().find(
      (rule) => rule.selector === ".spooler-group-bucket .spooler-spool-card::before",
    );
    expect(cardStub?.body).toMatch(/left:\s*15px/);
    expect(cardStub?.body).toMatch(/top:\s*15px/);
    expect(cardStub?.body).toMatch(/width:\s*18px/);
    // The negative layers stay local to each child (no sinking behind the
    // list's own surfaces), and compact rows pull the icon meeting points
    // up with the gutter.
    const isolate = rules().find((rule) =>
      rule.selector.includes("> .spooler-thread-cluster,") &&
      rule.selector.endsWith(" > .spooler-spool-slot"),
    );
    expect(isolate?.body).toMatch(/isolation:\s*isolate/);
    expect(
      rules().filter((rule) =>
        /spooler-row-compact\.spooler-row-(root|child)::(before|after)$/.test(rule.selector),
      ).length,
    ).toBe(2); // loose-row stub + member stub compact overrides
  });

  it("paints only with host tokens — no literal colours", () => {
    // bb owns the palette. No hex, rgb or hsl literals anywhere; tones
    // resolve through --success/--warning/--destructive/--timeline-accent
    // and their mixes.
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).toContain("var(--timeline-accent)");
    expect(css).toContain("var(--pr-merged");
    for (const banned of [/\brgb\(/, /\brgba\(/, /\bhsl\(/, /\bhsla\(/]) {
      expect(banned.test(css)).toBe(false);
    }
    // Retired fallback hooks never come back.
    expect(rules().filter((rule) => /var\(--[a-z0-9-]+,\s*#/.test(rule.body)))
      .toEqual([]);
  });

  it("sizes type through the typography tokens only", () => {
    // 9–10.5px reads as --text-2xs, 11–12.5px as --text-xs, 13–14px as
    // --text-sm; nothing may hard-code a pixel or rem font size.
    expect(css).not.toMatch(/font-size:\s*[0-9.]/);
    for (const token of ["var(--text-2xs)", "var(--text-xs)", "var(--text-sm)"]) {
      expect(css).toContain(`font-size: ${token}`);
    }
  });

  it("ranks weight in three steps", () => {
    // 400 default, 500 needs-you/failed, 600 unread/done — no other stems.
    const weights = [...css.matchAll(/font-weight:\s*([a-z0-9]+)/g)].map(
      (m) => m[1],
    );
    for (const weight of weights) {
      expect(["inherit", "400", "500", "600"]).toContain(weight);
    }
  });

  it("retires the redesign's replaced surfaces outright", () => {
    for (const gone of [
      "spooler-row-grid",
      "spooler-row-status-badge",
      "spooler-model-chip",
      "spooler-thinking-chip",
      "spooler-section-chip",
      "spooler-host-chip",
      "spooler-branch-btn",
      "spooler-kids-pill",
      "spooler-kids-line",
      "spooler-face",
      "spooler-row-actions",
      "spooler-row-extra",
      "spooler-spool-emoji",
      "spooler-spool-grid",
      "spooler-spool-badge",
      "spooler-spool-rollup",
      "spooler-settings-swatch",
      "spooler-settings-colorstrip",
      "spooler-menu-swatch",
      "spooler-chip-iconic",
      // v2 retired the panel's own header and provider icon: the row's
      // header carries them, so nothing duplicates inside the details.
      "spooler-details-head",
      "spooler-details-head-meta",
      "spooler-details-provider-icon",
    ]) {
      expect(css.includes(gone)).toBe(false);
    }
    expect(css.includes("spooler-status-word {")).toBe(false);
    expect(css.includes("spooler-status-word.")).toBe(false);
    expect(rules().filter((rule) =>
      /(^|\s)\.spooler-provider-icon\b/.test(rule.selector),
    )).toEqual([]);
    expect(rules().find((rule) => rule.selector === ".spooler-row-provider")).toBeTruthy();
  });

  it("lays the appended details flush beneath the header tube", () => {
    // The panel hugs the icon rail (the old 42px text-column indent is
    // retired), members' panels ride one roster step deeper, and the goal
    // packs at the tail size token with a THREE-line clamp.
    const panel = rules().find((rule) => rule.selector === ".spooler-row-details");
    expect(panel?.body).toMatch(/margin:\s*0 0 6px/);
    expect(panel?.body).toMatch(/border-radius:\s*0 0 8px 8px/);
    expect(rules().find((rule) => rule.selector === ".spooler-row-details-sep")?.body)
      .toMatch(/margin:\s*0 -12px 10px/);
    const goal = rules().find((rule) => rule.selector === ".spooler-details-goal");
    expect(goal?.body).toMatch(/-webkit-line-clamp:\s*3/);
    expect(goal?.body).toMatch(/line-clamp:\s*3/);
    expect(goal?.body).toMatch(/font-size:\s*var\(--text-2xs\)/);
    expect(rules().find((rule) => rule.selector === ".spooler-row-toggle")?.body)
      .toMatch(/place-items:\s*center/);
    expect(rules().find((rule) =>
      rule.selector === ".spooler-row-open > .spooler-row-main .spooler-row-toggle [data-icon-root]")?.body)
      .toMatch(/rotate\(180deg\)/);
    // The peek card is retired everywhere, styles included.
    expect(css).not.toContain("spooler-hover-card");
  });

  it("menus scroll only under the measured viewport clamp", () => {
    // No baked-in max-height: the vertical fit is measured by SpoolerMenu
    // (shift-up first); the scrollbar arrives only with the scroll class.
    const menu = rules().find((rule) => rule.selector === ".spooler-menu");
    expect(menu?.body).not.toMatch(/max-height/);
    expect(menu?.body).not.toMatch(/overflow-y/);
    const scroll = rules().find(
      (rule) => rule.selector === ".spooler-menu.spooler-menu-scroll",
    );
    expect(scroll?.body).toMatch(/overflow-y:\s*auto/);
  });

  it("keeps the stylesheet brace-balanced", () => {
    // Unbalanced braces turn the following selector into a nested rule in
    // browsers that support CSS nesting, silently firing its declarations
    // at the previous rule's targets. Assert every open brace closes.
    const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
    expect([...stripped].filter((ch) => ch === "{").length).toBe(
      [...stripped].filter((ch) => ch === "}").length,
    );
  });

  it("headers are sticky one-line captions on the sidebar", () => {
    const header = rules().find((candidate) => candidate.selector === ".spooler-group-header");
    expect(header?.body).toMatch(/height:\s*28px/);
    expect(header?.body).toMatch(/background:\s*var\(--sidebar/);
    expect(header?.body).toMatch(/z-index:\s*10/);
    // Pills live at the caption's right end and only render when a count
    // is above zero; no dot, no pill otherwise.
    const pills = rules().find((rule) => rule.selector === ".spooler-group-pills");
    expect(pills?.body).toMatch(/margin-left:\s*auto/);
    const failed = rules().find((rule) => rule.selector === ".spooler-group-pill-failed");
    expect(failed?.body).toMatch(/--surface-destructive/);
    const needs = rules().find((rule) => rule.selector === ".spooler-group-pill-needs");
    expect(needs?.body).toMatch(/--surface-attention/);
    const working = rules().find((rule) => rule.selector === ".spooler-group-pill-working");
    expect(working?.body).toMatch(/--success-foreground/);
    // The section colour dot is retired.
    expect(rules().filter((rule) => /\.spooler-sec-dot\b/.test(rule.selector)))
      .toEqual([]);
  });

  it("indents the bucket flat with no section colour anywhere", () => {
    // Colours are retired: no --spooler-sec-* variables, no dot rule.
    expect(css).not.toMatch(/--spooler-sec-[a-z]/);
    expect(rules().filter((rule) => /\.spooler-sec-dot\b/.test(rule.selector)))
      .toEqual([]);
    expect(css).not.toContain("spooler-sec-fg");
    expect(css).not.toContain("spooler-group-colored");
    const row = rules().find(
      (rule) => rule.selector === ":where(.spooler-group-bucket) .spooler-row",
    );
    expect(row).toBeTruthy();
    expect(row?.body).toMatch(/margin-left:\s*24px/);
  });

  it("pins the whole Active station and offsets the group headers beneath it", () => {
    // The overlay is bar + cards together: the station carries the sticky,
    // its measured height lands in --spooler-active-overlap, and that
    // custom property is what every other group header sticks beneath —
    // so the overlay can wrap or fold without anything drifting.
    const station = rules().find((rule) => rule.selector === ".spooler-active-station");
    expect(station?.body).toMatch(/position:\s*sticky/);
    expect(station?.body).toMatch(/top:\s*0/);
    expect(station?.body).toMatch(/z-index:\s*2/);
    expect(station?.body).toMatch(/flex-direction:\s*column/);
    const header = rules().find((rule) => rule.selector === ".spooler-group-header");
    expect(header?.body).toMatch(/top:\s*var\(--spooler-active-overlap, 0px\)/);
    const bar = rules().find((rule) => rule.selector === ".spooler-active-bar");
    expect(bar?.body).toMatch(/min-height:\s*var\(--spooler-active-bar-h\)/);
    // No double rim: the bar's old border-bottom moved to the station.
    expect(bar?.body).not.toMatch(/border-bottom/);
    expect(station?.body).toMatch(/border-bottom:\s*1px solid var\(--border\)/);
  });

  it("keeps the collapsed filter header one widget beyond the search row", () => {
    // Collapsed hides the filter INPUT: the Grouping widget anchors the
    // row's left edge and the auto margin right-justifies the toggle
    // chevron; expanded, the input's flex basis makes that margin a no-op.
    const row = rules().find((rule) => rule.selector === ".spooler-search-row");
    expect(row?.body).toMatch(/display:\s*flex/);
    const search = rules().find(
      (rule) => rule.selector === ".spooler-search-row .spooler-search",
    );
    expect(search?.body).toMatch(/flex:\s*1 1 auto/);
    expect(search?.body).toMatch(/min-width:\s*0/);
    const toggle = rules().find((rule) => rule.selector === ".spooler-filters-toggle");
    expect(toggle?.body).toMatch(/flex:\s*none/);
    expect(toggle?.body).toMatch(/margin-left:\s*auto/);
    const mini = rules().find((rule) => rule.selector === ".spooler-filters-mini");
    expect(mini?.body).toMatch(/flex:\s*none/);
  });
});
