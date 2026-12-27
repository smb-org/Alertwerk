import { describe, expect, it } from "vitest";
import { spellOrdinals } from "../../src/ordinals";

describe("spellOrdinals", () => {
  it.each([
    [1, "erste"], [2, "zweite"], [3, "dritte"], [4, "vierte"], [6, "sechste"], [7, "siebte"], [8, "achte"],
    [11, "elfte"], [12, "zwölfte"], [13, "dreizehnte"], [16, "sechzehnte"], [17, "siebzehnte"],
    [20, "zwanzigste"], [21, "einundzwanzigste"], [30, "dreißigste"], [66, "sechsundsechzigste"],
    [77, "siebenundsiebzigste"], [100, "hundertste"], [101, "hunderterste"], [112, "hundertzwölfte"],
    [121, "hunderteinundzwanzigste"], [200, "zweihundertste"], [999, "neunhundertneunundneunzigste"]
  ])("spells %i as %s", (number, word) => {
    expect(spellOrdinals(`das ${number}. Mal`)).toBe(`das ${word} Mal`);
  });

  it.each(["im", "am", "vom", "zum", "zur", "beim", "dem", "den", "des", "diesem", "diesen", "jedem", "jeden",
    "einem", "einen", "meinem", "meinen", "deinem", "deinen", "seinem", "seinen", "ihrem", "ihren",
    "unserem", "unseren", "eurem", "euren"])("uses -en after %s", (word) => {
    expect(spellOrdinals(`${word} 6. Monat`)).toBe(`${word} sechsten Monat`);
  });

  it.each(["das", "ins"])("uses -e after %s", (word) => {
    expect(spellOrdinals(`${word} 6. Monat`)).toBe(`${word} sechste Monat`);
  });

  it.each(["in", "an", "auf", "aus", "bei", "mit", "nach", "seit", "von", "vor", "zu", "ab",
    "über", "unter", "hinter", "neben", "zwischen"])("uses -en after %s der", (preposition) => {
    expect(spellOrdinals(`${preposition} der 3. Runde`)).toBe(`${preposition} der dritten Runde`);
  });

  it("ignores the case of the inflecting words and keeps them as written", () => {
    expect(spellOrdinals("Im 1. Monat")).toBe("Im ersten Monat");
    expect(spellOrdinals("Mit Der 2. Runde")).toBe("Mit Der zweiten Runde");
    expect(spellOrdinals("DAS 2. Mal")).toBe("DAS zweite Mal");
  });

  it("replaces every match", () => {
    expect(spellOrdinals("Mara subt im 6. Monat, zum 2. Mal in der 3. Runde"))
      .toBe("Mara subt im sechsten Monat, zum zweiten Mal in der dritten Runde");
    expect(spellOrdinals("am 3. Dezember")).toBe("am dritten Dezember");
  });

  it.each([
    "Wir haben jetzt die 50. Danke euch!", "Zum Start der 2. Runde", "die 1. beiden Wochen",
    "Stufe 3. Danke", "Mara subt 6. Monat", "Adam 3. Versuch", "Team_im 3. Versuch", "Wir sind 3. Danke",
    "im 6 Monaten", "im 6.Monat", "im 0. Monat", "im 06. Monat", "im 1000. Monat", "im 1.000. Monat",
    "zum 1.000 Mal", "im 3.5 Liter", "am 24. 12.", "am 24.12.", "am 24. 12. 2026", "im 6.", "im 6. 7",
    "im 6. !", "", "ohne Zahl"
  ])("leaves %j unchanged", (text) => {
    expect(spellOrdinals(text)).toBe(text);
  });
});
