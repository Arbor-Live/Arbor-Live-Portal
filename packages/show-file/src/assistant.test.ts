import { describe, expect, it } from "vitest";
import type { RiderInputChannel } from "@arbor/rider-document";
import {
  DEFAULT_PATCH_PLAN,
  allocateEventPatch,
  applyPatchEdits,
  buildAssistantContext,
  fileStem,
  findChannel,
  opsFromAssistant,
  parseAssistantResponse,
  parseQuickCommand,
  portForRow,
  type ShowBandInput,
} from "./index";

function input(
  partial: Partial<RiderInputChannel> & Pick<RiderInputChannel, "id" | "channel" | "source">,
): RiderInputChannel {
  return { inputType: "mic", stand: "tall_boom", phantom: false, providedBy: "arbor", ...partial };
}
const band = (name: string, role: ShowBandInput["role"], inputs: RiderInputChannel[]): ShowBandInput => ({
  bandName: name,
  fileStem: fileStem(name),
  role,
  inputs,
});

const bands = [
  band("Openers", "support", [
    input({ id: "o1", channel: 1, source: "Sam", sourceKey: "vox.lead" }),
    input({ id: "o2", channel: 2, source: "Kick", sourceKey: "drum.kick" }),
    input({ id: "o3", channel: 3, source: "Keys", sourceKey: "keys", stereo: true }),
  ]),
  band("Headliners", "headliner", [
    input({ id: "h1", channel: 1, source: "Maya", sourceKey: "vox.lead" }),
    input({ id: "h2", channel: 2, source: "Kick", sourceKey: "drum.kick" }),
    input({ id: "h3", channel: 3, source: "Acoustic", sourceKey: "gtr.acoustic" }),
  ]),
];
const allocation = allocateEventPatch(bands, DEFAULT_PATCH_PLAN);
let n = 0;
const newId = () => `id${++n}`;
const quick = (text: string) => parseQuickCommand(text, allocation, newId);

describe("quick commands", () => {
  it("finds channels by desk name, rider name, strip or socket", () => {
    expect(findChannel(allocation, "the kick")?.rowKey).toBe("drum.kick#0");
    expect(findChannel(allocation, "Maya")?.rowKey).toBe("vox.lead#0");
    expect(findChannel(allocation, "ch 1")?.rowKey).toBe("vox.lead#0");
    expect(findChannel(allocation, "socket 2")?.rowKey).toBe(portForRow(allocation, findChannel(allocation, "socket 2")!.rowKey)!.rowKey);
    expect(findChannel(allocation, "nonsense")).toBeUndefined();
  });

  it("renames", () => {
    expect(quick("rename Maya to Lead Vox")).toEqual([{ type: "rename", key: "vox.lead#0", name: "Lead Vox" }]);
    expect(quick('call the kick "Kick In"')).toEqual([{ type: "rename", key: "drum.kick#0", name: "Kick In" }]);
  });

  it("moves to a socket, including box B and absolute sockets", () => {
    expect(quick("move kick to 16")).toEqual([{ type: "move", key: "drum.kick#0", snake: "A", port: 16 }]);
    expect(quick("kick to 16")).toEqual([{ type: "move", key: "drum.kick#0", snake: "A", port: 16 }]);
    const two = allocateEventPatch(bands, { secondSnake: true });
    const quickTwo = (text: string) => parseQuickCommand(text, two, newId);
    expect(quickTwo("put the kick on snake B 3")).toEqual([{ type: "move", key: "drum.kick#0", snake: "B", port: 3 }]);
    expect(quickTwo("move kick to A.23")).toEqual([{ type: "move", key: "drum.kick#0", snake: "B", port: 7 }]);
    // With one box out there is no snake B to move to.
    expect(quick("put the kick on snake B 3")).toBeNull();
  });

  it("sets width, 48V, group and snakes", () => {
    expect(quick("make keys mono")).toEqual([{ type: "setStereo", key: "keys#0", stereo: false }]);
    expect(quick("keys mono")).toEqual([{ type: "setStereo", key: "keys#0", stereo: false }]);
    expect(quick("48v on acoustic")).toEqual([{ type: "setPhantom", key: "gtr.acoustic#0", phantom: true }]);
    expect(quick("move acoustic into the keys dca")).toEqual([{ type: "setGroup", key: "gtr.acoustic#0", group: "keys" }]);
    expect(quick("two snakes")).toEqual([{ type: "setSecondSnake", on: true }]);
    expect(quick("one snake")).toEqual([{ type: "setSecondSnake", on: false }]);
    expect(quick("drop acoustic")).toEqual([{ type: "remove", key: "gtr.acoustic#0" }]);
  });

  it("adds a preset write-in, optionally on a socket", () => {
    const ops = quick("add a host mic on 16")!;
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({
      type: "addCustom",
      input: { name: "Host mic", sourceKey: "vox.mc" },
      at: { snake: "A", port: 16 },
    });
    const id = (ops[0] as { input: { id: string } }).input.id;
    const plan = applyPatchEdits(DEFAULT_PATCH_PLAN, ops, (p) => allocateEventPatch(bands, p));
    const after = allocateEventPatch(bands, plan);
    expect(portForRow(after, `custom:${id}`)!.port).toBe(16);
    // Nothing else moved to make room.
    for (const port of allocation.ports.filter((p) => p.used && p.strip !== null)) {
      expect(portForRow(after, port.rowKey)!.port).toBe(port.port);
    }
  });

  it("only takes a channel off by its exact name", () => {
    expect(quick("drop the kick")).toEqual([{ type: "remove", key: "drum.kick#0" }]);
    expect(quick("cut the kick low end")).toBeNull();
    expect(quick("drop the kick to 16")).toBeNull();
    expect(quick("remove keys from the melody dca")).toBeNull();
  });

  it("does not swallow the first letter of an input that starts with a", () => {
    expect(quick("add audience mic")![0]).toMatchObject({ type: "addCustom", input: { name: "Crowd mic" } });
  });

  it.each([
    "48v on all vocals except Maya",
    "48v on acoustic guitar",
    "48v on kick",
    "send maya to monitor 2",
    "send maya to bus 13",
    "put maya on fader 3",
    "put kick on dca 2",
    "move kick to 16 and keys to 15",
    "add a host mic for Openers only",
    "add two host mics",
    "add a host mic on page 2",
    "add a DJ on snake B",
  ])("never guesses: %s", (text) => {
    expect(quick(text)).toBeNull();
  });

  it("keeps both boxes when the bill needs them", () => {
    const wide = allocateEventPatch(
      [
        band(
          "Big band",
          "headliner",
          Array.from({ length: 20 }, (_, i) =>
            input({ id: `w${i}`, channel: i + 1, source: `Horn ${i + 1}`, sourceKey: "wind.sax.tenor" }),
          ),
        ),
      ],
      { secondSnake: true },
    );
    expect(wide.fitsOneBox).toBe(false);
    expect(parseQuickCommand("one snake", wide, newId)).toBeNull();
    const context = buildAssistantContext(wide, { secondSnake: true });
    expect(opsFromAssistant([{ type: "setSecondSnake", on: false }], context, newId).ops).toEqual([]);
  });

  it("does not match every phrase to a name written in another script", () => {
    const night = allocateEventPatch(
      [band("Kaze", "headliner", [input({ id: "k1", channel: 1, source: "ボーカル", sourceKey: "vox.lead" })])],
      DEFAULT_PATCH_PLAN,
    );
    expect(findChannel(night, "kick")).toBeUndefined();
    expect(findChannel(night, "ボーカル")?.rowKey).toBe("vox.lead#0");
  });

  it("hands anything else to the model", () => {
    expect(quick("name the vocals after the singers")).toBeNull();
    expect(quick("add a theremin")).toBeNull();
    expect(quick("rename nobody to x")).toBeNull();
  });
});

describe("model replies", () => {
  const context = buildAssistantContext(allocation, DEFAULT_PATCH_PLAN);

  it("describes the patch by key", () => {
    expect(context.channels.map((c) => c.key)).toContain("vox.lead#0");
    expect(context.bands.map((b) => b.name)).toEqual(["Openers", "Headliners"]);
    expect(context.channels.find((c) => c.key === "vox.lead#0")!.riderNames).toEqual({
      [fileStem("Openers")]: "Sam",
      [fileStem("Headliners")]: "Maya",
    });
  });

  it("parses a fenced JSON reply", () => {
    const body = {
      choices: [{ message: { content: '```json\n{"reply":"Done.","ops":[{"type":"repack"}]}\n```' } }],
    };
    expect(parseAssistantResponse(body)).toEqual({ reply: "Done.", ops: [{ type: "repack" }] });
  });

  it("keeps valid ops, drops unknown channels and bad values, and wires new write-ins", () => {
    const { ops, dropped } = opsFromAssistant(
      [
        { type: "rename", key: "vox.lead#0", name: "Maya / Sam" },
        { type: "rename", key: "made.up#0", name: "x" },
        { type: "move", key: "drum.kick#0", snake: "C", port: 4 },
        { type: "setColor", key: "drum.kick#0", color: 42 },
        { type: "addCustom", name: "Host", sourceKey: "vox.mc" },
        { type: "move", key: "new:1", snake: "A", port: 16 },
        { type: "explode" },
      ],
      context,
      () => "fresh",
    );
    expect(ops).toEqual([
      { type: "rename", key: "vox.lead#0", name: "Maya / Sam" },
      {
        type: "addCustom",
        input: { id: "fresh", name: "Host", sourceKey: "vox.mc" },
        at: { snake: "A", port: 16 },
      },
    ]);
    expect(dropped).toHaveLength(4);
  });

  it("refuses what the rig can't do, and never moves the wrong write-in", () => {
    const { ops, dropped } = opsFromAssistant(
      [
        { type: "setPhantom", key: "drum.kick#0", phantom: true },
        { type: "move", key: "keys#0", snake: "B", port: 1 },
        { type: "addCustom", name: "" },
        { type: "addCustom", name: "Choir", bands: ["nope"] },
        { type: "addCustom", name: "Host" },
        { type: "move", key: "new:1", snake: "A", port: 16 },
        { type: "move", key: "new:2", snake: "A", port: 15 },
      ],
      context,
      () => "fresh",
    );
    expect(ops).toEqual([{ type: "addCustom", input: { id: "fresh", name: "Host" } }]);
    expect(dropped).toHaveLength(6);
    // Turning the second snake on first makes box B fair game.
    expect(
      opsFromAssistant(
        [
          { type: "setSecondSnake", on: true },
          { type: "move", key: "keys#0", snake: "B", port: 1 },
        ],
        context,
        () => "fresh",
      ).ops,
    ).toHaveLength(2);
  });
});
