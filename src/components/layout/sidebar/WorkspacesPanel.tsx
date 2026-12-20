import { useEffect, useState } from 'react';
import { HardDrive, Pin, X } from 'lucide-react';
import { useLocalPlaces } from '../../../lib/localPlaces';
import { PlaceIcon } from '../../file-browser/PlaceIcon';
import { useBookmarkStore, type PinnedItem } from '../../../stores/bookmarkStore';
import * as api from '../../../lib/tauri-api';

interface Place {
  label: string;
  path: string;
  icon: React.ReactNode;
}

/** This computer: drives, common folders and pinned local folders. */
export function WorkspacesPanel({ onOpenLocal, onPinClick }: { onOpenLocal: (path: string) => void; onPinClick: (pin: PinnedItem) => void }) {
  const pinnedItems = useBookmarkStore((s) => s.pinnedItems);
  const unpinItem = useBookmarkStore((s) => s.unpinItem);
  const localPins = pinnedItems.filter((p) => p.isLocal);
  const [drives, setDrives] = useState<string[]>([]);
  const places: Place[] = useLocalPlaces().map((pl) => ({ label: pl.label, path: pl.path, icon: <PlaceIcon id={pl.id} /> }));

  useEffect(() => {
    api
      .getSystemDrives()
      .then((d) => setDrives(Array.isArray(d) ? d.filter((x) => typeof x === 'string') : []))
      .catch(() => setDrives([]));
    // (The usual folders come from lib/localPlaces, shared with the panes' menus.)
  }, []);

  const row = 'flex items-center gap-2 w-full px-2 py-1.5 rounded-md text-left text-xs text-text-secondary hover:text-text-primary hover:bg-surface-hover border-none bg-transparent cursor-pointer';
  const heading = 'px-2 pt-2 pb-1 text-[10px] font-bold uppercase tracking-wider text-text-muted';

  return (
    <div className="space-y-0.5 text-left">
      {places.length > 0 && (
        <>
          <div className={heading}>Folders</div>
          {places.map((pl) => (
            <button key={pl.label} type="button" onClick={() => onOpenLocal(pl.path)} className={row} title={pl.path}>
              <span className="text-brand-500 shrink-0">{pl.icon}</span>
              <span className="truncate">{pl.label}</span>
            </button>
          ))}
        </>
      )}
      {drives.length > 0 && (
        <>
          <div className={heading}>Drives</div>
          {drives.map((d) => (
            <button key={d} type="button" onClick={() => onOpenLocal(d)} className={row}>
              <HardDrive size={13} className="text-text-muted shrink-0" />
              <span className="truncate">{d}</span>
            </button>
          ))}
        </>
      )}
      <div className={heading}>Pinned</div>
      {localPins.length === 0 ? (
        <p className="px-2 py-1 text-[11px] text-text-muted">Right-click a local folder → Pin to keep it here.</p>
      ) : (
        localPins.map((pin) => (
          <div key={pin.id} className="group flex items-center">
            <button type="button" onClick={() => onPinClick(pin)} className={row} title={pin.path}>
              <Pin size={12} className="text-amber-500 shrink-0" />
              <span className="truncate">{pin.name}</span>
            </button>
            <button
              type="button"
              onClick={() => unpinItem(pin.id)}
              aria-label={`Unpin ${pin.name}`}
              title="Unpin"
              className="hidden group-hover:block p-1 rounded text-text-muted hover:text-accent-red border-none bg-transparent cursor-pointer"
            >
              <X size={11} />
            </button>
          </div>
        ))
      )}
    </div>
  );
}
