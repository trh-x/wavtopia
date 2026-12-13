import { render, screen, fireEvent } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ReleaseDate } from "./ReleaseDate";
import {
  formatDateForInput,
  FormDateWithPrecision,
  parseDateInput,
} from "./forms/FormDateWithPrecision";

describe("test environment", () => {
  it("runs in a timezone behind UTC, so local/UTC mix-ups are caught", () => {
    expect(new Date("2024-01-01T00:00:00Z").getTimezoneOffset()).toBeGreaterThan(0);
  });
});

describe("ReleaseDate", () => {
  it.each([
    ["DAY", "2024-03-01T00:00:00.000Z", "Mar 1, 2024"],
    ["MONTH", "2024-03-01T00:00:00.000Z", "Mar 2024"],
    ["YEAR", "2024-01-01T00:00:00.000Z", "2024"],
  ] as const)(
    "shows a %s precision date as stored (UTC), not the previous day",
    (precision, date, expected) => {
      render(<ReleaseDate date={date} precision={precision} />);
      expect(screen.getByTitle("Release date")).toHaveTextContent(expected);
    }
  );

  it("renders nothing for a missing or invalid date", () => {
    const { container } = render(<ReleaseDate date={null} />);
    expect(container).toBeEmptyDOMElement();
    const invalid = render(<ReleaseDate date="not a date" />);
    expect(invalid.container).toBeEmptyDOMElement();
  });

  it("defaults to day precision when the precision is null", () => {
    render(<ReleaseDate date="2024-03-01T00:00:00.000Z" precision={null} />);
    expect(screen.getByTitle("Release date")).toHaveTextContent("Mar 1, 2024");
  });
});

describe("formatDateForInput / parseDateInput", () => {
  const date = new Date("2024-03-01T00:00:00.000Z");

  it.each([
    ["DAY", "2024-03-01"],
    ["MONTH", "2024-03"],
    ["YEAR", "2024"],
  ] as const)("formats %s precision in UTC", (precision, expected) => {
    expect(formatDateForInput(date, precision)).toBe(expected);
  });

  it("formats January 1st as the same year", () => {
    expect(formatDateForInput(new Date("2024-01-01T00:00:00Z"), "YEAR")).toBe("2024");
  });

  it.each([
    ["DAY", "2024-03-01", "2024-03-01T00:00:00.000Z"],
    ["MONTH", "2024-03", "2024-03-01T00:00:00.000Z"],
    ["YEAR", "2024", "2024-01-01T00:00:00.000Z"],
    ["YEAR", "199", "0199-01-01T00:00:00.000Z"],
  ] as const)("parses %s input %s as UTC midnight", (precision, input, expected) => {
    expect(parseDateInput(input, precision)?.toISOString()).toBe(expected);
  });

  it("returns undefined for invalid input", () => {
    expect(parseDateInput("", "DAY")).toBeUndefined();
    expect(parseDateInput("abcd", "YEAR")).toBeUndefined();
  });

  it("round-trips across precisions without shifting", () => {
    for (const precision of ["DAY", "MONTH", "YEAR"] as const) {
      const value = formatDateForInput(date, precision);
      const parsed = parseDateInput(value, precision)!;
      expect(formatDateForInput(parsed, precision)).toBe(value);
    }
  });
});

describe("FormDateWithPrecision", () => {
  function renderInput(props: Partial<Parameters<typeof FormDateWithPrecision>[0]> = {}) {
    const onChange = vi.fn();
    render(
      <FormDateWithPrecision
        id="release"
        value={new Date("2024-03-01T00:00:00Z")}
        onChange={onChange}
        precision="DAY"
        onPrecisionChange={vi.fn()}
        {...props}
      />
    );
    return { onChange, input: document.getElementById("release-date") as HTMLInputElement };
  }

  it("shows the stored date, not the previous day", () => {
    const { input } = renderInput();
    expect(input.value).toBe("2024-03-01");
  });

  it("shows the stored month and year at other precisions", () => {
    renderInput({ precision: "MONTH" });
    expect((document.getElementById("release-date") as HTMLInputElement).value).toBe(
      "2024-03"
    );
  });

  it("emits UTC midnight dates", () => {
    const { input, onChange } = renderInput();
    fireEvent.change(input, { target: { value: "2023-12-31" } });
    expect(onChange).toHaveBeenCalledWith(new Date("2023-12-31T00:00:00Z"));
  });

  it("rejects dates after max", () => {
    const { input, onChange } = renderInput({ max: "2024-06-30" });
    fireEvent.change(input, { target: { value: "2024-07-01" } });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "2024-06-30" } });
    expect(onChange).toHaveBeenCalledWith(new Date("2024-06-30T00:00:00Z"));
  });

  it("clears the value", () => {
    const { input, onChange } = renderInput();
    fireEvent.change(input, { target: { value: "" } });
    expect(onChange).toHaveBeenCalledWith(undefined);
  });
});
