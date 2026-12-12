"use client";

import Image from "next/image";
import { useRef, useState } from "react";
import styles from "./claims-workspace-review.module.css";

export type SavedClaimPhoto = { id: string; url: string; name: string; label: string };

function PhotoImage({ photo, thumbnail = false }: { photo: SavedClaimPhoto; thumbnail?: boolean }) {
  const [failed, setFailed] = useState(false);
  return failed
    ? <span className={styles.savedPhotoUnavailable} role={thumbnail ? undefined : "status"}>{thumbnail ? "Preview unavailable" : "This photo could not be displayed. Try opening the original below."}</span>
    : <Image
        alt={thumbnail ? "" : photo.name}
        className={thumbnail ? styles.savedPhotoThumbnail : styles.savedPhotoOriginal}
        height={thumbnail ? 120 : 900}
        width={thumbnail ? 160 : 1200}
        loading={thumbnail ? "lazy" : "eager"}
        unoptimized
        src={photo.url}
        onError={() => setFailed(true)}
      />;
}

export function ClaimPhotoGallery({ photos, onSummary }: { photos: SavedClaimPhoto[]; onSummary: (id: string) => void }) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const selectedIndex = photos.findIndex(photo => photo.id === selectedId);
  const selected = photos[selectedIndex];

  function move(step: number) {
    const next = photos[selectedIndex + step];
    if (next) setSelectedId(next.id);
  }

  if (!photos.length) return null;
  return <section aria-label="Saved claim photos" className={styles.savedPhotoGallery}>
    <h3>Saved photos <span>({photos.length})</span></h3>
    <div className={styles.savedPhotoGrid}>
      {photos.map(photo => <button key={photo.id} type="button" aria-label={`Review photo: ${photo.name}`} onClick={event => {
        trigger.current = event.currentTarget;
        setSelectedId(photo.id);
        dialog.current?.showModal();
      }}>
        <PhotoImage photo={photo} thumbnail />
        <span>{photo.name}</span>
        <small>{photo.label}</small>
      </button>)}
    </div>
    <dialog ref={dialog} className={styles.savedPhotoDialog} aria-label="Review saved claim photos" onClose={() => {
      setSelectedId(null);
      trigger.current?.focus();
    }} onKeyDown={event => {
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
        move(event.key === "ArrowLeft" ? -1 : 1);
      }
    }}>
      {selected && <>
        <header><div><h3>{selected.name}</h3><p aria-live="polite">{selectedIndex + 1} of {photos.length} · {selected.label}</p></div>
          <button autoFocus type="button" onClick={() => dialog.current?.close()} aria-label="Close photo review">Close</button>
        </header>
        <PhotoImage key={selected.id} photo={selected} />
        <footer>
          <button type="button" disabled={selectedIndex === 0} onClick={() => move(-1)}>Previous</button>
          <button type="button" disabled={selectedIndex === photos.length - 1} onClick={() => move(1)}>Next</button>
          <a href={selected.url} target="_blank" rel="noreferrer">Open original</a>
          <button type="button" onClick={() => { dialog.current?.close(); onSummary(selected.id); }}>View summary</button>
        </footer>
      </>}
    </dialog>
  </section>;
}
