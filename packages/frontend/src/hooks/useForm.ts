import { useState, useCallback, useRef } from "react";

export type ValidationRule<T> = {
  validate: (value: T[keyof T], values: T) => boolean;
  message: string;
};

export type ValidationRules<T> = {
  [K in keyof T]?: ValidationRule<T>[];
};

interface UseFormOptions<T extends object> {
  initialValues: T;
  validationRules?: ValidationRules<T>;
  onSubmit: (values: T) => Promise<void>;
}

const NO_RULES = {};

export function useForm<T extends object>({
  initialValues,
  validationRules = NO_RULES as ValidationRules<T>,
  onSubmit,
}: UseFormOptions<T>) {
  const [values, setValues] = useState<T>(initialValues);
  // Latest values, updated synchronously so that several handleChange calls in
  // the same event build on each other rather than on the render-time values
  const valuesRef = useRef<T>(values);
  const [errors, setErrors] = useState<Partial<Record<keyof T, string>>>({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  // Validates a field against the given form values, returning the error
  // message for the first rule that fails
  const getFieldError = useCallback(
    (name: keyof T, allValues: T): string | undefined => {
      const fieldRules = validationRules[name];
      if (!fieldRules) return undefined;

      for (const rule of fieldRules) {
        if (!rule.validate(allValues[name], allValues)) {
          return rule.message;
        }
      }
      return undefined;
    },
    [validationRules]
  );

  const validateForm = useCallback(() => {
    const newErrors: Partial<Record<keyof T, string>> = {};

    // Validate every field that has rules, even if it isn't in the values
    const fields = new Set<keyof T>([
      ...(Object.keys(values) as (keyof T)[]),
      ...(Object.keys(validationRules) as (keyof T)[]),
    ]);
    for (const name of fields) {
      const error = getFieldError(name, values);
      if (error) {
        newErrors[name] = error;
      }
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  }, [validationRules, values, getFieldError]);

  const handleChange = useCallback(
    (name: keyof T, value: T[keyof T]) => {
      const newValues = { ...valuesRef.current, [name]: value };
      valuesRef.current = newValues;
      setValues(newValues);

      // Re-validate the changed field, and any other field that already has
      // an error (e.g. a confirmation field that depends on this one), using
      // the new values
      setErrors((prev) => {
        const next: Partial<Record<keyof T, string>> = {};
        const fields = new Set<keyof T>([
          name,
          ...(Object.keys(prev) as (keyof T)[]),
        ]);
        for (const field of fields) {
          const error = getFieldError(field, newValues);
          if (error) next[field] = error;
        }
        return next;
      });
    },
    [getFieldError]
  );

  const handleSubmit = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      setSubmitError(null);

      if (!validateForm()) {
        return;
      }

      setIsSubmitting(true);
      try {
        await onSubmit(values);
      } catch (err) {
        setSubmitError(
          err instanceof Error ? err.message : "An error occurred"
        );
      } finally {
        setIsSubmitting(false);
      }
    },
    [values, onSubmit, validateForm]
  );

  return {
    values,
    errors,
    handleChange,
    handleSubmit,
    isSubmitting,
    submitError,
  };
}
