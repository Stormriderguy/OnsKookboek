import { useEffect, useRef, useState } from "react";
import { downloadBackup, lastBackup, makeBackup } from "../backup";
import { fmtDate } from "../util";

const missedNote = (n: number) => (n ? ` ${n === 1 ? "Eén foto kon" : `${n} foto's konden`} niet mee.` : "");

/** In the menu: download all recipes and photos as a zip, and see or start the weekly backup. */
export function BookBackup() {
  const [last, setLast] = useState<Date | null | undefined>(undefined);
  const [busy, setBusy] = useState<"" | "download" | "make">("");
  const [note, setNote] = useState("");
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    lastBackup().then(setLast).catch(() => setLast(null));
  }, []);

  // This is the last thing in the menu: on a phone the note would be out of sight, below the edge.
  useEffect(() => {
    if (note) box.current?.scrollIntoView({ block: "nearest" });
  }, [note]);

  async function download() {
    setBusy("download");
    setNote("De recepten worden opgehaald…");
    try {
      const missed = await downloadBackup((done, total) => setNote(`Foto's ophalen: ${done} van ${total}…`));
      setNote(`De back-up is gedownload.${missedNote(missed)}`);
    } catch {
      setNote("De back-up kon niet worden gemaakt. Probeer het later opnieuw.");
    }
    setBusy("");
  }

  async function make() {
    setBusy("make");
    setNote("De back-up wordt gemaakt, dat kan even duren…");
    const missed = await makeBackup();
    setLast(await lastBackup());
    setBusy("");
    setNote(missed === null ? "De back-up is niet gelukt. Probeer het later opnieuw." : `De back-up is gemaakt.${missedNote(missed)}`);
  }

  const status = last ? `Laatste wekelijkse back-up: ${fmtDate(last.toISOString())}.` : last === null ? "Er is nog geen wekelijkse back-up." : "";
  return (
    <div className="book-pdf" ref={box}>
      <button className="btn" type="button" onClick={download} disabled={!!busy}>
        {busy === "download" ? "Even geduld…" : "Back-up downloaden"}
      </button>
      <span className="hint">
        {status}{" "}
        {last !== undefined && (
          <button className="linkish" type="button" onClick={make} disabled={!!busy}>
            {busy === "make" ? "Bezig…" : "Nu maken"}
          </button>
        )}
      </span>
      {note && (
        <span className="hint" role="status">
          {note}
        </span>
      )}
    </div>
  );
}
