import { describe, expect, it } from "vitest";
import { timelineTimes } from "../../src/dashboard/event-log/EventTimeline";

const at = (day: number, hour: number, minute = 0, second = 0): number => new Date(2030, 0, day, hour, minute, second).getTime();
const part = (from: number, to: number) => ({ from, to: to - 1 });

describe("Zeiten der Zeitleiste", () => {
  it("zeigt Sekunden, wenn ein Abschnitt kürzer als eine Minute ist", () => {
    const bucket = part(at(2, 14, 44), at(2, 14, 44, 4));
    expect(timelineTimes(part(at(2, 14, 44), at(2, 14, 47)), bucket).span(bucket)).toBe("14:44:00 bis 14:44:03");
  });

  it("zeigt bei Stundenbereichen nur Stunden und Minuten", () => {
    const bucket = part(at(2, 8), at(2, 8, 15));
    const { time, span } = timelineTimes(part(at(2, 8), at(2, 20)), bucket);
    expect(time(at(2, 8))).toBe("08:00");
    expect(span(bucket)).toBe("08:00 bis 08:14");
  });

  it("zeigt über mehrere Tage Wochentag und Datum, am selben Tag nur einmal", () => {
    const bucket = part(at(2, 8), at(2, 11, 30));
    const { time, span } = timelineTimes(part(at(1, 0), at(8, 0)), bucket);
    expect(time(at(1, 0))).toBe("Di., 01.01., 00:00");
    expect(span(bucket)).toBe("Mi., 02.01., 08:00 bis 11:29");
    expect(span(part(at(2, 23), at(3, 2)))).toBe("Mi., 02.01., 23:00 bis Do., 03.01., 01:59");
  });
});
