import type { Ref } from "react";
import type { StockPhoto } from "../parseRecipe";
import { CheckIcon } from "./Icons";

type Props = {
  ref?: Ref<HTMLDivElement>;
  /** Best first. */
  options: StockPhoto[];
  /** The number of the chosen photo in options, or null. */
  chosen: number | null;
  /** "Geen foto" was chosen. */
  none: boolean;
  busy: boolean;
  /** null: no photo. */
  onChoose: (option: number | null) => void;
};

/** After a scan without a picture of the dish: a few photos from the internet, to choose one from. */
export function PhotoChoice({ ref, options, chosen, none, busy, onChoose }: Props) {
  const by = chosen === null ? null : options[chosen];
  return (
    <div ref={ref} className="choice" role="group" aria-labelledby="choice-title">
      <strong id="choice-title">{options.length > 1 ? "Kies 1 foto bij dit recept" : "Past deze foto bij het recept?"}</strong>
      <div className="choice-grid">
        {options.map((o, ix) => (
          <button key={ix} type="button" className="choice-photo" aria-pressed={chosen === ix} aria-disabled={busy} onClick={() => !busy && onChoose(ix)}>
            <img src={`data:${o.type};base64,${o.data}`} alt={`Foto ${ix + 1}${o.shows ? `: ${o.shows}` : ""}`} />
            {chosen === ix && (
              <span className="choice-check">
                <CheckIcon />
              </span>
            )}
          </button>
        ))}
        <button type="button" className="choice-none" aria-pressed={none} aria-disabled={busy} onClick={() => !busy && onChoose(null)}>
          Geen foto
        </button>
      </div>
      <span className="hint" role="status">
        {busy
          ? "Foto toevoegen…"
          : by
            ? `Gekozen foto: ${[by.source, by.credit].filter(Boolean).join(", ")}. De andere foto's komen er niet bij.`
            : none
              ? 'Er komt geen foto bij. Een eigen foto toevoegen kan verderop met "+ Foto toevoegen".'
              : "Tik op de foto die het best past. Alleen die foto komt erbij."}
      </span>
    </div>
  );
}
