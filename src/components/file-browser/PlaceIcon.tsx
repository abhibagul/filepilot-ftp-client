import { Download, FileText, Film, Home, Image, Monitor, Music } from 'lucide-react';
import type { PlaceId } from '../../lib/localPlaces';

/** The icon of a usual folder of this computer. */
export function PlaceIcon({ id, size = 13 }: { id: PlaceId; size?: number }) {
  switch (id) {
    case 'home':
      return <Home size={size} />;
    case 'desktop':
      return <Monitor size={size} />;
    case 'documents':
      return <FileText size={size} />;
    case 'downloads':
      return <Download size={size} />;
    case 'pictures':
      return <Image size={size} />;
    case 'music':
      return <Music size={size} />;
    case 'videos':
      return <Film size={size} />;
  }
}
