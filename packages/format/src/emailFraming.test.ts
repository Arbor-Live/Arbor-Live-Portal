import { describe, expect, it } from "vitest";
import {
  bookingQuoteReadyFrame,
  bookingReplyFrame,
  bookingRequestDeclinedFrame,
  findDoubledFraming,
  messageParagraphs,
} from "./emailFraming";

const quote = bookingQuoteReadyFrame({ recipientName: "Alex", senderName: "Sam Staff" });

function doubled(message: string, frame = quote, signerNames: string[] = ["Sam Staff"], recipientName = "Alex Rivera") {
  return Object.fromEntries(
    findDoubledFraming(message, frame, { recipientName, signerNames }).map(({ part, text, without }) => [
      part,
      { text, without },
    ]),
  );
}

describe("greetings the email already has", () => {
  it.each([
    ["Hi Alex, quick note about load-in.", "Hi Alex,", "Quick note about load-in."],
    ["Hey Alex,\n\nHere is the quote.", "Hey Alex,", "Here is the quote."],
    ["Hey Alex,\nHere is the quote.", "Hey Alex,", "Here is the quote."],
    ["hi alex, here you go", "hi alex,", "Here you go"],
    ["Hi there! Here you go.", "Hi there!", "Here you go."],
    ["Hello,\nHere you go.", "Hello,", "Here you go."],
    ["Hi!\nHere you go.", "Hi!", "Here you go."],
    ["Hi Alex\n\nHere you go.", "Hi Alex", "Here you go."],
    ["Hi Alex - here you go.", "Hi Alex -", "Here you go."],
    ["Hi Alex thanks for reaching out.", "Hi Alex", "Thanks for reaching out."],
    ["Dear Dr. Rivera,\nHere you go.", "Dear Dr. Rivera,", "Here you go."],
    ["Hi Alex and Jordan,\nHere you go.", "Hi Alex and Jordan,", "Here you go."],
    ["Good morning Alex,\nHere you go.", "Good morning Alex,", "Here you go."],
    ["Dear Alex and the Winter Formal team,\nHere you go.", "Dear Alex and the Winter Formal team,", "Here you go."],
    ["hi alex rivera, here you go.", "hi alex rivera,", "Here you go."],
    ["Hi A.J.,\nHere you go.", "Hi A.J.,", "Here you go."],
    ["Dear Mr. and Mrs. Smith,\nHere you go.", "Dear Mr. and Mrs. Smith,", "Here you go."],
    ["Hi, Alex,\nHere you go.", "Hi, Alex,", "Here you go."],
    ["Hi Alex, Jordan,\nHere you go.", "Hi Alex, Jordan,", "Here you go."],
    ["Good morning, everyone,\nHere you go.", "Good morning, everyone,", "Here you go."],
    ["Hi Alex, Priya, and Jordan, here you go.", "Hi Alex, Priya, and Jordan,", "Here you go."],
    ["Hi Alex, Priya, and team! Here you go.", "Hi Alex, Priya, and team!", "Here you go."],
    ["Good morning, Alex and Priya. Here you go.", "Good morning, Alex and Priya.", "Here you go."],
    ["Hi Alex—here you go.", "Hi Alex—", "Here you go."],
    ["Hi Alex, Jordan, and Sam!\nHere you go.", "Hi Alex, Jordan, and Sam!", "Here you go."],
    ["Hi Alex, Priya, Jordan and Sam, here you go.", "Hi Alex, Priya, Jordan and Sam,", "Here you go."],
    ["Hi Alex, Priya and Sam,\nHere you go.", "Hi Alex, Priya and Sam,", "Here you go."],
    ["Hey there, Alex! Here you go.", "Hey there, Alex!", "Here you go."],
    ["Good morning, Alex Rivera, here you go.", "Good morning, Alex Rivera,", "Here you go."],
    ["Hello! Here you go.", "Hello!", "Here you go."],
    ["Hi, Here you go.", "Hi,", "Here you go."],
    ["Good morning, Alex. Here you go.", "Good morning, Alex.", "Here you go."],
    ["  Hi Alex, iPads are included.", "Hi Alex,", "iPads are included."],
  ])("%j", (message, text, without) => {
    expect(doubled(message)).toEqual({ greeting: { text, without } });
  });

  it.each([
    "Hi-fi speakers are included.",
    "Hello from the whole crew.",
    "High ceilings mean we need more light.",
    "Good news! The venue is confirmed.",
    "Good morning load-in moves to 8.",
    "Thanks for reaching out, Alex.",
    "We said hi Alex, and left.",
    "Hi Alex and the whole crew are excited.",
    "Good morning, Priya. Here you go.",
    "Good afternoon, Priya Patel, here you go.",
    "Good morning, team\nhere you go",
    "Hi Alex Rivera-Lopez thanks for calling",
    "Hi Alex Lee thanks for calling",
    "Hi J. P. Morgan, here you go.",
    "Hi Alex, Setup and teardown: 2 hours each.",
    "Hi Alex, Friday and Saturday - both work for us.",
    "Hi Alex, Priya and Sam, our techs, will run sound.",
    "Hi Alex, Jordan, here you go.",
    "Hi Ph.D. students, here you go.",
    "Hi A.J., here you go.",
    "Hi A. J., here you go.",
    "Dear Dr. A. Smith, here you go.",
    "Hi Alex van Dijk, here you go.",
    "Hey there, Priya! Here you go.",
    "Good morning, Priya and Jordan, here you go.",
    "Hi Alex Rivera and the Winter Formal team, here you go.",
    "Dear Mr. and Mrs. Smith, here you go.",
    "Hi",
    "",
  ])("leaves %j alone", (message) => {
    expect(doubled(message)).toEqual({});
  });

  it("does not mind a greeting in an email that has none", () => {
    expect(doubled("Hi Alex,\n\nYes, we can.", bookingReplyFrame({ senderName: "Sam Staff" }))).toEqual({});
  });
});

describe("sign-offs the email already has", () => {
  it.each([
    ["See you Friday.\n\nThanks, Sam", "Thanks, Sam"],
    ["See you Friday. Thanks, Sam", "Thanks, Sam"],
    ["See you Friday.\n\nThanks,\nSam", "Thanks,\nSam"],
    ["See you Friday.\n\nBest,\nSam Staff\nArbor Live", "Best,\nSam Staff\nArbor Live"],
    ["See you Friday.\n\nThank you, Sam, Arbor Live", "Thank you, Sam, Arbor Live"],
    ["See you Friday.\n\nThanks!\nSam", "Thanks!\nSam"],
    ["See you Friday.\n\nBest regards,\nThe Arbor Live Team", "Best regards,\nThe Arbor Live Team"],
    ["See you Friday.\n\nBest,", "Best,"],
    ["See you Friday.\n\nCheers!", "Cheers!"],
    ["See you Friday.\n\n- Sam", "- Sam"],
    ["See you Friday! – Sam", "– Sam"],
    ["See you Friday.\n\nSam", "Sam"],
    ["See you Friday.\n\n\n- Sam Staff, Arbor Live", "- Sam Staff, Arbor Live"],
    ["See you Friday.\n\nThanks,\nSammy", "Thanks,\nSammy"],
    ["See you Friday.\n\nThanks,\nSammy\nProduction Manager", "Thanks,\nSammy\nProduction Manager"],
    ["See you Friday.\n\nThanks, Sammy\n", "Thanks, Sammy"],
  ])("%j", (message, text) => {
    expect(doubled(message)).toEqual({ "sign-off": { text, without: "See you Friday" + (message.includes("Friday!") ? "!" : ".") } });
  });

  it.each([
    "Thanks for waiting",
    "Thanks for waiting.",
    "We trimmed setup by an hour.\n\nThanks!",
    "We trimmed setup by an hour. Thank you!",
    "Thanks, Alex",
    "Thanks,\nAlex",
    "Thanks, everyone",
    "Best of luck with the show.",
    "The best option is the smaller rig.",
    "We removed:\n- Photographer\n- Haze machine",
    "Thanks,\nSammy will meet you at the dock at 5.",
    "Ask for Sam",
    "Please make the check payable to:\nArbor Live",
    "Please make the check payable to:\n\nArbor Live",
    "Crew for the night:\n- Alex\n- Sam",
    "Crew for the night:\n- Sam",
    "Who runs sound?\n- Sam",
    "Your contact on the night is\n\nSam",
    "Your crew:\n\nAlex\n\nSam",
    "Who provides sound:\n- Venue\n- Arbor Live",
    "Pick the option that works\nbest",
    "Print this on the card:\nThanks, Sam",
    "Print this on the card:\nThanks,\nSam",
    "Crew for the night.\n- Sam Staff\n- Sam",
    "Arbor Live",
    "",
  ])("leaves %j alone", (message) => {
    expect(doubled(message)).toEqual({});
  });

  it("knows the person signing as the team, and the one sending as the manager", () => {
    const team = bookingRequestDeclinedFrame({ recipientName: "Alex", requestNumber: "ALREQ-1" });
    expect(doubled("We're booked.\n- Sam", team)).toEqual({ "sign-off": { text: "- Sam", without: "We're booked." } });
    const asManager = bookingQuoteReadyFrame({ recipientName: "Alex", senderName: "Morgan Manager" });
    expect(doubled("All set.\nMorgan", asManager)).toEqual({ "sign-off": { text: "Morgan", without: "All set." } });
  });

  it("reads names it would not recognise by shape, and a signer who shares the reader's first name", () => {
    expect(doubled("Hi Alex van Dijk, here you go.", quote, [], "Alex van Dijk")).toEqual({
      greeting: { text: "Hi Alex van Dijk,", without: "Here you go." },
    });
    expect(
      doubled("Here you go.\n\nThanks,\nSam Staff\nProduction Manager\nArbor Live", quote, ["Sam Staff"], "Sam Client"),
    ).toEqual({
      "sign-off": { text: "Thanks,\nSam Staff\nProduction Manager\nArbor Live", without: "Here you go." },
    });
  });

  it("still counts in a reply, which adds no greeting", () => {
    expect(doubled("Hi Alex,\n\nYes.\n\nThanks, Sam", bookingReplyFrame({ senderName: "Sam Staff" }))).toEqual({
      "sign-off": { text: "Thanks, Sam", without: "Hi Alex,\n\nYes." },
    });
  });
});

it("stays quick on long pastes", () => {
  const started = Date.now();
  for (const text of [
    `Thanks${" ".repeat(5000)}for that. And more.`,
    `Hi Alex${" ".repeat(5000)}x`,
    `Hi ${"Dr Dr Dr, ".repeat(16)}x`,
    `Hi ${"Mr A, ".repeat(30)}x`,
    `Hi ${"Alex, ".repeat(2000)}x`,
    `Hi ${"alex, Mr Alex Rivera, ".repeat(500)}x`,
    `See you. ${"Thanks, ".repeat(2000)}`,
    `a.${" ".repeat(5000)}- x. y`,
  ]) {
    doubled(text);
  }
  expect(Date.now() - started).toBeLessThan(1000);
});

it("finds both ends of the message at once", () => {
  expect(doubled("Hey Alex,\ncomment\nThanks, Sam")).toEqual({
    greeting: { text: "Hey Alex,", without: "Comment\nThanks, Sam" },
    "sign-off": { text: "Thanks, Sam", without: "Hey Alex,\ncomment" },
  });
});

it("splits paragraphs on blank lines and keeps single line breaks", () => {
  expect(messageParagraphs("One\ntwo\n\n  \nThree\r\n\r\nFour\r\nfive\n")).toEqual([
    ["One", "two"],
    ["Three"],
    ["Four", "five"],
  ]);
  expect(messageParagraphs("  \n ")).toEqual([]);
});
