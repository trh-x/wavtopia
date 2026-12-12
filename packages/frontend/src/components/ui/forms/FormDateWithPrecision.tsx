import { ChangeEvent } from "react";
import { FormFieldProps, FormFieldWrapper } from "./FormField";
import { FormInput } from "./FormInput";
import { Toggle } from "../Toggle";

// TODO: Retrieve from core-storage
export type DatePrecision = "YEAR" | "MONTH" | "DAY";

interface FormDateWithPrecisionProps extends Omit<FormFieldProps, "label"> {
  value: Date | undefined;
  onChange: (value: Date | undefined) => void;
  precision: DatePrecision;
  onPrecisionChange: (precision: DatePrecision) => void;
  label?: string;
  dateLabel?: string;
  precisionLabel?: string;
  max?: string;
}

function pad2(value: number) {
  return String(value).padStart(2, "0");
}

/**
 * Formats a date for a date input of the given precision. Release dates are
 * stored as UTC midnight, so they're read in UTC (reading them in local time
 * would show the previous day/month/year in timezones behind UTC).
 */
export function formatDateForInput(
  value: Date | string | undefined,
  precision: DatePrecision
): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const year = date.getUTCFullYear();
  switch (precision) {
    case "YEAR":
      return year.toString();
    case "MONTH":
      return `${year}-${pad2(date.getUTCMonth() + 1)}`;
    case "DAY":
    default:
      return `${year}-${pad2(date.getUTCMonth() + 1)}-${pad2(
        date.getUTCDate()
      )}`;
  }
}

/**
 * Parses a date input value of the given precision into a UTC midnight date.
 * Returns undefined for an empty or invalid value.
 */
export function parseDateInput(
  inputValue: string,
  precision: DatePrecision
): Date | undefined {
  if (!inputValue) return undefined;

  let year: number;
  let month = 1;
  let day = 1;
  switch (precision) {
    case "YEAR":
      year = Number(inputValue);
      break;
    case "MONTH":
      [year, month] = inputValue.split("-").map(Number);
      break;
    case "DAY":
    default:
      [year, month, day] = inputValue.split("-").map(Number);
      break;
  }

  if (![year, month, day].every(Number.isInteger)) return undefined;

  // Date.UTC maps years 0-99 to 1900-1999, so set the year separately. (This
  // also lets the user delete digits from a year without it jumping.)
  const date = new Date(Date.UTC(2000, month - 1, day));
  date.setUTCFullYear(year);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

// Note: Date rounding based on precision is handled at the API level.
// This component only handles display and input collection.
export function FormDateWithPrecision({
  value,
  onChange,
  precision,
  onPrecisionChange,
  label = "Release Date",
  dateLabel,
  precisionLabel,
  error,
  max,
  id,
  disabled,
}: FormDateWithPrecisionProps) {
  const getDateInputType = () => {
    switch (precision) {
      case "YEAR":
        return "number";
      case "MONTH":
        return "month";
      case "DAY":
      default:
        return "date";
    }
  };

  const formatDateValue = () => formatDateForInput(value, precision);

  const handleDateChange = (e: ChangeEvent<HTMLInputElement>) => {
    const inputValue = e.target.value;
    if (!inputValue) {
      onChange(undefined);
      return;
    }

    const date = parseDateInput(inputValue, precision);
    if (!date) {
      return;
    }

    // Don't allow future dates if max is provided. (Both are UTC midnight.)
    const maxDate = max ? parseDateInput(max, "DAY") : undefined;
    if (maxDate && date > maxDate) {
      return;
    }

    onChange(date);
  };

  const formatMaxDate = () => {
    if (!max) return undefined;
    return formatDateForInput(parseDateInput(max, "DAY"), precision);
  };

  return (
    <FormFieldWrapper label={label} error={error} id={id}>
      <div className="flex gap-4 items-start">
        <div className="flex-1">
          <FormInput
            id={id ? `${id}-date` : undefined}
            type={getDateInputType()}
            value={formatDateValue()}
            max={formatMaxDate()}
            onChange={handleDateChange}
            onWheel={(e) => {
              // Prevent scroll wheel from changing number input value
              if (precision === "YEAR") {
                e.currentTarget.blur();
              }
            }}
            label={dateLabel}
            disabled={disabled}
            placeholder={precision === "YEAR" ? "yyyy" : undefined}
          />
        </div>
        <div className="flex-1">
          <FormFieldWrapper label={precisionLabel}>
            <Toggle
              value={precision}
              options={[
                { value: "DAY", label: "Day" },
                { value: "MONTH", label: "Month" },
                { value: "YEAR", label: "Year" },
              ]}
              onChange={onPrecisionChange}
              disabled={disabled}
            />
          </FormFieldWrapper>
        </div>
      </div>
    </FormFieldWrapper>
  );
}
