import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useRangeSelection } from "./useRangeSelection";
import { useDragAndDrop } from "./useDragAndDrop";
import { useForm } from "./useForm";

const items = ["a", "b", "c", "d", "e"].map((id) => ({ id }));
const click = (shiftKey = false) =>
  ({ shiftKey, stopPropagation: () => {} }) as unknown as React.MouseEvent;

function setupSelection(initial: string[] = []) {
  let selected = new Set(initial);
  const onItemSelect = vi.fn((id: string) => {
    selected = new Set(selected);
    if (selected.has(id)) selected.delete(id);
    else selected.add(id);
  });
  const hook = renderHook(
    ({ items: list }) =>
      useRangeSelection({
        items: list,
        selectedItems: selected,
        getItemId: (item) => item.id,
        onItemSelect,
      }),
    { initialProps: { items } }
  );
  return {
    hook,
    onItemSelect,
    get selected() {
      return selected;
    },
    rerender: (list = items) => hook.rerender({ items: list }),
  };
}

describe("useRangeSelection", () => {
  it("toggles single items", () => {
    const s = setupSelection();
    act(() => s.hook.result.current.handleRangeSelect(click(), "b"));
    expect([...s.selected]).toEqual(["b"]);
  });

  it.each([
    ["forwards", "b", "d"],
    ["backwards", "d", "b"],
  ])("selects a range with shift+click (%s)", (_, anchor, target) => {
    const s = setupSelection();
    act(() => s.hook.result.current.handleRangeSelect(click(), anchor));
    s.rerender();
    act(() => s.hook.result.current.handleRangeSelect(click(true), target));
    expect([...s.selected].sort()).toEqual(["b", "c", "d"]);
  });

  it("deselects a range when the clicked item is selected", () => {
    const s = setupSelection(["a", "b", "c", "d"]);
    act(() => s.hook.result.current.handleRangeSelect(click(), "a")); // deselects a, anchor a
    s.rerender();
    act(() => s.hook.result.current.handleRangeSelect(click(true), "c"));
    expect([...s.selected].sort()).toEqual(["d"]);
  });

  it("falls back to a single toggle if the anchor is no longer in the list", () => {
    const s = setupSelection();
    act(() => s.hook.result.current.handleRangeSelect(click(), "b"));
    // "b" is removed (e.g. deleted)
    s.rerender(items.filter((i) => i.id !== "b"));
    act(() => s.hook.result.current.handleRangeSelect(click(true), "d"));
    expect([...s.selected].sort()).toEqual(["b", "d"]);

    // "d" is the new anchor
    s.rerender(items.filter((i) => i.id !== "b"));
    act(() => s.hook.result.current.handleRangeSelect(click(true), "e"));
    expect([...s.selected].sort()).toEqual(["b", "d", "e"]);
  });
});

describe("useDragAndDrop", () => {
  const dragEvent = (files: File[] = []) =>
    ({
      preventDefault: () => {},
      stopPropagation: () => {},
      dataTransfer: { items: [{}], files },
    }) as unknown as React.DragEvent<HTMLDivElement>;

  it("tracks nested drag enter/leave events", () => {
    const { result } = renderHook(() => useDragAndDrop(vi.fn()));
    act(() => result.current.handlers.handleDragIn(dragEvent()));
    act(() => result.current.handlers.handleDragIn(dragEvent()));
    act(() => result.current.handlers.handleDragOut(dragEvent()));
    expect(result.current.isDragging).toBe(true);
    act(() => result.current.handlers.handleDragOut(dragEvent()));
    expect(result.current.isDragging).toBe(false);
  });

  it("doesn't get stuck after an unmatched dragleave", () => {
    const { result } = renderHook(() => useDragAndDrop(vi.fn()));
    // A drag that started inside the element leaves without having entered
    act(() => result.current.handlers.handleDragOut(dragEvent()));
    act(() => result.current.handlers.handleDragIn(dragEvent()));
    expect(result.current.isDragging).toBe(true);
    act(() => result.current.handlers.handleDragOut(dragEvent()));
    expect(result.current.isDragging).toBe(false);
  });

  it("passes dropped files on", () => {
    const onDrop = vi.fn();
    const file = new File(["x"], "a.xm");
    const { result } = renderHook(() => useDragAndDrop(onDrop));
    act(() => result.current.handlers.handleDrop(dragEvent([file])));
    expect(onDrop).toHaveBeenCalledWith([file]);
  });
});

describe("useForm", () => {
  type Values = { password: string; confirm: string };
  const rules = {
    password: [{ validate: (v: string) => v.length >= 8, message: "Too short" }],
    confirm: [
      {
        validate: (v: string, values: Values) => v === values.password,
        message: "Passwords don't match",
      },
    ],
  };

  it("validates a field against the new value of the other fields", () => {
    const { result } = renderHook(() =>
      useForm<Values>({
        initialValues: { password: "", confirm: "" },
        validationRules: rules as any,
        onSubmit: vi.fn(),
      })
    );
    act(() => result.current.handleChange("password", "password123"));
    act(() => result.current.handleChange("confirm", "password12"));
    expect(result.current.errors.confirm).toBe("Passwords don't match");

    // Changing the password re-validates the confirmation
    act(() => result.current.handleChange("password", "password12"));
    expect(result.current.errors).toEqual({});
  });

  it("removes error keys once fixed", () => {
    const { result } = renderHook(() =>
      useForm<Values>({
        initialValues: { password: "", confirm: "" },
        validationRules: rules as any,
        onSubmit: vi.fn(),
      })
    );
    act(() => result.current.handleChange("password", "short"));
    expect(Object.keys(result.current.errors)).toEqual(["password"]);
    act(() => result.current.handleChange("password", "long enough"));
    expect(Object.keys(result.current.errors)).toEqual([]);
  });

  it("submits valid values and reports submit errors", async () => {
    const onSubmit = vi.fn().mockRejectedValueOnce(new Error("Server said no"));
    const { result } = renderHook(() =>
      useForm<Values>({
        initialValues: { password: "password1", confirm: "password1" },
        validationRules: rules as any,
        onSubmit,
      })
    );
    await act(() =>
      result.current.handleSubmit({ preventDefault: () => {} } as any)
    );
    expect(onSubmit).toHaveBeenCalledWith({
      password: "password1",
      confirm: "password1",
    });
    expect(result.current.submitError).toBe("Server said no");
    expect(result.current.isSubmitting).toBe(false);
  });

  it("doesn't submit invalid values", async () => {
    const onSubmit = vi.fn();
    const { result } = renderHook(() =>
      useForm<Values>({
        initialValues: { password: "x", confirm: "y" },
        validationRules: rules as any,
        onSubmit,
      })
    );
    await act(() =>
      result.current.handleSubmit({ preventDefault: () => {} } as any)
    );
    expect(onSubmit).not.toHaveBeenCalled();
    expect(result.current.errors).toEqual({
      password: "Too short",
      confirm: "Passwords don't match",
    });
  });
});
