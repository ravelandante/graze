import { type KeyboardEvent, type Ref, useId, useState } from "react";

const fieldClass =
  "w-full bg-zinc-800 text-sm text-white px-3 py-2 rounded focus:outline-none focus:ring-1 focus:ring-zinc-500";
const labelClass = "block text-xs text-zinc-400 mb-1";

export function CatalogueTextField({
  label,
  value,
  options,
  placeholder,
  disabled,
  inputRef,
  onChange,
  onSelect = onChange,
}: {
  label: string;
  value: string;
  options: string[];
  placeholder?: string;
  disabled?: boolean;
  inputRef?: Ref<HTMLInputElement>;
  onChange: (value: string) => void;
  onSelect?: (value: string) => void;
}) {
  const id = useId();
  const listId = `${id}-suggestions`;
  const [suggestions, setSuggestions] = useState<"all" | "matching" | null>(
    null,
  );
  const [activeIndex, setActiveIndex] = useState(-1);
  const term = suggestions === "matching" ? value.trim().toLowerCase() : "";
  const matches = options.filter((option) =>
    option.toLowerCase().includes(term),
  );
  const expanded = !disabled && suggestions !== null && matches.length > 0;
  const activeOption = expanded ? matches[activeIndex] : undefined;

  function close() {
    setSuggestions(null);
    setActiveIndex(-1);
  }

  function choose(option: string) {
    onSelect(option);
    close();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    const { key } = event;

    if ((key === "ArrowDown" || key === "ArrowUp") && matches.length > 0) {
      event.preventDefault();
      if (suggestions === null) setSuggestions("all");
      setActiveIndex((index) => {
        if (key === "ArrowDown") return Math.min(index + 1, matches.length - 1);
        return index < 0 ? matches.length - 1 : Math.max(index - 1, 0);
      });
    } else if (key === "Enter" && activeOption !== undefined) {
      event.preventDefault();
      choose(activeOption);
    } else if (key === "Escape" && expanded) {
      event.preventDefault();
      close();
    }
  }

  return (
    <div className="relative min-w-0 flex-1">
      <label htmlFor={id} id={`${id}-label`} className={labelClass}>
        {label}
      </label>
      <input
        ref={inputRef}
        id={id}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={expanded}
        aria-controls={expanded ? listId : undefined}
        aria-activedescendant={
          activeOption === undefined ? undefined : `${listId}-${activeIndex}`
        }
        autoComplete="off"
        autoCorrect="off"
        value={value}
        placeholder={placeholder}
        disabled={disabled}
        onFocus={() => setSuggestions("all")}
        onClick={() => setSuggestions((current) => current ?? "all")}
        onBlur={close}
        onChange={(event) => {
          onChange(event.target.value);
          setSuggestions("matching");
          setActiveIndex(-1);
        }}
        onKeyDown={handleKeyDown}
        className={fieldClass}
      />
      {expanded && (
        <ul
          id={listId}
          role="listbox"
          aria-labelledby={`${id}-label`}
          className="absolute inset-x-0 z-20 mt-1 max-h-40 overflow-y-auto rounded border border-zinc-700 bg-zinc-900 p-1 text-sm shadow-lg"
        >
          {matches.map((option, index) => (
            <li
              key={option}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === activeIndex}
              ref={
                index === activeIndex
                  ? (element) => element?.scrollIntoView({ block: "nearest" })
                  : undefined
              }
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(option)}
              className="cursor-pointer rounded px-2 py-1.5 hover:bg-zinc-800 aria-selected:bg-zinc-700"
            >
              {option}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
