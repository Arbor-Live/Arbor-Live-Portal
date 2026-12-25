"use client";

import { Fragment, useMemo, useState, type ReactNode } from "react";
import { ArrowUUpLeftIcon } from "@phosphor-icons/react";
import {
  channelSignalPath,
  deskGroupLabel,
  nightSignalOverview,
  wingColorHex,
  type ChannelSignalPath,
  type EventPatchAllocation,
  type FaderSpot,
  type NightSignalOverview,
  type PatchPlan,
  type SignalRig,
  type SignalOutput,
} from "@arbor/show-file";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { SearchableSelect } from "@/components/inventory/searchable-select";
import { Term } from "@/components/events/show-file-studio/learn-mode";
import { cn } from "@/lib/utils";

/**
 * Signal flow: where the sound goes. With a channel picked, its path from the
 * band's mic to the PA and the monitors, one step per card; with none, the
 * night's whole rig. Every value comes from the allocation (`signal-flow.ts`),
 * so it is the same patch the download writes. Click a step to have it
 * explained in plain words.
 */
export function SignalFlowView({
  allocation,
  plan,
  wing = true,
  rig,
  selectedKey,
  onSelect,
}: {
  allocation: EventPatchAllocation;
  plan: PatchPlan;
  /** Whether the desk picked in the toolbar is the WING, which this view describes. */
  wing?: boolean;
  /** What the starting file changes, when the show builds on a house file. */
  rig?: SignalRig;
  selectedKey: string | null;
  onSelect: (key: string | null) => void;
}) {
  const night = useMemo(() => nightSignalOverview(allocation, plan, rig), [allocation, plan, rig]);
  const path = useMemo(
    () => (selectedKey ? channelSignalPath(allocation, plan, selectedKey, rig) : null),
    [allocation, plan, selectedKey, rig],
  );
  const options = useMemo(
    () =>
      night.channels.map((channel) => ({
        value: channel.rowKey,
        label: `${channel.strip} · ${channel.label}`,
        description: deskGroupLabel(channel.groupId),
      })),
    [night.channels],
  );

  return (
    <div className="@container space-y-3" data-testid="signal-flow">
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-0 flex-1 space-y-1.5 sm:max-w-72">
          <Label htmlFor="signal-flow-channel">Follow a channel</Label>
          <SearchableSelect
            id="signal-flow-channel"
            value={path ? path.rowKey : ""}
            options={options}
            placeholder="Search channels"
            emptyLabel="Pick a channel"
            onChange={(value) => onSelect(value || null)}
          />
        </div>
        {path ? (
          <Button type="button" variant="ghost" size="sm" onClick={() => onSelect(null)}>
            <ArrowUUpLeftIcon />
            The whole night
          </Button>
        ) : null}
      </div>
      {!wing ? (
        <p className="border border-status-blue-500/40 bg-status-blue-500/10 px-3 py-2 text-sm text-status-blue-700 dark:text-status-blue-200">
          This shows the night on the WING. The desk you picked patches the same sockets, but its own processing,
          faders and effects differ.
        </p>
      ) : null}
      {path ? <ChannelFlow key={path.rowKey} path={path} /> : <NightFlow night={night} />}
    </div>
  );
}

type Stage = {
  id: string;
  eyebrow: string;
  title: string;
  lines?: ReactNode[];
  flags?: Flag[];
  /** WING colour for the card's top rail. */
  color?: number;
  explain: ReactNode;
};

type Flag = { label: string; tone: "on" | "off" | "warm" | "plain" };

const CAPTURE_LABEL: Record<string, string> = {
  mic: "Mic",
  di: "DI",
  line: "Line",
  wireless: "Wireless",
  playback: "Playback",
};

function ChannelFlow({ path }: { path: ChannelSignalPath }) {
  const [active, setActive] = useState<string | null>(null);
  const stages = channelStages(path);
  return (
    <div className="space-y-3">
      <p className="text-sm">
        <span className="font-medium">{path.label}</span>
        <span className="text-muted-foreground">
          {" "}
          · from the stage to the PA and the monitors. Click a step to see what it does.
        </span>
      </p>
      <Lane title="On stage, then down the cable" stages={stages.stage} active={active} onActivate={setActive} />
      <Lane title="On the desk, then out" stages={stages.desk} active={active} onActivate={setActive} />
      <Lane title="Scenes" stages={[stages.scenes]} active={active} onActivate={setActive} />
    </div>
  );
}

function NightFlow({ night }: { night: NightSignalOverview }) {
  const [active, setActive] = useState<string | null>(null);
  const stages = nightStages(night);
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Tonight’s rig, from the stage to the PA. Click a step to see what it does, or pick a channel above to follow
        its path.
      </p>
      <Lane title="On stage, then down the cable" stages={stages.stage} active={active} onActivate={setActive} />
      <Lane title="On the desk, then out" stages={stages.desk} active={active} onActivate={setActive} />
      <Lane title="Scenes" stages={[stages.scenes]} active={active} onActivate={setActive} />
      <Lane title="Always there" stages={stages.furniture} active={active} onActivate={setActive} joined={false} />
    </div>
  );
}

function Lane({
  title,
  stages,
  active,
  onActivate,
  joined = true,
}: {
  title: string;
  stages: Stage[];
  active: string | null;
  onActivate: (id: string | null) => void;
  /** Draw arrows between the cards (a signal path); off for unrelated cards. */
  joined?: boolean;
}) {
  return (
    <section className="space-y-1.5">
      <h3 className="text-2xs font-semibold tracking-wide text-muted-foreground uppercase">{title}</h3>
      <ol className={cn("flex flex-col @2xl:flex-row @2xl:flex-wrap @2xl:items-stretch", !joined && "gap-2")}>
        {stages.map((stage, index) => (
          <Fragment key={stage.id}>
            {/* A real basis (not 0) so the full-width explanation wraps to its own row. */}
            <li className="flex min-w-0 flex-col @2xl:shrink @2xl:grow @2xl:basis-20 @2xl:flex-row">
              {joined && index > 0 ? <Connector /> : null}
              <StageCard
                stage={stage}
                active={active === stage.id}
                onClick={() => onActivate(active === stage.id ? null : stage.id)}
              />
            </li>
            {/* Under its own card in a column, under the whole row when the steps run across. */}
            {active === stage.id ? (
              <li className={cn("@2xl:order-last @2xl:basis-full", joined && "pt-2")}>
                <Explanation stage={stage} />
              </li>
            ) : null}
          </Fragment>
        ))}
      </ol>
    </section>
  );
}

/** An arrow between two steps: down on a narrow column, right on a wide one. */
function Connector() {
  return (
    <span aria-hidden className="flex shrink-0 items-center justify-center py-0.5 text-muted-foreground @2xl:w-5 @2xl:py-0">
      <svg viewBox="0 0 12 20" className="h-4 w-3 @2xl:hidden">
        <path d="M6 0v17M2 13l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" />
      </svg>
      <svg viewBox="0 0 20 12" className="hidden h-3 w-5 @2xl:block">
        <path d="M0 6h17M13 2l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.5" />
      </svg>
    </span>
  );
}

function StageCard({ stage, active, onClick }: { stage: Stage; active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={active}
      data-testid="signal-flow-stage"
      data-stage={stage.id}
      className={cn(
        "relative flex min-w-0 flex-1 flex-col gap-1 overflow-hidden border bg-card px-3 pt-2.5 pb-2 text-left transition-colors hover:bg-muted/40",
        active && "ring-2 ring-primary ring-offset-1 ring-offset-background",
      )}
    >
      {stage.color !== undefined ? (
        <span className="absolute inset-x-0 top-0 h-1" style={{ backgroundColor: wingColorHex(stage.color) }} aria-hidden />
      ) : null}
      <span className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">{stage.eyebrow}</span>
      <span className="truncate text-sm font-semibold">{stage.title}</span>
      {stage.lines && stage.lines.length > 0 ? (
        <span className="flex flex-col gap-0.5 text-xs text-muted-foreground">
          {stage.lines.map((line, index) => (
            <span key={index} className="truncate">
              {line}
            </span>
          ))}
        </span>
      ) : null}
      {stage.flags && stage.flags.length > 0 ? (
        <span className="flex flex-wrap gap-1">
          {stage.flags.map((flag) => (
            <FlagChip key={flag.label} flag={flag} />
          ))}
        </span>
      ) : null}
    </button>
  );
}

function FlagChip({ flag }: { flag: Flag }) {
  return (
    <span
      className={cn(
        "rounded-md px-1 text-3xs font-semibold",
        flag.tone === "on" && "bg-status-emerald-500/15 text-status-emerald-700 dark:text-status-emerald-500",
        flag.tone === "off" && "bg-muted text-muted-foreground line-through",
        flag.tone === "warm" && "bg-status-rose-500/15 text-status-rose-700 dark:text-status-rose-500",
        flag.tone === "plain" && "bg-muted text-muted-foreground",
      )}
    >
      {flag.label}
    </span>
  );
}

function Explanation({ stage }: { stage: Stage }) {
  return (
    <div className="border border-dashed px-3 py-2.5 text-sm" data-testid="signal-flow-explain">
      <p className="text-2xs font-semibold tracking-wide text-muted-foreground uppercase">{stage.eyebrow}</p>
      <p>{stage.explain}</p>
    </div>
  );
}

// —— copy helpers ————————————————————————————————————————————————

const fader = (spot: FaderSpot) => `page ${spot.page}, fader ${spot.fader}`;

function outputText(outputs: SignalOutput[]): string {
  if (outputs.length === 0) return "no output left";
  const snake = outputs[0]!.snake;
  return `box ${snake} out ${outputs.map((output) => output.outputLabel).join("+")}`;
}

function list(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** At most `max` lines, then "+n more". */
function capped(lines: string[], max: number, more: (n: number) => string): string[] {
  return lines.length <= max ? lines : [...lines.slice(0, max - 1), more(lines.length - max + 1)];
}

function channelStages(path: ChannelSignalPath): { stage: Stage[]; desk: Stage[]; scenes: Stage } {
  const { source, stageBox, link, strip, processing, control, outputs, scenes } = path;
  const captures = [...new Set(source.perBand.map((entry) => entry.capture).filter(Boolean))] as string[];
  const socket = stageBox.rightPortLabel ? `${stageBox.portLabel}–${stageBox.rightPortLabel}` : stageBox.portLabel;
  const sameName = new Set(source.perBand.map((entry) => entry.name)).size === 1;

  const sourceStage: Stage = {
    id: "source",
    eyebrow: "Source",
    title: source.perBand[0]?.name ?? path.label,
    lines: capped(
      source.perBand.map((entry) => `${entry.name} · ${entry.bandName}`),
      3,
      (n) => `+${n} more bands`,
    ),
    flags: captures.map((capture) => ({ label: CAPTURE_LABEL[capture] ?? capture, tone: "plain" as const })),
    explain: path.custom ? (
      <>
        A <Term id="writeIn">write-in</Term>: no rider lists it, the crew added it. It patches like any other input.
      </>
    ) : (
      <>
        What makes the sound
        {captures.includes("di") && captures.includes("mic") ? (
          <>
            , on a mic or a <Term id="di">DI</Term> depending on the band
          </>
        ) : captures.includes("di") ? (
          <>
            , captured through a <Term id="di">DI</Term>
          </>
        ) : captures.includes("mic") ? (
          ", on a mic"
        ) : (
          ""
        )}
        .{" "}
        {source.perBand.length > 1
          ? sameName
            ? `${list(source.perBand.map((entry) => entry.bandName))} all use it.`
            : `Each band names it its own way (${list(source.perBand.map((entry) => `${entry.bandName}: ${entry.name}`))}), but it is one input all night.`
          : `Only ${source.perBand[0]?.bandName ?? "one band"} uses it.`}
      </>
    ),
  };

  const stageBoxStage: Stage = {
    id: "stagebox",
    eyebrow: stageBox.snakeLabel,
    title: `Socket ${socket}`,
    flags: [
      ...(stageBox.stereo ? [{ label: "ST", tone: "plain" as const }] : []),
      ...(stageBox.phantom ? [{ label: "48V", tone: "warm" as const }] : []),
    ],
    explain: (
      <>
        Plug it into <Term id="socket">socket</Term> {stageBox.portLabel}
        {stageBox.rightPortLabel ? ` (left) and ${stageBox.rightPortLabel} (right)` : ""} on{" "}
        <Term id="snake">{stageBox.snakeLabel}</Term>
        {stageBox.stereo ? (
          <>
            , a <Term id="stereoPair">stereo pair</Term>
          </>
        ) : null}
        .{" "}
        {stageBox.phantom ? (
          <>
            <Term id="phantom">48V</Term> is on here.
          </>
        ) : stageBox.phantomLocked ? (
          <>
            A kick or snare never gets <Term id="phantom">48V</Term>.
          </>
        ) : (
          <>
            No <Term id="phantom">48V</Term>.
          </>
        )}
      </>
    ),
  };

  const linkStage: Stage = {
    id: "link",
    eyebrow: "AES50",
    title: link.aes50Right ? `${link.aes50} + ${link.aes50Right}` : link.aes50,
    lines: stageBox.daisyChained ? ["Through Snake A"] : ["Snake A to the desk"],
    explain: (
      <>
        The <Term id="stageBox">stage box</Term> turns it digital and sends it down the{" "}
        <Term id="aes50">AES50</Term> cable to the desk, where it arrives as input {link.aes50}
        {link.aes50Right ? ` and ${link.aes50Right}` : ""}.
        {stageBox.daisyChained ? " Snake B is chained through Snake A, so its sockets start at A.17." : ""}
      </>
    ),
  };

  const stripStage: Stage = {
    id: "strip",
    eyebrow: "Desk channel",
    title: `Ch ${strip.strip}`,
    lines: [strip.name],
    color: strip.color,
    explain: (
      <>
        Socket {link.aes50} lands on <Term id="channelStrip">channel strip</Term> {strip.strip}, named “{strip.name}”
        on the desk. The engineer sets its <Term id="preampGain">preamp gain</Term> once at soundcheck.
      </>
    ),
  };

  const onNames: ReactNode[] = [];
  const offNames: ReactNode[] = [];
  const push = (on: boolean, node: ReactNode) => (on ? onNames : offNames).push(node);
  push(
    processing.highPass.on,
    <>
      <Term id="highPass">high-pass</Term>
      {processing.highPass.on ? ` at ${processing.highPass.hz} Hz` : ""}
    </>,
  );
  push(processing.gate.on, <Term id="gate">gate</Term>);
  push(
    processing.compressor.on,
    <>
      <Term id="compressor">compressor</Term>
      {processing.compressor.on ? ` (${processing.compressor.ratio}:1)` : ""}
    </>,
  );
  push(processing.eq.on, <Term id="eq">EQ</Term>);
  const joinNodes = (nodes: ReactNode[]) =>
    nodes.map((node, index) => (
      <span key={index}>
        {index > 0 ? (index === nodes.length - 1 ? " and " : ", ") : ""}
        {node}
      </span>
    ));
  const pcorr = processing.inserts.find((insert) => insert.point === "pre");
  const deesser = processing.inserts.find((insert) => insert.point === "post");

  const processingStage: Stage = {
    id: "processing",
    eyebrow: "Processing",
    title: processing.inserts.length > 0 ? processing.inserts.map((insert) => insert.model).join(" + ") : "Clean strip",
    flags: [
      { label: processing.highPass.on ? `HPF ${processing.highPass.hz}` : "HPF", tone: processing.highPass.on ? "on" : "off" },
      { label: "Gate", tone: processing.gate.on ? "on" : "off" },
      { label: "Comp", tone: processing.compressor.on ? "on" : "off" },
      { label: "EQ", tone: processing.eq.on ? "on" : "off" },
    ],
    lines: processing.inserts.map((insert) => `${insert.model} · FX${insert.slot} · ${insert.point} insert`),
    explain: (
      <>
        {onNames.length > 0 ? <>The file switches on the {joinNodes(onNames)}. </> : null}
        {offNames.length > 0 ? <>Off: {joinNodes(offNames)}. </> : null}
        EQ always starts flat.
        {pcorr || deesser ? (
          <>
            {" "}
            <Term id="insert">Inserts</Term>:{" "}
            {pcorr ? `pitch correction (PCORR, FX${pcorr.slot}) on the pre insert` : null}
            {pcorr && deesser ? ", " : null}
            {deesser ? `a de-esser (DE-S2, FX${deesser.slot}) on the post insert` : null}.
          </>
        ) : null}
        {!processing.complete
          ? " No engine was left for the rest of this vocal’s effects. The FX view says which."
          : processing.vocal && processing.inserts.length === 0
            ? " Its pitch correction and de-esser are switched off in the FX view."
            : null}
      </>
    ),
  };

  const dcaLines = control.dcas.map((dca) => `DCA ${dca.dca} · ${dca.name}`);
  const faderStage: Stage = {
    id: "faders",
    eyebrow: "Faders",
    title: control.fader
      ? `Page ${control.fader.page} · fader ${control.fader.fader}`
      : control.riddenFrom
        ? `Via ${control.riddenFrom.name}`
        : "No fader",
    lines: [
      ...dcaLines,
      ...(control.muteGroups.length > 0 ? [`Mute ${control.muteGroups.join(", ")}`] : []),
    ],
    explain: (
      <>
        {control.fader ? (
          <>
            It has its own fader on the <Term id="userLayer">USER1 layer</Term>: {fader(control.fader)}.
          </>
        ) : control.riddenFrom ? (
          <>
            No fader of its own: it is ridden from the {control.riddenFrom.name} <Term id="dca">DCA</Term> on{" "}
            {fader(control.riddenFrom)}, with the rest of its group.
          </>
        ) : (
          <>
            It is past the <Term id="userLayer">USER1 faders</Term>: still patched and named, so reach it on the desk’s
            channel layers.
          </>
        )}
        {control.dcas.length > 0 && control.fader ? (
          <>
            {" "}
            It is also in the {list(control.dcas.map((dca) => dca.name))} <Term id="dca">DCA</Term>
            {control.dcas.length > 1 ? "s" : ""}, so one fader turns its whole group.
          </>
        ) : null}
        {control.muteGroups.length > 0 ? (
          <>
            {" "}
            <Term id="muteGroup">Mute group{control.muteGroups.length > 1 ? "s" : ""}</Term>{" "}
            {list(control.muteGroups.map(String))} can silence it in one press.
          </>
        ) : null}
      </>
    ),
  };

  const monitorLines = outputs.monitors.map(
    (monitor) => `${monitor.name} · bus ${monitor.bus} · ${outputText(monitor.outputs)}`,
  );
  const outStage: Stage = {
    id: "outputs",
    eyebrow: "Out",
    title: outputs.monitors.length > 0 ? `Mains + ${plural(outputs.monitors.length, "monitor")}` : "Mains",
    lines: [
      `Main L/R · ${outputText(outputs.main)}`,
      ...capped(monitorLines, 4, (n) => `+${n} more monitor mixes`),
      ...(outputs.fxSend
        ? [`${outputs.fxSend.kind === "vocal" ? "Vocal reverb" : "Plate reverb"} · bus ${outputs.fxSend.bus}`]
        : []),
    ],
    explain: (
      <>
        Its fader feeds <Term id="mainLR">Main L/R</Term>, out of box A’s outputs{" "}
        {outputs.main.map((output) => output.outputLabel).join(" and ")} to the PA.
        {outputs.monitors.length > 0 ? (
          <>
            {" "}
            It also has a <Term id="preFader">pre-fader send</Term> to{" "}
            {outputs.monitors.length === 1 ? "the" : `each of the ${outputs.monitors.length}`}{" "}
            <Term id="monitorMix">monitor {outputs.monitors.length === 1 ? "mix" : "mixes"}</Term> (
            {list(outputs.monitors.map((monitor) => monitor.name))}), starting at −∞ until the engineer brings it up
            for whoever asks.
          </>
        ) : (
          " No band asked for a monitor mix tonight."
        )}
        {outputs.fxSend ? (
          <>
            {" "}
            Its send to the {outputs.fxSend.kind === "vocal" ? "vocal reverb" : "plate reverb"} (bus {outputs.fxSend.bus})
            is on but starts at −∞, so turn it up to hear the effect. The reverb comes back on that bus as an{" "}
            <Term id="fxReturn">FX return</Term>, ridden by the {outputs.fxSend.dca.name}
            {outputs.fxSend.fader ? ` on ${fader(outputs.fxSend.fader)}` : ""}.
          </>
        ) : null}
      </>
    ),
  };

  const live = scenes.perBand.filter((scene) => scene.live);
  const muted = scenes.perBand.filter((scene) => !scene.live);
  const recalled = scenes.perBand.filter((scene) => scene.recalled);
  const scenesStage: Stage = {
    id: "scenes",
    eyebrow: "Scenes",
    title: live.length === scenes.perBand.length ? "Live every set" : `Live in ${plural(live.length, "set")}`,
    flags: scenes.perBand.map((scene) => ({
      label: scene.bandName,
      tone: scene.live ? ("on" as const) : ("off" as const),
    })),
    explain: (
      <>
        The Default <Term id="scene">scene</Term> loads it muted.{" "}
        {live.length > 0 ? `Live for ${list(live.map((scene) => scene.bandName))}` : "No band uses it"}
        {muted.length > 0 ? `; muted for ${list(muted.map((scene) => scene.bandName))}` : ""}.{" "}
        {scenes.scoped ? (
          <>
            With <Term id="sceneScoping">scene scoping</Term>,{" "}
            {recalled.length === 0
              ? "no band scene touches it after load-in"
              : `only the ${list(recalled.map((scene) => scene.bandName))} scene${recalled.length > 1 ? "s change" : " changes"} it`}
            ; the rest leave it exactly as the engineer set it.
          </>
        ) : (
          "Full recall is on, so every scene recalls it."
        )}
      </>
    ),
  };

  return {
    stage: [sourceStage, stageBoxStage, linkStage, stripStage],
    desk: [processingStage, faderStage, outStage],
    scenes: scenesStage,
  };
}

function nightStages(night: NightSignalOverview): {
  stage: Stage[];
  desk: Stage[];
  scenes: Stage;
  furniture: Stage[];
} {
  const sockets = night.snakes.reduce((count, snake) => count + snake.socketsUsed, 0);
  const capacity = night.snakes.reduce((count, snake) => count + snake.capacity, 0);
  const { main, monitors, fxReturns } = night.outputs;
  const usb = night.furniture.usbMusic;
  const talkback = night.furniture.talkback;

  const stage: Stage[] = [
    {
      id: "stage",
      eyebrow: "Stage",
      title: plural(night.sources.inputs, "input"),
      lines: [
        plural(night.sources.bands, "band"),
        ...(night.sources.di > 0 ? [`${night.sources.di} DI`] : []),
        ...(night.sources.stereo > 0 ? [`${night.sources.stereo} stereo`] : []),
      ],
      explain: (
        <>
          {plural(night.sources.inputs, "input")} across {plural(night.sources.bands, "band")}. Every band shares one
          patch, so an input keeps its socket and name all night and a <Term id="changeover">changeover</Term> only
          swaps what differs.
        </>
      ),
    },
    {
      id: "snakes",
      eyebrow: night.snakes.length > 1 ? "Snakes" : "Snake",
      title: `${sockets}/${capacity} sockets`,
      lines: night.snakes.map((snake) => `${snake.label} · ${snake.socketsUsed}/${snake.capacity} · ${snake.range}`),
      explain: (
        <>
          Each <Term id="stageBox">SD16</Term> takes 16 inputs.{" "}
          {night.snakes.length > 1
            ? "Snake B is chained off Snake A and adds sockets A.17–32."
            : "Everything fits on Snake A tonight."}
        </>
      ),
    },
    {
      id: "link",
      eyebrow: "AES50",
      title: "Link A",
      lines: [plural(sockets, "socket"), `${main.length + monitors.reduce((n, m) => n + m.outputs.length, 0)} outputs back`],
      explain: (
        <>
          One <Term id="aes50">AES50</Term> cable carries every socket to the desk, and the mains and monitor feeds back
          out to the box.
        </>
      ),
    },
    {
      id: "desk",
      eyebrow: "Desk",
      title: plural(night.desk.channels, "channel"),
      lines: capped(
        night.desk.dcas.map((dca) => `DCA ${dca.dca} · ${dca.name}`),
        4,
        (n) => `+${n} more DCAs`,
      ),
      explain: (
        <>
          Socket N lands on <Term id="channelStrip">channel strip</Term> N, {plural(night.desk.channels, "strip")} in
          all.
          {night.desk.dcas.length > 0 ? (
            <>
              {" "}
              They roll up into {plural(night.desk.dcas.length, "DCA")} ({list(night.desk.dcas.map((dca) => dca.name))}),
              so one <Term id="dca">DCA</Term> fader rides a whole group.
            </>
          ) : null}
        </>
      ),
    },
  ];

  const desk: Stage[] = [
    {
      id: "faders",
      eyebrow: "Faders",
      title: `USER1 · ${plural(night.desk.pages, "page")}`,
      lines: [plural(night.desk.faders, "fader"), ...(usb.fader ? [`Fader ${usb.fader.fader}: walk-in music`] : [])],
      explain: (
        <>
          The WING Compact shows 12 faders at a time. The <Term id="userLayer">USER1 layer</Term> holds the night’s channels and DCAs on{" "}
          {plural(night.desk.pages, "page")}
          {usb.fader ? `, with walk-in music on ${fader(usb.fader)}` : ""}.
        </>
      ),
    },
    {
      id: "outputs",
      eyebrow: "Out",
      title: monitors.length > 0 ? `Mains + ${plural(monitors.length, "monitor")}` : "Mains",
      lines: [
        `Main L/R · ${outputText(main)}`,
        ...capped(
          monitors.map((monitor) => `${monitor.name} · bus ${monitor.bus} · ${outputText(monitor.outputs)}`),
          4,
          (n) => `+${n} more monitor mixes`,
        ),
        ...(fxReturns ? [`${fxReturns.buses.length > 1 ? "FX returns · buses" : "FX return · bus"} ${fxReturns.buses.join("–")}`] : []),
      ],
      explain: (
        <>
          <Term id="mainLR">Main L/R</Term> leaves on box A’s outputs {main.map((output) => output.outputLabel).join(" and ")}{" "}
          to the PA.{" "}
          {monitors.length > 0 ? (
            <>
              {plural(monitors.length, "monitor mix", "monitor mixes")} each get a <Term id="bus">bus</Term> and the
              next free output; every channel feeds them with a <Term id="preFader">pre-fader send</Term> that starts
              silent.
            </>
          ) : (
            "No band asked for a monitor mix."
          )}
          {fxReturns ? (
            <>
              {" "}
              Reverb comes back as {fxReturns.buses.length > 1 ? "" : "an "}
              <Term id="fxReturn">FX return{fxReturns.buses.length > 1 ? "s" : ""}</Term> on{" "}
              {list(fxReturns.buses.map((bus) => `bus ${bus} (${bus === 13 ? "vocals" : "drums"})`))}, under the{" "}
              {fxReturns.dca.name}.
            </>
          ) : null}
        </>
      ),
    },
  ];

  const scenes: Stage = {
    id: "scenes",
    eyebrow: "Scenes",
    title: plural(night.scenes.count, "scene"),
    lines: [night.scenes.scoped ? "Only what changes" : "Full recall"],
    flags: [{ label: "Default", tone: "plain" }, ...night.scenes.bands.map((band) => ({ label: band, tone: "plain" as const }))],
    explain: (
      <>
        Default loads the whole patch, muted, at load-in; each band then gets its own{" "}
        <Term id="scene">scene</Term>.{" "}
        {night.scenes.scoped ? (
          <>
            With <Term id="sceneScoping">scene scoping</Term> a band scene only changes the channels that differ from
            the set before, and never the gain.
          </>
        ) : (
          "Full recall is on: every scene recalls the whole desk."
        )}
      </>
    ),
  };

  const furniture: Stage[] = [
    {
      id: "talkback",
      eyebrow: "Talkback",
      title: `Ch ${talkback.strip}`,
      lines: talkback.localInput ? [`Desk local input ${talkback.localInput}`] : ["Set in the starting file"],
      explain: (
        <>
          The engineer’s <Term id="talkback">talkback</Term> mic
          {talkback.localInput
            ? ` plugs into the desk’s own local input ${talkback.localInput} and lives on strip ${talkback.strip}. It never uses a stage-box socket.`
            : ` lives on strip ${talkback.strip}. The starting file decides where it plugs in.`}
        </>
      ),
    },
    {
      id: "usb",
      eyebrow: "Walk-in music",
      title: `AUX ${usb.aux} · ch ${usb.channel}`,
      lines: ["USB 1/2, stereo", ...(usb.fader ? [`USER1 ${fader(usb.fader)}`] : [])],
      explain: (
        <>
          Music from the desk’s USB 1/2 comes in on AUX {usb.aux} (channel {usb.channel})
          {usb.fader ? `, on ${fader(usb.fader)} of the USER1 layer` : ""}. Like talkback, it never touches the stage
          boxes.
        </>
      ),
    },
  ];

  return { stage, desk, scenes, furniture };
}
