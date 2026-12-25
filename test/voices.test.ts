import { describe, expect, it } from "vitest";
import { pickVoices } from "../src/audio";

const v = (name: string, lang = "en-US") => ({ name, lang, localService: true, default: false, voiceURI: name }) as SpeechSynthesisVoice;

describe("radio voices", () => {
  it("picks natural voices over robotic ones, and two different speakers", () => {
    const all = [v("eSpeak English"), v("Microsoft David"), v("Microsoft Aria Online (Natural)"), v("Microsoft Guy Online (Natural)"), v("Thomas", "fr-FR")];
    const { desk, field } = pickVoices(all);
    expect(desk?.name).toBe("Microsoft Aria Online (Natural)");
    expect(field?.name).toBe("Microsoft Guy Online (Natural)");
  });
  it("still returns a voice when only one exists", () => {
    const { desk, field } = pickVoices([v("Samantha")]);
    expect(desk?.name).toBe("Samantha");
    expect(field?.name).toBe("Samantha");
  });
});
