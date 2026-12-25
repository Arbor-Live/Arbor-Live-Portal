import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DEFAULT_PATCH_PLAN, allocateEventPatch, fileStem } from "@arbor/show-file";
import type { RiderInputChannel } from "@arbor/rider-document";
import { GLOSSARY } from "./glossary";
import { LearnModeProvider, Term, TermLabel } from "./learn-mode";
import { SignalFlowView } from "./signal-flow-view";

const input = (
  p: Partial<RiderInputChannel> & Pick<RiderInputChannel, "id" | "channel" | "source">,
): RiderInputChannel => ({
  inputType: "mic",
  stand: "tall_boom",
  phantom: false,
  providedBy: "arbor",
  ...p,
});

const allocation = allocateEventPatch(
  [
    {
      bandName: "Openers",
      fileStem: fileStem("Openers"),
      role: "support" as const,
      inputs: [
        input({ id: "v", channel: 1, source: "Lead Vox", sourceKey: "vox.lead" }),
        input({ id: "kick", channel: 2, source: "Kick", sourceKey: "drum.kick" }),
        input({ id: "sn", channel: 3, source: "Snare", sourceKey: "drum.snare.top" }),
        input({ id: "k", channel: 4, source: "Nord", sourceKey: "keys", stereo: true, inputType: "di" }),
      ],
      monitorMixes: [{ id: "m1", mixNumber: 1, label: "Vocals", type: "wedge" as const, sends: 1 }],
    },
  ],
  DEFAULT_PATCH_PLAN,
);

/** Visible text, tags stripped. */
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

const render = (selectedKey: string | null) =>
  renderToStaticMarkup(
    <SignalFlowView allocation={allocation} plan={DEFAULT_PATCH_PLAN} selectedKey={selectedKey} onSelect={() => {}} />,
  );

const stages = (html: string) => [...html.matchAll(/data-stage="([^"]+)"/g)].map((match) => match[1]);

describe("SignalFlowView", () => {
  it("shows the night rig and the furniture with nothing picked", () => {
    const html = render(null);
    expect(html).toContain('data-testid="signal-flow"');
    expect(stages(html)).toEqual(["stage", "snakes", "link", "desk", "faders", "outputs", "scenes", "talkback", "usb"]);
    const visible = text(html);
    expect(visible).toContain("Snake A · ");
    expect(visible).toContain("Main L/R · box A out 7+8");
    expect(visible).toContain("Ch 40");
    expect(visible).toContain("AUX 1 · ch 41");
    expect(visible).toContain("Follow a channel");
  });

  it("walks a vocal from the band's name to its fader, inserts and outputs", () => {
    const html = render("vox.lead#0");
    expect(stages(html)).toEqual(["source", "stagebox", "link", "strip", "processing", "faders", "outputs", "scenes"]);
    const visible = text(html);
    expect(visible).toContain("Lead Vox · Openers");
    expect(visible).toContain("PCORR + DE-S2");
    expect(visible).toMatch(/Page 1 · fader \d+/);
    expect(visible).toContain("Wedge");
    expect(visible).toContain("Vocal reverb · bus 13");
  });

  it("shows a drum ridden from the Drums DCA, gated, with no inserts", () => {
    const visible = text(render("drum.snare.top#0"));
    expect(visible).toContain("Via Drums");
    expect(visible).toContain("Clean strip");
    expect(visible).toContain("Plate reverb · bus 14");
    expect(visible).not.toContain("Vocal reverb");
  });

  it("shows both sockets of a stereo pair", () => {
    const keys = allocation.ports.find((port) => port.rowKey === "keys#0")!;
    expect(text(render("keys#0"))).toContain(`Socket ${keys.port}–${keys.port + 1}`);
  });
});

describe("learn mode", () => {
  it("renders a term as plain text when off", () => {
    const html = renderToStaticMarkup(<Term id="dca">DCA</Term>);
    expect(html).toBe("DCA");
  });

  it("underlines a term and makes it explain itself when on", () => {
    const html = renderToStaticMarkup(
      <LearnModeProvider defaultOn>
        <Term id="dca" />
      </LearnModeProvider>,
    );
    expect(html).toContain('data-term="dca"');
    expect(html).toContain(GLOSSARY.dca.term);
  });

  it("never puts the explaining button inside a field's label", () => {
    const html = renderToStaticMarkup(
      <LearnModeProvider defaultOn>
        <TermLabel htmlFor="socket" term="socket">
          Socket
        </TermLabel>
      </LearnModeProvider>,
    );
    expect(html).toMatch(/<label[^>]*for="socket"[^>]*>Socket<\/label>/);
    expect(html).toContain('data-term="socket"');
  });

  it("keeps every definition short", () => {
    for (const entry of Object.values(GLOSSARY)) {
      expect(entry.definition.length).toBeLessThanOrEqual(240);
      expect(entry.term.length).toBeGreaterThan(0);
    }
  });
});
